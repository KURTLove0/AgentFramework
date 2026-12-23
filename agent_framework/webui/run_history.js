'use strict';

function runHistoryEmpty(total){
 if(total>0)return `<div class="empty">${icon('list')}<h3>当前页没有记录</h3><p>记录状态或位置已变化，仍有 ${total} 条匹配记录。</p><button type="button" id="run-empty-first" class="button secondary" data-run-history="first">返回第一页</button></div>`;
 const rows=runStatusRows(),scope=state.runVisibility||'active',favorites=state.runFavorites==='only';
 const filtered=runFilterChips().some(([key])=>key!=='visibility');
 const archived=rows.reduce((sum,row)=>sum+row.archived,0);
 const allArchived=rows.length>0&&rows.every(row=>!row.active);
 let title=favorites?'没有匹配的收藏任务':'没有匹配的运行';
 let detail=favorites?'可调整筛选条件，或在任务详情点击“收藏任务”。':'调整搜索词或筛选条件后重试。';
 let target='',label='';
 if(scope==='active'&&allArchived){
  title='当前工作空间的任务均已归档';
  detail=`共 ${archived} 个已归档任务。${filtered?'切换范围会保留当前筛选条件。':'可以在归档列表中查看或恢复任务。'}`;
  target='archived';label=filtered?'在已归档任务中查找':'查看已归档任务';
 }else if(scope==='archived'&&rows.length&&!archived){
  title='还没有已归档任务';
  detail=filtered?'切换到未归档任务会保留当前筛选条件。':'任务归档后会显示在这里。';
  target='active';label=filtered?'在未归档任务中查找':'查看未归档任务';
 }else if(filtered&&((scope==='active'&&archived)||(scope==='archived'&&rows.some(row=>row.active)))){
  target='all';label='在全部任务中查找';
  detail='可以保留当前筛选条件，在未归档和已归档任务中一起查找。';
 }else if(!hasRunFilters()){
  title='还没有运行记录';detail='任务创建后，执行状态与结果会显示在这里。';
 }
 // render() restores focus by ID. A new archive target is a different
 // action, even if its button now occupies the same position.
 const changeScope=target?`<button type="button" id="run-empty-scope-${target}" class="button secondary" data-run-expand-scope="${target}">${label}</button>`:'';
 const fallback=hasRunFilters()?'<button type="button" id="run-empty-clear" class="button secondary" data-action="clear-filter">清除筛选</button>':'<button type="button" id="run-empty-new" class="button secondary" data-action="new">新建任务</button>';
 return `<div class="empty">${filtered?emptyIllustration('search'):archiveArtwork()}<h3>${title}</h3><p>${detail}</p><div class="run-empty-actions">${changeScope}${target==='active'&&!filtered?'':fallback}</div></div>`;
}
function showFilteredRunHistory(){
 refreshRunList();
 const heading=$('#runs-heading');
 heading?.focus({preventScroll:true});heading?.scrollIntoView({block:'start',behavior:'instant'});
}
document.addEventListener('click',event=>{
 const scope=event.target.closest('[data-run-expand-scope]')?.dataset.runExpandScope;
 if(!scope||state.view!=='runs'||state.selected)return;
 state.runVisibility=scope;
 showFilteredRunHistory();
});
function runFilterEditing(){
 return state.view==='runs'&&!state.selected&&!!$('#content .run-list-panel .select-trigger[aria-expanded="true"]');
}

const runDateOptions={today:'今天',yesterday:'昨天',week:'近 7 天',month:'近 30 天'};
// Keep the overview and filters on the same local calendar across DST changes.
function runCalendarDay(now,offset=0){
 const date=new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset,12);
 return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
