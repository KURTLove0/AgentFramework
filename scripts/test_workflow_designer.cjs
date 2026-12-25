'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const script=readFileSync(require.resolve('../agent_framework/webui/workflow_designer.js'),'utf8');

function designer(nodes=[]){
  const cards=nodes.map(node=>({dataset:{flowPosition:node.id},offsetWidth:248,offsetHeight:160}));
  const dom={addEventListener(){}};
  const context=vm.createContext({
    window:dom,document:dom,$:()=>dom,$$:()=>cards,nodes
  });
  vm.runInContext(script+'\nflowDesign.nodes=nodes;',context);
  context.flowDesignInvalid=(_,message)=>Error(message);
  return context;
}
test('fit uses the full extent of a large workflow at both normal and increased text sizes',()=>{
  const nodes=Array.from({length:13},(_,i)=>({id:'node'+i,depends_on:i?['node'+(i-1)]:[]}));
  const c=designer(nodes);
  const layout=c.flowPositions();
  const width=layout.node12.x+248+36;
  const viewport={clientWidth:743,clientHeight:450};
  for(const scale of [1,2]){
    const zoom=c.flowFitZoom(width,280,viewport,scale);
    assert.ok(zoom>0&&zoom*scale*width<=viewport.clientWidth);
    assert.ok(zoom*scale*width>=viewport.clientWidth-25);
    const tall=c.flowFitZoom(320,3250,viewport,scale);
    assert.ok(tall>0&&tall*scale*3250<=viewport.clientHeight);
  }
  assert.equal(c.flowFitZoom(width,280,{clientWidth:0,clientHeight:0},1),null);
});
test('automatic layout includes valid node names shared with built-in object keys',()=>{
  const c=designer([{id:'constructor',depends_on:[]},{id:'toString',depends_on:['constructor']}]);
  const layout=c.flowPositions();
  assert.equal(layout.constructor.x,36);
  assert.equal(layout.toString.x,356);
});
test('an overlapping drag is reversible and keyboard moves can separate legacy overlaps',()=>{
  const c=designer([{id:'a',depends_on:[]},{id:'b',depends_on:['a']}]);
  const original=c.flowPositions();
  assert.equal(c.flowMoveBlocked('a',original,{x:356,y:72}),true);
  assert.equal(c.flowMoveBlocked('a',original,{x:356,y:332}),false);
  assert.equal(c.flowMoveBlocked('a',{...original,a:{x:356,y:72}},{x:348,y:72}),false);
  const priorUndo={nodes:[]};
  c.priorUndo=priorUndo;
  c.control={hasPointerCapture:()=>false,closest:()=>({classList:{toggle(){}}})};
  c.flowInvalidateUndo=()=>{};
  c.flowPlaceCanvas=()=>{};
  c.drawFlowCanvas=()=>{};
  c.flowDesignMessage=message=>{c.message=message;};
  vm.runInContext("flowPointer={kind:'node',node:'a',control,moved:true,positions:flowDesign.positions,undo:priorUndo}",c);
  c.flowMoveNode('a',356,72);
  assert.equal(vm.runInContext('flowPointer.overlap',c),true);
  c.flowFinishPointer();
  assert.equal(c.flowPositions().a.x,original.a.x);
  assert.equal(vm.runInContext('flowDesign.undo',c),priorUndo);
  assert.match(c.message,/已有节点/);
});
test('an empty citation threshold cannot route as zero when another node is selected',()=>{
  const c=designer();
  const condition={source:'lookup',field:'citations_count',operator:'gte'};
  const node={type:'if',id:'gate',depends_on:['lookup'],condition};
  condition.value=c.flowConditionValue(condition,'');
  assert.equal(condition.value,'');
  assert.throws(()=>c.validateFlowCondition(node),/引用数量/);
  condition.value=c.flowConditionValue(condition,'0');
  assert.equal(condition.value,0);
  c.validateFlowCondition(node);
  assert.equal(c.flowConditionValue({field:'content'},'0'),'0');
});
