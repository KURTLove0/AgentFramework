'use strict';

// Recent plans are available offline in the latest overview. Full searches
// are independent snapshots and never replace the calendar or dispatch state.
function dailyHistoryTotal(data){
 return Number.isSafeInteger(data.plan_count)?Math.max(data.plan_count,data.plans.length):data.plans.length;
}
const dailyHistoryFilters={all:'全部',failed:'派发中断',pending:'处理中',blocked:'有受阻项'};
const historyDialog=$('#daily-history-dialog');
const historyField=name=>document.getElementById('daily-history-'+name);
let dailyHistorySession=null;
function dailyHistoryCurrent(s){
 return !!s&&s===dailyHistorySession&&historyDialog.open&&operationSettingsContextCurrent(s)&&state.routeHash===location.hash;
}
function cancelHistoryRead(s){
 clearTimeout(s.timer);
 s.timer=null;
 s.request?.abort();
 s.request=null;
}
function clearHistoryDialog(){
 if(dailyHistorySession)cancelHistoryRead(dailyHistorySession);
 dailyHistorySession=null;
 for(const key of ['query','start','end']){
  const input=historyField(key);
  input.value='';input.removeAttribute('aria-invalid');
 }
 for(const key of ['results','count','filters','page'])historyField(key).replaceChildren();
 historyField('results').removeAttribute('aria-busy');
}
function closeDailyHistory(){
 if(historyDialog.open)historyDialog.close();
 clearHistoryDialog();
}
historyDialog.addEventListener('close',()=>{
 if(historyDialog.open)return;
 const s=dailyHistorySession;
 clearHistoryDialog();
 if(s&&operationSettingsContextCurrent(s)&&state.routeHash===location.hash&&!$('dialog[open]')){
  const trigger=document.getElementById(s.trigger)||$('#daily-history')||$('#daily-heading');
  trigger?.focus({preventScroll:true});trigger?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
});
function dailyHistoryEntries(data){
 return data.plans.map(plan=>{
  const {status,tone,counts,request}=dailySummary(plan);
  const flags={all:true,failed:request==='FAILED',pending:request==='PENDING',blocked:counts.BLOCKED>0};
  const text=[plan.day,plan.timezone,status,plan.error,plan.day===data.today?'今天':''].join(' ').toLocaleLowerCase();
  return {plan,status,tone,counts,flags,text,itemCount:plan.items.length};
 }).sort((a,b)=>b.plan.day.localeCompare(a.plan.day));
}
function dailyHistoryHit(entry,tokens){
 const terms=tokens.filter(token=>!entry.text.includes(token));
 if(!terms.length)return {...entry,terms};
 const matches=entry.plan.items.filter(item=>dailyTextMatches(dailyItemText(item),terms));
 if(!matches.length)return null;
 const item=matches[0];
 let excerpt='';
 for(const value of [item.task.goal,dailyItemAgentName(item),item.reason,item.agent_name]){
  if(!value)continue;
  const term=terms.find(token=>value.toLocaleLowerCase().includes(token));
  if(term){excerpt=value;break;}
 }
 return {...entry,terms,excerpt,matchCount:matches.length};
}
function dailyHistoryRow(hit,current,today,archive){
 const {plan,status,tone,counts,terms,excerpt,matchCount}=hit;
 const selected=current===plan.id;
 const details=[hit.itemCount+' 项任务',counts.DISPATCHED?counts.DISPATCHED+' 项已派发':'',counts.BLOCKED?counts.BLOCKED+' 项受阻':'',
   plan.timezone].filter(Boolean).map(esc).join(' · ');
 const term=excerpt&&terms.find(token=>excerpt.toLocaleLowerCase().includes(token));
 const preview=term&&commandMatch(excerpt,term);
 // Historical links keep the exact date across midnight or a timezone change.
 const href=archive?'#/daily/'+encodeURIComponent(plan.id):dailyPlanHref(plan);
 return `<li><a id="daily-history-row-${esc(plan.id)}" data-daily-day="${esc(plan.id)}" href="${href}" ${selected?'aria-current="date"':''}>
  <div class="daily-history-copy">
   <div><strong>${esc(plan.day)}${plan.day===today?' · 今天':''}</strong><span class="pill ${esc(tone)}">${esc(status)}</span>${selected?'<small>当前查看</small>':''}</div>
   <small>${details}</small>
   ${terms.length?`<p>查看 ${matchCount} 项匹配任务 · ${preview?.html||esc(excerpt)}</p>`:''}
  </div>${icon('arrow')}</a></li>`;
}

// Keep the same controls while data changes so neither typing nor tab order
// depends on a read finishing.
function updateHistoryControls(s,counts){
 const filters=historyField('filters');
 if(!filters.children.length){
  for(const [key,label] of Object.entries(dailyHistoryFilters)){
   const button=document.createElement('button');
   button.type='button';button.id='daily-history-filter-'+key;
   button.dataset.dailyHistoryFilter=key;
   button.append(label+' ',document.createElement('span'));
   filters.append(button);
  }
 }
 for(const button of filters.children){
  const key=button.dataset.dailyHistoryFilter;
  button.setAttribute('aria-pressed',String(s.filter===key));
  button.lastElementChild.textContent=counts?counts[key]:s.request||s.timer?'…':'—';
 }
 const count=counts?.[s.filter];
 historyField('prev').setAttribute('aria-disabled',String(!count||s.page<=1));
 historyField('next').setAttribute('aria-disabled',String(!count||s.page>=s.pages));
 historyField('page').textContent=count?s.page+' / '+s.pages:'';
 historyField('refresh').setAttribute('aria-disabled',String(!!s.request||!!s.timer));
}
function historyFocus(el){
 el?.focus({preventScroll:true});
 el?.scrollIntoView({block:'nearest',behavior:'instant'});
}
function showHistoryMatches(s,counts,total,today,keepPosition=false){
 const data=state.dailyOperations,results=historyField('results');
 const current=state.selected||data.plans.find(plan=>plan.day===data.today)?.id;
 const focused=results.contains(document.activeElement)?document.activeElement.id:null;
 const top=results.scrollTop,n=counts[s.filter];
 updateHistoryControls(s,counts);
 historyField('count').textContent=(s.archive?'匹配 ':'显示 ')+n+' / '+total+' 份计划';
 results.removeAttribute('aria-busy');
 if(s.matches.length){
  results.innerHTML='<ul>'+s.matches.map(row=>dailyHistoryRow(row,current,today,s.archive)).join('')+'</ul>';
 }else{
  const more=!s.archive&&dailyHistoryTotal(data)>data.plans.length;
  results.innerHTML='<div class="daily-history-empty"><h3>没有符合条件的计划</h3>'+
   (more?'<button type="button" class="button" id="daily-history-more">在全部历史中查找</button>':'')+
   '<button type="button" class="button secondary" id="daily-history-clear">'+(s.archive?'清除条件':'查看近期计划')+'</button></div>';
 }
 results.scrollTop=keepPosition?top:0;
 if(focused)historyFocus(document.getElementById(focused)||historyField('query'));
}
function renderRecentHistory(s,keepPosition=false){
 const data=state.dailyOperations;
 if(data!==s.source){s.entries=dailyHistoryEntries(data);s.source=data;}
 const tokens=dailyTokens(historyField('query').value);
 const hits=s.entries.map(entry=>dailyHistoryHit(entry,tokens)).filter(Boolean);
 const counts=Object.fromEntries(Object.keys(dailyHistoryFilters).map(key=>[key,hits.filter(hit=>hit.flags[key]).length]));
 s.matches=hits.filter(hit=>hit.flags[s.filter]);
 showHistoryMatches(s,counts,data.plans.length,data.today,keepPosition);
}
function syncDailyHistory(){
 const s=dailyHistorySession;
 if(!s)return;
 if(!dailyHistoryCurrent(s))return closeDailyHistory();
 if(!s.archive&&s.source!==state.dailyOperations&&!state.composing)renderRecentHistory(s,true);
}
function historyCriteria(){
 return {query:historyField('query').value.trim(),start:historyField('start').value,end:historyField('end').value};
}
function historyDatesError(){
 const start=historyField('start'),end=historyField('end');
 const reversed=start.value&&end.value&&start.value>end.value;
 for(const el of [start,end]){
  if(!el.validity.valid||reversed)el.setAttribute('aria-invalid','true');
  else el.removeAttribute('aria-invalid');
 }
 if(!start.validity.valid||!end.validity.valid)return '请填写有效的计划日期，或清空日期。';
 return reversed?'结束日期不能早于起始日期。':'';
}
function historyError(s,message,dates=false){
 const results=historyField('results');
 results.removeAttribute('aria-busy');
 updateHistoryControls(s);
 historyField('count').textContent=dates?'请核对日期范围':'未能读取计划历史';
 results.innerHTML='<div class="daily-history-empty"><h3 role="alert">'+esc(message)+'</h3>'+
  (dates?'<button type="button" id="daily-history-clear-dates" class="button secondary">清空日期</button>':
    '<button type="button" id="daily-history-retry" class="button secondary">重试</button>')+'</div>';
}

// A broken or incomplete response must never make a different day actionable.
function validHistoryPage(data,criteria){
 const natural=n=>Number.isSafeInteger(n)&&n>=0;
 const day=value=>typeof value==='string'&&dailyMergeValidDay(value);
 const {counts,page,page_size:size,items,total,today}=data||{};
 if(!day(today)||!natural(total)||size!==12||!Array.isArray(items)||
   !Object.keys(dailyHistoryFilters).every(key=>natural(counts?.[key])&&counts[key]<=counts.all)||
   counts.all>total||counts.failed+counts.pending>counts.all)return false;
 const n=counts[criteria.filter],pages=Math.max(1,Math.ceil(n/size));
 if(page!==Math.min(pages,criteria.page)||items.length!==Math.min(size,n-(page-1)*size))return false;
 const ids=new Set(),tokens=criteria.query.toLowerCase().split(/[\s\u0085]+/);
 return items.every((row,i)=>{
  if(!taskSubmissionIdentifier(row?.id)||ids.has(row.id)||!day(row.day)||
     (i&&row.day>=items[i-1].day)||(criteria.start&&row.day<criteria.start)||(criteria.end&&row.day>criteria.end)||
     typeof row.timezone!=='string'||!row.timezone||typeof row.status!=='string'||!row.status||
     !['','good','warn'].includes(row.tone)||!natural(row.item_count)||!natural(row.dispatched_count)||
     !natural(row.blocked_count)||row.blocked_count+row.dispatched_count>row.item_count||
     !natural(row.match_count)||row.match_count>row.item_count||!Array.isArray(row.terms)||
     !row.terms.every(t=>t&&tokens.includes(t))||!!row.terms.length!==!!row.match_count||
     typeof row.excerpt!=='string'||!!row.excerpt!==!!row.match_count)return false;
  ids.add(row.id);
  return true;
 });
}
function queueHistoryPage(s,page=1,{delay=false,focus=false,restore=false}={}){
 cancelHistoryRead(s);
 const results=historyField('results');
 const criteria={...historyCriteria(),filter:s.filter,page};
 if(results.contains(document.activeElement))historyField('query').focus({preventScroll:true});
 const origin=document.activeElement;
 s.page=page;s.matches=[];
 results.replaceChildren();
 const message=historyDatesError();
 if(message)return historyError(s,message,true);
 results.setAttribute('aria-busy','true');
 historyField('count').textContent='正在查询全部历史…';
 const read=()=>readHistoryPage(s,criteria,focus,restore,origin);
 if(delay){
  s.timer=setTimeout(read,240);
  updateHistoryControls(s);
 }else void read();
}
async function readHistoryPage(s,criteria,focus,restore,origin){
 if(!dailyHistoryCurrent(s)||!s.archive)return;
 s.timer=null;
 const request=s.request=new AbortController();
 const current=()=>dailyHistoryCurrent(s)&&s.archive&&s.request===request;
 updateHistoryControls(s);
 const params=new URLSearchParams();
 for(const [key,value] of Object.entries(criteria))if(value)params.set(key,value);
 let data;
 try{
  data=await api('/api/daily-plans?'+params,undefined,15000,true,{workspace:s.workspace,requireSession:true,signal:request.signal});
  if(!current())return;
  if(!validHistoryPage(data,criteria))throw Error('计划历史数据不完整，请重新读取。');
 }catch(error){
  if(!current())return;
  s.request=null;
  const denied=[401,403,410].includes(error.status)||error.code==='SESSION_CHANGED';
  historyError(s,denied?'当前账号无法访问这些计划，请核对账号和工作空间。':pageReadMessage(error));
  return;
 }
 s.request=null;
 s.page=data.page;s.pages=Math.max(1,Math.ceil(data.counts[s.filter]/data.page_size));
 s.matches=data.items.map(row=>({
  plan:{id:row.id,day:row.day,timezone:row.timezone},status:row.status,tone:row.tone,
  counts:{DISPATCHED:row.dispatched_count,BLOCKED:row.blocked_count},itemCount:row.item_count,
  terms:row.terms,matchCount:row.match_count,excerpt:row.excerpt
 }));
 showHistoryMatches(s,data.counts,data.total,data.today);
 const results=historyField('results');
 if(restore)results.querySelector('[aria-current]')?.scrollIntoView({block:'nearest',behavior:'instant'});
 if(focus&&document.activeElement===origin){
  historyFocus(results.querySelector('[data-daily-day]')||historyField('query'));
 }
}

function setHistoryMode(s,archive,restore=null){
 cancelHistoryRead(s);
 s.archive=archive;
 historyField('recent').setAttribute('aria-pressed',String(!archive));
 historyField('archive').setAttribute('aria-pressed',String(archive));
 historyField('dates').hidden=historyField('pager').hidden=!archive;
 historyField('note').hidden=archive;
 if(archive)queueHistoryPage(s,restore?.page||1,{restore:!!restore});
 else renderRecentHistory(s);
}
function openDailyHistory(trigger){
 if(state.view!=='daily'||!state.dailyOperations||$('dialog[open]'))return;
 clearHistoryDialog();
 const navigation=dailyPlanNavigation();
 const restore=trigger.dataset.dailyHistory==='all'&&navigation.historyReturn;
 delete navigation.historyReturn;
 const s=dailyHistorySession={...operationSettingsContext(),trigger:trigger.id,filter:restore?.filter||trigger.dataset.dailyHistory};
 if(restore)for(const key of ['query','start','end'])historyField(key).value=restore[key];
 historyDialog.showModal();
 setHistoryMode(s,!!restore,restore);
 historyField('query').focus({preventScroll:true});
}
function chooseDailyHistory(link){
 const s=dailyHistorySession;
 if(!dailyHistoryCurrent(s))return closeDailyHistory();
 const hit=s.matches.find(row=>row.plan.id===link.dataset.dailyDay);
 if(!hit||!link.isConnected)return;
 const {plan,terms}=hit,view=dailyPlanView(plan.id);
 if(terms.length)Object.assign(view,{query:terms.join(' '),status:'all'});
 else if(s.filter!=='all')Object.assign(view,{query:'',status:s.filter==='blocked'?'BLOCKED':'all'});
 // Save just the search, not the result or the full plan.
 if(s.archive)dailyPlanNavigation().historyReturn={...historyCriteria(),filter:s.filter,page:s.page};
 const href=link.hash;
 closeDailyHistory();
 if(href!==location.hash){dailyPlanNavigation().openFromHistory=true;location.hash=href;return;}
 render();
 const card=document.getElementById('daily-plan-'+plan.id);
 card?.focus({preventScroll:true});card?.scrollIntoView({block:'start',behavior:'instant'});
}
function changeHistoryPage(s,step){
 if(!s.archive||s.request||s.timer||!s.matches.length||s.page+step<1||s.page+step>s.pages)return;
 queueHistoryPage(s,s.page+step,{focus:true});
}
document.addEventListener('click',event=>{
 const trigger=event.target.closest('[data-daily-history]');
 if(trigger)openDailyHistory(trigger);
});
historyDialog.addEventListener('click',event=>{
 const s=dailyHistorySession;
 if(!dailyHistoryCurrent(s))return;
 const link=event.target.closest('[data-daily-day]');
 if(link){
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  event.preventDefault();return chooseDailyHistory(link);
 }
 const button=event.target.closest('button');
 if(!button||button.getAttribute('aria-disabled')==='true')return;
 const key=button.id.slice('daily-history-'.length);
 if(['archive','recent','more'].includes(key)){
  if(s.archive!==(key!=='recent'))setHistoryMode(s,key!=='recent');
  if(key==='more')historyField('query').focus();
  return;
 }
 if(key==='prev'||key==='next')return changeHistoryPage(s,key==='prev'?-1:1);
 if(key==='refresh'||key==='retry')return queueHistoryPage(s,s.page);
 if(button.dataset.dailyHistoryFilter){
  if(s.filter===button.dataset.dailyHistoryFilter)return;
  s.filter=button.dataset.dailyHistoryFilter;
 }else if(['clear','reset','clear-dates'].includes(key)){
  historyField('start').value=historyField('end').value='';
  if(key!=='clear-dates'){
   s.filter='all';historyField('query').value='';
  }
  historyField('query').focus();
 }else return;
 if(s.archive)queueHistoryPage(s);
 else renderRecentHistory(s);
});
function changeHistoryQuery(event){
 const s=dailyHistorySession;
 if(event.isComposing||!dailyHistoryCurrent(s))return;
 if(s.archive)queueHistoryPage(s,1,{delay:true});
 else renderRecentHistory(s);
}
for(const key of ['query','start','end'])historyField(key).addEventListener('input',changeHistoryQuery);
historyField('query').addEventListener('compositionend',changeHistoryQuery);
historyDialog.addEventListener('keydown',event=>{
 const s=dailyHistorySession;
 if(!dailyHistoryCurrent(s)||event.isComposing||state.composing||event.keyCode===229||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
 const query=historyField('query'),rows=$$('[data-daily-day]',historyDialog),index=rows.indexOf(event.target);
 if(event.target===query&&event.key==='Enter'){
  event.preventDefault();
  if(s.timer)queueHistoryPage(s);
  else if(rows.length)chooseDailyHistory(rows[0]);
  return;
 }
 if(event.target!==query&&index<0)return;
 if(s.archive&&index>=0&&['PageDown','PageUp'].includes(event.key)){
  event.preventDefault();
  return changeHistoryPage(s,event.key==='PageDown'?1:-1);
 }
 if(event.key==='ArrowDown'||event.key==='ArrowUp'&&index>=0){
  event.preventDefault();
  const target=rows[index+(event.key==='ArrowDown'?1:-1)]||(index===0&&event.key==='ArrowUp'?query:null);
  if(target)historyFocus(target);
  else if(s.archive&&index>=0&&event.key==='ArrowDown')changeHistoryPage(s,1);
 }
});
