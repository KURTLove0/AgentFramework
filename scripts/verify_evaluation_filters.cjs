/* Exercise evaluation browsing and empty results with a disposable mock task. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('evaluation-filters',async({page,at,check,settle,sizes,active,capture,geometry})=>{
 const agent=await page.evaluate(async()=>{
  const id=state.detail.run.snapshot.agent_profile.id;
  await api('/api/agent-evaluations/evaluate',{});
  navigate('evaluations');
  return id;
 });
 const ready=async total=>{
  await page.waitForFunction(n=>state.view==='evaluations'&&!state.busy&&!state.evaluationHistory?.pending&&
   state.evaluationHistory?.data?.filtered_total===n&&!!state.evaluationAlertList?.data,total);
  await settle();
 };
 await ready(1);
 const writes=[];
 page.on('request',request=>{if(request.method()==='POST')writes.push(request.url());});
 const query=at('#evaluation-history-search'),reset=at('#evaluation-history-reset'),open=at('#evaluation-alert-filter-open');
 await at('#evaluation-agent-filter-picker').press('Enter');
 const agentSearch=page.getByRole('combobox',{name:'搜索评测对象'});
 await agentSearch.fill('交付跟进');await agentSearch.press('Enter');
 await page.waitForFunction(id=>state.evaluationHistory.data?.agent_id===id,agent);await ready(1);
 check('键盘搜索智能体后提醒和明细范围同步',await page.evaluate(id=>state.evaluationAlertList.agent===id&&state.selected===id,agent));
 check('单页不显示无效分页，离线演示保留明细且不画计分图',
  !await at('.evaluation-history-pager,.evaluation-alert-pager,.evaluation-score-track').count()&&
  (await at('#evaluation-jump-score small').innerText()).includes('0 次计分')&&
  (await at('#evaluation-jump-history small').innerText()).includes('1 条匹配')&&
  (await at('.evaluation-score').innerText()).includes('离线不计分'));
 await at('#evaluation-jump-alert').press('End');
 check('导航快捷键只移动焦点',await active()==='evaluation-jump-history');
 await page.keyboard.press('Enter');
 check('回车定位明细标题',await active()==='evaluation-history-title');
 await at('#evaluation-history-return').focus();await page.evaluate(()=>render());await settle();
 check('重绘保留返回导航的焦点',await active()==='evaluation-history-return');
 await open.press('ArrowRight');
 check('分段控件移动焦点时不更改提醒状态',await active()==='evaluation-alert-filter-acknowledged'&&await open.getAttribute('aria-pressed')==='true');
 await page.keyboard.press('Space');
 await page.waitForFunction(()=>state.evaluationAlertList.data?.status==='acknowledged');
 check('切换提醒状态后焦点、选中状态、导航计数一致',await active()==='evaluation-alert-filter-acknowledged'&&
  await at('#evaluation-alert-filter-acknowledged').getAttribute('aria-pressed')==='true'&&
  (await at('#evaluation-jump-alert small').innerText()).includes('0 条已确认'));
 await query.fill('没有匹配的任务');await ready(0);
 await at('#evaluation-history-verdict').selectOption('FAIL',{force:true});await ready(0);
 await at('[data-evaluation-history="all-time"]').press('Enter');await ready(0);
 check('扩展到全部历史时保留关键词和结论',await query.inputValue()==='没有匹配的任务'&&
  await at('#evaluation-history-verdict').inputValue()==='FAIL'&&await at('#evaluation-history-period').inputValue()==='all');
 await reset.press('Enter');await ready(1);
 check('重置历史筛选时保留评测对象和提醒状态，焦点回到搜索框',
  await at('#evaluation-agent-filter').inputValue()===agent&&await query.inputValue()===''&&
  await at('#evaluation-history-period').inputValue()==='window'&&await at('#evaluation-history-verdict').inputValue()==='all'&&
  await open.getAttribute('aria-pressed')==='false'&&await active()==='evaluation-history-search'&&!await reset.count());
 await query.fill('取消等待中的搜索');await reset.press('Enter');await ready(1);
 check('重置不会被尚未发出的旧搜索覆盖',await page.evaluate(()=>!state.evaluationHistory.timer&&state.evaluationHistory.data.search===''));
 for(const [width,theme,scale] of [[390,'dark','100%'],[1024,'light','200%'],[1280,'dark','100%'],[1920,'light','200%']]){
  await sizes(width,theme,scale);
  const result=await page.evaluate(()=>{
   const box=e=>e.getBoundingClientRect();
   const buttons=Array.from(document.querySelectorAll('#evaluation-section-navigation button,.evaluation-alert-filters button'));
   const panels=Array.from(document.querySelectorAll('.evaluation-overview,.evaluation-alert-filters,.evaluation-history-filters,.evaluation-grid'));
   return {
    minHeight:Math.min(...buttons.map(e=>box(e).height)),
    clipped:buttons.some(e=>box(e).left<0||box(e).right>innerWidth+1),
    overflow:Math.max(...panels.map(e=>e.scrollWidth-e.clientWidth))
   };
  });
  geometry.push({width,theme,scale,...result});
  check(width+' '+theme+' '+scale+' 导航与筛选完整可操作',result.minHeight>=44&&!result.clipped&&result.overflow<=1);
  await capture('evaluation-'+width);
 }
 check('浏览和筛选不提交业务写入',!writes.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
