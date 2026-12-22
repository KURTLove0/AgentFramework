'use strict';
let taskExportRequest=null;
const TASK_EXPORT_FORMATS={
 markdown:{label:'Markdown',mime:'text/markdown',suffix:'-conversation.md',description:'对话文档，适合阅读、编辑和分享'},
 json:{label:'JSON',mime:'application/json',suffix:'-conversation.json',description:'结构化对话，含引用和版本，供程序处理'},
 bundle:{label:'ZIP',mime:'application/zip',suffix:'-task-export.zip',description:'完整任务包，含修改历史、执行记录和证据'}
};
function taskExportScope(){return JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal,state.selected,state.detail?.conversation?.id,state.routeVersion]);}
function taskExportCurrent(r){return r===taskExportRequest&&r.scope===taskExportScope()&&r.dialog.open;}
function closeTaskExport({restore=false}={}){const r=taskExportRequest;taskExportRequest=null;if(r){clearTimeout(r.timeout);r.controller?.abort();if(r.dialog.open)r.dialog.close();r.dialog.innerHTML='';if(restore&&typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(r.returnTo,r.dialog);}}
function taskExportButton(){return '<button type="button" class="text-button" data-task-export>'+icon('download')+'下载完整任务包</button>';}
function taskConversationExportButton(){return '<button type="button" class="text-button" data-task-conversation-export>'+icon('download')+'导出完整对话</button>';}
function taskExportDialog(){
 let d=document.getElementById('task-export-dialog');if(d)return d;
 d=document.createElement('dialog');d.id='task-export-dialog';d.className='structured-dialog';d.setAttribute('aria-labelledby','task-export-title');
 d.addEventListener('toggle',event=>{if(event.target.id==='task-export-scope')syncTaskExportContext();},true);
 d.addEventListener('close',()=>{if(!d.open&&taskExportRequest?.dialog===d)closeTaskExport({restore:true});});document.body.append(d);return d;
}
function taskExportMenuButton(){
 return '<button type="button" id="task-export-open" class="button secondary" data-task-export-open aria-haspopup="dialog">'+icon('download')+'导出任务</button>';
}
function mountTaskExport(r){
 r.dialog.setAttribute('aria-labelledby','task-export-title');
 const options=Object.entries(TASK_EXPORT_FORMATS).map(([kind,f])=>`
   <label class="task-export-option">
    <input type="radio" name="task-export-kind" id="task-export-${kind}" value="${kind}" ${kind===r.kind?'checked autofocus':''}>
    <strong>${f.label}</strong><span>${f.description}</span>
   </label>`).join('');
 r.dialog.innerHTML=`<section class="structured-dialog-form">
  <div class="dialog-head">
   <h2 id="task-export-title">导出任务</h2>
   <button id="task-export-dismiss" type="button" class="icon-button" data-close aria-label="关闭任务导出">${icon('close')}</button>
  </div>
  <div class="dialog-body">
   <h3 id="task-export-name"></h3>
   <details id="task-export-long" hidden>
    <summary><span></span><span>查看全文</span><span>收起全文</span></summary>
    <div id="task-export-full" tabindex="0" role="region" aria-label="完整任务名称"></div>
   </details>
   <details id="task-export-scope">
    <summary><span id="task-export-count"></span><span>核对轮次 ${icon('chevron')}</span></summary>
    <ol id="task-export-turns" tabindex="0" aria-label="当前对话轮次"></ol>
   </details>
   <div id="task-export-range">
    <span>完整对话与提问</span>
    <button type="button" id="task-export-excerpt" class="text-button">挑选回复导出 ${icon('chevron')}</button>
   </div>
   <fieldset id="task-export-format" aria-describedby="task-export-description task-export-note">
    <legend>文件格式</legend>
    <div class="task-export-options">${options}</div>
   </fieldset>
   <div class="task-export-file"><span>文件名</span><code id="task-export-filename"></code></div>
   <p id="task-export-description">以下载时保存的对话为准，包含排队和已取消的消息。尚未开始的轮次可能没有执行记录。</p>
   <p id="task-export-note"></p>
  </div>
  <div class="task-export-feedback" hidden>
   <p id="task-export-status" role="status"></p>
   <p id="task-export-updated" role="status" hidden>任务有更新，如需最新内容请重新下载。</p>
   <p id="task-export-error" class="inline-error" role="alert" hidden></p>
  </div>
  <div class="dialog-foot">
   <button id="task-export-close" type="button" class="button secondary" data-close>关闭</button>
   <button id="task-export-cancel" type="button" class="button secondary" data-task-export-cancel hidden>取消准备</button>
   <button id="task-export-download" type="button" class="button primary" data-task-export-download></button>
  </div>
 </section>`;
 renderTaskExport(r);
}
function taskExportTurnRow(t){
 const status=t.cancelled_queue?'已取消排队':labels[t.status]||chatStatus(t.status);
 const parts=[status,t.checkpoint_version==null?'无运行记录':'',t.edit_revision?'已修改 '+t.edit_revision+' 次':''].filter(Boolean);
 const chars=Array.from(t.content.slice(0,162)),preview=chars.slice(0,80).join('')+(chars.length>80?'…':'');
 return `<li><span>第 ${t.number} 轮</span><span>${esc(preview)}</span><span>${esc(parts.join(' · '))}</span></li>`;
}
function taskExportIdentity(d,name){
 const heading=d.querySelector('#task-export-name'),long=d.querySelector('#task-export-long');
 const needsPreview=name.length>32||name.includes('\n');
 const moveFocus=!needsPreview&&long.contains(document.activeElement);
 heading.hidden=needsPreview;long.hidden=!needsPreview;
 heading.textContent=needsPreview?'':name;
 const preview=Array.from(name.trim().replace(/\s+/g,' ').slice(0,66));
 long.querySelector('summary span').textContent=preview.slice(0,32).join('')+(preview.length>32?'…':'');
 long.querySelector('#task-export-full').textContent=needsPreview?name:'';
 if(moveFocus)d.querySelector('#task-export-scope summary').focus();
}
function taskExportVersion(){
 const c=state.detail.conversation;
 return JSON.stringify([taskNameValue().revision,c.revision,c.updated_at,c.status,c.turns.length]);
}
// Keep the current task preview separate from the server snapshot and the download receipt.
function syncTaskExportContext(){
 const r=taskExportRequest;if(!r||!taskExportCurrent(r))return;
 const d=r.dialog,c=state.detail.conversation,name=taskNameDisplay(),turns=c.turns;
 const available=turns.some(canSelectReply);
 d.querySelector('#task-export-excerpt').disabled=r.loading||!available;
 d.querySelector('#task-export-range').hidden=!available;
 if(r.excerpt)syncReplyExcerpt(r);
 const summary=[taskChatStatus(c),turns.length+' 轮对话',turns.filter(t=>t.reply).length+' 条回复'];
 if(c.queued_count)summary.push(c.queued_count+' 条排队');
 const count=d.querySelector('#task-export-count');
 if(r.name!==name){r.name=name;taskExportIdentity(d,name);}
 if(r.complete)d.querySelector('#task-export-updated').hidden=r.complete.version===taskExportVersion();
 if(count.textContent!==summary.join(' · '))count.textContent=summary.join(' · ');
 const pending=taskMessagePending(),draft=taskChatDraft().trim(),edit=queueEditDraft();
 const unconfirmed=pending&&!pending.receipt;
 const hasDraft=draft&&(!pending||pending.edited||taskMessageRetryNumber(pending.payload));
 const hasEdit=edit&&!edit.cleanupOnly&&!edit.invalid;
 const note=d.querySelector('#task-export-note');
 let text='不包含未发送的草稿和未保存的修改。';
 if(unconfirmed)text='有消息的发送结果待核对，文件只包含已保存的内容。';
 else if(hasEdit)text='第 '+edit.turn+' 轮的修改'+(edit.payload||edit.needsReview?'结果待核对':'尚未保存')+'。文件只包含已保存的内容。';
 else if(hasDraft)text='本页有未发送的草稿。草稿和未保存的修改不会导出。';
 if(note.textContent!==text)note.textContent=text;
 note.classList.toggle('has-draft',!!(hasDraft||unconfirmed||hasEdit));
 const list=d.querySelector('#task-export-turns');
 if(!d.querySelector('#task-export-scope').open)return;
 const signature=turns.map(t=>[t.number,t.status,t.edit_revision,t.cancelled_queue,t.checkpoint_version==null].join(':')).join(',');
 if(r.rows!==signature){const top=list.scrollTop;list.innerHTML=turns.map(taskExportTurnRow).join('');list.scrollTop=top;r.rows=signature;}
}
function renderTaskExport(r){
 if(r!==taskExportRequest||r.scope!==taskExportScope())return;
 const d=r.dialog,format=TASK_EXPORT_FORMATS[r.kind],feedback=d.querySelector('.task-export-feedback');
 const cancel=d.querySelector('#task-export-cancel'),download=d.querySelector('#task-export-download');
 const restoreCancel=document.activeElement===cancel&&!r.loading;
 d.querySelector('#task-export-format').disabled=r.loading;
 d.querySelector('#task-export-excerpt').disabled=r.loading;
 const selected=d.querySelector('#task-export-'+r.kind);selected.checked=true;
 d.querySelector('#task-export-filename').textContent=r.task+format.suffix;
 feedback.hidden=!(r.loading||r.complete||r.cancelled||r.error);
 d.querySelector('#task-export-updated').hidden=!r.complete||r.complete.version===taskExportVersion();
 if(r.error){
  feedback.tabIndex=0;feedback.setAttribute('role','region');feedback.setAttribute('aria-label','导出失败');
 }else{
  feedback.removeAttribute('tabindex');feedback.removeAttribute('role');feedback.removeAttribute('aria-label');
 }
 const error=feedback.querySelector('.inline-error');
 error.hidden=!r.error;error.textContent=r.error||'';
 feedback.querySelector('#task-export-status').textContent=r.loading?'正在准备 '+format.label+'…':r.complete?
  format.label+' · '+r.complete.bytes.toLocaleString('zh-CN')+' 字节 · '+r.complete.time+' 已交给浏览器下载。':
  r.cancelled?'已取消准备，未发起文件下载。':'';
 feedback.scrollTop=0;
 cancel.hidden=!r.loading;
 download.setAttribute('aria-disabled',String(r.loading));
 download.setAttribute('aria-busy',String(r.loading));
 download.setAttribute('aria-describedby',r.error?'task-export-error':'task-export-status');
 download.textContent=(r.loading?'正在准备 ':r.error?'重试下载 ':r.complete?'下载最新 ':'下载 ')+format.label;
 if(restoreCancel){
  const target=r.cancelled?selected:download;
  target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'});
 }
}
function changeTaskExportFormat(kind){
 const r=taskExportRequest;if(!r||!taskExportCurrent(r)||!Object.hasOwn(TASK_EXPORT_FORMATS,kind))return;
 if(r.excerpt)return;
 if(r.loading){renderTaskExport(r);return;}if(kind===r.kind)return;
 r.kind=kind;r.error=null;r.complete=null;r.cancelled=false;renderTaskExport(r);
}
function openTaskExport(kind='bundle',trigger){
 const c=state.detail?.conversation;
 if(!c||!Object.hasOwn(TASK_EXPORT_FORMATS,kind))return;
 if(taskExportRequest&&taskExportCurrent(taskExportRequest)){changeTaskExportFormat(kind);return;}
 closeTaskExport();
 const r={
  task:c.id,scope:taskExportScope(),workspace:state.workspaceId,dialog:taskExportDialog(),
  kind,loading:false,error:null,complete:null,cancelled:false,
  returnTo:typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(trigger):null
 };
 taskExportRequest=r;
 mountTaskExport(r);
 r.dialog.showModal();
 syncTaskExportContext();
}
function cancelTaskExport(r=taskExportRequest,reason=''){
 if(!r||!taskExportCurrent(r)||!r.loading)return;
 // A cancelled read may still settle. Drop ownership before aborting it.
 const controller=r.controller;
 clearTimeout(r.timeout);
 r.controller=null;r.timeout=null;r.loading=false;r.error=reason;r.cancelled=!reason;
 controller.abort();
 renderTaskExport(r);
}
function validTaskExportJSON(view,task){
 const snapshot=view?.export_snapshot;
 if(view?.id!==task||!Number.isInteger(view.revision)||view.revision<1||snapshot?.revision!==view.revision||
    !Number.isFinite(snapshot.captured_at)||snapshot.captured_at<0||!Array.isArray(view.turns)||!view.turns.length)return false;
 const seen=new Set();
 for(const [i,t] of view.turns.entries()){
  if(t?.number!==i+1||typeof t.content!=='string'||typeof t.status!=='string'||typeof t.run_id!=='string'||
     !t.run_id||seen.has(t.run_id)||i===0&&t.run_id!==task)return false;
  seen.add(t.run_id);
 }
 return true;
}
async function readTaskExport(response,task,kind,current){
 const format=TASK_EXPORT_FORMATS[kind];
 if(!response.ok){
  let message='下载未完成（'+response.status+'）';
  try{const data=await response.json();if(typeof data.error==='string'&&data.error.trim())message=data.error;}catch{}
  throw Error(message);
 }
 if(response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!==format.mime)throw Error('返回的 '+format.label+' 格式无效，请重试下载');
 const disposition=response.headers.get('Content-Disposition')||'';
 const filename=disposition.match(/(?:^|;)\s*filename="([^"]*)"/i)?.[1];
 const encoded=disposition.match(/(?:^|;)\s*filename\*=UTF-8''([^;\s]+)/i)?.[1];
 if(filename&&filename!==task+format.suffix||encoded&&encoded!==encodeURIComponent(task+format.suffix))throw Error('返回的文件名与当前任务不一致，请重试下载');
 const blob=await response.blob();
 if(!current())return;
 if(!blob.size)throw Error('返回的文件为空，请重试下载');
 if(kind==='json'){
  const text=await blob.text();if(!current())return;
  let view;
  try{view=JSON.parse(text);}catch{throw Error('返回的 JSON 无法读取，请重试下载');}
  if(!validTaskExportJSON(view,task))throw Error('返回的 JSON 对话记录不完整或任务编号不一致，请重试下载');
 }else{
  // The local service writes a heading or a ZIP without an archive comment.
  // Read only the envelope here. Full checksum verification stays in verify-export.
  const prefix=await blob.slice(0,4).text();if(!current())return;
  const valid=kind==='bundle'
   ?prefix==='PK\x03\x04'&&await blob.slice(-22,-18).text()==='PK\x05\x06'
   :prefix.startsWith('# ');
  if(!valid)throw Error('返回的 '+format.label+' 文件内容无效，请重试下载');
 }
 return blob;
}
async function downloadTaskExport(r=taskExportRequest){
 if(!r||!taskExportCurrent(r)||r.loading||r.excerpt)return;
 const kind=r.kind,format=TASK_EXPORT_FORMATS[kind],version=taskExportVersion(),controller=new AbortController();
 const current=()=>taskExportCurrent(r)&&r.controller===controller&&!controller.signal.aborted;
 r.loading=true;r.error=null;r.complete=null;r.cancelled=false;r.controller=controller;
 renderTaskExport(r);
 const timeout=r.timeout=setTimeout(()=>{
  if(current())cancelTaskExport(r,'准备文件超时，请重试下载。');
 },60000);
 try{
  const read=()=>fetch('/api/tasks/'+encodeURIComponent(r.task)+'/export?kind='+kind,{
   headers:{'X-Agent-Workspace':r.workspace,'X-Agent-Token':state.meta.csrf_token},signal:controller.signal,cache:'no-store'
  });
  let response=await read();
  if(!current())return;
  if(response.status===403){
   const denial=await response.clone().json().catch(()=>null);
   if(!current())return;
   if(typeof denial?.error==='string'&&denial.error.includes('页面会话已失效')){
    await renewPageSession(r.workspace,controller.signal);
    if(!current())return;
    response=await read();
   }
  }
  if(!current())return;
  const blob=await readTaskExport(response,r.task,kind,current);
  if(!current())return;
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=r.task+format.suffix;document.body.append(link);
  try{
   link.click();
   r.complete={version,bytes:blob.size,time:new Date().toLocaleTimeString('zh-CN',{hourCycle:'h23'})};
  }finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 }catch(error){
  if(current())r.error=error instanceof TypeError?'未能读取文件，请检查本地服务后重试。':error.message||'下载未完成，请重试。';
 }finally{
  clearTimeout(timeout);
  if(r.controller===controller){
   r.loading=false;r.controller=null;r.timeout=null;
   if(taskExportCurrent(r))renderTaskExport(r);
  }
 }
}
document.addEventListener('click',e=>{
 const bundle=e.target.closest('[data-task-export]'),conversation=e.target.closest('[data-task-conversation-export],[data-task-export-open]');
 if(bundle)openTaskExport('bundle',bundle);
 if(conversation)openTaskExport('markdown',conversation);
 if(e.target.closest('[data-task-export-cancel]'))cancelTaskExport();
 if(e.target.closest('[data-task-export-download]'))void downloadTaskExport();
});
document.addEventListener('change',e=>{if(e.target.name==='task-export-kind')changeTaskExportFormat(e.target.value);});
window.addEventListener('pagehide',closeTaskExport);window.addEventListener('hashchange',closeTaskExport);
