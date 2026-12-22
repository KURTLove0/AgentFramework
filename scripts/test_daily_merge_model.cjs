'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {dailyMergePlan:plan,dailyCalendarMergePlan:calendar,dailyMergeResult:result}=
 require('../agent_framework/webui/daily_merge_model.js');

function task(id,changes={}){
 return {change_id:id,goal:'核对 '+id,agent_id:'agent-b',agent_revision:3,execution_mode:'conversation',
  grant:false,consent:false,mcp_consent:false,weekdays:[1,3,5],date_overrides:{},...changes};
}
function business(id,changes={}){
 const t=task(id,changes);
 delete t.execution_mode;
 return t;
}
function settings(...tasks){
 return {revision:4,enabled:false,daily_time:'09:00',auto_start:false,timezone:'UTC',tasks};
}
function drafts(base){
 return [structuredClone(base),{...structuredClone(base),revision:7}];
}
function changes(p){
 return p.entries.map(e=>[e.id,e.source,e.number,e.localNumber,e.remoteNumber]);
}

test('merges independent changes using the latest revision and keeps separate tasks with identical goals',()=>{
 const original=settings(task('a'),task('b'),task('c',{goal:'核对 a'}));
 const [local,remote]=drafts(original);
 local.tasks[0].goal='  发货明细 📋\n<交接单> & 收据  ';
 remote.tasks[2].date_overrides['2027-01-01']=false;
 remote.daily_time='11:00';
 const p=plan(original,local,remote);
 assert.deepEqual(changes(p),[['timing','remote',null,null,null],['task-1','local',1,1,1],['task-3','remote',3,3,3]]);
 const expected=structuredClone(remote);
 expected.tasks[0]=structuredClone(local.tasks[0]);
 // Neither a later catalog refresh nor an edit to the result can leak into
 // this review. Supplying a choice for a non-conflict has no effect.
 remote.tasks[2].date_overrides={};
 local.tasks[0].goal='改写';
 const first=result(p,{'task-1':'remote'});
 assert.deepEqual(first,{settings:expected,pending:[],error:''});
 first.settings.tasks[0].weekdays.length=0;
 first.settings.tasks[2].date_overrides={};
 assert.deepEqual(result(p).settings,expected);
});

test('upgrades missing calendars without inventing changes or modifying legacy snapshots',()=>{
 const old=task('old');
 delete old.weekdays;
 delete old.date_overrides;
 const original=settings(old,task('second',{date_overrides:{'2027-02-12':false,'2027-01-01':true}}));
 const [local,remote]=drafts(original);
 local.tasks[0]={...old,goal:' 核对 old ',weekdays:[7,6,5,4,3,2,1],date_overrides:{}};
 remote.tasks[1].date_overrides={'2027-01-01':true,'2027-02-12':false};
 const p=plan(original,local,remote);
 assert.deepEqual(p.entries,[]);
 assert.equal(old.weekdays,undefined);
 assert.equal(local.tasks[0].weekdays[0],7);
 assert.deepEqual(result(p).settings.tasks,[task('old',{weekdays:[1,2,3,4,5,6,7]}),remote.tasks[1]]);
});

test('a matching edit on both sides needs no choice and uses the server spelling',()=>{
 const original=settings(task('first'));
 const [local,remote]=drafts(original);
 local.tasks[0].goal='  新要求\n';
 remote.tasks[0].goal='新要求';
 local.auto_start=remote.auto_start=true;
 const p=plan(original,local,remote);
 assert.deepEqual(changes(p),[['timing','both',null,null,null],['task-1','both',1,1,1]]);
 assert.deepEqual(result(p).settings,remote);
});

test('timing and authorized tasks require separate complete decisions, even on edits to different fields',()=>{
 const original=settings(task('constructor',{consent:true,mcp_consent:true}));
 const [local,remote]=drafts(original);
 Object.assign(local,{daily_time:'11:20',timezone:'Asia/Shanghai'});
 Object.assign(remote,{enabled:true,auto_start:true});
 Object.assign(local.tasks[0],{goal:'新要求',agent_revision:4,consent:false,mcp_consent:false});
 remote.tasks[0].weekdays=[6];
 const p=plan(original,local,remote);
 assert.deepEqual(changes(p),[['timing','choose',null,null,null],['task-1','choose',1,1,1]]);
 assert.deepEqual(result(p),{settings:null,pending:['timing','task-1'],error:''});
 assert.deepEqual(result(p,Object.create({timing:'local'})).pending,['timing','task-1']);
 assert.deepEqual(result(p,{timing:'local','task-1':'both'}).pending,['task-1']);
 assert.deepEqual(result(p,{timing:'local','task-1':'remote'}).settings,
  {...local,revision:7,tasks:remote.tasks});
 assert.deepEqual(result(p,{timing:'remote','task-1':'local'}).settings,{...remote,tasks:local.tasks});
});

