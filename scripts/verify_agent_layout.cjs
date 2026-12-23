/* Same mock workspace, filters, deep links and task entry in both directory views. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('agent-layout',async({page,at,check,settle,active,sizes,capture,geometry})=>{
 const ready=async()=>{
  await page.waitForFunction(()=>state.view==='agents'&&!state.selected&&!state.busy&&!!document.querySelector('#agent-directory-results'));
  await settle();
 };
 const list=at('#agent-layout-list'),grid=at('#agent-layout-grid'),search=at('#agent-search');
 const rows=at('.agent-directory-row'),tiles=at('.agent-tile');
 const ids=()=>rows.evaluateAll(items=>items.map(item=>item.id));
 const portraits=()=>rows.evaluateAll(items=>Object.fromEntries(items.map(item=>[item.id,item.querySelector('.agent-avatar path')?.getAttribute('d')])));
 await page.evaluate(async()=>{
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const domain=await api('/api/agent-domains',{name:'项目交付',description:'交付资料与执行计划',work_method:'整理输入，列出后续工作。'});
  const examples=[
   ['项目周报','按团队汇总进度、交付风险和下一周的行动计划。'],
   ['知识库校对','检查交付材料中的术语和各章节的出处。'],
   ['会议纪要','从会议记录提取重要决定和负责人。'],
   ['周报归档','保留原有周报结构和历史任务。'],
   ['海外项目交付与风险核对 <Q4> ReviewPlanForTheNextQuarter','说明第一阶段的目标及负责人，逐项核对交付的时间、里程碑和下一步安排。']
  ];
  for(const [name,description] of examples){
   const a=await api('/api/agents',{name,description,runtime:'mock',model:'',options:{},definition,
    prompt:'列出结论和需补充的材料。',skills:[],mcp_servers:[],revision:0,
    processing_domain_id:domain.id,processing_domain_revision:domain.revision});
   if(name==='周报归档')await api('/api/agents/'+a.id+'/archive',{revision:a.revision,archived:true});
  }
  navigate('agents');
 });
 await ready();
 check('默认显示列表和全部六个智能体',await list.getAttribute('aria-pressed')==='true'&&await rows.count()===6&&await at('.agent-directory-table').isVisible());
 const originals=await portraits();
 check('同领域的智能体使用可区分的本地头像',new Set(Object.values(originals)).size>1&&Object.values(originals).every(Boolean));
 await search.fill('周报');
 await at('#agent-sort').selectOption('name',{force:true});
 const matches=await ids();
 await list.press('ArrowRight');
 check('方向键只移动焦点，未切换布局',await active()==='agent-layout-grid'&&await list.getAttribute('aria-pressed')==='true');
 await page.keyboard.press('Space');await settle();
 check('空格切换到网格并保留原有搜索、排序和焦点',await active()==='agent-layout-grid'&&
  await grid.getAttribute('aria-pressed')==='true'&&await search.inputValue()==='周报'&&await tiles.count()===2&&
  await at('#agent-sort').inputValue()==='name'&&matches.join(',')===(await ids()).join(',')&&!await at('.agent-directory-table').count());
 const archived=tiles.filter({has:at('.is-archived')});
 check('已归档智能体保留详情入口且无法开始任务',await archived.count()===1&&
  await archived.locator('.agent-row-inspect').isVisible()&&!await archived.locator('[data-agent-new-task]').count());
 await page.reload();await ready();
 check('刷新恢复网格和搜索条件',await grid.getAttribute('aria-pressed')==='true'&&await tiles.count()===2&&await search.inputValue()==='周报');
 await at('#agent-scope-available').click();
 const inspect=at('.agent-tile .agent-row-inspect'),inspectId=await inspect.getAttribute('id');
 const portrait=originals[await rows.getAttribute('id')];
 await inspect.press('Enter');
 check('打开详情时头像与列表一致',await at('.agent-detail-identity>.agent-avatar path').getAttribute('d')===portrait);
 await at('#agent-back-to-list').click();await ready();
 check('查看详情后返回同一张卡片和相同筛选范围',await active()===inspectId&&await tiles.count()===1&&await search.inputValue()==='周报');
 const task=at('.agent-tile [data-agent-new-task]'),taskId=await task.getAttribute('id'),agent=await task.getAttribute('data-agent-new-task');
 await task.press('Enter');await at('#create-dialog[open]').waitFor();
 check('从卡片创建任务使用所选智能体',await at('#task-agent').inputValue()===agent);
 await page.evaluate(()=>render());
 await at('#create-dialog .dialog-head [data-close]').click();
 await page.waitForFunction(id=>document.activeElement.id===id,taskId);
 check('目录重绘后关闭任务窗口仍聚焦到原卡片',await active()===taskId);
 await search.fill('没有结果的筛选');
 await list.click();await grid.click();
 check('没有匹配项时切换视图仍保留恢复入口',await at('.agent-directory-empty').isVisible()&&!await rows.count());
 await at('[data-action="clear-agent-filter"]').click();await settle();
 check('恢复完整目录并安全显示名称中的标记',await tiles.count()===6&&await tiles.filter({hasText:'<Q4>'}).count()===1&&!await tiles.locator('q4').count());
 check('网格刷新和筛选后仍按智能体 ID 显示相同头像',Object.entries(await portraits()).every(([id,path])=>originals[id]===path));
 await search.blur();await page.mouse.move(1,1);
 for(const [width,theme,scale] of [[1024,'light','100%'],[1024,'dark','200%'],[1280,'dark','100%'],[1440,'light','100%'],[1920,'light','200%']]){
  await sizes(width,theme,scale,900);await page.evaluate(()=>document.fonts.ready);
  const metrics=await page.evaluate(()=>{
   const box=el=>el.getBoundingClientRect();
   const controls=[...document.querySelectorAll('.agent-directory-surface :is(button,a)')].filter(el=>el.getClientRects().length);
   const cards=[...document.querySelectorAll('.agent-tile')];
   return {
    columns:cards.filter(el=>box(el).top===box(cards[0]).top).length,
    inside:controls.every(el=>box(el).left>=-1&&box(el).right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1),
    overflow:Math.max(...[document.documentElement,...cards].map(el=>el.scrollWidth-el.clientWidth)),
    complete:cards.every(el=>el.querySelector('.agent-status')&&el.querySelector('.agent-row-domain')&&el.querySelector('.agent-row-runtime'))
   };
  });
  geometry.push({width,theme,scale,...metrics});
  check([width,theme,scale].join(' / ')+' 网格根据可用宽度换列，文字和操作完整',
   metrics.inside&&metrics.overflow<=1&&metrics.complete&&metrics.columns>=(scale==='100%'?2:1));
  await capture('grid-'+width+'-'+theme);
 }
 await list.press('Enter');await page.reload();await ready();
 check('切回列表后保存布局偏好',await list.getAttribute('aria-pressed')==='true'&&await at('.agent-directory-table').isVisible());
}).catch(error=>{console.error(error);process.exitCode=1;});
