'use strict';

// The active editor always owns a tab draft. Moving a closed draft to this
// browser is explicit. Only a service receipt can establish a successful save.
const directoryDrafts=(()=>{
 const formFor=kind=>$('#'+kind+'-form');
 const dialogFor=kind=>$('#'+kind+'-dialog');
 const openEditors=new Map(), displayed=new Map();
 const label=kind=>kind==='workspace'?'工作空间':'处理领域';
 const initial=kind=>kind==='workspace'?workspaceDialogState.initial:state.domainEditorInitial;
 function setInitial(kind,value){
  if(kind==='workspace')workspaceDialogState.initial=value;
  else state.domainEditorInitial=value;
 }
 function origin(){
  if(!state.meta?.workspace||state.meta.workspace.id!==state.workspaceId)return null;
  return directorySaveOrigin();
 }
 function current(kind,id){
  return (kind==='workspace'?state.workspaces:state.domainCatalog)?.find(item=>item.id===id);
 }
 function refresh(kind,focusId){
  if(state.view!==kind+'s')return;
  state.fingerprint='';render();
  if(!focusId||$('dialog[open]'))return;
  const target=document.getElementById(focusId)||$('#'+kind+'-create');
  target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 function resumeId(entry){return 'directory-resume-'+entry.key;}
 function firstAction(entry,held){
  const action=held?(entry.record?'take':'forget'):(entry.record?'resume':'discard');
  return 'directory-'+action+'-'+entry.key;
 }
 function draftName(kind,entry){
  return entry.record?(entry.record.values.name.trim()||'未命名'+label(kind)):'无法读取的草稿';
 }
 function row(kind,entry,held){
  const record=entry.record,name=draftName(kind,entry);
  const target=record?.id?current(kind,record.id):null;
  const note=!record?'草稿内容已损坏，未载入表单。':record.attempt?'保存结果待核对':
   !record.id?'新建草稿':(!target||target.deleted||target.archived)?'原记录不可用':
   target.revision>record.revision?'已有更新，继续时可对照':'编辑草稿 · v'+record.revision;
  const button=(action,text,style,description=text)=>`<button type="button" class="${style}" id="directory-${action}-${entry.key}"
    data-directory-${action}="${entry.key}" aria-label="${description}，${esc(name)}"${action==='resume'?'':' aria-haspopup="dialog"'}>${text}</button>`;
  const actions=[];
  if(record){
   if(held)actions.push(button('take','取回到本页','button secondary'));
   else actions.push(button('resume',record.attempt?'继续核对':'继续编辑','button secondary'),
    button('hold','移到此浏览器','text-button'));
  }
  actions.push(button(held?'forget':'discard','移除','text-button danger-text',held?'移除浏览器草稿':'移除草稿'));
  return `<li><div><strong>${esc(name)}</strong><p${record?.attempt?' data-pending':''}>${esc(note)}${entry.at?' · '+esc(time(entry.at/1000)):''}</p></div>
   <div>${actions.join('')}</div></li>`;
 }
 function section(kind,scope,held){
  const group=held?kind+'-held':kind;
  let entries;
  try{entries=held?directoryDraftStore.held(scope,kind):directoryDraftStore.list(scope,kind);}
  catch{
   displayed.delete(group);
   const message=held?'暂时无法读取浏览器草稿。请检查网站存储权限。':'暂时无法读取本标签页的草稿。编辑时请保留窗口，或先复制需要保留的文字。';
   return `<p class="inline-error" role="status">${message}</p>`;
  }
  displayed.set(group,{scope,entries});
  if(!entries.length)return '';
  const id=group+'-drafts',title=held?'浏览器草稿':'本页草稿';
  const help=held?'关闭标签页后仍可在此浏览器取回':'仅保留在当前标签页';
  return `<section id="${id}" data-directory-${held?'held':'drafts'}="${kind}" class="directory-drafts" aria-labelledby="${id}-title">
   <header><h2 id="${id}-title">${title} · ${entries.length}</h2><span>${help}</span></header>
   <ul>${entries.map(entry=>row(kind,entry,held)).join('')}</ul></section>`;
 }
 function banner(kind){
  const scope=origin();if(!scope)return '';
  return section(kind,scope,false)+`<div id="${kind}-held-area" class="directory-held-area">${section(kind,scope,true)}</div>`;
 }
 // A change in another tab should never replace the directory search field,
 // interrupt composition, or tear down an editor or its confirmation.
 function syncHeld(event){
  const kind=state.view==='domains'?'domain':state.view==='workspaces'?'workspace':null;
  const scope=kind&&origin(),area=kind&&$('#'+kind+'-held-area');
  if(!scope||!area||event.key!=null&&!event.key.startsWith('directory-held:v1:'+encodeURIComponent(scope)+':'+kind+':'))return;
  const active=area.contains(document.activeElement)?document.activeElement.id:null;
  const scroll=area.querySelector('ul')?.scrollTop||0;
  area.innerHTML=section(kind,scope,true);
  if(scroll&&area.querySelector('ul'))area.querySelector('ul').scrollTop=scroll;
  if(!active)return;
  const button=document.getElementById(active)||area.querySelector('button')||$('#'+kind+'-create');
  button?.focus({preventScroll:true});button?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 window.addEventListener('storage',syncHeld);
 window.addEventListener('pageshow',event=>{if(event.persisted)syncHeld(event);});
 function status(kind,text,error=false,offerCopy=false){
  const box=$('#'+kind+'-draft-status');
  if(box.firstChild?.nodeType!==Node.TEXT_NODE)box.prepend(document.createTextNode(''));
  if(box.firstChild.data!==text)box.firstChild.data=text;
  if(!offerCopy)box.querySelector('button')?.remove();
  box.toggleAttribute('data-error',error);
  box.setAttribute('role',error?'alert':'status');
 }
 function focusStatus(kind){
  const box=$('#'+kind+'-draft-status');box.focus({preventScroll:true});box.scrollIntoView({block:'nearest'});
 }
 function failed(kind,error){
  const conflict=error.code==='conflict';
  status(kind,'未能保留最新草稿。'+error.message,true,conflict);
  // A focused field fires change between pointerdown and click. Leave
  // the copy button in place if that flush reports the same conflict.
  if(!conflict||$('#'+kind+'-draft-status button'))return;
  const copy=document.createElement('button');
  copy.type='button';copy.className='text-button';copy.textContent='另存为新草稿';
  copy.onclick=()=>{
   if(persist(kind,{separate:true}))status(kind,'已另存为新草稿，原草稿保持不变。');
   focusStatus(kind);
  };
  $('#'+kind+'-draft-status').append(copy);
 }
 function isCurrent(editor){
  return editor&&openEditors.get(editor.kind)===editor&&editor.scope&&editor.scope===origin();
 }
 function recordFor(editor){
  const {kind}=editor,form=formFor(kind);
  return {origin:editor.scope,kind,id:form.dataset.id,revision:Number(form.dataset.revision),
          initial:initial(kind),values:directoryValues(kind),attempt:editor.attempt};
 }
 function hasChanges(record){
  return !!record.attempt||record.initial!==directorySubmittedValues(record.kind,record.values);
 }
 function keepEnabled(kind,enabled){
  if(formFor(kind).getAttribute('aria-busy')!=='true')$('#'+kind+'-keep-draft').disabled=!enabled;
 }
 function persist(kind,{separate=false,force=false}={}){
  const editor=openEditors.get(kind);if(!editor)return false;
  clearTimeout(editor.timer);
  if(!isCurrent(editor)){
   status(kind,'当前身份或来源空间已变化。草稿未更新，请先复制需要保留的文字。',true);return false;
  }
  const record=recordFor(editor),changed=hasChanges(record);
  keepEnabled(kind,changed);
  try{
   if(!changed){
    if(editor.entry)directoryDraftStore.remove(editor.scope,kind,editor.entry);
    editor.entry=null;
    status(kind,'输入会自动保留在当前标签页。');return true;
   }
   if(force||separate||!editor.entry||JSON.stringify(editor.entry.record)!==JSON.stringify(record)){
    editor.entry=directoryDraftStore.write(record,separate?null:editor.entry);
   }
   status(kind,record.attempt?'原提交和本页输入已保留。重新打开草稿后可核对保存结果。':
    '草稿已保留在本页。关闭标签页前，可在'+label(kind)+'目录选择「移到此浏览器」。');
   return true;
  }catch(error){failed(kind,error);return false;}
 }
 function changed(kind){
  const editor=openEditors.get(kind);if(!editor||!dialogFor(kind).open)return;
  clearTimeout(editor.timer);
  keepEnabled(kind,hasChanges(recordFor(editor)));
  if(!editor.entry)return persist(kind);
  editor.timer=setTimeout(()=>{if(openEditors.get(kind)===editor)persist(kind);},150);
 }
 function track(kind,attempt=null){
  const editor=openEditors.get(kind);if(!editor)return;
  // Flush before POST. A reload can win the race with the response, even
  // when the browser never sees an exception or a confirmation.
  editor.attempt=attempt;persist(kind);
 }
 function maySubmit(kind){
  if(isCurrent(openEditors.get(kind)))return true;
  status(kind,'当前身份或来源空间已变化。请先复制输入，再返回原工作空间。',true);
  focusStatus(kind);return false;
 }
 function finish(kind){
  const editor=openEditors.get(kind);if(!editor)return;
  clearTimeout(editor.timer);openEditors.delete(kind);
  if(!editor.entry)return;
  try{directoryDraftStore.remove(editor.scope,kind,editor.entry);}
  catch(error){
   // A concurrent edit must survive even if this request already committed.
   setTimeout(()=>{if(origin()===editor.scope)toast('原草稿未移除。'+error.message);},0);
  }
 }
 function start(kind,entry=null){
  const form=formFor(kind),record=entry?.record;
  const editor={kind,scope:origin(),entry,attempt:record?.attempt||null};
  clearTimeout(openEditors.get(kind)?.timer);openEditors.set(kind,editor);
  keepEnabled(kind,!!record);
  status(kind,record?.attempt?'已恢复草稿，尚未重新发送。':record?
   '已恢复本页草稿。核对内容后可继续编辑。':'输入会自动保留在当前标签页。');
  if(!record)return;
  form.dataset.id=record.id;form.dataset.revision=String(record.revision);
  $('#'+kind+'-dialog-title').textContent=record.id?'编辑'+label(kind):kind==='workspace'?'创建工作空间':'新建处理领域';
  for(const [key,value] of Object.entries(record.values))directoryInput(kind,key).value=value;
  setInitial(kind,record.initial);directoryReset(kind);
  if(record.attempt){
   // Never restore retry eligibility from storage. A previously missing
   // request may have committed since the last lookup.
   directorySaveProblem(kind,record.attempt,Error('已恢复原提交和本页输入。'));return;
  }
  if(!record.id)return;
  const latest=current(kind,record.id);
  if(!latest||latest.deleted||latest.archived||latest.revision<record.revision){
   form.directoryConflict=true;$('#'+kind+'-save').disabled=true;
   const reason=latest?.archived?'领域已归档':latest?.deleted?'空间已删除':'原版本不可用';
   directoryNotice(kind,reason,'已保留草稿内容。请先复制需要的文字，或保留草稿并关闭，恢复原记录后再继续。');
  }else if(latest.revision>record.revision){
   directoryCompare(kind,latest,record.initial,value=>setInitial(kind,value),'当前版本已有更新');
  }
 }
 function keep(kind){
  const editor=openEditors.get(kind),dialog=dialogFor(kind),form=formFor(kind);
  if(!editor||!dialog.open||form.getAttribute('aria-busy')==='true')return;
  if(!persist(kind,{force:true})){focusStatus(kind);return;}
  if(!editor.entry)return;
  openEditors.delete(kind);form.refreshOnClose=false;
  dialog.directoryOpening=null;dialog.domainDirectoryOpening=null;
  dialog.close();refresh(kind,resumeId(editor.entry));
  if(state.view!==kind+'s')toast('草稿已保留，可从'+label(kind)+'目录继续。');
 }
 function discard(kind){
  finish(kind);formFor(kind).refreshOnClose=true;
 }
 function confirmChange(kind,entry,action){
  const hold=action==='hold',take=action==='take',forget=action==='forget';
  const title=hold?'将草稿移到此浏览器？':take?'将草稿取回到本页？':
   forget?'移除这份浏览器草稿？':'移除这份'+label(kind)+'草稿？';
  const body=document.createElement('div'),name=document.createElement('strong'),intro=document.createElement('p');
  body.dataset.directoryPrompt=action;
  name.textContent=draftName(kind,entry);
  intro.textContent=hold?'草稿将以明文保存在此浏览器中，请勿在公用电脑上保留敏感信息。关闭标签页后，用同一地址和账号回到原工作空间即可取回。':
   take?'取回后，草稿只留在本标签页。关闭前请保存更改，或再次移到此浏览器。':
   forget?'此浏览器的所有标签页都会失去这份草稿。已保存的记录会保留。':
   '此操作会移除当前标签页的这份草稿。已保存的记录会保留。';
  body.append(intro,name);
  if(entry.record?.attempt){
   const warning=document.createElement('p');
   warning.textContent=hold||take?'原提交和后续修改会一起移动。取回后请先核对保存结果。':
    '原请求可能已保存。移除会丢弃输入和核对入口，无法撤回已提交的内容。';
   body.append(warning);
  }
  if(entry.record){
   body.append(directoryRecordDetails(kind,entry.record.values,'查看草稿内容'));
   if(entry.record.attempt)body.append(directoryRecordDetails(kind,entry.record.attempt.data,'查看原提交'));
  }
  return confirmDialogDiscard($('#content'),title,body,
   {action:hold?'移到此浏览器':take?'取回到本页':'移除草稿',cancel:'取消',danger:!hold&&!take});
 }
 const actions=['resume','discard','hold','take','forget'];
 async function act(button){
  const section=button.closest('.directory-drafts'),held=section?.hasAttribute('data-directory-held');
  const kind=held?section.dataset.directoryHeld:section?.dataset.directoryDrafts;
  const group=displayed.get(held?kind+'-held':kind),action=actions.find(k=>button.hasAttribute('data-directory-'+k));
  if(!group||!action||group.scope!==origin()||$('dialog[open]'))return;
  const key=button.getAttribute('data-directory-'+action),{scope,entries}=group;
  const index=entries.findIndex(item=>item.key===key),entry=entries[index];
  if(!entry)return;
  const route=state.routeVersion;
  const active=()=>scope===origin()&&route===state.routeVersion&&state.view===kind+'s'&&!$('dialog[open]');
  try{
   if(action==='resume'){
    const fresh=directoryDraftStore.read(scope,kind,key);
    if(!fresh?.record||JSON.stringify(fresh)!==JSON.stringify(entry)){
     refresh(kind,resumeId(entry));toast('草稿已变化，请重新选择。');return;
    }
    if(kind==='workspace')openWorkspace(null,fresh);else openDomainEditor(null,fresh);
    return;
   }
   const confirmed=await confirmChange(kind,entry,action);
   if(!active())return;
   if(!confirmed){
    const back=document.getElementById(button.id)||$('#'+kind+'-held-area button')||$('#'+kind+'-create');
    back?.focus({preventScroll:true});back?.scrollIntoView({block:'nearest',behavior:'instant'});return;
   }
   if(action==='take'||action==='hold'){
    await directoryDraftStore.move(scope,kind,entry,!held,active);
    if(active())refresh(kind,firstAction(entry,!held));
    return;
   }
   if(held)await directoryDraftStore.removeHeld(scope,kind,entry,active);
   else directoryDraftStore.remove(scope,kind,entry);
   if(!active())return;
   const next=entries[index+1]||entries[index-1];
   refresh(kind,next?firstAction(next,held):kind+'-create');
  }catch(error){
   if(active()){refresh(kind,button.id);toast(error.message);}
  }
 }
 for(const kind of ['workspace','domain']){
  const form=formFor(kind),dialog=dialogFor(kind);
  form.addEventListener('input',()=>changed(kind));
  form.addEventListener('change',()=>persist(kind));
  $('#'+kind+'-keep-draft').addEventListener('click',()=>keep(kind));
  dialog.addEventListener('close',()=>{
   if(dialog.open||!openEditors.has(kind))return;
   const editor=openEditors.get(kind);
   const update=editor.entry||hasChanges(recordFor(editor));
   persist(kind);openEditors.delete(kind);if(update)refresh(kind);
  });
 }
 function flush(){
  for(const [kind] of openEditors)if(dialogFor(kind).open)persist(kind);
 }
 window.addEventListener('pagehide',flush);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)flush();});
 document.addEventListener('click',event=>{
  const button=event.target.closest('.directory-drafts button');
  if(button)void act(button);
 });
 return {banner,start,track,persist,maySubmit,finish,discard};
})();
