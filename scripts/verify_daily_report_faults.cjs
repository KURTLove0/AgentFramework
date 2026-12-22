/* Exercise the report in a disposable workspace. Mock only failures and the
   browser clipboard. Dates, pending tasks and successful reads are real. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-report-faults',async({page,at,check,settle,capture,active,fs,refreshChat})=>{
  // Two distinct local dates, without changing the clock. The second plan
  // also contains the first day's pending task. Only the second includes east.
  const [west,east]=await page.evaluate(async()=>{
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const generate=async(revision,timezone,goal)=>{
      const task={goal,agent_id:agent.id,agent_revision:agent.revision,change_id:'report-'+revision,
        execution_mode:'conversation',grant:false,consent:true,mcp_consent:true};
      await api('/api/runs',{...task,execution_mode:'direct',start:false});
      await api('/api/workspace-schedule',{revision,timezone,tasks:[task],enabled:false,daily_time:'09:00',auto_start:false});
      return api('/api/daily-plans/generate',{});
    };
    const zone=new Date().getUTCHours()===9?'Asia/Tokyo':'Pacific/Kiritimati';
    return [await generate(0,'Pacific/Pago_Pago','西区签收 WEST701'),await generate(1,zone,'东区签收 EAST802')];
  });
  const go=async view=>{
    await page.evaluate(view=>navigate(view),view);
    await page.waitForFunction(view=>state.view===view&&state.connected&&!state.busy&&state.routeHash===location.hash,view);
    await settle();
  };
  const snapshot=()=>page.evaluate(async()=>{
    const {settings,plans}=await api('/api/workspace-schedule');
    return {settings,plans,runs:(await api('/api/runs')).counts.total};
  });
  await go('daily');
  const before=await snapshot(),endpoint='/api/daily-plan-report',reads=[],writes=[],downloads=[];
  const shift=(day,n)=>new Date(Date.parse(day+'T12:00:00Z')+86400000*n).toISOString().slice(0,10);
  const roots=[west,east].map(plan=>plan.items[0].existing_run_id);
  check('两个日期共有一项待办，另有一项仅在后一天的计划中出现',
    west.day<east.day&&roots.every(Boolean)&&west.pending_runs.length===1&&east.pending_runs.length===2&&
    same(new Set(east.pending_runs.map(r=>r.run_id)),new Set(roots)));
  page.on('request',request=>{
    const {pathname,searchParams}=new URL(request.url());
    if(pathname.startsWith('/api/')&&request.method()!=='GET')writes.push(pathname);
    if(pathname===endpoint)reads.push(Object.fromEntries(searchParams));
  });
  page.on('download',download=>downloads.push(download));
  const fault=handler=>page.route(url=>url.pathname===endpoint,handler,{times:1});
  const refuse=status=>fault(route=>route.fulfill({status,json:{error:status===403?'无权读取计划':'暂时无法读取'}}));
  const damage=change=>fault(async route=>{
    const response=await route.fetch(),data=await response.json();
    change(data);
    await route.fulfill({response,json:data});
  });
  await page.evaluate(()=>{
    window.reportCopies=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async text=>{reportCopies.push(text);throw Error('Clipboard denied');}
    }});
  });
  const field=id=>at('#daily-report-'+id);
  const open=field('open'),dialog=field('dialog'),range=field('range'),start=field('start'),end=field('end');
  const preview=field('preview'),refresh=field('refresh'),notice=field('notice'),status=field('status');
  const table=field('table'),view=field('view');
  const pending=field('pending'),detail=field('detail'),format=field('format'),copy=field('copy'),download=field('download');
  const noRows=async()=>await table.isHidden()&&!await table.locator('td').count();
  const blank=async()=>await noRows()&&!await preview.inputValue()&&await copy.isDisabled()&&await download.isDisabled()&&
    await field('summary').isHidden()&&await field('summary').locator('b').evaluateAll(list=>list.every(b=>!b.textContent));
  // Check hidden content too. Displaying a summary must not leave an old
  // target in either the textarea's value or the table's DOM.
  const privateOff=async()=>!await detail.isChecked()&&!/WEST701|EAST802/.test(await preview.inputValue())&&
    !/WEST701|EAST802/.test(await dialog.innerHTML());
  const defaults=async()=>await privateOff()&&await noRows()&&!await pending.isChecked()&&await format.inputValue()==='text';
  const detailedTable=async()=>await table.isVisible()&&await preview.isHidden()&&
    await table.evaluate(el=>el.textContent.includes('WEST701')&&el.textContent.includes('EAST802'));
  const selectedAll=()=>preview.evaluate(el=>document.activeElement===el&&el.value.length>0&&
    el.selectionStart===0&&el.selectionEnd===el.value.length);
  const ready=async()=>await privateOff()&&!!await preview.inputValue()&&await copy.isEnabled()&&await download.isEnabled();
  const dates=async(a,b)=>{await start.fill(a);await end.fill(b);await settle();};
  const week={start:shift(east.day,-6),end:east.day};
  let expected=0;
  const read=async(trigger=refresh,params,attempts=1)=>{
    expected+=attempts;
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===endpoint),trigger.click()]);
    await dialog.waitFor();
    await page.waitForFunction(()=>document.querySelector('#daily-report-dialog').getAttribute('aria-busy')!=='true');
    await settle();
    const selected=params||{start:await start.inputValue(),end:await end.inputValue()};
    if(reads.length!==expected||!reads.slice(-attempts).every(query=>same(query,selected)))
      throw Error('Unexpected report reads '+JSON.stringify(reads));
    return response.status();
  };
  const close=async()=>{
    await field('close').press('Escape');
    await dialog.waitFor({state:'hidden'});
    await settle();
  };
  await read(open,week);
  check('打开近七日真实报告，未默认附带任务内容',await ready()&&await defaults()&&await range.inputValue()==='week');
  await detail.check();
  check('主动附加后可核对两天不同目标',/WEST701/.test(await preview.inputValue())&&/EAST802/.test(await preview.inputValue()));
  await format.selectOption('csv');
  check('CSV 明细默认在表格中核对两天目标',await detailedTable()&&await view.isVisible());
  await copy.press('Enter');
  await preview.waitFor();
  const csv=await preview.inputValue();
  check('剪贴板拒绝表格复制时自动切换至 CSV 原文并全选全文',
    await table.isHidden()&&await selectedAll()&&csv.includes('WEST701')&&csv.includes('EAST802')&&
    same(await page.evaluate(()=>reportCopies),[csv])&&/手动|选中/.test(await status.innerText()));
  await capture('report-csv-copy-denied');
  await view.press('Enter');
  check('键盘切回表格不重新读取或复制，保留同一份报告',
    await detailedTable()&&reads.length===expected&&same(await page.evaluate(()=>reportCopies),[csv]));
  check('切回表格不再提示已选中原文或要求手动复制',!/手动|选中/.test(await status.innerText()));
  await start.fill(west.day);
  check('手改日期立即清空表格和原文并取消附加任务内容，不自动查询',
    await range.inputValue()==='custom'&&await blank()&&await privateOff()&&reads.length===expected);
  for(const [label,a,b] of [
    ['缺少开始日期','',east.day],
    ['开始日期晚于结束日期',east.day,west.day],
    ['首尾合计超过 31 天',shift(east.day,-31),east.day]
  ]){
    await dates(a,b);
    await refresh.evaluate(button=>button.click());
    await settle();
    check(label+'时本地提示，未请求也无法导出',reads.length===expected&&await notice.isVisible()&&await blank());
  }
  const absent=shift(west.day,-1);
  await dates(absent,absent);
  await read();
  check('无计划的日期不留下上次正文，也不能复制或下载',await blank()&&await notice.isVisible()&&!downloads.length);
  await dates(shift(east.day,-30),east.day);
  await read();
  check('修正为含首尾 31 天可重新读取，仍需主动附加任务内容',await ready());
  // Scope renewal to this GET so unrelated polling cannot consume the fault.
  const expire=()=>fault(route=>route.continue({headers:{...route.request().headers(),'x-agent-token':'expired-page-token'}}));
  await detail.check();
  await format.selectOption('csv');
  check('日期恢复后可以再次在表格中查看明细',await detailedTable());
  await expire();
  const changed=async route=>{
    if(route.request().headers()['x-agent-reconnect']!=='1')return route.continue();
    const session=await (await route.fetch()).json();
    await route.fulfill({json:{...session,principal:'other-user'}});
  };
  await page.route('**/api/session',changed);
  check('会话过期后身份已变时不向新身份重发请求，清空明细',
    await read()===403&&await blank()&&await privateOff()&&await notice.isVisible());
  await page.unroute('**/api/session',changed);
  await expire();
  check('恢复同一身份后只按原范围续读一次，不自动附加任务内容',
    await read(refresh,null,2)===403&&await ready());
  for(const [label,inject,mode='text'] of [
    ['暂时不可用',()=>refuse(503),'csv'],
    ['失去权限',()=>refuse(403)],
    ['无法解析响应',()=>fault(route=>route.fulfill({status:200,contentType:'application/json',body:'{"plans":['}))],
    ['回执范围不符',()=>damage(data=>{data.start=west.day;})],
    ['重复计划',()=>damage(data=>data.plans.push(data.plans[0]))],
    ['缺少关联任务',()=>damage(data=>data.tasks.pop()),'csv'],
    ['任务执行编号重复',()=>damage(data=>{data.tasks[1].run_id=data.tasks[0].run_id;})]
  ]){
    await format.selectOption(mode);
    await detail.check();
    if(mode==='csv')await table.waitFor();
    await inject();
    await read();
    check(label+'时移除旧报告和隐私勾选，禁用导出',
      await notice.isVisible()&&await blank()&&await privateOff()&&await refresh.isEnabled()&&!downloads.length);
    await read();
    check(label+'后按原日期重试可恢复',await ready()&&same(reads.at(-1),reads.at(-2)));
  }

  // Hold a successful read after parsing. A stale result or error can then
  // reach the UI even when it correctly aborted the original fetch.
  const hold=async(refused=false)=>{
    await page.evaluate(({endpoint,refused})=>{
      const original=window.api;
      window.api=async(...args)=>{
        if(args[0].split('?')[0]!==endpoint)return original(...args);
        window.api=original;
        const data=await original(...args);
        await new Promise(resolve=>{window.releaseReport=resolve;});
        delete window.releaseReport;
        if(refused)throw Object.assign(Error('旧报告已失效'),{status:403});
        return data;
      };
    },{endpoint,refused});
    expected++;
    await refresh.click();
    await page.waitForFunction(()=>!!window.releaseReport);
    return async()=>{
      await page.evaluate(()=>window.releaseReport());
      await page.waitForFunction(()=>!window.releaseReport);
      await settle();
    };
  };
  await detail.check();
  const late=await hold();
  await refresh.evaluate(button=>button.click());
  await settle();
  check('刷新期间立即清空旧报告，重复点击合并为一次读取',
    reads.length===expected&&await dialog.getAttribute('aria-busy')==='true'&&
    await refresh.getAttribute('aria-disabled')==='true'&&await blank()&&await privateOff());
  await dates(west.day,west.day);
  await read();
  await detail.check();
  const westOnly=await preview.inputValue();
  await late();
  check('刷新中改日期，迟到的跨日报告不能覆盖新的单日结果',
    westOnly.includes('WEST701')&&!westOnly.includes('EAST802')&&await preview.inputValue()===westOnly&&await detail.isChecked());
  await capture('report-single-day');
  await pending.check();
  await format.selectOption('csv');
  const denied=await hold(true);
  await close();
  check('读取中关闭窗口清空表格和原文并返回原入口',await blank()&&await privateOff()&&await active()==='daily-report-open');
  await read(open,week);
  const safeText=await preview.inputValue(),message=await notice.textContent(),focus=await active();
  await denied();
  await refreshChat();
  check('关闭重开恢复默认隐私和格式，旧请求的拒绝不影响新报告或焦点',
    await defaults()&&await ready()&&await preview.inputValue()===safeText&&await notice.textContent()===message&&
    await active()===focus&&reads.length===expected);

  await copy.press('Enter');
  await page.waitForFunction(()=>document.activeElement.id==='daily-report-preview');
  check('剪贴板拒绝访问时选中当前报告全文供手动复制',
    await selectedAll()&&same(await page.evaluate(()=>reportCopies),[csv,safeText])&&/手动|选中/.test(await status.innerText()));
  await capture('report-copy-denied');
  await page.evaluate(()=>{
    navigator.clipboard.writeText=text=>new Promise(resolve=>{reportCopies.push(text);window.finishReportCopy=resolve;});
  });
  await detail.check();
  const full=await preview.inputValue();
  await copy.press('Enter');
  await page.waitForFunction(()=>!!window.finishReportCopy);
  await copy.evaluate(button=>button.click());
  check('正在复制时重复点击不再写入剪贴板',same(await page.evaluate(()=>reportCopies),[csv,safeText,full]));
  await close();
  await read(open,week);
  const current=await preview.inputValue(),priorStatus=await status.textContent(),priorFocus=await active();
  await page.evaluate(()=>{window.finishReportCopy();delete window.finishReportCopy;});
  await settle();
  check('迟到的复制结果不能将旧内容、完成提示或焦点带回新报告',
    same(await page.evaluate(()=>reportCopies),[csv,safeText,full])&&full.includes('EAST802')&&await defaults()&&
    await preview.inputValue()===current&&await status.textContent()===priorStatus&&await active()===priorFocus);
  await copy.press('Enter');
  await page.waitForFunction(()=>!!window.finishReportCopy);
  const blockDownload=()=>page.evaluate(()=>{
    const create=URL.createObjectURL;
    URL.createObjectURL=()=>{URL.createObjectURL=create;throw Error('下载不可用');};
  });
  await blockDownload();
  await download.click();
  await settle();
  check('浏览器阻止创建文件时保留预览并允许重试',
    !downloads.length&&await download.isEnabled()&&await preview.inputValue()===current&&/无法|失败|未能/.test(await status.innerText()));
  const failure=await status.textContent();
  await page.evaluate(()=>window.finishReportCopy());
  await settle();
  check('同一份报告先复制再下载，较晚完成的复制不会覆盖下载失败提示',
    await status.textContent()===failure&&await copy.getAttribute('aria-disabled')!=='true');
  await page.evaluate(()=>{
    navigator.clipboard.writeText=text=>new Promise((resolve,reject)=>{
      reportCopies.push(text);window.failReportCopy=()=>reject(Error('Clipboard denied'));
    });
  });
  await copy.press('Enter');
  await page.waitForFunction(()=>!!window.failReportCopy);
  const [file]=await Promise.all([page.waitForEvent('download'),download.press('Enter')]);
  check('重试下载只生成当前预览的一份文件',downloads.length===1&&await fs.readFile(await file.path(),'utf8')===current);
  const downloaded=await status.textContent();
  await page.evaluate(()=>window.failReportCopy());
  await settle();
  check('旧复制迟到被拒绝时不抢走下载按钮的键盘焦点或覆盖下载结果',
    await active()==='daily-report-download'&&await status.textContent()===downloaded&&
    await copy.getAttribute('aria-disabled')!=='true');
  await pending.check();
  await detail.check();
  await format.selectOption('csv');
  await page.evaluate(()=>{delete window.failReportCopy;});
  await copy.press('Enter');
  await page.waitForFunction(()=>!!window.failReportCopy);
  await view.press('Enter');
  await preview.waitFor();
  await blockDownload();
  await download.press('Enter');
  const csvFailure=await status.textContent();
  await page.evaluate(()=>window.failReportCopy());
  await settle();
  check('切换至原文后下载失败，旧复制被拒绝也不会抢焦点或覆盖下载错误',
    /无法|失败|未能/.test(csvFailure)&&await status.textContent()===csvFailure&&
    await active()==='daily-report-download'&&downloads.length===1);
  await view.press('Enter');
  check('从原文切回同一份 CSV 表格，仍能看到最近的下载失败提示',await status.textContent()===csvFailure);
  check('关闭前表格显示当前范围的全部任务明细',await detailedTable());
  await close();
  check('关闭 CSV 后表格和原文都不保留任务明细',await blank()&&await privateOff());
  await read(open,week);
  check('关闭带明细的 CSV 再打开，不保留待办、任务内容或格式选择',await defaults()&&await ready());
  const leaving=await hold();
  await go('workbench');
  await leaving();
  check('离开每日任务清空报告，迟到响应不会重开窗口或下载文件',
    !await dialog.isVisible()&&!await preview.inputValue()&&downloads.length===1);
  check('筛选、复制、下载和页面同步不额外查询，不写入工作空间',
    reads.length===expected&&!writes.length&&same(before,await snapshot()));
}).catch(error=>{console.error(error);process.exitCode=1;});
