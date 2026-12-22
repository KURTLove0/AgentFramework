/* Keep an unapplied date range across a real reload. A second browser tab
   independently saves other dates while the first tab has a closed draft. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-dates',async({page,at,check,settle,sizes,capture})=>{
  const path='/api/workspace-schedule';
  const first=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'交付复核员',description:'复核交接信息',runtime:'mock',
      model:'',options:{},prompt:'核对签收凭据。',skills:[],mcp_servers:[],definition,revision:0});
    const tasks=['复查早班签收明细','确认夜班交接人'].map((goal,i)=>({
      goal,change_id:'check-shift-'+i,agent_id:agent.id,agent_revision:agent.revision,
      execution_mode:'conversation',grant:false,consent:i===0,mcp_consent:i===1,
      weekdays:[1,2,3,4,5,6,7],date_overrides:{}}));
    const timezone=[23,0].includes(new Date().getUTCHours())?'Asia/Shanghai':'UTC';
    const settings=await api(path,{revision:0,enabled:false,auto_start:false,timezone,daily_time:'10:30',tasks});
    navigate('daily');
    return settings;
  },path);
  const ready=revision=>page.waitForFunction(v=>state.view==='daily'&&state.connected&&!state.busy&&
    !state.operationSettingsFeedback?.refreshing&&state.dailyOperations?.settings.revision===v,revision);
  await ready(1);
  await sizes(1440,'light','100%',900);
  const peer=await page.context().newPage(),errors=[],prompts=[],posts=[];
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  await page.bringToFront();
  const read=()=>peer.evaluate(path=>api(path),path);
  const count=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const runs=await count();
  const [,a,b,c,d,e]=(await read()).upcoming.map(row=>row.day);
  page.on('request',request=>{
    const endpoint=new URL(request.url()).pathname;
    if(request.method()==='POST'&&(endpoint===path||endpoint.startsWith('/api/daily-plans')))
      posts.push({path:endpoint,body:request.postDataJSON()});
  });
  page.on('dialog',async prompt=>{
    prompts.push(prompt.type());
    if(prompt.type()==='beforeunload')await prompt.accept();
    else await prompt.dismiss();
  });
  const dialog=at('#operations-dialog'),input=at('#daily-date-input'),until=at('#daily-date-until');
  const save=at('#operations-form [type=submit]'),keep=at('#daily-draft-keep');
  const row=at('#daily-drafts [data-daily-draft-kind="dates"]'),resume=row.locator('[data-daily-resume]');
  const copies=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('daily-draft:v1:')));
  const box=n=>at('#daily-date-task-'+n);
  const pending=()=>at('#daily-date-changes [data-adjust-day]:has(strong)').evaluateAll(rows=>rows.map(r=>r.dataset.adjustDay));
  const edit=async day=>{
    if(!await at('#daily-week').isVisible())await at('#daily-week-toggle').click();
    await at('button[data-week-day="'+day+'"]').click();
    await at('#daily-date-edit').click();
    await input.waitFor();
    await settle();
  };
  const commit=async expected=>{
    const previous=posts.length;
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==='POST'),save.click()]);
    await dialog.waitFor({state:'hidden'});
    await ready(expected.revision);
    await settle();
    check('明确保存一次得到 v'+expected.revision+'，日期、原授权及执行设置与服务端回读一致',
      response.ok()&&same(await response.json(),expected)&&same((await read()).settings,expected)&&
      posts.length===previous+1&&same(posts.at(-1),{path,body:{...expected,revision:expected.revision-1}}));
    check('保存 v'+expected.revision+' 成功后移除该份本页草稿',!await row.count()&&!(await copies()).length);
  };

  // A has an actual change. B through C is still input, not an applied range.
  await edit(a);
  check('定位到非当天日期不会产生空草稿',await input.inputValue()===a&&!(await copies()).length);
  await box(1).uncheck();
  await input.fill(b);
  await at('#daily-date-range summary').click();
  await until.fill(c);
  await settle();
  check('修改一天并另填一段待应用范围，不写入计划',same(await pending(),[a])&&
    await input.inputValue()===b&&await until.inputValue()===c&&!posts.length);
  await page.reload();
  await ready(1);
  await resume.waitFor();
  check('刷新后可从本页找回日期草稿，未自动打开或写入',
    prompts.every(type=>type==='beforeunload')&&await dialog.isHidden()&&await row.count()===1&&
    (await copies()).length===1&&!posts.length&&same((await read()).settings,first));
  await capture('calendar-draft-after-reload');
  await resume.press('Enter');
  await input.waitFor();
  await settle();
  check('恢复时仍停在连续跳过的起始日，结束日期可见且未自动应用',
    await input.inputValue()===b&&await until.inputValue()===c&&await until.isVisible()&&
    await box(1).isChecked()&&await box(2).isChecked()&&same(await pending(),[a])&&!posts.length);
  await until.scrollIntoViewIfNeeded();
  await capture('calendar-unapplied-range');
  await save.click();
  check('结束日期未应用时仍阻止保存，现有调整保持不变',
    (await at('#operations-error').innerText()).includes('结束日期')&&same(await pending(),[a])&&
    !posts.length&&same((await read()).settings,first));
  await at('#daily-date-apply-range').click();
  check('手动应用范围只改变本页草稿，包含起止日且保留先前调整',
    same(await pending(),[a,b,c])&&!await until.inputValue()&&!await box(1).isChecked()&&
    !await box(2).isChecked()&&!posts.length&&same((await read()).settings,first));
  const second={...first,revision:2,tasks:[
    {...first.tasks[0],date_overrides:{[a]:false,[b]:false,[c]:false}},
    {...first.tasks[1],date_overrides:{[b]:false,[c]:false}}]};
  await commit(second);

  // A later date on the same task changes in the other tab. Restoring the
  // kept draft must compare the two versions before allowing another save.
  await edit(d);
  await box(2).uncheck();
  await keep.click();
  await dialog.waitFor({state:'hidden'});
  await resume.waitFor();
  check('保留草稿并关闭不会提交，另一标签页没有本页副本',
    (await copies()).length===1&&posts.length===1&&same((await read()).settings,second)&&
    await peer.evaluate(()=>!Object.keys(sessionStorage).some(k=>k.startsWith('daily-draft:v1:'))));
  const third=await peer.evaluate(({path,settings,day})=>{
    settings.tasks[1].date_overrides[day]=false;
    return api(path,settings);
  },{path,settings:second,day:e});
  await resume.click();
  await at('#daily-merge-open-dates').waitFor();
  check('对方保存另一日期后，恢复先展示最新版本并锁定写入',
    third.revision===3&&await save.isDisabled()&&(await at('#operations-current').innerText()).includes(e)&&
    posts.length===1&&same((await read()).settings,third));
  await at('#daily-merge-open-dates').click();
  const merge=at('#daily-merge'),apply=at('#daily-merge-apply');
  await merge.waitFor();
  check('同一任务的不同日期可一起保留，不要求二选一',
    (await merge.innerText()).includes(d)&&(await merge.innerText()).includes(e)&&
    !await merge.locator('[data-merge-choice]').count()&&await apply.isEnabled()&&posts.length===1);
  await capture('calendar-restored-review');
  await apply.click();
  await at('#operations-current').waitFor({state:'hidden'});
  await settle();
  check('合并后只标记本页日期待保存，服务端仍是 v3',
    same(await pending(),[d])&&await save.isEnabled()&&same((await read()).settings,third)&&posts.length===1);
  await input.fill(e);
  check('另一窗口在同一任务的日期调整也出现在编辑器中',
    await box(1).isChecked()&&!await box(2).isChecked()&&same(await pending(),[d]));
  const fourth=structuredClone(third);
  fourth.revision=4;
  fourth.tasks[1].date_overrides[d]=false;
  await commit(fourth);
  check('只按 v1 和 v3 明确写入，未生成计划、派发或启动新任务',
    same(posts.map(p=>p.body.revision),[1,3])&&posts.every(p=>p.path===path)&&
    !(await read()).plans.length&&await count()===runs&&!errors.length);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
