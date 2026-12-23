'use strict';

// Temporary task settings have their own lifecycle. Only the ordinary new
// task form can submit a task, never this dialog or a receipt check.
const taskShelf=(()=>{
 const dialog=$('#task-shelf-dialog'),create=$('#create-dialog'),url='/api/task-shelf';
 const field=key=>dialog.querySelector('#task-shelf-'+key);
 const uuid=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
 const version=n=>Number.isSafeInteger(n)&&n>=0;
 const current=r=>active===r&&dialog.open&&r.route===state.routeVersion&&r.hash===location.hash&&r.scope===runTextScope()&&
  (!r.editor||create.open&&r.editor===taskJourney.editorSession);
 let active=null,unconfirmed=null;
 const equal=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
 const goal=d=>d.goal?.trim()?d.goal:'尚未填写任务目标';
 const agent=taskDraftAgentLabel;
 function validate(data,attempt){
  const {active:working,items,receipt}=data||{};
  if(!validTaskDraftReceipt(working)||
    !Array.isArray(items)||items.length>60||!items.every(i=>uuid(i?.id)&&validTaskDraft(i.draft)&&Number.isFinite(i.updated_at))||
    new Set(items.map(i=>i.id)).size!==items.length)return false;
  if(!attempt)return receipt===null;
  const {body,before,item}=attempt;
  if(!receipt||receipt.action!==body.action||receipt.request_id!==body.request_id||!version(receipt.revision)||
     receipt.revision>working.revision||receipt.id!==(body.id||body.request_id)||typeof receipt.cleared!=='boolean')return false;
  const find=id=>items.find(i=>i.id===id);
  if(body.action==='stash'){
   const match=find(body.request_id);
   return receipt.displaced_id===null&&(!match||equal(body.draft,match.draft))&&
    (!receipt.cleared||body.revision!==null&&receipt.revision===body.revision+1&&
      (working.revision>receipt.revision||working.draft===null));
  }
  if(receipt.cleared||find(body.id))return false;
  if(body.action==='remove')return receipt.displaced_id===null;
  const displaced=find(body.request_id);
  return receipt.revision===body.revision+1&&receipt.displaced_id===(before?body.request_id:null)&&
   (!displaced||equal(before,displaced.draft))&&(working.revision!==receipt.revision||equal(item.draft,working.draft));
 }
 function status(message='',error=''){
  field('status').textContent=message;field('error').textContent=error;
  field('feedback').scrollTop=0;
 }
 function close(restore=true){
  const r=active;if(!r)return;
  active=null;
  r.request?.abort();clearTimeout(r.timer);
  dialog.close();dialog.replaceChildren();
  if(r.editor&&taskJourney.editorSession===r.editor){
   taskJourney.stashing=false;
   // A same-document Back can leave the editor open. Resume autosave even
   // when focus belongs to the new route, but never across identities.
   if(create.open&&r.scope===runTextScope()&&!r.discardEditor){
    if(r.attempt){
     // Keep the request identity only for this editor. Reopening the same
     // settings after a lost response must not insert another copy.
     unconfirmed={scope:r.scope,editor:r.editor,copy:r.copy,attempt:r.attempt};
     if(!r.copy){
      taskJourney.draftIssue={kind:'error',message:'暂存结果尚未核对。再次打开暂存确认可核对这份设置。'};
      renderTaskDraftStatus();
     }else if(taskJourney.draftDirty||taskHasChanges())scheduleTaskDraftSave();
    }else if(taskJourney.draftDirty||taskHasChanges())scheduleTaskDraftSave();
    if(restore&&r.opener.isConnected)r.opener.focus({preventScroll:true});
   }
  }else if(restore&&r.route===state.routeVersion&&r.hash===location.hash&&r.scope===runTextScope()&&!$('dialog[open]')){
   commandFocusTarget(r.opener)?.focus({preventScroll:true});
  }
 }
 function checkScope(){if(active&&!current(active))close(false);}
 function begin(opener,editor=false){
  const r=active={opener,scope:runTextScope(),workspace:state.workspaceId,hash:location.hash,route:state.routeVersion,
   editor:editor?taskJourney.editorSession:null,selected:null,query:'',data:null,attempt:null,mode:null};
  dialog.innerHTML=`<section class="structured-dialog-form">
   <div class="dialog-head">
    <h2 class="task-box-title" id="task-shelf-title" tabindex="-1">${icon('file')}<span>任务暂存箱</span></h2>
    <button type="button" class="text-button" id="task-shelf-refresh">${icon('refresh')}刷新</button>
    <button type="button" class="icon-button" id="task-shelf-close" aria-label="关闭任务暂存箱">${icon('close')}</button>
   </div>
   <div id="task-shelf-directory">
    <div id="task-shelf-tools">
     <span class="task-box-search">${icon('search')}<input type="search" id="task-shelf-search" placeholder="搜索任务目标或智能体" aria-label="搜索任务目标或智能体" maxlength="200" autocomplete="off"></span>
     <span id="task-shelf-count"></span>
    </div>
    <div id="task-shelf-columns">
     <div id="task-shelf-list" data-preview-text="task-shelf-text" role="group" aria-label="暂存的任务"></div>
     <div id="task-shelf-preview">
      <h3 id="task-shelf-agent"></h3>
      <span id="task-shelf-date"></span>
      <pre tabindex="0" id="task-shelf-text" aria-label="完整任务目标"></pre>
     </div>
     <div id="task-shelf-empty"></div>
    </div>
   </div>
   <div id="task-shelf-decision" hidden>
    <p id="task-shelf-note"></p>
    <div id="task-shelf-compare"></div>
   </div>
   <div id="task-shelf-feedback"><span id="task-shelf-status" role="status"></span><span id="task-shelf-error" role="alert"></span></div>
   <div class="dialog-foot">
    <button type="button" class="text-button" id="task-shelf-remove">删除暂存</button>
    <button type="button" class="button secondary" id="task-shelf-back" hidden>返回</button>
    <div class="toolbar">
     <button type="button" class="button secondary" id="task-shelf-check" hidden>核对结果</button>
     <button type="button" class="button primary" id="task-shelf-resume">取回编辑</button>
     <button type="button" class="button primary" id="task-shelf-confirm" hidden>确定</button>
    </div>
   </div></section>`;
  return r;
 }
 function controls(r){
  const busy=!!r.request,locked=busy||!!r.attempt,deciding=!!r.mode;
  dialog.dataset.mode=r.mode||'list';
  field('directory').hidden=field('refresh').hidden=deciding;
  field('refresh').setAttribute('aria-busy',String(busy));
  field('close').disabled=busy&&!!r.attempt;
  field('back').hidden=field('decision').hidden=!deciding;
  field('back').disabled=busy;
  field('confirm').hidden=!deciding||!!r.attempt&&!r.canRetry;
  field('confirm').disabled=busy||!!r.waiting;
  field('check').hidden=!r.attempt;field('check').disabled=busy;
  field('remove').hidden=field('resume').hidden=deciding||!r.row;
  field('remove').disabled=field('resume').disabled=locked;
  field('refresh').setAttribute('aria-disabled',String(busy));
  field('directory').inert=!!r.attempt;
 }
 function select(r,row,focus=false){
  r.row=row;
  if(row)r.selected=row.id;
  const list=field('list');
  for(const b of list.children){
   const selected=b.dataset.shelfId===row?.id;
   b.setAttribute('aria-pressed',String(selected));b.tabIndex=selected?0:-1;
   if(selected&&focus)b.focus();
  }
  field('preview').hidden=!row;
  field('agent').textContent=row?agent(row.draft):'';
  field('date').textContent=row?time(row.updated_at,true)+(row.draft.source_run_id?' · 来源 '+row.draft.source_run_id:''):'';
  const body=field('text');body.textContent=row?goal(row.draft):'';body.scrollTop=0;
  if(r.query&&row){
   const index=body.textContent.toLowerCase().indexOf(r.query);
   if(index>=0){
    const mark=document.createElement('mark'),value=body.textContent;
    mark.textContent=value.slice(index,index+r.query.length);
    body.replaceChildren(value.slice(0,index),mark,value.slice(index+r.query.length));
    body.scrollTop=Math.max(0,mark.getBoundingClientRect().top-body.getBoundingClientRect().top-22);
   }
  }
  controls(r);
 }
 function rows(r,keep=false){
  const items=r.data?.items||[];
  r.rows=items.filter(({draft:d})=>!r.query||[d.goal,agent(d),d.agent_id,d.source_run_id].some(v=>v?.toLowerCase().includes(r.query)));
  const list=field('list'),top=keep?list.scrollTop:0;
  list.replaceChildren();
  for(const item of r.rows){
   const b=document.createElement('button');b.type='button';b.dataset.shelfId=item.id;
   b.innerHTML=`<strong>${esc(goal(item.draft))}</strong><span>${esc(agent(item.draft))}</span><small>${esc(time(item.updated_at,true))}</small>`;
   list.append(b);
  }
  field('empty').hidden=!!r.rows.length;list.hidden=!r.rows.length;
  if(!r.rows.length)field('empty').innerHTML=!r.data?'正在读取任务暂存箱…':items.length?
   taskBoxEmpty('search','没有匹配的暂存任务','请尝试其他任务目标或智能体名称。'):
   taskBoxEmpty('file','暂存箱为空','在「新建任务」中填写目标，点「暂存并关闭」即可放在这里。');
  field('count').textContent=r.data?(r.query?'匹配 '+r.rows.length+' 条 · ':'')+'已存 '+items.length+' / 60':'';
  select(r,r.rows.find(i=>i.id===r.selected)||r.rows[0]);
  list.scrollTop=top;
  list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 function directory(r,notice='',error=''){
  r.mode=null;
  field('title').querySelector('span').textContent='任务暂存箱';
  field('compare').replaceChildren();
  rows(r,true);
  status(notice||(r.data?.active.draft?'已有自动草稿。取回另一份时，可以把现有草稿换到暂存箱。':'暂存的设置只在当前工作空间可见。取回后仍需手动开始任务。'),error);
 }
 function request(r,body,verify=false){
  const controller=r.request=new AbortController();
  controls(r);
  const path=url+(verify?'/'+r.attempt.body.request_id:'');
  return api(path,body,15000,true,{workspace:r.workspace,requireSession:true,
   payload:body?JSON.stringify(body):undefined,signal:controller.signal});
 }
 async function load(r,notice=''){
  if(r.request)return;
  status('正在读取暂存箱…');
  try{
   const data=await request(r);
   if(!current(r))return;
   if(!validate(data))throw Error();
   r.request=null;r.data=data;applyTaskDraftReceipt(data.active,r.workspace);
   directory(r,notice);
  }catch(error){
   if(!current(r))return;
   r.request=null;
   if([401,403,410].includes(error.status)){close(false);toast('会话已变化，请刷新后重新打开。');return;}
   if(!r.data)field('empty').textContent='暂存箱暂时无法读取，请点「刷新」重试。';
   controls(r);status('',r.data?'刷新失败，保留上次列表。请重新读取。':'读取失败，请重试。');
  }
 }
 function open(opener){
  if($('dialog[open]'))return;
  const r=begin(opener);
  rows(r);dialog.showModal();field('search').focus();void load(r);
 }
 function editorBusy(){
  return taskJourney.saving||taskJourney.opening||taskJourney.draftDiscarding||taskJourney.submissionReviewing;
 }
 function pending(){
  return editorBusy()||taskSubmissionBlocked()||taskJourney.submission||readTaskSubmission();
 }
 function canResume(r){
  if(!taskJourney.returnToTask&&!taskJourney.draftSaving&&!pending())return true;
  status('','请先回到「新建任务」，处理还在编辑或等待核对的任务。');
  return false;
 }
 function card(title,d){
  const section=document.createElement('section');
  section.innerHTML='<h3></h3><span></span><pre tabindex="0"></pre>';
  const [heading,info,preview]=section.children;
  heading.textContent=title;
  info.textContent=agent(d)+(d.source_run_id?' · 来自已有任务':'');
  if(d.source_run_id)info.title='来源 '+d.source_run_id;
  preview.setAttribute('aria-label',title+'的任务目标');
  preview.textContent=goal(d);
  return section;
 }
 function decide(r,mode){
  const stash=mode==='stash',remove=mode==='remove',before=r.data?.active.draft;
  r.mode=mode;
  field('title').querySelector('span').textContent=r.copy?'暂存当前设置的副本？':stash?'暂存这份任务？':remove?'删除这份暂存？':before?'交换两份任务？':'取回这份任务？';
  field('note').textContent=r.copy?'原提交还需要核对。暂存后保留当前表单、自动草稿和原提交编号，不会再次提交任务。':
    stash?'只保存任务设置。取回后需要重新确认权限并手动开始。':
    remove?'删除后无法从暂存箱找回。当前自动草稿不受影响。':
    before?'取回的任务会在编辑器中打开。原来的自动草稿会移到暂存箱，可以随时换回。':'取回后会移出暂存箱，成为当前自动草稿。';
  field('compare').replaceChildren(stash?card('存入暂存箱',taskDraftPayload()):card(remove?'将删除':'取回编辑',r.row.draft));
  if(mode==='resume'&&before)field('compare').append(card('换入暂存箱',before));
  field('confirm').textContent=r.label=r.copy?'暂存副本':stash?'暂存并关闭':remove?'删除暂存':before?'交换并编辑':'取回编辑';
  field('back').textContent=stash?'继续编辑':'返回';
  controls(r);status();field('back').focus();
 }
 function stash(opener){
  if(!create.open||active)return;
  if(editorBusy()){toast('正在处理当前任务，请稍候。');return;}
  if(!$('#task-goal').value.trim()){$('#task-goal').focus();toast('请先填写任务目标再暂存。');return;}
  clearTimeout(taskJourney.draftTimer);taskJourney.stashing=true;
  const r=begin(opener,true);
  r.copy=!!taskJourney.submission;
  decide(r,'stash');dialog.showModal();field('back').focus();
  function ready(){
   if(!current(r))return;
   r.waiting=taskJourney.draftSaving;
   controls(r);
   if(r.waiting){
    status('正在等待自动保存完成…');
    r.timer=setTimeout(ready,80);return;
   }
   r.revision=!r.copy&&ownsCurrentTaskDraft()?taskJourney.serverRevision:null;
   r.snapshot=taskFormSnapshot();r.draft=taskDraftPayload();
   field('compare').replaceChildren(card('存入暂存箱',r.draft));
   if(unconfirmed?.editor===r.editor&&unconfirmed.scope===r.scope&&unconfirmed.copy===r.copy&&
      equal(unconfirmed.attempt.body.draft,r.draft)){
    r.attempt=unconfirmed.attempt;
    controls(r);status('','上次暂存结果尚未确认。请先核对。');field('check').focus();return;
   }
   status(r.copy?'副本只包含任务设置。':r.revision===null?'已有的自动草稿会保留。':'这份自动草稿将移入暂存箱。其他窗口刚保存的新版本会保留。');
  }
  ready();
 }
 function done(r,data){
  const {body}=r.attempt;
  r.attempt=null;r.data=data;
  const latest=applyTaskDraftReceipt(data.active,r.workspace);
  if(body.action==='stash'){
   unconfirmed=null;
   if(!data.items.some(i=>i.id===body.request_id)||taskFormSnapshot()!==r.snapshot){
    close();toast('暂存已完成，内容随后有变化。当前表单已保留，请核对。');return;
   }
   if(r.copy){
    close();
    taskJourney.submissionIssue??={message:'已保存副本，请核对原提交结果。'};
    renderTaskSubmission();
    toast('副本已存入任务暂存箱，原提交编号已保留。');
    const review=$('#task-submission-review');
    review?.focus({preventScroll:true});
    review?.scrollIntoView({block:'nearest',behavior:'instant'});return;
   }
   clearTimeout(taskJourney.draftTimer);
   r.discardEditor=true;
   taskRecovery.finish();
   taskJourney.initial='';taskJourney.ownsDraft=false;taskJourney.draftDirty=false;
   taskJourney.draftIssue=null;taskJourney.sourceRun=null;taskJourney.returnToTask=false;
   close(false);create.close();
   toast(!latest||data.active.draft?'已存入任务暂存箱，现有自动草稿已保留。':'已存入任务暂存箱。');
   return;
  }
  if(body.action==='remove'){
   directory(r,'已删除这份暂存。');
   (field('list').querySelector('[aria-pressed=true]')||field('search')).focus();return;
  }
  if(!latest||data.active.revision!==data.receipt.revision||!canResume(r)){
   directory(r,'取回已完成。当前草稿或编辑状态随后有变化，请回工作台核对。');
   field('search').focus();return;
  }
  close(false);
  void newTask({restoreDraft:true,shelfRevision:data.active.revision},commandFocusTarget(r.opener));
 }
 async function write(r,verify=false){
  if(!r.mode||r.request||r.waiting||(!r.attempt&&verify))return;
  if(!r.attempt){
   if(r.mode==='resume'&&!canResume(r))return;
   if(r.editor&&((r.copy?editorBusy()||!taskJourney.submission:pending())||taskFormSnapshot()!==r.snapshot)){
    status('','表单状态已变化，请回到编辑器重新核对。');return;
   }
   const body={action:r.mode,request_id:crypto.randomUUID()};
   if(r.editor){body.draft=r.draft;body.revision=r.revision;}
   else{body.id=r.row.id;if(r.mode==='resume')body.revision=r.data.active.revision;}
   r.attempt={body,before:r.data?.active.draft,item:r.row};
  }else if(!verify&&!r.canRetry)return;
  r.canRetry=false;
  status(verify?'正在核对上次操作…':'正在保存…');
  let data;
  try{
   data=await request(r,verify?undefined:r.attempt.body,verify);
   if(!current(r))return;
   r.request=null;
   if(verify&&validate(data)){
    r.canRetry=true;field('confirm').textContent='按原编号重试';controls(r);
    status('暂未查到回执。可稍后再核对，或按原编号重试同一次操作。');field('check').focus();
    return;
   }
   if(!validate(data,r.attempt))throw Error();
  }catch(error){
   if(!current(r))return;
   r.request=null;
   if([401,403,410].includes(error.status)){close(false);toast('会话已变化，请刷新后核对暂存结果。');return;}
   if(!verify&&[400,409,422].includes(error.status)){
    r.attempt=null;field('confirm').textContent=r.label;
    if(error.status===409&&!r.editor){
     directory(r);field('search').focus();void load(r,'内容已变化，请重新核对后再操作。');return;
    }
    controls(r);status('',error.message);field('back').focus();return;
   }
   controls(r);status('','还不能确认结果。请先核对，核对时不会再次写入。');field('check').focus();return;
  }
  done(r,data);
 }
 function back(r){
  if(r.request&&r.attempt)return;
  if(!r.mode||r.editor){close();return;}
  const uncertain=!!r.attempt;
  r.attempt=null;directory(r);
  if(uncertain){field('search').focus();void load(r,'上次操作未核对，请检查当前暂存和自动草稿。');}
  else (field('list').querySelector('[aria-pressed=true]')||field('search')).focus();
 }
 document.addEventListener('click',event=>{
  const b=event.target.closest('button');if(!b)return;
  if(b.id==='workbench-task-shelf'){open(b);return;}
  if(b.id==='task-stash'){stash(b);return;}
  const r=active;if(!r||!current(r)||!dialog.contains(b))return;
  if(b.id==='task-shelf-close'){if(!r.request||!r.attempt)close();return;}
  if(b.dataset.shelfId){select(r,r.rows.find(item=>item.id===b.dataset.shelfId),true);return;}
  if(r.request)return;
  switch(b.id){
   case 'task-shelf-refresh':void load(r);break;
   case 'task-shelf-back':back(r);break;
   case 'task-shelf-remove':decide(r,'remove');break;
   case 'task-shelf-resume':
    if(!canResume(r))return;
    decide(r,'resume');if(!r.data.active.draft)void write(r);
    break;
   case 'task-shelf-confirm':void write(r);break;
   case 'task-shelf-check':void write(r,true);break;
  }
 });
 dialog.addEventListener('input',event=>{
  if(!active||event.target!==field('search'))return;
  active.query=event.target.value.trim().toLowerCase();rows(active);
 });
 dialog.addEventListener('keydown',event=>{
  const r=active;if(!r||r.mode||!r.row||event.isComposing)return;
  const index=r.rows.indexOf(r.row),key=event.key;
  if(event.target===field('search')&&['ArrowDown','Enter'].includes(key)){
   event.preventDefault();select(r,r.row,true);
  }else if(event.target.dataset.shelfId&&['Home','End','ArrowUp','ArrowDown'].includes(key)){
   event.preventDefault();
   const next=key==='Home'?0:key==='End'?r.rows.length-1:key==='ArrowUp'?index-1:index+1;
   select(r,r.rows[next]||r.row,true);
  }
 });
 dialog.addEventListener('cancel',event=>{event.preventDefault();if(active)back(active);});
 dialog.addEventListener('close',()=>{if(!dialog.open)close();});
 create.addEventListener('close',()=>{if(!create.open)unconfirmed=null;checkScope();});
 window.addEventListener('hashchange',checkScope);
 window.addEventListener('pagehide',()=>close(false));
 window.addEventListener('beforeunload',event=>{if(active?.attempt){event.preventDefault();event.returnValue='';}});
 return {open,checkScope};
})();
