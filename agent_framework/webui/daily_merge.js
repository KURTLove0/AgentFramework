'use strict';

function readDailyTemplateSettings(spec){
 captureDailyTasks();
 return {revision:spec.base.revision,enabled:$('#schedule-enabled').checked,
  daily_time:$('#schedule-time').value,timezone:$('#schedule-zone').value,
  auto_start:$('#schedule-autostart').checked,tasks:state.dailyTaskDraft};
}

// The picker can show the same empty placeholder for several stale pins. Compare
// the draft itself, including fields with no control (dates, hidden permissions).
function dailyTemplateSnapshot(settings){
 return operationSettingsComparable({...settings,tasks:settings.tasks.map(t=>({
  weekdays:dailyDayPresets.all,date_overrides:{},...t
 }))});
}

// A tab copy does not survive every way of closing the browser. Protect
// unsubmitted input and pending receipts even when a copy was written.
window.addEventListener('beforeunload',event=>{
 const s=operationSettingsSession;
 if(!s?.spec.base||!s.dialog.open||s.dialog.dataset.mode!=='settings'||s.phase==='saved')return;
 dailyDrafts.flush(s);
 if(s.busy||s.phase==='uncertain'||s.copy?.awaiting||s.form.dataset.initialSnapshot!==s.spec.snapshot()){
  event.preventDefault();
  event.returnValue='';
 }
});

function checkDailyMergeRevision(s,current){
 const revision=state.dailyOperations?.settings?.revision;
 if(!Number.isSafeInteger(current?.revision)||
    current.revision<Math.max(s.spec.base.revision,s.merge?.remote.revision||0,revision||0)||
    current.revision===s.spec.base.revision&&operationSettingsComparable(current)!==operationSettingsComparable(s.spec.base)||
    current.revision===s.merge?.remote.revision&&operationSettingsComparable(current)!==operationSettingsComparable(s.merge.remote))
  throw Error('读取到的版本与已知设置不一致，请重新核对。');
}

