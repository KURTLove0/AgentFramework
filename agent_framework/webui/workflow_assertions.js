'use strict';
// The worker is the authority for verdicts. These helpers only display its
// frozen results beside values from the same authorized execution snapshot.
const flowAssertionOps={
  eq:'等于',ne:'不等于',contains:'包含',not_contains:'不包含',
  gt:'大于',gte:'大于或等于',lt:'小于',lte:'小于或等于',exists:'存在',not_exists:'不存在'
};
function flowAssertionNeedsValue(op){
  return op!=='exists'&&op!=='not_exists';
}
function flowAssertionButton(set){
  const count=set.assertions?.length||0;
  return `<button type="button" class="text-button" data-assert-edit="${esc(set.id)}" aria-haspopup="dialog"
    aria-label="${esc(set.name)} · 预期输出与断言">${set.assertions_unavailable?'断言不可用':count?count+' 条断言':'配置断言'}</button>`;
}
function flowAssertionBadge(report){
  if(!report)return '';
  const result=report.total||report.status==='CANCELLED'?report.status:'UNCHECKED';
  let text='未配置断言';
  if(result==='CANCELLED')text='测试已停止';
  if(result==='PASSED')text='断言通过 · '+report.passed+' 条';
  if(result==='FAILED')text=report.failed?`断言未通过 · ${report.failed} / ${report.total} 条失败`:'测试未通过 · 执行失败';
  return `<span class="flow-verdict" data-result="${esc(result)}">${esc(text)}</span>`;
}
function flowAssertionResults(data){
  const byNode=new Map();
  if(!data?.output_unavailable&&!data?.assertion_report?.output_unavailable){
    for(const rule of data?.assertion_report?.results||[]){
      if(!byNode.has(rule.node_id))byNode.set(rule.node_id,[]);
      byNode.get(rule.node_id).push(rule);
    }
  }
  return byNode;
}
// Match the declarative key/index grammar. Never walk prototypes or evaluate
// a path as JavaScript. Empty paths refer to the whole JSON value.
function flowAssertionKeys(path){
  if(path.startsWith('.'))throw Error('字段路径不能以点开头。');
  const token=/(?:^|\.)([A-Za-z_$][\w$]*)|\[(0|[1-9][0-9]*)\]|\[("(?:[^"\\]|\\.)*")\]/y;
  const keys=[];
  while(token.lastIndex<path.length){
    const match=token.exec(path);
    if(!match)throw Error('字段路径无效。请填写 content、items[0].title 或 ["交付.结果"]。');
    keys.push(match[1]??(match[2]===undefined?JSON.parse(match[3]):Number(match[2])));
  }
  return keys;
}
function flowAssertionLookup(value,keys){
  for(const key of keys){
    if(!value||typeof value!=='object'||Array.isArray(value)!==(typeof key==='number')||
      !Object.hasOwn(value,key))return undefined;
    value=value[key];
  }
  return value;
}
function flowAssertionIssues(rules){
  return rules?.filter(r=>!r.passed)||[];
}
function flowAssertionOverview(rules,entry){
  if(!rules?.length||entry?.output_unavailable)return '';
  const failures=flowAssertionIssues(rules);
  const missing=entry?.status!=='SUCCEEDED'||entry.output==null;
  const value=x=>x===undefined?'<em>缺少该字段</em>':json(x);
  const items=failures.map(rule=>{
    const fields=rule.fields.length?rule.fields:[rule.path];
    const prefix=flowAssertionKeys(rule.path);
    return fields.map(path=>{
      const keys=flowAssertionKeys(path);
      const actual=flowAssertionLookup(entry?.output,keys);
      const expected=flowAssertionLookup(rule.expected,keys.slice(prefix.length));
      const op=flowAssertionOps[rule.op];
      return `<div data-assert-mismatch>
        <div class="assert-field"><mark>${esc(path||'完整输出')}</mark><span>${esc(rule.message)}</span></div>
        <div><span>预期</span><code>${flowAssertionNeedsValue(rule.op)?
          (expected===undefined?'不应有该字段':op+' '+value(expected)):'此字段'+op}</code></div>
        <div><span>实际</span><code>${missing?'<em>没有可用输出</em>':value(actual)}</code></div>
      </div>`;
    }).join('')+(fields.length>=80?'<p>每条断言最多展示 80 个差异字段。</p>':'');
  }).join('');
  const passed=rules.filter(r=>r.passed);
  return `<div class="assert-report">
    <strong data-ok="${!failures.length}">断言${failures.length?'未通过':'通过'} · ${passed.length} / ${rules.length}</strong>
    ${items}
    ${passed.length?`<details><summary>查看已通过的规则</summary>${passed.map(r=>
      `<p><code>${esc(r.path||'完整输出')}</code> ${flowAssertionOps[r.op]} ${flowAssertionNeedsValue(r.op)?value(r.expected):''}</p>`
    ).join('')}</details>`:''}</div>`;
}
// Preserve the raw JSON text (including indentation) for copying while
// marking only the exact mismatched fields. Absent keys appear in the report.
function flowAssertionJSON(output,rules){
  const paths=flowAssertionIssues(rules).flatMap(r=>r.fields);
  if(!paths.length)return json(output);
  const marked=new Set(paths.map(path=>JSON.stringify(flowAssertionKeys(path))));
  function render(value,keys){
    if(marked.has(JSON.stringify(keys)))return '<mark>'+json(value)+'</mark>';
    if(value===null||typeof value!=='object')return json(value);
    const array=Array.isArray(value);
    const indent='  '.repeat(keys.length);
    const entries=Object.keys(value).map(key=>{
      const label=array?'':json(key)+': ';
      return indent+'  '+label+render(value[key],[...keys,array?Number(key):key]);
    });
    return (array?'[':'{')+(entries.length?'\n'+entries.join(',\n')+'\n'+indent:'')+(array?']':'}');
  }
  return render(output,[]);
}

