'use strict';

// Personal follow-ups are independent of execution, message sends and the
// unread inbox. Nothing in this dialog dispatches a run or marks a reply read.
const taskReminders=(()=>{
 const dialog=$('#task-reminders-dialog');
 const filters={all:'全部',due:'已到期',upcoming:'未到期',completed:'已完成'};
 const field=name=>dialog.querySelector('#reminder-'+name);
 const current=r=>active===r&&dialog.open&&r.scope===runTextScope()&&r.hash===location.hash&&r.route===state.routeVersion;
 let active=null;
 const path=id=>'/api/tasks/'+encodeURIComponent(id)+'/reminder';
 const category=(r,row)=>reminderTime.category(row.reminder,now(r));
 const now=r=>Math.floor((Date.now()+r.offset)/1000);
 function entry(){
  const count=attentionState().data?.due_reminder_count;
  return `<button id="workbench-reminders" type="button" class="text-button" aria-haspopup="dialog"
   aria-label="跟进提醒${Number.isSafeInteger(count)?'，'+count+' 项已到期':''}">${icon('clock')}跟进提醒${inboxCounter(count)}</button>`;
 }
 function button(detail){
  const id=detail?.conversation?.id;
  if(!id||detail.run?.task?.principal!==state.meta?.principal)return '';
  return `<button type="button" class="button secondary" id="task-reminder-action" data-task-reminder="${esc(id)}" aria-haspopup="dialog">跟进提醒</button>`;
 }
 function syncCount(r){
  const count=r.items.filter(row=>category(r,row)==='due').length;
  const h=attentionState();
  h.reminderVersion=(h.reminderVersion||0)+1;h.reminderCount=count;
  if(state.operationStatus){
   state.operationStatus.due_reminder_count=count;
   updateNavigationStatus();
  }
  if(h.data)h.data.due_reminder_count=count;
  const opener=$('#workbench-reminders');
  if(opener){
   opener.setAttribute('aria-label','跟进提醒，'+count+' 项已到期');
   opener.innerHTML=icon('clock')+'跟进提醒'+inboxCounter(count);
  }
 }
 function clear(r){
  clearTimeout(r.timer);r.request?.abort();r.request=null;
 }
 function close(restore=true){
  const r=active;if(!r)return;
  active=null;clear(r);
  if(dialog.open)dialog.close();
  dialog.replaceChildren();
  if(!restore||r.route!==state.routeVersion||r.hash!==location.hash||r.scope!==runTextScope()||$('dialog[open]'))return;
  if(r.returnTo)return restoreTaskDialogReturn(r.returnTo,dialog);
  const target=commandFocusTarget(r.opener);
  if([document.body,$('#content'),r.opener,target].includes(document.activeElement))target?.focus({preventScroll:true});
 }
 function checkScope(){if(active&&!current(active))close(false);}
 function setStatus(message='',error=''){
  field('status').textContent=message;field('error').textContent=error;
 }
 function valid(row,id){
  const item=row?.reminder;
  return row&&typeof row.task_id==='string'&&draftCatalogIdentifier(row.task_id)&&(!id||id===row.task_id)&&
   typeof row.title==='string'&&typeof row.archived==='boolean'&&item&&Number.isSafeInteger(item.revision)&&item.revision>=0&&
   typeof item.note==='string'&&Array.from(item.note).length<=500&&
   (item.status==='none'?item.due_at===null&&!item.note:
    ['scheduled','completed'].includes(item.status)&&reminderTime.inRange(item.due_at)&&item.revision>0)&&
   (item.revision?Number.isSafeInteger(item.updated_at):item.updated_at===null);
 }
 function validCatalog(data){
  return Number.isSafeInteger(data?.now)&&data.now>=0&&Array.isArray(data.items)&&
   data.items.every(row=>valid(row)&&row.reminder.status!=='none')&&
   new Set(data.items.map(row=>row.task_id)).size===data.items.length;
 }
 function applyCatalog(r,data){
  r.offset=data.now*1000-Date.now();r.items=data.items.sort(reminderTime.compare);r.ready=true;
  syncCount(r);
 }
 function request(r,url,data,accept,fail){
  clear(r);
  const key=r.request=new AbortController();
  const live=()=>current(r)&&r.request===key;
  const context={workspace:r.workspace,signal:key.signal,requireSession:true,
   payload:data===undefined?undefined:JSON.stringify(data)};
  api(url,data,15000,true,context).then(value=>{
   if(!live())return;
   r.request=null;
   accept(value);
  },error=>{
   if(!live())return;
   r.request=null;
   if([401,403,410].includes(error.status)){
    close();toast('当前会话已变化，请刷新页面后重新核对提醒。');return;
   }
   fail(error);
  });
 }
 function readOne(r,id,success,fail){
  request(r,path(id),undefined,row=>{
   if(!valid(row,id))return fail(Error('提醒与当前任务不符'));
   success(row);
  },fail);
 }
 function mount(r,mode,title,html,actions=''){
  clear(r);
  r.mode=mode;r.editor=null;r.batch=null;
  dialog.dataset.mode=mode;
  dialog.innerHTML=`<section class="structured-dialog-form">
   <div class="dialog-head">
    <h2 class="task-box-title" id="reminder-heading" tabindex="-1">${icon('clock')}${title}</h2>
    ${actions}
    <button type="button" id="reminder-close" class="icon-button" aria-label="关闭跟进提醒">${icon('close')}</button>
   </div>${html}</section>`;
  if(!dialog.open)dialog.showModal();
 }
 function feedback(){
  return `<div class="reminder-feedback">
   <span id="reminder-status" role="status"></span>
   <span id="reminder-error" role="alert"></span>
  </div>`;
 }
 function open(opener,saved=null,task=null){
  if($('dialog[open]'))return;
  const r=active={dialog,opener,returnTo:captureTaskDialogReturn(opener),route:state.routeVersion,scope:runTextScope(),
   workspace:state.workspaceId,hash:location.hash,items:[],offset:0,selected:saved?.selected||task,
   filter:saved?.filter||'all',query:saved?.query||'',saved};
  if(task)edit(r,task);
  else directory(r);
 }
 function directory(r,notice=''){
  mount(r,'directory','跟进提醒',`<div id="reminder-directory">
   <div class="reminder-tools">
    <span class="task-box-search">${icon('search')}<input type="search" id="reminder-search" placeholder="搜索任务、编号或备注" maxlength="200" autocomplete="off" aria-label="搜索任务、编号或备注"></span>
    <div class="reminder-filters" role="group" aria-label="跟进状态">
     ${Object.keys(filters).map(key=>`<button type="button" class="text-button" data-reminder-filter="${key}">${filters[key]}</button>`).join('')}
    </div>
   </div>
   <div class="reminder-panes">
    <div id="reminder-list" data-preview-text="reminder-text" role="group" aria-label="提醒列表"></div>
    <section id="reminder-preview" aria-labelledby="reminder-name">
     <h3 id="reminder-name" tabindex="0"></h3>
     <p id="reminder-date"></p>
     <pre id="reminder-text" tabindex="0" aria-label="跟进备注"></pre>
     <div class="reminder-actions">
      <button type="button" class="text-button" id="reminder-edit">编辑提醒</button>
      <button type="button" class="button secondary" id="reminder-done">标为完成</button>
      <button type="button" class="button primary" id="reminder-open">打开任务</button>
     </div>
    </section>
    <div id="reminder-empty"></div>
   </div>
  </div>${feedback()}`,`
   <button type="button" id="reminder-refresh" class="text-button">${icon('refresh')}刷新</button>
   <button type="button" id="reminder-batch" class="text-button">批量处理</button>
   <button type="button" id="reminder-calendar" class="text-button">${icon('download')}导出日历</button>
   <button type="button" id="reminder-new" class="button secondary">${icon('plus')}新建提醒</button>`);
  field('search').value=r.query;
  draw(r);
  const action=r.saved?.batch?'batch':r.saved?.calendar?'calendar':'search';
  field(field(action).disabled?'search':action).focus({preventScroll:true});
  load(r,notice);
 }
 function load(r,notice=''){
  if(r.request)return;
  field('refresh').setAttribute('aria-busy','true');
  setStatus(notice||'正在读取提醒…');
  const failed=()=>{
   field('refresh').setAttribute('aria-busy','false');
   if(r.ready){draw(r);syncCount(r);}
   else field('empty').textContent='暂时无法读取跟进提醒。';
   setStatus(notice,r.ready?'刷新失败，保留上次列表。请重试。':'完整列表未能读取，请点「刷新」重试。');
   if(!r.ready)field('refresh').focus();
  };
  request(r,'/api/task-reminders',undefined,data=>{
   if(!validCatalog(data))return failed();
   field('refresh').setAttribute('aria-busy','false');
   applyCatalog(r,data);draw(r);
   setStatus(notice||'按本机时间显示。到期后工作台会显示数量，不发送系统通知。');
   if(r.saved){
    field('list').scrollTop=r.saved.top;
    if(r.row?.task_id===r.saved.selected){
     field('text').scrollTop=r.saved.body;
     if(!r.saved.calendar&&!r.saved.batch&&document.activeElement===field('search'))reveal(r,true);
    }
    r.saved=null;
   }else if(notice&&r.row)reveal(r,true);
  },failed);
 }
 function reveal(r,focus=false){
  const node=field('list').querySelector('[aria-pressed=true]');
  if(focus)node?.focus({preventScroll:true});
  node?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 function visibleItems(r){
  const q=r.query.toLowerCase().trim();
  return r.items.filter(row=>(r.filter==='all'||r.filter===category(r,row))&&
   (!q||[row.title,row.task_id,row.reminder.note].some(s=>s.toLowerCase().includes(q))));
 }
 function draw(r,reset=false){
  const items=visibleItems(r),list=field('list');
  const pending=reminderBatch.pending(r.scope);
  field('batch').textContent=pending?'核对批量结果':'批量处理';
  field('batch').disabled=!pending&&!items.some(row=>row.reminder.status==='scheduled');
  field('batch').title=pending?'核对上次批量处理的结果':field('batch').disabled?
   '当前列表没有待跟进的提醒':'给多条提醒改期或标为完成';
  const upcoming=items.some(row=>category(r,row)==='upcoming');
  field('calendar').disabled=!upcoming;
  field('calendar').title=upcoming?'从当前列表选择未到期的提醒':'当前列表没有未到期的提醒';
  const top=reset?0:list.scrollTop,focused=document.activeElement?.dataset.reminderTask;
  for(const b of dialog.querySelectorAll('[data-reminder-filter]')){
   const key=b.dataset.reminderFilter;
   b.setAttribute('aria-pressed',String(r.filter===key));
   const n=key==='all'?r.items.length:r.items.filter(row=>category(r,row)===key).length;
   b.textContent=filters[key]+(r.ready?' '+n:'');
  }
  list.hidden=field('preview').hidden=!items.length;
  field('empty').hidden=!!items.length;
  if(!items.length)field('empty').innerHTML=!r.ready?'正在读取提醒…':r.items.length?
   taskBoxEmpty('search','没有匹配的提醒','请调整关键词或跟进状态。'):
   taskBoxEmpty('clock','还没有跟进提醒','点「新建提醒」选择任务，或在任务的「更多操作」中设置。');
  list.innerHTML=items.map(row=>{
   const kind=category(r,row),at=reminderTime.local(row.reminder.due_at).replace('T',' ');
   return `<button type="button" data-reminder-task="${esc(row.task_id)}" aria-controls="reminder-preview">
    <span class="reminder-meta" data-kind="${kind}">${filters[kind]} · ${at}</span>
    <strong>${row.archived?'已归档 · ':''}${esc(row.title)}</strong>
    <span class="reminder-excerpt">${esc(row.reminder.note||'未填写备注')}</span>
   </button>`;
  }).join('');
  list.scrollTop=top;
  const row=items.find(item=>item.task_id===r.selected)||items[0];
  preview(r,row);
  if(focused){
   const target=Array.from(list.children).find(b=>b.dataset.reminderTask===focused);
   (target||field('search')).focus({preventScroll:true});
  }else if(reset)reveal(r);
  clearTimeout(r.timer);
  // Recalculate only at a boundary, without refreshing while someone reads.
  const next=r.items.find(item=>category(r,item)==='upcoming');
  if(next){
   const delay=next.reminder.due_at*1000-Date.now()-r.offset;
   r.timer=setTimeout(()=>{
    if(!current(r)||r.mode!=='directory')return;
    draw(r);syncCount(r);
   },Math.min(2147483647,Math.max(50,delay+10)));
  }
 }
 function batch(r){
  const rows=visibleItems(r).filter(row=>row.reminder.status==='scheduled');
  const pending=reminderBatch.pending(r.scope);
  if(!rows.length&&!pending)return;
  r.saved={batch:true,selected:r.selected,top:field('list').scrollTop,body:field('text').scrollTop};
  mount(r,'batch','批量处理提醒',reminderBatch.markup(feedback()));
  const view=field('batch-view');
  r.batch=reminderBatch.attach(rows,pending,{
   field,setStatus,scope:r.scope,now:()=>now(r),find:id=>r.items.find(row=>row.task_id===id),
   current:()=>current(r)&&r.mode==='batch'&&view===field('batch-view'),
   leave:(exit,notice)=>exit?close():directory(r,notice),
   send:(body,ok,fail)=>request(r,'/api/task-reminders/batch',body,ok,fail),
   check:(id,ok,fail)=>request(r,'/api/task-reminders/batch/'+encodeURIComponent(id),undefined,ok,fail),
   refresh:(ok,fail)=>request(r,'/api/task-reminders',undefined,data=>{
    if(!validCatalog(data))return fail();
    applyCatalog(r,{...data,now:Math.max(now(r),data.now)});ok(r.items);
   },fail)
  });
 }
 function calendar(r){
  const rows=visibleItems(r).filter(row=>category(r,row)==='upcoming');
  if(!rows.length){draw(r);return;}
  r.saved={calendar:true,selected:r.selected,top:field('list').scrollTop,body:field('text').scrollTop};
  mount(r,'calendar','导出日历',reminderCalendar.markup(feedback()));
  const view=field('calendar-view');
  const live=()=>current(r)&&r.mode==='calendar'&&view===field('calendar-view');
  reminderCalendar.attach(rows,{
   field,setStatus,current:live,scope:r.scope,now:()=>now(r),selected:r.selected,
   schedule:(callback,delay)=>{
    clearTimeout(r.timer);
    r.timer=setTimeout(()=>{if(live())callback();},delay);
   },
   verify:(ok,fail)=>request(r,'/api/task-reminders',undefined,data=>{
    if(!validCatalog(data))return fail();
    // A slow response can contain an earlier service time. Keep the
    // previously observed clock advancing while this check is in flight.
    const cutoff=Math.max(now(r),data.now);
    applyCatalog(r,{...data,now:cutoff});ok(r.items);
   },fail),
   changed:()=>directory(r,'所选提醒已变化或不再可用，未下载。请核对后重新选择。')
  });
 }
 function preview(r,row){
  const unchanged=r.row===row&&r.lastQuery===r.query&&field('text').hasChildNodes();
  r.row=row;r.lastQuery=r.query;
  if(!row){
   for(const id of ['name','date','text'])field(id).textContent='';
   return;
  }
  r.selected=row.task_id;
  for(const b of field('list').children){
   const on=b.dataset.reminderTask===r.selected;
   b.setAttribute('aria-pressed',String(on));b.tabIndex=on?0:-1;
  }
  const item=row.reminder,kind=category(r,row),at=reminderTime.local(item.due_at).replace('T',' ');
  field('name').textContent=row.title;
  field('date').textContent=[filters[kind],at,reminderTime.zone(item.due_at),row.archived&&'已归档'].filter(Boolean).join(' · ');
  field('date').dataset.kind=kind;
  field('done').hidden=kind==='completed';
  field('edit').textContent=kind==='completed'?'重新安排':'编辑提醒';
  if(!unchanged)showDraftText(field('text'),item.note||'未填写跟进备注',r.query.trim());
 }
 function edit(r,id){
  r.selected=id;
  mount(r,'reading','跟进提醒',`<div class="reminder-loading" role="status">正在核对任务和提醒…</div>
   <div class="dialog-foot"><button type="button" class="button secondary" id="reminder-back">返回列表</button>
   <button type="button" id="reminder-retry" class="button primary" hidden>重试</button></div>`);
  field('heading').focus();
  readOne(r,id,row=>showEditor(r,row),error=>{
   dialog.querySelector('.reminder-loading').textContent=error.status===404?'原任务已不可访问。':'读取提醒失败，请重试。';
   field('retry').hidden=error.status===404;
   field(error.status===404?'back':'retry').focus();
  });
 }
 function showEditor(r,row,done=false){
  const {reminder:item}=row;
  r.selected=row.task_id;
  const title=item.status==='none'?'设置跟进提醒':item.status==='completed'?'重新安排跟进':'编辑跟进提醒';
  mount(r,'editor',title,reminderEditor.markup(row));
  r.editor=reminderEditor.attach(row,{
   field,setStatus,
   leave:exit=>exit?close():directory(r),
   save:(payload,ok,fail)=>request(r,path(row.task_id),payload,result=>{
    if(valid(result,row.task_id))ok(result);
    else fail(Error('返回内容不匹配'));
   },fail),
   read:(ok,fail)=>readOne(r,row.task_id,ok,fail),
   saved:(message,saved)=>{
    // A successful write must remain visible even if the catalog read fails.
    r.items=r.items.filter(item=>item.task_id!==saved.task_id);
    if(saved.reminder.status!=='none')r.items.push(saved);
    r.items.sort(reminderTime.compare);
    if(r.ready)syncCount(r);
    r.filter='all';r.query='';r.saved=null;
    directory(r,message);
   }
  });
  if(done)r.editor.complete();
 }
 function openTask(r){
  if(!r.row)return;
  const hash='#/runs/'+encodeURIComponent(r.row.task_id);
  if(hash!==location.hash)rememberTaskLookup(r,open,{filter:r.filter,query:r.query,selected:r.selected,
   top:field('list').scrollTop,body:field('text').scrollTop});
  close(false);
  if(hash!==location.hash)navigate('runs',r.row.task_id);
  else $('#task-actions-toggle')?.focus();
 }
 function picker(r){
  mount(r,'picker','选择要跟进的任务',`<div id="reminder-picker">
   <input id="reminder-find" type="search" placeholder="搜索任务名称、编号或对话" aria-label="查找要跟进的任务" maxlength="200" autocomplete="off">
   <div id="reminder-options" role="group" aria-label="可选择的任务"></div></div>
   ${feedback()}
   <div class="dialog-foot">
    <button id="reminder-back" class="button secondary" type="button">返回列表</button>
    <button id="reminder-more" class="text-button" type="button" hidden>加载更多</button>
   </div>`);
  const find=field('find');
  const filter=()=>{
   clear(r);field('options').replaceChildren();field('more').hidden=true;
   setStatus('正在查找任务…');
   r.timer=setTimeout(()=>{if(current(r)&&r.mode==='picker')findTasks(r);},250);
  };
  find.addEventListener('input',e=>{if(!e.isComposing)filter();});
  find.addEventListener('compositionend',filter);
  find.focus();findTasks(r);
 }
 function findTasks(r,more=false){
  const params=new URLSearchParams({limit:20,search:field('find').value.trim()});
  if(more&&r.cursor)params.set('cursor',r.cursor);
  const list=field('options');
  const fail=()=>{
   setStatus('','读取任务失败，请重试。');
   field('more').hidden=false;field('more').textContent='重新读取';field('more').disabled=false;
  };
  field('more').disabled=true;setStatus('正在查找任务…');
  request(r,'/api/task-reminders/targets?'+params,undefined,data=>{
   if(!Array.isArray(data?.runs)||!data.runs.every(row=>draftCatalogIdentifier(row?.run_id)&&
      typeof row.title==='string'&&typeof row.archive?.archived==='boolean')||
      data.next_cursor!==null&&typeof data.next_cursor!=='string')return fail();
   const old=new Set(Array.from(list.children,node=>node.dataset.reminderPick));
   const start=list.children.length;
   for(const task of data.runs){
    if(old.has(task.run_id))continue;
    old.add(task.run_id);
    const node=document.createElement('button');
    node.type='button';node.dataset.reminderPick=task.run_id;
    node.innerHTML=`<strong>${esc(task.title||task.goal||task.run_id)}</strong><span>${esc([
     task.archive?.archived&&'已归档',r.items.some(row=>row.task_id===task.run_id)&&'已有提醒',task.run_id
    ].filter(Boolean).join(' · '))}</span>`;
    list.append(node);
   }
   r.cursor=data.next_cursor;
   field('more').hidden=!r.cursor;field('more').disabled=false;field('more').textContent='加载更多';
   setStatus(list.children.length?'已列出 '+list.children.length+' 个任务，包含归档任务。':'找不到符合条件的任务。');
   if(more)(list.children[start]||field('find')).focus();
  },fail);
 }
 function leave(r,exit){
  if(r.batch)return r.batch.leave(exit);
  if(r.editor)r.editor.leave(exit);
  else if(exit||r.mode==='directory')close();
  else directory(r);
 }
 function keydown(e){
  const r=active;
  if(!r||!current(r)||e.isComposing||e.keyCode===229||state.composing)return;
  if(e.key==='Escape'){
   e.preventDefault();e.stopPropagation();
   if(!r.editor?.dismissPrompt())leave(r,false);
   return;
  }
  if(e.metaKey||e.ctrlKey||e.altKey||e.shiftKey||!['picker','directory'].includes(r.mode))return;
  const picking=r.mode==='picker';
  const target=e.target,list=field(picking?'options':'list');
  if(target===field(picking?'find':'search')&&['ArrowDown','Enter'].includes(e.key)){
   e.preventDefault();
   const top=list.firstElementChild;
   if(top){top.focus();if(!picking)top.click();}
  }else if(target.parentNode===list){
   const next=({ArrowDown:target.nextElementSibling,ArrowUp:target.previousElementSibling,
    Home:list.firstElementChild,End:list.lastElementChild})[e.key];
   if(next){e.preventDefault();next.focus();if(!picking)next.click();}
  }
 }
 function click(e){
  const b=e.target.closest('button'),r=active;
  if(!b||b.disabled||!r||!current(r))return;
  if(b.id==='reminder-close')return leave(r,true);
  if(b.id==='reminder-back')return leave(r,false);
  if(b.dataset.reminderPick)return edit(r,b.dataset.reminderPick);
  if(b.dataset.reminderTask)return preview(r,r.items.find(row=>row.task_id===b.dataset.reminderTask));
  if(b.dataset.reminderFilter){
   r.filter=b.dataset.reminderFilter;draw(r,true);return;
  }
  switch(b.id){
   case 'reminder-retry':return edit(r,r.selected);
   case 'reminder-refresh':return load(r);
   case 'reminder-batch':return batch(r);
   case 'reminder-calendar':return calendar(r);
   case 'reminder-new':return picker(r);
   case 'reminder-more':return findTasks(r,field('options').children.length>0);
   case 'reminder-open':return openTask(r);
   case 'reminder-edit':return edit(r,r.selected);
   case 'reminder-done':if(r.row)showEditor(r,r.row,true);return;
  }
 }
 document.addEventListener('click',e=>{
  const opener=e.target.closest('#workbench-reminders,[data-task-reminder]');
  if(opener&&!opener.disabled)open(opener,null,opener.dataset.taskReminder);
 });
 dialog.addEventListener('click',click);
 dialog.addEventListener('input',e=>{
  if(!active||!current(active)||e.target!==field('search'))return;
  active.query=e.target.value;draw(active,true);
 });
 dialog.addEventListener('keydown',keydown);
 dialog.addEventListener('cancel',event=>{
  event.preventDefault();if(active&&!active.editor?.dismissPrompt())leave(active,false);
 });
 dialog.addEventListener('close',()=>{if(!dialog.open&&active)close();});
 window.addEventListener('beforeunload',event=>{
  if(reminderBatch.unsaved()||active&&current(active)&&(active.editor?.unsaved()||active.batch?.unsaved())){
   event.preventDefault();event.returnValue='';
  }
 });
 window.addEventListener('pagehide',()=>close(false));
 window.addEventListener('hashchange',checkScope);
 return {entry,button,open,checkScope};
})();
