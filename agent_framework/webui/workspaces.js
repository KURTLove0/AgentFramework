'use strict';
const workspaceDialogState={initial:'',saving:false,focus:null};
let workspaceCatalogRequest=0;
let workspaceSwitchAttempt=null;
function workspaceSwitchOwned(attempt){return attempt===workspaceSwitchAttempt;}
function workspaceSwitchRouteCurrent(attempt){return attempt.route===state.routeVersion&&attempt.hash===location.hash;}
function renderWorkspaceSwitch(attempt,show=false){
 if(!workspaceSwitchOwned(attempt))return;
 const dialog=$('#workspace-switch-dialog'),failed=attempt.phase==='error',moving=attempt.phase==='navigating';
 $('#workspace-switch-title').textContent=failed?'未能打开目标空间':moving?'正在进入工作空间':attempt.phase==='queued'?'正在准备切换空间':'正在打开工作空间';
 $('#workspace-switch-target').textContent=attempt.name;
 $('#workspace-switch-current').textContent='当前仍在“'+attempt.currentName+'”，本页内容和操作属于此空间。';
 $('#workspace-switch-status').textContent=failed?attempt.error:moving?'空间已核对，正在载入页面…':attempt.phase==='queued'?'正在等待当前读取结束，可以取消切换。':'正在核对目标空间并读取任务。可以取消，继续使用当前空间。';
 const cancel=$('#workspace-switch-cancel'),retry=$('#workspace-switch-retry');cancel.textContent=failed?'留在当前空间':'取消切换';cancel.disabled=moving;retry.hidden=!failed;
 if(show&&!dialog.open&&!$$('dialog[open]').some(node=>node!==dialog)){dialog.workspaceSwitchOwner=attempt;dialog.showModal();cancel.focus();}
}
function beginWorkspaceSwitch(identity,phase){
 let attempt=workspaceSwitchAttempt;
 if(attempt?.identity===identity&&attempt.phase==='queued'&&workspaceContextCurrent(attempt.context)&&workspaceSwitchRouteCurrent(attempt))clearTimeout(attempt.timer);
 else{
  const source=attempt?.phase==='error'?attempt.source:document.activeElement;
  if(attempt)cancelWorkspaceSwitch(false,false);
  const target=(state.workspaces||[]).find(w=>w.id===identity);
  attempt={identity,name:target?.name||identity,currentName:state.meta?.workspace?.name||'当前空间',context:workspaceContext(),route:state.routeVersion,hash:location.hash,source,sourceId:source?.id};
  workspaceSwitchAttempt=attempt;
 }
 if(attempt.source?.matches?.('[data-switch-workspace]')){const button=attempt.source;if(button.workspaceSwitchOwner!==attempt){attempt.sourceDisabled=button.disabled;attempt.sourceText=button.textContent;button.workspaceSwitchOwner=attempt;}button.disabled=true;button.setAttribute('aria-busy','true');button.textContent='正在打开…';}
 attempt.phase=phase;attempt.error='';renderWorkspacePicker();renderWorkspaceSwitch(attempt);
 attempt.timer=setTimeout(()=>{if(!workspaceSwitchOwned(attempt))return;if(!workspaceContextCurrent(attempt.context)||!workspaceSwitchRouteCurrent(attempt)){cancelWorkspaceSwitch(false);return;}renderWorkspaceSwitch(attempt,true);},180);
 return attempt;
}
function releaseWorkspaceSwitchSource(attempt){
 const source=attempt.source;if(source?.workspaceSwitchOwner!==attempt)return;
 source.workspaceSwitchOwner=null;source.disabled=attempt.sourceDisabled;source.removeAttribute('aria-busy');source.textContent=attempt.sourceText;
}
function cancelWorkspaceSwitch(restore=false,resume=true){
 const attempt=workspaceSwitchAttempt;if(!attempt)return;
 workspaceSwitchAttempt=null;clearTimeout(attempt.timer);
 if(state.nextWorkspace===attempt.identity)state.nextWorkspace=null;
 if(attempt.phase==='loading'||attempt.phase==='navigating'){state.busy=false;state.workspaceSwitching=false;}
 releaseWorkspaceSwitchSource(attempt);const dialog=$('#workspace-switch-dialog');if(dialog.open)dialog.close();renderWorkspacePicker();
 if(restore)queueMicrotask(()=>{
  if(workspaceSwitchAttempt||!workspaceContextCurrent(attempt.context)||!workspaceSwitchRouteCurrent(attempt)||$$('dialog[open]').length)return;
  const source=(attempt.sourceId&&document.getElementById(attempt.sourceId))||attempt.source;
  const active=document.activeElement;if(active&&active!==document.body&&active!==document.documentElement&&active!==source&&!dialog.contains(active))return;
  if(source&&source!==document.body&&source!==document.documentElement&&document.contains(source)&&!source.disabled&&source.id!=='workspace-picker'){source.focus({preventScroll:true});source.scrollIntoView({block:'nearest',behavior:'instant'});}
  else if(typeof focusFormControl==='function')focusFormControl($('#workspace-picker'));
 });
 if(resume&&state.refreshAgain&&!state.busy){state.refreshAgain=false;void refresh();}
}
function reportWorkspaceSwitchError(error){if(!$('#workspace-switch-dialog').open)toast(error.message);}
$('#workspace-switch-dialog').addEventListener('cancel',event=>{event.preventDefault();if(workspaceSwitchAttempt?.phase!=='navigating')cancelWorkspaceSwitch(true);});
$('#workspace-switch-dialog').addEventListener('close',()=>{const dialog=$('#workspace-switch-dialog');if(!dialog.open&&workspaceSwitchAttempt===dialog.workspaceSwitchOwner)cancelWorkspaceSwitch(true);});
$('#workspace-switch-cancel').addEventListener('click',()=>cancelWorkspaceSwitch(true));
$('#workspace-switch-retry').addEventListener('click',()=>{if(workspaceSwitchAttempt?.phase==='error')void switchWorkspace(workspaceSwitchAttempt.identity).catch(reportWorkspaceSwitchError);});
window.addEventListener('pagehide',()=>cancelWorkspaceSwitch(false,false));
// Native leave confirmations can keep this document alive after assign().
// Its controls must remain usable when the user chooses to stay.
window.addEventListener('beforeunload',()=>{if(workspaceSwitchAttempt?.phase==='navigating')cancelWorkspaceSwitch(false,false);});
window.addEventListener('hashchange',()=>{if(workspaceSwitchAttempt&&!workspaceSwitchRouteCurrent(workspaceSwitchAttempt))cancelWorkspaceSwitch(false);});
function workspaceContext(){return {workspace:state.workspaceId,tenant:state.meta?.tenant,principal:state.meta?.principal};}
function workspaceContextCurrent(context){return context.workspace===state.workspaceId&&context.tenant===state.meta?.tenant&&context.principal===state.meta?.principal;}
const linkedWorkspace=typeof URLSearchParams==='function'?new URLSearchParams(location.search||'').get('workspace_id'):null;
function rememberedWorkspace(){
 try{return sessionStorage.getItem('agent-workspace')||'workspace-default';}
 catch{return 'workspace-default';}
}
state.workspaceId=linkedWorkspace&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(linkedWorkspace)?linkedWorkspace:rememberedWorkspace();
function workspacePageURL(identity,hash=location.hash){const url=new URL(location.href);url.searchParams.set('workspace_id',identity);url.hash=hash||'#/workbench';return url.href;}
function canonicalizeWorkspacePage(){if(typeof URL!=='function'||typeof history==='undefined'||!state.workspaceId)return;if(state.meta&&!state.workspaces.some(w=>w.id===state.workspaceId&&!w.deleted))return;if(linkedWorkspace&&!state.workspaces.some(w=>w.id===linkedWorkspace&&!w.deleted)&&typeof location.replace==='function'){location.replace(workspacePageURL(state.workspaceId,'#/workbench'));return;}if(state.routeKey&&state.routeKey!==routePositionKey()){state.routeKey=routePositionKey();state.routePosition={top:0};}history.replaceState(history.state,'',workspacePageURL(state.workspaceId));}

