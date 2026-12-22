/* Degraded storage must never substitute an earlier tab copy for the user's
   latest input. Exercise actual downloads rather than passing a JSON string. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-transfer-files',async({page,at,check,settle,sizes,capture,fs})=>{
 const path='/api/workspace-schedule';
 const base=await page.evaluate(async p=>{
  const [agent]=(await api('/api/agents?view=catalog')).agents;
  const data=await api(p,{enabled:false,auto_start:false,timezone:'UTC',daily_time:'09:00',revision:0,
   tasks:[{agent_id:agent.id,agent_revision:agent.revision,execution_mode:'conversation',change_id:'warehouse',
    goal:'核对入库凭证',weekdays:[1,3,5],date_overrides:{},grant:false,consent:false,mcp_consent:false}]});
  navigate('daily');return data;
 },path);
 await page.waitForFunction(()=>!state.busy&&state.view==='daily'&&state.dailyOperations?.settings.revision===1);
 const field=id=>at('#daily-transfer-'+id),dialog=field('dialog'),open=at('#daily-draft-transfer');
 const submit=field('submit'),file=field('file'),error=field('error'),preview=field('preview');
 const boxes=at('input[data-transfer-select]'),checked=at('input[data-transfer-select]:checked');
 const copies=()=>page.evaluate(()=>Object.entries(sessionStorage).filter(([key])=>key.startsWith('daily-draft:v1:')));
 const read=()=>page.evaluate(p=>api(p),path);
 const writes=[],downloads=[],leaks=[];
 page.on('request',req=>{
  if(!new URL(req.url()).pathname.startsWith('/api/'))return;
  if(req.method()!=='GET')writes.push(req.url());
  if((req.url()+(req.postData()||'')).includes('CARGO_'))leaks.push(req.url());
 });
 page.on('download',d=>downloads.push(d.suggestedFilename()));
 const download=async()=>{
  const [d]=await Promise.all([page.waitForEvent('download'),submit.press('Enter')]);
  return JSON.parse(await fs.readFile(await d.path(),'utf8'));
 };
 const close=async()=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();};
 await sizes(1024,'dark','200%',600);
 const first='CARGO_109 旧版草稿',latest='CARGO_110 最后修改的记录\n新到货凭证 🧾';
 await at('#daily-settings').click();
 const goal=at('#daily-goal-0');
 await goal.fill(first);await at('#daily-draft-keep').waitFor();
 const before=await copies();
 await page.evaluate(()=>{
  const set=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key,value){
   if(this===sessionStorage&&key.startsWith('daily-draft:v1:'))throw new DOMException('fixture','QuotaExceededError');
   return set.call(this,key,value);
  };
  window.resumeStorage=()=>{Storage.prototype.setItem=set;};
 });
 await goal.fill(latest);await at('#daily-draft-export').waitFor();
 check('存储已满，最新输入仍在编辑器中，旧副本没有被更新',same(await copies(),before)&&await goal.inputValue()===latest);
 await at('#daily-draft-problem').press('Enter');await settle();
 check('从底栏可定位失败原因，短窗口中可以直接备份当前输入',
  await at('#daily-draft-export').evaluate(el=>{
   const r=el.getBoundingClientRect();
   return document.activeElement.id==='daily-draft-warning'&&
    [r.top+3,r.bottom-3].every(y=>el.contains(document.elementFromPoint(r.left+10,y)));
  }));
 await capture('editor-storage-full');
 await at('#daily-draft-export').press('Enter');await dialog.waitFor();await settle();
 check('应急备份仅预览当前表单，不能从文件恢复或读取旧的已存副本',
  await checked.count()===1&&await field('choose').isHidden()&&(await preview.innerText()).includes(latest)&&
  !(await preview.innerText()).includes(first)&&await submit.isEnabled()&&!downloads.length);
 await capture('emergency-backup');
 const backup=await download();
 check('实际下载包含未成功暂存的目标和完整的原计划，服务端与旧副本均未改变',
  backup.items.length===1&&backup.items[0].record.draft.tasks[0].goal===latest&&
  same(backup.items[0].record.base,base)&&same(await copies(),before)&&same((await read()).settings,base));
 await close();
 check('关闭备份返回原编辑器，最新输入仍可编辑',
  await goal.isVisible()&&await goal.isEditable()&&await goal.inputValue()===latest&&await at('#daily-draft-warning').isVisible());
 await page.evaluate(()=>window.resumeStorage());
 await at('#daily-draft-retry').click();await at('#daily-draft-keep').click();
 await at('#operations-dialog').waitFor({state:'hidden'});await settle();
 const saved=await copies();
 check('恢复存储后重试只写回原副本',saved.length===1&&saved[0][0]===before[0][0]&&
   JSON.parse(saved[0][1]).record.draft.tasks[0].goal===latest);
 await sizes(1280,'light','100%',800);
 await open.click();await field('all').click();
 await page.evaluate(()=>{
  const scope=directorySaveOrigin(),[row]=dailyDraftStore.list(scope);
  row.record.draft.tasks[0].goal='CARGO_111 并发更新';
  row.record.position=null;
  dailyDraftStore.write(scope,row,row.record);
 });
 await submit.click();await error.waitFor();
 check('下载前重新检查所选内容，发生变化时阻止交付旧文件',
   (await error.textContent()).includes('已变化')&&downloads.length===1&&await submit.isDisabled());
 await field('refresh').click();
 check('重新核对后显示并发更新且清空过期勾选',(await preview.textContent()).includes('CARGO_111')&&
   !await checked.count()&&await submit.isDisabled());

 const choose=payload=>file.setInputFiles({name:'drafts.json',mimeType:'application/json',
   buffer:Buffer.isBuffer(payload)?payload:Buffer.from(JSON.stringify(payload))});
 const prior=await copies();
 await choose(backup);await checked.waitFor();
 const other=JSON.parse(backup.origin);other[1]='other-user';
 const empty=structuredClone(backup);
 const dates=empty.items[0].record;
 Object.assign(dates,{kind:'dates',day:'2032-06-11',until:'',position:null});
 dates.base.tasks=[];dates.draft.tasks=[];
 for(const [label,payload] of [
   ['其他账号',{...backup,origin:JSON.stringify(other)}],
   ['没有任务模板的日期草稿',empty],
   ['额外字段',{...backup,token:'CARGO_secret'}],
   ['残缺文件',Buffer.from('{"format":"CARGO_incomplete')],
   ['超出 4 MiB',Buffer.alloc(4*1024*1024+1)]
 ]){
  await choose(payload);await error.waitFor();await settle();
  check(label+'不显示正文，也不保留上一个文件的选择或确认入口',
   !(await dialog.textContent()).includes('CARGO_')&&!await boxes.count()&&await submit.isDisabled()&&
   !await field('done').isVisible()&&same(prior,await copies()));
 }
 await capture('file-limit');
 await close();
 await page.evaluate(template=>{
  for(let i=0;i<34;i++){
   const record=structuredClone(template);
   record.draft.tasks[0].goal='CARGO_batch_'+i;
   record.position=null;
   dailyDraftStore.write(directorySaveOrigin(),null,record);
  }
 },backup.items[0].record);
 await open.click();await field('all').click();
 check('35 份中只选择 32 份，提示分批备份',await checked.count()===32&&(await error.textContent()).includes('分批'));
 const group=await download();
 await field('next').click();await settle();
 check('选择下一批只勾选剩下三份，仍需主动下载',await checked.count()===3&&downloads.length===2);
 await capture('next-batch');
 const last=await download();
 const goals=[...group.items,...last.items].map(item=>item.record.draft.tasks[0].goal).sort();
 const current=(await copies()).map(([,raw])=>JSON.parse(raw).record.draft.tasks[0].goal).sort();
 check('两份文件合起来精确覆盖全部草稿，没有遗漏、覆盖或重复',
   group.items.length===32&&last.items.length===3&&new Set(goals).size===35&&same(goals,current));
 await close();
 check('应急下载、文件校验和分批备份全程无提交、任务生成或原文外发',
   !writes.length&&!leaks.length&&downloads.length===3&&same((await read()).settings,base)&&!(await read()).plans.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
