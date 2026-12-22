'use strict';

// The comparison is a snapshot. Neither source is edited in place, and the
// result stays private to this page until the user explicitly saves it.
const chatDraftReview=(()=>{
 const el=id=>document.getElementById('chat-draft-'+id);
 const dialog=el('dialog'),body=dialog.querySelector('.dialog-body'),result=el('result');
 const refresh=dialog.querySelector('[data-chat-draft-review]');
 const limit=16000,held=new Map();
 let view=null;

 function current(r){
  return !!r&&r===view&&dialog.open&&r.route===state.routeVersion&&r.scope===taskChatScope()&&
   chatDraftRecords.get(r.scope)===r.record;
 }
 function dirty(){return view?.merge&&view.initial!==result.value;}
 function feedback(error='',note=''){
  el('review-error').hidden=!error;el('review-error').textContent=error;
  el('hint').hidden=!!error;
  el('hint').textContent=note||(!navigator.locks?.request?
   '此浏览器无法协调多页保存。可以手动复制合并稿。':
   view.merge?'保存会更新本页和共享草稿，不会发送。':'保存只更新浏览器中的草稿，不会发送消息。');
  if(error)el('review-error').scrollIntoView({block:'nearest'});
 }
 function source(){return el(view.source);}
 function updateControls(){
  const r=view,locked=!!r.request,canSave=!!navigator.locks?.request&&!locked;
  el('adopt').disabled=locked;el('save').disabled=!canSave;
  el('merge').disabled=locked;refresh.disabled=locked;
  result.readOnly=locked;
  dialog.setAttribute('aria-busy',String(locked));
  el('save').textContent=locked&&!r.merge?'正在保存…':'保存本页内容';
  el('apply').textContent=locked?'正在保存…':'保存合并稿';
  if(!r.merge)return;
  const len=result.value.length,extra=len-limit,blank=!result.value.trim();
  const selected=source().selectionStart!==source().selectionEnd;
  el('count').textContent=len+' / '+limit;
  el('limit').textContent=extra>0?'超出 '+extra+' 个字符，请缩短':blank?'请填写合并稿':'';
  result.setAttribute('aria-invalid',String(extra>0||blank));
  el('apply').disabled=!canSave||extra>0||blank;
  el('undo').disabled=locked||!r.undo;
  el('insert').disabled=el('append').disabled=locked||!source().value;
  const label=(result.selectionStart===result.selectionEnd?'插入':'替换为')+(selected?'所选文字':'全文');
  if(el('insert').textContent!==label)el('insert').textContent=label;
 }
 function layout(){
  const r=view;
  el('title').textContent=r.merge?'合并未发送的草稿':'核对未发送的草稿';
  el('help').textContent=r.merge?'选取原文，插入光标处或替换合并稿中的选区。':
   '使用共享草稿会替换本页输入。也可以合并两份内容。';
  dialog.classList.toggle('is-merging',r.merge);
  for(const id of ['sources','transfer','edit'])el(id).hidden=!r.merge;
  for(const id of ['local','remote']){
   el(id).closest('label').hidden=r.merge&&r.source!==id;
   el('view-'+id).setAttribute('aria-pressed',String(r.source===id));
  }
  el('choices').hidden=r.merge;el('actions').hidden=!r.merge||!!r.exit;
  el('confirm').hidden=!r.exit;body.inert=!!r.exit;
  updateControls();
 }
 function readSources(r,shared){
  r.local=r.record.text;r.shared=shared;
  for(const [id,text] of [['local',r.local],['remote',shared.text]]){
   const input=el(id);
   if(input.value!==text){input.value=text;input.setSelectionRange(0,0);input.scrollTop=0;}
   input.placeholder=id==='local'?'本页没有输入':'共享草稿已清空';
  }
  el('remote-label').textContent=shared.text?'此浏览器中的共享草稿':'共享草稿已清空';
 }
 function open(repair=null){
  if(view||dialog.open)return;
  const record=readChatDraft();if(!record)return;
  let shared;
  try{shared=readSharedChatDraft(record.scope);}
  catch{toast('无法读取共享草稿，请先复制本页输入再重试。');return;}
  view={scope:record.scope,route:state.routeVersion,record,merge:false,source:'remote'};
  readSources(view,shared);layout();feedback();body.scrollTop=0;dialog.showModal();
  const saved=held.get(view.scope);
  if(repair){
   view.repair=repair;
   startMerge({text:repair.text,start:0,end:0,top:0});
   feedback('','已带入副本原文。保存会更新本页、共享草稿和异常副本。');
   return;
  }
  if(saved){
   held.delete(view.scope);view.repair=saved.repair;startMerge(saved);
   feedback('','已恢复合并稿，两份原文已更新，请核对后保存。');
  }
 }
 function recheck(){
  if(!current(view)||view.request||view.exit)return;
  try{
   const shared=readSharedChatDraft(view.scope);
   if(view.merge){
    if(shared.token!==view.shared.token)view.source='remote';
    else if(view.record.text!==view.local)view.source='local';
   }
   readSources(view,shared);layout();
   feedback('',view.merge?'已重新读取原文，合并稿保持不变。请核对后保存。':'已重新读取两份草稿。');
  }catch{feedback('无法重新读取共享草稿，已保留当前内容，请稍后重试。');}
 }
 function startMerge(saved){
  view.merge=true;view.source='remote';view.undo=null;
  result.value=view.local;view.initial=result.value;
  if(saved)result.value=saved.text;
  layout();feedback();body.scrollTop=0;
  result.focus({preventScroll:true});
  result.setSelectionRange(saved?.start??result.value.length,saved?.end??result.value.length,saved?.direction);
  result.scrollTop=saved?.top??result.scrollHeight;
 }
 function snapshot(){
  return {text:result.value,start:result.selectionStart,end:result.selectionEnd,direction:result.selectionDirection,
   top:result.scrollTop,travel:Math.max(1,result.scrollHeight-result.clientHeight)};
 }
 function undo(){
  const old=view.undo;if(!old)return;
  view.undo=null;result.value=old.text;
  result.focus();result.setSelectionRange(old.start,old.end,old.direction);result.scrollTop=old.top;
  updateControls();feedback();
 }
 function insert(append){
  const from=source(),prior=snapshot(),whole=from.value;
  const selected=from.selectionStart!==from.selectionEnd;
  const piece=append||!selected?whole:whole.slice(from.selectionStart,from.selectionEnd);
  if(!piece)return;
  const start=append?prior.text.length:prior.start,end=append?start:prior.end;
  const join=append&&start&&!prior.text.endsWith('\n')&&!piece.startsWith('\n')?'\n':'';
  const extra=prior.text.length-end+start+join.length+piece.length-limit;
  if(extra>0){feedback('插入后将超出 '+extra+' 个字符。请缩短合并稿或选取较少文字，原内容已保留。');return;}
  view.undo=prior;
  result.focus();
  result.setRangeText(join+piece,start,end,'end');
  if(append||start===prior.text.length)result.scrollTop=result.scrollHeight;
  updateControls();feedback();
 }
 function cancelRequest(r){
  const request=r.request;
  r.request=null;request?.abort();
 }
 function close(returnFocus=true){
  const r=view;if(!r)return;
  cancelRequest(r);view=null;dialog.close();
  for(const id of ['local','remote','result'])el(id).value='';
  if(returnFocus&&r.scope===taskChatScope()&&r.route===state.routeVersion&&!document.querySelector('dialog[open]')){
   (document.querySelector('#chat-draft-status [data-chat-draft-review]')||document.getElementById('task-chat-input'))?.focus();
  }
 }
 function leave(){
  hideRepair(false);
  if(!view)return;
  if(dirty())held.set(view.scope,{...snapshot(),repair:view.repair});
  close(false);
 }
 function finishExit(exit){
  if(exit==='close'){close();return;}
  view.exit=null;view.merge=false;view.undo=null;view.repair=null;result.value='';
  layout();feedback();el('merge').focus();
 }
 function askExit(exit){
  cancelRequest(view);
  if(!dirty()){finishExit(exit);return;}
  view.exit=exit;layout();el('keep').focus();
 }
 function keep(){
  view.exit=null;layout();feedback();result.focus();
 }
 function validate(r,shared){
  if(!current(r))throw Error('当前任务已变化，请返回原任务重新核对。');
  const input=document.getElementById('task-chat-input');
  if(r.record.text!==r.local||input?.dataset.chatDraftScope!==r.scope||input.value!==r.local){
   throw Error('本页输入已变化，请重新核对。');
  }
  if(shared.token!==r.shared.token)throw Error('共享草稿又有更新，请重新核对；本页输入没有覆盖它。');
 }
 function finish(r){
  close(false);state.fingerprint='';render();
  if(typeof closeTaskSearch==='function')closeTaskSearch({compose:true});
  const input=document.getElementById('task-chat-input');
  if(input&&!input.disabled){
   input.focus({preventScroll:true});restoreTaskEditor();
   if(r.merge){
    const saved=r.selection;
    input.setSelectionRange(saved.start,saved.end,saved.direction);
    input.scrollTop=saved.top/saved.travel*(input.scrollHeight-input.clientHeight);
   }
   input.form?.scrollIntoView({block:'nearest',behavior:'instant'});
  }else document.getElementById('task-message-list')?.focus();
 }
 function adopt(){
  const r=view;
  try{
   const shared=readSharedChatDraft(r.scope);validate(r,shared);
   markTaskMessageEdited(r.scope);acceptChatDraftVersion(r.record,shared);
  }catch(error){feedback(error.message);return;}
  finish(r);
 }
 async function save(){
  const r=view;
  if(!current(r)||r.request||r.exit||!navigator.locks?.request)return;
  const text=r.merge?result.value:r.local;
  if(r.merge&&(!text.trim()||text.length>limit))return;
  const request=r.request=new AbortController();
  r.selection=snapshot();updateControls();feedback('','正在等待其他页面保存。关闭可取消本次等待。');
  try{
   await navigator.locks.request(chatDraftSharedKey(r.scope),{signal:request.signal},()=>{
    if(r.request!==request||!current(r))return;
    const shared=readSharedChatDraft(r.scope);validate(r,shared);
    if(r.merge&&result.value!==text)throw Error('合并稿已变化，请核对后再保存。');
    if(r.repair)checkProtectedCopy(r.record,r.repair.raw);
    const version=storeChatDraftVersion(r.scope,shared,text,r.merge?Date.now():r.record.updated_at);
    if(r.merge)markTaskMessageEdited(r.scope);
    acceptChatDraftVersion(r.record,version);
    // Navigation may read the editor before the lock promise settles.
    // Keep that read from publishing the pre-merge text again.
    if(r.merge)document.getElementById('task-chat-input').value=text;
    if(r.repair){
     // Shared storage has committed. A second failure must preserve the
     // damaged record and must not turn this into a retry of that commit.
     try{storeChatDraftTab(r.record);}catch{r.partial=true;}
    }
   });
  }catch(error){
   if(r.request!==request||!current(r))return;
   r.request=null;updateControls();
   feedback(error.name==='QuotaExceededError'?'浏览器存储空间不足，草稿未保存。请复制备份，腾出空间后重试。':
    error instanceof DOMException?'浏览器无法写入草稿，请复制备份后重试。':error.message);
   return;
  }
  if(r.request!==request||!current(r))return;
  r.request=null;finish(r);toast(r.partial?'共享草稿已保存，标签页副本替换失败，原记录已保留。':
   r.merge?'合并稿已保存，尚未发送。':'本页草稿已保存，尚未发送。');
 }

 // Keep the unreadable bytes in place. Salvage only the text field from
 // a known, correctly scoped schema, never a stamp or an embedded base.
 const repairEl=id=>el('repair-'+id),panel=repairEl('dialog'),preview=repairEl('text');
 let inspection=null;
 function checkProtectedCopy(record,raw){
  if(!record.tabProtected||sessionStorage.getItem(chatDraftTabKey(record.scope))!==raw){
   throw Error('异常副本已经变化，请关闭窗口重新检查。');
  }
 }
 function hideRepair(restore=true){
  if(!inspection)return;
  const r=inspection;inspection=null;
  panel.close();preview.value='';
  if(restore&&r.route===state.routeVersion&&r.record.scope===taskChatScope()){
   (document.querySelector('#chat-draft-status [data-chat-draft-repair]')||document.getElementById('task-chat-input'))?.focus();
  }
 }
 function confirmRepair(confirm){
  repairEl('warning').hidden=repairEl('confirm').hidden=!confirm;
  repairEl('use').hidden=confirm||!inspection.text||held.has(inspection.record.scope);
  repairEl('remove').hidden=confirm||!inspection.replace;
  repairEl('cancel').textContent=confirm?'保留原副本':'返回';
  if(confirm){
   repairEl('cancel').focus();
   repairEl('warning').scrollIntoView({block:'nearest'});
  }
 }
 function inspectTab(){
  const record=readChatDraft();
  if(!record?.tabProtected||view||inspection)return;
  const r=inspection={record,route:state.routeVersion,local:record.text,replace:false};
  let note;
  try{
   r.raw=sessionStorage.getItem(chatDraftTabKey(record.scope));
   try{
    decodeChatDraftTab(record.scope,r.raw);
    note='副本已变化。请先复制当前输入，再刷新页面读取最新状态。';
    r.replace=r.raw===null;
   }catch{
    r.replace=true;
    r.text=recoverableChatDraftText(record.scope,r.raw);
    note=r.text?'副本的版本信息无法识别。可先复制原文，或将原文带入合并稿，核对后再保存。':
     '无法确认副本的内容或归属，原记录已保留。可以返回，或用当前输入替换它。';
    if(held.has(record.scope))note+=' 本页还有未保存的合并稿，请先回到「核对草稿」处理。';
   }
  }catch{note='暂时无法读取标签页存储。请先复制当前输入，再检查浏览器的存储设置。';}
  repairEl('note').textContent=note;
  preview.value=r.text||'';preview.closest('label').hidden=!r.text;
  repairEl('error').hidden=true;confirmRepair(false);
  panel.showModal();panel.querySelector('.dialog-body').scrollTop=0;
 }
 panel.addEventListener('click',event=>{
  const r=inspection,button=event.target.closest('button');
  if(!r||!button||button.hidden)return;
  if(button===repairEl('close'))return hideRepair();
  if(button===repairEl('cancel')){
   if(!repairEl('confirm').hidden){confirmRepair(false);repairEl('remove').focus();return;}
   return hideRepair();
  }
  if(r.route!==state.routeVersion||r.record.scope!==taskChatScope()||chatDraftRecords.get(r.record.scope)!==r.record)return hideRepair(false);
  try{
   checkProtectedCopy(r.record,r.raw);
   if(r.record.text!==r.local)throw Error('本页输入有变化，请重新检查。');
   if(button===repairEl('remove')&&r.replace)confirmRepair(true);
   if(button===repairEl('confirm')&&r.replace){
    storeChatDraftTab(r.record);
    syncChatDraftNotice(r.record);hideRepair();toast('已替换本标签页的副本，未修改共享草稿。');
   }
   if(button===repairEl('use')&&r.text&&!held.has(r.record.scope)){
    hideRepair(false);open({raw:r.raw,text:r.text});
   }
  }catch(error){
   const message=repairEl('error');
   message.textContent=error instanceof DOMException?'浏览器无法更新标签页副本。原记录已保留，请先复制备份再重试。':error.message;
   message.hidden=false;message.scrollIntoView({block:'nearest'});
  }
 });
 panel.addEventListener('close',()=>{if(!panel.open)hideRepair();});

 document.addEventListener('click',event=>{
  if(event.target.closest('#chat-draft-status [data-chat-draft-repair]'))inspectTab();
  if(event.target.closest('#chat-draft-status [data-chat-draft-review]'))open();
 });
 dialog.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button||!current(view)||button.disabled)return;
  if(button===el('close')||button===el('return')){askExit('close');return;}
  if(button===el('back')){askExit('back');return;}
  if(view.exit){
   if(button===el('keep'))keep();
   if(button===el('discard'))finishExit(view.exit);
   return;
  }
  if(view.request)return;
  if(button===refresh)recheck();
  else if(button===el('merge'))startMerge();
  else if(button===el('adopt'))adopt();
  else if(button===el('apply')||button===el('save'))void save();
  else if(button===el('insert')||button===el('append'))insert(button===el('append'));
  else if(button===el('undo'))undo();
  else if(button===el('view-local')||button===el('view-remote')){
   view.source=button===el('view-local')?'local':'remote';layout();
  }
 });
 dialog.addEventListener('cancel',event=>{
  if(!view)return;
  event.preventDefault();
  if(view.exit)keep();else askExit('close');
 });
 dialog.addEventListener('close',()=>{if(!dialog.open&&view)leave();});
 result.addEventListener('input',()=>{
  if(!current(view)||!view.merge)return;
  view.undo=null;updateControls();
 });
 for(const input of [result,el('remote'),el('local')]){
  input.addEventListener('selectionchange',()=>{if(current(view)&&view.merge)updateControls();});
 }
 window.addEventListener('beforeunload',event=>{
  if(!dirty()&&!held.size)return;
  event.preventDefault();event.returnValue='';
 });
 return {leave,hasMerge:scope=>held.has(scope)};
})();
