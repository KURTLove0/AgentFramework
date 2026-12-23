/* Workbench first use with the mock runtime in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-workbench-start-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-start', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
    page.setDefaultTimeout(8000);
    const locate=selector=>page.locator(selector),active=()=>page.evaluate(()=>document.activeElement.id);
    const stable=async()=>{await page.waitForFunction(()=>state.connected&&!state.busy&&!taskJourney.opening);await settle();};
    const reload=async()=>{await page.reload();await stable();};
    const home=async()=>{
      await locate('[data-nav="workbench"]').click();await page.waitForFunction(()=>state.view==='workbench'&&!state.selected);await stable();
    };
    const writes=[],creations=[];
    page.on('request',r=>{
      if(r.method()!=='POST')return;
      const pathname=new URL(r.url()).pathname;
      if(pathname==='/api/tasks')writes.push(r.postDataJSON());
      if(pathname==='/api/agents')creations.push(r.postDataJSON());
    });
    const redraw=async()=>{await page.evaluate(()=>render());await settle();};
    const agentReady=async()=>{await page.waitForFunction(()=>document.querySelector('#agent-dialog').open&&!state.agentOpening&&!state.agentModelLoading);await settle();};
    const taskReady=async()=>{await page.waitForSelector('#create-dialog[open]');await stable();};
    const saved=()=>page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty);
    const closeTask=async()=>{await page.keyboard.press('Escape');await page.waitForSelector('#create-dialog[open]',{state:'detached'});await settle();};
    const measure=async(selector,width,theme,scale)=>{
      await sizes(width,theme,scale);
      const row=await page.evaluate(selector=>{
        const action=document.querySelector(selector),rect=action.getBoundingClientRect();
        const font=s=>parseFloat(getComputedStyle(document.querySelector(s)).fontSize);
        const examples=[...document.querySelectorAll('[data-agent-example]')];
        const panel=document.querySelector('.onboarding'),steps=panel.querySelector('.onboarding-steps').getBoundingClientRect();
        const panelEnd=panel.getBoundingClientRect().right-parseFloat(getComputedStyle(panel).paddingRight)-panel.clientLeft;
        return {top:rect.top,bottom:rect.bottom,overflow:document.documentElement.scrollWidth-innerWidth,
          stepInset:panelEnd-steps.right,
          examples:examples.length,examplesFit:examples.every(button=>{
            const r=button.getBoundingClientRect();
            return r.width>100&&r.height>=44&&r.left>=0&&r.right<=innerWidth&&button.scrollWidth<=button.clientWidth+1&&button.scrollHeight<=button.clientHeight+1;
          }),
          primary:document.querySelectorAll('#content .primary').length,heading:font('#onboarding-title'),step:font('.onboarding-steps strong'),root:font('html'),
          stepCount:document.querySelectorAll('.onboarding-steps [aria-current=step]').length,
          visible:rect.top>=0&&rect.bottom<=innerHeight&&rect.left>=0&&rect.right<=innerWidth&&action.classList.contains('primary')};
      },selector);
      geometry.push({selector,width,theme,scale,...row});
      check(selector+' '+theme+' '+width+' '+scale+' 示例根据可用空间换行，仅在首步展示',
        Math.abs(row.stepInset)<=1&&row.examplesFit&&row.examples===(selector==='#workbench-create-agent'?3:0));
      check(selector+' '+theme+' '+width+' '+scale+' 主操作完整可见，步骤字号随页面缩放',
        row.visible&&row.primary===1&&row.overflow<=1&&row.heading>row.root&&row.step===row.root&&row.stepCount===1);
    };
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await measure('#workbench-create-agent',width,theme,scale);
      if(width===1024||width===1440||width===1920&&scale==='100%')await capture('start-'+width+'-'+theme+'-'+scale);
    }
    const preview=locate('#example-preview');
    await preview.press('Enter');await redraw();
    check('预览工作指令后重绘保留展开状态和焦点',await active()==='example-preview'&&await preview.getAttribute('aria-expanded')==='true');
    for(const [width,theme,scale] of [[375,'light','100%'],[1024,'light','100%'],[1280,'dark','200%'],[1440,'dark','100%'],[1920,'light','200%']]){
      await sizes(width,theme,scale,900);
      check(width+' '+scale+' 三份工作指令与示例一致，按钮完整、不遮挡正文',await page.evaluate(()=>{
        const targets=document.getElementById('example-preview').getAttribute('aria-controls').split(' ');
        return targets.length===3&&document.documentElement.scrollWidth<=innerWidth+1&&targets.every((id,i)=>{
          const copy=document.getElementById(id),button=copy.previousElementSibling;
          return copy.textContent===agentExamples[i].prompt&&copy.clientHeight>0&&
            copy.getBoundingClientRect().top>=button.getBoundingClientRect().bottom&&
            button.scrollHeight<=button.clientHeight+1&&button.scrollWidth<=button.clientWidth+1&&button.clientHeight>=44;
        });
      }));
      if(width===1440)await capture('agent-preview');
    }
    await preview.press('Space');
    check('收起预览不产生草稿或业务写入',!await locate('.onboarding-example p:visible').count()&&
      !creations.length&&!writes.length&&!await page.evaluate(()=>!!readAgentDraft()));
    await sizes(1280,'light','100%',900);
    await locate('[data-nav=agents]').click();await locate('#agents-example-notice').waitFor();await stable();
    await locate('#agents-example-notice').press('Enter');await agentReady();await redraw();
    check('空智能体目录使用相同的可编辑示例',await locate('#agent-name').inputValue()==='通知润色助手'&&
      (await locate('#agent-prompt').inputValue()).includes('发送前核对'));
    await page.keyboard.press('Escape');await settle();
    check('退出示例返回智能体目录的原按钮',await active()==='agents-example-notice'&&!creations.length);
    await home();
    const create=locate('#workbench-create-agent');
    const prompts={};
    for(const [key,name,keyword] of [['meeting','会议纪要助手','负责人'],['weekly','周报助手','下周计划'],['notice','通知润色助手','发送前核对']]){
      const id='workbench-example-'+key;
      if(key==='weekly')await page.route('**/api/agent-definition-default?**',route=>route.fulfill({status:503,json:{error:'默认配置暂不可用'}}),{times:1});
      await locate('#'+id).focus();await page.keyboard.press('Enter');
      if(key==='weekly')await locate('[data-agent-opening-retry]').click();
      await agentReady();
      prompts[key]=await locate('#agent-prompt').inputValue();
      check(name+' 只填入可编辑的示例，不改变运行方式',await active()==='agent-name'&&await locate('#agent-name').inputValue()===name&&
        prompts[key].includes(keyword)&&await locate('#agent-runtime').inputValue()==='mock'&&(await locate('#agent-form-state').innerText()).includes('示例'));
      if(key==='weekly')await capture('weekly-agent');
      await redraw();await page.keyboard.press('Escape');await settle();
      check(name+' 关闭后返回原示例，不产生写入或草稿',await active()===id&&!creations.length&&!writes.length&&!await page.evaluate(()=>!!readAgentDraft()));
    }
    await create.focus();await page.keyboard.press('Enter');await agentReady();
    check('常规创建入口不会带入上一个示例',!await locate('#agent-name').inputValue()&&!await locate('#agent-description').inputValue()&&!Object.values(prompts).includes(await locate('#agent-prompt').inputValue()));
    await redraw();await locate('#agent-dialog .dialog-head [data-close]').click();await settle();
    check('后台重绘后关闭智能体窗口，焦点回到工作台创建按钮',await active()==='workbench-create-agent');
    const name='项目复盘助手 <内部>';
    await locate('#workbench-example-weekly').click();await agentReady();await locate('#agent-name').fill(name);await locate('#agent-keep-draft').click();
    await page.waitForSelector('#agent-draft-resume');await home();await reload();
    const resumeAgent=locate('#workbench-resume-agent');
    await resumeAgent.waitFor();
    check('恢复草稿优先，隐藏所有示例入口',!await locate('[data-agent-example]').count());
    check('工作台显示本标签页的未保存输入，安全显示名称',await locate('.onboarding-agent').innerText()===name&&await resumeAgent.evaluate(b=>b.classList.contains('primary')));
    await resumeAgent.click();await agentReady();
    check('直接恢复草稿且没有保存为配置',await locate('#agent-name').inputValue()===name&&!await page.evaluate(()=>state.agents.length));
    const next=locate('[data-agent-config-direction="1"]');
    await next.click();await page.waitForSelector('#agent-config-panel-runtime:not([hidden])');
    check('保留修改后的名称与完整示例工作指令',await locate('#agent-prompt').inputValue()===prompts.weekly&&!creations.length);
    await capture('weekly-prompt');
    check('新工作空间可用模拟运行体验完整任务',await locate('#agent-runtime').inputValue()==='mock');
    await next.click();await page.waitForSelector('#agent-config-panel-advanced:not([hidden])');await settle();
    const review=locate('#agent-review-summary');
    check('确认页可直接核对示例用途与完整短指令',await review.innerText().then(t=>t.includes('提炼进展')&&t.includes(prompts.weekly)));
    await capture('weekly-review');
    await locate('[data-agent-review-field="agent-description"]').click();await settle();
    check('修改用途自动打开折叠项并聚焦输入框',await active()==='agent-description'&&await locate('#agent-description').isVisible());
    const revised='每周进展汇总 <内部> & 下一步';
    await locate('#agent-description').fill(revised);
    await locate('#agent-config-tab-advanced').click();await settle();
    check('确认页同步修改并且只以纯文本显示',await review.innerText().then(t=>t.includes(revised))&&!creations.length);
    await locate('[data-agent-review-field="agent-prompt"]').press('Enter');await settle();
    check('键盘返回指令编辑，保留工作要求及帮助文字与计数关联',await active()==='agent-prompt'&&await locate('#agent-prompt').inputValue()===prompts.weekly&&
      await locate('#agent-prompt').evaluate(el=>['agent-prompt-meter','agent-prompt-guidance'].every(id=>el.getAttribute('aria-describedby').split(' ').includes(id)&&document.getElementById(id))));
    await next.click();await locate('#agent-save').click();
    const use=locate('[data-agent-saved-use]');await use.waitFor();await stable();
    const agentId=await use.getAttribute('data-agent-saved-use'),triggerId=await use.getAttribute('id');
    await use.click();await taskReady();await redraw();await closeTask();
    check('保存后开始使用再取消，返回保存回执入口',await active()===triggerId);
    await home();await locate('#workbench-first-task').waitFor();
    check('一个可用智能体时展示真实名称、版本和运行方式',await locate('.onboarding-agent').innerText()===name&&/模拟运行 · v1/.test(await locate('.onboarding-description').innerText())&&await locate('.onboarding-steps li:nth-child(2)').getAttribute('aria-current')==='step');
    await measure('#workbench-first-task',1024,'light','200%');await capture('ready-large');
    await sizes(1280,'dark','100%',900);
    const first=locate('#workbench-first-task'),goal=locate('#task-goal'),agent=locate('#task-agent'),start=locate('#task-start');
    await first.click();await taskReady();await capture('first-dialog');
    check('首次任务带入唯一可用智能体，提示模拟运行且未提交',await agent.inputValue()===agentId&&await active()==='task-goal'&&(await locate('#task-intro').innerText()).includes('不会调用真实模型')&&!writes.length);
    await redraw();await closeTask();check('任务窗口关闭后返回第一项任务入口',await active()==='workbench-first-task');
    // A second user can change the catalog between seeing the CTA and opening the form.
    const other=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:'reduce'});
    other.on('pageerror',error=>errors.push(error.message));other.setDefaultTimeout(8000);
    await other.goto(url+'/#/agents');await other.locator('.agent-directory-head [data-action=new-agent]').click();
    await other.locator('#agent-name').fill('临时助手');
    const otherNext=other.locator('[data-agent-config-direction="1"]');
    await otherNext.click();await otherNext.click();
    let otherId,agentWrites=0;
    await other.route('**/api/agents',async route=>{
      agentWrites++;const response=await route.fetch();otherId=(await response.json()).id;await route.abort('failed');
    });
    await other.locator('#agent-save').click();await other.locator('[data-agent-save-review]').waitFor();
    await other.locator('#agent-keep-draft').click();await other.locator('#agent-draft-resume').waitFor();
    await other.locator('[data-nav="workbench"]').click();await other.locator('#workbench-resume-agent').waitFor();
    check('智能体已保存但回执丢失时工作台仍有核对入口',(await other.locator('#workbench-resume-agent').innerText()).includes('核对')&&!!otherId);
    await other.locator('#workbench-resume-agent').click();await other.locator('[data-agent-save-review]').click();
    await other.locator('[data-agent-save-use]').click();await other.locator('.agent-detail-header').waitFor();
    check('核对保存回执不会再次创建智能体',agentWrites===1&&await other.evaluate(id=>state.selected===id,otherId));
    await first.click();await taskReady();
    check('目录新增第二个可用智能体后不代选，也不展示通用示例',await agent.inputValue()===''&&await locate('#task-agent option').count()===3&&await locate('#task-example-options').isHidden());
    await closeTask();await reload();
    check('多个智能体时引导手动选择',!await first.getAttribute('data-onboarding-agent')&&(await locate('.onboarding-description').innerText()).includes('2 个可用智能体'));
    await other.goto(url+'/#/agents/'+otherId);await other.locator('.agent-detail-inspector>summary').click();
    await other.locator('[data-archive-agent]').click();
    await other.waitForFunction(id=>state.agents.some(a=>a.id===id&&a.archived)&&!agentArchivePending(id),otherId);await other.close();
    await reload();await first.waitFor();
    check('归档项不计入可用选择',await first.getAttribute('data-onboarding-agent')===agentId);
    // While the form is open, an edit in a separate browser must not silently change what gets submitted.
    await first.click();await taskReady();await goal.fill('整理今天的会议记录。');await saved();
    const editor=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:'reduce'});
    editor.on('pageerror',error=>errors.push(error.message));editor.setDefaultTimeout(8000);
    await editor.goto(url+'/#/agents/'+agentId);
    await editor.locator('[data-edit-agent]').first().click();await editor.locator('#agent-name').fill('复盘助手（更新后）');
    const advance=editor.locator('[data-agent-config-direction="1"]');
    await advance.click();await advance.click();await editor.locator('#agent-save').click();
    await editor.locator('[data-agent-saved-use]').waitFor();await editor.close();
    await page.evaluate(()=>refresh());await locate('#task-agent-change button').waitFor();
    await sizes(1024,'light','200%');await start.click();await capture('version-change-large');await sizes(1280,'light','100%',900);
    check('配置变化时保留原选项，阻止未确认的新版本被提交',!writes.length&&await locate('#task-agent-change button').evaluate(b=>document.activeElement===b)&&(await locate('#task-agent-info').innerText()).includes('v1')&&(await locate('#task-agent-change span').innerText()).includes('v2'));
    await locate('#task-agent-change button').click();await saved();
    check('更新后看到新版本并保留输入，仍需手动开始',!writes.length&&await goal.inputValue()==='整理今天的会议记录。'&&await locate('#task-agent-change').isHidden()&&(await locate('#task-agent-info').innerText()).includes('v2')&&(await locate('#task-agent-selected').innerText()).includes('更新后'));
    await closeTask();await locate('#workbench-discard-task').click();await locate('#confirm-submit').click();
    await locate('.draft-resume').waitFor({state:'detached'});await settle();
    await page.route('**/api/runtime-config',route=>route.fulfill({status:503,json:{error:'运行配置暂不可用'}}),{times:1});
    await first.click();await locate('#task-opening-retry').waitFor();await redraw();
    await page.keyboard.press('Escape');await settle();
    check('任务配置请求失败时可以取消并返回原入口',await active()==='workbench-first-task'&&!await first.isDisabled());
    await first.click();await taskReady();
    await locate('#task-example-options summary').click();await capture('examples');
    const example=locate('[data-task-example]').first(),exampleText=await example.innerText();
    check('按保存的周报指令优先推荐匹配目标，仍可选择另外两个示例',exampleText.includes('周报')&&await locate('[data-task-example]').count()===3);
    await example.focus();await page.keyboard.press('Enter');await saved();
    check('键盘选用示例仅填写输入并保存草稿，仍需明确启动',await goal.inputValue()===exampleText&&await active()==='task-goal'&&!writes.length&&await locate('#task-example-options').isHidden());
    const longGoal='周会记录 <草稿>\n'+'请列出未决事项和依赖。'.repeat(150)+'保留末尾内容';
    await goal.fill(longGoal);await saved();
    await example.evaluate(b=>b.click());
    check('示例不会覆盖已有目标',await goal.inputValue()===longGoal);
    await closeTask();await reload();
    for(const theme of ['light','dark'])for(const scale of ['100%','200%'])await measure('#workbench-resume-task',1024,theme,scale);
    await capture('long-draft');
    check('长草稿展示两行预览并且安全展示标签文本',await locate('.draft-resume-preview').evaluate(e=>e.scrollHeight>e.clientHeight&&e.clientHeight<=parseFloat(getComputedStyle(e).lineHeight)*2+1&&!e.childElementCount&&e.textContent.includes('<草稿>')));
    await locate('#workbench-resume-task').click();await taskReady();
    check('恢复草稿保留完整目标和原智能体',await goal.inputValue()===longGoal&&await agent.inputValue()===agentId&&await locate('#task-example-options').isHidden());
    await redraw();await closeTask();check('草稿窗口关闭焦点回到继续设置',await active()==='workbench-resume-task');
    const discard=locate('#workbench-discard-task');
    await discard.click();await redraw();await page.keyboard.press('Escape');await settle();
    check('放弃确认取消后恢复焦点且保留草稿',await active()==='workbench-discard-task'&&await locate('#workbench-resume-task').isVisible());
    await discard.click();await locate('#confirm-submit').click();await locate('.draft-resume').waitFor({state:'detached'});await settle();
    check('放弃后恢复首要入口和焦点',await active()==='workbench-first-task'&&await first.evaluate(b=>b.classList.contains('primary')));
    await sizes(1280,'light','100%',900);
    await first.click();await taskReady();await goal.fill(exampleText);await saved();
    let accepted;
    await page.route('**/api/tasks',async route=>{
      const response=await route.fetch();accepted=await response.json();
      await route.abort('failed');
    },{times:1});
    await start.click();await locate('#task-submission-review').waitFor();
    check('模拟服务端已受理但浏览器未收到回执',accepted?.run?.run_id&&writes.length===1&&accepted.submission.request_id===writes[0].request_id);
    await reload();await locate('#workbench-review-task').waitFor();await capture('submission-recovery');
    check('刷新优先提示核对提交，无自动重发',await locate('#workbench-review-task').evaluate(b=>b.classList.contains('primary'))&&await locate('#workbench-new-task').evaluate(b=>!b.classList.contains('primary'))&&await locate('#workbench-resume-task').count()===0&&writes.length===1);
    await sizes(1024,'dark','200%');await capture('submission-large');check('大字号时核对入口完整出现在首屏',await locate('#workbench-review-task').evaluate(b=>b.getBoundingClientRect().bottom<=innerHeight));
    await locate('#workbench-review-task').click();await taskReady();await capture('review-large');
    check('聚焦核对操作，锁定开始按钮并保留目标',await active()==='task-submission-review'&&await start.isDisabled()&&await goal.inputValue()===exampleText);
    await locate('#task-submission-review').click();await locate('#task-submission-open').waitFor();await capture('reviewed-large');
    check('核对完成后操作获得焦点、未被底栏遮挡且原提交摘要放大',await page.evaluate(()=>{
      const button=document.querySelector('#task-submission-open'),rect=button.getBoundingClientRect();
      return button===document.activeElement&&rect.bottom<=document.querySelector('#create-form .dialog-foot').getBoundingClientRect().top&&
        parseFloat(getComputedStyle(document.querySelector('#task-submission-original-summary')).fontSize)>=26&&
        document.querySelector('#task-draft-progress').innerText.includes('已受理');
    }));
    await page.keyboard.press('Enter');
    await sizes(1280,'light','100%',900);
    await page.waitForSelector('.task-chat-answer');await stable();
    check('核对仅打开已受理的原任务',await page.evaluate(id=>state.detail.run.run_id===id,accepted.run.run_id)&&writes.length===1);
    await locate('#task-chat-input').fill('请按截止时间排序。');await locate('#task-chat-form button[type=submit]').click();
    await locate('.task-chat-answer').nth(1).waitFor();await reload();await locate('.task-chat-answer').nth(1).waitFor();
    check('追问和原任务在刷新后仍属于同一段对话',await page.evaluate(()=>state.detail.conversation.turns.length===2));
    await home();
    check('回到工作台后解除恢复提示，保留正常任务入口',!await locate('.draft-resume,.onboarding').count()&&await locate('#workbench-new-task').evaluate(b=>b.classList.contains('primary')));
    await locate('#workbench-new-task').click();await taskReady();
    check('常规新建不会沿用首次任务选择或示例',await agent.inputValue()===''&&await locate('#task-example-options').isHidden()&&await goal.inputValue()==='');
    await closeTask();
    const secondGoal='把今天的待办整理成表格。';
    await locate('#workbench-new-task').click();await taskReady();await goal.fill(secondGoal);await saved();
    await locate('#task-agent-configure').click();await locate('#task-return-open').waitFor();
    await home();
    check('配置往返中只显示一次继续入口',await locate('#task-return-open').isVisible()&&!await locate('.draft-resume').count());
    await locate('[data-nav="agents"]').click();await locate('.agent-directory-head [data-action=new-agent]').click();await agentReady();
    await locate('#agent-name').fill('第二个助手');await next.click();await next.click();await locate('#agent-save').click();
    await use.waitFor();const newId=await use.getAttribute('data-agent-saved-use');
    await use.click();await taskReady();await saved();
    check('使用新保存的智能体返回任务后保留目标并保存原来为空的选择',newId!==agentId&&await agent.inputValue()===newId&&await goal.inputValue()===secondGoal&&await page.evaluate(id=>state.savedTaskDraft.draft.agent_id===id,newId));
    await closeTask();await home();await reload();
    await locate('#workbench-resume-task').click();await taskReady();
    check('重新打开配置往返草稿时选择和目标保持一致',await agent.inputValue()===newId&&await goal.inputValue()===secondGoal&&writes.length===1);
    await closeTask();
    await locate('#workbench-resume-task').click();await taskReady();
    await locate('#task-agent-configure').click();await agentReady();
    await locate('#agent-dialog .dialog-head [data-close]').click();
    await locate('.agent-directory-head [data-action=new-agent]').click();await agentReady();
    await locate('#agent-name').fill('另一位助手');await next.click();await next.click();await locate('#agent-save').click();
    await use.waitFor();const alternative=await use.getAttribute('data-agent-saved-use');
    await use.click();await taskReady();
    check('原有选择不会被后来保存的其他智能体替换',alternative!==newId&&await agent.inputValue()===newId&&await goal.inputValue()===secondGoal);
    await closeTask();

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
