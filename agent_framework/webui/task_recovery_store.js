'use strict';

// Each unsaved form has a separate key. Never rebuild an index or rewrite another form.
const taskRecoveryStore=(()=>{
 const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
 const fields=['domain_pack_ref','goal','change_id','agent_id','planner','max_steps','max_wall_seconds','step'];
 const exact=(data,keys)=>data&&typeof data==='object'&&!Array.isArray(data)&&
  Object.keys(data).length===keys.length&&keys.every(key=>Object.hasOwn(data,key));
 const natural=value=>Number.isSafeInteger(value)&&value>=0;
 function prefix(scope){
  if(!exact(scope,['tenant','principal','workspace','project']))return null;
  const values=[scope.tenant,scope.principal,scope.workspace,scope.project];
  return values.every(s=>typeof s==='string'&&s.length)?'task-local:v1:'+JSON.stringify(values)+':':null;
 }
 function valid(row){
  if(!exact(row,['version','id','stamp','scope','draft','ownsDraft','revision','agentRevision','updatedAt','position'])||
     row.version!==1||![row.id,row.stamp].every(s=>typeof s==='string'&&uuid.test(s))||!prefix(row.scope)||
     typeof row.ownsDraft!=='boolean'||!natural(row.revision)||row.ownsDraft&&!row.revision||
     !natural(row.updatedAt)||!Number.isFinite(new Date(row.updatedAt).getTime())||
     row.agentRevision!==null&&(!natural(row.agentRevision)||!row.agentRevision))return false;
  const d=row.draft,p=row.position;
  return validTaskDraft(d)&&!Object.hasOwn(d,'agent_revision')&&(row.agentRevision===null||d.agent_id)&&
   fields.every(key=>Object.hasOwn(d,key))&&d.planner&&d.domain_pack_ref&&
   exact(p,['start','end','direction','top'])&&natural(p.start)&&natural(p.end)&&p.start<=p.end&&
   p.end<=d.goal.length&&['forward','backward','none'].includes(p.direction)&&Number.isFinite(p.top)&&p.top>=0;
 }
 function read(scope){
  const start=prefix(scope),rows=[];
  if(!start)return rows;
  for(let i=0;i<sessionStorage.length;i++){
   const key=sessionStorage.key(i);
   if(!key?.startsWith(start)||!uuid.test(key.slice(start.length)))continue;
   const raw=sessionStorage.getItem(key);
   if(!raw||raw.length>24000)continue;
   let data;
   try{data=JSON.parse(raw);}catch{continue;}
   if(valid(data)&&start===prefix(data.scope)&&key===start+data.id)rows.push({key,raw,data});
  }
  return rows.sort((a,b)=>b.data.updatedAt-a.data.updatedAt);
 }
 function current(scope,entry){
  const start=prefix(scope);
  return !!start&&entry.key===start+entry.data.id&&sessionStorage.getItem(entry.key)===entry.raw;
 }
 function write(scope,previous,settings){
  const data={version:1,id:previous?.data.id||crypto.randomUUID(),stamp:crypto.randomUUID(),scope,...settings,updatedAt:Date.now()};
  const raw=JSON.stringify(data),key=prefix(scope)+data.id;
  if(!valid(data)||raw.length>24000)throw Error('invalid settings');
  if(previous?!current(scope,previous):sessionStorage.getItem(key)!==null)throw Error('changed settings');
  sessionStorage.setItem(key,raw);
  return {key,raw,data};
 }
 function remove(scope,entry){
  if(!current(scope,entry))throw Error('changed settings');
  sessionStorage.removeItem(entry.key);
 }
 return {prefix,read,current,write,remove};
})();
