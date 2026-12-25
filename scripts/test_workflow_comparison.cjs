'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const context={};
vm.runInNewContext(readFileSync(require.resolve('../agent_framework/webui/workflow_comparison.js'),'utf8'),context);
const diff=(...args)=>structuredClone(context.flowOutputDiff(...args));
const compare=(...args)=>structuredClone(context.flowCompareRuns(...args));
const ok=(output,ms=1,extra={})=>({status:'SUCCEEDED',output,duration_ms:ms,inputs:[],...extra});
const run=(nodes,extra={})=>({status:'SUCCEEDED',duration_ms:20,nodes,order:Object.keys(nodes),...extra});
const find=(report,id)=>report.rows.find(row=>row.id===id);

test('field comparison preserves array indices, falsy values, explicit nulls and missing fields',()=>{
  const before={items:[{name:'甲',x:0},false],z:null};
  const after={items:[{x:0,name:'乙'},'false',null],more:false};
  assert.deepEqual(diff(before,after),{changes:[
    {path:'items[0].name',before:'甲',after:'乙'},
    {path:'items[1]',before:false,after:'false'},
    {path:'items[2]',before:undefined,after:null},
    {path:'z',before:null,after:undefined},
    {path:'more',before:undefined,after:false}
  ],truncated:false});
  assert.deepEqual(diff([],{}).changes,[{path:'$',before:[],after:{}}]);
  assert.deepEqual(diff(before,{z:null,items:[{x:0,name:'甲'},false]}),{changes:[],truncated:false});
});

test('key paths distinguish literal separators and inherited names without interpreting expressions',()=>{
  const after=JSON.parse('{"a.b":1,"a":{"b":2},"__proto__":"changed","constructor":null}');
  assert.deepEqual(diff({a:{}},after).changes,[
    {path:'a.b',before:undefined,after:2},
    {path:'["a.b"]',before:undefined,after:1},
    {path:'__proto__',before:undefined,after:'changed'},
    {path:'constructor',before:undefined,after:null}
  ]);
});

test('comparison truncates only if an additional difference exists',()=>{
  const data=Array.from({length:81},(_,i)=>i);
  const result=diff([],data);
  assert.equal(result.changes.length,80);
  assert.equal(result.truncated,true);
  assert.equal(diff([],data,81).truncated,false);
  assert.deepEqual(diff({x:1},{x:2},0),{changes:[],truncated:true});
  assert.deepEqual(diff({x:1},{x:1},0),{changes:[],truncated:false});
});

test('IF results, active paths and merge edges are compared separately from output changes',()=>{
  const nodes=[{id:'join',type:'merge'},{id:'gate',type:'if'},{id:'yes'},{id:'no'},{id:'start'}];
  function branch(matched){
    const skipped={status:'SKIPPED',inputs:[],output:null,duration_ms:1};
    return run({
      start:ok({count:matched?1:0},0,{pinned:true}),
      gate:ok({matched},1,{inputs:[{node_id:'start'}]}),
      yes:matched?ok({content:'hit'}):skipped,
      no:matched?skipped:ok({content:'miss'}),
      join:ok({count:1},5,matched?{inputs:[{node_id:'yes'}]}:{input_ids:['no']})
    });
  }
  const baseline=branch(true),current=branch(false);
  const report=compare(nodes,baseline,current);
  assert.deepEqual(report.rows.map(row=>row.id),current.order);
  assert.deepEqual(report.rows.filter(row=>row.routeChanged).map(row=>row.id),['gate','yes','no','join']);
  assert.deepEqual(report.rows.filter(row=>row.outputChanged).map(row=>row.id),['start','gate']);
  assert.equal(report.firstChangeId,'gate');
  assert.equal(report.slowestId,'join');
  assert.equal(report.failedId,null);
  assert.equal(find(report,'start').deltaMs,null);
  assert.equal(find(report,'yes').deltaMs,null);
});

test('parallel scheduling, object key order, and non-IF payloads cannot change a route',()=>{
  const nodes=[{id:'a'},{id:'b'},{id:'c',type:'merge'}];
  const baseline=run({a:ok({matched:true}),b:ok({x:1,y:2}),c:ok({},2,{inputs:[{node_id:'a'},{node_id:'b'}]})});
  const current=run({b:ok({y:2,x:1}),a:ok({matched:false}),c:ok({},3,{input_ids:['b','a']})});
  const report=compare(nodes,baseline,current);
  assert.equal(report.rows.some(row=>row.routeChanged),false);
  assert.deepEqual(report.rows.filter(row=>row.outputChanged).map(row=>row.id),['a']);
});

