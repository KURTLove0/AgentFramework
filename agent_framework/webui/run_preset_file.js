'use strict';

const runPresetFile=(()=>{
 const format='agent-framework/run-presets',version=1,maxBytes=1024*1024,maxItems=200;
 const packetFields=['format','version','tenant','workspace','principal','created_at','items'];
 const itemFields=['name','query','relative'];
 const fields=['search','filter','runAgent','runDomain','runSort','runVisibility','runFavorites','runAfter','runBefore'];
 const historyFields=[...fields,'runCursor','runCursorStack'];
 const sorts=['created_desc','created_asc','updated_desc','updated_asc'];
 const statuses=['all','group:running','group:waiting','group:other','QUEUED','QUEUE_PAUSED','CANCELLING',
  'CREATED','RUNNING','RECONCILING','VERIFYING','PAUSED','INTERRUPTED','SUCCEEDED','WAITING_AUTH',
  'WAITING_INPUT','NEEDS_REVIEW','FAILED','EXPIRED','CANCELLED'];
 const relativeDays={today:1,yesterday:1,week:7,month:30};
 const keys=(obj,names)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===names.length&&names.every(name=>Object.hasOwn(obj,name));
 const date=value=>!value||/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
 const cursor=value=>typeof value==='string'&&value.length>0&&value.length<=2048;

 // Navigation history must also restore long edits and the current page.
 function validHistoryQuery(query){
  if(!keys(query,historyFields))return false;
  for(const [key,limit] of [['search',16000],['filter',64],['runAgent',200],['runDomain',200],['runSort',20],['runAfter',10],['runBefore',10]])
   if(typeof query[key]!=='string'||query[key].length>limit)return false;
  if(!['active','archived','all'].includes(query.runVisibility)||!['all','only'].includes(query.runFavorites))return false;
  if(!sorts.includes(query.runSort)||!statuses.includes(query.filter))return false;
  if(!date(query.runAfter)||!date(query.runBefore)||query.runAfter&&query.runBefore&&query.runAfter>query.runBefore)return false;
  if(query.runCursor!==null&&!cursor(query.runCursor)||!Array.isArray(query.runCursorStack)||query.runCursorStack.length>1000)return false;
  if((query.runCursor===null)!==(query.runCursorStack.length===0)||!query.runCursorStack.every((value,index)=>index===0?value===null:cursor(value)))return false;
  return JSON.stringify(query).length<=1048576;
 }
 function validQuery(query){
  return keys(query,fields)&&validHistoryQuery({...query,runCursor:null,runCursorStack:[]})&&
   Array.from(query.search).length<=200&&[query.search,query.runAgent,query.runDomain].every(text=>!/[\r\n\u0000\ud800-\udfff]/u.test(text));
 }
 function same(a,b){
  return a.name===b.name&&a.relative===b.relative&&fields.every(key=>
   a.relative&&(key==='runAfter'||key==='runBefore')||a.query[key]===b.query[key]);
 }

 const identifier=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);
 const clean=text=>!/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u.test(text);
 const sizeError='文件超过 1 MiB，请减少选择或分批导出。';
 function validRange({runAfter,runBefore},relative){
  if(relative==='')return true;
  // These are saved calendar dates. Check their span in UTC, independent of
  // daylight saving transitions and of the day the file is opened.
  return typeof relative==='string'&&Object.hasOwn(relativeDays,relative)&&
   Date.parse(runBefore)-Date.parse(runAfter)===(relativeDays[relative]-1)*86400000;
 }
 function validate(scope,packet){
  if(!keys(packet,packetFields)||packet.format!==format||packet.version!==version||
     !Number.isSafeInteger(packet.created_at)||packet.created_at<=0||packet.created_at>8640000000000000)
   throw Error('无法识别文件格式或版本。请选择从「常用筛选」导出的 JSON 文件。');
  if(!['tenant','workspace','principal'].every(key=>identifier(packet[key])&&packet[key]===scope?.[key]))
   throw Error('账号或工作空间与文件不符，请回到原账号和工作空间。');
  if(!Array.isArray(packet.items)||!packet.items.length||packet.items.length>maxItems)
   throw Error('每份文件需包含 1 至 200 项常用筛选。');
  const names=new Set();
  for(const [i,row] of packet.items.entries()){
   if(!keys(row,itemFields)||typeof row.name!=='string'||!row.name||row.name!==row.name.trim()||row.name.length>48||
      !validQuery(row.query)||![row.name,row.query.search,row.query.runAgent,row.query.runDomain].every(clean)||
      !validRange(row.query,row.relative))
    throw Error('第 '+(i+1)+' 项筛选的名称或条件无效，请检查原始文件。');
   if(names.has(row.name))throw Error('文件中有重复的筛选名称，请检查原始文件。');
   names.add(row.name);
  }
  return packet;
 }
 function encode({tenant,workspace,principal},items,now=Date.now()){
  const scope={tenant,workspace,principal};
  const raw=JSON.stringify(validate(scope,{format,version,...scope,created_at:now,items}));
  if(new TextEncoder().encode(raw).length>maxBytes)throw Error(sizeError);
  return raw;
 }
 function countKeys(raw){
  // After JSON.parse, every colon outside a string represents exactly one
  // property. Count even keys that JSON.parse overwrote, including escaped keys.
  let quoted=false,count=0;
  for(let i=0;i<raw.length;i++){
   if(quoted&&raw[i]==='\\')i++;
   else if(raw[i]==='"')quoted=!quoted;
   else if(!quoted&&raw[i]===':')count++;
  }
  return count;
 }
 function decode(scope,bytes){
  if(!(bytes instanceof ArrayBuffer||bytes instanceof Uint8Array)||!bytes.byteLength)
   throw Error('文件为空或无法读取，请重新选择。');
  if(bytes.byteLength>maxBytes)throw Error(sizeError);
  let raw,packet;
  try{
   raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
   packet=JSON.parse(raw);
  }catch{throw Error('无法读取文件，请选择完整的 UTF-8 JSON 文件。');}
  validate(scope,packet);
  // All three object shapes have fixed fields and contain no other objects.
  if(countKeys(raw)!==packetFields.length+packet.items.length*(itemFields.length+fields.length))
   throw Error('文件中有重复的 JSON 字段，请检查原始文件。');
  return packet;
 }
 return {encode,decode,validQuery,validHistoryQuery,same,maxBytes,maxItems};
})();
if(typeof module==='object'&&module.exports)module.exports=runPresetFile;
