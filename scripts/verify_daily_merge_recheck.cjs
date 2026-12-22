'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-merge-recheck',async({page,at,check,active,settle,capture})=>{
  const schedule='/api/workspace-schedule',catalog='/api/agents?view=catalog';
  const peer=await page.context().newPage(),errors=[];
  peer.on('pageerror',error=>errors.push(error.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  await page.bringToFront();
  const {base,profile}=await peer.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
    const profile={name:'凭证审核员',description:'复核签收信息',runtime:'mock',options:{},model:'',
      prompt:'检查到货凭证。',skills:[],mcp_servers:[],definition,revision:0};
    const first=await api('/api/agents',{...profile,name:'配送核对员'});
    const second=await api('/api/agents',profile);
    const item={agent_id:first.id,agent_revision:1,change_id:'check-shipments',goal:'检查发货情况',
      grant:false,consent:false,mcp_consent:false,weekdays:[1,2,3],date_overrides:{},execution_mode:'conversation'};
    const base=await api(path,{revision:0,enabled:false,auto_start:false,timezone:'UTC',daily_time:'11:00',
      tasks:[item,{...item,agent_id:second.id,change_id:'check-receipts',goal:'检查签收凭证',mcp_consent:true}]});
    return {base,profile};
  },schedule);
  const read=()=>peer.evaluate(path=>api(path),schedule);
  const write=settings=>peer.evaluate(({path,settings})=>api(path,settings),{path:schedule,settings});
  const total=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const originalRuns=await total();
  await page.evaluate(()=>navigate('daily'));
  await page.waitForFunction(()=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===1);
  const writes=[];
  page.on('request',request=>{
    if(request.method()==='POST'&&new URL(request.url()).pathname===schedule)writes.push(request.postDataJSON());
  });
  const dialog=at('#operations-dialog'),save=at('#operations-form [type=submit]'),verify=at('#operations-check');
  const current=at('#operations-current'),merge=at('#daily-merge'),apply=at('#daily-merge-apply');
  const first=merge.locator('[data-merge-kind=task][data-merge-number="1"]');
  const local=first.locator('[data-merge-choice=local]'),remote=first.locator('[data-merge-choice=remote]');
  const goal=at('#daily-goal-0'),friday=at('#daily-weekday-0-5');
  const conflict=async()=>{
    const response=page.waitForResponse(r=>r.url().endsWith(schedule)&&r.request().method()==='POST');
    await save.click();
    await verify.waitFor();
    await verify.click();
    await merge.waitFor();
    await page.waitForFunction(()=>!operationSettingsSession.busy);
    return (await response).status()===409;
  };
  const applied=async()=>{
    await apply.press('Enter');
    await current.waitFor({state:'hidden'});
    await page.waitForFunction(()=>!operationSettingsSession.busy&&!$('#daily-goal-0').disabled);
    await settle();
  };
  const draft='本页核对物流进度\n保留 <到货单> & 签收人';
  const frozen=async()=>await save.isDisabled()&&await goal.isDisabled()&&await goal.inputValue()===draft&&
    await friday.isChecked()&&writes.length===1;
  // Polling can hit both paths independently. Fail the read until the editor
  // identifies the failed recheck and lets the user retry their choice.
  const failApply=async path=>{
    const route='**'+path;
    let failed=0;
    await page.route(route,r=>{
      if(r.request().method()!=='GET')return r.continue();
      failed++;
      return r.fulfill({status:503,json:{error:'暂时无法读取'}});
    });
    await apply.press('Enter');
    await page.waitForFunction(()=>!operationSettingsSession.busy&&$('#operations-error').textContent.includes('核对未完成'));
    await page.unroute(route);
    return failed>0&&await active()==='operations-error'&&await frozen()&&await apply.isEnabled()&&
      await local.getAttribute('aria-pressed')==='true'&&await remote.getAttribute('aria-pressed')==='false';
  };
  await at('#daily-settings').click();
  await goal.fill(draft);
  await friday.check();
  const v2=await write({...base,daily_time:'12:15',tasks:[{...base.tasks[0],goal:'另一窗口第一次核对'},base.tasks[1]]});
  // Simulate a completed background read while the original draft is open.
  await page.evaluate(async()=>{await loadOperations({force:true});render();});
  check('后台读取 v2 后仍按打开时的 v1 保存，冲突后保留本页输入并等待选择',
    await conflict()&&writes[0].revision===1&&await frozen()&&await apply.isDisabled()&&await local.isVisible());
  await local.press('Enter');
  check('确认使用本页模板只更新选择，不写入或解锁上方草稿',
    await local.getAttribute('aria-pressed')==='true'&&await apply.isEnabled()&&await frozen()&&same((await read()).settings,v2));
  check('应用时计划读取失败，焦点回到错误说明，原选择可直接重试',await failApply(schedule));
  await capture('merge-schedule-read-failed');

  const v3=await write({...v2,tasks:[{...v2.tasks[0],goal:'另一窗口再次核对签收人'},
    {...v2.tasks[1],weekdays:[2,4],date_overrides:{'2099-01-06':false}}]});
  await apply.press('Enter');
  await page.waitForFunction(text=>!operationSettingsSession.busy&&$('#daily-merge')?.textContent.includes(text),v3.tasks[0].goal);
  check('应用前发现 v3，更换对照内容，旧选择失效，不能静默沿用 v2 的决定',
    await apply.isDisabled()&&await local.getAttribute('aria-pressed')==='false'&&
    await remote.getAttribute('aria-pressed')==='false'&&await frozen()&&same((await read()).settings,v3));
  await capture('merge-stale-choice');
  await local.press('Enter');
  check('计划核对成功但智能体读取失败，仍保留 v3 的选择和输入',await failApply(catalog));
  await applied();
  check('重试成功只回到编辑，保留本页目标和星期并带入另一窗口的时间与日期',
    await goal.inputValue()===draft&&await friday.isChecked()&&await at('#schedule-time').inputValue()==='12:15'&&
    await at('#daily-weekday-1-4').isChecked()&&!await at('#daily-weekday-1-1').isChecked()&&
    await page.evaluate(()=>state.dailyTaskDraft[1].date_overrides['2099-01-06']===false)&&
    writes.length===1&&same((await read()).settings,v3));
  await page.keyboard.press('Escape');
  await at('#confirm-dialog').waitFor();
  await at('#confirm-dialog [data-close]').first().click();
  check('放弃确认可取消，继续编辑应用后的草稿',await dialog.isVisible()&&await goal.inputValue()===draft&&await friday.isChecked());

  // The first merge must become the new baseline. If v1 or the merged draft
  // is kept instead, the next check will either lose local work or manufacture
  // a second conflict for timing and dates that only the peer changed.
  const latest=draft+'，请同时核对件数';
  await goal.fill(latest);
  const v4=await write({...v3,daily_time:'16:35',tasks:[v3.tasks[0],
    {...v3.tasks[1],date_overrides:{...v3.tasks[1].date_overrides,'2099-01-07':true}}]});
  check('继续编辑后以 v3 保存，v4 中仅另一窗口修改的时间和日期无需重复选择',
    await conflict()&&writes.length===2&&writes[1].revision===3&&writes[1].tasks[0].goal===latest&&
    same(writes[1].tasks[1],v3.tasks[1])&&await apply.isEnabled()&&!await merge.locator('[data-merge-choice]').count());
  const upgraded=await peer.evaluate(({id,profile})=>api('/api/agents/'+id,{...profile,revision:1,
    prompt:'核对签收人与发货记录。',definition:{...profile.definition,native_read_refs:['change.read@1.0.0']}}),
    {id:v4.tasks[1].agent_id,profile});
  await applied();
  const picker=at('#daily-agent-1-picker'),selection=at('#daily-agent-1');
  check('应用前重新读取智能体，将焦点放在失效的第 2 项，不自动替换固定版本',
    upgraded.revision===2&&await active()==='daily-agent-1-picker'&&await selection.inputValue()===''&&
    (await at('#daily-pin-1').innerText()).includes('v2')&&await goal.inputValue()===latest&&
    await at('#schedule-time').inputValue()==='16:35'&&writes.length===2);
  await capture('merge-stale-pin');
  await save.click();
  await settle();
  check('未重选版本不能保存，仍停留在原模板且服务端为 v4',
    await active()==='daily-agent-1-picker'&&writes.length===2&&same((await read()).settings,v4));
  await picker.click();
  await at('#daily-agent-1-options [role=option][aria-disabled=false]').filter({hasText:'凭证审核员 · v2'}).click();
  const consent=at('[data-daily-task="1"] [data-task-field=mcp_consent]');
  check('改选 v2 后不继承旧读取授权',await consent.isVisible()&&!await consent.isChecked());
  await save.click();
  await settle();
  check('缺少重新授权时不写入',writes.length===2&&await consent.getAttribute('aria-invalid')==='true');
  await consent.check();
  await save.click();
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>state.operationSettingsFeedback?.revision===5&&!state.operationSettingsFeedback.refreshing);
  const expected={...v4,tasks:[{...v4.tasks[0],goal:latest,weekdays:[1,2,3,5]},{...v4.tasks[1],agent_revision:2}]};
  const saved=await read();
  check('两次冲突后只提交一次最终修改，v5 的目标、星期、日期、配置和授权逐项一致',
    writes.length===3&&same(writes[2],expected)&&same(saved.settings,{...expected,revision:5}));
  check('全程未创建计划或运行，另一窗口没有未捕获异常',!saved.plans.length&&await total()===originalRuns&&!errors.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
