'use strict';
function taskReuseActions(detail,region){
 const c=detail?.conversation,run=detail?.run;if(!c||!run||run.run_id!==c.id)return '';
 const label=run.task?.source_run_id?'查看来源与关联任务':'查看关联任务';
 // Both task panels are present in the DOM. Keep focus on the same task
 // and the same visible panel across a background refresh.
 const key=esc(region+'-'+c.id);
 const compare=run.snapshot?.agent_profile?`<button type="button" class="text-button" id="task-agent-comparison${region==='properties'?'':'-information'}" data-run-agent-comparison="${esc(run.run_id)}" aria-haspopup="dialog">${icon('sliders')}核对执行配置</button>`:'';
 return `${compare}<button type="button" id="task-reuse-${key}" class="text-button" data-action="copy-run" data-source-run="${esc(run.run_id)}">${icon('copy')}基于此任务新建</button><button type="button" id="task-relations-${key}" class="text-button" data-task-relations="${esc(c.id)}" aria-haspopup="dialog">${icon('flow')}${label}</button>`;
}
// The agent and title belong to the root. The source identity is the exact
// reply run, including when the user chose an earlier turn during streaming.
function taskQuoteSourceCurrent(run,quote){
 const current=state.detail?.run,conversation=state.detail?.conversation;
 if(!run||!quote||state.routeHash!==location.hash||state.selected!==quote.task_id||
    run.run_id!==quote.task_id||current?.run_id!==quote.task_id||conversation?.id!==quote.task_id||
    typeof quote.goal!=='string'||!quote.goal.trim()||quote.goal.length>2000||
    !Number.isSafeInteger(quote.number)||quote.number<1||
    !Number.isSafeInteger(quote.checkpoint_version)||quote.checkpoint_version<0)return false;
 for(const root of [run,current]){
  if(root.tenant_id!==state.meta.tenant||root.task?.tenant_id!==state.meta.tenant||
     root.task.principal!==state.meta.principal||root.task.project_id!==state.meta.workspace.project_id)return false;
 }
 const turn=conversation.turns.find(item=>item.number===quote.number);
 return !!turn&&turn.run_id===quote.run_id&&turn.checkpoint_version===quote.checkpoint_version&&canSelectReply(turn);
}
function taskReuseGoal(goal){
 // A new task only has access to its direct source. Keep literal examples
 // in code blocks and quotes when dropping references to earlier ancestors.
 const lines=new Set(replyReferenceRanges(goal).map(range=>range.index));
 if(!lines.size)return goal;
 return goal.split('\n').filter((line,index)=>!lines.has(index)).join('\n').replace(/^\n+|\n+$/g,'');
}

