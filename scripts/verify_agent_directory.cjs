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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-directory-'));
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
      const domains=[];
      for(const name of ['项目交付','研发协作'])domains.push(await api('/api/agent-domains',{name,description:'目录验收',work_method:'核对输入，说明结论与下一步。'}));
      window.auditNames=['跨团队项目进展汇总与交付风险复盘智能体（上海项目组及客户协作办公室）','研发变更核查','知识资料归纳 <script> 与来源核对','客户交付周报','长期工作计划','交付复盘'];
      for(let i=0;i<12;i++){
        const domain=domains[i%2];
        await api('/api/agents',{name:(i+1)+' · '+auditNames[i%6],description:'核对跨部门进展、目标、依赖与交付，整理供团队讨论的下一步，保留原始材料和来源。',runtime:'mock',model:'',options:{},prompt:'根据任务目标给出简短结论。',skills:[],mcp_servers:[],revision:0,definition,processing_domain_id:domain.id,processing_domain_revision:domain.revision});
      }
      const list=(await api('/api/agents?view=catalog')).agents;
      for(const agent of list.slice(0,2))await api('/api/agents/'+agent.id+'/archive',{revision:agent.revision,archived:true});
      window.auditAgents=(await api('/api/agents?view=catalog')).agents;
      window.auditDomains=domains;navigate('agents');
    });
    const settled=()=>page.waitForFunction(()=>state.view==='agents'&&!state.selected&&!state.busy&&!!document.querySelector('.agent-directory-surface')&&document.getElementById('content').getAttribute('aria-busy')!=='true');
    await settled();
    const choose=async(id,value)=>{await page.locator('#'+id).selectOption(value,{force:true});await page.waitForFunction(()=>!controlsQueued);};
    const activeId=()=>page.evaluate(()=>document.activeElement?.id);
    check('十二条真实智能体记录与归档计数完整',await page.locator('.agent-directory-row').count()===12&&(await page.locator('[data-agent-scope=archived]').innerText()).includes('2'));
    check('名称中的标记按纯文本展示',await page.locator('.agent-row-title').filter({hasText:'<script>'}).count()===2&&await page.locator('.agent-directory-table script').count()===0);
    check('归档记录提供详情入口且不显示开始任务',await page.locator('.agent-directory-row').filter({has:page.locator('.agent-col-status .is-archived')}).locator('[data-agent-new-task]').count()===0);
    check('筛选结果数量位于表格上方',await page.evaluate(()=>document.getElementById('agent-filter-summary').getBoundingClientRect().bottom<=document.querySelector('.agent-directory-table').getBoundingClientRect().top));
    await page.locator('[data-agent-scope=available]').click();
    check('可用筛选与结果数量同步',await page.locator('.agent-directory-row').count()===10&&(await page.locator('#agent-filter-summary').innerText()).includes('10 / 12'));
    const domainId=await page.evaluate(()=>auditDomains[0].id);
    await choose('agent-domain-filter',domainId);await choose('agent-runtime-filter','mock');await choose('agent-sort','name');
    await page.locator('#agent-search').fill('跨团队');
    check('组合筛选保留搜索焦点并只显示符合条件的记录',await activeId()==='agent-search'&&await page.locator('.agent-directory-row').count()===2&&await page.evaluate(()=>filteredAgents().every(a=>!a.archived&&a.processing_domain.id===auditDomains[0].id&&a.runtime==='mock')));
    const id=await page.locator('.agent-row-identity').last().getAttribute('id'),agentId=id.slice('agent-open-'.length);
    await page.locator('#'+id).focus();
    const top=await page.evaluate(()=>scrollY);
    await page.keyboard.press('Enter');await page.waitForSelector('.agent-detail-page');
    check('详情可阅读完整长名称',await page.locator('#agent-detail-heading').innerText()===await page.evaluate(id=>auditAgents.find(a=>a.id===id).name,agentId));
    await page.locator('.agent-back-link').click();await settled();
    check('返回目录保留组合筛选和原行焦点',await activeId()===id&&await page.locator('#agent-search').inputValue()==='跨团队'&&await page.evaluate(id=>state.agentDomain===id&&state.agentSort==='name'&&state.agentStatus==='available'&&state.agentRuntime==='mock',domainId));
    check('返回目录保留滚动位置',Math.abs(await page.evaluate(()=>scrollY)-top)<3);
    await page.locator('#'+id).click();await page.waitForSelector('.agent-detail-page');await page.goBack();await settled();
    check('浏览器后退也恢复筛选和焦点',await activeId()===id&&await page.locator('.agent-directory-row').count()===2);
    await page.reload();await settled();
    check('刷新恢复当前目录条件',await page.locator('#agent-search').inputValue()==='跨团队'&&await page.locator('#agent-domain-filter').inputValue()===domainId);
    await page.locator('#agent-clear-filters').click();
    check('清除条件保留可用范围和排序并回到搜索框',await page.locator('.agent-directory-row').count()===10&&await page.evaluate(()=>state.agentStatus==='available'&&state.agentSort==='name'&&document.activeElement.id==='agent-search'));
    await page.locator('#agent-search').fill('不存在的目录记录');
    check('无结果时提供恢复完整目录的入口',await page.locator('.agent-directory-empty').isVisible());
    await page.locator('[data-action=clear-agent-filter]').click();
    check('查看全部会重置搜索与状态范围',await page.locator('.agent-directory-row').count()===12&&await page.evaluate(()=>state.agentStatus==='all'&&state.agentSearch===''));
    await page.locator('[data-agent-scope=archived]').click();
    const archivedId=await page.locator('.agent-row-identity').first().getAttribute('id');
    await page.locator('#'+archivedId).click();await page.waitForSelector('.agent-detail-page');
    await page.locator('[data-archive-agent]').click();
    await page.waitForFunction(()=>!agentArchivePending(state.selected)&&state.agents.find(a=>a.id===state.selected)?.archived===false);
    await page.locator('.agent-back-link').click();await settled();
    check('恢复后归档范围移除记录且计数更新',await page.locator('.agent-directory-row').count()===1&&(await page.locator('[data-agent-scope=archived]').innerText()).includes('1'));
    await page.locator('[data-agent-scope=all]').click();

    // Keep the display fixture on subsequent catalog polls until both themes are checked.
    const catalogURL=url=>url.pathname==='/api/agents'&&url.searchParams.get('view')==='catalog';
    const displayCatalog=async route=>{
      const response=await route.fetch(),data=await response.json();
      data.agents[3]={...data.agents[3],runtime:'codex',model:'organization/private/research-model-with-long-context-and-review-capabilities'};
      await route.fulfill({response,json:data});
    };
    await page.route(catalogURL,displayCatalog);
    await settled();await page.evaluate(()=>refresh());
    await page.waitForFunction(()=>!state.busy&&state.agents.some(a=>a.runtime==='codex'));
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>document.documentElement.style.fontSize=scale,scale);
          const metrics=await page.evaluate(()=>{
            const table=document.querySelector('.agent-directory-table'),visible=e=>!!e.getBoundingClientRect().width;
            return {
              overflow:document.documentElement.scrollWidth>innerWidth||table.scrollWidth>table.clientWidth+1,
              fonts:[...document.querySelectorAll('.agent-directory-table th,.agent-directory-table .agent-status,.agent-row-model,.agent-row-domain,.agent-row-actions button,[data-agent-scope]')].filter(visible).map(e=>parseFloat(getComputedStyle(e).fontSize)),
              rows:[...table.tBodies[0].rows].map(row=>{
                const cell=row.querySelector('.agent-col-actions').getBoundingClientRect();
                return {status:[...row.querySelectorAll('.agent-status')].filter(visible).length,work:[...row.querySelectorAll('.agent-row-runtime')].filter(visible).length,
                 titleLines:row.querySelector('strong').clientHeight/parseFloat(getComputedStyle(row.querySelector('strong')).lineHeight),
                 actions:[...row.querySelectorAll('.agent-row-actions button,.agent-row-actions a')].map(e=>{const r=e.getBoundingClientRect();return r.left>=cell.left&&r.right<=cell.right+1&&r.height>=44&&e.scrollWidth<=e.clientWidth+1;}),
                 cells:[...row.cells].filter(visible).every(e=>e.scrollWidth<=e.clientWidth+1)};
              })
            };
          });
          geometry.push({theme,width,scale,...metrics});
          check(theme+' / '+width+' / '+scale+'：文字缩放、长名称与操作不溢出',!metrics.overflow&&metrics.fonts.every(f=>f>=(scale==='200%'?26:13))&&metrics.rows.every(r=>r.status===1&&r.work===1&&r.titleLines<=2.1&&r.actions.every(Boolean)&&r.cells));
        }
      }
      await page.setViewportSize({width:1440,height:768});
      await page.evaluate(()=>{document.documentElement.style.fontSize='100%';scrollTo(0,0);});
      await page.screenshot({path:path.join(output,'agent-directory-'+theme+'.png')});
      await page.setViewportSize({width:1024,height:768});
      await page.evaluate(()=>{document.documentElement.style.fontSize='200%';scrollTo(0,0);});
      await page.screenshot({path:path.join(output,'agent-directory-large-'+theme+'.png')});
      // A background refresh can replace the row while Playwright waits for
      // layout stability. Position the current row in one DOM operation.
      await page.evaluate(()=>document.querySelector('.agent-directory-row')
        .scrollIntoView({block:'center',behavior:'instant'}));
      await page.waitForFunction(()=>{
        const row=document.querySelector('.agent-directory-row')?.getBoundingClientRect();
        return row&&row.height>0&&row.top<innerHeight&&row.bottom>0;
      });
      await page.screenshot({path:path.join(output,'agent-directory-large-row-'+theme+'.png')});
      await page.locator('#agent-filter-toggle').click();
      check(theme+'：大字号筛选区可按需展开且标签、下拉内容未挤出',await page.locator('#agent-directory-filters').isVisible()&&await page.locator('#agent-directory-filters').evaluate(el=>[...el.querySelectorAll('label,.select-trigger')].every(e=>e.scrollWidth<=e.clientWidth+1)));
      const picker=page.locator('#agent-runtime-filter-picker');
      await picker.click();await page.keyboard.press('End');
      const held=await page.evaluate(async()=>{
        const list=document.activeElement,active=list.getAttribute('aria-activedescendant');
        state.fingerprint='';await refresh();
        return {active,focused:list===document.activeElement,connected:list.isConnected,
          current:document.activeElement.getAttribute('aria-activedescendant')};
      });
      if(!held.active||!held.focused||held.active!==held.current)console.error('Picker after refresh',held);
      check(theme+'：更新目录时保留执行方式列表的键盘焦点和高亮选项',
        held.active&&held.focused&&held.connected&&held.active===held.current&&await picker.getAttribute('aria-expanded')==='true');
      await page.keyboard.press('Enter');
      check(theme+'：大字号执行方式选项仍可键盘选取',await page.locator('#agent-runtime-filter').inputValue()==='codex'&&await page.locator('.agent-directory-row').count()===1);
      await page.locator('#agent-clear-filters').click();
    }
    await page.unroute(catalogURL,displayCatalog);
    await settled();await page.evaluate(()=>{document.documentElement.style.fontSize='100%';return refresh();});
    await page.waitForFunction(()=>!state.busy&&state.agents.every(a=>a.runtime==='mock'));
    await page.setViewportSize({width:1280,height:768});
    const first=page.locator('[data-agent-new-task]').first(),buttonId=await first.getAttribute('id');
    const selectedAgent=await first.getAttribute('data-agent-new-task');
    await first.click();await page.waitForSelector('#create-dialog[open]');
    check('目录开始任务选中正确智能体',await page.locator('#task-agent').inputValue()===selectedAgent);
    await page.evaluate(()=>{state.fingerprint='';render();});
    await page.locator('#create-dialog .dialog-head [data-close]').click();
    await page.waitForFunction(()=>!document.getElementById('create-dialog').open);
    await page.waitForFunction(id=>document.activeElement?.id===id,buttonId);
    check('后台重绘后关闭任务表单仍回到原行按钮',await activeId()===buttonId);
    await page.locator('#'+buttonId).click();await page.waitForSelector('#create-dialog[open]');
    await page.locator('#task-goal').fill('验证从目录选择智能体并完成任务。');await page.waitForFunction(()=>!taskJourney.draftSaving);await page.locator('#task-start').click();
    await page.waitForFunction(id=>state.view==='workbench'&&state.detail?.run?.snapshot?.agent_profile?.id===id&&!document.getElementById('create-dialog').open,selectedAgent);
    await page.waitForSelector('.task-chat-answer');
    check('目录操作创建采用所选配置的真实模拟任务',await page.evaluate(id=>state.detail.run.snapshot.agent_profile.id===id,selectedAgent));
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

