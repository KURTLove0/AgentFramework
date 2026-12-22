'use strict';

// This file contains schedule snapshots only. Importing one never grants a
// storage handle or confirms an outstanding request.
const dailyDraftFile=(()=>{
 const store=typeof module==='object'&&module.exports?require('./daily_draft_store.js'):dailyDraftStore;
 const format='agent-framework/daily-drafts',version=1,maxBytes=4*1024*1024,maxItems=32;
 const utf8=new TextEncoder();
 const timestamp=n=>Number.isSafeInteger(n)&&n>0&&n<=8640000000000000;
 const sizeError='文件超过 4 MiB，请减少选择或分批备份。';
 const scopeError='账号或工作空间与备份不符，请回到原账号和工作空间。';
 const formatError='无法识别备份格式或版本。请选择从「每日任务」导出的草稿 JSON 文件。';
 function field(value,key){
  const descriptor=Object.getOwnPropertyDescriptor(value,key);
  return descriptor?.enumerable&&Object.hasOwn(descriptor,'value');
 }
 function shape(value,keys){
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&!('toJSON' in value)&&
   [null,Object.prototype].includes(Object.getPrototypeOf(value))&&
   Reflect.ownKeys(value).length===keys.length&&keys.every(key=>field(value,key));
 }
 function checkOrigin(origin){
  try{store.prefix(origin);}catch{throw Error(scopeError);}
 }
 function checkItem(item,index){
  if(!shape(item,['updated_at','record'])||!timestamp(item.updated_at)||!store.valid(item.record))
   throw Error('第 '+(index+1)+' 份计划草稿格式无效，请检查原始备份。');
  // Reserve 1,024 UTF-16 units of the store's 524,288 for its envelope,
  // including the bounded origin and two fresh identifiers.
  if(JSON.stringify(item.record).length>524288-1024)
   throw Error('第 '+(index+1)+' 份计划草稿过大，无法存入当前标签页。');
 }
 function validate(origin,packet){
  if(!shape(packet,['format','version','origin','created_at','items'])||packet.format!==format||
     packet.version!==version||!timestamp(packet.created_at))throw Error(formatError);
  checkOrigin(origin);
  if(packet.origin!==origin)throw Error(scopeError);
  const {items}=packet;
  if(!Array.isArray(items)||!items.length||items.length>maxItems||'toJSON' in items||
     Reflect.ownKeys(items).length!==items.length+1)
   throw Error('每份备份需包含 1 至 32 份计划草稿。');
  for(let i=0;i<items.length;i++){
   if(!field(items,i))throw Error(formatError);
   checkItem(items[i],i);
  }
  return packet;
 }
 function identity(record){
  if(!store.valid(record))throw Error('计划草稿格式无效，无法比较。');
  // Validation bounds the shape before walking it. Only the editor selection
  // is incidental. Keep task order, date ranges and pending saves distinct.
  const {position,...content}=record;
  return JSON.stringify(content,(_,value)=>value&&typeof value==='object'&&!Array.isArray(value)?
   Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value);
 }
 // Charge one comma per item and credit the first comma in the header.
 function itemBytes(item){
  checkItem(item,0);
  return utf8.encode(JSON.stringify(item)).length+1;
 }
 function capacity(origin,now=Date.now()){
  checkOrigin(origin);
  if(!timestamp(now))throw Error(formatError);
  return maxBytes+1-utf8.encode(JSON.stringify({format,version,origin,created_at:now,items:[]})).length;
 }
 function encode(origin,items,now=Date.now()){
  const raw=JSON.stringify(validate(origin,{format,version,origin,created_at:now,items}));
  if(utf8.encode(raw).length>maxBytes)throw Error(sizeError);
  return raw;
 }
 function countKeys(raw){
  // Every colon outside a string in valid JSON denotes a property. A key
  // overwritten by JSON.parse, even an escaped spelling, loses one colon.
  let quoted=false,count=0,depth=0;
  for(let i=0;i<raw.length;i++){
   const c=raw[i];
   if(quoted&&c==='\\')i++;
   else if(c==='"')quoted=!quoted;
   else if(!quoted){
    if(c===':')count++;
    else if(c==='{'||c==='['){
     if(++depth>8)throw Error(formatError); // Through weekdays or date_overrides.
    }else if(c==='}'||c===']')depth--;
   }
  }
  return count;
 }
 function decode(origin,bytes){
  if(!(bytes instanceof Uint8Array)||!bytes.byteLength)throw Error('备份文件为空或无法读取，请重新选择。');
  if(bytes.byteLength>maxBytes)throw Error(sizeError);
  let packet,count;
  try{
   const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
   count=countKeys(raw);
   packet=JSON.parse(raw);
  }catch{throw Error('无法读取文件，请选择完整的 UTF-8 JSON 备份。');}
  validate(origin,packet);
  if(count!==countKeys(JSON.stringify(packet)))throw Error('备份中有重复的 JSON 字段，请检查原始文件。');
  return packet;
 }
 return {encode,decode,identity,maxBytes,maxItems,itemBytes,capacity};
})();
if(typeof module==='object'&&module.exports)module.exports=dailyDraftFile;