async function loadWorkspaces(signal){
 const request=++workspaceCatalogRequest,context=workspaceContext(),current=()=>!signal?.aborted&&request===workspaceCatalogRequest&&workspaceContextCurrent(context);
 try{
  const data=await api('/api/workspaces',undefined,15000,true,{workspace:context.workspace,payload:undefined,signal});if(!current())return false;
  state.workspaces=data.workspaces;
  if(!state.meta&&!data.workspaces.some(w=>w.id===state.workspaceId&&!w.deleted)){
   const first=data.workspaces.find(w=>!w.deleted);if(first)state.workspaceId=first.id;
  }
  const selected=data.workspaces.find(w=>w.id===state.workspaceId);
  if(state.meta&&selected)state.meta={...state.meta,workspace:selected};
  const unavailable=Boolean(state.meta&&(!selected||selected.deleted));
  if(unavailable&&!state.workspaceUnavailable)toast('当前工作空间已不可用。本页编辑仍保留，请先处理未保存的内容，再选择其他空间。');
  state.workspaceUnavailable=unavailable;canonicalizeWorkspacePage();renderWorkspacePicker();return true;
 }catch(error){if(current())throw error;return false;}
}
async function refreshWorkspaceChoices(p){
 // Keep the existing list and the user's input available while checking the catalog.
 if(!state.meta||state.workspaceSwitching||workspaceSwitchAttempt)return;
 if(!p.workspaceNotice){
  const notice=document.createElement('div');
  notice.className='workspace-picker-notice';
  notice.innerHTML='<span role="status"></span><button type="button" class="text-button" hidden>重试</button>';
  p.empty.after(notice);
  notice.querySelector('button').addEventListener('click',()=>{
   p.search.focus({preventScroll:true});
   void refreshWorkspaceChoices(p);
  });
  p.workspaceNotice=notice;
 }
 const notice=p.workspaceNotice,request=Symbol(),context=workspaceContext();
 p.workspaceRead=request;
 notice.hidden=false;
 $('button',notice).hidden=true;
 $('span',notice).textContent='正在更新空间列表…';
 p.list.setAttribute('aria-busy','true');
 try{
  await loadWorkspaces();
  if(request===p.workspaceRead)notice.hidden=true;
 }catch{
  if(request!==p.workspaceRead||!workspaceContextCurrent(context))return;
  $('span',notice).textContent='列表更新失败，当前显示上次读取的空间。';
  $('button',notice).hidden=false;
 }finally{
  if(request===p.workspaceRead){
   p.list.removeAttribute('aria-busy');
   if(pickerOpen===p)positionPicker(p);
  }
 }
}
function applyWorkspaceRecord(saved){
 ++workspaceCatalogRequest;const prior=(state.workspaces||[]).find(w=>w.id===saved.id),current=prior?.revision>saved.revision?prior:saved;
 state.workspaces=prior?state.workspaces.map(w=>w.id===saved.id?current:w):[...(state.workspaces||[]),current];
 if(state.meta&&current.id===state.workspaceId){state.meta={...state.meta,workspace:current};state.workspaceUnavailable=Boolean(current.deleted);}return current;
}
function renderWorkspacePicker(){
 const picker=$('#workspace-picker'),spaces=state.workspaces||[],unavailable=state.meta&&!spaces.some(w=>w.id===state.workspaceId&&!w.deleted);
 // The tab preference follows the document actually opened, never a target
 // whose navigation can still be declined by a native leave confirmation.
 if(state.meta?.workspace?.id===state.workspaceId&&!unavailable)try{sessionStorage.setItem('agent-workspace',state.workspaceId);}catch{}
 const choices=spaces.filter(w=>!w.deleted);
 if(unavailable)choices.unshift({id:state.workspaceId,name:'空间不可用 · '+(state.meta.workspace?.name||'当前空间'),disabled:true});
 // Keep the live option nodes during polling. Serialising escaped labels can
 // change quote entities even when the catalog itself has not changed.
 const changed=choices.length!==picker.options.length||choices.some((space,index)=>{
  const option=picker.options[index];
  return option.value!==space.id||option.textContent!==space.name||option.disabled!==!!space.disabled||
    option.dataset.description!==(space.business||'');
 });
 if(changed)picker.replaceChildren(...choices.map(space=>{
  const option=new Option(space.name,space.id);
  option.dataset.description=space.business||'';
  option.disabled=!!space.disabled;
  return option;
 }));
 const current=spaces.find(w=>w.id===state.workspaceId)||state.meta?.workspace;
 const business=current?.business||'';
 if($('#tenant').textContent!==business)$('#tenant').textContent=business;
 picker.value=state.workspaceId;
 const busy=!!workspaceSwitchAttempt&&workspaceSwitchAttempt.phase!=='error';
 if(picker.disabled!==busy)picker.disabled=busy;
 if(busy)picker.setAttribute('aria-busy','true');else picker.removeAttribute('aria-busy');
 if(typeof refreshFormControls==='function')refreshFormControls();
}
function workspaceSwitchBlocked(identity){
 if(typeof assetDialogState!=='undefined'&&$('#asset-dialog')?.open&&identity!==state.workspaceId&&(assetDialogState.saving||assetDialogState.reviewing||assetHasUnsavedChanges()))return '请先保存或关闭当前资料编辑，再切换工作空间。';
 if(typeof learningUI!=='undefined'&&typeof learningDialog!=='undefined'&&learningDialog.open&&identity!==state.workspaceId)return '请先保存或关闭当前复盘与本体审阅，再切换工作空间。';
 if(typeof skillEditor!=='undefined'&&$('#skill-editor-dialog')?.open&&(skillEditor?.dirty||skillEditor?.saving||skillEditor?.reviewing||skillEditor?.saveAttempt))return '请先保存或关闭当前技能包，再切换工作空间。';
 if(state.agentOpening||state.agentSaveReviewLoading)return '正在读取或核对智能体配置，请稍后切换空间。';
 if(state.runtimeSaving)return '运行时配置正在保存，请完成后再切换工作空间。';
 if(typeof taskJourney!=='undefined'&&(taskJourney.saving||taskJourney.submissionReviewing||taskJourney.opening||taskJourney.draftSaving||taskJourney.draftDiscarding||(taskJourney.returnToTask&&taskJourney.workspace!==identity)||($('#create-dialog').open&&typeof taskHasChanges==='function'&&taskHasChanges())))return '请先返回任务，完成或放弃当前设置后再切换空间。';
 if(state.domainManagementReturn&&identity!==state.domainManagementReturn.workspace)return '请先返回智能体配置，处理保留的编辑后再切换工作空间。';
 if($('#domain-dialog')?.open)return '请先保存或关闭当前领域配置，再切换工作空间。';
 if(state.skillManagementReturn&&identity!==state.skillManagementReturn.workspaceId)return '请先返回 Agent 配置，保存或关闭当前编辑，再切换工作空间。';
 if($('#operations-dialog')?.open)return '请先保存或关闭当前设置，再切换工作空间。';
 if($('#agent-dialog').open&&(state.agentDirty||state.agentSaving||state.agentDomainSaving))return '请先保存或关闭当前智能体配置，再切换工作空间。';
 if($('#workspace-dialog')?.open&&(workspaceDialogState.saving||workspaceHasUnsavedChanges()))return '请先保存或关闭当前空间信息，再切换工作空间。';
 return '';
}
async function switchWorkspace(identity){
 const blocked=workspaceSwitchBlocked(identity);if(blocked){cancelWorkspaceSwitch(false);renderWorkspacePicker();toast(blocked);return;}
 if(identity===state.workspaceId&&state.meta?.workspace?.id===identity){cancelWorkspaceSwitch(false);renderWorkspacePicker();return;}
 if(!state.workspaces.some(w=>w.id===identity&&!w.deleted)){cancelWorkspaceSwitch(false);renderWorkspacePicker();toast('目标工作空间已不可用，请重新选择。');return;}
 if(workspaceSwitchAttempt?.phase==='loading'){
  if(workspaceSwitchAttempt.identity===identity)return;
  cancelWorkspaceSwitch(false,false);
 }
 if(state.busy){beginWorkspaceSwitch(identity,'queued');state.nextWorkspace=identity;return;}
 const context=workspaceContext(),attempt=beginWorkspaceSwitch(identity,'loading');state.busy=true;state.workspaceSwitching=true;
 try{
  // Preflight the target without changing the current context or closing editors.
  const request={workspace:identity,payload:undefined,switchFrom:context.workspace},[session,data]=await Promise.all([api('/api/session',undefined,15000,true,request),api('/api/runs',undefined,15000,true,request)]);
  if(!workspaceSwitchOwned(attempt))return;
  if(!workspaceSwitchRouteCurrent(attempt)){cancelWorkspaceSwitch(false);return;}
  if(!workspaceContextCurrent(context))throw Error('工作空间或身份已变化，请在当前页面重新选择空间。');
  if(session.workspace?.id!==identity||(context.tenant&&session.tenant!==context.tenant))throw Error('目标空间会话不匹配，已保留当前工作空间。');
  if(context.principal!==undefined&&session.principal!==context.principal)throw Error('目标空间身份不匹配，已保留当前工作空间。');
  const changed=workspaceSwitchBlocked(identity);if(changed){cancelWorkspaceSwitch(false);toast(changed);return;}
  if(typeof persistFlowDraft==='function'&&!persistFlowDraft())throw Error('工作流恢复副本未能保留，请先保存或处理当前编辑。');
  saveRoutePosition();
  // Keep the outgoing document intact for browser history and the back/forward
  // cache. Clearing its content first would also erase its scroll position.
  if(typeof URL==='function'&&typeof location.assign==='function'){clearTimeout(attempt.timer);attempt.phase='navigating';renderWorkspaceSwitch(attempt);location.assign(workspacePageURL(identity,'#/workbench'));return;}
  cancelWorkspaceSwitch(false,false);
  $$('dialog[open]').forEach(d=>d.close());state.workspaceId=identity;state.meta=session;state.workspaceUnavailable=false;state.runtimeConfig=session.runtime_config;
  state.selected=null;state.detail=null;state.runs=data.runs;state.counts=data.counts;state.runStatusCounts=data.status_counts;state.limit=data.limit;state.agents=[];state.library=null;state.fingerprint='';state.search='';state.filter='all';state.runAgent='';state.runDomain='';state.runSort='created_desc';state.runAfter='';state.runBefore='';state.runCursor=null;state.runCursorStack=[];state.runPage=null;state.agentRuns=null;state.commandResources=null;state.commandRunResults=null;state.roleCatalog=null;state.agentDomains=null;state.domainCatalog=null;state.domainQuery='';state.domainStatus='active';state.domainFeedback=null;state.domainManagementReturn=null;state.domainCatalogRequest=(state.domainCatalogRequest||0)+1;state.agentProcessingDomain=null;state.flows=null;state.flowDetail=null;state.flowChat=null;state.flowChats=[];state.libraryQuery='';state.librarySearch='';state.libraryStatus='';state.skills=null;state.skillCatalog=null;state.skillQuery='';state.skillFilter='all';state.libraryFeedback=null;state.skillFeedback=null;state.workspaceFeedback=null;state.dailyOperations=null;state.evaluations=null;state.operationStatus=null;state.attention=null;state.savedTaskDraft=null;state.taskKnowledge=null;state.taskKnowledgeError='';state.skillManagementReturn=null;state.renderedRouteKey='';if(typeof taskJourney!=='undefined'){taskJourney.initial='';taskJourney.returnToTask=false;taskJourney.workspace=null;taskJourney.agentOptions=null;taskJourney.serverRevision=0;taskJourney.ownsDraft=false;taskJourney.sourceRun=null;}state.libraryRequest=(state.libraryRequest||0)+1;state.skillsRequest=(state.skillsRequest||0)+1;
  if(typeof initForm==='function')initForm();renderWorkspacePicker();$('#content').innerHTML='<div class="loading" role="status">正在打开工作空间…</div>';location.hash='#/workbench';
 }catch(error){if(!workspaceSwitchOwned(attempt))return;clearTimeout(attempt.timer);if(workspaceContextCurrent(context)){attempt.phase='error';attempt.error=error.message||'暂时无法读取目标空间，请重试。';renderWorkspaceSwitch(attempt,true);}else cancelWorkspaceSwitch(false,false);renderWorkspacePicker();throw error;}finally{if(workspaceSwitchOwned(attempt)){state.busy=false;state.workspaceSwitching=false;releaseWorkspaceSwitchSource(attempt);renderWorkspacePicker();}}
 await refresh();const selected=state.workspaces.find(w=>w.id===identity);toast('已进入“'+(selected?.name||'工作空间')+'”');
}
function workspaceAvailabilityNotice(){return state.meta&&!(state.workspaces||[]).some(w=>w.id===state.workspaceId&&!w.deleted)?'<section class="resource-feedback" role="status"><div><strong>当前工作空间不可用</strong><p>本页内容仍属于原空间。请先处理未保存的编辑，再进入其他空间；也可在下方恢复原空间。</p></div></section>':'';}
function workspaceDirectoryState(){
 const scope=JSON.stringify([state.meta?.tenant,state.meta?.principal]);
 if(state.workspaceDirectory?.scope!==scope)state.workspaceDirectory={scope,query:'',status:'all',sort:'current',archiveOpen:null};
 return state.workspaceDirectory;
}
function workspaceDirectoryMatches(workspace,directory=workspaceDirectoryState()){
 const text=[workspace.name,workspace.business,workspace.scenario,workspace.description].join(' ').toLocaleLowerCase(),query=directory.query.trim().toLocaleLowerCase();
 const matches=query.split(/\s+/).filter(Boolean).every(word=>text.includes(word))||[workspace.project_id,workspace.id].some(id=>String(id||'').toLocaleLowerCase().includes(query));
 return (directory.status==='all'||(directory.status==='deleted'?workspace.deleted:!workspace.deleted))&&matches;
}
function workspaceDirectoryDescription(workspace){
 return `<p class="workspace-card-description muted">${esc(workspace.description||'尚未填写空间说明')}</p>`;
}
function workspaceDirectoryDetails(workspace){
 const id=esc(workspace.id);return `<details class="workspace-full-description" data-key="workspace-description-${id}"><summary id="workspace-description-${id}">完整空间信息</summary><div class="workspace-full-fields">${[['name','空间名称'],['business','所属业务'],['scenario','使用场景'],['description','空间说明']].map(([key,label])=>`<section><h3 id="workspace-label-${key}-${id}">${label}</h3><p id="workspace-reading-${key}-${id}" class="workspace-reading" tabindex="0" role="region" aria-labelledby="workspace-label-${key}-${id}">${esc(workspace[key]||'尚未填写')}</p></section>`).join('')}</div></details>`;
}
function captureWorkspaceReading(){
 const selection=document.getSelection();return $$('.workspace-reading').filter(e=>e.checkVisibility()).map(e=>({id:e.id,text:e.textContent,top:e.scrollTop,left:e.scrollLeft,selection:!$('dialog[open]')&&selection&&!selection.isCollapsed&&selection.anchorNode===e.firstChild&&selection.focusNode===e.firstChild?[selection.anchorOffset,selection.focusOffset]:null}));
}
function restoreWorkspaceReading(saved){
 for(const item of saved||[]){const element=document.getElementById(item.id);if(!element?.checkVisibility()||element.textContent!==item.text)continue;const selection=document.getSelection();if(item.selection&&!$('dialog[open]')&&selection?.isCollapsed&&element.firstChild?.nodeType===Node.TEXT_NODE){selection.setBaseAndExtent(element.firstChild,item.selection[0],element.firstChild,item.selection[1]);}element.scrollTop=item.top;element.scrollLeft=item.left;}
}
// Only the current workspace can open these destinations without a switch.
// Keep inactive spaces free of links that would open the wrong resources.
function workspaceResourceMap(){
 const destinations=[['workbench','grid','任务工作台'],['agents','agent','智能体'],['library','book','知识库']];
 return `<nav class="workspace-resource-map" aria-label="当前空间的资源">
  <svg class="workspace-folder-art" viewBox="0 0 200 174" fill="none" aria-hidden="true" focusable="false">
   <g stroke="var(--feature-line)" stroke-linejoin="round">
    <path d="m6 93 90-46 98 51-90 47zM10 67l169 88M35 159l149-77" stroke-dasharray="3 5"/>
    <path d="m24 118 67-34q9-5 18 0l68 34q8 5 0 10l-68 34q-9 5-18 0l-67-34q-8-5 0-10Z" fill="var(--feature-line)"/>
    <path d="m24 111 67-34q9-5 18 0l68 34q8 5 0 10l-68 34q-9 5-18 0l-67-34q-8-5 0-10Z" fill="var(--surface)"/>
    <path d="m58 111 46-21 52 23-46 25Z" fill="var(--blue-soft)" stroke="none"/>
    <circle cx="35" cy="80" r="3.5" fill="var(--surface)"/><circle cx="179" cy="85" r="4" fill="var(--surface)"/>
   </g>
   <g stroke-linejoin="round" stroke-linecap="round">
    <path d="M48 106 32 29q-1-8 6-6l32 7q4 1 6 6l7 11 57 13q6 2 6 9l-2 55-7 8-83-19q-5-1-6-7Z" fill="#126853"/>
    <path d="M52 104 37 29l32 7 8 16 61 14 2 60Z" fill="#2aa083"/>
    <path d="M62 98 49 24q-1-5 4-4l80 16q5 1 6 6l11 68Z" stroke="#719ccb" fill="#abcff5"/>
    <path d="M62 102 66 29q0-6 6-5l75 17q6 1 6 7l-5 61Z" fill="#fbfdfc" stroke="#89b8ad"/>
    <path d="m78 38 44 10m-44-1 30 7" stroke="#a6c9bd" stroke-width="3"/>
    <path d="M48 107 58 59q1-7 8-5l40 9 11-8q3-2 8-1l37 8q5 1 3 8l-19 58q-2 7-10 5l-83-19q-7-1-5-7Z" fill="#31ad8a"/>
    <path d="M49 105 59 58q1-6 8-4l39 9 11-9q3-2 8-1l37 8q5 1 3 7l-18 55q-2 7-10 5l-83-19q-6-1-5-4Z" fill="#70dcb6"/>
    <path d="m61 57 44 10q2 0 5-2l10-8q1-1 4 0l37 8" stroke="#adf1d6" stroke-width="2"/>
    <g fill="#065445" transform="matrix(1 .23 -.24 .98 92 76)">
      <path d="m0 9 15-8 15 8-6 3-9-4-9 4ZM0 13l6 3v4l7 4v6L0 23Zm30 0-6 3v4l-7 4v6l13-7Z"/>
      <path d="m9 15 6-3 6 3-6 3Z"/>
    </g>
    <path d="M161 17v17m-8-8h16M20 37v10m-5-5h10" stroke="var(--illustration)" stroke-width="2"/>
   </g>
  </svg>
  <svg class="workspace-connectors" viewBox="0 0 70 150" preserveAspectRatio="none" fill="none" aria-hidden="true" focusable="false">
   <path d="M2 75H70M14 75q16 0 16-16V41q0-16 16-16H70M14 75q16 0 16 16v18q0 16 16 16H70" stroke="var(--illustration)" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
   <circle cx="6" cy="75" r="4" fill="var(--illustration)"/>
  </svg>
  ${destinations.map(([view,glyph,label])=>`<a id="workspace-resource-${view}" href="#/${view}">${icon(glyph)}<span>${label}</span>${icon('arrow')}</a>`).join('')}
 </nav>`;
}
function workspaceDirectoryCard(w){
 const current=w.id===state.workspaceId,id=esc(w.id);
 return `<article id="workspace-card-${id}" tabindex="-1" class="panel workspace-card ${current?'is-current':''} ${state.workspaceFeedback?.id===w.id?'resource-highlight':''}" aria-label="${esc(w.name)}${current?'，当前空间':''}">
 <div class="workspace-card-body"><div class="workspace-card-main"><div class="workspace-card-header"><span class="workspace-card-icon">${icon('workspace')}</span><div><h2>${esc(w.name)}</h2><span class="pill ${current?'good':''}">${current?'当前空间':'可用'}</span></div></div>${workspaceDirectoryDescription(w)}</div>
 <div class="workspace-card-context"><dl class="facts">${fact('所属业务',w.business)}${fact('使用场景',w.scenario)}</dl><details class="technical-details" data-key="workspace-meta-${id}"><summary id="workspace-meta-${id}">空间标识与版本</summary><dl class="facts">${fact('项目标识',w.project_id,true)}${fact('配置版本','v'+w.revision)}</dl><p class="field-help">项目标识创建后固定，编辑名称不会改写历史快照。</p></details></div>${current?workspaceResourceMap():''}</div>
 ${workspaceDirectoryDetails(w)}<div class="workspace-card-footer"><div class="agent-card-actions"><button class="button ${current?'secondary':'primary'}" id="workspace-enter-${id}" data-switch-workspace="${id}" ${current?'disabled aria-label="'+esc(w.name)+'，你正在此空间"':'aria-label="进入 '+esc(w.name)+'"'}>${current?'正在使用':'进入空间'}</button><button id="workspace-edit-${id}" class="button secondary" data-edit-workspace="${id}" aria-label="编辑 ${esc(w.name)}">编辑</button></div><button id="workspace-delete-${id}" class="text-button danger-text" data-delete-workspace="${id}" aria-label="删除 ${esc(w.name)}">删除</button></div></article>`;
}
function workspacesPage(){
 const spaces=state.workspaces||[],directory=workspaceDirectoryState(),filtered=spaces.filter(w=>workspaceDirectoryMatches(w,directory));
 const archive=$('.workspace-directory .workspace-archive'),archiveKey=JSON.stringify([directory.query,directory.status]);
 if(archive?.dataset.workspaceDirectoryKey===archiveKey)directory.archiveOpen=archive.open;
 const compare=(a,b)=>directory.sort==='updated'?(b.updated_at||0)-(a.updated_at||0)||a.name.localeCompare(b.name,'zh-CN'):directory.sort==='current'?(Number(b.id===state.workspaceId)-Number(a.id===state.workspaceId))||a.name.localeCompare(b.name,'zh-CN'):a.name.localeCompare(b.name,'zh-CN');
 filtered.sort(compare);const active=filtered.filter(w=>!w.deleted),deleted=filtered.filter(w=>w.deleted),searching=Boolean(directory.query.trim()),narrowed=searching||directory.status!=='all';
 const empty=`<section class="panel resource-empty"><h2>${spaces.length?'没有匹配的工作空间':'创建第一个工作空间'}</h2><p>${spaces.length?'尝试其他关键词，或清除筛选查看可用和已删除的空间。':'按业务和场景组织你的智能体、任务与知识。'}</p>${spaces.length?'<button id="workspace-directory-empty-clear" class="button secondary" data-workspace-directory-clear>清除筛选</button>':'<button class="button primary" data-action="new-workspace">创建工作空间</button>'}</section>`;
 return `<div class="workspace-directory"><div class="page-head"><div><p class="eyebrow">WORKSPACES</p><h1>工作空间管理</h1><p>为不同业务和场景建立独立空间，分别管理智能体、任务与知识。</p></div><button id="workspace-create" class="button primary" data-action="new-workspace">${icon('plus')}创建工作空间</button></div>${workspaceAvailabilityNotice()}${workspaceFeedback()}${directoryDrafts.banner('workspace')}
 <div class="workspace-directory-toolbar" role="search" aria-label="查找工作空间"><label for="workspace-directory-search">搜索空间<input id="workspace-directory-search" type="search" maxlength="2000" autocomplete="off" value="${esc(directory.query)}" placeholder="名称、业务、场景、说明或标识"></label><label for="workspace-directory-status">空间状态<select id="workspace-directory-status">${[['all','全部空间'],['active','可用空间'],['deleted','已删除的空间']].map(([value,label])=>`<option value="${value}" ${directory.status===value?'selected':''}>${label}</option>`).join('')}</select></label><label for="workspace-directory-sort">排序<select id="workspace-directory-sort">${[['current','当前空间优先'],['name','按名称'],['updated','最近更新']].map(([value,label])=>`<option value="${value}" ${directory.sort===value?'selected':''}>${label}</option>`).join('')}</select></label>${narrowed?'<button id="workspace-directory-clear" class="text-button" data-workspace-directory-clear>清除筛选</button>':''}</div>
 <p class="workspace-directory-results" role="status">显示 ${active.length} 个可用空间、${deleted.length} 个已删除空间 / 共 ${spaces.length} 个${searching?' · 匹配“'+esc(directory.query.trim())+'”':''}。</p>
 ${active.length?`<div class="workspace-grid">${active.map(workspaceDirectoryCard).join('')}</div>`:!filtered.length?empty:''}
 ${deleted.length?`<details class="panel removed-spaces workspace-archive" data-key="workspace-archive" data-workspace-directory-key="${esc(archiveKey)}" ${(directory.archiveOpen??(searching||directory.status==='deleted'))?'open':''}><summary id="workspace-archive-summary"><span>已删除的空间</span><span class="section-count">${deleted.length}</span></summary><p class="muted">历史任务、配置和审计保留。恢复空间后，可继续查看与使用。</p>${deleted.map(w=>`<div id="workspace-deleted-${esc(w.id)}" tabindex="-1" class="mini-heading"><div><strong>${esc(w.name)}</strong><p class="field-help">${esc(w.business)} · ${esc(w.scenario)}</p>${workspaceDirectoryDetails(w)}</div><button id="workspace-restore-${esc(w.id)}" class="button secondary" data-restore-workspace="${esc(w.id)}" aria-label="恢复 ${esc(w.name)}">恢复空间</button></div>`).join('')}</details>`:''}</div>`;
}
function rememberWorkspaceDirectoryOpener(dialog){
 if(state.view!=='workspaces')return;
 const source=document.activeElement,entry={source,id:source?.id,context:workspaceContext(),route:state.routeVersion};dialog.directoryOpening=entry;
 dialog.addEventListener('close',()=>{
  if(dialog.open||dialog.directoryOpening!==entry||state.view!=='workspaces'||state.routeVersion!==entry.route||!workspaceContextCurrent(entry.context)||$$('dialog[open]').length)return;
  const target=(entry.id&&document.getElementById(entry.id))||(entry.source?.isConnected?entry.source:null)||$('#workspace-directory-search'),active=document.activeElement;
  if(active&&active!==document.body&&active!==document.documentElement&&active!==$('#content')&&active!==target&&!dialog.contains(active))return;
  if(target&&!target.disabled){target.focus({preventScroll:true});target.scrollIntoView?.({block:'nearest',behavior:'instant'});}
 },{once:true});
}
document.addEventListener('input',event=>{if(event.target.id==='workspace-directory-search'){Object.assign(workspaceDirectoryState(),{query:event.target.value,archiveOpen:null});if(!event.isComposing)render();}});
document.addEventListener('compositionend',event=>{if(event.target.id==='workspace-directory-search'){Object.assign(workspaceDirectoryState(),{query:event.target.value,archiveOpen:null});render();}});
document.addEventListener('change',event=>{if(!['workspace-directory-status','workspace-directory-sort'].includes(event.target.id))return;const directory=workspaceDirectoryState();if(event.target.id==='workspace-directory-status'){Object.assign(directory,{status:event.target.value,archiveOpen:null});render();}if(event.target.id==='workspace-directory-sort'){directory.sort=event.target.value;render();}});
document.addEventListener('click',event=>{
 if(event.target.closest('[data-workspace-directory-clear]')){Object.assign(workspaceDirectoryState(),{query:'',status:'all'});render();$('#workspace-directory-search')?.focus({preventScroll:true});}
 const locate=event.target.closest('[data-workspace-locate]');if(!locate)return;const workspace=(state.workspaces||[]).find(w=>w.id===locate.dataset.workspaceLocate);if(!workspace)return;
 Object.assign(workspaceDirectoryState(),{query:'',status:workspace.deleted?'deleted':'active'});render();const target=document.getElementById((workspace.deleted?'workspace-deleted-':'workspace-card-')+workspace.id);target?.focus({preventScroll:true});target?.scrollIntoView({block:'center',behavior:'instant'});
});
function openWorkspace(identity=null,draft=null){if(workspaceDialogState.saving){toast('空间信息正在保存，请稍候。');return;}const w=(state.workspaces||[]).find(w=>w.id===identity),form=$('#workspace-form');form.reset();form.dataset.id=w?.id||'';form.dataset.revision=w?.revision||0;$('#workspace-dialog-title').textContent=w?'编辑工作空间':'创建工作空间';directoryReset('workspace');for(const field of ['name','business','scenario','description'])$('#workspace-'+field).value=w?.[field]||'';$('#workspace-error').hidden=true;workspaceDialogState.initial=workspaceFormSnapshot();workspaceDialogState.context=workspaceContext();workspaceDialogState.saving=false;workspaceDialogState.focus=null;rememberWorkspaceDirectoryOpener($('#workspace-dialog'));$('#workspace-dialog').showModal();$('#workspace-name').focus();directoryDrafts.start('workspace',draft);showDirectoryPreview('workspace');}
const workspaceLifecycleRequests=new Map();
async function workspaceLifecycle(identity,deleted,revision){
 if(deleted&&state.domainManagementReturn?.workspace===identity)throw Error('请先返回智能体配置，处理保留的编辑后再删除空间。');
 if(deleted&&state.skillManagementReturn?.workspaceId===identity)throw Error('请先返回 Agent 配置，处理保留的编辑后再删除空间。');
 if(deleted&&identity===state.workspaceId&&typeof taskJourney!=='undefined'&&(taskJourney.saving||taskJourney.submissionReviewing||taskJourney.opening||taskJourney.draftSaving||taskJourney.draftDiscarding||taskJourney.returnToTask||($('#create-dialog').open&&typeof taskHasChanges==='function'&&taskHasChanges())))throw Error('请先返回任务，完成或放弃当前设置后再删除空间。');
 const route=state.routeVersion,sourceId=document.activeElement?.id;const context=workspaceContext(),key=JSON.stringify([context.tenant,context.principal,context.workspace,identity]),existing=workspaceLifecycleRequests.get(key);
 if(existing){if(existing.deleted!==deleted)throw Error('空间操作正在处理，请稍候。');return existing.promise;}
 const w=state.workspaces.find(w=>w.id===identity),scope=context.workspace;
 if(!w)throw Error('请刷新工作空间列表后重试。');
 const promise=(async()=>{
  const data={revision:revision??w.revision},saved=await api('/api/workspaces/'+identity+'/'+(deleted?'delete':'restore'),data,15000,true,{workspace:scope,payload:JSON.stringify(data)});
  if(!workspaceContextCurrent(context))return saved;
  // The committed response is sufficient to update the directory. A follow-up
  // read must never turn a completed deletion/restoration into a failed write.
  const current=applyWorkspaceRecord(saved);
  if(current.revision>saved.revision){if(state.workspaceFeedback?.id===identity)state.workspaceFeedback=null;state.fingerprint='';renderWorkspacePicker();render();toast('此操作已完成，空间随后又被更新；已保留当前状态。');return saved;}
  const message=deleted?'空间已删除，历史数据保留，可随时恢复。':'空间已恢复，可继续使用。';
  if(state.workspaceId===scope){
   if(deleted&&identity===state.meta?.workspace?.id){
    const fallback=state.workspaces.find(item=>!item.deleted);
    const blocked=fallback?workspaceSwitchBlocked(fallback.id):'';
    if(blocked){state.workspaceFeedback={id:saved.id,name:saved.name,operation:'delete'};state.fingerprint='';renderWorkspacePicker();render();toast('空间已删除，本页编辑仍保留。'+blocked);return saved;}
    if(fallback&&typeof URL==='function'&&typeof location.assign==='function'){
     toast(message);location.assign(workspacePageURL(fallback.id,'#/workspaces'));return saved;
    }
    try{if(fallback)await switchWorkspace(fallback.id);}catch(error){toast(message+' 打开其他空间失败，请刷新页面：'+error.message);return saved;}
   }
   state.workspaceFeedback={id:saved.id,name:saved.name,operation:deleted?'delete':'restore'};
   state.fingerprint='';renderWorkspacePicker();if(state.view==='workspaces'){render();if(state.routeVersion===route&&!$('dialog[open]')&&(!document.activeElement?.id||document.activeElement.id===sourceId))focusWorkspaceFeedback();}toast(message);
  }
  return saved;
 })();
 workspaceLifecycleRequests.set(key,{deleted,promise});
 try{return await promise;}finally{if(workspaceLifecycleRequests.get(key)?.promise===promise)workspaceLifecycleRequests.delete(key);}
}
let workspaceDeleteSequence=0;
async function confirmWorkspaceDelete(identity){
 const w=state.workspaces.find(w=>w.id===identity);if(!w)return;
 const dialog=$('#confirm-dialog'),submit=$('#confirm-submit'),context=workspaceContext(),token=String(++workspaceDeleteSequence);
 let review=null,loading=false,mutating=false;
 const active=()=>dialog.open&&dialog.dataset.workspaceDelete===token&&submit.onclick===onSubmit&&workspaceContextCurrent(context);
 const draw=(content)=>{
  $('#confirm-body').innerHTML='<p>该空间将停止使用。Agent、任务、知识和审计记录会保留，你可以在“已删除的空间”中恢复。</p><div id="workspace-delete-check" role="status" aria-live="polite">'+content+'</div><button id="workspace-delete-recheck" type="button" class="button secondary">重新检查</button>';
  const retry=$('#workspace-delete-recheck');retry.disabled=loading||mutating;retry.onclick=()=>{if(!loading&&!mutating)return inspect();};
 };
 const inspect=async(message=null)=>{
  if(!active())return;
  loading=true;review=null;submit.disabled=true;submit.textContent='正在检查…';submit.setAttribute('aria-busy','true');
  $('#confirm-error').hidden=!message;if(message)$('#confirm-error').textContent=message;
  draw('<p>正在检查未完成任务、排队消息和工作流…</p>');
  try{
   const result=await api('/api/workspaces/'+identity+'/deletion-check');
   if(!active())return;
   if(result.workspace?.id!==identity)throw Error('空间检查结果不匹配，请重新检查。');
   review=result;$('#confirm-title').textContent='删除“'+result.workspace.name+'”？';
   draw(result.can_delete?'<p>当前没有阻止删除的事项。删除时会再次检查。</p>':'<p><strong>暂时无法删除此空间</strong></p><ul>'+result.blockers.map(item=>'<li>'+esc(item.message)+'</li>').join('')+'</ul><p class="field-help">处理后可重新检查。</p>');
  }catch(error){
   if(!active())return;
   draw('<p>未能完成检查，空间尚未删除。请重新检查。</p>');$('#confirm-error').textContent=error.message;$('#confirm-error').hidden=false;
  }finally{
   loading=false;
   if(active()){submit.disabled=mutating||!review?.can_delete;submit.textContent='删除空间';submit.removeAttribute('aria-busy');$('#workspace-delete-recheck').disabled=mutating;}
  }
 };
 async function onSubmit(){
  if(!active()||loading||mutating||!review?.can_delete)return;
  mutating=true;submit.disabled=true;submit.textContent='正在删除…';submit.setAttribute('aria-busy','true');$('#workspace-delete-recheck').disabled=true;
  try{await workspaceLifecycle(identity,true,review.workspace.revision);if(active())dialog.close();}
  catch(error){mutating=false;if(active()){await inspect(error.message);if(active())$('#confirm-error').focus();}}
  finally{mutating=false;if(active()){submit.disabled=!review?.can_delete;submit.textContent='删除空间';submit.removeAttribute('aria-busy');$('#workspace-delete-recheck').disabled=false;}}
 }
 dialog.dataset.workspaceDelete=token;$('#confirm-title').textContent='删除“'+w.name+'”？';$('#confirm-error').hidden=true;
 submit.onclick=onSubmit;submit.className='button danger';submit.disabled=true;rememberWorkspaceDirectoryOpener(dialog);dialog.showModal();dialog.querySelector('[data-close]')?.focus();
 await inspect();
}
$('#workspace-picker').addEventListener('change',e=>switchWorkspace(e.target.value).catch(reportWorkspaceSwitchError));
$('#workspace-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(workspaceDialogState.saving)return;
 const route=state.routeVersion,context=workspaceDialogState.context;
 const active=()=>context===workspaceDialogState.context&&workspaceContextCurrent(context);
 if(!active()){toast('工作空间或身份已变化，请重新打开空间信息后保存。');return;}
 await submitDirectoryEditor('workspace',{
  active,
  valid(){
   for(const key of ['name','business','scenario']){
    const field=$('#workspace-'+key);
    if(!field.value.trim()){
     showStructuredFieldError(field,'请填写'+structuredFieldLabel(field)+'，不能只包含空格。');
     field.focus();return false;
    }
   }
   return true;
  },
  setBusy(busy){workspaceDialogState.saving=busy;if(busy)++workspaceCatalogRequest;},
  initial:workspaceDialogState.initial,
  setInitial(snapshot){workspaceDialogState.initial=snapshot;},
  apply(record){
   const latest=applyWorkspaceRecord(record);renderWorkspacePicker();return latest;
  },
  complete(saved,current,created){
   workspaceDialogState.initial=workspaceFormSnapshot();
   $('#workspace-dialog').directoryOpening=null;$('#workspace-dialog').close();
   const newer=current.revision>saved.revision;
   state.workspaceFeedback=newer?null:{id:saved.id,name:saved.name,operation:created?'create':'save'};
   if(state.routeVersion===route){
    if(state.view!=='workspaces')navigate('workspaces');
    state.fingerprint='';render();focusWorkspaceFeedback();
   }
   toast(newer?'空间信息已保存，随后又被更新。已保留当前状态。':created?'工作空间已创建，可继续进入配置':'工作空间已保存');
   const savedRoute=state.routeVersion;
   const visible=()=>workspaceContextCurrent(context)&&state.view==='workspaces'&&state.routeVersion===savedRoute;
   void loadWorkspaces().then(()=>{if(visible()){state.fingerprint='';render();}})
    .catch(error=>{if(visible())toast('工作空间已保存，列表刷新失败：'+error.message);});
  }
 });
});
document.addEventListener('click',async e=>{if(e.target.closest('[data-workspace-feedback-close]')){state.workspaceFeedback=null;render();$('#workspace-directory-search')?.focus({preventScroll:true});return;}if(e.target.closest('[data-action="new-workspace"]'))openWorkspace();const edit=e.target.closest('[data-edit-workspace]');if(edit)openWorkspace(edit.dataset.editWorkspace);const enter=e.target.closest('[data-switch-workspace]');if(enter){try{await switchWorkspace(enter.dataset.switchWorkspace);}catch(error){reportWorkspaceSwitchError(error);}}const del=e.target.closest('[data-delete-workspace]');if(del)confirmWorkspaceDelete(del.dataset.deleteWorkspace);const restore=e.target.closest('[data-restore-workspace]');if(restore){restore.disabled=true;restore.setAttribute('aria-busy','true');try{await workspaceLifecycle(restore.dataset.restoreWorkspace,false);}catch(error){toast(error.message);}finally{restore.disabled=false;restore.removeAttribute('aria-busy');}}});

