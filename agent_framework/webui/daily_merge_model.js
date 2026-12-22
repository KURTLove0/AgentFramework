'use strict';

// Calendar keys also become part of the review controls' IDs.
function dailyMergeValidDay(day){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||day.startsWith('0000'))return false;
 const date=new Date(day+'T00:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day;
}

// Normalize older schedules before comparing them. Saving an otherwise
// untouched template in today's editor makes both calendar fields explicit.
function dailyMergeSnapshot(settings,editing=false){
 const invalid=()=>{throw Error('计划设置不完整，请重新核对当前版本。');};
 if(!Array.isArray(settings?.tasks)||typeof settings.enabled!=='boolean'||
    typeof settings.auto_start!=='boolean'||typeof settings.timezone!=='string'||
    typeof settings.daily_time!=='string')invalid();
 const {enabled,daily_time,timezone,auto_start,tasks}=structuredClone(settings);
 for(const task of tasks){
  if(!task||!editing&&!task.change_id||typeof task.change_id!=='string'||!task.agent_id||typeof task.agent_id!=='string'||
     !Number.isSafeInteger(task.agent_revision)||task.agent_revision<1||typeof task.goal!=='string'||
     ('execution_mode' in task&&task.execution_mode!=='conversation')||
     ['grant','consent','mcp_consent'].some(key=>typeof task[key]!=='boolean'))invalid();
  if(!('weekdays' in task))task.weekdays=[1,2,3,4,5,6,7];
  if(!('date_overrides' in task))task.date_overrides={};
  if(!Array.isArray(task.weekdays)||!editing&&!task.weekdays.length||
     task.weekdays.some(day=>!Number.isInteger(day)||day<1||day>7)||
     new Set(task.weekdays).size!==task.weekdays.length||
     !task.date_overrides||typeof task.date_overrides!=='object'||Array.isArray(task.date_overrides)||
     Object.entries(task.date_overrides).some(([day,flag])=>!dailyMergeValidDay(day)||typeof flag!=='boolean'))invalid();
  task.weekdays.sort((a,b)=>a-b);
 }
 return {timing:{enabled,daily_time,timezone,auto_start},tasks};
}

function dailyMergeEqual(a,b){
 if(a===b)return true;
 if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
 const keys=Object.keys(a);
 return keys.length===Object.keys(b).length&&keys.every(key=>Object.hasOwn(b,key)&&
  (key==='goal'?a.goal.trim()===b.goal.trim():dailyMergeEqual(a[key],b[key])));
}

// A template is one decision. Never combine a new target or agent revision
// with permission flags from the other window. Timing is also indivisible.
function dailyMergeEntry(kind,id,[base,local,remote],[number=null,localNumber=null,remoteNumber=null]=[]){
 const source=dailyMergeEqual(local,remote)?'both':dailyMergeEqual(base,local)?'remote':
  dailyMergeEqual(base,remote)?'local':'choose';
 return {kind,id,base,local,remote,number,localNumber,remoteNumber,source};
}

function dailyMergeChanged(entry){
 return entry.source!=='both'||!dailyMergeEqual(entry.base,entry.remote);
}

// A removed item is null. A false calendar override still occupies a slot.
function dailyMergeRequired(entry){
 if(entry.source==='choose')return entry.local!==null&&entry.remote!==null;
 return (entry.source==='local'?entry.local:entry.remote)!==null;
}

function dailyMergeRows(lists){
 const wholeList=()=>[dailyMergeEntry('list','list',lists)];
 const ids=lists.map(tasks=>tasks.map(task=>task.change_id));
 if(ids.some(keys=>new Set(keys).size!==keys.length))return wholeList();

 // Conversation IDs are generated at creation. A business object ID can
 // be edited, so only align business templates if all their IDs still
 // occur unchanged and in the same order in every snapshot.
 const business=lists.map(tasks=>tasks.filter(t=>t.execution_mode!=='conversation').map(t=>t.change_id));
 if(business.some(keys=>!dailyMergeEqual(keys,business[0])))return wholeList();

 // Keep the original slots for tasks deleted in just one window. This
 // restores an edited task at its original position if the user keeps it.
 const order=[...new Set([...ids[0],...ids[2],...ids[1]])];
 if(ids.some(keys=>!dailyMergeEqual(order.filter(key=>keys.includes(key)),keys)))return wholeList();
 const rows=order.map((key,i)=>{
  const positions=ids.map(keys=>keys.indexOf(key));
  return dailyMergeEntry('task','task-'+(i+1),
   positions.map((index,j)=>lists[j][index]??null),positions.map(index=>index<0?null:index+1));
 });
 // If even keeping every possible deletion would exceed the limit, let the
 // user pick an intact list. Never discard an addition to make the lists fit.
 return rows.filter(dailyMergeRequired).length>16?wholeList():rows;
}

