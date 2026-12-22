/* Compare one unsaved edit on the last release and the candidate. Reuse the
 * exact same tab, origin and server draft across an offline restore. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade}){
 const writes=[],states=[],errors=[];
 const first='已保存的原任务 A\n核对发货时间。',second='新写的任务 B 📦\n  核对仓库、收件人和交付时间。';
 const local=at('#workbench-restore-task-local'),saved=at('#workbench-resume-task'),editor=at('#task-goal');
 const shot=name=>page.screenshot({path:path.join(output,name+'.png')});
 page.on('dialog',async dialog=>{
  if(dialog.type()==='beforeunload')await dialog.accept();
  else{errors.push(dialog.type());await dialog.dismiss();}
 });
 const seed=await page.evaluate(async goal=>{
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const agent=await api('/api/agents',{name:'交付助手',description:'核对交付信息',runtime:'mock',model:'',
   options:{},prompt:'列出待确认的内容。',skills:[],mcp_servers:[],revision:0,definition});
  const original=await api('/api/task-draft',{revision:0,draft:{goal,agent_id:agent.id}});
  return {original,id:agent.id};
 },first);
 page.on('request',req=>{
  if(new URL(req.url()).pathname.startsWith('/api/')&&req.method()!=='GET')writes.push(new URL(req.url()).pathname);
 });
 const snapshot=async label=>{
  const info=await page.evaluate(async()=>{
   const copies=Object.keys(sessionStorage).filter(key=>key.startsWith('task-local:v1:'))
    .map(key=>JSON.parse(sessionStorage.getItem(key)));
   return {draft:await api('/api/task-draft'),tasks:(await api('/api/runs')).counts.total,copies,
    active:document.getElementById('create-dialog').open?document.getElementById('task-goal').value:null};
  });
  states.push({label,...info});return info;
 };
 const reload=async()=>{
  await page.reload();
  await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench');
  await saved.waitFor();
 };
 async function interrupt(label){
  await page.evaluate(()=>newTask());
  await at('#task-agent').selectOption(seed.id);
  await editor.fill(second);
  await page.waitForFunction(()=>taskJourney.draftIssue?.kind==='existing');
  await page.waitForTimeout(600);
  check((label==='before'?'旧包':'新包')+'刷新前已填入 B，服务中的 A 不变',await editor.inputValue()===second&&
   same(await page.evaluate(()=>api('/api/task-draft')),seed.original));
  await shot(label+'-editing');
  await reload();await shot(label+'-after');
  return snapshot(label);
 }
 await reload();
 const before=await interrupt('before');
 check('上个候选包刷新后未保留 B，仅 A 可继续',!before.copies.length&&!before.active&&
  !await local.count()&&!(await at('#content').textContent()).includes('新写的任务 B'));
 await page.goto('about:blank');await stop();upgrade();await start(data);await ready();
 const upgraded=await interrupt('upgraded');
 check('新包在相同条件下保留 A 和 B，刷新后未自动打开或启动任务',
  upgraded.copies.length===1&&upgraded.copies[0].draft.goal===second&&upgraded.copies[0].draft.agent_id===seed.id&&
  !upgraded.copies[0].ownsDraft&&await local.isVisible()&&await saved.isVisible()&&!upgraded.active);
 await page.goto('about:blank');await stop();
 const hashes=await originalHashes();
 assert(cli('--data-dir',data,'backup',archive).valid);
 const backup=cli('verify-backup',archive);
 assert(backup.valid&&cli('restore-backup',archive,copy).valid);
 await start(copy);await ready();
 const restored=await snapshot('restored');
 check('原标签页连接到恢复出的服务，副本逐字一致且两份设置均可打开',
  same(restored,upgraded)&&await local.isVisible()&&await saved.isVisible());
 // An independent browser context has no tab storage inherited from the source.
 const peer=await page.context().browser().newPage();
 try{
  await peer.goto(page.url());await peer.locator('#workbench-resume-task').waitFor();
  check('另一个空白标签页从服务备份中只能读取 A',
    !await peer.locator('#task-local-resume').count()&&
    same(await peer.evaluate(()=>api('/api/task-draft')),seed.original)&&
    !(await peer.locator('#content').textContent()).includes('新写的任务 B'));
 }finally{await peer.close();await page.bringToFront();}
 await local.click();await editor.waitFor();
 await at('#task-draft-saved-summary').click();await page.waitForTimeout(600);
 const continued=await snapshot('continued');
 check('明确恢复 B 后可同时核对 A，没有自动保存、授权或提交',
  continued.active===second&&same(continued.copies,upgraded.copies)&&
  (await at('#task-draft-comparison').textContent()).includes(first)&&
  await page.evaluate(()=>!taskJourney.ownsDraft&&['grant','consent','mcp_consent'].every(k=>!document.getElementById('create-form').elements[k].checked)));
 await shot('review');
 await at('#task-keep-local').click();await local.waitFor();
 await page.goto('about:blank');await stop();await start(copy);await ready();
 const final=await snapshot('final');
 check('重启后仍能继续同一份 B，源数据文件未改变',final.copies.length===1&&
  final.copies[0].id===upgraded.copies[0].id&&final.copies[0].draft.goal===second&&same(hashes,await originalHashes()));
 check('整个对照过程没有业务写入或新增任务，A 的版本及正文始终相同',
  !errors.length&&!writes.length&&states.every(s=>s.tasks===0&&same(s.draft,seed.original)));
 return {states,writes,initial:seed.original,unchanged_files:hashes,counts:backup.contents.counts};
}
verifyRestore('task-recovery',exercise,...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
