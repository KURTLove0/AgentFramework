'use strict';

// The browser proposes paths, not values. Saving resolves them from the
// original, authorized output and checks the destination's current version.
const flowExpectDialog=$('#flow-expect-dialog');
const flowExpectForm=$('#flow-expect-form');
const expectControl=key=>$('[data-expect-'+key+']',flowExpectForm);
let flowExpectSession=null;

function flowExpectDebug(debug){
  const id=debug.source,pin=debug.pins.get(id),row=debug.rows.get(id);
  if(debug.tab!=='output'||debug.checking||(!pin&&!row?.request))return;
  const ref=pin?{source:'pin',pin_version:pin.version}:{source:'debug',request_id:row.request};
  flowExpectOpen({debug,id,ref,name:flowDesign.nodes.find(n=>n.id===id)?.name,
    prior:flowSetActive(debug),origin:pin?'当前固定输出':'节点调试'});
}
function flowExpectBatch(batch){
  const run=batch.active,id=batch.selected;
  if(batch.phase!=='done'||!run?.request||!run.data||run.historyError)return;
  flowExpectOpen({batch,debug:batch.debug,id,name:batch.byId.get(id)?.name,prior:run.set,
    ref:{source:'canvas',request_id:run.request},origin:'批量测试 · '+run.set.name});
}
function flowExpectReplay(replay){
  const {detail,selected:id}=replay;
  if(replay.job||replay.starting||replay.tab!=='output'||replayField('pin').hidden)return;
  replayPause();
  replay.replacePin=null;
  replayInspect(replay,false);
  flowExpectOpen({replay,detail,debug:replay.editor?flowDebug:null,id,name:replay.byId.get(id)?.name,
    prior:detail.test_set,ref:{source:detail.source,request_id:detail.request_id},
    origin:detail.test_set?'批量测试 · '+detail.test_set.name:detail.source==='formal'?'正式运行':'画布运行'});
}
function flowExpectCurrent(session){
  if(!session||session!==flowExpectSession||!flowExpectDialog.open)return false;
  const {debug,batch,replay,ref}=session;
  if(debug&&!flowPinCurrent(debug))return false;
  if(batch)return batchCurrent(batch)&&batch.active?.request===ref.request_id;
  if(replay)return replayCurrent(replay)&&replay.id===ref.request_id;
  return debug.source===session.id;
}
async function flowExpectTarget(session){
  const {debug,replay,detail}=session;
  // A history opened outside the editor uses the same draft/saved workflow
  // resolution as pinning, without opening it or changing its fixtures.
  if(!debug)return replayPinTarget(replay,detail);
  const scope=flowPinScope();
  const {sets,pins}=await flowSaveRead(debug.editor,'/api/workflow-pins?'+new URLSearchParams(scope));
  return {scope,sets,pins:new Map(pins.map(p=>[p.node_id,p])),nodes:flowDesign.nodes};
}
async function flowExpectSource({ref,id,debug,replay}){
  if(ref.source==='pin')return null;
  const key=encodeURIComponent(ref.request_id);
  const url=ref.source==='debug'?'/api/workflow-debug/'+key:
    '/api/workflow-executions/'+key+'?source='+ref.source;
  const data=await flowSaveRead(debug?.editor||replay,url);
  const row=data.nodes?.[id];
  if(data.output_unavailable||row?.output_unavailable||row?.status!=='SUCCEEDED'||!row.output){
    throw Error('该节点的输出已不可用，请返回并重新运行。');
  }
  return row.output;
}
function flowExpectError(message=''){
  expectControl('error').textContent=message;
  expectControl('error').hidden=!message;
}
function flowExpectUnavailable(message){
  expectControl('body').hidden=true;
  expectControl('fields').replaceChildren();
  expectControl('save').disabled=true;
  expectControl('count').textContent='';
  flowExpectError(message);
}
function flowExpectOpen(session){
  if(flowExpectDialog.open)return;
  flowExpectSession=session;
  $('#flow-expect-source').textContent=(session.name||session.id)+' · '+session.origin;
  flowExpectError();
  expectControl('body').hidden=true;
  expectControl('count').textContent='正在核对输出与测试组…';
  expectControl('save').disabled=true;
  flowExpectDialog.showModal();
  flowExpectLoad(session);
}
async function flowExpectLoad(session){
  const {id,ref}=session;
  try{
    const [target,output]=await Promise.all([flowExpectTarget(session),flowExpectSource(session)]);
    if(!flowExpectCurrent(session))return;
    const {sets,pins,nodes}=target;
    const node=nodes.find(n=>n.id===id);
    if(!node)throw Error('当前画布已移除此节点，无法生成断言。');
    const pin=pins.get(id);
    if(ref.source==='pin'&&(!pin||pin.version!==ref.pin_version||flowPinBlocked(pin,node))){
      throw Error('固定输出已变化或不可用，请返回画布刷新后再试。');
    }
    session.target=target;
    session.fields=flowExpectedFields(output??pin.output);
    session.selected=new Set(session.fields.filter(f=>!f.dynamic&&!f.invalid).map(f=>f.path));
    session.bindings=Object.fromEntries(nodes.map(n=>[n.id,flowPinBinding(n)]));
    session.pinned=Object.fromEntries([...pins].filter(([key])=>Object.hasOwn(session.bindings,key))
      .map(([key,p])=>[key,p.version]));
    const choice=expectControl('set');
    const prior=session.prior||session.debug&&flowSetActive(session.debug);
    choice.innerHTML=sets.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')+
      '<option value="">＋ 新建测试组</option>';
    choice.value=sets.find(s=>s.id===prior?.id)?.id||'';
    const base=[...(session.name||'节点')].slice(0,38).join('')+' · 预期';
    const names=new Set(sets.map(s=>s.name));
    let name=base;
    for(let i=2;names.has(name);i++)name=base+' '+i;
    expectControl('name').value=name;
    expectControl('search').value='';
    expectControl('body').hidden=false;
    flowExpectDestination(session);
    flowExpectRows(session);
    expectControl('body').scrollTop=0;
    choice.focus({preventScroll:true});
  }catch(error){
    if(!flowExpectCurrent(session))return;
    flowExpectUnavailable(flowSaveMessage(error));
  }
}
// The parent panes refresh on focus. A copy in the selection dialog must
// also disappear if its source has expired, changed, or been withdrawn.
window.addEventListener('focus',async()=>{
  const session=flowExpectSession;
  if(!flowExpectCurrent(session)||session.busy||expectControl('body').hidden)return;
  const {ref,id}=session;
  try{
    if(ref.source==='pin'){
      const pin=(await flowExpectTarget(session)).pins.get(id);
      if(pin?.version!==ref.pin_version||pin.output_unavailable)throw Error('固定输出已变化或不可用。');
    }else await flowExpectSource(session);
  }catch(error){
    if(flowExpectCurrent(session)&&!session.busy)flowExpectUnavailable(flowSaveMessage(error));
  }
});
function flowExpectDestination(session){
  const set=session.set=session.target.sets.find(s=>s.id===expectControl('set').value);
  const name=expectControl('name');
  name.closest('label').hidden=name.disabled=!!set;
  const notes=[];
  if(set?.assertions_unavailable)notes.push('原断言的来源已失效，请先清空原断言，或选择其他组。');
  else if(set){
    const old=set.assertions||[];
    const count=old.filter(r=>r.node_id===session.id&&r.op==='eq').length;
    if(set.id===session.prior?.id&&set.version!==session.prior.version)notes.push('该组已更新，将写入最新版本。');
    if(count)notes.push('将替换此节点的 '+count+' 条「等于」断言。');
    if(old.length>count)notes.push('保留其余 '+(old.length-count)+' 条断言。');
    if(!old.length)notes.push('将添加所选字段的断言，保留本组的测试数据。');
  }else{
    const count=Object.keys(session.pinned).length;
    notes.push(count?'新组将保存当前画布的 '+count+' 个固定输出。':'当前画布没有固定输出，本组将运行完整工作流。');
  }
  if(set?set.node_ids.includes(session.id):Object.hasOwn(session.pinned,session.id)){
    notes.push('本组已固定此节点，运行时将校验固定值。');
  }
  expectControl('hint').textContent=notes.join('');
}


