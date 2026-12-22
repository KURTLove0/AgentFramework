/* Import a calendar draft into a separate tab after a peer has changed
   the schedule. A range in the file still requires explicit application. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-transfer-dates',async({page,at,check,settle,sizes,capture})=>{
  const path='/api/workspace-schedule',errors=[],writes=[];
  const peer=await page.context().newPage();
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  const first=await peer.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'排班复核员',description:'复核排班',runtime:'mock',
      model:'',options:{},prompt:'检查交接安排。',skills:[],mcp_servers:[],definition,revision:0});
    const tasks=['确认早班交接','确认晚班交接'].map((goal,i)=>({
      goal,change_id:'shift-review-'+i,agent_id:agent.id,agent_revision:agent.revision,
      execution_mode:'conversation',grant:false,consent:i===0,mcp_consent:i===1,
      weekdays:[1,2,3,4,5,6,7],date_overrides:{}}));
    const timezone=[23,0].includes(new Date().getUTCHours())?'Asia/Shanghai':'UTC';
    const settings=await api(path,{revision:0,enabled:false,auto_start:false,timezone,daily_time:'10:30',tasks});
    navigate('daily');
    return settings;
  },path);
  const ready=(tab,revision)=>tab.waitForFunction(v=>state.view==='daily'&&state.connected&&!state.busy&&
    !state.operationSettingsFeedback?.refreshing&&state.dailyOperations?.settings.revision===v,revision);
  const read=()=>peer.evaluate(path=>api(path),path);
  const count=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const copies=tab=>tab.evaluate(()=>dailyDraftStore.list(directorySaveOrigin()).map(item=>item.record));
  const encode=record=>peer.evaluate(record=>
    dailyDraftFile.encode(directorySaveOrigin(),[{updated_at:Date.now(),record}]),record);
  await ready(peer,1);
  const runs=await count();
  const [,a,b,c,d]=(await read()).upcoming.map(row=>row.day);

  // A is already edited. B through C is still just a pair of date inputs.
  if(!await peer.locator('#daily-week').isVisible())await peer.locator('#daily-week-toggle').click();
  await peer.locator('button[data-week-day="'+a+'"]').click();
  await peer.locator('#daily-date-edit').click();
  await peer.locator('#daily-date-task-1').uncheck();
  await peer.locator('#daily-date-input').fill(b);
  await peer.locator('#daily-date-range summary').click();
  await peer.locator('#daily-date-until').fill(c);
  await peer.locator('#daily-draft-keep').click();
  await peer.locator('#operations-dialog').waitFor({state:'hidden'});
  const [record]=await copies(peer);
  check('原页暂存 v1 的单日修改和未应用范围，服务端没有变化',
    record.kind==='dates'&&same(record.base,first)&&record.day===b&&record.until===c&&
    same(record.draft.tasks.map(t=>t.date_overrides),[{[a]:false},{}])&&same((await read()).settings,first));
  const file=await encode(record);
  const second=await peer.evaluate(({path,settings,day})=>{
    settings.tasks[0].date_overrides[day]=false;
    return api(path,settings);
  },{path,settings:first,day:d});
  await page.bringToFront();
  await page.evaluate(()=>navigate('daily'));
  await ready(page,2);
  await sizes(1440,'light','100%',900);
  page.on('request',r=>{
    const endpoint=new URL(r.url()).pathname;
    if(r.method()!=='GET'&&endpoint.startsWith('/api/'))
      writes.push({method:r.method(),path:endpoint,body:endpoint===path?r.postDataJSON():r.postData()});
  });
  const unchanged=async()=>!writes.length&&same((await read()).settings,second);
  const dialog=at('#daily-transfer-dialog'),rows=at('#daily-transfer-list [data-transfer-row]');
  const select=rows.locator('input[data-transfer-select]'),submit=at('#daily-transfer-submit');
  const preview=at('#daily-transfer-preview');
  const open=async bytes=>{
    await at('#daily-draft-transfer').click();
    await dialog.waitFor();
    await at('#daily-transfer-file').setInputFiles({name:'calendar.json',mimeType:'application/json',buffer:Buffer.from(bytes)});
    await rows.waitFor();
    await settle();
    await rows.locator('button[data-transfer-preview]').click();
    await preview.waitFor();
  };
  check('接收页只看到另一窗口新保存的 v2，没有原页的草稿',
    second.revision===2&&second.tasks[0].date_overrides[d]===false&&!(await copies(page)).length);

  // A future revision with an otherwise matching base, then a matching
  // revision whose base is missing the peer's change. Both are valid JSON.
  for(const future of [true,false]){
    const incompatible=structuredClone(record);
    for(const snapshot of [incompatible.base,incompatible.draft]){
      snapshot.revision=future?3:2;
      if(future)snapshot.tasks[0].date_overrides[d]=false;
    }
    await open(await encode(incompatible));
    check((future?'草稿版本超前':'版本相同但原计划不同')+'时可预览但不可选择或恢复',
      (await preview.innerText()).includes(b)&&await select.isDisabled()&&!await select.isChecked()&&await submit.isDisabled());
    await at('#daily-transfer-close').click();
    await dialog.waitFor({state:'hidden'});
    check((future?'超前版本':'不匹配版本')+'未写入本页或服务端',!(await copies(page)).length&&await unchanged());
  }

  await open(file);
  const text=await preview.innerText();
  check('旧版日期草稿可选，预览提示待应用的起止日和版本核对',
    await select.isEnabled()&&await select.isChecked()&&await submit.isEnabled()&&
    text.includes(b)&&text.includes(c)&&/待应用|未应用|尚未应用/.test(text)&&
    /核对|合并|已更新|新版本/.test(await dialog.innerText()));
  check('仅预览不会恢复草稿、打开编辑器或提交修改',
    !(await copies(page)).length&&await at('#operations-dialog').isHidden()&&await unchanged());
  await capture('calendar-import-preview');
  await submit.click();
  await at('#daily-transfer-done').click();
  await dialog.waitFor({state:'hidden'});
  const draft=at('#daily-drafts [data-daily-draft-kind="dates"]');
  const resume=draft.locator('[data-daily-resume]');
  await resume.waitFor();
  check('确认恢复只在接收页新增原始 v1 副本，仍需继续编辑',
    same(await copies(page),[record])&&await at('#operations-dialog').isHidden()&&await unchanged());
  await resume.click();
  const review=at('#daily-merge-open-dates'),save=at('#operations-form [type=submit]');
  await review.waitFor();
  check('继续编辑前先核对 v2 的新日期，此时无法保存',
    (await at('#operations-current').innerText()).includes(d)&&await save.isDisabled()&&await unchanged());
  await review.click();
  const merge=at('#daily-merge');
  await merge.waitFor();
  const details=await merge.innerText();
  check('可以合并同一任务的两天调整，无需覆盖另一窗口的日期',
    details.includes(a)&&details.includes(d)&&!await merge.locator('[data-merge-choice]').count()&&
    await at('#daily-merge-apply').isEnabled()&&await unchanged());
  await capture('calendar-import-merge');
  await at('#daily-merge-apply').click();
  await at('#operations-current').waitFor({state:'hidden'});
  await settle();
  const input=at('#daily-date-input'),until=at('#daily-date-until');
  const pending=()=>at('#daily-date-changes [data-adjust-day]:has(strong)').evaluateAll(rows=>rows.map(r=>r.dataset.adjustDay));
  check('合并后只有原单日调整待保存，待应用范围完整保留',
    await input.inputValue()===b&&await until.isVisible()&&await until.inputValue()===c&&same(await pending(),[a])&&
    await at('#daily-date-task-1').isChecked()&&await at('#daily-date-task-2').isChecked()&&await unchanged());
  await until.scrollIntoViewIfNeeded();
  await capture('calendar-import-range');
  await at('#daily-date-apply-range').click();
  check('明确应用范围后包含起止日，尚未写入计划',
    same(await pending(),[a,b,c])&&!await until.inputValue()&&await save.isEnabled()&&await unchanged());
  const expected=structuredClone(second);
  expected.revision=3;
  expected.tasks[0].date_overrides[a]=false;
  for(const task of expected.tasks)for(const day of [b,c])task.date_overrides[day]=false;
  const [response]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==='POST'),save.click()]);
  await at('#operations-dialog').waitFor({state:'hidden'});
  await ready(page,3);
  await settle();
  const saved=await read();
  check('按 v2 仅提交一次，v3 回读保留另一窗口的日期、原授权及本次所有调整',
    response.ok()&&same(await response.json(),expected)&&same(saved.settings,expected)&&
    same(writes,[{method:'POST',path,body:{...expected,revision:2}}]));
  check('只清理已保存的接收页副本，未生成计划或启动任务',
    !await draft.count()&&!(await copies(page)).length&&same(await copies(peer),[record])&&
    !saved.plans.length&&await count()===runs&&!errors.length);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
