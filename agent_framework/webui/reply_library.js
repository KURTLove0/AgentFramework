'use strict';

// The library is read on demand. The run list's filters, selection and
// background refresh cycle remain independent of this dialog.
let replyLibrary=null;
const libraryMarkSaves=new Map();
function replyLibraryCurrent(r){
 return !!r&&replyLibrary===r&&r.dialog.open&&r.scope===runTextScope()&&
  r.route===state.routeVersion&&r.hash===location.hash;
}
function closeReplyLibrary(restore=false){
 const r=replyLibrary;if(!r)return;
 replyLibrary=null;r.read?.abort();r.collection?.request?.abort();r.lists?.request?.abort();
 r.collection=null;r.dialog.setAttribute('aria-labelledby','reply-library-title');
 if(r.dialog.open)r.dialog.close();
 r.dialog.replaceChildren();
 if(restore&&r.scope===runTextScope()&&r.route===state.routeVersion&&r.hash===location.hash&&!$('dialog[open]')){
  const target=commandFocusTarget(r.opener);
  if(r.inbox)return openReplyInbox(target,r.inbox);
  if(document.activeElement===document.body||document.activeElement===r.opener||document.activeElement===target)
   target?.focus({preventScroll:true});
 }
}
function openReplyLibrary(opener,saved=null,listsOnly=false){
 if($('dialog[open]'))return;
 const dialog=$('#reply-library-dialog');
 const r=replyLibrary={dialog,opener,scope:runTextScope(),workspace:state.workspaceId,route:state.routeVersion,
  hash:location.hash,items:[],undo:null,read:null,write:null,notice:'',inbox:saved?.inbox};
 dialog.innerHTML=`<section class="structured-dialog-form" id="reply-library-browser">
  <div class="dialog-head">
   <h2 id="reply-library-title">已标记回复</h2>
   <button type="button" class="text-button" id="reply-lists-open">回复清单</button>
   <button type="button" class="text-button" id="reply-collection-start" hidden>${icon('download')}整理导出</button>
   <button type="button" class="text-button" id="reply-collection-exit" hidden>退出整理</button>
   ${r.inbox?'<button type="button" class="text-button" data-close>返回收件箱</button>':
    `<button type="button" class="icon-button" data-close aria-label="关闭已标记回复">${icon('close')}</button>`}
  </div>
  <form id="reply-library-filter" role="search" aria-label="查找已标记回复">
   <input id="reply-library-search" type="search" placeholder="搜索回复正文或任务名称" aria-label="搜索回复正文或任务名称"
     autocomplete="off" maxlength="200" autofocus aria-describedby="reply-library-status">
   <select id="reply-library-visibility" aria-label="任务归档范围" data-no-picker>
    <option value="all">全部任务</option><option value="active">未归档</option><option value="archived">已归档</option>
   </select>
   <button type="submit" class="button primary" id="reply-library-submit">搜索</button>
   <button type="button" class="text-button" id="reply-library-reset">重置</button>
  </form>
  <div class="reply-library-context">
   <span id="reply-library-status" role="status"></span>
   <button type="button" class="text-button" id="reply-collection-page" hidden>本页全选</button>
   <button type="button" class="text-button" id="reply-library-refresh">${icon('refresh')}刷新</button>
  </div>
  <div class="dialog-body" id="reply-library-results" role="region" aria-label="标记列表"></div>
  <div id="reply-library-feedback" hidden>
   <span id="reply-library-notice" role="status"></span>
   <button type="button" class="text-button" id="reply-library-undo" hidden>重新标记</button>
   <span id="reply-library-error" role="alert"></span>
   <span role="alert" id="reply-collection-warning"></span>
   <button type="button" class="text-button" id="reply-library-retry" hidden>重试本页</button>
  </div>
  <div class="dialog-foot">
   <button type="button" id="reply-library-first" class="text-button" hidden>回到首页</button>
   <div class="toolbar" id="reply-library-pages">
    <button type="button" id="reply-library-prev" class="button secondary">上一页</button>
    <button type="button" id="reply-library-next" class="button secondary">下一页</button>
   </div>
   <button type="button" class="button primary" id="reply-collection-review" hidden>查看已选</button>
  </div>
 </section>`;
 const page=saved?.page||{search:'',visibility:'all',cursors:[]};
 $('#reply-library-search').value=saved?.draft??page.search;
 $('#reply-library-visibility').value=page.visibility;
 // Native dialog dismissal restores the element that had focus at showModal.
 // Coming back from a reply, the run list may just have focused its task link.
 if(saved)commandFocusTarget(opener)?.focus({preventScroll:true});
 dialog.showModal();
 if(listsOnly){
  r.page=page;r.deferred=true;
  return replyLists.open(r,$('#reply-lists-open'));
 }
 $('#reply-library-search').focus({preventScroll:true});
 readReplyLibrary(r,page,saved);
}
function replyLibrarySummary(row,query){
 const title=commandMatch(row.title,query)?.html||esc(row.title);
 const snippet=query&&row.match?`${esc(row.before)}<mark>${esc(row.match)}</mark>${esc(row.after)}`:
  esc(row.before+row.match+row.after);
 return `<span class="reply-library-caption">
    <strong>${title}</strong><span>第 ${row.number} 轮${row.archived?' · 已归档':''}</span>
    ${row.marked_at?`<time title="${time(row.marked_at,true)}">${time(row.marked_at)}</time>`:''}
   </span>
   <span class="reply-library-excerpt">${snippet}</span>`;
}
function replyLibraryRow(row,query,collecting){
 const id=esc(row.run_id),summary=replyLibrarySummary(row,query);
 if(collecting)return `<li class="reply-collection-choice">
  <label><input type="checkbox" data-collect-run="${id}"><span>${summary}</span></label>
 </li>`;
 return `<li>
  <button type="button" data-reply-open="${id}" title="${esc(row.title)}">
   ${summary}
  </button>
  <button type="button" class="text-button" data-reply-remove="${id}" aria-label="取消标记「${esc(row.title)}」第 ${row.number} 轮">取消标记</button>
 </li>`;
}
function replyLibraryControls(r){
 const {search,visibility,cursors}=r.page;
 const busy=!!(r.write||r.read),results=$('#reply-library-results');
 results.setAttribute('aria-busy',String(!!r.read));
 const draft=$('#reply-library-search').value.trim()!==search;
 const status=r.read?'正在读取标记…':r.error?'未能读取本页':`第 ${cursors.length+1} 页 · 本页 ${r.items.length} 条`;
 $('#reply-library-status').textContent=status+(draft?' · 输入的关键词尚未搜索':r.collection?' · 可跨页选 50 条':' · 最新标记在前');
 $('#reply-library-reset').disabled=!!r.write||(!draft&&!search&&visibility==='all'&&!cursors.length);
 $('#reply-library-visibility').disabled=!!r.write;
 $('#reply-library-submit').disabled=!!r.write;
 $('#reply-library-prev').disabled=busy||!cursors.length;
 $('#reply-library-next').disabled=busy||!r.next;
 const paged=!!(cursors.length||r.next);
 $('#reply-library-pages').hidden=!paged;
 $('#reply-library-pages').closest('.dialog-foot').hidden=!paged&&!r.collection;
 $('#reply-library-first').hidden=!cursors.length;
 $('#reply-library-first').disabled=busy;
 $('#reply-library-feedback').hidden=!(r.error||(r.collection?r.collection.warning:r.notice||r.undo));
 $('#reply-library-notice').hidden=!!r.collection;
 $('#reply-collection-warning').textContent=r.collection?.warning||'';
 $('#reply-library-notice').textContent=r.notice;
 $('#reply-library-error').textContent=r.error||'';
 $('#reply-library-retry').hidden=!r.error;
 $('#reply-library-undo').hidden=!r.undo||!!r.collection;
 syncCollectionPicker(r);
 for(const el of $$('[data-reply-remove],#reply-library-refresh,#reply-library-undo'))
  el.setAttribute('aria-disabled',String(busy));
 for(const el of results.querySelectorAll('[data-reply-open]'))el.setAttribute('aria-disabled',String(!!r.write));
}
function validateReplyLibraryPage(packet,limit=25){
 const {items,next_cursor:cursor}=packet||{};
 if(!Array.isArray(items)||items.length>limit||cursor!==null&&(!items.length||typeof cursor!=='string'||!cursor)||
    items.some(row=>!row||!row.task_id||!row.run_id||!row.title||typeof row.archived!=='boolean'||
     ![row.task_id,row.run_id,row.title,row.before,row.match,row.after].every(x=>typeof x==='string')||
     ![row.number,row.revision].every(n=>Number.isSafeInteger(n)&&n>0)||
     row.marked_at!==null&&!Number.isFinite(row.marked_at))||
    new Set(items.map(row=>row.run_id)).size!==items.length)
  throw Error('标记列表内容不完整，请重新读取。');
}
async function readReplyLibrary(r,page,restore=null){
 if(!replyLibraryCurrent(r)||r.write||r.collection?.reviewing||r.lists)return;
 r.deferred=false;
 r.read?.abort();
 const controller=r.read=new AbortController();
 const current=()=>replyLibraryCurrent(r)&&r.read===controller;
 const list=$('#reply-library-results'),focus=document.activeElement;
 const {search,visibility,cursors}=page,params=new URLSearchParams({search,visibility,limit:25});
 if(cursors.length)params.set('cursor',cursors.at(-1));
 r.page=page;r.error='';r.items=[];r.next=null;
 list.replaceChildren();
 replyLibraryControls(r);
 try{
  const packet=await api('/api/reply-library?'+params,undefined,15000,true,{workspace:r.workspace,signal:controller.signal,requireSession:true});
  if(!current())return;
  validateReplyLibraryPage(packet);
  r.items=packet.items;r.next=packet.next_cursor;
  if(r.items.length){
   if(r.collection)reconcileCollectionPage(r);
   renderReplyLibraryRows(r);
  }else{
   const empty=cursors.length?'当前页已没有标记，可返回上一页。':search||visibility!=='all'?
    '没有匹配的标记。试试其他关键词，或重置筛选。':'还没有标记。在对话或收件箱中点击「标记回复」，就能在这里找回。';
   list.innerHTML=`<p class="reply-library-empty">${empty}</p>`;
  }
 }catch(error){
  if(!current())return;
  r.error=error.status===400&&cursors.length?'分页位置已失效，请回到首页。':
   /身份已变化|环境已变化/.test(error.message)?error.message:'读取标记失败，请重试。';
 }finally{
  if(current()){
   r.read=null;replyLibraryControls(r);
   const active=document.activeElement;
   if(restore)list.scrollTop=restore.scrollTop;
   if(active===document.body||active===focus){
    const target=restore?.run||restore?.undo||active===document.body;
    if(target){
     const match=Array.from(list.querySelectorAll('[data-reply-open]')).find(el=>el.dataset.replyOpen===restore?.run);
     const control=r.error?$('#reply-library-retry'):restore?.undo&&r.undo?$('#reply-library-undo'):match;
     (control||$('#reply-library-search')).focus({preventScroll:true});
     if(match&&match===control)match.scrollIntoView({block:'nearest',behavior:'instant'});
    }
   }
  }
 }
}
function renderReplyLibraryRows(r){
 $('#reply-library-results').innerHTML='<ol>'+r.items.map(row=>replyLibraryRow(row,r.page.search,!!r.collection)).join('')+'</ol>';
}

