/* Keep a real page open across a lost save, a service change and a restored database.
 * AGENT_DIRECTORY_PREVIOUS_PYTHON optionally points to an earlier installation
 * that supports tab drafts but predates the opt-in browser list.
 */
'use strict';
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {spawn,execFileSync}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');
const {chromium}=require('playwright');

async function checkRecovery(){
 const root=path.resolve(__dirname,'..');
 const python=process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python');
 const previous=process.env.AGENT_DIRECTORY_PREVIOUS_PYTHON;
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'directory-restart-'));
 const checks=[],writes=[],reads=[],errors=[];
 const check=(label,ok)=>{assert.ok(ok,label);checks.push(label);console.log('PASS '+label);};
 let port='0',server,browser,url;
 const cli=(...args)=>JSON.parse(execFileSync(python,['-m','agent_framework',...args],{cwd:root,encoding:'utf8'}));
 async function start(directory,principal='owner',runtime=python){
  let log='',failure;
  server=spawn(runtime,[...(runtime===previous?['-I']:[]),'-m','agent_framework','--data-dir',path.join(output,directory),'--tenant','recovery',
   'serve','--host','127.0.0.1','--port',port,'--principal',principal],{cwd:root,stdio:['ignore','pipe','pipe']});
  server.on('error',err=>{failure=err;});
  for(const pipe of [server.stdout,server.stderr])pipe.on('data',chunk=>{log+=chunk;});
  for(let i=0;i<180;i++){
   if(failure)throw failure;
   if(server.exitCode!==null)throw Error(log);
   const address=log.match(/Web UI: http:\/\/127\.0\.0\.1:(\d+)/);
   if(address){
    port=address[1];url='http://127.0.0.1:'+port;
    const session=await (await fetch(url+'/api/session')).json();
    assert.equal(session.principal,principal);return;
   }
   await wait(80);
  }
  throw Error('Service did not start');
 }
 async function stop(){
  if(server&&server.exitCode===null&&!server.signalCode&&server.pid){
   const done=once(server,'exit');server.kill('SIGTERM');await done;
  }
 }
 async function migrate(pages){
  const stored=(page,shared)=>page.evaluate(shared=>{
   const storage=shared?localStorage:sessionStorage;
   const prefix=shared?'directory-held:v1:':'directory-draft:v1:';
   return Object.keys(storage).filter(key=>key.startsWith(prefix)).map(key=>storage.getItem(key));
  },shared);
  const before=reads.length;
  const move=async(page,action)=>{
   await page.locator('[data-directory-'+action+']').click();
   await page.locator('#confirm-submit').click();
  };
  // Switch the live browser between installations without clearing, editing
  // or injecting storage. Both releases use the same verified restored copy.
  await start('restored');
  for(const item of pages){
   const {page,kind,accepted}=item;
   await page.reload();await page.locator('[data-directory-hold]').waitFor();
   const values=await stored(page,false);item.draft=values[0];
   const original=JSON.parse(item.draft).record.attempt;
   check(kind+' 新版识别旧页未核对的创建请求',values.length===1&&original.requestId===accepted.request_id&&
    original.data.name===accepted.name&&original.id===''&&original.kind===kind&&!(await stored(page,true)).length);
   await move(page,'hold');await page.locator('[data-directory-take]').waitFor();
   check(kind+' 升级后移动未改写旧版草稿',!(await stored(page,false)).length&&(await stored(page,true))[0]===item.draft);
  }
  await stop();await start('restored','owner',previous);
  for(const {page,kind,at,draft} of pages){
   await page.reload();await at('create').waitFor();
   check(kind+' 旧版暂时看不到浏览器草稿，但保留原文',!(await stored(page,false)).length&&
    !await page.locator('[data-directory-resume],[data-directory-take]').count()&&
    await page.evaluate(()=>typeof directoryDraftStore.held==='undefined')&&(await stored(page,true))[0]===draft);
  }
  await stop();await start('restored');
  for(const {page,kind,draft} of pages){
   await page.reload();await move(page,'take');await page.locator('[data-directory-resume]').waitFor();
   check(kind+' 再次升级后完整取回原标签页格式',!(await stored(page,true)).length&&(await stored(page,false))[0]===draft);
  }
  await stop();await start('restored','owner',previous);
  for(const {page,kind,at,draft} of pages){
   await page.reload();await page.locator('[data-directory-resume]').click();await at('recovery').waitFor();
   check(kind+' 取回后旧版也可继续核对原提交',(await stored(page,false))[0]===draft&&
    await at('save').innerText()==='核对保存结果'&&await page.evaluate(()=>typeof directoryDraftStore.held==='undefined'));
  }
  check('切换版本和移动草稿均未自动核对或写入',writes.length===2&&reads.length===before);
  await stop();
 }
 try{
  const archive=path.join(output,'backup.zip'),restored=path.join(output,'restored');
  await start('first','owner',previous||python);
  browser=await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER||'chrome'});
  const pages=[];
  for(const [kind,base] of [['workspace','/api/workspaces'],['domain','/api/agent-domains']]){
   const page=await browser.newPage({viewport:{width:1024,height:700},reducedMotion:'reduce'});
   page.setDefaultTimeout(10000);page.on('pageerror',err=>errors.push(err.message));
   await page.goto(url+'/#/'+kind+'s');
   await page.waitForFunction(()=>state.connected&&!state.busy);
   const name='保存恢复演练 '+kind,at=id=>page.locator('#'+kind+'-'+id);
   page.on('request',r=>{if(r.method()==='POST')writes.push(r.url());});
   page.on('response',r=>{if(r.url().includes('/save-requests/'))reads.push([kind,r.status()]);});
   await at('create').click();await at('name').fill(name);
   if(kind==='workspace'){
    await at('business').fill('模拟资料');await at('scenario').fill('恢复验证');
   }
   let accepted;
   const lose=async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const result=await route.fetch();assert.equal(result.status(),201);accepted=await result.json();await route.abort();
   };
   await page.route(url+base,lose);
   await at('save').click();await at('recovery').waitFor();await page.unroute(url+base,lose);
   check(kind+' 已写入，浏览器未收到回执',accepted?.name===name&&await at('save').innerText()==='核对保存结果');
   pages.push({page,kind,at,accepted,base});
  }
  await stop();
  check('备份两个已提交的原请求',cli('--data-dir',path.join(output,'first'),'backup',archive).valid);
  check('恢复到独立目录并核验',cli('restore-backup',archive,restored).valid&&cli('verify-restore',archive,restored).valid);
  for(const [directory,account,reason] of [['first','visitor','服务身份'],['second','owner','工作空间来源']]){
   await start(directory,account);
   for(const {page,kind,at,accepted} of pages){
    const before=reads.length;
    await at('save').click();
    await page.waitForFunction(([kind,reason])=>document.getElementById(kind+'-recovery').innerText.includes(reason),[kind,reason]);
    check(kind+' '+reason+'变化后保留原输入且拒绝重发',await at('name').inputValue()===accepted.name&&
     await at('save').innerText()==='核对保存结果'&&reads.length>before&&reads.slice(before).every(([,status])=>status===403)&&writes.length===2);
   }
   await stop();
  }
  if(previous)await migrate(pages);
  await start('restored');
  for(const {page,kind,at,accepted,base} of pages){
   await at('save').click();await at('dialog').waitFor({state:'hidden'});
   const rows=await page.evaluate(async ([base,kind])=>(await api(base))[kind+'s'],[base,kind]);
   const matches=rows.filter(row=>row.name===accepted.name);
   check(kind+' 原标签页可核对恢复库，仅有原版本',matches.length===1&&matches[0].id===accepted.id&&matches[0].revision===1&&
    reads.some(([type,status])=>type===kind&&status===200));
  }
  check('两个标签合计仅最初两次提交，无未捕获错误',writes.length===2&&errors.length===0);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,writes,reads,errors},null,2));
  console.log(JSON.stringify({output,checks:checks.length,errors}));
 }finally{await browser?.close();await stop();}
}
checkRecovery().catch(e=>{console.error(e);process.exitCode=1;});
