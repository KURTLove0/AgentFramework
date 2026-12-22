'use strict';
// The service resolves calendar dates in the schedule's time zone. Keep dates as
// strings here so that the reader's browser cannot shift them into another day.
const dailyWeekNames=['周一','周二','周三','周四','周五','周六','周日'];
const dailyDayPresets={all:[1,2,3,4,5,6,7],weekdays:[1,2,3,4,5],weekend:[6,7]};
function dailyRepeatLabel(days=dailyDayPresets.all){
 switch(days.join(',')){
  case '1,2,3,4,5,6,7':return '每天';
  case '1,2,3,4,5':return '周一至周五';
  case '6,7':return '周六和周日';
  case '':return '请至少选择一天';
  default:return days.map(d=>dailyWeekNames[d-1]).join('、');
 }
}
function dailyScheduleDays(settings){
 const days=new Set(settings.tasks.flatMap(task=>task.weekdays??dailyDayPresets.all));
 return days.size?dailyRepeatLabel([...days].sort()):'每天';
}
function dailyCheckedDays(group){
 return [...group.querySelectorAll('input:checked')].map(field=>Number(field.value));
}
function syncDailyWeekdays(group){
 const days=dailyCheckedDays(group),text=dailyRepeatLabel(days);
 const summary=group.querySelector('[data-repeat-summary]'),first=group.querySelector('input');
 summary.textContent=text;
 summary.classList.toggle('inline-error',!days.length);
 first.setCustomValidity(days.length?'':text);
 if(days.length)first.removeAttribute('aria-invalid');
 else first.setAttribute('aria-invalid','true');
}
function addDailyWeekdayFields(row,task){
 const index=row.dataset.dailyTask,days=task.weekdays??dailyDayPresets.all;
 const choices=dailyWeekNames.map((name,i)=>`<label for="daily-weekday-${index}-${i+1}">
  <input type="checkbox" id="daily-weekday-${index}-${i+1}" value="${i+1}" aria-describedby="daily-repeat-${index}" ${days.includes(i+1)?'checked':''}>${name}</label>`).join('');
 row.querySelector('[data-task-field="goal"]').closest('label').insertAdjacentHTML('afterend',`
  <div class="daily-weekdays" id="daily-weekdays-${index}" role="group" aria-labelledby="daily-days-label-${index}">
   <div class="daily-days-head">
    <div><strong id="daily-days-label-${index}">重复日期</strong> <span id="daily-repeat-${index}" data-repeat-summary aria-live="polite"></span></div>
    <div class="daily-day-presets"><button type="button" class="text-button" data-days-preset="all">每天</button>
     <button type="button" class="text-button" data-days-preset="weekdays">周一至周五</button>
     <button type="button" class="text-button" data-days-preset="weekend">周末</button></div>
   </div><div class="daily-day-choices">${choices}</div>
   ${dailyTemplateDateInfo(task)}
  </div>`);
 const group=row.querySelector('.daily-weekdays');
 group.addEventListener('change',()=>{
  syncDailyWeekdays(group);
  refreshDailyTemplateNavigation();
 });
 group.addEventListener('click',event=>{
  const preset=event.target.closest('[data-days-preset]')?.dataset.daysPreset;
  if(!preset||!canEditDailyTemplates())return;
  for(const field of group.querySelectorAll('input'))field.checked=dailyDayPresets[preset].includes(Number(field.value));
  syncDailyWeekdays(group);
  refreshDailyTemplateNavigation();
 });
 syncDailyWeekdays(group);
}
function syncDailyOverlaps(tasks){
 const rows=$$('#daily-task-fields [data-daily-task]');
 const start=dailyOverlap.today(state.dailyOperations,$('#schedule-zone').value);
 // Read the open form without committing permission changes or overwriting
 // the draft. An unavailable pinned Agent leaves the select empty.
 const draft=rows.map((row,index)=>{
  const group=row.querySelector('.daily-weekdays');
  return {...tasks[index],agent_id:row.querySelector('[data-task-field="agent_id"]').value,
   goal:row.querySelector('[data-task-field="goal"]').value,
   change_id:row.querySelector('[data-task-field="change_id"]')?.value,
   weekdays:group?dailyCheckedDays(group):tasks[index].weekdays};
 });
 const matches=dailyOverlap.pairs(draft,start);
 const active=document.activeElement?.closest('#daily-task-fields :is(textarea,input,button)');
 const before=active?.getBoundingClientRect().top;
 rows.forEach((row,index)=>{
  const linked=matches[index],goal=row.querySelector('[data-task-field="goal"]');
  let note=row.querySelector('[data-daily-overlap]');
  if(!linked.length){
   if(note){note.remove();goal.removeAttribute('aria-describedby');}
   return;
  }
  if(!note){
   note=document.createElement('div');
   note.dataset.dailyOverlap='';note.id='daily-overlap-'+index;
   note.setAttribute('role','note');
   goal.setAttribute('aria-describedby',note.id);
   goal.closest('label').after(note);
  }
  const standard=draft[index].execution_mode==='conversation'&&linked.every(r=>draft[r.number-1].execution_mode==='conversation');
  const text=standard?'派发时会复用同一任务。可调整重复日期。':'涉及业务对象，派发前请核对实际复用范围。';
  const signature=JSON.stringify([standard,linked]);
  if(note.dataset.matches!==signature){
   const buttons=linked.map(({number,date})=>
    '<button class="text-button" type="button" data-overlap-jump="'+number+'" aria-label="查看任务 '+number+'，首次重合 '+esc(date)+'">任务 '+number+' · '+esc(date)+'</button>').join('');
   note.dataset.matches=signature;
   note.innerHTML='<strong>同日同目标</strong> '+text+'<div><span>首次重合</span>'+buttons+'</div>';
  }
 });
 // Inserting a notice above the current input must not move the caret out of view.
 if(active?.isConnected){
  const body=active.closest('.dialog-body');
  if(body)body.scrollTop+=active.getBoundingClientRect().top-before;
 }
 return matches;
}
document.addEventListener('click',event=>{
 const jump=event.target.closest('#daily-task-fields [data-overlap-jump]');
 if(jump?.isConnected&&canEditDailyTemplates())focusDailyTemplate(Number(jump.dataset.overlapJump)-1);
});
function dailyOffDay(data){
 return data.settings.tasks.length>0&&data.upcoming?.find(day=>day.day===data.today)?.template_numbers.length===0;
}
function dailyWeekToggle(data){
 if(!data.settings.tasks.length||!data.upcoming?.length)return '';
 return `<button class="button secondary" id="daily-week-toggle" aria-expanded="${!!dailyPlanNavigation().weekOpen}" aria-controls="daily-week">${icon('calendar')}未来 7 天</button>`;
}
function dailyWeekDetails(data,day){
 const today=day.day===data.today,plan=today&&data.plans.find(p=>p.day===day.day);
 const changed=plan&&plan.schedule_revision!==data.settings.revision;
 const adjustments=dailyDateAdjustmentText(dailyDateAdjustments(data.settings.tasks,day.day));
 const overlaps=dailyOverlap.pairs(data.settings.tasks,day.day,day.template_numbers);
 const rows=day.template_numbers.map(number=>{
  const task=data.settings.tasks[number-1];
  const agent=state.agents.find(a=>a.id===task.agent_id);
  return `<li data-week-template="${number}">
   <div><small>任务 ${number} · ${task.date_overrides?.[day.day]?'单独安排':esc(dailyRepeatLabel(task.weekdays))} · ${esc(agent?.name||task.agent_id)} · v${esc(task.agent_revision)}</small>
    <p>${esc(task.goal)}</p>
    ${overlaps[number-1].length?'<span data-week-overlap>'+dailyOverlap.description(overlaps[number-1])+'</span>':''}</div>
   <button type="button" class="text-button" id="daily-week-edit-${esc(day.day)}-${esc(data.settings.revision)}-${number}" data-week-edit="${number}" aria-label="编辑任务 ${number}">编辑</button>
  </li>`;
 }).join('');
 return `<div class="daily-date-heading"><h3>${esc(day.day)} · ${dailyWeekNames[day.weekday-1]} · ${day.template_numbers.length} 项模板</h3>
  ${data.date_override_limit?`<button type="button" id="daily-date-edit" class="text-button" data-date-day="${esc(day.day)}" data-date-version="${esc(data.settings.revision)}">按日期调整</button>`:''}</div>
  ${adjustments?`<p class="field-help">${esc(adjustments)}</p>`:''}
  ${changed?'<p class="field-help">今日计划使用了不同版本的设置。实际任务请查看今日计划。</p>':''}
  <ul id="daily-week-list">${rows}</ul>
  ${rows?'':'<p class="field-help">当天没有安排任务，定时派发会跳过这一天。</p>'}`;
}
function dailyWeekPreview(data){
 if(!data.settings.tasks.length||!data.upcoming?.length)return '';
 const nav=dailyPlanNavigation(),selected=data.upcoming.find(d=>d.day===nav.weekDay)||data.upcoming[0];
 return `<section id="daily-week" aria-label="未来七天的模板安排" ${nav.weekOpen?'':'hidden'}>
  <p class="field-help">按当前设置预览 · ${esc(data.settings.timezone)} · ${data.settings.enabled?'定时派发时间 '+esc(data.settings.daily_time):'手动生成计划'}。预览不会创建任务。</p>
  <div class="daily-week-strip" role="group" aria-label="查看当天模板">
   ${data.upcoming.map(day=>`<button type="button" id="daily-week-day-${esc(day.day)}" data-week-day="${esc(day.day)}" aria-pressed="${selected===day}" aria-controls="daily-week-details">
    <span>${day.day===data.today?'今天':dailyWeekNames[day.weekday-1]}</span>
    <strong>${esc(day.day.slice(5).replace('-','/'))}</strong>
    <span>${day.template_numbers.length?day.template_numbers.length+' 项':'无安排'}${data.settings.tasks.some(t=>Object.hasOwn(t.date_overrides||{},day.day))?'<span class="daily-date-flag">已调整</span>':''}</span></button>`).join('')}
  </div>
  <div id="daily-week-details" aria-live="polite">${dailyWeekDetails(data,selected)}</div>
 </section>`;
}
document.addEventListener('click',event=>{
 const button=event.target.closest('#daily-week-toggle,[data-week-day],[data-week-edit]');
 if(!button||state.view!=='daily'||!button.isConnected)return;
 const nav=dailyPlanNavigation(),data=state.dailyOperations;
 if(button.id==='daily-week-toggle'){
  nav.weekOpen=!nav.weekOpen;
  button.setAttribute('aria-expanded',String(nav.weekOpen));
  $('#daily-week').hidden=!nav.weekOpen;
 }else if(button.dataset.weekDay){
  const day=data.upcoming.find(entry=>entry.day===button.dataset.weekDay);
  if(!day)return;
  nav.weekDay=day.day;
  for(const other of $$('#daily-week [data-week-day]'))other.setAttribute('aria-pressed',String(button===other));
  $('#daily-week-details').innerHTML=dailyWeekDetails(data,day);
 }else{
  const index=Number(button.dataset.weekEdit)-1;
  if(!data.settings.tasks[index])return;
  openScheduleSettings();
  queueMicrotask(()=>{if(canEditDailyTemplates())focusDailyTemplate(index);});
 }
});
