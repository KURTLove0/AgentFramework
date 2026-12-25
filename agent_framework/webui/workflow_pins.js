'use strict';
// Pins are private test fixtures. The draft only stores its opaque scope ID.
// Execution requests name versions, never supply trusted outputs.
const flowPinDialog=$('#flow-pin-dialog');
const flowPinText=$('#flow-pin-json');
let flowPinEditing=null;
function flowPinScope(){
  const id=flowForm.dataset.id;
  return id?{workflow_id:id}:{history_id:flowDesign.historyId};
}
function flowPinCurrent(debug){
  return flowDebug===debug&&flowSaveCurrent(debug.editor);
}
function flowPinError(message='',editor=false){
  const box=$(editor?'#flow-pin-json-error':'#flow-pin-error');
  box.hidden=!message;
  box.textContent=message;
  if(editor)flowPinText.setAttribute('aria-invalid',String(!!message));
}
function flowPinBusy(debug=flowDebug){
  return !!(debug?.pinLoading||debug?.pinSaving);
}
function flowPinBlocked(pin,node){
  if(pin.output_unavailable)return '固定数据的来源已失效，请取消固定后重新运行。';
  if(pin.kind!==(node.type||'agent')||(node.agent_id||null)!==(pin.agent_id||null)){
    return '节点绑定已改变，请取消原来的固定数据。';
  }
  return '';
}
function flowPinLabel(row){
  if(row.output_unavailable)return '固定已失效';
  if(row.status==='SKIPPED')return '固定 · 已跳过';
  if(row.status==='BLOCKED')return '固定 · 未执行';
  if(typeof row.output?.matched==='boolean')return row.output.matched?'已固定 · True':'已固定 · False';
  if(row.pin_edited)return '已固定 · 已编辑';
  return '已固定';
}
// Keep the pinned preview accessible after clearing a debug run. It must not
// turn an unvisited branch into a traversed edge in the execution overlay.
function flowDisplayRow(id){
  const row=flowDebug?.rows.get(id),pin=flowDebug?.pins?.get(id);
  if(!pin)return row;
  const node=flowDesign.nodes.find(n=>n.id===id);
  if(!node)return;
  const blocked=flowPinBlocked(pin,node);
  const inactive=['SKIPPED','BLOCKED'].includes(row?.status);
  return {status:blocked?'FAILED':inactive?row.status:'SUCCEEDED',pinned:true,pin_edited:pin.edited,
    output_unavailable:!!blocked,output:blocked?null:pin.output,inputs:[]};
}
function flowPinRender(debug,node,row){
  const actions=$('#flow-pin-actions'),pin=debug.pins.get(node.id);
  const canPin=!pin&&row?.request&&row.status==='SUCCEEDED'&&row.output&&!row.output_unavailable&&!row.checkFailed;
  actions.hidden=!pin&&!canPin;
  if(actions.hidden)return;
  const issue=pin&&flowPinBlocked(pin,node);
  $('[data-flow-pin]',actions).hidden=!canPin;
  $('[data-flow-pin-label]',actions).hidden=!pin;
  $('[data-flow-pin-label] strong',actions).textContent=pin?(pin.edited?'已固定 · 已编辑':'已固定'):'';
  $('[data-flow-pin-edit]',actions).hidden=!pin||!!issue;
  $('[data-flow-unpin]',actions).hidden=!pin;
  $('[data-expect-open]',actions).hidden=debug.tab!=='output'||!!issue||(!canPin&&!pin);
  $('[data-flow-pin-note]',actions).textContent=issue||(pin?'画布调试直接使用此输出，正式运行不受影响。':
    '固定后，调试下游可跳过此节点和不再需要的上游。');
  for(const button of $$('button',actions))button.disabled=!!(flowEditorSaving||debug.job||flowPinBusy(debug)||debug.checking||debug.pinReadError);
}
function flowPinsApply(debug,pins){
  const changed=new Set();
  for(const [id,pin] of pins){
    const old=debug.pins.get(id);
    if(old?.version!==pin.version||old.output_unavailable!==pin.output_unavailable)changed.add(id);
  }
  for(const id of debug.pins.keys())if(!pins.has(id))changed.add(id);
  debug.pins=pins;
  if(!changed.size)return;
  // Downstream data from another pin version must stop being draggable.
  for(const id of changed)debug.rows.delete(id);
  flowDebugSync(changed);
  if(flowPinEditing?.debug===debug&&changed.has(flowPinEditing.id)&&!debug.pinSaving){
    flowPinDialog.close();
    flowPinError('固定数据已变化或不可用，请重新打开后核对。');
  }
}
function flowPinSnapshot(debug,{pins,sets=[]}){
  debug.sets=sets;
  flowPinsApply(debug,new Map(pins.map(pin=>[pin.node_id,pin])));
  flowSetRefresh(debug);
}
function flowPinRemember(){
  if(!flowForm.dataset.id){
    flowDesign.hasHistory=true;
    persistFlowDraft();
  }
}
function flowPinsReset(){
  flowSetsReset();
  if(flowPinDialog.open)flowPinDialog.close();
  $('#flow-pin-load-error').hidden=true;
  $('#flow-pin-actions').hidden=true;
  flowPinError();
}
async function flowPinsLoad(debug){
  if(debug.pinLoading)return debug.pinLoading.catch(()=>{});
  if(!flowPinCurrent(debug)||debug.pinSaving||debug.job)return;
  const path='/api/workflow-pins?'+new URLSearchParams(flowPinScope());
  const pending=debug.pinLoading=flowSaveRead(debug.editor,path);
  if(debug.open&&debug.pins.has(debug.source))flowDebugRender();
  try{
    const snapshot=await pending;
    if(!flowPinCurrent(debug))return;
    debug.pinReadError=false;
    $('#flow-pin-load-error').hidden=true;
    flowPinSnapshot(debug,snapshot);
  }catch(error){
    if(!flowPinCurrent(debug))return;
    debug.pinReadError=true;
    const warning=$('#flow-pin-load-error');
    $('span',warning).textContent='无法核对固定数据，已暂停画布调试。'+flowSaveMessage(error);
    warning.hidden=false;
    if(flowPinEditing?.debug===debug)flowPinDialog.close();
  }finally{
    debug.pinLoading=null;
    if(flowPinCurrent(debug)){flowDebugControls();flowDebugRender();}
  }
}
async function flowPinWrite(debug,id,payload,remove=false){
  if(!flowPinCurrent(debug)||flowPinBusy(debug)||debug.job||flowEditorSaving)return;
  const editing=flowPinEditing?.debug===debug;
  flowPinError('',editing);
  debug.pinSaving=true;
  if(editing)flowPinLock(true);
  flowDebugControls();flowDebugRender();
  try{
    const response=await api('/api/workflow-pins'+(remove?'/delete':''),{...flowPinScope(),node_id:id,...payload});
    if(!flowPinCurrent(debug))return;
    const pins=new Map(debug.pins);
    if(remove)pins.delete(id);
    else pins.set(id,response);
    flowPinsApply(debug,pins);
    if(!remove)flowPinRemember();
    if(editing)flowPinDialog.close();
    debug.tab='output';
    flowDesignMessage(remove?'已取消固定。下次调试将重新获取此节点的输出。':
      '已保存固定输出。运行下游节点即可使用，正式工作流不会读取固定数据。');
    if(debug.sets.length){
      debug.pinSaving=false;
      await flowPinsLoad(debug);
    }
  }catch(error){
    if(!flowPinCurrent(debug))return;
    flowPinError(flowSaveMessage(error),editing);
    if([403,404,409].includes(error.status)||!error.status||error.status>=500){
      debug.pinSaving=false;
      await flowPinsLoad(debug);
      if(!editing&&!remove&&flowPinCurrent(debug)&&[403,404].includes(error.status))await flowDebugRecheck();
    }
  }finally{
    debug.pinSaving=false;
    if(editing&&flowPinEditing?.debug===debug)flowPinLock(false);
    if(flowPinCurrent(debug)){flowDebugControls();flowDebugRender();}
  }
}
function flowPinLock(busy){
  for(const button of $$('button',flowPinDialog))button.disabled=busy;
  flowPinText.readOnly=busy;
}
function flowPinEdit(debug,pin){
  const node=flowDesign.nodes.find(n=>n.id===pin.node_id);
  if(!node||flowPinBlocked(pin,node))return;
  flowPinEditing={debug,id:node.id,version:pin.version,initial:JSON.stringify(pin.output,null,2)};
  flowPinText.value=flowPinEditing.initial;
  $('#flow-pin-name').textContent=node.name;
  $('#flow-pin-tip').textContent=(node.type==='if'?'matched 必须为 true 或 false，决定命中的出口。':'')+
    '最多 48,000 字节。可移除引用，不能伪造来源。';
  flowPinLock(false);
  flowPinError('',true);
  flowPinDialog.showModal();
  flowPinText.focus();
  flowPinText.setSelectionRange(0,0);
  flowPinText.scrollTop=0;
}
function flowPinParse(){
  let output;
  try{output=JSON.parse(flowPinText.value);}
  catch(error){
    flowPinError('JSON 格式无效。'+error.message,true);
    flowPinText.focus();
    return;
  }
  if(!output||typeof output!=='object'||Array.isArray(output)||!Object.keys(output).length){
    flowPinError('请输入非空 JSON 对象。',true);
    return;
  }
  flowPinError('',true);
  return output;
}
$('#flow-pin-form').addEventListener('submit',event=>{
  event.preventDefault();
  const edit=flowPinEditing,output=flowPinParse();
  if(edit&&output)flowPinWrite(edit.debug,edit.id,{version:edit.version,output});
});
flowPinText.addEventListener('input',()=>flowPinError('',true));
flowPinText.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&!event.isComposing){
    event.preventDefault();
    $('#flow-pin-form').requestSubmit();
  }
});
$('[data-flow-pin-reset]').addEventListener('click',()=>{
  flowPinText.value=flowPinEditing.initial;
  flowPinError('',true);
});
$('[data-flow-pin-format]').addEventListener('click',()=>{
  const output=flowPinParse();
  if(output)flowPinText.value=JSON.stringify(output,null,2);
});
flowPinDialog.addEventListener('cancel',event=>{
  if(flowPinEditing?.debug.pinSaving)event.preventDefault();
});
flowPinDialog.addEventListener('close',()=>{
  if(flowPinDialog.open)return;
  flowPinText.value='';
  $('#flow-pin-name').textContent='';
  flowPinError('',true);
  flowPinEditing=null;
});
$('[data-flow-pin-refresh]').addEventListener('click',()=>flowPinsLoad(flowDebug));
$('#flow-pin-actions').addEventListener('click',event=>{
  const b=event.target.closest('button'),debug=flowDebug;
  if(!b||b.disabled||!debug||debug.job||flowPinBusy())return;
  const id=debug.source,old=debug.pins.get(id),row=debug.rows.get(id);
  if('expectOpen' in b.dataset)return flowExpectDebug(debug);
  if('flowPin' in b.dataset&&row?.request&&!old)flowPinWrite(debug,id,{request_id:row.request});
  if('flowPinEdit' in b.dataset&&old)flowPinEdit(debug,old);
  if('flowUnpin' in b.dataset&&old)flowPinWrite(debug,id,{version:old.version},true);
});

