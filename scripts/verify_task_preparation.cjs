/* Installed and source UI use the same user-visible restore entry. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');
const {isDeepStrictEqual:same}=require('node:util');

verifyQueuedMessages('task-preparation',async({page,first,at,check,settle,sizes,active,capture,geometry})=>{
 const initial='先确认北区签收明细。\n包含📦 和 <img id=unsafe-goal>，保留跨行内容。';
 const draft='/api/task-draft',resume=at('#workbench-resume-task'),editor=at('#create-dialog');
 const modal=at('#task-opening-dialog'),status=at('#task-opening-status'),retry=at('#task-opening-retry');
 const {saved,workspace,token}=await page.evaluate(async({first,goal})=>{
  const agent=(await api('/api/tasks/'+first)).run.snapshot.agent_profile;
  const saved=await api('/api/task-draft',{revision:0,draft:{goal,agent_id:agent.id,agent_revision:agent.revision}});
  navigate('workbench');
  return {saved,workspace:state.workspaceId,token:state.meta.csrf_token};
 },{first,goal:initial});
 const peer=async(path=draft,data)=>{
  const res=await page.context().request.fetch(new URL(path,page.url()).href,{
   headers:{'X-Agent-Workspace':workspace,'X-Agent-Token':token},method:data?'POST':'GET',data});
  if(!res.ok())throw Error('test data response '+res.status());
  return res.json();
 };
 const settled=async()=>{
  await page.waitForFunction(()=>!state.busy&&!taskJourney.opening);
  await settle();
 };
 const writes=[];
 page.on('request',r=>{if(!['GET','HEAD'].includes(r.method()))writes.push(new URL(r.url()).pathname);});
 await resume.waitFor();await settled();
 const fault=async(url,value,code=503)=>{
  await page.evaluate(({url,value,code})=>{
   const original=window.fetch;
   window.fetch=async(input,options)=>{
    if(!taskJourney.opening||new URL(input,location.href).pathname!==url)return original(input,options);
    window.fetch=original;
    return new Response(JSON.stringify(value),{status:code,headers:{'Content-Type':'application/json'}});
   };
  },{url,value,code});
 };
 const attempt=async(button=resume)=>{
  await button.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#create-dialog').open||document.querySelector('#task-opening-dialog').open);
  await settled();
 };
 await fault(draft,{error:'保存服务暂时不可用'});
 await attempt();
 check('继续设置时草稿无法读取，不打开空白编辑器，用户可重新读取',
  await modal.isVisible()&&await retry.isVisible()&&!await editor.isVisible()&&(await status.innerText()).includes('草稿'));
 check('读取失败后工作台仍显示已知草稿，服务器内容不变',
  (await at('#draft-resume-heading').locator('..').textContent()).includes('先确认北区')&&
  same(await peer(),saved)&&!writes.length);
 await capture('resume-unavailable');
 const sample=async(width,height,scale,theme)=>{
  await sizes(width,theme,scale,height);
  await settle();
  const g=await modal.evaluate(d=>{
   const p=d.querySelector('#task-opening-status');
   const buttons=Array.from(d.querySelectorAll('button:not([hidden])'));
   const outside=buttons.some(b=>{
    const r=b.getBoundingClientRect();
    return r.top<0||r.bottom>innerHeight||r.left<0||r.right>innerWidth||
     !b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
   });
   return {outside,overflow:[d,p].some(el=>el.scrollWidth>el.clientWidth+1),bodyHeight:p.clientHeight,
    text:parseFloat(getComputedStyle(p).fontSize),scroll:p.scrollHeight-p.clientHeight,
    root:parseFloat(getComputedStyle(document.documentElement).fontSize)};
  });
  geometry.push({width,height,scale,theme,...g});
  check(width+' × '+height+' '+scale+' 错误可滚动，页面不横向溢出，两个操作都可用',
   g.text>=g.root*.9&&g.root===16*parseInt(scale,10)/100&&g.bodyHeight>=96&&g.scroll>50&&!g.outside&&!g.overflow);
  await capture('preparation-error-'+width);
 };
 const detail='<img id=untrusted-error> '+('等待本机服务响应。'.repeat(20)+'\n').repeat(8)+'错误报告末尾。';
 await fault('/api/runtime-config',{error:detail});await attempt(retry);
 check('运行配置与草稿读取失败分别说明原因，保留末尾内容，不执行标签',
  (await status.textContent()).includes('运行配置')&&(await status.textContent()).endsWith('错误报告末尾。')&&
  !await at('#untrusted-error').count()&&!writes.length);
 await sample(1440,900,'100%','light');await sample(1024,600,'200%','dark');
 await status.press('End');
 await page.waitForFunction(()=>{const p=document.querySelector('#task-opening-status');return p.scrollTop+p.clientHeight>=p.scrollHeight-2;});
 await retry.focus();
 check('键盘可读到末行，仍能聚焦重试按钮',await active()==='task-opening-retry');
 await capture('preparation-error-end');
 await fault(draft,{...saved,draft:{goal:123}},200);await attempt(retry);
 check('不完整的草稿不能打开或覆盖已知版本',await retry.isVisible()&&!await editor.isVisible()&&
  await page.evaluate(v=>state.savedTaskDraft.draft.goal===v,initial));
 await fault(draft,{...saved,draft:{...saved.draft,max_steps:0,step:3}},200);await attempt(retry);
 check('无效的执行预算和表单步骤不会替换已保存的设置',await retry.isVisible()&&!await editor.isVisible()&&
  same(await page.evaluate(()=>state.savedTaskDraft),saved)&&!writes.length);
 await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});await settled();
 check('取消错误窗口回到原入口和已保存目标',await active()==='workbench-resume-task'&&
  same(await peer(),saved)&&!writes.length);
 await sizes(1280,'light','100%',800);

 // Hold only the draft response, and deliberately let it arrive even
 // after the app aborts the original attempt. A late body must be inert.
 const hold=async()=>{
  await page.evaluate(url=>{
   const original=window.fetch;
   window.fetch=async(input,options)=>{
    if(!taskJourney.opening||new URL(input,location.href).pathname!==url)return original(input,options);
    window.fetch=original;
    window.preparationSignal=options.signal;
    const response=await original(input,{...options,signal:undefined});
    return new Promise(resolve=>{window.finishReading=()=>{delete window.finishReading;resolve(response);};});
   };
  },draft);
  await resume.click();await page.waitForFunction(()=>!!window.finishReading);await modal.waitFor();
  await page.waitForFunction(()=>document.querySelector('#task-opening-status').textContent==='正在读取任务草稿。');
 };
 const release=async()=>{await page.evaluate(()=>finishReading());await settle();};
 await hold();
 check('慢读取只列出仍在等待的草稿，目标和智能体尚未重置',await status.getAttribute('aria-busy')==='true'&&
  await retry.isHidden()&&!await editor.isVisible()&&!writes.length);
 await capture('preparation-pending');
 await at('[data-task-opening-cancel]').click();await modal.waitFor({state:'hidden'});
 check('取消后中止对应的实际读取信号，保留草稿并恢复焦点',
  await page.evaluate(()=>preparationSignal.aborted&&!taskJourney.opening)&&await active()==='workbench-resume-task'&&
  same(await peer(),saved)&&!writes.length);
 const update=await peer(draft,{revision:saved.revision,draft:{...saved.draft,goal:'邻页刚保存的新目标'}});
 await attempt();await editor.waitFor();
 await release();
 check('取消后立即打开新版，早先忽略取消的响应不能回填旧内容',
  await at('#task-goal').inputValue()===update.draft.goal&&await at('#task-agent').inputValue()===update.draft.agent_id&&
  await page.evaluate(v=>state.savedTaskDraft.revision===v&&taskJourney.ownsDraft,update.revision)&&!writes.length);
 await page.keyboard.press('Escape');await editor.waitFor({state:'hidden'});await resume.waitFor();
 await fault(draft,saved,200);await attempt();
 check('已知服务版本更新后拒绝回退到旧草稿并保留重试',await retry.isVisible()&&
  (await status.innerText()).includes('更新')&&!await editor.isVisible()&&!writes.length);
 await attempt(retry);await editor.waitFor();
 check('重新读取使用最新草稿，焦点回到目标，原版和更新版都未执行',
  await at('#task-goal').inputValue()===update.draft.goal&&await active()==='task-goal'&&
  same(await peer(),update)&&!writes.length);
 await page.keyboard.press('Escape');await editor.waitFor({state:'hidden'});await resume.waitFor();
 await page.evaluate(()=>{window.anyOriginal=AbortSignal.any;AbortSignal.any=undefined;});
 await hold();
 await page.evaluate(()=>{AbortSignal.any=window.anyOriginal;delete window.anyOriginal;navigate('agents');});
 await modal.waitFor({state:'hidden'});await release();
 check('缺少 AbortSignal.any 时切换页面也会中止读取，迟到结果不会再次打开任一窗口',
  await page.evaluate(()=>preparationSignal.aborted&&state.view==='agents')&&
  !await editor.isVisible()&&!await modal.isVisible()&&!writes.length);
 await page.evaluate(()=>navigate('workbench'));await resume.waitFor();await settled();
 const deleted=await peer(draft+'/discard',{revision:update.revision});
 // Background polling may remove the entry before a click. Invoke the
 // same already-issued restore action to reproduce the concurrent delete.
 await page.evaluate(()=>newTask({restoreDraft:true},document.getElementById('workbench-resume-task')));
 await settled();
 check('其他页面已放弃草稿时不打开空白编辑器，也不会重新创建草稿',
  await modal.isVisible()&&(await status.innerText()).includes('已不在')&&!await editor.isVisible()&&
  same(await peer(),deleted)&&deleted.draft===null&&!writes.length);
 await capture('resume-discarded');
 await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});
 await fault(draft,{error:'模拟暂时不可用'});
 await page.evaluate(()=>newTask());await editor.waitFor();await settled();
 check('主动新建时读取失败仍可填写新目标，显示草稿核对入口，未代为写入',
  await at('#task-draft-read').isVisible()&&await at('#task-goal').isEditable()&&
  await at('#task-goal').inputValue()===''&&same(await peer(),deleted)&&!writes.length);
 await page.route('**/api/task-draft',route=>route.fulfill({json:{...deleted,draft:{goal:initial,grant:true}}}),{times:1});
 await at('#task-draft-read').click();
 await page.waitForFunction(()=>!taskJourney.draftReading);
 check('核对时拒绝混入许可字段的草稿，仍可重新读取',await at('#task-draft-read').isVisible()&&
  !await at('[data-task-draft-restore]').isVisible()&&await at('#task-goal').inputValue()===''&&
  same(await page.evaluate(()=>state.savedTaskDraft),deleted)&&!writes.length);
 await page.keyboard.press('Escape');await editor.waitFor({state:'hidden'});await settled();
 for(const action of ['command','help']){
  const opener=at('[data-action="'+action+'"]').first();
  await opener.focus();await opener.press('Enter');
  await fault('/api/runtime-config',{error:'模拟运行配置读取失败'});
  if(action==='command'){
   await at('#command-input').fill('新建任务');
   await at('#command-results .command-option').first().filter({hasText:'新建任务'}).waitFor();
   await at('#command-input').press('Enter');
  }else{
   await at('[data-help-topic="start"]').click();
   await at('[data-action="help-new-task"]:visible').first().click();
  }
  await retry.waitFor();await attempt(retry);await editor.waitFor();
  await page.keyboard.press('Escape');await editor.waitFor({state:'hidden'});await settled();
  check((action==='command'?'命令面板':'使用指南')+'新建失败后重新读取，退出时焦点回到原入口',
   await opener.evaluate(el=>document.activeElement===el)&&!writes.length);
 }
}).catch(error=>{console.error(error);process.exitCode=1;});
