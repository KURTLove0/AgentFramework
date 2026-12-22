/* Keep an unrelated template edit when a peer removes a template with a
   hidden permission. Delay the eventual save receipt behind a newer read. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-rebase',async({page,at,check,settle,sizes,capture})=>{
  const path='/api/workspace-schedule';
  const first=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'交接记录员',description:'核实到货交接',runtime:'mock',
      model:'',options:{},prompt:'核对交接材料。',skills:[],mcp_servers:[],definition,revision:0});
    const template={agent_id:agent.id,agent_revision:agent.revision,execution_mode:'conversation',
      weekdays:[1,3,5],date_overrides:{},grant:false,consent:false};
    const saved=await api(path,{enabled:false,auto_start:false,timezone:'UTC',daily_time:'09:30',revision:0,tasks:[
      {...template,change_id:'shift-a',goal:'整理早班到货记录',mcp_consent:true},
      {...template,change_id:'shift-b',goal:'核对晚班交接材料',mcp_consent:false,date_overrides:{'2036-06-11':false}}
    ]});
    navigate('daily');
    return saved;
  },path);
  await page.waitForFunction(()=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===1);
  await sizes(1440,'light','100%',900);
  const peer=await page.context().newPage(),errors=[],writes=[];
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  await page.bringToFront();
  const read=()=>peer.evaluate(path=>api(path),path);
  const update=settings=>peer.evaluate(({path,settings})=>api(path,settings),{path,settings});
  const runCount=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const runs=await runCount();
  page.on('request',request=>{
    const url=new URL(request.url()).pathname;
    if(url.startsWith('/api/')&&request.method()!=='GET')
      writes.push({url,method:request.method(),body:request.postDataJSON()});
  });
  const records=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('daily-draft:v1:'))
    .map(k=>JSON.parse(sessionStorage.getItem(k)).record));
  const dialog=at('#operations-dialog'),save=at('#operations-form [type=submit]');
  const resume=at('#daily-drafts [data-daily-resume]'),feedback=at('#operation-settings-feedback');
  const goal='核对晚班交接材料\n补记 <签收人> & 到货时间 📦';
  const edited={...first.tasks[1],goal};
  await at('#daily-settings').click();
  await at('#daily-goal-1').waitFor();
  check('第一项保留服务端的受控读取许可，当前智能体无需显示该选项',
    await page.evaluate(()=>state.dailyTaskDraft[0].mcp_consent)&&
    !await at('[data-daily-task="0"] [data-task-field=mcp_consent]').count());
  await at('#daily-goal-1').fill(goal);
  await at('#daily-draft-keep').click();
  await dialog.waitFor({state:'hidden'});
  await resume.waitFor();
  const original=await records();
  check('暂存只更改第二项目标，第一项连同许可保持原样',original.length===1&&
    same(original[0].base,first)&&same(original[0].draft,{...first,tasks:[first.tasks[0],edited]})&&!writes.length);

  const second=await update({...first,tasks:[first.tasks[1]]});
  await resume.click();
  await at('#daily-merge').waitFor();
  await settle();
  check('另一窗口删除第一项，恢复时无需在删除与本地改动之间选择',
    second.revision===2&&!await at('#daily-merge [data-merge-choice]').count()&&await at('#daily-merge-apply').isEnabled());
  await capture('removed-template-no-conflict');
  await at('#daily-merge-apply').click();
  await at('#daily-merge-result').waitFor();
  await settle();
  const expected={...second,tasks:[edited]},rebased=await records();
  check('编辑器只保留第二项的本地目标、日期和原权限，没有恢复已删除的模板',
    await at('#daily-task-fields [data-daily-task]').count()===1&&await at('#daily-goal-0').inputValue()===goal&&
    same(await page.evaluate(()=>state.dailyTaskDraft),expected.tasks)&&await save.isEnabled());
  check('合并后的草稿以 v2 为基础，尚未写入服务端',rebased.length===1&&!rebased[0].pending&&
    same(rebased[0].base,second)&&same(rebased[0].draft,expected)&&same((await read()).settings,second)&&!writes.length);

  // Hold only the response. The peer can already see and edit the committed v3.
  const committed=Promise.withResolvers(),release=Promise.withResolvers(),pattern='**'+path;
  let failReads=false,failed=0;
  const intercept=async route=>{
    if(route.request().method()==='POST'){
      let response;
      try{
        response=await route.fetch();
        committed.resolve(await response.json());
      }catch(error){committed.reject(error);return route.abort();}
      await release.promise;
      return route.fulfill({response});
    }
    if(!failReads)return route.continue();
    failed++;
    return route.fulfill({status:503,json:{error:'模拟保存后的独立读取失败'}});
  };
  await page.route(pattern,intercept);
  let fourth,upcoming;
  try{
    await save.click();
    const timeout=setTimeout(()=>committed.reject(Error('没有收到计划保存回执')),8000);
    const third=await committed.promise.finally(()=>clearTimeout(timeout));
    check('只提交合并后的第二项，v3 已生效但本页仍保留待核对副本',
      same(third,{...expected,revision:3})&&same((await read()).settings,third)&&
      (await records())[0]?.pending&&await save.isDisabled());
    fourth=await update({...third,timezone:'Asia/Tokyo',daily_time:'15:40',
      tasks:[{...third.tasks[0],goal:'由另一窗口补充交接地点'}]});
    // A scheduled poll can take over an in-flight read. Wait for the live
    // page to adopt the newer schedule before releasing the older receipt.
    await page.evaluate(()=>refresh());
    await page.waitForFunction(revision=>!state.busy&&state.dailyOperations?.settings.revision===revision&&
      state.dailyOperations.upcoming?.length===7,fourth.revision);
    const loaded=await page.evaluate(()=>state.dailyOperations);
    upcoming=loaded.upcoming;
    check('回执到达前主窗口已读取 v4 和完整预览',fourth.revision===4&&same(loaded.settings,fourth)&&
      upcoming.length===7&&await dialog.isVisible());
    failReads=true;
  }finally{release.resolve();}
  await dialog.waitFor({state:'hidden'});
  await feedback.locator('[data-operation-settings-refresh]').waitFor();
  await settle();
  const displayed=await page.evaluate(()=>state.dailyOperations);
  check('v3 回执迟到且独立读取失败时，已确认的保存不会使页面和预览回退',
    failed>0&&(await feedback.innerText()).includes('已保存 · v3')&&same(displayed.settings,fourth)&&
    same(displayed.upcoming,upcoming)&&(await at('.daily-schedule-info summary').innerText()).includes(fourth.timezone)&&
    !(await records()).length&&await resume.isHidden());
  await capture('newer-schedule-after-late-receipt');
  failReads=false;
  await feedback.locator('[data-operation-settings-refresh]').click();
  await page.waitForFunction(()=>state.operationSettingsFeedback?.revision===3&&
    !state.operationSettingsFeedback.refreshing&&!state.operationSettingsFeedback.error);
  await page.unroute(pattern,intercept);
  const latest=await read();
  check('重试仅重新读取，提示另一窗口已更新，未重复提交、生成计划或派发任务',
    (await feedback.innerText()).includes('其他窗口又更新了设置')&&same(latest.settings,fourth)&&
    same(await page.evaluate(()=>state.dailyOperations.settings),fourth)&&same(writes,[{url:path,method:'POST',body:expected}])&&
    !latest.plans.length&&await runCount()===runs&&!errors.length);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
