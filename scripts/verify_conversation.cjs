/* Reading and writing multi-turn conversations with the mock runtime in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-conversation-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-conversation', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    const settle=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const sizes=async(width,theme,scale,height=768)=>{
      await page.setViewportSize({width,height});await page.locator('#appearance-select').selectOption(theme,{force:true});
      await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;window.scrollTo(0,0);},scale);await settle();
    };
    const at=selector=>page.locator(selector);
    page.setDefaultTimeout(10000);
    const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
    const editor=at('#task-chat-input'),list=at('#task-message-list'),send=at('#task-chat-form button[type=submit]');
    const active=()=>page.evaluate(()=>document.activeElement.id);
    const ready=async n=>{
      await page.waitForFunction(n=>!state.busy&&state.detail?.conversation?.turns.length===n&&state.detail.conversation.turns[n-1].reply&&!taskMessagePending()&&!state.detail.conversation.active,n,{timeout:30000});
      await settle();
    };
    const streams=[];
    page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/stream'))streams.push(new URL(r.url()));});
    const id=await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'交付跟进助手',description:'核对项目进展与待办',runtime:'mock',model:'',options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
      const packet=await api('/api/tasks',{goal:'梳理下周的交付计划和待确认事项',agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      navigate('runs',packet.run.run_id);return packet.run.run_id;
    });
    await ready(1);
    const generation=await page.evaluate(()=>state.meta.stream_generation);
    const streamUrl=url+'/api/tasks/'+id+'/stream?generation=';
    const invalid=await fetch(streamUrl+'old-process');
    const current=await fetch(streamUrl+generation);
    const event=await current.text();
    check('已完成的对话只对当前服务标识返回事件，旧标识在开始推送前被拒绝',
      invalid.status===403&&current.status===200&&event.includes('event: conversation')&&event.includes('event: settled'));
    const questions=['华东项目的样品已经寄出，补充物流单号和交付时间。','核对确认事项，列出负责人和预计完成日期。'.repeat(8)+'里程碑 <img src=x>','华南项目需要提前两天交付，可以调整安排吗？','根据最新进展更新交付清单。'];
    for(const [i,question] of questions.entries()){
      await editor.fill(question);await send.click();await ready(i+2);
    }
    check('对话连接使用本次启动的公开标识，地址中没有会话令牌',
      streams.length>0&&streams.every(u=>u.searchParams.get('generation')===generation&&
       [...u.searchParams.keys()].sort().join()==='generation,workspace_id'));
    const draft=Array.from({length:26},(_,i)=>'第 '+(i+1)+' 项，请把责任人和预计时间单独列出。').join('\n');
    const query=at('#task-search-input'),toggle=at('#task-search-toggle');
    const turns=at('#task-turns'),directory=at('#turn-dialog'),turnQuery=at('#turn-query'),options=at('#turn-options'),latest=at('#task-latest');
    const expand=at('#task-expand-input'),compose=at('#task-search-compose'),info=at('#task-properties-toggle');
    const editorState=()=>editor.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection,el.scrollTop,el.clientHeight].join('/'));
    const found=async text=>{await query.fill(text);await page.waitForFunction(text=>taskSearchState().applied===text,text);await settle();};
    const hitVisible=()=>page.evaluate(()=>{
      const h=taskSearchState(),rect=h.matches[h.index]?.range.getClientRects()[0];
      const box=document.querySelector('#task-message-list').getBoundingClientRect();
      return !!rect&&rect.top>=Math.max(document.querySelector('.topbar').getBoundingClientRect().bottom,box.top)-1&&rect.bottom<=Math.min(innerHeight,box.bottom)+1;
    });
    const pinned=()=>list.evaluate(el=>Math.abs(el.scrollHeight-el.scrollTop-el.clientHeight)<3);
    const visible=selector=>at(selector).evaluate(el=>{
      const r=el.getBoundingClientRect(),top=document.querySelector('.topbar').getBoundingClientRect().bottom;
      return r.top>=top-1&&r.bottom<=innerHeight+1&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    });
    await sizes(1024,'light','100%');await capture('latest');
    check('五轮真实对话显示目录，起始阅读位置在最新回复',await turns.isVisible()&&await pinned()&&await latest.isHidden());
    await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);await settle();
    await editor.evaluate(el=>{el.setSelectionRange(301,308,'backward');el.scrollTop=370;});
    const original=await editorState();
    check('较长草稿不遮住回复，最新消息保持在底部',await expand.isVisible()&&await pinned()&&await list.evaluate(el=>el.clientHeight>=180)&&await visible('#task-chat-form button[type=submit]'));
    await capture('draft');
    await page.evaluate(()=>render());await settle();
    check('后台重绘保留草稿、反向选区、滚动位置与焦点',await editorState()===original&&await editor.inputValue()===draft&&await active()==='task-chat-input');
    await expand.click();await settle();
    check('展开长草稿后有更多编辑空间，仍保留消息和发送入口',await editor.evaluate(el=>el.clientHeight>=300)&&await list.evaluate(el=>el.clientHeight>=180)&&await visible('#task-chat-form button[type=submit]')&&await active()==='task-chat-input');
    await capture('expanded');
    const expanded=await editorState();
    await toggle.click();await found('里程碑');await page.evaluate(()=>render());await settle();
    check('查找期间保留输入内容，提示轮次与发言人',await editor.isHidden()&&await editor.inputValue()===draft&&await active()==='task-search-input'&&(await at('#task-search-status').innerText()).includes('第 3 轮 · 你的要求')&&await hitVisible());
    await query.press('Enter');await settle();
    check('Enter 切换到同轮回复',await hitVisible()&&(await at('#task-search-status').innerText()).includes('智能体回复'));
    await query.press('Shift+Enter');await settle();
    check('Shift+Enter 回到上一个匹配',await hitVisible()&&await page.evaluate(()=>taskSearchState().index===0));
    await compose.click();await settle();
    check('返回输入区恢复展开高度和编辑位置',await editorState()===expanded&&await active()==='task-chat-input'&&await expand.getAttribute('aria-expanded')==='true'&&await visible('#task-chat-input'));
    await expand.click();await settle();
    check('收起后可继续编辑原文',await editor.inputValue()===draft&&await expand.getAttribute('aria-expanded')==='false'&&await editor.evaluate(el=>el.clientHeight<=120));
    await latest.click();await settle();
    check('回到最新收起入口并将焦点留在消息区',await pinned()&&await latest.isHidden()&&await active()==='task-message-list');
    await turns.click();await settle();await capture('turns');
    check('目录只列提问并标记当前轮次',await active()==='turn-query'&&await at('.turn-option').count()===5&&await at('.turn-option[aria-current]').getAttribute('data-turn-number')==='5'&&!(await options.innerText()).includes('离线模拟'));
    await turnQuery.fill('里程碑');
    check('长问题末尾的词可定位，标签按原文显示',await at('.turn-option').count()===1&&await options.locator('mark').innerText()==='里程碑'&&!await options.locator('img').count()&&(await options.innerText()).includes('<img src=x>'));
    await turnQuery.fill('不存在的文字');await turnQuery.press('Enter');
    check('空结果不会误跳转',await at('#turn-empty').isVisible()&&await directory.isVisible()&&await active()==='turn-query');
    await at('#turn-clear').click();await page.keyboard.press('ArrowDown');await page.keyboard.press('End');
    check('清空和方向键可访问末轮',await page.evaluate(()=>document.activeElement.dataset.turnNumber==='5'));
    await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');await page.evaluate(()=>render());await settle();
    check('对话重绘时目录保留焦点和键盘选择',await page.evaluate(()=>document.activeElement.dataset.turnNumber==='2'));
    await page.keyboard.press('Enter');await settle();
    check('选择较早的提问，显示返回最新入口',await active()==='chat-turn-2'&&await visible('#chat-turn-2 .task-user-content')&&await latest.isVisible()&&await directory.isHidden());
    await turns.click();await settle();
    check('目录以当前阅读轮次为准',await at('.turn-option[aria-current]').getAttribute('data-turn-number')==='2');
    await turnQuery.fill('第 4 轮');await page.evaluate(()=>render());await turnQuery.press('Escape');await settle();
    check('Esc 取消筛选返回目录按钮，位置未变',await directory.isHidden()&&await active()==='task-turns'&&await visible('#chat-turn-2 .task-user-content'));
    await turns.click();await turnQuery.fill('第 4 轮');await turnQuery.press('Enter');await settle();
    check('按轮次直接定位且不修改原输入',await active()==='chat-turn-4'&&await editor.inputValue()===draft);
    await toggle.click();await found('里程碑');await capture('find');

    const dimensions=()=>page.evaluate(()=>{
      const selectors=['#task-message-list','.task-thread-main','.task-activity-heading','#task-thread-properties','#task-search-panel','.task-thread-layout'];
      const over=selectors.filter(sel=>{const el=document.querySelector(sel);return el.scrollWidth>el.clientWidth+2;});
      if(document.documentElement.scrollWidth>innerWidth+2)over.push('page');
      return {over,width:innerWidth,reading:document.querySelector('#task-message-list').clientHeight};
    });
    const hitBefore=await page.evaluate(()=>taskSearchState().index);
    await info.click();await settle();
    check('展开任务信息后保留当前匹配和阅读位置',await hitVisible()&&await page.evaluate(()=>taskSearchState().index)===hitBefore);
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale);await query.press('Enter');await settle();
      const result={...await dimensions(),theme,scale,hit:await hitVisible()};geometry.push(result);
      if(width===1024&&theme==='dark')await capture('side-'+scale.slice(0,3));
      if(result.over.length||result.reading<180||!result.hit)console.error(result);
      check(width+' '+theme+' '+scale+' 查找命中可见，侧栏与对话不溢出',!result.over.length&&result.reading>=180&&result.hit);
    }
    await sizes(1024,'dark','200%');await query.press('Enter');await settle();await turns.click();await settle();
    const top=await turnQuery.boundingBox();
    await turnQuery.fill('里程碑');await settle();await capture('filtered');
    check('大字号筛选不会移动目录输入框',Math.abs((await turnQuery.boundingBox()).y-top.y)<1&&await directory.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await turnQuery.press('Escape');await settle();await info.click();await sizes(1024,'light','100%');
    await query.press('Enter');await settle();await list.hover();await page.mouse.wheel(0,330);await settle();
    const manual=await list.evaluate(el=>el.scrollTop);
    await page.evaluate(()=>render());await settle();
    check('主动滚动后重绘不会重新跳到匹配处',!await page.evaluate(()=>taskSearchState().followMatch)&&Math.abs(await list.evaluate(el=>el.scrollTop)-manual)<3);
    await query.press('Enter');await settle();
    await page.setViewportSize({width:1024,height:960});await settle();
    check('增高窗口后草稿与选区自动恢复',await editor.isVisible()&&await editor.evaluate(el=>el.selectionStart===301&&el.selectionEnd===308&&el.scrollTop>0));
    await sizes(1024,'light','100%');

    await compose.click();await settle();
    const sent='请更新本周里程碑以外的交付清单。',pending=at('#task-message-status'),review=at('#task-message-review'),resolveButton=at('#task-message-resolve');
    let resume;const writes=[];
    await page.route('**/api/tasks/*/messages',async route=>{
      writes.push(route.request().postDataJSON());await new Promise(resolve=>{resume=resolve;});await route.continue();
    },{times:1});
    await editor.fill(sent);await send.click();await pending.waitFor();await settle();
    await editor.fill('这是暂存的下一条消息');await editor.fill(sent);
    check('发送期间仍可编辑，原请求内容不变，禁止重复发送',writes.length===1&&writes[0].content===sent&&await send.isDisabled()&&await editor.isEditable());
    await toggle.click();await found('里程碑');await capture('waiting');
    resume();await ready(6);
    await capture('received');
    check('延迟回执不打断查找或拉回最新一轮',await active()==='task-search-input'&&await hitVisible()&&!await pinned()&&await latest.isVisible());
    check('重新输入同样的内容也属于新草稿',await editor.inputValue()===sent);
    await latest.click();await settle();
    check('返回最新一轮后可接着发送',await editor.inputValue()===sent&&await pinned()&&await send.isEnabled());
    const lost='补充需要现场确认的事项';
    await page.route('**/api/tasks/*/messages',async route=>{
      writes.push(route.request().postDataJSON());await route.fetch();await route.abort('failed');
    },{times:1});
    await editor.fill(lost);await send.click();await page.waitForFunction(()=>!!taskMessagePending()?.error);
    await editor.fill('改写');await editor.fill(lost);await page.waitForFunction(()=>readChatDraft().sharedSaved);
    await page.reload();await review.waitFor();await settle();
    check('刷新后可以核对丢失的回执，原消息和新草稿都在',await send.isDisabled()&&await editor.inputValue()===lost&&await at('.task-message-original').textContent()===lost);
    await review.click();await resolveButton.waitFor();await settle();await capture('review');
    await resolveButton.click();await ready(7);
    check('核对成功时不重发，恢复同文草稿并允许继续编辑',writes.length===2&&await editor.inputValue()===lost&&await active()==='task-chat-input'&&await send.isEnabled());
    await editor.fill('生成最终计划');await editor.press('Enter');await ready(8);
    check('正常发送仍清空已提交内容并跟随最新回复',await editor.inputValue()===''&&await pinned()&&await active()==='task-chat-input');

    const unseen='把华东项目的交付时间提前一周',newText='等物流确认后再安排';
    const retryRequests=[];
    await page.route('**/api/tasks/*/messages',async route=>{
      retryRequests.push(route.request().postDataJSON());
      if(retryRequests.length===1)await route.abort('failed');else await route.continue();
    },{times:2});
    await editor.fill(unseen);await send.click();await review.waitFor();await editor.fill(newText);
    await review.click();const retry=at('#task-message-retry');await retry.waitFor();await settle();
    check('未送达时核对不会自动重发',retryRequests.length===1&&await retry.isEnabled()&&await editor.inputValue()===newText);
    await pending.locator('summary').click();await page.evaluate(()=>render());await settle();
    check('展开原文与当前草稿可分别核对，重绘不打断',await at('.task-message-original').isVisible()&&await at('.task-message-original').textContent()===unseen&&await editor.inputValue()===newText);
    await retry.click();await ready(9);
    check('重试沿用原消息和编号，保留后来写的内容',retryRequests.length===2&&retryRequests[0].request_id===retryRequests[1].request_id&&retryRequests[1].content===unseen&&await editor.inputValue()===newText);
    await page.waitForFunction(()=>readChatDraft().sharedSaved);await toggle.click();await found('里程碑');
    const other=await page.context().newPage(),remote='在第二个标签页修改交付方案';
    await other.goto(page.url());await other.locator('#task-chat-input').fill(remote);
    await other.waitForFunction(()=>readChatDraft().sharedSaved);await other.close();await page.bringToFront();
    const compare=at('#chat-draft-status [data-chat-draft-review]');await compare.waitFor();await settle();
    check('查找期间另一标签页修改草稿会显示核对操作',await editor.isVisible()&&await query.isVisible()&&await compose.isHidden()&&await editor.inputValue()===newText);
    await compare.click();
    check('两份草稿均可核对',await at('#chat-draft-local').inputValue()===newText&&await at('#chat-draft-remote').inputValue()===remote);
    await at('#chat-draft-adopt').click();await settle();
    check('采用共享草稿后回到可见的输入框，保持未发送',await editor.isVisible()&&await active()==='task-chat-input'&&await editor.inputValue()===remote&&await page.evaluate(()=>state.detail.conversation.turns.length===9));
    await editor.press('ControlOrMeta+End');await editor.press('Shift+Enter');await editor.press('End');await page.keyboard.insertText('附上联系人。');
    check('Shift+Enter 插入换行且不会立即提交', (await editor.inputValue()).includes('\n')&&await page.evaluate(()=>state.detail.conversation.turns.length===9));
    await editor.press('Enter');await ready(10);
    check('多行编辑后仍能正常发送，输入区清空',await editor.inputValue()===''&&await pinned());

    let release;
    await page.route('**/api/tasks/*/messages',async route=>{
      await new Promise(resolve=>{release=resolve;});await route.continue();
    },{times:1});
    await editor.fill('通知各位负责人');await send.click();await pending.waitFor();await settle();
    await turns.click();await turnQuery.fill('2');await turnQuery.press('Enter');await settle();
    const reading=await list.evaluate(el=>el.scrollTop);
    await turns.click();await turnQuery.fill('华南');
    await turnQuery.dispatchEvent('compositionstart');await turnQuery.press('Enter');
    check('确认输入法候选字不会跳出目录',await directory.isVisible()&&await active()==='turn-query');
    await turnQuery.dispatchEvent('compositionend');await turnQuery.press('Enter');await settle();
    release();await ready(11);
    check('后台回执更新时保留目录筛选和焦点',await directory.isVisible()&&await active()==='turn-query'&&await turnQuery.inputValue()==='华南'&&await at('.turn-option').count()===1);
    await at('#turn-dialog [data-close]').click();await settle();
    check('有新动态时也保留所读轮次，关闭目录后可回到最新',await active()==='task-turns'&&Math.abs(await list.evaluate(el=>el.scrollTop)-reading)<2&&(await latest.innerText()).includes('有新动态'));
    await latest.click();await settle();
    check('查看新动态后清除提示，已发送消息清空',await pinned()&&await latest.isHidden()&&await editor.inputValue()==='');
    await editor.fill('待重绘时核对');await toggle.click();await settle();
    check('短窗口提示当前未发送草稿',await compose.isVisible()&&(await at('#task-search-composer-return').innerText()).includes('草稿'));
    await compose.click();await editor.fill('');await toggle.click();await settle();
    check('空草稿没有已保存的误导提示',await compose.isVisible()&&!(await at('#task-search-composer-return').innerText()).includes('草稿'));
    await turns.click();await turnQuery.fill('华东');await page.evaluate(()=>navigate('workbench'));await settle();
    check('切换页面清空目录内容和筛选条件',await directory.isHidden()&&await turnQuery.inputValue()===''&&await at('.turn-option').count()===0);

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
