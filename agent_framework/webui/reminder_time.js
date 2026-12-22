'use strict';

// Relative hours are elapsed time. Tomorrow and next week are local calendar
// days and must stay at 09:00 even when the UTC offset changes.
const reminderTime=(()=>{
 const pad=value=>String(value).padStart(2,'0');
 function local(seconds){
  const d=new Date(seconds*1000);
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
 }
 const inRange=n=>Number.isSafeInteger(n)&&n>=946684800&&n<4133980800;
 function parse(value,prior){
  if(!value||!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value))throw Error('请选择完整的跟进日期和时间。');
  // Preserve the precise instant on a note-only edit, including the second
  // occurrence of a repeated clock hour when daylight saving ends.
  if(inRange(prior)&&value===local(prior))return prior;
  const seconds=new Date(value).getTime()/1000;
  if(!inRange(seconds))throw Error('请选择 2000 至 2100 年之间的时间。');
  if(local(seconds)!==value)throw Error('当地日历中没有这个时间，请重新选择。');
  return seconds;
 }
 function quick(name,now=Date.now()){
  if(name==='hour')return (Math.floor(now/60000)+60)*60;
  if(!['tomorrow','week'].includes(name))throw Error('请重新选择跟进时间。');
  const d=new Date(now);
  d.setHours(9,0,0,0);d.setDate(d.getDate()+(name==='week'?7:1));
  return Math.floor(d.getTime()/1000);
 }
 function zone(seconds){
  const offset=-new Date(seconds*1000).getTimezoneOffset(),minutes=Math.abs(offset);
  return 'UTC'+(offset<0?'-':'+')+pad(Math.floor(minutes/60))+':'+pad(minutes%60);
 }
 function category(reminder,now){
  return reminder.status==='completed'?'completed':reminder.due_at<=now?'due':'upcoming';
 }
 function compare(a,b){
  const first=a.reminder,second=b.reminder;
  if(first.status!==second.status)return first.status==='completed'?1:-1;
  return (first.status==='completed'?second.updated_at-first.updated_at:first.due_at-second.due_at)||
   a.task_id.localeCompare(b.task_id);
 }
 return {local,parse,quick,zone,category,compare,inRange};
})();
if(typeof module==='object'&&module.exports)module.exports=reminderTime;
