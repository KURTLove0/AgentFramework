/* Exporting multi-turn conversations with the mock runtime in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-export-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const python = process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python');
  const server = spawn(python, ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-export', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    const editor=at('#task-chat-input'),send=at('#task-chat-form button[type=submit]');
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

    const draft='本页未发送的内部备注，不应在下载的文件中。';
    await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
    const dialog=at('#task-export-dialog'),body=dialog.locator('.dialog-body'),status=at('#task-export-status');
    const dismiss=at('#task-export-dismiss'),close=at('#task-export-close'),download=at('#task-export-download'),cancel=at('#task-export-cancel');
    const format=at('#task-export-format'),side=at('#task-thread-properties'),info=at('#task-properties-toggle');
    const bundleButton=side.locator('[data-task-export]'),conversationButton=side.locator('[data-task-conversation-export]');
    const menu=at('#task-actions-toggle'),urlPattern='**/api/tasks/*/export?kind=*';
    const requests=[],downloads=[];
    const session=await page.evaluate(()=>state.meta.csrf_token);
    page.on('request',r=>{if(r.url().includes('/api/tasks/')&&r.url().includes('/export?kind='))requests.push({url:r.url(),workspace:r.headers()['x-agent-workspace'],bound:r.headers()['x-agent-token']===session});});
    page.on('download',file=>downloads.push(file.suggestedFilename()));
    const open=at('#task-export-open'),md=at('#task-export-markdown'),json=at('#task-export-json'),zip=at('#task-export-bundle');
    const scope=at('#task-export-scope summary'),turns=at('#task-export-turns'),fileName=at('#task-export-filename'),issue=dialog.locator('[role=alert]');
    const show=async()=>{await menu.click();await open.click();await settle();};
    const finish=async()=>{await page.waitForFunction(()=>!taskExportRequest);await settle();};
    const saved=async (kind,suffix)=>{
      const before=requests.length,expected=first+suffix;
      check(kind+' 预览显示准确文件名',await fileName.innerText()===expected);
      const [file]=await Promise.all([page.waitForEvent('download'),download.click()]);
      const dest=path.join(output,expected);await file.saveAs(dest);
      const bytes=await fs.readFile(dest),text=await status.innerText();
      check(kind+' 仅请求当前任务与工作空间',requests.length===before+1&&requests[before].url.endsWith('/api/tasks/'+first+'/export?kind='+kind)&&requests[before].workspace===await page.evaluate(()=>state.workspaceId));
      check(kind+' 下载读取随原页面会话校验',requests[before].bound);
      check(kind+' 浏览器文件名和实际大小与回执相符',file.suggestedFilename()===expected&&text.includes(bytes.length.toLocaleString('zh-CN')+' 字节')&&text.includes('已交给浏览器下载')&&/\d\d:\d\d:\d\d/.test(text));
      check(kind+' 下载后可再次获取最新记录',await download.isEnabled()&&(await download.innerText()).includes('下载最新'));
      return {bytes,dest};
    };

    await sizes(1024,'light','100%');
    await menu.focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('End');await page.keyboard.press('ArrowUp');
    check('键盘可从更多操作进入导出',await active()==='task-export-open');
    await page.keyboard.press('Enter');await settle();await capture('doc');
    check('默认选中 Markdown 并聚焦选择项',await dialog.isVisible()&&await md.isChecked()&&await active()==='task-export-markdown');
    check('任务标题和实际轮次可核对',await at('#task-export-name').innerText()==='梳理下周的交付计划和待确认事项'&&(await at('#task-export-count').innerText()).includes('2 轮对话 · 2 条回复'));
    check('提示草稿不导出且不复述原文',(await at('#task-export-note').innerText()).includes('本页有未发送')&&!(await dialog.innerText()).includes(draft));
    const y=await download.evaluate(e=>e.getBoundingClientRect().bottom);
    await page.keyboard.press('ArrowDown');
    check('方向键切换 JSON 与下载目标',await json.isChecked()&&await download.innerText()==='下载 JSON'&&await fileName.innerText()===first+'-conversation.json');
    await page.keyboard.press('ArrowDown');
    check('切换 ZIP 不移动下载操作',await zip.isChecked()&&await download.evaluate(e=>e.getBoundingClientRect().bottom)===y);
    await scope.click();await settle();await capture('scope');
    check('核对轮次显示已保存的两轮消息与状态',await turns.locator('li').count()===2&&(await turns.innerText()).includes('分项目汇总交付风险')&&(await turns.innerText()).includes('已完成'));
    await zip.focus();await page.evaluate(async()=>{state.fingerprint='';await refresh();});await settle();
    check('后台刷新不重置选择、焦点与轮次列表',await zip.isChecked()&&await active()==='task-export-bundle'&&await turns.isVisible());
    check('打开、核对和更换文件类型不会请求导出',!requests.length&&!downloads.length);
    await page.keyboard.press('Escape');await finish();
    check('Esc 返回刷新后的更多操作入口',await active()==='task-export-open'&&await open.isVisible());
    await page.keyboard.press('Escape');
    await info.click();await settle();await conversationButton.click();await settle();
    check('任务信息中的对话入口默认选中 Markdown',await md.isChecked());
    const doc=(await saved('markdown','-conversation.md')).bytes.toString();
    check('对话文档包含原始要求与后续消息，不含未发送草稿',doc.includes('## 你 · 第 1 轮')&&doc.includes('## 你 · 第 2 轮')&&doc.includes(longGoal)&&!doc.includes(draft));
    await json.check();
    check('更换格式清除旧回执',!await status.isVisible()&&await download.innerText()==='下载 JSON');
    const raw=(await saved('json','-conversation.json')).bytes.toString(),data=JSON.parse(raw);
    check('JSON 任务、版本、执行编号和正文完整',data.id===first&&data.turns.length===2&&data.turns[1].run_id===second&&data.turns[1].content===longGoal&&data.export_snapshot.revision===data.revision&&!raw.includes(draft));
    await close.click();await finish();
    check('关闭返回对话导出入口',await conversationButton.evaluate(e=>e===document.activeElement));
    await bundleButton.click();await settle();
    check('任务信息的完整任务包入口直达 ZIP',await zip.isChecked()&&await active()==='task-export-bundle');
    const archive=await saved('bundle','-task-export.zip');
    const manifest=JSON.parse(execFileSync(python,['-c',"import json,sys; from agent_framework.exports import verify_export; print(json.dumps(verify_export(sys.argv[1])['manifest']))",archive.dest],{cwd:root,encoding:'utf8'}));
    check('离线校验通过，任务包包含两轮对话与两次运行',manifest.snapshot.task_id===first&&manifest.snapshot.turn_count===2&&manifest.snapshot.run_count===2&&manifest.snapshot.conversation_revision===data.revision&&manifest.scope.workspace_id===requests[0].workspace);
    await capture('receipt');await dismiss.click();await finish();
    check('关闭返回任务包入口，不改动原草稿',await bundleButton.evaluate(e=>e===document.activeElement)&&await editor.inputValue()===draft);
    await info.click();await settle();await show();

    const failures=[
      [md,{contentType:'text/html',body:'<html>error</html>'},'格式无效'],
      [md,{contentType:'text/markdown',body:'<html>error</html>'},'文件内容无效'],
      [md,{contentType:'text/markdown',body:'# other',headers:{'Content-Disposition':'attachment; filename="wrong-conversation.md"'}},'文件名与当前任务不一致'],
      [md,{contentType:'text/markdown',body:'# other',headers:{'Content-Disposition':"attachment; filename*=UTF-8''wrong-conversation.md"}},'文件名与当前任务不一致'],
      [zip,{contentType:'application/zip',body:'PK\x03\x04truncated'},'文件内容无效'],
      [zip,{contentType:'application/zip',body:''},'文件为空'],
      [zip,{contentType:'application/zip',body:'unavailable'},'文件内容无效'],
      [json,{contentType:'application/json',body:'{'},'无法读取'],
      [json,{json:{...data,id:second}},'任务编号不一致'],
      [json,{json:{...data,revision:data.revision+1}},'对话记录不完整'],
      [json,{json:{...data,turns:data.turns.map(t=>({...t,run_id:first}))}},'对话记录不完整'],
      [json,{json:{...data,turns:[data.turns[1]]}},'对话记录不完整']
    ];
    for(const [choice,response,message] of failures){
      await choice.check();await page.route(urlPattern,route=>route.fulfill(response),{times:1});
      await download.click();await page.waitForFunction(()=>!!taskExportRequest.error);
      check((await choice.getAttribute('value'))+' 拒绝无效响应 · '+message,(await issue.innerText()).includes(message)&&await choice.isChecked()&&await download.isEnabled()&&downloads.length===3);
    }
    await page.route(urlPattern,route=>route.abort('failed'),{times:1});
    await download.click();await page.waitForFunction(()=>taskExportRequest.error?.includes('本地服务'));
    check('连接失败提示检查服务并保留选择',await json.isChecked()&&await download.innerText()==='重试下载 JSON');
    await sizes(1024,'dark','200%');await zip.check();
    const longError='读取失败 <img src=x>，请稍后再试。'.repeat(30)+'记录结束';
    await page.route(urlPattern,route=>route.fulfill({json:{error:longError},status:503}),{times:1});
    await download.click();await issue.waitFor();await settle();await capture('error');
    const region=dialog.locator('.task-export-feedback');
    check('长错误作为纯文本保留，可按原格式重试',await issue.textContent()===longError&&!await dialog.locator('img').count()&&await download.innerText()==='重试下载 ZIP'&&await zip.isChecked());
    await region.focus();await page.keyboard.press('End');
    await page.waitForFunction(()=>{const e=document.querySelector('.task-export-feedback');return e.scrollTop>0&&e.scrollHeight-e.scrollTop-e.clientHeight<2;});
    check('错误可用键盘读到末尾，重试操作始终可见',await download.evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
    await saved('bundle','-task-export.zip');
    check('重试成功清除错误内容与滚动位置',!await issue.isVisible()&&await region.evaluate(e=>e.scrollTop===0&&!e.hasAttribute('tabindex')));

    // Simulate a transport that hands back the bytes even after receiving abort.
    await page.evaluate(()=>{
      const original=window.fetch, timer=window.setTimeout;
      window.delayed=[];
      window.setTimeout=(fn,ms,...args)=>{
        if(ms===60000)window.expire=fn;
        return timer(fn,ms,...args);
      };
      window.fetch=async(url,options)=>{
        if(!String(url).includes('/export?kind='))return original(url,options);
        const response=await original(url,{...options,signal:undefined});
        const blob=await response.blob();
        response.blob=()=>new Promise(resolve=>delayed.push({signal:options.signal,release:()=>resolve(blob)}));
        return response;
      };
      window.restoreTransport=()=>{window.fetch=original;window.setTimeout=timer;};
    });
    const held=async n=>{await download.click();await page.waitForFunction(n=>window.delayed.length===n,n);};
    const release=async n=>{await page.evaluate(n=>delayed[n].release(),n);await settle();};
    await held(1);
    await download.evaluate(e=>{e.click();e.click();});
    await page.evaluate(()=>changeTaskExportFormat('json'));await settle();await capture('busy');
    check('准备期间锁定文件格式并合并重复点击',await format.evaluate(e=>e.disabled)&&await zip.isChecked()&&await download.getAttribute('aria-busy')==='true'&&await page.evaluate(()=>delayed.length===1));
    await cancel.click();await settle();
    check('取消立即解锁，焦点返回可见的原格式',await zip.isEnabled()&&await active()==='task-export-bundle'&&await zip.evaluate(e=>{const b=e.closest('.dialog-body').getBoundingClientRect(),r=e.getBoundingClientRect();return r.top>=b.top&&r.bottom<=b.bottom;})&&await page.evaluate(()=>delayed[0].signal.aborted));
    check('取消后没有下载',downloads.length===4&&(await status.innerText()).includes('已取消'));
    await md.check();await held(2);await release(0);
    check('取消的迟到响应不下载、不解锁后来的请求',downloads.length===4&&await md.isDisabled()&&(await status.innerText()).includes('Markdown'));
    await dismiss.focus();await page.evaluate(()=>window.expire());await settle();
    check('超时立即恢复重试并尊重新焦点',await download.isEnabled()&&await md.isChecked()&&await active()==='task-export-dismiss'&&(await issue.innerText()).includes('超时')&&await page.evaluate(()=>delayed[1].signal.aborted));
    await held(3);await release(1);
    check('超时响应不覆盖重试状态',downloads.length===4&&await cancel.isVisible()&&await md.isDisabled());
    const completed=page.waitForEvent('download');await release(2);await completed;
    check('重试只触发一次正确的下载',downloads.length===5&&downloads.at(-1)===first+'-conversation.md'&&!await issue.isVisible());
    await held(4);await page.keyboard.press('Escape');await finish();
    check('准备中关闭窗口中止读取并返回原入口',await page.evaluate(()=>delayed[3].signal.aborted)&&await active()==='task-export-open');
    await open.click();await json.check();await release(3);
    check('已关闭窗口的请求不会污染新窗口',downloads.length===5&&await json.isChecked()&&!await region.isVisible());
    await page.evaluate(()=>restoreTransport());

    await sizes(1280,'light','100%');await scope.click();await settle();
    await saved('json','-conversation.json');const receipt=await status.innerText();
    const later='另一处刚刚追加的消息 <img src=x>';
    await page.evaluate(async content=>{
      const c=state.detail.conversation;
      await api('/api/tasks/'+c.id+'/messages',{content,request_id:crypto.randomUUID(),revision:c.revision});
      state.fingerprint='';await refresh();
    },later);
    await ready(3);
    check('新回复更新轮次与状态，保留已下载文件的原回执',await turns.locator('li').count()===3&&(await at('#task-export-count').innerText()).includes('3 轮对话 · 3 条回复')&&await at('#task-export-updated').isVisible()&&await status.innerText()===receipt);
    check('第三轮原文安全显示，不解释标签',(await turns.innerText()).includes(later)&&!await turns.locator('img').count());
    await capture('updated');
    const latest=JSON.parse((await saved('json','-conversation.json')).bytes.toString());
    check('再次下载包含新回复，清除旧文件的更新提示',latest.turns[2].content===later&&!!latest.turns[2].reply&&!await at('#task-export-updated').isVisible());
    await scope.click();await settle();

    // Exercise long names and queued/cancelled states without creating extra real runs.
    await page.waitForFunction(()=>!state.busy);
    await page.evaluate(name=>{
      const c=state.detail.conversation;
      window.originalTask=state.detail;
      const more=Array.from({length:25},(_,i)=>({
        ...c.turns[2],number:4+i,status:i?'QUEUED':'CANCELLED',content:'待核对的长文本 <img src=x> '+'长'.repeat(90),
        cancelled_queue:!i,edit_revision:2,checkpoint_version:null,reply:null
      }));
      state.detail={...state.detail,task_name:{revision:99,name},conversation:{...c,turns:c.turns.concat(more),queued_count:24,status:'QUEUED'}};
      syncTaskExportContext();state.routeErrorStatus=404;
    },longGoal);
    const full=at('#task-export-full'),heading=at('#task-export-long summary');
    await heading.click();await full.focus();await page.keyboard.press('End');
    await page.waitForFunction(()=>document.getElementById('task-export-full').scrollTop>0);
    check('长名称完整保留换行，可通过键盘阅读全文',await full.textContent()===longGoal&&!await full.locator('img').count()&&await full.evaluate(e=>e.scrollWidth<=e.clientWidth));
    await scope.click();await settle();
    check('排队、取消、未执行与修改次数分别可见',(await at('#task-export-count').innerText()).includes('24 条排队')&&(await turns.innerText()).includes('已取消排队 · 无运行记录 · 已修改 2 次')&&(await turns.innerText()).includes('排队中 · 无运行记录'));
    await turns.focus();await page.keyboard.press('End');
    await page.waitForFunction(()=>document.getElementById('task-export-turns').scrollTop>0);
    await zip.check();await settle();
    check('更换格式不丢失两处阅读进度',await full.evaluate(e=>e.scrollTop>0)&&await turns.evaluate(e=>e.scrollTop>0));
    const fits=()=>page.evaluate(()=>{
      const d=document.getElementById('task-export-dialog'),box=e=>e.getBoundingClientRect();
      const foot=d.querySelector('.dialog-foot'),body=d.querySelector('.dialog-body'),head=d.querySelector('.dialog-head');
      const overflow=[d,body,foot,head,...d.querySelectorAll('#task-export-full,#task-export-turns,.task-export-option,.task-export-file,#task-export-filename')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(e=>e.id||e.className);
      const anchored=box(head).top>=0&&box(foot).bottom<=innerHeight&&box(body).height>120&&box(body).bottom<=box(foot).top+1;
      return {width:innerWidth,height:innerHeight,overflow,anchored,bodyHeight:body.clientHeight};
    });
    for(const [width,theme,scale,height] of [[1024,'light','100%'],[1024,'dark','200%'],[1280,'dark','100%'],[1280,'light','200%'],[1440,'light','100%'],[1440,'dark','200%'],[1920,'dark','100%'],[1920,'light','200%'],[1024,'light','200%',600]]){
      await sizes(width,theme,scale,height);
      await body.evaluate(e=>{e.scrollTop=0;});await settle();
      const g=await fits();geometry.push({...g,theme,scale});
      check([width,theme,scale,g.height].join(' ')+' 无横向溢出且底部操作可见',!g.overflow.length&&g.anchored);
      if(width===1024&&g.height===768)await capture('expanded-'+theme);
      await md.focus();await page.keyboard.press('ArrowDown');await settle();
      check([width,theme,scale,g.height].join(' ')+' 键盘切换后选中项可见',await json.isChecked()&&await json.evaluate(e=>{const b=e.closest('.dialog-body').getBoundingClientRect(),r=e.getBoundingClientRect();return r.top>=b.top-1&&r.bottom<=b.bottom+1;}));
    }
    await page.evaluate(()=>{state.routeErrorStatus=null;state.detail=originalTask;delete window.originalTask;syncTaskExportContext();});
    await sizes(1024,'light','100%');await settle();
    await close.click();await finish();await open.click();await settle();
    check('重新打开没有泄漏上次的预览、回执或错误',await md.isChecked()&&!await turns.isVisible()&&!await full.isVisible()&&!await region.isVisible());

    const note=at('#task-export-note'),lost='再确认一次开工时间';
    await close.click();await finish();await editor.fill(lost);
    let writes=0;
    await page.route('**/api/tasks/*/messages',async route=>{
      writes++;await route.fetch();await route.abort('failed');
    },{times:1});
    await send.click();await page.waitForFunction(()=>!!taskMessagePending()?.error);await show();
    check('丢失发送回执时提示核对，不把原文当作未发送草稿',(await note.innerText()).includes('发送结果待核对')&&!(await note.innerText()).includes('本页有未发送'));
    await close.click();await finish();await at('#task-message-review').click();await at('#task-message-resolve').waitFor();
    await show();
    check('已核对原消息时清除警告，导出入口不会重发消息',writes===1&&!await note.evaluate(e=>e.classList.contains('has-draft'))&&await editor.inputValue()===lost);
    await close.click();await finish();await editor.fill(draft);await show();
    check('核对后继续输入提示新草稿但不泄露内容',(await note.innerText()).includes('本页有未发送')&&!(await dialog.innerText()).includes(draft));
    await close.click();await finish();await at('#task-message-resolve').click();await ready(4);
    check('核对完成保留后来编辑的草稿',await editor.inputValue()===draft);
    await show();
    await page.evaluate(()=>{
      taskQueueDrafts.set(queueEditKey(),{turn:2,content:'测试中的排队修改'});
      syncTaskExportContext();
    });
    check('提示未保存修改所在轮次，预览不泄露修改内容',(await note.innerText()).includes('第 2 轮的修改尚未保存')&&!(await dialog.innerText()).includes('测试中的排队修改'));
    await page.evaluate(()=>{taskQueueDrafts.delete(queueEditKey());syncTaskExportContext();});
    // Keep the dialog open across an expired session. Never retry a normal
    // access denial or send the original download under a different account.
    const expireDownload=()=>page.route(urlPattern,route=>route.continue({
      headers:{...route.request().headers(),'x-agent-token':'expired-session'}
    }),{times:1});
    await md.check();
    const beforeRecheck={reads:requests.length,files:downloads.length};
    await page.route(urlPattern,route=>route.fulfill({status:403,json:{error:'没有导出权限'}}),{times:1});
    await download.click();await page.waitForFunction(()=>taskExportRequest.error==='没有导出权限');
    check('普通下载拒绝不触发重发',requests.length===beforeRecheck.reads+1&&downloads.length===beforeRecheck.files);
    await expireDownload();
    await page.route('**/api/session',async route=>{
      const current=await (await route.fetch()).json();
      await route.fulfill({json:{...current,principal:'other-account'}});
    },{times:1});
    await download.click();await page.waitForFunction(()=>taskExportRequest.error?.includes('服务身份'));
    check('身份变化时拒绝重发，下载窗口保留原格式',requests.length===beforeRecheck.reads+2&&
      downloads.length===beforeRecheck.files&&await md.isChecked()&&await download.isEnabled());
    await expireDownload();
    const [renewed]=await Promise.all([page.waitForEvent('download'),download.click()]);
    check('原服务恢复后在原窗口重试，核对会话后获取一次正确文件',
      requests.length===beforeRecheck.reads+4&&downloads.length===beforeRecheck.files+1&&
      renewed.suggestedFilename()===first+'-conversation.md'&&
      (await fs.readFile(await renewed.path(),'utf8')).includes(longGoal)&&!await issue.isVisible());
    const beforeLeave=downloads.length;
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=(url,options)=>{
        if(!String(url).includes('/export?kind='))return original(url,options);
        window.departed=options.signal;
        return new Promise(resolve=>{window.lateResult=()=>resolve(new Response('# late',{headers:{'Content-Type':'text/markdown'}}));});
      };
    });
    await download.click();await cancel.waitFor();await page.evaluate(()=>navigate('workbench'));
    await finish();await page.evaluate(()=>lateResult());await settle();
    check('离开任务撤销下载，迟到响应不会带到工作台',await page.evaluate(()=>state.view==='workbench'&&departed.aborted)&&downloads.length===beforeLeave&&!await dialog.isVisible());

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
