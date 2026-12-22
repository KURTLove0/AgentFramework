'use strict';

// Compare calendar dates in the schedule, never browser-local midnights.
// Check explicit additions separately, then advance a week at a time only
// while an explicit skip prevents the next regular occurrence.
const dailyOverlap=(()=>{
 const week=[1,2,3,4,5,6,7],dayMs=86400000,last=Date.parse('9999-12-31');
 const weekday=date=>new Date(date).getUTCDay()||7;
 const occurs=(task,date)=>task.date_overrides?.[date]??(task.weekdays??week).includes(weekday(date));
 // Match the server's str.strip() without changing internal line breaks.
 const goal=text=>text.replace(/^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu,'');
 function same(a,b){
  if(!a.agent_id||a.agent_id!==b.agent_id||a.agent_revision!==b.agent_revision)return false;
  if(!a.goal||a.goal!==b.goal)return false;
  // Different business objects can share a description. With mixed legacy
  // and chat templates the actual object is resolved during preflight.
  return a.execution_mode==='conversation'||b.execution_mode==='conversation'||a.change_id===b.change_id;
 }
 function first(a,b,start){
  let earliest=null;
  for(const task of [a,b]){
   for(const [date,enabled] of Object.entries(task.date_overrides??{})){
    if(enabled&&date>=start&&(!earliest||date<earliest)&&occurs(a,date)&&occurs(b,date))earliest=date;
   }
  }
  const from=Date.parse(start),today=weekday(start);
  for(const day of a.weekdays??week){
   if(!(b.weekdays??week).includes(day))continue;
   for(let t=from+(day-today+7)%7*dayMs;t<=last;t+=7*dayMs){
    const date=new Date(t).toISOString().slice(0,10);
    if(earliest&&date>=earliest)break;
    if(a.date_overrides?.[date]!==false&&b.date_overrides?.[date]!==false){
     earliest=date;break;
    }
   }
  }
  return earliest;
 }
 function pairs(tasks,start,numbers=null){
  const result=tasks.map(()=>[]);
  if(!start)return result;
  const normalized=tasks.map(task=>({...task,goal:goal(task.goal)}));
  const indices=numbers?numbers.map(n=>n-1):tasks.map((_,i)=>i);
  for(const [index,i] of indices.entries()){
   for(const j of indices.slice(index+1)){
    if(!same(normalized[i],normalized[j]))continue;
    const date=numbers?start:first(tasks[i],tasks[j],start);
    if(!date)continue;
    result[i].push({number:j+1,date});
    result[j].push({number:i+1,date});
   }
  }
  return result;
 }
 function description(rows){
  return rows.length?'与任务 '+rows.map(row=>row.number).join('、')+' 同日同目标':'';
 }
 function today(overview,zone){
  if(zone===overview.settings.timezone)return overview.today;
  try{
   const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts();
   const values=Object.fromEntries(parts.map(p=>[p.type,p.value]));
   return [values.year,values.month,values.day].join('-');
  }catch{return null;}
 }
 return {pairs,description,today};
})();
if(typeof module!=='undefined')module.exports=dailyOverlap;
