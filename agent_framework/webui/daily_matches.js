'use strict';

// The plan search uses locale-lowercased text. Keep original UTF-16 offsets
// for rendering and selection, even when case conversion expands a character.
function dailyMatchOffsets(text,terms){
 const folded=text.toLocaleLowerCase();
 const spans=new Uint32Array(folded.length);
 for(const term of terms){
  if(!term)continue;
  for(let at=folded.indexOf(term);at!==-1;at=folded.indexOf(term,at+1)){
   spans[at]=Math.max(spans[at],term.length);
  }
 }
 let boundaries;
 if(folded.length!==text.length){
  boundaries=[0];
  let offset=0;
  for(const point of text){
   const n=point.toLocaleLowerCase().length;
   for(let i=1;i<n;i++)boundaries.push(offset);
   offset+=point.length;
   boundaries.push(offset);
  }
 }
 const hits=[];
 // Overlapping words describe the same passage. Prefer the longest term at
 // the same start, then continue from the end of this literal occurrence.
 for(let i=0;i<spans.length;){
  if(!spans[i]){i++;continue;}
  let end=i+spans[i];
  if(boundaries)while(end<folded.length&&boundaries[end]===boundaries[end-1])end++;
  hits.push([boundaries?boundaries[i]:i,boundaries?boundaries[end]:end]);
  i=end;
 }
 return hits;
}

function dailyMatchSources(plan,view){
 const fields=[];
 for(const [index,item] of plan.items.entries()){
  if(!dailyPlanMatches(item,view))continue;
  const number=/^daily-task-(\d+)$/.exec(item.id)?.[1]||String(index+1);
  const field=(kind,label,raw)=>{
   if(!raw)return;
   const text=String(raw).replace(/\r\n?/g,'\n');
   fields.push({item:item.id,number,label,text,id:dailyPlanControl(plan.id,kind,item.id)});
  };
  const name=dailyItemAgentName(item);
  field('reading','任务目标',item.task.goal);
  field('agent-reading','智能体名称',name);
  if(item.agent_name!==name)field('saved-reading','智能体标识',item.agent_name);
  field('reason','受阻原因',item.reason);
 }
 return fields;
}
function dailyMatchIndex(fields,query){
 const terms=new Set(dailyTokens(query)),hits=[];
 for(const field of fields){
  for(const [start,end] of dailyMatchOffsets(field.text,terms))hits.push({field,start,end});
 }
 return hits;
}