// A lost response may be a committed edit. Reconcile by reading this turn's
// revision. A retry of the list never repeats a write.
async function setLibraryMark(r,row,marked){
 if(!replyLibraryCurrent(r)||r.read||r.write||r.collection||!row)return;
 const {number,run_id,revision,task_id}=row;
 const path='/api/tasks/'+encodeURIComponent(task_id)+'/reply-marks';
 const payload={number,run_id,revision,marked},list=$('#reply-library-results');
 const active=document.activeElement,scrollTop=list.scrollTop;
 const matches=mark=>validReplyMark(mark)&&mark.run_id===run_id&&mark.number===number&&
  mark.revision===revision+1&&mark.marked===marked;
 r.write=true;r.notice=marked?'正在恢复标记…':'正在取消标记…';
 replyLibraryControls(r);
 let mark,verified=false;
 // A person can return to the inbox before the server receives this
 // request. Let its list wait for the receipt without keeping a modal open.
 const saving=api(path,payload).then(packet=>{
  if(packet?.task_id!==task_id||!matches(packet.mark))throw Error('标记回执不匹配');
  return packet.mark;
 });
 libraryMarkSaves.set(r.scope,saving);
 try{
  mark=await saving;
 }catch(error){
  if(!replyLibraryCurrent(r))return;
  if(error.status===409)r.notice='标记已变化，请核对最新列表。';
  else{
   try{
    const packet=await api(path);
    const current=packet?.task_id===task_id&&packet.marks.find(m=>m.run_id===run_id);
    if(matches(current)){mark=current;verified=true;}
    else r.notice='未确认本次修改，请核对最新列表。';
   }catch{r.notice='暂时无法确认修改结果，请刷新列表核对。';}
  }
 }finally{
  if(libraryMarkSaves.get(r.scope)===saving)libraryMarkSaves.delete(r.scope);
 }
 if(!replyLibraryCurrent(r))return;
 r.write=false;r.undo=null;
 if(mark){
  if(!marked)r.undo={task_id,title:row.title,...mark};
  const label=Array.from(row.title);
  r.notice=(verified?'已核对，':'')+'已'+(marked?'恢复':'取消')+'「'+label.slice(0,18).join('')+
   (label.length>18?'…':'')+'」第 '+number+' 轮的标记。若清单显示这条回复不可用，可在清单中点「找回回复」。';
  if(state.detail?.conversation?.id===task_id){
   state.detail=mergeReplyMarks(state.detail,{conversation:{id:task_id},reply_marks:{task_id,marks:[mark]}});
   state.fingerprint='';render();
  }
 }
 const page=mark&&marked?{...r.page,cursors:[]}:r.page;
 const restore={scrollTop:marked?0:scrollTop};
 if(document.activeElement===active&&mark){
  if(marked)restore.run=run_id;
  else restore.undo=true;
 }
 await readReplyLibrary(r,page,restore);
}

