'use strict';
// The inspector and canvas edit one local draft. Saved definitions remain versioned.
let flowDesign={nodes:[],selected:null,connecting:null,seedOnly:false,fit:false,zoom:1,positions:{},undo:null};
let flowPointer=null;
const flowGrip='<svg class="flow-grip" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'+[5,12,19].map(y=>`<circle cx="8" cy="${y}" r="1.8"/><circle cx="16" cy="${y}" r="1.8"/>`).join('')+'</svg>';
const flowCanvasLimits={minZoom:.001,detailZoom:.35,maxZoom:1.75,coordinate:1048576};
let flowEditorBaseline=null,flowEditorSaving=false,lastFlowEditorFocus=null;
let flowEditorDisabledControls=[];
const flowFieldNames={risk_level:'风险等级',citations_count:'引用数量',answer:'历史问答正文',content:'回答正文'};
const flowOperators={eq:'等于',ne:'不等于',gte:'大于等于',lte:'小于等于',contains:'包含',not_contains:'不包含'};
const flowRiskLabels={HIGH:'高风险',MEDIUM:'中风险',LOW:'低风险'};
function flowConditionText(n,nodes=flowDesign.nodes){const c=n.condition;if(!c)return '上游验收成功后继续';const source=nodes.find(v=>v.id===c.source)?.name||c.source,value=c.field==='risk_level'?(flowRiskLabels[c.value]||c.value):c.value;return `当「${source}」的${flowFieldNames[c.field]||c.field} ${flowOperators[c.operator]||c.operator} ${value}`;}
function flowDraft(id){return (flowDesign.agentDrafts||[]).find(a=>a.id===id);}
function flowDraftProfile(draft){return {...draft,revision:1,archived:false,runtime:(state.agents||[]).find(a=>a.id===draft.source_agent_id)?.runtime||state.config?.settings?.default_runtime||'mock',definition:{domain_pack_ref:'general-assistant@1.0.0'}};}
function flowAgent(id){return (state.agents||[]).find(a=>a.id===id)||(flowDraft(id)?flowDraftProfile(flowDraft(id)):null);}
function flowAvailableAgents(){return [...(state.agents||[]).filter(a=>!a.archived),...(flowDesign.agentDrafts||[]).map(flowDraftProfile)];}
function flowCreateAgentDraft(node){
  const previous=flowDraft(node.agent_id),source=(state.agents||[]).find(a=>a.id===(previous?.source_agent_id||node.agent_id)&&!a.archived)||(state.agents||[]).find(a=>!a.archived);
  const draft={id:'draft-agent-'+crypto.randomUUID().slice(0,12),name:node.name==='待配置节点'?'流程执行助手':node.name,description:node.goal||'',prompt:node.goal||'',source_agent_id:source?.id||'',source_agent_revision:source?.revision||0};
  (flowDesign.agentDrafts||=[]).push(draft);node.agent_id=draft.id;node.agent_revision=1;node.name=draft.name;flowDesign.seedOnly=false;flowInvalidateUndo();renderFlowDesign();flowDesignMessage('已添加专用智能体草案。填写职责和执行指令，保存工作流时一起创建；取消编辑不会创建记录。');$('[data-flow-agent-field="name"]',$('#flow-inspector'))?.focus();
}
function flowAgentDraftFields(node){
  const draft=flowDraft(node.agent_id);if(!draft)return '';
  const sources=(state.agents||[]).filter(a=>!a.archived),source=sources.find(a=>a.id===draft.source_agent_id&&a.revision===draft.source_agent_revision),stale=draft.source_agent_id&&!source;
  return `<fieldset class="flow-agent-draft"><legend>新智能体 · 保存时创建</legend><p class="field-help">使用通用任务交付能力。仅复用所选来源的模型设置，扩展能力可在创建后配置。</p><label>智能体名称<input data-flow-agent-field="name" value="${esc(draft.name)}" maxlength="80" required></label><label>职责说明<textarea data-flow-agent-field="description" maxlength="500" rows="2" required>${esc(draft.description)}</textarea></label><label>执行指令<textarea data-flow-agent-field="prompt" maxlength="8000" rows="5" required>${esc(draft.prompt)}</textarea></label><label>模型设置来源<select data-flow-agent-field="source_agent_id">${stale?'<option value="" selected disabled>原来源已更新或不可用，请重新选择</option>':''}<option value="" ${!draft.source_agent_id?'selected':''}>项目默认运行时</option>${sources.map(a=>`<option value="${esc(a.id)}" ${source?.id===a.id?'selected':''}>${esc(a.name)} · ${runtimeLabel(a.runtime)} · v${a.revision}</option>`).join('')}</select></label>${stale?'<p class="inline-error" role="alert">模型设置来源已更新或停用，请重新选择。</p>':''}</fieldset>`;
}
function serializeFlowAgentDrafts(){const used=new Set(flowDesign.nodes.map(n=>n.agent_id));return structuredClone((flowDesign.agentDrafts||[]).filter(a=>used.has(a.id)));}
function flowNewNode(agent={id:'',name:'待配置节点',revision:1},depends=[]){return {id:'node-'+crypto.randomUUID().slice(0,8),name:agent.name,agent_id:agent.id,agent_revision:agent.revision,goal:'',depends_on:depends};}
function flowBuiltinNode(type,parents=[]){
  const node={id:type+'-'+crypto.randomUUID().slice(0,12),type,depends_on:parents};
  node.name=flowBuiltinLabel(node);
  if(type==='retrieval')node.retrieval={query:'',top_k:3};
  if(type==='merge')node.join='any';
  if(type==='if')node.condition=flowDefaultCondition(flowDesign.nodes.find(n=>n.id===parents[0]));
  return node;
}
function flowDesignMessage(text){
  const box=$('#flow-designer-status');box.innerHTML=`<span>${esc(text)}</span>${flowDesign.connecting?' <button type="button" class="text-button flow-connection-cancel" data-flow-cancel-connect>取消连线</button>':''}`;
  const header=$('#flow-editor-form>.dialog-head');
  $('[data-flow-undo]',header)?.remove();
  if(flowDesign.undo)$('[data-close]',header).insertAdjacentHTML('beforebegin','<button type="button" class="text-button" data-flow-undo>撤销删除</button>');
  updateFlowEditorState();
}
function flowEditorSnapshot(){
  // Include the complete editable draft, including layout data when available.
  // Selection, connection previews, viewport zoom and undo history are UI state.
  const rendered=Object.fromEntries($$('.flow-canvas-node',$('#flow-canvas')).map(card=>[card.dataset.flowPosition,{left:card.style.left,top:card.style.top}]));
  return JSON.stringify({name:$('#flow-name').value,description:$('#flow-description').value,nodes:flowDesign.nodes,agentDrafts:flowDesign.agentDrafts||[],positions:flowDesign.positions||null,rendered});
}
function flowEditorIsDirty(){return flowEditorBaseline!==null&&flowEditorSnapshot()!==flowEditorBaseline;}
function flowEditorMarkSaved(){flowEditorBaseline=flowEditorSnapshot();updateFlowEditorState();}
function updateFlowEditorState(){
 const box=$('#flow-editor-state');if(!box)return;const revision=Number($('#flow-editor-form').dataset.revision)||0;
 box.textContent=(revision?'流程 v'+revision:'新工作流')+' · '+(flowEditorSaving?'正在保存':flowEditorIsDirty()?'有未保存的更改':'尚无新更改');
}
function flowEnsureEditorLayout(){
 const form=$('#flow-editor-form');if($('.flow-editor-body',form))return;
 const body=document.createElement('div');body.className='flow-editor-body';const head=$('.dialog-head',form),foot=$('.dialog-foot',form);
 for(const child of [...form.children])if(child!==head&&child!==foot)body.append(child);form.insertBefore(body,foot);
 const identity=document.createElement('div');head.insertBefore(identity,head.firstChild);identity.append($('#flow-editor-title'));identity.insertAdjacentHTML('beforeend','<p id="flow-editor-state" role="status"></p>');
 form.addEventListener('input',updateFlowEditorState);form.addEventListener('change',()=>queueMicrotask(updateFlowEditorState));
 if(typeof ResizeObserver==='function'){const observer=new ResizeObserver(()=>{if($('#flow-editor-dialog').open&&!flowPointer)flowSetMobilePane(flowDesign.mobilePane||'canvas');});observer.observe(head);observer.observe($('#flow-editor-dialog'));}
}
function flowEditorSetSaving(saving){
  if(saving&&flowPointer)flowFinishPointer(true);
  flowEditorSaving=saving;const form=$('#flow-editor-form');
  if(saving){form.setAttribute('aria-busy','true');flowEditorDisabledControls=$$('input,select,textarea,button',form).filter(field=>!field.hasAttribute('data-close')).map(field=>({field,disabled:field.disabled}));for(const {field} of flowEditorDisabledControls)field.disabled=true;}
  else{form.removeAttribute('aria-busy');for(const {field,disabled} of flowEditorDisabledControls)field.disabled=disabled;flowEditorDisabledControls=[];}
  if(!saving)flowDebugControls();
  updateFlowEditorState();
}
function restoreFlowEditorFocus(){
  const saved=lastFlowEditorFocus;let field=saved?.id?$('#'+saved.id):null;
  if(!field&&saved?.key){const attr=saved.key.replace(/[A-Z]/g,m=>'-'+m.toLowerCase());field=$(`[data-${attr}="${CSS.escape(saved.value)}"]`,$('#flow-inspector'));}
  field=field||$('[data-design-field="name"]',$('#flow-inspector'))||$('#flow-name');field.focus({preventScroll:true});
  if(saved?.selection&&field.setSelectionRange)try{field.setSelectionRange(...saved.selection);}catch(_){}
}
function requestFlowEditorClose(){
  const editor=$('#flow-editor-dialog');if(flowEditorSaving){toast('正在保存工作流，请稍候。');return;}
  if(!flowEditorIsDirty()&&!flowSaveEditor?.attempt&&!(typeof flowDraftHasChanges==='function'&&flowDraftHasChanges())){editor.close();return;}
  const session=flowSaveEditor,dialog=$('#confirm-dialog');if(dialog.open)return;
  $('#confirm-title').textContent='放弃工作流的未保存更改？';$('#confirm-body').innerHTML='<p>节点、智能体草案、分支或基本信息的更改尚未保存。返回可继续编辑；放弃后保留上一次保存的版本。</p>';if(session?.attempt){$('#confirm-title').textContent='关闭工作流编辑窗口？';$('#confirm-body').innerHTML='<p>保存结果可能已写入服务。选择“放弃并关闭”会移除此标签页的修改和核对进度，不会取消原保存或删除已经创建的记录。若要稍后继续，请返回编辑并选择“保留草稿并关闭”。</p>';}$('#confirm-error').hidden=true;$('#confirm-error').textContent='';
  const submit=$('#confirm-submit'),back=$('.dialog-foot [data-close]',dialog);submit.disabled=false;submit.removeAttribute('aria-busy');submit.textContent='放弃并关闭';submit.className='button danger';submit.onclick=null;
  for(const button of $$('[data-close]',dialog)){button.disabled=false;button.removeAttribute('aria-busy');}
  if(back){back.textContent='返回编辑';back.className='button secondary';back.onclick=null;}
  let discarded=false;
  dialog.addEventListener('close',()=>{submit.onclick=null;submit.disabled=false;submit.removeAttribute('aria-busy');submit.textContent='确认';submit.className='button primary';if(back){back.textContent='返回';back.className='button secondary';back.disabled=false;back.removeAttribute('aria-busy');}if(!discarded&&editor.open)restoreFlowEditorFocus();},{once:true});
  submit.onclick=()=>{if(flowSaveEditor!==session)return;if(typeof discardFlowDraftEditing==='function'&&!discardFlowDraftEditing(session)){$('#confirm-error').textContent='恢复副本已变化或无法清理，已保留窗口。请返回编辑后核对。';$('#confirm-error').hidden=false;return;}discarded=true;dialog.close();editor.close();if(state.view==='workflows'){state.fingerprint='';render();}};dialog.showModal();(back||dialog.querySelector('[data-close]'))?.focus();
}
function openVisualFlowEditor(w=null,options={}){
  if(typeof flowDraftBlocksOpen==='function'&&flowDraftBlocksOpen(options))return;
  flowEnsureEditorLayout();
  if(typeof rememberFlowDirectoryDialog==='function')rememberFlowDirectoryDialog('flow-editor-dialog');
  flowSaveUnlock(flowSaveEditor);
  flowEditorSetSaving(false);
  const active=(state.agents||[]).filter(a=>!a.archived);
  const f=$('#flow-editor-form');f.dataset.id=w?.id||'';f.dataset.revision=w?.revision||0;$('#flow-editor-title').textContent=w?.id?'编辑工作流':w?'审查工作流提案':'创建工作流';$('#flow-name').value=w?.name||'';$('#flow-description').value=w?.description||'';$('#flow-metadata').open=!w?.id;$('#flow-metadata summary').textContent=w?.name?'基本信息 · '+w.name:'1. 命名工作流';
  flowDesign={historyId:options.historyId||'canvas-'+crypto.randomUUID(),hasHistory:!!options.historyId,nodes:structuredClone(w?.nodes?.length?w.nodes:[flowNewNode(active[0])]),agentDrafts:structuredClone(w?.agent_drafts||[]),saveRequest:null,selected:null,connecting:null,seedOnly:!w,fit:false,zoom:1,positions:{},mobilePane:'canvas',invalidNode:null,undo:null};flowDesign.positions=flowLoadLayout(w?.id);flowPointer=null;flowDesign.selected=flowDesign.nodes[0].id;
  flowEditorSaving=false;lastFlowEditorFocus=null;flowSaveBegin();flowDebugReset();flowEnsureCanvasControls();flowResetLibrary();flowSetMobilePane(w?.id?'inspector':'canvas');$('#flow-editor-error').hidden=true;renderFlowDesign();flowEditorMarkSaved();flowDesignMessage('画布运行会在本机保留执行历史，包括输入和输出。单节点调试仅临时保留。');$('#flow-editor-dialog').showModal();flowSetMobilePane(w?.id?'inspector':'canvas');if(typeof initializeFlowDraft==='function')initializeFlowDraft(options);
  if(w?.id||options.historyId)flowPinsLoad(flowDebug);
  if(!w?.id)$('#flow-name').focus();else $('[data-design-field="name"]')?.focus({preventScroll:true});
}
function flowLayoutKey(identity){return identity?'agent-framework:flow-layout:'+JSON.stringify([state.meta?.tenant||'local',state.workspaceId||'workspace-default',identity]):null;}
function flowCleanPositions(value,nodes=flowDesign.nodes){
  if(!value||typeof value!=='object'||Array.isArray(value))return {};
  const clean={};for(const node of nodes){const p=value[node.id];if(p&&Number.isFinite(p.x)&&Number.isFinite(p.y))clean[node.id]={x:Math.min(flowCanvasLimits.coordinate,Math.max(24,p.x)),y:Math.min(flowCanvasLimits.coordinate,Math.max(64,p.y))};}return clean;
}
function flowLoadLayout(identity){try{const key=flowLayoutKey(identity),raw=key?window.localStorage.getItem(key):null;return raw&&raw.length<500000?flowCleanPositions(JSON.parse(raw)):{};}catch(_){return {};}}
function flowSaveLayout(workflow){try{const key=flowLayoutKey(workflow?.id);if(!key)return false;window.localStorage.setItem(key,JSON.stringify(flowCleanPositions(flowDesign.positions)));return true;}catch(_){return false;}}
function flowEnsureCanvasControls(){
  if($('#flow-canvas-controls'))return;
  for(const button of $$('.flow-add'))button.insertAdjacentHTML('afterbegin',flowGrip);
  $('.flow-tools-more>summary').insertAdjacentHTML('beforeend',icon('arrow'));
  $('.flow-designer-toolbar').insertAdjacentHTML('afterend',`<div id="flow-canvas-controls" class="flow-canvas-controls" role="toolbar" aria-label="画布导航"><div class="toolbar"><button type="button" class="button secondary" data-flow-zoom="out" aria-label="缩小画布">−</button><button type="button" class="button secondary" data-flow-zoom="reset" aria-label="恢复到 100%" id="flow-zoom-label">100%</button><button type="button" class="button secondary" data-flow-zoom="in" aria-label="放大画布">＋</button><button type="button" class="button secondary" data-flow-locate aria-label="定位选中节点">定位</button><button type="button" class="button secondary" data-flow-arrange aria-label="自动整理">整理</button></div><small class="field-help flow-node-layout-help">拖动卡片移动节点，拖动画布空白处平移。布局仅保存在此浏览器。</small></div>`);
  const viewport=$('.flow-canvas-viewport');viewport.id='flow-canvas-region';viewport.tabIndex=0;viewport.setAttribute('role','region');viewport.setAttribute('aria-label','工作流画布。可滚动，使用加减键缩放，按 0 恢复大小。');
  $('#flow-canvas-controls').insertAdjacentHTML('afterend','<div class="flow-mobile-panes" role="tablist" aria-label="工作流编辑区域"><button type="button" class="button secondary" role="tab" id="flow-pane-canvas" data-flow-pane="canvas" aria-controls="flow-canvas-region">画布</button><button type="button" class="button secondary" role="tab" id="flow-pane-inspector" data-flow-pane="inspector" aria-controls="flow-inspector">节点配置</button></div>');
  const body=$('.flow-tools-more-body');if(body)for(const selector of ['[data-flow-locate]','[data-flow-arrange]']){const button=$(selector);if(button)body.append(button);}
  $('#flow-canvas-controls').insertAdjacentHTML('beforeend','<label class="flow-node-picker" for="flow-node-picker"><span>切换节点</span><select id="flow-node-picker" aria-controls="flow-canvas flow-inspector"></select></label>');
  $('#flow-canvas-controls').insertAdjacentHTML('beforeend',`<div class="flow-step-controls" role="group" aria-label="按列表顺序切换节点">
    <button type="button" class="button secondary" data-flow-step="-1" aria-label="上一个节点" title="上一个节点" aria-controls="flow-canvas flow-inspector">${icon('arrow')}</button>
    <button type="button" class="button secondary" data-flow-step="1" aria-label="下一个节点" title="下一个节点" aria-controls="flow-canvas flow-inspector">${icon('arrow')}</button>
    <span id="flow-step-notice" class="sr-only" role="status"></span>
  </div>`);
  if(body){body.prepend($('[data-flow-branch]'));body.append($('#flow-canvas-controls>.toolbar'),$('.flow-node-layout-help'));}
  $('#flow-canvas-controls').append($('.flow-mobile-panes'));$('.flow-designer-toolbar').append($('#flow-canvas-controls'));$('.flow-tools-more').open=false;
}
// Library queries and panel visibility are view state, never part of a workflow.
const flowLibraryKinds=[
  {kind:'retrieval',name:'知识检索',icon:'book',keywords:'检索资料 RAG Top K',hint:'检索当前空间已发布的知识，输出命中内容和来源'},
  {kind:'branch',name:'条件分支',icon:'flow',keywords:'条件满足 其他情况 互斥 if else true false',hint:'判断上游结果，从 True 或 False 端口继续'},
  {kind:'merge',name:'分支汇合',icon:'layers',keywords:'合并 任一上游成功 join merge',hint:'等待上游结束，汇集成功路径的输出'}
];
function flowLibraryAgents(){return (state.agents||[]).filter(a=>!a.archived);}
function flowResetLibrary(){
  $('#flow-library-search').value='';
  flowDesign.libraryClosed=false;
  renderFlowLibrary();
}
function flowLibraryVisibility(){
  const library=$('#flow-node-library'),toggle=$('[data-flow-library-toggle]');
  const debug=!!flowDebug?.open;
  $('#flow-debug-panel').hidden=!debug;
  $('[data-flow-debug-toggle]').setAttribute('aria-expanded',String(debug));
  $('#flow-editor-dialog').dataset.debugOpen=String(debug);
  const show=!debug&&!flowDesign.libraryClosed&&!flowViewport.hidden;
  library.hidden=!show;
  toggle.setAttribute('aria-expanded',String(show));
  toggle.title=show?'收起节点库':'展开节点库';
  $('#flow-editor-dialog').dataset.libraryOpen=String(show);
  if(!show&&library.contains(document.activeElement))toggle.focus({preventScroll:true});
}
function renderFlowLibrary(){
  const list=$('#flow-library-list'),query=$('#flow-library-search').value.trim().toLowerCase();
  const matches=(...parts)=>parts.join(' ').toLowerCase().includes(query);
  const kinds=flowLibraryKinds.filter(item=>matches(item.name,item.keywords));
  const agents=flowLibraryAgents().filter(a=>matches(a.name,a.description,a.processing_domain?.name,agentRuntimeLabel(a.runtime),'v'+a.revision));
  const groups=[];
  if(kinds.length)groups.push(`<section class="flow-library-group">
    <h4>流程节点</h4>
    ${kinds.map(item=>`<button type="button" class="flow-library-item" data-flow-library-kind="${item.kind}" title="${item.hint}">
      ${icon(item.icon)}<span><strong>${item.name}</strong></span>${flowGrip}
    </button>`).join('')}
  </section>`);
  if(agents.length||!query)groups.push(`<section class="flow-library-group">
    <h4>已有智能体<span>${agents.length}</span></h4>
    ${agents.map(a=>{
      const meta='v'+a.revision+' · '+agentRuntimeLabel(a.runtime);
      return `<button type="button" class="flow-library-item" data-flow-library-agent="${esc(a.id)}" data-revision="${a.revision}" title="${esc([a.name,meta,a.description].filter(Boolean).join(' · '))}">
        ${icon('agent')}<span><strong>${esc(a.name)}</strong><small>${esc(meta)}</small></span>${flowGrip}
      </button>`;
    }).join('')||'<p class="flow-library-empty">暂无可用智能体。可在节点配置中创建专用智能体。</p>'}
  </section>`);
  list.innerHTML=groups.join('')||'<p class="flow-library-empty" role="status">没有匹配的节点或智能体，换个关键词试试。</p>';
  list.scrollTop=0;
  flowDesign.libraryCatalog=state.agents;
  if(flowEditorSaving)for(const button of $$('button',list))button.disabled=true;
}
$('#flow-library-search').addEventListener('input',renderFlowLibrary);
$('#flow-library-search').addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229)return;
  if(e.key==='Enter'){
    e.preventDefault();
    $('#flow-library-list button:enabled')?.focus();
  }else if(e.key==='Escape'&&e.target.value){
    e.preventDefault();e.stopPropagation();e.target.value='';renderFlowLibrary();
  }
});
function syncFlowNodePicker(){
  const picker=$('#flow-node-picker');if(!picker)return;
  const options=flowDesign.nodes.map((node,index)=>{
    const label=`${index+1} / ${flowDesign.nodes.length} · ${node.name||'未命名节点'}`;
    return [node.id,label+flowExecutionOption(node.id)];
  });
  const signature=JSON.stringify(options);
  if(picker.dataset.nodes!==signature){
    picker.innerHTML=options.map(([id,label])=>`<option value="${esc(id)}">${esc(label)}</option>`).join('');
    picker.dataset.nodes=signature;
  }
  picker.value=flowDesign.selected||'';picker.disabled=flowEditorSaving;
  picker.title=picker.selectedOptions[0]?.textContent||'未命名节点';
  for(const step of $$('[data-flow-step]')){
    const target=flowDesign.nodes[picker.selectedIndex+Number(step.dataset.flowStep)];
    step.setAttribute('aria-disabled',String(!target));
    step.title=step.getAttribute('aria-label')+(target?' · '+(target.name||'未命名节点'):'');
  }
}
function flowCanvasTextScale(){return (parseFloat(getComputedStyle(document.documentElement).fontSize)||16)/16;}
function flowIsMobile(){return Math.min(window.innerWidth-32,1400)<72*16*flowCanvasTextScale();}
function flowSetMobilePane(pane,reveal=false){
  pane=pane==='inspector'?'inspector':'canvas';const previous=flowDesign.mobilePane;flowDesign.mobilePane=pane;const mobile=flowIsMobile(),viewport=$('.flow-canvas-viewport'),inspector=$('#flow-inspector'),designer=$('.flow-designer');if(designer)designer.dataset.mobilePane=pane;$('#flow-editor-dialog').dataset.compact=String(mobile);
  viewport.hidden=mobile&&pane!=='canvas';inspector.hidden=mobile&&pane!=='inspector';
  flowLibraryVisibility();
  for(const button of $$('[data-flow-pane]')){button.setAttribute('aria-selected',String(button.dataset.flowPane===pane));button.tabIndex=button.dataset.flowPane===pane?0:-1;}
  const active=document.activeElement;if(mobile&&((viewport.hidden&&active?.closest('.flow-canvas-viewport'))||(inspector.hidden&&active?.closest('#flow-inspector'))))$('[data-flow-pane="'+pane+'"]')?.focus({preventScroll:true});
  if(!viewport.hidden){flowPlaceCanvas();if(mobile&&previous!==pane)flowRevealNode();}if(mobile&&reveal)(pane==='canvas'?viewport:inspector).scrollIntoView({block:'nearest',behavior:'instant'});
}
// Use the same topological traversal for validation and automatic layout.
// During editing, disconnected nodes are allowed and occupy the first column.
function flowGraphLevels(nodes){
  const children=new Map(nodes.map(n=>[n.id,[]])),pending=new Map(),levels=new Map();
  const ready=[];
  for(const n of nodes){
    pending.set(n.id,n.depends_on.length);
    if(!n.depends_on.length)ready.push(n);
    for(const id of n.depends_on)children.get(id)?.push(n);
  }
  for(const n of ready){
    levels.set(n.id,n.depends_on.reduce((level,id)=>Math.max(level,levels.get(id)+1),0));
    for(const child of children.get(n.id)){
      const count=pending.get(child.id)-1;
      pending.set(child.id,count);
      if(!count)ready.push(child);
    }
  }
  return levels;
}
function flowPositions(design=flowDesign){
  const nodes=design.nodes,depths=flowGraphLevels(nodes),counts={},positions=flowCleanPositions(design.positions,nodes);
  const saved=Object.values(positions);
  for(const node of nodes){
    if(Object.hasOwn(positions,node.id))continue;
    const level=depths.get(node.id)??0;
    const p={x:36+level*320,y:72+(counts[level]||0)*260};
    while(saved.some(q=>Math.abs(q.x-p.x)<280&&Math.abs(q.y-p.y)<224))p.y+=260;
    counts[level]=(p.y-72)/260+1;
    positions[node.id]=p;
  }
  return positions;
}
function flowCanvasZoom(){const canvas=$('#flow-canvas');return Number(canvas.dataset.zoom)||1;}
function flowCanvasScale(){return flowCanvasZoom()*flowCanvasTextScale();}
function flowFitZoom(width,height,viewport,textScale){
  // Hidden compact panes have no useful dimensions. Preserve the last view
  // until the canvas is visible again, including during draft autosave.
  if(!viewport.clientWidth||!viewport.clientHeight)return null;
  const ratio=Math.min((viewport.clientWidth-24)/width,(viewport.clientHeight-24)/height);
  return Math.max(flowCanvasLimits.minZoom,Math.min(1,ratio/textScale));
}
function flowRelations(identity){
  const upstream=new Set(),downstream=new Set(),parents=new Map(),children=new Map();
  for(const n of flowDesign.nodes){
    parents.set(n.id,n.depends_on);
    for(const id of n.depends_on){
      if(!children.has(id))children.set(id,[]);
      children.get(id).push(n.id);
    }
  }
  function walk(graph,seen){
    const todo=[identity];
    for(const id of todo)for(const next of graph.get(id)||[]){
      if(!seen.has(next)&&next!==identity){seen.add(next);todo.push(next);}
    }
  }
  walk(parents,upstream);walk(children,downstream);
  return {upstream,downstream};
}
// Canvas geometry is expressed in logical pixels. Only hit testing uses client coordinates.
const flowViewport=$('.flow-canvas-viewport'),flowCanvas=$('#flow-canvas'),flowForm=$('#flow-editor-form');

