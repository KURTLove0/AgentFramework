'use strict';
// Only the server may reuse execution data. The editor keeps the last returned
// values for inspection, separate from the versioned definition and draft.
let flowDebug=null;
const debugPanel=$('#flow-debug-panel');
const debugStatusLabels={RUNNING:'运行中',PENDING:'等待中',SUCCEEDED:'已成功',SKIPPED:'已跳过',
  FAILED:'失败',CANCELLED:'已停止',STALE:'需重跑',BLOCKED:'未执行'};
function flowDebugReset(){
  if(flowDebug?.job)flowDebugStop(flowDebug);
  clearTimeout(flowDebug?.expiry);
  flowDebugEndDrag();
  flowDebug={editor:flowSaveEditor,open:false,source:null,tab:'output',json:false,rows:new Map(),pins:new Map(),sets:[],session:null,job:null,execution:null};
  flowPinsReset();
  flowExecutionRender();
  for(const id of ['source','data','status'])$('#flow-debug-'+id).replaceChildren();
}
$('#flow-editor-dialog').addEventListener('close',()=>{
  if(!$('#flow-editor-dialog').open)flowDebugReset();
});
function flowDebugOpen(id,check=true){
  flowPinError();
  flowDebug.open=true;
  flowDebug.source=id;
  flowDebug.tab='output';
  flowDebug.json=false;
  flowLibraryVisibility();
  flowPlaceCanvas();
  if(check)flowDebugRecheck();
  else flowDebugRender();
  $('.flow-designer').scrollIntoView({block:'nearest',behavior:'instant'});
}
// Re-opening an earlier result never starts an execution. The service checks
// source visibility again, including knowledge that an Agent did not cite.
async function flowDebugRecheck(){
  const debug=flowDebug;
  if(!debug||!flowSaveCurrent(debug.editor))return;
  if(!debug.job&&(debug.pins.size||debug.sets.length||debug.pinReadError)){
    await flowPinsLoad(debug);
    if(!flowPinCurrent(debug))return;
  }
  if(!debug.open)return;
  const row=debug.rows.get(debug.source);
  if(debug.pins.has(debug.source))return flowDebugRender();
  if(!row?.request||row.output_unavailable||debug.job)return flowDebugRender();
  if(debug.checking===row)return flowDebugRender();
  debug.checking=row;
  flowDebugRender();
  let unavailable=false,failed=false;
  try{
    const result=await flowSaveRead(debug.editor,'/api/workflow-debug/'+row.request);
    unavailable=Object.values(result.nodes).some(item=>item.output_unavailable);
  }catch(error){
    unavailable=[403,404].includes(error.status);
    failed=!unavailable;
  }
  if(debug!==flowDebug||!flowSaveCurrent(debug.editor))return;
  if(debug.checking===row){
    debug.checking=null;
    row.checkFailed=failed;
    flowDebugRender();
  }
  if(!unavailable)return;
  const expired=new Set();
  for(const [id,item] of debug.rows)if(item.request===row.request)expired.add(id);
  if(!expired.size)return;
  flowDebugSync(new Set(expired));
  if(debug.execution?.request===row.request)debug.execution=null;
  for(const id of expired)debug.rows.set(id,{status:'FAILED',output_unavailable:true,stamp:debug.rows.get(id).stamp});
  flowDebugControls();flowDebugRender();
}
window.addEventListener('focus',flowDebugRecheck);
flowForm.addEventListener('focusin',event=>{
  if(!flowDebug||!event.target.closest('#flow-inspector'))return;
  const key=Object.keys(flowTemplateFields).find(k=>event.target.matches(flowTemplateFields[k].selector));
  if(key&&event.target.type!=='number')flowDebug.field=event.target;
});
function flowDebugControls(root=flowForm){
  const busy=!!flowDebug?.job||flowPinBusy()||flowDebug?.pinReadError===true;
  for(const button of $$('[data-flow-debug-run],[data-flow-run-from]',root))button.disabled=flowEditorSaving||busy;
  for(const button of $$('[data-flow-debug-view]',root)){
    const row=flowDisplayRow(button.dataset.flowDebugView);
    flowExecutionCard(button,row);
  }
  if(root===flowForm||root===flowCanvas)flowExecutionRender();
  if(root===flowForm){
    syncFlowNodePicker();flowExecutionPaths();
    if(flowReplay?.editor&&flowReplay.detail&&replayCurrent(flowReplay)&&!flowReplay.pinning){
      replayInspect(flowReplay,false);
    }
  }
}
function flowDebugStamp(node){
  return JSON.stringify([node,flowDraft(node.agent_id)]);
}
function flowDebugPanelKey(){
  // Pins can outlive all run rows. Changing a binding can invalidate their
  // preview and the selected test set even when the node keeps its name.
  return JSON.stringify(flowDesign.nodes.map(n=>[n.id,n.name,n.type,n.agent_id]));
}
// Invalidate descendants in one pass, including indirect references and
// results that arrive while the user edits an ancestor.
function flowDebugSync(changed=new Set()){
  if(!flowDebug||!flowDebug.rows.size&&!flowDebug.open)return;
  const {rows,source}=flowDebug;
  const nodes=new Map(flowDesign.nodes.map(n=>[n.id,n]));
  let refresh=false;
  if(rows.size){
    for(const id of rows.keys())if(!nodes.has(id)){rows.delete(id);refresh=true;}
    for(const id of flowGraphLevels(flowDesign.nodes).keys()){
      const n=nodes.get(id),row=rows.get(id);
      if(n.depends_on.some(parent=>changed.has(parent))||row&&row.stamp!==flowDebugStamp(n))changed.add(id);
      if(changed.has(id)&&row&&row.status!=='STALE'){
        rows.set(id,{status:'STALE',stamp:flowDebugStamp(n)});
        refresh=true;
      }
    }
  }
  if(!flowDebug.open)return;
  if(!nodes.has(source)){flowDebug.source=flowDesign.selected;refresh=true;}
  if(refresh||flowDebug.panelKey!==flowDebugPanelKey())flowDebugRender();
}
function flowDebugInput(row,node){
  const data={};
  if(row.resolved_goal!=null)data.goal=row.resolved_goal;
  if(row.resolved_query!=null){data.query=row.resolved_query;data.top_k=node.retrieval?.top_k;}
  if(row.routing?.condition)data.condition=row.routing.condition;
  if(node.type==='merge')data.join=node.join;
  if(row.inputs?.length)data.inputs=row.inputs;
  return data;
}
function flowDebugField(node,key,path,value){
  const labels=node?flowVariableLabels:{goal:'实际目标',query:'实际检索词',top_k:'检索条数上限',condition:'判断条件',join:'汇合方式',source:'判断来源',operator:'比较方式',field:'判断字段',value:'实际比较值'};
  const label=esc(key),hint=Object.hasOwn(labels,key)?labels[key]:'';
  const text=`<code>${label}</code>${hint?'<span>'+hint+'</span>':''}`;
  if(!node||value==null||!flowVariablePathAllowed(node,path))return `<span class="flow-debug-key">${text}</span>`;
  const token=esc(flowVariableToken(node.id,path));
  return `<button type="button" class="flow-debug-key" draggable="true" data-debug-field="${esc(path)}" data-source="${esc(node.id)}" data-token="${token}" title="拖入下游节点或点击插入 ${token}" aria-label="引用 ${esc(node.name)} 的 ${esc(path)}">${flowGrip}${text}</button>`;
}
function flowDebugTree(data,node=null,parent=''){
  const array=Array.isArray(data);
  return Object.entries(data).map(([key,value])=>{
    const label=array?'['+key+']':key;
    const path=parent+(parent&&!array?'.':'')+label;
    const head=flowDebugField(node,label,path,value);
    if(value!==null&&typeof value==='object'){
      const count=Object.keys(value).length;
      const summary=Array.isArray(value)?count+' 项':count+' 个字段';
      if(count)return `<details class="flow-debug-branch" ${(!parent||array&&key==='0')?'open':''}>
        <summary>${head}<small>${summary}</small></summary>
        <div>${flowDebugTree(value,node,path)}</div></details>`;
    }
    const content=typeof value==='string'?value||'""':JSON.stringify(value);
    return `<div class="flow-debug-leaf">${head}<div class="flow-debug-value">${esc(content)}</div></div>`;
  }).join('');
}
function flowDebugData(node,row){
  const input=flowDebug.tab==='input';
  if(row?.pinned&&flowDebug.pinReadError)return '<p>暂时无法核对固定数据，请重新读取。</p>';
  if(row?.pinned&&flowDebug.pinLoading)return '<p role="status">正在核对固定数据…</p>';
  if(row?.pinned&&row.output_unavailable)return '';
  if(row?.pinned&&input)return '<p>固定数据直接作为输出，调试时没有新的输入。</p>';
  if(row&&flowDebug.checking===row)return '<p role="status">正在核对数据来源…</p>';
  if(row?.checkFailed)return '<p>暂时无法核对数据来源。</p><button type="button" class="text-button" data-flow-debug-check>重试读取</button>';
  if(row?.output_unavailable)return '<p>调试数据已过期或来源不可用，请重新运行节点。</p>';
  if(!row||row.status==='STALE'){
    return `<p>${row?'节点或上游已变更，请重新运行。':'尚无调试数据。'}运行时会补齐必要的上游输入，不会执行下游节点。</p>
      <button class="button secondary" type="button" data-flow-debug-run="${esc(node.id)}">${icon('play')}运行节点</button>`;
  }
  const error=row.error?`<p class="inline-error" role="alert">${esc(row.error)}</p>`:'';
  const data=input?flowDebugInput(row,node):row.output;
  if(!data||!Object.keys(data).length){
    const note=row.status==='SKIPPED'?'未命中当前路径或未满足执行条件。':
      row.status==='CANCELLED'?'本次调试已停止。':row.status==='RUNNING'||row.status==='PENDING'?'正在准备节点数据…':
      input?'没有可用的输入数据。':'没有输出数据。';
    return error||`<p>${note}</p>`;
  }
  if(flowDebug.json)return error+`<pre>${json(data)}</pre>`;
  if(!input){
    const note=!row.pinned&&flowUsesBusinessTools([flowAgent(node.agent_id)])?'<p>本次按目标直接运行，未授权业务写入。正式流程的交付字段可能不同。</p>':'';
    return error+note+'<p>拖到下游卡片或配置框，或点击字段插入。</p>'+flowDebugTree(data,node);
  }
  const {inputs=[],...settings}=data;
  return error+flowDebugTree(settings)+inputs.map(({node_id,artifact})=>{
    const parent=flowDesign.nodes.find(n=>n.id===node_id);
    return `<details class="flow-debug-input" open><summary>来自 ${esc(parent?.name||node_id)}</summary>${flowDebugTree(artifact,parent)}</details>`;
  }).join('');
}
function flowDebugRender(){
  const debug=flowDebug;
  if(!debug?.open)return;
  const {rows,job,source}=debug;
  const node=flowDesign.nodes.find(n=>n.id===source);
  if(!node)return;
  const row=flowDisplayRow(source);
  const picker=$('#flow-debug-source');
  debug.panelKey=flowDebugPanelKey();
  const options=flowDesign.nodes.map((n,i)=>{
    return `<option value="${esc(n.id)}">${i+1} · ${esc(n.name||'未命名节点')}${n.id===source?'':flowExecutionOption(n.id)}</option>`;
  }).join('');
  if(debug.options!==options){picker.innerHTML=options;debug.options=options;}
  picker.value=source;
  const status=row?.pinned?flowPinLabel(row):debugStatusLabels[row?.status]||'未调试';
  const duration=flowNodeElapsed(row);
  const agent=flowAgent(node.agent_id);
  const runtime=agent&&!row?.pinned?' · '+agentRuntimeLabel(agent.runtime):'';
  const action=job?`<button type="button" class="text-button" data-flow-debug-stop ${job.stopping?'disabled':''}>${job.stopping?'正在停止':job.full?'停止运行':'停止调试'}</button>`:
    row&&!row.pinned&&row.status!=='STALE'?`<button type="button" class="text-button" data-flow-debug-run="${esc(node.id)}">重新运行</button>`:'';
  $('#flow-debug-status').hidden=!!(row?.pinned&&!job&&row.status==='SUCCEEDED');
  $('#flow-debug-status').innerHTML=`<span data-status="${esc(row?.status)}">${status}${row?.reused?' · 复用':''}<span data-flow-debug-time>${duration?' · '+duration:''}</span>${esc(runtime)}</span>${action}`;
  flowSetBar(debug);
  flowPinRender(debug,node,row);
  $('[data-flow-debug-clear]').disabled=!!job||!rows.size||flowEditorSaving||flowPinBusy();
  for(const button of $$('[data-flow-debug-tab]'))button.setAttribute('aria-pressed',String(button.dataset.flowDebugTab===debug.tab));
  $('[data-flow-debug-json]').setAttribute('aria-pressed',String(debug.json));
  const body=$('#flow-debug-data');
  body.innerHTML=flowDebugData(node,row);
  body.scrollTop=0;
  flowDebugControls(debugPanel);
}

