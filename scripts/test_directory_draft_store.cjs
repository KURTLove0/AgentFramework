'use strict';

const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {test}=require('node:test');
const vm=require('node:vm');
const script=require.resolve('../agent_framework/webui/directory_draft_store.js');
const {list,write,remove,read}=require(script);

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
  const original=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  storage=new Storage();
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
  t.after(()=>{
    if(original)Object.defineProperty(globalThis,'sessionStorage',original);
    else delete globalThis.sessionStorage;
  });
});

const scope=['tenant-demo','reviewer.2','workspace-default','project-demo',1750000000.125];
const origin=JSON.stringify(scope),legacy='workspace-legacy-'+'a'.repeat(16);
const ids={domain:'domain-'+'9'.repeat(24),workspace:'workspace-'+'b'.repeat(16)};
const fields={
  workspace:{name:'空间',business:'项目',scenario:'审阅',description:'\t说明\n<文本>  '},
  domain:{name:'领域',description:'用途',work_method:'核对 📎\n下一行'}
};
function draft(kind='workspace',id='',own=origin){
  const values={...fields[kind]},initial=JSON.stringify(Object.values(values).map(v=>id?v:''));
  return {origin:own,kind,id,revision:id?3:0,values,initial,attempt:null};
}
function pending(kind,id='',own=origin){
  const record=draft(kind,id,own),data={...record.values};
  if(kind==='workspace'||id)data.revision=record.revision;
  record.attempt={kind,id,workspace:JSON.parse(own)[2],origin:own,data,requestId:'save-'+'e'.repeat(32)};
  return record;
}
function fails(code,operation){
  assert.throws(operation,error=>error instanceof Error&&error.code===code&&
    /[\u4e00-\u9fff]/.test(error.message)&&!error.message.includes('private-content'));
}
const invalid=operation=>fails('invalid',operation);
const conflict=operation=>fails('conflict',operation);
const unavailable=operation=>fails('unavailable',operation);

test('classic script reload reads the same tab without the DOM or an in-memory fallback',()=>{
  const saved=write(pending('domain'));
  const context=vm.createContext({sessionStorage:storage,crypto:globalThis.crypto});
  vm.runInContext(readFileSync(script,'utf8'),context);
  const restored=vm.runInContext('directoryDraftStore',context);
  const result=restored.read(origin,'domain',saved.key);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),saved);
  assert.equal(restored.remove(origin,'domain',result),true);
  assert.equal(read(origin,'domain',saved.key),null);
});

test('independent drafts of one record sort newest first even in the same millisecond',t=>{
  t.mock.method(Date,'now',()=>1780000000000);
  const first=draft('workspace',legacy);
  first.values.name='';
  const a=write(first);
  first.values.scenario='本页又一次修改';
  assert.equal(a.record.values.scenario,'审阅');
  const b=write(first);
  assert.match(a.key,/^draft-[a-f0-9]{32}$/);
  assert.notEqual(a.key,b.key);
  assert.ok([...storage.data.keys()].every(k=>k.startsWith('directory-draft:v1:')&&!k.includes('审阅')));
  assert.deepEqual(list(origin,'workspace'),[b,a]);
  const edited=write({...first,revision:4},a);
  assert.equal(edited.key,a.key);
  assert.notEqual(edited.stamp,a.stamp);
  assert.deepEqual(list(origin,'workspace'),[edited,b]);
  assert.equal(remove(origin,'workspace',b),true);
  assert.equal(remove(origin,'workspace',b),true);
  assert.deepEqual(list(origin,'workspace'),[edited]);
});

test('empty forms and independent original submissions survive create, edit and adoption of the saved ID',()=>{
  for(const kind of ['workspace','domain']){
    for(const id of ['',ids[kind]]){
      const data=pending(kind,id);
      for(const key of Object.keys(data.values))data.values[key]='';
      Object.freeze(data.attempt.data);
      Object.freeze(data.attempt);
      const entry=write(data);
      assert.deepEqual(read(origin,kind,entry.key).record,data);
      assert.notEqual(entry.record.attempt.data.name,entry.record.values.name);
      const changed={...data,attempt:null,id:ids[kind],revision:data.revision+1,
        initial:JSON.stringify(Object.values(fields[kind]))};
      const adopted=write(changed,entry);
      assert.equal(adopted.key,entry.key);
      assert.deepEqual(read(origin,kind,entry.key).record,changed);
      invalid(()=>write({...changed,id:ids[kind].replace(/.$/,'c')},adopted));
      invalid(()=>write(data,adopted));
    }
  }
});

