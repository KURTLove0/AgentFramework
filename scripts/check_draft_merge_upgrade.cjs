/* Against two local installations with the same isolated browser origin.
 * AGENT_DRAFT_OLD_PYTHON and AGENT_TEST_PYTHON are trusted Python paths. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const {chromium}=require('playwright');

async function verify(){
 const old=process.env.AGENT_DRAFT_OLD_PYTHON,current=process.env.AGENT_TEST_PYTHON;
 assert(old&&current&&old!==current,'Set two different installation paths.');
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'draft-merge-upgrade-'));
 const checks=[],errors=[],writes=[],states=[];
 const check=(message,ok)=>{assert.ok(ok,message);checks.push(message);console.log('PASS '+message);};
 let server,url,browser,page,port='0';
 const at=id=>page.locator(id);
 const snapshot=name=>page.screenshot({path:path.join(output,name+'.png')});
 async function stop(){
  if(server?.pid&&server.exitCode===null&&!server.signalCode){
   const stopped=once(server,'exit');server.kill('SIGTERM');await stopped;
  }
 }
 async function start(python){
  let log='',failure;
  server=spawn(python,['-I','-B','-m','agent_framework','--data-dir',path.join(output,'mock'),'--tenant','find',
   'serve','--host','127.0.0.1','--port',port,'--principal','reader'],
   {cwd:output,env:{...process.env,HOME:output,TMPDIR:output},stdio:['ignore','pipe','pipe']});
  server.on('error',error=>{failure=error;});
  for(const pipe of [server.stdout,server.stderr])pipe.on('data',chunk=>{log+=chunk;});
  for(let attempt=0;attempt<200;attempt++){
   if(failure)throw failure;
   if(server.exitCode!==null)throw Error(log);
   const match=log.match(/Web UI: (http:\/\/127\.0\.0\.1:(\d+))\s/);
   if(match){
    if(url)assert.equal(url,match[1]);
    url=match[1];port=match[2];return;
   }
   await wait(75);
  }
  throw Error('Service failed to start: '+log);
 }
 const ready=n=>page.waitForFunction(n=>state.connected&&!state.busy&&
  state.detail?.conversation?.turns.length===n&&state.detail.conversation.turns[n-1].reply&&
  !state.detail.conversation.active&&!taskMessagePending(),n,{timeout:30000});
 const home=async()=>{
  await page.goto(url);
  await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench');
 };
 try{
  await start(old);
  browser=await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER||'chrome'});
  const context=await browser.newContext({viewport:{width:1280,height:800},reducedMotion:'reduce'});
  context.on('dialog',async dialog=>{
   if(dialog.type()==='beforeunload')await dialog.accept();
   else{errors.push(dialog.type());await dialog.dismiss();}
  });
  page=await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  await home();
  const task=await page.evaluate(async()=>{
   const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
   const agent=await api('/api/agents',{name:'交付核对',description:'核对交付说明',runtime:'mock',model:'',
    options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
   const item=await api('/api/tasks',{goal:'准备交付文件。',agent_id:agent.id,agent_revision:agent.revision,
    request_id:crypto.randomUUID(),clear_draft:false});
   navigate('runs',item.run.run_id);return item.run.run_id;
  });
  await ready(1);
  const editor=at('#task-chat-input');
  const first='检查本周交付计划。\n保留  两个空格。',second='周三与客户核对。📦',continued=first+'\n本页补充复核仓库。';
  const saved=async (p,text)=>p.waitForFunction(v=>{
   const r=readChatDraft();return r.sharedSaved&&!r.saving&&r.text===v;
  },text);
  const versions=async (p,label)=>{
   const snapshot=await p.evaluate(()=>{
    const r=readChatDraft(),s=readSharedChatDraft(r.scope),t=readChatDraftTab(r.scope);
    return {local:r.text,shared:s.text,tab:t?.text,baseMatches:r.base===s.token,
     conflict:r.conflict,turns:state.detail.conversation.turns.length,
     task:state.detail.conversation.id};
   });
   states.push({label,...snapshot});return snapshot;
  };
  page.context().on('request',req=>{
   if(new URL(req.url()).pathname.startsWith('/api/')&&req.method()!=='GET')writes.push(req.url());
  });
  await editor.fill(first);await saved(page,first);
  const other=await page.context().newPage();
  other.on('pageerror',error=>errors.push(error.message));
  await other.goto(page.url());await other.locator('#task-chat-input').fill(second);await saved(other,second);
  const review=at('#chat-draft-status [data-chat-draft-review]');
  await page.bringToFront();await review.click();await at('#chat-draft-dialog').waitFor();
  const before=await versions(page,'before');
  check('旧包中两页各自写入不同的真实追问，未发送',before.local===first&&before.tab===first&&before.shared===second&&before.conflict&&!await at('#chat-draft-merge').count());
  await snapshot('original');
  await page.keyboard.press('Escape');
  const failOnce=async()=>{
   await page.evaluate(()=>{
    const write=Storage.prototype.setItem,key=chatDraftSharedKey(taskChatScope());
    Storage.prototype.setItem=function(k,v){
     if(k===key&&this===localStorage){
      Storage.prototype.setItem=write;throw new DOMException('模拟配额不足','QuotaExceededError');
     }
     return write.call(this,k,v);
    };
   });
   await review.click();await at('#chat-draft-save').click();await at('#chat-draft-review-error').waitFor();
   await page.keyboard.press('Escape');
   await at('#chat-draft-dialog').waitFor({state:'hidden'});
   await editor.fill(continued);
   await page.waitForFunction(v=>readChatDraft().text===v&&!readChatDraft().saving,continued);
  };
  await failOnce();
  const oldFailed=await versions(page,'oldFailed');
  check('旧包在一次保存失败后，普通编辑意外覆盖了另一页的共享草稿',oldFailed.local===continued&&oldFailed.shared===continued&&oldFailed.baseMatches&&!oldFailed.conflict);
  await snapshot('old-failed');
  await other.locator('#chat-draft-status [data-chat-draft-review]').click();
  await other.locator('#chat-draft-save').click();await saved(other,second);
  await page.waitForFunction(()=>readChatDraft().conflict);
  await editor.fill(first);await page.waitForFunction(()=>!readChatDraft().saving);
  const original=await versions(page,'priorToUpgrade');
  check('用旧包的核对窗口显式找回第二页内容，重建原始冲突',JSON.stringify(original)===JSON.stringify(before));
  const restart=async python=>{
   await stop();await start(python);
   await page.reload();await ready(1);
   await other.reload();await other.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,task);
   await page.bringToFront();
  };
  await restart(current);
  check('同地址升级后保留两页输入、共享版本及原任务',JSON.stringify(await versions(page,'upgraded'))===JSON.stringify(before)&&
   (await versions(other,'peer')).local===second&&await at('#chat-draft-merge').count()===1);
  await failOnce();
  const newFailed=await versions(page,'newFailed');
  check('新包在同样写入失败后继续编辑，共享内容仍完整且提示冲突',newFailed.shared===second&&newFailed.local===continued&&
   newFailed.tab===continued&&newFailed.conflict&&!newFailed.baseMatches);
  await snapshot('new-failed');
  await review.click();await at('#chat-draft-merge').click();await at('#chat-draft-append').click();
  const joined=continued+'\n'+second;
  check('合并预览保持原文格式且未改动两份草稿',await at('#chat-draft-result').inputValue()===joined&&
   JSON.stringify(await versions(page,'preview'))===JSON.stringify(newFailed));
  await snapshot('combined');
  await at('#chat-draft-apply').click();await saved(page,joined);
  await other.waitForFunction(()=>readChatDraft().conflict);
  const accepted=await versions(page,'accepted'),peer=await versions(other,'otherTab');
  check('显式保存后本页与共享内容一致，第二页仍保留自己的原文',accepted.local===joined&&accepted.shared===joined&&accepted.tab===joined&&
    accepted.baseMatches&&!accepted.conflict&&peer.local===second&&peer.conflict);
  await restart(old);
  check('回退到旧包仍能读取合并稿及另一页原稿',!await at('#chat-draft-merge').count()&&
    JSON.stringify(await versions(page,'rollback'))===JSON.stringify(accepted)&&JSON.stringify(await versions(other,'rollbackPeer'))===JSON.stringify(peer));
  await restart(current);
  check('再次升级后可看见合并稿，未重复写入',JSON.stringify(await versions(page,'final'))===JSON.stringify(accepted)&&
    JSON.stringify(await versions(other,'finalPeer'))===JSON.stringify(peer));
  await snapshot('final');
  check('核对和版本切换没有发送请求或新增轮次，始终是原任务',!writes.length&&!errors.length&&states.every(s=>s.task===task&&s.turns===1));
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,errors,writes,states},null,2));
  console.log(JSON.stringify({output,checks:checks.length,errors}));
 }catch(error){
  if(page)await snapshot('failure').catch(()=>{});
  console.error(output,errors);throw error;
 }finally{await browser?.close();await stop();}
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
