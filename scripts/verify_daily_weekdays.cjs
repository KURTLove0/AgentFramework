/* Exercise weekday selection, preview and dispatch against a disposable local service. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'daily-weekdays-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-weekdays', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser, page;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [];
  const check = (name, condition) => { if(!condition)console.error('Last geometry: '+JSON.stringify(geometry.at(-1)));assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
  try {
    const url = 'http://127.0.0.1:' + port;
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw new Error('Test service failed: ' + serverLog);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const context = await browser.newContext({viewport: {width: 1280, height: 768}, reducedMotion: 'reduce'});
    page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    const posts = [];
    page.on('request', request => {
      if (request.method()==='POST') posts.push(new URL(request.url()).pathname);
    });
    const at = selector => page.locator(selector);
    const capture = name => page.screenshot({path:path.join(output,name+'.png')});
    const settled = async () => {
      await page.waitForFunction(()=>!controlsQueued);
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    };
    const ready = async () => {
      await page.waitForFunction(()=>state.connected && !state.busy && state.view==='daily' &&
        state.routeHash===location.hash && document.querySelector('#daily-heading'));
      await settled();
    };
    const overview = () => page.evaluate(()=>api('/api/workspace-schedule'));
    const runCount = () => page.evaluate(async()=>(await api('/api/runs')).counts.total);
    const dialog = at('#operations-dialog'), submit = at('#operations-form [type=submit]');
    const edit = async () => {
      await at('#daily-settings').click();
      await at('#daily-weekdays-0').waitFor();
      await settled();
    };
    const saved = async revision => {
      await dialog.waitFor({state:'hidden'});
      await page.waitForFunction(revision=>state.dailyOperations.settings.revision===revision &&
        state.operationSettingsFeedback?.revision===revision && !state.operationSettingsFeedback.refreshing,revision);
      await settled();
    };
    const preset = (index,name) => at('#daily-weekdays-'+index+' button[data-days-preset="'+name+'"]');
    const repeat = index => at('#daily-repeat-'+index).innerText();
    const selected = index => at('#daily-weekdays-'+index+' input:checked')
      .evaluateAll(inputs=>inputs.map(input=>Number(input.id.split('-').at(-1))));
    const toggle = (index,weekday) => at('#daily-weekday-'+index+'-'+weekday).press('Space');
    const all = [1,2,3,4,5,6,7];
    const choose = async (index,days) => {
      const current = await selected(index);
      for (const day of all) if (current.includes(day)!==days.includes(day)) await toggle(index,day);
      assert.deepEqual(await selected(index),days);
    };
    const generate = async () => {
      await at('#daily-generate').click();
      await page.waitForFunction(()=>state.dailyActionFeedback?.kind==='generate' &&
        state.dailyActionFeedback.phase==='confirmed' && !state.dailyActionFeedback.reading);
      await settled();
      return (await overview()).plans[0];
    };

    // Avoid crossing local midnight during the test.
    const hour = (new Date().getUTCHours()+8)%24;
    const timezone = hour>=2 && hour<22 ? 'Asia/Shanghai' : 'UTC';
    await page.goto(url);
    await page.waitForFunction(()=>state.connected && !state.busy);
    await page.evaluate(async timezone=>{
      const {definition} = await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent = await api('/api/agents',{name:'计划核对助手',description:'核对材料',runtime:'mock',
        model:'',options:{},prompt:'核对来源与结论。',skills:[],mcp_servers:[],revision:0,definition});
      const tasks = ['核对供应清单','汇总各区域项目进展'].map((goal,i)=>({
        agent_id:agent.id,agent_revision:agent.revision,goal,change_id:'weekly-'+i,
        grant:false,consent:true,mcp_consent:true,...(i ? {execution_mode:'conversation'} : {})
      }));
      await api('/api/workspace-schedule',{revision:0,enabled:false,timezone,daily_time:'23:59',auto_start:false,tasks});
      navigate('daily');
    },timezone);
    await ready();
    const {today} = await overview();
    const dates = Array.from({length:7},(_,i)=>new Date(Date.parse(today+'T00:00:00Z')+i*86400000));
    const days = dates.map(date=>date.toISOString().slice(0,10));
    const [now,tomorrow,later,other] = dates.map(date=>date.getUTCDay()||7);
    const sorted = (...values) => values.sort((a,b)=>a-b);
    const choices = [[later],[tomorrow],sorted(tomorrow,later)];
    const goal = '核对 <weekly-note> & 责任人，检查本周项目是否按时交付，列出仍缺少证据的事项。'+
      '跟进上周评审中未解决的风险，按负责人整理需要决策的问题，并给出下周建议。'+
      '若不同来源记录的交付时间不一致，请列出时间、原始记录链接与待确认人。';
    posts.length=0;
    await edit();
    assert.deepEqual(await selected(0),all);
    assert.deepEqual(await selected(1),all);
    check('缺省星期的两种旧模板均按每天执行',await repeat(0)==='每天' && await repeat(1)==='每天');
    await preset(0,'weekdays').click();
    assert.deepEqual(await selected(0),[1,2,3,4,5]);
    check('工作日快捷选择只影响当前模板',await repeat(0)==='周一至周五' && await repeat(1)==='每天');
    await preset(0,'weekend').click();
    check('周末快捷选择和摘要一致',await repeat(0)==='周六和周日' && (await selected(0)).join()==='6,7');
    await preset(0,'all').click();
    assert.deepEqual(await selected(0),all);
    await choose(1,[]);
    await submit.click();
    await settled();
    check('空星期组合阻止保存并将焦点移回对应模板',!posts.length && await dialog.isVisible() &&
      await page.evaluate(()=>document.activeElement.id==='daily-weekday-1-1'));
    await choose(0,choices[0]);
    await choose(1,choices[1]);
    await at('#daily-task-add').click();
    check('新增模板默认每天执行，保留已编辑星期',await repeat(2)==='每天' && (await selected(0))[0]===later);
    await at('#daily-goal-2').fill(goal);
    await choose(2,choices[2]);
    await at('[data-remove-daily-task="1"]').click();
    assert.deepEqual(await selected(1),choices[2]);
    await at('#daily-task-undo').click();
    assert.deepEqual(await Promise.all([0,1,2].map(selected)),choices);
    check('删除和撤销按模板还原星期、目标和顺序',await at('#daily-goal-2').inputValue()===goal &&
      await at('#daily-goal-1').inputValue()==='汇总各区域项目进展');
    await at('#daily-schedule-options > summary').click();
    await at('#schedule-enabled').check();
    await submit.click();
    await saved(2);
    const initial = await overview();
    assert.deepEqual(initial.settings.tasks.map(task=>task.weekdays),choices);
    const expected = dates.map((date,i)=>{
      const weekday = date.getUTCDay()||7;
      return {day:days[i],weekday,template_numbers:choices.flatMap((list,n)=>list.includes(weekday)?[n+1]:[])};
    });
    assert.deepEqual(initial.upcoming,expected);
    const due = Date.parse(days[1]+'T23:59:00'+(timezone==='UTC'?'Z':'+08:00'));
    check('七天安排按配置时区计算，下次定时执行跳过今天且没有自动创建任务',!initial.plans.length &&
      initial.settings.enabled && !initial.settings.auto_start && !initial.catch_up_pending &&
      initial.next_run_at*1000===due && await runCount()===0);
    await page.reload();
    await ready();
    const week = at('#daily-week'), list = at('#daily-week-list');
    await at('#daily-week-toggle').click();
    await week.waitFor();
    assert.deepEqual(await week.locator('button[data-week-day]').evaluateAll(items=>items.map(e=>e.dataset.weekDay)),days);
    const selectDay = async day => {
      await week.locator('button[data-week-day="'+day+'"]').click();
      await settled();
    };
    for (const row of expected) {
      await selectDay(row.day);
      assert.equal(await week.locator('button[aria-pressed=true]').getAttribute('data-week-day'),row.day);
      assert.deepEqual(await list.locator('li[data-week-template]').evaluateAll(items=>items.map(e=>Number(e.dataset.weekTemplate))),row.template_numbers);
      if (!row.template_numbers.length) assert.match(await week.innerText(),/当天没有安排任务/);
    }
    await selectDay(days[1]);
    check('逐日预览保留原模板编号并转义目标内容',await list.innerText().then(text=>text.includes('汇总各区域项目进展') && text.includes('<weekly-note> &')) &&
      !await list.locator('weekly-note').count());
    for (const [width,theme,scale] of [[1280,'light','100%'],[1024,'dark','200%']]) {
      await page.setViewportSize({width,height:768});
      await at('#appearance-select').selectOption(theme,{force:true});
      await page.evaluate(scale=>document.documentElement.style.fontSize=scale,scale);
      await settled();
      if (scale==='100%') await page.evaluate(()=>window.scrollTo(0,0));
      else await week.evaluate(e=>e.scrollIntoView({block:'start'}));
      const preview = await week.evaluate(e=>({
        doc:document.documentElement.scrollWidth-innerWidth,overflow:e.scrollWidth-e.clientWidth,
        buttons:[...e.querySelectorAll('[data-week-day]')].map(b=>b.getBoundingClientRect().height)
      }));
      await capture('week-'+theme);
      const selectedDate=week.locator('button[aria-pressed=true]');
      await selectedDate.focus();
      await page.evaluate(()=>render());
      await settled();
      check('刷新后保留日期选择和焦点 '+scale,await selectedDate.evaluate((button,day)=>
        button.dataset.weekDay===day && document.activeElement===button,days[1]));
      await list.locator('button[data-week-edit="3"]').press('Enter');
      await dialog.waitFor();
      await settled();
      check('预览可用键盘直达第三个目标 '+scale,await page.evaluate(()=>document.activeElement.id==='daily-goal-2'));
      assert.deepEqual(await Promise.all([0,1,2].map(selected)),choices);
      const group = at('#daily-weekdays-2');
      await group.evaluate(e=>e.scrollIntoView({block:'center'}));
      const editor = await dialog.evaluate(e=>({
        overflow:Math.max(...[e,...e.querySelectorAll('.dialog-body,[id^="daily-weekdays-"]')].map(node=>node.scrollWidth-node.clientWidth)),
        controls:[...e.querySelectorAll('#daily-weekdays-2 label,#daily-weekdays-2 button')].map(control=>{
          const r=control.getBoundingClientRect();
          return r.height>=44 && control.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        }),
        bottom:e.querySelector('.dialog-foot').getBoundingClientRect().bottom
      }));
      geometry.push({width,theme,scale,preview,editor});
      await capture('editor-'+theme);
      check('七天预览和星期编辑器无横向溢出，保存栏可见 '+scale,
        preview.doc<=2 && preview.overflow<=2 && preview.buttons.every(h=>h>=44) && editor.overflow<=2 &&
        editor.controls.length===10 && editor.controls.every(Boolean) && editor.bottom<=768);
      await page.evaluate(()=>render());
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      await settled();
      check('取消编辑后返回同一模板的编辑按钮 '+scale,await list.locator('[data-week-edit="3"]')
        .evaluate(button=>button===document.activeElement));
    }
    await page.evaluate(()=>document.documentElement.style.fontSize='100%');
    check('修改、重开和预览只写入一次设置',posts.join()==='/api/workspace-schedule' && await runCount()===0);

    check('今天无匹配模板时可手动汇总待办',await at('#daily-generate').innerText()==='汇总今日待办');
    const empty = await generate();
    check('汇总结果不提供派发，区分未配置和当天无任务',empty.day===today && !empty.items.length && empty.excluded_count===3 &&
      !await at('[data-dispatch-plan]').count() && !await at('[data-daily-item]').count() &&
      (await at('#daily-action-feedback').innerText()).includes('当天没有安排任务'));
    await capture('summary');

    // Drop only the POST response. The real server commits before the browser sees the failure.
    const settingsPath = '/api/workspace-schedule';
    const loseReceipt = async route => {
      if (route.request().method()!=='POST') return route.continue();
      await route.fetch();
      await route.abort('failed');
    };
    await edit();
    await toggle(1,now);
    await at('#daily-schedule-options > summary').click();
    await at('#schedule-enabled').uncheck();
    await page.route(url+settingsPath,loseReceipt);
    await submit.click();
    const verify = at('#operations-check');
    await verify.waitFor();
    await page.unroute(url+settingsPath);
    check('保存回执丢失时保护星期草稿，避免再次提交',await submit.isDisabled() &&
      await preset(1,'weekdays').isDisabled() && await at('#daily-weekday-1-'+now).isDisabled());
    await verify.click();
    await saved(3);
    const revised = await overview();
    assert.deepEqual(revised.settings.tasks[1].weekdays,sorted(now,tomorrow));
    check('只读核对找回已保存的星期，没有重复提交',posts.filter(p=>p===settingsPath).length===2 &&
      revised.settings.revision===3 && !revised.settings.enabled && !revised.next_run_at &&
      revised.upcoming[0].template_numbers.join()==='2' && await runCount()===0);

    // A second tab saves a different weekday for the very same template.
    const peer = await context.newPage();
    peer.on('pageerror',error=>errors.push(error.message));
    await peer.goto(url);
    await peer.waitForFunction(()=>state.connected && !state.busy);
    const changeInPeer = (index,weekdays,generate=false) => peer.evaluate(async ({index,weekdays,generate})=>{
      const {settings} = await api('/api/workspace-schedule');
      settings.tasks[index].weekdays=weekdays;
      const updated = await api('/api/workspace-schedule',settings);
      return generate ? api('/api/daily-plans/generate',{}) : updated;
    },{index,weekdays,generate});
    await edit();
    await choose(0,[tomorrow]);
    await changeInPeer(0,[other]);
    const postResponse = path => page.waitForResponse(r=>r.url()===url+path && r.request().method()==='POST');
    const [conflict] = await Promise.all([postResponse(settingsPath),submit.click()]);
    await verify.click();
    await at('#operations-current').waitFor();
    const currentText = await at('#operations-current').innerText();
    check('跨页仅星期不同也能识别冲突，保留本页草稿并显示对方版本',conflict.status()===409 &&
      currentText.includes('v4') && currentText.includes('周'+'一二三四五六日'[other-1]) &&
      (await selected(0)).join()===String(tomorrow) && await submit.isDisabled() && await preset(0,'all').isDisabled());
    await page.keyboard.press('Escape');
    await at('#confirm-submit').click();
    await dialog.waitFor({state:'hidden'});
    await page.reload();
    await ready();
    const plan = await generate();
    check('重新生成同一天计划仅纳入匹配的原模板 2',plan.id===empty.id && plan.schedule_revision===4 && plan.excluded_count===2 &&
      plan.items.length===1 && plan.items[0].id==='daily-task-2' && plan.items[0].status==='READY' &&
      await at('[data-daily-item="daily-task-2"] .daily-item-number').innerText()==='任务 2' && await runCount()===0);

    // Replace that plan after the first tab clicks dispatch but before its request
    // reaches the service. Holding the request makes the race deterministic.
    const dispatchPath = '/api/daily-plans/'+plan.id+'/dispatch';
    const dispatch = at('#daily-dispatch-'+plan.id);
    const headers=await page.evaluate(()=>({'X-Agent-Workspace':state.workspaceId,'X-Agent-Token':state.meta.csrf_token}));
    const staleHeaders={...headers,'X-Agent-Token':'expired-session'};
    const reads=await Promise.all([settingsPath,'/api/daily-plans/'+plan.id].map(path=>
      context.request.get(url+path,{headers:staleHeaders})));
    check('旧会话无法读取计划设置或任务详情',reads.every(response=>response.status()===403));
    const invalid=[null,true,-1,'4',4.5].map(schedule_revision=>({schedule_revision}));
    invalid.push({schedule_revision:4,unexpected:true});
    for(const data of invalid){
      const response=await context.request.post(url+dispatchPath,{headers,data});
      assert.equal(response.status(),400,'unexpected dispatch response for '+JSON.stringify(data));
    }
    check('无效版本或多余字段均不会派发任务',await runCount()===0 && !(await overview()).plans[0].dispatch);
    let replacement, peerError;
    await page.route(url+dispatchPath,async route=>{
      try { replacement=await changeInPeer(2,[now],true); }
      catch(error) { peerError=error; }
      await route.continue();
    },{times:1});
    const [stale] = await Promise.all([postResponse(dispatchPath),dispatch.click()]);
    if (peerError) throw peerError;
    check('另一页替换同 ID 计划后，旧派发携带所见版本并被拒绝，未误发新版任务',
      replacement.id===plan.id && replacement.schedule_revision===5 && replacement.items.length===2 &&
      stale.request().postDataJSON().schedule_revision===4 && stale.status()===409 && await runCount()===0);
    await at('#daily-action-refresh').click();
    await page.waitForFunction(()=>state.dailyActionFeedback.phase==='observed' && !state.dailyActionFeedback.reading);
    check('只读刷新展示新版任务，不自动重试派发',await at('[data-daily-item]').count()===2 &&
      await at('[data-daily-item="daily-task-3"]').isVisible() && posts.filter(p=>p===dispatchPath).length===1 && await runCount()===0);
    await peer.close();

    await page.route(url+dispatchPath,loseReceipt,{times:1});
    await dispatch.click();
    await at('#daily-action-refresh').click();
    await page.waitForFunction(()=>state.dailyActionFeedback.phase==='observed' && !state.dailyActionFeedback.reading);
    const delivered = (await overview()).plans[0];
    assert.deepEqual(delivered.items.map(item=>item.id),['daily-task-2','daily-task-3']);
    assert.deepEqual(delivered.items.map(item=>item.task.goal),['汇总各区域项目进展',goal]);
    assert.deepEqual(await at('.daily-item-number').allInnerTexts(),['任务 2','任务 3']);
    check('派发回执丢失后只读恢复，实际仅创建两个不同的待启动任务',
      new Set(delivered.items.map(item=>item.run_id)).size===2 && delivered.items.every(item=>
        item.status==='DISPATCHED' && item.run_id && item.run_status==='CREATED') &&
      posts.filter(p=>p===dispatchPath).length===2 && await runCount()===2);
    await capture('dispatched');
    await edit();
    await choose(1,[tomorrow]);
    await choose(2,[later]);
    await submit.click();
    await saved(6);
    const frozen = await overview();
    assert.deepEqual(frozen.plans[0].items.map(item=>item.run_id),delivered.items.map(item=>item.run_id));
    check('修改星期只更新预览，已派发计划保留旧版本和原任务',!frozen.upcoming[0].template_numbers.length &&
      frozen.plans[0].schedule_revision===5 && await at('[data-daily-item]').count()===2 && await runCount()===2);
    check('浏览器无未捕获异常',!errors.length);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){
    console.error('Evidence: '+output);
    if(page)await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  }finally{
    if(browser)await browser.close();
    if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