async function flowDebugPermission(nodes,target,drafts=flowDesign.agentDrafts||[],batchSize=0){
  const profiles=new Map((state.agents||[]).map(a=>[a.id,a]));
  for(const draft of drafts)profiles.set(draft.id,flowDraftProfile(draft));
  const agents=Array.from(new Set(nodes.map(n=>n.agent_id).filter(Boolean)),id=>profiles.get(id));
  if(agents.some(a=>!a||a.archived))throw Error('流程中的智能体已停用或不可用，请先在编辑器中更新配置。');
  const consent=agents.some(a=>a.runtime!=='mock');
  const mcp_consent=agents.some(a=>a.definition?.native_read_refs?.length||a.mcp_servers?.some(s=>s.enabled));
  if(consent||mcp_consent){
    const dialog=$('#flow-debug-permission');
    const batch=batchSize?'将依次运行 '+batchSize+' 组测试数据。每组都可能调用下列服务。':'';
    $('.dialog-body',dialog).innerHTML=`<p>${batch}${target?`将按节点目标直接调试「${esc(target.name)}」，必要时执行上游。`:'本次画布运行会在本机保留流程快照、节点输入和输出。'}不会授予业务写入权限。</p>
      <p>${agents.map(a=>esc(a.name)+' · '+esc(agentRuntimeLabel(a.runtime))).join('、')}</p>
      ${consent?'<p>允许将本次任务、上游结果和授权范围内的知识、记忆及经验发给节点使用的模型服务，可能产生费用。</p>':''}
      ${mcp_consent?'<p>允许本次调试使用已登记的只读 MCP 代理。</p>':''}`;
    dialog.returnValue='back';
    dialog.showModal();
    await new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
    if(dialog.returnValue!=='allow')return null;
  }
  return {consent,mcp_consent};
}
function flowDebugClear(debug){
  clearTimeout(debug.expiry);
  debug.session=null;
  debug.execution=null;
  debug.rows.clear();
  debug.checking=null;
  $('#flow-debug-data').replaceChildren();
  flowDebugRender();
  flowDebugControls();
}
function flowDebugStop(debug){
  const job=debug.job;
  if(!job||job.stopping)return;
  job.stopping=true;
  if(debug===flowDebug){flowExecutionRender();flowDebugRender();}
  api(job.path+'/cancel',{},15000,false,{workspace:debug.editor.workspace,payload:'{}'}).catch(error=>{
    if(debug!==flowDebug||debug.job!==job||!job.accepted&&error.status===404)return;
    job.stopping=false;
    flowDesignMessage('停止运行未确认，请重试。'+flowSaveMessage(error));
    flowExecutionRender();
    flowDebugRender();
  });
}
function flowDebugAccept(debug,job,result){
  const done=result.status!=='RUNNING';
  if(done){
    debug.job=null;
    // A full execution replaces all rows. Single-node work can also invalidate
    // descendants outside the returned slice.
    if(!job.full)flowDebugSync(new Set(Object.keys(result.nodes).filter(id=>!result.nodes[id].reused)));
  }
  debug.session=result.session_id;
  if(job.full)flowExecutionUpdate(debug,result);
  let refresh=done;
  // A withdrawal can happen after dispatch. Hide the editor's independent
  // previews and any old downstream data before rendering the latest rows.
  const redacted=new Set();
  for(const [id,pin] of debug.pins){
    if(result.nodes[id]?.output_unavailable&&!pin.output_unavailable){
      debug.pins.set(id,{...pin,output:null,output_unavailable:true});
      redacted.add(id);
    }
  }
  if(redacted.size){flowDebugSync(redacted);refresh=true;}
  for(const [id,data] of Object.entries(result.nodes)){
    const row={...data,request:result.request_id,stamp:job.stamps.get(id)};
    if(done&&['PENDING','RUNNING'].includes(row.status))row.status=result.status==='CANCELLED'?'CANCELLED':'BLOCKED';
    if(done&&id===job.target&&result.error&&!row.error)row.error=result.error;
    const previous=debug.rows.get(id);
    if(previous?.status!==row.status||previous?.output_unavailable!==row.output_unavailable||
       previous?.resolved_goal!==row.resolved_goal||previous?.inputs?.length!==row.inputs?.length)refresh=true;
    debug.rows.set(id,row);
  }
  flowDebugSync();
  if(refresh){
    flowDebugControls();
    flowDebugRender();
  }else{
    // An unchanged snapshot needs only its clocks updated. Preserve open
    // data trees, text selections, native drags, and keyboard focus.
    for(const [id,row] of debug.rows){
      if(row.status!=='RUNNING')continue;
      const card=$('[data-flow-debug-view="'+CSS.escape(id)+'"]',flowCanvas);
      if(card)flowExecutionCard(card,row);
      if(debug.open&&debug.source===id){
        const time=$('[data-flow-debug-time]',debugPanel);
        if(time)time.textContent=' · '+flowNodeElapsed(row);
      }
    }
    if(job.full)flowExecutionRender();
  }
  if(done){
    if(job.full){
      const failed=debug.execution.failed;
      if(failed&&flowExecutionBar.dataset.status==='FAILED'&&!flowEditorSaving&&!flowPointer&&
          !document.activeElement?.closest('input,textarea,select,#flow-debug-panel')){
        flowSelectNode(failed,false,true);
      }
      flowDesignMessage('本次画布运行已结束。可在「执行历史」回放，或点击节点状态查看输入和输出。');
    }else{
      const stale=debug.rows.get(job.target)?.status==='STALE';
      const reused=Object.values(result.nodes).filter(row=>row.reused).length;
      const pinned=Object.values(result.nodes).filter(row=>row.pinned&&row.status==='SUCCEEDED').length;
      flowDesignMessage(stale?'调试期间配置已变更，请重新运行。':
        '「'+job.name+'」调试'+debugStatusLabels[result.status]+(reused?'，复用 '+reused+' 个上游结果':'')+(pinned?'，使用 '+pinned+' 份固定数据':'')+'。'+(result.error||''));
    }
    debug.expiry=setTimeout(()=>flowDebugClear(debug),15*60*1000);
    if(debug.pins.size&&Object.values(result.nodes).some(row=>row.output_unavailable))flowPinsLoad(debug);
  }
}
async function flowDebugRun(target,retryOf=null,startNode=null){
  const debug=flowDebug;
  if(!debug||!flowSaveCurrent(debug.editor)||flowEditorSaving||debug.job||flowPointer||flowPinBusy(debug))return;
  flowPinError();
  if(flowForm.dataset.id||flowDesign.hasHistory){
    await flowPinsLoad(debug);
    if(!flowPinCurrent(debug)||debug.pinReadError||flowEditorSaving||debug.job||flowPointer)return;
  }
  const full=target===null;
  const upstream=full?null:flowRelations(target).upstream;
  let nodes,plan;
  try{
    const graph=full?flowDesign.nodes:flowDesign.nodes.filter(n=>n.id===target||upstream.has(n.id));
    plan=flowPinPlan(graph,startNode||target||retryOf&&debug.execution?.startNode,debug.pins);
    nodes=serializeFlowDesign(graph,new Set(plan.live.map(n=>n.id)));
  }
  catch(error){
    flowInlineError('#flow-editor-error',error);
    debug.invalid=$('#flow-editor-error').textContent;
    return;
  }
  const node=nodes.find(n=>n.id===target);
  if(!full&&!node)return;
  const stamps=new Map(nodes.map(n=>[n.id,flowDebugStamp(n)]));
  const connecting=flowDesign.connecting;
  flowDesign.connecting=null;
  if(connecting||!full&&flowDesign.selected!==target)flowSelectNode(full?flowDesign.selected:target,false,false);
  const errorBox=$('#flow-editor-error');
  if(debug.invalid&&errorBox.textContent===debug.invalid)errorBox.hidden=true;
  debug.invalid=null;
  const bindings=new Set(nodes.map(n=>n.agent_id));
  const drafts=serializeFlowAgentDrafts().filter(a=>bindings.has(a.id));
  let permission;
  try{
    permission=await flowDebugPermission(plan.live,node,drafts);
  }
  catch(error){flowInlineError('#flow-editor-error',error);return;}
  if(!permission||debug!==flowDebug||!flowSaveCurrent(debug.editor)||debug.job||flowEditorSaving)return;
  const request_id='debug-'+crypto.randomUUID();
  const payload={request_id,nodes,...permission,...flowPinScope(),...(Object.keys(plan.pinned).length?{pinned:plan.pinned}:{}),...(drafts.length?{agent_drafts:drafts}:{}),
    ...(full?{mode:'workflow'}:{target_id:target}),...(retryOf?{retry_of:retryOf}:{}),
    ...(debug.session&&(!full||retryOf)?{session_id:debug.session}:{})};
  if(full){
    const id=flowForm.dataset.id;
    Object.assign(payload,{name:$('#flow-name').value.trim(),positions:flowPositions(),
      workflow_revision:Number(flowForm.dataset.revision)});
    if(startNode){
      payload.start_node_id=startNode;
      if(debug.execution?.request&&debug.execution.status!=='ERROR'&&debug.execution.nodeIds?.has(startNode)){
        payload.rerun_of=debug.execution.request;
      }
    }
    if(!flowDesign.hasHistory){
      flowDesign.hasHistory=true;
      if(!id&&typeof persistFlowDraft==='function')persistFlowDraft();
    }
  }
  const job=debug.job={path:'/api/workflow-debug/'+request_id,request:request_id,full,target,name:node?.name,stamps};
  clearTimeout(debug.expiry);
  debug.checking=null;
  if(full)flowExecutionStart(debug,job);
  else{
    if(!debug.execution?.failed)debug.execution=null;
    flowDebugSync(new Set([target]));
    debug.rows.set(target,{status:'RUNNING',stamp:job.stamps.get(target)});
    flowDebugControls();flowDebugOpen(target,false);
    flowDesignMessage('正在调试「'+node.name+'」，按需补齐未固定的上游，不会执行下游。');
  }
  await flowDebugPoll(debug,job,payload);
}
// A lost POST response must only be recovered by reading its request ID.
async function flowReadSnapshot(job,editor,payload,current){
  for(let misses=0;current();misses++){
    try{
      return payload?await api('/api/workflow-debug',payload):await flowSaveRead(editor,job.path);
    }catch(error){
      if(!current())return;
      if(error.status&&error.status<500&&error.status!==429)throw error;
      if(misses===3){job.disconnected=true;throw error;}
      job.lookupOnly=true;
      payload=null;
      await new Promise(resolve=>setTimeout(resolve,1000*(misses+1)));
    }
  }
}
async function flowDebugPoll(debug,job,payload){
  const current=()=>debug===flowDebug&&flowSaveCurrent(debug.editor)&&debug.job===job;
  while(current()){
    let result;
    try{
      result=await flowReadSnapshot(job,debug.editor,payload,current);
      if(!result)return;
    }catch(error){
      if(!current())return;
      if(job.full&&job.disconnected){
        flowExecutionRender();
        return;
      }
      debug.job=null;
      debug.expiry=setTimeout(()=>flowDebugClear(debug),15*60*1000);
      if(job.full){
        debug.rows.clear();
        const message=error.status===404?'本次运行或重试数据已过期，请从头运行工作流。':flowSaveMessage(error);
        Object.assign(debug.execution,{status:'ERROR',error:message,running:null});
        flowDesignMessage(message);
      }else{
        debug.rows.set(job.target,{status:'FAILED',error:flowSaveMessage(error),stamp:job.stamps.get(job.target)});
        flowDesignMessage('「'+job.name+'」'+flowSaveMessage(error));
      }
      flowDebugSync();flowDebugControls();flowDebugRender();
      if(debug.pins.size&&[403,404,409].includes(error.status))flowPinsLoad(debug);
      return;
    }
    const firstReply=!job.accepted;
    job.accepted=true;
    if(firstReply&&job.stopping&&result.status==='RUNNING'){
      // The first stop can arrive before this request has entered the queue.
      job.stopping=false;
      flowDebugStop(debug);
    }
    if(!current())return;
    payload=null;
    flowDebugAccept(debug,job,result);
    // Capture short local runs early, then settle into a steady polling rate.
    if(debug.job===job)await new Promise(resolve=>setTimeout(resolve,job.full&&firstReply?70:350));
  }
}

