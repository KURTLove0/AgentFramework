'use strict';
function taskReuseActions(detail){
 const c=detail?.conversation,run=detail?.run;if(!c||!run||run.run_id!==c.id)return '';
 const source=run.task?.source_run_id;
 return `<button type="button" class="text-button" data-action="copy-run" data-source-run="${esc(run.run_id)}">${icon('copy')}基于此任务新建</button><button type="button" class="text-button" data-task-relations="${esc(c.id)}">查看关联任务</button>${source?`<p class="field-help task-source-link">来源任务：<a href="#/runs/${encodeURIComponent(source)}">${esc(source)}</a></p>`:''}`;
}
function renderTaskSource(){
 const node=document.getElementById('task-source-note');if(!node)return;
 const source=taskJourney.sourceRun,versionNode=document.getElementById('task-source-version');
 node.hidden=!source;if(versionNode)versionNode.hidden=!source;
 document.getElementById('task-intro').hidden=!!source;
 if(!source){node.innerHTML='';if(versionNode)versionNode.textContent='';delete node.dataset.content;delete node.dataset.sourceId;return;}
 // A restored draft may retain only the source ID. Use available root metadata
 // for that exact task; never infer its frozen configuration from the catalog.
 const detail=state.detail?.run?.run_id===source.run_id?state.detail:null,profile=detail?.run?.snapshot?.agent_profile;
 const name=source.title||(detail&&typeof taskNameDisplay==='function'?taskNameDisplay(detail):'')||source.run_id;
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
 const href='?workspace_id='+encodeURIComponent(taskJourney.workspace||state.workspaceId)+'#/runs/'+encodeURIComponent(source.run_id);
 const html=`<details class="task-source-details"><summary id="task-source-summary"><span class="task-source-label">来源任务</span><strong>${esc(name)}</strong><span class="task-source-chevron" aria-hidden="true">›</span></summary><dl><div><dt>完整名称</dt><dd>${esc(name)}</dd></div><div><dt>原执行智能体</dt><dd>${originalName?esc(originalName)+(originalRevision?' · v'+originalRevision:''):'原配置尚未读取，可打开来源任务核对。'}</dd></div><div><dt>运行 ID</dt><dd class="mono">${esc(source.run_id)}</dd></div></dl><a id="task-source-open" class="text-button" href="${esc(href)}" target="_blank" rel="noopener">打开来源任务（新标签页）${icon('arrow')}</a></details><p class="task-source-scope">已带入初始目标；后续对话和执行结果不复制。</p>`;
 if(node.dataset.content!==html){
  const same=node.dataset.sourceId===source.run_id,expanded=same&&node.querySelector('details')?.open,focused=same&&node.contains(document.activeElement)?document.activeElement.id:null;
  node.innerHTML=html;node.dataset.content=html;node.dataset.sourceId=source.run_id;
  if(expanded)node.querySelector('details').open=true;
  if(focused)document.getElementById(focused)?.focus({preventScroll:true});
 }
}
