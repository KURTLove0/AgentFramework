/* Cross the 60-plan overview boundary, leap day and a local daylight-saving change. */
'use strict';
const {execFileSync}=require('node:child_process');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');
const seed=`
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from agent_framework.definitions import default_definition
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
import json,sys
root=Application(sys.argv[1],'ui-message-edits',principal='reviewer')
try:
    app=root.scoped(sys.argv[2])
    service=WorkspaceScheduler(app)
    zone='America/New_York'
    profile=app.save_agent(dict(name='交接登记员',revision=0,runtime='mock',description='临时测试',model='',
        options={},prompt='核对交接记录。',skills=[],mcp_servers=[],definition=default_definition(domain_ref='general-assistant@1.0.0')))
    task=dict(agent_id=profile['id'],agent_revision=profile['revision'],goal='三月交接清单',execution_mode='conversation',
              grant=False,change_id='delivery',consent=False,mcp_consent=False)
    service.save(dict(service.settings(),enabled=False,auto_start=False,timezone=zone,tasks=[task]))
    plans={}
    # 23:30 local is the following UTC date. Keep all arithmetic in the plan's timezone.
    first=datetime(2024,2,10,23,30,tzinfo=ZoneInfo(zone))
    for n in range(103):
        local=first+timedelta(days=n)
        day=local.date().isoformat()
        if day in ('2024-02-28','2024-03-05','2024-03-07'):
            continue
        plan=service.generate(local.timestamp())
        assert plan['day']==day
        if not n:
            view=service.preview(plan['id'])
            receipt=service.dispatch(plan['id'],expected_revision=plan['schedule_revision'],preview_id=view['preview_id'])
            sent=receipt['items'][0]['run_id']
            assert sent
        else:
            assert plan['items'][0]['existing_run_id']==sent
        plans[day]=plan['id']
    print(json.dumps(plans))
finally:
    root.close()
`;
verifyQueuedMessages('report-archive',async({page,at,gate,check,settle,capture,active,fs})=>{
 const root=path.resolve(__dirname,'..'),python=process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python');
 const workspace=await page.evaluate(()=>state.workspaceId);
 const dates=JSON.parse(execFileSync(python,['-c',seed,path.join(path.dirname(gate),'data'),workspace],{cwd:root,encoding:'utf8'}));
 const end='2024-03-11',id=dates[end],reads=[],writes=[],expected=Object.keys(dates).filter(d=>d<=end);
 const data=await page.evaluate(()=>api('/api/workspace-schedule'));
 check('100 份按纽约本地日期生成的计划中，3 月 11 日在最近 60 份范围之外',
  Object.keys(dates).length===100&&data.plan_count===100&&data.plans.length===60&&!data.plans.some(p=>p.id===id));
 page.on('request',request=>{
  const url=new URL(request.url());
  if(url.pathname==='/api/daily-plan-report')reads.push([...url.searchParams.values()]);
  if(url.pathname.startsWith('/api/')&&request.method()!=='GET')writes.push(url.pathname);
 });
 await page.evaluate(()=>navigate('daily'));
 await at('#daily-history').click();await at('#daily-history-archive').click();
 const query=at('#daily-history-query');
 await query.fill(end);
 await at('#daily-history-row-'+id).press('Enter');
 await page.waitForFunction(id=>state.selected===id&&!state.busy&&state.dailyOperations?.plans.some(p=>p.id===id),id);
 const report=key=>at('#daily-report-'+key);
 const load=async action=>{
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/daily-plan-report'&&r.ok()),action()]);
  await report('preview').waitFor();await settle();
 };
 await load(()=>report('open').press('Enter'));
 const first=await report('preview').inputValue();
 check('从完整历史打开时近 7 天截止于所选日，跨 23 小时的切换日，自动跳过两个空日期',
  same(reads,[['2024-03-05',end]])&&first.includes('5 份计划 · 5 个计划条目 · 1 个任务')&&
  first.includes('复用 5')&&!first.includes('三月交接清单'));
 await report('start').fill('2024-02-10');
 await load(()=>report('start').press('Enter'));
 await report('format').selectOption('csv');
 const lines=(await report('preview').inputValue()).trim().split('\n');
 check('含闰日的 31 天逐行对照生成回执，28 份计划共 1 次派发和 27 次复用',
  same(reads.at(-1),['2024-02-10',end])&&expected.length===28&&lines.length===30&&
  same(lines.slice(1,-1).map(line=>line.split('"')[1]),expected)&&
  lines.at(-1).startsWith('"合计（任务去重）","28 份计划","28","1","27","0","0","0","1","1"'));
 await capture('archived-report');
 const [save]=await Promise.all([page.waitForEvent('download'),report('download').click()]);
 await save.saveAs(path.join(path.dirname(gate),'跨闰日统计.csv'));
 check('下载后的文件与旧计划范围和预览逐字一致',
  save.suggestedFilename()==='daily-report-2024-02-10-2024-03-11.csv'&&
  (await fs.readFile(await save.path(),'utf8'))==='\uFEFF'+(await report('preview').inputValue()).replaceAll('\n','\r\n'));
 await report('detail').check();
 const full=await report('preview').inputValue();
 check('明细只列一条原任务，保留全部 28 个日期及决策',full.trim().split('\n').length===2&&
  expected.every(day=>full.includes(day+' 任务 1'))&&full.split('三月交接清单').length===2);
 await report('close').press('Enter');await settle();
 check('关闭后仍是同一旧计划且焦点回到报告入口',await active()==='daily-report-open'&&new URL(page.url()).hash==='#/daily/'+id);
 await at('#daily-history').click();await at('#daily-history-row-'+id).waitFor();
 check('跨日汇总保留原历史查找条件，只有两次报告读取，没有派发或更改设置',
  await query.inputValue()===end&&reads.length===2&&!writes.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