function dailyMergeTiming(value){
 return (value.enabled?'定时派发':'手动派发')+' · '+value.daily_time+' '+value.timezone+
  (value.auto_start?' · 派发后自动启动':' · 派发后手动启动');
}
function dailyMergeTask(task,number){
 if(!task)return '<p class="merge-deleted">移除此模板</p>';
 const agent=state.agents.find(a=>a.id===task.agent_id);
 const permissions=[task.consent?'模型接收上下文':'',task.mcp_consent?'受控读取':'',task.grant?'创建模拟草稿':''].filter(Boolean);
 const dates=dailyTemplateDateLabel(task);
 return `<div class="merge-task">
  <p class="merge-goal" tabindex="0">${number?'任务 '+number+' · ':''}${esc(task.goal)}</p>
  <p>${esc(agent?.name||task.agent_id)} · v${task.agent_revision} · ${esc(dailyRepeatLabel(task.weekdays))}</p>
  ${dates?`<p class="merge-dates" tabindex="0">${esc(dates)}</p>`:'<p>无单独日期安排</p>'}
  <p>${task.execution_mode==='conversation'?'按目标执行':'业务对象 '+esc(task.change_id)} · ${permissions.length?'允许'+permissions.join('、'):'无预授权'}</p>
  <details><summary>核对标识</summary><p>智能体 ${esc(task.agent_id)}</p><p>任务 ${esc(task.change_id)}</p></details>
 </div>`;
}
function dailyMergeValue(entry,side){
 const value=entry[side];
 if(entry.kind==='date')return '<p>'+dailyMergeDateLabel(value)+'</p>';
 if(entry.kind==='timing')return `<p>${esc(dailyMergeTiming(value))}</p>`;
 if(entry.kind==='list')return value.map((t,i)=>dailyMergeTask(t,i+1)).join('')||'<p>无任务模板</p>';
 return dailyMergeTask(value,null);
}
function dailyMergeDateLabel(value){
 return value===null?'恢复每周安排':value?'单独安排':'单独跳过';
}
function dailyMergeCalendarRows(plan,entries){
 // A range can set up to 128 dates on each of 16 tasks. Keep decisions
 // first and group read-only adjustments without hiding their exact days.
 const decisions=[],groups=new Map();
 for(const entry of entries){
  const task=plan.remote.tasks[entry.number-1];
  if(entry.source==='choose'){
   decisions.push(dailyMergeEntryView(entry,task));
   continue;
  }
  const key=entry.number+'-'+entry.source;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(entry);
 }
 return decisions.join('')+[...groups.values()].map(rows=>{
  const {number,source}=rows[0],task=plan.remote.tasks[number-1];
  const side=source==='local'?'local':'remote';
  const label={local:'本页修改',remote:'已保存的修改',both:'两边修改一致'}[source];
  return `<section data-merge-entry="dates-${number}-${source}">
   <h4>任务 ${number} · ${rows.length} 天<span>${label}</span></h4>
   <p class="merge-goal" tabindex="0">${esc(task.goal)}</p>
   <div class="merge-dates" tabindex="0">${rows.map(row=>
    `<p>${esc(row.day)} · ${dailyMergeDateLabel(row[side])}</p>`).join('')}</div>
  </section>`;
 }).join('');
}
function dailyMergeEntryView(entry,task){
 const {id,kind,source}=entry;
 const number=entry.number??entry.remoteNumber??entry.localNumber;
 const title=kind==='timing'?'执行时间与启动设置':kind==='list'?'整份模板列表':
  kind==='date'?'任务 '+number+' · '+entry.day:
  (entry.base?'原任务 ':source==='remote'?'已保存版本新增任务 ':source==='local'?'本页新增任务 ':'新增任务 ')+number;
 const label={local:'保留本页修改',remote:'保留已保存的修改',both:'两边修改一致',choose:'请选择保留哪一份'}[source];
 const choice=(side,text)=>`<div class="merge-option" data-merge-side="${side}">
  <button type="button" class="button secondary" data-merge-choice="${side}" aria-pressed="false"
   aria-label="${title}，${text}">${text}</button>${dailyMergeValue(entry,side)}</div>`;
 const selected=source==='both'?'remote':source;
 return `<section data-merge-entry="${esc(id)}" data-merge-kind="${kind}" data-merge-number="${number??''}" data-merge-day="${esc(entry.day||'')}" aria-labelledby="merge-${esc(id)}">
  <h4 id="merge-${id}">${title}<span>${label}</span></h4>
  ${kind==='date'?`<p class="merge-goal" tabindex="0">${esc(task.goal)} · ${esc(dailyRepeatLabel(task.weekdays))}</p>`:''}
  ${kind==='task'&&task?'<p>合并全部日期会超过上限。请选择要保留的整份日期安排。</p>':''}
  ${kind==='task'&&source!=='choose'&&!entry[selected]?`<p class="merge-goal" tabindex="0">${esc(entry.base.goal)}</p>`:''}
  ${kind==='list'&&source==='choose'?'<p>模板顺序、标识或数量无法安全合并。请按整份列表选择，另一份的模板修改将不再保留。</p>':''}
  ${source==='choose'?`<div class="merge-options">${choice('local','保留本页草稿')}${choice('remote','保留已保存版本')}</div>`:
    dailyMergeValue(entry,selected)}
  ${entry.base||kind==='date'?`<details class="merge-base"><summary>查看打开时的设置</summary>${dailyMergeValue(entry,'base')}</details>`:''}
 </section>`;
}

function updateDailyMergeActions(s){
 const {plan,choices,apply,status,jump}=s.merge;
 const {pending,error,settings}=dailyMergeResult(plan,choices);
 apply.disabled=s.busy||!settings||!!error||!!pending.length;
 apply.setAttribute('aria-busy',String(s.busy));
 status.textContent=s.busy?'正在重新核对…':error||(pending.length?'':'可继续编辑，尚未保存');
 jump.hidden=s.busy||!pending.length;
 jump.textContent='还有 '+pending.length+' 处待选';
 jump.onclick=()=>{
  const first=s.latest.querySelector('[data-merge-entry="'+pending[0]+'"] [data-merge-choice]');
  first?.focus({preventScroll:true});
  first?.scrollIntoView({block:'center',behavior:'instant'});
 };
 for(const button of s.latest.querySelectorAll('[data-merge-choice]')){
  const id=button.closest('[data-merge-entry]').dataset.mergeEntry;
  button.disabled=s.busy;
  button.setAttribute('aria-pressed',String(choices[id]===button.dataset.mergeChoice));
 }
 const summary=$('#daily-merge-summary');
 if(settings)summary.textContent=settings.tasks.length+' 项任务 · '+dailyMergeTiming(settings)+
  (settings.enabled?'。到达执行时间后，保存可能立即派发。':'');
 summary.hidden=!settings;
}

