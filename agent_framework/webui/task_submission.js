'use strict';

// Keep one submission identity until its accepted result is explicitly handled.
// Session storage also covers a page reload; the server remains authoritative.
const taskSubmissionMemory=new Map();
function taskSubmissionKey(scope={tenant:state.meta?.tenant,principal:state.meta?.principal,workspace:state.workspaceId}){
 return scope.tenant&&scope.principal&&scope.workspace?'task-submission:v1:'+JSON.stringify([scope.tenant,scope.principal,scope.workspace]):null;
}
function taskSubmissionIdentity(payload){const {clear_draft,draft_revision,request_id,...identity}=payload;return JSON.stringify(identity);}
function taskSubmissionScope(){return {tenant:state.meta?.tenant,principal:state.meta?.principal,workspace:state.workspaceId,project:state.meta?.workspace?.project_id,editor:taskJourney.editorSession||0};}
function taskSubmissionScopeMatches(scope){const current=taskSubmissionScope();return Object.keys(scope).every(key=>scope[key]===current[key]);}
function taskSubmissionIdentifier(value){return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);}
function taskSubmissionReceiptError(){return Object.assign(Error('任务回执不完整或与原提交不匹配，请保留输入并核对提交结果。'),{code:'task_submission_receipt_mismatch'});}
function validateTaskSubmissionReceipt(packet,attempt,lookup=false){
 const p=attempt?.payload,scope=attempt?.scope,run=packet?.run,task=run?.task,profile=run?.snapshot?.agent_profile,receipt=packet?.submission,draft=packet?.task_draft;
 if(!p||!scope||!taskSubmissionIdentifier(run?.run_id)||receipt?.request_id!==p.request_id||receipt?.run_id!==run.run_id||
    typeof task?.goal!=='string'||!task.goal.trim()||!taskSubmissionIdentifier(profile?.id)||!Number.isSafeInteger(profile.revision)||profile.revision<1||
    !Number.isSafeInteger(draft?.revision)||draft.revision<0||!(draft.draft===null||typeof draft.draft==='object'&&!Array.isArray(draft.draft))||
    typeof scope.tenant==='string'&&(run.tenant_id!==scope.tenant||task.tenant_id!==scope.tenant)||
    typeof scope.principal==='string'&&task.principal!==scope.principal||typeof scope.project==='string'&&task.project_id!==scope.project)throw taskSubmissionReceiptError();
 // A lookup can find an earlier accepted payload after explicit configuration
 // adoption reused the same request ID; show that original receipt for review.
 if(!lookup&&(task.goal!==p.goal.trim()||profile.id!==p.agent_id||profile.revision!==p.agent_revision||(task.source_run_id||null)!==(p.source_run_id||null)))throw taskSubmissionReceiptError();
 return packet;
}
function taskSubmissionEditing(){
 return {goal:$('#task-goal').value,...taskAgentFields(),source_run_id:taskJourney.sourceRun?.run_id||null,
  owns_draft:!!taskJourney.ownsDraft,draft_revision:taskJourney.serverRevision||0};
}
function validTaskSubmissionEditing(editing){return !!editing&&typeof editing.goal==='string'&&editing.goal.length<=2000&&
 (editing.agent_id===''||taskSubmissionIdentifier(editing.agent_id))&&(editing.source_run_id===null||taskSubmissionIdentifier(editing.source_run_id))&&
 (editing.agent_revision===undefined||!!editing.agent_id&&Number.isSafeInteger(editing.agent_revision)&&editing.agent_revision>0)&&
 typeof editing.owns_draft==='boolean'&&Number.isSafeInteger(editing.draft_revision)&&editing.draft_revision>=0;}
