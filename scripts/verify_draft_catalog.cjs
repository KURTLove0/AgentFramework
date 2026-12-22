/* Run the actual editor parsers against isolated, instrumented browser storage. */
'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const scripts=['chat_draft','task_message','task_message_edit','draft_catalog'].map(file=>
  new vm.Script(readFileSync(path.join(__dirname,'../agent_framework/webui',file+'.js'),'utf8'),{filename:file+'.js'}));

class Storage extends Map{
  reads=[];writes=0;
  get length(){return this.size;}
  key(index){return [...this.keys()][index]??null;}
  getItem(key){this.reads.push(key);return this.get(key)??null;}
  setItem(key,value){this.writes++;this.set(key,value);}
  removeItem(key){this.writes++;this.delete(key);}
}
const identity={tenant:'t',workspace:'w',principal:'p'};
const scope=id=>'t:w:p:'+id;
const legacy=id=>'task-chat-draft:'+scope(id);
const shared=id=>'task-chat-draft:v2:'+scope(id);
const tab=id=>'task-chat-tab:v1:'+scope(id);
const message=id=>'task-message:v1:'+JSON.stringify(['t','p','w',id]);
const queue=id=>'task-queue-edit:'+JSON.stringify(['t','w','p',id]);
const version=(text,updated_at,stamp='s')=>JSON.stringify({v:1,text,updated_at,stamp});
const copy=(id,text,base,updated_at)=>JSON.stringify({v:1,scope:scope(id),text,base,updated_at});
const pending=(task,content,request_id='m')=>({scope:{...identity,task},payload:{request_id,revision:1,content}});
const edit=(content,turn=3)=>({v:1,revision:0,turn,content});
function fixture(){
  const local=new Storage(),session=new Storage();
  const state={meta:{tenant:'t',principal:'p'},workspaceId:'w'};
  const context=vm.createContext({
    state,localStorage:local,sessionStorage:session,crypto,now:100,
    taskChatUI:{drafts:new Map(),pending:new Map()},taskChatScope:()=>null,
    document:{addEventListener(){}},window:{addEventListener(){}},
    navigator:{locks:{request:async(key,callback)=>callback()}}
  });
  const run=code=>vm.runInContext(code,context);
  run('Date.now=()=>now');
  for(const script of scripts)script.runInContext(context);
  const snapshot=()=>run('JSON.stringify([chatDraftRecords,taskChatUI.drafts,taskChatUI.pending,taskMessageCleanup,taskQueueDrafts].map(m=>[...m]))');
  const scan=()=>{
    const writes=local.writes+session.writes,before=snapshot();
    const result=JSON.parse(run('JSON.stringify(scanDraftCatalog())'));
    assert.equal(local.writes+session.writes,writes,'catalog must not write or remove browser records');
    assert.equal(snapshot(),before,'catalog must not create, edit or consume editor records');
    return result;
  };
  return {local,session,state,run,scan,context};
}
async function main(){
  const checks=[];
  const pass=name=>{checks.push(name);console.log('PASS '+name);};
  {
    const {local,session,scan,state}=fixture();
    for(const key of [legacy('other:task'),shared('other:task'),'task-chat-draft:v2:t:w:pp:a','task-chat-draft:t:x:p:b',
      'task-chat-draft:v2:other:w:p:a',shared('../a'),shared('a'.repeat(101))])local.set(key,'outside');
    for(const key of [tab('a:b'),'task-chat-tab:v1:tt:w:p:a','task-message:v1:["t","w","p","task"]',
      'task-queue-edit:["t","p","w","task"]',queue('../a'),'task-message:v1:{bad'])session.set(key,'outside');
    assert.deepEqual(scan(),{items:[],warnings:[]});
    assert.deepEqual(local.reads.concat(session.reads),[]);
    local.set(legacy('a'),'ok');
    state.meta=null;
    assert.equal(scan().items.length,0);
    assert.deepEqual(local.reads,[]);
    pass('账号、工作空间和完整任务编号匹配后才读取草稿');
  }
  {
    const {local,session,scan}=fixture();
    local.set(legacy('legacy'),'旧格式');
    local.set(legacy('gone'),'旧输入');
    local.set(shared('gone'),version('',150));
    local.set(shared('latest'),version('📦 最新',120));
    local.set(shared('second'),version('在前',99));
    session.set(tab('second'),copy('second','在前',JSON.stringify([2,local.get(shared('second'))])));
    const {items,warnings}=scan();
    assert.deepEqual(warnings,[]);
    assert.deepEqual(items.map(r=>[r.task,r.updated_at]),[['latest',120],['second',99],['legacy',null]]);
    assert.ok(items.every(r=>r.shared===null&&!r.conflict&&!r.pending&&!r.queue));
    assert.ok(!local.reads.includes(legacy('gone')));
    pass('兼容旧格式，已清空的新版不会重新显示旧草稿，同文副本去重');
  }
  {
    const {local,session,scan}=fixture();
    const start=version('原文',80);
    session.set(tab('a'),copy('a','本页',JSON.stringify([2,start]),100));
    local.set(shared('a'),version('另一页',110));
    const item=()=>scan().items[0];
    assert.deepEqual(item(),{task:'a',text:'本页',shared:'另一页',conflict:true,
      updated_at:100,status:'草稿待核对',queue:null,pending:null});
    local.set(shared('a'),version('',110));
    assert.equal(item().shared,'');
    local.set(shared('a'),version('本页',120,'new'));
    assert.equal(item().shared,null);
    assert.equal(item().conflict,true);
    session.set(tab('a'),copy('a','',JSON.stringify([2,start]),130));
    assert.deepEqual([item().text,item().shared,item().updated_at],['','本页',120]);
    local.set(shared('a'),version('',140));
    assert.deepEqual(scan().items,[]);
    pass('重读区分跨页变化、清空和仅剩共享草稿，不重复展示同文版本');
  }
  {
    const {local,session,scan,run,context}=fixture();
    local.set(legacy('a'),'旧内容');
    run('readChatDraft("t:w:p:a")');
    assert.equal(scan().items[0].updated_at,null);
    await run('updateChatDraft("本页输入","t:w:p:a")');
    for(const v of [local.get(shared('a')),session.get(tab('a'))])assert.equal(JSON.parse(v).updated_at,100);
    context.now=200;
    await run('updateChatDraft("本页输入","t:w:p:a")');
    run('chatDraftRecords.clear();taskChatUI.drafts.clear();readChatDraft("t:w:p:a");readChatDraft("t:w:p:empty")');
    assert.equal(scan().items[0].updated_at,100);
    assert.equal(JSON.parse(session.get(tab('empty'))).updated_at,undefined);
    context.navigator.locks=null;
    await run('updateChatDraft("未同步","t:w:p:a")');
    assert.deepEqual([scan().items[0].text,scan().items[0].updated_at],['未同步',200]);
    assert.equal(JSON.parse(local.get(shared('a'))).updated_at,100);
    assert.equal(JSON.parse(session.get(tab('a'))).updated_at,200);
    pass('编辑时记录时间，读取、刷新和重复保存不改变时间，本页副本优先');
  }
  {
    const {session,scan,run,context}=fixture();
    session.set(message('a'),JSON.stringify(pending('a','首发')));
    session.set(message('b'),JSON.stringify(pending('b','原消息','retry:3')));
    session.set(message('gone'),run('resolvedTaskMessageCopy'));
    session.set(message('resolved'),JSON.stringify(pending('resolved','已确认')));
    run('taskMessageCleanup.set(taskMessageKey({tenant:"t",workspace:"w",principal:"p",task:"resolved"}),'+
      JSON.stringify(session.get(message('resolved')))+')');
    session.set(queue('a'),JSON.stringify(edit('排队中的修改')));
    const {items,warnings}=scan();
    assert.deepEqual(warnings,[]);
    assert.deepEqual(items.map(r=>r.task),['a','b']);
    assert.equal(items[0].pending.text,'首发');
    assert.deepEqual(items[0].queue,{text:'排队中的修改',turn:3,label:'第 3 轮修改未保存'});
    assert.match(items[1].pending.label,/3 轮重试/);
    session.set(message('resolved'),JSON.stringify(pending('resolved','重新发送')));
    assert.equal(scan().items.find(r=>r.task==='resolved').pending.text,'重新发送');
    context.taskChatUI.pending.set(scope('a'),pending('a','在途新内容'));
    run('taskQueueDrafts.set(queueEditKey("a"),{v:1,content:"稍后又改",revision:0,turn:3,needsReview:true})');
    const row=scan().items.find(r=>r.task==='a');
    assert.deepEqual([row.pending.text,row.queue.text],['在途新内容','稍后又改']);
    pass('同任务发送和排队修改可并存，内存中的新输入优先，已核对原文不会复现');
  }
  {
    const {local,session,scan}=fixture();
    session.set(tab('a'),copy('other','私密','bad'));
    session.set(message('b'),JSON.stringify(pending('other','私密')));
    session.set(message('c'),JSON.stringify(pending('c','私密','retry:0')));
    session.set(queue('d'),JSON.stringify({...edit('私密'),payload:{content:'坏副本'}}));
    local.set(shared('e'),'私密'+'超'.repeat(100000));
    local.set(shared('f'),version('保留',1e50));
    const {items,warnings}=scan();
    assert.deepEqual(items.map(r=>r.task),['d','f']);
    assert.equal(items[1].updated_at,null);
    assert.deepEqual(items[0].queue,{text:'',turn:null,label:'处理恢复副本'});
    assert.ok(warnings.length);
    assert.doesNotMatch(JSON.stringify({items,warnings}),/私密|坏副本/);
    pass('损坏和错位的副本不会泄露原文，仍可定位待处理的排队修改');
  }
  {
    const {local,session,scan,context}=fixture();
    session.set(tab('a'),copy('a','本页',null));
    context.localStorage=null;
    assert.equal(scan().items[0].text,'本页');
    context.localStorage=local;
    local.set(legacy('a'),'共享');
    context.sessionStorage=null;
    assert.equal(scan().items[0].text,'共享');
    context.localStorage=null;
    context.taskChatUI.drafts.set(scope('a'),'内存');
    const {items,warnings}=scan();
    assert.equal(items[0].text,'内存');
    assert.ok(warnings.length);
    pass('浏览器存储不可用时仍显示可读副本，返回可理解的提示');
  }
  console.log(JSON.stringify({checks:checks.length}));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
