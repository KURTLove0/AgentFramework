/* Desktop keyboard paths using a real task in an isolated mock workspace. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('desktop-access',async({
  page,at,first,active,check,capture,sizes,settle,geometry,refreshChat
})=>{
  const key=value=>page.keyboard.press(value),focused=node=>node.evaluate(el=>el===document.activeElement);
  const nav=view=>at('[data-nav="'+view+'"]');
  const search=at('#registry-search'),side=at('#sidebar-toggle');
  const ready=async view=>{
    await page.waitForFunction(view=>state.connected&&!state.busy&&state.view===view&&!state.selected&&
      document.querySelector('[data-nav="'+view+'"][aria-current="page"]')&&
      !document.querySelector('#content .route-loading'),view);
    await settle();
  };
  const snapshot=()=>page.evaluate(()=>({
    view:state.view,hash:location.hash,inert:document.querySelector('.shell').inert,
    menu:document.documentElement.dataset.navOpen,focus:document.activeElement.id,
    label:document.activeElement.getAttribute('aria-label')
  }));
  const issues=[];
  const verify=async(label,condition)=>{
    if(condition)check(label,true);
    else{
      const info=await snapshot();
      issues.push({label,info});console.error(label,info);
      await capture('desktop-issue-'+issues.length);
    }
  };
  const keyboard=await at('[data-action="command"]').getAttribute('aria-keyshortcuts');
  const shortcut=keyboard.startsWith('Meta')?'Meta+k':'Control+k';
  const task=()=>page.evaluate(async id=>{
    const {conversation:c}=await api('/api/tasks/'+id);
    return {revision:c.revision,turns:c.turns.map(t=>[t.number,t.run_id,t.status,t.content,t.reply,t.event_seq])};
  },first);
  const before=await task(),writes=[];
  page.on('request',r=>{if(!['GET','HEAD'].includes(r.method()))writes.push(new URL(r.url()).pathname);});

  await sizes(920,'light','100%',700);
  await side.press('Enter');
  await key(shortcut);await at('#command-input').waitFor();
  await at('#command-input').fill('能力与标准');
  await page.waitForFunction(()=>state.commandSelectedKey==='command:nav:registry'&&
    Object.values(state.commandSession.sources).every(s=>!s.pending));
  await key('Enter');await ready('registry');await search.waitFor();
  await verify('窄窗口从导航打开命令跳转，收起导航并恢复正文键盘交互',
    await page.evaluate(()=>!document.querySelector('.shell').inert&&document.documentElement.dataset.navOpen==='false'));
  if((await snapshot()).inert)await key('Escape');
  await side.press('Enter');await key('?');await at('#help-search').waitFor();
  await at('#help-search').fill('查找知识库资料');await key('Enter');
  await at('.help-located [data-help-link]').press('Enter');await ready('library');
  await verify('窄窗口从导航打开指南并跨页定位，不遗留遮罩或锁定正文',
    await page.evaluate(()=>!document.querySelector('.shell').inert&&document.documentElement.dataset.navOpen==='false'));
  if((await snapshot()).inert)await key('Escape');

  await sizes(1280,'light','100%',800);
  await nav('library').focus();await key('ArrowDown');
  check('方向键从知识库移动到能力与标准，只移动焦点不提前跳转',
    await focused(nav('registry'))&&(await snapshot()).view==='library');
  await key('Enter');await ready('registry');await search.waitFor();
  await page.reload();await ready('registry');await search.waitFor();
  const location=page.url(),history=await page.evaluate(()=>window.history.length);
  await key('Tab');await settle();
  check('页面首个 Tab 可见跳至主要内容链接',await focused(at('a.skip'))&&await at('a.skip').evaluate(el=>{
    const r=el.getBoundingClientRect();
    return r.left>=0&&r.top>=0&&r.bottom<=innerHeight&&el.contains(document.elementFromPoint(r.left+5,r.top+5));
  }));
  await key('Enter');await settle();
  check('跳至主要内容聚焦当前页，地址与浏览器历史保持原样',
    await active()==='content'&&page.url()===location&&await page.evaluate(()=>window.history.length)===history);
  await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));await settle();
  await nav('registry').press('Enter');await settle();
  await verify('键盘重新选择当前侧栏页面，回到当前标题并且不增加浏览历史',
    await active()==='content'&&page.url()===location&&await page.evaluate(()=>window.history.length)===history&&
    await at('#content h1').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));

  const reset=at('#registry-reset'),entries=at('[data-registry-entry]'),result=at('#registry-results-count');
  const kind=k=>at('#registry-kind-'+k),pressed=async k=>await kind(k).getAttribute('aria-pressed')==='true';
  const keys=()=>entries.evaluateAll(nodes=>nodes.map(el=>el.dataset.registryEntry));
  const all=await keys(),ref='report.draft.create',type='WRITE';
  const target=all.find(k=>k.startsWith(type+':'+ref+'@'));
  assert(target,'应包含创建评估草稿的真实能力约定');
  const write=at('[data-registry-entry="'+target+'"]'),summary=write.locator('summary'),full=write.locator('pre');
  const canSee=control=>control.evaluate(el=>{
    const r=el.getBoundingClientRect(),hit=(x,y)=>el.contains(document.elementFromPoint(x,y));
    return r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1&&
      hit(r.left+r.width/2,r.top+3)&&hit(r.left+r.width/2,r.bottom-3)&&el.scrollWidth<=el.clientWidth+2;
  });
  check('目录唯一主标题与当前路由一致，结果可播报，三类条目都有稳定标识',
    await at('main h1').count()===1&&await at('main h1').innerText()==='能力与标准'&&
    (await page.title()).startsWith('能力与标准')&&await search.getAttribute('aria-describedby')==='registry-results-count'&&
    await result.getAttribute('role')==='status'&&await result.getAttribute('aria-live')==='polite'&&
    new Set(all).size===all.length&&['READ','WRITE','STANDARD'].every(k=>all.some(v=>v.startsWith(k+':'))));
  await search.fill('草稿 REPORT.DRAFT');await settle();
  check('混合中文和大写标识的多词搜索定位唯一业务操作，搜索框保持焦点',
    same(await keys(),[target])&&await focused(search)&&(await result.innerText()).includes('找到 1 项'));
  await key('Tab');check('从搜索框按 Tab 到清除筛选',await focused(reset));
  await key('Tab');await key('Tab');
  check('类型按键以目录次序停靠，未确认时不会应用',await focused(kind('READ'))&&await pressed('all'));
  await key('Space');await settle();
  check('空分类保留输入和当前按键焦点，可切换到相关分类',
    await pressed('READ')&&await focused(kind('READ'))&&!await entries.count()&&
    (await at('#registry-catalog .empty').innerText()).includes('没有匹配'));
  await key('Tab');await key('Enter');await settle();
  check('回车切换业务操作，只保留原查询匹配的约定',
    await pressed(type)&&await focused(kind(type))&&same(await keys(),[target]));
  await key('Tab');await key('Tab');
  check('能力摘要具有可分辨名称和原标识',await focused(summary)&&(await summary.textContent()).includes('创建评估草稿')&&
    (await summary.textContent()).includes(ref));
  await key('Enter');await full.waitFor();await key('Tab');await settle();
  const contract=JSON.parse(await full.innerText());
  check('键盘展开并进入完整约定，正文与已加载的定义逐字段一致',
    await focused(full)&&await full.getAttribute('role')==='region'&&(await full.getAttribute('aria-label')).includes('完整约定')&&
    await page.evaluate(contract=>Object.values(state.meta.capability_contracts).some(entry=>
      entry.ref===contract.ref&&JSON.stringify(entry)===JSON.stringify(contract)),contract));
  const position=()=>full.evaluate(el=>({top:el.scrollTop,space:el.scrollHeight-el.clientHeight,view:scrollY}));
  await key('End');
  // End can produce a penultimate scroll event one pixel before the bottom.
  // Record the real endpoint and compare it exactly across a DOM replacement.
  await page.waitForFunction(()=>{const pre=document.querySelector('[data-registry-entry][open] pre');
    return pre&&pre.scrollTop>0&&pre.scrollTop===pre.scrollHeight-pre.clientHeight;});
  const readAt=await position();
  const readingNode=await full.elementHandle();
  await refreshChat();
  const later=await position();
  const refreshed=await readingNode.evaluate(el=>!el.isConnected);
  const reading={readAt,later,refreshed,focused:await focused(full),activeKind:await pressed(type)};
  console.log('Contract reading',JSON.stringify(reading));
  geometry.push({stage:'reading',...reading});
  check('用户在长约定末尾阅读时后台刷新，展开、键盘焦点和内外滚动位置都保留',
    refreshed&&reading.focused&&readAt.top===readAt.space&&later.top===readAt.top&&later.top===later.space&&
    Math.abs(later.view-readAt.view)<=2&&reading.activeKind);
  await capture('desktop-contract-reading');
  await search.focus();
  await search.evaluate(el=>el.setSelectionRange(3,9,'backward'));
  await refreshChat();
  check('刷新后搜索仍可继续编辑，原文、选区及选取方向保留',
    await focused(search)&&await search.evaluate(el=>el.value==='草稿 REPORT.DRAFT'&&
      el.selectionStart===3&&el.selectionEnd===9&&el.selectionDirection==='backward'));
  await reset.press('Enter');await settle();
  check('清除筛选返回输入框，恢复全部能力与标准，并保留展开内容',
    await focused(search)&&!await search.inputValue()&&await pressed('all')&&same(await keys(),all)&&
    await full.isVisible()&&(await position()).top>0);
  await kind('STANDARD').press('Space');await settle();
  const standards=all.filter(k=>k.startsWith('STANDARD:'));
  check('结果标准仅显示标准内容和对应验收项',await pressed('STANDARD')&&same(await keys(),standards)&&
    await at('.registry-checks').count()>0);
  await key('Tab');await key('Enter');await key('Tab');await settle();
  const standard=entries.first().locator('pre');
  check('标准约定可独立键盘展开阅读',await focused(standard)&&JSON.parse(await standard.innerText()).ref===standards[0].slice(9));
  await reset.press('Enter');await search.fill('<img id=desktop-access src=x>');await settle();
  check('无匹配时保留原文，不执行标签，回车可清除并继续查找',
    !await entries.count()&&!await at('#desktop-access').count()&&await reset.isEnabled());
  await reset.press('Enter');await settle();

  const scenarios=[[1440,900,'light','100%'],[1280,720,'dark','100%'],[1024,600,'light','200%'],[1024,600,'dark','200%']];
  for(const [width,height,theme,scale] of scenarios){
    await sizes(width,theme,scale,height);
    const sizesFor=await page.evaluate(()=>{
      const selectors=['main h1','.registry-group h2','.registry-purpose','.registry-reference','.registry-group .field-help',
        '#registry-results-count','#registry-search','.registry-entry summary','[data-registry-entry][open] pre','#updated'];
      const sizes=selectors.map(selector=>{
        const el=document.querySelector(selector),style=getComputedStyle(el);
        return [parseFloat(style.fontSize),parseFloat(style.lineHeight),el.scrollWidth-el.clientWidth];
      });
      return {sizes,width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth,theme:document.documentElement.dataset.theme};
    });
    const tag=width+'-'+theme+'-'+scale.slice(0,-1);
    const fonts=sizesFor.sizes.map(r=>r[0]),ratio=scale==='200%'?2:1;
    geometry.push({stage:'registry',...sizesFor,scale,height});
    await capture('desktop-registry-'+tag);
    if(sizesFor.sizes.some(r=>r[2]>2)||fonts.some((size,i)=>size<[26,18,16,12,13,13,14,13,12,12][i]*ratio))
      console.error(tag,sizesFor);
    await verify(tag+' 标题、正文、说明、编号及同步时间按角色随字号放大',
      sizesFor.width===width&&sizesFor.theme===theme&&sizesFor.overflow<2&&
      sizesFor.sizes.every(([size,line,delta],i)=>size>=[26,18,16,12,13,13,14,13,12,12][i]*ratio&&line>=size*1.2&&delta<=2)&&
      fonts[0]>fonts[1]&&fonts[1]>fonts[2]&&fonts[2]>fonts[3]);
    await search.focus();await settle();
    let visible=await canSee(search);
    for(const k of ['all','READ','WRITE','STANDARD']){
      await key('Tab');await settle();
      visible=visible&&await focused(kind(k))&&await canSee(kind(k));
    }
    await verify(tag+' 搜索和每个类型按键均可通过 Tab 看清并操作',visible);
    await summary.focus();await key('Tab');await settle();
    await verify(tag+' 长约定可聚焦且没有横向溢出',await focused(full)&&await canSee(full)&&
      await full.evaluate(el=>el.clientHeight>100&&el.scrollHeight>el.clientHeight));
    await capture('desktop-contract-'+tag);
  }

  await nav('runs').press('Enter');await ready('runs');
  const row=at('tr[data-run="'+first+'"]'),expander=row.locator('.run-row-info summary');
  await expander.waitFor();
  for(const [width,height,theme,scale] of [scenarios[0],scenarios.at(-1)]){
    await sizes(width,theme,scale,height);
    const tag=width+'-'+theme+'-'+scale.slice(0,-1);
    const time=row.locator('.run-updated-time:visible');
    await time.scrollIntoViewIfNeeded();await settle();
    const stamped=await page.evaluate(id=>{
      const run=state.runs.find(r=>r.run_id===id),date=new Date((run.updated_at||run.created_at)*1000);
      const options={month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'};
      return [date.toLocaleString('zh-CN',options),date.toLocaleString('zh-CN',{...options,year:'numeric',second:'2-digit'})];
    },first);
    const ratio=scale==='200%'?2:1;
    await verify(tag+' 任务更新时间按本地时间显示，宽窄布局只出现一个可见时间',
      await time.count()===1&&await time.innerText()===stamped[0]&&await time.evaluate((el,ratio)=>
        parseFloat(getComputedStyle(el).fontSize)>=13*ratio&&el.scrollWidth<=el.clientWidth+2,ratio));
    await expander.press('Enter');await settle();
    const fullTime=row.locator('.run-row-facts div').filter({hasText:'最近更新'}).locator('dd');
    await fullTime.scrollIntoViewIfNeeded();await settle();
    check(tag+' 展开任务信息可查完整年份、日期和秒，未打开对话',
      await fullTime.innerText()===stamped[1]&&await fullTime.isVisible()&&(await snapshot()).hash==='#/runs');
    await capture('desktop-time-'+tag);
    await expander.press('Enter');await settle();
  }
  assert.deepEqual(issues,[]);
  check('桌面导航未写入任务或其他业务数据',!writes.length&&same(before,await task()));
});
