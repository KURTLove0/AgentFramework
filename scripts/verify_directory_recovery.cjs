/* Lost saves in the two directory editors. Each run owns a loopback server and database. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn} = require('node:child_process');
const {isDeepStrictEqual} = require('node:util');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const requestId = /^save-[0-9a-f]{32}$/;

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'directory-recovery-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), [
    '-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-directory-recovery',
    'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'
  ], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let browser, page, launchError, serverLog = '';
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [], errors = [], writes = [], lookups = [];
  const check = (name, condition) => {
    assert.ok(condition, name);
    checks.push(name);
    console.log('PASS ' + name);
  };
  try {
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (attempt >= 100 || server.exitCode !== null) throw Error('Service failed: ' + serverLog);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const open = async () => {
      const tab = await browser.newPage({viewport: {width: 1440, height: 900}, reducedMotion: 'reduce'});
      tab.setDefaultTimeout(8000);
      tab.on('pageerror', error => errors.push(error.message));
      await tab.goto(url);
      await tab.waitForFunction(() => state.connected && !state.busy);
      return tab;
    };
    const peer = await open();
    page = await open();
    page.on('request', request => {
      const endpoint = new URL(request.url()).pathname;
      if (request.method() === 'POST') writes.push({endpoint, body: request.postDataJSON()});
      if (endpoint.includes('/save-requests/')) lookups.push({endpoint, method: request.method()});
    });
    const settled = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const interceptSave = async (endpoint, failure, press) => {
      let status;
      const intercept = async route => {
        if (route.request().method() !== 'POST') return route.continue();
        if (failure === 'unsent') return route.abort('failed');
        const response = await route.fetch();
        status = response.status();
        if (failure === 'malformed') return route.fulfill({response, contentType: 'application/json', body: '{"id":'});
        return route.abort('failed');
      };
      await page.route(url + endpoint, intercept);
      try { await press(); } finally { await page.unroute(url + endpoint, intercept); }
      return status;
    };
    const size = async (width, height, theme, scale) => {
      await page.setViewportSize({width, height});
      await page.evaluate(([theme, scale]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.style.fontSize = scale + '%';
      }, [theme, scale]);
      await settled();
    };
    for (const [kind, label, view, base, collection] of [
      ['workspace', '工作空间', 'workspaces', '/api/workspaces', 'workspaces'],
      ['domain', '处理领域', 'domains', '/api/agent-domains', 'domains']
    ]) {
      const test = (title, ok) => check(label + title, ok);
      const at = part => page.locator('#' + kind + '-' + part);
      const dialog = at('dialog'), save = at('save'), recovery = at('recovery'), description = at('description');
      const list = () => peer.evaluate(async ([endpoint, key]) => (await api(endpoint))[key],
        [base + (kind === 'domain' ? '?include_archived=1' : ''), collection]);
      const name = label + '断线演练';
      const original = '第一版说明，标记 <draft> 与 & 字符。';
      const idle = async () => {
        await page.waitForFunction(id => document.getElementById(id + '-form').getAttribute('aria-busy') !== 'true', kind);
        await settled();
      };
      const press = async () => { await save.press('Enter'); await idle(); };
      const attempt = async (title, endpoint, failure) => {
        const before = writes.length, reads = lookups.length;
        const accepted = await interceptSave(endpoint, failure, press);
        const entry = writes[before];
        test(title + '，只提交一次且不自动核对', writes.length === before + 1 &&
          entry.endpoint === endpoint && lookups.length === reads && (failure === 'unsent' || accepted >= 200 && accepted < 300));
        test(title + '，保留可编辑表单和手动核对入口', requestId.test(entry.body.request_id) &&
          !writes.slice(0, before).some(row => row.body.request_id === entry.body.request_id) &&
          await dialog.isVisible() && await recovery.isVisible() && await description.isEditable() &&
          await save.isEnabled() && await save.innerText() === '核对保存结果' &&
          !/Failed to fetch|SyntaxError|JSON\.parse/.test(await dialog.innerText()));
        return entry;
      };
      const lookup = async (title, entry, fault) => {
        const endpoint = base + '/save-requests/' + entry.body.request_id;
        const before = lookups.length, written = writes.length;
        if (fault) await page.route(url + endpoint, fault, {times: 1});
        await press();
        test(title + '，只按原编号读取一次回执', writes.length === written && lookups.length === before + 1 &&
          isDeepStrictEqual(lookups[before], {method: 'GET', endpoint}));
      };
      const layout = async stage => {
        const {width, height} = page.viewportSize();
        const [theme, scale] = await page.evaluate(() => [document.documentElement.dataset.theme,
          parseFloat(document.documentElement.style.fontSize)]);
        const row = await dialog.evaluate((el, kind) => {
          const status = document.getElementById(kind + '-recovery'), button = document.getElementById(kind + '-save');
          const rect = button.getBoundingClientRect(), modal = el.getBoundingClientRect(), heading = status.querySelector('strong');
          const title = heading.getBoundingClientRect();
          return {
            active: document.activeElement.id, top: modal.top, bottom: modal.bottom,
            heading: heading.contains(document.elementFromPoint(title.left + title.width / 2, title.top + title.height / 2)),
            summarySize: parseFloat(getComputedStyle(status.querySelector('summary')).fontSize),
            overflow: Math.max(...[el, status, button, el.querySelector('.dialog-foot')].map(node => node.scrollWidth - node.clientWidth)),
            visible: rect.top >= 0 && rect.bottom <= innerHeight && rect.height >= 44 &&
              button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
            message: status.innerText.trim()
          };
        }, kind);
        geometry.push({kind, stage, width, height, theme, scale, ...row});
        await page.screenshot({path: path.join(output, kind + '-' + theme + '-' + scale + '.png')});
        test(stage + '在 ' + width + '×' + height + ' ' + scale + '% 下无横向溢出，提示和操作均可见',
          row.top >= 0 && row.bottom <= height + 1 && row.overflow <= 2 && row.visible && row.message &&
          row.heading && row.active === kind + '-recovery' && row.summarySize >= 14 * scale / 100);
      };
      await size(1440, 900, 'light', 100);
      await page.evaluate(view => navigate(view), view);
      await at('create').press('Enter');
      test('键盘新建后焦点进入名称', await at('name').evaluate(el => document.activeElement === el));
      await at('name').fill(name);
      await description.fill(original);
      if (kind === 'workspace') {
        await at('business').fill('交付审核');
        await at('scenario').fill('按阶段核对资料');
      } else {
        await at('method').fill('先核实出处。\n随后给出结论。');
      }
      const created = await attempt('创建成功后响应中断', base, 'lost');
      const found = (await list()).filter(row => row.name === name);
      test('原始创建已受理且仅产生一条记录', found.length === 1 && found[0].revision === 1 && found[0].description === original);
      const {id} = found[0], endpoint = base + '/' + id;
      const current = async () => (await list()).find(row => row.id === id);
      const edit = page.locator(kind === 'workspace' ? '#workspace-edit-' + id : '#domain-control-' + id + '-edit');
      const openEdit = async () => {
        await edit.press('Enter');
        await dialog.waitFor();
        await settled();
      };
      const closed = async () => {
        await dialog.waitFor({state: 'hidden'});
        await edit.waitFor();
        await settled();
      };
      await layout('创建核对');
      let waiting;
      await lookup('核对途中断网', created, async route => {
        await page.keyboard.press('Escape');
        waiting = await dialog.evaluate(el => el.open && !document.getElementById('confirm-dialog').open &&
          el.querySelector('form').getAttribute('aria-busy') === 'true' && el.querySelector('button[type=submit]').disabled);
        await at('form').evaluate(form => form.requestSubmit());
        return route.abort('failed');
      });
      test('核对中按退出键及重复提交不关闭弹窗或重复发送', waiting);
      test('核对断线后仍可核对且不允许重发', await recovery.isVisible() && await save.innerText() === '核对保存结果' &&
        await description.inputValue() === original && await description.isEditable());
      await lookup('普通 404', created, route => route.fulfill({status: 404, json: {error: '目录暂时不可用'}}));
      test('普通 404 无法证明没有提交', await recovery.isVisible() && await save.innerText() === '核对保存结果');
      await lookup('收到其他请求的回执时', created, async route => {
        const response = await route.fetch();
        const packet = await response.json();
        packet.request_id = 'save-' + '0'.repeat(32);
        return route.fulfill({response, json: packet});
      });
      test('错号回执不确认成功，不允许重试写入', await dialog.isVisible() && await recovery.isVisible() &&
        await description.inputValue() === original && await save.innerText() === '核对保存结果');
      const revised = '原提交之后继续输入的说明，不能被回执覆盖。';
      await description.fill(revised);
      const summary = recovery.locator('summary');
      await summary.press('Enter');
      test('键盘展开查看原提交，后续输入和原文可分别核对', await recovery.locator('details').evaluate((el, original) =>
        el.open && el.innerText.includes(original) && !el.querySelector('draft'), original) && await description.inputValue() === revised);
      await summary.press('Enter');
      await lookup('找回创建结果', created);
      test('继续输入后确认原创建并转为编辑同一版本', await dialog.isVisible() && await description.inputValue() === revised &&
        await at('form').evaluate((form, id) => form.dataset.id === id && Number(form.dataset.revision) === 1, id) &&
        await save.isEnabled() && !/核对保存结果|重试原保存/.test(await save.innerText()));
      const count = writes.length;
      await press();
      await closed();
      const update = writes[count], second = await current();
      test('后续保存以新编号更新原记录，不创建副本', writes.length === count + 1 && update.endpoint === endpoint &&
        requestId.test(update.body.request_id) && update.body.request_id !== created.body.request_id &&
        update.body.revision === 1 && second.revision === 2 && second.description === revised &&
        (await list()).filter(row => row.name === name).length === 1);

      await size(1024, 600, 'dark', 200);
      await openEdit();
      const signed = '第三版，收到损坏的响应后核对原保存。';
      await description.fill(signed);
      const broken = await attempt('更新成功后响应损坏', endpoint, 'malformed');
      await layout('编辑核对');
      await lookup('损坏响应后', broken);
      await closed();
      const third = await current();
      test('原响应损坏后核对成功自动关闭并更新目录', third.description === signed && third.revision === 3 &&
        await page.evaluate(([kind, id, text]) => (kind === 'workspace' ? state.workspaces : state.domainCatalog)
          .some(row => row.id === id && row.description === text && row.revision === 3), [kind, id, signed]));

      await openEdit();
      const unsent = '第四版，原请求未抵达服务。';
      await description.fill(unsent);
      const missing = await attempt('原请求未送达', endpoint, 'unsent');
      test('未受理的更新没有改变服务端版本', isDeepStrictEqual(await current(), third));
      await lookup('服务明确未受理时', missing);
      test('仅明确未受理后允许用户手动重试', await recovery.isVisible() && await save.innerText() === '重试原保存' &&
        await save.isEnabled() && await description.inputValue() === unsent && (await current()).revision === 3);
      const sent = writes.length;
      await press();
      await closed();
      const fourth = await current();
      test('主动重试复用原编号、原内容和版本，仅更新一次', writes.length === sent + 1 &&
        isDeepStrictEqual(writes[sent], missing) && fourth.description === unsent && fourth.revision === 4);

      // Deliver the original creation after the negative lookup but before the user's explicit retry.
      await at('create').press('Enter');
      const delayedName = label + '迟到创建';
      await at('name').fill(delayedName);
      await description.fill(original);
      if (kind === 'workspace') {
        await at('business').fill('协同业务');
        await at('scenario').fill('延迟保存');
      }
      const delayed = await attempt('创建请求在途中延误', base, 'unsent');
      await lookup('创建暂未到达时', delayed);
      test('创建未到达时等待用户决定是否重试', await save.innerText() === '重试原保存' &&
        !(await list()).some(row => row.name === delayedName));
      await description.fill(revised);
      await peer.evaluate(([endpoint, body]) => api(endpoint, body), [base, delayed.body]);
      const retries = writes.length, reviews = lookups.length;
      await press();
      const delayedRows = (await list()).filter(row => row.name === delayedName);
      test('原创建迟到后重试仍只提交原文并读取原回执', writes.length === retries + 1 &&
        isDeepStrictEqual(writes[retries], delayed) && lookups.length === reviews + 1 &&
        isDeepStrictEqual(lookups[reviews], {method: 'GET', endpoint: base + '/save-requests/' + delayed.body.request_id}));
      test('迟到创建仅一条，后续输入仍留在同一条目的编辑器', delayedRows.length === 1 &&
        delayedRows[0].revision === 1 && delayedRows[0].description === original && await dialog.isVisible() &&
        await at('form').getAttribute('data-id') === delayedRows[0].id && await description.inputValue() === revised);
      await page.keyboard.press('Escape');
      await page.locator('#confirm-submit').press('Enter');
      await closed();

      // A second browser context writes to the same disposable directory before reconciliation.
      for (const laterInput of [false, true]) {
        const title = laterInput ? '保有后续输入' : '未继续输入';
        await openEdit();
        const local = title + '，原保存已受理。';
        await description.fill(local);
        const pending = await attempt(title + '时原响应丢失', endpoint, 'lost');
        const prior = await current();
        assert.equal(prior.description, local);
        const foreign = title + '，另一页已改写。';
        const other = {...pending.body, revision: prior.revision, description: foreign};
        delete other.request_id;
        await peer.evaluate(([endpoint, body]) => api(endpoint, body), [endpoint, other]);
        const latest = await current();
        assert.equal(latest.revision, prior.revision + 1);
        const ongoing = '这是后续编辑，须先核对另一页修改。';
        if (laterInput) await description.fill(ongoing);
        await lookup(title + '且他页已更新时', pending);
        test(title + '核对后未覆盖他页最新版本', latest.description === foreign && isDeepStrictEqual(await current(), latest));
        if (!laterInput) {
          await closed();
          await openEdit();
          test('无后续编辑时关闭弹窗，重新打开显示最新版本', await description.inputValue() === foreign &&
            await at('form').getAttribute('data-revision') === String(latest.revision));
          await page.keyboard.press('Escape');
          await closed();
        } else {
          test('他页冲突保留本页文字并阻止直接覆盖', await dialog.isVisible() && await description.inputValue() === ongoing &&
            await recovery.isVisible() && await save.isDisabled());
          const before = writes.length;
          await at('form').evaluate(form => form.requestSubmit());
          await idle();
          test('键盘再次提交也不能绕过冲突保护', writes.length === before && await description.inputValue() === ongoing &&
            isDeepStrictEqual(await current(), latest));
          await page.screenshot({path: path.join(output, kind + '-conflict.png')});
          await page.keyboard.press('Escape');
          await page.locator('#confirm-submit').press('Enter');
          await closed();
        }
      }

      // A rejected update has no receipt. Read the existing item directly,
      // then merge into the open form without issuing a write on either step.
      await size(1280, 800, 'light', 100);
      await openEdit();
      const baseRow = await current();
      const extraKey = kind === 'workspace' ? 'business' : 'work_method';
      const extra = at(kind === 'workspace' ? 'business' : 'method');
      const remoteValue = kind === 'workspace' ? '另一页维护的业务范围' : '另一页维护的工作方式。\n逐项核对来源。';
      const localText = '本页修改的说明，核对后仍需保留。';
      const remoteText = '来自另一页的说明。';
      const patch = {revision: baseRow.revision, name: baseRow.name, description: remoteText, [extraKey]: remoteValue};
      if (kind === 'workspace') patch.scenario = baseRow.scenario;
      await peer.evaluate(([endpoint, body]) => api(endpoint, body), [endpoint, patch]);
      const remote = await current();
      assert.equal(remote.revision, baseRow.revision + 1);
      await description.fill(localText);
      const priorWrites = writes.length, priorLookups = lookups.length;
      const [conflict] = await Promise.all([
        page.waitForResponse(response => response.url() === url + endpoint && response.request().method() === 'POST'),
        press()
      ]);
      const compare = at('compare'), merge = recovery.locator('[data-directory-merge]');
      test('旧版本实际返回 409，保留冲突输入并提供核对入口', conflict.status() === 409 &&
        writes.length === priorWrites + 1 && writes[priorWrites].body.revision === baseRow.revision &&
        await at('error').isVisible() && await compare.isVisible() && await compare.innerText() === '核对当前版本' &&
        await description.inputValue() === localText && await extra.inputValue() === baseRow[extraKey]);
      // Domain comparisons use the catalog URL, which the background poll may also visit.
      const compareUrl = url + (kind === 'workspace' ? endpoint : base + '?include_archived=1');
      let compareReads = 0;
      const countReads = request => {
        if (request.url() === compareUrl && request.method() === 'GET') compareReads++;
      };
      page.on('request', countReads);
      await compare.press('Enter');
      await merge.waitFor();
      await settled();
      page.off('request', countReads);
      const preview = await recovery.locator('details').innerText();
      test('核对冲突只读当前版本，合并前保持本页原始表单', compareReads > 0 &&
        preview.includes(remoteText) && preview.includes(remoteValue) &&
        writes.length === priorWrites + 1 && lookups.length === priorLookups && await merge.innerText() === '合并到表单' &&
        await description.inputValue() === localText && await extra.inputValue() === baseRow[extraKey] &&
        isDeepStrictEqual(await current(), remote));
      await merge.scrollIntoViewIfNeeded();
      await page.screenshot({path: path.join(output, kind + '-compare.png')});
      await merge.press('Enter');
      await idle();
      test('合并只采纳他页单独修改的字段，共同修改的说明保留本页版本',
        await dialog.isVisible() && await description.inputValue() === localText && await extra.inputValue() === remoteValue &&
        await at('form').getAttribute('data-revision') === String(remote.revision) &&
        await save.isEnabled() && await save.innerText() === '保存更改');
      test('合并不自动写入服务端', writes.length === priorWrites + 1 && lookups.length === priorLookups &&
        isDeepStrictEqual(await current(), remote));
      await press();
      await closed();
      const merged = writes[priorWrites + 1], finalRow = await current();
      test('确认保存才按最新版本更新一次并保留双方修改', writes.length === priorWrites + 2 &&
        merged.endpoint === endpoint && merged.body.revision === remote.revision &&
        requestId.test(merged.body.request_id) && merged.body.request_id !== writes[priorWrites].body.request_id &&
        finalRow.revision === remote.revision + 1 && finalRow.name === baseRow.name &&
        finalRow.description === localText && finalRow[extraKey] === remoteValue);
    }
    // The inline editor belongs to a still-unsaved agent. Reuse that agent
    // across both cases to catch an inadvertent change to its chosen domain.
    await size(1280, 800, 'dark', 100);
    await page.evaluate(() => openAgent());
    const agentName = '跨项目核对助理';
    const agent = page.locator('#agent-dialog'), input = page.locator('#agent-name');
    const inline = part => page.locator('#agent-domain-' + part);
    const fields = inline('create-fields'), button = inline('create'), note = inline('recovery');
    const guidance = page.locator('#agent-next-guidance');
    const submit = async () => {
      await button.press('Enter');
      await page.waitForFunction(() => !state.agentDomainSaving);
      await settled();
    };
    await input.fill(agentName);
    for (const changed of [false, true]) {
      const scenario = changed ? '快捷创建后继续修改' : '快捷创建后直接核对';
      const name = scenario + '的领域';
      const text = '核对项目资料。', method = '列出依据。\n核实交付时间。';
      const base = '/api/agent-domains', before = writes.length, reads = lookups.length;
      const previous = await page.locator('#agent-domain').inputValue();
      const matches = () => peer.evaluate(async name => (await api('/api/agent-domains')).domains.filter(row => row.name === name), name);
      await inline('new').press('Enter');
      await inline('name').fill(name);
      await inline('description').fill(text);
      await inline('method').fill(method);
      const accepted = await interceptSave(base, 'lost', submit);
      const entry = writes[before], found = await matches();
      check(scenario + '，断线后仍在原表单且未重复创建', accepted === 201 && found.length === 1 &&
        found[0].revision === 1 && writes.length === before + 1 && entry.endpoint === base && requestId.test(entry.body.request_id) &&
        lookups.length === reads && await agent.isVisible() && await fields.isVisible() && await note.isVisible() &&
        await button.innerText() === '核对保存结果' && await input.inputValue() === agentName && await inline('method').inputValue() === method);
      const id = found[0].id, description = changed ? '按新顺序核对来源和负责人。' : text;
      if (changed) {
        await inline('description').fill(description);
        await page.locator('#agent-keep-draft').press('Enter');
        await page.waitForFunction(() => state.view === 'agents' && !state.busy && !document.getElementById('agent-dialog').open);
        await page.locator('#agent-draft-resume').waitFor();
        await page.reload();
        await page.waitForFunction(() => state.view === 'agents' && state.connected && !state.busy);
        await page.locator('#agent-draft-resume').press('Enter');
        await page.waitForFunction(() => document.getElementById('agent-dialog').open &&
          !state.agentOpening && !state.agentModelLoading && !state.agentDomainSaving);
        await settled();
        check('重开智能体草稿保留原领域请求、后续修改和智能体名，不自行核对或重发',
          await input.inputValue() === agentName && await fields.isVisible() && await note.isVisible() &&
          await button.innerText() === '核对保存结果' && await inline('description').inputValue() === description &&
          await inline('name').inputValue() === name && await inline('method').inputValue() === method &&
          writes.length === before + 1 && lookups.length === reads);
        check('重开草稿的底部提示引导核对已提交的领域', (await guidance.innerText()).includes('核对'));
      }
      await submit();
      check(scenario + '，只读原编号回执，不提交智能体', writes.length === before + 1 && lookups.length === reads + 1 &&
        isDeepStrictEqual(lookups[reads], {method: 'GET', endpoint: base + '/save-requests/' + entry.body.request_id}));
      if (changed) {
        check('快捷创建核对后继续保留本页修改和之前选中的领域', await fields.isVisible() &&
          await inline('description').inputValue() === description && await inline('method').inputValue() === method &&
          await button.innerText() === '保存更改并选用' && await page.locator('#agent-domain').inputValue() === previous &&
          await page.evaluate(id => state.agentProcessingDomain?.id === id, previous));
        const prompt = await guidance.innerText();
        check('已保存领域的底部提示与继续编辑操作一致', !prompt.includes('请先创建并选用新领域，或取消新建') &&
          /修改|更改|更新|编辑|收起/.test(prompt));
        await button.scrollIntoViewIfNeeded();
        await page.screenshot({path: path.join(output, 'agent-domain-update.png')});
        await submit();
        const update = writes[before + 1];
        check('快捷创建的修改按原版本另发一次更新', writes.length === before + 2 &&
          update.endpoint === base + '/' + id && update.body.revision === 1 && update.body.description === description &&
          requestId.test(update.body.request_id) && update.body.request_id !== entry.body.request_id);
      }
      const final = await matches(), revision = changed ? 2 : 1;
      check(scenario + '，选用已保存版本且智能体名称不变', await agent.isVisible() && await fields.isHidden() &&
        await input.inputValue() === agentName && await page.locator('#agent-domain').inputValue() === id &&
        final.length === 1 && final[0].revision === revision && final[0].description === description &&
        await page.evaluate(([id, version, text]) => state.agentProcessingDomain?.id === id &&
          state.agentProcessingDomain.revision === version && state.agentProcessingDomain.description === text,
        [id, revision, description]));
    }
    check('浏览器无未捕获异常', errors.length === 0);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({checks, geometry, errors, writes, lookups}, null, 2));
    console.log(JSON.stringify({output, checks: checks.length, errors}));
  } catch (error) {
    console.error('Evidence: ' + output);
    if (page) await page.screenshot({path: path.join(output, 'failure.png')});
    throw error;
  } finally {
    if (browser) await browser.close();
    if (server.pid && server.exitCode === null) {
      const stopped = new Promise(resolve => server.once('exit', resolve));
      server.kill('SIGINT');
      const timeout = setTimeout(() => server.kill('SIGKILL'), 3000);
      await stopped;
      clearTimeout(timeout);
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