const flowPorts={true:{label:'True',ratio:.34},false:{label:'False',ratio:.74}};
function flowOutputY(box,port){
  return box.y+box.height*(flowPorts[port]?.ratio??.5);
}
function flowOutputMarkup(node,tab){
  const ports=node.type==='if'?Object.keys(flowPorts):[null];
  return ports.map(port=>{
    const active=flowDesign.connecting?.id===node.id&&flowDesign.connecting.port===port;
    const name=esc(node.name||'未命名节点')+(port?' '+flowPorts[port].label:'');
    const attrs=port?`data-flow-port="${port}"`:'';
    return `<button type="button" class="flow-port output" data-flow-output="${esc(node.id)}" ${attrs} tabindex="${tab}" aria-label="${active?'取消从':'从'} ${name} 连线" aria-pressed="${active}" title="${active?'取消连线':'拖到另一节点连接，拖到空白处添加下游，也可点击连线'}">
      ${port?`<span>${flowPorts[port].label}</span>`:''}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
    </button>`;
  }).join('');
}
function flowEdgeRoute(a,b,port,boxes){
  const x=a.x+a.width,y=flowOutputY(a,port),tx=b.x,ty=b.y+b.height/2,mid=(x+tx)/2;
  if(tx-x>=48){
    // A merge often takes both a direct and an indirect input. Keep the
    // longer connection and its disconnect handle clear of the middle card.
    const between=tx-x>248?boxes.filter(box=>box.x>x&&box.x+box.width<tx):[];
    const top=Math.min(y,ty),bottom=Math.max(y,ty);
    if(!between.some(box=>box.y<=bottom+16&&box.y+box.height>=top-16)){
      return {d:`M${x},${y} C${mid},${y} ${mid},${ty} ${tx},${ty}`,x:mid,y:(y+ty)/2};
    }
    const lanes=between.flatMap(box=>[box.y-32,box.y+box.height+32]);
    const center=(y+ty)/2;
    const lane=lanes.sort((a,b)=>Math.abs(a-center)-Math.abs(b-center)).find(v=>
      v>=60&&between.every(box=>v<box.y-20||v>box.y+box.height+20));
    return {d:`M${x},${y} C${x+40},${y} ${x+16},${lane} ${x+52},${lane} H${tx-52} C${tx-16},${lane} ${tx-40},${ty} ${tx},${ty}`,x:mid,y:lane};
  }
  // For stacked or right-to-left nodes, leave the output to the right and
  // approach the input from the left instead of drawing through both cards.
  const upper=a.y<b.y?a:b,lower=upper===a?b:a;
  const bottom=upper.y+upper.height;
  const lane=bottom+32<lower.y?(bottom+lower.y)/2:Math.max(bottom,lower.y+lower.height)+30;
  const right=x+28,left=tx-20;
  return {d:`M${x},${y} H${right-8} Q${right},${y} ${right},${y+Math.sign(lane-y)*8} V${lane} H${left} V${ty+Math.sign(lane-ty)*8} Q${left},${ty} ${left+8},${ty} H${tx}`,x:mid,y:lane};
}
function flowDrawEdges(canvas,nodes,positions,dimensions,width,height){
  const svg=$('.flow-edges',canvas);
  if(!svg)return;
  const box=id=>({width:248,height:190,...positions[id],...dimensions[id]});
  const edges=[],byId=new Map(nodes.map(n=>[n.id,n])),boxes=nodes.map(n=>box(n.id));
  for(const node of nodes)for(const id of node.depends_on){
    const parent=byId.get(id);
    if(!parent)continue;
    const port=node.input_ports?.[id];
    const {d,x,y}=flowEdgeRoute(box(id),box(node.id),port,boxes);
    const related=node.id===flowDesign.selected||id===flowDesign.selected;
    const condition=node.type!=='if'&&node.condition?.source===id?node.condition:null;
    const label=port||node.type==='if'||parent.type?'':condition?(condition.value===''?'待设条件':flowOperators[condition.operator]+' '+(flowRiskLabels[condition.value]||condition.value)):'验收后';
    const action=esc(`断开「${parent.name}」${port?flowPorts[port].label:''}到「${node.name}」的连线${condition?'并清除分支条件':''}`);
    edges.push(`<path aria-hidden="true" data-flow-from="${esc(id)}" data-flow-to="${esc(node.id)}" class="${port?'flow-route-'+port+' ':''}${condition?'conditional ':''}${related?'related':''}" d="${d}" marker-end="url(#flow-arrow)"/>
      <g class="flow-edge">
        <path class="flow-edge-hit" d="${d}" aria-hidden="true"/>
        ${label?`<text x="${x}" y="${y-9}" text-anchor="middle">${esc(label.length>10?label.slice(0,9)+'…':label)}</text>`:''}
        <g class="flow-edge-remove" transform="translate(${x} ${y})" role="button" tabindex="0" aria-label="${action}" data-flow-disconnect="${esc(id)}" data-flow-to="${esc(node.id)}">
          <title>${action}</title><circle r="14"/><path d="M-5 -5L5 5M5 -5L-5 5"/>
        </g>
      </g>`);
  }
  svg.setAttribute('width',width);svg.setAttribute('height',height);
  svg.innerHTML='<defs><marker id="flow-arrow" markerWidth="6" markerHeight="6" refX="9" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6"/></marker>'+
    '<marker id="flow-path-arrow" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" refX="24" refY="6" orient="auto"><path d="M0,0 L12,6 L0,12Z"/></marker></defs>'+edges.join('');
  flowExecutionPaths(svg);
}

