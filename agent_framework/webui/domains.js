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
async function loadDomainCatalog(current=()=>true,workspace=state.workspaceId){
 const request=state.domainCatalogRequest||0;
 const data=await api('/api/agent-domains?include_archived=1',undefined,15000,true,{workspace});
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
function domainsPage(){
 const domains=filteredDomains(),all=state.domainCatalog||[],active=all.filter(d=>!d.archived).length,filtered=(state.domainQuery||'').trim()||(state.domainStatus||'active')!=='active',onlyArchived=!filtered&&all.length>0&&!active;
 return `<div class="domains-page"><header class="page-head"><div><h1 id="domains-heading" tabindex="-1">处理领域</h1><p>统一维护业务范围与工作方式，供当前工作空间的智能体复用。</p></div><button type="button" id="domain-create" class="button primary" data-domain-new>${icon('plus')}新建领域</button></header>${domainManagementBanner()}${domainFeedback()}
 <div class="domain-explanation"><span>${icon('box')}</span><p>领域描述业务范围，工作方式可自由填写。执行模板、工具与验收要求在智能体中单独配置。</p></div>
 <section class="agent-directory-surface" aria-label="处理领域列表"><div class="domain-toolbar"><div class="agent-directory-scopes" role="group" aria-label="按领域状态筛选">${[['active','可用',active],['archived','已归档',all.length-active],['all','全部',all.length]].map(([id,label,count])=>`<button type="button" id="domain-status-${id}" data-domain-status="${id}" aria-pressed="${(state.domainStatus||'active')===id}">${label}<span>${count}</span></button>`).join('')}</div><label class="filter-input agent-directory-search">${icon('search')}<span class="sr-only">搜索处理领域</span><input id="domain-search" type="search" value="${esc(state.domainQuery||'')}" placeholder="搜索名称、用途、工作方式" aria-label="搜索处理领域" autocomplete="off" maxlength="2000"></label>${filtered?'<button type="button" id="domain-clear-toolbar" class="text-button" data-domain-clear>清除条件</button>':''}</div>
 ${domains.length?`<table class="domain-table"><caption class="sr-only">当前工作空间的处理领域</caption><thead><tr><th scope="col">领域 / 用途</th><th scope="col">工作方式</th><th scope="col">关联智能体</th><th scope="col">状态</th><th scope="col"><span class="sr-only">操作</span></th></tr></thead><tbody>${domains.map(domainTableRow).join('')}</tbody></table>`:`<div class="domain-empty">${icon('box')}<h2>${onlyArchived?'暂无可用领域':filtered?'没有匹配的领域':'还没有处理领域'}</h2><p>${onlyArchived?'已有领域均已归档。恢复后可供新的智能体选用，已有智能体保留原配置。':filtered?'换个关键词或筛选条件，查看其他领域。':'保存常用业务范围与工作方式，创建智能体时直接复用。工作方式选填，后续可随时编辑。'}</p>${onlyArchived?'<button type="button" id="domain-show-archived" class="button secondary" data-domain-status="archived">查看已归档领域</button>':filtered?'<button type="button" id="domain-clear-empty" class="button secondary" data-domain-clear>清除条件</button>':'<button type="button" class="button primary" data-domain-new>新建领域</button>'}</div>`}
 <footer class="domain-list-footer" role="status" aria-live="polite">显示 ${domains.length} / ${all.length} 个领域 · 当前工作空间独立管理</footer></section></div>`;
}
function setDomainFeedback(domain,operation,context){
 const latest=(state.domainCatalog||[]).find(d=>d.id===domain.id);if(latest?.revision>domain.revision){if(state.domainFeedback?.id===domain.id)state.domainFeedback=null;if(state.view==='domains')render();toast('领域操作已完成，随后又被更新；已保留最新状态。');return;}
 state.domainFeedback={workspace:state.workspaceId,id:domain.id,name:domain.name,operation};
 if(state.view==='domains'){const focus=domainOperationCurrent(context)&&!$('dialog[open]')&&(!document.activeElement?.id||document.activeElement.id===context.source||document.activeElement.id==='domain-feedback');render();if(focus)$('#domain-feedback')?.focus({preventScroll:true});}
}
function domainFormSnapshot(){return JSON.stringify(['name','description','method'].map(id=>$('#domain-'+id).value));}
function openDomainEditor(identity=null){
 if(state.domainEditorSaving){toast('领域正在保存，请稍候。');return;}
 const domain=(state.domainCatalog||[]).find(d=>d.id===identity);if(identity&&(!domain||domain.archived))throw Error('请先恢复领域，再编辑配置。');
 const form=$('#domain-form');form.reset();form.dataset.id=identity||'';form.dataset.revision=domain?.revision||0;
 $('#domain-dialog-title').textContent=domain?'编辑处理领域':'新建处理领域';
 $('#domain-name').value=domain?.name||'';$('#domain-description').value=domain?.description||'';$('#domain-method').value=domainWorkMethod(domain);$('#domain-method').disabled=false;
 $('#domain-method-help').textContent='可自由描述处理步骤、采用的方法和输出要求，最多 4000 字。后续可修改，执行模板在智能体中独立配置。';
 $('#domain-save').textContent=domain?'保存更改':'创建领域';$('#domain-error').hidden=true;
 for(const field of $$('[data-validation-error]',form))clearStructuredFieldError(field,true);
 state.domainEditorSession=domainOperationContext();state.domainEditorInitial=domainFormSnapshot();state.domainEditorSaving=false;state.domainEditorComposing=false;state.domainEditorFocus=null;rememberDomainDialogOpener($('#domain-dialog'));$('#domain-dialog').showModal();$('#domain-name').focus({preventScroll:true});
}
async function saveDomainEditor(){
 if(state.domainEditorSaving||state.domainEditorComposing)return;
 const form=$('#domain-form'),name=$('#domain-name'),description=$('#domain-description'),method=$('#domain-method'),error=$('#domain-error');
 const invalid=[name,description,method].find(field=>!field.validity.valid||(field.required&&!field.value.trim()));
 if(invalid){showStructuredFieldError(invalid,invalid===name?'请填写领域名称，最多 80 个字，不能只包含空格。':invalid===description?'用途说明最多 1000 个字。':'工作方式最多 4000 个字。');invalid.focus();return;}
 const context=state.domainEditorSession;if(context?.scope!==domainDirectoryScope()){toast('工作空间或身份已变化，请重新打开领域编辑。');return;}
 const workspace=state.workspaceId,id=form.dataset.id,data={name:name.value.trim(),description:description.value.trim(),work_method:method.value,...(id?{revision:Number(form.dataset.revision)}:{})};
 state.domainEditorSaving=true;form.setAttribute('aria-busy','true');const button=$('#domain-save'),label=button.textContent;button.textContent='正在保存…';button.disabled=true;error.hidden=true;
 const unlock=typeof lockFormSubmission==='function'?lockFormSubmission(form):()=>{};
 try{
  const saved=await api('/api/agent-domains'+(id?'/'+id:''),data);
  if(workspace!==state.workspaceId||context.scope!==domainDirectoryScope()||context!==state.domainEditorSession)return;
  rememberManagedDomain(saved);state.domainEditorInitial=domainFormSnapshot();$('#domain-dialog').domainDirectoryOpening=null;$('#domain-dialog').close();setDomainFeedback(saved,id?'save':'create',context);
 }catch(e){unlock();if(context.scope!==domainDirectoryScope()||context!==state.domainEditorSession)return;if(/同名/.test(e.message)){showStructuredFieldError(name,e.message);name.focus();}else{error.textContent=e.message;error.hidden=false;error.focus();}}
 finally{unlock();state.domainEditorSaving=false;form.removeAttribute('aria-busy');button.disabled=false;button.textContent=label;}
}
function domainEditingFocus(){const field=document.activeElement;return field?.matches('#domain-form input,#domain-form textarea')?{id:field.id,selection:[field.selectionStart,field.selectionEnd,field.selectionDirection],top:field.scrollTop,left:field.scrollLeft,bodyTop:$('#domain-form .dialog-body').scrollTop}:state.domainEditorFocus;}
function restoreDomainEditingFocus(saved){const field=document.getElementById(saved?.id)||$('#domain-name');field.focus({preventScroll:true});if(saved?.selection)field.setSelectionRange(...saved.selection);if(saved){field.scrollTop=saved.top;field.scrollLeft=saved.left;$('#domain-form .dialog-body').scrollTop=saved.bodyTop;}}
function requestDomainEditorClose(){
 if(state.domainEditorSaving){toast('领域正在保存，请稍候。');return;}
 if(domainFormSnapshot()===state.domainEditorInitial){$('#domain-dialog').close();return;}
 const previous=domainEditingFocus(),dialog=$('#confirm-dialog'),button=$('#confirm-submit');let discarded=false;
 $('#confirm-title').textContent='放弃领域的未保存更改？';$('#confirm-body').innerHTML='<p>返回可继续编辑，放弃后不会保存本次修改。</p>';$('#confirm-error').hidden=true;
 button.textContent='放弃更改';button.className='button danger';button.disabled=false;button.removeAttribute('aria-busy');
 dialog.addEventListener('close',()=>{if(!discarded&&$('#domain-dialog').open)restoreDomainEditingFocus(previous);},{once:true});
 button.onclick=()=>{discarded=true;dialog.close();$('#domain-dialog').close();};dialog.showModal();dialog.querySelector('[data-close]')?.focus();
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
window.addEventListener('beforeunload',e=>{if(($('#domain-dialog').open&&domainFormSnapshot()!==state.domainEditorInitial)||(state.domainManagementReturn&&state.agentDirty)){e.preventDefault();e.returnValue='';}});