test('scope isolates tenant, principal, source workspace, project, creation time and kind',()=>{
  const entry=write(draft()),path=storage.key(0);
  const alternatives=['tenant-2','another.user',legacy,'legacy_project.42',1750000000.126];
  for(const [i,value] of alternatives.entries()){
    const own=JSON.stringify(scope.with(i,value));
    assert.deepEqual(list(own,'workspace'),[]);
    assert.equal(read(own,'workspace',entry.key),null);
    invalid(()=>remove(own,'workspace',entry));
    invalid(()=>write(draft('workspace','',own),entry));
    const independent=write(pending('domain',ids.domain,own));
    assert.deepEqual(list(own,'domain'),[independent]);
  }
  assert.deepEqual(list(origin,'workspace'),[entry]);
  assert.equal(read(origin,'domain',entry.key),null);
  invalid(()=>write(draft('domain'),entry));
  invalid(()=>remove(origin,'domain',entry));
  // Copying serialized contents across scopes must not make them readable.
  const own=JSON.stringify(scope.with(1,'other')),other=write(draft('workspace','',own));
  const otherPath=[...storage.data.keys()].find(k=>k.endsWith(other.key));
  storage.setItem(otherPath,JSON.stringify({...JSON.parse(storage.getItem(path)),key:other.key}));
  assert.equal(read(own,'workspace',other.key).record,null);
  assert.deepEqual(list(origin,'workspace'),[entry]);
});

