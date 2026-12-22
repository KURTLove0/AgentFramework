/* Evaluation reading with seeded long reports and one real mock task in disposable data. */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn,execFileSync}=require('node:child_process'),{chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),delay=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'evaluation-ui-'));console.log('Evidence: '+output);
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
 const python=process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python'),dataDir=path.join(output,'data');
 const server=spawn(python,['-m','agent_framework','--data-dir',dataDir,'--tenant','ui-evaluation','serve','--host','127.0.0.1','--port',String(port),'--principal','reviewer'],{cwd:root,stdio:['ignore','pipe','pipe']});
 let browser,serverLog='',launchError;server.on('error',e=>launchError=e);server.stdout.on('data',d=>serverLog+=d);server.stderr.on('data',d=>serverLog+=d);
 const checks=[],geometry=[],check=(name,condition)=>{if(!condition)console.error(JSON.stringify(geometry.at(-1)));assert.ok(condition,name);checks.push(name);console.log('PASS '+name);};
 try{
  const url='http://127.0.0.1:'+port;for(let n=0;;n++){if(launchError)throw launchError;if(server.exitCode!==null||n>100)throw Error(serverLog);try{if((await fetch(url+'/api/session')).ok)break;}catch{}await delay(100);}
  browser=await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER||'chrome'});const page=await browser.newPage({viewport:{width:1024,height:768},reducedMotion:'reduce'}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  // Poll the resolved value: waitForFunction treats an async predicate's Promise as truthy.
    const eventually=async(predicate,arg)=>{const until=Date.now()+30000;do{if(await page.evaluate(predicate,arg))return;await delay(100);}while(Date.now()<until);throw Error('Timed out waiting for resolved browser condition');};
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
  await page.goto(url);await page.waitForFunction(()=>state.connected&&!state.busy);
  const fixture=await page.evaluate(async()=>{
   const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
   const agent=await api('/api/agents',{name:'跨部门项目材料核对与交付审阅——'+'长期资料核查'.repeat(8),description:'隔离验收',runtime:'mock',model:'',options:{},prompt:'核对材料。',skills:[],mcp_servers:[],revision:0,definition});
   const goal=Array.from({length:20},(_,i)=>'第 '+(i+1)+' 项：核对材料来源、责任人和结论。 <evaluation>\n'+'完整保留尚待确认的问题和审阅依据。'.repeat(3)).join('\n\n');
   const run=(await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false})).run.run_id;return {agent,goal,run};
  });await eventually(async id=>(await api('/api/runs/'+id)).run.status==='SUCCEEDED',fixture.run);
  await page.evaluate(()=>api('/api/agent-evaluations/evaluate',{}));
  const seed=String.raw`import sqlite3,json,sys,time,copy
db=sqlite3.connect(sys.argv[1]);row=db.execute('SELECT tenant,project,principal,data FROM agent_evaluations ORDER BY rowid DESC LIMIT 1').fetchone();base=json.loads(row[3]);scope=row[:3]
for i in range(54):
 r=copy.deepcopy(base);r.update(id='evaluation-fixture-'+str(i),run_id=base['run_id'] if i==53 else 'run-fixture-'+str(i),goal=base['goal']+' TailEvaluationNeedle'+str(i),created_at=time.time()+i/1000,verdict='FAIL',score=62,effective_threshold=85,assessment={'scope':'BUSINESS_RULES','quality_status':'RULES_CHECKED'})
 r['evaluation_contract'].pop('execution_protocol_ref',None)
 r['dimensions']=[{'name':'身份一致性','score':10,'maximum':10},{'name':'职责履行','score':20,'maximum':35},{'name':'标准达成','score':12,'maximum':35},{'name':'任务交付','score':20,'maximum':20}]
 r['reasons']=['第 '+str(j+1)+' 项待核对：缺少完整来源与审阅证据。 <reason>\n'+'需补充责任人和明确结论。'*12 for j in range(8)]
 for duty in r['responsibilities']:duty.update(description='核对交付材料与责任依据。'*20,score=50,minimum_score=80,weight=100)
 db.execute('INSERT INTO agent_evaluations VALUES(?,?,?,?,?,?,?,?)',(*scope,r['id'],r['run_id'],'fixture-'+str(i),json.dumps(r),r['created_at']))
 a={'id':'alert-fixture-'+str(i),'evaluation_id':r['id'],'run_id':r['run_id'],'agent_id':r['agent_id'],'agent_name':r['agent_name'],'score':62,'threshold':85,'reasons':r['reasons'],'message':'待复核交付材料 <alert>\n'+'请核对证据并补充原始出处。'*40}
 db.execute('INSERT INTO agent_alerts VALUES(?,?,?,?,?,?,NULL,?)',(*scope,a['id'],r['id'],json.dumps(a),r['created_at']))
db.commit();db.close()`;
  execFileSync(python,['-c',seed,path.join(dataDir,'runtime.sqlite3')]);
  await page.evaluate(()=>navigate('evaluations'));await page.waitForFunction(()=>state.view==='evaluations'&&!state.busy&&!!state.evaluationHistory?.data&&!!state.evaluationAlertList?.data);await settled();
  await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
  const first=page.locator('[data-alert-id="alert-fixture-53"]');await first.evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));
  await page.locator('[data-evaluation-id="evaluation-fixture-53"] [data-view-evaluation]').click();await page.waitForFunction(()=>evaluationRecordState?.report);await settled();
  const dialog=page.locator('#operations-dialog'),reportReady=async()=>{await page.waitForFunction(()=>evaluationRecordState?.report);await settled();},close=async()=>{await page.locator('#evaluation-record-close-bottom').click();await page.waitForFunction(()=>!$('#operations-dialog').open);await settled();};
  const record=()=>page.locator('[data-evaluation-id="evaluation-fixture-53"] [data-view-evaluation]'),open=async()=>{await record().click();await reportReady();};
  check('真实分页返回长评测与提醒，并保留阈值结论',await page.evaluate(()=>state.evaluationHistory.data.reports.length===50&&state.evaluationHistory.data.has_more&&state.evaluationAlertList.data.alerts.length===50&&state.evaluationAlertList.data.has_more)&&await page.locator('#evaluation-record-result').textContent()==='业务规则检查 62 分 · 未达标'&&(await page.locator('.evaluation-record-result').textContent()).includes('85'));
  await page.locator('#evaluation-record-source>summary').click();
  check('完整冻结目标和名称保留原文、换行并转义',await page.locator('#evaluation-record-goal').textContent()===fixture.goal+' TailEvaluationNeedle53'&&await page.locator('#evaluation-record-agent').textContent()===fixture.agent.name&&await dialog.locator('evaluation').count()===0);
  await page.locator('#evaluation-record-goal').focus();await page.keyboard.press('End');await page.waitForFunction(()=>{const e=$('#evaluation-record-goal');return e.scrollTop+e.clientHeight>=e.scrollHeight-2;});check('明细长目标可用键盘滚动到末尾',await page.locator('#evaluation-record-goal').evaluate(e=>e.scrollHeight>e.clientHeight));
  await page.locator('#evaluation-record-source>summary').click();await page.locator('#evaluation-record-reasons').focus();await page.keyboard.press('End');await page.waitForFunction(()=>{const e=$('#evaluation-record-reasons');return e.scrollTop+e.clientHeight>=e.scrollHeight-2;});check('完整扣分原因可读到最后一项',await page.locator('#evaluation-record-reasons li').count()===8&&await dialog.locator('reason').count()===0);
  await page.locator('#evaluation-record-dimensions>summary').click();await page.locator('#evaluation-record-duties>summary').click();await page.locator('#evaluation-record-rules>summary').click();check('职责映射、评分维度和冻结依据仍可检查',await dialog.locator('.evaluation-dimensions>span').count()===4&&(await page.locator('#evaluation-record-duties').textContent()).includes('要求 80 分')&&(await page.locator('#evaluation-record-rules').textContent()).includes('执行时冻结'));
  await close();
  check('关闭记录回到对应历史入口',await record().evaluate(e=>e===document.activeElement));
  const navigationState=await page.evaluate(()=>({route:location.hash,history:state.evaluationHistory.cursor,alert:state.evaluationAlertList.cursor}));
  for(const [target,container] of [['evaluation-alert-title','#evaluation-alert-inbox'],['evaluation-score-title','.evaluation-window-head'],['evaluation-history-title','#evaluation-history-panel']]){
   await page.locator('#evaluation-section-navigation [data-evaluation-section="'+target+'"]').click();
   check('页内直达 '+target+' 聚焦可见标题并保持查询位置',await page.evaluate(({target,before})=>{const el=document.getElementById(target),r=el.getBoundingClientRect(),bar=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-height'))||76;return el===document.activeElement&&r.top>=bar-1&&r.bottom<innerHeight&&location.hash===before.route&&state.evaluationHistory.cursor===before.history&&state.evaluationAlertList.cursor===before.alert;},{target,before:navigationState}));
   await page.locator(container+' .evaluation-section-return').click();await page.waitForFunction(()=>document.activeElement.id==='evaluation-section-navigation');
  }
  await page.screenshot({path:path.join(output,'section-navigation.png')});
  await page.locator('.evaluation-score-identity>summary').click();check('评分汇总保留可展开的完整智能体名称',await page.locator('.evaluation-score-identity .evaluation-reading').textContent()===fixture.agent.name);await page.locator('.evaluation-score-identity>summary').click();
  for(const width of [1024,1280,1440,1920]){await page.setViewportSize({width,height:768});for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
   await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
   const g=await page.evaluate(args=>{const root=parseFloat(getComputedStyle(document.documentElement).fontSize),alert=$('[data-alert-id="alert-fixture-53"]'),title=$('[data-evaluation-id="evaluation-fixture-53"] .evaluation-history-title-button span'),name=$('.evaluation-score-name');return {...args,root,document:[document.documentElement.clientWidth,document.documentElement.scrollWidth],alert:[alert.clientWidth,alert.scrollWidth],historyLines:title.clientHeight/parseFloat(getComputedStyle(title).lineHeight),nameLines:name.clientHeight/parseFloat(getComputedStyle(name).lineHeight),summary:parseFloat(getComputedStyle(alert.querySelector('summary')).fontSize),actions:[...alert.querySelectorAll('a,button,summary')].map(e=>e.getBoundingClientRect().height)};},{width,theme,scale});
   await open();g.record=await dialog.evaluate(d=>{const result=$('#evaluation-record-result').getBoundingClientRect(),footer=d.querySelector('.dialog-foot').getBoundingClientRect(),r=d.getBoundingClientRect();return {top:r.top,bottom:r.bottom,overflow:d.scrollWidth-d.clientWidth,result:result.toJSON(),footer:footer.toJSON(),reasonTop:$('#evaluation-record-reasons').getBoundingClientRect().top,button:parseFloat(getComputedStyle($('#evaluation-record-run')).fontSize),body:d.querySelector('.dialog-body').clientHeight,reading:$('dialog .evaluation-reading').getBoundingClientRect().height};});geometry.push(g);
   check(width+'px '+theme+' '+scale+'：预览、结论及固定操作可读',g.document[1]<=g.document[0]+2&&g.alert[1]<=g.alert[0]+2&&g.historyLines<=2.05&&g.nameLines<=2.05&&g.summary>=g.root*.8&&g.actions.every(h=>h>=44)&&g.record.top>=0&&g.record.bottom<=768&&g.record.overflow<=2&&g.record.result.bottom<g.record.footer.top&&g.record.button>=g.root*.8&&g.record.body>=200&&g.record.footer.top-g.record.reasonTop>=80);
   if(width===1024&&scale==='200%')await page.screenshot({path:path.join(output,'record-'+theme+'.png')});await close();
   if(width===1024&&scale==='200%'){await first.locator('summary').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));await page.screenshot({path:path.join(output,'alerts-'+theme+'.png')});}
  }}
  await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
  await first.locator('summary').click();const reading=first.locator('[aria-label="完整提醒原因"]');await reading.evaluate(e=>{e.focus();const nodes=evaluationReadingNodes(e);getSelection().setBaseAndExtent(nodes[2],45,nodes[0],5);e.scrollTop=230;});const before=await reading.evaluate(e=>({top:e.scrollTop,window:scrollY}));await page.evaluate(()=>render());await settled();
  check('页面重绘保留提醒原因的跨段选区、焦点和阅读位置',await reading.evaluate((e,b)=>{const nodes=evaluationReadingNodes(e),s=getSelection();return e===document.activeElement&&s.anchorNode===nodes[2]&&s.anchorOffset===45&&s.focusNode===nodes[0]&&s.focusOffset===5&&e.scrollTop===b.top&&Math.abs(scrollY-b.window)<2;},before));
  await reading.evaluate(e=>{getSelection().removeAllRanges();e.focus();});await page.keyboard.press('End');await page.waitForFunction(()=>{const e=document.activeElement;return e.scrollTop+e.clientHeight>=e.scrollHeight-2;});check('提醒原因支持键盘滚动且完整消息被转义',await reading.evaluate(e=>e.scrollHeight>e.clientHeight)&&await first.locator('alert,reason').count()===0&&(await first.locator('[aria-label="完整提醒"]').textContent()).includes('<alert>\n'));
  await first.locator('summary').click();
  await page.locator('#evaluation-history-search').fill('TailEvaluationNeedle53');await page.waitForFunction(()=>state.evaluationHistory.data?.filtered_total===1&&!state.evaluationHistory.pending);await settled();check('历史搜索能匹配预览以外的目标',await page.locator('.evaluation-history-row').count()===1);
  await open();await page.locator('#evaluation-record-run').click();await page.waitForFunction(()=>state.view==='workbench'&&state.detail&&!state.busy);check('固定入口打开原来的真实模拟任务',await page.evaluate(id=>state.detail.run.run_id===id,fixture.run));await page.goBack();await page.waitForFunction(()=>state.view==='evaluations'&&!state.busy);await page.waitForFunction(()=>document.activeElement?.dataset.viewEvaluation==='evaluation-fixture-53');check('从任务返回保留历史搜索和记录入口',await page.locator('#evaluation-history-search').inputValue()==='TailEvaluationNeedle53');
  const recordURL='**/api/agent-evaluations/evaluation-fixture-53';await page.route(recordURL,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'明细暂时无法读取'})}),{times:1});await record().click();await page.waitForFunction(()=>!!evaluationRecordState?.error);check('明细读取失败在窗口内提供恢复入口',await page.locator('#evaluation-record-retry').isVisible()&&await page.locator('#evaluation-record-close-bottom').isEnabled());await page.locator('#evaluation-record-retry').click();await reportReady();check('重试成功定位结论且不留下失效按钮',await page.evaluate(()=>document.activeElement.id==='evaluation-record-result'&&!$('#evaluation-record-retry')));await close();
  let release,arrive;const gate=new Promise(r=>release=r),arrived=new Promise(r=>arrive=r);await page.route(recordURL,async route=>{const response=await route.fetch();arrive();await gate;await route.fulfill({response});},{times:1});await record().click();await arrived;await page.locator('#evaluation-record-close').click();await page.waitForFunction(()=>!$('#operations-dialog').open);await page.locator('[data-operation="policy-edit"]').click();await page.locator('#evaluation-threshold').fill('87');release();await settled();await delay(100);check('迟到的只读记录不覆盖后来打开的设置',await page.evaluate(()=>$('#operations-dialog').dataset.mode==='settings'&&$('#evaluation-threshold').value==='87'));await page.locator('#evaluation-threshold').fill('80');await page.locator('#operations-dialog .dialog-foot [data-close]').click();await page.waitForFunction(()=>!$('#operations-dialog').open);
  // Acknowledgements use real API mutations against the seeded disposable inbox.
  let writes=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/acknowledge'))writes++;});
  // Before commit the row owns the busy state. A poll can remove that row
  // after commit, before the POST receipt arrives. Exercise both states.
  const arrivedAck=Promise.withResolvers(),commit=Promise.withResolvers();
  const committed=Promise.withResolvers(),receipt=Promise.withResolvers();
  await page.route('**/api/agent-alerts/alert-fixture-53/acknowledge',async route=>{
    arrivedAck.resolve();await commit.promise;
    const response=await route.fetch();
    committed.resolve();await receipt.promise;
    await route.fulfill({response});
  },{times:1});
  await page.locator('#acknowledge-alert-fixture-53').click();await arrivedAck.promise;
  try{
    await page.evaluate(()=>{render();$('#acknowledge-alert-fixture-53').click();});
    await settled();
    check('确认等待跨重绘可见并阻止重复提交',writes===1&&await page.locator('#acknowledge-alert-fixture-53').getAttribute('aria-busy')==='true');
    commit.resolve();await committed.promise;
    await page.evaluate(async()=>{await loadEvaluationAlerts({reusePending:false,background:true});render();});
    await settled();
    check('列表先于回执刷新时，已阅行移除且等待提示仍可见',
      await first.count()===0&&await page.locator('[data-alert-operation="alert-fixture-53"][data-phase="pending"]').isVisible()&&writes===1);
  }finally{commit.resolve();receipt.resolve();}
  await page.waitForFunction(()=>evaluationAlertWrites.size===0&&!state.evaluationAlertList.pending);await settled();
  check('确认已阅实际保存且保留记录总数',await page.evaluate(()=>state.evaluationAlertList.data.counts.open===53&&state.evaluationAlertList.data.counts.acknowledged===1&&state.evaluationAlertList.data.counts.all===54)&&await first.count()===0);
  await page.locator('#evaluation-alert-filter-acknowledged').click();await page.waitForFunction(()=>!state.evaluationAlertList.pending&&state.evaluationAlertList.data?.status==='acknowledged');await first.locator('[data-view-evaluation]').click();await reportReady();check('已确认提醒仍打开产生时的评测记录',await page.evaluate(()=>evaluationRecordState.origin==='alert'&&evaluationRecordState.report.id==='evaluation-fixture-53'));await close();
  await page.locator('#evaluation-history-search').fill('');await page.waitForFunction(()=>!state.evaluationHistory.pending&&state.evaluationHistory.data?.filtered_total===54);await page.locator('#evaluation-history-next').click();await page.waitForFunction(()=>!state.evaluationHistory.pending&&state.evaluationHistory.stack.length===1);check('历史翻页保留真实游标并聚焦可见标题',await page.evaluate(()=>state.evaluationHistory.data.reports.length===4&&document.activeElement.id==='evaluation-history-title'));
  await page.locator('#evaluation-alert-filter-open').click();await page.waitForFunction(()=>!state.evaluationAlertList.pending&&state.evaluationAlertList.data?.status==='open');
  const alertsURL='**/api/agent-alerts?*';
  const failList=route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'提醒目录暂时不可读'})});
  // Fail only the list read after the acknowledgement succeeds. A poll
  // before the click must still be able to display the selected alert.
  await page.route('**/api/agent-alerts/alert-fixture-52/acknowledge',async route=>{
    const response=await route.fetch();
    await page.route(alertsURL,failList);
    await route.fulfill({response});
  },{times:1});
  await page.locator('#acknowledge-alert-fixture-52').click();
  await page.waitForFunction(()=>evaluationAlertWrites.size===0&&!!state.evaluationAlertList.error);
  check('确认后读取失败仍明确保留已确认的结果',await page.locator('.evaluation-alert-feedback').textContent().then(t=>t.includes('提醒已确认'))&&await page.locator('#evaluation-alert-retry').isVisible());
  await page.unroute(alertsURL,failList);
  const priorWrites=writes;
  await page.locator('#evaluation-alert-retry').focus();
  const preserved=await page.evaluate(async()=>{
    const before=state.evaluationAlertList.request;
    await loadOperations();render();
    return state.evaluationAlertList.request===before&&!!state.evaluationAlertList.error&&document.activeElement.id==='evaluation-alert-retry';
  });
  check('后台同步保留失败提示、重试入口及键盘焦点',preserved);
  await page.locator('#evaluation-alert-retry').click();
  await page.waitForFunction(()=>!state.evaluationAlertList.pending&&!state.evaluationAlertList.error);
  check('只读重试恢复剩余提醒且不再写入',writes===priorWrites&&await page.evaluate(()=>state.evaluationAlertList.data.counts.open===52&&state.evaluationAlertList.data.counts.acknowledged===2));
  const historyURL='**/api/agent-evaluations?*',drop=route=>route.abort('failed');
  const synced=()=>page.locator('#updated').innerText().then(text=>text.includes('已同步到本机'));
  const rows=()=>page.evaluate(()=>({
   history:Array.from(document.querySelectorAll('.evaluation-history-row'),e=>e.dataset.evaluationId),
   alerts:Array.from(document.querySelectorAll('[data-alert-id]'),e=>e.dataset.alertId),
   page:state.evaluationHistory.stack.length,filter:state.evaluationAlertList.status
  }));
  const beforeFailure=await rows();
  await page.route(historyURL,drop);await page.route(alertsURL,drop);
  await page.evaluate(()=>requestPageRefresh());
  assert.deepEqual(await rows(),beforeFailure);
  check('评测明细和提醒断线后保留原页与记录，分别给出中文提示',
   beforeFailure.history.length===4&&beforeFailure.alerts.length>0&&
   (await page.locator('.evaluation-history-error').innerText()).includes('无法连接本地服务')&&
   (await page.locator('#evaluation-alert-rows').innerText()).includes('无法连接本地服务')&&!await synced());
  await page.unroute(alertsURL,drop);await page.locator('#evaluation-alert-retry').click();
  await page.waitForFunction(()=>!state.evaluationAlertList.pending&&!state.evaluationAlertList.error);
  check('提醒已恢复时仍提示评测历史未同步',await page.locator('#evaluation-history-retry').isVisible()&&!await synced());
  await page.unroute(historyURL,drop);await page.locator('#evaluation-history-retry').click();
  await page.waitForFunction(()=>!state.evaluationHistory.pending&&!state.evaluationHistory.error);
  assert.deepEqual(await rows(),beforeFailure);
  check('同页重试完成后同步提示恢复，未重复确认提醒',await synced()&&writes===priorWrites);
  await page.route('**/api/agent-alerts?*cursor=*',drop,{times:1});
  await page.locator('#evaluation-alert-next').click();
  await page.locator('#evaluation-alert-retry').waitFor();
  check('提醒翻页失败不将上一页记录显示为下一页',!(await rows()).alerts.length);
  await page.locator('#evaluation-alert-previous').click();
  await page.waitForFunction(()=>!state.evaluationAlertList.pending&&!state.evaluationAlertList.error);
  assert.deepEqual(await rows(),beforeFailure);
  await page.route(alertsURL,failList);
  await page.locator('#evaluation-alert-filter-all').click();
  await page.waitForFunction(()=>!!state.evaluationAlertList.error);
  await page.unroute(alertsURL,failList);
  await page.evaluate(()=>requestPageRefresh());
  check('手动刷新可以恢复提醒并保留原筛选',writes===priorWrites&&await page.evaluate(()=>!state.evaluationAlertList.error&&state.evaluationAlertList.data?.status==='all'));
  const additional=await page.evaluate(async agent=>{
   const simulated=(await api('/api/tasks',{goal:'真实离线计分验证',agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false})).run.run_id;
   const cancelled=(await api('/api/runs',{goal:'真实取消计分验证',agent_id:agent.id,agent_revision:agent.revision,change_id:'evaluation-cancel-test',execution_mode:'direct',start:false,consent:true,mcp_consent:true})).run.run_id;await api('/api/runs/'+cancelled+'/cancel',{});return {simulated,cancelled};
  },fixture.agent);
  await eventually(async ids=>(await api('/api/runs/'+ids.simulated)).run.status==='SUCCEEDED'&&(await api('/api/runs/'+ids.cancelled)).run.status==='CANCELLED',additional);
  for(const [keyword,verdict,label] of [['真实离线计分验证','SIMULATED','离线演示不计分'],['真实取消计分验证','EXCLUDED','取消不计分']]){
   await page.locator('#evaluation-history-search').fill(keyword);await page.waitForFunction(()=>!state.evaluationHistory.pending&&state.evaluationHistory.data?.filtered_total===1);await page.locator('.evaluation-history-row [data-view-evaluation]').click();await reportReady();check(label+'保留真实结论且不显示分数阈值',await page.evaluate(v=>evaluationRecordState.report.verdict===v,verdict)&&await page.locator('#evaluation-record-result').textContent()===label&&!(await page.locator('.evaluation-record-result').textContent()).includes('阈值'));await close();
  }
  check('浏览器无未捕获异常',errors.length===0);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));
  console.log(JSON.stringify({output,checks:checks.length,errors}));
 }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
