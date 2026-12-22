'use strict';

// An offline iCalendar snapshot. Only fields explicitly selected for export
// go into event text. No task link, account identifier or calendar address.
const reminderCalendarFile=(()=>{
 const label='任务跟进',crlf='\r\n',encoder=new TextEncoder();
 const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
 const validText=value=>typeof value==='string'&&!/[\0\ud800-\udfff]/u.test(value);
 const seconds=n=>Number.isSafeInteger(n)&&n>=0&&n<4133980800;
 const utc=n=>new Date(n*1000).toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';

 // RFC 5545 sections 3.1 and 3.3.11. Escape literal backslashes before
 // encoding line breaks. A colon in TEXT is not an escapable delimiter.
 function text(value){
  return value.replace(/[\\;,]/g,'\\$&').replace(/\r\n|[\r\n\u0085\u2028\u2029]/g,'\\n')
   .replace(/[\x01-\x08\x0b-\x1f\x7f-\x9f]/g,' ');
 }
 function fold(line){
  let bytes=0,out='';
  for(const character of line){
   const point=character.codePointAt(0);
   const size=point<0x80?1:point<0x800?2:point<0x10000?3:4;
   if(bytes+size>75){
    out+=crlf+' ';
    bytes=1; // The continuation space is part of the next physical line.
   }
   out+=character;
   bytes+=size;
  }
  return out;
 }
 async function uid(scope,id){
  // An opaque, stable UID (RFC 7986 section 5.3) survives edits and changes
  // to the export options. Scope and task IDs never appear in clear text.
  const input=encoder.encode(JSON.stringify([scope,id]));
  try{
   const hash=await globalThis.crypto.subtle.digest('SHA-256',input);
   return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
  }catch{
   throw Error('无法生成日历事件编号，请使用支持 Web Crypto 的浏览器重试。');
  }
 }
 async function build(rows,options){
  if(!options||typeof options!=='object'||Array.isArray(options)||
     Object.keys(options).some(k=>!['scope','now','titles','notes','alarm'].includes(k)))
   throw Error('日历导出设置无效，请重新选择。');
  const {scope,now,titles=false,notes=false,alarm=true}={...options};
  if(!validText(scope)||!scope.trim()||!seconds(now)||![titles,notes,alarm].every(v=>typeof v==='boolean'))
   throw Error('请核对当前工作空间、时间和导出设置。');
  if(!Array.isArray(rows)||!rows.length)throw Error('请至少选择一条未到期的跟进提醒。');

  // Snapshot all selected values before yielding to Web Crypto, so an edit
  // during export cannot change the content of an already checked event.
  const items=[],seen=new Set();
  for(const row of rows){
   if(!exact(row,['task_id','title','archived','reminder'])||
      !exact(row.reminder,['revision','status','due_at','note','updated_at']))
    throw Error('跟进提醒格式无效，请刷新后重试。');
   const {task_id:id,title,archived,reminder}=row;
   const {revision,status,due_at:due,note,updated_at:updated}=reminder;
   if(typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(id)||typeof archived!=='boolean'||
      !validText(title)||!title.trim()||Array.from(title).length>2000||
      !Number.isSafeInteger(revision)||revision<1||revision>2147483647||
      !seconds(due)||due<946684800||!seconds(updated)||!validText(note)||Array.from(note).length>500)
    throw Error('跟进提醒数据无效，请刷新后重试。');
   if(status!=='scheduled'||due<=now)throw Error('所选提醒已到期或不再待跟进，请重新选择。');
   if(seen.has(id))throw Error('选择中有重复的跟进提醒，请重新选择。');
   seen.add(id);
   items.push({id,revision,due,summary:titles?text(title):label,description:notes?text(note):''});
  }
  items.sort((a,b)=>a.due-b.due);
  const stamp=utc(now);
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Agent Framework//Task Reminders//ZH'];
  for(const item of items){
   lines.push('BEGIN:VEVENT','UID:'+await uid(scope,item.id),'DTSTAMP:'+stamp,'SEQUENCE:'+item.revision,
    'DTSTART:'+utc(item.due),'DTEND:'+utc(item.due+900),'CLASS:PRIVATE','TRANSP:TRANSPARENT',
    fold('SUMMARY:'+item.summary));
   if(item.description)lines.push(fold('DESCRIPTION:'+item.description));
   if(alarm)lines.push('BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:PT0S','DESCRIPTION:'+label,'END:VALARM');
   lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR','');
  return lines.join(crlf);
 }
 return {build};
})();
if(typeof module==='object'&&module.exports)module.exports=reminderCalendarFile;