test('strict scope, target IDs, revision and record metadata',()=>{
  for(const value of [undefined,null,{},'','{}',origin+' ','['+origin+']',JSON.stringify(scope.slice(0,-1)),
    JSON.stringify([...scope,'extra']),...[[0,'x'.repeat(101)],[1,'invalid user'],[2,'workspace-abc'],
      [2,'workspace-legacy-'+'e'.repeat(17)],[3,'project/a'],[4,'123'],[4,0],[4,-1],[4,Number.MAX_VALUE]]
      .map(([i,v])=>JSON.stringify(scope.with(i,v)))]){
    invalid(()=>list(value,'workspace'));
    invalid(()=>write({...draft(),origin:value}));
  }
  for(const kind of [null,'Workspace','',{},'__proto__','constructor']){
    invalid(()=>list(origin,kind));
    invalid(()=>write({...draft(),kind}));
  }
  for(const value of [undefined,null,[],{},'abc',{...draft(),token:'private-content'},
    {...draft(),attempt:undefined},{...draft(),['__proto__']:{}},{...draft(),[Symbol('extra')]:1}])invalid(()=>write(value));
  for(const kind of ['workspace','domain']){
    const base=draft(kind,ids[kind]);
    for(const id of ['',null,false,ids[kind]+'x',ids[kind].toUpperCase(),'../target',ids[kind==='domain'?'workspace':'domain']])
      invalid(()=>write({...base,id}));
    for(const revision of [-1,0,0.1,'3',null,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
      invalid(()=>write({...base,revision}));
    invalid(()=>write({...draft(kind),revision:1}));
  }
  assert.equal(storage.length,0);
});

test('field limits count code points in the baseline, current input and original request',()=>{
  const limits={workspace:{name:80,business:120,scenario:200,description:1000},
    domain:{name:80,description:1000,work_method:4000}};
  for(const [kind,sizes] of Object.entries(limits)){
    const base=pending(kind,ids[kind]);
    for(const [name,limit] of Object.entries(sizes)){
      const full='📎'.repeat(limit);
      base.values[name]=base.attempt.data[name]=full;
      base.initial=JSON.stringify(Object.values(base.values));
      assert.deepEqual(write(base).record,base);
      for(const value of [full+'x','中'.repeat(limit+1),null,false,{},[],1,'a\u0000b','\ud800','\udfff']){
        const values={...base.values,[name]:value};
        invalid(()=>write({...base,values}));
        invalid(()=>write({...base,initial:JSON.stringify(Object.values(values))}));
        invalid(()=>write({...base,attempt:{...base.attempt,data:{...base.attempt.data,[name]:value}}}));
      }
    }
  }
});

test('strict baseline array and form fields reject malformed input and token metadata',()=>{
  for(const kind of ['workspace','domain']){
    const base=draft(kind),values=base.values;
    for(const initial of [undefined,'',null,{},'{}','[]',JSON.stringify(Object.values(values).slice(1)),
      JSON.stringify([...Object.values(values),'']),base.initial+' ','['.repeat(35000)])invalid(()=>write({...base,initial}));
    for(const bad of [null,{},[],{...values,name:undefined},{...values,token:'private-content'},
      {...values,revision:1},{...values,csrf_token:'private-content'},{...values,['__proto__']:{}}])
      invalid(()=>write({...base,values:bad}));
    const disguised=Object.create({toJSON(){return {...values,token:'private-content'};}});
    invalid(()=>write({...base,values:Object.assign(disguised,values)}));
  }
  assert.equal(storage.length,0);
});

test('restored attempts cannot target a different record, revision, operation or session',()=>{
  for(const kind of ['workspace','domain'])for(const id of ['',ids[kind]]){
    const base=pending(kind,id),{attempt}=base;
    for(const bad of [{kind:kind==='workspace'?'domain':'workspace'},{id:id?'':ids[kind]},
      {workspace:legacy},{origin:JSON.stringify(scope.with(0,'different'))},{token:'private-content'},
      {requestId:'save-'+'A'.repeat(32)},{requestId:'save-'+'1'.repeat(33)},{requestId:null},
      {requestId:'save-'+'1'.repeat(31)},{requestId:'private-content'},{data:null},{data:[]}])
      invalid(()=>write({...base,attempt:{...attempt,...bad}}));
    for(const bad of [{revision:kind==='domain'&&!id?0:base.revision+1},{revision:undefined},
      {name:'   '},{request_id:attempt.requestId},{csrf_token:'private-content'},{id},...(
        kind==='workspace'?[{business:''},{scenario:'\t'}]:[{work_method:undefined}])])
      invalid(()=>write({...base,attempt:{...attempt,data:{...attempt.data,...bad}}}));
  }
  assert.equal(storage.length,0);
});

test('stale updates and removals compare original bytes, not just the stamp',()=>{
  const old=write(draft()),path=storage.key(0);
  const copy=read(origin,'workspace',old.key);
  const latest=write(pending('workspace'),old);
  conflict(()=>write(draft(),copy));
  conflict(()=>remove(origin,'workspace',copy));
  assert.deepEqual(read(origin,'workspace',old.key),latest);
  const raw=JSON.parse(storage.getItem(path));
  raw.record.values.name='另一编辑者';
  storage.setItem(path,JSON.stringify(raw));
  conflict(()=>write(draft(),latest));
  conflict(()=>remove(origin,'workspace',latest));
  const changed=read(origin,'workspace',old.key);
  assert.equal(changed.record.values.name,'另一编辑者');
  invalid(()=>remove(origin,'workspace',{...changed}));
  assert.equal(remove(origin,'workspace',changed),true);
  conflict(()=>write(draft(),changed));
  assert.equal(storage.length,0);
});

test('corrupted or copied entries are isolated, never rewritten and only removed by exact match',()=>{
  const entry=write(pending('workspace')),path=storage.key(0),original=storage.getItem(path);
  const healthy=write(draft());
  for(const bytes of ['', 'private-content{', 'null', '[]', 'x'.repeat(131073),
      '{"at":1,'+original.slice(1),JSON.stringify({...entry,stamp:'bad'}),
      JSON.stringify({...entry,at:-1}),JSON.stringify({...entry,key:healthy.key}),
      JSON.stringify({...entry,record:{...entry.record,token:'private-content'}})]){
    storage.setItem(path,bytes);
    const broken=read(origin,'workspace',entry.key);
    assert.deepEqual(broken,{key:entry.key,record:null,stamp:null,at:0});
    assert.deepEqual(list(origin,'workspace'),[healthy,broken]);
    invalid(()=>write(draft(),broken));
    assert.equal(storage.getItem(path),bytes);
    storage.setItem(path,'replacement');
    conflict(()=>remove(origin,'workspace',broken));
    assert.equal(remove(origin,'workspace',read(origin,'workspace',entry.key)),true);
  }
  storage.setItem(path.replace(entry.key,'"><script>'),'foreign');
  storage.setItem('other-key','other');
  assert.deepEqual(list(origin,'workspace'),[healthy]);
  invalid(()=>read(origin,'workspace','"><script>'));
  assert.equal(storage.length,3);
});

test('blocked storage, quota failures and missing random IDs never report a successful write',t=>{
  const entry=write(draft()),initial=storage.getItem(storage.key(0));
  const blocked=()=>{throw Error('private-content');};
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,get:blocked});
  for(const op of [()=>list(origin,'workspace'),()=>read(origin,'workspace',entry.key),
    ()=>write(draft()),()=>remove(origin,'workspace',entry)])unavailable(op);
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
  const fake=t.mock.method(storage,'setItem',()=>{throw Object.assign(Error('private-content'),{name:'QuotaExceededError'});});
  assert.throws(()=>write(pending('workspace'),entry),error=>error.code==='unavailable'&&/已满/.test(error.message));
  fake.mock.restore();
  for(const [method,action] of [['getItem',()=>write(draft(),entry)],['key',()=>list(origin,'workspace')],
      ['removeItem',()=>remove(origin,'workspace',entry)]]){
    const mock=t.mock.method(storage,method,blocked);
    unavailable(action);
    mock.mock.restore();
  }
  t.mock.method(globalThis.crypto,'randomUUID',blocked);
  unavailable(()=>write(draft()));
  assert.equal(storage.getItem(storage.key(0)),initial);
  assert.deepEqual(list(origin,'workspace'),[entry]);
});

test('silently ignored writes and removals keep the previous draft available',t=>{
  const entry=write(pending('domain'));
  t.mock.method(storage,'setItem',()=>{});
  t.mock.method(storage,'removeItem',()=>{});
  unavailable(()=>write(draft('domain')));
  unavailable(()=>write(draft('domain'),entry));
  unavailable(()=>remove(origin,'domain',entry));
  assert.deepEqual(list(origin,'domain'),[entry]);
});