function flowExpectRows(session,more=false){
  const query=expectControl('search').value.trim().toLowerCase();
  const matches=session.matches=session.fields.filter(f=>f.path.toLowerCase().includes(query));
  session.limit=more?session.limit+100:100;
  expectControl('fields').innerHTML=matches.slice(0,session.limit).map(f=>{
    const text=JSON.stringify(f.value);
    const value=text.length<=120?`<code>${esc(text)}</code>`:
      `<details><summary>${esc(text.slice(0,80))}…</summary><code>${esc(text)}</code></details>`;
    return `<div class="expect-row" ${f.dynamic?'data-dynamic':''}>
      <label><input type="checkbox" data-expect-path="${esc(f.path)}" ${session.selected.has(f.path)?'checked':''}
        ${f.invalid?'disabled':''}><span><code>${esc(f.path)}</code>
        ${f.invalid?`<small data-invalid>${esc(f.invalid)}</small>`:f.reason?`<small>${esc(f.reason)}</small>`:''}</span></label>
      ${value}</div>`;
  }).join('')||'<p>没有匹配的字段。</p>';
  const button=expectControl('more');
  button.hidden=matches.length<=session.limit;
  button.textContent='显示更多字段（还有 '+(matches.length-session.limit)+' 个）';
  flowExpectCount(session);
}
function flowExpectCount(session){
  const {fields,matches,selected,set}=session;
  const visible=matches.filter(f=>!f.invalid);
  const dynamic=fields.filter(f=>f.dynamic&&!f.invalid);
  const ignored=dynamic.filter(f=>!selected.has(f.path)).length;
  const all=expectControl('all');
  all.disabled=!visible.length;
  all.textContent=(visible.length&&visible.every(f=>selected.has(f.path))?'取消全选':'全选')+
    (expectControl('search').value.trim()?'匹配项':'');
  expectControl('ignore').hidden=!dynamic.length;
  expectControl('ignore').disabled=ignored===dynamic.length;
  expectControl('note').textContent=dynamic.length?
    `已忽略 ${ignored} / ${dynamic.length} 个动态字段。可勾选需要校验的标识符或时间戳。`:
    '只校验勾选的字段，其他字段的变化不影响这些断言。';
  expectControl('count').textContent=`已选 ${selected.size} / ${fields.length} 个字段 · 逐项判断是否相等`;
  const save=expectControl('save');
  save.disabled=!selected.size||!!set?.assertions_unavailable||(!set&&!expectControl('name').value.trim());
  save.textContent=selected.size?`保存 ${selected.size} 条断言`:'保存断言';
}
function flowExpectToggle(session,ignore){
  const options=ignore?session.fields.filter(f=>f.dynamic):session.matches;
  const check=!ignore&&options.some(f=>!f.invalid&&!session.selected.has(f.path));
  for(const f of options){
    if(check&&!f.invalid)session.selected.add(f.path);
    else session.selected.delete(f.path);
  }
  for(const input of $$('[data-expect-path]',flowExpectForm)){
    input.checked=session.selected.has(input.dataset.expectPath);
  }
  flowExpectCount(session);
}

