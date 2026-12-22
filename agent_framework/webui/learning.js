'use strict';
const learningKinds={KNOWLEDGE:'知识',MEMORY:'记忆',EXPERIENCE:'经验',CAPABILITY:'能力'};
const ontologyPredicates={IS_A:'属于 / 上位概念',PART_OF:'组成部分',RELATED_TO:'相关',REQUIRES:'依赖',PRODUCES:'产出',VALIDATES:'验证'};
const learningUI={session:0,workspace:null,purpose:'retrospective',runId:null,source:null,agents:[],history:[],historyCursor:null,current:null,asset:null,busy:false,reading:false,dirty:false,uncertain:false,request:null,selected:new Set(),output:null,focus:null};
const learningDialog=document.createElement('dialog');learningDialog.id='learning-dialog';learningDialog.className='learning-dialog';learningDialog.setAttribute('aria-labelledby','learning-title');document.body.append(learningDialog);
function learningReturnScope(){return JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal,state.view,state.selected,state.routeVersion,state.libraryTab]);}
function captureLearningReturn(trigger=document.activeElement){
 const task=typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(trigger):null;if(task)return {task,node:task.node};
 const attributes=['data-retrospective','data-new-ontology','data-edit-ontology'],control=trigger?.closest?.(attributes.map(a=>'['+a+']').join(',')),root=$('#content');if(!control||!root?.contains(control))return null;
 const attribute=attributes.find(a=>control.hasAttribute(a)),value=control.getAttribute(attribute),controls=[...root.querySelectorAll('['+attribute+']')].filter(e=>e.getAttribute(attribute)===value);
 return {scope:learningReturnScope(),attribute,value,index:controls.indexOf(control),node:control,top:window.scrollY};
}
function restoreLearningReturn(saved){
 if(!saved||saved.used||learningDialog.open||document.querySelector('dialog[open]'))return;saved.used=true;
 if(saved.task){restoreTaskDialogReturn(saved.task,learningDialog);return;}if(saved.scope!==learningReturnScope())return;
 const root=$('#content');if(!root)return;const controls=[...root.querySelectorAll('['+saved.attribute+']')].filter(e=>e.getAttribute(saved.attribute)===saved.value),exact=controls[saved.index]||controls[0],active=document.activeElement;
 if(active!==document.body&&active!==saved.node&&active!==exact&&!learningDialog.contains(active))return;
 const visible=e=>e?.isConnected&&!e.disabled&&!e.closest('[hidden],[inert]')&&e.getClientRects().length&&(typeof e.checkVisibility!=='function'||e.checkVisibility({checkVisibilityCSS:true}));
 const target=visible(exact)?exact:root.querySelector('#runs-heading,.library-module-heading h2,h1')||root;if(!visible(target))return;if(target!==exact)target.tabIndex=-1;
 target.focus({preventScroll:true});window.scrollTo({top:saved.top,behavior:'instant'});target.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
}
function learningOpeningCurrent(request){return request&&learningUI.opening===request&&request.session===learningUI.session&&request.scope===learningReturnScope()&&learningDialog.open;}
function renderLearningOpening(request){
 const focused=learningDialog.contains(document.activeElement)?document.activeElement?.id:null,title=learningUI.purpose==='ontology'?(request.assetRef?'修订领域本体':'生成领域本体'):'运行复盘';
 learningDialog.setAttribute('aria-busy',String(request.busy));
 learningDialog.innerHTML=`<div class="dialog-head"><h2 id="learning-title">${title}</h2><button id="learning-dismiss" class="icon-button" data-learning-close aria-label="关闭${title}">${icon('close')}</button></div><div class="learning-body"><p role="status">${request.busy?'正在读取当前空间的智能体与来源，可关闭窗口取消等待。':'暂时无法读取。可以在此重新读取，任务和已保存的审阅不会改变。'}</p>${request.error?`<p class="inline-error" role="alert">${esc(request.error)}</p>`:''}</div><div class="dialog-foot"><button id="learning-close" class="button secondary" data-learning-close>关闭</button><button id="learning-opening-retry" class="button primary" data-learning-opening-retry ${request.busy?'aria-disabled="true" aria-busy="true"':''}>${request.busy?'正在读取…':'重新读取'}</button></div>`;
 if(focused)$('#'+focused)?.focus({preventScroll:true});
}
function allLibraryAssets(){const d=state.library;return d?[...d.knowledge,...d.memory.preferences,...(d.memory.notes||[]),...d.experience,...(d.capability_methods||[]),...(d.ontologies||[])]:[];}
function learningError(message,{focus=true}={}){const p=$('#learning-error');if(p){p.textContent=message;p.hidden=false;if(focus)p.focus();}else toast(message);}
function learningSourceOptions(selected=[]){const sources=learningUI.current?.source_context.sources||learningUI.asset?.provenance?.sources||[];return sources.map(s=>`<option value="${esc(s.ref)}" ${selected.includes(s.ref)?'selected':''}>${esc(s.ref)}</option>`).join('');}
function learningSourcesSelect(value,attrs){return `<label>依据来源<select multiple ${attrs} aria-label="依据来源">${learningSourceOptions(value)}</select></label>`;}
function learningAssetLink(ref,kind,title){return `<button type="button" class="button secondary" data-learning-asset="${esc(ref)}" data-learning-kind="${esc(kind)}">查看${esc(learningKinds[kind]||'本体')} · ${esc(title)}</button>`;}
async function openLearning(runId=null,purpose='retrospective',assetRef=null){
 if(learningUI.busy||learningDialog.open)return;
 if(assetRef)assetRef=ontologySaveBaseRef(assetRef);
 ontologySaveEditor=null;learningReviewEditor=null;
 Object.assign(learningUI,{session:learningUI.session+1,workspace:state.workspaceId,purpose,runId,current:null,asset:null,source:null,history:[],historyCursor:null,busy:false,reading:false,dirty:false,uncertain:false,request:null,selected:new Set(),output:null,modelValidation:null,focus:document.activeElement,returnTo:captureLearningReturn()});
 attachLearningRequest(assetRef);
 const request=learningUI.opening={session:learningUI.session,scope:learningReturnScope(),assetRef,busy:false,error:null};
 renderLearningOpening(request);learningDialog.showModal();return retryLearningOpening();
}
async function retryLearningOpening(){
 const request=learningUI.opening;if(!learningOpeningCurrent(request)||request.busy)return;
 const {assetRef}=request,runId=learningUI.runId;request.busy=true;request.error=null;learningUI.busy=true;learningUI.reading=true;renderLearningOpening(request);
 try{
  const loaded=await Promise.allSettled([api('/api/agents?view=catalog'),api(learningHistoryQuery()),runId?api('/api/learning/run/'+encodeURIComponent(runId)):Promise.resolve(null),assetRef?api('/api/knowledge/assets/'+encodeURIComponent(assetRef)+'/history',undefined,15000,true,{workspace:state.workspaceId,requireSession:true}):Promise.resolve(null)]);
  if(!learningOpeningCurrent(request))return;
  const failed=loaded.find(result=>result.status==='rejected');if(failed&&!learningRequestPending())throw failed.reason;
  const [agents,history,source,assetHistory]=loaded.map((result,index)=>result.status==='fulfilled'?result.value:[{agents:[]},{proposals:[]},null][index]);
  if(failed)learningRequestEditor.issue='当前配置或来源暂时无法读取，仍可核对原请求：'+failed.reason.message;
  learningUI.agents=agents.agents.filter(a=>!a.archived);learningUI.history=history.proposals;learningUI.historyCursor=history.next_cursor||null;learningUI.source=source;
  if(assetRef){learningUI.asset=assetHistory.versions.find(a=>a.ref===assetRef);if(!learningUI.asset)throw Error('本体已变化，请刷新知识库。');learningUI.output=structuredClone(learningUI.asset.content);attachOntologySave();}
  learningUI.opening=null;learningUI.busy=false;learningUI.reading=false;renderLearning();
 }catch(error){if(!learningOpeningCurrent(request))return;request.busy=false;request.error=error.message;learningUI.busy=false;learningUI.reading=false;renderLearningOpening(request);}
}
function captureLearningReadings(root){
 const selection=document.getSelection();
 return new Map([...root.querySelectorAll('[data-learning-reading]')].map(e=>[e.dataset.learningReading,{top:e.scrollTop,left:e.scrollLeft,text:e.textContent,selection:selection&&!selection.isCollapsed&&e.firstChild?.nodeType===Node.TEXT_NODE&&selection.anchorNode===e.firstChild&&selection.focusNode===e.firstChild?[selection.anchorOffset,selection.focusOffset]:null}]));
}
function restoreLearningReadings(readings,root){
 if(!readings)return;
 for(const e of root.querySelectorAll('[data-learning-reading]')){
  const saved=readings.get(e.dataset.learningReading);if(!saved||saved.text!==e.textContent)continue;
  if(saved.selection&&e.firstChild?.nodeType===Node.TEXT_NODE&&e.checkVisibility())document.getSelection()?.setBaseAndExtent(e.firstChild,saved.selection[0],e.firstChild,saved.selection[1]);
  e.scrollTop=saved.top;e.scrollLeft=saved.left;
 }
}
function learningRunFacts(){
 const source=learningUI.source,goal=source?.facts.goal||'未记录任务目标';
 return `<section class="learning-run-facts" aria-label="本次复盘的任务来源"><h3>任务来源</h3><p class="learning-goal-preview">${esc(goal)}</p><p class="field-help">运行结果：${esc(labels[source?.facts.status]||source?.facts.status||'未知')} · ${source?.sources.length||0} 份来源</p><details data-learning-disclosure="run-goal"><summary>阅读完整任务目标</summary><div id="learning-run-goal" class="learning-reading" data-learning-reading="run-goal" tabindex="0" role="region" aria-label="完整任务目标">${esc(goal)}</div></details><p class="field-help">复盘不会恢复、授权或重新执行原任务。</p></section>`;
}
function captureLearningView(root=learningDialog){
 let active=document.activeElement;
 const source=active?.closest?.('.select-picker')?.previousElementSibling;
 if(source?.tagName==='SELECT'&&root.contains(source))active=source;
 const data=Object.fromEntries(Object.entries(active?.dataset||{}).filter(([key])=>!['learningDisabled','ontologyValidationDescription'].includes(key)));
 return {key:root.dataset.learningViewKey,preview:root.querySelector('#learning-context-preview')?.textContent,setup:[...root.querySelectorAll('#learning-agent,#learning-instruction,#learning-consent,#learning-operational,[data-ontology-source]')].map(e=>({id:e.id,source:e.dataset.ontologySource!==undefined?e.value:null,value:e.value,checked:e.checked})),readings:captureLearningReadings(root),details:new Map([...root.querySelectorAll('details[data-learning-disclosure]')].map(e=>[e.dataset.learningDisclosure,e.open])),scroll:$('.learning-body',learningDialog)?.scrollTop,dialogScroll:learningDialog.scrollTop,focus:active&&root.contains(active)?{id:active.id,tag:active.tagName,data,value:active.value,start:active.selectionStart,end:active.selectionEnd,direction:active.selectionDirection,top:active.scrollTop,left:active.scrollLeft,height:active.style?.height}:null};
}
function restoreLearningView(snapshot,root=learningDialog){
 if(!snapshot||snapshot.key!==root.dataset.learningViewKey)return false;
 for(const saved of snapshot.setup||[]){const field=saved.id?root.querySelector('#'+saved.id):[...root.querySelectorAll('[data-ontology-source]')].find(e=>e.value===saved.source);if(field){field.value=saved.value;field.checked=saved.checked;}}
 const preview=root.querySelector('#learning-context-preview');if(preview&&snapshot.preview!==undefined)preview.textContent=snapshot.preview;
 for(const details of root.querySelectorAll('details[data-learning-disclosure]'))if(snapshot.details.has(details.dataset.learningDisclosure))details.open=snapshot.details.get(details.dataset.learningDisclosure);
 restoreLearningReadings(snapshot.readings,root);
 const f=snapshot.focus,fields=[...root.querySelectorAll('input,textarea,select,button,[tabindex]')];
 const target=f&&((f.id?fields.find(e=>e.id===f.id):null)||(Object.keys(f.data).length?fields.find(e=>e.tagName===f.tag&&Object.entries(f.data).every(([key,value])=>e.dataset[key]===value)):null));
 if(target&&!target.disabled){target.focus({preventScroll:true});if(target.value===f.value){if(typeof f.start==='number'&&typeof target.setSelectionRange==='function')try{target.setSelectionRange(f.start,f.end,f.direction);}catch{}if(f.height&&target.style)target.style.height=f.height;if(f.top!==undefined)target.scrollTop=f.top;if(f.left!==undefined)target.scrollLeft=f.left;}}
 const body=$('.learning-body',learningDialog);if(body&&snapshot.scroll!==undefined)body.scrollTop=snapshot.scroll;
 // The body owns scrolling in the fixed dialog. A picker can otherwise leave
 // a programmatic offset on the clipped frame and hide its focused control.
 learningDialog.scrollTop=window.getComputedStyle?.(learningDialog)?.overflowY==='hidden'?0:snapshot.dialogScroll;
 return !!target&&!target.disabled;
}
function renderLearning(){
 const view=captureLearningView();
 const u=learningUI,ontology=u.purpose==='ontology',p=u.current,done=p?.status==='DEPOSITED',editing=!!u.output,asset=u.asset;
 learningDialog.setAttribute('aria-busy',String(u.busy));
 const title=ontology?(asset?'修订领域本体':'生成领域本体'):'运行复盘';
 learningDialog.dataset.learningViewKey=JSON.stringify([u.session,u.purpose,u.runId,p?.id,asset?.ref]);
 learningDialog.innerHTML=`<div class="dialog-head"><div><p class="eyebrow">${ontology?'ONTOLOGY':'RUN RETROSPECTIVE'}</p><h2 id="learning-title">${title}</h2></div><button id="learning-dismiss" class="icon-button" data-learning-close aria-label="关闭${title}">${icon('close')}</button></div><div class="learning-body"><section id="learning-review-recovery" class="learning-request-recovery" aria-label="审阅与沉淀恢复" tabindex="-1" hidden></section><section id="ontology-save-recovery" class="learning-request-recovery" aria-label="本体保存恢复" tabindex="-1" hidden></section><section id="learning-request-recovery" class="learning-request-recovery" aria-label="生成请求恢复" tabindex="-1" hidden></section>${!editing?learningSetup()+(p?.repairable?'<p class="field-help">生成结果已保留，可创建修复草稿并逐项校验。</p><button class="button secondary" data-learning-repair>创建修复草稿</button>':''):`<div class="learning-state-bar"><span class="pill ${done?'good':''}">${done?'已沉淀':asset?'新版本草稿':p?.status==='DRAFT'?'建议待审阅':esc(p?.status)}</span><span class="field-help">${done?'已保留原始来源和确认回执。':'逐项核对内容与引用；保存不代表发布，也不改变工具权限。'}</span></div>${done?`<div class="resource-feedback" role="status"><div><strong>已沉淀 ${p.receipt.assets.length} 项</strong><p>知识、记忆和能力方法保存为私有草稿；经验需离线评测后审核发布。</p></div></div><div class="learning-receipt">${p.receipt.assets.map(a=>learningAssetLink(a.ref,a.kind,a.title)).join('')}</div>`:''}${ontology?ontologyEditor():reviewEditor()}<details class="technical-details" data-learning-disclosure="technical"><summary>生成信息与冻结来源</summary><pre id="learning-generation-source" class="learning-reading" data-learning-reading="generation-source" tabindex="0" role="region" aria-label="生成信息与冻结来源">${json(p?{agent:p.agent.name,agent_revision:p.agent_revision,runtime:p.runtime,model:p.model,model_options:p.model_options,schema_hash:p.output_schema_hash,generation:p.generation,sources:p.source_context.sources,receipt:p.receipt}:asset.provenance)}</pre></details>`}<p id="learning-progress" class="field-help" role="status" hidden>正在处理，请等待结果…</p><p id="learning-error" class="inline-error" tabindex="-1" role="alert" hidden></p></div><div class="dialog-foot"><button id="learning-close" class="button secondary" data-learning-close>${editing&&!done?'返回':'关闭'}</button><div class="toolbar">${editing&&!done?`<button class="button secondary" data-learning-reload>${asset?'核对本体版本':'重新读取已存提案'}</button>${asset?'<button class="button primary" data-ontology-save>保存为新版本草稿</button>':`<button class="button secondary" data-learning-save>保存审阅</button><button class="button primary" data-learning-deposit>${ontology?'保存本体草稿':'沉淀选中条目'}</button>`}`:!editing?`<button class="button secondary" data-learning-check ${!u.request?'hidden':''}>核对生成状态</button><button class="button primary" data-learning-generate>${u.request?'重新生成新提案':'调用 Agent 生成建议'}</button>`:''}</div></div>`;
 if(done)$$('input,textarea,select,button[data-concept-add],button[data-concept-remove],button[data-relation-add],button[data-relation-remove],button[data-property-add],button[data-property-remove]',learningDialog).forEach(e=>e.disabled=true);
 learningDialog.dataset.dirty=String(u.dirty);$('#learning-title').tabIndex=-1;if(!restoreLearningView(view))$('#learning-title').focus({preventScroll:true});if(ontology&&typeof applyOntologyValidation==='function')applyOntologyValidation(u.modelValidation);updateLearningProvider();renderLearningRequest();renderOntologySave();renderLearningReview();
}
function learningGenerationNotice(){
 const p=learningUI.current;if(!p||!['GENERATING','INTERRUPTED','FAILED'].includes(p.status))return '';
 const agent=learningUI.agents.find(a=>a.id===p.agent?.id),refs=(p.source_context?.sources||[]).map(s=>s.ref),available=new Set(allLibraryAssets().filter(a=>a.status==='PUBLISHED').map(a=>a.ref));
 const missing=p.purpose==='ontology'?refs.filter(ref=>!available.has(ref)):[];
 const message=p.generation_message||(p.status==='FAILED'?'本次生成未成功。请核对原要求与当前配置，再明确发起新的生成。':'该请求仍在生成，可以稍后核对状态。');
 return `<section id="learning-generation-notice" class="resource-feedback" role="status" tabindex="-1"><div><strong>${p.status==='INTERRUPTED'?'生成已中断':p.status==='FAILED'?'生成未完成':'仍在生成'}</strong><p>${esc(message)}</p><p>原智能体：${esc(p.agent?.name||'未记录')} · v${esc(p.agent_revision)}。${!agent?'原智能体当前不可用，请重新选择。':agent.revision!==p.agent_revision?'当前可选版本为 v'+agent.revision+'，请检查模型与指令后再生成。':'下方已恢复原要求；模型使用许可需重新确认。'}</p>${missing.length?`<p>有 ${missing.length} 份原来源当前不可选择，请核对剩余来源或重新选择。</p>`:''}${p.status==='GENERATING'&&p.generation_expires_at?`<p class="field-help">处理期限：${time(p.generation_expires_at,true)}。期限后可再次核对。</p>`:''}<details><summary>原生成来源 · ${refs.length} 项</summary><ul>${refs.map(ref=>`<li>${esc(ref)}</li>`).join('')}</ul></details></div></section>`;
}
function restoreLearningGenerationInputs(p){
 if(p.output)return;
 const agent=learningUI.agents.find(a=>a.id===p.agent?.id&&!a.archived);$('#learning-agent').value=agent?agent.id:'';
 $('#learning-instruction').value=p.instruction||'';$('#learning-consent').checked=false;
 const refs=new Set((p.source_context?.sources||[]).map(s=>s.ref));
 $$('[data-ontology-source]',learningDialog).forEach(field=>field.checked=refs.has(field.value));
 const operational=$('#learning-operational');if(operational)operational.checked=typeof p.operational==='boolean'?p.operational:Boolean(p.source_context?.modeling_guidance);
 const selected=allLibraryAssets().filter(a=>refs.has(a.ref)&&a.status==='PUBLISHED');
 if(p.purpose==='ontology')$('#learning-context-preview').textContent=JSON.stringify({sources:selected.map(a=>({ref:a.ref,title:a.title,content:a.content,content_hash:a.content_hash}))},null,2);
 updateLearningProvider();
}
function learningSetup(){
 const u=learningUI,ontology=u.purpose==='ontology',available=allLibraryAssets().filter(a=>['KNOWLEDGE','MEMORY','EXPERIENCE','CAPABILITY'].includes(a.kind)&&a.status==='PUBLISHED');
 return `${learningReviewNotice()}${learningGenerationNotice()}<ol class="learning-steps" aria-label="复盘流程"><li>选择智能体与来源</li><li>核对总结与条目</li><li>保存草稿，再审核发布</li></ol>${learningHistory()}<label>执行总结的 Agent<select id="learning-agent"><option value="">请选择 Agent</option>${u.agents.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} · v${a.revision} · ${esc(a.runtime)}</option>`).join('')}</select></label>${!u.agents.length?'<p class="field-help">当前空间尚无可用 Agent。<button class="text-button" data-learning-configure>前往配置 Agent</button></p>':''}<details id="learning-provider-details" data-learning-disclosure="provider" hidden><summary>当前智能体与模型</summary><p id="learning-provider" class="field-help"></p></details>${ontology?`<fieldset class="learning-source-list"><legend>选择已发布资料（最多 12 个）</legend>${available.map(a=>`<label class="check-label"><input type="checkbox" data-ontology-source value="${esc(a.ref)}"><span>${esc(a.title)}<small>${esc(learningKinds[a.kind]||a.kind)} · ${a.visibility==='PRIVATE'?'仅本人':'空间共享'} · ${esc(a.ref)}</small></span></label>`).join('')||'<p class="field-help">请先在知识库添加或沉淀资料，经审核发布后再生成本体。</p>'}</fieldset><label class="check-label"><input id="learning-operational" type="checkbox" checked><span>同时抽取业务对象与约束<small>只从来源明确的业务标识与属性事实创建实例；没有明确事实时保留空实例集。</small></span></label>`:learningRunFacts()}<label>生成要求<textarea id="learning-instruction" rows="3" maxlength="2000">${ontology?'从所选资料抽取业务概念、属性与关系，保留来源引用；资料没有依据的关系不要添加。':'总结目标、实际结果、验收与问题，提出可沉淀的知识、记忆、经验与能力方法，明确适用范围和限制。'}</textarea></label><label class="check-label" id="learning-consent-wrap" hidden><input id="learning-consent" type="checkbox"><span>允许将所选来源内容、智能体指令及输出要求 发送到该 Agent 的模型服务。<small>不发送登录凭据；此操作不会启动 MCP 或业务工具。</small></span></label><details class="technical-details" data-learning-disclosure="source-context"><summary>查看将发送的来源内容</summary><pre id="learning-context-preview" class="learning-reading" data-learning-reading="context" tabindex="0" role="region" aria-label="将发送的完整来源内容">${json(u.source||{sources:[]})}</pre></details>`;
}
function learningHistoryQuery(cursor=null){const u=learningUI;return '/api/learning-proposals?purpose='+u.purpose+(u.runId?'&run_id='+encodeURIComponent(u.runId):'')+'&limit=50'+(cursor?'&cursor='+encodeURIComponent(cursor):'');}
function learningHistoryItems(proposals=learningUI.history){return proposals.map(p=>{
 const status=({DRAFT:'待审阅',DEPOSITED:'已沉淀',FAILED:'生成失败',GENERATING:'仍在生成',INTERRUPTED:'生成已中断'})[p.status]||p.status;
 return `<article class="learning-history-row"><div><p class="learning-history-name">${esc(p.agent.name)}</p><p class="field-help"><span class="pill ${p.status==='DEPOSITED'?'good':''}">${esc(status)}</span> · ${time(p.created_at,true)}</p><details data-learning-disclosure="history-${esc(p.id)}"><summary>完整名称与版本</summary><div class="learning-reading" data-learning-reading="history-${esc(p.id)}" tabindex="0" role="region" aria-label="提案智能体完整名称与版本">${esc(p.agent.name)} · v${esc(p.agent_revision)}</div></details></div><button id="learning-open-${esc(p.id)}" class="button secondary" data-learning-open="${esc(p.id)}" aria-label="打开${esc(status)}记录：${esc(p.agent.name)}">查看记录</button></article>`;
 }).join('');}
function learningHistory(){const u=learningUI;return u.history.length?`<details class="learning-history" data-learning-disclosure="history"><summary id="learning-history-summary">${u.purpose==='ontology'?'生成':'复盘'}记录</summary><p id="learning-history-status" class="field-help" role="status">已载入 ${u.history.length} 条记录${u.historyCursor?'，可继续加载':''}</p><div id="learning-history-items" data-learning-reading="history-list" tabindex="0" role="region" aria-label="已载入的提案记录">${learningHistoryItems()}</div><button id="learning-history-more" class="button secondary" data-learning-history-more ${u.historyCursor?'':'hidden'}>加载更多记录</button></details>`:'';}
async function loadMoreLearningHistory(){
 const u=learningUI,cursor=u.historyCursor;if(!cursor||u.output)return;
 return readLearning(()=>api(learningHistoryQuery(cursor)),page=>{
  const ids=new Set(u.history.map(p=>p.id)),added=[];for(const p of page.proposals)if(!ids.has(p.id)){ids.add(p.id);u.history.push(p);added.push(p);}u.historyCursor=page.next_cursor||null;
  $('#learning-history-items').insertAdjacentHTML('beforeend',learningHistoryItems(added));$('#learning-history-status').textContent='已载入 '+u.history.length+' 条记录'+(u.historyCursor?'，可继续加载':'，已全部载入');
  const more=$('#learning-history-more'),focused=document.activeElement===more;more.hidden=!u.historyCursor;if(focused){const target=u.historyCursor?more:$('#learning-history-summary');target.focus({preventScroll:true});target.scrollIntoView?.({block:'nearest'});if(window.getComputedStyle?.(learningDialog)?.overflowY==='hidden')learningDialog.scrollTop=0;}
 },()=>false);
}
function updateLearningProvider(){
 const select=$('#learning-agent');if(!select)return;const agent=learningUI.agents.find(a=>a.id===select.value),live=agent&&agent.runtime!=='mock';$('#learning-provider-details').hidden=!agent;$('#learning-consent-wrap').hidden=!live;$('#learning-provider').textContent=agent?`${agent.name} · ${agent.runtime}${agent.model?' · '+agent.model:''} · 固定 Agent v${agent.revision}；仅生成提案。`:'';
}
function learningItemHelp(kind){return kind==='MEMORY'?'记忆始终仅本人可见。':kind==='EXPERIENCE'?'经验保存为候选，需离线评测与明确发布。':kind==='CAPABILITY'?'能力方法是待审阅的操作知识；不会注册工具或扩大权限。发布后可导出标准 Skill。':'保存为私有草稿，审核发布后才参与检索。';}
function learningSelectionText(){const u=learningUI;return u.current?.status==='DEPOSITED'?`本次已沉淀 ${u.current.receipt.item_ids.length} 项，共 ${u.output.items.length} 项建议。未勾选条目未沉淀。`:`已选 ${u.selected.size} / ${u.output.items.length} 项；仅沉淀勾选的条目。`;}
function reviewEditor(){
 const u=learningUI;return `<p class="learning-run-facts">原运行结果：<strong>${esc(labels[u.output.outcome]||u.output.outcome)}</strong> · 验收 ${u.output.acceptance.passed}/${u.output.acceptance.total}（只读事实）</p><label>复盘总结<textarea rows="5" data-review-summary maxlength="12000">${esc(u.output.summary)}</textarea></label><p id="learning-selection-count" class="field-help" role="status">${learningSelectionText()}</p><div class="learning-items">${u.output.items.map((item,i)=>`<section class="learning-item learning-review-item" aria-labelledby="learning-item-${i}"><h3 id="learning-item-${i}">条目 ${i+1}</h3><div class="mini-heading"><label class="check-label"><input type="checkbox" data-review-selected="${esc(item.id)}" ${u.selected.has(item.id)?'checked':''}><span>沉淀此项</span></label><label>分类<select data-review-field="kind" data-item="${i}">${Object.entries(learningKinds).filter(([k])=>k!=='EXPERIENCE'||u.current.source_context.experience_allowed).map(([k,v])=>`<option value="${k}" ${item.kind===k?'selected':''}>${v}</option>`).join('')}</select></label></div><label>标题<input data-review-field="title" data-item="${i}" value="${esc(item.title)}" maxlength="200"></label><label>内容<textarea rows="6" data-review-field="text" data-item="${i}" maxlength="12000">${esc(item.text)}</textarea></label>${learningSourcesSelect(item.source_refs,`data-review-field="source_refs" data-item="${i}"`)}<label>适用限制（每行一条）<textarea rows="2" data-review-field="limitations" data-item="${i}" maxlength="16000">${esc(item.limitations.join('\n'))}</textarea></label><p class="field-help" data-review-kind-help="${i}">${learningItemHelp(item.kind)}</p></section>`).join('')}</div>`;
}
function ontologyGraph(value,ref){
 const {concepts,relations}=value,columns=Math.min(3,Math.max(1,concepts.length));
 const width=columns*352-96,height=Math.max(1,Math.ceil(concepts.length/3))*132;
 const pos=new Map(concepts.map((n,i)=>[n.id,{x:128+(i%3)*352,y:66+Math.floor(i/3)*132}]));
 const id=ref?assetControlId(ref,'graph'):'ontology-editor-graph',marker=id+'-arrow';
 const nodes=concepts.map(n=>{
  const p=pos.get(n.id),label=Array.from(n.label||n.id);
  return `<g><title>${esc(n.label||n.id)}</title><rect x="${p.x-106}" y="${p.y-25}" width="212" height="50" rx="10"/><text x="${p.x}" y="${p.y+5}" text-anchor="middle">${esc(label.length>12?label.slice(0,11).join('')+'…':label.join(''))}</text></g>`;
 });
 const edges=relations.map(r=>{
  const a=pos.get(r.source),b=pos.get(r.target);
  if(!a||!b||a===b)return '';
  const dx=b.x-a.x,dy=b.y-a.y;
  // Stop at the rectangle boundary so the target cannot cover the arrowhead.
  const t=Math.min(108/Math.abs(dx),27/Math.abs(dy));
  const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
  const both=r.predicate==='RELATED_TO'?`marker-start="url(#${marker})"`:'';
  return `<g><line x1="${a.x+t*dx}" y1="${a.y+t*dy}" x2="${b.x-t*dx}" y2="${b.y-t*dy}" ${both} marker-end="url(#${marker})"/><text class="ontology-edge-label" x="${x}" y="${y+(dy?5:-9)}" text-anchor="middle">${esc(ontologyPredicates[r.predicate]||r.predicate)}</text></g>`;
 });
 return `<div class="ontology-graph" id="${id}" ${ref?`data-reading-key="${esc(libraryOperationKey(ref))}"`:''} tabindex="0" role="region" aria-label="概念关系图，可滚动。下方${ref?'文字':'表单'}提供完整概念与关系。">
  <svg class="ontology-columns-${columns}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${concepts.length} 个概念，${relations.length} 条关系">
   <defs><marker id="${marker}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker></defs>
   ${edges.join('')}${nodes.join('')}
  </svg>
 </div>`;
}
function ontologyEditor(){
 const u=learningUI,o=u.output,options=id=>o.concepts.map(n=>`<option value="${esc(n.id)}" ${n.id===id?'selected':''}>${esc(n.label||n.id)}</option>`).join('');
 return `<div class="form-grid"><label>本体名称<input data-ontology-field="name" value="${esc(o.name)}" maxlength="200"></label><label>领域说明<input data-ontology-field="description" value="${esc(o.description)}" maxlength="2000"></label></div><div id="learning-graph">${ontologyGraph(o)}</div><section class="learning-ontology-concepts"><div class="mini-heading"><h3>概念与属性 · ${o.concepts.length}</h3><button class="button secondary" data-concept-add>添加概念</button></div>${o.concepts.map((n,i)=>`<details class="learning-item" data-learning-disclosure="concept-${esc(n.id)}" ${i===0?'open':''}><summary>${esc(n.label||n.id)} · ${n.properties.length} 个属性</summary><div class="mini-heading"><span class="mono field-help">${esc(n.id)}</span><button class="text-button danger-text" data-concept-remove="${i}">删除概念及关联关系</button></div><label>概念名称<input data-concept-field="label" data-index="${i}" value="${esc(n.label)}" maxlength="2000"></label><label>定义<textarea rows="2" data-concept-field="definition" data-index="${i}" maxlength="2000">${esc(n.definition)}</textarea></label><label>别名（每行一条）<textarea rows="2" data-concept-field="aliases" data-index="${i}">${esc(n.aliases.join('\n'))}</textarea></label>${learningSourcesSelect(n.source_refs,`data-concept-field="source_refs" data-index="${i}"`)}<div class="mini-heading"><strong>属性</strong><button class="button secondary" data-property-add="${i}">添加属性</button></div>${n.properties.map((p,j)=>`<div class="ontology-property"><label>属性名称<input data-property-field="label" data-index="${i}" data-property="${j}" value="${esc(p.label)}"></label><label>类型<select data-property-field="type" data-index="${i}" data-property="${j}">${['string','number','boolean','date'].map(t=>`<option ${p.type===t?'selected':''}>${t}</option>`).join('')}</select></label><label>说明<input data-property-field="description" data-index="${i}" data-property="${j}" value="${esc(p.description)}"></label><button class="text-button danger-text" data-property-remove="${i}:${j}">删除属性</button></div>`).join('')}</details>`).join('')}</section><section class="learning-item"><div class="mini-heading"><h3>概念关系 · ${o.relations.length}</h3><button class="button secondary" data-relation-add>添加关系</button></div>${o.relations.map((r,i)=>`<div class="ontology-relation"><label>起点<select data-relation-field="source" data-index="${i}">${options(r.source)}</select></label><label>关系<select data-relation-field="predicate" data-index="${i}">${Object.entries(ontologyPredicates).map(([k,v])=>`<option value="${k}" ${k===r.predicate?'selected':''}>${v}</option>`).join('')}</select></label><label>终点<select data-relation-field="target" data-index="${i}">${options(r.target)}</select></label>${learningSourcesSelect(r.source_refs,`data-relation-field="source_refs" data-index="${i}"`)}<button class="text-button danger-text" data-relation-remove="${i}">删除关系</button></div>`).join('')||'<p class="field-help">没有已确认的关系。可选择两个概念添加，不会根据共现自动推断关系。</p>'}</section>${typeof ontologyModelEditor==='function'?ontologyModelEditor():''}`;
}
function markLearningDirty(){learningUI.dirty=true;if(learningReviewCurrent()){const warning=learningReviewEditor.storageError;persistLearningReview();if(warning!==learningReviewEditor.storageError)renderLearningReview();}if(ontologySaveCurrent()){const warning=ontologySaveEditor.storageError;persistOntologySave();if(warning!==ontologySaveEditor.storageError)renderOntologySave();}learningDialog.dataset.dirty='true';if(learningUI.purpose==='ontology'&&typeof invalidateOntologyValidation==='function')invalidateOntologyValidation();}
function freezeLearning(on,reading=false){
 learningUI.busy=on;learningUI.reading=on&&reading;learningDialog.setAttribute('aria-busy',String(on));
 const progress=$('#learning-progress');if(progress){progress.hidden=!on;progress.textContent=reading?'正在读取已保存内容，可关闭窗口取消等待…':'正在处理，请等待结果…';}
 if(on&&$('#learning-error'))$('#learning-error').hidden=true;
 const active=document.activeElement;
 $$('button,input,textarea,select',learningDialog).forEach(e=>{
  if(on){
   if(e.dataset.learningDisabled===undefined)e.dataset.learningDisabled=String(e.disabled);
   if(reading&&e===active&&e.tagName==='BUTTON'&&!e.disabled&&!e.hasAttribute('data-learning-close')){e.dataset.learningPending='true';e.setAttribute('aria-disabled','true');e.setAttribute('aria-busy','true');}
   else if(!(reading&&e.hasAttribute('data-learning-close')))e.disabled=true;
  }else if(e.dataset.learningDisabled!==undefined){
   e.disabled=e.dataset.learningDisabled==='true';delete e.dataset.learningDisabled;
   if(e.dataset.learningPending){delete e.dataset.learningPending;e.removeAttribute('aria-disabled');e.removeAttribute('aria-busy');}
  }
 });
}
async function closeLearning(){
 const u=learningUI;if(closeOntologySave()||closeLearningReview())return;captureLearningRequestInput();if(learningRequestPending())u.dirty=false;if(u.busy&&!u.reading){toast('请求仍在处理中，请等待结果。');return;}
 // Closing a read cancels its UI ownership, including while discard is reviewed.
 if(u.reading){++u.session;freezeLearning(false);}const session=u.session;
 if(u.dirty&&!(typeof confirmDialogDiscard==='function'?await confirmDialogDiscard(learningDialog,'放弃未保存的审阅？','审阅修改尚未保存。继续编辑可保留当前内容，放弃后关闭此窗口。'):confirm('有尚未保存的审阅内容，确定关闭？')))return;
 if(session!==u.session)return;++u.session;learningDialog.close();u.dirty=false;
}
async function readLearning(read,apply,replaces=()=>true){
 const u=learningUI;if(u.busy||learningRequestPending()||learningReviewPending())return;if(u.workspace!==state.workspaceId){learningError('工作空间已变化，请重新打开。');return;}
 const session=u.session,workspace=u.workspace,focus=document.activeElement,current=()=>u.session===session&&u.workspace===workspace&&state.workspaceId===workspace&&learningDialog.open;
 freezeLearning(true,true);
 try{
  const result=await read(current);if(!current())return;
  if(replaces(result)&&u.dirty){
   const message='已读取'+(result.ref?'本体 v'+result.version:'已保存的提案')+'。采用后会替换当前审阅内容；继续编辑可保留当前修改。',accepted=typeof confirmDialogDiscard==='function'?await confirmDialogDiscard(learningDialog,'替换当前未保存的审阅？',message):confirm(message);
   if(!current())return;if(!accepted){freezeLearning(false);if(focus?.isConnected&&!focus.disabled)focus.focus({preventScroll:true});return;}
  }
  freezeLearning(false);apply(result);
 }catch(error){if(current())learningError(error.message,{focus:document.activeElement===focus||document.activeElement===document.body||document.activeElement===learningDialog});}
 finally{if(current()&&u.reading){freezeLearning(false);const active=document.activeElement;if((active===document.body||active===learningDialog||!learningDialog.contains(active))&&focus?.isConnected&&!focus.disabled)focus.focus({preventScroll:true});}}
}
function applyLearningProposal(p){
 const u=learningUI;u.current=p;u.asset=null;u.dirty=false;u.uncertain=false;u.modelValidation=null;u.request=p.request_id||u.request;u.output=p.output?structuredClone(p.output):null;u.selected=new Set(p.status==='DEPOSITED'?p.receipt?.item_ids||[]:p.output?.items?.map(i=>i.id)||[]);
 attachLearningReview();renderLearning();restoreLearningGenerationInputs(p);
 if(!p.output&&learningRequestCurrent()&&learningRequestEditor.record?.phase==='draft')$('#learning-instruction').value=learningRequestEditor.record.local;
 if(p.error)learningError(p.error);else if(['GENERATING','INTERRUPTED'].includes(p.status))$('#learning-generation-notice')?.focus({preventScroll:true});
}
async function loadLearningProposal(id){return readLearning(()=>api('/api/learning-proposals/'+encodeURIComponent(id)),p=>{if(learningReviewCurrent()&&learningReviewEditor.scope.proposal===id&&!clearLearningReview())throw Error('恢复副本暂时无法清除，未替换本页内容。');applyLearningProposal(p);});}
async function reloadLearningOntology(){
 const u=learningUI,asset=u.asset;
 return readLearning(async()=>{const result=await api('/api/library'),latest=result.assets.filter(a=>a.id===asset.id).sort((a,b)=>b.version-a.version)[0];if(!latest||latest.version<asset.version)throw Error('本体不在当前可访问范围。');return latest;},latest=>{u.asset=latest;if(latest.version>asset.version){u.output=structuredClone(latest.content);u.dirty=false;u.modelValidation=null;if(ontologySaveCurrent()){clearOntologySave(ontologySaveEditor);ontologySaveEditor.record.base_ref=latest.ref;ontologySaveEditor.record.local=structuredClone(u.output);}}u.uncertain=false;renderLearning();toast('已核对本体版本 v'+latest.version+'，未重复保存。');},latest=>latest.version>asset.version);
}
async function performLearning(action){
 const u=learningUI;if(u.busy)return;if(u.workspace!==state.workspaceId){learningError('工作空间已变化，请重新打开。');return;}
 if(action==='reload'&&learningReviewPending())return checkLearningReview();
 if(learningReviewPending()){learningError('请先核对本次审阅／沉淀请求。');return;}
 if(action==='generate')return startLearningRequest();
 if(action==='check'&&learningRequestPending())return checkLearningRequest();
 if(learningRequestPending()){learningError('请先核对原生成请求。');return;}
 if(action==='revise')return saveOntology();
 if(action==='reload'&&ontologySaveCurrent()&&ontologySaveEditor.record.attempt)return checkOntologySave();
 if(action==='reload')return u.asset?reloadLearningOntology():loadLearningProposal(u.current.id);
 if(action==='check')return readLearning(()=>{if(!u.request)throw Error('没有待核对的生成请求。');return api('/api/learning-requests/'+encodeURIComponent(u.request));},applyLearningProposal);
 if(['save','deposit'].includes(action))return performLearningReview(action);
 if(action!=='repair')return;
 try{
  if(action==='repair'){freezeLearning(true);const p=await api('/api/learning-proposals/'+encodeURIComponent(u.current.id)+'/repair',{revision:u.current.revision});u.current=p;u.output=structuredClone(p.output);u.modelValidation=null;u.dirty=false;u.uncertain=false;u.busy=false;attachLearningReview();renderLearning();toast('已创建修复草稿，请修正约束后保存；未再次调用模型。');return;}
 }catch(error){
  const uncertain=u.busy&&action!=='check';freezeLearning(false);u.busy=false;if(uncertain)u.uncertain=true;
  learningError((uncertain?'请求结果需要核对，未自动重放。':'')+error.message);
 }finally{if(u.busy)freezeLearning(false);}
}
async function revealLearningAsset(ref,kind){
 state.libraryTab=kind==='MEMORY'?'memory':kind==='EXPERIENCE'?'experience':kind==='CAPABILITY'?'capabilities':kind==='ONTOLOGY'?'ontology':'knowledge';state.libraryQuery='';state.librarySearch='';state.libraryStatus='';
 learningDialog.close();learningUI.dirty=false;await loadLibrary();state.fingerprint='';if(typeof prepareLibraryNavigation==='function')prepareLibraryNavigation();navigate('library');render();requestAnimationFrame(()=>document.getElementById('library-asset-'+ref)?.scrollIntoView({block:'center'}));
}
function ontologyOutline(content){
 const names=new Map(content.concepts.map(n=>[n.id,n.label]));
 const relations=content.relations.map((r,i)=>{
  const arrow=r.predicate==='RELATED_TO'?' ↔ ':' → ';
  return `${i+1}. ${names.get(r.source)}${arrow}${ontologyPredicates[r.predicate]||r.predicate}${arrow}${names.get(r.target)}\n来源　${r.source_refs.join('、')}`;
 });
 const concepts=content.concepts.map((n,i)=>[
  `${i+1}. ${n.label}（${n.id}）`,n.definition,
  n.aliases.length?'别名　'+n.aliases.join('、'):'',
  ...n.properties.map(p=>`• ${p.label}（${p.type}）　${p.description}`),
  '来源　'+n.source_refs.join('、')
 ].filter(Boolean).join('\n'));
 return ['概念关系',...(relations.length?relations:['暂无已确认的关系。']),'概念与属性',...concepts].join('\n\n');
}
function ontologyAssetRow(a){
 const {content,ref}=a,{model,concepts,relations}=content,usable=a.status==='PUBLISHED'&&a.usable===true;
 const id=part=>assetControlId(ref,part),key=esc(libraryOperationKey(ref)),version=assetVersionLabel(a);
 const pending=libraryPendingOperations.has(libraryOperationKey(a.id))?' disabled aria-busy="true"':'';
 const canActivate=a.status==='PUBLISHED'&&a.effective&&a.sources_current&&a.active_ref!==ref&&a.owner===state.library.identity.principal;
 const status=usable?'当前生效':a.status==='PUBLISHED'&&!a.effective?'未在有效期':assetStatuses[a.status]||a.status;
 const reading=(part,label,text)=>`<div id="${id(part)}" class="asset-reading-body" data-reading-key="${key}" tabindex="0" role="region" aria-label="${esc(a.title)} · ${version} · ${label}">${esc(text)}</div>`;
 const action=(op,label,style='button primary')=>`<button id="${id(op)}" class="${style}" data-asset-op="${op}" data-ref="${esc(ref)}" data-ontology-id="${esc(a.id)}"${op==='activate'?` data-ontology-activate="${esc(ref)}"`:''}${pending}>${label}</button>`;
 const draft=a.status==='DRAFT',publish=a.status==='REVIEW'&&a.sources_current&&a.effective;
 return `<article id="library-asset-${esc(ref)}" tabindex="-1" aria-labelledby="${id('title')}" class="library-asset asset-version-card ontology-card ${state.libraryFeedback?.ref===ref?'resource-highlight':''}">
  <div class="mini-heading"><div>
   <h3 id="${id('title')}">${esc(a.title)}</h3>
   <div class="asset-subtitle"><span>${esc(version)}</span><span>${a.visibility==='PRIVATE'?'仅本人':'空间共享'}</span><span>${concepts.length} 个概念</span><span>${relations.length} 条关系</span>${model?`<span>${model.object_types.length} 个对象类型</span><span>${model.objects.length} 个实例</span>`:''}</div>
  </div><span class="pill ${usable?'good':a.status==='REVIEW'?'warn':''}">${esc(status)}</span></div>
  <p class="asset-preview">${esc(content.description.replace(/\s+/g,' ').trim())}</p>
  ${a.unavailable_reason&&a.status==='PUBLISHED'?`<p class="${canActivate?'field-help':'inline-error'}">${esc(a.unavailable_reason)}</p>`:''}
  ${a.status==='REVIEW'&&!publish?`<p class="inline-error">${a.effective?'来源已失效，请使用当前可用的资料重新生成。':'本体不在有效期内，暂时无法发布。'}</p>`:''}
  <details class="asset-full-content" data-key="ontology-content-${key}">
   <summary id="${id('content')}">完整标题与领域说明</summary>
   <p class="asset-full-title">${esc(a.title)}</p>${reading('body','领域说明',content.description)}
  </details>
  <details class="asset-full-content" data-key="ontology-graph-${key}">
   <summary id="${id('outline')}">概念关系图与来源</summary>
   ${ontologyGraph(content,ref)}
   ${reading('concepts','概念、关系与引用来源',ontologyOutline(content))}
   <details class="technical-details" data-key="ontology-origin-${key}"><summary id="${id('origin')}">原始来源记录</summary>${reading('provenance','原始来源记录',JSON.stringify(a.provenance,null,2))}</details>
  </details>
  <div class="asset-card-footer"><div class="agent-card-actions">
   ${draft?action('review','提交审核'):publish?action('publish','发布本体'):''}
   ${canActivate?action('activate','启用此版本','button secondary'):''}
   ${model&&usable?`<button class="button secondary" id="${id('explore')}" data-ontology-explore="${esc(ref)}">浏览业务对象</button>`:''}
   <button class="button secondary" id="${id('evidence')}" data-ontology-evidence="${esc(ref)}">${ontologyEvidence.entryLabel(ref)}</button>
   <button class="button secondary" id="${id('edit')}" data-edit-ontology="${esc(ref)}">查看与修订</button>
   <details class="resource-actions-more" data-key="ontology-actions-${key}">
    <summary id="${id('actions')}" class="text-button">更多操作</summary>
    <div class="resource-actions-body">
     ${model?`<button class="button secondary" id="${id('validate')}" data-ontology-validate="${esc(ref)}">校验约束</button>`:''}
     <button class="button secondary" id="${id('history')}" data-asset-history="${esc(ref)}">版本与审计</button>
     <a class="button secondary" id="${id('export')}" href="/api/ontologies/${encodeURIComponent(ref)}/export?${downloadScope()}" download>导出 JSON-LD</a>
     ${['REVIEW','PUBLISHED'].includes(a.status)?action('withdraw','撤回','text-button danger-text'):''}
    </div>
   </details>
  </div></div>
 </article>`;
}
function ontologyLibraryPage(d){
 const assets=(d.ontologies||[]).filter(a=>!state.libraryStatus||a.status===state.libraryStatus);
 const empty=state.libraryQuery||state.libraryStatus
  ?resourceEmpty('没有匹配的领域本体','调整关键词或清除筛选，查看当前空间已有的本体。',libraryClearFilterButton('ontology'))
  :resourceEmpty('还没有领域本体','点击上方「生成本体」，选择已发布的资料，提取概念、属性和关系。');
 return `<section class="panel"><div class="panel-heading"><h2>领域本体 <span class="section-count">${assets.length}</span></h2><small>当前生效的版本可扩展知识检索</small></div>${assets.map(ontologyAssetRow).join('')||empty}</section>`;
}
learningDialog.addEventListener('cancel',e=>{e.preventDefault();closeLearning();});
learningDialog.addEventListener('close',()=>{if(learningDialog.open)return;const saved=learningUI.returnTo,active=document.activeElement,owned=!active||active===document.body||active===saved?.node||learningDialog.contains(active);learningUI.returnTo=null;learningUI.opening=null;state.fingerprint='';render();if(owned)restoreLearningReturn(saved);});
window.addEventListener('beforeunload',e=>{if(learningUI.dirty&&learningDialog.open){e.preventDefault();e.returnValue='';}});
document.addEventListener('click',async e=>{
 const b=e.target.closest('[data-retrospective],[data-new-ontology],[data-edit-ontology],[data-learning-close],[data-learning-opening-retry],[data-learning-configure],[data-learning-open],[data-learning-history-more],[data-learning-generate],[data-learning-check],[data-learning-repair],[data-learning-save],[data-learning-deposit],[data-learning-reload],[data-learning-asset],[data-ontology-save],[data-concept-add],[data-concept-remove],[data-property-add],[data-property-remove],[data-relation-add],[data-relation-remove]');if(!b)return;e.preventDefault();e.stopPropagation();
 if(b.disabled||b.getAttribute('aria-disabled')==='true')return;
 try{
  if(b.hasAttribute('data-retrospective')){await openLearning(b.dataset.retrospective);return;}
  if(b.hasAttribute('data-new-ontology')){await openLearning(null,'ontology');return;}
  if(b.dataset.editOntology){await openLearning(null,'ontology',b.dataset.editOntology);return;}
  if(b.hasAttribute('data-learning-close')){await closeLearning();return;}
  if(b.hasAttribute('data-learning-opening-retry')){await retryLearningOpening();return;}
  if(b.hasAttribute('data-learning-configure')){learningDialog.close();navigate('agents');return;}
  if(b.dataset.learningOpen){await loadLearningProposal(b.dataset.learningOpen);return;}
  if(b.hasAttribute('data-learning-history-more')){await loadMoreLearningHistory();return;}
  if(b.dataset.learningAsset){await revealLearningAsset(b.dataset.learningAsset,b.dataset.learningKind);return;}
  for(const [attr,action] of [['learningGenerate','generate'],['learningCheck','check'],['learningRepair','repair'],['learningSave','save'],['learningDeposit','deposit'],['learningReload','reload'],['ontologySave','revise']])if(attr in b.dataset){await performLearning(action);return;}
  if(learningUI.busy)return;const o=learningUI.output,refs=learningUI.current?.source_context.sources||learningUI.asset?.provenance.sources;
  if('conceptAdd'in b.dataset){if(o.concepts.length>=40)throw Error('最多 40 个概念。');o.concepts.push({id:'concept-'+crypto.randomUUID().slice(0,8),label:'新概念',definition:'请填写定义',aliases:[],properties:[],source_refs:[refs[0].ref]});}
  if('conceptRemove'in b.dataset){if(o.model?.object_types.some(t=>t.concept_id===o.concepts[Number(b.dataset.conceptRemove)].id))throw Error('请先移除引用该概念的对象类型。');if(o.concepts.length<=1)throw Error('本体至少保留一个概念。');const [node]=o.concepts.splice(Number(b.dataset.conceptRemove),1);o.relations=o.relations.filter(r=>r.source!==node.id&&r.target!==node.id);}
  if('propertyAdd'in b.dataset){const n=o.concepts[Number(b.dataset.propertyAdd)];if(n.properties.length>=12)throw Error('每个概念最多 12 个属性。');n.properties.push({id:'property-'+crypto.randomUUID().slice(0,8),label:'新属性',description:'请填写说明',type:'string'});}
  if('propertyRemove'in b.dataset){const [i,j]=b.dataset.propertyRemove.split(':').map(Number);o.concepts[i].properties.splice(j,1);}
  if('relationAdd'in b.dataset){if(o.concepts.length<2)throw Error('请先添加至少两个概念。');if(o.relations.length>=80)throw Error('最多 80 条关系。');o.relations.push({source:o.concepts[0].id,target:o.concepts[1].id,predicate:'RELATED_TO',source_refs:[refs[0].ref]});}
  if('relationRemove'in b.dataset)o.relations.splice(Number(b.dataset.relationRemove),1);
  markLearningDirty();renderLearning();
 }catch(error){learningError(error.message);}
},true);
function learningFieldChange(e){
 const target=e.target;if(!learningDialog.contains(target)||learningUI.busy)return;const u=learningUI,d=target.dataset;
 if(target.id==='learning-agent'){const c=$('#learning-consent');if(c)c.checked=false;updateLearningProvider();return;}
 if(target.hasAttribute('data-ontology-source')){const selected=$$('[data-ontology-source]:checked',learningDialog).map(e=>e.value);$('#learning-context-preview').textContent=JSON.stringify({sources:allLibraryAssets().filter(a=>selected.includes(a.ref)).map(a=>({ref:a.ref,title:a.title,content:a.content,content_hash:a.content_hash}))},null,2);$('#learning-consent').checked=false;return;}
 if(target.id==='learning-operational'){const c=$('#learning-consent');if(c)c.checked=false;markLearningDirty();return;}
 if(target.id==='learning-instruction'&&learningRequestCurrent()&&learningRequestEditor.record){captureLearningRequestInput();$('#learning-consent').checked=false;if(learningRequestEditor.storageError)renderLearningRequest();return;}
 if(target.id==='learning-instruction'){const c=$('#learning-consent');if(c)c.checked=false;markLearningDirty();return;}
 if('reviewSelected'in d){if(target.checked)u.selected.add(d.reviewSelected);else u.selected.delete(d.reviewSelected);$('#learning-selection-count').textContent=learningSelectionText();if(learningReviewCurrent()){const warning=learningReviewEditor.storageError;persistLearningReview();if(warning!==learningReviewEditor.storageError)renderLearningReview();}return;}
 if(!u.output)return;
 const value=target.multiple?[...target.selectedOptions].map(o=>o.value):target.value;
 if(target.hasAttribute('data-review-summary'))u.output.summary=value;
 else if(d.reviewField){u.output.items[Number(d.item)][d.reviewField]=d.reviewField==='limitations'?value.split('\n').map(v=>v.trim()).filter(Boolean):value;if(d.reviewField==='kind')$('[data-review-kind-help="'+d.item+'"]',learningDialog).textContent=learningItemHelp(value);}
 else if(d.ontologyField)u.output[d.ontologyField]=value;
 else if(d.conceptField)u.output.concepts[Number(d.index)][d.conceptField]=d.conceptField==='aliases'?value.split('\n').map(v=>v.trim()).filter(Boolean):value;
 else if(d.propertyField)u.output.concepts[Number(d.index)].properties[Number(d.property)][d.propertyField]=value;
 else if(d.relationField)u.output.relations[Number(d.index)][d.relationField]=value;
 else return;
 markLearningDirty();if(u.purpose==='ontology'&&$('#learning-graph'))$('#learning-graph').innerHTML=ontologyGraph(u.output);
}
learningDialog.addEventListener('input',learningFieldChange);learningDialog.addEventListener('change',learningFieldChange);
