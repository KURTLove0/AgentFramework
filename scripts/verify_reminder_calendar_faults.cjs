/* Export is read-only. Test races with other pages, expired sessions and
 * delayed browser operations against a disposable local mock workspace. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reminder-calendar-faults',async({page,first,at,active,check,settle,capture,sizes})=>{
 const catalog='/api/task-reminders',path='/api/tasks/'+first+'/reminder';
 const secret='PRIVATE-REVIEW-452',note=secret+' <img id=calendar-risk> 📦\nBEGIN:VEVENT\nEND:VEVENT';
 const dialog=at('#task-reminders-dialog'),entry=at('#workbench-reminders'),launch=at('#reminder-calendar');
 const button=at('#reminder-calendar-download'),titles=at('#reminder-calendar-titles'),notes=at('#reminder-calendar-notes');
 const preview=at('#reminder-calendar-preview'),status=at('#reminder-status'),error=at('#reminder-error');
 const {space,token,target}=await page.evaluate(async()=>{
  const other=await api('/api/workspaces',{name:'独立日历',business:'模拟',scenario:'跟进',description:'',revision:0});
  await loadWorkspaces();navigate('workbench');
  return {space:state.workspaceId,token:state.meta.csrf_token,target:other.id};
 });
 await page.waitForFunction(()=>state.view==='workbench'&&!state.busy&&!state.selected);
 const client=async(body,url=path)=>{
  const response=await page.context().request.fetch(new URL(url,page.url()).href,{
   headers:{'X-Agent-Workspace':space,'X-Agent-Token':token},method:body?'POST':'GET',data:body
  });
  if(!response.ok())throw Error('fixture response '+response.status());
  return response.json();
 };
 const saved=(await client(undefined,catalog)).now;
 const schedule=async(revision,text=note,due=saved+86400)=>client({revision,status:'scheduled',note:text,due_at:due});
 await schedule(0);
 const reads=[],writes=[],leaks=[],downloads=[];
 page.on('download',d=>downloads.push(d.suggestedFilename()));
 page.on('console',m=>{if(m.text().includes(secret))leaks.push('console');});
 page.on('request',req=>{
  const url=new URL(req.url());
  if(req.url().includes(secret)||req.postData()?.includes(secret))leaks.push('request');
  if(!['GET','HEAD'].includes(req.method()))writes.push(url.pathname);
  if(url.pathname===catalog)reads.push(!url.search&&req.headers()['x-agent-token']===token&&
   req.headers()['x-agent-workspace']===space);
 });
 const safe=async()=>!leaks.length&&!writes.length&&!downloads.length&&!await at('#calendar-risk').count()&&
  await page.evaluate(s=>!JSON.stringify([location.href,document.title,history.state,localStorage,sessionStorage]).includes(s),secret);
 const once=handler=>page.route(url=>url.pathname===catalog,handler,{times:1});
 const ready=async()=>{await at('#reminder-refresh[aria-busy=false]').waitFor();await settle();};
 const show=async()=>{await launch.click();await button.waitFor();await settle();};
 const act=async()=>{
  await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===catalog),button.click()]);
  await page.waitForFunction(()=>document.querySelector('#reminder-calendar-download')?.getAttribute('aria-busy')!=='true');
  await settle();
 };
 const hold=async(kind='read')=>{
  await page.evaluate(({kind,catalog})=>{
   const obj=kind==='read'?window:crypto.subtle,key=kind==='read'?'fetch':'digest';
   const original=obj[key];
   obj[key]=async(...args)=>{
    if(key==='fetch'&&new URL(args[0],location.href).pathname!==catalog)return original.apply(obj,args);
    obj[key]=original;
    if(key==='fetch')args[1]={...args[1],signal:undefined};
    const result=await original.apply(obj,args);
    return new Promise(resolve=>{window.releaseCalendar=()=>{
     delete window.releaseCalendar;resolve(result);
    };});
   };
  },{kind,catalog});
  await button.evaluate(b=>{b.click();b.click();});
  await page.waitForFunction(()=>!!window.releaseCalendar);
  return async()=>{await page.evaluate(()=>releaseCalendar());await settle();};
 };

 await sizes(1024,'dark','200%',600);
 await entry.click();await ready();await show();
 await titles.check();await notes.check();
 check('备注中的标签与日历标记只作为预览文字，未出现在地址、存储或控制台',
  (await preview.textContent()).includes(note)&&await safe());
 const fail=status=>once(route=>route.fulfill({status,json:{error:secret}}));
 await fail(503);await act();
 check('下载前读取失败时保留勾选和预览，可显式重试',
  (await error.innerText()).includes('未下载')&&await button.isEnabled()&&await titles.isChecked()&&
  await notes.isChecked()&&(await preview.textContent()).includes(note)&&await safe());
 await capture('calendar-retry');
 const original=await client(undefined,catalog);
 for(const [name,json] of [
  ['重复编号',{...original,items:[...original.items,...original.items]}],
  ['错误时间',{...original,now:'昨天'}],
  ['残缺记录',{...original,items:[{...original.items[0],reminder:{revision:1}}]}]
 ]){
  await once(route=>route.fulfill({json}));await act();
  check(name+'不能作为下载依据',(await error.innerText()).includes('未下载')&&await button.isEnabled()&&await safe());
 }
 const before=reads.length,releaseRead=await hold();
 check('连续点击只核对一次，核对期间锁定勾选、批量选择和下载',
  reads.length===before+1&&await button.isDisabled()&&await titles.isDisabled()&&await notes.isDisabled()&&
  await at('[data-calendar-task]').isDisabled()&&await at('#reminder-calendar-clear').isDisabled());
 await page.keyboard.press('Escape');await ready();await show();await releaseRead();
 check('退出并重新打开同一窗口后，上一次核对的迟到响应不会触发下载',
  !await titles.isChecked()&&!await notes.isChecked()&&await button.isEnabled()&&await safe());
 const releaseDigest=await hold('build');
 await at('#reminder-back').click();await ready();await show();
 const count=reads.length;
 await releaseDigest();
 check('文件构建结束时原窗口已失效，不再发出核对请求或下载',reads.length===count&&await safe());

 const revised=await schedule(1,'另一端改期后的备注',saved+172800);
 await act();await ready();
 check('另一端修改时间和备注后中止下载，回到最新列表并要求重新选择',
  await active()==='reminder-calendar'&&(await status.innerText()).includes('未下载')&&
  (await at('#reminder-text').innerText())===revised.reminder.note&&!(await dialog.textContent()).includes(secret)&&await safe());
 await capture('calendar-stale');
 await show();await schedule(2,note);await schedule(3,revised.reminder.note,revised.reminder.due_at);
 await act();await ready();
 check('改回相同内容后仍核对版本，旧选择不能直接导出',(await status.innerText()).includes('未下载')&&await safe());
 await show();await client({revision:4,status:'completed',note:revised.reminder.note,due_at:revised.reminder.due_at});
 await act();await ready();
 check('已完成的提醒不再允许从旧预览下载',await launch.isDisabled()&&await safe());
 await schedule(5);await at('#reminder-refresh').click();await ready();await show();
 await client({revision:6,status:'none',note:'',due_at:null});await act();await ready();
 check('取消后不再显示旧备注，目录为空时不能导出',
  await launch.isDisabled()&&!await at('[data-reminder-task]').count()&&!(await dialog.textContent()).includes(secret)&&await safe());
 const refreshed=await schedule(7);
 await at('#reminder-refresh').click();await ready();await show();
 await once(route=>route.fulfill({json:{now:refreshed.reminder.due_at,items:[refreshed]}}));await act();await ready();
 check('服务端核对时刚好到期的提醒不会写入文件',(await status.innerText()).includes('未下载')&&await safe());
 // Move the clock for this page only. No changes to the system time.
 const advance=()=>page.evaluate(()=>{
  const old=Date.now;window.restoreClock=()=>{Date.now=old;};
  Date.now=()=>old()+86401000;
 });
 await show();
 const late=await hold();
 await advance();await late();await ready();await page.evaluate(()=>restoreClock());
 check('已返回的服务时间早于实际下载时间，迟到的核对结果不能导出已到期项',
  (await status.innerText()).includes('未下载')&&await safe());
 // The directory re-opened while the page clock was a day fast. Rebase
 // on the server after restoring it, before starting a separate jump.
 await at('#reminder-refresh').click();await ready();
 await show();await advance();
 await button.click();await settle();await page.evaluate(()=>restoreClock());
 check('长时间停留后导出时会重新判断到期状态，不发出空日历',
  await button.isDisabled()&&!await at('[data-calendar-task]').count()&&(await status.innerText()).includes('到期')&&await safe());
 await at('#reminder-back').click();await ready();await show();

 await page.evaluate(()=>{
  const create=URL.createObjectURL;URL.createObjectURL=()=>{URL.createObjectURL=create;throw Error('blocked');};
 });
 await act();
 check('浏览器拒绝创建文件后提示重试，没有错误地报告下载成功',
  (await error.innerText()).includes('未能开始下载')&&await button.isEnabled()&&await safe());
 await fail(401);await act();await dialog.waitFor({state:'hidden'});
 check('会话失效立即关闭窗口并清空内容',!await dialog.textContent()&&await safe());
 await entry.click();await ready();await show();
 await notes.check();await hold();
 check('所有核对均为本空间已认证的只读请求，无额外写入或敏感内容外传',
  reads.length>10&&reads.every(Boolean)&&await safe());
 await page.evaluate(id=>{void switchWorkspace(id);},target);
 await page.waitForFunction(id=>state.connected&&!state.busy&&state.workspaceId===id&&state.view==='workbench',target);
 await entry.click();await ready();
 check('切换真实工作空间后没有旧日历内容、勾选或自动下载',
  await launch.isDisabled()&&!await dialog.locator('[data-reminder-task]').count()&&
  !(await dialog.textContent()).includes(secret)&&!downloads.length&&!leaks.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
