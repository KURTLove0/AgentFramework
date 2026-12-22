'use strict';

// A catalog scan is suitable for browsing, but an empty catalog entry does
// not establish that the underlying storage is empty or safe to modify.
const draftRestore=(()=>{
 function inspect(owner,task){
  if(!navigator.locks?.request)return {reason:'浏览器无法协调多标签页写入，可复制原文'};
  const scope=[owner.tenant,owner.workspace,owner.principal,task].join(':');
  const message=taskMessageKey({...owner,task}),queue=queueEditKey(task);
  try{
   if(taskChatUI.pending.has(scope)||sessionStorage.getItem(message)!==null)
    return {reason:'有发送记录，请先核对'};
   if(taskQueueDrafts.has(queue)||sessionStorage.getItem(queue)!==null)
    return {reason:'有排队修改，请先核对'};
   const record=chatDraftRecords.get(scope);
   if(record?.saving)return {reason:'草稿正在保存，请稍后核对'};
   const shared=readSharedChatDraft(scope),tab=readChatDraftTab(scope);
   const input=document.getElementById('task-chat-input');
   if(shared.text||record?.text||tab?.text||taskChatUI.drafts.get(scope)||
      input&&taskChatInputScope(input)===scope&&input.value)
    return {reason:'原任务已有草稿，保留原内容'};
   if(record?.conflict||record?.localError||record&&record.base!==shared.token||tab&&tab.base!==shared.token)
    return {reason:'草稿版本不同，请先核对'};
   return {scope,token:shared.token,tab:sessionStorage.getItem(chatDraftTabKey(scope))};
  }catch{return {reason:'无法核对本地记录，请检查浏览器存储'};}
 }
 function updateEditor(record){
  const {scope,text}=record;
  chatDraftRecords.set(scope,record);taskChatUI.drafts.set(scope,text);
  const input=document.getElementById('task-chat-input');
  if(!input||taskChatInputScope(input)!==scope)return;
  // Do not fire an edit event, which could save a second revision and
  // interfere with the original draft timestamp.
  input.value=text;
  const send=input.form?.querySelector('button[type=submit]');
  if(send)send.disabled=!text.trim()||!!taskChatUI.pending.get(scope)||!state.detail?.conversation?.can_reply;
  sizeTaskEditor(input);syncChatDraftNotice(record);
 }
 async function apply(owner,row,baseline,valid){
  if(!baseline?.scope||!valid())return {reason:'未核对当前草稿'};
  // The editor and every importing tab use the same per-task Web Lock.
  // Re-read *inside* it. No asynchronous work between checking and writing.
  const key=chatDraftSharedKey(baseline.scope);
  try{
   // A competing editor is already changing the previewed version. Leave
   // this row to that editor and allow the rest of the batch to finish.
   return await navigator.locks.request(key,{ifAvailable:true},lock=>{
    if(!valid())return {reason:'已停止恢复'};
    if(!lock)return {reason:'其他页面正在保存，请稍后重新核对'};
    const latest=inspect(owner,row.task);
    if(latest.reason)return latest;
    if(latest.scope!==baseline.scope||latest.token!==baseline.token||latest.tab!==baseline.tab)
     return {reason:'草稿有更新，请重新核对'};
    const record={scope:latest.scope,text:row.text,base:latest.token,updated_at:row.updated_at,
     sharedSaved:false,tabSaved:false,localError:null,conflict:false,saving:null};
    try{
     if(!writeSharedChatDraft(record,readSharedChatDraft(record.scope)))
      return {reason:'草稿有更新，请重新核对'};
    }catch{return {reason:'本机保存失败，请检查存储空间'};}
    updateEditor(record);
    return {ok:true,reason:record.tabCleanupError?'已恢复，标签页旧副本未清理，请核对':record.tabFallback?
     '已恢复到本机，标签页副本暂不可用':'已恢复'};
   });
  }catch{return {reason:'未能取得写入权限，请稍后重新核对'};}
 }
 return {inspect,apply};
})();
