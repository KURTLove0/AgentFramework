'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const model=require('../agent_framework/webui/daily_progress_model.js');
const format=require('../agent_framework/webui/daily_report_file.js');
const labels={SUCCEEDED:'已完成',QUEUE_PAUSED:'队列已暂停',WAITING_INPUT:'等待材料',FAILED:'执行失败'};
const start='2024-02-29',end='2024-03-02';
function task(run,status='SUCCEEDED'){
 return {run_id:run,active_run_id:run,root_status:'SUCCEEDED',status,turn:1,archived:false,queued_count:0,
  queue_paused:false,name:'name-'+run,goal:'goal-'+run,updated_at:1709230000};
}
function item(index,status,run=null){
 return {id:'daily-task-'+index,status,run_id:status==='DISPATCHED'?run:null,
  existing_run_id:status==='SKIPPED'?run:null,goal:'goal-'+(run||index),agent_name:'agent-label',reason:'reason-'+index};
}
function fixture(){
 return {start,end,as_of:1709230000,
  plans:[{id:'plan-1',day:start,dispatch_state:'COMPLETE',items:[item(1,'DISPATCHED','a'),item(3,'SKIPPED','a')],pending_ids:['b','c']},
   {id:'plan-2',day:end,dispatch_state:'FAILED',items:[item(3,'SKIPPED','a'),item(4,'READY'),item(6,'BLOCKED'),
    item(8,'SKIPPED')],pending_ids:['a','c']}],
  tasks:[task('b','FAILED'),task('c','WAITING_INPUT'),
   {...task('a','QUEUE_PAUSED'),active_run_id:'second-a',turn:2,queued_count:4,queue_paused:true,archived:true}]};
}
const valid=data=>model.validReport(data,start,end,labels);
function output(data,{detail=false,includePending=false,type='text'}={}){
 assert.ok(valid(data));
 return format.build(data,model.summarize(data,includePending),{detail,includePending,format:type},labels);
}

