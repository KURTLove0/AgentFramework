/* Supply the previous wheel, current wheel and offline dependency directory.
 * Keep the browser origin fixed across the upgrade. Use disposable profiles. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const fs=require('node:fs/promises'),path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,stop,start,upgrade,data,output}){
 const list=async p=>{
  await p.evaluate(()=>navigate('runs'));
  await p.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending&&
   document.querySelector('#run-presets'));
 };
 const raw=p=>p.evaluate(()=>localStorage.getItem(runPresetKey()));
 const read=p=>p.evaluate(()=>readRunPresets(runPresetKey()));
 const token=()=>page.evaluate(()=>state.meta.csrf_token);
 const saved=at('#run-presets'),dialog=at('#run-presets-dialog');
 const previousToken=await token(),origin=new URL(page.url()).origin;
 await list(page);
 const creationDay=await page.evaluate(()=>new Date(2025,2,1,12).getTime());
 await page.clock.setFixedTime(creationDay);
 for(const relative of [true,false]){
  await page.evaluate(relative=>{
   Object.assign(state,runDateRange('week'),{filter:relative?'SUCCEEDED':'FAILED',
    search:relative?'核对交付范围':'待处理的验收报告',runVisibility:'all',runSort:'updated_desc'});
   refreshRunList();
  },relative);
  await page.waitForFunction(()=>!runHistoryState().pending);
  await at('#run-preset-save').click();
  await at('#run-preset-name').fill(relative?'每周交付':'二月复盘');
  if(relative)await at('#run-preset-relative').check();
  await at('#run-preset-confirm').click();await dialog.waitFor({state:'hidden'});
 }
 const before=await raw(page),initial=await read(page);
 await saved.click();await dialog.locator('li').last().waitFor();
 check('旧版本实际保存一项固定日期和一项相对日期，尚无备份按钮',
  !await at('#preset-backup').count()&&initial.length===2&&initial[0].relative===''&&initial[1].relative==='week');
 await page.goto('about:blank');await stop();upgrade();await start(data);
 await page.clock.setFixedTime(creationDay+86400000);
 await ready();await list(page);
 await saved.click();await at('#preset-backup').waitFor();
 check('本机地址不变，进程会话已更新，旧筛选内容和编号逐字未变',
  new URL(page.url()).origin===origin&&await token()!==previousToken&&before===await raw(page)&&
  await dialog.locator('li').count()===2);
 await at('#preset-backup').click();await at('#preset-all').click();
 const [file]=await Promise.all([page.waitForEvent('download'),at('#preset-confirm').click()]);
 const bytes=await fs.readFile(await file.path()),packet=JSON.parse(bytes);
 check('升级后从旧数据下载两项，文件保留原规则且未写入本机编号',
  file.suggestedFilename()==='run-presets.json'&&same(packet.items,initial.map(({id,...r})=>r))&&before===await raw(page));
 await page.screenshot({path:path.join(output,'download.png')});
 const target=await page.context().browser().newContext({reducedMotion:'reduce',viewport:{width:1440,height:900}});
 const p=await target.newPage(),errors=[];
 p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(10000);
 const select=id=>p.locator('#'+id);
 try{
  await p.clock.setFixedTime(creationDay+86400000);await p.goto(origin);
  await p.waitForFunction(()=>state.connected&&!state.busy);await list(p);await select('run-presets').click();
  await select('preset-restore').click();
  await select('preset-file').setInputFiles({name:file.suggestedFilename(),mimeType:'application/json',buffer:bytes});
  await select('preset-choice-1').waitFor();
  check('同一账号的新浏览器在确认前没有保存任何筛选',await raw(p)===null&&await select('preset-choice-1').isChecked());
  await select('preset-confirm').click();await select('preset-done').waitFor();
  const restored=await read(p);
  check('恢复后重新分配编号，保留顺序，原始浏览器未变',
   restored.length===2&&restored.every((entry,i)=>entry.id!==initial[i].id&&entry.name===initial[i].name)&&before===await raw(page));
  await select('preset-done').click();await select('run-preset-apply-'+restored[1].id).click();
  await p.waitForFunction(()=>!runHistoryState().pending&&state.filter==='SUCCEEDED');
  const dynamic=await p.evaluate(()=>runPresetQuery());
  check('隔日应用动态日期自动平移，关键词、排序、归档范围仍然正确',
   same(dynamic,{...initial[1].query,runAfter:'2025-02-24',runBefore:'2025-03-02'}));
  await select('run-presets').click();await select('run-preset-apply-'+restored[0].id).click();
  await p.waitForFunction(()=>!runHistoryState().pending&&state.filter==='FAILED');
  const fixed=await p.evaluate(()=>runPresetQuery());
  check('固定日期仍以原始保存日为截止日，两个浏览器均无脚本异常',
   same(fixed,initial[0].query)&&fixed.runBefore==='2025-03-01'&&errors.length===0);
  return {fixed,dynamic,dates:packet.items.map(item=>item.relative),download:file.suggestedFilename()};
 }finally{await target.close();}
}
const [oldWheel,currentWheel,dependencies]=process.argv.slice(2);
assert(oldWheel&&currentWheel&&dependencies,'Supply previous wheel, current wheel and dependency directory.');
verifyRestore('preset-upgrade',exercise,currentWheel,dependencies,oldWheel).catch(error=>{console.error(error);process.exitCode=1;});
