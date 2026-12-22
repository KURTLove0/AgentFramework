/* Resolve concurrent edits to individual schedule dates in a real calendar.
   Keep the peer's saved version separate from the editing window's requests. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-merge-dates',async({page,at,check,settle,sizes,capture})=>{
  const path='/api/workspace-schedule';
  const initial=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'交接复核员',description:'核对交接凭据',runtime:'mock',
      model:'',options:{},prompt:'核对交接清单。',skills:[],mcp_servers:[],revision:0,definition});
    const tasks=['上午核对到货明细','下午汇总未办事项'].map((goal,i)=>({
      agent_id:agent.id,agent_revision:agent.revision,goal,change_id:'handover-'+i,
      execution_mode:'conversation',consent:i===0,grant:false,mcp_consent:i===1,
      weekdays:[1,2,3,4,5,6,7],date_overrides:{}}));
    const timezone=[23,0].includes(new Date().getUTCHours())?'Asia/Shanghai':'UTC';
    const saved=await api(path,{revision:0,enabled:false,auto_start:false,timezone,daily_time:'09:30',tasks});
    navigate('daily');
    return saved;
  },path);
  const ready=revision=>page.waitForFunction(v=>state.view==='daily'&&!state.busy&&
    !state.operationSettingsFeedback?.refreshing&&state.dailyOperations?.settings.revision===v,revision);
  await ready(1);
  await sizes(1440,'light','100%',900);
  const peer=await page.context().newPage(),errors=[];
  peer.on('pageerror',error=>errors.push(error.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  const read=()=>peer.evaluate(path=>api(path),path);
  const update=settings=>peer.evaluate(({path,settings})=>api(path,settings),{path,settings});
  const [,a,b,c,d,e,f]=(await read()).upcoming.map(item=>item.day);
  const posts=[];
  page.on('request',r=>{
    const name=new URL(r.url()).pathname;
    if(r.method()==='POST'&&(name===path||name.startsWith('/api/daily-plans')))
      posts.push({path:name,body:r.postDataJSON()});
  });
  const dialog=at('#operations-dialog'),input=at('#daily-date-input'),undo=at('#daily-date-undo');
  const save=at('#operations-form [type=submit]'),verify=at('#operations-check'),current=at('#operations-current');
  const openReview=at('#daily-merge-open-dates'),merge=at('#daily-merge'),apply=at('#daily-merge-apply');
  const box=n=>at('#daily-date-task-'+n);
  const pending=()=>at('#daily-date-changes [data-adjust-day]:has(strong)').evaluateAll(rows=>rows.map(row=>row.dataset.adjustDay));
  const choice=(n,day,side)=>merge.locator('[data-merge-kind="date"][data-merge-number="'+n+
    '"][data-merge-day="'+day+'"] [data-merge-choice="'+side+'"]');
  const edit=async day=>{
    if(!await at('#daily-week').isVisible())await at('#daily-week-toggle').click();
    await at('button[data-week-day="'+day+'"]').click();
    await at('#daily-date-edit').click();
    await input.waitFor();
    await settle();
  };
  const go=async day=>{
    await input.fill(day);
    await input.blur();
    await settle();
  };
  const submit=async()=>{
    const [result]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==='POST'),save.click()]);
    return result;
  };
  const conflict=async remote=>{
    const result=await submit();
    await verify.click();
    await current.waitFor();
    await settle();
    check('日期草稿写入冲突后只读核对 v'+remote.revision+'，保留草稿并锁定保存',
      result.status()===409&&result.request().postDataJSON().revision===remote.revision-1&&
      await save.isDisabled()&&await input.isDisabled()&&!await merge.count()&&
      (await current.innerText()).includes('v'+remote.revision)&&same((await read()).settings,remote));
  };
  const resume=async()=>{
    await apply.click();
    await current.waitFor({state:'hidden'});
    await settle();
  };

  // The same task has disjoint edits on A/B. On C and D an explicit
  // inclusion and an explicit exclusion compete for the same day and task.
  await edit(a);
  await box(1).uncheck();
  await go(c);
  await box(1).uncheck();
  await go(d);
  await box(2).uncheck();
  check('三个日期暂存本页修改，原撤销记录可用',same(await pending(),[a,c,d])&&await undo.isVisible());
  const second=await update({...initial,tasks:[
    {...initial.tasks[0],date_overrides:{[b]:false,[c]:true}},
    {...initial.tasks[1],date_overrides:{[d]:true}}]});
  await conflict(second);
  const summary=await current.innerText();
  check('先展示当前已保存版本，未把本页独有的日期混入对方安排',
    !summary.includes(a)&&summary.includes(b)&&summary.includes(c)&&summary.includes(d)&&
    await openReview.isVisible()&&!await box(2).isChecked());
  await openReview.press('Enter');
  await merge.waitFor();
  await settle();
  check('每项任务按具体日期核对，不同日期自动保留，只有两处重叠需要选择',
    await merge.locator('[data-merge-choice][aria-pressed=false]').count()===4&&
    await apply.isDisabled()&&await choice(1,c,'local').isVisible()&&await choice(2,d,'remote').isVisible());
  await capture('calendar-choices');
  await choice(1,c,'local').click();
  await at('#daily-merge-jump').press('Enter');
  check('保留首处本页跳过后，键盘可定位到另一处待选日期',
    await choice(1,c,'local').getAttribute('aria-pressed')==='true'&&await apply.isDisabled()&&
    await choice(2,d,'local').evaluate(button=>button===document.activeElement));
  await choice(2,d,'remote').click();
  check('另一项采用已保存的单独安排，尚未提交修改',
    await choice(2,d,'remote').getAttribute('aria-pressed')==='true'&&await apply.isEnabled()&&posts.length===1);
  await resume();
  check('返回日期编辑器时以 v2 为准重新计算待保存日期，清空旧撤销记录',
    await input.isEnabled()&&await save.isEnabled()&&await undo.isHidden()&&
    same(await pending(),[a,c])&&(await at('#daily-date-summary').innerText()).includes('2 个日期待保存')&&
    same((await read()).settings,second)&&posts.length===1);
  await at('#daily-date-jump').click();
  await capture('calendar-merged');
  check('合并后仍有日期要保存时提醒用户保留输入',
    !await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))));
  await go(b);
  check('同一任务在另一窗口单独跳过的日期也已载入',!await box(1).isChecked()&&await box(2).isChecked());
  await go(d);
  check('重叠日期保留对方显式安排，区别于按周安排',await box(2).isChecked()&&
    (await at('#daily-date-status-2').innerText()).includes('单独安排'));
  await go(e);
  await box(2).uncheck();
  await undo.click();
  check('新修改可以单独撤销，合并结果仍受保护',await undo.isHidden()&&await box(2).isChecked()&&same(await pending(),[a,c]));
  await page.keyboard.press('Escape');
  await at('#confirm-dialog [data-close]').first().click();
  check('取消放弃后保留合并草稿',await save.isEnabled()&&same(await pending(),[a,c])&&posts.length===1);
  const third={...second,revision:3,tasks:[{...second.tasks[0],date_overrides:{[a]:false,[b]:false,[c]:false}},second.tasks[1]]};
  const result=await submit();
  await dialog.waitFor({state:'hidden'});
  await ready(3);
  check('一次明确保存得到 v3，提交、回执与服务端读回的全部安排和权限一致',
    result.ok()&&same(await result.json(),third)&&same((await read()).settings,third)&&
    posts.length===2&&same(posts[1],{path,body:{...third,revision:2}}));

  // Keeping only the already-saved values is a clean draft.
  await edit(e);
  await box(1).uncheck();
  const fourth=await update({...third,tasks:[{...third.tasks[0],
    date_overrides:{...third.tasks[0].date_overrides,[e]:true}},third.tasks[1]]});
  await conflict(fourth);
  await openReview.click();
  await choice(1,e,'remote').click();
  await resume();
  check('全部采用已保存版本时没有待保存项，不能重复写入',
    await input.isEnabled()&&await save.isDisabled()&&await undo.isHidden()&&!(await pending()).length&&
    await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))));
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  check('干净草稿关闭无需确认，也不产生额外版本',
    await at('#confirm-dialog').isHidden()&&posts.length===3&&same((await read()).settings,fourth));

  await page.reload();
  await ready(4);
  await edit(f);
  await box(2).uncheck();
  const fifth=await update({...fourth,daily_time:'12:15'});
  await conflict(fifth);
  check('执行时间变化时只读展示新时间，不允许沿用原日期草稿',
    (await current.innerText()).includes('12:15')&&!await openReview.count()&&!await apply.count());
  await page.keyboard.press('Escape');
  await at('#confirm-submit').click();
  await dialog.waitFor({state:'hidden'});
  const final=await read();
  check('放弃不兼容草稿保留 v5，全程未生成计划、派发或创建新任务',
    posts.every(p=>p.path===path)&&same(posts.map(p=>p.body.revision),[1,2,3,4])&&
    same(final.settings,fifth)&&!final.plans.length&&!errors.length&&
    await peer.evaluate(async()=>(await api('/api/runs')).counts.total===1));
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
