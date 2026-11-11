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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-task-header-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-header', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    await page.evaluate(async () => {
      const {definition} = await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      await api('/api/agents', {name: '任务验收助理', description: '隔离 UI 验收', runtime: 'mock', model: '', options: {}, prompt: '整理简短检查结果。', skills: [], mcp_servers: [], revision: 0, definition});
      await refresh(); await newTask();
    });
    await page.locator('#task-goal').fill('检查任务的阅读与操作体验');
    await page.locator('#task-agent').selectOption({label: '任务验收助理'});
    await page.locator('#create-form button[type="submit"]').click();
    await page.waitForSelector('.task-chat-answer');
    const toggle = page.locator('#task-actions-toggle'), menu = page.locator('.task-actions-menu');
    const menuOpen = () => menu.evaluate(el => el.open);
    const activeId = () => page.evaluate(() => document.activeElement.id);
    const refresh = () => page.evaluate(async () => { state.fingerprint = ''; await refresh(); });
    check('初始仅显示任务信息与更多操作', !await page.locator('#task-name-open').isVisible() && await page.locator('[data-chat-properties]').isVisible() && await toggle.isVisible());
    await toggle.focus(); await page.keyboard.press('ArrowDown');
    check('方向键打开操作并定位首项', await menuOpen() && await activeId() === 'task-favorite-action');
    await page.keyboard.press('End');
    check('End 定位最后操作', await activeId() === 'task-archive-action');
    await page.keyboard.press('Home');
    await refresh();
    check('后台刷新保留展开和原操作焦点', await menuOpen() && await activeId() === 'task-favorite-action');
    await page.keyboard.press('Escape');
    check('Esc 收起后返回更多操作', !await menuOpen() && await activeId() === 'task-actions-toggle');
    await toggle.click();
    await page.locator('#task-chat-input').click();
    check('点击输入区收起操作且不抢焦点', !await menuOpen() && await activeId() === 'task-chat-input');
    await toggle.click();
    await page.locator('#task-name-open').click();
    await refresh();
    await page.locator('#task-name-dismiss').click();
    await page.waitForFunction(() => document.activeElement.id === 'task-name-open');
    check('名称窗口经后台刷新后返回原操作', await menuOpen());
    await page.locator('#task-name-open').click();
    await page.locator('#task-name-input').fill('优化后的任务名称');
    await page.locator('#task-name-save').click();
    await page.waitForFunction(() => !document.querySelector('#task-name-dialog[open]') && document.activeElement.id === 'task-name-open');
    check('保存名称后恢复可见操作入口', await menuOpen() && (await page.locator('.task-thread-header h2').innerText()).includes('优化后的任务名称'));

    let releaseFavorite, writes = 0;
    await page.route('**/favorite', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      writes++; await new Promise(resolve => { releaseFavorite = resolve; }); await route.continue();
    });
    await page.locator('#task-favorite-action').click();
    await page.waitForFunction(() => document.getElementById('task-favorite-action').getAttribute('aria-busy') === 'true');
    for (let i = 0; !releaseFavorite && i < 100; i++) await delay(10);
    assert.ok(releaseFavorite, 'Delayed favorite request started');
    await page.locator('#task-favorite-action').press('Enter');
    check('收藏等待保留操作焦点并防止重复提交', await menuOpen() && await activeId() === 'task-favorite-action' && writes === 1);
    await page.keyboard.press('Escape');
    releaseFavorite();
    await page.waitForFunction(() => state.detail.favorite.favorited);
    check('迟到收藏回执不重新打开已关闭的操作', !await menuOpen() && await activeId() === 'task-actions-toggle');
    await page.unroute('**/favorite');
    await toggle.click();
    check('重新打开显示已收藏状态', await page.locator('#task-favorite-action').getAttribute('aria-pressed') === 'true');
    await page.route('**/favorite', route => route.request().method() === 'POST' ? route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: '验收用服务异常'})}) : route.continue());
    await page.locator('#task-favorite-action').click();
    await page.waitForFunction(() => document.activeElement.id === 'task-favorite-review');
    check('收藏失败转到可见核对入口', !await menuOpen() && await page.locator('#task-favorite-review').isVisible());
    await page.unroute('**/favorite');
    await page.locator('#task-favorite-review').click();
    await page.waitForFunction(() => !document.getElementById('task-favorite-review'));
    check('核对完成返回更多操作而非隐藏按钮', await activeId() === 'task-actions-toggle');

    await toggle.click();
    await page.locator('#task-archive-action').click();
    await page.waitForFunction(() => state.detail.archive?.archived || state.detail.conversation?.archive?.archived);
    check('归档后仍可从原位置移回列表', await menuOpen() && (await page.locator('#task-archive-action').innerText()).includes('移回'));
    await page.locator('#task-archive-action').click();
    await page.waitForFunction(() => !taskArchiveValue().archived && !taskArchiveOperation()?.pending);
    check('移回列表保留任务内容和操作焦点', await activeId() === 'task-archive-action' && await page.locator('.task-chat-answer').count() > 0);
    await page.route('**/archive', route => route.request().method() === 'POST' ? route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: '验收用服务异常'})}) : route.continue());
    await page.locator('#task-archive-action').click();
    await page.waitForSelector('#task-archive-review');
    await page.locator('#task-archive-review').click();
    await page.waitForFunction(() => !document.getElementById('task-archive-review'));
    check('归档核对完成后的返回入口可见', await activeId() === 'task-actions-toggle');
    await page.unroute('**/archive');
    // Different execution states use the production renderer; do not issue a write.
    await page.evaluate(() => { window.savedDetail = structuredClone(state.detail); taskChatPageHidden = true; });
    for (const mode of ['running', 'resumable', 'stopping']) {
      await page.evaluate(mode => {
        const c = state.detail.conversation;
        c.active = true; c.resumable = mode === 'resumable'; c.cancellation = mode === 'stopping' ? {pending: true, error: '可重试停止'} : null;
        render();
      }, mode);
      check(mode + '：执行控制始终在更多操作外', await page.locator('.task-thread-header-actions > [data-chat-stop],.task-thread-header-actions > [data-chat-resume]').isVisible());
    }
    await page.evaluate(() => { state.detail = savedDetail; taskChatPageHidden = false; render(); });
    await page.locator('#task-chat-input').fill('这是一条还没有发送的补充要求');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const width of [1024, 1280, 1440, 1920]) {
        await page.setViewportSize({width, height: 768});
        await page.evaluate(() => { document.documentElement.style.fontSize = '100%'; });
        const normal = await page.evaluate(() => ({header: document.querySelector('.task-thread-header').clientHeight, reading: document.getElementById('task-message-list').clientHeight}));
        if (normal.reading < 180) {
          await page.screenshot({path: path.join(output, 'reading-space-failure.png'), fullPage: true});
          console.log(await page.evaluate(() => [...document.querySelectorAll('.task-thread-panel,.task-thread-header,.task-thread-layout,.task-thread-main,.task-message-list,.task-chat-composer,.task-thread-panel>.notice')].map(el => ({class: el.className, height: el.clientHeight, minHeight: getComputedStyle(el).minHeight, flex: getComputedStyle(el).flex}))));
          console.log('Evidence: ' + output);
        }
        check(theme + ' / ' + width + '：正常字号保留阅读空间', normal.reading >= 180);
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        const large = await page.evaluate(() => ({header: document.querySelector('.task-thread-header').clientHeight, reading: document.getElementById('task-message-list').clientHeight, overflow: document.documentElement.scrollWidth > innerWidth}));
        check(theme + ' / ' + width + '：大字号可读且无横向溢出', large.reading >= 180 && !large.overflow);
        geometry.push({theme, width, normal, large});
      }
    }
    await page.setViewportSize({width: 1024, height: 768});
    await toggle.click();
    await page.locator('#task-archive-action').focus();
    check('大字号操作面板未被外层裁切', await page.locator('#task-archive-action').evaluate(el => {
      const box = el.getBoundingClientRect(), panel = el.closest('.task-thread-panel').getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return box.left >= panel.left && box.right <= panel.right && box.bottom <= panel.bottom && el.contains(hit);
    }));
    await page.screenshot({path: path.join(output, 'task-header-large-menu.png')});
    await page.keyboard.press('Escape');
    await page.locator('#task-chat-form button[type="submit"]').scrollIntoViewIfNeeded();
    check('大字号下输入和发送均可到达，草稿仍保留', await page.locator('#task-chat-form button[type="submit"]').evaluate(el => {
      const box = el.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }) && await page.locator('#task-chat-input').inputValue() === '这是一条还没有发送的补充要求');
    await page.screenshot({path: path.join(output, 'task-header-large-compose.png')});
    await page.evaluate(() => { document.documentElement.style.fontSize = '100%'; window.scrollTo(0, 0); });
    await page.screenshot({path: path.join(output, 'task-header-desktop.png')});
    check('浏览器没有未捕获异常', errors.length === 0);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({passed: checks.length, checks, geometry, errors}, null, 2));
    console.log('Evidence: ' + output);
  } finally {
    if (browser) await browser.close();
    if (server.exitCode === null) {
      server.kill('SIGINT');
      await Promise.race([new Promise(resolve => server.once('exit', resolve)), delay(3000)]);
      if (server.exitCode === null) server.kill('SIGKILL');
    }
    await fs.writeFile(path.join(output, 'server.log'), serverLog);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
