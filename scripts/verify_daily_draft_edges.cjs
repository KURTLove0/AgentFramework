/* Exercise halfway edits, clock rollover and untrusted flags using only
   disposable service data and the tab's own storage. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-edges',async({page,at,check,capture,settle})=>{
 const path='/api/workspace-schedule';
 const first=await page.evaluate(async path=>{
  const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
  const a=await api('/api/agents',{name:'交班复核员',description:'核对交接记录',runtime:'mock',model:'',
   prompt:'复核交接单。',skills:[],mcp_servers:[],definition,options:{},revision:0});
  const t={agent_id:a.id,agent_revision:1,change_id:'inventory',goal:'早班核对',
    consent:false,grant:false,mcp_consent:false,weekdays:[1,2,3,4,5,6,7],date_overrides:{}};
  const value=await api(path,{enabled:false,daily_time:'10:10',auto_start:false,
   timezone:[23,0].includes(new Date().getUTCHours())?'Asia/Shanghai':'UTC',
   revision:0,tasks:[t,{...t,goal:'夜班核对'}]});
  navigate('daily');
  return value;
 },path);
 const ready=v=>page.waitForFunction(v=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===v,v);
 await ready(1);
 const peer=await page.context().newPage();
 await peer.goto(new URL(page.url()).origin);
 await peer.waitForFunction(()=>state.connected&&!state.busy);
 const read=()=>peer.evaluate(p=>api(p),path);
 const other=draft=>peer.evaluate(({path,draft})=>api(path,draft),{path,draft});
 const {today,upcoming}=await read();
 const yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 const [,a,b,c,d]=upcoming.map(row=>row.day);
 const writes=[];
 page.on('request',r=>{if(r.method()==='POST')writes.push({path:new URL(r.url()).pathname,body:r.postDataJSON()});});
 const draft=at('#daily-drafts [data-daily-resume]'),keep=at('#daily-draft-keep');
 const save=at('#operations-form [type=submit]'),dialog=at('#operations-dialog');
 const date=at('#daily-date-input'),until=at('#daily-date-until'),apply=at('#daily-merge-apply');
 const openDate=async day=>{
  if(!await at('#daily-week').isVisible())await at('#daily-week-toggle').click();
  await at('button[data-week-day="'+day+'"]').click();await at('#daily-date-edit').click();
 };
 const close=async()=>{await keep.click();await dialog.waitFor({state:'hidden'});await draft.waitFor();};
 const discard=async()=>{
  await page.keyboard.press('Escape');await at('#confirm-submit').click();
  await dialog.waitFor({state:'hidden'});await draft.waitFor({state:'hidden'});
 };
 const resume=async v=>{await page.reload();await ready(v);await draft.click();await dialog.waitFor();await settle();};
 const accept=async()=>{await apply.click();await at('#operations-current').waitFor({state:'hidden'});await settle();};

 // Simulate the next day by moving one valid stored day into the past.
 await openDate(d);
 await at('#daily-date-task-2').uncheck();
 await date.fill(a);await at('#daily-date-task-1').uncheck();
 await at('#daily-date-range summary').click();await until.fill(c);
 await close();
 await page.evaluate(({a,yesterday})=>{
  const key=Object.keys(sessionStorage).find(k=>k.startsWith('daily-draft:v1:'));
  const data=JSON.parse(sessionStorage.getItem(key));
  data.record.day=yesterday;
  const dates=data.record.draft.tasks[0].date_overrides;
  delete dates[a];dates[yesterday]=false;
  sessionStorage.setItem(key,JSON.stringify(data));
 },{a,yesterday});
 await resume(1);
 check('过期的起始日不会移动到今天，结束日期仍可核对',
  await date.inputValue()===yesterday&&await until.inputValue()===c&&await until.isDisabled()&&await save.isDisabled());
 await capture('expired-range');
 await at('#daily-date-today').click();
 check('换到有效日期仍须处理已过期的修改',
  await date.inputValue()===today&&await save.isDisabled()&&(await at('#daily-date-expired').innerText()).includes(yesterday));
 await at('#daily-date-revert-expired').click();
 check('放弃过期修改不影响另一项的未来日期',
  await save.isEnabled()&&await at('#daily-date-expired').isHidden()&&
  same(await at('[data-adjust-day]').evaluateAll(nodes=>nodes.map(n=>n.dataset.adjustDay)),[d]));
 await discard();
 check('放弃本页输入后服务器不受影响',!writes.length&&same((await read()).settings,first));

 // The peer already made the same change, but never entered our B-C range.
 await openDate(a);await at('#daily-date-task-1').uncheck();
 await date.fill(b);await at('#daily-date-range summary').click();await until.fill(c);
 await close();
 const second=await other({...first,tasks:[{...first.tasks[0],date_overrides:{[a]:false}},first.tasks[1]]});
 await resume(2);
 await at('#daily-merge-open-dates').click();await accept();
 check('另一页已保存相同的日期修改时，仍能继续处理未应用的连续范围',
  await dialog.isVisible()&&await date.inputValue()===b&&await until.inputValue()===c&&await until.isVisible()&&
  await keep.isVisible()&&await save.isDisabled()&&!writes.length);
 await at('#daily-date-apply-range').click();
 check('范围由用户应用后，只有新增的两天待保存',
  same(await at('[data-adjust-day]:has(strong)').evaluateAll(nodes=>nodes.map(n=>n.dataset.adjustDay)),[b,c]));
 await discard();
 // The old form is incomplete, with duplicate targets and no weekdays.
 await at('#daily-settings').click();
 await at('#daily-goal-1').fill(first.tasks[0].goal);
 for(let i=1;i<=7;i++)await at('#daily-weekday-1-'+i).uncheck();
 await close();
 const third=await other({...second,daily_time:'13:45'});
 await resume(3);
 check('未填完的模板也可与另一窗口修改的执行时间合并',await apply.isEnabled()&&
  !await at('[data-merge-choice]').count());
 await accept();
 check('恢复不完整草稿时保留空星期和待改目标，允许继续编辑',
  !await at('[data-daily-task="1"] .daily-weekdays input:checked').count()&&
  await at('#daily-goal-1').isEnabled()&&await at('#daily-goal-1').inputValue()===first.tasks[0].goal);
 await save.click();await settle();
 check('未补齐的星期仍会阻止提交',!writes.length&&await dialog.isVisible());
 await at('#daily-weekday-1-3').check();
 await at('#daily-goal-1').fill('复核夜班交接及在途清单');
 await close();
 // A syntactically valid tab record is still not a source of authority.
 await page.evaluate(()=>{
  const key=Object.keys(sessionStorage).find(k=>k.startsWith('daily-draft:v1:'));
  const data=JSON.parse(sessionStorage.getItem(key));
  data.record.draft.auto_start=data.record.draft.enabled=true;
  for(const task of data.record.draft.tasks)task.grant=task.consent=task.mcp_consent=true;
  sessionStorage.setItem(key,JSON.stringify(data));
 });
 await resume(3);
 check('本页副本不能启用定时、自动启动，也不能授予业务写入、模型或读取权限',
  !await at('#schedule-enabled').isChecked()&&!await at('#schedule-autostart').isChecked()&&
  await page.evaluate(()=>state.dailyTaskDraft.every(t=>!t.grant&&!t.mcp_consent&&!t.consent)));
 await save.click();await dialog.waitFor({state:'hidden'});await ready(4);
 const expected={...third,tasks:[third.tasks[0],{...third.tasks[1],goal:'复核夜班交接及在途清单',weekdays:[3]}]};
 const end=await read();
 check('只提交补齐后的模板，沿用已核对的时间，未写入额外授权或派发',
   same(writes,[{path,body:expected}])&&same(end.settings,{...expected,revision:4})&&!end.plans.length);
 await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
