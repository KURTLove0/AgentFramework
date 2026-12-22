'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-merge-lists',async({page,at,check,settle,sizes,capture})=>{
  const schedule='/api/workspace-schedule',peer=await page.context().newPage(),errors=[];
  peer.on('pageerror',error=>errors.push(error.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  await page.bringToFront();
  const initial=await peer.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'仓库交接员',description:'核对早晚班签收清单',runtime:'mock',
      model:'',options:{},prompt:'整理交接凭证。',skills:[],mcp_servers:[],definition,revision:0});
    // The service allows the same object ID when the goals differ.
    const morning={agent_id:agent.id,agent_revision:agent.revision,change_id:'handover',goal:'核对早班到货单',
      grant:false,consent:false,mcp_consent:false,execution_mode:'conversation',weekdays:[1,3],date_overrides:{'2037-05-08':true}};
    const night={...morning,goal:'核对晚班发货单',weekdays:[2,4],date_overrides:{'2037-05-09':false},mcp_consent:true};
    return api(path,{revision:0,enabled:false,daily_time:'08:00',auto_start:false,timezone:'UTC',tasks:[morning,night]});
  },schedule);
  const write=settings=>peer.evaluate(({path,settings})=>api(path,settings),{path:schedule,settings});
  const read=()=>peer.evaluate(path=>api(path),schedule);
  const runs=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const originalRuns=await runs();
  await page.evaluate(()=>navigate('daily'));
  await page.waitForFunction(()=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===1);
  await sizes(1440,'light','100%',960);
  const writes=[];
  page.on('request',r=>{
    if(r.method()==='POST'&&new URL(r.url()).pathname===schedule)writes.push(r.postDataJSON());
  });
  const dialog=at('#operations-dialog'),save=at('#operations-form [type=submit]'),verify=at('#operations-check');
  const canLeave=()=>page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
  const merge=at('#daily-merge'),apply=at('#daily-merge-apply'),list=merge.locator('[data-merge-kind=list]');
  const choose=side=>list.locator('[data-merge-choice='+side+']');
  const reviewGoals=side=>list.locator('[data-merge-side='+side+'] .merge-goal').allTextContents();
  const goals=()=>at('#daily-task-fields textarea').evaluateAll(fields=>fields.map(f=>f.value));
  const compare=async remote=>{
    const response=page.waitForResponse(r=>r.url().endsWith(schedule)&&r.request().method()==='POST');
    await save.click();
    await verify.click();
    await list.waitFor();
    await settle();
    check('v'+remote.revision+' 出现重复标识，只能选择整份列表，时间设置独立保留',
      (await response).status()===409&&await list.count()===1&&!await merge.locator('[data-merge-kind=task]').count()&&
      await merge.locator('[data-merge-kind=timing]').count()===1&&await merge.locator('[data-merge-choice]').count()===2&&
      await apply.isDisabled()&&await save.isDisabled()&&same((await read()).settings,remote));
  };
  const resume=async side=>{
    await choose(side).press('Enter');
    check('选择整份'+(side==='local'?'本页草稿':'已保存版本')+'后才允许继续编辑',
      await choose(side).getAttribute('aria-pressed')==='true'&&await apply.isEnabled());
    await capture('merge-list-'+side);
    await apply.click();
    await at('#operations-current').waitFor({state:'hidden'});
    await settle();
  };

  const [morning,night]=initial.tasks;
  await at('#daily-settings').click();
  check('仅打开设置不会阻止关闭标签页',await canLeave());
  const mine={...morning,goal:'核对早班 <回单> & 交接人',weekdays:[1,3,5]};
  await at('#daily-goal-0').fill(mine.goal);
  await at('#daily-weekday-0-5').check();
  const other={...night,goal:'晚班按站点核对退货',weekdays:[6],date_overrides:{'2037-05-12':true},mcp_consent:false};
  const v2=await write({...initial,daily_time:'13:20',timezone:'Asia/Shanghai',auto_start:true,tasks:[morning,other]});
  await compare(v2);
  check('合并前提醒当前页面仍有修改',!await canLeave());
  check('两边分别改动不同任务，仍展示两份完整列表，不猜测标识对应关系',
    same(await reviewGoals('local'),['任务 1 · '+mine.goal,'任务 2 · '+night.goal])&&
    same(await reviewGoals('remote'),['任务 1 · '+morning.goal,'任务 2 · '+other.goal]));
  await resume('local');
  const dismissed=Promise.withResolvers();
  page.once('dialog',async prompt=>{
    try{await prompt.dismiss();dismissed.resolve(prompt.type());}
    catch(error){dismissed.reject(error);}
  });
  const timeout=setTimeout(()=>dismissed.reject(Error('合并草稿未触发离开提醒')),5000);
  try{
    await page.evaluate(()=>{setTimeout(()=>location.reload(),0);});
    check('实际刷新触发浏览器确认，取消后保留合并结果',await dismissed.promise==='beforeunload'&&
      await dialog.isVisible()&&same(await goals(),[mine.goal,night.goal]));
  }finally{clearTimeout(timeout);}
  const expected={...v2,tasks:[mine,night]};
  check('草稿完整采用本页目标、星期、日期和授权，同时沿用已保存的执行时间，尚未写入',
    same(await goals(),[mine.goal,night.goal])&&same(await page.evaluate(()=>state.dailyTaskDraft),expected.tasks)&&
    await at('#schedule-time').inputValue()===v2.daily_time&&await at('#schedule-zone').inputValue()===v2.timezone&&
    await at('#schedule-autostart').isChecked()&&await save.isEnabled()&&writes.length===1&&same((await read()).settings,v2));

  // Let the real save commit, then hide only its reply. The verification
  // must recognize that exact v3 rather than starting another merge or POST.
  const route='**'+schedule;
  let status;
  await page.route(route,async r=>{
    if(r.request().method()!=='POST')return r.continue();
    status=(await r.fetch()).status();
    await r.abort('failed');
  });
  await save.click();
  await verify.waitFor();
  await page.unroute(route);
  const v3={...expected,revision:3};
  check('合并后保存的回执中断，冻结草稿等待核对，服务端只增加一个版本',
    status>=200&&status<300&&writes.length===2&&same(writes[1],expected)&&await save.isDisabled()&&
    await at('#daily-goal-0').isDisabled()&&same((await read()).settings,v3));
  await verify.click();
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>state.operationSettingsFeedback?.revision===3&&!state.operationSettingsFeedback.refreshing);
  check('只读核对确认 v3，无需重选或重复提交',
    await page.evaluate(()=>state.operationSettingsFeedback.observed)&&writes.length===2&&same((await read()).settings,v3));

  // Choosing the whole remote list also discards a local undo record. The
  // new baseline must be clean even when the peer reordered both tasks.
  await at('#daily-settings').click();
  await at('[data-remove-daily-task="0"]').click();
  await at('#daily-task-undo').waitFor();
  const v4=await write({...v3,daily_time:'16:10',timezone:'Asia/Tokyo',auto_start:false,tasks:[other,mine]});
  await compare(v4);
  check('本页移除一项，另一窗口重排两项，清单保留各自的数量和顺序',
    same(await reviewGoals('local'),['任务 1 · '+night.goal])&&
    same(await reviewGoals('remote'),['任务 1 · '+other.goal,'任务 2 · '+mine.goal]));
  await resume('remote');
  check('全部选择已保存版本后不再阻止刷新',await canLeave());
  check('完全采用 v4 时保存按钮停用，过期的撤销入口已移除',
    same(await goals(),[other.goal,mine.goal])&&same(await page.evaluate(()=>state.dailyTaskDraft),v4.tasks)&&
    !await at('#daily-task-undo').count()&&await save.isDisabled()&&writes.length===3);
  await capture('merge-list-unchanged');
  await at('#daily-goal-0').fill(other.goal+'，附凭据');
  await settle();
  check('继续编辑可再次保存',await save.isEnabled());
  await at('#daily-goal-0').fill(other.goal);
  await settle();
  await at('#operations-form').evaluate(form=>form.requestSubmit());
  await settle();
  check('恢复已保存的目标后停用保存，直接提交表单也不会产生空版本',
    await save.isDisabled()&&await dialog.isVisible()&&writes.length===3&&same((await read()).settings,v4));
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await settle();
  const summary=await at('.daily-schedule-info summary').innerText();
  check('关闭无需放弃确认，主页面立即显示 v4 时区和手动启动设置',
    !await at('#confirm-dialog').isVisible()&&same(await page.evaluate(()=>state.dailyOperations.settings),v4)&&
    summary.includes(v4.timezone)&&summary.includes('派发后手动启动'));
  const final=await read();
  check('仅发出两次冲突请求和一次明确保存，未生成计划或运行，另一窗口没有未捕获异常',
    same(writes.map(w=>w.revision),[1,2,3])&&same(final.settings,v4)&&!final.plans.length&&await runs()===originalRuns&&!errors.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
