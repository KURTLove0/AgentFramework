'use strict';
let taskRelations=null;
const relationVisibility={all:'全部',active:'未归档',archived:'已归档'};
function taskRelationsScope(){return JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal,state.selected,state.detail?.conversation?.id,state.routeVersion]);}
function taskRelationsCurrent(r){return r===taskRelations&&r.scope===taskRelationsScope()&&r.dialog.open;}
function closeTaskRelations({restore=false}={}){
 const r=taskRelations;if(!r)return;
 taskRelations=null;
 if(r.dialog.open)r.dialog.close();
 r.dialog.innerHTML='';
 if(restore&&typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(r.returnTo,r.dialog);
}
function taskRelationsMenuButton(c){
 return `<button type="button" class="button secondary" id="task-relations-open" data-task-relations="${esc(c.id)}" aria-haspopup="dialog">${icon('flow')}关联任务</button>`;
}
function taskRelationsDialog(){
 let d=document.getElementById('task-relations-dialog');if(d)return d;
 d=document.createElement('dialog');d.id='task-relations-dialog';d.className='structured-dialog';
 d.setAttribute('aria-labelledby','task-relations-title');d.setAttribute('aria-describedby','task-relations-current');
 d.addEventListener('close',()=>{if(!d.open&&taskRelations?.dialog===d)closeTaskRelations({restore:true});});
 d.addEventListener('submit',e=>{
  e.preventDefault();
  if(!state.composing)void readTaskRelations('filter');
 });
 d.addEventListener('input',e=>{
  if(e.target.id==='task-relations-query'&&!e.isComposing)paintTaskRelations(taskRelations);
 });
 d.addEventListener('compositionend',()=>paintTaskRelations(taskRelations));
 d.addEventListener('change',e=>{if(e.target.id==='task-relations-visibility')void readTaskRelations('filter');});
 d.addEventListener('keydown',e=>{
  if(e.target.id!=='task-relations-query'||e.isComposing||state.composing||e.keyCode===229)return;
  if(e.key==='ArrowDown'&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){
   const first=$('#task-relations-list a');
   if(first){e.preventDefault();first.focus();}
  }
  if(e.key==='Escape'&&(e.target.value||taskRelations.data?.query||taskRelations.request?.query)){
   e.preventDefault();e.target.value='';void readTaskRelations('filter');
  }
 });
 document.body.append(d);return d;
}
function mountTaskRelations(r){
 r.dialog.innerHTML=`<section class="structured-dialog-form">
  <div class="dialog-head">
   <div><h2 id="task-relations-title">关联任务</h2><p id="task-relations-current"></p></div>
   <button type="button" class="icon-button" id="task-relations-dismiss" data-close aria-label="关闭关联任务">${icon('close')}</button>
  </div>
  <form id="task-relations-filter" role="search" aria-label="查找基于此任务新建的任务">
   <input type="search" id="task-relations-query" maxlength="120" placeholder="搜索名称、目标、编号或智能体" aria-label="搜索基于此任务新建的任务" aria-describedby="task-relations-count" autocomplete="off" autofocus>
   <select id="task-relations-visibility" aria-label="归档状态" data-no-picker>
    ${Object.entries(relationVisibility).map(([value,text])=>`<option value="${value}">${text}</option>`).join('')}
   </select>
   <button type="submit" class="button primary" id="task-relations-apply">搜索</button>
   <button type="button" class="text-button" id="task-relations-clear" data-task-relations-clear>重置</button>
  </form>
  <div class="task-relation-context">
   <div id="task-relations-count" role="status" aria-atomic="true"></div>
   <time id="task-relations-time"></time>
  </div>
  <div class="dialog-body" role="region" aria-label="关联任务列表">
   <section id="task-relations-source" aria-label="来源任务" hidden></section>
   <section id="task-relations-children" aria-labelledby="task-relations-subtitle" hidden>
    <h3 id="task-relations-subtitle">基于此任务新建</h3>
    <ol id="task-relations-list" class="task-relation-list"></ol>
    <div id="task-relations-empty" hidden><p></p><button type="button" class="text-button" data-task-relations-clear>查看全部</button></div>
   </section>
  </div>
  <div id="task-relations-note" role="region" aria-label="读取问题" tabindex="0" hidden>
   <p role="alert"></p>
  </div>
  <div class="dialog-foot">
   <button id="task-relations-refresh" type="button" class="button secondary" data-task-relations-read="refresh">刷新关联</button>
   <button id="task-relations-restart" type="button" class="button secondary" data-task-relations-read="refresh" hidden>从最新结果重读</button>
   <button id="task-relations-more" type="button" class="button secondary" data-task-relations-read="more" hidden>加载更多关联</button>
   <button id="task-relations-close" type="button" class="button secondary" data-close>关闭</button>
  </div>
 </section>`;
 r.input=$('#task-relations-query');r.visibility=$('#task-relations-visibility');
 r.body=$('.dialog-body',r.dialog);
 const current=$('#task-relations-current');
 current.textContent=current.title='当前任务 · '+taskNameDisplay().replace(/\s+/g,' ');
}
function relationPreview(text,query,length=64){
 const match=query&&taskSearchOffsets(text,query,1).hits[0];
 if(!match){
  const chars=Array.from(text.trim().replace(/\s+/g,' ').slice(0,2*length+2));
  return esc(chars.slice(0,length).join(''))+(chars.length>length?'…':'');
 }
 const left=Array.from(text.slice(Math.max(0,match.start-48),match.start)).slice(-20).join('');
 const right=Array.from(text.slice(match.end,match.end+88)).slice(0,40).join('');
 return (match.start>left.length?'…':'')+esc(left)+'<mark>'+esc(text.slice(match.start,match.end))+'</mark>'+esc(right)+(match.end+right.length<text.length?'…':'');
}
function taskRelationCard(task,query,turn){
 const source=!!turn,key=source?'source':task.id;
 const href='#/runs/'+encodeURIComponent(task.id)+(turn>1?'/turn/'+turn+'/user':'');
 const agent=task.agent.name||'原智能体',version=task.agent.revision?' · v'+task.agent.revision:'';
 const matchGoal=query&&task.title!==task.goal&&taskSearchOffsets(task.goal,query,1).hits.length;
 const matchId=query&&taskSearchOffsets(task.id,query,1).hits.length;
 return `<li class="task-relation-card" data-relation-id="${esc(task.id)}">
  <div class="task-relation-heading">
   <a id="task-relation-${key}" href="${href}">${relationPreview(task.title,query)}</a>
   <span class="task-relation-state">${statusPill(task.status)}${task.archived?'<span>已归档</span>':''}</span>
  </div>
  ${matchGoal?`<div class="relation-match">目标 · ${relationPreview(task.goal,query)}</div>`:''}
  ${matchId?`<div class="relation-match">编号 · ${relationPreview(task.id,query)}</div>`:''}
  <details>
   <summary id="task-relation-expand-${key}" aria-describedby="task-relation-${key}">
    <span class="task-relation-meta">
     ${source?`<span>源自第 ${turn} 轮</span>`:task.source_turn>1?`<span>基于第 ${task.source_turn} 轮</span>`:''}
     <span class="relation-agent">${relationPreview(agent,query,32)}${version}</span>
     <time>创建于 ${time(task.created_at)}</time>
    </span>
    <span class="relation-toggle">任务信息 ${icon('chevron')}</span>
   </summary>
   <dl>
    ${task.title!==task.goal?`<dt>名称</dt><dd>${esc(task.title)}</dd>`:''}
    <dt>原始目标</dt><dd tabindex="0" class="relation-goal" aria-label="原始目标" id="task-relation-goal-${key}">${esc(task.goal)}</dd>
    <dt>执行智能体</dt><dd>${esc(agent+version)}</dd>
    <dt>任务编号</dt><dd class="relation-id">${esc(task.id)}</dd>
    <dt>最后更新</dt><dd>${time(task.updated_at,true)}</dd>
   </dl>
  </details>
 </li>`;
}
function relationFilters(r){
 return {query:r.input.value.trim(),visibility:r.visibility.value};
}
function sameRelationFilters(a,b){return a?.query===b?.query&&a?.visibility===b?.visibility;}
function relationScopeText(filters){
 const parts=[];
 if(filters.query)parts.push('“'+filters.query+'”');
 if(filters.visibility!=='all')parts.push(relationVisibility[filters.visibility]);
 return parts.join(' · ');
}
function paintTaskRelations(r){
 if(!r||!taskRelationsCurrent(r))return;
 const {data,request,failed,error}=r,filters=relationFilters(r);
 const changed=!sameRelationFilters(filters,request||data||{query:'',visibility:'all'});
 const more=$('#task-relations-more'),refresh=$('#task-relations-refresh'),restart=$('#task-relations-restart');
 const note=$('#task-relations-note'),pendingMore=request?.mode==='more';
 const parts=[];
 if(request)parts.push(pendingMore?'正在加载更多关联…':request.mode==='filter'?'正在搜索…':'正在读取关联任务…');
 if(data){
  const scope=relationScopeText(data);
  const progress=data.items.length+' / '+data.total+' 项';
  parts.push(scope?'匹配 '+progress:data.total?'已显示 '+progress:'暂无新建的关联任务');
  if(data.new_count)parts.push('新增 '+data.new_count+' 项，刷新后查看');
  if(scope){
   const chars=Array.from(data.query);
   parts.push(chars.length>16?relationScopeText({...data,query:chars.slice(0,8).join('')+'…'+chars.slice(-4).join('')}):scope);
  }
 }
 if(changed)parts.unshift('输入尚未应用');
 if(data?.legacy)parts.push('当前服务仅支持浏览，重启本地服务后可筛选');
 const count=$('#task-relations-count');
 count.title=data?relationScopeText(data):'';
 const content=parts.join(' · ');
 if(count.textContent!==content){count.textContent=content;count.scrollTop=0;}
 $('#task-relations-time').textContent=data&&!data.legacy?(data.items.length>data.limit?'最新一页读取于 ':'读取于 ')+time(data.captured_at):'';
 r.body.setAttribute('aria-busy',String(!!request));
 const apply=$('#task-relations-apply');
 const form=$('#task-relations-filter');
 if(data?.legacy&&form.contains(document.activeElement))refresh.focus({preventScroll:true});
 form.hidden=!!data?.legacy;
 count.tabIndex=count.scrollHeight>count.clientHeight?0:-1;
 apply.setAttribute('aria-disabled',String(!!request&&!changed));
 apply.setAttribute('aria-busy',String(request?.mode==='filter'&&!changed));
 const clear=$('#task-relations-clear');
 clear.disabled=!(r.input.value||filters.visibility!=='all'||relationScopeText(request||data||filters));
 note.hidden=!error;
 if(error){
  const message=$('[role="alert"]',note);
  const scope=relationScopeText(failed);
  const text=(failed.mode==='filter'&&scope?'未能搜索'+scope+'。':'')+error+(data?' 仍显示上次读取的结果。':'');
  if(text!==message.textContent){message.textContent=text;note.scrollTop=0;}
 }else $('[role="alert"]',note).textContent='';
 restart.hidden=!error||failed.mode!=='more';
 refresh.dataset.taskRelationsRead=error?'retry':'refresh';
 const reading=request?.mode==='refresh'||!!request?.retry;
 refresh.textContent=error?(failed.mode==='more'?'重试加载':failed.mode==='filter'?'重试搜索':'重试读取'):reading?'正在读取…':'刷新关联';
 refresh.setAttribute('aria-disabled',String(!!request));
 refresh.setAttribute('aria-busy',String(reading));
 more.hidden=!data?.next_cursor||!!error||!!request?.retry;
 more.textContent=pendingMore?'正在加载…':'加载更多关联';
 more.setAttribute('aria-disabled',String(!!request));
 more.setAttribute('aria-busy',String(!!pendingMore));
}
// Capture on response, so navigation while a read is pending takes precedence.
function captureRelationReading(body){
 const focus=document.activeElement,selection=document.getSelection(),bounds=body.getBoundingClientRect();
 const visible=el=>{
  const rect=el.getBoundingClientRect();
  return rect.bottom>bounds.top&&rect.top<bounds.bottom;
 };
 const anchor=body.contains(focus)&&focus.id&&visible(focus)?focus:
  [...body.querySelectorAll('a,summary,details[open] .relation-goal')].find(visible);
 const fields=[...body.querySelectorAll('details[open] .relation-goal')].map(el=>{
  const selected=!selection.isCollapsed&&selection.anchorNode===el.firstChild&&selection.focusNode===el.firstChild;
  return {el,top:el.scrollTop,range:selected?[selection.anchorOffset,selection.focusOffset]:null};
 });
 return {focus:body.contains(focus)?focus:null,top:body.scrollTop,fields,anchor,offset:anchor?.getBoundingClientRect().top-bounds.top};
}
function restoreRelationReading(r,saved,reset){
 const {body}=r;
 const replacement=el=>{
  if(!el?.id)return null;
  const current=document.getElementById(el.id);
  if(current&&body.contains(current)&&current.closest('li')?.dataset.relationId===el.closest('li')?.dataset.relationId)return current;
 };
 for(const {el,top,range} of saved.fields){
  const field=replacement(el);
  if(!field||field===el||el.textContent!==field.textContent)continue;
  field.closest('details').open=true;
  if(range&&field.firstChild)document.getSelection().setBaseAndExtent(field.firstChild,range[0],field.firstChild,range[1]);
  field.scrollTop=top;
 }
 if(saved.focus&&(!saved.focus.isConnected||!saved.focus.getClientRects().length)){
  const target=replacement(saved.focus);
  const fallback=r.data?.legacy?$('#task-relations-refresh'):r.input;
  (target?.getClientRects().length?target:fallback).focus({preventScroll:true});
 }
 if(reset&&!saved.focus){
  body.scrollTop=r.data&&relationScopeText(r.data)?$('#task-relations-children').offsetTop-$('#task-relations-source').offsetTop:0;
 }else{
  const anchor=replacement(saved.anchor);
  body.scrollTop=saved.top;
  if(anchor?.getClientRects().length&&saved.top)body.scrollTop+=anchor.getBoundingClientRect().top-body.getBoundingClientRect().top-saved.offset;
 }
}
function updateTaskRelations(r,previous,mode){
 const {data,body}=r,source=$('#task-relations-source'),children=$('#task-relations-children'),list=$('#task-relations-list');
 const saved=captureRelationReading(body);
 source.hidden=children.hidden=!data;
 if(!data){
  source.replaceChildren();list.replaceChildren();$('#task-relations-time').textContent='';
  restoreRelationReading(r,saved,true);
  return;
 }
 if(JSON.stringify(previous?.source)!==JSON.stringify(data.source)){
  const s=data.source;
  source.innerHTML=`<h3>来源任务</h3>${s.state==='available'?`<ul class="task-relation-list">${taskRelationCard(s.task,'',s.turn)}</ul>`:
   `<p>${s.state==='none'?'此任务没有记录来源。':'来源任务当前不可访问。'}</p>`}`;
 }
 // Keep previously rendered nodes in place during pagination and retries.
 if(mode==='more'){
  const append=data.items.slice(previous.items.length);
  list.insertAdjacentHTML('beforeend',append.map(t=>taskRelationCard(t,data.query)).join(''));
 }else if(previous?.query!==data.query||JSON.stringify(previous?.items)!==JSON.stringify(data.items)){
  list.innerHTML=data.items.map(t=>taskRelationCard(t,data.query)).join('');
 }
 const filtered=!!relationScopeText(data);
 const empty=$('#task-relations-empty');
 empty.hidden=!!data.items.length;
 $('p',empty).textContent=filtered?'没有匹配的任务。试试其他关键词或归档状态。':'还没有关联的新任务。可在「任务信息」中选择「基于此任务新建」。追问会留在原对话中。';
 $('button',empty).hidden=!filtered;
 restoreRelationReading(r,saved,mode==='filter'||mode==='restart'||mode==='refresh'&&previous?.new_count>0);
}
function validateTaskRelations(r,data,request){
 const more=request.mode==='more';
 const integer=n=>Number.isSafeInteger(n)&&n>=0,id=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(s),text=s=>typeof s==='string',stamp=n=>typeof n==='number'&&Number.isFinite(n);
 const header=t=>t&&id(t.id)&&t.id!==r.task&&text(t.title)&&text(t.goal)&&text(t.status)&&stamp(t.created_at)&&stamp(t.updated_at)&&typeof t.archived==='boolean'&&t.agent&&[t.agent.id,t.agent.name].every(v=>v===null||text(v))&&(t.agent.revision===null||integer(t.agent.revision));
 if(data?.task_id!==r.task||!['none','unavailable','available'].includes(data.source?.state)||!integer(data.total)||!integer(data.new_count)||!Array.isArray(data.items)||data.items.length>50||!text(data.snapshot)||!data.snapshot||!stamp(data.captured_at)||!(data.next_cursor===null||text(data.next_cursor)&&data.next_cursor.length>0&&data.next_cursor.length<=2048))throw Error('返回的关联任务无法核对');
 // Older local processes omit both echoes and ignore filter parameters.
 if(!Object.hasOwn(data,'query')&&!Object.hasOwn(data,'visibility')){
  if(request.query||request.visibility!=='all')throw Error('当前服务仅支持浏览，重启本地服务后可筛选。');
  data={...data,query:'',visibility:'all',legacy:true};
 }
 if(!sameRelationFilters(data,request))throw Error('返回的筛选条件不一致，请重新读取');
 if(data.source.state==='available'&&(!header(data.source.task)||!id(data.source.source_run_id)||!integer(data.source.turn)||!data.source.turn))throw Error('返回的来源任务无法核对');
 if(more&&(data.snapshot!==r.data.snapshot||data.total!==r.data.total||data.next_cursor===r.data.next_cursor))throw Error('关联任务的查看范围已变化，请刷新关联');
 const seen=new Set(more?r.data.items.map(t=>t.id):[]);
 for(const task of data.items){
  if(!header(task)||!id(task.source_run_id)||!integer(task.source_turn)||!task.source_turn||seen.has(task.id))throw Error('返回的关联任务重复或无效');
  if(request.visibility!=='all'&&task.archived!==(request.visibility==='archived'))throw Error('返回的归档状态不一致，请重新读取');
  seen.add(task.id);
 }
 if(seen.size>data.total||data.next_cursor&&(!data.items.length||seen.size>=data.total)||!data.next_cursor&&seen.size!==data.total)throw Error('关联任务分页不完整，请重新读取');
 return more?{...data,items:[...r.data.items,...data.items]}:data;
}
async function readTaskRelations(mode='refresh',r=taskRelations){
 if(!r||!taskRelationsCurrent(r))return;
 const retry=mode==='retry';
 if(retry){if(!r.failed)return;mode=r.failed.mode;}
 const more=mode==='more';
 if(more&&(!r.data?.next_cursor||r.error&&!retry))return;
 const filters=retry?r.failed:mode==='filter'?relationFilters(r):r.data||{query:'',visibility:'all'};
 if(r.request&&(mode!=='filter'||sameRelationFilters(filters,r.request)))return;
 const request={mode,query:filters.query,visibility:filters.visibility,retry};
 const current=()=>taskRelationsCurrent(r)&&r.request===request;
 const params=new URLSearchParams();
 if(request.query)params.set('query',request.query);
 if(request.visibility!=='all')params.set('visibility',request.visibility);
 if(more)params.set('cursor',r.data.next_cursor);
 const previous=r.data,wasRestart=mode==='refresh'&&r.failed?.mode==='more';
 r.request=request;r.loading=true;r.error=null;r.failed=null;
 if(document.activeElement.id==='task-relations-restart')$('#task-relations-refresh').focus({preventScroll:true});
 paintTaskRelations(r);
 try{
  const path='/api/tasks/'+encodeURIComponent(r.task)+'/relations'+(params.size?'?'+params:'');
  const data=await api(path,undefined,15000,true,{workspace:r.workspace,payload:undefined});
  if(!current())return;
  const next=validateTaskRelations(r,data,request);
  r.data=next;
  updateTaskRelations(r,previous,wasRestart?'restart':mode);
 }catch(error){
  if(!current())return;
  r.error=error.name==='TimeoutError'?'读取超时，请稍后重试。':error instanceof TypeError?'无法连接本地服务，请重试。':error.message||'读取未完成';
  r.failed=request;
  if([401,403,404].includes(error.status)){
   r.data=null;r.failed={...request,mode:'refresh'};
   updateTaskRelations(r,previous,'refresh');
  }
 }finally{
  if(current()){
   const focused=document.activeElement;
   r.request=null;r.loading=false;paintTaskRelations(r);
   const moreButton=focused.id==='task-relations-more',retryButton=retry&&focused.id==='task-relations-refresh';
   if(more&&!r.error&&(moreButton||retryButton)){
    const added=$('#task-relations-list').children[previous.items.length];
    added?.querySelector('a').focus();
   }else if(moreButton&&focused.hidden)$('#task-relations-refresh').focus({preventScroll:true});
  }
 }
}
async function openTaskRelations(identity,trigger){
 const c=state.detail?.conversation;
 if(!c||identity!==c.id||taskRelations&&taskRelationsCurrent(taskRelations))return;
 closeTaskRelations();
 const r={task:c.id,scope:taskRelationsScope(),workspace:state.workspaceId,dialog:taskRelationsDialog(),
  data:null,request:null,loading:false,error:null,failed:null,
  returnTo:typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(trigger):null};
 taskRelations=r;
 mountTaskRelations(r);r.dialog.showModal();
 return readTaskRelations('refresh',r);
}
document.addEventListener('click',e=>{
 const open=e.target.closest('[data-task-relations]');
 if(open)void openTaskRelations(open.dataset.taskRelations,open);
 const read=e.target.closest('[data-task-relations-read]');
 if(read)void readTaskRelations(read.dataset.taskRelationsRead);
 const r=taskRelations;
 if(e.target.closest('[data-task-relations-clear]')&&r&&taskRelationsCurrent(r)){
  r.input.value='';r.visibility.value='all';r.input.focus();
  void readTaskRelations('filter');
 }
});
window.addEventListener('pagehide',closeTaskRelations);
window.addEventListener('hashchange',closeTaskRelations);
