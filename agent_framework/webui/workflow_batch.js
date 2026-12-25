'use strict';

// A batch owns its own snapshots. The editor's pins, debug rows and retry
// session stay untouched, even when a group fails or the user stops the queue.
const batchDialog=$('#flow-batch-dialog');
const batchField=key=>$('#flow-batch-'+key,batchDialog);
const batchAction=key=>$('[data-batch-'+key+']',batchDialog);
let flowBatch=null;

function batchCurrent(view){
  return view===flowBatch&&batchDialog.open&&flowPinCurrent(view.debug);
}
function batchError(message=''){
  batchField('error').hidden=!message;
  batchField('error').textContent=message;
}
function batchPhase(view,phase){
  view.phase=phase;
  batchDialog.dataset.state=phase;
  const setup=phase==='setup',running=phase==='running';
  batchField('setup').hidden=!setup;
  batchField('results').hidden=setup;
  batchAction('configure').hidden=setup||running;
  batchAction('close').disabled=running;
  batchField('past').disabled=running;
  batchAction('stop').hidden=!running;
  batchAction('stop').disabled=!!view.stopping;
  batchField('history').hidden=!view.batches.size||running;
}
function batchHistoryOptions(view){
  const menu=batchField('past');
  menu.innerHTML='<option value="">选择历史批次</option>'+[...view.batches].map(([id,items])=>
    `<option value="${esc(id)}">${esc(time(items[0].started_at,true))} · ${items.length} 组 · ${esc(id.slice(-4))}</option>`).join('');
  menu.value=view.id||'';
  batchField('history').hidden=!view.batches.size;
}
function batchCount(){
  const total=$$('[data-batch-check]',batchDialog).length;
  const count=$$('[data-batch-check]:checked',batchDialog).length;
  batchField('count').textContent=`已选 ${count} / ${total} 组`;
  batchAction('all').hidden=!total;
  batchAction('all').textContent=total===count?'取消全选':'全选';
  batchAction('start').disabled=!count||flowBatch.loading;
  batchAction('start').textContent=count?'运行 '+count+' 组':'开始测试';
}
function batchSetup(view){
  view.revision++;
  view.id=null;
  view.runs=[];
  view.stopping=false;
  batchPhase(view,'setup');
  batchField('past').value='';
  const names=new Map(flowDesign.nodes.map(n=>[n.id,n.name]));
  batchField('choices').innerHTML=view.sets.map(set=>
    `<div class="batch-choice"><label><input type="checkbox" data-batch-check value="${esc(set.id)}" checked>
      <span><strong>${esc(set.name)}</strong><small>${esc(set.node_ids.map(id=>names.get(id)||'节点已移除').join('、')||'运行完整工作流')}</small></span>
      <span>${set.node_ids.length} 个固定节点</span></label>${flowAssertionButton(set)}</div>`).join('')||
    '<p>还没有测试数据组。在节点调试或回放中点击「设为预期输出」新建测试组，也可固定输出后点击「保存为组」。</p>';
  batchCount();
}
async function openFlowBatch(batchId,groupId){
  const debug=flowDebug;
  if(batchDialog.open||!debug||!flowPinCurrent(debug)||flowEditorSaving)return;
  if(debug.job||debug.pinSaving)return flowDesignMessage('请等待当前调试或保存完成后再批量测试。');
  $('.flow-tools-more').open=false;
  const view=flowBatch={debug,revision:0,batches:new Map(),sets:[],loading:true};
  batchDialog.showModal();
  batchError();
  batchSetup(view);
  batchField('choices').textContent='正在读取测试数据组…';
  const query=new URLSearchParams({...flowPinScope(),source:'canvas',limit:100});
  const [sets,history]=await Promise.allSettled([
    flowSaveRead(debug.editor,'/api/workflow-pins?'+new URLSearchParams(flowPinScope())),
    flowSaveRead(debug.editor,'/api/workflow-executions?'+query)
  ]);
  if(!batchCurrent(view))return;
  view.loading=false;
  if(sets.status==='fulfilled'){
    view.sets=sets.value.sets;
    view.preferred=sets.value.sets.find(s=>s.active)?.id;
  }else batchError('读取测试组失败。'+flowSaveMessage(sets.reason));
  if(history.status==='fulfilled'){
    for(const item of history.value.executions){
      const id=item.test_set?.batch_id;
      if(!id)continue;
      if(!view.batches.has(id))view.batches.set(id,[]);
      view.batches.get(id).unshift(item);
    }
  }else batchError('无法读取历史批次。'+flowSaveMessage(history.reason));
  const last=debug.lastBatch;
  const id=batchId||last?.id;
  batchHistoryOptions(view);
  if(id&&view.batches.has(id)){
    batchRestore(view,id,groupId||last?.group,last?.id===id?last.base:null);
  }else{
    batchSetup(view);
    if(batchId)batchError('此批次的记录已删除或已过期。');
  }
}
function batchRestore(view,id,selected,base){
  const items=view.batches.get(id);
  if(!items)return;
  view.id=id;
  view.nodes=[];
  view.stopping=false;
  view.runs=items.map(item=>({set:item.test_set,request:item.request_id,status:item.status,report:item.assertion_report,
    duration:item.duration_ms,failed:item.failed_node_id,total:item.total,succeeded:item.succeeded}));
  batchFinish(view,selected,base);
}
function batchPlans(view){
  const selected=new Set($$('[data-batch-check]:checked',batchDialog).map(input=>input.value));
  const nodes=serializeFlowDesign(flowDesign.nodes,new Set());
  const agents=new Set(nodes.map(n=>n.agent_id));
  const drafts=serializeFlowAgentDrafts().filter(d=>agents.has(d.id));
  const live=new Set(),graph=new Map(nodes.map(n=>[n.id,n]));
  const runs=view.sets.filter(s=>selected.has(s.id)).map(set=>{
    const run={set,status:'WAITING'};
    // Only use the saved membership to estimate the permission scope.
    // The service resolves the version, actual bindings and trusted values.
    try{
      const pins=new Map(set.node_ids.filter(id=>graph.has(id)).map(id=>[id,flowPinBinding(graph.get(id))]));
      const plan=flowPinPlan(nodes,null,pins);
      for(const n of plan.live){
        if(n.agent_id)validateFlowAgent(n);
      }
      for(const n of plan.live)live.add(n.id);
    }catch(error){
      run.status='ERROR';
      run.error=flowSaveMessage(error);
    }
    return run;
  });
  const body={mode:'workflow',...flowPinScope(),nodes,name:$('#flow-name').value.trim(),
    positions:structuredClone(flowPositions()),workflow_revision:Number(flowForm.dataset.revision),
    ...(drafts.length?{agent_drafts:drafts}:{})};
  return {body,runs,drafts,live:nodes.filter(n=>live.has(n.id))};
}
async function batchStart(view){
  if(view.loading||view.phase!=='setup'||!batchCurrent(view))return;
  batchError();
  view.loading=true;
  batchCount();
  let plans,permission;
  try{
    plans=batchPlans(view);
    if(!plans.runs.length)return;
    permission=await flowDebugPermission(plans.live,null,plans.drafts,plans.runs.length);
  }catch(error){
    if(batchCurrent(view))batchError(flowSaveMessage(error));
    return;
  }finally{
    view.loading=false;
    if(batchCurrent(view))batchCount();
  }
  if(!permission||!batchCurrent(view)||view.phase!=='setup')return;
  const {runs,body}=plans;
  view.id='batch-'+crypto.randomUUID();
  view.nodes=body.nodes;
  view.runs=runs;
  view.active=null;
  view.base=null;
  view.stopping=false;
  batchPhase(view,'running');
  if(!flowDesign.hasHistory){
    flowDesign.hasHistory=true;
    if(!body.workflow_id)persistFlowDraft();
  }
  batchAction('failed').hidden=batchAction('assertion').hidden=batchAction('replay').hidden=true;
  batchAction('stop').textContent='停止批量测试';
  batchField('nodes').replaceChildren();
  batchAction('inspect').replaceChildren();
  const history=[];
  for(const run of runs){
    if(!batchCurrent(view)||view.stopping)break;
    if(run.error)continue;
    run.request='debug-'+crypto.randomUUID();
    run.started=Date.now()/1000;
    const test_set={id:run.set.id,version:run.set.version,batch_id:view.id};
    const payload={...body,...permission,test_set,request_id:run.request};
    const job=view.job={path:'/api/workflow-debug/'+run.request};
    view.active=run;
    run.status='RUNNING';
    batchProgress(view);
    batchGroups(view);
    batchField('compare').textContent='正在运行「'+run.set.name+'」';
    try{
      const current=()=>batchCurrent(view)&&view.job===job;
      let post=payload;
      while(current()){
        const data=await flowReadSnapshot(job,view.debug.editor,post,current);
        if(!current()||!data)return;
        job.accepted=true;
        run.status=data.status;
        run.duration=data.duration_ms;
        run.failed=data.failed_node_id;
        if(data.status!=='RUNNING'){
          run.total=body.nodes.length;
          run.succeeded=Object.values(data.nodes).filter(n=>n.status==='SUCCEEDED').length;
          run.historyError=data.history_error;
          if(data.assertion_report){
            const {status,total,passed,failed}=data.assertion_report;
            run.report={status,total,passed,failed};
          }
          if(!run.historyError){
            history.push({request_id:run.request,status:run.status,duration_ms:run.duration,
              failed_node_id:run.failed,started_at:run.started,test_set:data.test_set,
              total:run.total,succeeded:run.succeeded,assertion_report:run.report});
          }
          break;
        }
        if(view.stopping&&post)batchCancelJob(view);
        const running=body.nodes.find(n=>data.nodes[n.id]?.status==='RUNNING');
        batchField('compare').textContent='正在运行「'+run.set.name+'」'+(running?' · '+running.name:'');
        batchProgress(view);
        await new Promise(resolve=>setTimeout(resolve,post?80:350));
        post=null;
      }
    }catch(error){
      if(!batchCurrent(view))return;
      run.status='ERROR';
      run.error=error.status===404&&!job.accepted?'测试数据组或工作流已不存在，请重新打开画布核对。':flowSaveMessage(error);
      run.data=null;
      if(job.disconnected||job.accepted||job.lookupOnly||!error.status||error.status===401){
        view.stopping=true;
        batchError('无法确认执行进度，已停止提交后续组。请在执行历史中核对已提交的结果。');
      }
    }finally{
      view.job=null;
    }
  }
  if(!batchCurrent(view))return;
  for(const run of runs)if(run.status==='WAITING')run.status='NOT_STARTED';
  if(history.length)view.batches=new Map([[view.id,history],...view.batches]);
  batchHistoryOptions(view);
  batchFinish(view,null,runs.find(r=>r.set.id===view.preferred&&r.status==='SUCCEEDED')?.set.id);
}
function batchCancelJob(view){
  if(!view.job||view.job.cancelling)return;
  const job=view.job;
  const accepted=job.accepted;
  job.cancelling=true;
  api(job.path+'/cancel',{},15000,false,{workspace:view.debug.editor.workspace,payload:'{}'}).catch(error=>{
    if(!batchCurrent(view)||view.job!==job)return;
    // If the first stop arrived before admission, repeat it once the POST
    // has been acknowledged. Never resubmit the execution itself.
    if(error.status===404&&!accepted){
      job.cancelling=false;
      if(job.accepted)batchCancelJob(view);
      return;
    }
    batchError('停止请求未确认。将继续读取当前组的进度，不再提交后续组。');
  });
}