test('restores a contested deletion at the original position, keeps remote additions first',()=>{
 const original=settings(task('a'),task('b'),task('c'),task('d'),task('e'));
 const [local,remote]=drafts(original);
 local.tasks=[task('b',{agent_revision:4}),task('c'),task('e'),task('new-local')];
 remote.tasks=[task('a'),task('c'),task('d',{goal:'保留原位置'}),task('new-remote')];
 const p=plan(original,local,remote);
 assert.deepEqual(changes(p),[
  ['task-1','local',1,null,1],['task-2','choose',2,1,null],['task-4','choose',4,null,3],
  ['task-5','remote',5,3,null],['task-6','remote',null,null,4],['task-7','local',null,4,null]
 ]);
 assert.deepEqual(result(p,{'task-2':'local','task-4':'remote'}).settings.tasks,
  [local.tasks[0],task('c'),remote.tasks[2],task('new-remote'),task('new-local')]);
 assert.deepEqual(result(p,{'task-2':'remote','task-4':'local'}).settings.tasks,
  [task('c'),task('new-remote'),task('new-local')]);
});

test('agreed removal and matching additions appear once, differing additions with one ID need a choice',()=>{
 const original=settings(task('remove'));
 const [local,remote]=drafts(original);
 local.tasks=[task('new'),task('new2',{goal:'未保存'})];
 remote.tasks=[task('new'),task('new2',{goal:'已保存'})];
 const p=plan(original,local,remote);
 assert.deepEqual(changes(p),[
  ['task-1','both',1,null,null],['task-2','both',null,1,1],['task-3','choose',null,2,2]
 ]);
 assert.deepEqual(result(p,{'task-3':'remote'}).settings,remote);
 assert.deepEqual(result(p,{'task-3':'local'}).settings.tasks,local.tasks);
});

test('a business template keeps its own permissions in a mixed list with stable identifiers',()=>{
 const original=settings(task('a'),business('x',{grant:true}),task('b'),business('y',{mcp_consent:true}));
 const [local,remote]=drafts(original);
 local.tasks[0].goal='修改目标';
 local.tasks[1].grant=false;
 remote.tasks[2].weekdays=[7];
 remote.tasks[3].goal='另一页的目标';
 const p=plan(original,local,remote);
 assert.deepEqual(p.entries.map(e=>e.source),['local','local','remote','remote']);
 assert.deepEqual(result(p).settings.tasks,[...local.tasks.slice(0,2),...remote.tasks.slice(2)]);
});

test('duplicate IDs, retargeted business objects, mode changes and reordered tasks require intact lists',()=>{
 for(const [before,after] of [
  [[task('a'),task('a',{goal:'另一项'})],[task('a')]],
  [[business('x'),task('b')],[business('y'),task('b')]],
  [[business('x'),task('b')],[task('x'),task('b')]],
  [[task('a'),task('b')],[task('b'),task('a')]]
 ]){
  const original=settings(...before);
  const [local,remote]=drafts(original);
  local.tasks[0].goal='修改目标';
  local.daily_time='10:05';
  remote.tasks=after;
  const p=plan(original,local,remote);
  assert.deepEqual(changes(p),[['timing','local',null,null,null],['list','choose',null,null,null]]);
  assert.deepEqual(result(p).pending,['list']);
  assert.deepEqual(result(p,{list:'local'}).settings,{...local,revision:7});
  assert.deepEqual(result(p,{list:'remote'}).settings,{...remote,daily_time:'10:05'});
 }
});

test('one-sided list replacement stays independent from timing changes',()=>{
 const original=settings(task('a'),task('b'));
 const [local,remote]=drafts(original);
 local.enabled=true;
 remote.tasks.reverse();
 const p=plan(original,local,remote);
 assert.deepEqual(changes(p),[['timing','local',null,null,null],['list','remote',null,null,null]]);
 assert.deepEqual(result(p).settings,{...remote,enabled:true});
});

