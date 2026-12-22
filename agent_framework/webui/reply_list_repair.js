'use strict';

// The ordinary detail response deliberately contains no information about
// missing replies. Only an explicit review fetches authorized excerpts.
function repairCandidates(packet,item){
 const rows=packet?.candidates;
 if(packet?.id!==item.id||packet.revision!==item.revision||!Array.isArray(rows)||rows.length>item.count)
  throw Error('找回预览与清单不一致。');
 const all=item.items.filter(Boolean).concat(rows.map(row=>({...row,marked_at:null})));
 validateReplyLibraryPage({items:all,next_cursor:null},replyCollectionLimit);
 if(new Set(all.map(row=>JSON.stringify([row.task_id,row.number]))).size!==all.length||
    rows.some((row,i)=>!Number.isInteger(row.position)||item.items[row.position-1]!==null||
      i&&row.position<=rows[i-1].position||typeof row.marked!=='boolean'||
      !Number.isSafeInteger(row.checkpoint_version)||row.checkpoint_version<0||
      !row.title.trim()||!row.before.trim()||row.match||row.after||row.revision<2||
      !row.marked&&!Number.isSafeInteger(row.revision+1)))
  throw Error('找回预览中的记录有误。');
 return rows;
}

function openListRepair(l,path,{current,show,send,notify,controls,lostAccess,detail,load,showDetail}){
 const {item,r,el}=l;
 const get=id=>l.view.querySelector('#list-repair-'+id);
 const panel=get('panel'),apply=get('apply'),refresh=get('refresh'),check=get('check');
 const missing=item.items.filter(row=>!row).length;
 const heading=`<h3>${esc(item.title)}</h3>`;
 let rows=[],expected=[],phase='preview',dirty=false;
 const flow=l.flow={action,back,controls:sync,heading:'找回回复'};
 const active=()=>current(l)&&l.flow===flow;
 const boxes=()=>Array.from(panel.querySelectorAll('[data-repair-position]'));
 const selected=()=>rows.filter((row,i)=>inputs[i].checked);
 let inputs=[];
 function sync(busy){
  apply.hidden=phase!=='choose';
  refresh.hidden=phase!=='refresh';
  check.hidden=phase!=='check';
  if(apply.hidden)return;
  inputs.forEach(input=>input.disabled=busy);
  const choices=selected(),count=choices.length,mark=choices.filter(row=>!row.marked).length;
  const all=get('all');
  all.disabled=busy;all.checked=count===rows.length;all.indeterminate=count>0&&!all.checked;
  apply.disabled=busy||!count;
  apply.textContent=count?'确认找回 '+count+' 条':'确认找回';
  if(!busy)notify(l,count?'已选 '+count+' 条，其中 '+mark+' 条将重新标记。':'勾选要找回的回复，未选位置保持原样。');
 }
 function change(event){
  if(phase!=='choose'||l.request)return;
  if(event.target===get('all'))inputs.forEach(input=>input.checked=event.target.checked);
  sync(false);
 }
 function drawPanel(note){
  panel.innerHTML=heading+note;
  el('s-body').scrollTop=0;
 }
 function review(candidates){
  if(!candidates.length){
   phase='refresh';
   drawPanel('<p>暂时没有可找回的回复。</p><p class="reply-list-meta">原文或资料权限可能已变化。清单和标记均未更改。</p>');
   controls(l);notify(l);refresh.focus();return;
  }
  rows=candidates;
  phase='choose';
  const skipped=missing-rows.length;
  drawPanel(`<p class="reply-list-meta">原清单有 ${missing} 条不可用，可按原顺序找回 ${rows.length} 条。${skipped?'另有 '+skipped+' 条无法核实原文或资料权限。':''}</p>
   <label class="list-repair-all"><input type="checkbox" id="list-repair-all">全选可找回的回复</label>
   <ol>${rows.map(row=>`<li class="reply-collection-choice"><label>
    <input type="checkbox" data-repair-position="${row.position}">
    <span><span class="list-repair-position">原第 ${row.position} 条<span>${row.marked?'沿用现有标记':'将重新标记'}</span></span>
     ${replyLibrarySummary(row,'')}</span></label></li>`).join('')}</ol>`);
  inputs=boxes();
  controls(l);
  get('all').focus({preventScroll:true});
 }
 function clear(){
  panel.removeEventListener('change',change);
  panel.replaceChildren();
  panel.hidden=apply.hidden=refresh.hidden=check.hidden=true;
  l.flow=null;
 }
 function back(){
  if(l.writing)return;
  l.request?.abort();l.request=null;
  clear();
  if(dirty)return load(l,item.id);
  showDetail(l,item);
  el('-repair').focus({preventScroll:true});
 }
 function action({id}){
  if(phase==='refresh'&&id===refresh.id)return read(false);
  if(phase==='check'&&id===check.id)return read(true);
  if(phase==='choose'&&id===apply.id&&selected().length)return submit();
 }
 function invalidate(){
  dirty=true;
  r.deferred=true;r.notice='';r.undo=null;
 }
 function problem(message,uncertain=false){
  phase=uncertain?'check':'refresh';
  rows=[];inputs=[];
  drawPanel(uncertain?'<p>核对只读取最新清单，不会重复提交。</p>':'<p>请重新核对清单，再选择要找回的回复。</p>');
  controls(l);notify(l,'',message);
  (uncertain?check:refresh).focus();
 }
 async function preview(){
  phase='preview';drawPanel('');notify(l,'正在核对原回复和资料权限…');
  try{
   const packet=await send(l,path+'/repair-preview',{revision:item.revision});
   if(active())review(repairCandidates(packet,item));
  }catch(error){
   if(!active()||lostAccess(error))return;
   invalidate();
   problem(error.status===409?'清单或标记已变化。':'暂时无法核对可找回的回复。');
  }
 }
 async function submit(){
  const items=selected().map(({position,task_id,run_id,number,checkpoint_version,revision,marked})=>
   ({position,task_id,run_id,number,checkpoint_version,revision,marked}));
  expected=items.map(({marked,...row})=>({...row,revision:row.revision+(marked?0:1)}));
  invalidate();l.writing=true;
  notify(l,'正在按原顺序找回回复…');
  try{
   const packet=await send(l,path+'/repair',{revision:item.revision,items});
   if(!active())return;
   if(packet?.id!==item.id||packet.revision!==item.revision+1||!Array.isArray(packet.items)||
      packet.items.length!==expected.length||!expected.every((row,i)=>
       packet.items[i]?.position===row.position&&sameCollectedReply(packet.items[i],row)))
    throw Error('找回回执不一致。');
  }catch(error){
   if(!active()||lostAccess(error))return;
   l.writing=false;
   if(error.status===409)return problem('清单或标记已变化，这次没有找回任何回复。');
   if([400,404,405,413,415,422].includes(error.status))return problem('未能提交所选回复。');
   return problem('未能确认找回结果，请先核对。',true);
  }
  l.writing=false;
  return read(true);
 }
 function finish(latest,confirmed){
  clear();
  showDetail(l,latest);
  if(!confirmed)return notify(l,'清单或标记已变化，请核对最新内容。');
  const task_id=state.detail?.conversation?.id;
  const marks=expected.filter(row=>row.task_id===task_id).map(({run_id,number,revision})=>({run_id,number,revision,marked:true}));
  if(marks.length){
   state.detail=mergeReplyMarks(state.detail,{conversation:{id:task_id},reply_marks:{task_id,marks}});
   state.fingerprint='';render();
  }
  notify(l,'已按原顺序找回 '+expected.length+' 条回复。');
 }
 async function read(verifying){
  phase='read';drawPanel('');notify(l,'正在核对最新清单…');
  let latest;
  try{
   const packet=await send(l,path);
   if(!active())return;
   latest=detail(packet,item.id);
   if(latest.revision<item.revision)throw Error('清单版本过旧。');
  }catch(error){
   if(!active()||lostAccess(error))return;
   if(error.status===404&&error.code==='reply_list_missing'){
    clear();return load(l,null,'原清单已删除。');
   }
   return problem('暂时无法核对，请稍后重试。',verifying);
  }
  if(verifying&&latest.revision===item.revision)
   return problem('清单尚未显示这次更改。');
  const unchanged=latest.count===item.count&&latest.title===item.title;
  if(!verifying&&latest.revision===item.revision&&unchanged&&
     item.items.every((row,i)=>row===null?latest.items[i]===null:sameCollectedReply(latest.items[i],row))){
   l.item=latest;
   return preview();
  }
  const confirmed=verifying&&unchanged&&latest.revision===item.revision+1&&
   item.items.every((row,i)=>{
    const wanted=expected.find(entry=>entry.position===i+1)||row;
    return wanted?sameCollectedReply(latest.items[i],wanted):latest.items[i]===null;
   });
  finish(latest,confirmed);
 }
 panel.hidden=false;
 panel.addEventListener('change',change);
 show(l,'repair');
 return preview();
}
