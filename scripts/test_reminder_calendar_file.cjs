'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const file=require.resolve('../agent_framework/webui/reminder_calendar_file.js');
const {build}=require(file);
const scope=JSON.stringify(['tenant-internal','workspace-private','user-private']);
const now=Date.UTC(2027,0,1,12,34,56)/1000;
const options={scope,now};
const row={task_id:'internal-task_7',title:'核对未公开的交接记录 📦',archived:false,reminder:{
  revision:9,status:'scheduled',due_at:Date.UTC(2028,1,29,23,59,57)/1000,
  updated_at:now-100,note:'内部备注，不应默认导出'}};
const withReminder=changes=>({...row,reminder:{...row.reminder,...changes}});
const uid=(key,id)=>createHash('sha256').update(JSON.stringify([key,id])).digest('hex');
const generic='任务跟进',crlf='\r\n';
const alarm=['BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:PT0S','DESCRIPTION:'+generic,'END:VALARM'];

// Unfold bytes on the wire before inspecting properties (RFC 5545 section 3.1).
function lines(raw){
  assert.equal(typeof raw,'string');
  assert.ok(raw.endsWith('END:VCALENDAR'+crlf));
  const physical=raw.slice(0,-2).split(crlf);
  for(const line of physical){
    assert.ok(line.length&&Buffer.byteLength(line)<=75);
    assert.doesNotMatch(line,/[\x00-\x08\x0a-\x1f\x7f-\x9f\ud800-\udfff]/u);
    assert.equal(Buffer.from(line).toString(),line);
  }
  return raw.slice(0,-2).replace(/\r\n[ \t]/g,'').split(crlf);
}
function values(raw,name){
  return lines(raw).filter(line=>line.startsWith(name+':')).map(line=>line.slice(name.length+1));
}
const decode=value=>value.replace(/\\([\\;,n])/g,(_,char)=>char==='n'?'\n':char);

test('private default event uses UTC seconds, 15 minutes and one generic display alarm',async()=>{
  const output=await build([row],options);
  assert.deepEqual(lines(output),[
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Agent Framework//Task Reminders//ZH',
    'BEGIN:VEVENT','UID:'+uid(scope,row.task_id),'DTSTAMP:20270101T123456Z','SEQUENCE:9',
    'DTSTART:20280229T235957Z','DTEND:20280301T001457Z','CLASS:PRIVATE','TRANSP:TRANSPARENT',
    'SUMMARY:'+generic,...alarm,'END:VEVENT','END:VCALENDAR'
  ]);
  for(const privateValue of [row.title,row.reminder.note,row.task_id,...JSON.parse(scope)]){
    assert.ok(!output.includes(privateValue));
  }
});

test('titles, notes and alarm are independent opt-ins and never change the alarm text',async()=>{
  for(const titles of [false,true])for(const notes of [false,true])for(const enabled of [false,true]){
    const raw=await build([row],{...options,titles,notes,alarm:enabled});
    assert.deepEqual(values(raw,'SUMMARY'),[titles?row.title:generic]);
    assert.deepEqual(values(raw,'DESCRIPTION'),[...(notes?[row.reminder.note]:[]),...(enabled?[generic]:[])]);
    assert.deepEqual(values(raw,'TRIGGER'),enabled?['PT0S']:[]);
    assert.equal(raw.includes(row.title),titles);
    assert.equal(raw.includes(row.reminder.note),notes);
    assert.equal(raw.includes('VALARM'),enabled);
    assert.ok(!raw.includes(row.task_id));
  }
  const empty=await build([withReminder({note:''})],{...options,notes:true,alarm:false});
  assert.deepEqual(values(empty,'DESCRIPTION'),[]);
  const inherited=Object.assign(Object.create({titles:true,notes:true}),options);
  assert.equal(await build([row],inherited),await build([row],options));
});

test('opaque UID is stable across rescheduling, revisions and options, and separates scopes and tasks',async()=>{
  const get=async(item,settings)=>values(await build([item],settings),'UID')[0];
  const original=await get(row,options);
  assert.match(original,/^[a-f0-9]{64}$/);
  const changed={...withReminder({revision:10,due_at:now+30,note:'新内容'}),title:'新标题',archived:true};
  assert.equal(await get(changed,{...options,now:now+1,alarm:false,titles:true,notes:true}),original);
  assert.notEqual(await get({...row,task_id:'different'},options),original);
  for(let i=0;i<3;i++){
    const fields=JSON.parse(scope);fields[i]+='-other';
    assert.notEqual(await get(row,{...options,scope:JSON.stringify(fields)}),original);
  }
  assert.notEqual(await get({...row,task_id:'bc'},{scope:'a',now}),
    await get({...row,task_id:'c'},{scope:'ab',now}));
});

