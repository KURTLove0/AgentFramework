/* Exercise live controls against an isolated catalog. A read-only date fixture
 * spreads the task list across the week without changing the test database. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('workspace-visuals',async({page,at,check,capture,sizes,settle,active,first})=>{
  const go=async view=>{
    await page.evaluate(v=>navigate(v),view);
    await page.waitForFunction(v=>state.view===v&&!state.selected&&!state.busy,view);
    await settle();
  };
  const historyReady=async()=>{await page.waitForFunction(()=>state.view==='runs'&&!state.busy&&!runHistoryState().pending&&runHistoryState().dataPath===runsRequest());await settle();};
  const shots=async (name,selector)=>{
    for(const mode of ['light','dark']){
      await sizes(1440,mode,'100%',900);
      await page.mouse.move(1,1);
      await settle();
      check(name+' / '+mode+' 图形可见且完整',await at(selector).first().evaluate(el=>{
        const r=el.getBoundingClientRect();
        return r.width>40&&r.height>24&&r.left>=0&&r.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1;
      }));
      await capture(name+'-'+mode);
    }
  };
  const violations=[];
  page.on('console',m=>{if(m.type()==='error'&&/Content Security Policy/i.test(m.text()))violations.push(m.text());});
  await sizes(1440,'light','100%',900);
  await page.evaluate(async first=>{
    await api('/api/tasks/'+first+'/archive',{archived:true,revision:0});
    const agent=state.agents.find(a=>a.runtime==='mock');
    for(const goal of ['整理本季度客户访谈提纲','汇总用户反馈并标记待回复问题','对比两版交付清单，标出新增事项','为周五的发布评审准备摘要','跟进设计走查结果，更新待办清单','梳理本周项目进展和下周计划']){
      await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
    }
    for(const goal of ['检查交付文档是否包含负责人和日期','核对发布版本的测试范围']){
      await api('/api/runs',{goal,runtime:'mock',start:false,grant:false,budget:{max_wall_seconds:600}});
    }
  },first);
  await go('workbench');
  await page.waitForFunction(()=>state.runs.length===8&&state.counts.succeeded===7);
  check('跨月份的七天范围不包含已归档、无日期和更早的任务',await page.evaluate(()=>{
    const now=new Date(2026,0,2,2);
    const runs=[{created_at:new Date(2025,11,27,1)/1000},{created_at:new Date(2025,11,26,23)/1000},{created_at:+now/1000,archive:{archived:true}},{}];
    const days=taskWeek(runs,now);
    return days.length===7&&days[0].date==='2025-12-27'&&days[6].date==='2026-01-02'&&days[0].count===1&&days.reduce((s,d)=>s+d.count,0)===1;
  }));
  check('加载范围有限时明确显示统计范围',await page.evaluate(()=>{
    const saved=state.runPage;
    try{
      state.runPage={filtered_total:100};
      return workbenchWeek().includes('最近 8 个未归档任务');
    }finally{state.runPage=saved;}
  }));
  await sizes(1024,'dark','200%');
  await at('#week-disclosure').press('Enter');
  await at('.week-column').last().press('Home');
  check('放大字号后键盘能展开日期图并移到第一天',await at('.week-column').first().evaluate(el=>el===document.activeElement)&&await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await sizes(1440,'light','100%',900);
  const today=at('.week-column').last(),key=await today.getAttribute('data-created-on');
  check('当天柱形只计未归档任务',await today.locator('b').innerText()==='8');
  await today.press('Enter');await historyReady();
  check('从日期直接查看当天未归档任务',await page.evaluate(day=>state.runAfter===day&&state.runBefore===day&&state.runVisibility==='active'&&state.runPage.filtered_total===8,key));
  await page.goBack();await today.waitFor();await settle();
  check('返回恢复日期的键盘焦点',await active()==='week-day-'+key);

  const offsets=[0,0,1,2,2,2,4,6];
  const varyDays=async route=>{
    const response=await route.fetch(),data=await response.json();
    if(data.runs.length===offsets.length&&!new URL(route.request().url()).searchParams.has('created_after')){
      const now=new Date();
      data.runs.forEach((r,i)=>{
        const d=new Date(now.getFullYear(),now.getMonth(),now.getDate()-offsets[i],0,0,0);
        r.created_at=Math.min(now.getTime(),d.getTime()+(13-i)*3600000)/1000;
      });
    }
    await route.fulfill({response,json:data});
  };
  await page.route(/\/api\/runs(\?.*)?$/,varyDays);
  await page.evaluate(()=>refresh());
  await page.waitForFunction(()=>document.querySelector('.week-column b')?.textContent==='1');
  check('按本机日历计数并保留零值',await at('.week-column b').allTextContents().then(a=>a.join()==='1,0,1,0,3,1,2'));
  await shots('workbench','#week-plot');
  await go('runs');await historyReady();
  if(await at('#run-filters-clear').isVisible()){
    await at('#run-filters-clear').click();
    await historyReady();
  }
  check('时间轴示例展示未限定日期的结果',await page.evaluate(()=>!state.runAfter&&!state.runBefore));
  check('归档图使用全空间计数',await at('.archive-share b').allTextContents().then(a=>a.join()==='8,1'));
  await at('#run-timeline').click();await settle();
  check('时间轴按创建日归组，每个组对应当前页的真实行数',await at('.timeline-day').evaluateAll(groups=>groups.map(g=>g.querySelectorAll('tr[data-run]').length).join()==='2,1,3,1,1'));
  await shots('timeline','.archive-distribution');
  await page.unroute(/\/api\/runs(\?.*)?$/,varyDays);
  await at('#run-sort').selectOption('updated_desc',{force:true});await historyReady();
  check('按更新时间排序后分组切换到更新日期',await at('.timeline-stamp small').first().innerText().then(text=>text.includes('本页更新')));
  await at('#history-scope-archived').click();await historyReady();
  check('归档图可查看已归档任务',await page.evaluate(id=>state.runVisibility==='archived'&&state.runs.length===1&&state.runs[0].run_id===id,first));
  await at('#run-timeline').click();
  check('切回普通表格保留筛选',await at('.timeline-day').count()===0&&await at('tr[data-run]').count()===1);

  await go('registry');
  await shots('registry','.registry-kinds .console-figure');
  const weights=async()=>at('#registry-kind-all rect').evaluateAll(nodes=>nodes.map(n=>Number(n.getAttribute('width'))));
  check('所有类别的长度之和覆盖整条分布图',Math.abs((await weights()).reduce((s,n)=>s+n,0)-100)<.001);
  await at('#registry-search').fill('report.draft');
  check('只命中业务操作时重算分布',await weights().then(w=>w[0]===0&&w[1]===100&&w[2]===0));
  await at('#registry-kind-WRITE').press('Enter');
  check('通过图形切换到对应类别',await at('#registry-kind-WRITE').getAttribute('aria-pressed')==='true'&&await at('.registry-entry[data-kind="WRITE"]').count()===1);
  await page.route('**/api/runtime-config/models?*',route=>route.fulfill({json:{
    provider:new URL(route.request().url()).searchParams.get('provider'),source:'本地模型目录',fetched_at:Date.now()/1000,
    models:[{id:'analysis-local',name:'交付分析',efforts:['low','medium','high'],default_effort:'medium'}]
  }}));
  await go('runtimes');
  await at('#runtime-provider').selectOption('codex',{force:true});
  await at('#codex-model option[value="analysis-local"]').waitFor({state:'attached'});
  await at('#codex-model').selectOption('analysis-local',{force:true});
  await at('#codex-runtime-advanced summary').click();
  await at('#codex-timeout').fill('94.5');
  await at('#codex-runtime-advanced summary').click();
  check('图中使用正在编辑的模型和超时值',await at('#map-model').textContent()==='analysis-local'&&await at('#map-limit').textContent()==='超时 94.5 秒');
  await shots('runtimes','#runtime-map');
  await at('#runtime-provider-mock').click();
  check('模拟执行不显示模型参数',await at('#map-model-label').textContent()==='内置规划器'&&!await at('#runtime-map').innerText().then(t=>t.includes('94.5')));
  check('没有被内容安全策略拦截的图形',!violations.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
