'use strict';

const runBatchLimit=100;
const runBatchActions={
 favorite:{label:'收藏',field:'favorite',value:true,inverse:'unfavorite'},
 unfavorite:{label:'取消收藏',field:'favorite',value:false,inverse:'favorite'},
 archive:{label:'归档',field:'archive',value:true,inverse:'restore'},
 restore:{label:'移回列表',field:'archive',value:false,inverse:'archive'}
};

// Selections belong to one applied query. A page change or a background read
// must never advance the versions the user actually selected.
function newRunBatch(){return {query:JSON.stringify(runPresetQuery()),selected:new Map()};}
function runBatchControls(history,rows){
 if(history.batch&&history.batch.query!==JSON.stringify(runPresetQuery())){
  if(history.batch.selected.size)toast('筛选或排序已变化，已清空跨页选择。');
  history.batch=newRunBatch();
 }
 const pending=pendingRunBatch();
 if(pending){
  history.batch=null;
  return {toggle:`<button type="button" id="run-batch-recover" class="text-button" aria-haspopup="dialog">${pending.invalid?'检查批量记录':'核对批量整理'}</button>`,bar:''};
 }
 const active=!!history.batch;
 const cleanup=runBatchCleanup.has(runBatchKey())?'<button type="button" class="text-button" id="run-batch-cleanup">重试清理本页记录</button>':'';
 const toggle=cleanup+`<button type="button" id="run-batch-toggle" class="text-button" aria-expanded="${active}" ${!active&&!rows.length?'disabled':''}>${icon(active?'close':'layers')}${active?'退出批量':'批量整理'}</button>`;
 if(!active)return {toggle,bar:''};
 // A background fetch can replace state.runs before render() updates the
 // actual table. Only select from the page the user can see.
 history.batch.visible=new Map(rows.map(row=>[row.run_id,{
  title:row.title||row.goal,favorite:row.favorite.revision,archive:row.archive.revision
 }]));
 const bar=`<div id="run-batch-bar" role="group" aria-label="整理所选任务">
  <label><input id="run-batch-all" type="checkbox">本页全选</label>
  <span role="status" id="run-batch-count"></span>
  <button type="button" class="text-button" id="run-batch-clear">清空选择</button>
  <div class="run-batch-actions">${Object.entries(runBatchActions).map(([action,{label}])=>
   `<button type="button" class="button secondary" id="run-batch-${action}" data-batch-action="${action}" aria-haspopup="dialog">${label}</button>`).join('')}</div>
 </div>`;
 return {toggle,bar};
}
function runBatchCell(run,linkId,title){
 return `<td class="run-batch-select"><label><input type="checkbox" id="${linkId}-select" data-batch-task="${esc(run.run_id)}" aria-label="选择任务 ${esc(title)}，${esc(run.run_id.slice(-8))}"></label></td>`;
}
function syncRunBatch(){
 const all=$('#run-batch-all'),batch=state.runHistory?.batch;
 if(!all||!batch)return;
 const boxes=$$('input[data-batch-task]'),count=batch.selected.size;
 let onPage=0;
 for(const box of boxes){
  box.checked=batch.selected.has(box.dataset.batchTask);
  if(box.checked)onPage++;
 }
 all.disabled=!boxes.length;
 all.checked=onPage>0&&onPage===boxes.length;
 all.indeterminate=onPage>0&&onPage<boxes.length;
 $('#run-batch-count').textContent=`已选 ${count} 项 · 本页 ${onPage} 项`;
 for(const button of $$('#run-batch-bar button'))button.disabled=!count;
}
function toggleRunBatch(){
 const history=runHistoryState();
 if(pendingRunBatch())return;
 history.batch=history.batch?null:newRunBatch();
 renderRunHistory();
 ($('#run-batch-all:not(:disabled)')||$('#run-batch-toggle:not(:disabled)')||$('#runs-heading'))?.focus();
}
document.addEventListener('change',event=>{
 const box=event.target,batch=state.runHistory?.batch;
 if(!batch||!box.matches('#run-batch-all,input[data-batch-task]'))return;
 const ids=box.id==='run-batch-all'?[...batch.visible.keys()]:[box.dataset.batchTask];
 const added=ids.filter(id=>batch.visible.has(id)&&!batch.selected.has(id));
 if(!box.checked){
  for(const id of ids)batch.selected.delete(id);
 }else if(batch.selected.size+added.length>runBatchLimit){
  toast(`每次最多选择 ${runBatchLimit} 项。请逐条勾选或先整理已选任务。`);
 }else{
  for(const id of added)batch.selected.set(id,batch.visible.get(id));
 }
 syncRunBatch();
});
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!event.defaultPrevented&&!$('dialog[open]')&&$('#run-batch-bar')&&event.target.closest('#run-list-navigation,.run-batch-select,#run-batch-toggle')){
  event.preventDefault();toggleRunBatch();
 }
});

