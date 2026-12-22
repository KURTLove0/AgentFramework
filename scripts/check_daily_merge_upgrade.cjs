/* Run with candidate wheel, offline dependency directory and previous wheel.
   Use a disposable real service and the same data directory for both builds. */
'use strict';
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
 const schedule='/api/workspace-schedule',dialog=at('#operations-dialog'),checkSettings=at('#operations-check');
 const writes=[],reads=[],errors=[];
 const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
 const apiCall=(url,body,tab=page)=>tab.evaluate(({url,body})=>api(url,body),{url,body});
 const leave=async()=>{await page.goto('about:blank');await stop();};
 const switchTo=async install=>{await leave();install();await start(data);await ready();};
 const revision=ver=>page.waitForFunction(ver=>!state.busy&&state.dailyOperations?.settings.revision===ver,ver);
 const daily=async ver=>{await page.evaluate(()=>navigate('daily'));await revision(ver);await at('#daily-settings').waitFor();};
 const observe=(tab,who)=>tab.on('request',request=>{
   const url=new URL(request.url()).pathname;
   if(url.startsWith('/api/')&&request.method()!=='GET')
    writes.push({who,url,revision:request.postDataJSON()?.revision});
 });
 const update=async settings=>{
  const tab=await page.context().browser().newPage();
  try{
   tab.on('pageerror',e=>errors.push(e.message));observe(tab,'peer');
   await tab.goto(new URL(page.url()).origin);
   await tab.waitForFunction(()=>state.connected&&!state.busy);
   return await apiCall(schedule,settings,tab);
  }finally{await tab.close();}
 };
 const save=async status=>{
  const received=page.waitForResponse(r=>r.url().endsWith(schedule)&&r.request().method()==='POST');
  await at('#operations-form [type=submit]').click();
  const response=await received;
  if(response.status()!==status)throw Error('保存返回 '+response.status());
  if(status===409){
   await checkSettings.click();
   await at('#operations-current').waitFor();
  }else{
   await dialog.waitFor({state:'hidden'});
   await page.waitForFunction(()=>!state.operationSettingsFeedback?.refreshing);
  }
 };
 const {definition}=await apiCall('/api/agent-definition-default?domain=general-assistant@1.0.0');
 const agent=await apiCall('/api/agents',{name:'交接复核员',description:'核对交班记录',runtime:'mock',
   model:'',options:{},prompt:'复核当日发货记录。',skills:[],mcp_servers:[],revision:0,definition});
 const task=(id,goal)=>({agent_id:agent.id,agent_revision:1,change_id:id,goal,grant:false,consent:false,
   mcp_consent:false,execution_mode:'conversation',weekdays:[1,2,3,4,5,6,7],date_overrides:{}});
 const timezone=[15,16,17].includes(new Date().getUTCHours())?'UTC':'Asia/Shanghai';
 const first=await apiCall(schedule,{enabled:false,auto_start:false,timezone,daily_time:'09:00',revision:0,
  tasks:[task('morning','上午核对交接记录'),task('night','夜班整理发货凭据')]});
 const plan=await apiCall('/api/daily-plans/generate',{});
 const [today,day1,day2,day3]=(await apiCall(schedule)).upcoming.map(x=>x.day);
 const localGoal='补查早班凭据 📋\n保留 <交接单> & 经手人';
 observe(page,'editor');
 await daily(1);
 await at('#daily-settings').click();
 await at('#daily-goal-0').fill(localGoal);
 const second=await update({...first,daily_time:'10:35'});
 await save(409);
 check('旧版跨窗口冲突锁住草稿，只能核对后关闭',
  await at('#daily-goal-0').inputValue()===localGoal&&await at('#daily-goal-0').isDisabled()&&
  !await at('#daily-merge').count()&&same((await apiCall(schedule)).settings,second));
 await capture('previous-conflict');
 await page.keyboard.press('Escape');await at('#confirm-submit').click();
 await dialog.waitFor({state:'hidden'});
 await switchTo(upgrade);await daily(2);
 check('升级保持已保存的设置与今日计划',same((await apiCall(schedule)).plans,[plan])&&same((await apiCall(schedule)).settings,second));
 await at('#daily-settings').click();
 await at('#daily-goal-0').fill(localGoal);
 const third=await update({...second,daily_time:'14:20',tasks:[
   {...second.tasks[0],goal:'早班核对签收数量'},{...second.tasks[1],date_overrides:{[day3]:false}}]});
 await save(409);
 const apply=at('#daily-merge-apply');
 check('新版保留两份目标，独立更新执行时间与夜班日期',
   await at('[data-merge-choice]').count()===2&&await apply.isDisabled()&&
   (await at('#daily-merge').innerText()).includes(localGoal)&&same((await apiCall(schedule)).settings,third));
 await at('[data-merge-choice=local]').click();await capture('review-templates');await apply.click();
 await at('#operations-current').waitFor({state:'hidden'});
 check('合并只更新本页草稿，无自动提交',writes.length===4&&same((await apiCall(schedule)).settings,third)&&
   await at('#daily-goal-0').inputValue()===localGoal&&await at('#schedule-time').inputValue()==='14:20');
 await save(200);
 const fourth={...third,revision:4,tasks:[{...third.tasks[0],goal:localGoal},third.tasks[1]]};
 check('明确保存一次，v4 组合了双方修改',same((await apiCall(schedule)).settings,fourth));
 await at('#daily-week-toggle').click();
 await at('button[data-week-day="'+day1+'"]').click();
 await at('#daily-date-edit').click();
 await at('#daily-date-task-1').uncheck();
 const fifth=await update({...fourth,tasks:[{...fourth.tasks[0],date_overrides:{[day2]:false}},fourth.tasks[1]]});
 await save(409);
 await at('#daily-merge-open-dates').click();
 check('同一任务不同日期一起保留，无需二选一',
  await at('[data-merge-choice]').count()===0&&await apply.isEnabled()&&
  (await at('#daily-merge').innerText()).includes(day1)&&(await at('#daily-merge').innerText()).includes(day2));
 await capture('review-dates');await apply.click();
 await at('#operations-current').waitFor({state:'hidden'});
 check('只将新增的一天标为待保存',same((await apiCall(schedule)).settings,fifth)&&
  (await at('#daily-date-summary').innerText()).includes('1 个日期待保存')&&writes.length===7);
 await save(200);
 const expected={...fifth,revision:6,tasks:[{...fifth.tasks[0],date_overrides:{[day1]:false,[day2]:false}},fifth.tasks[1]]};
 const verify=async(label,name)=>{
  const {settings,plans,upcoming}=await apiCall(schedule),runs=(await apiCall('/api/runs')).counts.total;
  const scheduleDays=upcoming.slice(0,4).map(day=>[day.day,day.template_numbers]);
  reads.push({label,settings,plan:plans[0]?.id,planRevision:plans[0]?.schedule_revision,scheduleDays,runs});
  check(label+'完整保留 v6 目标、时间、两份日期调整和授权',
   same(settings,expected)&&same(scheduleDays,[[today,[1,2]],[day1,[2]],[day2,[2]],[day3,[1]]]));
  check(label+'原计划仍为 v1，没有生成、派发或启动任务',same(plans,[plan])&&plan.schedule_revision===1&&runs===0);
  if(!await at('#daily-week').isVisible())await at('#daily-week-toggle').click();
  await at('button[data-week-day="'+day3+'"]').click();
  await at('#daily-week-details').scrollIntoViewIfNeeded();
  check(label+'七天预览可见合并目标与修改后的时间',
   (await at('#daily-week-details').textContent()).includes(localGoal)&&same(await page.evaluate(()=>state.dailyOperations.settings),expected));
  await capture(name);
 };
 await verify('保存后','after-save');
 await switchTo(rollback);await daily(6);await verify('回退后','rollback');
 await switchTo(upgrade);await daily(6);await verify('再次升级后','reinstalled');
 await leave();
 const backup=cli('--data-dir',data,'backup',archive);
 const verified=cli('verify-backup',archive),restored=cli('restore-backup',archive,copy);
 check('备份经校验后还原到独立目录',backup.valid&&verified.valid&&restored.valid);
 const original=await originalHashes();
 await start(copy);await ready();await daily(6);await verify('备份还原后','restored');
 check('旧包一次冲突，新包两次冲突与两次明确保存，备份还原未改动原库',
  same(writes.map(w=>[w.who,w.revision]),[['peer',1],['editor',1],['peer',2],['editor',2],['editor',3],
   ['peer',4],['editor',4],['editor',5]])&&writes.every(w=>w.url===schedule)&&same(original,await originalHashes())&&!errors.length);
 return {reads,writes};
}
verifyRestore('daily-merge',exercise,...process.argv.slice(2,5)).catch(error=>{console.error(error);process.exitCode=1;});
