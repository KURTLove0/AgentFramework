'use strict';

// UI-only journeys. Drafts live in this page and never grant or execute actions.
const taskJourney = {step:0, initial:'', saving:false, opening:false, returnToTask:false, workspace:null,serverRevision:0,draftDirty:false,draftSaving:false,draftTimer:null,sourceRun:null,ownsDraft:false};
const taskSteps = ['task-purpose','task-execution','task-permissions'];
const taskStepNames = ['任务与范围','执行方式','审查与许可'];

function updateCompactTask(){
 const agent=selectedTaskAgent(),info=$('#task-agent-info');if(!info)return;
 const available=(state.agents||[]).some(a=>!a.archived),configure=$('#task-agent-configure');
 info.textContent=agent?`${agent.description?agent.description+' · ':''}${agentRuntimeLabel(agent.runtime)}${agent.runtime==='mock'?'':' · '+(agent.model||'未配置模型')} · v${agent.revision}`:available?'选择已配置的智能体，沿用它的执行方式。':'先创建一个智能体，再开始任务。已填写的目标会保留，配置后可返回继续。';
 if(configure){configure.textContent=!available?'创建智能体':agent?'查看或调整智能体':'创建或配置智能体';configure.className=!available?'button secondary':'text-button';}
 const label=$('#task-start-label');if(label)label.textContent=taskJourney.saving?'正在创建…':'开始任务';
 $('#create-title').textContent=taskJourney.sourceRun?'基于任务新建':'新建任务';
 if(typeof renderTaskSource==='function')renderTaskSource();
 if(typeof refreshFormControls==='function')refreshFormControls();
}
function compactTaskFields(){
 const agent=selectedTaskAgent(),payload={goal:$('#task-goal').value.trim(),agent_id:agent.id,agent_revision:agent.revision,...(taskJourney.sourceRun?.run_id?{source_run_id:taskJourney.sourceRun.run_id}:{}),...taskDraftCleanupFields()};
 return payload;
}
function compactTaskPayload(){
 const payload=compactTaskFields();if(typeof taskSubmissionPayload==='function')return taskSubmissionPayload(payload);
 const {clear_draft,draft_revision,...identity}=payload,key=JSON.stringify(identity);if(taskJourney.submitKey!==key){taskJourney.submitKey=key;taskJourney.requestId=crypto.randomUUID();}
 return {...payload,request_id:taskJourney.requestId};
}

function taskDraftCleanupFields(){return taskJourney.ownsDraft?{clear_draft:true,draft_revision:taskJourney.serverRevision}:{clear_draft:false};}
function applyTaskDraftReceipt(saved,workspace){
 if(workspace!==state.workspaceId||!saved||!Number.isInteger(saved.revision)||saved.revision<(state.savedTaskDraft?.revision||0))return false;
 state.savedTaskDraft=saved;return true;
}
function renderTaskDraftStatus(){
 const target=$('#task-draft-status');if(!target)return;
 const issue=taskJourney.draftIssue,progress=$('#task-draft-progress'),busy=taskJourney.draftSaving;
 const label=taskJourney.saving?'正在创建任务，请稍候…':busy?(taskJourney.draftReading?'正在读取保存的草稿…':'正在保存草稿…'):issue?'请核对草稿，本页输入保留。':taskJourney.draftDirty||taskHasChanges()?'等待保存草稿…':taskJourney.ownsDraft?'草稿已保存':'填写时自动保存草稿';
 if(progress){if(progress.textContent!==label)progress.textContent=label;progress.dataset.state=taskJourney.saving?'submitting':busy?'pending':issue?'review':taskJourney.ownsDraft?'saved':'idle';}
 target.hidden=!issue;if(target.hidden)return;
 const latest=issue.latest,agent=latest?.draft&&(state.agents||[]).find(item=>item.id===latest.draft.agent_id),existing=issue.kind==='existing';
 const active=document.activeElement,focus=target.contains?.(active)?active.id:null;
 const reading=$$('[data-task-draft-reading]',target).map(el=>({key:el.dataset.taskDraftReading,text:el.textContent,open:el.open,top:el.scrollTop,left:el.scrollLeft}));
 const html=`<p><strong>${existing?'已有保存的任务设置':issue.kind==='conflict'?'设置草稿已在其他页面变化':'设置草稿暂未保存'}</strong></p><p>${esc(issue.message)}${existing?'':' 本页输入保留，可以继续编辑或创建任务。'}</p>${latest?`<details data-task-draft-reading="saved" ${existing?'':'open'}><summary id="task-draft-saved-summary">已保存的版本 · ${latest.revision}</summary><div id="task-draft-comparison" class="task-draft-comparison" data-task-draft-reading="comparison" tabindex="0" role="region" aria-labelledby="task-draft-saved-summary"><p>${esc(latest.draft?.goal||'当前没有保存的草稿。')}</p>${latest.draft?`<p>执行智能体：${esc(agent?.name||latest.draft.agent_id||'尚未选择')}</p>`:''}</div></details>`:''}<div class="toolbar">${latest?`<button id="task-draft-save" type="button" class="button secondary" data-task-draft-save>${existing?'用本页设置替换草稿':'保留本页设置并保存'}</button>${latest.draft?'<button id="task-draft-restore" type="button" class="text-button" data-task-draft-restore>使用已保存设置</button>':''}`:''}<button id="task-draft-read" type="button" class="text-button" data-task-draft-review>${latest?'重新读取保存版本':'查看已保存版本'}</button></div>`;
 if(target.dataset.content!==html){
  target.innerHTML=html;target.dataset.content=html;
  for(const saved of reading){const el=$$('[data-task-draft-reading]',target).find(el=>el.dataset.taskDraftReading===saved.key);if(el?.textContent===saved.text){if(saved.open!==undefined)el.open=saved.open;el.scrollTop=saved.top;el.scrollLeft=saved.left;}}
  if(focus){const control=$('#'+focus);if(control&&target.contains(control))control.focus({preventScroll:true});}
 }
 for(const button of $$('button',target)){if(busy)button.setAttribute('aria-disabled','true');else button.removeAttribute('aria-disabled');}
 const review=$('#task-draft-read');if(review){review.textContent=taskJourney.draftReading?'正在读取…':latest?'重新读取保存版本':'查看已保存版本';if(taskJourney.draftReading)review.setAttribute('aria-busy','true');else review.removeAttribute('aria-busy');}
}
async function reviewTaskDraft(){
 if(taskJourney.draftSaving||taskJourney.saving||taskJourney.draftDiscarding)return;
 const workspace=taskJourney.workspace;taskJourney.draftSaving=true;taskJourney.draftReading=true;renderTaskDraftStatus();
 try{
  const saved=await api('/api/task-draft',undefined,15000,true,{workspace,payload:undefined});
  if(workspace!==state.workspaceId||workspace!==taskJourney.workspace)return;
  applyTaskDraftReceipt(saved,workspace);taskJourney.draftIssue={kind:'conflict',message:'请核对保存的版本，再选择保留哪份设置。',latest:saved};
 }catch(error){if(workspace===state.workspaceId)taskJourney.draftIssue={kind:'error',message:error.message};}
 finally{taskJourney.draftSaving=false;taskJourney.draftReading=false;renderTaskDraftStatus();}
}
async function resolveTaskDraft(useSaved){
 const latest=taskJourney.draftIssue?.latest;if(!latest||taskJourney.draftSaving||taskJourney.saving)return;
 const origin=document.activeElement,restoreFocus=$('#task-draft-status')?.contains?.(origin);taskJourney.serverRevision=latest.revision;taskJourney.draftIssue=null;
 if(useSaved){applyTaskDraft(latest.draft);setTaskStep(latest.draft.step||0,false);clearTimeout(taskJourney.draftTimer);taskJourney.initial=taskFormSnapshot();taskJourney.draftDirty=false;renderTaskDraftStatus();$('#task-goal')?.focus();}
 else{taskJourney.draftDirty=true;await saveTaskDraft();if(restoreFocus&&(document.activeElement===document.body||document.activeElement===origin))(taskJourney.draftIssue?$('#task-draft-read'):$('#task-goal'))?.focus({preventScroll:true});}
 if(typeof captureTaskSubmissionEditing==='function')captureTaskSubmissionEditing();
}

