/* Isolated browser checks; never reads or changes the user's workspace data. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const checks = [];
const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-search-ui-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const python = process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python');
  const server = spawn(python, ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-test', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'ui-review'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let serverLog = '', launchError;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  let browser;
  try {
    const url = 'http://127.0.0.1:' + port;
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw new Error('Test service failed: ' + serverLog);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const page = await browser.newPage({viewport: {width: 1280, height: 900}, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => state.connected && !state.busy);
    let requests = 0, failSkills = false, holdLibrary = false, releaseLibrary;
    await page.route('**/api/**', async route => {
      const request = new URL(route.request().url()), query = request.searchParams.get('search') || request.searchParams.get('query') || '';
      const match = item => JSON.stringify(item).includes(query);
      let body;
      if (request.pathname === '/api/runs' && request.searchParams.get('limit') === '50') {
        const runs = Array.from({length: 16}, (_, i) => ({run_id: 'review-' + i, title: '验收任务 ' + (i + 1), status: 'completed'})).filter(match);
        body = {runs, filtered_total: runs.length};
      } else if (request.pathname === '/api/agents' && request.searchParams.get('view') === 'catalog') {
        body = {agents: [{id: 'review-agent', name: '验收助理', description: '核对界面与流程'}, {id: 'review-long', name: '验收 <img src=x onerror=alert(1)> ' + '长名称'.repeat(30), description: '完整说明'.repeat(50)}]};
      } else if (request.pathname === '/api/workflows' && request.searchParams.get('view') === 'definitions') {
        body = {workflows: [{id: 'review-flow', name: '验收工作流', nodes: [], revision: 1}, {id: 'review-flow-2', name: '验收流程二', nodes: [], revision: 1}]};
      } else if (request.pathname === '/api/workflow-runs') {
        const runs = [{id: 'review-flow-run', name: '验收流程运行', status: 'completed'}].filter(match);
        body = {runs, filtered_total: runs.length};
      } else if (request.pathname === '/api/skills') {
        if (failSkills) return route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: '技能目录暂时不可用'})});
        body = {skills: [{id: 'review-skill', name: '验收技能', status: 'published'}]};
      } else if (request.pathname === '/api/knowledge-hub') {
        if (holdLibrary) { holdLibrary = false; await new Promise(resolve => { releaseLibrary = resolve; }); }
        body = {knowledge: [{ref: 'review-knowledge', title: '验收资料', status: 'published', version: 1}].filter(match)};
      } else return route.continue();
      requests++;
      await route.fulfill({contentType: 'application/json', body: JSON.stringify(body)});
    });
    const open = () => page.locator('[data-action="command"]').click();
    const search = async text => {
      await page.locator('#command-input').fill(text);
      await page.waitForFunction(() => state.commandSession && Object.values(state.commandSession.sources).every(source => !source.pending));
    };
    const filter = kind => page.locator('[data-command-kind="' + kind + '"]');
    const selected = () => page.locator('.command-option[aria-selected="true"]').innerText();
    await open();
    await search('验收');
    check('类型数量涵盖所有已读资源', await filter('all').locator('small').innerText() === '23');
    const beforeFilter = requests;
    const filterTop = (await filter('agents').boundingBox()).y;
    await filter('agents').click();
    check('类型筛选仅显示智能体且不重新请求', await page.locator('.command-option').count() === 2 && requests === beforeFilter);
    check('切换类型时筛选控件不跳动', Math.abs((await filter('agents').boundingBox()).y - filterTop) < 1);
    check('筛选保留键盘焦点与按下状态', await filter('agents').evaluate(el => el === document.activeElement && el.getAttribute('aria-pressed') === 'true'));
    check('资源标题按纯文本展示', await page.locator('#command-results img').count() === 0 && (await page.locator('#command-results').innerText()).includes('<img'));
    await page.locator('#command-input').focus();
    await page.keyboard.press('ArrowDown');
    const remembered = await selected();
    await page.keyboard.press('Escape');
    await open();
    await page.waitForFunction(() => state.commandSession && Object.values(state.commandSession.sources).every(source => !source.pending));
    check('重开恢复关键词、类型和选中结果', await page.locator('#command-input').inputValue() === '验收' && await filter('agents').getAttribute('aria-pressed') === 'true' && await selected() === remembered);
    await filter('tasks').click();
    await page.locator('#command-next').click();
    check('类型内分页不混入其他资源', await page.locator('.command-option').count() === 4 && (await page.locator('#command-page').innerText()).includes('13–16 / 16'));
    await filter('workflows').click();
    check('切换类型重置页码，合并流程定义与运行', await page.locator('.command-option').count() === 3 && !await page.locator('#command-pagination').isVisible());
    await search('没有这个资源');
    check('零结果说明当前筛选范围', await page.locator('#command-empty-title').innerText() === '没有匹配的工作流' && await page.locator('#command-reset-kind').isVisible());
    await page.locator('#command-reset-kind').click();
    check('无结果可恢复全部类型并继续输入', await filter('all').getAttribute('aria-pressed') === 'true' && await page.locator('#command-input').evaluate(el => el === document.activeElement));
    await page.locator('#command-empty-clear').click();
    check('清空恢复快捷命令与输入焦点', await page.locator('#command-input').inputValue() === '' && !await page.locator('#command-filters').isVisible() && await page.locator('#command-input').evaluate(el => el === document.activeElement));
    await search('验收');
    await page.locator('#command-clear').click();
    check('输入框旁的清空入口同样可用', await page.locator('#command-input').inputValue() === '' && !await page.locator('#command-clear').isVisible());

    await search('验收');
    await page.keyboard.press('Escape');
    failSkills = true;
    await open();
    await page.waitForSelector('#command-retry-skills');
    await filter('skills').click();
    check('读取失败不被误报为无匹配', await page.locator('#command-empty-title').innerText() === '搜索尚未完成');
    failSkills = false;
    await page.locator('#command-retry-skills').click();
    await page.waitForSelector('.command-option');
    check('原位重试保留类型并恢复结果', await filter('skills').getAttribute('aria-pressed') === 'true' && (await page.locator('#command-results').innerText()).includes('验收技能'));

    holdLibrary = true;
    await page.locator('#command-input').fill('验收资料');
    for (let i = 0; !releaseLibrary && i < 100; i++) await delay(20);
    assert.ok(releaseLibrary, 'Delayed read started');
    await filter('library').click();
    check('慢响应期间显示查找中', await page.locator('#command-empty-title').innerText() === '正在查找匹配结果');
    await search('没有这个资源');
    releaseLibrary();
    await page.waitForTimeout(200);
    check('旧查询的迟到结果不会进入新查询', await page.locator('.command-option').count() === 0 && await page.locator('#command-input').inputValue() === '没有这个资源');

    await search('验收');
    await filter('agents').click();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const width of [1024, 1280, 1440, 1920]) {
        await page.setViewportSize({width, height: 768});
        check(theme + ' / ' + width + '：无横向溢出且操作可见', await page.evaluate(() => {
          const dialog = document.getElementById('command-dialog'), foot = dialog.querySelector('.command-foot').getBoundingClientRect();
          return dialog.scrollWidth <= dialog.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth && foot.bottom <= innerHeight && foot.top >= 0;
        }));
      }
      await page.setViewportSize({width: 1024, height: 768});
      await page.screenshot({path: path.join(output, 'search-' + theme + '.png')});
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await filter('skills').focus();
    check('200% 文字放大的筛选焦点不被遮挡', await filter('skills').evaluate(el => {
      const rect = el.getBoundingClientRect(), context = el.closest('.command-context').getBoundingClientRect();
      return parseFloat(getComputedStyle(el).fontSize) >= 26 && rect.top >= context.top - 1 && rect.bottom <= context.bottom + 1 && rect.left >= 0 && rect.right <= innerWidth;
    }));
    check('200% 文字放大保留搜索和关闭入口', await page.evaluate(() => {
      const dialog = document.getElementById('command-dialog'), input = document.getElementById('command-input').getBoundingClientRect(), close = dialog.querySelector('[data-close]').getBoundingClientRect(), foot = dialog.querySelector('.command-foot').getBoundingClientRect();
      return dialog.scrollWidth <= dialog.clientWidth + 1 && input.top >= 0 && close.right <= innerWidth && foot.bottom <= innerHeight;
    }));
    await page.screenshot({path: path.join(output, 'search-zoom.png')});
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await filter('commands').click();
    await search('运行记录');
    await page.locator('#command-input').press('Enter');
    await page.waitForURL(location => location.hash === '#/runs');
    check('筛选后的命令可用 Enter 打开', !await page.locator('#command-dialog').isVisible());
    await page.waitForFunction(() => !state.busy);
    await page.evaluate(() => { state.commandHistory.scope.workspace = 'another-workspace'; });
    await open();
    check('其他工作空间的关键词和类型不会带入', await page.locator('#command-input').inputValue() === '' && !await page.locator('#command-filters').isVisible());
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const label = document.createElement('label'); label.textContent = '选择测试项';
      label.style.cssText = 'position:fixed;bottom:32px;left:25%;width:280px;z-index:10';
      const select = document.createElement('select'); select.id = 'search-test-select';
      for (let i = 0; i < 30; i++) {
        const option = new Option('选项 ' + i, String(i));
        option.dataset.description = i === 1 ? '[A+B] <部门>' : '区域 ' + i;
        option.disabled = i % 3 === 2;
        select.add(option);
      }
      // A normal page refresh replaces #content while the picker is in use.
      // Mount this test-only control alongside the page, like the topbar picker.
      label.append(select); document.getElementById('content').after(label); refreshFormControls();
    });
    await page.locator('#search-test-select-picker').click();
    const pickerSearch = page.locator('.select-popover:visible input');
    await pickerSearch.fill('选项');
    await pickerSearch.evaluate(el => { el.setSelectionRange(1, 1); window.pickerKeys = []; el.addEventListener('keydown', event => queueMicrotask(() => window.pickerKeys.push({key: event.key, prevented: event.defaultPrevented}))); });
    await pickerSearch.press('Home');
    await pickerSearch.press('End');
    await pickerSearch.press('Shift+ArrowUp');
    check('搜索输入保留 Home、End 和带修饰键的编辑行为', await page.evaluate(() => pickerKeys.every(key => !key.prevented)));
    const source = page.locator('#search-test-select'), popup = page.locator('.select-popover:visible');
    const visibleChoice = () => pickerSearch.evaluate(input => {
      const row = document.getElementById(input.getAttribute('aria-activedescendant'));
      const choice = row.getBoundingClientRect(), list = row.closest('[role=listbox]').getBoundingClientRect();
      return row.getAttribute('aria-disabled') === 'false' && getComputedStyle(row).outlineWidth === '2px' &&
        choice.top >= list.top - 1 && choice.bottom <= list.bottom + 1 && list.top >= 0 && list.bottom <= innerHeight;
    });
    await pickerSearch.press('PageDown');
    check('向下翻页跨过多行，焦点可见且没有提前提交', await visibleChoice() && await source.inputValue() === '0' &&
      await popup.locator('.is-active').evaluate(row => Number(row.dataset.pickerIndex) > 1));
    await pickerSearch.press('PageUp');
    check('向上翻页能返回首项', (await pickerSearch.getAttribute('aria-activedescendant')).endsWith('-0'));
    for (let i = 0; i < 4; i++) await pickerSearch.press('PageDown');
    const pending = await pickerSearch.getAttribute('aria-activedescendant');
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await page.setViewportSize({width: 1024, height: 480});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check('窗口变矮并放大文字后仍看得见原待选项', await visibleChoice() && await pickerSearch.getAttribute('aria-activedescendant') === pending);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await page.setViewportSize({width: 1024, height: 768});
    await pickerSearch.fill('[A+B] <部门>');
    check('描述里的特殊字符按原文标记，向上展开的列表缩短后仍贴近控件', await popup.locator('mark').textContent() === '[A+B] <部门>' &&
      await popup.evaluate(el => Math.abs(el.previousElementSibling.getBoundingClientRect().top - el.getBoundingClientRect().bottom - 4) <= 1));
    await source.evaluate(select => { while (select.options.length > 5) select.remove(5); });
    check('异步缩短列表后搜索仍可编辑', await pickerSearch.evaluate(el => el === document.activeElement && el.value === '[A+B] <部门>'));
    await pickerSearch.press('Tab');
    check('有匹配时可用键盘聚焦搜索栏的清除按钮', await popup.getByRole('button', {name:'清除搜索'}).evaluate(el => el === document.activeElement));
    await source.evaluate(select => { select.options[1].dataset.description = '更新的部门'; });
    check('目录更新使结果消失时焦点保留在搜索框，只有一个可用的清除按钮',
      await popup.locator('.select-empty').isVisible() && await popup.getByRole('button', {name:'清除搜索'}).count() === 1 &&
      await pickerSearch.evaluate(el => el === document.activeElement));
    await popup.getByRole('button', {name:'清除搜索'}).click();
    check('清除后恢复新目录，焦点返回输入框', await popup.locator('[role=option]').count() === 5 && await pickerSearch.evaluate(el => el === document.activeElement));
    await pickerSearch.fill('更新');
    await pickerSearch.press('Tab');
    await page.keyboard.press('Enter');
    check('清除匹配关键词不提交选项', await pickerSearch.inputValue() === '' && await source.inputValue() === '0');
    await pickerSearch.press('ArrowDown');
    await pickerSearch.press('Enter');
    check('搜索下拉框仍支持方向键选择与确认', await page.locator('#search-test-select').inputValue() === '1' && await page.locator('#search-test-select-picker').evaluate(el => el === document.activeElement));
    await source.evaluate(select => select.replaceChildren());
    await page.locator('#search-test-select-picker').click();
    check('空目录与无匹配分开提示，空目录不提供无效清除动作',
      await popup.locator('.select-empty').innerText().then(t => t.includes('暂时没有可选项')) &&
      await popup.getByRole('button', {name:'清除搜索'}).count() === 0 && !await pickerSearch.isVisible());
    await page.keyboard.press('Escape');
    await page.locator('#appearance-select-picker').click();
    const list = page.locator('.select-popover:visible [role="listbox"]');
    await list.press('End');
    check('非搜索下拉框保留首尾选项快捷键', (await list.getAttribute('aria-activedescendant')).endsWith('-2'));
    await list.press('Home');
    check('非搜索下拉框 Home 返回首项', (await list.getAttribute('aria-activedescendant')).endsWith('-0'));
    await list.press('Escape');
    check('浏览器没有未捕获异常', errors.length === 0);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({passed: checks.length, checks, errors}, null, 2));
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
