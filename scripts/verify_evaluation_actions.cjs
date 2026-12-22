/* Evaluation action recovery with seeded alerts and real mock execution in disposable data. */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn,execFileSync}=require('node:child_process'),{chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),delay=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'evaluation-actions-'));console.log('Evidence: '+output);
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
  const clickEvaluate=()=>page.locator('#evaluation-evaluate').click(),finishEvaluate=async()=>{await page.waitForFunction(()=>evaluationHistoryOperation()?.phase!=='pending'&&!evaluationHistoryOperation()?.reading);await settled();};
  const notice=id=>page.locator('[data-alert-operation="'+id+'"]'),finishAlert=async id=>{await page.waitForFunction(id=>{const f=evaluationAlertOperation(id);return !!f&&f.phase!=='pending'&&!f.reading&&!evaluationAlertWrites.has(evaluationAlertOperationKey(id));},id);await settled();};
  let evaluationWrites=0,alertWrites=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/agent-evaluations/evaluate'))evaluationWrites++;if(r.method()==='POST'&&r.url().endsWith('/acknowledge'))alertWrites++;});
  // Keep each route registered until its gate closes; expiring the final handler can release another in-flight route.
  const gate=async(pattern,abort=false)=>{let release,arrive,finish,intercepted=false;const pending=new Promise(r=>release=r),arrived=new Promise(r=>arrive=r),finished=new Promise(r=>finish=r);const handler=async route=>{if(intercepted)return route.fallback();intercepted=true;const response=await route.fetch();arrive();await pending;if(abort)await route.abort('failed');else await route.fulfill({response});finish();};await page.route(pattern,handler);return {arrived,release:async()=>{release();await finished;await page.unroute(pattern,handler);}};};
  const fail=pattern=>page.route(pattern,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：读取暂不可用'})}));
  const historyPattern='**/api/agent-evaluations?*',alertsPattern='**/api/agent-alerts?*',evaluatePattern='**/api/agent-evaluations/evaluate';
  const held=await gate(evaluatePattern);await clickEvaluate();await held.arrived;await page.evaluate(()=>{render();$('#evaluation-evaluate').click();});await settled();
  check('历史评测等待跨重绘保留状态并阻止重复提交',evaluationWrites===1&&await page.locator('#evaluation-evaluate').getAttribute('aria-busy')==='true'&&await page.locator('#evaluation-history-feedback').getAttribute('data-phase')==='pending');
  await page.locator('#evaluation-history-search').fill('TailEvaluationNeedle0');await page.waitForFunction(()=>!state.evaluationHistory.pending&&state.evaluationHistory.data?.filtered_total===1);await held.release();await finishEvaluate();
  check('评测回执保留实际数量和后来输入的搜索',await page.evaluate(()=>evaluationHistoryOperation().phase==='confirmed'&&evaluationHistoryOperation().evaluated===1&&$('#evaluation-history-search').value==='TailEvaluationNeedle0'&&document.activeElement.id==='evaluation-history-search')&&await page.locator('.evaluation-action-scope').textContent().then(t=>t.includes('只影响查看')));
  await page.locator('#evaluation-history-dismiss').click();check('收起结果回到可见的补评入口',await page.evaluate(()=>!evaluationHistoryOperation()&&document.activeElement.id==='evaluation-evaluate'));
  await fail(historyPattern);await clickEvaluate();await finishEvaluate();check('补评完成但列表读取失败时保留已确认数量',await page.evaluate(()=>evaluationHistoryOperation().phase==='confirmed'&&evaluationHistoryOperation().evaluated===1&&!!evaluationHistoryOperation().readError));await page.unroute(historyPattern);
  const written=evaluationWrites;await page.locator('#evaluation-history-check').click();await finishEvaluate();check('补评结果只读恢复不重复提交',evaluationWrites===written&&await page.evaluate(()=>!evaluationHistoryOperation().readError&&document.activeElement.id==='evaluation-history-feedback'));
  const lost=await gate(evaluatePattern,true);await clickEvaluate();await lost.arrived;await lost.release();await finishEvaluate();check('补评响应丢失明确提示可能部分完成',await page.locator('#evaluation-history-feedback').textContent().then(t=>t.includes('部分或全部'))&&await page.evaluate(()=>evaluationHistoryOperation().phase==='unconfirmed'));
  const beforeReview=evaluationWrites;await clickEvaluate();await finishEvaluate();check('不确定状态的主按钮只读取当前结果',evaluationWrites===beforeReview&&await page.evaluate(()=>evaluationHistoryOperation().phase==='observed')&&(await page.locator('#evaluation-history-feedback').textContent()).includes('是否完整完成仍未确认'));
  await clickEvaluate();await finishEvaluate();check('用户核对后可明确重新评测',evaluationWrites===beforeReview+1&&await page.evaluate(()=>evaluationHistoryOperation().phase==='confirmed'));
  await page.locator('#evaluation-history-search').fill('');
  await page.waitForFunction(()=>state.evaluationHistory.data?.filtered_total===54&&!state.evaluationHistory.pending&&!state.busy);
  const slowHistory=await gate(historyPattern);
  await page.evaluate(()=>{void loadEvaluationHistory({background:true});});
  await slowHistory.arrived;
  let cursor;
  try{
   await page.evaluate(()=>{window.slowHistoryPoll=state.evaluationHistory.promise;});
   await page.locator('#evaluation-history-next').click();
   check('后台刷新时下一页立即响应',await page.evaluate(()=>state.evaluationHistory.stack.length===1));
   await page.waitForFunction(()=>!state.evaluationHistory.pending&&state.evaluationHistory.data?.offset===50);
   cursor=await page.evaluate(()=>state.evaluationHistory.cursor);
  }finally{await slowHistory.release();}
  const applied=await page.evaluate(()=>window.slowHistoryPoll);
  check('迟到的首页结果不覆盖下一页及其游标',applied===false&&await page.evaluate(c=>state.evaluationHistory.stack.length===1&&state.evaluationHistory.cursor===c&&state.evaluationHistory.data?.offset===50,cursor));
  await clickEvaluate();await finishEvaluate();check('补评不重置已有历史页码与游标',await page.evaluate(c=>state.evaluationHistory.stack.length===1&&state.evaluationHistory.cursor===c,cursor));
  const late=await gate(evaluatePattern);await clickEvaluate();await late.arrived;await page.locator('[data-operation="policy-edit"]').click();await page.locator('#evaluation-threshold').fill('87');await late.release();await finishEvaluate();check('补评迟到回执不覆盖后开的设置与输入焦点',await page.evaluate(()=>$('#operations-dialog').open&&$('#evaluation-threshold').value==='87'&&document.activeElement.id==='evaluation-threshold'));await page.locator('#evaluation-threshold').fill('80');await page.locator('#operations-dialog .dialog-foot [data-close]').click();await page.waitForFunction(()=>!$('#operations-dialog').open);
  const navigation=await gate(evaluatePattern);await clickEvaluate();await navigation.arrived;await page.evaluate(()=>navigate('agents'));await page.waitForFunction(()=>state.view==='agents'&&!state.busy);await navigation.release();await finishEvaluate();check('补评迟到回执不导航回评测页',await page.evaluate(()=>state.view==='agents'&&!$('dialog[open]')));await page.evaluate(()=>navigate('evaluations'));await page.waitForFunction(()=>state.view==='evaluations'&&!state.busy);check('返回原空间后仍能看到补评回执',await page.locator('#evaluation-history-feedback').getAttribute('data-phase')==='confirmed');
  // Lose an accepted acknowledgement, then leave its original page before checking it.
  const ack='alert-fixture-53',ackGate=await gate('**/api/agent-alerts/'+ack+'/acknowledge',true);await page.locator('#acknowledge-'+ack).click();await ackGate.arrived;await ackGate.release();await finishAlert(ack);
  check('已阅响应丢失留下持续核对入口',await notice(ack).getAttribute('data-phase')==='unconfirmed'&&await notice(ack).locator('[data-alert-operation-check]').isVisible());
  await fail('**/api/agent-alerts/'+ack);await notice(ack).locator('[data-alert-operation-check]').click();await finishAlert(ack);check('单条核对失败保留不确定状态和错误说明',await notice(ack).getAttribute('data-phase')==='unconfirmed'&&(await notice(ack).textContent()).includes('读取暂不可用'));await page.unroute('**/api/agent-alerts/'+ack);
  await page.locator('#evaluation-alert-next').click();await page.waitForFunction(()=>state.evaluationAlertList.stack.length===1&&!state.evaluationAlertList.pending);const alertCursor=await page.evaluate(()=>state.evaluationAlertList.cursor),ackWrites=alertWrites;await notice(ack).locator('[data-alert-operation-check]').click();await finishAlert(ack);
  check('离开原页后仍可单独核对真实已阅状态',alertWrites===ackWrites&&await notice(ack).getAttribute('data-phase')==='confirmed'&&await page.evaluate(c=>state.evaluationAlertList.cursor===c&&state.evaluationAlertList.stack.length===1,alertCursor));
  const persisted=await page.evaluate(id=>api('/api/agent-alerts/'+id),ack);check('只读单条接口返回真实确认时间且不改写',Number.isFinite(persisted.acknowledged_at)&&alertWrites===ackWrites);
  const other=await page.evaluate(async()=>api('/api/workspaces',{name:'隔离评测空间',business:'验证作用域',scenario:'隔离测试',description:'临时测试空间',revision:0}));const isolated=await page.evaluate(async({id,workspace})=>{try{await api('/api/agent-alerts/'+id,undefined,15000,true,{workspace,payload:undefined});return 200;}catch(e){return e.status;}},{id:ack,workspace:other.id});check('单条提醒读取遵守工作空间边界',isolated===404);
  const serviceScope=String.raw`import sqlite3,sys
from types import SimpleNamespace
from agent_framework.store import Store
from agent_framework.agent_evaluation import AgentEvaluations
store=Store(sys.argv[1])
with store.connect() as db:tenant,project,principal=db.execute('SELECT tenant,project,principal FROM agent_alerts WHERE id=?',(sys.argv[2],)).fetchone()
def service(t,p,u):return AgentEvaluations(SimpleNamespace(tenant=t,principal=u,workspace={'project_id':p},runtime=lambda:SimpleNamespace(store=store)))
assert service(tenant,project,principal).get_alert(sys.argv[2])['acknowledged_at'] is not None
for scope in [('different-tenant',project,principal),(tenant,'different-project',principal),(tenant,project,'different-principal')]:
 try:service(*scope).get_alert(sys.argv[2])
 except KeyError:pass
 else:raise AssertionError('cross-scope alert exposed')
print('scopes-ok')`;
  check('单条读取同时隔离租户、项目和身份',execFileSync(python,['-c',serviceScope,path.join(dataDir,'runtime.sqlite3'),ack],{cwd:root,encoding:'utf8'}).trim()==='scopes-ok');
  const pendingId='alert-fixture-1';await page.route('**/api/agent-alerts/'+pendingId+'/acknowledge',r=>r.abort('failed'),{times:1});await page.locator('#acknowledge-'+pendingId).click();await finishAlert(pendingId);const noReceiptWrites=alertWrites;await notice(pendingId).locator('[data-alert-operation-check]').click();await finishAlert(pendingId);
  check('尚未保存的确认不被误报为成功',alertWrites===noReceiptWrites&&await notice(pendingId).getAttribute('data-phase')==='observed'&&(await notice(pendingId).textContent()).includes('仍可能在处理'));
  await notice(pendingId).locator('[data-acknowledge-alert]').click();await finishAlert(pendingId);check('核对后重新确认真实写入',alertWrites===noReceiptWrites+1&&await notice(pendingId).getAttribute('data-phase')==='confirmed');
  await page.locator('#evaluation-alert-first').click();await page.waitForFunction(()=>state.evaluationAlertList.stack.length===0&&!state.evaluationAlertList.pending);
  // Two independent lost responses must both remain recoverable.
  const one=await gate('**/api/agent-alerts/alert-fixture-52/acknowledge',true),two=await gate('**/api/agent-alerts/alert-fixture-51/acknowledge',true);await page.locator('#acknowledge-alert-fixture-52').click();await one.arrived;await page.locator('#acknowledge-alert-fixture-51').click();await two.arrived;await two.release();await one.release();await finishAlert('alert-fixture-52');await finishAlert('alert-fixture-51');check('并发的两条不确定回执分别保留',await notice('alert-fixture-52').getAttribute('data-phase')==='unconfirmed'&&await notice('alert-fixture-51').getAttribute('data-phase')==='unconfirmed');
  const pendingRead=await gate('**/api/agent-alerts/alert-fixture-52');await notice('alert-fixture-52').locator('[data-alert-operation-check]').click();await pendingRead.arrived;await page.locator('#evaluation-history-search').fill('TailEvaluationNeedle0');await page.waitForFunction(()=>!state.evaluationHistory.pending);await pendingRead.release();await finishAlert('alert-fixture-52');check('已阅核对的迟到结果保留新搜索和焦点',await page.locator('#evaluation-history-search').inputValue()==='TailEvaluationNeedle0'&&await page.evaluate(()=>document.activeElement.id==='evaluation-history-search'));
  for(const width of [1024,1280,1440,1920]){await page.setViewportSize({width,height:768});for(const theme of ['light','dark'])for(const scale of ['100%','200%']){await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();const g=await page.evaluate(args=>{const root=parseFloat(getComputedStyle(document.documentElement).fontSize),notices=$$('.evaluation-operation-feedback');return {...args,root,document:[document.documentElement.clientWidth,document.documentElement.scrollWidth],boxes:notices.map(e=>({width:e.clientWidth,scroll:e.scrollWidth,font:parseFloat(getComputedStyle(e.querySelector('strong')).fontSize),buttons:[...e.querySelectorAll('button')].map(b=>b.getBoundingClientRect().height)}))};},{width,theme,scale});geometry.push(g);check(width+'px '+theme+' '+scale+'：结果与核对入口可读',g.document[1]<=g.document[0]+2&&g.boxes.every(b=>b.scroll<=b.width+2&&b.font>=g.root*.8&&b.buttons.every(h=>h>=44)));if(width===1024&&scale==='200%'){await notice('alert-fixture-51').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));await page.screenshot({path:path.join(output,'recovery-'+theme+'.png')});}}}
  await notice('alert-fixture-51').locator('[data-alert-operation-check]').click();await finishAlert('alert-fixture-51');await notice('alert-fixture-51').locator('[data-alert-operation-dismiss]').click();check('收起已核对回执保留可见的列表焦点',await notice('alert-fixture-51').count()===0&&await page.evaluate(()=>document.activeElement.id==='evaluation-alert-filter-open'));
  const secondAgent=await page.evaluate(async()=>{const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');const agent=await api('/api/agents',{name:'另一评测对象',description:'隔离目标切换',runtime:'mock',model:'',options:{},prompt:'核对材料。',skills:[],mcp_servers:[],revision:0,definition});await loadOperations();render();return agent;});await settled();
  const oldAck=await gate('**/api/agent-alerts/alert-fixture-50/acknowledge');await page.locator('#acknowledge-alert-fixture-50').click();await oldAck.arrived;const newList=await gate(u=>u.pathname==='/api/agent-alerts'&&u.searchParams.get('agent_id')===secondAgent.id);await page.locator('#evaluation-agent-filter').selectOption(secondAgent.id,{force:true});await newList.arrived;await oldAck.release();await finishAlert('alert-fixture-50');
  const switchRead=await page.evaluate(()=>({selected:state.selected,agent:state.evaluationAlertList.agent,pending:state.evaluationAlertList.pending,data:state.evaluationAlertList.data===null,request:state.evaluationAlertList.request,route:state.routeVersion}));if(!(switchRead.pending&&switchRead.data))console.log('Switch read: '+JSON.stringify(switchRead));check('旧确认回执不会取消另一评测对象的在途读取',switchRead.selected===secondAgent.id&&switchRead.agent===secondAgent.id&&switchRead.pending&&switchRead.data);await newList.release();await page.waitForFunction(()=>!state.busy&&!!state.evaluationAlertList.data&&!state.evaluationAlertList.pending);check('新对象的读取完成后保持所选范围',await page.evaluate(id=>state.selected===id&&state.evaluationAlertList.data.agent_id===id&&state.evaluationAlertList.data.alerts.length===0,secondAgent.id));
  check('浏览器无未捕获异常',errors.length===0);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));
  console.log(JSON.stringify({output,checks:checks.length,errors}));
 }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
