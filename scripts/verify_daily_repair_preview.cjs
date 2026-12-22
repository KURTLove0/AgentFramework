/* Two live tabs on an isolated mock workspace. The peer changes an agent,
   then reorders the templates while the first tab is opening a repair. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-repair-preview',async({page,at,active,check,settle,refreshChat,sizes,capture,geometry})=>{
  const peer=await page.context().newPage(),errors=[];
  peer.on('pageerror',error=>errors.push(error.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  await page.bringToFront();
  const schedule='/api/workspace-schedule',generate='/api/daily-plans/generate';
  const read=path=>page.evaluate(path=>api(path),path);
  const total=async()=>(await read('/api/runs')).counts.total;
  const originalCount=await total();
  const settings=await peer.evaluate(async()=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const tasks=[];
    for(const [name,goal] of [['进度核查员','收集各地签收凭证，核对收件人和数量。'],['订单跟进员','归纳本周待发订单。']]){
      const agent=await api('/api/agents',{name,description:'跟进配送',runtime:'mock',model:'',options:{},
        prompt:'核对原始材料。',skills:[],mcp_servers:[],revision:0,definition});
      tasks.push({agent_id:agent.id,agent_revision:agent.revision,goal,change_id:'review-repair-'+tasks.length,
        grant:false,consent:true,mcp_consent:true,execution_mode:'conversation',weekdays:[1,2,3,4,5,6,7],date_overrides:{}});
    }
    const hour=new Date().getUTCHours(),timezone=hour>=15&&hour<=17?'UTC':'Asia/Shanghai';
    return api('/api/workspace-schedule',{revision:0,enabled:false,daily_time:'09:00',timezone,auto_start:false,tasks});
  });
  const [subject,other]=settings.tasks;
  const upgrade=()=>peer.evaluate(async id=>{
    const path='/api/agents/'+id;
    const {revision,name,description,runtime,model,options,skills,mcp_servers,definition}=await api(path);
    return api(path,{revision,name,description,runtime,model,options,skills,mcp_servers,definition,
      prompt:'核对原始材料。新增第 '+revision+' 组发运记录。'});
  },subject.agent_id);
  await page.evaluate(()=>navigate('daily'));
  await page.waitForFunction(()=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===1);
  const create=async revision=>{
    await at('#daily-generate').press('Enter');
    await page.waitForFunction(version=>state.dailyActionFeedback?.kind==='generate'&&
      state.dailyActionFeedback.phase==='confirmed'&&!state.dailyActionFeedback.reading&&
      state.dailyOperations.plans[0]?.schedule_revision===version,revision);
    return page.evaluate(()=>state.dailyOperations.plans[0]);
  };
  const original=await create(1),detail='/api/daily-plans/'+original.id;
  const writes=[];
  page.on('request',req=>{
    const path=new URL(req.url()).pathname;
    if(path.startsWith('/api/')&&req.method()!=='GET')writes.push(path);
  });
  const entry=at('.operations-footer [data-daily-preview]'),dialog=at('#daily-preview-dialog');
  const editor=at('#operations-dialog'),repair=dialog.locator('[data-daily-repair="daily-task-1"]');
  const search=at('[data-daily-search]'),submit=at('#daily-preview-submit');
  const open=async()=>{
    await entry.press('Enter');
    await dialog.locator('[data-preview-action]').first().waitFor();
    await settle();
    return dialog.locator('[data-preview-action]').evaluateAll(rows=>rows.map(row=>row.dataset.previewAction));
  };
  const tabToRepair=async()=>{
    for(let i=0;i<14;i++){
      if(await repair.evaluate(node=>document.activeElement===node))return;
      await page.keyboard.press('Tab');
    }
    throw Error('核对清单无法用 Tab 到达修正入口');
  };
  const verifyFocus=async(name,selector)=>{
    await settle();
    const info=await at(selector).evaluate(button=>{
      const rect=button.getBoundingClientRect(),dialog=button.closest('dialog');
      const availableAt=y=>button.contains(document.elementFromPoint(rect.x+rect.width/2,y));
      const toolbar=dialog.querySelector('.daily-template-toolbar');
      const warning=dialog.querySelector('#daily-pin-0')?.getBoundingClientRect();
      const footer=dialog.querySelector('.dialog-foot').getBoundingClientRect().top;
      return {width:innerWidth,height:innerHeight,font:getComputedStyle(document.documentElement).fontSize,
        focused:button===document.activeElement,visible:availableAt(rect.top+2)&&availableAt(rect.bottom-2),
        toolbar:toolbar?.getBoundingClientRect().bottom,footer,warning:warning?.bottom,
        overflow:dialog.scrollWidth-dialog.clientWidth,buttonHeight:rect.height,top:rect.top,bottom:rect.bottom};
    });
    geometry.push({name,...info});
    await capture(name);
    if(!info.visible||info.warning>info.footer)console.error('Unexpected layout:',info);
    check(name+' 键盘焦点可见，按钮未被固定栏遮挡，窗口无横向溢出',
      info.width===1024&&info.height===600&&info.font==='32px'&&info.focused&&info.visible&&
      info.top>=(info.toolbar||0)&&info.bottom<=info.footer&&info.buttonHeight>=44&&info.overflow<=1&&
      (info.toolbar==null||info.warning<=info.footer));
  };
  await sizes(1024,'dark','200%',600);
  await search.fill('待发订单');
  const v2=await upgrade();
  check('另一窗口升级智能体后，原计划第一项仍按 v1 保存且当前筛选只显示第二项',
    v2.revision===2&&original.items[0].task.agent_revision===1&&original.items[0].status==='READY'&&
    await at('[data-daily-item]').count()===1&&await at('[data-daily-item]').getAttribute('data-daily-item')==='daily-task-2');
  check('核对识别被筛选隐藏的版本变化，仅受阻项提供修正入口',
    same(await open(),['BLOCKED','CREATE'])&&await dialog.locator('[data-daily-repair]').count()===1&&
    await repair.evaluate(node=>node.closest('[data-preview-hidden="true"]')?.dataset.previewItem==='daily-task-1'));
  await tabToRepair();
  await verifyFocus('repair-review-1024x600-dark-200','#daily-preview-dialog [data-daily-repair]');
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.activeElement.id==='daily-agent-0-picker');
  await verifyFocus('repair-editor-1024x600-dark-200','#daily-agent-0-picker');
  check('打开原模板供选择新版，保留未改动的两个目标，不自动更新或派发',
    !await dialog.isVisible()&&await editor.isVisible()&&await at('#daily-agent-0').inputValue()===''&&
    await at('#daily-agent-0 option[data-revision="2"]').count()===1&&await at('#daily-goal-0').inputValue()===subject.goal&&
    await at('#daily-goal-1').inputValue()===other.goal&&!writes.length&&await total()===originalCount);
  await page.keyboard.press('Escape');
  await editor.waitFor({state:'hidden'});
  await settle();
  check('未编辑直接取消，返回原核对入口并保留筛选',
    await active()===await entry.getAttribute('id')&&await search.inputValue()==='待发订单'&&!writes.length);

  // A concurrent poll can use the same URL. Intercept the repair's fetch
  // before it reaches the network, and restore fetch for every other read.
  await open();
  await tabToRepair();
  const interceptRepair=mode=>repair.evaluate((button,{schedule,mode})=>{
    window.repairRead={mode,started:false};
    button.addEventListener('click',()=>{
      const fetch=window.fetch;
      window.fetch=async(url,init)=>{
        if(url!==schedule||init?.method!=='GET')return fetch(url,init);
        window.fetch=fetch;
        window.repairRead.started=true;
        if(mode==='error')return Response.json({error:'模拟设置读取失败'},{status:503});
        await new Promise(resolve=>{window.repairRead.release=resolve;});
        return fetch(url,init);
      };
      // Never allow a missing repair request to intercept a future poll.
      setTimeout(()=>{if(!window.repairRead.started)window.fetch=fetch;},0);
    },{capture:true,once:true});
  },{schedule,mode});
  await interceptRepair('error');
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>window.repairRead.started&&document.querySelector('#daily-preview-notice').textContent.includes('未打开模板')&&
    !document.querySelector('#daily-preview-dialog [data-daily-repair]').hasAttribute('aria-busy'));
  check('核对原模板失败保留清单，不从缓存打开设置，允许再次读取',
    await dialog.isVisible()&&!await editor.isVisible()&&await repair.isEnabled()&&!writes.length);
  check('读取失败后焦点和重试入口都在清单可见范围内',await repair.evaluate(node=>{
    const r=node.getBoundingClientRect(),bounds=node.closest('#daily-preview-items').getBoundingClientRect();
    return document.activeElement===node&&r.top>=bounds.top-1&&r.bottom<=bounds.bottom+1;
  }));
  await capture('repair-read-failed');
  await interceptRepair('reorder');
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>typeof window.repairRead.release==='function');
  const changed=await peer.evaluate(settings=>api('/api/workspace-schedule',settings),
    {...settings,tasks:[other,{...subject,agent_revision:v2.revision}]});
  await page.evaluate(()=>window.repairRead.release());
  await page.waitForFunction(()=>document.getElementById('operations-dialog')?.open||
    document.getElementById('daily-preview-refresh')?.textContent==='刷新计划');
  check('打开前另一窗口重排模板，拒绝按旧序号打开新目标且未发起写请求',
    changed.revision===2&&changed.tasks[0].goal===other.goal&&!await editor.isVisible()&&
    !await submit.isVisible()&&await dialog.isVisible()&&!writes.length&&same(await read(detail),original));
  await capture('repair-reordered');
  await at('#daily-preview-refresh').press('Enter');
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>state.dailyOperations.settings.revision===2&&!state.busy);
  check('刷新后的旧计划保留原目标，不能从过期的核对结果修正或派发',
    same(await open(),['BLOCKED','BLOCKED'])&&!await dialog.locator('[data-daily-repair]').count()&&
    !await submit.isVisible()&&!writes.length&&await total()===originalCount);
  await page.keyboard.press('Escape');
  await search.fill('');
  const fresh=await create(2),v3=await upgrade();
  check('重新生成后沿用同日计划编号，只能定位到重排后再次受阻的第二项',
    fresh.id===original.id&&fresh.items[0].task.goal===other.goal&&fresh.items[1].task.goal===subject.goal&&
    v3.revision===3&&same(await open(),['CREATE','BLOCKED'])&&
    await dialog.locator('[data-daily-repair="daily-task-2"]').count()===1&&!await repair.count()&&same(writes,[generate]));
  await submit.press('Enter');
  await page.waitForFunction(()=>state.dailyActionFeedback?.kind==='dispatch'&&
    state.dailyActionFeedback.phase==='confirmed'&&!state.dailyActionFeedback.reading);
  const frozen=await read(detail),run=frozen.items[0].run_id;
  const future=at('[data-daily-item="daily-task-2"] [data-daily-repair]');
  check('只派发第一项，第二项可修正后续模板，核对已派发任务窗口保持只读',
    run&&frozen.items[1].status==='BLOCKED'&&frozen.schedule_revision===2&&
    (await future.innerText()).includes('后续')&&same(await open(),['EXISTING','BLOCKED'])&&
    !await dialog.locator('[data-daily-repair]').count()&&!await submit.isVisible()&&same(writes,[generate,detail+'/dispatch']));
  await page.keyboard.press('Escape');
  await sizes(1440,'light','100%',900);
  await future.press('Enter');
  await page.waitForFunction(()=>document.activeElement.id==='daily-agent-1-picker');
  check('修正后续模板时准确定位重排后的智能体，尚未替用户选择新版',
    await at('#daily-goal-1').inputValue()===subject.goal&&await at('#daily-agent-1').inputValue()==='');
  await capture('repair-future-template');
  await page.keyboard.press('Enter');
  await at('#daily-agent-1-options [role="option"][aria-disabled="false"]').filter({hasText:'进度核查员'}).click();
  check('明确选中同一智能体 v3 后尚未保存，已派发记录不变',
    await at('#daily-agent-1').inputValue()===subject.agent_id&&
    await at('#daily-agent-1').evaluate(node=>node.selectedOptions[0].dataset.revision==='3')&&
    same(writes,[generate,detail+'/dispatch'])&&same(await read(detail),frozen));
  await at('#operations-form [type="submit"]').press('Enter');
  await editor.waitFor({state:'hidden'});
  await page.waitForFunction(()=>state.operationSettingsFeedback?.revision===3&&!state.operationSettingsFeedback.refreshing);
  await refreshChat();
  const latest=(await read(schedule)).settings;
  check('保存只更新后续设置，原派发仍为 v2，第一项保持待启动，第二项未补发',
    same(latest,{...changed,revision:3,tasks:[other,{...subject,agent_revision:3,consent:false,mcp_consent:false}]})&&
    same(await read(detail),frozen)&&await total()===originalCount+1&&(await read('/api/runs/'+run)).run.status==='CREATED'&&
    same(writes,[generate,detail+'/dispatch',schedule]));
  check('设置变化后历史受阻项不再提供跳转到不同版本模板的入口',
    !await future.count()&&same(await open(),['EXISTING','BLOCKED'])&&!await dialog.locator('[data-daily-repair]').count()&&
    !await submit.isVisible()&&same(writes,[generate,detail+'/dispatch',schedule]));
  await capture('repair-frozen-preview');
  check('另一窗口没有未捕获异常',!errors.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
