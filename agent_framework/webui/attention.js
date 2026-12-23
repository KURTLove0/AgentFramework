'use strict';

const attentionKinds={auth:'审查授权',input:'补充信息',review:'核对证据',start:'启动任务',resume:'恢复运行',cancel:'重试停止',failed:'失败诊断',expired:'过期诊断',queue:'处理排队消息'};
const attentionTypes={tasks:'任务',workflows:'工作流',daily:'每日计划'};
function attentionScope(){return JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal]);}
let attentionNavigationObserver=null,attentionNavigationNode=null;
function attentionLinkId(item){return 'attention-link-'+item.category+'-'+item.run_id;}
function attentionDetailId(key){return 'attention-detail-'+Array.from(String(key),character=>character.codePointAt(0).toString(16)).join('-');}
function captureAttentionReading(){
 const h=attentionState(),root=$('#attention-panel');if(root?.dataset.scope!==h.scope)return;
 const selection=document.getSelection();
 h.reading=[];
 for(const detail of $$('[data-attention-detail]',root)){
  const key=detail.dataset.attentionDetail;
  if(!detail.open){h.expanded.delete(key);continue;}
  h.expanded.add(key);
  const body=$('.attention-facts',detail);
  const focused=body.contains(document.activeElement),fields=$$('[data-attention-text]',body);
  const anchor=fields.findIndex(e=>e.firstChild===selection?.anchorNode);
  const focus=fields.findIndex(e=>e.firstChild===selection?.focusNode);
  const selected=anchor>=0&&focus>=0&&!selection.isCollapsed&&!$('dialog[open]');
  h.reading.push({key,text:body.textContent,top:body.scrollTop,left:body.scrollLeft,
   y:focused||selected?body.getBoundingClientRect().top:null,
   range:selected?[anchor,selection.anchorOffset,focus,selection.focusOffset]:null});
 }
}
function restoreAttentionReading(){
 const h=attentionState(),reading=h.reading;
 if(!reading?.length||$('#attention-panel')?.dataset.scope!==h.scope)return;
 h.reading=null;
 const selection=document.getSelection();
 for(const item of reading){
  const body=document.getElementById(attentionDetailId(item.key)+'-facts');
  if(!body||body.textContent!==item.text||!body.closest('details')?.open)continue;
  if(item.range&&!$('dialog[open]')&&selection?.isCollapsed){
   const [a,start,b,end]=item.range,fields=$$('[data-attention-text]',body);
   const from=fields[a]?.firstChild,to=fields[b]?.firstChild;
   if(from?.nodeType===Node.TEXT_NODE&&to?.nodeType===Node.TEXT_NODE&&from.length>=start&&to.length>=end)selection.setBaseAndExtent(from,start,to,end);
  }
  body.scrollTop=item.top;body.scrollLeft=item.left;
  if(item.y!==null&&!state.routePosition&&!$('dialog[open]'))window.scrollBy({top:body.getBoundingClientRect().top-item.y,behavior:'instant'});
 }
}
function syncAttentionNavigation(lostFocusId){
 const previous=document.getElementById(lostFocusId);
 if(state.view==='workbench'&&!state.selected&&String(lostFocusId||'').startsWith('attention-')&&(!previous||previous.disabled)&&document.activeElement===document.body){
  const target=$('#attention-empty')||$('#workbench-inbox')||$('#attention-heading')||$('#content');
  target?.focus({preventScroll:true});target?.scrollIntoView?.({block:'start',behavior:'instant'});
 }
 if(state.view==='workbench'&&!state.selected)restoreAttentionReading();const navigation=$('#attention-navigation');if(navigation===attentionNavigationNode)return;
 attentionNavigationObserver?.disconnect();attentionNavigationObserver=null;attentionNavigationNode=navigation;
 if(!navigation||typeof ResizeObserver==='undefined')return;
 const measure=()=>{if(navigation.isConnected)navigation.closest('.attention-panel').style.setProperty('--attention-navigation-height',(getComputedStyle(navigation).position==='sticky'?navigation.getBoundingClientRect().height:0)+'px');};
 measure();attentionNavigationObserver=new ResizeObserver(measure);attentionNavigationObserver.observe(navigation);
}
function attentionReturnFocus(view,id){
 const h=state.attentionInbox,back=h?.returnFocus;
 if(!back||h.scope!==attentionScope())return null;
 h.returnFocus=null;if(back.view!==view||back.id!==id||back.route!==location.hash)return null;
 state.routePosition={top:back.top};return back.control;
}
function attentionCard(item,h){
 const title=String(item.title||item.goal||item.run_id),goal=String(item.goal||''),label=attentionDetailId(item.key);
 const excerpt=title.length>160?Array.from(title.slice(0,316)).slice(0,158).join('')+'…':title;
 const description=goal&&(goal!==title||title.length>32)?'查看完整目标':'事项信息';
 const action=item.category==='daily'?'查看计划':attentionAction(item.attention_kind);
 const deadline=attentionDeadline(item,label+'-deadline');
 const detail=goal&&goal!==title?'任务名称':item.category==='workflows'?'工作流名称':item.category==='daily'?'每日计划':'任务目标';
 const fact=(name,value)=>`<div><dt>${name}</dt><dd data-attention-text>${esc(value)}</dd></div>`;
 const facts=fact(detail,title)+(goal&&goal!==title?fact('任务目标',goal):'')+
   fact(item.category==='tasks'?'执行智能体':'范围',item.identity)+fact('运行编号',item.run_id)+
   (deadline?fact('执行期限',time(item.deadline,true)+'（本机时间）'):'')+
   fact('创建时间',time(item.created_at,true));
 const symbol=item.category==='workflows'?'flow':item.category==='daily'?'list':({auth:'shield',resume:'clock',failed:'alert',expired:'alert',start:'play'})[item.attention_kind]||'file';
 return `<article class="attention-item" data-attention-key="${esc(item.key)}">
  <span class="attention-icon" aria-hidden="true">${icon(symbol)}</span>
  <a id="${esc(attentionLinkId(item))}" class="attention-open" data-attention-open="${esc(item.key)}" href="${item.href}" aria-labelledby="${label}-title ${label}-action" aria-describedby="${label}-status ${label}-meta${deadline?' '+label+'-deadline':''}">
    <div class="attention-copy">
      <div class="attention-title"><strong id="${label}-title">${esc(excerpt)}</strong><span id="${label}-status">${item.category==='workflows'?flowPill(item.status):statusPill(item.status)}</span></div>
      <div class="attention-meta"><span id="${label}-meta">${esc(item.type)}${item.attention_kind==='queue'?' · '+Number(item.queued_count)+' 条待处理':''} · ${esc(item.identity)} · ${time(item.updated_at||item.created_at)}</span>${deadline}</div>
    </div>
    <span id="${label}-action" class="button secondary attention-action">${action}${icon('arrow')}</span>
  </a>
  <details class="attention-full-goal" data-attention-detail="${esc(item.key)}" data-key="${esc('attention:'+h.scope+':'+item.key)}" ${h.expanded.has(item.key)?'open':''}>
   <summary id="${label}">${description}<span class="sr-only">，${esc(excerpt)}</span></summary>
   <dl id="${label}-facts" class="attention-facts" tabindex="0" role="region" aria-labelledby="${label}">${facts}</dl>
  </details>
 </article>`;
}

