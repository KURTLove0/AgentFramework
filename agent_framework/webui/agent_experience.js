'use strict';
function initAgentExperience(){
 const note=document.createElement('p');note.id='agent-runtime-hint';note.className='field-help';$('#agent-runtime').closest('label').after(note);
 const prompt=$('#agent-prompt'),label=prompt.closest('label');
 label.insertAdjacentHTML('beforebegin','<div class="agent-prompt-tools"><span id="agent-prompt-lines"></span><button type="button" id="agent-prompt-expand" class="text-button" aria-expanded="false" aria-controls="agent-prompt">展开编辑区</button></div>');
 const expand=$('#agent-prompt-expand');
 const resize=enlarged=>{
  expand.setAttribute('aria-expanded',String(enlarged));
  expand.textContent=enlarged?'还原编辑区':'展开编辑区';
  prompt.classList.toggle('expanded',enlarged);
 };
 expand.addEventListener('click',()=>{
  const enlarged=expand.getAttribute('aria-expanded')!=='true';
  resize(enlarged);
  expand.parentElement.scrollIntoView({block:'start',behavior:'instant'});
  if(enlarged)prompt.focus({preventScroll:true});
 });
 $('#agent-dialog').addEventListener('close',()=>resize(false));
}
function updateAgentExperience(){
 const mock=$('#agent-runtime')?.value==='mock',model=$('#agent-model');if(model){model.closest('label').hidden=mock;$('#agent-model-status').hidden=mock;$('#agent-runtime-tuning').hidden=mock;}
 const hint=$('#agent-runtime-hint');if(hint)hint.textContent=mock?'模拟试用无需连接模型，可先体验创建任务与查看结果。':'选择模型后可调整工作指令。账号权限由所选模型服务决定。';
 if(typeof refreshFormControls==='function')refreshFormControls();
}
function agentSavedNotice(){
 const notice=state.agentSavedNotice;if(!notice||notice.workspace!==state.workspaceId||(state.agents||[]).some(a=>a.id===notice.id&&a.archived))return '';
 if(state.selected===notice.id)return `<div class="notice agent-detail-saved" role="status">${icon('check')}<span>配置 v${notice.revision} 已保存。新任务将使用此版本。</span><button type="button" class="icon-button" data-agent-notice-close aria-label="收起智能体保存结果">${icon('close')}</button></div>`;
 const returning=typeof taskJourney!=='undefined'&&taskJourney.returnToTask&&taskJourney.workspace===state.workspaceId;
 return `<section class="agent-saved-notice" aria-labelledby="agent-saved-summary-${esc(notice.id)}"><span class="agent-saved-icon">${icon('check')}</span><div><h2 id="agent-saved-summary-${esc(notice.id)}">“${esc(notice.name)}”已保存</h2><p>${returning?'任务目标已保留，返回后请确认智能体和运行方式。':'现在交给它一个任务，查看实际结果。'}</p></div><div class="toolbar"><button type="button" class="button primary" id="agent-saved-use-${esc(notice.id)}" aria-describedby="agent-saved-summary-${esc(notice.id)}" data-agent-saved-use="${esc(notice.id)}">${returning?'返回任务':'开始使用'}${icon('arrow')}</button><button type="button" class="text-button" data-edit-agent="${esc(notice.id)}">继续编辑</button><button type="button" class="icon-button" data-agent-notice-close aria-label="收起智能体创建结果">${icon('close')}</button></div></section>`;
}
const agentExamples=[
 {key:'meeting',icon:'list',name:'会议纪要助手',summary:'列出待办、负责人和截止时间',
  description:'整理会议决定，列出待办、负责人和截止时间。',
  prompt:'根据我提供的会议记录，先总结已经确定的决定，再按事项、负责人和截止时间列出待办清单。\n把讨论中的提议与已确认的决定分开。没有明确负责人或时间的事项标为「待确认」，不要猜测。',
  goal:'把这段会议记录整理成待办清单，列出负责人和截止时间。小林周三前确认场地，小陈周五前发出邀请。'},
 {key:'weekly',icon:'file',name:'周报助手',summary:'汇总进展、风险和下周计划',
  description:'从工作记录中提炼进展、风险和下周计划。',
  prompt:'根据我的工作记录写一份发给团队的简短周报，分为本周进展、风险和下周计划。\n每条进展写清结果，把仍在推进的工作单独列出。遇到风险时说明影响和需要的支持，缺少的信息列为待确认项，不编造数据。',
  goal:'写一份简短周报，分为本周进展、风险和下周计划。本周完成原型评审，接口文档还未确认，下周安排联调。'},
 {key:'notice',icon:'pencil',name:'通知润色助手',summary:'写清时间、地点和准备事项',
  description:'改写通知，保留关键细节，突出行动要求。',
  prompt:'将我提供的通知改写成清楚、友好的短消息。先说明需要读者做什么，再列出时间、地点和准备事项。\n保留原文中的人名、数字和限制条件。将缺失或矛盾的信息单独列在正文后，供我发送前核对。',
  goal:'把这段通知改得简洁、友好，保留时间和地点。周四下午三点在二楼会议室讨论下月安排，请提前准备议题。'}
];
function onboardingExamples(){
 const expanded=state.examplePreviewRoute===state.routeVersion;
 return `<section class="onboarding-examples" aria-labelledby="onboarding-examples-title">
  <div><h3 id="onboarding-examples-title">从示例开始</h3><p>选择后可修改名称和工作指令，确认后再创建。</p>
   <button type="button" class="text-button" id="example-preview" aria-expanded="${expanded}"
    aria-controls="${agentExamples.map(item=>'example-prompt-'+item.key).join(' ')}">
    <span>${expanded?'收起':'预览'}工作指令</span>${icon('chevron')}
   </button>
  </div>
  <div class="onboarding-choices">${agentExamples.map(example=>`<div class="onboarding-example">
   <button type="button" id="${state.view}-example-${example.key}" data-action="new-agent" data-agent-example="${example.key}" aria-haspopup="dialog">
    <span class="example-icon">${icon(example.icon)}</span>
    <span><strong>${esc(example.name)}</strong><small>${esc(example.summary)}</small></span>${icon('arrow')}
   </button>
   <p id="example-prompt-${example.key}" ${expanded?'':'hidden'}>${esc(example.prompt)}</p>
  </div>`).join('')}</div>
 </section>`;
}
document.addEventListener('click',event=>{
 const toggle=event.target.closest('#example-preview');
 if(!toggle)return;
 const expanded=toggle.getAttribute('aria-expanded')!=='true';
 state.examplePreviewRoute=expanded?state.routeVersion:null;
 toggle.setAttribute('aria-expanded',String(expanded));
 $('span',toggle).textContent=expanded?'收起工作指令':'预览工作指令';
 for(const id of toggle.getAttribute('aria-controls').split(' '))document.getElementById(id).hidden=!expanded;
});
function taskGoalExamples(){
 if($('#task-domain').value==='general-assistant@1.0.0'){
  const prompt=selectedTaskAgent()?.prompt;
  const match=agentExamples.find(example=>example.prompt===prompt);
  return (match?[match,...agentExamples.filter(example=>example!==match)]:agentExamples).map(example=>example.goal);
 }
 const agent=selectedTaskAgent(),qa=$('#task-domain').value==='knowledge-answer@1.0.0',domain=agent?.processing_domain?.name;
 return qa?[domain?'请依据'+domain+'的资料，回答关键问题并注明来源。':'总结已发布资料中的主要规则，并注明来源。',domain?'请梳理'+domain+'的处理流程，并列出资料依据。':'请解释资料中的关键规则，并列出依据。','请按步骤解释资料中的流程，并列出依据。']:['评估本次变更的主要风险，并生成评估草稿。','核对测试结果和依赖，列出风险及待确认事项。','检查回滚准备情况，并说明结论所依据的证据。'];
}
function canFillFirstGoal(){
 const goal=$('#task-goal');
 return state.counts.total===0&&selectedTaskAgent()?.definition?.domain_pack_ref==='general-assistant@1.0.0'&&
  !goal.value&&!goal.readOnly&&!goal.disabled&&!taskJourney.sourceRun&&!taskJourney.submission&&!taskJourney.saving&&!taskJourney.draftIssue;
}
function updateFirstGoalExamples(){
 const options=$('#task-example-options');if(!options)return;
 options.hidden=!canFillFirstGoal();
 if(options.hidden){options.open=false;return;}
 renderTaskGoalExamples();
}
function renderTaskGoalExamples(){
 const list=$('#task-goal-examples');
 const markup=taskGoalExamples().map((text,i)=>`<button type="button" data-task-example="${i}">${esc(text)}</button>`).join('');
 if(list.innerHTML!==markup)list.innerHTML=markup;
}
function updateTaskExperience(){
 if($('#create-form').dataset?.simple==='true')return updateCompactTask();
 const agent=selectedTaskAgent(),qa=$('#task-domain').value==='knowledge-answer@1.0.0',summary=$('#task-selected-agent');if(!summary)return;
 $('#task-domain').closest('label').hidden=!!agent;
 $('#task-agent').closest('label').hidden=!!agent&&!state.taskChoosingAgent;
 summary.hidden=!agent;$('#task-agent-info').hidden=!!agent;
 if(agent){const markup=`<div class="task-agent-avatar">${icon('agent')}</div><div><strong>${esc(agent.name)}</strong><p>${esc(agentDomainLabel(agent))} · ${agent.runtime==='mock'?'模拟试用':esc(runtimeLabel(agent.runtime))} · v${agent.revision}</p></div><button type="button" class="text-button" data-change-task-agent>更换</button>`;if(summary.innerHTML!==markup)summary.innerHTML=markup;}
 $('#planner-select').closest('label').hidden=!!agent;
 const execution=$('#task-agent-execution');execution.hidden=!agent;if(agent)execution.innerHTML=`<strong>由“${esc(agent.name)}”执行</strong><p>${agent.runtime==='mock'?'使用内置规划器模拟运行，无需连接模型。':esc(runtimeLabel(agent.runtime))+' · '+esc(agent.model)} 配置已随智能体固定。</p><button type="button" class="text-button" data-action="open-runtime-config">查看或调整智能体配置</button>`;
 renderTaskGoalExamples();
 $('#task-goal').placeholder=qa?'例如：请根据资料解释这个流程，并注明来源。':'例如：评估此次变更的风险，说明依据并生成草稿。';
 $('#task-goal-help').textContent='写清要解决的问题、希望得到的结果；也可以选择下方示例后修改。';
 if(typeof refreshFormControls==='function')refreshFormControls();
}
document.addEventListener('click',event=>{
 const use=event.target.closest('[data-agent-saved-use]');if(use)void newTask({agentId:use.dataset.agentSavedUse},use);
 if(event.target.closest('[data-agent-notice-close]')){state.agentSavedNotice=null;state.fingerprint='';render();}
 if(event.target.closest('[data-change-task-agent]')){state.taskChoosingAgent=true;$('#task-agent').closest('label').hidden=false;focusFormControl($('#task-agent'));}
 const example=event.target.closest('[data-task-example]');
 if(example){
  const goal=$('#task-goal'),simple=$('#create-form').dataset.simple==='true';
  if(simple&&(!canFillFirstGoal()||state.composing))return;
  goal.value=taskGoalExamples()[Number(example.dataset.taskExample)];
  goal.dispatchEvent(new Event('input',{bubbles:true}));goal.focus();
  if(simple)goal.setSelectionRange(goal.value.length,goal.value.length);
 }
});
document.addEventListener('change',event=>{if(['task-agent','task-domain'].includes(event.target.id)){const choosing=state.taskChoosingAgent;state.taskChoosingAgent=false;queueMicrotask(()=>{updateTaskExperience();if(choosing&&selectedTaskAgent())$('#task-goal').focus({preventScroll:true});});}if(event.target.id==='agent-runtime')updateAgentExperience();});

document.addEventListener('picker-selected',event=>{if(event.target.id==='task-agent'){state.taskChoosingAgent=false;updateTaskExperience();$('#task-goal').focus({preventScroll:true});}});
