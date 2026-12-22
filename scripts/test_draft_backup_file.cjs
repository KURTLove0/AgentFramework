'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {encode,decode,maxBytes,maxItems,capacity,itemBytes}=require('../agent_framework/webui/draft_backup_file.js');
const owner={tenant:'local',workspace:'workspace-1',principal:'user.test'};
const now=1780000002000;
const row={task:'task_1',kind:'draft',text:'  第一句 📨\r\n\t<raw>&\n末行  ',updated_at:now-1000};
const packet={format:'agent-framework/message-drafts',version:1,...owner,created_at:now,items:[row]};
const read=obj=>decode(owner,Buffer.from(JSON.stringify(obj)));

test('backup preserves the two original versions, unknown dates and exact whitespace',()=>{
  const items=[row,{...row,kind:'shared',text:'\t\n',updated_at:null}];
  const raw=encode({...owner,token:'must stay local'},items,now);
  assert.deepEqual(JSON.parse(raw),{...packet,items});
  assert.deepEqual(decode(owner,Buffer.from('\ufeff'+raw)),{...packet,items});
});

test('each identity must match the current scope and be a valid identifier',()=>{
  for(const key of ['principal','workspace','tenant']){
    assert.throws(()=>read({...packet,[key]:'another'}),/账号或工作空间/);
    for(const value of [null,2,'','a:b','a/b','a'.repeat(101),'a\n']){
      const invalid={...owner,[key]:value};
      assert.throws(()=>encode(invalid,[row]),/账号或工作空间/);
      assert.throws(()=>decode(invalid,Buffer.from(JSON.stringify({...packet,...invalid}))),/账号或工作空间/);
    }
  }
  assert.throws(()=>decode(undefined,Buffer.from(JSON.stringify(packet))),/账号或工作空间/);
});

test('invalid bytes, malformed JSON and unexpected packet fields fail without echoing secrets',()=>{
  for(const bytes of [new Uint8Array(),Buffer.from('private-text{"oops":'),Buffer.from([0xc3,0x28]),
      Buffer.from(JSON.stringify(packet).replace('task_1','private-text')).subarray(0,-1)]){
    assert.throws(()=>decode(owner,bytes),err=>!err.message.includes('private-text')&&/UTF-8|为空/.test(err.message));
  }
  const before=Buffer.from('{"value":"'),after=Buffer.from('"}');
  assert.throws(()=>decode(owner,Buffer.concat([before,Buffer.from([0xff]),after])),/UTF-8/);
  for(const value of [null,[],true,1,{},'private-text',{...packet,version:2},{...packet,version:'1'},
      {...packet,format:'another'},{...packet,token:'private-text'},{...packet,workspace:undefined},
      {...packet,['__proto__']:{error:'private-text'}}]){
    assert.throws(()=>read(value),/无法识别备份格式/);
  }
});

test('backup rejects malformed row metadata, extra labels, queue state and invalid times',()=>{
  for(const extra of [{title:'label'},{pending:false},{request_id:'id'},{kind:'pending'},{kind:'queue'},
      {task:'../task'},{task:''},{task:true},{task:'task:'},{task:'a'.repeat(101)},{updated_at:undefined}]){
    assert.throws(()=>read({...packet,items:[row,{...row,task:'second',...extra}]}),/第 2 份/);
    assert.throws(()=>encode(owner,[{...row,...extra}]),/第 1 份/);
  }
  for(const value of ['1234',0,-1,0.5,8640000000000001,Number.MAX_SAFE_INTEGER]){
    assert.throws(()=>read({...packet,created_at:value}),/格式或版本/);
    assert.throws(()=>encode(owner,[{...row,updated_at:value}]),/格式无效/);
  }
  for(const items of [[],null,{},[null],[[]]])assert.throws(()=>read({...packet,items}));
});

test('each task and version pair must be unique and two versions must differ',()=>{
  for(const other of [row,{...row,text:'different'},{...row,kind:'shared'}]){
    assert.throws(()=>read({...packet,items:[row,other]}),/重复/);
  }
  const items=[row,{...row,task:'task_2'}];
  assert.deepEqual(read({...packet,items}).items,items);
});

test('message lengths follow the editor UTF-16 limit and reject invalid Unicode',()=>{
  const full='🧩'.repeat(8000);
  for(const text of [full,'文'.repeat(16000),'\t','\r\n']){
    assert.equal(decode(owner,Buffer.from(encode(owner,[{...row,text}]))).items[0].text,text);
  }
  for(const text of [full+'a','',null,12,{},'a\u0000b','\ud800','\udfff','\ud800\ud800\udfff']){
    assert.throws(()=>read({...packet,items:[{...row,text}]}),/第 1 份/);
  }
});

test('100 drafts are allowed, and the 4 MiB limit applies to actual UTF-8 bytes',()=>{
  assert.equal(maxBytes,4*1024*1024);assert.equal(maxItems,100);
  const items=Array.from({length:100},(_,i)=>({...row,task:'task-'+i}));
  const raw=Buffer.from(encode(owner,items,now));
  assert.equal(capacity(owner,now)-items.reduce((n,row)=>n+itemBytes(row),0),maxBytes-raw.length);
  assert.equal(decode(owner,raw).items.length,100);
  const exact=Buffer.alloc(maxBytes,32);raw.copy(exact);
  assert.equal(decode(owner,exact).items.length,100);
  assert.throws(()=>decode(owner,Buffer.concat([exact,Buffer.from(' ')])),/4 MiB/);
  assert.throws(()=>encode(owner,[...items,row]),/100/);
  assert.throws(()=>read({...packet,items:[...items,row]}),/100/);
  assert.throws(()=>encode(owner,items.map(x=>({...x,text:'文'.repeat(16000)}))),/4 MiB/);
  assert.throws(()=>encode(owner,items.map(x=>({...x,text:'\u0001'.repeat(16000)}))),/4 MiB/);
});
