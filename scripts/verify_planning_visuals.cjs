/* Planning charts use the fixture's disposable scheduler, mock runtime and evaluation catalog. */
'use strict';
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

// Mock runs are unscored. Seed only the isolated catalog, leaving the original
// simulated record in place. Unequal group sizes distinguish weighted means.
function seedScores(gate,agent){
  const python=process.env.AGENT_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python');
  const database=path.join(path.dirname(gate),'data','runtime.sqlite3');
  execFileSync(python,['-c',`
import json, sqlite3, sys, time
db = sqlite3.connect(sys.argv[1])
tenant, project, principal, raw = db.execute(
    'SELECT tenant,project,principal,data FROM agent_evaluations ORDER BY rowid DESC LIMIT 1'
).fetchone()
scope = (tenant, project, principal)
for i, score in enumerate([62, 68, 83, 85, 89, 90, 97]):
    record = json.loads(raw)
    if i < 2:
        record.update(agent_id=sys.argv[2], agent_name=sys.argv[3])
    record.update(id=f'visual-{i}', run_id=f'visual-run-{i}', goal='审阅项目交接记录并核对交付依据',
                  created_at=time.time(), verdict='FAIL' if score < 80 else 'PASS', score=score,
                  effective_threshold=80, assessment={'scope':'BUSINESS_RULES','quality_status':'RULES_CHECKED'})
    record['evaluation_contract'].pop('execution_protocol_ref', None)
    record['reasons'] = ['请复核项目交接记录中的责任人及交付依据。'] if score < 80 else []
    db.execute('INSERT INTO agent_evaluations VALUES(?,?,?,?,?,?,?,?)',
               (*scope, record['id'], record['run_id'], f'visual-{i}', json.dumps(record), record['created_at']))
    if score < 80:
        alert = dict(id=f'visual-alert-{i}', evaluation_id=record['id'], run_id=record['run_id'],
                     agent_id=record['agent_id'], agent_name=record['agent_name'], score=score,
                     threshold=80, reasons=record['reasons'], message=record['reasons'][0])
        db.execute('INSERT INTO agent_alerts VALUES(?,?,?,?,?,?,NULL,?)',
                   (*scope, alert['id'], record['id'], json.dumps(alert), record['created_at']))
db.commit()
db.close()
`,database,agent.id,agent.name]);
}

async function makePlan(){
  const stable=state.agents[0];
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const profile={name:'签收审核员',description:'签收复核',runtime:'mock',model:'',options:{},
    prompt:'核对签收资料。',skills:[],mcp_servers:[],revision:0,definition};
  const old=await api('/api/agents',profile);
  const {settings,today}=state.dailyOperations;
  const weekday=new Date(today+'T00:00:00Z').getUTCDay()||7;
  const task=(agent,id,goal,days)=>({
    agent_id:agent.id,agent_revision:agent.revision,goal,change_id:'visual-'+id,execution_mode:'conversation',
    consent:true,grant:false,mcp_consent:true,weekdays:[...new Set([...days,weekday,weekday%7+1])].sort(),date_overrides:{}
  });
  const tasks=[
    task(stable,1,'核对项目里程碑，更新待确认事项',[1,2,3,4,5,6,7]),
    task(old,2,'整理今天的评审意见和交付进展',[1,3,5]),
    task(stable,3,'汇总本周运行记录，列出需要跟进的异常情况',[1,4,5])
  ];
  await api('/api/workspace-schedule',{enabled:false,auto_start:false,timezone:settings.timezone,
    daily_time:'08:50',revision:settings.revision,tasks});
  // Changing this agent after saving the schedule gives us one genuinely blocked item.
  await api('/api/agents/'+old.id,{...profile,revision:old.revision,prompt:'核对签收资料和负责人。'});
  await api('/api/daily-plans/generate',{});
  state.fingerprint='';refresh();
  return {id:old.id,name:old.name};
}

