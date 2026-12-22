'use strict';

// This view owns only the selection. Returning to the directory discards
// the export options and any preview. Nothing is written back to a task.
const reminderCalendar=(()=>{
 function markup(feedback){
  return `<div id="reminder-calendar-view">
   <div id="reminder-calendar-options" role="group" aria-label="日历文件内容">
    <label><input id="reminder-calendar-titles" type="checkbox">写入任务名</label>
    <label><input id="reminder-calendar-notes" type="checkbox">写入跟进备注</label>
    <label><input id="reminder-calendar-alarm" type="checkbox" checked>到点提醒</label>
   </div>
   <div class="calendar-columns">
    <section class="calendar-source" aria-label="可选的跟进提醒">
     <div class="calendar-bar">
      <h3 id="reminder-calendar-count"></h3>
      <button type="button" class="text-button" id="reminder-calendar-all">全选</button>
      <button type="button" class="text-button" id="reminder-calendar-clear">清空</button>
     </div>
     <div id="reminder-calendar-list" role="group" aria-labelledby="reminder-calendar-count"></div>
    </section>
    <section class="calendar-output" aria-label="日历文件预览">
     <div class="calendar-bar"><h3 id="reminder-calendar-summary" aria-live="polite"></h3></div>
     <div id="reminder-calendar-preview" role="region" tabindex="0" aria-labelledby="reminder-calendar-summary"></div>
    </section>
   </div>
   ${feedback}
   <div class="dialog-foot">
    <button type="button" class="text-button" id="reminder-back">返回列表</button>
    <button type="button" class="button primary" id="reminder-calendar-download">下载 .ics</button>
   </div>
  </div>`;
 }
 function same(a,b){
  if(!b||a.title!==b.title||a.archived!==b.archived)return false;
  return ['revision','status','due_at','note','updated_at'].every(k=>a.reminder[k]===b.reminder[k]);
 }
 function save(file){
  const a=document.createElement('a');
  const url=URL.createObjectURL(new Blob([file],{type:'text/calendar;charset=utf-8'}));
  try{
   a.href=url;a.download='task-reminders.ics';
   document.body.append(a);a.click();
  }finally{
   a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
 }
 const local=seconds=>reminderTime.local(seconds).replace('T',' ')+
  (seconds%60?':'+String(seconds%60).padStart(2,'0'):'');
 function attach(rows,ops){
  const field=id=>ops.field('calendar-'+id);
  const list=field('list'),preview=field('preview'),download=field('download');
  const tip='每项 15 分钟。请将文件导入日历，之后的改动不会同步。';
  const options=()=>({titles:field('titles').checked,notes:field('notes').checked,alarm:field('alarm').checked});
  let busy=false;
  const choices=rows.map(row=>{
   const label=document.createElement('label');
   label.innerHTML=`<input type="checkbox" data-calendar-task="${esc(row.task_id)}">
    <span><span class="reminder-meta">${local(row.reminder.due_at)}${row.archived?' <span>· 已归档</span>':''}</span>
     <strong>${esc(row.title)}</strong></span>`;
   list.append(label);
   const input=label.querySelector('input');
   input.checked=row.task_id===ops.selected;
   return {input,label,row};
  });
  const selected=()=>choices.filter(c=>c.input.checked).map(c=>c.row);
  function controls(){
   const n=selected().length;
   for(const c of choices)c.input.disabled=busy;
   for(const el of field('options').querySelectorAll('input'))el.disabled=busy;
   field('all').disabled=busy||n===choices.length;
   field('clear').disabled=busy||!n;
   download.disabled=busy||!n;
   download.setAttribute('aria-busy',String(busy));
  }
  function render(){
   const items=selected(),{titles,notes,alarm}=options();
   field('count').textContent='未到期 · '+choices.length;
   field('summary').textContent='日历预览 · 已选 '+items.length+' 项';
   preview.replaceChildren();
   if(!items.length)preview.textContent=choices.length?'勾选左侧提醒，查看将写入日历的内容。':'当前列表已没有未到期的提醒。';
   for(const row of items){
    const item=document.createElement('article'),at=row.reminder.due_at;
    const name=document.createElement('strong'),when=document.createElement('p');
    name.textContent=titles?row.title:'任务跟进';
    const badge=document.createElement('span');
    badge.textContent=alarm?'· 到点提醒':'· 不设提醒';
    when.append(local(at)+' · '+reminderTime.zone(at)+' ',badge);
    item.append(name,when);
    if(notes&&row.reminder.note){
     const note=document.createElement('div');note.textContent=row.reminder.note;item.append(note);
    }
    preview.append(item);
   }
   preview.scrollTop=0;
   controls();
   ops.setStatus(tip);
  }
  // Keep the selection valid even if a user leaves the dialog open until
  // the next reminder is due. Never silently download just the survivors.
  function expire(){
   if(busy||!ops.current())return;
   const now=ops.now();
   let removed=false,focused=false;
   while(choices.length&&choices[0].row.reminder.due_at<=now){
    const {label}=choices.shift();
    focused=focused||label.contains(document.activeElement);
    label.remove();removed=true;
   }
   if(removed){
    render();
    ops.setStatus('已移除到期的提醒，请核对剩余选择。');
    if(focused)(choices[0]?.input||ops.field('back')).focus();
   }
   if(choices.length)ops.schedule(expire,Math.min(2147483647,(choices[0].row.reminder.due_at-now)*1000));
   return removed;
  }
  function finish(message,error){
   busy=false;
   controls();
   if(!expire())ops.setStatus(message,error);
   if(document.activeElement===document.body&&download.isConnected&&!download.disabled)download.focus({preventScroll:true});
  }
  async function exportFile(){
   if(busy||!ops.current()||expire())return;
   const items=selected();
   if(!items.length)return;
   const settings=options();
   busy=true;controls();ops.setStatus('正在核对所选提醒…');
   let file;
   try{
    file=await reminderCalendarFile.build(items,{scope:ops.scope,now:ops.now(),...settings});
   }catch(error){
    if(ops.current())finish('',error.message||'未能生成日历文件，请重试。');
    return;
   }
   if(!ops.current())return;
   // The file is built locally. Re-read the private catalog as the final
   // operation before handing off the file, without sending any export fields.
   ops.verify(latest=>{
    const byId=new Map(latest.map(row=>[row.task_id,row]));
    if(items.some(row=>!same(row,byId.get(row.task_id))||row.reminder.due_at<=ops.now())){
     ops.changed();return;
    }
    try{save(file);}
    catch{finish('','浏览器未能开始下载。请检查下载设置后重试。');return;}
    finish('已交给浏览器下载。请在日历中导入一次，并核对提醒设置。');
   },()=>finish('','暂时无法核对提醒，未下载。请重试。'));
  }
  function selectAll(checked){
   if(busy)return;
   for(const c of choices)c.input.checked=checked;
   render();
   field(checked?'clear':'all').focus({preventScroll:true});
  }
  field('all').addEventListener('click',()=>selectAll(true));
  field('clear').addEventListener('click',()=>selectAll(false));
  list.addEventListener('change',render);
  list.addEventListener('keydown',e=>{
   if(busy||e.altKey||e.metaKey||e.ctrlKey||e.shiftKey)return;
   const i=choices.findIndex(c=>c.input===e.target);
   const index={ArrowUp:i-1,ArrowDown:i+1,Home:0,End:choices.length-1}[e.key];
   if(i<0||index===undefined)return;
   e.preventDefault();
   (choices[index]||choices[i]).input.focus();
  });
  field('options').addEventListener('change',render);
  download.addEventListener('click',exportFile);
  render();expire();
  const first=choices.find(c=>c.input.checked)||choices[0];
  if(first){first.input.focus({preventScroll:true});first.label.scrollIntoView({block:'nearest'});}
  else ops.field('back').focus();
 }
 return {markup,attach};
})();
