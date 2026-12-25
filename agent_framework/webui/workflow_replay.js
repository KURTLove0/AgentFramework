'use strict';
// The history dialog owns a read-only graph. Never swap out the editor's draft,
// its graph, its selection, or the autosave baseline to display a past version.
const replayDialog=$('#flow-replay-dialog');
const replayField=name=>$('#flow-replay-'+name,replayDialog);
const replayControl=name=>$('[data-replay-'+name+']',replayDialog);
const replayLabel=status=>debugStatusLabels[status]||flowLabels[status]||status;
let flowReplay=null;

function replayCurrent(view){
  return view===flowReplay&&replayDialog.open&&view.workspace===state.workspaceId&&
    view.tenant===state.meta?.tenant&&view.principal===state.meta?.principal&&view.route===state.routeVersion;
}
function replayError(message=''){
  replayField('error').hidden=!message;
  replayField('error').textContent=message;
}
function replayPause(){
  clearInterval(flowReplay?.timer);
  if(flowReplay)flowReplay.timer=null;
  replayControl('play').textContent='播放';
}
function replayClear(message='正在读取执行记录…'){
  replayPause();
  replayError();
  replayField('stage').hidden=true;
  replayField('empty').textContent=message;
  replayField('empty').hidden=!message;
  for(const key of ['canvas','meta','status','picker','data','hint'])replayField(key).replaceChildren();
  if(flowReplay){flowReplay.detail=null;flowReplay.replacePin=null;}
}
function replayListVisible(show){
  replayField('sidebar').hidden=!show;
  replayControl('list').setAttribute('aria-expanded',String(show));
}
function openFlowReplay(button){
  if(replayDialog.open)return;
  const origin=button.dataset.flowHistoryOpen,editor=origin==='editor';
  const workflow=editor?flowForm.dataset.id:button.dataset.workflowId;
  const draft=editor&&!workflow?flowDesign.historyId:null;
  const view=flowReplay={
    workspace:state.workspaceId,tenant:state.meta?.tenant,principal:state.meta?.principal,route:state.routeVersion,
    workflow,draft,source:origin==='formal'?'formal':'canvas',items:[],tab:'output',revision:0,
    editor:editor?flowSaveEditor:null,zoom:0
  };
  replayField('scope').textContent=editor?$('#flow-name').value||'当前草稿':workflow?'当前工作流':'当前工作空间';
  $('[data-replay-source="formal"]').hidden=!!draft;
  replayLock(view);
  replayDialog.showModal();
  replayListVisible(true);
  replayLoad(view,button.dataset.replayId);
}
function replayItems(view){
  replayField('list').innerHTML=view.items.map(item=>{
    const kind=item.test_set?'批量测试 · '+item.test_set.name:item.start_node_id?'局部重跑':item.retry_of?'失败重试':item.workflow_revision?'v'+item.workflow_revision:'草稿';
    return `<button type="button" class="replay-entry" data-replay-item="${esc(item.request_id)}" aria-pressed="${view.id===item.request_id}">
      <strong>${esc(item.name||'未命名工作流')}</strong>
      <span>${esc(time(item.started_at,true))} · ${esc(kind)}</span>
      ${flowAssertionBadge(item.assertion_report)}
      <span><b data-status="${esc(item.status)}">${esc(replayLabel(item.status))}</b> · ${item.succeeded} / ${item.total} 成功${Number.isFinite(item.duration_ms)?' · '+flowElapsed(item.duration_ms):''}</span>
    </button>`;
  }).join('');
  replayControl('more').hidden=!view.cursor;
}
async function replayLoad(view,id=null,more=false){
  if(!replayCurrent(view)||view.job)return;
  const revision=++view.revision;
  const params=new URLSearchParams({source:view.source,limit:30});
  if(view.workflow)params.set('workflow_id',view.workflow);
  if(view.draft)params.set('history_id',view.draft);
  if(more&&view.cursor)params.set('cursor',view.cursor);
  if(!more){
    view.items=[];view.cursor=null;view.id=id;
    replayClear();
    replayItems(view);
    replayField('note').textContent=view.source==='canvas'?'本机保留当前工作空间内你最近的 100 次画布运行。':'正式运行的历史快照。旧记录可能未记录节点耗时。';
    for(const b of $$('[data-replay-source]',replayDialog))b.setAttribute('aria-pressed',String(b.dataset.replaySource===view.source));
  }
  replayControl('more').disabled=true;
  try{
    const page=await flowSaveRead(view,'/api/workflow-executions?'+params);
    if(!replayCurrent(view)||view.revision!==revision)return;
    view.items.push(...page.executions);
    view.cursor=page.next_cursor;
    replayItems(view);
    if(!more){
      const first=id||view.items[0]?.request_id;
      if(first)await replaySelect(view,first);
      else replayClear(view.source==='canvas'?'暂无画布运行记录。点击「运行工作流」后，可在这里回放。':'暂无正式运行记录。');
    }
  }catch(error){
    if(replayCurrent(view)&&view.revision===revision){
      if(!more)replayClear('');
      replayError(flowSaveMessage(error));
    }
  }finally{
    if(replayCurrent(view))replayControl('more').disabled=false;
  }
}
async function replaySelect(view,id,recheck=false){
  if(view.job)return;
  const revision=++view.revision;
  view.id=id;
  const before=recheck&&view.detail?{selected:view.selected,step:view.step,zoom:view.zoom,tab:view.tab}:null;
  replayClear();
  for(const b of $$('[data-replay-item]',replayDialog))b.setAttribute('aria-pressed',String(b.dataset.replayItem===id));
  try{
    const detail=await flowSaveRead(view,'/api/workflow-executions/'+encodeURIComponent(id)+'?source='+view.source);
    if(!replayCurrent(view)||view.revision!==revision)return;
    if(!view.items.some(item=>item.request_id===id)){
      const {request_id,name,status,started_at,duration_ms,workflow_revision,total,succeeded,start_node_id,retry_of,test_set,assertion_report}=detail;
      view.items.unshift({request_id,name,status,started_at,duration_ms,workflow_revision,total,succeeded,start_node_id,retry_of,test_set,assertion_report});
      replayItems(view);
    }
    replayPrepare(view,detail,before);
  }catch(error){
    if(!replayCurrent(view)||view.revision!==revision)return;
    replayClear('');
    replayError(error.status===404?'记录已移除或不可用，请刷新执行历史。':flowSaveMessage(error));
  }
}
function replayPrepare(view,detail,before=null){
  const nodes=detail.definition.nodes;
  view.detail=detail;
  view.byId=new Map(nodes.map(n=>[n.id,n]));
  view.checks=flowAssertionResults(detail);
  const mismatch=nodes.find(n=>flowAssertionIssues(view.checks.get(n.id)).length);
  view.order=(detail.order||[]).filter(id=>view.byId.has(id));
  view.selected=before?.selected||detail.failed_node_id||mismatch?.id||detail.start_node_id||view.order.at(-1)||nodes[0].id;
  view.tab=before?.tab||'output';
  view.zoom=before?.zoom||0;
  replayField('empty').hidden=true;
  replayField('stage').hidden=false;
  replayField('picker').innerHTML=nodes.map((n,i)=>`<option value="${esc(n.id)}">${i+1} · ${esc(n.name)}</option>`).join('');
  replayBuild(view);
  replayMeta(view);
  replayStep(view,before?.step??view.order.length,false);
  replayLayout(view);
}
function replayMeta(view){
  const d=view.detail;
  const source=d.test_set?'批量测试 · '+d.test_set.name:d.source==='formal'?'正式运行':d.start_node_id?'局部重跑':d.retry_of?'失败重试':'画布运行';
  const version=d.workflow_revision?' · v'+d.workflow_revision:'';
  const start=d.start_node_id?' · 从「'+view.byId.get(d.start_node_id)?.name+'」开始':'';
  replayField('meta').innerHTML=`<div><strong>${esc(d.name)}</strong>
    <small>${esc(source+version+start)} · ${esc(time(d.started_at,true))}</small></div>
    <b data-status="${esc(d.status)}">${esc(replayLabel(d.status))}</b>
    ${flowAssertionBadge(d.assertion_report)}
    <span>${flowElapsed(d.duration_ms)||'耗时未记录'}</span>
    ${d.test_set&&view.editor&&!view.job?'<button type="button" class="text-button" data-replay-batch>对比本批</button>':''}
    ${d.source==='canvas'&&!view.job?'<button type="button" class="text-button" data-replay-delete>删除记录</button>':''}`;
}
function replayBuild(view){
  const nodes=view.detail.definition.nodes;
  const positions=flowPositions({nodes,positions:view.detail.positions});
  const boxes=nodes.map(n=>({...positions[n.id],width:248,height:144}));
  const box=new Map(nodes.map((n,i)=>[n.id,boxes[i]]));
  const edges=[];
  for(const n of nodes)for(const parent of n.depends_on){
    const {d}=flowEdgeRoute(box.get(parent),box.get(n.id),n.input_ports?.[parent],boxes);
    edges.push(`<path d="${d}" data-flow-from="${esc(parent)}" data-flow-to="${esc(n.id)}"/>`);
  }
  const canvas=replayField('canvas');
  view.width=Math.max(...boxes.map(b=>b.x+b.width))+48;
  view.height=Math.max(...boxes.map(b=>b.y+b.height))+56;
  canvas.style.width=view.width+'px';canvas.style.height=view.height+'px';
  canvas.innerHTML=`<svg width="${view.width}" height="${view.height}" aria-hidden="true">
    <defs><marker id="replay-arrow" viewBox="0 0 12 12" refX="17" refY="6" orient="auto" markerWidth="4" markerHeight="4"><path d="M0,0 L12,6 L0,12Z"/></marker></defs>
    ${edges.join('')}</svg>`+nodes.map((n,i)=>`<button type="button" class="replay-card" data-replay-node="${esc(n.id)}" title="${esc(n.name)}">
      <span class="replay-card-kind">${String(i+1).padStart(2,'0')} · ${esc(flowBuiltinLabel(n)||'智能体')}</span>
      <strong>${esc(n.name)}</strong>
      <span class="replay-card-result"></span>
      ${n.type==='if'?'<span class="replay-true">True</span><span class="replay-false">False</span>':''}
    </button>`).join('');
  view.cards=new Map();
  for(const card of $$('[data-replay-node]',canvas)){
    const id=card.dataset.replayNode;
    view.cards.set(id,card);
    card.style.left=positions[id].x+'px';card.style.top=positions[id].y+'px';
  }
}
function replayLayout(view){
  if(!view?.detail)return;
  const vp=replayField('viewport'),scale=flowCanvasTextScale();
  const fit=Math.min((vp.clientWidth-10)/view.width,(vp.clientHeight-10)/view.height);
  view.scale=view.zoom?view.zoom*scale:Math.min(scale,Math.max(.25,fit));
  const canvas=replayField('canvas');
  canvas.style.zoom=String(view.scale);
  canvas.style.marginTop=Math.max(0,(vp.clientHeight/view.scale-view.height)/2)+'px';
  replayReveal(view);
}
function replayReveal(view){
  const vp=replayField('viewport'),card=view.cards.get(view.selected);
  if(!card)return;
  vp.scrollLeft=(card.offsetLeft+card.offsetWidth/2)*view.scale-vp.clientWidth/2;
  vp.scrollTop=(card.offsetTop+card.offsetHeight/2)*view.scale-vp.clientHeight/2;
}
function replayStep(view,step,follow=true){
  const detail=view.detail,order=view.order;
  view.step=Math.min(order.length,Math.max(0,step));
  const visited=new Set(order.slice(0,view.step)),complete=view.step===order.length;
  if(follow)view.selected=order[Math.max(view.step-1,0)]||view.selected;
  const rows=view.rows=new Map();
  const options=replayField('picker').options;
  let index=0;
  for(const [id,card] of view.cards){
    const row=complete||visited.has(id)?detail.nodes[id]:null;
    const status=row?.status||'PENDING';
    if(row)rows.set(id,{...row,request:detail.request_id});
    const elapsed=replayDuration(row);
    const branch=row?.output?.matched??row?.routing?.matched;
    const mismatch=!!row&&flowAssertionIssues(view.checks.get(id)).length>0;
    card.toggleAttribute('data-assert-failed',mismatch);
    const label=(row?.pinned?flowPinLabel(row):row?.reused&&status==='SUCCEEDED'?'已复用':replayLabel(status))+
      (!row?.pinned&&typeof branch==='boolean'?' · '+(branch?'True':'False'):'')+(elapsed?' · '+elapsed:'')+
      (mismatch?' · 断言未通过':'');
    card.dataset.status=status;
    const option=options[index++];
    const optionText=index+' · '+view.byId.get(id).name+' · '+label;
    if(option.textContent!==optionText)option.textContent=optionText;
    const result=$('.replay-card-result',card);
    if(result.textContent!==label)result.textContent=label;
  }
  flowExecutionPaths($('svg',replayField('canvas')),rows,detail.request_id);
  const seek=replayField('seek');
  seek.max=order.length;seek.value=view.step;
  replayField('step').textContent=view.step+' / '+order.length;
  replayControl('prev').disabled=!view.step||!!view.job;
  replayControl('next').disabled=complete||!!view.job;
  seek.disabled=replayControl('play').disabled=!order.length||!!view.job;
  replayInspect(view,follow);
}
function replayDuration(row){
  if(!row||row.pinned||['PENDING','BLOCKED','SKIPPED'].includes(row.status)||row.status==='CANCELLED'&&!row.duration_ms)return '';
  return flowElapsed(row.duration_ms);
}
function replayInspect(view,reveal=true){
  const id=view.selected,row=view.rows.get(id),node=view.byId.get(id),d=view.detail;
  for(const [key,card] of view.cards)card.setAttribute('aria-pressed',String(id===key));
  if(reveal)replayReveal(view);
  replayField('picker').value=id;
  const status=replayField('status'),elapsed=replayDuration(row);
  status.dataset.status=row?.status||'PENDING';
  status.textContent=!row?'尚未回放到此节点':row.pinned?flowPinLabel(row):replayLabel(row.status)+
    (row.reused&&row.status==='SUCCEEDED'?' · 复用上次结果':'')+
    (elapsed?' · '+elapsed:row.status==='SUCCEEDED'?' · 耗时未记录':'');
  for(const b of $$('[data-replay-tab]',replayDialog))b.setAttribute('aria-pressed',String(b.dataset.replayTab===view.tab));
  const body=replayField('data');
  let data=null,notice='';
  if(!row)notice='向前播放或拖动进度条，查看本步数据。';
  else if(row.output_unavailable)notice='关联资料已撤回或不可用，已隐藏相关输入和输出。';
  else{
    if(view.tab==='output')data=row.output;
    else{
      data=flowDebugInput(row,node);
      if(row.routing)data.routing=row.routing;
      if(!Object.keys(data).length)data=null;
    }
    if(!data)notice=row.pinned&&view.tab==='input'?'本步直接读取固定输出，没有执行输入。':row.status==='SKIPPED'?'未命中该分支。':
      row.status==='BLOCKED'?'本次未执行此节点。':view.tab==='input'?'没有记录输入。':'没有记录输出。';
  }
  const error=row&&!row.output_unavailable&&(row.error||(d.failed_node_id===id&&d.error));
  const checks=row&&view.tab==='output'?view.checks.get(id):null;
  const markup=(error?`<p class="inline-error">${esc(error)}</p>`:'')+
    flowAssertionOverview(checks,row)+
    (data?`<pre>${flowAssertionJSON(data,checks)}</pre>`:`<p>${esc(notice)}</p>`);
  if(body.innerHTML!==markup){body.innerHTML=markup;body.scrollTop=0;}
  replayPinControls(view,node,row);
  const blocked=view.editor&&flowDebug?.job;
  replayField('hint').textContent=view.job?'关闭回放后，本次执行会继续。':
    blocked?'等待当前画布运行结束后可重跑。':
    d.source==='formal'?'隔离重跑并补齐上游，不写入业务数据。':
    Object.values(d.nodes).some(r=>r.pinned)?'历史重跑使用实际节点。要使用当前固定值，请返回编辑器调试。':
    row?.status==='SKIPPED'?'按原条件重跑，未命中的分支仍会跳过。':'按快照重跑下游，复用有效上游。';
  replayControl('rerun').disabled=!!blocked||!!view.starting||!!view.job;
  replayControl('rerun').hidden=!!view.job;
  replayControl('stop').hidden=!view.job;
}
// Pin only the selected, already revealed output. Never load the historical
// graph into the editor or post the displayed JSON as trusted data.
function replayPinControls(view,node,row){
  const wrap=replayField('pin'),button=replayControl('pin'),note=replayField('pin-note');
  wrap.hidden=!!(view.job||view.tab!=='output'||row?.status!=='SUCCEEDED'||!row.output||row.output_unavailable);
  if(view.replacePin?.id!==node.id||wrap.hidden)view.replacePin=null;
  if(wrap.hidden)return;
  const target=view.editor&&flowDesign.nodes.find(n=>n.id===node.id);
  const unavailable=view.editor&&(!target||(target.type||'agent')!==(node.type||'agent')||
    (node.agent_id&&!node.agent_id.startsWith('draft-agent-')&&node.agent_id!==target.agent_id));
  const busy=view.editor&&(flowDebug?.job||flowDebug?.pinSaving||flowEditorSaving);
  const confirmed=view.replacePin;
  const issue=unavailable?'当前画布已移除此节点或更改了节点绑定。':
    busy?'请等待当前画布完成操作。':
    confirmed?'该节点已有固定值。替换后会保留已保存的数据组。':'';
  button.disabled=!!(unavailable||busy||view.starting||view.pinning);
  $('[data-expect-open]',wrap).disabled=button.disabled;
  replayControl('pin-label').textContent=confirmed?'确认替换固定输出':view.editor?'固定到当前画布':'打开画布并固定';
  note.hidden=!issue;
  note.textContent=issue;
}
async function replayPinTarget(view,detail){
  if(view.editor){
    const debug=flowDebug;
    if(!flowPinCurrent(debug)||debug.job||debug.pinSaving||flowEditorSaving)throw Error('当前画布正在运行或已关闭。');
    if(debug.pinLoading||debug.pinReadError)await flowPinsLoad(debug);
    if(debug.pinReadError||!flowPinCurrent(debug))throw Error('无法核对当前画布的固定数据，请返回编辑器重新读取。');
    return {scope:flowPinScope(),nodes:flowDesign.nodes,pins:debug.pins,debug};
  }
  // Directory and run-detail entry points open the latest definition or
  // resume the matching tab-local draft, preserving unsaved changes.
  const draft=readFlowDraft(),id=detail.workflow_id;
  if(draft&&(draft.invalid||draft.attempt||(id?draft.identity!==id:draft.identity||draft.historyId!==detail.history_id))){
    throw Error('此标签页还有其他工作流编辑或待核对的保存，请先处理恢复副本。');
  }
  if(!id&&!draft)throw Error('原草稿已关闭。请在保留该草稿的标签页中打开执行历史。');
  const scope=id?{workflow_id:id}:{history_id:detail.history_id};
  const workflow=draft?draft.payload:await flowSaveRead(view,'/api/workflows/'+encodeURIComponent(id));
  if(workflow.archived)throw Error('工作流已归档，请先恢复使用。');
  const {pins,sets}=await flowSaveRead(view,'/api/workflow-pins?'+new URLSearchParams(scope));
  return {scope,nodes:workflow.nodes,pins:new Map(pins.map(p=>[p.node_id,p])),sets,workflow,draft};
}
async function replayPinOutput(view){
  const detail=view.detail,id=view.selected;
  if(view.pinning||view.starting||view.job||replayField('pin').hidden||replayControl('pin').disabled)return;
  replayPause();
  replayError();
  view.pinning=true;
  replayDialog.inert=true;
  let target;
  try{
    target=await replayPinTarget(view,detail);
    if(!replayCurrent(view)||view.detail!==detail||view.selected!==id)return;
    const node=target.nodes.find(n=>n.id===id);
    if(!node)throw Error('当前画布中已没有这个节点。');
    const version=target.pins.get(id)?.version||null;
    if(version&&view.replacePin?.version!==version){
      view.replacePin={id,version};
      return;
    }
    if(view.replacePin&&version!==view.replacePin.version)throw Error('当前固定值已变化，请重新核对。');
    if(target.debug)target.debug.pinSaving=true;
    const pin=await api('/api/workflow-pins/history',{
      ...target.scope,node_id:id,source:detail.source,request_id:detail.request_id,version,...flowPinBinding(node)
    });
    if(target.debug)target.debug.pinSaving=false;
    if(!replayCurrent(view)||view.detail!==detail)return;
    if(target.debug&&!flowPinCurrent(target.debug))return;
    replayDialog.close();
    if(!target.debug){
      if(target.draft)resumeFlowDraft();
      else openVisualFlowEditor(target.workflow);
    }
    const debug=flowDebug;
    if(!debug||!flowPinCurrent(debug))return;
    if(target.debug){
      flowPinsApply(debug,new Map(debug.pins).set(id,pin));
      flowPinRemember();
    }
    flowDebugOpen(id,false);
    flowSetMobilePane('canvas',true);
    flowRevealNode(id,true);
    flowDebugControls();
    flowDesignMessage('已将「'+node.name+'」的历史输出固定到当前画布。可保存为测试数据组，或直接运行下游节点。');
    if(debug.sets.length)flowPinsLoad(debug);
  }catch(error){
    if(target?.debug)target.debug.pinSaving=false;
    if(!replayCurrent(view))return;
    view.replacePin=null;
    if([403,404,409].includes(error.status)||!error.status||error.status>=500){
      if(target?.debug)await flowPinsLoad(target.debug);
      if(replayCurrent(view))await replaySelect(view,view.id,true);
    }
    if(replayCurrent(view))replayError(flowSaveMessage(error));
  }finally{
    view.pinning=false;
    if(flowReplay===view){
      replayDialog.inert=false;
      if(view.detail)replayPinControls(view,view.byId.get(view.selected),view.rows.get(view.selected));
    }
  }
}
replayDialog.addEventListener('cancel',event=>{if(flowReplay?.pinning)event.preventDefault();});
function replayToggle(view){
  if(view.timer)return replayPause();
  if(view.step>=view.order.length)replayStep(view,0);
  replayControl('play').textContent='暂停';
  view.timer=setInterval(()=>{
    if(!replayCurrent(view))return replayPause();
    replayStep(view,view.step+1);
    if(view.step===view.order.length)replayPause();
  },900);
}
function replayLock(view){
  for(const b of $$('[data-replay-source],[data-replay-item],[data-replay-more],[data-replay-delete],[data-replay-refresh],[data-replay-rerun]',replayDialog)){
    b.disabled=!!view.job||view.starting;
  }
}
async function replayRun(view){
  if(view.job||view.starting||view.editor&&flowDebug?.job)return;
  replayPause();
  const d=view.detail,start=view.selected,def=d.definition;
  const nodes=def.nodes,drafts=def.agent_drafts||[];
  replayError();
  view.starting=true;
  replayLock(view);
  try{
    const {live:required}=flowPinPlan(nodes,start,new Map());
    const permission=await flowDebugPermission(required,null,drafts);
    if(!permission||!replayCurrent(view)||view.detail!==d)return;
    const request_id='debug-'+crypto.randomUUID();
    const payload={
      mode:'workflow',request_id,start_node_id:start,nodes,...permission,name:d.name,positions:d.positions||{},
      ...(drafts.length?{agent_drafts:drafts}:{}),
      ...(d.workflow_id?{workflow_id:d.workflow_id,workflow_revision:d.workflow_revision}:{}),
      ...(d.history_id?{history_id:d.history_id}:{}),
      ...(d.source==='canvas'?{rerun_of:d.request_id}:{})
    };
    const job=view.job={request:request_id,path:'/api/workflow-debug/'+request_id};
    // Keep the historical definition for the live run, never its old outputs.
    replayControl('stop').disabled=true;
    const live={name:d.name,definition:def,positions:d.positions,source:'canvas',workflow_revision:d.workflow_revision,
      request_id,start_node_id:start,status:'RUNNING',order:[],nodes:Object.fromEntries(nodes.map(n=>[n.id,{status:'PENDING'}]))};
    replayPrepare(view,live,{selected:start,zoom:view.zoom,tab:view.tab,step:0});
    const current=()=>replayCurrent(view)&&view.job===job;
    let body=payload;
    while(current()){
      const result=await flowReadSnapshot(job,view,body,current);
      if(!current())return;
      job.accepted=true;
      replayControl('stop').disabled=!!job.stopping;
      if(result.status!=='RUNNING'){
        view.job=null;
        if(result.history_error){
          Object.assign(live,result);
          replayPrepare(view,live);
          replayError(result.history_error);
          return;
        }
        view.source='canvas';
        await replayLoad(view,request_id);
        return;
      }
      Object.assign(live,result);
      view.order=live.order;
      replayMeta(view);
      replayStep(view,view.order.length,false);
      await new Promise(resolve=>setTimeout(resolve,body?70:350));
      body=null;
    }
  }catch(error){
    if(!replayCurrent(view))return;
    const interrupted=view.job?.disconnected;
    view.job=null;
    if(interrupted){
      replayClear('');
      replayError('暂时无法核对本次运行。恢复连接后请刷新执行历史，避免重复运行。');
    }else{
      if(view.detail!==d)replayPrepare(view,d,{selected:start,tab:view.tab,step:d.order.length});
      replayError(flowSaveMessage(error));
    }
  }finally{
    if(replayCurrent(view)){
      view.starting=false;view.job=null;
      replayLock(view);
      if(view.detail)replayInspect(view,false);
    }
  }
}
async function replayStop(view){
  const job=view.job;
  if(!job?.accepted||job.stopping)return;
  job.stopping=true;
  replayControl('stop').disabled=true;
  try{await api(job.path+'/cancel',{},15000,false,{workspace:view.workspace,payload:'{}'});}
  catch(error){
    if(replayCurrent(view)&&view.job===job){
      job.stopping=false;replayControl('stop').disabled=false;
      replayError(flowSaveMessage(error));
    }
  }
}
async function replayDelete(view){
  const id=view.id;
  if(view.job||view.source!=='canvas')return;
  const b=replayControl('delete');
  if(!b.dataset.confirm){
    b.dataset.confirm=id;b.textContent='确认永久删除本次记录';
    b.addEventListener('blur',()=>{delete b.dataset.confirm;b.textContent='删除记录';},{once:true});
    return;
  }
  b.disabled=true;
  try{
    await api('/api/workflow-executions/'+encodeURIComponent(id)+'/delete',{});
    if(!replayCurrent(view))return;
    if(flowDebug?.execution?.request===id&&!flowDebug.job)flowDebugClear(flowDebug);
    if(view.id===id)await replayLoad(view);
  }catch(error){
    if(replayCurrent(view)&&view.id===id){replayError(flowSaveMessage(error));b.disabled=false;}
  }
}
document.addEventListener('click',event=>{
  const open=event.target.closest('[data-flow-history-open]');
  if(open)openFlowReplay(open);
});
replayDialog.addEventListener('click',event=>{
  const b=event.target.closest('button'),view=flowReplay;
  if(!b||!view||view.pinning||!replayCurrent(view))return;
  const a=b.dataset;
  if('replayClose' in a)return replayDialog.close();
  if('replayList' in a)return replayListVisible(replayField('sidebar').hidden);
  if('replayRefresh' in a)return replayLoad(view);
  if('replayMore' in a)return replayLoad(view,null,true);
  if(a.replaySource){
    view.source=a.replaySource;
    return replayLoad(view);
  }
  if(a.replayItem)return replaySelect(view,a.replayItem);
  if(!view.detail)return;
  if('replayPlay' in a)return replayToggle(view);
  if('replayStop' in a)return replayStop(view);
  if('replayPin' in a)return replayPinOutput(view);
  if('expectOpen' in a)return flowExpectReplay(view);
  if('replayBatch' in a&&view.detail.test_set&&!view.job&&!view.starting){
    const {batch_id,id}=view.detail.test_set;
    replayDialog.close();
    return openFlowBatch(batch_id,id);
  }
  if('replayRerun' in a)return replayRun(view);
  replayPause();
  if('replayDelete' in a)return replayDelete(view);
  if('replayPrev' in a)return replayStep(view,view.step-1);
  if('replayNext' in a)return replayStep(view,view.step+1);
  if('replayFit' in a){view.zoom=0;return replayLayout(view);}
  if(a.replayZoom){
    view.zoom=Math.min(2,Math.max(.12,view.scale/flowCanvasTextScale()*(a.replayZoom==='in'?1.25:.8)));
    return replayLayout(view);
  }
  if(a.replayNode){view.selected=a.replayNode;replayInspect(view,false);}
  if(a.replayTab){view.tab=a.replayTab;replayInspect(view,false);}
});
replayField('seek').addEventListener('input',event=>{
  replayPause();
  replayStep(flowReplay,event.target.valueAsNumber);
});
replayField('picker').addEventListener('change',event=>{
  replayPause();
  flowReplay.selected=event.target.value;
  replayInspect(flowReplay);
});
new ResizeObserver(()=>replayLayout(flowReplay)).observe(replayField('viewport'));
replayDialog.addEventListener('close',()=>{
  if(replayDialog.open)return;
  replayClear('');
  flowReplay=null;
  replayDialog.inert=false;
  replayField('list').replaceChildren();
  replayField('scope').textContent='';
});
window.addEventListener('focus',()=>{
  const view=flowReplay;
  if(!view||!replayDialog.open)return;
  if(!replayCurrent(view))return replayDialog.close();
  if(view.detail&&!view.job&&!view.starting&&!view.pinning)replaySelect(view,view.id,true);
});
window.addEventListener('hashchange',()=>{if(replayDialog.open)replayDialog.close();});
