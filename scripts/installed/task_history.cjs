'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const H=require('./navigation.cjs');
const {waitFor}=require('./browser_poll.cjs');

// Exercise the visible disclosure and the enhanced filter, including their focus behavior.
async function action(page,selector,keyboard=false){
 if(!await page.locator('.task-actions-menu').evaluate(menu=>menu.open))
  await page.locator('#task-actions-toggle').click();
 const button=page.locator(selector);
 await button.waitFor();
 if(keyboard)await button.press('Enter');
 else await button.click();
}
async function assertActionFocus(page,actionId){
 const focus=await page.evaluate(()=>({
  id:document.activeElement.id,open:document.querySelector('.task-actions-menu').open,
  visible:document.activeElement.checkVisibility()
 }));
 assert(focus.visible);
 assert.equal(focus.id,focus.open?actionId:'task-actions-toggle');
}
async function visibility(page,value){
 const toggle=page.locator('#run-filters-toggle');
 if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
 await page.locator('#run-visibility-filter-picker').click();
 const name=value==='all'?'全部任务（含归档）':'已归档任务';
 await page.locator('#run-visibility-filter-options').getByRole('option',{name,exact:true}).click();
 assert.equal(await page.locator('#run-visibility-filter').inputValue(),value);
}
async function ready(page,id){
 await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&
  !!state.detail.archive&&!!state.detail.favorite&&!!state.detail.task_name,id);
 await H.settled(page);
}
async function nav(page,id){
 await H.nav(page,'runs',id);
 await ready(page,id);
}
async function listReady(page){
 await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&
  state.runHistory?.dataPath===runsRequest()&&!state.runHistory.pending&&!state.runHistory.error);
 await H.settled(page);
}
const call=(page,url,data)=>page.evaluate(({url,data})=>api(url,data),{url,data});

// Keep the server's real write. A rejected mutation cannot stand in for a lost receipt.
async function intercept(page,url,mode,gates){
 const gate=Promise.withResolvers();
 gates.push(gate);
 let count=0,arrived=false,failure;
 const handler=async route=>{
  if(route.request().method()!=='POST')return route.continue();
  count++;
  try{
   if(mode==='delay-request'){
    arrived=true;
    await gate.promise;
    return route.continue();
   }
   const response=await route.fetch({timeout:10000});
   assert(response.ok(),'Fixture write failed: '+response.status());
   arrived=true;
   if(mode==='lose-response')return route.abort('failed');
   await gate.promise;
   return route.fulfill({response});
  }catch(error){
   failure=error;
   await route.abort('failed');
  }
 };
 await page.route(url,handler);
 return {
  wait:()=>waitFor(()=>{
   if(failure)throw failure;
   return arrived;
  },'Expected a task mutation at '+url,{timeoutMs:12000,intervalMs:25}),
  release:gate.resolve,
  async done(){
   await page.unroute(url,handler);
   if(failure)throw failure;
   assert.equal(count,1,'Expected exactly one mutation at '+url);
  }
 };
}

async function runHistory(test){
 const base=process.env.RUN_HISTORY_URL,out=process.env.RUN_HISTORY_OUTPUT;
 if(!out||!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw Error('Use the isolated installed history fixture');
 const config=JSON.parse(fs.readFileSync(path.join(out,'fixture.json'),'utf8'));
 const checks=[],errors=[],posts=[],reads=[],layouts=[],cleanupLayouts=[],gates=[];
 const pass=text=>{checks.push(text);console.log('PASS '+text);};
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:1100},reducedMotion:'reduce'});
  const page=await context.newPage(),other=await context.newPage();
  for(const p of [page,other]){
   p.setDefaultTimeout(15000);
   p.on('pageerror',e=>errors.push(e.message));
   p.on('request',r=>{
    const pathname=new URL(r.url()).pathname;
    if(r.method()==='POST')posts.push({path:pathname,body:r.postDataJSON()});
    else if(r.method()==='GET'&&pathname.endsWith('/favorite'))reads.push(pathname);
   });
  }
  try{
   await test({page,other,base,out,config,pass,posts,reads,layouts,cleanupLayouts,
    fault:(url,mode='delay-response')=>intercept(page,url,mode,gates),
    listReady:()=>listReady(page)});
   assert.deepEqual(errors,[]);
   fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({
    checks,errors,posts,reads,layouts,cleanupLayouts,roots:config.roots
   },null,2));
  }catch(error){
   await page.screenshot({path:path.join(out,'failure.png'),animations:'disabled'}).catch(()=>{});
   fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({checks,errors,error:error.stack},null,2));
   throw error;
  }
 }finally{
  for(const gate of gates)gate.resolve();
  await browser.close();
 }
}
module.exports={runHistory,action,assertActionFocus,visibility,ready,nav,call};
