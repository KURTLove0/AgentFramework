/* Offline upgrade exercise. Supply candidate wheel, local dependency
   wheelhouse, and the preceding wheel without daily drafts. */
'use strict';
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
 const endpoint='/api/workspace-schedule',reads=[],writes=[];
 const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
 const request=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
 const stored=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('daily-draft:v1:'))
   .map(k=>JSON.parse(sessionStorage.getItem(k)).record));
 const daily=async ver=>{
  await page.evaluate(()=>navigate('daily'));
  await page.waitForFunction(v=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===v,ver);
  await at('#daily-settings').waitFor();
 };
 const leave=async()=>{await page.goto('about:blank');await stop();};
 const boot=async(folder,ver)=>{await start(folder);await ready();await daily(ver);};
 const install=async(action,ver)=>{await leave();action();await boot(data,ver);};
 const {definition}=await request('/api/agent-definition-default?domain=change-assessment@2.0.0');
 const agent=await request('/api/agents',{name:'交接审核员',description:'核实交接材料',runtime:'mock',model:'',
  options:{},prompt:'核对当日收货记录。',skills:[],mcp_servers:[],revision:0,definition});
 const task={agent_id:agent.id,agent_revision:agent.revision,grant:false,consent:false,mcp_consent:false,
  weekdays:[1,2,3,4,5,6,7],date_overrides:{}};
 const timezone=[15,16,17].includes(new Date().getUTCHours())?'UTC':'Asia/Shanghai';
 const first=await request(endpoint,{revision:0,enabled:false,auto_start:false,daily_time:'09:15',timezone,tasks:[
  {...task,change_id:'delivery009',goal:'核对早班签收数量'},
  {...task,execution_mode:'conversation',change_id:'night',goal:'整理夜班交接材料'}
 ]});
 const plan=await request('/api/daily-plans/generate',{});
 const day=(await request(endpoint)).upcoming[3].day;
 const verify=async(label,expected,copies)=>{
  const {settings,plans}=await request(endpoint),runs=(await request('/api/runs')).counts.total;
  const count=(await stored()).length;
  reads.push({label,settings,plan:plans[0]?.id,planRevision:plans[0]?.schedule_revision,runs,copies:count});
  check(label+'设置与预期一致，原计划仍为 v1，没有生成或派发新任务',
    same(settings,expected)&&same(plans,[plan])&&plan.schedule_revision===1&&runs===0&&count===copies);
 };
 page.on('request',r=>{
  const url=new URL(r.url()).pathname;
  if(url.startsWith('/api/')&&r.method()!=='GET')writes.push({url,revision:r.postDataJSON()?.revision});
 });
 const localGoal='核对早班到货记录 📋\n保留 <交接单> & 经手人';
 const dialog=at('#operations-dialog'),goal=at('#daily-goal-0'),keep=at('#daily-draft-keep');
 const grant=at('[data-daily-task="0"] [data-task-field=grant]'),resume=at('#daily-drafts [data-daily-resume]');
 await daily(1);await at('#daily-settings').click();await goal.waitFor();
 check('旧版能读取两项设置，编辑器没有暂存入口',await goal.inputValue()===first.tasks[0].goal&&!await keep.count());
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
 await install(upgrade,1);await verify('首次升级后',first,0);
 await at('#daily-settings').click();await goal.fill(localGoal);await grant.check();await keep.click();
 await dialog.waitFor({state:'hidden'});await resume.waitFor();
 const draft=await stored();
 check('暂存仅保留在本页，服务端未收到授权或设置提交',
  draft.length===1&&draft[0].draft.tasks[0].goal===localGoal&&draft[0].draft.tasks[0].grant&&!writes.length);
 await verify('暂存后',first,1);
 await capture('draft-kept');
 await install(rollback,1);await verify('回退到旧包后',first,1);
 check('旧包未读取或改动新版草稿',!await resume.count()&&same(await stored(),draft));
 const second=await request(endpoint,{...first,daily_time:'14:20',tasks:[
  first.tasks[0],{...first.tasks[1],goal:'夜班汇总入库数量',date_overrides:{[day]:false}}
 ]});
 check('旧包能保存独立的时间、目标与日期修改，原标签页的副本保持原样',
  second.revision===2&&second.tasks[1].date_overrides[day]===false&&same(await stored(),draft)&&writes.length===1);
 await install(upgrade,2);await verify('再次升级后',second,1);
 await resume.click();await at('#daily-merge').waitFor();
 const apply=at('#daily-merge-apply'),save=at('#operations-form [type=submit]');
 check('升级后重新读取 v2，未发生冲突的修改无需选择，核对前不能保存',
  !await at('[data-merge-choice]').count()&&await apply.isEnabled()&&await save.isDisabled()&&writes.length===1);
 await capture('after-upgrade-review');await apply.click();await at('#daily-merge-result').waitFor();
 const input={...second,tasks:[{...second.tasks[0],goal:localGoal},second.tasks[1]]};
 const merged=await stored();
 check('应用到草稿后带入 v2 的时间与夜班日期，未继承暂存的写入授权',
  await goal.inputValue()===localGoal&&await at('#schedule-time').inputValue()==='14:20'&&
  !await grant.isChecked()&&merged.length===1&&same(merged[0].base,second)&&same(merged[0].draft,input));
 await verify('合并后尚未保存时',second,1);
 await capture('restored-input');
 await save.click();await dialog.waitFor({state:'hidden'});
 await page.waitForFunction(()=>!state.operationSettingsFeedback?.refreshing);
 const third={...input,revision:3};
 check('保存后只提交一次合并结果，移除本页副本',
  same(writes,[{url:endpoint,revision:1},{url:endpoint,revision:2}])&&await resume.isHidden());
 await verify('明确保存后',third,0);
 await leave();await boot(data,3);await verify('原服务重启后',third,0);
 await leave();
 const backup=cli('--data-dir',data,'backup',archive),verified=cli('verify-backup',archive);
 const restored=cli('restore-backup',archive,copy);
 check('离线校验通过后还原到独立目录',backup.valid&&verified.valid&&restored.valid);
 const hashes=await originalHashes();
 await boot(copy,3);await verify('备份还原后',third,0);
 await at('#daily-week-toggle').click();
 await at('button[data-week-day="'+day+'"]').click();
 await at('#daily-week-details').scrollIntoViewIfNeeded();
 check('还原后按日期只剩早班，未提交权限、未重建草稿，也未修改原数据库',
  same((await request(endpoint)).upcoming.find(row=>row.day===day).template_numbers,[1])&&
  (await at('#daily-week-details').textContent()).includes(localGoal)&&
  await resume.isHidden()&&writes.length===2&&same(await originalHashes(),hashes));
 await capture('restored-week');
 return {reads,writes};
}
verifyRestore('daily-draft',exercise,...process.argv.slice(2,5)).catch(error=>{console.error(error);process.exitCode=1;});