test('independent additions beyond capacity offer two intact lists without truncation',()=>{
 const original=settings(...Array.from({length:15},(_,i)=>task('a'+i)));
 const [local,remote]=drafts(original);
 local.tasks.push(task('last'));
 remote.tasks.push(task('different-last'));
 const p=plan(original,local,remote);
 assert.deepEqual(result(p).pending,['list']);
 assert.deepEqual(result(p,{list:'local'}).settings.tasks,local.tasks);
 assert.deepEqual(result(p,{list:'remote'}).settings,remote);
});

test('a disputed deletion can resolve capacity without losing either new template',()=>{
 const original=settings(...Array.from({length:15},(_,i)=>task('a'+i)));
 const [local,remote]=drafts(original);
 local.tasks.shift();
 local.tasks.push(task('last'));
 remote.tasks[0].goal='另一页修改';
 remote.tasks.push(task('different-last'));
 const p=plan(original,local,remote);
 const tooMany=result(p,{'task-1':'remote'});
 assert.equal(tooMany.settings,null);
 assert.match(tooMany.error,/16/);
 assert.deepEqual(result(p,{'task-1':'local'}).settings.tasks,
  [...original.tasks.slice(1),task('different-last'),task('last')]);
});

test('duplicate target detection follows the server key including a trimmed goal',()=>{
 const original=settings(task('a'),task('a',{goal:'另一项'}));
 const [local,remote]=drafts(original);
 local.tasks[1].goal='核对 a ';
 remote.tasks[1].goal='再次修改';
 const p=plan(original,local,remote);
 const duplicate=result(p,{list:'local'});
 assert.equal(duplicate.settings,null);
 assert.match(duplicate.error,/重复/);
 assert.deepEqual(result(p,{list:'remote'}).settings,remote);
});

test('partial snapshots and incompatible revisions cannot form a review',()=>{
 const original=settings(task('a'));
 const [local,remote]=drafts(original);
 assert.throws(()=>plan(original,remote,local),/版本/);
 assert.throws(()=>plan(original,local,original),/版本/);
 assert.throws(()=>plan(original,local,{...remote,revision:'7'}),/版本/);
 for(const changes of [{mcp_consent:null},{goal:undefined},{date_overrides:[]},{weekdays:[1,1]}]){
  assert.throws(()=>plan(original,local,{...remote,tasks:[task('a',changes)]}),/不完整/);
 }
});

test('calendar changes combine independently by template and date without moving authorizations',()=>{
 const original=settings(
  business('stock',{grant:true,date_overrides:{'2026-12-01':false,'2027-01-01':true}}),
  business('stock',{goal:'第二轮复核',mcp_consent:true}));
 const [local,remote]=drafts(original);
 delete local.tasks[0].date_overrides['2026-12-01'];
 local.tasks[0].date_overrides['2027-01-05']=false;
 remote.tasks[0].date_overrides['2027-01-02']=true;
 remote.tasks[1].date_overrides['2027-01-05']=true;
 const p=calendar(original,local,remote);
 assert.equal(p.calendar,true);
 assert.equal(p.limit,128);
 assert.deepEqual(changes(p),[
  ['date-1-2026-12-01','local',1,1,1],['date-1-2027-01-02','remote',1,1,1],
  ['date-1-2027-01-05','local',1,1,1],['date-2-2027-01-05','remote',2,2,2]
 ]);
 const expected=structuredClone(remote);
 expected.tasks[0].date_overrides={'2027-01-01':true,'2027-01-02':true,'2027-01-05':false};
 remote.tasks[1].date_overrides={};
 const merged=result(p);
 assert.deepEqual(merged,{settings:expected,pending:[],error:''});
 delete merged.settings.tasks[1].date_overrides['2027-01-05'];
 assert.deepEqual(result(p).settings,expected);
});

test('every three-way combination distinguishes regular schedule, explicit skip and explicit inclusion',()=>{
 const day='2028-02-29',id='date-1-'+day;
 const set=value=>value===null?{}:{[day]:value};
 const values=[true,false,null];
 for(const before of values)for(const here of values)for(const saved of values){
  const original=settings(task('a',{date_overrides:set(before)}));
  const [local,remote]=drafts(original);
  local.tasks[0].date_overrides=set(here);
  remote.tasks[0].date_overrides=set(saved);
  const p=calendar(original,local,remote);
  if(here===before&&saved===before)assert.deepEqual(p.entries,[]);
  else{
   const [entry]=p.entries;
   assert.deepEqual([entry.id,entry.kind,entry.day,entry.base,entry.local,entry.remote],
    [id,'date',day,before,here,saved]);
  }
  if(here===saved||here===before||saved===before){
   assert.deepEqual(result(p).settings.tasks[0].date_overrides,set(here===before?saved:here));
  }else{
   assert.deepEqual(result(p),{settings:null,pending:[id],error:''});
   assert.deepEqual(result(p,{[id]:'local'}).settings.tasks[0].date_overrides,set(here));
   assert.deepEqual(result(p,{[id]:'remote'}).settings.tasks[0].date_overrides,set(saved));
  }
 }
});

