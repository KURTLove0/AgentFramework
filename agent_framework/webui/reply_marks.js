'use strict';

// Reply marks have their own per-turn revisions. Conversation snapshots and
// streaming updates can arrive independently of a mark or a later removal.
const replyMarkIndexes=new WeakMap(),replyMarkRequests=new Map();
function replyBodyText(turn){
 const reply=turn?.reply;
 if(!reply)return '';
 for(const value of [reply.content,reply.answer])if(typeof value==='string'&&value.trim())return value;
 return Object.values(reply.sections||{}).filter(value=>typeof value==='string'&&value.trim()).join('\n\n');
}
function canSelectReply(turn){
 return turn.status==='SUCCEEDED'&&!turn.cancelled_queue&&!turn.cancellation&&!!replyBodyText(turn);
}
function replyMarkIndex(packet){
 if(!packet)return new Map();
 if(!replyMarkIndexes.has(packet))replyMarkIndexes.set(packet,new Map(packet.marks.map(mark=>[mark.run_id,mark])));
 return replyMarkIndexes.get(packet);
}
function replyMarkFor(turn,detail=state.detail){
 const packet=detail?.reply_marks;
 if(packet&&packet.task_id===detail.conversation?.id){
  const mark=replyMarkIndex(packet).get(turn.run_id);
  if(mark?.number===turn.number)return mark;
 }
 return {number:turn.number,run_id:turn.run_id,revision:0,marked:false};
}
function mergeReplyMarks(chosen,other){
 const task=chosen?.conversation?.id,packet=other?.reply_marks;
 if(!task||!packet||packet.task_id!==task||other.conversation.id!==task)return chosen;
 if(chosen.reply_marks===packet)return chosen;
 const merged=new Map(replyMarkIndex(chosen.reply_marks));
 let changed=false;
 for(const mark of packet.marks){
  if((merged.get(mark.run_id)?.revision??-1)<mark.revision){
   merged.set(mark.run_id,mark);changed=true;
  }
 }
 return changed?{...chosen,reply_marks:{task_id:task,marks:[...merged.values()].sort((a,b)=>a.number-b.number)}}:chosen;
}
function replyMarkKey(turn){
 return JSON.stringify([taskChatStreamKey(),state.routeVersion,turn.number,turn.run_id]);
}
function replyMarkUncertain(turn){
 return replyMarkRequests.size>0&&replyMarkRequests.has(replyMarkKey(turn));
}
function confirmedReplyMark(turn){
 return replyMarkFor(turn).marked&&!replyMarkUncertain(turn);
}
function replyMarkButton(turn){
 if(!canSelectReply(turn))return '';
 const record=replyMarkRequests.get(replyMarkKey(turn)),mark=replyMarkFor(turn);
 const n=turn.number,label=mark.marked?'已标记':'标记回复';
 const review=record?.review;
 return `<button type="button" class="text-button reply-mark" id="task-reply-mark-${n}"
  data-reply-mark="${n}" data-mark-run="${esc(turn.run_id)}" data-mark-revision="${mark.revision}"
  aria-label="标记第 ${n} 轮回复" aria-pressed="${mark.marked}" ${record?'aria-disabled="true"':''}
  ${record?.pending&&!review?'aria-busy="true"':''}>${icon('bookmark')}${record?.pending&&!review?'正在保存…':label}</button>
  ${review?`<span class="reply-mark-review"><span role="status" id="task-reply-issue-${n}">${esc(record.error)}</span>
   <button type="button" class="text-button" id="task-reply-review-${n}" data-reply-review="${n}"
    aria-describedby="task-reply-issue-${n}" ${record.pending?'aria-disabled="true" aria-busy="true"':''}>${record.pending?'正在核对…':'核对标记'}</button></span>`:''}`;
}
function validReplyMark(mark){
 return mark&&Number.isSafeInteger(mark.number)&&mark.number>0&&typeof mark.run_id==='string'&&
  typeof mark.marked==='boolean'&&Number.isSafeInteger(mark.revision)&&mark.revision>=0;
}
async function changeReplyMark(button){
 const review=!!button.dataset.replyReview,n=Number(button.dataset.replyReview||button.dataset.replyMark);
 const conversation=state.detail?.conversation,turn=conversation?.turns.find(t=>t.number===n);
 if(!button.isConnected||!turn||!canSelectReply(turn))return;
 const key=replyMarkKey(turn),previous=replyMarkRequests.get(key);
 if(previous?.pending||review!==!!previous?.review)return;
 const mark=replyMarkFor(turn);
 if(!review&&(button.dataset.markRun!==turn.run_id||Number(button.dataset.markRevision)!==mark.revision)){
  render();toast('回复标记已更新，请重新核对。');return;
 }
 const record=previous||{payload:{...mark,marked:!mark.marked}};
 const current=()=>replyMarkRequests.get(key)===record&&key===replyMarkKey(turn)&&
  state.detail?.conversation?.turns.some(t=>t.number===n&&t.run_id===turn.run_id);
 record.pending=true;replyMarkRequests.set(key,record);
 // The request record also drives the button if a background repaint happens.
 // Starting one save does not require rebuilding the whole conversation.
 button.setAttribute('aria-busy','true');button.setAttribute('aria-disabled','true');
 button.lastChild.textContent=review?'正在核对…':'正在保存…';
 try{
  const packet=await api('/api/tasks/'+encodeURIComponent(conversation.id)+'/reply-marks',review?undefined:record.payload);
  if(!current())return;
  const marks=review?packet?.marks:[packet?.mark];
  if(packet?.task_id!==conversation.id||!Array.isArray(marks)||!marks.every(validReplyMark)||
    new Set(marks.map(m=>m.run_id)).size!==marks.length||new Set(marks.map(m=>m.number)).size!==marks.length)
   throw Error('标记记录与当前任务不符。');
  const saved=marks.find(m=>m.number===n),expected=record.payload;
  if(saved&&saved.run_id!==turn.run_id||!review&&(!saved||saved.marked!==expected.marked||saved.revision!==expected.revision+1)||
    review&&(saved?.revision||0)<mark.revision)throw Error('标记版本与当前回复不符。');
  const other={conversation,reply_marks:{task_id:packet.task_id,marks}};
  state.detail=mergeReplyMarks(state.detail,other);
  replyMarkRequests.delete(key);
  if(review)toast(replyMarkFor(turn).marked?'已核对，这条回复已标记。':'已核对，这条回复当前未标记。');
 }catch(error){
  if(!current())return;
  record.review=true;
  record.error=error.status===409?'标记已变化，请核对当前状态。':review?'读取失败，可重新核对。':'保存结果待核对。';
 }finally{
  record.pending=false;
  if(key===replyMarkKey(turn)){
   const restore=review&&document.activeElement.id==='task-reply-review-'+n;
   state.fingerprint='';render();
   if(restore&&!replyMarkRequests.has(key)&&!$('dialog[open]'))$('#task-reply-mark-'+n)?.focus({preventScroll:true});
  }
 }
}
document.addEventListener('click',event=>{
 const button=event.target.closest('[data-reply-mark],[data-reply-review]');
 if(button)changeReplyMark(button);
});
window.addEventListener('hashchange',()=>replyMarkRequests.clear());
