/* Read genuine plans beyond the schedule overview without creating or dispatching anything. */
'use strict';
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

// Generate by local date, skipping three days. Only two interrupted dispatches
// are synthetic. The blocked items come from archiving a real, pinned agent.
const seed=`
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from agent_framework.contracts import canonical
from agent_framework.definitions import default_definition
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
import json, sys

root = Application(sys.argv[1], 'ui-message-edits', principal='reviewer')
try:
    app = root.scoped(sys.argv[2])
    service = WorkspaceScheduler(app)
    other = WorkspaceScheduler(root.scoped(sys.argv[3]))
    def task(name, goal, change):
        profile = app.save_agent(dict(name=name, description='仓库盘点', runtime='mock',
            revision=0, model='', options={}, prompt='核对台账。', skills=[], mcp_servers=[],
            definition=default_definition(domain_ref='general-assistant@1.0.0')))
        return dict(agent_id=profile['id'], agent_revision=profile['revision'], goal=goal,
            change_id=change, execution_mode='conversation', grant=False, consent=False, mcp_consent=False)

    east = task('东仓签收员', '清点到货编号和实际件数并保留原始回执。' * 38 +
        ' 复核 <收单> & <i data-injected>原文</i> 📋', 'east')
    west = task('西仓复核员', '核对运费账单', 'west')
    zone = 'UTC' if datetime.now(ZoneInfo('UTC')).hour in (15, 16) else 'Asia/Shanghai'
    noon = datetime.now(ZoneInfo(zone)).replace(hour=12, minute=0, second=0, microsecond=0)
    settings = service.save(dict(service.settings(), timezone=zone, tasks=[east, west]))
    other.save(dict(other.settings(), timezone=zone))
    days = {}
    for age in range(100, 0, -1):
        timestamp = (noon - timedelta(days=age)).timestamp()
        if age <= 65:
            other.generate(timestamp)
        if age in (61, 67, 68):
            continue
        if age == 88:
            app.agents.archive(west['agent_id'], west['agent_revision'])
        if age == 60:
            service.save(dict(settings, tasks=[dict(east, goal='对照本周配送时间')]))
        plan = service.generate(timestamp)
        if age in (95, 69):
            plan.update(dispatch={'state': 'FAILED'}, error='仓库签收回执等待人工确认')
            with service.store.transaction() as db:
                db.execute('UPDATE workspace_daily_plans SET data=? WHERE tenant=? AND id=?',
                           (canonical(plan), app.tenant, plan['id']))
        days[age] = dict(day=plan['day'], id=plan['id'])
    print(json.dumps(days))
finally:
    root.close()
`;

