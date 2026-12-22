/* Exercise both reply entry points on one real conversation across two trusted
 * installations. Only the initial mock setup may submit or mark anything.
 * Set AGENT_SEARCH_OLD_PYTHON and AGENT_TEST_PYTHON to the installed interpreters.
 */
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
 const old=process.env.AGENT_SEARCH_OLD_PYTHON,current=process.env.AGENT_TEST_PYTHON;
 assert(old&&current&&old!==current,'Set two different installation paths.');
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'conversation-search-upgrade-'));
 const checks=[],errors=[],writes=[],positions=[];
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
 const term='校样',many=527,draft='升级前写下但尚未发送的文字。';
 try{
  await start(old);
  browser=await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER||'chrome'});
  page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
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
  const text=Array.from({length:many},(_,i)=>'样本 '+(i+1)+' '+term+'。').join(' ');
  await editor.fill(text);await at('#task-chat-form button[type=submit]').click();await ready(2);
  const second=await page.evaluate(()=>state.detail.conversation.turns[1].run_id);
  const answer=await at('#task-reply-body-2').innerText();
  check('旧版真实模拟回复含 527 处匹配',answer.split(term).length-1===many);
  await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
  await home();
  async function openList(kind){
   const inbox=kind==='inbox';
   if(!inbox){
    await page.evaluate(()=>navigate('runs'));
    await page.waitForFunction(()=>state.view==='runs'&&!state.busy);
   }
   await at(inbox?'#workbench-reply-inbox':'#run-reply-library').click();
   const search=at('#reply-'+kind+'-search');
   const result=at('[data-'+(inbox?'inbox':'reply')+'-open="'+second+'"]');
   await result.waitFor();
   await search.fill(term);await search.press('Enter');
   await result.locator('mark').first().waitFor();
   return {result,search};
  }
  const initial=await openList('inbox');
  await at('[data-inbox-mark="'+second+'"]').click();
  await at('[data-inbox-mark="'+second+'"][aria-pressed="true"]').waitFor();
  await initial.result.locator('mark').first().waitFor();
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  await initial.result.press('Enter');await ready(2);
  const status=at('#task-search-status');
  await status.waitFor();
  const oldStatus=await status.innerText();
  check('旧界面只能定位前 500 处，无法在指定回复中高亮',oldStatus.includes('/ 500')&&
   await page.evaluate(()=>!document.querySelector('#task-reply-body-2.task-search-current-message')));
  await snapshot('before');
  await page.goto('about:blank');await stop();await start(current);
  for(const kind of ['inbox','library']){
   const name=kind==='inbox'?'回复收件箱':'已标记回复';
   await home();const {result,search}=await openList(kind);
   await result.press('Enter');await ready(2);
   await page.waitForFunction(()=>document.activeElement.id==='task-reply-body-2');
   const hit=await page.evaluate(()=>{
    const h=taskSearchState(),m=h.matches[h.index],r=m.range.getClientRects()[0];
    return {role:m.role,turn:m.turn,ordinal:h.position+1,total:h.total,text:m.range.toString(),
     current:CSS.highlights.get('task-search-current').has(m.range),inReply:m.body.id==='task-reply-body-2',
     visible:m.body.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))};
   });
   positions.push({kind,...hit});
   check(name+'定位第 528 处，确实高亮第二轮回复开头的原词',hit.role==='assistant'&&hit.turn==='2'&&
    hit.ordinal===many+1&&hit.total===many*2&&hit.text===term&&hit.current&&hit.inReply&&hit.visible);
   check(name+'保留任务编号、原回复、待阅状态和输入区草稿',new URL(page.url()).hash==='#/runs/'+task+'/turn/2/assistant'&&
    await at('#task-reply-body-2').innerText()===answer&&await editor.inputValue()===draft&&
    await at('[data-chat-read="'+second+'"]').getAttribute('aria-pressed')==='false');
   await snapshot(kind);
   await page.goBack();await result.waitFor();
   await page.waitForFunction(id=>document.activeElement?.dataset.inboxOpen===id||document.activeElement?.dataset.replyOpen===id,second);
   check(name+'返回后保留关键词和原结果焦点',await search.inputValue()===term&&await result.evaluate(el=>el===document.activeElement));
  }
  // Simulate an engine without the CSS Custom Highlight API while keeping
  // the installed application and all of its event handlers unchanged.
  await home();
  await page.evaluate(()=>Object.defineProperty(window,'Highlight',{value:undefined,configurable:true}));
  const plain=await openList('inbox');
  await plain.result.press('Enter');await ready(2);
  const position=at('#task-search-position');
  await position.fill(String(2*many));await position.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#task-reply-body-2.task-search-current-message'));
  const fallback=await page.evaluate(()=>{
   const h=taskSearchState(),m=h.matches[h.index],bounds=m.range.getClientRects()[0];
   return {total:h.total,ordinal:h.position+1,role:m.role,turn:m.turn,text:m.range.toString(),
    visible:m.body.contains(document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2)),
    explanation:document.getElementById('task-search-status').textContent};
  });
  check('模拟无文字高亮能力的浏览器，末处仍可见且所在回复有标识',
   fallback.ordinal===2*many&&fallback.total===2*many&&fallback.visible&&fallback.role==='assistant'&&
   fallback.turn==='2'&&fallback.text===term&&fallback.explanation.includes('已标出所在消息'));
  await snapshot('fallback');
  await at('#task-search-next').click();
  check('无文字高亮时也可从末处回到首处，消息标识唯一且位置正确',
   await page.evaluate(()=>taskSearchState().position===0&&
    document.querySelectorAll('.task-search-current-message').length===1&&
    !!document.querySelector('#chat-turn-2 .task-user-content.task-search-current-message')));
  await at('#task-search-close').click();
  check('退出后清理消息标识并保留原草稿',!await at('.task-search-current-message').count()&&await editor.inputValue()===draft);
  check('定位和返回全程没有提交、修改标记或未捕获异常',!writes.length&&!errors.length);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,errors,writes,oldStatus,positions,fallback},null,2));
  console.log(JSON.stringify({output,checks:checks.length,errors}));
 }catch(error){
  if(page)await snapshot('failure').catch(()=>{});
  console.error(output,errors);throw error;
 }finally{await browser?.close();await stop();}
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
