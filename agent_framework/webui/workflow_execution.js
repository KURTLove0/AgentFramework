'use strict';
// Presentation is derived from the same server snapshots as node inspection.
// Keep it out of the editable definition, undo stack and saved workflow.
const flowExecutionBar=$('#flow-execution');
function flowElapsed(ms){
  if(!Number.isFinite(ms))return '';
  return ms<1000?ms+' ms':(ms/1000).toFixed(ms<10000?2:1)+' s';
}
function flowNodeElapsed(row){
  if(!row||row.pinned||row.output_unavailable||!['RUNNING','SUCCEEDED','FAILED','CANCELLED'].includes(row.status))return '';
  if(row.status==='CANCELLED'&&!row.duration_ms)return '';
  return flowElapsed(row.duration_ms);
}
// Keep completed durations readable in the node picker even at overview zoom.
function flowExecutionOption(id){
  const row=flowDisplayRow(id);
  if(!row)return '';
  const elapsed=row.status==='RUNNING'?'':flowNodeElapsed(row);
  const status=row.pinned?flowPinLabel(row):row.reused&&row.status==='SUCCEEDED'?'已复用':debugStatusLabels[row.status];
  return ' · '+status+(elapsed?' '+elapsed:'');
}
function flowExecutionCard(button,row){
  const card=button.closest('article');
  button.hidden=!row;
  card.toggleAttribute('data-flow-pinned',!!row?.pinned);
  button.toggleAttribute('data-flow-pinned',!!row?.pinned);
  if(!row){
    delete card.dataset.status;
    delete button.dataset.status;
    button.removeAttribute('title');
    button.removeAttribute('aria-label');
    $('[data-flow-result-label]',button).textContent='';
    $('[data-flow-duration]',button).textContent='';
    return;
  }
  button.dataset.status=card.dataset.status=row.status;
  const elapsed=flowNodeElapsed(row);
  const route=row.output?.matched;
  const label=typeof route==='boolean'?(route?'True':'False'):debugStatusLabels[row.status];
  const reused=row.reused&&row.status==='SUCCEEDED';
  const result=$('[data-flow-result-label]',button);
  if(row.pinned)result.innerHTML=icon('pin')+esc(flowPinLabel(row));
  else result.textContent=(reused?'复用 · ':'')+label;
  const time=$('[data-flow-duration]',button);
  time.hidden=!elapsed;
  time.textContent=elapsed;
  button.title='查看「'+$('strong',card).textContent+'」的输入输出 · '+(row.pinned?flowPinLabel(row):debugStatusLabels[row.status])+
    (typeof route==='boolean'?' · '+label:'')+(reused?' · 复用上次结果，原耗时':'')+(elapsed?' '+elapsed:'');
  button.setAttribute('aria-label',button.title);
}
function flowExecutionPaths(svg=$('.flow-edges',flowCanvas),rows=flowDebug?.rows,request=flowDebug?.execution?.request){
  if(!svg)return;
  if(!request&&!svg.querySelector('.flow-path-active,.flow-path-inactive'))return;
  // Selection and topology alone cannot tell us which inputs reached a join.
  const incoming=new Map();
  if(request){
    for(const [id,row] of rows){
      if(row.request===request&&!['SKIPPED','BLOCKED','PENDING','STALE'].includes(row.status)){
        incoming.set(id,new Set(row.input_ids||row.inputs?.map(input=>input.node_id)));
      }
    }
  }
  for(const edge of $$('path[data-flow-from]',svg)){
    const {flowFrom:from,flowTo:to}=edge.dataset;
    const active=incoming.get(to)?.has(from)&&rows.get(from)?.status==='SUCCEEDED'&&incoming.has(from);
    edge.classList.toggle('flow-path-active',!!active);
    edge.classList.toggle('flow-path-inactive',!!request&&!active);
    if(active)edge.dataset.status=rows.get(to).status;
    else delete edge.dataset.status;
  }
}
function flowExecutionUpdate(debug,result){
  const rows=Object.values(result.nodes);
  const count=status=>rows.filter(row=>row.status===status).length;
  const running=Object.keys(result.nodes).find(id=>result.nodes[id].status==='RUNNING');
  const unavailable=rows.some(row=>row.output_unavailable);
  debug.execution={
    request:result.request_id,status:result.status,error:result.history_error||result.error,duration:result.duration_ms,
    failed:unavailable?null:result.failed_node_id,running,total:rows.length,nodeIds:new Set(Object.keys(result.nodes)),
    blocked:count('BLOCKED'),startNode:result.start_node_id,
    pinned:rows.filter(row=>row.pinned&&row.status==='SUCCEEDED').length,
    success:count('SUCCEEDED'),skipped:count('SKIPPED'),
    reused:rows.filter(row=>row.reused&&row.status==='SUCCEEDED').length,
    processed:count('SUCCEEDED')+count('SKIPPED')+count('FAILED')
  };
}
function flowExecutionRender(){
  const bar=flowExecutionBar,run=flowDebug?.execution,job=flowDebug?.job;
  $('[data-flow-run-all]').disabled=!!job||flowEditorSaving||flowPinBusy()||!!flowDebug?.pinReadError;
  bar.hidden=!run;
  if(!run){
    delete bar.dataset.status;
    for(const key of ['label','counts','time','error'])$('[data-flow-execution-'+key+']',bar).textContent='';
    delete $('[data-flow-execution-locate]',bar).dataset.nodeId;
    return;
  }
  const field=key=>$('[data-flow-execution-'+key+']',bar);
  const busy=!!job?.full;
  const changed=flowDesign.nodes.length!==run.total||
    flowDesign.nodes.some(n=>flowDebug.rows.get(n.id)?.request!==run.request);
  const node=flowDesign.nodes.find(n=>n.id===(run.failed||run.running));
  const retry=!!(run.failed&&node);
  const stale=changed&&!busy&&run.status!=='ERROR';
  const status=stale?'STALE':run.status;
  bar.dataset.status=status;
  const labels={RUNNING:'运行中',SUCCEEDED:'运行成功',FAILED:'运行失败',CANCELLED:'已停止',
    STALE:retry?'上次运行失败 · 配置已更改':'配置或调试数据已更改',ERROR:'无法读取运行结果'};
  const label=job?.full&&job.disconnected?'进度更新中断':busy&&job.stopping?'正在停止':labels[status];
  const title=label+(node?' · '+(node.name||'未命名节点'):'');
  if(field('label').textContent!==title)field('label').textContent=title;
  const counts=[run.success+' / '+run.total+' 成功',run.skipped&&run.skipped+' 跳过',run.pinned&&run.pinned+' 固定',run.reused&&run.reused+' 复用',run.blocked&&run.blocked+' 未执行'].filter(Boolean).join(' · ');
  if(field('counts').textContent!==counts)field('counts').textContent=counts;
  field('time').textContent=Number.isFinite(run.duration)?'本次 '+flowElapsed(run.duration):'';
  const locate=field('locate');
  locate.hidden=!node;
  locate.textContent=run.failed?'定位失败节点':'定位运行节点';
  locate.dataset.nodeId=node?.id||'';
  const stop=$('[data-flow-stop-all]',bar);
  stop.hidden=!busy;
  stop.disabled=flowEditorSaving||!!job?.stopping;
  $('[data-flow-retry-failed]',bar).hidden=!retry||!!job;
  field('clear').hidden=!!job;
  field('refresh').hidden=!job?.disconnected;
  const error=job?.full&&job.disconnected?'请重新读取进度，不会重复提交。':changed&&busy?'正在运行修改前的配置。':stale?'':run.error;
  field('error').hidden=!error;
  field('error').textContent=error||'';
  const progress=$('progress',bar);
  progress.max=run.total;
  progress.value=run.status==='SUCCEEDED'?run.total:run.processed;
}
function flowExecutionStart(debug,job){
  debug.rows.clear();
  for(const [id,stamp] of job.stamps)debug.rows.set(id,{stamp,request:job.request,status:'PENDING'});
  debug.execution={request:job.request,status:'RUNNING',total:job.stamps.size,processed:0,success:0};
  flowSetMobilePane('canvas');
  flowDebugControls();
  flowDebugRender();
  flowDesignMessage('本次执行会在本机保留运行快照和节点数据，不授予业务写入权限。');
  flowExecutionBar.scrollIntoView({block:'nearest',behavior:'instant'});
}
function flowExecutionLocate(id){
  flowSetMobilePane('canvas');
  flowSelectNode(id,false,false);
  flowDebugOpen(id);
  flowRevealNode(id,true);
}
flowExecutionBar.addEventListener('click',event=>{
  if(flowEditorSaving||!flowDebug)return;
  const button=event.target.closest('button');
  if(!button)return;
  const data=button.dataset;
  if('flowExecutionLocate' in data)flowExecutionLocate(data.nodeId);
  if('flowStopAll' in data)flowDebugStop(flowDebug);
  if('flowExecutionClear' in data&&!flowDebug.job)flowDebugClear(flowDebug);
  if('flowRetryFailed' in data&&flowDebug.execution?.failed)flowDebugRun(null,flowDebug.execution.request);
  if('flowExecutionRefresh' in data&&flowDebug.job?.disconnected){
    flowDebug.job.disconnected=false;
    flowExecutionRender();
    flowDebugPoll(flowDebug,flowDebug.job);
  }
});
$('[data-flow-run-all]').addEventListener('click',()=>flowDebugRun(null));
