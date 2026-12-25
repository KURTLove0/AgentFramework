'use strict';
const flowLabels={QUEUE_ERROR:'等待重试',QUEUED:'排队中',CANCELLING:'正在取消',SKIPPED:'分支已跳过',CREATED:'待启动',PENDING:'待执行',RUNNING:'执行中',PAUSED:'已保存进度',INTERRUPTED:'中断待恢复',WAITING_AUTH:'等待授权',WAITING_INPUT:'等待材料',SUCCEEDED:'已完成',FAILED:'失败',NEEDS_REVIEW:'待人工核对',CANCELLED:'已取消',EXPIRED:'已超时'};
const flowStatusHelp={CREATED:'流程已创建，即将按依赖顺序执行。',RUNNING:'节点按依赖执行，验收成功后才向下游传递结果。',PAUSED:'进度已保存。继续时复用已有任务和已确认的结果。',INTERRUPTED:'执行已中断。恢复后先核对已有结果，再继续未完成的步骤。',WAITING_AUTH:'写入前已暂停。审查下方具体提案后，可仅授权该提案。',WAITING_INPUT:'需要补充材料。可打开对应的 Agent 任务查看缺少的内容。',SUCCEEDED:'全部必要节点已完成，结果已通过独立验收。',FAILED:'执行未完成。查看节点任务中的原因与证据。',NEEDS_REVIEW:'结果需要人工核对。请先检查节点任务和审计证据。',CANCELLED:'流程已取消，已有执行记录和证据仍可查看。',EXPIRED:'本次运行已超时，已有结果仍保留。'};
async function loadFlows(signal,{force=false}={}){
  const workspace=state.workspaceId,view=state.view,id=state.selected,route=state.routeVersion,
    revision=state.flowDataRevision||0,agentRevision=state.agentListRequest||0,request=state.flowReadRequest=(state.flowReadRequest||0)+1;
  const current=()=>workspace===state.workspaceId&&view===state.view&&id===state.selected&&route===state.routeVersion&&
    revision===(state.flowDataRevision||0)&&agentRevision===(state.agentListRequest||0)&&request===state.flowReadRequest;
  const context={workspace,payload:undefined,signal},read=path=>api(path,undefined,15000,true,context);
  try{
    const flows=await read('/api/workflows?view=definitions');if(!current())return false;
    const chats=(await read('/api/workflow-chat')).conversations;if(!current())return false;
    const agents=(await read('/api/agents?view=catalog')).agents;if(!current())return false;
    const detail=id?await read('/api/workflow-runs/'+encodeURIComponent(id)):null;if(!current())return false;
    // Apply one complete read only while its route and mutation generations are
    // current. A delayed read cannot roll back a newer refresh or write receipt.
    if(flowHistoryDetailChanged(detail))flowInvalidateHistory();
    state.flows={...flows,runs:flowHistory().data?.runs||[]};state.flowChats=chats;state.agents=agents;state.flowDetail=detail;
    await loadFlowHistory({background:!force,signal});if(!current())return false;
    if(state.flowFeedback?.workspace===workspace&&state.flowFeedback.refreshError){state.flowFeedback.refreshError='';state.fingerprint='';}
    return true;
  }catch(error){if(!current())return false;throw error;}
}
function flowHistory(){
 const scope=JSON.stringify([state.workspaceId,state.meta?.tenant,state.meta?.principal]);
 if(state.flowHistory?.scope!==scope)state.flowHistory={scope,search:'',status:'all',cursor:null,stack:[],data:null,pending:false,invalidated:false,error:'',request:0};
 return state.flowHistory;
}
function flowInvalidateHistory(){
 // A detail receipt cannot recompute a filtered page, its counts or membership.
 // Discard the old page, retain the query and never pretend a read is running.
 const h=flowHistory();h.request++;h.data=null;h.error='';h.pending=false;h.invalidated=true;
}
function flowHistoryDetailChanged(detail){
 const page=flowHistory().data,run=detail?.run;if(!page||!run)return false;
 const known=page.runs.filter(item=>item.id===run.id);
 if(state.flowDetail?.run?.id===run.id)known.push({...state.flowDetail.run,queue:state.flowDetail.queue});
 return known.some(item=>flowDisplayStatus(item)!==flowDisplayStatus(run,detail.queue)||
  Boolean(item.cancel_requested)!==Boolean(run.cancel_requested)||
  ['name','change_id'].some(key=>(item[key]??'')!==(run[key]??''))||
  (Number.isInteger(item.revision)&&Number.isInteger(run.revision)&&run.revision>item.revision));
}
function flowHistoryPath(h=flowHistory()){
 return '/api/workflow-runs?limit=50&search='+encodeURIComponent(h.search.trim())+'&status='+encodeURIComponent(h.status)+(h.cursor?'&cursor='+encodeURIComponent(h.cursor):'');
}
function flowRunLinkId(id){return 'flow-run-link-'+Array.from(String(id),character=>character.codePointAt(0).toString(16)).join('-');}
function rememberFlowRunList(id){const h=flowHistory();state.flowRunReturn={id,scope:h.scope,query:flowHistoryPath(h),top:window.scrollY};}
function flowRunReturnFocus(id){
 const saved=state.flowRunReturn,h=flowHistory();if(!saved||saved.id!==id||saved.scope!==h.scope||saved.query!==flowHistoryPath(h))return null;
 state.flowSection='runs';state.routePosition={top:saved.top};return flowRunLinkId(id);
}
let flowHistoryNavigationNode=null,flowHistoryNavigationObserver=null;
function syncFlowHistoryNavigation(){
 const navigation=$('#flow-history-navigation');if(navigation===flowHistoryNavigationNode)return;
 flowHistoryNavigationObserver?.disconnect();flowHistoryNavigationObserver=null;flowHistoryNavigationNode=navigation;
 if(!navigation||typeof ResizeObserver==='undefined')return;
 const measure=()=>{if(navigation.isConnected)navigation.closest('#flow-run-directory').style.setProperty('--flow-history-navigation-height',(getComputedStyle(navigation).position==='sticky'?navigation.getBoundingClientRect().height:0)+'px');};
 measure();flowHistoryNavigationObserver=new ResizeObserver(measure);flowHistoryNavigationObserver.observe(navigation);
}
function renderFlowHistory(){if(state.view==='workflows'&&!state.selected){state.fingerprint='';render();}}
function loadFlowHistory({background=false,signal}={}){
 const h=flowHistory(),path=flowHistoryPath(h),route=state.routeVersion,selected=state.selected,revision=state.flowDataRevision||0;
 if(background&&h.pending&&h.pendingPath===path&&h.pendingRoute===route&&h.pendingRevision===revision)return h.promise;
 if(background&&(h.error||h.timer))return Promise.resolve(false);
 const request=++h.request,workspace=state.workspaceId;
 const ownsPage=()=>route===state.routeVersion&&selected===state.selected&&state.view==='workflows'&&
  revision===(state.flowDataRevision||0)&&h===flowHistory()&&request===h.request;
 const current=()=>ownsPage()&&path===flowHistoryPath(h);
 const retryFocused=document.activeElement?.id==='flow-history-retry';
 h.pending=true;h.pendingPath=path;h.pendingRoute=route;h.pendingRevision=revision;h.error='';if(!background){renderFlowHistory();if(retryFocused)$('#flow-history-search')?.focus({preventScroll:true});}
 h.promise=(async()=>{
  try{
   const data=await api(path,undefined,15000,true,{workspace,payload:undefined,signal});if(!current())return false;
   const changed=JSON.stringify(h.data)!==JSON.stringify(data);h.data=data;h.cursor=data.cursor;h.pending=false;h.invalidated=false;state.flows={...(state.flows||{workflows:[]}),runs:data.runs};if(!background||changed)renderFlowHistory();return true;
  }catch(error){if(!current())return false;h.error=pageReadMessage(error);h.pending=false;renderFlowHistory();return false;}
  finally{
   if(request===h.request)h.pending=false;
   if(!background&&!selected&&ownsPage()&&state.connected)updatePageSyncLabel();
  }
 })();return h.promise;
}
function changeFlowHistory({search,status,cursor,fresh=false}={}){
 state.flowRunReturn=null;
 const h=flowHistory();clearTimeout(h.timer);h.timer=null;h.request++;
 if(search!==undefined)h.search=search;if(status!==undefined)h.status=status;
 if(search!==undefined||status!==undefined||fresh){h.cursor=null;h.stack=[];}else if(cursor!==undefined)h.cursor=cursor;
 h.data=null;h.error='';h.pending=true;h.invalidated=false;if(state.flows)state.flows.runs=[];
 if(search!==undefined){renderFlowHistory();h.timer=setTimeout(()=>{h.timer=null;if(h===flowHistory()&&state.view==='workflows'&&!state.selected)loadFlowHistory();},260);}
 else return loadFlowHistory();
}
function pageFlowHistory(direction){
 const h=flowHistory();if(h.pending&&!h.data)return;
 const focusId='flow-history-'+direction,restore=document.activeElement?.id===focusId;
 const move=cursor=>{
  const promise=changeFlowHistory({cursor}),request=h.request,route=state.routeVersion;
  if(restore)promise.then(()=>{
   if(h!==flowHistory()||request!==h.request||route!==state.routeVersion||state.view!=='workflows'||state.selected)return;
   if(document.activeElement!==document.body&&document.activeElement!==$('#content'))return;
   const preferred=$('#'+focusId),fallback=$('#flow-history-'+(direction==='next'?'prev':'next'));
   (preferred&&!preferred.disabled?preferred:fallback&&!fallback.disabled?fallback:$('#flow-runs-heading'))?.focus();
  });
  return promise;
 };
 if(direction==='next'&&h.data?.next_cursor){h.stack.push(h.cursor);return move(h.data.next_cursor);}
 if(direction==='prev'&&h.stack.length)return move(h.stack.pop());
 if(direction==='first'){const promise=changeFlowHistory({fresh:true});$('#flow-runs-heading')?.focus({preventScroll:true});return promise;}
}
function flowHistoryEmpty(h){
 const data=h.data;if(!data||h.pending||h.error)return '';
 if(data.filtered_total>0||data.newer_count>0)return `<div class="empty"><h3>当前页没有记录</h3><p>${data.filtered_total>0?'记录状态或位置已变化，仍有 '+data.filtered_total+' 条匹配记录。':'有新运行，返回第一页可重新核对筛选结果。'}</p><button type="button" class="button secondary" data-flow-history-page="first">返回第一页</button></div>`;
 const filtered=h.search||h.status!=='all';
 return `<div class="empty"><h3>${filtered?'没有匹配的运行':'尚无运行记录'}</h3><p>${filtered?'试试其他关键词，或选择全部状态。':'保存工作流后，点击“运行工作流”审查输入与权限。'}</p></div>`;
}
function flowHistoryControls(h){
 const data=h.data,options=[['all','全部状态'],['attention','需要处理'],...Object.entries(flowLabels).filter(([key])=>!['PENDING','SKIPPED'].includes(key))];
 const count=data?(data.runs.length?`显示 ${data.offset+1}–${data.offset+data.runs.length} / ${data.filtered_total} 条匹配，共 ${data.total} 次运行`:`当前页 0 条，${data.filtered_total} 条匹配，共 ${data.total} 次运行`):'';
 return `<div class="flow-history-filters"><label for="flow-history-search">搜索运行<input id="flow-history-search" type="search" maxlength="2000" placeholder="名称、运行标识或变更标识" value="${esc(h.search)}"></label><label for="flow-history-status">运行状态<select id="flow-history-status">${options.map(([value,label])=>`<option value="${value}" ${value===h.status?'selected':''}>${label}</option>`).join('')}</select></label><button type="button" class="button secondary" data-flow-history-refresh ${h.pending?'disabled':''}>刷新当前页</button></div>
 <div class="flow-history-status" role="status">${h.pending?(data?'正在刷新，以下为上次读取的结果。':'正在读取流程历史…'):h.error?(data?'读取失败，以下为上次读取的结果。':'流程历史暂未读取成功。'):data?count:h.invalidated?'运行状态已更新，请刷新当前页以核对列表与数量。':'尚未读取运行记录'}</div>
 ${h.error?`<div class="flow-history-error"><p class="inline-error" role="alert">${esc(h.error)}</p><button type="button" class="button secondary" id="flow-history-retry" data-flow-history-refresh>重试读取</button><button type="button" class="text-button" id="flow-history-first" data-flow-history-page="first">返回第一页</button></div>`:''}
 ${data?.newer_count?`<p class="field-help">有 ${data.newer_count} 次新运行。<button type="button" class="text-button" data-flow-history-page="first">查看最新记录</button></p>`:''}`;
}
document.addEventListener('input',event=>{if(event.target.id==='flow-history-search'&&!event.isComposing)changeFlowHistory({search:event.target.value});});
document.addEventListener('compositionend',event=>{if(event.target.id==='flow-history-search')changeFlowHistory({search:event.target.value});});
document.addEventListener('change',event=>{if(event.target.id==='flow-history-status')changeFlowHistory({status:event.target.value});});
document.addEventListener('click',event=>{
 if(event.target.closest('[data-flow-history-refresh]'))loadFlowHistory();
 const page=event.target.closest('[data-flow-history-page]');if(page)pageFlowHistory(page.dataset.flowHistoryPage);
 if(event.target.closest('[data-flow-history-attention]')){state.flowSection='runs';changeFlowHistory({status:'attention',search:''});}
});
function flowReceiptOutdated(kind,value){
  const saved=kind==='run'?value?.run:value;if(!saved?.id)return false;
  const known=(kind==='run'?state.flows?.runs:state.flows?.workflows)||[];
  const candidates=known.filter(item=>item.id===saved.id);
  if(kind==='run'&&state.flowDetail?.run?.id===saved.id)candidates.push(state.flowDetail.run);
  return candidates.some(current=>{
    if(Number.isInteger(current.revision)&&Number.isInteger(saved.revision)&&saved.revision<current.revision)return true;
    if(kind!=='run')return false;
    if(current.cancel_requested&&!saved.cancel_requested)return true;
    const terminal=['SUCCEEDED','FAILED','NEEDS_REVIEW','CANCELLED','EXPIRED'];
    return terminal.includes(current.status)&&!terminal.includes(saved.status);
  });
}
function flowRememberMutation(kind,value,workspace,message){
  if(state.workspaceId!==workspace||flowReceiptOutdated(kind,value))return null;
  state.flowDataRevision=(state.flowDataRevision||0)+1;
  const data=state.flows||{workflows:[],runs:[]};
  if(kind==='workflow'&&value?.id)data.workflows=[value,...data.workflows.filter(w=>w.id!==value.id)];
  if(kind==='run'&&value?.run?.id){data.runs=[{...value.run,queue:value.queue},...data.runs.filter(r=>r.id!==value.run.id)];if(!state.selected||state.selected===value.run.id)state.flowDetail=value;}
  if(kind==='run')flowInvalidateHistory();
  state.flows=data;const saved=kind==='run'?value.run:value,feedback={workspace,kind,id:saved.id,name:saved.name,message,refreshError:''};state.flowFeedback=feedback;state.fingerprint='';if(state.view==='workflows')render();return feedback;
}
async function flowRefreshAfterMutation(feedback){
  if(!feedback||state.workspaceId!==feedback.workspace||state.flowFeedback!==feedback)return;
  try{const applied=await loadFlows();if(applied!==false&&state.workspaceId===feedback.workspace&&state.flowFeedback===feedback&&state.view==='workflows'){state.fingerprint='';render();}}
  catch(error){if(state.workspaceId!==feedback.workspace||state.flowFeedback!==feedback)return;feedback.refreshError=error.message;state.fingerprint='';if(state.view==='workflows')render();toast(feedback.message+'；列表暂未刷新，可稍后手动刷新。');}
}
function flowMutationFeedback(){
  const f=state.flowFeedback;if(!f||f.workspace!==state.workspaceId)return '';
  return `<section class="resource-feedback" role="status"><div><strong>${esc(f.name)} · ${esc(f.message)}</strong><p>${f.refreshError?'操作已经完成，列表暂未刷新。保留了本次结果，无需重复提交。':'结果已保留，可继续查看或运行。'} <span class="mono technical-id" title="${esc(f.id)}">${esc(f.id)}</span></p></div><div class="resource-next-step">${f.kind==='run'?`<button class="button secondary" data-select-flow-run="${esc(f.id)}">查看本次运行</button>`:''}<button class="text-button" data-flow-feedback-close>收起</button></div></section>`;
}
function flowPill(status){return `<span class="pill ${status==='SUCCEEDED'?'good':['QUEUE_ERROR','FAILED','NEEDS_REVIEW'].includes(status)?'bad':['WAITING_AUTH','WAITING_INPUT','INTERRUPTED'].includes(status)?'warn':''}">${esc(flowLabels[status]||status)}</span>`;}
function flowDisplayStatus(run,queue=run.queue){
  if(['SUCCEEDED','FAILED','NEEDS_REVIEW','CANCELLED','EXPIRED'].includes(run.status))return run.status;
  if(queue?.state==='ERROR')return 'QUEUE_ERROR';
  if(run.cancel_requested)return 'CANCELLING';
  if(queue?.state==='RUNNING')return 'RUNNING';
  return queue?.state==='QUEUED'&&!run.lease_active?'QUEUED':run.status;
}
function flowExecutionHelp(detail){
  if(detail.run.cancel_requested&&detail.queue?.state==='ERROR')return '取消请求已保存，暂未完成。点击“重试取消”继续处理，已有结果与证据会保留。';
  if(detail.queue?.state==='ERROR')return '执行请求已保存，但暂未进入执行队列。点击“继续 / 恢复”重试，已有运行和授权会保留。';
  if(detail.run.cancel_requested)return '取消请求已保存，正在停止流程。已有结果与证据会保留。';
  if(detail.queue?.state==='QUEUED')return detail.queue.reason==='grant'?'授权已保存，正在排队继续流程，无需重复授权。':'执行请求已保存，正在排队。可离开页面，服务运行时会自动继续。';
  return flowStatusHelp[detail.run.status]||'选择节点任务查看执行详情。';
}
// Legacy Agent nodes can also have retrieval, condition or join settings.
function flowBuiltinLabel(node){
 if(node.type==='if')return '条件分支';
 if(node.type==='retrieval')return '知识检索';
 if(node.type==='merge')return '分支汇合';
 return '';
}
// The edge belongs to the downstream node. Index it once so every read-only
// view can name both a branch's destinations and the port feeding each input.
function flowRouteLabels(nodes){
 const names=new Map(nodes.map(n=>[n.id,n.name])),branches=new Map();
 for(const node of nodes){
  for(const [id,port] of Object.entries(node.input_ports||{})){
   if(!branches.has(id))branches.set(id,{true:[],false:[]});
   branches.get(id)[port].push(node.name||node.id);
  }
 }
 return {
  inputs(node){
   if(!node.depends_on.length)return '流程输入';
   const labels=node.depends_on.map(id=>{
    const port=node.input_ports?.[id];
    return (names.get(id)||id)+(port==='true'?' (True)':port==='false'?' (False)':'');
   });
   return labels.join('、')+(node.type==='if'?'':node.join==='any'?' · 任一上游成功后汇合':' · 全部上游成功后继续');
  },
  outputs(node,matched){
   const targets=branches.get(node.id),ports=typeof matched==='boolean'?[matched]:[true,false];
   return ports.map(port=>(port?'True':'False')+' → '+(targets?.[port].join('、')||'未连接')).join(' · ');
  }
 };
}
function flowNodeReview(node,nodes,routes,prefix){
 const branch=node.type==='if',builtin=flowBuiltinLabel(node);
 const summary=branch?'条件与去向':node.type==='retrieval'?'查询与输入':node.type==='merge'?'汇合方式与输入':'目标与输入';
 return `<details><summary id="${prefix}-node-${esc(node.id)}">${summary}</summary><p>${esc(node.name)}</p>
  ${builtin?'':`<p class="${prefix==='flow-start'?'flow-start-node-goal':'flow-proposal-goal'}">${esc(node.goal)}</p>`}
  <p class="field-help">输入：${esc(routes.inputs(node))}</p>
  ${node.join==='any'?'<p class="field-help">等待所有上游结束，被跳过的分支不创建任务。</p>':''}
  ${node.condition?`<p class="field-help">${esc(flowConditionText(node,nodes))}</p>`:''}
  ${branch?`<p class="field-help">${esc(routes.outputs(node))}</p>`:''}
  ${node.retrieval?`<p class="field-help">知识检索 · 最多 ${node.retrieval.top_k} 条 · ${esc(node.retrieval.query)}</p>`:''}
 </details>`;
}
function flowDirectoryBinding(node){
 const agent=(state.agents||[]).find(a=>a.id===node.agent_id);
 if(!agent)return `<p class="flow-node-binding is-unavailable">绑定的智能体已不可用：${esc(node.agent_id)}（v${node.agent_revision}）</p>`;
 const changed=agent.revision!==node.agent_revision,notice=agent.archived?' · 已归档':changed?` · 绑定 v${node.agent_revision}，当前 v${agent.revision}，需更新配置`:'';
 return `<p class="flow-node-binding ${agent.archived||changed?'is-unavailable':''}">智能体：${esc(agent.name)}${notice}</p>`;
}
function flowGraph(nodes,results={},drafts=[],directoryControl=null){
  const routes=flowRouteLabels(nodes);
  return `<ol class="flow-graph" aria-label="工作流节点与依赖">${nodes.map((n,index)=>{
    const result=Object.hasOwn(results,n.id)?results[n.id]:null,branch=n.type==='if',builtin=flowBuiltinLabel(n);
    const badge=builtin||(drafts.some(a=>a.id===n.agent_id)?'新智能体 · 待创建':'Agent v'+n.agent_revision);
    return `<li${directoryControl?` id="${directoryControl('step-'+index)}-detail" tabindex="-1"`:''}>
      <div class="mini-heading"><strong>${esc(n.name)}</strong>${result?flowPill(result.status):'<span class="pill">'+esc(badge)+'</span>'}</div>
      ${directoryControl&&!builtin?flowDirectoryBinding(n):''}${builtin?'':`<p>${esc(n.goal)}</p>`}
      <small>输入：${esc(routes.inputs(n))}</small>
      ${n.retrieval?`<p class="flow-config-summary">知识检索 · 最多 ${n.retrieval.top_k} 条 · ${esc(n.retrieval.query)}</p>`:''}
      ${n.condition?`<p class="flow-config-summary">${esc(flowConditionText(n,nodes))}</p>`:''}
      ${branch?`<p class="flow-config-summary">${esc(routes.outputs(n,result?.routing?.matched))}</p>`:''}
      ${n.join==='any'?'<p class="field-help">等待所有上游结束，被跳过的分支不创建任务。</p>':''}
      ${result?.status==='SKIPPED'?'<p class="field-help">未满足路由条件，未创建 Agent 任务。</p>':''}
      ${result?.checks?`<p class="flow-proof">独立验收 ${Object.values(result.checks).filter(c=>c.passed).length} / ${result.required_check_count} · 草稿 ${result.draft_count} 份</p>`:''}
      ${result?.run_id?`<p><a href="#/workbench/${esc(result.run_id)}">查看此节点的任务与证据</a></p>`:''}
      <details class="flow-node-identity"><summary>节点标识</summary><small class="mono">${esc(n.id)}${builtin?'':' · '+esc(n.agent_id)}</small></details></li>`;
  }).join('')}</ol>`;
}
function flowNeedsReview(workflow){return workflow.nodes.some(node=>!flowBuiltinLabel(node)&&!(state.agents||[]).some(agent=>!agent.archived&&agent.id===node.agent_id&&agent.revision===node.agent_revision));}
function flowPageHeader(available){
 return `<div class="page-head"><div><p class="eyebrow">AGENT WORKFLOWS</p><h1>工作流</h1><p>将知识检索、Agent 执行与结果验收连接成可恢复的流程。</p></div><div class="toolbar"><button class="button secondary" data-flow-history-open="all" aria-haspopup="dialog">${icon('clock')}执行历史</button>${available.length?`<button class="button secondary" id="flow-chat-new" data-flow-chat>${icon('file')}对话设计</button>`:''}<button class="button primary" data-flow-new>${icon('plus')}可视化创建</button></div></div>`;
}
function flowDirectoryState(){
 const scope=JSON.stringify([state.workspaceId,state.meta?.tenant,state.meta?.principal]);
 if(state.flowDirectory?.scope!==scope)state.flowDirectory={scope,search:'',status:'all',sort:'updated'};
 return state.flowDirectory;
}
function resetFlowDirectory(){Object.assign(flowDirectoryState(),{search:'',status:'all',sort:'updated'});}
let flowDirectoryRenderWait=null;
function deferFlowDirectoryRender(){
 const picker=state.view==='workflows'&&!state.selected&&(state.flowSection||'definitions')==='definitions'&&typeof pickerOpen!=='undefined'&&pickerOpen?.select.isConnected&&pickerOpen.select.closest('.flow-directory-filters')?pickerOpen:null;
 if(!picker){flowDirectoryRenderWait?.observer.disconnect();flowDirectoryRenderWait=null;return false;}
 if(flowDirectoryRenderWait?.popup!==picker.popup){
  flowDirectoryRenderWait?.observer.disconnect();
  const wait={popup:picker.popup,scope:flowDirectoryState().scope,route:state.routeVersion};flowDirectoryRenderWait=wait;
  wait.observer=new MutationObserver(()=>{
   if(!wait.popup.hidden)return;wait.observer.disconnect();if(flowDirectoryRenderWait!==wait)return;flowDirectoryRenderWait=null;
   if(state.view==='workflows'&&!state.selected&&(state.flowSection||'definitions')==='definitions'&&state.routeVersion===wait.route&&flowDirectoryState().scope===wait.scope)render();
  });
  wait.observer.observe(wait.popup,{attributes:true,attributeFilter:['hidden']});
 }
 return true;
}
function flowDirectoryItems(workflows){
 const h=flowDirectoryState(),query=h.search.trim().toLocaleLowerCase(),agents=new Map((state.agents||[]).map(agent=>[agent.id,agent.name]));
 return workflows.filter(w=>(h.status==='active'?!w.archived:h.status==='review'?!w.archived&&flowNeedsReview(w):h.status==='archived'?w.archived:true)&&(!query||[w.id,w.name,w.description,...w.nodes.flatMap(node=>[node.name,flowBuiltinLabel(node),node.agent_id,agents.get(node.agent_id)||''])].join(' ').toLocaleLowerCase().includes(query))).sort((a,b)=>h.sort==='name'?a.name.localeCompare(b.name,'zh-CN',{numeric:true,sensitivity:'base'})||a.id.localeCompare(b.id):(Number(b.updated_at)||0)-(Number(a.updated_at)||0)||a.id.localeCompare(b.id));
}
function flowDirectoryControl(id,part){return 'flow-control-'+id+'-'+part;}
function flowDirectoryDescription(w){
 const normalized=(w.description||'').replace(/\s+/g,' ').trim(),points=Array.from(normalized),preview=points.slice(0,160).join('')+(points.length>160?'…':'');
 return `<p class="flow-directory-description">${esc(preview||'未填写说明')}</p>`;
}
// Longest upstream path assigns each node its column, including when the
// definition stores branches out of order. Keep the source index for drill-in.
function flowDependencyPreview(workflow,control){
 const nodes=workflow.nodes,levels=new Map(),lanes=[];
 for(let pass=0;pass<nodes.length&&levels.size<nodes.length;pass++){
  for(const node of nodes){
   if(levels.has(node.id)||!node.depends_on.every(id=>levels.has(id)))continue;
   const level=Math.max(-1,...node.depends_on.map(id=>levels.get(id)))+1;
   levels.set(node.id,level);
  }
 }
 if(!nodes.length||levels.size!==nodes.length)return '';
 nodes.forEach((node,index)=>(lanes[levels.get(node.id)]??=[]).push({node,index}));
 const columns=lanes.length,rows=Math.max(...lanes.map(lane=>lane.length));
 const positions=new Map();
 lanes.forEach((lane,x)=>lane.forEach(({node},y)=>positions.set(node.id,{x:x*100,y:(y+.5)*rows*100/lane.length})));
 const paths=[];
 for(const node of nodes){
  const end=positions.get(node.id);
  for(const id of node.depends_on){
   const port=node.input_ports?.[id],offset=port==='true'?-12:port==='false'?12:0;
   const start=positions.get(id),x=start.x+89,y=start.y+offset,tx=end.x+11,ty=end.y;
   const path=tx-x<100?`M${x} ${y} C${x+12} ${y} ${tx-12} ${ty} ${tx} ${ty}`:
    `M${x} ${y} Q${x+8} ${y} ${x+8} ${y-10} V8 H${tx-8} V${ty-10} Q${tx-8} ${ty} ${tx} ${ty}`;
   paths.push(`<path d="${path}" vector-effect="non-scaling-stroke"/>`);
  }
 }
 const agents=new Map((state.agents||[]).map(agent=>[agent.id,agent]));
 const step=({node,index})=>{
  const agent=agents.get(node.agent_id),stale=!flowBuiltinLabel(node)&&!workflow.archived&&(!agent||agent.archived||agent.revision!==node.agent_revision);
  const symbol=stale?'alert':node.condition?'flow':node.retrieval?'book':node.type==='merge'?'layers':'agent';
  const ports=new Set(Object.values(node.input_ports||{}));
  const route=ports.size===1?(ports.has('true')?'True · ':'False · '):'';
  const hint=route+(stale?'需更新配置':node.condition?'条件分支':node.retrieval?'知识检索':flowBuiltinLabel(node)||agent?.name||'智能体');
  return `<button type="button" id="${control('step-'+index)}" class="flow-preview-step" data-flow-step-index="${index}" data-symbol="${symbol}" data-incoming="${node.depends_on.length>0}" title="查看节点 · ${esc(node.name)}" aria-label="查看节点 ${index+1}，${esc(node.name)}，${esc(hint)}">
   ${icon(symbol)}<span><strong>${esc(node.name)}</strong><small>${esc(hint)}</small></span>
  </button>`;
 };
 return `<div class="flow-preview" role="group" aria-label="节点依赖图，选择节点查看详情">
  <div class="flow-preview-track">
   <svg viewBox="0 0 ${columns*100} ${rows*100}" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${paths.join('')}</svg>
   ${lanes.map(lane=>`<div class="flow-preview-lane">${lane.map(step).join('')}</div>`).join('')}
  </div>
 </div>`;
}
// Focus restoration after a background refresh uses preventScroll. Reveal
// the focused node inside its own graph without moving the whole directory.
document.addEventListener('focusin',event=>{
 const node=event.target.closest('.flow-preview-step');
 if(!node)return;
 const graph=node.closest('.flow-preview'),box=graph.getBoundingClientRect(),target=node.getBoundingClientRect();
 const right=box.left+graph.clientWidth,bottom=box.top+graph.clientHeight;
 if(target.right>right-8)graph.scrollLeft+=target.right-right+8;
 else if(target.left<box.left+8)graph.scrollLeft+=target.left-box.left-8;
 if(target.bottom>bottom-8)graph.scrollTop+=target.bottom-bottom+8;
 else if(target.top<box.top+8)graph.scrollTop+=target.top-box.top-8;
});
document.addEventListener('click',event=>{
 const trigger=event.target.closest('[data-flow-step-index]');
 if(!trigger)return;
 const details=trigger.closest('.flow-directory-card').querySelector('.flow-card-details');
 const node=details.querySelectorAll('.flow-graph>li')[Number(trigger.dataset.flowStepIndex)];
 if(!node)return;
 details.open=true;
 node.focus({preventScroll:true});
 node.scrollIntoView({block:'center',behavior:'instant'});
});
function flowFirstDiagram(){
 const tile=(x,y,symbol,tone)=>`<g transform="translate(${x} ${y})">
  <rect x="-34" y="-28" width="68" height="68" rx="19" fill="var(--feature-line)"/>
  <rect x="-34" y="-34" width="68" height="68" rx="19" fill="var(--surface)" stroke="var(--feature-line)" stroke-width="2"/>
  <rect x="-23" y="-23" width="46" height="46" rx="12" fill="var(--${tone}-soft)"/>
  <path d="${paths[symbol]}" fill="none" stroke="var(--${tone})" stroke-width="1.7" transform="translate(-15 -15) scale(1.25)"/>
 </g>`;
 return `<svg class="workspace-diagram flow-first-diagram" viewBox="0 0 380 202" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round">
  <g fill="none" stroke="var(--illustration)" stroke-width="2.5">
   <path d="M84 100H112C144 100 108 45 159 45M84 100H112C144 100 108 157 159 157M219 45C272 45 236 100 268 100H296M219 157C272 157 236 100 268 100H296"/>
   <circle cx="112" cy="100" r="6" fill="var(--surface)"/><circle cx="268" cy="100" r="6" fill="var(--surface)"/>
  </g>
  ${tile(52,100,'file','blue')}${tile(190,45,'agent','blue')}${tile(190,157,'book','progress')}${tile(328,100,'check','green')}
 </svg>`;
}
function flowDefinitionCard(w){
 const review=!w.archived&&flowNeedsReview(w),control=part=>esc(flowDirectoryControl(w.id,part)),id=esc(w.id),name=esc(w.name);
 return `<article class="panel flow-card flow-directory-card" id="flow-definition-${id}" tabindex="-1" aria-labelledby="${control('title')}">
 <div class="mini-heading"><h2 id="${control('title')}" title="${name}">${name}</h2><span class="pill ${review?'warn':''}">${w.archived?'已归档':review?'需更新配置':'可用'}</span></div>
 ${flowDirectoryDescription(w)}<div class="flow-card-summary"><span>v${w.revision}</span><span>${w.nodes.length} 个节点</span>${w.nodes.some(n=>n.retrieval)?`<span>${w.nodes.filter(n=>n.retrieval).length} 个知识检索</span>`:''}${w.nodes.some(n=>n.condition)?`<span>${w.nodes.filter(n=>n.condition).length} 个条件分支</span>`:''}${w.nodes.some(n=>n.type==='merge')?`<span>${w.nodes.filter(n=>n.type==='merge').length} 个分支汇合</span>`:''}${w.updated_at?`<span>更新于 ${time(w.updated_at)}</span>`:''}</div>
 ${flowDependencyPreview(w,control)}
 ${review?'<p class="field-help flow-directory-review">节点绑定的智能体版本已更新或停用，展开可核对具体节点。</p>':''}
 <div class="flow-directory-footer"><details class="flow-card-details" data-key="flow-definition-${id}"><summary id="${control('nodes')}">查看说明与节点</summary>
 <div class="flow-definition-info"><h3>流程名称</h3><p class="flow-definition-name">${name}</p><h3>完整说明</h3><p class="flow-definition-copy">${esc(w.description||'未填写说明')}</p><h3>节点与路由</h3>${flowGraph(w.nodes,{},[],control)}</div></details>
 <div class="agent-card-actions">${w.archived?'':review?`<button id="${control('edit')}" class="button primary" data-edit-flow="${id}" aria-label="更新 ${name} 的执行配置">更新执行配置</button>`:`<button id="${control('start')}" class="button primary" data-start-flow="${id}" aria-label="运行 ${name}">运行工作流</button><button id="${control('edit')}" class="button secondary" data-edit-flow="${id}" aria-label="编辑 ${name}">编辑流程</button>`}<button id="${control('archive')}" class="${w.archived?'button primary':'text-button'}" data-archive-flow="${id}" aria-label="${w.archived?'恢复使用':'归档'} ${name}">${w.archived?'恢复使用':'归档'}</button></div></div></article>`;
}
function flowDefinitions(data,available){
 const h=flowDirectoryState(),items=flowDirectoryItems(data.workflows),filtered=h.search.trim()||h.status!=='all';
 const review=data.workflows.filter(w=>!w.archived&&flowNeedsReview(w)).length;
 const filters=`<div class="flow-directory-filters" role="search" aria-label="查找工作流"><label for="flow-directory-search">搜索工作流<input id="flow-directory-search" type="search" maxlength="2000" placeholder="名称、说明、节点或智能体" value="${esc(h.search)}"></label><label for="flow-directory-status">流程状态<select id="flow-directory-status">${[['all','全部流程'],['active','未归档'],['review','需更新配置'],['archived','已归档']].map(([value,label])=>`<option value="${value}" ${h.status===value?'selected':''}>${label}</option>`).join('')}</select></label><label for="flow-directory-sort">排序<select id="flow-directory-sort">${[['updated','最近更新'],['name','名称']].map(([value,label])=>`<option value="${value}" ${h.sort===value?'selected':''}>${label}</option>`).join('')}</select></label>${filtered?'<button type="button" class="text-button" data-flow-directory-clear>清除筛选</button>':''}</div><div class="flow-directory-results"><p class="flow-directory-count" role="status">显示 ${items.length} / ${data.workflows.length} 个流程</p>
 ${review||h.status==='review'?`<button type="button" id="flow-review-filter" class="text-button" aria-pressed="${h.status==='review'}">${icon('sliders')}仅看需更新配置的流程 · ${review}</button>`:''}</div>`;
 const empty=filtered?'<section class="panel empty flow-empty-state"><h2>没有匹配的流程</h2><p>试试其他关键词，或清除使用状态筛选。</p><button type="button" class="button secondary" data-flow-directory-clear>清除筛选</button></section>':`<section class="panel empty flow-empty-state flow-first-use"><div><h2>从画布开始编排工作流</h2><p>知识检索、条件分支和分支汇合可以独立运行。${available.length?'还可以接入智能体，或通过对话设计流程。':'需要智能体时，可以在画布中创建。'}</p><div class="toolbar"><button class="button secondary" data-flow-new>创建第一个工作流</button>${available.length?'<button class="button secondary" id="flow-chat-empty" data-flow-chat>通过对话设计</button>':''}</div></div>${flowFirstDiagram()}</section>`;
 return `${data.workflows.length||filtered?filters:''}<section class="workflow-catalog" aria-label="工作流目录">${items.map(flowDefinitionCard).join('')||empty}</section>${state.flowChats?.length?`<details class="panel registry-skill flow-conversations" data-key="workflow-design-conversations"><summary>设计对话 <span class="pill">${(state.flowChats||[]).length}</span></summary>${(state.flowChats||[]).map(c=>`<button class="flow-run-row" id="flow-chat-link-${esc(c.id)}" data-open-flow-chat="${esc(c.id)}" aria-label="继续设计对话：${esc(c.preview)}"><span><strong>${esc(c.preview)}</strong><small>${runtimeLabel(c.runtime)} · ${time(c.updated_at)}</small></span><span>继续对话 ${icon('arrow')}</span></button>`).join('')}</details>`:''}`;
}
function updateFlowDirectory(field,value){
 const h=flowDirectoryState();if(h[field]===value)return;h[field]=value;render();
}
function captureFlowDirectoryFocus(){
 const trigger=document.activeElement,card=trigger?.closest?.('.flow-directory-card');
 return state.view==='workflows'&&!state.selected&&trigger?.id&&(card||trigger.hasAttribute('data-flow-start-resume'))?{id:trigger.id,card:card?.id,section:state.flowSection||'definitions',scope:flowDirectoryState().scope,route:state.routeVersion,hash:location.hash}:null;
}
function rememberFlowDirectoryDialog(id){$('#'+id).flowDirectoryReturn=captureFlowDirectoryFocus();}
function restoreFlowDirectoryDialog(dialog){
 if(dialog.open)return;
 const saved=dialog.flowDirectoryReturn;dialog.flowDirectoryReturn=null;restoreFlowDirectoryFocus(saved,dialog);
}
function restoreFlowDirectoryFocus(saved,dialog=null){
 if(!saved)return;
 queueMicrotask(()=>{
  if(dialog?.open||state.view!=='workflows'||state.selected||(state.flowSection||'definitions')!==(saved.section||'definitions')||saved.scope!==flowDirectoryState().scope||saved.route!==state.routeVersion||saved.hash!==location.hash||$$('dialog[open]').length)return;
  const active=document.activeElement;if(active!==document.body&&active!==$('#content')&&active?.id!==saved.id&&!dialog?.contains(active))return;
  const original=document.getElementById(saved.id),target=original&&!original.disabled?original:document.getElementById(saved.card)||(saved.section==='runs'?$('#flow-runs-heading'):$('#flow-directory-search'));
  if(!target?.getClientRects().length)return;target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',behavior:'instant'});
 });
}
document.addEventListener('input',event=>{if(event.target.id==='flow-directory-search'&&!event.isComposing)updateFlowDirectory('search',event.target.value);});
document.addEventListener('compositionend',event=>{if(event.target.id==='flow-directory-search')updateFlowDirectory('search',event.target.value);});
document.addEventListener('change',event=>{if(event.target.id==='flow-directory-status')updateFlowDirectory('status',event.target.value);if(event.target.id==='flow-directory-sort')updateFlowDirectory('sort',event.target.value);});
document.addEventListener('click',event=>{if(event.target.closest('[data-flow-directory-clear]')){Object.assign(flowDirectoryState(),{search:'',status:'all'});render();$('#flow-directory-search')?.focus();}});
for(const id of ['flow-editor-dialog','flow-start-dialog'])$('#'+id).addEventListener('close',()=>restoreFlowDirectoryDialog($('#'+id)));
function flowRunDirectory(data){
 const h=flowHistory(),page=h.data,rows=page?.runs||[];
 return `<section class="panel registry-skill" id="flow-run-directory" aria-labelledby="flow-section-runs"><div class="panel-heading"><div><h2 id="flow-runs-heading" tabindex="-1">运行记录</h2><small>每次运行保留独立的流程与 Agent 版本快照</small></div><span class="pill">${page?.total??'—'} 次</span></div>${flowHistoryControls(h)}<nav class="flow-history-pagination" id="flow-history-navigation" aria-label="工作流运行分页"><span>第 ${h.stack.length+1} 页</span><div class="flow-history-page-actions"><button type="button" id="flow-history-prev" class="button secondary" data-flow-history-page="prev" aria-controls="flow-run-rows" ${h.pending&&!page||!h.stack.length?'disabled':''}>上一页</button><button type="button" id="flow-history-next" class="button secondary" data-flow-history-page="next" aria-controls="flow-run-rows" ${h.pending&&!page||!page?.has_more?'disabled':''}>下一页</button></div></nav><div id="flow-run-rows" aria-busy="${h.pending}">${rows.map(r=>{const status=flowDisplayStatus(r);return `<a id="${flowRunLinkId(r.id)}" href="#/workflows/${encodeURIComponent(r.id)}" class="flow-run-row ${state.flowDetail?.run?.id===r.id?'selected':''}" data-select-flow-run="${esc(r.id)}" ${state.flowDetail?.run?.id===r.id?'aria-current="true"':''} aria-label="查看 ${esc(r.name)} 的运行，${esc(flowLabels[status]||status)}"><span><strong>${esc(r.name)}</strong><small>${time(r.created_at)}</small></span>${flowPill(status)}</a>`;}).join('')||flowHistoryEmpty(h)}</div></section>`;
}
function flowsPage(){
  const data=state.flows||{workflows:[],runs:[]},available=(state.agents||[]).filter(a=>!a.archived),section=state.flowSection||'definitions';
  if(state.selected&&state.flowDetail)return `${flowPageHeader(available)}${typeof flowStartNotice==='function'?flowStartNotice():''}${typeof flowChatRequestNotice==='function'?flowChatRequestNotice():''}<a class="agent-back-link" href="#/workflows" data-flow-section="runs">${icon('arrow')}返回工作流运行记录</a>${flowRunDetail(state.flowDetail)}`;
  const waiting=flowHistory().data?.attention_count||0;
  return `${flowPageHeader(available)}${typeof flowStartNotice==='function'?flowStartNotice():''}${typeof flowChatRequestNotice==='function'?flowChatRequestNotice():''}${flowMutationFeedback()}${typeof flowDraftNotice==='function'?flowDraftNotice():''}${waiting?`<div class="flow-overview"><span class="pill warn">${waiting} 次运行需要处理</span><span class="field-help">查看等待授权、材料、恢复或核对的运行。</span><button type="button" class="text-button" data-flow-history-attention>查看待处理运行</button></div>`:''}
   <nav class="content-tabs segmented-control" role="tablist" aria-label="工作流视图">
    <button type="button" role="tab" id="flow-section-definitions" aria-controls="flow-definition-panel" aria-selected="${section==='definitions'}" class="button" tabindex="${section==='definitions'?'0':'-1'}" data-flow-section="definitions">流程定义 <small>${data.workflows.length}</small></button>
    <button type="button" role="tab" id="flow-section-runs" aria-controls="flow-run-panel" aria-selected="${section==='runs'}" class="button" tabindex="${section==='runs'?'0':'-1'}" data-flow-section="runs">运行记录 <small>${flowHistory().data?.total??'—'}</small></button>
   </nav>
   <div id="flow-definition-panel" role="tabpanel" aria-labelledby="flow-section-definitions" ${section==='definitions'?'':'hidden'}>
    ${section==='definitions'?'<div id="flow-definition-directory">'+flowDefinitions(data,available)+'</div>':''}
   </div>
   <div id="flow-run-panel" role="tabpanel" aria-labelledby="flow-section-runs" ${section==='runs'?'':'hidden'}>
    ${section==='runs'?flowRunDirectory(data):''}
   </div>`;
}
function flowRunProgress(nodes,results,detail){
 const counts=new Map();
 for(const node of nodes){const status=results[node.id]?.status||'PENDING';counts.set(status,(counts.get(status)||0)+1);}
 const terminal=['SUCCEEDED','FAILED','NEEDS_REVIEW','CANCELLED','EXPIRED'].includes(detail.run.status);
 return `<div class="flow-run-progress" id="flow-run-progress" tabindex="-1"><div role="status" aria-atomic="true"><strong>共 ${nodes.length} 个节点</strong><div class="flow-run-counts">${[...counts].map(([status,count])=>`<span>${status==='PENDING'&&terminal?'未执行':esc(flowLabels[status]||status)} ${count}</span>`).join('')}</div><p class="field-help">${esc(flowExecutionHelp(detail))}</p></div></div>`;
}
function flowRunBinding(node,result,profile,routes){
 const builtin=flowBuiltinLabel(node);
 if(!builtin)return (profile?.name?'智能体：'+profile.name:'智能体编号：'+node.agent_id)+' · 配置 v'+node.agent_revision+(node.depends_on.length?' · '+node.depends_on.length+' 个上游节点':' · 入口节点');
 const matched=result.routing?.matched;
 if(node.type==='if'&&typeof matched==='boolean')return builtin+' · '+routes.outputs(node,matched);
 const count=result.output?.count;
 if(!Number.isInteger(count))return builtin;
 return builtin+' · '+(node.type==='retrieval'?'命中 '+count+' 条':'汇合 '+count+' 个结果');
}
// Use the values actually returned by the run, without re-evaluating templates.
function flowRunOutput(node,result){
 const output=result.output;
 if(!output||typeof output.content!=='string')return '';
 const content=output.content||(node.type==='retrieval'&&output.count===0?'未检索到匹配资料。':'输出正文为空。');
 return `<h4>输出正文</h4><p class="flow-run-output">${esc(content)}</p>`;
}
function flowRunNodeList(run,nodes,results){
 const routes=flowRouteLabels(nodes),terminal=['SUCCEEDED','FAILED','NEEDS_REVIEW','CANCELLED','EXPIRED'].includes(run.status);
 return `<ol class="flow-run-nodes" aria-label="节点执行进度">${nodes.map((node,index)=>{
  const result=results[node.id]||{},status=result.status||'PENDING',profile=run.snapshot.profiles?.[node.id],key=esc(run.id+'-'+node.id);
  const branch=node.type==='if',builtin=flowBuiltinLabel(node),binding=flowRunBinding(node,result,profile,routes);
  const summary=branch?'条件与去向':builtin?'输出与配置':'目标、配置与路由';
  const unavailable=result.output_unavailable?'<p class="field-help">上游知识来源已失效或不可访问，相关输出已隐藏。</p>':'';
  const actual=result.routing?.condition;
  return `<li id="flow-node-${key}"><div class="flow-run-node-heading"><span class="flow-run-node-number" aria-hidden="true">${index+1}</span><h3>${esc(node.name)}</h3>${status==='PENDING'&&terminal?'<span class="pill">未执行</span>':flowPill(status)}</div>
   <p class="flow-run-node-meta">${esc(binding)}</p>
   ${result.checks?`<p class="flow-run-node-meta">独立验收 ${Object.values(result.checks).filter(c=>c.passed).length} / ${result.required_check_count} · 草稿 ${result.draft_count} 份</p>`:''}
   <div class="flow-run-node-actions">${result.run_id?`<a id="flow-node-task-${key}" class="button secondary" href="#/workbench/${encodeURIComponent(result.run_id)}">${status==='SUCCEEDED'?'查看节点结果':'打开节点任务'}</a>`:''}
   <details class="flow-run-node-details" data-key="flow-node-info-${key}"><summary id="flow-node-info-${key}">${summary}</summary>
    <h4>节点名称</h4><p>${esc(node.name)}</p>${unavailable}${builtin?flowRunOutput(node,result):`<h4>执行目标</h4><p class="flow-run-node-goal">${esc(node.goal)}</p>`}
    ${typeof result.resolved_goal==='string'?`<h4>实际执行目标</h4><p class="flow-run-resolved-goal">${esc(result.resolved_goal)}</p>`:''}
    <h4>输入与路由</h4><p>${esc(routes.inputs(node))}</p>
    ${node.condition?`<p>${esc(flowConditionText(node,nodes))}</p>`:''}${node.retrieval?`<p>知识检索 · 最多 ${node.retrieval.top_k} 条 · ${esc(node.retrieval.query)}</p>`:''}
    ${typeof result.resolved_query==='string'?`<h4>实际检索词</h4><p class="flow-run-resolved-query">${esc(result.resolved_query)}</p>`:''}
    ${actual&&actual.value!==node.condition?.value?`<h4>实际比较值</h4><p class="flow-run-resolved-value">${esc(actual.value)}</p>`:''}
    ${branch?`<p>${esc(routes.outputs(node))}</p>`:''}
    ${status==='SKIPPED'?`<p class="field-help">${builtin?'上游路径未命中，已跳过此节点。':'未满足路由条件，未创建节点任务。'}</p>`:''}
    <p class="flow-run-node-identifiers">节点编号：${esc(node.id)}${builtin?'':'<br>智能体编号：'+esc(node.agent_id)}${profile?.runtime?'<br>执行方式：'+esc(agentRuntimeLabel(profile.runtime)):''}</p>
   </details></div></li>`;
 }).join('')}</ol>`;
}
function flowRunAttention(run,nodes,results){
 if(!['WAITING_INPUT','FAILED','NEEDS_REVIEW','EXPIRED'].includes(run.status))return '';
 const pending=nodes.filter(node=>results[node.id]?.run_id&&!['SUCCEEDED','SKIPPED'].includes(results[node.id].status));
 return pending.length?`<section class="flow-run-attention" aria-label="需要处理的节点"><h3>查看需要处理的节点</h3>${pending.map(node=>`<a class="text-button" href="#/workbench/${encodeURIComponent(results[node.id].run_id)}">${esc(node.name)} · 打开节点任务</a>`).join('')}</section>`:'';
}
function flowRunDetail(d){
  const r=d.run,done=['SUCCEEDED','FAILED','NEEDS_REVIEW','CANCELLED','EXPIRED'].includes(r.status),queued=d.queue?.state==='QUEUED',busy=d.job?.active||r.lease_active||queued,nodes=r.snapshot.definition.nodes,error=d.queue?.error||r.last_error,authorized=d.queue?.reason==='grant';
  const results=Object.fromEntries(Object.entries(r.nodes).map(([id,n])=>[id,{...d.children[id],...n}]));
  for(const [id,item] of Object.entries(results))if(authorized&&item.status==='WAITING_AUTH'&&d.children[id]?.pending)item.status=d.queue.state==='ERROR'?'QUEUE_ERROR':d.queue.state==='RUNNING'?'RUNNING':'QUEUED';
  return `<section class="panel registry-skill" id="flow-run-detail" aria-labelledby="flow-run-title"><div class="panel-heading"><div><h2 id="flow-run-title">${esc(r.name)}</h2><small>${time(r.created_at)}</small></div><div class="toolbar">${flowPill(flowDisplayStatus(r,d.queue))}<button class="button secondary" data-flow-history-open="formal" data-replay-id="${esc(r.id)}" data-workflow-id="${esc(r.workflow_id)}">${icon('clock')}画布回放</button>${!done?`<button class="button secondary" id="flow-control-resume" data-resume-flow="${esc(r.id)}" ${busy||flowControlBlocked(r.id,'resume')?'disabled':''}>${r.cancel_requested?(busy?'正在取消…':'重试取消'):queued?'正在排队…':busy?'正在执行…':'继续 / 恢复'}</button><button class="text-button" id="flow-control-cancel" data-cancel-flow="${esc(r.id)}" ${r.cancel_requested||flowControlBlocked(r.id,'cancel')?'disabled':''}>${r.cancel_requested?'正在取消…':'取消运行'}</button>`:''}</div></div>${flowRunProgress(nodes,results,d)}${flowControlFeedback(r.id)}${error?`<p class="inline-error" role="status">${esc(error)}</p>`:''}${Object.entries(d.children).filter(([id,c])=>r.nodes[id]?.status==='WAITING_AUTH'&&c.pending).map(([id,c])=>`<section class="flow-auth" aria-labelledby="flow-auth-title-${esc(id)}"><h3 id="flow-auth-title-${esc(id)}">${esc(nodes.find(n=>n.id===id)?.name||id)} ${r.cancel_requested?'取消请求已保存':authorized?'授权请求已保存':'等待写入授权'}</h3><p class="field-help">${r.cancel_requested?'取消请求已保存，当前不接受新授权。':authorized?'已保存对下方提案的授权请求。':'仅授权下方具体提案。'}项目 ${esc(r.project_id)} · 变更 ${esc(r.change_id)} · test 环境</p><details data-key="flow-proposal-${esc(r.id)}-${esc(id)}-${esc(c.proposal_token||'')}"><summary id="flow-proposal-${esc(id)}">审查写入提案与参数</summary><pre tabindex="0" aria-label="当前待授权提案">${json(c.pending)}</pre></details><button id="flow-grant-${esc(id)}" class="button primary" data-proposal-token="${esc(c.proposal_token||'')}" data-grant-flow="${esc(r.id)}" data-node="${esc(id)}" ${busy||authorized||r.cancel_requested||done||!c.proposal_token||flowControlBlocked(r.id,'grant')||flowGrantBlocked(r.id,id)?'disabled':''}>${r.cancel_requested?'授权已停用':authorized?'授权已保存':'授权此提案并继续'}</button>${flowGrantFeedback(r.id,id)}</section>`).join('')}${flowRunAttention(r,nodes,results)}${flowRunNodeList(r,nodes,results)}<details class="evidence-card" data-key="flow-audit-${esc(r.id)}"><summary id="flow-audit-summary-${esc(r.id)}">流程快照、输入与审计证据</summary><pre tabindex="0" aria-label="工作流完整审计证据">${json({run_id:r.id,snapshot_hash:r.snapshot_hash,nodes:r.nodes,children:d.children,events:d.events})}</pre></details></section>`;
}
function openFlowEditor(w=null){openVisualFlowEditor(w);}
function flowInlineError(id,error){const box=$(id);box.textContent=error.message||String(error);if(id==='#flow-editor-error'&&$('[aria-invalid="true"]',$('#flow-inspector')))box.insertAdjacentHTML('beforeend',' <button type="button" class="text-button" data-flow-focus-invalid>前往需修改的字段</button>');box.hidden=false;box.tabIndex=-1;box.focus({preventScroll:true});box.scrollIntoView({block:'nearest'});}
function flowButtonBusy(button,label){const content=button.innerHTML;button.disabled=true;button.setAttribute('aria-busy','true');button.textContent=label;return ()=>{button.disabled=false;button.removeAttribute('aria-busy');button.innerHTML=content;};}
function flowChatIntroduction(){
  const active=(state.agents||[]).filter(a=>!a.archived),designer=active.find(a=>a.id===$('#flow-chat-agent').value),live=designer&&designer.runtime!=='mock';
  const qa=active.find(a=>a.definition?.domain_pack_ref==='knowledge-answer@1.0.0'),writer=active.find(a=>a.definition?.domain_pack_ref==='change-assessment@2.0.0'),first=qa||designer||active[0],second=(writer?.id!==first?.id?writer:null)||active.find(a=>a.id!==first?.id),examples=[];
  if(first&&second){examples.push({label:qa&&writer?'知识检索 → 变更评估':'按顺序协作',message:`先让「${first.name}」完成其岗位负责的模拟任务，再让「${second.name}」结合上游结果完成其岗位目标。`});}
  if(live&&writer){const reviewer=qa||active.find(a=>a.id!==writer.id)||writer;examples.push({label:'风险分支与复核',message:`先让「${writer.name}」评估模拟变更。根据其已验收结果的风险等级分支：高风险由「${reviewer.name}」复核，其他情况由「${writer.name}」汇总；最后汇合已完成的分支。请只引用当前空间可用的 Agent。`});}
  else if(first){const target=writer||first;examples.push({label:examples.length?'从一个节点开始':'使用 '+target.name,message:`先让「${target.name}」完成其岗位负责的模拟任务。`});}
  if(first)examples.unshift({label:'自主创建执行智能体',message:'新建「资料分析员」负责分析输入并整理要点；再新建「报告撰写员」负责结合上游结果形成报告。'});
  return `<div class="flow-chat-intro"><span class="flow-chat-intro-mark" aria-hidden="true">${icon('flow')}</span><h3>${live?'描述目标，Agent 帮你编排':'选择 Agent，说明执行顺序'}</h3><p class="field-help">${live?'说明目标、需要的知识与分支条件。缺少执行者时，Agent 可设计专用智能体，保存流程时一起创建。':'离线设计按当前空间的 Agent 名称识别节点，支持“先…再…”顺序、改名和倒序。也支持“新建「名称」负责目标；再新建「名称」负责目标”。分支条件可在画布中设置。'}</p><div class="flow-chat-starters">${examples.map(example=>`<button type="button" class="button secondary" data-flow-chat-example="${esc(example.message)}">${esc(example.label)}</button>`).join('')}</div></div>`;
}
function updateFlowChatRuntime(){
  const a=(state.agents||[]).find(a=>a.id===$('#flow-chat-agent').value),live=a?.runtime!=='mock';
  $('#flow-chat-runtime').textContent=live?'使用该智能体的模型设计流程，发送前请确认下方信息使用许可。':'离线设计：按 Agent 名称和先后顺序组织流程，可继续要求改名或调整顺序。';
  $('#flow-chat-consent-label').hidden=!live;$('#flow-chat-consent').required=live;$('#flow-chat-send').disabled=!a||a.archived;
  if(!a||a.archived)$('#flow-chat-runtime').textContent='原 Agent 已不可用，此对话可查看历史与审查提案。创建新对话可选择其他 Agent。';
  if(!state.flowChat&&!state.flowChatLoading)$('#flow-chat-history').innerHTML=flowChatIntroduction();
  if(typeof renderFlowChatRequest==='function')renderFlowChatRequest();
}
function flowDraftProposalSummary(proposal){
  const drafts=proposal.agent_drafts||[];if(!drafts.length)return '';
  return `<details class="flow-draft-summary"><summary>审查 ${drafts.length} 个新智能体 · 保存时创建</summary>${drafts.map(d=>`<article><h4>${esc(d.name)}</h4><p>${esc(d.description)}</p><p class="field-help">模型设置来源：${esc((state.agents||[]).find(a=>a.id===d.source_agent_id)?.name||'项目默认运行时')}</p><details><summary>执行指令</summary><p class="flow-agent-prompt">${esc(d.prompt)}</p></details></article>`).join('')}</details>`;
}
function flowChatProposalNodes(proposal){
 const routes=flowRouteLabels(proposal.nodes);
 return `<ol class="flow-proposal-nodes" aria-label="提案执行节点">${proposal.nodes.map((node,index)=>{
  const draft=proposal.agent_drafts?.find(d=>d.id===node.agent_id),agent=draft||(state.agents||[]).find(a=>a.id===node.agent_id);
  const binding=flowBuiltinLabel(node)||((agent?.name||node.agent_id)+' · '+(draft?'保存时创建':'配置 v'+node.agent_revision));
  return `<li><h4>${index+1}. ${esc(node.name)}</h4><p class="flow-proposal-binding">${esc(binding)}</p>${flowNodeReview(node,proposal.nodes,routes,'flow-proposal')}</li>`;
 }).join('')}</ol>`;
}
function showFlowChat(chat){
  const previous=state.flowChat,region=$('#flow-chat-reading'),same=previous?.id===chat.id,append=same&&previous.messages.length<=chat.messages.length&&previous.messages.every((m,i)=>m.role===chat.messages[i].role&&m.text===chat.messages[i].text),follow=!same||region.scrollHeight-region.scrollTop-region.clientHeight<40,top=region.scrollTop;
  state.flowChat=chat;$('#flow-chat-agent').disabled=true;if(!same)$('#flow-chat-settings').open=false;
  const history=$('#flow-chat-history'),message=(m,index)=>`<article class="chat-message ${m.role}" data-flow-message="${index}"><span class="flow-message-avatar" aria-hidden="true">${m.role==='user'?'你':icon('agent')}</span><div><strong>${m.role==='user'?'你':esc((state.agents||[]).find(a=>a.id===chat.agent_id)?.name||'设计智能体')}</strong><p>${esc(m.text)}</p></div></article>`;
  if(append)history.insertAdjacentHTML('beforeend',chat.messages.slice(previous.messages.length).map((m,i)=>message(m,previous.messages.length+i)).join(''));else history.innerHTML=chat.messages.map(message).join('')||flowChatIntroduction();
  if(!same||JSON.stringify(previous.proposal)!==JSON.stringify(chat.proposal))$('#flow-chat-proposal').innerHTML=chat.proposal?`<div class="flow-chat-proposal-content"><div class="panel-heading"><div><p class="eyebrow">流程提案 · 尚未保存为工作流</p><h3>${esc(chat.proposal.name)}</h3></div></div><details class="flow-proposal-description"><summary id="flow-proposal-description-toggle">完整说明</summary><p>${esc(chat.proposal.description||'打开可视化画布，检查节点职责、知识检索和分支条件。')}</p></details>${flowChatProposalNodes(chat.proposal)}${flowDraftProposalSummary(chat.proposal)}</div><footer class="flow-chat-proposal-actions"><button type="button" id="flow-chat-adopt" class="button primary" data-adopt-flow>在画布中审查与编辑</button><p class="field-help">审查后保存，运行时再确认输入与权限。</p></footer>`:'';
  flowChatUpdateLayout();region.scrollTop=follow?region.scrollHeight:top;$('#flow-chat-latest').hidden=follow||!append||chat.messages.length===previous.messages.length;
}
function flowStartReadiness(workflow,agents,hub,hubError){
 const items=[],seen=new Set();
 for(const agent of agents){
  if(!agent||seen.has(agent.id))continue;seen.add(agent.id);
  const provider=state.runtimeConfig?.providers.find(p=>p.id===agent.runtime);
  if(!provider?.installed)items.push({status:'error',text:agent.name+' 的运行时不可用，请先完成本机配置。'});
  if(agent.runtime!=='mock'){if(!agent.model)items.push({status:'error',text:agent.name+' 尚未配置模型。'});items.push({status:'pending',text:agent.name+' 的账号与模型权限将在执行时确认。'});}
  const missing=(agent.definition?.native_read_refs||[]).some(ref=>!state.meta?.capability_contracts?.[ref]);if(missing)items.push({status:'error',text:agent.name+' 的受控读取能力需要更新。'});
 }
 if(workflow.nodes.some(n=>n.type==='retrieval')){
  items.push({status:'pass',text:'知识检索只读取当前空间可见的已发布资料。无命中时返回 0 条结果，流程继续。'});
 }
 if(workflow.nodes.some(n=>n.retrieval&&!flowBuiltinLabel(n))){
  if(hubError)items.push({status:'error',text:'无法核对知识来源：'+hubError});
  else{
   const now=Date.now()/1000,assets=hub?.knowledge||[],available=assets.filter(a=>a.status==='PUBLISHED'&&(a.effective_at||0)<=now&&(a.effective_until||Infinity)>now);
   items.push(available.length?{status:'pass',text:available.length+' 份当前有效知识可供检索，实际结果按查询词匹配。'}:{status:'error',text:'流程包含知识检索，但当前空间没有可用的已发布资料。'});
  }
 }
 if(!items.some(item=>item.status==='error'))items.unshift({status:'pass',text:'节点配置已就绪，执行时会保存每个节点的结果和来源。'});
 return {ready:!items.some(item=>item.status==='error'),markup:`<section class="flow-start-readiness"><h4>运行准备检查</h4><ul class="readiness-list">${items.map(item=>`<li class="${item.status}">${icon(item.status==='pass'?'check':item.status==='error'?'alert':'clock')}<span>${esc(item.text)}</span></li>`).join('')}</ul></section>`};
}
function flowUsesBusinessTools(agents){return agents.some(a=>a&&!a.definition||(a?.definition?.capability_refs||[]).some(ref=>state.meta?.capability_contracts?.[ref]?.effect==='WRITE')||(a?.definition?.responsibilities||[]).some(r=>r.deliverable_ref==='release-draft@1.0.0'));}
document.addEventListener('click',async e=>{
  if(e.target.closest('#flow-review-filter')){
    updateFlowDirectory('status',flowDirectoryState().status==='review'?'all':'review');
    ($('#flow-review-filter')||$('#flow-directory-search'))?.focus({preventScroll:true});
    return;
  }
  const section=e.target.closest('[data-flow-section]');if(section){if(section.tagName==='A'){if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();}state.flowSection=section.dataset.flowSection;if(state.selected)navigate('workflows');else{state.fingerprint='';render();}}
  if(e.target.closest('[data-flow-new]'))openFlowEditor();
  if(e.target.closest('[data-flow-chat]'))openFlowChat().catch(error=>toast(error.message));
  if(e.target.closest('[data-flow-feedback-close]')){state.flowFeedback=null;render();}
  const example=e.target.closest('[data-flow-chat-example]');if(example){$('#flow-chat-message').value=example.dataset.flowChatExample;$('#flow-chat-message').focus();}
  const history=e.target.closest('[data-open-flow-chat]');if(history)openFlowChat(history.dataset.openFlowChat).catch(error=>toast(error.message));
  if(e.target.closest('[data-adopt-flow]')){$('#flow-chat-dialog').close();openFlowEditor(state.flowChat.proposal);}
  const edit=e.target.closest('[data-edit-flow]');if(edit)openFlowEditor(state.flows.workflows.find(w=>w.id===edit.dataset.editFlow));
  const start=e.target.closest('[data-start-flow]');if(start)openFlowStart(start.dataset.startFlow).catch(error=>toast(error.message));
  const select=e.target.closest('[data-select-flow-run]');if(select){if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;state.flowSection='runs';rememberFlowRunList(select.dataset.selectFlowRun);if(select.tagName==='A')saveRoutePosition();else navigate('workflows',select.dataset.selectFlowRun);}
  const archive=e.target.closest('[data-archive-flow]');if(archive){const returnTo=captureFlowDirectoryFocus(),workspace=state.workspaceId,w=state.flows.workflows.find(w=>w.id===archive.dataset.archiveFlow),restore=flowButtonBusy(archive,w.archived?'正在恢复…':'正在归档…');try{const saved=await api('/api/workflows/'+w.id+'/archive',{revision:w.revision,archived:!w.archived});const feedback=flowRememberMutation('workflow',saved,workspace,w.archived?'工作流已恢复使用':'工作流已归档，运行记录仍保留');restoreFlowDirectoryFocus(returnTo);await flowRefreshAfterMutation(feedback);}catch(error){toast(error.message);}finally{restore();restoreFlowDirectoryFocus(returnTo);}}

});
document.addEventListener('keydown',event=>{
 const tab=event.target.closest('.content-tabs [data-flow-section]');if(!tab||event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
 event.preventDefault();const next=event.key==='Home'?'definitions':event.key==='End'?'runs':state.flowSection==='runs'?'definitions':'runs';state.flowSection=next||'definitions';
 if(state.selected)navigate('workflows');else{state.fingerprint='';render();document.querySelector('.content-tabs [data-flow-section="'+state.flowSection+'"]')?.focus({preventScroll:true});}
});
$('#flow-chat-agent').addEventListener('change',updateFlowChatRuntime);
$('#flow-editor-form').addEventListener('submit',async e=>{e.preventDefault();await saveFlowEditor();});
$('#flow-chat-form').addEventListener('submit',async e=>{e.preventDefault();await sendFlowChatRequest();});
$('#flow-chat-message').addEventListener('keydown',e=>{if(e.isComposing||state.composing||e.keyCode===229)return;if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!$('#flow-chat-send').disabled){e.preventDefault();$('#flow-chat-form').requestSubmit();}});
$('#flow-start-form').addEventListener('submit',async e=>{e.preventDefault();await startWorkflow();});
