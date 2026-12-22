'use strict';
const chatDraftRecords=new Map();
const chatDraftSharedKey=scope=>'task-chat-draft:v2:'+scope;
const chatDraftTabKey=scope=>'task-chat-tab:v1:'+scope;
// Older drafts have no timestamp. Reading, retrying or adopting a saved
// version must not move it ahead of an actual edit.
function chatDraftTime(value){
 return Number.isSafeInteger(value)&&value>0&&value<=8640000000000000?value:null;
}
function readSharedChatDraft(scope){
 const raw=localStorage.getItem(chatDraftSharedKey(scope));
 if(raw===null){const legacy=localStorage.getItem('task-chat-draft:'+scope);if(legacy!==null&&legacy.length>16000)throw Error('草稿超出本地恢复上限');return {text:legacy||'',token:JSON.stringify([1,legacy]),updated_at:null};}
 if(raw.length>100000)throw Error('共享草稿格式无法识别');
 let value;try{value=JSON.parse(raw);}catch{throw Error('共享草稿格式无法识别');}
 if(value?.v!==1||typeof value.text!=='string'||value.text.length>16000||typeof value.stamp!=='string'||!value.stamp||value.stamp.length>150)throw Error('共享草稿格式无法识别');
 return {text:value.text,token:JSON.stringify([2,raw]),updated_at:chatDraftTime(value.updated_at)};
}
function decodeChatDraftTab(scope,raw){
 if(raw===null)return null;
 if(raw.length>300000)throw Error('标签页草稿超出恢复上限');
 const value=JSON.parse(raw);
 if(value?.v!==1||value.scope!==scope||typeof value.text!=='string'||value.text.length>16000||
    !(value.base===null||typeof value.base==='string'&&value.base.length<=200000))throw Error('标签页草稿格式无法识别');
 return {text:value.text,base:value.base,updated_at:chatDraftTime(value.updated_at)};
}
function readChatDraftTab(scope){
 return decodeChatDraftTab(scope,sessionStorage.getItem(chatDraftTabKey(scope)));
}
// Inspect only after normal decoding failed. Never recover an unverified
// scope, an unknown schema, or a version token from the failed record.
function recoverableChatDraftText(scope,raw){
 if(!raw||raw.length>300000)return '';
 try{
  const value=JSON.parse(raw);
  if(value?.v===1&&value.scope===scope&&typeof value.text==='string'&&value.text.length<=16000)return value.text;
 }catch{/* Unparseable records stay opaque. */}
 return '';
}
function storeChatDraftTab(record){
 if(record.text.length>16000)throw Error('请先缩短草稿');
 const raw=JSON.stringify({v:1,scope:record.scope,text:record.text,base:record.base,updated_at:record.updated_at??undefined});
 sessionStorage.setItem(chatDraftTabKey(record.scope),raw);
 record.tabSaved=true;record.tabFallback=false;record.tabCleanupError=false;record.tabProtected=false;
}
function persistChatDraftTab(record){
 // Never replace or clear an unreadable tab copy on open, edit or receipt.
 if(record.tabProtected)return;
 try{storeChatDraftTab(record);}
 catch{
  record.tabSaved=false;record.tabFallback=false;
  if(!record.sharedSaved)return;
  let shared;try{shared=readSharedChatDraft(record.scope);}catch(error){record.localError=error.message;record.sharedSaved=false;return;}
  if(shared.token!==record.base||shared.text!==record.text){record.conflict=shared.token!==record.base;record.sharedSaved=false;return;}
  // A stale tab copy would take precedence over the newly saved shared text on reload.
  try{sessionStorage.removeItem(chatDraftTabKey(record.scope));record.tabFallback=true;record.tabCleanupError=false;}
  catch{record.tabCleanupError=true;}
 }
}
function readChatDraft(scope=taskChatScope()){
 if(!scope)return null;if(chatDraftRecords.has(scope))return chatDraftRecords.get(scope);
 let shared=null,tab=null,localError=null,tabProtected=false;
 try{shared=readSharedChatDraft(scope);}catch(error){localError=error.message;}
 try{tab=readChatDraftTab(scope);}catch{tabProtected=true;}
 const text=tab?tab.text:taskChatUI.drafts.get(scope)??shared?.text??'',base=tab?tab.base:shared?.token??null;
 const updated_at=tab?.updated_at??(text===shared?.text?shared.updated_at:null);
 const record={scope,text,base,updated_at,sharedSaved:!!shared&&base===shared.token&&text===shared.text,tabSaved:false,tabProtected,localError,conflict:!!shared&&base!==shared.token,saving:null};
 chatDraftRecords.set(scope,record);taskChatUI.drafts.set(scope,text);persistChatDraftTab(record);return record;
}
function updateChatDraft(text,scope=taskChatScope()){
 const record=readChatDraft(scope);if(!record)return Promise.resolve(false);
 text=String(text);
 if(record.text!==text){
  if(typeof markTaskMessageEdited==='function')markTaskMessageEdited(scope);
  record.updated_at=Date.now();
 }
 record.text=text;record.sharedSaved=false;taskChatUI.drafts.set(scope,record.text);persistChatDraftTab(record);
 return publishChatDraft(record);
}
// Compute the next version privately. A rejected write must never advance the
// editor's observed version, even when the user explicitly reviewed a conflict.
function storeChatDraftVersion(scope,shared,text,updated_at){
 if(text.length>16000)throw Error('草稿超出本地保存上限，请复制备份并缩短');
 if(shared.text===text&&!shared.token.startsWith('[1,'))return shared;
 const raw=JSON.stringify({v:1,text,stamp:crypto.randomUUID(),updated_at:updated_at??undefined});
 localStorage.setItem(chatDraftSharedKey(scope),raw);
 return {text,token:JSON.stringify([2,raw]),updated_at};
}
function acceptChatDraftVersion(record,version){
 record.base=version.token;record.text=version.text;record.updated_at=version.updated_at;
 record.sharedSaved=true;record.conflict=false;record.localError=null;
 taskChatUI.drafts.set(record.scope,record.text);
 persistChatDraftTab(record);
}
function writeSharedChatDraft(record,shared){
 if(shared.token!==record.base){record.conflict=true;record.sharedSaved=false;return false;}
 acceptChatDraftVersion(record,storeChatDraftVersion(record.scope,shared,record.text,record.updated_at));
 return true;
}
function publishChatDraft(record){
 if(record.saving)return record.saving;
 if(!navigator.locks?.request){record.localError='此浏览器仅保留标签页副本，关闭前请复制本页输入';syncChatDraftNotice(record);return Promise.resolve(false);}
 record.saving=(async()=>{
  let saved=false;
  do{
   try{saved=await navigator.locks.request(chatDraftSharedKey(record.scope),()=>writeSharedChatDraft(record,readSharedChatDraft(record.scope)));}
   catch(error){record.localError=error.message;record.sharedSaved=false;saved=false;}
  }while(saved&&!record.sharedSaved);
  return saved;
 })().finally(()=>{record.saving=null;syncChatDraftNotice(record);});
 syncChatDraftNotice(record);return record.saving;
}
function chatDraftStatus(record){
 if(!record)return '';
 if(record.tabProtected){
  const status=record.conflict?'另一页有不同草稿，请核对。':record.saving?'正在保存共享草稿。':
   record.sharedSaved?'刷新时将读取共享草稿。':'本页输入尚未保存，请先复制。';
  return '标签页副本读取失败，已保留原记录。'+status;
 }
 if(record.conflict)return !record.tabSaved&&record.text?'另一页面有不同草稿，且浏览器无法保存本页副本。请保留本页并复制输入。':record.text?'另一页面有不同草稿，本页输入已保留，请核对后保存。':'另一页面的草稿仍保留，可核对查看。';
 if(record.localError)return record.tabSaved?'本页输入已在当前标签页保留，但无法保存共享副本。关闭前请核对或复制。':'浏览器暂时无法保存草稿，请保留本页并复制输入。';
 if(!record.tabSaved)return record.sharedSaved?(record.tabFallback?'草稿已保存到本机，但标签页副本暂不可用。刷新将读取共享草稿。':'草稿已保存到本机，但标签页旧副本无法清理。刷新可能恢复旧输入，请先核对或复制。'):'浏览器暂时无法保存标签页副本，请保留本页并复制输入。';
 if(!record.sharedSaved&&!record.saving)return record.text?'本页草稿已恢复，尚未保存到共享副本。可重试保存或复制备份。':'本页输入已清空，共享副本尚未更新，可重试保存。';
 return record.text?(record.saving?'正在保存草稿…':'草稿已保存在此浏览器'):'';
}
function renderChatDraftNotice(){
 const record=readChatDraft(),held=record&&typeof chatDraftReview!=='undefined'&&chatDraftReview.hasMerge(record.scope);
 const message=held?'本页还有未保存的合并稿，点「核对草稿」可继续编辑。':chatDraftStatus(record);
 const warning=record&&(held||record.conflict||record.localError||!record.tabSaved||!record.sharedSaved&&!record.saving);
 return `<div id="chat-draft-status" class="chat-draft-status" ${message?'':'hidden'}><p ${warning?'role="status"':''}>${esc(message)}</p>${warning?`<div class="toolbar">${record.tabProtected?'<button type="button" class="text-button" data-chat-draft-repair>检查异常副本</button>':''}<button type="button" class="text-button" data-chat-draft-review>核对草稿</button><button type="button" class="text-button" data-chat-draft-retry>重试保存本页</button>${record.text?'<button type="button" class="text-button" data-chat-draft-copy>复制本页输入</button>':''}</div>`:''}</div>`;
}
function syncChatDraftNotice(record){
 if(record.scope!==taskChatScope())return;
 const node=document.getElementById('chat-draft-status');if(!node)return;
 const html=renderChatDraftNotice();if(node._chatDraftHTML===html)return;
 const focused=document.activeElement,action=focused?.closest?.('#chat-draft-status')?['review','retry','copy','repair'].find(name=>focused.hasAttribute('data-chat-draft-'+name)):null;
 node.outerHTML=html;const updated=document.getElementById('chat-draft-status');if(updated)updated._chatDraftHTML=html;
 if(action)(updated?.querySelector?.('[data-chat-draft-'+action+']')||document.getElementById('task-chat-input'))?.focus({preventScroll:true});
}
async function copyChatDraft(){
 const record=readChatDraft();if(!record)return;
 try{await navigator.clipboard.writeText(record.text);if(record.scope===taskChatScope())toast('本页输入已复制。');}
 catch{if(record.scope===taskChatScope()){const input=document.getElementById('task-chat-input');input?.focus();input?.select();toast('复制不可用，已选中本页输入，可手动复制。');}}
}
window.addEventListener('storage',event=>{
 for(const record of chatDraftRecords.values()){
  if(event.key!==null&&event.key!==chatDraftSharedKey(record.scope)&&event.key!=='task-chat-draft:'+record.scope)continue;
  try{const shared=readSharedChatDraft(record.scope);record.conflict=record.base!==shared.token;record.sharedSaved=!record.conflict&&record.text===shared.text;record.localError=null;}
  catch(error){record.localError=error.message;record.sharedSaved=false;}
  syncChatDraftNotice(record);
 }
});
window.addEventListener('beforeunload',event=>{if([...chatDraftRecords.values()].some(r=>r.text&&!r.sharedSaved||r.tabCleanupError)){event.preventDefault();event.returnValue='';}});
document.addEventListener('click',event=>{
 if(event.target.closest('[data-chat-draft-retry]')){const record=readChatDraft();if(record){persistChatDraftTab(record);void publishChatDraft(record);}}
 if(event.target.closest('[data-chat-draft-copy]'))void copyChatDraft();
});