function visitLibraryReply(r,row){
 const hash='#/runs/'+encodeURIComponent(row.task_id)+'/turn/'+row.number+'/assistant';
 if(hash!==location.hash)rememberTaskLookup(r,openReplyLibrary,{page:r.page,run:row.run_id,inbox:r.inbox,
  draft:$('#reply-library-search').value,scrollTop:$('#reply-library-results').scrollTop});
 closeReplyLibrary();
 openRunTurn(row.task_id,row.number,'assistant',row.match?r.page.search:'');
}
function filterReplyLibrary(r){
 if(!replyLibraryCurrent(r)||r.write||state.composing)return;
 if(!r.undo)r.notice='';
 const search=$('#reply-library-search').value.trim(),visibility=$('#reply-library-visibility').value;
 readReplyLibrary(r,{search,visibility,cursors:[]});
}
const replyLibraryDialog=$('#reply-library-dialog');
replyLibraryDialog.addEventListener('cancel',event=>{
 if(replyLibrary?.lists?.writing)event.preventDefault();
});
replyLibraryDialog.addEventListener('close',()=>{
 if(!replyLibraryDialog.open)closeReplyLibrary(true);
});
replyLibraryDialog.addEventListener('submit',event=>{
 event.preventDefault();
 if(event.target.id==='reply-library-filter')filterReplyLibrary(replyLibrary);
});
replyLibraryDialog.addEventListener('input',event=>{
 if(event.target.id==='reply-library-search'&&replyLibraryCurrent(replyLibrary))replyLibraryControls(replyLibrary);
});
replyLibraryDialog.addEventListener('change',event=>{
 if(event.target.id==='reply-library-visibility')filterReplyLibrary(replyLibrary);
});
replyLibraryDialog.addEventListener('keydown',event=>{
 if(event.isComposing||state.composing||event.keyCode===229)return;
 if(replyLibrary?.lists)return;
 if(event.key==='Escape'&&replyLibraryCurrent(replyLibrary)&&replyLibrary.collection){
  event.preventDefault();stepBackCollection(replyLibrary);return;
 }
 if(event.key==='Escape'&&event.target.id==='reply-library-search'){
  event.preventDefault();closeReplyLibrary(true);
 }
 if(event.key==='ArrowDown'&&event.target.id==='reply-library-search'&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey){
  const first=$('#reply-library-results :is([data-reply-open],[data-collect-run])');
  if(first){event.preventDefault();first.focus();}
 }
});
document.addEventListener('click',event=>{
 const button=event.target.closest('button');
 if(!button||button.disabled)return;
 if(button.id==='run-reply-library')return openReplyLibrary(button);
 const r=replyLibrary;
 if(!replyLibraryCurrent(r)||!r.dialog.contains(button)||r.write)return;
 if(r.lists)return;
 if(button.id==='reply-lists-open'||button.id==='reply-list-save')return replyLists.open(r,button);
 if(button.id.startsWith('reply-collection-')||button.dataset.collectMove)return collectionAction(r,button);
 if(r.collection?.reviewing)return;
 if(button.id==='reply-library-reset'){
  $('#reply-library-search').value='';$('#reply-library-visibility').value='all';
  $('#reply-library-search').focus();filterReplyLibrary(r);return;
 }
 if(r.read)return;
 const {page}=r,cursors=page.cursors;
 switch(button.id){
  case 'reply-library-refresh':
  case 'reply-library-retry':
   if(!r.undo)r.notice='';
   return readReplyLibrary(r,page,{scrollTop:$('#reply-library-results').scrollTop});
  case 'reply-library-first':return readReplyLibrary(r,{...page,cursors:[]});
  case 'reply-library-prev':return readReplyLibrary(r,{...page,cursors:cursors.slice(0,-1)});
  case 'reply-library-next':return readReplyLibrary(r,{...page,cursors:[...cursors,r.next]});
  case 'reply-library-undo':return setLibraryMark(r,r.undo,true);
 }
 const id=button.dataset.replyOpen||button.dataset.replyRemove;
 const row=id&&r.items.find(item=>item.run_id===id);
 if(row&&!r.collection&&button.dataset.replyOpen)return visitLibraryReply(r,row);
 if(row&&button.dataset.replyRemove)return setLibraryMark(r,row,false);
});
window.addEventListener('pagehide',()=>closeReplyLibrary());
