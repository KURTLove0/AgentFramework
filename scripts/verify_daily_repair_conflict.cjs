'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-repair-conflict',async({page,at,check,active,settle,capture})=>{
  const schedule='/api/workspace-schedule';
  const {profile,agent,settings}=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
    const profile={name:'签收清单审核员',description:'审核凭据',runtime:'mock',options:{},model:'',
      prompt:'核对发货清单。',skills:[],mcp_servers:[],definition,revision:0};
    const stable=await api('/api/agents',{...profile,name:'日常收货员'});
    const agent=await api('/api/agents',profile);
    const template={change_id:'daily-repair-a',goal:'复查收货原因',agent_id:stable.id,agent_revision:1,
      consent:false,mcp_consent:false,grant:false,weekdays:[1,2,3],date_overrides:{},execution_mode:'conversation'};
    const settings=await api(path,{revision:0,enabled:false,auto_start:false,timezone:'UTC',daily_time:'11:00',
      tasks:[template,{...template,change_id:'daily-repair-b',agent_id:agent.id,goal:'检查货物明细',consent:true,mcp_consent:true},
        {change_id:'delivery013',agent_id:agent.id,agent_revision:1,goal:'核对变更',grant:true,
          consent:true,mcp_consent:true,weekdays:[4],date_overrides:{}}]});
    navigate('daily');
    return {profile,agent,settings};
  },schedule);
  await page.waitForFunction(()=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===1);
  const read=()=>page.evaluate(path=>api(path),schedule);
  const writes=[];
  page.on('request',request=>{
    if(request.method()!=='GET'&&new URL(request.url()).pathname===schedule)writes.push(request.postDataJSON());
  });
  const dialog=at('#operations-dialog'),save=at('#operations-form [type=submit]'),verify=at('#operations-check');
  const picker=i=>at('#daily-agent-'+i+'-picker'),goal=i=>at('#daily-goal-'+i);
  const permission=(i,key)=>at('[data-daily-task="'+i+'"] [data-task-field="'+key+'"]');
  const choose=async(i,v)=>{
    await picker(i).click();
    await at('#daily-agent-'+i+'-options [role=option][aria-disabled=false]').filter({hasText:'签收清单审核员 · v'+v}).click();
    await settle();
  };
  await at('#daily-settings').click();
  const edited='保留这个未保存的目标\n第二行含 <材料> & 新的截止时间';
  await goal(0).fill(edited);
  await at('#daily-weekday-1-5').check();
  await settle();
  const previousRevision=await page.evaluate(({agent,profile})=>api('/api/agents/'+agent.id,
    {...profile,revision:1,prompt:'补充核实签收人。',definition:{...profile.definition,native_read_refs:['change.read@1.0.0']}}),
    {agent,profile});
  const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(schedule));
  await save.click();
  await verify.waitFor();
  check('打开后另页升级智能体，旧版本写入被拒绝并标出第 2 项',
    (await response).status()===409&&previousRevision.revision===2&&
    (await at('#operations-error').innerText()).includes('任务 2')&&writes.length===1&&same((await read()).settings,settings));
  check('冲突期间冻结草稿并保留两种模板的原授权',
    await goal(0).isDisabled()&&await save.isDisabled()&&writes[0].tasks[2].grant&&
    writes[0].tasks[0].consent===false&&writes[0].tasks[0].mcp_consent===false);

  // Fail the catalog read on a manual verification only. Background polling can
  // fetch the same URL independently, so keep the fault active until observed.
  const catalog='**/api/agents?view=catalog';
  await page.route(catalog,r=>r.fulfill({status:503,json:{error:'目录读取失败'}}));
  await verify.click();
  await page.waitForFunction(()=>!operationSettingsSession.busy&&$('#operations-error').textContent.includes('核对未完成'));
  await page.unroute(catalog);
  check('目录读取失败时仍能重试核对，不放开保存或丢掉输入',
    await save.isDisabled()&&await verify.isEnabled()&&await goal(0).inputValue()===edited&&writes.length===1);
  await verify.click();
  await page.waitForFunction(()=>!operationSettingsSession.busy&&document.activeElement.id==='daily-agent-1-picker');
  await settle();
  check('计划版本未变时刷新智能体选项，直接定位首个失效版本',
    await active()==='daily-agent-1-picker'&&await at('#daily-pin-1').isVisible()&&
    (await at('#daily-pin-1').innerText()).includes('v2')&&await at('#daily-agent-1').inputValue()==='');
  check('同一窗口可继续编辑，之前修改的目标和星期都保留',
    !await goal(0).isDisabled()&&await goal(0).inputValue()===edited&&await at('#daily-weekday-1-5').isChecked()&&
    !await verify.isVisible()&&writes.length===1);
  await capture('conflict-updated-options');
  await choose(1,2);
  check('选择 v2 后会话模板不沿用旧读取许可，不影响另一个待修正模板',
    !await permission(1,'mcp_consent').isChecked()&&await at('#daily-agent-2').inputValue()===''&&
    await page.evaluate(()=>state.dailyTaskDraft[2].grant&&state.dailyTaskDraft[1].consent===false));
  await choose(2,2);
  check('业务模板不再沿用写入和读取许可',
    !await permission(2,'grant').isChecked()&&!await permission(2,'mcp_consent').isChecked());
  await save.click();
  await settle();
  check('未确认新增的受控读取时，只在本地提示，阻止保存',
    writes.length===1&&await permission(1,'mcp_consent').getAttribute('aria-invalid')==='true');
  await permission(1,'mcp_consent').check();
  await permission(2,'mcp_consent').check();
  await permission(2,'grant').check();
  await goal(2).fill('核对变更与交接清单');
  check('修改业务目标后撤销该条全部授权，其他行的读取许可仍在',
    !await permission(2,'grant').isChecked()&&!await permission(2,'mcp_consent').isChecked()&&
    await permission(1,'mcp_consent').isChecked());
  await permission(2,'mcp_consent').check();
  await capture('permissions-rechecked');
  await save.click();
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>!state.operationSettingsFeedback?.refreshing);
  const {settings:current,plans}=await read();
  const expected=structuredClone(settings);
  expected.revision=2;
  expected.tasks[0].goal=edited;
  expected.tasks[1].weekdays.push(5);
  for(const item of expected.tasks.slice(1))Object.assign(item,{agent_revision:2,consent:false,mcp_consent:true,grant:false});
  expected.tasks[2].goal='核对变更与交接清单';
  check('两次保存仅第二次写入，最终内容和用户勾选一致，没有生成或派发',writes.length===2&&
    same(current,expected)&&!plans.length&&await page.evaluate(async()=>(await api('/api/runs')).counts.total===1));
}).catch(error=>{console.error(error);process.exitCode=1;});
