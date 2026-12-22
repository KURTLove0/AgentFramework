'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const script=readFileSync(require.resolve('../agent_framework/webui/directory_draft_store.js'),'utf8');
const origin=JSON.stringify(['tenant','reviewer','workspace-default','project-demo',1781000000.5]);
const other=origin.replace('reviewer','another');
const kind='domain';
const denied=()=>{throw new DOMException('private-content','SecurityError');};
const quota=()=>{throw new DOMException('private-content','QuotaExceededError');};
const error=code=>err=>err.code===code&&/[\u4e00-\u9fff]/.test(err.message)&&!err.message.includes('private-content');
const conflict=error('conflict'),invalid=error('invalid'),unavailable=error('unavailable');

class Storage {
  data=new Map();
  get length(){return this.data.size;}
  key(i){return [...this.data.keys()][i]??null;}
  getItem(key){return this.data.get(key)??null;}
  setItem(key,value){this.data.set(key,value);}
  removeItem(key){this.data.delete(key);}
}

// Distinct script realms and tab stores, one browser-local store and lock manager.
class Browser {
  local=new Storage();
  busy=new Set();
  requests=[];
  async request(path,options,callback){
    this.requests.push({path,...options});
    if(this.busy.has(path))return callback(null);
    this.busy.add(path);
    try{
      if(this.gate)await this.gate;
      const result=callback({name:path,mode:options.mode});
      assert.equal(result?.then,undefined,'storage operations inside the lock must be synchronous');
      return result;
    }finally{this.busy.delete(path);}
  }
  tab(){
    const session=new Storage();
    const context=vm.createContext({navigator:{locks:this},localStorage:this.local,
      sessionStorage:session,crypto:globalThis.crypto});
    const store=vm.runInContext(script+'\ndirectoryDraftStore',context);
    return {session,store,context};
  }
}

function draft(type=kind,owner=origin){
  const workspace=type==='workspace';
  const id=workspace?'workspace-legacy-'+'c'.repeat(16):'domain-'+'9'.repeat(24);
  const shared={name:'保存前',description:'  说明\n第二行 🧩  '};
  const data=workspace?{name:shared.name,business:'调研',scenario:'审阅',description:shared.description}:
    {...shared,work_method:'核对原文'};
  return {origin:owner,kind:type,id,revision:2,initial:JSON.stringify(Object.values(data)),
    values:{...data,name:'后续修改'},attempt:{origin:owner,kind:type,id,workspace:'workspace-default',
      requestId:'save-'+'1'.repeat(32),data:{...data,revision:2}}};
}
function setup(){
  const browser=new Browser(),{store,session,context}=browser.tab();
  const entry=store.write(draft()),tabKey=session.key(0),raw=session.getItem(tabKey);
  const localKey=tabKey.replace('directory-draft:v1:','directory-held:v1:');
  return {browser,store,session,context,local:browser.local,entry,tabKey,localKey,raw};
}

test('explicit round trip keeps key, timestamp, independent pending input and exact original bytes',async()=>{
  const {browser,store,session,local,entry,tabKey,localKey,raw}=setup();
  assert.equal(local.length,0);
  assert.equal(store.held(origin,kind).length,0);
  assert.equal(browser.requests.length,0);
  entry.record.values.name='not saved to storage';
  const moved=await store.move(origin,kind,entry,true);
  assert.equal(JSON.stringify(moved),raw);
  assert.equal(local.getItem(localKey),raw);
  assert.equal(session.length,0);
  assert.equal(store.read(origin,kind,moved.key),null);
  assert.equal(store.list(origin,kind).length,0);
  assert.throws(()=>store.remove(origin,kind,moved),invalid);
  assert.throws(()=>store.write(draft(),moved),invalid);
  await assert.rejects(store.move(origin,kind,entry,true),conflict);
  const next=browser.tab(),[held]=next.store.held(origin,kind);
  const recovered=await next.store.move(origin,kind,held,false);
  assert.equal(JSON.stringify(recovered),raw);
  assert.equal(next.session.getItem(tabKey),raw);
  assert.equal(next.store.held(origin,kind).length,0);
  assert.equal(recovered.record.attempt.data.name,'保存前');
  assert.equal(recovered.record.values.name,'后续修改');
  assert.ok(next.store.remove(origin,kind,recovered));
  assert.equal(local.length,0);
  assert.deepEqual(browser.requests,Array(3).fill({path:localKey,mode:'exclusive',ifAvailable:true}));
});

test('held listing stays scoped, sorted by original time, and independent of blocked tab storage',async()=>{
  const {store,context,local,entry}=setup();
  const newer=store.write(draft()),space=store.write(draft('workspace')),foreign=store.write(draft(kind,other));
  for(const item of [newer,entry,space,foreign])
    await store.move(item.record.origin,item.record.kind,item,true);
  Object.defineProperty(context,'sessionStorage',{get:denied});
  assert.deepEqual(Array.from(store.held(origin,kind),item=>item.key),[newer.key,entry.key]);
  assert.deepEqual(Array.from(store.held(origin,'workspace'),item=>item.key),[space.key]);
  assert.deepEqual(Array.from(store.held(other,kind),item=>item.key),[foreign.key]);
  const [held]=store.held(origin,kind);
  await assert.rejects(store.move(origin,kind,held,false),unavailable);
  assert.equal(local.length,4);
  assert.equal(await store.removeHeld(origin,kind,held),true);
  assert.equal(local.length,3);
});

