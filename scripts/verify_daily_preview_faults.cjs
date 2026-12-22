'use strict';

const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-preview-faults',async({page,at,check,settle,sizes,capture,active})=>{
  const read=path=>page.evaluate(path=>api(path),path);
  const setup=async revision=>{
    const plan=await page.evaluate(async revision=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'配送跟进员'+revision,description:'配送进展核对',runtime:'mock',
        model:'',options:{},prompt:'跟进配送进度。',skills:[],mcp_servers:[],revision:0,definition});
      const tasks=[{agent_id:agent.id,agent_revision:agent.revision,goal:'跟进三号仓的配送进度 '+revision,
        change_id:'preview-faults-'+revision,grant:false,consent:true,mcp_consent:true,execution_mode:'conversation'}];
      if(revision===1)tasks.push({...tasks[0],change_id:'same-goal-from-another-template'});
      const hour=new Date().getUTCHours();
      await api('/api/workspace-schedule',{revision,enabled:false,timezone:hour>=15&&hour<=17?'UTC':'Asia/Shanghai',
        daily_time:'09:00',auto_start:true,tasks});
      const plan=await api('/api/daily-plans/generate',{});
      if(state.view!=='daily')navigate('daily');
      else await refresh();
      return plan;
    },revision);
    await page.waitForFunction(revision=>!state.busy&&state.view==='daily'&&
      state.dailyOperations?.plans?.[0]?.schedule_revision===revision,revision+1);
    await settle();
    return plan;
  };
  const plan=await setup(0);
  const detail='/api/daily-plans/'+plan.id,preview='**'+detail+'/preview';
  const send=at('[data-dispatch-plan]'),dialog=at('#daily-preview-dialog'),reload=at('#daily-preview-refresh');
  const submit=at('#daily-preview-submit'),notice=at('#daily-preview-notice');
  const writes=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/dispatch'))writes.push(r.postDataJSON());});
  const ready=async trigger=>{
    await trigger.click();
    await submit.waitFor({state:'visible'});
    await page.waitForFunction(()=>!dailyPreviewSession.loading);
    await settle();
  };
  const runCount=async()=>(await read('/api/runs')).counts.total;
  await ready(send);
  check('未筛选的自动启动计划先核对完整目标与启动方式',plan.auto_start&&
    (await submit.innerText()).includes('并启动')&&await at('[data-preview-action=CREATE]').count()===1&&
    !writes.length&&await runCount()===1);

  await page.route(preview,route=>route.fulfill({status:503,json:{error:'模拟核对服务暂时不可用'}}),{times:1});
  await submit.click();
  await notice.waitFor({state:'visible'});
  check('确认时读取失败清空旧清单和提交入口，焦点回到只读重试',
    !await submit.isVisible()&&!await at('[data-preview-item]').count()&&await active()==='daily-preview-refresh'&&!writes.length);
  await capture('preview-recheck-failed');
  await ready(reload);
  check('重试只读取计划，恢复后仍需主动确认',!writes.length&&await runCount()===1&&!await notice.isVisible());

  for(const field of ['id','preview_id','goal','action']){
    await page.route(preview,async route=>{
      const response=await route.fetch(),data=await response.json();
      if(field==='id')data.id+='-other';
      if(field==='preview_id')data.preview_id='missing';
      if(field==='goal')data.items[0].goal='来自另一份计划的目标';
      if(field==='action')data.items[0].action='unknown';
      await route.fulfill({response,json:data});
    },{times:1});
    await submit.click();
    await page.waitForFunction(()=>dailyPreviewSession?.stale);
    check('拒绝不相符的核对结果 '+field,!await submit.isVisible()&&await reload.innerText()==='刷新计划'&&
      !await at('[data-preview-item]').count()&&!writes.length);
    await reload.click();
    await page.waitForFunction(()=>!state.busy&&!dailyPreviewSession);
    await ready(send);
  }

  const hold=async()=>{
    let enter,release,finish;
    const started=new Promise(r=>enter=r),gate=new Promise(r=>release=r),done=new Promise(r=>finish=r);
    await page.route(preview,async route=>{
      const response=await route.fetch();
      enter();
      await gate;
      try{await route.fulfill({response});}finally{finish();}
    },{times:1});
    await submit.click();
    await started;
    return async()=>{release();await done;await settle();};
  };
  const release=await hold();
  check('复核未完成时停用再次提交和刷新',await submit.isDisabled()&&await reload.getAttribute('aria-disabled')==='true');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await ready(send);
  await release();
  check('关闭后重开，旧确认的迟到响应不提交也不影响新清单',await dialog.isVisible()&&await submit.isEnabled()&&!writes.length);
  const late=await hold();
  await page.evaluate(()=>navigate('workbench'));
  await page.waitForFunction(()=>!state.busy&&state.view==='workbench'&&!dailyPreviewSession);
  await late();
  check('离开页面撤销确认，清空旧任务内容并丢弃迟到响应',!await dialog.isVisible()&&
    !await at('[data-preview-item]').count()&&!writes.length&&await runCount()===1);
  await page.evaluate(()=>navigate('daily'));
  await ready(send);
  const before=await read(detail+'/preview');
  await page.route('**'+detail+'/dispatch',async route=>{
    await page.evaluate(id=>api('/api/agents/'+id+'/archive',{revision:1,archived:true}),plan.items[0].task.agent_id);
    await route.continue();
  },{times:1});
  const conflict=page.waitForResponse(r=>r.url().endsWith(detail+'/dispatch'));
  await submit.click();
  await at('#daily-action-refresh').waitFor({state:'visible'});
  check('最终读取后归档智能体，服务端在写入前拒绝过期确认', (await conflict).status()===409&&
    writes.length===1&&writes[0].preview_id===before.preview_id&&writes[0].schedule_revision===1&&
    (await at('#daily-action-feedback').innerText()).includes('核对结果已变化')&&
    !(await read(detail)).dispatch&&await runCount()===1);
  await at('#daily-action-refresh').click();
  await page.waitForFunction(()=>state.dailyActionFeedback?.phase==='observed'&&!state.dailyActionFeedback.reading);
  await sizes(1024,'dark','200%',600);
  await ready(send);
  check('只读刷新后预计新建为零，原目标保留并说明受阻原因',await at('[data-preview-action=BLOCKED]').count()===1&&
    (await at('#daily-preview-summary').innerText()).includes('预计新建 0 项')&&
    (await at('#daily-preview-items').innerText()).includes('归档')&&writes.length===1);
  await capture('preview-conflict-recovered');
  await page.keyboard.press('Escape');
  await sizes(1200,'light','100%');
  const fresh=await setup(1);
  await ready(send);
  check('自动启动前标出计划内的同目标任务，尚未创建时不显示虚假链接',
    await at('[data-preview-action=CREATE]').count()===1&&await at('[data-preview-action=DUPLICATE]').count()===1&&
    (await at('[data-preview-action=DUPLICATE]').innerText()).includes('任务 1')&&!await at('[data-preview-run]').count());
  await submit.click();
  await page.waitForFunction(()=>state.dailyActionFeedback?.phase==='confirmed'&&!state.dailyActionFeedback.reading);
  const saved=await read('/api/daily-plans/'+fresh.id);
  // The worker can finish before the next scheduler tick. Poll the page's
  // observed plan synchronously, then check the actual completed reply.
  await page.waitForFunction(id=>!state.busy&&state.dailyOperations?.plans?.find(p=>p.id===id)?.dispatch?.state==='COMPLETE',
    fresh.id,{timeout:35000});
  const task=await read('/api/tasks/'+saved.items[0].run_id);
  check('重新生成并确认后只启动一个模拟任务，另一项复用同一编号',saved.items[0].status==='DISPATCHED'&&
    saved.items[1].status==='SKIPPED'&&saved.items[1].existing_run_id===saved.items[0].run_id&&
    task.conversation?.turns[0]?.reply&&writes.length===2&&writes[1].schedule_revision===2&&await runCount()===2);
  await at('[data-daily-preview]').click();
  await at('[data-preview-action=EXISTING]').waitFor();
  await reload.click();
  await page.waitForFunction(()=>dailyPreviewSession?.data&&!dailyPreviewSession.loading);
  check('核对自动启动的派发结果只发起读取，不再启动模拟任务',!await submit.isVisible()&&
    (await at('#daily-preview-hint').innerText()).includes('仅查看任务状态')&&
    await at('[data-preview-run]').count()===2&&await at('[data-preview-run]').evaluateAll((links,id)=>
      links.every(link=>link.dataset.previewRun===id),saved.items[0].run_id)&&writes.length===2&&await runCount()===2);
  await capture('preview-same-goal-complete');
}).catch(error=>{console.error(error);process.exitCode=1;});
