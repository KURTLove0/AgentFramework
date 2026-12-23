'use strict';

// Keep only turn identities and revisions in memory across dialog dismissal.
// A later visit can check the result of a write even if its response was lost.
let replyInbox=null;
const inboxWrites=new Map(),inboxUndos=new Map(),replyReadIndexes=new WeakMap();
const inboxCountValid=n=>Number.isSafeInteger(n)&&n>=0;
function replyReadIndex(packet){
 if(!packet)return new Map();
 if(!replyReadIndexes.has(packet))replyReadIndexes.set(packet,new Map(packet.items.map(row=>[row.run_id,row])));
 return replyReadIndexes.get(packet);
}
function mergeReplyReads(chosen,other){
 const task=chosen?.conversation?.id,packet=other?.reply_reads;
 if(!task||packet?.task_id!==task||other.conversation?.id!==task||chosen.reply_reads===packet)return chosen;
 const merged=new Map(replyReadIndex(chosen.reply_reads));
 let changed=false;
 for(const row of packet.items){
  const old=merged.get(row.run_id);
  if(!old||row.revision>old.revision||row.revision===old.revision&&row.checkpoint_version>old.checkpoint_version){
   merged.set(row.run_id,row);changed=true;
  }
 }
 return changed?{...chosen,reply_reads:{task_id:task,items:[...merged.values()].sort((a,b)=>a.number-b.number)}}:chosen;
}
function chatReplyState(turn){
 const packet=state.detail?.reply_reads;
 if(!packet||packet.task_id!==state.detail.conversation?.id||!canSelectReply(turn))return;
 const row=replyReadIndex(packet).get(turn.run_id);
 if(row?.number===turn.number&&row.checkpoint_version===turn.checkpoint_version)return row;
}
function chatReplyReadButton(turn){
 const row=chatReplyState(turn);
 if(!row)return '';
 const action=inboxWrites.get(runTextScope()),verify=action&&!action.pending;
 const saving=action?.pending&&action.items.some(item=>item.run_id===row.run_id);
 const label=verify?'核对上次更改':saving?'正在保存…':row.read?'已阅':'标为已阅';
 const hint=verify?label:row.read?'标为待阅':'标为已阅';
 return `<button type="button" id="task-reply-read-${row.number}" class="text-button"
  data-chat-read="${esc(row.run_id)}" data-read-revision="${row.revision}" data-read-version="${row.checkpoint_version}"
  aria-pressed="${row.read}" aria-label="第 ${row.number} 轮回复，${hint}" title="${hint}"
  ${action?.pending?'aria-disabled="true"':''} ${saving?'aria-busy="true"':''}>${icon(row.read?'check':'inbox')}${label}</button>`;
}
function inboxCounter(count){
 return inboxCountValid(count)&&count>0?`<span class="inbox-count">${count}</span>`:'';
}
function replyInboxEntry(){
 const count=attentionState().data?.unread_reply_count;
 return `<button type="button" class="text-button" id="workbench-reply-inbox" aria-haspopup="dialog"
  aria-label="回复收件箱${inboxCountValid(count)?'，'+count+' 条待阅':''}">${icon('inbox')}回复收件箱${inboxCounter(count)}</button>`;
}
function syncInboxCount(count){
 const h=attentionState();
 h.replyVersion=(h.replyVersion||0)+1;
 if(h.data)h.data.unread_reply_count=count;
 const button=$('#workbench-reply-inbox');
 if(button){
  button.setAttribute('aria-label','回复收件箱，'+count+' 条待阅');
  button.innerHTML=icon('inbox')+'回复收件箱'+inboxCounter(count);
 }
}
function replyInboxCurrent(r){
 return !!r&&replyInbox===r&&r.dialog.open&&r.scope===runTextScope()&&r.route===state.routeVersion&&r.hash===location.hash;
}
function noticeReplyInboxCount(count){
 const r=replyInbox;
 if(!replyInboxCurrent(r)||!inboxCountValid(count)||r.read||r.count===count)return;
 // The page is a snapshot. Never silently replace the rows under a bulk action.
 r.changed=true;inboxControls(r);
}
function closeReplyInbox(restore=false){
 const r=replyInbox;if(!r)return;
 replyInbox=null;r.read?.abort();
 r.reader?.dispose();
 if(r.dialog.open)r.dialog.close();
 r.dialog.replaceChildren();
 if(restore&&r.scope===runTextScope()&&r.hash===location.hash&&r.route===state.routeVersion&&!$('dialog[open]')){
  const target=commandFocusTarget(r.opener);
  if([document.body,r.opener,target].includes(document.activeElement))target?.focus({preventScroll:true});
 }
}
function openReplyInbox(opener,saved=null){
 if($('dialog[open]'))return;
 const dialog=$('#reply-inbox-dialog'),page=saved?.page||{search:'',status:'unread',mark:'all',visibility:'all',cursors:[]};
 const r=replyInbox={dialog,opener,scope:runTextScope(),workspace:state.workspaceId,route:state.routeVersion,hash:location.hash,
  items:[],page,next:null,read:null,notice:'',error:'',count:null,changed:false,removal:null};
 dialog.innerHTML=`<section class="structured-dialog-form">
  <div class="dialog-head">
   <h2 class="task-box-title" id="reply-inbox-title">${icon('inbox')}回复收件箱</h2>
   <button type="button" id="reply-inbox-library" class="text-button" aria-haspopup="dialog">${icon('bookmark')}已标记回复</button>
   <button type="button" class="icon-button" data-close aria-label="关闭回复收件箱">${icon('close')}</button>
  </div>
  <form id="reply-inbox-filter" role="search" aria-label="查找回复">
   <span class="task-box-search">${icon('search')}<input id="reply-inbox-search" type="search" maxlength="200" autocomplete="off" autofocus
    placeholder="搜索回复正文或任务名称" aria-label="搜索回复正文或任务名称"></span>
   <select id="reply-inbox-status" aria-label="阅览状态" data-no-picker>
    <option value="unread">待阅</option><option value="read">已阅</option><option value="all">全部回复</option>
   </select>
   <select id="reply-inbox-mark" aria-label="标记状态" data-no-picker>
    <option value="all">不限标记</option><option value="marked">已标记</option><option value="unmarked">未标记</option>
   </select>
   <select id="reply-inbox-visibility" aria-label="任务归档范围" data-no-picker>
    <option value="all">全部任务</option><option value="active">未归档</option><option value="archived">已归档</option>
   </select>
   <button type="submit" class="button primary" id="reply-inbox-submit">搜索</button>
   <button type="button" class="text-button" id="reply-inbox-reset">重置</button>
  </form>
  <div class="inbox-context">
   <span id="reply-inbox-progress" role="status"></span>
   <button type="button" class="text-button" id="reply-inbox-page" hidden></button>
   <button type="button" class="text-button" id="reply-inbox-refresh">${icon('refresh')}刷新</button>
  </div>
  <div class="dialog-body" id="reply-inbox-results" role="region" aria-label="回复列表" tabindex="0"></div>
  ${inboxMarkPrompt('reply-inbox')}
  <div id="reply-inbox-feedback" hidden>
   <span id="reply-inbox-notice" role="status"></span>
   <span id="reply-inbox-error" role="alert"></span>
   <button type="button" class="text-button" id="reply-inbox-check" hidden>核对结果</button>
   <button type="button" class="text-button" id="reply-inbox-undo" hidden>撤销</button>
  </div>
  <div class="dialog-foot">
   <button type="button" id="reply-inbox-first" class="text-button" hidden>回到首页</button>
   <div class="toolbar">
    <button type="button" class="button secondary" id="reply-inbox-prev">上一页</button>
    <button type="button" class="button secondary" id="reply-inbox-next">下一页</button>
   </div>
  </div>
 </section>`;
 $('#reply-inbox-search').value=saved?.draft??page.search;
 $('#reply-inbox-status').value=page.status;
 $('#reply-inbox-mark').value=page.mark;
 $('#reply-inbox-visibility').value=page.visibility;
 if(saved)commandFocusTarget(opener)?.focus({preventScroll:true});
 dialog.showModal();
 $(saved?.library?'#reply-inbox-library':'#reply-inbox-search').focus({preventScroll:true});
 readReplyInbox(r,page,saved);
}
function inboxControls(r){
 const action=inboxAction(r),undo=inboxUndos.get(r.scope);
 const locked=!!(action||r.removal),busy=!!(r.read||locked),page=r.page.cursors.length+1;
 const unread=r.items.filter(row=>!row.read).length;
 const progress=r.read?(libraryMarkSaves.has(r.scope)?'正在更新标记…':'正在读取回复…'):r.changed?'待阅数量有变化，刷新查看':r.error?'第 '+page+' 页':
  `共 ${r.count} 条待阅 · 第 ${page} 页 · 本页 ${r.items.length} 条`;
 $('#reply-inbox-progress').textContent=progress;
 $('#reply-inbox-results').setAttribute('aria-busy',String(!!r.read));
 $('#reply-inbox-page').hidden=!unread;
 $('#reply-inbox-page').textContent=`本页 ${unread} 条标为已阅`;
 $('#reply-inbox-first').hidden=page===1;
 $('#reply-inbox-prev').disabled=busy||page===1;
 $('#reply-inbox-next').disabled=busy||!r.next;
 $('#reply-inbox-dialog .dialog-foot').hidden=page===1&&!r.next;
 for(const control of $$('#reply-inbox-filter :is(input,select,button)'))control.disabled=locked;
 for(const control of $$('[data-inbox-open],[data-inbox-preview],#reply-inbox-refresh,#reply-inbox-first,#reply-inbox-library'))
  control.setAttribute('aria-disabled',String(busy));
 for(const control of $$('[data-inbox-mark],[data-inbox-toggle],#reply-inbox-page,#reply-inbox-undo'))
  control.setAttribute('aria-disabled',String(busy||!!r.error));
 $('#reply-inbox-feedback').hidden=!!r.removal||!(r.notice||r.error||action||undo);
 $('#reply-inbox-notice').textContent=action?(action.pending?(action.check?'正在核对…':'正在保存…'):''):
  r.notice||(undo?undo.notice:'');
 $('#reply-inbox-error').textContent=action?action.error:r.error;
 $('#reply-inbox-check').hidden=!action||action.pending;
 $('#reply-inbox-check').disabled=!!r.read;
 $('#reply-inbox-undo').hidden=!undo||!!action;
 $('#reply-inbox-undo').textContent=undo&&r.notice&&r.notice!==undo.notice?'撤销阅览更改':'撤销';
}

