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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-task-creation-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-creation', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    const goal=page.locator('#task-goal'),start=page.locator('#task-start'),configure=page.locator('#task-agent-configure');
    const activeId=()=>page.evaluate(()=>document.activeElement.id);
    const saved=()=>page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty);
    let writes=[];
    page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/tasks')writes.push(request.postDataJSON());});

    await page.evaluate(()=>newTask());
    check('没有智能体时直接提供并聚焦创建入口',await activeId()==='task-agent-configure'&&await configure.innerText()==='创建智能体'&&(await page.locator('#task-agent-info').innerText()).includes('目标会保留'));
    await start.click();
    check('空目标校验给出具体说明并定位输入',await activeId()==='task-goal'&&(await page.locator('#task-goal-hint-error').innerText()).includes('任务目标')&&writes.length===0);
    await page.locator('#create-form .dialog-foot [data-close]').click();
    await page.evaluate(()=>newTask());
    check('关闭后重新新建不残留校验错误',await goal.getAttribute('aria-invalid')===null&&!await page.locator('#create-form .field-validation-error').count()&&await page.locator('#create-error').isHidden());
    check('清理错误后保留帮助与计数关联',(await goal.getAttribute('aria-describedby')).includes('task-goal-help')&&(await goal.getAttribute('aria-describedby')).includes('task-goal-meter')&&!(await goal.getAttribute('aria-describedby')).includes('hint-error'));

    const originalGoal='请整理项目本周进展、未解决的问题和下周计划。';
    await goal.fill(originalGoal);
    await saved();
    await start.click();
    check('没有可用智能体时说明恢复方法并定位创建入口',await activeId()==='task-agent-configure'&&(await page.locator('#task-agent-hint-error').innerText()).includes('请先创建')&&await goal.inputValue()===originalGoal&&writes.length===0);
    await configure.click();
    await page.waitForSelector('#task-return-open');
    check('配置往返保留原始目标',await page.evaluate(()=>taskJourney.returnToTask)&&await goal.inputValue()===originalGoal);
    await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      await api('/api/agents',{name:'项目复盘助理',description:'整理进展、决策与待办。',runtime:'mock',model:'',options:{},prompt:'请整理简短检查结果。',skills:[],mcp_servers:[],revision:0,definition});
      await refresh();
    });
    await page.locator('#task-return-open').click();
    await page.waitForSelector('#create-dialog[open]');
    await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.draftSaving);
    await start.click();
    check('已有智能体但未选择时提示选择',await activeId()==='task-agent-picker'&&await page.locator('#task-agent-hint-error').innerText()==='请选择一个执行智能体。');
    await page.locator('#task-agent').selectOption({label:'项目复盘助理'});
    await saved();
    check('修正选择后自动移除原校验，并保留目标',!await page.locator('#task-agent-hint-error').count()&&await page.locator('#create-error').isHidden()&&await goal.inputValue()===originalGoal);

    // Reopen without requesting restoration, then use the actual saved-draft
    // recovery action after triggering a validation error in the fresh fields.
    await page.reload();
    await page.waitForFunction(()=>state.connected&&!state.busy);
    await page.evaluate(()=>newTask());
    await page.waitForSelector('#task-draft-restore');
    await start.click();
    check('已有草稿不自动覆盖新建表单',await goal.inputValue()===''&&await page.locator('#task-goal-hint-error').isVisible());
    await page.locator('#task-draft-restore').click();
    check('采用保存草稿时清理已经失效的校验提示',await goal.inputValue()===originalGoal&&!await page.locator('#create-form .field-validation-error').count()&&await page.locator('#create-error').isHidden()&&await goal.getAttribute('aria-invalid')===null);

    await goal.fill(' \n\t ');
    await saved();
    await start.click();
    check('仅空白的目标被阻止且没有创建请求',(await page.locator('#task-goal-hint-error').innerText()).includes('请填写任务目标')&&writes.length===0);
    await goal.fill(originalGoal);
    await saved();
    check('修正目标后移除错误而不丢失帮助信息',!await page.locator('#task-goal-hint-error').count()&&(await goal.getAttribute('aria-describedby')).includes('task-goal-help'));
    await page.evaluate(()=>{
      const field=document.getElementById('task-agent'),option=new Option('原选择（当前不可用）','removed-agent');option.disabled=true;field.add(option);field.value=option.value;updateCompactTask();
    });
    await start.click();
    check('失效的历史选择有专门的重新选择说明',(await page.locator('#task-agent-hint-error').innerText()).includes('原智能体已不可用')&&writes.length===0);
    await page.locator('#task-agent').selectOption({label:'项目复盘助理'});
    await saved();

    let release;
    await page.route('**/api/tasks',async route=>{
      await new Promise(resolve=>{release=resolve;});
      await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'验收用服务暂时不可用'})});
    });
    await start.click();
    await page.waitForFunction(()=>taskJourney.saving);
    check('提交等待明确显示创建状态而非草稿状态',await page.locator('#task-start-label').innerText()==='正在创建…'&&(await page.locator('#task-draft-progress').innerText()).includes('正在创建任务')&&await page.locator('#task-draft-progress').getAttribute('data-state')==='submitting');
    check('等待中目标只读可聚焦，执行配置与重复提交被锁定',await goal.evaluate(el=>el.readOnly&&!el.disabled)&&await page.locator('#task-agent').isDisabled()&&await start.isDisabled()&&await start.getAttribute('aria-busy')==='true');
    await goal.focus();
    await goal.press('ControlOrMeta+A');
    check('等待中仍能选择完整目标用于阅读复制',await goal.evaluate(el=>el.selectionStart===0&&el.selectionEnd===el.value.length)&&await activeId()==='task-goal');
    await goal.press('x');
    check('等待期间键盘不能改变冻结的目标',await goal.inputValue()===originalGoal);
    await page.evaluate(()=>document.getElementById('create-form').requestSubmit());
    await configure.click();
    check('重复提交和配置操作不会创建新请求或离开当前表单',writes.length===1&&await page.locator('#create-dialog').evaluate(el=>el.open)&&await page.evaluate(()=>taskJourney.saving));
    await page.screenshot({path:path.join(output,'task-create-pending.png')});
    for(let n=0;!release&&n<100;n++)await delay(10);
    assert.ok(release,'Delayed create request was captured');release();
    await page.waitForSelector('#task-submission-review');
    await page.waitForFunction(()=>!taskJourney.saving);
    check('提交失败后恢复目标编辑，原输入与核对入口保留',!await goal.evaluate(el=>el.readOnly||el.disabled)&&await goal.inputValue()===originalGoal&&await page.locator('#task-submission-review').isVisible());
    check('失败后按钮和底栏不再显示创建中',await page.locator('#task-start-label').innerText()==='开始任务'&&await page.locator('#task-draft-progress').getAttribute('data-state')!=='submitting'&&await start.isDisabled());
    await page.unroute('**/api/tasks');
    await page.locator('#task-submission-review').click();
    await page.waitForFunction(()=>!taskJourney.submissionReviewing&&!!taskJourney.submissionIssue?.absent);
    await page.locator('#task-submission-retry').click();
    await page.waitForSelector('.task-chat-answer');
    check('核对后重试沿用原提交编号并完成真实任务',writes.length===2&&writes[0].request_id===writes[1].request_id&&writes[1].goal===originalGoal);
    check('失败恢复没有重复创建任务',await page.evaluate(async()=>{const data=await api('/api/runs');return data.counts.total===1;}));

    await page.evaluate(()=>newTask());
    check('成功后下一次新建恢复可编辑的初始状态',!await goal.evaluate(el=>el.readOnly||el.disabled)&&!await page.locator('#create-form .field-validation-error').count()&&await page.locator('#task-start-label').innerText()==='开始任务');
    const longGoal=Array.from({length:45},(_,i)=>'第'+(i+1)+'项：整理本周变化、尚未解决的问题以及下一步的负责人。').join('\n');
    await goal.fill(longGoal);
    await page.locator('#task-agent').selectOption({label:'项目复盘助理'});
    await saved();
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;},scale);
          const metrics=await page.evaluate(()=>{
            const dialog=document.getElementById('create-dialog'),head=dialog.querySelector('.dialog-head'),foot=dialog.querySelector('.dialog-foot'),body=dialog.querySelector('.simple-task-body'),start=document.getElementById('task-start');
            const r=dialog.getBoundingClientRect(),h=head.getBoundingClientRect(),f=foot.getBoundingClientRect(),s=start.getBoundingClientRect(),b=body.getBoundingClientRect();
            return {inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight,bodyHeight:b.height,separate:h.bottom<=b.top+1&&b.bottom<=f.top+1,action:s.bottom<=r.bottom&&s.left>=r.left&&s.right<=r.right,overflow:dialog.scrollWidth>dialog.clientWidth,goalScrollable:document.getElementById('task-goal').scrollHeight>document.getElementById('task-goal').clientHeight};
          });
          check(theme+' / '+width+' / '+scale+'：长目标可滚动，表头和底栏持续可见',metrics.inside&&metrics.bodyHeight>=140&&metrics.separate&&metrics.action&&!metrics.overflow&&metrics.goalScrollable);
          geometry.push({theme,width,scale,...metrics});
        }
      }
      await page.setViewportSize({width:1024,height:768});
      await configure.scrollIntoViewIfNeeded();
      check(theme+'：大字号下可到达智能体配置入口',await configure.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));}));
      await page.screenshot({path:path.join(output,'task-create-large-'+theme+'.png')});
    }
    await page.evaluate(()=>{
      const body=document.querySelector('.simple-task-body'),field=document.getElementById('task-goal');
      body.scrollTop=body.scrollHeight;field.setSelectionRange(100,150);field.scrollTop=240;
      window.auditMeterReading={outer:body.scrollTop,inner:field.scrollTop,start:field.selectionStart,end:field.selectionEnd};refreshFormControls();
    });
    await page.waitForFunction(()=>!controlsQueued);
    check('自动调整目标高度和字数统计不会移动外层阅读位置',await page.evaluate(()=>{
      const body=document.querySelector('.simple-task-body'),field=document.getElementById('task-goal'),r=auditMeterReading;
      return r.outer>0&&Math.abs(body.scrollTop-r.outer)<2&&Math.abs(field.scrollTop-r.inner)<2&&field.selectionStart===r.start&&field.selectionEnd===r.end;
    }));
    check('长目标经过缩放与滚动后仍完整保留',await goal.inputValue()===longGoal);
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));
    console.log('Evidence: '+output);
  } finally {
    if(browser)await browser.close();
    if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
