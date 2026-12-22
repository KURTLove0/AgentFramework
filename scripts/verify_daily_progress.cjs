/* Read real task progress over a frozen daily plan in a disposable mock workspace. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

async function createPlan(page,first){
  return page.evaluate(async first=>{
    const {agent,goal}=(await api('/api/tasks/'+first)).conversation;
    const pending=(await api('/api/runs',{goal:'核实上周库存',runtime:'mock',start:false,grant:false})).run.run_id;
    const long=['交接清单 · 北区仓库签收记录',
      ...Array.from({length:42},(_,i)=>'第 '+(i+1)+' 批，核对采购日期、交接负责人、到货时间、发票及仓储记录。'),
      '原文 <b data-injected>仓库签收记录</b> & 采购清单','P0123456789'.repeat(24),'签收回执编号'].join('\n');
    const goals=[goal,long,...Array.from({length:11},(_,i)=>'交接清单 第 '+(i+2)+' 批')];
    const tasks=goals.map((goal,i)=>({agent_id:agent.id,agent_revision:agent.revision,goal,
      change_id:'progress-'+i,execution_mode:'conversation',grant:false,consent:false,mcp_consent:false}));
    const hour=new Date().getUTCHours(),timezone=hour>=15&&hour<=17?'UTC':'Asia/Shanghai';
    await api('/api/workspace-schedule',{revision:0,enabled:false,timezone,daily_time:'09:00',auto_start:false,tasks});
    const {id}=await api('/api/daily-plans/generate',{});
    const plan=await api('/api/daily-plans/'+id+'/dispatch',{schedule_revision:1});
    navigate('daily');
    return {plan,pending,long,agent,goal};
  },first);
}

async function measure(dialog){
  return dialog.evaluate(d=>{
    const list=d.querySelector('#daily-progress-results'),focus=document.activeElement;
    const box=list.getBoundingClientRect(),r=focus.getBoundingClientRect();
    const query=d.querySelector('#daily-progress-query');
    const icon=query.parentElement.querySelector('svg').getBoundingClientRect();
    const searchGap=query.getBoundingClientRect().left+parseFloat(getComputedStyle(query).paddingLeft)-icon.right;
    const clipped=[],hidden=[];
    for(const el of [d,list,...d.querySelectorAll('button,select,input,li,a,details,summary,p,small,nav')]){
      if(!el.checkVisibility())continue;
      if(el.scrollWidth>el.clientWidth+1)clipped.push([el.id||el.tagName,el.clientWidth,el.scrollWidth]);
      if(el.matches('button,select,input')){
        const rect=el.getBoundingClientRect(),x=rect.left+rect.width/2;
        if(![rect.top+3,rect.bottom-3].every(y=>el.contains(document.elementFromPoint(x,y))))hidden.push(el.id);
      }
    }
    return {clipped,hidden,searchGap,height:box.height,focus:focus.dataset.progressOpen,
      visible:Math.min(r.bottom,box.bottom,innerHeight)-Math.max(r.top,box.top,0),
      font:parseFloat(getComputedStyle(document.documentElement).fontSize),
      linkFont:parseFloat(getComputedStyle(focus).fontSize)};
  });
}

verifyQueuedMessages('daily-progress',async({page,at,first,append,waitForCompletedTurn,gate,fs,
  check,settle,sizes,capture,geometry,active})=>{
  check('已有任务的第二轮在排队',await append('补充最新签收凭证')==='QUEUED');
  const {plan,pending,long,agent,goal}=await createPlan(page,first);
  const sent=plan.items.slice(1).map(item=>item.run_id);
  const [longId,started,cancelled]=sent,all=[first,...sent,pending];
  const pendingIds=plan.pending_runs.map(item=>item.run_id);
  check('手动派发 12 项，生成时的两项待办中有一项同目标复用',
    plan.items[0].existing_run_id===first&&plan.items[0].status==='SKIPPED'&&
    same(new Set(pendingIds),new Set([first,pending]))&&sent.length===12&&sent.every(Boolean)&&new Set(all).size===14);
  const path='/api/daily-plans/'+plan.id,progress=path+'/progress';
  const readPlan=()=>page.evaluate(path=>api(path),path);
  const before=await readPlan(),writes=[],reads=[];
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname===progress)reads.push(request.method());
    if(url.pathname.startsWith('/api/')&&request.method()!=='GET')writes.push(url.pathname);
  });
  const field=id=>at('#daily-progress-'+id),dialog=field('dialog'),open=field('open');
  const query=field('query'),source=field('source'),results=field('results');
  const next=field('next'),prev=field('prev'),filter=key=>field('filter-'+key);
  const row=id=>results.locator('li[data-progress-task="'+id+'"]');
  const link=id=>row(id).locator('a[data-progress-open="'+id+'"]');
  const status=id=>row(id).getAttribute('data-progress-status');
  const focused=()=>page.evaluate(()=>document.activeElement.dataset.progressOpen);
  const rows=()=>results.locator('li[data-progress-task]').evaluateAll(items=>items.map(li=>li.dataset.progressTask));
  const counts=()=>dialog.locator('[id^=daily-progress-filter-] span').allTextContents();
  const readProgress=async action=>{
    await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===progress&&r.ok()),action()]);
    await dialog.waitFor();
    await page.waitForFunction(()=>document.querySelector('#daily-progress-results[aria-busy=true]')===null&&
      !!document.querySelector('#daily-progress-results li[data-progress-task]'));
    await settle();
  };
  await page.waitForFunction(id=>state.view==='daily'&&!state.busy&&state.dailyOperations?.plans[0]?.id===id,plan.id);
  await readProgress(()=>open.press('Enter'));
  check('打开时读取一次，按计划顺序去重展示首 8 条，后续消息排队中且派发任务待启动',
    same(reads,['GET'])&&same(await rows(),all.slice(0,8))&&await prev.isDisabled()&&await next.isEnabled()&&
    await status(first)==='QUEUED'&&await status(started)==='CREATED'&&same(await counts(),['14','13','1','0','0']));
  await next.click();
  check('末页接续派发顺序，独立待办排在最后，复用项没有重复出现',
    same(await rows(),all.slice(8))&&await field('page').innerText()==='2 / 2'&&await next.isDisabled());
  await prev.click();
  await filter('active').click();
  check('进行中使用当前会话状态，链接指向原任务',same(await rows(),[first])&&
    await link(first).getAttribute('href')==='#/workbench/'+first);
  await filter('all').click();
  await source.selectOption('reused');
  check('复用来源保留同目标任务',same(await rows(),[first]));
  await source.selectOption('pending');
  check('生成时待办同时包括复用和独立任务',same(await rows(),all.filter(id=>pendingIds.includes(id))));
  await source.selectOption('changed');
  check('状态未发生变化时不显示待办',!(await rows()).length);
  await field('clear').click();
  check('清除条件恢复全部任务并聚焦搜索',await source.inputValue()==='all'&&
    await active()==='daily-progress-query'&&same(await rows(),all.slice(0,8)));

  // A second tab performs all writes. The progress reader must not start work or update the plan.
  const peer=await page.context().newPage();
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  await peer.evaluate(async({started,cancelled})=>{
    await api('/api/runs/'+started+'/resume',{});
    await api('/api/runs/'+cancelled+'/cancel',{});
  },{started,cancelled});
  await fs.writeFile(gate,'allow');
  await waitForCompletedTurn(2);
  await peer.waitForFunction(async({started,cancelled})=>
    (await api('/api/runs/'+started)).run.status==='SUCCEEDED'&&
    (await api('/api/runs/'+cancelled)).run.status==='CANCELLED',{started,cancelled},{polling:150,timeout:30000});
  const title='重点补发 · 北区签收单 & <POD> 凭证';
  const turn=await peer.evaluate(async({first,title})=>{
    const path='/api/tasks/'+first;
    const {conversation}=await api(path);
    await api(path+'/name',{revision:conversation.task_name.revision,name:title});
    await api(path+'/archive',{revision:conversation.archive.revision,archived:true});
    return conversation.turns[1].run_id;
  },{first,title});
  await peer.close();
  check('其他页面处理任务期间保留本次快照，没有自动重读或发起写操作',
    await status(first)==='QUEUED'&&await status(started)==='CREATED'&&same(reads,['GET'])&&!writes.length);
  await readProgress(()=>field('refresh').click());
  check('手动刷新按当前进展重算计数，已归档任务仍可核对',
    same(reads,['GET','GET'])&&same(await counts(),['14','11','0','2','1'])&&
    await status(first)==='SUCCEEDED'&&await status(started)==='SUCCEEDED'&&await status(cancelled)==='CANCELLED'&&
    (await row(first).innerText()).includes('归档'));
  await filter('ended').click();
  check('未成功只包含取消的任务',same(await rows(),[cancelled]));
  await filter('success').click();
  check('已完成同时包含手动启动和后续轮次完成的任务',same(await rows(),[first,started]));
  await source.selectOption('changed');
  await query.fill('重点补发');
  await row(first).locator('summary').click();
  const details=await row(first).innerText();
  check('改名、已变更待办和完成状态可组合筛选，展开后可核对原目标、原任务和后续执行编号',
    same(await rows(),[first])&&[title,goal,first,turn].every(text=>details.includes(text))&&
    !await dialog.locator('pod').count());
  await capture('progress-followup');
  await field('clear').click();
  await query.fill('已完成');
  check('按当前状态名称搜索',same(await rows(),[first,started]));
  await query.fill(cancelled);
  check('按完整任务编号查找',same(await rows(),[cancelled]));
  await query.fill('签收回执编号');
  await row(longId).locator('summary').click();
  const original=row(longId).locator('.progress-goal');
  check('可查找超长目标尾部，展开后完整保留原文并转义标签',
    same(await rows(),[longId])&&await link(longId).locator('mark').innerText()==='签收回执编号'&&
    await original.textContent()===long&&!await dialog.locator('[data-injected]').count());
  await original.press('End');
  await page.waitForFunction(()=>{
    const goal=document.activeElement;
    return goal.matches('.progress-goal')&&goal.scrollTop+goal.clientHeight>=goal.scrollHeight-1;
  });
  check('按 End 可读到目标末尾，长编号不会横向撑开详情',await original.evaluate(el=>
    el.scrollTop>0&&el.scrollWidth<=el.clientWidth+1&&
    el.getBoundingClientRect().bottom<=el.closest('#daily-progress-results').getBoundingClientRect().bottom+1));
  await capture('progress-long-goal');
  await field('clear').click();
  await query.fill(agent.name);
  await source.selectOption('dispatched');
  await filter('action').click();
  const waiting=sent.filter(id=>![started,cancelled].includes(id));
  check('智能体名称、已派发来源和待处理状态共同限定结果',
    same(await rows(),waiting.slice(0,8))&&await filter('action').getAttribute('aria-pressed')==='true');
  await query.press('ArrowDown');await page.keyboard.press('PageDown');await settle();
  check('向下翻页聚焦末页第一项',same(await rows(),waiting.slice(8))&&
    await focused()===waiting[8]&&await next.isDisabled());
  await page.keyboard.press('PageUp');await settle();
  check('向上翻页聚焦首页第一项',same(await rows(),waiting.slice(0,8))&&await focused()===longId);
  for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
    const height=width===1024?600:768;
    await sizes(width,theme,scale,height);await query.press('ArrowDown');await settle();
    const m=await measure(dialog);
    geometry.push({width,height,theme,scale,metrics:m});
    if(width===1024&&scale==='200%')await capture('progress-1024x600-'+theme);
    const valid=!m.clipped.length&&!m.hidden.length&&m.searchGap>=2&&m.focus===longId&&m.visible>=28&&
      m.height>=120&&m.font===16*parseInt(scale,10)/100&&m.linkFont/m.font>=.8;
    if(!valid)console.error(geometry.at(-1));
    check([width+'×'+height,theme,scale].join(' / ')+' 筛选与分页控件完整，键盘焦点可见且字号随设置放大',valid);
  }
  await sizes(1280,'light','100%');
  await next.click();await settle();
  check('搜索、展开和翻页只使用本次读取结果',same(reads,['GET','GET'])&&!writes.length);
  const target=waiting.at(-1);
  await row(target).locator('summary').click();
  await link(target).press('Enter');
  await page.waitForFunction(id=>state.view==='workbench'&&state.detail?.conversation?.id===id&&!state.busy,target);
  await readProgress(()=>page.goBack());
  check('从任务返回重新读取进展，保留搜索、来源、状态、页码和选中项焦点',
    same(reads,['GET','GET','GET'])&&await query.inputValue()===agent.name&&await source.inputValue()==='dispatched'&&
    await filter('action').getAttribute('aria-pressed')==='true'&&same(await rows(),waiting.slice(8))&&
    await row(target).locator('details[open]').isVisible()&&await focused()===target);
  await capture('progress-return');
  await field('close').click();await dialog.waitFor({state:'hidden'});await settle();
  const focus=await active();
  if(focus!=='daily-progress-open'||writes.length)console.error({focus,writes});
  check('关闭后聚焦原入口',focus==='daily-progress-open');
  // Plan detail decorates the receipt with the current status of each original execution.
  const expected={...before,items:before.items.map(item=>{
    if(item.run_id===started)return {...item,run_status:'SUCCEEDED'};
    if(item.run_id===cancelled)return {...item,run_status:'CANCELLED'};
    return item;
  })};
  check('核对全程不写入，计划只反映另一页操作的两项原执行状态变化',!writes.length&&same(await readPlan(),expected));

  // Cold-load the deep link in a fresh workspace, first with no references,
  // then with two standalone tasks and no scheduled templates.
  const workspace=await page.evaluate(async()=>(await api('/api/workspaces',{
    name:'临时仓库',business:'测试',scenario:'仓储',description:'只汇总待办',revision:0
  })).id);
  const address=new URL(page.url());
  address.searchParams.set('workspace_id',workspace);
  address.hash='/daily';
  await page.goto(address.href);
  await page.waitForFunction(id=>state.connected&&!state.busy&&state.workspaceId===id&&state.view==='daily',workspace);
  const timezone=new Date().getUTCHours()===23?'Asia/Shanghai':'UTC';
  const generate=revision=>page.evaluate(async({revision,timezone})=>{
    await api('/api/workspace-schedule',{revision,enabled:false,timezone,daily_time:'09:00',auto_start:false,tasks:[]});
    return api('/api/daily-plans/generate',{});
  },{revision,timezone});
  const empty=await generate(0);
  address.hash='/daily/'+empty.id;
  const loadPlan=async()=>{
    await page.reload();
    await page.waitForFunction(({workspace,id})=>state.connected&&!state.busy&&state.view==='daily'&&
      state.workspaceId===workspace&&state.selected===id&&location.hash==='#/daily/'+id&&
      document.getElementById('daily-plan-'+id),{workspace,id:empty.id});
    await settle();
  };
  const progressPath='/api/daily-plans/'+empty.id+'/progress',otherReads=[];
  page.on('request',r=>{
    if(new URL(r.url()).pathname===progressPath)otherReads.push(r.method());
  });
  await page.goto(address.href);await loadPlan();
  check('独立空间没有任何关联任务时，计划深链不展示进展入口也不读进展',
    !empty.items.length&&!empty.pending_runs.length&&!await open.count()&&!otherReads.length);
  const standalone=await page.evaluate(async()=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'仓库核对员',description:'复核库存',runtime:'mock',model:'',
      options:{},prompt:'核对库存与清单。',skills:[],mcp_servers:[],revision:0,definition});
    const ids=[];
    for(const goal of ['仓库月末盘点','仓库出库登记']){
      const {run}=await api('/api/runs',{goal,agent_id:agent.id,agent_revision:agent.revision,
        execution_mode:'direct',start:false,grant:false,consent:false,mcp_consent:false});
      ids.push(run.run_id);
    }
    return ids;
  });
  const summary=await generate(1),order=summary.pending_runs.map(task=>task.run_id);
  const previousWrites=writes.length;
  await loadPlan();
  check('同日重新汇总后没有模板，深链只展示新空间的两项待办并提供进展入口',
    summary.id===empty.id&&!summary.items.length&&order.length===2&&same(new Set(order),new Set(standalone))&&
    summary.pending_runs.every(task=>task.status==='CREATED')&&
    await open.isVisible()&&!await at('[data-daily-item]').count()&&!otherReads.length);
  await open.click();await dialog.waitFor();await link(order[0]).waitFor();
  await source.selectOption('pending');await filter('action').click();await query.fill('仓库');
  check('仅汇总待办时，进展列表按生成顺序展示且不会串入原空间任务',
    same(await rows(),order)&&same(await counts(),['2','2','0','0','0'])&&same(otherReads,['GET']));
  for(const [index,id] of order.entries()){
    await link(id).press('Enter');
    await page.waitForFunction(id=>state.view==='workbench'&&!state.busy&&state.detail?.run.run_id===id,id);
    await at('[data-chat-resume="'+id+'"]').click();
    await page.waitForFunction(id=>state.detail?.run.run_id===id&&state.detail.run.status==='SUCCEEDED'&&!state.busy,
      id,{timeout:30000});
    await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===progressPath&&r.ok()),page.goBack()]);
    await field('notice').filter({hasText:'已不符合当前筛选条件'}).waitFor();await settle();
    const remaining=order.slice(index+1);
    check(index?'最后一项完成后返回空结果，焦点留在搜索框':'第一项完成后不误选另一项，保留计划深链和筛选',
      new URL(page.url()).hash===address.hash&&await active()==='daily-progress-query'&&await query.inputValue()==='仓库'&&
      await source.inputValue()==='pending'&&await filter('action').getAttribute('aria-pressed')==='true'&&
      same(await rows(),remaining)&&same(await counts(),['2',String(remaining.length),'0',String(index+1),'0']));
  }
  await capture('progress-return-no-match');
  await field('clear').click();
  const cleared=await field('notice').isHidden()&&same(await rows(),order)&&
    await status(order[0])==='SUCCEEDED'&&await status(order[1])==='SUCCEEDED';
  await source.selectOption('changed');
  check('清除条件后提示消失并找回两项已完成任务，只有工作台启动写入，计划快照仍为待启动',
    cleared&&same(await rows(),order)&&
    same(otherReads,['GET','GET','GET'])&&same(writes.slice(previousWrites),order.map(id=>'/api/runs/'+id+'/resume'))&&
    same(await page.evaluate(path=>api(path),'/api/daily-plans/'+summary.id),summary));
});