function runDateRange(key,now=new Date()){
 const localDay=offset=>runCalendarDay(now,offset);
 if(!Object.hasOwn(runDateOptions,key))return {runAfter:'',runBefore:''};
 return {runAfter:localDay({today:0,yesterday:-1,week:-6,month:-29}[key]),runBefore:localDay(key==='yesterday'?-1:0)};
}
function matchingRunDate(after,before,now=new Date()){
 if(!after||!before)return '';
 return Object.keys(runDateOptions).find(key=>{
  const {runAfter,runBefore}=runDateRange(key,now);
  return runAfter===after&&runBefore===before;
 })||'';
}
function runDateShortcuts({after,before}){
 const active=after||before?matchingRunDate(after,before):'all';
 return `<div class="run-date-choices" role="group" aria-label="按创建日期快捷筛选">
  <span>创建日期</span>${Object.entries({all:'不限日期',...runDateOptions}).map(([key,label])=>
   `<button type="button" id="run-date-${key}" data-run-date="${key}" aria-pressed="${active===key}">${label}</button>`).join('')}
 </div>`;
}
function focusRunDate(){
 state.runFiltersOpen=true;saveRunHistoryEntry();renderRunHistory();
 $('#run-after')?.focus();
}
document.addEventListener('click',event=>{
 if(event.target.closest('#run-fix-date'))return focusRunDate();
 const choice=event.target.closest('[data-run-date]');
 if(!choice||state.view!=='runs'||state.selected)return;
 const key=choice.dataset.runDate;
 Object.assign(state,runDateRange(key),{runDateDraft:null});
 refreshRunList();
 document.getElementById(choice.id)?.focus();
});