function showDailyMerge(s,remote,plan){
 const stale=s.merge&&s.merge.remote.revision!==remote.revision;
 const choices=stale?{}:s.merge?.choices||{};
 const foot=s.form.querySelector('.dialog-foot');
 let controls=foot.querySelector('.merge-controls');
 if(!controls){
  controls=document.createElement('div');
  controls.className='merge-controls';
  controls.innerHTML=`<div role="status"><button type="button" class="text-button" id="daily-merge-jump" hidden></button><span id="daily-merge-status"></span></div>
   <button class="button primary" type="button" id="daily-merge-apply" disabled>合并后继续编辑</button>`;
  foot.append(controls);
 }
 const apply=$('#daily-merge-apply'),status=$('#daily-merge-status');
 const merge={plan,choices,remote,apply,status,jump:$('#daily-merge-jump')};
 s.merge=merge;
 s.phase='conflict';
 s.form.dataset.merging='true';
 s.error.hidden=true;
 s.check.hidden=true;
 s.latest.setAttribute('aria-label','核对两处修改');
 const entries=[...plan.entries].sort((a,b)=>Number(b.source==='choose')-Number(a.source==='choose'));
 const conflicts=entries.filter(e=>e.source==='choose').length;
 s.latest.innerHTML=`<div id="daily-merge">
   <h3 id="daily-merge-title" tabindex="-1">${stale?'已保存版本再次变化，请重新核对':'合并计划设置'} · v${s.spec.base.revision} → v${remote.revision}</h3>
   <p>${!conflicts?'两边的修改可以一起保留。':plan.calendar?'请核对有冲突的日期。':'两边修改了相同设置。模板的目标、日期和授权一起保留。'}合并只更新本页草稿。</p>
   ${plan.calendar?dailyMergeCalendarRows(plan,entries):entries.map(entry=>dailyMergeEntryView(entry)).join('')}
   <p id="daily-merge-summary" hidden></p>
   <details class="merge-saved"><summary>查看完整的已保存版本 v${remote.revision}</summary>${operationSettingsSummary('schedule',remote)}</details>
  </div>`;
 s.latest.hidden=false;
 s.latest.onclick=event=>{
  const button=event.target.closest('[data-merge-choice]');
  if(!button||!operationSettingsCurrent(s)||s.busy||s.merge!==merge)return;
  choices[button.closest('[data-merge-entry]').dataset.mergeEntry]=button.dataset.mergeChoice;
  updateDailyMergeActions(s);
 };
 apply.onclick=()=>{if(!apply.disabled&&s.merge===merge)void checkOperationSettings(s,true);};
 $('#daily-merge-title').focus({preventScroll:true});
 s.latest.closest('.dialog-body').scrollTop=0;
}

function clearDailyMerge(s){
 s.merge=null;
 s.latest.hidden=true;
 s.latest.onclick=null;
 s.latest.replaceChildren();
 s.error.hidden=true;
 s.form.querySelector('.merge-controls')?.remove();
 delete s.form.dataset.merging;
}

function syncMergedTemplate(s){
 if(!s.rebased||s.phase!=='editing'||!operationSettingsCurrent(s)||s.busy)return;
 const draft=readDailyTemplateSettings(s.spec);
 const changed=dailyTemplateSnapshot(draft)!==s.form.dataset.initialSnapshot;
 s.button.disabled=!changed;
 const result=$('#daily-merge-result');
 result.textContent='已载入 v'+s.spec.base.revision+'。'+(changed?'修改尚未保存。':'所选内容与已保存版本一致。')+
  dailyMergeTiming(draft)+(draft.enabled?'。已到执行时间时，保存可能立即派发。':'');
}

function offerCalendarMerge(s,current,plan){
 clearDailyMerge(s);
 s.phase='conflict';
 s.check.hidden=false;
 s.latest.setAttribute('aria-label','当前已保存设置');
 s.latest.innerHTML=`<h3>当前设置 · v${current.revision}</h3>
  ${plan?'<button type="button" class="button secondary" id="daily-merge-open-dates">对照并合并日期</button>':''}
  ${operationSettingsSummary('schedule',current)}`;
 s.latest.hidden=false;
 const open=$('#daily-merge-open-dates');
 if(open)open.onclick=()=>{
  if(s.busy||!operationSettingsCurrent(s)||!open.isConnected)return;
  showDailyMerge(s,current,plan);
  updateDailyMergeActions(s);
 };
 operationSettingsError(s,plan?'另一窗口已更新日期。可以对照两份安排，合并后继续编辑。':
  '执行设置或模板内容已变化，无法按原编号合并日期。本页草稿仍保留，请核对下方设置后重新打开日期编辑器。');
}

