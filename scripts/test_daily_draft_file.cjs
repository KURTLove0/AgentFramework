'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {encode,decode,identity,maxBytes,maxItems,itemBytes,capacity}=require('../agent_framework/webui/daily_draft_file.js');
const store=require('../agent_framework/webui/daily_draft_store.js');
const scope=['tenant-a','reviewer.2','workspace-default','project-demo',1750000000.125];
const origin=JSON.stringify(scope),now=1780000002000;
const base={revision:7,daily_time:'08:15',timezone:'Asia/Shanghai',enabled:false,auto_start:false,tasks:[
 {agent_id:'agent-1',agent_revision:2,change_id:'morning',goal:'整理到货记录',execution_mode:'conversation',
  grant:false,consent:true,mcp_consent:true,weekdays:[1,2,3],date_overrides:{'2032-02-29':false,'2032-03-01':true}},
 {agent_id:'agent-2',agent_revision:3,change_id:'evening',goal:'核对交接清单',grant:true,consent:false,mcp_consent:false}
]};
function item(kind='templates'){
 const draft=structuredClone(base);
 const record={kind,base:structuredClone(base),draft,pending:true,position:null,day:'',until:''};
 if(kind==='templates'){
  record.position={index:0,start:1,end:3,direction:'backward',top:18.5};
  draft.tasks[0].goal=' 📦 到货日期 : {"标签":"[班次]"} \\\r\n\t<材料> & 交接人  ';
  draft.tasks[1].consent=true;
  draft.enabled=draft.auto_start=true;
 }else{
  record.day='2032-03-02';record.until='2032-03-07';
  draft.tasks[0].date_overrides[record.day]=false;
 }
 return {updated_at:now-1000,record};
}
const packet={format:'agent-framework/daily-drafts',version:1,origin,created_at:now,items:[item(),item('dates')]};
const bytes=value=>Buffer.from(JSON.stringify(value));
const read=value=>decode(origin,bytes(value));
const fails=(operation,pattern=/[\u4e00-\u9fff]/)=>assert.throws(operation,error=>
 error instanceof Error&&pattern.test(error.message)&&!error.message.includes('private-content'));

test('template and date snapshots round-trip UTF-8, pending status, permissions, date range and selection',()=>{
 const raw=encode(origin,packet.items,now);
 assert.deepEqual(JSON.parse(raw),packet);
 assert.deepEqual(decode(origin,Buffer.from('\ufeff'+raw)),packet);
 assert.deepEqual(decode(origin,new Uint8Array(bytes(packet))),packet);
 assert.deepEqual(read(packet).items.map(row=>store.valid(row.record)),[true,true]);
 assert.equal(store.prefix(origin),'daily-draft:v1:'+encodeURIComponent(origin)+':');
 assert.doesNotMatch(raw,/"(?:key|stamp|at|sessionStorage)":/);
 const incomplete=item(),draft=incomplete.record.draft;
 incomplete.record.pending=false;
 draft.timezone=draft.daily_time=draft.tasks[1].goal=draft.tasks[1].change_id='';
 draft.tasks[1].weekdays=[];
 assert.deepEqual(decode(origin,Buffer.from(encode(origin,[incomplete]))).items,[incomplete]);
});

test('classic browser scripts load together without access to storage or network',()=>{
 const context=vm.createContext({origin,now,raw:JSON.stringify(packet),TextEncoder,TextDecoder,Uint8Array});
 for(const file of ['daily_draft_store','daily_draft_file'])
  vm.runInContext(fs.readFileSync(require.resolve('../agent_framework/webui/'+file+'.js'),'utf8'),context);
 const result=vm.runInContext("dailyDraftFile.decode(origin,new TextEncoder().encode(dailyDraftFile.encode(origin,JSON.parse(raw).items,now)))",context);
 assert.deepEqual(JSON.parse(JSON.stringify(result)),packet);
});

