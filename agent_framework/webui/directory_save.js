'use strict';

// A retry never serializes the (possibly changed) form a second time.
// A quick-create attempt can also return from the current tab's agent draft.
function directorySaveOrigin(){
 const {tenant,principal,workspace}=state.meta;
 return JSON.stringify([tenant,principal,workspace.id,workspace.project_id,workspace.created_at]);
}
function directorySaveAttempt(kind,id,data,workspace){
 const requestId='save-'+crypto.randomUUID().replaceAll('-','');
 return Object.freeze({kind,id,data:Object.freeze({...data}),workspace,requestId,origin:directorySaveOrigin()});
}
function directorySaveRecord(attempt,record){
 if(!record||typeof record.id!=='string'||!Number.isSafeInteger(record.revision)||record.revision<1)return false;
 if(attempt.kind==='domain')return /^domain-[a-f0-9]{24}$/.test(record.id)&&
  ['name','description','work_method'].every(key=>typeof record[key]==='string');
 return /^workspace-(?:default|(?:legacy-)?[a-f0-9]{16})$/.test(record.id)&&
  ['name','business','scenario','description','project_id'].every(key=>typeof record[key]==='string')&&
  Number.isFinite(record.created_at)&&Number.isFinite(record.updated_at)&&typeof record.deleted==='boolean';
}
function directorySaveMatches(attempt,saved){
 const {kind,id,data}=attempt;
 if(!directorySaveRecord(attempt,saved)||saved.deleted||saved.archived)return false;
 if(id&&(saved.id!==id||saved.revision!==data.revision+1))return false;
 // Creating an identical domain can select an existing active revision.
 if(!id&&kind==='workspace'&&(saved.revision!==1||!/^workspace-[a-f0-9]{16}$/.test(saved.id)))return false;
 return Object.entries(data).every(([key,value])=>key==='revision'||
  saved[key]===value.replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu,''));
}
function directorySaveCurrentMatches(attempt,saved,current){
 if(current===null)return true;
 if(!directorySaveRecord(attempt,current)||current.id!==saved.id||current.revision<saved.revision)return false;
 if(attempt.kind==='domain'&&typeof current.archived!=='boolean')return false;
 if(attempt.kind==='workspace'&&(current.project_id!==saved.project_id||current.created_at!==saved.created_at))return false;
 return current.revision!==saved.revision||directorySaveMatches(attempt,current);
}
async function directorySaveRequest(attempt,action){
 if(!['save','review','retry'].includes(action))throw Error('保存操作无效。');
 const {kind,id,data,workspace,requestId}=attempt;
 const path=kind==='workspace'?'/api/workspaces':'/api/agent-domains';
 const invalid=()=>Error('收到的保存结果与原提交不符。');
 let reviewing=action==='review';
 try{
  if(attempt.origin!==directorySaveOrigin()||workspace!==state.workspaceId||workspace!==state.meta.workspace.id)
   throw Error('当前身份或工作空间来源已变化。请返回原工作空间核对。');
  if(!reviewing){
   const body={...data,request_id:requestId};
   const response=await api(path+(id?'/'+encodeURIComponent(id):''),body,15000,true,{workspace,payload:JSON.stringify(body)});
   if(response?.request_id!==requestId||('replayed' in response&&response.replayed!==true))throw invalid();
   const {request_id,replayed,...saved}=response;
   if(!directorySaveMatches(attempt,saved))throw invalid();
   if(!replayed)return {saved,current:saved};
   // A delayed first request can commit between a negative lookup and retry.
   reviewing=true;
  }
  const receipt=await api(path+'/save-requests/'+requestId,undefined,15000,true,{workspace});
  if(receipt?.request_id!==requestId||!directorySaveMatches(attempt,receipt.saved)||
     !directorySaveCurrentMatches(attempt,receipt.saved,receipt.current))throw invalid();
  return receipt;
 }catch(error){
  if(action==='review'&&error.status===404&&error.code==='directory_save_missing')error.directoryIssue='missing';
  else if(reviewing||!error.status||error.status===408||error.status>=500||
          (action==='retry'&&![400,409,422].includes(error.status)))error.directoryIssue='unknown';
  throw error;
 }
}

