/* Use a single browser tab for two independent v1 schedules. The same goal,
   task identifier and revision must never be enough to recover a foreign edit. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-workspaces',async({page,at,check,settle,capture,sizes})=>{
 const [a,b]=await page.evaluate(async()=>{
  const other=await api('/api/workspaces',{name:'夜班仓库',business:'仓储',scenario:'按日交接',description:'测试数据',revision:0});
  return [state.workspaceId,other.id];
 });
 const path='/api/workspace-schedule',north='北仓 · 复核入库件数',south='南仓 · 复核收件人';
 const schedule=()=>page.evaluate(p=>api(p),path);
 const setup=()=>page.evaluate(async p=>{
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const agent=await api('/api/agents',{name:'仓库复核员',description:'整理交班记录',runtime:'mock',model:'',
   options:{},prompt:'核对当日记录。',skills:[],mcp_servers:[],definition,revision:0});
  return api(p,{enabled:false,auto_start:false,timezone:'UTC',daily_time:'08:30',revision:0,
   tasks:[{agent_id:agent.id,agent_revision:agent.revision,execution_mode:'conversation',change_id:'stock',
    goal:'核对今日库存',grant:false,consent:false,mcp_consent:false,weekdays:[1,2,3,4,5,6,7],date_overrides:{}}]});
 },path);
 const visit=async(id,revision)=>{
  await page.goto(await page.evaluate(id=>workspacePageURL(id,'#/daily'),id));
  await page.waitForFunction(({id,revision})=>state.view==='daily'&&!state.busy&&state.connected&&
    state.workspaceId===id&&state.dailyOperations?.settings.revision===revision,{id,revision});
  await settle();
 };
 const resume=at('#daily-drafts [data-daily-resume]'),goal=at('#daily-goal-0'),dialog=at('#operations-dialog');
 const records=()=>page.evaluate(()=>Object.fromEntries(Object.entries(sessionStorage)
  .filter(([key])=>key.startsWith('daily-draft:v1:'))));
 const visible=async(local,foreign)=>await resume.count()===1&&(await at('#daily-drafts').innerText()).includes(local)&&
   await page.evaluate(text=>!document.body.textContent.includes(text)&&
    ![...document.querySelectorAll('input,textarea')].some(el=>el.value.includes(text)),foreign);
 const keep=async text=>{
  await at('#daily-settings').click();await goal.fill(text);
  await at('#daily-draft-keep').click();await dialog.waitFor({state:'hidden'});await resume.waitFor();await settle();
 };
 const writes=[],leaks=[];
 page.on('request',r=>{
  if(r.method()!=='GET'&&new URL(r.url()).pathname===path)writes.push(r.postDataJSON());
  if([north,south].some(text=>(r.url()+' '+(r.postData()||'')).includes(text)))leaks.push(r.url());
 });
 const first=await setup();
 await visit(a,1);await keep(north);
 const original=await records();
 check('第一空间暂存后只有一份副本，计划未变',Object.keys(original).length===1&&
   await visible(north,south)&&same((await schedule()).settings,first));
 await visit(b,0);
 check('新空间没有草稿入口，第一空间的副本仍在',!await resume.count()&&same(await records(),original));
 const second=await setup();await page.reload();
 await page.waitForFunction(()=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===1);
 await keep(south);
 const both=await records(),extra=Object.keys(both).filter(k=>!Object.hasOwn(original,k));
 check('相同版本、目标和任务标识仍按空间分开，第二空间仅显示自己的副本',
  extra.length===1&&same({...original,[extra[0]]:both[extra[0]]},both)&&await visible(south,north));
 await sizes(1280,'light','100%',800);await capture('second-workspace');
 await visit(a,1);
 check('返回第一空间只看到原稿，两个存储记录均未改写',await visible(north,south)&&same(await records(),both));
 await resume.click();await goal.waitFor();
 check('恢复后是第一空间的目标和智能体',await goal.inputValue()===north&&
  await page.evaluate(id=>state.dailyTaskDraft[0].agent_id===id,first.tasks[0].agent_id));
 await page.keyboard.press('Escape');await at('#confirm-submit').click();await dialog.waitFor({state:'hidden'});await settle();
 check('确认放弃只移除第一空间的副本',same(await records(),{[extra[0]]:both[extra[0]]})&&
  !await resume.count()&&same((await schedule()).settings,first));
 await visit(b,1);
 check('第二空间可继续编辑，两个目标均未发送到服务端',await visible(south,north)&&
  same((await schedule()).settings,second)&&same(writes,[first,second].map(s=>({...s,revision:0})))&&!leaks.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
