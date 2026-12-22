/* Recover an uncertain template save with and without a server commit.
   Read the actual settings from another tab outside the failure routes. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-pending',async({page,at,check,settle,sizes,capture})=>{
  const path='/api/workspace-schedule';
  const initial=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
    const agent=await api('/api/agents',{name:'交班复核员',description:'核实到货交接',runtime:'mock',
      model:'',options:{},prompt:'检查到货交接材料。',skills:[],mcp_servers:[],definition,revision:0});
    const template={change_id:'handover117',goal:'检查交接清单',agent_id:agent.id,agent_revision:agent.revision,
      weekdays:[1,3],date_overrides:{'2037-08-09':false},grant:false,consent:false,mcp_consent:false};
    const settings=await api(path,{enabled:false,auto_start:false,timezone:'UTC',daily_time:'10:05',
      revision:0,tasks:[template]});
    navigate('daily');
    return settings;
  },path);
  const ready=async revision=>{
    await page.waitForFunction(v=>state.connected&&state.view==='daily'&&!state.busy&&
      state.dailyOperations?.settings.revision===v&&!state.operationSettingsFeedback?.refreshing,revision);
    await settle();
  };
  await ready(1);
  await sizes(1440,'light','100%',900);
  const peer=await page.context().newPage(),errors=[],writes=[],reads=[],prompts=[];
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  await page.bringToFront();
  const read=()=>peer.evaluate(path=>api(path),path);
  const runCount=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const runs=await runCount();
  page.on('dialog',async prompt=>{
    prompts.push(prompt.type());
    if(prompt.type()==='beforeunload')await prompt.accept();else await prompt.dismiss();
  });
  page.on('request',request=>{
    const url=new URL(request.url()).pathname;
    if(!url.startsWith('/api/'))return;
    if(request.method()==='GET')reads.push(url);
    else writes.push({url,method:request.method(),body:request.postDataJSON()});
  });
  const records=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('daily-draft:v1:'))
    .map(k=>JSON.parse(sessionStorage.getItem(k)).record));
  const dialog=at('#operations-dialog'),goal=at('#daily-goal-0');
  const grant=at('[data-daily-task="0"] [data-task-field="grant"]');
  const save=at('#operations-form [type=submit]'),verify=at('#operations-check');
  const resume=at('#daily-drafts [data-daily-resume]'),feedback=at('#operation-settings-feedback');

  const interrupt=async(commit,expected)=>{
    const pattern='**'+path,before=writes.length;
    let status=null,intercepted=0;
    const drop=async route=>{
      if(route.request().method()!=='POST')return route.continue();
      intercepted++;
      if(commit)status=(await route.fetch()).status();
      await route.abort('failed');
    };
    await page.route(pattern,drop);
    try{
      await save.click();
      await verify.waitFor();
      await settle();
    }finally{await page.unroute(pattern,drop);}
    const pending=await records();
    check((commit?'写入成功后丢失回执':'写入请求未到服务端')+'，保留单份待核对草稿并冻结编辑',
      intercepted===1&&status===(commit?200:null)&&writes.length===before+1&&same(writes.at(-1).body,expected)&&
      pending.length===1&&pending[0].pending===true&&same(pending[0].draft,expected)&&
      await save.isDisabled()&&await goal.isDisabled()&&await verify.isVisible());
  };
  const recover=async revision=>{
    const before=writes.length;
    await page.reload();
    await ready(revision);
    await resume.waitFor();
    const pending=await records();
    check('刷新后服务端为 v'+revision+'，待核对副本未被自动写入或移除',
      writes.length===before&&await dialog.isHidden()&&pending.length===1&&pending[0].pending===true);
    const cursor=reads.length;
    await resume.click();
    return ()=>writes.length===before&&reads.slice(cursor).includes(path);
  };

  // Drop just the response. The saved text is normalized by the server.
  const first={...initial,tasks:[{...initial.tasks[0],goal:'  复查签收人\n保留 <交接单> & 负责人  ',weekdays:[1,3,5]}]};
  await at('#daily-settings').click();
  await goal.fill(first.tasks[0].goal);
  await at('#daily-weekday-0-5').check();
  await interrupt(true,first);
  const second={...first,revision:2,tasks:[{...first.tasks[0],goal:first.tasks[0].goal.trim()}]};
  check('另一标签页确认服务端已成功保存 v2，只有首尾空格被规范化',
    same((await read()).settings,second)&&writes.length===1);
  await capture('pending-receipt-lost');
  const observed=await recover(2);
  await feedback.waitFor();
  await page.waitForFunction(()=>state.operationSettingsFeedback?.revision===2&&!state.operationSettingsFeedback.refreshing);
  await settle();
  check('按本次内容重新读取确认 v2，无需打开编辑器或重复提交',
    observed()&&await page.evaluate(()=>state.operationSettingsFeedback.observed===true)&&
    (await feedback.innerText()).includes('v2')&&await dialog.isHidden()&&same((await read()).settings,second));
  check('已确认的回执不再保留为待处理草稿',!(await records()).length&&await resume.isHidden());
  await capture('pending-confirmed');

  // This POST never reaches the server. The draft can restore the target,
  // but the newly checked permission must require a new user decision.
  const next={...second,tasks:[{...second.tasks[0],goal:'核实新到货单并记录缺项',grant:true}]};
  await at('#daily-settings').click();
  await goal.fill(next.tasks[0].goal);
  await grant.check();
  await interrupt(false,next);
  check('请求发出前中断，服务端仍为原 v2，未授予创建模拟草稿的权限',
    same((await read()).settings,second)&&writes.length===2);
  const reopened=await recover(2);
  await goal.waitFor();
  await settle();
  check('只读核对后回到可编辑状态，目标和星期保留，不继承未保存授权',
    reopened()&&await goal.isEnabled()&&await goal.inputValue()===next.tasks[0].goal&&
    await at('#daily-weekday-0-5').isChecked()&&!await grant.isChecked()&&
    await save.isEnabled()&&await verify.isHidden()&&same((await read()).settings,second));
  await grant.scrollIntoViewIfNeeded();
  await capture('pending-continue-editing');
  const third={...second,revision:3,tasks:[{...next.tasks[0],grant:false}]};
  await save.click();
  await dialog.waitFor({state:'hidden'});
  await ready(3);
  const final=await read();
  check('明确保存才生成 v3，写入内容与重新核对的设置一致，副本已移除',
    writes.length===3&&same(writes[2].body,{...third,revision:2})&&same(final.settings,third)&&
    !(await records()).length&&await resume.isHidden());
  check('两次中断与一次明确保存共三个请求，未生成计划、派发或创建新任务',
    writes.every(w=>w.method==='POST'&&w.url===path)&&same(writes.map(w=>w.body.revision),[1,2,2])&&
    prompts.every(type=>type==='beforeunload')&&!final.plans.length&&await runCount()===runs&&!errors.length);

  // A permission-only request has no remaining edits after the unsafe
  // grant is removed. Its original receipt is still unconfirmed.
  const grantOnly={...third,tasks:[{...third.tasks[0],grant:true}]};
  const pendingGrant=async()=>{
    const copies=await records();
    return copies.length===1&&copies[0].pending===true&&same(copies[0].base,third)&&
      same(copies[0].draft,grantOnly);
  };
  await at('#daily-settings').click();
  await grant.check();
  await interrupt(false,grantOnly);
  const checkedGrant=await recover(3);
  await goal.waitFor();
  await settle();
  check('仅授权的请求中断后恢复，授权未勾选，表单可编辑且无变更可保存',
    checkedGrant()&&await grant.isEnabled()&&!await grant.isChecked()&&await goal.isEnabled()&&
    await goal.inputValue()===third.tasks[0].goal&&await save.isDisabled()&&await pendingGrant()&&
    same((await read()).settings,third));
  await grant.scrollIntoViewIfNeeded();
  await capture('pending-grant-only');
  await at('#operations-form').evaluate(form=>form.requestSubmit());
  await settle();
  check('直接触发表单提交也不会创建空版本，待核对原件仍在',
    await dialog.isVisible()&&await save.isDisabled()&&await pendingGrant()&&writes.length===4&&
    same((await read()).settings,third));
  await at('#daily-draft-keep').click();
  await dialog.waitFor({state:'hidden'});
  await resume.waitFor();
  check('暂存并关闭保留原授权请求，未把清空授权后的表单当作已确认结果',
    await pendingGrant()&&writes.length===4&&same((await read()).settings,third));
  await page.reload();
  await ready(3);
  const forget=at('#daily-drafts [data-daily-forget]'),confirm=at('#confirm-dialog');
  await forget.waitFor();
  await forget.click();
  await confirm.waitFor();
  check('再次刷新后仍须确认移除，明确提示已发送的请求不会撤回',
    await pendingGrant()&&(await at('#confirm-body').innerText()).includes('不会撤回')&&writes.length===4);
  await capture('pending-grant-removal');
  await at('#confirm-submit').click();
  await confirm.waitFor({state:'hidden'});
  await resume.waitFor({state:'hidden'});
  await settle();
  const unchanged=await read();
  check('明确移除仅清空本页待核对记录，服务端保持 v3 且没有额外请求或任务',
    !(await records()).length&&await forget.isHidden()&&same(unchanged.settings,third)&&
    writes.every(w=>w.method==='POST'&&w.url===path)&&same(writes.map(w=>w.body.revision),[1,2,2,3])&&
    prompts.every(type=>type==='beforeunload')&&!unchanged.plans.length&&await runCount()===runs&&!errors.length);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
