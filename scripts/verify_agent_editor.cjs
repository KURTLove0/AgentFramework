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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-editor-'));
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
      window.auditName='跨团队项目进展汇总与交付风险复盘智能体（上海项目组及客户协作办公室）';
      window.auditPrompt=Array.from({length:90},(_,i)=>'第 '+(i+1)+' 条：先核对输入材料，再说明结论与未解决问题，给出负责人、依赖和下一步。').join('\n');
      await api('/api/agents',{name:auditName,description:'核对跨部门进展、目标、依赖与交付。',runtime:'mock',model:'',options:{},prompt:auditPrompt,skills:[],mcp_servers:[],revision:0,definition});
      window.auditAgent=(await api('/api/agents?view=catalog')).agents[0];navigate('agents',auditAgent.id);
    });
    await page.waitForSelector('.agent-detail-page');
    const agentId=await page.evaluate(()=>auditAgent.id),writes=[];
    page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/agents/'+agentId)writes.push(request.postDataJSON());});
    await page.locator('[data-edit-agent]').first().click();await page.waitForSelector('#agent-dialog[open]');
    await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);
    const tab=key=>page.locator('#agent-config-tab-'+key),panel=key=>page.locator('#agent-config-panel-'+key),prompt=page.locator('#agent-prompt');
    check('编辑器直接显示当前配置版本',await page.locator('#agent-form-state').isVisible()&&(await page.locator('#agent-form-state').innerText()).includes('配置 v1'));
    await tab('identity').focus();await page.keyboard.press('ArrowRight');
    check('步骤键盘导航保持明确的选中状态',await tab('runtime').getAttribute('aria-selected')==='true'&&await page.evaluate(()=>document.activeElement.id==='agent-config-tab-runtime'));
    await page.evaluate(()=>{
      const input=document.getElementById('agent-prompt'),p=document.getElementById('agent-config-panel-runtime');
      input.setSelectionRange(500,700);input.scrollTop=800;p.scrollTop=100;
      window.auditReading={outer:p.scrollTop,inner:input.scrollTop,start:input.selectionStart,end:input.selectionEnd};
    });
    await tab('runtime').focus();await page.keyboard.press('Home');await page.keyboard.press('End');await page.keyboard.press('ArrowLeft');
    const reading=await page.evaluate(()=>{const p=document.getElementById('agent-config-panel-runtime'),i=document.getElementById('agent-prompt');return {before:auditReading,after:{outer:p.scrollTop,inner:i.scrollTop,start:i.selectionStart,end:i.selectionEnd},panels:state.agentConfigScroll};});
    console.log('Reading continuity: '+JSON.stringify(reading));
    check('步骤往返保留外层阅读位置和指令中的选择、滚动',Math.abs(reading.after.outer-reading.before.outer)<2&&Math.abs(reading.after.inner-reading.before.inner)<2&&reading.after.start===reading.before.start&&reading.after.end===reading.before.end);
    await tab('runtime').click();
    check('再次选择当前步骤不会回到顶部',await panel('runtime').evaluate(el=>Math.abs(el.scrollTop-auditReading.outer)<2));
    check('常规指导与草稿说明都位于当前可滚动内容',await page.locator('#agent-next-guidance').evaluate(el=>el.closest('.agent-config-panel')?.id==='agent-config-panel-runtime')&&await page.locator('#agent-draft-status').evaluate(el=>el.closest('.agent-config-panel')?.id==='agent-config-panel-runtime'));

    await tab('advanced').click();
    const instructions=page.locator('#agent-review-prompt'),expand=instructions.locator('summary');
    check('长工作指令默认显示摘要，明确告知全文长度',await expand.innerText().then(text=>text.includes('查看工作指令全文'))&&await instructions.locator('p').isHidden());
    await expand.focus();await page.keyboard.press('Enter');
    await page.evaluate(()=>refreshAgentConfiguration());
    check('键盘展开后重绘保留焦点和完整指令',await expand.evaluate(el=>document.activeElement===el)&&await instructions.locator('p').innerText()===await page.evaluate(()=>auditPrompt));
    await expand.press('Space');await instructions.locator('p').waitFor({state:'hidden'});
    await page.locator('[data-agent-review-field="agent-prompt"]').click();
    check('返回原指令编辑框保留完整文本',await prompt.evaluate(el=>document.activeElement===el&&el.value===auditPrompt));
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;},scale);
          const cases=[];
          for(const section of ['identity','runtime','advanced']){
            await tab(section).click();
            cases.push(await page.evaluate(section=>{
              const d=document.getElementById('agent-dialog'),form=document.getElementById('agent-form'),p=document.getElementById('agent-config-panel-'+section),tabs=d.querySelector('.agent-config-tabs'),foot=d.querySelector('.dialog-foot');
              const r=d.getBoundingClientRect(),b=p.getBoundingClientRect(),t=tabs.getBoundingClientRect(),f=foot.getBoundingClientRect(),summary=p.querySelector('.agent-live-summary');
              return {section,inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight,overflow:d.scrollWidth>d.clientWidth+1||p.scrollWidth>p.clientWidth+1,panelHeight:p.clientHeight,distinct:t.bottom<=b.top+1&&b.bottom<=f.top+1,summaryVisible:summary.getBoundingClientRect().width>0,labels:[...tabs.querySelectorAll('.agent-step-copy>span')].map(el=>parseFloat(getComputedStyle(el).fontSize)),status:[...tabs.querySelectorAll('.agent-step-status')].map(el=>parseFloat(getComputedStyle(el).fontSize)),tabs:[...tabs.querySelectorAll('button')].map(el=>({height:el.clientHeight,overflow:el.scrollWidth>el.clientWidth+1})),actions:[...foot.querySelectorAll('button')].filter(el=>el.getBoundingClientRect().width>0).map(el=>{const a=el.getBoundingClientRect();return a.left>=r.left&&a.right<=r.right&&a.top>=f.top&&a.bottom<=r.bottom;})};
            },section));
          }
          geometry.push({theme,width,scale,cases});
          check(theme+' / '+width+' / '+scale+'：三个步骤均可读，编辑区域和底栏保持分离',cases.every(m=>m.inside&&!m.overflow&&m.panelHeight>=300&&m.distinct&&m.labels.every(f=>f>=(scale==='200%'?28:14))&&m.status.every(f=>f>=(scale==='200%'?24:12))&&m.tabs.every(t=>t.height>=44&&!t.overflow)&&m.actions.every(Boolean)&&(scale!=='200%'||!m.summaryVisible)));
        }
      }
      await page.setViewportSize({width:1024,height:768});await tab('advanced').click();
      await expand.focus();await expand.press('Enter');
      const readable=await instructions.evaluate(el=>{
        const parent=el.closest('#agent-review-summary'),text=el.querySelector('p'),summary=el.querySelector('summary');
        return el.open&&el.scrollWidth<=el.clientWidth+1&&parent.scrollWidth<=parent.clientWidth+1&&
          text.innerText===auditPrompt&&parseFloat(getComputedStyle(text).fontSize)>=28&&
          parseFloat(getComputedStyle(summary).fontSize)>=26&&parseFloat(getComputedStyle(parent.querySelector('.fact dd')).fontSize)>=26;
      });
      check(theme+'：放大后指令全文、修改入口和配置明细仍可阅读',readable);
      await expand.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await page.screenshot({path:path.join(output,'review-large-'+theme+'.png')});
      await expand.press('Enter');await tab('runtime').click();
      await prompt.focus();
      await prompt.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      check(theme+'：大字号下指令编辑框的可见部分可操作',await prompt.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest('.agent-config-panel').getBoundingClientRect(),top=Math.max(r.top,p.top),bottom=Math.min(r.bottom,p.bottom);return bottom-top>=150&&document.elementFromPoint(r.left+30,(top+bottom)/2)===el;}));
      await page.screenshot({path:path.join(output,'agent-editor-large-'+theme+'.png')});
    }
    await tab('identity').click();await page.locator('#agent-name').fill('');
    await page.locator('[data-agent-config-direction="1"]').click();
    check('缺少必填内容时保留当前步骤和具体定位入口',await tab('identity').getAttribute('aria-selected')==='true'&&await page.locator('[data-agent-error-field="agent-name"]').isVisible());
    await page.locator('[data-agent-error-field="agent-name"]').click();
    check('错误链接将键盘焦点带到可见字段',await page.locator('#agent-name').evaluate(el=>{const r=el.getBoundingClientRect();return document.activeElement===el&&el===document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);}));
    await page.locator('#agent-name').fill('交付复盘智能体（修订版）');
    await page.waitForFunction(()=>!document.getElementById('agent-name').hasAttribute('aria-invalid'));
    check('修正字段后错误被清理，版本与未保存状态仍明确',(await page.locator('#agent-form-state').innerText()).includes('配置 v1 · 更改尚未保存')&&await page.locator('#agent-form-error').isHidden());

    await page.evaluate(()=>{
      window.auditStorageSet=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){if(String(key).startsWith('agent-edit:v1:'))throw new DOMException('audit quota','QuotaExceededError');return auditStorageSet.call(this,key,value);};
    });
    await tab('runtime').click();await prompt.fill((await page.evaluate(()=>auditPrompt))+'\n补充：结论须区分事实与建议。');
    await page.waitForFunction(()=>document.getElementById('agent-draft-status').dataset.state==='error');
    check('浏览器草稿写入失败时提醒直接显示在底栏上方',await page.locator('#agent-draft-status').evaluate(el=>{const r=el.getBoundingClientRect(),foot=document.querySelector('#agent-form>.dialog-foot').getBoundingClientRect();return el.parentElement.id==='agent-form'&&el.getAttribute('role')==='alert'&&r.height>0&&r.bottom<=foot.top+1&&r.top>=document.getElementById('agent-dialog').getBoundingClientRect().top;}));
    check('草稿失败仍留有编辑区域，输入没有被清空',await panel('runtime').evaluate(el=>el.clientHeight>=150)&&await prompt.inputValue()===(await page.evaluate(()=>auditPrompt))+'\n补充：结论须区分事实与建议。');
    await page.locator('#agent-draft-status').focus();
    check('长草稿警告可用键盘聚焦阅读',await page.evaluate(()=>document.activeElement.id==='agent-draft-status'));
    await page.screenshot({path:path.join(output,'agent-editor-draft-error.png')});
    await page.evaluate(()=>{Storage.prototype.setItem=auditStorageSet;persistAgentDraft();});
    check('恢复存储后常规草稿说明回到内容区',await page.locator('#agent-draft-status').evaluate(el=>el.dataset.state==='info'&&el.getAttribute('role')==='status'&&el.closest('.agent-config-panel')?.id==='agent-config-panel-runtime'));
    await page.evaluate(()=>{document.documentElement.style.fontSize='100%';});
    await tab('advanced').click();
    await page.route('**/api/agents/'+agentId,route=>route.request().method()==='POST'?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'验收用配置保存失败'})}):route.continue());
    await page.locator('#agent-save').click();await page.waitForSelector('#agent-save-recovery:not([hidden])');
    await page.waitForFunction(()=>!state.agentSaving);
    check('服务端保存失败保留编辑值并显示核对入口',await page.locator('#agent-name').inputValue()==='交付复盘智能体（修订版）'&&(await prompt.inputValue()).endsWith('补充：结论须区分事实与建议。')&&await page.locator('[data-agent-save-review]').isVisible());
    check('恢复面板位于当前步骤的可滚动内容内',await page.locator('#agent-save-recovery').evaluate(el=>el.closest('.agent-config-panel')?.id==='agent-config-panel-advanced'));
    await page.unroute('**/api/agents/'+agentId);
    await page.locator('[data-agent-save-review]').click();await page.waitForFunction(()=>!state.agentSaveReviewLoading&&!!state.agentSaveRecovery?.latest);
    await page.locator('[data-agent-save-retry]').click();
    await page.waitForFunction(()=>!document.getElementById('agent-dialog').open&&!state.agentSaving&&state.agentSavedNotice?.revision===2);
    check('核对重试沿用原编号，只保存一个新配置版本',writes.length===2&&writes[0].request_id===writes[1].request_id&&await page.evaluate(async id=>(await api('/api/agents/'+id)).revision===2,agentId));
    check('保存后的详情显示实际新名称和成功结果',await page.locator('#agent-detail-heading').innerText()==='交付复盘智能体（修订版）'&&await page.locator('.agent-detail-saved').isVisible());
    await page.evaluate(()=>openAgent(null,false,'mock','runtime'));
    await page.waitForFunction(()=>document.getElementById('agent-dialog').open&&!state.agentOpening);
    check('另开新配置不继承上一编辑器的阅读位置',await panel('runtime').evaluate(el=>el.scrollTop===0)&&await prompt.evaluate(el=>el.scrollTop===0));
    await page.locator('#agent-dialog .dialog-head [data-close]').click();
    await page.waitForFunction(()=>!document.getElementById('agent-dialog').open);
    await page.locator('#agent-saved-use-'+agentId).click();await page.waitForSelector('#create-dialog[open]');
    await page.locator('#task-goal').fill('检查修订后的配置能否用于新任务。');
    await page.waitForFunction(()=>!taskJourney.draftSaving);await page.locator('#task-start').click();
    await page.waitForFunction(()=>!document.getElementById('create-dialog').open&&!!state.detail?.conversation&&state.detail.run.snapshot.agent_profile.revision===2);
    await page.waitForSelector('.task-chat-answer');
    check('保存后开始使用会创建采用新版配置的真实任务',await page.evaluate(id=>state.detail.run.snapshot.agent_profile.id===id&&state.detail.run.snapshot.agent_profile.revision===2,agentId));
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

