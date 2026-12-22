/* Browser fixture using the shipped renderer, conversation reading and search modules. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '../agent_framework/webui');
const styles = ['styles.css', 'hig.css', 'form_controls.css', 'task_conversation.css', 'reply_markdown.css', 'ui_details.css', 'conversation_ui.css', 'task_search.css'];
const scripts = ['markdown-it-15.0.3.min.js', 'reply_markdown.js', 'task_conversation.js', 'conversation_matches.js', 'task_search.js'];
const source = '# 输出检查\n\n下面的代码保留原始缩进、空格和换行。\n\n```javascript\n' + Array.from({length: 65}, (_, i) => 'const item' + i + ' = "' + (i === 60 ? '定位末尾' : '说明') + ' ' + 'long_value_中文_😀_'.repeat(18) + '";').join('\n') + '\n```\n\n继续阅读结论。\n\n```sql\nSELECT ' + 'column_name, '.repeat(60) + 'last_column FROM source;\n```\n\n| 名称 | 值 |\n| --- | --- |\n| 检查 | 完成 |\n';

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-reply-reading-'));
  const server = http.createServer(async (request, response) => {
    const file = request.url.slice(1);
    if (request.url === '/') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end('<!doctype html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><title>回复阅读检查</title>' + styles.map(name => '<link rel="stylesheet" href="/' + name + '">').join('') + '</head><body><main id="content" style="max-width:1040px;margin:auto;padding:24px"></main>' + scripts.map(name => '<script src="/' + name + '"></script>').join('') + '</body></html>');
    } else if ([...styles, ...scripts, 'space-grotesk.ttf'].includes(file)) {
      response.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'font/ttf');
      response.end(await fs.readFile(path.join(root, file)));
    } else { response.statusCode = 404; response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  const checks = [], errors = [];
  const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
  try {
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const page = await browser.newPage({viewport: {width: 1280, height: 900}, reducedMotion: 'reduce'});
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.state = {workspaceId: 'reading-workspace', meta: {tenant: 'test', principal: 'reviewer'}, routeVersion: 1, view: 'runs', selected: 'reading-task', detail: {run: {task: {principal: 'reviewer'}}, conversation: {id: 'reading-task', turns: [{number: 1, run_id: 'reading-run'}]}}};
      window.$ = selector => document.querySelector(selector);
      window.$$ = selector => [...document.querySelectorAll(selector)];
      window.esc = value => String(value).replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
      window.icon = () => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor"/></svg>';
      window.clipboardWrites = [];
      Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async text => { if (window.rejectCopy) throw new Error('clipboard unavailable'); window.clipboardWrites.push(text); }}});
    });
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.evaluate(source => {
      window.replySource = source;
      window.mountReading = () => {
        document.getElementById('content').innerHTML = '<section class="task-conversation-page" id="run-detail" data-conversation-id="reading-task"><article class="task-thread-panel panel"><header class="task-thread-header"><div><h2>检查生成代码与处理结果</h2><p class="field-help">智能体回复 · 阅读验收</p></div></header><div class="task-thread-layout"><section class="task-thread-main"><div class="task-activity-heading"><h3>对话</h3>' + taskSearchToggle() + '</div>' + taskSearchPanel() + '<div id="task-message-list" class="task-message-list" tabindex="0" data-chat-scope="' + taskChatScope() + '" data-chat-signature="fixture"><section class="task-chat-turn" data-chat-turn="1"><article class="task-chat-message is-assistant"><div class="task-message-main"><header><strong>代码助手</strong></header><div class="task-chat-answer">' + renderReplyMarkdown(replySource) + '</div></div></article></section></div></section></div></article></section>';
      };
      window.redrawReading = () => { captureTaskConversationUI(); mountReading(); restoreTaskConversationUI(); };
      mountReading();
    }, source);
    const blocks = page.locator('.reply-code-block'), first = blocks.first(), pre = first.locator('pre'), wrap = first.locator('[data-reply-wrap-code]');
    const initialText = await pre.locator('code').textContent();
    check('长代码完整保留但高度受控', await pre.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight <= 500) && initialText.includes('item64'));
    check('代码区域小于对话的可用阅读高度', await pre.evaluate(el => el.clientHeight + el.previousElementSibling.clientHeight < document.getElementById('task-message-list').clientHeight));
    check('默认保留原始代码行', await pre.evaluate(el => el.scrollWidth > el.clientWidth) && await wrap.getAttribute('aria-pressed') === 'false');
    await pre.evaluate(el => { el.scrollLeft = 360; });
    await wrap.click();
    check('逐块换行消除水平溢出', await pre.evaluate(el => el.scrollWidth <= el.clientWidth + 1) && await wrap.getAttribute('aria-pressed') === 'true' && await blocks.nth(1).locator('[data-reply-wrap-code]').getAttribute('aria-pressed') === 'false');
    check('换行不改动代码文本', await pre.locator('code').textContent() === initialText);
    await wrap.click();
    check('取消换行恢复原水平位置', await pre.evaluate(el => el.scrollLeft >= 350));
    await wrap.focus();
    await page.keyboard.press('Space');
    check('键盘可切换换行并保留焦点', await wrap.getAttribute('aria-pressed') === 'true' && await wrap.evaluate(el => el === document.activeElement));
    await page.evaluate(() => {
      const pre = document.querySelector('.reply-code-block pre'); pre.scrollTop = 250;
      window.innerScrollBefore = pre.scrollTop;
      document.getElementById('task-message-list').scrollTop = 90;
      window.outerScrollBefore = document.getElementById('task-message-list').scrollTop;
      redrawReading();
    });
    check('整段重绘保持换行、按钮焦点和内部阅读位置', await wrap.getAttribute('aria-pressed') === 'true' && await wrap.evaluate(el => el === document.activeElement) && await pre.evaluate(el => Math.abs(el.scrollTop - innerScrollBefore) < 1));
    check('整段重绘保持对话阅读位置', await page.evaluate(() => Math.abs(document.getElementById('task-message-list').scrollTop - outerScrollBefore) < 1));
    await page.evaluate(() => {
      const code = document.querySelector('.reply-code-block code'), pre = code.parentElement;
      pre.focus(); document.getSelection().setBaseAndExtent(code.firstChild, 28, code.firstChild, 4);
      window.selectionBefore = document.getSelection().toString();
      patchReplyMarkdown(document.querySelector('.task-chat-answer'), replySource + '\n流式追加的结论。');
    });
    check('流式追加保留反向选区和换行', await page.evaluate(() => document.getSelection().toString() === selectionBefore && document.getSelection().anchorOffset === 28) && await wrap.getAttribute('aria-pressed') === 'true');
    await page.evaluate(() => {
      document.getSelection().removeAllRanges();
      replySource = replySource.replace('const item64', 'const appendedValue = 1;\nconst item64');
      patchReplyMarkdown(document.querySelector('.task-chat-answer'), replySource);
    });
    check('代码内容增长后保持换行与滚动', await wrap.getAttribute('aria-pressed') === 'true' && await pre.evaluate(el => Math.abs(el.scrollTop - innerScrollBefore) < 1) && (await pre.locator('code').textContent()).includes('appendedValue'));
    await first.locator('[data-reply-copy-code]').click();
    check('换行后复制仍是完整原始代码', await page.evaluate(() => clipboardWrites.at(-1) === document.querySelector('.reply-code-block code').textContent && clipboardWrites.at(-1).endsWith('\n')));
    await wrap.click();
    check('切换阅读方式保留复制反馈', await first.locator('[data-reply-copy-code]').innerText() === '已复制');
    await page.evaluate(() => { window.rejectCopy = true; });
    await first.locator('[data-reply-copy-code]').click();
    await page.waitForFunction(() => document.querySelector('[data-reply-select-code]').hidden === false);
    check('复制失败仍可选中完整原文', await page.evaluate(() => {
      const selection = document.getSelection(), code = document.querySelector('.reply-code-block code');
      return selection.anchorNode === code.firstChild && selection.focusNode === code.firstChild && Math.min(selection.anchorOffset, selection.focusOffset) === 0 && Math.max(selection.anchorOffset, selection.focusOffset) === code.textContent.length;
    }));
    check('手动复制保留末尾换行', await page.evaluate(() => {
      const data = new DataTransfer(); document.dispatchEvent(new ClipboardEvent('copy', {bubbles: true, cancelable: true, clipboardData: data}));
      return data.getData('text/plain') === document.querySelector('.reply-code-block code').textContent;
    }));
    await page.locator('[data-task-search="open"]').click();
    await page.locator('#task-search-input').fill('定位末尾');
    await page.waitForFunction(() => taskSearchState().matches.length === 1);
    check('查找可以定位代码滚动区下方的文字', await page.evaluate(() => {
      const match = taskSearchState().matches[0], rect = match.range.getBoundingClientRect(), pre = match.body.querySelector('pre').getBoundingClientRect(), list = document.getElementById('task-message-list').getBoundingClientRect();
      return rect.top >= pre.top && rect.bottom <= pre.bottom && rect.top >= list.top && rect.bottom <= list.bottom;
    }));
    await page.locator('#task-search-input').fill('自动换行');
    await page.waitForFunction(() => taskSearchState().applied === '自动换行');
    check('对话查找不包含代码操作按钮', await page.evaluate(() => taskSearchState().matches.length === 0));
    await page.locator('#task-search-input').press('Escape');
    await page.evaluate(() => { document.getSelection().removeAllRanges(); });
    await pre.focus();
    await pre.evaluate(el => { el.scrollTop = 0; });
    await pre.press('PageDown');
    await page.waitForFunction(() => document.querySelector('.reply-code-block pre').scrollTop > 0);
    check('代码滚动区域支持键盘阅读', await pre.evaluate(el => el.scrollTop > 0));
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const width of [1024, 1280, 1440, 1920]) {
        await page.setViewportSize({width, height: 900});
        await wrap.scrollIntoViewIfNeeded();
        check(theme + ' / ' + width + '：代码和操作不溢出页面', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.reply-code-header')].every(el => el.scrollWidth <= el.clientWidth + 1)));
      }
      await page.setViewportSize({width: 1024, height: 900});
      await page.screenshot({path: path.join(output, 'reply-' + theme + '.png')});
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await wrap.scrollIntoViewIfNeeded();
    check('200% 文字放大时操作换行而不遮挡', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.reply-code-header')].every(el => el.scrollWidth <= el.clientWidth + 1)));
    await page.screenshot({path: path.join(output, 'reply-large-text.png')});
    check('浏览器没有未捕获异常', errors.length === 0);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({passed: checks.length, checks, errors}, null, 2));
    console.log('Evidence: ' + output);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