test('日历日包含闰日，距今范围以所选日为界，首尾最多 31 天',()=>{
 assert.deepEqual(model.dates('2024-03-01',7),{start:'2024-02-24',end:'2024-03-01'});
 assert.equal(model.dates('2024-03-29',30).start,start);
 assert.equal(model.dates('0001-01-02',7).start,'0001-01-01');
 assert.equal(model.dates('2026-01-04',7).start,'2025-12-29');
 assert.equal(model.rangeError('2024-02-29','2024-03-30'),'');
 assert.equal(model.rangeError('2024-11-01','2024-12-01'),'');
 for(const pair of [['2023-02-29',end],['2024-03-1',end],[start,'2024-03-31'],[end,start],['',end],['0000-01-01',end]])
  assert.ok(model.rangeError(...pair));
});
test('同根任务在每份计划计一次，范围合计不重复，条目保持独立',()=>{
 const data=fixture(),before=structuredClone(data);
 const base=model.summarize(data,false);
 assert.deepEqual(base.total,{items:6,DISPATCHED:1,SKIPPED:3,READY:1,BLOCKED:1,unresolved:1,tasks:1,action:1,success:0,active:0,ended:0});
 assert.deepEqual(base.days.map(day=>day.tasks),[1,1]);
 assert.equal(base.tasks[0].sources.length,3);
 assert.deepEqual(base.tasks[0].pending,[]);
 assert.equal(base.unlinked.length,3);
 const all=model.summarize(data,true);
 assert.deepEqual(all.tasks.map(r=>r.task.run_id),['a','b','c']);
 assert.deepEqual(all.days.map(day=>day.tasks),[3,2]);
 assert.deepEqual(all.tasks[2].pending,[start,end]);
 assert.equal(all.total.tasks,3);assert.equal(all.total.action,2);assert.equal(all.total.ended,1);
 assert.deepEqual(data,before);
});
test('含待办时，以任务在日期范围内第一次出现的顺序归并后来复用的条目',()=>{
 const d=fixture();
 d.plans[1].items.push(item(9,'SKIPPED','b'));
 assert.ok(valid(d));
 const summary=model.summarize(d,true);
 assert.equal(summary.tasks[1].sources.length,1);assert.deepEqual(summary.tasks[1].pending,[start]);
 assert.deepEqual(model.summarize(d,false).days.map(day=>day.tasks),[1,2]);
 assert.deepEqual(summary.days.map(day=>day.tasks),[3,3]);
});
test('任务归类覆盖后续轮次、暂停、授权、等待和所有终态',()=>{
 for(const [bucket,list] of Object.entries({
  action:'CREATED PAUSED INTERRUPTED QUEUE_PAUSED AUTHORIZED WAITING_INPUT WAITING_AUTH NEEDS_REVIEW',
  active:'RUNNING QUEUED CANCELLING RECONCILING VERIFYING',ended:'FAILED CANCELLED EXPIRED',success:'SUCCEEDED'
 }))for(const key of list.split(' '))assert.equal(model.group(key),bucket);
});
test('拒绝不完整、不一致、重复、越界与未来未知状态的报告',()=>{
 for(const damage of [
  d=>d.start=end,d=>d.as_of='1',d=>d.plans.reverse(),d=>d.plans[0].day='2024-02-28',d=>d.plans[1].id=d.plans[0].id,
  d=>d.plans[1].dispatch_state=null,d=>d.plans[1].dispatch_state='BAD',d=>d.plans[0].items[0].run_id=null,
  d=>d.plans[0].items[0].existing_run_id='b',d=>d.plans[0].items[1].goal='other',
  d=>d.plans[0].items[0].id='daily-task-3',d=>d.plans[0].items[0].reason={},d=>d.plans[0].pending_ids.push('b'),
  d=>d.tasks[0].turn=0,d=>d.tasks[1].queued_count=-1,d=>d.tasks[2].goal='another',
  d=>d.tasks[1].status='bad',d=>d.tasks[2].active_run_id='b',d=>d.tasks[0].updated_at=1e300,
  d=>d.tasks.pop(),d=>d.tasks.shift(),d=>d.tasks.push(task('extra')),d=>d.tasks[2]=d.tasks[1]
 ]){
  const d=fixture();damage(d);assert.equal(valid(d),false,damage.toString());
 }
 assert.ok(valid({...fixture(),plans:[],tasks:[]}));
});
test('单日进展仍严格比对引用顺序，报告按编号关联',()=>{
 const d=fixture(),plan=d.plans[0];
 assert.ok(valid(d));
 assert.equal(model.validTasks([plan],d.tasks,labels),false);
 assert.equal(model.validTasks([plan],[d.tasks[2],d.tasks[0],d.tasks[1]],labels),true);
});
test('两种统计格式均不输出目标、名称、智能体、原因和运行编号',()=>{
 const d=fixture();
 for(const type of ['text','csv'])for(const includePending of [true,false]){
  const file=output(d,{type,includePending});
  assert.doesNotMatch(file.text,/goal-|name-|agent-label|reason-|second-a|plan-|daily-task-/);
  assert.ok(file.text.includes(start)&&file.text.includes(end));
  assert.ok(file.name.startsWith('daily-report-'+start+'-'+end));
 }
});
test('文本附加明细时保留队列、归档、未派发原因和实际模板编号',()=>{
 const text=output(fixture(),{detail:true}).text;
 for(const token of ['任务 3 复用','任务 6 受阻','任务 8 复用待确认','第 2 轮','4 条排队','已归档','goal-a','name-a','队列已暂停','agent-label','reason-6'])
  assert.ok(text.includes(token),token);
 assert.equal(text.match(/goal-a/g).length,1);
 assert.doesNotMatch(text,/goal-b|goal-c|second-a|reason-3/);
});
test('空模板计划可单独计入空间待办，不把空日期推断为有计划',()=>{
 const d=fixture();
 d.plans=d.plans.slice(1);d.plans[0].items=[];d.tasks.shift();
 assert.ok(valid(d));assert.equal(model.summarize(d,true).total.tasks,2);
 assert.match(output(d).text,/1 份计划 · 0 个计划条目 · 0 个任务/);
 assert.match(output(d,{detail:true,includePending:true}).text,/goal-c/);
});
test('CSV 引号、Unicode、换行和常见公式前缀均作为字段内容',()=>{
 for(const danger of ['=1',' +2','-4','@test','\uFEFF =test','\u200B+test','\t=1','\n@1','＝1','＠1','\r1','\t1'])
  assert.equal(format.csvCell(danger),`"'${danger.replace(/\r/g,'\n')}"`);
 assert.equal(format.csvCell('报价,"一"\n📋'),'"报价,""一""\n📋"');
 const d=fixture();d.tasks[2].name='=1+2\r\n"第二行",四';
 const file=output(d,{detail:true,type:'csv'});
 assert.ok(file.text.includes(`"'=1+2\n""第二行"",四"`));
 assert.equal(format.content(file),'\uFEFF'+file.text.replace(/\n/g,'\r\n'));
 assert.equal(file.type,'text/csv');assert.ok(file.name.endsWith('.csv'));
 const text=output(d,{detail:true});
 assert.ok(text.text.includes('=1+2\n"第二行",四'));assert.equal(text.text,format.content(text));
});
test('CSV 按日统计和去重总计同源，明细每个任务和未关联条目各一行',()=>{
 const data=fixture();
 const csv=opts=>output(data,{type:'csv',includePending:true,...opts}).text.trimEnd().split('\n');
 assert.equal(csv().length,4);
 assert.ok(csv()[3].startsWith('"合计（任务去重）","2 份计划","6","1","3","1","1","1","3","2","0","0","1"'));
 assert.equal(csv({detail:true}).length,7);
});
test('表格预览的每一格都与文件相同，原文与表格切换不修剪空白和换行',()=>{
 const d=fixture();
 d.tasks[2].name='  =报价, "单号"\r\n复核\t';
 for(const detail of [true,false]){
  const file=output(d,{type:'csv',includePending:true,detail});
  const cells=file.rows.map(line=>line.map(s=>'"'+s.replaceAll('"','""')+'"').join(','));
  assert.equal(cells.join('\n')+'\n',file.text);
  assert.ok(file.rows.every(row=>row.length===file.rows[0].length));
  if(detail)assert.equal(file.rows[1][2],"'  =报价, \"单号\"\n复核\t");
 }
 assert.equal(output(d).rows,null);
});