test('bind the exact tenant, principal, workspace, project and creation timestamp',()=>{
 const mismatch=/账号或工作空间/;
 for(const [index,value] of ['tenant-b','another','workspace-legacy-'+'a'.repeat(16),'other',1750000000.25].entries()){
  const other=JSON.stringify(scope.with(index,value));
  fails(()=>decode(other,bytes(packet)),mismatch);
  fails(()=>read({...packet,origin:other}),mismatch);
 }
 for(const invalid of [null,1,scope,'private-content',' '+origin,JSON.stringify(scope.with(2,'workspace-x')),
    JSON.stringify(scope.with(4,0)),JSON.stringify([...scope,'token'])]){
  fails(()=>encode(invalid,packet.items),mismatch);
  fails(()=>decode(invalid,bytes({...packet,origin:invalid})),mismatch);
  fails(()=>capacity(invalid),mismatch);
 }
});

test('packet, item and snapshot validation rejects extra fields and malformed timestamps',()=>{
 for(const value of [null,[],true,42,'private-content',{}, {...packet,version:'1'},{...packet,version:2},
    {...packet,format:'agent-framework/message-drafts'},{...packet,stamp:'private-content'},
    {...packet,['__proto__']:{value:'private-content'}},{...packet,origin:undefined}])
  fails(()=>read(value),/格式或版本/);
 for(const value of [null,0,-1,1.5,'1',8640000000000001,Number.MAX_SAFE_INTEGER]){
  fails(()=>encode(origin,packet.items,value),/格式或版本/);
  fails(()=>read({...packet,created_at:value}),/格式或版本/);
  fails(()=>capacity(origin,value),/格式或版本/);
  fails(()=>encode(origin,[{...item(),updated_at:value}]),/第 1 份/);
  fails(()=>read({...packet,items:[item(),{...item(),updated_at:value}]}),/第 2 份/);
 }
 for(const value of [null,{},[],new Array(1),[null],[[]],...[{key:'private-content'},{stamp:'x'},
    {at:now},{updated_at:undefined},{record:undefined},{['__proto__']:null}].map(extra=>[{...item(),...extra}])]){
  fails(()=>encode(origin,value));
  fails(()=>read({...packet,items:value}));
 }
 for(const change of [
  r=>{r.base.tasks=[];r.draft.tasks=[];},
  r=>r.token='private-content',r=>delete r.pending,r=>r.draft.revision++,r=>r.pending=1,
  r=>r.draft.tasks[0].grant=true,r=>r.draft.tasks[1].consent=true,r=>r.draft.tasks[1].goal='private-content',
  r=>r.draft.tasks[0].date_overrides['2032-03-05']='true',r=>r.base.tasks[1].mcp_consent='yes',
  r=>r.until='2032-02-30',r=>r.draft.tasks[1].extra='private-content',r=>r.position={}
 ]){
  const row=item('dates');change(row.record);
  fails(()=>encode(origin,[row]),/第 1 份/);
  fails(()=>read({...packet,items:[item(),row]}),/第 2 份/);
  fails(()=>identity(row.record));
  fails(()=>itemBytes(row));
 }
});

test('invalid input never echoes file text or accepts overwritten JSON fields',()=>{
 const raw=JSON.stringify(packet);
 for(const input of [null,raw,new Uint8Array(),Buffer.from([0xc3,0x28]),Buffer.from('private-content{"oops":'),
    Buffer.from('['.repeat(50000)+'"private-content"'+']'.repeat(50000)),Buffer.from(raw.slice(0,-1))])
  fails(()=>decode(origin,input),/UTF-8|为空/);
 for(const text of [
  raw.replace('"version":','"version":"private-content","version":'),
  raw.replace('"record":','"record":{"discarded":"private-content"},"record":'),
  raw.replace('"pending":','"pend\\u0069ng":false,"pending":'),
  raw.replace('"2032-02-29":','"2032-02-29":"private-content","2032-02-29":')
 ])fails(()=>decode(origin,Buffer.from(text)),/重复/);
 const nested=item();
 nested.record.draft.tasks[0].goal=nested;
 fails(()=>identity(nested.record));
 fails(()=>encode(origin,[nested]));
});