function validInboxReceipt(row){
 return row&&typeof row.run_id==='string'&&row.run_id&&typeof row.task_id==='string'&&row.task_id&&
  typeof row.read==='boolean'&&row.number>0&&[row.number,row.revision,row.checkpoint_version].every(inboxCountValid);
}
function validateInboxPage(packet,page){
 const {items,next_cursor:cursor,unread_count:count}=packet||{};
 if(!Array.isArray(items)||items.length>8||!inboxCountValid(count)||
    cursor!==null&&(items.length!==8||typeof cursor!=='string'||!cursor||page.cursors.includes(cursor))||
    items.some(row=>!validInboxReceipt(row)||!validInboxMark(row.mark,row)||!row.title||typeof row.archived!=='boolean'||
     ![row.title,row.before,row.match,row.after].every(x=>typeof x==='string')||
     page.mark!=='all'&&row.mark.marked!==(page.mark==='marked')||
     page.status!=='all'&&row.read!==(page.status==='read')||
     page.visibility!=='all'&&row.archived!==(page.visibility==='archived')||
     row.received_at!==null&&!Number.isFinite(row.received_at))||
    new Set(items.map(row=>row.run_id)).size!==items.length||count<items.filter(row=>!row.read).length)
  throw Error('回复列表内容不完整。');
}
function inboxRows(r){
 const {items,page}=r;
 if(!items.length){
  if(page.cursors.length)return taskBoxEmpty('inbox','本页已没有回复','可返回上一页。');
  if(page.mark==='marked'&&page.status!=='all'&&!page.search&&page.visibility==='all')
   return taskBoxEmpty('bookmark','当前阅览状态下没有已标记的回复','选择「全部回复」可查看所有标记。');
  if(page.search||page.visibility!=='all'||page.mark!=='all')
   return taskBoxEmpty('search','没有匹配的回复','试试其他关键词，或重置筛选。');
  if(page.status==='unread')return taskBoxEmpty('inbox','没有待阅回复','新完成的回复会显示在这里。');
  return taskBoxEmpty('inbox',page.status==='read'?'暂无已阅回复':'还没有已完成的回复');
 }
 return '<ol>'+items.map(row=>{
  const label=row.read?'标为待阅':'标为已阅',id=esc(row.run_id);
  return `<li data-inbox-run="${id}" class="${row.read?'is-read':'is-unread'}">
   <button type="button" data-inbox-open="${id}" title="在对话中查看原文（↑ ↓ 切换回复）" aria-keyshortcuts="ArrowUp ArrowDown Home End">
    ${replyLibrarySummary({...row,marked_at:row.received_at},page.search)}
   </button>
   <div class="inbox-row-actions">
    <button type="button" class="text-button" data-inbox-toggle="${id}"
     aria-label="将${esc(row.title)}第 ${row.number} 轮回复${label}">${label}</button>
    <button type="button" class="text-button inbox-bookmark" data-inbox-mark="${id}"
     aria-label="标记「${esc(row.title)}」第 ${row.number} 轮回复" aria-pressed="${row.mark.marked}"
     title="${row.mark.marked?'取消标记':'标记回复'}">${icon('bookmark')}</button>
    <button type="button" class="text-button" data-inbox-preview="${id}"
     aria-label="读全文，${esc(row.title)}第 ${row.number} 轮回复">读全文</button>
   </div>
  </li>`;
 }).join('')+'</ol>';
}
// Remember the actual page boundary, even if a new reply moves every
// later row. Only retain identities, versions and whether the body matched.
function nextInboxPage({page,items,next}){
 const rows=items.map(item=>({...inboxRef(item),read:item.read,mark:item.mark,match:!!item.match}));
 return {...page,cursors:[...page.cursors,next],prior:{rows,prior:page.prior}};
}
function previousInboxPage(page){
 return {...page,cursors:page.cursors.slice(0,-1),prior:page.prior?.prior};
}
async function fetchInboxPage(r,page,signal){
 const {search,status,visibility,mark,cursors}=page,params=new URLSearchParams({search,status,visibility,mark,limit:8});
 if(cursors.length)params.set('cursor',cursors.at(-1));
 const packet=await api('/api/reply-inbox?'+params,undefined,15000,true,
  {workspace:r.workspace,signal,requireSession:true});
 validateInboxPage(packet,page);
 return packet;
}
async function readReplyInbox(r,page,restore=null){
 if(!replyInboxCurrent(r))return;
 r.read?.abort();
 const controller=r.read=new AbortController();
 const current=()=>replyInboxCurrent(r)&&r.read===controller;
 const {cursors}=page;
 const list=$('#reply-inbox-results'),focus=document.activeElement;
 Object.assign(r,{items:[],next:null,page,error:'',changed:false});
 list.replaceChildren();inboxControls(r);
 try{
  const saving=libraryMarkSaves.get(r.scope);
  if(saving){
   try{await saving;}
   catch{if(current())r.notice='未确认标记更改，请核对最新列表。';}
   if(!current())return;
  }
  const packet=await fetchInboxPage(r,page,controller.signal);
  if(!current())return;
  r.items=packet.items;r.next=packet.next_cursor;r.count=packet.unread_count;
  syncInboxCount(r.count);
  list.innerHTML=inboxRows(r);
 }catch(error){
  if(!current())return;
  r.error=error.status===400&&cursors.length?'分页位置已失效，请回到首页。':
   /身份已变化|环境已变化/.test(error.message)?error.message:'读取回复失败，请刷新重试。';
 }finally{
  if(current()){
   r.read=null;inboxControls(r);
   list.scrollTop=restore?.scrollTop||0;
   if(document.activeElement===focus||document.activeElement===document.body){
    const attr=restore?.mark?'data-inbox-mark':restore?.preview?'data-inbox-preview':'data-inbox-open';
    const match=restore?.run&&Array.from(list.querySelectorAll('['+attr+']')).find(el=>el.getAttribute(attr)===restore.run);
    const target=r.error?$('#reply-inbox-refresh'):restore?.undo&&inboxUndos.has(r.scope)?$('#reply-inbox-undo'):
     match||((restore?.run||document.activeElement===document.body||!focus.getClientRects().length)&&list);
    if(target){
     target.focus({preventScroll:true});
     if(target===match)match.scrollIntoView({block:'nearest',behavior:'instant'});
    }
   }
  }
 }
}
function inboxRef({task_id,run_id,number,revision,checkpoint_version}){
 return {task_id,run_id,number,revision,checkpoint_version};
}
function confirmedInboxWrite(packet,action){
 const {items,unread_count:count}=packet||{};
 if(!Array.isArray(items)||!inboxCountValid(count)||items.length!==action.items.length||
    items.some((row,i)=>{
     const wanted=action.items[i];
     return !validInboxReceipt(row)||row.task_id!==wanted.task_id||row.run_id!==wanted.run_id||
      row.number!==wanted.number||row.checkpoint_version!==wanted.checkpoint_version||row.revision<wanted.revision;
    })||count<items.filter(row=>!row.read).length)throw Error('回复状态与请求不符。');
 const confirmed=items.every((row,i)=>row.revision===action.items[i].revision+1&&row.read===action.read);
 if(!confirmed&&!action.check)throw Error('回复状态需要核对。');
 return confirmed;
}
function startInboxWrite(rows,read,undo=false){
 const scope=runTextScope();
 if(!rows.length||inboxWrites.has(scope)||rows.some(row=>row.read===read))return;
 const action={scope,workspace:state.workspaceId,items:rows.map(inboxRef),read,undo,pending:false,check:false};
 inboxWrites.set(scope,action);
 return sendInboxWrite(action);
}
async function sendInboxWrite(action){
 const {scope,workspace,items,read,undo,check}=action;
 if(scope!==runTextScope()||inboxWrites.get(scope)!==action||action.pending)return;
 action.pending=true;action.error='';
 const body=check?{items}:{items,read},path=check?'/api/reply-inbox/lookup':'/api/reply-inbox';
 const previous=replyInbox,list=$('#reply-inbox-results'),scrollTop=list?.scrollTop||0;
 const focus=document.activeElement;
 if(replyInboxCurrent(previous))inboxControls(previous);
 if(focus?.matches('[data-chat-read]'))focus.setAttribute('aria-busy','true');
 let packet,confirmed=false,notice='',error='';
 try{
  const result=await api(path,body,15000,true,{workspace,payload:JSON.stringify(body)});
  confirmed=confirmedInboxWrite(result,action);
  packet=result;
  if(confirmed){
   notice=undo?'已撤销上次更改。':`已将 ${items.length} 条回复标为${read?'已阅':'待阅'}。`;
   if(undo)inboxUndos.delete(scope);
   else inboxUndos.set(scope,{items:packet.items.map(inboxRef),notice,read:!read});
  }else{
   inboxUndos.delete(scope);
   notice='已核对，状态与预期不一致。请查看最新列表。';
  }
 }catch(err){
  if([400,403,404,409,422].includes(err.status)||/身份已变化|环境已变化/.test(err.message)){
   if(undo)inboxUndos.delete(scope);
   error=err.status===409?'回复状态已变化，请刷新后核对。':'无法更新阅览状态，请刷新后核对。';
  }else{
   action.check=true;
   action.error=check?'核对失败，请重新核对。':'未收到完整的保存结果，请先核对。';
  }
 }
 action.pending=false;
 if(packet||error)inboxWrites.delete(scope);
 if(scope!==runTextScope())return;
 if(packet)syncInboxCount(packet.unread_count);
 const r=replyInbox;
 if(replyInboxCurrent(r)){
  r.notice=notice;r.error=error;
  if(r.reader)r.reader.finish({packet,confirmed,error,notice,check,action});
  else if(packet)readReplyInbox(r,r.page,{scrollTop:r===previous?scrollTop:0,undo:confirmed&&!undo&&r===previous&&
   (document.activeElement===focus||document.activeElement===document.body)});
  else{
   inboxControls(r);
   if(r===previous&&(document.activeElement===focus||document.activeElement===document.body))
    $(error?'#reply-inbox-refresh':'#reply-inbox-check').focus({preventScroll:true});
  }
 }
 const task=state.detail?.conversation?.id;
 if(task&&state.view==='runs'){
  const updates=packet?.items.filter(row=>row.task_id===task);
  if(updates?.length)state.detail=mergeReplyReads(state.detail,{conversation:{id:task},reply_reads:{task_id:task,items:updates}});
  state.fingerprint='';render();
  if(!r)toast(action.error||error||notice);
  if(items.some(item=>item.task_id===task)){
   if(error)void refresh();
  }
 }
}

