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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-task-rows-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-rows', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    await page.evaluate(async () => {
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      await api('/api/agents',{name:'项目交付复盘与上线风险核对智能体（北京项目组与跨部门协作）',description:'隔离列表验收',runtime:'mock',model:'',options:{},prompt:'输出简短检查结果。',skills:[],mcp_servers:[],revision:0,definition});
      const {agents}=await api('/api/agents?view=catalog');window.auditAgent=agents[0];
      window.auditGoals=['整理本周进展','检查发布前准备','交付与协作风险复盘：逐项核对长周期项目中尚未闭环的行动项，整理责任人、依赖关系、截止时间和验证方式，并输出可供周会讨论的清单。','DeploymentChecklist_'+('UnbrokenIdentifier_'.repeat(12))];
      window.auditTasks=[];window.auditFullGoals=[];
      for(let i=0;i<12;i++){
        const goal='第 '+(i+1)+' 项 · '+auditGoals[i%4],packet=await api('/api/tasks',{goal,agent_id:auditAgent.id,agent_revision:auditAgent.revision,request_id:crypto.randomUUID(),clear_draft:false});
        auditTasks.push(packet.run.run_id);auditFullGoals.push(goal);
      }
      navigate('runs');
    });
    const settled=()=>page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!runHistoryState().pending&&runHistoryState().dataPath===runsRequest()&&document.querySelector('.run-list-table')&&document.getElementById('content').getAttribute('aria-busy')!=='true');
    await page.waitForFunction(()=>state.view==='runs'&&!state.busy&&state.counts.succeeded===12);
    await page.evaluate(async()=>{
      await api('/api/tasks/'+auditTasks[10]+'/favorite',{favorited:true,revision:0});
      await api('/api/tasks/'+auditTasks[10]+'/archive',{archived:true,revision:0});
      await api('/api/tasks/'+auditTasks[11]+'/name',{name:'发布核查 <script> 与跨团队依赖核对',revision:0});
      state.runVisibility='all';await refreshRunList();
    });
    await settled();
    const taskId=await page.evaluate(()=>auditTasks[11]),longId=await page.evaluate(()=>auditTasks[10]);
    const taskRow=()=>page.locator('tr[data-run="'+taskId+'"]');
    const summary=()=>taskRow().locator('summary');
    const activeId=()=>page.evaluate(()=>document.activeElement?.id);
    const linkId=await taskRow().locator('.task-link').getAttribute('id');
    check('十二条真实记录展示，归档与收藏标记同时保留',await page.locator('.run-list-table tbody tr').count()===12&&await page.locator('tr[data-run="'+longId+'"] .pill').count()===3);
    check('自定义任务名称按纯文本展示',await taskRow().locator('.task-link').innerText()==='发布核查 <script> 与跨团队依赖核对'&&!await taskRow().locator('script').count());
    await summary().focus();await page.keyboard.press('Enter');
    check('键盘展开任务信息，仍停留在原列表',await taskRow().locator('details').getAttribute('open')!==null&&await page.evaluate(()=>state.view==='runs'&&!state.selected));
    check('完整任务目标不因重命名或列表截断而丢失',await taskRow().locator('.run-row-goal').textContent()===await page.evaluate(()=>auditFullGoals[11]));
    const fullInfo=await taskRow().locator('.run-row-facts').innerText();
    check('完整智能体、执行方式、运行时与编号都可查看',fullInfo.includes(await page.evaluate(()=>auditAgent.name))&&fullInfo.includes('按目标执行')&&fullInfo.includes('Mock')&&fullInfo.includes(taskId)&&fullInfo.includes('变更 ID'));
    await taskRow().locator('.run-row-goal').click();
    check('点击展开的正文不会误打开任务',await page.evaluate(()=>state.view==='runs'&&!state.selected));
    await summary().focus();
    const before=await page.evaluate(()=>scrollY);
    await page.evaluate(()=>renderRunHistory());
    check('后台重绘保留展开状态、键盘焦点和阅读位置',await taskRow().locator('details').getAttribute('open')!==null&&await activeId()===linkId+'-info'&&Math.abs(await page.evaluate(()=>scrollY)-before)<2);
    await page.keyboard.press('Space');
    check('空格可收起信息且保持焦点',await taskRow().locator('details').getAttribute('open')===null&&await activeId()===linkId+'-info');
    await taskRow().locator('.run-review-button').click();
    await page.waitForSelector('#learning-dialog[open]');
    check('列表复盘按钮打开对应记录而不触发行导航',await page.evaluate(id=>learningUI.runId===id&&!state.selected,taskId));
    await page.locator('#learning-dialog [data-learning-close]').first().click();
    await page.waitForFunction(()=>!document.getElementById('learning-dialog').open);
    check('关闭复盘后焦点回到原行按钮',await page.evaluate(id=>document.activeElement?.dataset.retrospective===id,taskId));
    await taskRow().locator('.task-link').click();
    await page.waitForSelector('.task-conversation-page');
    check('任务链接仍打开真实对话',await page.evaluate(id=>taskFavoriteIdentity()===id,taskId));
    await page.locator('.agent-back-link').click();await settled();
    check('返回列表保留查询范围并聚焦原任务链接',await page.evaluate(()=>state.runVisibility==='all')&&await activeId()===linkId);

    const popupPromise=page.context().waitForEvent('page');
    await taskRow().locator('.task-link').click({button:'middle'});
    const popup=await popupPromise;
    await popup.waitForURL(url=>url.hash==='#/runs/'+taskId);
    check('原生任务链接支持中键新标签并保留空间，原列表不跳转',new URL(popup.url()).searchParams.get('workspace_id')==='workspace-default'&&await page.evaluate(()=>!state.selected&&state.view==='runs'));
    await popup.close();
    await taskRow().locator('.status-cell').click();
    await page.waitForSelector('.task-conversation-page');
    check('记录行的状态区域仍可打开对应任务',await page.evaluate(id=>state.selected===id,taskId));
    await page.locator('#task-chat-input').fill('请追加材料补齐确认，列出剩余依赖。');
    await page.locator('#task-chat-form button[type="submit"]').click();
    await page.waitForFunction(()=>state.detail?.conversation?.turns.length===2&&state.detail.conversation.status==='SUCCEEDED');
    await page.locator('.agent-back-link').click();await settled();

    // A later message is absent from the task header, so the service returns
    // an actual body-search hit instead of a header-only match.
    await page.locator('#run-search').fill('材料补齐确认');
    await page.waitForFunction(()=>state.search==='材料补齐确认'&&!runHistoryState().pending&&document.querySelector('.run-text-match'));
    await taskRow().locator('.run-text-match').click();
    await page.waitForSelector('.task-conversation-page');
    check('正文搜索仍定位到对应轮次和原关键词',await page.evaluate(id=>state.selected===id&&location.hash.endsWith('/turn/2/user')&&!document.getElementById('task-search-panel').hidden&&document.getElementById('task-search-input').value==='材料补齐确认',taskId));
    await page.locator('.agent-back-link').click();await settled();
    await page.locator('#run-filters-clear').click();await settled();
    await page.evaluate(async()=>{state.runVisibility='all';await refreshRunList();});await settled();

    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;},scale);
          const metrics=await page.evaluate(()=>{
            const table=document.querySelector('.run-list-table'),wrap=table.parentElement;
            const visible=el=>el.getBoundingClientRect().width>0;
            return {
              overflow:document.documentElement.scrollWidth>innerWidth||wrap.scrollWidth>wrap.clientWidth+1,
              fonts:[...table.querySelectorAll('th,.run-row-agent,.run-row-info-label')].filter(visible).map(el=>parseFloat(getComputedStyle(el).fontSize)),
              rows:[...table.tBodies[0].rows].map(row=>{
                const link=row.querySelector('.task-link'),s=row.querySelector('summary'),agent=s.querySelector('.run-row-agent').getBoundingClientRect(),info=s.querySelector('.run-row-info-label').getBoundingClientRect(),action=row.querySelector('.run-review-button'),cell=action.parentElement.getBoundingClientRect(),a=action.getBoundingClientRect();
                return {width:link.clientWidth,summaryHeight:s.clientHeight,clear:agent.right<=info.left+1,actionInside:a.left>=cell.left&&a.right<=cell.right+1,visibleTimes:[...row.querySelectorAll('.run-updated-time')].filter(visible).length,statusOverflow:row.querySelector('.status-cell').scrollWidth>row.querySelector('.status-cell').clientWidth+1};
              })
            };
          });
          geometry.push({theme,width,scale,...metrics});
          check(theme+' / '+width+' / '+scale+'：记录、状态和操作无溢出，次要文字同步放大',!metrics.overflow&&metrics.fonts.every(f=>f>=(scale==='200%'?26:13))&&metrics.rows.every(r=>r.width>=260&&r.summaryHeight>=36&&r.clear&&r.actionInside&&r.visibleTimes===1&&!r.statusOverflow));
        }
      }
      await page.setViewportSize({width:1024,height:768});
      await page.evaluate(()=>{document.documentElement.style.fontSize='100%';});
      await taskRow().locator('.task-link').evaluate(el=>el.scrollIntoView({block:'nearest',behavior:'instant'}));
      await page.screenshot({path:path.join(output,'task-rows-'+theme+'.png')});
      await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
      await taskRow().locator('.task-link').evaluate(el=>el.scrollIntoView({block:'nearest',behavior:'instant'}));
      await page.screenshot({path:path.join(output,'task-rows-large-'+theme+'.png')});
      await summary().focus();await page.keyboard.press('Enter');
      const detailMetrics=await taskRow().locator('.run-row-facts').evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,goalFont:parseFloat(getComputedStyle(el.querySelector('.run-row-goal')).fontSize),facts:[...el.querySelectorAll('dd')].map(e=>({width:e.clientWidth,scroll:e.scrollWidth,font:parseFloat(getComputedStyle(e).fontSize)}))}));
      check(theme+'：放大字号下完整长文本和编号可阅读且不横向溢出',detailMetrics.scroll<=detailMetrics.width+1&&detailMetrics.goalFont>=32&&detailMetrics.facts.every(f=>f.scroll<=f.width+1&&f.font>=26));
      await taskRow().locator('.run-row-goal').evaluate(el=>el.scrollIntoView({block:'nearest',behavior:'instant'}));
      await page.screenshot({path:path.join(output,'task-row-expanded-'+theme+'.png')});
      await summary().focus();await page.keyboard.press('Enter');
    }
    await page.evaluate(()=>{document.documentElement.style.fontSize='100%';navigate('workbench');});
    await page.waitForFunction(()=>state.view==='workbench'&&!state.busy&&document.querySelector('.run-list-table'));
    check('工作台最近记录复用完整信息入口',await page.locator('.run-list-table tbody tr').count()===6&&await page.locator('.run-row-info').count()===6);
    await page.locator('.run-row-info summary').first().click();
    check('工作台展开信息不会误入详情',await page.evaluate(()=>state.view==='workbench'&&!state.selected));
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