test('export refuses custom serialization, non-data properties, holes and array metadata',()=>{
 const trap=()=>assert.fail('custom property must never execute');
 const row=item();
 Object.defineProperty(row,'record',{get:trap});
 const list=[item()];
 Object.defineProperty(list,0,{get:trap});
 for(const rows of [list,[row],[{...item(),toJSON:trap}],Object.assign([item()],{toJSON:trap}),
    Object.assign([item()],{stamp:'private-content'}),[{...item(),[Symbol('extra')]:true}],
    [Object.defineProperty(item(),'key',{value:'private-content'})]])fails(()=>encode(origin,rows));
});

test('duplicate drafts are valid, identity ignores only selection and object field order',()=>{
 const original=item(),differentPosition=structuredClone(original);
 differentPosition.record.position=null;
 const items=[original,differentPosition,original];
 assert.deepEqual(decode(origin,Buffer.from(encode(origin,items))).items,items);
 const key=identity(original.record);
 assert.equal(typeof key,'string');
 assert.equal(identity(differentPosition.record),key);
 const reordered=JSON.parse(JSON.stringify(original.record,(_,value)=>value&&typeof value==='object'&&!Array.isArray(value)?
  Object.fromEntries(Object.entries(value).reverse()):value));
 assert.equal(identity(reordered),key);
 assert.deepEqual(original,item());
 for(const change of [
  r=>r.pending=false,r=>r.base.tasks[0].goal+=' ',r=>r.draft.tasks[0].goal+=' ',
  r=>r.draft.tasks.reverse(),r=>r.draft.tasks[0].weekdays.reverse(),r=>r.draft.tasks[0].mcp_consent=false,
  r=>r.draft.tasks[0].date_overrides['2032-02-29']=true,r=>r.draft.enabled=false
 ]){
  const {record}=item();record.position=null;change(record);
  assert.notEqual(identity(record),key);
 }
 for(const change of [r=>r.day='2032-03-03',r=>r.until='',r=>r.pending=false]){
  const {record}=item('dates');change(record);
  assert.notEqual(identity(record),identity(item('dates').record));
 }
});

test('32 items and 4 MiB are inclusive, counting actual UTF-8 bytes and escaped characters',()=>{
 assert.equal(maxBytes,4*1024*1024);assert.equal(maxItems,32);
 const items=Array.from({length:maxItems},(_,i)=>item(i%2?'dates':'templates'));
 const raw=Buffer.from(encode(origin,items,now));
 assert.equal(capacity(origin,now)-items.reduce((n,row)=>n+itemBytes(row),0),maxBytes-raw.length);
 const exact=Buffer.alloc(maxBytes,32);raw.copy(exact);
 assert.deepEqual(decode(origin,exact).items,items);
 fails(()=>decode(origin,Buffer.concat([exact,Buffer.from(' ')])),/4 MiB/);
 const tooMany=[...items,item()];
 fails(()=>encode(origin,tooMany),/32/);
 fails(()=>read({...packet,items:tooMany}),/32/);
 const full=item(),dates=Object.fromEntries(Array.from({length:128},(_,i)=>[
  new Date(Date.UTC(2030,0,i+1)).toISOString().slice(0,10),i%2===0]));
 for(const character of ['\u0001','文','📝']){
  full.record.base.tasks=Array.from({length:16},(_,i)=>({...base.tasks[0],change_id:'batch-'+i,
   goal:character.repeat(2000),date_overrides:dates}));
  full.record.draft=structuredClone(full.record.base);
  assert.deepEqual(decode(origin,Buffer.from(encode(origin,[full]))).items,[full]);
  fails(()=>encode(origin,Array(maxItems).fill(full)),/4 MiB/);
 }
});
