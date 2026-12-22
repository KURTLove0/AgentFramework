/* Arguments: candidate wheel, offline dependency wheelhouse, previous wheel.
   Use the original installed service to create the blocked plan. Only the
   candidate's visible editor may change the pin and regenerate the plan. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
  const writes=[],reads=[],sequence=[];
  const agents='/api/agents',schedule='/api/workspace-schedule',generate='/api/daily-plans/generate';
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const send=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
  const count=async()=>(await read('/api/runs')).counts.total;
  const leave=async()=>{await page.goto('about:blank');await stop();};
  const change=async install=>{await leave();install();await start(data);await ready();};
  const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
  page.on('request',request=>{
    const name=new URL(request.url()).pathname;
    if(name.startsWith('/api/')&&request.method()!=='GET'){
      writes.push(name);
      if(name===schedule||name===generate)sequence.push({path:name,body:request.postDataJSON()});
    }
  });

  const {definition}=await read('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const profile={name:'签收审核员',description:'复核签收单',runtime:'mock',model:'',options:{},
    prompt:'核对签收情况。',skills:[],mcp_servers:[],revision:0,definition};
  const stable=await send(agents,{...profile,name:'在途查询员'});
  const old=await send(agents,profile),agentPath=agents+'/'+old.id;
  const hour=new Date().getUTCHours(),timezone=hour>=15&&hour<=17?'UTC':'Asia/Shanghai';
  const day=new Date().toLocaleDateString('sv-SE',{timeZone:timezone});
  const weekday=new Date(day+'T00:00:00Z').getUTCDay()||7;
  const task=(agent,goal,number)=>({agent_id:agent.id,agent_revision:agent.revision,goal,
    change_id:'repair-'+number,execution_mode:'conversation',grant:false,consent:true,mcp_consent:true,
    weekdays:[1,2,3,4,5,6,7],date_overrides:{}});
  const goal='西区签收复核 📋\n请保留 <原始交接单> & 负责人。';
  const tasks=[
    task(stable,'收集运输进度。',1),
    {...task(stable,'今天跳过的模板。',2),date_overrides:{[day]:false}},
    {...task(old,goal,3),weekdays:[weekday%7+1],date_overrides:{[day]:true}}
  ];
  const initial=await send(schedule,{enabled:false,auto_start:false,timezone,daily_time:'09:10',revision:0,tasks});
  const fresh=await send(agentPath,{...profile,revision:old.revision,prompt:'核对签收情况和负责人。'});
  const plan=await send(generate,{}),detail='/api/daily-plans/'+plan.id;
  const row=at('[data-daily-item="daily-task-3"]');
  const repair=row.locator('[data-daily-repair="daily-task-3"]');
  const view=async()=>{
    await page.evaluate(()=>navigate('daily'));
    await at('#daily-plan-'+plan.id).waitFor();
    await page.waitForFunction(()=>state.view==='daily'&&state.connected&&!state.busy);
  };
  const preparation=[agents,agents,schedule,agentPath,generate];
  await view();
  check('旧包保存 v1 模板，更新同一智能体到 v2 后第 3 项受阻',
    old.revision===1&&fresh.id===old.id&&fresh.revision===2&&plan.day===day&&initial.revision===1&&
    same(initial.tasks,tasks)&&same(plan.items.map(i=>[i.id,i.status]),[['daily-task-1','READY'],['daily-task-3','BLOCKED']])&&
    plan.items[1].task.agent_revision===1&&plan.items[1].task.goal===goal&&plan.items[1].reason.includes('版本')&&
    !await repair.count()&&await row.isVisible()&&same(writes,preparation)&&await count()===0);
  await row.scrollIntoViewIfNeeded();
  await capture('previous-blocked');

  await change(upgrade);
  await view();
  check('升级保留原计划、日期调整及旧版本授权，受阻行出现修正入口',
    same(await read(detail),plan)&&same((await read(schedule)).settings,initial)&&await repair.isVisible()&&
    same(plan.date_adjustments,{included:[3],excluded:[2]})&&same(writes,preparation));
  await repair.focus();
  await capture('upgraded-blocked');
  await repair.press('Enter');
  const picker=at('#daily-agent-2-picker'),select=at('#daily-agent-2');
  await page.waitForFunction(()=>document.activeElement.id==='daily-agent-2-picker');
  check('定位到第 3 个原模板，保留原目标，尚未采用当前版本',
    await select.inputValue()===''&&await at('#daily-goal-2').inputValue()===goal&&
    (await at('#daily-pin-2').innerText()).includes('v2')&&same(writes,preparation));
  await picker.press('Enter');
  const option=at('#daily-agent-2-options [role="option"][aria-disabled="false"]').filter({hasText:'签收审核员 · v2'});
  await option.waitFor();
  await capture('upgraded-picker');
  await option.click();
  const corrected=structuredClone(initial);
  corrected.revision=2;
  Object.assign(corrected.tasks[2],{agent_revision:2,consent:false,mcp_consent:false});
  check('重选同一智能体的 v2 仅清除本条旧授权，其他模板和星期保持原样',
    await select.inputValue()===old.id&&await select.evaluate(node=>node.selectedOptions[0].dataset.revision==='2')&&
    same(await page.evaluate(()=>state.dailyTaskDraft),corrected.tasks)&&same(writes,preparation));
  await at('#operations-form [type="submit"]').click();
  await at('#operations-dialog').waitFor({state:'hidden'});
  await page.waitForFunction(()=>state.operationSettingsFeedback?.revision===2&&!state.operationSettingsFeedback.refreshing);
  const updated=await read(schedule);
  check('明确保存只更新设置一次，未改变原计划或派发',
    same(updated.settings,corrected)&&same(updated.plans[0],plan)&&same(writes,[...preparation,schedule])&&
    same(sequence.at(-1).body,{...corrected,revision:1})&&await count()===0);
  await at('#daily-generate').click();
  await page.waitForFunction(()=>state.dailyActionFeedback?.kind==='generate'&&state.dailyActionFeedback.phase==='confirmed'&&
    !state.dailyActionFeedback.reading&&state.dailyOperations?.plans[0]?.schedule_revision===2);
  const regenerated=await read(detail);
  const expectedWrites=[...preparation,schedule,generate];
  check('手动重新生成一次，第 2 项仍跳过，第 3 项按原日期恢复待派发',
    same(writes,expectedWrites)&&regenerated.id===plan.id&&regenerated.day===day&&regenerated.schedule_revision===2&&
    same(regenerated.date_adjustments,plan.date_adjustments)&&
    same(regenerated.items.map(i=>[i.id,i.status,i.task.agent_revision]),[['daily-task-1','READY',1],['daily-task-3','READY',2]]));

  const verify=async(label,image)=>{
    const overview=await read(schedule),current=await read(detail),agent=await read(agentPath);
    const template=overview.settings.tasks[2],item=current.items[1];
    const runs=await count();
    reads.push({label,plan:current.id,day:current.day,schedule_revision:current.schedule_revision,
      template,adjustments:current.date_adjustments,status:item.status,runs});
    check(label+'保留修正后的设置、完整目标、星期、指定日期和授权状态',
      same(overview.settings,corrected)&&template.goal===goal&&template.agent_id===old.id&&
      template.agent_revision===2&&!template.grant&&!template.consent&&!template.mcp_consent&&
      agent.id===old.id&&agent.revision===2&&agent.prompt===fresh.prompt);
    check(label+'读取同一计划，页面显示固定 v2，未创建或启动任务',
      same(current,regenerated)&&same(overview.plans[0],regenerated)&&item.task.goal===goal&&
      item.task.agent_id===old.id&&!item.task.consent&&!item.task.mcp_consent&&!item.task.grant&&
      !current.dispatch&&current.items.every(i=>!i.run_id)&&runs===0&&same(writes,expectedWrites)&&
      (await row.innerText()).includes('固定 v2')&&!await repair.count()&&!await row.locator('.operations-reason').count());
    await row.scrollIntoViewIfNeeded();
    await capture(image);
  };
  await verify('修正后','regenerated');
  await change(rollback);await view();await verify('回退旧包后','rollback-plan');
  await change(upgrade);await view();await verify('再次升级后','reinstalled-plan');
  await leave();
  const backup=cli('--data-dir',data,'backup',archive);
  const verified=cli('verify-backup',archive),restored=cli('restore-backup',archive,copy);
  check('备份经校验后还原到独立目录',backup.valid&&verified.valid&&restored.valid);
  const original=await originalHashes();
  await start(copy);await ready();await view();await verify('备份还原后','restored-plan');
  check('全程仅有五次准备写入、一次设置保存和一次明确重新生成，恢复演练未改动原库',
    same(writes,expectedWrites)&&same(original,await originalHashes()));
  return {reads,writes,sequence};
}
verifyRestore('daily-repair',exercise,...process.argv.slice(2,5)).catch(error=>{console.error(error);process.exitCode=1;});
