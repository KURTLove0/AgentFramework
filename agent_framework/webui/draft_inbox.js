'use strict';

// A read-only view of this browser's recovery records. Only task IDs leave
// this dialog. The conversation owns editing, reconciliation and sending.
const draftInboxDialog=$('#draft-inbox-dialog');
let draftInbox=null,draftJump=null;
function draftInboxCurrent(r){
 return !!r&&draftInbox===r&&r.dialog.open&&r.scope===runTextScope()&&
  r.hash===location.hash&&r.route===state.routeVersion;
}
function closeDraftInbox(restore=false){
 const r=draftInbox;if(!r)return;
 draftInbox=null;r.controller?.abort();r.backup?.request?.abort();clearTimeout(r.timer);
 draftInboxDialog.setAttribute('aria-labelledby','draft-inbox-title');
 if(r.dialog.open)r.dialog.close();
 r.dialog.replaceChildren();
 if(restore&&r.scope===runTextScope()&&r.route===state.routeVersion&&r.hash===location.hash&&!$('dialog[open]')){
  const target=commandFocusTarget(r.opener);
  if(document.activeElement===document.body||document.activeElement===r.opener||document.activeElement===target)
   target?.focus({preventScroll:true});
 }
}
function openDraftInbox(opener,saved=null){
 if($('dialog[open]'))return;
 const dialog=draftInboxDialog;
 const r=draftInbox={dialog,opener,scope:runTextScope(),hash:location.hash,route:state.routeVersion,
  workspace:state.workspaceId,selected:saved?.task,view:saved?.view,query:saved?.query||'',onlyReview:!!saved?.onlyReview};
 dialog.innerHTML=`<section class="structured-dialog-form">
  <div class="dialog-head">
   <h2 class="task-box-title" id="draft-inbox-title">${icon('pencil')}消息草稿</h2>
   <button type="button" class="text-button" id="draft-inbox-backup">备份草稿</button>
   <button type="button" class="text-button" id="draft-inbox-restore">恢复草稿</button>
   <button type="button" class="icon-button" data-close aria-label="关闭消息草稿">${icon('close')}</button>
  </div>
  <div class="draft-inbox-filters" role="search" aria-label="搜索本机保存的消息">
   <span class="task-box-search">${icon('search')}<input id="draft-inbox-search" type="search" placeholder="搜索消息、任务名称或编号" aria-label="搜索消息、任务名称或编号" maxlength="200" autocomplete="off" autofocus></span>
   <button class="button secondary" id="draft-inbox-review" type="button" aria-pressed="${r.onlyReview}">只看待核对</button>
   <button class="text-button" type="button" id="draft-inbox-refresh">${icon('refresh')}刷新</button>
  </div>
  <div class="draft-inbox-context">
   <span id="draft-inbox-status" role="status"></span>
   <button type="button" class="text-button" id="draft-inbox-reset" hidden>重置筛选</button>
  </div>
  <div class="draft-inbox-panes">
   <div id="draft-inbox-list" data-preview-text="draft-inbox-body" role="group" aria-label="有草稿或待处理消息的任务"></div>
   <section id="draft-inbox-preview" aria-labelledby="draft-inbox-task">
    <h3 id="draft-inbox-task"></h3>
    <div id="draft-inbox-views" role="group" aria-label="查看保留的内容"></div>
    <p id="draft-inbox-source"></p>
    <pre id="draft-inbox-body" tabindex="0" aria-label="消息原文"></pre>
   </section>
   <div id="draft-inbox-empty" hidden></div>
  </div>
  <div class="dialog-foot">
   <span id="draft-inbox-feedback" role="status"></span>
   <div class="toolbar">
    <button class="button secondary" id="draft-inbox-copy" type="button">复制原文</button>
    <button class="button primary" id="draft-inbox-continue" type="button">继续编辑</button>
   </div>
  </div>
 </section>`;
 $('#draft-inbox-search').value=r.query;
 if(saved)commandFocusTarget(opener)?.focus({preventScroll:true});
 dialog.showModal();
 $('#draft-inbox-search').focus({preventScroll:true});
 loadDraftInbox(r,saved);
}
function draftInboxVariants(item){
 const choices=[];
 if(item.text||item.shared!==null){
  choices.push({key:'draft',label:item.conflict?'本页输入':'消息草稿',text:item.text,note:item.status});
 }
 if(item.shared!==null)choices.push({key:'shared',label:'共享副本',text:item.shared,note:'此浏览器中的共享副本'});
 if(item.pending)choices.push({key:'pending',label:'发送记录',text:item.pending.text,note:item.pending.label});
 if(item.queue)choices.push({key:'queue',label:'排队修改',text:item.queue.text,note:item.queue.label});
 if(item.repair)choices.push({key:'repair',label:'异常副本',text:'',note:'可在原任务检查标签页副本中的文字。'});
 return choices;
}
function draftInboxNeedsReview(item){
 return !!(item.conflict||item.pending||item.queue||item.repair);
}
function draftInboxMatches(r){
 const query=r.query.trim(),hits=[];
 for(const item of r.items){
  if(r.onlyReview&&!draftInboxNeedsReview(item))continue;
  const context=r.names.get(item.task),title=context?.title||item.task;
  const choices=draftInboxVariants(item);
  if(!choices.length)continue;
  const titleHit=commandMatch(title,query);
  const match=query&&choices.find(choice=>commandMatch(choice.text,query));
  if(query&&!titleHit&&!match&&!commandMatch(item.task,query))continue;
  const review=r.onlyReview&&!item.conflict&&choices.find(c=>c.key==='pending'||c.key==='queue'||c.key==='repair');
  const preferred=match||review||choices.find(choice=>choice.text)||choices[0];
  const snippet=match?commandMatch(match.text,query).html:esc(Array.from(preferred.text.slice(0,240)).slice(0,100).join(''));
  hits.push({item,title,titleHit,choices,preferred,snippet,context});
 }
 return hits;
}
function draftInboxOption(hit,selected){
 const {item,title,titleHit,snippet,context}=hit;
 const labels=[item.conflict&&'版本不同',item.repair&&'异常副本',item.pending&&'发送待核对',item.queue&&'排队修改',context?.archived&&'已归档'].filter(Boolean);
 return `<button type="button" data-draft-task="${esc(item.task)}" data-review="${draftInboxNeedsReview(item)}" aria-pressed="${selected}" tabindex="${selected?0:-1}" aria-controls="draft-inbox-preview">
  <strong>${titleHit?.html||esc(title)}</strong>
  ${snippet?`<span class="draft-inbox-summary">${snippet}</span>`:''}
  <small>${esc(labels.join(' · ')||item.status)}${item.updated_at?`<time>${time(item.updated_at/1000)}</time>`:''}</small>
 </button>`;
}
function draftInboxStatus(r){
 const status=$('#draft-inbox-status');
 const notes=[`${r.hits.length} / ${r.items.length} 个任务`];
 if(r.loading)notes.push('正在读取任务名称…');
 if(r.failed)notes.push('部分任务名称读取失败，仍可复制本机原文。请刷新重试。');
 if(r.changed)notes.push('草稿有更新，请刷新后再继续。');
 notes.push(...r.warnings);
 status.textContent=notes.join(' · ');
 status.classList.toggle('is-warning',!!(r.failed||r.changed||r.warnings.length));
 $('#draft-inbox-refresh').setAttribute('aria-busy',String(r.loading));
 $('#draft-inbox-review').setAttribute('aria-pressed',String(r.onlyReview));
 $('#draft-inbox-reset').hidden=!r.onlyReview&&!r.query;
}
function showDraftText(body,text,query){
 const {hits}=taskSearchOffsets(text,query,200);
 const fragment=document.createDocumentFragment();
 let offset=0;
 for(const {start,end} of hits){
  const mark=document.createElement('mark');
  mark.textContent=text.slice(start,end);
  fragment.append(text.slice(offset,start),mark);
  offset=end;
 }
 fragment.append(text.slice(offset));
 body.replaceChildren(fragment);
 body.scrollTop=0;
 const first=body.querySelector('mark');
 if(first)body.scrollTop=first.getBoundingClientRect().top-body.getBoundingClientRect().top-body.clientHeight*.25;
}
function draftInboxPreview(r){
 const hit=r.hits.find(h=>h.item.task===r.selected);
 const choice=hit?.choices.find(c=>c.key===r.view)||hit?.preferred;
 const body=$('#draft-inbox-body'),views=$('#draft-inbox-views'),feedback=$('#draft-inbox-feedback');
 const empty=$('#draft-inbox-empty'),preview=$('#draft-inbox-preview');
 const copy=$('#draft-inbox-copy'),go=$('#draft-inbox-continue');
 $('#draft-inbox-list').hidden=preview.hidden=go.hidden=copy.hidden=!hit;
 empty.hidden=!!hit;
 if(!hit){
  empty.innerHTML=r.items.length?taskBoxEmpty('search','没有符合条件的消息','请调整关键词或重置筛选。'):
   taskBoxEmpty('pencil','暂无消息草稿','这里会显示此工作空间保存在本机的追问、发送记录和排队修改。');
  body.replaceChildren();views.replaceChildren();r.current=null;
  feedback.textContent=r.items.length?'':'草稿只保存在此浏览器。';
  return;
 }
 const {item,context,title}=hit;
 $('#draft-inbox-task').textContent=title;
 const key=choice.key,review=key==='shared'||key==='draft'&&item.conflict;
 r.view=key;
 const same=r.current?.item===item&&r.current.choice.key===key;
 if(!same){
  r.current={item,choice};
  views.innerHTML=hit.choices.map(c=>`<button type="button" data-draft-view="${c.key}" aria-pressed="${key===c.key}" aria-controls="draft-inbox-body">${c.label}</button>`).join('');
  views.hidden=hit.choices.length<2;
  copy.removeAttribute('aria-busy');copy.removeAttribute('aria-disabled');
  feedback.textContent=key==='repair'?'修复前，异常副本不包含在草稿备份中。':review?'核对后再选择要保留的版本。':'仅在此浏览器查看和搜索。';
 }
 const note=choice.text?choice.note:key==='shared'?'共享副本已清空':key==='draft'?'本页输入已清空':choice.note;
 $('#draft-inbox-source').textContent=[context?.archived&&'已归档',note,
  !context&&!r.loading&&!r.failed&&'暂时找不到原任务，可复制本机内容'].filter(Boolean).join(' · ');
 if(!same||r.bodyQuery!==r.query){
  r.bodyQuery=r.query;
  if(key==='repair')body.textContent='原记录已保留。请回到原任务检查可读的文字，再决定是否合并。';
  else showDraftText(body,choice.text,r.query);
 }
 copy.disabled=!choice.text;
 go.disabled=!context||r.changed;
 go.textContent=key==='repair'?'检查异常副本':review?'去核对版本':key==='pending'?'查看发送记录':key==='queue'?'查看排队修改':'继续编辑';
}
function renderDraftInbox(r,{reset=false,restore=null}={}){
 const list=$('#draft-inbox-list'),focused=document.activeElement.dataset.draftTask;
 const top=reset?0:restore?.scrollTop??list.scrollTop;
 r.hits=draftInboxMatches(r);
 const selected=r.hits.find(hit=>hit.item.task===r.selected)||r.hits[0];
 if(reset||selected?.item.task!==r.selected)r.view=null;
 r.selected=selected?.item.task;
 list.innerHTML=r.hits.map(hit=>draftInboxOption(hit,hit===selected)).join('');
 list.scrollTop=top;
 draftInboxStatus(r);draftInboxPreview(r);
 const target=restore?.task||focused;
 if(target){
  const button=Array.from(list.children).find(b=>b.dataset.draftTask===target);
  (button||$('#draft-inbox-search')).focus({preventScroll:true});
  if(button)button.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 if(restore&&restore.task===r.selected)$('#draft-inbox-body').scrollTop=restore.bodyTop;
 if(reset)list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',behavior:'instant'});
}
async function readDraftNames(r,task_ids,signal){
 const request={task_ids};
 const packet=await api('/api/draft-context',request,12000,true,
  {workspace:r.workspace,payload:JSON.stringify(request),signal});
 const ids=new Set(task_ids);
 if(!Array.isArray(packet?.tasks)||!packet.tasks.every(t=>t&&typeof t.title==='string'&&
    typeof t.archived==='boolean'&&ids.delete(t.task_id)))throw Error('任务名称与当前列表不符');
 return packet.tasks;
}
async function loadDraftInbox(r,restore=null){
 r.controller?.abort();
 const controller=r.controller=new AbortController();
 const current=()=>draftInboxCurrent(r)&&r.controller===controller;
 const {items,warnings}=scanDraftCatalog();
 Object.assign(r,{items,warnings,names:new Map(),failed:false,changed:false,loading:!!items.length});
 if(!restore?.query||!items.length)renderDraftInbox(r,{restore});
 else{
  r.hits=[];draftInboxStatus(r);
  $('#draft-inbox-copy').disabled=$('#draft-inbox-continue').disabled=true;
 }
 const initial=document.activeElement;
 for(let i=0;i<items.length;i+=100){
  const task_ids=items.slice(i,i+100).map(item=>item.task);
  try{
   const tasks=await readDraftNames(r,task_ids,controller.signal);
   if(!current())return;
   for(const task of tasks)r.names.set(task.task_id,task);
  }catch{
   if(!current())return;
   r.failed=true;break;
  }
 }
 if(!current())return;
 r.loading=false;
 renderDraftInbox(r,{restore:restore?.query&&initial===document.activeElement&&restore.query===r.query?restore:null});
}
function draftInboxChanged(r){
 const live=scanDraftCatalog();
 if(JSON.stringify(live.items)===JSON.stringify(r.items))return false;
 r.changed=true;draftInboxStatus(r);
 $('#draft-inbox-continue').disabled=true;
 return true;
}
async function copyInboxText(r){
 const current=r.current;
 if(!current?.choice.text||current.copying)return;
 const valid=()=>draftInboxCurrent(r)&&r.current===current;
 const button=$('#draft-inbox-copy'),feedback=$('#draft-inbox-feedback');
 current.copying=true;
 button.setAttribute('aria-busy','true');button.setAttribute('aria-disabled','true');
 feedback.textContent='正在复制…';
 try{
  await navigator.clipboard.writeText(current.choice.text);
  if(valid())feedback.textContent='已复制完整原文。';
 }catch{
  if(!valid())return;
  feedback.textContent='无法自动复制，请选中原文手动复制。';
  if(document.activeElement===button){
   const text=$('#draft-inbox-body'),range=document.createRange();
   text.focus();range.selectNodeContents(text);
   const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
  }
 }finally{
  current.copying=false;
  if(valid()){button.removeAttribute('aria-busy');button.removeAttribute('aria-disabled');}
 }
}
function continueDraftInbox(r){
 if(!r.current||r.changed||!r.names.has(r.selected))return;
 if(draftInboxChanged(r)){$('#draft-inbox-refresh').focus();return;}
 const {item,choice}=r.current,hash='#/runs/'+encodeURIComponent(item.task);
 if(hash!==location.hash)rememberTaskLookup(r,openDraftInbox,{
  task:item.task,view:choice.key,query:r.query,onlyReview:r.onlyReview,
  scrollTop:$('#draft-inbox-list').scrollTop,bodyTop:$('#draft-inbox-body').scrollTop
 });
 draftJump={scope:r.scope,route:r.route+1,task:item.task,view:choice.key,hash};
 closeDraftInbox();navigate('runs',item.task);
}
function finishDraftJump(){
 const jump=draftJump;if(!jump||state.routeVersion<jump.route)return;
 draftJump=null;
 if(jump.scope!==runTextScope()||jump.route!==state.routeVersion||jump.hash!==location.hash||
    !state.connected||state.routeErrorStatus||state.detail?.conversation?.id!==jump.task||$('dialog[open]'))return;
 if(taskSearchState()?.open)closeTaskSearch({compose:true});
 const input=$('#task-chat-input');
 let target;
 if(jump.view==='pending')target=$('#task-message-resolve')||$('#task-message-review')||$('#task-message-status');
 else if(jump.view==='queue')target=$('.queue-edit-notice [data-queue-edit]');
 else if(jump.view==='repair')target=$('#chat-draft-status [data-chat-draft-repair]');
 else target=$('#chat-draft-status [data-chat-draft-review]')||input;
 if(!target||target.disabled){
  target=$('#task-chat-form');
  toast(input?.disabled?'此任务暂时不能继续对话，输入仍保留在本机。':'原记录已变化，请核对当前对话。');
 }
 if(!target)return;
 if(target.tabIndex<0)target.tabIndex=-1;
 target.focus({preventScroll:true});
 if(target===input)input.setSelectionRange(input.value.length,input.value.length);
 target.scrollIntoView({block:'nearest',behavior:'instant'});
}
function filterDraftInbox(r){
 r.query=$('#draft-inbox-search').value;
 renderDraftInbox(r,{reset:true});
}
draftInboxDialog.addEventListener('close',()=>{
 if(!draftInboxDialog.open)closeDraftInbox(true);
});
draftInboxDialog.addEventListener('input',event=>{
 if(event.target.id==='draft-inbox-search'&&!event.isComposing&&draftInboxCurrent(draftInbox))
  filterDraftInbox(draftInbox);
});
draftInboxDialog.addEventListener('compositionend',event=>{
 if(event.target.id==='draft-inbox-search'&&draftInboxCurrent(draftInbox))filterDraftInbox(draftInbox);
});
draftInboxDialog.addEventListener('keydown',event=>{
 if(!draftInboxCurrent(draftInbox)||event.isComposing||state.composing||event.keyCode===229)return;
 const target=event.target,search=target.id==='draft-inbox-search';
 if(search&&event.key==='Escape'){
  event.preventDefault();closeDraftInbox(true);return;
 }
 if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
 const list=$('#draft-inbox-list');
 if(search&&['Enter','ArrowDown'].includes(event.key)){
  event.preventDefault();
  (list.querySelector('[aria-pressed=true]')||list.firstElementChild)?.focus();
 }else if(target.dataset.draftTask){
  const next={ArrowDown:target.nextElementSibling,ArrowUp:target.previousElementSibling,
   Home:list.firstElementChild,End:list.lastElementChild}[event.key];
  if(next){event.preventDefault();next.focus();next.click();}
 }
});
document.addEventListener('click',event=>{
 const button=event.target.closest('button');
 if(!button||button.disabled)return;
 if(button.id==='workbench-drafts')return openDraftInbox(button);
 const r=draftInbox;
 if(!draftInboxCurrent(r)||!r.dialog.contains(button))return;
 if(button.dataset.draftTask){
  r.selected=button.dataset.draftTask;r.view=null;
  for(const el of $('#draft-inbox-list').children){
   el.setAttribute('aria-pressed',String(el===button));el.tabIndex=el===button?0:-1;
  }
  draftInboxPreview(r);return;
 }
 if(button.dataset.draftView){
  r.view=button.dataset.draftView;
  draftInboxPreview(r);$('#draft-inbox-views [aria-pressed=true]')?.focus({preventScroll:true});return;
 }
 switch(button.id){
  case 'draft-inbox-backup':
  case 'draft-inbox-restore':return draftBackup.open(r,button);
  case 'draft-inbox-review':r.onlyReview=!r.onlyReview;return filterDraftInbox(r);
  case 'draft-inbox-reset':
   r.onlyReview=false;$('#draft-inbox-search').value='';$('#draft-inbox-search').focus();return filterDraftInbox(r);
  case 'draft-inbox-copy':return copyInboxText(r);
  case 'draft-inbox-refresh':return loadDraftInbox(r);
  case 'draft-inbox-continue':return continueDraftInbox(r);
 }
});
window.addEventListener('storage',event=>{
 const r=draftInbox;
 if(!draftInboxCurrent(r)||event.key!==null&&!event.key.startsWith('task-chat-draft:'))return;
 clearTimeout(r.timer);
 r.timer=setTimeout(()=>{if(draftInboxCurrent(r))draftInboxChanged(r);},180);
});
window.addEventListener('pagehide',()=>{draftJump=null;closeDraftInbox();});