function batchProblem(run){
  return run.status==='FAILED'||run.status==='ERROR';
}
function batchMismatch(run){
  return run.report?.status==='FAILED'&&run.report.failed>0;
}
function batchProgress(view){
  const failed=view.runs.filter(batchProblem).length;
  const success=view.runs.filter(r=>r.status==='SUCCEEDED').length;
  const stopped=view.runs.filter(r=>r.status==='CANCELLED'||r.status==='NOT_STARTED').length;
  const total=view.runs.length;
  const count=view.phase==='running'?`正在测试 ${view.runs.indexOf(view.active)+1} / ${total}`:`共 ${total} 组`;
  const passed=view.runs.filter(r=>r.status==='SUCCEEDED'&&r.report?.status==='PASSED').length;
  const mismatched=view.runs.filter(r=>r.status==='SUCCEEDED'&&r.report?.status==='FAILED').length;
  const unchecked=success-passed-mismatched;
  const stats=[count];
  if(passed||mismatched)stats.push(passed+' 通过',mismatched+' 断言未通过');
  if(unchecked)stats.push(unchecked+' 未配置断言');
  if(failed)stats.push(failed+' 执行失败');
  if(stopped)stats.push(stopped+' 已停止或未运行');
  batchField('progress').textContent=stats.join(' · ');
  batchAction('failed').hidden=!failed||view.phase==='running';
  batchAction('assertion').hidden=!view.runs.some(batchMismatch)||view.phase==='running';
}
function batchGroups(view){
  const names=new Map(view.nodes.map(n=>[n.id,n.name]));
  const list=batchField('groups');
  const focused=document.activeElement?.dataset.batchGroup;
  list.innerHTML=view.runs.map(run=>{
    const {set,status,failed,duration}=run;
    const label={WAITING:'等待中',ERROR:'未能运行',NOT_STARTED:'未运行',SUCCEEDED:'执行成功'}[status]||replayLabel(status);
    const summary=batchGroupSummary(run);
    return `<button type="button" data-batch-group="${esc(set.id)}" data-status="${esc(status)}" data-verdict="${esc(run.report?.status)}"
      aria-pressed="${view.active===run}" ${view.phase==='running'?'disabled':''}>
      <strong>${esc(set.name)}</strong>
      ${flowAssertionBadge(run.report)}
      <span><b>${esc(label)}</b>${Number.isFinite(duration)?' · '+flowElapsed(duration):''}${view.base===run?' · 基准':''}</span>
      ${failed?`<small>失败于 ${esc(names.get(failed)||failed)}</small>`:''}
      ${summary?`<small class="batch-summary">${esc(summary)}</small>`:''}
    </button>`;
  }).join('');
  if(focused)$$('[data-batch-group]',list).find(b=>b.dataset.batchGroup===focused)?.focus({preventScroll:true});
  $('[aria-pressed=true]',list)?.scrollIntoView({block:'nearest'});
}
function batchGroupSummary(run){
  if(!run.total)return '';
  return '经过 '+(run.succeeded+Number(!!run.failed))+' / '+run.total+' 个节点';
}
function batchFinish(view,selected,base){
  const {runs}=view;
  const comparable=runs.filter(r=>r.request&&r.status!=='ERROR');
  view.base=comparable.find(r=>r.set.id===base)||
    comparable.find(r=>r.status==='SUCCEEDED'&&r.report?.status==='PASSED')||
    comparable.find(r=>r.status==='SUCCEEDED')||comparable[0];
  view.active=runs.find(r=>r.set.id===selected)||runs.find(batchMismatch)||runs.find(batchProblem)||
    comparable.find(r=>r!==view.base)||view.base||runs[0];
  batchAction('filter').checked=false;
  const picker=batchField('base');
  picker.innerHTML=comparable.map(r=>`<option value="${esc(r.set.id)}">${esc(r.set.name)}</option>`).join('');
  picker.disabled=!view.base;
  picker.value=view.base?.set.id||'';
  batchPhase(view,'done');
  batchProgress(view);
  batchSelect(view);
}
async function batchSelect(view,keep=null){
  const revision=++view.revision;
  const {base,active}=view;
  view.debug.lastBatch={id:view.id,base:base?.set.id,group:active.set.id};
  batchField('nodes').replaceChildren();
  batchAction('inspect').replaceChildren();
  batchAction('replay').hidden=!active.request||!!(active.error||active.historyError);
  view.comparison=null;
  // A source may have been withdrawn while another group was running.
  // Retain only summaries, then validate both snapshots on each selection.
  for(const run of view.runs)run.data=null;
  batchGroups(view);
  if(active.error||!active.request){
    batchField('compare').textContent=active.error||'已停止批量测试，本组没有运行。';
    return;
  }
  // History may be deleted or lose access between views. Fetch just the two
  // selected snapshots and never persist their contents in browser storage.
  const pair=active===base?[active]:[active,base];
  batchField('compare').textContent='正在读取本组和基准组的执行记录…';
  try{
    const results=await Promise.all(pair.map(run=>{
      const id=encodeURIComponent(run.request);
      return flowSaveRead(view.debug.editor,run.historyError?'/api/workflow-debug/'+id:
        '/api/workflow-executions/'+id+'?source=canvas');
    }));
    if(!batchCurrent(view)||view.revision!==revision)return;
    pair.forEach((run,i)=>run.data=results[i]);
    view.nodes=active.data.definition?.nodes||view.nodes;
    batchGroups(view);
  }catch(error){
    if(!batchCurrent(view)||view.revision!==revision)return;
    batchField('compare').textContent='无法读取对比记录，请重新选择数据组。'+flowSaveMessage(error);
    return;
  }
  view.byId=new Map(view.nodes.map(n=>[n.id,n]));
  const c=view.comparison=flowCompareRuns(view.nodes,base.data,active.data);
  const checks=flowAssertionResults(active.data);
  for(const row of c.rows){
    row.assertions=checks.get(row.id)||[];
    row.mismatches=flowAssertionIssues(row.assertions).length;
  }
  const mismatch=c.rows.find(row=>row.mismatches);
  const absent=[...checks].filter(([id])=>!view.byId.has(id));
  const diff=c.rows.filter(batchDifferent);
  const issue=(!c.failedId&&active.data.error)||active.data.history_error||base.data.history_error||
    (base.data.output_unavailable?'基准组的部分数据已不可用。':'');
  const slower=c.rows.find(r=>r.slower);
  const jump=(id,label)=>id?`<button type="button" class="text-button" data-batch-jump="${esc(id)}">${label}</button>`:'';
  batchField('compare').innerHTML=`<div class="batch-totals">
    <strong>${esc(active.set.name)}</strong>
    <span>总耗时 ${flowElapsed(active.duration)} ${base!==active?batchDelta(c.durationDeltaMs):''}</span></div>
    ${issue?`<p class="batch-warning">${esc(issue)}</p>`:''}
    ${absent.map(([id,rules])=>`<p class="batch-warning">断言节点已移除 · ${esc(id)} · ${esc(rules.map(r=>r.path||'完整输出').join('、'))}</p>`).join('')}
    <div class="batch-links"><span>${diff.length} 个节点有变化或异常</span>${jump(c.failedId,'失败节点')}${jump(mismatch?.id,'断言未通过')}${jump(c.firstChangeId,'首个差异')}${jump(c.slowestId,'最慢节点')}</div>`;
  view.selected=keep&&view.byId.has(keep)?keep:mismatch?.id||c.failedId||slower?.id||c.firstChangeId||c.slowestId||active.data.order.at(-1)||view.nodes[0]?.id;
  batchRows(view);
}
function batchDifferent(row){
  return row.mismatches||row.failed||row.recovered||row.routeChanged||row.outputChanged||row.slower;
}
function batchDelta(ms){
  if(ms==null)return '';
  const sign=ms>0?'+':ms<0?'−':'±';
  return `<span class="batch-delta">${sign}${flowElapsed(Math.abs(ms))}</span>`;
}
function batchNodeState(node,row){
  if(!row)return '无记录';
  if(row.pinned)return flowPinLabel(row);
  const branch=node.type==='if'?(row.routing?.matched??row.output?.matched):null;
  return replayLabel(row.status)+(typeof branch==='boolean'?(branch?' · True':' · False'):'');
}
function batchInputs(view,row){
  if(!row||row.pinned||!['SUCCEEDED','FAILED'].includes(row.status))return '';
  const inputs=row.input_ids??row.inputs.map(input=>input.node_id);
  return inputs.map(id=>view.byId.get(id)?.name||id).join('、');
}
function batchCell(view,node,row,delta=null){
  const inputs=batchInputs(view,row);
  const elapsed=flowNodeElapsed(row);
  return `<span class="batch-cell"><span>${esc(batchNodeState(node,row))}</span>
    ${elapsed?`<b>${elapsed} ${batchDelta(delta)}</b>`:''}${inputs?`<small>来自 ${esc(inputs)}</small>`:''}</span>`;
}
function batchRows(view){
  if(!view.comparison)return;
  const {base,active,comparison}=view;
  const filtered=batchAction('filter').checked;
  const list=batchField('nodes');
  const rows=comparison.rows.filter(r=>!filtered||batchDifferent(r));
  if(!rows.some(r=>r.id===view.selected))view.selected=rows[0]?.id;
  list.innerHTML=`<div class="batch-columns"><span>节点</span><span>基准 · ${esc(base.set.name)}</span><span>当前 · ${esc(active.set.name)}</span></div>`+
    rows.map(row=>{
      const n=view.byId.get(row.id);
      const labels=[row.failed?'执行失败':'',row.recovered?'已恢复':'',row.routeChanged?'路径变化':'',row.outputChanged?'输出变化':'',row.slower?'明显变慢':''].filter(Boolean);
      if(row.mismatches)labels.unshift(row.mismatches+' 条断言未通过');
      else if(row.assertions.length)labels.unshift('断言通过');
      return `<button type="button" data-batch-node="${esc(n.id)}" aria-pressed="${view.selected===n.id}" ${row.failed?'data-failed':''} ${row.mismatches?'data-assert-failed':''}>
        <span><strong>${esc(n.name)}</strong><small>${labels.join(' · ')||esc(flowBuiltinLabel(n)||'智能体')}</small></span>
        ${batchCell(view,n,base.data.nodes[n.id])}
        ${batchCell(view,n,active.data.nodes[n.id],base===active?null:row.deltaMs)}</button>`;
    }).join('');
  if(!rows.length)list.insertAdjacentHTML('beforeend','<p>没有符合条件的节点。</p>');
  batchInspect(view);
}
function batchRaw(row,assertions){
  if(row?.output_unavailable)return '资料已失效，输出不可用';
  return row?.output==null?'无输出':flowAssertionJSON(row.output,assertions);
}
function batchInspect(view){
  const pane=batchAction('inspect');
  const {selected:id,base,active,comparison}=view;
  if(!id||!comparison){pane.replaceChildren();return;}
  for(const b of $$('[data-batch-node]',batchDialog)){
    const selected=b.dataset.batchNode===id;
    b.setAttribute('aria-pressed',String(selected));
    if(selected)b.scrollIntoView({block:'nearest'});
  }
  const node=view.byId.get(id);
  const a=base.data.nodes[id],b=active.data.nodes[id];
  const row=comparison.rows.find(r=>r.id===id);
  const available=flowDesign.nodes.some(n=>n.id===id);
  const canExpect=available&&b?.status==='SUCCEEDED'&&b.output&&!b.output_unavailable&&!active.historyError;
  const problem=b?.error||(row.failed?active.data.error:'');
  const field=value=>value===undefined?'<em>无此字段</em>':json(value);
  let output='';
  if(row.outputChanged){
    const {changes,truncated}=flowOutputDiff(a.output,b.output);
    output=`<h4>输出差异${truncated?' · 前 '+changes.length+' 项':''}</h4>`+
      changes.map(change=>`<div class="batch-change"><code>${esc(change.path)}</code>
        <div><span>基准</span><pre>${field(change.before)}</pre></div>
        <div><span>当前</span><pre>${field(change.after)}</pre></div></div>`).join('');
  }else if(a?.output_unavailable||b?.output_unavailable)output='<p>资料已失效，无法比较输出。</p>';
  else if(a?.output!=null&&b?.output!=null&&base!==active)output='<p>两组的输出内容一致。</p>';
  const raw=(run,item,title)=>`<details ${!row.outputChanged&&run===active?'open':''}>
    <summary>${title} · ${esc(run.set.name)}</summary><pre>${batchRaw(item,run===active?row.assertions:[])}</pre></details>`;
  pane.innerHTML=`<div class="batch-inspect-head"><h3>${esc(node.name)}</h3>
    <button type="button" class="text-button" data-batch-locate ${available?'':'disabled'}>${available?'定位到画布':'已移除'}</button></div>
    <p>${esc(batchNodeState(node,b))} ${flowNodeElapsed(b)} ${base!==active?batchDelta(row.deltaMs):''}</p>
    ${canExpect?'<button type="button" class="text-button" data-expect-open aria-haspopup="dialog">设为预期输出</button><p data-expect-feedback role="status" hidden></p>':''}
    ${problem?`<p class="batch-warning">${esc(problem)}</p>`:''}
    ${flowAssertionOverview(row.assertions,b)}
    ${row.slower?'<p>比基准组慢至少 50%，且多用时至少 100 ms。</p>':''}
    ${problem&&b?.inputs?.length?`<details open><summary>失败时的输入</summary><pre>${json(b.inputs)}</pre></details>`:''}
    ${output}<h4>节点输出</h4>${raw(active,b,'当前')}${base!==active?raw(base,a,'基准'):''}`;
  pane.scrollTop=0;
}