// Presets contain explicitly saved query fields only. History owns cursors,
// scroll positions and requests. Applying a preset always reads the first page.
const runSortLabels={created_desc:'最近创建',created_asc:'最早创建',updated_desc:'最近更新',updated_asc:'最早更新'};
let runPresetsSession=null;
function runPresetKey(){
 if(!state.meta?.tenant||!state.meta.principal||!state.workspaceId)return null;
 return 'agent-run-presets:v1:'+runHistoryScope();
}
function runPresetQuery(){
 const {runCursor,runCursorStack,...query}=runHistoryQuery();
 return query;
}
function validPresetQuery(query){return runPresetFile.validQuery(query);}
function runPresetRaw(key){
 try{return localStorage.getItem(key);}
 catch{throw Error('无法读取常用筛选，请检查浏览器的本地存储权限后重试。');}
}
function readRunPresets(key,raw=runPresetRaw(key)){
 if(raw===null)return [];
 try{
  const list=JSON.parse(raw),ids=new Set(),names=new Set();
  if(!Array.isArray(list))throw Error();
  for(const entry of list){
   if(!entry||typeof entry.id!=='string'||!(/^[a-z0-9-]{1,64}$/i.test(entry.id))||ids.has(entry.id)||
     typeof entry.name!=='string'||!entry.name.trim()||entry.name.length>48||names.has(entry.name)||
     !validPresetQuery(entry.query)||typeof entry.relative!=='string'||(entry.relative&&!Object.hasOwn(runDateOptions,entry.relative)))throw Error();
   ids.add(entry.id);names.add(entry.name);
  }
  return list;
 }catch{
  throw Object.assign(Error('常用筛选的本地数据无法识别。已保留原数据，你仍可在列表中直接筛选。'),{invalidRaw:raw});
 }
}
function presetDescription(query,relative=''){
 const {status,favorites,search,agent,domain}=Object.fromEntries(runFilterChips(query));
 const visibility={active:'未归档',archived:'已归档',all:'含归档'}[query.runVisibility];
 let date='';
 if(relative)date='每次使用时按「'+runDateOptions[relative]+'」计算';
 else if(query.runAfter&&query.runBefore)date=query.runAfter===query.runBefore?query.runAfter:query.runAfter+' 至 '+query.runBefore;
 else if(query.runAfter)date='自 '+query.runAfter;
 else if(query.runBefore)date='至 '+query.runBefore;
 return [visibility,status,favorites,date,runSortLabels[query.runSort],search,agent,domain].filter(Boolean).join(' · ');
}
function runPresetPreview(query,relative){
 const text=presetDescription(query,relative),chars=Array.from(text);
 if(chars.length<=85)return `<p class="run-preset-description">${esc(text)}</p>`;
 return `<details class="run-preset-details"><summary><span>查看完整条件</span><span>收起完整条件</span>${icon('chevron')}</summary><p>${esc(text)}</p></details>
  <p class="run-preset-description">${esc(chars.slice(0,80).join(''))}…</p>`;
}
function runPresetCurrent(session){
 return session&&session===runPresetsSession&&session.key===runPresetKey()&&session.route===state.routeVersion&&
  state.view==='runs'&&!state.selected&&state.routeHash===location.hash;
}
function closeRunPresets(){
 if(runPresetsSession)runPresetsSession.transfer=null;
 runPresetsSession=null;
 const dialog=$('#run-presets-dialog');
 if(dialog?.open)dialog.close();
}
function runPresetError(message,field=null){
 const alert=$('#run-presets-error');alert.hidden=false;alert.textContent=message;
 if(field){field.setAttribute('aria-invalid','true');field.setAttribute('aria-describedby',alert.id);}
 (field||alert).focus({preventScroll:true});
 alert.parentElement.scrollTop=0;
}
function openRunPresets(trigger){
 if(state.view!=='runs'||state.selected||$('dialog[open]'))return;
 if(state.runDateDraft&&trigger.dataset.runPresets==='new')return focusRunDate();
 const key=runPresetKey();
 if(!key)return toast('请等待当前工作空间读取完成。');
 const session={key,route:state.routeVersion,trigger:trigger.id,query:runPresetQuery(),list:[]};
 runPresetsSession=session;
 $('#run-presets-dialog').showModal();
 loadRunPresets(session,trigger.dataset.runPresets);
}
function loadRunPresets(session,mode='list',target='',notice=''){
 if(!runPresetCurrent(session))return closeRunPresets();
 session.invalidRaw=null;
 try{session.list=readRunPresets(session.key);}
 catch(error){
  session.invalidRaw=error.invalidRaw;
  showRunPresetPanel(session,'unavailable');runPresetError(error.message);return;
 }
 if(mode==='list')session.fromList=true;
 showRunPresetPanel(session,mode,null,target,notice);
}
function resolveRunPreset(item,now=new Date()){
 return {...item.query,...(item.relative?runDateRange(item.relative,now):{})};
}
function runPresetRow(item,current,now){
 const resolved=resolveRunPreset(item,now);
 const matches=Object.keys(current).every(key=>current[key]===resolved[key]);
 const button=(action,label)=>`<button type="button" class="text-button" id="run-preset-${action}-${item.id}" data-preset-action="${action}" data-preset-id="${item.id}" aria-label="${label}「${esc(item.name)}」">${label}</button>`;
 return `<li><div class="run-preset-main">
  <div class="run-preset-title">
   <button type="button" id="run-preset-apply-${item.id}" data-preset-action="apply" data-preset-id="${item.id}" aria-label="应用「${esc(item.name)}」">${esc(item.name)}${icon('arrow')}</button>
   ${matches?'<span class="run-preset-match">与当前条件一致</span>':''}
  </div>
  ${runPresetPreview(item.query,item.relative)}
 </div><div class="run-preset-actions">${button('rename','重命名')}${button('update','更新条件')}${button('delete','删除')}</div></li>`;
}
function showRunPresetPanel(session,mode,item=null,target='',notice=''){
 session.mode=mode;session.item=item;session.transfer=null;
 const dialog=$('#run-presets-dialog'),body=$('#run-presets-content'),error=$('#run-presets-error');
 dialog.classList.remove('preset-transfer');
 const titles={list:'常用筛选',new:'保存常用筛选',rename:'重命名筛选',update:'更新筛选条件',delete:'删除常用筛选',unavailable:'常用筛选',reset:'重置常用筛选？'};
 $('#run-presets-title').textContent=titles[mode];error.hidden=true;error.textContent='';
 const saveLabel={new:'保存筛选',rename:'保存名称',update:'确认更新',delete:'确认删除',reset:'确认重置'}[mode];
 const back=mode==='reset'||(mode!=='list'&&mode!=='unavailable'&&session.fromList);
 let content='',action='';
 if(mode==='list'){
  const list=session.list,now=new Date();
  const help=list.length?'点击名称应用筛选和排序，从第一页查看最新结果。':'保存常用的搜索、筛选条件和排序，下次可以直接使用。';
  content=`<p class="run-presets-help" role="status">${esc(notice||help)}</p>
   ${list.length?`<ul class="run-presets-list">${list.map(item=>runPresetRow(item,session.query,now)).join('')}</ul>`:'<h3>还没有保存的筛选</h3>'}
   <div class="preset-file-actions">
    <p>筛选保存在此浏览器，按账号和工作空间区分。</p>
    <div class="run-preset-actions">
     ${list.length?'<button type="button" class="text-button" id="preset-backup" data-preset-action="export">备份筛选</button>':''}
     <button type="button" class="text-button" id="preset-restore" data-preset-action="import">恢复筛选</button>
    </div>
   </div>`;
  action='<button type="button" class="button primary" id="run-presets-new" data-preset-action="new">保存当前筛选</button>';
 }else if(mode==='unavailable'){
  if(typeof session.invalidRaw==='string')content='<p>可下载原始副本留存。文件可能包含搜索关键词，请妥善保管。</p><div class="run-preset-actions"><button class="text-button" type="button" data-preset-action="backup">下载原始副本</button><button class="text-button" type="button" data-preset-action="reset">重置常用筛选…</button></div>';
  action='<button type="button" class="button secondary" data-preset-action="reload">重新读取</button>';
 }else if(mode==='reset'){
  content='<p>将永久移除此浏览器中当前账号在本工作空间保存的所有筛选。任务和当前列表不会改变。建议先下载原始副本。</p><button class="text-button" type="button" data-preset-action="backup">下载原始副本</button>';
  action='<button type="button" class="button danger" data-preset-action="confirm-reset">确认重置</button>';
  target='run-presets-back';
 }else{
  const save=mode==='new'||mode==='update',query=save?session.query:item.query;
  const relative=save?matchingRunDate(query.runAfter,query.runBefore):'';
  if(['new','rename'].includes(mode)){
   content=`<label for="run-preset-name">筛选名称<input id="run-preset-name" type="text" maxlength="48" required autocomplete="off" placeholder="例如，本周待核对的任务" value="${esc(item?.name||'')}"></label>`;
  }
  if(mode==='update'||mode==='delete'){
   content=`<h3>${esc(item.name)}</h3><p class="run-presets-help">${mode==='delete'?'只移除此浏览器中的常用筛选，任务和当前列表保持不变。':'保存后，将用当前列表条件替换原条件。'}</p>`;
   if(mode==='update')content+='<h4>原条件</h4>'+runPresetPreview(item.query,item.relative);
  }
  content+='<h4>'+(mode==='update'?'新条件':'筛选条件与排序')+'</h4>'+runPresetPreview(query,save?'':item.relative);
  if(relative)content+=`<label class="run-preset-relative"><input type="checkbox" id="run-preset-relative" value="${relative}" ${item?.relative===relative?'checked':''}>每次使用时重新计算「${runDateOptions[relative]}」</label>`;
  if(save)content+='<p class="run-presets-local">仅保存在此浏览器的当前账号和工作空间，包含搜索关键词。不会保存任务内容或页码。</p>';
  action=`<button type="submit" class="button ${mode==='delete'?'danger':'primary'}" id="run-preset-confirm">${saveLabel}</button>`;
 }
 body.innerHTML=content;
 $('.dialog-foot',dialog).innerHTML=`<button type="button" class="button secondary" id="run-presets-back" ${back?'data-preset-action="back"':'data-close'}>${saveLabel?'取消':'关闭'}</button>${action}`;
 $('.run-presets-body',dialog).scrollTop=0;
 const focus=(target&&document.getElementById(target))||$('#run-preset-name')||$('#run-presets-title');
 focus.focus();if(focus.id==='run-preset-name')focus.select();
}
function runPresetConflict(session,item,list){
 if(!item||list.some(row=>row.id===item.id&&JSON.stringify(row)===JSON.stringify(item)))return false;
 runPresetError('这项筛选已在另一页面更改或删除。请重新读取后核对条件。');
 const reload=document.createElement('button');
 reload.type='button';reload.className='text-button';reload.dataset.presetAction='reload';reload.textContent='重新读取';
 $('#run-presets-error').append(reload);
 return true;
}
function recoverRunPresets(session,action){
 const {invalidRaw,key,mode}=session;
 if(typeof invalidRaw!=='string')return;
 if(action==='backup'){
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([invalidRaw],{type:'text/plain;charset=utf-8'}));
  link.download='run-presets-recovery.txt';link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
 }else if(action==='reset')showRunPresetPanel(session,'reset');
 else if(action==='confirm-reset'&&mode==='reset'){
  try{
   if(localStorage.getItem(key)!==invalidRaw)return loadRunPresets(session,'list','','本地数据已更改，已重新读取，未执行重置。');
   localStorage.removeItem(key);
  }catch{return runPresetError('无法重置常用筛选，请检查浏览器的本地存储权限。');}
  loadRunPresets(session,'list','','已重置常用筛选，可以重新保存当前条件。');
 }
}
// The same lock protects a normal edit, reset, restore and undo. Revalidate
// the session before touching storage, including after a modal was dismissed.
async function writeRunPresets(session,write){
 const dialog=$('#run-presets-dialog'),form=$('#run-presets-form');
 if(!dialog.open||!runPresetCurrent(session)||session.writing)return;
 const {mode,transfer,item}=session;
 const current=()=>dialog.open&&runPresetCurrent(session)&&session.mode===mode&&session.transfer===transfer&&session.item===item;
 if(!navigator.locks?.request){
  if(transfer)return runPresetError('此浏览器无法协调多个页面的保存，未写入筛选。');
  return write();
 }
 // Freeze the reviewed choices before waiting. Unlock synchronously in the
 // lock callback so a field error can receive focus and a stale confirmation
 // disabled by the operation stays disabled.
 const controls=Array.from(form.querySelectorAll('input:enabled,select:enabled,button:enabled'));
 const pending=session.writing={};
 const unlock=()=>{
  if(session.writing!==pending)return;
  session.writing=false;
  for(const field of controls)field.disabled=false;
 };
 for(const field of controls)field.disabled=true;
 try{
  await navigator.locks.request(session.key,{ifAvailable:true},lock=>{
   unlock();
   if(!current())return;
   if(!lock)return runPresetError('其他页面正在保存筛选，请稍后重试。');
   write();
  });
 }catch{
  unlock();
  if(current())runPresetError('无法保存常用筛选，请检查浏览器存储权限与可用空间后重试。');
 }finally{unlock();}
}
function handleRunPresetAction(button){
 const session=runPresetsSession;
 if(!runPresetCurrent(session))return closeRunPresets();
 const action=button.dataset.presetAction;
 if(session.transfer||session.writing)return;
 if(action==='export'||action==='import')return runPresetTransfer.open(session,action);
 if(action==='reload')return loadRunPresets(session);
 if(action==='confirm-reset')return writeRunPresets(session,()=>recoverRunPresets(session,action));
 if(['backup','reset'].includes(action))return recoverRunPresets(session,action);
 if(action==='back')return loadRunPresets(session,'list',session.returnTo);
 const item=session.list.find(row=>row.id===button.dataset.presetId);
 if(action!=='new'&&!item)return;
 if(['new','update','apply'].includes(action)&&state.runDateDraft){
  runPresetError('日期范围尚未应用，请先回到列表调整日期。');return;
 }
 if(action==='apply'){
  let list;
  try{list=readRunPresets(session.key);}catch(error){runPresetError(error.message);return;}
  if(runPresetConflict(session,item,list))return;
  const query=resolveRunPreset(item);
  if(query.filter==='group:other'&&state.counts.other==null)return runPresetError('当前服务不支持“其他状态”筛选，请重新选择状态。');
  closeRunPresets();
  Object.assign(state,query,{runDateDraft:null,runFiltersOpen:false});
  runHistoryState().statusExpanded=false;
  showFilteredRunHistory();
  return;
 }
 session.returnTo=button.id;
 showRunPresetPanel(session,action,item);
}
function submitRunPreset(){
 const session=runPresetsSession;
 if(!runPresetCurrent(session))return closeRunPresets();
 const {mode,item,key}=session;
 if(!['new','rename','update','delete'].includes(mode))return;
 const field=$('#run-preset-name'),name=field?field.value.trim():item.name;
 if(!name||name.length>48)return runPresetError('请输入 1 到 48 个字符的筛选名称。',field);
 const saving=mode==='new'||mode==='update';
 if(saving&&(!validPresetQuery(session.query)||state.runDateDraft))return runPresetError('请先核对搜索词和日期，再保存筛选。');
 let list;
 try{list=readRunPresets(key);}catch(error){runPresetError(error.message);return;}
 if(runPresetConflict(session,item,list))return;
 if(field&&list.some(row=>row.id!==item?.id&&row.name===name))return runPresetError('此名称已在使用，请换一个名称。',field);
 const id=item?.id||crypto.randomUUID(),index=list.findIndex(row=>row.id===id);
 if(mode==='delete')list.splice(index,1);
 else{
  const relative=$('#run-preset-relative:checked')?.value||'';
  const record=saving?{id,name,query:session.query,relative}:{...item,name};
  if(mode==='new')list.unshift(record);else list[index]=record;
 }
 try{
  if(list.length)localStorage.setItem(key,JSON.stringify(list));else localStorage.removeItem(key);
 }catch{return runPresetError('未能保存更改，请检查浏览器存储权限与可用空间后重试。输入已保留。');}
 if(!session.fromList){
  $('#run-presets-dialog').close();toast('已保存到常用筛选。');return;
 }
 const next=mode==='delete'?(list[index]||list[index-1])?.id:id;
 const message={new:'已保存常用筛选。',update:'已更新筛选条件。',rename:'已更新筛选名称。',delete:'已删除常用筛选。'}[mode];
 loadRunPresets(session,'list',next?'run-preset-apply-'+next:'',message);
}
document.addEventListener('click',event=>{
 const trigger=event.target.closest('[data-run-presets]');
 if(trigger)return openRunPresets(trigger);
 const button=event.target.closest('#run-presets-dialog [data-preset-action]');
 if(button)handleRunPresetAction(button);
});
$('#run-presets-form').addEventListener('submit',event=>{
 event.preventDefault();
 const session=runPresetsSession;
 if(!state.composing&&session&&!session.transfer)writeRunPresets(session,submitRunPreset);
});
// Changing text scale or expanding a preview can put the focused control
// beneath the fixed dialog footer, even when the browser did not move focus.
function revealRunPresetFocus(event){
 const active=document.activeElement,body=$('#run-presets-dialog[open] .run-presets-body');
 if(!body?.contains(active))return;
 const rect=active.getBoundingClientRect(),area=body.getBoundingClientRect();
 if(event.type==='toggle'&&event.target.open&&event.target.contains(active)&&rect.bottom+90>area.bottom){
  active.scrollIntoView({block:'start',behavior:'instant'});
 }else if(rect.top<area.top||rect.bottom>area.bottom)active.scrollIntoView({block:'nearest',behavior:'instant'});
}
$('#run-presets-form').addEventListener('toggle',revealRunPresetFocus,true);
$('#run-presets-form').addEventListener('focusin',revealRunPresetFocus);
if(typeof ResizeObserver!=='undefined')new ResizeObserver(revealRunPresetFocus).observe($('#run-presets-content'));
$('#run-presets-form').addEventListener('input',event=>{
 if(event.target.getAttribute('aria-invalid')!=='true')return;
 event.target.removeAttribute('aria-invalid');event.target.removeAttribute('aria-describedby');$('#run-presets-error').hidden=true;
});
$('#run-presets-dialog').addEventListener('close',event=>{
 if(event.target.open)return;
 event.target.classList.remove('preset-transfer');
 $('#run-presets-content').replaceChildren();
 const session=runPresetsSession,restore=runPresetCurrent(session);
 runPresetsSession=null;
 if(!restore||$('dialog[open]'))return;
 const target=document.getElementById(session.trigger)||$('#run-presets');
 if(document.activeElement===document.body||event.target.contains(document.activeElement)||document.activeElement===target)target?.focus();
});

