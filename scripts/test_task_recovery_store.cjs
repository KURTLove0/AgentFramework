'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const journeys=readFileSync(require.resolve('../agent_framework/webui/journeys.js'),'utf8');
const validation=journeys.slice(journeys.indexOf('function validTaskDraft('),journeys.indexOf('function validTaskDraftReceipt('));
const moduleText=readFileSync(require.resolve('../agent_framework/webui/task_recovery_store.js'),'utf8');
const scope={tenant:'a:b',principal:'user',workspace:'ws',project:'p'};
function fixture(){
 class Tab extends Map{
  get length(){return this.size;}
  key(index){return [...this.keys()][index];}
  getItem(key){if(this.denied)throw Error('denied');return this.get(key)??null;}
  setItem(key,value){if(this.full)throw Error('full');this.set(key,value);}
  removeItem(key){if(this.blocked)throw Error('denied');this.delete(key);}
 }
 const tab=new Tab();
 const api=vm.runInNewContext(validation+moduleText+'\ntaskRecoveryStore',{crypto,sessionStorage:tab});
 const edit=(goal,prior=null,s=scope)=>api.write(s,prior,{
  revision:6,ownsDraft:false,agentRevision:2,
  draft:{goal,agent_id:'agent-001',source_run_id:'turn-1',step:0,domain_pack_ref:'general-assistant@1.0.0',
   planner:'mock',change_id:'',max_steps:24,max_wall_seconds:120},
  position:{start:0,end:goal.length,direction:'backward',top:723.5}
 });
 return {tab,api,edit};
}
test('each editor has a stable independent key and an exact position in the original text',()=>{
 const {api,edit}=fixture(),text='  原目标📝\n\n第二行  ';
 const first=edit('先写'),other=edit('另一份'),latest=edit(text,first);
 const read=api.read(scope).find(r=>r.key===first.key);
 assert.equal(read.data.draft.goal,text);
 assert.equal(read.data.position.end,text.length);
 assert.equal(read.data.position.top,723.5);
 assert.equal(read.key,latest.key);
 assert.notEqual(read.data.stamp,first.data.stamp);
 assert.equal(read.data.draft.source_run_id,'turn-1');
 api.remove(scope,read);
 assert.equal(api.read(scope).length,1);
 assert.equal(api.read(scope)[0].key,other.key);
});
test('a new stamp revokes old cleanup and replacement even if the displayed goal is identical',()=>{
 const {api,edit,tab}=fixture();
 const original=edit('相同'),updated=edit('相同',original);
 assert.throws(()=>api.remove(scope,original),/changed/);
 assert.throws(()=>edit('过期编辑',original),/changed/);
 assert.equal(tab.get(updated.key),updated.raw);
});
test('key and embedded owner must both match, including punctuation in the identity',()=>{
 const {api,edit,tab}=fixture(),ref=edit('原文');
 const alt={...scope,tenant:'a',principal:'b:user'},foreign=edit('其他账号',null,alt);
 assert.notEqual(api.prefix(alt),api.prefix(scope));
 assert.equal(api.read(scope).length,1);
 assert.throws(()=>api.remove(alt,ref),/changed/);
 tab.set(ref.key,JSON.stringify({...ref.data,scope:alt}));
 assert.equal(api.read(scope).length,0);
 assert.equal(api.read(alt)[0].raw,foreign.raw);
});
test('one corrupted entry cannot hide another or be rewritten by an ordinary read',()=>{
 const {api,edit,tab}=fixture(),first=edit('A'),other=edit('B');
 for(const raw of ['{', ' '.repeat(24001), '[]', 'null', '{"version":2}',other.raw]){
  tab.set(first.key,raw);
  const rows=api.read(scope);
  assert.equal(rows.length,1);
  assert.equal(rows[0].raw,other.raw);
  assert.equal(tab.get(first.key),raw);
 }
});
test('unsupported fields, budget, agent and cursor data cannot enter the task form',()=>{
 const {api,tab,edit}=fixture(),{data,key}=edit('内容');
 const invalid=[
  {consent:true},{grant:true},{mcp_consent:true},{scenario:'normal'},{request_id:'unrelated'},
  {goal:'\ud800'},{goal:'字'.repeat(2001)},{max_steps:0},{max_wall_seconds:3601},{source_run_id:'../a'},
  {agent_id:'agent\nx'},{agent_id:''},{agent_revision:2},{planner:'unknown'},{domain_pack_ref:null}
 ];
 for(const patch of [...invalid.map(change=>({draft:{...data.draft,...change}})),
   {revision:1.2},{revision:0,ownsDraft:true},{agentRevision:0},{updatedAt:'yesterday'},
   {position:{...data.position,end:3}},{position:{...data.position,direction:'invalid'}},{consent:true}]){
  tab.set(key,JSON.stringify({...data,...patch}));
  assert.equal(api.read(scope).length,0,JSON.stringify(patch));
 }
});
test('quota failures leave the original intact and the same version can be retried',()=>{
 const {api,tab,edit}=fixture(),ref=edit('第一份');
 tab.full=true;
 assert.throws(()=>edit('补充',ref),/full/);
 assert.equal(tab.get(ref.key),ref.raw);
 tab.full=false;
 const retry=edit('补充',ref);
 tab.blocked=true;
 assert.throws(()=>api.remove(scope,retry),/denied/);
 assert.equal(tab.get(ref.key),retry.raw);
 tab.blocked=false;
 api.remove(scope,retry);
 assert.equal(tab.size,0);
});
test('a failed read is not treated as a vacant destination',()=>{
 const {api,tab,edit}=fixture(),existing=edit('保留');
 tab.denied=true;
 assert.throws(()=>api.read(scope),/denied/);
 assert.throws(()=>edit('写入',existing),/denied/);
 assert.throws(()=>edit('新增'),/denied/);
 assert.throws(()=>api.remove(scope,existing),/denied/);
 assert.equal(tab.size,1);
 assert.equal(tab.get(existing.key),existing.raw);
});
