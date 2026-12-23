'use strict';

// The URL and browser history carry no search text or reply/draft content.
// Tie a return to one document and history entry. Reread on Back.
const taskLookupReturns=new Map();
function rememberTaskLookup(r,open,position){
 try{
  const token=crypto.randomUUID();
  history.replaceState({...history.state,agentTaskLookup:token},'');
  taskLookupReturns.set(token,{scope:r.scope,hash:r.hash,opener:r.opener?.id,open,position});
  if(taskLookupReturns.size>12)taskLookupReturns.delete(taskLookupReturns.keys().next().value);
 }catch{/* History may be unavailable. The user can still open the task. */}
}
function finishTaskLookupNavigation(){
 if(typeof instructionHistory!=='undefined'&&instructionHistory&&!instructionActive(instructionHistory))closeInstructionHistory(false);
 if(typeof taskQueue!=='undefined')taskQueue.checkScope();
 if(typeof taskShelf!=='undefined')taskShelf.checkScope();
 if(typeof taskReminders!=='undefined')taskReminders.checkScope();
 if(typeof citationSource!=='undefined')citationSource.finish();
 if(typeof finishAssetUsageNavigation==='function')finishAssetUsageNavigation();
 if(typeof finishTextImportNavigation==='function')finishTextImportNavigation();
 if(typeof finishReplyQuoteNavigation==='function')finishReplyQuoteNavigation();
 if(typeof replyInbox!=='undefined'&&replyInbox&&replyInbox.scope!==runTextScope())closeReplyInbox();
 if(typeof replyLibrary!=='undefined'&&replyLibrary&&replyLibrary.scope!==runTextScope())closeReplyLibrary();
 if(typeof draftInbox!=='undefined'&&draftInbox&&draftInbox.scope!==runTextScope())closeDraftInbox();
 if(typeof finishDraftJump==='function')finishDraftJump();
 if(!taskLookupReturns.size||!state.connected||state.routeErrorStatus)return;
 const token=history.state?.agentTaskLookup,saved=taskLookupReturns.get(token);
 if(!saved||saved.hash!==location.hash||saved.hash!==state.routeHash)return;
 taskLookupReturns.delete(token);
 if(saved.scope!==runTextScope()||$('dialog[open]'))return;
 saved.open(document.getElementById(saved.opener)||$('[data-action="command"]'),saved.position);
}
window.addEventListener('pagehide',()=>taskLookupReturns.clear());
const taskDialogReturnControls=['data-task-queue','data-chat-inspect-run','data-run-agent-comparison','data-chat-quote','data-turn-directory','data-task-export-open','data-task-export','data-task-conversation-export','data-task-name-open','data-task-reminder','data-task-relations','data-message-history','data-queue-edit','data-retrospective','data-agent-new-task','data-edit-agent','data-instruction-open','data-agent-saved-use','data-agent-example','data-workbench-entry','data-daily-agent','data-action'];
function taskDialogReturnScope(){return JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal,state.view,state.selected,state.routeVersion,state.detail?.conversation?.id||state.detail?.run?.run_id]);}
function taskDialogControlRegion(element){
 if(element.hasAttribute('data-run-event'))return 'detail-event-'+element.dataset.runEvent;
 for(const [selector,name] of [['.chat-answer-actions','answer'],['.chat-process-body','process'],['.chat-turn-error','error'],['.task-thread-properties','properties'],['.task-mobile-panel','information']])if(element.closest(selector))return name;
 return 'task';
}
function captureTaskDialogReturn(trigger=document.activeElement){
 const control=trigger?.closest?.(taskDialogReturnControls.map(name=>'['+name+']').join(','));
 const pageEntry=control?.matches('[data-workbench-entry],[data-agent-example],[data-daily-agent]')||state.view==='agents'&&control?.matches('[data-agent-new-task],[data-edit-agent],[data-instruction-open],[data-agent-saved-use]');
 const root=document.getElementById(pageEntry?'content':'run-detail');
 if(!root||!control||!root.contains(control)||!pageEntry&&control.hasAttribute('data-action')&&!['grant','cancel','revoke','copy-run'].includes(control.getAttribute('data-action')))return null;
 const attribute=taskDialogReturnControls.find(name=>control.hasAttribute(name)),container=control.closest('#task-message-list,#task-thread-properties'),details=[];
 for(let parent=control.closest('details');parent;parent=parent.parentElement?.closest('details'))if(parent.open&&parent.dataset.key)details.push(parent.dataset.key);
 return {scope:taskDialogReturnScope(),root:root.id,controlId:pageEntry?control.id:null,attribute,value:control.getAttribute(attribute),region:taskDialogControlRegion(control),turn:control.closest('[data-chat-turn]')?.dataset.chatTurn||'',node:control,details,rootTop:window.scrollY,container:container?.id,offset:container?control.getBoundingClientRect().top-container.getBoundingClientRect().top:0,used:false};
}
function restoreTaskDialogReturn(saved,dialog){
 if(!saved||saved.used)return;saved.used=true;
 if(saved.scope!==taskDialogReturnScope()||dialog.open||document.querySelector('dialog[open]'))return;
 const root=document.getElementById(saved.root||'run-detail');if(!root)return;
 const matches=element=>(!saved.controlId||element.id===saved.controlId)&&element.getAttribute(saved.attribute)===saved.value&&taskDialogControlRegion(element)===saved.region&&(element.closest('[data-chat-turn]')?.dataset.chatTurn||'')===saved.turn;
 const controls=[...root.querySelectorAll('['+saved.attribute+']')],exact=controls.find(matches),active=document.activeElement;
 if(active!==document.body&&active!==saved.node&&active!==exact&&!dialog.contains(active))return;
 if(exact)for(let parent=exact.closest('details');parent;parent=parent.parentElement?.closest('details'))if(saved.details.includes(parent.dataset.key))parent.open=true;
 const visible=element=>{
  if(!element?.isConnected||element.disabled||element.closest('[hidden],[inert]')||!element.getClientRects().length)return false;
  for(let parent=element.closest('details');parent;parent=parent.parentElement?.closest('details'))if(!parent.open&&!parent.querySelector(':scope > summary')?.contains(element))return false;
  return typeof element.checkVisibility!=='function'||element.checkVisibility({checkVisibilityCSS:true});
 };
 let target=visible(exact)?exact:null;
 if(!target&&['data-workbench-entry','data-agent-example'].includes(saved.attribute))target=[...root.querySelectorAll('.draft-resume .primary,.onboarding-actions .button,#workbench-new-task,#agent-draft-resume')].find(visible);
 if(!target&&['data-chat-inspect-run','data-queue-edit'].includes(saved.attribute))target=controls.find(element=>element.getAttribute(saved.attribute)===saved.value&&visible(element));
 target||=root.querySelector('#task-message-list')||root.querySelector('[data-chat-properties]')||root.querySelector('#agent-search')||root.querySelector('#agent-detail-heading')||root;
 if(!visible(target))return;if(target===root)target.tabIndex=-1;
 target.focus({preventScroll:true});
 const container=target.closest('#task-message-list,#task-thread-properties');
 if(target===exact&&container&&container.id===saved.container)container.scrollTop+=target.getBoundingClientRect().top-container.getBoundingClientRect().top-saved.offset;
 window.scrollTo({top:saved.rootTop,behavior:'instant'});target.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
}
