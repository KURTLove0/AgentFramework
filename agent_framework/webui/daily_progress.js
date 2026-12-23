'use strict';

// Only controls survive a round trip to the workbench. Each opening reads the
// current conversation headers and joins them to this exact plan revision.
const dailyProgressDialog=document.getElementById('daily-progress-dialog');
const progressField=id=>document.getElementById('daily-progress-'+id);
const progressGroups={all:'全部',action:'待处理',active:'进行中',success:'已完成',ended:'未成功'};
const progressPageSize=8;
let dailyProgressSession=null;
const progressGroup=dailyProgressModel.group;
function progressKey(plan){
 return JSON.stringify([plan.id,plan.day,plan.schedule_revision,plan.created_at,plan.dispatch?.state??plan.dispatch_state??null,
  plan.items.map(i=>[i.id,i.status,i.run_id,i.existing_run_id]),plan.pending_ids||plan.pending_runs.map(i=>i.run_id)]);
}
function progressReferences(plan){
 const rows=new Map();
 function reference(run,goal){
  if(!rows.has(run))rows.set(run,{goal,sources:new Set(),items:[]});
  return rows.get(run);
 }
 plan.items.forEach((item,index)=>{
  const run=item.run_id||item.existing_run_id;
  if(!run)return;
  const row=reference(run,item.task.goal);
  const number=/^daily-task-(\d+)$/.exec(item.id)?.[1]||index+1;
  row.sources.add(item.run_id?'dispatched':'reused');
  row.items.push({item,number,agent:dailyItemAgentName(item)});
 });
 for(const pending of plan.pending_runs){
  const row=reference(pending.run_id,pending.goal);
  row.sources.add('pending');
  row.pending=pending.status;
 }
 return rows;
}
function progressValid(data,plan){
 return !!data&&data.id===plan.id&&data.day===plan.day&&Number.isFinite(data.created_at)&&
  Number.isSafeInteger(data.schedule_revision)&&data.schedule_revision>=0&&
  dailyProgressModel.validTasks([data],data.tasks,labels);
}
function progressRecords(plan,tasks){
 const refs=progressReferences(plan);
 return tasks.map(task=>{
  const ref=refs.get(task.run_id),group=progressGroup(task.status);
  if(ref.pending&&ref.pending!==task.status)ref.sources.add('changed');
  const search=[task.name,ref.goal,task.run_id,task.active_run_id,task.status,labels[task.status],progressGroups[group],
   task.archived?'已归档':'',...ref.items.flatMap(({item,number,agent})=>[agent,item.agent_name,item.task.agent_id,item.id,'任务 '+number,item.task.goal])];
  return {...task,...ref,group,text:search.join(' ').toLocaleLowerCase()};
 });
}
function progressExcerpt(value,tokens){
 const term=tokens.find(t=>value.toLocaleLowerCase().includes(t));
 return term&&commandMatch(value,term)?.html||esc(value);
}
function progressItem(row,tokens,expanded){
 const {run_id:run,status,pending,items,turn}=row;
 const decisions=items.map(({number,item})=>'任务 '+number+(item.run_id?' 已派发':' 复用待办'));
 const source=decisions.length?decisions.join('、'):'空间待办';
 const changes=[];
 if(pending)changes.push('生成时'+(labels[pending]||pending));
 if(turn>1||row.root_status!==status)changes.push('首轮'+labels[row.root_status]);
 changes.push('第 '+turn+' 轮');
 if(row.queued_count)changes.push(row.queued_count+' 条排队');
 if(row.queue_paused&&status!=='QUEUE_PAUSED')changes.push('队列已暂停');
 if(row.archived)changes.push('已归档');
 const secondary=items[0]?.agent||'';
 const original=items.map(({item,number,agent})=>`<p>任务 ${number} · ${item.run_id?'已派发':'复用待办'} · ${esc(agent)} · v${esc(item.task.agent_revision)}
   ${item.reason?' · 当时的原因 · '+esc(item.reason):''}</p>${item.task.goal!==row.goal?`<p class="progress-goal" tabindex="0">${esc(item.task.goal)}</p>`:''}`).join('');
 return `<li data-progress-task="${esc(run)}" data-progress-status="${esc(status)}">
   <div class="progress-head"><span>${esc(source)}${secondary?' · '+progressExcerpt(secondary,tokens):''}</span>${statusPill(status)}</div>
   <a data-progress-open="${esc(run)}" href="#/workbench/${encodeURIComponent(run)}"><strong>${progressExcerpt(row.name||row.goal,tokens)}</strong>${icon('arrow')}</a>
   <div class="progress-info">${esc(changes.join(' · '))}<span>${time(row.updated_at)} 更新</span></div>
   <details ${expanded.has(run)?'open':''}><summary>核对原目标和执行编号</summary>
    <div>${row.name?`<p>任务名称 · ${esc(row.name)}</p>`:''}
    <p class="progress-goal" tabindex="0" role="region" aria-label="原始目标">${esc(row.goal)}</p>
    ${original}
    <p>原任务 · <code>${esc(run)}</code> · 首轮${esc(labels[row.root_status])}</p>
    ${turn>1?`<p>第 ${turn} 轮 · <code>${esc(row.active_run_id)}</code></p>`:''}</div>
   </details></li>`;
}
function progressNotice(message){
 const notice=progressField('notice');
 delete notice.dataset.filterHint;
 notice.hidden=!message;notice.textContent=message;
}
function captureProgressExpanded(s){
 for(const detail of progressField('results').querySelectorAll('details')){
  const run=detail.closest('li').dataset.progressTask;
  if(detail.open)s.expanded.add(run);else s.expanded.delete(run);
 }
}
function focusProgressLink(link){
 if(!link)return;
 link.focus({preventScroll:true});link.scrollIntoView({block:'nearest',behavior:'instant'});
}
function renderProgress(s,{preserve=false,focusFirst=false}={}){
 const results=progressField('results'),top=results.scrollTop;
 const active=document.activeElement,focused=results.contains(active)&&active.closest('li');
 const anchor=focused?.dataset?.progressTask,kind=active.tagName;
 const offset=active.scrollTop;
 captureProgressExpanded(s);
 const query=progressField('query').value,source=progressField('source').value;
 const tokens=dailyTokens(query),matches=[],counts={all:0,action:0,active:0,success:0,ended:0};
 for(const row of s.rows||[]){
  if(source!=='all'&&!row.sources.has(source)||!dailyTextMatches(row.text,tokens))continue;
  counts.all++;counts[row.group]++;
  if(s.filter==='all'||row.group===s.filter)matches.push(row);
 }
 for(const key in counts){
  const button=progressField('filter-'+key);
  button.setAttribute('aria-pressed',String(key===s.filter));
  button.querySelector('span').textContent=s.rows?counts[key]:'–';
 }
 const pages=Math.ceil(matches.length/progressPageSize),back=s.rows&&s.back;
 const target=back?.run||(preserve&&anchor);
 if(target){
  const index=matches.findIndex(r=>r.run_id===target);
  if(index>=0)s.page=Math.floor(index/progressPageSize);
  else{
   progressNotice('刚才查看的任务已不符合当前筛选条件。可清除条件后查看。');
   progressField('notice').dataset.filterHint='true';
  }
  s.back=null;
 }
 s.page=Math.max(0,Math.min(pages-1,s.page));
 const start=s.page*progressPageSize;
 progressField('prev').disabled=!s.page;
 progressField('next').disabled=s.page+1>=pages;
 progressField('pager').hidden=pages<=1;
 progressField('page').textContent=pages?`${s.page+1} / ${pages}`:'';
 progressField('count').textContent=s.rows?`显示 ${matches.length} / ${s.rows.length} 个任务 · ${s.readTime} 读取`:'';
 if(!s.rows){
  if(anchor)progressField('refresh').focus({preventScroll:true});
  results.replaceChildren();return;
 }
 results.innerHTML=matches.length?'<ul>'+matches.slice(start,start+progressPageSize).map(row=>progressItem(row,tokens,s.expanded)).join('')+'</ul>':
  '<p class="progress-empty">'+(s.rows.length?'没有符合条件的任务。试试其他状态或清除条件。':'计划中还没有关联任务。')+'</p>';
 results.scrollTop=back?.top??(preserve?top:0);
 if(focusFirst)focusProgressLink(results.querySelector('a'));
 else if(target&&(anchor||document.activeElement===progressField('query'))){
  const row=[...results.querySelectorAll('li')].find(li=>li.dataset.progressTask===target);
  const el=row?.querySelector(kind==='SUMMARY'?'summary':kind==='P'?'.progress-goal':'a');
  if(kind==='P'&&el)el.scrollTop=offset;
  focusProgressLink(el||progressField('query'));
 }
}

