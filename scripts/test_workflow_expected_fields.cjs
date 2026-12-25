'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const context=vm.createContext({TextEncoder});
const source=name=>readFileSync(require.resolve('../agent_framework/webui/'+name+'.js'),'utf8');
vm.runInContext(source('workflow_expected_fields'),context);
const fields=value=>structuredClone(context.flowExpectedFields(value));

test('field selection preserves JSON types, array positions and empty containers',()=>{
  const actual={rows:[{valid:false,count:0,title:''},{name:null,tags:[],meta:{}}]};
  const rows=fields(actual);
  assert.deepEqual(rows.map(r=>r.path),[
    'rows[0].valid','rows[0].count','rows[0].title','rows[1].name','rows[1].tags','rows[1].meta'
  ]);
  assert.deepEqual(rows.map(r=>r.value),[false,0,'',null,[],{}]);
  assert.ok(rows.every(r=>!r.dynamic&&r.reason===''&&r.invalid===''));
});

test('generated paths round-trip through the assertion parser without conflating keys',()=>{
  const stub={addEventListener(){}};
  const parser=vm.createContext({$:()=>stub,flowSetDialog:stub,batchDialog:stub});
  vm.runInContext(source('workflow_assertions'),parser);
  const data=JSON.parse('{"a.b":1,"a":{"b":2},"中文":{"0":[3]},"__proto__":4,"":5}');
  data['引用"\\\n']=6;
  const entries=fields(data);
  assert.deepEqual(entries.map(r=>r.path),['["a.b"]','a.b','["中文"]["0"][0]','__proto__','[""]','["引用\\"\\\\\\n"]']);
  for(const r of entries){
    assert.equal(r.invalid,'');
    assert.equal(parser.flowAssertionLookup(data,parser.flowAssertionKeys(r.path)),r.value);
  }
});

test('ID and timestamp hints propagate through containers without matching unrelated words',()=>{
  const id=['_id','id','userId','traceID','request-id','node_id','UUID','guid','sessionUUID','用户ID','任务编号'];
  const time=['timestamp','ts','timeStampMs','updatedAt','created_at','created_at_ms','startTime','requestTimestamp','时间戳','更新时间'];
  const keep=['valid','grid','identity','count','updatedBy','title','purchaseDate','用户名称','timeLimit','timestampCount'];
  for(const [names,reason] of [[id,'标识符'],[time,'时间戳'],[keep,'']]){
    for(const key of names){
      const [field]=fields({[key]:false});
      assert.equal(field.reason,reason,key);
      assert.equal(field.dynamic,!!reason,key);
      assert.equal(field.invalid,'');
    }
  }
  const items=fields({ids:[0,1],timestamp:{seconds:12,nanos:3},rows:[{id:'1',name:'商品'}]});
  assert.deepEqual(items.map(f=>f.reason),['标识符','标识符','时间戳','时间戳','标识符','']);
});

test('recognize only complete UUIDs and zoned timestamps when guessing by value',()=>{
  const uuid='550e8400-e29b-41d4-a716-446655440000';
  const date='2024-02-29T08:09:10.123Z';
  const items=fields({values:[uuid,date,'2024-01-01T00:00:00+08:00',1700000000,'2024-01-01',
    '2025-02-29T00:00:00Z','备注 '+date,'订单 '+uuid,'2024-01-01T00:00:00']});
  assert.deepEqual(items.map(f=>f.reason),['标识符','时间戳','时间戳','','','','','','']);
});

test('invalid leaves remain visible with a reason and valid siblings remain selectable',()=>{
  const nested=Array.from({length:31}).reduce(v=>[v],{last:1,tooDeep:[2]});
  const [last,deep]=fields(nested);
  assert.equal(last.invalid,'');
  assert.match(deep.invalid,/32 层/);
  const key='👍'.repeat(1020);
  const [ok,long]=fields({[key]:1,[key+'x']:2});
  assert.equal(ok.invalid,'');
  assert.match(long.invalid,/1,024/);
  const rows=fields({good:'中'.repeat(15999)+'x',large:'中'.repeat(16000),quoted:'"'.repeat(24000),
    badKey:{'a\0b':0},badText:'\0',surrogate:'\uD800',n:Infinity,unsafe:2**53,safe:Number.MAX_SAFE_INTEGER});
  assert.deepEqual(rows.map(r=>!!r.invalid),[false,true,true,true,true,true,true,true,false]);
  assert.ok(fields({})[0].invalid);
  assert.equal(fields({many:Array.from({length:420},(_,i)=>i)}).length,420);
});