flowForm.addEventListener('click',e=>{
  if(flowEditorSaving||!flowDebug)return;
  const button=e.target.closest('button');
  if(!button)return;
  const data=button.dataset;
  if(data.flowRunFrom)flowDebugRun(null,null,data.flowRunFrom);
  if(data.flowDebugRun)flowDebugRun(data.flowDebugRun);
  if(data.flowDebugView)flowDebugOpen(data.flowDebugView);
  if('flowDebugToggle' in data){
    if(flowDebug.open){flowDebug.open=false;flowLibraryVisibility();flowPlaceCanvas();}
    else flowDebugOpen(flowDebug.job?.target||flowDesign.selected);
  }
  if('flowDebugClear' in data&&!flowDebug.job)flowDebugClear(flowDebug);
  if('flowDebugStop' in data)flowDebugStop(flowDebug);
  if('flowDebugCheck' in data)flowDebugRecheck();
  if(data.flowDebugTab){flowDebug.tab=data.flowDebugTab;flowDebugRender();}
  if('flowDebugJson' in data){flowDebug.json=!flowDebug.json;flowDebugRender();}
  if(data.debugField){
    e.preventDefault();
    flowDebugInsert(button,flowDesign.selected,flowDebug.field);
  }
});
$('#flow-debug-source').addEventListener('change',e=>{
  flowPinError();flowDebug.source=e.target.value;flowDebugRecheck();
});