const directoryEditorFields={
 workspace:{name:'空间名称',business:'所属业务',scenario:'使用场景',description:'空间说明'},
 domain:{name:'领域名称',description:'用途说明',work_method:'工作方式'}
};
function directoryInput(kind,key){return $('#'+kind+'-'+(key==='work_method'?'method':key));}
function directoryValues(kind){
 return Object.fromEntries(Object.keys(directoryEditorFields[kind]).map(key=>[key,directoryInput(kind,key).value]));
}
function directorySubmittedValues(kind,record){
 return JSON.stringify(Object.keys(directoryEditorFields[kind]).map(key=>record[key]));
}
// Read the same baseline as the save dialog. A draft or conflict merge can
// replace it while the form is open. The preview never owns the editable values.
function showDirectoryPreview(kind){
 const form=$('#'+kind+'-form'),panel=$('#'+kind+'-preview'),dialog=form.closest('dialog');
 const fields=Object.entries(directoryEditorFields[kind]);
 if(!panel.childElementCount){
  panel.innerHTML=`<div class="directory-preview-head">${icon('list')}<h3>保存前核对</h3></div>
   <p class="directory-preview-meta"></p>
   ${fields.map(([key,label])=>`<section data-preview-field="${key}">
    <h4>${label}<span></span></h4><p></p>
    <details hidden><summary>查看原值<span class="sr-only">（${label}）</span></summary><div tabindex="0" role="region" aria-label="${label}原值"></div></details>
   </section>`).join('')}`;
  form.addEventListener('input',()=>showDirectoryPreview(kind));
  dialog.addEventListener('close',()=>{
   if(dialog.open)return;
   for(const detail of panel.querySelectorAll('details'))detail.open=false;
   for(const node of panel.querySelectorAll('p,[role=region]'))node.textContent='';
  });
 }
 const base=JSON.parse(kind==='workspace'?workspaceDialogState.initial:state.domainEditorInitial);
 const editing=!!form.dataset.id;
 let changes=0,missing=0;
 fields.forEach(([key],index)=>{
  const input=directoryInput(kind,key),value=input.value,original=base[index]||'';
  const block=panel.querySelector('[data-preview-field="'+key+'"]'),details=block.querySelector('details');
  const dirty=editing&&original!==value,empty=!value.trim(),required=empty&&input.required;
  if(dirty)changes++;
  if(required)missing++;
  block.querySelector('h4 span').textContent=required?'待填写':dirty?'已修改':'';
  block.querySelector('p').textContent=empty?'未填写':value;
  block.classList.toggle('is-empty',empty);
  block.classList.toggle('is-changed',dirty);
  if(!dirty)details.open=false;
  details.hidden=!dirty;
  const before=details.querySelector('div');
  const originalText=original||'未填写';
  if(before.textContent!==originalText)before.textContent=originalText;
 });
 const summary=editing?'基于 v'+form.dataset.revision+' · '+(changes?'已修改 '+changes+' 项':'尚未修改'):
  missing?'还需填写 '+missing+' 项必填内容':'必填内容已填写';
 panel.querySelector('.directory-preview-meta').textContent=summary;
}
function directoryRecordDetails(kind,record,label){
 const details=document.createElement('details'),summary=document.createElement('summary');
 summary.textContent=label;details.append(summary);
 const list=document.createElement('dl');
 for(const [key,title] of Object.entries(directoryEditorFields[kind])){
  const term=document.createElement('dt'),value=document.createElement('dd');
  term.textContent=title;value.textContent=record[key]||'未填写';list.append(term,value);
 }
 details.append(list);return details;
}
function directoryNotice(kind,heading,message,...extras){
 const panel=$('#'+kind+'-recovery'),title=document.createElement('strong'),body=document.createElement('p');
 title.textContent=heading;body.textContent=message;
 panel.replaceChildren(title,body,...extras);panel.hidden=false;
 panel.focus({preventScroll:true});panel.scrollIntoView({block:'start',behavior:'instant'});
}
function directoryReset(kind){
 const form=$('#'+kind+'-form'),button=$('#'+kind+'-save'),panel=$('#'+kind+'-recovery');
 form.pendingSave=null;form.directoryConflict=null;
 button.disabled=false;button.formNoValidate=false;button.removeAttribute('aria-describedby');
 button.textContent=form.dataset.id?'保存更改':kind==='workspace'?'创建工作空间':'创建领域';
 panel.hidden=true;panel.replaceChildren();
}
function directorySaveProblem(kind,attempt,error){
 const form=$('#'+kind+'-form'),button=$('#'+kind+'-save'),missing=error.directoryIssue==='missing';
 form.pendingSave={attempt,action:missing?'retry':'review'};
 button.formNoValidate=true;
 directoryPendingNotice(kind,button,attempt,error,()=>{form.pendingSave.action='review';form.requestSubmit(button);});
}
function directoryPendingNotice(kind,button,attempt,error,reviewAgain){
 const missing=error.directoryIssue==='missing';
 button.textContent=missing?'重试原保存':'核对保存结果';
 button.setAttribute('aria-describedby',kind+'-recovery');
 const extras=[directoryRecordDetails(attempt.kind,attempt.data,'查看原提交')];
 if(missing){
  const review=document.createElement('button');review.type='button';review.className='text-button';review.textContent='再次核对';
  review.onclick=reviewAgain;extras.push(review);
 }
 directoryNotice(kind,missing?'暂未查到保存记录':'保存结果待核对',
  missing?'原请求可能仍在处理。重试只发送原提交，本页后续修改会保留。':
  pageReadMessage(error)+' 核对只读取保存记录，不会重复提交。',...extras);
}
function directorySaveError(kind,error){
 const message=$('#'+kind+'-error');
 if(/同名/.test(error.message)){
  const field=directoryInput(kind,'name');
  showStructuredFieldError(field,error.message+(kind==='workspace'?'，请换一个名称。':''));field.focus();
 }else{
  message.textContent=pageReadMessage(error);message.hidden=false;message.focus();
 }
}

