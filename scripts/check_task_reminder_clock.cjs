/* Optional live-clock and pagination check. Disposable data, real Chrome, no clock overrides. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

const started=performance.now();
verifyQueuedMessages('task-reminder-clock',async({page,at,first,check,capture,settle,sizes,active})=>{
  const catalog='/api/task-reminders',path=id=>'/api/tasks/'+id+'/reminder';
  const entry=at('#workbench-reminders'),field=name=>at('#reminder-'+name);
  const row=id=>at('button[data-reminder-task="'+id+'"]'),dialog=at('#task-reminders-dialog');
  const picks=()=>at('button[data-reminder-pick]').evaluateAll(nodes=>nodes.map(n=>n.dataset.reminderPick));
  const workbench=async p=>{
    await p.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
    await p.locator('#workbench-reminders').waitFor();
  };
  const load=async(p,action)=>{
    const [response]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname===catalog),action()]);
    await response.finished();await p.locator('#reminder-refresh[aria-busy="false"]').waitFor();
    return response.json();
  };
  const open=p=>load(p,()=>p.locator('#workbench-reminders').press('Enter'));
  const count=async n=>(await entry.getAttribute('aria-label')).includes(n+' 项已到期')&&
    (n===0?!await entry.locator('.inbox-count').count():await entry.locator('.inbox-count').innerText()===String(n));
  const nav=async n=>{
    const badge=at('#reminder-nav-count'),link=at('a[data-nav="workbench"]');
    const label='任务工作台'+(n?'，'+n+' 项跟进提醒已到期':'');
    return await link.getAttribute('aria-label')===label&&await link.getAttribute('title')===label&&
      (n?await badge.isVisible()&&await badge.textContent()===String(n):await badge.isHidden());
  };
  const filter=async(name,n)=>(await at('[data-reminder-filter="'+name+'"]').innerText()).endsWith(' '+n);
  const read=(p,url)=>p.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const selected=id=>row(id).getAttribute('aria-pressed').then(value=>value==='true');
  const ids=await page.evaluate(async first=>{
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const ids=[first];
    for(let n=1;n<=21;n++){
      const {run}=await api('/api/tasks',{goal:'核对第 '+n+' 批货物的发运时间及回执编号。',agent_id:agent.id,
        agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      const end=Date.now()+30000;
      for(;;){
        const {conversation}=await api('/api/tasks/'+run.run_id);
        const status=conversation.turns[0].status;
        if(status==='SUCCEEDED'&&!conversation.active)break;
        if(Date.now()>end||['FAILED','ERROR','CANCELLED','EXPIRED','NEEDS_REVIEW'].includes(status))
          throw Error('第 '+n+' 批模拟任务未能完成，状态为 '+status);
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      ids.push(run.run_id);
    }
    navigate('workbench');
    return ids;
  },first);
  await workbench(page);await sizes(1280,'light','100%',800);
  const snapshot=()=>page.evaluate(async ids=>{
    const records=[];
    for(const id of ids){
      const {conversation,archive}=await api('/api/tasks/'+id);
      records.push({id:conversation.id,revision:conversation.revision,archive,turns:conversation.turns.map(t=>
        [t.number,t.run_id,t.status,t.checkpoint_version,t.content,t.reply])});
    }
    return records;
  },ids);
  const before=await snapshot();
  check('22 个独立模拟根任务均已成功，且各自只有首轮对话',ids.length===22&&new Set(ids).size===22&&
    before.every((x,i)=>x.id===ids[i]&&x.turns.length===1&&x.turns[0][1]===x.id&&x.turns[0][2]==='SUCCEEDED'));

  const writes=[],errors=[];
  let reads=0;
  page.context().on('request',r=>{
    const url=new URL(r.url());
    if(!['GET','HEAD'].includes(r.method()))writes.push([r.method(),url.pathname]);
  });
  page.on('request',r=>{if(new URL(r.url()).pathname===catalog)reads++;});
  await open(page);
  await field('new').press('Enter');await field('more').waitFor();
  const firstPage=await picks();
  check('选择器首屏正好 20 个不同任务，仍可加载更多',firstPage.length===20&&
    new Set(firstPage).size===20&&await field('more').isEnabled());
  const [next]=await Promise.all([page.waitForResponse(r=>{
    const u=new URL(r.url());
    return u.pathname==='/api/task-reminders/targets'&&u.searchParams.get('limit')==='20'&&!!u.searchParams.get('cursor');
  }),field('more').press('Enter')]);
  await next.finished();await field('more').waitFor({state:'hidden'});await settle();
  const all=await picks(),extra=all[20];
  check('继续加载保留前 20 项，补齐余下两项，不漏项或重复',same(all.slice(0,20),firstPage)&&
    same([...all].sort(),[...ids].sort())&&same((await next.json()).runs.map(r=>r.run_id),all.slice(20)));
  check('焦点自动移至第二页首条且该项在可见区域内',await page.evaluate(extra=>{
    const node=document.activeElement,list=document.getElementById('reminder-options');
    const r=node.getBoundingClientRect(),box=list.getBoundingClientRect();
    return node.dataset.reminderPick===extra&&r.top>=box.top-1&&r.bottom<=box.bottom+1&&list.scrollTop>0;
  },extra));
  await capture('reminder-clock-page-two');
  await page.keyboard.press('Enter');await field('time').waitFor();
  await at('[data-reminder-quick="week"]').click();await field('note').fill('下周复查交接表中的缺项。');
  const initial=await load(page,()=>field('save').press('Enter'));
  check('从第二页实际创建一份未到期提醒',initial.items.length===1&&initial.items[0].task_id===extra&&
    initial.items[0].reminder.due_at>initial.now&&await selected(extra)&&await count(0));
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});

  const peer=await page.context().newPage();
  peer.on('pageerror',error=>errors.push(error.message));peer.setDefaultTimeout(10000);
  const [soon,later]=firstPage,phrase='核对装货单',note=phrase+'和承运人签字。\n与库区值班人员确认缺件情况。';
  const schedule=async(id,message)=>{
    const {now}=await read(peer,catalog);
    return peer.evaluate(({url,message,due})=>api(url,{revision:0,status:'scheduled',note:message,due_at:due}),
      {url:path(id),message,due:now+5});
  };
  try{
    await peer.goto(page.url());await workbench(peer);await page.bringToFront();
    const firstDue=await schedule(soon,note);
    const pending=await open(page);await row(soon).press('Enter');await settle();
    check('按服务端时间安排五秒后到期，目录与工作台初始均为未到期',
      pending.now<firstDue.reminder.due_at&&await filter('upcoming',2)&&await filter('due',0)&&
      await count(0)&&await field('date').getAttribute('data-kind')==='upcoming'&&await selected(soon));
    const preview=field('text');
    await preview.focus();
    await preview.evaluate((el,length)=>{
      getSelection().setBaseAndExtent(el.firstChild,0,el.firstChild,length);
    },phrase.length);
    const selection=()=>page.evaluate(()=>getSelection().toString());
    check('到期前可在原文中选取文字',await active()==='reminder-text'&&await selection()===phrase);
    const beforeClock=reads;
    await at('#reminder-date[data-kind="due"]').waitFor({timeout:15000});
    await settle();
    const due=await read(peer,catalog);
    check('目录保持打开时自动进入已到期分组，工作台和服务端计数同步',
      due.now>=firstDue.reminder.due_at&&await filter('due',1)&&await filter('upcoming',1)&&
      await count(1)&&(await read(peer,'/api/attention')).due_reminder_count===1&&
      await row(soon).locator('[data-kind="due"]').isVisible());
    check('跨过到期时刻不重读目录，不打断当前焦点、选中提醒或原文选区',reads===beforeClock&&
      await active()==='reminder-text'&&await selected(soon)&&await selection()===phrase&&await preview.textContent()===note);
    check('到期时侧栏徽章、标题和读屏名称同时显示准确数量',await nav(1));
    await capture('reminder-clock-due');

    await peer.bringToFront();await open(peer);
    await peer.locator('button[data-reminder-task="'+soon+'"]').press('Enter');
    const finished=await load(peer,()=>peer.locator('#reminder-done').press('Enter'));
    const completed=finished.items.find(r=>r.task_id===soon)?.reminder;
    check('另一标签页从目录完成该提醒，原到期时刻和备注不变',completed.status==='completed'&&
      completed.revision===2&&completed.note===note&&completed.due_at===firstDue.reminder.due_at);
    await page.bringToFront();
    const synced=await load(page,()=>field('refresh').press('Enter'));await settle();
    check('刷新保留当前任务和刷新按钮焦点，目录、工作台与另一页的完成状态一致',
      await active()==='reminder-refresh'&&await selected(soon)&&await field('done').isHidden()&&
      await field('date').getAttribute('data-kind')==='completed'&&await preview.textContent()===note&&
      await filter('completed',1)&&await filter('due',0)&&await count(0)&&await nav(0)&&
      same(synced.items.find(row=>row.task_id===soon)?.reminder,completed));
    await capture('reminder-clock-completed');

    const secondDue=await schedule(later,'检查下一批入库记录，确认承运人已提交回单。');
    const fresh=await load(page,()=>field('refresh').press('Enter'));
    check('新设的另一份提醒尚未到期，已完成项不计入待跟进数量',fresh.now<secondDue.reminder.due_at&&
      await filter('upcoming',2)&&await filter('completed',1)&&await count(0));
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
    const closedReads=reads;
    check('关闭目录时工作台保持零到期并恢复提醒入口焦点',await count(0)&&await active()==='workbench-reminders');
    await page.waitForFunction(()=>document.getElementById('workbench-reminders')?.getAttribute('aria-label')
      ?.includes('1 项已到期'),undefined,{timeout:20000});
    await settle();
    const current=await read(peer,catalog);
    check('目录关闭后工作台自动显示到期数，未重新打开目录或抢走键盘焦点',
      current.now>=secondDue.reminder.due_at&&await count(1)&&!await dialog.isVisible()&&
      reads===closedReads&&await active()==='workbench-reminders'&&(await read(peer,'/api/attention')).due_reminder_count===1);
    await capture('reminder-clock-workbench');
    await page.reload();await workbench(page);
    check('整页重载后仍显示一项到期',await count(1));
    await page.evaluate(()=>navigate('runs'));
    await page.waitForFunction(()=>state.connected&&state.view==='runs'&&!state.busy);
    check('运行记录页也显示当前工作空间到期数，侧栏标题及读屏名称一致',await nav(1)&&
      (await read(peer,'/api/operation-status')).due_reminder_count===1);
    await capture('reminder-clock-sidebar');
    await page.evaluate(()=>navigate('workbench'));await workbench(page);
    const final=await open(page);await at('[data-reminder-filter="due"]').press('Enter');
    check('切换页面后目录只列出第二项到期提醒，服务端三条版本与内容未变',
      await count(1)&&await row(later).isVisible()&&await at('button[data-reminder-task]').count()===1&&
      final.items.length===3&&[secondDue,initial.items[0],finished.items.find(r=>r.task_id===soon)]
        .every(item=>same(final.items.find(row=>row.task_id===item.task_id),item)));
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
    await page.evaluate(()=>navigate('runs'));
    await page.waitForFunction(()=>state.connected&&state.view==='runs'&&!state.busy);
    await peer.bringToFront();
    await load(peer,()=>peer.locator('#reminder-refresh').press('Enter'));
    await peer.locator('button[data-reminder-task="'+later+'"]').press('Enter');
    await load(peer,()=>peer.locator('#reminder-done').press('Enter'));
    await page.bringToFront();
    await at('#reminder-nav-count[hidden]').waitFor({state:'attached',timeout:15000});
    check('停留在运行记录页时另一页完成最后一项，徽章自动隐藏并清除读屏数量',await nav(0)&&
      (await read(peer,'/api/operation-status')).due_reminder_count===0&&await page.evaluate(()=>state.view==='runs'));
  }finally{await peer.close();}
  check('所有操作仅有三次创建提醒和两次完成，没有发送消息或改变任一任务',
    same(writes,[extra,soon,soon,later,later].map(id=>['POST',path(id)]))&&same(await snapshot(),before));
  check('另一标签页没有未捕获的脚本错误',!errors.length);
  console.log('临时服务启动及跨页实测耗时 '+((performance.now()-started)/1000).toFixed(1)+' 秒');
}).catch(error=>{console.error(error);process.exitCode=1;});
