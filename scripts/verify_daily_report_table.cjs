/* Compare every visible CSV page with a complete browser download in an isolated mock workspace. */
'use strict';
const {execFileSync}=require('node:child_process');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

const seed=String.raw`
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from agent_framework.definitions import default_definition
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
import json, sys

root = Application(sys.argv[1], 'ui-message-edits', principal='reviewer')
try:
    app = root.scoped(sys.argv[2])
    service = WorkspaceScheduler(app)
    def agent(name):
        return app.save_agent(dict(name=name, revision=0, description='仓库签收', runtime='mock',
            model='', options={}, prompt='核对原始回执。', skills=[], mcp_servers=[],
            definition=default_definition(domain_ref='general-assistant@1.0.0')))

    def task(profile, change, goal):
        return dict(agent_id=profile['id'], agent_revision=profile['revision'], goal=goal,
            change_id=change, execution_mode='conversation', grant=False, consent=False, mcp_consent=False)

    east = agent('东区签收员')
    west = agent('西区档案员')
    goal = '+核对签收单,"东仓"与北仓\n复核收货件数、责任人和日期 📋'
    monthly = task(east, 'east', goal)
    ready = task(east, 'arrival', '查验原件 <i data-injected>到货单</i> & 付款凭证\n' +
                 '编号' + 'AB1024' * 54 + '。复核单据尾号。')
    blocked = task(west, 'west', '核实西区物流费用')
    app.start_task(dict(goal='独立待办盘点', agent_id=east['id'], agent_revision=east['revision'],
                        request_id='stocktake'), start=False)
    config = service.save(dict(service.settings(), timezone='Asia/Shanghai', enabled=False,
                               auto_start=False, tasks=[monthly]))
    first = datetime(2024, 2, 1, 12, tzinfo=ZoneInfo('Asia/Shanghai'))
    dates = []
    for index in range(31):
        plan = service.generate((first + timedelta(days=index)).timestamp())
        dates.append(plan['day'])
        if index == 0:
            receipt = service.dispatch(plan['id'], expected_revision=config['revision'])
            sent = receipt['items'][0]['run_id']
            service.save(dict(config, tasks=[monthly, ready, blocked]))
            app.agents.archive(west['id'], west['revision'])
    if app.runtime().run(sent, app.tenant)['status'] != 'SUCCEEDED':
        raise RuntimeError('Mock execution failed')
    title = '=1+2, "东区月结"'
    app.rename_task(sent, dict(name=title, revision=0))
    print(json.dumps(dict(id=plan['id'], dates=dates, goal=goal, title=title, longGoal=ready['goal'])))
finally:
    root.close()
`;

// Universal newline decoding matches the browser's textarea and DOM text nodes.
const parse=String.raw`
import csv, json, sys
with open(sys.argv[1], encoding='utf-8-sig') as file:
    print(json.dumps(list(csv.reader(file, strict=True))))
`;

async function readTable(region){
  return region.evaluate(el=>{
    const table=el.querySelector('table'),headers=[...table.tHead.rows[0].cells],rows=[...table.tBodies[0].rows];
    return {headers:headers.map(cell=>cell.textContent),rows:rows.map(row=>[...row.cells].map(cell=>cell.textContent)),
      semantic:headers.every(cell=>cell.tagName==='TH')&&rows.every(row=>row.cells[0].matches('th[scope=row]')&&
        [...row.cells].slice(1).every(cell=>cell.tagName==='TD'))};
  });
}

async function measure(dialog){
  return dialog.evaluate(d=>{
    const region=d.querySelector('#daily-report-table');
    const heading=region.querySelector('thead th'),row=region.querySelector('tbody th');
    const clipped=[],hidden=[];
    for(const el of [d,...d.querySelectorAll('button,select,input,label,nav,#daily-report-summary')]){
      if(!el.checkVisibility())continue;
      if(el.clientWidth+1<el.scrollWidth)clipped.push([el.id||el.tagName,el.clientWidth,el.scrollWidth]);
      if(el.matches('button,select,input')){
        const r=el.getBoundingClientRect(),x=r.left+r.width/2;
        if(![r.top+3,r.bottom-3].every(y=>el.contains(document.elementFromPoint(x,y))))hidden.push(el.id);
      }
    }
    region.scrollTo({top:0,left:0,behavior:'instant'});
    const top=heading.getBoundingClientRect().top,left=row.getBoundingClientRect().left;
    region.scrollTo({top:60,left:240,behavior:'instant'});
    const metrics={clipped,hidden,readingHeight:region.clientHeight,scrollLeft:region.scrollLeft,scrollTop:region.scrollTop,
      headShift:heading.getBoundingClientRect().top-top,columnShift:row.getBoundingClientRect().left-left,
      focused:region===document.activeElement,font:parseFloat(getComputedStyle(document.documentElement).fontSize),
      cellFont:parseFloat(getComputedStyle(row).fontSize)};
    region.scrollTo({top:0,left:0,behavior:'instant'});
    return metrics;
  });
}

