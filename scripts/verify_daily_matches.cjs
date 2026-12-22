/* Read-only navigation across matches in an isolated, real daily plan. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function createPlan(page) {
  await page.evaluate(async () => {
    const {definition} = await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const sections = Array.from({length: 32}, (_, i) =>
      '第 ' + (i + 1) + ' 项，请核对各部门的材料、责任人和具体交付日期，记录仍待处理的问题。');
    const goal = ['📦 交接单 <b data-daily-injection>按原文保留</b> & 下一步',
      ...sections.slice(0, 16), '中段复核交接单。', ...sections.slice(16), '最后签收交接单。'].join('\n');
    const tasks = [];
    for (const [name, target] of [['材料整理员', goal], ['交接单核验员', '汇总华东地区的差异。'], ['签收员', '确认交接单签收情况。']]) {
      const agent = await api('/api/agents', {name, description:'核对材料', runtime:'mock', model:'', options:{},
        prompt:'核对来源与结论。', skills:[], mcp_servers:[], revision:0, definition});
      tasks.push({agent_id:agent.id, agent_revision:agent.revision, goal:target, change_id:'daily-match-' + tasks.length,
        grant:false, consent:true, mcp_consent:true, execution_mode:'conversation'});
    }
    await api('/api/workspace-schedule', {revision:0, enabled:false, timezone:'Asia/Shanghai', daily_time:'09:00', auto_start:false, tasks});
    await api('/api/agents/' + tasks[2].agent_id + '/archive', {revision:tasks[2].agent_revision, archived:true});
    navigate('daily');
  });
  await page.waitForFunction(() => state.view === 'daily' && !state.busy);
  await page.locator('#daily-generate').click();
  await page.waitForFunction(() => state.dailyActionFeedback?.phase === 'confirmed' &&
    !state.dailyActionFeedback.reading && state.dailyOperations?.plans?.length);
  return page.evaluate(() => state.dailyOperations.plans[0]);
}

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'daily-matches-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'),
    ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-daily-matches',
      'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'],
    {cwd:root, stdio:['ignore', 'pipe', 'pipe']});
  let browser, page, launchError, serverLog = '';
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [], errors = [], writes = [];
  const check = (name, condition) => {
    assert.ok(condition, name);
    checks.push(name);
    console.log('PASS ' + name);
  };
  try {
    const url = 'http://127.0.0.1:' + port;
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw new Error('Test service failed: ' + serverLog);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless:true, channel:process.env.AGENT_TEST_BROWSER || 'chrome'});
    page = await browser.newPage({viewport:{width:1440, height:900}, reducedMotion:'reduce'});
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => state.connected && !state.busy);
    const plan = await createPlan(page);
    const [first, second, third] = plan.items;
    const term = '交接单', goal = first.task.goal;
    const offsets = [...goal.matchAll(/交接单/g)].map(match => match.index);
    page.on('request', request => {
      const target = new URL(request.url());
      if (target.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method())) writes.push(target.pathname);
    });
    const at = selector => page.locator(selector);
    const search = at('[data-daily-search]'), locate = at('[data-daily-locate]'), rows = at('[data-daily-item]');
    const dialog = at('#daily-match-dialog'), text = at('#daily-match-text');
    const focused = locator => locator.evaluate(node => node === document.activeElement);
    const settled = async () => {
      await page.waitForFunction(() => !controlsQueued);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const display = async (width, height, theme, scale) => {
      await page.setViewportSize({width, height});
      await at('#appearance-select').selectOption(theme, {force:true});
      await page.evaluate(scale => document.documentElement.style.fontSize = scale, scale);
      await settled();
    };
    const capture = async name => {
      const info = await dialog.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const visible = [...node.querySelectorAll('button')].every(button => {
          const r = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
        });
        const body = node.querySelector('#daily-match-text');
        return {width:innerWidth, height:innerHeight, font:getComputedStyle(document.documentElement).fontSize,
          visible, inside:rect.left >= -1 && rect.top >= -1 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
          overflow:Math.max(node.scrollWidth - node.clientWidth, body.scrollWidth - body.clientWidth), readingHeight:body.clientHeight};
      });
      geometry.push({name, ...info});
      await page.screenshot({path:path.join(output, name + '.png')});
      check(name + ' 正文与全部操作按钮在视口内，无横向溢出', info.inside && info.visible && info.overflow <= 1 && info.readingHeight >= 32);
    };
    const hit = async (position, total, number, label, original, value, offset = original.indexOf(value)) => {
      await dialog.waitFor();
      await settled();
      return text.evaluate((body, expected) => {
        const hit = body.querySelector('mark');
        if (body.querySelectorAll('mark').length !== 1 || hit.textContent !== expected.value) return false;
        const prefix = document.createRange();
        prefix.selectNodeContents(body);
        prefix.setEndBefore(hit);
        const mark = hit.getBoundingClientRect(), box = body.getBoundingClientRect();
        const context = document.querySelector('#daily-match-context').textContent;
        const position = document.querySelector('#daily-match-position').textContent.replace(/\s/g, '');
        return position === expected.position && context.includes(expected.day) &&
          context.includes('任务 ' + expected.number) && context.includes(expected.label) &&
          body.textContent === expected.original && prefix.toString().length === expected.offset &&
          mark.top >= box.top - 1 && mark.bottom <= box.bottom + 1;
      }, {position:position + '/' + total + '处', day:plan.day, number, label, original, value, offset});
    };
    const goalHit = n => hit(n, 4, 1, '任务目标', goal, term, offsets[n - 1]);
    const agentHit = () => hit(4, 4, 2, '智能体名称', second.agent_name, term);
    // Resolve the current element and inspect its selection in one browser
    // task. A background render can replace a previously resolved handle.
    const selected = (kind, item, value, offset) => page.evaluate(expected => {
      const node = document.getElementById(expected.id);
      const selection = document.getSelection();
      if (!node || document.activeElement !== node || selection.toString() !== expected.value ||
          selection.anchorNode !== node.firstChild || selection.anchorOffset !== expected.offset) return false;
      const range = selection.getRangeAt(0).getBoundingClientRect(), box = node.getBoundingClientRect();
      return range.top >= Math.max(0, box.top) - 1 && range.bottom <= Math.min(innerHeight, box.bottom) + 1;
    }, {id:'daily-' + kind + '-' + plan.id + '-' + item.id, value, offset});
    const closed = async () => { await dialog.waitFor({state:'hidden'}); await settled(); };
    await display(1440, 900, 'light', '100%');
    check('临时计划含两个可派发任务和一个受阻任务，空查询不显示定位',
      plan.items.length === 3 && first.status === 'READY' && second.status === 'READY' && third.status === 'BLOCKED' &&
      offsets.length === 3 && await rows.count() === 3 && !await locate.isVisible());
    await search.fill(term);
    await at('[data-daily-filter="READY"]').click();
    check('状态筛选排除同样命中关键词的受阻任务', await rows.count() === 2 && await locate.isVisible());
    await locate.click();
    check('定位首处并聚焦正文，保留换行、表情和 HTML 原文', await goalHit(1) && await focused(text) &&
      !await at('[data-daily-injection]').count());
    await page.keyboard.press('Enter');
    check('正文回车定位同一长目标中段并自动滚动', await goalHit(2) && await text.evaluate(node => node.scrollTop > 0));
    await capture('1440x900-light-100');
    await page.evaluate(() => render());
    check('计划重绘保留当前命中、阅读位置和焦点', await goalHit(2) && await focused(text));
    await page.keyboard.press('Shift+Enter');
    check('正文反向切换返回第一处', await goalHit(1));
    await at('#daily-match-previous').click();
    check('从首处反向循环到另一任务的智能体名称', await agentHit());
    await at('#daily-match-next').click();
    check('末处正向循环回到第一处', await goalHit(1));
    await page.keyboard.press('Escape');
    await closed();
    check('Esc 保留筛选并聚焦重绘后的定位入口', await focused(locate) && await search.inputValue() === term && await rows.count() === 2);
    await search.press('Shift+Enter');
    check('搜索框反向打开末处并聚焦原文', await agentHit() && await focused(text));
    await at('#daily-match-close').click();
    await closed();
    check('按钮关闭后焦点回到搜索框', await focused(search) && await search.inputValue() === term);
    await display(1024, 600, 'dark', '200%');
    await search.press('Enter');
    check('搜索框回车从首处开始', await goalHit(1));
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    check('大字模式可定位到最后一段的准确偏移', await goalHit(3));
    await capture('1024x600-dark-200');
    await at('#daily-match-show').click();
    await closed();
    check('回到原计划展开目标并选中末段的关键词，保留查询', await selected('reading', first, term, offsets[2]) &&
      await search.inputValue() === term && await at('#daily-reading-' + plan.id + '-' + first.id).evaluate(node => node.closest('details').open && node.scrollTop > 0));
    await search.fill('华东 交接单');
    await search.press('Shift+Enter');
    check('多词可分布于同一任务的目标和名称，排除仅命中一词的任务',
      await rows.count() === 1 && await hit(2, 2, 2, '智能体名称', second.agent_name, term));
    await at('#daily-match-show').click();
    await closed();
    check('名称命中返回到正确任务的完整智能体字段并选中关键词', await selected('agent-reading', second, term, second.agent_name.indexOf(term)));
    await at('[data-daily-filter="BLOCKED"]').click();
    await search.press('Enter');
    await settled();
    check('当前状态无匹配时没有定位入口，回车不会复用旧结果', !await rows.count() && !await locate.isVisible() && !await dialog.isVisible());
    await search.fill('交接单 归档');
    await search.press('Shift+Enter');
    check('只定位受阻任务，保留原编号和受阻原因', await hit(2, 2, 3, '受阻原因', third.reason, '归档'));
    await at('#daily-match-show').click();
    await closed();
    check('受阻原因回到原字段并选中关键词', await selected('reason', third, '归档', third.reason.indexOf('归档')));
    await page.evaluate(()=>render());
    check('重绘后受阻原因的选区和焦点仍在原任务',await selected('reason',third,'归档',third.reason.indexOf('归档')));
    await at('#daily-clear-' + plan.id).click();
    await settled();
    check('清除条件恢复全部任务并隐藏定位', await rows.count() === 3 && !await locate.isVisible() && await search.inputValue() === '');
    await search.fill(term);
    await search.press('Enter');
    await dialog.waitFor();
    // Model a concurrent update to the local plan snapshot without dispatching
    // or modifying the actual schedule. Resolve each live node after render.
    const steps=await page.evaluate(()=>{
      const source=state.dailyOperations,updated=structuredClone(source);
      const body=$('#daily-match-text'),mark=body.querySelector('mark');
      body.scrollTop=213;
      const pos=body.scrollTop;
      const selection=getSelection();
      selection.setBaseAndExtent(mark.firstChild,3,mark.firstChild,0);
      state.dailyOperations=updated;
      const items=updated.plans[0].items;
      items[1].agent_name='华东核验员';
      render();
      const kept=pos>0&&body.scrollTop===pos&&body.querySelector('mark')===mark&&
        selection.anchorNode===mark.firstChild&&selection.anchorOffset===3&&selection.focusOffset===0&&
        $('#daily-match-position').textContent==='1 / 4 处';
      items[0].task.goal='改用新的材料清单。';
      render();
      const moved=!$('#daily-match-change').hidden&&$('#daily-match-position').textContent==='1 / 1 处'&&
        $('#daily-match-context').textContent.includes('任务 3')&&body.textContent===items[2].task.goal;
      items[2].task.goal='核对清单。';
      render();
      const empty=!$('#daily-match-dialog').open&&!body.textContent&&document.activeElement.matches('[data-daily-search]');
      state.dailyOperations=source;render();
      return {kept,moved,empty};
    });
    check('其他任务更新匹配数时保留原文节点、反向选区和阅读位置',steps.kept);
    check('原匹配消失后提示已更新，单一匹配仍指向正确任务',steps.moved);
    check('所有匹配消失后清空原文并返回计划搜索',steps.empty);
    await search.press('Enter');
    await dialog.waitFor();
    await page.evaluate(()=>navigate('workbench'));
    await closed();
    check('离开计划后清空阅读窗口，不在路径中携带检索词',!await text.textContent()&&
      !await page.evaluate(term=>decodeURIComponent(location.href).includes(term),term));
    check('检索和跳转期间无写请求或派发', !writes.length && await page.evaluate(async id => (await api('/api/daily-plans/'+id)).items.every(i => !i.run_id),plan.id));
    check('浏览器无未捕获异常', !errors.length);
    console.log(JSON.stringify({output, checks:checks.length, errors}));
  } catch (error) {
    console.error('Evidence: ' + output, {geometry, writes, errors});
    if (page) await page.screenshot({path:path.join(output, 'failure.png')}).catch(() => {});
    throw error;
  } finally {
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({checks, geometry, errors, writes}, null, 2));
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
