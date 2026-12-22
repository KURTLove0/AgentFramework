'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const file=require.resolve('../agent_framework/webui/daily_draft_store.js');
const {list,current,write,remove}=require(file);

class Storage {
 data=new Map();
 get length(){return this.data.size;}
 key(index){return [...this.data.keys()][index]??null;}
 getItem(key){return this.data.get(key)??null;}
 setItem(key,value){this.data.set(key,String(value));}
 removeItem(key){this.data.delete(key);}
}
let storage;
test.beforeEach(t=>{
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 storage=new Storage();
 Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
 t.after(()=>{
  if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor);
  else delete globalThis.sessionStorage;
 });
});
const scope=['tenant-a','reviewer.2','workspace-default','project-demo',1750000000.125];
const origin=JSON.stringify(scope);
const path=(entry,own=origin)=>'daily-draft:v1:'+encodeURIComponent(own)+':'+entry.key;
const task=(id='morning')=>({agent_id:'agent-x',agent_revision:1,change_id:id,goal:'核对到货 📦\n<材料> & 交班',
 execution_mode:'conversation',grant:false,consent:true,mcp_consent:false,
 weekdays:[1,3,5],date_overrides:{'2032-02-29':true}});
function record(kind='templates'){
 const base={revision:3,enabled:false,auto_start:false,daily_time:'09:30',timezone:'America/Argentina/Buenos_Aires',
  tasks:[task(),task('evening')]};
 delete base.tasks[1].execution_mode;
 base.tasks[1].grant=true;
 const draft=structuredClone(base);
 const data={kind,base,draft,pending:false,position:null,day:'',until:''};
 if(kind==='dates'){
  draft.tasks[0].date_overrides['2032-03-01']=false;
  data.day='2032-03-01';
  data.until='2032-03-14';
 }else{
  draft.tasks[0].goal='📝未保存\n下一行';
  data.position={index:0,start:0,end:2,direction:'backward',top:17.5};
 }
 return data;
}
function fails(code,operation){
 assert.throws(operation,error=>error instanceof Error&&error.code===code&&
  /[\u4e00-\u9fff]/.test(error.message)&&!error.message.includes('private-content'));
}
const invalid=operation=>fails('invalid',operation);
const conflict=operation=>fails('conflict',operation);
const unavailable=operation=>fails('unavailable',operation);

test('classic script reload sees tab copies, pending submission, date range and UTF-16 selection',()=>{
 const data=record();
 data.pending=true;
 const templates=write(origin,null,data),dates=write(origin,null,record('dates'));
 const context=vm.createContext({sessionStorage:storage,crypto:globalThis.crypto});
 vm.runInContext(fs.readFileSync(file,'utf8'),context);
 const fresh=vm.runInContext('dailyDraftStore',context);
 const items=fresh.list(origin);
 assert.deepEqual(JSON.parse(JSON.stringify(items)),[dates,templates]);
 assert.equal(fresh.current(origin,items[1]),true);
 assert.equal(fresh.remove(origin,items[1]),true);
 assert.deepEqual(list(origin),[dates]);
});

test('each editor owns one detached key, sorted by last update even at the same millisecond',t=>{
 t.mock.method(Date,'now',()=>1780000000000);
 const data=record(),first=write(origin,null,data),second=write(origin,null,data);
 data.draft.tasks[0].goal='更新目标';
 assert.match(first.key,/^draft-[a-f0-9]{32}$/);
 assert.notEqual(second.key,first.key);
 assert.notEqual(data.draft.tasks[0].goal,first.record.draft.tasks[0].goal);
 assert.deepEqual(list(origin),[second,first]);
 assert.deepEqual([...storage.data.keys()],[path(first),path(second)]);
 const latest=write(origin,first,data);
 assert.equal(latest.key,first.key);
 assert.equal(current(origin,first),false);
 assert.deepEqual(list(origin),[latest,second]);
 const next=record();
 next.base.revision=next.draft.revision=4;
 const rebased=write(origin,latest,next);
 assert.equal(rebased.record.base.revision,4);
 invalid(()=>write(origin,rebased,data));
 invalid(()=>write(origin,rebased,record('dates')));
 assert.equal(remove(origin,rebased),true);
 assert.deepEqual(list(origin),[second]);
});

test('scope binds tenant, principal, workspace, project and creation time to both key and payload',()=>{
 const first=write(origin,null,record());
 for(const [i,value] of ['tenant-b','someone.else','workspace-legacy-'+'a'.repeat(16),'another-project',1750000000.25].entries()){
  const other=JSON.stringify(scope.with(i,value));
  assert.deepEqual(list(other),[]);
  assert.equal(current(other,first),false);
  invalid(()=>write(other,first,record()));
  invalid(()=>remove(other,first));
  storage.setItem(path(first,other),storage.getItem(path(first)));
  const [copy]=list(other);
  assert.equal(copy.record,null);
  assert.equal(remove(other,copy),true);
  assert.deepEqual(list(origin),[first]);
 }
});

