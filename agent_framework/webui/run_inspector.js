'use strict';
let runInspector=null;
function runInspectorScope(){return {tenant:state.meta?.tenant,principal:state.meta?.principal,workspace:state.workspaceId,route:state.routeVersion,selected:state.selected,task:state.detail?.conversation?.id};}
function runInspectorScopeMatches(record){const current=runInspectorScope();return Object.keys(record.scope).every(key=>record.scope[key]===current[key]);}
function runInspectorCurrent(record){return record===runInspector&&runInspectorScopeMatches(record)&&record.dialog.open;}
function runInspectorReadingKey(record){return JSON.stringify([record.identity,record.scope]);}
function updateInspectorNavigation(dialog,section){
 const body=dialog.querySelector('#run-inspector-body');
 if(!body)return;
 const edge=body.getBoundingClientRect();
 if(!section){
  const sections=[...body.querySelectorAll('[data-inspector-section]')];
  const current=sections.filter(el=>el.getBoundingClientRect().top<=edge.top+28).at(-1)||sections[0];
  section=current?.dataset.inspectorSection;
 }
 for(const button of dialog.querySelectorAll('[data-run-inspector-jump]')){
  if(button.dataset.runInspectorJump===section)button.setAttribute('aria-current','location');
  else button.removeAttribute('aria-current');
 }
}
function runInspectorControlId(key){return 'run-inspector-record-'+Array.from(String(key),c=>c.codePointAt(0).toString(16)).join('-');}
function prepareRunInspectorReading(dialog){
 const review=dialog.querySelector('.run-review');if(review)review.id='run-inspector-section-review';
 const details=[...dialog.querySelectorAll('details')];
 details.forEach((detail,index)=>{
  if(!detail.dataset.key)detail.dataset.key='inspector-detail-'+index;
  const path=[detail.dataset.key];for(let parent=detail.parentElement?.closest('details');parent;parent=parent.parentElement?.closest('details'))path.unshift(parent.dataset.key);
  detail.dataset.inspectorKey=JSON.stringify(path);
  const summary=detail.querySelector(':scope > summary');if(summary){summary.id=runInspectorControlId('summary:'+detail.dataset.inspectorKey);summary.dataset.inspectorAnchor='';}
  if(detail.classList.contains('runtime-audit')){detail.id='run-inspector-section-audit';detail.dataset.inspectorSection='audit';}
 });
 for(const entry of dialog.querySelectorAll('[data-runtime-entry]')){entry.id=runInspectorControlId('entry:'+entry.dataset.runtimeEntry);entry.dataset.inspectorAnchor='';}
 for(const heading of dialog.querySelectorAll('[data-inspector-section="process"] .runtime-process-heading h3')){heading.id='run-inspector-process-heading';heading.tabIndex=-1;heading.dataset.inspectorAnchor='';}
 for(const pre of dialog.querySelectorAll('pre')){
  const owner=pre.closest('details'),siblings=[...(owner||dialog).querySelectorAll('pre')].filter(el=>el.closest('details')===owner);
  pre.id=runInspectorControlId('text:'+(owner?.dataset.inspectorKey||'record')+':'+siblings.indexOf(pre));pre.dataset.inspectorAnchor='';pre.tabIndex=0;pre.setAttribute('role','region');pre.setAttribute('aria-label','完整记录内容，可滚动阅读');
  const summary=owner?.querySelector(':scope > summary');if(summary)pre.setAttribute('aria-labelledby',summary.id);
 }
}
function captureRunInspectorReading(record){
 const dialog=record.dialog,body=dialog.querySelector('.chat-run-inspector-body');
 if(!body||dialog.dataset.readingKey!==runInspectorReadingKey(record))return null;
 const edge=body.getBoundingClientRect(),anchors=[...dialog.querySelectorAll('[data-inspector-anchor]')].map(el=>({id:el.id,rect:el.getBoundingClientRect()})).filter(item=>item.rect.height>0&&item.rect.bottom>edge.top+8&&item.rect.top<edge.bottom);
 anchors.sort((a,b)=>Math.abs(a.rect.top-edge.top-12)-Math.abs(b.rect.top-edge.top-12));
 const selection=document.getSelection(),texts=[];
 for(const el of body.querySelectorAll('pre,#inspector-full-goal')){
  const range=selection&&!selection.isCollapsed&&selection.anchorNode===el.firstChild&&selection.focusNode===el.firstChild
   ?[selection.anchorOffset,selection.focusOffset]:null;
  if(range||el.scrollTop||el.scrollLeft)texts.push({id:el.id,top:el.scrollTop,left:el.scrollLeft,range,value:el.textContent});
 }
 return {top:body.scrollTop,anchor:body.scrollTop>0&&anchors[0]?{id:anchors[0].id,offset:anchors[0].rect.top-edge.top}:null,
  open:new Set([...dialog.querySelectorAll('details[open][data-inspector-key]')].map(el=>el.dataset.inspectorKey)),texts};
}
function restoreRunInspectorReading(dialog,reading){
 const body=dialog.querySelector('.chat-run-inspector-body');if(!body)return;
 if(!reading){body.scrollTop=0;return;}
 for(const detail of dialog.querySelectorAll('details[data-inspector-key]'))if(reading.open.has(detail.dataset.inspectorKey))detail.open=true;
 for(const saved of reading.texts){
  const el=document.getElementById(saved.id);
  if(!el||!body.contains(el)||el.textContent!==saved.value)continue;
  if(saved.range&&el.getClientRects().length)document.getSelection().setBaseAndExtent(el.firstChild,saved.range[0],el.firstChild,saved.range[1]);
  el.scrollTop=saved.top;el.scrollLeft=saved.left;
 }
 body.scrollTop=reading.top;const anchor=reading.anchor&&document.getElementById(reading.anchor.id);
 if(anchor&&dialog.contains(anchor)&&anchor.getBoundingClientRect().height)body.scrollTop+=anchor.getBoundingClientRect().top-body.getBoundingClientRect().top-reading.anchor.offset;
}
function jumpRunInspector(section){
 const record=runInspector;if(!record||!runInspectorCurrent(record)||!['review','process','evidence','actions','audit'].includes(section))return;
 const target=record.dialog.querySelector('[data-inspector-section="'+section+'"]');if(!target)return;
 positionInspectorControl(target.querySelector(':scope > summary, .run-review-heading h3, .runtime-process-heading h3')||target);
}
function closeRunInspector(){
 const record=runInspector;
 releaseRunReviewCopy(record);runInspector=null;taskChatUI.inspected=null;
 if(record?.dialog.open)record.dialog.close();
}
function runInspectorDialog(){
 let dialog=document.getElementById('task-chat-run-dialog');if(dialog)return dialog;
 dialog=document.createElement('dialog');dialog.id='task-chat-run-dialog';dialog.className='task-chat-run-dialog';dialog.setAttribute('aria-labelledby','run-inspector-title');
 dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  const record=runInspector;
  globalThis.CSS?.highlights?.delete('audit-content');
  dialog.replaceChildren();delete dialog.dataset.readingKey;
  if(record?.dialog!==dialog)return;
  releaseRunReviewCopy(record);
  runInspector=null;taskChatUI.inspected=null;
  if(typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(record.returnTo,dialog);
 });
 // Preserve a selected excerpt when the pointer moves focus to Refresh.
 dialog.addEventListener('mousedown',e=>{
  if(e.button!==0||e.target.id!=='run-inspector-refresh')return;
  const selection=document.getSelection();
  if(selection&&!selection.isCollapsed&&dialog.contains(selection.anchorNode)&&dialog.contains(selection.focusNode)){
   e.preventDefault();e.target.focus({preventScroll:true});
  }
 });
 dialog.addEventListener('scroll',e=>{
  if(e.target.id!=='run-inspector-body')return;
  const body=e.target.getBoundingClientRect(),focus=document.activeElement;
  const rect=focus.getBoundingClientRect();
  const section=rect.bottom>body.top&&rect.top<body.bottom?focus.closest('[data-inspector-section]'):null;
  updateInspectorNavigation(dialog,section?.dataset.inspectorSection);
 },true);
 dialog.addEventListener('focusin',e=>{
  const section=e.target.closest('[data-inspector-section]');
  if(section)updateInspectorNavigation(dialog,section.dataset.inspectorSection);
 });
 setupInspectorEvents(dialog);document.body.append(dialog);return dialog;
}
function inspectorOverview(record){
 const {detail,readAt,goal}=record;
 const short=goal.trim().replace(/\s+/g,' ');
 const long=goal.length>76||goal.split('\n').length>2;
 const chars=Array.from(short.slice(0,156));
 const preview=chars.slice(0,76).join('')+(chars.length>76?'…':'');
 const goalText=long?`<details class="inspector-question" data-key="goal">
    <summary><span class="inspector-preview">${esc(preview)}</span><span class="inspector-expand">查看完整要求</span><span class="inspector-collapse">收起要求</span></summary>
    <div class="run-inspector-goal" tabindex="0" id="inspector-full-goal" role="region" aria-label="本轮完整要求">${esc(goal)}</div>
   </details>`:`<p class="run-inspector-goal">${esc(goal)}</p>`;
 if(!detail)return goalText;
 const {run}=detail,stats=runCheckSummary(run);
 const comparison=run.snapshot?.agent_profile?`<button type="button" class="text-button" id="run-inspector-agent-comparison" data-run-agent-comparison="${esc(run.run_id)}" aria-haspopup="dialog">核对执行配置</button>`:'';
 return `<div class="run-inspector-read-time">${statusPill(run.status)}${stats}${comparison}<time>读取于 ${time(readAt,true)}</time></div>${goalText}`;
}
function inspectorNavigation(detail){
 if(!detail)return '';
 const items=[['process','运行过程'],['evidence','来源与检查']];
 if(detail.run.status==='NEEDS_REVIEW')items.unshift(['review','待核对信息']);
 if(detail.run.actions.length)items.push(['actions','工具操作']);
 items.push(['audit','完整记录']);
 const symbols={process:'list',evidence:'shield',review:'alert',actions:'bolt',audit:'file'};
 return `<nav class="run-inspector-navigation" aria-label="运行记录分区">${items.map(([key,label])=>`<button type="button" class="text-button" id="run-inspector-nav-${key}" data-run-inspector-jump="${key}" aria-controls="run-inspector-section-${key}">${icon(symbols[key])}${label}</button>`).join('')}</nav>`;
}
function inspectorSections(detail){
 return `${renderRunReview(detail,{inspector:true})}
  <section id="run-inspector-section-process" data-inspector-section="process">${renderRunProcess(detail,{inspector:true})}</section>
  <details id="run-inspector-section-evidence" data-inspector-section="evidence" data-key="run-inspector-evidence">
   <summary>来源与检查记录</summary>${evidence(detail)}
  </details>
  ${detail.run.actions.length?`<details id="run-inspector-section-actions" data-inspector-section="actions" data-key="run-inspector-actions">
   <summary>工具操作记录 · ${detail.run.actions.length} 项</summary>${actions(detail,{inspector:true})}
  </details>`:''}
  ${inspectorAudit(detail)}`;
}
// The process feed is condensed. Link to the exact saved event by sequence,
// including when several events have the same timestamp or label.
const inspectorEventNames={
 'execution.started':'开始执行','execution.summary':'执行摘要','conversation.turn_created':'已创建对话轮次',
 'conversation.message_added':'已追加对话消息','model.requested':'已发起模型请求','model.progress':'模型动态',
 'model.responded':'已收到模型输出','model.failed':'模型调用失败','model.output_rejected':'模型输出未通过检查',
 'native.read_prepared':'准备读取资料','native.read_verified':'已核验读取结果','native.read_rejected':'已拒绝读取',
 'run.failed':'运行失败','run.needs_review':'需要人工核对','run.expired':'运行已超时'
};
function inspectorEventName(kind){
 if(Object.hasOwn(inspectorEventNames,kind))return inspectorEventNames[kind];
 if(Object.hasOwn(events,kind))return events[kind];
 const label=eventLabel(kind);return label===kind?'运行事件':label;
}
function inspectorAudit(detail){
 const count=detail.events.length;
 return `<details class="runtime-audit" data-key="runtime-audit-${esc(detail.run.run_id)}">
  <summary>完整运行记录 <span>${count} 条</span></summary>
  ${runPlanDisclosure(detail.run)}
  <div class="audit-controls" role="search" aria-label="查找本轮记录">
   <label>${icon('search')}<input type="search" aria-label="按事件、序号或内容查找记录" id="audit-query" maxlength="200" placeholder="查找事件、#序号或内容" autocomplete="off" aria-controls="audit-events"></label>
   <button type="button" id="audit-order" class="button secondary" aria-controls="audit-events"></button>
  </div>
  <p role="status" id="audit-count"></p>
  <p id="audit-empty" hidden>没有找到相关记录。<button type="button" class="text-button" id="audit-clear">清空查找</button></p>
  <ol class="runtime-audit-events" id="audit-events">${[...detail.events].reverse().map(event=>`<li data-seq="${event.seq}">
    <details data-key="event-${event.seq}"><summary>
     <span class="audit-title">${esc(inspectorEventName(event.kind))}</span>
     <span class="audit-id">#${event.seq}</span><time>${time(event.time,true)}</time>
     <code>${esc(event.kind)}</code>
    </summary>
    <pre>${json(event.data)}</pre>
   </details>
  </li>`).join('')}</ol>
 </details>`;
}
function updateInspectorEvents(record){
 const {dialog,audit}=record,query=audit.query.trim(),items=dialog.querySelector('#audit-events');
 if(!items)return;
 const bySeq=/^#([0-9]+)$/.exec(query);
 const pattern=query&&!bySeq?new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'iu'):null;
 const highlights=globalThis.CSS?.highlights&&typeof Highlight==='function'?new Highlight():null;
 const order=dialog.querySelector('#audit-order');
 order.textContent=audit.earliest?'最早在前':'最新在前';
 order.setAttribute('aria-label',order.textContent+'，切换排序');
 const rows=Array.from(items.children);
 if(items.dataset.earliest!==String(audit.earliest)){
  if(items.dataset.earliest!==undefined||audit.earliest)items.replaceChildren(...rows.reverse());
  items.dataset.earliest=String(audit.earliest);
 }
 let count=0;
 for(const row of rows){
  if(!query&&!row.hidden&&!row.querySelector('.audit-match')){count++;continue;}
  const summary=row.querySelector('summary');
  summary.querySelector('.audit-match')?.remove();
  const found=!query||(bySeq?row.dataset.seq===bySeq[1]:pattern.test(summary.textContent));
  const pre=row.querySelector('pre');
  const raw=found||bySeq?'':pre.textContent,match=raw&&pattern.exec(raw);
  row.hidden=!found&&!match;
  delete pre.dataset.match;
  if(!row.hidden)count++;
  if(match){
   const index=match.index,after=index+match[0].length;
   const start=Math.max(0,index-18),end=Math.min(raw.length,after+44);
   const snippet=document.createElement('span');snippet.className='audit-match';
   const mark=document.createElement('mark');mark.textContent=match[0];
   snippet.append((start?'…':'')+raw.slice(start,index),mark,raw.slice(after,end)+(end<raw.length?'…':''));
   summary.append(snippet);
   pre.dataset.match=String(index);
   if(highlights)highlights.add(inspectorTextRange(pre,index,after));
  }
 }
 if(highlights)CSS.highlights.set('audit-content',highlights);
 dialog.querySelector('#audit-count').textContent=query?'找到 '+count+' 条，共 '+rows.length+' 条':rows.length?'共 '+rows.length+' 条记录':'本轮暂无事件记录';
 dialog.querySelector('#audit-empty').hidden=!!count||!query;
}
function inspectorTextRange(pre,start,end){
 const range=document.createRange();
 range.setStart(pre.firstChild,start);range.setEnd(pre.firstChild,end);
 return range;
}
function showInspectorMatch(summary){
 const pre=summary.parentElement.querySelector(':scope > pre[data-match]');
 if(!pre||!pre.getClientRects().length)return;
 const start=Number(pre.dataset.match),hit=inspectorTextRange(pre,start,start+1).getBoundingClientRect();
 pre.scrollTop+=hit.top-pre.getBoundingClientRect().top-Math.min(60,pre.clientHeight/3);
}
function positionInspectorControl(control){
 const body=control.closest('.chat-run-inspector-body');if(!body)return;
 for(let detail=control.closest('details');detail;detail=detail.parentElement?.closest('details'))detail.open=true;
 control.focus({preventScroll:true});
 body.scrollTop+=control.getBoundingClientRect().top-body.getBoundingClientRect().top-12;
 if(control.closest('#audit-events'))showInspectorMatch(control);
}
function jumpInspectorEvent(record,seq){
 const {dialog,audit}=record;
 const row=dialog.querySelector('#audit-events [data-seq="'+seq+'"]');
 if(!row)return;
 if(row.hidden){
  dialog.querySelector('#audit-query').value=audit.query='';
  updateInspectorEvents(record);
 }
 audit.origin=seq;restoreInspectorBack(record);
 positionInspectorControl(row.querySelector('summary'));
}
function restoreInspectorBack({dialog,audit}){
 const seq=audit.origin;
 if(!seq)return;
 const row=dialog.querySelector('#audit-events [data-seq="'+seq+'"]');
 dialog.querySelector('[data-inspector-back]')?.remove();
 if(!row||!dialog.querySelector('#run-inspector-link-'+seq))return;
 const back=document.createElement('button');back.type='button';back.className='text-button';back.id='audit-back';back.dataset.inspectorBack=seq;
 back.textContent='返回运行过程';row.querySelector('summary').after(back);
}
function setupInspectorEvents(dialog){
 function apply(input){
  if(!runInspector||!runInspectorCurrent(runInspector))return;
  runInspector.audit.query=input.value;updateInspectorEvents(runInspector);
 }
 dialog.addEventListener('compositionstart',e=>{
  if(e.target.id==='audit-query'&&runInspector)runInspector.audit.composing=true;
 });
 dialog.addEventListener('input',e=>{
  if(e.target.id==='audit-query'&&!e.isComposing&&!runInspector?.audit.composing)apply(e.target);
 });
 dialog.addEventListener('compositionend',e=>{
  if(e.target.id!=='audit-query'||!runInspector||!runInspectorCurrent(runInspector))return;
  const record=runInspector;
  record.audit.composing=false;record.audit.compositionEnded=Date.now();
  apply(e.target);
  if(record.deferred)queueMicrotask(()=>{
   if(runInspectorCurrent(record)&&record.deferred&&!record.audit.composing)renderRunInspector(record);
  });
 });
 dialog.addEventListener('keydown',e=>{
  if(e.target.id!=='audit-query'||e.isComposing||e.keyCode===229||state.composing)return;
  if(e.key==='Enter'){
   e.preventDefault();
   if(Date.now()-runInspector.audit.compositionEnded<150)return;
   const first=dialog.querySelector('#audit-events li:not([hidden]) summary');
   if(first)positionInspectorControl(first);
  }else if(e.key==='Escape'&&e.target.value){
   e.preventDefault();e.stopPropagation();e.target.value='';apply(e.target);
  }
 });
 dialog.addEventListener('click',e=>{
  const record=runInspector;if(!record||!runInspectorCurrent(record))return;
  const summary=e.target.closest('#audit-events summary');
  if(summary&&!summary.parentElement.open)requestAnimationFrame(()=>{if(summary.isConnected)showInspectorMatch(summary);});
  const link=e.target.closest('[data-inspector-event]'),back=e.target.closest('[data-inspector-back]');
  if(link)jumpInspectorEvent(record,link.dataset.inspectorEvent);
  if(back){
   const control=dialog.querySelector('#run-inspector-link-'+back.dataset.inspectorBack);
   if(control)positionInspectorControl(control);else jumpRunInspector('process');
  }
  if(e.target.closest('#audit-clear')){
   const input=dialog.querySelector('#audit-query');input.value='';apply(input);input.focus();
  }
  if(e.target.closest('#audit-order')){
   record.audit.earliest=!record.audit.earliest;updateInspectorEvents(record);
  }
 });
}
function paintInspectorStatus(record){
 const {loading,error,detail,dialog}=record;
 const body=dialog.querySelector('#run-inspector-body'),refresh=dialog.querySelector('#run-inspector-refresh');
 body.setAttribute('aria-busy',String(loading));
 const comparison=dialog.querySelector('#run-inspector-agent-comparison');
 if(comparison)comparison.disabled=loading;
 refresh.textContent=loading?'正在读取…':error?'重试读取':'刷新记录';
 refresh.setAttribute('aria-disabled',String(loading));refresh.setAttribute('aria-busy',String(loading));
 const notice=dialog.querySelector('#run-inspector-note');
 notice.hidden=!error&&(!loading||!!detail);
 notice.innerHTML=error?`<div class="run-inspector-recovery" role="alert">
  <strong>${detail?'刷新失败，仍显示上次读取的记录':record.standalone?'未能读取运行记录':'未能读取本轮记录'}</strong>
  <p>${esc(error)}</p></div>`:loading&&!detail?`<p class="run-inspector-loading" role="status">正在读取${record.standalone?'':'本轮'}运行记录…</p>`:'';
}
function renderRunInspector(record){
 if(record!==runInspector||!runInspectorScopeMatches(record))return;
 record.deferred=false;globalThis.CSS?.highlights?.delete('audit-content');
 const dialog=record.dialog,active=document.activeElement,hadFocus=dialog.contains(active),focusId=hadFocus?active.id:null;
 const selection=focusId==='audit-query'?[active.selectionStart,active.selectionEnd,active.selectionDirection]:null;
 const reading=captureRunInspectorReading(record);
 const reviewReading=typeof captureRunReviewReading==='function'?captureRunReviewReading(dialog):null;
 dialog.innerHTML=`<div class="dialog-head">
   <h2 id="run-inspector-title">${record.standalone?'完整运行记录':'第 '+record.turn+' 轮运行记录'}</h2>
   <button type="button" class="icon-button" id="run-inspector-close" data-close aria-label="关闭">${icon('close')}</button>
  </div>
  ${inspectorNavigation(record.detail)}
  <div id="run-inspector-note" hidden></div>
  <div class="chat-run-inspector-body" id="run-inspector-body" tabindex="-1">
   ${inspectorOverview(record)}${record.body}
  </div>
  <div class="dialog-foot">
   <button type="button" class="button secondary" id="run-inspector-refresh" data-run-inspector-refresh></button>
   ${record.detail?`<a class="button secondary" id="run-inspector-download" href="/api/runs/${encodeURIComponent(record.identity)}/download?kind=bundle&${downloadScope(record.scope.workspace)}" download>${icon('download')}${record.standalone?'下载完整记录包':'下载本轮记录包'}</a>`:''}
   <button type="button" class="button secondary" id="run-inspector-done" data-close>关闭</button>
  </div>`;
 dialog.dataset.readingKey=runInspectorReadingKey(record);
 paintInspectorStatus(record);
 if(typeof syncRunReviewCopies==='function')syncRunReviewCopies(dialog);
 prepareRunInspectorReading(dialog);
 if(record.detail){
  dialog.querySelector('#audit-query').value=record.audit.query;
  updateInspectorEvents(record);restoreInspectorBack(record);
 }
 if(typeof restoreRunReviewReading==='function')restoreRunReviewReading(dialog,reviewReading);
 restoreRunInspectorReading(dialog,reading);
 updateInspectorNavigation(dialog);
 if(hadFocus){
  const prior=reading&&focusId?document.getElementById(focusId):null;
  const target=prior&&dialog.contains(prior)&&prior.getClientRects().length?prior:dialog.querySelector('#run-inspector-refresh');
  target.focus({preventScroll:true});
  if(selection&&prior===target)target.setSelectionRange(...selection);
 }
}
async function readRunInspector(record=runInspector){
 if(!record||!runInspectorCurrent(record)||record.loading)return;
 record.loading=true;record.error=null;paintInspectorStatus(record);
 try{
  const detail=await api('/api/runs/'+encodeURIComponent(record.identity),undefined,15000,true,{workspace:record.scope.workspace,payload:undefined});
  if(!runInspectorCurrent(record))return;
  if(detail?.run?.run_id!==record.identity)throw Error('返回的运行记录不匹配，请重新读取');
  const body=inspectorSections(detail);
  record.detail=detail;record.body=body;record.readAt=Date.now()/1000;taskChatUI.inspected=detail;
 }catch(error){
  if(!runInspectorCurrent(record))return;
  record.error=error.message||'暂时无法读取运行记录';
  if([401,403,404].includes(error.status)){
   releaseRunReviewCopy(record);
   record.detail=null;record.body='';record.readAt=null;taskChatUI.inspected=null;
   record.audit={query:'',earliest:false};
  }
 }finally{
  record.loading=false;
  if(runInspectorCurrent(record)){
   if(record.detail&&record.audit.composing){record.deferred=true;paintInspectorStatus(record);}
   else if(record.error&&record.detail)paintInspectorStatus(record);
   else{
    renderRunInspector(record);
    if(record.detail&&record.destination){
     const target=record.destination;record.destination=null;
     if(target==='audit')positionInspectorControl(record.dialog.querySelector('#audit-query'));
     else jumpInspectorEvent(record,target);
    }
   }
  }
 }
}
async function openRunInspector(identity,trigger){
 const standalone=!!trigger?.closest?.('#run-detail.runtime-detail');
 const turn=state.detail?.conversation?.turns?.find(item=>item.run_id===identity);
 if(standalone?state.detail?.run?.run_id!==identity:!turn)return;
 if(runInspector&&runInspectorCurrent(runInspector)&&runInspector.identity===identity){if(!runInspector.loading)return readRunInspector(runInspector);return;}
 const returnTo=typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(trigger)||(runInspector&&runInspectorScopeMatches(runInspector)?runInspector.returnTo:null):null;
 const seq=trigger?.dataset?.runEvent;
 const record={identity,scope:runInspectorScope(),audit:{query:'',earliest:false},standalone,
  destination:standalone?(/^\d+$/.test(seq)?seq:'audit'):null,
  turn:turn?.number,goal:standalone?state.detail.run.task.goal:turn.content,
  dialog:runInspectorDialog(),loading:false,error:null,detail:null,body:'',readAt:null,returnTo};
 releaseRunReviewCopy(runInspector);runInspector=record;taskChatUI.inspected=null;
 renderRunInspector(record);if(!record.dialog.open)record.dialog.showModal();return readRunInspector(record);
}
document.addEventListener('click',event=>{const jump=event.target.closest('[data-run-inspector-jump]');if(jump)jumpRunInspector(jump.dataset.runInspectorJump);if(event.target.closest('[data-run-inspector-refresh]'))void readRunInspector();});
window.addEventListener('pagehide',closeRunInspector);
