/* Only set AGENT_EXPECT_DRAFT_LOSS=1 when reproducing the pre-fix behavior.
 * The default contract requires the other tab's draft to remain untouched. */
'use strict';
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-draft-conflict',async({page,at,check,capture,gate,fs})=>{
  const legacy=process.env.AGENT_EXPECT_DRAFT_LOSS==='1';
  const peer=await page.context().newPage(),errors=[],posts=[];
  peer.setDefaultTimeout(10000);
  peer.on('pageerror',error=>errors.push(error.message));
  const auto='/api/task-draft',tasks='/api/tasks';
  const A='A 原先保存的设置',B='B 另一页新保存的设置',C='C 本页独立创建的任务';
  const current=()=>peer.evaluate(()=>api('/api/task-draft'));
  const savePeer=async value=>{
    await peer.locator('#task-goal').fill(value);
    await peer.waitForFunction(value=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&
      state.savedTaskDraft?.draft?.goal===value,value);
    return current();
  };
  const responseFor=(url,method)=>page.waitForResponse(response=>
    new URL(response.url()).pathname===url&&response.request().method()===method);
  page.on('request',req=>{
    if(req.method()==='POST')posts.push(new URL(req.url()).pathname);
  });
  await peer.goto(new URL('/#/workbench',page.url()).href);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  const agent=await peer.evaluate(async()=>(await api('/api/agents?view=catalog')).agents[0].id);
  await peer.locator('#workbench-new-task').click();
  await peer.locator('#task-agent').selectOption(agent);
  const goal=at('#task-goal'),edit=at('#create-dialog');
  const review=async(previous,theirs,mine)=>{
    await at('#workbench-resume-task').click();await goal.waitFor();
    const owned=await page.evaluate(rev=>taskJourney.ownsDraft&&taskJourney.serverRevision===rev,previous.revision);
    if(!owned||await goal.inputValue()!==previous.draft.goal)throw Error('未进入当前服务草稿');
    const latest=await savePeer(theirs);
    const [conflict]=await Promise.all([responseFor(auto,'POST'),goal.fill(mine)]);
    await page.waitForFunction(()=>!taskJourney.draftSaving&&taskJourney.draftIssue?.kind==='conflict');
    if(latest.revision!==previous.revision+1||conflict.status()!==409||
      conflict.request().postDataJSON().revision!==previous.revision||!same(await current(),latest))
      throw Error('未产生预期版本冲突');
    await at('#task-draft-read').click();await at('#task-draft-save').waitFor();
    if(!(await at('#task-draft-comparison').textContent()).includes(theirs)||await goal.inputValue()!==mine)
      throw Error('未能核对最新草稿');
    return {latest,conflict:conflict.status(),owned};
  };
  const failReplacement=async(latest,mine)=>{
    let rejected;
    const offline=async route=>{
      if(route.request().method()!=='POST')return route.continue();
      rejected=route.request().postDataJSON();
      await route.abort('connectionreset');
    };
    await page.route('**/api/task-draft',offline);
    try{
      await at('#task-draft-save').click();
      await page.waitForFunction(()=>!taskJourney.draftSaving&&taskJourney.draftIssue?.kind==='error');
    }finally{await page.unroute('**/api/task-draft',offline);}
    if(rejected?.revision!==latest.revision||rejected.draft.goal!==mine||!same(await current(),latest))
      throw Error('覆盖请求应在写入前失败');
    return rejected;
  };
  const original=await savePeer(A);
  await page.evaluate(()=>navigate('workbench'));
  const {latest,conflict,owned}=await review(original,B,C);
  check('本页继续已保存草稿 A',owned&&original.draft.goal===A);
  check('另一页改为 B，本页 C 自动保存遇到真实版本冲突',conflict===409&&latest.draft.goal===B);
  check('重新读取只展示 B，当前输入仍为 C',
    (await at('#task-draft-comparison').textContent()).includes(B)&&await goal.inputValue()===C);
  const rejected=await failReplacement(latest,C);
  const before=await current();
  check('保存 C 的覆盖请求未到达服务端，仍可直接开始任务',
    rejected?.revision===latest.revision&&rejected.draft.goal===C&&same(before,latest)&&
    await goal.inputValue()===C&&await at('#task-start').isEnabled());
  await capture('replacement-failed');
  const [submitted]=await Promise.all([responseFor(tasks,'POST'),at('#task-start').click()]);
  const payload=submitted.request().postDataJSON(),packet=await submitted.json();
  const final=await current(),output=path.dirname(gate);
  const evidence={legacy,original,latest,conflict,rejected,before,
    submitted:{status:submitted.status(),payload,task_draft:packet.task_draft},final};
  await fs.writeFile(path.join(output,'draft-conflict.json'),JSON.stringify(evidence,null,2));
  console.log('Evidence: '+output);
  console.log(JSON.stringify({clear_draft:payload.clear_draft,draft_revision:payload.draft_revision??null,final}));
  check('只提交一次任务 C，服务端返回真实受理回执',
    submitted.status()===202&&packet.run?.task?.goal===C&&packet.submission?.request_id===payload.request_id&&
    same(posts,[auto,auto,tasks])&&!errors.length);
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,packet.run.run_id);
  await page.evaluate(()=>navigate('workbench'));
  await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
  await capture('after-submit');
  if(legacy){
    check('仅旧版复现：开始 C 错误地清除了另一页的 B',
      payload.clear_draft===true&&payload.draft_revision===latest.revision&&
      final.draft===null&&final.revision===latest.revision+1);
    return;
  }
  check('开始 C 时不携带清理 B 的权限，服务端完整保留 B 及其版本',
    payload.clear_draft===false&&!Object.hasOwn(payload,'draft_revision')&&same(final,latest)&&
    same(packet.task_draft,latest)&&await at('#workbench-resume-task').isVisible());

  const discardText='C2 仅放弃本页设置';
  const discard=await review(final,'B2 应保留的另一页草稿',discardText);
  discard.rejected=await failReplacement(discard.latest,discardText);
  await page.keyboard.press('Escape');await at('#confirm-submit').waitFor();
  const warning=await at('#confirm-body').textContent();
  await capture('discard-only-this-form');
  await at('#confirm-submit').click();await edit.waitFor({state:'hidden'});
  discard.final=await current();
  check('覆盖失败后放弃本页设置不发清理请求，也不清空另一页的 B2',
    !warning.includes(discard.latest.draft.goal)&&!posts.includes(auto+'/discard')&&same(discard.final,discard.latest));

  const stashText='C3 只存入暂存箱';
  const stash=await review(discard.final,'B3 暂存时应保留的版本',stashText);
  stash.rejected=await failReplacement(stash.latest,stashText);
  await at('#task-stash').click();
  const [shelved]=await Promise.all([responseFor('/api/task-shelf','POST'),at('#task-shelf-confirm').click()]);
  await edit.waitFor({state:'hidden'});
  stash.sent=shelved.request().postDataJSON();
  const shelf=await shelved.json();
  stash.receipt=shelf.receipt;stash.final=await current();
  check('覆盖失败后暂存只收入本页目标，不清除另一页的 B3',
    stash.sent.revision===null&&stash.receipt.cleared===false&&same(stash.final,stash.latest)&&
    same(shelf.active,stash.latest)&&shelf.items.find(row=>row.id===stash.receipt.id)?.draft.goal===stashText);

  const successText='C4 已确认覆盖成功的本页目标';
  const saved=await review(stash.final,'B4 等待明确替换的版本',successText);
  const [replacement]=await Promise.all([responseFor(auto,'POST'),at('#task-draft-save').click()]);
  await page.waitForFunction(()=>!taskJourney.draftSaving&&!taskJourney.draftIssue&&taskJourney.ownsDraft);
  saved.before=await current();
  check('收到成功回执后本页拥有新写入的 C4 版本',
    replacement.ok()&&replacement.request().postDataJSON().revision===saved.latest.revision&&
    saved.before.revision===saved.latest.revision+1&&saved.before.draft.goal===successText&&
    same(await replacement.json(),saved.before));
  const [created]=await Promise.all([responseFor(tasks,'POST'),at('#task-start').click()]);
  saved.sent=created.request().postDataJSON();saved.final=await current();
  await fs.writeFile(path.join(output,'other-actions.json'),JSON.stringify({discard,stash,saved},null,2));
  check('提交已保存的 C4 只清理当前表单自己的版本',
    created.status()===202&&saved.sent.clear_draft===true&&saved.sent.draft_revision===saved.before.revision&&
    saved.final.draft===null&&saved.final.revision===saved.before.revision+1&&
    same((await created.json()).task_draft,saved.final)&&posts.filter(path=>path===tasks).length===2&&!errors.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