function taskSubmissionEditingCurrent(attempt){return attempt===taskJourney.submission&&taskSubmissionKey(attempt.scope)===taskSubmissionKey()&&($('#create-dialog').open||taskJourney.returnToTask);}
function persistTaskSubmission(attempt){
 const key=taskSubmissionKey(attempt.scope);if(!key)return false;
 if(taskSubmissionEditingCurrent(attempt))attempt.editing=taskSubmissionEditing();
 const record=JSON.stringify({version:2,scope:attempt.scope,payload:attempt.payload,editing:attempt.editing,local:taskRecovery.reference()});taskSubmissionMemory.set(key,record);
 try{
  sessionStorage.setItem(key,record);
  // After a durable handoff the pending request owns recovery, including
  // edits made while its receipt is unknown. Never show a second start action.
  if(taskSubmissionEditingCurrent(attempt))taskRecovery.retire();
  attempt.storageError=null;return true;
 }
 catch{attempt.storageError='浏览器暂时无法保留原提交与本页输入，刷新恢复可能不可用。请保留本页并先核对提交结果。';return false;}
}
function captureTaskSubmissionEditing(render=true){
 const attempt=taskJourney.submission;if(!attempt||!taskSubmissionEditingCurrent(attempt))return true;
 const saved=persistTaskSubmission(attempt);if(render)renderTaskSubmission();return saved;
}
function applyTaskSubmissionEditing(editing){
 $('#task-goal').value=editing.goal;
 const original=taskJourney.submission.payload;
 restoreTaskAgent({agent_id:editing.agent_id,agent_revision:editing.agent_revision??
   (editing.agent_id===original.agent_id?original.agent_revision:undefined)});
 taskJourney.sourceRun=editing.source_run_id?{run_id:editing.source_run_id}:null;updateTaskAgent();
 taskJourney.ownsDraft=editing.owns_draft;taskJourney.serverRevision=editing.draft_revision;
 const saved=state.savedTaskDraft;
 if(saved&&Number.isSafeInteger(saved.revision)&&(editing.owns_draft?saved.revision!==editing.draft_revision:!!saved.draft))taskJourney.draftIssue={kind:editing.owns_draft?'conflict':'existing',latest:saved,
  message:saved.draft?'服务中有其他版本的草稿。请核对后再选择使用或替换。':'原草稿已被移除。已恢复本页输入，请先核对任务是否已受理。'};
}
function clearTaskSubmission(){
 const attempt=taskJourney.submission,key=attempt&&taskSubmissionKey(attempt.scope);
 if(key){taskSubmissionMemory.delete(key);try{sessionStorage.removeItem(key);}catch{taskSubmissionMemory.set(key,'null');toast('任务已处理，但浏览器恢复记录未能清除；刷新后如再次提示，请重新核对原任务。');}}
 taskJourney.submission=null;taskJourney.submissionIssue=null;
}
function readTaskSubmission(){
 const key=taskSubmissionKey();if(!key)return;
 let raw=taskSubmissionMemory.get(key);try{raw=raw||sessionStorage.getItem(key);}catch{}
 if(!raw||raw.length>16000)return;
 try{
  const record=JSON.parse(raw),p=record.payload;
  if(!record.scope||taskSubmissionKey(record.scope)!==key||!p||typeof p.goal!=='string'||!p.goal.trim()||p.goal.length>2000||
    (record.version===2||record.scope.project!=null)&&record.scope.project!==state.meta?.workspace?.project_id||
    !taskSubmissionIdentifier(p.request_id)||!taskSubmissionIdentifier(p.agent_id)||!Number.isSafeInteger(p.agent_revision)||p.agent_revision<1||
    p.source_run_id!=null&&!taskSubmissionIdentifier(p.source_run_id))return;
  return record;
 }catch{return;}
}
function initializeTaskSubmission(){
 taskJourney.submission=null;taskJourney.submissionIssue=null;
 renderTaskSubmission();
 const record=readTaskSubmission();if(!record)return;
 taskRecovery.resumeSubmission(record.local);
 const p=record.payload;
 taskJourney.submission={scope:taskSubmissionScope(),payload:p};taskJourney.requestId=p.request_id;
 taskJourney.submissionIssue={message:'请先核对原任务是否已受理。'};
 if(record.version===2){
  const valid=validTaskSubmissionEditing(record.editing);
  const editing=valid?record.editing:{goal:p.goal,agent_id:p.agent_id||'',source_run_id:p.source_run_id||null,owns_draft:!!p.clear_draft,draft_revision:p.draft_revision||0};
  applyTaskSubmissionEditing(editing);taskJourney.submission.editing=editing;
  if(!valid)taskJourney.submissionIssue.message='本页编辑副本无法读取，已保留原提交供核对。';
 }else if(state.savedTaskDraft?.draft){applyTaskDraft(state.savedTaskDraft.draft);taskJourney.ownsDraft=true;}
 else{$('#task-goal').value=p.goal;restoreTaskAgent(p);taskJourney.sourceRun=p.source_run_id?{run_id:p.source_run_id}:null;updateTaskAgent();}
 renderTaskSubmission();
}
function taskSubmissionPayload(payload){
 let attempt=taskJourney.submission;
 if(attempt){
  if(taskSubmissionIdentity(payload)!==taskSubmissionIdentity(attempt.payload)){
   taskJourney.submissionIssue={message:'本页设置已变化。请先核对原提交，再选择继续提交或另建任务。'};renderTaskSubmission();
   throw Error('请先核对原提交结果，本页修改已保留。');
  }
  return structuredClone(attempt.payload);
 }
 const key=taskSubmissionIdentity(payload);
 if(taskJourney.submitKey!==key){taskJourney.submitKey=key;taskJourney.requestId=crypto.randomUUID();}
 attempt={scope:taskSubmissionScope(),payload:{...payload,request_id:taskJourney.requestId}};
 taskJourney.submission=attempt;persistTaskSubmission(attempt);return structuredClone(attempt.payload);
}
function taskSubmissionBlocked(){return !!(taskJourney.submissionIssue||taskJourney.submissionReviewing);}
function taskSubmissionContent(target,html){
 if(target.dataset.content===html)return;
 const active=document.activeElement,focus=target.contains?.(active)?active.id:null,selection=document.getSelection?.();
 const reading=$$('[data-task-submission-reading]',target).map(el=>({key:el.dataset.taskSubmissionReading,text:(el.querySelector?.('[data-task-submission-text]')||el).textContent,open:el.open,top:el.scrollTop,left:el.scrollLeft}));
 const selected=selection?.anchorNode===selection?.focusNode&&selection?.anchorNode?.parentElement?.closest?.('[data-task-submission-selectable]');
 const range=focus&&selected&&(active===selected||active.contains?.(selected))&&target.contains(selected)&&selection.anchorNode===selected.firstChild?{id:selected.id,text:selected.textContent,anchor:selection.anchorOffset,focus:selection.focusOffset}:null;
 target.innerHTML=html;target.dataset.content=html;
 for(const saved of reading){const el=$$('[data-task-submission-reading]',target).find(el=>el.dataset.taskSubmissionReading===saved.key);if(el&&(el.querySelector?.('[data-task-submission-text]')||el).textContent===saved.text){if(saved.open!==undefined)el.open=saved.open;el.scrollTop=saved.top;el.scrollLeft=saved.left;}}
 if(focus){const control=$('#'+focus),fallback=$('#task-submission-review');(control&&target.contains(control)?control:fallback)?.focus({preventScroll:true});}
 if(range){const el=$('#'+range.id);if(el?.firstChild?.nodeType===3&&target.contains(el)&&el.textContent===range.text)document.getSelection()?.setBaseAndExtent(el.firstChild,range.anchor,el.firstChild,range.focus);}
}
function renderTaskSubmission(){
 const target=$('#task-submission-status');if(!target)return;
 if(typeof updateTaskDialogTitle==='function'&&$('#create-form')?.dataset.simple==='true'){
  updateTaskDialogTitle();
  if($('#create-dialog').open)renderTaskDraftStatus();
 }
 const attempt=taskJourney.submission,issue=taskJourney.submissionIssue||{message:'原提交编号与本页输入仍保留。'};
 const stash=$('#task-stash');
 if(stash)stash.textContent=attempt?'暂存副本':'暂存并关闭';
 target.hidden=!taskJourney.submissionIssue&&!taskJourney.submissionReviewing&&!attempt?.storageError;
 const form=$('#create-form');
 if(form?.dataset.simple==='true')syncTaskStart();
 if(target.hidden)return;
 const receipt=issue.receipt,profile=receipt?.run?.snapshot?.agent_profile,latest=issue.latest;
 let same=false;try{same=taskSubmissionIdentity(compactTaskFields())===taskSubmissionIdentity(attempt.payload);}catch{}
 const title=receipt?'原任务已受理':issue.absent?'暂未找到已受理任务':'提交结果需要核对';
 const original=receipt?.run?.task?.goal||attempt?.payload.goal||'';
 if(receipt)issue.message=taskRecovery.hasLaterEdits(receipt)?
  '本页设置与原提交不同。打开原任务时，会把这些修改留在当前标签页。':
  '可以直接打开原任务，或保留当前目标另建任务。';
 const reviewAction=`<button type="button" class="${receipt||issue.absent?'text-button':'button secondary'}" id="task-submission-review" data-task-submission-review>核对提交结果</button>`;
 const actions=receipt?`<button type="button" class="button secondary" id="task-submission-open" data-task-submission-open>查看已受理任务</button>
  <button type="button" class="text-button" id="task-submission-copy" data-task-submission-copy>保留本页目标，另建任务</button>${reviewAction}`:
  `${reviewAction}${latest&&!latest.archived?'<button type="button" class="button secondary" id="task-submission-use" data-task-submission-use>使用所示配置，保留目标</button>':''}${same?'<button type="button" class="text-button" id="task-submission-retry" data-task-submission-retry>沿用原编号重试</button>':''}`;
 const html=`<p><strong>${title}</strong></p><p>${esc(issue.message)}</p>${attempt?.storageError?`<p class="inline-error" role="status">${esc(attempt.storageError)}</p>`:''}<details data-task-submission-reading="original"${receipt?' open':''}><summary id="task-submission-original-summary">查看原提交</summary><div id="task-submission-original-text" class="task-draft-comparison" data-task-submission-reading="original-text" data-task-submission-text data-task-submission-selectable tabindex="0" role="region" aria-labelledby="task-submission-original-summary">${esc(original)}</div>${profile?`<p>智能体：${esc(profile.name)} · v${profile.revision}</p>`:attempt?`<p>提交的智能体版本：v${attempt.payload.agent_revision}</p>`:''}</details>${latest?`<details data-task-submission-reading="configuration" open><summary id="task-submission-config-summary">当前智能体配置 · v${latest.revision}${latest.archived?' · 已归档':''}</summary><div id="task-submission-config-text" class="task-draft-comparison" data-task-submission-reading="config-text" data-task-submission-text tabindex="0" role="region" aria-labelledby="task-submission-config-summary">${esc(latest.name)}<p>${esc(typeof agentRuntimeLabel==='function'?agentRuntimeLabel(latest.runtime):latest.runtime)} · ${esc(latest.model)}</p><span id="task-submission-config-prompt" data-task-submission-selectable>${esc(latest.prompt)}</span><p>已启用 Skill：${esc((latest.skill_summaries||latest.skill_packages||[]).filter(s=>s.enabled).map(s=>s.ref).join('、')||'无')}</p><p>受控读取：${esc((latest.definition?.native_read_refs||[]).join('、')||'无')} · MCP：${esc((latest.mcp_servers||[]).filter(s=>s.enabled).map(s=>s.name).join('、')||'无')}</p></div></details>`:''}<div class="toolbar">${actions}</div>`;
 taskSubmissionContent(target,html);
 for(const button of $$('button',target)){if(taskJourney.submissionReviewing)button.setAttribute('aria-disabled','true');else button.removeAttribute('aria-disabled');}
 const review=$('#task-submission-review');if(review){review.textContent=taskJourney.submissionReviewing?'正在核对…':'核对提交结果';if(taskJourney.submissionReviewing)review.setAttribute('aria-busy','true');else review.removeAttribute('aria-busy');}
}
async function reviewTaskSubmission(){
 const attempt=taskJourney.submission;if(!attempt||taskJourney.saving||taskJourney.submissionReviewing)return;
 const scope=taskSubmissionScope(),selected=$('#task-agent').value,restoreFocus=$('#task-submission-status')?.contains?.(document.activeElement);taskJourney.submissionReviewing=true;renderTaskSubmission();
 const read=url=>api(url,undefined,15000,true,{workspace:scope.workspace,payload:undefined});
 try{
  let receipt;
  try{receipt=validateTaskSubmissionReceipt(await read('/api/task-submissions/'+encodeURIComponent(attempt.payload.request_id)),attempt,true);}
  catch(error){if(error.status!==404)throw error;}
  if(!taskSubmissionScopeMatches(scope)||taskJourney.submission!==attempt)return;
  if(receipt){$('#create-error').hidden=true;taskJourney.submissionIssue={receipt,message:'可以直接打开原任务，或保留当前目标另建任务。'};}
  else{
   taskJourney.submissionIssue={absent:true,message:'暂未找到不代表在途请求已停止。重试会沿用原编号。'};
   const latest=selected?await read('/api/agents/'+selected):null;
   if(!taskSubmissionScopeMatches(scope)||taskJourney.submission!==attempt)return;
   if($('#task-agent').value!==selected)taskJourney.submissionIssue.message='所选智能体已变化，请重新核对。';
   else{
    if(selected&&(!latest||latest.id!==selected||!Number.isSafeInteger(latest.revision)||latest.revision<1))throw Error('返回的智能体配置不匹配，请重新核对。');
    taskJourney.submissionIssue.latest=latest;
   }
  }
 }catch(error){if(taskSubmissionScopeMatches(scope)&&taskJourney.submission===attempt)taskJourney.submissionIssue={message:'核对暂未完成：'+error.message};}
 finally{
  if(taskSubmissionScopeMatches(scope)&&taskJourney.submission===attempt){
   const review=document.activeElement,follow=restoreFocus&&(review?.id==='task-submission-review'||review===document.body);
   taskJourney.submissionReviewing=false;renderTaskSubmission();
   if(follow&&$('#create-dialog').open){
    const action=$('#task-submission-open')||$('#task-submission-review');
    action?.focus({preventScroll:true});action?.scrollIntoView({block:'nearest',behavior:'instant'});
   }
  }
 }
}
function useReviewedTaskConfiguration(){
 const attempt=taskJourney.submission,latest=taskJourney.submissionIssue?.latest;
 if(!attempt||!latest||latest.archived||latest.id!==$('#task-agent').value||taskJourney.saving||taskJourney.submissionReviewing)return;
 const clean=!taskJourney.draftDirty&&!taskJourney.draftSaving&&!taskHasChanges();
 const goal=$('#task-goal').value;state.agents=[...(state.agents||[]).filter(a=>a.id!==latest.id),latest];updateTaskAgentOptions();$('#task-agent').value=latest.id;updateTaskAgent();$('#task-goal').value=goal;
 attempt.payload={...compactTaskFields(),request_id:attempt.payload.request_id};
 // Adoption belongs to this pending request. Do not implicitly replace the
 // active draft or advance the revision attached to the original cleanup.
 if(persistTaskSubmission(attempt)&&clean)taskJourney.initial=taskFormSnapshot();
 taskJourney.submissionIssue=null;
 $('#create-error').hidden=true;renderTaskSubmission();$('#task-goal').focus();
}
function retryTaskSubmission(){
 const attempt=taskJourney.submission;if(!attempt||taskJourney.saving||taskJourney.submissionReviewing||taskJourney.submissionIssue?.receipt)return;
 if(taskSubmissionIdentity(compactTaskFields())!==taskSubmissionIdentity(attempt.payload))return;
 taskJourney.submissionIssue=null;renderTaskSubmission();$('#create-form').requestSubmit();
}
function resolveAcceptedTaskSubmission(copy){
 const receipt=taskJourney.submissionIssue?.receipt;if(!receipt||taskJourney.saving||taskJourney.submissionReviewing)return;
 if(copy){clearTaskSubmission();taskJourney.submitKey=null;taskJourney.requestId=null;scheduleTaskDraftSave();$('#create-error').hidden=true;renderTaskSubmission();$('#task-goal').focus();toast('已准备新的任务设置，点击开始任务后创建。');return;}
 if(!taskRecovery.protectLaterEdits(receipt))return;
 taskSubmissionFinished(true,receipt.task_draft);$('#create-dialog').close();state.detail=receipt;navigate('workbench',receipt.run.run_id);
}
async function submitTaskForm(event){
 event.preventDefault();if(!taskSubmitGate(event))return;
 let saved=false;const form=event.target,scope=taskSubmissionScope(),buttons=$$('button[type=submit]',form);
 buttons.forEach(b=>{b.disabled=true;b.setAttribute('aria-busy','true');});$('#create-error').hidden=true;
 try{
  const simple=form.dataset.simple==='true';
  const data=simple?compactTaskPayload():{domain_pack_ref:form.domain_pack_ref.value,goal:form.goal.value,...(form.domain_pack_ref.value==='knowledge-answer@1.0.0'?{}:{change_id:form.change_id.value}),project_id:form.project_id.value,...(selectedTaskAgent()?{agent_id:selectedTaskAgent().id,agent_revision:selectedTaskAgent().revision}:{}),...(taskJourney.sourceRun?.run_id?{source_run_id:taskJourney.sourceRun.run_id}:{}),...taskDraftCleanupFields(),mcp_consent:form.mcp_consent.checked,runtime:form.planner.value,runtime_revision:state.runtimeConfig.settings.revision,scenario:form.scenario.value,grant:form.grant.checked,consent:form.consent.checked,budget:{max_steps:Number(form.max_steps.value),max_wall_seconds:Number(form.max_wall_seconds.value)},start:event.submitter?.value!=='save'};
  const attempt=simple?taskJourney.submission:null;freezeTaskForm(true);renderTaskDraftStatus();if(simple)updateCompactTask();
  const created=await api(simple?'/api/tasks':'/api/runs',data,15000,true,{workspace:scope.workspace,payload:JSON.stringify(data)});
  if(!taskSubmissionScopeMatches(scope)||simple&&taskJourney.submission!==attempt)return;
  if(simple)validateTaskSubmissionReceipt(created,attempt);else if(!taskSubmissionIdentifier(created?.run?.run_id))throw taskSubmissionReceiptError();
  saved=true;taskSubmissionFinished(true,created.task_draft);$('#create-dialog').close();state.detail=created;navigate('workbench',created.run.run_id);
 }catch(error){
  if(!taskSubmissionScopeMatches(scope))return;
  const message=form.dataset.simple==='true'&&!error.status&&error.code!=='task_submission_receipt_mismatch'?'未收到任务回执，请核对提交结果或沿用原编号重试。':error.message;
  $('#create-error').textContent=message;$('#create-error').hidden=false;$('#create-error').focus();
  if(form.dataset.simple==='true'&&taskJourney.submission)taskJourney.submissionIssue={message};
 }finally{
  if(taskSubmissionScopeMatches(scope)){buttons.forEach(b=>{b.disabled=false;b.removeAttribute('aria-busy');});taskSubmissionFinished(saved);renderTaskSubmission();}
 }
}
document.addEventListener('click',event=>{
 if(event.target.closest('[data-task-submission-review]'))reviewTaskSubmission();
 if(event.target.closest('[data-task-submission-use]'))useReviewedTaskConfiguration();
 if(event.target.closest('[data-task-submission-retry]'))retryTaskSubmission();
 if(event.target.closest('[data-task-submission-open]'))resolveAcceptedTaskSubmission(false);
 if(event.target.closest('[data-task-submission-copy]'))resolveAcceptedTaskSubmission(true);
});
for(const name of ['input','change','compositionend'])$('#create-form').addEventListener(name,event=>captureTaskSubmissionEditing(!event.isComposing&&!state.composing));
window.addEventListener('pagehide',()=>captureTaskSubmissionEditing(false));
window.addEventListener('beforeunload',event=>{if(!captureTaskSubmissionEditing(false)){event.preventDefault();event.returnValue='';}});
