/* Two windows share a disposable schedule, but only the first edits via the
   dialog. Verify read-only conflict resolution and each explicit write. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-merge',async({page,at,check,settle,sizes,capture,geometry})=>{
  const path='/api/workspace-schedule';
  const {initial,reader}=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
    const profile={name:'到货核对员',description:'按清单核对到货',runtime:'mock',model:'',options:{},
      prompt:'核对签收信息。',skills:[],mcp_servers:[],revision:0,definition};
    const agent=await api('/api/agents',profile);
    const reader=await api('/api/agents',{...profile,name:'凭据审核员',
      definition:{...definition,native_read_refs:['change.read@1.0.0']}});
    const tasks=['核对东区到货','检查西区缺件','整理临时记录'].map((goal,i)=>({
      agent_id:agent.id,agent_revision:agent.revision,goal,change_id:'receipt-'+(i+1),
      execution_mode:'conversation',consent:false,grant:false,mcp_consent:false,
      weekdays:[1,2,3],date_overrides:{}}));
    const initial=await api(path,{revision:0,enabled:false,auto_start:false,timezone:'UTC',daily_time:'08:30',tasks});
    navigate('daily');
    return {initial,reader};
  },path);
  await page.waitForFunction(()=>state.view==='daily'&&!state.busy&&state.dailyOperations?.settings.revision===1);
  const peer=await page.context().newPage(),peerErrors=[];
  peer.on('pageerror',error=>peerErrors.push(error.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  const update=settings=>peer.evaluate(({path,settings})=>api(path,settings),{path,settings});
  const read=()=>peer.evaluate(path=>api(path),path);
  const posts=[];
  page.on('request',request=>{
    const name=new URL(request.url()).pathname;
    if(request.method()==='POST'&&(name===path||name.startsWith('/api/daily-plans')))
      posts.push({path:name,body:request.postDataJSON()});
  });
  const dialog=at('#operations-dialog'),save=at('#operations-form [type=submit]');
  const verify=at('#operations-check'),current=at('#operations-current'),merge=at('#daily-merge');
  const apply=at('#daily-merge-apply'),goal=i=>at('#daily-goal-'+i);
  const entry=n=>merge.locator('[data-merge-kind="task"][data-merge-number="'+n+'"]');
  const timing=merge.locator('[data-merge-kind="timing"]');
  const choose=(row,source)=>row.locator('[data-merge-choice="'+source+'"]');
  const conflict=async remote=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==='POST'),save.click()]);
    await verify.waitFor();
    check('旧版保存被拒绝，v'+remote.revision+' 仍是另一窗口保存的版本',
      response.status()===409&&response.request().postDataJSON().revision===remote.revision-1&&
      await save.isDisabled()&&await goal(0).isDisabled()&&same((await read()).settings,remote));
    await verify.click();
    await merge.waitFor();
    await settle();
  };
  const resume=async(remote,count)=>{
    await apply.click();
    await current.waitFor({state:'hidden'});
    await settle();
    const {settings,plans}=await read();
    check('载入 v'+remote.revision+' 的合并草稿后可以继续编辑，未自动保存或生成计划',
      await dialog.isVisible()&&await save.isEnabled()&&await goal(0).isEnabled()&&await verify.isHidden()&&
      same(settings,remote)&&!plans.length&&posts.length===count);
  };
  const commit=async(expected,count)=>{
    await save.click();
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(v=>state.operationSettingsFeedback?.revision===v&&
      !state.operationSettingsFeedback.refreshing&&state.dailyOperations?.settings.revision===v,expected.revision);
    const {settings,plans}=await read();
    check('明确保存一次得到 v'+expected.revision+'，提交和读回的每项设置、日期及授权完全一致',
      posts.length===count&&same(posts.at(-1),{path,body:{...expected,revision:expected.revision-1}})&&
      same(settings,expected)&&!plans.length);
  };
  const inspect=async(button,name)=>{
    await button.focus();
    await button.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
    await settle();
    const facts=await button.evaluate(node=>{
      const box=node.closest('dialog'),r=node.getBoundingClientRect();
      const visible=[r.top+2,r.bottom-2].every(y=>node.contains(document.elementFromPoint(r.left+r.width/2,y)));
      const overflow=Math.max(document.documentElement.scrollWidth-innerWidth,
        ...[box,...box.querySelectorAll('.dialog-body,.structured-dialog-body,#daily-merge,[data-merge-entry]')]
          .map(e=>e.scrollWidth-e.clientWidth));
      return {width:innerWidth,height:innerHeight,font:getComputedStyle(document.documentElement).fontSize,
        focused:document.activeElement===node,visible,top:r.top,bottom:r.bottom,overflow};
    });
    geometry.push({name,...facts});
    await capture(name);
    check(name+' 操作可聚焦且无遮挡，窗口和对照区域无横向溢出',
      facts.focused&&facts.visible&&facts.overflow<=1);
  };

  // Delete one row locally while the other window appends a new task.
  await sizes(1440,'light','100%',900);
  await at('#daily-settings').click();
  const localGoal='核对东区到货\n保留 <原始签收单> 和负责人';
  await goal(0).fill(localGoal);
  await at('#daily-weekday-0-5').check();
  await at('[data-remove-daily-task="2"]').click();
  const west={...initial.tasks[1],goal:'检查西区剩余缺件',weekdays:[2,5],date_overrides:{'2032-05-01':true}};
  const added={...initial.tasks[2],change_id:'receipt-4',goal:'整理北区当天明细',weekdays:[6]};
  const second=await update({...initial,daily_time:'07:25',timezone:'Asia/Tokyo',
    tasks:[initial.tasks[0],west,initial.tasks[2],added]});
  await conflict(second);
  check('不同模板和执行时间可以合并，单方新增和删除均无需逐项选择',
    second.revision===2&&await apply.isEnabled()&&!await merge.locator('[data-merge-choice]').count()&&
    await goal(0).inputValue()===localGoal&&await timing.count()===1);
  await capture('independent-changes');
  await resume(second,1);
  const east={...initial.tasks[0],goal:localGoal,weekdays:[1,2,3,5]};
  const third={...second,revision:3,tasks:[east,west,added]};
  check('已移除项不再显示，另一窗口新增的模板排在正确位置，目标和日期仍匹配',
    same(await at('#daily-task-fields textarea').evaluateAll(nodes=>nodes.map(n=>n.value)),third.tasks.map(t=>t.goal))&&
    !await at('#daily-task-undo').count()&&await at('#daily-weekday-0-5').isChecked()&&
    await at('#daily-weekday-2-6').isChecked()&&await at('#schedule-zone').inputValue()==='Asia/Tokyo'&&
    await at('#schedule-time').inputValue()==='07:25');
  await commit(third,2);

  // Both windows change both tasks. Choose one copy from each, including
  // the pinned agent, its permissions and dates, and choose the timing once.
  await sizes(1024,'dark','200%',600);
  await at('#daily-settings').click();
  const mine='东区抽查 <签字> & 交接人';
  await goal(0).fill(mine);
  await goal(1).fill('核对西区的本地记录');
  await at('#daily-weekday-1-7').check();
  await at('#daily-schedule-options > summary').click();
  await at('#schedule-time').fill('06:05');
  await at('#schedule-zone').fill('UTC');
  const withReader={agent_id:reader.id,agent_revision:reader.revision,mcp_consent:true,consent:true};
  const fourth=await update({...third,daily_time:'13:20',timezone:'Asia/Shanghai',auto_start:true,
    tasks:[{...east,...withReader,goal:'复核东区交接清单',weekdays:[4]},
      {...west,...withReader,goal:'审核西区到货凭据',date_overrides:{'2032-05-02':false}},added]});
  await conflict(fourth);
  check('两项模板与启动设置各自待选，未默认接受任何版本',
    fourth.revision===4&&await merge.locator('[data-merge-choice][aria-pressed=false]').count()===6&&
    await apply.isDisabled()&&await save.isDisabled());
  await inspect(choose(entry(1),'local'),'choice-1024x600-dark-200');
  await page.keyboard.press('Enter');
  await choose(entry(2),'remote').click();
  check('分别选本页和另一窗口时，剩余时间冲突仍阻止载入草稿',
    await choose(entry(1),'local').getAttribute('aria-pressed')==='true'&&
    await choose(entry(2),'remote').getAttribute('aria-pressed')==='true'&&await apply.isDisabled());
  await choose(timing,'local').click();
  await choose(timing,'remote').click();
  check('可以改选，执行时间和启动设置只接受一个版本，选择期间没有写入',
    await choose(timing,'remote').getAttribute('aria-pressed')==='true'&&
    await choose(timing,'local').getAttribute('aria-pressed')==='false'&&
    await apply.isEnabled()&&await save.isDisabled()&&posts.length===3);
  await inspect(apply,'apply-1024x600-dark-200');
  await resume(fourth,3);
  const fifth={...fourth,revision:5,tasks:[{...east,goal:mine},fourth.tasks[1],added]};
  check('采用本页的任务不带入另一版读取授权，另一任务完整保留所选智能体和授权',
    await goal(0).inputValue()===mine&&await at('#daily-agent-0').inputValue()===east.agent_id&&
    !await at('[data-daily-task="0"] [data-task-field="mcp_consent"]').count()&&
    await goal(1).inputValue()===fourth.tasks[1].goal&&await at('#daily-agent-1').inputValue()===reader.id&&
    await at('[data-daily-task="1"] [data-task-field="mcp_consent"]').isChecked()&&
    !await at('#daily-weekday-1-7').isChecked());
  check('时区、时间和自动启动一起采用对方版本，定时派发仍关闭',
    await at('#schedule-time').inputValue()==='13:20'&&await at('#schedule-zone').inputValue()==='Asia/Shanghai'&&
    await at('#schedule-autostart').isChecked()&&!await at('#schedule-enabled').isChecked());
  await commit(fifth,4);
  check('两轮冲突与明确保存仅四次设置请求，没有派发或创建新任务，另一窗口无脚本错误',
    same(posts.map(p=>p.body.revision),[1,2,3,4])&&posts.every(p=>p.path===path)&&
    await peer.evaluate(async()=>(await api('/api/runs')).counts.total===1)&&!peerErrors.length);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