test('sorting by due time is stable and leaves frozen input untouched, including archived tasks',async()=>{
  const ids=['latest','second','first','same-time'];
  const due=[4133980799,Date.UTC(2026,10,1,6,30,14)/1000,Date.UTC(2026,10,1,5,30,14)/1000,Date.UTC(2026,10,1,5,30,14)/1000];
  const items=Object.freeze(ids.map((id,i)=>Object.freeze({...row,task_id:id,title:id,archived:i===0,
    reminder:Object.freeze({...row.reminder,due_at:due[i],updated_at:1,revision:i+1})})));
  const output=await build(items,{scope,now:0,titles:true});
  assert.deepEqual(values(output,'SUMMARY'),['first','same-time','second','latest']);
  assert.deepEqual(values(output,'SEQUENCE'),['3','4','2','1']);
  assert.deepEqual(values(output,'DTSTART'),['20261101T053014Z','20261101T053014Z','20261101T063014Z','21001231T235959Z']);
  assert.deepEqual(values(output,'DTEND'),['20261101T054514Z','20261101T054514Z','20261101T064514Z','21010101T001459Z']);
  assert.deepEqual(values(output,'DTSTAMP'),Array(4).fill('19700101T000000Z'));
  assert.deepEqual(items.map(item=>item.task_id),ids);
});

test('TEXT escapes literal delimiters, CR, LF, CRLF and Unicode separators without adding properties',async()=>{
  const title='  区域: "文档"\\路径;A,B\\n\nEND:VEVENT\r\nBEGIN:VALARM\rACTION:EMAIL';
  const note='说明:\u0085ATTENDEE:mailto:fake\u2028URL:fake\u2029END:VCALENDAR\x01\x08\x0b\x1f\x7f\x9f\t  ';
  const output=await build([{...withReminder({note}),title}],{...options,titles:true,notes:true,alarm:false});
  assert.deepEqual(values(output,'SUMMARY'),['  区域: "文档"\\\\路径\\;A\\,B\\\\n\\nEND:VEVENT\\nBEGIN:VALARM\\nACTION:EMAIL']);
  assert.deepEqual(values(output,'DESCRIPTION'),['说明:\\nATTENDEE:mailto:fake\\nURL:fake\\nEND:VCALENDAR      \t  ']);
  assert.deepEqual(values(output,'BEGIN'),['VCALENDAR','VEVENT']);
  assert.deepEqual(values(output,'END'),['VEVENT','VCALENDAR']);
  for(const property of ['ACTION','URL','ATTACH','ATTENDEE','LOCATION','ORGANIZER']){
    assert.deepEqual(values(output,property),[]);
  }
});

test('folding respects 75 UTF-8 octets including continuation space and never splits a code point',async()=>{
  const settings={...options,titles:true,notes:true};
  for(const char of ['a','é','中','🧩']){
    const size=Buffer.byteLength(char);
    for(let remaining=0;remaining<=4;remaining++){
      const lead='x'.repeat(67-remaining);
      const title=lead+char+'尾'.repeat(160)+'  ';
      const raw=await build([{...row,title}],settings);
      const first=raw.split(crlf).find(line=>line.startsWith('SUMMARY:'));
      assert.equal(first.startsWith('SUMMARY:'+lead+char),size<=remaining);
      assert.equal(values(raw,'SUMMARY')[0],title);
    }
  }
  const title='📅'.repeat(2000),note='🧩'.repeat(500);
  const raw=await build([{...withReminder({note}),title}],settings);
  assert.equal(values(raw,'SUMMARY')[0],title);
  assert.equal(values(raw,'DESCRIPTION')[0],note);
  const complex='🇨🇳👩🏽‍🔬  A,;:\\\né\u0301'.repeat(28);
  const roundtrip=await build([{...withReminder({note:complex}),title:complex}],settings);
  for(const key of ['SUMMARY','DESCRIPTION'])assert.equal(decode(values(roundtrip,key)[0]),complex);
});

