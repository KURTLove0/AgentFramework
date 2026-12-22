'use strict';

// Both views verify the complete reference set before applying local filters.
// A pending task can occur on many days, and can also be reused by a template.
const dailyProgressModel=(()=>{
 const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);
 const decision={READY:'未派发',DISPATCHED:'已派发',SKIPPED:'复用',BLOCKED:'受阻'};
 function group(status){
  if(status==='SUCCEEDED')return 'success';
  if(['FAILED','CANCELLED','EXPIRED'].includes(status))return 'ended';
  if(['RUNNING','QUEUED','VERIFYING','RECONCILING','CANCELLING'].includes(status))return 'active';
  return 'action';
 }
 function validTasks(plans,tasks,labels,report=false){
  const known=value=>typeof value==='string'&&Object.hasOwn(labels,value);
  if(!Array.isArray(tasks))return false;
  const refs=new Set(),goals=new Map(),active=new Set(),seen=new Set();
  for(const plan of plans){
   if(!plan||![null,'PENDING','FAILED','COMPLETE'].includes(plan.dispatch_state)||
      !Array.isArray(plan.items)||!Array.isArray(plan.pending_ids))return false;
   const items=new Set();
   for(const item of plan.items){
    if(!item||!id(item.id)||items.has(item.id)||typeof item.status!=='string'||!Object.hasOwn(decision,item.status))return false;
    items.add(item.id);
    if(item.status==='DISPATCHED'?!id(item.run_id):item.run_id!==null)return false;
    // An accepted duplicate may still be waiting for the first item to create its run.
    const unresolved=item.existing_run_id===null&&['PENDING','FAILED'].includes(plan.dispatch_state);
    if(item.status==='SKIPPED'?!unresolved&&!id(item.existing_run_id):item.existing_run_id!==null)return false;
    const run=item.run_id||item.existing_run_id;
    if(run)refs.add(run);
    if(report){
     if(![item.goal,item.agent_name,item.reason].every(s=>typeof s==='string'))return false;
     if(run&&goals.has(run)&&goals.get(run)!==item.goal)return false;
     if(run)goals.set(run,item.goal);
    }
   }
   if(!plan.pending_ids.every(id)||new Set(plan.pending_ids).size!==plan.pending_ids.length)return false;
   plan.pending_ids.forEach(run=>refs.add(run));
  }
  if(refs.size!==tasks.length)return false;
  const order=report?null:[...refs];
  return tasks.every((t,i)=>{
   if(!t||!refs.has(t.run_id)||seen.has(t.run_id)||!id(t.active_run_id)||active.has(t.active_run_id))return false;
   if(order&&order[i]!==t.run_id)return false;
   if(report&&(typeof t.goal!=='string'||goals.has(t.run_id)&&goals.get(t.run_id)!==t.goal||
      !Number.isFinite(new Date(t.updated_at*1000).getTime())))return false;
   active.add(t.active_run_id);seen.add(t.run_id);
   return Number.isSafeInteger(t.turn)&&t.turn>=1&&(t.turn===1?t.active_run_id===t.run_id:!refs.has(t.active_run_id))&&
    known(t.status)&&known(t.root_status)&&typeof t.archived==='boolean'&&typeof t.queue_paused==='boolean'&&
    Number.isSafeInteger(t.queued_count)&&t.queued_count>=0&&typeof t.name==='string'&&Number.isFinite(t.updated_at);
  });
 }
 function validDay(day){
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day.startsWith('0000'))return false;
  const date=new Date(day+'T00:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day;
 }
 function rangeError(start,end){
  if(!validDay(start)||!validDay(end))return '请填写有效的起止日期。';
  if(start>end)return '开始日期不能晚于结束日期。';
  if((Date.parse(end)-Date.parse(start))/86400000>=31)return '最多可选 31 天，包含开始和结束日期。';
  return '';
 }
 function dates(end,days){
  const start=new Date(end+'T00:00:00Z');
  start.setUTCDate(start.getUTCDate()-days+1);
  return {start:start.getUTCFullYear()<1?'0001-01-01':start.toISOString().slice(0,10),end};
 }
 function validReport(data,start,end,labels){
  if(!data||data.start!==start||data.end!==end||rangeError(start,end)||!Number.isFinite(data.as_of)||
     !Number.isFinite(new Date(data.as_of*1000).getTime())||!Array.isArray(data.plans)||data.plans.length>31)return false;
  const seen=new Set();
  let previous='';
  for(const p of data.plans){
   if(!p||!id(p.id)||seen.has(p.id)||!validDay(p.day)||p.day<=previous||p.day<start||p.day>end)return false;
   seen.add(p.id);previous=p.day;
  }
  return validTasks(data.plans,data.tasks,labels,true);
 }

 function counts(){
  return {items:0,DISPATCHED:0,SKIPPED:0,BLOCKED:0,READY:0,unresolved:0,tasks:0,action:0,active:0,success:0,ended:0};
 }
 function countTask(count,t){
  count.tasks++;count[group(t.status)]++;
 }
 function summarize(data,includePending){
  const headers=new Map(data.tasks.map(t=>[t.run_id,t]));
  const total=counts(),tasks=new Map(),unlinked=[];
  const days=data.plans.map(plan=>{
   const day=counts(),seen=new Set();
   function reference(run){
    const t=headers.get(run);
    if(!seen.has(run)){countTask(day,t);seen.add(run);}
    if(!tasks.has(run)){
     countTask(total,t);
     tasks.set(run,{task:t,sources:[],agents:new Set(),pending:[]});
    }
    return tasks.get(run);
   }
   plan.items.forEach((item,index)=>{
    const run=item.run_id||item.existing_run_id;
    const number=/^daily-task-(\d+)$/.exec(item.id)?.[1]||index+1;
    const source=plan.day+' 任务 '+number+' '+decision[item.status];
    for(const count of [day,total]){
     count.items++;count[item.status]++;
     if(!run&&item.status==='SKIPPED')count.unresolved++;
    }
    if(!run){unlinked.push({source,item});return;}
    const ref=reference(run);
    ref.sources.push(source);
    if(item.agent_name)ref.agents.add(item.agent_name);
   });
   if(includePending)for(const run of plan.pending_ids)reference(run).pending.push(plan.day);
   return {...day,day:plan.day,dispatch:plan.dispatch_state};
  });
  return {total,days,tasks:[...tasks.values()],unlinked};
 }
 return {group,validTasks,validReport,dates,rangeError,summarize,decision};
})();
if(typeof module!=='undefined')module.exports=dailyProgressModel;
