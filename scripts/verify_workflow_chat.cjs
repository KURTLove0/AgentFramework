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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-chat-'));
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
  const check = (name, condition) => { if(!condition)console.error('Last geometry: '+JSON.stringify(geometry.at(-1)));assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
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
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');window.auditAgents=[];
      for(let i=0;i<6;i++)auditAgents.push(await api('/api/agents',{name:'第 '+(i+1)+' 组项目交付风险与材料核对智能体',description:'核对材料与交付事项。',runtime:'mock',model:'',options:{},prompt:'根据任务目标整理内容。',skills:[],mcp_servers:[],revision:0,definition}));
      const a=auditAgents[0];let chat=null;
      for(const message of [auditAgents.map((a,i)=>(i?'再让':'先让')+a.name+'负责'+('逐项核对来源 <draft> 和交付风险并提供依据'.repeat(7))).join('；'),'名称改为跨团队项目进展与交付风险复盘工作流（上海项目组及客户协作办公室）','倒序，'+('请保留各节点的完整目标与依赖说明。'.repeat(30))]){
        chat=await api('/api/workflow-chat',{request_id:'design-'+crypto.randomUUID(),agent_id:a.id,agent_revision:a.revision,message,consent:false,...(chat?{id:chat.id,revision:chat.revision}:{})});
      }
      window.auditChat=chat;navigate('workflows');
    });await page.waitForFunction(()=>!state.busy&&!!document.getElementById('flow-chat-new'));
    const id=await page.evaluate(()=>auditChat.id),dialog=page.locator('#flow-chat-dialog'),reading=page.locator('#flow-chat-reading'),message=page.locator('#flow-chat-message');
    const close=async()=>{await dialog.locator('[data-close]').click();await page.waitForFunction(()=>!document.getElementById('flow-chat-dialog').open);};
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const openHistory=async()=>{
      const history=page.locator('details.flow-conversations');
      if(await history.getAttribute('open')===null)await history.locator('summary').click();
      await history.locator('#flow-chat-link-'+id).click();
      await page.waitForFunction(()=>document.getElementById('flow-chat-dialog').open&&!flowChatEditor.opening);
      await settled();
    };
    const pane=async name=>{if(await page.locator('#flow-chat-panes').isVisible())await page.locator('#flow-chat-pane-'+name).click();};
    let posts=0;page.on('request',r=>{if(new URL(r.url()).pathname==='/api/workflow-chat'&&r.method()==='POST')posts++;});
    await page.locator('#flow-chat-new').click();await settled();
    check('新对话默认保留阅读空间，能展开设计智能体设置',await reading.evaluate(e=>e.clientHeight>260)&&await page.locator('#flow-chat-settings-toggle').isVisible());
    await page.locator('#flow-chat-send').click();
    check('空需求使用原生校验，不发送设计请求',posts===0&&await message.evaluate(e=>e.validity.valueMissing));
    await page.locator('[data-flow-chat-example]').filter({hasText:'按顺序协作'}).click();
    check('示例只填入可编辑需求，不自动提交',posts===0&&(await message.inputValue()).includes('先让'));
    await page.locator('#flow-chat-settings-toggle').click();await page.locator('#flow-chat-agent').selectOption(await page.evaluate(()=>auditAgents[0].id),{force:true});await settled();
    check('设计智能体选择同步到折叠摘要',await page.locator('#flow-chat-settings-toggle').innerText().then(t=>t.includes('第 1 组')));
    await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.getElementById('flow-chat-dialog').open&&document.activeElement?.id==='flow-chat-new');
    check('关闭新对话恢复入口焦点',true);
    await page.locator('#flow-chat-empty').click();await close();await page.waitForFunction(()=>document.activeElement?.id==='flow-chat-empty');
    check('空目录设计入口关闭后也可继续键盘操作',true);
    await openHistory();
    check('真实历史加载六条消息、六个提案节点并锁定设计智能体',await page.locator('#flow-chat-history .chat-message').count()===6&&await page.locator('.flow-proposal-nodes>li').count()===6&&await page.locator('#flow-chat-agent').isDisabled());
    check('长消息与节点目标安全展示原始标记',await page.locator('#flow-chat-history').innerText().then(t=>t.includes('<draft>'))&&await page.locator('#flow-chat-history draft').count()===0);
    await message.fill('还未发送的后续需求');await reading.evaluate(e=>e.scrollTop=400);const draftTop=await reading.evaluate(e=>e.scrollTop);
    await page.locator('#flow-chat-pane-conversation').focus();await page.keyboard.press('ArrowRight');
    check('键盘切换提案并更新选中语义',await page.locator('#flow-chat-pane-proposal').getAttribute('aria-selected')==='true'&&await page.locator('#flow-chat-proposal').getAttribute('role')==='tabpanel'&&!(await reading.isVisible()));
    await page.locator('#flow-proposal-description-toggle').click();await page.locator('.flow-proposal-nodes>li').first().locator('summary').click();
    check('提案可展开完整说明、完整目标与上游输入',await page.locator('.flow-proposal-goal').first().innerText().then(t=>t.includes('<draft>'))&&await page.locator('.flow-proposal-nodes>li').first().innerText().then(t=>t.includes('输入：流程输入')));
    await page.locator('#flow-chat-pane-proposal').focus();await page.keyboard.press('Home');
    check('切换返回保留未发需求和历史阅读位置',await message.inputValue()==='还未发送的后续需求'&&Math.abs(await reading.evaluate(e=>e.scrollTop)-draftTop)<2);
    await message.fill('');
    for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();await pane('conversation');
        const row=await dialog.evaluate((e,args)=>{
          const rect=e.getBoundingClientRect(),r=e.querySelector('#flow-chat-reading'),form=e.querySelector('#flow-chat-form'),send=e.querySelector('#flow-chat-send'),root=parseFloat(getComputedStyle(document.documentElement).fontSize),font=x=>parseFloat(getComputedStyle(e.querySelector(x)).fontSize);
          return {...args,dialog:[e.clientWidth,e.scrollWidth,e.clientHeight,e.scrollHeight],reading:[r.clientWidth,r.clientHeight,r.scrollWidth],composer:[form.getBoundingClientRect().bottom,form.clientHeight,form.scrollHeight],sendBottom:send.getBoundingClientRect().bottom,bottom:rect.bottom,fonts:[font('h2'),font('#flow-chat-settings-toggle'),font('#flow-chat-history .chat-message.user strong'),font('#flow-chat-message')],root,compact:e.dataset.compact==='true'};
        },{width,theme,scale});
        await pane('proposal');Object.assign(row,await page.locator('#flow-chat-proposal').evaluate(e=>{const c=e.querySelector('.flow-chat-proposal-content'),b=e.querySelector('#flow-chat-adopt');return {proposal:[e.clientWidth,e.scrollWidth,c.clientHeight,c.scrollWidth,c.clientWidth],adoptBottom:b.getBoundingClientRect().bottom,actionHeight:b.getBoundingClientRect().height};}));geometry.push(row);
        check(width+'px '+theme+' '+scale+'：对话与提案无横向溢出，正文缩放且操作可达',row.dialog[1]<=row.dialog[0]+2&&row.dialog[3]<=row.dialog[2]+2&&row.reading[2]<=row.reading[0]+2&&row.reading[1]>=180&&row.composer[0]<=row.bottom&&row.sendBottom<=row.bottom&&row.fonts[0]>=row.root*1.3&&row.fonts[1]>=row.root*.8&&row.fonts[2]>=row.root*.75&&row.fonts[3]>=row.root&&row.proposal[1]<=row.proposal[0]+2&&row.proposal[3]<=row.proposal[4]+2&&row.proposal[2]>=300&&row.adoptBottom<=row.bottom&&row.actionHeight>=44);
        if(width===1024&&scale==='200%'){await page.screenshot({path:path.join(output,'proposal-large-'+theme+'.png')});await pane('conversation');await reading.evaluate(e=>e.scrollTop=e.scrollHeight);await page.screenshot({path:path.join(output,'conversation-large-'+theme+'.png')});}
      }
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();await pane('conversation');
    // A background GET of the conversations uses the same URL. A one-shot
    // URL route would be gone before the callback could check the method.
    let nextSend=null;
    await page.route('**/api/workflow-chat',route=>{
      if(route.request().method()!=='POST'||!nextSend)return route.continue();
      const handle=nextSend;
      nextSend=null;
      return handle(route);
    });
    const interceptNextSend=async handle=>{
      nextSend=handle;
      // Exercise the interleaving on every run, regardless of poll timing.
      await page.evaluate(async()=>{await api('/api/workflow-chat');});
    };
    let release,arrived;const arrivedPromise=new Promise(r=>arrived=r),gate=new Promise(r=>release=r);
    await interceptNextSend(async route=>{const response=await route.fetch();arrived();await gate;await route.fulfill({response});});
    await message.fill('请说明目前的设计思路');await page.locator('#flow-chat-send').click();await arrivedPromise;
    await message.fill('等待时继续记录的下一条需求');
    const old=await page.evaluate(()=>{
      const region=document.getElementById('flow-chat-reading'),p=document.querySelector('[data-flow-message="0"] p');region.focus({preventScroll:true});region.scrollTop+=p.getBoundingClientRect().top-region.getBoundingClientRect().top+80;
      const selection=getSelection(),range=document.createRange();range.setStart(p.firstChild,8);range.setEnd(p.firstChild,30);selection.removeAllRanges();selection.addRange(range);window.originalMessageNode=p;
      return {text:selection.toString(),top:p.getBoundingClientRect().top};
    });
    release();await page.waitForFunction(()=>state.flowChat?.revision===4&&!flowChatEditor.busy);await settled();
    const kept=await page.evaluate(()=>({same:originalMessageNode===document.querySelector('[data-flow-message="0"] p'),text:getSelection().toString(),top:originalMessageNode.getBoundingClientRect().top,focus:document.activeElement?.id}));
    if(!kept.same||kept.text!==old.text||Math.abs(kept.top-old.top)>=3)console.error({old,kept});
    check('新回复追加到原历史，保留正在选择的文本和阅读位置',kept.same&&kept.text===old.text&&Math.abs(kept.top-old.top)<3&&kept.focus!=='flow-chat-message');
    check('等待时输入的后续需求不被清空，最新回复入口可用',await message.inputValue()==='等待时继续记录的下一条需求'&&await page.locator('#flow-chat-latest').isVisible()&&posts===1);
    await pane('proposal');
    check('提案未变化时保留已展开的审查内容',await page.locator('.flow-proposal-description').evaluate(e=>e.open)&&await page.locator('.flow-proposal-nodes>li details').first().evaluate(e=>e.open));
    await pane('conversation');await page.locator('#flow-chat-latest').click();
    check('用户主动查看最新回复后到达底部并收起入口',await reading.evaluate(e=>Math.abs(e.scrollHeight-e.clientHeight-e.scrollTop)<3)&&!(await page.locator('#flow-chat-latest').isVisible()));
    let savedRevision;
    await interceptNextSend(async route=>{
      const response=await route.fetch();
      savedRevision=(await response.json()).revision;
      await route.abort('failed');
    });
    await message.fill('名称改为恢复后确认的项目协作流程');await page.locator('#flow-chat-send').click();await page.waitForFunction(()=>!!flowChatEditor.record&&!flowChatEditor.busy);
    check('响应中断保留原需求并要求只读核对',savedRevision===5&&await page.locator('#flow-chat-recovery').innerText().then(t=>t.includes('发送结果尚未确认'))&&await page.locator('#flow-chat-send').isDisabled()&&posts===2);
    await page.locator('#flow-chat-original').click();await page.locator('#flow-chat-original').focus();
    await page.evaluate(()=>{window.originalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.startsWith('workflow-design:'))throw new DOMException('Test quota','QuotaExceededError');return originalSetItem.call(this,k,v);};});
    await message.fill('网络核对期间继续记录的新需求');await page.locator('#flow-chat-original').focus();await page.evaluate(()=>persistFlowChatRequest());await page.evaluate(()=>renderFlowChatRequest());
    check('恢复区域重绘保留展开状态和键盘焦点',await page.locator('#flow-chat-recovery details').evaluate(e=>e.open)&&await page.evaluate(()=>document.activeElement?.id==='flow-chat-original'));
    await page.evaluate(()=>{Storage.prototype.setItem=originalSetItem;persistFlowChatRequest();});await close();await page.waitForFunction(()=>!!document.getElementById('flow-chat-recover'));
    await page.reload();await page.waitForFunction(()=>state.connected&&!state.busy&&!!document.getElementById('flow-chat-recover'));
    await page.locator('#flow-chat-recover').click();await page.waitForFunction(()=>!flowChatEditor.opening);await settled();
    check('刷新恢复保留原请求与后续输入',await message.inputValue()==='网络核对期间继续记录的新需求'&&await page.evaluate(()=>flowChatEditor.record.payload.message==='名称改为恢复后确认的项目协作流程'));
    await page.locator('#flow-chat-action-review').click();await page.waitForFunction(()=>flowChatEditor.receipt?.state==='COMPLETE'&&!flowChatEditor.busy);
    check('只读核对找到已保存结果，不重复提交',posts===2&&await page.locator('#flow-chat-action-result').isVisible());
    await page.locator('#flow-chat-action-result').click();await settled();
    check('查看结果采用最新提案并保留后续草稿',await page.evaluate(()=>state.flowChat.revision===5&&state.flowChat.proposal.name==='恢复后确认的项目协作流程'&&!readFlowChatRequest())&&await message.inputValue()==='网络核对期间继续记录的新需求');
    await close();await openHistory();await close();await page.waitForFunction(id=>document.activeElement?.id==='flow-chat-link-'+id,id);
    check('关闭历史对话返回原历史行，而非页面起点',true);
    await page.route('**/api/workflow-chat/'+id,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：历史暂不可用'})}),{times:1});
    await openHistory();
    check('历史读取失败显示明确的重试操作',await page.locator('#flow-chat-action-reload').isVisible()&&await page.locator('#flow-chat-send').isDisabled());
    await page.locator('#flow-chat-action-reload').click();await page.waitForFunction(()=>!flowChatEditor.opening&&!flowChatEditor.openError);await settled();
    check('重新读取恢复同一对话与提案，不新建请求',await page.evaluate(id=>state.flowChat.id===id&&state.flowChat.revision===5,id)&&posts===2);
    await pane('proposal');await page.locator('#flow-chat-adopt').click();await page.waitForFunction(()=>document.getElementById('flow-editor-dialog').open&&!controlsQueued);
    check('审查提案进入画布并保留六个真实节点',await page.locator('#flow-name').inputValue()==='恢复后确认的项目协作流程'&&await page.evaluate(()=>flowDesign.nodes.length===6&&flowDesign.nodes[0].goal.includes('<draft>')));
    await page.locator('#flow-editor-form [type=submit]').click();await page.waitForFunction(()=>!document.getElementById('flow-editor-dialog').open&&!state.busy);
    const workflowID=await page.evaluate(()=>state.flows.workflows.find(w=>w.name==='恢复后确认的项目协作流程')?.id);
    check('确认保存后才创建工作流',Boolean(workflowID));
    await page.locator('[data-start-flow="'+workflowID+'"]').click();await page.waitForFunction(()=>flowStartEditor.ready&&!flowStartEditor.opening);await page.locator('#flow-start-form [type=submit]').click();
    await page.waitForFunction(()=>state.flowDetail?.run?.status==='SUCCEEDED'&&!document.getElementById('flow-start-dialog').open,null,{timeout:60000});
    check('提案保存后的流程真实执行六个节点并通过验收',await page.evaluate(()=>Object.values(state.flowDetail.run.nodes).length===6&&Object.values(state.flowDetail.run.nodes).every(n=>n.status==='SUCCEEDED')));
    await page.evaluate(()=>{state.flowSection='definitions';navigate('workflows');});await page.waitForFunction(()=>!state.busy&&!!document.getElementById('flow-chat-new'));await openHistory();await close();
    let releaseRead,readArrived;const readReady=new Promise(r=>readArrived=r),readGate=new Promise(r=>releaseRead=r);
    await page.route('**/api/workflow-chat/'+id,async route=>{const response=await route.fetch();readArrived();await readGate;await route.fulfill({response});},{times:1});
    await page.locator('#flow-chat-link-'+id).click();await readReady;await close();await page.locator('#flow-chat-new').click();releaseRead();await settled();await page.waitForTimeout(150);
    check('关闭旧读取后新开对话，不会被迟到结果覆盖',await page.evaluate(()=>!state.flowChat&&!flowChatEditor.identity&&!flowChatEditor.opening)&&await page.locator('#flow-chat-history .flow-chat-intro').isVisible());
    await page.locator('[data-flow-chat-example]').filter({hasText:'自主创建执行智能体'}).click();await page.locator('#flow-chat-send').click();await page.waitForFunction(()=>state.flowChat?.proposal?.agent_drafts?.length===2&&!flowChatEditor.busy);await settled();await pane('proposal');
    check('新智能体提案明确保存时创建，尚未写入目录',await page.locator('.flow-draft-summary>summary').innerText().then(t=>t.includes('2 个新智能体')&&t.includes('保存时创建'))&&await page.evaluate(()=>state.agents.length===6));
    await page.locator('.flow-draft-summary>summary').click();await page.locator('.flow-draft-summary article').first().locator('summary').click();
    check('新智能体执行指令可完整展开审查',await page.locator('.flow-agent-prompt').first().isVisible()&&await page.locator('.flow-agent-prompt').first().innerText().then(t=>t.length>20));
    await page.screenshot({path:path.join(output,'agent-draft-proposal.png')});await page.locator('#flow-chat-adopt').click();await page.waitForFunction(()=>document.getElementById('flow-editor-dialog').open&&!controlsQueued);await page.locator('#flow-name').fill('新智能体协作流程验收');await page.locator('#flow-editor-form [type=submit]').click();await page.waitForFunction(()=>!document.getElementById('flow-editor-dialog').open&&!state.busy);
    await page.waitForFunction(()=>state.agents.length===8&&state.flows.workflows.some(w=>w.name==='新智能体协作流程验收'&&w.nodes.length===2));
    check('保存提案时一次创建工作流和两个专用智能体',true);
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));console.log('Evidence: '+output);
  }finally{
    if(browser)await browser.close();
    if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