test('scope, store direction, original handles and active callbacks are validated before writes',async()=>{
  const {store,entry,session,local,tabKey,raw}=setup();
  for(const action of [
    ()=>store.move(other,kind,entry,true),()=>store.move(origin,'workspace',entry,true),
    ()=>store.move(origin,kind,entry,'true'),()=>store.move(origin,kind,entry,false),
    ()=>store.move(origin,kind,{...entry},true),()=>store.move(origin,kind,entry,true,false),
    ()=>store.removeHeld(origin,kind,entry)
  ])await assert.rejects(action(),invalid);
  assert.equal(local.length,0);
  assert.equal(session.getItem(tabKey),raw);
  const held=await store.move(origin,kind,entry,true);
  await assert.rejects(store.move(origin,kind,held,true),invalid);
  await assert.rejects(store.removeHeld(other,kind,held),invalid);
  await assert.rejects(store.removeHeld(origin,kind,{...held}),invalid);
  assert.equal(local.length,1);
});

test('malformed or scope-substituted browser records may only be explicitly removed by exact snapshot',async()=>{
  const {browser,store,entry,local,localKey,raw}=setup();
  await store.move(origin,kind,entry,true);
  for(const bytes of ['{broken','',raw.replaceAll('reviewer','another'),
    raw.replace('"attempt":','"token":"private-content","attempt":')]){
    local.setItem(localKey,bytes);
    const [bad]=store.held(origin,kind);
    assert.equal(bad.record,null);
    await assert.rejects(store.move(origin,kind,bad,false),invalid);
    assert.equal(local.getItem(localKey),bytes);
    local.setItem(localKey,'later');
    await assert.rejects(store.removeHeld(origin,kind,bad),conflict);
    assert.equal(local.getItem(localKey),'later');
    assert.equal(await store.removeHeld(origin,kind,store.held(origin,kind)[0]),true);
    assert.equal(local.length,0);
  }
  assert.ok(browser.requests.every(request=>request.path===localKey));
});

test('no lock or inaccessible local storage never disables existing tab-only operations',async()=>{
  for(const mode of ['absent','throws','silent','blocked']){
    const {context,store,entry,session,tabKey,raw,local}=setup();
    if(mode==='absent')context.navigator={};
    if(mode==='throws')context.navigator.locks={request:denied};
    if(mode==='silent')context.navigator.locks={request:async()=>null};
    if(mode==='blocked'){
      Object.defineProperty(context,'localStorage',{get:denied});
      assert.throws(()=>store.held(origin,kind),unavailable);
    }
    await assert.rejects(store.move(origin,kind,entry,true),unavailable);
    assert.equal(local.length,0);
    assert.equal(session.getItem(tabKey),raw);
    const current=store.list(origin,kind)[0];
    assert.equal(JSON.stringify(current),raw);
    const updated=store.write(draft(),current);
    assert.ok(store.remove(origin,kind,updated));
  }
});

test('another tab cannot take or delete while the first tab is acquiring this same lock',async()=>{
  const {browser,store,entry,local,session,tabKey,localKey,raw}=setup();
  const held=await store.move(origin,kind,entry,true);
  const next=browser.tab(),[otherCopy]=next.store.held(origin,kind);
  const gate=Promise.withResolvers();browser.gate=gate.promise;
  const taking=store.move(origin,kind,held,false);
  assert.ok(browser.busy.has(localKey));
  await assert.rejects(next.store.move(origin,kind,otherCopy,false),e=>conflict(e)&&/重试/.test(e.message));
  await assert.rejects(next.store.removeHeld(origin,kind,otherCopy),conflict);
  assert.equal(local.getItem(localKey),raw);
  gate.resolve();await taking;
  assert.equal(session.getItem(tabKey),raw);
  assert.equal(local.length,0);
  await assert.rejects(next.store.move(origin,kind,otherCopy,false),conflict);
  await assert.rejects(next.store.removeHeld(origin,kind,otherCopy),conflict);
  assert.equal(next.session.length,0);
  assert.ok(browser.requests.every(r=>r.path===localKey&&r.mode==='exclusive'&&r.ifAvailable===true));
});

test('navigation or identity changes while waiting cancel either transfer and deletion',async()=>{
  for(const action of ['hold','take','remove']){
    const {browser,store,entry,local,session,tabKey,localKey,raw}=setup();
    const source=action==='hold'?entry:await store.move(origin,kind,entry,true);
    const gate=Promise.withResolvers();browser.gate=gate.promise;
    let current=true;
    const operation=action==='remove'?store.removeHeld(origin,kind,source,()=>current):
      store.move(origin,kind,source,action==='hold',()=>current);
    current=false;gate.resolve();
    await assert.rejects(operation,conflict);
    assert.equal(session.getItem(tabKey),action==='hold'?raw:null);
    assert.equal(local.getItem(localKey),action==='hold'?null:raw);
  }
});

