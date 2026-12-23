'use strict';
function domainDirectoryScope(){return JSON.stringify([state.workspaceId,state.meta?.tenant,state.meta?.principal]);}
function domainControlId(id,action){return 'domain-control-'+id+'-'+action;}
function domainDirectoryReturnFocus(){
 const saved=state.domainDirectoryReturn;if(!saved||saved.scope!==domainDirectoryScope())return null;
 state.domainDirectoryReturn=null;
 state.domainQuery=saved.query;state.domainStatus=saved.status;state.routePosition={top:saved.top};
 return domainControlId(saved.id,'agents');
}
function domainAgentReturnBanner(){
 const saved=state.domainDirectoryReturn;if(!saved||saved.scope!==domainDirectoryScope()||state.agentDomain!==saved.id)return '';
 return `<section class="resource-feedback domain-agent-return"><div><strong>${esc(saved.name)} · 关联智能体</strong><p>这里包含已关联此领域的智能体，各自保留选定的领域版本。</p></div><a id="domain-directory-return" class="button secondary" href="#/domains">返回处理领域</a></section>`;
}
function rememberDomainDialogOpener(dialog){
 if(state.view!=='domains')return;
 const source=document.activeElement,entry={source,id:source?.id,scope:domainDirectoryScope(),route:state.routeVersion};dialog.domainDirectoryOpening=entry;
 dialog.addEventListener('close',()=>{
  if(dialog.open||dialog.domainDirectoryOpening!==entry||state.view!=='domains'||state.routeVersion!==entry.route||entry.scope!==domainDirectoryScope()||$$('dialog[open]').length)return;
  const target=(entry.id&&document.getElementById(entry.id))||(entry.source?.isConnected?entry.source:null)||$('#domain-search'),active=document.activeElement;
  if(active&&active!==document.body&&active!==document.documentElement&&active!==$('#content')&&active!==target&&!dialog.contains(active))return;
  target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});
 },{once:true});
}
async function loadDomainCatalog(current=()=>true,workspace=state.workspaceId,signal){
 const request=state.domainCatalogRequest||0;
 const data=await api('/api/agent-domains?include_archived=1',undefined,15000,true,{workspace,signal});
 if(workspace!==state.workspaceId||request!==(state.domainCatalogRequest||0)||!current())return;
 state.domainCatalog=data.domains;syncAvailableDomains();
}
function domainSnapshot(domain){return Object.fromEntries(['id','revision','name','description','work_method'].map(key=>[key,domain[key]]));}
function syncAvailableDomains(){state.agentDomains=(state.domainCatalog||[]).filter(d=>!d.archived).map(domainSnapshot);}
function rememberManagedDomain(domain){
 state.domainCatalogRequest=(state.domainCatalogRequest||0)+1;
 const prior=(state.domainCatalog||[]).find(d=>d.id===domain.id);
 if(prior?.revision>domain.revision)return prior;
 state.domainCatalog=[...(state.domainCatalog||[]).filter(d=>d.id!==domain.id),{agent_count:0,archived:false,...prior,...domain}].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
 syncAvailableDomains();state.fingerprint='';return state.domainCatalog.find(d=>d.id===domain.id);
}
function filteredDomains(){
 const query=(state.domainQuery||'').trim().toLocaleLowerCase(),status=state.domainStatus||'active';
 return (state.domainCatalog||[]).filter(d=>(status==='all'||(status==='archived'?d.archived:!d.archived))&&(!query||[d.name,d.description,domainWorkMethod(d)].join(' ').toLocaleLowerCase().includes(query)));
}
function domainOperationContext(){return {scope:domainDirectoryScope(),route:state.routeVersion,source:document.activeElement?.id};}
function domainOperationCurrent(context){return context?.scope===domainDirectoryScope()&&context.route===state.routeVersion&&state.view==='domains';}
function captureDomainReading(){
 const selection=document.getSelection();return $$('.domain-reading').filter(e=>e.checkVisibility()).map(e=>({id:e.id,text:e.textContent,top:e.scrollTop,left:e.scrollLeft,selection:!$('dialog[open]')&&selection&&!selection.isCollapsed&&selection.anchorNode===e.firstChild&&selection.focusNode===e.firstChild?[selection.anchorOffset,selection.focusOffset]:null}));
}
function restoreDomainReading(saved){
 for(const item of saved||[]){const element=document.getElementById(item.id);if(!element?.checkVisibility()||element.textContent!==item.text)continue;const selection=document.getSelection();if(item.selection&&!$('dialog[open]')&&selection?.isCollapsed&&element.firstChild?.nodeType===Node.TEXT_NODE){const top=scrollY;selection.setBaseAndExtent(element.firstChild,item.selection[0],element.firstChild,item.selection[1]);window.scrollTo({top,behavior:'instant'});}element.scrollTop=item.top;element.scrollLeft=item.left;}
}
function domainManagementSession(){
 const session=state.domainManagementReturn,form=$('#agent-form');
 return session?.scope&&agentSaveCurrent(session.scope)&&session.workspace===state.workspaceId&&session.agentId===(form.dataset.id||'')&&session.revision===Number(form.dataset.revision||0)?session:null;
}
function domainManagementBanner(){
 const session=domainManagementSession();
 return session?`<section class="resource-feedback" role="status"><div><strong>“${esc(session.name)}”的智能体配置已保留</strong><p>选用一个领域后返回，或继续使用原配置。</p></div><button type="button" class="button secondary" data-domain-return>返回智能体配置</button></section>`:'';
}
function domainFeedback(){
 const f=state.domainFeedback;if(!f||f.workspace!==state.workspaceId)return '';
 const domain=(state.domainCatalog||[]).find(d=>d.id===f.id),titles={create:'领域已创建',save:'领域已更新',archive:'领域已归档',restore:'领域已恢复'};
 const locate=domain&&!filteredDomains().some(d=>d.id===domain.id)?`<button type="button" class="button secondary" data-domain-locate="${esc(domain.id)}">在目录中定位</button>`:'';
 return `<section id="domain-feedback" class="resource-feedback" role="status" tabindex="-1"><div><strong>${esc(f.name)} · ${titles[f.operation]}</strong><p>${f.operation==='archive'?'已停止新的选用，已有智能体与历史任务继续保留原配置。':'现在可供当前工作空间的智能体选用。已有智能体保留各自选定的版本。'}</p></div><div class="resource-next-step">${locate}${domain&&!domain.archived?`<button type="button" class="button primary" data-domain-use="${esc(domain.id)}">${domainManagementSession()?'选用并返回智能体':'创建智能体'}</button>`:''}<button type="button" class="text-button" data-domain-feedback-close>收起</button></div></section>`;
}
function domainUseAction(id,label){return `<button type="button" id="${esc(domainControlId(id,'use'))}" class="button secondary" data-domain-use="${esc(id)}">${label||(domainManagementSession()?'选用并返回':'创建智能体')}</button>`;}
function domainDescriptionContent(domain){
 return `<p class="domain-description-preview">${esc(domain.description||'尚未填写用途说明')}</p><details data-key="domain-description-${esc(domain.id)}"><summary id="${esc(domainControlId(domain.id,'description'))}">完整名称与用途</summary><p class="domain-reading" id="${esc(domainControlId(domain.id,'name-reading'))}" tabindex="0" role="region" aria-label="完整领域名称">${esc(domain.name)}</p><p class="domain-reading" id="${esc(domainControlId(domain.id,'description-reading'))}" tabindex="0" role="region" aria-label="完整用途说明">${esc(domain.description||'尚未填写用途说明')}</p></details>`;
}
function domainMethodContent(domain){
 const method=domainWorkMethod(domain);if(!method)return '<span class="muted">尚未填写</span>';
 return `<p class="domain-method-preview">${esc(method)}</p><details data-key="domain-method-${esc(domain.id)}"><summary id="${esc(domainControlId(domain.id,'method'))}">完整工作方式</summary><p class="domain-reading" id="${esc(domainControlId(domain.id,'method-reading'))}" tabindex="0" role="region" aria-label="完整工作方式">${esc(method)}</p></details>`;
}
function domainTableRow(d){
 return `<tr id="domain-row-${esc(d.id)}" tabindex="-1"><td><strong>${esc(d.name)}</strong>${domainDescriptionContent(d)}</td><td data-label="工作方式">${domainMethodContent(d)}</td><td data-label="关联智能体">${d.agent_count?`<button type="button" id="${esc(domainControlId(d.id,'agents'))}" class="text-button" data-domain-agents="${esc(d.id)}" aria-label="查看 ${esc(d.name)} 关联的 ${d.agent_count} 个智能体">${d.agent_count} 个 ${icon('arrow')}</button>`:'<span class="muted">尚未关联</span>'}</td><td data-label="状态"><span class="pill ${d.archived?'':'good'}">${d.archived?'已归档':'可用'}</span><small class="domain-row-version">v${d.revision}</small></td><td class="domain-actions">${d.archived?`<button type="button" id="${esc(domainControlId(d.id,'archive'))}" class="button secondary" data-domain-archive="${esc(d.id)}">恢复</button>`:`${domainUseAction(d.id)}<button type="button" id="${esc(domainControlId(d.id,'edit'))}" class="text-button" data-domain-edit="${esc(d.id)}">编辑</button><button type="button" id="${esc(domainControlId(d.id,'archive'))}" class="text-button" data-domain-archive="${esc(d.id)}">归档</button>`}</td></tr>`;
}
function domainIllustration(){
 // A shared specification and its consumer. This is a diagram of the
 // relationship, not a representation of the number of linked profiles.
 return `<svg class="domain-art" viewBox="0 0 310 190" fill="none" aria-hidden="true" focusable="false">
  <g stroke="var(--feature-line)" stroke-linejoin="round" stroke-width="1.5">
   <path d="m15 120 144-74 140 72-144 73ZM47 74l181 94m-174-7 193-99" stroke-dasharray="3 5"/>
   <path d="m58 130 44-23 64 33 45-23m-33-66 58-30 33 17"/>
   <circle cx="59" cy="130" r="4" fill="var(--surface)"/><circle cx="269" cy="38" r="4" fill="var(--surface)"/>
   <path d="M7 115v9l75 40 71-37v-9" fill="var(--feature-line)"/>
   <path d="M7 115 78 78l75 40-71 37Z" fill="var(--surface)"/>
   <path d="M179 122v9l61 32 63-33v-9" fill="var(--feature-line)"/>
   <path d="M179 122 242 89l61 32-63 33Z" fill="var(--surface)"/>
  </g>
  <g stroke-linejoin="round" stroke-linecap="round">
   <path d="m30 65 49-26 51 27-49 26Z" fill="#abf4d9"/>
   <path d="m30 65 51 27v43l-51-27Z" fill="#35b792"/>
   <path d="m81 92 49-26v43l-49 26Z" fill="#11775f"/>
   <path d="m54 52 52 27v18l11-6V73L65 46Z" fill="#076750"/>
   <path d="m41 90 26 14m-26-5 17 9" stroke="#e1fff5" stroke-width="3"/>
   <path d="M107 39v-7q0-9 10-9h65q11 0 11 11v35q0 10 10 10h9" stroke="var(--illustration)" stroke-width="2.2" stroke-dasharray="3 5"/>
   <path d="M204 72l8 7-8 7" stroke="var(--illustration)" stroke-width="2.2"/>
   <rect x="132" y="5" width="33" height="38" rx="6" fill="var(--surface)" stroke="var(--feature-line)" stroke-width="1.5"/>
   <path d="M141 16h15m-15 8h15m-15 8h8" stroke="var(--illustration)" stroke-width="2.2"/>
   <path d="M211 99v16q0 10 29 17 22-6 31-14V96Z" fill="#7d84d7"/>
   <path d="m207 63 19-10q7-4 14-2l35 12q6 2 6 10v22q0 7-7 11l-18 10Z" fill="#c9cef8"/>
   <path d="m258 81 23-11v25q0 7-7 11l-18 10Z" fill="#838de1"/>
   <path d="M203 75q0-14 12-11l34 10q12 4 12 14v19q0 13-12 9l-34-10q-12-4-12-15Z" fill="#454c91"/>
   <path d="M219 80v7m20-1v7" stroke="#e8fef9" stroke-width="5"/>
   <path d="m225 96 9 3" stroke="#99edd0" stroke-width="2.5"/>
   <path d="M242 57V43" stroke="#838de1" stroke-width="3"/><circle cx="242" cy="39" r="5.5" fill="var(--progress)"/>
   <path d="M39 21v13m-6-6h12m235 7v15m-7-7h14" stroke="var(--illustration)" stroke-width="2"/>
  </g>
 </svg>`;
}
function domainBindings(domains){
 if(!domains.length)return '';
 const linked=domains.filter(d=>d.agent_count>0).sort((a,b)=>b.agent_count-a.agent_count);
 const agents=linked.reduce((total,d)=>total+d.agent_count,0);
 const coverage=linked.length?`当前列表共 ${domains.length} 个领域，其中 ${linked.length} 个已被选用。`
  :domains.some(d=>!d.archived)?'创建智能体时可直接选用这些可用领域。':'恢复领域后，可在创建智能体时选用。';
 const leaders=linked.slice(0,3).map(d=>`<button type="button" data-domain-jump="${esc(d.id)}" id="${esc(domainControlId(d.id,'jump'))}" aria-label="定位领域 ${esc(d.name)}，关联 ${d.agent_count} 个智能体" title="${esc(d.name)}">
   <span>${esc(d.name)}</span>
   <svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="6" fill="var(--border)"/><rect width="${100*d.agent_count/linked[0].agent_count}" height="6" fill="var(--illustration)"/></svg>
   <b>${d.agent_count} 个</b>${icon('arrow')}</button>`).join('');
 return `<section class="domain-bindings" aria-label="当前列表的领域关联">
  ${domainIllustration()}
  <div><h2>${agents?`已关联 <strong>${agents}</strong> 个智能体`:'尚未关联智能体'}</h2>
   <p>${coverage}</p>
   <p>执行模板、工具和验收要求在每个智能体中单独配置。</p>
  </div>
  ${leaders?`<div class="domain-ranking"><h3>${linked.length>3?'关联智能体最多的 3 个领域':'按关联智能体数量排序'}</h3>${leaders}</div>`:''}
 </section>`;
}
function domainsPage(){
 const domains=filteredDomains(),all=state.domainCatalog||[],active=all.filter(d=>!d.archived).length,filtered=(state.domainQuery||'').trim()||(state.domainStatus||'active')!=='active',onlyArchived=!filtered&&all.length>0&&!active;
 return `<div class="domains-page"><header class="page-head"><div><h1 id="domains-heading" tabindex="-1">处理领域</h1><p>保存常用业务范围和工作方式，供当前工作空间的智能体复用。</p></div><button type="button" id="domain-create" class="button primary" data-domain-new>${icon('plus')}新建领域</button></header>${domainManagementBanner()}${domainFeedback()}${directoryDrafts.banner('domain')}

 <section class="agent-directory-surface" aria-label="处理领域列表"><div class="domain-toolbar"><div class="agent-directory-scopes" role="group" aria-label="按领域状态筛选">${[['active','可用',active],['archived','已归档',all.length-active],['all','全部',all.length]].map(([id,label,count])=>`<button type="button" id="domain-status-${id}" data-domain-status="${id}" aria-pressed="${(state.domainStatus||'active')===id}">${label}<span>${count}</span></button>`).join('')}</div><label class="filter-input agent-directory-search">${icon('search')}<span class="sr-only">搜索处理领域</span><input id="domain-search" type="search" value="${esc(state.domainQuery||'')}" placeholder="搜索名称、用途、工作方式" aria-label="搜索处理领域" autocomplete="off" maxlength="2000"></label>${filtered?'<button type="button" id="domain-clear-toolbar" class="text-button" data-domain-clear>清除条件</button>':''}</div>
 ${domainBindings(domains)}
 ${domains.length?`<table class="domain-table"><caption class="sr-only">当前工作空间的处理领域</caption><thead><tr><th scope="col">领域 / 用途</th><th scope="col">工作方式</th><th scope="col">关联智能体</th><th scope="col">状态</th><th scope="col"><span class="sr-only">操作</span></th></tr></thead><tbody>${domains.map(domainTableRow).join('')}</tbody></table>`:`<div class="domain-empty${!all.length&&!filtered?' domain-start':''}">${!all.length&&!filtered?domainIllustration():emptyIllustration(filtered?'search':'box')}<div><h2>${onlyArchived?'暂无可用领域':filtered?'没有匹配的领域':'还没有处理领域'}</h2><p>${onlyArchived?'已有领域均已归档。恢复后可供新的智能体选用，已有智能体保留原配置。':filtered?'换个关键词或筛选条件，查看其他领域。':'为领域命名，写下业务范围和工作方式。创建智能体时可直接选用，再单独配置执行模板、工具和验收要求。'}</p>${onlyArchived?'<button type="button" id="domain-show-archived" class="button secondary" data-domain-status="archived">查看已归档领域</button>':filtered?'<button type="button" id="domain-clear-empty" class="button secondary" data-domain-clear>清除条件</button>':'<button type="button" class="button secondary" data-domain-new>新建领域</button>'}</div></div>`}
 <footer class="domain-list-footer" role="status" aria-live="polite">显示 ${domains.length} / ${all.length} 个领域 · 当前工作空间独立管理</footer></section></div>`;
}
function setDomainFeedback(domain,operation,context){
 const latest=(state.domainCatalog||[]).find(d=>d.id===domain.id);if(latest?.revision>domain.revision){if(state.domainFeedback?.id===domain.id)state.domainFeedback=null;if(state.view==='domains')render();toast('领域操作已完成，随后又被更新；已保留最新状态。');return;}
 state.domainFeedback={workspace:state.workspaceId,id:domain.id,name:domain.name,operation};
 if(state.view==='domains'){const focus=domainOperationCurrent(context)&&!$('dialog[open]')&&(!document.activeElement?.id||document.activeElement.id===context.source||document.activeElement.id==='domain-feedback');render();if(focus)$('#domain-feedback')?.focus({preventScroll:true});}
}
function domainFormSnapshot(){return directorySubmittedValues('domain',directoryValues('domain'));}
function openDomainEditor(identity=null,draft=null){
 if(state.domainEditorSaving){toast('领域正在保存，请稍候。');return;}
 const domain=(state.domainCatalog||[]).find(d=>d.id===identity);if(identity&&(!domain||domain.archived))throw Error('请先恢复领域，再编辑配置。');
 const form=$('#domain-form');form.reset();form.dataset.id=identity||'';form.dataset.revision=domain?.revision||0;
 $('#domain-dialog-title').textContent=domain?'编辑处理领域':'新建处理领域';
 $('#domain-name').value=domain?.name||'';$('#domain-description').value=domain?.description||'';$('#domain-method').value=domainWorkMethod(domain);$('#domain-method').disabled=false;
 $('#domain-method-help').textContent='最多 4000 字。执行模板在智能体中单独配置。';
 directoryReset('domain');$('#domain-error').hidden=true;
 for(const field of $$('[data-validation-error]',form))clearStructuredFieldError(field,true);
 state.domainEditorSession=domainOperationContext();state.domainEditorInitial=domainFormSnapshot();state.domainEditorSaving=false;state.domainEditorComposing=false;state.domainEditorFocus=null;rememberDomainDialogOpener($('#domain-dialog'));$('#domain-dialog').showModal();$('#domain-name').focus({preventScroll:true});directoryDrafts.start('domain',draft);showDirectoryPreview('domain');
}
async function saveDomainEditor(){
 if(state.domainEditorSaving||state.domainEditorComposing)return;
 const context=state.domainEditorSession;
 const active=()=>context===state.domainEditorSession&&context?.scope===domainDirectoryScope();
 if(!active()){toast('工作空间或身份已变化，请重新打开领域编辑。');return;}
 await submitDirectoryEditor('domain',{
  active,
  valid(){
   const name=$('#domain-name'),description=$('#domain-description'),method=$('#domain-method');
   const invalid=[name,description,method].find(field=>!field.validity.valid||(field.required&&!field.value.trim()));
   if(!invalid)return true;
   showStructuredFieldError(invalid,invalid===name?'请填写领域名称，最多 80 个字，不能只包含空格。':
    invalid===description?'用途说明最多 1000 个字。':'工作方式最多 4000 个字。');
   invalid.focus();return false;
  },
  setBusy(busy){state.domainEditorSaving=busy;},
  initial:state.domainEditorInitial,
  setInitial(snapshot){state.domainEditorInitial=snapshot;},
  apply:rememberManagedDomain,
  complete(saved,current,created){
   state.domainEditorInitial=domainFormSnapshot();
   $('#domain-dialog').domainDirectoryOpening=null;$('#domain-dialog').close();
   setDomainFeedback(saved,created?'create':'save',context);
  }
 });
}
function domainEditingFocus(){const field=document.activeElement;return field?.matches('#domain-form input,#domain-form textarea')?{id:field.id,selection:[field.selectionStart,field.selectionEnd,field.selectionDirection],top:field.scrollTop,left:field.scrollLeft,bodyTop:$('#domain-form .dialog-body').scrollTop}:state.domainEditorFocus;}
function restoreDomainEditingFocus(saved){const field=document.getElementById(saved?.id)||$('#domain-name');field.focus({preventScroll:true});if(saved?.selection)field.setSelectionRange(...saved.selection);if(saved){field.scrollTop=saved.top;field.scrollLeft=saved.left;$('#domain-form .dialog-body').scrollTop=saved.bodyTop;}}
function requestDomainEditorClose(){
 if(state.domainEditorSaving){toast('领域正在保存，请稍候。');return;}
 const pending=$('#domain-form').pendingSave;
 if(!pending&&domainFormSnapshot()===state.domainEditorInitial){$('#domain-dialog').close();return;}
 const previous=domainEditingFocus(),dialog=$('#confirm-dialog'),button=$('#confirm-submit');let discarded=false;
 $('#confirm-title').textContent=pending?'保存结果还未核对，确定关闭？':'放弃领域的未保存更改？';
 $('#confirm-body').textContent=pending?'原提交可能已保存。放弃会移除本页草稿和核对入口，无法撤回已保存的内容。返回后可选择「保留草稿并关闭」。':'放弃会移除本页草稿。返回后可继续编辑，或选择「保留草稿并关闭」。';$('#confirm-error').hidden=true;
 button.textContent=pending?'放弃草稿':'放弃更改';button.className='button danger';button.disabled=false;button.removeAttribute('aria-busy');
 dialog.addEventListener('close',()=>{if(!discarded&&$('#domain-dialog').open)restoreDomainEditingFocus(previous);},{once:true});
 button.onclick=()=>{discarded=true;directoryDrafts.discard('domain');dialog.close();$('#domain-dialog').close();};dialog.showModal();dialog.querySelector('[data-close]')?.focus();
}
const domainArchivePending=new Set();
function domainArchiveKey(identity){return domainDirectoryScope()+':'+identity;}
function syncDomainArchivePending(){for(const button of $$('[data-domain-archive]')){const pending=domainArchivePending.has(domainArchiveKey(button.dataset.domainArchive));button.disabled=pending;if(pending)button.setAttribute('aria-busy','true');else button.removeAttribute('aria-busy');}}
function confirmDomainArchive(identity){
 const domain=(state.domainCatalog||[]).find(d=>d.id===identity);if(!domain)return;
 const key=domainArchiveKey(identity);if(domainArchivePending.has(key)){toast('领域操作正在处理，请稍候。');return;}
 const context=domainOperationContext(),workspace=state.workspaceId,archived=!domain.archived,dialog=$('#confirm-dialog'),button=$('#confirm-submit');
 const owned=()=>dialog.open&&button.onclick===onSubmit&&context.scope===domainDirectoryScope();
 $('#confirm-title').textContent=(archived?'归档':'恢复')+'处理领域？';
 $('#confirm-body').innerHTML=`<div data-domain-archive-scope><p class="domain-archive-name" tabindex="0" role="region" aria-label="完整领域名称">${esc(domain.name)}</p><p class="field-help">领域 v${domain.revision} · 关联 ${domain.agent_count||0} 个智能体</p>${archived?`<p>归档后不再供新的智能体选用。已有智能体及历史任务保留原配置，可继续使用。</p>`:'<p>恢复后，该领域可再次供当前工作空间的智能体选用。</p>'}</div>`;
 $('#confirm-error').hidden=true;button.disabled=false;button.removeAttribute('aria-busy');button.className='button '+(archived?'secondary':'primary');button.textContent=archived?'归档领域':'恢复领域';
 async function onSubmit(){
  if(!owned()||button.disabled||domainArchivePending.has(key))return;domainArchivePending.add(key);syncDomainArchivePending();button.disabled=true;button.setAttribute('aria-busy','true');button.textContent=archived?'正在归档…':'正在恢复…';
  try{const saved=await api('/api/agent-domains/'+identity+'/archive',{revision:domain.revision,archived});if(workspace!==state.workspaceId||context.scope!==domainDirectoryScope())return;rememberManagedDomain(saved);if(owned()){dialog.domainDirectoryOpening=null;dialog.close();}setDomainFeedback(saved,archived?'archive':'restore',context);}
  catch(e){if(owned()){$('#confirm-error').textContent=e.message;$('#confirm-error').hidden=false;$('#confirm-error').focus();}else if(context.scope===domainDirectoryScope())toast('领域操作未完成：'+e.message);}
  finally{domainArchivePending.delete(key);syncDomainArchivePending();if(owned()){button.disabled=false;button.removeAttribute('aria-busy');button.textContent=archived?'归档领域':'恢复领域';}}
 }
 button.onclick=onSubmit;rememberDomainDialogOpener(dialog);dialog.showModal();dialog.querySelector('[data-close]')?.focus();
}
async function startDomainManagementFromAgent(){
 const request=beginAgentManagementOpening('domains');if(!request)return;
 try{
  await loadDomainCatalog(()=>agentManagementOpeningCurrent(request),request.scope.workspace);if(!agentManagementOpeningCurrent(request))return;
  const form=request.form;state.domainManagementReturn={scope:request.scope,workspace:request.scope.workspace,agentId:form.dataset.id||'',revision:Number(form.dataset.revision||0),name:$('#agent-name').value.trim()||'未命名智能体',section:state.agentConfigSection};
  $('#agent-dialog').close();navigate('domains');
 }catch(e){if(agentManagementOpeningCurrent(request))toast('无法打开处理领域管理：'+e.message);}finally{finishAgentManagementOpening(request);}
}
async function useManagedDomain(identity=null){
 if(state.domainManagementReturning)return;
 const session=domainManagementSession();state.domainManagementReturning=true;
 try{
  if(session){
   const data=await api('/api/agent-domains',undefined,15000,true,{workspace:session.scope.workspace});if(domainManagementSession()!==session)throw Error('编辑会话已变化，请重新打开智能体配置。');state.agentDomains=data.domains;
   if(identity&&(!agentDomainChoice(identity)||(identity.startsWith('domain-')&&!state.agentDomains.some(d=>d.id===identity))))throw Error('该领域已归档或不可用，请刷新后重新选择。');
   $('#agent-dialog').showModal();state.domainManagementReturn=null;navigate('agents');selectAgentConfigSection(session.section||'identity');renderAgentDomainOptions();
   if(identity)await changeAgentDomain(identity,true);
   refreshAgentConfiguration();focusFormControl($('#agent-domain'));
  }else if(identity){
   if(state.domainManagementReturn)throw Error('原智能体配置仍待处理，请先返回配置。');
   await openAgent();if($('#agent-dialog').open)await changeAgentDomain(identity,true);
  }
 }finally{state.domainManagementReturning=false;}
}
document.addEventListener('click',e=>{
 const manage=e.target.closest('#agent-dialog [data-manage-domains]');if(manage){e.preventDefault();void startDomainManagementFromAgent();return;}
 const find=name=>e.target.closest('[data-'+name+']');
 try{
  if(find('domain-jump')){
   const row=document.getElementById('domain-row-'+find('domain-jump').dataset.domainJump);
   row?.focus({preventScroll:true});row?.scrollIntoView({block:'nearest',behavior:'instant'});
  }
  if(find('domain-new'))openDomainEditor();
  if(find('domain-edit'))openDomainEditor(find('domain-edit').dataset.domainEdit);
  if(find('domain-archive'))confirmDomainArchive(find('domain-archive').dataset.domainArchive);
  if(find('domain-use'))void useManagedDomain(find('domain-use').dataset.domainUse).catch(error=>toast(error.message));
  if(find('domain-return'))void useManagedDomain().catch(error=>toast(error.message));
  if(find('domain-status')){state.domainStatus=find('domain-status').dataset.domainStatus;render();$('#domain-status-'+state.domainStatus)?.focus({preventScroll:true});}
  if(find('domain-clear')){state.domainStatus='active';state.domainQuery='';render();$('#domain-search')?.focus();}
  if(find('domain-locate')){const domain=(state.domainCatalog||[]).find(d=>d.id===find('domain-locate').dataset.domainLocate);if(domain){state.domainQuery='';state.domainStatus=domain.archived?'archived':'active';render();const target=document.getElementById('domain-row-'+domain.id);target?.focus({preventScroll:true});target?.scrollIntoView({block:'center',behavior:'instant'});}}
  if(find('domain-feedback-close')){state.domainFeedback=null;render();$('#domain-search')?.focus();}
  if(find('domain-agents')){const id=find('domain-agents').dataset.domainAgents,domain=(state.domainCatalog||[]).find(d=>d.id===id);state.domainDirectoryReturn={scope:domainDirectoryScope(),id,name:domain?.name||'处理领域',query:state.domainQuery||'',status:state.domainStatus||'active',top:window.scrollY};state.agentDomain=id;state.agentStatus='all';state.agentSearch='';state.agentRuntime='all';navigate('agents');}
 }catch(error){toast(error.message);}
});
document.addEventListener('input',e=>{if(e.target.id==='domain-search'){state.domainQuery=e.target.value;if(!e.isComposing)render();}if(e.target.closest('#domain-form')){e.target.removeAttribute('aria-invalid');if($('#domain-error').textContent&&!state.domainEditorSaving)$('#domain-error').hidden=true;}});
document.addEventListener('compositionend',e=>{if(e.target.id==='domain-search'){state.domainQuery=e.target.value;render();}});
$('#domain-form').addEventListener('compositionstart',()=>state.domainEditorComposing=true);
$('#domain-form').addEventListener('compositionend',()=>state.domainEditorComposing=false);
$('#domain-form').addEventListener('focusout',e=>{const field=e.target;if(field.matches('input,textarea'))state.domainEditorFocus={id:field.id,selection:[field.selectionStart,field.selectionEnd,field.selectionDirection],top:field.scrollTop,left:field.scrollLeft,bodyTop:$('#domain-form .dialog-body').scrollTop};});
$('#domain-form').addEventListener('submit',e=>{e.preventDefault();void saveDomainEditor();});
$('#domain-dialog').addEventListener('cancel',e=>{e.preventDefault();requestDomainEditorClose();});
document.addEventListener('click',e=>{if(e.target.closest('#domain-dialog [data-close]')){e.preventDefault();e.stopImmediatePropagation();requestDomainEditorClose();}},true);
window.addEventListener('beforeunload',e=>{if(($('#domain-dialog').open&&(state.domainEditorSaving||$('#domain-form').pendingSave||domainFormSnapshot()!==state.domainEditorInitial)&&!directoryDrafts.persist('domain',{force:true}))||(state.domainManagementReturn&&state.agentDirty)){e.preventDefault();e.returnValue='';}});
