'use strict';

const dailyReportFile=(()=>{
 const model=typeof module==='object'&&module.exports?require('./daily_progress_model.js'):dailyProgressModel;
 const detailHeader=['类型','计划记录','任务名称','目标','智能体','当前状态','执行轮次','排队消息','队列暂停','已归档','未关联原因','更新时间'];
 const summaryHeader=['日期','派发进度','计划条目','已派发','复用','未派发','受阻','复用待确认','关联任务','待处理','进行中','已完成','未成功'];
 function stamp(seconds){
  const date=new Date(seconds*1000),offset=-date.getTimezoneOffset();
  const pad=n=>String(n).padStart(2,'0');
  const wall=new Date(date.getTime()+offset*60000).toISOString().slice(0,19).replace('T',' ');
  return wall+' UTC'+(offset<0?'-':'+')+pad(Math.floor(Math.abs(offset)/60))+':'+pad(Math.abs(offset)%60);
 }
 function csvValue(value){
  const text=String(value).replace(/\r\n?/g,'\n');
  // Quote every field. Neutralize formula prefixes even after whitespace,
  // byte order marks or invisible format characters in user supplied text.
  const unsafe=/^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text);
  return (unsafe?"'":'')+text;
 }
 const quote=text=>'"'+text.replaceAll('"','""')+'"';
 function dispatch(day){
  return {PENDING:'派发中',COMPLETE:'派发完成',FAILED:'派发中断'}[day.dispatch]||'未请求派发';
 }
 function stats(row){
  return [row.items,row.DISPATCHED,row.SKIPPED,row.READY,row.BLOCKED,row.unresolved,
   row.tasks,row.action,row.active,row.success,row.ended];
 }
 function sources(record){
  const list=record.sources.slice();
  if(record.pending.length)list.push('生成时待办 '+record.pending.join('、'));
  return list.join(' / ');
 }
 const yes=value=>value?'是':'否';
 const itemState=item=>item.status==='SKIPPED'?'复用待确认':model.decision[item.status];
 function csv(summary,scope,readTime,detail,labels){
  const rows=[];
  const add=(values,header=false)=>rows.push(values.concat(header?['范围','读取时间']:[scope,readTime]).map(csvValue));
  if(!detail){
   add(summaryHeader,true);
   for(const day of summary.days)add([day.day,dispatch(day),...stats(day)]);
   add(['合计（任务去重）',summary.days.length+' 份计划',...stats(summary.total)]);
  }else{
   add(detailHeader,true);
   for(const record of summary.tasks){
    const t=record.task;
    add(['任务',sources(record),t.name,t.goal,[...record.agents].join('、'),labels[t.status],t.turn,t.queued_count,
     yes(t.queue_paused),yes(t.archived),'',stamp(t.updated_at)]);
   }
   for(const {source,item} of summary.unlinked){
    add(['计划条目',source,'',item.goal,item.agent_name,itemState(item),'','','','',item.reason,'']);
   }
  }
  return rows;
 }
 function plain(summary,scope,readTime,detail,labels){
  const {total:t,days,tasks,unlinked}=summary;
  const lines=['每日计划进展报告',scope,'读取时间 '+readTime,'',
   `${days.length} 份计划 · ${t.items} 个计划条目 · ${t.tasks} 个任务`,
   `已派发 ${t.DISPATCHED} · 复用 ${t.SKIPPED} · 未派发 ${t.READY} · 受阻 ${t.BLOCKED}`,
   `待处理 ${t.action} · 进行中 ${t.active} · 已完成 ${t.success} · 未成功 ${t.ended}`];
  if(t.unresolved)lines.push(`复用中有 ${t.unresolved} 项尚未确认关联任务。`);
  lines.push('','按计划日期','任务按读取时的状态统计，同一任务跨日只计一次。');
  for(const day of days){
   lines.push(`${day.day}  ${dispatch(day)} · ${day.tasks} 个任务`,
    `  已派发 ${day.DISPATCHED} · 复用 ${day.SKIPPED} · 未派发 ${day.READY} · 受阻 ${day.BLOCKED}`);
  }
  if(detail&&tasks.length){
   lines.push('','任务明细');
   tasks.forEach((record,i)=>{
    const t=record.task;
    const state=[labels[t.status],`第 ${t.turn} 轮`];
    if(t.queued_count)state.push(t.queued_count+' 条排队');
    if(t.queue_paused&&t.status!=='QUEUE_PAUSED')state.push('队列已暂停');
    if(t.archived)state.push('已归档');
    lines.push('',`${i+1}. ${state.join(' · ')}`);
    if(t.name)lines.push('名称  '+t.name);
    lines.push('目标  '+t.goal);
    if(record.agents.size)lines.push('智能体  '+[...record.agents].join('、'));
    lines.push('计划记录  '+sources(record),'更新  '+stamp(t.updated_at));
   });
  }
  if(detail&&unlinked.length){
   lines.push('','尚未关联任务的条目');
   for(const {source,item} of unlinked){
    lines.push('',source+(item.status==='SKIPPED'?'待确认':''),'目标  '+item.goal);
    if(item.agent_name)lines.push('智能体  '+item.agent_name);
    if(item.reason)lines.push('原因  '+item.reason);
   }
  }
  return lines.join('\n')+'\n';
 }
 function build(data,summary,{includePending,detail,format},labels){
  const readTime=stamp(data.as_of),dates=data.start===data.end?data.start:data.start+' 至 '+data.end;
  const scope=dates+(includePending?' · 包含生成时的其他待办':' · 仅计划条目及关联任务');
  const table=format==='csv',type=table?'text/csv':'text/plain';
  // The preview and the file share a single cell matrix, including any
  // protective apostrophes. Only the on-screen table is paginated.
  const rows=table?csv(summary,scope,readTime,detail,labels):null;
  const text=rows?rows.map(row=>row.map(quote).join(',')).join('\n')+'\n':
   plain(summary,scope,readTime,detail,labels).replace(/\r\n?/g,'\n');
  return {text,type,readTime,rows,detail,
   name:`daily-report-${data.start}-${data.end}.${table?'csv':'txt'}`};
 }
 function content(file){
  return file.type==='text/csv'?'\uFEFF'+file.text.replace(/\n/g,'\r\n'):file.text;
 }
 return {build,content,csvCell:value=>quote(csvValue(value))};
})();
if(typeof module!=='undefined')module.exports=dailyReportFile;