function dailyMergeSnapshots(base,local,remote){
 if(!Number.isSafeInteger(base?.revision)||base.revision<0||base.revision!==local?.revision||
    !Number.isSafeInteger(remote?.revision)||remote.revision<=base.revision)
  throw Error('计划版本不一致，请重新核对当前设置。');
 // A restored template may still have an empty field. It must pass normal
 // form validation before submission. Both saved versions stay strict.
 return [dailyMergeSnapshot(base),dailyMergeSnapshot(local,true),dailyMergeSnapshot(remote)];
}

function dailyMergePlan(base,local,remote){
 const snapshots=dailyMergeSnapshots(base,local,remote);
 const timing=dailyMergeEntry('timing','timing',snapshots.map(s=>s.timing));
 const rows=dailyMergeRows(snapshots.map(s=>s.tasks));
 const entries=[timing,...rows].filter(dailyMergeChanged);
 return {revision:remote.revision,entries,timing,rows};
}

// The date editor can never retarget an override, change a weekly default,
// or accept a different execution policy. Compare all non-calendar fields
// at each original position before allowing independent date decisions.
function dailyCalendarMergePlan(base,local,remote,limit=128){
 if(!Number.isSafeInteger(limit)||limit<1)throw Error('日期调整上限无效，请重新核对当前设置。');
 const snapshots=dailyMergeSnapshots(base,local,remote);
 const schedules=snapshots.map(({timing,tasks})=>({
  timing,tasks:tasks.map(({date_overrides,...template})=>template)
 }));
 if(schedules.some(schedule=>!dailyMergeEqual(schedule,schedules[0])))return null;
 const entries=[];
 snapshots[0].tasks.forEach((_,i)=>{
  const number=i+1,positions=[number,number,number];
  const templates=snapshots.map(s=>s.tasks[i]);
  const maps=templates.map(t=>t.date_overrides);
  const days=[...new Set(maps.flatMap(dates=>Object.keys(dates)))].sort();
  const dates=days.map(day=>({
   ...dailyMergeEntry('date','date-'+number+'-'+day,maps.map(map=>map[day]??null),positions),day
  }));
  if(dates.filter(dailyMergeRequired).length>limit){
   entries.push(dailyMergeEntry('task','task-'+number,templates,positions));
  }else entries.push(...dates.filter(dailyMergeChanged));
 });
 const revision=remote.revision;
 return {calendar:true,revision,entries,limit,remote:{revision,...snapshots[2].timing,tasks:snapshots[2].tasks}};
}

function dailyCalendarMergeTasks(plan,pick){
 const tasks=structuredClone(plan.remote.tasks);
 for(const entry of plan.entries){
  const task=tasks[entry.number-1],value=pick(entry);
  if(entry.kind==='task')task.date_overrides=structuredClone(value.date_overrides);
  else if(value===null)delete task.date_overrides[entry.day];
  else task.date_overrides[entry.day]=value;
 }
 return tasks;
}

function dailyMergeResult(plan,choices={}){
 const pending=plan.entries.filter(entry=>entry.source==='choose'&&
  !(Object.hasOwn(choices,entry.id)&&['local','remote'].includes(choices[entry.id]))).map(entry=>entry.id);
 if(pending.length)return {settings:null,pending,error:''};
 const pick=entry=>{
  const side=entry.source==='choose'?choices[entry.id]:entry.source;
  return side==='local'?entry.local:entry.remote;
 };
 const tasks=plan.calendar?dailyCalendarMergeTasks(plan,pick):plan.rows.flatMap(row=>{
  const value=pick(row);
  return row.kind==='list'?value:value?[value]:[];
 });
 if(tasks.length>16)return {settings:null,pending,error:'合并后超过 16 项任务，请调整选择。'};
 const keys=tasks.map(t=>JSON.stringify([t.agent_id,t.goal.trim(),t.change_id]));
 // A tab draft can contain two temporarily identical, unfinished rows.
 // Let the user finish editing them. Submission still validates uniqueness.
 if(!plan.editing&&new Set(keys).size!==tasks.length)return {settings:null,pending,error:'合并后包含重复任务，请调整选择。'};
 if(plan.calendar){
  const index=tasks.findIndex(t=>Object.keys(t.date_overrides).length>plan.limit);
  if(index>=0)return {settings:null,pending,error:'任务 '+(index+1)+' 的日期调整超过 '+plan.limit+' 个，请调整选择。'};
  return {settings:{...plan.remote,tasks},pending,error:''};
 }
 const settings=structuredClone({revision:plan.revision,...pick(plan.timing),tasks});
 return {settings,pending,error:''};
}

if(typeof module==='object'&&module.exports)module.exports={dailyMergePlan,dailyCalendarMergePlan,dailyMergeResult};
