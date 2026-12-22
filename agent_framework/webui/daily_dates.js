'use strict';

// A date is a calendar key in the schedule's time zone. UTC here only gives us
// Gregorian arithmetic without browser-local offsets or daylight-saving jumps.
function dailyDateWeekday(day){
 return new Date(day+'T00:00:00Z').getUTCDay()||7;
}
function shiftDailyDate(day,offset){
 const date=new Date(day+'T00:00:00Z');
 date.setUTCDate(date.getUTCDate()+offset);
 return date.toISOString().slice(0,10);
}
function dailyPlanFrozen(plan){
 return !!plan&&(plan.items.some(item=>item.run_id)||['FAILED','PENDING'].includes(plan.dispatch?.state));
}
function dailyDateAdjustments(tasks,day){
 const result={included:[],excluded:[]};
 tasks.forEach((task,i)=>{
  const flag=task.date_overrides?.[day];
  if(flag!==undefined)result[flag?'included':'excluded'].push(i+1);
 });
 return result;
}
function dailyDateAdjustmentText({included,excluded}){
 return [included.length?'单独安排任务 '+included.join('、'):'',excluded.length?'跳过任务 '+excluded.join('、'):''].filter(Boolean).join('，');
}
function dailyTemplateDateLabel(task){
 const dates=task.date_overrides||{};
 return Object.keys(dates).sort().map(day=>day+(dates[day]?' 安排':' 跳过')).join('，');
}
function dailyTemplateDateInfo(task){
 const count=Object.keys(task.date_overrides||{}).length;
 return count?`<details class="daily-template-dates">
  <summary>另有 ${count} 个日期单独设置</summary>
  <p class="field-help">修改星期后，这些安排仍优先生效。可在「未来 7 天」中按日期调整。</p>
  <p>${esc(dailyTemplateDateLabel(task))}</p>
 </details>`:'';
}

function dailyDateEditorBody(data,day){
 const taskRows=data.settings.tasks.map((task,i)=>{
  const agent=state.agents.find(a=>a.id===task.agent_id);
  const goal=Array.from(task.goal),long=goal.length>100||task.goal.split('\n').length>3;
  return `<li>
   <label for="daily-date-task-${i+1}">
    <input type="checkbox" id="daily-date-task-${i+1}" data-date-task="${i+1}">
    <span class="daily-date-task-copy">
     <span class="daily-date-task-meta">任务 ${i+1} · ${esc(dailyRepeatLabel(task.weekdays))} · ${esc(agent?.name||task.agent_id)} · v${esc(task.agent_revision)}</span>
     <span class="daily-date-goal">${long?esc(goal.slice(0,96).join('').replace(/\s+/g,' '))+'…':esc(task.goal)}</span>
     <span data-date-overlap hidden></span>
    </span>
   </label>
   <div class="daily-date-state">
    <span id="daily-date-status-${i+1}"></span>
    <button type="button" class="text-button" data-date-default="${i+1}" aria-label="任务 ${i+1} 恢复每周安排">恢复常规</button>
   </div>
   ${long?`<details class="daily-date-full"><summary>查看完整目标</summary>
    <p tabindex="0" aria-label="任务 ${i+1} 的完整目标">${esc(task.goal)}</p></details>`:''}
  </li>`;
 }).join('');
 return `<div id="daily-date-editor">
  <div class="daily-date-tools">
   <div class="daily-date-picker">
    <label for="daily-date-input" class="sr-only">调整日期</label>
    <button type="button" id="daily-date-prev" class="daily-date-move older" aria-label="前一天">${icon('arrow')}</button>
    <input type="date" id="daily-date-input" min="${esc(data.today)}" max="9999-12-31" value="${esc(day)}" aria-describedby="daily-date-note" required>
    <button type="button" id="daily-date-next" class="daily-date-move newer" aria-label="后一天">${icon('arrow')}</button>
    <button type="button" id="daily-date-today" class="text-button">今天</button>
   </div>
   <div class="daily-date-presets">
    <span class="daily-date-zone">${esc(data.settings.timezone)} · ${data.settings.enabled?'定时派发 '+esc(data.settings.daily_time):'手动生成计划'}</span>
    <button type="button" class="text-button" id="daily-date-jump">查看调整</button>
   </div>
  </div>
  <p class="field-help" id="daily-date-note" role="status"></p>
  <div id="daily-date-expired" class="daily-draft-alert" hidden>
   <span role="status"></span>
   <button type="button" class="text-button" id="daily-date-revert-expired">放弃过期修改</button>
  </div>
  <div class="daily-date-tools daily-date-actions">
   <h3 id="daily-date-count" aria-live="polite"></h3>
   <div class="daily-date-presets">
    <button type="button" id="daily-date-undo" class="text-button" hidden>撤销上次调整</button>
    <button type="button" id="daily-date-skip" class="text-button">跳过当天</button>
    <button type="button" id="daily-date-reset" class="text-button">整天恢复常规</button>
   </div>
  </div>
  <ul id="daily-date-tasks" aria-labelledby="daily-date-count">${taskRows}</ul>
  <details id="daily-date-range">
   <summary>连续跳过多天</summary>
   <div class="daily-date-range-fields">
    <label for="daily-date-until"><span id="daily-date-range-label"></span>
     <input type="date" id="daily-date-until" max="9999-12-31">
    </label>
    <button type="button" id="daily-date-apply-range" class="button secondary">跳过这段日期</button>
   </div>
   <p class="field-help">含起止两天，所有模板都将跳过这段日期，取代原有的单独安排。保存后生效。</p>
  </details>
  <p id="daily-date-error" class="inline-error" role="alert" tabindex="-1" hidden></p>
  <div class="daily-date-tools">
   <h3 id="daily-date-summary" aria-live="polite" tabindex="-1"></h3>
   <button type="button" class="text-button" id="daily-date-clear-past" hidden></button>
  </div>
  <ul id="daily-date-changes" aria-labelledby="daily-date-summary"></ul>
  <p class="field-help">每项任务最多单独设置 ${data.date_override_limit} 个日期。可切换日期继续修改，保存时一起生效。</p>
 </div>`;
}

