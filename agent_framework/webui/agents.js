'use strict';
async function fetchModels(provider,refresh=false){
  const scope=JSON.stringify([state.meta?.tenant,state.meta?.principal]);
  if(state.modelCatalogScope!==scope){state.modelCatalogScope=scope;state.modelCatalogs={};state.modelRequests={};state.modelCatalogFreshness={};}
  state.modelCatalogs ||= {};state.modelRequests ||= {};state.modelCatalogFreshness ||= {};
  const catalogs=state.modelCatalogs,requests=state.modelRequests,freshness=state.modelCatalogFreshness;
  const cached=catalogs[provider],stamp=freshness[provider],now=Date.now();
  if(!refresh&&cached&&stamp?.catalog===cached&&now>=stamp.received&&now<stamp.expires)return cached;
  if(requests[provider])return requests[provider];
  const pending=api('/api/runtime-config/models?provider='+encodeURIComponent(provider)+(refresh?'&refresh=1':''),undefined,30000).then(data=>{
    if(state.modelCatalogScope===scope&&state.modelCatalogs===catalogs){
      const received=Date.now(),fetched=Number.isFinite(data.fetched_at)?data.fetched_at*1000:null;
      // Do not renew the server's five-minute lifetime when reading its cache.
      // Older servers without timestamps get only a short local reuse window.
      const lifetime=fetched===null?60000:Math.max(0,Math.min(300000,fetched+300000-received));
      catalogs[provider]=data;freshness[provider]={catalog:data,received,expires:received+lifetime};
    }
    return data;
  });
  requests[provider]=pending;
  try{return await pending;}finally{if(requests[provider]===pending)delete requests[provider];}
}
function fillModelSelect(select,catalog,current,allowLegacy=false){
  const known=catalog.models.some(m=>m.id===current);
  select.innerHTML=`<option value="">请选择 CLI 模型</option>`+(current&&!known&&allowLegacy?`<option value="${esc(current)}" selected disabled>原配置：${esc(current)}（不在当前目录）</option>`:'')+catalog.models.map(m=>`<option value="${esc(m.id)}" ${m.id===current?'selected':''}>${esc(m.name)}${m.name===m.id?'':' · '+esc(m.id)}</option>`).join('');
  if(!known&&!allowLegacy)select.value='';
}
function fillEffort(select,catalog,model,current){
  const item=catalog.models.find(m=>m.id===model),efforts=item?.efforts||[];
  select.innerHTML=(efforts.length?efforts:[current||'medium']).map(e=>`<option value="${esc(e)}">${esc(e)}</option>`).join('');
  select.value=efforts.includes(current)?current:item?.default_effort||efforts[0]||current||'medium';
}
async function loadRuntimeModels(provider,refresh=false){
  if(provider==='mock')return;
  const select=$('#'+provider+'-model'),status=$('[data-model-status="'+provider+'"]');
  if(!select||!status||select.runtimeModelLoading)return;
  const button=$('[data-model-target="'+provider+'"]');select.runtimeModelLoading=true;select.setAttribute('aria-busy','true');button?.setAttribute('aria-disabled','true');button?.setAttribute('aria-busy','true');if(button)button.textContent='读取中…';
  status.textContent='正在通过 '+runtimeLabel(provider)+' 获取模型…';
  try{const catalog=await fetchModels(provider,refresh);if(!document.contains(select))return;const current=select.value;fillModelSelect(select,catalog,current,true);status.textContent='来源：'+catalog.source+' · '+catalog.models.length+' 个模型'+(catalog.cached?' · 缓存目录':'');if(provider==='codex'){const effort=$('#codex-effort'),value=effort.value;fillEffort(effort,catalog,select.value,value);if(effort.value!==value){effort.insertAdjacentHTML('beforeend',`<option value="${esc(value)}">${esc(value)}（原配置）</option>`);effort.value=value;}}if(typeof refreshFormControls==='function')refreshFormControls();}catch(e){if(document.contains(status))status.textContent=e.message+'；可点击“刷新模型”重试。';}
  finally{select.runtimeModelLoading=false;select.removeAttribute('aria-busy');button?.removeAttribute('aria-disabled');button?.removeAttribute('aria-busy');if(button)button.textContent='刷新模型';if(document.contains(select)&&typeof updateRuntimeModelDescription==='function')updateRuntimeModelDescription(provider);}
}
const agentDefaultPrompts={
  'general-assistant@1.0.0':'根据任务目标与已提供的背景开展工作，自行组织合适的执行步骤，交付清晰、可用的结果。资料不足时说明缺失信息；引用外部事实时注明来源。',
  'change-assessment@2.0.0':'你是一名变更评估助手。根据任务范围内的工具证据识别风险，使用清晰的中文输出可核对的评估结论。',
  'knowledge-answer@1.0.0':'你是一名知识问答助手。根据任务范围内已发布的知识回答问题，使用清晰的中文逐字引用原文并注明来源；证据不足时说明缺失材料。'
};
function agentDefaultPrompt(ref){return agentDefaultPrompts[ref]||agentDefaultPrompts['change-assessment@2.0.0'];}
function syncAgentDomainPrompt(previous,next){const prompt=$('#agent-prompt');if(prompt.value===agentDefaultPrompt(previous))prompt.value=agentDefaultPrompt(next);}
function agentDomainLabel(ref){if(ref&&typeof ref==='object')return ref.processing_domain?.name||'未指定领域';return (state.agentDomains||[]).find(d=>d.id===ref)?.name||(ref==='knowledge-answer@1.0.0'?'知识问答':'变更评估');}
function agentDirectoryDomains(){return [...new Map((state.agents||[]).map(a=>[a.processing_domain?.id||'none',{id:a.processing_domain?.id||'none',name:agentDomainLabel(a)}])).values()];}
function agentEnabledSkillCount(agent){return (agent.skills||[]).filter(s=>s.enabled).length+(agent.skill_bindings||[]).filter(s=>s.enabled).length;}
function filteredAgents(){
  const query=(state.agentSearch||'').trim().toLocaleLowerCase();
  return (state.agents||[]).filter(agent=>{
    const matchStatus=!state.agentStatus||state.agentStatus==='all'||(state.agentStatus==='archived'?agent.archived:!agent.archived);
    const matchDomain=!state.agentDomain||state.agentDomain==='all'||(agent.processing_domain?.id||'none')===state.agentDomain;
    const terms=[agent.name,agent.description,agent.id,agent.model,agentRuntimeLabel(agent.runtime),agent.definition?.identity.role,agent.definition?.identity.owner_team,agentDomainLabel(agent),agent.processing_domain?.description,domainWorkMethod(agent.processing_domain),...(agent.skill_summaries||agent.skill_packages||[]).map(s=>s.package?.name),...(agent.skills||[]).map(s=>s.name)].join(' ').toLocaleLowerCase();
    const matchRuntime=!state.agentRuntime||state.agentRuntime==='all'||state.agentRuntime===agent.runtime;
    return matchStatus&&matchDomain&&matchRuntime&&(!query||terms.includes(query));
  }).sort((a,b)=>state.agentSort==='name'?a.name.localeCompare(b.name,'zh-CN'):state.agentSort==='created'?(a.created_at||0)-(b.created_at||0):(b.updated_at||0)-(a.updated_at||0)||a.name.localeCompare(b.name,'zh-CN'));
}
function agentDirectoryHref(agent,tab='overview'){return '#/agents/'+encodeURIComponent(agent.id)+(tab==='overview'?'':'/'+tab);}
function agentRuntimeLabel(runtime){return runtime==='mock'?'模拟运行':runtimeLabel(runtime);}
function agentStatusBadge(agent){return `<span class="agent-status ${agent.archived?'is-archived':'is-available'}"><span aria-hidden="true"></span>${agent.archived?'已归档':'可用'}</span>`;}
function agentArchivePending(identity){return state.agentArchiveRequests?.has(JSON.stringify([state.workspaceId,identity]))||false;}
function agentArchiveControl(agent){
 const pending=agentArchivePending(agent.id);
 return `<button id="agent-archive-${esc(agent.id)}" type="button" class="${agent.archived?'button primary':'text-button agent-archive-button'}" data-archive-agent="${esc(agent.id)}" ${pending?'disabled aria-busy="true"':''}>${pending?(agent.archived?'恢复中…':'归档中…'):(agent.archived?'恢复使用':'归档智能体')}</button>`;
}
// Layout is a browser preference, independent of the directory's saved query.
const agentLayoutPreference='af-agent-layout';
let agentLayout='list';
try{if(localStorage.getItem(agentLayoutPreference)==='grid')agentLayout='grid';}catch{}
function agentLayoutControls(){
 const options=[['list','列表视图'],['grid','网格视图']];
 return `<div class="agent-layout-controls segmented-control" role="group" aria-label="智能体目录视图">
  ${options.map(([layout,label])=>`<button type="button" id="agent-layout-${layout}" data-agent-layout="${layout}"
   aria-label="${label}" title="${label}" aria-pressed="${agentLayout===layout}" aria-controls="agent-directory-results">${icon(layout)}</button>`).join('')}
 </div>`;
}
function agentAvatar(id){
 // The same ID always gives the same mirrored 5×5 mark, even after a rename.
 let bits=0;
 for(const char of String(id))bits=Math.imul(bits,31)+char.charCodeAt(0);
 bits^=bits>>>16;
 let path='';
 for(let y=0;y<5;y++)for(let x=0;x<5;x++){
  const bit=y*3+Math.min(x,4-x);
  if((bits&(1<<bit))||(x===2&&y===2))path+=`M${5*x} ${5*y}h4v4h-4Z`;
 }
 return `<span class="agent-avatar" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="${path}"/></svg></span>`;
}
function agentDirectoryIdentity(agent){
 const description=agent.description||agent.definition?.identity.role||'尚未添加用途描述';
 return `<a id="agent-open-${esc(agent.id)}" class="agent-row-identity" href="${agentDirectoryHref(agent)}" aria-label="查看 ${esc(agent.name)} 的详情">
  ${agentAvatar(agent.id)}
  <span><span class="agent-row-title"><strong title="${esc(agent.name)}">${esc(agent.name)}</strong><span class="agent-row-version">v${esc(agent.revision)}</span></span>
   <span class="agent-row-description">${esc(description)}</span>
  </span>
 </a>`;
}
function agentDirectoryWork(agent){
 const model=agent.runtime==='mock'?'内置规划器':agent.model||'未配置模型';
 return `<span class="agent-row-runtime">${esc(agentRuntimeLabel(agent.runtime))}</span><span class="agent-row-model">${esc(model)}</span>
  <span class="agent-row-domain">领域 · ${esc(agentDomainLabel(agent))}</span>`;
}
function agentDirectoryActions(agent){
 return `<div class="agent-row-actions">
  ${agent.archived?'':`<button id="agent-new-task-${esc(agent.id)}" type="button" class="button secondary agent-row-task" data-agent-new-task="${esc(agent.id)}" aria-label="使用 ${esc(agent.name)} 创建任务">${icon('play')}<span>开始任务</span></button>`}
  <a id="agent-inspect-${esc(agent.id)}" class="text-button agent-row-inspect" href="${agentDirectoryHref(agent)}" aria-label="打开 ${esc(agent.name)} 的详情">查看详情</a>
 </div>`;
}
function agentDirectoryRow(agent){
 const work=agentDirectoryWork(agent),status=agentStatusBadge(agent);
 return `<tr role="row" id="agent-card-${esc(agent.id)}" class="agent-directory-row">
  <td role="cell">${agentDirectoryIdentity(agent)}
   <div class="agent-row-compact-status">${status}</div>
   <div class="agent-row-compact-work">${work}</div>
  </td>
  <td role="cell" class="agent-col-status">${status}</td>
  <td role="cell" class="agent-col-runtime">${work}</td>
  <td role="cell" class="agent-col-actions">${agentDirectoryActions(agent)}</td>
 </tr>`;
}
function agentDirectoryTile(agent){
 return `<li id="agent-card-${esc(agent.id)}" class="agent-directory-row agent-tile">
  ${agentDirectoryIdentity(agent)}
  <div class="agent-tile-work">${agentDirectoryWork(agent)}</div>
  <div class="agent-tile-footer">${agentStatusBadge(agent)}
   <div class="agent-col-actions">${agentDirectoryActions(agent)}</div>
  </div>
 </li>`;
}
function agentHasFilters(){return !!((state.agentSearch||'').trim()||(state.agentDomain&&state.agentDomain!=='all')||(state.agentRuntime&&state.agentRuntime!=='all'));}
function agentAdvancedFilterCount(){return Number(!!(state.agentDomain&&state.agentDomain!=='all'))+Number(!!(state.agentRuntime&&state.agentRuntime!=='all'))+Number((state.agentSort||'updated')!=='updated');}
function agentDirectoryScopes(){
 const agents=state.agents||[],available=agents.filter(a=>!a.archived).length,current=state.agentStatus||'all';
 return [['all','全部',agents.length],['available','可用',available],['archived','已归档',agents.length-available]].map(([id,label,count])=>`<button type="button" id="agent-scope-${id}" data-agent-scope="${id}" aria-pressed="${id===current}">${label}<span>${count}</span></button>`).join('');
}
function agentDirectoryResults(agents){
 if(!agents.length)return `<section class="agent-directory-empty" aria-label="没有匹配的智能体">${icon('search')}<h2>${state.agentStatus==='archived'&&!agentHasFilters()?'还没有归档的智能体':'没有找到匹配的智能体'}</h2><p>${state.agentStatus==='archived'&&!agentHasFilters()?'归档后可在这里查看配置，或恢复使用。':'试试其他名称、岗位或模型，或清除条件重新查找。'}</p><button type="button" class="button secondary" data-action="clear-agent-filter">查看全部智能体</button></section>`;
 if(agentLayout==='grid')return `<ul role="list" class="agent-directory-grid" aria-label="当前工作空间的智能体目录">${agents.map(agentDirectoryTile).join('')}</ul>`;
 return `<table role="table" class="agent-directory-table"><caption class="sr-only">当前工作空间的智能体目录</caption><thead role="rowgroup"><tr role="row"><th scope="col">智能体</th><th scope="col" class="agent-col-status">状态</th><th scope="col" class="agent-col-runtime">执行方式与领域</th><th scope="col" class="agent-col-actions">操作</th></tr></thead><tbody role="rowgroup">${agents.map(agentDirectoryRow).join('')}</tbody></table>`;
}
// All three branches are pinned to the same saved agent version.
function agentPortrait(){
 return `<svg viewBox="0 0 206 164" aria-hidden="true" class="agent-portrait" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <g stroke="var(--blue)" opacity=".3">
   <ellipse cx="102" cy="129" rx="83" ry="24" stroke-dasharray="3 6"/>
   <ellipse cx="102" cy="129" rx="68" ry="18"/>
   <path d="M25 57h17M12 69h21M173 108h17M164 116h17M36 24v12m-6-6h12m124 5v16m-8-8h16" stroke-width="2"/>
  </g>
  <ellipse cx="102" cy="131" rx="41" ry="9" fill="var(--blue)" opacity=".16"/>
  <g stroke="#136253" stroke-width="2.2">
   <path d="M102 45V18"/><circle cx="102" cy="16" r="6" fill="#80eac1"/>
   <path d="M69 82q0 41 13 43 22 6 40 0 12-4 13-43" fill="#80d3b6"/>
   <path d="M72 96q1 29 14 30h24q12-1 13-28" fill="#dcfff1" stroke="none"/>
   <rect x="44" y="56" width="116" height="29" rx="12" fill="#56bea0"/>
   <rect x="53" y="31" width="98" height="70" rx="28" fill="#83dabb"/>
   <rect x="54" y="32" width="88" height="64" rx="25" fill="#e2fff4" stroke="none"/>
   <rect x="63" y="46" width="73" height="40" rx="17" fill="#133d37"/>
   <path d="M68 61q2-10 13-10h29" opacity=".35" stroke="#90e8c4"/>
   <path d="M85 62v8m29-8v8" stroke-width="6" stroke="#8affd3"/>
   <path d="M96 72q4 4 8 0" stroke="#8affd3"/>
   <path d="M68 94q-18 5-18 16a8 8 0 0 0 14 5l11-13M138 93q14-9 14-17a8 8 0 0 1 16 1q-1 15-21 28Z" fill="#b1f7dd"/>
   <path d="M92 111h14m-14 5h8" stroke-width="2.5"/>
  </g>
  <circle cx="32" cy="134" r="3" fill="var(--blue)"/><circle cx="181" cy="78" r="4" fill="var(--progress)"/>
 </svg>`;
}
function agentPreviewIndex(matches){
 const saved=state.agentPreview;
 return saved?.scope===agentDirectoryScope()?Math.max(0,matches.findIndex(agent=>agent.id===saved.id)):0;
}
function agentPreview(matches){
 if(!matches.length)return '';
 const index=agentPreviewIndex(matches),agent=matches[index];
 const skills=agentEnabledSkillCount(agent);
 const connections=[
  ['terminal','执行方式',agent.runtime==='mock'?'模拟运行 · 内置规划器':agentRuntimeLabel(agent.runtime)+(agent.model?' · '+agent.model:'')],
  ['box','处理领域',agentDomainLabel(agent)],
  ['puzzle','启用技能',skills?skills+' 项':'暂未启用']
 ];
 return `<div class="agent-preview-content">
  ${agentPortrait()}
  <div class="agent-preview-summary">
   <div class="agent-preview-label">配置预览<span>v${esc(agent.revision)}</span>${agentStatusBadge(agent)}</div>
   <button type="button" id="agent-preview-locate" data-agent-locate="${esc(agent.id)}" aria-label="在目录中定位 ${esc(agent.name)}" title="在目录中定位 ${esc(agent.name)}"><span>${esc(agent.name)}</span>${icon('arrow')}</button>
   ${matches.length>1?`<div class="agent-preview-pager">
    <button id="agent-preview-prev" type="button" data-preview-step="-1" aria-label="预览上一个智能体">${icon('arrow')}</button>
    <span>${index+1} / ${matches.length}</span>
    <button id="agent-preview-next" type="button" data-preview-step="1" aria-label="预览下一个智能体">${icon('arrow')}</button>
   </div>`:''}
  </div>
  <svg class="agent-preview-branches" aria-hidden="true" viewBox="0 0 100 120" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="1.5">
   <path d="M0 60H100M23 60C65 60 38 20 77 20H100M23 60C65 60 38 100 77 100H100" vector-effect="non-scaling-stroke"/>
   <circle cx="23" cy="60" r="4" fill="var(--surface)"/>
  </svg>
  <dl>${connections.map(([symbol,label,value])=>`<div><dt>${icon(symbol)}${label}</dt><dd title="${esc(value)}">${esc(value)}</dd></div>`).join('')}</dl>
 </div>`;
}
function updateAgentDirectory(){
 const results=$('#agent-directory-results');if(!results)return;
 saveAgentDirectoryEntry(true);
 const matches=filteredAgents();
 results.innerHTML=agentDirectoryResults(matches);
 const preview=$('#agent-preview');if(preview)preview.innerHTML=agentPreview(matches);
 $('#agent-filter-summary').textContent=`显示 ${matches.length} / ${(state.agents||[]).length} 个智能体`;
 const scopes=$('#agent-directory-scopes');if(scopes){$$('[data-agent-scope]',scopes).forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.agentScope===(state.agentStatus||'all'))));}
 const clear=$('#agent-clear-filters');if(clear)clear.disabled=!agentHasFilters();
 const toggle=$('#agent-filter-toggle');if(toggle){const count=agentAdvancedFilterCount();toggle.setAttribute('aria-expanded',String(!!state.agentFiltersOpen));toggle.innerHTML=`${icon('sliders')}筛选与排序${count?`<span>${count}</span>`:''}`;}
}
function firstAgentPanel(){
 if(readAgentDraft())return '';
 return `<section class="agent-first-empty">
  <div class="agent-intro"><div>
  <h2>让第一个智能体加入工作</h2>
  <p>选择处理领域，写下职责与工作指令。保存后就可以交办任务。</p>
  <button id="agent-first-create" type="button" class="button primary" data-action="new-agent">${icon('plus')}创建智能体</button>
  </div>${agentPortrait()}</div>
  ${onboardingExamples()}
 </section>`;
}
function agentDirectoryCatalog(agents){
 const matches=filteredAgents(),domains=agentDirectoryDomains(),runtimes=[...new Set(agents.map(a=>a.runtime))];
 const advanced=agentAdvancedFilterCount();
 return `<section class="agent-directory-surface" aria-label="智能体目录">
  <section id="agent-preview" aria-live="polite" aria-atomic="true" aria-label="智能体配置预览">${agentPreview(matches)}</section>
  <div class="agent-directory-controls">
   <div id="agent-directory-scopes" class="agent-directory-scopes segmented-control" role="group" aria-label="按智能体状态筛选">${agentDirectoryScopes()}</div>
   <label class="filter-input agent-directory-search">${icon('search')}<span class="sr-only">搜索智能体</span>
    <input id="agent-search" type="search" maxlength="2000" value="${esc(state.agentSearch||'')}" aria-label="搜索智能体名称、岗位、团队或模型" placeholder="搜索名称、岗位、模型…" autocomplete="off">
   </label>
   ${agentLayoutControls()}
  </div>
  <div class="agent-directory-query">
   <span id="agent-filter-summary" role="status" aria-live="polite">显示 ${matches.length} / ${agents.length} 个智能体</span>
   <button type="button" id="agent-filter-toggle" class="button secondary agent-filter-toggle" data-agent-filter-toggle aria-expanded="${!!state.agentFiltersOpen}" aria-controls="agent-directory-filters">${icon('sliders')}筛选与排序${advanced?`<span>${advanced}</span>`:''}</button>
   <div id="agent-directory-filters" class="agent-directory-filters" ${state.agentFiltersOpen?'data-open="true"':''}>
    <label><span>处理领域</span><select id="agent-domain-filter" aria-label="按智能体处理领域筛选">
     <option value="all">全部领域</option>
     ${state.agentDomain&&state.agentDomain!=='all'&&!domains.some(d=>d.id===state.agentDomain)?`<option value="${esc(state.agentDomain)}" selected disabled>原领域暂无智能体</option>`:''}
     ${domains.map(d=>`<option value="${esc(d.id)}" ${state.agentDomain===d.id?'selected':''}>${esc(d.name)}</option>`).join('')}
    </select></label>
    <label><span>执行方式</span><select id="agent-runtime-filter" aria-label="按执行方式筛选">
     <option value="all">全部执行方式</option>
     ${state.agentRuntime&&state.agentRuntime!=='all'&&!runtimes.includes(state.agentRuntime)?`<option value="${esc(state.agentRuntime)}" selected disabled>原执行方式暂无智能体</option>`:''}
     ${runtimes.map(runtime=>`<option value="${esc(runtime)}" ${state.agentRuntime===runtime?'selected':''}>${esc(agentRuntimeLabel(runtime))}</option>`).join('')}
    </select></label>
    <label class="agent-sort-label"><span>排序</span><select id="agent-sort" aria-label="智能体排序">
     ${[['updated','最近更新'],['name','名称 A–Z'],['created','最早创建']].map(([id,label])=>`<option value="${id}" ${(state.agentSort||'updated')===id?'selected':''}>${label}</option>`).join('')}
    </select></label>
    <button type="button" id="agent-clear-filters" class="text-button" data-clear-agent-filters ${agentHasFilters()?'':'disabled'}>清除条件</button>
   </div>
  </div>
  <div id="agent-directory-results">${agentDirectoryResults(matches)}</div>
 </section>`;
}
function agentsPage(){
 if(state.selected)return agentDetailPage();
 const agents=state.agents||[],notice=agentDirectoryHistoryNotice();
 return `<div class="agent-directory-page">
  <div class="page-head agent-directory-head">
   <div><h1>智能体</h1><p>管理工作指令和执行方式。任务会保留启动时的智能体版本。</p></div>
   <button type="button" class="button ${agents.length?'primary':'secondary'}" data-action="new-agent">${icon('plus')}创建智能体</button>
  </div>
  ${typeof domainAgentReturnBanner==='function'?domainAgentReturnBanner():''}
  ${typeof agentDraftNotice==='function'?agentDraftNotice():''}
  ${typeof agentSavedNotice==='function'?agentSavedNotice():''}
  <p id="agent-directory-history-note" class="field-help agent-directory-history-note" role="status" ${notice?'':'hidden'}>${esc(notice)}</p>
  ${agents.length?agentDirectoryCatalog(agents):firstAgentPanel()}
 </div>`;
}
const agentDetailTabs=[['overview','概览','agent'],['instructions','工作指令','file'],['skills','技能','puzzle'],['activity','任务记录','clock']];
function agentDetailPage(){
 const agent=(state.agents||[]).find(a=>a.id===state.selected);
 if(!agent)return `<section class="panel agent-detail-missing"><a class="text-button" href="#/agents">${icon('arrow')}返回智能体</a><h1 id="agent-detail-heading">找不到这个智能体</h1><p>它可能属于其他工作空间，或已不可用。返回目录查看当前空间的智能体。</p></section>`;
 const saved=state.agentSavedNotice?.id===agent.id&&state.agentSavedNotice?.workspace===state.workspaceId;
 const returning=saved&&typeof taskJourney!=='undefined'&&taskJourney.returnToTask&&taskJourney.workspace===state.workspaceId;
 const tab=state.agentDetailTab||'overview',definition=agent.definition,back=state.agentListReturn?.workspace===state.workspaceId?state.agentListReturn:null;
 return `<div class="agent-detail-page"><a class="agent-back-link" id="agent-back-to-list" href="#/agents">${icon('arrow')}返回智能体${back?.query?`<span> / 返回搜索结果</span>`:''}</a><header class="agent-detail-header"><div class="agent-detail-identity">${agentAvatar(agent.id)}<div><p class="agent-profile-version">配置 v${agent.revision}${agent.updated_at?' · 更新于 '+time(agent.updated_at):''}</p><div class="agent-detail-title"><h1 id="agent-detail-heading">${esc(agent.name)}</h1>${agentStatusBadge(agent)}</div><p>${esc(agent.description||'尚未添加用途描述')}</p><div class="agent-detail-meta"><span>${esc(agentRuntimeLabel(agent.runtime))}</span><span>${esc(agent.runtime==='mock'?'内置规划器':agent.model||'未配置模型')}</span><span>${esc(agentDomainLabel(agent))}</span></div></div></div><div class="toolbar">${agent.archived?agentArchiveControl(agent):`<button type="button" id="agent-detail-edit-main-${esc(agent.id)}" class="button secondary" data-edit-agent="${esc(agent.id)}">${icon('sliders')}编辑配置</button><button type="button" id="${saved?'agent-saved-use-':'agent-new-task-'}${esc(agent.id)}" class="button primary" ${saved?'data-agent-saved-use':'data-agent-new-task'}="${esc(agent.id)}">${icon('plus')}${returning?'返回任务':'开始任务'}</button>`}</div></header>${agent.archived?'<div class="notice" role="status">此智能体已归档。历史任务与配置仍可查看，恢复后可创建新任务。</div>':''}${typeof agentDraftNotice==='function'?agentDraftNotice():''}${typeof agentSavedNotice==='function'?agentSavedNotice():''}<div class="agent-detail-layout"><details class="agent-detail-inspector" data-key="agent-inspector-${esc(agent.id)}"><summary id="agent-summary-${esc(agent.id)}">配置摘要与管理</summary><div class="agent-inspector-body"><dl>${fact('处理领域',agentDomainLabel(agent))}${agent.processing_domain?fact('领域版本','v'+agent.processing_domain.revision):''}${fact('岗位角色',definition?.identity.role||'默认岗位')}${fact('执行方式',agentRuntimeLabel(agent.runtime))}${fact('模型',agent.runtime==='mock'?'内置规划器':agent.model||'未配置')}${fact('当前版本','v'+agent.revision)}${fact('更新于',time(agent.updated_at,true))}</dl><p class="agent-version-note">新任务会固定当前配置版本。修改配置不会改变历史任务。</p><div class="agent-inspector-actions"><button type="button" class="text-button" data-compile-agent="${esc(agent.id)}">${icon('check')}检查配置</button><a class="text-button" href="#/evaluations/${encodeURIComponent(agent.id)}">${icon('shield')}查看岗位评测</a><button type="button" class="text-button" data-clone-agent="${esc(agent.id)}">${icon('copy')}复制智能体</button></div><details class="agent-detail-technical" data-key="agent-technical-${esc(agent.id)}"><summary id="agent-technical-summary-${esc(agent.id)}">更多配置</summary><dl>${fact('Agent ID',agent.id,true)}${fact('创建于',time(agent.created_at,true))}${fact('受控读取',(definition?.native_read_refs?.length||0)+' 项')}${fact('历史 MCP',(agent.mcp_servers||[]).filter(s=>s.enabled).length+' 项启用')}</dl>${(agent.mcp_servers||[]).some(s=>s.enabled)?'<p class="inline-error">历史 MCP 需迁移，请编辑配置后检查。</p>':''}</details>${!agent.archived?agentArchiveControl(agent):''}</div></details><div class="agent-detail-main"><nav class="agent-detail-tabs" role="tablist" aria-label="智能体详情">${agentDetailTabs.map(([id,label,glyph])=>`<a id="agent-detail-tab-${id}" href="${agentDirectoryHref(agent,id)}" role="tab" aria-selected="${id===tab}" aria-controls="agent-detail-panel" tabindex="${id===tab?0:-1}" data-agent-detail-tab="${id}">${icon(glyph)}${label}</a>`).join('')}</nav><section id="agent-detail-panel" role="tabpanel" aria-labelledby="agent-detail-tab-${tab}" tabindex="0">${agentDetailPanel(agent,tab)}</section></div></div></div>`;
}
function captureAgentInstructionReading(){
 const block=$('.agent-instructions-content'),selection=document.getSelection(),node=block?.firstChild;
 if(!node||node.nodeType!==Node.TEXT_NODE||!selection||selection.isCollapsed||selection.anchorNode!==node||selection.focusNode!==node||$('dialog[open]'))return null;
 return {key:block.dataset.readingKey,text:block.textContent,anchor:selection.anchorOffset,focus:selection.focusOffset};
}
function restoreAgentInstructionReading(saved){
 if(!saved||$('dialog[open]'))return;
 const block=$('.agent-instructions-content'),node=block?.firstChild,selection=document.getSelection();
 if(!node||node.nodeType!==Node.TEXT_NODE||block.dataset.readingKey!==saved.key||block.textContent!==saved.text||!selection||!selection.isCollapsed)return;
 const top=window.scrollY;selection.setBaseAndExtent(node,saved.anchor,node,saved.focus);window.scrollTo({top,behavior:'instant'});
}
document.addEventListener('click',event=>{
 if(event.target.closest('#agent-instruction-copy'))copyDisplayedText($('.agent-instructions-content'),'工作指令');
});
function agentDetailEditAction(agent,label,section,button=false){return agent.archived?'':`<button id="agent-detail-edit-${section}-${esc(agent.id)}" type="button" class="${button?'button secondary':'text-button'}" data-edit-agent="${esc(agent.id)}" data-agent-edit-section="${section}">${label}</button>`;}
function agentDetailPanel(agent,tab){
 const definition=agent.definition;
 if(tab==='instructions')return `<section class="agent-detail-section"><div class="agent-section-heading"><div><h2>工作指令</h2><p>${agent.prompt?Array.from(agent.prompt).length+' 个字符 · '+agent.prompt.split(/\r?\n/).length+' 行':'尚未配置工作指令'}</p></div><div class="agent-instruction-actions">${agent.prompt?`<button type="button" class="text-button" id="agent-instruction-copy">${icon('copy')}复制指令</button>`:''}<button type="button" class="text-button" id="agent-instruction-history" data-instruction-open="${esc(agent.id)}" aria-haspopup="dialog">指令历史</button>${agentDetailEditAction(agent,'编辑指令','runtime')}</div></div><div class="agent-instructions-content" data-reading-key="${esc(JSON.stringify([state.meta?.tenant,state.meta?.principal,state.workspaceId,agent.id,agent.revision]))}">${esc(agent.prompt||'尚未配置工作指令')}</div></section>`;
 if(tab==='skills'){
  const packages=(agent.skill_summaries||agent.skill_packages||[]).filter(s=>s.enabled),legacy=(agent.skills||[]).filter(s=>s.enabled);
  return `<section class="agent-detail-section"><div class="agent-section-heading"><div><h2>工作技能</h2><p>额外技能固定到发布版本，供任务按需使用。</p></div>${packages.length||legacy.length?agentDetailEditAction(agent,'配置技能','skills'):''}</div>${packages.length||legacy.length?`<div class="agent-detail-skills">${packages.map(s=>`<article><span class="agent-skill-icon">${icon('puzzle')}</span><div><h3>${esc(s.package?.name||s.skill_id)}</h3><p>固定发布版本 v${s.version}</p><p>${esc(s.package?.metadata?.description||'')}</p><details class="agent-skill-description"><summary>查看技能说明</summary><div>${esc(s.package?.body||'尚无补充说明')}</div></details></div></article>`).join('')}${legacy.map(s=>`<article><span class="agent-skill-icon">${icon('puzzle')}</span><div><h3>${esc(s.name)}</h3><p>兼容内联方法</p><details><summary>查看方法</summary><p>${esc(s.instructions)}</p></details></div></article>`).join('')}</div>`:`<div class="agent-tab-empty">${icon('puzzle')}<h3>尚未添加额外技能</h3><p>已保留${esc(agentDomainLabel(agent))}的内置方法。需要时可在配置中绑定已发布的技能。</p>${agentDetailEditAction(agent,'添加技能','skills',true)}</div>`}</section>`;
 }
 if(tab==='activity'){
  const runs=state.agentRuns||[];
  return `<section class="agent-detail-section"><div class="agent-section-heading"><div><h2>任务记录</h2><p>当前页 ${runs.length} 条运行，保留执行时的配置版本；可进入完整列表继续筛选。</p></div></div>${runs.length?`<div class="agent-activity-list">${runs.map(run=>`<a href="#/runs/${encodeURIComponent(run.run_id)}"><span class="agent-activity-icon">${icon('file')}</span><span><strong>${esc(run.goal)}</strong><small>${esc(time(run.created_at))} · 配置 v${run.agent_revision||'—'}</small></span>${statusPill(run.status)}${icon('arrow')}</a>`).join('')}</div><a class="button secondary agent-all-runs" href="#/runs" data-agent-run-filter="${esc(agent.id)}">查看全部任务 ${icon('arrow')}</a>`:`<div class="agent-tab-empty">${icon('clock')}<h3>还没有任务记录</h3><p>交给它第一个任务，在这里跟进执行状态与结果。</p>${agent.archived?'':`<button type="button" class="button secondary" data-agent-new-task="${esc(agent.id)}">开始任务</button>`}</div>`}</section>`;
 }
 const duties=definition?.responsibilities||[],standards=definition?.standard_refs||[];
 return `<section class="agent-detail-section"><div class="agent-section-heading"><div><h2>它能帮你做什么</h2><p>${esc(agent.processing_domain?.description||agent.description||agentDomainLabel(agent)+'岗位助理')}</p></div></div>${duties.length?`<ol class="agent-duty-list">${duties.map((d,i)=>`<li><span>${String(i+1).padStart(2,'0')}</span><div><h3>${esc(d.description)}</h3><p>交付：${esc(deliverableLabels[d.deliverable_ref]||d.deliverable_ref)}</p><small>验收：${(d.check_refs||[]).map(ref=>esc(checkLabels[ref]||ref)).join('、')||'未配置'}</small></div></li>`).join('')}</ol>`:'<p>历史岗位将在检查配置时补齐默认职责。</p>'}</section><section class="agent-detail-section"><h2>执行标准</h2><p class="agent-section-copy">结果按岗位标准检查，业务写入在任务中单独授权。</p>${standards.length?`<ul class="agent-standard-list">${standards.map(ref=>`<li>${icon('shield')}<span>${esc(roleLabels[ref]?.[0]||ref)}</span></li>`).join('')}</ul>`:'<p class="muted">尚未配置执行标准。</p>'}<a class="text-button" href="${agentDirectoryHref(agent,'instructions')}">查看完整工作指令${icon('arrow')}</a></section>`;
}
const agentConfigSections=[['identity','基本信息','名称、角色与业务领域'],['runtime','模型与指令','选择模型与工作要求'],['advanced','确认配置','预览与可选调整']];
function initAgentFormLayout(){
  const form=$('#agent-form');if(form.dataset.organized)return;form.dataset.organized='true';form.noValidate=true;
  const head=$('.dialog-head',form),intro=head.nextElementSibling;
  intro.id='agent-config-intro';intro.className='agent-config-overview';intro.textContent='填写必要信息，确认后保存；可选配置可按需调整。';intro.hidden=true;
  $('#agent-dialog').setAttribute('aria-describedby','agent-config-intro');
  const nameGrid=$('#agent-name').closest('.form-grid'),description=$('#agent-description').closest('label'),runtime=$('#agent-runtime').closest('label');
  const identity=$('#agent-role').closest('section'),duties=$('#agent-duties').closest('section'),standards=$('#agent-standards').closest('section');
  const model=$('#agent-model').closest('label'),modelStatus=$('#agent-model-status'),runtimeOptions=$('#agent-runtime-options'),effort=$('#agent-effort-label');
  const prompt=$('#agent-prompt').closest('label'),promptHelp=prompt.nextElementSibling;
  const skills=$('#agent-skills').closest('section'),advanced=$('#agent-definition').closest('details'),mcps=$('#agent-mcps').closest('section');
  const nav=document.createElement('div');nav.className='agent-config-tabs';nav.setAttribute('role','tablist');nav.setAttribute('aria-label','Agent 配置分区');
  nav.innerHTML=agentConfigSections.map(([id,label,detail],index)=>`<button type="button" class="agent-config-tab" id="agent-config-tab-${id}" role="tab" aria-controls="agent-config-panel-${id}" aria-selected="${index===0}" tabindex="${index===0?0:-1}" data-agent-config-tab="${id}"><span class="agent-step-number" aria-hidden="true">${index+1}</span><span class="agent-step-copy"><span>${label}</span><small>${detail}</small></span><span class="agent-step-status" id="agent-step-status-${id}" aria-hidden="true"></span></button>`).join('');
  const progress=document.createElement('div');progress.className='agent-config-progress';progress.innerHTML='<progress id="agent-config-progress" max="3" value="0" aria-label="必需配置完成进度"></progress><span id="agent-config-progress-text"></span>';intro.after(progress);progress.after(nav);
  const panels={};let previous=nav;
  for(const [id,label]of agentConfigSections){const panel=document.createElement('section');panel.id='agent-config-panel-'+id;panel.className='agent-config-panel';panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby','agent-config-tab-'+id);panel.tabIndex=0;panel.hidden=id!=='identity';previous.after(panel);previous=panel;panels[id]=panel;}
  nameGrid.classList.add('agent-name-grid');panels.identity.append(nameGrid,identity);
  const personalize=document.createElement('details');personalize.id='agent-personalize';personalize.className='agent-review-options';personalize.innerHTML='<summary>补充用途与岗位 <small>选填，已提供默认岗位</small></summary>';personalize.append(description,$('#agent-role').closest('label'));panels.identity.append(personalize);$('#role-identity-title').classList.add('sr-only');panels.runtime.append(runtime,$('#agent-execution-mode'),model,modelStatus,effort,prompt,promptHelp);
  const tuning=document.createElement('details');tuning.id='agent-runtime-tuning';tuning.className='agent-review-options';tuning.innerHTML='<summary>执行参数 <small>可选</small></summary>';tuning.append(runtimeOptions);panels.runtime.append(tuning);
  if(typeof initAgentExperience==='function')initAgentExperience();
  const dutyDetails=document.createElement('details');dutyDetails.id='agent-review-duties';dutyDetails.className='agent-review-options';dutyDetails.innerHTML='<summary>职责与验收标准 <small>已按领域配置，可调整</small></summary>';dutyDetails.append(duties,standards);
  const skillDetails=document.createElement('details');skillDetails.id='agent-review-skills';skillDetails.className='agent-review-options';skillDetails.innerHTML='<summary>添加技能 <small>可选</small></summary>';skillDetails.append(skills);
  panels.advanced.append(dutyDetails,skillDetails,advanced,mcps);
  const skillContext=document.createElement('section');skillContext.id='agent-skill-context';skillContext.className='agent-skill-context';$('#agent-skills').before(skillContext);
  const review=document.createElement('section');review.id='agent-review-summary';review.className='agent-review-summary';panels.advanced.prepend(review);
  const recovery=$('#agent-save-recovery');if(recovery)panels.advanced.prepend(recovery);
  for(const panel of Object.values(panels)){const summary=document.createElement('aside');summary.className='agent-live-summary';summary.setAttribute('aria-label','配置摘要');panel.append(summary);}
  const guidance=document.createElement('p');guidance.id='agent-next-guidance';guidance.className='agent-next-guidance';guidance.setAttribute('role','status');guidance.setAttribute('aria-live','polite');previous.after(guidance);
  for(const panel of Object.values(panels)){const notes=document.createElement('div');notes.className='agent-editor-notes';panel.append(notes);}
  if(typeof MutationObserver!=='undefined'){const observer=new MutationObserver(scheduleAgentConfigurationRefresh);observer.observe($('#agent-skills'),{childList:true,subtree:true});observer.observe($('#agent-legacy-skills'),{childList:true,subtree:true});}
  const mcpDetails=document.createElement('details');mcpDetails.className='agent-extension agent-legacy-mcps';const mcpSummary=document.createElement('summary');mcpSummary.textContent='历史 MCP 配置与迁移';mcpDetails.append(mcpSummary);mcps.before(mcpDetails);mcpDetails.append(mcps);
  const stateLine=document.createElement('p');stateLine.id='agent-form-state';stateLine.className='agent-form-state';stateLine.setAttribute('role','status');stateLine.setAttribute('aria-live','polite');
  nav.before(stateLine);
  const navigation=document.createElement('div');navigation.className='agent-config-navigation';navigation.innerHTML='<button type="button" class="button secondary" data-agent-config-direction="-1">上一步</button><button type="button" class="button primary" data-agent-config-direction="1">下一步</button>';
  $('.dialog-foot',form).prepend(navigation);
  $('#agent-model').setAttribute('aria-describedby','agent-model-status');$('#agent-model-status').setAttribute('aria-live','polite');
  $('#agent-compile-dialog').setAttribute('aria-labelledby','inspection-title');
}
function syncAgentEditorNotes(){
 const panel=$('#agent-config-panel-'+state.agentConfigSection),notes=panel?.querySelector('.agent-editor-notes');if(!notes)return;
 const guidance=$('#agent-next-guidance'),draft=$('#agent-draft-status');
 if(guidance&&guidance.parentElement!==notes)notes.append(guidance);
 if(draft){const alert=draft.dataset.state==='error';if(alert){const form=$('#agent-form');if(draft.parentElement!==form)form.insertBefore(draft,form.querySelector(':scope>.dialog-foot'));}else if(draft.parentElement!==notes)notes.append(draft);}
}
function selectAgentConfigSection(id,focusTab=false){
  if(['skills','responsibilities'].includes(id)){const details=$('#agent-review-'+(id==='skills'?'skills':'duties'));if(details)details.open=true;id='advanced';}
  if(!agentConfigSections.some(([key])=>key===id))return;
  state.agentConfigScroll||={};const previous=$('#agent-config-panel-'+state.agentConfigSection);if(previous&&!previous.hidden)state.agentConfigScroll[state.agentConfigSection]=previous.scrollTop;
  state.agentConfigSection=id;if(id==='advanced')state.agentReviewVisited=true;
  $$('[data-agent-config-tab]').forEach(tab=>{const active=tab.dataset.agentConfigTab===id;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;tab.classList.toggle('active',active);});
  agentConfigSections.forEach(([key])=>{const panel=$('#agent-config-panel-'+key);panel.hidden=key!==id;});
  const index=agentConfigSections.findIndex(([key])=>key===id);
  $('[data-agent-config-direction="-1"]').disabled=index===0;$('[data-agent-config-direction="-1"]').hidden=index===0;$('[data-agent-config-direction="1"]').disabled=index===agentConfigSections.length-1;
  refreshAgentConfiguration();agentSetSaveAvailability();if(typeof refreshFormControls==='function')refreshFormControls();
  const panel=$('#agent-config-panel-'+id),top=state.agentConfigScroll[id]||0,session=state.agentEditorSession;panel.scrollTop=top;
  if(focusTab){const tab=$('#agent-config-tab-'+id);tab.focus({preventScroll:true});tab.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});}
  // Picker visibility and textarea sizing settle in refreshFormControls' queued
  // pass. Restore against that final geometry without overriding field focus.
  const focus=document.activeElement;queueMicrotask(()=>{if(session===state.agentEditorSession&&state.agentConfigSection===id&&$('#agent-dialog').open&&document.activeElement===focus&&!panel.contains(focus))panel.scrollTop=top;});
}
function agentFieldLabel(field){
 const named={'agent-name':'智能体名称','agent-role':'岗位角色','agent-domain':'处理领域','agent-model':'CLI 模型','agent-prompt':'行为指令','agent-timeout':'模型超时','agent-attempts':'输出修复上限'};
 return named[field.id]||field.closest('label')?.childNodes[0]?.textContent.trim()||'当前配置';
}
function agentModelUnavailable(field){const provider=$('#agent-runtime').value;return provider!=='mock'&&(field?.id!=='agent-effort'||provider==='codex')&&!!field?.selectedOptions?.[0]?.disabled;}
function checkAgentTimeout(){const field=$('#agent-timeout');field?.setCustomValidity?.(field.value!==''&&Number(field.value)<=0?'模型超时须大于 0 秒，可以填写小数。':'');}
function agentConfigurationSteps(){
 if(!state.roleDefinition||!state.roleCatalog)return [];
 checkAgentTimeout();
 const steps=agentConfigSections.map(([id,label])=>({id,label,issues:[],optional:false,busy:id==='runtime'&&!!(state.agentModelLoading||state.agentRoleLoading)||id==='identity'&&!!state.agentDomainSaving}));
 const add=issue=>{if(['responsibilities','skills'].includes(issue.section))issue={...issue,section:'advanced'};const step=steps.find(item=>item.id===issue.section);if(step&&!step.issues.some(item=>item.code===issue.code&&item.fields[0]===issue.fields[0]))step.issues.push(issue);};
 for(const step of steps){
  for(const field of $$('input,select,textarea',$('#agent-config-panel-'+step.id))){
   if(field.disabled||!field.willValidate)continue;
   if(!field.validity.valid)add({section:step.id,code:'native',message:'请检查'+agentFieldLabel(field)+'：'+field.validationMessage,fields:[field],source:'native'});
   else if(field.required&&['text','textarea'].includes(field.type)&&!field.value.trim())add({section:step.id,code:'trim',message:'请填写'+agentFieldLabel(field)+'，不能只输入空格。',fields:[field],source:'trim'});
  }
 }
 roleDefinitionIssues().forEach(add);
 for(const id of ['agent-model','agent-effort']){const field=$('#'+id);if(agentModelUnavailable(field))add({section:'runtime',code:'unavailable-'+id,message:id==='agent-model'?'该模型尚未通过当前目录核对，请刷新目录或重新选择。':'该推理强度不在当前模型的可选项中，请重新选择。',fields:[field],source:'model'});}
 const choices=typeof selectableSkillVersions==='function'?selectableSkillVersions():[];
 for(const [index,binding]of(state.agentSkillBindings||[]).entries()){
  const field=$('#agent-skill-select-'+index),available=choices.some(choice=>choice.skill_id===binding.skill_id&&choice.version===binding.version);
  if(!binding.skill_id||!Number.isInteger(binding.version))add({section:'skills',code:'binding-'+index,message:'请选择 Skill '+(index+1)+' 的固定发布版本，或移除此空绑定。',fields:[field].filter(Boolean),source:'skill'});
  else if(binding.enabled&&!available)add({section:'skills',code:'binding-unavailable-'+index,message:'Skill '+(index+1)+' 的版本已撤回或归档，请停用、移除或选择可用版本。',fields:[field].filter(Boolean),source:'skill'});
 }
 for(const row of $$('#agent-mcps .mcp-row')){const field=$('[data-field="args"]',row);try{if(!Array.isArray(JSON.parse(field.value||'[]')))throw Error();}catch{add({section:'advanced',code:'mcp-json',message:'MCP 参数必须是有效的 JSON 数组。',fields:[field],source:'mcp-json'});}}
 return steps;
}
function scheduleAgentConfigurationRefresh(){
 if(state.agentProgressQueued)return;state.agentProgressQueued=true;
 queueMicrotask(()=>{state.agentProgressQueued=false;if(state.agentComposing||state.composing)return;refreshAgentConfiguration();});
}
function refreshAgentLiveSummary(){
 const form=$('#agent-form'),name=$('#agent-name').value.trim(),runtime=$('#agent-runtime').value,modelSelect=$('#agent-model'),prompt=$('#agent-prompt').value.trim();
 const model=runtime==='mock'?'内置规划器':modelSelect.selectedOptions[0]?.textContent||modelSelect.value||'未选择模型',modelReady=runtime==='mock'||!!modelSelect.value&&!agentModelUnavailable(modelSelect)&&!agentModelUnavailable($('#agent-effort'));
 const current=state.agentSaveRecovery?.latest,revision=current?'已保存 v'+current.revision+(current.archived?' · 已归档':''):form.dataset.id?'保存后 v'+(Number(form.dataset.revision||0)+1):'创建后 v1';
 const checks=[[!!name,name?'基本信息已填写':'待填写智能体名称'],[modelReady,modelReady?'运行时与模型已选择':'待选择可用的模型配置'],[!!prompt,prompt?'工作指令已填写':'待填写工作指令']];
 const pending=checks.filter(([done])=>!done);
 const markup=`<div class="agent-live-summary-head"><span class="agent-summary-avatar">${icon('agent')}</span><div><strong>${esc(name||'未命名智能体')}</strong><small>${esc(agentEditorDomainLabel())}</small></div></div><dl class="agent-live-facts">${fact('运行时',agentRuntimeLabel(runtime))}${fact('模型',model,runtime!=='mock')}${fact('配置版本',revision)}</dl>${pending.length?`<ul class="agent-live-checks">${pending.map(([,label])=>`<li>${icon('clock')}<span>${label}</span></li>`).join('')}</ul>`:''}<p class="agent-live-note">执行权限在任务中审查。保存后生成新配置版本，不影响历史任务。</p>`;
 for(const container of $$('.agent-live-summary'))if(container.innerHTML!==markup)container.innerHTML=markup;
}
function agentConfigurationGuidance(current,next){
 if(current.busy)return '正在读取配置，请稍候。';
 const missingOnly=current.issues.length&&current.issues.every(issue=>issue.source==='trim'||issue.source==='native'&&issue.fields.length&&issue.fields.every(field=>field.required&&!String(field.value||'').trim()));
 if(missingOnly&&!state.agentAttemptedSections?.has(current.id))return {identity:'先填写智能体名称，处理领域可以稍后选择。',runtime:'选择运行时和模型，再填写它需要遵循的工作指令。',advanced:'核对配置并补齐必要内容，额外技能与工具可按需调整。'}[current.id]||'填写必要内容后继续。';
 if(current.issues.length)return '下一步：'+current.issues[0].message;
 return next?(current.id==='skills'?'可选择固定版本，或跳过额外 Skill。':'此分区已就绪，接下来配置“'+next.label+'”。'):'核对上方配置，确认后保存。';
}
function refreshAgentConfiguration(){
 if(!$('#agent-config-progress')||state.agentComposing||state.composing)return;
 const lines=$('#agent-prompt-lines'),prompt=$('#agent-prompt').value;
 if(lines)lines.textContent=prompt?'工作指令 · '+prompt.split('\n').length+' 行':'工作指令';
 const steps=agentConfigurationSteps();if(!steps.length)return;
 refreshAgentLiveSummary();
 const mandatory=steps.filter(step=>!step.optional),ready=mandatory.filter(step=>!step.issues.length&&!step.busy).length;
 $('#agent-config-progress').value=ready;
 const progress='第 '+(Math.max(0,steps.findIndex(step=>step.id===state.agentConfigSection))+1)+' / '+steps.length+' 步 · '+ready+' 项已就绪';
 if($('#agent-config-progress-text').textContent!==progress)$('#agent-config-progress-text').textContent=progress;
 for(const [index,step]of steps.entries()){
  const attempted=state.agentAttemptedSections?.has(step.id),label=step.busy?'读取中':step.issues.length?(attempted?'待修正':'待配置'):step.id==='advanced'&&!state.agentReviewVisited?'待确认':step.optional&&step.id==='skills'&&!(state.agentSkillBindings?.length||state.agentLegacySkills?.length)?'可选':'已就绪';
  const tab=$('#agent-config-tab-'+step.id);if(!tab)continue;
  tab.dataset.stepState=step.busy?'busy':step.issues.length||(step.id==='advanced'&&!state.agentReviewVisited)?(attempted?'error':'pending'):'complete';tab.setAttribute('aria-label','步骤 '+(index+1)+'，'+step.label+'，'+label);
  $('#agent-step-status-'+step.id).textContent=label;
 }
 const index=steps.findIndex(step=>step.id===state.agentConfigSection),current=steps[index]||steps[0],next=steps[index+1],nextButton=$('[data-agent-config-direction="1"]');
 nextButton.hidden=!next;nextButton.disabled=!!current.busy;
 $('[data-agent-config-direction="-1"]').hidden=index<=0;
 if(next){nextButton.textContent=current.id==='runtime'?'预览配置':'下一步';nextButton.setAttribute('aria-label','下一步：'+next.label);}
 const guidance=agentConfigurationGuidance(current,next);
 if($('#agent-next-guidance').textContent!==guidance)$('#agent-next-guidance').textContent=guidance;
 refreshAgentSkillContext();refreshAgentReviewSummary(steps);syncAgentEditorNotes();
}
function refreshAgentSkillContext(){
 const container=$('#agent-skill-context');if(!container)return;
 const bindings=state.agentSkillBindings||[],choices=typeof selectableSkillVersions==='function'?selectableSkillVersions():[],legacy=state.agentLegacySkills||[];
 const name=$('#agent-name').value.trim()||'新 Agent',domain=agentEditorDomainLabel(),enabled=bindings.filter(binding=>binding.enabled).length+legacy.filter(skill=>skill.enabled).length;
 const markup=`<h4>为“${esc(name)}”选择工作方法</h4><p>${esc(domain)} · ${enabled} 项启用 · 当前空间有 ${choices.length} 个可选发布版本</p>${bindings.length?`<ul>${bindings.map(binding=>{const choice=choices.find(item=>item.skill_id===binding.skill_id&&item.version===binding.version),frozen=state.agentEditingProfile?.skill_packages?.find(item=>item.skill_id===binding.skill_id&&item.version===binding.version);return `<li>${esc(choice?.name||frozen?.package?.name||'待选择 Skill')} · ${binding.skill_id?'固定 v'+binding.version:'尚未固定版本'} · ${binding.enabled?(choice?'启用':'需处理'):'停用'}</li>`;}).join('')}</ul>`:'<p>额外 Skill 可选；不添加时仍保留岗位领域的内置方法。</p>'}<p class="field-help">已绑定版本不会自动升级。保存后，新任务冻结对应版本；历史任务继续沿用原快照。</p><button type="button" class="button secondary" data-manage-skills${state.skillManagementOpening?' aria-busy="true"':''}>${state.skillManagementOpening?'正在打开 Skills…':'管理 Skill 后返回'}</button>`;
 if(container.innerHTML!==markup)container.innerHTML=markup;
 const add=$('[data-action="add-agent-skill"]');if(add){add.disabled=!!state.agentSaving||!choices.length||bindings.length+legacy.length>=8;add.title=!choices.length?'请先管理并发布 Skill':bindings.length+legacy.length>=8?'最多绑定 8 个 Skill（含兼容方法）':'选择并固定一个发布版本';}
}
function agentReviewText(field,title){
 const value=$('#agent-'+field).value,characters=Array.from(value);
 const long=characters.length>130||value.split('\n').length>4;
 const compact=long?value.replace(/\s+/g,' ').trim():value;
 const preview=long?Array.from(compact).slice(0,100).join(''):value;
 const excerpt=preview.length<compact.length?preview+'…':preview;
 const edit=(value.trim()?'修改':'填写')+(field==='prompt'?'指令':'用途');
 return `<section class="agent-review-copy">
  <div><h4>${title}</h4><button type="button" class="text-button" data-agent-review-field="agent-${field}">${edit}</button></div>
  ${long?`<details id="agent-review-${field}">
   <summary><span>查看${title}全文（${characters.length} 字）</span><span>收起${title}</span>${icon('chevron')}</summary>
   <p>${esc(value)}</p>
  </details>`:''}
  <p>${value.trim()?esc(excerpt):'尚未填写'}</p>
 </section>`;
}
let agentReviewSnapshot=null;
function refreshAgentReviewSummary(steps){
 const container=$('#agent-review-summary');if(!container)return;
 if(state.agentConfigSection!=='advanced')return;
 const missing=steps.filter(step=>step.issues.length||step.busy),runtime=$('#agent-runtime').value,definition=serializeRoleDefinition();
 const markup=`<h3>确认智能体配置</h3>
  <p>${missing.length?'还有 '+missing.length+' 项设置需要补齐。':'配置已就绪，保存后可用于新任务。'}</p>
  ${missing.length?`<div class="toolbar">${missing.map(step=>`<button type="button" class="button secondary" data-agent-review-step="${step.id}">${esc(step.label)}：${step.busy?'读取中':'去补齐'}</button>`).join('')}</div>`:''}
  ${$('#agent-description').value.trim()?agentReviewText('description','用途描述'):''}
  ${agentReviewText('prompt','工作指令')}
  <dl class="facts">
   ${fact('智能体',$('#agent-name').value.trim()||'尚未命名')}
   ${fact('处理领域',agentEditorDomainLabel())}
   ${state.agentProcessingDomain?fact('领域版本','v'+state.agentProcessingDomain.revision):''}
   ${state.agentProcessingDomain?fact('领域用途',state.agentProcessingDomain.description||'未填写'):''}
   ${state.agentProcessingDomain?fact('工作方式',domainWorkMethod(state.agentProcessingDomain)||'尚未填写'):''}
   ${fact('执行配置',state.roleDefinition.domain_pack_ref==='general-assistant@1.0.0'?'自定义工作指令':agentExecutionLabels[state.roleDefinition.domain_pack_ref]||'历史配置')}
   ${fact('岗位角色',$('#agent-role').value)}
   ${fact('职责与标准',definition.responsibilities.length+' 项职责 · '+definition.standard_refs.length+' 项标准')}
   ${fact('执行方式',runtime==='mock'?'模拟运行时':runtimeLabel(runtime))}
   ${fact('模型',runtime==='mock'?'内置规划器':$('#agent-model').value||'尚未选择',runtime!=='mock')}
   ${fact('额外技能',(state.agentSkillBindings||[]).filter(binding=>binding.enabled).length+' 项启用')}
  </dl>
  <p class="field-help">保存后可在新任务中选择此智能体。任务授权会在执行时单独确认。</p>`;
 const session=state.agentEditorSession,sameSession=agentReviewSnapshot?.session===session;
 if(sameSession&&agentReviewSnapshot.markup===markup)return;
 const expanded=sameSession?$$('details[open]',container).map(item=>item.id):[];
 container.innerHTML=markup;agentReviewSnapshot={session,markup};
 for(const id of expanded){const detail=document.getElementById(id);if(detail)detail.open=true;}
}
function showAgentConfigurationIssue(issue){
 state.agentAttemptedSections||=new Set();state.agentAttemptedSections.add(issue.section);clearAgentFormErrors();showAgentFormError(issue.message,issue.fields,issue.source);refreshAgentConfiguration();
}
function advanceAgentConfiguration(){
 if(state.agentComposing||state.composing)return;
 const steps=agentConfigurationSteps(),index=steps.findIndex(step=>step.id===state.agentConfigSection),current=steps[index];
 if(!current||current.busy)return;
 state.agentAttemptedSections||=new Set();state.agentAttemptedSections.add(current.id);
 if(current.issues.length){showAgentConfigurationIssue(current.issues[0]);return;}
 if(steps[index+1])selectAgentConfigSection(steps[index+1].id,true);
}
function agentSetSaveAvailability(){if(agentManagementWriteBusy())finishAgentManagementOpening();const keep=$('#agent-keep-draft');if(keep)keep.disabled=!!(state.agentOpening||state.agentSaving||state.agentSaveReviewLoading||state.agentDomainSaving);const button=$('#agent-save');if(button){button.disabled=!!(state.agentModelLoading||state.agentRoleLoading||state.agentDomainSaving||state.agentSaving||state.agentSaveReviewLoading||state.agentSaveRecovery?.latest?.save_receipt||state.agentSaveAttempt?.rejected);button.hidden=state.agentConfigSection!=='advanced';}}
function clearAgentFormErrors(){
  const form=$('#agent-form');$$('[data-agent-field-error]',form).forEach(message=>message.remove());$$('[aria-invalid="true"]',form).forEach(field=>{field.removeAttribute('aria-invalid');if(field.dataset.agentDescribedBy!==undefined){if(field.dataset.agentDescribedBy)field.setAttribute('aria-describedby',field.dataset.agentDescribedBy);else field.removeAttribute('aria-describedby');delete field.dataset.agentDescribedBy;}});state.agentReportedErrors=[];$('#agent-form-error').hidden=true;
}
function revealAgentField(field){
  const panel=field?.closest('.agent-config-panel');if(panel)selectAgentConfigSection(panel.id.replace('agent-config-panel-',''));
  for(let parent=field?.parentElement;parent&&parent.id!=='agent-form';parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
}
function showAgentFormError(message,fields=[],source='general'){
  const summary=$('#agent-form-error'),unique=[...new Set(fields.filter(Boolean))];
  state.agentAttemptedSections||=new Set();unique.forEach(field=>{const panel=field.closest('.agent-config-panel');if(panel)state.agentAttemptedSections.add(panel.id.replace('agent-config-panel-',''));});
  state.agentReportedErrors=unique.map(field=>({field,source}));state.agentValidationMessage=message;
  unique.forEach((field,index)=>{if(!field.id)field.id='agent-invalid-'+index+'-'+Date.now();field.setAttribute('aria-invalid','true');field.dataset.agentDescribedBy=field.getAttribute('aria-describedby')||'';const hint=document.createElement('span');hint.id=field.id+'-error';hint.className='field-validation-error';hint.dataset.agentFieldError=field.id;hint.textContent=field.validationMessage||message;field.setAttribute('aria-describedby',[field.dataset.agentDescribedBy,hint.id].filter(Boolean).join(' '));(field.closest('label')||field).after(hint);});
  summary.innerHTML=esc(message)+unique.map(field=>`<span class="agent-error-link"><a href="#${esc(field.id)}" data-agent-error-field="${esc(field.id)}">${esc(field.closest('label')?.childNodes[0]?.textContent.trim()||field.getAttribute('aria-label')||'定位需要检查的配置')}</a></span>`).join('');summary.hidden=false;
  if(unique[0])revealAgentField(unique[0]);summary.focus({preventScroll:true});summary.scrollIntoView({block:'nearest',behavior:'instant'});
}
function refreshAgentReportedErrors(){
  if(state.agentComposing||state.composing)return;
  checkAgentTimeout();
  const reported=state.agentReportedErrors||[];if(!reported.length)return;
  let roleError=null,skillValid=false;
  if(reported.some(item=>item.source==='role')){try{serializeRoleDefinition(true);}catch(error){roleError=error;}}
  if(reported.some(item=>item.source==='skill')){try{serializeAgentSkillBindings();skillValid=!agentConfigurationSteps().find(step=>step.id==='advanced')?.issues.some(issue=>issue.source==='skill');}catch{}}
  const pending=[];
  for(const item of reported){
    const field=item.field;
    const valid=item.source==='native'?(!document.contains(field)||!field.willValidate||field.validity.valid):item.source==='model'?(!document.contains(field)||!agentModelUnavailable(field)):item.source==='role'?(!roleError||!(roleError.agentFields||[]).includes(field)):item.source==='skill'?skillValid:item.source==='mcp-json'?(()=>{try{return Array.isArray(JSON.parse(field.value||'[]'));}catch{return false;}})():item.source==='trim'?!!field.value.trim():false;
    if(!valid){pending.push(item);continue;}
    field.removeAttribute('aria-invalid');
    if(field.dataset.agentDescribedBy!==undefined){if(field.dataset.agentDescribedBy)field.setAttribute('aria-describedby',field.dataset.agentDescribedBy);else field.removeAttribute('aria-describedby');delete field.dataset.agentDescribedBy;}
    document.getElementById(field.id+'-error')?.remove();
  }
  if(pending.length===reported.length)return;
  state.agentReportedErrors=pending;
  const summary=$('#agent-form-error');
  if(!pending.length){summary.hidden=true;summary.textContent='';return;}
  const native=pending.every(item=>item.source==='native'),message=native?'还有 '+pending.length+' 项配置需要检查。请选择下方字段进行修正。':state.agentValidationMessage;
  summary.innerHTML=esc(message)+pending.map(({field})=>`<span class="agent-error-link"><a href="#${esc(field.id)}" data-agent-error-field="${esc(field.id)}">${esc(field.closest('label')?.childNodes[0]?.textContent.trim()||field.getAttribute('aria-label')||'定位需要检查的配置')}</a></span>`).join('');
}
function markAgentFormChanged(){if(!$('#agent-dialog').open||state.agentSaving)return;state.agentDirty=true;const status=$('#agent-form-state'),revision=$('#agent-form').dataset.revision,message=Number(revision)>0?'配置 v'+revision+' · 更改尚未保存':'新建配置 · 尚未保存';if(status&&status.textContent!==message)status.textContent=message;scheduleAgentConfigurationRefresh();if(typeof queueAgentDraft==='function')queueAgentDraft();}
function restoreAgentEditorFocus(previous){
  if(!$('#agent-dialog').open)return;
  const target=previous&&document.contains(previous)&&previous.closest('#agent-dialog')&&previous.getClientRects().length?previous:$('#agent-config-tab-'+(state.agentConfigSection||'identity'));
  target?.focus({preventScroll:true});
}
function requestAgentDiscard(proceed=()=>$('#agent-dialog').close()){
  if(state.agentSaving||state.agentDomainSaving||state.agentSaveReviewLoading){toast('正在保存或核对配置，请稍候。');return;}
  if(!state.agentDirty){proceed();return;}
  const dialog=$('#confirm-dialog');if(dialog.open)return;
  const previous=document.activeElement;
  $('#confirm-title').textContent='放弃 Agent 的未保存更改？';
  $('#confirm-body').innerHTML='<p>将移除本页输入与恢复副本。已经发送的保存可能已受理，这不会取消保存或删除已保存的智能体。返回可继续编辑，或选择“保留草稿并关闭”。</p>';
  $('#confirm-error').hidden=true;
  const submit=$('#confirm-submit');submit.disabled=false;submit.removeAttribute('aria-busy');submit.textContent='放弃并关闭';submit.className='button danger';
  let discarded=false;
  dialog.addEventListener('close',()=>{if(!discarded)restoreAgentEditorFocus(previous);},{once:true});
  submit.onclick=()=>{if(typeof finishAgentDraft==='function'&&!finishAgentDraft())return;discarded=true;state.agentDirty=false;dialog.close();proceed();};
  dialog.showModal();dialog.querySelector('[data-close]')?.focus({preventScroll:true});
}

async function loadAgentModels(refresh=false,current=null,preserve=false){
  const provider=$('#agent-runtime').value,select=$('#agent-model'),status=$('#agent-model-status'),effort=$('#agent-effort'),scope=agentSaveContext();
  const request=state.agentModelRequest=(state.agentModelRequest||0)+1;
  const owned=()=>state.agentModelRequest===request&&agentSaveCurrent(scope)&&document.contains(select)&&$('#agent-model')===select&&$('#agent-runtime').value===provider;
  const scopeKey=JSON.stringify(scope),retaining=current===null&&select.dataset.agentModelProvider===provider&&select.dataset.agentModelScope===scopeKey;
  const previous=current??select.value,initialEffort=effort.value;
  if(!retaining){
    select.innerHTML='<option value="">请选择 CLI 模型</option>';
    if(previous){const option=new Option('原选择：'+previous+'（目录尚未核对）',previous);option.disabled=true;select.add(option);select.value=previous;}
  }
  select.dataset.agentModelProvider=provider;select.dataset.agentModelScope=scopeKey;
  state.agentModelLoading=true;agentSetSaveAvailability();scheduleAgentConfigurationRefresh();select.setAttribute('aria-busy','true');
  const refreshButton=$('[data-action="agent-refresh-models"]');refreshButton.disabled=true;
  const real=provider!=='mock';$('#agent-runtime-options').hidden=!real;if(typeof updateAgentExperience==='function')updateAgentExperience();$('#agent-effort-label').hidden=provider!=='codex';
  select.required=real;status.textContent=real?'正在从 CLI 获取模型…':'正在读取内置规划器…';
  try{
    const catalog=await fetchModels(provider,refresh);if(!owned())return;
    const selected=select.value,before=effort.value,keepEffort=preserve||retaining||selected!==previous||before!==initialEffort;
    fillModelSelect(select,catalog,provider==='mock'?'builtin':selected,true);
    if(provider==='codex'){
      fillEffort(effort,catalog,select.value,before);
      if(keepEffort&&effort.value!==before){
        if(!Array.from(effort.options).some(o=>o.value===before)){const option=new Option('原输入：'+before+'（当前模型不支持）',before);option.disabled=true;effort.add(option);}
        effort.value=before;
      }
    }
    status.textContent='来源：'+catalog.source+' · '+catalog.models.length+' 个可选模型'+([select,effort].some(agentModelUnavailable)?'；原选择已保留，请重新选择可用的模型配置。':'');
  }catch(error){if(owned())status.textContent=error.message+' · '+(select.value?'原选择保留':'本页输入已保留')+'；可点击“刷新模型”重试。';}
  finally{if(owned()){
    state.agentModelLoading=false;agentSetSaveAvailability();select.removeAttribute('aria-busy');refreshButton.disabled=!!(state.agentSaving||state.agentSaveReviewLoading);
    if(typeof refreshFormControls==='function')refreshFormControls();refreshAgentReportedErrors();scheduleAgentConfigurationRefresh();
    if(state.agentDirty&&typeof queueAgentDraft==='function')queueAgentDraft();
  }}
}
function mcpRow(mcp={name:'',transport:'stdio',command:'',args:[],url:'',env_vars:[],bearer_env:'',tools:[],enabled:false}){return `<div class="extension-row mcp-row"><div class="extension-row-head"><label class="check-label"><input type="checkbox" data-field="enabled" ${mcp.enabled?'checked':''}><span>启用 MCP 服务</span></label><button type="button" class="text-button" data-remove-extension>移除</button></div><div class="form-grid"><label>服务名称<input data-field="name" maxlength="40" value="${esc(mcp.name)}" placeholder="例如：knowledge" required></label><label>传输方式<select data-field="transport"><option value="stdio" ${mcp.transport==='stdio'?'selected':''}>stdio · 本机进程</option><option value="http" ${mcp.transport==='http'?'selected':''}>HTTP · 服务地址</option></select></label></div><div data-mcp-stdio ${mcp.transport==='stdio'?'':'hidden'}><label>可执行命令<input data-field="command" value="${esc(mcp.command)}" placeholder="例如：python3 或 npx"></label><label>参数（JSON 数组）<textarea data-field="args" rows="2">${esc(JSON.stringify(mcp.args))}</textarea></label><label>传入的环境变量名称（逗号分隔）<input data-field="env_vars" value="${esc(mcp.env_vars.join(', '))}" placeholder="只填写变量名，密钥由本机环境提供"></label></div><div data-mcp-http ${mcp.transport==='http'?'':'hidden'}><label>服务 URL<input data-field="url" value="${esc(mcp.url)}" placeholder="https://example.com/mcp"></label><label>Bearer 令牌环境变量名称<input data-field="bearer_env" value="${esc(mcp.bearer_env)}" placeholder="例如：MCP_TOKEN"></label></div><label>允许调用的工具名（逗号分隔）<input data-field="tools" value="${esc(mcp.tools.join(', '))}" placeholder="例如：search, read_document"></label><p class="field-help">仅开放明确的工具白名单。服务的外部权限由对应 MCP 服务管理。</p></div>`;}
let agentOpeningRequest=null;
function agentOpeningCurrent(request){return agentOpeningRequest===request&&agentSaveCurrent(request.scope)&&request.hash===location.hash;}
function showAgentOpening(request,message=null){
 if(!agentOpeningCurrent(request)||request.presented)return;
 const dialog=$('#agent-opening-dialog');$('#agent-opening-title').textContent=message?'暂时无法打开配置':'正在读取智能体配置';
 $('#agent-opening-status').textContent=message?'读取未完成：'+message+'。可以重新读取，或取消后返回。':'正在读取当前配置、领域与技能。可以取消后稍后重试。';
 $('#agent-opening-status').setAttribute('aria-busy',String(!message));$('[data-agent-opening-retry]').hidden=!message;
 if(!dialog.open)dialog.showModal();
}
function cancelAgentOpening(restoreFocus=true){
 const request=agentOpeningRequest;if(!request||request.presented)return;
 clearTimeout(request.timer);agentOpeningRequest=null;state.agentOpening=false;state.agentEditorSession=(state.agentEditorSession||0)+1;
 if($('#agent-opening-dialog').open)$('#agent-opening-dialog').close();
 agentSetSaveAvailability();
 if(restoreFocus===true&&typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(request.returnTarget,$('#agent-opening-dialog'));
}
async function readAgentOpening(request,identity,draftRecord){
 const read=url=>api(url,undefined,15000,true,{workspace:request.scope.workspace,payload:undefined});
 const [runtime,profile,domains,standards,packs,caps,skills,defaults]=await Promise.all([
  read('/api/runtime-config'),draftRecord?agentDraftProfile(draftRecord):identity?read('/api/agents/'+encodeURIComponent(identity)):null,
  read('/api/agent-domains'),read('/api/standards'),read('/api/domain-packs'),read('/api/capabilities'),read('/api/skills'),
  !identity&&!draftRecord?read('/api/agent-definition-default?domain=general-assistant%401.0.0'):null
 ]);
 if(!agentOpeningCurrent(request))return null;
 if(identity&&!draftRecord&&profile?.id!==identity)throw Error('返回的智能体与所选配置不一致');
 const definition=profile?.definition||defaults?.definition||(await read('/api/agent-definition-default?domain=general-assistant%401.0.0')).definition;
 return {runtime,profile,domains:domains.domains,catalog:{standards:standards.standards,domains:packs.domain_packs,caps:caps.capabilities},skills:skills.skills,definition};
}
window.addEventListener('hashchange',()=>{if(agentOpeningRequest&&!agentOpeningRequest.presented&&!agentOpeningCurrent(agentOpeningRequest))cancelAgentOpening();});
window.addEventListener('pagehide',cancelAgentOpening);
$('#agent-opening-dialog').addEventListener('cancel',event=>{event.preventDefault();cancelAgentOpening();});
document.addEventListener('click',event=>{
 if(event.target.closest('[data-agent-opening-cancel]'))cancelAgentOpening();
 if(event.target.closest('[data-agent-opening-retry]')){const request=agentOpeningRequest;if(!request||state.agentOpening||!agentOpeningCurrent(request))return;const args=request.args;cancelAgentOpening(false);void openAgent(...args);}
});
let agentManagementOpening=null;
function agentManagementWriteBusy(){return !!(state.agentOpening||state.agentSaving||state.agentSaveReviewLoading||state.agentDomainSaving||state.agentRoleLoading);}
function agentManagementOpeningCurrent(request){return !!request&&request===agentManagementOpening&&agentSaveCurrent(request.scope)&&location.hash===request.hash&&$('#agent-dialog').open&&$('#agent-form')===request.form&&document.contains(request.form)&&!agentManagementWriteBusy();}
function finishAgentManagementOpening(request=agentManagementOpening){
 if(!request||request!==agentManagementOpening)return;agentManagementOpening=null;state[request.flag]=false;
 for(const {link,label} of request.links){link.textContent=label;link.removeAttribute('aria-busy');}
 if(request.kind==='skills'&&agentSaveCurrent(request.scope)&&typeof refreshAgentSkillContext==='function')refreshAgentSkillContext();
}
function beginAgentManagementOpening(kind){
 if(agentManagementOpening&&!agentManagementOpeningCurrent(agentManagementOpening))finishAgentManagementOpening();
 if(!$('#agent-dialog').open)return null;
 if(agentManagementWriteBusy()||agentManagementOpening){toast('配置正在处理，请稍候。');return null;}
 const links=$$('#agent-dialog [data-manage-'+kind+']').map(link=>({link,label:link.textContent})),request={kind,scope:agentSaveContext(),hash:location.hash,form:$('#agent-form'),links,flag:kind==='skills'?'skillManagementOpening':'domainManagementOpening'};
 agentManagementOpening=request;state[request.flag]=true;
 for(const {link} of links){link.setAttribute('aria-busy','true');link.textContent=kind==='skills'?'正在打开 Skills…':'正在打开领域管理…';}
 return request;
}
$('#agent-dialog').addEventListener('close',()=>{
 if($('#agent-dialog').open)return;
 agentReviewSnapshot=null;$('#agent-review-summary')?.replaceChildren();
 finishAgentManagementOpening();const saved=state.agentDialogReturn;state.agentDialogReturn=null;
 if(saved?.attribute==='data-daily-agent'&&saved.scope===taskDialogReturnScope()&&!$('dialog[open]')){
  render();
  if(saved.dailyAgentId){startDailyTemplate(saved.dailyAgentId);return;}
 }
 if(['data-workbench-entry','data-agent-example'].includes(saved?.attribute)&&saved.scope===taskDialogReturnScope()&&!document.querySelector('dialog[open]'))render();
 if(typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(saved,$('#agent-dialog'));
});
window.addEventListener('pagehide',()=>finishAgentManagementOpening());
window.addEventListener('hashchange',()=>{if(agentManagementOpening&&!agentManagementOpeningCurrent(agentManagementOpening))finishAgentManagementOpening();});
async function openAgent(identity=null,clone=false,provider=null,section='identity',draftRecord=null,returnTarget=undefined,exampleKey=null,instruction=null){
  if(state.domainManagementReturn){toast('已保留一份智能体配置，请先完成该配置。');await useManagedDomain();return;}
  if(state.agentOpening||state.agentSaving||state.agentSaveReviewLoading||state.agentDomainSaving)return;if(typeof agentDraftBlocksOpen==='function'&&agentDraftBlocksOpen(draftRecord))return;finishAgentManagementOpening();if(typeof cancelAgentTemplateChange==='function')cancelAgentTemplateChange();state.agentOpening=true;state.agentEditorSession=(state.agentEditorSession||0)+1;state.agentModelRequest=(state.agentModelRequest||0)+1;state.agentModelLoading=false;state.agentEditing=!!identity;if(identity&&state.agentSavedNotice?.id===identity)state.agentSavedNotice=null;
  if(returnTarget===undefined)returnTarget=typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn():null;
  const request={scope:agentSaveContext(),hash:location.hash,args:[identity,clone,provider,section,draftRecord,returnTarget,exampleKey,instruction],returnTarget,presented:false};agentOpeningRequest=request;
  request.timer=setTimeout(()=>showAgentOpening(request),180);
  try{
    const data=await readAgentOpening(request,identity,draftRecord);if(!data||!agentOpeningCurrent(request))return;
    if(instruction&&!instruction.fromRun&&(data.profile.archived||data.profile.revision!==instruction.current.revision||data.profile.prompt!==instruction.current.prompt)){
      cancelAgentOpening(false);
      openInstructionHistory(false,'配置已变化，未带入旧指令。请重新核对。');
      return;
    }
    initAgentFormLayout();
    state.runtimeConfig=data.runtime;state.roleCatalog=data.catalog;state.agentDomains=data.domains;
    const profile=data.profile,baseDefinition=data.definition;
    const example=exampleKey&&!identity&&!clone&&!draftRecord&&baseDefinition.domain_pack_ref==='general-assistant@1.0.0'
      ?agentExamples.find(item=>item.key===exampleKey):null;
    state.agentProcessingDomain=profile?.processing_domain||null;state.agentSelectedDomain=profile?.processing_domain?.id||'';state.agentRoleDrafts={};
    const form=$('#agent-form');form.reset();state.agentSaveAttempt=null;state.agentSaveRecovery=null;renderAgentSaveRecovery();state.agentAttemptedSections=new Set();state.agentReviewVisited=false;clearAgentFormErrors();state.agentConfigScroll={};state.agentConfigSection=null;selectAgentConfigSection('identity');form.dataset.id=clone?'':identity||'';form.dataset.revision=String(clone?0:profile?.revision||0);
    await initRoleEditor(baseDefinition);if(!agentOpeningCurrent(request))return;quickDomainStatus();$('#agent-domain-create-fields').hidden=true;$('#agent-domain-create-fields').disabled=true;$('#agent-domain-new').setAttribute('aria-expanded','false');
    state.agentSuggestedRole=profile?null:'通用任务助手';$('#agent-execution-mode').hidden=baseDefinition.domain_pack_ref==='general-assistant@1.0.0';if(!profile)$('#agent-role').value=state.agentSuggestedRole;
    $('#agent-dialog-title').textContent=clone?'复制智能体':identity?'编辑智能体':'创建智能体';state.agentSaveLabel=clone?'创建副本':identity?'保存修改':'创建智能体';$('#agent-save').textContent=state.agentSaveLabel;
    $('#agent-name').value=instruction?.fromRun?runAgentSuggestedName(instruction.previous):(profile?.name||example?.name||'')+(clone?' · 副本':'');updateRolePreview();$('#agent-description').value=profile?.description||example?.description||'';
    $('#agent-runtime').value=profile?.runtime||provider||state.runtimeConfig.settings.default_runtime;
    $('#agent-prompt').value=profile?.prompt||example?.prompt||agentDefaultPrompt(baseDefinition.domain_pack_ref);state.agentSuggestedPrompt=profile||example?null:$('#agent-prompt').value;if(typeof updateAgentExperience==='function')updateAgentExperience();
    const options=profile?.options||state.runtimeConfig.settings.profiles[$('#agent-runtime').value]||{};
    $('#agent-timeout').value=options.timeout||60;$('#agent-attempts').value=options.max_attempts||2;$('#agent-effort').innerHTML=`<option>${esc(options.reasoning_effort||'medium')}</option>`;
    await initAgentSkills(profile,data.skills);if(!agentOpeningCurrent(request))return;$('#agent-mcps').innerHTML=(profile?.mcp_servers||[]).map(mcpRow).join('');$('#agent-form-error').hidden=true;
    state.agentDirty=false;
    $('#agent-form-state').textContent=identity&&!clone?'正在编辑配置 v'+profile.revision+' · 保存后生成新版本':example?'已填入示例 · 可在「模型与指令」中修改':'新建配置 · 保存后可用于任务';
    if(typeof initializeAgentDraft==='function')initializeAgentDraft(draftRecord);if(draftRecord)applyAgentDraft(draftRecord);
    state.agentDialogReturn=request.returnTarget;request.presented=true;clearTimeout(request.timer);if($('#agent-opening-dialog').open)$('#agent-opening-dialog').close();
    if(!$('#agent-dialog').open)$('#agent-dialog').showModal();selectAgentConfigSection(section,section!=='identity');if(state.agentConfigSection==='identity')$('#agent-name').focus({preventScroll:true});
    if(instruction){
      const prompt=$('#agent-prompt');
      state.agentSuggestedPrompt=null;
      prompt.value=instruction.previous.prompt;
      prompt.dispatchEvent(new Event('input',{bubbles:true}));
      $('#agent-form-state').textContent='已带入 v'+instruction.previous.revision+' 的工作指令 · 尚未保存';
      if(instruction.fromRun){
        $('#agent-dialog-title').textContent='用历史指令新建智能体';
        $('#agent-name').select();
      }else{prompt.focus();prompt.scrollIntoView({block:'nearest',behavior:'instant'});}
    }
    await loadAgentModels(false,profile?.model||state.runtimeConfig.settings.profiles[$('#agent-runtime').value]?.model||'',true);
  }catch(e){if(agentOpeningCurrent(request)){clearTimeout(request.timer);showAgentOpening(request,e.message);}}
  finally{clearTimeout(request.timer);if(agentOpeningRequest===request){state.agentOpening=false;if(request.presented||!agentOpeningCurrent(request)){agentOpeningRequest=null;if($('#agent-opening-dialog').open)$('#agent-opening-dialog').close();}agentSetSaveAvailability();}}
}
const csv=value=>value.split(',').map(s=>s.trim()).filter(Boolean);
function serializeSkills(){return structuredClone(state.agentLegacySkills||[]);}
function serializeMcps(){return $$('#agent-mcps .mcp-row').map(row=>({name:$('[data-field="name"]',row).value,transport:$('[data-field="transport"]',row).value,command:$('[data-field="command"]',row).value,args:JSON.parse($('[data-field="args"]',row).value||'[]'),url:$('[data-field="url"]',row).value,env_vars:csv($('[data-field="env_vars"]',row).value),bearer_env:$('[data-field="bearer_env"]',row).value,tools:csv($('[data-field="tools"]',row).value),enabled:$('[data-field="enabled"]',row).checked}));}
function finishAgentEditor(profile){
 const target=state.agentDialogReturn;
 if(target?.attribute==='data-daily-agent'){
  target.dailyAgentId=profile.id;
  state.operationsRequest=(state.operationsRequest||0)+1;
  state.agentSavedFocus=null;
 }
 $('#agent-dialog').close();
 if(target?.attribute!=='data-daily-agent')navigate('agents',profile.id);
 state.fingerprint='';render();
}
function focusSavedAgent(){
 const identity=state.agentSavedFocus;if(!identity||state.view!=='agents')return;if(state.agentSavedWorkspace!==state.workspaceId){state.agentSavedFocus=null;return;}
 const target=document.getElementById('agent-saved-use-'+identity)||document.getElementById('agent-new-task-'+identity)||document.getElementById('agent-card-'+identity);if(!target)return;
 state.agentSavedFocus=null;target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',behavior:'instant'});
}
async function refreshSavedAgentList(saved,workspace,request){
 try{
  const data=await api('/api/agents?view=catalog');if(state.workspaceId!==workspace||state.agentListRequest!==request)return;
  state.agents=data.agents.some(agent=>agent.id===saved.id)?data.agents:[saved,...data.agents];
  state.fingerprint='';if(state.view==='agents'){render();focusSavedAgent();}
 }catch(error){if(state.workspaceId===workspace&&state.agentListRequest===request)toast('Agent 已保存；列表暂未刷新，稍后可手动刷新。');}
}
function agentSaveScopeMatches(workspace,session,scope=null){return state.workspaceId===workspace&&(state.agentEditorSession||0)===session&&(!scope||scope.tenant===state.meta?.tenant&&scope.principal===state.meta?.principal);}
function agentSaveContext(){return {workspace:state.workspaceId,session:state.agentEditorSession||0,tenant:state.meta?.tenant,principal:state.meta?.principal};}
function agentSaveCurrent(scope){return agentSaveScopeMatches(scope.workspace,scope.session,scope);}
function agentSavePayload(validate=true){
 const form=$('#agent-form'),runtime=$('#agent-runtime').value;
 const options=runtime==='mock'?{}:{timeout:Number($('#agent-timeout').value),max_attempts:Number($('#agent-attempts').value),...(runtime==='codex'?{reasoning_effort:$('#agent-effort').value}:{})};
 return {name:$('#agent-name').value,description:$('#agent-description').value,runtime,model:$('#agent-model').value,options,prompt:$('#agent-prompt').value,skills:serializeSkills(),skill_bindings:validate?serializeAgentSkillBindings():structuredClone(state.agentSkillBindings||[]),mcp_servers:serializeMcps(),definition:serializeRoleDefinition(validate),processing_domain_id:state.agentProcessingDomain?.id||'',...(state.agentProcessingDomain?{processing_domain_revision:state.agentProcessingDomain.revision}:{}),revision:Number(form.dataset.revision)};
}
function agentSaveEditingSnapshot(data=null){try{return typeof agentDraftSaveSnapshot==='function'?agentDraftSaveSnapshot():JSON.stringify(data||agentSavePayload(false));}catch{return null;}}
function agentSaveChanged(attempt){const current=agentSaveEditingSnapshot();return current===null||current!==attempt.snapshot||$('#agent-form').dataset.id!==attempt.identity;}
function agentSaveResolved(){const a=state.agentSaveAttempt;return !!(state.agentSaveRecovery?.latest?.save_receipt||a?.rejected&&!a.uncertain);}
function agentSaveProfile(packet){const {save_receipt,...profile}=packet;return profile;}
function agentSaveValidateReceipt(packet,attempt){
 const receipt=packet?.save_receipt;
 const expected=attempt.payload?JSON.parse(attempt.payload).revision+1:null;
 if(typeof packet?.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(packet.id)||!Number.isSafeInteger(packet.revision)||packet.revision<1||!receipt||receipt.request_id!==attempt.requestId||!Number.isSafeInteger(receipt.revision)||receipt.revision<1||receipt.revision>packet.revision||expected!==null&&receipt.revision!==expected||attempt.identity&&packet.id!==attempt.identity)throw Error('保存回执不匹配，请保留输入并重新核对。');
 return packet;
}
function agentSaveFocus(){selectAgentConfigSection('advanced');const box=$('#agent-save-recovery');box?.focus?.({preventScroll:true});box?.scrollIntoView?.({block:'nearest',behavior:'instant'});}
function agentSaveDescription(value,label){
 if(!value)return '';
 return `<details><summary>${esc(label)} · ${esc(value.name)}</summary><dl class="facts">${fact('执行方式',typeof agentRuntimeLabel==='function'?agentRuntimeLabel(value.runtime):value.runtime)}${fact('模型',value.model)}${fact('处理领域',value.processing_domain?.name||value.processing_domain_id||'未指定')}</dl><p>${esc(value.description||'')}</p><div class="agent-save-comparison">${esc(value.prompt||'')}</div><p>技能：${esc((value.skill_summaries||value.skill_packages||value.skill_bindings||[]).map(item=>item.package?.name||item.skill_id).join('、')||'未配置')}</p><p>MCP 服务：${esc((value.mcp_servers||[]).map(item=>item.name).join('、')||'未配置')}</p></details>`;
}
function renderAgentSaveRecovery(){
 const target=$('#agent-save-recovery');if(!target)return;
 if($('#agent-dialog')?.open&&typeof refreshAgentLiveSummary==='function')refreshAgentLiveSummary();
 const recovery=state.agentSaveRecovery;target.hidden=!recovery;if(!recovery){target.innerHTML='';return;}
 const latest=recovery.latest,receipt=latest?.save_receipt,attempt=state.agentSaveAttempt,pending=!!(state.agentSaveReviewLoading||state.agentSaving),disabled=pending?'disabled aria-busy="true"':'',resolved=agentSaveResolved();
 let original=null;try{original=attempt?.payload?JSON.parse(attempt.payload):null;}catch{}
 target.innerHTML=`<p><strong>${receipt?'已找到保存回执':'保存结果需要核对'}</strong></p><p>${esc(recovery.message)} 本页输入保留。</p>${attempt&&!original?'<p>这份旧恢复副本只有保存编号，没有原提交内容。请先核对；如需重试，将明确使用本页输入和原编号。</p>':''}${original?agentSaveDescription(original,'查看原提交内容'):''}${latest?`<p><strong>${esc(latest.name)} · v${latest.revision}${latest.archived?' · 已归档':''}</strong></p>${receipt?`<p>此次提交已保存为 v${receipt.revision}，当前配置为 v${latest.revision}。</p>`:''}${agentSaveDescription(latest,'查看已保存设置')}`:''}<div class="toolbar"><button type="button" class="text-button" data-agent-save-review ${disabled}>${pending?'正在处理…':'核对保存结果或最新配置'}</button>${attempt&&!receipt&&!attempt.rejected?`<button type="button" class="button secondary" data-agent-save-retry ${disabled}>${original?'重试原保存，保留本页修改':'用本页输入和原编号重试'}</button>`:''}${resolved&&latest?`${!latest.archived?`<button type="button" class="button secondary" data-agent-save-keep ${disabled}>按所示版本保存本页修改</button>`:''}<button type="button" class="text-button" data-agent-save-copy ${disabled}>将本页设置另存为副本</button><button type="button" class="text-button" data-agent-save-use ${disabled}>使用已保存配置</button>`:''}${resolved&&!latest?`<button type="button" class="text-button" data-agent-save-reset ${disabled}>保留修改，重新准备保存</button>`:''}</div>`;
}
async function reviewAgentSave(){
 if(state.agentSaving||state.agentSaveReviewLoading)return;
 const form=$('#agent-form'),scope=agentSaveContext(),identity=form.dataset.id,attempt=state.agentSaveAttempt;
 state.agentSaveReviewLoading=true;agentSetSaveAvailability();renderAgentSaveRecovery();
 try{
  let latest=null;
  if(attempt){try{const packet=await api('/api/agents/save-requests/'+encodeURIComponent(attempt.requestId),undefined,15000,true,{workspace:scope.workspace,payload:undefined});latest=agentSaveValidateReceipt(packet,attempt);}catch(error){if(error.status!==404)throw error;}}
  if(!latest&&identity){latest=agentSaveProfile(await api('/api/agents/'+encodeURIComponent(identity),undefined,15000,true,{workspace:scope.workspace,payload:undefined}));if(latest.id!==identity||!Number.isSafeInteger(latest.revision)||latest.revision<1)throw Error('当前配置不匹配，请稍后重新核对。');}
  if(!agentSaveCurrent(scope)||state.agentSaveAttempt!==attempt||form.dataset.id!==identity)return;
  if(latest?.save_receipt&&attempt){attempt.uncertain=false;attempt.rejected=false;}
  state.agentSaveRecovery={latest,message:latest?.save_receipt?'已确认原提交。请核对已保存设置，再选择如何处理本页修改。':attempt?.rejected?'本次提交未被接受，可按核对结果继续处理本页修改。':'尚未找到已接受的保存，原请求仍可能在处理中。请稍后核对或重试原保存。'};
 }catch(error){if(agentSaveCurrent(scope)&&state.agentSaveAttempt===attempt)state.agentSaveRecovery={...state.agentSaveRecovery,message:'核对暂未完成：'+error.message};}
 finally{if(agentSaveCurrent(scope)&&state.agentSaveAttempt===attempt){state.agentSaveReviewLoading=false;if(typeof persistAgentDraft==='function')persistAgentDraft();agentSetSaveAvailability();renderAgentSaveRecovery();agentSaveFocus();}}
}
async function resolveAgentSave(choice){
 if(state.agentSaving||state.agentSaveReviewLoading||!agentSaveResolved())return;
 const latest=state.agentSaveRecovery?.latest,form=$('#agent-form');
 if(choice==='reset'){if(latest||!state.agentSaveAttempt?.rejected)return;state.agentSaveAttempt=null;state.agentSaveRecovery=null;state.agentDirty=true;clearAgentFormErrors();if(typeof persistAgentDraft==='function')persistAgentDraft();renderAgentSaveRecovery();agentSetSaveAvailability();$('#agent-save')?.focus?.({preventScroll:true});return;}
 if(!latest||!['use','keep','copy'].includes(choice))return;
 if(choice==='use'){const profile=agentSaveProfile(latest);if(typeof finishAgentDraft==='function')finishAgentDraft(true);state.agents=[profile,...(state.agents||[]).filter(agent=>agent.id!==profile.id)];state.agentDirty=false;state.agentSaveAttempt=null;state.agentSaveRecovery=null;finishAgentEditor(profile);return;}
 if(choice==='keep'&&latest.archived)return;
 form.dataset.id=choice==='copy'?'':latest.id;form.dataset.revision=String(choice==='copy'?0:latest.revision);state.agentEditing=choice!=='copy';state.agentSaveAttempt=null;state.agentSaveRecovery=null;state.agentDirty=true;renderAgentSaveRecovery();
 state.agentSaveLabel=choice==='copy'?'创建副本':'保存修改';$('#agent-save').textContent=state.agentSaveLabel;if(typeof persistAgentDraft==='function')persistAgentDraft();await saveAgent(form);
}
async function saveAgent(form,retryOriginal=false){
 if(state.agentSaving||state.agentSaveReviewLoading||state.agentDomainSaving||state.agentRoleLoading||state.agentComposing||state.composing)return;
 let attempt=state.agentSaveAttempt;
 if(state.agentSaveRecovery?.latest?.save_receipt||attempt?.rejected){agentSaveFocus();return;}
 if(attempt&&!retryOriginal&&(!attempt.payload||agentSaveChanged(attempt))){state.agentSaveRecovery={...state.agentSaveRecovery,message:'本页内容已改变。请先核对上次结果，或明确重试原保存；后续输入会保留。'};renderAgentSaveRecovery();agentSaveFocus();return;}
 if(!attempt?.payload){
  if(state.agentModelLoading)return;if(state.agentConfigSection!=='advanced'){advanceAgentConfiguration();return;}clearAgentFormErrors();
  const firstIssue=agentConfigurationSteps().flatMap(step=>step.issues)[0];if(firstIssue){showAgentConfigurationIssue(firstIssue);return;}
  const invalid=$$('input,select,textarea',form).filter(field=>field.willValidate&&!field.validity.valid);if(invalid.length){showAgentFormError('还有 '+invalid.length+' 项配置需要检查。请选择下方字段进行修正。',invalid,'native');return;}
  try{const data=agentSavePayload(),scope=agentSaveContext();attempt={...scope,requestId:attempt?.requestId||crypto.randomUUID(),identity:form.dataset.id,payload:JSON.stringify(data),snapshot:agentSaveEditingSnapshot(data),uncertain:!!attempt,rejected:false};state.agentSaveAttempt=attempt;}
  catch(error){const message=error instanceof SyntaxError?'MCP 参数不是有效的 JSON 数组，请检查高级设置中的参数字段。':error.message;showAgentFormError(message,error.agentFields||[],error.agentFields?'role':error instanceof SyntaxError?'mcp-json':'general');return;}
 }
 const scope=agentSaveContext();if(!agentSaveCurrent(attempt))return;
 const wasUncertain=attempt.uncertain,button=$('#agent-save');let unlock=()=>{},savedProfile=null;
 state.agentSaving=true;agentSetSaveAvailability();button.textContent='保存中…';form.setAttribute('aria-busy','true');
 try{
  unlock=typeof lockFormSubmission==='function'?lockFormSubmission(form):()=>{};if(typeof persistAgentDraft==='function')persistAgentDraft();
  const data={...JSON.parse(attempt.payload),request_id:attempt.requestId};const packet=await api('/api/agents'+(attempt.identity?'/'+encodeURIComponent(attempt.identity):''),data,30000,true,{workspace:scope.workspace,payload:JSON.stringify(data)});
  if(!agentSaveCurrent(scope)||state.agentSaveAttempt!==attempt)return;agentSaveValidateReceipt(packet,attempt);attempt.uncertain=false;attempt.rejected=false;
  if(agentSaveChanged(attempt)||packet.archived||packet.save_receipt.revision!==packet.revision){state.agentSaveRecovery={latest:packet,message:'已确认原提交保存成功。本页后续输入或当前配置已有变化，请核对后继续。'};state.agentDirty=true;return;}
  savedProfile=agentSaveProfile(packet);if(typeof finishAgentDraft==='function')finishAgentDraft(true);state.agentSaveAttempt=null;state.agentSaveRecovery=null;renderAgentSaveRecovery();form.dataset.id=savedProfile.id;form.dataset.revision=String(savedProfile.revision);state.agents=[savedProfile,...(state.agents||[]).filter(agent=>agent.id!==savedProfile.id)];
  if(!attempt.identity){state.agentSearch='';state.agentStatus='all';state.agentDomain='all';state.agentRuntime='all';}state.agentSavedFocus=savedProfile.id;state.agentSavedWorkspace=scope.workspace;state.agentSavedNotice={id:savedProfile.id,name:savedProfile.name,revision:savedProfile.revision,workspace:scope.workspace};state.agentDirty=false;finishAgentEditor(savedProfile);focusSavedAgent();
 }catch(error){
  if(!agentSaveCurrent(scope)||state.agentSaveAttempt!==attempt)return;
  const rejected=[400,403,404,409,413,415].includes(error.status);attempt.uncertain=!!(wasUncertain||!rejected);attempt.rejected=rejected&&!attempt.uncertain;state.agentSaveRecovery={message:error.message+(attempt.rejected?' 本次提交未被接受，请核对当前配置或重新准备保存。':' 请核对或重试原保存，本页后续输入会保留。')};showAgentFormError(state.agentSaveRecovery.message,[],'general');
 }finally{if(agentSaveCurrent(scope)){unlock();state.agentSaving=false;if(typeof persistAgentDraft==='function')persistAgentDraft();agentSetSaveAvailability();button.textContent=state.agentSaveLabel||'创建智能体';form.removeAttribute('aria-busy');renderAgentSaveRecovery();if(state.agentSaveRecovery)agentSaveFocus();}}
 if(savedProfile){state.agentListRequest=(state.agentListRequest||0)+1;void refreshSavedAgentList(savedProfile,scope.workspace,state.agentListRequest);}
}
async function archiveAgent(identity,button=null){
  const agent=state.agents.find(a=>a.id===identity);if(!agent||agentArchivePending(identity))return;
  const workspace=state.workspaceId,key=JSON.stringify([workspace,identity]),restoreFocus=button===document.activeElement;
  state.agentArchiveRequests||=new Set();state.agentArchiveRequests.add(key);
  if(button){button.disabled=true;button.setAttribute('aria-busy','true');button.textContent=agent.archived?'恢复中…':'归档中…';}
  try{
    // The mutation returns the saved profile. A later list-read failure must
    // never turn a successful archive into an apparent failure or stale CTA.
    const saved=await api('/api/agents/'+identity+'/archive',{revision:agent.revision,archived:!agent.archived});
    if(state.workspaceId!==workspace)return;
    state.agents=state.agents.map(item=>item.id===saved.id?saved:item);
    if(state.agentSavedNotice?.id===identity)state.agentSavedNotice=null;
    state.agentListRequest=(state.agentListRequest||0)+1;
    toast(saved.archived?'智能体已归档，可随时恢复':'智能体已恢复使用');
  }catch(e){if(state.workspaceId===workspace)toast((agent.archived?'恢复':'归档')+'失败：'+e.message);}
  finally{
    state.agentArchiveRequests.delete(key);
    if(state.workspaceId===workspace){
      state.fingerprint='';if(state.view==='agents')render();
      if(button&&document.contains(button)){button.disabled=false;button.removeAttribute('aria-busy');button.textContent=agent.archived?'恢复使用':'归档智能体';}
      if(restoreFocus&&state.view==='agents'&&state.selected===identity)document.getElementById('agent-archive-'+identity)?.focus({preventScroll:true});
    }
  }
}
function updateTaskAgentOptions(){
 const select=$('#task-agent'),simple=$('#create-form').dataset?.simple==='true';
 const available=(state.agents||[]).filter(a=>!a.archived);
 if(simple)taskJourney.agentOptions=available;
 const placeholder=simple?'请选择执行智能体':'内置变更评估助手 · 使用运行时配置';
 select.innerHTML=`<option value="">${placeholder}</option>`+available.map(a=>`<option value="${esc(a.id)}">${esc(a.name)}${simple?'':' · '+esc(runtimeLabel(a.runtime))+' · v'+a.revision}</option>`).join('');
}
function selectedTaskAgent(){
 const options=$('#create-form').dataset?.simple==='true'&&taskJourney.agentOptions;
 return (options||state.agents||[]).find(a=>a.id===$('#task-agent').value);
}
function updateTaskAgent(){const agent=selectedTaskAgent();if($('#create-form').dataset?.simple==='true'){if(agent){$('#task-domain').value=agent.definition?.domain_pack_ref||'change-assessment@2.0.0';$('#planner-select').value=agent.runtime;}updateCompactTask();return;}$('#task-domain').disabled=!!agent;if(agent)$('#task-domain').value=agent.definition?.domain_pack_ref||'change-assessment@2.0.0';$('#planner-select').disabled=!!agent;if(agent)$('#planner-select').value=agent.runtime;const servers=(agent?.mcp_servers||[]).filter(s=>s.enabled);const reads=agent?.definition?.native_read_refs||[];if(reads.length)servers.push({name:'governed',tools:reads});$('#task-agent-info').textContent=agent?`${agent.description||agent.name} · ${agentEnabledSkillCount(agent)} 个 Skill · 配置 v${agent.revision}`:'使用内置 Agent；运行时仍可独立选择。';$('#task-mcp-consent').hidden=!servers.length;$('#create-form').mcp_consent.required=!!servers.length;$('#task-mcp-summary').textContent=servers.map(s=>s.name+' ['+s.tools.join(', ')+']').join('；');updateForm();updateTaskDomain();if(typeof updateTaskExperience==='function')updateTaskExperience();}
document.addEventListener('click',e=>{
  const action=e.target.closest('[data-action]');const name=action?.dataset.action;
  if(name==='new-agent')openAgent(null,false,null,'identity',null,typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(action):null,action.dataset.agentExample);
  if(name==='clear-agent-filter'){state.agentSearch='';state.agentStatus='all';state.agentDomain='all';state.agentRuntime='all';saveAgentDirectoryEntry(true);state.fingerprint='';render();$('#agent-search')?.focus();}
  if(name==='agent-refresh-models')loadAgentModels(true);
  if(name==='add-agent-skill')addAgentSkillBinding();
  if(name==='add-agent-mcp'){if($$('#agent-mcps .mcp-row').length>=8){toast('最多配置 8 个 MCP 服务');return;}$('#agent-mcps').insertAdjacentHTML('beforeend',mcpRow());$('#agent-mcps .mcp-row:last-child [data-field="name"]')?.focus();}
  if(name==='reload-models')loadRuntimeModels(action.dataset.modelTarget,true);
  if(name==='runtime-create-agent')openAgent(null,false,state.runtimeProvider);
  const createTask=e.target.closest('[data-agent-new-task]');if(createTask)newTask({agentId:createTask.dataset.agentNewTask},createTask);
  const edit=e.target.closest('[data-edit-agent]');if(edit)void openAgent(edit.dataset.editAgent,false,null,edit.dataset.agentEditSection||'identity');
  const compile=e.target.closest('[data-compile-agent]');if(compile)compileAgent(compile.dataset.compileAgent);
  const clone=e.target.closest('[data-clone-agent]');if(clone)openAgent(clone.dataset.cloneAgent,true);
  const archive=e.target.closest('[data-archive-agent]');if(archive)archiveAgent(archive.dataset.archiveAgent,archive);
  const remove=e.target.closest('[data-remove-extension]');if(remove){remove.closest('.extension-row').remove();markAgentFormChanged();refreshAgentReportedErrors();}
});
document.addEventListener('change',e=>{
  if(e.target.id==='agent-runtime'){const p=state.runtimeConfig.settings.profiles[e.target.value];$('#agent-timeout').value=p?.timeout||60;$('#agent-attempts').value=p?.max_attempts||2;loadAgentModels(false,p?.model||'');}
  if(e.target.id==='agent-model'&&$('#agent-runtime').value==='codex')fillEffort($('#agent-effort'),state.modelCatalogs.codex,$('#agent-model').value,$('#agent-effort').value);
  if(e.target.id==='codex-model'&&state.modelCatalogs?.codex)fillEffort($('#codex-effort'),state.modelCatalogs.codex,e.target.value,$('#codex-effort').value);
  if(e.target.id==='task-agent'){$('#create-form').mcp_consent.checked=false;$('#create-form').consent.checked=false;updateTaskAgent();$('#create-form').max_wall_seconds.value=$('#planner-select').value==='mock'?120:600;}
  if(e.target.matches('.mcp-row [data-field="transport"]')){const row=e.target.closest('.mcp-row');$('[data-mcp-stdio]',row).hidden=e.target.value!=='stdio';$('[data-mcp-http]',row).hidden=e.target.value!=='http';}
});
document.addEventListener('input',e=>{
  if(e.target.id==='agent-search'){state.agentSearch=e.target.value;updateAgentDirectory();}
  if(e.target.closest('#agent-form')&&!e.target.closest('.select-popover')){markAgentFormChanged();queueMicrotask(refreshAgentReportedErrors);scheduleAgentConfigurationRefresh();}
});
document.addEventListener('change',e=>{
  if(e.target.id==='agent-status-filter'){state.agentStatus=e.target.value;updateAgentDirectory();}
  if(e.target.id==='agent-domain-filter'){state.agentDomain=e.target.value;updateAgentDirectory();}
  if(e.target.closest('#agent-form')&&!e.target.closest('.select-popover')){markAgentFormChanged();queueMicrotask(refreshAgentReportedErrors);scheduleAgentConfigurationRefresh();}
});
document.addEventListener('click',e=>{
  const tab=e.target.closest('[data-agent-config-tab]');if(tab)selectAgentConfigSection(tab.dataset.agentConfigTab,true);
  const direction=e.target.closest('[data-agent-config-direction]');if(direction){if(Number(direction.dataset.agentConfigDirection)>0)advanceAgentConfiguration();else{const current=agentConfigSections.findIndex(([id])=>id===state.agentConfigSection);if(agentConfigSections[current-1])selectAgentConfigSection(agentConfigSections[current-1][0],true);}}
  const reviewStep=e.target.closest('[data-agent-review-step]');if(reviewStep){const step=agentConfigurationSteps().find(item=>item.id===reviewStep.dataset.agentReviewStep);if(step){selectAgentConfigSection(step.id,true);if(step.issues.length)showAgentConfigurationIssue(step.issues[0]);}}
  const fieldLink=e.target.closest('[data-agent-error-field],[data-agent-review-field]');
  if(fieldLink){
    e.preventDefault();
    const field=document.getElementById(fieldLink.dataset.agentErrorField||fieldLink.dataset.agentReviewField);
    if(field){
      revealAgentField(field);
      if(typeof focusFormControl==='function')focusFormControl(field);
      else{field.focus();field.scrollIntoView({block:'nearest',behavior:'instant'});}
    }
  }
  if(e.target.closest('#agent-form')&&e.target.closest('[data-action="add-agent-skill"],[data-action="add-agent-mcp"],[data-remove-extension],[data-remove-skill-binding],[data-remove-legacy-skill]'))queueMicrotask(()=>{markAgentFormChanged();refreshAgentReportedErrors();scheduleAgentConfigurationRefresh();});
});
document.addEventListener('keydown',e=>{
  const tab=e.target.closest('[data-agent-config-tab]');if(e.isComposing||state.agentComposing||state.composing||!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
  e.preventDefault();const current=agentConfigSections.findIndex(([id])=>id===tab.dataset.agentConfigTab),last=agentConfigSections.length-1;const next=e.key==='Home'?0:e.key==='End'?last:(current+(e.key==='ArrowRight'?1:-1)+agentConfigSections.length)%agentConfigSections.length;selectAgentConfigSection(agentConfigSections[next][0],true);
});
// User dismissal is checked before the shared close handler; programmatic closes stay direct.
$('#agent-dialog').addEventListener('cancel',e=>{if(state.agentDirty||state.agentSaving){e.preventDefault();requestAgentDiscard();}});
document.addEventListener('click',e=>{
  const close=e.target.closest('#agent-dialog [data-close]'),manage=e.target.closest('#agent-dialog [data-manage-skills]');
  if(manage&&typeof startSkillManagementFromAgent==='function'){e.preventDefault();e.stopImmediatePropagation();startSkillManagementFromAgent();return;}
  if((close||manage)&&(state.agentDirty||state.agentSaving)){
    e.preventDefault();e.stopImmediatePropagation();
    requestAgentDiscard(manage?()=>{$('#agent-dialog').close();navigate('skills');}:undefined);
  }
},true);
document.addEventListener('compositionstart',e=>{if(e.target.closest('#agent-form'))state.agentComposing=true;});
document.addEventListener('compositionend',e=>{if(e.target.closest('#agent-form')){state.agentComposing=false;updateRolePreview();scheduleAgentConfigurationRefresh();queueMicrotask(refreshAgentReportedErrors);}});
document.addEventListener('click',event=>{
 if(event.target.closest('[data-agent-save-review]'))void reviewAgentSave();
 if(event.target.closest('[data-agent-save-retry]'))void saveAgent($('#agent-form'),true);
 if(event.target.closest('[data-agent-save-reset]'))void resolveAgentSave('reset');
 else if(event.target.closest('[data-agent-save-keep]'))void resolveAgentSave('keep');
 else if(event.target.closest('[data-agent-save-copy]'))void resolveAgentSave('copy');
 else if(event.target.closest('[data-agent-save-use]'))void resolveAgentSave('use');
});
$('#agent-form').addEventListener('submit',e=>{e.preventDefault();saveAgent(e.target);});

async function compileAgent(identity){
  const agent=state.agents.find(a=>a.id===identity);if(!agent)return;
  const dialog=$('#agent-compile-dialog'),output=$('#agent-compile-output');
  dialog.setAttribute('aria-labelledby','inspection-title');$('#inspection-title').textContent='岗位编译检查';
  let summary=$('#agent-compile-summary');if(!summary){summary=document.createElement('section');summary.id='agent-compile-summary';summary.className='agent-compile-summary';output.before(summary);const details=document.createElement('details');details.className='agent-compile-details';const label=document.createElement('summary');label.textContent='查看结构化编译快照';details.append(label);output.before(details);details.append(output);}
  summary.innerHTML='';output.textContent='';output.closest('details').open=false;
  $('#agent-compile-status').textContent='正在解析 '+agent.name+' 的岗位与依赖…';dialog.setAttribute('aria-busy','true');if(!dialog.open)dialog.showModal();
  try{
    const data=await api('/api/agents/'+identity+'/compile',{revision:agent.revision}),compiled=data.compiled_agent;
    $('#agent-compile-status').textContent='编译通过 · 配置可生成执行快照';
    const capabilities=Object.values(compiled.capabilities);
    summary.innerHTML=`<div class="notice info">${icon('shield')}<span>任务开始时会冻结此配置。业务写入仍需要任务授权，并接受独立验收。</span></div><dl class="facts">${fact('岗位角色',compiled.definition.identity.role)}${fact('处理领域',compiled.processing_domain?.name||agentDomainLabel(compiled.domain_pack.ref))}${fact('岗位职责',compiled.definition.responsibilities.length+' 项')}${fact('执行标准',compiled.definition.standard_refs.length+' 项')}${fact('读取能力',capabilities.filter(capability=>capability.effect==='READ').length+' 项')}${fact('写入能力',capabilities.filter(capability=>capability.effect==='WRITE').length+' 项 · 执行前授权')}</dl>`;
    output.textContent=JSON.stringify({hash:compiled.hash,identity:compiled.definition.identity,responsibilities:compiled.definition.responsibilities,standards:compiled.definition.standard_refs,capabilities:capabilities.map(capability=>({ref:capability.ref,effect:capability.effect,phase:capability.phase,adapter:capability.adapter_ref})),native_read_refs:compiled.definition.native_read_refs},null,2);
  }catch(e){$('#agent-compile-status').textContent='编译未通过：'+e.message;}
  finally{dialog.removeAttribute('aria-busy');}
}

function updateTaskDomain(){if($('#create-form').dataset?.simple==='true')return updateCompactTask();const readOnly=$('#task-domain').value==='knowledge-answer@1.0.0',form=$('#create-form');$('#scenario-select').disabled=readOnly;$('#scenario-select').closest('label').hidden=readOnly;if(readOnly)$('#scenario-select').value='normal';form.grant.disabled=readOnly;form.grant.closest('label').hidden=readOnly;if(readOnly)form.grant.checked=false;state.wasReadOnlyTask=readOnly;form.change_id.closest('label').hidden=readOnly;form.change_id.disabled=readOnly;$('#create-title').textContent=readOnly?'新建知识问答':'新建评估任务';$('#task-intro').textContent=readOnly?'检索任务范围内已发布知识，以原文引用回答，并独立复核来源。':'评估指定变更，生成报告，并在授权范围内创建草稿。';const builtin=$('#task-agent option[value=""]');if(builtin)builtin.textContent=readOnly?'内置知识问答助手 · 使用运行时配置':'内置变更评估助手 · 使用运行时配置';if(readOnly)$('#scenario-description').textContent='只读检索与回读，完成前检查引用、范围和当前来源状态。';}
document.addEventListener('change',event=>{if(['task-domain','task-agent'].includes(event.target.id)){updateTaskDomain();if(event.target.id==='task-domain'){const goal=$('#task-goal'),defaults=['变更评估的风险规则是什么？','评估指定变更并创建一份评估草稿'];if(defaults.includes(goal.value))goal.value=$('#task-domain').value==='knowledge-answer@1.0.0'?defaults[0]:defaults[1];}}});

function agentRoleSummary(agent){const d=agent.definition;if(!d)return '<p class="field-help">历史配置在编译时补齐默认岗位；编辑可查看。</p>';return `<details class="agent-role-summary" data-key="agent-role-${esc(agent.id)}"><summary>查看职责与标准</summary><h3>岗位职责</h3><ol>${d.responsibilities.map(r=>`<li><strong>${esc(r.description)}</strong><small>交付：${esc(deliverableLabels[r.deliverable_ref]||r.deliverable_ref)} · 验收：${r.check_refs.map(ref=>esc(checkLabels[ref]||ref)).join('、')}</small></li>`).join('')}</ol><h3>执行标准</h3>${d.standard_refs.map(ref=>`<p>${esc(roleLabels[ref]?.[0]||ref)}<small class="mono">${esc(ref)}</small></p>`).join('')}</details>`;}

// Directory controls update results without replacing the active search field.
document.addEventListener('click',event=>{
 const locate=event.target.closest('#agent-preview-locate');
 if(locate){
  const row=document.getElementById('agent-open-'+locate.dataset.agentLocate);
  row?.focus({preventScroll:true});
  row?.scrollIntoView({block:'center',behavior:'instant'});
  return;
 }
 const step=event.target.closest('#agent-preview [data-preview-step]');
 if(step){
  const matches=filteredAgents();
  if(matches.length<2)return;
  const index=(agentPreviewIndex(matches)+Number(step.dataset.previewStep)+matches.length)%matches.length;
  state.agentPreview={scope:agentDirectoryScope(),id:matches[index].id};
  $('#agent-preview').innerHTML=agentPreview(matches);
  document.getElementById(step.id)?.focus({preventScroll:true});
  return;
 }
 const layout=event.target.closest('[data-agent-layout]')?.dataset.agentLayout;
 if(layout&&layout!==agentLayout){
  agentLayout=layout;
  try{localStorage.setItem(agentLayoutPreference,layout);}catch{toast('视图已切换，浏览器未能保存偏好。');}
  for(const button of $$('[data-agent-layout]'))button.setAttribute('aria-pressed',String(button.dataset.agentLayout===layout));
  updateAgentDirectory();
 }
 const scope=event.target.closest('[data-agent-scope]');
 if(scope){state.agentStatus=scope.dataset.agentScope;updateAgentDirectory();}
 const filterToggle=event.target.closest('[data-agent-filter-toggle]');if(filterToggle){state.agentFiltersOpen=!state.agentFiltersOpen;saveAgentDirectoryEntry(false);state.fingerprint='';render();$('#agent-filter-toggle')?.focus({preventScroll:true});}
 if(event.target.closest('[data-clear-agent-filters]')){state.agentSearch='';state.agentDomain='all';state.agentRuntime='all';state.agentFiltersOpen=false;saveAgentDirectoryEntry(true);state.fingerprint='';render();$('#agent-search')?.focus();}
 const link=event.target.closest('.agent-row-identity,.agent-col-actions a');
 if(link)rememberAgentDirectoryLink(link,event);
 const tab=event.target.closest('[data-agent-detail-tab]');if(tab)state.agentTabFocus=tab.id;
});
document.addEventListener('change',event=>{
 if(event.target.id==='agent-runtime-filter'){state.agentRuntime=event.target.value;updateAgentDirectory();}
 if(event.target.id==='agent-sort'){state.agentSort=event.target.value;updateAgentDirectory();}
});
document.addEventListener('keydown',event=>{
 const tab=event.target.closest('[data-agent-detail-tab]');
 if(!tab||event.isComposing||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
 event.preventDefault();const tabs=$$('[data-agent-detail-tab]'),index=tabs.indexOf(tab),next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
 tabs[next].click();
});
document.addEventListener('keydown',event=>{
 if(event.key!=='Escape')return;
 const disclosure=event.target.closest('.agent-detail-technical[open],.agent-skill-description[open]');
 if(disclosure){event.preventDefault();disclosure.open=false;disclosure.querySelector('summary').focus({preventScroll:true});}
});
