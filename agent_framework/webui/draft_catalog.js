'use strict';

// Read through the editor's parsers, without opening an editor. Loading an
// editor would pin a tab snapshot and change how later shared edits resolve.
function draftCatalogIdentifier(value){
 return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);
}
function catalogMessage(scope,key,warnings){
 let record=taskChatUI.pending.get(scope);
 if(!record){
  let raw;
  try{raw=sessionStorage.getItem(key);}
  catch{warnings.add('暂时无法读取本标签页中的发送记录。');return null;}
  if(raw===null||raw===resolvedTaskMessageCopy||raw===taskMessageCleanup.get(key))return null;
  record=decodeTaskMessage(raw,key);
 }else if(!validSavedTaskMessage(record,key))record=null;
 if(!record){warnings.add('部分发送记录无法识别，已跳过。');return null;}
 const retry=taskMessageRetryNumber(record.payload);
 const label=record.sending?'正在发送':record.receipt?'原消息已收到':record.abandonRequested?'放弃结果待核对':
  retry?'第 '+retry+' 轮重试待核对':'发送结果待核对';
 return {text:record.payload.content,label};
}
function catalogQueueEdit(key,warnings){
 let record=taskQueueDrafts.get(key);
 if(!record){
  try{record=parseQueueEditDraft(sessionStorage.getItem(key));}
  catch{warnings.add('暂时无法读取本标签页中的排队修改。');return null;}
 }
 if(!record)return null;
 if(record.invalid||typeof record.content!=='string'||!Number.isSafeInteger(record.turn)||record.turn<2){
  warnings.add('部分排队修改无法识别，可在原对话处理恢复副本。');
  return {text:'',label:'处理恢复副本',turn:null};
 }
 const action=record.cleanupOnly?'恢复副本待清理':record.needsReview||record.payload?'修改待核对':'修改未保存';
 return {text:record.content,label:'第 '+record.turn+' 轮'+action,turn:record.turn};
}
function scanDraftCatalog(){
 const {tenant,principal}=state.meta||{},workspace=state.workspaceId;
 if(![tenant,workspace,principal].every(draftCatalogIdentifier))
  return {items:[],warnings:['当前工作空间或账号尚未确认。']};
 const tasks=new Set(),warnings=new Set(),items=[];
 const prefix=[tenant,workspace,principal,''].join(':');
 const messageKey=task=>taskMessageKey({tenant,principal,workspace,task});
 function scopedKey(key,start){
  if(!key.startsWith(start))return;
  const task=key.slice(start.length);
  if(draftCatalogIdentifier(task))tasks.add(task);
 }
 function arrayKey(key,start,makeKey){
  if(!key.startsWith(start)||key.length>500)return;
  // Message and queued-edit keys store the workspace in different positions.
  // Reconstruct the exact scoped key before accessing any stored value.
  try{
   const task=JSON.parse(key.slice(start.length))?.[3];
   if(draftCatalogIdentifier(task)&&makeKey(task)===key)tasks.add(task);
  }catch{/* Not a catalog key. */}
 }
 function keys(storage,visit){
  const size=storage.length;
  for(let i=0;i<size;i++){
   const key=storage.key(i);
   if(key!==null)visit(key);
  }
 }
 try{
  keys(localStorage,key=>{
   scopedKey(key,chatDraftSharedKey(prefix));
   scopedKey(key,'task-chat-draft:'+prefix);
  });
 }catch{warnings.add('无法列出此浏览器中的共享草稿，列表可能不完整。');}
 try{
  keys(sessionStorage,key=>{
   scopedKey(key,chatDraftTabKey(prefix));
   arrayKey(key,'task-message:v1:',messageKey);
   arrayKey(key,'task-queue-edit:',queueEditKey);
  });
 }catch{warnings.add('无法列出本标签页的恢复副本，列表可能不完整。');}
 for(const records of [chatDraftRecords,taskChatUI.drafts,taskChatUI.pending]){
  for(const key of records.keys())scopedKey(key,prefix);
 }
 for(const key of taskQueueDrafts.keys())arrayKey(key,'task-queue-edit:',queueEditKey);

 for(const task of tasks){
  const scope=prefix+task;
  let shared=null,local=chatDraftRecords.get(scope),repair=false;
  try{shared=readSharedChatDraft(scope);}
  catch{warnings.add('部分共享草稿读取失败，可回到原对话核对。');}
  if(!local||local.tabProtected){
   let raw;
   try{
    raw=sessionStorage.getItem(chatDraftTabKey(scope));
    const tab=decodeChatDraftTab(scope,raw);
    if(!local)local=tab;
   }catch{
    repair=!!recoverableChatDraftText(scope,raw);
    warnings.add('部分标签页草稿读取失败，可回到原对话核对。');
   }
  }
  const text=local?.text??taskChatUI.drafts.get(scope)??shared?.text??'';
  const pending=catalogMessage(scope,messageKey(task),warnings);
  const queue=catalogQueueEdit(queueEditKey(task),warnings);
  if(!text&&!shared?.text&&!pending&&!queue&&!repair)continue;
  const conflict=!!local&&!!shared&&local.base!==shared.token;
  // An empty shared value is meaningful only when a previous version was
  // cleared elsewhere. A new tab-only draft has no shared alternative yet.
  const alternative=shared&&shared.text!==text&&(shared.text||conflict)?shared.text:null;
  const updated_at=text?chatDraftTime(local?.updated_at)??(text===shared?.text?shared.updated_at:null):
   shared?.text?shared.updated_at:null;
  const status=conflict?'草稿待核对':!text?'':shared?.text===text?'本机草稿':
   local?.tabSaved===false?'仅当前页面':'本页副本';
  items.push({task,text,shared:alternative,conflict,updated_at,status,pending,queue,...(repair?{repair:true}:{})});
 }
 items.sort((a,b)=>(b.updated_at??0)-(a.updated_at??0)||a.task.localeCompare(b.task));
 return {items,warnings:[...warnings]};
}