// Dropping a field on a card targets its primary text parameter. A drop on
// a specific textarea uses the browser caret (and native undo).
function flowDebugParam(node){
  if(!node.type)return 'goal';
  if(node.type==='retrieval')return 'query';
  if(node.type==='if'&&['answer','content'].includes(node.condition?.field))return 'value';
}
function flowDebugInsert(button,id,focused=null){
  const node=flowDesign.nodes.find(n=>n.id===id);
  if(!node||!button.isConnected)return;
  const issue=flowVariableIssue(node,button.dataset.token);
  if(issue){
    flowDesignMessage(button.dataset.source===id?'请先选中相连的下游节点，或将字段拖到下游卡片。':issue);
    return;
  }
  const param=focused?.isConnected
    ?Object.keys(flowTemplateFields).find(k=>focused.matches(flowTemplateFields[k].selector))
    :flowDebugParam(node);
  if(!param){
    flowDesignMessage(node.type==='if'?'请先将分支条件切换到正文，再拖入文本比较值。':'分支汇合会自动接收上游结果。');
    return;
  }
  if(flowDesign.selected!==id)flowSelectNode(id,false,false,true);
  else if(flowIsMobile())flowSetMobilePane('inspector');
  const field=$(flowTemplateFields[param].selector,$('#flow-inspector'));
  if(flowInsertVariable(field,button.dataset.token))flowDesignMessage('已在「'+node.name+'」的'+flowTemplateFields[param].label+'中引用 '+button.dataset.debugField+'。');
}
let flowDebugDrag=null;
debugPanel.addEventListener('dragstart',e=>{
  const button=e.target.closest('[data-debug-field]');
  if(!button||!e.dataTransfer)return;
  if(flowEditorSaving){e.preventDefault();return;}
  flowDebugDrag=button;
  e.dataTransfer.effectAllowed='copy';
  e.dataTransfer.setData('text/plain',button.dataset.token);
  e.dataTransfer.setData('application/x-workflow-variable',button.dataset.token);
  const ids=flowRelations(button.dataset.source).downstream;
  const allowed=new Set(flowDesign.nodes.filter(n=>ids.has(n.id)&&flowDebugParam(n)).map(n=>n.id));
  for(const card of $$('[data-flow-position]',flowCanvas))card.classList.toggle('flow-field-target',allowed.has(card.dataset.flowPosition));
  if(ids.has(flowDesign.selected))for(const {selector} of Object.values(flowTemplateFields)){
    const field=$(selector,$('#flow-inspector'));
    if(field&&field.type!=='number')field.classList.add('flow-field-target');
  }
});
function flowDebugEndDrag(){
  flowDebugDrag=null;
  for(const target of $$('.flow-field-target',flowForm))target.classList.remove('flow-field-target');
}
flowForm.addEventListener('dragover',e=>{
  if(flowDebugDrag&&e.target.closest('[data-flow-position]')){
    e.preventDefault();e.dataTransfer.dropEffect='copy';
  }
});
flowForm.addEventListener('drop',e=>{
  const button=flowDebugDrag;
  if(!button)return;
  const card=e.target.closest('[data-flow-position]');
  const field=e.target;
  const allow=!flowEditorSaving&&button.isConnected&&field.matches('textarea.flow-field-target,input.flow-field-target');
  flowDebugEndDrag();
  if(allow&&field.value.length+button.dataset.token.length<=field.maxLength){
    field.addEventListener('input',()=>flowDesignMessage('已引用上游字段 '+button.dataset.debugField+'，运行时会读取对应的输出。'),{once:true});
    return;
  }
  e.preventDefault();
  if(card&&!flowEditorSaving)flowDebugInsert(button,card.dataset.flowPosition);
  else if(allow)flowDesignMessage('插入后超出 '+field.maxLength+' 字上限，请缩短内容。');
  else flowDesignMessage('请将字段拖到相连的下游节点、节点目标、检索词或文本比较值中。');
});
debugPanel.addEventListener('dragend',flowDebugEndDrag);
