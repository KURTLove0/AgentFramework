/* Candidate wheel, offline wheelhouse, previous wheel. The original plan
   and a pending task are created by the previous installation. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
 const reads=[],writes=[],samples=[];
 const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
 const send=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
 const count=async()=>(await read('/api/runs')).counts.total;
 const leave=async()=>{await page.goto('about:blank');await stop();};
 const change=async install=>{await leave();install();await start(data);await ready();};
 const capture=label=>page.screenshot({path:path.join(output,label+'.png')});
 page.on('request',r=>{
  const name=new URL(r.url()).pathname;
  if(name.startsWith('/api/')&&r.method()!=='GET')writes.push(name);
 });
 const {definition}=await read('/api/agent-definition-default?domain=general-assistant@1.0.0');
 const agent=await send('/api/agents',{name:'到货核验助手',description:'核查原始凭证',runtime:'mock',model:'',
  prompt:'逐条对照签收凭证。',options:{},skills:[],mcp_servers:[],revision:0,definition});
 const goals=['南区收货 📋\n请保留 <交接单> & 经办人。\n核实门店实收数量。','北区待办，核对异常运单。'];
 const tasks=goals.map((goal,i)=>({agent_id:agent.id,agent_revision:agent.revision,goal,change_id:'delivery-'+i,
  grant:false,consent:true,mcp_consent:true,execution_mode:'conversation'}));
 const pending=(await send('/api/runs',{...tasks[1],execution_mode:'direct',start:false})).run;
 const schedule='/api/workspace-schedule',generate='/api/daily-plans/generate';
 const hour=new Date().getUTCHours(),timezone=hour>=15&&hour<=17?'UTC':'Asia/Shanghai';
 await send(schedule,{revision:0,enabled:false,timezone,daily_time:'09:00',auto_start:false,tasks});
 const plan=await send(generate,{}),endpoint='/api/daily-plans/'+plan.id;
 const preview=endpoint+'/preview',dispatch=endpoint+'/dispatch';
 const view=async()=>{
  await page.evaluate(id=>navigate('daily',id),plan.id);
  await at('#daily-plan-'+plan.id).waitFor();
  await page.waitForFunction(()=>state.connected&&!state.busy);
 };
 const entry=at('.operations-footer [data-daily-preview]'),button=at('#daily-dispatch-'+plan.id);
 const dialog=at('#daily-preview-dialog'),submit=at('#daily-preview-submit');
 const row=i=>dialog.locator('[data-preview-item="'+plan.items[i].id+'"]');
 await view();
 check('旧包生成手动计划，首项待派发，第二项保留同目标待办编号',
  !await entry.count()&&plan.schedule_revision===1&&agent.revision===1&&pending.status==='CREATED'&&
  same(plan.items.map(i=>i.status),['READY','SKIPPED'])&&plan.items[1].existing_run_id===pending.run_id&&
  same(await read(endpoint),plan)&&await count()===1);
 await capture('previous-plan');

 const open=async(label,trigger,expected)=>{
  const before=writes.length;
  const [response]=await Promise.all([
   page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname===preview),trigger.press('Enter')
  ]);
  const result=await response.json();
  await row(1).waitFor();
  const actions=await dialog.locator('[data-preview-item]').evaluateAll(nodes=>nodes.map(n=>n.dataset.previewAction));
  reads.push({label,plan:result.id,revision:result.schedule_revision,preview_id:result.preview_id,actions,
   runs:result.items.map(item=>item.run_id)});
  check(label+'按原顺序核对旧计划目标、版本和原待办，不写入',
   response.ok()&&result.id===plan.id&&result.schedule_revision===1&&result.preview_id&&same(actions,expected)&&
   same(result.items.map(i=>[i.id,i.agent_id,i.agent_revision,i.goal,i.action]),
    plan.items.map((item,i)=>[item.id,agent.id,1,goals[i],expected[i]]))&&
   result.items[1].run_id===pending.run_id&&await row(1).locator('a').getAttribute('href')==='#/workbench/'+pending.run_id&&
   writes.length===before);
  return result;
 };
 await change(upgrade);await view();
 await at('[data-daily-search]').fill('北区待办');
 const range=await open('升级后',button,['CREATE','DUPLICATE']);
 await row(0).locator('details>summary').press('Enter');
 check('只显示旧待办时点派发，先标明隐藏的首项并可阅读完整原文',
  await at('[data-daily-item]').count()===1&&await row(0).getAttribute('data-preview-hidden')==='true'&&
  await row(0).locator('details [role="region"]').textContent()===goals[0]&&await submit.isVisible()&&
  await submit.isEnabled()&&same(await read(endpoint),plan)&&await count()===1);
 await capture('upgraded-preview');
 const sequence=[];
 const observe=r=>{
  const name=new URL(r.url()).pathname;
  if(name===preview||name===dispatch)sequence.push([r.method(),name,r.postData()?r.postDataJSON():null]);
 };
 page.on('request',observe);
 await submit.press('Enter');
 await page.waitForFunction(()=>state.dailyActionFeedback?.kind==='dispatch'&&
  state.dailyActionFeedback.phase==='confirmed'&&!state.dailyActionFeedback.reading&&!state.dailyActionFeedback.error);
 page.off('request',observe);
 const saved=await read(endpoint),created=saved.items[0].run_id;
 check('确认先重查整份计划，再携带当前核对编号与旧计划版本提交一次',
  same(sequence,[['GET',preview,null],['POST',dispatch,{schedule_revision:1,preview_id:range.preview_id}]])&&
  !await dialog.isVisible()&&saved.dispatch?.state==='COMPLETE'&&saved.schedule_revision===1);
 check('只创建首项，旧待办没有重建，两项都未自动启动',
  created&&created!==pending.run_id&&saved.items[0].status==='DISPATCHED'&&saved.items[0].run_status==='CREATED'&&
  same(saved.items[1],plan.items[1])&&(await read('/api/runs/'+pending.run_id)).run.status==='CREATED'&&await count()===2);
 const verifyTask=async label=>{
  const run=(await read('/api/runs/'+created)).run;
  const profile=run.snapshot.agent_profile;
  samples.push({label,run:run.run_id,status:run.status,agent:profile.id,revision:profile.revision});
  check(label+'首项保留完整原目标与智能体快照，任务总数不变',
   run.run_id===created&&run.task.goal===goals[0]&&run.status==='CREATED'&&profile.id===agent.id&&
   profile.revision===1&&profile.prompt===agent.prompt&&await count()===2);
 };
 const review=async label=>{
  const before=writes.length;
  const result=await open(label,entry,['EXISTING','DUPLICATE']);
  check(label+'已派发窗口只能查看原任务，不提供再次提交',
   (await entry.innerText()).includes('核对已派发任务')&&await submit.isHidden()&&result.items[0].run_id===created&&
   await row(0).locator('a').getAttribute('href')==='#/workbench/'+created);
  await capture(label);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  await verifyTask(label);
  check(label+'退出回到核对按钮，派发记录与待办关联不变',
   await entry.evaluate(e=>e===document.activeElement)&&same(await read(endpoint),saved)&&writes.length===before);
 };
 await review('派发后');
 await change(rollback);await view();
 const link=at('#daily-link-'+plan.id+'-'+plan.items[0].id);
 check('回退旧包仍显示已派发任务，沿用相同的任务链接',
  !await entry.count()&&await link.getAttribute('href')==='#/workbench/'+created&&same(await read(endpoint),saved));
 await link.press('Enter');
 await page.waitForFunction(id=>state.view==='workbench'&&state.detail?.run?.run_id===id&&!state.busy,created);
 await verifyTask('回退打开后');
 await capture('rollback-task');
 await change(upgrade);await view();await review('再次升级');
 await leave();
 const backup=cli('--data-dir',data,'backup',archive);
 const verified=cli('verify-backup',archive),restored=cli('restore-backup',archive,copy);
 check('将已派发计划备份并验证还原到独立目录',backup.valid&&verified.valid&&restored.valid);
 const original=await originalHashes();
 await start(copy);await ready();await view();await review('还原后');
 check('除四次准备写入与一次明确确认外，无额外提交，恢复演练未改动原库',
  same(writes,['/api/agents','/api/runs',schedule,generate,dispatch])&&same(original,await originalHashes()));
 return {reads,writes,samples,sequence};
}
verifyRestore('daily-preview',exercise,...process.argv.slice(2,5)).catch(error=>{console.error(error);process.exitCode=1;});
