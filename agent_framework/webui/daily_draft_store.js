'use strict';

// One tab-local key per editor. A copied record never confers authority to
// overwrite the original. Confirmation flags are untrusted UI snapshots.
const dailyDraftStore=(()=>{
 const handles=new WeakMap();
 const draftId=/^draft-[a-f0-9]{32}$/;
 const workspaceId=/^workspace-(?:default|(?:legacy-)?[a-f0-9]{16})$/;
 const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(v);
 const natural=v=>Number.isSafeInteger(v)&&v>=0;
 const stamp=v=>natural(v)&&v>0&&v<=8640000000000000;
 // Both snapshots can contain 16 fully escaped 2,000-character goals
 // and 128 date overrides on every template.
 const maxLength=524288;
 let lastWrite=0;

 const issue=(code,message)=>Object.assign(Error(message),{code});
 const invalid=()=>issue('invalid','计划草稿格式或所属空间不符。请保留本页输入并重新核对。');
 const conflict=()=>issue('conflict','计划草稿已变化或已移除。请重新查看草稿列表。');
 const unavailable=()=>issue('unavailable','当前标签页无法读写计划草稿。请先复制需要保留的内容。');
 function access(operation){
  try{return operation(globalThis.sessionStorage);}
  catch(error){
   if(error?.name==='QuotaExceededError')
    throw issue('unavailable','当前标签页的存储空间已满。请先复制本页输入，再清理不需要的草稿。');
   throw unavailable();
  }
 }
 function randomId(){
  let key;
  try{key='draft-'+globalThis.crypto.randomUUID().replaceAll('-','');}catch{}
  if(!draftId.test(key))throw unavailable();
  return key;
 }
 function prefix(origin){
  if(typeof origin!=='string'||origin.length>512)throw invalid();
  let parts;
  try{parts=JSON.parse(origin);}catch{throw invalid();}
  if(!Array.isArray(parts)||parts.length!==5||JSON.stringify(parts)!==origin||
     ![parts[0],parts[1],parts[3]].every(identifier)||typeof parts[2]!=='string'||
     !workspaceId.test(parts[2])||!Number.isFinite(parts[4])||parts[4]<=0||parts[4]>8640000000000)throw invalid();
  return 'daily-draft:v1:'+encodeURIComponent(origin)+':';
 }

 // Accept data fields only, including inside lists and date maps. This keeps
 // unexpected properties and custom serializers out of the saved JSON.
 function plain(value){
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&!('toJSON' in value)&&
   (Object.getPrototypeOf(value)===null||Object.getPrototypeOf(value)===Object.prototype);
 }
 function field(value,key){
  const descriptor=Object.getOwnPropertyDescriptor(value,key);
  return descriptor?.enumerable&&Object.hasOwn(descriptor,'value');
 }
 function shape(value,required,optional=[]){
  return plain(value)&&required.every(k=>field(value,k))&&
   Reflect.ownKeys(value).every(k=>required.includes(k)||optional.includes(k)&&field(value,k));
 }
 function array(items,max,predicate){
  if(!Array.isArray(items)||items.length>max||'toJSON' in items||Reflect.ownKeys(items).length!==items.length+1)return false;
  for(let i=0;i<items.length;i++)if(!field(items,i)||!predicate(items[i]))return false;
  return true;
 }
 function text(value,limit){
  return typeof value==='string'&&value.length<=2*limit&&!/[\u0000\ud800-\udfff]/u.test(value)&&
   (value.length<=limit||Array.from(value).length<=limit);
 }
 function date(day){
  if(typeof day!=='string'||!/^\d{4}-\d\d-\d\d$/.test(day)||day.startsWith('0000'))return false;
  const value=new Date(day+'T00:00:00Z');
  return Number.isFinite(value.getTime())&&value.toISOString().slice(0,10)===day;
 }
 function overrides(value){
  if(!plain(value))return false;
  const dates=Reflect.ownKeys(value);
  return dates.length<=128&&dates.every(day=>date(day)&&field(value,day)&&typeof value[day]==='boolean');
 }
 const fields=['agent_id','agent_revision','change_id','goal','grant','consent','mcp_consent'];
 const calendar=['weekdays','date_overrides'];
 function template(task,editing){
  if(!shape(task,fields,['execution_mode',...calendar])||!identifier(task.agent_id)||
     !natural(task.agent_revision)||task.agent_revision===0||!text(task.goal,2000)||
     !editing&&!task.goal.trim()||!['grant','consent','mcp_consent'].every(k=>typeof task[k]==='boolean'))return false;
  const conversation=Object.hasOwn(task,'execution_mode');
  if(conversation&&(task.execution_mode!=='conversation'||task.grant))return false;
  // The object identifier is editable on business templates only.
  if(editing&&!conversation?!text(task.change_id,100):!identifier(task.change_id))return false;
  if(Object.hasOwn(task,'weekdays')){
   const days=task.weekdays;
   if(!array(days,7,n=>natural(n)&&n>=1&&n<=7)||!editing&&!days.length||new Set(days).size!==days.length)return false;
  }
  return !Object.hasOwn(task,'date_overrides')||overrides(task.date_overrides);
 }
 const timing=['daily_time','timezone','enabled','auto_start'];
 function schedule(value,editing=false){
  if(!shape(value,['revision','tasks',...timing])||!natural(value.revision)||
     typeof value.enabled!=='boolean'||typeof value.auto_start!=='boolean'||
     typeof value.daily_time!=='string'||!(editing&&value.daily_time==='')&&
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.daily_time)||
     !text(value.timezone,80)||!editing&&!value.timezone.trim()||
     !array(value.tasks,16,t=>template(t,editing)))return false;
  if(editing)return true;
  const targets=value.tasks.map(t=>JSON.stringify([t.agent_id,t.goal.trim(),t.change_id]));
  return new Set(targets).size===targets.length;
 }
 function sameTemplates(base,draft){
  const days=t=>(t.weekdays||[1,2,3,4,5,6,7]).join(',');
  return timing.every(k=>base[k]===draft[k])&&base.tasks.length===draft.tasks.length&&
   base.tasks.every((t,i)=>{
    const row=draft.tasks[i];
    return [...fields,'execution_mode'].every(k=>t[k]===row[k])&&days(t)===days(row);
   });
 }
 function valid(record){
  if(!shape(record,['kind','base','draft','pending','position','day','until']))return false;
  const {kind,base,draft,pending,position,day,until}=record;
  if(!['templates','dates'].includes(kind)||typeof pending!=='boolean'||!schedule(base)||
     !schedule(draft,kind==='templates')||draft.revision!==base.revision)return false;
  // A calendar edit needs a template to apply its dates to. An empty
  // schedule can still be edited in the template editor.
  if(kind==='dates')return base.tasks.length>0&&position===null&&date(day)&&
   (until===''||date(until))&&sameTemplates(base,draft);
  if(day!==''||until!=='')return false;
  if(position===null)return true;
  if(!shape(position,['index','start','end','direction','top']))return false;
  const {index,start,end,direction,top}=position;
  return natural(index)&&index<draft.tasks.length&&natural(start)&&natural(end)&&start<=end&&
   end<=draft.tasks[index].goal.length&&['forward','backward','none'].includes(direction)&&Number.isFinite(top)&&top>=0;
 }

 const read=path=>access(store=>store.getItem(path));
 function load(origin,key,path,raw){
  let entry={key,at:0,record:null};
  try{
   const item=raw.length<=maxLength?JSON.parse(raw):null;
   if(shape(item,['origin','key','stamp','at','record'])&&item.origin===origin&&item.key===key&&
      typeof item.stamp==='string'&&draftId.test(item.stamp)&&stamp(item.at)&&valid(item.record)&&JSON.stringify(item)===raw)
    entry={key,at:item.at,record:item.record};
  }catch{/* An unreadable record can still be explicitly removed by its original handle. */}
  handles.set(entry,{path,raw,kind:entry.record?.kind,revision:entry.record?.base.revision});
  return Object.freeze(entry);
 }
 function list(origin){
  const root=prefix(origin),length=access(store=>store.length),items=[];
  if(!natural(length))throw unavailable();
  for(let i=0;i<length;i++){
   const path=access(store=>store.key(i));
   if(!path?.startsWith(root))continue;
   const key=path.slice(root.length);
   if(!draftId.test(key))continue;
   const raw=read(path);
   if(raw!==null)items.push(load(origin,key,path,raw));
  }
  return items.sort((a,b)=>b.at-a.at||a.key.localeCompare(b.key));
 }
 function current(origin,entry){
  const handle=handles.get(entry);
  return !!handle&&handle.path===prefix(origin)+entry.key&&read(handle.path)===handle.raw;
 }
 function write(origin,previous,record){
  const root=prefix(origin);
  if(!valid(record))throw invalid();
  const old=handles.get(previous);
  if(previous!==null&&(!old||old.path!==root+previous.key||old.kind!==record.kind||
     old.revision>record.base.revision))throw invalid();
  const key=previous?.key??randomId(),path=root+key;
  const at=Math.max(Date.now(),lastWrite+1,(previous?.at||0)+1);
  if(!stamp(at))throw invalid();
  const raw=JSON.stringify({origin,key,stamp:randomId(),at,record});
  if(raw.length>maxLength)throw invalid();
  if(read(path)!==(old?.raw??null))throw conflict();
  access(store=>store.setItem(path,raw));
  const saved=read(path);
  if(saved===null||saved===old?.raw)throw unavailable();
  if(saved!==raw)throw conflict();
  lastWrite=at;
  return load(origin,key,path,saved);
 }
 function remove(origin,entry){
  const handle=handles.get(entry);
  if(!handle||handle.path!==prefix(origin)+entry.key)throw invalid();
  if(read(handle.path)!==handle.raw)throw conflict();
  access(store=>store.removeItem(handle.path));
  const after=read(handle.path);
  if(after===handle.raw)throw unavailable();
  if(after!==null)throw conflict();
  return true;
 }
 return {list,current,write,remove,valid,prefix};
})();
if(typeof module==='object'&&module.exports)module.exports=dailyDraftStore;