test('invalid scopes, foreign handles and copied keys cannot change drafts',()=>{
 const entry=write(origin,null,record());
 for(const own of [undefined,{},origin+' ',JSON.stringify(scope.slice(1)),
  ...[[0,''],[1,'a'.repeat(101)],[2,'workspace-random'],[3,'project/1'],[4,0],[4,-1],[4,'now']]
   .map(([i,value])=>JSON.stringify(scope.with(i,value)))]){
  invalid(()=>list(own));
  invalid(()=>write(own,null,record()));
 }
 const fake={...entry};
 assert.equal(current(origin,fake),false);
 invalid(()=>write(origin,fake,record()));
 invalid(()=>remove(origin,fake));
 const second=write(origin,null,record());
 storage.setItem(path(second),storage.getItem(path(entry)));
 assert.equal(list(origin).find(x=>x.key===second.key).record,null);
 storage.setItem(path(entry)+'-bad','private-content');
 assert.equal(list(origin).length,2);
 assert.equal(current(origin,entry),true);
});

test('rewrite, deletion and random ID collision use the exact previously read value',t=>{
 const entry=write(origin,null,record()),key=path(entry);
 const changed=JSON.parse(storage.getItem(key));
 changed.record.draft.tasks[1].goal='另一份输入';
 const raw=JSON.stringify(changed);
 storage.setItem(key,raw);
 assert.equal(current(origin,entry),false);
 conflict(()=>write(origin,entry,record()));
 conflict(()=>remove(origin,entry));
 t.mock.method(globalThis.crypto,'randomUUID',()=>entry.key.slice(6));
 conflict(()=>write(origin,null,record()));
 assert.equal(storage.getItem(key),raw);
 const [seen]=list(origin);
 storage.removeItem(key);
 conflict(()=>write(origin,seen,record()));
 conflict(()=>remove(origin,seen));
 assert.equal(storage.length,0);
});

test('unreadable copies stay visible and can only be removed after re-reading the exact bytes',()=>{
 const entry=write(origin,null,record()),key=path(entry),good=storage.getItem(key);
 for(const bad of ['',good+' ',good.replace('"pending":false','"pending":1'),'x'.repeat(524289),'{private-content']){
  storage.setItem(key,bad);
  const [broken]=list(origin);
  assert.deepEqual(broken,{key:entry.key,at:0,record:null});
  invalid(()=>write(origin,broken,record()));
  assert.equal(storage.getItem(key),bad);
  storage.setItem(key,bad+'!');
  conflict(()=>remove(origin,broken));
  assert.equal(remove(origin,list(origin)[0]),true);
 }
});

test('legacy defaults, empty settings and unfinished input round-trip without normalizing the draft',()=>{
 const calendar=record('dates');
 delete calendar.base.tasks[0].weekdays;
 delete calendar.base.tasks[0].date_overrides;
 calendar.draft.tasks[0].weekdays=[1,2,3,4,5,6,7];
 assert.deepEqual(write(origin,null,calendar).record,calendar);
 const blank=record();
 blank.base.revision=blank.draft.revision=0;
 blank.base.tasks=[];
 blank.draft.tasks[1].change_id='';
 blank.draft.tasks[0].goal='';
 blank.draft.tasks[0].weekdays=[];
 blank.draft.daily_time=blank.draft.timezone='';
 blank.position=null;
 assert.deepEqual(write(origin,null,blank).record,blank);
 blank.draft.tasks=[];
 assert.deepEqual(write(origin,null,blank).record,blank);
});

test('date drafts must match every non-calendar setting including task order, timing, pins and approvals',()=>{
 for(const change of [
  d=>{d.base.tasks=[];d.draft.tasks=[];},
  d=>d.draft.tasks.reverse(),d=>d.draft.tasks.pop(),d=>d.draft.tasks[1].grant=false,
  d=>d.draft.tasks[1].mcp_consent=true,d=>d.draft.tasks[1].consent=false,
  d=>d.draft.tasks[0].agent_revision++,d=>d.draft.tasks[0].agent_id='other',
  d=>d.draft.tasks[1].goal+=' ',d=>d.draft.tasks[0].change_id='other',d=>d.draft.tasks[1].weekdays=[1,2,3],
  d=>d.draft.daily_time='00:00',d=>d.draft.enabled=true,d=>d.draft.auto_start=true,d=>d.draft.timezone='UTC',
  d=>d.position=record().position,d=>d.day='2026-02-29',d=>d.until='0000-01-01',d=>d.until='2026-13-12'
 ]){
  const d=record('dates');change(d);
  invalid(()=>write(origin,null,d));
 }
 const valid=record('dates');
 delete valid.draft.tasks[0].date_overrides['2032-02-29'];
 valid.until='';
 assert.deepEqual(write(origin,null,valid).record,valid);
});

