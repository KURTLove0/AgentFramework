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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-run-'));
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
      window.auditAgents=[];
      for(const [name,ref] of [['报告整理智能体','general-assistant@1.0.0'],['变更评估智能体','change-assessment@2.0.0']]){
        const {definition}=await api('/api/agent-definition-default?domain='+ref);
        auditAgents.push(await api('/api/agents',{name,description:'运行详情验收',runtime:'mock',model:'',options:{},prompt:'根据任务要求输出结论。',skills:[],mcp_servers:[],revision:0,definition}));
      }
      window.auditWorkflows=[];window.auditRuns=[];
      for(let i=0;i<3;i++){
        const nodes=Array.from({length:6},(_,n)=>{
          const a=auditAgents[i===1&&n===0?1:0];
          return {id:'step-'+(n+1),name:'第 '+(n+1)+' 步：跨团队项目事实、依赖与交付风险核对',goal:Array.from({length:6},()=> '逐项核对材料来源 <draft>、负责人和截止时间，说明缺失输入、风险依据与下一步。').join('\n'),agent_id:a.id,agent_revision:a.revision,depends_on:n?['step-'+n]:[]};
        });
        if(i===2)nodes[1].condition={source:'step-1',field:'content',operator:'contains',value:'UNIQUE_NEVER_MATCH_1dc69f'};
        auditWorkflows.push(await api('/api/workflows',{name:'跨团队项目进展与交付风险复盘工作流（上海项目组及客户协作办公室）· '+i,description:'运行详情验收',nodes,revision:0}));
      }
      for(const [index,scenarios] of [[0,{}],[1,{}],[2,{}],[1,{}],[1,{'step-1':'read-fails'}],[1,{'step-1':'missing-evidence'}]]){
        const w=auditWorkflows[index],packet=await api('/api/workflows/'+w.id+'/start',{revision:w.revision,change_id:'change-demo-001',grant:false,consent:false,mcp_consent:true,scenarios,request_id:crypto.randomUUID()});
        auditRuns.push(packet.run.id);
      }
      navigate('workflows',auditRuns[1]);
    });
    const ids=await page.evaluate(()=>auditRuns);
    const openRun=async(index,status)=>{
      await page.evaluate(id=>navigate('workflows',id),ids[index]);
      await page.waitForFunction(({id,status})=>state.selected===id&&state.flowDetail?.run?.id===id&&state.flowDetail.run.status===status&&!state.busy&&!!document.getElementById('flow-node-'+id+'-step-1')&&document.querySelector('#flow-run-detail>.panel-heading .toolbar>.pill')?.textContent===flowLabels[status],{id:ids[index],status},{timeout:60000});
    };
    const activeId=()=>page.evaluate(()=>document.activeElement?.id);
    const node=index=>page.locator('.flow-run-nodes>li').nth(index);
    await openRun(1,'WAITING_AUTH');
    check('真实六节点流程在第一步暂停，剩余五步尚未执行',await page.locator('.flow-run-nodes>li').count()===6&&(await page.locator('.flow-run-counts').innerText()).includes('等待授权 1')&&(await page.locator('.flow-run-counts').innerText()).includes('待执行 5'));
    check('待授权提案位于节点列表之前',await page.evaluate(()=>Boolean(document.querySelector('.flow-auth').compareDocumentPosition(document.querySelector('.flow-run-nodes'))&Node.DOCUMENT_POSITION_FOLLOWING)));
    check('未执行节点不显示虚假的任务入口',await page.locator('.flow-run-node-actions>a').count()===1&&await node(0).locator('.flow-run-node-actions>a').innerText()==='打开节点任务');
    check('提案默认收起，授权绑定当前提案令牌',await page.locator('.flow-auth details').getAttribute('open')===null&&await page.evaluate(()=>document.querySelector('[data-grant-flow]').dataset.proposalToken===state.flowDetail.children['step-1'].proposal_token));
    await page.locator('#flow-proposal-step-1').focus();await page.keyboard.press('Enter');
    check('展开后可读取服务返回的完整提案',await page.evaluate(()=>document.querySelector('.flow-auth pre').textContent===JSON.stringify(state.flowDetail.children['step-1'].pending,null,2)));
    const proposalTop=await page.evaluate(()=>scrollY);
    await page.evaluate(()=>{state.fingerprint='';render();});
    check('轮询重绘保留提案展开、键盘焦点和阅读位置',await page.locator('.flow-auth details').getAttribute('open')!==null&&await activeId()==='flow-proposal-step-1'&&Math.abs(await page.evaluate(()=>scrollY)-proposalTop)<2);
    await page.locator('#flow-proposal-step-1').click();
    const summaryId='flow-node-info-'+ids[1]+'-step-1';
    await page.locator('#'+summaryId).focus();await page.keyboard.press('Enter');
    check('节点展开恢复完整名称、目标和冻结配置',await node(0).locator('.flow-run-node-goal').textContent()===await page.evaluate(()=>auditWorkflows[1].nodes[0].goal)&&await node(0).locator('.flow-run-node-identifiers').innerText().then(t=>t.includes('step-1')&&t.includes('模拟'))&&await node(0).locator('draft').count()===0);
    const nodeTop=await page.evaluate(()=>scrollY);
    await page.evaluate(()=>{state.fingerprint='';render();});
    check('节点说明重绘保留展开、焦点和滚动位置',await node(0).locator('details').getAttribute('open')!==null&&await activeId()===summaryId&&Math.abs(await page.evaluate(()=>scrollY)-nodeTop)<2);
    await page.locator('#'+summaryId).click();
    await page.evaluate(async()=>{
      const a=auditAgents[1];
      await api('/api/agents/'+a.id,{name:'已更名的当前智能体',description:a.description,runtime:a.runtime,model:a.model,options:a.options,prompt:a.prompt,skills:a.skills,mcp_servers:a.mcp_servers,revision:a.revision,definition:a.definition});
      await refresh();
    });
    check('更新智能体后历史运行仍显示冻结名称与版本',await node(0).locator('.flow-run-node-meta').first().innerText().then(t=>t.includes('变更评估智能体')&&t.includes('配置 v1')&&!t.includes('已更名')));

    for(const theme of ['light','dark']){
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>document.documentElement.style.fontSize=scale,scale);
          const compact=await page.evaluate(()=>{
            const root=document.getElementById('flow-run-detail'),auth=root.querySelector('.flow-auth'),list=root.querySelector('.flow-run-nodes');
            return {overflow:document.documentElement.scrollWidth>innerWidth||root.scrollWidth>root.clientWidth+1,authorizationTop:auth.getBoundingClientRect().top+scrollY,nodesTop:list.getBoundingClientRect().top+scrollY,nodesHeight:list.clientHeight,
              fonts:[...root.querySelectorAll('.flow-run-counts,.flow-run-node-meta,summary,.button,.panel-heading small')].filter(e=>e.checkVisibility()).map(e=>parseFloat(getComputedStyle(e).fontSize)),
              nodes:[...list.children].map(e=>({overflow:e.scrollWidth>e.clientWidth+1,lines:e.querySelector('h3').clientHeight/parseFloat(getComputedStyle(e.querySelector('h3')).lineHeight)})),
              actions:[...root.querySelectorAll('.button,.text-button,summary')].filter(e=>e.checkVisibility()).map(e=>e.getBoundingClientRect().height>=44&&e.scrollWidth<=e.clientWidth+1)};
          });
          await page.locator('#flow-proposal-step-1').click();await page.locator('#'+summaryId).click();
          const expanded=await page.evaluate(()=>{
            const root=document.getElementById('flow-run-detail'),pre=root.querySelector('.flow-auth pre');
            return {overflow:document.documentElement.scrollWidth>innerWidth||root.scrollWidth>root.clientWidth+1,preHeight:pre.getBoundingClientRect().height,preScrollable:pre.scrollHeight>pre.clientHeight,focusable:pre.tabIndex===0,goal:root.querySelector('.flow-run-node-goal').textContent};
          });
          await page.locator('#flow-proposal-step-1').click();await page.locator('#'+summaryId).click();
          geometry.push({theme,width,scale,compact,expanded});
          check(theme+' / '+width+' / '+scale+'：操作前置、文字放大、说明完整且无溢出',!compact.overflow&&compact.authorizationTop<compact.nodesTop&&compact.fonts.every(f=>f>=(scale==='200%'?26:13))&&compact.nodes.every(n=>!n.overflow&&n.lines<=2.1)&&compact.actions.every(Boolean)&&!expanded.overflow&&expanded.preHeight<=386&&expanded.focusable&&expanded.goal.includes('<draft>'));
        }
      }
      await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>{document.documentElement.style.fontSize='200%';document.querySelector('.flow-auth').scrollIntoView({block:'start',behavior:'instant'});});
      await page.screenshot({path:path.join(output,'workflow-run-authorization-large-'+theme+'.png')});
      await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>{document.documentElement.style.fontSize='100%';document.getElementById('flow-run-detail').scrollIntoView({block:'start',behavior:'instant'});});
      await page.screenshot({path:path.join(output,'workflow-run-'+theme+'.png')});
    }
    await page.setViewportSize({width:1280,height:768});
    const taskId=await page.evaluate(()=>state.flowDetail.run.nodes['step-1'].run_id);
    await node(0).locator('.flow-run-node-actions>a').click();
    await page.waitForFunction(id=>state.view==='workbench'&&state.selected===id&&!state.busy,taskId);
    check('节点入口打开相应真实任务',await page.evaluate(id=>location.hash==='#/workbench/'+id,taskId));
    await page.goBack();await page.waitForFunction(id=>state.view==='workflows'&&state.flowDetail?.run?.id===id&&!state.busy,ids[1]);
    check('浏览器后退返回原工作流运行',await page.locator('#flow-run-detail').isVisible());

    let grantPosts=0;const grantTokens=[];
    await page.route('**/api/workflow-runs/'+ids[1]+'/grant',async route=>{
      grantPosts++;grantTokens.push(route.request().postDataJSON().proposal_token);
      if(grantPosts===1)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：暂时无法提交授权'})});
      await route.continue();
    });
    await page.locator('#flow-grant-step-1').click();
    await page.waitForFunction(()=>flowGrantStates.get(flowGrantKey(state.selected,'step-1'))?.status==='unknown');
    check('授权请求失败时显示核对入口并阻止重复提交',await page.locator('#flow-grant-step-1').isDisabled()&&await page.locator('[data-review-flow-grant]').isVisible()&&await activeId()==='flow-grant-feedback-step-1'&&grantPosts===1);
    await page.locator('[data-review-flow-grant]').click();
    await page.waitForFunction(()=>flowGrantStates.get(flowGrantKey(state.selected,'step-1'))?.status==='reviewed');
    check('核对只读取状态，未重新授权',grantPosts===1&&await page.locator('#flow-grant-step-1').isEnabled()&&await page.evaluate(()=>state.flowDetail.run.status==='WAITING_AUTH'));
    await page.locator('#flow-grant-step-1').click();
    await page.waitForFunction(()=>document.activeElement?.id==='flow-run-progress',null,{timeout:30000});
    check('授权成功后焦点移到进度摘要',await activeId()==='flow-run-progress');
    await page.waitForFunction(()=>state.flowDetail?.run?.status==='SUCCEEDED'&&document.querySelector('#flow-run-detail>.panel-heading .toolbar>.pill')?.textContent==='已完成',null,{timeout:60000});
    check('重试仅授权原提案，六个节点完成且只创建一份草稿',grantPosts===2&&grantTokens[0]===grantTokens[1]&&await page.evaluate(()=>Object.values(state.flowDetail.run.nodes).every(n=>n.status==='SUCCEEDED')&&state.flowDetail.children['step-1'].draft_count===1));
    check('完成后提供六个结果入口并移除授权和继续操作',await page.locator('.flow-run-node-actions>a').count()===6&&await page.locator('.flow-auth').count()===0&&await page.locator('#flow-control-resume').count()===0&&(await page.locator('.flow-run-counts').innerText()).includes('已完成 6'));
    await page.locator('#flow-audit-summary-'+ids[1]).click();
    check('完整审计证据保留且可用键盘滚动',await page.locator('[aria-label="工作流完整审计证据"]').getAttribute('tabindex')==='0'&&await page.locator('[aria-label="工作流完整审计证据"]').textContent().then(t=>JSON.parse(t).run_id===ids[1]));
    await page.locator('#flow-audit-summary-'+ids[1]).click();

    await openRun(0,'SUCCEEDED');
    check('按目标执行的正常流程也显示六个已完成结果',await page.locator('.flow-run-node-actions>a').count()===6&&await page.locator('.flow-run-node-actions>a').allTextContents().then(texts=>texts.every(t=>t==='查看节点结果')));
    await page.evaluate(()=>{document.documentElement.style.fontSize='200%';document.querySelector('.flow-run-nodes').scrollIntoView({block:'start',behavior:'instant'});});
    await page.screenshot({path:path.join(output,'workflow-run-results-large.png')});
    await page.evaluate(()=>document.documentElement.style.fontSize='100%');

    await openRun(2,'SUCCEEDED');
    const branchText=await page.locator('.flow-run-counts').innerText();
    check('分支统计将完成与跳过分别计数',branchText.includes('已完成 1')&&branchText.includes('分支已跳过 5')&&!branchText.includes('已完成 6'));
    check('跳过的五个节点不提供不存在的任务入口',await page.locator('.flow-run-node-actions>a').count()===1);
    await node(1).locator('summary').click();
    check('跳过节点保留条件和未创建任务的解释',await node(1).innerText().then(t=>t.includes('UNIQUE_NEVER_MATCH_1dc69f')&&t.includes('未创建节点任务')));

    await openRun(3,'WAITING_AUTH');
    await page.locator('#flow-control-cancel').click();
    await page.waitForFunction(()=>state.flowDetail?.run?.status==='CANCELLED'&&document.querySelector('#flow-run-detail>.panel-heading .toolbar>.pill')?.textContent==='已取消',null,{timeout:60000});
    check('实际取消后区分已取消节点与从未执行节点',await page.locator('.flow-run-counts').innerText().then(t=>t.includes('已取消 1')&&t.includes('未执行 5')&&!t.includes('待执行'))&&await page.locator('.flow-run-node-heading .pill').allTextContents().then(t=>t.filter(x=>x==='未执行').length===5));
    check('取消后授权不可再提交，已有任务记录仍可查看',await page.locator('[data-grant-flow]').count()===0&&await page.locator('.flow-run-node-actions>a').count()===1);

    for(const [index,status] of [[4,'FAILED'],[5,'WAITING_INPUT']]){
      await openRun(index,status);
      check(status+'：真实异常节点的处理入口前置且链接匹配',await page.evaluate(()=>{
        const attention=document.querySelector('.flow-run-attention'),list=document.querySelector('.flow-run-nodes');
        return attention&&Boolean(attention.compareDocumentPosition(list)&Node.DOCUMENT_POSITION_FOLLOWING)&&attention.querySelector('a').getAttribute('href')==='#/workbench/'+state.flowDetail.run.nodes['step-1'].run_id;
      }));
    }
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

