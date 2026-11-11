/* Real mock-runtime task in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-detail-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-agent-editor', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const domain=await api('/api/agent-domains',{name:'跨部门交付与长期项目协作',description:'核对跨部门进展、目标、依赖与交付。',work_method:'先核对事实，再给出负责人和下一步。'});
      window.auditName='跨团队项目进展汇总与交付风险复盘智能体（上海项目组及客户协作办公室）';
      window.auditPrompt=Array.from({length:60},(_,i)=>'第 '+(i+1)+' 条：先核对输入材料 <draft>，再说明结论与未解决问题，给出负责人、依赖和下一步。').join('\n');
      await api('/api/agents',{name:auditName,description:'核对跨部门进展、目标、依赖与交付，整理供团队讨论的下一步，保留原始材料与来源。',runtime:'mock',model:'',options:{},prompt:auditPrompt,skills:[],mcp_servers:[],revision:0,definition,processing_domain_id:domain.id,processing_domain_revision:domain.revision});
      window.auditAgent=(await api('/api/agents?view=catalog')).agents[0];
      for(let i=0;i<3;i++)await api('/api/tasks',{goal:'交付复盘 '+(i+1)+'：逐项核对长周期项目中尚未闭环的行动项，整理责任人、依赖关系、截止时间和验证方式。',agent_id:auditAgent.id,agent_revision:auditAgent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      navigate('agents',auditAgent.id);
    });
    const settled=tab=>page.waitForFunction(tab=>state.view==='agents'&&!!state.selected&&state.agentDetailTab===tab&&!state.busy&&document.getElementById('content').getAttribute('aria-busy')!=='true'&&document.getElementById('agent-detail-panel')?.getAttribute('aria-labelledby')==='agent-detail-tab-'+tab,tab);
    await settled('overview');
    const agentId=await page.evaluate(()=>auditAgent.id);
    const summary=()=>page.locator('.agent-detail-inspector>summary'),technical=()=>page.locator('.agent-detail-technical>summary');
    const tab=key=>page.locator('#agent-detail-tab-'+key);
    const activeId=()=>page.evaluate(()=>document.activeElement?.id);
    check('完整长名称可直接阅读且配置摘要默认收起',await page.locator('#agent-detail-heading').innerText()===await page.evaluate(()=>auditName)&&await page.locator('.agent-detail-inspector').getAttribute('open')===null);
    await summary().focus();await page.keyboard.press('Enter');
    check('键盘可展开真实配置版本、领域和管理入口',await page.locator('.agent-inspector-body').isVisible()&&(await page.locator('.agent-inspector-body').innerText()).includes('跨部门交付与长期项目协作')&&await page.locator('[data-compile-agent]').isVisible()&&await page.locator('[data-clone-agent]').isVisible());
    const summaryId=await summary().getAttribute('id');
    await page.evaluate(()=>{state.fingerprint='';render();});
    check('重绘保留摘要展开状态与焦点',await page.locator('.agent-detail-inspector').getAttribute('open')!==null&&await activeId()===summaryId);
    await technical().focus();await page.keyboard.press('Enter');
    check('技术编号仍可按需展开',await page.locator('.agent-detail-technical').innerText().then(t=>t.includes(agentId)));
    await page.evaluate(()=>{state.fingerprint='';render();});
    check('重绘也保留内层展开状态及技术信息入口焦点',await page.locator('.agent-detail-technical').getAttribute('open')!==null&&await activeId()==='agent-technical-summary-'+agentId);
    await page.keyboard.press('Escape');
    check('Esc 收起内层技术信息且保留外层摘要',await page.locator('.agent-detail-technical').getAttribute('open')===null&&await page.locator('.agent-detail-inspector').getAttribute('open')!==null);
    await summary().click();
    await tab('overview').focus();await page.keyboard.press('ArrowRight');await settled('instructions');
    check('方向键切换页签并将焦点留在当前页签',await activeId()==='agent-detail-tab-instructions'&&await tab('instructions').getAttribute('aria-selected')==='true');
    check('工作指令保留完整原文与换行并安全显示标记',await page.locator('.agent-instructions-content').textContent()===await page.evaluate(()=>auditPrompt)&&await page.locator('.agent-instructions-content draft').count()===0);
    await page.evaluate(()=>{
      const e=document.querySelector('.agent-instructions-content');scrollTo(0,e.getBoundingClientRect().top+scrollY+300);
      document.getSelection().setBaseAndExtent(e.firstChild,800,e.firstChild,450);
    });
    const reading=await page.evaluate(()=>({text:document.getSelection().toString(),anchor:document.getSelection().anchorOffset,focus:document.getSelection().focusOffset,top:scrollY}));
    await page.evaluate(()=>{state.fingerprint='';render();});
    const after=await page.evaluate(()=>({text:document.getSelection().toString(),anchor:document.getSelection().anchorOffset,focus:document.getSelection().focusOffset,top:scrollY}));
    check('后台重绘保留指令选区、选取方向和阅读位置',JSON.stringify(after)===JSON.stringify(reading));
    await page.evaluate(async()=>{
      const a=auditAgent;
      await api('/api/agents/'+a.id,{name:a.name,description:a.description,runtime:a.runtime,model:a.model,options:a.options,prompt:a.prompt,skills:a.skills,mcp_servers:a.mcp_servers,revision:a.revision,definition:a.definition});
      state.agents=(await api('/api/agents?view=catalog')).agents;window.auditAgent=state.agents[0];state.fingerprint='';render();
    });
    check('配置更新到新版本时不沿用上一版本选区',await page.evaluate(()=>auditAgent.revision===2&&document.getSelection().isCollapsed)&&await page.locator('.agent-instructions-content').textContent()===await page.evaluate(()=>auditPrompt));
    await page.locator('[data-agent-edit-section=runtime]').click();await page.waitForSelector('#agent-dialog[open]');
    await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);
    check('编辑指令直接进入对应步骤并带入完整原文',await page.evaluate(()=>state.agentConfigSection==='runtime')&&await page.locator('#agent-prompt').inputValue()===await page.evaluate(()=>auditPrompt));
    await page.evaluate(()=>{state.fingerprint='';render();});
    await page.locator('#agent-dialog .dialog-head [data-close]').click();await page.waitForFunction(()=>!document.getElementById('agent-dialog').open);
    await page.waitForFunction(()=>document.activeElement?.dataset.agentEditSection==='runtime');
    check('关闭编辑器回到原指令编辑入口',await page.evaluate(()=>document.activeElement.dataset.agentEditSection==='runtime'));
    await page.route('**/api/agents/'+agentId,route=>route.request().method()==='GET'?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'验收用配置读取失败'})}):route.continue());
    await page.locator('[data-agent-edit-section=runtime]').click();
    await page.waitForFunction(()=>document.getElementById('agent-opening-dialog').open&&!state.agentOpening);
    check('配置读取失败保留重试入口且未打开空编辑器',await page.locator('[data-agent-opening-retry]').isVisible()&&!await page.locator('#agent-dialog').isVisible());
    await page.evaluate(()=>{state.fingerprint='';render();});await page.unroute('**/api/agents/'+agentId);
    await page.locator('[data-agent-opening-retry]').click();await page.waitForFunction(()=>document.getElementById('agent-dialog').open&&!state.agentOpening);
    await page.locator('#agent-dialog .dialog-head [data-close]').click();await page.waitForFunction(()=>document.activeElement?.dataset.agentEditSection==='runtime');
    check('读取失败后重试再关闭仍回到最初入口',await page.evaluate(()=>document.activeElement.dataset.agentEditSection==='runtime'));
    let releaseRead;const gate=new Promise(resolve=>releaseRead=resolve);
    await page.route('**/api/agents/'+agentId,async route=>{await gate;await route.continue();});
    const delayedResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/agents/'+agentId);
    await page.locator('[data-agent-edit-section=runtime]').click();await page.waitForSelector('#agent-opening-dialog[open]');
    try{
      await page.locator('[data-agent-opening-cancel]').click();await page.waitForFunction(()=>!document.getElementById('agent-opening-dialog').open&&document.activeElement?.dataset.agentEditSection==='runtime');
      check('取消配置读取恢复原入口',await page.evaluate(()=>!state.agentOpening&&document.activeElement.dataset.agentEditSection==='runtime'));
    }finally{releaseRead();}
    await (await delayedResponse).finished();await page.unroute('**/api/agents/'+agentId);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    check('取消后的迟到读取不重开编辑器或移动焦点',!await page.locator('#agent-dialog').isVisible()&&await page.evaluate(()=>document.activeElement.dataset.agentEditSection==='runtime'));
    await tab('skills').click();await settled('skills');
    check('技能为空时提供对应配置入口',await page.locator('.agent-tab-empty').isVisible()&&await page.locator('[data-agent-edit-section=skills]').isVisible());
    await tab('activity').click();await settled('activity');
    check('任务记录显示三个真实任务及执行时版本',await page.locator('.agent-activity-list>a').count()===3&&(await page.locator('.agent-activity-list').innerText()).includes('配置 v1'));
    const task=page.locator('.agent-activity-list>a').first(),taskHash=await task.getAttribute('href');
    await task.click();await page.waitForFunction(hash=>location.hash===hash&&state.detail?.run?.run_id===state.selected,taskHash);
    check('记录入口打开正确的真实任务',await page.locator('.task-conversation-page').isVisible());
    await page.goBack();await settled('activity');

    for(const theme of ['light','dark']){
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>document.documentElement.style.fontSize=scale,scale);
          const sections=[];
          for(const key of ['overview','instructions','skills','activity']){
            await tab(key).click();await settled(key);
            const metrics=await page.evaluate(()=>{
              const root=document.querySelector('.agent-detail-page'),main=document.querySelector('.agent-detail-main'),header=document.querySelector('.agent-detail-header'),visible=e=>!!e.getBoundingClientRect().width;
              return {overflow:document.documentElement.scrollWidth>innerWidth||main.scrollWidth>main.clientWidth+1,main:main.clientWidth,available:root.clientWidth,header:header.clientHeight,
                fonts:[...document.querySelectorAll('.agent-detail-tabs a,.agent-activity-list strong,.agent-activity-list small,.agent-detail-title .agent-status')].filter(visible).map(e=>parseFloat(getComputedStyle(e).fontSize)),
                instruction:[...document.querySelectorAll('.agent-instructions-content')].map(e=>({width:e.clientWidth,font:parseFloat(getComputedStyle(e).fontSize)})),
                actions:[...header.querySelectorAll('button')].map(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&e.scrollWidth<=e.clientWidth+1&&r.height>=44;}),
                records:[...document.querySelectorAll('.agent-activity-list>a')].map(e=>e.scrollWidth<=e.clientWidth+1&&e.querySelector('strong').clientHeight<=parseFloat(getComputedStyle(e.querySelector('strong')).lineHeight)*2+1)};
            });
            sections.push(metrics);
          }
          await summary().click();
          const facts=await page.locator('.agent-inspector-body').evaluate(el=>({fonts:[...el.querySelectorAll('.fact dt,.fact dd')].filter(e=>e.checkVisibility()).map(e=>parseFloat(getComputedStyle(e).fontSize)),overflow:el.scrollWidth>el.clientWidth+1,actions:[...el.querySelectorAll('button,a')].filter(e=>e.checkVisibility()).every(e=>e.scrollWidth<=e.clientWidth+1)}));
          await summary().click();
          geometry.push({theme,width,scale,sections,facts});
          check(theme+' / '+width+' / '+scale+'：四个页签和配置摘要可读且无溢出',sections.every(m=>!m.overflow&&m.main>=m.available-2&&m.fonts.every(f=>f>=(scale==='200%'?26:13))&&m.instruction.every(p=>p.font>=(scale==='200%'?32:16)&&p.width>=Math.min(m.available-80,600))&&m.actions.every(Boolean)&&m.records.every(Boolean))&&!facts.overflow&&facts.actions&&facts.fonts.every(f=>f>=(scale==='200%'?26:13)));
        }
      }
      await page.setViewportSize({width:1024,height:768});
      await page.evaluate(()=>document.documentElement.style.fontSize='200%');
      await tab('instructions').click();await settled('instructions');
      await page.evaluate(()=>{const e=document.querySelector('.agent-instructions-content');scrollTo(0,e.getBoundingClientRect().top+scrollY-100);});
      await page.screenshot({path:path.join(output,'agent-detail-reading-large-'+theme+'.png')});
      await summary().click();await summary().scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(output,'agent-detail-summary-large-'+theme+'.png')});await summary().click();
      await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>{document.documentElement.style.fontSize='100%';scrollTo(0,0);});
      await page.screenshot({path:path.join(output,'agent-detail-'+theme+'.png')});
    }
    await summary().click();await page.locator('[data-archive-agent]').click();
    await page.waitForFunction(()=>state.agents.find(a=>a.id===state.selected)?.archived&&!agentArchivePending(state.selected));
    check('摘要中的归档操作完成后明确说明状态并保留阅读',await page.locator('.agent-detail-title .is-archived').isVisible()&&await page.locator('.agent-instructions-content').textContent()===await page.evaluate(()=>auditPrompt)&&await page.locator('[data-agent-new-task]').count()===0);
    await page.locator('[data-archive-agent]').click();await page.waitForFunction(()=>state.agents.find(a=>a.id===state.selected)?.archived===false&&!agentArchivePending(state.selected));
    check('恢复使用后重新出现编辑与任务入口',await page.locator('.agent-detail-header [data-edit-agent]').isVisible()&&await page.locator('.agent-detail-header [data-agent-new-task]').isVisible());
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));
    console.log('Evidence: '+output);
  }finally{
    if(browser)await browser.close();
    if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

