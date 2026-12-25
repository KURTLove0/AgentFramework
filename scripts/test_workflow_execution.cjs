'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const script=['workflow_debug','workflow_execution','workflow_pins','workflow_variables'].map(name=>
  readFileSync(require.resolve('../agent_framework/webui/'+name+'.js'),'utf8')).join('\n');

// Simulate transport failures independently of network latency. Keep the real
// polling, snapshot reconciliation and retry state, with DOM painting disabled.
function launch(){
  const node={id:'start',type:'retrieval',name:'查询',depends_on:[]};
  const job={full:true,path:'/api/workflow-debug/current',request:'current',stamps:new Map()};
  const debug={job,editor:{},rows:new Map(),pins:new Map(),execution:{request:job.request}};
  const controls={addEventListener(){},dataset:{}};
  const context=vm.createContext({
    debug,window:controls,flowForm:controls,$:()=>controls,flowEditorSaving:false,
    flowDesign:{nodes:[node]},flowDraft:()=>null,flowSaveCurrent:()=>true,
    flowGraphLevels:()=>new Map([[node.id,0]]),flowDesignMessage(){},flowSaveMessage:e=>e.message,
    setTimeout(callback,ms){if(ms<10000)queueMicrotask(callback);}
  });
  vm.runInContext(script+'\nflowDebug=debug;',context);
  context.flowDebugControls=context.flowExecutionRender=()=>{};
  job.stamps.set(node.id,context.flowDebugStamp(node));
  const result={request_id:job.request,session_id:'original',status:'SUCCEEDED',duration_ms:72,
    nodes:{start:{status:'SUCCEEDED',duration_ms:5,inputs:[],output:{count:2}}}};
  const payload={request_id:job.request,mode:'workflow',retry_of:'original'};
  return {debug,job,result,context,start:()=>context.flowDebugPoll(debug,job,payload)};
}

test('a lost retry response recovers by request ID without repeating the POST',async()=>{
  const {debug,job,result,context,start}=launch();
  const calls=[];
  context.api=async(path,payload)=>{
    calls.push([path,payload.retry_of]);
    throw new TypeError('connection lost');
  };
  context.flowSaveRead=async(editor,path)=>{
    calls.push([path]);
    return result;
  };
  await start();
  assert.deepEqual(calls,[['/api/workflow-debug','original'],[job.path]]);
  assert.equal(debug.job,null);
  assert.equal(debug.execution.duration,72);
  assert.equal(debug.rows.get('start').output.count,2);
});

test('a disconnected run stays locked until its original progress can be read',async()=>{
  const {debug,job,result,context,start}=launch();
  let posts=0;
  context.api=async()=>{
    posts++;
    return {...result,status:'RUNNING',nodes:{start:{status:'PENDING'}}};
  };
  context.flowSaveRead=async()=>{throw new TypeError('offline');};
  await start();
  assert.equal(job.disconnected,true);
  assert.equal(debug.job,job);
  assert.equal(debug.rows.get('start').status,'PENDING');
  context.flowSaveRead=async(editor,path)=>{assert.equal(path,job.path);return result;};
  job.disconnected=false;
  await context.flowDebugPoll(debug,job);
  assert.equal(debug.execution.status,'SUCCEEDED');
  assert.equal(posts,1);
  assert.equal(debug.job,null);
});

test('an expired retry never falls back to a new run or fabricates a failed node',async()=>{
  const {debug,context,start}=launch();
  let posts=0;
  context.api=async()=>{posts++;throw Object.assign(new Error('expired'),{status:404});};
  await start();
  assert.equal(posts,1);
  assert.equal(debug.job,null);
  assert.equal(debug.rows.size,0);
  assert.equal(debug.execution.status,'ERROR');
  assert.match(debug.execution.error,/过期/);
});

test('a late execution snapshot cannot apply to another editor',async()=>{
  const {debug,context,start,result}=launch();
  context.api=async()=>{
    vm.runInContext('flowDebug=null',context);
    return result;
  };
  await start();
  assert.equal(debug.rows.size,0);
  assert.equal(debug.execution.status,undefined);
});

test('source withdrawal during execution immediately hides the separate pinned preview',async()=>{
  const {debug,context,result,start}=launch();
  debug.pins.set('start',{version:'fixture',kind:'retrieval',output:{content:'private'}});
  assert.equal(context.flowDisplayRow('start').output.content,'private');
  context.api=async()=>({...result,status:'FAILED',nodes:{
    start:{status:'FAILED',pinned:true,output_unavailable:true,inputs:[],output:null}
  }});
  let rechecked=false;
  context.flowPinsLoad=()=>{rechecked=true;};
  await start();
  assert.equal(rechecked,true);
  assert.equal(context.flowDisplayRow('start').output,null);
  assert.equal(debug.pins.get('start').output,null);
  assert.equal(debug.rows.get('start').output_unavailable,true);
});