// After a lost reply, local edits belong to the saved object. Never turn them
// into another create or silently move them onto a newer server revision.
function directoryKeepEdits(kind,attempt,saved,current,setInitial){
 const form=$('#'+kind+'-form'),button=$('#'+kind+'-save');
 const original=directorySubmittedValues(kind,attempt.data);
 if(current&&original===directorySubmittedValues(kind,directoryValues(kind)))return false;
 form.dataset.id=saved.id;form.dataset.revision=String(saved.revision);
 $('#'+kind+'-dialog-title').textContent=kind==='workspace'?'编辑工作空间':'编辑处理领域';
 setInitial(original);directoryReset(kind);showDirectoryPreview(kind);
 if(!current||current.deleted||current.archived){
  button.disabled=true;form.directoryConflict=true;
  directoryNotice(kind,'原提交已保存','这条记录'+(!current?'已不可用':current.deleted?'已删除':'已归档')+'。请复制需要保留的文字，返回目录查看当前状态。');
 }else if(current.revision>saved.revision){
  directoryCompare(kind,current,original,setInitial,'原提交已保存，随后又有更新');
 }else{
  directoryNotice(kind,'原提交已保存','本页后续修改还未保存。确认后点「保存更改」即可更新同一条记录。');
 }
 return true;
}
function directoryCompare(kind,current,initial,setInitial,title){
 const form=$('#'+kind+'-form'),button=$('#'+kind+'-save'),base=JSON.parse(initial);
 form.directoryConflict=true;button.disabled=true;
 const details=directoryRecordDetails(kind,current,'查看当前版本 v'+current.revision);
 details.open=true;
 const merge=document.createElement('button');merge.type='button';merge.className='button secondary';
 merge.dataset.directoryMerge='';merge.textContent='合并到表单';
 merge.onclick=()=>{
  // Recompute using the text at click time. A user may have continued typing
  // while comparing. Only replace fields still equal to the editing baseline.
  const conflicts=[];
  Object.entries(directoryEditorFields[kind]).forEach(([key,title],index)=>{
   const field=directoryInput(kind,key);
   if(field.value===base[index]){
    field.value=current[key];clearStructuredFieldError(field,true);
   }else if(current[key]!==base[index]&&current[key]!==field.value)conflicts.push(title);
  });
  setInitial(directorySubmittedValues(kind,current));form.dataset.revision=String(current.revision);
  showDirectoryPreview(kind);
  directoryReset(kind);
  directoryDrafts.track(kind);
  details.open=conflicts.length>0;
  const notice=conflicts.length?'双方都改过「'+conflicts.join('」「')+'」，已保留本页内容。请核对后再保存。':
   '已带入另一页的修改。请核对表单后再保存。';
  directoryNotice(kind,'已合并到表单，尚未提交',notice,details);
 };
 directoryNotice(kind,title,'合并会带入本页未改过的字段。双方都改过的字段保留本页输入。合并后请再确认保存。',details,merge);
}
function directoryVersionConflict(kind,attempt,{active,setBusy,initial,setInitial,apply}){
 const form=$('#'+kind+'-form'),error=$('#'+kind+'-error');
 form.directoryConflict=true;$('#'+kind+'-save').disabled=true;
 const compare=document.createElement('button');compare.type='button';compare.className='button secondary';
 compare.textContent='核对当前版本';compare.id=kind+'-compare';
 const show=message=>{
  directoryNotice(kind,'另一页已更新',message,compare);
  error.textContent='本次更改未保存。请先核对当前版本。';error.hidden=false;error.focus();
 };
 show('本页输入已保留。核对后，可以将另一页的修改合并到表单。');
 compare.onclick=async()=>{
  if(!active())return;
  const context={workspace:attempt.workspace};
  setBusy(true);const unlock=lockFormSubmission(form);
  compare.textContent='正在核对…';error.hidden=true;
  let current,failure;
  try{
   if(kind==='workspace')current=await api('/api/workspaces/'+encodeURIComponent(attempt.id),undefined,15000,true,context);
   else{
    const catalog=await api('/api/agent-domains?include_archived=1',undefined,15000,true,context);
    current=catalog?.domains?.find(record=>record.id===attempt.id);
   }
   if(!directorySaveRecord(attempt,current)||current.id!==attempt.id||current.revision<=attempt.data.revision||
     (kind==='domain'&&typeof current.archived!=='boolean'))throw Error('暂时无法确认最新版本。');
  }catch(e){failure=e;}
  finally{unlock();setBusy(false);compare.textContent='核对当前版本';}
  if(!active()||!form.closest('dialog').open)return;
  if(failure){show(pageReadMessage(failure)+' 本页输入已保留，请稍后再试。');return;}
  const latest=apply(current);form.refreshOnClose=true;
  if(latest.archived||latest.deleted){
   directoryNotice(kind,latest.deleted?'空间已删除':'领域已归档','请复制需要保留的文字，返回目录查看当前状态。');
   return;
  }
  directoryCompare(kind,latest,initial,setInitial,'本页更改尚未保存');
 };
}
async function submitDirectoryEditor(kind,editor){
 const {valid,active,setBusy,setInitial,apply,complete}=editor;
 const form=$('#'+kind+'-form'),button=$('#'+kind+'-save');
 if(form.directoryConflict||!directoryDrafts.maySubmit(kind)||(!form.pendingSave&&!valid()))return;
 const id=form.dataset.id,data=directoryValues(kind);
 if(id||kind==='workspace')data.revision=Number(form.dataset.revision);
 const {attempt,action}=form.pendingSave||{attempt:directorySaveAttempt(kind,id,data,state.workspaceId),action:'save'};
 directoryDrafts.track(kind,attempt);
 setBusy(true);$('#'+kind+'-error').hidden=true;
 const unlock=lockFormSubmission(form),label=button.textContent;
 button.textContent=action==='review'?'正在核对…':'正在保存…';button.setAttribute('aria-busy','true');
 let outcome,failure;
 try{outcome=await directorySaveRequest(attempt,action);}
 catch(error){failure=error;}
 finally{unlock();setBusy(false);button.removeAttribute('aria-busy');button.textContent=label;}
 if(!active()||!form.closest('dialog').open)return;
 if(failure){
  if(failure.directoryIssue)directorySaveProblem(kind,attempt,failure);
  else{
   directoryReset(kind);
   if(failure.status===409&&attempt.id&&!/同名|保存编号/.test(failure.message))directoryVersionConflict(kind,attempt,editor);
   else directorySaveError(kind,failure);
  }
  directoryDrafts.track(kind,form.pendingSave?.attempt);
  return;
 }
 const {saved,current}=outcome,latest=current?apply(current):null;
 directoryReset(kind);
 if(directoryKeepEdits(kind,attempt,saved,latest,setInitial)){
  directoryDrafts.track(kind);
  form.refreshOnClose=true;
  return;
 }
 directoryDrafts.finish(kind);
 form.refreshOnClose=false;
 complete(saved,latest,!attempt.id);
}
for(const kind of ['workspace','domain']){
 const form=$('#'+kind+'-form');
 form.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.isComposing&&event.target.matches('input')&&form.pendingSave?.action==='retry'){
   event.preventDefault();$('#'+kind+'-save').focus();
  }
 });
 $('#'+kind+'-dialog').addEventListener('close',event=>{
  if(event.target.open)return;
  directoryReset(kind);
  if(form.refreshOnClose&&state.view===kind+'s'){state.fingerprint='';render();}
  form.refreshOnClose=false;
 });
}
