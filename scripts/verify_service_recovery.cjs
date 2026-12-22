/* Exercise a real stopped and restarted loopback service. Two independent
 * temporary data directories make accidentally accepted directory rows visible. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {once}=require('node:events');
const {spawn}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');

async function main(){
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'agent-service-recovery-'));
 const checks=[],errors=[],geometry=[],writes=[],responses=[];
 const check=(label,condition)=>{assert.ok(condition,label);checks.push(label);console.log('PASS '+label);};
 let server,browser,page,url,port='0';
 async function stop(){
  if(server&&server.exitCode===null&&!server.signalCode){
   const done=once(server,'exit');
   server.kill('SIGTERM');await done;
  }
 }
 async function start(directory,principal='reviewer',tenant='recovery'){
  let log='',failure;
  server=spawn(process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python'),[
   '-m','agent_framework','--data-dir',path.join(output,directory),'--tenant',tenant,
   'serve','--host','127.0.0.1','--port',port,'--principal',principal
  ],{cwd:root,stdio:['ignore','pipe','pipe']});
  server.on('error',e=>{failure=e;});
  for(const stream of [server.stdout,server.stderr])stream.on('data',data=>{log+=data;});
  for(let i=0;;i++){
   if(failure)throw failure;
   if(server.exitCode!==null||i>150)throw Error('Service unavailable '+log);
   const actual=log.match(/Web UI: http:\/\/127\.0\.0\.1:(\d+)/);
   if(actual){port=actual[1];url='http://127.0.0.1:'+port;break;}
   await wait(70);
  }
  const session=await (await fetch(url+'/api/session')).json();
  assert.equal(session.principal,principal);assert.equal(session.tenant,tenant);
  return session;
 }
 async function createSpace(session,name){
  const reply=await fetch(url+'/api/workspaces',{method:'POST',
   headers:{'X-Agent-Token':session.csrf_token,'Content-Type':'application/json'},
   body:JSON.stringify({name,business:'本机验收',scenario:'服务重启',description:'',revision:0})});
  assert.equal(reply.status,201);
 }
 try{
  const foreign='另一服务专属空间',own='原服务专属空间';
  await createSpace(await start('second','visitor'),foreign);
  await stop();
  const original=await start('first');
  await createSpace(original,own);
  browser=await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER||'chrome'});
  page=await browser.newPage({viewport:{width:1024,height:720},colorScheme:'light',reducedMotion:'reduce'});
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()!=='GET')writes.push(r.method()+' '+new URL(r.url()).pathname);});
  page.on('response',r=>{
   const endpoint=new URL(r.url()).pathname;
   if(endpoint.startsWith('/api/'))responses.push([endpoint,r.status()]);
  });
  const at=selector=>page.locator(selector),banner=at('#error-banner'),retry=at('#page-error-retry');
  const active=()=>page.evaluate(()=>document.activeElement.id||document.activeElement.dataset.nav);
  const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
  const ready=view=>page.waitForFunction(view=>state.view===view&&!state.busy&&!state.pageReadIssue&&state.connected,view);
  const disconnected=()=>page.waitForFunction(()=>!state.busy&&!!state.pageReadIssue&&!state.connected);
  const reload=()=>page.evaluate(()=>requestPageRefresh());
  const directory=()=>page.evaluate(()=>state.workspaces.map(item=>item.name));
  await page.goto(url+'/#/workspaces');await ready('workspaces');
  check('打开原服务的工作空间列表',(await directory()).includes(own));
  await stop();await reload();await disconnected();
  check('服务停止保留原列表，中文说明自动重试并给出上次读取时间',await banner.isVisible()&&
   /无法连接本地服务/.test(await banner.innerText())&&/自动重试/.test(await banner.innerText())&&
   /\d\d:\d\d:\d\d/.test(await banner.innerText())&&(await at('main').innerText()).includes(own));
  const observe=await page.evaluate(()=>{
   window.recoveryButton=document.getElementById('page-error-retry');
   window.recoveryAnnouncements=0;
   new MutationObserver(()=>window.recoveryAnnouncements++).observe(document.querySelector('.page-error-copy'),
    {childList:true,subtree:true,characterData:true});
   return state.refreshCycle;
  });
  await retry.focus();await capture('stale');
  await wait(1850);
  check('连续失败会延后自动读取，正常轮询周期内不重复请求',observe===await page.evaluate(()=>state.refreshCycle));
  await page.waitForFunction(cycle=>state.refreshCycle>cycle&&!state.busy,observe);
  check('后台失败不替换按钮、不打断焦点、不重复播报相同内容',await page.evaluate(()=>
   window.recoveryButton===document.activeElement&&window.recoveryAnnouncements===0));
  const cycle=await page.evaluate(()=>state.refreshCycle);
  await wait(3350);
  check('第二次失败进一步延长间隔',cycle===await page.evaluate(()=>state.refreshCycle));
  const other=await start('second','visitor');
  const stream=await fetch(url+'/api/tasks/old-task/stream?generation='+original.stream_generation);
  check('流式读取拒绝上一次启动的连接标识，标识独立于会话凭据',stream.status===403&&
    other.stream_generation!==original.stream_generation&&original.stream_generation!==original.csrf_token&&
    (await stream.json()).error.includes('重启'));
  const links=['/api/tasks/old-task/export','/api/runs/old-run/download','/api/skills/old-skill/export',
   '/api/capability-methods/old-method/skill','/api/ontologies/old-ontology/export'];
  const files=await Promise.all(links.map(link=>fetch(url+link+'?workspace_id=workspace-default&generation='+original.stream_generation)));
  check('原生下载从上一次启动保留的旧地址取不到文件',files.every(response=>
    response.status===403&&!response.headers.has('content-disposition')));
  const endpoints=['/api/runs?limit=1','/api/agents?view=catalog','/api/workspaces','/api/workflows?view=definitions','/api/tasks/old-task/export?kind=json'];
  const refused=await Promise.all(endpoints.map(async endpoint=>
   (await fetch(url+endpoint,{headers:{'X-Agent-Token':original.csrf_token}})).status));
  check('任务、智能体、目录、工作流及文件下载均拒绝过期会话',refused.every(status=>status===403));
  const startIndex=responses.length;
  await retry.press('Enter');
  await page.waitForFunction(()=>!state.busy);
  const rows=await directory(),received=responses.slice(startIndex);
  console.log('After account change: '+JSON.stringify({rows,received}));
  check('同端口换账号后旧标签页没有接收新账号目录',rows.includes(own)&&!rows.includes(foreign)&&
   !(await at('main').innerText()).includes(foreign)&&received.some(([name,status])=>name==='/api/workspaces'&&status===403)&&
   received.every(([name,status])=>name!=='/api/workspaces'||status!==200));
  check('账号变化明确提示原服务，停止后台重试并保留键盘位置',await active()==='page-error-retry'&&
    /原服务/.test(await banner.innerText())&&await page.evaluate(()=>state.routeErrorStatus===403&&state.meta.principal==='reviewer'));
  await capture('account-changed');
  for(const [width,theme,scale] of [[1440,'light',100],[1024,'dark',200],[1024,'light',200]]){
   await page.setViewportSize({width,height:720});
   await at('#appearance-select').selectOption(theme,{force:true});
   await page.evaluate(scale=>{document.documentElement.style.fontSize=scale+'%';window.scrollTo(0,0);},scale);
   await retry.focus();
   const layout=await banner.evaluate(el=>{
    const button=el.querySelector('button'),rect=button.getBoundingClientRect();
    return {width:innerWidth,overflow:Math.max(document.documentElement.scrollWidth-innerWidth,
      ...[el,button,el.firstElementChild].map(node=>node.scrollWidth-node.clientWidth)),
      text:parseFloat(getComputedStyle(el.querySelector('span')).fontSize),height:rect.height,
      visible:rect.bottom<=innerHeight&&rect.top>document.querySelector('.topbar').getBoundingClientRect().bottom,
      theme:document.documentElement.dataset.theme};
   });
   geometry.push(layout);
   check('账号切换提示和重试入口可见，文字随字号放大 '+width+' '+theme+' '+scale+'%',
    layout.width===width&&layout.overflow<2&&layout.text>=scale*.14&&layout.theme===theme&&layout.visible&&layout.height>=44);
   await capture('account-'+width+'-'+theme+'-'+scale);
  }
  await page.evaluate(()=>document.documentElement.style.fontSize='100%');
  const count=responses.length;
  await page.evaluate(()=>{window.dispatchEvent(new Event('online'));document.dispatchEvent(new Event('visibilitychange'));});
  await wait(1800);
  check('切回标签页和网络恢复都不能绕过身份确认',responses.length===count);
  await stop();await start('third','reviewer','other-tenant');
  await retry.press('Enter');await page.waitForFunction(()=>!state.busy);
  check('同名账号切换环境也不更新目录或当前身份',(await directory()).includes(own)&&
   await page.evaluate(()=>state.meta.tenant==='recovery'&&state.routeErrorStatus===403));
  await stop();await start('second');
  await retry.press('Enter');await page.waitForFunction(()=>!state.busy);
  check('账号与租户相同但工作空间来源变化时也停止自动同步',(await directory()).includes(own)&&
   (await banner.innerText()).includes('工作空间来源')&&await page.evaluate(()=>state.routeErrorStatus===403));
  await stop();await start('first');
  const before=responses.length;
  await retry.press('Enter');await ready('workspaces');
  const resumed=responses.slice(before).filter(([name])=>name==='/api/workspaces'||name==='/api/session');
  check('恢复原服务后只更新一次会话并重新读取一次目录',JSON.stringify(resumed)===JSON.stringify([
   ['/api/workspaces',403],['/api/session',200],['/api/workspaces',200]])&&await banner.isHidden()&&await active()==='content'&&
    await page.evaluate(prior=>state.meta.stream_generation!==prior,original.stream_generation));
  const nav=at('[data-nav=registry]');
  await nav.click();await ready('registry');
  const search=at('#registry-search');
  await search.fill('report.draft');
  await search.evaluate(el=>el.setSelectionRange(1,7,'backward'));
  await stop();await reload();await disconnected();
  await start('first');
  await ready('registry');
  check('服务重启后自动恢复搜索词、键盘焦点与选区方向',await search.evaluate(el=>
   el.value==='report.draft'&&el===document.activeElement&&el.selectionStart===1&&el.selectionEnd===7&&el.selectionDirection==='backward')&&
   await banner.isHidden()&&(await at('#updated').innerText()).includes('已同步'));
  await stop();
  await at('[data-nav=skills]').click();await disconnected();
  await at('#route-error-retry').waitFor();
  check('断线期间切页只显示当前页面的重试入口',await banner.isHidden()&&await active()==='route-error-title'&&
   await page.getByRole('button',{name:'重新读取'}).count()===1&&!/Failed to fetch/.test(await at('main').innerText()));
  await capture('offline');
  await start('first');
  await nav.focus();
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await ready('skills');
  check('恢复连接信号触发读取时保留侧栏上的焦点',await active()==='registry'&&await at('#route-error-retry').count()===0);
  check('整个断线、重连与身份核对过程没有来自页面的写入',writes.length===0);
  check('浏览器无未捕获异常',errors.length===0);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,errors,responses,geometry,writes},null,2));
  console.log(JSON.stringify({output,checks:checks.length,errors}));
 }catch(e){
  console.error('Evidence: '+output);
  if(page)await page.screenshot({path:path.join(output,'failure.png')});
  throw e;
 }finally{if(browser)await browser.close();await stop();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
