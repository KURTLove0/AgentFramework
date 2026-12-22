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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-task-reuse-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-reuse', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    const writes=[];
    page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/tasks')writes.push(request.postDataJSON());});
    await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      window.auditPayload={name:'交付复盘与项目协作智能体（原配置）',description:'核对交付与依赖。',runtime:'mock',model:'',options:{},prompt:'给出简短整理结果。',skills:[],mcp_servers:[],revision:0,definition};
      await api('/api/agents',auditPayload);
      window.auditAgent=(await api('/api/agents?view=catalog')).agents[0];
      await api('/api/agents',{...auditPayload,name:'另一位项目助理'});
      window.auditOther=(await api('/api/agents?view=catalog')).agents.find(a=>a.id!==auditAgent.id);
      window.auditGoal='梳理本月交付进展与跨部门依赖，列出需要下周继续跟进的问题。';
      const packet=await api('/api/tasks',{goal:auditGoal,agent_id:auditAgent.id,agent_revision:auditAgent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      window.auditTask=packet.run.run_id;navigate('runs',auditTask);
    });
    await page.waitForSelector('.task-chat-answer');
    const sourceId=await page.evaluate(()=>auditTask),agentId=await page.evaluate(()=>auditAgent.id),otherId=await page.evaluate(()=>auditOther.id);
    const sourceName='十月项目复盘 <script> 与十一月交付准备（上海项目组及跨部门协作）';
    await page.locator('#task-chat-input').fill('追加要求：为下周会议准备摘要。');
    await page.locator('#task-chat-form button[type="submit"]').click();
    await page.waitForFunction(()=>state.detail?.conversation?.turns.length===2&&state.detail.conversation.status==='SUCCEEDED');
    await page.evaluate(async name=>{
      await api('/api/tasks/'+auditTask+'/name',{name,revision:0});
      await api('/api/agents/'+auditAgent.id,{...auditPayload,name:'交付复盘与项目协作智能体（新配置）',prompt:'按照新版要求给出简短检查结果。',revision:auditAgent.revision});
      await refresh();
    },sourceName);
    const openReuse=async()=>{
      const trigger=page.locator('#task-thread-properties [data-action="copy-run"]');
      if(!await trigger.isVisible())await page.locator('.task-properties-toggle').click();
      await trigger.click();await page.waitForSelector('#create-dialog[open]');
    };
    const ready=()=>page.waitForFunction(()=>!taskJourney.draftSaving&&!taskJourney.saving);
    const goal=page.locator('#task-goal'),agent=page.locator('#task-agent'),version=page.locator('#task-source-version');
    await openReuse();
    check('复用窗口明确显示操作与可辨认的来源名称',await page.locator('#create-title').innerText()==='基于任务新建'&&await page.locator('#task-source-summary strong').textContent()===sourceName);
    check('名称中的标记按文字呈现',!await page.locator('#task-source-note script').count());
    check('只带入初始目标，后续对话没有混入输入',await goal.inputValue()===await page.evaluate(()=>auditGoal)&&!(await goal.inputValue()).includes('追加要求'));
    check('智能体选择使用最新保存名称与版本',await agent.inputValue()===agentId&&(await page.locator('#task-agent-selected').innerText()).includes('新配置'));
    check('配置变化提示与智能体字段关联，清楚区分原版本和本次版本',(await version.innerText()).includes('原任务 v1，本次 v2')&&await version.getAttribute('data-tone')==='warning'&&(await agent.getAttribute('aria-describedby')).includes('task-source-version'));
    await page.locator('#task-source-summary').focus();await page.keyboard.press('Enter');
    check('键盘展开可核对完整名称、冻结的原智能体和运行编号',(await page.locator('.task-source-details dl').innerText()).includes(sourceName)&&(await page.locator('.task-source-details dl').innerText()).includes('原配置） · v1')&&(await page.locator('.task-source-details dl').innerText()).includes(sourceId));
    await page.evaluate(()=>updateCompactTask());
    check('配置摘要重绘不收起来源，也不丢失键盘焦点',await page.locator('.task-source-details').getAttribute('open')!==null&&await page.evaluate(()=>document.activeElement.id==='task-source-summary'));
    const popupPromise=page.context().waitForEvent('page');
    await page.locator('#task-source-open').click();const popup=await popupPromise;
    await popup.waitForURL(url=>url.hash==='#/runs/'+sourceId);
    check('来源可在新标签页核对，原表单与空间上下文保留',new URL(popup.url()).searchParams.get('workspace_id')==='workspace-default'&&await goal.inputValue()===await page.evaluate(()=>auditGoal)&&await page.locator('#create-dialog').evaluate(el=>el.open));
    await popup.close();await page.locator('#task-source-summary').focus();await page.keyboard.press('Space');
    await agent.selectOption(otherId);
    check('切换执行者有明确说明，来源与目标保持不变',(await version.innerText()).includes('改用其他智能体')&&await page.evaluate(id=>taskJourney.sourceRun.run_id===id,sourceId)&&await goal.inputValue()===await page.evaluate(()=>auditGoal));
    await agent.selectOption('');
    check('主动清空选择不误报原智能体已不可用',(await version.innerText()).includes('请选择本次执行')&&await version.getAttribute('data-tone')==='info');
    await agent.selectOption(agentId);await page.evaluate(()=>saveTaskDraft());await ready();
    await page.locator('#task-agent-configure').click();
    await page.waitForSelector('#agent-dialog[open]');
    await page.locator('#agent-dialog .dialog-head [data-close]').click();
    await page.locator('#task-return-open').click();await page.waitForSelector('#create-dialog[open]');
    check('配置往返保留来源名称、初始目标和版本比较',await page.locator('#task-source-summary strong').textContent()===sourceName&&await goal.inputValue()===await page.evaluate(()=>auditGoal)&&(await version.innerText()).includes('原任务 v1，本次 v2'));
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;document.getElementById('task-return-note').hidden=true;document.querySelector('.simple-task-body').scrollTop=0;},scale);
          const metrics=await page.evaluate(()=>{
            const d=document.getElementById('create-dialog'),source=document.getElementById('task-source-note'),body=d.querySelector('.simple-task-body'),foot=d.querySelector('.dialog-foot'),goal=document.getElementById('task-goal'),summary=document.getElementById('task-source-summary'),v=document.getElementById('task-source-version');
            const r=d.getBoundingClientRect(),f=foot.getBoundingClientRect(),b=body.getBoundingClientRect(),g=goal.getBoundingClientRect();
            return {overflow:d.scrollWidth>d.clientWidth||body.scrollWidth>body.clientWidth,inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight,bodyHeight:b.height,summaryHeight:summary.clientHeight,sourceHeight:source.clientHeight,goalVisible:g.top<f.top-40,fonts:[summary.querySelector('strong'),source.querySelector('.task-source-scope'),v].map(el=>parseFloat(getComputedStyle(el).fontSize)),footerClear:b.bottom<=f.top+1};
          });
          geometry.push({theme,width,scale,...metrics});
          check(theme+' / '+width+' / '+scale+'：来源可读，目标可见，固定底栏不遮挡表单',!metrics.overflow&&metrics.inside&&metrics.bodyHeight>=300&&metrics.summaryHeight>=44&&metrics.sourceHeight<=300&&metrics.goalVisible&&metrics.fonts.every(f=>f>=(scale==='200%'?26:13))&&metrics.footerClear);
        }
      }
      await page.setViewportSize({width:1024,height:768});
      await page.screenshot({path:path.join(output,'task-reuse-large-'+theme+'.png')});
      await page.locator('#task-source-summary').focus();await page.keyboard.press('Enter');
      await page.locator('#task-source-open').focus();
      check(theme+'：完整来源与新标签入口可用键盘到达且不溢出',await page.locator('#task-source-open').evaluate(el=>{const r=el.getBoundingClientRect(),d=document.getElementById('create-dialog');return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))&&d.scrollWidth<=d.clientWidth;}));
      await page.screenshot({path:path.join(output,'task-reuse-expanded-'+theme+'.png')});
      await page.locator('#task-source-summary').focus();await page.keyboard.press('Enter');
    }
    await page.evaluate(()=>{document.documentElement.style.fontSize='100%';});
    await page.locator('#create-dialog .dialog-head [data-close]').click();
    await page.evaluate(id=>navigate('runs',id),sourceId);await page.waitForSelector('.task-chat-answer');
    await page.evaluate(async()=>{
      const current=(await api('/api/agents?view=catalog')).agents.find(a=>a.id===auditAgent.id);
      await api('/api/agents/'+current.id+'/archive',{revision:current.revision,archived:true});
      const saved=await api('/api/task-draft');
      await api('/api/task-draft',{revision:saved.revision,draft:{domain_pack_ref:'general-assistant@1.0.0',goal:'另一份独立任务草稿',change_id:'',agent_id:auditOther.id,agent_revision:auditOther.revision,planner:'mock',max_steps:24,max_wall_seconds:120,step:0}});
      await refresh();
    });
    await openReuse();
    check('原智能体失效时不自动换人，提示就近说明恢复方式',await agent.inputValue()===''&&(await version.innerText()).includes('原智能体已不可用')&&await version.getAttribute('data-tone')==='warning');
    check('已有独立草稿不会覆盖复用目标或来源',await goal.inputValue()===await page.evaluate(()=>auditGoal)&&await page.locator('#task-draft-status').isVisible()&&await page.evaluate(id=>taskJourney.sourceRun.run_id===id&&!taskJourney.ownsDraft,sourceId));
    await goal.fill('这次尚未提交的修改');await agent.selectOption(otherId);
    await page.locator('#create-dialog .dialog-head [data-close]').click();await page.waitForSelector('#confirm-dialog[open]');
    await page.locator('#confirm-submit').click();await page.waitForFunction(()=>!document.getElementById('create-dialog').open);
    check('取消复用并放弃本页修改，独立保存草稿仍保留',await page.evaluate(async()=>{const saved=await api('/api/task-draft');return saved.draft.goal==='另一份独立任务草稿';}));
    await page.waitForFunction(()=>document.activeElement?.dataset.action==='copy-run');
    check('取消后键盘焦点回到原复用入口',await page.evaluate(()=>document.activeElement?.dataset.action==='copy-run'));
    await openReuse();await agent.selectOption(otherId);
    const nextGoal='用另一位智能体重新整理交付进展，并突出下周需要确认的依赖。';
    await goal.fill(nextGoal);
    const beforeWrites=writes.length;
    await page.route('**/api/tasks',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'验收用创建失败'})}));
    await page.locator('#task-start').click();await page.waitForSelector('#task-submission-review');
    check('失败后本页目标、所选智能体和来源关系完整保留',await goal.inputValue()===nextGoal&&await agent.inputValue()===otherId&&await page.evaluate(id=>taskJourney.sourceRun.run_id===id,sourceId));
    await page.unroute('**/api/tasks');
    await page.locator('#task-submission-review').click();await page.waitForFunction(()=>!taskJourney.submissionReviewing&&!!taskJourney.submissionIssue?.absent);
    await page.locator('#task-submission-retry').click();
    await page.waitForFunction(id=>!document.getElementById('create-dialog').open&&state.selected!==id&&state.detail?.conversation?.id===state.selected&&!state.busy,sourceId);
    await page.waitForSelector('.task-chat-answer');
    const newId=await page.evaluate(()=>taskFavoriteIdentity());
    check('核对重试沿用原请求编号和来源，保留独立草稿',writes.length===beforeWrites+2&&writes[beforeWrites].request_id===writes[beforeWrites+1].request_id&&writes[beforeWrites+1].source_run_id===sourceId&&writes[beforeWrites+1].clear_draft===false);
    check('新任务只有新目标及新一轮对话，原任务历史仍独立',newId!==sourceId&&await page.evaluate(async id=>state.detail.conversation.turns.length===1&&state.detail.conversation.goal.includes('用另一位智能体')&&(await api('/api/runs/'+id)).conversation.turns.length===2,sourceId));
    check('创建成功仍保留独立设置草稿',await page.evaluate(async()=> (await api('/api/task-draft')).draft.goal==='另一份独立任务草稿'));
    await page.evaluate(()=>newTask());await page.waitForSelector('#create-dialog[open]');
    check('普通新建不残留来源、版本描述或复用标题',await page.locator('#create-title').innerText()==='新建任务'&&await page.locator('#task-source-note').isHidden()&&await version.textContent()===''&&await goal.inputValue()===''&&await page.locator('#task-intro').isVisible());
    await page.locator('#create-dialog .dialog-head [data-close]').click();

    // Recovery stores the source identity, not an invented frozen profile.
    await page.evaluate(async()=>{
      const saved=await api('/api/task-draft');
      await api('/api/task-draft',{revision:saved.revision,draft:{...saved.draft,source_run_id:auditTask}});
      await newTask({restoreDraft:true});
    });
    check('恢复只有来源编号的草稿不把当前目录冒充原配置',(await version.innerText()).includes('原任务配置可打开来源任务核对')&&await version.getAttribute('data-tone')==='info'&&await page.locator('#task-source-summary strong').textContent()===sourceId);
    await page.locator('#task-source-summary').click();
    check('缺少原配置时仍能打开正确来源核对',(await page.locator('.task-source-details dl').innerText()).includes('原配置尚未读取')&&(await page.locator('#task-source-open').getAttribute('href')).endsWith('#/runs/'+sourceId));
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

