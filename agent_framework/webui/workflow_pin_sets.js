'use strict';
// A set is a snapshot of all pins in this canvas. The client only sends
// bindings and expected versions. Stored output and provenance stay server-side.
const flowSetDialog=$('#flow-set-dialog');
const flowSetPicker=$('#flow-set-picker');
let flowSetEditor=null;

function flowPinBinding(node){
  return {kind:node.type||'agent',agent_id:node.agent_id||null};
}
function flowSetPayload(debug){
  const bindings=Object.fromEntries(flowDesign.nodes.map(n=>[n.id,flowPinBinding(n)]));
  const pinned=Object.fromEntries([...debug.pins].filter(([id])=>Object.hasOwn(bindings,id)).map(([id,p])=>[id,p.version]));
  return {bindings,pinned};
}
function flowSetNodes(debug){
  return flowDesign.nodes.filter(n=>debug.pins.has(n.id));
}
function flowSetMatches(debug,nodes=flowSetNodes(debug)){
  const valid=new Set(nodes.filter(n=>!flowPinBlocked(debug.pins.get(n.id),n)).map(n=>n.id));
  return debug.sets.filter(set=>(set.members_match??set.active)&&set.node_ids.length===nodes.length&&
    set.node_ids.every(id=>valid.has(id)));
}
function flowSetActive(debug,active=flowSetMatches(debug)){
  // If two snapshots are identical, keep the user's explicit selection.
  return active.find(set=>set.id===debug.lastSet)||active[0];
}
function flowSetBar(debug){
  const bar=$('#flow-set-bar'),count=flowSetNodes(debug).length;
  bar.hidden=!count&&!debug.sets.length;
  if(bar.hidden)return;
  const active=flowSetActive(debug);
  const options=(active?'':`<option value="" disabled>${count?'当前固定 · '+count+' 个':'未固定'}</option>`)+
    debug.sets.map(set=>`<option value="${esc(set.id)}">${esc(set.name)}</option>`).join('');
  if(debug.setOptions!==options){
    flowSetPicker.innerHTML=options;
    debug.setOptions=options;
  }
  flowSetPicker.value=active?.id||'';
  flowSetPicker.title=active?active.name+' · '+count+' 个固定输出':'选择已保存的数据组';
  const button=$('[data-flow-set-manage]',bar);
  button.textContent=active||!count?'管理':'保存为组';
  button.title='保存或管理测试数据组';
  const busy=!!(flowEditorSaving||debug.job||flowPinBusy(debug)||debug.pinReadError);
  flowSetPicker.disabled=busy||!debug.sets.length;
  button.disabled=busy;
}
function flowSetError(message=''){
  const box=$('#flow-set-error');
  box.hidden=!message;
  box.textContent=message;
}
function flowSetRefresh(debug){
  if(!flowSetDialog.open||flowSetEditor?.debug!==debug)return;
  const nodes=flowSetNodes(debug),names=new Map(flowDesign.nodes.map(n=>[n.id,n.name]));
  const summary=$('#flow-set-summary');
  summary.textContent=nodes.length?'当前固定 '+nodes.length+' 个节点 · '+nodes.map(n=>n.name).join('、'):
    '当前没有固定输出。可切换到已保存的数据组，或从执行历史固定输出。';
  $('#flow-set-create').hidden=!nodes.length;
  $('#flow-set-name').disabled=!nodes.length;
  $('#flow-set-library').hidden=!debug.sets.length;
  const matches=flowSetMatches(debug,nodes),selected=flowSetActive(debug,matches);
  $('#flow-set-list').innerHTML=debug.sets.map(set=>{
    const active=selected?.id===set.id;
    const labels=set.node_ids.map(id=>names.get(id)||'已移除的节点').join('、');
    return `<li data-set-id="${esc(set.id)}">
      <div><strong>${esc(set.name)}</strong><small>${labels?set.node_ids.length+' 个节点 · '+esc(labels):'完整执行 · 无固定输出'}</small></div>
      <div class="flow-set-actions">
        ${flowAssertionButton(set)}
        ${active?'<span>使用中</span>':'<button type="button" class="text-button" data-flow-set-action="apply">切换</button>'}
        ${nodes.length&&!matches.includes(set)?'<button type="button" class="text-button" data-flow-set-action="update">覆盖</button>':''}
        <button type="button" class="text-button" data-flow-set-action="delete">删除</button>
      </div></li>`;
  }).join('');
}
function flowSetsReset(){
  if(flowSetDialog.open)flowSetDialog.close();
  flowSetEditor=null;
  $('#flow-set-name').value='';
  for(const el of [flowSetPicker,$('#flow-set-list'),$('#flow-set-summary'),$('#flow-set-confirm p')])el.replaceChildren();
  flowSetError();
}
function flowSetOpen(debug){
  if(!flowPinCurrent(debug)||debug.job||flowEditorSaving||flowPinBusy(debug)||debug.pinReadError)return;
  flowSetEditor={debug};
  flowSetError();
  $('#flow-set-manager').hidden=false;
  $('#flow-set-confirm').hidden=true;
  flowSetDialog.showModal();
  flowSetRefresh(debug);
  if(flowSetNodes(debug).length)$('#flow-set-name').focus();
}
function flowSetConfirm(debug,action,set){
  if(!flowSetDialog.open)flowSetOpen(debug);
  if(flowSetEditor?.debug!==debug)return;
  // Preserve the exact version and current pins the user saw before confirming.
  flowSetEditor.pending={action,set,before:flowSetPayload(debug)};
  const label='「'+set.name+'」';
  const [message,submit]={
    apply:['当前固定数据尚未存为组。切换到'+label+'会替换这些数据。要保留它们，请返回并先保存为组。','确认切换'],
    update:['用当前固定的 '+flowSetNodes(debug).length+' 份输出覆盖'+label+'？原组内容将被替换。','确认覆盖'],
    delete:['删除测试数据组'+label+'？画布上当前固定的输出会保留。','确认删除']
  }[action];
  flowSetError();
  $('#flow-set-manager').hidden=true;
  $('#flow-set-confirm').hidden=false;
  $('#flow-set-confirm p').textContent=message;
  const button=$('[data-flow-set-confirm]');
  button.textContent=submit;
  button.className='button '+(action==='apply'?'primary':'danger');
  $('[data-flow-set-back]').focus();
}
function flowSetChoose(debug,set){
  if(!set||flowPinBusy(debug)||debug.job||flowEditorSaving||debug.pinReadError)return;
  flowSetBar(debug);
  if(!flowSetActive(debug)&&flowSetNodes(debug).length)return flowSetConfirm(debug,'apply',set);
  flowSetWrite(debug,'apply',set);
}
async function flowSetWrite(debug,action,set,before){
  if(!flowPinCurrent(debug)||flowEditorSaving||debug.job||flowPinBusy(debug)||debug.pinReadError)return;
  const modal=flowSetDialog.open;
  const payload={...flowPinScope()};
  if(set)Object.assign(payload,{set_id:set.id,version:set.version});
  if(action!=='delete')Object.assign(payload,before||flowSetPayload(debug));
  if(action==='create'||action==='update')payload.name=set?set.name:$('#flow-set-name').value.trim();
  const path='/api/workflow-pins/sets'+(['apply','delete'].includes(action)?'/'+action:'');
  flowSetError();
  flowPinError();
  debug.pinSaving=true;
  if(modal)flowSetDialog.inert=true;
  flowDebugControls();flowDebugRender();
  try{
    const response=await api(path,payload);
    if(!flowPinCurrent(debug))return;
    if(action!=='delete')debug.lastSet=set?.id||response.sets.find(s=>s.name===payload.name)?.id;
    flowPinSnapshot(debug,response);
    if(action!=='delete')flowPinRemember();
    if(modal)flowSetDialog.close();
    flowDesignMessage(action==='delete'?'已删除数据组，当前固定输出已保留。':action==='apply'?
      '已切换到「'+set.name+'」。运行下游节点即可使用这组数据。':
      '已保存测试数据组「'+payload.name+'」。在调试面板中可随时切换。');
  }catch(error){
    if(!flowPinCurrent(debug))return;
    if(modal){
      flowSetEditor.pending=null;
      $('#flow-set-manager').hidden=false;
      $('#flow-set-confirm').hidden=true;
      flowSetError(flowSaveMessage(error));
    }else flowPinError(flowSaveMessage(error));
    debug.pinSaving=false;
    await flowPinsLoad(debug);
  }finally{
    if(modal&&flowSetEditor?.debug===debug)flowSetDialog.inert=false;
    debug.pinSaving=false;
    if(flowPinCurrent(debug)){flowDebugControls();flowDebugRender();}
  }
}
flowSetPicker.addEventListener('change',()=>{
  const debug=flowDebug;
  flowSetChoose(debug,debug.sets.find(set=>set.id===flowSetPicker.value));
});
$('[data-flow-set-manage]').addEventListener('click',()=>flowSetOpen(flowDebug));
$('#flow-set-form').addEventListener('submit',event=>{
  event.preventDefault();
  if(!flowSetEditor||flowSetEditor.pending)return;
  if(!$('#flow-set-name').value.trim())return flowSetError('请输入数据组名称。');
  flowSetWrite(flowSetEditor.debug,'create');
});
flowSetDialog.addEventListener('click',event=>{
  const b=event.target.closest('button'),editor=flowSetEditor;
  if(!b||!editor||b.disabled||flowPinBusy(editor.debug))return;
  const {debug,pending}=editor;
  if(b.dataset.assertEdit)return flowAssertOpen(debug,debug.sets.find(s=>s.id===b.dataset.assertEdit));
  if('flowSetBack' in b.dataset){
    editor.pending=null;
    $('#flow-set-confirm').hidden=true;
    $('#flow-set-manager').hidden=false;
    flowSetRefresh(debug);
    return;
  }
  if('flowSetConfirm' in b.dataset&&pending)return flowSetWrite(debug,pending.action,pending.set,pending.before);
  if(b.dataset.flowSetAction){
    const set=debug.sets.find(s=>s.id===b.closest('[data-set-id]').dataset.setId);
    if(!set)return;
    if(b.dataset.flowSetAction==='apply')flowSetChoose(debug,set);
    else flowSetConfirm(debug,b.dataset.flowSetAction,set);
  }
});
flowSetDialog.addEventListener('cancel',event=>{
  if(flowSetEditor?.debug.pinSaving)event.preventDefault();
});
flowSetDialog.addEventListener('close',()=>{
  if(flowSetDialog.open)return;
  flowSetDialog.inert=false;
  flowSetEditor=null;
  $('#flow-set-name').value='';
  $('#flow-set-list').replaceChildren();
  flowSetError();
});
