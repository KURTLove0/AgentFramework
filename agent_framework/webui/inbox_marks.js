'use strict';

// Keep mark receipts separate from read receipts. In particular, saving a
// bookmark must not replace the undo for a page of read acknowledgements.
const inboxMarkWrites=new Map();
function inboxAction(r){
 return inboxWrites.get(r.scope)||inboxMarkWrites.get(r.scope);
}
function validInboxMark(mark,row,old){
 return validReplyMark(mark)&&mark.run_id===row.run_id&&mark.number===row.number&&
  (!mark.marked||mark.revision>0)&&(!old||mark.revision>old.revision||
   mark.revision===old.revision&&mark.marked===old.marked);
}
function inboxMarkPrompt(prefix){
 return `<div id="${prefix}-confirm" class="inbox-mark-confirm" role="group" aria-labelledby="${prefix}-warning" hidden>
  <span id="${prefix}-warning"></span>
  <button type="button" id="${prefix}-keep" class="text-button" aria-describedby="${prefix}-warning">保留标记</button>
  <button type="button" id="${prefix}-unmark" class="text-button">确认取消</button>
 </div>`;
}
function showInboxMarkPrompt(prefix,row){
 const prompt=$('#'+prefix+'-confirm');
 prompt.hidden=!row;
 if(!row)return;
 const title=Array.from(row.title);
 $('#'+prefix+'-warning').textContent=`取消「${title.slice(0,16).join('')}${title.length>16?'…':''}」第 ${row.number} 轮的标记？清单中的这条回复会暂时不可用，可在原清单点「找回回复」。`;
 $('#'+prefix+'-keep').focus({preventScroll:true});
}
function inboxMarkControl(id){
 return $$('[data-inbox-mark]').find(b=>b.dataset.inboxMark===id);
}
function dismissInboxRemoval(r){
 const row=r.removal;
 r.removal=null;
 showInboxMarkPrompt('reply-inbox',null);inboxControls(r);
 inboxMarkControl(row.run_id)?.focus({preventScroll:true});
}
function startInboxMark(r,row){
 if(!replyInboxCurrent(r)||r.read||inboxAction(r))return;
 const {task_id,run_id,number,checkpoint_version,mark}=row;
 const action={scope:r.scope,workspace:r.workspace,ref:{task_id,run_id,number,checkpoint_version},
  marked:!mark.marked,revision:mark.revision,check:false,pending:false};
 inboxMarkWrites.set(r.scope,action);
 return sendInboxMark(action);
}
function reviewInboxAction(action){
 if(!action?.check||action.pending)return;
 if(action===inboxMarkWrites.get(action.scope))return sendInboxMark(action);
 return sendInboxWrite(action);
}
async function sendInboxMark(action){
 const {scope,workspace,ref,marked,revision,check}=action;
 if(scope!==runTextScope()||inboxMarkWrites.get(scope)!==action||action.pending)return;
 const previous=replyInbox,focus=document.activeElement;
 const scrollTop=$('#reply-inbox-results')?.scrollTop||0;
 const payload=check?ref:{...ref,revision,marked};
 const path=check?'/api/reply-inbox/mark-lookup':'/api/reply-inbox/mark';
 action.pending=true;action.error='';
 if(replyInboxCurrent(previous))inboxControls(previous);
 let mark,notice='',error='';
 try{
  const result=await api(path,payload,15000,true,{workspace,payload:JSON.stringify(payload)});
  if(result?.task_id!==ref.task_id||result.checkpoint_version!==ref.checkpoint_version||
     !validInboxMark(result.mark,ref,{revision,marked:!marked}))throw Error('标记与当前回复不符。');
  const exact=result.mark.revision===revision+1&&result.mark.marked===marked;
  if(!check&&!exact)throw Error('回复标记需要核对。');
  mark=result.mark;
  notice=check?'已核对，这条回复当前'+(mark.marked?'已标记。':'未标记。'):
   marked?'已标记，可在「已标记回复」中整理导出。':'已取消标记。';
 }catch(err){
  if([400,403,404,405,409,422].includes(err.status)){
   error=err.status===409?'标记或回复已变化，请重新读取。':'无法核实回复标记，请重新读取。';
  }else{
   action.check=true;
   action.error=check?'核对标记失败，请重试。':'未收到完整的标记结果，请先核对。';
  }
 }
 action.pending=false;
 if(mark||error)inboxMarkWrites.delete(scope);
 if(scope!==runTextScope())return;
 const r=replyInbox;
 if(replyInboxCurrent(r)){
  const restore=r===previous&&(document.activeElement===focus||document.activeElement===document.body);
  if(r.reader)r.reader.finishMark({action,mark,error,notice});
  else{
   r.notice=notice;r.error=error;
   if(mark){
    readReplyInbox(r,r.page,{scrollTop:r===previous?scrollTop:0,mark:true,run:restore?ref.run_id:null});
   }else{
    inboxControls(r);
    if(restore)$(error?'#reply-inbox-refresh':'#reply-inbox-check').focus({preventScroll:true});
   }
  }
 }
 if(state.view==='runs'&&state.detail?.conversation?.id===ref.task_id){
  if(mark){
   state.detail=mergeReplyMarks(state.detail,{conversation:{id:ref.task_id},reply_marks:{task_id:ref.task_id,marks:[mark]}});
   state.fingerprint='';render();
  }else if(error)void refresh();
 }
}
