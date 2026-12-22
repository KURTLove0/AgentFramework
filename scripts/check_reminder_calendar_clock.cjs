/* An actual deadline passes with two reminders selected. Use the machine's
 * real clock, the mock runtime and a second, concurrent API client. */
'use strict';
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');

verifyQueuedMessages('calendar-clock',async({page,at,first,check,settle,sizes,capture,gate,fs})=>{
 const catalog='/api/task-reminders',entry=at('#workbench-reminders'),launch=at('#reminder-calendar');
 const all=at('#reminder-calendar-all'),download=at('#reminder-calendar-download');
 const preview=at('#reminder-calendar-preview'),status=at('#reminder-status');
 const box=id=>at('input[data-calendar-task="'+id+'"]');
 const origin=page.url();
 const {second,headers}=await page.evaluate(async()=>{
  const a=state.detail.run.snapshot.agent_profile;
  const {run}=await api('/api/tasks',{goal:'核实船期及卸货地点',agent_id:a.id,agent_revision:a.revision,
   request_id:crypto.randomUUID(),clear_draft:false});
  navigate('workbench');
  return {second:run.run_id,headers:{'X-Agent-Workspace':state.workspaceId,'X-Agent-Token':state.meta.csrf_token}};
 });
 await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
 await waitForFinishedTasks(page,[second]);
 const peer=async(route=catalog,data)=>{
  const response=await page.context().request.fetch(new URL(route,origin).href,{headers,method:data?'POST':'GET',data});
  if(!response.ok())throw Error('fixture API '+response.status());
  return response.json();
 };
 const save=(id,due_at,note,revision=0)=>peer('/api/tasks/'+id+'/reminder',{due_at,note,revision,status:'scheduled'});
 const ready=async()=>{await at('#reminder-refresh[aria-busy=false]').waitFor();await settle();};
 await sizes(1024,'dark','200%',600);
 const now=(await peer()).now;
 const future=await save(second,now+7200,'变更前 · 计划 A'),soon=await save(first,now+6,'只供过期测试');
 const downloads=[],writes=[];
 page.on('download',d=>downloads.push(d));
 page.on('request',r=>{if(!['GET','HEAD'].includes(r.method()))writes.push(r.method());});
 await entry.click();await ready();
 await launch.click();await all.click();await at('#reminder-calendar-notes').check();
 await box(first).focus();
 check('到期前两条均勾选且预览都包含相应备注',
  await box(first).isChecked()&&await box(second).isChecked()&&await preview.locator('article').count()===2&&
  (await preview.textContent()).includes(soon.reminder.note)&&(await preview.textContent()).includes(future.reminder.note));
 await box(first).waitFor({state:'detached',timeout:16000});await settle();
 const after=await peer();
 check('真实时钟跨过第一条的到期时刻，服务端的两条提醒都没有被修改',
  after.now>=soon.reminder.due_at&&[soon,future].every(saved=>same(after.items.find(r=>r.task_id===saved.task_id),saved)));
 check('移除到期项时焦点移至后一项，保留其勾选和备注选项并提示核对',
  await box(second).evaluate(b=>b===document.activeElement&&b.checked)&&await at('#reminder-calendar-notes').isChecked()&&
  await preview.locator('article').count()===1&&(await status.innerText()).includes('已移除到期')&&
  !(await preview.textContent()).includes(soon.reminder.note)&&(await preview.textContent()).includes(future.reminder.note));
 check('到期转换不会自动生成下载',!downloads.length&&!writes.length);
 await capture('calendar-real-time');
 const [file]=await Promise.all([page.waitForEvent('download'),download.press('Enter')]);
 const dest=path.join(path.dirname(gate),'remaining.ics');
 await file.saveAs(dest);
 const raw=(await fs.readFile(dest,'utf8')).replace(/\r\n /g,'');
 check('明确按下载后仅剩一条事件，内容与当前预览匹配',
  (raw.match(/BEGIN:VEVENT/g)||[]).length===1&&raw.includes(future.reminder.note)&&
  !raw.includes(soon.reminder.note)&&!raw.includes(future.title)&&!raw.includes(soon.title)&&downloads.length===1);

 await save(first,now+3600,'已重新安排',1);
 await at('#reminder-back').click();await ready();
 await launch.click();await all.click();await at('#reminder-calendar-titles').check();
 check('再次导出时未命名任务会显示其原始目标，备注仍需选择',
  (await preview.textContent()).includes(future.title)&&(await preview.textContent()).includes(soon.title)&&
  !(await preview.textContent()).includes(future.reminder.note));
 await peer('/api/tasks/'+second+'/name',{revision:0,name:'接货计划变更'});
 await download.click();await ready();
 check('另一页只改任务名也中止整批下载，目录显示最新名称',
  downloads.length===1&&(await status.innerText()).includes('未下载')&&
  (await at('#reminder-list').innerText()).includes('接货计划变更'));
 await launch.click();await all.click();await at('#reminder-calendar-notes').check();
 await save(second,now+10800,'调至下一班次',1);
 await download.click();await ready();
 check('只改一项的跟进时间也不会导出另一项或旧备注，要求重新选择',
  downloads.length===1&&(await status.innerText()).includes('未下载')&&(await at('#reminder-list').innerText()).includes('调至下一班次'));
 check('仅第二个客户端执行测试变更，浏览器没有提交写入',!writes.length);
}).catch(e=>{console.error(e);process.exitCode=1;});
