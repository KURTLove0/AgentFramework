'use strict';
let evaluationRecordState=null,evaluationRecordRequest=0;
// Daily planning and evidence-based Agent evaluation share the current workspace.
async function loadOperationStatus(signal){
 const workspace=state.workspaceId,scope=runTextScope(),version=state.attentionInbox?.reminderVersion;
 const data=await api('/api/operation-status',undefined,15000,true,{workspace,requireSession:true,signal});
 if(signal?.aborted||scope!==runTextScope())return;
 if(version!==state.attentionInbox?.reminderVersion&&state.attentionInbox?.scope===scope&&state.attentionInbox.reminderCount!=null)
  data.due_reminder_count=state.attentionInbox.reminderCount;
 state.operationStatus=data;
}
async function loadOperations({force=false,signal}={}){
 const workspace=state.workspaceId,view=state.view,selected=state.selected,route=state.routeVersion,scope=operationSettingsScope(),request=(state.operationsRequest||0)+1;state.operationsRequest=request;
 const [data,agents]=await Promise.all([
  view==='daily'?api('/api/workspace-schedule',undefined,15000,true,{workspace,requireSession:true,signal}):loadEvaluationHistory({background:!force,signal}),
  api('/api/agents?view=catalog',undefined,15000,true,{workspace,signal}),
  view==='evaluations'?loadEvaluationAlerts({background:!force,signal}):null
 ]);
 if(signal?.aborted)return;
 if(view==='daily'&&selected&&!data.plans.some(plan=>plan.id===selected)){
  try{const plan=await api('/api/daily-plans/'+encodeURIComponent(selected)+'?adjacent=1',undefined,15000,true,{workspace,requireSession:true,signal});data.plans=[plan,...data.plans];}
  catch(error){data.selected_plan_error=pageReadMessage(error);}
 }
 if(workspace!==state.workspaceId||view!==state.view||request!==state.operationsRequest||route!==state.routeVersion||scope!==operationSettingsScope()||selected!==state.selected)return;
 state.agents=agents.agents;
 if(state.view==='daily')state.dailyOperations=data;
}
function dailyPlanNavigation(){
 const scope=operationSettingsScope();
 if(state.dailyPlanNavigation?.scope!==scope)state.dailyPlanNavigation={scope,plans:new Map(),returnFocus:null};
 return state.dailyPlanNavigation;
}
function dailyPlanView(id){
 const navigation=dailyPlanNavigation();
 if(!navigation.plans.has(id))navigation.plans.set(id,{query:'',status:'all',expanded:new Set(),pendingQuery:'',pendingOffset:0});
 return navigation.plans.get(id);
}
function captureDailyPlanDetails(){
 // Snapshot native disclosure state before a redraw; filtered-out rows retain theirs.
 const navigation=dailyPlanNavigation();
 for(const card of document.querySelectorAll?.('[data-daily-plan]')||[]){
  if(card.dataset.dailyScope!==navigation.scope)continue;
  const view=dailyPlanView(card.dataset.dailyPlan);
  for(const detail of card.querySelectorAll('details[data-daily-detail]')){const key=detail.dataset.dailyDetail;if(detail.open)view.expanded.add(key);else view.expanded.delete(key);}
 }
}
function dailyItemLabels({current,stale,request}){
 const ready=request==='FAILED'?'待重试':request==='PENDING'?'待派发':!current||stale?'未派发':'可派发';
 return {all:'全部',READY:ready,BLOCKED:'受阻',DISPATCHED:'已派发',SKIPPED:'复用待办'};
}
function dailyItemText(item){
 return [item.task.goal,item.agent_name,dailyItemAgentName(item),item.reason].join(' ').toLocaleLowerCase();
}
function dailyTextMatches(text,tokens){
 return tokens.every(token=>text.includes(token));
}
function dailyTokens(value){return value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);}
function dailyPlanMatches(item,view){
 return (view.status==='all'||item.status===view.status)&&(!view.query||dailyTextMatches(dailyItemText(item),dailyTokens(view.query)));
}
function dailyItemAgentName(item){if(item.agent_name!==item.task.agent_id)return item.agent_name;const current=(state.agents||[]).find(a=>a.id===item.task.agent_id);return current?.name?'当前名称：'+current.name:item.agent_name;}
function dailyPlanControl(plan,kind,item=''){return 'daily-'+kind+'-'+plan+(item?'-'+item:'');}
function dailyPlanReturnFocus(run){
 const navigation=dailyPlanNavigation(),back=navigation.returnFocus;
 if(!back||back.run!==run||back.route!==location.hash)return null;
 navigation.returnFocus=null;
 if(back.progress)navigation.progressReturn={...back.progress,route:state.routeVersion};
 state.dailyPlanReturnRoute=state.routeVersion;state.routePosition={top:back.top};
 return back.control;
}
function dailyGoalContent(plan,item,agent){
 const original=String(item.task.goal||''),view=dailyPlanView(plan.id),savedName=item.agent_name;
 const term=dailyTokens(view.query).find(token=>original.toLocaleLowerCase().includes(token));
 const preview=term?commandMatch(original,term)?.html:null;
 const repeat=item.task.weekdays?.length<7?' · '+dailyRepeatLabel(item.task.weekdays):'';
 const mode=item.task.execution_mode==='conversation'?'按目标执行':item.task.grant?'已授予草稿创建权限':'业务写入需逐项授权';
 const id=kind=>esc(dailyPlanControl(plan.id,kind,item.id));
 return `<strong class="daily-goal-preview">${preview||esc(original)}</strong>
  <div class="daily-item-meta">
   <p class="daily-agent-preview field-help">${esc(agent)}</p>
   <p class="field-help">固定 v${esc(item.task.agent_revision)}${repeat} · ${mode}</p>
  </div>
  <details class="daily-goal-detail" data-key="${id('goal')}" data-daily-detail="${esc(item.id)}" ${view.expanded.has(item.id)?'open':''}>
   <summary id="${id('goal')}">完整目标与智能体</summary>
   <p class="daily-goal-copy daily-reading" id="${id('reading')}" tabindex="0" role="region" aria-label="完整任务目标">${esc(original)}</p>
   <p class="daily-reading" id="${id('agent-reading')}" tabindex="0" role="region" aria-label="完整智能体名称">${esc(agent)}</p>
   ${savedName&&savedName!==agent?`<p class="daily-reading" id="${id('saved-reading')}" tabindex="0" role="region" aria-label="计划记录的智能体标识">${esc(savedName)}</p>`:''}
  </details>`;
}
function dailyItemCard(plan,item,index,labels){
 const run=item.run_id||item.existing_run_id,agentName=dailyItemAgentName(item);
 const number=/^daily-task-(\d+)$/.exec(item.id)?.[1]||index+1;
 const status=item.run_id?statusPill(plan.auto_start&&plan.dispatch?.state==='PENDING'&&(item.run_status||'CREATED')==='CREATED'?'QUEUED':item.run_status||'CREATED'):'<span class="pill '+(item.status==='BLOCKED'?'warn':'')+'">'+esc(labels[item.status]||item.status)+'</span>';
 const repair=item.status==='BLOCKED'?dailyRepairButton(plan,item):'';
 const link=run?`<a id="${esc(dailyPlanControl(plan.id,'link',item.id))}" data-daily-run="${esc(run)}" class="button secondary" href="#/workbench/${encodeURIComponent(run)}">${item.run_id?'查看任务':'处理原任务'}</a>`:'';
 return `<section class="operations-item daily-plan-item" data-daily-item="${esc(item.id)}">
  <header class="daily-item-heading">
   <p class="daily-item-number">任务 ${number}</p>
   ${item.run_id?'<span class="daily-first-status">首轮 '+status+'</span>':status}
  </header>
  <div class="daily-item-main">
   ${dailyGoalContent(plan,item,agentName)}
   ${item.reason?`<p class="operations-reason" id="${esc(dailyPlanControl(plan.id,'reason',item.id))}" tabindex="-1">${item.existing_run_id?'当时的原因 · ':''}${esc(item.reason)}</p>`:''}
  </div>
  ${repair||link?'<div class="daily-item-actions">'+repair+link+'</div>':''}
 </section>`;
}
function captureDailyReading(){const selection=document.getSelection();return $$('.daily-reading,.daily-plan .operations-reason[id]').filter(e=>e.checkVisibility()).map(e=>({id:e.id,text:e.textContent,top:e.scrollTop,left:e.scrollLeft,selection:!$('dialog[open]')&&selection&&!selection.isCollapsed&&selection.anchorNode===e.firstChild&&selection.focusNode===e.firstChild?[selection.anchorOffset,selection.focusOffset]:null}));}
function restoreDailyReading(saved){for(const item of saved||[]){const e=document.getElementById(item.id);if(!e?.checkVisibility()||e.textContent!==item.text)continue;const selection=document.getSelection();if(item.selection&&!$('dialog[open]')&&selection?.isCollapsed){const top=scrollY;selection.setBaseAndExtent(e.firstChild,item.selection[0],e.firstChild,item.selection[1]);window.scrollTo({top,behavior:'instant'});}e.scrollTop=item.top;e.scrollLeft=item.left;}}
function dailyPlanItems(plan,{counts},labels){
 if(!plan.items.length)return dailyNoTemplates(plan);
 const view=dailyPlanView(plan.id),tokens=dailyTokens(view.query);
 const hits=plan.items.map((item,index)=>({item,index})).filter(({item})=>!tokens.length||dailyTextMatches(dailyItemText(item),tokens));
 const matches=hits.filter(({item})=>view.status==='all'||item.status===view.status);
 const filtered=!!view.query||view.status!=='all',control=(kind,item)=>esc(dailyPlanControl(plan.id,kind,item));
 const filters=Object.entries(labels).map(([value,label])=>{
  const count=value==='all'?hits.length:hits.filter(({item})=>item.status===value).length;
  return `<button type="button" id="${control('filter',value)}" class="daily-count" aria-pressed="${view.status===value}" data-daily-filter="${value}">${label} <span>${count}</span></button>`;
 });
 const clear=filtered?`<button type="button" class="text-button" id="${control('clear')}" data-daily-clear>清除条件</button>`:'';
 const relax=tokens.length&&view.status!=='all'?(hits.length?'status':counts[view.status]?'query':''):'';
 const suggestion=relax==='status'?'保留关键词，查看全部状态':relax==='query'?'清空关键词，保留状态':'查看全部任务';
 const empty=`<div class="daily-plan-empty"><h3>没有符合条件的任务</h3><button type="button" class="button secondary" data-daily-clear="${relax}" id="${control('clear-empty')}">${suggestion}</button></div>`;
 return `<div class="daily-plan-tools">
   <label class="filter-input">${icon('search')}<input type="search" aria-label="查找计划内任务" id="${control('search')}" data-daily-search="${esc(plan.id)}" maxlength="2000" placeholder="搜索目标、智能体或受阻原因" value="${esc(view.query)}"></label>
   <div class="daily-plan-match"><p role="status">显示 ${matches.length} / ${plan.items.length} 项</p>
    ${tokens.length&&matches.length?`<button type="button" class="text-button" id="${control('locate')}" data-daily-locate="${esc(plan.id)}" aria-haspopup="dialog">定位原文</button>`:''}${clear}
   </div>
   <div class="daily-plan-filters" role="group" aria-label="条目状态" data-action-group>${filters.join('')}</div>
  </div>
  <div class="operations-items">${matches.length?matches.map(({item,index})=>dailyItemCard(plan,item,index,labels)).join(''):empty}</div>`;
}
function changeDailyPlanQuery(target){
 if(target.matches?.('[data-daily-pending-search]')){
  const view=dailyPlanView(target.dataset.dailyPendingSearch);
  view.pendingQuery=target.value;view.pendingOffset=0;
  updateDailyPending(target);return;
 }
 if(!target.matches?.('[data-daily-search]'))return;
 const view=dailyPlanView(target.dataset.dailySearch);
 if(view.query!==target.value){view.query=target.value;render();}
}
document.addEventListener('input',event=>{if(!event.isComposing)changeDailyPlanQuery(event.target);});
document.addEventListener('compositionend',event=>changeDailyPlanQuery(event.target));
document.addEventListener('click',event=>{
 const card=event.target.closest('[data-daily-plan]');if(!card||state.view!=='daily')return;
 const step=event.target.closest('[data-pending-step]');
 if(step){
  const view=dailyPlanView(card.dataset.dailyPlan);
  if(step.dataset.pendingStep==='clear'){
   view.pendingQuery='';view.pendingOffset=0;
   const search=card.querySelector('[data-daily-pending-search]');
   search.value='';search.focus();
   updateDailyPending(search);
  }else{
   view.pendingOffset+=Number(step.dataset.pendingStep)*dailyPendingPageSize;
   updateDailyPending(step,true);
  }
  return;
 }
 const filter=event.target.closest('[data-daily-filter]'),clear=event.target.closest('[data-daily-clear]'),review=event.target.closest('[data-daily-review]');
 if(filter||clear||review){
  const id=card.dataset.dailyPlan,view=dailyPlanView(id);
  if(clear){
   if(clear.dataset.dailyClear!=='status')view.query='';
   if(clear.dataset.dailyClear!=='query')view.status='all';
  }else if(review){view.query='';view.status='READY';}
  else view.status=filter.dataset.dailyFilter;
  render();
  const focus=filter?.id||(review?dailyPlanControl(id,'filter','READY'):dailyPlanControl(id,'search'));
  const target=document.getElementById(focus);
  target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});return;
 }
 const link=event.target.closest('a[data-daily-run]');if(!link||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 captureDailyPlanDetails();dailyPlanNavigation().returnFocus={route:state.routeHash,run:link.dataset.dailyRun,control:link.id,plan:card.dataset.dailyPlan,top:window.scrollY};
});
function focusDailyPlan(){
 if(state.view!=='daily')return;
 const fromHistory=dailyPlanNavigation().openFromHistory;
 if(!state.selected&&!fromHistory)return;
 const target=$('.daily-plan')||$('#daily-plan-unavailable');if(!target)return;
 dailyPlanNavigation().openFromHistory=false;
 const key=JSON.stringify([state.workspaceId,state.routeVersion,state.selected,target.id]);if(state.dailyPlanFocused===key)return;
 state.dailyPlanFocused=key;
 if(state.dailyPlanReturnRoute===state.routeVersion||$('dialog[open]'))return;
 const active=document.activeElement;
 if(active&&active!==document.body&&active!==$('#content')&&active!==target)return;
 target.focus({preventScroll:true});
 const calendar=$('.daily-calendar');
 (calendar&&calendar.offsetHeight<innerHeight/3?calendar:target).scrollIntoView({block:'start',behavior:'instant'});
}
function dailySummary(plan){
 const counts={READY:0,BLOCKED:0,DISPATCHED:0,SKIPPED:0};
 for(const item of plan.items)if(Object.hasOwn(counts,item.status))counts[item.status]++;
 const request=plan.dispatch?.state;
 const current=plan.day===state.dailyOperations.today;
 const stale=plan.schedule_revision!==state.dailyOperations.settings.revision;
 let status='待派发',tone='';
 if(request==='FAILED'){status='派发中断';tone='warn';}
 else if(request==='PENDING')status=plan.status==='QUEUED'?'排队中':'核对中';
 else if(!plan.items.length)status=plan.excluded_count?'当日无安排':'无任务模板';
 else if(counts.BLOCKED){status=counts.BLOCKED===plan.items.length?'全部受阻':'部分受阻';tone='warn';}
 else if(counts.READY)status=!current?'未派发':stale?'设置已更新':'待派发';
 else if(counts.DISPATCHED){status='已派发';tone='good';}
 else if(counts.SKIPPED===plan.items.length)status='复用待办';
 return {counts,request,current,stale,status,tone};
}
function dailyPlanHref(plan,today=state.dailyOperations.today){
 return plan&&plan.day!==today?'#/daily/'+encodeURIComponent(plan.id):'#/daily';
}
function dailyDateSwitcher(data,plan){
 const {today,plans}=data;
 const day=plan?.day||today;
 // An interrupted plan can sit years outside the 60-day overview. Prefer
 // the actual neighbors, including for a day opened through a deep link.
 const nearby=data.adjacent_days?.[day]||plan?.adjacent;
 const dates=nearby?[nearby.older,nearby.newer].filter(Boolean):plans;
 // Keep today's entry between the two nearest saved dates, even without a plan.
 const history=[...dates.filter(p=>p.day!==today),{day:today}].sort((a,b)=>b.day.localeCompare(a.day));
 const older=history.find(p=>p.day<day),newer=history.findLast(p=>p.day>day);
 if(!older&&!newer&&!state.selected)return '';
 const move=(direction,target,available,label)=>{
  const content=icon('arrow'),title=label+(available?' '+(target?.day||today):'');
  const attrs=`class="daily-date-move ${direction}" aria-label="${esc(title)}" title="${esc(title)}"`;
  return available?`<a ${attrs} href="${dailyPlanHref(target,today)}">${content}</a>`:`<button ${attrs} disabled>${content}</button>`;
 };
 const failed=plans.filter(p=>p.dispatch?.state==='FAILED').length;
 const pending=plans.filter(p=>p.dispatch?.state==='PENDING').length;
 const quick=(key,n,label)=>n?`<button type="button" id="daily-history-${key}" data-daily-history="${key}" aria-haspopup="dialog" class="text-button">${label} ${n}</button>`:'';
 return `<nav class="daily-calendar" aria-label="切换每日计划">
  <div class="daily-dates">${move('older',older,!!older,'上一份计划')}
   <span class="daily-date-label">${!plan&&state.selected?'指定计划':(day===today?'今天 · ':'')+esc(day)}</span>
   ${move('newer',newer,!!newer,'下一份计划')}
   ${state.selected&&plan?.day!==today?'<a class="text-button" href="#/daily">回到今天</a>':''}
  </div>
  <div class="daily-history-actions">${quick('failed',failed,'派发中断')}${quick('pending',pending,'处理中')}
   <button type="button" class="text-button" data-daily-history="all" id="daily-history" aria-haspopup="dialog">${icon('clock')}计划历史 ${dailyHistoryTotal(data)}</button>
  </div></nav>`;
}
function dailyScheduleOverview(data,historical){
 const config=data.settings;
 let next='';
 if(data.catch_up_pending)next='今日计划等待补执行';
 else if(data.next_run_at){
  try{
   next='下次 '+new Intl.DateTimeFormat('zh-CN',{timeZone:config.timezone,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(data.next_run_at*1000);
  }catch{next='下次（本机时间）'+time(data.next_run_at,true);}
 }
 return `<details class="daily-schedule-info" data-key="daily-schedule-${esc(operationSettingsScope())}">
  <summary>${icon('clock')}<span>${historical?'当前设置 · ':''}${config.enabled?dailyScheduleDays(config)+' '+esc(config.daily_time)+' 汇总并派发':'手动生成'} · ${esc(config.timezone)} · ${config.tasks.length} 项模板</span>
  <span>${config.auto_start?'派发后自动启动':'派发后手动启动'}${next?' · '+next:''}</span>${icon('chevron')}</summary>
  <p>${config.enabled?'定时执行需要本地服务保持运行。恢复服务后只补当天的计划。':'自动定时未开启，可在计划设置中调整。'}${config.auto_start?'需要授权或补充材料时，任务会暂停。':'派发后可在工作台逐项启动任务。'}</p>
  <p>修改设置或关闭定时不会取消已接受的派发。跨日后服务仍会继续处理，可在任务详情停止执行。</p>
 </details>`;
}
function dailyTemplateStart(){
 const available=state.agents.some(agent=>!agent.archived);
 const draft=!available&&typeof readAgentDraft==='function'&&readAgentDraft();
 if(available)return '<button type="button" class="button primary" id="daily-template-start" data-operation="schedule-start">'+icon('plus')+'添加任务模板</button>';
 if(draft?.invalid||draft?.identity)return '<a class="button primary" href="#/agents">查看智能体草稿</a>';
 return `<button id="daily-create-agent" data-daily-agent type="button" class="button primary" ${draft?'data-agent-draft-resume':'data-action="new-agent"'}>${draft?'继续创建智能体':'创建执行智能体'}${icon('arrow')}</button>`;
}
function dailyNoTemplates(plan){
 const data=state.dailyOperations,current=plan.day===data.today;
 const count=data.settings.tasks.length;
 const message=plan.excluded_count?'生成时，'+plan.excluded_count+' 项模板均未安排在当天。'+(current&&plan.schedule_revision!==data.settings.revision?'设置已变化，可重新生成今日计划。':''):
  !current?'生成这份计划时没有配置任务模板。':count?
  '已设置 '+count+' 项任务模板。重新生成今日计划后，就能核对这些任务。':
  '添加任务模板并重新生成今日计划，即可安排每天要执行的任务。';
 return `<div class="operations-items daily-no-template"><p class="muted">${message}</p>
  ${current&&!count?dailyTemplateStart():''}</div>`;
}
function dailyTodayEmpty(data){
 const configured=data.settings.tasks.length>0;
 const text=dailyOffDay(data)?'计划会跳过今天。你仍可手动汇总工作空间中尚未结束的任务。':configured?'核对模板后生成今日计划。生成会同时汇总工作空间中尚未结束的任务。':state.agents.some(a=>!a.archived)?'选好智能体，写下每天要完成的目标。生成计划后，可以逐项核对再派发。':'先创建一个可用的智能体。保存后将回到这里填写每日目标。';
 const calendar=dailyMonthPreview(data.today);
 return `<section class="panel daily-empty">
  <div class="daily-empty-copy">
   ${calendar.date}
   <h2>${dailyOffDay(data)?'今天没有安排任务':configured?'今天还没有计划':'设置第一份每日计划'}</h2>
   <p>${text}</p>
   ${configured?'':dailyTemplateStart()}
   ${data.plans.length?`<a href="${dailyPlanHref(data.plans[0])}" class="text-button">查看最近计划 · ${esc(data.plans[0].day)}${icon('arrow')}</a>`:''}
  </div>
  ${dailyUpcomingChart(data)||calendar.month}
 </section>`;
}
function dailyPage(){
 const data=state.dailyOperations;if(!data)return '<div class="loading" role="status">正在载入每日计划…</div>';
 captureDailyPlanDetails();
 const today=data.plans.find(p=>p.day===data.today);
 const plan=state.selected?data.plans.find(p=>p.id===state.selected):today;
 // Only the initial inbox visit takes precedence over a saved search.
 const back=state.attentionInbox?.returnFocus,nav=dailyPlanNavigation();
 if(plan&&back?.view==='daily'&&back.id===plan.id&&back.fromRoute===state.routeVersion-1&&nav.inboxRoute!==state.routeVersion){
  nav.inboxRoute=state.routeVersion;
  const blocked=plan.dispatch?.state!=='FAILED'&&plan.items.some(item=>item.status==='BLOCKED');
  Object.assign(dailyPlanView(plan.id),{query:'',status:blocked?'BLOCKED':'all'});
 }
 const configured=data.settings.tasks.length>0;
 const frozen=dailyPlanFrozen(today);
 const canGenerate=!today||(!frozen&&today.schedule_revision!==data.settings.revision);
 const generate=!today?(configured&&!dailyOffDay(data)?'生成今日计划':'汇总今日待办'):canGenerate?'重新生成今日计划':'核对今日计划';
 const unavailable=`<section id="daily-plan-unavailable" class="notice bad" role="alert" tabindex="-1"><p>所选计划暂不可读。${esc(data.selected_plan_error)}</p><button type="button" class="button secondary" data-action="refresh">重试读取</button><a class="text-button" href="#/daily">查看今日计划</a></section>`;
 return `<div class="daily-page">
  <div class="page-head"><div><h1 id="daily-heading" tabindex="-1">每日任务</h1></div>
   <div class="toolbar"><button class="text-button" id="daily-report-open" type="button" aria-haspopup="dialog">${icon('file')}进展报告</button>
    ${dailyWeekToggle(data)}<button class="button secondary" id="daily-settings" data-operation="schedule-edit">${icon('sliders')}计划设置</button>
    ${state.selected&&plan?.day!==data.today?'':`<button id="daily-generate" class="button ${configured&&canGenerate?'primary':'secondary'}" data-operation="plan-generate">${icon(today?'refresh':'plus')}${generate}</button>`}
   </div>
  </div>
  ${dailyDrafts.panel()}
  <div class="daily-schedule-tools">
   ${dailyScheduleOverview(data,!!state.selected&&plan!==today)}
   <button type="button" id="daily-draft-transfer" aria-haspopup="dialog" class="text-button">草稿备份与恢复</button>
  </div>
  ${operationSettingsFeedback()}${dailyActionFeedback()}
  ${dailyWeekPreview(data)}
  ${dailyDateSwitcher(data,plan)}
  ${plan?dailyPlanCard(plan):state.selected?unavailable:dailyTodayEmpty(data)}
 </div>`;
}
function dailyDispatchControl(plan,scope,{request,current,stale,counts}){
 const attrs=`id="daily-dispatch-${esc(plan.id)}" data-dispatch-plan="${esc(plan.id)}"${Array.isArray(state.dailyOperations.upcoming)?' data-plan-revision="'+esc(plan.schedule_revision)+'"':''}${scope?' aria-describedby="'+esc(dailyPlanControl(plan.id,'scope'))+'"':''}`;
 if(request==='PENDING')return `<button class="button secondary" disabled aria-busy="true">${plan.status==='QUEUED'?'正在排队':'正在核对任务'}</button>`;
 if(request==='FAILED')return `<button ${attrs} class="button secondary">重试原计划</button>`;
 if(!current)return '';
 if(!plan.items.length)return '';
 if(stale)return '<span class="field-help">'+(counts.DISPATCHED?'今天的任务保留原设置，新设置用于后续计划。':'设置已更新，请重新生成今日计划。')+'</span>';
 if(counts.READY)return `<button ${attrs} class="button primary">派发 ${counts.READY} 项任务</button>`;
 return '';
}
const dailyOperationsPending=new Set();
function dailyOperationKey(kind,id=''){return operationSettingsScope()+':'+kind+':'+id;}
function syncDailyOperations(){
 syncDailyMatch();
 syncDailyPreview();
 syncDailyProgress();
 dailyReport.sync();
 syncDailyHistory();
 for(const button of $$('[data-operation="plan-generate"],[data-dispatch-plan]')){
  const busy=dailyOperationsPending.has(dailyOperationKey(button.dataset.dispatchPlan?'dispatch':'generate',button.dataset.dispatchPlan||''));
  button.setAttribute('aria-disabled',String(busy));
  if(busy)button.setAttribute('aria-busy','true');else button.removeAttribute('aria-busy');
 }
}
function dailyReceiptMessage(f,plan){
 if(f.phase==='pending')return '正在处理，请稍候。';
 if(f.error)return f.error;
 if(f.phase==='observed'||!plan)return '请核对当前计划与条目状态，再决定下一步。';
 const {request,counts,stale}=dailySummary(plan);
 if(request==='FAILED')return '派发已中断，请查看原因。重试会复用已创建的任务。';
 if(request==='PENDING')return '派发正在处理中，无需重复提交。';
 if(!plan.items.length)return '生成时共有 '+plan.pending_runs.length+' 项空间待办。'+(plan.excluded_count?'当天没有安排任务。':'此计划没有任务模板。');
 if(stale)return '计划保留了原设置，请核对任务和版本。';
 if(counts.READY)return '有 '+counts.READY+' 项任务可以派发。请先核对目标和智能体版本。';
 if(counts.BLOCKED)return '有 '+counts.BLOCKED+' 项任务受阻，请查看原因。';
 return '已派发 '+counts.DISPATCHED+' 项，复用待办 '+counts.SKIPPED+' 项。可从计划中查看任务进度。';
}
function dailyActionFeedback(){
 const f=state.dailyActionFeedback;if(!f||!operationSettingsContextCurrent(f))return '';
 const plan=state.dailyOperations.plans.find(p=>p.id===f.identity);
 const title=f.phase==='pending'?(f.kind==='generate'?'正在核对今日计划':'正在派发计划'):f.phase==='confirmed'?(f.kind==='generate'?'已读取今日计划':'派发结果已保存'):f.phase==='observed'?'已重新读取当前计划':'计划操作尚未确认';
 const message=dailyReceiptMessage(f,plan);
 return `<section id="daily-action-feedback" class="resource-feedback" tabindex="-1" role="status"><div><strong>${title}</strong><p>${esc(message)}</p></div><div class="resource-next-step">${f.phase!=='pending'&&f.error?`<button id="daily-action-refresh" type="button" class="button secondary" data-daily-action-refresh ${f.reading?'aria-disabled="true" aria-busy="true"':''}>${f.reading?'正在读取…':'重新读取计划'}</button>`:''}${f.identity?`<a id="daily-action-plan" class="button secondary" href="#/daily/${encodeURIComponent(f.identity)}">查看计划</a>`:''}${f.phase!=='pending'?'<button id="daily-action-dismiss" type="button" class="text-button" data-daily-action-dismiss>收起</button>':''}</div></section>`;
}
function applyDailyPlanReceipt(saved){
 if(!state.dailyOperations)return;
 state.operationsRequest=(state.operationsRequest||0)+1;
 const prior=state.dailyOperations.plans.find(p=>p.id===saved.id);
 // A preflight response must not replace a plan already known to be dispatched.
 const newer=prior&&(prior.schedule_revision>saved.schedule_revision||prior.schedule_revision===saved.schedule_revision&&(prior.items.some(item=>item.run_id&&!saved.items.some(n=>n.id===item.id&&n.run_id))||prior.dispatch&&!saved.dispatch));
 const plan=newer?prior:{...saved,items:saved.items.map(item=>{const known=prior?.items.find(previous=>previous.run_id&&previous.run_id===item.run_id);return known?.run_status&&!item.run_status?{...item,run_status:known.run_status}:item;})};
 const data=state.dailyOperations;
 state.dailyOperations={...data,plan_count:dailyHistoryTotal(data)+(prior?0:1),plans:[plan,...data.plans.filter(p=>p.id!==saved.id)].sort((a,b)=>b.day.localeCompare(a.day))};
}
async function readDailyActionFeedback(f){
 if(!f||f!==state.dailyActionFeedback||!operationSettingsContextCurrent(f)||f.reading)return;
 f.reading=true;if(state.view==='daily')render();
 try{await loadOperations({force:true});if(f!==state.dailyActionFeedback||!operationSettingsContextCurrent(f))return;f.error='';if(f.phase!=='confirmed'){f.phase='observed';f.identity=f.identity||state.dailyOperations.plans.find(p=>p.day===state.dailyOperations.today)?.id;}}
 catch(error){if(f===state.dailyActionFeedback&&operationSettingsContextCurrent(f))f.error=(f.phase==='confirmed'?'结果已保存，列表读取失败；无需重复提交。':'读取未完成，请保留当前计划并重试读取。')+' '+error.message;}
 finally{f.reading=false;if(f===state.dailyActionFeedback&&operationSettingsContextCurrent(f)){const returnFocus=document.activeElement?.id==='daily-action-refresh';state.fingerprint='';render();if(returnFocus)focusDailyActionFeedback();}}
}
async function performDailyOperation(button,kind,identity='',previewId=null){
 const body=kind==='dispatch'&&button.hasAttribute('data-plan-revision')?{schedule_revision:Number(button.dataset.planRevision)}:{};
 if(previewId)body.preview_id=previewId;
 const key=dailyOperationKey(kind,identity);if(dailyOperationsPending.has(key)||button.disabled)return;
 const f={...operationSettingsContext(),kind,identity,phase:'pending',error:'',reading:false,source:button.id};state.dailyActionFeedback=f;dailyOperationsPending.add(key);render();
 try{
  const saved=await api(kind==='generate'?'/api/daily-plans/generate':'/api/daily-plans/'+identity+'/dispatch',body,60000,true,{workspace:f.workspace,payload:JSON.stringify(body)});
  if(f.scope!==operationSettingsScope())return;applyDailyPlanReceipt(saved);f.identity=saved.id;f.phase='confirmed';
  const settings=state.operationSettingsFeedback;
  if(kind==='generate'&&settings&&operationSettingsContextCurrent(f)&&operationSettingsContextCurrent(settings)&&!settings.error&&!settings.refreshing&&settings.revision===saved.schedule_revision)state.operationSettingsFeedback=null;
 }catch(error){if(f.scope!==operationSettingsScope())return;f.phase='unconfirmed';f.error=error.status===409?error.message+' 请重新读取计划后再核对。':'未能确认本次结果，请重新读取计划并核对状态。'+error.message;}
 finally{dailyOperationsPending.delete(key);if(f.scope===operationSettingsScope()&&state.view==='daily'){render();if(f===state.dailyActionFeedback&&operationSettingsContextCurrent(f)&&!$('dialog[open]')&&(!document.activeElement?.id||document.activeElement.id===f.source))focusDailyActionFeedback();}}
 if(f.phase==='confirmed')await readDailyActionFeedback(f);
}
function focusDailyActionFeedback(){const target=$('#daily-action-feedback');target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});}
function dispatchDailyPlan(button){
 const plan=currentDailyPlan(button);
 if(!plan||plan.id!==button.dataset.dispatchPlan||!button.isConnected||button.disabled||dailyPreviewSession)return;
 if(plan.auto_start||plan.dispatch?.state==='FAILED'||
    plan.items.some(item=>item.status==='READY'&&!dailyPlanMatches(item,dailyPlanView(plan.id)))){
  openDailyPreview(button);
  return;
 }
 return performDailyOperation(button,'dispatch',plan.id);
}
document.addEventListener('click',event=>{
 if(event.target.closest('[data-daily-action-refresh]'))void readDailyActionFeedback(state.dailyActionFeedback);
 const link=event.target.closest('#daily-action-plan');
 if(link&&link.hash===location.hash&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){
  event.preventDefault();
  $('.daily-plan')?.focus();
  $('.daily-plan')?.scrollIntoView({block:'start',behavior:'instant'});
 }
 if(event.target.closest('[data-daily-action-dismiss]')){
  const source=state.dailyActionFeedback?.source;
  state.dailyActionFeedback=null;render();
  const target=document.getElementById(source)||$('#daily-generate')||$('.daily-plan')||$('#daily-heading');
  target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
});
function dailyPlanProgress(plan,{counts,current},labels){
 const total=plan.items.length;
 const upcoming=current?dailyUpcomingChart(state.dailyOperations):'';
 if(!total)return upcoming?`<div class="daily-plan-progress">${upcoming}</div>`:'';
 const categories=['DISPATCHED','READY','SKIPPED','BLOCKED'];
 const entries=categories.filter(key=>counts[key]>0);
 const gap=entries.length>1?1.1:0;
 let offset=0;
 const segments=entries.map(key=>{
  const length=counts[key]/total*100;
  const arc=`<circle data-kind="${key}" cx="56" cy="56" r="47" pathLength="100"
   stroke-dasharray="${length-gap} 100" stroke-dashoffset="${-offset}" />`;
  offset+=length;
  return arc;
 });
 return `<div class="daily-plan-progress">
  <div class="daily-breakdown" role="group" aria-label="整份计划的派发状态">
   <div class="daily-status-ring">
    <svg viewBox="0 0 112 112" aria-hidden="true">${segments.join('')}</svg>
    <div><strong>${total}</strong>项任务</div>
   </div>
   <ul>${categories.map(key=>`<li data-kind="${key}"${counts[key]?'':' class="is-zero"'}>${labels[key]} <b>${counts[key]}</b></li>`).join('')}</ul>
  </div>
  ${upcoming}
 </div>`;
}
const dailyPendingPageSize=8;
function dailyPendingResults(plan,view){
 const tokens=dailyTokens(view.pendingQuery);
 const matches=tokens.length?plan.pending_runs.filter(run=>
  dailyTextMatches([run.goal,run.run_id,labels[run.status]||run.status].join(' ').toLocaleLowerCase(),tokens)):plan.pending_runs;
 const total=matches.length,size=dailyPendingPageSize;
 const start=Math.max(0,Math.min(view.pendingOffset,Math.floor((total-1)/size)*size));
 view.pendingOffset=start;
 const end=Math.min(total,start+size),control=kind=>esc(dailyPlanControl(plan.id,kind));
 const rows=matches.slice(start,end).map(run=>{
  const term=tokens.find(token=>run.goal.toLocaleLowerCase().includes(token));
  const preview=term&&commandMatch(run.goal,term)?.html||esc(run.goal);
  return `<li><a id="${esc(dailyPlanControl(plan.id,'link-pending',run.run_id))}" data-daily-run="${esc(run.run_id)}" href="#/workbench/${encodeURIComponent(run.run_id)}" aria-label="${esc(run.goal)}">
   <span>${preview}</span>${icon('arrow')}</a>${statusPill(run.status)}</li>`;
 });
 const count=total>size?`${start+1}–${end} / ${total} 项`:`${total} 项${tokens.length?'匹配':''}`;
 const step=(kind,n,disabled,title)=>`<button type="button" class="text-button" data-pending-step="${n}" id="${control(kind)}" ${disabled?'disabled':''}>${title}</button>`;
 return `<div class="daily-pending-nav">
   <span class="field-help" role="status">${total?count:'没有符合条件的待办'}</span>
   ${view.pendingQuery?step('pending-clear','clear',false,'清除搜索'):''}
   ${total>size?`<div>${step('pending-prev',-1,!start,'上一页')}${step('pending-next',1,end===total,'下一页')} </div>`:''}
  </div>${rows.length?`<ul>${rows.join('')}</ul>`:''}`;
}
function updateDailyPending(target,focusFirst=false){
 const panel=target.closest('.operations-pending'),id=panel.closest('[data-daily-plan]').dataset.dailyPlan;
 const plan=state.dailyOperations.plans.find(p=>p.id===id);if(!plan)return;
 const results=panel.querySelector('.daily-pending-results');
 results.innerHTML=dailyPendingResults(plan,dailyPlanView(id));
 if(focusFirst){
  const link=results.querySelector('a');
  link?.focus({preventScroll:true});link?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
}
function dailyPendingRuns(plan,view){
 if(!plan.pending_runs.length)return '';
 return `<details class="operations-pending" data-key="pending-${esc(plan.id)}" data-daily-detail="pending" ${view.expanded.has('pending')?'open':''}>
   <summary id="${esc(dailyPlanControl(plan.id,'pending'))}">生成时的空间待办 · ${plan.pending_runs.length} 项</summary>
   <p class="field-help">这里保留生成时的任务状态，打开任务可查看最新进度。</p>
   <label class="filter-input">${icon('search')}<input type="search" data-daily-pending-search="${esc(plan.id)}" id="${esc(dailyPlanControl(plan.id,'pending-search'))}" maxlength="200" placeholder="搜索待办目标、任务编号或状态" aria-label="搜索生成时的空间待办" value="${esc(view.pendingQuery)}"></label>
   <div class="daily-pending-results">${dailyPendingResults(plan,view)}</div>
  </details>`;
}
function dailyPlanRecovery(plan,info){
 const {counts,current,request,stale}=info;
 if(!current||!counts.BLOCKED)return '';
 const accepted=counts.DISPATCHED||['PENDING','FAILED'].includes(request);
 const message=accepted?'已接受的派发保留原目标和版本。修改设置会用于后续计划。今天需要更换智能体时，请新建任务。':
  stale?'计划设置已更新。请重新生成今日计划，再检查受阻项。':'请修正任务模板并保存设置，再重新生成今日计划。重复派发不会修复受阻任务。';
 return `<div class="operations-recovery"><p class="field-help">${message}</p><div class="toolbar">
  <button class="button secondary" data-operation="schedule-edit">调整计划设置</button><a class="button secondary" href="#/agents">检查智能体</a>
  ${accepted?'<button class="button secondary" data-action="new">新建今日任务</button>':''}
 </div></div>`;
}
function dailyDispatchScope(plan,info,view){
 if(!view.query&&view.status==='all')return '';
 const {counts,current,request,stale}=info;
 if(request==='PENDING'||(request!=='FAILED'&&(!current||stale)))return '';
 const ready=counts.READY,shown=plan.items.filter(item=>item.status==='READY'&&dailyPlanMatches(item,view)).length;
 const hidden=ready-shown;
 const message=ready?`派发范围为整份计划的 ${ready} 项可执行任务${hidden?'，其中 '+hidden+' 项未在当前列表显示':''}。${plan.auto_start?'派发后将自动启动。':'派发后需手动启动。'}`:
  '筛选只影响当前列表，核对时会检查整份计划中的已派发任务。';
 if(!ready&&!counts.DISPATCHED)return '';
 return `<p class="daily-dispatch-scope field-help" id="${esc(dailyPlanControl(plan.id,'scope'))}">${message}
  ${hidden?'<button class="text-button" type="button" data-daily-review>查看全部可派发任务</button>':''}</p>`;
}
function dailyPlanCard(plan){
 const view=dailyPlanView(plan.id),info=dailySummary(plan),{counts,request,status,tone,stale}=info;
 const labels=dailyItemLabels(info);
 const overview=plan.items.length?`${plan.items.length} 项任务 · ${counts.DISPATCHED} 项已派发 · ${plan.auto_start?'派发后自动启动':'派发后手动启动'}`:
  plan.pending_runs.length?'生成时有 '+plan.pending_runs.length+' 项空间待办':'生成时没有未完成的空间待办';
 const pending=request==='PENDING'?(plan.status==='QUEUED'?'自动启动请求已保存，正在排队。服务会继续原任务，无需重复派发。':'派发请求已保存，服务会继续核对原任务，等待授权或材料时会停下。'):'';
 const scope=dailyDispatchScope(plan,info,view);
 const control=dailyDispatchControl(plan,scope,info);
 const title=esc(dailyPlanControl(plan.id,'title'));
 return `<article id="daily-plan-${esc(plan.id)}" tabindex="-1" aria-labelledby="${title}" class="panel daily-plan" data-daily-plan="${esc(plan.id)}" data-daily-scope="${esc(operationSettingsScope())}">
  <div class="panel-heading">
   <div><h2 id="${title}">${info.current?'今日计划':'历史计划'} <small>${esc(plan.day)} · ${esc(plan.timezone)}</small></h2>
    <p>${overview}${plan.items.length&&plan.excluded_count?' · 另有 '+plan.excluded_count+' 项未安排在当天':''}</p>
    ${plan.date_adjustments?`<p>${esc(dailyDateAdjustmentText(plan.date_adjustments))}</p>`:''}</div>
   <div class="daily-plan-heading-actions">
    <span class="pill ${tone}">${status}</span>
    ${plan.pending_runs.length||plan.items.some(item=>item.run_id||item.existing_run_id)?'<button class="text-button" type="button" id="daily-progress-open" aria-haspopup="dialog">查看任务进展</button>':''}
   </div>
  </div>
  ${plan.error?`<p class="notice bad" role="alert">${esc(plan.error)}。自动重试已暂停，可重试原计划，已创建的任务继续复用。</p>`:''}
  ${pending?`<p class="notice" role="status">${pending}</p>`:''}
  ${stale&&['PENDING','FAILED'].includes(request)?'<p class="field-help">已接受的计划保留原目标与版本，新设置用于后续计划。</p>':''}
  ${dailyPlanProgress(plan,info,labels)}${dailyPlanItems(plan,info,labels)}${dailyPendingRuns(plan,view)}
  <div class="operations-footer">
   ${dailyPlanRecovery(plan,info)}${scope}
   <small class="field-help">配置 v${plan.schedule_revision} · ${time(plan.created_at)} 生成</small>
   ${dailyPreviewControl(plan,info)}${control}
  </div>
 </article>`;
}
function evaluationScoreCard(a,threshold){
 const limit=Math.max(0,Math.min(100,Number(threshold)||0)),score=typeof a.score==='number'?a.score:null;
 const samples=Math.max(0,Number(a.sample_count)||0),failed=Math.max(0,Number(a.failed)||0),passed=Math.max(0,samples-failed);
 const tone=score===null?'neutral':score>=limit?'good':'warn',verdict=score===null?'暂无评分':score>=limit?'平均分达标':'平均分待提升';
 const nameId='evaluation-score-name-'+esc(a.agent_id);
 const heading=`<div class="evaluation-score-heading">
  <h2 class="evaluation-score-name">${esc(a.name)}</h2><span class="pill ${tone==='neutral'?'':tone}">${verdict}</span>
 </div>
 <details class="evaluation-score-identity" data-key="evaluation-score-${esc(a.agent_id)}">
  <summary id="evaluation-score-toggle-${esc(a.agent_id)}">完整智能体名称</summary>
  <p class="evaluation-reading" id="${nameId}" tabindex="0" role="region" aria-label="完整智能体名称">${esc(a.name)}</p>
 </details>`;
 const exclusions=`${a.excluded} 次取消 · ${a.simulated||0} 次离线不计分`;
 if(score===null)return `<article class="panel evaluation-score" data-score-state="neutral">
  <div class="evaluation-score-neutral">
   <div>${heading}</div>
   <div><p>${exclusions}</p>
    <p class="field-help">本期没有可计分的执行。取消和离线演示均不计入平均分或样本达标率。</p>
   </div>
  </div>
 </article>`;
 const rate=samples?Math.round(passed/samples*100):0,width=Math.max(0,Math.min(100,score));
 const accessible=`平均分 ${score} 分，基础阈值 ${limit} 分，样本达标率 ${rate}%`;
 return `<article class="panel evaluation-score" data-score-state="${tone}">
  ${heading}
  <div class="evaluation-score-result">
   <p class="evaluation-number">${score}<small>平均分 / 100</small></p>
   <div class="evaluation-score-summary">
    <span><strong>${passed}</strong>次达标</span><span><strong>${failed}</strong>次未达标</span><span><strong>${rate}%</strong>样本达标率</span>
   </div>
  </div>
  <svg class="evaluation-score-track" viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label="${esc(accessible)}">
   <title>${esc(accessible)}</title>
   <rect class="evaluation-score-fill ${tone}" x="0" y="0" width="${width}" height="12" rx="1"></rect>
   <line class="evaluation-score-threshold" x1="${limit}" x2="${limit}" y1="0" y2="12" vector-effect="non-scaling-stroke" aria-hidden="true"></line>
  </svg>
  <div class="evaluation-score-scale"><span>0 分</span><span>基础阈值 ${limit} 分</span><span>100 分</span></div>
  <p>${samples} 次有效执行 · ${exclusions}</p>
  <p class="field-help">检查分按冻结规则计算。结构检查分不衡量目标达成质量，具体口径见明细。</p>
 </article>`;
}
function evaluationSectionNavigation(groups){
 const inbox=evaluationAlertInboxState(),history=evaluationHistoryState();
 const count=(list,format)=>list.error?'读取失败':!list.data?'正在读取…':format(list.data);
 const metric=(n,unit)=>'<strong>'+esc(n)+'</strong> '+esc(unit);
 const links=[
  ['alert','inbox','基础标准提醒',count(inbox,data=>metric(data.counts[inbox.status],{open:'条未确认',acknowledged:'条已确认',all:'条提醒'}[inbox.status]))],
  ['score','shield','评分汇总',history.error?'上次读取结果':metric(groups.reduce((sum,item)=>sum+item.sample_count,0),'次计分')],
  ['history','list','执行评测明细',count(history,data=>metric(data.filtered_total,'条匹配'))]
 ];
 return `<nav id="evaluation-section-navigation" aria-label="评测页内导航" tabindex="-1" data-action-group>
  ${links.map(([key,symbol,label,value])=>`<button type="button" id="evaluation-jump-${key}" data-evaluation-section="evaluation-${key}-title" aria-controls="evaluation-${key}-title">
   ${icon(symbol)}<span>${label}</span><small>${value}</small>${icon('arrow')}
  </button>`).join('')}
 </nav>`;
}
function evaluationPolicyDial(threshold,average){
 // Use an open scale so 0 and 100 remain distinct at the ends of the arc.
 const point=(value,radius)=>{
  const radians=(150+2.4*value)*Math.PI/180;
  return [120+Math.cos(radians)*radius,107+Math.sin(radians)*radius].map(n=>n.toFixed(2));
 };
 const arc=(start,end,tone)=>end>start?`<path class="${tone}" d="M${point(start,86)} A86 86 0 ${end-start>75?1:0} 1 ${point(end,86)}"/>`:'';
 const ticks=Array.from({length:51},(_,i)=>`<path class="dial-tick" d="M${point(i*2,98)} L${point(i*2,i%5===0?106:102)}"/>`);
 const score=average!==null;
 const [x,y]=point(score?average:threshold,86);
 const caption=score?'样本均分':'基础阈值';
 return `<figure class="evaluation-dial" aria-label="${score?'样本均分 '+average+' 分，':''}基础阈值 ${threshold} 分，满分 100 分">
  <svg viewBox="0 0 240 166" aria-hidden="true">
   ${ticks.join('')}
   ${arc(0,threshold,'dial-below')}${arc(threshold,100,'dial-above')}
   <path class="dial-threshold" d="M${point(threshold,71)} L${point(threshold,99)}"/>
   <circle class="${score?'dial-sample':'dial-setting'}" cx="${x}" cy="${y}" r="8"/>
  </svg>
  <figcaption><strong>${score?average:threshold}</strong>${caption}</figcaption>
  <span aria-hidden="true">0</span><span aria-hidden="true">100</span>
 </figure>`;
}
function evaluationDistribution(groups){
 let samples=0,failed=0,excluded=0,weighted=0;
 for(const a of groups){
  if(Number.isFinite(a.score)&&a.sample_count){
   samples+=a.sample_count;
   weighted+=a.sample_count*a.score;
   failed+=a.failed||0;
  }
  excluded+=(a.simulated||0)+(a.excluded||0);
 }
 const total=samples+excluded;
 const entries=[['达标',samples-failed,'met'],['未达标',failed,'missed'],['取消或离线',excluded,'unscored']];
 const visual=total?`<div class="evaluation-outcomes">
  ${statusTrack(entries,total)}
  <div>${entries.map(([label,n,key])=>`<span class="${key}">${label} <strong>${n}</strong></span>`).join('')}</div>
 </div>`:'<p class="field-help">任务结束后，可用「评测执行历史」补评。离线演示和取消的任务不计分。</p>';
 return {average:samples?Math.round(weighted/samples*10)/10:null,visual};
}
function evaluationOverview(data,groups){
 const {average,visual}=evaluationDistribution(groups);
 const options=new Map([
  ...state.agents.map(a=>[a.id,a.name]),
  ...data.agents.map(a=>[a.agent_id,a.name]),
  ...(data.report_agents||[]).map(a=>[a.id,a.name]),
  ...(state.evaluationAlertList?.data?.agents||[]).map(a=>[a.id,a.name])
 ]);
 return `<section class="panel operations-overview evaluation-overview" aria-label="评测范围与规则">
  <div class="evaluation-insights">
   ${evaluationPolicyDial(data.policy.threshold,average)}
   <div class="evaluation-insight-copy">
    <div class="evaluation-rule-heading">
     <h2>近 ${data.policy.window_days} 天${average===null?' · 暂无计分样本':'执行分布'}</h2>
     <details data-key="evaluation-rules"><summary id="evaluation-rules-summary">计分规则</summary>
      <p class="field-help">样本均分按各智能体的计分次数加权。每次执行按当时冻结的岗位身份、职责权重、交付物与标准评测。岗位和空间阈值取较严格者，基础验收失败仍会提醒。取消和离线演示不计分，等待中的任务暂不评测。</p>
     </details>
    </div>
    <p class="muted">${average===null?'仅统计已结束的执行':'基础阈值 '+data.policy.threshold+' 分'} · ${data.policy.automatic?'任务结束后自动评测':'自动评测已暂停'}</p>
    ${visual}
    ${evaluationHistoryState().error?'<p class="field-help" role="status">评测历史读取失败，评分汇总仍为上次读取结果。可在下方重试或返回最新评测。</p>':''}
   </div>
   <div class="evaluation-insight-control">
    <label for="evaluation-agent-filter">评测对象<select id="evaluation-agent-filter" data-picker-search="true" data-picker-placeholder="搜索智能体名称">
     <option value="">全部智能体</option>
     ${[...options].map(([id,name])=>`<option value="${esc(id)}" ${state.selected===id?'selected':''}>${esc(name)}</option>`).join('')}
    </select></label>
    <p class="muted">${icon('inbox')}空间内 ${data.open_alert_count} 条未确认提醒</p>
   </div>
  </div>
  ${evaluationSectionNavigation(groups)}
 </section>`;
}
function evaluationsPage(){
 const data=state.evaluations;if(!data)return '<div class="page-head"><h1>岗位评测</h1></div>'+operationSettingsFeedback()+evaluationHistoryPanel();
 const groups=data.agents.filter(a=>!state.selected||a.agent_id===state.selected);
 return `<div class="page-head"><div><h1>岗位评测</h1>
  <p class="evaluation-action-scope">补评当前空间近 ${data.policy.window_days} 天已结束的执行。筛选只影响查看。</p></div>
  <div class="toolbar">
   <button class="button secondary" data-operation="role-evaluation-edit" ${state.agents.some(a=>!a.archived)?'':'disabled'}>岗位评测契约</button>
   <button class="button secondary" data-operation="policy-edit">空间评测设置</button>
   ${evaluationEvaluateControl()}
  </div>
 </div>
 ${operationSettingsFeedback()}${evaluationHistoryFeedback()}${evaluationOverview(data,groups)}${evaluationAlertInbox()}
 <div class="evaluation-window-head"><div>
  <h2 class="evaluation-window-heading" id="evaluation-score-title" tabindex="-1">近 ${data.policy.window_days} 天执行的评分汇总</h2>
  <p class="field-help">统计截至 ${time(data.asof,true)}。${data.newer_count?'此后空间内新增 '+data.newer_count+' 份评测。<button type="button" class="text-button" id="evaluation-score-latest" data-evaluation-history="latest">查看最新评测</button>':''}</p>
 </div>${evaluationSectionReturn('score')}</div>
 ${groups.length?`<div class="evaluation-grid">${groups.map(a=>evaluationScoreCard(a,data.policy.threshold)).join('')}</div>`:
 '<p class="evaluation-score-empty">当前统计范围内暂无评测。有计分记录后，这里会显示平均分和样本达标率。</p>'}
 ${evaluationHistoryPanel()}`;
}
function evaluationRecordBar(score,max,threshold=null){
 if(!Number.isFinite(score)||!Number.isFinite(max)||max<=0)return '';
 const x=n=>Math.max(0,Math.min(100,100*n/max));
 const marker=Number.isFinite(threshold)?`<line x1="${x(threshold)}" x2="${x(threshold)}" y1="0" y2="8" stroke-width="2" vector-effect="non-scaling-stroke"></line>`:'';
 return `<svg aria-hidden="true" class="evaluation-record-bar" viewBox="0 0 100 8" preserveAspectRatio="none">
  <rect width="${x(score)}" height="8"></rect>${marker}</svg>`;
}
function evaluationDetail(r){
 const structural=r.assessment?.scope==='STRUCTURAL'||Boolean(r.evaluation_contract?.execution_protocol_ref),simulated=r.verdict==='SIMULATED',excluded=r.verdict==='EXCLUDED';
 const label=simulated?'离线演示不计分':excluded?'取消不计分':(structural?'结构检查 ':'业务规则检查 ')+r.score+' 分 · '+(r.verdict==='PASS'?'达标':'未达标');
 const explanation=simulated?'此运行仅验证执行与保存流程，未调用模型完成任务。目标达成质量未评估，不计入平均分。':excluded?'人工取消的任务不计入平均分，原始评测依据保留供复核。':structural?'检查交付结构、引用和执行边界；目标达成质量尚未评估，需人工或专项验收。':'依据执行时冻结的职责与客观验收规则。';
 const section=(key,title,body)=>'<details class="evaluation-record-section" id="evaluation-record-'+key+'"><summary>'+title+'</summary>'+body+'</details>';
 const reading=(key,label,text)=>'<p class="evaluation-reading" id="evaluation-record-'+key+'" tabindex="0" role="region" aria-label="'+esc(label)+'">'+esc(text)+'</p>';
 const reasons=r.reasons||[],duties=r.responsibilities||[],standards=r.standards||[];
 const goal='<p class="evaluation-record-goal">'+esc(r.goal)+'</p>'+section('source','完整目标与智能体','<p class="field-help">'+(r.agent_revision?'Agent v'+r.agent_revision:'内置岗位')+' · '+time(r.created_at,true)+'</p>'+reading('goal','完整任务目标',r.goal)+reading('agent','完整智能体名称',r.agent_name));
 const threshold=simulated||excluded?null:r.effective_threshold??r.policy.threshold;
 const result=`<header class="evaluation-record-result">
  <h3 id="evaluation-record-result" tabindex="-1">${esc(label)}</h3>
  ${threshold!==null?`<p class="field-help">有效阈值 ${esc(threshold)} 分</p>${evaluationRecordBar(r.score,100,threshold)}`:''}
 </header>`;
 const why='<section class="evaluation-record-reasons" aria-labelledby="evaluation-record-reasons-title"><h3 id="evaluation-record-reasons-title">'+(simulated||excluded?'计分说明':reasons.length?'需复核的原因 · '+reasons.length+' 项':'检查结论')+'</h3>'+(reasons.length?'<div class="evaluation-reading" id="evaluation-record-reasons" tabindex="0" role="region" aria-label="完整评测原因"><ul>'+reasons.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul></div>':'<p>'+(structural?'交付结构与引用检查通过，目标达成情况待专项验收。':'全部基础验收通过，岗位职责与标准均已达成。')+'</p>')+'</section>';
 const dimensions=simulated?'':section('dimensions','评分维度 · '+(r.dimensions||[]).length+' 项','<div class="evaluation-dimensions">'+(r.dimensions||[]).map(d=>'<span>'+esc(d.name)+'<strong>'+esc(d.score)+' / '+esc(d.maximum)+'</strong>'+evaluationRecordBar(d.score,d.maximum)+'</span>').join('')+'</div>');
 const detail=simulated?'':section('duties','职责与交付物 · '+duties.length+' 项',duties.map(d=>'<article><h4>'+esc(structural?'交付格式与引用完整性':d.description)+'</h4><p class="field-help">'+esc(d.deliverable_ref)+(d.score!==undefined?' · 达成 '+d.score+' 分 / 要求 '+d.minimum_score+' 分 · 权重 '+d.weight:'')+'</p><ul>'+d.checks.map(c=>'<li>'+(c.passed?'通过':'未通过')+' · '+esc(checks[c.ref]||c.ref)+'：'+esc(typeof c.reason==='object'?JSON.stringify(c.reason):c.reason)+'</li>').join('')+'</ul></article>').join('')||'<p>历史任务没有冻结的职责映射，需人工复核。</p>')+section('standards','基础标准 · '+standards.length+' 项',standards.map(s=>'<p>'+esc(s.ref)+' · '+s.checks.filter(c=>c.passed).length+' / '+s.checks.length+' 通过'+(s.score!==undefined?' · 达成 '+s.score+' 分 / 要求 '+s.minimum_score+' 分 · 权重 '+s.weight:'')+'</p>').join(''))+section('identity','岗位身份与执行边界','<ul>'+(r.identity_checks||[]).map(c=>'<li>'+(c.passed?'通过':'未通过')+' · '+esc(c.name)+'</li>').join('')+'</ul>');
 const rules=section('rules','冻结规则与证据','<p class="field-help">'+explanation+'</p><dl class="facts">'+fact('岗位身份',r.identity?.role||'未记录')+(r.identity?.owner_team?fact('所属团队',r.identity.owner_team):'')+fact('评测规则',r.rubric)+(r.evaluation_contract?fact('契约版本',r.evaluation_contract.version)+fact('契约来源',r.contract_origin==='FROZEN'?'执行时冻结':'由历史冻结岗位派生'):'')+fact('证据引用',(r.evidence_refs||[]).length+' 条')+fact('快照',r.snapshot_hash||'未记录')+'</dl>');
 return '<article class="evaluation-record" data-verdict="'+esc(r.verdict)+'">'+result+goal+(simulated||excluded||structural?'<p class="field-help">'+explanation+'</p>':'')+why+dimensions+detail+rules+'</article>';
}
let operationSettingsSequence=0,operationSettingsSession=null,roleSettingsRequest=0;
function operationSettingsScope(){return JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal]);}
function operationSettingsContext(){return {scope:operationSettingsScope(),workspace:state.workspaceId,route:state.routeVersion,view:state.view,selected:state.selected};}
function operationSettingsContextCurrent(s){return s.scope===operationSettingsScope()&&s.route===state.routeVersion&&s.view===state.view&&s.selected===state.selected;}
function operationSettingsCurrent(s){return operationSettingsSession===s&&s.dialog.open&&s.dialog.dataset.mode==='settings'&&operationSettingsContextCurrent(s);}
function operationSettingsComparable(data){
 const normalize=value=>Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,k==='goal'&&typeof value[k]==='string'?value[k].trim():normalize(value[k])])):value;
 const {revision,...values}=data;return JSON.stringify(normalize(values));
}
function operationSettingsValues(s,data){return s.spec.kind==='role'?{revision:data.revision,config:data.config}:data;}
function operationSettingsSummary(kind,data){
 const line=(name,value)=>`<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`,yes=value=>value?'开启':'关闭';
 if(kind==='policy')return `<dl class="facts">${line('基础阈值',data.threshold+' 分')}${line('历史窗口',data.window_days+' 天')}${line('自动评测',yes(data.automatic))}</dl>`;
 if(kind==='schedule')return `<dl class="facts">${line('定时派发',yes(data.enabled))}${line('每日时间',data.daily_time+' · '+data.timezone)}${line('自动启动',yes(data.auto_start))}</dl>${(data.tasks||[]).map((t,i)=>`<section class="operation-current-task"><h4>模板 ${i+1} · ${esc(t.goal)}</h4><dl class="facts">${line('智能体',t.agent_id+' · v'+t.agent_revision)}${line('重复日期',dailyRepeatLabel(t.weekdays))}${line('日期调整',dailyTemplateDateLabel(t)||'无')}${line('业务对象',t.change_id)}${line('执行方式',t.execution_mode==='conversation'?'按目标执行':'兼容任务')}${line('业务写入授权',yes(t.grant))}${line('允许发送上下文',yes(t.consent))}${line('允许受控读取',yes(t.mcp_consent))}</dl></section>`).join('')}`;
 const c=data.config,names={identity:'身份与边界',responsibilities:'职责履行',standards:'标准达成',delivery:'任务交付'};
 return `<dl class="facts">${line('岗位阈值',c.threshold??'跟随空间')}${Object.entries(c.weights).map(([key,value])=>line(names[key]||key,value+' 分')).join('')}</dl>${['responsibilities','standards'].map(key=>Object.entries(c[key]||{}).map(([id,value])=>`<p>${esc(id)} · 权重 ${esc(value.weight)} · 最低分 ${esc(value.minimum_score)}</p>`).join('')).join('')}`;
}
function savedSettingsGuidance(feedback){
 if(feedback.kind==='schedule'&&state.dailyOperations){
  const data=state.dailyOperations,plan=data.plans.find(p=>p.day===data.today);
  if(data.settings.revision>feedback.revision)return '其他窗口又更新了设置，请核对当前版本。';
  if(dailyPlanFrozen(plan))return '今天已接受的任务保留原目标和版本。修改会用于后续计划。';
  if(plan&&plan.schedule_revision!==feedback.revision)
   return data.settings.enabled?'定时派发仍开启。请核对今天的执行时间和使用的模板版本。':
    '今天的计划仍使用原设置。点击「重新生成今日计划」后核对新版本，生成不会派发任务。';
 }
 return '后续任务将使用当前设置，已提交的任务保留原版本。';
}
function operationSettingsFeedback(){
 const f=state.operationSettingsFeedback;if(!f||!operationSettingsContextCurrent(f))return '';
 return `<section id="operation-settings-feedback" class="resource-feedback" role="status" tabindex="-1"><div><strong>${esc(f.title)} · ${f.observed?'当前设置与本次修改一致':'已保存'} · v${esc(f.revision)}</strong><p>${f.refreshing?'正在更新页面…':f.error?'设置结果已确认，页面读取未完成。可以重试读取，无需再次保存。':esc(savedSettingsGuidance(f))}</p></div><div class="toolbar">${f.error?'<button type="button" class="button secondary" data-operation-settings-refresh>重试读取</button>':''}<button type="button" class="text-button" data-operation-settings-dismiss>收起</button></div></section>`;
}
async function refreshOperationSettingsFeedback(f){
 if(f!==state.operationSettingsFeedback||!operationSettingsContextCurrent(f)||f.refreshing)return;
 f.refreshing=true;f.error='';if(typeof render==='function')render();
 try{await loadOperations({force:true});if(state.view==='evaluations'&&state.evaluationHistory?.error)throw Error('评测页面读取未完成');}
 catch(error){if(f===state.operationSettingsFeedback&&operationSettingsContextCurrent(f))f.error=error.message;}
 finally{f.refreshing=false;if(f===state.operationSettingsFeedback&&operationSettingsContextCurrent(f)&&typeof render==='function')render();}
}
async function acceptOperationSettings(s,saved,observed=false){
 if(!operationSettingsCurrent(s))return;
 // The write (or a read of matching current settings) is already confirmed.
 // Accept it before attempting any independent page reads.
 state.operationsRequest=(state.operationsRequest||0)+1;
 if(s.spec.kind==='schedule'&&state.dailyOperations&&state.dailyOperations.settings.revision<=saved.revision){
  const upcoming=Array.isArray(state.dailyOperations.upcoming)?[]:undefined;
  state.dailyOperations={...state.dailyOperations,settings:saved,upcoming,next_run_at:null,catch_up_pending:false};
  const action=state.dailyActionFeedback;
  if(action?.phase==='confirmed'&&!action.reading&&!action.error)state.dailyActionFeedback=null;
 }
 if(s.spec.kind==='policy'){
  if(typeof invalidateEvaluationHistory==='function')invalidateEvaluationHistory(evaluationHistoryScope());
  // A changed window invalidates the aggregate as well as the report page.
  state.evaluations=null;
 }
 if(s.spec.kind==='role'){
  state.agentListRequest=(state.agentListRequest||0)+1;
  state.agents=(state.agents||[]).map(a=>a.id===saved.agent_id?{...a,revision:saved.revision,evaluation_config:saved.config}:a);
 }
 if(s.spec.base)dailyDrafts.finish(s);
 s.phase='saved';s.form.dataset.initialSnapshot=operationFormSnapshot(s.form);s.dialog.close();
 const f={...operationSettingsContext(),title:s.title,revision:saved.revision,kind:s.spec.kind,observed,error:'',refreshing:false};state.operationSettingsFeedback=f;
 state.fingerprint='';if(typeof render==='function')render();$('#operation-settings-feedback')?.focus({preventScroll:true});
 await refreshOperationSettingsFeedback(f);
}
function operationSettingsError(s,message){s.error.textContent=message;s.error.hidden=false;s.error.focus();}
function operationSettingsFreeze(s){
 if(s.phase==='editing'){for(const field of s.frozen||[])field.disabled=false;s.frozen=[];return;}
 s.frozen=s.frozen||[];
 for(const field of s.form.querySelectorAll('input,select,textarea,#daily-task-add,#daily-task-undo,[data-remove-daily-task],[data-days-preset],#daily-date-editor button'))if(!field.disabled){field.disabled=true;s.frozen.push(field);}
}
async function checkOperationSettings(s,applyMerge=false){
 if(!operationSettingsCurrent(s)||s.busy||!s.attempt)return;
 s.busy=true;s.dialog.dataset.saving='true';s.check.disabled=true;s.check.setAttribute('aria-busy','true');
 if(s.merge)updateDailyMergeActions(s);
 let focusAfterCheck;
 try{
  const packet=await api(s.spec.path,undefined,15000,true,{workspace:s.workspace,requireSession:s.spec.kind==='schedule'});if(!operationSettingsCurrent(s))return;
  const current=s.spec.kind==='schedule'?packet.settings:packet,data=operationSettingsValues(s,current);
  if(s.spec.base)checkDailyMergeRevision(s,current);
  if(!s.spec.recovery?.incoming&&operationSettingsComparable(data)===operationSettingsComparable(s.attempt)&&data.revision>s.attempt.revision){await acceptOperationSettings(s,current,true);return;}
  if(s.spec.base&&data.revision>s.attempt.revision){
   focusAfterCheck=await reviewDailyMerge(s,packet,applyMerge);
  }else if(data.revision===s.attempt.revision){
   const issue=s.spec.kind==='schedule'&&s.form.querySelector('#daily-task-fields')?await refreshDailyPins(s):-1;
   if(!operationSettingsCurrent(s))return;
   s.phase='editing';s.check.hidden=true;s.latest.hidden=true;
   operationSettingsError(s,issue<0?'当前仍为原版本，本次输入已保留，可以再次保存。若原请求随后完成，版本检查会阻止重复写入。':
    '本次输入已保留。任务 '+(issue+1)+' 的固定版本已不可用，请重新选择智能体并核对授权。');
   if(issue>=0)queueMicrotask(()=>{if(operationSettingsCurrent(s))focusDailyAgent(issue);});
  }
  else{s.phase='conflict';s.latest.innerHTML=`<h3>当前设置 · v${esc(data.revision)}</h3><p>上方保留本次输入。请核对差异，关闭后重新打开设置可载入当前版本。</p>${operationSettingsSummary(s.spec.kind,current)}`;s.latest.hidden=false;operationSettingsError(s,'当前设置已变化，请先核对下方当前版本。本次输入仍保留，尚未覆盖当前设置。');}
 }catch(error){
  if(operationSettingsCurrent(s))operationSettingsError(s,
   (s.merge?'核对未完成，已保留本页草稿和选择。请再次点「合并后继续编辑」。':'核对未完成，本次输入已保留。请重试核对当前设置。')+(error.message||''));
 }
 finally{
  s.busy=false;
  s.check.disabled=false;
  s.check.removeAttribute('aria-busy');
  if(operationSettingsCurrent(s)){
   if(s.merge)updateDailyMergeActions(s);
   operationSettingsFreeze(s);
   s.button.disabled=s.phase!=='editing';
   s.dialog.dataset.saving='false';
   focusAfterCheck?.();
   if(s.spec.base)dailyDrafts.afterCheck(s);
  }
 }
}
function operationDialog(title,body,saveLabel,collect,spec={}){
 const dialog=ensureOperationDialog();if(dialog.open&&dialog.dataset.mode==='settings'){toast('请先完成或关闭当前设置。');return false;}
 evaluationRecordRequest++;evaluationRecordState=null;dialog.dataset.mode='settings';dialog.dataset.saving='false';
 dialog.setAttribute('aria-labelledby','operations-dialog-title');dialog.innerHTML=`<form id="operations-form"><div class="dialog-head"><h2 id="operations-dialog-title">${esc(title)}</h2><button type="button" class="icon-button" data-close aria-label="关闭">${icon('close')}</button></div>${body}<p id="operations-error" class="inline-error" role="alert" tabindex="-1" hidden></p><button type="button" class="button secondary" id="operations-check" hidden>核对当前设置</button><section id="operations-current" class="operation-current" aria-label="当前已保存设置" hidden></section><div class="dialog-foot"><button type="button" class="button secondary" data-close>取消</button><button type="submit" class="button primary">${esc(saveLabel)}</button></div></form>`;
 const form=$('#operations-form'),s={...operationSettingsContext(),id:++operationSettingsSequence,title,dialog,form,spec,phase:'editing',busy:false,attempt:null,button:form.querySelector('[type="submit"]'),error:$('#operations-error'),check:$('#operations-check'),latest:$('#operations-current')};operationSettingsSession=s;
 s.check.onclick=()=>checkOperationSettings(s);
 if(spec.base)dailyDrafts.attach(s);
 form.onsubmit=async event=>{
  event.preventDefault();if(operationSettingsSession!==s||!dialog.open||dialog.dataset.mode!=='settings')return;
  if(!operationSettingsContextCurrent(s)){operationSettingsError(s,'页面、工作空间或身份已变化。请关闭此窗口后重新打开设置。');return;}
  if(s.busy||s.phase!=='editing'||(s.rebased||s.spec.recovery)&&s.spec.snapshot()===form.dataset.initialSnapshot)return;
  s.busy=true;s.button.disabled=true;s.button.setAttribute('aria-busy','true');s.error.hidden=true;dialog.dataset.saving='true';let unlock=()=>{},submitted=false;
  try{
   s.attempt=structuredClone(collect(form));
   unlock=typeof lockFormSubmission==='function'?lockFormSubmission(form):()=>{};
   const payload=JSON.stringify(s.attempt);
   if(spec.base)dailyDrafts.pending(s);
   submitted=true;
   const saved=await api(spec.path,s.attempt,15000,true,{workspace:s.workspace,payload});
   if(spec.kind==='schedule'&&(saved?.revision!==s.attempt.revision+1||
      operationSettingsComparable(saved)!==operationSettingsComparable(s.attempt)))throw Error('保存回执与本次设置不一致。');
   if(operationSettingsCurrent(s))await acceptOperationSettings(s,saved);
  }catch(error){
   if(!operationSettingsCurrent(s))return;
   const uncertain=submitted&&!(error.status>=400&&error.status<500);
   s.phase=uncertain?'uncertain':error.status===409?'conflict':'editing';s.check.hidden=s.phase==='editing';
   operationSettingsError(s,uncertain?'保存结果未确认，本次输入已保留。请先核对当前设置，再决定是否保存。':error.message||'设置未保存，请检查输入。');
  }finally{
   unlock();s.busy=false;s.button.disabled=s.phase!=='editing';s.button.removeAttribute('aria-busy');if(operationSettingsSession===s&&dialog.dataset.mode==='settings'){operationSettingsFreeze(s);dialog.dataset.saving='false';}
   if(spec.base&&operationSettingsCurrent(s))dailyDrafts.afterCheck(s);
  }
 };
 dialog.oncancel=e=>{e.preventDefault();requestOperationClose();};queueMicrotask(()=>{
  if(operationSettingsSession!==s||!dialog.open)return;
  form.dataset.initialSnapshot=spec.initialSnapshot??operationFormSnapshot(form);
  if(spec.base)dailyDrafts.ready(s);
 });dialog.showModal();dialog.querySelector('input,select,textarea,button')?.focus();return true;
}
function startDailyTemplate(agentId){
 if(state.view!=='daily'||!state.dailyOperations||state.routeHash!==location.hash||$('dialog[open]'))return;
 if(!state.agents.some(a=>!a.archived&&(!agentId||a.id===agentId)))return toast('智能体已变化，请先检查当前可用的智能体。');
 openScheduleSettings();
 if(!state.dailyTaskDraft.length){
  addDailyTemplate(agentId);
  // The shared dialog layout moves these fields into its scrollable body.
  // Restore focus after that move, while the same settings session is open.
  const editor=operationSettingsSession;
  queueMicrotask(()=>{if(operationSettingsCurrent(editor)&&canEditDailyTemplates())focusDailyTemplate(0);});
 }
}
function openScheduleSettings(repair=null,recovery=null){
 if($('#operations-dialog')?.open&&$('#operations-dialog').dataset.mode==='settings')return toast('请先完成或关闭当前设置。');
 const config=recovery?.draft||state.dailyOperations.settings;
 const spec={path:'/api/workspace-schedule',kind:'schedule',base:structuredClone(recovery?.base||config),recovery,
  opener:recovery?'resume-'+recovery.entry.key:repair?.opener||document.activeElement?.closest('.daily-page button')?.id};
 spec.snapshot=()=>dailyTemplateSnapshot(readDailyTemplateSettings(spec));
 if(recovery)spec.initialSnapshot=dailyTemplateSnapshot(spec.base);
 state.dailyTaskDraft=structuredClone(config.tasks);state.dailyTaskRemoval=null;
 operationDialog('每日计划设置',`<p class="field-help">填写目标，选择执行智能体的固定版本。${Array.isArray(state.dailyOperations.upcoming)?'重复日期按计划时区计算。':''}</p><details id="daily-schedule-options"><summary>执行时间与启动设置 <small>${config.enabled?config.daily_time+' · '+esc(config.timezone):'手动生成计划'}</small></summary><div class="form-grid"><label for="schedule-time">每日执行时间<input id="schedule-time" type="time" value="${esc(config.daily_time)}" required></label><label for="schedule-zone">时区<input id="schedule-zone" value="${esc(config.timezone)}" required maxlength="80"></label></div><label class="check-label"><input id="schedule-enabled" type="checkbox" ${config.enabled?'checked':''}><span>开启定时汇总与派发<small>设有模板时，跳过没有安排任务的日期。本地服务需保持运行。关闭后已接受的派发仍会继续。需要停止时请进入原任务。</small></span></label><label class="check-label"><input id="schedule-autostart" type="checkbox" ${config.auto_start?'checked':''}><span>派发后自动启动任务<small>未选中时，任务进入工作台，等待手动启动。</small></span></label></details><section class="daily-template-editor" aria-labelledby="daily-template-title"><div class="daily-template-toolbar"><div class="mini-heading"><h3 id="daily-template-title">每日任务模板 <small id="daily-template-count"></small></h3><button class="button secondary" type="button" id="daily-task-add">${icon('plus')}添加任务</button></div><label for="daily-template-jump" class="sr-only">查找并定位每日任务</label><select id="daily-template-jump" data-picker-search="true" aria-label="查找并定位每日任务"></select></div><div id="daily-task-fields"></div></section><p class="field-help">Agent 编辑后需重新选择并保存版本。相同目标已有未完成任务时会跳过新建。保存后将按目标和所选智能体的固定版本执行；模型会接收任务与该智能体范围内的上下文。</p>`, '保存计划设置',()=>readDailyTemplateSettings(spec),spec);
 $('#daily-task-add').onclick=()=>addDailyTemplate();renderDailyTaskFields();
 if(repair){
  const s=operationSettingsSession;
  if(repair.future)$('#operations-dialog-title').append(' · 仅用于后续计划');
  refreshFormControls();
  queueMicrotask(()=>{if(operationSettingsCurrent(s))focusDailyAgent(repair.index);});
 }
}
function captureDailyTasks(){
 $$('#daily-task-fields [data-daily-task]').forEach(row=>{const item=state.dailyTaskDraft[Number(row.dataset.dailyTask)];if(!item)return;
  const group=row.querySelector('.daily-weekdays');if(group)item.weekdays=dailyCheckedDays(group);
  if(state.dailyOperations.date_override_limit)item.date_overrides??={};
  for(const key of ['goal','change_id']){
   const field=row.querySelector('[data-task-field="'+key+'"]');
   if(field)item[key]=field.value;
  }
  const select=row.querySelector('select[data-task-field="agent_id"]');
  // An empty selection denotes an unavailable pinned revision.
  const revision=Number(select.selectedOptions[0]?.dataset.revision);
  const changed=select.value&&(item.agent_id!==select.value||item.agent_revision!==revision);
  if(changed){
   item.agent_id=select.value;
   item.agent_revision=revision;
  }
  for(const key of ['grant','consent','mcp_consent']){
   const field=row.querySelector('[data-task-field="'+key+'"]');
   if(changed)item[key]=false;
   else if(field)item[key]=field.checked;
  }
 });
}
function canEditDailyTemplates(){const s=operationSettingsSession;return !!(s&&operationSettingsCurrent(s)&&s.spec.kind==='schedule'&&s.phase==='editing'&&!s.busy);}
function focusDailyTemplate(index){
 const target=index==='settings'?$('#schedule-time'):$('#daily-goal-'+index);if(!target)return;if(index==='settings')$('#daily-schedule-options').open=true;
 target.focus({preventScroll:true});target.scrollIntoView({block:'center',behavior:'instant'});
}
function refreshDailyTemplateNavigation(){
 const select=$('#daily-template-jump');if(!select)return;
 syncDailyScheduleSummary();
 const tasks=state.dailyTaskDraft||[],overlaps=syncDailyOverlaps(tasks);
 const options='<option value="">查找或跳转到任务…</option><option value="settings">执行时间与启动设置</option>'+tasks.map((task,index)=>{
  const goal=$('#daily-goal-'+index)?.value??task.goal,title=goal.trim().replace(/\s+/g,' ');
  return `<option value="${index}">任务 ${index+1}${!$('#daily-agent-'+index)?.value?' · 待重选':overlaps[index].length?' · 同日同目标':''} · ${esc(title||'尚未填写目标')}</option>`;
 }).join('');
 if(select.innerHTML!==options)select.innerHTML=options;select.value='';
 const count=$('#daily-template-count');if(count)count.textContent=tasks.length+' / 16';
 const add=$('#daily-task-add');
 if(add){
  const available=state.agents.some(a=>!a.archived);
  add.disabled=tasks.length>=16||!available;
  add.textContent=tasks.length>=16?'已达 16 项上限':available?'添加任务':'暂无可用智能体';
 }
}
function addDailyTemplate(agentId){
 if(!canEditDailyTemplates())return;captureDailyTasks();if(state.dailyTaskDraft.length>=16)return;
 const agent=state.agents.find(a=>!a.archived&&(!agentId||a.id===agentId));if(!agent)return toast('请先创建一个可用的智能体。');
 state.dailyTaskRemoval=null;
 state.dailyTaskDraft.push({agent_id:agent.id,agent_revision:agent.revision,goal:'',change_id:'daily-'+crypto.randomUUID(),grant:false,consent:false,mcp_consent:false,execution_mode:'conversation'});
 renderDailyTaskFields();focusDailyTemplate(state.dailyTaskDraft.length-1);
}
function removeDailyTemplate(index){
 if(!canEditDailyTemplates()||!Number.isInteger(index)||index<0||index>=state.dailyTaskDraft.length)return;
 captureDailyTasks();state.dailyTaskRemoval={index,task:structuredClone(state.dailyTaskDraft[index])};state.dailyTaskDraft.splice(index,1);renderDailyTaskFields();
 const undo=$('#daily-task-undo');undo?.focus({preventScroll:true});undo?.scrollIntoView({block:'center',behavior:'instant'});
}
function undoDailyTemplateRemoval(){
 const removed=state.dailyTaskRemoval;if(!canEditDailyTemplates()||!removed||state.dailyTaskDraft.length>=16)return;
 captureDailyTasks();const index=Math.min(removed.index,state.dailyTaskDraft.length);state.dailyTaskDraft.splice(index,0,structuredClone(removed.task));state.dailyTaskRemoval=null;
 renderDailyTaskFields();focusDailyTemplate(index);
}
function syncDailyScheduleSummary(){
 const summary=$('#daily-schedule-options summary small');
 if(!summary)return;
 const enabled=$('#schedule-enabled').checked;
 const time=$('#schedule-time').value||'待设置时间',zone=$('#schedule-zone').value.trim()||'待设置时区';
 summary.textContent=(enabled?time+' · '+zone:'手动生成计划')+' · '+($('#schedule-autostart').checked?'派发后自动启动':'派发后手动启动');
}
function renderDailyTaskFields(){
 $('#daily-task-fields').innerHTML=state.dailyTaskDraft.map((t,index)=>{
  const agent=state.agents.find(a=>a.id===t.agent_id);
  const conversation=t.execution_mode==='conversation';
  const helper=conversation&&!dailyPinWarning(t,agent)?
   `<p class="field-help">${agent.runtime==='mock'?'此智能体使用离线运行，结果仅用于验证执行流程。':'按所选智能体的设置执行。'}运行后可在原任务继续对话。</p>`:'';
  return `<fieldset class="daily-task-field" data-daily-task="${index}">
   <legend>任务 ${index+1}</legend>
   ${dailyAgentField(t,index,agent)}
   <label for="daily-goal-${index}">${conversation?'每日任务目标':'每日目标'}
    <textarea id="daily-goal-${index}" data-task-field="goal" maxlength="2000" required rows="${conversation?3:2}" placeholder="描述需要完成的事情和期望结果">${esc(t.goal)}</textarea></label>
   ${conversation?'':`<label for="daily-change-${index}">变更 / 对象标识<input id="daily-change-${index}" data-task-field="change_id" value="${esc(t.change_id)}" required maxlength="100" pattern="[A-Za-z0-9][A-Za-z0-9_.\\-]*"></label>`}
   ${dailyAgentPermissions(t,agent)}${helper}
  </fieldset>`;
 }).join('')||(state.agents.some(a=>!a.archived)?'<p class="muted">添加模板后可按计划派发任务。没有模板时仍可汇总空间待办。</p>':'<p class="muted">请先关闭设置，创建智能体或恢复已归档的智能体，再添加每日任务。</p>');
 if(Array.isArray(state.dailyOperations.upcoming)){
  for(const row of $$('#daily-task-fields [data-daily-task]'))addDailyWeekdayFields(row,state.dailyTaskDraft[Number(row.dataset.dailyTask)]);
 }
 const removed=state.dailyTaskRemoval;if(removed){
  const chars=Array.from(removed.task.goal||'尚未填写目标'),title=chars.slice(0,100).join('')+(chars.length>100?'…':'');
  const notice=`<div id="daily-task-removal" class="daily-task-removal" role="status"><div><strong>已移除任务 ${removed.index+1}</strong><p>${esc(title)}</p><small>保存后生效；下次新增或移除任务前，可以撤销。</small></div><button id="daily-task-undo" type="button" class="button secondary" ${state.dailyTaskDraft.length>=16?'disabled':''}>撤销移除</button></div>`;
  const next=$('#daily-task-fields [data-daily-task="'+removed.index+'"]');if(next)next.insertAdjacentHTML('beforebegin',notice);else $('#daily-task-fields').insertAdjacentHTML('beforeend',notice);
 }
 refreshDailyTemplateNavigation();
}
function openEvaluationPolicy(){const p=state.evaluations.policy;operationDialog('评测设置',`<p class="muted">修改后的规则用于后续自动评测与手动补评。历史报告和提醒保留原评测依据。</p><div class="form-grid"><label for="evaluation-threshold">基础分数阈值<input id="evaluation-threshold" type="number" min="1" max="100" value="${p.threshold}" required></label><label for="evaluation-window">历史窗口（天）<input id="evaluation-window" type="number" min="1" max="365" value="${p.window_days}" required></label></div><label class="check-label"><input id="evaluation-automatic" type="checkbox" ${p.automatic?'checked':''}><span>任务结束后自动评测并提醒<small>基础验收失败始终提醒，即使总分高于阈值。</small></span></label>`, '保存评测设置',()=>({revision:p.revision,threshold:Number($('#evaluation-threshold').value),window_days:Number($('#evaluation-window').value),automatic:$('#evaluation-automatic').checked}),{path:'/api/evaluation-policy',kind:'policy'});}
document.addEventListener('click',e=>{
 const close=e.target.closest('#operations-dialog [data-close]');if(close&&$('#operations-dialog').dataset.saving==='true'){e.preventDefault();return;}
 if(e.target.closest('#daily-task-undo')){undoDailyTemplateRemoval();return;}
 const remove=e.target.closest('[data-remove-daily-task]');if(remove){removeDailyTemplate(Number(remove.dataset.removeDailyTask));return;}
 const action=e.target.closest('[data-operation]');if(action){if(action.dataset.operation==='schedule-start')startDailyTemplate();if(action.dataset.operation==='schedule-edit')openScheduleSettings();if(action.dataset.operation==='role-evaluation-edit')openRoleEvaluationSettings(state.selected||state.agents.find(a=>!a.archived)?.id).catch(error=>toast(error.message));if(action.dataset.operation==='policy-edit')openEvaluationPolicy();if(action.dataset.operation==='plan-generate')performDailyOperation(action,'generate');if(action.dataset.operation==='evaluate-history')performEvaluationHistory(action);return;}
 const dispatch=e.target.closest('[data-dispatch-plan]');if(dispatch)dispatchDailyPlan(dispatch);
 const record=e.target.closest('[data-view-evaluation]');if(record)openEvaluationRecord(record).catch(error=>toast(error.message));
 const acknowledge=e.target.closest('[data-acknowledge-alert]');if(acknowledge)acknowledgeEvaluationAlert(acknowledge);
});
// Leave the read-only record before changing routes, so its modal cannot cover the destination.
document.addEventListener('click',event=>{
 const link=event.target.closest('#operations-dialog a[href^="#/"]');if(!link||event.defaultPrevented||event.button>0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 const dialog=$('#operations-dialog');if(dialog.dataset.saving==='true'){event.preventDefault();return;}
 event.preventDefault();const [view,identity]=link.getAttribute('href').slice(2).split('/');dialog.close();navigate(view,identity?decodeURIComponent(identity):undefined);
});
document.addEventListener('change',e=>{
 if(e.target.id==='daily-template-jump'){
  const value=e.target.value;e.target.value='';if(typeof refreshFormControls==='function')refreshFormControls();
  if(canEditDailyTemplates()&&(value==='settings'||/^\d+$/.test(value)&&Number(value)<state.dailyTaskDraft.length))focusDailyTemplate(value);return;
 }
 if(e.target.id==='evaluation-agent-filter')navigate('evaluations',e.target.value||undefined);
 if(e.target.closest('#daily-task-fields select')){
  const row=e.target.closest('[data-daily-task]'),index=Number(row.dataset.dailyTask);
  for(const key of ['grant','consent','mcp_consent']){const field=row.querySelector('[data-task-field="'+key+'"]');if(field)field.checked=false;}
  captureDailyTasks();renderDailyTaskFields();focusDailyTemplate(index);
 }
});
document.addEventListener('input',event=>{
 if(event.target.matches?.('#schedule-zone,#daily-task-fields [data-task-field="goal"],#daily-task-fields [data-task-field="change_id"]')&&canEditDailyTemplates())refreshDailyTemplateNavigation();
 else if(event.target.closest?.('#daily-schedule-options')&&canEditDailyTemplates())syncDailyScheduleSummary();
});

document.addEventListener('click',e=>{if(e.target.closest('#operations-dialog [data-close]')){e.preventDefault();e.stopImmediatePropagation();requestOperationClose();}},true);

function operationReadScope(){return {workspace:state.workspaceId,tenant:state.meta?.tenant,principal:state.meta?.principal};}
function operationReadScopeCurrent(scope){const current=operationReadScope();return Object.keys(current).every(key=>scope[key]===current[key]);}
function evaluationRecordRouteCurrent(view){return operationReadScopeCurrent(view.scope)&&state.view===view.view&&location.hash===view.route&&state.routeVersion===view.routeVersion;}
function ensureOperationDialog(){
 let dialog=$('#operations-dialog');if(!dialog){dialog=document.createElement('dialog');dialog.id='operations-dialog';document.body.append(dialog);}
 if(!dialog.operationReadLifecycle){
  dialog.operationReadLifecycle=true;
  dialog.addEventListener('close',()=>{
   if(dialog.open)return;
   if(dialog.dataset.mode==='settings'&&operationSettingsSession?.spec.base)dailyDrafts.closed(operationSettingsSession);
   const view=evaluationRecordState;evaluationRecordState=null;evaluationRecordRequest++;
   const s=operationSettingsSession;
   // A background refresh may have replaced the native dialog's return target.
   if(dialog.dataset.mode==='settings'&&s?.spec.kind==='schedule'&&s.phase!=='saved'&&
      operationSettingsContextCurrent(s)&&!$('dialog[open]')&&
      (document.activeElement===document.body||dialog.contains(document.activeElement))){
    const opener=document.getElementById(s.spec.opener||'');
    (opener?.checkVisibility()?opener:$('#daily-settings'))?.focus({preventScroll:true});
   }
   if(view?.restoreFocus&&evaluationRecordRouteCurrent(view)&&!$$('dialog[open]').length)(view.opener?.isConnected?view.opener:$$('[data-view-evaluation]').find(button=>button.dataset.viewEvaluation===view.identity&&(button.dataset.evaluationOrigin||'alert')===view.origin)||$(view.origin==='history'?'#evaluation-history-title':'#evaluation-alert-title')||$('#content'))?.focus({preventScroll:true});
  });
 }
 dialog.oncancel=event=>{event.preventDefault();requestOperationClose();};return dialog;
}
function evaluationRecordCurrent(view,request){return evaluationRecordState===view&&request===evaluationRecordRequest&&view.dialog.open&&view.dialog.dataset.mode==='evaluation-record'&&evaluationRecordRouteCurrent(view);}
function discardStaleEvaluationRecord(view){if(evaluationRecordState===view&&view.dialog.open&&view.dialog.dataset.mode==='evaluation-record'&&!evaluationRecordRouteCurrent(view)){view.restoreFocus=false;view.dialog.close();}}
function renderEvaluationRecord(view){
 if(evaluationRecordState!==view||view.dialog.dataset.mode!=='evaluation-record')return;
 const dialog=view.dialog,activeId=document.activeElement?.id,opened=dialog.open;
 const body=view.loading?'<p role="status">'+(view.origin==='history'?'正在读取这次执行的评测明细…':'正在读取这条提醒对应的评测记录…')+'</p>':view.error?'<p class="inline-error" role="alert">读取失败：'+esc(view.error)+'</p>':evaluationDetail(view.report);
 dialog.innerHTML=`<div class="structured-dialog-form"><div class="dialog-head"><h2 id="operations-dialog-title">${view.origin==='history'?'执行评测明细':'提醒时的评测记录'}</h2><button id="evaluation-record-close" class="icon-button" data-close aria-label="关闭">${icon('close')}</button></div><div class="dialog-body" aria-busy="${view.loading}">${body}</div><div class="dialog-foot">${view.error||view.retrying?'<button id="evaluation-record-retry" type="button" class="button primary" data-evaluation-record-retry '+(view.loading?'aria-disabled="true" aria-busy="true"':'')+'>'+(view.loading?'正在读取…':'重试读取')+'</button>':''}${view.report?'<a id="evaluation-record-run" class="button secondary" href="#/workbench/'+encodeURIComponent(view.report.run_id)+'">查看原执行记录</a>':''}<button id="evaluation-record-close-bottom" class="button secondary" data-close>关闭记录</button></div></div>`;
 const retry=dialog.querySelector('[data-evaluation-record-retry]');if(retry)retry.onclick=()=>readEvaluationRecord(view);
 if(!opened){dialog.showModal();dialog.querySelector('button')?.focus();}
 else if(activeId?.startsWith('evaluation-record-')&&!$$('dialog[open]').some(other=>other!==dialog))($('#'+activeId)||dialog.querySelector('#evaluation-record-result')||dialog.querySelector('button'))?.focus({preventScroll:true});
}
async function readEvaluationRecord(view){
 if(evaluationRecordState!==view||view.dialog.dataset.mode!=='evaluation-record')return false;
 if(view.loading&&view.promise)return view.promise;
 const request=++evaluationRecordRequest;view.retrying=Boolean(view.error);view.loading=true;view.error='';view.report=null;renderEvaluationRecord(view);
 const promise=(async()=>{
  try{
   const report=await api('/api/agent-evaluations/'+encodeURIComponent(view.identity),undefined,15000,true,{workspace:view.scope.workspace,payload:undefined});
   if(!evaluationRecordCurrent(view,request)){discardStaleEvaluationRecord(view);return false;}
   if(report.id!==view.identity)throw Error('返回的评测与本次选择不一致，请重新读取。');
   view.loading=false;view.retrying=false;view.report=report;renderEvaluationRecord(view);return true;
  }catch(error){if(!evaluationRecordCurrent(view,request)){discardStaleEvaluationRecord(view);return false;}view.loading=false;view.retrying=false;view.error=error.message;renderEvaluationRecord(view);return false;}
 })();view.promise=promise;return promise;
}
async function openEvaluationRecord(button){
 if(button.disabled)return false;const dialog=ensureOperationDialog(),identity=button.dataset.viewEvaluation;
 if($$('dialog[open]').some(other=>other!==dialog)||(dialog.open&&dialog.dataset.mode!=='evaluation-record'))return false;
 if(dialog.open&&evaluationRecordState?.identity===identity&&evaluationRecordState.loading&&evaluationRecordRouteCurrent(evaluationRecordState))return evaluationRecordState.promise;
 const view={identity,opener:button,origin:button.dataset.evaluationOrigin||'alert',scope:operationReadScope(),view:state.view,route:location.hash,routeVersion:state.routeVersion,dialog,loading:false,error:'',report:null,restoreFocus:true};
 evaluationRecordState=view;dialog.dataset.mode='evaluation-record';dialog.dataset.saving='false';dialog.classList.add('structured-dialog');dialog.setAttribute('aria-labelledby','operations-dialog-title');return readEvaluationRecord(view);
}
if(typeof window!=='undefined')window.addEventListener('hashchange',()=>{const view=evaluationRecordState;if(view){evaluationRecordRequest++;view.restoreFocus=false;if(view.dialog.open&&view.dialog.dataset.mode==='evaluation-record')view.dialog.close();}});
function invalidateDailyTaskPermissions(target){
 const field=target.dataset?.taskField;
 if(!['goal','change_id'].includes(field))return;
 const row=target.closest('[data-daily-task]');if(!row)return;
 const task=state.dailyTaskDraft?.[Number(row.dataset.dailyTask)];
 for(const key of ['grant','consent','mcp_consent']){
  const permission=row.querySelector('[data-task-field="'+key+'"]');
  if(permission)permission.checked=false;
  if(task)task[key]=false;
 }
}
document.addEventListener('input',e=>invalidateDailyTaskPermissions(e.target));
document.addEventListener('compositionend',e=>invalidateDailyTaskPermissions(e.target));
async function openRoleEvaluationSettings(identity){
 if(!identity)throw Error('请先创建一个可用 Agent。');
 if($('#operations-dialog')?.open&&$('#operations-dialog').dataset.mode==='settings')return toast('请先完成或关闭当前设置。');
 const context=operationSettingsContext(),request=++roleSettingsRequest,sequence=operationSettingsSequence,record=evaluationRecordRequest;
 const current=()=>operationSettingsContextCurrent(context)&&request===roleSettingsRequest&&sequence===operationSettingsSequence&&record===evaluationRecordRequest;
 let data;try{data=await api('/api/agents/'+encodeURIComponent(identity)+'/evaluation-contract',undefined,15000,true,{workspace:context.workspace,payload:undefined});}catch(error){if(current())throw error;return;}if(!current())return;
 const config=structuredClone(data.config),contract=data.contract,names={identity:'身份与边界',responsibilities:'职责履行',standards:'标准达成',delivery:'任务交付'};
 operationDialog('岗位评测契约',`<p><strong>${esc(data.agent_name)} · Agent v${data.revision}</strong></p><p class="field-help">保存会生成新的 Agent 版本，后续任务冻结此契约。已提交任务继续使用原版本；每日模板需重新选择岗位版本。</p><dl class="facts">${fact('岗位身份',contract.identity.role)}${contract.identity.owner_team?fact('责任团队',contract.identity.owner_team):''}</dl><label for="job-evaluation-threshold">岗位基础阈值（留空跟随空间）<input id="job-evaluation-threshold" type="number" min="1" max="100" value="${config.threshold??''}"></label><p class="field-help">实际采用岗位与空间阈值中较严格的一项；必选验收、证据和能力边界检查不能通过权重绕过。</p><h3>评分维度 · 合计 <span id="job-weight-total">100</span> 分</h3><div class="form-grid">${Object.entries(config.weights).map(([key,value])=>`<label for="job-weight-${key}">${names[key]}<input id="job-weight-${key}" data-job-weight="${key}" type="number" min="1" max="97" value="${value}" required></label>`).join('')}</div><h3>职责评测</h3>${contract.responsibilities.map((d,i)=>`<fieldset class="daily-task-field"><legend>${esc(d.description)}</legend><p class="field-help">交付物：${esc(d.deliverable_ref)} · 按映射验收的达成率评分，并核对实际产物。</p><div class="form-grid"><label for="job-duty-weight-${i}">职责权重<input id="job-duty-weight-${i}" data-job-duty="${esc(d.id)}" type="number" min="1" max="100" value="${d.weight}" required></label><label for="job-duty-minimum-${i}">最低达成分数<input id="job-duty-minimum-${i}" data-job-duty-minimum="${esc(d.id)}" type="number" min="1" max="100" value="${d.minimum_score}" required></label></div></fieldset>`).join('')}<h3>执行标准评测</h3>${contract.standards.map((s,i)=>`<fieldset class="daily-task-field"><legend>${esc(s.ref)}</legend><p class="field-help">验收：${s.check_refs.map(c=>esc(checks[c]||c)).join('、')}</p><div class="form-grid"><label for="job-standard-weight-${i}">标准权重<input id="job-standard-weight-${i}" data-job-standard="${esc(s.ref)}" type="number" min="1" max="100" value="${s.weight}" required></label><label for="job-standard-minimum-${i}">最低达成分数<input id="job-standard-minimum-${i}" data-job-standard-minimum="${esc(s.ref)}" type="number" min="1" max="100" value="${s.minimum_score}" required></label></div></fieldset>`).join('')}`, '保存岗位新版本',()=>{
  config.threshold=$('#job-evaluation-threshold').value===''?null:Number($('#job-evaluation-threshold').value);
  $$('[data-job-weight]').forEach(e=>config.weights[e.dataset.jobWeight]=Number(e.value));
  $$('[data-job-duty]').forEach(e=>config.responsibilities[e.dataset.jobDuty].weight=Number(e.value));
  $$('[data-job-duty-minimum]').forEach(e=>config.responsibilities[e.dataset.jobDutyMinimum].minimum_score=Number(e.value));
  $$('[data-job-standard]').forEach(e=>config.standards[e.dataset.jobStandard].weight=Number(e.value));
  $$('[data-job-standard-minimum]').forEach(e=>config.standards[e.dataset.jobStandardMinimum].minimum_score=Number(e.value));
  if(Object.values(config.weights).reduce((a,b)=>a+b,0)!==100)throw Error('四项评分维度须合计 100 分。');
  return {revision:data.revision,config};
 },{path:'/api/agents/'+encodeURIComponent(identity)+'/evaluation-contract',kind:'role'});
}
document.addEventListener('input',e=>{if(e.target.matches?.('[data-job-weight]')){const sum=$$('[data-job-weight]').reduce((total,field)=>total+Number(field.value),0);$('#job-weight-total').textContent=String(sum);}});

function operationFormSnapshot(form){
 if(operationSettingsSession?.form===form&&operationSettingsSession.spec.snapshot)return operationSettingsSession.spec.snapshot();
 return JSON.stringify([...form.elements].filter(el=>['INPUT','SELECT','TEXTAREA'].includes(el.tagName)&&el.id!=='daily-template-jump'&&!el.closest?.('.select-popover')).map(el=>[el.id||el.name,el.type==='checkbox'?el.checked:el.value]));}
function requestOperationClose(){
 const dialog=$('#operations-dialog');if(!dialog?.open||dialog.dataset.saving==='true')return;
 if(dialog.dataset.mode==='evaluation-record'){evaluationRecordRequest++;dialog.close();return;}
 const session=operationSettingsSession,uncertain=session?.phase==='uncertain'||session?.copy?.awaiting,form=$('#operations-form');if(!uncertain&&(!form||!form.dataset.initialSnapshot||operationFormSnapshot(form)===form.dataset.initialSnapshot)){
  if(session?.spec.base)dailyDrafts.finish(session);
  dialog.close();return;
 }
 const confirm=$('#confirm-dialog'),button=$('#confirm-submit'),focus=document.activeElement;
 $('#confirm-title').textContent=uncertain?'关闭尚未确认的设置？':'放弃未保存的设置？';$('#confirm-body').innerHTML=uncertain?'<p>保存结果尚未确认。建议返回并核对当前设置；关闭会丢弃此处输入，已经写入的设置仍会保留。</p>':'<p>本次修改还没有保存。返回可继续编辑，放弃后保留原有设置。</p>';$('#confirm-error').hidden=true;button.disabled=false;button.className='button danger';button.textContent='放弃修改';
 let discarded=false;confirm.addEventListener('close',()=>{if(!discarded&&dialog.open)focus?.focus({preventScroll:true});},{once:true});button.onclick=()=>{
  discarded=true;confirm.close();
  if(operationSettingsSession===session){
   if(session?.spec.base)dailyDrafts.finish(session);
   dialog.close();
  }
 };confirm.showModal();confirm.querySelector('[data-close]')?.focus();
}

document.addEventListener('click',event=>{if(event.target.closest('[data-operation-settings-refresh]'))refreshOperationSettingsFeedback(state.operationSettingsFeedback);if(event.target.closest('[data-operation-settings-dismiss]')){state.operationSettingsFeedback=null;if(typeof render==='function')render();}});
