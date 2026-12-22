/* Real mock-runtime task in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-run-filters-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-filters', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [];
  const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
  try {
    const url = 'http://127.0.0.1:' + port;
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw new Error('Test service failed: ' + serverLog);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const context = await browser.newContext({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => state.connected && !state.busy);
    await page.evaluate(async () => {
      const {definition} = await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      await api('/api/agents', {name: '任务验收助理', description: '隔离 UI 验收', runtime: 'mock', model: '', options: {}, prompt: '整理简短检查结果。', skills: [], mcp_servers: [], revision: 0, definition});
      await refresh(); await newTask();
    });
    await page.locator('#task-goal').fill('检查任务的阅读与操作体验');
    await page.locator('#task-agent').selectOption({label: '任务验收助理'});
    await page.locator('#create-form button[type="submit"]').click();
    await page.waitForSelector('.task-chat-answer');
    const taskId = await page.evaluate(() => taskFavoriteIdentity());
    await page.evaluate(() => navigate('runs'));
    await page.waitForSelector('#run-search');
    const settled = () => page.waitForFunction(() => state.view === 'runs' && !state.selected && !runHistoryState().pending && runHistoryState().dataPath === runsRequest() && document.querySelector('.run-list-panel') && document.getElementById('content').getAttribute('aria-busy') !== 'true');
    const activeId = () => page.evaluate(() => document.activeElement?.id);
    const chip = key => page.locator('#run-filter-remove-' + key);
    const query = () => page.evaluate(() => Object.fromEntries(new URL(runsRequest(), location.origin).searchParams));
    const rows = () => page.locator('.run-list-panel tbody tr[data-run]').count();
    const setFilters = values => page.evaluate(async values => {Object.assign(state, values); await refreshRunList();}, values);
    await settled();
    check('列表显示真实模拟任务', await rows() === 1);

    await page.locator('#run-search').fill('检查');
    await page.locator('#status-filter').selectOption('SUCCEEDED');
    await settled();
    check('关键词与状态均有独立移除标签', await chip('search').isVisible() && await chip('status').isVisible() && await page.locator('.run-filter-count').innerText() === '2' && await rows() === 1);
    await chip('search').focus();
    await page.evaluate(() => renderRunHistory());
    check('后台重绘保留筛选标签焦点', await activeId() === 'run-filter-remove-search');
    await page.keyboard.press('Enter');
    await settled();
    check('清除关键词保留状态，并移到下一条件', (await query()).status === 'SUCCEEDED' && !(await query()).search && await activeId() === 'run-filter-remove-status');
    await page.keyboard.press('Enter');
    await settled();
    check('清除最后条件返回搜索框', !await page.locator('[data-run-clear]').count() && await activeId() === 'run-search');

    await page.locator('#run-sort').selectOption('updated_desc');
    await page.locator('#run-search').fill('<img src=x onerror=alert(1)>');
    await settled();
    check('筛选值按纯文本展示，完整值可检查', await chip('search').getAttribute('title') === '搜索：<img src=x onerror=alert(1)>' && !await chip('search').locator('img').count());
    await page.locator('#run-filters-clear').click();
    await settled();
    check('清除全部保留用户选择的排序', (await query()).sort === 'updated_desc' && await rows() === 1);

    await setFilters({search:'检查',filter:'SUCCEEDED',runAgent:'agent-outside-directory',runDomain:'past-domain@1.0.0',runFiltersOpen:true});
    check('目录缺失的智能体仍显示实际筛选值', await page.locator('#run-agent-filter').inputValue() === 'agent-outside-directory' && (await page.locator('#run-agent-filter-selected').innerText()).includes('目录中未找到'));
    check('目录缺失的领域仍显示实际筛选值', await page.locator('#run-domain-filter').inputValue() === 'past-domain@1.0.0' && (await page.locator('#run-domain-filter-selected').innerText()).includes('目录中未找到'));
    check('当前条件数量涵盖关键词、状态及不可用资源', await page.locator('.run-filter-count').innerText() === '4' && (await page.locator('#run-filters-toggle').getAttribute('aria-label')).includes('4 项'));
    await page.reload();
    await settled();
    check('刷新恢复缺失资源条件，不误显示全部', await page.locator('#run-agent-filter').inputValue() === 'agent-outside-directory' && await page.locator('#run-domain-filter').inputValue() === 'past-domain@1.0.0' && (await query()).agent_id === 'agent-outside-directory' && (await query()).domain === 'past-domain@1.0.0');
    await chip('agent').click();
    await settled();
    check('逐项移除智能体保留领域并定位下一标签', !(await query()).agent_id && (await query()).domain === 'past-domain@1.0.0' && await activeId() === 'run-filter-remove-domain');
    await chip('domain').press('Enter');
    await settled();
    check('移除最后一个资源条件后定位前一标签并恢复结果', !(await query()).domain && await activeId() === 'run-filter-remove-status' && await rows() === 1);
    await page.locator('#run-filters-clear').click();
    await settled();

    await page.evaluate(async () => {
      state.runAgent = state.agents[0].id; state.runDomain = 'none'; await refreshRunList();
    });
    check('已有资源与未指定领域保留正常可选标签', (await page.locator('#run-agent-filter-selected').innerText()).includes('任务验收助理') && await page.locator('#run-domain-filter-selected').innerText() === '未指定领域' && !await page.locator('#run-agent-filter option:checked').isDisabled());
    await page.locator('#run-filters-clear').click();
    await settled();

    let releaseOld;
    await page.route('**/api/runs?*', async route => {
      if (new URL(route.request().url()).searchParams.get('search') !== '旧条件') return route.continue();
      await new Promise(resolve => {releaseOld = resolve;});
      await route.continue();
    });
    await page.locator('#run-search').fill('旧条件');
    for (let attempt = 0; !releaseOld && attempt < 150; attempt++) await delay(10);
    assert.ok(releaseOld, 'Delayed search started');
    await page.evaluate(() => {window.oldListRead = runHistoryState().promise;});
    await chip('search').click();
    await settled();
    releaseOld();
    const oldReadAccepted = await page.evaluate(() => oldListRead);
    check('收起关键词后迟到的查询结果不能覆盖当前列表', oldReadAccepted === false && !(await query()).search && await rows() === 1);
    await page.unroute('**/api/runs?*');

    await page.route('**/api/runs?*', route => route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'验收用读取失败'})}));
    await page.locator('#run-search').fill('失败条件');
    await page.waitForSelector('#run-history-retry');
    check('读取失败仍可查看和移除当前条件，不误报无匹配', await chip('search').isVisible() && !await page.locator('.run-list-panel .empty').count());
    check('页脚不会把读取失败标为同步成功',await page.locator('#updated').innerText().then(text=>text.includes('运行记录读取未完成')));
    await page.unroute('**/api/runs?*');
    await page.locator('.top-actions [data-action=refresh]').click();await settled();await page.waitForFunction(()=>!state.pageRefresh&&!state.busy);
    check('顶部刷新重新读取失败的条件，结果和同步提示一致',!await page.locator('#run-history-retry').count()&&await chip('search').isVisible()&&
      (await query()).search==='失败条件'&&await page.locator('#updated').innerText().then(text=>text.includes('已同步')));
    await chip('search').click();
    await settled();

    // Native date fields allow an invalid edit; it must remain separate from
    // the applied query while another independent filter is removed.
    await setFilters({search:'检查',runAfter:'2026-01-10',runBefore:'2026-01-20',runFiltersOpen:true});
    await page.locator('#run-after').fill('2026-01-25');
    await page.locator('#run-after').press('Tab');
    await page.waitForFunction(() => !!state.runDateDraft);
    await chip('search').click();
    await settled();
    check('移除其他条件不会丢失尚未应用的日期编辑', await page.locator('#run-after').inputValue() === '2026-01-25' && await page.locator('#run-date-error').isVisible() && await page.evaluate(() => state.runAfter === '2026-01-10' && state.runBefore === '2026-01-20'));
    await chip('after').click();
    await settled();
    check('移除日期条件明确恢复剩余已应用的日期', await page.locator('#run-after').inputValue() === '' && await page.locator('#run-before').inputValue() === '2026-01-20' && await page.evaluate(() => state.runDateDraft === null));
    await page.locator('#run-filters-clear').click();
    await settled();

    await setFilters({search:'检查',filter:'SUCCEEDED',runFiltersOpen:false});
    await page.locator('.run-list-panel a.task-link').click();
    await page.waitForSelector('.task-conversation-page');
    check('筛选结果仍打开真实任务', await page.evaluate(id => taskFavoriteIdentity() === id, taskId));
    await page.locator('.agent-back-link').click();
    await settled();
    check('返回列表保留关键词、状态及可移除标签', (await query()).search === '检查' && (await query()).status === 'SUCCEEDED' && await page.locator('[data-run-clear]').count() === 2 && await rows() === 1);

    page.setDefaultTimeout(8500);
    await require('./run_presets_checks.cjs')({page,output,check,errors,settled});
    await setFilters({search:'包含很长搜索内容的任务条件'.repeat(5),filter:'SUCCEEDED',runAgent:'no-longer-present-agent-with-a-long-identity',runDomain:'missing-business-domain@1.0.0',runAfter:'2026-01-01',runBefore:'2026-12-31',runFavorites:'only',runVisibility:'all',runFiltersOpen:true});
    for (const theme of ['light','dark']) {
      await page.locator('#appearance-select').selectOption(theme,{force:true});
      for (const width of [1024,1280,1440,1920]) {
        await page.setViewportSize({width,height:768});
        for (const scale of ['100%','200%']) {
          await page.evaluate(scale => {document.documentElement.style.fontSize=scale;}, scale);
          const metrics = await page.evaluate(() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            const copy = rect('.run-page-head>div:first-child'), action = rect('.run-page-head>.toolbar');
            const panel = rect('.run-list-panel');
            return {
              overflow:document.documentElement.scrollWidth>innerWidth,
              headingClear:copy.right<=action.left+1||copy.bottom<=action.top+1||action.bottom<=copy.top+1,
              chips:[...document.querySelectorAll('[data-run-clear]')].map(el => {
                const r=el.getBoundingClientRect(), style=getComputedStyle(el), text=el.querySelector('span').getBoundingClientRect(), icon=el.querySelector('svg').getBoundingClientRect();
                return {font:parseFloat(style.fontSize),height:r.height,inside:r.left>=panel.left&&r.right<=panel.right,clear:text.right<=icon.left+1};
              }),
              legend:[...document.querySelectorAll('.run-composition-item>span:nth-child(2)')].map(el => ({height:el.clientHeight,line:parseFloat(getComputedStyle(el).lineHeight)})),
              labels:[...document.querySelectorAll('.run-advanced-filters label,.run-filter-toggle')].map(el=>parseFloat(getComputedStyle(el).fontSize))
            };
          });
          check(theme+' / '+width+' / '+scale+'：条件可读可操作，页头和统计标签不重叠', !metrics.overflow&&metrics.headingClear&&metrics.chips.length===8&&metrics.chips.every(c=>c.font>=(scale==='200%'?26:13)&&c.height>=40&&c.inside&&c.clear)&&metrics.legend.every(l=>l.height<=l.line*1.1)&&metrics.labels.every(f=>f>=(scale==='200%'?28:14)));
          geometry.push({theme,width,scale,...metrics});
        }
      }
      await page.setViewportSize({width:1024,height:768});
      await page.evaluate(() => {document.documentElement.style.fontSize='100%';window.scrollTo(0,0);});
      await page.screenshot({path:path.join(output,'run-filters-'+theme+'.png'),fullPage:true});
    }
    await page.evaluate(() => {document.documentElement.style.fontSize='200%';});
    await settled();
    // The periodic list refresh can replace a chip between focus and scroll.
    // Hit-test the same live button that received keyboard focus.
    check('放大字号后筛选标签可通过键盘操作且不被遮挡', await page.evaluate(()=>{
      const el=document.getElementById('run-filter-remove-status');
      el.focus({preventScroll:true});
      el.scrollIntoView({block:'center',behavior:'instant'});
      const r=el.getBoundingClientRect();
      return el===document.activeElement&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    }));
    await page.screenshot({path:path.join(output,'run-filters-large.png')});
    await page.keyboard.press('Enter');
    await settled();
    check('移除放大字号条件后焦点继续到相邻标签', await activeId()==='run-filter-remove-favorites');

    // Explicit fresh workspace scope must not inherit acknowledged conditions.
    await page.evaluate(() => {
      const original=state.workspaceId;state.workspaceId='another-workspace';
      runHistoryState();window.crossWorkspaceQuery=runHistoryQuery();
      state.workspaceId=original;
    });
    check('筛选条件不会跨空间继承', await page.evaluate(()=>crossWorkspaceQuery.search===''&&crossWorkspaceQuery.filter==='all'&&crossWorkspaceQuery.runAgent===''&&crossWorkspaceQuery.runDomain===''));
    // The shared heading and status chart also appear on the workbench, where
    // two primary navigation actions must fit beside enlarged introductory copy.
    await page.evaluate(() => navigate('workbench'));
    await page.waitForFunction(() => state.view === 'workbench' && !state.busy && document.querySelector('.run-page-head .toolbar a[href="#/workflows"]'));
    for (const theme of ['light','dark']) {
      await page.locator('#appearance-select').selectOption(theme,{force:true});
      for (const width of [1024,1440]) {
        await page.setViewportSize({width,height:768});
        check(theme+' / '+width+'：工作台共用页头的大字号操作也不遮挡说明', await page.evaluate(() => {
          const copy=document.querySelector('.run-page-head>div:first-child').getBoundingClientRect(),actions=document.querySelector('.run-page-head>.toolbar').getBoundingClientRect();
          return document.documentElement.scrollWidth<=innerWidth&&(copy.right<=actions.left+1||copy.bottom<=actions.top+1);
        }));
      }
    }
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));
    console.log('Evidence: '+output);
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  } catch(error){
    const page=browser?.contexts()[0]?.pages()[0];console.error('Evidence: '+output);
    if(page)await page.screenshot({path:path.join(output,'failure.png')});
    throw error;
  } finally {
    if (browser) await browser.close();
    if (server.exitCode===null) {
      server.kill('SIGINT');
      await Promise.race([new Promise(resolve=>server.once('exit',resolve)),delay(3000)]);
      if (server.exitCode===null) server.kill('SIGKILL');
    }
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
