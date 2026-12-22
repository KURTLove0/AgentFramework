/* Page refresh, interrupted navigation and keyboard recovery with the mock runtime in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-recovery-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-recovery', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    const page = await browser.newPage({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => state.connected && !state.busy);

    page.setDefaultTimeout(6000);
    const nav = name => page.locator('[data-nav="' + name + '"]');
    const ready = name => page.waitForFunction(view => state.view === view && !state.busy &&
      !state.pageReadIssue && !document.querySelector('#content .route-loading, #content .route-error') &&
      document.querySelector('#main-navigation [aria-current="page"]')?.dataset.nav === view, name);
    const open = async name => { await nav(name).click(); await ready(name); };
    const focus = () => page.evaluate(() => document.activeElement.dataset.nav || document.activeElement.id);
    // Hold one real response even after the request was aborted. Late completion
    // must not affect another route, including another visit to the same URL.
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = async (input, options) => {
        const pending = window.pendingPage;
        if (!pending || pending.hit || !String(input).startsWith(pending.path) ||
            (pending.manual && state.pageRefresh?.targetCycle !== state.refreshCycle) ||
            options?.method !== pending.method || (pending.view && state.view !== pending.view)) return original(input, options);
        pending.hit = true;
        pending.cycle = state.refreshCycle;
        pending.signal = options.signal;
        const response = await original(input, {...options, signal: undefined});
        await new Promise(resolve => pending.release = resolve);
        pending.done = true;
        if (pending.failure) return new Response(JSON.stringify({error: '模拟读取失败'}), {status: pending.failure});
        return response;
      };
    });
    const hold = (path, failure = 0, view = '', method = 'GET', manual = false) => page.evaluate(options => {
      window.pendingPage = options;
    }, {path, failure, view, method, manual});
    const holdManual = (failure = 0) => hold('/api/standards', failure, 'registry', 'GET', true);
    const held = () => page.waitForFunction(() => !!window.pendingPage.release);
    const release = async () => {
      await page.evaluate(() => window.pendingPage.release());
      await page.waitForFunction(() => window.pendingPage.done);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const delayed = async (view, path, failure = 0) => {
      await hold(path, failure, view);
      await nav(view).click();
      await held();
    };
    await delayed('registry', '/api/standards');
    await nav('registry').press('ArrowUp');
    check('慢读取期间可继续选择相邻导航入口', await focus() === 'library');
    await release();
    const after = await focus();
    await ready('registry');
    const afterRender = await focus();
    await delayed('skills', '/api/skills', 503);
    await nav('domains').click();
    const navigated = await ready('domains').then(() => true, () => false);
    const aborted = await page.evaluate(() => window.pendingPage.signal.aborted);
    await release();
    await ready('domains');
    geometry.push({after, afterRender, navigated, aborted});
    check('迟到的页面不会抢走移至侧栏的焦点', afterRender === 'library');
    check('旧请求未返回时新页面已可操作', navigated && aborted);
    check('旧页失败不会污染新页面', await page.locator('#error-banner').isHidden());
    const paths = [
      ['workbench', '/api/attention'], ['workbench', '/api/task-draft'],
      ['runs', '/api/runs?limit='], ['registry', '/api/standards'],
      ['daily', '/api/workspace-schedule'], ['evaluations', '/api/agent-alerts?'],
      ['evaluations', '/api/agent-evaluations?'], ['workspaces', '/api/workspaces'],
      ['agents', '/api/agents?view=catalog'], ['workflows', '/api/workflow-chat'],
      ['workflows', '/api/workflow-runs?'], ['library', '/api/knowledge-hub?'],
      ['domains', '/api/agent-domains?'], ['runtimes', '/api/operation-status']
    ];
    for (const [view, endpoint] of paths) {
      const next = view === 'registry' ? 'agents' : 'registry';
      if (await page.evaluate(view => state.view === view, view)) await open(next);
      await delayed(view, endpoint);
      await open(next);
      const stopped = await page.evaluate(() => window.pendingPage.signal.aborted);
      // Re-enter while the earlier response is still held, then deliver stale data.
      await open(view);
      await release();
      await ready(view);
      const valid = await page.evaluate(view => !state.pageReadIssue && !state.workspaceSwitching &&
        document.querySelector('#error-banner').hidden && document.querySelector('#page-progress').hidden &&
        !document.querySelector('#content[aria-busy=true]') && !state.libraryRead?.pending &&
        !state.attentionInbox?.pending && state.view === view && !!document.querySelector('main h1'),view);
      geometry.push({view, endpoint, stopped, valid});
      check('取消过期读取并重返原页面，迟到结果不占用界面 ' + endpoint, stopped && valid);
    }

    const standards = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/standards') standards.push(request.method());
    });
    await delayed('registry', '/api/standards', 429);
    // Pass a complete polling interval during the slow read. A queued
    // background poll must not immediately bypass the rate limit.
    await delay(1700);
    await release();
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    await delay(1700);
    const rateLimited = {requests:standards.slice(), focus:await focus(), status:await page.evaluate(() => state.routeErrorStatus)};
    console.log('Rate limit: ' + JSON.stringify(rateLimited));
    check('慢请求返回限流后，轮询、切回标签和恢复联网都不会自动再发', rateLimited.requests.join() === 'GET' && rateLimited.status === 429);
    await page.locator('#route-error-retry').waitFor();
    check('首次读取失败时定位错误标题并保留可用导航',
      await focus() === 'route-error-title' && await page.locator('#route-error-title').innerText() === '请求过于频繁');
    check('首次失败只在正文提供一次重试，说明与标题关联',
      await page.locator('#error-banner').isHidden() && await page.getByRole('button',{name:'重新读取'}).count() === 1 &&
      await page.locator('#route-error-title').evaluate(el=>document.getElementById(el.getAttribute('aria-describedby'))?.innerText.includes('稍后')));
    await page.screenshot({path:path.join(output,'retry.png')});
    await hold('/api/standards');
    await page.locator('#route-error-retry').press('Enter');
    await held();
    const coalesced = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('[data-action=refresh]')).filter(button=>button.checkVisibility());
      const before = state.refreshCycle;
      buttons.forEach(button => button.click());
      return buttons.length === 2 && buttons.every(button => button.getAttribute('aria-busy') === 'true' &&
        button.getAttribute('aria-disabled') === 'true') && state.refreshCycle === before && !state.refreshAgain;
    });
    check('顶部和正文同时重试在等待中只发起一次刷新', coalesced && standards.join() === 'GET,GET');
    await release(); await ready('registry');
    check('重试完成后焦点进入正文并恢复刷新入口', await focus() === 'content' &&
      await page.locator('[data-action=refresh][aria-busy=true]').count() === 0);
    await page.locator('#registry-search').fill('report');
    // Do not spend the one injected 429 on a timer tick that can run
    // before Playwright finishes focusing and clicking the toolbar.
    await holdManual(429);
    await page.locator('.topbar [data-action=refresh]').click();
    await held(); await release();
    await page.locator('#page-error-retry').waitFor();
    check('手工刷新收到限流后已停止等待，横幅属于刚才的请求',await page.evaluate(()=>
      state.routeErrorStatus===429&&!state.busy&&!state.pageRefresh&&state.refreshCycle===window.pendingPage.cycle));
    check('刷新失败仍可查看之前的搜索结果', await page.locator('#registry-search').inputValue() === 'report' &&
      (await page.locator('#page-error-context').textContent()).includes('上次读取'));
    check('已有结果时只显示横幅，明确指出上次读取的时间',await page.locator('.route-error').count()===0 &&
      await page.getByRole('button',{name:'重新读取'}).count()===1 && /\d\d:\d\d:\d\d/.test(await page.locator('#page-error-context').innerText()));
    await holdManual();
    await page.locator('#page-error-retry').press('Enter');
    await held();
    const busy = await page.evaluate(() => {
      const buttons = [document.querySelector('.topbar [data-action=refresh]'), document.querySelector('#page-error-retry')];
      const cycle = state.refreshCycle;
      for(const button of buttons) button.click();
      return cycle===window.pendingPage.cycle && buttons.every(button=>button.getAttribute('aria-busy')==='true'&&button.getAttribute('aria-disabled')==='true') &&
        state.refreshCycle===cycle && !state.refreshAgain;
    });
    check('顶部和横幅同时重试在等待中只发起一次刷新',busy);
    await page.locator('#registry-search').fill('draft');
    await release(); await ready('registry');
    check('重试期间的新输入及焦点保持原样', await focus() === 'registry-search' &&
      await page.locator('#registry-search').inputValue() === 'draft' && await page.locator('#error-banner').isHidden());

    await page.route('**/api/standards',route=>route.fulfill({status:429,contentType:'text/plain',body:'Too many requests'}),{times:1});
    await page.evaluate(()=>requestPageRefresh());
    check('非 JSON 限流响应仍提示稍后重试，不误报断网',await page.evaluate(()=>
      state.routeErrorStatus===429&&state.connected&&document.getElementById('connection').dataset.status==='degraded'&&
      document.getElementById('error-banner').innerText.includes('请求过于频繁')));
    await page.locator('#page-error-retry').press('Enter');await ready('registry');

    // An explicit retry while the previous read is in flight still owns a
    // subsequent cycle. Ignore only timer ticks and passive browser events.
    await hold('/api/standards',503);
    await page.evaluate(()=>{void refresh();});await held();
    const previous=await page.evaluate(()=>state.refreshCycle);
    await page.locator('.topbar [data-action=refresh]').press('Enter');
    check('后台请求未结束时明确刷新仍排队并显示进度',await page.evaluate(()=>state.refreshAgain&&
      document.activeElement.matches('.topbar [aria-busy=true]')));
    // Capture the exact cycle that resolves the user's queued refresh.
    // The next 1.5 s poll may run before Playwright returns from ready().
    await page.evaluate(()=>{
      const pending=state.pageRefresh;
      pending.promise.then(()=>{
        window.queuedRecovery={target:pending.targetCycle,cycle:state.refreshCycle,
          complete:!state.pageRefresh&&!state.pageReadIssue&&!state.busy&&!state.refreshAgain,
          focused:document.activeElement.matches('.topbar [data-action=refresh]'),
          busy:document.activeElement.hasAttribute('aria-busy')};
      });
    });
    await release();await ready('registry');
    const queued=await page.evaluate(()=>window.queuedRecovery);
    geometry.push({previous,queued});
    check('旧请求失败不吞掉已排队的手工刷新',queued?.target===previous+1&&queued.cycle===queued.target&&
      queued.complete&&queued.focused&&!queued.busy&&await page.evaluate(()=>!state.pageRefresh&&
       document.activeElement.matches('.topbar [data-action=refresh]')&&!document.activeElement.hasAttribute('aria-busy')));

    await page.evaluate(()=>{location.hash='#/runs/missing-recovery-record';});
    await page.locator('#route-error-return').waitFor();
    check('记录不存在时保留明确的列表返回路径，无多余重试横幅',
      await page.locator('#route-error-return').getAttribute('href')==='#/runs'&&
      await page.locator('#error-banner').isHidden()&&!await page.locator('#route-error-retry').count());
    await page.locator('#route-error-return').press('Enter');await ready('runs');
    check('键盘返回列表可恢复常规读取',await page.evaluate(()=>!state.routeErrorStatus&&!state.selected&&
      document.querySelector('#updated').innerText.includes('已同步')&&document.querySelector('main').contains(document.activeElement)));

    // Navigation can abandon a read. An already accepted write must still
    // deliver its original receipt without retrying under a different page.
    const writes = [];
    page.on('request', request => { if (request.method() === 'POST') writes.push(new URL(request.url()).pathname); });
    await hold('/api/task-draft', 0, '', 'POST');
    await page.evaluate(() => {
      window.pendingWrite = api('/api/task-draft', {revision:0, draft:{goal:'保留此次写入'}})
        .then(value => value, error => ({error:error.message}));
    });
    await held();
    await open('domains');
    const writeActive = await page.evaluate(() => !window.pendingPage.signal.aborted);
    await release();
    const saved = await page.evaluate(async () => [await window.pendingWrite, await api('/api/task-draft')]);
    check('切页时已提交的草稿只写一次，原回执与核对结果一致', writeActive &&
      writes.join() === '/api/task-draft' && saved[0].revision === 1 && saved[0].draft?.goal === '保留此次写入' &&
      require('node:util').isDeepStrictEqual(saved[0], saved[1]));
    check('浏览器无未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){
    const page=browser?.contexts()[0]?.pages()[0];
    if(page){console.error('Evidence: '+output);await page.screenshot({path:path.join(output,'failure.png')});}
    throw error;
  }finally{if(browser)await browser.close();server.kill('SIGTERM');}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
