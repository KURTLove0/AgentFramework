'use strict';
// Templates use stable node IDs. User-facing labels follow renames, and only
// the executor resolves values from the current run's verified outputs.
// Mirror workflow_rules. Match registered suffixes so dotted IDs remain
// unambiguous. The only runtime selectors are keys and numeric array indexes.
const flowOutputFields=(()=>{
  const common=['content','citations_count','citations','citations[]','citations[].asset_ref','citations[].content_hash'];
  const agentCitations=['citations[].quote','citations[].evidence_ref'];
  const data=[...common,'items','items[]','items[].content','count','citations[].title'];
  return {
    agent:new Set([...common,...agentCitations,'answer','question','title','risk_level','limitations','limitations[]',
      'change_id','source_version','task_ref','standard_ref','sections','sections.summary','sections.impact',
      'sections.risks','sections.test_results','sections.rollback','sections.recommendation','claims','claims[]',
      'claims[].path','claims[].evidence_ref','claims[].value','claims[].value[]','claims[].value.passed','claims[].value.failed']),
    retrieval:new Set([...data,'items[].title','items[].ref']),
    merge:new Set([...data,...agentCitations,'items[].node_id'])
  };
})();
const flowPathPattern=[...new Set(['matched',...flowOutputFields.agent,...flowOutputFields.retrieval,...flowOutputFields.merge])]
  .map(path=>path.replaceAll('.','\\.').replaceAll('[]','\\[(?:0|[1-9][0-9]*)\\]')).join('|');
const flowVariablePattern=new RegExp('\\{\\{\\s*nodes\\.([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\\.('+flowPathPattern+')\\s*\\}\\}','g');
const flowVariableLabels={
  content:'输出正文',answer:'回答',risk_level:'风险等级',citations:'引用来源',
  citations_count:'引用数量',items:'结果列表',count:'结果数量',matched:'判断结果',
  title:'标题',question:'问题',limitations:'限制说明',sections:'报告章节',claims:'事实依据',
  source_version:'来源版本',task_ref:'任务标识',change_id:'变更编号',standard_ref:'标准标识'
};
const flowTemplateFields={
  goal:{selector:'[data-design-field="goal"]',label:'节点目标'},
  query:{selector:'[data-retrieval-field="query"]',label:'检索词'},
  value:{selector:'input[data-condition-field="value"]',label:'比较值'}
};

