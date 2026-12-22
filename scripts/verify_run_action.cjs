/* Action review in a disposable workspace using only the mock runtime. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn, execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-run-action-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const python = process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python');
  const cli = ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-run-action'];
  const server = spawn(python, [...cli, 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    const settle=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const sizes=async(width,theme,scale,height=768)=>{
      await page.setViewportSize({width,height});await page.locator('#appearance-select').selectOption(theme,{force:true});
      await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;window.scrollTo(0,0);},scale);await settle();
    };
    const at=selector=>page.locator(selector);
    page.setDefaultTimeout(10000);
    const capture=name=>page.screenshot({path:path.join(output,name+'.png')});

    const waiting=await page.evaluate(async()=>{
      const packet=await api('/api/runs',{goal:'核查 <客户> & 资料备份方案，评估可行性和交付风险。'.repeat(24),runtime:'mock',start:true,grant:false,budget:{max_wall_seconds:600}});
      return packet.run.run_id;
    });
    const waitForRun=async(id,status)=>{
      for(let i=0;i<100;i++){
        const packet=await page.evaluate(id=>api('/api/runs/'+id),id);
        if(packet.run.status===status&&!packet.job?.active)return packet;
        await delay(150);
      }
      throw Error('Run did not reach '+status);
    };
    await waitForRun(waiting,'WAITING_AUTH');
    const visit=async(id,view='workbench')=>{
      await page.evaluate(([id,view])=>navigate(view,id),[id,view]);
      await page.waitForFunction(id=>!state.busy&&state.selected===id&&state.detail?.run?.run_id===id&&document.querySelector('#run-detail'),id);
      await settle();
    };
    await visit(waiting);
    await at('.runtime-detail [data-action="grant"]').waitFor();await settle();
    const dialog=at('#confirm-dialog'),body=at('#confirm-body'),submit=at('#confirm-submit'),grant=at('.runtime-detail [data-action="grant"]');
    const open=async(button=grant)=>{await button.click();await at('#confirm-dialog[open] #run-action-scope').waitFor();await settle();};
    const key=key=>page.keyboard.press(key),focus=()=>page.evaluate(()=>document.activeElement.id);
    const close=async()=>{await key('Escape');await at('#confirm-dialog[open]').waitFor({state:'detached'});await settle();};
    const proposals=at('#run-action-proposal-summary'),query=at('#run-args-query'),args=at('#run-action-args');
    const review=at('#run-action-review'),prepare=at('#run-action-prepare'),feedback=at('#run-action-feedback');
    const base=await page.evaluate(()=>state.detail);
    const posts=[];
    page.on('request',req=>{if(req.method()==='POST'&&req.url().includes('/api/runs/'))posts.push({path:new URL(req.url()).pathname,body:req.postDataJSON()});});
    const mark=()=>page.evaluate(()=>{window.testScope=document.getElementById('run-action-scope');});
    const same=()=>page.evaluate(()=>window.testScope===document.getElementById('run-action-scope'));
    const poll=async()=>{await page.waitForFunction(()=>!state.busy);await page.evaluate(()=>refresh());await settle();};
    const atTop=()=>body.evaluate(el=>el.scrollTop===0);
    const hitVisible=()=>page.evaluate(()=>{
      const pre=document.getElementById('run-action-args').getBoundingClientRect(),body=document.getElementById('confirm-body').getBoundingClientRect();
      const range=[...(CSS.highlights.get('run-argument-match')||[])][0];
      if(!range)return false;
      const rect=range.getBoundingClientRect();
      return rect.top>=Math.max(pre.top,body.top)-1&&rect.bottom<=Math.min(pre.bottom,body.bottom)+1;
    });
    const closed=async()=>{await page.waitForFunction(()=>!document.querySelector('#confirm-dialog[open]')&&!runActionContext);await settle();};
    await open();await capture('grant');
    check('首屏展示操作、项目、环境、来源版本、报告和风险，长要求默认折叠',
      await dialog.evaluate(d=>{
        const p=pendingRunWrite(state.detail.run),target=d.querySelector('.action-target').textContent;
        return d.innerText.includes('创建评估报告草稿')&&d.innerText.includes('高风险')&&
          d.innerText.includes(p.args.report.title)&&target.includes(p.args.project_id)&&target.includes(p.resource.environment)&&
          target.includes('来源版本')&&target.includes(p.args.source_version)&&
          d.querySelector('#run-action-proposal-summary').getBoundingClientRect().bottom<d.querySelector('.dialog-foot').getBoundingClientRect().top&&
          !d.querySelector('details[open]')&&!d.textContent.includes(state.detail.permissions.grant_token);
      })&&await atTop());
    await at('#run-action-report summary').focus();await key('Enter');await key('Tab');
    check('报告预览从待写入参数逐节读取，保留原文和限制说明',
      await at('.action-report-body').evaluate(el=>{
        const p=pendingRunWrite(state.detail.run).args.report;
        return el===document.activeElement&&Object.values(p.sections).every(value=>el.textContent.includes(value))&&p.limitations.every(value=>el.textContent.includes(value));
      }));
    await at('#run-action-report summary').click();await at('.action-goal summary').click();
    check('完整要求为纯文本，保留原有换行、特殊符号和独立滚动区',
      await at('#run-action-goal').evaluate(el=>el.textContent===state.detail.run.task.goal&&!el.children.length&&el.scrollHeight>el.clientHeight));
    await at('.action-goal summary').click();await proposals.focus();await key('Enter');await key('Tab');
    check('键盘可从工具参数摘要进入查找，原始参数保持完整',
      await focus()==='run-args-query'&&await args.evaluate(el=>el.textContent===JSON.stringify(pendingRunWrite(state.detail.run).args,null,2)));
    await query.fill('source_version');await settle();await capture('match');
    const count=at('#run-args-count');
    check('查找首次命中定位到参数内容',await count.innerText()==='1 / 2'&&await hitVisible());
    await key('Enter');await settle();
    check('回车前往下一条并滚动原文，焦点保留在查找框',await count.innerText()==='2 / 2'&&await hitVisible()&&await focus()==='run-args-query');
    await key('Shift+Enter');await settle();check('反向定位上一处',await count.innerText()==='1 / 2'&&await hitVisible());
    await query.fill('[未匹配.*');check('特殊字符按字面查找，无匹配时不跳到其他位置',await count.innerText()==='无匹配'&&await at('#run-args-prev').isDisabled()&&await at('#run-args-next').isDisabled());
    await query.fill('证据');await query.evaluate(el=>{el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));el.value='source_version';el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));});
    check('输入法选词期间查找不跳动',await count.innerText()!=='1 / 2');
    await query.evaluate(el=>{el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));});
    check('输入法确认文字不触发下一项或提交',await count.innerText()==='1 / 2'&&!posts.length);
    await key('Escape');check('首次 Esc 清空查找，仍留在原审查窗口',await dialog.isVisible()&&!await query.inputValue()&&await focus()==='run-args-query');
    await mark();await args.focus();await args.evaluate(el=>{el.scrollTop=118;document.getSelection().setBaseAndExtent(el.firstChild,72,el.firstChild,38);});
    await page.evaluate(()=>{state.fingerprint='';});await poll();
    check('后台刷新保留审查原文、滚动、焦点和反向选区',
      await same()&&await args.evaluate(el=>el.scrollTop===118&&el===document.activeElement&&document.getSelection().anchorOffset===72&&document.getSelection().focusOffset===38));
    await close();await closed();
    check('退出后清空对话内容与查找高亮，返回原操作且没有写请求',
      !posts.length&&await grant.evaluate(el=>el===document.activeElement)&&!await at('#run-action-scope').count()&&!await page.evaluate(()=>CSS.highlights.has('run-argument-match')));
    const cancel=at('.runtime-detail [data-action="cancel"]');
    await open(cancel);
    check('停止操作使用独立说明，不显示写入参数或上次滚动位置',
      await atTop()&&!await proposals.count()&&await submit.innerText()==='确认取消'&&await dialog.innerText().then(s=>s.includes('会保留')));
    await capture('cancel');await close();await closed();
    const measure=async(width,theme,scale,phase)=>{
      const row=await dialog.evaluate(el=>{
        const box=n=>n.getBoundingClientRect(),header=el.querySelector('.dialog-head'),foot=el.querySelector('.dialog-foot'),body=el.querySelector('#confirm-body');
        const clipped=[el,...el.querySelectorAll('#confirm-body,summary,button,.action-find,pre,.action-changes,.dialog-foot,.fact,#run-action-scope,#run-action-report,#run-action-goal,.action-report-body')].filter(n=>n.checkVisibility()&&n.scrollWidth>n.clientWidth+2).map(n=>[n.id||n.className,n.scrollWidth,n.clientWidth]);
        const small=[...el.querySelectorAll('summary,button,input')].filter(n=>n.checkVisibility()&&box(n).height<43).map(n=>n.id||n.tagName);
        const fonts=['#confirm-title','.action-target .fact','#run-action-args','#run-args-query','.confirm-copy'].map(s=>parseFloat(getComputedStyle(el.querySelector(s)).fontSize));
        const bodyHeight=box(body).height;
        return {clipped,small,fonts,bodyHeight,edges:box(header).top>=0&&box(foot).bottom<=innerHeight+1&&box(header).bottom<=box(body).top+1&&box(body).bottom<=box(foot).top+1};
      });
      geometry.push({width,theme,scale,phase,...row});
      const ok=row.edges&&!row.clipped.length&&!row.small.length&&row.bodyHeight>200&&row.fonts.every((n,i)=>n>=[22,14,13,15,16][i]*parseInt(scale)/100);
      if(!ok)console.error({width,theme,scale,phase,row});return ok;
    };
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale,width===1024&&scale==='200%'?600:768);await open();
      await at('.action-goal summary').click();await at('#run-action-report summary').click();
      await proposals.click();await query.fill('task_ref');await settle();
      if(width===1024&&theme==='light'&&scale==='200%')await capture('zoom');
      check(width+'px '+theme+' '+scale+' 参数命中可见、确认按钮可达，文字随字号放大',
        await measure(width,theme,scale,'grant')&&await hitVisible()&&await query.evaluate(el=>{
          const rect=el.getBoundingClientRect(),body=document.getElementById('confirm-body').getBoundingClientRect();
          return rect.top>=body.top&&rect.bottom<=body.bottom;
        }));
      await key('Escape');await close();await closed();
    }
    await sizes(1024,'dark','100%');
    // Simulate a dropped request followed by one failed read and a safe retry.
    const grantURL=url+'/api/runs/'+waiting+'/grant',detailURL=url+'/api/runs/'+waiting;
    const hold=async pattern=>{
      let started,resolve;
      const ready=new Promise(done=>started=done),pending=new Promise(done=>resolve=done);
      await page.route(pattern,async route=>{started();await pending;await route.abort('failed');},{times:1});
      return {ready,resolve};
    };
    const write=await hold(grantURL);
    await open();await proposals.click();await query.fill('task_ref');await mark();await submit.click();await write.ready;
    check('提交期间保持键盘焦点并拦截重复操作',
      await focus()==='confirm-submit'&&await submit.getAttribute('aria-busy')==='true'&&await submit.getAttribute('aria-disabled')==='true');
    await key('Enter');await submit.evaluate(el=>el.click());await delay(60);
    check('快速连点只发送一次当前提案',posts.length===1&&posts[0].body.proof===base.permissions.grant_token);
    write.resolve();await review.waitFor();await settle();
    check('提交回执不明时只能先核对，保留原参数，聚焦只读入口',
      await same()&&await focus()==='run-action-review'&&!await submit.isVisible()&&await submit.isDisabled()&&!await prepare.isVisible()&&await atTop()&&await query.inputValue()==='task_ref'&&await feedback.innerText().then(s=>s.includes('结果待确认')));
    await capture('recovery');
    const unavailable=async route=>{
      if(!await page.evaluate(()=>runActionContext?.busyKind==='review'))return route.continue();
      return route.fulfill({status:503,json:{error:'暂时无法读取'}});
    };
    await page.route(detailURL,unavailable);
    await review.click();await at('#run-action-feedback p').filter({hasText:'核对未完成'}).waitFor();await page.unroute(detailURL,unavailable);
    check('核对失败保留原文，可重试核对且不能采用旧结果',await same()&&!await prepare.isVisible()&&await review.isEnabled()&&posts.length===1);
    await review.click();await prepare.waitFor();await settle();
    check('核对成功也不会自动重新提交',await same()&&!await submit.isVisible()&&posts.length===1&&await feedback.innerText().then(s=>s.includes('已核对当前状态')));
    await prepare.click();await settle();
    check('明确重新审查后从顶部开始，清空上一次检索且仍未提交',
      !await same()&&await atTop()&&!await args.isVisible()&&await submit.isEnabled()&&await submit.isVisible()&&await query.inputValue()===''&&posts.length===1);
    await close();await closed();
    check('二次审查关闭仍返回原操作',await grant.evaluate(el=>el===document.activeElement));
    // Replay changed snapshots only to the test page. Never submit these proposals.
    const changed=structuredClone(base),different='内容已调整 <风险> & '+('风险检查'.repeat(20));
    const modify=(rec,title,version)=>{
      const p=rec.run.actions.find(a=>a.status==='PREPARED');
      p.args.report.title=title;
      p.args.report.sections.risks='按实际写入参数审查。'+title;
      p.args.report.risk_level='MEDIUM';
      p.args.source_version=version;p.args_hash='test.changed.details.'+version;
      rec.permissions.grant_token='test-only-'+version;
      if(rec.conversation)modify(rec.conversation.current,title,version);
    };
    modify(changed,different,2);
    const stub=route=>route.fulfill({json:changed});
    await sizes(1024,'light','200%',600);await open();await proposals.click();await query.fill('task_ref');await mark();
    const oldText=await args.textContent();
    await page.route(detailURL,stub);await poll();
    await review.waitFor();
    check('提案更新自动暂停，原文、焦点与当前匹配仍保留，未发起授权',
      !await submit.isVisible()&&await submit.isDisabled()&&await same()&&await focus()==='run-args-query'&&await hitVisible()&&await args.textContent()===oldText&&!await prepare.isVisible()&&posts.length===1);
    await review.click();await prepare.waitFor();await settle();await capture('changes');
    check('核对展示新旧版本、标题与摘要，用户主动选用前不替换原提案',
      await same()&&await args.textContent()===oldText&&await feedback.evaluate((el,title)=>el.textContent.includes(title)&&el.textContent.includes('来源版本')&&el.textContent.includes('参数摘要')&&!el.querySelector('风险'),different)&&
      await measure(1024,'light','200%','changes')&&await atTop()&&posts.length===1);
    modify(changed,'第三版报告',3);await poll();
    check('等待重新审查时再变化，过期的审查入口失效',!await prepare.isVisible()&&await same()&&!await submit.isVisible()&&!await feedback.innerText().then(s=>s.includes(different)));
    await review.click();await prepare.click();await settle();
    check('新审查显示待写入的原始版本和报告内容，与运行中已保存的报告分开',
      await atTop()&&await at('.action-report-head').innerText().then(t=>t.includes('第三版报告')&&t.includes('中风险'))&&
      await at('.action-report-body').textContent().then(t=>t.includes('按实际写入参数审查。第三版报告'))&&
      await args.evaluate(el=>JSON.parse(el.textContent).source_version===3)&&await submit.isVisible()&&posts.length===1);
    await close();await closed();
    await sizes(1280,'dark','100%');await open();
    const setPermission=(packet,authorized,request)=>{
      packet.permissions.authorized=authorized;packet.permissions.request=request;
      packet.grant={valid:authorized,expires_at:authorized?Math.floor(Date.now()/1000)+900:null};
      if(packet.conversation)setPermission(packet.conversation.current,authorized,request);
    };
    setPermission(changed,true,{state:'QUEUED'});await poll();await review.click();
    await at('#run-action-feedback p').filter({hasText:'排队'}).waitFor();
    check('已有排队请求保留查看状态入口，隐藏重复授权',!await submit.isVisible()&&!await prepare.isVisible()&&posts.length===1);
    await close();await closed();setPermission(changed,true,null);await poll();
    await at('#tab-actions').click();await open();
    check('详情、待写入操作和确认窗口均区分已授权与等待授权',
      await at('.run-summary-meta .pill').textContent()==='已授权，待继续'&&
      await at('#tab-content .action-card summary .pill').allTextContents().then(items=>items.includes('已授权，待继续')&&!items.includes('等待授权'))&&
      await at('#run-action-scope .action-context .pill').textContent()==='已授权，待继续');
    check('已有授权的恢复入口说明原有到期时间，不要求重新授权',await submit.innerText()==='确认继续'&&await dialog.innerText().then(s=>s.includes('到期时间不变')&&s.includes('授权到期')));
    await close();await closed();setPermission(changed,false,null);await poll();await open();
    const nextRun=structuredClone(changed.conversation?.current||changed);
    nextRun.run.run_id='run-next-reviewed-task';nextRun.run.task.goal='另一轮要求';
    changed.conversation={...changed.conversation,active_run_id:nextRun.run.run_id,current:nextRun};
    await poll();await review.waitFor();await review.click();
    await at('#run-action-feedback p').filter({hasText:'另一轮'}).waitFor();
    check('对话进入下一轮不会把授权改指向新任务',!await prepare.isVisible()&&!await submit.isVisible()&&posts.length===1);
    await close();await closed();await page.unroute(detailURL,stub);
    await page.evaluate(()=>navigate('runs'));await page.waitForFunction(()=>!state.selected&&!state.busy);await visit(waiting);
    await open();await mark();const oldRequest=await hold(grantURL);
    await submit.click();await oldRequest.ready;await close();await closed();
    await open(cancel);await mark();oldRequest.resolve();await delay(130);await settle();
    check('已关闭审查的迟到响应不会覆盖新窗口',await same()&&await submit.innerText()==='确认取消'&&!await feedback.isVisible()&&await submit.isEnabled());
    await page.evaluate(()=>navigate('workbench'));await closed();
    check('离开任务关闭审查，重置共享按钮和事件',!await dialog.isVisible()&&!await at('#run-action-controls').count()&&await submit.evaluate(el=>!el.onclick&&!el.disabled&&!el.hasAttribute('aria-busy')));
    await visit(waiting);
    // Submit only to this script's isolated mock server. Drop the first response after acceptance.
    const countPosts=(id,action)=>posts.filter(req=>req.path==='/api/runs/'+id+'/'+action).length;
    const initial=countPosts(waiting,'grant');
    let accepted=false;
    await page.route(grantURL,async route=>{
      const response=await route.fetch();
      accepted=response.ok();await route.abort('failed');
    },{times:1});
    await open();await mark();await submit.click();await review.waitFor();
    const written=await waitForRun(waiting,'SUCCEEDED');
    check('服务已接受而回执丢失，等待核对期间不重试写入',accepted&&await same()&&!await submit.isVisible()&&countPosts(waiting,'grant')===initial+1);
    await review.click();await feedback.locator('p').filter({hasText:'已结束'}).waitFor();await settle();
    check('回执丢失后核对终态，原操作只写入一份草稿且不可再授权',
      await same()&&!await prepare.isVisible()&&!await submit.isVisible()&&countPosts(waiting,'grant')===initial+1&&written.external.drafts.length===1&&
      written.external.calls['report.draft.create@1.0.0']===1&&written.events.filter(e=>e.kind==='task.permission_accepted').length===1);
    check('已完成的核对结果显示实际草稿编号，明确区分下方原文，省去空白比较行',
      (await feedback.innerText()).includes(written.run.draft.id)&&!await feedback.locator('.action-changes').count()&&await at('#run-action-original').isVisible());
    check('核对结果不再显示已过期的等待授权状态和提交指引',
      await at('#confirm-title').innerText()==='核对运行状态'&&await at('#run-action-scope .action-target').isVisible()&&
      !await at('#run-action-scope .action-context .pill').isVisible()&&!await at('#run-action-scope .confirm-copy').isVisible());
    await capture('accepted');await close();await closed();
    const create=async(goal,start,grant)=>page.evaluate(async data=>(await api('/api/runs',{...data,runtime:'mock',budget:{max_wall_seconds:600}})).run.run_id,{goal,start,grant});
    const approved=await create('核查默认授权与撤销',false,true);
    await visit(approved);
    const revoke=at('#run-detail [data-action="revoke"]');await open(revoke);
    check('撤销确认显示原授权有效期和范围，保留已开始的操作',
      await dialog.evaluate(el=>el.innerText.includes(time(runActionDetail().grant.expires_at,true))&&el.innerText.includes('已有草稿会保留'))&&await submit.innerText()==='撤销授权');
    await capture('revoke');await submit.click();await closed();
    check('成功撤销后更新运行状态并清理确认窗口',countPosts(approved,'revoke')===1&&await page.evaluate(async id=>!(await api('/api/runs/'+id)).grant.valid,approved)&&!await revoke.count());
    check('撤销后恢复到可用任务入口，刷新未重新打开窗口',await page.evaluate(()=>document.getElementById('run-detail').contains(document.activeElement)&&!document.querySelector('dialog[open]')));
    const stop=await create('待停止的变更评估',true,false);
    await waitForRun(stop,'WAITING_AUTH');await visit(stop);
    await open(cancel);await submit.click();await closed();const stopped=await waitForRun(stop,'CANCELLED');
    check('取消仅针对原任务并保留已有报告',countPosts(stop,'cancel')===1&&stopped.run.report&&!stopped.external.drafts.length);
    // The CLI can approve a pending write without dispatching the run.
    const paused=await create('核对另一入口授予的写入权限',true,false);
    await waitForRun(paused,'WAITING_AUTH');await visit(paused);await open();
    execFileSync(python,[...cli,'grant',paused],{cwd:root,timeout:10000});
    await poll();await review.waitFor();
    check('其他入口已授权时暂停旧确认，核对前不提交',!await submit.isVisible()&&countPosts(paused,'grant')===0);
    await review.click();await prepare.waitFor();
    const before=await waitForRun(paused,'WAITING_AUTH');
    await prepare.click();await submit.waitFor();
    check('核对已有授权后只提供继续执行',before.permissions.authorized&&before.grant.valid&&await submit.innerText()==='确认继续'&&countPosts(paused,'grant')===0);
    await submit.click();await closed();
    const resumed=await waitForRun(paused,'SUCCEEDED');
    check('沿用原授权执行一次，授权到期时间不变',resumed.grant.expires_at===before.grant.expires_at&&resumed.external.drafts.length===1&&countPosts(paused,'grant')===1);
    const last=await create('核查正常授权后返回运行结果',true,false);
    await waitForRun(last,'WAITING_AUTH');await visit(last);await open();await submit.click();await closed();
    const finished=await waitForRun(last,'SUCCEEDED');await poll();
    check('正常授权只提交一次，返回同一任务的已完成状态',finished.external.drafts.length===1&&countPosts(last,'grant')===1&&await page.evaluate(id=>state.selected===id&&runActionDetail().run.status==='SUCCEEDED',last));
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
