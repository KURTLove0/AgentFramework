'use strict';

// A tab copy guards the interval before a confirmed autosave, including conflicts.
// Only a server draft explicitly adopted in this editor may be cleared on submit.
const taskRecovery=(()=>{
 const store=taskRecoveryStore;
 let active=null,listed=new Map();
 function scope(){
  const {tenant,principal,workspace,project}=taskSubmissionScope();
  return {tenant,principal,workspace,project};
 }
 function editing(){
  return active&&taskJourney.initial&&($('#create-dialog').open||taskJourney.returnToTask)&&
   active.scope.workspace===taskJourney.workspace&&store.prefix(active.scope)===store.prefix(scope());
 }
 function reset(entry){
  taskJourney.agentReview=null;
  active={scope:scope(),entry:entry||null,error:null};
 }
 function status(){
  const message=$('#task-local-status'),keep=$('#task-keep-local');
  const blocked=taskJourney.saving||taskJourney.draftSaving||taskJourney.draftDiscarding||taskJourney.stashing;
  message.hidden=!active?.error;
  if(!message.hidden){
   const text=active.error==='remove'?'旧副本未能移除。刷新后如再次看到它，请核对内容。':
    '浏览器未能保留本页的最新输入。请先复制目标或暂存，再刷新或离开。';
   if(message.firstElementChild.textContent!==text)message.firstElementChild.textContent=text;
   $('#task-local-retry').disabled=!!blocked;
  }
  keep.hidden=!!(taskJourney.submission||!taskJourney.draftIssue||!active?.entry||active.error);
  keep.disabled=!!blocked;
  return active?.error?'error':active?.entry?'saved':'';
 }
 function capture(accepted=false){
  if(!editing()||taskJourney.submission&&!accepted||taskJourney.saving||taskJourney.draftDiscarding)return false;
  // Keep the v1 tab format readable by earlier builds.
  const field=$('#task-goal'),{agent_revision:agentRevision,...draft}=taskDraftPayload();
  const position={start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection,top:Math.max(0,field.scrollTop)};
  const settings={draft,position,agentRevision:agentRevision??null,
   ownsDraft:!!taskJourney.ownsDraft,revision:taskJourney.serverRevision};
  try{
   active.entry=store.write(active.scope,active.entry,settings);
   active.error=null;return true;
  }catch{
   active.error='write';return false;
  }
 }
 function retire(){
  if(!active)return true;
  try{
   if(active.entry)store.remove(scope(),active.entry);
   active.entry=null;active.error=null;return true;
  }catch{
   active.error='remove';return false;
  }
 }
 function finish(){
  if(!retire())toast('操作已完成，本页旧副本未能移除。请回工作台核对。');
 }
 function switchToSaved(){
  if(active?.error==='write'&&!capture()){
   $('#task-local-retry').focus();
   return false;
  }
  if(active?.entry){
   reset();
   toast('原来的本页副本仍可从工作台恢复。');
  }
  return true;
 }
 function reference(){
  const row=active?.entry?.data;
  return row?{id:row.id,stamp:row.stamp}:undefined;
 }
 function resumeSubmission(ref){
  if(!ref)return;
  try{
   const match=store.read(scope()).find(({data})=>data.id===ref.id&&data.stamp===ref.stamp);
   if(match){active.entry=match;retire();}
  }catch{/* The pending request is still authoritative when the copy is unavailable. */}
 }
 function hasLaterEdits(receipt){
  const current=taskSubmissionEditing(),run=receipt.run;
  return current.goal.trim()!==run.task.goal.trim()||current.agent_id!==run.snapshot.agent_profile.id||
   current.agent_revision!==run.snapshot.agent_profile.revision||current.source_run_id!==(run.task.source_run_id||null);
 }
 function protectLaterEdits(receipt){
  if(!hasLaterEdits(receipt))return true;
  if(!capture(true)){
   renderTaskDraftStatus();
   $('#task-local-retry').focus();
   return false;
  }
  // Opening the accepted task retires the submission, not later work.
  active.entry=null;
  return true;
 }
 function beforeLeave(){
  if(editing()&&!taskJourney.submission&&!taskJourney.saving&&
    (taskHasChanges()||taskJourney.draftDirty||active.error==='write'))capture();
 }
 function check(entry){
  try{if(!readTaskSubmission()&&store.current(scope(),entry))return;}catch{}
  throw Error('本页副本已变化或无法读取。请返回工作台刷新后重新核对。');
 }
 function restore(entry,saved){
  const {draft,revision,ownsDraft,agentRevision}=entry.data;
  applyTaskDraft({...draft,agent_revision:agentRevision});
  taskJourney.ownsDraft=false;
  // A local record is never proof of ownership. Show both versions even for
  // identical text: the commit may have arrived just before the reload.
  if(saved.draft||saved.revision!==revision||ownsDraft){
   taskJourney.draftIssue={
    kind:ownsDraft&&revision!==saved.revision||!saved.draft?'conflict':'existing',latest:saved,
    message:saved.draft?'已恢复本页副本。直接开始任务会保留原草稿。':
     '原草稿已移除。请核对后再决定是否保存本页设置。'
   };
  }
  return !!taskJourney.agentReview;
 }
 function resumed(entry,changed){
  const note=$('#task-return-note'),field=$('#task-goal'),{position}=entry.data;
  note.textContent=changed?'已恢复目标。原智能体配置有变或已不可用，请重新选择。':
    taskJourney.draftIssue?'已恢复本页副本。请核对任务目标和执行智能体。':'已恢复本页设置，任务尚未开始。';
  note.hidden=!!taskJourney.draftIssue&&!changed;
  if(!taskJourney.draftIssue&&!changed)scheduleTaskDraftSave();
  field._updateMeter?.();field.focus({preventScroll:true});
  field.setSelectionRange(position.start,position.end,position.direction);
  field.scrollTop=position.top;
  const body=$('#task-purpose'),atEnd=position.end===field.value.length||field.scrollTop>0&&field.scrollTop+field.clientHeight>=field.scrollHeight-2;
  field.scrollIntoView({block:field.offsetHeight>body.clientHeight?(atEnd?'end':'start'):'nearest',behavior:'instant'});
  const info=$('#task-agent-info');
  if(changed&&info.getBoundingClientRect().bottom-field.getBoundingClientRect().top+16<body.clientHeight){
   info.scrollIntoView({block:'nearest',behavior:'instant'});
  }
 }
 function keep(){
  if(!editing()||taskJourney.submission||taskJourney.saving||taskJourney.stashing||taskJourney.draftSaving||taskJourney.draftDiscarding)return;
  if(!capture()){renderTaskDraftStatus();$('#task-local-retry').focus();return;}
  clearTimeout(taskJourney.draftTimer);
  taskJourney.initial='';taskJourney.draftDirty=false;taskJourney.returnToTask=false;
  $('#create-dialog').close();
  toast('已保留在当前标签页，可回工作台继续。关闭标签页前请先暂存。');
 }
 function preview(entry,first){
  const {id,draft,updatedAt}=entry.data,suffix=first?'':'-'+id;
  const text=draft.goal.replace(/\s+/g,' ').trim()||'尚未填写任务目标';
  return `<div class="task-local-row">
   <div class="task-local-text"><small class="draft-resume-preview" id="task-local-goal${suffix}" dir="auto">${esc(text)}</small>
    <small>${esc(time(updatedAt/1000,true))} · 仅在当前标签页保留</small></div>
   <div class="toolbar">
    <button type="button" class="text-button" id="workbench-discard-task-local${suffix}" data-workbench-entry data-task-local-discard="${id}" aria-describedby="task-local-goal${suffix}">移除副本</button>
    <button type="button" class="button ${first?'primary':'secondary'}" id="workbench-restore-task-local${suffix}" data-workbench-entry data-task-local-restore="${id}" aria-describedby="task-local-goal${suffix}">恢复本页设置${icon('arrow')}</button>
   </div>
  </div>`;
 }
 function banner(){
  let entries;
  try{entries=store.read(scope());}catch{
   return '<p class="notice warning" role="status">暂时无法读取当前标签页的任务副本，请检查浏览器存储权限后刷新。</p>';
  }
  listed=new Map(entries.map(entry=>[entry.data.id,entry]));
  if(!entries.length)return '';
  const [first,...others]=entries;
  return `<section id="task-local-resume" class="journey-return draft-resume" aria-labelledby="task-local-heading">
   <strong id="task-local-heading">${icon('file')}本页未保存的任务设置</strong>
   ${preview(first,true)}
   ${others.length?`<details id="task-local-others" data-key="task-local-others"><summary>其他本页副本（${others.length}）</summary>${others.map(entry=>preview(entry,false)).join('')}</details>`:''}
  </section>`;
 }
 function discard(button,entry){
  const saved=captureTaskDialogReturn(button),dialog=$('#confirm-dialog'),submit=$('#confirm-submit');
  $('#confirm-title').textContent='移除本页副本？';
  $('#confirm-body').innerHTML=`<p>只移除当前标签页中的这份设置。已保存的草稿和其他副本会保留。</p>
   <div class="task-draft-comparison" tabindex="0" role="region" aria-label="即将移除的任务目标">${esc(entry.data.draft.goal||'尚未填写任务目标')}</div>`;
  $('#confirm-error').hidden=true;
  submit.disabled=false;submit.className='button danger';submit.textContent='移除副本';
  submit.onclick=()=>{
   try{check(entry);store.remove(scope(),entry);}
   catch{
    const error=$('#confirm-error');error.textContent='未能移除副本。请检查存储权限或刷新后重新核对。';error.hidden=false;error.focus();return;
   }
   dialog.close();state.fingerprint='';render();toast('已移除本页副本。');
  };
  dialog.addEventListener('close',()=>{submit.onclick=null;restoreTaskDialogReturn(saved,dialog);},{once:true});
  dialog.showModal();dialog.querySelector('[data-close]').focus();
 }
 document.addEventListener('click',event=>{
  const button=event.target.closest('[data-task-local-restore],[data-task-local-discard]');
  if(!button||button.disabled||taskJourney.opening||$('dialog[open]'))return;
  const entry=listed.get(button.dataset.taskLocalRestore||button.dataset.taskLocalDiscard);
  try{check(entry);}catch(error){toast(error.message);return;}
  if(button.hasAttribute('data-task-local-restore'))void newTask({localCopy:entry},button);
  else discard(button,entry);
 });
 $('#task-keep-local').addEventListener('click',keep);
 $('#task-local-retry').addEventListener('click',()=>{
  if(!editing())return;
  const ok=active.error==='remove'?retire():capture(!!taskJourney.submissionIssue?.receipt);
  renderTaskDraftStatus();
  if(ok)$('#task-goal').focus();
 });
 $('#create-form').addEventListener('input',event=>{if(event.isComposing){capture();status();}});
 window.addEventListener('pagehide',beforeLeave);
 window.addEventListener('beforeunload',beforeLeave);
 return {banner,reset,capture,retire,finish,switchToSaved,status,check,restore,resumed,
  reference,resumeSubmission,hasLaterEdits,protectLaterEdits};
})();
