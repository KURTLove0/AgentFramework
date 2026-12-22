/* Batch processing must not edit task content, notes, authorization or archives. */
'use strict';
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reminder-batch',async({page,first,at,check,settle,sizes,capture,active,geometry})=>{
 const dialog=at('#task-reminders-dialog'),open=at('#workbench-reminders'),entry=at('#reminder-batch');
 const field=id=>at('#reminder-batch-'+id),search=at('#reminder-search'),back=at('#reminder-back');
 const rows=at('input[data-batch-reminder]'),box=id=>at('input[data-batch-reminder="'+id+'"]');
 const waitList=async()=>{await at('#reminder-refresh[aria-busy=false]').waitFor();await settle();};
 const tap=async el=>{await el.press('Enter');await settle();};
 const escape=async()=>{await page.keyboard.press('Escape');await settle();};
 const read=path=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
 const records=async()=>Object.fromEntries((await read('/api/task-reminders')).items.map(r=>[r.task_id,r.reminder]));
 const titles=['东库 · 核对周一交接清单','西库 · 补齐两张入库单','南库 · 安排下周复核','北库 · 工作日盘点','确认运输计划'];
 const notes=['核对装车 01 号单据。\n确认签收人并保留凭证。','收齐签字后交给财务，原纸件归档。','比对仓库现存和出库数量。','已收到回执。','保持原定时间。'];
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'Asia/Kathmandu'});
 const {ids,future}=await page.evaluate(async({first,titles,notes})=>{
  const agent=state.detail.run.snapshot.agent_profile,ids=[first],now=Math.floor(Date.now()/1000);
  const future=reminderTime.quick('tomorrow');
  for(const goal of titles.slice(1)){
   const {run}=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
   ids.push(run.run_id);
  }
  for(const [i,id] of ids.entries()){
   await api('/api/tasks/'+id+'/name',{name:titles[i],revision:0});
   const t=[now-90001,now-3033,future,now-8600,now-150][i];
   const payload={revision:0,status:'scheduled',due_at:t,note:notes[i]};
   await api('/api/tasks/'+id+'/reminder',payload);
   if(i===3)await api('/api/tasks/'+id+'/reminder',{...payload,revision:1,status:'completed'});
  }
  return {ids,future};
 },{first,titles,notes});
 const [,archived,sameDate,alreadyDone,outside]=ids;
 await waitForFinishedTasks(page,ids);
 await page.evaluate(async id=>{
  await api('/api/tasks/'+id+'/archive',{revision:0,archived:true});navigate('workbench');
 },archived);
 await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.busy);
 const tasks=()=>page.evaluate(async ids=>Promise.all(ids.map(async id=>{
  const {conversation,run,archive,task_name}=await api('/api/tasks/'+id);
  return {revision:conversation.revision,turns:conversation.turns,run,archive,task_name};
 })),ids);
 const original=await records(),before=await tasks(),posts=[],writes=[];
 page.on('request',request=>{
  if(['GET','HEAD'].includes(request.method()))return;
  const path=new URL(request.url()).pathname;
  if(request.method()==='POST'&&path==='/api/task-reminders/batch')posts.push(request.postDataJSON());
  else writes.push(path);
 });
 const count=async n=>{
  await page.waitForFunction(n=>document.getElementById('workbench-reminders').getAttribute('aria-label').includes(n+' 项已到期'),n);
  return (await read('/api/attention')).due_reminder_count===n;
 };
 const layouts=async pane=>{
  for(const [width,height,theme,scale] of [[1440,900,'light','100%'],[1024,600,'dark','200%'],[1280,800,'dark','100%'],[1920,1080,'light','200%']]){
   await sizes(width,theme,scale,height);await settle();
   const g=await dialog.evaluate(d=>{
    const visible=el=>el.getClientRects().length>0;
    const action=[...d.querySelectorAll('.dialog-head button,.dialog-foot button,.reminder-batch-bar button')].filter(visible);
    const outside=action.filter(b=>{
     const r=b.getBoundingClientRect();
     return r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight||
      !b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }).map(b=>b.id);
    const scroll=[...d.querySelectorAll('#reminder-list,#reminder-batch-list,#reminder-batch-summary,#reminder-batch-options')].filter(visible);
    const overflow=[d,...scroll,...action].filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id);
    return {outside:outside.length>0,overflow:overflow.length>0,affected:[...outside,...overflow],
     bodyHeight:Math.min(...scroll.map(el=>el.clientHeight)),font:parseFloat(getComputedStyle(action.at(-1)).fontSize)};
   });
   geometry.push({pane,width,height,theme,scale,...g});
   if(width===1440||width===1024)await capture(pane+'-'+width);
   if(g.outside||g.overflow||g.bodyHeight<96)console.error({pane,width,...g});
   check(pane+' '+width+' × '+height+' '+scale+' 可见操作无裁切，正文可滚动',
    !g.outside&&!g.overflow&&g.bodyHeight>=96&&g.font>=14*parseInt(scale,10)/100);
  }
  await sizes(1440,'light','100%',900);
 };
 await open.click();await waitList();
 check('待处理和已完成均可查看，初始到期计数正确',await count(3)&&await entry.isEnabled());
 await at('[data-reminder-filter=completed]').click();
 check('已完成列表不能重复批量处理',await entry.isDisabled());
 await at('[data-reminder-filter=all]').click();
 await search.fill('库');await settle();
 await layouts('directory');
 await tap(entry);await field('view').waitFor();
 check('沿用筛选，不含完成或隐藏项，默认无选择',await rows.count()===3&&
  !await box(alreadyDone).count()&&!await box(outside).count()&&await field('review').isDisabled()&&
  !await at('input[data-batch-reminder]:checked').count()&&!posts.length);
 check('已归档任务可选并有提示',(await box(archived).locator('..').innerText()).includes('已归档'));
 await page.keyboard.press('Space');await page.keyboard.press('ArrowDown');await page.keyboard.press('Space');
 check('上下键与空格可连续勾选',await box(first).isChecked()&&await box(archived).isChecked()&&
  await box(archived).evaluate(el=>el===document.activeElement));
 await page.keyboard.press('End');await page.keyboard.press('Space');await page.keyboard.press('Home');
 check('首尾跳转不改变勾选顺序',await box(first).evaluate(el=>el===document.activeElement)&&await box(sameDate).isChecked());
 await field('clear').click();check('清空后不能提交',await field('review').isDisabled());
 await field('all').click();
 await field('time').fill('2020-03-01T10:00');await tap(field('review'));
 check('拒绝过去的时间并聚焦输入，仍未提交',await active()==='reminder-batch-time'&&
  (await at('#reminder-error').innerText()).includes('晚于')&&!posts.length);
 await field('hour').click();
 const hour=Math.floor((Date.parse((await field('time').inputValue())+':00+05:45')-Date.now())/60000);
 check('一小时后使用实际经过时间',hour===59||hour===60);
 await field('week').click();const week=await field('time').inputValue();
 await field('tomorrow').click();
 check('明天和下周按本机日期计算并显示偏移',week.endsWith('T09:00')&&
  Date.parse(week+':00+05:45')===future*1000+6*86400000&&
  (await field('zone').textContent()).includes('UTC+05:45'));
 await layouts('selection');
 await tap(field('review'));await field('submit').waitFor();
 const list=field('rows');
 check('逐项列出原时间、备注和未变项，提交只计入实际更改项',await list.locator('li').count()===3&&
  (await list.textContent()).includes(notes[1])&&(await list.textContent()).includes('时间相同')&&
  (await field('submit').innerText()).includes('2 项')&&!posts.length&&same(await records(),original));
 await escape();
 check('核对时按 Esc 返回调整并保留选择与时间',await field('review').isVisible()&&await box(archived).isChecked()&&
  Date.parse(await field('time').inputValue()+':00+05:45')===future*1000);
 await tap(field('review'));await field('submit').waitFor();await layouts('review');
 await tap(field('submit'));await field('result').waitFor();
 const changed=await records();
 check('一次请求改期两条，未变项不增版本，角标同步',posts.length===1&&posts[0].items.length===3&&
  posts[0].action==='reschedule'&&posts[0].due_at===future&&await count(1)&&
  [first,archived].every(id=>changed[id].due_at===future&&changed[id].note===original[id].note&&changed[id].revision===2)&&
  [sameDate,alreadyDone,outside].every(id=>same(changed[id],original[id])));
 await capture('rescheduled');
 await field('undo').click();await escape();
 check('撤销需确认，Esc 保留处理结果',await field('result').isVisible()&&posts.length===1&&same(await records(),changed));
 await field('undo').click();await tap(field('submit'));await field('result').waitFor();
 const restored=await records();
 check('撤销恢复每条原时间和备注，包含原始秒数，原未变项仍不增版',await count(3)&&posts.length===2&&
  posts[1].original_id===posts[0].request_id&&posts[1].action==='undo'&&await field('undo').isHidden()&&
  [first,archived].every(id=>restored[id].due_at===original[id].due_at&&restored[id].note===original[id].note&&restored[id].revision===3)&&
  same(restored[sameDate],original[sameDate]));
 await tap(back);await waitList();
 check('返回目录恢复来源筛选和键盘入口',await search.inputValue()==='库'&&await active()==='reminder-batch');
 await at('[data-reminder-filter=due]').click();await tap(entry);
 await field('all').click();await tap(field('complete'));
 check('只选择已到期筛选内两条，完成不要求填写时间',await rows.count()===2&&await field('time').isHidden());
 await tap(field('review'));await field('submit').waitFor();
 await tap(field('submit'));await field('result').waitFor();await layouts('completed');
 const completed=await records();
 check('整批完成保留原时间和正文，筛选外到期提醒仍保留',await count(1)&&posts.length===3&&posts[2].action==='complete'&&
  !('due_at' in posts[2])&&[first,archived].every(id=>completed[id].status==='completed'&&
    completed[id].due_at===original[id].due_at&&completed[id].note===original[id].note)&&same(completed[outside],original[outside]));
 await field('undo').click();await tap(field('submit'));await field('result').waitFor();
 const final=await records();
 check('撤销完成后重新到期，再次撤销入口隐藏',await count(3)&&await field('undo').isHidden()&&posts.length===4&&
  [first,archived].every(id=>final[id].status==='scheduled'&&final[id].revision===5)&&ids.every(id=>final[id].note===original[id].note));
 await escape();await waitList();await escape();
 check('回到工作台入口，批量请求不发送标题和备注，未写入其他服务',await active()==='workbench-reminders'&&!writes.length&&
  !posts.some(p=>[...titles,...notes].some(s=>JSON.stringify(p).includes(s))));
 check('所有任务历史、回复、归档和授权保持不变',same(await tasks(),before));
}).catch(error=>{console.error(error);process.exitCode=1;});
