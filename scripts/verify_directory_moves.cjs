/* Move directory drafts between tabs via browser storage. Each run owns a loopback server and database. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'directory-moves-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), [
    '-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-directory-moves',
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
    const sessionPrefix = 'directory-draft:v1:', heldPrefix = 'directory-held:v1:';
    const settle = tab => tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const focused = el => el.evaluate(node => node === document.activeElement);
    const snapshot = tab => tab.evaluate(([sessionPrefix, heldPrefix]) => {
      const entries = (area, prefix) => Object.keys(area).filter(key => key.startsWith(prefix)).map(key => {
        const raw = area.getItem(key);
        if (raw.includes(state.meta.csrf_token)) throw Error('会话令牌出现在草稿中');
        return {suffix: key.slice(prefix.length), record: JSON.parse(raw).record};
      });
      return {session: entries(sessionStorage, sessionPrefix), held: entries(localStorage, heldPrefix)};
    }, [sessionPrefix, heldPrefix]);
    const empty = {session: [], held: []};
    const options = {viewport: {width: 1440, height: 900}, reducedMotion: 'reduce'};
    for (const [kind, label, view, base, collection] of [
      ['workspace', '工作空间', 'workspaces', '/api/workspaces', 'workspaces'],
      ['domain', '处理领域', 'domains', '/api/agent-domains', 'domains']
    ]) {
      const context = await browser.newContext(options);
      const isolated = await browser.newContext(options);
      const test = (title, ok) => check(label + title, ok);
      const held = '[data-directory-held="' + kind + '"]';
      const at = part => page.locator('#' + kind + '-' + part);
      const action = (name, tab = page) => tab.locator((['take', 'forget'].includes(name) ? held : '#' + kind + '-drafts') +
        ' [data-directory-' + name + ']');
      const open = async owner => {
        const tab = await owner.newPage();
        tab.setDefaultTimeout(8000);
        tab.on('pageerror', error => errors.push(error.message));
        tab.on('request', request => {
          const endpoint = new URL(request.url()).pathname;
          if (request.method() === 'POST') writes.push({endpoint, body: request.postDataJSON()});
          if (endpoint.includes('/save-requests/')) lookups.push({endpoint, method: request.method()});
        });
        await tab.goto(url + '/#/' + view);
        await tab.waitForFunction(view => state.view === view && state.connected && !state.busy, view);
        await tab.locator('#' + kind + '-create').waitFor();
        await settle(tab);
        return tab;
      };
      const start = writes.length, reads = lookups.length;
      const observer = await open(context);
      await observer.evaluate(prefix => {
        window.draftStorageEvents = [];
        addEventListener('storage', event => {
          if (event.storageArea === localStorage && event.key?.startsWith(prefix)) {
            window.draftStorageEvents.push({suffix: event.key.slice(prefix.length), exists: event.newValue != null});
          }
        });
      }, heldPrefix);
      const search = observer.locator(kind === 'workspace' ? '#workspace-directory-search' : '#domain-search');
      await search.fill('审阅');
      await search.evaluate(el => el.setSelectionRange(0, 1, 'backward'));
      const eventCount = () => observer.evaluate(() => window.draftStorageEvents.length);
      const synced = async (entry, exists, before, title) => {
        await observer.waitForFunction(([suffix, exists, before]) =>
          window.draftStorageEvents.slice(before).some(event => event.suffix === suffix && event.exists === exists),
        [entry.suffix, exists, before]);
        await action('take', observer).waitFor({state: exists ? 'visible' : 'detached'});
        test(title + '时另一标签页自动同步且不移入该页草稿', isDeepStrictEqual(await snapshot(observer),
          {session: [], held: exists ? [entry] : []}) && await action('resume', observer).count() === 0 &&
          (!exists || (await observer.locator(held).innerText()).includes(entry.record.values.name)));
      };
      const create = async (name, description) => {
        await at('create').press('Enter');
        await at('name').fill(name);
        if (kind === 'workspace') {
          await at('business').fill('项目协作');
          await at('scenario').fill('发布前收集依据');
        } else await at('method').fill('逐项核实。\n按原顺序列出来源。');
        await at('description').fill(description);
      };
      const keep = async title => {
        await at('keep-draft').press('Enter');
        await at('dialog').waitFor({state: 'hidden'});
        await action('hold').waitFor();
        await settle(page);
        const state = await snapshot(page);
        test(title + '最初仅属于当前标签页', state.session.length === 1 && state.held.length === 0 &&
          await focused(action('resume')) && isDeepStrictEqual(await snapshot(observer), empty));
        return state.session[0];
      };
      const confirm = async (name, cancel, title) => {
        const source = action(name), modal = page.locator('#confirm-dialog');
        const before = await snapshot(page);
        await source.press('Enter');
        await modal.waitFor();
        const submit = page.locator('#confirm-submit');
        const prompt = modal.locator('#confirm-body [data-directory-prompt="' + name + '"]');
        const {record} = (name === 'hold' ? before.session : before.held)[0];
        test(title + '须先确认，尚未移动或删除', await submit.isEnabled() &&
          await submit.innerText() === {hold: '移到此浏览器', take: '取回到本页', forget: '移除草稿'}[name] &&
          (name !== 'hold' || (await prompt.innerText()).includes('明文')) &&
          await modal.evaluate(el => el.contains(document.activeElement)) && isDeepStrictEqual(await snapshot(page), before));
        if (cancel || record.attempt) {
          if (name === 'hold' && cancel) await page.screenshot({path: path.join(output, kind + '-hold-prompt.png')});
          const expected = [record.values];
          if (record.attempt) expected.push(record.attempt.data);
          const details = prompt.locator('details');
          assert.equal(await details.count(), expected.length);
          const fields = kind === 'workspace' ? ['name', 'business', 'scenario', 'description'] : ['name', 'description', 'work_method'];
          for (const [index, values] of expected.entries()) {
            const block = details.nth(index);
            await block.locator('summary').press('Enter');
            await block.locator('dl').waitFor();
            const shown = await block.locator('dd').allTextContents();
            test(title + (index ? '可独立核对原提交' : '可展开逐字段核对草稿原文'),
              isDeepStrictEqual(shown, fields.map(key => values[key])) && await block.locator('draft').count() === 0);
          }
          await settle(page);
          const usable = await modal.evaluate(el => {
            const buttons = [...el.querySelectorAll('.dialog-foot button')];
            return [el, el.querySelector('#confirm-body')].every(node => node.scrollWidth <= node.clientWidth + 2) &&
              buttons.every(node => {
                const rect = node.getBoundingClientRect();
                return rect.bottom <= innerHeight && rect.height >= 44 &&
                  node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
              });
          });
          test(title + '展开全文后无横向溢出且操作按钮可见', usable);
        }
        if (cancel) await page.keyboard.press('Escape');
        else await submit.press('Enter');
        await modal.waitFor({state: 'hidden'});
        await settle(page);
        if (cancel) test(title + '后恢复焦点及原草稿', await focused(source) && isDeepStrictEqual(await snapshot(page), before));
      };
      const hold = async (entry, title) => {
        const before = await eventCount();
        await confirm('hold', false, title);
        await action('take').waitFor();
        test(title + '聚焦取回按钮，沿用原标识、内容与版本', await focused(action('take')) &&
          await action('resume').count() === 0 &&
          isDeepStrictEqual(await snapshot(page), {session: [], held: [entry]}));
        await synced(entry, true, before, title);
      };
      const reopen = async (entry, title) => {
        await page.close();
        page = await open(context);
        await action('take').waitFor();
        test(title + '关闭来源标签后仍可在新标签找到，未直接打开表单',
          await page.evaluate(() => !window.opener && !document.querySelector('dialog[open]')) &&
          await action('resume').count() === 0 && isDeepStrictEqual(await snapshot(page), {session: [], held: [entry]}));
      };
      const take = async (entry, title) => {
        const before = await eventCount();
        await confirm('take', false, title);
        await action('resume').waitFor();
        test(title + '后只保留标签页草稿，聚焦继续按钮且不自动打开编辑器',
          await focused(action('resume')) && await at('dialog').isHidden() && await action('take').count() === 0 &&
          isDeepStrictEqual(await snapshot(page), {session: [entry], held: []}));
        await synced(entry, false, before, title);
      };
      const layout = async (theme, name, title) => {
        await page.setViewportSize({width: 1024, height: 600});
        await page.evaluate(theme => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.style.fontSize = '200%';
        }, theme);
        const target = action(name);
        await target.focus();
        await target.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
        await settle(page);
        const row = await target.evaluate(el => {
          const section = el.closest('section'), rect = el.getBoundingClientRect();
          const buttons = [...section.querySelectorAll('button')].filter(node => node.checkVisibility());
          return {
            width: innerWidth, height: innerHeight, theme: document.documentElement.dataset.theme,
            root: parseFloat(getComputedStyle(document.documentElement).fontSize),
            visible: el === document.activeElement && rect.top >= document.querySelector('.topbar').getBoundingClientRect().bottom &&
              rect.bottom <= innerHeight && el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
            overflow: Math.max(...[document.documentElement, section, ...section.querySelectorAll('li'), ...buttons]
              .map(node => node.scrollWidth - node.clientWidth)),
            buttonHeight: Math.min(...buttons.map(node => node.getBoundingClientRect().height)),
            buttonFont: Math.min(...buttons.map(node => parseFloat(getComputedStyle(node).fontSize)))
          };
        });
        geometry.push({kind, name, ...row});
        await page.screenshot({path: path.join(output, kind + '-' + theme + '-' + name + '.png')});
        test(title + '在 1024×600 大字号下操作可见且无横向溢出', row.width === 1024 && row.height === 600 &&
          row.theme === theme && row.root === 32 && row.overflow <= 2 && row.visible && row.buttonHeight >= 44 && row.buttonFont >= 25);
      };

      page = await open(context);
      const ordinary = label + '审阅草稿 <草稿> & 📝 ' + '重要资料与处理要求'.repeat(4);
      const original = '  第一行 <draft> 和 & 符号。\n第二行  保留连续空格、末尾空格及换行。  \n';
      await create(ordinary, original);
      const entry = await keep('未提交输入');
      test('保留时原文尚未进入共享存储', entry.record.values.description === original &&
        await observer.locator(held).count() === 0);
      await layout('dark', 'hold', '标签页草稿');
      await confirm('hold', true, '取消转存');
      await hold(entry, '确认转存');
      test('草稿同步不打断另一标签的搜索和选区', await search.evaluate(el => el === document.activeElement &&
        el.value === '审阅' && el.selectionStart === 0 && el.selectionEnd === 1 && el.selectionDirection === 'backward'));
      const foreign = await open(isolated);
      test('同一账号的独立浏览器上下文看不到本机草稿', await action('take', foreign).count() === 0 &&
        !(await foreign.locator('main').innerText()).includes(ordinary) && isDeepStrictEqual(await snapshot(foreign), empty));
      await reopen(entry, '转存后');
      await layout('light', 'take', '本机草稿');
      await confirm('take', true, '取消取回');
      await take(entry, '确认取回');
      await action('resume').press('Enter');
      await at('dialog').waitFor();
      test('继续编辑逐字段恢复原文，保留换行、空格及特殊字符',
        await at('name').inputValue() === ordinary && await at('description').inputValue() === original &&
        (kind === 'workspace' ? await at('business').inputValue() === '项目协作' &&
          await at('scenario').inputValue() === '发布前收集依据' : await at('method').inputValue() === '逐项核实。\n按原顺序列出来源。'));
      const retained = await keep('取回后继续编辑');
      await hold(retained, '再次转存');
      await confirm('forget', true, '取消移除本机草稿');
      const beforeForget = await eventCount();
      await confirm('forget', false, '移除本机草稿');
      await synced(retained, false, beforeForget, '移除');
      test('移除最后一份本机草稿后回到创建按钮', await focused(at('create')));
      test('移除后没有残留副本，以上操作均无服务端写入或回执读取',
        await action('take').count() === 0 && isDeepStrictEqual(await snapshot(page), empty) &&
        writes.length === start && lookups.length === reads);

      // Lose only the response from a real create. The later edit is not part
      // of that server snapshot, and must travel alongside the pending request.
      const pendingName = label + '待核对的创建', sent = '首次创建已提交。', later = '丢失回执后补录的内容。\n请在原条目继续。';
      await create(pendingName, sent);
      const matches = () => foreign.evaluate(async ([base, key, name]) =>
        (await api(base))[key].filter(row => row.name === name), [base, collection, pendingName]);
      let accepted;
      const lose = async route => {
        if (route.request().method() !== 'POST') return route.continue();
        accepted = (await route.fetch()).status();
        await route.abort('failed');
      };
      await page.route(url + base, lose);
      try {
        await at('save').press('Enter');
        await page.waitForFunction(kind => document.getElementById(kind + '-save').textContent === '核对保存结果', kind);
      } finally { await page.unroute(url + base, lose); }
      const submitted = writes[start], created = await matches();
      test('丢失创建回执时只产生一次真实提交', accepted === 201 && writes.length === start + 1 &&
        submitted.endpoint === base && requestId.test(submitted.body.request_id) && created.length === 1 &&
        created[0].revision === 1 && created[0].description === sent);
      await at('description').fill(later);
      const pending = await keep('丢失回执后的编辑');
      test('原提交与后续输入分别保留', pending.record.attempt.requestId === submitted.body.request_id &&
        pending.record.attempt.data.description === sent && pending.record.values.description === later);
      await hold(pending, '转存待核对提交');
      await reopen(pending, '待核对提交');
      await take(pending, '取回待核对提交');
      await action('resume').press('Enter');
      await at('dialog').waitFor();
      test('关闭原标签再取回仍保留后续输入，不自动重发或核对', await at('description').inputValue() === later &&
        await at('save').innerText() === '核对保存结果' && writes.length === start + 1 && lookups.length === reads);
      await at('save').press('Enter');
      await page.waitForFunction(kind => document.getElementById(kind + '-save').textContent === '保存更改', kind);
      test('新标签只按原编号核对一次，确认同一条目且未覆盖后续输入', writes.length === start + 1 &&
        lookups.length === reads + 1 && isDeepStrictEqual(lookups[reads], {endpoint: base + '/save-requests/' + submitted.body.request_id, method: 'GET'}) &&
        await at('form').getAttribute('data-id') === created[0].id && await at('form').getAttribute('data-revision') === '1' &&
        await at('description').inputValue() === later && isDeepStrictEqual(await matches(), created));
      await page.screenshot({path: path.join(output, kind + '-reconciled.png')});
      await at('save').press('Enter');
      await at('dialog').waitFor({state: 'hidden'});
      await settle(page);
      const final = await matches(), update = writes[start + 1];
      test('明确保存才更新原条目并移除草稿，没有额外创建', writes.length === start + 2 &&
        update.endpoint === base + '/' + created[0].id && update.body.revision === 1 &&
        requestId.test(update.body.request_id) && update.body.request_id !== submitted.body.request_id &&
        final.length === 1 && final[0].id === created[0].id && final[0].revision === 2 &&
        final[0].description === later && isDeepStrictEqual(await snapshot(page), empty));
      await isolated.close();
      await context.close();
    }
    check('浏览器无未捕获异常', errors.length === 0);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({checks, geometry, errors, writes, lookups}, null, 2));
    console.log(JSON.stringify({output, checks: checks.length, errors}));
  } catch (error) {
    console.error('Evidence: ' + output);
    if (page && !page.isClosed()) await page.screenshot({path: path.join(output, 'failure.png')});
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
