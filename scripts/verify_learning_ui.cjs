/* Retrospective setup, review and recovery in disposable local data; no external models. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'learning-ui-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-learning', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      window.auditAgent=await api('/api/agents',{name:'复盘材料与跨团队交付核对助理—'+('详细说明'.repeat(14)),description:'整理本地材料。',runtime:'mock',model:'',options:{},prompt:'核对材料并给出清晰结论。',skills:[],mcp_servers:[],revision:0,definition});
      window.auditGoal=Array.from({length:35},(_,i)=>'第 '+(i+1)+' 项：整理项目进展，核对原始交付材料与验收依据。 <reference>').join('\n');
      window.auditRun=(await api('/api/tasks',{goal:auditGoal,agent_id:auditAgent.id,agent_revision:auditAgent.revision,request_id:crypto.randomUUID(),clear_draft:false})).run.run_id;
      navigate('library');
    });
    await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library);
    const eventually=async predicate=>{for(let i=0;;i++){if(await page.evaluate(predicate))return;if(i>=300)throw Error('Timed out waiting for resolved API condition');await delay(100);}};
    await eventually(async()=>{try{return(await api('/api/learning/run/'+auditRun)).experience_allowed;}catch{return false;}});
    await page.evaluate(async()=>{
      window.auditProposals=[];
      for(let i=0;i<52;i++)auditProposals.push(await api('/api/learning-proposals',{request_id:crypto.randomUUID(),purpose:'retrospective',run_id:auditRun,agent_id:auditAgent.id,agent_revision:auditAgent.revision,instruction:'提炼便于复用的交付检查经验。'}));
      await openLearning(auditRun);
    });
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const ready=async()=>{await page.waitForFunction(()=>learningDialog.open&&!learningUI.busy&&!learningUI.opening);await settled();};
    await ready();
    const dialog=page.locator('#learning-dialog'),goal=page.locator('#learning-run-goal');
    const data=await page.evaluate(()=>({agent:auditAgent,run:auditRun,goal:auditGoal}));
    const writes=[];page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname.startsWith('/api/learning-proposals'))writes.push(new URL(r.url()).pathname);});
    const sourceDisclosure=dialog.locator('[data-learning-disclosure="run-goal"]'),history=dialog.locator('.learning-history');
    check('长任务目标只占两行摘要，原始目标完整保留',await dialog.locator('.learning-goal-preview').evaluate(e=>e.clientHeight/parseFloat(getComputedStyle(e).lineHeight)<=2.05)&&await goal.textContent()===data.goal&&await goal.locator('reference').count()===0);
    await sourceDisclosure.evaluate(e=>e.open=true);await goal.focus();await goal.evaluate(e=>{e.scrollTop=400;document.getSelection().setBaseAndExtent(e.firstChild,180,e.firstChild,120);});
    const reading=await goal.evaluate(e=>({top:e.scrollTop,text:document.getSelection().toString()}));await page.evaluate(()=>renderLearning());await settled();
    check('来源重绘保留展开、焦点、滚动和反向文本选区',await sourceDisclosure.evaluate(e=>e.open)&&await goal.evaluate((e,s)=>e===document.activeElement&&e.scrollTop===s.top&&document.getSelection().toString()===s.text&&document.getSelection().anchorOffset===180,reading));
    await page.evaluate(()=>document.getSelection().removeAllRanges());await goal.focus();await page.keyboard.press('End');await page.waitForFunction(()=>{const e=document.getElementById('learning-run-goal');return e.scrollTop>e.scrollHeight-e.clientHeight-3;});check('完整目标可用键盘滚动到最后一行',await goal.evaluate(e=>e.scrollTop>e.scrollHeight-e.clientHeight-3));await sourceDisclosure.evaluate(e=>e.open=false);
    await page.locator('#learning-agent').selectOption(data.agent.id,{force:true});await settled();await page.locator('#learning-instruction').fill('按交付阶段整理，注明每项结论的原始来源。');await page.locator('#learning-instruction').focus();await page.locator('#learning-instruction').evaluate(e=>e.setSelectionRange(12,20,'backward'));await page.evaluate(()=>renderLearning());await settled();
    check('重绘保留生成要求、已选智能体及输入选区',await page.locator('#learning-agent').inputValue()===data.agent.id&&await page.locator('#learning-instruction').inputValue()==='按交付阶段整理，注明每项结论的原始来源。'&&await page.locator('#learning-instruction').evaluate(e=>e===document.activeElement&&e.selectionStart===12&&e.selectionEnd===20&&e.selectionDirection==='backward'));
    await page.locator('#learning-provider-details').evaluate(e=>e.open=true);check('当前智能体详情提供完整名称与固定版本',await page.locator('#learning-provider').innerText().then(t=>t.includes(data.agent.name)&&t.includes('v1')));await page.locator('#learning-provider-details').evaluate(e=>e.open=false);
    // Setup editing is intentionally retained until opening a different proposal.
    await page.evaluate(()=>learningUI.dirty=false);
    await history.locator('summary').first().click();await settled();
    check('复盘记录分开显示智能体、状态、日期和查看操作',await dialog.locator('.learning-history-row').count()===50&&await dialog.locator('.learning-history-row').first().locator('.pill').innerText()==='待审阅'&&await dialog.locator('[data-learning-open]').first().innerText()==='查看记录');
    const record=dialog.locator('.learning-history-row').first();await record.locator('details').evaluate(e=>e.open=true);check('历史记录完整名称与版本无需悬停即可阅读',await record.locator('.learning-reading').innerText()===data.agent.name+' · v1');await record.locator('details').evaluate(e=>e.open=false);
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await page.setViewportSize({width,height:768});await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
      const row=await dialog.evaluate((e,args)=>{const root=parseFloat(getComputedStyle(document.documentElement).fontSize),b=e.querySelector('.learning-body'),h=e.querySelector('.dialog-head'),f=e.querySelector('.dialog-foot'),list=e.querySelector('#learning-history-items'),name=e.querySelector('.learning-history-name'),p=e.querySelector('.learning-goal-preview');return {...args,root,widths:[e,b,list,...e.querySelectorAll('.learning-history-row')].map(n=>[n.clientWidth,n.scrollWidth]),bodyHeight:b.clientHeight,head:h.getBoundingClientRect().top,foot:f.getBoundingClientRect().bottom,lines:[name,p].map(n=>n.clientHeight/parseFloat(getComputedStyle(n).lineHeight)),font:[...e.querySelectorAll('label,.field-help,summary,.pill,.button')].filter(n=>n.checkVisibility()).map(n=>parseFloat(getComputedStyle(n).fontSize)),actions:[...e.querySelectorAll('summary,.button')].filter(n=>n.checkVisibility()).map(n=>n.getBoundingClientRect().height),listHeight:list.clientHeight};},{width,theme,scale});geometry.push(row);
      check(width+'px '+theme+' '+scale+'：摘要、记录与固定操作栏可读且不横向溢出',row.widths.every(([w,s])=>s<=w+2)&&row.lines.every(n=>n<=2.05)&&row.font.every(n=>n>=row.root*.8)&&row.actions.every(n=>n>=44)&&row.bodyHeight>=240&&row.head>=0&&row.foot<=768&&row.listHeight<=384);
      if(width===1024&&scale==='200%'){await history.evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(output,'history-'+theme+'.png')});await history.evaluate(e=>e.open=false);await dialog.locator('.learning-run-facts').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(output,'source-'+theme+'.png')});await history.evaluate(e=>e.open=true);}
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();
    await record.locator('details').evaluate(e=>e.open=true);const firstRow=await record.elementHandle();
    await page.locator('#learning-history-more').click();await ready();
    check('最后一页追加真实记录，不重建已有行或收起名称详情',await dialog.locator('.learning-history-row').count()===52&&await firstRow.evaluate(e=>e.isConnected&&e.querySelector('details').open)&&await page.locator('#learning-history-more').isHidden());
    check('分页结束后焦点返回记录标题并保留生成表单',await page.evaluate(()=>document.activeElement.id==='learning-history-summary')&&await page.locator('#learning-instruction').inputValue()==='按交付阶段整理，注明每项结论的原始来源。'&&await page.locator('#learning-agent').inputValue()===data.agent.id&&writes.length===0);
    const selectedId=await dialog.locator('[data-learning-open]').first().getAttribute('data-learning-open');
    await page.route(u=>u.pathname==='/api/learning-proposals/'+selectedId,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：复盘记录读取失败'})}),{times:1});
    await dialog.locator('[data-learning-open]').first().click();await ready();check('读取失败留在原窗口并保留生成要求和历史记录',await page.locator('#learning-error').innerText().then(t=>t.includes('读取失败'))&&await page.locator('#learning-instruction').inputValue()==='按交付阶段整理，注明每项结论的原始来源。'&&await history.evaluate(e=>e.open)&&writes.length===0);
    await dialog.locator('[data-learning-open]').first().click();await page.waitForFunction(()=>!!learningUI.output&&!learningUI.busy);await settled();
    check('重试打开真实提案且不调用生成或保存',await page.evaluate(id=>learningUI.current.id===id&&learningUI.output.items.length===4,selectedId)&&writes.length===0);
    check('审阅条目具有独立标题和实际勾选数量',await dialog.locator('.learning-review-item h3').allTextContents().then(a=>a.join('|')==='条目 1|条目 2|条目 3|条目 4')&&await page.locator('#learning-selection-count').innerText().then(t=>t.includes('4 / 4')));
    const firstKind=dialog.locator('[data-review-field="kind"][data-item="0"]');await firstKind.selectOption('MEMORY',{force:true});await settled();check('更改分类立即更新可见范围说明',await dialog.locator('[data-review-kind-help="0"]').innerText()==='记忆始终仅本人可见。');await firstKind.selectOption('KNOWLEDGE',{force:true});
    await dialog.locator('[data-review-selected="memory"]').uncheck();await dialog.locator('[data-review-selected="experience"]').uncheck();check('勾选变化即时更新实际待沉淀数量',await page.locator('#learning-selection-count').innerText().then(t=>t.includes('2 / 4'))&&await page.evaluate(()=>learningUI.selected.size===2));
    const summary=dialog.locator('[data-review-summary]'),reviewText='已核对原始来源，保留可复用的检查方法。\n尚未确认的事实另行标注。';await summary.fill(reviewText);await summary.focus();await summary.evaluate(e=>e.setSelectionRange(5,14,'backward'));await page.evaluate(()=>renderLearning());await settled();
    check('审阅重绘保留修改、部分勾选和输入焦点',await summary.inputValue()===reviewText&&await summary.evaluate(e=>e===document.activeElement&&e.selectionDirection==='backward'&&e.selectionStart===5)&&await dialog.locator('[data-review-selected]:checked').count()===2);
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await page.setViewportSize({width,height:768});await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
      const row=await dialog.evaluate((e,args)=>{const root=parseFloat(getComputedStyle(document.documentElement).fontSize),b=e.querySelector('.learning-body'),foot=e.querySelector('.dialog-foot');return {...args,root,widths:[e,b,foot,...e.querySelectorAll('.learning-review-item')].map(n=>[n.clientWidth,n.scrollWidth]),body:b.clientHeight,foot:foot.getBoundingClientRect().bottom,buttons:[...foot.querySelectorAll('.button')].filter(n=>n.checkVisibility()).map(n=>({height:n.getBoundingClientRect().height,font:parseFloat(getComputedStyle(n).fontSize),width:n.clientWidth,scroll:n.scrollWidth})),fonts:[...e.querySelectorAll('label,.field-help')].filter(n=>n.checkVisibility()).map(n=>parseFloat(getComputedStyle(n).fontSize))};},{width,theme,scale});geometry.push(row);
      check(width+'px '+theme+' '+scale+'：审阅表单与保存、沉淀操作完整可达',row.widths.every(([w,s])=>s<=w+2)&&row.body>=240&&row.foot<=768&&row.buttons.every(b=>b.height>=44&&b.font>=row.root*.8&&b.scroll<=b.width+2)&&row.fonts.every(f=>f>=row.root*.8));
      if(width===1024&&scale==='200%'){await dialog.locator('.learning-review-item').first().evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));assert.ok(await dialog.evaluate(e=>e.scrollTop===0&&e.querySelector('.dialog-head').getBoundingClientRect().top>=e.getBoundingClientRect().top),'heading remains visible after focusing deep review content');await page.screenshot({path:path.join(output,'review-'+theme+'.png')});}
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();
    const savedRevision=await page.evaluate(()=>learningUI.current.revision+1);await dialog.locator('[data-learning-save]').click();await page.waitForFunction(revision=>!learningUI.busy&&!learningUI.dirty&&learningUI.current.revision===revision,savedRevision);await settled();
    check('保存真实审阅后保留两项选择且不自动沉淀',await summary.inputValue()===reviewText&&await dialog.locator('[data-review-selected]:checked').count()===2&&writes.length===1&&await page.evaluate(async()=>{const p=await api('/api/learning-proposals/'+learningUI.current.id);return p.output.summary===learningUI.output.summary&&p.status==='DRAFT';}));
    await dialog.locator('[data-learning-deposit]').click();await page.waitForFunction(()=>learningUI.current?.status==='DEPOSITED'&&!learningUI.busy);await settled();
    check('只沉淀勾选的两项并按实际回执显示勾选',await page.evaluate(()=>learningUI.current.receipt.item_ids.join('|')==='capability|knowledge'&&learningUI.current.receipt.assets.length===2)&&await dialog.locator('[data-review-selected]:checked').count()===2&&await dialog.locator('[data-review-selected]:enabled').count()===0&&await page.locator('#learning-selection-count').innerText().then(t=>t.includes('已沉淀 2 项'))&&writes.length===2);
    check('沉淀结果仍为私有草稿并可逐项查看',await page.evaluate(async()=>{const assets=await Promise.all(learningUI.current.receipt.assets.map(async a=>(await api('/api/knowledge/assets/'+encodeURIComponent(a.ref)+'/history')).versions.find(v=>v.ref===a.ref)));return assets.every(a=>a.status==='DRAFT'&&a.visibility==='PRIVATE');})&&await dialog.locator('[data-learning-asset]').count()===2);
    await page.locator('#learning-close').click();await page.waitForFunction(()=>!learningDialog.open);await page.evaluate(async()=>openLearning(auditRun));await ready();await history.evaluate(e=>e.open=true);await dialog.locator('[data-learning-open="'+selectedId+'"]').click();await page.waitForFunction(()=>learningUI.current?.status==='DEPOSITED');await settled();
    check('关闭后重新读取沉淀记录仍准确展示部分选择',await dialog.locator('[data-review-selected]:checked').count()===2&&await page.locator('#learning-selection-count').innerText().then(t=>t.includes('未勾选条目未沉淀'))&&writes.length===2);
    await page.locator('#learning-close').click();await page.waitForFunction(()=>!learningDialog.open);
    await page.evaluate(async()=>openLearning(auditRun));await ready();await history.evaluate(e=>e.open=true);
    const pendingId=await dialog.locator('[data-learning-open]').evaluateAll((buttons,used)=>buttons.find(b=>b.dataset.learningOpen!==used).dataset.learningOpen,selectedId);
    await dialog.locator('[data-learning-open="'+pendingId+'"]').click();await page.waitForFunction(()=>!!learningUI.output&&!learningUI.busy);await summary.fill('先保存这份审阅，后续仍可能继续补充。');await dialog.locator('[data-review-selected="memory"]').uncheck();
    await page.route(u=>u.pathname==='/api/learning-proposals/'+pendingId,async route=>{if(route.request().method()!=='POST')return route.fallback();await route.fetch();await route.abort('failed');},{times:1});
    await dialog.locator('[data-learning-save]').click();await page.waitForFunction(()=>!!learningReviewEditor?.record.attempt&&!learningReviewEditor.busy&&!learningUI.busy);await settled();
    check('已受理但响应丢失时保留审阅与待核对状态，不自动重发',await dialog.locator('[data-learning-review-action="check"]').isVisible()&&await summary.inputValue()==='先保存这份审阅，后续仍可能继续补充。'&&await dialog.locator('[data-review-selected]:checked').count()===3&&writes.length===3);
    const laterReview='在核对前新增的审阅说明，不能被较早保存的内容覆盖。';await summary.fill(laterReview);await page.locator('#learning-close').click();await page.waitForFunction(()=>!learningDialog.open);await page.evaluate(async()=>openLearning(auditRun));await ready();
    await dialog.locator('[data-learning-review-resume="'+pendingId+'"]').click();await page.waitForFunction(id=>learningUI.current?.id===id&&!learningUI.busy,pendingId);await settled();
    check('关闭再继续审阅恢复本地后续修改和部分勾选',await summary.inputValue()===laterReview&&await dialog.locator('[data-review-selected]:checked').count()===3&&await dialog.locator('[data-learning-review-action="check"]').isVisible()&&writes.length===3);
    await dialog.locator('[data-learning-review-action="check"]').click();await page.waitForFunction(()=>learningReviewEditor?.packet?.state==='COMPLETE'&&!learningReviewEditor.busy);await settled();
    check('只读核对显示已保存回执且保留后续修改与反馈焦点',await summary.inputValue()===laterReview&&await page.evaluate(()=>document.activeElement.id==='learning-review-recovery')&&writes.length===3);
    await dialog.locator('[data-learning-review-action="keep"]').click();await page.waitForFunction(()=>!learningReviewEditor.record.attempt);await settled();check('明确保留本页审阅后可基于最新版本继续编辑',await summary.inputValue()===laterReview&&await dialog.locator('[data-review-selected]:checked').count()===3&&await dialog.locator('[data-learning-save]').isEnabled());
    const nextRevision=await page.evaluate(()=>learningUI.current.revision+1);await dialog.locator('[data-learning-save]').click();await page.waitForFunction(revision=>learningUI.current.revision===revision&&!learningUI.busy,nextRevision);await settled();check('恢复后的实际保存使用新版本并保留选择',writes.length===4&&await summary.inputValue()===laterReview&&await dialog.locator('[data-review-selected]:checked').count()===3);
    await page.locator('#learning-close').click();await page.waitForFunction(()=>!learningDialog.open);
    // Shared ontology setup remains usable and retains source selection on redraw.
    await page.evaluate(async()=>{
      let a=await api('/api/knowledge/assets',{kind:'KNOWLEDGE',title:'交付领域建模来源',content:{text:'项目具有名称和负责人；交付材料关联项目。'},source_uri:'https://example.invalid/source',source_version:'1',visibility:'PROJECT',effective_at:Date.now()/1000-3600,effective_until:Date.now()/1000+86400});await api('/api/knowledge/assets/'+a.ref+'/review',{});await api('/api/knowledge/assets/'+a.ref+'/publish',{});window.auditOntologySource=a.ref;await loadLibrary();await openLearning(null,'ontology');
    });await ready();await page.locator('#learning-agent').selectOption(data.agent.id,{force:true});await dialog.locator('[data-ontology-source]').check();await page.locator('#learning-operational').uncheck();await page.locator('#learning-instruction').fill('抽取项目、交付材料和负责人，保留来源。');await page.evaluate(()=>renderLearning());await settled();
    check('共用生成本体表单保留来源、智能体、要求及业务对象开关',await dialog.locator('[data-ontology-source]:checked').count()===1&&await page.locator('#learning-agent').inputValue()===data.agent.id&&await page.locator('#learning-operational').isChecked()===false&&await page.locator('#learning-instruction').inputValue()==='抽取项目、交付材料和负责人，保留来源。');
    check('本体重绘后的来源预览与已选来源一致',await page.locator('#learning-context-preview').textContent().then(t=>t.includes('交付领域建模来源')));
    await dialog.locator('[data-learning-generate]').click();await page.waitForFunction(()=>learningUI.purpose==='ontology'&&!!learningUI.output&&!learningUI.busy);await settled();
    check('真实离线本体生成仍能打开概念编辑且不沉淀',await dialog.locator('[data-concept-field="label"]').count()>0&&await page.evaluate(()=>learningUI.current.status==='DRAFT'));
    await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();check('共用本体编辑器在大字号下保留可见底栏和滚动空间',await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+2&&e.querySelector('.learning-body').clientHeight>=240&&e.querySelector('.dialog-foot').getBoundingClientRect().bottom<=innerHeight));
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){const page=browser?.contexts()[0]?.pages()[0];if(page){console.error('Evidence: '+output);console.error(await page.evaluate(()=>({status:learningUI.current?.status,revision:learningUI.current?.revision,busy:learningUI.busy,dirty:learningUI.dirty,error:document.getElementById('learning-error')?.textContent,recovery:document.getElementById('learning-review-recovery')?.textContent})));await page.screenshot({path:path.join(output,'failure.png')});}throw error;}finally{if(browser)await browser.close();server.kill('SIGTERM');}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
