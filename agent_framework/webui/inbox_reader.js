'use strict';

function validateInboxPreview(packet,row){
 const item=packet?.item;
 if(!validInboxReceipt(item)||!validInboxMark(packet.mark,row,row.mark)||item.task_id!==row.task_id||item.run_id!==row.run_id||
    item.number!==row.number||item.checkpoint_version!==row.checkpoint_version||
    item.revision<row.revision||item.revision===row.revision&&item.read!==row.read||
    typeof packet.title!=='string'||!packet.title.trim()||typeof packet.archived!=='boolean'||
    packet.received_at!==null&&!Number.isFinite(packet.received_at)||
    typeof packet.text!=='string'||!packet.text.trim()||typeof packet.has_sources!=='boolean'||
    !Array.isArray(packet.limitations)||packet.limitations.some(note=>typeof note!=='string'||!note.trim()))
  throw Error('回复内容不完整。');
}

function openInboxReader(r,start){
 if(!replyInboxCurrent(r)||r.reader||r.read||r.removal||inboxAction(r))return;
 const origin=r.dialog.firstElementChild,list=$('#reply-inbox-results'),scrollTop=list.scrollTop;
 const root=document.createElement('section');
 root.id='inbox-reader';root.className='structured-dialog-form';
 root.innerHTML=`
  <div class="dialog-head">
   <button type="button" id="inbox-reader-back" class="text-button">返回收件箱</button>
   <span id="inbox-reader-position"></span>
   <div class="inbox-reader-links">
    <button type="button" id="inbox-reader-mark" class="text-button inbox-bookmark" aria-label="标记回复">
     ${icon('bookmark')}<span></span>
    </button>
    <button type="button" id="inbox-reader-open" class="text-button">打开对话</button>
   </div>
  </div>
  <div class="dialog-body" id="inbox-reader-content" tabindex="0" role="region" aria-labelledby="inbox-reader-title">
   <header>
    <h2 id="inbox-reader-title"></h2>
    <div class="inbox-reader-meta">
     <span id="inbox-reader-detail"></span>
     <button type="button" id="inbox-reader-format" class="text-button"></button>
    </div>
   </header>
   <article id="inbox-reader-body"></article>
   <aside id="inbox-reader-notes" hidden></aside>
  </div>
  ${inboxMarkPrompt('inbox-reader')}
  <div id="inbox-reader-feedback" class="inbox-context">
   <span id="inbox-reader-notice" role="status"></span>
   <span id="inbox-reader-error" role="alert"></span>
   <button type="button" class="text-button" id="inbox-reader-retry">重新读取</button>
   <button type="button" class="text-button" id="inbox-reader-check">核对结果</button>
  </div>
  <div class="dialog-foot">
   <div class="toolbar">
    <button type="button" class="button secondary" id="inbox-reader-prev" aria-keyshortcuts="ArrowLeft" title="上一条（←）">上一条</button>
    <button type="button" class="button secondary" id="inbox-reader-next" aria-keyshortcuts="ArrowRight" title="下一条（→）">下一条</button>
   </div>
   <div class="toolbar">
    <button type="button" class="text-button" id="inbox-reader-toggle"></button>
    <button type="button" class="button primary" id="inbox-reader-advance">已阅并继续</button>
   </div>
  </div>`;
 origin.hidden=true;r.dialog.append(root);r.dialog.setAttribute('aria-labelledby','inbox-reader-title');
 const el=name=>root.querySelector('#inbox-reader-'+name),content=el('content'),body=el('body');
 // Keep the order of previously visited pages, even when a read receipt
 // removes rows from an unread filter. Only the current reply has a body.
 let group={page:r.page,items:r.items.slice(),next:r.next},index=r.items.indexOf(start);
 const pages=new Map([[group.page.cursors.length,group]]);
 let request=null,packet=null,dirty=false,advance=false,original=null,error='',notice='',retry=null;
 let removing=false;
 const reader=r.reader={dispose,finish,finishMark,escape};
 const current=()=>replyInboxCurrent(r)&&r.reader===reader;
 const row=()=>group.items[index],hasNext=()=>index<group.items.length-1||!!group.next||pages.has(group.page.cursors.length+1);
 const position=()=>({page:group.page,preview:true,run:row().run_id,scrollTop:group.page===r.page?scrollTop:0});
 function dispose(){
  request?.abort();r.dialog.removeEventListener('cancel',cancel);
  r.dialog.setAttribute('aria-labelledby','reply-inbox-title');
  root.remove();origin.hidden=false;r.reader=null;
 }
 function back(){
  if(!current())return;
  const target=position();
  dispose();inboxControls(r);
  list.scrollTop=target.scrollTop;
  if(group.page!==r.page||dirty&&!inboxAction(r)){
   const check=$('#reply-inbox-check');
   (check.hidden?list:check).focus({preventScroll:true});
   readReplyInbox(r,target.page,check.hidden?target:null);return;
  }
  const match=Array.from(list.querySelectorAll('[data-inbox-preview]')).find(b=>b.dataset.inboxPreview===target.run);
  const focus=inboxAction(r)?($('#reply-inbox-check').hidden?list:$('#reply-inbox-check')):match||list;
  focus.focus({preventScroll:true});
  if(focus===match)focus.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 function keep(){
  removing=false;showInboxMarkPrompt('inbox-reader',null);controls();
  el('mark').focus({preventScroll:true});
 }
 function escape(){if(removing)keep();else back();}
 function cancel(event){event.preventDefault();escape();}
 function controls(){
  const action=inboxAction(r),busy=!!(request||action||removing),item=row();
  el('position').textContent=`第 ${group.page.cursors.length+1} 页 · ${index+1} / ${group.items.length}`;
  content.setAttribute('aria-busy',String(!!request));
  el('title').textContent=packet?.title||item.title||'回复全文';
  const readAction=inboxWrites.get(r.scope);
  const status=readAction?.check?'阅览状态待核对':readAction?.pending?'保存中':item.read?'已阅':'待阅';
  el('detail').textContent=['第 '+item.number+' 轮',packet&&status,
   packet?.archived&&'已归档',packet?.received_at&&time(packet.received_at,true),
   packet?.has_sources&&'涉及参考资料'].filter(Boolean).join(' · ');
  el('open').disabled=busy||!packet;
  const bookmark=el('mark'),marked=item.mark.marked;
  bookmark.hidden=!packet;bookmark.disabled=busy;
  bookmark.setAttribute('aria-pressed',String(marked));
  bookmark.title=marked?'取消标记':'标记回复，稍后整理导出';
  bookmark.querySelector('span').textContent=marked?'已标记':'标记回复';
  el('format').hidden=!packet;
  el('prev').disabled=busy||!index&&!group.page.cursors.length;
  el('next').disabled=busy||!hasNext();
  el('toggle').hidden=!packet;el('toggle').disabled=busy;
  el('toggle').textContent=item.read?'标为待阅':'标为已阅';
  el('toggle').setAttribute('aria-pressed',String(item.read));
  el('advance').hidden=!packet||item.read||!hasNext();el('advance').disabled=busy;
  el('retry').hidden=busy||!retry;el('check').hidden=!action||action.pending;
  const message=action?.pending?(action.check?'正在核对…':'正在保存…'):notice;
  el('notice').textContent=message;
  el('error').textContent=action?.error||error;
  el('feedback').hidden=removing||!(message||error||retry||action);
 }
 function clearReply(){
  packet=null;body.replaceChildren();el('notes').replaceChildren();el('notes').hidden=true;content.scrollTop=0;
 }
 function showReply(){
  const raw=original??!!row().match;
  body.classList.toggle('is-original',raw);
  if(!raw){
   try{body.innerHTML=replyReading.renderText(packet.text);}
   catch{body.classList.add('is-original');}
  }
  const literal=body.classList.contains('is-original');
  if(literal)showDraftText(body,packet.text,group.page.search);
  el('format').textContent=literal?'看排版':'看原文';
  const notes=el('notes');
  notes.replaceChildren();notes.hidden=!packet.limitations.length;
  if(!notes.hidden){
   const title=document.createElement('strong');title.textContent='限制与说明';notes.append(title);
   for(const note of packet.limitations){
    const p=document.createElement('p');p.textContent=note;notes.append(p);
   }
  }
  content.scrollTop=0;
  const hit=body.querySelector('mark');
  if(hit)content.scrollTop=hit.getBoundingClientRect().top-content.getBoundingClientRect().top-content.clientHeight*.3;
 }
 function update(item){
  dirty||=item.revision!==row().revision||!!item.mark&&item.mark.revision!==row().mark.revision;
  group.items[index]={...row(),...item};
 }
 async function load(direction=0){
  if(!current()||request||removing||inboxAction(r))return;
  const controller=request=new AbortController(),live=()=>current()&&request===controller;
  retry=null;error='';notice='正在读取全文…';clearReply();controls();
  content.focus({preventScroll:true});
  let paging=false;
  try{
   const pick=index+direction;
   if(pick<0||pick>=group.items.length){
    paging=true;
    const {page}=group,cursors=page.cursors;
    let dest=pages.get(cursors.length+direction);
    if(!dest){
     const target=direction>0?nextInboxPage(group):previousInboxPage(page);
     if(direction<0&&page.prior){
      dest={page:target,items:page.prior.rows.slice(),next:cursors.at(-1)};
     }else{
      const data=await fetchInboxPage(r,target,controller.signal);
      if(!live())return;
      if(!data.items.length)throw Error('分页位置已变化。');
      dest={page:target,items:data.items,next:data.next_cursor};
     }
     pages.set(target.cursors.length,dest);
    }
    group=dest;index=direction>0?0:group.items.length-1;paging=false;
   }else index=pick;
   controls();
   const ref=inboxRef(row());
   const result=await api('/api/reply-inbox/preview',ref,15000,true,
    {workspace:r.workspace,signal:controller.signal,payload:JSON.stringify(ref),requireSession:true});
   if(!live())return;
   validateInboxPreview(result,row());
   notice=result.item.revision!==row().revision?'阅览状态有变化，已显示最新状态。':
    result.mark.revision!==row().mark.revision?'标记有变化，已显示最新状态。':'';
   if(notice)r.notice=notice;
   packet=result;update({...packet.item,mark:packet.mark});controls();showReply();
  }catch(err){
   if(!live())return;
   clearReply();notice='';retry=()=>load(paging?direction:0);
   error=paging?'无法继续翻页，请重试或返回收件箱刷新。':err.status===409?'回复或来源已变化，请返回收件箱刷新。':'读取全文失败，请重试。';
  }finally{
   if(live()){
    request=null;controls();
    if(document.activeElement===content&&retry)el('retry').focus({preventScroll:true});
   }
  }
 }
 function finish(result){
  const {packet:receipt,confirmed,action,check}=result;
  const forward=advance&&confirmed&&!check;
  advance=false;notice=result.notice;error=result.error;
  if(receipt)update(receipt.items[0]);
  if(error){clearReply();retry=()=>load();}
  controls();
  if(forward)return load(1);
  const target=action.error?'check':error?'retry':'toggle';
  if([content,document.body].includes(document.activeElement))el(target).focus({preventScroll:true});
 }
 function finishMark(result){
  const {action,mark}=result;
  if(action.ref.run_id!==row().run_id)return;
  notice=result.notice;error=result.error;
  if(mark){update({...row(),mark});r.notice=notice;}
  if(error){clearReply();retry=()=>load();}
  controls();
  const target=action.error?'check':error?'retry':'mark';
  if([content,document.body].includes(document.activeElement))el(target).focus({preventScroll:true});
 }
 root.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!current()||!button||button.disabled)return;
  const id=button.id.slice('inbox-reader-'.length);
  if(id==='back')return back();
  if(id==='check'){
   const action=inboxAction(r);
   if(action?.check&&!action.pending){content.focus({preventScroll:true});reviewInboxAction(action);controls();}
   return;
  }
  if(id==='format'&&packet){original=!body.classList.contains('is-original');showReply();return;}
  if(request||inboxAction(r))return;
  if(id==='keep'&&removing)return keep();
  if(removing&&id!=='unmark')return;
  if(id==='retry')return retry?.();
  if(id==='prev'||id==='next')return load(id==='prev'?-1:1);
  if(!packet)return;
  if(id==='open')return visitInboxReply(r,row(),position());
  if(id==='mark'||id==='unmark'&&removing){
   if(row().mark.marked&&!removing){
    removing=true;controls();showInboxMarkPrompt('inbox-reader',{...row(),title:packet.title});return;
   }
   removing=false;showInboxMarkPrompt('inbox-reader',null);
   dirty=true;notice='';error='';content.focus({preventScroll:true});
   startInboxMark(r,row());controls();return;
  }
  if(id==='toggle'||id==='advance'){
   advance=id==='advance';dirty=true;notice='';error='';
   content.focus({preventScroll:true});
   startInboxWrite([row()],!row().read);controls();
  }
 });
 root.addEventListener('keydown',event=>{
  if(event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!getSelection().isCollapsed)return;
  if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
   event.preventDefault();el(event.key==='ArrowLeft'?'prev':'next').click();
  }
 });
 r.dialog.addEventListener('cancel',cancel);
 load();
}
