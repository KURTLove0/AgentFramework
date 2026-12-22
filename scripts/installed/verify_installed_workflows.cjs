'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{chromium}=require('playwright');
const {waitFor}=require('./browser_poll.cjs');
const base=process.env.INSTALLED_FLOW_URL,out=process.env.INSTALLED_FLOW_OUTPUT,python=process.env.INSTALLED_FLOW_PYTHON;
if(!base||!out||!python)throw Error('Use verify_release.py --browser-check with an installed environment');
const fixture=JSON.parse(fs.readFileSync(path.join(out,'fixture.json'),'utf8')),[a,b]=fixture.roots;
const probe=spawnSync(python,['-I','-c','import json,sys\nfrom pathlib import Path\nimport agent_framework,agent_framework.workflows\nprefix=Path(sys.prefix).resolve()\nmodule=Path(agent_framework.workflows.__file__).resolve()\nassert module.is_relative_to(prefix)\nprint(json.dumps({"prefix":str(prefix),"module":str(module),"version":agent_framework.__version__}))'],{encoding:'utf8',timeout:15000});
assert.equal(probe.status,0,probe.error?.message||probe.stderr);const packageOrigin=JSON.parse(probe.stdout);
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:1440,height:1100},reducedMotion:'reduce'}),checks=[],errors=[],posts=[],layouts=[];let release;
 const pass=text=>{checks.push(text);console.log('PASS '+text);};page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST')posts.push({url:new URL(r.url()).pathname,body:r.postDataJSON()});});
 await page.addInitScript(()=>{const interval=setInterval;window.__installedFlowPolls=[];window.setInterval=(fn,delay,...args)=>{const id=interval(fn,delay,...args);if(delay===1500)window.__installedFlowPolls.push(id);return id;};});
 const call=(url,data)=>page.evaluate(({url,data})=>api(url,data),{url,data}),get=id=>call('/api/workflow-runs/'+id);
 const open=async id=>{await page.locator('[data-select-flow-run="'+id+'"]').click();await page.waitForFunction(id=>!state.busy&&state.flowDetail?.run.id===id,id);};
 const back=async()=>{await page.getByRole('link',{name:'返回工作流运行记录'}).click();await page.waitForFunction(()=>!state.busy&&!state.selected&&state.view==='workflows');};
 const historyFailure=route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'安装后历史读取暂不可用，请重试'})});
 const settled=async(id,status)=>waitFor(async()=>{const d=await get(id);return d.run.status===status&&!d.job?.active&&d.queue===null?d:false;},'Installed workflow did not settle at '+status);
 try{
  await page.goto(base+'?workspace_id='+fixture.workspace+'#/workflows');await page.waitForFunction(()=>state.connected&&!state.busy);await page.evaluate(()=>window.__installedFlowPolls.forEach(clearInterval));assert.equal(await page.evaluate(()=>state.workspaceId),fixture.workspace);
  const original=await Promise.all(fixture.roots.map(get));for(let i=0;i<2;i++){assert.equal(original[i].run.status,'WAITING_AUTH');assert.equal(original[i].run.nodes.review.run_id,fixture.children[i]);assert.equal(original[i].children.review.draft_count,0);}
  await page.getByRole('tab',{name:/运行记录/}).click();await page.locator('#flow-history-status').selectOption('WAITING_AUTH');await page.waitForFunction(()=>state.flowHistory?.data?.status==='WAITING_AUTH'&&!state.flowHistory.pending);assert.equal(await page.locator('[data-select-flow-run]').count(),2);
  pass('安装服务通过公开接口创建两条真实等待授权的运行，模块来自独立安装环境');

  await open(a);const gate=defer(),seen=defer();release=gate.resolve;
  await page.route('**/api/workflow-runs/'+a+'/resume',async route=>{seen.resolve();await gate.promise;const response=await route.fetch();assert.equal(response.status(),202);await route.abort('failed');});
  await page.locator('[data-resume-flow]').focus();await page.keyboard.press('Enter');await seen.promise;await page.evaluate(()=>{state.fingerprint='';render();});assert(await page.locator('[data-resume-flow]').isDisabled());assert(await page.locator('[data-cancel-flow]').isEnabled());await page.locator('[data-resume-flow]').evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));assert.equal(posts.length,1);
  gate.resolve();await page.locator('#flow-control-feedback').filter({hasText:'暂时无法确认恢复结果'}).waitFor();release=null;await page.unroute('**/api/workflow-runs/'+a+'/resume');await settled(a,'WAITING_AUTH');await page.locator('[data-review-flow-control]').focus();await page.keyboard.press('Enter');await page.locator('#flow-control-feedback').filter({hasText:'已核对当前运行状态'}).waitFor();assert.equal(posts.length,1);assert.equal(await page.evaluate(()=>state.flowDetail.run.nodes.review.run_id),fixture.children[0]);assert.equal((await get(a)).children.review.draft_count,0);
  pass('恢复请求跨重绘保持禁用，丢失已受理响应后只读核对原节点，不重复恢复或新增草稿');

  await page.route('**/api/workflow-runs/'+a+'/cancel',async route=>{const response=await route.fetch();assert.equal(response.status(),202);await route.abort('failed');});await page.locator('[data-cancel-flow]').click();await page.locator('#flow-control-feedback').filter({hasText:'暂时无法确认取消结果'}).waitFor();await page.unroute('**/api/workflow-runs/'+a+'/cancel');await settled(a,'CANCELLED');assert(await page.locator('[data-cancel-flow]').isDisabled());assert(await page.locator('[data-grant-flow]').isDisabled());await page.locator('[data-review-flow-control]').click();await page.locator('#flow-control-feedback').filter({hasText:'已核对当前运行状态'}).waitFor();assert.equal(await page.evaluate(()=>state.flowDetail.run.status),'CANCELLED');assert.equal(posts.length,2);
  await page.route('**/api/workflow-runs?*',historyFailure);await back();await page.locator('.flow-history-error').waitFor();assert.equal(await page.locator('[data-select-flow-run]').count(),0);assert(!/共 0 次运行|2 条匹配/.test(await page.locator('.flow-history-status').innerText()));assert.equal(await page.locator('#flow-history-status').inputValue(),'WAITING_AUTH');assert(await page.locator('#flow-history-retry').isEnabled());
  pass('取消响应丢失后核对真实终态，返回失败历史页不复现旧等待授权记录或错误数量');

  await page.route('**/hig.css*',async route=>{const response=await route.fetch();await route.fulfill({response,body:(await response.text())+'\nhtml[data-installed-flow-scale="2"] #content :is(p,button,label,input,select,.flow-history-status){font-size:28px!important}'});});await page.evaluate(()=>document.querySelector('link[href^="/hig.css"]').href='/hig.css?installed-flow=2');await page.waitForFunction(()=>[...document.styleSheets].some(sheet=>{try{return [...sheet.cssRules].some(rule=>rule.cssText.includes('data-installed-flow-scale'));}catch{return false;}}));
  for(const theme of ['light','dark'])for(const width of [1024,1440])for(const scale of [1,2]){
   await page.setViewportSize({width,height:1100});await page.evaluate(({theme,scale})=>{const select=document.querySelector('#appearance-select');select.value=theme;select.dispatchEvent(new Event('change',{bubbles:true}));document.documentElement.dataset.installedFlowScale=String(scale);},{theme,scale});await page.locator('#flow-history-retry').focus();await page.locator('#flow-history-retry').scrollIntoViewIfNeeded();const bounds=await page.locator('#flow-history-retry').evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,font:parseFloat(getComputedStyle(el).fontSize),focused:document.activeElement===el,root:document.documentElement.scrollWidth};});assert(bounds.focused&&bounds.left>=0&&bounds.right<=width+1&&bounds.top>=0&&bounds.bottom<=1101&&bounds.root<=width+1&&bounds.font>=14*scale);layouts.push({theme,width,scale,bounds});if(width===1024&&scale===2)await page.screenshot({path:path.join(out,'installed-workflow-history-'+theme+'.png'),animations:'disabled'});
  }
  await page.evaluate(()=>{delete document.documentElement.dataset.installedFlowScale;});await page.unroute('**/api/workflow-runs?*');await page.locator('#flow-history-retry').focus();await page.keyboard.press('Enter');await page.waitForFunction(()=>state.flowHistory?.data?.filtered_total===1&&!state.flowHistory.pending);assert.equal(await page.locator('[data-select-flow-run]').getAttribute('data-select-flow-run'),b);assert.equal(posts.length,2);
  pass('安装后的历史重试在八组桌面布局中可用，键盘读取恢复真实筛选结果，不重新提交操作');

  await open(b);const proposal={node_id:'review',proposal_token:await page.locator('[data-grant-flow]').getAttribute('data-proposal-token')};assert.match(proposal.proposal_token,/^[a-f0-9]{64}$/);
  await page.route('**/api/workflow-runs/'+b+'/grant',async route=>{const response=await route.fetch();assert.equal(response.status(),202);await route.abort('failed');});await page.locator('[data-grant-flow]').click();await page.locator('[data-review-flow-grant]').waitFor();await page.unroute('**/api/workflow-runs/'+b+'/grant');await settled(b,'SUCCEEDED');await page.locator('[data-review-flow-grant]').click();await page.waitForFunction(id=>flowGrantStates.get(flowGrantKey(id,'review'))?.status==='reviewed'&&state.flowDetail?.run.status==='SUCCEEDED',b);assert.equal(await page.locator('[data-grant-flow]').count(),0);assert.equal(posts.length,3);
  const authorized=await get(b),child=await call('/api/tasks/'+fixture.children[1]);assert.equal(authorized.children.review.draft_count,1);assert.equal(child.external.calls['report.draft.create@1.0.0'],1);assert(Object.values(child.run.checks).every(check=>check.passed));
  await page.route('**/api/workflow-runs?*',historyFailure);await back();await page.locator('.flow-history-error').waitFor();assert.equal(await page.locator('[data-select-flow-run]').count(),0);await page.unroute('**/api/workflow-runs?*');await page.locator('#flow-history-retry').click();await page.waitForFunction(()=>state.flowHistory?.data?.filtered_total===0&&!state.flowHistory.pending);assert(await page.getByText('没有匹配的运行',{exact:true}).count());assert.equal(posts.length,3);
  pass('具体提案授权响应丢失后核对已完成结果，创建一次模拟草稿；历史成功读取后才显示零匹配');

  const events=authorized.events;await call('/api/workflow-runs/'+b+'/grant',proposal);const replay=await get(b);assert.deepEqual(replay.events,events);assert.equal(replay.children.review.draft_count,1);assert.equal((await call('/api/tasks/'+fixture.children[1])).external.calls['report.draft.create@1.0.0'],1);assert.equal(posts.length,4);
  pass('安装后的服务重放已接受授权凭据不新增审计授权或第二次草稿写入');

  await page.locator('#flow-history-status').selectOption('all');await page.waitForFunction(()=>state.flowHistory?.data?.status==='all'&&!state.flowHistory.pending);assert.equal(await page.locator('[data-select-flow-run]').count(),2);await page.reload();await page.waitForFunction(()=>state.connected&&!state.busy);await page.evaluate(()=>window.__installedFlowPolls.forEach(clearInterval));
  const final=await Promise.all(fixture.roots.map(get));assert.deepEqual(final.map(d=>d.run.status),['CANCELLED','SUCCEEDED']);for(let i=0;i<2;i++){assert.equal(final[i].run.nodes.review.run_id,fixture.children[i]);assert.deepEqual(final[i].run.snapshot,original[i].run.snapshot);}assert.equal(final[0].children.review.draft_count,0);assert.equal(final[1].children.review.draft_count,1);assert.equal((await call('/api/runs')).counts.total,2);assert.equal((await call('/api/workflow-runs?limit=50')).total,2);assert.equal(posts.length,4);assert.deepEqual(errors,[]);
  // verify_release replays the first grant on the restarted and restored services.
  // Confirm this is the original proposal, not a new grant generated by the UI.
  assert.deepEqual(posts.map(item=>item.url),[
   '/api/workflow-runs/'+a+'/resume','/api/workflow-runs/'+a+'/cancel',
   '/api/workflow-runs/'+b+'/grant','/api/workflow-runs/'+b+'/grant'
  ]);
  assert.deepEqual(posts[2].body,proposal);
  assert.deepEqual(posts[3].body,proposal);
  pass('浏览器刷新后安装服务保留两条终态、原节点和冻结配置，恢复没有新增子任务或额外写入');
  fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({checks,errors,layouts,posts,packageOrigin,fixture,final:final.map(d=>({id:d.run.id,status:d.run.status,child:d.run.nodes.review.run_id,drafts:d.children.review.draft_count})),externalModelCalls:0},null,2));
 }catch(error){await page.screenshot({path:path.join(out,'failure.png'),fullPage:true}).catch(()=>{});fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({checks,errors,posts,error:error.stack,text:await page.locator('body').innerText()},null,2));throw error;}
 finally{release?.();await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