test('if only the supplied input changes, the pinned node is the first difference',()=>{
  const group=value=>run({input:ok({value},0,{pinned:true}),out:ok({result:42})});
  const nodes=[{id:'input'},{id:'out'}];
  assert.equal(compare(nodes,group(1),group(2)).firstChangeId,'input');
  assert.equal(compare(nodes,group(1),group(1)).firstChangeId,null);
});

test('a failure and blocked descendants remain visible, with no invented output differences',()=>{
  const nodes=[{id:'root'},{id:'review'},{id:'tail'}];
  const good=run({root:ok({}),review:ok({content:'done'},15),tail:ok({})});
  const failed=run({root:ok({}),review:{status:'FAILED',duration_ms:9,output:null},tail:{status:'BLOCKED'}},
    {order:['root','review'],status:'FAILED',failed_node_id:'review',duration_ms:12});
  const report=compare(nodes,good,failed);
  assert.equal(report.failedId,'review');
  assert.deepEqual(report.rows.map(row=>row.failed),[false,true,false]);
  assert.equal(find(report,'tail').routeChanged,true);
  assert.equal(report.rows.some(row=>row.outputChanged),false);
  assert.equal(report.durationDeltaMs,-8);
  assert.equal(report.slowestId,'review');
  assert.equal(compare(nodes,failed,good).failedId,null);
  assert.equal(compare(nodes,null,failed).rows.length,3);
  assert.equal(compare(nodes,null,failed).durationDeltaMs,null);
});

test('a repaired terminal failure is visible even when the input route is unchanged',()=>{
  const nodes=[{id:'seed'},{id:'review'}];
  const inputs=[{node_id:'seed'}];
  const failed=run({seed:ok({v:1},0,{pinned:true}),review:{status:'FAILED',duration_ms:5,inputs,output:null}},
    {status:'FAILED',failed_node_id:'review'});
  const success=run({seed:ok({v:2},0,{pinned:true}),review:ok({answer:'done'},5,{inputs})});
  const report=compare(nodes,failed,success);
  assert.equal(report.failedId,null);
  assert.equal(report.firstChangeId,'review');
  assert.deepEqual(find(report,'review'),{id:'review',failed:false,recovered:true,routeChanged:false,
    outputChanged:false,deltaMs:0,slower:false});
  assert.equal(find(compare(nodes,success,failed),'review').recovered,false);
  for(const status of ['SKIPPED','BLOCKED','CANCELLED','RUNNING','FAILED']){
    const next=run({review:{status}});
    assert.equal(find(compare(nodes,failed,next),'review').recovered,false);
  }
});

test('invisible or incomplete snapshots never produce misleading output differences',()=>{
  const nodes=[{id:'x'}],baseline=run({x:ok({v:0})});
  for(const current of [
    run({x:ok({v:1},1,{output_unavailable:true})}),
    run({x:ok({v:1})},{output_unavailable:true}),
    run({x:ok(null)}),run({x:{status:'RUNNING',output:{v:1}}}),
    run({x:{status:'CANCELLED',output:{v:1}}}),run({})
  ]){
    const row=compare(nodes,baseline,current).rows[0];
    assert.equal(row.outputChanged,false);
    assert.equal(row.routeChanged,false);
  }
});

test('timing comparisons exclude skipped, reused, pinned and unavailable durations, with stable thresholds',()=>{
  const samples={
    exact:[200,300],small:[1,100],noise:[1000,1499],faster:[400,100],zero:[0,100],
    skipped:[1,5000,{status:'SKIPPED'}],pinned:[1,9000,{pinned:true}],
    reused:[1,7500,{reused:true}],unknown:[null,0]
  };
  const nodes=Object.keys(samples).map(id=>({id}));
  const timed=index=>run(Object.fromEntries(Object.entries(samples).map(([id,data])=>[id,ok({},data[index],data[2])])));
  const report=compare(nodes,timed(0),timed(1));
  assert.deepEqual(report.rows.filter(row=>row.slower).map(row=>row.id),['exact','zero']);
  assert.equal(report.slowestId,'noise');
  assert.equal(find(report,'faster').deltaMs,-300);
  for(const id of ['skipped','pinned','reused','unknown'])assert.equal(find(report,id).deltaMs,null);
  assert.equal(compare([{id:'a'}],null,run({a:ok({},0)})).slowestId,null);
});
