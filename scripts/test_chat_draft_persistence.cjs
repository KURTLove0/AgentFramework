'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync(require.resolve('../agent_framework/webui/chat_draft.js'),'utf8');
const key='t:w:p:task',sharedKey='task-chat-draft:v2:'+key,tabKey='task-chat-tab:v1:'+key;
const version=(text,stamp)=>JSON.stringify({v:1,text,stamp,updated_at:120});
const damaged=JSON.stringify({v:1,scope:key,text:'  取回📦\n ',base:{bad:true}});
function fixture(){
  class Storage extends Map{
    writes=0;
    getItem(k){if(this.unreadable)throw Error('read denied');return this.get(k)??null;}
    setItem(k,v){this.writes++;if(this.full)throw Error('quota');this.set(k,v);}
    removeItem(k){this.writes++;this.delete(k);}
  }
  const local=new Storage(),tab=new Storage(),drafts=new Map();
  const context=vm.createContext({
    crypto,document:{addEventListener(){}},window:{addEventListener(){}},taskChatScope:()=>null,
    navigator:{locks:{request:async(name,call)=>call()}},taskChatUI:{drafts},localStorage:local,sessionStorage:tab
  });
  vm.runInContext(source,context);
  return {local,tab,drafts,api:context,read:()=>context.readChatDraft(key),edit:text=>context.updateChatDraft(text,key)};
}

test('a failed reviewed write cannot advance the version used on the next edit',async()=>{
  const {local,tab,api,read,edit}=fixture();
  local.set(sharedKey,version('先前','v1'));
  const record=read(),original=structuredClone(record),savedTab=tab.get(tabKey);
  const newer=version('另一页','v2');local.set(sharedKey,newer);local.full=true;
  assert.throws(()=>api.storeChatDraftVersion(key,api.readSharedChatDraft(key),'本页新输入',123),/quota/);
  assert.deepEqual(structuredClone(record),original);
  assert.equal(tab.get(tabKey),savedTab);
  local.full=false;
  assert.equal(await edit('本页新输入！'),false);
  assert.equal(local.get(sharedKey),newer);
  assert.equal(JSON.parse(tab.get(tabKey)).base,original.base);
  assert.equal(record.conflict,true);
});

test('matching text with a different stamp still requires explicit review',async()=>{
  const {local,read,edit}=fixture();
  local.set(sharedKey,version('同文','first'));
  const record=read();
  local.set(sharedKey,version('同文','second'));
  assert.equal(await edit('后来输入'),false);
  assert.equal(record.conflict,true);
  assert.equal(local.writes,0);
  assert.equal(JSON.parse(local.get(sharedKey)).stamp,'second');
});

test('a protected tab record survives open, autosave and draft clearing',async()=>{
  const {local,tab,read,edit}=fixture();
  tab.set(tabKey,damaged);
  local.set(sharedKey,version('共享原稿','v1'));
  assert.equal(read().text,'共享原稿');
  assert.equal(read().tabProtected,true);
  for(const text of ['新输入','']){
    assert.equal(await edit(text),true);
    assert.equal(JSON.parse(local.get(sharedKey)).text,text);
    assert.equal(tab.get(tabKey),damaged);
  }
  assert.equal(tab.writes,0);
});

test('a transient read denial also blocks automatic replacement of tab data',async()=>{
  const {tab,read,edit}=fixture();
  const valid=JSON.stringify({v:1,scope:key,text:'未共享的旧输入',base:null});
  tab.set(tabKey,valid);tab.unreadable=true;
  assert.equal(read().tabProtected,true);
  tab.unreadable=false;
  await edit('继续编辑');
  assert.equal(tab.get(tabKey),valid);
  assert.equal(tab.writes,0);
});

test('recovery extracts only scoped plaintext from a bounded known schema',()=>{
  const {api}=fixture(),recover=raw=>api.recoverableChatDraftText(key,raw);
  assert.equal(recover(damaged),'  取回📦\n ');
  const valid=JSON.parse(damaged),atLimit='📦'.repeat(8000);
  assert.equal(recover(JSON.stringify({...valid,text:atLimit})),atLimit);
  for(const patch of [{v:2},{scope:'t:w:other:task'},{scope:'t:w:p:task2'},{text:7},{text:atLimit+'!'}]){
    assert.equal(recover(JSON.stringify({...valid,...patch})), '');
  }
  for(const raw of [null,'{',damaged+' '.repeat(300001)])assert.equal(recover(raw),'');
});

test('an explicit tab repair has no fallback deletion when quota is exhausted',()=>{
  const {local,tab,read,api}=fixture();
  tab.set(tabKey,damaged);const record=read();tab.full=true;
  assert.throws(()=>api.storeChatDraftTab(record),/quota/);
  assert.equal(tab.get(tabKey),damaged);
  assert.equal(record.tabProtected,true);
  tab.full=false;api.storeChatDraftTab(record);
  assert.equal(record.tabProtected,false);
  assert.equal(record.tabSaved,true);
  assert.equal(api.readChatDraftTab(key).base,record.base);
  assert.equal(local.writes,0);
});
