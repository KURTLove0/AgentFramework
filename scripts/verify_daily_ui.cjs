/* Daily plans and templates with disposable mock Agents; no automatic execution. */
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

// Native keyboard scrolling can still be animating when a fresh plan replaces
// the row. Interleave the actual key release with both kinds of page update.
async function verifyDailyReadingKeys(page, id, settled, check, keyboard) {
  for (const background of [false, true]) {
    for (const key of ['End', 'Home', 'PageDown', 'PageUp', 'ArrowDown', 'ArrowUp']) {
      await page.waitForFunction(() => !state.busy);
      await page.evaluate(({id, background}) => {
        const initial = document.getElementById(id);
        initial.scrollTop = Math.round((initial.scrollHeight - initial.clientHeight) / 2);
        const sample = () => {
          const e = document.getElementById(id);
          return {top:e.scrollTop, end:e.scrollHeight-e.clientHeight, height:e.clientHeight,
            outer:scrollY, focused:e===document.activeElement, replaced:e!==initial, cycle:state.refreshCycle};
        };
        const trace = {background, before:sample()};
        window.dailyKeyProbe = {trace, sample};
        document.addEventListener('keyup', event => {
          trace.key = event.key;
          trace.keyup = sample();
          if (background) {
            // Force the normal background read to repaint even with an unchanged clock.
            state.fingerprint = '';
            void refresh();
          } else render();
        }, {once:true});
      }, {id, background});
      await page.keyboard.press(key);
      await page.waitForFunction(() => {
        const {trace} = window.dailyKeyProbe;
        return trace.keyup && (!trace.background || state.refreshCycle > trace.keyup.cycle && !state.busy);
      });
      await settled();
      const record = await page.evaluate(() => {
        const {trace, sample} = window.dailyKeyProbe;
        delete window.dailyKeyProbe;
        return {...trace, after:sample(), connected:state.connected && !state.pageReadIssue};
      });
      keyboard.push(record);
      const {before, after} = record;
      const distance = (after.top - before.top) * (key.endsWith('Up') ? -1 : 1);
      const moved = key === 'End' ? after.top >= after.end - 2 :
        key === 'Home' ? after.top <= 2 :
        key.startsWith('Page') ? distance >= before.height / 2 && distance <= before.height + 2 :
        distance >= 10 && distance < before.height / 2;
      check((background ? '后台读取' : '同步重绘') + '与 ' + key + ' 交错时长目标按键滚动，页面位置和焦点不变',
        record.key === key && record.connected && before.focused && after.focused && before.end > 2 * before.height &&
        Math.abs(after.outer - before.outer) < 2 && moved);
    }
  }
  // Observe the key after the page's handlers. Suppress only the browser
  // default afterwards so OS-specific page navigation cannot affect later steps.
  const passedThrough = async (target, shortcut, scrollable) => {
    await page.evaluate(target => {
      document.getElementById(target).focus({preventScroll:true});
      window.dailyKeyResult = null;
      window.addEventListener('keydown', function observe(event) {
        if (event.key !== 'End') return;
        window.removeEventListener('keydown', observe);
        const e = event.target;
        window.dailyKeyResult = {id:e.id, prevented:event.defaultPrevented, scrollable:e.scrollHeight>e.clientHeight};
        event.preventDefault();
      });
    }, target);
    await page.keyboard.press(shortcut);
    const result = await page.evaluate(() => window.dailyKeyResult);
    return result?.id === target && !result.prevented && result.scrollable === scrollable;
  };
  check('长目标保留 Shift+End 原有行为',await passedThrough(id,'Shift+End',true));
  check('无需滚动的智能体名称不拦截 End',await passedThrough(id.replace('daily-reading-', 'daily-agent-reading-'),'End',false));
}

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'daily-ui-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-daily', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [], keyboard = [];
  const check = (name, condition) => { if(!condition)console.error('Last measurement: '+JSON.stringify(geometry.at(-1)??keyboard.at(-1)));assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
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

    // Poll the resolved value: waitForFunction treats an async predicate's Promise as truthy.
    const eventually=async(predicate,arg)=>{const until=Date.now()+30000;do{if(await page.evaluate(predicate,arg))return;await delay(100);}while(Date.now()<until);throw Error('Timed out waiting for resolved browser condition');};
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const closed=async()=>{await page.waitForFunction(()=>!$('#operations-dialog')?.open);await settled();};
    const choose=async(id,value)=>{await page.locator('#'+id).selectOption(value,{force:true});await settled();};
    await page.goto(url);await page.waitForFunction(()=>state.connected&&!state.busy);
    const fixture=await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0'),agents=[];
      for(let i=1;i<=3;i++)agents.push(await api('/api/agents',{name:'跨部门资料整理与交付核对智能体——'+'协作与审阅'.repeat(8)+' '+i,description:'核对材料',runtime:'mock',model:'',options:{},prompt:'核对来源与结论。',skills:[],mcp_servers:[],revision:0,definition}));
      const long=Array.from({length:16},(_,i)=>'第 '+(i+1)+' 项：请核对业务来源、材料和关键结论，保留原始证据与责任人。 <daily>\n'+('逐项说明仍待确认的问题和下一步。'.repeat(2))).join('\n\n');
      const tasks=agents.map((a,i)=>({agent_id:a.id,agent_revision:a.revision,goal:long+' TailDailyNeedle'+i,change_id:'daily-ui-'+i,grant:false,consent:true,mcp_consent:true,execution_mode:'conversation'}));
      await api('/api/workspace-schedule',{revision:0,enabled:false,timezone:'Asia/Shanghai',daily_time:'09:00',auto_start:false,tasks});await api('/api/agents/'+agents[1].id+'/archive',{revision:agents[1].revision,archived:true});navigate('daily');return {agents,tasks};
    });await page.waitForFunction(()=>state.view==='daily'&&!state.busy);await settled();
    let release,seen,generatePosts=0;const gate=new Promise(r=>release=r),started=new Promise(r=>seen=r);
    await page.route('**/api/daily-plans/generate',async route=>{generatePosts++;const response=await route.fetch();seen();await gate;await route.fulfill({response});});
    await page.route('**/api/workspace-schedule',route=>route.request().method()==='GET'?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'计划目录暂时不可用'})}):route.continue());
    await page.locator('#daily-generate').click();await started;await page.evaluate(()=>{render();document.getElementById('daily-generate').click();});await settled();
    check('生成等待在重绘后仍有状态并阻止重复请求',generatePosts===1&&await page.locator('#daily-generate').getAttribute('aria-busy')==='true'&&await page.evaluate(()=>state.dailyActionFeedback.phase==='pending'));
    release();await page.waitForFunction(()=>state.dailyActionFeedback.phase==='confirmed'&&!!state.dailyActionFeedback.error&&!state.dailyActionFeedback.reading);await page.unroute('**/api/daily-plans/generate');await page.unroute('**/api/workspace-schedule');await settled();
    const plan=await page.evaluate(()=>state.dailyOperations.plans[0]);const search=()=>page.locator('#daily-search-'+plan.id),item=key=>page.locator('[data-daily-item="'+key+'"]'),first=plan.items[0];
    check('生成已确认但目录读取失败时保留实际计划和恢复入口',plan.items.length===3&&plan.items.filter(i=>i.status==='READY').length===2&&plan.items.filter(i=>i.status==='BLOCKED').length===1&&await page.locator('#daily-action-refresh').isVisible());
    let getRelease,getSeen;const getGate=new Promise(r=>getRelease=r),getStarted=new Promise(r=>getSeen=r);
    await page.route('**/api/workspace-schedule',async route=>{if(route.request().method()!=='GET')return route.continue();const response=await route.fetch();getSeen();await getGate;await route.fulfill({response});});
    await page.locator('#daily-action-refresh').click();await getStarted;await search().fill('TailDailyNeedle0');getRelease();await page.waitForFunction(()=>!state.dailyActionFeedback.reading&&!state.dailyActionFeedback.error);await page.unroute('**/api/workspace-schedule');await settled();
    check('只读重试保留后续搜索和焦点',generatePosts===1&&await search().inputValue()==='TailDailyNeedle0'&&await page.evaluate(id=>document.activeElement.id==='daily-search-'+id,plan.id));
    await search().fill('');await page.locator('#daily-goal-'+plan.id+'-'+first.id).click();
    check('完整目标与智能体名称保留原文和转义',await item(first.id).evaluate((e,t)=>e.querySelector('.daily-goal-copy').textContent===t.task.goal&&e.querySelector('[aria-label="完整智能体名称"]').textContent===t.agent_name&&!e.querySelector('daily'),first));
    const goalId='daily-reading-'+plan.id+'-'+first.id;
    await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    const reading=await page.evaluate(id=>{
      const e=document.getElementById(id);
      e.focus();getSelection().setBaseAndExtent(e.firstChild,250,e.firstChild,40);e.scrollTop=220;
      return {id,top:e.scrollTop,window:scrollY};
    },goalId);
    await page.evaluate(()=>render());await settled();
    check('计划重绘保留阅读选区方向、焦点和滚动',await page.evaluate(b=>{
      const e=document.getElementById(b.id);
      return e===document.activeElement&&getSelection().anchorOffset===250&&getSelection().focusOffset===40&&
        e.scrollTop===b.top&&Math.abs(scrollY-b.window)<2;
    },reading));
    await page.evaluate(id=>{getSelection().removeAllRanges();document.getElementById(id).focus();},goalId);
    await page.keyboard.press('End');
    await page.waitForFunction(id=>{const e=document.getElementById(id);return e.scrollTop+e.clientHeight>=e.scrollHeight-2;},goalId);
    check('长目标可用键盘滚动到末尾',await page.evaluate(id=>{
      const e=document.getElementById(id);
      return e.scrollHeight>e.clientHeight&&e.scrollTop+e.clientHeight>=e.scrollHeight-2;
    },goalId));
    await verifyDailyReadingKeys(page,goalId,settled,check,keyboard);
    await page.locator('#daily-goal-'+plan.id+'-'+first.id).click();
    for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
        // A background refresh may detach the locator between resolution and
        // evaluate(). Resolve and measure the live row in the same browser task.
        const g=await page.evaluate(({id,...args})=>{
          const e=document.getElementById(id).closest('[data-daily-item]');
          if(!e.isConnected||!e.clientWidth)throw Error('Daily plan row is not visible');
          const root=parseFloat(getComputedStyle(document.documentElement).fontSize),p=e.querySelector('.daily-goal-preview');return {...args,root,doc:[document.documentElement.clientWidth,document.documentElement.scrollWidth],item:[e.clientWidth,e.scrollWidth],lines:p.clientHeight/parseFloat(getComputedStyle(p).lineHeight),font:parseFloat(getComputedStyle(e.querySelector('summary')).fontSize),actions:[...document.querySelectorAll('.daily-plan button,.daily-plan summary')].filter(n=>n.checkVisibility()).map(n=>n.getBoundingClientRect().height)};},{id:`daily-goal-${plan.id}-${first.id}`,width,theme,scale});
        await page.locator('[data-operation="schedule-edit"]').first().click();await settled();g.editor=await page.locator('#operations-dialog').evaluate(d=>{const r=d.getBoundingClientRect(),foot=d.querySelector('.dialog-foot').getBoundingClientRect(),jump=document.getElementById('daily-template-jump-picker');return {top:r.top,bottom:r.bottom,overflow:d.scrollWidth-d.clientWidth,body:d.querySelector('.dialog-body').clientHeight,footer:foot.bottom,font:parseFloat(getComputedStyle(d.querySelector('[type=submit]')).fontSize),jump:jump.getBoundingClientRect().toJSON(),footerTop:foot.top,disclosure:document.getElementById('daily-schedule-options').open};});geometry.push(g);
        check(width+'px '+theme+' '+scale+'：任务预览、模板定位和固定底栏可读',g.doc[1]<=g.doc[0]+2&&g.item[1]<=g.item[0]+2&&g.lines<=2.05&&g.font>=g.root*.8&&g.actions.every(h=>h>=44)&&g.editor.top>=0&&g.editor.bottom<=768&&g.editor.overflow<=2&&g.editor.font>=g.root*.8&&g.editor.body>180&&g.editor.jump.bottom<=g.editor.footerTop&&!g.editor.disclosure);
        if(width===1024&&scale==='200%')await page.screenshot({path:path.join(output,'editor-'+theme+'.png')});await page.locator('#operations-dialog .dialog-foot [data-close]').click();await closed();
        if(width===1024&&scale==='200%'){await item(first.id).evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(output,'plan-'+theme+'.png')});}
      }
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    await page.locator('#daily-filter-'+plan.id+'-BLOCKED').click();await search().fill(fixture.agents[1].name);check('受阻智能体可按当前名称辨认和搜索',await page.locator('.daily-agent-preview').textContent()==='当前名称：'+fixture.agents[1].name&&await page.locator('.daily-plan-item').count()===1);await search().fill('');check('受阻筛选显示实际原因并说明派发范围',await page.locator('.daily-plan-item').count()===1&&(await page.locator('.operations-reason').textContent()).includes('归档')&&await page.locator('.daily-dispatch-scope').isVisible());
    let dispatchPosts=0;await page.route('**/api/daily-plans/'+plan.id+'/dispatch',async route=>{dispatchPosts++;await route.continue();});
    await page.route('**/api/workspace-schedule',route=>route.request().method()==='GET'?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'目录暂时不可用'})}):route.continue());
    await page.locator('#daily-dispatch-'+plan.id).click();await page.locator('#daily-preview-submit').waitFor();
    check('隐藏可派发项时先列出完整范围，核对期间未提交派发',dispatchPosts===0&&
      await page.locator('[data-preview-action="CREATE"][data-preview-hidden="true"]').count()===2);
    await page.locator('#daily-preview-submit').click();
    await page.waitForFunction(()=>state.dailyActionFeedback.kind==='dispatch'&&state.dailyActionFeedback.phase==='confirmed'&&!!state.dailyActionFeedback.error&&!state.dailyActionFeedback.reading);await page.unroute('**/api/workspace-schedule');
    check('筛选不改变实际派发范围，读取失败仍保留已创建任务',await page.evaluate(id=>{const p=state.dailyOperations.plans.find(p=>p.id===id);return p.items.filter(i=>i.run_id).length===2&&dailyPlanView(id).status==='BLOCKED'&&$$('.daily-plan-item').length===1;},plan.id));
    await page.locator('#daily-action-refresh').click();await page.waitForFunction(()=>!state.dailyActionFeedback.reading&&!state.dailyActionFeedback.error);check('派发后的只读恢复没有重复派发',dispatchPosts===1);await page.unroute('**/api/daily-plans/'+plan.id+'/dispatch');
    check('读取成功移除重试按钮后焦点保留在结果区',await page.evaluate(()=>document.activeElement.id==='daily-action-feedback'&&$('#daily-action-feedback').getBoundingClientRect().bottom>0));
    await page.locator('#daily-filter-'+plan.id+'-DISPATCHED').click();const run=await page.evaluate(id=>state.dailyOperations.plans.find(p=>p.id===id).items.find(i=>i.run_id),plan.id);
    await page.locator('#daily-link-'+plan.id+'-'+run.id).click();await page.waitForFunction(()=>state.view==='workbench'&&!!state.detail&&!state.busy);check('从计划打开真实待启动任务',await page.evaluate(id=>state.detail.run.run_id===id,run.run_id));
    await page.goBack();await page.waitForFunction(()=>state.view==='daily'&&!state.busy);await page.waitForFunction(id=>document.activeElement.id===id,'daily-link-'+plan.id+'-'+run.id);check('任务返回恢复计划筛选与入口',await page.evaluate(id=>dailyPlanView(id).status==='DISPATCHED',plan.id));
    await page.evaluate(async id=>{await api('/api/runs/'+id+'/resume',{});},run.run_id);await eventually(async id=>(await api('/api/runs/'+id)).run.status==='SUCCEEDED',run.run_id);await page.evaluate(async()=>{await loadOperations();render();});await settled();
    // A dispatch receipt can lack the later run status. Test its merge
    // explicitly since opening a completed plan no longer dispatches it.
    await page.evaluate(id=>{
      const packet=structuredClone(state.dailyOperations.plans.find(p=>p.id===id));
      for(const item of packet.items)delete item.run_status;
      applyDailyPlanReceipt(packet);render();
    },plan.id);
    check('核对回执缺少运行状态时保留已读取的真实完成状态',await page.evaluate(({plan,id})=>state.dailyOperations.plans.find(p=>p.id===plan).items.find(i=>i.run_id===id).run_status==='SUCCEEDED',{plan:plan.id,id:run.run_id}));
    const laterWrites=[];
    page.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/dispatch'))laterWrites.push(request.url());});
    await page.route('**/api/daily-plans/'+plan.id+'/preview',route=>route.fulfill({status:503,json:{error:'状态读取暂时不可用'}}),{times:1});
    await page.locator('#daily-dispatch-'+plan.id).click();await page.locator('#daily-preview-notice').waitFor();
    check('已派发核对失败时可只读重试，已完成状态未丢失',!laterWrites.length&&
      await page.evaluate(({plan,id})=>state.dailyOperations.plans.find(p=>p.id===plan).items.find(i=>i.run_id===id).run_status==='SUCCEEDED',{plan:plan.id,id:run.run_id}));
    await page.locator('#daily-preview-refresh').click();await page.locator('[data-preview-run="'+run.run_id+'"]').waitFor();
    check('重新读取显示原运行且没有额外派发',!laterWrites.length&&await page.locator('#daily-preview-submit').isHidden());
    await page.locator('#daily-preview-close').click();
    await page.locator('[data-operation="schedule-edit"]').first().click();await settled();await choose('daily-template-jump','settings');check('定位执行设置时自动展开并聚焦时间',await page.evaluate(()=>$('#daily-schedule-options').open&&document.activeElement.id==='schedule-time'));
    await page.locator('#schedule-time').fill('');await page.locator('#daily-schedule-options>summary').click();await page.locator('#operations-form [type=submit]').click();await page.waitForFunction(()=>document.activeElement.id==='schedule-time');check('隐藏设置的必填错误自动展开定位',await page.evaluate(()=>$('#daily-schedule-options').open&&$('#schedule-time').getAttribute('aria-invalid')==='true'));
    await page.locator('#schedule-time').fill('09:00');await choose('daily-template-jump','2');check('模板选择器直接定位目标输入',await page.evaluate(()=>document.activeElement.id==='daily-goal-2'));
    await page.locator('#daily-task-add').click();check('新增任务直接聚焦新目标',await page.evaluate(()=>state.dailyTaskDraft.length===4&&document.activeElement.id==='daily-goal-3'));
    await page.locator('#daily-goal-3').fill('新增后可以撤销移除的目标');await page.locator('[data-remove-daily-task="3"]').click();await page.locator('#daily-task-undo').click();check('撤销移除恢复未保存目标',await page.locator('#daily-goal-3').inputValue()==='新增后可以撤销移除的目标');await page.locator('[data-remove-daily-task="3"]').click();
    await choose('daily-agent-1',fixture.agents[0].id);await page.locator('#daily-goal-0').fill('新的每日目标，后续计划使用。');await page.locator('#operations-form [type=submit]').click();await closed();await page.waitForFunction(()=>state.operationSettingsFeedback&&!state.operationSettingsFeedback.refreshing);
    check('修正模板后实际保存设置且保持手动执行',await page.evaluate(()=>state.dailyOperations.settings.revision===2&&!state.dailyOperations.settings.enabled&&!state.dailyOperations.settings.auto_start&&state.dailyOperations.settings.tasks.length===3&&state.dailyOperations.settings.tasks[0].goal==='新的每日目标，后续计划使用。'));
    await page.locator('#daily-generate').click();await page.waitForFunction(()=>state.dailyActionFeedback.kind==='generate'&&state.dailyActionFeedback.phase==='confirmed'&&!state.dailyActionFeedback.reading);check('再次生成保留已派发计划的冻结目标与版本',await page.evaluate(({id,goal})=>{const p=state.dailyOperations.plans.find(p=>p.id===id);return p.schedule_revision===1&&p.items[0].task.goal===goal&&p.items.filter(i=>i.run_id).length===2;},{id:plan.id,goal:first.task.goal}));
    let lostPosts=0;await page.route('**/api/daily-plans/generate',async route=>{lostPosts++;await route.fetch();await route.abort('failed');});await page.locator('#daily-generate').click();await page.waitForFunction(()=>state.dailyActionFeedback.phase==='unconfirmed');await page.unroute('**/api/daily-plans/generate');
    check('响应丢失明确显示结果尚未确认',await page.locator('#daily-action-refresh').isVisible()&&(await page.locator('#daily-action-feedback').textContent()).includes('未能确认'));
    await page.locator('#daily-action-refresh').click();await page.waitForFunction(()=>state.dailyActionFeedback.phase==='observed'&&!state.dailyActionFeedback.reading);check('只读核对丢失响应，不再次提交',lostPosts===1&&await page.evaluate(()=>state.dailyOperations.plans.length===1));
    let lateRelease,lateSeen;const lateGate=new Promise(r=>lateRelease=r),lateStarted=new Promise(r=>lateSeen=r);
    await page.route('**/api/daily-plans/generate',async route=>{const response=await route.fetch();lateSeen();await lateGate;await route.fulfill({response});});await page.locator('#daily-generate').click();await lateStarted;
    await page.evaluate(()=>navigate('agents'));await page.waitForFunction(()=>state.view==='agents'&&!state.busy);lateRelease();await page.waitForFunction(()=>dailyOperationsPending.size===0);await page.unroute('**/api/daily-plans/generate');await settled();check('迟到的计划结果不会打断新页面导航',await page.evaluate(()=>state.view==='agents'&&!$('dialog[open]')));
    await page.evaluate(()=>navigate('daily'));await page.waitForFunction(()=>state.view==='daily'&&!state.busy);await settled();
    let editRelease,editSeen;const editGate=new Promise(r=>editRelease=r),editStarted=new Promise(r=>editSeen=r);
    await page.route('**/api/daily-plans/generate',async route=>{const response=await route.fetch();editSeen();await editGate;await route.fulfill({response});});await page.locator('#daily-generate').click();await editStarted;await page.locator('[data-operation="schedule-edit"]').first().click();await page.locator('#daily-goal-0').fill('后续编辑不受计划结果影响');editRelease();await page.waitForFunction(()=>dailyOperationsPending.size===0&&!state.dailyActionFeedback.reading);await page.unroute('**/api/daily-plans/generate');await settled();
    check('迟到的计划读取保留新打开的模板编辑与焦点',await page.evaluate(()=>$('#operations-dialog').open&&$('#daily-goal-0').value==='后续编辑不受计划结果影响'&&document.activeElement.id==='daily-goal-0'));
    check('浏览器无未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,keyboard,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){
    console.error('Evidence: '+output);
    await fs.writeFile(path.join(output,'keyboard.json'),JSON.stringify(keyboard,null,2));
    throw error;
  }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