test('a calendar cannot accept changed timing, order, weekly defaults, target, agent or permissions',()=>{
 const original=settings(task('a'),business('b'));
 const mutations=[
  s=>{s.daily_time='17:30';},s=>{s.timezone='Asia/Tokyo';},s=>{s.enabled=true;},s=>{s.auto_start=true;},
  s=>s.tasks.reverse(),s=>s.tasks.pop(),s=>s.tasks.push(task('c')),
  ...[{weekdays:[5]},{goal:'改动'},{change_id:'other'},{agent_id:'another'},{agent_revision:5},
   {grant:true},{mcp_consent:true},{consent:true},{execution_mode:'conversation'}]
   .map(fields=>s=>Object.assign(s.tasks[1],fields))
 ];
 for(const mutate of mutations)for(const side of [0,1]){
  const pair=drafts(original);
  mutate(pair[side]);
  assert.equal(calendar(original,...pair),null);
 }
 const pair=drafts(original);
 for(const s of pair)s.tasks[1].agent_revision=5;
 assert.equal(calendar(original,...pair),null);
});

test('a legacy calendar with no defaults remains compatible with explicit all-week settings',()=>{
 const original=settings(task('a'));
 delete original.tasks[0].weekdays;
 delete original.tasks[0].date_overrides;
 const [local,remote]=drafts(original);
 local.tasks[0].weekdays=[1,2,3,4,5,6,7];
 local.tasks[0].date_overrides={'2027-01-01':false};
 assert.deepEqual(result(calendar(original,local,remote)).settings,{...local,revision:7});
 assert.equal(remote.tasks[0].weekdays,undefined);
});

test('when no combination fits, choose a full calendar for that template and merge other dates normally',()=>{
 const unchanged={'2027-01-01':false};
 const original=settings(task('a',{date_overrides:unchanged}),task('b'));
 const [local,remote]=drafts(original);
 local.tasks[0].date_overrides['2027-01-02']=false;
 remote.tasks[0].date_overrides['2027-01-03']=true;
 local.tasks[1].date_overrides['2027-01-06']=false;
 remote.tasks[1].date_overrides['2027-01-07']=true;
 const p=calendar(original,local,remote,2);
 assert.deepEqual(changes(p),[
  ['task-1','choose',1,1,1],['date-2-2027-01-06','local',2,2,2],['date-2-2027-01-07','remote',2,2,2]
 ]);
 assert.equal(p.entries[0].kind,'task');
 assert.deepEqual(result(p).pending,['task-1']);
 for(const [side,expected] of [['local',local],['remote',remote]]){
  const merged=result(p,{'task-1':side});
  assert.deepEqual(merged.settings.tasks[0],expected.tasks[0]);
  assert.deepEqual(merged.settings.tasks[1].date_overrides,{'2027-01-06':false,'2027-01-07':true});
 }
});

test('a disputed reset can make room for both additions, while an explicit skip still counts',()=>{
 const original=settings(task('a'),task('b',{date_overrides:{'2027-01-01':true}}));
 const [local,remote]=drafts(original);
 local.tasks[1].date_overrides={'2027-01-02':false};
 remote.tasks[1].date_overrides={'2027-01-01':false,'2027-01-03':false};
 const p=calendar(original,local,remote,2);
 const id='date-2-2027-01-01';
 assert.deepEqual(result(p).pending,[id]);
 const over=result(p,{[id]:'remote'});
 assert.equal(over.settings,null);
 assert.match(over.error,/任务 2.*超过 2/);
 assert.deepEqual(result(p,{[id]:'local'}).settings.tasks[1].date_overrides,{'2027-01-02':false,'2027-01-03':false});
});

test('calendar IDs require valid ISO days and a positive integer limit',()=>{
 const original=settings(task('a'));
 const [local,remote]=drafts(original);
 assert.throws(()=>calendar(original,local,remote,0),/上限/);
 for(const day of ['2027-02-29','0000-01-02','2027-01-02T15:00:00Z','20270112','<date>']){
  remote.tasks[0].date_overrides={[day]:false};
  assert.throws(()=>calendar(original,local,remote),/不完整/);
 }
});
