'use strict';

// Keep unsubmitted inputs in this tab. An entry is owned by one open
// editor, and it is cleared only when that editor has a definite outcome.
const dailyDrafts=(()=>{
 const store=dailyDraftStore;
 let displayed=null,loading=null,message=null;
 const origin=()=>state.meta?.workspace?.id===state.workspaceId&&state.workspaceId?directorySaveOrigin():null;
 const live=s=>s?.copy&&operationSettingsCurrent(s)&&s.copy.origin===origin();
 const clean=s=>s.spec.snapshot()===s.form.dataset.initialSnapshot;
 const describe=record=>record?.kind==='dates'?'日期调整':'计划设置';
 const notice=(scope,text)=>{message={scope,text};};
 function repaint(focus){
  if(state.view!=='daily')return;
  state.fingerprint='';
  render();
  if(focus&&!$('dialog[open]')){
   const el=document.getElementById(focus)||$('#daily-settings');
   el?.focus({preventScroll:true});
   el?.scrollIntoView({block:'nearest',behavior:'instant'});
  }
 }

 function row(entry){
  const {record,key}=entry;
  const title=!record?'无法读取的草稿':describe(record)+' · v'+record.base.revision+
   (record.pending?' · 保存结果待核对':'');
  let summary='内容未通过检查，可移除这份副本。';
  if(record){
   const {draft,base,position}=record;
   const index=position?.index??draft.tasks.findIndex((t,i)=>!dailyMergeEqual(t,base.tasks[i]));
   const goal=(draft.tasks[index]?.goal||'').trim();
   const detail=goal?Array.from(goal).slice(0,72).join('')+(Array.from(goal).length>72?'…':''):draft.tasks.length+' 项模板';
   summary=(record.kind==='dates'?record.day+(record.until?' 至 '+record.until+' · 范围待应用':''):detail);
  }
  const busy=loading?.origin===origin()&&loading.key===key;
  return `<li data-daily-draft-kind="${record?.kind||'damaged'}">
   <div><strong>${title}</strong>${record?`<time>${esc(new Date(entry.at).toLocaleString('zh-CN',{hour12:false}))}</time>`:''}
    <p>${esc(summary)}</p></div>
   <div class="toolbar">
   ${record?`<button type="button" id="resume-${key}" class="button secondary" data-daily-resume="${key}" aria-busy="${busy}">
    ${busy?'正在核对…':record.pending?'核对保存结果':'继续编辑'}</button>`:''}
   <button type="button" class="text-button" data-daily-forget="${key}" id="forget-${key}">移除草稿</button></div></li>`;
 }
 function panel(){
  const scope=origin();
  if(!scope)return '';
  let entries=[],error=message?.scope===scope?message.text:'';
  try{entries=store.list(scope);}catch(e){error=e.message;}
  displayed={scope,entries};
  if(!entries.length&&!error)return '';
  return `<section id="daily-drafts" class="panel" aria-labelledby="daily-drafts-title">
   <h2 id="daily-drafts-title" tabindex="-1">本页草稿${entries.length?' · '+entries.length:''}</h2>
   ${error?`<div class="daily-draft-alert" role="status"><span>${esc(error)}</span>
    <button class="text-button" type="button" data-daily-reload>重新读取</button></div>`:''}
   ${entries.length?`<p class="field-help">仅保留在这个标签页。关闭标签页后可能丢失。恢复时会核对已保存的版本。</p>
    <ul>${entries.map(row).join('')}</ul>`:''}
  </section>`;
 }
 function remove(scope,entry){
  if(!entry)return;
  try{store.remove(scope,entry);}
  catch(error){notice(scope,'未能移除原来的草稿，请核对后再处理。'+error.message);}
 }
 function status(s,error,changed=false){
  const copy=s.copy;
  copy.error=error||'';
  copy.changed=changed;
  const warning=$('#daily-draft-warning',s.form);
  warning.hidden=!error;
  if(error){
   $('span',warning).textContent=error;
   $('#daily-draft-retry',s.form).textContent=changed?'另存一份':'重试暂存';
  }
  const indicator=$('#daily-draft-status',s.form),keep=$('#daily-draft-keep',s.form);
  const problem=$('#daily-draft-problem',s.form);
  problem.hidden=!error;
  indicator.hidden=!!error;
  const text=error?'草稿未更新':copy.entry?.record.pending?'保存待核对':copy.entry?'已存本页':'';
  if(indicator.textContent!==text)indicator.textContent=text;
  keep.hidden=!copy.entry&&!error;
  keep.disabled=s.busy||!!s.merge;
 }
 function position(s){
  const el=document.activeElement;
  if(el?.matches('#daily-task-fields textarea')){
   const index=Number(el.closest('[data-daily-task]').dataset.dailyTask);
   s.copy.position={index,start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,
     top:Math.max(0,el.scrollTop)};
  }
  const p=s.copy.position;
  return p&&p.end<=state.dailyTaskDraft[p.index]?.goal.length?p:null;
 }
 function snapshot(s,pending){
  const current=s.spec.calendarDraft?.();
  const draft=pending||s.phase!=='editing'?s.attempt:current?.draft||readDailyTemplateSettings(s.spec);
  return {kind:current?'dates':'templates',base:s.spec.base,draft,pending,
   position:current?null:position(s),day:current?.day||'',until:current?.until||''};
 }
 function persist(s,pending=false){
  if(!live(s)||s.copy.finished||!s.form.dataset.initialSnapshot)return false;
  const copy=s.copy;
  try{
   const editing=!pending&&s.phase==='editing';
   const unchanged=editing&&clean(s);
   if(editing&&s.spec.recovery&&!s.spec.calendarDraft)s.button.disabled=unchanged;
   // A GET can finish before an earlier POST. Keep the original submission
   // for later comparison, even if restoring it cleared the only grant.
   if(editing&&copy.awaiting&&copy.awaiting===s.spec.snapshot()){
    if(!store.current(copy.origin,copy.entry))throw Error('原提交副本已变化，请重新核对。');
    status(s);
    return true;
   }
   if(unchanged){
    if(copy.entry)store.remove(copy.origin,copy.entry);
    copy.entry=null;
   }else{
    const record=snapshot(s,pending);
    if(!copy.entry||JSON.stringify(record)!==JSON.stringify(copy.entry.record)||
       !store.current(copy.origin,copy.entry))copy.entry=store.write(copy.origin,copy.entry,record);
   }
   copy.awaiting=null;
   status(s);
   return true;
  }catch(error){
   status(s,error.message||'本页未能保存草稿，请先保留输入。',error.code==='conflict');
   return false;
  }
 }
 function flush(s){
  if(!live(s)||s.busy||s.phase==='saved')return false;
  return persist(s,s.phase==='uncertain');
 }
 function attach(s){
  const recovery=s.spec.recovery;
  s.copy={origin:origin(),entry:recovery?.entry||null,position:recovery?.position||null};
  s.form.querySelector('.dialog-foot').insertAdjacentHTML('afterbegin',`<span id="daily-draft-status" role="status"></span>
   <button type="button" id="daily-draft-problem" class="text-button" aria-controls="daily-draft-warning" hidden>草稿未更新 · 查看</button>
   <button class="button secondary" type="button" id="daily-draft-keep" hidden>暂存并关闭</button>`);
  s.form.querySelector('.dialog-head').insertAdjacentHTML('afterend',`<div id="daily-draft-warning" class="daily-draft-alert" role="alert" tabindex="-1" hidden>
   <span></span><button type="button" id="daily-draft-export" class="text-button">备份当前输入</button>
   <button type="button" id="daily-draft-retry" class="text-button">重试暂存</button></div>`);
  $('#daily-draft-problem').onclick=()=>{
   const warning=$('#daily-draft-warning',s.form);
   warning.focus({preventScroll:true});
   warning.scrollIntoView({block:'center',behavior:'instant'});
  };
  $('#daily-draft-export').onclick=()=>{
   if(!live(s)||s.busy||s.phase==='saved'||!s.copy.error)return;
   try{
    const pending=s.copy.awaiting&&s.copy.awaiting===s.spec.snapshot()&&s.copy.entry?.record;
    dailyTransfer.backupEditor(s,structuredClone(pending||snapshot(s,s.phase==='uncertain')));
   }catch{
    status(s,'此处输入暂时无法打包，请先复制内容并检查字段。',s.copy.changed);
   }
  };
  $('#daily-draft-retry').onclick=()=>{
   if(!live(s)||s.busy)return;
   if(s.copy.changed)s.copy.entry=null;
   if(flush(s))($('#daily-draft-keep').hidden?s.button:$('#daily-draft-keep')).focus();
  };
  $('#daily-draft-keep').onclick=()=>{
   if(!live(s)||s.busy||s.merge)return;
   if(!flush(s))return $('#daily-draft-warning').focus();
   s.copy.kept=true;
   s.dialog.close();
  };
  // Wait for the calendar, picker and permission handlers to update their
  // state first. A submission or reload always takes its own snapshot.
  const queue=()=>{
   if(s.copy.queued||s.phase!=='editing'||s.busy)return;
   s.copy.queued=true;
   queueMicrotask(()=>{s.copy.queued=false;flush(s);});
  };
  for(const event of ['input','change','compositionend'])s.form.addEventListener(event,queue);
  s.form.addEventListener('click',event=>{
   if(event.target.closest('#daily-task-add,#daily-task-undo,[data-remove-daily-task]'))s.copy.position=null;
   if(event.target.closest('#daily-task-add,#daily-task-undo,[data-remove-daily-task],[data-days-preset],#daily-date-editor button'))queue();
  });
  for(const event of ['select','scroll','focusin','selectionchange'])s.form.addEventListener(event,e=>{
   if(!e.target.matches?.('#daily-task-fields textarea'))return;
   position(s);
   clearTimeout(s.copy.cursorTimer);
   s.copy.cursorTimer=setTimeout(queue,120);
  },true);
 }
 function finish(s){
  if(!s.copy||s.copy.finished)return;
  s.copy.finished=true;
  remove(s.copy.origin,s.copy.entry);
 }
 function closed(s){
  clearTimeout(s.copy?.cursorTimer);
  if(!s.copy||s.copy.origin!==origin()||s.phase==='saved'||!operationSettingsContextCurrent(s))return;
  // Native close is queued. If focus already moved to another control,
  // render() can restore that control by ID without redirecting the next key.
  const active=document.activeElement;
  if(!s.copy.kept&&active?.id&&active.id!==s.spec.opener&&active.closest('.daily-page')&&active.checkVisibility()){
   repaint();return;
  }
  const focus=s.copy.kept&&s.copy.entry?'resume-'+s.copy.entry.key:s.spec.opener;
  repaint(focus||'daily-settings');
 }
 function afterCheck(s){
  if(!live(s))return;
  if(s.merge){status(s,s.copy.error,s.copy.changed);return;}
  if(s.phase==='editing'&&s.rebased)s.copy.position=null;
  flush(s);
 }

 function restoreFocus(s,recovery){
  if(!live(s)||s.spec.calendarDraft||s.phase!=='editing')return;
  const invalid=state.dailyTaskDraft.findIndex(t=>dailyPinWarning(t,state.agents.find(a=>a.id===t.agent_id)));
  if(invalid>=0){focusDailyAgent(invalid);return;}
  const p=recovery.position;
  const el=p&&$('#daily-goal-'+p.index);
  if(!el)return;
  el.focus({preventScroll:true});
  el.setSelectionRange(p.start,p.end,p.direction);
  el.scrollIntoView({block:'center',behavior:'instant'});
  el.scrollTop=p.top;
 }
 function ready(s){
  const recovery=s.spec.recovery;
  if(!recovery)return;
  const intro=document.createElement('p');
  intro.className='daily-draft-resumed field-help';
  intro.textContent=(recovery.pending?'未能确认之前的保存。':'已恢复本页草稿。')+
   (recovery.kind==='templates'?'请核对执行时间和授权。未保存的授权、定时派发和自动启动需重新勾选。':
    '请核对当前日期和待保存的安排。');
  $('#daily-draft-warning',s.form).after(intro);
  if(recovery.packet.settings.revision>recovery.base.revision){
   s.phase='conflict';
   s.attempt=structuredClone(recovery.draft);
   s.button.disabled=true;
   s.check.hidden=false;
   operationSettingsFreeze(s);
   reviewDailyMerge(s,recovery.packet,false).then(()=>{
    if(!live(s))return;
    if(s.merge)updateDailyMergeActions(s);
    status(s);
   }).catch(error=>{
    if(live(s))operationSettingsError(s,'草稿已保留。'+error.message);
   });
  }else{
   if(recovery.pending)s.copy.awaiting=s.spec.snapshot();
   flush(s);
   refreshFormControls();
   queueMicrotask(()=>restoreFocus(s,recovery));
  }
 }
 // Existing permissions come only from an exact saved task. A tab snapshot
 // cannot introduce a new grant, enable scheduling or opt into auto-start.
 function restrict(draft,remote,tasks=draft.tasks){
   for(const t of tasks){
    const match=remote.tasks.find(current=>
     current.agent_id===t.agent_id&&current.agent_revision===t.agent_revision&&
     current.change_id===t.change_id&&current.execution_mode===t.execution_mode&&current.goal===t.goal);
    for(const key of ['grant','consent','mcp_consent'])t[key]=!!(match?.[key]&&t[key]);
   }
   draft.enabled=draft.enabled&&remote.enabled;
   draft.auto_start=draft.auto_start&&remote.auto_start;
 }
 function prepare(entry,packet){
  const {settings:remote}=packet;
  const copy=structuredClone(entry.record);
  const {base,draft}=copy;
  if(remote.revision<base.revision||remote.revision===base.revision&&
     operationSettingsComparable(base)!==operationSettingsComparable(remote))
   throw Error('保存版本与这份草稿的原计划不符，未载入草稿。');
  if(copy.kind==='templates')restrict(draft,remote);
  return {...copy,entry,packet,incoming:remote.revision>base.revision};
 }
 function reviewPlan(s,current){
  const recovery=s.spec.recovery;
  if(!recovery?.incoming)return dailyMergePlan(s.spec.base,s.attempt,current);
  // Identify edits before dropping unsaved permissions. Otherwise deleting
  // an untouched task in another window can manufacture a local change.
  const original=recovery.entry.record.draft;
  const plan=dailyMergePlan(s.spec.base,original,current);
  const local=dailyMergeSnapshot(original,true);
  restrict(local.timing,current,local.tasks);
  plan.editing=true;
  plan.timing.local=local.timing;
  for(const row of plan.rows){
   if(row.kind==='list')row.local=local.tasks;
   else if(row.localNumber)row.local=local.tasks[row.localNumber-1];
  }
  return plan;
 }
 async function resume(button,scope,entry){
  if(!entry.record||loading?.origin===scope&&operationSettingsContextCurrent(loading))return;
  const request={...operationSettingsContext(),origin:scope,key:entry.key,editor:operationSettingsSequence};
  const current=()=>loading===request&&scope===origin()&&operationSettingsContextCurrent(request)&&
    request.editor===operationSettingsSequence&&state.routeHash===location.hash&&!$('dialog[open]');
  loading=request;
  button.setAttribute('aria-busy','true');
  try{
   const read=path=>api(path,undefined,15000,true,{workspace:request.workspace,requireSession:true,
    signal:state.routeReads?.signal});
   const [packet,catalog]=await Promise.all([read('/api/workspace-schedule'),read('/api/agents?view=catalog')]);
   if(!current())return;
   if(!store.current(scope,entry))throw Error('这份草稿已变化，请重新读取。');
   const settings=packet?.settings;
   if(!Number.isSafeInteger(settings?.revision)||settings.revision<state.dailyOperations.settings.revision||
      !Array.isArray(packet.plans))throw Error('尚未读到最新计划，请重试。');
   const recovery=prepare(entry,packet);
   acceptDailyCatalog(catalog);
   const selected=state.dailyOperations.plans.find(p=>p.id===state.selected);
   if(selected&&!packet.plans.some(p=>p.id===selected.id))packet.plans.push(selected);
   state.dailyOperations=packet;
   message=null;
   if(recovery.pending&&!recovery.until&&settings.revision>recovery.base.revision&&
     operationSettingsComparable(entry.record.draft)===operationSettingsComparable(settings)){
    remove(scope,entry);
    state.operationSettingsFeedback={...operationSettingsContext(),title:describe(entry.record),
      revision:settings.revision,kind:'schedule',observed:true,error:'',refreshing:false};
    repaint('operation-settings-feedback');
    return;
   }
   if(recovery.kind==='dates')openDailyDateEditor(button,recovery);
   else openScheduleSettings(null,recovery);
  }catch(error){
   if(!current())return;
   notice(scope,'未打开草稿，未提交设置。'+(error.message||'请重试。'));
   repaint('resume-'+entry.key);
  }finally{
   if(loading===request)loading=null;
   button.removeAttribute('aria-busy');
   if(scope===origin()&&operationSettingsContextCurrent(request)&&!$('dialog[open]'))repaint();
  }
 }
 async function act(button){
  if($('dialog[open]')||state.view!=='daily'||!button.isConnected||!displayed||displayed.scope!==origin())return;
  if(button.hasAttribute('data-daily-reload')){message=null;repaint('daily-drafts-title');return;}
  const {entries,scope}=displayed;
  const entry=entries.find(e=>e.key===(button.dataset.dailyResume||button.dataset.dailyForget));
  if(!entry)return;
  if(button.dataset.dailyResume)return resume(button,scope,entry);
  const context=operationSettingsContext();
  const body=entry.record?.pending?'只移除本页副本。已发送的保存请求不会撤回，建议先核对结果。':
   '只移除这个标签页中的草稿，已保存的计划和任务保持不变。';
  if(!await confirmDialogDiscard($('#content'),'移除这份计划草稿？',body,{action:'移除草稿',cancel:'取消'}))return;
  if(scope!==origin()||!operationSettingsContextCurrent(context))return;
  message=null;
  remove(scope,entry);
  repaint('daily-drafts-title');
 }
 document.addEventListener('click',e=>{
  const button=e.target.closest('#daily-drafts button');
  if(button)void act(button);
 });
 window.addEventListener('pagehide',()=>flush(operationSettingsSession));
 window.addEventListener('hashchange',()=>{
  const s=operationSettingsSession;
  if(s?.copy&&s.dialog.open&&s.dialog.dataset.mode==='settings'&&!operationSettingsContextCurrent(s)){
   // The edit or exact in-flight request has its own tab entry. No late
   // response should reopen the editor or block the destination page.
   s.dialog.close();
  }
 });
 return {panel,attach,ready,reviewPlan,afterCheck,pending:s=>persist(s,true),flush,finish,closed};
})();
