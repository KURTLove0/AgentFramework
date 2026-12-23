'use strict';
const taskChatUI={drafts:new Map(),pending:new Map(),scroll:new Map(),closedProgress:new Set(),openedProgress:new Set(),properties:new Set(),sending:false,composing:false,compositionEnded:0,inspected:null,replyReadings:new Map(),replyFocusScope:null};
let taskChatStream=null;
let taskChatReading=null;
let taskChatStreamRetry=null,taskChatStreamRetryTimer=null,taskChatPageHidden=false;
function taskChatRetryClock(){return typeof performance==='undefined'?Date.now():performance.now();}
function taskChatStreamKey(c=state.detail?.conversation){return c?JSON.stringify([state.meta?.tenant,state.meta?.principal,state.workspaceId,c.id]):null;}
function isTaskChatStreaming(){return !!taskChatStream&&taskChatStream.source.readyState===EventSource.OPEN&&taskChatStream.lastAt>0&&Date.now()-taskChatStream.lastAt<2500&&taskChatStream.key===taskChatStreamKey();}
function closeTaskChatStream({preserveRetry=false}={}){
 if(taskChatStream){taskChatStream.source.close();taskChatStream=null;}
 if(taskChatStreamRetryTimer!==null){clearTimeout(taskChatStreamRetryTimer);taskChatStreamRetryTimer=null;}
 if(!preserveRetry)taskChatStreamRetry=null;
}
function queueTaskChatStreamRetry(){
 if(!taskChatStreamRetry||taskChatStreamRetryTimer!==null||document.hidden||taskChatPageHidden)return;
 const retry=taskChatStreamRetry;
 taskChatStreamRetryTimer=setTimeout(()=>{taskChatStreamRetryTimer=null;if(taskChatStreamRetry===retry)syncTaskConversationStream();},Math.max(0,retry.after-taskChatRetryClock()));
}
function deferTaskChatStream(source,key){
 if(taskChatStream?.source!==source||key!==taskChatStreamKey())return;
 const failures=Math.min(6,(taskChatStreamRetry?.key===key?taskChatStreamRetry.failures:0)+1);
 closeTaskChatStream({preserveRetry:true});
 const delay=Math.min(30000,1000*2**(failures-1));
 taskChatStreamRetry={key,failures,after:taskChatRetryClock()+delay+Math.floor(Math.random()*Math.min(500,delay/4))};
 queueTaskChatStreamRetry();
}
function taskChatSignature(c){return c.turns.map(t=>[t.number,t.status,Math.max(0,...t.progress.map(p=>p.id)),t.preview?.seq,t.reply?digestChatText(t.reply.content||t.reply.answer||''):null]).join('|');}
function taskChatStructure(c){return JSON.stringify([state.detail?.reply_reads?.items,state.detail?.reply_marks?.marks,c.task_name?.revision,c.archive?.revision,c.revision,c.active,c.resumable,c.status,c.queued_count,c.queue_paused,c.queue_available,c.active_run_id,c.can_reply,c.reply_blocked,c.cleanup_review,c.model_calls,c.model_tokens,c.interruption?.code,c.interruption?.epoch,c.cancellation,c.turns.map(t=>[t.number,t.status,!!t.reply,t.error,t.cancelled_queue,t.resumable,t.retry_of,t.retried_by])]);}
function taskChatValidSnapshot(c,identity){
 if(!c||c.id!==identity||!Number.isInteger(c.revision)||c.revision<1||!Array.isArray(c.turns)||!c.turns.length)return false;
 if(c.snapshot_format!==undefined&&c.snapshot_format!==1)return false;
 const numbers=new Set(),runs=new Set();
 for(const t of c.turns){
  if(!t||!Number.isInteger(t.number)||t.number<1||typeof t.run_id!=='string'||!t.run_id||numbers.has(t.number)||runs.has(t.run_id)||typeof t.status!=='string'||!Array.isArray(t.progress))return false;
  if(c.snapshot_format===1&&(!(t.checkpoint_version===null||Number.isInteger(t.checkpoint_version)&&t.checkpoint_version>=0)||!Number.isInteger(t.event_seq)||t.event_seq<0||!['QUEUED','RUNNING','ERROR','CANCELLED'].includes(t.dispatch_state)))return false;
  numbers.add(t.number);runs.add(t.run_id);
 }
 return runs.has(c.active_run_id);
}
function taskChatOrder(previous,incoming){
 if(previous.id!==incoming.id)return 0;
 if(previous.revision!==incoming.revision)return Math.sign(incoming.revision-previous.revision);
 if(previous.snapshot_format===1&&incoming.snapshot_format===1){
  // These counters come from the same durable snapshot as the displayed text.
  // A lease or job hint can change at an equal position, without a new event.
  const phases={QUEUED:0,RUNNING:1,ERROR:2,CANCELLED:2},byNumber=new Map(incoming.turns.map(t=>[t.number,t]));let advanced=0;
  const oldActive=previous.turns.find(t=>t.run_id===previous.active_run_id),newActive=incoming.turns.find(t=>t.run_id===incoming.active_run_id);
  if(oldActive&&newActive&&oldActive.number!==newActive.number)return Math.sign(newActive.number-oldActive.number);
  for(const old of previous.turns){
   const next=byNumber.get(old.number);if(!next||next.run_id!==old.run_id)return -1;
   for(const difference of [(next.checkpoint_version??-1)-(old.checkpoint_version??-1),next.event_seq-old.event_seq,phases[next.dispatch_state]-phases[old.dispatch_state]]){
    if(difference<0)return -1;if(difference>0)advanced=1;
   }
  }
  return advanced||Number(incoming.turns.length>previous.turns.length);
 }
 return Math.sign((incoming.updated_at||0)-(previous.updated_at||0));
}
function taskChatShouldPreserve(previous,incoming,streaming){
 if(previous.snapshot_format===1&&incoming.snapshot_format===1)return taskChatOrder(previous,incoming)<0;
 if(previous.revision!==incoming.revision)return previous.revision>incoming.revision;
 if(previous.updated_at>incoming.updated_at)return true;
 return streaming&&taskChatStructure(previous)===taskChatStructure(incoming);
}
function taskChatStructureMatches(c){return document.getElementById('task-message-list')?.dataset.chatStructure===taskChatStructure(c);}
function applyTaskConversationReceipt(updated,scope){
 if(taskChatScope()!==scope||updated.conversation?.id!==state.detail?.conversation?.id)return false;
 if(typeof selectRunDetail==='function')state.detail=selectRunDetail(updated);
 else if(!taskChatShouldPreserve(state.detail.conversation,updated.conversation,false))state.detail=updated;
 state.fingerprint='';render();return true;
}
function syncTaskConversationStream(){
 const c=state.detail?.conversation,key=taskChatStreamKey(c);
 if(!c||!c.can_reply||c.resumable||(c.interruption&&!c.cancellation?.pending)||c.cancellation?.error||!c.active&&(c.queue_paused||!c.queued_count)||typeof EventSource==='undefined'){closeTaskChatStream();return;}
 if(taskChatStream&&taskChatStream.key!==key||taskChatStreamRetry&&taskChatStreamRetry.key!==key)closeTaskChatStream();
 if(document.hidden||taskChatPageHidden||state.pageReadIssue?.manual){closeTaskChatStream({preserveRetry:true});return;}
 if(taskChatStream)return;
 if(taskChatStreamRetry&&taskChatStreamRetry.after>taskChatRetryClock()){queueTaskChatStreamRetry();return;}
 if(taskChatStreamRetryTimer!==null){clearTimeout(taskChatStreamRetryTimer);taskChatStreamRetryTimer=null;}
 const generation=state.meta?.stream_generation?'&generation='+encodeURIComponent(state.meta.stream_generation):'';
 const source=new EventSource('/api/tasks/'+encodeURIComponent(c.id)+'/stream?workspace_id='+encodeURIComponent(state.workspaceId)+generation);
 taskChatStream={source,key,lastAt:0};
 source.addEventListener('conversation',event=>{
  if(taskChatStream?.source!==source||key!==taskChatStreamKey())return;
  let next;try{next=JSON.parse(event.data);}catch{return;}
  const previous=state.detail.conversation;if(!taskChatValidSnapshot(next,previous.id)||taskChatOrder(previous,next)<0)return;
  if(typeof newerTaskArchive==='function')next.archive=newerTaskArchive(next.archive,previous.archive);
  if(typeof newerTaskName==='function')next.task_name=newerTaskName(next.task_name,previous.task_name);
  taskChatStreamRetry=null;
  taskChatStream.lastAt=Date.now();
  const cached=previous.current,turn=next.turns.find(t=>t.run_id===next.active_run_id),job=next.current?.job||null;
  next.current=next.snapshot_format===1&&taskChatOrder(previous,next)===0&&cached?.run?.run_id===next.active_run_id&&cached.run.version===turn.checkpoint_version&&(cached.events?.at(-1)?.seq||0)===turn.event_seq?{...cached,job}:{job};
  const changed=taskChatStructure(previous)!==taskChatStructure(next);
  state.detail.conversation=next;state.fingerprint='';
  if(changed&&!next.current.run&&!state.pageReadIssue)void refresh();
  if(state.composing)return;
  if(!taskChatStructureMatches(next)){render();return;}
  const list=document.getElementById('task-message-list');if(!list)return;
  captureTaskConversationUI({readings:false});
  const previousTurns=new Map(previous.turns.map(turn=>[turn.number,turn]));
  for(const turn of next.turns){
   const old=previousTurns.get(turn.number);if(JSON.stringify([old?.preview,old?.progress])===JSON.stringify([turn.preview,turn.progress]))continue;
   const section=document.querySelector('[data-chat-turn="'+turn.number+'"]'),preview=section?.querySelector('[data-chat-preview]');
   if(preview&&(!!old?.preview!==!!turn.preview||old?.preview?.content!==turn.preview?.content)){preview.hidden=!turn.preview;const body=preview.querySelector('[data-chat-preview-body]');if(body){if(typeof patchReplyMarkdown==='function')patchReplyMarkdown(body,turn.preview?.content||'');else body.innerHTML=chatMarkdown(turn.preview?.content||'');}}
   const progress=section?.querySelector('[data-chat-progress]');
   if(progress){
    const template=document.createElement('template');template.innerHTML=chatTurnProgress(turn,next.id);
    const body=progress.querySelector('.chat-process-body'),incoming=template.content.querySelector('ol'),list=body.querySelector('ol');
    if(incoming&&list){
     [...incoming.children].forEach((row,n)=>{const existing=list.children[n];if(!existing)list.append(row.cloneNode(true));else if(existing.className!==row.className)existing.replaceWith(row.cloneNode(true));else{const text=existing.querySelector('div'),value=row.querySelector('div').textContent;if(text.firstChild?.nodeType===Node.TEXT_NODE)text.firstChild.nodeValue=value;else text.textContent=value;}});
     while(list.children.length>incoming.children.length)list.lastElementChild.remove();
    }else if(incoming){body.querySelector('p:not(.chat-process-wait)')?.remove();body.prepend(incoming.cloneNode(true));}
    progress.querySelector('.chat-process-count').textContent=template.content.querySelector('.chat-process-count').textContent;
   }
  }
  list.dataset.chatSignature=taskChatSignature(next);restoreTaskConversationUI({readings:false});
 });
 source.addEventListener('settled',()=>{if(taskChatStream?.source===source&&key===taskChatStreamKey()){closeTaskChatStream();if(!state.pageReadIssue)void refresh();}});
 source.addEventListener('error',()=>deferTaskChatStream(source,key));
}
window.addEventListener('pagehide',()=>{taskChatReading=null;taskChatPageHidden=true;closeTaskChatStream({preserveRetry:true});});
window.addEventListener('pageshow',()=>{if(!taskChatPageHidden)return;taskChatPageHidden=false;if(!document.hidden){syncTaskConversationStream();pollPage(true);}});
document.addEventListener('visibilitychange',()=>{if(document.hidden)closeTaskChatStream({preserveRetry:true});else if(!taskChatPageHidden){syncTaskConversationStream();pollPage(true);}});
function taskChatScope(){const d=state.detail,c=d?.conversation;return c?[state.meta?.tenant,state.workspaceId,state.meta?.principal||d.run.task.principal,c.id].join(':'):null;}
function taskChatDraft(key=taskChatScope()){if(!key)return '';if(typeof readChatDraft==='function')return readChatDraft(key).text;if(taskChatUI.drafts.has(key))return taskChatUI.drafts.get(key);let text='';try{text=localStorage.getItem('task-chat-draft:'+key)||'';}catch{}taskChatUI.drafts.set(key,text);return text;}
function saveTaskChatDraft(text,key=taskChatScope()){if(!key)return;if(typeof updateChatDraft==='function')return updateChatDraft(text,key);taskChatUI.drafts.set(key,text);try{if(text)localStorage.setItem('task-chat-draft:'+key,text);else localStorage.removeItem('task-chat-draft:'+key);}catch{}}
function chatMarkdown(text){return typeof renderReplyMarkdown==='function'?renderReplyMarkdown(text):'<pre>'+esc(String(text||''))+'</pre>';}
function taskChatStatus(c){return c.cancellation?.pending?(c.cancellation.error?'停止处理受阻':'正在停止'):c.interruption?'执行中断':c.resumable?(c.status==='CREATED'?'等待开始':'等待继续'):chatStatus(c.status);}
function chatStatus(status){return ({CREATED:'等待执行',QUEUED:'排队中',QUEUE_PAUSED:'队列已暂停',CANCELLING:'正在停止',RUNNING:'正在回复',SUCCEEDED:'最新一轮已回复',WAITING_INPUT:'等待你补充',FAILED:'本轮未完成',ERROR:'本轮未完成',CANCELLED:'已停止',NEEDS_REVIEW:'结果待确认',EXPIRED:'本轮已超时',WAITING_AUTH:'等待确认'})[status]||status;}
function chatTurnProgress(turn,root){
 const unique=[],seen=new Set();for(const p of turn.progress){const key=p.kind+'\n'+p.text;if(seen.has(key))continue;seen.add(key);if(p.kind==='status'&&unique.at(-1)?.kind==='status')unique[unique.length-1]=p;else unique.push(p);}
 const busy=['CREATED','RUNNING'].includes(turn.status)&&!turn.resumable&&!turn.interruption&&!turn.cancellation?.pending,key=root+':'+turn.number,open=taskChatUI.openedProgress.has(key)||busy&&!taskChatUI.closedProgress.has(key);
 return `<details class="task-turn-progress" data-key="chat-progress-${esc(key)}" data-chat-progress="${esc(key)}" ${open?'open':''}><summary><span class="chat-process-mark ${busy?'is-live':''}" aria-hidden="true">${icon(busy?'clock':'check')}</span>${busy?'智能体正在处理':'查看运行过程'}<span class="chat-process-count">${unique.length?' · '+unique.length+' 条动态':''}</span></summary><div class="chat-process-body">${unique.length?`<ol>${unique.slice(-48).map(p=>`<li class="is-${esc(p.kind)}"><span aria-hidden="true">${p.kind==='tool'?icon('box'):icon('chevron')}</span><div>${esc(p.text)}</div></li>`).join('')}</ol>`:`<p>${turn.status==='CREATED'?'等待本轮开始执行。':'当前运行时尚未返回公开过程摘要。'}</p>`}${busy?'<p class="chat-process-wait"><span class="runtime-spinner" aria-hidden="true"></span>等待运行时继续返回输出…</p>':''}<button type="button" class="text-button" id="chat-inspect-process-${esc(turn.run_id)}" data-chat-inspect-run="${esc(turn.run_id)}">查看完整运行记录</button></div></details>`;
}
function chatReplyBody(turn){const r=turn.reply;if(!r)return '';if(r.content)return chatMarkdown(r.content);if(r.answer)return chatMarkdown(r.answer);return chatMarkdown(Object.entries(r.sections||{}).map(([key,value])=>'### '+(sections[key]||key)+'\n'+value).join('\n\n'));}
function chatPreview(turn){return `<section class="task-chat-preview" data-chat-preview ${turn.preview?'':'hidden'} aria-label="正在生成的回答" aria-busy="${(['CREATED','RUNNING'].includes(turn.status)&&!turn.resumable&&!turn.interruption&&!turn.cancellation?.pending)}"><div class="task-chat-answer" data-chat-preview-body>${chatMarkdown(turn.preview?.content||'')}</div><p class="chat-preview-label">${['CREATED','RUNNING'].includes(turn.status)&&!turn.resumable&&!turn.interruption&&!turn.cancellation?.pending?'正在生成…':'已保留生成片段 · 本轮未完成'}</p></section>`;}
function chatTurnRetry(turn,c){
 if(turn.retried_by)return `<button type="button" class="text-button" id="chat-retry-result-${turn.number}" data-chat-goto-turn="${turn.retried_by}">已重试 · 查看第 ${turn.retried_by} 轮</button>`;
 return `<button type="button" class="text-button" id="chat-retry-${turn.number}" data-chat-retry="${turn.number}" ${c.can_reply===false||taskChatUI.pending.has(taskChatScope())?'disabled':''}>重试这一轮</button>`;
}
function focusTaskChatTurn(number,reply=false){
 const target=document.getElementById((reply?'task-reply-body-':'chat-turn-')+number),list=document.getElementById('task-message-list');if(!target||!list)return;
 target.setAttribute('tabindex','-1');target.focus({preventScroll:true});
 list.scrollTop+=target.getBoundingClientRect().top-list.getBoundingClientRect().top-12;
 list.scrollIntoView({block:'nearest',behavior:'instant'});
 taskChatUI.scroll.set(taskChatScope(),{top:list.scrollTop,follow:false,signature:list.dataset.chatSignature});
}
function taskChatCleanupPending(c,run){return !!c.cleanup_review?.some(item=>item.run_id===run);}
// The list can be replaced by a stream event while the cancellation is in flight.
// Keep one operation per actual turn, independently of the rendered button.
const queueCancellations=new Map();
function queueCancelKey(c,turn){return JSON.stringify([taskChatStreamKey(c),turn.number,turn.run_id]);}
function chatQueueActions(turn,c){
 const n=turn.number,queued=turn.status==='QUEUED',id='chat-cancel-queue-'+n;
 if(turn.cancelled_queue||!queued&&!queueCancellations.size)return '';
 const op=queueCancellations.get(queueCancelKey(c,turn));
 if(!queued&&!op)return '';
 const button=(action,label,controlId=id)=>`<button type="button" class="text-button" id="${controlId}" data-queue-action="${action}" data-queue-turn="${n}" data-queue-run="${esc(turn.run_id)}" data-queue-revision="${c.revision}" ${action==='cancel'?`data-chat-cancel-queue="${n}"`:''} ${op?.pending&&queued?'aria-disabled="true" aria-busy="true"':''}>${label}</button>`;
 let message,actions;
 if(!queued){
  message=turn.dispatch_state==='ERROR'?'这条消息已离开队列，未能开始处理。':'这条消息已开始处理，无法再取消排队。';
  actions=button('dismiss','收起');
 }else if(!op){
  message=c.can_reply===false?'消息已保留，等待前序操作确认':
   c.queue_paused?'等待你处理队列':'上一轮结束后继续处理';
  actions=(typeof taskQueueEditButton==='function'?taskQueueEditButton(turn):'')+button('cancel','取消排队');
 }else if(op.pending){
  message='';
  actions=button(op.pending,op.pending==='review'?'正在核对…':'正在取消排队…');
 }else if(op.reviewed!==undefined&&op.reviewed===turn.edit_revision){
  const changed=op.original!==turn.edit_revision;
  message=changed?'消息已修改，仍在排队。请先核对上方的新内容。':'消息仍在排队。上次取消请求可能还在处理中。';
  actions=button('dismiss','结束核对')+button('cancel',changed?'取消当前消息排队':'重试取消',id+'-retry');
 }else{
  message=op.error||'消息已更新，请重新核对。';
  actions=button('review','核对排队状态');
 }
 return `<div class="chat-queue-actions chat-queue-cancel"><span${op?' role="status"':''}>${esc(message)}</span>${actions}</div>`;
}
async function handleQueueCancellation(button){
 const c=state.detail?.conversation,scope=taskChatScope(),action=button.dataset.queueAction;
 const turn=c?.turns.find(t=>t.number===Number(button.dataset.queueTurn)&&t.run_id===button.dataset.queueRun);
 if(!turn||!button.isConnected||button.closest('#task-message-list')?.dataset.chatScope!==scope)return;
 const key=queueCancelKey(c,turn),prior=queueCancellations.get(key);
 if(action==='dismiss'){
  if(button===document.activeElement)document.getElementById('chat-turn-'+turn.number)?.focus({preventScroll:true});
  queueCancellations.delete(key);render();
  return;
 }
 if(prior?.pending||turn.status!=='QUEUED'||turn.dispatch_state!=='QUEUED'||turn.checkpoint_version!==null)return;
 const review=action==='review',route=state.routeVersion,owner=taskChatStreamKey(c);
 const op={pending:action,original:prior?.original??turn.edit_revision};
 queueCancellations.set(key,op);
 if(!review&&(c.revision!==Number(button.dataset.queueRevision)||prior&&prior.reviewed!==turn.edit_revision)){
  op.pending=null;op.error='对话已更新，请先核对排队状态。';render();return;
 }
 const path='/api/tasks/'+encodeURIComponent(c.id),payload=review?undefined:{revision:c.revision};
 render();
 try{
  const updated=await api(review?path:path+'/messages/'+turn.number+'/cancel',payload);
  if(queueCancellations.get(key)!==op||route!==state.routeVersion||taskChatStreamKey()!==owner)return;
  const next=updated?.conversation;
  const found=taskChatValidSnapshot(next,c.id)&&next.turns.find(t=>t.number===turn.number&&t.run_id===turn.run_id);
  if(!found||updated.run?.run_id!==c.id||next.current?.run?.run_id!==next.active_run_id||next.revision<c.revision||!Number.isSafeInteger(found.edit_revision)||found.edit_revision<turn.edit_revision)throw Error('返回的排队状态不匹配');
  if(!review||found.cancelled_queue){
   if(!found.cancelled_queue||found.dispatch_state!=='CANCELLED'||found.status!=='CANCELLED'||next.revision===c.revision)throw Error('返回的取消结果不匹配');
  }
  op.pending=null;op.reviewed=found.edit_revision;
  if(found.cancelled_queue)queueCancellations.delete(key);
  state.runMutationRevision=(state.runMutationRevision||0)+1;
  applyTaskConversationReceipt(updated,scope);
 }catch(error){
  op.error=review?'核对未完成，可重新读取排队状态。':error.status===409?'对话已更新，请核对这条消息的状态。':'取消结果尚未确认，请先核对排队状态。';
 }finally{
  if(op.pending&&queueCancellations.get(key)===op){
   op.pending=null;
   if(taskChatStreamKey()!==owner)queueCancellations.delete(key);
   else{
    if(route!==state.routeVersion)op.error='已重新打开对话，请核对排队状态。';
    render();
   }
  }
 }
}
function chatTurn(turn,c,lastTurn){
 const queued=turn.status==='QUEUED',busy=['CREATED','RUNNING'].includes(turn.status)&&!turn.resumable&&!turn.interruption&&!turn.cancellation?.pending,waiting=turn.status==='WAITING_INPUT',failed=['FAILED','ERROR','EXPIRED'].includes(turn.status),agent=c.agent?.name||'智能体';
 let assistant='';
 if(!queued&&!turn.cancelled_queue){
  const error=turn.error?runFailureText(turn.error,turn.status):'';
  assistant=`<article class="task-chat-message is-assistant" aria-label="智能体第 ${turn.number} 轮回复"><div class="task-message-avatar" aria-hidden="true">${icon('agent')}</div><div class="task-message-main"><header><strong>${esc(agent)}</strong></header>${chatTurnProgress(turn,c.id)}${!turn.reply?chatPreview(turn):''}${turn.reply?`<div class="task-chat-answer" tabindex="-1" id="task-reply-body-${turn.number}">${chatReplyBody(turn)}</div>${turn.reply.citations?.length?`<details class="chat-citations" data-key="chat-citations-${turn.number}"><summary>${turn.reply.citations.length} 条来源引用</summary>${turn.reply.citations.map((cite,index)=>`<div class="citation-entry"><blockquote>${esc(cite.quote)}</blockquote><div class="citation-entry-meta"><p>${esc(cite.asset_ref)}</p>${citationSource.button(turn,index+1)}</div></div>`).join('')}</details>`:''}${turn.reply.limitations?.length?`<p class="chat-limitations">${esc(turn.reply.limitations.join(' '))}</p>`:''}`:''}${turn.status==='NEEDS_REVIEW'?`<div class="chat-turn-error" role="status"><strong>需要人工核对</strong><p>${esc(error||'请先查看运行记录，确认已发生的操作及结果。')}</p><button type="button" class="text-button" id="chat-inspect-review-${esc(turn.run_id)}" data-chat-inspect-run="${esc(turn.run_id)}">查看本轮记录</button></div>`:''}${waiting?`<div class="chat-question"><span>${icon('help')}</span><p>${esc(error||'请补充完成任务所需的信息。')}</p></div>`:''}${turn.cancellation?.pending?(turn.cancellation.error?`<div class="chat-turn-error" role="status"><strong>停止处理受阻</strong><p>${esc(turn.cancellation.error)}</p><button type="button" class="text-button" data-chat-stop="${esc(turn.run_id)}">重试停止</button></div>`:'<p class="chat-cancelled-note" role="status">停止请求已保存，当前操作结束并核对后停止。已有内容保留。</p>'):''}${turn.interruption&&!turn.cancellation?.pending?`<div class="chat-turn-error" role="status"><strong>本轮执行已中断</strong><p>${esc(error||turn.interruption.message)}</p><p>${taskChatCleanupPending(c,turn.run_id)?'已收到的内容与运行记录保留。恢复将核对已发生的操作并结束本轮，不重新调用模型。':'已收到的内容与运行记录保留，恢复会继续原任务。'}</p>${turn.resumable?`<div class="chat-queue-actions"><button type="button" class="text-button" data-chat-resume="${esc(turn.run_id)}">${taskChatCleanupPending(c,turn.run_id)?'核对并结束本轮':'恢复原任务'}</button><button type="button" class="text-button" data-chat-stop="${esc(turn.run_id)}">停止本轮</button></div>`:'<p>正在等待前一次执行结束，稍后可恢复。</p>'}</div>`:''}${failed?`<div class="chat-turn-error" role="status"><strong>${chatStatus(turn.status)}</strong><p>${esc(error||'本轮没有生成结果，输入与运行记录已保留。')}</p><div class="chat-queue-actions">${chatTurnRetry(turn,c)}${turn.run_id&&turn.status!=='ERROR'?`<button type="button" class="text-button" id="chat-inspect-failure-${esc(turn.run_id)}" data-chat-inspect-run="${esc(turn.run_id)}">查看本轮记录</button>`:''}</div></div>`:''}${turn.status==='CANCELLED'?`<p class="chat-cancelled-note">${c.cleanup_review?.some(item=>item.run_id===turn.run_id)?'本轮已停止后续处理，模型进程清理仍需检查。已有内容和记录保留。':'本轮已停止，已有内容和运行记录已保留。'+(c.can_reply?'可以继续发送消息。':'')}</p>`:''}${turn.reply?`<div class="chat-answer-actions">${!c.active&&turn.number===lastTurn?`<button type="button" class="text-button" data-retrospective="${esc(c.id)}">${icon('refresh')}复盘任务</button>`:''}${typeof taskReplyCopyButton==='function'?taskReplyCopyButton(turn,c):`<button type="button" class="text-button" data-chat-copy="${turn.number}" aria-label="复制第 ${turn.number} 轮回复">${icon('copy')}复制回复</button>`}${typeof replyQuoteButton==='function'?replyQuoteButton(turn):''}${typeof replyMarkButton==='function'?replyMarkButton(turn):''}${typeof chatReplyReadButton==='function'?chatReplyReadButton(turn):''}<button type="button" class="text-button" id="chat-inspect-answer-${esc(turn.run_id)}" data-chat-inspect-run="${esc(turn.run_id)}">${icon('clock')}本轮记录</button></div>${typeof taskReplyCopyFeedback==='function'?taskReplyCopyFeedback(turn,c):''}`:''}${busy&&!turn.progress.length?'<p class="chat-thinking-note" role="status">正在等待智能体回复…</p>':''}</div></article>`;
 }
 return `<section class="task-chat-turn" tabindex="-1" aria-label="第 ${turn.number} 轮" id="chat-turn-${turn.number}" data-chat-turn="${turn.number}"><article class="task-chat-message is-user"><div class="task-message-avatar" aria-hidden="true">你</div><div class="task-message-main"><header><strong>你</strong><span class="chat-round">第 ${turn.number} 轮</span><time>${time(turn.created_at)}</time>${queued?'<span class="chat-queued-label">排队中</span>':''}${turn.retry_of?`<button type="button" class="text-button" id="chat-retry-origin-${turn.number}" data-chat-goto-turn="${turn.retry_of}">重试第 ${turn.retry_of} 轮</button>`:''}${turn.edit_revision?`<button type="button" class="text-button" aria-haspopup="dialog" data-message-history="${turn.number}" aria-label="查看第 ${turn.number} 轮消息的 ${turn.edit_revision} 次修改记录">已修改 ${turn.edit_revision} 次 · 查看记录</button>`:''}${turn.cancelled_queue?`<span id="chat-cancel-queue-${turn.number}" tabindex="-1" class="chat-cancelled-note">已取消排队</span>`:''}</header><div class="task-user-content">${esc(turn.content)}</div>${typeof replyReferenceButton==='function'?replyReferenceButton(turn):''}${chatQueueActions(turn,c)}</div></article>${assistant}</section>`;
}
function taskConversationActions(detail,{propertiesOpen,stopping,busy,current}){
 const c=detail.conversation;
 const organizing=[typeof taskFavoriteButton==='function'?taskFavoriteButton():'',typeof taskNameButton==='function'?taskNameButton():'',typeof taskReminders!=='undefined'?taskReminders.button(detail):'',typeof taskRelationsMenuButton==='function'?taskRelationsMenuButton(c):'',typeof taskExportMenuButton==='function'?taskExportMenuButton():'',typeof taskArchiveAction==='function'?taskArchiveAction(detail):''].join('');
 const execution=stopping?`<button type="button" class="button secondary" data-chat-stop="${esc(c.active_run_id)}" ${c.cancellation.error?'':'disabled'}>${icon('stop')}${c.cancellation.error?'重试停止':'正在停止…'}</button>`:c.resumable?`<button type="button" class="button primary" data-chat-resume="${esc(c.active_run_id)}">${icon('play')}${taskChatCleanupPending(c,c.active_run_id)?'核对并结束本轮':c.interruption?'恢复原任务':c.status==='CREATED'?'开始任务':'继续运行'}</button>`:busy?`<button type="button" class="button secondary" data-chat-stop="${esc(c.active_run_id)}" ${current.job?.cancel_requested?'disabled':''}>${icon('stop')}${current.job?.cancel_requested?'正在停止…':'停止本轮'}</button>`:'';
 return `<div class="task-thread-header-actions">${execution}<button type="button" id="task-properties-toggle" class="button secondary task-properties-toggle" data-chat-properties aria-expanded="${propertiesOpen}" aria-controls="task-thread-properties">${icon('sliders')}任务信息</button>${organizing?`<details class="task-actions-menu" data-key="task-actions-${esc(c.id)}"><summary id="task-actions-toggle" class="button secondary" aria-expanded="false" aria-controls="task-organizing-actions">更多操作${icon('chevron')}</summary><div id="task-organizing-actions" role="group" aria-label="任务管理">${organizing}</div></details>`:''}</div>`;
}
function taskActivityHeading(c){
 const count=c.turns.length;
 const marks=state.detail?.reply_marks?.marks.filter(m=>m.marked).length||0;
 const directory=count>1||marks?`<button type="button" id="task-turns" data-turn-directory class="text-button" aria-haspopup="dialog" aria-controls="turn-dialog" aria-label="对话目录，共 ${count} 轮，已标记 ${marks} 条回复">${icon('list')}目录 · ${count} 轮${marks?`<span class="reply-mark-total">${icon('bookmark')}${marks}</span>`:''}</button>`:'';
 return `<h3>对话</h3>${directory}${typeof taskSearchToggle==='function'?taskSearchToggle():''}
  ${typeof taskQueue!=='undefined'&&c.queue_available?taskQueue.button(c):c.queued_count?`<span>${c.queued_count} 条排队</span>`:''}
  <div class="chat-latest-bar" hidden><button type="button" class="text-button" id="task-latest" data-chat-latest>${icon('chevron')}<span>回到最新</span></button></div>`;
}
function taskChatCurrentTurn(list){
 const box=list.getBoundingClientRect();
 if(list.scrollHeight-list.scrollTop-list.clientHeight<3)return list.lastElementChild?.dataset.chatTurn;
 const line=box.top+Math.min(80,list.clientHeight*.3);
 return Array.from(list.children).find(turn=>turn.getBoundingClientRect().bottom>line)?.dataset.chatTurn;
}
function syncTaskLatest(list){
 const bar=document.querySelector('.chat-latest-bar');
 if(!bar||!list?.isConnected)return;
 const saved=taskChatUI.scroll.get(list.dataset.chatScope);
 const unread=saved&&!saved.follow&&saved.signature!==list.dataset.chatSignature;
 bar.hidden=!unread&&list.scrollHeight-list.scrollTop-list.clientHeight<90;
 const label=bar.querySelector('button span'),text=unread?'有新动态':'回到最新';
 if(label.textContent!==text)label.textContent=text;
 bar.classList.toggle('has-updates',!!unread);
}
function goToLatestTaskMessage(){
 if(typeof closeTaskSearch==='function')closeTaskSearch();
 const list=document.getElementById('task-message-list');
 if(!list)return;
 list.scrollTop=list.scrollHeight;
 taskChatUI.scroll.set(list.dataset.chatScope,{top:list.scrollTop,follow:true,signature:list.dataset.chatSignature});
 syncTaskLatest(list);list.focus({preventScroll:true});
 list.scrollIntoView({block:'nearest',behavior:'instant'});
}
function renderTaskConversation(detail){
 if(typeof restoreTaskMessage==='function')restoreTaskMessage();
 const c=detail.conversation,scope=taskChatScope(),draft=taskChatDraft(scope),current=c.current,agent=c.agent?.name||detail.run.snapshot.agent.identity.name,stopping=!!c.cancellation?.pending,busy=c.active&&!c.resumable&&!c.interruption&&!stopping,sending=taskChatUI.pending.get(scope)?.sending;
 const signature=taskChatSignature(c);
 const lastTurn=c.turns.findLast(turn=>!turn.cancelled_queue)?.number;
 const propertiesOpen=taskChatUI.properties.has(scope);
 const summaryFacts=`<dl class="facts">${fact('状态',taskChatStatus(c))}${fact('执行智能体',agent)}${fact('配置版本',c.agent?.revision?'v'+c.agent.revision:'内置配置')}${fact('运行时',runtimeLabel(c.runtime)==='Mock'?'离线运行':runtimeLabel(c.runtime))}${c.model?fact('模型',c.model):''}${fact('对话轮次',c.turns.length)}${fact('模型调用',c.model_calls)}${fact('累计用量',c.model_tokens+' tokens')}${fact('任务编号',c.id,true)}</dl>`;
 // HTML consumes one newline immediately after a textarea start tag.
 // Supply that newline explicitly so a leading line break in a draft survives.
 return `<section class="task-conversation-page" id="run-detail" tabindex="-1" aria-label="任务对话" data-conversation-id="${esc(c.id)}">
 <article class="task-thread-panel panel">
  <header class="task-thread-header">
   <div class="task-thread-identity">
    <a class="agent-back-link" href="#/runs" aria-label="返回任务列表" title="返回任务列表">${icon('arrow')}</a>
    <div>
     <h2 title="${esc(typeof taskNameDisplay==='function'?taskNameDisplay(detail):c.goal)}">${esc(typeof taskNameDisplay==='function'?taskNameDisplay(detail):c.goal)}</h2>
     <div class="task-thread-meta"><strong>${icon('agent')}${esc(agent)}</strong><span class="chat-task-status is-${esc(c.status.toLowerCase())}"><i aria-hidden="true"></i>${taskChatStatus(c)}</span></div>
    </div>
   </div>
   ${taskConversationActions(detail,{propertiesOpen,stopping,busy,current})}
  </header>
  ${typeof taskArchiveNotice==='function'?taskArchiveNotice(detail):''}${typeof taskFavoriteNotice==='function'?taskFavoriteNotice():''}${typeof taskQueueEditNotice==='function'?taskQueueEditNotice():''}${typeof renderTaskCleanup==='function'?renderTaskCleanup():''}${typeof runPermissionNotice==='function'?runPermissionNotice(current):''}
  <div class="task-thread-layout" data-properties-open="${propertiesOpen}">
   <section class="task-thread-main" aria-label="对话与活动">
    <div class="task-activity-heading">${taskActivityHeading(c)}<details class="task-mobile-properties"><summary>任务信息</summary><div class="task-mobile-panel">${summaryFacts}<div class="task-mobile-actions"><button type="button" class="text-button" id="chat-inspect-information-${esc(c.active_run_id)}" data-chat-inspect-run="${esc(c.active_run_id)}">查看本轮执行</button>${typeof taskConversationExportButton==='function'?taskConversationExportButton():`<a class="text-button" href="/api/tasks/${encodeURIComponent(c.id)}/export?kind=markdown&${downloadScope()}" download>导出完整对话</a>`}${typeof taskExportButton==='function'?taskExportButton():''}${typeof taskReuseActions==='function'?taskReuseActions(detail,'information'):''}</div></div></details></div>${typeof taskSearchPanel==='function'?taskSearchPanel():''}
    <div class="task-message-list" id="task-message-list" role="log" aria-live="off" tabindex="0" aria-label="任务对话记录" data-chat-scope="${esc(scope)}" data-chat-signature="${esc(signature)}" data-chat-structure="${esc(taskChatStructure(c))}">${c.turns.map(t=>chatTurn(t,c,lastTurn)).join('')}</div>${typeof taskSearchComposerReturn==='function'?taskSearchComposerReturn():''}
    <form id="task-chat-form" class="task-chat-composer" data-task-id="${esc(c.id)}" data-revision="${c.revision}">
     <div class="task-composer-heading">
      <label class="task-composer-label" for="task-chat-input">继续对话</label>
      ${c.can_reply?`<button type="button" class="text-button" id="task-chat-prompts" aria-haspopup="dialog">${icon('book')}常用指令</button>
      <button type="button" id="task-chat-import" class="text-button" data-import-text="task-chat-input" aria-haspopup="dialog">${icon('file')}导入文本</button>`:''}
      <button type="button" class="text-button" id="task-expand-input" aria-controls="task-chat-input" aria-expanded="false" hidden>展开输入框</button>
     </div>
     <textarea id="task-chat-input" data-chat-draft-scope="${esc(scope)}" name="message" maxlength="16000" rows="2" aria-describedby="task-chat-help task-chat-error task-message-status chat-draft-status" aria-invalid="${!!taskChatUI.pending.get(scope)?.error&&!taskChatUI.pending.get(scope)?.payload}" placeholder="${c.status==='WAITING_INPUT'?'补充信息，继续完成这个任务…':'补充要求、追问，或让智能体继续修改…'}" ${c.can_reply?'':'disabled'}>\n${esc(draft)}</textarea>
     <p id="task-chat-error" class="inline-error" role="alert" ${taskChatUI.pending.get(scope)?.error&&!taskChatUI.pending.get(scope)?.payload?'':'hidden'}>${esc(taskChatUI.pending.get(scope)?.error||'')}</p>${typeof renderChatDraftNotice==='function'?renderChatDraftNotice():''}${typeof renderTaskMessageRecovery==='function'?renderTaskMessageRecovery():''}
     <div class="task-composer-footer">
      <span id="task-chat-help">${!c.can_reply?esc(c.reply_blocked):typeof taskMessageBlocked==='function'&&taskMessageBlocked()?taskMessageHelp():c.queue_paused?'队列已暂停，可逐条处理或恢复自动处理。':stopping?(c.cancellation.error?'停止处理受阻，请重试停止；补充消息仍会保留。':'停止请求已保存，补充消息将排队保留。'):c.interruption?'本轮已中断，补充消息会保留排队；可恢复或停止原任务。':c.resumable?'任务尚未执行，发送补充后会先处理原目标':busy?'智能体正在回复，新消息会依次排队':'<kbd>Enter</kbd> 发送 · <kbd>Shift+Enter</kbd> 换行'}</span>
      <button id="task-chat-send-${esc(c.id)}" type="submit" class="button primary" ${!c.can_reply||sending||typeof taskMessageBlocked==='function'&&taskMessageBlocked()||!draft.trim()?'disabled':''}>${sending?'正在发送…':busy||stopping||c.queue_paused?'加入队列':'发送'}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button>
     </div>
    </form>
   </section>
   <aside class="task-thread-properties" id="task-thread-properties" ${propertiesOpen?'':'hidden'} aria-label="任务属性">
    <h3>任务属性</h3>${summaryFacts}
    <div class="task-property-section"><h4>运行记录</h4><button type="button" class="text-button" id="chat-inspect-properties-${esc(c.active_run_id)}" data-chat-inspect-run="${esc(c.active_run_id)}">${icon('list')}查看本轮执行</button>${typeof taskConversationExportButton==='function'?taskConversationExportButton():`<a class="text-button" href="/api/tasks/${encodeURIComponent(c.id)}/export?kind=markdown&${downloadScope()}" download>${icon('download')}导出完整对话</a>`}${typeof taskExportButton==='function'?taskExportButton():''}${typeof taskReuseActions==='function'?taskReuseActions(detail,'properties'):''}</div>
    <details class="task-property-section" data-key="thread-config-${esc(c.id)}"><summary>更多信息</summary><dl class="facts">${fact('工作空间',state.meta.workspace.name)}${fact('更新于',time(c.updated_at,true))}</dl><p>各轮沿用任务已固定的智能体配置，历史回复与运行记录分别保存。</p></details>
   </aside>
  </div>
 </article>
</section>`;
}
function digestChatText(text){let hash=0;for(let n=0;n<text.length;n++)hash=(hash*31+text.charCodeAt(n))|0;return hash;}
function taskChatReadingPoint(list,node,offset){
 const element=node?.nodeType===1?node:node?.parentElement,body=element?.closest('.task-user-content,.task-chat-answer');
 if(!body||!list.contains(body)||body.closest('[hidden]')||!Number.isInteger(offset)||offset<0)return null;
 const number=Number(body.closest('[data-chat-turn]')?.dataset.chatTurn),turn=state.detail?.conversation?.turns.find(t=>t.number===number);if(!turn)return null;
 const path=[];for(let at=node;at!==body;at=at.parentNode){if(!at?.parentNode)return null;path.unshift([...at.parentNode.childNodes].indexOf(at));}
 if(node.nodeType!==1&&node.nodeType!==3)return null;
 if(offset>(node.nodeType===3?node.nodeValue.length:node.childNodes.length))return null;
 const range=document.createRange();range.selectNodeContents(node);range.setEnd(node,offset);
 return {number,run:turn.run_id,kind:body.matches('.task-user-content')?'user':'answer',path,type:node.nodeType===3?'#text':node.tagName,offset,prefix:range.toString()};
}
function resolveTaskChatReadingPoint(list,point){
 const turn=state.detail?.conversation?.turns.find(t=>t.number===point.number);if(!turn||turn.run_id!==point.run)return null;
 const body=list.querySelector('[data-chat-turn="'+point.number+'"] '+(point.kind==='user'?'.task-user-content':'.task-chat-answer'));if(!body||body.closest('[hidden]'))return null;
 let node=body;for(const index of point.path){node=node?.childNodes[index];if(!node)return null;}
 if((node.nodeType===3?'#text':node.tagName)!==point.type)return null;
 if(point.offset>(node.nodeType===3?node.nodeValue.length:node.childNodes.length))return null;
 const range=document.createRange();range.selectNodeContents(node);range.setEnd(node,point.offset);if(range.toString()!==point.prefix)return null;
 return {node,offset:point.offset};
}
function captureTaskChatReading(list){
 if(list.dataset.chatScope!==taskChatScope()||document.hidden||['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)||document.activeElement?.isContentEditable)return null;
 const record={scope:list.dataset.chatScope,route:state.routeVersion},selection=typeof document.getSelection==='function'?document.getSelection():null;
 if(selection?.rangeCount===1&&!selection.isCollapsed){
  const anchor=taskChatReadingPoint(list,selection.anchorNode,selection.anchorOffset),focus=taskChatReadingPoint(list,selection.focusNode,selection.focusOffset),text=selection.getRangeAt(0).toString();
  if(anchor&&focus&&text)record.selection={anchor,focus,text};
 }
 const active=document.activeElement;if(active?.tagName==='A'){
  const point=taskChatReadingPoint(list,active,0);if(point)record.link={point,href:active.getAttribute('href'),text:active.textContent};
 }
 if(active?.dataset.queueAction)record.queue={turn:active.dataset.queueTurn,run:active.dataset.queueRun,action:active.dataset.queueAction};
 return record.selection||record.link||record.queue?record:null;
}
function restoreTaskChatReading(list,record){
 if(!record||record.scope!==list.dataset.chatScope||record.scope!==taskChatScope()||record.route!==state.routeVersion||document.hidden||['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)||document.activeElement?.isContentEditable)return;
 if(record.queue&&state.detail.conversation.turns.some(t=>t.number===Number(record.queue.turn)&&t.run_id===record.queue.run)){
  const target=document.getElementById('chat-cancel-queue-'+record.queue.turn);
  if(document.activeElement===document.body)target?.focus({preventScroll:true});
  if(target&&document.activeElement===target&&target.dataset.queueAction!==record.queue.action){
   (target.closest('.chat-queue-cancel')||target).scrollIntoView({block:'nearest',behavior:'instant'});
  }
 }
 if(record.link&&(document.activeElement===document.body||document.activeElement===document.documentElement)){
  const point=resolveTaskChatReadingPoint(list,record.link.point),link=point?.node;
  if(link?.tagName==='A'&&link.getAttribute('href')===record.link.href&&link.textContent===record.link.text)link.focus({preventScroll:true});
 }
 if(!record.selection)return;
 const {anchor,focus,text}=record.selection,a=resolveTaskChatReadingPoint(list,anchor),f=resolveTaskChatReadingPoint(list,focus);if(!a||!f)return;
 const range=document.createRange();range.setStart(a.node,a.offset);range.setEnd(f.node,f.offset);
 if(range.toString()!==text){range.setStart(f.node,f.offset);range.setEnd(a.node,a.offset);if(range.toString()!==text)return;}
 document.getSelection()?.setBaseAndExtent(a.node,a.offset,f.node,f.offset);
}
function captureTaskConversationUI({readings=true}={}){
 if(readings)taskChatReading=null;
 const list=document.getElementById('task-message-list'),scope=list?.dataset.chatScope;if(!list||!scope)return;
 if(readings)taskChatReading=captureTaskChatReading(list);
 if(readings){
  captureTaskEditor();
  const original=document.getElementById('task-message-original');
  const pending=taskChatUI.pending.get(scope);
  if(pending&&original?.clientHeight&&original.textContent===pending.payload.content)pending.originalTop=original.scrollTop;
  const properties=document.getElementById('task-thread-properties');
  if(properties)taskChatUI.propertyScroll={scope,top:properties.scrollTop};
 }
 if(readings&&typeof captureReplyReading==='function'){taskChatUI.replyReadings.set(scope,[...list.querySelectorAll('[data-chat-turn]')].map(turn=>({number:turn.dataset.chatTurn,reading:captureReplyReading(turn.querySelector('.task-chat-answer'))})));taskChatUI.replyFocusScope=scope;}
 const previous=taskChatUI.scroll.get(scope),follow=!(typeof taskSearchHoldsReading==='function'&&taskSearchHoldsReading())&&(previous?.forceFollow||list.scrollHeight-list.scrollTop-list.clientHeight<90);
 taskChatUI.scroll.set(scope,{top:list.scrollTop,follow,signature:follow?list.dataset.chatSignature:(previous?.signature||list.dataset.chatSignature)});
}
function restoreTaskConversationUI({readings=true}={}){
 const reading=readings?taskChatReading:null;if(readings)taskChatReading=null;
 const list=document.getElementById('task-message-list'),scope=list?.dataset.chatScope;if(!list||!scope)return;
 if(readings&&typeof restoreReplyReading==='function'){const priorTurns=new Map((taskChatUI.replyReadings.get(scope)||[]).map(row=>[row.number,row]));for(const turn of list.querySelectorAll('[data-chat-turn]')){const prior=priorTurns.get(turn.dataset.chatTurn);if(prior)restoreReplyReading(turn.querySelector('.task-chat-answer'),prior.reading.map(row=>({...row,focus:taskChatUI.replyFocusScope===scope?row.focus:null})));}taskChatUI.replyFocusScope=null;}
 // Code wrapping and restored draft height both affect the message viewport.
 if(readings){
  restoreTaskEditor();
  const original=document.getElementById('task-message-original');
  if(original)original.scrollTop=taskChatUI.pending.get(scope)?.originalTop||0;
  const properties=document.getElementById('task-thread-properties');
  if(properties&&taskChatUI.propertyScroll?.scope===scope)properties.scrollTop=taskChatUI.propertyScroll.top;
 }
 const saved=taskChatUI.scroll.get(scope);list.scrollTop=!saved||saved.follow?list.scrollHeight:saved.top;
 if(!saved||saved.follow)taskChatUI.scroll.set(scope,{top:list.scrollTop,follow:true,signature:list.dataset.chatSignature});
 if(readings)restoreTaskChatReading(list,reading);
 if(typeof refreshTaskSearch==='function')refreshTaskSearch();
 syncTaskLatest(list);
 if(typeof syncTaskExportContext==='function')syncTaskExportContext();
 if(typeof syncMessageHistoryContext==='function')syncMessageHistoryContext();
 if(readings){
  watchTaskReading(list);
  if(typeof renderTurnDirectory==='function')renderTurnDirectory();
 }
}
async function sendTaskChat(content){return sendTaskMessage(content);}
async function inspectTaskChatRun(identity,trigger){return openRunInspector(identity,trigger);}
document.addEventListener('submit',event=>{if(event.target.id==='task-chat-form'){event.preventDefault();void sendTaskChat();}});
function taskChatInputScope(input){return input?.dataset?.chatDraftScope||taskChatScope();}
function leaveTaskChatComposer(){
 for(const [key,op] of queueCancellations)if(!op.pending)queueCancellations.delete(key);
 if(typeof closeTurnDirectory==='function')closeTurnDirectory();
 taskReadingObserver?.disconnect();
 editorPosition=null;
 const input=document.getElementById('task-chat-input')||taskChatUI.compositionInput;
 if(input){const scope=taskChatInputScope(input);if(input.value!==taskChatDraft(scope))saveTaskChatDraft(input.value,scope);}
 taskChatUI.compositionInput=null;taskChatUI.composing=false;taskChatUI.compositionEnded=Date.now();
}
document.addEventListener('input',event=>{
 if(event.target.id!=='task-chat-input')return;const scope=taskChatInputScope(event.target);saveTaskChatDraft(event.target.value,scope);
 if(scope!==taskChatScope()||event.target!==document.getElementById('task-chat-input'))return;
 const button=document.querySelector('#task-chat-form button[type=submit]');if(button)button.disabled=!event.target.value.trim()||!!taskChatUI.pending.get(taskChatScope())||!state.detail?.conversation?.can_reply;
 sizeTaskEditor(event.target);
 if(!taskChatUI.pending.has(taskChatScope())){document.getElementById('task-chat-error').hidden=true;event.target.removeAttribute('aria-invalid');}
});
document.addEventListener('compositionstart',event=>{if(event.target.id==='task-chat-input'){taskChatUI.compositionInput=event.target;taskChatUI.composing=true;state.composing=true;}});
document.addEventListener('compositionend',event=>{if(event.target.id==='task-chat-input'){if(!taskChatUI.compositionInput||taskChatUI.compositionInput===event.target){taskChatUI.compositionInput=null;taskChatUI.composing=false;state.composing=false;state.fingerprint='';taskChatUI.compositionEnded=Date.now();}saveTaskChatDraft(event.target.value,taskChatInputScope(event.target));}});
document.addEventListener('keydown',event=>{if(event.target.id==='task-chat-input'&&event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229&&!taskChatUI.composing&&Date.now()-taskChatUI.compositionEnded>150){event.preventDefault();void sendTaskChat();}});
// Do not persist the caret or a second draft. Only restore a position for the
// exact input that was being edited on this visit, including while search hides it.
let editorPosition=null,taskReadingObserver=null;
function captureTaskEditor(){
 const input=document.getElementById('task-chat-input');
 if(!input?.getClientRects().length||input.dataset.chatDraftScope!==taskChatScope())return;
 editorPosition={scope:taskChatScope(),route:state.routeVersion,value:input.value,
  start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,top:input.scrollTop,
  height:input.scrollHeight,expanded:input.form.dataset.expanded==='true'};
}
function sizeTaskEditor(input){
 if(!input?.getClientRects().length)return;
 const form=input.form,button=document.getElementById('task-expand-input');
 const top=input.scrollTop;
 const computed=getComputedStyle(input),limit=Math.max(parseFloat(computed.minHeight),parseFloat(computed.maxHeight));
 input.style.height='auto';
 const needed=input.scrollHeight;
 input.style.height=Math.min(limit,needed)+'px';
 input.scrollTop=top;
 if(!button)return;
 const expanded=form.dataset.expanded==='true';
 button.hidden=!expanded&&needed<=limit+1;
 button.setAttribute('aria-expanded',String(expanded));
 button.textContent=expanded?'收起输入框':'展开输入框';
}
function restoreTaskEditor(){
 const input=document.getElementById('task-chat-input'),saved=editorPosition;
 if(!input?.getClientRects().length)return;
 const restore=saved&&saved.scope===input.dataset.chatDraftScope&&saved.route===state.routeVersion&&saved.value===input.value;
 if(restore)input.form.dataset.expanded=String(saved.expanded);
 sizeTaskEditor(input);
 if(restore){
  input.setSelectionRange(saved.start,saved.end,saved.direction);
  input.scrollTop=saved.top*input.scrollHeight/Math.max(1,saved.height);
 }
 editorPosition=null;
}
function toggleTaskEditor(){
 const input=document.getElementById('task-chat-input');
 input.form.dataset.expanded=String(input.form.dataset.expanded!=='true');
 sizeTaskEditor(input);
 if(!input.disabled)input.focus({preventScroll:true});
 input.form.scrollIntoView({block:'nearest',behavior:'instant'});
}
function watchTaskReading(list){
 taskReadingObserver?.disconnect();
 if(typeof ResizeObserver!=='function')return;
 const editor=document.getElementById('task-chat-input');
 let width=list.clientWidth,height=list.clientHeight,editorWidth=editor?.clientWidth;
 taskReadingObserver=new ResizeObserver(()=>{
  if(!list.isConnected||list.dataset.chatScope!==taskChatScope())return;
  if(editor&&editorWidth!==editor.clientWidth){
   editorWidth=editor.clientWidth;
   if(editorWidth)restoreTaskEditor();
  }
  if(width===list.clientWidth&&height===list.clientHeight)return;
  width=list.clientWidth;height=list.clientHeight;
  const search=typeof taskSearchState==='function'&&taskSearchState();
  if(search?.open&&search.followMatch&&!search.composing){
   const focused=document.activeElement;
   const reveal=!!focused?.closest('#task-search-panel,#task-properties-toggle,[data-chat-turn]');
   locateTaskSearch(search,{reveal});
  }
  else if(taskChatUI.scroll.get(list.dataset.chatScope)?.follow)list.scrollTop=list.scrollHeight;
  syncTaskLatest(list);
 });
 taskReadingObserver.observe(list);
 if(editor)taskReadingObserver.observe(editor);
}
function onTaskListScroll(list){
 const scope=list.dataset.chatScope;
 if(scope!==taskChatScope()||!list.isConnected)return;
 const previous=taskChatUI.scroll.get(scope);
 const follow=!(typeof taskSearchHoldsReading==='function'&&taskSearchHoldsReading())&&list.scrollHeight-list.scrollTop-list.clientHeight<90;
 taskChatUI.scroll.set(scope,{top:list.scrollTop,follow,signature:follow?list.dataset.chatSignature:previous?.signature||list.dataset.chatSignature});
 syncTaskLatest(list);
}
document.addEventListener('scroll',event=>{if(event.target.id==='task-message-list')onTaskListScroll(event.target);},true);
document.addEventListener('click',async event=>{
 const properties=event.target.closest('[data-chat-properties]');
 if(properties){const scope=taskChatScope(),open=!taskChatUI.properties.has(scope);if(open)taskChatUI.properties.add(scope);else taskChatUI.properties.delete(scope);const panel=document.getElementById('task-thread-properties');if(panel)panel.hidden=!open;document.querySelector('.task-thread-layout')?.setAttribute('data-properties-open',String(open));properties.setAttribute('aria-expanded',String(open));}
 const progress=event.target.closest('[data-chat-progress]>summary');if(progress){const detail=progress.parentElement,key=detail.dataset.chatProgress;if(detail.open){taskChatUI.closedProgress.add(key);taskChatUI.openedProgress.delete(key);}else{taskChatUI.closedProgress.delete(key);taskChatUI.openedProgress.add(key);}}
 if(event.target.closest('[data-chat-latest]'))goToLatestTaskMessage();
 if(event.target.closest('#task-expand-input'))toggleTaskEditor();
 const resume=event.target.closest('[data-chat-resume]');if(resume){const scope=taskChatScope();resume.disabled=true;try{const updated=await api('/api/runs/'+encodeURIComponent(resume.dataset.chatResume)+'/resume',{});if(applyTaskConversationReceipt(updated,scope))await refresh();}catch(error){if(taskChatScope()===scope)toast(error.message);resume.disabled=false;}}
 const stop=event.target.closest('[data-chat-stop]');if(stop){const scope=taskChatScope();stop.disabled=true;try{const updated=await api('/api/runs/'+encodeURIComponent(stop.dataset.chatStop)+'/cancel',{});if(applyTaskConversationReceipt(updated,scope))await refresh();}catch(error){if(taskChatScope()===scope)toast(error.message);stop.disabled=false;}}
 const cancel=event.target.closest('[data-queue-action]');if(cancel)void handleQueueCancellation(cancel);
 const retry=event.target.closest('[data-chat-retry]');if(retry&&!retry.disabled)void retryTaskChatTurn(Number(retry.dataset.chatRetry));
 const goto=event.target.closest('[data-chat-goto-turn]');if(goto)focusTaskChatTurn(Number(goto.dataset.chatGotoTurn));
 const inspect=event.target.closest('[data-chat-inspect-run]');if(inspect)void inspectTaskChatRun(inspect.dataset.chatInspectRun,inspect);
});

function taskBoxEmpty(symbol,title,description=''){
 return `<div class="task-box-empty">${icon(symbol)}<strong>${esc(title)}</strong>${description?`<span>${esc(description)}</span>`:''}</div>`;
}
// Pair the active list item and its reading pane without changing selection.
document.addEventListener('keydown',event=>{
 if(event.key!=='ArrowRight'&&event.key!=='ArrowLeft')return;
 if(event.defaultPrevented||event.isComposing||state.composing||event.keyCode===229||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
 const source=event.target,dialog=source.closest('dialog[open]');
 const list=dialog?.querySelector('[data-preview-text]');
 if(!list)return;
 const body=document.getElementById(list.dataset.previewText);
 const row=list.querySelector('button[aria-pressed=true]');
 const destination=event.key==='ArrowRight'&&source===row?body:
  event.key==='ArrowLeft'&&source===body&&window.getSelection()?.isCollapsed?row:null;
 if(!destination?.getClientRects().length||destination.disabled)return;
 event.preventDefault();
 destination.focus({preventScroll:true});
 destination.scrollIntoView({block:'nearest',inline:'nearest'});
});
