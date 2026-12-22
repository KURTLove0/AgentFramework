'use strict';

// A tab copy is a recovery hint, never a record of human approval. Rebuild
// exact quotes from a freshly authorized source, using Unicode code points
// and the original line endings. Only unlocated input needs its literal text.
const evidenceDraftStore=(()=>{
 const prefix='ontology-evidence:v1:',maxUnits=2*1024*1024;
 const natural=n=>Number.isSafeInteger(n)&&n>=0;
 const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
 const pair=row=>JSON.stringify([row.path,row.source_ref]);
 const length=text=>Array.from(text).length;
 function verify(ok){if(!ok)throw Error('恢复副本格式无效');}
 function range(value){
  verify(Array.isArray(value)&&value.length===3&&natural(value[0])&&natural(value[1])&&
    value[0]<=value[1]&&['backward','forward','none'].includes(value[2]));
  return value;
 }
 function packet(raw,key){
  verify(raw.length<=maxUnits);
  const data=JSON.parse(raw);
  verify(data?.v===1&&data.key===key&&hash(data.ontologyHash)&&typeof data.project==='string'&&
   Array.isArray(data.rows)&&data.rows.length>0&&data.rows.length<=256);
  return data;
 }
 function count(key){
  let raw;
  try{raw=sessionStorage.getItem(prefix+key);}catch{return 0;}
  try{return raw===null?0:packet(raw,key).rows.length;}catch{return null;}
 }
 function position(d){
  return d.start===null?{text:d.quote}:{start:d.start,size:length(d.quote)};
 }
 function row(d){
  const sent=d.inflight||d.attempt,b=d.base;
  return {path:d.path,source_ref:d.source_ref,hash:d.sourceHash,
   value:position(d),reviewed:d.reviewed||!!d.recheck,conflict:!!d.conflict,
   base:b?{revision:b.revision,reviewed:b.reviewed,...position(b)}:null,
   sent:sent?{revision:sent.revision,reviewed:sent.reviewed,rejected:!!sent.rejected,...position(sent)}:null,
   selection:d.selection,range:d.range,top:d.top,fieldTop:d.fieldTop};
 }
 function unpack(data,assertions,sources,records){
  const indexed=new Map(),seen=new Set();
  const rows=data.rows.map(item=>{
   const id=pair(item),source=sources.get(item.source_ref);
   verify(!seen.has(id)&&typeof item.path==='string'&&typeof item.source_ref==='string'&&
    assertions.get(item.path)?.source_refs.includes(item.source_ref)&&hash(item.hash)&&
    source?.content_hash===item.hash&&typeof item.reviewed==='boolean'&&typeof item.conflict==='boolean');
   seen.add(id);
   const readSpan=span=>{
    verify(natural(span.start)&&natural(span.size)&&span.size>0&&span.size<=16000);
    if(!indexed.has(source.ref))indexed.set(source.ref,Array.from(source.text));
    const chars=indexed.get(source.ref);
    verify(span.start+span.size<=chars.length);
    return {start:span.start,quote:chars.slice(span.start,span.start+span.size).join('')};
   };
   const {value,base,sent}=item;
   let local;
   if(typeof value.text==='string'){
    verify(value.text.length<=32000&&value.start===undefined);
    local={quote:value.text,start:null};
   }else local=readSpan(value);
   if(base!==null){
    verify(natural(base.revision)&&base.revision>0&&typeof base.reviewed==='boolean'&&records.has(id));
    readSpan(base);
   }
   let attempt=null;
   if(sent!==null){
    verify(sent.revision===(base?.revision||0)&&typeof sent.reviewed==='boolean'&&typeof sent.rejected==='boolean');
    attempt={...readSpan(sent),revision:sent.revision,reviewed:sent.reviewed,rejected:sent.rejected};
   }
   verify(Number.isFinite(item.top)&&Number.isFinite(item.fieldTop));
   return {id,path:item.path,source_ref:item.source_ref,sourceHash:item.hash,base,attempt,
    ...local,reviewed:item.reviewed,conflict:item.conflict,selection:range(item.selection),range:range(item.range),
    top:item.top,fieldTop:item.fieldTop};
  });
  verify(seen.has(data.last));
  return {rows,last:data.last};
 }
 function read(cache,data,assertions,sources,records){
  try{cache.raw=sessionStorage.getItem(prefix+cache.key);}
  catch{cache.failed='read';return;}
  cache.failed=null;cache.blocked=null;
  if(cache.raw===null)return;
  if(!data.editable||!data.sources_current){cache.blocked='denied';return;}
  try{
   const copy=packet(cache.raw,cache.key);
   verify(copy.ontologyHash===data.ontology_hash&&copy.project===data.scope.project);
   return unpack(copy,assertions,sources,records);
  }catch{cache.blocked='invalid';}
 }
 // Never overwrite a damaged copy, a copy we could not read, or a concurrent
 // change. A quota failure leaves the previous complete snapshot untouched.
 function write(cache,drafts,last){
  if(cache.blocked||cache.failed==='read')return;
  try{
   const key=prefix+cache.key;
   const selected=last&&drafts.some(d=>pair(d)===pair(last))?last:drafts[0];
   if(drafts.length>256||drafts.some(d=>d.quote.length>32000||!hash(d.sourceHash))){
    cache.failed='size';return;
   }
   const next=drafts.length?JSON.stringify({v:1,key:cache.key,ontologyHash:cache.ontologyHash,project:cache.project,
    last:pair(selected),rows:drafts.map(row)}):null;
   if(next!==null&&next.length>maxUnits){cache.failed='size';return;}
   if(cache.raw!==next){
    const before=sessionStorage.getItem(key);
    if(before!==cache.raw){cache.blocked='changed';cache.raw=before;return;}
    if(next===null)sessionStorage.removeItem(key);else sessionStorage.setItem(key,next);
    cache.raw=next;
   }
   cache.failed=null;
  }catch{cache.failed=drafts.length?'write':'cleanup';}
 }
 function clear(cache){
  try{
   const key=prefix+cache.key,before=sessionStorage.getItem(key);
   if(before!==cache.raw){cache.blocked='changed';cache.raw=before;return false;}
   sessionStorage.removeItem(key);
   cache.raw=null;cache.blocked=null;cache.failed=null;return true;
  }catch{cache.failed='cleanup';return false;}
 }
 return {count,read,write,clear};
})();