let dailyMatchSession=null;
function closeDailyMatch(restore=true){
 const s=dailyMatchSession;
 if(!s)return;
 dailyMatchSession=null;
 const dialog=$('#daily-match-dialog');
 if(dialog.open)dialog.close();
 for(const name of ['text','context','position','change'])$('#daily-match-'+name).replaceChildren();
 if(restore&&operationSettingsContextCurrent(s)&&!$('dialog[open]')){
  const trigger=document.getElementById(s.trigger)||document.getElementById(dailyPlanControl(s.plan,'search'));
  trigger?.focus({preventScroll:true});
 }
}
function renderDailyMatch(s,{changed=false,keepText=false}={}){
 const hit=s.hits[s.index],{field,start,end}=hit;
 const body=$('#daily-match-text');
 $('#daily-match-context').textContent=s.day+' · 任务 '+field.number+' · '+field.label;
 $('#daily-match-position').textContent=(s.index+1)+' / '+s.hits.length+' 处';
 const notice=$('#daily-match-change');
 notice.hidden=!changed;
 notice.textContent=changed?'当前匹配已变化，已定位到其他匹配处。':'';
 const only=s.hits.length===1;
 $('#daily-match-previous').disabled=$('#daily-match-next').disabled=only;
 $('#daily-match-hint').textContent=only?'可在计划中定位并选中这段原文。':'在正文按 Enter 查看下一处，按 Shift + Enter 查看上一处。';
 if(!keepText){
  const mark=document.createElement('mark');
  mark.textContent=field.text.slice(start,end);
  body.replaceChildren(field.text.slice(0,start),mark,field.text.slice(end));
  const box=body.getBoundingClientRect(),target=mark.getBoundingClientRect();
  body.scrollTop+=target.top-box.top-Math.max(12,(body.clientHeight-target.height)/2);
 }
 if(only&&document.activeElement===document.body)body.focus({preventScroll:true});
}
function openDailyMatch(trigger,reverse){
 if(dailyMatchSession||$('dialog[open]')||state.view!=='daily'||state.routeHash!==location.hash)return;
 const id=trigger.closest('[data-daily-plan]')?.dataset.dailyPlan;
 const plan=state.dailyOperations?.plans.find(p=>p.id===id);
 if(!plan||trigger.closest('[data-daily-plan]').dataset.dailyScope!==operationSettingsScope())return;
 const view=dailyPlanView(id);
 if(!dailyTokens(view.query).length)return;
 const fields=dailyMatchSources(plan,view),hits=dailyMatchIndex(fields,view.query);
 if(!hits.length)return;
 const s=dailyMatchSession={...operationSettingsContext(),trigger:trigger.id,plan:id,day:plan.day,
  fields,hits,index:reverse?hits.length-1:0,query:view.query,status:view.status};
 $('#daily-match-dialog').showModal();
 renderDailyMatch(s);
 $('#daily-match-text').focus({preventScroll:true});
}
// Keep the reader independent of directory polls. Preserve the exact passage
// and selection on unchanged text. Recheck scope and match before jumping.
function syncDailyMatch(){
 const s=dailyMatchSession;
 if(!s)return null;
 if(!operationSettingsContextCurrent(s)||state.routeHash!==location.hash||
    !$('#daily-match-dialog').open){closeDailyMatch(false);return null;}
 const plan=state.dailyOperations?.plans.find(p=>p.id===s.plan);
 const view=dailyPlanView(s.plan);
 if(!plan||plan.day!==s.day||!document.getElementById(dailyPlanControl(s.plan,'search'))||
    s.query!==view.query||s.status!==view.status){closeDailyMatch();return null;}
 const fields=dailyMatchSources(plan,view);
 if(fields.length===s.fields.length&&fields.every((f,i)=>{
  const old=s.fields[i];
  return f.id===old.id&&f.number===old.number&&f.text===old.text;
 }))return s;
 const previous=s.hits[s.index],hits=dailyMatchIndex(fields,s.query);
 if(!hits.length){closeDailyMatch();toast('计划已更新，当前筛选下没有匹配的原文。');return null;}
 const index=hits.findIndex(h=>h.field.id===previous.field.id&&h.field.text===previous.field.text&&
    h.start===previous.start&&h.end===previous.end);
 Object.assign(s,{fields,hits,index:index<0?Math.min(s.index,hits.length-1):index});
 renderDailyMatch(s,{changed:index<0,keepText:index>=0});
 // If the selected passage disappeared, review its replacement before acting.
 return index<0?null:s;
}
function moveDailyMatch(step){
 const s=syncDailyMatch();
 if(!s||s.hits.length===1)return;
 s.index=(s.index+step+s.hits.length)%s.hits.length;
 renderDailyMatch(s);
}
function showDailyMatch(){
 const s=syncDailyMatch();
 if(!s)return;
 const {field,start,end}=s.hits[s.index];
 const node=document.getElementById(field.id);
 if(node?.closest('[data-daily-item]')?.dataset.dailyItem!==field.item||
    node.closest('[data-daily-plan]')?.dataset.dailyPlan!==s.plan||
    node.textContent!==field.text||node.firstChild?.nodeType!==Node.TEXT_NODE){
  closeDailyMatch();toast('原文已变化，请重新查找。');return;
 }
 closeDailyMatch(false);
 const details=node.closest('[data-daily-detail]');
 if(details)details.open=true;
 node.focus({preventScroll:true});
 const selection=document.getSelection();
 selection.setBaseAndExtent(node.firstChild,start,node.firstChild,end);
 const match=selection.getRangeAt(0).getBoundingClientRect();
 if(node.scrollHeight>node.clientHeight){
  node.scrollTop+=match.top-node.getBoundingClientRect().top-Math.max(12,(node.clientHeight-match.height)/2);
 }
 node.scrollIntoView({block:'center',behavior:'instant'});
}
if(typeof module==='object'&&module.exports)module.exports={dailyMatchOffsets};
if(typeof document!=='undefined'){
 const reader=document.getElementById('daily-match-dialog');
 reader.addEventListener('cancel',event=>{event.preventDefault();closeDailyMatch();});
 reader.addEventListener('close',()=>{if(!reader.open)closeDailyMatch();});
 document.getElementById('daily-match-close').addEventListener('click',()=>closeDailyMatch());
 document.getElementById('daily-match-show').addEventListener('click',showDailyMatch);
 document.getElementById('daily-match-previous').addEventListener('click',()=>moveDailyMatch(-1));
 document.getElementById('daily-match-next').addEventListener('click',()=>moveDailyMatch(1));
 document.addEventListener('click',event=>{
  const trigger=event.target.closest('[data-daily-locate]');
  if(trigger)openDailyMatch(trigger,false);
 });
 document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.key!=='Enter'||event.isComposing||state.composing||
     event.keyCode===229||event.metaKey||event.ctrlKey||event.altKey)return;
  if(event.target.id==='daily-match-text'){
   event.preventDefault();moveDailyMatch(event.shiftKey?-1:1);
  }else if(event.target.matches?.('[data-daily-search]')){
   event.preventDefault();openDailyMatch(event.target,event.shiftKey);
  }
 });
}