// Only an unresolved write survives a reload in this tab. Neither task text
// nor the preview (including tasks that were skipped) belongs in storage.
const runBatchPending=new Map();
const runBatchCleanup=new Map();
function runBatchKey(){return 'agent-run-batch:v1:'+runHistoryScope();}
function validBatchRequest(data){
 const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);
 if(!data||Object.keys(data).length!==3||!id(data.request_id)||typeof data.action!=='string'||!Object.hasOwn(runBatchActions,data.action))return false;
 const items=data.items;
 return Array.isArray(items)&&items.length>0&&items.length<=runBatchLimit&&
  items.every(item=>item&&Object.keys(item).length===2&&id(item.task_id)&&Number.isSafeInteger(item.revision)&&item.revision>=0)&&
  new Set(items.map(item=>item.task_id)).size===items.length;
}
function pendingRunBatch(){
 const key=runBatchKey();
 if(runBatchPending.has(key))return runBatchPending.get(key);
 let raw;
 try{raw=sessionStorage.getItem(key);}catch{return null;}
 if(raw===null||raw===runBatchCleanup.get(key))return null;
 try{
  const request=JSON.parse(raw);
  if(validBatchRequest(request)){
   const record={key,raw,request,stored:true};
   runBatchPending.set(key,record);return record;
  }
 }catch{}
 return {key,raw,invalid:true};
}
function saveRunBatch(request){
 const key=runBatchKey(),raw=JSON.stringify(request),record={key,raw,request,stored:false};
 // If storage is unreadable, keep this operation in memory. Never overwrite
 // a request whose original contents could not be inspected.
 try{
  const prior=sessionStorage.getItem(key);
  if(prior!==null&&prior!==runBatchCleanup.get(key))return null;
  sessionStorage.setItem(key,raw);
  record.stored=true;runBatchCleanup.delete(key);
 }catch{}
 runBatchPending.set(key,record);
 return record;
}
function removeRunBatchStorage(key,raw){
 try{
  if(sessionStorage.getItem(key)===raw)sessionStorage.removeItem(key);
  runBatchCleanup.delete(key);
 }catch{
  runBatchCleanup.set(key,raw);
  return '本页记录未能清除，可在运行记录中重试清理。';
 }
}
function forgetRunBatch(record){
 if(runBatchPending.get(record.key)!==record)return;
 runBatchPending.delete(record.key);
 if(record.stored)return removeRunBatchStorage(record.key,record.raw);
}
function checkRunBatchResponse(packet,request){
 const commit=!!request.request_id,target=runBatchActions[request.action].value;
 const valid=packet?.action===request.action&&packet.request_id===request.request_id&&
  Array.isArray(packet.items)&&packet.items.length===request.items.length&&packet.items.every((item,index)=>{
   const {task_id,revision}=request.items[index];
   if(item?.task_id!==task_id||item.revision!==revision||typeof item.reason!=='string')return false;
   const {status,current}=item;
   if(status==='unavailable')return current===null;
   if(typeof current?.value!=='boolean'||!Number.isSafeInteger(current.revision)||current.revision<0)return false;
   if(status==='conflict')return current.revision!==revision;
   if(status==='changed')return commit&&current.revision===revision+1&&current.value===target;
   if(current.revision!==revision)return false;
   if(status==='unchanged')return current.value===target;
   return current.value!==target&&((status==='ready'&&!commit)||(status==='blocked'&&request.action==='archive'));
  });
 if(!valid)throw Error('返回的任务或版本与本次请求不符，请重新核对。');
 return packet.items;
}

