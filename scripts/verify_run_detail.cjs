/* Run detail in a disposable workspace using only the mock runtime. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-run-detail-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-run-detail', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
      await page.waitForFunction(id=>!state.busy&&state.selected===id&&state.detail?.run?.run_id===id&&document.querySelector('.runtime-detail'),id);
      await settle();
    };
    await visit(waiting);
    await at('.runtime-detail [data-action="grant"]').waitFor();await settle();
    await capture('waiting');
    const key=key=>page.keyboard.press(key),focus=()=>page.evaluate(()=>document.activeElement.id);
    const redraw=async()=>{await page.evaluate(()=>render());await settle();};
    const mutations=[];
    page.on('request',req=>{if(req.method()!=='GET'&&req.url().includes('/api/runs/'+waiting))mutations.push(req.url());});
    const grant=at('.runtime-detail [data-action="grant"]');
    check('长任务首屏保留等待授权状态、具体工具和核对入口',
      await grant.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight&&el.closest('.notice').textContent.includes('创建评估报告草稿'))&&
      await at('.detail-title h2').evaluate(el=>el.textContent.length<45&&!el.children.length)&&await at('#tab-actions.active').count()===1);
    check('从工作台进入后可返回工作台，原始事件不在主页面重复渲染',
      await at('#run-detail-back').getAttribute('href')==='#/workbench'&&!await at('.runtime-detail .runtime-audit-events').count());
    check('只有待授权的具体工具显示等待授权',await at('.action-card .pill').allInnerTexts().then(text=>text.join('|')==='已核验|已核验|等待授权'));
    await at('#run-goal-summary').focus();await key('Enter');await key('Tab');
    const selectText=async selector=>{
      const el=at(selector);
      const before=await el.evaluate(el=>{
        el.focus();document.getSelection().setBaseAndExtent(el.firstChild,17,el.firstChild,6);el.scrollTop=72;
        return [el.id,el.scrollTop,document.getSelection().toString()];
      });
      await redraw();
      return before[1]>0&&await el.evaluate((el,[id,top,text])=>document.activeElement===el&&el.id===id&&el.scrollTop===top&&document.getSelection().toString()===text&&document.getSelection().anchorOffset===17,before);
    };
    check('任务要求支持键盘展开并保留字面符号、滚动和反向选区',
      await focus()==='run-full-goal'&&await at('#run-full-goal').evaluate(el=>el.textContent===state.detail.run.task.goal&&el.children.length===0)&&await selectText('#run-full-goal'));
    await at('#run-goal-summary').click();
    await grant.click();await at('#confirm-dialog[open]').waitFor();await at('#run-action-proposal-summary').click();
    check('确认窗口展示实际写入参数，打开时尚未执行',await at('#run-action-args').evaluate(el=>!!JSON.parse(el.textContent)&&state.detail.run.status==='WAITING_AUTH')&&!mutations.length);
    await redraw();await key('Escape');await at('#confirm-dialog[open]').waitFor({state:'detached'});await settle();
    check('取消确认并返回同一授权入口',await grant.evaluate(el=>el===document.activeElement)&&!mutations.length);
    await at('#tab-actions').focus();await key('ArrowLeft');await page.evaluate(()=>refresh());await settle();
    check('方向键切换后刷新仍停留在来源页签，未检查与失败分别展示',
      await focus()==='tab-evidence'&&await at('#tab-evidence.active').count()===1&&await at('.check-row.pass').count()===2&&await at('.check-row.fail').count()===0&&await at('.check-row:not(.pass)').count()===1);
    await key('End');check('End 进入最后的工具操作页签',await focus()==='tab-actions');
    await key('ArrowRight');check('最后一项向右回到运行过程',await focus()==='tab-trace');
    await key('Tab');check('从页签直接进入当前内容',await focus()==='tab-content');
    await at('#tab-report').click();
    check('已有报告可以阅读和下载，尚未执行写入，检查进度准确',
      await at('#run-report-checks').innerText().then(s=>s.includes('2/3')&&s.includes('1 项未检查'))&&await grant.isVisible()&&await at('.run-report-download a').isVisible());
    await at('#run-report-checks').click();
    check('从结果跳到检查依据并保留焦点',await focus()==='tab-evidence'&&await at('#tab-evidence.active').count()===1);
    await key('Home');await settle();
    check('使用 Home 进入运行过程，不把等待授权表示为运行中',await focus()==='tab-trace'&&!await at('.runtime-live').count());
    const link=at('.runtime-detail [data-run-event]').last(),seq=await link.getAttribute('data-run-event');
    await link.click();await at('#audit-events [data-seq="'+seq+'"] details[open]').waitFor();
    check('过程序号打开同一事件并定位到原始记录',await at('#audit-events [data-seq="'+seq+'"] summary').evaluate(el=>el===document.activeElement)&&await at('#run-inspector-title').innerText()==='完整运行记录');
    await redraw();await key('Escape');await settle();
    check('后台重绘后关闭弹窗，焦点回到相同动态',await focus()==='detail-event-'+seq);
    await at('#run-detail-audit').click();await at('#audit-query').waitFor();await settle();
    check('完整记录直接聚焦查找，包含全部事件',await focus()==='audit-query'&&await at('#audit-events li').count()===await page.evaluate(()=>state.detail.events.length));
    await at('#audit-query').fill('run.waiting_auth');await key('Enter');await settle();
    check('按事件类型搜索并进入授权记录',await at('#audit-events li:not([hidden]) details[open]').count()===1);
    await capture('audit');await at('#run-inspector-close').click();await settle();
    check('关闭查看器回到完整记录入口，未发出授权或取消请求',await focus()==='run-detail-audit'&&!mutations.length);
    await at('#tab-actions').click();await at('.action-card summary').last().click();await settle();
    check('展开操作参数后，后台刷新保留焦点与滚动',await selectText('.action-card[open] pre'));
    await at('#run-configuration-summary').click();await at('#run-more-records-summary').click();await redraw();
    check('配置包含冻结版本和运行编号，所有导出均绑定当前空间与任务',
      await at('.run-configuration[open]').evaluate(el=>el.textContent.includes(state.selected)&&el.textContent.includes('配置版本'))&&
      await at('.run-more-records[open] a').evaluateAll(links=>links.length===4&&links.every(el=>el.hasAttribute('download')&&new URL(el.href).searchParams.get('workspace_id')===state.workspaceId&&el.pathname==='/api/runs/'+state.selected+'/download')));
    check('当前运行的所有原生下载都核对启动标识，地址不包含会话令牌',
      await at('.run-more-records[open] a').evaluateAll(links=>links.length===4&&links.every(link=>
        new URL(link.href).searchParams.get('generation')===state.meta.stream_generation&&!link.href.includes(state.meta.csrf_token))));
    const oldLink=new URL(await at('.run-more-records[open] a').first().evaluate(link=>link.href));
    oldLink.searchParams.set('generation','retired');
    const blocked=await page.context().request.get(oldLink.href);
    check('存在对应运行时仍拒绝旧服务下载链接',blocked.status()===403&&!blocked.headers()['content-disposition']);
    const measure=async(view,width,theme,scale)=>{
      const row=await page.evaluate(()=>{
        const root=document.querySelector('#run-detail.runtime-detail');
        const clipped=[root,...root.querySelectorAll('summary,.run-detail-tools,.tabs,button,a,.tab-content,.check-row,pre,.action-card,.run-action-label,.run-summary-meta,.report-head,.report-section,.toolbar,.run-permission-notice,.detail-controls,.detail-title,.runtime-entry,.fact,.run-review')].filter(el=>el.checkVisibility()&&el.clientWidth>0&&el.scrollWidth>el.clientWidth+2).map(el=>[el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]);
        const small=[...root.querySelectorAll('button,summary,a')].filter(el=>el.checkVisibility()&&el.getBoundingClientRect().height<43).map(el=>el.id);
        const tabs=[...root.querySelectorAll('[role=tab]')],selected=tabs.filter(el=>el.tabIndex===0&&el.getAttribute('aria-selected')==='true');
        const duplicates=[...root.querySelectorAll('[id]')].filter(el=>document.querySelectorAll('#'+CSS.escape(el.id)).length>1).map(el=>el.id);
        const type=['.detail-title h2','.tab','.run-summary-meta'].map(s=>parseFloat(getComputedStyle(root.querySelector(s)).fontSize));
        return {clipped,small,duplicates,type,overflow:document.documentElement.scrollWidth-innerWidth,tabs:tabs.length===4&&selected.length===1&&root.querySelector('[role=tabpanel]').getAttribute('aria-labelledby')===selected[0].id};
      });
      geometry.push({view,width,theme,scale,...row});
      if(row.clipped.length||row.small.length||row.duplicates.length||row.overflow>1||!row.tabs)console.error(view,width,theme,scale,JSON.stringify(row));
      const factor=parseInt(scale)/100;
      return !row.clipped.length&&!row.small.length&&!row.duplicates.length&&row.overflow<=1&&row.tabs&&row.type.every((v,i)=>v>=[20,15,13][i]*factor);
    };
    const layouts=async(view)=>{
      for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await sizes(width,theme,scale,width===1024&&scale==='200%'?600:768);
        check(view+' '+width+'px '+theme+' '+scale+' 字号、按钮、页签和内容宽度',await measure(view,width,theme,scale));
        if(width===1024&&theme==='light'&&scale==='200%'){
          await at('#tab-content').evaluate(el=>el.scrollIntoView({block:'start'}));await capture(view+'-zoom');
        }
      }
    };
    await layouts('actions');
    await at('#run-more-records-summary').click();await at('#run-configuration-summary').click();
    await sizes(1024,'light','200%',600);
    await at('#tab-evidence').click();await at('.evidence-card summary').first().click();
    check('放大字号下验收依据可阅读',await measure('evidence',1024,'light','200%'));
    await at('#tab-report').click();await at('#run-report-checks').click();await settle();
    check('短窗口大字号下从结果进入验收，所选页签不被顶部遮挡',await at('#tab-evidence').evaluate(el=>el===document.activeElement&&el.getBoundingClientRect().top>=parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)-2&&el.getBoundingClientRect().bottom<=innerHeight));
    await at('#tab-trace').click();check('放大字号下过程记录可阅读',await measure('trace',1024,'light','200%'));
    await sizes(1280,'light','100%');await at('#tab-actions').click();await capture('wide');
    await at('#run-detail-back').click();await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
    check('返回工作台，未改变等待授权的任务',!mutations.length&&await page.evaluate(async id=>(await api('/api/runs/'+id)).run.status==='WAITING_AUTH',waiting));
    // Replay a real completed mock run as an older record without a conversation.
    const done=await page.evaluate(async()=>(await api('/api/runs',{goal:'评估本次版本变更的风险与回滚方案',runtime:'mock',start:true,grant:true,budget:{max_wall_seconds:600}})).run.run_id);
    const fixture=await waitForRun(done,'SUCCEEDED');
    fixture.conversation=null;
    await page.route('**/api/runs/'+done+'*',route=>route.fulfill({json:fixture}));
    await visit(done,'runs');
    await page.waitForFunction(()=>state.detail?.run.status==='SUCCEEDED'&&!state.detail?.job?.active&&document.querySelector('#tab-report.active'));
    await settle();await capture('report');
    check('独立历史记录默认展示已完成结果、验收状态、风险及历史返回入口',
      await at('#run-detail-back').getAttribute('href')==='#/runs'&&await at('#run-report-checks').innerText().then(t=>t.includes('3/3'))&&await at('.report-head .pill').innerText()==='高风险'&&!await at('.runtime-detail [data-action="grant"]').count());
    const [download]=await Promise.all([page.waitForEvent('download'),at('.run-report-download a').click()]);
    check('Markdown 下载使用原始任务结果',download.suggestedFilename().endsWith('.md')&&(await fs.readFile(await download.path(),'utf8')).includes(fixture.run.report.title));
    await at('.evidence-card summary').last().click();
    await layouts('report');
    // Simulate transitions and a large event history without changing any saved task.
    const replay=async(status)=>{
      await page.evaluate(()=>navigate('runs'));
      await page.waitForFunction(()=>!state.selected&&!state.busy&&state.view==='runs');await settle();
      fixture.run.status=status;
      fixture.job={...fixture.job,active:status==='RUNNING'};
      fixture.run.version++;
      await visit(done,'runs');
      await page.waitForFunction(status=>state.detail?.run.status===status,status);
    };
    await sizes(1024,'dark','100%');
    const base=fixture.events.at(-1);
    fixture.run.report=null;fixture.run.checks={};fixture.run.actions=[];
    fixture.events=Array.from({length:94},(_,i)=>({seq:i+1,time:base.time+i,kind:'model.progress',data:{kind:'message',text:'第 '+(i+1)+' 条进展 <record> & '+('abc'.repeat(i===90?240:1))}}));
    await replay('RUNNING');
    check('执行中只显示最近 80 条动态，已折叠动态仍可按序号查看',
      await at('.runtime-live').isVisible()&&await at('.runtime-detail .runtime-entry:visible').count()===80&&await at('.runtime-detail .runtime-entry').count()===94);
    await at('.runtime-earlier summary').click();await at('#detail-event-4').click();
    const inspector=at('#task-chat-run-dialog');
    await at('#audit-events [data-seq="4"] details[open]').waitFor();
    check('独立历史任务没有对话，也能读取最早的原始内容',await at('#audit-events [data-seq="4"] pre').evaluate(el=>el.textContent.includes('<record>')&&!el.children.length));
    await redraw();await key('Escape');await settle();
    check('折叠区内原入口与键盘焦点恢复',await focus()==='detail-event-4'&&await at('.runtime-earlier[open]').count()===1);
    await at('#tab-actions').click();check('暂无工具时入口仍可访问，显示空状态',await at('#tab-content .empty').isVisible());
    await at('#tab-trace').click();await sizes(1024,'dark','200%',600);
    check('连续长文本按可用宽度换行',await measure('live',1024,'dark','200%'));
    fixture.run.actions=[{logical_id:'pending-1',status:'UNKNOWN',tool_ref:'tool.long.'+'A'.repeat(180),args:{idempotency_key:'review-42'}}];
    fixture.run.last_error='尚未取得回执';fixture.run.checks={'report-sections':{passed:false}};
    fixture.events.push({seq:95,time:base.time+95,kind:'run.needs_review',data:{reason:fixture.run.last_error}});
    await replay('NEEDS_REVIEW');
    check('需人工核对时显示核对摘要，无运行中或可授权提示',await at('.run-review').isVisible()&&!await at('.runtime-live').count()&&!await grant.count()&&await measure('review',1024,'dark','200%'));
    await sizes(1280,'light','100%');await at('.runtime-detail .run-review>details>summary').click();
    await at('#run-detail-audit').click();await at('#audit-query').waitFor();
    await at('#run-inspector-nav-review').click();await redraw();
    check('主页面和窗口的核对内容互不干扰、标识唯一',await page.evaluate(()=>{
      const panels=[...document.querySelectorAll('.run-review')],ids=[...document.querySelectorAll('[id]')].map(el=>el.id);
      return panels.length===2&&panels[0].dataset.reviewScope!==panels[1].dataset.reviewScope&&panels.every(el=>el.querySelector('textarea').value.includes('review-42'))&&ids.length===new Set(ids).size;
    }));
    await inspector.locator('.run-review>details>summary').click();await inspector.locator('[data-run-review-select]').click();
    check('手动选择仅定位窗口内的核对摘要',await inspector.locator('textarea').evaluate(el=>el===document.activeElement&&el.selectionEnd===el.value.length));
    await key('Escape');await settle();
    await at('.runtime-detail [data-run-review-select]').click();
    check('关闭窗口后仍可选取主页面的核对摘要',await at('.runtime-detail .run-review textarea').evaluate(el=>el===document.activeElement&&el.selectionEnd===el.value.length));
    await at('#tab-report').click();check('已终止且没有报告时明确说明结果缺失',(await at('#tab-content').innerText()).includes('没有生成结果'));
    await at('#tab-actions').click();await sizes(1024,'light','200%');
    check('长工具标识和状态在放大字号后完整可见',await measure('long-tool',1024,'light','200%'));
    const summary=at('.action-card[data-key="action-pending-1"] summary');
    await summary.focus();
    // Feed the change through the same route that background refresh reads.
    // An in-memory-only insertion can disappear on the next poll.
    fixture.run.actions.unshift({logical_id:'preceding',tool_ref:'earlier',status:'VERIFIED'});
    fixture.run.version++;
    await page.evaluate(()=>refresh());
    await page.waitForFunction(()=>!state.busy&&document.querySelectorAll('#tab-content .action-card').length===2);
    check('追加其他操作后焦点跟随原操作标识',await summary.evaluate(el=>el===document.activeElement&&
      el===document.querySelectorAll('#tab-content .action-card summary')[1]&&el.textContent.includes('tool.long.')));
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