verifyQueuedMessages('daily-archive',async({page,at,gate,geometry,check,settle,sizes,capture,active})=>{
  const spaces=await page.evaluate(async()=>({
    main:state.workspaceId,
    other:(await api('/api/workspaces',{name:'隔离的仓库',business:'测试',scenario:'仓储',description:'仅汇总待办',revision:0})).id
  }));
  const root=path.resolve(__dirname,'..');
  const days=JSON.parse(execFileSync(process.env.AGENT_TEST_PYTHON||path.join(root,'.venv/bin/python'),
    ['-c',seed,path.join(path.dirname(gate),'data'),spaces.main,spaces.other],{cwd:root,encoding:'utf8'}));
  const ids=Object.values(days).map(p=>p.id);
  const writes=[],reads=[];
  page.on('request',req=>{
    const url=new URL(req.url());
    if(req.method()!=='GET'&&url.pathname.startsWith('/api/'))writes.push(url.pathname);
    if(url.pathname==='/api/daily-plans')reads.push(Object.fromEntries(url.searchParams));
  });
  const history=name=>at('#daily-history-'+name);
  const open=at('#daily-history'),dialog=history('dialog'),recent=history('recent'),archive=history('archive');
  const query=history('query'),start=history('start'),end=history('end'),results=history('results');
  const rows=results.locator('a[data-daily-day]'),previous=history('prev'),next=history('next');
  const row=age=>history('row-'+days[age].id);
  const arrows=at('.daily-dates'),older=arrows.locator('.older'),newer=arrows.locator('.newer');
  const selected=button=>button.getAttribute('aria-pressed').then(v=>v==='true');
  const counts=()=>history('filters').locator('button').evaluateAll(buttons=>Object.fromEntries(
    buttons.map(b=>[b.dataset.dailyHistoryFilter,Number(b.querySelector('span').textContent)])));
  const close=async()=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();};
  const ready=async(age,workspace=spaces.main)=>{
    await page.waitForFunction(({id,workspace})=>state.connected&&!state.busy&&state.view==='daily'&&
      state.workspaceId===workspace&&state.selected===id&&state.routeHash===location.hash&&
      (id?document.getElementById('daily-plan-'+id):document.getElementById('daily-heading')),
    {id:days[age]?.id||null,workspace});
    await settle();
  };
  // Check order and uniqueness against the generated IDs, independently of the server response.
  const expectRows=async expected=>{
    try{
      await page.waitForFunction(ids=>{
        const el=document.querySelector('#daily-history-results');
        const rows=el.querySelectorAll('a[data-daily-day]');
        return el.getAttribute('aria-busy')!=='true'&&rows.length===ids.length&&
          ids.every((id,i)=>rows[i].dataset.dailyDay===id)&&
          (ids.length||document.querySelector('#daily-history-clear')?.checkVisibility());
      },expected);
    }catch(error){
      console.error({expected,actual:await rows.evaluateAll(links=>links.map(a=>a.dataset.dailyDay)),
        lastQuery:reads.at(-1),summary:await history('count').textContent()});
      throw error;
    }
    await settle();
  };
  const readState=()=>page.evaluate(async()=>{
    const latest=await api('/api/workspace-schedule');
    return {settings:latest.settings,plans:latest.plans,total:latest.plan_count,runs:(await api('/api/runs')).counts.total};
  });
  const before=await readState();
  await page.evaluate(()=>navigate('daily'));await ready();
  check('完整历史有 97 份，概览只含最近 60 份和 2 份更早的派发中断',
    ids.length===97&&before.total===97&&same(before.plans.map(p=>p.id),[...ids.slice(0,60),days[69].id,days[95].id]));
  check('今天尚未生成时，日期箭头指向最近一份计划',
    await older.getAttribute('href')==='#/daily/'+days[1].id&&await newer.isDisabled());
  await older.press('Enter');await ready(1);
  check('第一份历史可回到尚无计划的今天',await newer.getAttribute('href')==='#/daily');
  await newer.press('Enter');await ready();
  await open.press('Enter');await expectRows(before.plans.map(p=>p.id));
  check('默认范围仅使用概览，键盘焦点在搜索框，尚未请求完整历史',
    await selected(recent)&&await active()==='daily-history-query'&&!reads.length);
  await query.fill(days[82].day);await expectRows([]);
  await history('more').click();await expectRows([days[82].id]);
  check('保留原查询，直接找到最近 60 份之外的普通计划',
    await selected(archive)&&await query.inputValue()===days[82].day&&reads.at(-1)?.query===days[82].day&&
    await row(82).getAttribute('href')==='#/daily/'+days[82].id);
  const response=page.waitForResponse(r=>{
    const url=new URL(r.url());
    return url.pathname==='/api/daily-plans'&&!url.searchParams.get('query');
  });
  await query.fill('');await expectRows(ids.slice(0,12));
  const packet=await (await response).json();
  check('初次全量查询只传回本页摘要，不含目标原文、待办快照与任务配置',
    packet.items.length===12&&same(packet.items.map(p=>p.id),ids.slice(0,12))&&
    packet.items.every(p=>!p.excerpt&&!('pending_runs' in p)&&!('items' in p)&&!('tasks' in p))&&
    !JSON.stringify(packet).includes('本周配送时间'));
  check('倒序首页只列 12 条，全量状态统计含中断及有受阻项的交集',
    await previous.isDisabled()&&!await next.isDisabled()&&same(await counts(),{all:97,failed:2,pending:0,blocked:25}));
  await capture('archive-first');
  await next.press('Enter');await expectRows(ids.slice(12,24));
  check('翻页更新起止位置，第二页可向前和向后查找',!await previous.isDisabled()&&!await next.isDisabled()&&
    Number(reads.at(-1).page)===2&&/2\D+9/.test(await history('page').innerText()));
  await previous.press('Enter');await expectRows(ids.slice(0,12));
  await page.keyboard.press('PageDown');await expectRows(ids.slice(12,24));
  check('按 PageDown 从首行切换到下一页首行',await active()==='daily-history-row-'+ids[12]);
  await page.keyboard.press('PageUp');await expectRows(ids.slice(0,12));
  check('按 PageUp 返回上一页首行',await active()==='daily-history-row-'+ids[0]);
  await rows.last().press('ArrowDown');await expectRows(ids.slice(12,24));
  check('末行下移自动翻页，焦点位于下一页第一行',await active()==='daily-history-row-'+ids[12]);
  await page.keyboard.press('PageUp');await expectRows(ids.slice(0,12));
  const collected=[];
  for(let offset=0;offset<ids.length;offset+=12){
    if(offset){await next.press('Enter');await expectRows(ids.slice(offset,offset+12));}
    collected.push(...await rows.evaluateAll(links=>links.map(a=>a.dataset.dailyDay)));
  }
  check('逐页读取 9 页，与 97 个已生成编号和顺序完全一致，末页只有最早一天',
    await next.isDisabled()&&await rows.count()===1&&same(collected,ids)&&new Set(collected).size===97);
  await history('filter-failed').press('Enter');await expectRows([days[69].id,days[95].id]);
  check('只看派发中断列出两个久远日期且不改变其他分类数量',
    await selected(history('filter-failed'))&&(await counts()).blocked===25&&await next.isDisabled());
  await history('filter-all').press('Enter');await expectRows(ids.slice(0,12));
  await query.fill('运费 <收单>');await expectRows([]);
  check('两个目标各含一个关键词时不能拼成同一项匹配',await history('clear').isVisible()&&(await counts()).all===0);
  await history('clear').press('Enter');await expectRows(ids.slice(0,12));
  check('清空无结果条件留在全部历史，恢复第一页',await selected(archive)&&await query.inputValue()===''&&await previous.isDisabled());
  await query.fill(days[82].day+' 归档');await expectRows([days[82].id]);
  check('日期可与保存的受阻原因组合搜索',await row(82).locator('mark').innerText()==='归档');
  const text='<收单> 东仓';
  await query.fill(text);await expectRows(ids.slice(60,72));
  check('按智能体和旧目标组合查询，高亮保留尖括号与长目标末尾的 HTML 原文',
    (await counts()).all===37&&await row(62).locator('mark').innerText()==='<收单>'&&
    (await row(62).textContent()).includes('<i data-injected>原文</i>')&&!await results.locator('[data-injected]').count());
  await sizes(1024,'dark','200%',600);await query.press('ArrowDown');await settle();
  const long=await row(62).evaluate(a=>{
    const box=a.closest('#daily-history-results').getBoundingClientRect();
    const title=a.querySelector('strong').getBoundingClientRect();
    const range=document.createRange();range.selectNodeContents(a.querySelector('p'));
    const last=[...range.getClientRects()].at(-1);
    return {readingHeight:box.height,row:a.getBoundingClientRect().height,top:title.top-box.top,bottom:box.bottom-last.bottom};
  });
  await capture('archive-1024x600-long');
  if(long.top<0||long.bottom<0)console.error(long);
  check('短窗口放大两倍后首行日期和两行长命中片段均可见',long.top>=-1&&long.bottom>=-1);
  await sizes(1024,'dark','100%');
  await start.fill(days[88].day);
  await page.waitForFunction(()=>Number(document.querySelector('#daily-history-filter-all span')?.textContent)===25);
  await end.fill(days[65].day);await expectRows(ids.slice(63,75));
  check('双端日期范围包含结束日并扣除没有计划的日期',
    same(await counts(),{all:22,failed:1,pending:0,blocked:22})&&await row(65).isVisible());
  const filtered=page.waitForResponse(r=>{
    const url=new URL(r.url());
    return url.pathname==='/api/daily-plans'&&url.searchParams.get('filter')==='blocked';
  });
  await history('filter-blocked').press('Enter');await filtered;
  await page.waitForFunction(()=>document.querySelector('#daily-history-filter-blocked')?.getAttribute('aria-pressed')==='true'&&
    document.querySelector('#daily-history-results')?.getAttribute('aria-busy')!=='true');
  await next.press('Enter');await expectRows(ids.slice(75,85));
  check('筛选后末页保留起始日，分页按钮反映最后一页',await next.isDisabled()&&!await previous.isDisabled()&&
    await row(88).isVisible()&&reads.at(-1).filter==='blocked'&&Number(reads.at(-1).page)===2);
  await query.press('ArrowDown');await settle();
  check('从查询框下移可进入第二页首行',await active()==='daily-history-row-'+ids[75]);
  for(let i=0;i<7;i++)await page.keyboard.press('ArrowDown');
  const focused=await active(),top=await results.evaluate(e=>e.scrollTop);
  await page.evaluate(async()=>{await loadOperations();render();});await settle();
  check('后台刷新保留正在阅读的历史行、滚动位置和第二页筛选',
    top>0&&focused==='daily-history-row-'+ids[82]&&await active()===focused&&
    Math.abs(await results.evaluate(e=>e.scrollTop)-top)<=1&&await selected(history('filter-blocked'))&&
    await query.inputValue()===text);
  await capture('archive-last');
  const readCount=reads.length;
  await page.keyboard.press('Enter');await ready(86);
  check('打开旧计划只将任务关键词带到明细，聚焦目标卡片并只显示匹配的一项',
    await active()==='daily-plan-'+days[86].id&&await at('[data-daily-item]').count()===1&&
    await at('[data-daily-search]').inputValue()===text&&await at('.daily-goal-preview mark').innerText()==='<收单>'&&
    !await at('[data-dispatch-plan],#daily-generate').count());
  await capture('archive-opened');
  await open.press('Enter');await expectRows(ids.slice(75,85));
  check('再次打开重新读取上次查询、日期、状态和页码，并标明当前计划',
    reads.length>readCount&&Number(reads.at(-1).page)===2&&await active()==='daily-history-query'&&
    await row(86).getAttribute('aria-current')==='date'&&await query.inputValue()===text&&
    await selected(history('filter-blocked'))&&await start.inputValue()===days[88].day&&await end.inputValue()===days[65].day);
  await capture('archive-return');
  await query.fill(days[86].day+' '+text);await expectRows([days[86].id]);
  await query.press('Enter');await dialog.waitFor({state:'hidden'});await ready(86);
  check('日期只是计划条件，按回车打开同日结果不会将日期带入任务搜索',
    await at('[data-daily-search]').inputValue()===text&&await at('[data-daily-item]').count()===1);
  await open.click();await expectRows([days[86].id]);await recent.press('Enter');await close();
  check('关闭后返回计划历史入口',await active()==='daily-history');
  await open.click();
  check('明确切回近期后重新打开时默认近期',await selected(recent));
  await query.fill(days[60].day);await expectRows([days[60].id]);await query.press('Enter');await ready(60);
  check('近期最早日期的上一份跨过空白日，仍能找到未加载的普通旧计划',await older.getAttribute('href')==='#/daily/'+days[62].id);
  await older.press('Enter');await ready(62);
  check('深链接计划的两个方向分别指向真实相邻日期',await newer.getAttribute('href')==='#/daily/'+days[60].id&&
    await older.getAttribute('href')==='#/daily/'+days[63].id);
  await newer.press('Enter');await ready(60);
  await history('failed').click();await row(69).click();await ready(69);
  check('早期中断按真实日期向前后查看，不跳过概览之外的计划',await newer.getAttribute('href')==='#/daily/'+days[66].id&&
    await older.getAttribute('href')==='#/daily/'+days[70].id);
  await open.click();await archive.click();await query.fill(days[100].day);await expectRows([days[100].id]);
  await row(100).click();await ready(100);
  check('最早的计划没有更早链接',await older.isDisabled()&&await newer.getAttribute('href')==='#/daily/'+days[99].id);
  await open.click();await expectRows([days[100].id]);
  await start.fill(days[88].day);await end.fill(days[62].day);await expectRows([]);
  await history('reset').click();
  await expectRows(ids.slice(0,12));
  check('点击清除条件同步清空已填写的起止日期与关键词，回到首页',
    !await start.inputValue()&&!await end.inputValue()&&!await query.inputValue()&&
    await selected(history('filter-all'))&&await previous.isDisabled()&&await active()==='daily-history-query');
  await start.fill(days[88].day);await end.fill(days[62].day);
  await query.fill('西仓 归档');await expectRows(ids.slice(60,72));
  check('归档后受阻的任务可以按当前智能体名称和受阻原因组合查找',
    (await counts()).all===25&&await row(62).locator('mark').innerText()==='西仓'&&
    (await row(62).textContent()).includes('当前名称：西仓复核员'));
  for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
    const height=width===1024?600:768;
    await sizes(width,theme,scale,height);
    await query.press('ArrowDown');await settle();
    const metrics=await dialog.evaluate(d=>{
      const list=d.querySelector('#daily-history-results'),focus=document.activeElement;
      const box=list.getBoundingClientRect(),r=focus.getBoundingClientRect();
      const mark=focus.querySelector('mark').getBoundingClientRect();
      const font=parseFloat(getComputedStyle(document.documentElement).fontSize);
      const clipped=[],hidden=[];
      for(const el of [d,list,...d.querySelectorAll('button,input,a,p,nav,.daily-history-tools,.dialog-foot')]){
        if(!el.checkVisibility())continue;
        if(el.clientWidth+1<el.scrollWidth)clipped.push([el.id||el.className,el.clientWidth,el.scrollWidth]);
        if(el.matches('button,input')){
          const rect=el.getBoundingClientRect();
          if(![rect.top+3,rect.bottom-3].every(y=>el.contains(document.elementFromPoint(rect.left+rect.width/2,y))))
            hidden.push(el.id||el.className);
        }
      }
      return {clipped,hidden,readingHeight:box.height,focus:focus.dataset.dailyDay,
        dates:[...d.querySelectorAll('input[type=date]')].map(input=>input.value),
        markVisible:mark.top>=box.top-1&&mark.bottom<=box.bottom+1,
        focusVisible:Math.min(r.bottom,box.bottom)-Math.max(r.top,box.top),
        font,readingFont:parseFloat(getComputedStyle(list.querySelector('p')).fontSize)/font};
    });
    geometry.push({width,height,theme,scale,...metrics});
    if(width===1024&&scale==='200%')await capture('archive-1024x600-'+theme);
    if(metrics.hidden.length||metrics.clipped.length||metrics.readingHeight<160||!metrics.markVisible)console.error(geometry.at(-1));
    check([width+'×'+height,theme,scale].join(' / ')+' 分页与筛选控件完整可见，历史行随字号放大且键盘焦点可读',
      metrics.focus===days[62].id&&!metrics.clipped.length&&!metrics.hidden.length&&metrics.readingHeight>=160&&
      same(metrics.dates,[days[88].day,days[62].day])&&metrics.markVisible&&metrics.focusVisible>=70&&
      metrics.font/16===parseInt(scale,10)/100&&metrics.readingFont>=.86);
  }
  await sizes(1280,'light','100%');await query.press('Enter');await ready(62);
  await page.evaluate(()=>navigate('workbench'));await page.waitForFunction(()=>!state.busy&&state.view==='workbench');
  await page.evaluate(()=>navigate('daily'));await ready();await open.click();
  check('离开每日任务后不再恢复上次查找条件',await selected(recent)&&!await query.inputValue());
  await close();
  check('核对、翻页和切换日期均未发送写请求，原配置、计划和运行数量保持不变',
    !writes.length&&same(before,await readState()));
  const address=new URL(page.url());
  address.searchParams.set('workspace_id',spaces.other);
  await page.goto(address.href);await ready(null,spaces.other);await open.click();await archive.click();
  await page.waitForFunction(()=>document.querySelector('#daily-history-filter-all span')?.textContent==='65'&&
    document.querySelectorAll('#daily-history-results a[data-daily-day]').length===12);
  check('新工作空间只包含自己的历史，即使同日在两个空间都有记录',
    (await counts()).all===65&&await rows.evaluateAll((links,ids)=>links.every(a=>!ids.includes(a.dataset.dailyDay)),ids));
  await query.fill('东仓');await expectRows([]);
  check('其他空间搜索不到原计划目标和智能体',!writes.length&&(await counts()).all===0&&!await rows.count());
});