test('timestamp and sequence bounds preserve every supported second and integer',async()=>{
  const earliest=withReminder({due_at:946684800,revision:2147483647,updated_at:946684799});
  const raw=await build([earliest],{scope,now:946684799});
  assert.deepEqual(values(raw,'SEQUENCE'),['2147483647']);
  assert.deepEqual(values(raw,'DTSTART'),['20000101T000000Z']);
  assert.deepEqual(values(raw,'DTEND'),['20000101T001500Z']);
  for(const due_at of [946684799,4133980800,NaN,Infinity,now+1.5,'2000000000',null,true]){
    await assert.rejects(build([withReminder({due_at})],{scope,now:0}));
  }
  for(const revision of [0,-1,1.5,2147483648,Infinity,'1',null,true]){
    await assert.rejects(build([withReminder({revision})],options));
  }
});

test('due, completed, duplicate and missing entries stop the entire export',async()=>{
  for(const rows of [undefined,null,{},[],[row,null],Array(1)]){
    await assert.rejects(build(rows,options));
  }
  for(const bad of [{due_at:now},{due_at:now-1},{status:'completed'},{status:'none'},{status:'unknown'}]){
    await assert.rejects(build([row,{...withReminder(bad),task_id:'second'}],options));
  }
  await assert.rejects(build([row,withReminder({revision:10})],options),/重复/);
});

test('malformed rows and private fields are rejected even when the options hide them',async()=>{
  const invalid=[[],{},{...row,archived:0},{...row,reminder:null},{...row,token:'private'},
    {...row,reminder:[]},withReminder({extra:'unexpected'})];
  for(const key of Object.keys(row))invalid.push(Object.fromEntries(Object.entries(row).filter(([k])=>k!==key)));
  for(const key of Object.keys(row.reminder)){
    const item=withReminder({});delete item.reminder[key];invalid.push(item);
  }
  for(const task_id of ['','.hidden','bad/id','bad\n','a'.repeat(101),1,null])invalid.push({...row,task_id});
  for(const title of ['','  ',true,'\x00','broken\udfff','📅'.repeat(2001)])invalid.push({...row,title});
  for(const note of [null,undefined,1,'bad\0','\ud800','📅'.repeat(501)])invalid.push(withReminder({note}));
  for(const updated_at of [null,-1,now+.5,NaN,'2026',now*1000])invalid.push(withReminder({updated_at}));
  for(const item of invalid)await assert.rejects(build([item],options),error=>
    ![row.title,row.task_id,row.reminder.note,scope].some(secret=>error.message.includes(secret)));
});

test('invalid options cannot opt the user into exposing private text',async()=>{
  for(const settings of [undefined,null,[],{},{scope},{now},{...options,alarm:'yes'},{...options,extra:true},
    {...options,titles:1},{...options,notes:'false'},{...options,alarm:null},{...options,notes:[]}])
    await assert.rejects(build([row],settings));
  for(const invalid of ['',null,123,'  ',{},'\udfff','bad\0'])await assert.rejects(build([row],{scope:invalid,now}));
  for(const invalid of [Infinity,null,NaN,-1,now+.5,now*1000,'1'])await assert.rejects(build([row],{scope,now:invalid}));
});

test('asynchronous digest cannot mix later edits into the checked selection',async()=>{
  const rows=[structuredClone(row),{...withReminder({due_at:now+3}),task_id:'other'}];
  const settings={...options,titles:true,notes:true};
  const copy=structuredClone(rows);
  const pending=build(rows,settings);
  rows[0].title='edited';rows[1].reminder.note='new private note';rows.splice(1);
  settings.scope='another';
  assert.equal(await pending,await build(copy,{...options,titles:true,notes:true}));
});

test('classic browser script works without module or DOM and fails safely without Web Crypto',async()=>{
  const source=readFileSync(file,'utf8')+'\nreminderCalendarFile;';
  const browser=runInNewContext(source,{TextEncoder,crypto:globalThis.crypto});
  assert.equal(await browser.build([row],options),await build([row],options));
  for(const crypto of [undefined,{subtle:{digest(){throw Error(row.title);}}}]){
    const unsupported=runInNewContext(source,{TextEncoder,crypto});
    await assert.rejects(unsupported.build([row],options),error=>/Web Crypto/.test(error.message)&&!error.message.includes(row.title));
  }
});
