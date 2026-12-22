/* Inspect a daily history search after interrupted reads and late delivery.
   All plans, responses and writes are isolated in the fixture's workspace. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-archive-faults',async({page,at,check,settle,sizes,capture,active,geometry,refreshChat})=>{
  // The two local dates are always distinct. Use Tokyo just before midnight
  // in Kiritimati so the second plan stays current throughout the test.
  const [west,east]=await page.evaluate(async()=>{
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const generate=async(revision,timezone,goal)=>{
      const task={goal,change_id:'review',agent_id:agent.id,agent_revision:agent.revision,
        execution_mode:'conversation',grant:false,consent:false,mcp_consent:false};
      await api('/api/workspace-schedule',{revision,timezone,tasks:[task],
        daily_time:'09:00',enabled:false,auto_start:false});
      return api('/api/daily-plans/generate',{});
    };
    const east=new Date().getUTCHours()===9?'Asia/Tokyo':'Pacific/Kiritimati';
    return [await generate(0,'Pacific/Pago_Pago','西区签收清单'),await generate(1,east,'东区签收清单')];
  });
  const go=async view=>{
    await page.evaluate(view=>navigate(view),view);
    await page.waitForFunction(view=>state.view===view&&state.routeHash===location.hash&&state.connected&&!state.busy,view);
    await settle();
  };
  await go('daily');
  await sizes(1280,'light','100%',800);
  const snapshot=()=>page.evaluate(async()=>{
    const {settings,plans}=await api('/api/workspace-schedule');
    return {settings,plans,runs:(await api('/api/runs')).counts.total};
  });
  const before=await snapshot(),reads=[],writes=[];
  page.on('request',r=>{
    const {pathname,searchParams}=new URL(r.url());
    if(pathname.startsWith('/api/')&&r.method()!=='GET')writes.push(pathname);
    if(pathname==='/api/daily-plans')reads.push(Object.fromEntries(searchParams));
  });
  const field=id=>at('#daily-history-'+id);
  const dialog=field('dialog'),archive=field('archive'),recent=field('recent'),results=field('results');
  const query=field('query'),start=field('start'),end=field('end'),retry=field('retry');
  const rows=results.locator('a[data-daily-day]'),row=plan=>field('row-'+plan.id);
  const ids=()=>rows.evaluateAll(links=>links.map(a=>a.dataset.dailyDay));
  const ready=async(...plans)=>{
    await page.waitForFunction(expected=>{
      const box=document.querySelector('#daily-history-results');
      const ids=[...box.querySelectorAll('a[data-daily-day]')].map(a=>a.dataset.dailyDay);
      return box.getAttribute('aria-busy')!=='true'&&ids.length===expected.length&&ids.every((id,i)=>id===expected[i]);
    },plans.map(p=>p.id));
    await settle();
  };
  const open=async()=>{
    await at('#daily-history').click();
    await dialog.waitFor();
    await ready(east,west);
  };
  const close=async()=>{
    // A focused native search field handles Escape by clearing its text.
    await archive.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await settle();
  };
  const full=async()=>{
    await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/daily-plans'),
      archive.click()
    ]);
    await ready(east,west);
  };
  // Wait until the real GET has been parsed, then hold only delivery to the
  // dialog. This exercises the stale response guard even after fetch succeeds.
  const hold=async(term,lateRefusal=false)=>{
    const count=reads.length;
    await page.evaluate(lateRefusal=>{
      const original=window.api;
      window.api=async(...args)=>{
        if(args[0].split('?')[0]!=='/api/daily-plans'||args[1]!==undefined)return original(...args);
        window.api=original;
        const data=await original(...args);
        await new Promise(resolve=>{window.releaseArchive=resolve;});
        delete window.releaseArchive;
        if(lateRefusal)throw Object.assign(Error('上次查询被拒绝'),{status:403});
        return data;
      };
    },lateRefusal);
    await query.fill(term);
    await page.waitForFunction(()=>!!window.releaseArchive);
    if(reads.length!==count+1||reads.at(-1).query!==term)throw Error('Unexpected pending archive request');
    return async()=>{
      await page.evaluate(()=>window.releaseArchive());
      await page.waitForFunction(()=>!window.releaseArchive);
      await settle();
    };
  };
  const fault=handler=>page.route(url=>url.pathname==='/api/daily-plans',handler,{times:1});
  const refuse=(status,error)=>fault(route=>route.fulfill({status,json:{error}}));
  const readableError=async(action,pattern)=>{
    const metrics=await results.evaluate(box=>{
      const alert=box.querySelector('[role=alert]'),button=box.querySelector('button');
      const r=box.getBoundingClientRect(),hint=alert.getBoundingClientRect(),b=button.getBoundingClientRect();
      return {text:alert.textContent,action:button.id,top:r.top,bottom:r.bottom,
        hintTop:hint.top,buttonBottom:b.bottom,overflow:box.scrollWidth-box.clientWidth};
    });
    geometry.push(metrics);
    return metrics.action==='daily-history-'+action&&pattern.test(metrics.text)&&metrics.overflow<=1&&
      metrics.hintTop>=metrics.top&&metrics.buttonBottom<=metrics.bottom&&metrics.bottom<=600;
  };

  await open();
  check('近期计划使用已有数据，两份日期不同的记录无需额外查询',
    west.day<east.day&&before.plans.length===2&&await recent.getAttribute('aria-pressed')==='true'&&!reads.length);
  const links=()=>rows.evaluateAll(links=>links.map(link=>link.hash));
  check('近期计划的今日入口继续跟随当前日期，旧计划使用固定编号',
    same(await links(),['#/daily','#/daily/'+west.id])&&await row(east).getAttribute('aria-current')==='date');
  await full();
  check('切到全部历史只读取一次，服务端记录与近期列表一致',
    reads.length===1&&await archive.getAttribute('aria-pressed')==='true'&&same(await ids(),[east.id,west.id]));
  const fixed=['#/daily/'+east.id,'#/daily/'+west.id];
  check('全部历史将今天和旧日期都链接到查询时的确切计划',
    same(await links(),fixed)&&(await row(east).innerText()).includes('今天'));

  // Only change what this browser sees as today. The archive snapshot and
  // persisted plans are real and remain untouched during synchronization.
  const schedule='**/api/workspace-schedule';
  await page.route(schedule,async route=>{
    const response=await route.fetch(),data=await response.json();
    await route.fulfill({response,json:{...data,today:west.day}});
  });
  await refreshChat();
  const card=at('[data-daily-plan]');
  await page.waitForFunction(id=>document.querySelector('[data-daily-plan]')?.dataset.dailyPlan===id,west.id);
  const preserved=same(await links(),fixed)&&reads.length===1;
  await row(east).click();
  await page.waitForFunction(()=>!state.busy&&state.routeHash===location.hash&&!document.querySelector('#daily-history-dialog').open);
  check('窗口打开期间今日日期改变，仍打开原先选中的计划',
    preserved&&await card.getAttribute('data-daily-plan')===east.id&&
    await page.evaluate(([id,today])=>location.hash==='#/daily/'+id&&state.selected===id&&
      state.dailyOperations.today===today,[east.id,west.day]));
  await capture('archive-date-pinned');
  await page.unroute(schedule);
  await go('agents');
  await go('daily');
  await open();
  await full();

  const late=await hold('西区');
  const pending=reads.length;
  await query.press('Enter');
  check('等待搜索时按回车不打开旧记录，也不重复发送正在读取的条件',
    await results.getAttribute('aria-busy')==='true'&&!await rows.count()&&
    await dialog.isVisible()&&await query.inputValue()==='西区'&&reads.length===pending);
  await query.fill('东区');
  await ready(east);
  await query.press('ArrowDown');
  await late();
  check('前次搜索迟到，保留新关键词、匹配片段和键盘焦点',
    same(await ids(),[east.id])&&await query.inputValue()==='东区'&&await row(east).locator('mark').innerText()==='东区'&&
    await active()==='daily-history-row-'+east.id&&reads.length===pending+1);
  const clearing=await hold('西区');
  await query.fill('');
  await ready(east,west);
  await clearing();
  check('清空输入后迟到的关键词结果不再缩小列表',
    !await query.inputValue()&&same(await ids(),[east.id,west.id])&&!await results.locator('mark').count());
  const leaving=await hold('西区');
  const local=reads.length;
  await recent.click();
  await query.fill('东区');
  await ready(east);
  await leaving();
  check('切回近期后丢弃全量搜索的迟到结果，本地改词不发请求',
    await recent.getAttribute('aria-pressed')==='true'&&await start.isHidden()&&same(await ids(),[east.id])&&
    reads.length===local&&await query.inputValue()==='东区');
  await query.fill('');
  await full();
  const closed=await hold('西区');
  await close();
  await open();
  await closed();
  check('关闭后重开恢复近期范围，旧请求不覆盖空查询或抢走焦点',
    await recent.getAttribute('aria-pressed')==='true'&&same(await ids(),[east.id,west.id])&&
    !await query.inputValue()&&await active()==='daily-history-query');

  await full();
  const original=reads.length;
  await query.evaluate(input=>{
    input.focus();
    input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    input.value='xi';
    input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}));
  });
  await settle();
  check('输入法候选阶段回车保留当前历史，不把拼音作为查询提交',
    reads.length===original&&await dialog.isVisible()&&same(await ids(),[east.id,west.id]));
  await query.evaluate(input=>{
    input.value='西区';
    input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
    input.dispatchEvent(new InputEvent('input',{bubbles:true}));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  });
  await ready(west);
  check('确认中文后立刻回车只搜索一次，不误入先前排在首位的东区记录',
    reads.length===original+1&&reads.at(-1).query==='西区'&&await dialog.isVisible()&&await query.inputValue()==='西区');
  await query.press('Enter');
  await page.waitForFunction(id=>state.selected===id&&state.routeHash===location.hash&&!state.busy&&
    document.querySelector('[data-daily-plan]')?.dataset.dailyPlan===id,west.id);
  check('结果就绪后回车进入精确匹配的日期，仅带入任务关键词',
    await dialog.isHidden()&&await at('[data-daily-search]').inputValue()==='西区'&&reads.length===original+1);

  await go('agents');
  await go('daily');
  await sizes(1024,'dark','200%',600);
  await open();
  await full();
  await start.fill(east.day);
  await ready(east);
  const valid=reads.length;
  await end.fill(west.day);
  await results.filter({hasText:/日期|开始|结束/}).waitFor();
  await query.press('Enter');
  await settle();
  check('起止日期倒置时就地解释原因，不查询、跳转或显示旧日期的结果',
    reads.length===valid&&!await rows.count()&&await dialog.isVisible()&&!await retry.isVisible()&&
    await start.inputValue()===east.day&&await end.inputValue()===west.day&&
    await start.getAttribute('aria-invalid')==='true'&&await end.getAttribute('aria-invalid')==='true'&&
    await readableError('clear-dates',/结束日期/));
  await capture('archive-invalid-range');
  await start.fill(west.day);
  await ready(west);
  check('修正日期后只读取一次，首尾同日可找回当日计划',
    reads.length===valid+1&&reads.at(-1).start===west.day&&reads.at(-1).end===west.day&&
    await start.getAttribute('aria-invalid')!=='true'&&await end.getAttribute('aria-invalid')!=='true');
  await refuse(503,'历史服务暂不可用');
  await query.fill('签收');
  await retry.waitFor();
  const failed=reads.length;
  check('临时失败清除旧链接，保留搜索词与日期范围并提供重试',
    !await rows.count()&&await query.inputValue()==='签收'&&await start.inputValue()===west.day&&
    await end.inputValue()===west.day&&await retry.isEnabled()&&await readableError('retry',/历史服务暂不可用/));
  await capture('archive-unavailable');
  await retry.press('Enter');
  await ready(west);
  check('重试只重复原来的只读查询，恢复后可继续定位匹配文字',
    reads.length===failed+1&&same(reads.at(-1),reads.at(-2))&&await retry.isHidden()&&
    await row(west).locator('mark').innerText()==='签收');

  for(const [name,damage] of [
    ['非法记录编号',data=>data.items[0].id='../invalid'],
    ['无效日期',data=>data.items[0].day='2026-02-29'],
    ['数量与记录不符',data=>data.counts.all=0],
    ['缺失结果列表',data=>delete data.items],
  ]){
    await fault(async route=>{
      const response=await route.fetch(),data=await response.json();
      damage(data);
      await route.fulfill({response,json:data});
    });
    await field('refresh').click();
    await retry.waitFor();
    check('拒绝异常响应中的'+name+'，不保留可进入的旧结果',
      !await rows.count()&&await retry.isEnabled()&&await query.inputValue()==='签收');
    await retry.click();
    await ready(west);
  }
  await refuse(403,'当前账号无权查看计划历史');
  await field('refresh').click();
  await retry.waitFor();
  const denied=reads.length;
  check('明确拒绝访问时清空已读记录、命中片段与链接，等待用户重新核对',
    !await rows.count()&&!(await results.textContent()).includes('西区签收清单')&&
    !await results.locator('mark').count()&&await retry.isEnabled()&&await readableError('retry',/无法访问/));
  await capture('archive-permission');
  await retry.click();
  await ready(west);
  check('访问恢复后按原条件读取，未重复提交搜索',reads.length===denied+1&&same(reads.at(-1),reads.at(-2)));
  const obsolete=await hold('西区',true);
  const reset=reads.length;
  await field('reset').click();
  await ready(east,west);
  await obsolete();
  check('清除全部条件后，过期的拒绝响应不会抹掉已重新读取的历史',
    !await start.inputValue()&&!await end.inputValue()&&!await query.inputValue()&&
    reads.length===reset+1&&await retry.isHidden()&&same(await ids(),[east.id,west.id]));
  const away=await hold('西区');
  await go('agents');
  await dialog.waitFor({state:'hidden'});
  await away();
  check('离开页面后丢弃读取结果，清除查询和计划内容且不重新打开弹窗',
    !await at('dialog[open]').count()&&!await results.textContent()&&!await query.inputValue()&&
    await page.evaluate(()=>state.view==='agents'&&location.hash==='#/agents'));
  check('全程只读，计划设置、派发状态与运行总数均未改变',!writes.length&&same(await snapshot(),before));
}).catch(error=>{console.error(error);process.exitCode=1;});
