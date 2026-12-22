'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const clock=require('../agent_framework/webui/reminder_time.js');

// Each scenario isolates TZ so other tests and the host keep their clocks.
function localTest(zone,verify){
  const modulePath=require.resolve('../agent_framework/webui/reminder_time.js');
  execFileSync(process.execPath,['-e',`
    const assert=require('node:assert/strict');
    const clock=require(${JSON.stringify(modulePath)});
    (${verify.toString()})(clock,assert);
  `],{env:{...process.env,TZ:zone}});
}

test('calendar shortcuts stay at 09:00 across daylight saving and year boundaries',()=>{
  localTest('America/New_York',(clock,assert)=>{
    for(const [start,day,week] of [
      ['2026-03-07T23:50','2026-03-08','2026-03-14'],
      ['2026-10-31T16:30','2026-11-01','2026-11-07'],
      ['2026-12-31T23:59','2027-01-01','2027-01-07'],
      ['2028-02-28T10:30','2028-02-29','2028-03-06']
    ]){
      const now=clock.parse(start)*1000;
      assert.equal(clock.local(clock.quick('tomorrow',now)),day+'T09:00');
      assert.equal(clock.local(clock.quick('week',now)),week+'T09:00');
    }
  });
});

test('a missing local minute is rejected and elapsed hours survive both clock changes',()=>{
  localTest('America/New_York',(clock,assert)=>{
    assert.throws(()=>clock.parse('2026-03-08T02:30'),/当地日历/);
    assert.equal(clock.local(clock.quick('hour',clock.parse('2026-03-08T01:45')*1000+59000)),'2026-03-08T03:45');
    const early=clock.parse('2026-11-01T01:30');
    const late=clock.quick('hour',early*1000);
    assert.equal(late-early,3600);
    assert.equal(clock.zone(early),'UTC-04:00');
    assert.equal(clock.zone(late),'UTC-05:00');
    assert.equal(clock.local(late),clock.local(early));
    assert.equal(clock.parse(clock.local(late),late+17),late+17);
  });
});

test('quarter-hour offsets and the exact original second survive note-only changes',()=>{
  localTest('Asia/Kathmandu',(clock,assert)=>{
    const original=Date.UTC(2026,11,20,22,54,38)/1000;
    assert.equal(clock.zone(original),'UTC+05:45');
    assert.equal(clock.local(original),'2026-12-21T04:39');
    assert.equal(clock.parse('2026-12-21T04:39',original),original);
    assert.equal(clock.parse('2026-12-21T04:40',original),original+22);
  });
});

test('incomplete and invalid minutes cannot be silently normalized',()=>{
  for(const value of ['','2026-02-30T08:30','2026-08-01','2026-08-01T24:00','2026-08-01T09:00Z','1999-01-01T00:00','2101-12-31T12:00'])
    assert.throws(()=>clock.parse(value));
  for(const n of [946684799,4133980800,1780000000.5,'1780000000',NaN,null])assert.equal(clock.inRange(n),false);
  for(const n of [946684800,4133980799])assert.equal(clock.inRange(n),true);
  assert.throws(()=>clock.quick('other'));
});

test('due dates sort first, completed reminders sort by completion, and equality counts as due',()=>{
  const make=(task_id,due_at,updated_at=0)=>({task_id,reminder:{due_at,updated_at,status:updated_at?'completed':'scheduled'}});
  const rows=[make('b',20),make('x',5,10),make('d',9),make('y',1,15),make('a',20)];
  rows.sort(clock.compare);
  assert.deepEqual(rows.map(r=>r.task_id),['d','a','b','y','x']);
  assert.deepEqual(rows.map(r=>clock.category(r.reminder,9)),['due','upcoming','upcoming','completed','completed']);
});