function flowVariableToken(id,field){return '{{nodes.'+id+'.'+field+'}}';}
function flowVariablePathAllowed(node,path){
  if(!node||typeof path!=='string'||path.includes('[]'))return false;
  if(path==='matched')return node.type==='if';
  const source=node.type==='if'?flowConditionAgent(node):node;
  if(!source||source.type==='if')return false;
  const fields=source.type==='retrieval'||source.type==='merge'?flowOutputFields[source.type]:flowOutputFields.agent;
  return fields.has(path.replace(/\[(?:0|[1-9][0-9]*)\]/g,'[]'));
}
function flowVariableFields(node){
  const source=node.type==='if'?flowConditionAgent(node):node;
  const fields=source?.type==='retrieval'||source?.type==='merge'
    ?['content','items','count','citations','citations_count']
    :['content','answer','risk_level','citations','citations_count'];
  return node.type==='if'?['matched',...fields]:fields;
}
function flowVariableLabel(id,key){
  const node=flowDesign.nodes.find(n=>n.id===id);
  const label=flowVariableLabels[key]||key;
  return (node?.name||id)+' · '+label;
}
function flowReadableTemplate(text){
  return String(text??'').replace(flowVariablePattern,(_,id,key)=>'「'+flowVariableLabel(id,key)+'」');
}
function flowVariableIssue(node,text){
  if(!/\{\{\s*nodes\b/.test(text))return '';
  const {upstream}=flowRelations(node.id);
  for(const [,id,key] of text.matchAll(flowVariablePattern)){
    const source=flowDesign.nodes.find(n=>n.id===id);
    if(!source)return '引用的节点已删除或不存在，请重新选择变量。';
    if(!upstream.has(id))return '「'+source.name+'」未连接到当前节点，请连接上游或移除引用。';
    if(!flowVariablePathAllowed(source,key))return '「'+source.name+'」没有 '+key+' 字段，请重新选择变量。';
  }
  return /\{\{\s*nodes\b/.test(text.replace(flowVariablePattern,''))?'变量格式不完整，请从上游变量中重新插入。':'';
}
function flowValidateTemplates(node){
  const values={goal:node.goal,query:node.retrieval?.query};
  if(['answer','content'].includes(node.condition?.field))values.value=node.condition.value;
  for(const [key,value] of Object.entries(values)){
    const issue=value&&flowVariableIssue(node,value);
    if(issue){
      const error=flowDesignInvalid(node,issue,flowTemplateFields[key].selector);
      flowDesign.variableError={id:node.id,key,message:error.message};
      throw error;
    }
  }
}
// Changing a dependency may repair a reference without editing the text.
// Clear only our own warning, never an unrelated save or recovery error.
function flowRefreshVariableError(){
  const error=flowDesign.variableError;
  if(!error)return;
  const node=flowDesign.nodes.find(n=>n.id===error.id);
  const text=error.key==='query'?node?.retrieval?.query:error.key==='value'?node?.condition?.value:node?.goal;
  if(node&&typeof text==='string'&&flowVariableIssue(node,text))return;
  const box=$('#flow-editor-error');
  if(box.firstChild?.textContent.trimEnd()===error.message)box.hidden=true;
  if(flowDesign.invalidNode===error.id)flowDesign.invalidNode=null;
  flowDesign.variableError=null;
}
function flowVariableSummary(node,key){
  const field=$(flowTemplateFields[key].selector,$('#flow-inspector'));
  const note=$('[data-flow-references="'+key+'"]',$('#flow-inspector'));
  if(!field||!note)return;
  const issue=flowVariableIssue(node,field.value);
  const refs=new Set([...field.value.matchAll(flowVariablePattern)].map(([,id,name])=>flowVariableLabel(id,name)));
  note.textContent=issue||(refs.size?'已引用 '+[...refs].join('、'):'');
  note.classList.toggle('is-invalid',!!issue);
  note.hidden=!note.textContent;
}
function flowVariableButtons(source){
  return flowVariableFields(source).map(key=>{
    const token=flowVariableToken(source.id,key),name=flowVariableLabels[key];
    return `<button type="button" class="flow-variable" data-flow-variable="${key}" data-token="${esc(token)}" draggable="true" title="${esc(token)}" aria-label="插入 ${esc(source.name)} 的${name}">${flowGrip}${name}</button>`;
  }).join('');
}
function flowVariablePicker(node,key){
  const note=`<p class="flow-references" data-flow-references="${key}" role="status" hidden></p>`;
  if(!node.depends_on.length)return note;
  const {upstream}=flowRelations(node.id);
  const sources=flowDesign.nodes.filter(n=>upstream.has(n.id));
  // Prefer direct parents. Nodes farther upstream remain available by name.
  const direct=new Set(node.depends_on);
  sources.sort((a,b)=>Number(direct.has(b.id))-Number(direct.has(a.id)));
  if(!sources.length)return note;
  const options=sources.map(source=>{
    const index=flowDesign.nodes.indexOf(source)+1;
    return `<option value="${esc(source.id)}">${index} · ${esc(source.name||'未命名节点')}${direct.has(source.id)?'':'（间接上游）'}</option>`;
  }).join('');
  return `${note}<details class="flow-variables" data-flow-variables="${key}">
    <summary>引用上游变量<span>${sources.length} 个上游</span></summary>
    <div class="flow-variable-body">
      <select aria-label="为${flowTemplateFields[key].label}选择变量来源" data-flow-variable-source>${options}</select>
      <div class="flow-variable-list">${flowVariableButtons(sources[0])}</div>
      <p class="field-help">点击插入光标处，或拖入${flowTemplateFields[key].label}。运行时会读取对应的输出。</p>
    </div>
  </details>`;
}

const flowVariableInspector=$('#flow-inspector');
flowVariableInspector.addEventListener('change',e=>{
  if(!e.target.matches('[data-flow-variable-source]'))return;
  const source=flowDesign.nodes.find(n=>n.id===e.target.value);
  if(source)$('.flow-variable-list',e.target.closest('.flow-variables')).innerHTML=flowVariableButtons(source);
});
flowVariableInspector.addEventListener('toggle',e=>{
  const panel=e.target;
  if(!panel.matches('.flow-variables[open]'))return;
  const field=$(flowTemplateFields[panel.dataset.flowVariables].selector,flowVariableInspector);
  const view=flowVariableInspector.getBoundingClientRect();
  const top=field.getBoundingClientRect().top-view.top-12;
  const bottom=panel.getBoundingClientRect().bottom-view.bottom+12;
  // Keep the drop target visible together with its field list when possible.
  flowVariableInspector.scrollTop+=Math.min(top,Math.max(bottom,0));
},true);
flowVariableInspector.addEventListener('click',e=>{
  const button=e.target.closest('[data-flow-variable]');
  if(!button||flowEditorSaving)return;
  const key=button.closest('.flow-variables').dataset.flowVariables;
  const field=$(flowTemplateFields[key].selector,flowVariableInspector);
  flowInsertVariable(field,button.dataset.token);
});
function flowInsertVariable(field,token){
  if(flowEditorSaving||!field||field.selectionStart==null||field.readOnly||field.disabled)return false;
  const start=field.selectionStart,end=field.selectionEnd;
  if(field.maxLength>=0&&field.value.length+token.length-(end-start)>field.maxLength){
    flowDesignMessage('插入变量后将超出'+field.maxLength+'字上限，请先缩短内容。');
    return false;
  }
  field.focus({preventScroll:true});
  field.setRangeText(token,start,end,'end');
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.scrollIntoView({block:'nearest',behavior:'instant'});
  return true;
}
// Let the native text editor position its caret and handle undo for drops.
flowVariableInspector.addEventListener('dragstart',e=>{
  const button=e.target.closest('[data-flow-variable]');
  if(!button||!e.dataTransfer)return;
  if(flowEditorSaving){e.preventDefault();return;}
  e.dataTransfer.effectAllowed='copy';
  e.dataTransfer.setData('text/plain',button.dataset.token);
  e.dataTransfer.setData('application/x-workflow-variable',button.dataset.token);
});
flowVariableInspector.addEventListener('drop',e=>{
  if(!e.dataTransfer?.types.includes('application/x-workflow-variable'))return;
  const field=e.target;
  if(flowEditorSaving||!Object.values(flowTemplateFields).some(({selector})=>field.matches(selector)&&field.type!=='number')){
    e.preventDefault();
    return;
  }
  // Native drop silently truncates text at maxlength. Never leave a partial
  // variable in the draft, even when the truncated prefix looks like prose.
  const token=e.dataTransfer.getData('text/plain');
  if(field.maxLength>=0&&field.value.length+token.length>field.maxLength){
    e.preventDefault();
    flowDesignMessage('插入变量后将超出'+field.maxLength+'字上限，请先缩短内容。');
  }
});
