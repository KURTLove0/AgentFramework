'use strict';

// The queue only controls follow-ups that have not started. A switch and
// its lookup never submit the contents of the composer or an edit draft.
const taskQueue=(()=>{
 const dialog=$('#task-queue-dialog');
 const field=name=>dialog.querySelector('#task-queue-'+name);
 const key=c=>'task-queue-switch:v1:'+taskChatStreamKey(c);
 const pending=new Map();
 const version=n=>Number.isSafeInteger(n)&&n>0;
 const isStep=body=>body?.number!==undefined;
 const validTurn=row=>version(row?.number)&&row.number>1&&typeof row.run_id==='string'&&
  /^turn-[0-9a-f]{32}$/.test(row.run_id)&&Number.isSafeInteger(row.edit_revision)&&row.edit_revision>=0;
 const sameTurn=(a,b)=>!!a&&!!b&&a.number===b.number&&a.run_id===b.run_id&&a.edit_revision===b.edit_revision;
 let active=null;
 function remember(r,body){
  r.attempt=body;
  if(body)pending.set(r.key,body);
  else pending.delete(r.key);
  try{
   if(body)sessionStorage.setItem(r.key,JSON.stringify(body));
   else sessionStorage.removeItem(r.key);
  }catch{/* Same-document recovery remains available without session storage. */}
 }
 function recover(id){
  if(pending.has(id))return pending.get(id);
  try{
   const body=JSON.parse(sessionStorage.getItem(id));
   if(body&&version(body.revision)&&
      typeof body.request_id==='string'&&/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(body.request_id)){
    const {request_id,revision,paused,number,run_id,edit_revision}=body;
    if(validTurn(body)&&Object.keys(body).length===5)return {request_id,revision,number,run_id,edit_revision};
    if(typeof paused==='boolean'&&Object.keys(body).length===3)return {request_id,revision,paused};
   }
  }catch{}
  return null;
 }
 function button(c){
  const label=recover(key(c))?'核对队列':c.queue_paused?'队列已暂停':'消息队列';
  return `<button type="button" class="text-button" id="task-queue-open" data-task-queue="${esc(c.id)}" aria-controls="task-queue-dialog" aria-haspopup="dialog" data-paused="${!!c.queue_paused}">${icon(c.queue_paused?'clock':'list')}${label}${c.queued_count?' · '+c.queued_count:''}</button>`;
 }
 function current(r){
  return active===r&&dialog.open&&r.hash===location.hash&&r.route===state.routeVersion&&r.scope===taskChatStreamKey();
 }
 function close(focus=true){
  const r=active;if(!r)return;
  const restore=focus&&current(r);
  active=null;r.request?.abort();
  dialog.close();dialog.replaceChildren();
  if(restore){
   const opener=$('#task-queue-open');
   if(opener&&opener.dataset.taskQueue===r.id){
    opener.outerHTML=button(state.detail.conversation);
    $('#task-queue-open').focus({preventScroll:true});
   }
  }
 }
 function checkScope(){
  const r=active;if(!r)return;
  if(!current(r)){close(false);return;}
  if(r.request||!r.data||r.stale)return;
  if(state.detail.conversation.revision>r.data.revision){
   if(r.attempt){
    r.canRetry=false;controls(r);status('','对话有更新，请先核对上次操作。');
   }else stale(r);
  }else updateStep(r);
 }
 function stale(r){
  r.stale=true;
  controls(r);
  status('','对话有更新。请刷新队列，再核对要处理的消息。');
 }
 function status(message='',error=''){
  field('status').textContent=message;field('error').textContent=error;
  field('feedback').hidden=!message&&!error;
 }
 function heldEdit(data){
  if(!data?.paused||!data.queued.length)return false;
  const draft=queueEditDraft();
  return !!draft&&!draft.cleanupOnly&&(draft.invalid||data.queued.some(row=>row.number===draft.turn));
 }
 function stepBlock(r){
  const c=state.detail.conversation;
  if(c.interruption||c.cancellation?.pending||!c.can_reply||c.status==='NEEDS_REVIEW'||c.cleanup_review?.length)
   return '请先在对话中处理上一轮的待办。';
  if(c.active)return '上一轮仍在处理，结束后可单独处理队首消息。';
  if(r.row!==r.data.queued[0])return '请先回到队首核对第 '+r.data.queued[0].number+' 轮。';
  return '';
 }
 function updateStep(r){
  const retry=r.canRetry&&isStep(r.attempt),head=r.data?.queued[0],paused=r.data?.paused;
  const next=field('next'),first=field('first');
  next.hidden=!head||!paused||!state.meta.task_queue_step||!!r.attempt&&!retry;
  first.hidden=next.hidden||r.row===head;
  first.disabled=!!r.request||r.stale;
  if(next.hidden)return;
  const reason=stepBlock(r);
  next.textContent=retry?'按原编号重试第 '+head.number+' 轮':'仅处理下一条';
  next.disabled=!!(r.request||r.stale||r.edit||reason);
  if(!r.stale){
   const note=reason||'可单独处理第 '+head.number+' 轮，处理后队列保持暂停。';
   if(field('note').textContent!==note)field('note').textContent=note;
  }
 }
 function controls(r){
  const busy=!!r.request,verify=!!r.attempt,canWrite=!!r.data&&!r.stale&&!r.edit;
  if(verify&&!r.canRetry||r.stale){
   dialog.dataset.paused='unknown';
   field('mode').textContent=verify?'状态待核对':'状态待刷新';
   field('note').textContent=r.data?'这里显示上次读取的内容，实际队列可能已变化。':'核对后再显示当前队列。';
  }
  field('refresh').hidden=verify;
  field('refresh').setAttribute('aria-busy',String(busy));
  field('back').disabled=field('close').disabled=busy&&verify;
  field('toggle').hidden=!r.data||verify&&(!r.canRetry||isStep(r.attempt));
  field('toggle').disabled=busy||!canWrite;
  field('toggle').textContent=r.canRetry?'按原编号重试':r.data?.paused?
   (r.data.queued.length?'恢复并处理 '+r.data.queued.length+' 条':'恢复自动处理'):'暂停后续消息';
  field('check').hidden=!verify;
  field('check').disabled=busy;
  field('locate').hidden=!r.row||verify;
  field('locate').disabled=busy||r.stale;
  field('edit').hidden=!r.row||verify;
  field('edit').disabled=busy||r.stale||!!(r.draft&&!r.draft.invalid&&r.draft.turn!==r.row.number);
  updateStep(r);
 }
 function select(r,row,focus=false){
  r.row=row;
  const list=field('list');
  for(const b of list.children){
   const chosen=Number(b.dataset.queueNumber)===row?.number;
   b.setAttribute('aria-pressed',String(chosen));b.tabIndex=chosen?0:-1;
   if(chosen&&focus)b.focus();
  }
  field('heading').textContent=row?'第 '+row.number+' 轮'+(row.edit_revision?' · 已修改 '+row.edit_revision+' 次':''):'';
  const text=field('text');
  if(text.textContent!==row?.content||r.preview!==row?.run_id){
   text.textContent=row?.content||'';text.scrollTop=0;r.preview=row?.run_id;
  }
  controls(r);
 }
 function show(r,data,message=''){
  const rows=data.queued,n=rows.length;
  r.data=data;r.stale=false;r.draft=queueEditDraft();r.edit=heldEdit(data);
  dialog.dataset.paused=String(data.paused);
  field('mode').textContent=data.paused?'已暂停':'自动处理';
  field('count').textContent=n?n+' 条等待处理':'没有排队消息';
  field('note').textContent=data.paused?(n?'恢复后将按下方顺序处理消息。已开始的轮次不受影响。':'加入消息后，可逐条处理或恢复自动处理。'):
   '暂停只影响尚未开始的消息。正在执行的轮次会继续。';
  field('empty').hidden=!!n;field('columns').hidden=!n;
  field('empty').textContent=data.paused?'可以回到对话，先把几条追问加入队列。':'想先核对几条追问？可以在发送前暂停后续消息。';
  const list=field('list'),top=list.scrollTop;
  const restoreFocus=list.contains(document.activeElement);
  list.replaceChildren();
  for(const [i,item] of rows.entries()){
   const b=document.createElement('button');b.type='button';b.dataset.queueNumber=item.number;
   const meta=document.createElement('span'),body=document.createElement('strong');
   meta.textContent=(i+1)+' / '+n+' · 第 '+item.number+' 轮'+(item.edit_revision?' · 已修改':'');
   const excerpt=Array.from(item.content.slice(0,322));
   body.textContent=excerpt.length>160?excerpt.slice(0,160).join('')+'…':item.content;
   b.append(meta,body);list.append(b);
  }
  select(r,rows.find(row=>row.run_id===r.row?.run_id)||rows[0],restoreFocus);
  list.scrollTop=top;
  list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',behavior:'instant'});
  const warning=r.edit?'本页有未处理的排队修改，请先保存或放弃修改。':'';
  status(message,warning);
  if(!r.attempt&&state.detail.conversation.revision>data.revision)stale(r);
 }
 function valid(data,r){
  if(!data||data.task_id!==r.id||!version(data.revision)||typeof data.paused!=='boolean'||
   !(data.updated_at===null||Number.isFinite(data.updated_at))||!Array.isArray(data.queued))return false;
  const seen=new Set();let prior=1;
  for(const row of data.queued){
   if(!validTurn(row)||row.number<=prior||seen.has(row.run_id)||
     typeof row.content!=='string'||!row.content.trim()||row.content.length>32000)return false;
   prior=row.number;seen.add(row.run_id);
  }
  const receipt=data.receipt,body=r.attempt;
  if(receipt===null)return true;
  if(!body||!receipt||receipt.request_id!==body.request_id||receipt.revision!==body.revision+1||
     data.revision<receipt.revision)return false;
  if(isStep(body))return sameTurn(receipt,body)&&!('paused' in receipt)&&
   (data.revision!==receipt.revision||data.paused)&&!seen.has(body.run_id)&&
   data.queued.every(row=>row.number>body.number);
  return !isStep(receipt)&&receipt.paused===body.paused&&(data.revision!==receipt.revision||data.paused===receipt.paused);
 }
 function read(r,path,post){
  return api(path,post,15000,true,{workspace:r.workspace,requireSession:true,
   payload:post?JSON.stringify(post):undefined,signal:r.request.signal});
 }
 async function sync(r,data){
  // Use a full task snapshot, so a turn that started during resume cannot
  // be presented as editable by patching a stale local list.
  const detail=await read(r,r.path);
  if(!current(r))return false;
  const c=detail?.conversation;
  if(!taskChatValidSnapshot(c,r.id)||detail.run?.run_id!==r.id||c.revision<data.revision||
    c.revision===data.revision&&c.queue_paused!==data.paused)throw Error();
  if(isStep(data.receipt)){
   const turn=c.turns.find(t=>sameTurn(t,data.receipt));
   if(!turn||turn.cancelled_queue||turn.status==='QUEUED'||!Number.isSafeInteger(turn.checkpoint_version))throw Error();
  }
  state.runMutationRevision=(state.runMutationRevision||0)+1;
  return applyTaskConversationReceipt(detail,r.chat);
 }
 async function transfer(r,action){
  if(!current(r)||r.request)return;
  const step=action==='next',write=action==='write'||step,verify=action==='check';
  if(r.attempt&&!verify&&!write)return;
  if(write){
   if(!r.data||r.stale||r.attempt&&(!r.canRetry||isStep(r.attempt)!==step))return;
   if(step&&(!r.data.paused||!r.row||stepBlock(r)||r.attempt&&!sameTurn(r.attempt,r.row)))return;
   if(heldEdit(r.data)){show(r,r.data);return;}
   if(!r.attempt){
    const body={request_id:crypto.randomUUID(),revision:r.data.revision};
    if(step){
     const {number,run_id,edit_revision}=r.row;
     remember(r,{...body,number,run_id,edit_revision});
    }else remember(r,{...body,paused:!r.data.paused});
   }
  }
  if(verify&&!r.attempt)return;
  r.request=new AbortController();r.canRetry=false;controls(r);
  const single=isStep(r.attempt);
  status(step?'正在提交第 '+r.attempt.number+' 轮…':write?'正在更新消息队列…':verify?'正在核对上次操作…':'正在读取排队消息…');
  let data;
  try{
   data=await read(r,r.path+'/queue'+(single?'/next':'')+(verify?'/'+r.attempt.request_id:''),write?r.attempt:undefined);
   if(!current(r))return;
   if(!valid(data,r)||write&&!data.receipt||r.data&&data.revision<r.data.revision)throw Error();
  }catch(error){
   if(!current(r))return;
   r.request=null;
   if([401,403,404,410].includes(error.status)){
    close();toast('当前任务不可访问，请刷新后核对。');return;
   }
   if(write&&[400,409,429].includes(error.status)){
    remember(r,null);r.stale=true;controls(r);field('refresh').focus();
    if(step){
     status('',(error.message||'未能处理队首消息')+' 请刷新队列后再核对。');
     void refresh();return;
    }
    return transfer(r,'conflict');
   }
   controls(r);
   status('',r.attempt?'未能确认操作结果。请先核对，核对不会重新提交。':'暂时无法读取队列，请刷新后重试。');
   if(r.attempt)field('check').focus();
   else{r.stale=true;controls(r);field('refresh').focus();}
   return;
  }
  if(data.receipt){
   let synced=false;
   try{synced=await sync(r,data);}catch{}
   if(!current(r))return;
   r.request=null;
   if(single&&!synced){
    controls(r);status('','已收到回执，对话暂未同步。请核对结果，不会重复执行。');field('check').focus();return;
   }
   remember(r,null);
   if(!synced){
    show(r,data);stale(r);status('','操作已确认，但对话暂未同步。请刷新后核对当前状态。');field('refresh').focus();void refresh();return;
   }
   if(single){
    const mode=state.detail.conversation.queue_paused?'队列仍暂停。':'队列已恢复自动处理。';
    close();toast('第 '+data.receipt.number+' 轮已受理，'+mode);return;
   }
   const changed=state.detail.conversation.queue_paused!==data.receipt.paused;
   close();toast(changed?'上次操作已生效，此后队列又有变化，请以当前状态为准。':
    data.paused?'已暂停后续消息，正在处理的轮次不受影响。':'已恢复自动处理，排队消息将依次执行。');return;
  }
  r.request=null;
  let message=action==='conflict'?'对话已变化，请核对最新队列后再操作。':'';
  if(verify){
   const sameTarget=single?data.paused&&sameTurn(data.queued[0],r.attempt):data.paused!==r.attempt.paused;
   if(data.revision===r.attempt.revision&&sameTarget&&state.detail.conversation.revision<=data.revision){
    r.canRetry=true;message='暂未找到回执。可以继续核对，或按原编号重试。';
   }else if(data.revision>r.attempt.revision){
    remember(r,null);message='暂未找到原回执。对话版本已变化，请核对当前队列。';
   }else{
    controls(r);status('','返回的队列版本与原请求不符，请重新核对。');field('check').focus();return;
   }
  }
  show(r,data,message);
  if(r.attempt)field('check').focus();
  else if(action==='conflict'||verify)field('refresh').focus();
 }
 function open(trigger){
  const c=state.detail?.conversation;
  if(active||!c?.queue_available||c.id!==trigger.dataset.taskQueue||$('dialog[open]'))return;
  const r=active={scope:taskChatStreamKey(),chat:taskChatScope(),route:state.routeVersion,workspace:state.workspaceId,
   id:c.id,key:key(c),hash:location.hash,path:'/api/tasks/'+encodeURIComponent(c.id),attempt:recover(key(c))};
  dialog.innerHTML=`<section class="structured-dialog-form">
   <div class="dialog-head">
    <h2 class="task-box-title" id="task-queue-title" tabindex="-1">${icon('list')}消息队列</h2>
    <button type="button" class="text-button" id="task-queue-refresh">${icon('refresh')}刷新</button>
    <button type="button" class="icon-button" id="task-queue-close" aria-label="关闭消息队列">${icon('close')}</button>
   </div>
   <div id="task-queue-summary"><span id="task-queue-mode"></span><strong id="task-queue-count"></strong></div>
   <p id="task-queue-note" aria-live="polite"></p>
   <div id="task-queue-columns" hidden>
    <div id="task-queue-list" data-preview-text="task-queue-text" role="group" aria-label="等待处理的消息"></div>
    <section id="task-queue-preview">
     <h3 id="task-queue-heading"></h3>
     <pre id="task-queue-text" tabindex="0" aria-label="排队消息全文"></pre>
     <div class="toolbar"><button type="button" id="task-queue-locate" class="text-button">定位消息</button>
      <button type="button" id="task-queue-edit" class="text-button">编辑消息</button>
      <button type="button" id="task-queue-first" class="text-button">回到队首</button></div>
    </section>
   </div>
   <div id="task-queue-empty"></div>
   <div id="task-queue-feedback"><span role="status" id="task-queue-status"></span><span id="task-queue-error" role="alert"></span></div>
   <div class="dialog-foot">
    <button type="button" class="button secondary" id="task-queue-back">回到对话</button>
    <div class="toolbar">
     <button type="button" class="button secondary" id="task-queue-check">核对结果</button>
     <button type="button" class="button secondary" id="task-queue-next" aria-describedby="task-queue-note">仅处理下一条</button>
     <button type="button" class="button primary" id="task-queue-toggle">暂停后续消息</button>
    </div>
   </div></section>`;
  delete dialog.dataset.paused;
  dialog.showModal();field('title').focus();
  void transfer(r,r.attempt?'check':'load');
 }
 async function jump(r,edit){
  if(!r.row||r.request||r.attempt||r.stale)return;
  const row=r.row;
  r.request=new AbortController();controls(r);status('正在核对当前消息…');
  try{
   if(!await sync(r,r.data))throw Error();
   if(!current(r))return;
   const c=state.detail.conversation,t=c.turns.find(t=>t.number===row.number&&t.run_id===row.run_id);
   if(!queueEditable(t)||t.edit_revision!==row.edit_revision||t.content!==row.content){
    r.request=null;stale(r);field('refresh').focus();return;
   }
   close(false);
   if(edit)openQueueEdit(row.number,$('#task-queue-open'));
   else focusTaskChatTurn(row.number);
  }catch{
   if(!current(r))return;
   r.request=null;controls(r);status('','暂时无法核对这条消息，请刷新队列后重试。');
  }
 }
 function leave(){
  if(active?.attempt&&active.request)return;
  close();
 }
 document.addEventListener('click',event=>{
  const trigger=event.target.closest('#task-queue-open');
  if(trigger)open(trigger);
 });
 dialog.addEventListener('click',event=>{
  const b=event.target.closest('button'),r=active;
  if(!b||!r||!current(r))return;
  if(b.dataset.queueNumber){select(r,r.data.queued.find(row=>row.number===Number(b.dataset.queueNumber)),true);return;}
  switch(b.id){
   case 'task-queue-back':case 'task-queue-close':leave();break;
   case 'task-queue-refresh':void transfer(r,'load');break;
   case 'task-queue-toggle':void transfer(r,'write');break;
   case 'task-queue-first':select(r,r.data.queued[0],true);break;
   case 'task-queue-next':void transfer(r,'next');break;
   case 'task-queue-check':void transfer(r,'check');break;
   case 'task-queue-edit':void jump(r,true);break;
   case 'task-queue-locate':void jump(r,false);break;
  }
 });
 dialog.addEventListener('keydown',event=>{
  const r=active;
  if(!r?.row||!event.target.dataset.queueNumber||event.isComposing)return;
  if(!['Home','End','ArrowUp','ArrowDown'].includes(event.key))return;
  const rows=r.data.queued,i=rows.indexOf(r.row);
  event.preventDefault();
  const next=event.key==='Home'?0:event.key==='End'?rows.length-1:event.key==='ArrowDown'?i+1:i-1;
  select(r,rows[next]||r.row,true);
 });
 dialog.addEventListener('cancel',event=>{event.preventDefault();leave();});
 dialog.addEventListener('close',()=>{if(!dialog.open)close(false);});
 window.addEventListener('pagehide',()=>close(false));
 window.addEventListener('hashchange',checkScope);
 return {button,checkScope};
})();
