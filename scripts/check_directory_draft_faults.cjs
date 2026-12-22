/* Disabled storage, stale editors and source changes on one disposable loopback origin. */
'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');
const {isDeepStrictEqual}=require('node:util');
const {chromium}=require('playwright');

const directories=[
 ['workspace','工作空间','/api/workspaces'],
 ['domain','处理领域','/api/agent-domains']
];
const prefix='directory-draft:v1:';

async function main(){
 const root=path.resolve(__dirname,'..'),python=process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python');
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'directory-draft-faults-'));
 const checks=[],errors=[],writes=[],lookups=[];
 const check=(label,ok)=>{assert.ok(ok,label);checks.push(label);console.log('PASS '+label);};
 let server,browser,page,url,port='0';
 async function start(directory,principal='owner'){
  let log='',failure;
  server=spawn(python,['-B','-m','agent_framework','--data-dir',path.join(output,directory),'--tenant','draft-faults',
   'serve','--host','127.0.0.1','--port',port,'--principal',principal],
   {cwd:root,env:{...process.env,HOME:output,TMPDIR:output},stdio:['ignore','pipe','pipe']});
  server.on('error',error=>{failure=error;});
  for(const pipe of [server.stderr,server.stdout])pipe.on('data',chunk=>{log+=chunk;});
  for(let i=0;i<180;i++){
   if(failure)throw failure;
   if(server.exitCode!==null||server.signalCode)throw Error('Service exited: '+log);
   const address=log.match(/Web UI: (http:\/\/127\.0\.0\.1:(\d+))\s/);
   if(address){
    if(url)assert.equal(address[1],url);
    url=address[1];port=address[2];
    const response=await fetch(url+'/api/session',{signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,200);
    const session=await response.json();
    assert.equal(session.principal,principal);
    return session.workspace;
   }
   await wait(80);
  }
  throw Error('Service did not start: '+log);
 }
 async function stop(){
  if(!server?.pid||server.exitCode!==null||server.signalCode)return;
  const stopped=once(server,'exit');
  server.kill('SIGINT');
  const timer=setTimeout(()=>server.kill('SIGKILL'),6000);
  try{await stopped;}finally{clearTimeout(timer);}
 }
 const ready=view=>page.waitForFunction(view=>typeof state!=='undefined'&&state.connected&&!state.busy&&
  state.view===view&&state.meta?.workspace?.id===state.workspaceId,view);
 function observe(tab){
  tab.setDefaultTimeout(10000);
  tab.on('pageerror',error=>errors.push(error.message));
  tab.on('request',request=>{
   const endpoint=new URL(request.url()).pathname;
   if(request.method()==='POST')writes.push(endpoint);
   if(endpoint.includes('/save-requests/'))lookups.push(endpoint);
  });
 }
 async function open(blocked){
  page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
  observe(page);
  if(blocked)await page.addInitScript(()=>{
   Object.defineProperty(window,'sessionStorage',{get(){throw new DOMException('标签页存储已禁用','SecurityError');}});
  });
  await page.goto(url);await ready('workbench');
 }
 async function directory(kind){
  await page.evaluate(view=>navigate(view),kind+'s');
  await ready(kind+'s');
  await page.locator('#'+kind+'-create').waitFor();
  return part=>page.locator('#'+kind+'-'+part);
 }
 const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
 const stored=()=>page.evaluate(prefix=>Object.fromEntries(Object.keys(sessionStorage)
  .filter(key=>key.startsWith(prefix)).map(key=>[key,sessionStorage.getItem(key)])),prefix);
 const rawAt=key=>page.evaluate(key=>sessionStorage.getItem(key),key);
 async function fill(at,kind,name){
  await at('create').click();await at('name').fill(name);
  if(kind==='workspace'){
   await at('business').fill('模拟业务');await at('scenario').fill('临时验证');
  }else await at('method').fill('核对说明。');
  await at('description').focus();
 }
 // Use an actual on-disk Chromium profile and a fresh process. Browser
 // storageState export/import would also copy entries the browser loses.
 async function browserMoves(){
  const profile=path.join(output,'profile'),heldPrefix='directory-held:v1:';
  const before=writes.length,reads=lookups.length;
  async function restart(){
   await browser.close();
   browser=await chromium.launchPersistentContext(profile,{headless:true,channel:process.env.AGENT_TEST_BROWSER||'chrome',
    viewport:{width:1280,height:800},reducedMotion:'reduce',args:['--disable-background-networking']});
   page=browser.pages()[0]||await browser.newPage();
   observe(page);await page.goto(url);await ready('workbench');
  }
  const held=()=>page.evaluate(prefix=>Object.fromEntries(Object.keys(localStorage)
   .filter(key=>key.startsWith(prefix)).map(key=>[key,localStorage.getItem(key)])),heldPrefix);
  async function accept(action){
   await page.locator('[data-directory-'+action+']').click();
   await page.locator('#confirm-submit').click();
   await page.locator('#confirm-dialog').waitFor({state:'hidden'});
  }
  await restart();
  const records=[];
  for(const [kind,label] of directories){
   const at=await directory(kind),name=label+' <b>需保留</b>',desc='第一行\n第二行，保留末尾空格  ';
   await fill(at,kind,name);await at('description').fill(desc);await at('keep-draft').click();
   const [[key,raw]]=Object.entries(await stored());
   const target=key.replace(prefix,heldPrefix);
   check(label+'没有自动移入浏览器存储',Object.keys(await held()).length===records.length&&
    JSON.parse(raw).record.values.description===desc);
   await page.evaluate(target=>{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
     if(key===target)throw new DOMException('模拟存储空间已满','QuotaExceededError');
     return set.call(this,key,value);
    };
   },target);
   await accept('hold');
   await page.locator('#toast').filter({hasText:'已满'}).waitFor();
   check(label+'浏览器容量不足时原始文字和本页入口仍在',await rawAt(key)===raw&&!(target in await held())&&
    await at('drafts').locator('[data-directory-resume]').isEnabled());
   await page.reload();await ready(kind+'s');
   await accept('hold');await at('held-drafts').waitFor();
   check(label+'转移成功后仅有一份，标识、时间和原文逐字节相同',await rawAt(key)===null&&
    (await held())[target]===raw&&!await at('held-drafts').locator('b').count());
   records.push({kind,label,name,desc,key,raw,target});
  }
  const snapshot=await held();
  await restart();
  check('彻底退出并重新启动浏览器，两份草稿都可读取且未进入新标签页存储',
   isDeepStrictEqual(snapshot,await held())&&!Object.keys(await stored()).length);
  for(const [data,account,reason] of [['original','visitor','其他账号'],['independent','owner','其他数据目录']]){
   await stop();await start(data,account);await page.goto(url);await ready('workbench');
   for(const {kind,label,name} of records){
    const at=await directory(kind);
    check(reason+'无法在'+label+'目录中查看或取回原浏览器草稿',!await at('held-drafts').count()&&
     !await page.locator('[data-directory-take],[data-directory-forget]').count()&&
     !(await page.locator('body').innerText()).includes(name)&&isDeepStrictEqual(snapshot,await held()));
   }
  }
  await stop();await start('original');await page.goto(url);await ready('workbench');
  for(const {kind,label,name,desc,target,key,raw} of records){
   const at=await directory(kind);
   const peer=await browser.newPage();observe(peer);
   await peer.goto(url+'/#/'+kind+'s');await peer.locator('[data-directory-take]').waitFor();
   // Hold the browser lock from a separate document until contention is visible.
   await peer.evaluate(key=>new Promise(resolve=>{
    navigator.locks.request(key,()=>new Promise(release=>{window.finishMove=release;resolve();}));
   }),target);
   await accept('take');
   await page.locator('#toast').filter({hasText:'其他标签页正在处理'}).waitFor();
   check(label+'被另一页占用时不抢写、不清除草稿',await rawAt(key)===null&&(await held())[target]===raw);
   await peer.evaluate(()=>window.finishMove());
   await peer.waitForFunction(async key=>!(await navigator.locks.query()).held.some(lock=>lock.name===key),target);
   // Both tabs have seen the same bytes. A late confirmation in the second
   // tab must never recreate the browser draft or make a second tab copy.
   const prompt=page.locator('#confirm-dialog');
   await page.locator('[data-directory-take]').click();
   await prompt.locator('summary').first().click();
   check(label+'取回前可核对未截断的原文，特殊字符按文字显示',
    !await prompt.locator('b').count()&&await prompt.getByText(name,{exact:true}).count()>=1&&
    (await prompt.locator('dd').allTextContents()).includes(desc));
   await capture(kind+'-take');
   await peer.locator('[data-directory-take]').click();await peer.locator('#confirm-submit').click();
   await peer.locator('[data-directory-resume]').waitFor();
   await page.locator('[data-directory-take]').waitFor({state:'detached'});
   await page.locator('#confirm-submit').click();
   await page.locator('#toast').filter({hasText:'草稿已变化'}).waitFor();
   check(label+'先确认的页面独占取回，迟到确认不复制已移走的内容',!(target in await held())&&
    await rawAt(key)===null&&await peer.evaluate(key=>sessionStorage.getItem(key),key)===raw);
   await peer.locator('[data-directory-resume]').click();
   check(label+'重启后可继续编辑最初的内容',await peer.locator('#'+kind+'-name').inputValue()===name&&
    await peer.locator('#'+kind+'-description').inputValue()===desc);
   await peer.close();
  }
  check('存放、重启、并发取回全程没有业务写入、自动核对或页面异常',
   !Object.keys(await held()).length&&!Object.keys(await stored()).length&&writes.length===before&&
   lookups.length===reads&&!errors.length);
 }
 try{
  const source=await start('original');
  browser=await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER||'chrome'});
  await open(true);
  check('读取 sessionStorage 即报错时仍能启动工作台',await page.evaluate(()=>{
   try{void window.sessionStorage;return false;}
   catch(error){return error.name==='SecurityError'&&state.workspaceId==='workspace-default'&&
    !state.pageReadIssue&&document.getElementById('content').innerText.includes('任务工作台');}
  })&&!errors.length);
  let createdSpace;
  for(const [kind,label,base] of directories){
   const at=await directory(kind),before=writes.length,name='显式保存'+label,desc='不能保留时\n仍可复制这份输入 📎';
   await fill(at,kind,name);await at('description').fill(desc);await at('keep-draft').click();
   const status=at('draft-status');
   check(label+'保留失败有提示，窗口和输入仍可用',await at('dialog').isVisible()&&
    await at('name').inputValue()===name&&await at('description').inputValue()===desc&&
    await at('description').isEditable()&&await status.isVisible()&&await status.getAttribute('role')==='alert'&&
    /无法|未能/.test(await status.innerText())&&await at('save').isEnabled()&&writes.length===before);
   await capture(kind+'-blocked');
   await at('save').click();await at('dialog').waitFor({state:'hidden'});
   const rows=await page.evaluate(async ([base,kind])=>(await api(base))[kind+'s'],[base,kind]);
   const matches=rows.filter(row=>row.name===name);
   check(label+'没有本地存储也可明确保存一次',writes.length===before+1&&writes[before]===base&&
    matches.length===1&&matches[0].revision===1&&matches[0].description===desc);
   if(kind==='workspace')createdSpace=matches[0];
  }
  // Workspace routing must also work if the browser cannot remember a choice.
  const spaces=await directory('workspace');
  await spaces('enter-'+createdSpace.id).click();
  await page.waitForURL(u=>u.searchParams.get('workspace_id')===createdSpace.id);await ready('workbench');
  await directory('workspace');
  await spaces('delete-'+createdSpace.id).click();await page.locator('#confirm-submit').click();
  await page.waitForURL(u=>u.searchParams.get('workspace_id')===source.id);
  await ready('workspaces');
  check('禁用存储时删除当前临时空间可正常返回默认空间',writes.length===3&&
   writes[2]==='/api/workspaces/'+createdSpace.id+'/delete'&&await page.evaluate(id=>
    state.workspaceId==='workspace-default'&&state.workspaces.some(w=>w.id===id&&w.deleted),createdSpace.id));
  await page.close();

  await open(false);
  const originals=[],savedWrites=writes.length;
  for(const [kind,label] of directories){
   const at=await directory(kind),name='原来源草稿'+label,desc='尚未提交的本页修改\n末行  ';
   const external='其他编辑'+label;
   await fill(at,kind,name);
   // A second editor changes the exact same key. For the valid replacement
   // preserve the old stamp: comparing just the stamp must not lose the edit.
   const [key,replacement]=await page.evaluate(([prefix,name,kind,external])=>{
    const key=Object.keys(sessionStorage).find(key=>key.startsWith(prefix)&&key.includes(':'+kind+':')&&
     JSON.parse(sessionStorage.getItem(key)).record.values.name===name);
    const saved=JSON.parse(sessionStorage.getItem(key));
    saved.record.values.name=external;saved.record.values.description='其他编辑保留的说明';
    const raw=kind==='workspace'?'{"broken":':JSON.stringify(saved);
    sessionStorage.setItem(key,raw);return [key,raw];
   },[prefix,name,kind,external]);
   await at('description').fill(desc);
   const status=at('draft-status'),copy=status.getByRole('button',{name:'另存为新草稿'});
   await copy.waitFor();
   check(label+'检测到外部替换，不覆盖原键或放弃当前输入',
    await rawAt(key)===replacement&&await at('description').inputValue()===desc&&await copy.isEnabled()&&
    await at('description').evaluate(el=>el===document.activeElement));
   await capture(kind+'-conflict');
   // A real pointer click blurs the edited field and fires change first.
   // Replacing the button on that event would silently swallow the click.
   await copy.click();
   check(label+'首次点击即可另存，本页输入与外部替换都保留',
    !await copy.count()&&await rawAt(key)===replacement&&await at('description').inputValue()===desc&&
    Object.keys(await stored()).length===originals.length*2+2&&writes.length===savedWrites);
   await at('keep-draft').click();await at('dialog').waitFor({state:'hidden'});
   const list=at('drafts');await list.waitFor();
   check(label+'目录区分本页副本和外部版本，损坏的内容只能移除',
    await list.locator('[data-directory-discard]').count()===2&&
    await list.locator('[data-directory-resume]').count()===(kind==='workspace'?1:2)&&
    (await list.innerText()).includes(name)&&(await list.innerText()).includes(kind==='workspace'?'无法读取':external)&&
    await rawAt(key)===replacement);
   originals.push({kind,label,name,desc,key,replacement,external});
  }
  const saved=await stored();
  const owner=await page.evaluate(()=>directorySaveOrigin());
  for(const [directoryName,principal,reason] of [['original','visitor','切换账号'],['independent','owner','同账号改用另一数据目录']]){
   await stop();const current=await start(directoryName,principal);
   assert.equal(current.id,source.id);assert.equal(current.project_id,source.project_id);
   assert.equal(current.created_at===source.created_at,directoryName==='original');
   await page.reload();await ready('domains');
   check(reason+'后同一标签页已连接新来源',await page.evaluate(([owner,principal])=>
    state.meta.principal===principal&&directorySaveOrigin()!==owner,[owner,principal]));
   for(const {kind,label} of originals){
    const at=await directory(kind);
    check(reason+'后'+label+'不显示先前草稿或恢复入口',!await at('drafts').count()&&
     !await page.locator('[data-directory-resume],[data-directory-discard]').count()&&
     !/原来源草稿|其他编辑|尚未提交的本页修改/.test(await page.locator('body').innerText()));
   }
   check(reason+'时不清理原始字节或发送任何草稿',isDeepStrictEqual(await stored(),saved)&&
    writes.length===savedWrites&&!lookups.length);
  }
  await stop();await start('original');await page.reload();await ready('domains');
  check('回到原账号和原数据目录后每份草稿仍原样保留',
   await page.evaluate(owner=>directorySaveOrigin()===owner,owner)&&isDeepStrictEqual(await stored(),saved));
  for(const {kind,label,name,desc,key,replacement,external} of originals){
   const at=await directory(kind);
   await at('drafts').getByRole('button',{name:'继续编辑，'+name}).click();
   check(label+'可恢复原输入，外部版本仍未被覆盖',await at('name').inputValue()===name&&
    await at('description').inputValue()===desc&&await rawAt(key)===replacement);
   await at('keep-draft').click();await at('dialog').waitFor({state:'hidden'});
   if(kind==='domain'){
    await at('drafts').getByRole('button',{name:'继续编辑，'+external}).click();
    check('另一份有效领域草稿可真正打开并读取原文',await at('name').inputValue()===external&&
     await at('description').inputValue()==='其他编辑保留的说明'&&await rawAt(key)===replacement);
   }
  }
  check('草稿隔离与恢复全程没有提交、自动核对或未捕获异常',
   writes.length===savedWrites&&!lookups.length&&!errors.length);
  // A missing lookup only describes that instant. Deliver the original
  // POST after the user leaves, before the restored editor can retry it.
  await page.close();await open(false);
  for(const [kind,label,base] of directories){
   const at=await directory(kind),name='延迟受理'+label,before=writes.length,reads=lookups.length;
   const save=at('save'),submit=async()=>{
    await save.click();
    await page.waitForFunction(kind=>document.getElementById(kind+'-form').getAttribute('aria-busy')!=='true',kind);
   };
   let delayed;
   const hold=async route=>{
    const request=route.request();if(request.method()!=='POST')return route.continue();
    const headers=request.headers();
    delayed={headers:{'X-Agent-Token':headers['x-agent-token'],'X-Agent-Workspace':headers['x-agent-workspace'],
     'Content-Type':'application/json'},data:request.postData()};
    await route.abort();
   };
   await fill(at,kind,name);await page.route(url+base,hold);
   try{await submit();}finally{await page.unroute(url+base,hold);}
   await submit();
   const receipt=base+'/save-requests/'+JSON.parse(delayed.data).request_id;
   check(label+'原请求暂未送达，首次核对只查原编号',await save.innerText()==='重试原保存'&&
    writes.length===before+1&&isDeepStrictEqual(lookups.slice(reads),[receipt]));
   await at('keep-draft').click();await at('dialog').waitFor({state:'hidden'});
   const response=await page.request.post(url+base,delayed);
   assert.equal(response.status(),201);const saved=await response.json();
   await page.reload();await ready(kind+'s');
   await at('drafts').getByRole('button',{name:'继续核对，'+name}).click();
   check(label+'重开草稿重新核对，未继承上一次重试状态',await save.innerText()==='核对保存结果'&&
    writes.length===before+1&&lookups.length===reads+1);
   await submit();await at('dialog').waitFor({state:'hidden'});
   const records=await page.evaluate(async ([base,kind,name])=>
    (await api(base))[kind+'s'].filter(item=>item.name===name),[base,kind,name]);
   check(label+'仅查询回执即可确认迟到的创建，没有二次提交',records.length===1&&
    records[0].id===saved.id&&records[0].revision===1&&writes.length===before+1&&
    isDeepStrictEqual(lookups.slice(reads),[receipt,receipt])&&!Object.keys(await stored()).length&&!errors.length);
  }
  await browserMoves();
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,writes,lookups,errors},null,2));
  console.log(JSON.stringify({output,checks:checks.length,errors}));
 }catch(error){
  console.error('Evidence: '+output,errors);
  if(page&&!page.isClosed())await capture('failure').catch(()=>{});
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,writes,lookups,errors,failure:error.message},null,2));
  throw error;
 }finally{await browser?.close();await stop();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