let runListNavigationObserver=null,runListNavigationNode=null;
function syncRunListNavigation(lostFocusId){
 if(typeof syncRunBatch==='function')syncRunBatch();
 if(state.view==='runs'&&!state.selected&&document.activeElement===document.body&&
    String(lostFocusId).startsWith('run-empty-')&&!document.getElementById(lostFocusId)){
  const heading=$('#runs-heading');
  heading?.focus({preventScroll:true});heading?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 if(!state.selected&&['workbench','runs'].includes(state.view)&&document.activeElement===document.body&&String(lostFocusId).startsWith('run-count-')&&!document.getElementById(lostFocusId)){
  const fallback=$('#run-breakdown-toggle')||$('#run-summary-all')||$('#runs-heading')||$('#content');
  fallback.focus({preventScroll:true});fallback.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 const navigation=$('#run-list-navigation');
 if(navigation===runListNavigationNode)return;
 runListNavigationObserver?.disconnect();runListNavigationObserver=null;runListNavigationNode=navigation;
 if(!navigation||typeof ResizeObserver==='undefined')return;
 const measure=()=>{
  if(!navigation.isConnected)return;
  const height=getComputedStyle(navigation).position==='sticky'?navigation.getBoundingClientRect().height:0;
  navigation.closest('.run-list-panel').style.setProperty('--run-list-navigation-height',height+'px');
 };
 measure();runListNavigationObserver=new ResizeObserver(measure);runListNavigationObserver.observe(navigation);
}

function runHistoryScope(){return JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal]);}
function runHistoryQuery(){return Object.fromEntries(['search','filter','runAgent','runDomain','runSort','runVisibility','runFavorites','runAfter','runBefore','runCursor','runCursorStack'].map(key=>[key,structuredClone(key==='runFavorites'?(state[key]||'all'):key==='runVisibility'?(state[key]||'active'):state[key])]));}
function validRunHistoryQuery(query){return runPresetFile.validHistoryQuery(query);}
function restoreRunHistoryEntry(h){
 if(state.view!=='runs'||state.selected||!state.meta?.tenant||!state.meta?.principal||h.entryRoute===state.routeVersion)return;
 h.entryRoute=state.routeVersion;h.entryNotice='';
 try{
  if(typeof history==='undefined'||typeof location==='undefined'||state.routeHash!==location.hash)return;
  const saved=history.state?.agentRunHistory;
  if(!saved||saved.scope!==h.scope||saved.hash!==location.hash)return;
  const query={...saved.query,...(saved.version===1?{runVisibility:'active'}:{}),...([1,2].includes(saved.version)?{runFavorites:'all'}:{})};
  if(![1,2,3].includes(saved.version)||typeof saved.filtersOpen!=='boolean'||!validRunHistoryQuery(query)){h.entryNotice='上次列表条件无法恢复，当前列表将重新读取。';return;}
  Object.assign(state,structuredClone(query),{runFiltersOpen:saved.filtersOpen,runDateDraft:null});
  // Each browser entry may describe a different page of the same list route.
  if(typeof historyRoutePosition==='function'){
   const top=historyRoutePosition(state.routeKey);if(top!==undefined)state.routePosition={top};
  }
 }catch{h.entryNotice='浏览器未能恢复上次列表条件，当前列表将重新读取。';}
}
function saveRunHistoryEntry(){
 if(state.view!=='runs'||state.selected||!state.meta?.tenant||!state.meta?.principal||typeof history==='undefined'||typeof location==='undefined'||state.routeHash!==location.hash)return;
 const h=runHistoryState();
 try{
  const query=runHistoryQuery();if(!validRunHistoryQuery(query))throw Error('unsupported list state');
  history.replaceState({...history.state,agentRunHistory:{version:3,scope:h.scope,hash:location.hash,query,filtersOpen:!!state.runFiltersOpen}},'');h.storageError='';
 }catch{h.storageError='浏览器未能保留列表条件，刷新后可能无法恢复当前条件。';}
}
function runHistoryState(){
 const scope=runHistoryScope(),prior=state.runHistory;
 if(!prior||prior.scope!==scope){
  if(prior){clearTimeout(prior.timer);Object.assign(state,{search:'',filter:'all',runAgent:'',runDomain:'',runSort:'created_desc',runVisibility:'active',runFavorites:'all',runAfter:'',runBefore:'',runCursor:null,runCursorStack:[],runDateDraft:null});}
  state.runHistory={scope,request:0,pending:false,error:'',path:null,dataPath:null,data:null,lastSuccess:null,timer:null,promise:null,restored:false,entryRoute:null,entryNotice:'',storageError:''};
 }
 restoreRunHistoryEntry(state.runHistory);
 return state.runHistory;
}
function syncRunHistory(h){
 const data=h.dataPath===runsRequest()?h.data:null;
 state.runs=data?.runs||[];state.runPage=data?{filtered_total:data.filtered_total,next_cursor:data.next_cursor,sort:data.sort}:null;
 if(data){state.counts=data.counts;state.runStatusCounts=data.status_counts;state.limit=data.limit;state.runDomains=data.processing_domains||[];}
}
function renderRunHistory(){if(state.view==='runs'&&!state.selected){state.fingerprint='';render();}}
function loadRunHistory({background=false,retry=false,signal}={}){
 if(state.view!=='runs')return Promise.resolve(false);
 const h=runHistoryState(),path=runsRequest(),route=state.routeVersion,workspace=state.workspaceId,scope=h.scope;
 if(background&&h.path===path&&h.route===route&&h.promise)return h.promise;
 if(background&&(h.timer||(!retry&&h.error&&h.path===path))){syncRunHistory(h);return Promise.resolve(false);}
 const request=++h.request,query=runHistoryQuery();
 const current=()=>state.view==='runs'&&route===state.routeVersion&&scope===runHistoryScope()&&state.runHistory===h&&request===h.request&&path===runsRequest();
 // Keep the displayed page interactive during a silent refresh. Its promise
 // still coalesces reads, and a page change supersedes it via h.request.
 h.pending=!background||!h.data||h.dataPath!==path;
 h.path=path;h.route=route;h.error='';h.restored=false;
 saveRunHistoryEntry();
 if(h.dataPath!==path)h.data=null;syncRunHistory(h);if(!background)renderRunHistory();
 h.promise=(async()=>{
  try{
   const data=await api(path,undefined,15000,true,{workspace,payload:undefined,signal});if(!current())return false;
   h.data=data;h.dataPath=path;h.pending=false;h.lastSuccess={data,path,query};syncRunHistory(h);if(!background)renderRunHistory();return true;
  }catch(error){if(!current())return false;h.pending=false;h.error=pageReadMessage(error);syncRunHistory(h);if(!background)renderRunHistory();return false;}
  finally{
   if(request===h.request){h.pending=false;h.promise=null;}
   if(current()&&!background&&!state.selected&&state.connected&&!pageRefreshCurrent())updatePageSyncLabel();
  }
 })();return h.promise;
}
function changeRunHistory(debounce=false){
 const h=runHistoryState();clearTimeout(h.timer);h.timer=null;h.request++;h.promise=null;h.error='';h.pending=true;h.restored=false;h.entryNotice='';h.path=runsRequest();
 if(h.dataPath!==h.path)h.data=null;syncRunHistory(h);
 saveRunHistoryEntry();
 if(debounce){
  renderRunHistory();const route=state.routeVersion,scope=h.scope;
  h.timer=setTimeout(()=>{h.timer=null;if(state.view==='runs'&&route===state.routeVersion&&scope===runHistoryScope()&&state.runHistory===h)return loadRunHistory();},280);
  return;
 }
 return loadRunHistory();
}
function restoreRunHistory(){
 const h=runHistoryState();if(h.pending||!h.lastSuccess)return;
 h.request++;clearTimeout(h.timer);h.timer=null;h.promise=null;
 const saved=h.lastSuccess;Object.assign(state,structuredClone(saved.query),{runDateDraft:null});h.data=saved.data;h.path=saved.path;h.dataPath=saved.path;h.error='';h.pending=false;h.restored=true;
 saveRunHistoryEntry();
 syncRunHistory(h);renderRunHistory();$('#runs-heading')?.focus({preventScroll:true});
}
function retryRunHistory(first=false){
 const h=runHistoryState();if(h.pending)return;
 if(first)resetRunCursor();const promise=loadRunHistory();$('#runs-heading')?.focus({preventScroll:true});return promise;
}
function runHistoryNotice(){
 const h=runHistoryState(),hasData=Boolean(h.data&&h.dataPath===runsRequest());
 const text=h.pending?(hasData?'正在更新，以下仍为本页上次读取的结果。':'正在读取符合当前条件的运行…'):h.error?(hasData?'读取失败，以下仍为本页上次读取的结果。':'当前条件的结果尚未读取成功。'):h.restored?'已返回上次成功读取的条件与结果，可刷新列表核对最新状态。':'';
 return `<div class="run-history-status" role="status">${[text,h.entryNotice,h.storageError].filter(Boolean).map(esc).join(' ')}</div>${h.error?`<div class="run-history-error"><p class="inline-error" role="alert">${esc(h.error)}</p><div class="toolbar"><button id="run-history-retry" type="button" class="button secondary" data-run-history="retry">重试读取</button>${h.lastSuccess?.path!==h.path&&h.lastSuccess?'<button id="run-history-restore" type="button" class="button secondary" data-run-history="restore">返回上次结果</button>':''}${state.runCursor?'<button id="run-history-first" type="button" class="text-button" data-run-history="first">返回第一页</button>':''}</div></div>`:''}`;
}
document.addEventListener('click',event=>{const action=event.target.closest('[data-run-history]')?.dataset.runHistory;if(action==='restore')restoreRunHistory();if(action==='retry')retryRunHistory();if(action==='first')retryRunHistory(true);});
