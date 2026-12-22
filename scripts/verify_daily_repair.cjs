/* Repair a version-blocked daily template through the visible picker in an
   isolated workspace. Keep the plan frozen until explicit regeneration. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-repair',async({page,at,check,settle,sizes,capture,active,geometry,refreshChat})=>{
  const create=async()=>page.evaluate(async()=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const profile={name:'签收审核员',description:'签收复核',runtime:'mock',model:'',options:{},
      prompt:'核对原始签收资料。',skills:[],mcp_servers:[],revision:0,definition};
    const stable=await api('/api/agents',{...profile,name:'在途查询员'});
    const old=await api('/api/agents',profile);
    const hour=new Date().getUTCHours();
    const timezone=hour>=15&&hour<=17?'UTC':'Asia/Shanghai';
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:timezone});
    const dow=new Date(today+'T00:00:00Z').getUTCDay()||7;
    const task=(agent,goal,n)=>({agent_id:agent.id,agent_revision:agent.revision,goal,change_id:'repair-'+n,
      execution_mode:'conversation',consent:true,grant:false,mcp_consent:true,weekdays:[1,2,3,4,5,6,7],date_overrides:{}});
    const tasks=[
      task(stable,'核对运输进度。',1),
      {...task(stable,'今天跳过的在途目标。',2),date_overrides:{[today]:false}},
      {...task(old,'西区签收复核\n请保留 <原始交接单> & 负责人。',3),
        weekdays:[dow%7+1],date_overrides:{[today]:true}}
    ];
    const saved=await api('/api/workspace-schedule',{enabled:false,auto_start:false,timezone,daily_time:'08:50',revision:0,tasks});
    const fresh=await api('/api/agents/'+old.id,{...profile,revision:old.revision,prompt:'核对签收资料和负责人。'});
    const plan=await api('/api/daily-plans/generate',{});
    navigate('daily');
    return {saved,fresh,plan};
  });
  const {saved,fresh,plan}=await create();
  await page.waitForFunction(()=>!state.busy&&state.view==='daily'&&state.dailyOperations?.plans.length);
  await settle();
  const picker=at('#daily-agent-2-picker'),select=at('#daily-agent-2');
  const choice=at('#daily-agent-2-options [role="option"][aria-disabled="false"]').filter({hasText:'签收审核员 · v2'});
  const schedule='/api/workspace-schedule',generate='/api/daily-plans/generate';
  const read=path=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
  const runCount=async()=>(await read('/api/runs')).counts.total;
  const writes=[];
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(path.startsWith('/api/')&&request.method()!=='GET')writes.push(path);
  });
  const dialog=at('#operations-dialog'),discard=at('#confirm-dialog');
  const search=at('[data-daily-search]'),blocked=at('#daily-filter-'+plan.id+'-BLOCKED');
  const selected=at('[data-daily-item="daily-task-3"]');
  const repair=selected.locator('[data-daily-repair="daily-task-3"]');
  const save=at('#operations-form [type="submit"]');
  const open=async()=>{
    await repair.press('Enter');
    await picker.waitFor();
    await page.waitForFunction(()=>document.activeElement.id==='daily-agent-2-picker');
    await settle();
  };
  const checkPicker=async name=>{
    const facts=await picker.evaluate(node=>{
      const rect=node.getBoundingClientRect(),box=node.closest('dialog');
      const first=box.querySelector('.daily-template-toolbar').getBoundingClientRect().bottom;
      const last=box.querySelector('.dialog-foot').getBoundingClientRect().top;
      const visible=[rect.top+2,rect.bottom-2].every(y=>node.contains(document.elementFromPoint(rect.left+rect.width/2,y)));
      const hint=box.querySelector('#daily-pin-2').getBoundingClientRect();
      return {width:innerWidth,height:innerHeight,font:getComputedStyle(document.documentElement).fontSize,
        focused:document.activeElement===node,visible,top:rect.top,bottom:rect.bottom,first,last,hintBottom:hint.bottom,
        overflow:Math.max(box.scrollWidth-box.clientWidth,document.documentElement.scrollWidth-innerWidth)};
    });
    geometry.push({name,...facts});
    await capture(name);
    check(name+' 智能体选择器已聚焦且未被遮挡，页面没有横向溢出',
      facts.focused&&facts.visible&&facts.top>=facts.first-1&&facts.bottom<=facts.last+1&&facts.overflow<=1);
    if(name.startsWith('template'))check(name+' 可读到原固定版本及建议重选的说明',facts.hintBottom<=facts.last+1);
  };
  const selectLatest=async()=>{
    await picker.press('Enter');
    await choice.click();
    await settle();
  };
  const latest=async()=>await select.inputValue()===fresh.id&&
    await select.evaluate(node=>node.selectedOptions[0].dataset.revision==='2')&&
    await page.evaluate(()=>state.dailyTaskDraft[2].agent_revision===2);
  const filterIntact=async()=>await search.inputValue()==='西区签收'&&await blocked.getAttribute('aria-pressed')==='true';
  const close=async()=>{
    await dialog.waitFor({state:'hidden'});
    await settle();
    await page.waitForFunction(()=>document.activeElement.dataset.dailyRepair==='daily-task-3');
  };

  check('第 2 项按日期跳过，第 3 项单独安排且因智能体从 v1 升至 v2 受阻',
    saved.revision===1&&saved.tasks.length===3&&fresh.revision===2&&
    same(plan.items.map(i=>[i.id,i.status]),[['daily-task-1','READY'],['daily-task-3','BLOCKED']])&&
    plan.items[1].task.agent_revision===1&&plan.items[1].reason.includes('版本')&&
    saved.tasks[1].date_overrides[plan.day]===false&&saved.tasks[2].date_overrides[plan.day]===true&&await runCount()===1);
  await sizes(1440,'light','100%',900);
  check('仅受阻行提供对应的修正入口',await repair.isVisible()&&await at('[data-daily-item] [data-daily-repair]').count()===1);
  await blocked.click();
  await search.fill('西区签收');
  await settle();
  check('受阻筛选和关键词只显示原第 3 项',await filterIntact()&&await at('[data-daily-item]').count()===1&&await repair.isVisible());
  await repair.focus();
  await capture('blocked-row');
  await open();
  await checkPicker('template-1440x900-light-100');
  check('按原始编号定位而非按计划行号，未默认采用新版本',
    await select.inputValue()===''&&await page.evaluate(()=>state.dailyTaskDraft[2].agent_revision===1)&&
    await at('#daily-goal-2').inputValue()===saved.tasks[2].goal&&await at('#daily-goal-1').inputValue()===saved.tasks[1].goal);
  check('选择器明确关联原版本和当前版本，失效选项不可提交',
    await picker.evaluate(node=>node.getAttribute('aria-describedby')?.split(' ').some(id=>{
      const hint=document.getElementById(id)?.textContent;
      return hint?.includes('签收审核员')&&hint.includes('v1')&&hint.includes('v2');
    }))&&await select.evaluate(node=>node.selectedOptions[0].disabled&&node.validity.valueMissing));
  await save.click();
  await page.waitForFunction(()=>document.activeElement.id==='daily-agent-2-picker');
  check('未重新选择前保存回到对应字段，不发送写请求',await dialog.isVisible()&&
    await picker.getAttribute('aria-invalid')==='true'&&!writes.length);
  await refreshChat();
  await page.keyboard.press('Escape');
  await close();
  check('后台重绘后取消回到原修正入口，筛选仍在且没有写请求',
    await repair.evaluate(node=>node===document.activeElement)&&await filterIntact()&&!writes.length);

  await sizes(1024,'dark','200%',600);
  await open();
  await checkPicker('template-1024x600-dark-200');
  await save.click();
  await page.waitForFunction(()=>document.activeElement.id==='daily-agent-2-picker');
  await settle();
  await checkPicker('invalid-1024x600-dark-200');
  await selectLatest();
  check('使用真实下拉列表选择同一智能体 v2，模板版本随之更新',await latest()&&!writes.length);
  await page.keyboard.press('Escape');
  await discard.waitFor();
  check('仅修改固定版本也需确认是否放弃草稿',await at('#confirm-submit').isVisible()&&
    (await at('#confirm-title').textContent()).includes('放弃')&&!writes.length);
  await page.keyboard.press('Escape');
  await discard.waitFor({state:'hidden'});
  check('返回编辑仍保留新版本和原目标',await latest()&&await at('#daily-goal-2').inputValue()===saved.tasks[2].goal);
  await page.keyboard.press('Escape');
  await at('#confirm-submit').click();
  await close();
  check('明确放弃未修改已保存的设置及原计划',same((await read(schedule)).settings,saved)&&
    same(await read('/api/daily-plans/'+plan.id),plan)&&await filterIntact()&&!writes.length);
  await sizes(1440,'light','100%',900);
  await open();
  check('重新打开仍需明确选择执行版本',await select.inputValue()===''&&await active()==='daily-agent-2-picker');
  await picker.click();
  await choice.waitFor();
  await capture('choose-current-version');
  await choice.click();
  await settle();
  const revised=structuredClone(saved);
  revised.revision=2;
  revised.tasks[2].agent_revision=fresh.revision;
  revised.tasks[2].consent=false;
  revised.tasks[2].mcp_consent=false;
  check('仅为重选的智能体清除旧授权，保留其余模板、重复日期和指定安排',
    await latest()&&same(await page.evaluate(()=>state.dailyTaskDraft),revised.tasks)&&!writes.length);
  await save.click();
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>state.operationSettingsFeedback?.revision===2&&!state.operationSettingsFeedback.refreshing);
  await settle();
  const updated=await read(schedule);
  check('保存只写一次设置，原计划仍固定 v1，未生成或派发',
    same(writes,[schedule])&&same(updated.settings,revised)&&same(updated.plans[0],plan)&&await runCount()===1);
  check('不同设置版本的旧条目不继续提供原位置修正入口',!await repair.count());
  await at('#daily-generate').click();
  await page.waitForFunction(()=>state.dailyActionFeedback?.kind==='generate'&&state.dailyActionFeedback.phase==='confirmed'&&
    !state.dailyActionFeedback.reading&&state.dailyOperations?.plans[0]?.schedule_revision===2);
  const current=await read('/api/daily-plans/'+plan.id);
  check('手动重新生成一次，按原日期安排恢复第 3 项，未启动任何新任务',
    same(writes,[schedule,generate])&&current.schedule_revision===2&&!current.dispatch&&
    same(current.items.map(i=>[i.id,i.status,i.task.agent_revision]),[['daily-task-1','READY',1],['daily-task-3','READY',2]])&&
    current.items[1].task.agent_id===fresh.id&&current.items[1].task.goal===saved.tasks[2].goal&&await runCount()===1);
  if(await at('#daily-clear-'+plan.id).isVisible())await at('#daily-clear-'+plan.id).click();
  await selected.waitFor();
  check('新计划显示更新后的固定版本，原受阻提示及入口消失',
    (await selected.innerText()).includes('固定 v2')&&!await selected.locator('.operations-reason').count()&&!await repair.count());
  await selected.scrollIntoViewIfNeeded();
  await capture('regenerated');
}).catch(error=>{console.error(error);process.exitCode=1;});
