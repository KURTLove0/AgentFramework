/* Run against the disposable mock server. Only the peer changes the plan
   after setup. Both plans have the same ID and the same two pending runs. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-progress-faults',async({page,at,check,settle,sizes,capture,active,geometry,refreshChat})=>{
  const peer=await page.context().newPage(),errors=[],writes=[],reads=[];
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  const {west,east,tasks,timezone}=await peer.evaluate(async()=>{
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const tasks=['西区签收清单','东区签收清单'].map((goal,i)=>({goal,agent_id:agent.id,agent_revision:agent.revision,
      change_id:'progress-'+i,execution_mode:'conversation',grant:false,consent:true,mcp_consent:true}));
    const pending=async task=>(await api('/api/runs',{...task,execution_mode:'direct',start:false})).run.run_id;
    return {west:await pending(tasks[0]),east:await pending(tasks[1]),tasks,
      timezone:new Date().getUTCHours()===23?'Asia/Shanghai':'UTC'};
  });
  const generate=revision=>peer.evaluate(async({revision,task,timezone})=>{
    await api('/api/workspace-schedule',{revision,timezone,tasks:[task],daily_time:'09:00',enabled:false,auto_start:false});
    return api('/api/daily-plans/generate',{});
  },{revision,task:tasks[revision],timezone});
  const snapshot=()=>peer.evaluate(async()=>{
    const {settings,plans}=await api('/api/workspace-schedule');
    return {settings,plans,runs:(await api('/api/runs')).counts.total};
  });
  const plan=await generate(0),before=await snapshot(),path='/api/daily-plans/'+plan.id+'/progress';
  const go=async view=>{
    await page.evaluate(view=>navigate(view),view);
    await page.waitForFunction(view=>state.view===view&&state.routeHash===location.hash&&state.connected&&!state.busy,view);
    await settle();
  };
  await page.bringToFront();
  await go('daily');
  await sizes(1024,'dark','200%',600);
  let expected=0;
  page.on('request',r=>{
    const {pathname,search}=new URL(r.url());
    if(pathname.startsWith('/api/')&&r.method()!=='GET')writes.push(pathname);
    if(pathname.startsWith('/api/daily-plans/')||/^\/api\/(tasks|runs)\//.test(pathname))reads.push(pathname+search);
  });
  const field=id=>at('#daily-progress-'+id);
  const open=field('open'),dialog=field('dialog'),query=field('query'),retry=field('refresh'),notice=field('notice');
  const source=field('source'),action=field('filter-action');
  const results=field('results'),links=dialog.locator('a[data-progress-open]');
  const ids=()=>links.evaluateAll(list=>list.map(a=>a.dataset.progressOpen));
  const empty=async()=>!await links.count()&&!await results.locator('[data-progress-task]').count();
  const read=async trigger=>{
    expected++;
    await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path),trigger.click()]);
    await dialog.waitFor();
    await page.waitForFunction(()=>document.querySelector('#daily-progress-results')?.getAttribute('aria-busy')!=='true');
    await settle();
  };
  const fault=handler=>page.route(url=>url.pathname===path,handler,{times:1});
  const refuse=status=>fault(route=>route.fulfill({status,json:{error:status===403?'无权查看任务进展':'暂时无法读取进展'}}));
  const damage=change=>fault(async route=>{
    const response=await route.fetch(),data=await response.json();
    change(data);
    await route.fulfill({response,json:data});
  });
  const reachable=async target=>{
    await target.scrollIntoViewIfNeeded();
    const box=await target.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return {id:el.id,top:r.top,bottom:r.bottom,left:r.left,right:r.right,overflow:el.scrollWidth-el.clientWidth,
        hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
    });
    geometry.push(box);
    return box.hit&&box.top>=-1&&box.bottom<=601&&box.left>=-1&&box.right<=1025&&box.overflow<=1;
  };

  await refuse(503);
  await read(open);
  check('首次读取失败不显示旧任务，深色大字下提示与重试均可触达',
    await empty()&&await notice.isVisible()&&await reachable(notice)&&await reachable(retry)&&await retry.isEnabled());
  await capture('progress-failure-dark-200');
  await read(retry);
  check('重试从真实计划恢复，复用和待办的同一任务只显示一次',
    plan.items[0].existing_run_id===west&&plan.pending_runs.length===2&&
    same((await ids()).sort(),[west,east].sort())&&!await notice.isVisible());
  await field('close').click();
  await dialog.waitFor({state:'hidden'});
  await sizes(1280,'light','100%',800);
  await read(open);
  await query.fill('西区');
  await settle();
  check('按目标筛选只使用当前已读进展',same(await ids(),[west])&&reads.length===expected);

  await refuse(503);
  await read(retry);
  check('刷新失败时保留筛选，任何保留的旧结果都明确标注',
    await query.inputValue()==='西区'&&await notice.isVisible()&&
    (await empty()||same(await ids(),[west])&&/上次|之前|此前|旧|缓存/.test(await notice.innerText())));
  await read(retry);
  for(const [issue,inject] of [
    ['失去权限',()=>refuse(403)],
    ['无法解析的响应',()=>fault(route=>route.fulfill({status:200,contentType:'application/json',body:'{"tasks":['}))],
    ['缺少被筛掉的任务',()=>damage(data=>{data.tasks=data.tasks.filter(t=>t.run_id!==east);})],
    ['重复的任务',()=>damage(data=>data.tasks.push(data.tasks[0]))],
    ['非法的排队数量',()=>damage(data=>{data.tasks[0].queued_count=-1;})]
  ]){
    await inject();
    await read(retry);
    check(issue+'时清空全部旧结果并保留查询',await notice.isVisible()&&await empty()&&await query.inputValue()==='西区');
    await query.fill('');
    await settle();
    check(issue+'后清除查询不能重新显示旧任务',await empty());
    await query.fill('西区');
    await read(retry);
    check(issue+'后可按原筛选重试',!await notice.isVisible()&&same(await ids(),[west]));
  }

  // Delay delivery after a real response has been parsed. Aborting the fetch
  // alone cannot prevent a stale success or exception from reaching the UI.
  const hold=async(refused=false)=>{
    await page.evaluate(({path,refused})=>{
      const original=window.api;
      window.api=async(...args)=>{
        if(args[0]!==path)return original(...args);
        window.api=original;
        const data=await original(...args);
        await new Promise(resolve=>{window.releaseProgress=resolve;});
        delete window.releaseProgress;
        if(refused)throw Object.assign(Error('旧请求无权读取'),{status:403});
        return data;
      };
    },{path,refused});
    expected++;
    await retry.click();
    await page.waitForFunction(()=>!!window.releaseProgress);
    return async()=>{
      await page.evaluate(()=>window.releaseProgress());
      await page.waitForFunction(()=>!window.releaseProgress);
      await settle();
    };
  };
  await source.selectOption('pending');
  await action.click();
  const release=await hold();
  await retry.evaluate(button=>button.click());
  await query.fill('东区');
  check('进展刷新中标记忙碌，重复点击不再请求',
    await results.getAttribute('aria-busy')==='true'&&reads.length===expected);
  await release();
  await refreshChat();
  check('手动刷新和页面同步均保留等待期间的新筛选和输入焦点',
    await query.inputValue()==='东区'&&await active()==='daily-progress-query'&&same(await ids(),[east])&&
    await source.inputValue()==='pending'&&await action.getAttribute('aria-pressed')==='true'&&reads.length===expected);
  const focused=()=>page.evaluate(()=>document.activeElement.dataset.progressOpen);
  const reading=await hold();
  await query.press('ArrowDown');
  check('读取期间可用键盘移至上次结果',await focused()===east);
  await reading();
  check('刷新完成仍聚焦正在浏览的同一任务',await focused()===east);
  const inspect=await hold();
  const summary=results.locator('summary');
  await summary.press('Enter');
  await inspect();
  check('读取期间展开的原始目标和键盘焦点得以保留',
    await summary.evaluate(el=>el===document.activeElement&&el.parentElement.open));
  const revoked=await hold(true);
  await query.press('ArrowDown');
  await revoked();
  check('权限失效移除已聚焦的结果，键盘仍可操作搜索或重试',
    await empty()&&await notice.isVisible()&&['daily-progress-query','daily-progress-refresh'].includes(await active()));
  await read(retry);
  const denied=await hold(true);
  await field('close').press('Escape');
  await dialog.waitFor({state:'hidden'});
  await read(open);
  await query.fill('西区');
  await denied();
  check('关闭重开后，旧请求的迟到拒绝不会清除新窗口',
    await dialog.isVisible()&&!await notice.isVisible()&&same(await ids(),[west])&&await active()==='daily-progress-query');
  const late=await hold();
  await go('workbench');
  await late();
  check('导航后迟到的成功结果不能重开窗口或留下任务',!await dialog.isVisible()&&await empty());
  await go('daily');
  await read(open);

  const stale=async()=>await dialog.isVisible()&&await empty()&&await notice.isVisible()&&/计划/.test(await notice.innerText());
  const reload=async()=>{
    await retry.click();
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='daily');
    await settle();
  };
  await damage(data=>{data.schedule_revision++;});
  await read(retry);
  check('进展版本与所选计划不符时立即移除任务并提示更新计划',await stale());
  await reload();
  check('更新计划不会自行重开进展或改变配置、任务和计划',reads.length===expected&&same(before,await snapshot()));
  await read(open);
  const old=await hold();
  const changed=await generate(1),after=await snapshot();
  await refreshChat();
  check('另一窗口按新版设置重新生成同日同编号计划后，原进展立即失效',
    changed.id===plan.id&&changed.schedule_revision!==plan.schedule_revision&&changed.items[0].existing_run_id===east&&await stale());
  await old();
  check('旧计划的进展迟到不能覆盖变更提示或恢复任务链接',await stale()&&reads.length===expected);
  await capture('progress-plan-replaced');
  await reload();
  await read(open);
  await source.selectOption('reused');
  check('主动重开后复用对象已从西区切换为东区',same(await ids(),[east])&&!await notice.isVisible());
  check('仅打开或手动刷新各读取一次进展，不逐项查询任务，不写入工作空间',
    reads.length===expected&&reads.every(url=>url===path)&&!writes.length&&same(after,await snapshot())&&!errors.length);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