function taskFormSnapshot(){
  return JSON.stringify([...$('#create-form').elements].filter(field=>field.name&&field.type!=='submit').map(field=>[field.name,field.type==='checkbox'?field.checked:field.value]));
}
function taskHasChanges(){return !!taskJourney.initial&&taskFormSnapshot()!==taskJourney.initial;}
function taskInvalidField(section){
  return [...section.querySelectorAll('input,select,textarea')].find(field=>!field.disabled&&(!field.validity.valid||(field.name==='goal'&&!field.value.trim())));
}
function taskFieldStep(field){return Math.max(0,taskSteps.indexOf(field.closest('.task-setup-section')?.id));}
function clearTaskFieldErrors(){
 for(const field of $$('#create-form input,#create-form select,#create-form textarea')){
  if(typeof clearFieldInlineError==='function')clearFieldInlineError(field);
  field.removeAttribute('aria-invalid');
 }
 if(taskJourney.fieldError)$('#create-error').hidden=true;
 taskJourney.fieldError=null;
}
function taskFieldErrorMessage(field){
 if(field.id==='task-goal'&&!field.value.trim())return '请填写任务目标，说明希望完成的事情。';
 if(field.id==='task-agent'){
  if(!(state.agents||[]).some(a=>!a.archived))return '当前没有可用的智能体，请先创建一个。任务目标会保留。';
  if(field.value&&(!selectedTaskAgent()||selectedTaskAgent().archived||field.selectedOptions?.[0]?.disabled))return '原智能体已不可用，请重新选择一个执行智能体。';
  return '请选择一个执行智能体。';
 }
 return field.validationMessage||'请补全此项后继续。';
}
function showTaskFieldError(field){
  const section=field.closest('.task-setup-section'),message=taskFieldErrorMessage(field);taskJourney.fieldError=field;
  setTaskStep(section?taskSteps.indexOf(section.id):2,false);
  const details=field.closest('details');if(details)details.open=true;
  field.setAttribute('aria-invalid','true');if(typeof setFieldInlineError==='function')setFieldInlineError(field,message);
  const error=$('#create-error');error.textContent=message;error.hidden=false;
  const configure=field.id==='task-agent'&&!(state.agents||[]).some(a=>!a.archived)&&$('#task-agent-configure');
  if(configure){configure.focus({preventScroll:true});configure.scrollIntoView({block:'nearest',behavior:'instant'});}
  else if(typeof focusFormControl==='function')focusFormControl(field);else{field.focus({preventScroll:true});field.scrollIntoView({block:'nearest',behavior:'instant'});}
}
function setTaskStep(index,validate=true){
  if($('#create-form').dataset?.simple==='true'){taskJourney.step=0;updateCompactTask();return true;}
  if(taskJourney.saving)return false;
  index=Math.max(0,Math.min(taskSteps.length-1,index));
  if(validate&&index>taskJourney.step){
    for(let n=0;n<index;n++){const invalid=taskInvalidField($('#'+taskSteps[n]));if(invalid){showTaskFieldError(invalid);return false;}}
  }
  const changed=taskJourney.step!==index;taskJourney.step=index;
  taskSteps.forEach((id,n)=>{$('#'+id).hidden=n!==index;});
  $$('[data-task-section]').forEach((button,n)=>{button.classList.toggle('active',n===index);button.classList.toggle('complete',n<index);button.setAttribute('aria-current',n===index?'step':'false');button.setAttribute('aria-label',`${n+1} · ${taskStepNames[n]}${n===index?'，当前步骤':n<index?'，已查看':''}`);});
  $('#task-budget').hidden=index!==2;$('#task-review').hidden=index!==2;
  $('#task-back').hidden=index===0;$('#task-next').hidden=index===2;
  $('#task-submit-actions').hidden=index!==2;
  $('#task-next').textContent=index===0?'下一步：执行方式':'下一步：审查许可';
  $('#task-step-status').textContent=`第 ${index+1} / 3 步 · ${taskStepNames[index]}`;
  $('#task-progress-fill').style.transform=`scaleX(${(index+1)/3})`;
  $('.task-progress').setAttribute('aria-valuenow',String(index+1));$('#task-intro').hidden=index!==0;
  $('#create-error').hidden=true;updateTaskReview();if(typeof refreshFormControls==='function')refreshFormControls();
  if(changed){const section=$('#'+taskSteps[index]);section.focus({preventScroll:true});section.scrollIntoView({block:'nearest',behavior:'instant'});scheduleTaskDraftSave();}
  return true;
}
function updateTaskReview(){
  if($('#create-form').dataset?.simple==='true')return updateCompactTask();
  const form=$('#create-form'),agent=selectedTaskAgent(),readOnly=form.domain_pack_ref.value==='knowledge-answer@1.0.0';
  const provider=state.runtimeConfig?.providers.find(p=>p.id===form.planner.value);
  const model=agent?.model||state.runtimeConfig?.settings.profiles[form.planner.value]?.model;
  const source=taskJourney.sourceRun;
  $('#task-review-body').innerHTML=`<dl class="task-review-grid">${fact('任务类型',readOnly?'知识问答 · 只读':'变更评估并创建草稿')}${fact('执行 Agent',agent?agent.name+' · v'+agent.revision:'系统内置 Agent')}${fact('运行时',(provider?.name||form.planner.value)+(form.planner.value==='mock'?'':' · '+(model||'未配置模型')))}${fact('任务范围',readOnly?state.meta?.workspace.name:form.change_id.value+' · test')}${fact('写入授权',readOnly?'只读，零业务写入':form.grant.checked?'由你授予本次范围内写入':'尚未授权，将停在具体写入提案')}${fact('运行预算',form.max_steps.value+' 步 / '+form.max_wall_seconds.value+' 秒')}${source?fact('来源运行',source.run_id+' · 创建新任务，原记录不变'):''}${source?.agent_revision&&agent?fact('Agent 版本变化','原运行 v'+source.agent_revision+' → 新任务 v'+agent.revision):''}</dl><p class="task-review-goal">${esc(form.goal.value||'尚未填写任务说明')}</p>`;
  $('#task-review-note').textContent=readOnly?'只读取任务范围内的已发布知识，完成后核对引用与来源。':'创建后保留执行轨迹。恢复时先核对已有写入，避免重复创建。';
  renderTaskReadiness();
}
function taskReadiness(){
  const form=$('#create-form'),agent=selectedTaskAgent(),provider=state.runtimeConfig?.providers.find(p=>p.id===form.planner.value),items=[];
  const readOnly=form.domain_pack_ref.value==='knowledge-answer@1.0.0',live=form.planner.value!=='mock';
  const model=agent?.model||state.runtimeConfig?.settings.profiles[form.planner.value]?.model;
  if(agent?.archived)items.push({status:'error',text:'所选 Agent 已归档，请返回第一步重新选择。'});
  if(!provider)items.push({status:'error',text:'运行时配置不可用，请重新读取。'});
  else if(!provider.installed)items.push({status:'error',text:provider.name+' 尚未安装，请先完成本机配置。'});
  else items.push({status:'pass',text:provider.name+(form.planner.value==='mock'?' 可使用内置规划器。':' 已发现本机命令。')});
  if(live&&!model)items.push({status:'error',text:'尚未配置模型，请前往运行时或 Agent 配置。'});
  if(live)items.push({status:'pending',text:'账号登录与模型权限将在实际执行时确认。'});
  const reads=agent?.definition?.native_read_refs||[],contracts=state.meta?.capability_contracts||{};
  if(reads.some(ref=>!contracts[ref]))items.push({status:'error',text:'部分受控读取能力已不可用，请检查 Agent 配置。'});
  if(readOnly){
    const hub=state.taskKnowledge;
    if(state.taskKnowledgeError)items.push({status:'error',text:'暂时无法核对知识来源：'+state.taskKnowledgeError});
    else if(!hub)items.push({status:'pending',text:'知识来源将在执行时再次核对。'});
    else{
      const now=Date.now()/1000,assets=[...(hub.knowledge||[]),...(hub.memory?.preferences||[]),...(hub.memory?.notes||[]),...(hub.experience||[]),...(hub.capability_methods||[])];
      const available=assets.filter(a=>a.status==='PUBLISHED'&&(a.effective_at||0)<=now&&(a.effective_until||Infinity)>now);
      if(available.length)items.push({status:'pass',text:available.length+' 份已发布且当前有效的资料可用于检索。'});
      else items.push({status:'error',text:'当前空间没有可用的已发布资料。',action:'task-add-knowledge',actionLabel:'先添加资料'});
    }
  }
  if(!items.length)items.push({status:'pass',text:'任务配置可提交，执行时仍会独立检查权限与证据。'});
  return {items,ready:!items.some(item=>item.status==='error')};
}
function renderTaskReadiness(){
  if($('#create-form').dataset?.simple==='true')return updateCompactTask();
  const container=$('#task-readiness-body');if(!container)return;
  const result=taskReadiness();taskJourney.readiness=result;
  container.innerHTML=`<ul class="readiness-list">${result.items.map(item=>`<li class="${item.status}">${icon(item.status==='pass'?'check':item.status==='error'?'alert':'clock')}<span>${esc(item.text)}</span>${item.action?`<button type="button" class="text-button" data-action="${item.action}">${esc(item.actionLabel)}</button>`:''}</li>`).join('')}</ul>`;
  const start=$('#task-submit-actions button[value="start"]');if(start)start.disabled=!result.ready||taskJourney.saving;
  const save=$('#task-submit-actions button[value="save"]');if(save)save.textContent=result.ready?'保存待启动':'保存设置草稿';
}
function taskSubmitGate(event){
  if(typeof taskSubmissionBlocked==='function'&&taskSubmissionBlocked()){toast('请先在提交结果中核对或重试。');$('#task-submission-status')?.scrollIntoView?.({block:'nearest'});return false;}
  if(taskJourney.draftSaving||taskJourney.draftDiscarding){toast('正在处理设置草稿，请稍候再创建任务。');return false;}
  if(taskJourney.saving||state.composing||event?.isComposing||event?.keyCode===229)return false;
  if($('#create-form').dataset?.simple==='true'){const invalid=taskInvalidField($('#create-form'));if(invalid){showTaskFieldError(invalid);return false;}if(!selectedTaskAgent()||selectedTaskAgent().archived||$('#task-agent').selectedOptions?.[0]?.disabled){showTaskFieldError($('#task-agent'));return false;}taskJourney.saving=true;$('#create-form').setAttribute('aria-busy','true');return true;}
  if(taskJourney.step<2){setTaskStep(taskJourney.step+1);return false;}
  const readiness=taskReadiness();
  if(!readiness.ready&&event?.submitter?.value==='save'){
    taskJourney.draftDirty=true;
    saveTaskDraft().then(saved=>{if(saved){taskJourney.returnToTask=false;$('#create-dialog').close();state.fingerprint='';render();toast('设置草稿已保存，可稍后继续');}});
    return false;
  }
  if(!readiness.ready){renderTaskReadiness();const error=$('#create-error');error.textContent='请先处理运行准备检查中的问题，或保存设置草稿后离开。';error.hidden=false;error.focus();return false;}
  const invalid=taskInvalidField($('#create-form'));if(invalid){showTaskFieldError(invalid);return false;}
  taskJourney.saving=true;$('#create-form').setAttribute('aria-busy','true');$('#task-step-status').textContent='正在创建任务，请稍候…';return true;
}
function freezeTaskForm(frozen){
  if(frozen){taskJourney.disabledFields=$$('#create-form input,#create-form select,#create-form textarea').map(field=>[field,field.disabled,field.readOnly]);taskJourney.disabledFields.forEach(([field])=>{if(field.id==='task-goal')field.readOnly=true;else field.disabled=true;});}
  else{(taskJourney.disabledFields||[]).forEach(([field,disabled,readOnly])=>{field.disabled=disabled;if(readOnly!==undefined)field.readOnly=readOnly;});taskJourney.disabledFields=null;}
}
function taskSubmissionFinished(saved,draftReceipt){
  freezeTaskForm(false);taskJourney.saving=false;$('#create-form').removeAttribute('aria-busy');if($('#task-step-status'))$('#task-step-status').textContent=`第 ${taskJourney.step+1} / 3 步 · ${taskStepNames[taskJourney.step]}`;
  if(saved){if(typeof clearTaskSubmission==='function')clearTaskSubmission();applyTaskDraftReceipt(draftReceipt,taskJourney.workspace);clearTimeout(taskJourney.draftTimer);taskJourney.initial='';taskJourney.returnToTask=false;taskJourney.serverRevision=state.savedTaskDraft?.revision||0;taskJourney.draftDirty=false;taskJourney.sourceRun=null;taskJourney.ownsDraft=false;taskJourney.draftIssue=null;}
  renderTaskDraftStatus();
  renderTaskReadiness();
}
function taskDraftPayload(){
  const form=$('#create-form');
  return {domain_pack_ref:form.domain_pack_ref.value,goal:form.goal.value,change_id:form.change_id.disabled?'':form.change_id.value,
    agent_id:form.agent_id.value,planner:form.planner.value,max_steps:Number(form.max_steps.value),max_wall_seconds:Number(form.max_wall_seconds.value),
    step:taskJourney.step,...(taskJourney.sourceRun?.run_id?{source_run_id:taskJourney.sourceRun.run_id}:{})};
}
async function saveTaskDraft(){
  if(taskJourney.draftSaving||taskJourney.draftDiscarding||taskJourney.saving||taskJourney.draftIssue||!taskJourney.initial||(!taskJourney.draftDirty&&!taskHasChanges()))return;
  taskJourney.draftSaving=true;
  const workspace=taskJourney.workspace;renderTaskDraftStatus();
  try{
    while(taskJourney.draftDirty||taskHasChanges()){
      taskJourney.draftDirty=false;
      const draft=taskDraftPayload(),snapshot=taskFormSnapshot();
      const data={revision:taskJourney.serverRevision,draft};
      const saved=await api('/api/task-draft',data,15000,true,{workspace,payload:JSON.stringify(data)});
      if(workspace!==state.workspaceId)throw Error('工作空间已切换，本次草稿未保存。');
      taskJourney.serverRevision=saved.revision;applyTaskDraftReceipt(saved,workspace);taskJourney.ownsDraft=true;taskJourney.initial=snapshot;
      if(!taskHasChanges())break;
    }
    return true;
  }catch(error){
    if(workspace===state.workspaceId)taskJourney.draftIssue={kind:error.status===409?'conflict':'error',message:error.message};
    return false;
  }finally{taskJourney.draftSaving=false;renderTaskDraftStatus();}
}
function scheduleTaskDraftSave(){
  if(!taskJourney.initial)return;
  taskJourney.draftDirty=true;clearTimeout(taskJourney.draftTimer);
  renderTaskDraftStatus();
  if(typeof setTimeout==='function')taskJourney.draftTimer=setTimeout(saveTaskDraft,450);
}
function applyTaskDraft(draft){
  taskJourney.ownsDraft=true;
  const form=$('#create-form');
  clearTaskFieldErrors();
  if(draft.domain_pack_ref)form.domain_pack_ref.value=draft.domain_pack_ref;
  form.agent_id.value=state.agents.some(a=>a.id===draft.agent_id&&!a.archived)?draft.agent_id||'':'';
  updateTaskAgent();
  if(!form.agent_id.value&&draft.planner)form.planner.value=draft.planner;
  form.goal.value=draft.goal||'';form.change_id.value=draft.change_id||form.change_id.value;
  form.max_steps.value=draft.max_steps||24;form.max_wall_seconds.value=draft.max_wall_seconds||120;
  taskJourney.sourceRun=draft.source_run_id?{run_id:draft.source_run_id}:null;
  updateTaskDomain();updateForm();updateTaskReview();
}
function draftResumeBanner(){
  const saved=state.savedTaskDraft,draft=saved?.draft;
  if(!draft||$('#create-dialog')?.open)return '';
  return `<section class="journey-return draft-resume" aria-label="继续未提交的任务设置"><span>${icon('file')}<span><strong>继续上次任务设置</strong><small>${esc(draft.goal||'尚未填写任务目标')} · 保存于 ${time(saved.updated_at,true)}</small></span></span><div class="toolbar"><button class="button secondary" data-action="discard-saved-draft">放弃草稿</button><button class="button primary" data-action="resume-saved-draft">继续设置</button></div></section>`;
}
function discardSavedTaskDraft(){
  if(taskJourney.draftSaving||taskJourney.draftDiscarding){toast('正在处理设置草稿，请稍候。');return;}
  openTaskDraftDiscard(state.savedTaskDraft,()=>{state.fingerprint='';render();toast('任务设置草稿已放弃');});
}
function openTaskDraftDiscard(reviewed,proceed){
 const workspace=state.workspaceId,dialog=$('#confirm-dialog'),submit=$('#confirm-submit');let latest=reviewed,recheck=false;
 const describe=()=>{$('#confirm-body').innerHTML='<p>放弃本页尚未提交的设置，不影响已创建的任务。</p>'+(latest?.draft?`<p>将清除以下已保存草稿：</p><div class="task-draft-comparison">${esc(latest.draft.goal||'尚未填写任务目标')}</div>`:'<p>当前没有需要清除的已保存草稿。</p>');};
 $('#confirm-title').textContent='放弃任务设置草稿？';describe();$('#confirm-error').hidden=true;submit.disabled=false;submit.className='button danger';submit.textContent='放弃草稿';
 submit.onclick=async()=>{
  if(taskJourney.draftDiscarding)return;taskJourney.draftDiscarding=true;submit.disabled=true;submit.setAttribute('aria-busy','true');submit.textContent=recheck?'正在检查…':'正在放弃…';
  try{
   if(workspace!==state.workspaceId)throw Error('工作空间已切换，请返回原空间重新核对。');
   if(recheck){latest=await api('/api/task-draft',undefined,15000,true,{workspace,payload:undefined});applyTaskDraftReceipt(latest,workspace);describe();recheck=false;$('#confirm-error').hidden=true;return;}
   if(latest){const data={revision:latest.revision},saved=await api('/api/task-draft/discard',data,15000,true,{workspace,payload:JSON.stringify(data)});applyTaskDraftReceipt(saved,workspace);}
   if(workspace!==state.workspaceId)return;
   clearTimeout(taskJourney.draftTimer);taskJourney.initial='';taskJourney.returnToTask=false;taskJourney.sourceRun=null;taskJourney.ownsDraft=false;taskJourney.draftDirty=false;taskJourney.draftIssue=null;taskJourney.serverRevision=state.savedTaskDraft?.revision||0;
   dialog.close();proceed();
  }catch(error){recheck=error.status===409||recheck;$('#confirm-error').textContent=error.message;$('#confirm-error').hidden=false;$('#confirm-error').focus();}
  finally{taskJourney.draftDiscarding=false;submit.disabled=false;submit.removeAttribute('aria-busy');submit.textContent=recheck?'重新检查草稿':'放弃草稿';}
 };
 dialog.showModal();dialog.querySelector('[data-close]')?.focus();
}
function leaveTaskForKnowledge(){
  if(taskJourney.saving||taskJourney.submissionReviewing){toast('任务正在提交或核对，请稍候。');return;}
  taskJourney.returnToTask=true;taskJourney.workspace=state.workspaceId;saveTaskDraft();
  $('#create-dialog').close();navigate('library');
}
function beginTaskJourney(){
  if($('#task-scenario-options'))$('#task-scenario-options').open=false;
  taskJourney.workspace=state.workspaceId;taskJourney.returnToTask=false;taskJourney.saving=false;
  taskJourney.initial=taskFormSnapshot();setTaskStep(0,false);renderTaskDraftStatus();
  $('#create-dialog').showModal();if(selectedTaskAgent())$('#task-goal').focus();else if(!(state.agents||[]).some(a=>!a.archived)&&$('#task-agent-configure'))$('#task-agent-configure').focus();else if(typeof focusFormControl==='function')focusFormControl($('#task-agent'));else $('#task-domain').focus();
}
function confirmTaskDiscard(proceed=()=>$('#create-dialog').close(),discardSaved=false){
  if(taskJourney.submissionReviewing){toast('正在核对提交结果，请稍候。');return;}
  if(taskJourney.saving){toast('任务正在提交，请稍候。');return;}
  if(taskJourney.draftSaving||taskJourney.draftDiscarding){toast('正在处理设置草稿，请稍候。');return;}
  if(!taskHasChanges()&&!discardSaved){taskJourney.returnToTask=false;proceed();return;}
  const reviewed=taskJourney.ownsDraft?{...state.savedTaskDraft,revision:taskJourney.serverRevision}:null;
  openTaskDraftDiscard(reviewed,proceed);
}
function leaveTaskForConfiguration(){
  if(taskJourney.saving||taskJourney.submissionReviewing){toast('任务正在提交或核对，请稍候。');return;}
  taskJourney.returnToTask=true;taskJourney.workspace=state.workspaceId;saveTaskDraft();
  const agent=selectedTaskAgent();$('#create-dialog').close();navigate($('#create-form').dataset?.simple==='true'?'agents':agent?'agents':'runtimes');if(agent&&typeof openAgent==='function')void openAgent(agent.id);
}
function taskReturnBanner(){
  if(!taskJourney.returnToTask||taskJourney.workspace!==state.workspaceId)return '';
  if(state.view==='agents'&&state.agentSavedNotice?.workspace===state.workspaceId)return '';
  return `<section class="journey-return task-config-return" aria-label="返回任务设置"><span>${icon('file')}<span><strong>任务设置已保留</strong><small>完成配置后返回，目标已保留。</small></span></span><div class="toolbar"><button id="task-return-discard" class="button secondary" data-action="discard-task-draft">放弃设置</button><button id="task-return-open" class="button primary" data-action="return-task-draft">返回任务</button></div></section>`;
}
function syncTaskReturnBanner(focusId=null){
  const previous=$('#content .journey-return.task-config-return'),active=document.activeElement,focus=previous?.contains?.(active)?active.id:['task-return-open','task-return-discard'].includes(focusId)?focusId:null,banner=taskReturnBanner();
  if(!banner){previous?.remove();return;}
  if(!previous||previous.dataset.content!==banner){previous?.remove();$('#content').insertAdjacentHTML('afterbegin',banner);const current=$('#content .journey-return.task-config-return');if(current)current.dataset.content=banner;}
  const request=taskJourney.preparation,trigger=$('#task-return-open');
  if(trigger&&request?.trigger?.id==='task-return-open'&&taskPreparationCurrent(request)){request.trigger=trigger;if(taskJourney.opening){trigger.disabled=true;trigger.setAttribute('aria-busy','true');}}
  if(focus&&document.activeElement===document.body)$('#'+focus)?.focus({preventScroll:true});
}
async function returnToTaskDraft(button){
  if(button?.id==='task-return-open')button=$('#task-return-open')||button;
  if(taskJourney.opening)return;const request=beginTaskPreparation(button,()=>returnToTaskDraft(button)),workspace=state.workspaceId,read=url=>api(url,undefined,15000,true,{workspace,payload:undefined});
  try{
    if(taskJourney.workspace!==state.workspaceId)throw Error('该任务设置属于另一工作空间，请切回原空间后继续。');
    const form=$('#create-form'),agentId=form.agent_id.value,runtime=form.planner.value;
    const [configuration,catalog]=await Promise.all([read('/api/runtime-config'),read('/api/agents?view=catalog')]);
    if(!taskPreparationCurrent(request))return;
    state.runtimeConfig=configuration;state.agents=catalog.agents;
    updateTaskAgentOptions();updateRuntimeOptions();form.agent_id.value=state.agents.some(a=>a.id===agentId&&!a.archived)?agentId:'';
    if(!agentId)form.planner.value=runtime;updateTaskAgent();
    form.consent.checked=false;form.mcp_consent.checked=false;form.grant.checked=false;
    taskJourney.returnToTask=false;setTaskStep(agentId&&!form.agent_id.value?0:1,false);
    hideTaskPreparation(request);const dialog=$('#create-dialog'),editor=taskJourney.editorSession;dialog.showModal();
    $('#task-return-note').textContent=agentId&&!form.agent_id.value?((state.agents||[]).some(agent=>!agent.archived)?'原智能体已不可用，请重新选择。任务目标已保留。':'原智能体已不可用，请先创建可用的智能体。任务目标已保留。'):'已更新可用配置，任务目标已保留，可以开始执行。';$('#task-return-note').hidden=false;
    state.fingerprint='';render();
    const active=document.activeElement;queueMicrotask(()=>{if(editor!==taskJourney.editorSession||!dialog.open||document.activeElement!==active)return;if(form.dataset?.simple==='true'){if(!form.agent_id.value){const configure=!(state.agents||[]).some(agent=>!agent.archived)&&form.querySelector('[data-action="task-configure-agent"]');if(configure)configure.focus();else if(typeof focusFormControl==='function')focusFormControl(form.agent_id);else form.agent_id.focus();}else $('#task-goal').focus();}else $('#'+taskSteps[taskJourney.step]).focus();});
  }catch(e){if(taskPreparationCurrent(request))showTaskPreparation(request,e.message);}finally{finishTaskPreparation(request);}
}
function runMatchesFilter(run,filter){
  if(filter==='group:running')return !!run.job?.active||['RUNNING','RECONCILING','VERIFYING','CANCELLING'].includes(run.status);
  if(filter==='group:waiting')return ['WAITING_AUTH','WAITING_INPUT','NEEDS_REVIEW','INTERRUPTED'].includes(run.status);
  return filter==='all'||run.status===filter;
}
function runNextStep(detail){
  const run=detail.run,general=run.task.execution_mode==='direct'||run.task.domain_pack_ref==='general-assistant@1.0.0',readOnly=run.task.domain_pack_ref==='knowledge-answer@1.0.0';
  let title='',copy='',tab='evidence',button='查看验收与证据',tone='';
  if(run.status==='WAITING_AUTH'){title='下一步：审查本次写入';copy='先核对报告与工具参数，再使用上方的“审查并授权”。尚未授权时不会创建草稿。';tab='actions';button='查看动作提案';tone='warning';}
  else if(run.status==='SUCCEEDED'&&general){title='任务结果已生成并通过检查';copy='查看交付内容和所列来源。';tab='report';button='阅读任务结果';tone='success';}
  else if(run.status==='SUCCEEDED'){title=readOnly?'回答已完成并通过验收':'评估已完成，草稿已通过回读验收';copy=readOnly?'查看引用回答，或展开证据核对来源。':'任务成功表示完成评估并创建草稿，变更是否可发布仍需依据报告判断。';tab='report';button=readOnly?'阅读知识回答':'阅读评估报告';tone='success';}
  else if(run.status==='WAITING_INPUT'){title=run.scenario==='missing-evidence'?'模拟场景：证据持续缺失':'下一步：补充任务所需材料';copy=run.scenario==='missing-evidence'?'此演示会持续返回缺少证据。可查看诊断，或新建正常场景任务体验完整流程。':'查看保留的证据与诊断提示。当前版本不支持在线追加材料，补充来源后请创建新任务。';}
  else if(run.status==='NEEDS_REVIEW'){title='下一步：核对验收结果';copy='存在需要人工复核的结果。先查看未通过项，当前任务的写入事实会保留。';tone='warning';}
  else if(run.status==='FAILED'){title='执行未完成，先检查失败原因';copy=general?'查看执行轨迹和原因，调整目标或智能体配置后重试。':'查看任务轨迹与已保留证据，再决定是否创建新任务。已发生的写入会保留，不会因失败自动撤销。';tab='trace';button='查看失败轨迹';tone='warning';}
  else if(run.status==='EXPIRED'){title='本次执行已超出预算';copy=general?'查看已完成内容和执行进度，调整任务后重试。':'先核对已经完成的动作。需要继续时，可在新任务中调整预算并重新审查权限。';tab='trace';button='查看执行进度';tone='warning';}
  else if(run.status==='CANCELLED'){title='任务已取消';copy=general?'任务已停止，执行记录保留。':'任务不会继续执行。已产生的草稿与操作证据保留，可在动作记录中核对。';tab='actions';button='核对已发生的动作';}
  else if(run.status==='CREATED'){title='任务已保存，等待启动';copy='输入和执行配置已冻结。使用上方“启动运行”开始执行。';tab='trace';button='查看任务轨迹';}
  if(!title)return '';
  const diagnostics=run.last_error?`<details class="notice-diagnostics"><summary>查看诊断信息</summary><pre>${esc(typeof run.last_error==='string'?run.last_error:JSON.stringify(run.last_error))}</pre></details>`:'';
  return `<section class="run-next-step ${tone}" aria-label="当前任务下一步"><div><strong>${esc(title)}</strong><p>${esc(copy)}</p>${diagnostics}</div><button class="button secondary" data-open-run-tab="${tab}">${button}${icon('arrow')}</button>${run.status==='WAITING_INPUT'&&run.scenario==='missing-evidence'?'<button class="button primary" data-action="new">新建正常场景任务</button>':''}</section>`;
}
function afterJourneyRender(focusId=null){
  const key=state.view+':'+(state.selected||'');
  syncTaskReturnBanner(focusId);
  const changed=state.renderedRouteKey!==key;
  if(changed){
    state.renderedRouteKey=key;
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)$('#content').animate?.([{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'translateY(0)'}],{duration:220,easing:'cubic-bezier(.2,.8,.2,1)'});
  }
  if(state.routePosition){
    const target=state.routePosition;state.routePosition=null;
    if(state.selected&&['workbench','runs','workflows'].includes(state.view))$(state.view==='workflows'?'#flow-run-detail':'#run-detail')?.scrollIntoView({block:'start',behavior:'instant'});
    else window.scrollTo({top:target.top,behavior:'instant'});
  }
  if(state.renderedRunTab!==state.tab){state.renderedRunTab=state.tab;if(!changed&&!matchMedia('(prefers-reduced-motion: reduce)').matches)$('#tab-content')?.animate?.([{opacity:.3,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}],{duration:150,easing:'ease-out'});}
  if(state.libraryFocusRef){const target=document.getElementById('library-asset-'+state.libraryFocusRef);if(target){target.scrollIntoView({block:'center',behavior:'instant'});target.focus({preventScroll:true});state.libraryFocusRef=null;}}
  if(typeof focusCommandWorkflow==='function')focusCommandWorkflow();
}