let runBatchSession=null;
function currentRunBatch(session){
 return session&&session===runBatchSession&&session.route===state.routeVersion&&session.key===runBatchKey()&&
  state.view==='runs'&&!state.selected&&$('#run-batch-dialog').open;
}
function leaveRunBatch(){
 runBatchSession=null;
 if(state.runHistory&&state.view!=='runs')state.runHistory.batch=null;
 $('#run-batch-dialog').close();
}
function openRunBatch(trigger,record){
 const batch=state.runHistory?.batch;
 if(!record&&!batch?.selected.size)return;
 const session={key:runBatchKey(),route:state.routeVersion,trigger:trigger.id,record,
  selected:batch?.selected||new Map(state.runs.map(row=>[row.run_id,{title:row.title||row.goal}])),
  action:record?.request?.action||trigger.dataset.batchAction};
 runBatchSession=session;
 $('#run-batch-dialog').showModal();
 if(record?.invalid)return showRunBatch(session,'批量整理记录损坏','无法识别上次提交。请核对任务状态。清除本页记录后，无法再用它查询结果。',[],
  batchButton('later','保留记录')+batchButton('reset','清除损坏的记录'));
 if(record)return reviewRunBatchPrompt(session);
 const field=runBatchActions[session.action].field;
 session.items=Array.from(session.selected,([task_id,item])=>({task_id,revision:item[field]}));
 previewRunBatch(session);
}
function batchButton(id,label,primary=false){
 return `<button type="button" class="button ${primary?'primary':'secondary'}" id="run-batch-${id}">${label}</button>`;
}
function showRunBatch(session,title,summary,items,buttons,error=''){
 if(!currentRunBatch(session))return;
 const active=document.activeElement,foot=$('#run-batch-dialog .dialog-foot');
 const focusedButton=foot.contains(active)?active.id:null;
 $('#run-batch-title').textContent=title;
 $('#run-batch-summary').textContent=summary;
 const notice=$('#run-batch-error');
 notice.textContent=error;notice.hidden=!error;
 // Put exceptions first without changing the order in the confirmed request.
 const rank=item=>['ready','changed'].includes(item.status)?1:0;
 $('#run-batch-items').innerHTML=[...items].sort((a,b)=>rank(a)-rank(b)).map(({task_id,status,reason})=>{
  const name=status==='unavailable'?null:session.selected.get(task_id)?.title;
  return `<li data-batch-status="${status||'pending'}"><div>${esc(name||task_id)}
   ${name?`<small>${esc(task_id)}</small>`:''}</div><span>${esc(reason)}</span></li>`;
 }).join('');
 foot.innerHTML=buttons;
 $('#run-batch-body').scrollTop=0;
 if(active.closest('#run-batch-dialog .dialog-head button')&&session.shown)return;
 session.shown=true;
 (focusedButton&&document.getElementById(focusedButton)||$('#run-batch-title')).focus({preventScroll:true});
}
async function previewRunBatch(session){
 const {action,items}=session,request={action,items},label=runBatchActions[action].label;
 const title=session.undo?'撤销上次更改':'批量'+label;
 const back=batchButton('back',session.undo?'返回结果':'返回选择');
 showRunBatch(session,title,'正在核对所选任务…',[],back);
 try{
  const rows=checkRunBatchResponse(await api('/api/task-organization/preview',request),request);
  if(!currentRunBatch(session)||session.items!==items)return;
  session.preview=rows;
  const count=rows.filter(item=>item.status==='ready').length;
  const summary=count?`将${label} ${count} 项${rows.length>count?'，跳过 '+(rows.length-count)+' 项':''}。`:`没有可以${label}的任务。`;
  const note=action==='archive'&&count?'归档后可在「已归档任务」中找回。':'';
  showRunBatch(session,title,summary+note,rows,back+(count?batchButton('confirm',`确认${label} ${count} 项`,true):''));
 }catch(error){
  if(session.items===items)showRunBatch(session,title,'未能核对任务，尚未提交。',[],back+batchButton('preview','重试预览',true),error.message);
 }
}
function confirmRunBatch(session){
 if(session.record||!session.preview)return;
 const items=session.preview.filter(row=>row.status==='ready').map(({task_id,revision})=>({task_id,revision}));
 if(!items.length)return;
 if(!pendingRunBatch())session.record=saveRunBatch({action:session.action,items,request_id:crypto.randomUUID()});
 if(!session.record){
  showRunBatch(session,'批量记录已变化','本次操作尚未提交，请先检查原来的批量记录。',[],batchButton('later','返回列表'));
  renderRunHistory();return;
 }
 state.runHistory.batch=null;
 renderRunHistory();
 resolveRunBatch(session,true);
}
function reviewRunBatchPrompt(session,error='',missing=false){
 const {request,stored}=session.record;
 const label=runBatchActions[request.action].label;
 session.missing=missing;
 const explanation=missing?'尚未查到记录，原请求可能仍在处理。可再次核对，或用原编号重试。':'请先核对结果，核对期间不会再次提交。';
 const buttons=(missing?batchButton('discard','放弃核对'):batchButton('later','稍后处理'))+batchButton('review','核对结果',!missing)+
  (missing?batchButton('retry','用原编号重试',true):'');
 const warning=stored?'':'浏览器未能保存请求编号，请留在本页核对。';
 showRunBatch(session,'批量整理待核对',`${label} ${request.items.length} 项。${explanation}`,
  request.items,buttons,[error,warning].filter(Boolean).join(' '));
}
function discardRunBatch(session){
 if(!session.missing||session.record!==pendingRunBatch())return;
 session.discarding=true;
 showRunBatch(session,'放弃本页核对？','这会移除本页保存的请求编号，无法停止已经发出的请求。任务可能仍会更新，请在列表中查看最新状态。',
  session.record.request.items,batchButton('keep','继续核对')+batchButton('confirm-discard','确认放弃'));
}
function confirmDiscardRunBatch(session){
 if(!session.discarding||session.record!==pendingRunBatch())return;
 const warning=forgetRunBatch(session.record);
 $('#run-batch-dialog').close();
 loadRunHistory();
 toast(warning||'已放弃本页核对。原请求仍可能生效，请留意任务状态。');
}
function showRunBatchResult(session){
 const {action,rows,warning}=session.result;
 const changed=rows.filter(item=>item.status==='changed').length;
 const label=runBatchActions[action].label;
 const buttons=(changed&&!session.undo?batchButton('undo','撤销本次更改'):'')+batchButton('done','完成',true);
 const summary=`本次${label}成功 ${changed} 项，跳过 ${rows.length-changed} 项。`;
 showRunBatch(session,session.undo?'撤销结果':'批量整理结果',summary,rows,buttons,warning);
}
async function resolveRunBatch(session,write){
 const record=session.record;
 if(session.busy||!record||record!==pendingRunBatch())return;
 session.busy=true;session.missing=false;
 const {request}=record;
 showRunBatch(session,write?'正在提交':'正在核对','关闭后可从运行记录中核对本次结果。',[],
  batchButton('later','稍后处理'),record.stored?'':'浏览器未能保存请求编号，请留在本页核对。');
 try{
  const packet=write?await api('/api/task-organization/apply',request):
   await api('/api/task-organization/receipts/'+encodeURIComponent(request.request_id));
  if(!currentRunBatch(session))return;
  const results=checkRunBatchResponse(packet,request);
  const byId=new Map(results.map(row=>[row.task_id,row]));
  const rows=session.preview?.map(row=>byId.get(row.task_id)||row)||results;
  session.result={action:request.action,rows,warning:forgetRunBatch(record)};
  session.record=null;
  showRunBatchResult(session);
  // The receipt is final. A failed read gets its own retry on the list.
  state.runMutationRevision=(state.runMutationRevision||0)+1;
  loadRunHistory();
 }catch(error){
  if(!currentRunBatch(session))return;
  const missing=!write&&error.status===404&&error.code==='organization_receipt_missing';
  reviewRunBatchPrompt(session,missing?'':error.message,missing);
 }finally{session.busy=false;}
}
function undoRunBatch(session){
 const {rows,action}=session.result;
 session.action=runBatchActions[action].inverse;
 session.items=rows.filter(row=>row.status==='changed').map(({task_id,current})=>({task_id,revision:current.revision}));
 session.undo=true;session.preview=null;
 previewRunBatch(session);
}
document.addEventListener('click',event=>{
 const button=event.target.closest('button');
 if(!button||button.disabled)return;
 if(button.id==='run-batch-toggle')return toggleRunBatch();
 if(button.id==='run-batch-cleanup'){
  const key=runBatchKey(),warning=removeRunBatchStorage(key,runBatchCleanup.get(key));
  renderRunHistory();toast(warning||'已清理本页记录。');
  ($('#run-batch-cleanup')||$('#run-batch-toggle:not(:disabled)')||$('#runs-heading'))?.focus();return;
 }
 if(button.id==='run-batch-clear'){
  state.runHistory.batch.selected.clear();syncRunBatch();
  $('#run-batch-all')?.focus();return;
 }
 if(button.dataset.batchAction||button.id==='run-batch-recover')return openRunBatch(button,pendingRunBatch());
 const session=runBatchSession;
 if(!button.closest('#run-batch-dialog')||!currentRunBatch(session))return;
 switch(button.id){
  case 'run-batch-back':
   if(session.undo){session.undo=false;session.items=null;return showRunBatchResult(session);}
   return $('#run-batch-dialog').close();
  case 'run-batch-done':
  case 'run-batch-later':return $('#run-batch-dialog').close();
  case 'run-batch-preview':return previewRunBatch(session);
  case 'run-batch-confirm':return confirmRunBatch(session);
  case 'run-batch-review':return resolveRunBatch(session,false);
  case 'run-batch-discard':return discardRunBatch(session);
  case 'run-batch-keep':session.discarding=false;return reviewRunBatchPrompt(session,'',true);
  case 'run-batch-confirm-discard':return confirmDiscardRunBatch(session);
  case 'run-batch-reset':{
   if(!session.record?.invalid)return;
   const warning=removeRunBatchStorage(session.key,session.record.raw);
   $('#run-batch-dialog').close();renderRunHistory();
   if(warning)toast(warning);
   return;
  }
  case 'run-batch-retry':if(session.missing)return resolveRunBatch(session,true);break;
  case 'run-batch-undo':return undoRunBatch(session);
 }
});
$('#run-batch-dialog').addEventListener('close',event=>{
 if(event.target.open)return;
 const session=runBatchSession;
 runBatchSession=null;
 $('#run-batch-items').replaceChildren();
 $('#run-batch-dialog .dialog-foot').replaceChildren();
 if(!session||session.route!==state.routeVersion||session.key!==runBatchKey()||$('dialog[open]'))return;
 if(document.activeElement!==document.body&&!event.target.contains(document.activeElement))return;
 const target=document.getElementById(session.trigger)||$('#run-batch-recover')||$('#run-batch-toggle:not(:disabled)')||$('#runs-heading');
 target?.focus();
});
