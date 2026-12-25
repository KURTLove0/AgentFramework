'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const script=readFileSync(require.resolve('../agent_framework/webui/workflow_variables.js'),'utf8');

function editor(){
  const search={id:'lookup.one',type:'retrieval',name:'手册'};
  const gate={id:'gate',type:'if',name:'判断'};
  const agent={id:'review.one',name:'复核'};
  const merge={id:'join',type:'merge',name:'合并'};
  const target={id:'target',name:'汇总'};
  const nodes=[search,gate,agent,merge,target];
  const listeners={};
  const context={
    $:()=>({addEventListener(type,fn){listeners[type]=fn;}}),Event,flowDesign:{nodes},flowEditorSaving:false,
    flowConditionAgent:()=>search,
    flowRelations:()=>({upstream:new Set([search.id,gate.id,agent.id,merge.id])}),
    flowDesignMessage:message=>{context.message=message;}
  };
  vm.runInNewContext(script,context);
  return {context,search,gate,agent,merge,target,listeners};
}

test('real output fields generate references against stable dotted IDs and inherited IF fields',()=>{
  const {context:c,search,gate,agent,merge,target}=editor();
  for(const [source,path] of [[search,'items[0].title'],[search,'citations[0].asset_ref'],[gate,'items[1].ref'],
    [gate,'matched'],[agent,'limitations[0]'],[agent,'sections.summary'],[agent,'claims[2].value[1]'],
    [agent,'claims[3].value.passed'],[merge,'items[12].node_id'],[merge,'citations[0].quote']]){
    const token=c.flowVariableToken(source.id,path);
    assert.equal(c.flowVariablePathAllowed(source,path),true,token);
    assert.equal(c.flowVariableIssue(target,token),'',token);
    assert.ok(c.flowReadableTemplate(token).includes(source.name),token);
  }
});

test('reject unreachable sources, malformed indexes, expressions and fields from the wrong node type',()=>{
  const {context:c,search,gate,agent,merge,target}=editor();
  for(const [source,path] of [[search,'items[-1]'],[search,'items[]'],[search,'items[01].ref'],[gate,'items[0].node_id'],
    [search,'items[0].constructor'],[search,'items[0].title.trim()'],[search,'items[0]["ref"]'],
    [search,'citations[0].quote'],[agent,'items[0].content'],[agent,'sections.__proto__'],[merge,'items[0].title']]){
    assert.equal(c.flowVariablePathAllowed(source,path),false,path);
    assert.ok(c.flowVariableIssue(target,c.flowVariableToken(source.id,path)),path);
  }
  assert.ok(c.flowVariableIssue(target,'{{nodes.target.title}}'));
  assert.ok(c.flowVariableIssue(target,'{{nodes.ghost.title}}'));
});

test('insert at the selection, dispatch input exactly once and never truncate a token',()=>{
  const {context:c}=editor();
  const token=c.flowVariableToken('lookup.one','items[0].title');
  let inputs=0;
  const field={
    value:'甲替换乙',selectionStart:1,selectionEnd:3,maxLength:token.length+1,
    setRangeText(text,start,end){this.value=this.value.slice(0,start)+text+this.value.slice(end);},
    focus(){},scrollIntoView(){},
    dispatchEvent(event){assert.equal(event.type,'input');assert.equal(event.bubbles,true);inputs++;}
  };
  assert.equal(c.flowInsertVariable(field,token),false);
  assert.equal(field.value,'甲替换乙');
  assert.match(c.message,/上限/);
  field.maxLength++;
  assert.equal(c.flowInsertVariable(field,token),true);
  assert.equal(field.value,'甲'+token+'乙');
  c.flowEditorSaving=true;
  assert.equal(c.flowInsertVariable(field,token),false);
  assert.equal(inputs,1);
});

test('dragged variables are accepted in full or rejected before native maxlength truncation',()=>{
  const {listeners,context}=editor();
  const token=context.flowVariableToken('lookup.one','items[0].title');
  const transfer={types:['application/x-workflow-variable'],getData:type=>type==='text/plain'?token:''};
  const field={value:'x'.repeat(1995),maxLength:2000,type:'textarea',matches:()=>true};
  const drop=()=>{
    let prevented=false;
    listeners.drop({target:field,dataTransfer:transfer,preventDefault(){prevented=true;}});
    return prevented;
  };
  assert.equal(drop(),true);
  assert.match(context.message,/上限/);
  field.value=field.value.slice(0,2000-token.length);
  assert.equal(drop(),false);
  field.type='number';
  assert.equal(drop(),true);
});
