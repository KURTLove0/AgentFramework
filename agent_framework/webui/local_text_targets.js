'use strict';

// File previews live outside the owning form. Reacquire its current input on
// confirmation because a chat can rerender while the preview remains open.
const localTextTargets=(()=>{
 const byId=id=>document.getElementById(id);
 const fields={
  'task-goal':{button:'task-goal-import',label:'任务目标',
   session:()=>byId('create-dialog').open&&taskJourney.workspace===state.workspaceId?taskJourney.editorSession:null,
   editable:()=>!taskJourney.saving&&!taskJourney.submissionReviewing&&!taskJourney.draftDiscarding},
  'task-chat-input':{button:'task-chat-import',label:'追问',
   session:()=>taskChatScope(),
   editable:(r,field)=>{
    const pending=taskChatUI.pending.get(r.editor);
    return field.dataset.chatDraftScope===r.editor&&state.detail?.conversation?.can_reply&&
     !taskChatUI.composing&&!pending?.sending&&!pending?.reviewing;
   }},
  'queue-edit-input':{button:'queue-edit-import',label:'排队消息',trimmedLimit:16000,
   session:()=>taskQueueEditor&&queueEditCurrent(taskQueueEditor)?taskQueueEditor:null,
   editable:(r,field)=>{
    const editor=r.editor,turn=queueEditTurn(editor);
    return editor.input===field&&!editor.pending&&!editor.invalid&&!editor.needsReview&&
     !editor.inspected&&!editor.cleanupOnly&&queueEditable(turn)&&
     turn.edit_revision===r.revision&&editor.revision===r.revision&&editor.stamp===r.stamp;
   }},
  'asset-content':{button:'asset-content-import',label:'资料正文',
   session:()=>assetSaveCurrent()?assetDialogState.session:null,
   editable:r=>!assetDialogState.saving&&!assetDialogState.reviewing&&
    ['KNOWLEDGE','MEMORY','CAPABILITY'].includes(r.kind)&&byId('asset-kind').value===r.kind}
 };
 function attached(r){
  return !!r&&commandScopeMatches(r.scope)&&r.hash===location.hash&&r.route===state.routeVersion&&
   r.editor!=null&&fields[r.id].session()===r.editor;
 }
 function current(r){
  if(!attached(r)||state.composing)return null;
  const field=byId(r.id);
  if(!field||field.disabled||field.readOnly||!field.checkVisibility()||
     field.value!==r.original||field.maxLength!==r.limit||!fields[r.id].editable(r,field))return null;
  return field;
 }
 function capture(id){
  if(!Object.hasOwn(fields,id))return null;
  const field=byId(id),config=fields[id],editor=config.session();
  if(!field||editor==null)return null;
  const r={id,button:config.button,label:config.label,editor,limit:field.maxLength,
   trimmedLimit:config.trimmedLimit||null,scope:commandScope(),hash:location.hash,route:state.routeVersion,
   original:field.value,start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection,
   scrollTop:field.scrollTop,scrollLeft:field.scrollLeft,focusInput:document.activeElement===field};
  if(id==='queue-edit-input'){r.stamp=editor.stamp;r.revision=editor.revision;}
  if(id==='asset-content')r.kind=byId('asset-kind').value;
  return current(r)?r:null;
 }
 function apply(r,text){
  const field=current(r);
  if(!field||typeof text!=='string'||!text.trim()||r.original.length-r.end+r.start+text.length>r.limit)return false;
  const next=r.original.slice(0,r.start)+text+r.original.slice(r.end);
  if(!next.isWellFormed()||r.trimmedLimit&&[...next.trim()].length>r.trimmedLimit)return false;
  field.focus({preventScroll:true});
  if(current(r)!==field)return false;
  field.setRangeText(text,r.start,r.end,'end');
  field.dispatchEvent(new Event('input',{bubbles:true}));
  if(r.end===r.original.length)field.scrollTop=field.scrollHeight;
  field.scrollIntoView({block:'nearest',behavior:'instant'});
  return true;
 }
 function restore(r){
  if(!attached(r))return;
  const field=current(r),button=byId(r.button);
  const target=field&&r.focusInput?field:button&&!button.disabled&&button.checkVisibility()?button:field;
  target?.focus({preventScroll:true});
  if(field){
   field.setSelectionRange(r.start,r.end,r.direction);
   field.scrollTop=r.scrollTop;field.scrollLeft=r.scrollLeft;
  }
 }
 return {capture,attached,current,apply,restore};
})();