function attentionState(){
 const scope=attentionScope(),prior=state.attentionInbox;
 if(!prior||prior.scope!==scope){const data=prior?null:state.attention;state.attentionInbox={scope,data,search:'',type:'all',kind:'all',offset:0,pending:false,error:'',request:0,promise:null,expanded:new Set(),returnFocus:null,tab:null,filtersOpen:false,recent:{search:'',filter:'all'}};if(prior)state.attention=null;}
 return state.attentionInbox;
}
function attentionAction(kind){return ({queue:'查看排队消息',cancel:'查看停止请求',auth:'审查授权',input:'查看材料缺口',review:'核对证据',failed:'查看诊断',expired:'查看诊断',start:'前往启动',resume:'查看恢复选项'})[kind]||'查看详情';}
function attentionDeadlineText(deadline,now=Date.now()/1000){
 if(!Number.isFinite(deadline)||deadline<=0||!Number.isFinite(new Date(deadline*1000).getTime()))return '';
 const seconds=deadline-now;if(seconds<=0)return '已到执行期限';if(seconds<60)return '剩余不足 1 分钟';
 const minutes=Math.ceil(seconds/60);if(minutes<60)return '剩余约 '+minutes+' 分钟';
 const hours=Math.floor(minutes/60),remaining=minutes%60;if(hours<24)return '剩余约 '+hours+' 小时'+(remaining?' '+remaining+' 分钟':'');
 const days=Math.floor(hours/24),extra=hours%24;return '剩余约 '+days+' 天'+(extra?' '+extra+' 小时':'');
}
function attentionDeadline(item,id=''){
 if(!['auth','input','start','resume'].includes(item.attention_kind))return '';
 const text=attentionDeadlineText(item.deadline);if(!text)return '';
 const absolute='执行期限：'+time(item.deadline,true)+'（本机时间）';
 return `<time ${id?`id="${esc(id)}"`:''} class="attention-deadline ${item.deadline<=Date.now()/1000?'is-overdue':''}" datetime="${new Date(item.deadline*1000).toISOString()}" data-attention-deadline="${item.deadline}" title="${esc(absolute)}" aria-live="off"><span data-attention-remaining>${text}</span><span class="sr-only">；${esc(absolute)}</span></time>`;
}
function updateAttentionDeadlines(){
 if(document.hidden||state.view!=='workbench'||state.selected)return;
 const now=Date.now()/1000;
 $$('[data-attention-deadline]').forEach(element=>{const deadline=Number(element.dataset.attentionDeadline),text=attentionDeadlineText(deadline,now),label=$('[data-attention-remaining]',element);if(!text||!label)return;if(label.textContent!==text)label.textContent=text;const overdue=deadline<=now;if(element.classList.contains('is-overdue')!==overdue)element.classList.toggle('is-overdue',overdue);});
}
function attentionItems(data=attentionState().data){
 if(!data)return [];
 const tasks=(data.tasks||[]).map(item=>({...item,key:'task:'+item.run_id,category:'tasks',type:'任务',title:item.title||item.goal,searchText:item.goal,identity:item.agent_name||'内置 Agent',href:'#/runs/'+encodeURIComponent(item.run_id)}));
 const flows=(data.workflow_runs||[]).map(item=>({...item,key:'flow:'+item.id,category:'workflows',run_id:item.id,type:'工作流',title:item.name,status:item.display_status||item.status,identity:(item.node_count??item.snapshot?.definition?.nodes?.length??0)+' 个节点',href:'#/workflows/'+encodeURIComponent(item.id),updated_at:item.created_at}));
 const daily=(data.daily_plans||[]).map(plan=>{
  const blocked=plan.items.filter(item=>item.status==='BLOCKED').length,failed=plan.dispatch?.state==='FAILED';
  return {key:'daily:'+plan.id,category:'daily',run_id:plan.id,attention_kind:failed?'failed':'review',status:failed?'FAILED':'NEEDS_REVIEW',type:'每日计划',title:failed?'每日计划派发中断，等待重试':'今日计划有 '+blocked+' 项任务受阻',identity:plan.day+' · '+plan.timezone,href:'#/daily/'+encodeURIComponent(plan.id),created_at:plan.created_at,updated_at:plan.dispatch?.failed_at||plan.created_at,searchText:plan.items.map(item=>[item.task?.goal,item.agent_name,item.reason].join(' ')).join(' ')};
 });
 const deadline=item=>['auth','input','start','resume'].includes(item.attention_kind)&&Number.isFinite(item.deadline)&&item.deadline>0?item.deadline:Infinity;
 return [...tasks,...flows,...daily].sort((a,b)=>deadline(a)-deadline(b)||(a.created_at||0)-(b.created_at||0)||a.key.localeCompare(b.key));
}
function attentionResults(h,items){
 const query=h.search.trim().toLocaleLowerCase();
 const type={all:0},kind={all:0},matches=[];
 let withoutSearch=0;
 // Each option previews the result of changing only its own field.
 for(const item of items){
  const typeMatches=h.type==='all'||h.type===item.category;
  const kindMatches=h.kind==='all'||h.kind===item.attention_kind;
  if(!typeMatches&&!kindMatches)continue;
  if(typeMatches&&kindMatches)withoutSearch++;
  if(query){
   const action=item.category==='daily'?'查看计划':attentionAction(item.attention_kind);
   const text=[item.title,item.identity,item.run_id,item.change_id,item.type,attentionKinds[item.attention_kind],action,item.searchText];
   if(!text.join(' ').toLocaleLowerCase().includes(query))continue;
  }
  if(kindMatches){type.all++;type[item.category]=(type[item.category]||0)+1;}
  if(typeMatches){kind.all++;kind[item.attention_kind]=(kind[item.attention_kind]||0)+1;}
  if(typeMatches&&kindMatches)matches.push(item);
 }
 return {matches,type,kind,withoutSearch};
}
function filteredAttention(h=attentionState(),items=attentionItems(h.data)){
 return attentionResults(h,items).matches;
}
function attentionConditions(h,counts){
 const conditions=[];
 const add=(key,label,remaining)=>{
  const help='移除'+label+(h.data?'，将显示 '+remaining+' 项':'');
  conditions.push(`<button id="attention-remove-${key}" type="button" class="run-filter-chip" data-attention-remove="${key}" title="${esc(help)}" aria-label="${esc(help)}"><span>${esc(label)}</span>${icon('close')}</button>`);
 };
 if(h.search.trim())add('search','搜索「'+h.search.trim()+'」',counts.withoutSearch);
 if(h.type!=='all')add('type',attentionTypes[h.type],counts.type.all);
 if(h.kind!=='all')add('kind',attentionKinds[h.kind],counts.kind.all);
 if(!conditions.length)return '';
 return `<div class="attention-conditions" role="group" aria-label="已应用的待办筛选">
  ${conditions.join('')}
  <button type="button" id="attention-clear" class="text-button" data-attention-clear>清除筛选</button>
 </div>`;
}
function attentionNoMatches(available,counts){
 const possible=[
  ['search','清除关键词',counts.withoutSearch],
  ['type','不限事项类型',counts.type.all],
  ['kind','不限操作',counts.kind.all]
 ];
 // Prefer the smallest change that gives the user a non-empty result set.
 const best=possible.filter(([,,size])=>size>0).sort((a,b)=>a[2]-b[2])[0];
 const message=available?'没有符合当前条件的待办':'当前没有需要处理的事项';
 const suggestion=best?`<button type="button" id="attention-relax" class="text-button" data-attention-remove="${best[0]}">${best[1]}，查看 ${best[2]} 项${icon('arrow')}</button>`:'';
 return `<div class="attention-empty" id="attention-empty" tabindex="-1">${message}${suggestion|| (available?'，可清除筛选后查看全部 '+available+' 项。':'')}</div>`;
}
function workbenchPickerOpen(){
 // Keep the current option and keyboard focus. The next poll can paint the new data after dismissal.
 return state.view==='workbench'&&!state.selected&&!!$('#content :is(.attention-filters,.recent-runs) .select-trigger[aria-expanded="true"]');
}
function renderAttention(){
 if(state.view!=='workbench'||state.selected)return;
 state.fingerprint='';
 if(!workbenchPickerOpen())render();
}
function updateAttentionPage(h,data){
 if(typeof noticeReplyInboxCount==='function')noticeReplyInboxCount(data.unread_reply_count);
 const focused=document.activeElement?.closest('[data-attention-key]')?.dataset.attentionKey;
 const returning=String(state.routeFocus||'').startsWith('attention-link-');
 if(h.offset||focused||returning){
  const items=filteredAttention(h,attentionItems(data));
  const positions=new Map(items.map((item,index)=>[item.key,index]));
  if(h.offset){
   const visible=filteredAttention(h).slice(h.offset,h.offset+8);
   const anchor=visible.find(item=>positions.has(item.key));
   const lastPage=Math.floor(Math.max(0,items.length-1)/8)*8;
   h.offset=items.length<=8?0:anchor?positions.get(anchor.key):Math.min(h.offset,lastPage);
  }
  const index=focused?positions.get(focused):returning?items.findIndex(item=>attentionLinkId(item)===state.routeFocus):-1;
  if(index>=0&&(index<h.offset||index>=h.offset+8))h.offset=Math.floor(index/8)*8;
 }
 h.data=data;state.attention=data;
}
function loadAttention({background=false,retry=false,signal}={}){
 const h=attentionState(),scope=h.scope,route=state.routeVersion,workspace=state.workspaceId,restoreFocus=document.activeElement?.id==='attention-refresh';
 if(background&&h.pending&&h.route===route&&h.promise)return h.promise;
 if(background&&h.error&&!retry)return Promise.resolve(false);
 const request=++h.request,current=()=>scope===attentionScope()&&state.attentionInbox===h&&request===h.request&&state.view==='workbench'&&route===state.routeVersion;
 h.pending=true;h.error='';h.route=route;if(!background)renderAttention();
 h.promise=(async()=>{
  try{
   const replyVersion=h.replyVersion,reminderVersion=h.reminderVersion;
   const data=await api('/api/attention',undefined,15000,true,{workspace,requireSession:true,signal});if(!current())return false;
   if(h.replyVersion!==replyVersion&&h.data)data.unread_reply_count=h.data.unread_reply_count;
   if(h.reminderVersion!==reminderVersion)data.due_reminder_count=h.reminderCount;
   updateAttentionPage(h,data);
   h.pending=false;if(!background)renderAttention();return true;
  }catch(error){if(!current())return false;h.pending=false;h.error=pageReadMessage(error);if(!background)renderAttention();return false;}
  finally{
   if(request===h.request)h.pending=false;
   if(!background&&current()){
    if(state.connected&&!pageRefreshCurrent())updatePageSyncLabel();
    if(restoreFocus&&document.activeElement===document.body)($('#attention-refresh')||$('#attention-empty')||$('#content'))?.focus({preventScroll:true});
   }
  }
 })();return h.promise;
}
function changeAttentionFilter(key,value){const h=attentionState();if(!['search','type','kind'].includes(key))return;h[key]=value;h.offset=0;renderAttention();}
function removeAttentionFilter(control){
 const key=control.dataset.attentionRemove;
 const chips=$$('.attention-conditions [data-attention-remove]');
 const index=chips.indexOf(control);
 changeAttentionFilter(key,key==='search'?'':'all');
 const remaining=$$('.attention-conditions [data-attention-remove]');
 const target=(index<0?$('.attention-open'):remaining[Math.min(index,remaining.length-1)])||$('#attention-search')||$('#attention-empty')||$('#workbench-inbox');
 target?.focus({preventScroll:true});
 target?.scrollIntoView({block:'nearest',behavior:'instant'});
}
function pageAttention(direction){
 const h=attentionState(),total=filteredAttention(h).length;
 if(direction==='next'&&h.offset+8<total)h.offset+=8;
 else if(direction==='prev'&&h.offset>0)h.offset=Math.max(0,h.offset-8);
 else if(direction==='first')h.offset=0;else return;
 renderAttention();const target=$('.attention-list [data-attention-open]')||$('#attention-heading');target?.focus({preventScroll:true});target?.scrollIntoView?.({block:'start',behavior:'instant'});
}
function workbenchBoard(){
 const h=attentionState(),count=h.data?['tasks','workflow_runs','daily_plans'].reduce((sum,key)=>sum+(h.data[key]?.length||0),0):null;
 if(!h.tab)h.tab=count||h.error||!h.data?'inbox':'recent';
 const inbox=h.tab==='inbox',active=state.runPage?.filtered_total??state.runs.length;
 const tab=(key,title,size,selected)=>`<button id="workbench-${key}" type="button" role="tab" data-board-tab="${key}" aria-controls="workbench-${key}-panel" aria-selected="${selected}" tabindex="${selected?0:-1}">${title}<span>${size??'—'}</span></button>`;
 return `<div class="workbench-board">
  <div class="workbench-list-head">
   <div class="workbench-tabs" role="tablist" aria-label="工作台列表">
   ${tab('inbox','待办事项',count,inbox)}
   ${tab('recent','最近运行',active,!inbox)}
   </div>
   <div class="workbench-utilities" role="group" aria-label="消息与提醒" data-action-group>${workbenchTools()}</div>
  </div>
  ${h.error&&!inbox?'<p class="workbench-read-error" role="status">待办读取失败，可在「待办事项」中重试。</p>':''}
  <div role="tabpanel" id="workbench-inbox-panel" aria-labelledby="workbench-inbox" ${inbox?'':'hidden'}>${inbox?attentionPanel():''}</div>
  <div role="tabpanel" id="workbench-recent-panel" aria-labelledby="workbench-recent" ${inbox?'hidden':''}>${inbox?'':recentRuns()}</div>
 </div>`;
}
function selectWorkbenchTab(key){
 const h=attentionState();
 captureAttentionReading();
 if(h.tab!==key){
  for(const item of h.reading||[]){item.y=null;item.range=null;}
  h.tab=key;renderAttention();
 }
 $('#workbench-'+key)?.focus({preventScroll:true});
}
document.addEventListener('keydown',event=>{
 const current=event.target.closest?.('[data-board-tab]');
 if(!current||event.altKey||event.metaKey||event.ctrlKey||event.isComposing)return;
 if(!['Home','End','ArrowLeft','ArrowRight'].includes(event.key))return;
 event.preventDefault();
 selectWorkbenchTab(event.key==='Home'?'inbox':event.key==='End'?'recent':current.dataset.boardTab==='recent'?'inbox':'recent');
});
function attentionPanel(){
 captureAttentionReading();
 const h=attentionState(),all=attentionItems(h.data),total=all.length,counts=attentionResults(h,all),items=counts.matches;
 const filtered=!!(h.search.trim()||h.type!=='all'||h.kind!=='all');
 const simple=!state.counts.total;
 if(simple&&h.data&&!total&&!h.error&&!h.pending&&!filtered)return '';
 const status=h.pending?(h.data?'正在更新，以下为上次读取的事项。':'正在读取待处理事项…'):h.error?(h.data?'以下为上次成功读取的事项。':'尚未读取待办。'):'';
 const types=[['all','全部类型'],...Object.entries(attentionTypes)];
 const options=(entries,field)=>entries.map(([value,label])=>{
  const size=counts[field][value]||0;
  return `<option value="${value}" ${h[field]===value?'selected':''}>${label}${h.data?' · '+size:''}</option>`;
 }).join('');
 const page=items.slice(h.offset,h.offset+8),canPage=items.length>8;
 const result=h.data?items.length?`${h.offset+1}–${h.offset+page.length} / ${items.length} 项${filtered?'匹配':''}`:'0 项匹配':'';
 const filters=Number(h.kind!=='all')+Number(h.type!=='all');
 const empty=h.data&&!total&&!filtered;
 return `<section class="panel attention-panel" id="attention-panel" data-scope="${esc(h.scope)}" aria-labelledby="attention-heading">
  <div class="attention-head">
   <h2 id="attention-heading" tabindex="-1" class="${simple?'':'sr-only'}">需要处理${simple?` <small>${h.data?total:'—'}</small>`:''}</h2>
   ${empty?`<div class="attention-empty attention-empty-inline" id="attention-empty" tabindex="-1" role="status">${icon('check')}${h.error?'上次读取时没有待办':'当前没有需要处理的事项'}</div>`:`<div class="filter-input">${icon('search')}<input type="search" aria-label="搜索待处理事项" id="attention-search" maxlength="2000" value="${esc(h.search)}" placeholder="搜索目标、智能体或编号"></div>
    <button class="button secondary" type="button" id="attention-filter-toggle" aria-expanded="${h.filtersOpen}" aria-controls="attention-filters">${icon('sliders')}筛选${filters?' · '+filters:''}</button>`}
   <button type="button" id="attention-refresh" class="button secondary" data-attention-refresh ${h.pending?'aria-disabled="true" aria-busy="true"':''}>${icon('refresh')}${h.pending?'正在读取…':'刷新待办'}</button>
  </div>
  ${empty?'':`<div id="attention-filters" class="attention-filters" ${h.filtersOpen?'':'hidden'}>
    <label for="attention-type">事项类型<select id="attention-type" data-picker-search="false">${options(types,'type')}</select></label>
    <label for="attention-kind">需要的操作<select id="attention-kind" data-picker-search="false">${options([['all','全部操作'],...Object.entries(attentionKinds)],'kind')}</select></label>
  </div>`}
  ${filtered?attentionConditions(h,counts):''}
  ${status?`<p class="attention-status" role="status">${status}</p>`:''}
  ${h.error?`<p class="inline-error attention-error" role="alert">${esc(h.error)}。点击「刷新待办」重试。</p>`:''}
  ${h.data&&!empty?`<nav class="table-bottom attention-pagination" id="attention-navigation" aria-label="待处理事项分页">
   <span role="status" aria-live="polite" aria-atomic="true">${result}${!filtered&&items.length>1?' · 期限优先':''}</span>
   ${canPage?`<div class="toolbar">
    ${h.offset>8?'<button type="button" class="text-button" id="attention-first" data-attention-page="first">返回开头</button>':''}
    <button type="button" class="button secondary" id="attention-prev" data-attention-page="prev" ${h.offset?'':'disabled'}>上一页</button>
    <button type="button" class="button secondary" id="attention-next" data-attention-page="next" ${h.offset+8<items.length?'':'disabled'}>下一页</button>
   </div>`:''}
  </nav>${page.length?`<div class="attention-list">${page.map(item=>attentionCard(item,h)).join('')}</div>`:attentionNoMatches(total,counts)}`:''}
 </section>`;
}
document.addEventListener('input',event=>{if(event.target.id==='attention-search'&&!event.isComposing)changeAttentionFilter('search',event.target.value);});
document.addEventListener('compositionend',event=>{if(event.target.id==='attention-search')changeAttentionFilter('search',event.target.value);});
document.addEventListener('change',event=>{if(event.target.id==='attention-type')changeAttentionFilter('type',event.target.value);if(event.target.id==='attention-kind')changeAttentionFilter('kind',event.target.value);});
document.addEventListener('click',event=>{
 const tab=event.target.closest('[data-board-tab]');if(tab)return selectWorkbenchTab(tab.dataset.boardTab);
 const remove=event.target.closest('[data-attention-remove]');if(remove)return removeAttentionFilter(remove);
 if(event.target.closest('#attention-filter-toggle')){const h=attentionState();h.filtersOpen=!h.filtersOpen;renderAttention();return;}
 const link=event.target.closest('[data-attention-open]');if(link&&event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&state.view==='workbench'&&!state.selected){captureAttentionReading();const parts=link.hash.slice(2).split('/');attentionState().returnFocus={fromRoute:state.routeVersion,view:parts[0],id:parts[1],route:location.hash,control:link.id,top:window.scrollY};}
 const page=event.target.closest('[data-attention-page]');if(page)pageAttention(page.dataset.attentionPage);
 const refresh=event.target.closest('[data-attention-refresh]');if(refresh){if(!attentionState().pending)loadAttention();else if(refresh.getAttribute('aria-busy')!=='true')renderAttention();}
 if(event.target.closest('[data-attention-clear]')){
  Object.assign(attentionState(),{search:'',type:'all',kind:'all',offset:0});renderAttention();
  ($('#attention-search')||$('#attention-empty')||$('#workbench-inbox'))?.focus();
 }
});
document.addEventListener('toggle',event=>{const detail=event.target;if(!detail.matches?.('[data-attention-detail]')||!detail.isConnected)return;const h=attentionState();if(detail.closest('#attention-panel')?.dataset.scope!==h.scope)return;const key=detail.dataset.attentionDetail;if(detail.open)h.expanded.add(key);else h.expanded.delete(key);},true);
if(typeof setInterval==='function')setInterval(updateAttentionDeadlines,1000);
document.addEventListener('visibilitychange',updateAttentionDeadlines);