function flowPlaceCanvas(){
  const canvas=$('#flow-canvas'),positions=flowPositions(),nodes=flowDesign.nodes,viewport=$('.flow-canvas-viewport');
  const dimensions={};for(const card of $$('.flow-canvas-node',canvas)){const p=positions[card.dataset.flowPosition];if(!p)continue;card.style.left=p.x+'px';card.style.top=p.y+'px';card.classList.toggle('dragging',flowPointer?.kind==='node'&&flowPointer.node===card.dataset.flowPosition&&flowPointer.moved);dimensions[card.dataset.flowPosition]={width:card.offsetWidth||248,height:card.offsetHeight||190};}
  const contentWidth=Math.max(1,...nodes.map(n=>positions[n.id].x+(dimensions[n.id]?.width||248)+36)),contentHeight=Math.max(1,...nodes.map(n=>positions[n.id].y+(dimensions[n.id]?.height||190)+48));
  const width=Math.max(630,contentWidth),height=Math.max(420,contentHeight);
  const textScale=flowCanvasTextScale(),fitZoom=flowFitZoom(contentWidth,contentHeight,viewport,textScale);
  const zoom=flowDesign.fit?(fitZoom??flowCanvasZoom()):Math.min(flowCanvasLimits.maxZoom,Math.max(flowCanvasLimits.minZoom,flowDesign.zoom||1));
  // Leave the normal editing range alone for smaller graphs. Large graphs
  // need their actual fit scale, including at increased desktop text sizes.
  const minimum=Math.min(flowCanvasLimits.detailZoom,fitZoom??1,zoom);
  canvas.style.width=width+'px';canvas.style.height=height+'px';canvas.style.zoom=String(zoom*textScale);
  canvas.dataset.zoom=String(zoom);canvas.dataset.minimumZoom=String(minimum);
  const label=$('#flow-zoom-label');if(label)label.textContent=(zoom<.01?(zoom*100).toFixed(1):Math.round(zoom*100))+'%';
  const coordinates=$('[data-flow-coordinates]',$('#flow-inspector')),selected=positions[flowDesign.selected];if(coordinates&&selected)coordinates.textContent=`横向 ${Math.round(selected.x)} · 纵向 ${Math.round(selected.y)}`;
  const fit=$('[data-flow-fit]');fit.setAttribute('aria-pressed',String(flowDesign.fit));fit.textContent=flowDesign.fit?'原始大小':'适应画布';
  for(const button of $$('[data-flow-zoom]')){const action=button.dataset.flowZoom;button.disabled=flowEditorSaving||(action==='in'&&zoom>=flowCanvasLimits.maxZoom)||(action==='out'&&zoom<=minimum);}
  flowDrawEdges(canvas,nodes,positions,dimensions,width,height);
}
function flowNodeStage(node){
  if(node.type)return flowBuiltinLabel(node);
  if(node.retrieval)return 'Agent · 检索';
  if(node.condition)return '按条件执行';
  return node.join==='any'?'Agent · 汇合':'Agent 执行';
}
function flowCardDetails(n){
  const join=n.join==='any'?'任一成功':'全部成功';
  if(n.type==='retrieval')return `<small>${esc(flowReadableTemplate(n.retrieval.query)||'待填写检索词')}</small>
    <span class="flow-node-summary">最多 ${n.retrieval.top_k} 条 · 输出正文与来源</span>`;
  if(n.type==='merge')return `<small>${n.depends_on.length?n.depends_on.length+' 条输入 · '+join:'待连接上游'}</small>
    <span class="flow-node-summary">合并成功路径的结果</span>`;
  if(n.type==='if')return `<small>${n.condition?.source?esc(flowFieldNames[n.condition.field]+' '+flowOperators[n.condition.operator]):'待连接上游'}</small>
    <span class="flow-node-summary">${n.condition?.source?esc(n.condition.value===''?'待填写比较值':flowRiskLabels[n.condition.value]||flowReadableTemplate(n.condition.value)):'拖入上游的输出连线'}</span>`;
  const a=flowAgent(n.agent_id);
  const binding=esc(a?.name||(n.agent_id?'Agent 不可用':'待配置执行智能体'))+(flowDraft(n.agent_id)?' · 保存时创建':n.agent_id?' · v'+n.agent_revision:'');
  const summary=flowDesign.seedOnly?'配置此起点，或拖入节点替换':n.retrieval?`最多 ${n.retrieval.top_k} 条知识 · ${flowReadableTemplate(n.retrieval.query)||'待填写查询'}`:
    n.condition?(n.condition.value===''?'待填写分支条件':flowReadableTemplate(flowConditionText(n))):n.depends_on.length?`${n.depends_on.length} 条输入 · ${join}后继续`:'接收流程输入';
  return `<small>${a&&n.name===a.name?esc(flowReadableTemplate(n.goal)||'待填写节点目标'):binding}</small><span class="flow-node-summary">${esc(summary)}</span>`;
}
function drawFlowCanvas(){
  flowRefreshVariableError();
  flowDebugSync();
  syncFlowNodePicker();
  if(flowDesign.libraryCatalog!==state.agents)renderFlowLibrary();
  const nodes=flowDesign.nodes,canvas=$('#flow-canvas'),active=document.activeElement,relations=flowRelations(flowDesign.selected);
  const origin=flowDesign.connecting,ancestors=origin?flowRelations(origin.id).upstream:new Set();
  const focus=active?.closest('#flow-canvas')?['flowSelect','flowInput','flowOutput','flowDrag','flowDebugRun','flowDebugView'].find(key=>active.dataset[key]):null,focusId=focus?active.dataset[focus]:null;
  canvas.setAttribute('role','group');canvas.setAttribute('aria-label',`工作流画布，${nodes.length} 个节点。方向键选择节点，Tab 进入配置或移动手柄。`);
  for(const button of $$('.flow-add')){
    button.disabled=flowEditorSaving;
    button.title='拖到画布空白处或点击添加'+button.textContent;
  }
  $('[data-flow-branch]').disabled=flowEditorSaving;
  const guide=origin?(origin.port?flowPorts[origin.port].label+' · ':'')+'点击目标输入端口或选择节点，按 Esc 取消':'拖动右侧箭头连线，拖到空白处新建下游';
  canvas.innerHTML=`<div class="flow-canvas-caption">${nodes.length} 个节点 · ${guide}</div>
    <svg class="flow-edges" aria-label="节点连线"></svg>
    ${nodes.map((n,i)=>{
      const branch=n.type==='if',selected=flowDesign.selected===n.id;
      const stage=flowNodeStage(n);
      const blocked=origin&&(n.id===origin.id||ancestors.has(n.id)?'不能连接到起点或其上游':branch&&n.depends_on.length?'条件分支只接收一个上游，请先断开原连线':'');
      const classes=['flow-canvas-node',branch&&'flow-if',flowDesign.seedOnly&&'flow-seed',selected&&'selected',origin?.id===n.id&&'connecting',relations.upstream.has(n.id)&&'upstream',relations.downstream.has(n.id)&&'downstream',flowDesign.invalidNode===n.id&&'invalid',flowDesign.connecting&&!blocked&&'connect-target'];
      const id=esc(n.id),name=esc(n.name||'未命名节点'),tab=selected?0:-1;
      return `<article class="${classes.filter(Boolean).join(' ')}" data-flow-position="${id}">
        <button type="button" class="flow-port input" data-flow-input="${id}" tabindex="${tab}" ${blocked?'disabled':''} aria-label="连接到 ${name}${blocked?'，'+blocked:''}" title="${blocked||'输入端口，接收上游结果'}">${icon('plus')}</button>
        <button type="button" class="flow-node-drag" data-flow-drag="${id}" tabindex="${tab}" aria-label="移动 ${name}。拖动或使用方向键，Shift 加速" title="拖动移动 · 方向键微调 · Shift 加速">${flowGrip}</button>
        <button type="button" class="flow-node-run" data-flow-debug-run="${id}" tabindex="${tab}" aria-label="运行节点 ${name}" title="运行此节点，按需补齐上游输入">${icon('play')}</button>
        <button type="button" class="flow-node-result" data-flow-debug-view="${id}" tabindex="${tab}" hidden><span data-flow-result-label></span><span data-flow-duration></span></button>
        <button type="button" class="flow-node-select" data-flow-select="${id}" aria-pressed="${selected}" aria-controls="flow-inspector" tabindex="${tab}">
          <span class="flow-node-stage">${String(i+1).padStart(2,'0')} / ${stage}</span>
          <strong title="${name}">${name}</strong>
          ${flowCardDetails(n)}
        </button>
        ${flowOutputMarkup(n,tab)}
      </article>`;
    }).join('')}`;
  flowDebugControls(canvas);
  for(const output of $$('[data-flow-port]',canvas)){
    output.style.top=`calc(${flowPorts[output.dataset.flowPort].ratio*100}% - 22px)`;
  }
  flowPlaceCanvas();
  if(focus){
    const attr=focus.replace(/[A-Z]/g,m=>'-'+m.toLowerCase());
    const port=active.dataset.flowPort?'[data-flow-port="'+active.dataset.flowPort+'"]':'';
    $('[data-'+attr+'="'+CSS.escape(focusId)+'"]'+port,canvas)?.focus({preventScroll:true});
  }
}
function flowRevealNode(identity=flowDesign.selected,detail=false){
  if(detail&&flowCanvasZoom()<flowCanvasLimits.detailZoom){
    flowDesign.fit=false;
    flowDesign.zoom=1;
    flowPlaceCanvas();
  }
  const p=flowPositions()[identity],viewport=$('.flow-canvas-viewport');if(!p||!viewport)return;const card=$(`[data-flow-position="${CSS.escape(identity)}"]`,$('#flow-canvas')),zoom=flowCanvasScale();viewport.scrollLeft=Math.max(0,(p.x+(card?.offsetWidth||248)/2)*zoom-viewport.clientWidth/2);viewport.scrollTop=Math.max(0,(p.y+(card?.offsetHeight||190)/2)*zoom-viewport.clientHeight/2);
}
function flowSetZoom(value,anchor=null){
  if(flowEditorSaving)return;
  flowSetMobilePane('canvas',true);
  const viewport=$('.flow-canvas-viewport'),old=flowCanvasScale();
  const point=anchor||{x:viewport.clientWidth/2,y:viewport.clientHeight/2};
  const logical={x:(viewport.scrollLeft+point.x)/old,y:(viewport.scrollTop+point.y)/old};
  flowDesign.fit=false;
  flowDesign.zoom=Math.min(flowCanvasLimits.maxZoom,Math.max(Number(flowCanvas.dataset.minimumZoom),value));
  flowPlaceCanvas();
  viewport.scrollLeft=Math.max(0,logical.x*flowCanvasScale()-point.x);
  viewport.scrollTop=Math.max(0,logical.y*flowCanvasScale()-point.y);
}
function flowBoundPosition(x,y,snap=true){
  const bound=(v,min)=>Math.min(flowCanvasLimits.coordinate,Math.max(min,snap?Math.round(v/8)*8:v));
  return {x:bound(x,24),y:bound(y,64)};
}
function flowCardOverlap(a,b){
  return a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
}
function flowMoveBlocked(identity,positions,next){
  const cards=$$('.flow-canvas-node',flowCanvas);
  const box=card=>({...positions[card.dataset.flowPosition],width:card.offsetWidth||248,height:card.offsetHeight||190});
  const own=cards.find(card=>card.dataset.flowPosition===identity);
  if(!own)return false;
  const current=box(own),candidate={...current,...next};
  // Let keyboard nudges separate older, already overlapping layouts.
  return cards.some(card=>{
    if(card===own)return false;
    const other=box(card);
    return flowCardOverlap(candidate,other)&&(flowPointer||!flowCardOverlap(current,other));
  });
}
function flowMoveNode(identity,x,y,snap=true){
  if(flowEditorSaving||!flowDesign.nodes.some(n=>n.id===identity))return false;
  const prior=flowPositions(),next=flowBoundPosition(x,y,snap);if(prior[identity].x===next.x&&prior[identity].y===next.y)return false;
  const blocked=flowMoveBlocked(identity,prior,next);
  if(flowPointer?.kind==='node'){
    flowPointer.overlap=blocked;
    flowPointer.control.closest('.flow-canvas-node').classList.toggle('flow-drop-blocked',blocked);
  }else if(blocked){
    flowDesignMessage('这里已有节点，请先沿其他方向移动。');
    return false;
  }
  const redraw=flowDesign.seedOnly&&!flowPointer;
  flowDesign.positions={...prior,[identity]:next};flowDesign.seedOnly=false;flowInvalidateUndo();
  if(redraw)drawFlowCanvas();else flowPlaceCanvas();
  return true;
}

