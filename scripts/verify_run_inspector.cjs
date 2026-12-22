/* Reading a turn’s execution history with the mock runtime in a disposable workspace; no user data or model calls. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn,execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-inspector-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const python = process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python');
  const server = spawn(python, ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-inspector', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    const first=await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'交付跟进助手',description:'核对项目进展与待办',runtime:'mock',model:'',options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
      const packet=await api('/api/tasks',{goal:'梳理下周的交付计划和待确认事项',agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      navigate('runs',packet.run.run_id);return packet.run.run_id;
    });
    await ready(1);
    const longGoal='分项目汇总交付风险，给出优先级、待办和责任人。\n'.repeat(36)+'到货时间 <img src=x>';
    await editor.fill(longGoal);await send.click();await ready(2);
    const second=await page.evaluate(()=>state.detail.conversation.turns[1].run_id);
    const dialog=at('#task-chat-run-dialog'),body=at('#run-inspector-body'),close=at('#run-inspector-close'),refresh=at('#run-inspector-refresh');
    const trigger=n=>at('#chat-turn-'+n+' .chat-answer-actions [data-chat-inspect-run]');
    const nav=key=>at('#run-inspector-nav-'+key);
    const read=async()=>{await page.waitForFunction(()=>runInspector?.dialog.open&&!runInspector.loading&&runInspector.detail);await settle();};
    const open=async n=>{await trigger(n).click();await read();};

    const query=at('#audit-query'),audit=at('#run-inspector-section-audit'),order=at('#audit-order');
    const summary=at('.inspector-question>summary'),full=at('#inspector-full-goal'),download=at('#run-inspector-download');
    const rows=at('#audit-events li:not([hidden])'),readTime=at('.run-inspector-read-time time');
    const inside=el=>el.evaluate(e=>{
      const box=e.closest('#run-inspector-body').getBoundingClientRect(),r=e.getBoundingClientRect();
      return r.top>=box.top-1&&r.bottom<=box.bottom+1&&e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    });
    const selected=()=>page.evaluate(()=>{const s=document.getSelection();return [s.anchorOffset,s.focusOffset,s.toString()];});
    const position=el=>el.evaluate(e=>e.scrollTop);
    const current=key=>nav(key).evaluate(b=>b.getAttribute('aria-current')==='location');
    const refreshRead=async()=>{await refresh.click();await read();};
    const setSelection=(el,start,end,offset)=>el.evaluate((e,[start,end,offset])=>{
      e.focus();document.getSelection().setBaseAndExtent(e.firstChild,start,e.firstChild,end);e.scrollTop=offset;
    },[start,end,offset]);
    await sizes(1024,'light','100%');await editor.fill('新草稿不用于发送');await open(1);await capture('first');
    check('打开第一轮显示已保存的执行状态和检查结果',await dialog.isVisible()&&await current('process')&&(await at('.run-inspector-read-time').innerText()).includes('检查通过 2/2')&&await inside(readTime));
    check('短要求直接显示，下载地址绑定本轮和空间',await at('.run-inspector-goal').textContent()==='梳理下周的交付计划和待确认事项'&&!(await summary.count())&&(await download.getAttribute('href')).includes('/'+first+'/download?kind=bundle&workspace_id=workspace-default'));
    await nav('audit').click();await settle();await capture('audit');
    check('完整记录显示事件序号、名称和精确时间',await current('audit')&&await rows.count()===9&&await rows.first().getAttribute('data-seq')==='9'&&(await rows.first().innerText()).includes('已追加对话消息')&&/\d\d:\d\d:\d\d/.test(await rows.first().locator('time').innerText()));
    await order.click();
    check('排序只改变展示顺序',await rows.first().getAttribute('data-seq')==='1'&&await rows.last().getAttribute('data-seq')==='9'&&await active()==='audit-order');
    await query.fill('execution.');
    check('可按原始事件种类筛查',await rows.count()===2&&await rows.first().getAttribute('data-seq')==='4');
    await query.fill('已选择岗位');await query.press('Enter');await settle();
    check('中文事件名查找并用 Enter 展开',await rows.count()===1&&await rows.first().locator('pre').isVisible()&&await rows.first().locator('summary').evaluate(el=>document.activeElement===el));
    await query.fill('梳理下周');
    check('原始内容命中显示上下文片段',await rows.first().locator('.audit-match mark').innerText()==='梳理下周');
    await query.fill('这里没有结果');await query.press('Enter');
    check('无结果不会误跳到其他记录',await at('#audit-empty').isVisible()&&await active()==='audit-query'&&await rows.count()===0);
    await at('#audit-clear').click();await settle();
    check('清空后返回输入框并保留排序',await active()==='audit-query'&&await rows.count()===9&&await rows.first().getAttribute('data-seq')==='1');
    await query.fill('#7');await settle();
    check('井号精确定位事件序号',await rows.count()===1&&await rows.first().getAttribute('data-seq')==='7');
    await query.press('Escape');await settle();
    check('首次 Esc 只清空查找',await dialog.isVisible()&&await query.inputValue()===''&&await rows.count()===9);
    await query.press('Escape');await settle();
    check('关闭后清理查询并返回对应轮次按钮',await dialog.isHidden()&&await trigger(1).evaluate(e=>e===document.activeElement)&&!await query.count());
    await open(2);await capture('long');
    check('长要求两行预览，检查、首条动态、查看全文入口同时可见',await inside(summary)&&await inside(readTime)&&await inside(at('.runtime-entry-head').first())&&await full.isHidden());
    const archive=page.waitForEvent('download');await download.click();const bundle=await archive;
    const exportUrl=new URL(bundle.url()),params=exportUrl.searchParams;
    check('原生下载绑定本轮、空间和本次服务启动标识',exportUrl.origin===url&&exportUrl.pathname==='/api/runs/'+second+'/download'&&
      [...params.keys()].sort().join()==='generation,kind,workspace_id'&&params.get('kind')==='bundle'&&
      await page.evaluate(([workspace,generation])=>workspace===state.workspaceId&&!!generation&&
        generation===state.meta.stream_generation&&generation!==state.meta.csrf_token,[params.get('workspace_id'),params.get('generation')]));
    const file=path.join(output,'round.zip');await bundle.saveAs(file);
    const snapshot=JSON.parse(execFileSync(python,['-c',"import json,sys; from agent_framework.exports import verify_export; print(json.dumps(verify_export(sys.argv[1])['manifest']['snapshot']))",file],{cwd:root,encoding:'utf8'}));
    check('下载 ZIP 通过完整性校验，绑定第二轮记录、状态及末条事件',bundle.suggestedFilename()===second+'-export.zip'&&snapshot.run_id===second&&snapshot.event_seq===7&&snapshot.status==='SUCCEEDED');
    await summary.click();await settle();
    check('完整要求可独立键盘滚动，保留换行和标签原文',await full.textContent()===longGoal&&await full.evaluate(el=>el.tabIndex===0&&el.scrollHeight>el.clientHeight*2)&&!(await full.locator('img').count()));
    await setSelection(full,302,286,340);const original=await selected();await refreshRead();
    check('刷新后展开状态、反向选区和内部阅读位置不变',await full.isVisible()&&JSON.stringify(await selected())===JSON.stringify(original)&&await position(full)===340);
    await summary.click();await settle();
    const link=at('[data-inspector-event="6"]');
    await link.click();await settle();
    const six=at('#audit-events li[data-seq="6"]');
    check('过程动态直接定位并展开对应事件',await current('audit')&&await inside(six.locator('summary'))&&await six.locator('pre').isVisible()&&await six.locator('code').textContent()==='execution.summary');
    await refreshRead();await at('#audit-back').click();await settle();
    check('刷新后仍能返回原始动态，焦点可见',await current('process')&&await inside(link)&&await active()==='run-inspector-link-6');
    await nav('evidence').click();await settle();await capture('evidence');
    check('来源检查直接展开，验收状态可读',await current('evidence')&&await inside(at('#run-inspector-section-evidence>summary'))&&await dialog.locator('.check-row.pass').count()===2);
    await nav('audit').click();await query.fill('#1');await link.click();await settle();
    check('从过程打开被筛掉的记录时解除冲突筛选',await query.inputValue()===''&&await inside(six.locator('summary'))&&await rows.first().getAttribute('data-seq')==='7');
    await close.click();await settle();
    check('对话草稿不受记录查找和刷新影响',await editor.inputValue()==='新草稿不用于发送');

    // Use the same run with a larger response to cover cases the mock runtime
    // cannot produce, including unresolved operations and repeated event kinds.
    const detail=await page.evaluate(id=>api('/api/runs/'+encodeURIComponent(id)),second);
    const runPath=new RegExp('/api/runs/'+second+'(?:\\?|$)');
    const fixture=structuredClone(detail),run=fixture.run;
    run.status='NEEDS_REVIEW';run.last_error='核对回执后决定如何继续';
    run.actions=[{logical_id:'item-1',tool_ref:'catalog.'+'catalog-operation-'.repeat(22),status:'UNKNOWN',args:{idempotency_key:'idempotent-test'},attempts:1,reconcile_attempts:1}];
    run.checks={'result-evidence':{passed:false,detail:'需要核对来源'}};
    run.plan=[{description:'读取已发布版本'}];
    fixture.context_manifests=[{phase:'execute',id:'manifest-'+('x'.repeat(165)),selected:[{source:'测试'}]}];
    fixture.evidence={'log-987':{details:'审阅测试'}};
    const message='检查每一项核对结果与负责人交付时间';
    const marker='异步记录 <img src=x> 😀';
    const sample=(n,txt)=>({seq:n,kind:'model.progress',time:fixture.events[0].time+n,data:{text:txt,kind:'message'}});
    for(let n=8;n<150;n++)fixture.events.push(sample(n,n===33?marker:message+n));
    fixture.events.push(sample(150,Array.from({length:128},(_,n)=>message+n).join(' ')));
    const replyOnce=async (json,status=200)=>page.route(runPath,r=>r.fulfill({status,json}),{times:1});
    await replyOnce(fixture);await open(2);await capture('review');
    const heading=at('.run-review-heading h3'),stats=at('.run-inspector-read-time'),tabButtons=dialog.locator('[data-run-inspector-jump]');
    check('人工核对区独立，能区分未通过与未执行的检查',await inside(heading)&&await current('review')&&await tabButtons.count()===5&&(await stats.innerText()).includes('1 项未通过 · 1 项未检查'));
    await nav('process').click();await settle();
    check('待核对时点运行过程准确到达过程标题',await active()==='run-inspector-process-heading'&&await inside(at('#run-inspector-process-heading'))&&await current('process'));
    check('超过 80 条的过程保留先前动态和最新 80 条',await dialog.locator('.runtime-process>.runtime-feed>.runtime-entry').count()===80&&await dialog.locator('.runtime-earlier .runtime-entry').count()>0);
    await dialog.locator('.runtime-earlier summary').click();
    await at('[data-inspector-event="33"]').click();await settle();
    check('较早过程准确关联原始事件',await inside(at('#audit-events [data-seq="33"] summary'))&&(await at('#audit-events [data-seq="33"] pre').textContent()).includes(marker));
    await at('#audit-back').click();await settle();
    check('较早过程返回位置不变',await active()==='run-inspector-link-33'&&await inside(at('#run-inspector-link-33')));
    await nav('audit').click();await settle();
    const anchor=at('#audit-events [data-seq="78"] summary');
    await anchor.evaluate(e=>e.scrollIntoView({block:'center'}));await settle();
    const topBefore=(await anchor.boundingBox()).y;
    const updated=structuredClone(fixture);
    updated.events.push(sample(151,'新记录'));
    await replyOnce(updated);await refreshRead();await settle();
    check('追加事件后保持当前记录与可见位置',await rows.count()===151&&await inside(anchor)&&Math.abs((await anchor.boundingBox()).y-topBefore)<2);
    await replyOnce(fixture);await refreshRead();await nav('audit').click();await settle();
    await query.fill('异步记录');await settle();
    check('从全部 150 条中匹配详细内容并安全展示',await rows.count()===1&&(await rows.first().innerText()).includes('<img src=x>')&&!await dialog.locator('img').count());
    await query.fill('负责人交付时间127');await query.press('Enter');await settle();
    const matchInView=await rows.first().locator('pre').evaluate(el=>{
      const h=CSS.highlights.get('audit-content'),range=Array.from(h)[0],box=el.getBoundingClientRect(),rect=range.getClientRects()[0];
      return el.scrollTop>0&&rect.top>=box.top&&rect.bottom<=box.bottom&&range.toString()==='负责人交付时间127';
    });
    check('长原文末尾的内容可定位并高亮，原文完整',matchInView&&await rows.first().locator('pre').textContent()===JSON.stringify(fixture.events.at(-1).data,null,2));
    await query.fill('[a-z]*?');check('查找按字面值匹配特殊符号',await rows.count()===0);
    await query.fill('#15');await query.press('Enter');await settle();
    check('精确命中 #15 不会混入 #150',await rows.count()===1&&await rows.first().getAttribute('data-seq')==='15'&&await rows.first().locator('pre').isVisible());
    await query.fill('#150');await query.press('Enter');await settle();
    const pre=at('#audit-events li[data-seq="150"] pre');
    await setSelection(pre,425,412,360);const rawSelection=await selected();
    await replyOnce(fixture);await refreshRead();await settle();
    check('刷新后保留筛选、原始记录反向选区和滚动',await query.inputValue()==='#150'&&await rows.count()===1&&await position(pre)===360&&JSON.stringify(rawSelection)===JSON.stringify(await selected()));
    await query.fill('');await order.click();await settle();await query.fill('执行');await query.evaluate(el=>el.setSelectionRange(0,2,'backward'));
    const refreshAPI=()=>page.evaluate(()=>readRunInspector());
    await replyOnce(fixture);await refreshAPI();await settle();
    check('更新保留查找焦点和反向选区',await active()==='audit-query'&&await query.evaluate(e=>e.value==='执行'&&e.selectionStart===0&&e.selectionEnd===2&&e.selectionDirection==='backward')&&await order.innerText()==='最早在前');
    await nav('actions').click();await dialog.locator('.action-card summary').click();await settle();
    check('超长工具标识仍可展开并检查原文',await current('actions')&&await dialog.locator('.action-card pre').isVisible());
    await nav('evidence').click();await dialog.locator('#run-inspector-section-evidence .evidence-card').first().locator('summary').click();
    const layout=async()=>page.evaluate(()=>{
      const dialog=document.getElementById('task-chat-run-dialog'),body=dialog.querySelector('#run-inspector-body');
      const clipped=[dialog,body,...dialog.querySelectorAll('.check-row,.action-card,.run-review,.dialog-foot,.run-inspector-navigation,.runtime-audit-events')].filter(el=>el.scrollWidth>el.clientWidth+2);
      const hidden=Array.from(dialog.querySelectorAll('.dialog-foot .button,.dialog-head button,[data-run-inspector-jump]')).some(e=>{
        const box=e.getBoundingClientRect();return box.bottom>innerHeight||box.top<0||!e.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
      });
      const fonts=['.runtime-entry-text','.runtime-entry-head time','.check-row small','.action-card small','.evidence-card summary','.runtime-audit-events summary','.runtime-audit-events time','.runtime-audit-events pre'].map(s=>parseFloat(getComputedStyle(dialog.querySelector(s)).fontSize));
      return {width:innerWidth,height:body.clientHeight,minText:Math.min(...fonts),clipped:clipped.map(e=>e.className),hidden};
    });
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale);await nav('evidence').click();await settle();
      const metrics={...await layout(),theme,scale};geometry.push(metrics);
      if(width===1024&&theme==='dark'&&scale==='200%'){
        for(const key of ['review','process','actions','evidence','audit']){
          await nav(key).click();await settle();await capture('big-'+key);
        }
      }
      const ok=metrics.height>260&&!metrics.hidden&&!metrics.clipped.length&&metrics.minText>=(scale==='100%'?12:24);
      if(!ok)console.log(metrics);
      check(width+' '+theme+' '+scale+' 记录、工具与检查文字同步放大，无横向溢出且底栏可见',ok);
    }
    await sizes(1024,'dark','200%',560);await nav('actions').click();await settle();await capture('short');
    const compact=await layout();
    check('低窗口仍有阅读空间和完整导航',!compact.hidden&&!compact.clipped.length&&compact.height>=180);
    await sizes(1024,'light','100%');
    check('超长工具名保留首尾和完整原文，执行状态可见',await dialog.locator('.action-card .mono').getAttribute('title')===run.actions[0].tool_ref&&(await dialog.locator('.action-card .mono').textContent()).length<55&&await dialog.locator('.action-card .pill').innerText()==='结果未知'&&(await dialog.locator('.action-card pre').textContent()).includes(run.actions[0].tool_ref));

    const stale=at('#run-inspector-note'),recovery=at('.run-inspector-recovery');
    const reviewButton=dialog.locator('[data-run-review-copy]');
    await nav('review').click();await settle();
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText(){return Promise.reject(new Error('blocked'));}},configurable:true}));
    await reviewButton.click();await dialog.locator('[data-run-review-text]').waitFor();
    const manual=dialog.locator('[data-run-review-text]');
    await dialog.locator('[data-run-review-select]').click();await settle();
    check('核对摘要复制失败可手动选择，显示回执状态和未通过检查',await manual.evaluate(e=>e.selectionStart===0&&e.selectionEnd===e.value.length&&e.value.includes('UNKNOWN')&&e.value.includes('未通过')&&e.value.includes('尚未检查')));
    await nav('audit').click();await query.fill('#33');await query.press('Enter');await settle();
    const before=await readTime.innerText();await replyOnce({error:'测试读取异常'},503);
    await refresh.click();await recovery.waitFor();await settle();await capture('recovery');
    check('刷新失败后仍能看见警告，旧记录保留原时间、展开状态和下载',await readTime.innerText()===before&&await rows.count()===1&&await rows.first().locator('pre').isVisible()&&await download.isVisible()&&await refresh.innerText()==='重试读取'&&await recovery.evaluate(el=>el.getBoundingClientRect().bottom<innerHeight));
    let resume,started;const request=new Promise(resolve=>{started=resolve;});
    await page.route(runPath,async route=>{await new Promise(resolve=>{resume=resolve;started();});await route.fulfill({json:fixture});},{times:1});
    let requests=0;const countReads=req=>{if(runPath.test(req.url()))requests++;};
    page.on('request',countReads);await refresh.focus();await refresh.press('Enter');await request;await page.keyboard.press('Enter');await settle();
    check('重复按刷新只读取一次且保留键盘焦点',requests===1&&await active()==='run-inspector-refresh'&&await refresh.getAttribute('aria-busy')==='true'&&await stale.isHidden());
    await query.fill('核对');await query.evaluate(el=>el.setSelectionRange(0,2,'backward'));
    resume();await read();page.off('request',countReads);
    check('慢读取以最新查询和焦点为准',await active()==='audit-query'&&await query.inputValue()==='核对'&&await query.evaluate(el=>el.selectionDirection==='backward')&&await rows.count()>50&&!await recovery.count());
    await query.dispatchEvent('compositionstart');await query.fill('异步');await query.press('Enter');
    check('听写或输入法候选期间不应用未确认的筛选',await active()==='audit-query'&&await rows.count()>50);
    await replyOnce(fixture);await refreshAPI();await settle();
    check('刷新完成不会重建正在输入的查找框',await query.inputValue()==='异步'&&await active()==='audit-query');
    await query.dispatchEvent('compositionend');await query.press('Enter');await settle();
    check('输入法确认只更新匹配项，不自动打开',await query.inputValue()==='异步'&&await active()==='audit-query'&&await rows.count()===1);
    await replyOnce({error:'不可访问'} ,403);await refresh.click();await recovery.waitFor();await settle();
    check('失去访问权限后清空上一次的原始记录、工具、核对信息和下载',!await rows.count()&&!await download.count()&&!await query.count()&&!await readTime.count()&&!await reviewButton.count()&&!await tabButtons.count()&&await page.evaluate(()=>!taskChatUI.inspected&&!CSS.highlights.has('audit-content')&&![...runReviewCopies.values()].some(copy=>copy.owner===runInspector)));
    await refreshRead();await nav('audit').click();await settle();
    check('重新读取后不恢复敏感筛选或旧操作',await query.inputValue()===''&&await rows.count()===7&&!await dialog.locator('.action-card').count()&&await download.isVisible());
    await replyOnce({error:'找不到记录'},404);await refresh.click();await recovery.waitFor();await settle();
    check('记录移除后清空历史，重试和关闭入口仍可用',!await rows.count()&&!await download.count()&&await active()==='run-inspector-refresh'&&await close.isVisible());
    await close.click();await settle();
    let resumeLate,startedLate;const requestLate=new Promise(resolve=>{startedLate=resolve;});
    await page.route(runPath,async route=>{await new Promise(resolve=>{resumeLate=resolve;startedLate();});await route.fulfill({json:fixture});},{times:1});
    await trigger(2).click();await requestLate;await settle();
    check('初次读取会提示等待且始终可以关闭',await stale.isVisible()&&await close.isEnabled()&&!await download.count()&&await refresh.getAttribute('aria-disabled')==='true');
    await close.click();await open(1);await settle();
    const oldResponse=page.waitForResponse(runPath);resumeLate();await (await oldResponse).finished();await settle();
    check('已关闭轮次的迟到响应不覆盖新轮次',await page.evaluate(()=>runInspector.turn===1&&taskChatUI.inspected.run.run_id===runInspector.identity)&&(await download.getAttribute('href')).includes('/'+first+'/')&&!await reviewButton.count());
    await page.evaluate(()=>render());await settle();await close.click();await settle();
    await page.waitForFunction(()=>!runInspector&&!document.getElementById('task-chat-run-dialog').open);
    check('后台重绘后关闭仍返回原记录入口',await trigger(1).evaluate(e=>document.activeElement===e));
    // The periodic refresh can also redraw immediately after the close handler
    // has returned focus. Force this ordering without relying on the poll timer.
    await page.evaluate(()=>render());await settle();
    check('关闭后再次重绘仍定位原轮次的回复区记录按钮',await trigger(1).evaluate(e=>document.activeElement===e));
    await replyOnce({error:'暂时无法读取'},503);await trigger(2).click();await recovery.waitFor();
    check('初次读取失败无残留内容，可重试同一轮',!await download.count()&&!await rows.count()&&await refresh.innerText()==='重试读取');
    await refreshRead();check('重试绑定原请求轮次',await page.evaluate(()=>runInspector.turn===2)&&await stale.isHidden());
    await page.evaluate(()=>navigate('workbench'));await settle();
    check('离开任务后清空窗口和本轮信息',await dialog.isHidden()&&!await download.count()&&!await query.count()&&await page.evaluate(()=>!runInspector&&!taskChatUI.inspected));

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