// Re-read both resources before changing the editing baseline. Each new
// comparison uses the original frozen attempt, never a partial selection.
async function reviewDailyMerge(s,packet,apply){
 const current=packet.settings;
 if(!apply||s.merge?.remote.revision!==current.revision){
  const plan=s.spec.applyDates?
   dailyCalendarMergePlan(s.spec.base,s.attempt,current,s.spec.dateLimit):
   dailyDrafts.reviewPlan(s,current);
  // The page behind the dialog should show the verified version even if
  // the user keeps the server copy and closes without saving.
  const selected=state.dailyOperations.plans.find(p=>p.id===s.selected);
  if(selected&&!packet.plans.some(p=>p.id===s.selected))packet.plans.push(selected);
  state.operationsRequest=(state.operationsRequest||0)+1;
  state.dailyOperations=packet;
  state.fingerprint='';
  render();
  if(s.spec.applyDates&&(!s.merge||!plan))offerCalendarMerge(s,current,plan);
  else showDailyMerge(s,current,plan);
  return;
 }
 const {settings,pending,error}=dailyMergeResult(s.merge.plan,s.merge.choices);
 if(!settings||pending.length||error)throw Error(error||'请先选择要保留的版本。');
 const catalog=await api('/api/agents?view=catalog',undefined,15000,true,
  {workspace:s.workspace,requireSession:true,signal:state.routeReads?.signal});
 if(!operationSettingsCurrent(s)||state.routeHash!==location.hash)return;
 checkDailyMergeRevision(s,current);
 acceptDailyCatalog(catalog);
 if(s.spec.applyDates){
  const issue=settings.tasks.findIndex(t=>dailyPinWarning(t,state.agents.find(a=>a.id===t.agent_id)));
  if(issue>=0)throw Error('任务 '+(issue+1)+' 的智能体已变化，请先在计划设置中修正模板。');
  s.spec.checkDates(settings,current,packet);
 }
 s.phase='editing';
 operationSettingsFreeze(s);
 s.spec.base=structuredClone(current);
 if(s.spec.recovery)s.spec.recovery.incoming=false;
 s.attempt=null;
 clearDailyMerge(s);
 if(s.spec.applyDates)return s.spec.applyDates(settings);
 $('#schedule-enabled').checked=settings.enabled;
 $('#schedule-time').value=settings.daily_time;
 $('#schedule-zone').value=settings.timezone;
 $('#schedule-autostart').checked=settings.auto_start;
 const options=$('#daily-schedule-options');
 $('summary small',options).textContent=settings.enabled?settings.daily_time+' · '+settings.timezone:'手动生成计划';
 state.dailyTaskDraft=settings.tasks;
 state.dailyTaskRemoval=null;
 renderDailyTaskFields();
 refreshFormControls();
 s.form.dataset.initialSnapshot=dailyTemplateSnapshot(current);
 let result=$('#daily-merge-result');
 if(!result){
  result=document.createElement('p');
  result.id='daily-merge-result';
  result.tabIndex=-1;
  result.setAttribute('role','status');
  options.before(result);
  const sync=()=>queueMicrotask(()=>syncMergedTemplate(s));
  for(const event of ['change','input'])s.form.addEventListener(event,sync);
  s.form.addEventListener('click',event=>{
   if(event.target.closest('#daily-task-add,#daily-task-undo,[data-remove-daily-task],[data-days-preset]'))sync();
  });
 }
 s.rebased=true;
 const first=settings.tasks.findIndex(t=>dailyPinWarning(t,state.agents.find(a=>a.id===t.agent_id)));
 // The caller unlocks the form in finally, after this async function resolves.
 return ()=>{
  if(!operationSettingsCurrent(s)||!canEditDailyTemplates())return;
  syncMergedTemplate(s);
  if(first>=0)focusDailyAgent(first);
  else{
   result.focus({preventScroll:true});
   result.closest('.dialog-body').scrollTop=0;
  }
 };
}
