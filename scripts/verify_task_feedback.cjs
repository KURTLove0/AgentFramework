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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-task-feedback-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-feedback', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    const notice = kind => page.locator('.task-' + kind + '-notice');
    const feedbackState = kind => notice(kind).getAttribute('data-feedback-state');
    const openActions = async () => { if (!await menuOpen()) await toggle.click(); };
    const settleFavorite = () => page.waitForFunction(() => taskFavoriteOperation() && !taskFavoriteOperation().pending);
    const settleArchive = () => page.waitForFunction(() => taskArchiveOperation() && !taskArchiveOperation().pending);
    let writes = 0;
    page.on('request', request => { if (request.method() === 'POST' && /\/(favorite|archive)$/.test(new URL(request.url()).pathname)) writes++; });
    await page.locator('#task-chat-input').fill('这段尚未发送的内容应始终保留。');
    await openActions();
    let release;
    await page.route('**/favorite', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      await new Promise(resolve => { release = resolve; });
      await route.continue();
    });
    await page.locator('#task-favorite-action').click();
    await page.waitForFunction(() => !!taskFavoriteOperation()?.pending);
    check('收藏等待使用独立状态且没有收起入口', await feedbackState('favorite') === 'pending' && !await page.locator('#task-favorite-dismiss').count());
    await page.evaluate(() => dismissTaskFavoriteNotice());
    check('等待中的请求不能被程序化收起', await notice('favorite').isVisible());
    for (let attempt = 0; !release && attempt < 100; attempt++) await delay(10);
    assert.ok(release, 'Waiting request was captured');
    await page.keyboard.press('Escape');
    release();
    await settleFavorite();
    await page.unroute('**/favorite');
    check('成功收藏具有明确文字与成功样式', await feedbackState('favorite') === 'success' && (await notice('favorite').innerText()).includes('已收藏'));
    const writesBeforeDismiss = writes;
    await page.locator('#task-favorite-dismiss').click();
    await refresh();
    check('收起不再刷新出现，不改变收藏或写入服务器', !await notice('favorite').count() && await page.evaluate(() => taskFavoriteValue().favorited) && writes === writesBeforeDismiss);
    check('键盘焦点返回可见的任务操作入口', await activeId() === 'task-actions-toggle');

    await openActions();
    await page.locator('#task-favorite-action').click();
    await settleFavorite();
    check('下一次收藏操作仍显示新的完成反馈', await feedbackState('favorite') === 'success' && (await notice('favorite').innerText()).includes('已取消收藏'));

    await page.route('**/favorite', route => route.request().method() === 'POST' ? route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: '临时连接异常'})}) : route.continue());
    await openActions();
    await page.locator('#task-favorite-action').click();
    await page.waitForSelector('#task-favorite-review');
    check('不确定回执显示待核对，不能收起', await feedbackState('favorite') === 'review' && !await page.locator('#task-favorite-dismiss').count());
    await page.evaluate(() => dismissTaskFavoriteNotice());
    check('恢复入口不会被直接调用收起逻辑隐藏', await page.locator('#task-favorite-review').isVisible());
    await page.unroute('**/favorite');
    // A failed read remains a read-only retry, and does not issue another write.
    await page.route('**/favorite', route => route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: '读取暂时失败'})}));
    const writesBeforeReview = writes;
    await page.locator('#task-favorite-review').click();
    await settleFavorite();
    check('核对读取失败保留恢复入口和错误说明', await feedbackState('favorite') === 'review' && (await notice('favorite').innerText()).includes('核对暂未完成') && writes === writesBeforeReview);
    await page.unroute('**/favorite');
    release = null;
    await page.route('**/favorite', async route => {
      await new Promise(resolve => { release = resolve; });
      await route.continue();
    });
    await page.locator('#task-favorite-review').click();
    await page.waitForFunction(() => taskFavoriteOperation()?.pending);
    check('核对等待仍保留原操作和忙碌状态', await feedbackState('favorite') === 'pending' && await page.locator('#task-favorite-review').getAttribute('aria-busy') === 'true' && await activeId() === 'task-favorite-review');
    for (let attempt = 0; !release && attempt < 100; attempt++) await delay(10);
    assert.ok(release, 'Review request was captured');
    release();
    await settleFavorite();
    await page.unroute('**/favorite');
    check('核对完成后使用真实状态且允许收起', await feedbackState('favorite') === 'success' && await page.locator('#task-favorite-dismiss').isVisible() && !await page.evaluate(() => taskFavoriteValue().favorited));

    // Force browser storage cleanup to fail without changing the server response.
    await page.evaluate(() => {
      window.savedRemoveItem = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function(key) {
        if (key.startsWith('task-favorite:')) throw new DOMException('Storage unavailable', 'SecurityError');
        return savedRemoveItem.call(this, key);
      };
    });
    await openActions();
    await page.locator('#task-favorite-action').click();
    await settleFavorite();
    check('写入成功但恢复记录清理失败显示独立恢复入口', await feedbackState('favorite') === 'review' && await page.locator('#task-favorite-clear').isVisible() && !await page.locator('#task-favorite-dismiss').count());
    await page.evaluate(() => dismissTaskFavoriteNotice());
    check('清理失败不会被收起且原恢复记录仍在', await page.evaluate(() => !taskFavoriteOperation().dismissed && !!sessionStorage.getItem(taskFavoriteKey())));
    await page.evaluate(() => { Storage.prototype.removeItem = savedRemoveItem; });
    await page.locator('#task-favorite-clear').click();
    check('清理完成后才显示成功并提供收起', await feedbackState('favorite') === 'success' && await page.locator('#task-favorite-dismiss').isVisible() && await page.evaluate(() => sessionStorage.getItem(taskFavoriteKey()) === null));

    await openActions();
    await page.locator('#task-archive-action').click();
    await settleArchive();
    check('归档成功明确保留发送新消息的后果说明', await feedbackState('archive') === 'success' && (await notice('archive').innerText()).includes('发送新消息会移回') && !await page.locator('#task-archive-dismiss').count());
    await page.evaluate(() => dismissTaskArchiveNotice());
    check('仍已归档的任务保留上下文提示', await notice('archive').isVisible());
    await page.locator('#task-archive-action').click();
    await settleArchive();
    check('移回列表后的完成提示可收起', await feedbackState('archive') === 'success' && await page.locator('#task-archive-dismiss').isVisible());
    const beforeArchiveDismiss = writes;
    await page.keyboard.press('Escape');
    await page.locator('#task-archive-dismiss').click();
    await refresh();
    check('收起归档回执保留列表状态与可见焦点', !await notice('archive').count() && !await page.evaluate(() => taskArchiveValue().archived) && writes === beforeArchiveDismiss && await activeId() === 'task-actions-toggle');

    await page.route('**/archive', route => route.request().method() === 'POST' ? route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: '临时连接异常'})}) : route.continue());
    await openActions();
    await page.locator('#task-archive-action').click();
    await page.waitForSelector('#task-archive-review');
    check('归档待核对与收藏使用相同反馈语义', await feedbackState('archive') === 'review' && !await page.locator('#task-archive-dismiss').count());
    await page.evaluate(() => dismissTaskArchiveNotice());
    check('归档核对入口不能被直接收起', await page.locator('#task-archive-review').isVisible());
    await page.unroute('**/archive');

    // Measure a success notice beside a recovery notice, with a real unsent draft.
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const width of [1024, 1280, 1440, 1920]) {
        await page.setViewportSize({width, height: 768});
        for (const scale of ['100%', '200%']) {
          await page.evaluate(scale => { document.documentElement.style.fontSize = scale; }, scale);
          const metrics = await page.evaluate(() => {
            const notices = [...document.querySelectorAll('.task-feedback')];
            return {
              overflow: document.documentElement.scrollWidth > innerWidth,
              reading: document.getElementById('task-message-list').clientHeight,
              notices: notices.map(el => {
                const copy = el.querySelector('.task-feedback-copy'), icon = el.querySelector('svg'), action = el.querySelector('button');
                const cr = copy.getBoundingClientRect(), ir = icon.getBoundingClientRect(), ar = action.getBoundingClientRect(), nr = el.getBoundingClientRect();
                return {font: parseFloat(getComputedStyle(copy.querySelector('p')).fontSize), aligned: Math.abs(cr.top - ir.top) < 8, actionInside: ar.left >= nr.left && ar.right <= nr.right && ar.bottom <= nr.bottom, actionHeight: ar.height, status: copy.getAttribute('role'), atomic: copy.getAttribute('aria-atomic')};
              })
            };
          });
          check(theme + ' / ' + width + ' / ' + scale + '：提示一致可读、操作可见、对话有空间', !metrics.overflow && metrics.reading >= 180 && metrics.notices.length === 2 && metrics.notices.every(n => n.font >= (scale === '200%' ? 28 : 14) && n.aligned && n.actionInside && n.actionHeight >= 44 && n.status === 'status' && n.atomic === 'true'));
          geometry.push({theme, width, scale, ...metrics});
        }
      }
      await page.setViewportSize({width: 1024, height: 768});
      await page.evaluate(() => { document.documentElement.style.fontSize = '100%'; window.scrollTo(0, 0); });
      await page.screenshot({path: path.join(output, 'task-feedback-' + theme + '.png'), fullPage: true});
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    check('大字号核对按钮未被其他内容遮挡', await page.locator('#task-archive-review').evaluate(el => {
      // Measure the same live button even if background refresh replaces the row.
      el.scrollIntoView({block:'nearest',behavior:'instant'});
      const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }));
    await page.screenshot({path: path.join(output, 'task-feedback-large.png')});
    await page.locator('#task-archive-review').click();
    await settleArchive();
    check('归档核对完成以成功状态展示当前事实', await feedbackState('archive') === 'success' && (await notice('archive').innerText()).includes('当前任务未归档'));

    // Dismissed receipts are scoped to the current visit; stale versions cannot
    // suppress a later operation, and a new workspace cannot inherit the notice.
    await page.evaluate(() => { document.documentElement.style.fontSize = '100%'; });
    await page.locator('#task-favorite-dismiss').click();
    await page.evaluate(() => {
      window.originalWorkspace = state.workspaceId;
      state.workspaceId = 'different-workspace';
      window.crossScopeNotice = taskFavoriteNotice();
      state.workspaceId = originalWorkspace;
    });
    check('收藏回执不会跨工作空间出现', await page.evaluate(() => crossScopeNotice === ''));
    await openActions();
    await page.locator('#task-favorite-action').click();
    await settleFavorite();
    check('收起旧回执不会隐藏后续的新操作', await notice('favorite').isVisible());
    await page.evaluate(() => {
      window.originalFavorite = structuredClone(state.detail.favorite);
      state.detail.favorite = {favorited: !originalFavorite.favorited, revision: originalFavorite.revision + 1};
      render();
    });
    check('较新版本到达后不展示过期的收藏成功文案', !await notice('favorite').count());
    await page.evaluate(() => { state.detail.favorite = originalFavorite; render(); });

    check('反馈操作始终保留未发送草稿', await page.locator('#task-chat-input').inputValue() === '这段尚未发送的内容应始终保留。');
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