const flowAssertDialog=$('#flow-assert-dialog');
const flowAssertForm=$('#flow-assert-form');
const flowAssertList=$('#flow-assert-list');
let flowAssertionEditor=null;
function flowAssertionError(message='',reload=false){
  $('#flow-assert-notice').hidden=!message;
  $('#flow-assert-error').textContent=message;
  $('[data-assert-reload]',flowAssertDialog).hidden=!reload;
}
function flowAssertCount(){
  const rows=$$('[data-assert-row]',flowAssertList);
  rows.forEach((row,i)=>$('[data-assert-number]',row).textContent='规则 '+(i+1));
  $('#flow-assert-count').textContent=rows.length?rows.length+' 条规则 · 全部满足':'保存后将清空本组断言';
  $('[data-assert-save]',flowAssertForm).textContent=rows.length?'保存断言':'清空断言';
}
function flowAssertRowOptions(row){
  const node=flowDesign.nodes.find(n=>n.id===$('[data-assert-node]',row).value);
  // Suggestions are schema hints, never inferred from another group's outputs.
  const source=node?.type==='if'?flowConditionAgent(node):node;
  const fields=flowOutputFields[source?.type]||flowOutputFields.agent;
  const paths=[...(node?.type==='if'?['matched']:[]),...fields].filter(key=>key!=='citations_count');
  $('datalist',row).innerHTML=paths.map(key=>`<option value="${esc(key.replaceAll('[]','[0]'))}">${esc(flowVariableLabels[key])}</option>`).join('');
  const op=$('[data-assert-op]',row).value;
  const expected=$('[data-assert-expected]',row);
  expected.disabled=!flowAssertionNeedsValue(op);
  expected.closest('label').hidden=expected.disabled;
  expected.placeholder=['gt','lt','gte','lte'].includes(op)?'输入数字，例如 3':
    ['contains','not_contains'].includes(op)?'输入要匹配的文本或数组成员':'例如 true、"通过" 或 {"count": 2}';
}
function flowAssertAdd(rule){
  const row=document.createElement('section');
  row.dataset.assertRow='';
  const list='assert-paths-'+crypto.randomUUID();
  const nodeId=rule?.node_id||flowDesign.selected||flowDesign.nodes[0]?.id;
  const removed=!flowDesign.nodes.some(n=>n.id===nodeId);
  row.innerHTML=`<div class="assert-row-head">
      <strong data-assert-number></strong><button type="button" class="text-button" data-assert-remove>删除</button>
    </div>
    <div class="assert-criteria">
      <label>输出节点<select data-assert-node data-no-picker>
        ${removed?`<option value="${esc(nodeId)}">已移除 · ${esc(nodeId)}</option>`:''}
        ${flowDesign.nodes.map((node,index)=>`<option value="${esc(node.id)}">${index+1} · ${esc(node.name||node.id)}</option>`).join('')}
      </select></label>
      <label>输出字段<input data-assert-path list="${list}" placeholder="留空匹配完整输出" maxlength="1024" autocomplete="off" spellcheck="false"></label>
      <datalist id="${list}"></datalist>
      <label>判断方式<select data-assert-op data-no-picker>${Object.entries(flowAssertionOps).map(([op,label])=>
        `<option value="${op}">${label}</option>`).join('')}</select></label>
    </div>
    <label class="assert-expected">预期值<textarea data-assert-expected rows="2" spellcheck="false" autocomplete="off" autocorrect="off"></textarea></label>`;
  $('[data-assert-node]',row).value=nodeId;
  $('[data-assert-op]',row).value=rule?.op||'eq';
  $('[data-assert-path]',row).value=rule?.path||'';
  if(rule&&Object.hasOwn(rule,'expected')){
    const field=$('[data-assert-expected]',row);
    field.value=JSON.stringify(rule.expected,null,2);
    field.rows=Math.min(8,Math.max(2,field.value.split('\n').length));
  }
  flowAssertList.append(row);
  flowAssertRowOptions(row);
  return row;
}
function flowAssertRender(set){
  flowAssertionEditor.set=set;
  $('#flow-assert-name').textContent=set.name;
  flowAssertList.replaceChildren();
  if(set.assertions_unavailable)flowAssertionError('该组的资料已失效，原断言已隐藏。可以清空断言，或返回更新测试组。');
  else{
    flowAssertionError();
    if(set.assertions?.length)set.assertions.forEach(flowAssertAdd);
    else flowAssertAdd();
  }
  $('[data-assert-add]',flowAssertForm).disabled=!!set.assertions_unavailable;
  flowAssertCount();
  $('.dialog-body',flowAssertForm).scrollTop=0;
}
function flowAssertOpen(debug,set,batch=null){
  if(!set||flowAssertDialog.open||!flowPinCurrent(debug)||debug.job||debug.pinSaving||flowEditorSaving)return;
  flowAssertionEditor={debug,batch,set,scope:flowPinScope(),busy:false};
  flowAssertRender(set);
  flowAssertDialog.showModal();
  $('[data-assert-node]',flowAssertForm)?.focus({preventScroll:true});
}
function flowAssertCurrent(editor){
  return editor===flowAssertionEditor&&flowAssertDialog.open&&flowPinCurrent(editor.debug)&&
    (editor.batch?batchCurrent(editor.batch):flowSetDialog.open);
}
function flowAssertValue(raw){
  const text=raw.trim();
  if(!text)throw Error('请填写预期值。空字符串可填 ""。');
  try{
    return JSON.parse(text,(_,value)=>{
      if(typeof value==='number'&&(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value))){
        throw Error('数字超出可精确表示的范围。');
      }
      return value;
    });
  }catch(error){
    if(!(error instanceof SyntaxError))throw error;
    if(/^[\["{]/.test(text))throw Error('预期值的 JSON 格式无效，请核对引号与括号。');
    return text;
  }
}
function flowAssertRead(row,index){
  let field=$('[data-assert-node]',row);
  try{
    const node_id=field.value;
    if(!flowDesign.nodes.some(n=>n.id===node_id))throw Error('该节点已移除，请改选节点或删除规则。');
    field=$('[data-assert-path]',row);
    const path=field.value.trim();
    if(flowAssertionKeys(path).length>32)throw Error('字段路径不能超过 32 层。');
    const op=$('[data-assert-op]',row).value;
    const rule={node_id,path,op};
    if(flowAssertionNeedsValue(op)){
      field=$('[data-assert-expected]',row);
      rule.expected=flowAssertValue(field.value);
      if(['gt','gte','lt','lte'].includes(op)&&typeof rule.expected!=='number')throw Error('数值比较需要填写数字。');
      if(['contains','not_contains'].includes(op)&&rule.expected==='')throw Error('包含判断需要非空预期值。');
    }
    return rule;
  }catch(error){
    field.setAttribute('aria-invalid','true');
    field.focus();
    throw Error('第 '+(index+1)+' 条断言，'+error.message);
  }
}
async function flowAssertWrite(reload){
  const editor=flowAssertionEditor;
  if(!editor||editor.busy||!flowAssertCurrent(editor))return;
  const {set,scope,debug,batch}=editor;
  let assertions;
  flowAssertionError();
  if(!reload){
    try{assertions=$$('[data-assert-row]',flowAssertForm).map(flowAssertRead);}
    catch(error){flowAssertionError(error.message);return;}
  }
  editor.busy=true;
  flowAssertForm.inert=true;
  try{
    const response=reload?await flowSaveRead(debug.editor,'/api/workflow-pins?'+new URLSearchParams(scope)):
      await api('/api/workflow-pins/sets/assertions',{...scope,set_id:set.id,version:set.version,
        bindings:flowSetPayload(debug).bindings,assertions});
    if(!flowAssertCurrent(editor))return;
    const fresh=response.sets.find(group=>group.id===set.id);
    flowPinSnapshot(debug,response);
    flowDebugControls();
    flowDebugRender();
    if(!fresh)throw Error('测试组已被删除，请关闭设置并重新打开批量测试。');
    if(batch){
      // Keep all other reviewed versions and the user's checkbox selection.
      batch.sets=batch.sets.map(group=>group.id===set.id?fresh:group);
      const button=$$('[data-assert-edit]',batchDialog).find(b=>b.dataset.assertEdit===fresh.id);
      if(button)button.outerHTML=flowAssertionButton(fresh);
    }
    if(reload)flowAssertRender(fresh);
    else{
      flowAssertDialog.close();
      flowDesignMessage('已更新「'+set.name+'」的断言。下次批量测试时生效。');
    }
  }catch(error){
    if(flowAssertCurrent(editor))flowAssertionError(flowSaveMessage(error),error.status===409||!error.status||error.status>=500);
  }finally{
    editor.busy=false;
    if(editor===flowAssertionEditor)flowAssertForm.inert=false;
  }
}
flowAssertForm.addEventListener('submit',event=>{
  event.preventDefault();
  flowAssertWrite(false);
});
flowAssertForm.addEventListener('input',event=>event.target.removeAttribute('aria-invalid'));
flowAssertForm.addEventListener('change',event=>{
  if(event.target.matches('[data-assert-op],[data-assert-node]'))flowAssertRowOptions(event.target.closest('[data-assert-row]'));
});
flowAssertForm.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button||flowAssertionEditor?.busy)return;
  const data=button.dataset;
  if('assertClose' in data)return flowAssertDialog.close();
  if('assertReload' in data)return flowAssertWrite(true);
  if('assertAdd' in data){
    const row=flowAssertAdd();
    flowAssertCount();
    $('[data-assert-node]',row).focus();
    row.scrollIntoView({block:'nearest'});
  }
  if('assertRemove' in data){
    const row=button.closest('[data-assert-row]');
    const next=row.nextElementSibling||row.previousElementSibling;
    row.remove();
    flowAssertCount();
    (next?$('[data-assert-node]',next):$('[data-assert-add]',flowAssertForm)).focus();
  }
});
flowAssertDialog.addEventListener('cancel',event=>{
  if(flowAssertionEditor?.busy)event.preventDefault();
});
flowAssertDialog.addEventListener('close',()=>{
  if(flowAssertDialog.open)return;
  const editor=flowAssertionEditor;
  flowAssertionEditor=null;
  flowAssertForm.inert=false;
  flowAssertList.replaceChildren();
  $('#flow-assert-name').textContent='';
  flowAssertionError();
  const parent=editor?.batch?batchDialog:flowSetDialog;
  if(editor&&parent.open)$$('[data-assert-edit]',parent).find(b=>b.dataset.assertEdit===editor.set.id)?.focus({preventScroll:true});
});
for(const parent of [flowSetDialog,batchDialog]){
  parent.addEventListener('close',()=>{
    if(!parent.open&&flowAssertDialog.open)flowAssertDialog.close();
  });
}