verifyQueuedMessages('daily-report-table',async({page,at,gate,fs,check,active,geometry,sizes,capture,settle})=>{
  const root=path.resolve(__dirname,'..'),directory=path.dirname(gate);
  const python=process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python');
  const workspace=await page.evaluate(()=>state.workspaceId);
  const {id,dates,goal,title,longGoal}=JSON.parse(execFileSync(python,
    ['-c',seed,path.join(directory,'data'),workspace],{cwd:root,encoding:'utf8'}));
  const requestPath='/api/daily-plan-report',reads=[],writes=[];
  page.on('request',req=>{
    const url=new URL(req.url());
    if(url.pathname===requestPath)reads.push([url.searchParams.get('start'),url.searchParams.get('end')]);
    if(url.pathname.startsWith('/api/')&&req.method()!=='GET')writes.push(url.pathname);
  });
  await page.evaluate(id=>{
    window.tableCopies=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async value=>{tableCopies.push(value);}
    }});
    navigate('daily',id);
  },id);
  await page.waitForFunction(id=>state.connected&&!state.busy&&state.selected===id&&
    !!document.getElementById('daily-plan-'+id),id);
  const field=id=>at('#daily-report-'+id),dialog=field('dialog'),start=field('start'),format=field('format');
  const region=field('table'),view=field('view'),raw=field('preview'),detail=field('detail'),pending=field('pending');
  const prev=field('prev'),next=field('next'),pageLabel=field('page'),copy=field('copy'),download=field('download');
  const load=async action=>{
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===requestPath&&r.ok()),action()]);
    await response.finished();
    await page.waitForFunction(()=>document.getElementById('daily-report-dialog').getAttribute('aria-busy')!=='true');
    await settle();
  };
  await load(()=>field('open').press('Enter'));
  await start.fill(dates[0]);await load(()=>start.press('Enter'));
  await format.selectOption('csv');await region.waitFor();await settle();
  check('按所选日读取包含闰日在内的完整 31 天，CSV 默认显示表格首页',
    same(reads,[[dates[24],dates[30]],[dates[0],dates[30]]])&&dates[28]==='2024-02-29'&&
    await field('plans').textContent()==='31'&&await field('items').textContent()==='91'&&
    await field('tasks').textContent()==='1'&&await pageLabel.innerText()==='1 / 3'&&
    await raw.isHidden()&&await prev.isDisabled()&&await next.isEnabled());

  async function compare(label,count){
    const pages=Math.ceil(count/12);
    await region.press('PageDown');await settle();
    check(label+' 可从表格用键盘翻到第二页',await pageLabel.innerText()==='2 / '+pages&&await active()==='daily-report-table');
    const index=await page.evaluate(()=>tableCopies.length);
    await copy.press('Enter');await page.waitForFunction(i=>tableCopies.length===i+1,index);
    const [file]=await Promise.all([page.waitForEvent('download'),download.press('Enter')]);
    const saved=path.join(directory,label+'.csv');
    await file.saveAs(saved);
    const csv=await fs.readFile(saved,'utf8');
    const text=csv.slice(1).replace(/\r\n/g,'\n');
    const [headers,...rows]=JSON.parse(execFileSync(python,['-c',parse,saved],{cwd:root,encoding:'utf8'}));
    check(label+' 在第二页复制和下载整份 CSV，文件包含 UTF-8 标记且顺序未变',
      csv.startsWith('\uFEFF')&&file.suggestedFilename()==='daily-report-'+dates[0]+'-'+dates[30]+'.csv'&&
      rows.length===count&&text===await page.evaluate(()=>tableCopies.at(-1))&&await pageLabel.innerText()==='2 / '+pages);
    await view.press('Enter');await raw.waitFor();
    check(label+' 原文显示整个下载文件，表格和分页控件隐藏',
      await region.isHidden()&&await prev.isHidden()&&await next.isHidden()&&await raw.inputValue()===text);
    await view.press('Enter');await region.waitFor();
    check(label+' 返回表格时记住原页码',await pageLabel.innerText()==='2 / '+pages&&await raw.isHidden());
    await region.press('PageUp');await settle();
    const displayed=[];
    for(let number=1;number<=pages;number++){
      if(number>1)await next.click();
      const data=await readTable(region);
      check(label+' 第 '+number+' 页逐个核对列标题、行标题、字段值和顺序',
        data.semantic&&same(data.headers,headers)&&same(data.rows,rows.slice((number-1)*12,number*12))&&
        await pageLabel.innerText()===number+' / '+pages&&await prev.isDisabled()===(number===1)&&
        await next.isDisabled()===(number===pages)&&!await dialog.locator('[data-injected]').count());
      displayed.push(...data.rows);
    }
    await region.press('PageDown');await settle();
    check(label+' 末页不会越界，所有行与完整下载逐行一致',
      same(displayed,rows)&&await pageLabel.innerText()===pages+' / '+pages);
    return rows;
  }

  const stats=await compare('逐日统计',32);
  check('每日一行升序，最后一行单独计算整月去重合计',
    same(stats.slice(0,-1).map(row=>row[0]),dates)&&stats.at(-1)[0]==='合计（任务去重）'&&
    same(stats.at(-1).slice(2,13).map(Number),[91,1,30,30,30,0,1,0,0,1,0]));
  await capture('table-total');
  await prev.press('Enter');await settle();
  check('上一页按钮可通过回车返回',await pageLabel.innerText()==='2 / 3');
  await detail.check();
  check('从统计切换为明细时重置到第一页',await pageLabel.innerText()==='1 / 6'&&await prev.isDisabled());
  await capture('table-details');
  const details=await compare('任务明细',61);
  check('明细保留前缀保护、换行、引号和空值，长目标及 HTML 标签只被当作文本',
    details[0][2]==="'"+title&&details[0][3]==="'"+goal&&details[1][3]===longGoal&&
    details[1][2]===''&&details[1][10]===''&&details[2][10].includes('归档'));
  await pending.check();
  check('从末页纳入独立待办时回到首页，立即显示新增的独立目标',
    await pageLabel.innerText()==='1 / 6'&&(await region.textContent()).includes('独立待办盘点'));
  await detail.uncheck();await pending.uncheck();
  await view.click();await format.selectOption('text');
  check('纯文本模式不展示表格切换或翻页控件',await raw.isVisible()&&await region.isHidden()&&
    await view.isHidden()&&await prev.isHidden()&&await next.isHidden());
  await format.selectOption('csv');await region.waitFor();
  check('重新选择 CSV 默认回到表格第一页',await pageLabel.innerText()==='1 / 3'&&await raw.isHidden());
  await region.press('ArrowRight');await settle();
  check('右方向键横向滚动查看后面的列',await region.evaluate(el=>el.scrollLeft>0));
  await region.press('ArrowLeft');await settle();
  check('左方向键返回表格起点，不改变页码',await region.evaluate(el=>el.scrollLeft===0)&&await pageLabel.innerText()==='1 / 3');
  for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
    const height=width===1024?600:768;
    await sizes(width,theme,scale,height);await region.focus();await settle();
    const m=await measure(dialog);
    geometry.push({width,height,theme,scale,...m});
    if(width===1024&&scale==='200%')await capture('table-1024x600-'+theme);
    if(width===1280&&scale==='100%'&&theme==='light')await capture('table-summary');
    const valid=!m.clipped.length&&!m.hidden.length&&m.readingHeight>=100&&m.focused&&
      m.scrollLeft>0&&Math.abs(m.headShift)<=1&&Math.abs(m.columnShift)<=1&&
      m.font===16*parseInt(scale,10)/100&&m.cellFont/m.font>=.8;
    if(!valid)console.error(geometry.at(-1));
    check([width+'×'+height,theme,scale].join(' / ')+' 控件可见，表格独立滚动，表头与首列固定且字号随设置放大',valid);
  }
  await sizes(1280,'light','100%');
  await detail.check();await region.press('PageDown');await settle();
  await start.fill('2024-01-31');await start.press('Enter');await settle();
  check('超出 31 天时清空分页、原文和敏感单元格，不发请求也不能导出旧结果',
    reads.length===2&&await region.isHidden()&&!await region.locator('tr').count()&&!await raw.inputValue()&&
    await next.isHidden()&&!await detail.isChecked()&&await copy.isDisabled()&&await download.isDisabled()&&
    (await field('notice').innerText()).includes('31'));
  await start.fill(dates[28]);await load(()=>start.press('Enter'));await region.waitFor();
  const short=await readTable(region);
  check('改为三天后从新结果首页开始，单页不再提供翻页，合计不沿用整月',
    same(short.rows.map(row=>row[0]),[...dates.slice(28),'合计（任务去重）'])&&short.rows.at(-1)[2]==='9'&&
    await prev.isHidden()&&await next.isHidden()&&same(reads[2],[dates[28],dates[30]]));
  await region.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
  check('关闭后移除表格并恢复入口焦点，翻页与复制下载均在本地完成',
    await active()==='daily-report-open'&&!await region.locator('tr').count()&&reads.length===3&&!writes.length);
});