function filterReplyInbox(r){
 if(!replyInboxCurrent(r)||r.reader||r.removal||inboxAction(r)||state.composing)return;
 r.notice='';
 readReplyInbox(r,{search:$('#reply-inbox-search').value.trim(),status:$('#reply-inbox-status').value,
  visibility:$('#reply-inbox-visibility').value,mark:$('#reply-inbox-mark').value,cursors:[]});
}
function visitInboxReply(r,row,position={}){
 const hash='#/runs/'+encodeURIComponent(row.task_id)+'/turn/'+row.number+'/assistant';
 if(hash!==location.hash)rememberTaskLookup(r,openReplyInbox,{page:r.page,run:row.run_id,
  draft:$('#reply-inbox-search').value,scrollTop:$('#reply-inbox-results').scrollTop,...position});
 closeReplyInbox();
 openRunTurn(row.task_id,row.number,'assistant',row.match?r.page.search:'');
}
function changeChatRead(button){
 const turn=state.detail?.conversation?.turns.find(row=>row.run_id===button.dataset.chatRead);
 if(!button.isConnected||!turn)return;
 const action=inboxWrites.get(runTextScope());
 if(action)return action.check&&sendInboxWrite(action);
 const row=chatReplyState(turn);
 if(!row||row.revision!==Number(button.dataset.readRevision)||row.checkpoint_version!==Number(button.dataset.readVersion)||
    String(row.read)!==button.getAttribute('aria-pressed')){
  render();toast('回复状态已变化，请重新核对。');return;
 }
 startInboxWrite([row],!row.read);
}
const replyInboxDialog=$('#reply-inbox-dialog');
replyInboxDialog.addEventListener('cancel',event=>{
 const r=replyInbox;
 if(replyInboxCurrent(r)&&!r.reader&&r.removal){event.preventDefault();dismissInboxRemoval(r);}
});
replyInboxDialog.addEventListener('close',()=>{if(!replyInboxDialog.open)closeReplyInbox(true);});
replyInboxDialog.addEventListener('submit',event=>{event.preventDefault();filterReplyInbox(replyInbox);});
replyInboxDialog.addEventListener('change',event=>{if(event.target.matches('select'))filterReplyInbox(replyInbox);});
replyInboxDialog.addEventListener('keydown',event=>{
 if(event.isComposing||state.composing||event.keyCode===229)return;
 // After repeated Esc presses, native dialog cancellation can become
 // non-cancelable. Handle the inner steps before Chrome closes the modal.
 const r=replyInbox;
 if(event.key==='Escape'&&replyInboxCurrent(r)&&(r.reader||r.removal)){
  event.preventDefault();
  if(!event.repeat)r.reader?r.reader.escape():dismissInboxRemoval(r);
  return;
 }
 // Navigate the same control in adjacent messages without marking either read.
 const row=event.target.closest('[data-inbox-run]');
 if(row&&!r?.reader&&!r?.removal&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey){
  const list=row.parentElement;
  const next={ArrowUp:row.previousElementSibling,ArrowDown:row.nextElementSibling,
   Home:list.firstElementChild,End:list.lastElementChild}[event.key];
  if(next!==undefined){
   const column=Array.from(row.querySelectorAll('button')).indexOf(event.target);
   const control=next?.querySelectorAll('button')[column]||(!next&&event.key==='ArrowUp'?$('#reply-inbox-search'):null);
   event.preventDefault();
   if(control&&!control.disabled)control.focus();
   return;
  }
 }
 if(event.target.id!=='reply-inbox-search')return;
 if(event.key==='Escape'){event.preventDefault();closeReplyInbox(true);}
 if(event.key==='ArrowDown'&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey){
  const first=$('#reply-inbox-results [data-inbox-open]');
  if(first){event.preventDefault();first.focus();}
 }
});
document.addEventListener('click',event=>{
 const button=event.target.closest('button');
 if(!button||button.disabled||button.getAttribute('aria-disabled')==='true')return;
 if(button.id==='workbench-reply-inbox')return openReplyInbox(button);
 if(button.dataset.chatRead)return changeChatRead(button);
 const r=replyInbox;
 if(!replyInboxCurrent(r)||r.reader||!r.dialog.contains(button))return;
 const action=inboxAction(r);
 if(action)return button.id==='reply-inbox-check'&&!r.read&&reviewInboxAction(action);
 if(r.removal){
  if(button.id==='reply-inbox-keep')return dismissInboxRemoval(r);
  if(button.id==='reply-inbox-unmark'){
   const row=r.removal;
   dismissInboxRemoval(r);
   return startInboxMark(r,row);
  }
  return;
 }
 if(button.id==='reply-inbox-reset'){
  $('#reply-inbox-mark').value='all';
  $('#reply-inbox-search').value='';$('#reply-inbox-status').value='unread';$('#reply-inbox-visibility').value='all';
  $('#reply-inbox-search').focus();return filterReplyInbox(r);
 }
 if(r.read)return;
 const {page}=r,undo=inboxUndos.get(r.scope);
 switch(button.id){
  case 'reply-inbox-library':{
   const inbox={page,draft:$('#reply-inbox-search').value,scrollTop:$('#reply-inbox-results').scrollTop,library:true};
   closeReplyInbox();
   return openReplyLibrary(r.opener,{inbox});
  }
  case 'reply-inbox-refresh':r.notice='';return readReplyInbox(r,page,{scrollTop:$('#reply-inbox-results').scrollTop});
  case 'reply-inbox-first':return readReplyInbox(r,{...page,cursors:[],prior:null});
  case 'reply-inbox-prev':return readReplyInbox(r,previousInboxPage(page));
  case 'reply-inbox-next':if(r.next)return readReplyInbox(r,nextInboxPage(r));return;
  case 'reply-inbox-page':return startInboxWrite(r.items.filter(row=>!row.read),true);
  case 'reply-inbox-undo':if(undo)return startInboxWrite(undo.items,undo.read,true);return;
 }
 const id=button.dataset.inboxOpen||button.dataset.inboxToggle||button.dataset.inboxPreview||button.dataset.inboxMark;
 const row=id&&r.items.find(item=>item.run_id===id);
 if(row&&button.dataset.inboxOpen)return visitInboxReply(r,row);
 if(row&&button.dataset.inboxPreview)return openInboxReader(r,row);
 if(row&&button.dataset.inboxMark){
  if(!row.mark.marked)return startInboxMark(r,row);
  r.removal=row;inboxControls(r);showInboxMarkPrompt('reply-inbox',row);return;
 }
 if(row&&button.dataset.inboxToggle)startInboxWrite([row],!row.read);
});
window.addEventListener('hashchange',()=>{if(replyInbox&&!replyInboxCurrent(replyInbox))closeReplyInbox();});
window.addEventListener('pagehide',()=>closeReplyInbox());
