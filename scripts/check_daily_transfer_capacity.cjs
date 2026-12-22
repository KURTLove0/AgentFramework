/* Cross the UTF-8 file limit before reaching the number-of-drafts limit.
   Both tabs use real session storage, real file downloads and a mock service. */
'use strict';
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-transfer-capacity',async({page,at,settle,sizes,capture,check,fs,gate,geometry})=>{
 const route='/api/workspace-schedule',output=path.dirname(gate);
 const base=await page.evaluate(async url=>{
  const [agent]=(await api('/api/agents?view=catalog')).agents;
  const days=Object.fromEntries(Array.from({length:128},(_,n)=>[
   new Date(Date.UTC(2035,1,1+n)).toISOString().slice(0,10),n%2===0]));
  const tasks=Array.from({length:16},(_,i)=>({
   goal:('第 '+(i+1)+' 号库\n').padEnd(2000,'货'),change_id:'warehouse-'+i,
   agent_id:agent.id,agent_revision:agent.revision,execution_mode:'conversation',
   weekdays:[1,2,3,4,5,6,7],date_overrides:days,grant:false,consent:false,mcp_consent:false
  }));
  const settings=await api(url,{revision:0,enabled:false,timezone:'UTC',daily_time:'09:00',auto_start:false,tasks});
  navigate('daily');
  return settings;
 },route);
 const ready=tab=>tab.waitForFunction(()=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===1);
 await ready(page);await sizes(1024,'dark','200%',600);
 const copies=tab=>tab.evaluate(()=>dailyDraftStore.list(directorySaveOrigin()).map(row=>row.record));
 const writes=[],errors=[];
 const observe=tab=>tab.on('request',req=>{if(req.method()!=='GET')writes.push(req.url());});
 observe(page);
 const total=await page.evaluate(settings=>{
  const origin=directorySaveOrigin();
  let total=0;
  for(let n=1;n<=16;n++){
   const draft=structuredClone(settings);
   draft.tasks[15].goal='交接记录'.repeat(495)+' 第 '+n+' 批\n明确结束';
   const record={kind:'templates',base:settings,draft,pending:false,position:null,day:'',until:''};
   const entry=dailyDraftStore.write(origin,null,record);
   total+=dailyDraftFile.itemBytes({record,updated_at:entry.at});
  }
  return total;
 },base);
 const originals=await copies(page);
 check('16 份原稿，每份 16 项模板与 2,048 条日期记录，合计超过 4 MiB',
  total>4*1024*1024&&originals.length===16&&originals.every(r=>same(r.base,base)&&
  r.draft.tasks.length===16&&r.draft.tasks.every(t=>Object.keys(t.date_overrides).length===128)));
 const boxes=at('input[data-transfer-select]:checked'),submit=at('#daily-transfer-submit');
 await at('#daily-draft-transfer').click();await at('#daily-transfer-all').click();
 const first=await boxes.count();
 check('按 UTF-8 字节数限制首批选择，准备下载的草稿不足 16 份',
  first>0&&first<16&&(await at('#daily-transfer-error').textContent()).includes('分批'));
 const groups=[],metrics=[];
 const download=async index=>{
  const [d]=await Promise.all([page.waitForEvent('download'),submit.click()]);
  const name=path.join(output,'batch-'+index+'.json');
  await d.saveAs(name);
  const bytes=await fs.readFile(name),items=JSON.parse(bytes).items;
  groups.push({name,items,bytes:bytes.length});
  metrics.push({count:items.length,bytes:bytes.length});
 };
 await download(1);await at('#daily-transfer-next').press('Enter');await settle();
 await capture('remaining-1024x600');
 check('第二批仅勾选剩余记录，首批已交给浏览器',await boxes.count()===16-first&&groups[0].items.length===first);
 await download(2);
 const merged=groups.flatMap(g=>g.items.map(item=>item.record));
 check('两份下载均在容量内，逐字比对所有模板、日期及原计划',
  groups.every(g=>g.bytes<=4*1024*1024)&&same(merged,originals)&&same(await copies(page),originals));
 geometry.push({total,groups:metrics});
 const peer=await page.context().newPage();
 observe(peer);peer.on('pageerror',error=>errors.push(error.message));
 try{
  await peer.goto(page.url());await ready(peer);
  check('接收页没有源页面的副本',!(await copies(peer)).length);
  for(const [i,group] of groups.entries()){
   await peer.locator('#daily-draft-transfer').click();
   await peer.locator('#daily-transfer-file').setInputFiles(group.name);
   await peer.locator('input[data-transfer-select]:checked').first().waitFor();
   await peer.locator('#daily-transfer-submit').click();
   await peer.locator('#daily-transfer-done').click();
   await peer.locator('#daily-transfer-dialog').waitFor({state:'hidden'});
   const expected=groups.slice(0,i+1).flatMap(g=>g.items.map(item=>item.record)).reverse();
   check('恢复第 '+(i+1)+' 批后内容与下载顺序逐份对应，不影响已恢复项',same(await copies(peer),expected));
  }
  await peer.reload();await ready(peer);
  const content=await peer.evaluate(route=>api(route),route);
  check('重载后完整保留 16 份大草稿，服务端计划和任务未被改写',
   same(await copies(peer),originals.slice().reverse())&&same(content.settings,base)&&
   !content.plans.length&&!writes.length&&!errors.length);
 }finally{await peer.close();}
}).catch(error=>{console.error(error);process.exitCode=1;});