test('maximum valid calendars, full escaped goals and supplementary Unicode fit',()=>{
 const overrides=Object.fromEntries(Array.from({length:128},(_,i)=>[
  new Date(Date.UTC(2030,0,i+1)).toISOString().slice(0,10),i%2===0]));
 const data=record();
 data.base.tasks=Array.from({length:16},(_,i)=>({...task('inventory-'+i),
  goal:'\u0001'.repeat(2000),date_overrides:overrides}));
 data.draft=structuredClone(data.base);
 const full=write(origin,null,data);
 assert.deepEqual(list(origin)[0],full);
 data.draft.tasks[0].goal='📝'.repeat(2000);
 data.position.end=4000;
 const unicode=write(origin,full,data);
 assert.deepEqual(unicode.record,data);
 data.draft.tasks[0].goal+='字';
 invalid(()=>write(origin,unicode,data));
 data.draft.tasks[0].goal='📝'.repeat(2000);
 data.draft.tasks[0].date_overrides['2040-01-01']=true;
 invalid(()=>write(origin,unicode,data));
 assert.deepEqual(list(origin),[unicode]);
});

test('invalid metadata, calendar keys, schedule fields and out-of-range selections are rejected',()=>{
 for(const change of [
  d=>d.kind='unknown',d=>d.pending='true',d=>d.day='2030-01-01',d=>d.until=null,
  d=>d.base.revision=-1,d=>d.draft.revision++,d=>d.draft.tasks=Array(17).fill(task()),
  d=>d.base.tasks.push(task()),d=>d.base.tasks[0].weekdays=[],d=>d.draft.tasks[1].weekdays=[1,1],
  d=>d.draft.tasks[0].weekdays=[0],d=>d.draft.tasks[0].weekdays=[8],d=>d.base.tasks[0].goal='',
  d=>d.draft.tasks[0].execution_mode='other',d=>d.draft.tasks[0].grant=true,d=>d.draft.tasks[0].consent=1,
  d=>d.draft.tasks[1].goal='x\0',d=>d.draft.tasks[1].goal='x\ud800',d=>d.draft.tasks[1].agent_revision=0,
  d=>d.draft.tasks[0].date_overrides={'2025-02-29':true},d=>d.draft.tasks[0].date_overrides={'2025-01-01':'true'},
  d=>d.draft.daily_time='24:00',d=>d.draft.timezone='x'.repeat(81),d=>d.draft.enabled=1,
  d=>d.position.start=-1,d=>d.position.start=3,d=>d.position.end=100,d=>d.position.direction='other',
  d=>d.position.index=2,d=>d.position.top=Infinity,d=>d.position.top=-1
 ]){
  const d=record();change(d);
  invalid(()=>write(origin,null,d));
 }
 assert.deepEqual(list(origin),[]);
});

test('unexpected fields, accessors and serializers never enter the stored record',()=>{
 let executed=0;
 for(const change of [
  d=>d.token='private-content',d=>d.base.secret='private-content',d=>d.draft.tasks[0].secret='private-content',
  d=>d.draft.tasks[0].date_overrides.secret='private-content',d=>d.position.token='private-content',
  d=>d.draft.tasks[0].toJSON=()=>{executed++;return 'private-content';},
  d=>d.draft.tasks.toJSON=()=>{executed++;return 'private-content';},
  d=>Object.defineProperty(d.draft.tasks,'0',{enumerable:true,get(){executed++;return task();}}),
  d=>Object.defineProperty(d.draft.tasks[0],'goal',{enumerable:true,get(){executed++;return 'private-content';}}),
  d=>Object.defineProperty(d.draft.tasks[0].date_overrides,'2032-02-29',{enumerable:true,get(){executed++;return false;}})
 ]){
  const d=record();change(d);
  invalid(()=>write(origin,null,d));
 }
 assert.equal(executed,0);
 assert.equal(storage.length,0);
});

test('blocked browser storage, quota and failed removal leave the last good copy intact',t=>{
 const data=record(),entry=write(origin,null,data);
 data.draft.tasks[0].goal='另一条目标';
 const denied=()=>{throw new DOMException('private-content','SecurityError');};
 Object.defineProperty(globalThis,'sessionStorage',{configurable:true,get:denied});
 unavailable(()=>list(origin));
 unavailable(()=>current(origin,entry));
 unavailable(()=>write(origin,entry,data));
 unavailable(()=>remove(origin,entry));
 Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
 const quota=t.mock.method(storage,'setItem',()=>{throw new DOMException('private-content','QuotaExceededError');});
 assert.throws(()=>write(origin,entry,data),error=>error.code==='unavailable'&&error.message.includes('空间已满'));
 quota.mock.restore();
 t.mock.method(storage,'setItem',()=>{});
 unavailable(()=>write(origin,entry,data));
 unavailable(()=>write(origin,null,data));
 t.mock.method(storage,'removeItem',()=>{});
 unavailable(()=>remove(origin,entry));
 assert.deepEqual(list(origin),[entry]);
});
