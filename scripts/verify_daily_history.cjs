/* Daily history in a disposable workspace, using the real scheduler with a controlled clock. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn,execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'daily-history-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-daily', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser, page;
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
    page = await browser.newPage({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let dispatchPosts=0;
    page.on('request',request=>{
      if(request.method()==='POST'&&/\/api\/daily-plans\/[^/]+\/dispatch$/.test(new URL(request.url()).pathname))dispatchPosts++;
    });

    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    await page.goto(url);await page.waitForFunction(()=>state.connected&&!state.busy);

    const at=selector=>page.locator(selector);
    const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
    const ready=async(id=null)=>{
      await page.waitForFunction(id=>!state.busy&&state.connected&&state.view==='daily'&&state.selected===id&&state.routeHash===location.hash&&document.querySelector('#daily-heading'),id);
      await settled();
    };
    const sizes=async(width,theme,scale,height=768)=>{
      await page.setViewportSize({width,height});
      await at('#appearance-select').selectOption(theme,{force:true});
      await page.evaluate(scale=>document.documentElement.style.fontSize=scale,scale);await settled();
    };
    page.setDefaultTimeout(9000);
    await page.evaluate(()=>navigate('daily'));await ready();
    await capture('empty');
    const create=at('#daily-create-agent'),agentDialog=at('#agent-dialog'),settings=at('#operations-dialog');
    const agentReady=async()=>{await page.waitForFunction(()=>$('#agent-dialog').open&&!state.agentOpening&&!state.agentModelLoading);await settled();};
    const scheduleReady=async()=>{await at('#daily-goal-0').waitFor();await settled();};
    check('没有智能体时先提供创建入口，支持单独汇总待办',await create.isVisible()&&await at('#daily-generate').innerText()==='汇总今日待办');
    await at('#daily-settings').click();await at('#daily-task-add').waitFor();
    check('无可用智能体时设置中说明原因，不提供无效添加操作',await at('#daily-task-add').isDisabled()&&await settings.innerText().then(t=>t.includes('创建智能体')));
    await page.keyboard.press('Escape');await settings.waitFor({state:'hidden'});
    await create.press('Enter');await agentReady();await page.evaluate(()=>render());await page.keyboard.press('Escape');
    await agentDialog.waitFor({state:'hidden'});await settled();
    check('取消新增智能体后恢复每日任务入口，未留下空白模板',await page.evaluate(()=>document.activeElement.id==='daily-create-agent'&&!state.dailyOperations.settings.tasks.length));
    await create.click();await agentReady();
    await at('#agent-name').fill('项目周报核对助手');
    const next=at('[data-agent-config-direction="1"]');
    await next.click();await at('#agent-config-panel-runtime:not([hidden])').waitFor();
    check('临时工作空间采用模拟运行',await at('#agent-runtime').inputValue()==='mock');
    await next.click();await at('#agent-save').click();await scheduleReady();
    check('创建成功返回当天并聚焦新模板，尚未保存配置或派发',await page.evaluate(()=>state.view==='daily'&&location.hash==='#/daily'&&state.dailyTaskDraft.length===1&&
      state.dailyTaskDraft[0].agent_id===state.agents[0].id&&state.dailyTaskDraft[0].agent_revision===state.agents[0].revision&&
      document.activeElement.id==='daily-goal-0'&&!state.dailyOperations.settings.revision&&!state.dailyOperations.plans.length));
    await capture('first-template');
    await at('#daily-goal-0').fill('尚未保存的年度目标');
    await page.keyboard.press('Escape');await at('#confirm-submit').waitFor();
    check('编辑首个模板后退出会提示放弃更改',await at('#confirm-title').textContent().then(t=>t.includes('放弃')));
    await page.keyboard.press('Escape');await at('#confirm-dialog').waitFor({state:'hidden'});
    await at('#daily-goal-0').fill('');
    // The cancel handler hides the dialog synchronously. A keyboard user can
    // move on before the queued close event refreshes the list of drafts.
    const closing=await settings.evaluateHandle(dialog=>{
      const result={before:null,after:null};
      dialog.addEventListener('cancel',()=>{
        if(dialog.open)return;
        document.querySelector('#daily-template-start').focus();
        result.before=document.activeElement.id;
      },{once:true});
      dialog.addEventListener('close',()=>{result.after=document.activeElement.id;},{once:true});
      return result;
    });
    await page.keyboard.press('Escape');await settings.waitFor({state:'hidden'});
    await page.waitForFunction(result=>result.after!==null,closing);
    const moved=await closing.jsonValue();await closing.dispose();
    console.log('Template focus',moved);
    check('关闭设置后保留已移至添加任务模板的焦点',moved.before==='daily-template-start'&&moved.after===moved.before);
    await page.keyboard.press('Enter');await scheduleReady();
    check('已有智能体时可直接填写第一项目标',await at('#daily-goal-0').inputValue()===''&&await at('#daily-agent-0').inputValue()===await page.evaluate(()=>state.agents[0].id));
    await page.keyboard.press('Escape');await settings.waitFor({state:'hidden'});
    await page.evaluate(async()=>{
      const agent=state.agents[0];
      const tasks=['整理项目本周进展与阻碍事项','核对各区域销售汇总和预算差异','收集并整理项目上线前尚未解决的问题及风险。'.repeat(16)+' 期末核查 <周报> & 责任人'].map((goal,i)=>({agent_id:agent.id,agent_revision:agent.revision,goal,execution_mode:'conversation',change_id:'review-'+i,grant:false,consent:true,mcp_consent:true}));
      await api('/api/workspace-schedule',{revision:0,enabled:false,timezone:'Asia/Shanghai',daily_time:'09:00',auto_start:false,tasks});
    });
    // Seed previous days through the same service. Simulate an interrupted dispatch
    // outside the rolling history window, without scheduling any job.
    const seed=`
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
import json,sys,time
app=Application(sys.argv[1],'ui-daily',principal='reviewer')
try:
    service=WorkspaceScheduler(app)
    now=time.time()
    for i in range(62,0,-1):
        p=service.generate(now-i*86400)
        if i==62:
            p['dispatch']={'state':'FAILED'}
            p['error']='早期派发中断，须核对'
            with service.store.transaction() as db:
                db.execute('UPDATE workspace_daily_plans SET data=? WHERE id=?',(json.dumps(p),p['id']))
        if i==61:
            print(p['id'])
finally:
    app.close()`;
    const older=execFileSync(process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python'),['-c',seed,path.join(output,'data')],{cwd:root,encoding:'utf8'}).trim();
    await page.evaluate(async()=>{await loadOperations();render();});await ready();
    const previous=await page.evaluate(()=>state.dailyOperations.plans.map(p=>({day:p.day,id:p.id})));
    check('最近六十份计划之外保留一份派发中断的计划',previous.length===61&&previous.at(-1).id!==older);
    await capture('before-today');
    check('今天未生成时保留今日入口和历史链接，不误展示昨天计划',!await at('[data-daily-plan]').count()&&await at('.daily-empty h2').innerText()==='今天还没有计划'&&await at('.daily-empty a').getAttribute('href')==='#/daily/'+previous[0].id);
    await at('#daily-generate').click();await page.waitForFunction(()=>state.dailyActionFeedback?.phase==='confirmed'&&!state.dailyActionFeedback.reading);
    await at('#daily-action-dismiss').click();await ready();await page.evaluate(()=>window.scrollTo(0,0));
    const measured=await page.evaluate(()=>({loaded:state.dailyOperations.plans.length,rendered:$$('[data-daily-plan]').length,items:$$('[data-daily-item]').length,height:document.documentElement.scrollHeight,nodes:$$('#content *').length}));
    geometry.push(measured);console.log(measured);
    await capture('today');
    check('仅展开当前计划，其他计划可在历史中找到',measured.rendered===1&&measured.loaded===61&&measured.items===3);
    const today=await page.evaluate(()=>state.dailyOperations.today);
    const card=at('[data-daily-plan]'),date=at('.daily-date-label'),search=at('[data-daily-search]');
    const open=at('#daily-history'),dialog=at('#daily-history-dialog'),query=at('#daily-history-query');
    const results=at('#daily-history-results'),rows=at('[data-daily-day]');
    const focus=()=>page.evaluate(()=>document.activeElement.id),close=async()=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settled();};
    const item=id=>at('#daily-history-row-'+id);
    const failed=previous.at(-1);
    check('跨时区生成的相邻日期保持先后顺序，下次执行沿用配置时区',await page.evaluate(()=>{
      const past={day:'2025-12-31',id:'past'},future={day:'2026-01-02',id:'future'};
      const preview=document.createElement('div');
      preview.innerHTML=dailyDateSwitcher({today:'2026-01-01',plans:[future,past]},null);
      const schedule=dailyScheduleOverview({settings:{enabled:true,timezone:'Asia/Shanghai',daily_time:'09:00',tasks:[]},next_run_at:Date.UTC(2026,0,2,1)/1000},true);
      return preview.querySelector('.older').hash==='#/daily/past'&&preview.querySelector('.newer').hash==='#/daily/future'&&schedule.includes('当前设置')&&
        schedule.includes('每天 09:00 汇总并派发')&&schedule.includes('派发后手动启动')&&schedule.includes('下次 01/02 09:00');
    }));
    check('默认首屏可读完第一项，异常计划有显式入口',await date.innerText().then(t=>t.includes(today))&&await at('#daily-history-failed').innerText().then(t=>t.includes('1'))&&
      await at('[data-daily-item]').first().evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    await at('#daily-history-failed').click();await settled();await capture('failed');
    check('中断入口仅显示中断计划，可访问六十份以外的日期',await rows.count()===1&&await item(failed.id).isVisible()&&await focus()==='daily-history-query');
    await close();
    check('关闭后焦点返回打开历史的入口',await focus()==='daily-history-failed');
    await open.press('Enter');await settled();
    check('常规入口按时间倒序展示，包含当前计划与异常日期',await rows.count()===61&&await rows.first().getAttribute('aria-current')==='date'&&await rows.last().getAttribute('data-daily-day')===failed.id);
    await query.fill('不存在的关键词');await settled();
    check('无结果时可以恢复全部计划',!await rows.count()&&await at('#daily-history-clear').isVisible());
    await at('#daily-history-clear').press('Enter');
    check('恢复后重新聚焦空搜索框',await query.inputValue()===''&&await focus()==='daily-history-query'&&await rows.count()===61);
    await query.evaluate(input=>{
      input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      input.value='pinyin';
      input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,isComposing:true,key:'Enter'}));
    });
    check('输入法候选阶段不筛选或抢先打开计划',await dialog.isVisible()&&await rows.count()===61&&await focus()==='daily-history-query');
    await query.evaluate(input=>{
      input.value='派发中断';
      input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
    });
    check('确认输入后按中文完整词筛选',await rows.count()===1&&await item(failed.id).isVisible());
    await query.fill('项目周报 预算');
    check('同一任务的智能体与目标可组合查找',await rows.count()===61&&await rows.first().innerText().then(t=>t.includes('1 项匹配任务')));
    await query.fill('预算 期末核查');
    check('分别属于不同条目的关键词不能误匹配',!await rows.count());
    const find=previous[1],term=find.day+' <周报>';
    await query.fill(term);await settled();await capture('match');
    check('日期与长目标末尾组合查找，转义后高亮原文',await rows.count()===1&&await item(find.id).locator('mark').innerText()==='<周报>'&&!await results.locator('周报').count());
    await query.press('ArrowDown');
    check('方向键定位结果',await focus()==='daily-history-row-'+find.id);
    await page.evaluate(async()=>{await loadOperations();render();});await settled();
    check('后台更新不会关闭面板或改变当前结果焦点',await dialog.isVisible()&&await query.inputValue()===term&&await focus()==='daily-history-row-'+find.id);
    await page.keyboard.press('ArrowUp');
    check('首行上移返回关键词',await focus()==='daily-history-query');
    await query.press('Enter');await ready(find.id);
    check('回车直达计划，仅将任务关键词带入列表并聚焦',await search.inputValue()==='<周报>'&&await at('[data-daily-item]').count()===1&&
      await focus()==='daily-plan-'+find.id&&await date.innerText()===find.day&&await dialog.isHidden()&&!await at('#daily-generate,[data-dispatch-plan]').count());
    await capture('opened');
    check('历史预览显示原文命中片段，状态与派发权限一致',await at('.daily-goal-preview mark').innerText()==='<周报>'&&
      await at('.daily-plan-item .pill').innerText()==='未派发'&&await at('.daily-goal-copy').textContent().then(t=>t.endsWith('<周报> & 责任人')));
    await at('.daily-dates .newer').click();await ready(previous[0].id);
    check('前后日期分别保留查看条件',await search.inputValue()===''&&await at('[data-daily-item]').count()===3);
    await page.goBack();await ready(find.id);
    check('浏览器后退恢复日期、条件和列表',await search.inputValue()==='<周报>'&&await at('[data-daily-item]').count()===1);
    await at('.daily-dates .text-button').click();await ready();
    check('回到今天恢复全量任务和实际派发按钮',await at('[data-daily-item]').count()===3&&await at('[data-dispatch-plan]').innerText()==='派发 3 项任务');
    await search.fill('预算');await settled();
    check('按当前关键词统计，整份计划的派发范围保持可见',await at('[data-daily-filter=READY]').innerText().then(t=>t.includes('1'))&&await at('.daily-dispatch-scope').innerText().then(t=>t.includes('3 项')&&t.includes('2 项未'))&&
      await at('[data-dispatch-plan]').getAttribute('aria-describedby')===await at('.daily-dispatch-scope').getAttribute('id'));
    await at('[data-daily-filter=BLOCKED]').click();await at('.daily-plan-empty button').click();
    check('无状态匹配时可仅放宽状态，保留关键词',await search.inputValue()==='预算'&&await at('[data-daily-item]').count()===1&&await at('[data-daily-filter=all]').getAttribute('aria-pressed')==='true');
    await at('[data-daily-review]').click();
    check('直接核对所有可派发任务，不发送派发请求',await search.inputValue()===''&&await at('[data-daily-item]').count()===3&&await at('[data-daily-filter=READY]').getAttribute('aria-pressed')==='true'&&!await at('[data-daily-review]').count());
    await open.click();await query.fill('派发中断');await query.press('Enter');await ready(failed.id);
    check('旧计划保留重试和中断信息，不显示新派发或今日生成按钮',await at('[data-dispatch-plan]').innerText()==='重试原计划'&&await card.innerText().then(t=>t.includes('早期派发中断'))&&!await at('#daily-generate').count());
    const detail=url=>url.pathname==='/api/daily-plans/'+older&&url.searchParams.get('adjacent')==='1';
    // Keep background refreshes offline until the user actually clicks Retry.
    // Otherwise a polling cycle can remove the button during the click.
    await page.evaluate(()=>document.addEventListener('click',event=>{
      if(event.target.closest('#daily-plan-unavailable button'))window.dailyHistoryRetryClicked=true;
    },true));
    await page.route(detail,async r=>await page.evaluate(()=>window.dailyHistoryRetryClicked)
      ?r.continue():r.fulfill({status:503,json:{error:'计划暂时不可用'}}));
    await page.evaluate(id=>navigate('daily',id),older);await ready(older);
    check('超出近期范围时明确区分读取失败和无计划',!await card.count()&&await at('#daily-plan-unavailable').isVisible()&&await focus()==='daily-plan-unavailable'&&await at('#updated').textContent().then(t=>!t.includes('已同步')));
    await at('#daily-plan-unavailable button').click();
    await page.waitForFunction(id=>document.querySelector('[data-daily-plan]')?.dataset.dailyPlan===id,older);await ready(older);
    await page.unroute(detail);
    check('原地重试后精确打开窗口外的计划',await focus()==='daily-plan-'+older&&await card.count()===1&&!await at('#daily-plan-unavailable').count());
    await open.click();await settled();
    check('额外读取的计划包含在历史列表并选中',await rows.count()===62&&await item(older).getAttribute('aria-current')==='date');
    await page.evaluate(()=>navigate('daily'));await ready();
    check('离开指定日期关闭历史并清空面板',await dialog.isHidden()&&await rows.count()===0&&await query.inputValue()==='');
    await search.fill('预算');
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale,width===1024?600:768);
      const metrics=await page.evaluate(()=>{
        const all=Array.from(document.querySelectorAll('.daily-page :is(a,button,summary,.daily-calendar,.operations-footer,.panel-heading,.daily-plan-tools,.toolbar,.daily-item-main)'));
        return {overflow:document.documentElement.scrollWidth-innerWidth,clipped:all.filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>[el.tagName,el.className,el.id,el.clientWidth,el.scrollWidth]),
          small:all.filter(el=>el.clientWidth&&el.matches('a,button,summary')&&el.offsetHeight<44).map(el=>[el.id,el.className,el.offsetHeight])};
      });
      await open.click();await query.fill('期末核查');await settled();
      await query.press('ArrowDown');await settled();
      metrics.history=await dialog.evaluate(d=>{
        const box=d.getBoundingClientRect(),list=d.querySelector('#daily-history-results'),r=list.getBoundingClientRect(),foot=d.querySelector('.dialog-foot').getBoundingClientRect();
        const a=document.activeElement.getBoundingClientRect(),font=parseFloat(getComputedStyle(document.documentElement).fontSize);
        const elements=[d,list,...d.querySelectorAll('button,.dialog-foot,.daily-history-tools,a,small,p,input')];
        const clipped=elements.filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>[e.tagName,e.className,e.clientWidth,e.scrollWidth]);
        return {width:box.width,height:box.height,visible:box.top>=0&&box.bottom<=innerHeight+1&&box.right<=innerWidth+1&&foot.bottom<=box.bottom+1,
          body:r.height,focusTop:a.top-r.top,focusBottom:r.bottom-a.bottom,focusHeight:a.height,clipped,font:parseFloat(getComputedStyle(list.querySelector('p')).fontSize)/font};
      });
      const h=metrics.history;geometry.push({width,theme,scale,...metrics});
      if(width===1024&&scale==='200%')await capture('dialog-'+theme);
      check([width,theme,scale].join(' / ')+' 主操作无截断，历史列表可滚动、字号跟随浏览器、焦点可见',
        metrics.overflow<=1&&!metrics.clipped.length&&!metrics.small.length&&h.visible&&h.body>=160&&h.focusTop>=-1&&h.focusBottom>=-1&&h.font>=.86&&!h.clipped.length);
      await close();
    }
    await sizes(1024,'light','100%');
    await open.click();await query.fill('预算');await query.press('ArrowDown');
    for(let i=0;i<8;i++)await page.keyboard.press('ArrowDown');
    const id=await focus(),scroll=await results.evaluate(e=>e.scrollTop);
    await page.evaluate(async()=>{await loadOperations();render();});await settled();
    check('结果滚动到中段后刷新不改变行、位置或选中项',scroll>0&&await focus()===id&&await results.evaluate((e,top)=>Math.abs(e.scrollTop-top)<=1,scroll));
    await close();
    const other=await page.evaluate(()=>api('/api/workspaces',{name:'每日计划空白空间',business:'测试',scenario:'独立每日计划',description:'仅用于临时服务',revision:0}));
    const address=new URL(url);address.searchParams.set('workspace_id',other.id);address.hash='/daily';
    await page.goto(address.href);await ready();
    check('切换工作空间后没有上一个空间的日期、目标或智能体',await page.evaluate(id=>state.workspaceId===id&&!state.dailyOperations.plans.length&&!state.agents.length,other.id));
    const generate=async()=>{
      await at('#daily-generate').click();
      await page.waitForFunction(()=>state.dailyActionFeedback?.phase==='confirmed'&&!state.dailyActionFeedback.reading);
      await settled();
    };
    await generate();await capture('no-templates');
    check('仅汇总空间待办时保留创建入口，反馈中没有派发提示',await at('.daily-no-template #daily-create-agent').isVisible()&&
      !await at('[data-dispatch-plan]').count()&&await at('#daily-action-feedback').innerText().then(t=>t.includes('0 项空间待办')&&!t.includes('可以派发')));
    await create.click();await agentReady();
    await at('#agent-name').fill('月度计划助理');
    await next.click();await at('#agent-config-panel-runtime:not([hidden])').waitFor();
    await next.click();await at('#agent-save').click();await scheduleReady();
    await at('#daily-goal-0').fill('跟进本月进度和偏差');
    await at('#operations-form [type=submit]').click();await settings.waitFor({state:'hidden'});
    await page.waitForFunction(()=>state.operationSettingsFeedback&&!state.operationSettingsFeedback.refreshing);
    check('保存第一项模板后仍需手动重新生成，不混显示旧结果',await at('#daily-generate').innerText()==='重新生成今日计划'&&
      !await at('#daily-action-feedback,[data-dispatch-plan]').count()&&await at('.daily-no-template').innerText().then(t=>t.includes('1 项任务模板')));
    await page.evaluate(async()=>{
      for(let i=0;i<11;i++){
        const goal='核对合同 '+(i===0?'NoBreak123'.repeat(25)+' <尾部标记>':i+' 号');
        await api('/api/runs',{goal,runtime:'mock',start:false,grant:false,budget:{max_wall_seconds:600}});
      }
    });
    await generate();await capture('regenerated');
    check('重新生成后仅显示新任务和最新反馈，未自动派发',await at('[data-daily-item]').count()===1&&await at('.daily-goal-preview').innerText().then(t=>t.includes('跟进本月进度和偏差'))&&
      await at('[data-dispatch-plan]').innerText()==='派发 1 项任务'&&!await at('#operation-settings-feedback').count()&&dispatchPosts===0);
    await at('#daily-action-dismiss').click();
    check('收起反馈后键盘焦点返回原生成按钮',await focus()==='daily-generate');
    const pending=at('.operations-pending'),links=pending.locator('a'),pendingSearch=at('[data-daily-pending-search]');
    await pending.locator('summary').click();await settled();
    check('仅渲染首批空间待办，并明确快照时间和总数',await links.count()===8&&await pending.innerText().then(t=>t.includes('11 项')&&t.includes('生成时'))&&await at('[data-pending-step="-1"]').isDisabled());
    // Schedule refreshes may replace the section while Playwright waits for
    // layout stability. Scroll the live section in a single browser task.
    await page.evaluate(()=>document.querySelector('.operations-pending').scrollIntoView({block:'nearest',behavior:'instant'}));
    await settled();await capture('pending');
    await at('[data-pending-step="1"]').click();await settled();
    const lastLink=links.first(),lastId=await lastLink.getAttribute('id');
    check('翻页聚焦第一条，末页不可继续向后',await focus()===lastId&&await links.count()===3&&await at('[data-pending-step="1"]').isDisabled());
    await lastLink.press('Enter');await page.waitForFunction(()=>state.view==='workbench'&&state.detail&&!state.busy);
    await page.goBack();await ready();
    check('从任务返回后保留待办展开、页码和链接焦点',await focus()===lastId&&await lastLink.isVisible()&&await links.count()===3);
    await pendingSearch.fill('待启动 <尾部标记>');
    check('从末页搜索全部待办，支持状态和长目标末尾组合，保留计划任务',await links.count()===1&&await links.locator('mark').innerText()==='<尾部标记>'&&await at('[data-daily-item]').count()===1&&await search.inputValue()==='');
    await sizes(1024,'dark','200%',600);
    await page.evaluate(async()=>{await loadOperations();render();});await settled();
    check('刷新及放大后保留待办查询，高亮片段无横向溢出',await pendingSearch.inputValue()==='待启动 <尾部标记>'&&await links.count()===1&&
      await pending.evaluate(e=>e.scrollWidth<=e.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth+1));
    await pendingSearch.fill('未命中的目标');
    check('待办无匹配时可清空查询',!await links.count()&&await pending.innerText().then(t=>t.includes('没有符合条件的待办')));
    await at('[data-pending-step="clear"]').press('Enter');
    check('清空待办查询后恢复首批和键盘焦点，未派发计划',await links.count()===8&&await pendingSearch.inputValue()===''&&await pendingSearch.evaluate(e=>e===document.activeElement)&&dispatchPosts===0);
    check('浏览器无未捕获异常',!errors.length);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){
    console.error('Evidence: '+output);
    if(page)await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  }finally{
    if(browser)await browser.close();
    if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