async function flowExpectSave(session){
  if(!flowExpectCurrent(session)||session.busy||expectControl('save').disabled)return;
  const {target,bindings,ref,id,set,debug,batch,replay}=session;
  const paths=session.fields.filter(f=>session.selected.has(f.path)).map(f=>f.path);
  const destination=set?{set_id:set.id,version:set.version}:
    {name:expectControl('name').value.trim(),pinned:session.pinned};
  session.busy=flowExpectForm.inert=true;
  flowExpectError();
  try{
    const result=await api('/api/workflow-pins/sets/expected',{
      ...target.scope,...destination,bindings,...ref,node_id:id,paths
    });
    if(!flowExpectCurrent(session))return;
    const saved=result.sets.find(s=>s.id===result.saved_set_id);
    if(debug){
      if(!set)debug.lastSet=saved.id;
      flowPinSnapshot(debug,result);
      flowPinRemember();
      flowDebugControls();
      flowDebugRender();
    }
    // Never rewrite a completed run or its historical rule set. Only the
    // next batch setup sees the new version and the new expectations.
    if(batch)batch.sets=result.sets;
    flowExpectDialog.close();
    const note=batch?batchAction('inspect').querySelector('[data-expect-feedback]'):
      replay?replayField('pin-note'):$('[data-flow-pin-note]');
    const message=`已为「${saved.name}」保存 ${paths.length} 条「等于」断言。下次批量测试时生效。`;
    if(note){note.hidden=false;note.textContent=message;}
    if(debug)flowDesignMessage(message);
  }catch(error){
    if(!flowExpectCurrent(session))return;
    if([403,404].includes(error.status)||(set&&error.status===409)){
      flowExpectUnavailable(flowSaveMessage(error)+' 请关闭后重新核对输出和测试组。');
    }else flowExpectError(flowSaveMessage(error));
  }finally{
    session.busy=false;
    if(session===flowExpectSession)flowExpectForm.inert=false;
  }
}
flowExpectForm.addEventListener('submit',event=>{
  event.preventDefault();
  flowExpectSave(flowExpectSession);
});
flowExpectForm.addEventListener('input',event=>{
  const session=flowExpectSession,el=event.target;
  if(!flowExpectCurrent(session)||session.busy||!session.fields)return;
  flowExpectError();
  if(el===expectControl('search'))return flowExpectRows(session);
  if(el===expectControl('set'))flowExpectDestination(session);
  if('expectPath' in el.dataset){
    if(el.checked)session.selected.add(el.dataset.expectPath);
    else session.selected.delete(el.dataset.expectPath);
  }
  flowExpectCount(session);
});
expectControl('search').addEventListener('keydown',event=>{
  if(event.key==='Enter')event.preventDefault();
});
flowExpectForm.addEventListener('click',event=>{
  const button=event.target.closest('button'),session=flowExpectSession;
  if(!button||session?.busy)return;
  const a=button.dataset;
  if('expectClose' in a)return flowExpectDialog.close();
  if(!flowExpectCurrent(session)||!session.fields)return;
  if('expectAll' in a||'expectIgnore' in a)flowExpectToggle(session,'expectIgnore' in a);
  if('expectMore' in a)flowExpectRows(session,true);
});
flowExpectDialog.addEventListener('cancel',event=>{
  if(flowExpectSession?.busy)event.preventDefault();
});
flowExpectDialog.addEventListener('close',()=>{
  if(flowExpectDialog.open)return;
  flowExpectSession=null;
  flowExpectForm.inert=false;
  expectControl('fields').replaceChildren();
  expectControl('set').replaceChildren();
  expectControl('name').value=expectControl('search').value='';
  $('#flow-expect-source').textContent='';
  flowExpectError();
});
for(const parent of [$('#flow-editor-dialog'),batchDialog,replayDialog]){
  parent.addEventListener('close',()=>{
    if(flowExpectDialog.open&&!flowExpectCurrent(flowExpectSession))flowExpectDialog.close();
  });
}
