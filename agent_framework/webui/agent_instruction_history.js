'use strict';

// A task may have pinned a version older than the first page, or one that
// predates history. Only the exact server match belongs in its comparison.
let instructionHistory=null;
const instructionDialog=$('#instruction-history-dialog');
function instructionScope(task){
 return JSON.stringify([taskDialogReturnScope(),location.hash,state.meta?.workspace?.project_id,
  task?[taskJourney.editorSession,taskAgentFields(),taskJourney.sourceRun?.run_id]:state.agentDetailTab]);
}
function instructionActive(r){
 return !!r&&r===instructionHistory&&instructionDialog.open&&(!r.task||$('#create-dialog').open)&&
  (!r.inspector||runInspectorCurrent(r.inspector)&&!!r.inspector.detail)&&r.scope===instructionScope(r.task);
}
function closeInstructionHistory(restore=true){
 const r=instructionHistory;if(!r)return;
 instructionHistory=null;
 r.abort.abort();r.resize?.disconnect();r.configObserver?.disconnect();
 r.panel.classList.remove('config-expanded');
 $('#instruction-expand-config').hidden=true;
 $('#instruction-fork').hidden=true;
 if(instructionDialog.open)instructionDialog.close();
 instructionDialog.querySelector('.dialog-notice')?.remove();
 $('#instruction-context').textContent='';
 $('#instruction-config').replaceChildren();
 $('#instruction-config').hidden=true;
 $('#instruction-versions').replaceChildren();
 for(const field of $$('.message-history-text',r.panel))field.replaceChildren();
 if(restore&&r.scope===instructionScope(r.task)){
  if(r.returnTo)restoreTaskDialogReturn(r.returnTo,instructionDialog);
  else $(r.trigger)?.focus({preventScroll:true});
 }
}
function instructionNotice(message='',retry=false){
 $('#instruction-status').textContent=message;
 $('#instruction-retry').hidden=!retry;
 $('#instruction-notice').hidden=!message;
}
function instructionVersionLabel(row){
 return 'v'+row.revision+(row.archived?' · 已归档':'');
}
function instructionCanUse(r){
 return !r.stale&&!r.task&&!r.execution&&r.previous&&r.diff.ranges.length&&!r.current.archived&&!state.domainManagementReturn&&!readAgentDraft();
}
function updateInstructionAction(r){
 const usable=!!instructionCanUse(r);
 $('#instruction-use').hidden=!usable;
 if(r.execution){updateRunAgentFork(r);return;}
 if(r.source){
  $('#instruction-note').textContent=r.sourceNote;
  return;
 }
 $('#instruction-note').textContent=r.stale?'对比中的版本已过期。':r.task?'仅对比工作指令。返回任务后，请核对其他配置。':
  r.current.archived?'已归档。恢复智能体后可编辑工作指令。':
  usable?'只带入选中的工作指令。检查并保存后将生成新版本。':
  !r.previous?'新版本会在保存配置时生成。':
  !r.diff.ranges.length?'工作指令相同，其他配置可能有变化。':
  '当前空间有未完成的智能体编辑，请先处理草稿或保存结果。';
}
function showInstructionVersion(r,previous,focus=false){
 r.previous=previous;
 const old=previous?.prompt??'',current=r.current?.prompt??'',pair=!!(previous&&r.current);
 instructionDialog.classList.toggle('instruction-short',(r.task||r.execution||!previous)&&Math.max(old.length,current.length)<=180);
 r.index=0;r.diff=pair?messageEditRanges(old,current):{ranges:[]};
 const count=r.diff.ranges.length;
 for(const button of $$('[data-instruction-revision]',instructionDialog)){
  const selected=Number(button.dataset.instructionRevision)===previous?.revision;
  button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;
  if(selected){
   r.panel.setAttribute('aria-labelledby',button.id);
   if(focus)button.focus();
  }
 }
 $('#instruction-before-label').textContent=previous?(r.execution?'执行时 ':r.source?'来源指令 ':r.task?'原选 ':'旧版 ')+instructionVersionLabel(previous):'';
 $('#instruction-after-label').textContent=r.current?(r.execution?'目录 ':r.source?'本次指令 ':'当前 ')+instructionVersionLabel(r.current):'';
 $('#instruction-before-text').closest('section').hidden=!previous;
 $('#instruction-after-text').closest('section').hidden=!r.current;
 $('#instruction-controls').hidden=!pair;
 $('[data-instruction-copy="before"]').setAttribute('aria-label',r.execution?'复制执行时指令':r.source?'复制来源指令':'复制旧版指令');
 $('[data-instruction-copy="after"]').setAttribute('aria-label',r.execution?'复制目录指令':r.source?'复制本次指令':'复制当前指令');
 $('#instruction-previous').hidden=$('#instruction-next').hidden=count<2;
 $('#instruction-empty').hidden=!!previous;
 $('#instruction-empty').textContent=previous?'':r.execution?'本次运行没有完整的配置快照，无法核对当时的工作指令。':r.source?'来源运行未保留完整的智能体配置，无法核对原指令。':r.task?
  '没有保留 v'+r.revision+' 的工作指令，仅显示当前版本。':
  r.current.revision===1?'这是第一个版本。下次保存后，可在这里对比旧指令。':'没有可对比的旧指令。启用历史记录前被覆盖的内容无法找回。';
 for(const side of ['before','after']){
  const field=$('#instruction-'+side+'-text');
  field.replaceChildren();field.scrollTop=0;field.followMark=false;
  fillMessageHistoryField(field,side==='before'?old:current,r.diff.ranges,side);
 }
 if(count)moveMessageDifference(r,0);
 else $('#instruction-position').textContent='两版工作指令相同';
 watchMessageMarks(r,()=>instructionActive(r));
 updateInstructionAction(r);
}
function appendInstructionRows(items){
 for(const row of items){
  const button=document.createElement('button'),date=document.createElement('time');
  button.type='button';button.id='instruction-revision-'+row.revision;
  button.setAttribute('role','tab');button.setAttribute('aria-controls','instruction-panel');
  button.setAttribute('aria-selected','false');button.tabIndex=-1;
  button.dataset.instructionRevision=String(row.revision);
  date.textContent=time(row.updated_at);
  button.append(instructionVersionLabel(row),date);
  $('#instruction-versions').append(button);
 }
}
function instructionPageValid(r,page,before){
 const version=n=>Number.isSafeInteger(n)&&n>0;
 const valid=row=>version(row?.revision)&&typeof row.prompt==='string'&&typeof row.archived==='boolean'&&Number.isFinite(row.updated_at);
 if(page?.agent_id!==r.id||!valid(page.current)||!Array.isArray(page.items)||page.items.length>10)return false;
 let limit=before||page.current.revision;
 for(const row of page.items){
  if(!valid(row)||row.revision>=limit)return false;
  limit=row.revision;
 }
 if(page.next_before!==null&&(!page.items.length||page.next_before!==limit))return false;
 return page.target===null||valid(page.target)&&page.target.revision===r.revision&&page.target.revision<page.current.revision;
}
async function readInstructionPage(r,more=false){
 if(!instructionActive(r)||r.loading||more&&!r.next)return;
 const cursor=more?r.next:null;
 r.loading=true;
 instructionNotice(r.execution?'正在核对执行配置…':r.source?'正在读取来源任务的执行配置…':more?'正在读取更早版本…':'正在读取工作指令…');
 $('#instruction-more').setAttribute('aria-busy','true');
 try{
  const query=cursor?'?before='+cursor:r.task?'?revision='+r.revision:'';
  const path=r.source?'/api/runs/'+encodeURIComponent(r.source.run_id)+(r.execution?'/agent-comparison':'/source-agent'):'/api/agents/'+encodeURIComponent(r.id)+'/instruction-history'+query;
  const page=await api(path,undefined,15000,true,
   {workspace:r.workspace,requireSession:true,signal:r.abort.signal});
  if(!instructionActive(r))return;
  if(r.execution){showRunAgentComparison(r,page);return;}
  if(r.source){showTaskSourceComparison(r,page);return;}
  if(!instructionPageValid(r,page,cursor))throw Error('返回的版本信息不完整');
  if(more&&(r.current.revision!==page.current.revision||r.current.prompt!==page.current.prompt)){
   r.retryMore=false;
   instructionNotice('当前配置已变化。请重新读取后继续对比。',true);
   $('#instruction-use').hidden=$('#instruction-more').hidden=true;
   r.stale=true;updateInstructionAction(r);$('#instruction-retry').focus();
   return;
  }
  instructionNotice(r.notice);r.notice='';
  const rows=r.task?[]:page.items;
  if(!more){
   r.stale=false;r.current=page.current;r.items=[];
   $('#instruction-versions').replaceChildren();
   $('#instruction-list').scrollTop=0;
   $('#instruction-list').hidden=!rows.length;
   if(rows.length)r.panel.setAttribute('role','tabpanel');
   else{r.panel.removeAttribute('role');r.panel.removeAttribute('aria-labelledby');}
   $('#instruction-body').hidden=$('#instruction-footer').hidden=false;
  }
  r.next=page.next_before;
  $('#instruction-more').hidden=r.task||!r.next;
  r.items.push(...rows);
  appendInstructionRows(rows);
  const selected=r.task?page.target:rows[0];
  if(!more||selected)showInstructionVersion(r,selected,!!rows.length);
  if(!selected||r.task)$('#instruction-close').focus({preventScroll:true});
 }catch(error){
  if(!instructionActive(r))return;
  r.retryMore=more;
  const unavailable=r.execution?'当前工作空间无法读取这次运行。':'当前工作空间无法读取这项来源任务。';
  instructionNotice('读取失败。'+(r.source&&error.status===404?unavailable:pageReadMessage(error)),true);
  $('#instruction-retry').focus();
 }finally{
  r.loading=false;
  if(instructionHistory===r){
   $('#instruction-more').removeAttribute('aria-busy');
   if(!instructionActive(r))closeInstructionHistory(false);
  }
 }
}
function openInstructionHistory(task,notice=''){
 const original=task?taskAgentFields():{agent_id:state.selected};
 const agent=state.agents?.find(a=>a.id===original.agent_id);
 if(!agent||instructionHistory||task&&(!$('#create-dialog').open||!original.agent_revision))return;
 startInstructionReview({task,id:agent.id,revision:original.agent_revision,notice,
  trigger:task?'#task-instruction-history':'#agent-instruction-history'},task?'对比工作指令':'工作指令历史',agent.name);
}
function startInstructionReview(request,title,context){
 const r=instructionHistory={...request,workspace:state.workspaceId,scope:instructionScope(request.task),
  panel:$('#instruction-panel'),abort:new AbortController()};
 $('#instruction-context').textContent=context;
 $('#instruction-title').textContent=title;
 r.panel.removeAttribute('role');r.panel.removeAttribute('aria-labelledby');
 $('#instruction-list').hidden=true;
 instructionDialog.classList.remove('instruction-short');
 $('#instruction-body').hidden=$('#instruction-footer').hidden=true;
 instructionNotice();
 instructionDialog.showModal();
 void readInstructionPage(r);
}
async function copyInstruction(r,side){
 const record=side==='before'?r.previous:r.current,selected=r.previous;
 if(!record)return;
 let message;
 try{await navigator.clipboard.writeText(record.prompt);message='已复制 v'+record.revision+' 工作指令';}
 catch{message='复制失败，请选中指令原文后手动复制。';}
 if(instructionActive(r)&&selected===r.previous)toast(message);
}
function useInstruction(r){
 if(r.stale||!instructionCanUse(r)){updateInstructionAction(r);return;}
 if(agentManagementWriteBusy()){toast('配置正在处理，请稍候。');return;}
 const returnTarget=captureTaskDialogReturn($('#agent-instruction-history'));
 closeInstructionHistory();
 void openAgent(r.id,false,null,'runtime',null,returnTarget,null,{previous:r.previous,current:r.current});
}
document.addEventListener('click',event=>{
 if(event.target.closest('#task-source-compare'))openTaskSourceComparison();
 if(event.target.closest('#agent-instruction-history'))openInstructionHistory(false);
 if(event.target.closest('#task-instruction-history'))openInstructionHistory(true);
});
instructionDialog.addEventListener('click',event=>{
 const r=instructionHistory,button=event.target.closest('button');
 if(!button)return;
 if(!instructionActive(r)){closeInstructionHistory(false);return;}
 if(button.dataset.instructionRevision)showInstructionVersion(r,r.items.find(row=>row.revision===Number(button.dataset.instructionRevision)),true);
 if(button.dataset.instructionCopy)void copyInstruction(r,button.dataset.instructionCopy);
 switch(button.id){
  case 'instruction-close':closeInstructionHistory();break;
  case 'instruction-next':moveMessageDifference(r,1);break;
  case 'instruction-previous':moveMessageDifference(r,-1);break;
  case 'instruction-retry':void readInstructionPage(r,r.retryMore);break;
  case 'instruction-more':void readInstructionPage(r,true);break;
  case 'instruction-use':useInstruction(r);break;
  case 'instruction-fork':if(r.execution)forkRunAgent(r);break;
  case 'instruction-expand-config':if(r.source)expandTaskSourceConfig(r);break;
 }
});
$('#instruction-versions').addEventListener('keydown',event=>{
 const r=instructionHistory;
 if(!instructionActive(r)||event.isComposing||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
 event.preventDefault();
 const n=r.items.length,i=r.items.indexOf(r.previous);
 const index=event.key==='Home'?0:event.key==='End'?n-1:(i+(event.key==='ArrowDown'?1:-1)+n)%n;
 showInstructionVersion(r,r.items[index],true);
});
instructionDialog.addEventListener('cancel',event=>{event.preventDefault();closeInstructionHistory();});
instructionDialog.addEventListener('close',()=>{if(!instructionDialog.open)closeInstructionHistory();});
$('#create-dialog').addEventListener('close',()=>{if(instructionHistory?.task&&!$('#create-dialog').open)closeInstructionHistory(false);});
for(const event of ['pagehide','hashchange'])window.addEventListener(event,()=>closeInstructionHistory(false));
