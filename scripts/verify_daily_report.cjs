/* Compare the cross-day export to real scheduler receipts and conversation headers.
   All records and downloads are local to the queued-message fixture. */
'use strict';
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

// Build three actual plans with a gap. The first dispatch accepts two templates
// for one target. Both subsequent days reuse it while it is still waiting.
const seed=String.raw`
from datetime import datetime, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo
from agent_framework.definitions import default_definition
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
import json, sys

root = Application(sys.argv[1], 'ui-message-edits', principal='reviewer')
try:
    app = root.scoped(sys.argv[2])
    service = WorkspaceScheduler(app)
    thread = TaskConversations(app, app.control_store)
    zone = 'UTC' if datetime.now(ZoneInfo('UTC')).hour in (15, 16) else 'Asia/Shanghai'
    noon = datetime.now(ZoneInfo(zone)).replace(hour=12, minute=0, second=0, microsecond=0)
    def date(age):
        return noon - timedelta(days=age)

    def agent(name):
        return app.save_agent(dict(name=name, revision=0, description='仓库盘点', runtime='mock',
            model='', options={}, prompt='不应导出内部提示词。', skills=[], mcp_servers=[],
            definition=default_definition(domain_ref='general-assistant@1.0.0')))

    def task(a, goal, change):
        return dict(agent_id=a['id'], agent_revision=a['revision'], goal=goal, execution_mode='conversation',
                    change_id=change, grant=False, consent=False, mcp_consent=False)

    def start(goal, request):
        return app.start_task(dict(agent_id=active['id'], agent_revision=active['revision'],
            goal=goal, request_id=request), start=False)['submission']['run_id']

    def finish(identity):
        if app.runtime().run(identity, app.tenant)['status'] != 'SUCCEEDED':
            raise RuntimeError('Mock execution failed')

    active = agent('月末核单员')
    inactive = agent('南区旧档案员')
    primary = task(active, '+交接核验,"东仓"到货单\n检查原件 📋', 'east')
    duplicate = dict(primary, change_id='east-two')
    blocked = task(inactive, '核实旧档案的运费', 'south')
    ready = task(active, '检查未结采购单 <i data-injected>单据</i>', 'orders')
    waiting = start('独立待办仓储费', 'storage')
    cancelled = start('取消的月末抽查', 'audit')
    config = service.save(dict(service.settings(), enabled=False, auto_start=False,
                               timezone=zone, tasks=[primary, duplicate]))
    plan = service.generate(date(3).timestamp())
    review = service.preview(plan['id'])
    receipt = service.dispatch(plan['id'], expected_revision=config['revision'], preview_id=review['preview_id'])
    sent = receipt['items'][0]['run_id']
    service.save(dict(config, tasks=[primary, duplicate, blocked, ready]))
    app.agents.archive(inactive['id'], inactive['revision'])
    plans = [receipt, service.generate(date(1).timestamp()), service.generate(date(0).timestamp())]

    finish(sent)
    with patch.object(app, 'schedule') as schedule:
        follow = thread.append(sent, dict(revision=1, request_id='report-follow',
            content='不应导出第二轮消息正文'))['submission']['run_id']
        schedule.assert_called_once_with(follow, automatic=True)
        finish(follow)
    title = '=1+2, "东仓复核"'
    app.rename_task(sent, dict(name=title, revision=0))
    app.archive_task(sent, dict(archived=True, revision=thread.view(sent)['archive']['revision']))
    app.mutate(cancelled, 'cancel')
    print(json.dumps(dict(plans=plans, sent=sent, waiting=waiting, cancelled=cancelled, title=title, follow=follow,
                          dates=[date(age).date().isoformat() for age in range(33)])))
finally:
    root.close()
`;

// Parse the downloaded file with an independent CSV reader and require the
// quoted, CRLF-delimited UTF-8 representation to round-trip byte for byte.
const readCsv=String.raw`
import csv, io, json, pathlib, sys
raw = pathlib.Path(sys.argv[1]).read_bytes()
rows = list(csv.reader(io.StringIO(raw.decode('utf-8-sig'), newline=''), strict=True))
text = io.StringIO(newline='')
csv.writer(text, quoting=csv.QUOTE_ALL, lineterminator='\r\n').writerows(rows)
encoded = text.getvalue().encode('utf-8-sig')
if raw not in (encoded, encoded[:-2]):
    raise ValueError('Expected UTF-8 BOM, quoted fields, and CRLF rows')
print(json.dumps(rows))
`;