// Inputs to these permission checks are already in topological order.
function plan(nodes,ids,start){
  const {context}=launch();
  context.flowGraphLevels=nodes=>new Map(nodes.map(n=>[n.id,0]));
  const pins=new Map(ids.map(id=>[id,{kind:nodes.find(n=>n.id===id).type||'agent',version:'v-'+id}]));
  const result=context.flowPinPlan(nodes,start,pins);
  return {live:Array.from(result.live,n=>n.id),pinned:{...result.pinned}};
}
test('consent skips pinned ancestors but includes independent references across a pin',()=>{
  const nodes=[
    {id:'first.one',depends_on:[]},
    {id:'second',depends_on:['first.one']},
    {id:'last',depends_on:['second']}
  ];
  assert.deepEqual(plan(nodes,['second'],'last'),{live:['last'],pinned:{second:'v-second'}});
  nodes[2].goal='{{nodes.first.one.content}}';
  assert.deepEqual(plan(nodes,['second'],'last'),{live:['first.one','last'],pinned:{second:'v-second'}});
  assert.deepEqual(plan(nodes,['second','first.one'],'last'),{
    live:['last'],pinned:{second:'v-second','first.one':'v-first.one'}
  });
});
test('opposite pinned branches keep the IF decision unless the join itself supplies the output',()=>{
  const nodes=[
    {id:'lookup',depends_on:[]},
    {id:'gate',type:'if',depends_on:['lookup']},
    {id:'yes',depends_on:['gate'],input_ports:{gate:'true'}},
    {id:'no',depends_on:['gate'],input_ports:{gate:'false'}},
    {id:'join',type:'merge',depends_on:['yes','no']}
  ];
  assert.deepEqual(plan(nodes,['yes','no']),{live:['lookup','gate','join'],pinned:{yes:'v-yes',no:'v-no'}});
  assert.deepEqual(plan(nodes,['yes','no','gate']),{live:['join'],pinned:{yes:'v-yes',no:'v-no',gate:'v-gate'}});
  assert.deepEqual(plan(nodes,['yes','no','join']),{live:[],pinned:{join:'v-join'}});
});

test('a pinned join after two multi-input arms prunes both arms and a partial rerun ignores other roots',()=>{
  const nodes=[
    {id:'lookup',depends_on:[]},
    {id:'extra',depends_on:[]},
    {id:'gate',type:'if',depends_on:['lookup']},
    {id:'yes',depends_on:['gate','extra'],input_ports:{gate:'true'}},
    {id:'no',depends_on:['gate','extra'],input_ports:{gate:'false'}},
    {id:'join',type:'merge',depends_on:['yes','no']},
    {id:'report',depends_on:['join']}
  ];
  assert.deepEqual(plan(nodes,['join']),{live:['report'],pinned:{join:'v-join'}});
  nodes.push({id:'unrelated',depends_on:[]});
  assert.deepEqual(plan(nodes,[],'report').live,nodes.slice(0,-1).map(n=>n.id));
});

test('rebinding a named agent refreshes its pinned preview even without any execution rows',()=>{
  const {debug,context}=launch();
  const node={id:'start',name:'自定义名称',agent_id:'first',depends_on:[]};
  context.flowDesign.nodes=[node];
  Object.assign(debug,{job:null,open:true,source:node.id,tab:'output'});
  debug.pins.set(node.id,{kind:'agent',agent_id:'first',version:'fixture',output:{content:'original'}});
  const elements=new Map();
  const $=selector=>{
    if(!elements.has(selector))elements.set(selector,{setAttribute(){}});
    return elements.get(selector);
  };
  Object.assign(context,{$,$$:()=>[],esc:String,flowAgent:()=>null,flowSetBar(){},flowGrip:''});
  context.flowDebugRender();
  const body=$('#flow-debug-data'),edit=$('[data-flow-pin-edit]');
  assert.match(body.innerHTML,/data-debug-field="content"/);
  node.agent_id='second';
  context.flowDebugSync();
  assert.doesNotMatch(body.innerHTML,/original|data-debug-field/);
  assert.equal(edit.hidden,true);
  assert.match($('[data-flow-pin-note]').textContent,/绑定已改变/);
  node.agent_id='first';
  context.flowDebugSync();
  assert.match(body.innerHTML,/original/);
  assert.equal(edit.hidden,false);
});
