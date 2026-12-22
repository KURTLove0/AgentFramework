/* Verify one-off calendar changes with real HTTP persistence and disposable mock tasks. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const schedule = '/api/workspace-schedule';
const isoDay = date => date.toISOString().slice(0,10);
const dayAt = (today, offset) => new Date(Date.parse(today+'T00:00:00Z') + offset*86400000);

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(),'daily-dates-'));
  const socket = net.createServer();
  await new Promise((resolve,reject)=>socket.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port = socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const url = 'http://127.0.0.1:'+port;
  const python = process.env.AGENT_TEST_PYTHON || path.join(root,'.venv/bin/python');
  const server = spawn(python,['-m','agent_framework','--data-dir',path.join(output,'data'),
    '--tenant','ui-dates','serve','--host','127.0.0.1','--port',String(port),'--principal','reviewer'],
    {cwd:root,stdio:['ignore','pipe','pipe']});
  let browser,page,launchError,log='';
  server.on('error',error=>{launchError=error;});
  for(const stream of [server.stdout,server.stderr])stream.on('data',chunk=>{log+=chunk;});
  const checks=[], errors=[], geometry=[];
  function check(name,condition) {
    assert.ok(condition,name);
    checks.push(name);
    console.log('PASS '+name);
  }
  try {
    for(let i=0;;i++){
      if(launchError)throw launchError;
      if(server.exitCode!==null || i>100)throw Error('Service startup failed: '+log);
      try {if((await fetch(url+'/api/session')).ok)break;} catch {}
      await delay(100);
    }
    // Keep the service well away from midnight. The browser deliberately sees
    // another calendar date so local parsing of a schedule day is detectable.
    const hour=new Date().getUTCHours();
    const offset=(hour+8)%24>=1 && (hour+8)%24<23 ? 8 : 0;
    const timezone=offset?'Asia/Shanghai':'UTC';
    const today=isoDay(new Date(Date.now()+offset*3600000));
    const browserZone=hour+offset>=24 || hour<11?'Pacific/Pago_Pago':'Pacific/Kiritimati';
    const dates=Array.from({length:7},(_,i)=>dayAt(today,i));
    const days=dates.map(isoDay), week=dates.map(d=>d.getUTCDay()||7);
    const tomorrow=days[1], later=days[2], outside=isoDay(dayAt(today,14));
    browser=await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER || 'chrome'});
    const context=await browser.newContext({viewport:{width:1280,height:768},reducedMotion:'reduce',timezoneId:browserZone});
    page=await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror',error=>errors.push(error.message));
    const at=selector=>page.locator(selector);
    const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
    const settled=async()=>{
      await page.waitForFunction(()=>!controlsQueued);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    };
    const ready=async()=>{
      await page.waitForFunction(()=>state.connected && !state.busy && state.view==='daily' &&
        state.routeHash===location.hash && document.querySelector('#daily-heading'));
      await settled();
    };
    const overview=()=>page.evaluate(path=>api(path),schedule);
    const count=()=>page.evaluate(async()=>(await api('/api/runs')).counts.total);
    const opener=at('#daily-date-edit'),dialog=at('#operations-dialog'),input=at('#daily-date-input');
    const skip=at('#daily-date-skip'),reset=at('#daily-date-reset'),save=at('#operations-form [type=submit]');
    const verify=at('#operations-check'),note=at('#daily-date-note');
    const box=n=>at('#daily-date-task-'+n);
    const changed=day=>at('#daily-date-changes [data-adjust-day="'+day+'"]');
    const checked=()=>dialog.locator('input[id^="daily-date-task-"]:checked')
      .evaluateAll(fields=>fields.map(e=>Number(e.id.split('-').at(-1))));
    const select=async day=>{
      if(!await at('#daily-week').isVisible())await at('#daily-week-toggle').click();
      await at('button[data-week-day="'+day+'"]').click();
      await settled();
    };
    const numbers=()=>at('#daily-week-list [data-week-template]').evaluateAll(items=>items.map(e=>Number(e.dataset.weekTemplate)));
    const edit=async day=>{
      await select(day);
      await opener.press('Enter');
      await input.waitFor();
      await settled();
      assert.equal(await input.inputValue(),day);
    };
    const choose=async day=>{
      await input.fill(day);
      await input.blur();
      await settled();
      assert.equal(await input.inputValue(),day);
    };
    const saved=async revision=>{
      await dialog.waitFor({state:'hidden'});
      await page.waitForFunction(revision=>state.dailyOperations.settings.revision===revision &&
        state.operationSettingsFeedback?.revision===revision && !state.operationSettingsFeedback.refreshing,revision);
      await settled();
    };
    const close=async()=>{
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      await settled();
    };
    await page.goto(url);
    await page.waitForFunction(()=>state.connected && !state.busy);
    const goals=['核对库存差异与缺货清单','梳理延期交付的订单，列出负责人和预计完成日期。',
      '跟进本周评审遗留的供应风险，核对每项关键材料的交付时间、负责人、阻塞原因和替代方案。'+
      '汇总仍需业务方确认的问题，保留来源记录中的产品编码、原始链接和跟进记录。'];
    const initial=await page.evaluate(async({goals,week,timezone,schedule})=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'交付核对助手',description:'核对材料',runtime:'mock',
        model:'',options:{},prompt:'核对来源和进度。',skills:[],mcp_servers:[],revision:0,definition});
      const tasks=goals.map((goal,i)=>({
        goal,change_id:'dates-'+i,agent_id:agent.id,agent_revision:agent.revision,
        grant:false,consent:true,mcp_consent:true,...(i?{execution_mode:'conversation',weekdays:[week[i]]}:{})
      }));
      const settings=await api(schedule,{revision:0,enabled:true,timezone,daily_time:'23:59',auto_start:false,tasks});
      navigate('daily');
      return settings;
    },{goals,week,timezone,schedule});
    await ready();
    const base=await overview();
    assert.deepEqual(base.settings,initial);
    const localDay=await page.evaluate(()=>new Intl.DateTimeFormat('sv-SE').format(new Date()));
    check('计划日期按服务时区计算，和浏览器本地日期不同',base.today===today && localDay!==today &&
      base.date_override_limit===128 && base.settings.tasks.every(t=>!Object.hasOwn(t,'date_overrides')));
    const posts=[];
    page.on('request',request=>{
      if(request.method()==='POST')posts.push(new URL(request.url()).pathname);
    });
    const writes=()=>posts.filter(p=>p===schedule).length;

    // Model an older weekly service by hiding only its absent capability flag.
    const weeklyOnly=async route=>{
      if(route.request().method()!=='GET')return route.continue();
      const response=await route.fetch();
      const body=await response.json();
      delete body.date_override_limit;
      await route.fulfill({response,json:body});
    };
    await page.route(url+schedule,weeklyOnly);
    await page.reload();
    await ready();
    await select(tomorrow);
    check('旧版服务保留七天预览并隐藏日期调整入口',!await opener.count() && (await numbers()).join()==='1,2');
    await page.unroute(url+schedule,weeklyOnly);
    await page.reload();
    await ready();
    await at('#appearance-select').selectOption('light',{force:true});
    await settled();

    await edit(tomorrow);
    check('键盘打开所选日期，旧模板默认每天，未修改不能保存',
      await input.getAttribute('min')===today && (await checked()).join()==='1,2' && await save.isDisabled());
    for(const invalid of ['',isoDay(dayAt(today,-1))]){
      await choose(invalid);
      assert.ok(await input.evaluate(e=>!e.validity.valid));
      assert.ok(await skip.isDisabled() && await reset.isDisabled() && await save.isDisabled());
      assert.ok((await note.innerText()).trim().length>0);
    }
    await choose(later);
    check('清空或早于今天的日期不能操作，修正后按新日期显示模板',
      await input.evaluate(e=>e.validity.valid) && (await checked()).join()==='1,3' && await skip.isEnabled());
    await page.evaluate(()=>render());
    await close();
    check('仅切换日期不会触发放弃确认，页面重绘后仍返回原入口',
      !await at('#confirm-dialog').isVisible() && await opener.evaluate(e=>document.activeElement===e));

    await edit(today);
    await skip.click();
    await choose(tomorrow);
    await page.keyboard.press('Escape');
    await at('#confirm-dialog').waitFor();
    await at('#confirm-dialog [data-close]').first().click();
    await changed(today).click();
    check('跨日期暂存的更改受关闭确认保护，返回编辑保留原选择',
      await input.inputValue()===today && !(await checked()).length);
    await page.keyboard.press('Escape');
    await at('#confirm-submit').click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual((await overview()).settings,initial);
    check('明确放弃后不写入设置、不创建任务',!writes() && await count()===0);

    await edit(tomorrow);
    const range=at('#daily-date-range'),until=at('#daily-date-until'),apply=at('#daily-date-apply-range');
    const setRange=async end=>{
      if(!await range.evaluate(e=>e.open))await range.locator('summary').click();
      await until.fill(end);
      await until.blur();
      await settled();
      if(await apply.isEnabled())await apply.click();
      await settled();
    };
    await setRange(isoDay(dayAt(tomorrow,128)));
    check('连续 129 天超过单项上限，原选择不被部分改写',await save.isDisabled() &&
      (await checked()).join()==='1,2' && !await changed(tomorrow).count() &&
      (await at('#daily-date-error').innerText()).includes('128'));
    const undo=at('#daily-date-undo');
    await box(3).press('Space');
    await until.fill(days[3]);
    await save.click();
    check('结束日期尚未应用时不能悄悄忽略范围并保存其他修改',
      await dialog.isVisible() && !writes() && (await at('#operations-error').innerText()).includes('结束日期'));
    await until.press('Enter');
    assert.deepEqual(await checked(),[]);
    check('按回车应用范围后清除未应用提示，尚未向服务提交',
      await at('#operations-error').isHidden() && !await until.inputValue() && !writes());
    await choose(outside);
    await undo.click();
    check('跨日撤销整段跳过后返回原操作日期，并找回被覆盖的单独安排',
      await input.inputValue()===tomorrow && (await checked()).join()==='1,2,3' &&
      await changed(tomorrow).count()===1 && !await changed(later).count() && !await changed(days[3]).count());
    await undo.click();
    check('连续撤销单项补排后回到最初状态',await save.isDisabled() &&
      !await changed(tomorrow).count() && (await checked()).join()==='1,2');
    await setRange(days[3]);
    for(const day of days.slice(1,4)){
      await changed(day).click();
      assert.equal(await input.inputValue(),day);
      assert.deepEqual(await checked(),[]);
    }
    check('连续跳过包含首尾日期，未改变区间外的安排',
      !await changed(today).count() && !await changed(days[4]).count());
    await changed(later).click();
    await reset.click();
    check('区间内恢复某一天，只清除当天的调整',!await changed(later).count() &&
      (await checked()).join()==='1,3' && await changed(tomorrow).count()===1 && await changed(days[3]).count()===1);
    await choose(outside);
    await box(2).press('Space');
    await choose(today);
    await box(1).press('Space');
    await box(2).press('Space');
    await page.evaluate(()=>render());
    check('键盘调整和重绘保留更改与焦点',
      await box(2).evaluate(e=>document.activeElement===e) && (await checked()).join()==='2');
    await changed(outside).click();
    check('可在七天以外补排任务并通过调整清单再次定位',
      await input.inputValue()===outside && (await checked()).join()==='1,2');
    await changed(today).click();
    if(await range.evaluate(e=>e.open))await range.locator('summary').click();
    await page.setViewportSize({width:1280,height:956});
    await input.focus();
    await input.press('Enter');
    await settled();
    check('日期输入框回车不会误提交多天调整',await dialog.isVisible() && !writes());
    await dialog.locator('.dialog-body').evaluate(e=>e.scrollTo({top:0,behavior:'instant'}));
    await input.blur();
    await settled();
    await dialog.screenshot({path:path.join(output,'editor-adjusted.png')});
    await save.click();
    await saved(2);
    const first=await overview();
    const skipped={[tomorrow]:false,[days[3]]:false};
    const expected=[{...skipped,[today]:false},{...skipped,[today]:true,[outside]:true},skipped];
    const overrides=packet=>packet.settings.tasks.map(t=>t.date_overrides);
    assert.deepEqual(overrides(first),expected);
    assert.deepEqual(first.upcoming.map(d=>d.template_numbers),[[2],[],[1,3],[],[1],[1],[1]]);
    assert.deepEqual(first.settings.tasks.map(({date_overrides,weekdays,...item})=>item),
      initial.tasks.map(({weekdays,...item})=>item));
    check('四天调整只保存一次，保留原目标、版本和权限，未提前生成或派发',
      writes()===1 && first.settings.enabled && !first.settings.auto_start &&
      first.settings.timezone===timezone && first.settings.daily_time==='23:59' &&
      first.next_run_at===base.next_run_at && !first.plans.length && await count()===0);
    await page.reload();
    await ready();
    await select(tomorrow);
    check('全部跳过的日期仍可编辑，预览和安排标记一致',!(await numbers()).length &&
      await opener.isVisible() && (await at('button[data-week-day="'+tomorrow+'"]').innerText()).includes('已调整'));
    await select(today);
    check('补排任务在预览中显示原模板编号与单次安排', (await numbers()).join()==='2' &&
      (await at('#daily-week-list').innerText()).includes('单独安排'));
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.setViewportSize({width:1280,height:768});
    await settled();
    await capture('week-adjusted');
    await at('#daily-week').screenshot({path:path.join(output,'calendar-strip.png')});

    const headers=await page.evaluate(()=>({'X-Agent-Workspace':state.workspaceId,'X-Agent-Token':state.meta.csrf_token}));
    const older=structuredClone(first.settings);
    delete older.tasks[1].date_overrides;
    const rejected=await context.request.post(url+schedule,{headers,data:older});
    check('旧客户端缺失部分调整字段时服务拒绝覆盖',rejected.status()===409);
    assert.deepEqual((await overview()).settings,first.settings);

    for(const [width,theme,scale] of [[1280,'light','100%'],[1024,'dark','200%']]){
      await page.setViewportSize({width,height:768});
      await at('#appearance-select').selectOption(theme,{force:true});
      await page.evaluate(value=>document.documentElement.style.fontSize=value,scale);
      await edit(today);
      await input.evaluate(e=>e.scrollIntoView({block:'center'}));
      await settled();
      const shape=await dialog.evaluate(d=>{
        const area=d.querySelector('.dialog-body'),footer=d.querySelector('.dialog-foot');
        const controls=[d.querySelector('#daily-date-input'),footer.querySelector('[type=submit]')];
        return {
          overflow:Math.max(...[d,area,d.querySelector('#daily-date-editor')].map(n=>n.scrollWidth-n.clientWidth)),
          footerBottom:footer.getBoundingClientRect().bottom,bodyHeight:area.clientHeight,
          accessible:controls.map(control=>{
            const r=control.getBoundingClientRect();
            return control.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
          })
        };
      });
      geometry.push({width,theme,scale,...shape});
      await capture('calendar-'+theme);
      check('日期输入和保存栏可见，正文可滚动且无横向溢出 '+scale,shape.overflow<=2 &&
        shape.footerBottom<=768 && shape.bodyHeight>100 && shape.accessible.every(Boolean));
      await box(3).press('Space');
      await settled();
      const focusVisible=await box(3).evaluate(e=>{
        const r=e.getBoundingClientRect();
        return document.activeElement===e && document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===e;
      });
      await box(3).press('Space');
      check('长目标末项可用键盘切换，恢复原值后无待保存更改 '+scale,
        focusVisible && await save.isDisabled() && (await checked()).join()==='2');
      await close();
    }
    await page.setViewportSize({width:1280,height:768});
    await page.evaluate(()=>document.documentElement.style.fontSize='100%');
    await at('#appearance-select').selectOption('light',{force:true});
    await settled();

    // Reordering during normal editing must never move an override between tasks.
    await at('#daily-settings').click();
    await at('[data-remove-daily-task="1"]').click();
    await at('#daily-task-undo').click();
    await at('#daily-weekdays-2 [data-days-preset="all"]').click();
    await save.click();
    await saved(3);
    const weekly=await overview();
    assert.deepEqual(overrides(weekly),expected);
    assert.deepEqual(weekly.settings.tasks.map(t=>t.goal),goals);
    check('撤销删除并修改重复星期后保留调整，原来未安排的模板也会按约定跳过',
      weekly.upcoming[0].template_numbers.join()==='2,3' && !weekly.upcoming[1].template_numbers.length &&
      !weekly.upcoming[3].template_numbers.length && writes()===2);

    // Losing an HTTP response does not imply that the write failed.
    await edit(tomorrow);
    await at('[data-date-default="3"]').click();
    assert.deepEqual(await checked(),[3]);
    const dropReceipt=async route=>{
      if(route.request().method()!=='POST')return route.continue();
      await route.fetch();
      await route.abort('failed');
    };
    await page.route(url+schedule,dropReceipt);
    await save.click();
    await verify.waitFor();
    await page.unroute(url+schedule,dropReceipt);
    check('回执丢失时锁定日期、勾选和批量操作，不能重复提交',
      await save.isDisabled() && await input.isDisabled() && await box(3).isDisabled() &&
      await skip.isDisabled() && await reset.isDisabled() && await changed(today).isDisabled());
    await verify.click();
    await saved(4);
    const restored=await overview();
    assert.deepEqual(overrides(restored),[expected[0],expected[1],{[days[3]]:false}]);
    check('只读核对恢复写入结果，单项恢复常规未影响其他模板',
      writes()===3 && restored.upcoming[1].template_numbers.join()==='3' && await count()===0);

    // An independent tab edits only an override. The first dialog must keep its
    // draft even if periodic reads have picked up that other saved revision.
    const peer=await context.newPage();
    peer.on('pageerror',error=>errors.push(error.message));
    await peer.goto(url);
    await peer.waitForFunction(()=>state.connected && !state.busy);
    await edit(days[4]);
    await skip.click();
    const peerSettings=await peer.evaluate(async({schedule,day})=>{
      const {settings}=await api(schedule);
      settings.tasks[1].date_overrides[day]=true;
      return api(schedule,settings);
    },{schedule,day:days[5]});
    await page.evaluate(()=>loadOperations({force:true}).then(()=>render()));
    const [conflict]=await Promise.all([
      page.waitForResponse(response=>response.url()===url+schedule && response.request().method()==='POST'),
      save.click()
    ]);
    await verify.click();
    const current=at('#operations-current');
    await current.waitFor();
    const summary=await current.innerText();
    check('跨窗口仅调整日期也能识别冲突，保留草稿并展示当前日期差异',
      conflict.status()===409 && conflict.request().postDataJSON().revision===4 &&
      summary.includes('v5') && summary.includes(days[5]) && !summary.includes(days[4]) &&
      !(await checked()).length && await save.isDisabled() && await skip.isDisabled());
    await capture('conflict');
    await page.keyboard.press('Escape');
    await at('#confirm-submit').click();
    await dialog.waitFor({state:'hidden'});
    await peer.close();
    await page.reload();
    await ready();
    assert.deepEqual((await overview()).settings,peerSettings);
    check('放弃冲突草稿后读取另一页的调整，未追加提交',writes()===4 && await count()===0);

    await at('#daily-generate').click();
    await page.waitForFunction(()=>state.dailyActionFeedback?.kind==='generate' &&
      state.dailyActionFeedback.phase==='confirmed' && !state.dailyActionFeedback.reading);
    const plan=(await overview()).plans[0];
    assert.deepEqual(plan.date_adjustments,{included:[2],excluded:[1]});
    assert.deepEqual(plan.items.map(item=>item.id),['daily-task-2','daily-task-3']);
    check('今日生成只保留当天调整和原模板编号，不复制未来日期清单',
      plan.items.every(item=>!Object.hasOwn(item.task,'date_overrides')) &&
      plan.excluded_count===1 && plan.schedule_revision===5 && await count()===0);
    await at('#daily-dispatch-'+plan.id).click();
    await page.waitForFunction(()=>state.dailyActionFeedback?.kind==='dispatch' &&
      state.dailyActionFeedback.phase==='confirmed' && !state.dailyActionFeedback.reading);
    const delivered=(await overview()).plans[0];
    assert.deepEqual(delivered.items.map(item=>item.task.goal),goals.slice(1));
    check('实际派发只创建两项待启动任务，跳过项不会被提交',
      delivered.items.every(item=>item.run_id && item.run_status==='CREATED') &&
      new Set(delivered.items.map(item=>item.run_id)).size===2 && await count()===2);
    await edit(today);
    check('今日派发后保护当前安排并提示原因',await box(1).isDisabled() && await box(2).isDisabled() &&
      await skip.isDisabled() && await reset.isDisabled() && (await note.innerText()).trim().length>0);
    await choose(tomorrow);
    await reset.click();
    await save.click();
    await saved(6);
    const frozen=await overview();
    assert.deepEqual(frozen.plans[0],delivered);
    check('已派发的今天保持原快照，仍可单独恢复明天',frozen.upcoming[1].template_numbers.join()==='1,2,3' &&
      frozen.settings.tasks.every(t=>!Object.hasOwn(t.date_overrides,tomorrow)) && await count()===2);

    // Use the real HTTP parser with a calendar larger than the default request cap.
    const large=structuredClone(frozen.settings);
    large.enabled=false;
    const past=isoDay(dayAt(today,-1));
    const maxDates=Object.fromEntries(Array.from({length:128},(_,i)=>
      [isoDay(dayAt(today,i===0?-1:i)),false]));
    large.tasks=Array.from({length:16},(_,i)=>({...large.tasks[1],change_id:'large-'+i,
      goal:'任务'+String(i+1).padStart(2,'0')+'核对'.repeat(998),date_overrides:maxDates}));
    const markup='核对 <delivery-note> & 责任人，';
    large.tasks[0].goal=markup+large.tasks[0].goal.slice(markup.length);
    assert.ok(Buffer.byteLength(JSON.stringify(large))>65536);
    const update=await context.request.post(url+schedule,{headers,data:large});
    assert.equal(update.status(),200);
    assert.deepEqual((await overview()).settings,{...large,revision:7});
    check('真实接口完整往返 16 个长目标与每项 128 个日期',await count()===2);
    await page.reload();
    await ready();
    await edit(tomorrow);
    check('长目标中的标记按原文呈现，未生成未知元素',
      (await dialog.textContent()).includes(markup) && !await dialog.locator('delivery-note').count());
    const clearPast=at('#daily-date-clear-past'),extra=isoDay(dayAt(today,128));
    const full=at('.daily-date-full').first();
    await full.locator('summary').press('Enter');
    check('超长目标可用键盘展开并阅读完整原文',
      await full.locator('p').textContent()===large.tasks[0].goal &&
      await full.locator('p').evaluate(e=>e.tabIndex===0 && e.scrollHeight>e.clientHeight));
    await at('#daily-date-jump').press('Enter');
    await settled();
    check('长清单可直接跳到已调整日期并移动焦点',
      await at('#daily-date-summary').evaluate(e=>{
        const r=e.getBoundingClientRect();
        return document.activeElement===e && e.contains(document.elementFromPoint(r.left+4,r.top+r.height/2));
      }));
    await choose(extra);
    await box(1).press('Space');
    check('单项达到 128 个日期后拒绝新增，未改动原选择',
      await save.isDisabled() && !await box(1).isChecked() && (await at('#daily-date-error').innerText()).includes('128'));
    await clearPast.click();
    await box(1).press('Space');
    await clearPast.click();
    check('清理后补排再撤销将超限时，保留已有调整并提示原因',
      await box(1).isChecked() && (await at('#daily-date-error').innerText()).includes('128') &&
      await changed(extra).count()===1 && await save.isEnabled());
    await reset.click();
    await clearPast.click();
    check('释放一个名额后可以完整撤销清理，不留下待提交内容',
      await save.isDisabled() && !await changed(extra).count());
    await clearPast.click();
    await save.click();
    await saved(8);
    const cleaned=await overview();
    check('清理过期调整保留每项的 127 个未来日期和已派发任务',
      cleaned.settings.tasks.every(task=>!Object.hasOwn(task.date_overrides,past) &&
        Object.keys(task.date_overrides).length===127 && task.date_overrides[tomorrow]===false) &&
      cleaned.plans[0].schedule_revision===5 && await count()===2);
    check('浏览器无未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  } catch(error) {
    console.error('Evidence: '+output);
    if(geometry.length)console.error('Last geometry: '+JSON.stringify(geometry.at(-1)));
    if(errors.length)console.error(errors);
    if(page)await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  } finally {
    if(browser)await browser.close();
    if(server.exitCode===null){
      server.kill('SIGINT');
      await Promise.race([new Promise(resolve=>server.once('exit',resolve)),delay(3000,undefined,{ref:false})]);
      if(server.exitCode===null)server.kill('SIGKILL');
    }
    await fs.writeFile(path.join(output,'server.log'),log);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
