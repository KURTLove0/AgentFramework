'use strict';

// The thread panel refers to the first run. The inspector may be showing a
// different turn, even while the last turn is still being executed.
function openRunAgentComparison(button){
 if(instructionHistory)return;
 const inspector=button.closest('#task-chat-run-dialog')?runInspector:null;
 if(inspector&&(inspector.loading||!runInspectorCurrent(inspector)))return;
 const run=(inspector?inspector.detail:state.detail)?.run;
 const profile=run?.snapshot?.agent_profile;
 if(!profile||run.run_id!==button.dataset.runAgentComparison||!taskSubmissionIdentifier(run.run_id))return;
 const context=run.task?.conversation_context;
 const root=inspector?(inspector.scope.task||context?.task_id||run.run_id):state.detail.conversation?.id;
 if(!root||!inspector&&root!==run.run_id)return;
 const source={run_id:run.run_id,task_id:root,number:inspector?.turn||context?.turn,
  agent_id:profile.id,agent_revision:profile.revision};
 const {id,revision,name,prompt,runtime,model,processing_domain:domain,definition}=profile;
 const review={source,execution:true,task:false,inspector,trigger:'#'+button.id,
  frozen:{id,revision,name,prompt,runtime,model,domain_pack_ref:definition?.domain_pack_ref||'',
   processing_domain:domain?{id:domain.id,name:domain.name,revision:domain.revision}:null},
  returnTo:inspector?null:captureTaskDialogReturn(button)};
 startInstructionReview(review,'核对执行配置',profile.name||'本次运行');
 const active=instructionHistory;
 if(inspector)inspector.dialog.addEventListener('close',()=>{
  if(instructionHistory===active&&!runInspectorCurrent(inspector))closeInstructionHistory(false);
 },{once:true,signal:active.abort.signal});
}
function sameRunAgentConfig(left,right){
 return ['id','revision','name','prompt','runtime','model','domain_pack_ref'].every(k=>left[k]===right[k])&&
  ['id','name','revision'].every(k=>left.processing_domain?.[k]===right.processing_domain?.[k]);
}
function validRunAgentComparison(r,page){
 if(!validTaskSourceComparison(r.source,page))return false;
 const {agent,current}=page;
 if(agent&&!sameRunAgentConfig(agent,r.frozen))return false;
 if(current===null)return true;
 if(!agent||!validTaskSourceAgent(current)||typeof current.archived!=='boolean'||
    current.id!==agent.id||current.revision<agent.revision)return false;
 return current.revision>agent.revision||sameRunAgentConfig(current,agent);
}
function showRunAgentComparison(r,page){
 if(!validRunAgentComparison(r,page))throw Error('执行配置与所选运行不匹配，请重新读取。');
 const {agent,current,title,number}=page;
 r.current=current;
 instructionNotice();
 $('#instruction-context').textContent=(number?'第 '+number+' 轮 · ':'')+title;
 $('#instruction-body').hidden=$('#instruction-footer').hidden=false;
 renderTaskSourceConfig(r,agent,current);
 showInstructionVersion(r,agent);
 $('#instruction-close').focus({preventScroll:true});
}
function updateRunAgentFork(r){
 const blocked=r.previous&&(state.domainManagementReturn||readAgentDraft());
 $('#instruction-fork').hidden=!r.previous||!!blocked;
 $('#instruction-note').textContent=!r.previous?'未查询目录。':blocked?
  '请先处理未完成的智能体草稿或保存结果。':r.sourceNote+'新建时只沿用指令，默认模拟运行。';
}
function forkRunAgent(r){
 updateRunAgentFork(r);
 if($('#instruction-fork').hidden)return;
 if(agentManagementWriteBusy()||$('#agent-dialog').open){toast('配置正在处理，请稍候。');return;}
 const {name,revision,prompt}=r.previous;
 closeInstructionHistory();
 // Start from the regular blank general-assistant form. Old role definitions,
 // domain bindings and tools must never be loaded into the new configuration.
 const restore=r.inspector?null:captureTaskDialogReturn($(r.trigger));
 void openAgent(null,false,'mock','identity',null,restore,null,{fromRun:true,previous:{name,revision,prompt}});
}
function runAgentSuggestedName(agent){
 const suffix=' · v'+agent.revision+' 指令';
 const max=$('#agent-name').maxLength-suffix.length;
 const prefix=agent.name.slice(0,max).replace(/[\uD800-\uDBFF]$/,'').trimEnd();
 return prefix+suffix;
}
document.addEventListener('click',event=>{
 const button=event.target.closest('[data-run-agent-comparison]');
 if(button)openRunAgentComparison(button);
});