// Match the worker's backwards traversal for the permission dialog. The worker
// independently verifies every version and the required models before dispatch.
function flowPinPlan(nodes,start,pins){
  const byId=new Map(nodes.map(n=>[n.id,n])),pinned={};
  if(!pins.size&&!start)return {live:nodes,pinned};
  const order=[...flowGraphLevels(nodes).keys()];
  const sinks=new Set(start?[start]:byId.keys());
  for(const id of order){
    const parents=byId.get(id).depends_on;
    if(start&&parents.some(p=>sinks.has(p)))sinks.add(id);
  }
  for(const n of nodes)for(const parent of n.depends_on)sinks.delete(parent);
  if(start)sinks.add(start);
  const behind=new Map(),ports=new Map();
  for(const id of order.reverse()){
    const n=byId.get(id),pin=pins.get(id);
    // One fixed output after reconvergence cuts both arms, even when the
    // branches have extra parents. Distinct fixtures still need routing.
    if(behind.has(id)&&n.type==='if'){
      const yes=ports.get(id)?.get('true'),no=ports.get(id)?.get('false');
      if(pin||yes&&no&&(yes.size!==no.size||[...yes].some(key=>!no.has(key))))sinks.add(id);
    }
    if(sinks.has(id)&&pin){
      const issue=flowPinBlocked(pin,n);
      if(issue)throw Error('「'+n.name+'」'+issue);
      pinned[id]=pin.version;
    }
    if(sinks.has(id)&&!pin){
      for(const parent of n.depends_on)sinks.add(parent);
      for(const value of [n.goal,n.condition?.value,n.retrieval?.query]){
        if(typeof value==='string')for(const match of value.matchAll(flowVariablePattern))sinks.add(match[1]);
      }
    }else if(sinks.has(id)||behind.has(id)){
      const cuts=sinks.has(id)?[id]:behind.get(id);
      for(const parent of n.depends_on){
        if(!behind.has(parent))behind.set(parent,new Set());
        const port=n.input_ports?.[parent];
        if(port){
          if(!ports.has(parent))ports.set(parent,new Map());
          if(!ports.get(parent).has(port))ports.get(parent).set(port,new Set());
        }
        for(const key of cuts){
          behind.get(parent).add(key);
          if(port)ports.get(parent).get(port).add(key);
        }
      }
    }
  }
  return {live:nodes.filter(n=>sinks.has(n.id)&&!pins.has(n.id)),pinned};
}