function measure(dialog){
  return dialog.evaluate(d=>{
    const preview=d.querySelector('#daily-report-preview'),box=preview.getBoundingClientRect();
    const clipped=[],hidden=[];
    for(const el of [d,...d.querySelectorAll('button,input,select,label,textarea,#daily-report-summary')]){
      if(!el.checkVisibility())continue;
      if(el.scrollWidth>el.clientWidth+1)clipped.push([el.id||el.className,el.clientWidth,el.scrollWidth]);
      if(el.matches('input,button,textarea,select')){
        const r=el.getBoundingClientRect(),x=r.left+r.width/2;
        if(![r.top+3,r.bottom-3].every(y=>el.contains(document.elementFromPoint(x,y))))hidden.push(el.id);
      }
    }
    return {clipped,hidden,readingHeight:box.height,focused:preview===document.activeElement,
      font:parseFloat(getComputedStyle(document.documentElement).fontSize),
      readingFont:parseFloat(getComputedStyle(preview).fontSize)};
  });
}

verifyQueuedMessages('daily-report',async({page,at,gate,fs,geometry,check,settle,sizes,capture,active})=>{
  const root=path.resolve(__dirname,'..'),directory=path.dirname(gate);
  const python=process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python');
  const workspace=await page.evaluate(()=>state.workspaceId);
  const {plans,sent,waiting,cancelled,title,follow,dates}=JSON.parse(execFileSync(python,
    ['-c',seed,path.join(directory,'data'),workspace],{cwd:root,encoding:'utf8'}));
  const [oldest,,today]=plans;
  check('三份真实计划共十项，同日重复目标和后两日的四条复用都指向首日派发的同一任务',
    same(plans.map(p=>p.day),[dates[3],dates[1],dates[0]])&&oldest.items[0].run_id===sent&&
    oldest.items[1].existing_run_id===sent&&plans.slice(1).every(plan=>
      same(plan.items.map(i=>i.status),['SKIPPED','SKIPPED','BLOCKED','READY'])&&
      plan.items.slice(0,2).every(i=>i.existing_run_id===sent)));
  const progress=await page.evaluate(id=>api('/api/daily-plans/'+id+'/progress'),today.id);
  const live=id=>progress.tasks.find(task=>task.run_id===id);
  check('计划生成后，复用任务第二轮完成并改名归档，另外两件待办分别未启动和已取消',
    progress.tasks.length===3&&live(sent).name===title&&live(sent).archived&&live(sent).turn===2&&
    live(sent).active_run_id===follow&&live(sent).status==='SUCCEEDED'&&
    live(waiting).status==='CREATED'&&live(cancelled).status==='CANCELLED');

  const endpoint='/api/daily-plan-report',reads=[],writes=[],downloads=[];
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname.startsWith('/api/')&&request.method()!=='GET')writes.push(url.pathname);
    if(url.pathname===endpoint)reads.push([request.method(),...url.searchParams.entries()].flat());
  });
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  await page.evaluate(()=>{
    window.reportCopies=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{reportCopies.push(value);}}});
    navigate('daily');
  });
  const field=id=>at('#daily-report-'+id);
  const open=field('open'),dialog=field('dialog'),close=field('close'),range=field('range');
  const start=field('start'),end=field('end'),refresh=field('refresh'),preview=field('preview');
  const pending=field('pending'),detail=field('detail'),format=field('format'),copy=field('copy'),download=field('download');
  const totals=()=>Promise.all(['plans','items','tasks'].map(async id=>Number(await field(id).textContent())));
  const plain=value=>value.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
  const excludes=(text,words)=>words.every(word=>!text.includes(word));
  const includes=(text,words)=>words.every(word=>text.includes(word));
  const pendingGoals=['独立待办仓储费','取消的月末抽查'];
  const privateWords=['交接核验','东仓复核','月末核单员','核实旧档案','检查未结采购单',today.items[2].reason,...pendingGoals];
  const hidden=[sent,follow,waiting,cancelled,'不应导出',...plans.map(p=>p.id)];
  const read=async(action,from,to)=>{
    const before=reads.length;
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===endpoint),action()]);
    await response.finished();
    await dialog.waitFor();
    await page.waitForFunction(()=>document.getElementById('daily-report-dialog').getAttribute('aria-busy')!=='true'&&
      !!document.getElementById('daily-report-preview').value);
    await settle();
    check('仅读取一次 '+from+' 至 '+to+' 的闭区间，起止日期与请求一致',
      response.ok()&&same(reads.slice(before),[['GET','start',from,'end',to]])&&
      await start.inputValue()===from&&await end.inputValue()===to&&!await detail.isChecked());
  };
  const exportPreview=async(ext,label)=>{
    const text=await preview.inputValue(),before=reads.length;
    const n=await page.evaluate(()=>reportCopies.length);
    await copy.press('Enter');
    await page.waitForFunction(n=>reportCopies.length>n,n);
    const copied=await page.evaluate(()=>reportCopies.at(-1));
    const copyStatus=await field('status').textContent();
    const filename='daily-report-'+await start.inputValue()+'-'+await end.inputValue()+'.'+ext;
    const [file]=await Promise.all([page.waitForEvent('download'),download.press('Enter')]);
    const saved=path.join(directory,label+'.'+ext);
    await file.saveAs(saved);
    const raw=await fs.readFile(saved,'utf8');
    check(label+' 复制与下载完整匹配只读预览，文件名包含区间，没有任务编号或对话正文',
      file.suggestedFilename()===filename&&text===copied&&plain(raw)===text&&excludes(text,hidden)&&
      copyStatus.includes('已复制')&&(await field('status').textContent()).includes('已请求下载')&&
      await preview.evaluate(el=>el.readOnly)&&await page.evaluate(()=>reportCopies.length)===n+1&&reads.length===before);
    if(ext==='csv')return JSON.parse(execFileSync(python,['-c',readCsv,saved],{cwd:root,encoding:'utf8'}));
  };
  await page.waitForFunction(id=>state.view==='daily'&&!state.busy&&state.dailyOperations?.plans[0]?.id===id,today.id);
  await read(()=>open.press('Enter'),dates[6],dates[0]);
  const summary=await preview.inputValue();
  check('近七天默认仅汇总关联任务，跨日复用不重复计完成数，目标、名称、智能体和原因均隐藏',
    await range.inputValue()==='week'&&await format.inputValue()==='text'&&!await pending.isChecked()&&
    same(await totals(),[3,10,1])&&excludes(summary,privateWords)&&includes(summary,[
      '3 份计划 · 10 个计划条目 · 1 个任务','已派发 1 · 复用 5 · 未派发 2 · 受阻 2',
      '待处理 0 · 进行中 0 · 已完成 1 · 未成功 0']));
  await capture('report-default');
  await exportPreview('txt','默认摘要');
  await format.selectOption('csv');
  const stats=await exportPreview('csv','逐日统计');
  check('统计 CSV 仅含三天计划和去重合计，跳过空白日，日内多次引用只统计一个任务',
    excludes(await preview.inputValue(),privateWords)&&stats.length===5&&stats.every(row=>row.length===15)&&
    stats[0].join(',')==='日期,派发进度,计划条目,已派发,复用,未派发,受阻,复用待确认,关联任务,待处理,进行中,已完成,未成功,范围,读取时间'&&
    same(stats.slice(1).map(row=>row[0]),[dates[3],dates[1],dates[0],'合计（任务去重）'])&&
    same(stats.slice(1).map(row=>row.slice(2,13).map(Number)),[
      [2,1,1,0,0,0,1,0,0,1,0],[4,0,2,1,1,0,1,0,0,1,0],
      [4,0,2,1,1,0,1,0,0,1,0],[10,1,5,2,2,0,1,0,0,1,0]]));
  await pending.check();
  check('纳入其他待办仍隐去内容，三份计划中重复出现的两件独立待办只各计一次',
    same(await totals(),[3,10,3])&&excludes(await preview.inputValue(),privateWords));
  await detail.check();
  const records=await exportPreview('csv','任务明细');
  const linked=records.filter(row=>row[0]==='任务'),unlinked=records.filter(row=>row[0]==='计划条目');
  const primary=linked.find(row=>row[2].includes('东仓复核'));
  check('明细 CSV 仅列三个根任务和四条未关联记录，名称和多行目标保留引号，并处理公式前缀',
    records.some(row=>row.join(',')==='类型,计划记录,任务名称,目标,智能体,当前状态,执行轮次,排队消息,队列暂停,已归档,未关联原因,更新时间,范围,读取时间')&&
    linked.length===3&&unlinked.length===4&&same(records.slice(1),[...linked,...unlinked])&&
    records.every(row=>row.length===14)&&primary?.[2]==="'"+title&&
    plain(primary[3])==="'"+oldest.items[0].task.goal&&primary[6]==='2'&&primary[9]==='是'&&
    pendingGoals.every(goal=>linked.some(row=>row[3]===goal))&&unlinked.filter(row=>row[10]===today.items[2].reason).length===2&&
    unlinked.every(row=>row[4]!==today.items[2].task.agent_id));
  await format.selectOption('text');
  const full=await preview.inputValue();
  check('文本明细可读到任务第二轮和归档状态、待办及未关联原因，模板内容作为纯文本展示',
    includes(full,[...privateWords,'第 2 轮','已归档','待处理 1 · 进行中 0 · 已完成 1 · 未成功 1'])&&
    !full.includes(today.items[2].task.agent_id)&&!await dialog.locator('[data-injected]').count());
  await exportPreview('txt','含待办明细');
  await pending.uncheck();
  check('取消纳入其他待办立即移除独立目标，切换范围以外的选项不重复读取',
    same(await totals(),[3,10,1])&&excludes(await preview.inputValue(),pendingGoals)&&reads.length===1);
  await read(()=>range.selectOption('month'),dates[29],dates[0]);
  check('近三十天仍仅包含三份计划，切换区间后恢复内容保护',
    same(await totals(),[3,10,1])&&excludes(await preview.inputValue(),privateWords));
  await read(()=>range.selectOption('day'),dates[0],dates[0]);
  check('所选日只统计当天四条计划和一个复用任务',
    same(await totals(),[1,4,1])&&(await preview.inputValue()).includes('已派发 0 · 复用 2 · 未派发 1 · 受阻 1'));
  await detail.check();
  await start.fill(dates[3]);await end.fill(dates[1]);await settle();
  check('手填日期立即移除旧明细，明确读取前不允许复制或下载',
    await range.inputValue()==='custom'&&reads.length===3&&!await detail.isChecked()&&
    !await preview.inputValue()&&await copy.isDisabled()&&await download.isDisabled());
  await read(()=>refresh.press('Enter'),dates[3],dates[1]);
  check('自选区间包含两端日期，剔除区间外的今天且不为中间缺少计划的日期填充数据',
    same(await totals(),[2,6,1])&&(await preview.inputValue()).includes('已派发 1 · 复用 3 · 未派发 1 · 受阻 1'));
  await start.fill(dates[30]);await end.fill(dates[0]);
  await read(()=>refresh.click(),dates[30],dates[0]);
  await pending.check();await detail.check();
  check('可读取完整三十一天的区间',same(await totals(),[3,10,3]));
  for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
    const height=width===1024?600:768;
    await sizes(width,theme,scale,height);await preview.focus();await settle();
    const m=await measure(dialog);
    geometry.push({width,height,theme,scale,...m});
    if(width===1024&&scale==='200%')await capture('report-1024x600-'+theme);
    const valid=!m.clipped.length&&!m.hidden.length&&m.focused&&m.readingHeight>=100&&
      m.font===16*parseInt(scale,10)/100&&m.readingFont/m.font>=.8;
    if(!valid)console.error(geometry.at(-1));
    check([width+'×'+height,theme,scale].join(' / ')+' 日期、选项和导出按钮完整可见，预览可聚焦并随字号放大',valid);
  }
  await preview.press('PageDown');
  await page.waitForFunction(()=>document.getElementById('daily-report-preview').scrollTop>0);
  await preview.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
  check('键盘可在预览内翻页，Esc 关闭后清空内容并聚焦页首进展报告入口',
    await active()==='daily-report-open'&&!await preview.inputValue()&&!await detail.isChecked());
  await sizes(1280,'light','100%');

  // The historical plan's local day, not the wall clock, anchors both entry points.
  await page.evaluate(id=>navigate('daily',id),oldest.id);
  await page.waitForFunction(id=>state.view==='daily'&&state.selected===id&&!state.busy&&
    !!document.getElementById('daily-plan-'+id),oldest.id);
  await read(()=>open.press('Enter'),dates[9],dates[3]);
  check('历史计划默认回看该日期结束的七天，重新打开时选项已重置',
    same(await totals(),[1,2,1])&&await format.inputValue()==='text'&&await range.inputValue()==='week'&&
    !await pending.isChecked()&&excludes(await preview.inputValue(),privateWords));
  await close.click();await dialog.waitFor({state:'hidden'});
  const progressDialog=at('#daily-progress-dialog'),report=at('#daily-progress-report');
  await at('#daily-progress-open').press('Enter');
  await progressDialog.locator('[data-progress-task="'+sent+'"]').waitFor();
  await at('#daily-progress-query').fill('东仓复核');
  await read(()=>report.press('Enter'),dates[3],dates[3]);
  check('从任务进展进入默认仅所选日，已派发与已复用仍只计一个任务',
    await range.inputValue()==='day'&&same(await totals(),[1,2,1])&&!await pending.isChecked());
  await close.press('Enter');await dialog.waitFor({state:'hidden'});await settle();
  check('关闭单日报告保留任务进展窗口、筛选和原入口焦点',
    await progressDialog.isVisible()&&await active()==='daily-progress-report'&&
    await at('#daily-progress-query').inputValue()==='东仓复核'&&await progressDialog.locator('[data-progress-task]').count()===1);
  await page.keyboard.press('Escape');await progressDialog.waitFor({state:'hidden'});
  check('共七次主动读取与四次下载，报告操作全程不发写请求',
    reads.length===7&&downloads.length===4&&!writes.length&&await active()==='daily-progress-open');
});