verifyQueuedMessages('planning-visuals',async({page,at,check,settle,sizes,capture,geometry,gate})=>{
  async function visit(route,agent=null){
    await page.evaluate(([route,agent])=>navigate(route,agent),[route,agent]);
    await page.waitForFunction(([route,agent])=>state.view===route&&!state.busy&&state.selected===agent&&
      !document.querySelector('#content .route-loading'),[route,agent]);
    await settle();
  }
  async function inspect(name){
    for(const [width,theme,scale] of [[390,'light','100%'],[1024,'dark','200%'],[1440,'dark','100%'],[1440,'light','100%']]){
      await sizes(width,theme,scale,width===1440?900:768);
      await page.evaluate(()=>document.fonts.ready);
      const layout=await page.evaluate(()=>{
        const controls=document.querySelectorAll('#content :is(.daily-plan-progress,.daily-empty,.daily-chart-columns,'+
          '.daily-status-ring,.daily-breakdown,.evaluation-dial,.evaluation-insights,.evaluation-insight-copy,button)');
        const clipped=[...controls].filter(el=>el.checkVisibility()&&!el.closest('[hidden],[inert],.enhanced-select')&&
          el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.className);
        return {overflow:document.documentElement.scrollWidth-innerWidth,clipped};
      });
      geometry.push({name,width,theme,scale,...layout});
      const valid=layout.overflow<=1&&!layout.clipped.length;
      if(!valid)console.error(geometry.at(-1));
      check([name,width,theme,scale].join(' / ')+' 页面、图表与操作无横向溢出',valid);
      if(width===1440)await capture([name,width,theme].join('-'));
    }
  }

  await page.evaluate(()=>api('/api/agent-evaluations/evaluate',{}));
  await visit('daily');
  check('未设置模板时，日历高亮计划时区的当天',await page.evaluate(()=>
    Number(document.querySelector('.daily-month strong').textContent)===Number(state.dailyOperations.today.slice(-2))));
  await inspect('daily-start');
  await visit('evaluations');
  check('离线演示不计分，刻度盘只显示基础阈值',await page.evaluate(()=>
    !!document.querySelector('.dial-setting')&&!document.querySelector('.dial-sample')&&
    Number(document.querySelector('.evaluation-dial strong').textContent)===state.evaluations.policy.threshold&&
    document.querySelector('.evaluation-outcomes .unscored strong').textContent==='1'));
  await inspect('evaluation-unscored');

  await visit('daily');
  const agent=await page.evaluate(makePlan);
  await at('.daily-plan-item').first().waitFor();await settle();
  check('状态环图对应两个可派发项与一个受阻项',await page.evaluate(()=>{
    const ring=document.querySelector('.daily-status-ring svg');
    const labels=document.querySelectorAll('.daily-breakdown li');
    return ring.getBoundingClientRect().height>=96&&ring.querySelectorAll('circle').length===2&&labels.length===4&&
      [...labels].every(el=>Number(el.querySelector('b').textContent)===({READY:2,BLOCKED:1,DISPATCHED:0,SKIPPED:0})[el.dataset.kind]);
  }));
  check('七天柱图的日期和数量与计划服务一致',await page.evaluate(()=>{
    const bars=document.querySelectorAll('[data-week-chart-day]');
    return bars.length===7&&state.dailyOperations.upcoming.every((day,i)=>
      bars[i].dataset.weekChartDay===day.day&&Number(bars[i].querySelector('b').textContent)===day.template_numbers.length);
  }));
  await inspect('daily-plan');
  await at('[data-week-chart-day]').first().press('End');
  await page.keyboard.press('Enter');
  check('从最后一根柱形打开对应日期，焦点与模板明细同步',await page.evaluate(()=>{
    const day=state.dailyOperations.upcoming.at(-1);
    return document.activeElement.dataset.weekDay===day.day&&document.querySelector('#daily-week-details h3').innerText.includes(day.day)&&
      document.querySelectorAll('#daily-week-list li').length===day.template_numbers.length;
  }));

  await visit('evaluations',agent.id);
  check('没有执行记录的智能体不显示虚构分布',!await at('.evaluation-outcomes').count()&&await at('.dial-setting').isVisible());
  await inspect('evaluation-empty');
  seedScores(gate,agent);
  await page.reload(); // Drop the frozen evaluation cursor after adding fixture records.
  await page.waitForFunction(()=>state.connected&&!state.busy);
  await visit('evaluations');
  check('均分按计分次数加权，结论分布和未确认提醒数量一致',await page.evaluate(()=>{
    const value=selector=>Number(document.querySelector(selector).textContent);
    return !!document.querySelector('.dial-sample')&&value('.evaluation-dial strong')===82&&
      value('.evaluation-outcomes .met strong')===5&&value('.evaluation-outcomes .missed strong')===2&&
      value('.evaluation-outcomes .unscored strong')===1&&value('#evaluation-jump-alert strong')===2;
  }));
  await inspect('evaluation-scores');
}).catch(error=>{console.error(error);process.exitCode=1;});
