/* Read-only library records in disposable local data; no external model or service. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'library-inspection-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-library-inspection', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [];
  const check = (name, condition) => { if(!condition)console.error('Last geometry: '+JSON.stringify(geometry.at(-1)));assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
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
    await page.evaluate(async()=>{
      const content=Array.from({length:110},(_,i)=>'第 '+(i+1)+' 段：项目材料需要逐项核对，保留负责人、来源及完整的审阅依据。 <reference>\n'+('正文示例与可追溯结论。'.repeat(4))).join('\n\n');
      const body={kind:'KNOWLEDGE',title:'跨团队项目交付、材料核对与异常处理说明——'+('长期维护说明'.repeat(16)),content:{text:content},source_uri:'https://example.invalid/evidence/'+('long-source/'.repeat(20)),source_version:'2026.11-evidence-review',visibility:'PROJECT',effective_at:Date.now()/1000-3600,effective_until:Date.now()/1000+86400*365};
      let a=await api('/api/knowledge/assets',body);await api('/api/knowledge/assets/'+a.ref+'/review',{});window.auditFirst=await api('/api/knowledge/assets/'+a.ref+'/publish',{});
      window.auditAsset=await api('/api/knowledge/assets',{...body,id:a.id,supersedes:a.ref,content:{text:content+'\n第二版说明。'}});let current=auditAsset;
      for(let i=3;i<=8;i++)current=await api('/api/knowledge/assets',{...body,id:current.id,supersedes:current.ref,title:body.title+' · 第 '+i+' 版',content:{text:content+'\n第 '+i+' 版补充。'},source_version:String(i)});window.auditLatest=current;
      window.auditPreference=await api('/api/knowledge/assets',{...body,kind:'PREFERENCE',title:'完整结构化偏好',visibility:'PRIVATE',content:{language:'zh',report_style:'concise'}});
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');window.auditAgent=await api('/api/agents',{name:'记录验证助理',description:'整理本地材料。',runtime:'mock',model:'',options:{},prompt:'核对材料并给出清晰结论。',skills:[],mcp_servers:[],revision:0,definition});
      window.auditRun=(await api('/api/tasks',{goal:'整理本地项目进展与交付检查项。',agent_id:auditAgent.id,agent_revision:auditAgent.revision,request_id:crypto.randomUUID(),clear_draft:false})).run.run_id;navigate('library');
    });
    await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library);
    // Poll resolved API values; an async waitForFunction predicate is immediately truthy.
    for(let attempt=0;;attempt++){
      if(await page.evaluate(async()=>{try{return (await api('/api/learning/run/'+auditRun)).experience_allowed;}catch{return false;}}))break;
      if(attempt>=300)throw Error('Timed out waiting for a completed learning source');
      await delay(100);
    }
    await page.evaluate(async()=>{
      const proposal=await api('/api/learning-proposals',{request_id:'record-review-'+crypto.randomUUID(),purpose:'retrospective',run_id:auditRun,agent_id:auditAgent.id,agent_revision:auditAgent.revision,instruction:'提炼便于复用的交付检查经验。'}),item=proposal.output.items.find(i=>i.kind==='EXPERIENCE');
      window.auditExperience=(await api('/api/learning-proposals/'+proposal.id+'/deposit',{revision:proposal.revision,item_ids:[item.id]})).receipt.assets[0];window.auditEvaluations=[];
      for(let i=0;i<2;i++)auditEvaluations.push(await api('/api/experiences/'+auditExperience.ref+'/evaluate',{}));await loadLibrary();render();
    });
    const data=await page.evaluate(()=>({original:auditAsset,first:auditFirst,latest:auditLatest,preference:auditPreference,experience:auditExperience,evaluations:auditEvaluations}));
    const card=ref=>page.locator('[id="library-asset-'+ref+'"]'),dialog=page.locator('#library-record-dialog'),reading=page.locator('#library-record-reading'),select=page.locator('#library-record-select');
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const ready=async()=>{await page.waitForFunction(()=>libraryInspection?.dialog.open&&!libraryInspection.busy);await settled();};
    const open=async(ref,kind='history')=>{const c=card(ref);await c.evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));await c.locator('.resource-actions-more').evaluate(e=>e.open=true);await settled();await c.locator(kind==='history'?'[data-asset-history]':'[data-experience-evaluation]').click();};
    const close=async()=>{await page.locator('#library-record-close').click();await page.waitForFunction(()=>!libraryInspection);await settled();};
    const choose=async ref=>{await select.selectOption(ref,{force:true});await settled();};
    const historyPath='/api/knowledge/assets/'+encodeURIComponent(data.original.ref)+'/history';
    const failRead=()=>page.route(u=>u.pathname===historyPath,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：版本记录暂时不可读'})}),{times:1});
    const gateRead=async(pathname=historyPath)=>{let release,arrive,finish;const gate=new Promise(r=>release=r),arrived=new Promise(r=>arrive=r),finished=new Promise(r=>finish=r);await page.route(u=>u.pathname===pathname,async route=>{const response=await route.fetch();arrive();await gate;await route.fulfill({response});finish();},{times:1});return {arrived,release:async()=>{release();await finished;await settled();}};};
    const writes=[],historyReads=[];page.on('request',r=>{const pathname=new URL(r.url()).pathname;if(r.method()==='POST')writes.push(pathname);if(pathname===historyPath)historyReads.push(pathname);});
    const firstGate=await gateRead();await open(data.original.ref);await firstGate.arrived;
    check('点击即打开读取窗口并保持关闭按钮可用',await dialog.evaluate(e=>e.open)&&await page.locator('#library-record-notice').innerText().then(t=>t.includes('正在读取'))&&await page.locator('#library-record-close').isEnabled());
    await firstGate.release();await ready();
    check('从旧版本打开直接显示其原文和版本，不跳到最新版',await select.inputValue()===data.original.ref&&await reading.innerText()===data.original.content.text&&await select.locator('option').count()===8&&await reading.locator('reference').count()===0);
    check('首次读取完成后正文获得键盘焦点',await reading.evaluate(e=>e===document.activeElement));
    await page.locator('#library-record-meta>summary').click();
    check('完整标题、来源地址和来源版本可以直接核对',await page.locator('.library-record-full-title').innerText()===data.original.title&&await page.locator('#library-record-metadata').innerText().then(t=>t.includes(data.original.source_uri)&&t.includes(data.original.source_version)));
    await page.locator('#library-record-metadata').evaluate(e=>e.scrollTop=120);await reading.focus();await reading.evaluate(e=>{document.getSelection().setBaseAndExtent(e.firstChild,180,e.firstChild,120);e.scrollTop=1100;});
    const position=await reading.evaluate(e=>({top:e.scrollTop,selection:document.getSelection().toString(),metaTop:document.getElementById('library-record-metadata').scrollTop}));
    await page.locator('#library-record-tab-content').focus();await page.keyboard.press('ArrowRight');await settled();
    check('正文与审计支持方向键和正确的页签语义',await page.locator('#library-record-tab-audit').evaluate(e=>e===document.activeElement&&e.getAttribute('aria-selected')==='true'&&e.tabIndex===0)&&await reading.isVisible()===false);
    check('审计准确标记所选版本并只列其生命周期',await page.locator('#library-record-version-2').getAttribute('aria-current')==='true'&&await page.locator('.library-event-list li').count()===1&&await page.locator('#library-record-audit-list').innerText().then(t=>t.includes('v2 的生命周期事件')));
    check('当前版本事件显示在全部版本清单之前',await page.locator('#library-record-audit-list h3').first().innerText()==='v2 的生命周期事件');
    await page.locator('#library-record-raw').evaluate(e=>e.open=true);await page.locator('#library-record-json').evaluate(e=>e.scrollTop=700);await page.locator('#library-record-audit').evaluate(e=>e.scrollTop=900);
    const auditPosition=await page.evaluate(()=>({top:$('#library-record-audit').scrollTop,raw:$('#library-record-json').scrollTop}));
    await page.locator('#library-record-tab-audit').focus();await page.keyboard.press('Home');await settled();
    check('切换阅读区域保留正文选区方向和滚动位置',await reading.evaluate((e,p)=>e.scrollTop===p.top&&document.getSelection().toString()===p.selection&&document.getSelection().anchorOffset===180,position));
    check('来源展开与独立滚动位置保持不变',await page.locator('#library-record-meta').evaluate(e=>e.open)&&await page.locator('#library-record-metadata').evaluate((e,p)=>e.scrollTop===p.metaTop,position));
    await page.locator('#library-record-tab-audit').click();await settled();
    check('审计和原始 JSON 保留各自的阅读位置',await page.evaluate(p=>$('#library-record-raw').open&&$('#library-record-audit').scrollTop===p.top&&$('#library-record-json').scrollTop===p.raw,auditPosition));
    await page.locator('#library-record-version-1').click();await settled();
    check('点击版本记录打开发布版原文并移到正文',await reading.innerText()===data.first.content.text&&await reading.evaluate(e=>e===document.activeElement)&&await select.inputValue()===data.first.ref);
    await choose(data.latest.ref);check('版本选择能直接查看最新草稿的完整内容',await reading.innerText()===data.latest.content.text&&await page.locator('#library-record-name').innerText()===data.latest.title);
    await page.locator('#library-record-select-picker').focus();await page.keyboard.press('End');await page.keyboard.press('Enter');await settled();check('版本下拉框可用键盘定位最早版本',await select.inputValue()===data.first.ref&&await page.locator('#library-record-select-picker').evaluate(e=>e===document.activeElement));
    await choose(data.original.ref);
    check('切回原版本恢复其独立的正文阅读状态',await reading.evaluate((e,p)=>e.scrollTop===p.top&&document.getSelection().toString()===p.selection&&document.getSelection().anchorOffset===180,position));
    await page.locator('#library-record-refresh').click();await ready();
    check('重新读取相同记录保留选区、位置和展开状态',await reading.evaluate((e,p)=>e.scrollTop===p.top&&document.getSelection().toString()===p.selection,position)&&await page.locator('#library-record-meta').evaluate(e=>e.open));
    check('重新读取完成后保留可见的操作焦点',await page.locator('#library-record-refresh').evaluate(e=>e===document.activeElement));
    await failRead();await page.locator('#library-record-refresh').click();await ready();
    check('刷新失败保留已读原文和明确的原位重试',await reading.innerText()===data.original.content.text&&await page.locator('#library-record-notice').innerText().then(t=>t.includes('上次读取')&&t.includes('暂时不可读'))&&await page.locator('#library-record-refresh').innerText()==='重试读取');
    await page.locator('#library-record-refresh').click();await ready();check('读取重试成功恢复记录且不发生写入',await page.locator('#library-record-notice').isHidden()&&await select.inputValue()===data.original.ref&&writes.length===0);
    await page.evaluate(()=>{document.getSelection().removeAllRanges();$('#library-record-meta').open=false;});await reading.focus();await page.keyboard.press('End');await page.waitForFunction(()=>{const e=$('#library-record-reading');return e.scrollTop>e.scrollHeight-e.clientHeight-3;});
    check('长原文可用键盘滚动到最后一行',await reading.evaluate(e=>e.scrollTop>e.scrollHeight-e.clientHeight-3));
    for(const theme of ['light','dark'])for(const scale of [100,200])for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});await page.evaluate(([t,s])=>{document.documentElement.dataset.theme=t;document.documentElement.style.fontSize=s+'%';$('#library-record-reading').scrollTop=0;},[theme,scale]);await settled();
      const g=await page.evaluate(()=>{const d=$('#library-record-dialog'),r=$('#library-record-reading'),h=$('#library-record-title'),f=$('#library-record-dialog .dialog-foot'),select=$('#library-record-select-picker'),rect=e=>e.getBoundingClientRect().toJSON();return {dialog:rect(d),reading:rect(r),footer:rect(f),heading:rect(h),overflow:d.scrollWidth-d.clientWidth,outerScroll:d.scrollHeight-d.clientHeight,root:parseFloat(getComputedStyle(document.documentElement).fontSize),bodyFont:parseFloat(getComputedStyle(r).fontSize),select:rect(select),actions:[...d.querySelectorAll('.dialog-foot button,[role=tab]')].map(e=>({rect:rect(e),font:parseFloat(getComputedStyle(e).fontSize)}))};});geometry.push({theme,scale,width,...g});
      check(`${theme} ${width}px / ${scale}%：正文、版本选择与固定底栏完整可见`,g.overflow<=1&&g.outerScroll<=1&&g.reading.height>=200&&g.reading.bottom<=g.footer.top+1&&g.footer.bottom<=768&&g.heading.height<g.root*3&&g.bodyFont>=g.root&&g.select.height>=44&&g.actions.every(a=>a.rect.height>=44&&a.font>=g.root*.8));
      if(width===1024&&scale===200)await page.screenshot({path:path.join(output,'history-'+theme+'.png')});
      await page.locator('#library-record-tab-audit').click();await settled();const auditGeometry=await page.locator('#library-record-audit').evaluate(e=>({height:e.clientHeight,overflow:e.scrollWidth-e.clientWidth,bottom:e.getBoundingClientRect().bottom,footer:document.querySelector('#library-record-dialog .dialog-foot').getBoundingClientRect().top}));
      check(`${theme} ${width}px / ${scale}%：审计记录在独立阅读区内滚动`,auditGeometry.height>=200&&auditGeometry.overflow<=1&&auditGeometry.bottom<=auditGeometry.footer+1);
      if(width===1024&&scale===200){await page.locator('#library-record-audit').evaluate(e=>e.scrollTop=0);await page.screenshot({path:path.join(output,'audit-'+theme+'.png')});}
      await page.locator('#library-record-tab-content').click();await settled();
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();
    const refreshGate=await gateRead(),readCount=historyReads.length;await page.locator('#library-record-refresh').click();await refreshGate.arrived;await page.keyboard.press('Enter');await settled();
    check('读取等待保留按钮焦点并阻止重复请求',await page.locator('#library-record-refresh').evaluate(e=>e===document.activeElement&&e.getAttribute('aria-disabled')==='true')&&historyReads.length===readCount+1);
    await choose(data.first.ref);await page.locator('#library-record-meta>summary').focus();await refreshGate.release();await ready();
    check('慢刷新保留后来选择的版本和字段焦点',await select.inputValue()===data.first.ref&&await reading.innerText()===data.first.content.text&&await page.locator('#library-record-meta>summary').evaluate(e=>e===document.activeElement));
    await page.evaluate(()=>render());await settled();await close();await page.waitForFunction(ref=>document.activeElement.id===assetControlId(ref,'history'),data.original.ref);
    check('目录重绘后关闭仍回到原版本的查看入口',await page.evaluate(ref=>document.activeElement.id===assetControlId(ref,'history'),data.original.ref));
    await failRead();await open(data.original.ref);await ready();
    check('初次读取失败在独立窗口显示错误且不会泄漏上次正文',await page.locator('#library-record-notice').innerText().then(t=>t.includes('读取未完成'))&&await reading.isHidden());
    await page.locator('#library-record-refresh').click();await ready();check('初次读取失败可以原位重试所选版本',await select.inputValue()===data.original.ref&&await reading.innerText()===data.original.content.text);await close();
    const staleGate=await gateRead();await open(data.original.ref);await staleGate.arrived;await close();await open(data.latest.ref);await ready();await staleGate.release();await ready();
    check('关闭后旧读取结果不会覆盖后来打开的版本',await select.inputValue()===data.latest.ref&&await reading.innerText()===data.latest.content.text&&await page.evaluate(ref=>libraryInspection.ref===ref,data.latest.ref));await close();
    await page.locator('#hub-tab-memory').click();await settled();await open(data.preference.ref);await ready();
    check('结构化偏好展示完整 JSON 并保持私有范围说明',JSON.parse(await reading.innerText()).language==='zh'&&await reading.evaluate(e=>e.classList.contains('mono'))&&await page.locator('#library-record-metadata').textContent().then(t=>t.includes('仅本人')));await close();
    await page.locator('#hub-tab-experience').click();await settled();await open(data.experience.ref,'evaluation');await ready();
    check('经验默认打开最新实际评测并可选择两次记录',await select.inputValue()===data.evaluations[1].id&&await select.locator('option').count()===2&&await page.locator('#library-record-title').innerText()==='经验评测记录');
    check('评测摘要清楚显示检查数量与调用边界',await reading.innerText().then(t=>t.includes('3 / 3 项通过')&&t.includes('外部模型调用\n0')&&t.includes('历史写入重放\n0')&&t.includes('发布需要')));
    await choose(data.evaluations[0].id);check('可以核对早先评测而不触发再次评测',await select.inputValue()===data.evaluations[0].id&&writes.length===0);
    await page.locator('#library-record-tab-audit').click();await settled();
    check('来源和全部检查用例保留实际结果及原运行入口',await page.locator('.library-evaluation-sources article').count()===1&&await page.locator('.library-evaluation-cases article').count()===3&&await page.locator('.library-evaluation-sources a').getAttribute('href')==='#/runs/'+await page.evaluate(()=>auditRun));
    check('反例整体符合预期与单项检查失败清楚区分',await page.locator('.library-evaluation-cases article').nth(1).innerText().then(t=>t.includes('空交付 · 符合预期')&&t.includes('反例用例')&&t.includes('交付内容完整：未通过')));
    await page.locator('#library-record-raw').evaluate(e=>e.open=true);check('原始记录包含两次实际评测的完整证据',JSON.parse(await page.locator('#library-record-json').innerText()).evaluations.length===2);
    await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();await page.screenshot({path:path.join(output,'evaluation-audit.png')});await page.locator('#library-record-tab-content').click();await settled();await page.screenshot({path:path.join(output,'evaluation-summary.png')});
    check('评测在大字号下保留可滚动阅读区及可见关闭入口',await reading.evaluate(e=>e.clientHeight>=200&&e.scrollHeight>e.clientHeight)&&await page.locator('#library-record-close').evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
    check('大字号评测字段名保持一行，不被固定像素列挤压',await page.locator('#library-record-reading dt').evaluateAll(elements=>elements.every(e=>e.getBoundingClientRect().height<=parseFloat(getComputedStyle(e).lineHeight)+1)));
    await page.locator('#library-record-tab-audit').click();await page.locator('.library-evaluation-sources a').click();await page.waitForFunction(()=>!libraryInspection&&state.view==='runs'&&!state.busy);
    check('查看来源运行关闭记录窗口并进入正确任务',await page.evaluate(()=>location.hash==='#/runs/'+auditRun&&!document.querySelector('dialog[open]')));
    await page.evaluate(()=>{document.documentElement.style.fontSize='100%';navigate('agents');});await page.waitForFunction(()=>state.view==='agents'&&!state.busy);await page.evaluate(async()=>compileAgent(auditAgent.id));
    check('岗位编译继续使用独立窗口且不混入资料记录',await page.locator('#agent-compile-dialog').evaluate(e=>e.open)&&await page.locator('#inspection-title').innerText()==='岗位编译检查'&&await page.locator('#agent-compile-status').innerText().then(t=>t.includes('编译通过'))&&await dialog.evaluate(e=>!e.open));
    await page.locator('#agent-compile-dialog').evaluate(e=>e.close());await page.evaluate(()=>navigate('library'));await page.waitForFunction(()=>state.view==='library'&&!state.busy);await page.locator('#hub-tab-knowledge').click();await settled();
    const navigationGate=await gateRead();await open(data.original.ref);await navigationGate.arrived;await page.evaluate(()=>navigate('agents'));await page.waitForFunction(()=>state.view==='agents'&&!state.busy&&!libraryInspection);await navigationGate.release();
    check('离开页面后迟到的读取不会重新打开窗口',await page.evaluate(()=>state.view==='agents'&&!document.querySelector('dialog[open]')));
    check('所有资料查看和重试均只读，唯一后续 POST 是独立编译',writes.length===1&&writes[0].endsWith('/compile'));
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors,writes},null,2));console.log('Evidence: '+output);
  }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