function openDailyDateEditor(trigger,recovery=null){
 const data=recovery?{...state.dailyOperations,settings:recovery.base}:state.dailyOperations;
 const day=recovery?.day||trigger.dataset.dateDay;
 if(state.view!=='daily'||!data?.date_override_limit||!data.settings.tasks.length||$('dialog[open]'))return;
 if(!recovery&&(String(data.settings.revision)!==trigger.dataset.dateVersion||!data.upcoming.some(entry=>entry.day===day))){
  toast('计划设置已更新，请重新选择日期。');return;
 }
 const spec={path:'/api/workspace-schedule',kind:'schedule',opener:trigger.id,
  base:structuredClone(data.settings),dateLimit:data.date_override_limit,recovery};
 const draft=structuredClone(recovery?.draft||spec.base);
 const tasks=draft.tasks;
 for(const task of tasks){
  task.weekdays??=[...dailyDayPresets.all];
  task.date_overrides??={};
 }
 const dateValues=items=>JSON.stringify(items.map(t=>Object.entries(t.date_overrides||{}).sort(([a],[b])=>a.localeCompare(b))));
 const snapshot=()=>dateValues(tasks);
 let before=dateValues(spec.base.tasks);
 spec.initialSnapshot=before;
 spec.snapshot=()=>snapshot()+until.value;
 const undo=[];
 let previous=snapshot();
 let unapplied=false;
 const frozen=date=>dailyPlanFrozen(state.dailyOperations.plans.find(p=>p.day===date));
 const changed=date=>tasks.some((t,i)=>spec.base.tasks[i].date_overrides?.[date]!==t.date_overrides[date]);
 const allDates=()=>[...new Set([...tasks,...spec.base.tasks].flatMap(t=>Object.keys(t.date_overrides||{})))].sort();
 // A recovered copy can contain a date that was still editable yesterday.
 // Clearing old entries is supported. Adding or changing past entries isn't.
 const expired=()=>allDates().filter(date=>date<data.today&&tasks.some((t,i)=>
  Object.hasOwn(t.date_overrides,date)&&t.date_overrides[date]!==spec.base.tasks[i].date_overrides?.[date]));
 // Only the calendar changes here. Keep the original versions and permissions
 // even if an unrelated read replaces the main page while this dialog is open.
 const collect=()=>{
  if(before===snapshot())throw Error('请先调整日期。');
  if(expired().length)throw Error('草稿中有已过日期，请先处理过期修改。');
  unapplied=!!until.value&&!until.disabled;
  if(unapplied)throw Error('结束日期尚未应用。请先点击「跳过这段日期」，或清空结束日期。');
  if(allDates().some(date=>changed(date)&&date>=data.today&&(date<state.dailyOperations.today||frozen(date)))){
   throw Error('已调整的日期已过或任务已提交。请关闭后重新核对安排。');
  }
  return draft;
 };
 if(!operationDialog('按日期调整',dailyDateEditorBody(data,day),'保存日期调整',collect,spec))return;
 const session=operationSettingsSession,editor=$('#daily-date-editor');
 const input=$('#daily-date-input'),until=$('#daily-date-until'),range=$('#daily-date-range');
 spec.calendarDraft=()=>({day:input.value||day,until:until.value,draft});
 if(recovery?.until){range.open=true;until.value=recovery.until;}
 const note=$('#daily-date-note'),error=$('#daily-date-error'),changes=$('#daily-date-changes');
 const today=data.today,limit=data.date_override_limit;
 const current=()=>operationSettingsCurrent(session)&&session.phase==='editing'&&!session.busy;
 const valid=()=>!!input.value&&input.validity.valid;
 const editable=()=>valid()&&!frozen(input.value);
 spec.checkDates=(merged,remote,packet)=>{
  if(packet.today!==today||packet.date_override_limit!==limit)
   throw Error('计划日期或调整上限已变化，请重新打开日期编辑器。');
  for(const plan of packet.plans){
   if(!dailyPlanFrozen(plan)||plan.day<today)continue;
   if(merged.tasks.some((t,i)=>t.date_overrides[plan.day]!==remote.tasks[i].date_overrides?.[plan.day]))
    throw Error(plan.day+' 的任务已提交，请保留该日的已保存安排。');
  }
 };
 spec.applyDates=settings=>{
  // The merge model checks that template order and all non-calendar fields
  // still match before any date can be copied by position.
  draft.revision=settings.revision;
  settings.tasks.forEach((t,i)=>{tasks[i].date_overrides=t.date_overrides;});
  before=dateValues(spec.base.tasks);
  session.form.dataset.initialSnapshot=before;
  undo.length=0;
  previous=snapshot();
  return ()=>{
   update();
   note.textContent='已核对 v'+settings.revision+'。'+(before===previous?'与已保存安排一致。':'日期修改尚未保存。')+note.textContent;
   input.focus({preventScroll:true});
   input.scrollIntoView({block:'center',behavior:'instant'});
  };
 };
 function clearRangeError(){
  if(unapplied&&!until.value&&session.phase==='editing'){
   session.error.hidden=true;
   unapplied=false;
  }
 }
 const fail=message=>{
  error.textContent=message;error.hidden=false;error.focus();error.scrollIntoView({block:'nearest'});
 };
 function updateChanges(){
  const dates=allDates(),pending=dates.filter(changed),past=dates.filter(d=>d<today);
  const outdated=expired(),banner=$('#daily-date-expired');
  banner.hidden=!outdated.length;
  if(outdated.length)$('span',banner).textContent=outdated[0]+(outdated.length>1?' 等 '+outdated.length+' 天':'')+
    '已过期。请放弃这些新增或改动的安排，其他日期仍会保留。';
  const activeDates=dates.filter(d=>d>=today),clear=$('#daily-date-clear-past');
  clear.hidden=!past.length;
  const hasPast=tasks.some(t=>Object.keys(t.date_overrides).some(d=>d<today));
  clear.textContent=hasPast?'清除已过日期（'+past.length+'）':'撤销清除';
  $('#daily-date-summary').textContent=pending.length?'有 '+pending.length+' 个日期待保存':
    activeDates.length?'已调整 '+activeDates.length+' 个日期':'暂无日期调整';
  const top=changes.scrollTop;
  changes.innerHTML=activeDates.map(date=>{
   const text=dailyDateAdjustmentText(dailyDateAdjustments(tasks,date))||'恢复常规';
   return `<li><button type="button" data-adjust-day="${esc(date)}" ${input.value===date?'aria-current="date"':''}>
    <span>${esc(date)} · ${dailyWeekNames[dailyDateWeekday(date)-1]}</span>
    <span>${esc(text)}</span>${changed(date)?'<strong>待保存</strong>':''}</button></li>`;
  }).join('');
  changes.scrollTop=top;
  session.button.disabled=!pending.length||!valid()||outdated.length>0;
 }

 function update(){
  clearRangeError();
  const date=input.value,isValid=valid(),locked=!editable();
  const weekday=isValid?dailyDateWeekday(date):null;
  const version=snapshot();
  if(version!==previous){
   if(version===before)undo.length=0;
   else{
    undo.push({date,values:previous});
    if(undo.length>32)undo.shift();
   }
   previous=version;
  }
  $('#daily-date-undo').hidden=!undo.length;
  error.hidden=true;
  if(!isValid)note.textContent='请选择 '+today+' 或之后的有效日期。';
  else if(locked)note.textContent=(date===today?'今日':'当天')+'计划已提交，保留原安排。请选择其他日期。';
  else note.textContent='勾选当天要执行的任务。单独安排优先于每周设置。'+
    (date===today&&data.settings.enabled?'如果已到派发时间，保存后服务可能立即派发。':'');
  $('#daily-date-prev').disabled=!isValid||date<=today;
  $('#daily-date-next').disabled=!isValid||date>='9999-12-31';
  $('#daily-date-skip').disabled=locked;
  $('#daily-date-reset').disabled=locked||!tasks.some(t=>Object.hasOwn(t.date_overrides,date));
  until.disabled=locked;
  $('#daily-date-apply-range').disabled=locked;
  $('#daily-date-range-label').textContent=isValid?'从 '+date+' 跳过至':'结束日期';
  const included=[];
  tasks.forEach((task,i)=>{
   const field=$('#daily-date-task-'+(i+1)),rule=task.date_overrides[date];
   field.checked=isValid&&(rule??task.weekdays.includes(weekday));
   field.disabled=locked;
   if(field.checked)included.push(i+1);
   const status=$('#daily-date-status-'+(i+1));
   status.textContent=!isValid?'':rule===false?'单独跳过':rule===true?'单独安排':field.checked?'按周安排':'按周跳过';
   status.classList.toggle('is-adjusted',rule!==undefined);
   const reset=editor.querySelector('[data-date-default="'+(i+1)+'"]');
   reset.hidden=rule===undefined;reset.disabled=locked;
  });
  const overlaps=dailyOverlap.pairs(tasks,date,included);
  editor.querySelectorAll('[data-date-overlap]').forEach((label,i)=>{
   label.textContent=dailyOverlap.description(overlaps[i]);
   label.hidden=!label.textContent;
  });
  $('#daily-date-count').textContent=isValid?dailyWeekNames[weekday-1]+' · 安排 '+included.length+' / '+tasks.length+' 项':'选择日期';
  updateChanges();
 }
 function goTo(date){
  input.value=date;
  until.value='';
  update();
  input.focus({preventScroll:true});
  input.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 function skipThrough(end){
  const start=input.value;
  if(!end||end<start||end>'9999-12-31'||(end!==start&&!until.validity.valid)){
   fail('结束日期不能早于 '+start+'，请重新选择。');return;
  }
  const length=(Date.parse(end)-Date.parse(start))/86400000+1;
  if(!Number.isInteger(length)||length<1||length>limit){fail('最多可连续跳过 '+limit+' 天，请缩短日期范围。');return;}
  const dates=Array.from({length},(_,i)=>shiftDailyDate(start,i));
  if(dates.some(frozen)){fail('这段日期包含已提交的计划，请调整日期范围。');return;}
  // Validate the whole range first, so no row is changed on a partial failure.
  const index=tasks.findIndex(t=>new Set([...Object.keys(t.date_overrides),...dates]).size>limit);
  if(index!==-1){fail('任务 '+(index+1)+' 将超过 '+limit+' 个日期，请先清除已过日期或恢复部分日期。');return;}
  for(const task of tasks)for(const d of dates)task.date_overrides[d]=false;
  until.value='';
  update();
  if(length>1)note.textContent=start+' 至 '+end+' 共 '+length+' 天将跳过全部任务，保存后生效。';
 }
 input.addEventListener('input',()=>{if(current()){until.value='';update();}});
 until.addEventListener('input',()=>{if(current()){clearRangeError();error.hidden=true;}});
 editor.addEventListener('change',event=>{
  if(!current())return;
  const field=event.target;
  if(!field.dataset.dateTask||!editable())return;
  const task=tasks[Number(field.dataset.dateTask)-1],date=input.value;
  const regular=task.weekdays.includes(dailyDateWeekday(date));
  if(field.checked===regular)delete task.date_overrides[date];
  else if(!Object.hasOwn(task.date_overrides,date)&&Object.keys(task.date_overrides).length>=limit){
   field.checked=regular;
   fail('此任务已单独设置 '+limit+' 个日期，请清除已过日期或恢复部分日期后重试。');return;
  }else task.date_overrides[date]=field.checked;
  update();
 });
 editor.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button||button.disabled||!current())return;
  const date=input.value;
  if(button.dataset.adjustDay)return goTo(button.dataset.adjustDay);
  if(button.id==='daily-date-jump'){
   const summary=$('#daily-date-summary');
   summary.focus({preventScroll:true});summary.scrollIntoView({block:'start',behavior:'instant'});return;
  }
  if(button.id==='daily-date-undo'&&undo.length){
   const last=undo.pop();
   JSON.parse(last.values).forEach((entries,i)=>{tasks[i].date_overrides=Object.fromEntries(entries);});
   previous=last.values;
   return goTo(last.date>=today&&last.date<='9999-12-31'?last.date:today);
  }
  if(button.id==='daily-date-today')return goTo(today);
  if(button.id==='daily-date-revert-expired'){
   for(const date of expired())tasks.forEach((task,index)=>{
    if(!Object.hasOwn(task.date_overrides,date))return;
    const prior=spec.base.tasks[index].date_overrides?.[date];
    if(prior===undefined)delete task.date_overrides[date];
    else task.date_overrides[date]=prior;
   });
   update();
   input.focus({preventScroll:true});
   return;
  }
  if(button.id==='daily-date-prev')return goTo(shiftDailyDate(date,-1));
  if(button.id==='daily-date-next')return goTo(shiftDailyDate(date,1));
  if(button.id==='daily-date-clear-past'){
   const clear=tasks.some(t=>Object.keys(t.date_overrides).some(d=>d<today));
   if(!clear){
    const index=tasks.findIndex((task,i)=>{
     const past=Object.keys(spec.base.tasks[i].date_overrides||{}).filter(d=>d<today);
     return Object.keys(task.date_overrides).length+past.length>limit;
    });
    if(index!==-1){fail('撤销后任务 '+(index+1)+' 将超过 '+limit+' 个日期，请先恢复部分日期。');return;}
   }
   tasks.forEach((task,i)=>{
    for(const [key,value] of Object.entries(spec.base.tasks[i].date_overrides||{})){
     if(key>=today)continue;
     if(clear)delete task.date_overrides[key];
     else task.date_overrides[key]=value;
    }
   });
   update();return;
  }
  if(!editable())return;
  if(button.id==='daily-date-apply-range')return skipThrough(until.value);
  if(button.id==='daily-date-skip')return skipThrough(date);
  if(button.id==='daily-date-reset'){
   for(const task of tasks)delete task.date_overrides[date];
   update();input.focus({preventScroll:true});
  }else if(button.dataset.dateDefault){
   const number=Number(button.dataset.dateDefault);
   delete tasks[number-1].date_overrides[date];
   update();$('#daily-date-task-'+number).focus({preventScroll:true});
  }
 });
 // Enter in a date field should never implicitly submit a set of changes.
 editor.addEventListener('keydown',event=>{
  if(event.key!=='Enter'||event.target.type!=='date')return;
  event.preventDefault();
  if(event.target===until&&range.open)$('#daily-date-apply-range').click();
 });
 update();
 queueMicrotask(()=>{if(current())input.focus({preventScroll:true});});
}
document.addEventListener('click',event=>{
 const trigger=event.target.closest('#daily-date-edit');
 if(trigger?.isConnected)openDailyDateEditor(trigger);
});
