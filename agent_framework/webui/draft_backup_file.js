'use strict';

// Exchange text only. No send receipts, storage tokens, automatic actions or
// server-provided labels belong in this format.
const draftBackupFile=(()=>{
 const format='agent-framework/message-drafts',version=1,maxBytes=4*1024*1024,maxItems=100;
 const keys=(obj,names)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===names.length&&names.every(name=>Object.hasOwn(obj,name));
 const identifier=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);
 const timestamp=value=>Number.isSafeInteger(value)&&value>0&&value<=8640000000000000;
 const sizeError='文件超过 4 MiB，请减少选择或分批备份。';
 const utf8=new TextEncoder();
 // Charge one separator to each item and credit the first one back. Use
 // the same JSON encoding for control characters as the eventual download.
 const itemBytes=item=>utf8.encode(JSON.stringify(item)).length+1;
 function capacity({tenant,workspace,principal},created_at=Date.now()){
  return maxBytes+1-utf8.encode(JSON.stringify({format,version,tenant,workspace,principal,created_at,items:[]})).length;
 }
 function validate(scope,packet){
  if(!keys(packet,['format','version','tenant','workspace','principal','created_at','items'])||
     packet.format!==format||packet.version!==version||!timestamp(packet.created_at))
   throw Error('无法识别备份格式或版本。请选择从「消息草稿」导出的 JSON 文件。');
  if(!['tenant','workspace','principal'].every(k=>identifier(packet[k])&&packet[k]===scope?.[k]))
   throw Error('账号或工作空间与备份不符，请回到原账号和工作空间。');
  if(!Array.isArray(packet.items)||!packet.items.length||packet.items.length>maxItems)
   throw Error('每份备份需包含 1 至 100 份消息草稿。');
  const unique=new Map();
  for(const [i,row] of packet.items.entries()){
   if(!keys(row,['task','kind','text','updated_at'])||!identifier(row.task)||
      !['draft','shared'].includes(row.kind)||typeof row.text!=='string'||
      !row.text.length||row.text.length>16000||/[\u0000\ud800-\udfff]/u.test(row.text)||
      row.updated_at!==null&&!timestamp(row.updated_at))
    throw Error(`第 ${i+1} 份草稿格式无效，请检查原始备份。`);
   const other=unique.get(row.task)||new Map();
   if(other.has(row.kind)||[...other.values()].includes(row.text))
    throw Error('备份里存在重复的草稿，请检查原始文件。');
   other.set(row.kind,row.text);unique.set(row.task,other);
  }
  return packet;
 }
 function encode({tenant,workspace,principal},items,now=Date.now()){
  const scope={tenant,workspace,principal};
  const raw=JSON.stringify(validate(scope,{format,version,...scope,created_at:now,items}));
  if(utf8.encode(raw).length>maxBytes)throw Error(sizeError);
  return raw;
 }
 function decode(scope,bytes){
  if(!(bytes instanceof Uint8Array)||!bytes.byteLength)throw Error('备份文件为空，请重新选择。');
  if(bytes.byteLength>maxBytes)throw Error(sizeError);
  let packet;
  try{packet=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{throw Error('无法读取文件，请选择完整的 UTF-8 JSON 备份。');}
  return validate(scope,packet);
 }
 return {encode,decode,maxBytes,maxItems,capacity,itemBytes};
})();
if(typeof module==='object'&&module.exports)module.exports=draftBackupFile;
