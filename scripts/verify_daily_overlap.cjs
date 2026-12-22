/* Check overlapping daily goals in the template editor, calendar and dispatch receipt. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-overlap',async({page,at,check,settle,sizes,capture,geometry,active})=>{
  const schedule='/api/workspace-schedule',goal='核对交接记录 <签收单> 与负责人';
  const read=path=>page.evaluate(path=>api(path),path);
  const overview=()=>read(schedule),count=async()=>(await read('/api/runs')).counts.total;
  const original=await count();
  const {settings,today,extra,later,weekday,nextZone,nextWeek,nextExtra}=await page.evaluate(async({schedule,goal})=>{
    // Avoid local midnight. All one-off dates below are calendar keys in this zone.
    const hour=new Date().getUTCHours();
    const timezone=hour<10||hour===23?'Pacific/Pago_Pago':'UTC';
    const nextZone=hour<10?'UTC':'Pacific/Kiritimati';
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:timezone}).format(new Date());
    const day=n=>new Date(Date.parse(today+'T00:00:00Z')+n*86400000);
    const weekday=n=>day(n).getUTCDay()||7;
    const extra=day(2).toISOString().slice(0,10),later=day(16).toISOString().slice(0,10);
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const profile=name=>api('/api/agents',{name,description:'复核交接记录',runtime:'mock',
      model:'',options:{},prompt:'核对签收凭据。',skills:[],mcp_servers:[],definition,revision:0});
    const agent=await profile('交接登记员'),peer=await profile('交接复核员');
    const task=(id,agent,goal,days,date_overrides={})=>({
      goal,agent_id:agent.id,agent_revision:agent.revision,change_id:'shift-'+id,execution_mode:'conversation',
      grant:false,consent:false,mcp_consent:false,weekdays:days.map(weekday),date_overrides});
    const tasks=[
      task(1,agent,goal,[0],{[extra]:true}),
      task(2,agent,goal,[0,2],{[extra]:false}),
      task(3,peer,goal,[2]),
      task(4,agent,'复查夜班物料',[1],{[later]:true}),
      task(5,agent,'复查夜班物料',[3],{[later]:true})];
    const settings=await api(schedule,{revision:0,enabled:false,auto_start:false,timezone,daily_time:'09:00',tasks});
    navigate('daily');
    return {settings,today,extra,later,weekday:weekday(0),nextZone,
      nextWeek:day(7).toISOString().slice(0,10),nextExtra:day(9).toISOString().slice(0,10)};
  },{schedule,goal});
  const ready=async revision=>{
    await page.waitForFunction(v=>state.view==='daily'&&state.connected&&!state.busy&&
      state.dailyOperations?.settings.revision===v&&!state.operationSettingsFeedback?.refreshing,revision);
    await settle();
  };
  await ready(1);
  const writes=[];
  page.on('request',r=>{
    const path=new URL(r.url()).pathname;
    if(r.method()==='POST'&&(path===schedule||path.startsWith('/api/daily-plans')))writes.push(path);
  });
  const dialog=at('#operations-dialog'),submit=at('#operations-form [type=submit]');
  const warning=n=>at('[data-daily-task="'+(n-1)+'"] [data-daily-overlap]');
  const jump=(from,to)=>warning(from).locator('[data-overlap-jump="'+to+'"]');
  const marked=()=>at('#daily-template-jump option').evaluateAll(options=>options
    .filter(o=>o.textContent.includes('同日同目标')).map(o=>Number(o.value)+1));
  const linked=async(from,to,day)=>await jump(from,to).isVisible()&&(await jump(from,to).innerText()).includes(day);
  await at('#daily-settings').click();
  await at('#daily-goal-4').waitFor();await settle();
  check('同智能体、同目标、不同模板编号在今天重合，跳转菜单标记相关模板',
    await linked(1,2,today)&&await linked(2,1,today)&&same(await marked(),[1,2,4,5]));
  check('同日同目标的不同智能体不提示重合',await warning(3).isHidden());
  check('星期互不重叠时仍能找出七天以外首次单独安排的同一天',
    await linked(4,5,later)&&await linked(5,4,later));
  await jump(1,2).press('Enter');await settle();
  check('键盘从第一项跳转到第二项目标',await active()==='daily-goal-1');
  await jump(2,1).press('Enter');await settle();
  check('键盘可以返回第一项目标，未提前保存或派发',await active()==='daily-goal-0'&&!writes.length);

  await at('#daily-schedule-options > summary').click();
  await at('#schedule-zone').fill(nextZone);await settle();
  check('编辑时区跨入下一天，首次重合按新的计划日期推至下周',
    await linked(1,2,nextWeek)&&await linked(2,1,nextWeek)&&await linked(4,5,later));
  await at('#schedule-zone').fill(settings.timezone);await settle();
  await at('#daily-schedule-options > summary').click();
  check('恢复时区后按原安排重新定位首次重合日期',await linked(1,2,today));

  const firstGoal=at('#daily-goal-0');
  await firstGoal.fill(goal+'及时间');await settle();
  check('修改目标立即取消双方提示，保留其余重合和编辑焦点',
    await warning(1).isHidden()&&await warning(2).isHidden()&&same(await marked(),[4,5])&&await active()==='daily-goal-0');
  await firstGoal.fill('  '+goal+'  ');await settle();
  check('按保存时的规则忽略目标首尾空白，输入仍为原文',
    await linked(1,2,today)&&await linked(2,1,today)&&await firstGoal.inputValue()==='  '+goal+'  ');
  await at('#daily-weekday-1-'+weekday).press('Space');await settle();
  check('取消共同星期后，单日跳过优先于每周设置，不再重合',
    await warning(1).isHidden()&&await warning(2).isHidden()&&same(await marked(),[4,5]));
  await at('#daily-weekdays-1 [data-days-preset="all"]').click();await settle();
  check('快捷选择每天后恢复双方提醒，保留单独日期设置',await linked(1,2,today)&&await linked(2,1,today));
  const agent=at('#daily-agent-2');
  await agent.selectOption(settings.tasks[0].agent_id,{force:true});await settle();
  check('重选相同智能体时逐对显示重合日期，跳过该日的模板下周才重合',
    await linked(3,1,extra)&&await linked(3,2,nextExtra)&&await linked(2,3,nextExtra));
  await agent.selectOption(settings.tasks[2].agent_id,{force:true});await settle();
  check('恢复原智能体后移除该项提醒',await warning(3).isHidden()&&same(await marked(),[1,2,4,5]));
  await at('[data-remove-daily-task="0"]').click();await settle();
  check('删除任务后清除过期提示，后续目标按新编号关联',
    await warning(1).isHidden()&&await linked(3,4,later)&&await linked(4,3,later)&&same(await marked(),[3,4]));
  await at('#daily-task-undo').press('Enter');await settle();
  check('撤销移除还原目标、提醒和跳转编号',
    await firstGoal.inputValue()==='  '+goal+'  '&&await linked(2,1,today)&&await linked(5,4,later));

  for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
    const height=width===1024?600:768;
    await sizes(width,theme,scale,height);
    const link=jump(1,2);
    await link.evaluate(button=>{
      button.focus({preventScroll:true});
      button.scrollIntoView({block:'center',behavior:'instant'});
    });
    await settle();
    const info=await link.evaluate(button=>{
      const dialog=button.closest('dialog'),box=dialog.getBoundingClientRect();
      const visible=e=>{
        const r=e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      };
      const nodes=[dialog,...dialog.querySelectorAll('.dialog-body,.daily-template-toolbar,[data-daily-overlap]')];
      return {overflow:Math.max(...nodes.map(e=>e.scrollWidth-e.clientWidth)),
        inside:box.left>=-1&&box.top>=-1&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,
        link:visible(button),submit:visible(dialog.querySelector('[type=submit]')),
        focused:document.activeElement===button,buttonHeight:button.getBoundingClientRect().height,
        font:parseFloat(getComputedStyle(button).fontSize),root:parseFloat(getComputedStyle(document.documentElement).fontSize)};
    });
    if(width===1024&&scale==='200%'||width===1280&&theme==='light'&&scale==='100%')
      await capture('overlap-'+width+'-'+theme);
    await page.keyboard.press('Enter');await settle();
    info.destination=await page.evaluate(()=>{
      const el=document.querySelector('#daily-goal-1'),r=el.getBoundingClientRect();
      return document.activeElement===el&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===el;
    });
    geometry.push({width,height,theme,scale,...info});
    const ok=info.overflow<=1&&info.inside&&info.link&&info.submit&&info.focused&&info.buttonHeight>=44&&
      info.root===16*parseInt(scale,10)/100&&info.font>=info.root*.8&&info.destination;
    if(!ok)console.error(geometry.at(-1));
    check([width+'×'+height,theme,scale].join(' / ')+' 提醒不横向溢出，跳转和保存可见且字号可放大',ok);
  }
  await sizes(1280,'light','100%');
  check('编辑和核对期间原配置未改变，也没有创建任务',
    !writes.length&&same((await overview()).settings,settings)&&await count()===original);
  await submit.click();await dialog.waitFor({state:'hidden'});await ready(2);
  const saved=await overview();
  const expected=structuredClone(settings);
  expected.revision=2;expected.tasks[1].weekdays=[1,2,3,4,5,6,7];
  check('允许保存重合模板，保留每个模板和原日期调整，只提交一次',
    same(writes,[schedule])&&same(saved.settings,expected)&&!saved.plans.length);

  await at('#daily-week-toggle').click();
  for(const [index,day] of saved.upcoming.entries()){
    await at('button[data-week-day="'+day.day+'"]').click();await settle();
    const rows=await page.evaluate(()=>[...document.querySelectorAll('#daily-week-list [data-week-template]')].map(row=>{
      const label=row.querySelector('[data-week-overlap]');
      return {n:Number(row.dataset.weekTemplate),text:label?.checkVisibility()?label.innerText:''};
    }));
    const correct=day.day===today?
      rows.length===2&&/任务\s*2/.test(rows[0].text)&&/任务\s*1/.test(rows[1].text):
      rows.every(r=>!r.text);
    check('七天预览第 '+(index+1)+' 天只标记当天同时安排的同目标任务',same(rows.map(r=>r.n),day.template_numbers)&&correct);
    if(day.day===today){
      await at('#daily-week-details').scrollIntoViewIfNeeded();
      await capture('overlap-week');
    }
  }
  await at('button[data-week-day="'+extra+'"]').click();
  await at('#daily-date-edit').click();await at('#daily-date-editor').waitFor();await settle();
  const scheduled=at('#daily-date-task-2'),flags=at('#daily-date-tasks [data-date-overlap]:visible');
  check('按日期调整只显示选中模板的重合，单独跳过优先',
    await at('#daily-date-input').inputValue()===extra&&!await scheduled.isChecked()&&!await flags.count());
  await scheduled.press('Space');await settle();
  check('键盘勾选同目标模板时双方即时提示，另一智能体不受影响',
    await flags.count()===2&&/任务\s*2/.test(await flags.nth(0).innerText())&&
    /任务\s*1/.test(await flags.nth(1).innerText())&&await active()==='daily-date-task-2');
  await scheduled.scrollIntoViewIfNeeded();await capture('overlap-adjustment');
  await scheduled.press('Space');await settle();
  check('取消勾选后双向提示消失',!await scheduled.isChecked()&&!await flags.count());
  await scheduled.press('Space');await at('#daily-date-undo').press('Enter');await settle();
  check('撤销调整恢复原日期与跳过状态，未写入设置',
    await at('#daily-date-input').inputValue()===extra&&!await scheduled.isChecked()&&
    !await flags.count()&&same(writes,[schedule])&&same((await overview()).settings,expected));
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  const confirmed=async kind=>{
    await page.waitForFunction(kind=>state.dailyActionFeedback?.kind===kind&&
      state.dailyActionFeedback.phase==='confirmed'&&!state.dailyActionFeedback.reading,kind);
    await settle();
    return (await overview()).plans[0];
  };
  await at('#daily-generate').click();
  const plan=await confirmed('generate');
  check('汇总保留当天两项模板，尚未创建任务',
    plan.day===today&&same(plan.items.map(i=>i.id),['daily-task-1','daily-task-2'])&&await count()===original);
  await at('[data-dispatch-plan="'+plan.id+'"]').click();
  if(await at('#daily-preview-dialog').isVisible())await at('#daily-preview-submit').click();
  const receipt=await confirmed('dispatch');
  const [source,reused]=receipt.items,path='/api/daily-plans/'+plan.id;
  check('只派发一份计划，第一项创建任务，第二项复用同一任务',
    same(writes,[schedule,'/api/daily-plans/generate',path+'/dispatch'])&&receipt.dispatch.state==='COMPLETE'&&
    source.status==='DISPATCHED'&&source.run_id&&reused.status==='SKIPPED'&&!reused.run_id&&
    reused.existing_run_id===source.run_id&&await count()===original+1);
  const progress=await read(path+'/progress');
  check('进展查询保留两个条目及其关联，任务只计一次',
    progress.items.length===2&&progress.tasks.length===1&&progress.tasks[0].run_id===source.run_id);
});
