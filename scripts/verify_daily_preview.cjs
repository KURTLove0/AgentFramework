/* Exercise the real daily dispatch boundary with manual, isolated mock plans.
   A second page modifies the workspace between preview and confirmation. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {isDeepStrictEqual:same} = require('node:util');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');

async function createPlan(page, simple = false) {
  await page.evaluate(async simple => {
    const {definition} = await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const long = ['📋 原始材料 <b data-preview-injection>逐份核对</b> & 归档',
      ...Array.from({length:38}, (_, i) => '第 ' + (i + 1) + ' 组，核对项目进展与交接材料，保留责任人、对应日期与原始记录。'),
      '交付编号 ' + 'AB1234'.repeat(32), '末段确认交付回执。'].join('\n');
    const specs = simple ? [['资料员','核实仓储信息。']] : [
      ['华南交付助理' + '与材料审阅'.repeat(8), long],
      ['运单复核员', '北区仓库核验运单和签收情况。'],
      ['协调员', '跟进尚未明确的交付日期。'],
      ['历史专员', '整理历史文档中的待办。']
    ];
    const tasks = [];
    for (const [name,goal] of specs) {
      const agent = await api('/api/agents', {name, description:'资料整理与交付', runtime:'mock', model:'', options:{},
        prompt:'核对交付材料。', skills:[], mcp_servers:[], revision:0, definition});
      tasks.push({agent_id:agent.id, agent_revision:agent.revision, goal, change_id:'daily-preview-' + tasks.length,
        grant:false, consent:true, mcp_consent:true, execution_mode:'conversation'});
    }
    const hour = new Date().getUTCHours();
    const timezone = hour>=15 && hour<=17 ? 'UTC' : 'Asia/Shanghai';
    await api('/api/workspace-schedule', {revision:0, enabled:false, timezone, daily_time:'09:00', auto_start:false, tasks});
    if (!simple) await api('/api/agents/' + tasks[3].agent_id + '/archive', {revision:tasks[3].agent_revision, archived:true});
    navigate('daily');
  }, simple);
  await page.waitForFunction(() => state.view==='daily' && !state.busy && state.dailyOperations?.settings.revision===1);
  await page.locator('#daily-generate').click();
  await page.waitForFunction(() => state.dailyActionFeedback?.phase==='confirmed' &&
    !state.dailyActionFeedback.reading && state.dailyOperations?.plans?.length);
  return page.evaluate(() => state.dailyOperations.plans[0]);
}

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'daily-preview-'));
  const socket = net.createServer();
  await new Promise((resolve,reject) => socket.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'),
    ['-m','agent_framework','--data-dir',path.join(output,'data'),'--tenant','ui-daily-preview',
      'serve','--host','127.0.0.1','--port',String(port),'--principal','reviewer'],
    {cwd:root,stdio:['ignore','pipe','pipe']});
  let browser, page, launchError, serverLog = '';
  server.on('error', error => { launchError = error; });
  for (const stream of [server.stdout,server.stderr]) stream.on('data', data => { serverLog += data; });
  const checks = [], geometry = [], errors = [], requests = [];
  const check = (name, condition) => {
    assert.ok(condition, name);
    checks.push(name);
    console.log('PASS ' + name);
  };
  try {
    for (let i=0; ; i++) {
      if (launchError) throw launchError;
      if (server.exitCode!==null || i>100) throw Error('Test service failed: ' + serverLog);
      try { if ((await fetch(url+'/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER || 'chrome'});
    const context = await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    context.on('page', tab => tab.on('pageerror', error => errors.push(error.message)));
    page = await context.newPage();
    page.setDefaultTimeout(12000);
    const ready = tab => tab.waitForFunction(() => state.connected && !state.busy);
    await page.goto(url);
    await ready(page);
    const plan = await createPlan(page);
    const [first, second, third] = plan.items;
    const peer = await context.newPage();
    await peer.goto(url);
    await ready(peer);
    await page.bringToFront();
    const detail = '/api/daily-plans/' + plan.id;
    const preview = detail + '/preview', dispatch = detail + '/dispatch';
    page.on('request', request => {
      const path = new URL(request.url()).pathname, method = request.method();
      if (path.startsWith('/api/') && (method!=='GET' || path.endsWith('/preview'))) {
        requests.push({path,method,body:method==='POST' ? request.postDataJSON() : null});
      }
    });
    const writes = () => requests.filter(r => r.method!=='GET');
    const read = path => page.evaluate(path => api(path),path);
    const runCount = async () => (await read('/api/runs')).counts.total;
    const at = selector => page.locator(selector);
    const focus = locator => locator.evaluate(node => node===document.activeElement);
    const dialog = at('#daily-preview-dialog'), entry = at('.operations-footer [data-daily-preview]');
    const search = at('[data-daily-search]'), send = at('#daily-dispatch-'+plan.id);
    const row = n => dialog.locator('[data-preview-item="daily-task-'+n+'"]');
    const submit = at('#daily-preview-submit'), refresh = at('#daily-preview-refresh');
    const settled = async () => {
      await page.waitForFunction(() => !controlsQueued);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const display = async (width,height,theme,scale) => {
      await page.setViewportSize({width,height});
      await at('#appearance-select').selectOption(theme,{force:true});
      await page.evaluate(scale => document.documentElement.style.fontSize=scale,scale);
      await settled();
    };
    const capture = async name => {
      await settled();
      const info = await dialog.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const body = node.querySelector('#daily-preview-items');
        const visible = [...node.querySelectorAll('button')].filter(button => button.checkVisibility()).every(button => {
          const r = button.getBoundingClientRect();
          // Row actions scroll with the list. Only the header and footer
          // actions have to stay on screen at every list scroll position.
          if(body.contains(button)){
            const bounds=body.getBoundingClientRect();
            if(r.top<bounds.top||r.bottom>bounds.bottom)return r.height>=44&&r.width<=bounds.width;
          }
          return button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
        const parts = [node,body,...node.querySelectorAll('[data-preview-item], details[open] p, #daily-preview-summary, #daily-preview-context')];
        return {width:innerWidth,height:innerHeight,font:getComputedStyle(document.documentElement).fontSize,
          readingHeight:body.clientHeight,
          visible,inside:rect.left>=-1 && rect.top>=-1 && rect.right<=innerWidth+1 && rect.bottom<=innerHeight+1,
          overflow:Math.max(...parts.map(part => part.scrollWidth-part.clientWidth))};
      });
      geometry.push({name,...info});
      await page.screenshot({path:path.join(output,name+'.png')});
      check(name+' 核对窗口操作按钮可用，任务行与长目标无横向溢出',
        info.inside && info.visible && info.overflow<=1 && info.readingHeight>=72 &&
        info.font===(name.endsWith('-200') ? '32px' : '16px'));
    };
    const readPreview = async (trigger, actions) => {
      const start = requests.length;
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname===preview && r.request().method()==='GET'),
        trigger.press('Enter')
      ]);
      assert.equal(response.status(),200);
      const data = await response.json();
      assert.equal(data.id,plan.id);
      assert.equal(data.schedule_revision,plan.schedule_revision);
      assert.deepEqual(data.items.map(i => [i.id,i.agent_id,i.agent_revision,i.goal,i.action]),
        plan.items.map((i,n) => [i.id,i.task.agent_id,i.task.agent_revision,i.task.goal,actions[n]]));
      await dialog.waitFor();
      await page.waitForFunction(expected => {
        if (document.querySelector('#daily-preview-items')?.getAttribute('aria-busy')==='true') return false;
        const rows = [...document.querySelectorAll('#daily-preview-dialog [data-preview-item]')];
        return rows.length===expected.length && rows.every((row,i) => row.dataset.previewItem==='daily-task-'+(i+1) &&
          row.dataset.previewAction===expected[i]);
      },actions);
      await settled();
      assert.deepEqual(requests.slice(start).map(r => [r.method,r.path]),[['GET',preview]]);
      return data;
    };
    const closed = async opener => {
      await dialog.waitFor({state:'hidden'});
      await settled();
      // A poll can replace the opener between resolving an element handle
      // and testing focus. Match and inspect the live node in a single turn.
      return opener.evaluateAll(nodes => nodes.length===1 && nodes[0]===document.activeElement);
    };
    const hiddenRows = () => dialog.locator('[data-preview-hidden="true"]').evaluateAll(nodes => nodes.map(n => n.dataset.previewItem));
    const changedNotice = async () => {
      const notice = at('#daily-preview-notice');
      return await notice.isVisible() && await focus(notice) && (await notice.innerText()).includes('本次未提交');
    };
    const linksTo = (n,id) => row(n).locator('a').evaluateAll((links,id) =>
      links.some(link => link.hash==='#/workbench/'+encodeURIComponent(id)),id);
    const confirmed = async id => {
      await page.waitForFunction(id => state.dailyActionFeedback?.kind==='dispatch' && state.dailyActionFeedback.identity===id &&
        state.dailyActionFeedback.phase==='confirmed' && !state.dailyActionFeedback.reading && !state.dailyActionFeedback.error,id);
      await settled();
      return read('/api/daily-plans/'+id);
    };
    const original = ['CREATE','CREATE','CREATE','BLOCKED'];
    const duplicate = ['CREATE','DUPLICATE','CREATE','BLOCKED'];
    const changed = ['CREATE','DUPLICATE','BLOCKED','BLOCKED'];
    const complete = ['EXISTING','DUPLICATE','BLOCKED','BLOCKED'];
    await display(1440,900,'light','100%');
    check('真实手动计划含三个可派发项及一个归档受阻项，工作空间尚无任务',
      same(plan.items.map(item => item.status),['READY','READY','READY','BLOCKED']) && !plan.auto_start &&
      await runCount()===0 && (await entry.innerText()).includes('核对派发范围'));
    const initial = await readPreview(entry,original);
    check('键盘进入整份范围核对，四项按计划原序显示且焦点进入弹窗',
      initial.preview_id && await dialog.evaluate(node => node.contains(document.activeElement)) &&
      !(await hiddenRows()).length && await submit.isEnabled() && await submit.isVisible() &&
      (await at('#daily-preview-context').innerText()).includes(plan.day) &&
      (await at('#daily-preview-summary').innerText()).includes('3') && (await row(4).innerText()).includes('归档'));
    const full = row(1).locator('details>summary'), reading = row(1).locator('details [role="region"]');
    await full.press('Enter');
    check('展开完整长目标保留换行、表情、超长编号和 HTML 字面文本',
      await reading.isVisible() && await reading.textContent()===first.task.goal &&
      !await dialog.locator('[data-preview-injection]').count());
    await capture('preview-1440x900-light-100');
    await page.evaluate(() => render());
    await settled();
    check('背景重绘不打断原目标阅读和键盘焦点',await row(1).locator('details[open]').isVisible() && await focus(full));
    await page.keyboard.press('Escape');
    check('退出核对焦点回到新入口，未创建任务或改变计划',
      await closed(entry) && !writes().length && await runCount()===0 && same((await read(detail)).items,plan.items));

    await display(1024,600,'dark','200%');
    await search.fill('北区仓库');
    check('关键词筛选只看到第二项，其余可派发项仍保留派发入口',
      await at('[data-daily-item]').count()===1 && await at('[data-daily-item]').getAttribute('data-daily-item')===second.id &&
      await send.isVisible());
    await readPreview(send,original);
    const hidden = [first.id,third.id,plan.items[3].id];
    check('派发入口拦截隐藏项，标出两个未显示的可派发项和一个受阻项',
      same(await hiddenRows(),hidden) && !writes().length && await runCount()===0 &&
      (await at('#daily-preview-hint').innerText()).includes('筛选隐藏 3 项，预计新建其中 2 项'));
    await capture('preview-hidden-1024x600-dark-200');
    await full.press('Enter');
    await page.keyboard.press('Tab');
    check('短窗口从完整目标展开键进入可滚动正文',await focus(reading));
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const node = document.activeElement;
      return node.scrollTop>0 && node.scrollHeight-node.clientHeight-node.scrollTop<=1;
    });
    check('键盘滚动到最后一段，长编号换行且末段原文完整可读',await reading.evaluate(node => {
      const body = document.getElementById('daily-preview-items').getBoundingClientRect();
      const ending = document.createRange();
      ending.setStart(node.firstChild,node.textContent.lastIndexOf('\n')+1);
      ending.setEnd(node.firstChild,node.textContent.length);
      const line = ending.getBoundingClientRect();
      return ending.toString()==='末段确认交付回执。' && line.top>=body.top-1 && line.bottom<=body.bottom+1 &&
        node.scrollWidth<=node.clientWidth+1;
    }));
    await capture('preview-goal-1024x600-dark-200');
    await at('#daily-preview-close').click();
    assert.ok(await closed(send),'关闭核对后，焦点应在派发按钮');
    assert.equal(await search.inputValue(),'北区仓库');
    await page.evaluate(() => render());
    check('关闭核对窗口返回原派发按钮，不重置筛选',await closed(send) && await search.inputValue()==='北区仓库');
    await readPreview(send,original);
    await readPreview(refresh,original);
    check('手动刷新仍核对整份计划且不写入',same(await hiddenRows(),hidden) && await submit.isEnabled() && !writes().length);

    const pending = await peer.evaluate(async ({agent_id,agent_revision,goal,change_id}) =>
      (await api('/api/runs',{agent_id,agent_revision,goal,change_id,execution_mode:'direct',
        consent:true,mcp_consent:true,start:false,grant:false})).run,second.task);
    const withDuplicate = await readPreview(submit,duplicate);
    check('提交之前发现另一页新建同目标待办，显示原任务并停止派发',
      initial.preview_id!==withDuplicate.preview_id && withDuplicate.items[1].run_id===pending.run_id &&
      await changedNotice() && await linksTo(2,pending.run_id) && await submit.isEnabled() &&
      await runCount()===1 && same((await read(detail)).items,plan.items) && !writes().length);
    const v2 = await peer.evaluate(async id => {
      const route = '/api/agents/'+id;
      const {revision,name,description,runtime,model,options,skills,mcp_servers,definition} = await api(route);
      return api(route,{revision,name,description,runtime,model,options,skills,mcp_servers,definition,prompt:'调整后请补充负责人和跟进日期。'});
    },third.task.agent_id);
    const newRange = await readPreview(submit,changed);
    check('再次确认识别隐藏项的智能体已升到 v2，未派发旧版本或自动改选',
      v2.revision===2 && third.task.agent_revision===1 && withDuplicate.preview_id!==newRange.preview_id &&
      await changedNotice() && (await row(3).innerText()).includes('版本') &&
      same(await hiddenRows(),hidden) && await submit.isEnabled() &&
      (await at('#daily-preview-hint').innerText()).includes('筛选隐藏 3 项，预计新建其中 1 项') &&
      await runCount()===1 && !writes().length);
    await capture('preview-changed-1024x600-dark-200');
    const start = requests.length;
    const [last] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname===preview && r.request().method()==='GET'),
      submit.press('Enter')
    ]);
    const finalReview = await last.json();
    const saved = await confirmed(plan.id);
    const [created, skipped, stale, archived] = saved.items;
    check('明确确认未变化的最新范围，先读取再以最新核对编号和计划版本派发一次',
      same(requests.slice(start).map(r => [r.method,r.path]),[['GET',preview],['POST',dispatch]]) &&
      finalReview.preview_id===newRange.preview_id && writes().length===1 &&
      same(writes()[0].body,{preview_id:finalReview.preview_id,schedule_revision:plan.schedule_revision}) &&
      !await dialog.isVisible());
    check('仅新建被筛选隐藏的首项，保留第二项原任务，两项受阻均未创建',
      created.run_id && created.status==='DISPATCHED' && skipped.status==='SKIPPED' && !skipped.run_id &&
      skipped.existing_run_id===pending.run_id && [stale,archived].every(item => item.status==='BLOCKED' && !item.run_id) &&
      saved.dispatch?.state==='COMPLETE' && await runCount()===2);
    const run = (await read('/api/runs/'+created.run_id)).run;
    check('派发结果与首项原文和智能体版本一致，新增与复用任务均保持待启动',
      run.task.goal===first.task.goal && run.snapshot.agent_profile.id===first.task.agent_id &&
      run.snapshot.agent_profile.revision===first.task.agent_revision && run.status==='CREATED' && run.status===pending.status &&
      (await read('/api/runs/'+pending.run_id)).run.status===pending.status);
    const review = at('.operations-footer').getByRole('button',{name:'核对已派发任务'});
    check('派发成功后原关键词仍在，操作区只保留一个核对已派发任务入口',
      await search.inputValue()==='北区仓库' && await review.count()===1 && await review.isVisible());
    await readPreview(review,complete);
    check('派发后核对只读，可定位新建任务与重复的原任务，无提交按钮',
      await submit.isHidden() && await linksTo(1,created.run_id) && await linksTo(2,pending.run_id));
    await capture('preview-dispatched-1024x600-dark-200');
    await readPreview(refresh,complete);
    await page.keyboard.press('Escape');
    check('已派发窗口手动刷新和退出均无额外派发，已保存计划保持不变',
      await closed(review) && writes().length===1 && same(await read(detail),saved) && await runCount()===2);
    await page.reload();
    await ready(page);
    await review.waitFor();
    await display(1024,600,'dark','200%');
    await readPreview(review,complete);
    await capture('preview-reloaded-1024x600-dark-200');
    check('页面重载后仍只能核对已派发记录，绑定原任务编号',await submit.isHidden() &&
      await linksTo(1,created.run_id) && await linksTo(2,pending.run_id) && writes().length===1);
    await row(1).locator('a[href="#/workbench/'+created.run_id+'"]').press('Enter');
    await page.waitForFunction(id => state.view==='workbench' && state.detail?.run?.run_id===id && !state.busy,created.run_id);
    check('键盘从核对结果打开首项对应的真实任务且不会启动',!await dialog.isVisible() &&
      (await read('/api/runs/'+created.run_id)).run.status===run.status && writes().length===1);
    await page.goBack();
    await page.waitForFunction(() => state.view==='daily' && !state.busy &&
      document.activeElement.matches('[data-daily-preview]'));
    check('浏览器后退恢复核对入口焦点，不会重新派发或打开弹窗',await focus(review) &&
      !await dialog.isVisible() && writes().length===1);

    // A new workspace gets an independent plan on the same service day.
    const otherURL = await peer.evaluate(async () => {
      const other = await api('/api/workspaces',{name:'独立手动派发',business:'交付',scenario:'整理记录',description:'模拟任务',revision:0});
      return workspacePageURL(other.id,'#/workbench');
    });
    await page.goto(otherURL);
    await ready(page);
    await display(1280,768,'light','100%');
    const simple = await createPlan(page,true);
    const before = requests.length;
    await at('#daily-dispatch-'+simple.id).press('Enter');
    const direct = await confirmed(simple.id);
    check('独立空间全部可见的普通手动计划仍可直接派发一次',
      simple.id!==plan.id && simple.items.length===1 && !simple.auto_start && !await dialog.isVisible() &&
      same(requests.slice(before).map(r => [r.method,r.path]),[['POST','/api/daily-plans/'+simple.id+'/dispatch']]) &&
      direct.items[0].status==='DISPATCHED' && await runCount()===1);
    check('浏览器无未捕获异常',!errors.length);
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  } catch (error) {
    console.error('Evidence: '+output,{geometry,requests,errors});
    if (page) await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  } finally {
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,requests,errors},null,2));
    if (browser) await browser.close();
    if (server.exitCode===null) {
      server.kill('SIGINT');
      await Promise.race([new Promise(resolve => server.once('exit',resolve)),delay(3000)]);
      if (server.exitCode===null) server.kill('SIGKILL');
    }
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}

main().catch(error => {console.error(error);process.exitCode=1;});