document.addEventListener('DOMContentLoaded',()=>{$('#create-form').noValidate=true;taskSteps.forEach(id=>{if($('#'+id))$('#'+id).tabIndex=-1;});});
document.addEventListener('click',event=>{
  const step=event.target.closest('[data-task-section]');if(step){event.preventDefault();setTaskStep(taskSteps.indexOf(step.dataset.taskSection));return;}
  if(event.target.closest('#task-next'))setTaskStep(taskJourney.step+1);
  if(event.target.closest('#task-back'))setTaskStep(taskJourney.step-1,false);
  const returnButton=event.target.closest('[data-action="return-task-draft"]');if(returnButton)returnToTaskDraft(returnButton);
  if(event.target.closest('[data-action="discard-task-draft"]'))confirmTaskDiscard(()=>{state.fingerprint='';state.routeFocus='content';render();},true);
  const filter=event.target.closest('[data-run-filter]');if(filter){Object.assign(state,{filter:filter.dataset.runFilter,search:'',runVisibility:'all',runAgent:'',runDomain:'',runAfter:'',runBefore:'',runDateDraft:null});resetRunCursor();state.fingerprint='';if(state.view!=='runs')navigate('runs');else refreshRunList();}
  const tab=event.target.closest('[data-open-run-tab]');if(tab){state.tab=tab.dataset.openRunTab;state.runTabTouched=true;state.fingerprint='';render();$('#tab-'+state.tab)?.focus({preventScroll:true});$('#tab-content')?.scrollIntoView({block:'nearest',behavior:'instant'});}
});
document.addEventListener('click',event=>{
  if(event.target.closest('#create-dialog [data-close]')){event.preventDefault();event.stopImmediatePropagation();confirmTaskDiscard();}
},true);
$('#create-dialog').addEventListener('cancel',event=>{event.preventDefault();confirmTaskDiscard();});
$('#create-dialog').addEventListener('close',()=>{const saved=taskJourney.dialogReturn;taskJourney.dialogReturn=null;state.fingerprint='';render();if(!taskJourney.returnToTask&&typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(saved,$('#create-dialog'));});
$('#create-form').addEventListener('input',event=>{if(event.isComposing)return;event.target.removeAttribute('aria-invalid');if(taskJourney.fieldError===event.target&&event.target.validity.valid&&event.target.value.trim()){taskJourney.fieldError=null;$('#create-error').hidden=true;}if(['goal','change_id'].includes(event.target.name)){const form=$('#create-form');form.consent.checked=false;form.mcp_consent.checked=false;form.grant.checked=false;}updateTaskReview();scheduleTaskDraftSave();if(typeof renderTaskSubmission==='function')renderTaskSubmission();});
$('#create-form').addEventListener('change',event=>{if(['task-domain','task-agent','planner-select'].includes(event.target.id)){const form=$('#create-form');form.consent.checked=false;form.mcp_consent.checked=false;form.grant.checked=false;}queueMicrotask(updateTaskReview);scheduleTaskDraftSave();if(typeof renderTaskSubmission==='function')renderTaskSubmission();});
$('#create-form').addEventListener('compositionend',event=>{if(taskJourney.fieldError===event.target&&event.target.validity.valid&&event.target.value.trim()){taskJourney.fieldError=null;$('#create-error').hidden=true;}if(['goal','change_id'].includes(event.target.name)){const form=$('#create-form');form.consent.checked=false;form.mcp_consent.checked=false;form.grant.checked=false;}updateTaskReview();scheduleTaskDraftSave();if(typeof renderTaskSubmission==='function')renderTaskSubmission();});
window.addEventListener('beforeunload',event=>{if(($('#create-dialog').open||taskJourney.returnToTask)&&taskHasChanges()){event.preventDefault();event.returnValue='';}});

// Resource dialogs share a fixed header/footer and one independently scrolling body.
function upgradeStructuredDialogs(){
 for(const form of document.querySelectorAll('#workspace-form,#asset-form,#flow-start-form,#skill-editor-form,#operations-form')){
  const head=form.querySelector(':scope>.dialog-head'),foot=form.querySelector(':scope>.dialog-foot');
  if(!head||!foot||form.querySelector(':scope>.dialog-body'))continue;
  const body=document.createElement('div');body.className='dialog-body';
  for(const child of [...form.children])if(child!==head&&child!==foot)body.append(child);
  form.insertBefore(body,foot);form.classList.add('structured-dialog-form');form.closest('dialog').classList.add('structured-dialog');
  for(const field of body.querySelectorAll('input[required]:not([type=checkbox]):not([type=hidden]),textarea[required],select[required]')){
   const label=field.labels?.[0];if(!label||label.querySelector('.required-note'))continue;
   const note=document.createElement('span');note.className='required-note';note.textContent='必填';note.setAttribute('aria-hidden','true');if(field.parentElement===label)label.insertBefore(note,field);else label.append(note);
  }
 }
}
let structuredFieldSequence=0;
function structuredFieldLabel(field){
 if(!field.dataset.validationLabel){const label=field.labels?.[0];field.dataset.validationLabel=(label?[...label.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim():'')||field.getAttribute('aria-label')||'此项';}
 return field.dataset.validationLabel;
}
function structuredFieldMessage(field){const name=structuredFieldLabel(field),v=field.validity;
 if(v.valueMissing)return '请填写'+name+'。';if(v.rangeUnderflow)return name+'不能小于 '+field.min+'。';if(v.rangeOverflow)return name+'不能大于 '+field.max+'。';if(v.tooLong)return name+'请控制在 '+field.maxLength+' 字以内。';if(v.patternMismatch)return field.title||name+'的格式不正确，请按示例修改。';if(v.typeMismatch||v.badInput)return '请检查'+name+'的填写格式。';if(v.stepMismatch)return name+'请填写允许的数值。';return field.validationMessage||'请检查'+name+'。';
}
function showStructuredFieldError(field,message){let id=field.dataset.validationError;if(!id){id='structured-field-error-'+(++structuredFieldSequence);field.dataset.validationError=id;const error=document.createElement('span');error.id=id;error.className='field-validation';error.setAttribute('role','alert');field.insertAdjacentElement('afterend',error);field.setAttribute('aria-describedby',[(field.getAttribute('aria-describedby')||''),id].filter(Boolean).join(' '));}document.getElementById(id).textContent=message;field.setAttribute('aria-invalid','true');}
function clearStructuredFieldError(field,force=false){
 const id=field.dataset.validationError;if(!id||(!force&&!field.validity.valid))return;document.getElementById(id)?.remove();field.removeAttribute('aria-invalid');const refs=(field.getAttribute('aria-describedby')||'').split(/\s+/).filter(x=>x&&x!==id);if(refs.length)field.setAttribute('aria-describedby',refs.join(' '));else field.removeAttribute('aria-describedby');delete field.dataset.validationError;
}
function installStructuredDialogs(){
 upgradeStructuredDialogs();const observer=new MutationObserver(upgradeStructuredDialogs);observer.observe(document.body,{childList:true,subtree:true});
 const pendingFocus=new WeakSet();
 document.addEventListener('invalid',event=>{const field=event.target,form=field.closest('.structured-dialog-form,#runtime-form');if(!form)return;event.preventDefault();showStructuredFieldError(field,structuredFieldMessage(field));if(!pendingFocus.has(form)){pendingFocus.add(form);queueMicrotask(()=>{if(field.isConnected){for(let detail=field.closest('details');detail;detail=detail.parentElement?.closest('details'))detail.open=true;const group=field.closest('[data-runtime-fields]');if(group&&typeof selectRuntimeProvider==='function')selectRuntimeProvider(group.dataset.runtimeFields);field.focus({preventScroll:true});field.scrollIntoView({block:'center'});}});setTimeout(()=>pendingFocus.delete(form),0);}},true);
 document.addEventListener('beforetoggle',event=>{if(event.target.tagName!=='DIALOG')return;if(event.newState==='open')event.target.querySelectorAll('[data-validation-error]').forEach(field=>clearStructuredFieldError(field,true));else event.target.querySelector('.dialog-notice')?.remove();},true);
 document.addEventListener('reset',event=>{if(event.target.matches('.structured-dialog-form,#runtime-form'))queueMicrotask(()=>event.target.querySelectorAll('[data-validation-error]').forEach(field=>clearStructuredFieldError(field,true)));},true);
 for(const type of ['input','change'])document.addEventListener(type,event=>{const field=event.target;if(field.matches('input,textarea,select')&&field.closest('.structured-dialog-form,#runtime-form'))clearStructuredFieldError(field);});
 const header=document.querySelector('.topbar');if(header&&typeof ResizeObserver==='function')new ResizeObserver(()=>document.documentElement.style.setProperty('--topbar-height',header.getBoundingClientRect().height+'px')).observe(header);
}
if(typeof MutationObserver==='function'&&document.body)installStructuredDialogs();

document.addEventListener('click',event=>{
 if(taskJourney.draftDiscarding&&event.target.closest('#confirm-dialog [data-close]')){event.preventDefault();event.stopImmediatePropagation();return;}
 if(event.target.closest('[data-task-draft-review]'))void reviewTaskDraft();
 else if(event.target.closest('[data-task-draft-save]'))void resolveTaskDraft(false);
 else if(event.target.closest('[data-task-draft-restore]'))void resolveTaskDraft(true);
},true);
$('#confirm-dialog').addEventListener('cancel',event=>{if(taskJourney.draftDiscarding)event.preventDefault();});
function confirmDialogDiscard(owner,title,message){
 const dialog=$('#confirm-dialog');if(dialog.open)return Promise.resolve(false);
 return new Promise(resolve=>{const submit=$('#confirm-submit'),back=dialog.querySelector('.dialog-foot [data-close]'),focus=document.activeElement;let accepted=false;
  $('#confirm-title').textContent=title;$('#confirm-body').textContent=message;$('#confirm-error').hidden=true;submit.disabled=false;submit.className='button danger';submit.textContent='放弃修改';const originalBack=back.textContent;back.textContent='继续编辑';
  dialog.addEventListener('close',()=>{submit.onclick=null;submit.textContent='确认';submit.className='button primary';back.textContent=originalBack;if(!accepted&&owner.open&&focus?.isConnected)focus.focus({preventScroll:true});resolve(accepted);},{once:true});
  submit.onclick=()=>{accepted=true;dialog.close();};dialog.showModal();back.focus();
 });
}