// Compare against the option actually shown by the form. A background
// catalog refresh can already be several revisions ahead of this selection.
function openTaskSourceComparison(){
 const source=taskJourney.sourceRun,agent=selectedTaskAgent();
 if(instructionHistory||!$('#create-dialog').open||!taskSubmissionIdentifier(source?.run_id))return;
 const current=agent?{id:agent.id,name:agent.name,revision:agent.revision,prompt:agent.prompt,
  runtime:agent.runtime,model:agent.model,domain_pack_ref:agent.definition?.domain_pack_ref||'',
  processing_domain:agent.processing_domain?{id:agent.processing_domain.id,name:agent.processing_domain.name,revision:agent.processing_domain.revision}:null}:null;
 startInstructionReview({task:true,source,current,trigger:'#task-source-compare'},
  current?'对比来源配置':'查看来源配置',source.reviewed?.title||source.title||source.run_id);
}
function validTaskSourceComparison(source,data){
 const id=taskSubmissionIdentifier,positive=n=>Number.isSafeInteger(n)&&n>0;
 const text=v=>typeof v==='string'&&v.trim().length>0;
 if(data?.run_id!==source.run_id||!id(data.task_id)||!text(data.title))return false;
 if(data.run_id===data.task_id?data.number!==1&&data.number!==null:!positive(data.number)||data.number<2)return false;
 const root=source.task_id||source.reviewed?.task_id||(source.title&&source.run_id);
 const turn=source.number||source.reviewed?.turn;
 if(root&&root!==data.task_id||turn&&turn!==data.number)return false;
 const agent=data.agent;
 if(agent===null)return true;
 if(source.agent_id&&source.agent_id!==agent?.id||source.agent_revision&&source.agent_revision!==agent?.revision)return false;
 return validTaskSourceAgent(agent);
}
function validTaskSourceAgent(agent){
 const id=taskSubmissionIdentifier,positive=n=>Number.isSafeInteger(n)&&n>0;
 const text=v=>typeof v==='string'&&v.trim().length>0;
 if(!id(agent?.id)||!positive(agent.revision)||!text(agent.name)||!text(agent.prompt)||
    !text(agent.runtime)||typeof agent.model!=='string'||typeof agent.domain_pack_ref!=='string')return false;
 const domain=agent.processing_domain;
 return domain===null||id(domain?.id)&&text(domain.name)&&positive(domain.revision);
}
function taskSourceConfigRows(agent){
 if(!agent)return [];
 const domain=agent.processing_domain,ref=agent.domain_pack_ref;
 const pack={'general-assistant@1.0.0':'通用助手','knowledge-answer@1.0.0':'知识问答','change-assessment@2.0.0':'变更评估'}[ref];
 const runtime=['mock','codex','cursor','qoder'].includes(agent.runtime)?agentRuntimeLabel(agent.runtime):agent.runtime;
 return [
  ['智能体',agent.name+' · v'+agent.revision,agent.id],
  ['运行方式',runtime+' · '+(agent.runtime==='mock'?'内置规划器':agent.model||'未指定模型')],
  ['处理领域',domain?domain.name+' · v'+domain.revision:'未指定领域',domain?.id],
  ['执行类型',pack||ref||'未记录']
 ];
}
function expandTaskSourceConfig(r){
 const expanded=r.panel.classList.toggle('config-expanded');
 const button=$('#instruction-expand-config');
 button.setAttribute('aria-expanded',String(expanded));
 button.textContent=expanded?'返回对比':'展开配置';
 if(expanded)$('#instruction-config').focus({preventScroll:true});
}
function renderTaskSourceConfig(r,original,selected){
 const config=$('#instruction-config');
 config.replaceChildren();config.hidden=!original&&!selected;
 const columns=[original,selected].map(taskSourceConfigRows);
 const changes=[];
 for(const [i,rows] of columns.entries()){
  if(!rows.length)continue;
  const section=document.createElement('section'),heading=document.createElement('h3');
  heading.textContent=r.execution?(i?'目录当前配置'+(selected.archived?' · 已归档':''):'执行时配置'):(i?'本次选择':'来源任务');
  section.append(heading);
  for(const [index,[label,value,identity]] of rows.entries()){
   const other=columns[1-i][index],line=document.createElement('p'),caption=document.createElement('span');
   caption.textContent=label;line.append(caption,value);
   if(other&&(other[1]!==value||other[2]!==identity)){
    line.className='source-changed';
    if(i===0)changes.push(index===0?(original.id===selected.id?'智能体版本':'执行智能体'):label);
    if(other[1]===value&&other[2]!==identity)line.append('（不同'+label+'）');
   }
   section.append(line);
  }
  config.append(section);
 }
 config.scrollTop=0;
 r.sourceNote=r.execution&&!selected?(original?'当前目录配置不可用。':'未保留完整的执行配置。'):
  !selected?'请返回表单选择本次执行的智能体。':!original?'仅显示本次选择。':
  changes.length?changes.join('、')+'有变化。':'所列配置一致。';
 const button=$('#instruction-expand-config');
 button.textContent='展开配置';button.setAttribute('aria-expanded','false');
 const fit=()=>{
  if(!instructionActive(r)||r.panel.classList.contains('config-expanded'))return;
  button.hidden=config.scrollHeight<=config.clientHeight+1;
 };
 fit();
 if(typeof ResizeObserver==='function'){
  r.configObserver=new ResizeObserver(fit);
  r.configObserver.observe(config);
  for(const section of config.children)r.configObserver.observe(section);
 }
}
function showTaskSourceComparison(r,data){
 if(!validTaskSourceComparison(r.source,data))throw Error('返回的来源配置与当前任务不匹配。');
 const {agent,title,task_id,number}=data;
 // Only retain the source card metadata in this editor. The saved draft and
 // the task request still carry just the exact original source_run_id.
 r.source.reviewed={title,task_id,turn:number>1?number:null};
 if(agent)Object.assign(r.source,{agent_id:agent.id,agent_name:agent.name,agent_revision:agent.revision});
 renderTaskSource();
 instructionNotice();
 $('#instruction-context').textContent=(number>1?'第 '+number+' 轮 · ':'')+title;
 $('#instruction-body').hidden=$('#instruction-footer').hidden=false;
 renderTaskSourceConfig(r,agent,r.current);
 showInstructionVersion(r,agent);
 $('#instruction-close').focus({preventScroll:true});
}
function renderTaskSource(){
 const node=document.getElementById('task-source-note');if(!node)return;
 const source=taskJourney.sourceRun,versionNode=document.getElementById('task-source-version');
 const compare=document.getElementById('task-source-compare');
 if(compare){
  compare.hidden=!source;
  compare.textContent=source&&selectedTaskAgent()?'对比来源配置':'查看来源配置';
 }
 node.hidden=!source;if(versionNode)versionNode.hidden=!source;
 document.getElementById('task-intro').hidden=!!source;
 if(!source){node.innerHTML='';if(versionNode)versionNode.textContent='';delete node.dataset.content;delete node.dataset.sourceId;return;}
 // A restored draft may retain only the source ID. Use available root metadata
 // for that exact task; never infer its frozen configuration from the catalog.
 const conversation=state.detail?.conversation;
 const turn=conversation?.turns.find(item=>item.run_id===source.run_id);
 const root=source.task_id||source.reviewed?.task_id||(turn&&conversation.id)||source.run_id;
 const detail=state.detail?.run?.run_id===root?state.detail:null,profile=detail?.run?.snapshot?.agent_profile;
 const name=source.reviewed?.title||source.title||(detail&&typeof taskNameDisplay==='function'?taskNameDisplay(detail):'')||source.run_id;
 const originalId=source.agent_id||profile?.id,originalRevision=source.agent_revision||profile?.revision,originalName=source.agent_name||profile?.name||originalId;
 const agent=selectedTaskAgent();let version,tone='info';
 if(!agent||agent.archived){
  const unavailable=originalId&&!(state.agents||[]).some(item=>item.id===originalId&&!item.archived);
  version=unavailable?'原智能体已不可用，请选择其他智能体。任务目标已保留。':'请选择本次执行的智能体。任务目标已保留。';tone=unavailable?'warning':'info';
 }else if(originalId&&originalId!==agent.id)version='本次已改用其他智能体（v'+agent.revision+'），新任务将使用其当前配置。';
 else if(originalRevision&&originalId===agent.id){
  if(originalRevision===agent.revision)version='沿用原智能体配置 v'+agent.revision+'。';
  else{version='智能体配置已变化：原任务 v'+originalRevision+'，本次 v'+agent.revision+'。请确认当前配置后开始。';tone='warning';}
 }else version='本次使用所选智能体 v'+agent.revision+'；原任务配置可打开来源任务核对。';
 if(versionNode){if(versionNode.textContent!==version)versionNode.textContent=version;versionNode.dataset.tone=tone;}
 const number=source.number||source.reviewed?.turn||(turn?.number>1&&canSelectReply(turn)?turn.number:null);
 const label=number?'来源任务 · 第 '+number+' 轮回复':'来源任务';
 const href='?workspace_id='+encodeURIComponent(taskJourney.workspace||state.workspaceId)+'#/runs/'+encodeURIComponent(root)+
  (number?'/turn/'+number+'/assistant':'');
 const hint=source.number?'已带入选定回复。请在引用前补充任务要求。':
  source.omittedReferences?'已略去来自更早任务的引用。如需引用，请回到原回复重新选取。':
  source.title?'已带入初始目标。后续对话和执行结果不复制。':'请核对来源和本次任务目标。';
 const html=`<details class="task-source-details"><summary id="task-source-summary"><span class="task-source-label">${esc(label)}</span><strong>${esc(name)}</strong><span class="task-source-chevron" aria-hidden="true">›</span></summary><dl><div><dt>完整名称</dt><dd>${esc(name)}</dd></div><div><dt>原执行智能体</dt><dd>${originalName?esc(originalName)+(originalRevision?' · v'+originalRevision:''):'原配置尚未读取，可打开来源任务核对。'}</dd></div><div><dt>运行 ID</dt><dd class="mono">${esc(source.run_id)}</dd></div></dl><a id="task-source-open" class="text-button" href="${esc(href)}" target="_blank" rel="noopener">打开来源${number?'回复':'任务'}（新标签页）${icon('arrow')}</a></details><p class="task-source-scope">${hint}</p>`;
 if(node.dataset.content!==html){
  const same=node.dataset.sourceId===source.run_id,expanded=same&&node.querySelector('details')?.open,focused=same&&node.contains(document.activeElement)?document.activeElement.id:null;
  node.innerHTML=html;node.dataset.content=html;node.dataset.sourceId=source.run_id;
  if(expanded)node.querySelector('details').open=true;
  if(focused)document.getElementById(focused)?.focus({preventScroll:true});
 }
}
