'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright'),H=require('./navigation.cjs');
const base=process.env.TASK_OPENING_URL,out=process.env.TASK_OPENING_OUTPUT;if(!base||!out)throw Error('Use the isolated task opening fixture');fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),checks=[],errors=[],posts=[],layouts=[],cancellations=[];
 page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST')posts.push({path:new URL(r.url()).pathname,body:r.postDataJSON()});});
 const loading=page.locator('#task-opening-dialog'),editor=page.locator('#create-dialog'),pass=t=>{checks.push(t);console.log('PASS '+t);},taskWrites=()=>posts.filter(r=>r.path==='/api/tasks');
 const pattern='**/api/runtime-config',status=page.locator('#task-opening-status'),retry=page.locator('#task-opening-retry');
 // Escape exercises a real browser abort. Other cases deliberately deliver stale data
 // despite cancellation to verify the old attempt cannot overwrite the current screen.
 const hold=async(mode='late-success')=>{
  let blocked;
  if(mode==='abort')await page.route(pattern,route=>{blocked=route;},{times:1});
  await page.evaluate(mode=>{
   const original=window.fetch,probe=window.taskOpeningProbe={};
   window.fetch=async(input,options)=>{
    if(!taskJourney.opening||new URL(input,location.href).pathname!=='/api/runtime-config')return original(input,options);
    window.fetch=original;
    const gate=Promise.withResolvers();
    probe.signal=options.signal;probe.release=gate.resolve;
    try{
     const response=await original(input,mode==='abort'?options:{...options,signal:undefined});
     if(mode!=='abort')await gate.promise;
     const result=mode==='late-error'?new Response(JSON.stringify({error:'已经取消的旧读取失败'}),{status:503}):response;
     probe.status=result.status;
     return result;
    }catch(error){probe.error=error.name;throw error;}
    finally{probe.finished=true;}
   };
  },mode);
  return {
   async entered(){
    await page.waitForFunction(()=>!!taskOpeningProbe.release,null,{timeout:5000});
    assert(await page.evaluate(()=>taskOpeningProbe.signal instanceof AbortSignal&&!taskOpeningProbe.signal.aborted));
   },
   async release(){
    assert(await page.evaluate(()=>taskOpeningProbe.signal.aborted),'Task preparation did not abort its runtime request');
    await page.evaluate(()=>taskOpeningProbe.release());
    try{
     await page.waitForFunction(()=>taskOpeningProbe.finished,null,{timeout:5000});
     const outcome=await page.evaluate(()=>taskOpeningProbe.error||taskOpeningProbe.status);
     assert.equal(outcome,mode==='abort'?'AbortError':mode==='late-error'?503:200);
     cancellations.push({mode,aborted:true,outcome});
    }finally{
     if(mode==='abort'){assert(blocked);await blocked.abort();}
    }
    await H.settled(page);
   }
  };
 };
 const checkStatus=async(busy,title)=>{
  assert.equal(await page.getByRole('dialog',{name:title,exact:true}).count(),1);
  assert.equal(await loading.getAttribute('aria-describedby'),'task-opening-status task-opening-note');
  assert.equal(await status.getAttribute('role'),'status');
  assert.equal(await status.getAttribute('aria-live'),'polite');
  assert.equal(await status.getAttribute('aria-busy'),String(busy));
  assert.equal(await retry.isVisible(),!busy);
  assert(await status.evaluate(el=>el.tabIndex===0&&el===document.activeElement));
  assert(await loading.locator('[data-task-opening-cancel]').isEnabled());
 };
 const open=()=>page.locator('.onboarding-actions [data-action="new"]').click();
 try{
  await page.goto(base);await page.waitForFunction(()=>state.connected&&!state.busy);assert.equal(await page.locator('.onboarding-actions [data-action="new-agent"]').count(),1);
  const replaced=await hold();await page.locator('[data-action="help"]').click();await page.locator('[data-action="help-new-task"]:visible').click();await replaced.entered();
  await page.locator('.onboarding-actions [data-action="new-agent"]').click();await page.locator('#agent-dialog').waitFor();await page.waitForFunction(()=>!taskJourney.opening&&!state.agentOpening&&!state.agentModelLoading);
  await page.locator('#agent-dialog .dialog-head [data-close]').click();await page.locator('#agent-dialog').waitFor({state:'hidden'});await replaced.release();
  assert(await editor.isHidden());assert(await loading.isHidden());assert(!await page.evaluate(()=>taskJourney.opening));assert.equal(taskWrites().length,0);
  pass('准备任务期间转去创建智能体，原准备立即失效；关闭新编辑器后，迟到读取仍不会弹出任务表单');
  await page.locator('.onboarding-actions [data-action="new-agent"]').click();await page.locator('#agent-dialog').waitFor();await page.locator('#agent-name').fill('首次使用助手');await page.locator('[data-agent-config-tab="runtime"]').click();await page.locator('#agent-runtime').selectOption('mock');await page.waitForFunction(()=>!state.agentModelLoading);await page.locator('#agent-prompt').fill('整理目标，清楚列出行动与交付。');await page.locator('[data-agent-config-tab="advanced"]').click();
  const saved=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/agents'&&r.request().method()==='POST');await page.locator('#agent-save').click();const agent=await(await saved).json();await page.locator('#agent-dialog').waitFor({state:'hidden'});await H.nav(page,'workbench');await page.locator('.onboarding-actions [data-action="new"]').waitFor();
  const cancelled=await hold('abort');await open();await cancelled.entered();await loading.waitFor();
  await page.waitForFunction(()=>document.querySelector('#task-opening-status').textContent==='正在读取运行配置。');
  await checkStatus(true,'正在准备任务');
  assert(await editor.isHidden());assert.match(await loading.innerText(),/尚未开始执行/);
  await page.keyboard.press('Escape');await loading.waitFor({state:'hidden'});
  assert(!await page.evaluate(()=>taskJourney.opening));
  assert(await page.evaluate(()=>document.activeElement!==document.body&&(document.activeElement.id==='content'||document.activeElement.dataset.action==='new')));
  await cancelled.release();assert(await editor.isHidden());assert.equal(taskWrites().length,0);
  pass('创建首个智能体后，慢任务准备聚焦仍在读取的配置状态，Escape 中止实际请求并恢复焦点，未执行任务');

  const departed=await hold('late-error');await open();await departed.entered();await loading.waitFor();await page.evaluate(()=>location.hash='#/agents');await loading.waitFor({state:'hidden'});await departed.release();assert(await editor.isHidden());assert(await loading.isHidden());await H.nav(page,'workbench');await page.locator('.onboarding-actions [data-action="new"]').waitFor();
  let fail=true;const failing=route=>fail?route.fulfill({status:503,json:{error:'合成配置目录暂不可用 <请重试>'}}):route.continue();await page.route(pattern,failing);await open();await page.locator('#task-opening-retry').waitFor();assert.match(await page.locator('#task-opening-status').innerText(),/合成配置目录暂不可用 <请重试>/);assert.equal(await page.locator('#task-opening-status').getAttribute('aria-busy'),'false');assert(await editor.isHidden());assert.equal(taskWrites().length,0);
  await checkStatus(false,'暂时无法准备任务');
  assert.match(await status.innerText(),/未能读取运行配置/);
  await page.keyboard.press('Tab');assert(await loading.locator('[data-task-opening-cancel]').evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Tab');assert(await retry.evaluate(el=>el===document.activeElement));
  for(const theme of ['light','dark'])for(const width of [1024,1440])for(const scale of [1,2]){
   await page.setViewportSize({width,height:900});
   await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale*100+'%';},{theme,scale});
   await H.settled(page);
   const bounds=await loading.evaluate(d=>{
    const r=d.getBoundingClientRect(),b=d.querySelector('#task-opening-retry'),p=d.querySelector('#task-opening-status');
    const size=el=>parseFloat(getComputedStyle(el).fontSize);
    const usable=[...d.querySelectorAll('button')].every(button=>{
     const box=button.getBoundingClientRect();
     return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    });
    return {root:document.documentElement.scrollWidth,left:r.left,right:r.right,top:r.top,bottom:r.bottom,
     scroll:d.scrollWidth,client:d.clientWidth,usable,focused:document.activeElement===b,
     textFits:p.clientHeight>0&&p.scrollWidth<=p.clientWidth+1,
     rootFont:size(document.documentElement),font:size(b),textFont:size(p),noteFont:size(d.querySelector('#task-opening-note')),titleFont:size(d.querySelector('h2'))};
   });
   assert(bounds.root<=width+1&&bounds.left>=0&&bounds.right<=width+1&&bounds.top>=0&&bounds.bottom<=900&&bounds.scroll<=bounds.client+1&&bounds.focused&&bounds.textFits&&bounds.usable,JSON.stringify(bounds));
   assert.equal(bounds.rootFont,16*scale);
   if(scale===2)for(const key of ['font','textFont','noteFont','titleFont'])assert.equal(bounds[key],layouts.at(-1).bounds[key]*2,key+' must scale with root text');
   layouts.push({theme,width,scale,bounds});
   if(width===1440&&scale===1)await page.screenshot({path:path.join(out,'task-opening-'+theme+'.png'),animations:'disabled'});
   if(width===1024&&scale===2)await page.screenshot({path:path.join(out,'task-opening-large-'+theme+'.png'),animations:'disabled'});
  }
  await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));await page.setViewportSize({width:1440,height:1000});fail=false;await page.keyboard.press('Enter');await editor.waitFor();await loading.waitFor({state:'hidden'});await page.unroute(pattern,failing);assert.equal(taskWrites().length,0);
  pass('离开页面取消旧准备；失败原因持续显示并可键盘重试，八组桌面主题和字号下入口可见');

  await page.locator('#task-agent').selectOption(agent.id);await page.locator('#task-goal').fill('整理首次使用的行动清单');await page.locator('[data-action="task-configure-agent"]').click();await page.locator('#agent-dialog').waitFor();await page.locator('#agent-dialog .dialog-head [data-close]').click();await page.locator('#agent-dialog').waitFor({state:'hidden'});
  fail=true;await page.route(pattern,failing);await page.locator('[data-action="return-task-draft"]').first().click();await page.locator('#task-opening-retry').waitFor();assert.equal(await page.locator('#task-goal').inputValue(),'整理首次使用的行动清单');assert(await page.evaluate(()=>taskJourney.returnToTask));fail=false;await page.locator('#task-opening-retry').click();await editor.waitFor();await page.unroute(pattern,failing);assert.equal(await page.locator('#task-goal').inputValue(),'整理首次使用的行动清单');assert.equal(await page.locator('#task-agent').inputValue(),agent.id);assert.equal(taskWrites().length,0);
  const accepted=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks'&&r.request().method()==='POST');await page.locator('#create-form [type="submit"]').click();const task=await(await accepted).json();await editor.waitFor({state:'hidden'});await page.waitForFunction(id=>state.detail?.conversation?.id===id&&state.detail.conversation.status==='SUCCEEDED',task.run.run_id);assert.equal(taskWrites().length,1);assert.equal(taskWrites()[0].body.goal,'整理首次使用的行动清单');
  pass('配置返回失败保留目标和智能体，明确重试后继续填写；只有点击开始才提交一次并得到结果');
  assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({checks,errors,layouts,cancellations,posts,task:task.run.run_id,realModelCalls:0},null,2));
 }catch(error){await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({checks,errors,cancellations,layouts,error:error.stack},null,2));throw error;}finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