function flowIfSourceOptions(node){
  const downstream=flowRelations(node.id).downstream;
  const options=['<option value="">选择上游节点</option>'];
  for(const parent of flowDesign.nodes){
    if(parent.id===node.id||downstream.has(parent.id))continue;
    for(const port of parent.type==='if'?Object.keys(flowPorts):[null]){
      const selected=node.condition?.source===parent.id&&(!port||node.input_ports?.[parent.id]===port);
      const label=parent.name+(port?' · '+flowPorts[port].label:'');
      options.push(`<option value="${esc(parent.id)}${port?':'+port:''}" ${selected?'selected':''}>${esc(label)}</option>`);
    }
  }
  return options.join('');
}
function flowConditionFields(n){
  const c=n.condition,branch=n.type==='if',peer=flowBranchPeer(n);
  const {min,max}=flowCitationBounds(n);
  const toggle=branch?'':`<label class="check-label"><input type="checkbox" data-design-toggle="condition" ${c?'checked':''} ${n.depends_on.length?'':'disabled'}><span>仅在满足条件时执行</span></label>`;
  if(!c&&!branch)return `<section class="flow-config-section">${toggle}<p class="field-help">${n.depends_on.length?'可根据上游风险等级、引用数量或回答正文决定是否执行。':'先选择上游节点，再设置进入此节点的条件。'}</p></section>`;
  const source=branch?flowIfSourceOptions(n):n.depends_on.map(id=>`<option value="${esc(id)}" ${c.source===id?'selected':''}>${esc(flowDesign.nodes.find(v=>v.id===id)?.name||id)}</option>`).join('');
  const help=branch?'只判断上游结果，不调用智能体。满足条件时从 True 输出，否则从 False 输出。':'只使用上游已验收的结果。字段缺失或条件不匹配时，跳过此节点。';
  return `<section class="flow-config-section">${toggle}
    ${peer?`<p class="field-help">修改比较条件时，「${esc(peer.name)}」会自动使用互补条件。</p>`:''}
    <label>依据哪个上游<select data-condition-field="source" ${branch?'required':''}>${source}</select></label>
    ${c?`<label>检查结果字段<select data-condition-field="field">${Object.entries(flowFieldNames).map(([v,label])=>`<option value="${v}" ${c.field===v?'selected':''}>${label}</option>`).join('')}</select></label>
    <div class="form-grid"><label>比较方式<select data-condition-field="operator">${Object.entries(flowOperators).filter(([v])=>c.field==='risk_level'?['eq','ne'].includes(v):['answer','content'].includes(c.field)?['eq','ne','contains','not_contains'].includes(v):['eq','ne','gte','lte'].includes(v)).map(([v,label])=>`<option value="${v}" ${c.operator===v?'selected':''}>${label}</option>`).join('')}</select></label>
    <label>比较值${c.field==='risk_level'?`<select data-condition-field="value">${Object.entries(flowRiskLabels).map(([v,label])=>`<option value="${v}" ${c.value===v?'selected':''}>${label} · ${v}</option>`).join('')}</select>`:`<input data-condition-field="value" ${c.field==='citations_count'?'type="number" min="'+min+'" max="'+max+'" inputmode="numeric"':'maxlength="1000"'} value="${esc(c.value)}" required>`}</label></div>
    ${['answer','content'].includes(c.field)?flowVariablePicker(n,'value'):''}
    <p class="flow-config-summary">${esc(c.source?flowReadableTemplate(flowConditionText(n)):'请先连接一个上游节点。')}</p>`:''}
    <p class="field-help">${help}</p>
  </section>`;
}
function flowDependencyMarkup(node,parent){
  const id=esc(parent.id),name=esc(parent.name||'未命名节点');
  if(parent.type!=='if')return `<label class="check-label"><input type="checkbox" data-flow-dependency="${id}" ${node.depends_on.includes(parent.id)?'checked':''}><span>${name}</span></label>`;
  const port=node.input_ports?.[parent.id];
  return `<label>${name}<select data-flow-dependency="${id}">
    <option value="">不连接</option>
    <option value="true" ${port==='true'?'selected':''}>True · 满足条件</option>
    <option value="false" ${port==='false'?'selected':''}>False · 不满足条件</option>
  </select></label>`;
}
function flowIfTargets(node){
  return `<div class="flow-if-targets flow-designer-context">${Object.entries(flowPorts).map(([port,{label}])=>{
    const targets=flowDesign.nodes.filter(child=>child.input_ports?.[node.id]===port);
    return `<div><strong class="flow-route-${port}">${label}</strong><span>${targets.map(target=>esc(target.name||'未命名节点')).join('、')||'拖动端口连接下游'}</span></div>`;
  }).join('')}</div>`;
}
function flowInputsMarkup(n){
  const others=flowDesign.nodes.filter(v=>v.id!==n.id);
  const dependencies=`<fieldset class="flow-dependencies"><legend>从哪些上游接收结果</legend>
    ${others.map(d=>flowDependencyMarkup(n,d)).join('')||'<small>添加另一个节点后，可在这里建立连接。</small>'}
  </fieldset>`;
  const join=`<label>上游完成时如何继续<select data-design-field="join" ${n.depends_on.length?'':'disabled'}>
    <option value="all" ${n.join!=='any'?'selected':''}>全部上游成功</option>
    <option value="any" ${n.join==='any'?'selected':''}>任一上游成功</option>
  </select></label>
  <p class="field-help">等待所有上游结束后汇合。“任一成功”适合互斥分支，只收集已执行且成功的结果。</p>`;
  return n.type==='merge'?join+dependencies:dependencies+join;
}
function flowRetrievalFields(n){
  return `<label>检索词<textarea data-retrieval-field="query" rows="2" required maxlength="2000" placeholder="输入问题或关键词">${esc(n.retrieval.query)}</textarea></label>
    ${flowVariablePicker(n,'query')}
    <label>检索条数上限（Top K）<input type="number" data-retrieval-field="top_k" min="1" max="8" value="${n.retrieval.top_k}" required inputmode="numeric"></label>`;
}
function flowAgentSettings(n){
  const active=flowAvailableAgents(),condition=flowConditionFields(n),c=n.condition;
  const retrieval=`<section class="flow-config-section"><label class="check-label"><input type="checkbox" data-design-toggle="retrieval" ${n.retrieval?'checked':''}><span>先检索知识（RAG）</span></label>
    ${n.retrieval?flowRetrievalFields(n)+'<p class="field-help">按当前智能体的知识范围检索。知识问答智能体无命中时等待补充材料。</p>':'<p class="field-help">将当前空间的知识作为节点参考，可配置查询词与检索条数上限。</p>'}
  </section>`;
  return `<label>执行 Agent<select data-design-field="agent_id" required>${!active.some(a=>a.id===n.agent_id&&a.revision===n.agent_revision)?`<option value="" selected disabled>${n.agent_id?`原固定版本 v${esc(n.agent_revision)} 已更新或不可用，请重新选择`:'选择已有智能体，或创建专用智能体'}</option>`:''}${active.map(a=>`<option value="${esc(a.id)}" ${n.agent_id===a.id&&n.agent_revision===a.revision?'selected':''}>${esc(a.name)} · ${flowDraft(a.id)?'新建 · 保存时创建':'v'+a.revision}</option>`).join('')}</select></label>
    ${n.agent_id&&!active.some(a=>a.id===n.agent_id&&a.revision===n.agent_revision)?'<p class="inline-error" role="alert">原固定版本已更新或停用。请选择当前可用智能体，核对职责与目标后再保存。</p>':''}<button type="button" class="button secondary" data-flow-create-agent>创建专用智能体</button>${flowAgentDraftFields(n)}<label>节点目标<textarea data-design-field="goal" required maxlength="2000" rows="3">${esc(n.goal)}</textarea></label>
    ${flowVariablePicker(n,'goal')}
    ${c?condition:''}${n.retrieval?retrieval:''}
    ${flowInputsMarkup(n)}${!n.retrieval?retrieval:''}${!c?condition:''}`;
}
function flowNodeSettings(n){
  if(n.type==='if')return flowConditionFields(n);
  if(n.type==='retrieval')return flowRetrievalFields(n)+
    '<p class="field-help">可在下游引用检索正文、结果列表和来源。没有命中时结果为空，数量为 0。</p>'+flowInputsMarkup(n);
  if(n.type==='merge')return flowInputsMarkup(n);
  return flowAgentSettings(n);
}
function renderFlowInspector(){
  const n=flowDesign.nodes.find(n=>n.id===flowDesign.selected);if(!n){$('#flow-inspector').innerHTML='<p class="field-help">选择画布中的节点，配置执行 Agent 和结果要求。</p>';return;}
  const branch=n.type==='if';
  const context=n.type==='retrieval'?'在当前空间中查找你可见的已发布知识，无需智能体。':
    n.type==='merge'?'按输入顺序汇集结果和引用来源。下游可以直接使用合并后的正文，无需智能体。':
    n.depends_on.length?'此节点接收上游已验收的结果。':'起始节点，接收本次运行的输入。';
  $('#flow-inspector').innerHTML=`<div class="mini-heading"><div><h3>节点配置 · ${flowDesign.nodes.indexOf(n)+1} / ${flowDesign.nodes.length}</h3></div>
      <button class="button secondary" type="button" data-flow-debug-run="${esc(n.id)}" title="仅运行当前节点和必要上游">${icon('play')}运行节点</button></div>
    <button class="text-button flow-run-from" type="button" data-flow-run-from="${esc(n.id)}" title="按当前配置运行此节点和下游，按需补齐上游">${icon('refresh')}从此节点重新执行</button>
    ${branch?flowIfTargets(n):`<p class="field-help flow-designer-context">${context}</p>`}
    <label>节点名称<input data-design-field="name" value="${esc(n.name)}" required maxlength="100" autocomplete="off"></label>
    ${flowNodeSettings(n)}
    <details class="flow-config-section flow-node-position"><summary>调整节点位置</summary><p class="field-help">点击方向按钮每次移动 8 像素；移动手柄仍支持方向键与 Shift 加速。</p><output class="field-help" data-flow-coordinates>横向 ${Math.round(flowPositions()[n.id].x)} · 纵向 ${Math.round(flowPositions()[n.id].y)}</output><div class="flow-position-controls">${[['up','上移'],['left','左移'],['down','下移'],['right','右移']].map(([direction,label])=>`<button type="button" class="button secondary" data-flow-nudge="${direction}" aria-label="${label}节点 8 像素">${label}</button>`).join('')}</div></details><button type="button" class="text-button" data-flow-delete ${flowDesign.nodes.length===1?'disabled':''}>删除此节点</button>${flowDesign.nodes.length===1?'<p class="field-help">工作流至少需要一个节点。</p>':''}`;
  flowDebugControls($('#flow-inspector'));
  for(const note of $$('[data-flow-references]',$('#flow-inspector'))){
    const key=note.dataset.flowReferences;
    const field=$(flowTemplateFields[key].selector,$('#flow-inspector'));
    // Default to appending a variable until the user has chosen a caret or selection.
    field.setSelectionRange(field.value.length,field.value.length);
    flowVariableSummary(n,key);
  }
}
function flowInspectorField(element){const key=['flowAgentField','designField','retrievalField','conditionField','flowDependency','designToggle'].find(key=>element?.dataset[key]);return key?{key,value:element.dataset[key]}:null;}
function flowCaptureInspectorFocus(){const a=document.activeElement;return a?.closest('#flow-inspector')?flowInspectorField(a.dataset.focusSource?$('#'+CSS.escape(a.dataset.focusSource)):a):null;}
function rememberFlowInspector(){
  const identity=flowDesign.inspectorNode;if(!identity)return;
  const inspector=$('#flow-inspector'),views=flowDesign.inspectorViews||=new Map();
  const fields=$$('input,textarea',inspector).map(field=>{const ref=flowInspectorField(field);return ref?{...ref,start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection,top:field.scrollTop,left:field.scrollLeft}:null;}).filter(Boolean);
  views.set(identity,{scroll:inspector.scrollTop,fields,positionOpen:Boolean($('.flow-node-position',inspector)?.open)});
  const retained=new Set([...flowDesign.nodes,...(flowDesign.undo?.nodes||[])].map(node=>node.id));for(const id of views.keys())if(!retained.has(id))views.delete(id);
}
function restoreFlowInspector(){
  const inspector=$('#flow-inspector'),saved=flowDesign.inspectorViews?.get(flowDesign.selected);
  if(!saved){inspector.scrollTop=0;return;}
  const position=$('.flow-node-position',inspector);if(position)position.open=saved.positionOpen;
  for(const item of saved.fields){
    const attr=item.key.replace(/[A-Z]/g,m=>'-'+m.toLowerCase()),field=$(`[data-${attr}="${CSS.escape(item.value)}"]`,inspector);if(!field)continue;
    if(Number.isInteger(item.start)&&field.setSelectionRange)try{field.setSelectionRange(item.start,item.end,item.direction);}catch(_){}
    field.scrollTop=item.top;field.scrollLeft=item.left;
  }
  inspector.scrollTop=saved.scroll;
}
function renderFlowDesign(){
  const focus=flowDesign.inspectorNode===flowDesign.selected?flowCaptureInspectorFocus():null;rememberFlowInspector();drawFlowCanvas();renderFlowInspector();flowDesign.inspectorNode=flowDesign.selected;
  if(focus){const attr=focus.key.replace(/[A-Z]/g,m=>'-'+m.toLowerCase());$(`[data-${attr}="${CSS.escape(focus.value)}"]`,$('#flow-inspector'))?.focus({preventScroll:true});}
  restoreFlowInspector();
}
function flowValidateGraph(nodes=flowDesign.nodes){
  const ids=new Set(nodes.map(n=>n.id));
  for(const n of nodes){if(n.depends_on.some(id=>!ids.has(id)||id===n.id))throw Error('上游必须是当前流程中的其他节点。');if(new Set(n.depends_on).size!==n.depends_on.length)throw Error('同一上游只需连接一次。');}
  const done=flowGraphLevels(nodes);
  if(done.size!==nodes.length)throw Error('这条连接会形成循环。请从前序节点连接到后续节点。');
}
function flowDesignInvalid(n,message,selector){flowDesign.selected=n.id;flowDesign.invalidNode=n.id;flowSetMobilePane('inspector',true);renderFlowDesign();flowRevealNode(n.id);const control=selector?$(selector,$('#flow-inspector')):null;if(control){control.setAttribute('aria-invalid','true');control.setAttribute('aria-describedby','flow-editor-error');}flowDesignMessage(`「${n.name||'未命名节点'}」：${message}`);return Error(`「${n.name||'未命名节点'}」：${message}`);}
function serializeFlowDesign(nodes=flowDesign.nodes,liveIds=null){
  if(!nodes.length)throw Error('至少保留一个节点。');
  flowValidateGraph(nodes);
  for(const n of nodes){
    if(!n.name.trim())throw flowDesignInvalid(n,'请填写节点名称。','[data-design-field="name"]');
    if(n.type==='if'){
      if(n.depends_on.length!==1||!n.condition?.source)throw flowDesignInvalid(n,'条件分支需要一个上游输入。','[data-condition-field="source"]');
    }else if(n.type==='merge'){
      if(!n.depends_on.length)throw flowDesignInvalid(n,'分支汇合至少需要一个上游节点。','[data-flow-dependency]');
    }else if(!n.type)validateFlowAgent(n,!liveIds||liveIds.has(n.id));
    if(n.retrieval&&(!n.retrieval.query.trim()||!Number.isInteger(n.retrieval.top_k)||n.retrieval.top_k<1||n.retrieval.top_k>8))throw flowDesignInvalid(n,'请填写检索查询，并将最多引用条数设为 1–8 的整数。','[data-retrieval-field="query"]');
    if(n.condition)validateFlowCondition(n);
    flowValidateTemplates(n);
  }
  return structuredClone(nodes);
}
function validateFlowAgent(n,checkCurrent=true){
    const a=flowAgent(n.agent_id);
    if(!n.agent_id||checkCurrent&&(!a||a.archived))throw flowDesignInvalid(n,'请选择一个可用 Agent。','[data-design-field="agent_id"]');
    if(checkCurrent&&n.agent_revision!==a.revision)throw flowDesignInvalid(n,'此节点的智能体已更新，请重新选择并核对当前版本。','[data-design-field="agent_id"]');
    const draft=flowDraft(n.agent_id);
    if(draft){
      for(const [field,label] of [['name','智能体名称'],['description','职责说明'],['prompt','执行指令']])if(!draft[field].trim())throw flowDesignInvalid(n,'请填写新智能体的'+label+'。','[data-flow-agent-field="'+field+'"]');
      const source=(state.agents||[]).find(a=>a.id===draft.source_agent_id&&!a.archived);
      if(checkCurrent&&draft.source_agent_id&&(!source||source.revision!==draft.source_agent_revision))throw flowDesignInvalid(n,'模型设置来源已更新或停用，请重新选择。','[data-flow-agent-field="source_agent_id"]');
    }
    if(!n.goal.trim())throw flowDesignInvalid(n,'请说明此节点要完成的目标。','[data-design-field="goal"]');
}
function validateFlowCondition(n){
    const c=n.condition;if(['contains','not_contains'].includes(c.operator)&&!String(c.value).trim())throw flowDesignInvalid(n,'请填写正文匹配关键词。','[data-condition-field="value"]');if(!n.depends_on.includes(c.source))throw flowDesignInvalid(n,'条件来源需要选择直接相连的上游。','[data-condition-field="source"]');if(c.field==='citations_count'){
      const {min,max}=flowCitationBounds(n);
      if(!Number.isInteger(c.value)||c.value<min||c.value>max)throw flowDesignInvalid(n,`引用数量需要是 ${min}–${max} 的整数。`,'[data-condition-field="value"]');
    }
}
function flowDefaultCondition(source){
  const parent=source.type==='if'?flowConditionAgent(source):source;
  if(parent?.type==='retrieval')return {source:source.id,field:'citations_count',operator:'gte',value:1};
  const definition=flowAgent(parent?.agent_id)?.definition;
  if((definition?.responsibilities||[]).some(r=>r.deliverable_ref==='release-draft@1.0.0')){
    return {source:source.id,field:'risk_level',operator:'eq',value:'HIGH'};
  }
  const field=definition?.domain_pack_ref==='knowledge-answer@1.0.0'?'answer':'content';
  return {source:source.id,field,operator:'contains',value:''};
}
function flowConditionAgent(source){
  const seen=new Set();
  while(source?.type==='if'&&!seen.has(source.id)){
    seen.add(source.id);
    source=flowDesign.nodes.find(n=>n.id===source.condition?.source);
  }
  return source;
}
// Older workflows used two conditionally executed Agents. Preserve their
// linked editing behavior without converting them to routing-only nodes.
function flowBranchPeer(node){
  if(node?.type==='if')return null;
  const match=/^(branch-[a-f0-9-]+)-(yes|no)$/.exec(node?.id);
  if(!match||!node.condition)return null;
  const id=match[1]+(match[2]==='yes'?'-no':'-yes');
  return flowDesign.nodes.find(n=>n.id===id&&n.condition?.source===node.condition.source)||null;
}
function flowCitationBounds(node){
  const paired=Boolean(flowBranchPeer(node));
  return {min:paired&&node.condition.operator==='gte'?1:0,max:paired&&node.condition.operator==='lte'?7:8};
}
function flowSyncBranch(node){
  const peer=flowBranchPeer(node);
  if(!peer)return;
  const c=node.condition;
  if(c.field==='citations_count'){
    const {min,max}=flowCitationBounds(node);
    if(!Number.isInteger(c.value)||c.value<min||c.value>max)return;
  }
  const operator={eq:'ne',ne:'eq',contains:'not_contains',not_contains:'contains',gte:'lte',lte:'gte'}[c.operator];
  const value=c.operator==='gte'?c.value-1:c.operator==='lte'?c.value+1:c.value;
  peer.condition={...c,operator,value};
}
function flowNodeSpec(button){
  const kind=button.dataset.flowLibraryKind;
  if(button.dataset.flowLibraryAgent)return {kind:'agent',id:button.dataset.flowLibraryAgent,revision:Number(button.dataset.revision),label:$('strong',button).textContent};
  if(kind)return {kind,label:$('strong',button).textContent};
  if(button.hasAttribute('data-flow-branch'))return {kind:'branch',label:'条件分支'};
  if(button.hasAttribute('data-flow-add-retrieval'))return {kind:'retrieval',label:'知识检索'};
  return {kind:'generic',label:'Agent 节点'};
}
// A connection always carries its originating output through clicks,
// pointer capture, previews, and creation of a node on empty canvas.
function flowOutputOf(button){
  return {id:button.dataset.flowOutput,port:button.dataset.flowPort||null};
}
function flowNodeSource(spec){
  if(flowDesign.connecting)return flowDesign.connecting;
  return ['branch','merge'].includes(spec.kind)?{id:flowDesign.selected,port:null}:null;
}
function flowNodeParents(spec,origin){
  if(!origin)return [];
  const from=origin.id;
  if(spec.kind!=='merge'||origin.port)return [from];
  const node=flowDesign.nodes.find(n=>n.id===from);
  const peer=flowBranchPeer(node);
  if(peer)return [from,peer.id];
  // Auto-pair only unambiguous sibling paths. Multiple targets on an IF
  // output require the user to choose which ones to merge.
  const ports=Object.entries(node?.input_ports||{});
  if(ports.length===1){
    const [id,port]=ports[0];
    const siblings=flowDesign.nodes.filter(n=>n.input_ports?.[id]&&n.type!=='if');
    if(siblings.length===2){
      const opposite=siblings.find(n=>n.input_ports[id]!==port);
      if(opposite)return [from,opposite.id];
    }
  }
  return [from];
}
function flowSetPort(node,{id,port}){
  if(port)(node.input_ports||={})[id]=port;
  else if(node.input_ports){
    delete node.input_ports[id];
    if(!Object.keys(node.input_ports).length)delete node.input_ports;
  }
}
function flowAddDependency(node,origin){
  node.depends_on.push(origin.id);
  flowSetPort(node,origin);
  if(node.type==='if'){
    node.condition??=flowDefaultCondition(flowDesign.nodes.find(n=>n.id===origin.id));
    node.condition.source=origin.id;
  }
}
function flowInvalidateUndo(){flowDesign.undo=null;$('[data-flow-undo]',$('#flow-editor-dialog'))?.remove();}
function flowCancelConnection(){flowDesign.connecting=null;drawFlowCanvas();flowDesignMessage('已取消连线，现有连接保持不变。');}
function flowSelectNode(id,focusName=false,reveal=true,showInspector=focusName){if(!flowDesign.nodes.some(node=>node.id===id))return;flowDesign.selected=id;renderFlowDesign();if(reveal)flowRevealNode(id,true);if(showInspector)flowSetMobilePane('inspector',true);if(focusName)$('[data-design-field="name"]',$('#flow-inspector'))?.focus();}
function flowAddNode(spec,placement=null,origin=flowNodeSource(spec)){
  if(flowEditorSaving)return;
  const source=origin&&flowDesign.nodes.find(n=>n.id===origin.id);
  if(!source&&(origin||['branch','merge'].includes(spec.kind))){flowDesignMessage('请先选择一个上游节点。');return;}
  if(source?.type==='if'&&!origin.port){flowDesignMessage('请先选择条件分支的 True 或 False 端口。');return;}
  const parents=flowNodeParents(spec,origin);
  let node,message;
  if(['branch','merge','retrieval'].includes(spec.kind)){
    node=flowBuiltinNode(spec.kind==='branch'?'if':spec.kind,parents);
    if(node.type==='if')message='已添加条件分支。设置判断条件后，从 True 和 False 端口分别拖出连线。';
    if(node.type==='retrieval')message='已添加知识检索。填写查询词后，下游可以引用检索正文、命中条数和来源。';
    if(node.type==='merge')message=parents.length>1?'已连接两条分支，等待上游结束后汇集成功的结果。':'已连接选中节点，可继续连入其他上游。';
  }else{
    let agent=flowAvailableAgents()[0];
    if(spec.kind==='agent'){
      agent=flowLibraryAgents().find(a=>a.id===spec.id&&a.revision===spec.revision);
      if(!agent){renderFlowLibrary();flowDesignMessage('智能体已更新或不可用，请重新选择。');return;}
    }
    node=flowNewNode(agent,parents);
    message=(origin?'已连接下游节点。':'已添加节点。')+'请确认执行智能体并填写节点目标。';
  }
  if(origin?.port)flowSetPort(node,origin);
  // Dropping onto a fresh editor should not leave an empty task behind.
  if(flowDesign.seedOnly&&!origin&&(placement||spec.kind!=='generic')){
    flowDesign.nodes=[];flowDesign.invalidNode=null;
  }
  if(placement){
    flowDesign.positions=flowPositions();
    flowDesign.positions[node.id]=placement;
    flowDesign.zoom=flowCanvasZoom();flowDesign.fit=false;
  }
  flowInvalidateUndo();flowDesign.seedOnly=false;flowDesign.connecting=null;
  flowDesign.nodes.push(node);
  flowSelectNode(node.id,!placement,!placement);
  if(placement)flowShowDroppedNode(node.id);
  flowDesignMessage(message);
}
function flowConnectionError(origin,to){
  if(!origin||!to)return '请选择上游的输出端口，再选择目标输入端口。';
  const {id,port}=origin;
  if(id===to.id)return '不能连接到节点自身。';
  if(to.depends_on.includes(id))return port&&to.input_ports?.[id]!==port?'已连接另一端口，请在节点配置中切换端口。':'这两个节点已经连接。';
  if(to.type==='if'&&to.depends_on.length)return '条件分支只接收一个上游，请先断开原连线。';
  if(flowRelations(id).upstream.has(to.id))return '这条连接会形成循环。';
  return '';
}
function flowConnect(origin,to,keepLayout=false){
  const error=flowConnectionError(origin,to);
  if(error){flowDesignMessage(error);return;}
  if(keepLayout)flowDesign.positions=flowPositions();
  flowAddDependency(to,origin);
  flowInvalidateUndo();flowDesign.seedOnly=false;flowDesign.selected=to.id;flowDesign.connecting=null;
  renderFlowDesign();
  flowDesignMessage(`已${origin.port?'从 '+flowPorts[origin.port].label+' 端口':''}连接到「${to.name}」。`);
}
function flowRememberDeletion(){
  flowDesign.undo={nodes:structuredClone(flowDesign.nodes),positions:structuredClone(flowDesign.positions),selected:flowDesign.selected};
}
function flowRemoveDependency(node,from){
  node.depends_on=node.depends_on.filter(id=>id!==from);
  flowSetPort(node,{id:from,port:null});
  if(node.condition?.source===from){
    if(node.type==='if')node.condition.source='';
    else{delete node.condition;return true;}
  }
  return false;
}
function flowDisconnect(button){
  const from=button.dataset.flowDisconnect,to=flowDesign.nodes.find(n=>n.id===button.dataset.flowTo);
  if(!to?.depends_on.includes(from)||flowEditorSaving)return;
  flowRememberDeletion();
  flowDesign.positions=flowPositions();
  const removedCondition=flowRemoveDependency(to,from);
  flowDesign.connecting=null;flowDesign.selected=to.id;renderFlowDesign();
  flowDesignMessage(removedCondition?'已断开连线并清除对应的分支条件。':'已断开连线，节点仍保留在画布上。');
  $('[data-flow-undo]')?.focus({preventScroll:true});
}
document.addEventListener('click',e=>{
  if(!e.target.closest('#flow-editor-dialog'))return;
  const find=attr=>e.target.closest('[data-'+attr+']');
  if(flowEditorSaving&&!find('close'))return;
  if(find('flow-library-toggle')){
    flowDebug.open=false;
    flowDesign.libraryClosed=!$('#flow-node-library').hidden;
    flowSetMobilePane('canvas',true);
    flowRevealNode();
    return;
  }
  const step=find('flow-step');
  if(step){
    const index=flowDesign.nodes.findIndex(node=>node.id===flowDesign.selected)+Number(step.dataset.flowStep);
    const node=flowDesign.nodes[index];if(!node||flowPointer)return;
    flowSelectNode(node.id);
    $('#flow-step-notice').textContent=`节点 ${index+1} / ${flowDesign.nodes.length} · ${node.name||'未命名节点'}`;
    return;
  }
  if(find('flow-fit')){
    flowSetMobilePane('canvas',true);
    flowDesign.fit=!flowDesign.fit;
    if(!flowDesign.fit)flowDesign.zoom=1;
    flowPlaceCanvas();
    if(flowDesign.fit){
      flowViewport.scrollLeft=0;flowViewport.scrollTop=0;
      flowDesignMessage(flowCanvasZoom()<flowCanvasLimits.detailZoom?
        '已显示整个工作流。点击卡片或切换节点可放大查看。':'已适应画布。使用加减按钮可继续缩放。');
    }else{
      flowRevealNode();
      flowDesignMessage('已恢复原始大小，并定位到选中节点。');
    }
  }
  const zoom=find('flow-zoom');if(zoom)flowSetZoom(zoom.dataset.flowZoom==='reset'?1:flowCanvasZoom()*(zoom.dataset.flowZoom==='in'?1.2:1/1.2));
  if(find('flow-locate')){flowSetMobilePane('canvas',true);flowRevealNode(flowDesign.selected,true);flowDesignMessage('已定位到选中节点。');}
  if(find('flow-arrange')){flowSetMobilePane('canvas',true);flowDesign.positions={};flowInvalidateUndo();drawFlowCanvas();flowRevealNode();flowDesignMessage('已按执行依赖自动整理。连线与分支规则保持不变，保存后保留此布局。');}
  const pane=find('flow-pane');if(pane)flowSetMobilePane(pane.dataset.flowPane,true);
  const nudge=find('flow-nudge');if(nudge){const p=flowPositions()[flowDesign.selected],direction=nudge.dataset.flowNudge;if(flowMoveNode(flowDesign.selected,p.x+(direction==='right'?8:direction==='left'?-8:0),p.y+(direction==='down'?8:direction==='up'?-8:0),false))flowDesignMessage('节点位置已调整，可切换到画布查看。');}
  if(find('flow-cancel-connect'))flowCancelConnection();
  if(find('flow-focus-invalid')){const control=$('[aria-invalid="true"]',$('#flow-inspector'));control?.focus({preventScroll:true});control?.scrollIntoView({block:'nearest'});}
  const select=find('flow-select'),output=find('flow-output'),input=find('flow-input');
  if(select)flowSelectNode(select.dataset.flowSelect,false,true,true);
  if(output){
    const origin=flowOutputOf(output);
    if(flowDesign.connecting?.id===origin.id&&flowDesign.connecting.port===origin.port)flowCancelConnection();
    else{
      flowDesign.connecting=origin;drawFlowCanvas();
      flowDesignMessage((origin.port?'已选择 '+flowPorts[origin.port].label+' 端口。':'')+'点击目标输入端口完成连接，或选择节点类型添加下游。按 Esc 取消。');
    }
  }
  if(input)flowConnect(flowDesign.connecting,flowDesign.nodes.find(n=>n.id===input.dataset.flowInput));
  if(find('flow-create-agent')){const node=flowDesign.nodes.find(n=>n.id===flowDesign.selected);if(node)flowCreateAgentDraft(node);}
  const add=e.target.closest('.flow-add,.flow-library-item,[data-flow-branch]');
  if(add&&!add.disabled){flowAddNode(flowNodeSpec(add));return;}
  const disconnect=find('flow-disconnect');
  if(disconnect)flowDisconnect(disconnect);
  const handle=find('flow-drag');
  if(handle)flowSelectNode(handle.dataset.flowDrag,false,false);
  if(find('flow-delete')){
    if(flowDesign.nodes.length===1)return;
    flowRememberDeletion();
    const id=flowDesign.selected,name=flowDesign.nodes.find(n=>n.id===id)?.name;
    flowDesign.nodes=flowDesign.nodes.filter(n=>n.id!==id);delete flowDesign.positions[id];
    for(const n of flowDesign.nodes)flowRemoveDependency(n,id);
    flowDesign.selected=flowDesign.nodes[0].id;flowDesign.connecting=null;flowDesign.seedOnly=false;
    renderFlowDesign();flowRevealNode();flowDesignMessage(`已删除「${name}」及其连线。依赖它的条件已清除，保存前请检查下游配置。`);$('#flow-node-picker')?.focus();
  }
  if(find('flow-undo')&&flowDesign.undo){const prior=flowDesign.undo;flowDesign.nodes=prior.nodes;flowDesign.positions=prior.positions||{};flowDesign.selected=prior.selected;flowDesign.undo=null;flowDesign.connecting=null;renderFlowDesign();flowRevealNode();flowDesignMessage('节点与原有连接已恢复。');$('#flow-node-picker')?.focus();}
  if(find('flow-rag-template')){
    if(flowDesign.seedOnly)flowDesign.nodes=[];
    flowInvalidateUndo();flowDesign.seedOnly=false;flowDesign.connecting=null;
    const search=flowBuiltinNode('retrieval'),answer=flowNewNode(flowAvailableAgents()[0],[search.id]);
    answer.name='整理结果';answer.goal='请根据以下检索结果整理要点，并注明来源。\n'+flowVariableToken(search.id,'content');
    flowDesign.nodes.push(search,answer);flowSelectNode(search.id,true);
    flowDesignMessage('已添加「知识检索 → 整理结果」。填写检索词，并核对下游智能体和目标。');
  }

});
$('#flow-editor-dialog').addEventListener('keydown',e=>{
  if(e.isComposing||state.composing||e.keyCode===229)return;
  if(flowEditorSaving&&e.key!=='Escape')return;
  if(e.key==='Escape'&&flowPointer){e.preventDefault();flowFinishPointer(true);return;}
  if(flowPointer){e.preventDefault();return;}
  const disconnect=e.target.closest('[data-flow-disconnect]');
  if(disconnect&&['Enter',' '].includes(e.key)){e.preventDefault();flowDisconnect(disconnect);return;}
  if(e.key==='Escape'&&flowDesign.connecting){e.preventDefault();flowCancelConnection();return;}
  const pane=e.target.closest('[data-flow-pane]');if(pane&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const next=e.key==='Home'?'canvas':e.key==='End'?'inspector':pane.dataset.flowPane==='canvas'?'inspector':'canvas';flowSetMobilePane(next,true);$('[data-flow-pane="'+next+'"]')?.focus({preventScroll:true});return;}
  const handle=e.target.closest('[data-flow-drag]');if(handle&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)&&!e.metaKey&&!e.ctrlKey&&!e.altKey){e.preventDefault();if(flowEditorSaving)return;const identity=handle.dataset.flowDrag,p=flowPositions()[identity],step=e.shiftKey?32:8;if(flowMoveNode(identity,p.x+(e.key==='ArrowRight'?step:e.key==='ArrowLeft'?-step:0),p.y+(e.key==='ArrowDown'?step:e.key==='ArrowUp'?-step:0),false))flowDesignMessage('节点位置已微调。按 Tab 继续配置，或使用方向键继续移动。');flowRevealNode(identity);return;}
  if(e.target.closest('.flow-canvas-viewport')&&!['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)&&['+','=','-','0'].includes(e.key)){e.preventDefault();flowSetZoom(e.key==='0'?1:flowCanvasZoom()*(['+','='].includes(e.key)?1.2:1/1.2));return;}
  const node=e.target.closest('[data-flow-select]');if(!node||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
  e.preventDefault();const index=flowDesign.nodes.findIndex(n=>n.id===node.dataset.flowSelect),offset=['ArrowLeft','ArrowUp'].includes(e.key)?-1:1,next=e.key==='Home'?0:e.key==='End'?flowDesign.nodes.length-1:(index+offset+flowDesign.nodes.length)%flowDesign.nodes.length;flowSelectNode(flowDesign.nodes[next].id);const target=$(`[data-flow-select="${CSS.escape(flowDesign.selected)}"]`);target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',inline:'nearest'});
});
$('#flow-editor-dialog').addEventListener('focusin',e=>{
  const field=e.target;
  if(field.closest('#flow-node-library'))return;
  if(field.closest('#flow-inspector'))requestAnimationFrame(()=>{
    if(document.activeElement!==field||!field.isConnected)return;
    const rect=field.getBoundingClientRect(),inspector=$('#flow-inspector').getBoundingClientRect();
    if(rect.top<inspector.top+12||rect.bottom>inspector.bottom-12)field.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  });
  const control=field.dataset.focusSource?$('#'+CSS.escape(field.dataset.focusSource)):field;
  if(field.closest('.select-popover')||!control||!['INPUT','TEXTAREA','SELECT'].includes(control.tagName))return;
  const key=['flowAgentField','designField','retrievalField','conditionField','flowDependency','designToggle'].find(k=>control.dataset[k]);lastFlowEditorFocus={id:control.id||null,key,value:key?control.dataset[key]:null,selection:control.setSelectionRange?[control.selectionStart,control.selectionEnd]:null};
});
$('#flow-editor-dialog').addEventListener('focusout',e=>{
  const field=e.target;if(!lastFlowEditorFocus||!field.setSelectionRange)return;const saved=lastFlowEditorFocus;
  if((saved.id&&saved.id===field.id)||(saved.key&&field.dataset[saved.key]===saved.value))saved.selection=[field.selectionStart,field.selectionEnd];
});
$('#flow-editor-dialog').addEventListener('cancel',e=>{
  if(flowPointer){e.preventDefault();flowFinishPointer(true);return;}
  if(flowDesign.connecting){e.preventDefault();flowCancelConnection();return;}
  if((flowEditorSaving||flowEditorIsDirty()||flowSaveEditor?.attempt||(typeof flowDraftHasChanges==='function'&&flowDraftHasChanges()))){e.preventDefault();requestFlowEditorClose();}
});
// Capture explicit user close actions before app.js's shared dialog handler.
// Programmatic close after a successful save is intentionally unaffected.
document.addEventListener('click',e=>{if(e.target.closest('#flow-editor-dialog [data-close]')&&((flowEditorSaving||flowEditorIsDirty()||flowSaveEditor?.attempt||(typeof flowDraftHasChanges==='function'&&flowDraftHasChanges())))){e.preventDefault();e.stopImmediatePropagation();requestFlowEditorClose();}},true);
window.addEventListener('beforeunload',e=>{if($('#flow-editor-dialog').open&&(flowEditorIsDirty()||flowSaveEditor?.attempt||(typeof flowDraftHasChanges==='function'&&flowDraftHasChanges()))){const retained=typeof persistFlowDraft==='function'&&persistFlowDraft();if(!retained){e.preventDefault();e.returnValue='';}}});

// Node placement, connection previews and pointer capture.
function flowShowDroppedNode(id){
  const card=$('[data-flow-position="'+CSS.escape(id)+'"]',flowCanvas);
  const rect=card.getBoundingClientRect(),view=flowViewport.getBoundingClientRect();
  if(rect.left<view.left||rect.right>view.right||rect.top<view.top||rect.bottom>view.bottom)flowRevealNode(id);
  $('.flow-node-select',card).focus({preventScroll:true});
}
function flowCardBox(card){
  return {x:card.offsetLeft,y:card.offsetTop,width:card.offsetWidth,height:card.offsetHeight};
}
function flowDropPosition(point,boxes){
  // Search nearby free rows/columns, keeping both ports accessible.
  const x=point.x-124,y=point.y-80;
  const free=p=>!boxes.some(b=>p.x<b.x+b.width+44&&p.x+248+44>b.x&&p.y<b.y+b.height+24&&p.y+192+24>b.y);
  const direct=flowBoundPosition(x,y);
  if(free(direct))return direct;
  const xs=new Set([direct.x]),ys=new Set([direct.y]);
  for(const box of boxes){
    const right=flowBoundPosition(box.x+box.width+64,box.y+box.height+48);
    const left=flowBoundPosition(box.x-248-64,box.y-192-48);
    xs.add(right.x).add(left.x);
    ys.add(right.y).add(left.y);
  }
  const closest=(values,point)=>[...values].sort((a,b)=>Math.abs(a-point)-Math.abs(b-point));
  const rows=closest(ys,y);
  let best=null,distance=Infinity;
  for(const left of closest(xs,x)){
    if((left-x)**2>=distance)break;
    for(const top of rows){
      const d=(left-x)**2+(top-y)**2;
      if(d>=distance)break;
      const p={x:left,y:top};
      if(free(p)){best=p;distance=d;break;}
    }
  }
  return best;
}
function flowDropTarget(pointer,clientX,clientY){
  // Captured events still target the originating control outside the editor.
  const hit=document.elementFromPoint(clientX,clientY);
  if(!hit||!flowViewport.contains(hit))return {error:'拖到画布上添加，松开取消'};
  const bounds=flowCanvas.getBoundingClientRect(),scale=bounds.width/flowCanvas.offsetWidth;
  const point={x:(clientX-bounds.left)/scale,y:(clientY-bounds.top)/scale};
  const card=hit.closest('[data-flow-position]');
  const node=card&&flowDesign.nodes.find(n=>n.id===card.dataset.flowPosition);
  if(card&&pointer.kind==='link'){
    const error=hit.closest('[data-flow-output]')?'请连接到左侧输入端口':flowConnectionError(pointer.origin,node);
    return {point,card,node,error,origin:pointer.origin};
  }
  if(card&&!pointer.library)return {point,card,error:'请拖到画布空白处'};
  // A library item can also be dropped directly onto a specific IF output.
  const output=hit.closest('[data-flow-output]');
  let origin=pointer.origin;
  if(output)origin=flowOutputOf(output);
  else if(node&&node.id!==origin?.id)origin={id:node.id,port:null};
  if(origin&&!origin.port&&flowDesign.nodes.some(n=>n.id===origin.id&&n.type==='if')){
    return {point,card,error:'请拖到 True 或 False 端口'};
  }
  const anchor=card?flowCardBox(card):null;
  const aim=anchor?{x:anchor.x+anchor.width+188,y:flowOutputY(anchor,origin.port)}:point;
  const placement=flowDropPosition(aim,pointer.boxes);
  if(!placement)return {point,error:'这里没有足够的空间'};
  const route=origin?.port?flowPorts[origin.port].label:'';
  const hint=node?'添加到「'+node.name+'」'+route+' 之后':route;
  return {point,card,origin,placement,hint};
}

function flowStartPreview(pointer){
  if(flowViewport.hidden){pointer.previousPane=flowDesign.mobilePane;flowSetMobilePane('canvas');}
  const replace=flowDesign.seedOnly&&!pointer.origin;
  flowCanvas.classList.toggle('flow-replace-seed',replace);
  pointer.boxes=replace?[]:$$('.flow-canvas-node',flowCanvas).map(flowCardBox);
  pointer.ghost=document.createElement('div');
  pointer.ghost.className='flow-drop-preview';
  pointer.ghost.setAttribute('aria-hidden','true');
  pointer.ghost.textContent=pointer.spec.label;
  flowCanvas.append(pointer.ghost);
  pointer.tip=document.createElement('div');
  pointer.tip.className='flow-drag-tip';
  pointer.tip.setAttribute('aria-hidden','true');
  flowForm.append(pointer.tip);
  pointer.path=document.createElementNS('http://www.w3.org/2000/svg','path');
  pointer.path.classList.add('flow-link-preview');
  $('.flow-edges',flowCanvas).append(pointer.path);
  flowForm.classList.add('flow-previewing');
}
function flowPreviewDrop(pointer,x,y){
  const {error,point,placement,card,node,origin,hint}=flowDropTarget(pointer,x,y);
  pointer.target?.classList.remove('flow-drop-ok','flow-drop-blocked');
  pointer.target=card;
  card?.classList.add(error?'flow-drop-blocked':'flow-drop-ok');
  pointer.ghost.hidden=!placement;
  if(placement){
    pointer.ghost.style.left=placement.x+'px';pointer.ghost.style.top=placement.y+'px';
  }
  const target=node?flowCardBox(card):placement?{...placement,width:248,height:160}:null;
  const paths=[];
  for(const output of $$('.flow-linking',flowCanvas))output.classList.remove('flow-linking');
  if(point)for(const id of flowNodeParents(pointer.spec,origin)){
    const parent=$('[data-flow-position="'+CSS.escape(id)+'"]',flowCanvas);
    if(!parent)continue;
    const port=origin.port;
    const output=port?$('[data-flow-port="'+port+'"]',parent):$('.output',parent);
    output?.classList.add('flow-linking');
    const a=flowCardBox(parent);
    paths.push(target?flowEdgeRoute(a,target,port,pointer.boxes).d:`M${a.x+a.width},${flowOutputY(a,port)} L${point.x},${point.y}`);
  }
  pointer.path.classList.toggle('flow-route-false',origin?.port==='false');
  pointer.path.classList.toggle('blocked',Boolean(error));
  pointer.path.setAttribute('d',paths.join(' '));
  const tip=pointer.tip;
  tip.hidden=Boolean(placement&&!hint);
  if(!tip.hidden){
    const prefix=origin?.port?flowPorts[origin.port].label+' · ':'';
    tip.textContent=error||hint||prefix+'连接到「'+node.name+'」';
    tip.classList.toggle('blocked',Boolean(error));
    const rect=flowForm.getBoundingClientRect();
    tip.style.left=Math.max(4,Math.min(x-rect.left+14,rect.width-tip.offsetWidth-4))+'px';
    tip.style.top=Math.max(4,Math.min(y-rect.top+18,rect.height-tip.offsetHeight-4))+'px';
  }
}
function flowClearPreview(pointer){
  pointer.path.remove();pointer.ghost.remove();pointer.tip.remove();
  pointer.target?.classList.remove('flow-drop-ok','flow-drop-blocked');
  for(const output of $$('.flow-linking',flowCanvas))output.classList.remove('flow-linking');
  flowCanvas.classList.remove('flow-replace-seed');
  flowForm.classList.remove('flow-previewing');
}

// Keep the original control mounted through pointerup. An ordinary click
// (including keyboard activation) still follows the editor's click handlers.
let flowDraggedControl=null;
flowForm.addEventListener('click',e=>{
  if(e.detail&&flowDraggedControl?.contains(e.target)){
    e.preventDefault();e.stopImmediatePropagation();flowDraggedControl=null;
  }
},true);
flowForm.addEventListener('pointerdown',e=>{
  if(flowEditorSaving||flowPointer||e.button!==0||!e.isPrimary)return;
  flowDraggedControl=null;
  const control=e.target.closest('.flow-add,.flow-library-item,[data-flow-output],[data-flow-drag],[data-flow-select]');
  if(control?.disabled)return;
  const point={id:e.pointerId,startX:e.clientX,startY:e.clientY,control:control||flowViewport,
    scrollLeft:flowViewport.scrollLeft,scrollTop:flowViewport.scrollTop,moved:false};
  if(control?.matches('.flow-add,.flow-library-item')){
    const spec=flowNodeSpec(control);
    flowPointer={...point,kind:'add',spec,library:control.matches('.flow-library-item'),origin:flowNodeSource(spec)};
  }else if(control?.dataset.flowOutput){
    flowPointer={...point,kind:'link',origin:flowOutputOf(control),spec:{kind:'generic',label:'添加下游 Agent'}};
  }else if(control){
    const node=control.dataset.flowDrag||control.dataset.flowSelect;
    flowPointer={...point,kind:'node',node,from:flowPositions()[node],positions:flowDesign.positions,
      seedOnly:flowDesign.seedOnly,undo:flowDesign.undo,fit:flowDesign.fit,zoom:flowDesign.zoom,scale:flowCanvasScale()};
  }else{
    if(!flowViewport.contains(e.target)||e.pointerType==='touch'||e.target.closest('.flow-canvas-node,button,[role=button],a,input,select,textarea'))return;
    flowPointer={...point,kind:'pan'};
  }
  e.preventDefault();
  point.control.focus({preventScroll:true});
  point.control.setPointerCapture(e.pointerId);
});
function flowMovePointer(e){
  const pointer=flowPointer;
  if(!pointer||pointer.id!==e.pointerId)return;
  const dx=e.clientX-pointer.startX,dy=e.clientY-pointer.startY;
  if(!pointer.moved){
    if(Math.hypot(dx,dy)<5)return;
    pointer.moved=true;flowDraggedControl=pointer.control;
    if(pointer.kind==='pan')flowViewport.classList.add('panning');
    if(pointer.kind==='link'||pointer.kind==='add')flowStartPreview(pointer);
  }
  e.preventDefault();
  if(pointer.kind==='pan'){
    flowViewport.scrollLeft=pointer.scrollLeft-dx;flowViewport.scrollTop=pointer.scrollTop-dy;
  }else if(pointer.kind==='node'){
    flowDesign.fit=false;flowDesign.zoom=pointer.scale/flowCanvasTextScale();
    flowMoveNode(pointer.node,pointer.from.x+(dx+flowViewport.scrollLeft-pointer.scrollLeft)/pointer.scale,
      pointer.from.y+(dy+flowViewport.scrollTop-pointer.scrollTop)/pointer.scale);
  }else{
    pointer.x=e.clientX;pointer.y=e.clientY;
    flowPreviewDrop(pointer,pointer.x,pointer.y);
    if(!pointer.frame)pointer.frame=requestAnimationFrame(()=>flowScrollDuringDrag(pointer));
  }
}
function flowScrollDuringDrag(pointer){
  pointer.frame=null;
  if(flowPointer!==pointer||!flowViewport.contains(document.elementFromPoint(pointer.x,pointer.y)))return;
  const rect=flowViewport.getBoundingClientRect(),bounds=flowCanvas.getBoundingClientRect();
  const step=(v,start,end)=>v<start+28?-10:v>end-28?10:0;
  const left=flowViewport.scrollLeft,top=flowViewport.scrollTop;
  // Limit scrolling to the real canvas, excluding temporary preview overflow.
  flowViewport.scrollLeft=Math.min(bounds.width-flowViewport.clientWidth,left+step(pointer.x,rect.left,rect.right));
  flowViewport.scrollTop=Math.min(bounds.height-flowViewport.clientHeight,top+step(pointer.y,rect.top,rect.bottom));
  if(left===flowViewport.scrollLeft&&top===flowViewport.scrollTop)return;
  flowPreviewDrop(pointer,pointer.x,pointer.y);
  pointer.frame=requestAnimationFrame(()=>flowScrollDuringDrag(pointer));
}
function flowFinishPointer(cancel=false,e=null){
  const pointer=flowPointer;
  if(!pointer)return;
  flowPointer=null;
  if(pointer.frame)cancelAnimationFrame(pointer.frame);
  if(pointer.control.hasPointerCapture(pointer.id))pointer.control.releasePointerCapture(pointer.id);
  if(cancel)flowDraggedControl=pointer.control;
  if(!pointer.moved)return;
  if(pointer.kind==='pan'){flowViewport.classList.remove('panning');return;}
  if(pointer.kind==='node'){
    if(cancel||pointer.overlap||!flowViewport.contains(document.elementFromPoint(e.clientX,e.clientY))){
      flowDesign.positions=pointer.positions;flowDesign.seedOnly=pointer.seedOnly;flowDesign.undo=pointer.undo;
      flowDesign.fit=pointer.fit;flowDesign.zoom=pointer.zoom;
      drawFlowCanvas();
      flowViewport.scrollLeft=pointer.scrollLeft;flowViewport.scrollTop=pointer.scrollTop;
      flowDesignMessage(!cancel&&pointer.overlap?'这里已有节点，已恢复原位置。请拖到画布空白处。':'已取消移动，节点恢复原位置。');
    }else{
      flowSelectNode(pointer.node,false,false);flowDesignMessage('节点位置已更新，保存后将在此浏览器保留布局。');
    }
    return;
  }
  const drop=cancel?null:flowDropTarget(pointer,e.clientX,e.clientY);
  flowClearPreview(pointer);
  if(!drop||drop.error){
    if(pointer.previousPane)flowSetMobilePane(pointer.previousPane);
    flowViewport.scrollLeft=pointer.scrollLeft;flowViewport.scrollTop=pointer.scrollTop;
    flowDesignMessage(drop?.point?drop.error:'已取消拖动，工作流保持不变。');
    return;
  }
  if(drop.node)flowConnect(drop.origin,drop.node,true);
  else flowAddNode(pointer.spec,drop.placement,drop.origin);
}
flowForm.addEventListener('pointermove',flowMovePointer);
flowForm.addEventListener('pointerup',e=>{
  if(flowPointer?.id!==e.pointerId)return;
  flowMovePointer(e);
  flowFinishPointer(flowEditorSaving,e);
});
for(const type of ['pointercancel','lostpointercapture'])flowForm.addEventListener(type,e=>{
  if(flowPointer?.id===e.pointerId)flowFinishPointer(true);
});
window.addEventListener('blur',()=>flowFinishPointer(true));
$('#flow-editor-dialog').addEventListener('close',()=>flowFinishPointer(true));
flowViewport.addEventListener('wheel',e=>{if(!(e.ctrlKey||e.metaKey)||flowEditorSaving||flowPointer)return;e.preventDefault();const viewport=$('.flow-canvas-viewport'),rect=viewport.getBoundingClientRect();flowSetZoom(flowCanvasZoom()*(e.deltaY<0?1.1:1/1.1),{x:e.clientX-rect.left,y:e.clientY-rect.top});},{passive:false});
window.addEventListener('resize',()=>{if($('#flow-editor-dialog').open&&!flowPointer)flowSetMobilePane(flowDesign.mobilePane||'canvas');});
$('#flow-editor-form').addEventListener('invalid',e=>{if(e.target.id==='flow-name')$('#flow-metadata').open=true;if(e.target.closest('#flow-inspector')){flowSetMobilePane('inspector',true);flowDesign.invalidNode=flowDesign.selected;drawFlowCanvas();flowRevealNode();e.target.setAttribute('aria-invalid','true');flowDesignMessage('当前节点还有未完成的配置。请修改标记的字段后再保存。');}},true);
function selectFlowNodeFromPicker(e){if(e.target.id!=='flow-node-picker'||!$('#flow-editor-dialog').open)return;if(flowEditorSaving){syncFlowNodePicker();return;}flowSelectNode(e.target.value,false,true,true);syncFlowNodePicker();}
document.addEventListener('change',selectFlowNodeFromPicker);
document.addEventListener('picker-selected',selectFlowNodeFromPicker);
function flowInspectorFieldEvent(event){
 const target=event.target;
 return !flowEditorSaving&&!!target?.dataset&&!target.closest?.('.select-popover')&&['flowAgentField','designField','retrievalField','conditionField','flowDependency','designToggle'].some(key=>Object.hasOwn(target.dataset,key));
}
function flowConditionValue(condition,value){
  // Zero is a valid threshold. A cleared number must stay incomplete when
  // leaving this node, otherwise a later run silently routes on zero.
  return condition.field==='citations_count'&&value!==''?Number(value):value;
}
$('#flow-inspector').addEventListener('input',e=>{
  if(!flowInspectorFieldEvent(e))return;
  const n=flowDesign.nodes.find(n=>n.id===flowDesign.selected),t=e.target;if(!n)return;flowDesign.seedOnly=false;flowDesign.invalidNode=null;flowInvalidateUndo();t.removeAttribute('aria-invalid');t.removeAttribute('aria-describedby');
  if(t.dataset.flowAgentField&&t.tagName!=='SELECT'){const draft=flowDraft(n.agent_id);if(draft){const previous=draft.name;draft[t.dataset.flowAgentField]=t.value;if(t.dataset.flowAgentField==='name'&&n.name===previous){n.name=t.value;const nameField=$('[data-design-field="name"]',$('#flow-inspector'));if(nameField)nameField.value=t.value;}}}
  if(t.dataset.designField&&t.tagName!=='SELECT')n[t.dataset.designField]=t.value;
  if(t.dataset.retrievalField&&n.retrieval)n.retrieval[t.dataset.retrievalField]=t.dataset.retrievalField==='top_k'?Number(t.value):t.value;
  if(t.dataset.conditionField==='value'&&t.tagName!=='SELECT'&&n.condition){
    n.condition.value=flowConditionValue(n.condition,t.value);
    flowSyncBranch(n);
    $('.flow-config-summary',$('#flow-inspector')).textContent=flowReadableTemplate(flowConditionText(n));
  }
  const key=t.dataset.designField||t.dataset.retrievalField||t.dataset.conditionField;
  if(Object.hasOwn(flowTemplateFields,key))flowVariableSummary(n,key);
  drawFlowCanvas();
});
$('#flow-inspector').addEventListener('change',e=>{
  if(!flowInspectorFieldEvent(e))return;
  const n=flowDesign.nodes.find(n=>n.id===flowDesign.selected),t=e.target;if(!n)return;flowDesign.seedOnly=false;flowInvalidateUndo();let message='节点配置已更新。保存后应用到新的工作流版本。';
  if(t.dataset.flowAgentField==='source_agent_id'){const draft=flowDraft(n.agent_id),source=(state.agents||[]).find(a=>a.id===t.value);if(draft){draft.source_agent_id=t.value;draft.source_agent_revision=source?.revision||0;}}
  if(t.dataset.designField&&t.tagName==='SELECT'){const prior=flowAgent(n.agent_id);if(t.dataset.designField==='agent_id'&&n.name===prior?.name)n.name=flowAgent(t.value)?.name||n.name;n[t.dataset.designField]=t.value;if(t.dataset.designField==='agent_id')n.agent_revision=flowAgent(t.value)?.revision;}
  if(t.dataset.flowDependency){
    const id=t.dataset.flowDependency,port=t.tagName==='SELECT'?t.value:null;
    const origin={id,port};
    if(t.checked||port){
      if(n.depends_on.includes(id))flowSetPort(n,origin);
      else{
        const error=flowConnectionError(origin,n);
        if(error)message=error;
        else flowAddDependency(n,origin);
      }
    }else if(flowRemoveDependency(n,id))message='上游连接已移除，对应的分支条件也已清除。';
  }
  if(t.dataset.designToggle==='retrieval'){if(t.checked)n.retrieval={query:n.goal,top_k:3};else delete n.retrieval;message=t.checked?'已启用知识检索。请填写要检索的内容与检索条数上限。':'已关闭此节点的可选知识检索。';}
  if(t.dataset.designToggle==='condition'){if(t.checked)n.condition=flowDefaultCondition(flowDesign.nodes.find(v=>v.id===n.depends_on[0]));else delete n.condition;message=t.checked?'已启用分支条件。检查来源、结果字段与比较值。':'已清除分支条件，此节点按上游完成状态执行。';}
  if(t.dataset.conditionField==='source'&&n.type==='if'){
    const [id,port]=t.value.split(':');
    if(n.depends_on.length)flowRemoveDependency(n,n.depends_on[0]);
    if(id)flowAddDependency(n,{id,port});
  }else if(t.dataset.conditionField&&n.condition){
    const key=t.dataset.conditionField;
    n.condition[key]=key==='value'?flowConditionValue(n.condition,t.value):t.value;
    if(key==='field'){
      n.condition.operator='eq';
      n.condition.value=t.value==='risk_level'?'HIGH':t.value==='citations_count'?1:'';
    }
  }
  if(t.dataset.conditionField&&n.condition&&flowBranchPeer(n)){
    if(t.dataset.conditionField==='operator'&&n.condition.field==='citations_count'&&Number.isInteger(n.condition.value)){
      const {min,max}=flowCitationBounds(n);
      n.condition.value=Math.max(min,Math.min(max,n.condition.value));
    }
    flowSyncBranch(n);
    message='已同步另一条分支的互补条件。';
  }
  if(t.tagName==='SELECT'||t.type==='checkbox')renderFlowDesign();flowDesignMessage(message);
});
