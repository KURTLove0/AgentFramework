/* Browser drafts and save reconciliation in the two directory editors. Each run owns a loopback server and database. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'directory-drafts-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), [
    '-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-directory-drafts',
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
    const keyPrefix = 'directory-draft:v1:';
    const directoryKeys = () => page.evaluate(prefix =>
      Object.keys(sessionStorage).filter(key => key.startsWith(prefix)), keyPrefix);
    const setup = async (width, height, theme, scale) => {
      await page.setViewportSize({width, height});
      await page.evaluate(([theme, scale]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.style.fontSize = scale + '%';
      }, [theme, scale]);
      await settled();
    };
    const another = await peer.evaluate(() => api('/api/workspaces', {
      name: '草稿独立空间', business: '隔离', scenario: '核对空间', description: '', revision: 0
    }));
    const confirm = page.locator('#confirm-dialog');
    const focused = el => el.evaluate(node => node === document.activeElement);
    const inspect = async (label, kind, stage, section, action) => {
      await action.scrollIntoViewIfNeeded();
      await settled();
      const row = await section.evaluate((node, selector) => {
        const buttons = [...node.querySelectorAll(selector)].filter(el => el.checkVisibility());
        const rect = buttons[0].getBoundingClientRect();
        const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
        return {
          width: innerWidth, height: innerHeight, theme: document.documentElement.dataset.theme,
          root: parseFloat(getComputedStyle(document.documentElement).fontSize),
          overflow: Math.max(...[node, ...buttons].map(el => el.scrollWidth - el.clientWidth)),
          buttonHeight: Math.min(...buttons.map(el => el.getBoundingClientRect().height)),
          buttonFont: Math.min(...buttons.map(el => parseFloat(getComputedStyle(el).fontSize))),
          visible: rect.top >= (node.matches('dialog') ? 0 : top) && rect.bottom <= innerHeight &&
            buttons[0].contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
        };
      }, stage === 'list' ? '[data-directory-resume],[data-directory-discard]' : '#' + kind + '-keep-draft');
      geometry.push({kind, stage, ...row});
      await page.screenshot({path: path.join(output, kind + '-' + stage + '.png')});
      check(label + (stage === 'list' ? '草稿列表' : '编辑器') + '操作可见，文字随字号放大且不横向溢出',
        row.overflow <= 2 && row.buttonHeight >= 44 && row.buttonFont >= row.root * .8 && row.visible);
    };
    for (const [kind, label, view, base, collection] of [
      ['workspace', '工作空间', 'workspaces', '/api/workspaces', 'workspaces'],
      ['domain', '处理领域', 'domains', '/api/agent-domains', 'domains']
    ]) {
      const test = (title, ok) => check(label + title, ok);
      const at = part => page.locator('#' + kind + '-' + part);
      const drafts = at('drafts'), dialog = at('dialog'), save = at('save'), status = at('draft-status');
      const resume = drafts.locator('[data-directory-resume]'), discard = drafts.locator('[data-directory-discard]');
      const desc = at('description'), keep = at('keep-draft');
      const ready = async () => {
        await page.waitForFunction(view => state.view === view && state.connected && !state.busy, view);
        await at('create').waitFor();
        await settled();
      };
      const reload = async () => { await page.reload(); await ready(); };
      const list = () => peer.evaluate(async ([path, key]) => (await api(path))[key],
        [base + (kind === 'domain' ? '?include_archived=1' : ''), collection]);
      const idle = async () => {
        await page.waitForFunction(kind => document.getElementById(kind + '-form').getAttribute('aria-busy') !== 'true', kind);
        await settled();
      };
      const close = async () => { await dialog.waitFor({state: 'hidden'}); await settled(); };
      const retain = async () => {
        await keep.press('Enter');
        await close();
        await resume.first().waitFor();
      };
      const reopen = async (index = 0) => {
        await resume.nth(index).press('Enter');
        await dialog.waitFor();
        await idle();
      };
      const remove = async (index = 0) => {
        await discard.nth(index).press('Enter');
        await confirm.waitFor();
        await page.locator('#confirm-submit').press('Enter');
        await confirm.waitFor({state: 'hidden'});
        await settled();
      };
      const pressSave = async () => { await save.press('Enter'); await idle(); };
      const checkReceipt = async (entry, title) => {
        const count = writes.length, reads = lookups.length;
        await pressSave();
        test(title + '恢复后只读原请求回执一次', writes.length === count && lookups.length === reads + 1 &&
          isDeepStrictEqual(lookups[reads], {method: 'GET', endpoint: base + '/save-requests/' + entry.body.request_id}));
      };
      // route.fetch resolves only after this test service has committed the write.
      // Keep its response away from the page until the next document is ready.
      const loseResponse = async (endpoint, refresh) => {
        const start = writes.length, reads = lookups.length;
        let release, arrived, failed, timer;
        const gate = new Promise(resolve => { release = resolve; });
        const saved = new Promise((resolve, reject) => { arrived = resolve; failed = reject; });
        const handle = async route => {
          if (route.request().method() !== 'POST') return route.continue();
          try { arrived((await route.fetch()).status()); } catch (error) { failed(error); }
          if (refresh) await gate;
          try { await route.abort('failed'); }
          catch (error) {
            // Chromium may have already cancelled the intercepted request on reload.
            if (!refresh || !error.message.includes('Route is already handled')) throw error;
          }
        };
        await page.route(url + endpoint, handle);
        try {
          await save.press('Enter');
          timer = setTimeout(() => failed(Error('Save did not reach the test service')), 8000);
          const status = await saved;
          assert.ok(status >= 200 && status < 300, 'Save failed with HTTP ' + status);
          if (refresh) {
            test('刷新前原提交仍在等待响应', await dialog.isVisible() && await save.isDisabled());
            await reload();
          } else await idle();
        } finally {
          clearTimeout(timer);
          release();
          await page.unroute(url + endpoint, handle);
        }
        const entry = writes[start];
        test((refresh ? '等待中刷新' : '已保存但响应断线') + '没有重复写入或自动核对',
          writes.length === start + 1 && entry.endpoint === endpoint && requestId.test(entry.body.request_id) && lookups.length === reads);
        return entry;
      };
      const create = async (name, description) => {
        await at('create').press('Enter');
        await at('name').fill(name);
        if (kind === 'workspace') {
          await at('business').fill('核对业务');
          await at('scenario').fill('交付整理');
        } else {
          await at('method').fill('核实资料来源。\n整理说明。');
        }
        await desc.fill(description);
      };
      const start = writes.length;
      await page.evaluate(view => navigate(view), view);
      await ready();
      const first = label + '未提交草稿';
      const original = '第一行 <draft> 与 & 符号。\n第二行保留空格。  ';
      await create(first, original);
      await reload();
      test('输入后直接刷新可找回本标签页草稿，未自动写入', writes.length === start &&
        await drafts.isVisible() && await resume.count() === 1 && (await directoryKeys()).length > 0);
      await reopen();
      test('重开保留未提交的名称、原文、换行和尾随空格', await at('name').inputValue() === first &&
        await desc.inputValue() === original && await status.isVisible());
      test('恢复的编辑器可键盘操作并提供保留入口', await keep.innerText() === '保留草稿并关闭' &&
        await dialog.evaluate(el => el.contains(document.activeElement)));
      await retain();
      test('保留并关闭后焦点返回本份草稿', await focused(resume.first()) && await resume.count() === 1);

      const second = label + '另一份草稿';
      await setup(1024, 600, 'dark', 200);
      await create(second, '独立编辑第二份，原草稿不受影响。');
      await retain();
      test('独立保留多份新建草稿，最近一份在前', await resume.count() === 2 && await discard.count() === 2 &&
        await focused(resume.first()) && await drafts.evaluate((el, names) => names.every(name => el.innerText.includes(name)), [first, second]));
      await inspect(label, kind, 'list', drafts, resume.first());
      await discard.first().press('Enter');
      await confirm.waitFor();
      await page.keyboard.press('Escape');
      await confirm.waitFor({state: 'hidden'});
      test('取消移除返回原操作且不影响任一草稿', await focused(discard.first()) && await resume.count() === 2 && writes.length === start);
      // Close one confirmation and open a different row in the same JS turn.
      // The old native close event is queued and can otherwise reset the new action.
      await discard.last().press('Enter');
      await confirm.waitFor();
      const secondPrompt = await discard.first().evaluate(async other => {
        const modal = document.getElementById('confirm-dialog'), submit = document.getElementById('confirm-submit');
        const enabled = () => modal.open && !submit.disabled && submit.textContent === '移除草稿';
        const closed = new Promise(resolve => modal.addEventListener('close', resolve, {once: true}));
        modal.close();
        other.click();
        const immediate = enabled();
        await closed;
        return immediate && enabled();
      });
      test('同一帧重新打开另一份移除确认，旧关闭事件不重置新操作', secondPrompt);
      await page.locator('#confirm-submit').press('Enter');
      await confirm.waitFor({state: 'hidden'});
      test('第二次确认立即生效并定位剩余草稿', await resume.count() === 1 && await focused(resume.first()) &&
        (await drafts.innerText()).includes(first) && !(await drafts.innerText()).includes(second));
      await reload();
      test('明确移除仅删除指定草稿且没有提交', await resume.count() === 1 && writes.length === start &&
        (await drafts.innerText()).includes(first) && !(await drafts.innerText()).includes(second));
      test('另一浏览器上下文没有本标签页草稿', await peer.evaluate(prefix =>
        !Object.keys(sessionStorage).some(key => key.startsWith(prefix)), keyPrefix));

      const recordName = label + '保存回执核对';
      const submitted = '此说明已提交，网络响应丢失。', later = '断线后继续输入的说明。';
      await create(recordName, submitted);
      const created = await loseResponse(base, false);
      const found = (await list()).filter(item => item.name === recordName);
      test('创建已受理，丢回执后仍允许输入', found.length === 1 && found[0].revision === 1 &&
        found[0].description === submitted && await save.innerText() === '核对保存结果' && await desc.isEditable());
      const id = found[0].id, endpoint = base + '/' + id;
      const current = async () => (await list()).find(item => item.id === id);
      const edit = page.locator(kind === 'workspace' ? '#workspace-edit-' + id : '#domain-control-' + id + '-edit');
      const openEdit = async () => { await edit.press('Enter'); await dialog.waitFor(); await idle(); };
      await desc.fill(later);
      await retain();
      const receiptCount = lookups.length;
      await reload();
      await setup(1024, 600, 'dark', 200);
      await reopen();
      test('带回执的草稿刷新后保留原编号与后续输入，不自动核对', await at('name').inputValue() === recordName &&
        await desc.inputValue() === later && await save.innerText() === '核对保存结果' &&
        await at('recovery').isVisible() && !(await status.innerText()).includes('尚未发送保存请求') &&
        (await at('recovery').innerText()).includes('只读取') && lookups.length === receiptCount && writes.length === start + 1);
      await inspect(label, kind, 'editor', dialog, keep);
      await checkReceipt(created, '继续创建');
      test('找回已创建记录后本页编辑沿用同一条目和版本', await dialog.isVisible() &&
        await at('form').getAttribute('data-id') === id && await at('form').getAttribute('data-revision') === '1' &&
        await desc.inputValue() === later && await save.innerText() === '保存更改' && (await current()).description === submitted);
      await pressSave();
      await close();
      const updated = await current(), sent = writes[start + 1];
      test('明确保存才更新原条目，只清除本份草稿', writes.length === start + 2 && sent.endpoint === endpoint &&
        sent.body.revision === 1 && sent.body.request_id !== created.body.request_id && updated.revision === 2 &&
        updated.description === later && await resume.count() === 1 && (await drafts.innerText()).includes(first));

      await openEdit();
      const inFlight = '服务已经写入，但页面还在等待响应。';
      await desc.fill(inFlight);
      const pending = await loseResponse(endpoint, true);
      await reopen();
      test('刷新正在等待的编辑后仍显示核对入口', await desc.inputValue() === inFlight &&
        await save.innerText() === '核对保存结果' && await at('recovery').isVisible());
      await checkReceipt(pending, '提交中刷新');
      await close();
      const committed = await current();
      test('核对写入成功后清理待处理草稿，不重复更新', committed.revision === 3 && committed.description === inFlight &&
        await resume.count() === 1 && (await drafts.innerText()).includes(first));

      // A new document on the same origin shares this tab's session storage.
      const directory = async workspace => {
        await page.goto(url + '/?workspace_id=' + encodeURIComponent(workspace) + '#/' + view);
        await ready();
        assert.equal(await page.evaluate(() => state.workspaceId), workspace);
      };
      const originalWorkspace = await page.evaluate(() => state.workspaceId);
      await directory(another.id);
      test('其他工作空间没有原草稿入口或文字', await resume.count() === 0 &&
        !(await page.locator('main').innerText()).includes(first));
      await directory(originalWorkspace);
      test('返回原空间仍有未提交草稿', await resume.count() === 1 && (await drafts.innerText()).includes(first));

      await setup(1440, 900, 'light', 100);
      const local = '本页旧版本草稿的说明。', remote = '另一窗口更新的说明。';
      const extra = kind === 'workspace' ? 'business' : 'work_method';
      const field = at(kind === 'workspace' ? 'business' : 'method');
      const external = {name: committed.name, description: remote, revision: committed.revision,
        [extra]: '另一窗口额外更新的字段'};
      if (kind === 'workspace') external.scenario = committed.scenario;
      await openEdit();
      await desc.fill(local);
      await retain();
      const changes = writes.length, reviews = lookups.length;
      await peer.evaluate(([path, body]) => api(path, body), [endpoint, external]);
      await reload();
      await reopen();
      const merge = at('recovery').locator('[data-directory-merge]');
      await merge.waitFor();
      test('重开已过期编辑直接提供合并，保留两方版本和旧表单', await desc.inputValue() === local &&
        await field.inputValue() === committed[extra] && await save.isDisabled() &&
        (await at('recovery').innerText()).includes(remote) && writes.length === changes && lookups.length === reviews);
      await merge.scrollIntoViewIfNeeded();
      await page.screenshot({path: path.join(output, kind + '-stale.png')});
      await merge.press('Enter');
      await idle();
      test('合并仅更新本页表单，明确保存前不写入', await desc.inputValue() === local &&
        await field.inputValue() === external[extra] && await save.isEnabled() &&
        (await current()).description === remote && writes.length === changes);
      await pressSave();
      await close();
      const combined = await current();
      test('旧草稿采用最新版本继续保存，其他草稿未被清理', combined.description === local &&
        combined[extra] === external[extra] && combined.revision === committed.revision + 2 &&
        writes.length === changes + 1 && writes[changes].body.revision === committed.revision + 1 &&
        await resume.count() === 1 && (await drafts.innerText()).includes(first));

      const stranded = '请保留暂时无法提交的输入。';
      await openEdit();
      await desc.fill(stranded);
      await retain();
      const archive = kind === 'domain';
      const operation = archive ? '归档' : '删除';
      const lifecycle = {revision: combined.revision, ...(archive ? {archived: true} : {})};
      await peer.evaluate(([path, body]) => api(path, body), [endpoint + (archive ? '/archive' : '/delete'), lifecycle]);
      await reload();
      await reopen();
      test('目标已' + operation + '时草稿仍可查看，禁止直接保存', await desc.inputValue() === stranded &&
        await save.isDisabled() && (await dialog.innerText()).includes(operation));
      const blocked = writes.length;
      await at('form').evaluate(form => form.requestSubmit());
      await idle();
      test('不可用目标无法通过键盘提交绕过保护', writes.length === blocked &&
        await desc.inputValue() === stranded && (await current())[archive ? 'archived' : 'deleted'] === true);
      await retain();
      await remove();
      test('清除不可用条目的草稿不影响其他草稿', await resume.count() === 1 && (await drafts.innerText()).includes(first));

      await page.evaluate(prefix => {
        const original = Storage.prototype.setItem;
        window.restoreDraftStorage = () => { Storage.prototype.setItem = original; };
        Storage.prototype.setItem = function(key, value) {
          if (this === sessionStorage && key.startsWith(prefix)) throw new DOMException('草稿空间不足', 'QuotaExceededError');
          return original.call(this, key, value);
        };
      }, keyPrefix);
      const unsaved = '本地空间不足时仍然需要保留的文字。';
      try {
        await create(label + '本地存储失败', unsaved);
        await keep.press('Enter');
        await idle();
        test('存储写入被拒时保留窗口和输入，明确提示用户', await dialog.isVisible() &&
          await desc.inputValue() === unsaved && await status.isVisible() && /已满|不足|无法|失败/.test(await status.innerText()) &&
          await desc.isEditable() && writes.length === blocked);
        await page.screenshot({path: path.join(output, kind + '-quota.png')});
      } finally { await page.evaluate(() => window.restoreDraftStorage()); }
      await retain();
      await reload();
      await reopen();
      test('恢复本地存储后可重试保留并找回之前未保存的文字', await desc.inputValue() === unsaved && writes.length === blocked);
      await retain();
      await remove();
      await reopen();
      test('独立草稿经过其他操作后原文未改变', await at('name').inputValue() === first && await desc.inputValue() === original);
      await retain();
      const keys = await directoryKeys();
      test('只剩一份草稿，存储内容不含会话令牌', keys.length === 1 && await page.evaluate(key =>
        !sessionStorage.getItem(key).includes(state.meta.csrf_token), keys[0]));
      await page.evaluate(key => sessionStorage.setItem(key, '{"broken":'), keys[0]);
      await reload();
      test('损坏的草稿不能恢复，但可以明确移除', await discard.count() === 1 && await resume.count() === 0 &&
        await page.evaluate(key => sessionStorage.getItem(key) === '{"broken":', keys[0]));
      await remove();
      await reload();
      test('移除损坏草稿不写入服务端且刷新后不再出现', await discard.count() === 0 &&
        (await directoryKeys()).length === 0 && writes.length === blocked);
    }
    check('浏览器无未捕获异常', errors.length === 0);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({checks, geometry, errors, writes, lookups}, null, 2));
    console.log(JSON.stringify({output, checks: checks.length, errors}));
  } catch (error) {
    console.error('Evidence: ' + output);
    if (geometry.length) console.error('Last geometry: ' + JSON.stringify(geometry.at(-1)));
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
