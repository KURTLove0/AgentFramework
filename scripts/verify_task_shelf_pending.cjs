/* Keep a copy of an unaccepted task without losing its submission identity. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-shelf-pending',async({page,at,first,check,settle,sizes,capture,active,geometry})=>{
  const shelf='/api/task-shelf',tasks='/api/tasks';
  const create=at('#create-dialog'),goal=at('#task-goal'),start=at('#task-start');
  const stash=at('#task-stash'),dialog=at('#task-shelf-dialog'),confirm=at('#task-shelf-confirm');
  const review=at('#task-submission-review'),use=at('#task-submission-use'),retry=at('#task-submission-retry');
  const read=path=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
  const saved=async()=>{
    await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
      !taskJourney.draftIssue&&!taskHasChanges());
    return (await read(shelf)).active;
  };
  const pending=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem(taskSubmissionKey())));
  const press=async(button,path,method='POST')=>{
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path&&
      r.request().method()===method),button.press('Enter')]);
    await response.finished();await settle();
    return response;
  };
  const submissions=[],copies=[],lookups=[],unexpected=[];
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(request.method()==='GET'){
      if(path.startsWith('/api/task-submissions/'))lookups.push(path);
    }else if(request.method()==='POST'&&path===tasks)submissions.push(request.postDataJSON());
    else if(request.method()==='POST'&&path===shelf)copies.push(request.postDataJSON());
    else if(path!=='/api/task-draft')unexpected.push(path);
  });

  await sizes(1280,'light','100%',800);
  const original='核对下周交付内容与负责人',edited=original+'\n另附风险与应对措施 📌  ';
  const reuse=at('#task-thread-properties [data-action="copy-run"]');
  if(!await reuse.isVisible())await at('.task-properties-toggle').click();
  await reuse.click();await goal.fill(original);
  const initial=await saved(),agentId=initial.draft.agent_id;
  const agentPath='/api/agents/'+agentId,agent=await read(agentPath);
  check('原任务带入的来源、目标和模拟智能体已自动保存',
    initial.draft.source_run_id===first&&initial.draft.goal===original&&agent.runtime==='mock');

  // Change the real mock agent after the browser has chosen its revision.
  // The original POST still goes to the service, which must reject that revision.
  const prompt='按新版要求核对资料，逐条列出需确认的事项。';
  let update;
  await page.route('**/api/tasks',async route=>{
    const headers=route.request().headers();
    update=await page.context().request.post(new URL(agentPath,page.url()).href,{
      headers:{'X-Agent-Token':headers['x-agent-token'],'X-Agent-Workspace':headers['x-agent-workspace']},
      data:{name:agent.name,description:agent.description,runtime:'mock',model:'',options:{},prompt,
        skills:[],mcp_servers:[],revision:agent.revision,definition:agent.definition}
    });
    await route.continue();
  },{times:1});
  const rejected=await press(start,tasks);
  await review.waitFor();
  const attempt=submissions[0],lookup='/api/task-submissions/'+attempt.request_id;
  check('另一页更新智能体后，真实服务拒绝旧版本并保留原提交编号',
    update.ok()&&rejected.status()===409&&submissions.length===1&&attempt.agent_revision===agent.revision&&
    same((await pending()).payload,attempt)&&await start.isDisabled());
  const absent=await press(review,lookup,'GET');
  await use.waitFor();
  check('核对确认暂未受理，显示新配置且没有再次提交',
    absent.status()===404&&submissions.length===1&&await at('#task-submission-config-prompt').textContent()===prompt);
  await goal.fill(edited);
  const current=await saved();
  await use.click();await settle();
  const adopted=await pending();
  check('采用新配置后仍用原编号，保留最新编辑与来源，可选择暂存副本',
    adopted.payload.request_id===attempt.request_id&&adopted.payload.agent_revision===(await update.json()).revision&&
    adopted.payload.source_run_id===first&&adopted.payload.goal===edited.trim()&&adopted.editing.goal===edited&&
    current.revision>initial.revision&&current.draft.goal===edited&&await start.isEnabled()&&
    await stash.isEnabled()&&(await stash.innerText()).trim()==='暂存副本');

  await stash.press('Enter');await confirm.waitFor();await settle();
  check('确认前可以阅读当前完整目标，默认聚焦继续编辑，没有任何暂存写入',
    await active()==='task-shelf-back'&&(await confirm.innerText()).trim()==='暂存副本'&&
    await at('#task-shelf-compare pre').textContent()===edited&&!copies.length&&submissions.length===1);
  await capture('shelf-pending-confirm');
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
  check('取消预览可返回原按钮，自动草稿与待核对记录原样保留',
    await active()==='task-stash'&&await goal.inputValue()===edited&&same(await pending(),adopted)&&
    same((await read(shelf)).active,current)&&!copies.length);
  await stash.press('Enter');await confirm.waitFor();
  const written=await press(confirm,shelf),packet=await written.json();
  await dialog.waitFor({state:'hidden'});await settle();
  const copy=copies[0],stored=await read(shelf);
  check('副本使用独立请求编号与空版本，不会移动或清除自动草稿',
    written.ok()&&copies.length===1&&copy.action==='stash'&&copy.revision===null&&
    copy.request_id!==attempt.request_id&&packet.receipt.request_id===copy.request_id&&packet.receipt.cleared===false&&
    same(stored.active,current)&&same(packet.active,current)&&stored.items.length===1&&stored.items[0].id===copy.request_id);
  check('副本使用已核对的 v2，原草稿保留 v1，换行、尾部空白及来源一致，不包含提交信息',
    current.draft.agent_revision===1&&adopted.editing.agent_revision===2&&
    same(stored.items[0].draft,{...current.draft,agent_revision:2})&&same(copy.draft,stored.items[0].draft));
  check('副本保存后原表单仍可编辑，核对入口可见且获得焦点，未自动启动',
    await create.isVisible()&&await goal.isEditable()&&await goal.inputValue()===edited&&
    await at('#task-agent').inputValue()===agentId&&await review.isVisible()&&await active()==='task-submission-review'&&
    same(await pending(),adopted)&&submissions.length===1&&same(lookups,[lookup]));
  await capture('shelf-pending-review');
  const focus=await review.evaluate(button=>{
    const {top,bottom,left,width,height}=button.getBoundingClientRect();
    const body=button.closest('.simple-task-body').getBoundingClientRect();
    const visible=button.contains(document.elementFromPoint(left+width/2,top+height/2));
    return {top,bottom,bodyTop:body.top,bodyBottom:body.bottom,visible};
  });
  geometry.push({stage:'review',width:1280,height:800,...focus});
  check('保存提示出现时，焦点所在的核对按钮完整可见且未被底栏遮挡',
    focus.visible&&focus.top>=focus.bodyTop-1&&focus.bottom<=focus.bodyBottom+1);
  const again=await press(review,lookup,'GET');
  await page.waitForFunction(()=>!taskJourney.submissionReviewing);await settle();
  check('按原编号再次核对仍未受理，用户可选择重试，核对本身未提交',
    again.status()===404&&same(lookups,[lookup,lookup])&&await retry.isVisible()&&submissions.length===1);
  const accepted=await press(retry,tasks),result=await accepted.json();
  check('仅手动重试发起第二次提交，沿用原编号和已核对的配置与目标',
    accepted.ok()&&submissions.length===2&&same(submissions[1],adopted.payload)&&
    result.submission.request_id===attempt.request_id&&result.run.run_id!==first&&result.run.task.source_run_id===first);
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&
    state.detail.conversation.turns[0]?.status==='SUCCEEDED'&&!state.detail.conversation.active,
    result.run.run_id,{timeout:30000});
  const after=await read(shelf);
  check('原任务成功后只清理对应自动草稿和待核对记录，暂存副本仍可读',
    !await pending()&&after.active.draft===null&&same(after.items,stored.items)&&await create.isHidden());
  check('临时空间只新增一个真实模拟任务，没有额外提交、消息或暂存操作',
    (await read('/api/runs')).counts.total===2&&submissions.length===2&&copies.length===1&&!unexpected.length);
});