flowForm.addEventListener('click',event=>{
  if(event.target.closest('[data-flow-batch-open],[data-flow-batch-tools]'))openFlowBatch();
});
batchDialog.addEventListener('change',event=>{
  const view=flowBatch;
  if(!view||!batchCurrent(view)||view.phase==='running')return;
  const field=event.target;
  if(field.hasAttribute('data-batch-check'))return batchCount();
  if(field===batchField('past')){
    batchError();
    return field.value?batchRestore(view,field.value):batchSetup(view);
  }
  if(field===batchField('base')){
    view.base=view.runs.find(r=>r.set.id===field.value);
    batchSelect(view);
  }
  if(field===batchAction('filter'))batchRows(view);
});
batchDialog.addEventListener('click',event=>{
  const view=flowBatch;
  const b=event.target.closest('button');
  if(!b||b.disabled||!view||!batchCurrent(view))return;
  const a=b.dataset;
  if('batchStop' in a){
    view.stopping=true;
    b.disabled=true;
    b.textContent='正在停止…';
    return batchCancelJob(view);
  }
  if(view.phase==='running')return;
  if('expectOpen' in a)return flowExpectBatch(view);
  if(a.assertEdit)return flowAssertOpen(view.debug,view.sets.find(s=>s.id===a.assertEdit),view);
  if('batchClose' in a)return batchDialog.close();
  if('batchConfigure' in a){
    batchError();
    batchSetup(view);
    return;
  }
  if('batchAll' in a){
    const fields=$$('[data-batch-check]',batchDialog),checked=fields.some(el=>!el.checked);
    for(const field of fields)field.checked=checked;
    return batchCount();
  }
  if('batchStart' in a)return batchStart(view);
  if('batchFailed' in a||'batchAssertion' in a||a.batchGroup){
    if(a.batchGroup)view.active=view.runs.find(r=>r.set.id===a.batchGroup);
    else{
      const next=view.runs.indexOf(view.active)+1;
      const match='batchAssertion' in a?batchMismatch:batchProblem;
      view.active=view.runs.slice(next).find(match)||view.runs.find(match);
    }
    return batchSelect(view);
  }
  if('batchReplay' in a){
    const replayId=view.active.request;
    batchDialog.close();
    return openFlowReplay({dataset:{flowHistoryOpen:'editor',replayId}});
  }
  if(a.batchNode||a.batchJump){
    view.selected=a.batchNode||a.batchJump;
    if(a.batchJump){
      batchAction('filter').checked=false;
      batchRows(view);
    }else batchInspect(view);
    return;
  }
  if('batchLocate' in a){
    const id=view.selected,node=view.byId.get(id);
    batchDialog.close();
    flowSetMobilePane('canvas',true);
    flowSelectNode(id);
    flowDesignMessage('已定位「'+node.name+'」。在「批量测试」中可继续查看本组结果。');
    $$('[data-flow-select]',flowCanvas).find(el=>el.dataset.flowSelect===id)?.focus({preventScroll:true});
  }
});
batchDialog.addEventListener('cancel',event=>{
  if(flowBatch?.phase==='running')event.preventDefault();
});
batchDialog.addEventListener('close',()=>{
  if(batchDialog.open)return;
  if(flowBatch?.job)batchCancelJob(flowBatch);
  flowBatch=null;
  for(const field of ['choices','groups','base','past','compare','progress','nodes'])batchField(field).replaceChildren();
  batchAction('inspect').replaceChildren();
  batchError();
});
window.addEventListener('focus',()=>{
  const view=flowBatch;
  if(!view||!batchDialog.open)return;
  if(!batchCurrent(view))return batchDialog.close();
  if(view.phase==='done'){
    batchSelect(view,view.selected);
  }
});
function closeFlowBatch(){
  if(batchDialog.open)batchDialog.close();
}
window.addEventListener('hashchange',closeFlowBatch);
$('#flow-editor-dialog').addEventListener('close',closeFlowBatch);