function currentProgress(s){
 return dailyProgressSession===s&&dailyProgressDialog.open&&operationSettingsContextCurrent(s)&&location.hash===state.routeHash;
}
function progressBusy(s,busy){
 s.busy=busy;
 progressField('report').disabled=!!s.stale;
 progressField('results').setAttribute('aria-busy',String(busy));
 const button=progressField('refresh');
 button.setAttribute('aria-disabled',String(busy));
 button.textContent=s.stale?'刷新计划':busy?'读取中…':'刷新进展';
}
function invalidateProgress(s){
 s.stale=true;s.rows=null;s.back=null;
 s.controller?.abort();progressBusy(s,false);
 renderProgress(s);
 progressNotice('计划已更新，请刷新计划后重新查看任务进展。');
}
async function readProgress(s){
 if(s.busy||s.stale||!currentProgress(s))return;
 s.controller=new AbortController();
 progressBusy(s,true);
 if(!s.rows)progressNotice('正在读取任务进展…');
 try{
  const data=await api('/api/daily-plans/'+encodeURIComponent(s.plan.id)+'/progress',undefined,15000,true,
   {workspace:s.workspace,requireSession:true,signal:s.controller.signal});
  if(!currentProgress(s)||s.stale)return;
  if(!progressValid(data,s.plan))throw new SyntaxError();
  if(progressKey(data)!==s.key){invalidateProgress(s);return;}
  s.rows=progressRecords(s.plan,data.tasks);
  s.readTime=new Date().toLocaleTimeString('zh-CN',{hourCycle:'h23'});
  progressNotice('');
  renderProgress(s,{preserve:true});
 }catch(error){
  if(!currentProgress(s)||s.stale)return;
  const transient=error.status>=500||[408,429].includes(error.status)||error.name==='TimeoutError'||
   error.name==='TypeError'&&/fetch|network|load failed/i.test(error.message);
  if(!transient){s.rows=null;renderProgress(s);}
  progressNotice(s.rows?`刷新失败，仍显示上次 ${s.readTime} 读取的进展。请稍后重试。`:
   [401,403,404].includes(error.status)?'无法访问这份计划或其中的任务，请核对工作空间和查看权限。':
   transient?'暂时无法读取任务进展，请稍后重试。':'任务进展数据不完整或无法核对，请重新读取。');
 }finally{
  if(currentProgress(s)&&!s.stale)progressBusy(s,false);
 }
}
function closeDailyProgress(restore=true){
 const s=dailyProgressSession;
 if(!s)return;
 dailyProgressSession=null;s.controller?.abort();
 if(dailyProgressDialog.open)dailyProgressDialog.close();
 for(const key of ['results','count','page','date','filters'])progressField(key).replaceChildren();
 progressNotice('');progressField('query').value='';progressField('source').value='all';
 if(restore&&operationSettingsContextCurrent(s)&&!$('dialog[open]')){
  (progressField('open')||document.getElementById('daily-plan-'+s.plan.id)||$('#content'))?.focus({preventScroll:true});
 }
}
function leaveDailyProgress(){
 closeDailyProgress(false);
 const nav=state.dailyPlanNavigation;
 if(!nav)return;
 nav.progressReturn=null;
 const back=nav.returnFocus;
 if(!back?.progress)return;
 const target='#/workbench/'+encodeURIComponent(back.run);
 if(!(state.routeHash===back.route&&location.hash===target||state.routeHash===target&&location.hash===back.route))nav.returnFocus=null;
}
function openDailyProgress(button,back=null){
 const plan=currentDailyPlan(button);
 if(!plan||$('dialog[open]'))return;
 const s={...operationSettingsContext(),plan,key:progressKey(plan),filter:back?.filter||'all',page:back?.page||0,
  expanded:new Set(back?.expanded),rows:null,back};
 dailyProgressSession=s;
 progressField('date').textContent=plan.day;
 progressField('query').value=back?.query||'';
 progressField('source').value=back?.source||'all';
 progressField('filters').setAttribute('data-action-group','');
 progressField('filters').innerHTML=Object.entries(progressGroups).map(([key,label])=>
  `<button class="daily-count" type="button" id="daily-progress-filter-${key}" data-progress-filter="${key}">${label} <span></span></button>`).join('');
 renderProgress(s);
 dailyProgressDialog.showModal();progressField('query').focus();
 if(back&&back.key!==s.key){invalidateProgress(s);return;}
 readProgress(s);
}
function syncDailyProgress(){
 const s=dailyProgressSession;
 if(s){
  if(!currentProgress(s)){closeDailyProgress(false);return;}
  const plan=currentDailyPlan(progressField('open'));
  if(!s.stale&&(!plan||progressKey(plan)!==s.key))invalidateProgress(s);
  return;
 }
 const back=state.dailyPlanNavigation?.progressReturn;
 if(!back||back.route!==state.routeVersion||state.view!=='daily')return;
 const button=progressField('open'),plan=currentDailyPlan(button);
 if(!plan)return;
 state.dailyPlanNavigation.progressReturn=null;
 if(plan.id===back.plan)openDailyProgress(button,back);
}
function changeProgressQuery(event){
 const s=dailyProgressSession;
 if(!s||event.isComposing)return;
 if(progressField('notice').dataset.filterHint)progressNotice('');
 s.page=0;s.back=null;renderProgress(s);
}
progressField('query').addEventListener('input',changeProgressQuery);
progressField('query').addEventListener('compositionend',changeProgressQuery);
progressField('source').addEventListener('change',changeProgressQuery);
document.addEventListener('click',event=>{
 const button=event.target.closest('#daily-progress-open');
 if(button)openDailyProgress(button);
});
dailyProgressDialog.addEventListener('cancel',event=>{event.preventDefault();closeDailyProgress();});
dailyProgressDialog.addEventListener('close',()=>{if(!dailyProgressDialog.open)closeDailyProgress();});
dailyProgressDialog.addEventListener('click',event=>{
 const s=dailyProgressSession;
 if(!s||!currentProgress(s))return;
 const button=event.target.closest('button');
 if(button===progressField('close')){closeDailyProgress();return;}
 if(button===progressField('refresh')){
  if(s.stale){closeDailyProgress();requestPageRefresh();}
  else readProgress(s);
  return;
 }
 if(button===progressField('clear')){
  progressField('query').value='';progressField('source').value='all';
  s.filter='all';changeProgressQuery(event);progressField('query').focus();return;
 }
 if(button?.dataset.progressFilter){
  s.filter=button.dataset.progressFilter;changeProgressQuery(event);return;
 }
 if(button===progressField('next')||button===progressField('prev')){
  s.page+=button===progressField('prev')?-1:1;
  renderProgress(s,{focusFirst:true});return;
 }
 const link=event.target.closest('a[data-progress-open]');
 if(!link||event.button!==0||event.ctrlKey||event.shiftKey||event.metaKey||event.altKey)return;
 captureDailyPlanDetails();captureProgressExpanded(s);
 const run=link.dataset.progressOpen,plan=s.plan.id;
 dailyPlanNavigation().returnFocus={route:state.routeHash,run,control:'daily-progress-open',plan,top:window.scrollY,
  progress:{key:s.key,plan,run,query:progressField('query').value,source:progressField('source').value,
   filter:s.filter,page:s.page,expanded:[...s.expanded],top:progressField('results').scrollTop}};
});
dailyProgressDialog.addEventListener('keydown',event=>{
 if(event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
 const links=[...progressField('results').querySelectorAll('a')],index=links.indexOf(event.target);
 const query=progressField('query');
 if(index<0&&event.target!==query||!links.length)return;
 if(event.key==='ArrowDown'||event.key==='ArrowUp'&&index>=0){
  event.preventDefault();
  const next=index+(event.key==='ArrowDown'?1:-1);
  if(next<0)query.focus();else focusProgressLink(links[next]);
 }else if(event.key==='Enter'&&event.target===query){
  event.preventDefault();links[0].click();
 }else if(event.key==='PageDown'||event.key==='PageUp'){
  event.preventDefault();progressField(event.key==='PageDown'?'next':'prev').click();
 }
});
