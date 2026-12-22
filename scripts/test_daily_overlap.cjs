'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {pairs,today,description}=require('../agent_framework/webui/daily_overlap.js');

const start='2024-02-26'; // Monday
const date=i=>new Date(Date.parse(start)+i*86400000).toISOString().slice(0,10);
const task=(weekdays,options={})=>({agent_id:'keeper',agent_revision:1,execution_mode:'conversation',
  goal:'核对签到表',weekdays,date_overrides:{},...options});
const first=(a,b,from=start)=>pairs([a,b],from)[0][0]?.date??null;
test('按计划时区使用服务端今天，时区编辑无效时暂不提示',()=>{
 const data={today:start,settings:{timezone:'Asia/Shanghai'}};
 assert.equal(today(data,'Asia/Shanghai'),start);
 assert.equal(today(data,'Not/AZone'),null);
 assert.deepEqual(pairs([task([1]),task([1])],null),[[],[]]);
});
test('忽略首尾空白并保留目标内部换行，按智能体和版本区分',()=>{
 const base=task([1],{goal:'\n核对\t材料\n明细\u001c'});
 const peer=task([1],{goal:'　核对\t材料\n明细 ',change_id:'different'});
 assert.equal(first(base,peer),start);
 for(const other of [{agent_id:''},{agent_id:'peer'},{agent_revision:2},{goal:'核对\t材料 明细'},{goal:'核对\t材料\n明细。'}]){
  assert.equal(first(base,{...peer,...other}),null);
 }
 assert.equal(first(task([1],{goal:'  '}),task([1],{goal:''})),null);
});
test('业务模板区分对象，混合模板只提示文字相同',()=>{
 const a=task([2],{execution_mode:undefined,change_id:'x'});
 assert.equal(first(a,{...a,change_id:'y'}),null);
 assert.equal(first(a,{...a}),date(1));
 assert.equal(first(a,task([2])),date(1));
});
test('单独安排优先于每周重复和七天窗口，过期的安排不参与',()=>{
 const a=task([1],{date_overrides:{[date(-1)]:true,[date(15)]:true,[date(1)]:true}});
 const b=task([2],{date_overrides:{[date(-1)]:true,[date(1)]:false}});
 assert.equal(first(a,b),date(15));
 assert.equal(first(b,a),date(15));
 assert.equal(first(a,b,date(16)),null);
 assert.equal(first(a,task([1],{date_overrides:{[start]:false,[date(1)]:true}})),date(1));
});
test('跨闰日和夏令时，全年单独跳过也不能截断更远的重合日',()=>{
 assert.equal(first(task([4]),task(undefined)),'2024-02-29');
 assert.equal(first(task([7],{date_overrides:{'2024-03-03':false}}),task([7])),'2024-03-10');
 const a=task([1]),b=task([1]);
 for(let i=0;i<256;i++)(i%2?a:b).date_overrides[date(i*7)]=false;
 assert.equal(first(a,b),date(256*7));
 assert.equal(first(a,b,'9999-12-31'),null);
 assert.equal(first(task([5]),task([5]),'9999-12-31'),'9999-12-31');
});
test('按计划实际模板编号标记，保留三项间的每一对关系',()=>{
 const tasks=[task([1]),task([1]),task([1]),task([1])];
 const before=structuredClone(tasks);
 const actual=pairs(tasks,start,[1,3,4]);
 assert.deepEqual(actual.map(items=>items.map(r=>r.number)),[[3,4],[],[1,4],[1,3]]);
 assert.equal(description(actual[2]),'与任务 1、4 同日同目标');
 assert.equal(description(actual[1]),'');
 assert.deepEqual(tasks,before);
});
test('所有非空星期组合与逐日独立枚举结果一致',()=>{
 const calendar=Array.from({length:35},(_,n)=>date(n));
 const rows=Array.from({length:127},(_,index)=>{
  const mask=index+1,weekdays=Array.from({length:7},(_,i)=>i+1).filter(day=>mask&(1<<(day-1)));
  const overrides={[date(mask%7)]:false,[date(7+mask%11)]:true,[date(18+mask%6)]:false};
  const expected=calendar.map((day,i)=>overrides[day]??Boolean(mask&(1<<(i%7))));
  return {value:task(weekdays,{date_overrides:overrides}),expected};
 });
 for(const a of rows)for(const b of rows){
  const n=a.expected.findIndex((v,i)=>v&&b.expected[i]);
  assert.equal(first(a.value,b.value),n<0?null:calendar[n]);
 }
});
