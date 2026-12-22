'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const script=readFileSync(require.resolve('../agent_framework/webui/directory_save.js'),'utf8');

function setup(){
 const workspace={id:'workspace-default',project_id:'project-demo',created_at:250};
 const meta={tenant:'one',principal:'alice',workspace};
 const calls=[],queue=[];
 const ui={crypto,state:{workspaceId:workspace.id,meta},$:()=>({addEventListener(){}}),
  async api(path,body,timeout,refresh,context){
   calls.push({path,body,workspace:context.workspace,payload:context.payload});
   const result=queue.shift();
   if(result instanceof Error)throw result;
   return result;
  }};
 runInNewContext(script,ui);
 const data={name:'  资料核对 ',description:'\u3000核实来源\n',work_method:'列明出处',revision:2};
 const saved={...data,id:'domain-'+'a'.repeat(24),revision:3,name:'资料核对',description:'核实来源'};
 const attempt=ui.directorySaveAttempt('domain',saved.id,data,workspace.id);
 const receipt={saved,request_id:attempt.requestId,current:{...saved,archived:false}};
 return {calls,queue,meta,data,saved,receipt,attempt,ui,send:action=>ui.directorySaveRequest(attempt,action)};
}
const unknown=error=>error.directoryIssue==='unknown';

test('draft from another service, principal or workspace cannot be read or resent',async()=>{
 for(const field of ['tenant','principal','id','project_id','created_at']){
  const {meta,send,calls}=setup();
  if(field in meta)meta[field]='other';else meta.workspace[field]='other';
  await assert.rejects(send('review'),unknown);
  await assert.rejects(send('retry'),unknown);
  assert.equal(calls.length,0);
 }
});
test('a success must match the request, target, normalized text and saved revision',async()=>{
 const {queue,send,saved,attempt}=setup();
 for(const change of [{id:'domain-'+'b'.repeat(24)},{request_id:'other'},{name:'另一领域'},{revision:4},{work_method:null},{replayed:'yes'}]){
  queue.push({...saved,request_id:attempt.requestId,...change});
  await assert.rejects(send('save'),unknown);
 }
 queue.push({...saved,request_id:attempt.requestId});
 assert.equal((await send('save')).saved.revision,3);
});
test('a review must not accept an older revision or a different record as current',async()=>{
 const {calls,queue,send,receipt}=setup();
 for(const change of [{id:'domain-'+'b'.repeat(24)},{name:'内容不一致'},{revision:2},{archived:'no'},{archived:true}]){
  queue.push({...receipt,current:{...receipt.current,...change}});
  await assert.rejects(send('review'),unknown);
 }
 assert.ok(calls.every(c=>c.body===undefined&&c.payload===undefined));
});
test('only an explicit missing receipt on a read permits a retry',async()=>{
 const {queue,send,calls}=setup();
 for(const status of [404,403,429,500,503]){
  queue.push(Object.assign(Error('unavailable'),{status}));
  await assert.rejects(send('review'),unknown);
 }
 queue.push(Object.assign(Error('missing'),{status:404,code:'directory_save_missing'}));
 await assert.rejects(send('review'),e=>e.directoryIssue==='missing');
 await assert.rejects(send('look-up'),/无效/);
 assert.equal(calls.length,6);
 assert.ok(calls.every(c=>c.body===undefined));
});
test('a replay sends the exact original and reads latest state even after archival',async()=>{
 const {attempt,data,calls,queue,receipt,send}=setup();
 queue.push(new TypeError('network'));
 await assert.rejects(send('save'),unknown);
 data.name='新输入';
 queue.push({...receipt.saved,request_id:attempt.requestId,replayed:true},
  {...receipt,current:{...receipt.current,revision:4,archived:true}});
 const result=await send('retry');
 assert.equal(result.current.archived,true);
 assert.equal(result.saved.revision,3);
 assert.equal(calls.length,3);
 assert.deepEqual(calls[0],calls[1]);
 assert.equal(calls[2].body,undefined);
});
test('a workspace receipt must agree with its original project and creation time',async()=>{
 const {ui,meta,queue}=setup();
 const data={name:'交付',business:'服务',scenario:'审阅',description:'',revision:0};
 const attempt=ui.directorySaveAttempt('workspace','',data,meta.workspace.id);
 const saved={...data,revision:1,project_id:'project-1',id:'workspace-'+'b'.repeat(16),created_at:1,updated_at:1,deleted:false};
 for(const change of [{project_id:'project-2'},{created_at:2}]){
  queue.push({request_id:attempt.requestId,saved,current:{...saved,revision:2,...change}});
  await assert.rejects(ui.directorySaveRequest(attempt,'review'),unknown);
 }
 queue.push({request_id:attempt.requestId,saved,current:{...saved,revision:2,deleted:true}});
 assert.equal((await ui.directorySaveRequest(attempt,'review')).current.deleted,true);
});
