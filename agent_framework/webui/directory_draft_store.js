'use strict';

// Each editor has a separate key. A second editor for the same target must
// never silently become the owner of the first editor's pending submission.
const directoryDraftStore=(()=>{
 const fields={
  workspace:{name:80,business:120,scenario:200,description:1000},
  domain:{name:80,description:1000,work_method:4000}
 };
 const workspaceId=/^workspace-(?:default|(?:legacy-)?[a-f0-9]{16})$/;
 const domainId=/^domain-[a-f0-9]{24}$/;
 const draftId=/^draft-[a-f0-9]{32}$/;
 const identifier=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);
 const snapshots=new WeakMap();
 let lastWrite=0;

 const issue=(code,message)=>Object.assign(Error(message),{code});
 const invalid=()=>issue('invalid','草稿格式或所属空间不符，无法写入。请先保留本页输入。');
 const conflict=()=>issue('conflict','草稿已变化或被移除，未覆盖其他内容。请重新查看草稿列表。');
 const unavailable=local=>issue('unavailable',local?'无法访问浏览器草稿，请检查网站存储权限。':
  '当前标签页无法访问草稿存储。请先复制本页输入。');
 function access(operation,local=false){
  try{return operation(local?globalThis.localStorage:globalThis.sessionStorage);}
  catch(error){
   if(error?.name==='QuotaExceededError')
    throw issue('unavailable',local?'浏览器草稿存储空间已满，请清理不需要的草稿后重试。':
     '当前标签页的存储空间已满。请先复制本页输入，再清理不需要的草稿。');
   throw unavailable(local);
  }
 }
 function randomId(){
  let key;
  try{key='draft-'+globalThis.crypto.randomUUID().replaceAll('-','');}catch{}
  if(!draftId.test(key))throw issue('unavailable','无法生成草稿编号。请先复制本页输入。');
  return key;
 }
 // Reject extra keys (including tokens), accessors and custom serializers.
 function shape(value,names){
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&
   Reflect.ownKeys(value).length===names.length&&names.every(name=>{
    const field=Object.getOwnPropertyDescriptor(value,name);
    return field?.enumerable&&Object.hasOwn(field,'value');
   })&&typeof value.toJSON!=='function';
 }
 function array(raw,max){
  if(typeof raw!=='string'||raw.length>max)return null;
  try{
   const items=JSON.parse(raw);
   return Array.isArray(items)&&JSON.stringify(items)===raw?items:null;
  }catch{return null;}
 }
 function scope(origin,kind,local=false){
  const parts=array(origin,512);
  if(!['workspace','domain'].includes(kind)||parts?.length!==5||
     ![parts[0],parts[1],parts[3]].every(identifier)||
     typeof parts[2]!=='string'||!workspaceId.test(parts[2])||
     !Number.isFinite(parts[4])||parts[4]<=0||parts[4]>8640000000000)throw invalid();
  const prefix=(local?'directory-held:v1:':'directory-draft:v1:')+encodeURIComponent(origin)+':'+kind+':';
  return {origin,kind,workspace:parts[2],prefix,local};
 }
 function text(value,limit){
  // The original server fields may contain up to limit Unicode code points.
  return typeof value==='string'&&value.length<=limit*2&&!/[\u0000\ud800-\udfff]/u.test(value)&&
   (value.length<=limit||Array.from(value).length<=limit);
 }
 function validRecord(record,{origin,kind,workspace}){
  if(!shape(record,['origin','kind','id','revision','initial','values','attempt'])||
     record.origin!==origin||record.kind!==kind)return false;
  const {id,revision,values,attempt}=record,limits=fields[kind],names=Object.keys(limits);
  if(typeof id!=='string'||!Number.isSafeInteger(revision)||
     (id===''?revision!==0:revision<1||!(kind==='workspace'?workspaceId:domainId).test(id)))return false;
  const base=array(record.initial,32768);
  if(base?.length!==names.length||!shape(values,names)||
     !names.every((name,i)=>text(base[i],limits[name])&&text(values[name],limits[name])))return false;
  if(attempt===null)return true;
  if(!shape(attempt,['kind','id','data','workspace','requestId','origin'])||
     attempt.kind!==kind||attempt.id!==id||attempt.workspace!==workspace||attempt.origin!==origin||
     typeof attempt.requestId!=='string'||!/^save-[a-f0-9]{32}$/.test(attempt.requestId))return false;
  const versioned=kind==='workspace'||id!=='',data=attempt.data;
  return shape(data,versioned?[...names,'revision']:names)&&(!versioned||data.revision===revision)&&
   names.every(name=>text(data[name],limits[name]))&&!!data.name.trim()&&
   (kind==='domain'||!!data.business.trim()&&!!data.scenario.trim());
 }
 function storageKey(owner,key){
  if(typeof key!=='string'||!draftId.test(key))throw invalid();
  return owner.prefix+key;
 }
 const contents=(owner,path)=>access(store=>store.getItem(path),owner.local);
 function load(owner,key){
  const path=storageKey(owner,key),raw=contents(owner,path);
  if(raw===null)return null;
  let entry;
  try{
   // Includes three complete field sets, even with escaped control characters.
   if(raw.length<=131072){
    const item=JSON.parse(raw);
    if(shape(item,['key','stamp','at','record'])&&item.key===key&&
       typeof item.stamp==='string'&&draftId.test(item.stamp)&&
       Number.isSafeInteger(item.at)&&item.at>0&&item.at<=8640000000000000&&
       validRecord(item.record,owner)&&JSON.stringify(item)===raw)entry=item;
   }
  }catch{/* Preserve unreadable bytes until this exact entry is explicitly removed. */}
  if(!entry)entry={key,stamp:null,at:0,record:null};
  snapshots.set(entry,{path,raw,id:entry.record?.id,revision:entry.record?.revision});
  return Object.freeze(entry);
 }
 function read(origin,kind,key){
  return load(scope(origin,kind),key);
 }
 function scan(owner){
  const entries=[],length=access(store=>store.length,owner.local);
  if(!Number.isSafeInteger(length)||length<0)throw unavailable(owner.local);
  for(let i=0;i<length;i++){
   const path=access(store=>store.key(i),owner.local);
   if(!path?.startsWith(owner.prefix))continue;
   const key=path.slice(owner.prefix.length);
   if(!draftId.test(key))continue;
   const entry=load(owner,key);
   if(entry)entries.push(entry);
  }
  return entries.sort((a,b)=>b.at-a.at||a.key.localeCompare(b.key));
 }
 const list=(origin,kind)=>scan(scope(origin,kind));
 const held=(origin,kind)=>scan(scope(origin,kind,true));
 function snapshot(owner,entry){
  const expected=snapshots.get(entry);
  if(!expected||expected.path!==storageKey(owner,entry.key))throw invalid();
  return expected;
 }
 function write(record,previous=null){
  const owner=scope(record?.origin,record?.kind);
  if(!validRecord(record,owner))throw invalid();
  const expected=previous===null?null:snapshot(owner,previous);
  if(expected&&(!previous.record||expected.id&&expected.id!==record.id||expected.revision>record.revision))throw invalid();
  const key=previous===null?randomId():previous.key,path=storageKey(owner,key);
  const at=Math.max(Date.now(),lastWrite+1,(previous?.at||0)+1);
  if(!Number.isSafeInteger(at)||at<=0||at>8640000000000000)throw invalid();
  const raw=JSON.stringify({key,stamp:randomId(),at,record});
  // Compare the entire previously read value, including damaged bytes, rather
  // than trusting a timestamp or a stamp copied onto a different draft.
  if(access(store=>store.getItem(path))!==(expected?.raw??null))throw conflict();
  access(store=>store.setItem(path,raw));
  const saved=load(owner,key);
  if(!saved||snapshots.get(saved).raw===expected?.raw)throw unavailable();
  if(!saved?.record||snapshots.get(saved).raw!==raw)throw conflict();
  lastWrite=at;
  return saved;
 }
 function erase(owner,{path,raw},allowMissing=false){
  const current=contents(owner,path);
  if(current===null&&allowMissing)return true;
  if(current!==raw)throw conflict();
  access(store=>store.removeItem(path),owner.local);
  const after=contents(owner,path);
  if(after===raw)throw unavailable(owner.local);
  if(after!==null)throw conflict();
  return true;
 }
 function remove(origin,kind,entry){
  const owner=scope(origin,kind);
  return erase(owner,snapshot(owner,entry),true);
 }
 function checkActive(active){
  if(active()!==true)throw issue('conflict','页面或工作空间已变化，请回到原页面重新核对草稿。');
 }
 async function locked(path,active,operation){
  if(typeof active!=='function')throw invalid();
  // All tabs use the browser-local key for both transfer directions and
  // deletion. Never wait behind a frozen page or fall back to unlocked writes.
  try{
   const result=await globalThis.navigator.locks.request(path,{mode:'exclusive',ifAvailable:true},lock=>{
    if(!lock)throw issue('conflict','其他标签页正在处理这份草稿，请稍后重试。');
    checkActive(active);
    return operation();
   });
   if(!result)throw unavailable(true);
   return result;
  }catch(error){
   if(['conflict','invalid','unavailable'].includes(error?.code))throw error;
   throw issue('unavailable','浏览器无法协调多个标签页的草稿操作，请检查浏览器权限后重试。');
  }
 }
 async function move(origin,kind,entry,toBrowser,active=()=>true){
  if(typeof toBrowser!=='boolean'||!entry?.record)throw invalid();
  const source=scope(origin,kind,!toBrowser),destination=scope(origin,kind,toBrowser);
  const expected=snapshot(source,entry),target=storageKey(destination,entry.key);
  return locked(toBrowser?target:expected.path,active,()=>{
   // The snapshot is a comparison value, never a substitute for a missing
   // source. An identical destination can finish an interrupted transfer.
   const raw=contents(source,expected.path);
   if(raw!==expected.raw)throw conflict();
   const existing=contents(destination,target);
   if(existing===null)access(store=>store.setItem(target,raw),destination.local);
   else if(existing!==raw)throw issue('conflict','目标位置有另一份草稿，未覆盖。请先核对两份内容。');
   const copy=load(destination,entry.key);
   if(!copy)throw unavailable(destination.local);
   if(!copy.record||snapshots.get(copy).raw!==raw)throw conflict();
   // The stores have no shared transaction. If cleanup fails, leave the
   // verified copy alone and let the user reconcile or retry either way.
   try{
    checkActive(active);
    if(contents(destination,target)!==raw)throw conflict();
    erase(source,expected);
   }catch(error){
    throw issue(error?.code==='conflict'?'conflict':'unavailable',
     '已核对目标副本，但未能确认原草稿已移除。请重新查看两处草稿，内容相同时可重试转移。');
   }
   return copy;
  });
 }
 async function removeHeld(origin,kind,entry,active=()=>true){
  const owner=scope(origin,kind,true),expected=snapshot(owner,entry);
  return locked(expected.path,active,()=>erase(owner,expected));
 }
 return {list,write,remove,read,held,move,removeHeld};
})();
if(typeof module==='object'&&module.exports)module.exports=directoryDraftStore;