test('stale sources and mismatched destinations do not overwrite either side even with an identical stamp',async()=>{
  for(const toBrowser of [true,false])for(const mode of ['missing','edited','different','damaged']){
    const {browser,store,entry,local,session,tabKey,localKey,raw}=setup();
    const source=toBrowser?entry:await store.move(origin,kind,entry,true);
    const [from,into,a,b]=toBrowser?[session,local,tabKey,localKey]:[local,session,localKey,tabKey];
    const gate=Promise.withResolvers();browser.gate=gate.promise;
    const transfer=store.move(origin,kind,source,toBrowser);
    const changed=raw.replace('后续修改','并发修改');
    if(mode==='missing')from.removeItem(a);
    if(mode==='edited')from.setItem(a,changed);
    if(mode==='different')into.setItem(b,changed);
    if(mode==='damaged')into.setItem(b,'{damaged');
    const before=[from.getItem(a),into.getItem(b)];
    gate.resolve();await assert.rejects(transfer,conflict);
    assert.deepEqual([from.getItem(a),into.getItem(b)],before);
  }
});

test('quota, ignored writes, unreadable or corrupted destination cannot remove the original',async()=>{
  for(const toBrowser of [true,false])for(const mode of ['quota','ignored','unreadable','damaged']){
    const {store,entry,local,session,tabKey,localKey,raw}=setup();
    const source=toBrowser?entry:await store.move(origin,kind,entry,true);
    const [from,into,a,b]=toBrowser?[session,local,tabKey,localKey]:[local,session,localKey,tabKey];
    if(mode==='quota')into.setItem=quota;
    if(mode==='ignored')into.setItem=()=>{};
    if(mode==='unreadable')into.setItem=(key,value)=>{into.data.set(key,value);into.getItem=denied;};
    if(mode==='damaged')into.setItem=key=>into.data.set(key,'{truncated');
    await assert.rejects(store.move(origin,kind,source,toBrowser),mode==='damaged'?conflict:unavailable);
    assert.equal(from.getItem(a),raw);
    if(mode==='unreadable'){
      delete into.getItem;into.setItem=quota;
      await store.move(origin,kind,source,toBrowser);
      assert.equal(into.getItem(b),raw);
      assert.equal(from.getItem(a),null);
    }
  }
});

test('partial cleanup leaves both copies retryable without rewriting an identical destination',async()=>{
  for(const toBrowser of [true,false])for(const mode of ['throws','ignored']){
    const {store,entry,local,session,tabKey,localKey,raw}=setup();
    const source=toBrowser?entry:await store.move(origin,kind,entry,true);
    const [from,into,a,b]=toBrowser?[session,local,tabKey,localKey]:[local,session,localKey,tabKey];
    from.removeItem=mode==='throws'?denied:()=>{};
    await assert.rejects(store.move(origin,kind,source,toBrowser),e=>unavailable(e)&&/目标副本/.test(e.message));
    assert.deepEqual([from.getItem(a),into.getItem(b)],[raw,raw]);
    delete from.removeItem;into.setItem=quota;
    const result=await store.move(origin,kind,source,toBrowser);
    assert.equal(JSON.stringify(result),raw);
    assert.deepEqual([from.getItem(a),into.getItem(b)],[null,raw]);
  }
});

test('a replacement during verification survives cleanup, alongside the original destination copy',async()=>{
  const {store,entry,session,local,tabKey,localKey,raw}=setup();
  const replacement=raw.replace('后续修改','此处已更新');
  local.setItem=(key,value)=>{
    local.data.set(key,value);
    session.setItem(tabKey,replacement);
  };
  await assert.rejects(store.move(origin,kind,entry,true),conflict);
  assert.equal(session.getItem(tabKey),replacement);
  assert.equal(local.getItem(localKey),raw);
  await assert.rejects(store.move(origin,kind,store.held(origin,kind)[0],false),conflict);
  assert.equal(session.getItem(tabKey),replacement);
  assert.equal(local.getItem(localKey),raw);
});

test('a page leaving during handoff cannot clear the source, and an exact retry can finish',async()=>{
  for(const replaced of [false,true]){
    const {store,entry,session,local,tabKey,localKey,raw}=setup();
    const active=()=>{
      if(!local.length)return true;
      if(!replaced)return false;
      local.setItem(localKey,'another draft');
      return true;
    };
    await assert.rejects(store.move(origin,kind,entry,true,active),conflict);
    assert.equal(session.getItem(tabKey),raw);
    assert.equal(local.getItem(localKey),replaced?'another draft':raw);
    if(!replaced){
      const result=await store.move(origin,kind,entry,true);
      assert.equal(JSON.stringify(result),raw);
      assert.equal(session.length,0);
    }
  }
});