function workspaceFormSnapshot(){return directorySubmittedValues('workspace',directoryValues('workspace'));}
function workspaceHasUnsavedChanges(){return !!$('#workspace-form').pendingSave||workspaceFormSnapshot()!==workspaceDialogState.initial;}
window.addEventListener('beforeunload',event=>{
 if($('#workspace-dialog').open&&(workspaceDialogState.saving||workspaceHasUnsavedChanges())&&!directoryDrafts.persist('workspace',{force:true})){event.preventDefault();event.returnValue='';}
});
function captureWorkspaceEditingFocus(){const field=document.activeElement;if(!field?.matches('#workspace-form input,#workspace-form textarea'))return workspaceDialogState.focus;return {id:field.id,selection:[field.selectionStart,field.selectionEnd,field.selectionDirection],top:field.scrollTop,left:field.scrollLeft,bodyTop:$('#workspace-form .dialog-body').scrollTop};}
function restoreWorkspaceEditingFocus(saved=workspaceDialogState.focus){const field=saved?.id?$('#'+saved.id):$('#workspace-name');field?.focus({preventScroll:true});if(saved?.selection&&field?.setSelectionRange)field.setSelectionRange(...saved.selection);if(field&&saved){field.scrollTop=saved.top||0;field.scrollLeft=saved.left||0;}if(saved?.bodyTop!==undefined)$('#workspace-form .dialog-body').scrollTop=saved.bodyTop;}
function requestWorkspaceDialogClose(){
 if(workspaceDialogState.saving){toast('工作空间正在保存，请稍候。');return;}
 const editor=$('#workspace-dialog');if(!workspaceHasUnsavedChanges()){editor.close();return;}
 const editingFocus=captureWorkspaceEditingFocus(),dialog=$('#confirm-dialog'),submit=$('#confirm-submit');const pending=$('#workspace-form').pendingSave;
 $('#confirm-title').textContent=pending?'保存结果还未核对，确定关闭？':'放弃未保存的空间更改？';
 $('#confirm-body').textContent=pending?'原提交可能已保存。放弃会移除本页草稿和核对入口，无法撤回已保存的内容。返回后可选择「保留草稿并关闭」。':'放弃会移除本页草稿。返回后可继续编辑，或选择「保留草稿并关闭」。';
 $('#confirm-error').hidden=true;submit.disabled=false;submit.removeAttribute('aria-busy');submit.textContent=pending?'放弃草稿':'放弃更改';submit.className='button danger';let discarded=false;dialog.addEventListener('close',()=>{if(!discarded&&editor.open)restoreWorkspaceEditingFocus(editingFocus);},{once:true});submit.onclick=()=>{discarded=true;directoryDrafts.discard('workspace');dialog.close();editor.close();};dialog.showModal();dialog.querySelector('[data-close]')?.focus();
}
$('#workspace-form').addEventListener('focusin',e=>{if(['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName))workspaceDialogState.focus={id:e.target.id,selection:typeof e.target.selectionStart==='number'?[e.target.selectionStart,e.target.selectionEnd,e.target.selectionDirection]:null};});
$('#workspace-form').addEventListener('focusout',e=>{if(workspaceDialogState.focus?.id===e.target.id&&typeof e.target.selectionStart==='number')Object.assign(workspaceDialogState.focus,{selection:[e.target.selectionStart,e.target.selectionEnd,e.target.selectionDirection],top:e.target.scrollTop,left:e.target.scrollLeft,bodyTop:$('#workspace-form .dialog-body').scrollTop});});
$('#workspace-dialog').addEventListener('cancel',e=>{if(workspaceDialogState.saving||workspaceHasUnsavedChanges()){e.preventDefault();requestWorkspaceDialogClose();}});
document.addEventListener('click',e=>{if(e.target.closest('#workspace-dialog [data-close]')&&(workspaceDialogState.saving||workspaceHasUnsavedChanges())){e.preventDefault();e.stopImmediatePropagation();requestWorkspaceDialogClose();}},true);

function focusWorkspaceFeedback(){const target=document.getElementById('workspace-feedback');target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});}
function workspaceFeedback(){const feedback=state.workspaceFeedback;if(!feedback)return '';const record=(state.workspaces||[]).find(w=>w.id===feedback.id),locate=record&&!workspaceDirectoryMatches(record)?`<button type="button" class="button secondary" data-workspace-locate="${esc(record.id)}">在目录中定位</button>`:'';const deleted=feedback.operation==='delete',current=feedback.id===state.workspaceId,title=feedback.operation==='create'?'工作空间已创建':deleted?'工作空间已删除':feedback.operation==='restore'?'工作空间已恢复':'空间信息已保存',message=deleted?'历史数据继续保留，需要时可恢复使用。':current?'你正在此空间，可继续配置 Agent 与知识。':'当前工作空间保持不变。进入新空间后再配置 Agent、知识与工作流。';return `<section id="workspace-feedback" tabindex="-1" class="resource-feedback" role="status"><div><strong>${esc(feedback.name)} · ${title}</strong><p>${message}</p></div><div class="resource-next-step">${locate}${deleted?`<button class="button secondary" data-restore-workspace="${esc(feedback.id)}">恢复空间</button>`:current?'<a class="button primary" href="#/agents">配置 Agent</a>':`<button class="button primary" data-switch-workspace="${esc(feedback.id)}">进入此空间</button>`}<button class="text-button" data-workspace-feedback-close aria-label="收起空间操作结果">收起</button></div></section>`;}
