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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-directory-'));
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
      for(const name of ['交付复盘智能体','版本更新验收智能体'])await api('/api/agents',{name,description:'目录验收',runtime:'mock',model:'',options:{},prompt:'核对输入并给出结论。',skills:[],mcp_servers:[],revision:0,definition});
      const agents=(await api('/api/agents?view=catalog')).agents;
      window.auditWorkflows=[];
      for(let i=0;i<8;i++){
        const a=agents[i%2],nodes=Array.from({length:3},(_,n)=>({id:'node-'+(n+1),name:['事实与材料核对','跨团队依赖和交付风险复盘','汇总负责人、截止时间及验收方式'][n],goal:'核对输入 <draft> 和来源，整理可供周会使用的清单。',agent_id:a.id,agent_revision:a.revision,depends_on:n?['node-'+n]:[]}));
        auditWorkflows.push(await api('/api/workflows',{name:(i+1)+' · '+(i%2?'项目交付复盘':'跨团队项目进展汇总与交付风险复盘工作流（上海项目组及客户协作办公室）'),description:Array.from({length:10},(_,n)=>'第 '+(n+1)+' 步：保留原始事实，核对输入、跨团队依赖与未完成事项，说明结论的依据与限制。').join('\n')+'\n流程尾词'+i,nodes,revision:0}));
      }
      await api('/api/workflows/'+auditWorkflows[0].id+'/archive',{revision:auditWorkflows[0].revision,archived:true});
      const a=agents[1];await api('/api/agents/'+a.id,{name:a.name,description:a.description,runtime:a.runtime,model:a.model,options:a.options,prompt:a.prompt,skills:a.skills,mcp_servers:a.mcp_servers,revision:a.revision,definition:a.definition});
      navigate('workflows');
    });

    const settled=()=>page.waitForFunction(()=>state.view==='workflows'&&!state.selected&&!state.busy&&!!document.querySelector('#flow-definition-directory')&&document.getElementById('content').getAttribute('aria-busy')!=='true');
    await settled();
    const ids=await page.evaluate(()=>auditWorkflows.map(w=>w.id)),card=i=>page.locator('#flow-definition-'+ids[i]),summary=i=>card(i).locator('.flow-card-details>summary');
    const action=(i,name)=>card(i).locator('[data-'+name+'-flow]'),activeId=()=>page.evaluate(()=>document.activeElement?.id);
    const choose=async(id,value)=>{await page.locator('#'+id).selectOption(value,{force:true});await page.waitForFunction(()=>!controlsQueued);};
    check('八条真实流程区分可用、需更新配置和已归档',await page.locator('.flow-directory-card').count()===8&&await card(0).locator('.mini-heading>.pill').first().innerText()==='已归档'&&await card(1).locator('.mini-heading>.pill').first().innerText()==='需更新配置'&&await card(2).locator('.mini-heading>.pill').first().innerText()==='可用');
    check('归档流程保留说明和恢复入口，不提供无法保存的编辑操作',await action(0,'archive').isVisible()&&await action(0,'edit').count()===0&&await action(0,'start').count()===0);
    check('需更新配置的流程优先提供修复入口',await action(1,'edit').innerText()==='更新执行配置'&&await action(1,'start').count()===0);
    await summary(2).focus();await page.keyboard.press('Enter');
    check('一个展开入口可读取完整名称、说明和全部节点',await card(2).locator('.flow-definition-name').textContent()===await page.evaluate(()=>auditWorkflows[2].name)&&await card(2).locator('.flow-definition-copy').textContent()===await page.evaluate(()=>auditWorkflows[2].description)&&await card(2).locator('.flow-graph>li').count()===3);
    check('节点目标中的标记按纯文本呈现',await card(2).locator('.flow-graph').innerText().then(t=>t.includes('<draft>'))&&await card(2).locator('draft').count()===0);
    const summaryId=await summary(2).getAttribute('id'),top=await page.evaluate(()=>scrollY);
    await page.evaluate(()=>{state.fingerprint='';render();});
    check('重绘保留展开状态、焦点与阅读位置',await card(2).locator('.flow-card-details').getAttribute('open')!==null&&await activeId()===summaryId&&Math.abs(await page.evaluate(()=>scrollY)-top)<2);
    await summary(2).click();await summary(1).click();
    check('具体节点显示所绑定版本与当前版本的差异',await card(1).locator('.flow-node-binding').count()===3&&(await card(1).locator('.flow-node-binding').first().innerText()).includes('绑定 v1，当前 v2'));
    await page.evaluate(async()=>{
      const a=state.agents.find(a=>a.id===auditWorkflows[1].nodes[0].agent_id);
      await api('/api/agents/'+a.id+'/archive',{revision:a.revision,archived:true});
      await refresh();
    });await settled();
    check('智能体归档后节点说明明确指出不可用原因',(await card(1).locator('.flow-node-binding').first().innerText()).includes('已归档'));
    await page.evaluate(async()=>{
      const a=state.agents.find(a=>a.id===auditWorkflows[1].nodes[0].agent_id);
      await api('/api/agents/'+a.id+'/archive',{revision:a.revision,archived:false});
      await refresh();
    });await settled();
    await summary(1).click();
    await choose('flow-directory-status','review');
    check('需更新配置筛选只保留四个版本过期的流程',await page.locator('.flow-directory-card').count()===4);
    await choose('flow-directory-status','active');
    check('未归档范围包含可用和需更新的流程，排除归档记录',await page.locator('.flow-directory-card').count()===7&&!(await card(0).count()));
    await choose('flow-directory-status','all');await choose('flow-directory-sort','name');
    await page.locator('#flow-directory-search').fill('流程尾词2');
    check('搜索可命中折叠预览之后的完整说明',await page.locator('.flow-directory-card').count()===1&&await card(2).isVisible()&&await activeId()==='flow-directory-search');
    await page.locator('[data-flow-directory-clear]').first().click();
    check('清除筛选保留排序并回到搜索框',await page.locator('.flow-directory-card').count()===8&&await page.evaluate(()=>flowDirectoryState().sort==='name'&&document.activeElement.id==='flow-directory-search'));
    await action(2,'edit').click();await page.waitForSelector('#flow-editor-dialog[open]');
    check('编辑入口带入完整流程名称、说明及节点',await page.locator('#flow-name').inputValue()===await page.evaluate(()=>auditWorkflows[2].name)&&await page.locator('#flow-description').inputValue()===await page.evaluate(()=>auditWorkflows[2].description)&&await page.evaluate(()=>flowDesign.nodes.length===3));
    await page.locator('#flow-editor-dialog .dialog-head [data-close]').click();await page.waitForFunction(()=>!document.getElementById('flow-editor-dialog').open&&document.activeElement?.dataset.editFlow);
    check('关闭编辑器回到原流程操作',await activeId()===await action(2,'edit').getAttribute('id'));
    await choose('flow-directory-status','archived');await action(0,'archive').click();
    await page.waitForFunction(()=>state.flows.workflows.every(w=>!w.archived)&&!document.querySelector('.flow-directory-card'));
    check('恢复流程后归档筛选显示空状态并保留恢复反馈',await page.locator('.flow-empty-state').isVisible());
    await page.locator('[data-flow-directory-clear]').first().click();await settled();
    check('恢复后的流程重新出现运行和编辑入口',await action(0,'start').isVisible()&&await action(0,'edit').isVisible());
    await page.locator('#flow-directory-search').fill('不存在的流程');
    check('无匹配结果时提供清除筛选入口',await page.locator('.flow-empty-state').isVisible());
    await page.locator('[data-flow-directory-clear]').first().click();

    for(const theme of ['light','dark']){
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>document.documentElement.style.fontSize=scale,scale);
          const compact=await page.evaluate(()=>{
            const visible=e=>e.checkVisibility();
            return {overflow:document.documentElement.scrollWidth>innerWidth,
              fonts:[...document.querySelectorAll('.flow-card-summary,.flow-directory-description,.flow-directory-footer>details>summary,.flow-directory-footer button,.flow-directory-count')].filter(visible).map(e=>parseFloat(getComputedStyle(e).fontSize)),
              cards:[...document.querySelectorAll('.flow-directory-card')].map(e=>({overflow:e.scrollWidth>e.clientWidth+1,lines:[...e.querySelectorAll('h2,.flow-directory-description')].map(t=>t.clientHeight/parseFloat(getComputedStyle(t).lineHeight)),actions:[...e.querySelectorAll('.agent-card-actions button')].map(b=>b.getBoundingClientRect().height>=44&&b.scrollWidth<=b.clientWidth+1)}))};
          });
          await summary(2).click();
          const expanded=await card(2).evaluate(e=>({overflow:e.scrollWidth>e.clientWidth+1,fonts:[...e.querySelectorAll('.flow-definition-info small,.flow-definition-info summary,.flow-node-binding')].filter(t=>t.checkVisibility()).map(t=>parseFloat(getComputedStyle(t).fontSize)),nodes:[...e.querySelectorAll('.flow-graph>li')].map(t=>t.scrollWidth<=t.clientWidth+1),fullText:e.querySelector('.flow-definition-copy').textContent}));
          await summary(2).click();geometry.push({theme,width,scale,compact,expanded});
          check(theme+' / '+width+' / '+scale+'：两行预览、操作和展开节点可读且无溢出',!compact.overflow&&compact.fonts.every(f=>f>=(scale==='200%'?26:13))&&compact.cards.every(c=>!c.overflow&&c.lines.every(n=>n<=2.1)&&c.actions.every(Boolean))&&!expanded.overflow&&expanded.fonts.every(f=>f>=(scale==='200%'?26:13))&&expanded.nodes.every(Boolean));
        }
      }
      await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>{document.documentElement.style.fontSize='100%';scrollTo(0,0);});
      await page.screenshot({path:path.join(output,'workflow-directory-'+theme+'.png')});
      await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');
      await page.evaluate(id=>document.getElementById('flow-definition-'+id).scrollIntoView({block:'center',behavior:'instant'}),ids[2]);await page.screenshot({path:path.join(output,'workflow-directory-large-'+theme+'.png')});
      await summary(1).click();
      await card(1).locator('.flow-graph').evaluate(e=>scrollTo(0,e.getBoundingClientRect().top+scrollY-100));
      await page.screenshot({path:path.join(output,'workflow-binding-large-'+theme+'.png')});await summary(1).click();
    }
    await page.setViewportSize({width:1280,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');
    await action(2,'start').click();await page.waitForFunction(()=>document.getElementById('flow-start-dialog').open&&!flowStartEditor?.opening);
    check('运行入口核对当前流程版本与三个执行节点',await page.locator('#flow-start-summary .flow-start-context').innerText().then(t=>t.includes('v1'))&&await page.locator('#flow-start-review .flow-start-nodes>li').count()===3&&await page.evaluate(()=>flowStartEditor.ready));
    await page.locator('#flow-start-dialog .dialog-head [data-close]').click();await page.waitForFunction(()=>!document.getElementById('flow-start-dialog').open&&document.activeElement?.dataset.startFlow);
    check('取消准备回到原流程运行按钮',await activeId()===await action(2,'start').getAttribute('id'));
    await action(2,'start').click();await page.waitForFunction(()=>document.getElementById('flow-start-dialog').open&&!flowStartEditor?.opening&&flowStartEditor.ready);
    await page.locator('#flow-start-form button[type=submit]').click();
    await page.waitForFunction(id=>state.selected&&state.flowDetail?.run?.workflow_id===id&&!document.getElementById('flow-start-dialog').open,ids[2]);
    await page.waitForFunction(()=>state.flowDetail?.run?.status==='SUCCEEDED',null,{timeout:60000});
    check('实际运行按依赖完成三个模拟节点',await page.evaluate(()=>Object.values(state.flowDetail.run.nodes).length===3&&Object.values(state.flowDetail.run.nodes).every(n=>n.status==='SUCCEEDED')));
    const stored=await page.evaluate(()=>state.flowDetail.run.id);
    await page.locator('.agent-back-link[data-flow-section=runs]').click();
    await page.waitForFunction(()=>!state.selected&&state.flowSection==='runs'&&!!document.getElementById('flow-run-directory'));
    const historyURL='**/api/workflow-runs?*',drop=route=>route.abort('failed');
    const historySearch=page.locator('#flow-history-search'),footer=page.locator('#updated');
    const runRow=page.locator('#flow-run-rows [data-select-flow-run]');
    await historySearch.fill(ids[2]);
    await page.waitForFunction(id=>!state.busy&&!state.flowHistory.pending&&state.flowHistory.data?.filtered_total===1&&state.flowHistory.search===id,ids[2]);
    check('运行后可返回真实运行记录列表',await runRow.count()===1&&await runRow.getAttribute('data-select-flow-run')===stored);
    let writes=0,reads=0;
    page.on('request',request=>{
      if(request.method()==='POST')writes++;
      if(request.method()==='GET'&&new URL(request.url()).pathname==='/api/workflow-runs')reads++;
    });
    await page.route(historyURL,drop);
    await page.evaluate(()=>requestPageRefresh());
    check('历史读取中断给出中文提示并保留匹配的运行与筛选',
      (await page.locator('.flow-history-error').innerText()).includes('无法连接本地服务')&&
      await historySearch.inputValue()===ids[2]&&await runRow.getAttribute('data-select-flow-run')===stored&&
      !(await footer.innerText()).includes('已同步到本机'));
    await page.unroute(historyURL,drop);
    const priorReads=reads;
    await page.locator('.icon-button[data-action=refresh]').click();
    await page.waitForFunction(()=>!state.pageRefresh&&!state.flowHistory.error&&!state.flowHistory.pending);
    check('顶部手动刷新重新读取工作流历史，保留原页且不重复运行',
      reads>priorReads&&!writes&&await historySearch.inputValue()===ids[2]&&
      await runRow.getAttribute('data-select-flow-run')===stored&&
      (await footer.innerText()).includes('已同步到本机'));
    await page.route(historyURL,drop);
    await page.evaluate(()=>requestPageRefresh());
    await page.unroute(historyURL,drop);
    await page.locator('#flow-history-retry').click();
    await page.waitForFunction(()=>!state.flowHistory.pending&&!state.flowHistory.error);
    check('局部重试恢复工作流历史与同步提示，焦点返回搜索框',
      !writes&&await activeId()==='flow-history-search'&&(await footer.innerText()).includes('已同步到本机'));
    const statusURL='**/api/operation-status',limited=route=>route.fulfill({status:429,json:{error:'请稍后重试'}});
    await page.route(statusURL,limited);
    await page.evaluate(()=>requestPageRefresh());
    const warning=await footer.innerText(),beforeLocal=reads;
    await page.unroute(statusURL,limited);
    await page.locator('.flow-history-filters [data-flow-history-refresh]').click();
    await page.waitForFunction(()=>!state.flowHistory.pending&&!state.flowHistory.error);
    check('工作流历史局部读取成功不覆盖页面其他读取失败的提示',
      reads>beforeLocal&&await page.locator('#error-banner').isVisible()&&
      !(await footer.innerText()).includes('已同步到本机')&&await footer.innerText()===warning);
    await page.locator('#page-error-retry').click();
    await page.waitForFunction(()=>!state.pageRefresh&&!state.pageReadIssue);
    check('页面恢复后仍保留工作流关键词及正确记录，无额外写入',
      await historySearch.inputValue()===ids[2]&&await runRow.getAttribute('data-select-flow-run')===stored&&!writes);
    await page.locator('#flow-section-definitions').click();await settled();
    check('切回流程定义保留原有排序和完整目录',await page.locator('.flow-directory-card').count()===8&&await page.evaluate(()=>flowDirectoryState().sort==='name'));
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

