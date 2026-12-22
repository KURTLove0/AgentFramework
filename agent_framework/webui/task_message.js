'use strict';
// The editor draft may change; an unresolved send keeps its original identity.
function taskMessageScope(){return {tenant:state.meta?.tenant,principal:state.meta?.principal,workspace:state.workspaceId,task:state.detail?.conversation?.id};}
function taskMessageKey(scope=taskMessageScope()){return Object.values(scope).every(Boolean)?'task-message:v1:'+JSON.stringify([scope.tenant,scope.principal,scope.workspace,scope.task]):null;}
function taskMessageCurrent(record){return taskMessageKey(record.scope)===taskMessageKey()&&taskChatUI.pending.get(taskChatScope())===record;}
function taskMessageRetryNumber(payload){const match=/^retry:([1-9][0-9]*)$/.exec(payload?.request_id||'');return match&&Number.isSafeInteger(Number(match[1]))?Number(match[1]):null;}
function taskMessageSubmissionPath(record){
 const retryOf=taskMessageRetryNumber(record.payload);
 return '/api/tasks/'+encodeURIComponent(record.scope.task)+(retryOf?'/messages/'+retryOf+'/retry':'/message-submissions/'+encodeURIComponent(record.payload.request_id));
}
// Ignore only the exact resolved copy if storage refused to remove it. A later
// send (even a retry of the same turn) owns its own recovery record.
const taskMessageCleanup=new Map();
const resolvedTaskMessageCopy=JSON.stringify({resolved:true});
function persistTaskMessage(record){
 const key=taskMessageKey(record.scope),raw=JSON.stringify({scope:record.scope,payload:record.payload,edited:!!record.edited,abandonRequested:!!record.abandonRequested});
 try{
  sessionStorage.setItem(key,raw);
  record.stored=raw;record.storageError=null;taskMessageCleanup.delete(key);
 }catch{record.storageError='浏览器无法保存本次操作。请保留本页，完成核对后再刷新。';}
}
function removeTaskMessageCopy(key,stored){
 if(!stored)return;
 try{
  if(sessionStorage.getItem(key)===stored)sessionStorage.removeItem(key);
  if(sessionStorage.getItem(key)===stored)throw Error('发送记录仍未清理');
  taskMessageCleanup.delete(key);
 }catch{
  // If only removal failed, replace the text with a non-replayable marker.
  // Reloading must never turn a resolved request into a new pending send.
  try{
   if(sessionStorage.getItem(key)===stored){
    sessionStorage.setItem(key,resolvedTaskMessageCopy);
    stored=resolvedTaskMessageCopy;
   }
  }catch{/* Both writes failed. Suppress this exact copy until reload. */}
  taskMessageCleanup.set(key,stored);
 }
}
// A later draft can be identical to the submitted text. Only remember that it
// was edited, keeping the original request and the server contract unchanged.
function markTaskMessageEdited(scope){
 const pending=taskChatUI.pending.get(scope);
 if(!pending||pending.edited||taskMessageRetryNumber(pending.payload))return;
 pending.edited=true;persistTaskMessage(pending);
}
function validSavedTaskMessage(value,key){
 const p=value?.payload;
 return !!value?.scope&&taskMessageKey(value.scope)===key&&!!p&&
  Object.keys(p).sort().join(',')==='content,request_id,revision'&&
  typeof p.content==='string'&&!!p.content.trim()&&p.content.length<=16000&&
  typeof p.request_id==='string'&&(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(p.request_id)||!!taskMessageRetryNumber(p))&&
  Number.isSafeInteger(p.revision)&&p.revision>=1;
}
function decodeTaskMessage(raw,key){
 if(!raw||raw.length>100000)return null;
 try{
  const value=JSON.parse(raw);
  return validSavedTaskMessage(value,key)?value:null;
 }catch{return null;}
}
function restoreTaskMessage(){
 const scope=taskChatScope(),key=taskMessageKey();if(!scope||!key||taskChatUI.pending.has(scope))return;
 let raw;try{raw=sessionStorage.getItem(key);}catch{return;}
 if(raw===resolvedTaskMessageCopy){taskMessageCleanup.set(key,raw);return;}
 if(raw===taskMessageCleanup.get(key))return;
 taskMessageCleanup.delete(key);
 const value=decodeTaskMessage(raw,key);if(!value)return;
 const abandonRequested=value.abandonRequested===true;
 taskChatUI.pending.set(scope,{scope:taskMessageScope(),chatScope:scope,payload:value.payload,edited:value.edited===true,stored:raw,abandonRequested,sending:false,reviewing:false,
  error:abandonRequested?'上次放弃发送的结果尚未确认。请先核对原消息。':'上次发送结果尚未核对。原消息已保留，读取不会再次发送。'});
}
function taskMessagePending(){restoreTaskMessage();return taskChatUI.pending.get(taskChatScope());}
function taskMessageBlocked(){return !!taskMessagePending();}
function taskMessageHelp(){
 const pending=taskMessagePending();
 if(pending?.sending)return '发送期间可以继续编辑';
 if(pending?.abandoning)return '正在确认是否已收到原消息';
 if(pending?.reviewing)return '正在核对，暂时无法发送';
 if(pending?.receipt)return '返回对话后可继续发送';
 return '核对后可继续发送';
}
function taskMessageActions(record){
 if(record.sending||record.reviewing)return '';
 if(record.confirming)return `<div class="toolbar">
  <button type="button" class="button secondary" id="task-message-abandon-back">取消</button>
  <button type="button" class="button primary" id="task-message-abandon-confirm" aria-describedby="task-message-abandon-note">确认放弃</button>
 </div>`;
 const canRetry=record.absent&&!record.abandonRequested&&record.review?.conversation.can_reply;
 return `<div class="toolbar">
  ${record.receipt?'<button type="button" class="button primary" id="task-message-resolve" data-message-resolve>返回对话</button>':''}
  <button type="button" class="button ${record.receipt||record.absent?'secondary':'primary'}" id="task-message-review" data-message-review>${record.receipt||record.absent?'重新核对':'核对发送结果'}</button>
  ${canRetry?'<button type="button" class="button secondary" id="task-message-retry" data-message-retry>重试原消息</button>':''}
  ${record.absent?'<button type="button" class="text-button" id="task-message-abandon">放弃本次发送</button>':''}
 </div>`;
}
function renderTaskMessageRecovery(){
 const record=taskMessagePending();
 const cleanup=taskMessageCleanup.get(taskMessageKey());
 if(!record)return cleanup?`<section class="task-message-recovery" id="task-message-status" aria-label="发送记录清理">
  <p role="status">发送结果已确认，可以继续对话。浏览器未能清理本页记录。${cleanup===resolvedTaskMessageCopy?'':'刷新后可能需要再次核对。'}</p>
  <button type="button" class="text-button" id="task-message-cleanup">重试清理本页记录</button>
 </section>`:'';
 const busy=record.sending||record.reviewing,receipt=record.receipt,retryOf=taskMessageRetryNumber(record.payload);
 const turn=receipt&&record.review?.conversation?.turns.find(t=>t.number===receipt.turn);
 const title=record.sending?'正在发送…':record.abandoning?'正在确认放弃…':record.reviewing?'正在核对发送结果…':record.confirming?'放弃本次发送？':receipt?'第 '+receipt.turn+' 轮已收到原消息':record.absent?'暂未找到原消息':'发送结果需要核对';
 const original=`<div class="task-message-original" id="task-message-original" tabindex="0" role="region" aria-label="本次发送的原消息">${esc(record.payload.content)}</div>`;
 return `<section class="task-message-recovery" id="task-message-status" aria-label="核对消息发送" data-state="${busy?'busy':receipt?'accepted':'review'}">
  <div role="status"><p><strong>${esc(title)}</strong></p>${!busy&&!record.confirming&&record.error?`<p>${esc(record.error)}</p>`:''}</div>
  ${retryOf?`<p>这次重试对应第 ${retryOf} 轮。原失败记录会保留。</p>`:''}
  ${record.storageError?`<p class="inline-error">${esc(record.storageError)}</p>`:''}
  ${record.confirming?`<p id="task-message-abandon-note">输入框里的文字会保留。已收到的消息不会撤回，尚未收到的请求即使稍后到达也不会执行。</p>
   ${original}`:`<details data-key="task-message-${esc(record.payload.request_id)}">
   <summary id="task-message-original-toggle">查看原消息</summary>${original}
   ${turn&&typeof turn.content==='string'&&turn.content!==record.payload.content?'<p>这条消息在排队期间已修改，当前内容以对话记录为准。</p>':''}
   ${turn?`<p>${esc(chatStatus(turn.status))}${turn.cancelled_queue?' · 已取消排队':''}</p>`:''}
  </details>`}
  ${taskMessageActions(record)}
 </section>`;
}
function redrawTaskMessage(record){if(taskMessageCurrent(record)){state.fingerprint='';render();}}
function clearTaskMessage(record){
 if(taskChatUI.pending.get(record.chatScope)!==record)return;
 taskChatUI.pending.delete(record.chatScope);
 removeTaskMessageCopy(taskMessageKey(record.scope),record.stored);
}
function checkTaskMessageDetail(record,detail){
 const task=record.scope.task,c=detail?.conversation;
 if(detail?.run?.run_id!==task||!taskChatValidSnapshot(c,task)||c.current?.run?.run_id!==c.active_run_id||
    !Number.isSafeInteger(c.revision)||typeof c.can_reply!=='boolean'||c.turns[0].run_id!==task)throw Error('对话记录不完整或与原任务不符');
 return c;
}
function checkTaskMessageReceipt(record,receipt,detail){
 const c=checkTaskMessageDetail(record,detail),turn=c.turns.find(t=>t.number===receipt?.turn);
 // A queued edit changes the current text, never the original submission.
 if(!turn||turn.number<=1||receipt.task_id!==record.scope.task||receipt.request_id!==record.payload.request_id||
    receipt.content!==record.payload.content||receipt.run_id!==turn.run_id||!Number.isFinite(receipt.accepted_at)||
    receipt.accepted_at!==turn.created_at||(turn.retry_of??null)!==taskMessageRetryNumber(record.payload)||
    typeof turn.content!=='string'||(turn.content!==receipt.content&&!(Number.isSafeInteger(turn.edit_revision)&&turn.edit_revision>0))){
  throw Error('消息回执与原消息或对话轮次不符');
 }
}
function finishTaskMessage(record,updated,{abandoned=false}={}){
 if(taskChatUI.pending.get(record.chatScope)!==record)return;
 const current=taskMessageCurrent(record);
 clearTaskMessage(record);
 if(!abandoned&&!record.edited&&!taskMessageRetryNumber(record.payload)&&taskChatDraft(record.chatScope).trim()===record.payload.content)saveTaskChatDraft('',record.chatScope);
 if(!current)return;
 const active=document.activeElement;
 const returnToEditor=!document.querySelector('dialog[open]')&&(active===document.body||active?.closest?.('#task-chat-form button[type=submit],.task-message-recovery,#task-chat-input'));
 state.runMutationRevision=(state.runMutationRevision||0)+1;
 applyTaskConversationReceipt(updated,record.chatScope);
 if(returnToEditor){
  const editor=document.getElementById('task-chat-input');
  (editor&&!editor.disabled?editor:document.getElementById('task-message-list'))?.focus({preventScroll:!abandoned});
 }
 if(abandoned&&!document.querySelector('dialog[open]'))toast('已放弃本次发送，输入框里的文字已保留。');
}
function retryTaskChatTurn(number){
 const turn=state.detail?.conversation?.turns.find(t=>t.number===number);
 if(!turn||!['FAILED','EXPIRED','ERROR'].includes(turn.status))return;
 if(turn.retried_by){focusTaskChatTurn(turn.retried_by);return;}
 return sendTaskMessage(turn.content,number);
}
async function sendTaskMessage(content,retryOf=null){
 const c=state.detail?.conversation,scope=taskChatScope();if(!c||!scope||!taskMessageKey()||!c.can_reply||taskChatUI.composing)return;
 if(taskMessagePending()){toast('请先核对原消息的发送结果，本页输入已保留。');return;}
 const editor=document.getElementById('task-chat-input');
 if(content===undefined&&editor?.dataset?.chatDraftScope&&editor.dataset.chatDraftScope!==scope){saveTaskChatDraft(editor.value,editor.dataset.chatDraftScope);toast('任务已切换，原输入已保留。请在当前对话确认后再发送。');state.fingerprint='';render();return;}
 const input=content??editor?.value??'',text=input.trim();if(!text)return;
 if(text.length>16000){toast('消息请控制在 16000 字以内');return;}
 if(content===undefined)saveTaskChatDraft(input,scope);
 const record={scope:taskMessageScope(),chatScope:scope,payload:{content:text,request_id:retryOf?'retry:'+retryOf:crypto.randomUUID(),revision:c.revision},sending:false,reviewing:false,error:null};
 taskChatUI.pending.set(scope,record);persistTaskMessage(record);return postTaskMessage(record);
}
async function postTaskMessage(record){
 if(!taskMessageCurrent(record)||record.sending||record.reviewing||record.abandonRequested||record.confirming)return;
 // Start following at submit time. Any reading or scrolling during the request wins.
 taskChatUI.scroll.set(record.chatScope,{top:0,follow:true,forceFollow:true,signature:''});
 record.sending=true;record.absent=false;record.receipt=null;record.review=null;record.error=null;taskChatUI.sending=true;redrawTaskMessage(record);
 try{
  const retryOf=taskMessageRetryNumber(record.payload),path=retryOf?taskMessageSubmissionPath(record):'/api/tasks/'+encodeURIComponent(record.scope.task)+'/messages';
  const payload=retryOf?{revision:record.payload.revision}:record.payload;
  const {submission,...updated}=await api(path,payload,15000,true,{workspace:record.scope.workspace,payload:JSON.stringify(payload)});
  checkTaskMessageReceipt(record,submission,updated);
  finishTaskMessage(record,updated);
 }catch(error){record.error=(error.status?error.message+'。':'暂未收到有效的发送回执。')+'请先核对发送结果，原消息与本页输入均保留。';}
 finally{
  record.sending=false;taskChatUI.sending=[...taskChatUI.pending.values()].some(r=>r.sending);
  redrawTaskMessage(record);
  if(taskMessageCurrent(record)&&document.activeElement===document.body)document.getElementById('task-message-review')?.focus();
 }
}
function showTaskMessageReceipt(record,result){
 checkTaskMessageReceipt(record,result.submission,result.detail);
 record.receipt=result.submission;record.review=result.detail;
 record.error=record.abandonRequested?'原消息已收到，未撤销。返回对话可查看处理进度。':'无需重发。返回对话后，后续编辑的内容会保留。';
}
async function readTaskMessageResult(record){
 const read=url=>api(url,undefined,15000,true,{workspace:record.scope.workspace,payload:undefined});
 let result;
 try{
  result=await read(taskMessageSubmissionPath(record));
 }catch(error){
  if(error.status!==404)throw error;
  if(!taskMessageCurrent(record))return;
  const detail=await read('/api/tasks/'+encodeURIComponent(record.scope.task));
  if(!taskMessageCurrent(record))return;
  const c=checkTaskMessageDetail(record,detail);
  if(c.revision<record.payload.revision)throw Error('对话版本早于本次发送');
  record.absent=true;record.review=detail;
  if(record.abandonRequested)record.error='尚未确认上次放弃的结果。再次确认放弃不会重发消息。';
  else if(!c.can_reply)record.error='当前无法继续发送。可以稍后再核对，或放弃本次发送并保留输入。';
  else record.error=(c.revision===record.payload.revision?'原请求可能仍在传送。':'对话已有更新。')+'重试会沿用原编号和原文，后来编辑的内容会保留。';
  return;
 }
 showTaskMessageReceipt(record,result);
}
async function abandonTaskMessage(record){
 // Only the original version can be invalidated. A newer version from the
 // read-only check could belong to a different tab's in-flight message.
 const payload={revision:record.payload.revision};
 const result=await api(taskMessageSubmissionPath(record)+'/abandon',payload,15000,true,{workspace:record.scope.workspace,payload:JSON.stringify(payload)});
 const receipt=result?.abandoned;
 if(!receipt)return showTaskMessageReceipt(record,result);
 const c=checkTaskMessageDetail(record,result.detail);
 if(result.submission||receipt.task_id!==record.scope.task||receipt.request_id!==record.payload.request_id||
    receipt.revision!==payload.revision||c.revision<=payload.revision)throw Error('放弃发送的回执与原消息不符');
 finishTaskMessage(record,result.detail,{abandoned:true});
}
async function reviewTaskMessage({abandon=false}={}){
 const record=taskMessagePending();if(!record||record.sending||record.reviewing)return;
 if(abandon?(!record.confirming||!record.absent):record.confirming)return;
 const restoreFocus=!!document.activeElement?.closest?.('.task-message-recovery');
 record.confirming=false;record.abandoning=abandon;
 if(abandon){record.abandonRequested=true;persistTaskMessage(record);}
 record.reviewing=true;record.absent=false;record.receipt=null;record.review=null;redrawTaskMessage(record);
 try{
  if(abandon)await abandonTaskMessage(record);
  else await readTaskMessageResult(record);
  if(!taskMessageCurrent(record)||!record.review)return;
  state.runMutationRevision=(state.runMutationRevision||0)+1;
  applyTaskConversationReceipt(record.review,record.chatScope);
 }catch(error){
  record.error=abandon?'暂时无法确认是否已放弃。请重新核对发送结果，本页输入已保留。':'核对暂未完成。'+error.message+'。可稍后重试核对。';
 }finally{
  record.reviewing=false;record.abandoning=false;redrawTaskMessage(record);
  if(restoreFocus&&taskMessageCurrent(record)&&document.activeElement===document.body)document.getElementById(record.receipt?'task-message-resolve':'task-message-review')?.focus();
 }
}
function confirmTaskMessageAbandon(confirming){
 const record=taskMessagePending();if(!record?.absent||record.sending||record.reviewing)return;
 record.confirming=confirming;redrawTaskMessage(record);
 document.getElementById(confirming?'task-message-abandon-back':'task-message-abandon')?.focus();
}
function resolveTaskMessage(){const r=taskMessagePending();if(r?.receipt&&!r.sending&&!r.reviewing)finishTaskMessage(r,r.review);}
function retryTaskMessage(){
 const r=taskMessagePending();if(!r||!taskMessageCurrent(r)||r.sending||r.reviewing||r.confirming||r.abandonRequested||!r.absent||!r.review?.conversation?.can_reply)return;
 // Explicit retry adopts the inspected conversation version, never edited text.
 r.payload={...r.payload,revision:r.review.conversation.revision};persistTaskMessage(r);return postTaskMessage(r);
}
document.addEventListener('click',event=>{
 const button=event.target.closest('#task-message-status button');
 if(!button?.isConnected||button.form?.dataset.taskId!==state.detail?.conversation?.id)return;
 switch(button.id){
  case 'task-message-review':return void reviewTaskMessage();
  case 'task-message-resolve':return resolveTaskMessage();
  case 'task-message-retry':return void retryTaskMessage();
  case 'task-message-abandon':return confirmTaskMessageAbandon(true);
  case 'task-message-abandon-back':return confirmTaskMessageAbandon(false);
  case 'task-message-abandon-confirm':return void reviewTaskMessage({abandon:true});
  case 'task-message-cleanup':{
   const key=taskMessageKey();
   removeTaskMessageCopy(key,taskMessageCleanup.get(key));
   state.fingerprint='';render();
   (document.getElementById('task-message-cleanup')||document.getElementById('task-message-review')||document.getElementById('task-chat-input'))?.focus();
   break;
  }
 }
});
document.addEventListener('keydown',event=>{
 if(event.key!=='Escape'||event.isComposing||!event.target.closest?.('#task-message-status')||!taskMessagePending()?.confirming)return;
 event.preventDefault();confirmTaskMessageAbandon(false);
});
