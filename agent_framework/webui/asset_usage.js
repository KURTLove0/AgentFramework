'use strict';

// A result points to one run. Its source evidence can span several phases
// and categories, so the category totals must never be added together.
const finishAssetUsageNavigation=(()=>{
 const labels={all:'全部',citation:'明确引用',context:'任务上下文',tool:'工具返回',history:'历史带入'};
 const reasons={
  citation:'交付结果中有这版资料的引用记录。',
  context:'任务的上下文清单选入了这版资料。',
  tool:'核验通过的知识搜索或读取结果中包含这版资料。',
  history:'本轮使用的历史消息或引用片段关联了这版资料。'
 };
 const phases={plan:'规划',decide:'决策',compose:'生成回复',execute:'执行',skill_activate:'启用技能',skill_resources:'读取技能资源'};
 const pageSize=8;
 let current=null;

 function active(r){
  return r&&r===current&&r.dialog.open&&r.scope===runTextScope()&&r.hash===location.hash&&
   r.route===state.routeVersion&&state.view==='library';
 }
 function close(r,restore=false){
  if(!r||r!==current)return;
  current=null;
  r.pending?.controller.abort();
  if(r.dialog.open)r.dialog.close();
  r.dialog.remove();
  if(!restore||r.scope!==runTextScope()||r.route!==state.routeVersion||r.hash!==location.hash||$('dialog[open]'))return;
  const entry=document.getElementById(assetControlId(r.ref,'usage'));
  const target=[entry,document.getElementById(assetControlId(r.ref,'actions')),document.getElementById('library-asset-'+r.ref),$('#hub-query')]
   .find(el=>el?.checkVisibility()&&!el.disabled);
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 function mount(r){
  const dialog=r.dialog=document.createElement('dialog');
  dialog.id='asset-usage-dialog';dialog.className='structured-dialog';
  dialog.setAttribute('aria-labelledby','asset-usage-title');
  dialog.setAttribute('aria-describedby','asset-usage-name');
  dialog.innerHTML=`<section class="structured-dialog-form">
   <header class="dialog-head">
    <div>
     <div class="usage-heading"><h2 id="asset-usage-title">资料使用位置</h2><span id="asset-usage-version"></span></div>
     <p id="asset-usage-name"></p>
    </div>
    <button type="button" class="icon-button" aria-label="关闭使用位置" data-close>${icon('close')}</button>
   </header>
   <form id="asset-usage-filter" role="search" aria-label="查找本人的资料使用记录">
    <input id="asset-usage-query" type="search" autocomplete="off" maxlength="200" aria-label="搜索任务、要求、编号或智能体" placeholder="搜索任务、要求、编号或智能体" autofocus>
    <select id="asset-usage-visibility" aria-label="归档范围" data-no-picker>
     <option value="all">全部任务</option><option value="active">未归档</option><option value="archived">已归档</option>
    </select>
    <button type="submit" class="button primary" id="asset-usage-apply">搜索</button>
    <button type="button" class="text-button" id="asset-usage-clear">重置</button>
   </form>
   <div id="asset-usage-types" role="group" aria-label="按使用方式筛选">
    ${Object.entries(labels).map(([key,label])=>`<button type="button" data-usage-kind="${key}" aria-pressed="false" title="${reasons[key]||'按运行去重'}">${label}<span></span></button>`).join('')}
   </div>
   <div class="usage-summary">
    <span id="asset-usage-count" role="status" aria-live="polite"></span>
    <span id="asset-usage-hint">同一次运行可有多种使用方式</span>
   </div>
   <div id="asset-usage-error" role="alert" hidden>
    <span></span><button type="button" class="button secondary" id="asset-usage-retry">重试读取</button>
   </div>
   <div id="asset-usage-results" class="dialog-body" role="region" aria-label="当前工作空间的使用记录">
    <p id="asset-usage-unverified" hidden></p>
    <ol id="asset-usage-list" class="task-relation-list"></ol>
    <div id="asset-usage-empty" hidden>
     <p></p><button class="text-button" type="button" data-usage-reset>清除筛选</button>
    </div>
   </div>
   <footer class="dialog-foot">
    <button id="asset-usage-refresh" type="button" class="button secondary">刷新记录</button>
    <div role="group" aria-label="使用位置翻页">
     <button id="asset-usage-prev" type="button" class="icon-button" aria-label="上一页" title="上一页">${icon('arrow')}</button>
     <span id="asset-usage-page"></span>
     <button id="asset-usage-next" type="button" class="icon-button" aria-label="下一页" title="下一页">${icon('arrow')}</button>
    </div>
    <button id="asset-usage-close" type="button" class="button secondary" data-close>关闭</button>
   </footer>
  </section>`;
  document.body.append(dialog);
  const get=r.get=id=>dialog.querySelector('#asset-usage-'+id);
  r.input=get('query');r.body=get('results');
  dialog.addEventListener('close',()=>close(r,true));
  dialog.addEventListener('submit',event=>{
   event.preventDefault();
   if(!state.composing)filter(r);
  });
  dialog.addEventListener('input',event=>{
   if(event.target===r.input)controls(r);
  });
  dialog.addEventListener('change',event=>{
   if(event.target===get('visibility'))filter(r);
  });
  dialog.addEventListener('keydown',event=>{
   if(event.target!==r.input||event.isComposing||state.composing||event.keyCode===229)return;
   if(event.key==='ArrowDown'&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.shiftKey){
    const first=$('[data-usage-open]',r.body);
    if(first){event.preventDefault();first.focus();}
   }
  });
  dialog.addEventListener('click',event=>{
   const link=event.target.closest('[data-usage-open]');
   if(link){
    if(event.button||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();visit(r,link);return;
   }
   const button=event.target.closest('button');
   if(!active(r)||!button||button.disabled||button.getAttribute('aria-disabled')==='true')return;
   if(button.hasAttribute('data-usage-kind'))return filter(r,button.dataset.usageKind);
   if(button===get('clear')||button.hasAttribute('data-usage-reset')){
    r.input.value='';get('visibility').value='all';r.input.focus();
    return filter(r,'all');
   }
   if(button===get('retry')&&r.failed)return read(r,r.failed);
   if(button===get('refresh'))return read(r,r.applied||r.failed||r.filters);
   if(button===get('prev')||button===get('next')){
    const page=r.data.page+(button===get('prev')?-1:1);
    return read(r,{...r.applied,page});
   }
  });
 }
 function visit(r,link){
  if(!active(r))return;
  const row=r.data?.items.find(item=>item.run_id===link.closest('li').dataset.usageRun);
  if(!row)return;
  saveLibraryNavigation();
  rememberTaskLookup(r,open,{ref:r.ref,filters:r.applied,draft:r.input.value,reading:reading(r),run:row.run_id});
  close(r);
  if(row.conversation)openRunTurn(row.task_id,row.number,'assistant','');
  else navigate('runs',row.run_id);
 }
 function rowHTML(row,query){
  const link='#/runs/'+encodeURIComponent(row.conversation?row.task_id:row.run_id)+(row.conversation?'/turn/'+row.number+'/assistant':'');
  const title=row.title||row.goal||row.task_id;
  const agent=row.agent_name||'未记录智能体';
  const actions=row.kinds.map(key=>labels[key]).join(' · ');
  const info=row.kinds.map(key=>key==='citation'?`交付结果中有 ${row.citation_count} 条这版资料的引用记录。`:reasons[key]).join('');
  const matches=text=>text&&taskSearchOffsets(text,query,1).hits.length;
  const match=query&&!matches(title)&&!matches(agent)&&[
   ['本轮要求',row.goal],['首轮要求',row.initial_goal],['运行编号',row.run_id],['任务编号',row.task_id]
  ].find(([,text])=>matches(text));
  const steps=row.phases.map(key=>Object.hasOwn(phases,key)?phases[key]:key).join('、');
  return `<li class="task-relation-card" data-usage-run="${esc(row.run_id)}">
    <div class="task-relation-heading">
     <a data-usage-open href="${esc(link)}" title="${esc(title)}" aria-label="打开${row.conversation?'第 '+row.number+' 轮':'运行'} · ${esc(title)}">${relationPreview(title,query,78)}</a>
     <span class="task-relation-state">${row.archived?'<span>已归档</span>':''}${statusPill(row.status)}</span>
    </div>
    <div class="usage-kinds">${row.conversation?`<span>第 ${row.number} 轮</span>`:'<span>独立运行</span>'}<span>${esc(actions)}</span></div>
    ${match?`<div class="relation-match">${match[0]} · ${relationPreview(match[1],query)}</div>`:''}
    <details>
     <summary><span class="task-relation-meta"><span class="relation-agent">${relationPreview(agent,query,36)}</span><time>${time(row.created_at,true)}</time></span>
      <span class="relation-toggle">使用依据 ${icon('chevron')}</span>
     </summary>
     <dl>
      <dt>记录说明</dt><dd>${esc(info)}</dd>
      ${steps?`<dt>相关阶段</dt><dd>${esc(steps)}</dd>`:''}
      <dt>任务名称</dt><dd>${esc(title)}</dd>
      ${row.initial_goal?`<dt>首轮要求</dt><dd>${esc(row.initial_goal)}</dd>`:''}
      <dt>本轮要求</dt><dd class="relation-goal" tabindex="0">${esc(row.goal||'未记录')}</dd>
      <dt>智能体</dt><dd>${esc(agent)}</dd>
      <dt>运行编号</dt><dd class="relation-id">${esc(row.run_id)}</dd>
      ${row.task_id!==row.run_id?`<dt>任务编号</dt><dd class="relation-id">${esc(row.task_id)}</dd>`:''}
     </dl>
    </details>
   </li>`;
 }
 function sameFilters(a,b){
  return !!a&&!!b&&a.q===b.q&&a.visibility===b.visibility&&a.kind===b.kind;
 }
 function filter(r,kind=r.filters.kind){
  if(!active(r)||!Object.hasOwn(labels,kind))return;
  return read(r,{q:r.input.value.trim(),kind,visibility:r.get('visibility').value,page:1});
 }
 function title(r,asset){
  const name=r.get('name');
  name.textContent=name.title=asset?.title||'';
  r.get('version').textContent=asset?'v'+asset.version+' · '+(assetStatuses[asset.status]||asset.status):'';
 }
 function reading(r){
  const expanded=$$('details[open]',r.body).map(d=>{
   const field=$('.relation-goal',d);
   return {run:d.closest('li').dataset.usageRun,top:field.scrollTop};
  });
  return {top:r.body.scrollTop,expanded};
 }
 function showRows(r,saved){
  const list=r.get('list'),items=r.data?.items||[];
  const markup=items.map(row=>rowHTML(row,r.applied.q)).join('');
  // Keeping untouched rows in the DOM preserves an active text selection.
  if(r.markup!==markup){list.innerHTML=markup;r.markup=markup;}
  if(!saved){
   for(const item of $$('details[open]',list))item.open=false;
  }else{
   for(const item of list.children){
    const entry=saved.expanded.find(e=>e.run===item.dataset.usageRun);
    if(!entry)continue;
    $('details',item).open=true;$('.relation-goal',item).scrollTop=entry.top;
   }
  }
 }
 function controls(r){
  const {get,data,pending,failed,filters}=r;
  const dirty=r.input.value.trim()!==filters.q,busy=!!pending;
  const filtered=!!filters.q||filters.visibility!=='all'||filters.kind!=='all';
  const canPage=data&&!busy&&!dirty;
  get('results').setAttribute('aria-busy',String(busy));
  get('refresh').setAttribute('aria-disabled',String(busy));
  get('apply').setAttribute('aria-disabled',String(busy&&!dirty));
  get('prev').disabled=!canPage||data.page<=1;
  get('next').disabled=!canPage||data.page>=data.pages;
  get('page').textContent=data?data.page+' / '+data.pages:'—';
  get('error').hidden=!failed;
  $('span',get('error')).textContent=failed?r.error+(data?' 下方保留上次读取的结果。':''):'';
  const empty=get('empty');
  empty.hidden=!data||!!data.items.length||busy||!!failed;
  if(!empty.hidden){
   $('p',empty).textContent=filtered?'没有符合这些条件的使用记录。':'在当前工作空间的本人任务中，还没有查到这版资料的使用依据。';
   $('button',empty).hidden=!filtered;
  }
  const skipped=get('unverified');
  skipped.hidden=!data?.unverified_count;
  skipped.textContent=skipped.hidden?'':data.unverified_count+' 次运行中有无法核对的依据。这里只列出已核实的部分。';
  for(const button of $$('[data-usage-kind]',r.dialog)){
   const key=button.dataset.usageKind;
   button.setAttribute('aria-pressed',String(key===filters.kind));
   const count=data?String(data.counts[key]):'';
   if($('span',button).textContent!==count)$('span',button).textContent=count;
  }
  const text=busy?'正在读取使用位置…':data?'本人 · '+data.task_count+' 个任务 · '+data.total+' 次运行':failed?'使用记录未读取':'';
  if(get('count').textContent!==text)get('count').textContent=text;
  get('hint').textContent=dirty?'输入已更改，点击搜索后生效':'同一次运行可有多种使用方式';
 }
 function verify(r,data){
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(x);
  const {kind,page}=r.filters;
  const record=row=>row&&id(row.run_id)&&id(row.task_id)&&typeof row.conversation==='boolean'&&
   count(row.number)&&row.number>0&&typeof row.title==='string'&&typeof row.goal==='string'&&
   (row.initial_goal===undefined||typeof row.initial_goal==='string')&&typeof row.agent_name==='string'&&
   typeof row.archived==='boolean'&&typeof row.status==='string'&&Number.isFinite(row.created_at)&&
   Array.isArray(row.kinds)&&row.kinds.length&&row.kinds.every(k=>typeof k==='string'&&k!=='all'&&Object.hasOwn(labels,k))&&
   (kind==='all'||row.kinds.includes(kind))&&count(row.citation_count)&&row.kinds.includes('citation')===(row.citation_count>0)&&
   Array.isArray(row.phases)&&row.phases.every(k=>typeof k==='string'&&Object.hasOwn(phases,k));
  if(data?.asset?.ref!==r.ref||!id(data.asset.id)||data.asset.id+'@'+data.asset.version!==r.ref||
     !count(data.asset.version)||typeof data.asset.title!=='string'||!count(data.unverified_count)||
     !count(data.total)||!count(data.task_count)||!count(data.page)||data.page<1||
     data.limit!==pageSize||data.pages!==Math.max(1,Math.ceil(data.total/pageSize))||data.page!==Math.min(page,data.pages)||
     !Object.keys(labels).every(key=>count(data.counts?.[key])&&data.counts[key]<=data.counts.all)||
     data.total!==data.counts[kind]||data.task_count>data.total||!!data.task_count!==!!data.total||
     !Array.isArray(data.items)||data.items.length!==Math.min(pageSize,data.total-(data.page-1)*pageSize)||
     !data.items.every(record)||new Set(data.items.map(item=>item.run_id)).size!==data.items.length)
   throw Object.assign(Error('返回的记录与所选资料或页码不符，请重新读取。'),{invalid:true});
 }
 async function read(r,filters){
  if(!active(r)||sameFilters(r.pending?.filters,filters)&&r.pending.filters.page===filters.page)return;
  const {get}=r;
  r.pending?.controller.abort();
  const request=r.pending={controller:new AbortController(),filters};
  const valid=()=>active(r)&&r.pending===request;
  const compatible=sameFilters(r.applied,filters);
  const paging=compatible&&r.data.page!==filters.page;
  if(r.back&&(!sameFilters(r.back.filters,filters)||r.back.filters.page!==filters.page))r.back=null;
  r.filters=filters;r.failed=null;r.error='';
  if(!compatible){
   r.applied=r.data=null;showRows(r);
  }
  controls(r);
  const params=new URLSearchParams({...filters,limit:pageSize});
  try{
   const data=await api('/api/knowledge/assets/'+encodeURIComponent(r.ref)+'/usage?'+params,undefined,15000,true,
    {workspace:r.workspace,requireSession:true,signal:request.controller.signal});
   if(!valid())return;
   verify(r,data);
   const back=r.back,keep=compatible&&r.data?.page===data.page;
   const saved=back?.reading||(keep?reading(r):null);
   const focus=document.activeElement,focused=focus?.closest('[data-usage-run]')?.dataset.usageRun;
   r.data=data;r.applied=r.filters={...filters,page:data.page};r.back=null;
   title(r,data.asset);showRows(r,saved);
   r.pending=null;controls(r);
   r.body.scrollTop=saved?.top||0;
   const run=back?.run||focused;
   const restored=run&&$$('[data-usage-run]',r.body).find(item=>item.dataset.usageRun===run);
   if(paging&&data.items.length&&[document.body,r.dialog,get('prev'),get('next'),get('retry')].includes(focus)){
    $('[data-usage-open]',r.body).focus({preventScroll:true});
   }else if(restored&&(back?focus===r.input&&!r.edited:!focus.isConnected)){
    $(focus?.tagName==='SUMMARY'?'summary':'[data-usage-open]',restored)?.focus({preventScroll:true});
   }else if((back&&!restored&&focus===r.input&&!r.edited)||!focus?.isConnected||focus?.disabled||focus===document.body){
    r.input.focus({preventScroll:true});
   }
  }catch(error){
   if(!valid())return;
   if(error.invalid||[401,403,404,410].includes(error.status)){
    r.data=r.applied=r.back=null;
    showRows(r);title(r,null);
   }
   r.failed=filters;r.error=error.name==='TimeoutError'?'读取超时，请稍后重试。':
    error.name==='TypeError'?'无法连接本地服务，请检查连接。':error.message||'读取未完成。';
  }finally{
   if(valid()){
    r.pending=null;controls(r);
    if(r.failed&&document.activeElement===document.body)get('retry').focus({preventScroll:true});
   }
  }
 }
 function open(opener,back=null){
  if(current||state.view!=='library'||$('dialog[open]'))return;
  const ref=back?.ref||opener.dataset.assetUsage;
  if(!ref)return;
  const filters=back?.filters||{q:'',kind:'all',visibility:'all',page:1};
  const r=current={ref,opener,back,filters,hash:location.hash,scope:runTextScope(),workspace:state.workspaceId,route:state.routeVersion};
  mount(r);
  title(r,libraryAssets().find(item=>item.ref===ref));
  r.input.value=back?.draft??filters.q;
  r.get('visibility').value=filters.visibility;
  r.input.addEventListener('input',()=>{r.edited=true;});
  r.dialog.showModal();r.input.focus();
  void read(r,filters);
 }
 document.addEventListener('click',event=>{
  const button=event.target.closest('[data-asset-usage]');
  if(button&&!button.disabled)open(button);
 });
 function finish(){
  if(current&&!active(current))close(current);
 }
 window.addEventListener('hashchange',finish);
 window.addEventListener('pagehide',()=>close(current));
 return finish;
})();
