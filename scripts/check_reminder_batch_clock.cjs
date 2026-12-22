/* Real time boundary during the review step, plus a local DST gap. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reminder-batch-clock',async({page,first,at,check,active,settle,capture})=>{
 const zone=await page.context().newCDPSession(page);
 await zone.send('Emulation.setTimezoneOverride',{timezoneId:'America/New_York'});
 const field=id=>at('#reminder-batch-'+id);
 const path='/api/tasks/'+first+'/reminder';
 const before=await page.evaluate(async path=>{
  const row=await api(path,{revision:0,status:'scheduled',due_at:1700000001,note:'按原签收时间复核。'});
  navigate('workbench');return row;
 },path);
 const read=()=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
 const writes=[];
 page.on('request',r=>{if(!['GET','HEAD'].includes(r.method()))writes.push([new URL(r.url()).pathname,r.postDataJSON()]);});
 await at('#workbench-reminders').click();
 await at('#reminder-refresh[aria-busy=false]').waitFor();
 await at('#reminder-batch').click();await field('all').click();
 // Second Sunday in March. datetime-local permits the missing 02:30,
 // while the browser Date constructor normalises it to a later instant.
 const march=new Date(Date.UTC(2036,2,1));
 const missing='2036-03-'+String(8+(7-march.getUTCDay())%7).padStart(2,'0')+'T02:30';
 await field('time').fill(missing);await field('review').click();
 check('本机时区不存在的钟点不能自动改到其他时刻',
  (await at('#reminder-error').innerText()).includes('没有这个时间')&&
  await field('time').inputValue()===missing&&await active()==='reminder-batch-time'&&
  !writes.length&&same(await read(),before));
 const target=Math.ceil((Date.now()+8000)/60000)*60;
 const input=await page.evaluate(target=>reminderTime.local(target),target);
 await field('time').fill(input);await field('review').click();await field('submit').waitFor();
 check('未来整分钟可进入核对页，原设置未改写',Date.now()<target*1000&&!writes.length&&same(await read(),before));
 console.log('Awaiting real minute boundary '+new Date(target*1000).toISOString());
 await delay(Math.max(1,target*1000-Date.now()+2300));
 await field('submit').click();await field('review').waitFor();await settle();
 check('确认前到达目标时间，退回调整并保留勾选和原输入，不向服务提交',
  (await at('#reminder-error').innerText()).includes('时间已过')&&await active()==='reminder-batch-time'&&
  await at('[data-batch-reminder]').isChecked()&&await field('time').inputValue()===input&&
  !writes.length&&same(await read(),before));
 await capture('expired-during-review');
 await field('hour').click();await field('review').click();await field('submit').click();await field('result').waitFor();
 const after=await read();
 check('重新选择并确认后只保存一次，时间在未来，备注没有改变',
  writes.length===1&&writes[0][0]==='/api/task-reminders/batch'&&writes[0][1].action==='reschedule'&&
  after.reminder.due_at===writes[0][1].due_at&&after.reminder.due_at>target&&
  after.reminder.note===before.reminder.note&&after.reminder.revision===2);
}).catch(error=>{console.error(error);process.exitCode=1;});
