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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-start-'));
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
      window.auditWorkflows=[];window.auditAgents=[];
      for(const [name,ref] of [['跨团队项目进展整理与交付风险核对智能体（上海办公室）','general-assistant@1.0.0'],['项目变更评估与草稿生成智能体','change-assessment@2.0.0']]){
        const {definition}=await api('/api/agent-definition-default?domain='+ref);
        auditAgents.push(await api('/api/agents',{name,description:'运行准备验收',runtime:'mock',model:'',options:{},prompt:'按节点目标整理内容。',skills:[],mcp_servers:[],revision:0,definition}));
      }
      for(let i=0;i<2;i++){
        const nodes=Array.from({length:6},(_,n)=>({id:'step-'+(n+1),name:'第 '+(n+1)+' 步：跨团队项目事实、依赖与交付风险核对',goal:Array.from({length:6},()=> '逐项核对材料来源 <draft>、负责人和截止时间，说明缺失输入、风险依据与下一步。').join('\n'),agent_id:auditAgents[i&&n===0?1:0].id,agent_revision:1,depends_on:n?['step-'+n]:[]}));
        nodes[5].depends_on=['step-4','step-5'];nodes[5].join='any';
        if(i===1)nodes[5].condition={source:'step-5',field:'content',operator:'not_contains',value:'UNIQUE_ROUTE_REVIEW_8e3e'};
        auditWorkflows.push(await api('/api/workflows',{name:'跨团队项目进展与交付风险复盘工作流（上海项目组及客户协作办公室）· '+i,description:'运行准备验收',nodes,revision:0}));
      }
      navigate('workflows');
    });
    const ids=await page.evaluate(()=>auditWorkflows.map(w=>w.id));
    const settled=()=>page.waitForFunction(()=>!state.selected&&!state.busy&&state.view==='workflows'&&!!document.getElementById('flow-definition-directory'));
    await settled();
    const trigger=index=>page.locator('[data-start-flow="'+ids[index]+'"]'),dialog=page.locator('#flow-start-dialog'),body=dialog.locator('.dialog-body'),submit=dialog.locator('[type=submit]');
    const ready=()=>page.waitForFunction(()=>document.getElementById('flow-start-dialog').open&&!flowStartEditor.opening&&flowStartEditor.ready&&!flowStartEditor.busy);
    const open=async index=>{await trigger(index).click();await ready();};
    const activeId=()=>page.evaluate(()=>document.activeElement?.id);
    const close=async index=>{await dialog.locator('.dialog-foot [data-close]').click();await page.waitForFunction(id=>!document.getElementById('flow-start-dialog').open&&document.activeElement?.id===id,await trigger(index).getAttribute('id'));};
    let posts=0;
    page.on('request',request=>{if(request.method()==='POST'&&/\/api\/workflows\/[^/]+\/start$/.test(new URL(request.url()).pathname))posts++;});
    await open(0);
    check('准备后从流程名称开始阅读，不直接聚焦提交',await activeId()==='flow-start-workflow-name'&&await body.evaluate(e=>e.scrollTop)===0);
    check('核对完整流程名称、版本和六个节点',await page.locator('#flow-start-workflow-name').textContent()===await page.evaluate(()=>auditWorkflows[0].name)&&(await page.locator('.flow-start-context').textContent()).includes('v1 · 6 个节点'));
    check('直接执行隐藏业务参数并使用直接执行载荷',await page.locator('#flow-change').isHidden()&&await page.evaluate(()=>flowStartPayload().execution_mode==='direct'&&!('change_id'in flowStartPayload())&&flowStartPayload().grant===false));
    await page.locator('#flow-start-nodes-toggle').focus();await page.keyboard.press('Enter');
    check('节点清单显示实际智能体、绑定版本和执行方式',await page.locator('.flow-start-node-agent').count()===6&&await page.locator('.flow-start-node-agent').allTextContents().then(ts=>ts.every(t=>t.includes('跨团队项目进展整理')&&t.includes('配置 v1')&&t.includes('模拟'))));
    await page.locator('#flow-start-node-step-1').focus();await page.keyboard.press('Enter');
    check('节点详情保留完整名称、目标和输入，标记按文本显示',await page.locator('.flow-start-node-goal').first().textContent()===await page.evaluate(()=>auditWorkflows[0].nodes[0].goal)&&await page.locator('.flow-start-nodes draft').count()===0&&(await page.locator('.flow-start-nodes>li').first().innerText()).includes('流程输入'));
    const reading=await body.evaluate(e=>e.scrollTop);
    await page.evaluate(()=>{state.fingerprint='';render();});
    check('后台目录重绘不打断准备窗口的节点阅读',await page.locator('#flow-start-node-step-1').evaluate(e=>e.parentElement.open)&&await activeId()==='flow-start-node-step-1'&&Math.abs(await body.evaluate(e=>e.scrollTop)-reading)<2);
    await close(0);
    check('关闭准备回到原流程入口，尚未创建运行',posts===0&&await activeId()===await trigger(0).getAttribute('id'));
    await open(1);
    check('业务流程显示变更编号，写入权限仍按具体提案确认',await page.locator('#flow-change').isVisible()&&await page.locator('#flow-start-summary').innerText().then(t=>t.includes('具体写入提案'))&&await page.evaluate(()=>flowStartPayload().grant===false));
    await page.locator('#flow-start-nodes-toggle').click();await page.locator('#flow-start-node-step-6').click();
    check('多上游汇合与分支条件保留完整解释',await page.locator('.flow-start-nodes>li').nth(5).innerText().then(t=>t.includes('任一上游成功后汇合')&&t.includes('等待所有上游结束')&&t.includes('UNIQUE_ROUTE_REVIEW_8e3e')&&t.includes('第 4 步')&&t.includes('第 5 步')));
    await page.locator('#flow-start-node-step-6').click();await page.locator('#flow-start-nodes-toggle').click();

    for(const theme of ['light','dark']){
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;document.querySelector('#flow-start-form>.dialog-body').scrollTop=0;},scale);
          const compact=await dialog.evaluate(e=>{
            const b=e.querySelector('.dialog-body'),f=e.querySelector('.dialog-foot'),d=e.getBoundingClientRect(),field=e.querySelector('#flow-change').getBoundingClientRect(),br=b.getBoundingClientRect(),foot=f.getBoundingClientRect();
            return {overflow:e.scrollWidth>e.clientWidth+1||b.scrollWidth>b.clientWidth+1,inside:d.top>=0&&d.bottom<=innerHeight,fieldVisible:field.top>=br.top&&field.bottom<=br.bottom+1,footerVisible:foot.bottom<=innerHeight,bodyHeight:b.clientHeight,
              fonts:[...e.querySelectorAll('h2,h3,h4,summary,.flow-start-context,.field-help,.button')].filter(x=>x.checkVisibility()).map(x=>parseFloat(getComputedStyle(x).fontSize)),actions:[...e.querySelectorAll('.button,summary')].filter(x=>x.checkVisibility()).map(x=>x.getBoundingClientRect().height>=44&&x.scrollWidth<=x.clientWidth+1)};
          });
          await page.locator('#flow-start-nodes-toggle').click();await page.locator('#flow-start-node-step-1').click();
          const expanded=await dialog.evaluate(e=>({overflow:e.scrollWidth>e.clientWidth+1||e.querySelector('.dialog-body').scrollWidth>e.querySelector('.dialog-body').clientWidth+1,fonts:[...e.querySelectorAll('.flow-start-node-agent,.flow-start-nodes summary')].filter(x=>x.checkVisibility()).map(x=>parseFloat(getComputedStyle(x).fontSize)),nodes:[...e.querySelectorAll('.flow-start-nodes>li')].map(x=>x.scrollWidth<=x.clientWidth+1),lines:[...e.querySelectorAll('.flow-start-node-heading h4')].map(x=>x.clientHeight/parseFloat(getComputedStyle(x).lineHeight)),goal:e.querySelector('.flow-start-node-goal').textContent}));
          await page.locator('#flow-start-node-step-1').click();await page.locator('#flow-start-nodes-toggle').click();
          geometry.push({theme,width,scale,compact,expanded});
          check(theme+' / '+width+' / '+scale+'：首屏参数、固定操作、节点阅读与文字缩放正常',!compact.overflow&&compact.inside&&compact.fieldVisible&&compact.footerVisible&&compact.fonts.every(f=>f>=(scale==='200%'?26:13))&&compact.actions.every(Boolean)&&!expanded.overflow&&expanded.fonts.every(f=>f>=(scale==='200%'?26:13))&&expanded.nodes.every(Boolean)&&expanded.lines.every(n=>n<=2.1)&&expanded.goal.includes('<draft>'));
        }
      }
      await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>{document.documentElement.style.fontSize='200%';document.querySelector('#flow-start-form>.dialog-body').scrollTop=0;});
      await page.screenshot({path:path.join(output,'workflow-start-large-'+theme+'.png')});
      await page.locator('#flow-start-nodes-toggle').click();await page.locator('#flow-start-node-step-1').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
      await page.screenshot({path:path.join(output,'workflow-start-nodes-large-'+theme+'.png')});await page.locator('#flow-start-nodes-toggle').click();
      await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>{document.documentElement.style.fontSize='100%';document.querySelector('#flow-start-form>.dialog-body').scrollTop=0;});
      await page.screenshot({path:path.join(output,'workflow-start-'+theme+'.png')});
    }
    await page.locator('#flow-change').fill('');await submit.click();
    check('缺少业务参数时就近提示并定位输入，不发送启动',await activeId()==='flow-change'&&await page.locator('#flow-change').getAttribute('aria-invalid')==='true'&&posts===0);
    await page.locator('#flow-change').fill('非法 编号');await submit.click();
    check('编号格式在提交前校验并说明允许字符',await page.locator('.field-validation').innerText().then(t=>t.includes('英文字母')&&t.includes('短横线'))&&posts===0);
    await page.locator('#flow-change').fill('change-demo-001');
    check('修正后清除错误并保留字段帮助关联',await page.locator('.field-validation').count()===0&&(await page.locator('#flow-change').getAttribute('aria-describedby')).includes('flow-change-help'));
    await close(1);

    let reads=0;
    const readPattern='**/api/workflows/'+ids[0];
    await page.route(readPattern,route=>{reads++;return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：暂时无法读取流程'})});});
    await trigger(0).click();await page.waitForFunction(()=>flowStartEditor.issue&&!flowStartEditor.opening);
    check('读取失败可重新检查，未误启用提交',await submit.isDisabled()&&await page.locator('[data-flow-start-action=prepare]').isVisible()&&posts===0);
    await page.unroute(readPattern);
    await page.locator('[data-flow-start-action=prepare]').click();await ready();await close(0);
    check('读取重试后关闭仍返回原运行入口',await activeId()===await trigger(0).getAttribute('id')&&reads===1);

    let releaseRead,readArrived,readDone;
    const gate=new Promise(resolve=>releaseRead=resolve),arrived=new Promise(resolve=>readArrived=resolve),done=new Promise(resolve=>readDone=resolve);
    await page.route(readPattern,async route=>{readArrived();await gate;try{await route.continue();}finally{readDone();}});
    await trigger(0).click();await arrived;
    await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.getElementById('flow-start-dialog').open);
    await open(1);releaseRead();await done;await page.unroute(readPattern);
    check('取消读取后的迟到响应不会覆盖后来打开的流程',await page.evaluate(id=>flowStartEditor.identity===id&&flowStartEditor.ready&&document.getElementById('flow-start-workflow-name').textContent===auditWorkflows[1].name,ids[1]));
    await page.locator('#flow-change').fill('change-demo-001');
    const startPattern='**/api/workflows/'+ids[1]+'/start';
    await page.route(startPattern,route=>route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'测试注入：流程版本已更新'})}));
    await submit.click();await page.waitForFunction(()=>flowStartEditor.attempt?.rejected&&!flowStartEditor.busy);
    check('明确拒绝启动后提供重新检查，保留输入',await submit.isDisabled()&&await page.locator('[data-flow-start-action=prepare]').isVisible()&&await page.locator('#flow-change').inputValue()==='change-demo-001'&&posts===1);
    await page.unroute(startPattern);
    await page.locator('[data-flow-start-action=prepare]').click();await ready();
    check('重新检查使用当前配置并保留变更编号，不自动重发',await page.locator('#flow-change').inputValue()==='change-demo-001'&&await page.evaluate(()=>!flowStartEditor.attempt&&!readFlowStart()&&!document.getElementById('flow-consent').checked&&!document.getElementById('flow-mcp-consent').checked)&&posts===1);
    await close(1);
    check('拒绝后重新准备再取消仍回到原流程入口',await activeId()===await trigger(1).getAttribute('id'));

    await open(0);await submit.click();
    await page.waitForFunction(()=>state.view==='workflows'&&state.flowDetail?.run?.status==='SUCCEEDED'&&!document.getElementById('flow-start-dialog').open&&document.querySelector('#flow-run-detail>.panel-heading .toolbar>.pill')?.textContent==='已完成',null,{timeout:60000});
    check('正常准备实际创建并完成六个模拟节点',posts===2&&await page.evaluate(()=>Object.values(state.flowDetail.run.nodes).every(n=>n.status==='SUCCEEDED')&&!readFlowStart()));
    await page.evaluate(()=>{state.flowSection='definitions';navigate('workflows');});await settled();

    let receipt;
    await page.route(startPattern,async route=>{const response=await route.fetch();receipt=await response.json();await route.abort('failed');});
    await open(1);await page.locator('#flow-change').fill('change-demo-001');await submit.click();
    await page.waitForFunction(()=>flowStartEditor.attempt?.uncertain&&!flowStartEditor.busy);
    check('已受理但响应丢失时保留原启动编号供核对',Boolean(receipt?.run?.id)&&posts===3&&await page.evaluate(()=>Boolean(readFlowStart()?.payload.request_id)));
    await page.locator('#flow-start-original-parameters').click();await page.locator('#flow-start-original-parameters').focus();
    const recoveryTop=await body.evaluate(e=>e.scrollTop);await page.evaluate(()=>renderFlowStart());
    check('恢复区域重绘保留原参数展开、焦点与滚动位置',await page.locator('#flow-start-original-parameters').evaluate(e=>e.parentElement.open)&&await activeId()==='flow-start-original-parameters'&&Math.abs(await body.evaluate(e=>e.scrollTop)-recoveryTop)<2);
    await page.locator('#flow-change').fill('change-followup-002');
    check('修改本页参数不会折叠正在核对的原参数或覆盖原请求',await page.locator('#flow-start-original-parameters').evaluate(e=>e.parentElement.open)&&await page.evaluate(()=>readFlowStart().payload.change_id==='change-demo-001'&&readFlowStart().local.change==='change-followup-002')&&posts===3);
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await page.locator('#flow-start-recovery').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));
    await page.screenshot({path:path.join(output,'workflow-start-recovery-large.png')});
    check('恢复操作在大字号下完整可读且保持单一内容滚动',await dialog.evaluate(e=>{const b=e.querySelector('.dialog-body'),buttons=[...e.querySelectorAll('#flow-start-recovery button,.dialog-foot button')];return e.scrollWidth<=e.clientWidth+1&&b.scrollWidth<=b.clientWidth+1&&buttons.every(x=>x.scrollWidth<=x.clientWidth+1&&parseFloat(getComputedStyle(x).fontSize)>=28&&x.getBoundingClientRect().height>=44);}));
    await dialog.locator('.dialog-foot [data-close]').click();await page.waitForFunction(()=>!document.getElementById('flow-start-dialog').open);
    await page.unroute(startPattern);await page.reload();await page.waitForFunction(()=>state.connected&&!state.busy&&!!document.getElementById('flow-start-resume'));
    await page.locator('#flow-start-resume').click();
    check('刷新后恢复原请求和后续输入，未自动启动',await page.locator('#flow-change').inputValue()==='change-followup-002'&&await page.evaluate(()=>flowStartEditor.attempt.payload.change_id==='change-demo-001')&&posts===3);
    await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.getElementById('flow-start-dialog').open&&document.activeElement?.id==='flow-start-resume');
    check('关闭恢复窗口回到目录中的继续核对入口',await activeId()==='flow-start-resume');
    await page.locator('#flow-section-runs').click();await page.waitForFunction(()=>!!document.getElementById('flow-run-directory'));
    await page.locator('#flow-start-resume').click();await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.getElementById('flow-start-dialog').open&&document.activeElement?.id==='flow-start-resume');
    check('从运行记录打开恢复窗口也能返回原核对入口',await activeId()==='flow-start-resume'&&await page.evaluate(()=>state.flowSection==='runs'));
    await page.locator('#flow-start-resume').click();await page.locator('[data-flow-start-action=review]').click();
    await page.waitForFunction(()=>Boolean(flowStartEditor.issue?.receipt)&&!flowStartEditor.busy);
    check('核对找回原运行且不重复创建',await page.evaluate(id=>flowStartEditor.issue.receipt.run.id===id,receipt.run.id)&&posts===3);
    await page.locator('[data-flow-start-action=open]').click();
    await page.waitForFunction(id=>state.selected===id&&state.flowDetail?.run?.id===id&&state.flowDetail.run.status==='WAITING_AUTH'&&!document.getElementById('flow-start-dialog').open,receipt.run.id,{timeout:60000});
    check('打开找回的运行保持提案待授权，并清理恢复入口',await page.evaluate(()=>!readFlowStart()&&state.flowDetail.children['step-1'].draft_count===0)&&posts===3);
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));console.log('Evidence: '+output);
  }finally{
    if(browser)await browser.close();
    if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

