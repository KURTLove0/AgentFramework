/* Maximum-length goals, a retired agent and a stale picker in a second tab. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-shelf-capacity',async({page,at,first,check,settle,sizes,capture,geometry})=>{
  const path='/api/task-shelf';
  const read=()=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
  const {items,active}=await page.evaluate(async({path,first})=>{
    const {agents:[agent]}=await api('/api/agents');
    let result;
    for(let n=1;n<=60;n++){
      const prefix='第 '+n+' 份交接记录\n',suffix='\n复核码 C'+String(n).padStart(3,'0')+'  ';
      const goal=prefix+'备货记录与次日安排\n'.repeat(220).slice(0,2000-prefix.length-suffix.length)+suffix;
      result=await api(path,{action:'stash',request_id:crypto.randomUUID(),revision:null,
        draft:{goal,agent_id:agent.id,source_run_id:first,max_steps:24,max_wall_seconds:120,step:0,planner:'mock'}});
    }
    await api('/api/agents/'+agent.id+'/archive',{revision:agent.revision,archived:true});
    navigate('workbench');
    return result;
  },{path,first});
  check('60 份长目标均已保存且未占用自动草稿',items.length===60&&items.every(i=>i.draft.goal.length===2000)&&active.draft===null);
  const latest=items[0],oldest=items.at(-1);
  const peer=await page.context().newPage();
  const requests=[],errors=[];
  peer.on('pageerror',e=>errors.push(e.message));
  for(const tab of [page,peer])tab.on('request',req=>{
    if(req.method()==='POST')requests.push({path:new URL(req.url()).pathname,body:req.postDataJSON()});
  });
  const open=async tab=>{
    await tab.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
    await tab.locator('#workbench-task-shelf').click();
    await tab.locator('#task-shelf-list button').last().waitFor();
  };
  await peer.goto(page.url().split('#')[0]+'#/workbench');
  await sizes(1024,'dark','200%',600);
  await open(peer);await open(page);
  const list=at('#task-shelf-list'),text=at('#task-shelf-text'),search=at('#task-shelf-search');
  const selected=tab=>tab.locator('#task-shelf-list [aria-pressed=true]').getAttribute('data-shelf-id');
  check('两个标签页读到相同的完整目录',await list.locator('button').count()===60&&
    await peer.locator('#task-shelf-list button').count()===60&&await selected(page)===latest.id&&await selected(peer)===latest.id);
  check('最早和最近的两份目标可区分',latest.draft.goal.endsWith('C060  ')&&oldest.draft.goal.endsWith('C001  '));
  await search.press('ArrowDown');await page.keyboard.press('End');await settle();
  check('按 End 跳到最早的暂存并显示原文',await selected(page)===oldest.id&&
    await text.textContent()===oldest.draft.goal&&await list.evaluate(el=>el.scrollTop>0));
  await page.keyboard.press('Home');await settle();
  check('按 Home 回到最新一份，长目标不会串行',await selected(page)===latest.id&&await text.textContent()===latest.draft.goal);
  await search.fill('c001');await settle();
  check('以末尾复核码搜索只匹配最早一份',await list.locator('button').count()===1&&await selected(page)===oldest.id);
  const measurements=await text.evaluate(el=>{
    const area=el.getBoundingClientRect(),marker=el.querySelector('mark').getBoundingClientRect();
    return {height:el.clientHeight,overflow:el.scrollWidth>el.clientWidth+1,scrollTop:el.scrollTop,
      matchVisible:marker.top>=area.top-1&&marker.bottom<=area.bottom+1};
  });
  geometry.push(measurements);
  check('短屏 200% 字号下直接定位文末命中，预览无需横向滚动',
    measurements.scrollTop>0&&measurements.matchVisible&&!measurements.overflow);
  check('搜索标注不改变正文和尾部空格',await text.textContent()===oldest.draft.goal);
  await capture('shelf-60-match');
  await peer.locator('#task-shelf-search').fill('C001');
  check('第二页选中相同目标，搜索本身没有写入',await selected(peer)===oldest.id&&!requests.length);
  await at('#task-shelf-resume').click();await at('#task-goal').waitFor();await settle();
  const after=await read();
  check('仅首次取回成功，未改变余下 59 份',same(after.items,items.slice(0,-1))&&
    same(after.active.draft,oldest.draft)&&after.active.revision===active.revision+1);
  check('原智能体已归档，取回时保留目标和来源并清空选择',await at('#task-goal').inputValue()===oldest.draft.goal&&
    await at('#task-agent').inputValue()===''&&await page.evaluate(id=>taskJourney.sourceRun?.run_id===id,first));
  await capture('shelf-60-agent');
  const [conflict]=await Promise.all([peer.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='POST'),
    peer.locator('#task-shelf-resume').click()]);
  await peer.locator('#task-shelf-empty').filter({hasText:'没有匹配'}).waitFor();
  check('另一个标签页取回同一份时提示冲突，更新目录并保留搜索词',conflict.status()===409&&
    await peer.locator('#create-dialog').isHidden()&&await peer.locator('#task-shelf-search').inputValue()==='C001');
  check('冲突处理结束后两处内容仍与首次取回的结果一致',same(await read(),after)&&await at('#task-goal').inputValue()===oldest.draft.goal);
  check('两次取回均指向同一份，没有自动选择、提交或改写任务',
    requests.length===2&&requests.every(r=>r.path===path&&r.body.action==='resume'&&r.body.id===oldest.id)&&
    requests[0].body.request_id!==requests[1].body.request_id&&errors.length===0);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
