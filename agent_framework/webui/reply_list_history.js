'use strict';

// A history entry is a private, ordered snapshot of references. Fetch the
// available excerpts only when the user opens that particular revision.
function openListHistory(l,path,{current,show,send,notify,controls,lostAccess,detail,summary,validTitle,load,showDetail}){
 const {el,id}=l,history=path+'/history';
 const get=name=>l.view.querySelector('#list-history-'+name);
 const panel=get('panel'),refresh=get('refresh'),apply=get('apply'),check=get('check');
 const flow=l.flow={action,back,controls:sync,heading:'历史版本'};
 let base=l.item,versions=[],target=null,pending=null,phase='',epoch=0,top=0,dirty=false;
 const live=step=>current(l)&&l.flow===flow&&epoch===step;
 const integer=n=>Number.isSafeInteger(n)&&n>0;
 const validReceipt=(receipt,revision)=>receipt?.id===id&&receipt.revision===revision&&
  integer(receipt.version)&&receipt.version<revision&&integer(receipt.count)&&receipt.count<=replyCollectionLimit&&
  typeof receipt.request_id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(receipt.request_id)&&
  validTitle(receipt.title);
 const accepted=receipt=>pending&&validReceipt(receipt,pending.revision+1)&&receipt.version===pending.version&&
  receipt.request_id===pending.request_id&&receipt.title===pending.title&&receipt.count===target.count;
 function validate(packet){
  const list=packet?.versions;
  if(packet?.id!==id||!integer(packet.revision)||packet.revision<base.revision||!Array.isArray(list)||list.length>10||
     list.some((row,i)=>!summary({id,...row})||row.id!==undefined&&row.id!==id||
      row.revision>=(i?list[i-1].revision:packet.revision))||
     packet.last_restore!==null&&!validReceipt(packet.last_restore,packet.revision))
   throw Error('历史版本列表有误。');
  return list;
 }
 function sync(busy){
  el('s-back').textContent=['preview','loading'].includes(phase)?'返回历史版本':'返回详情';
  apply.hidden=phase!=='preview'||!target?.restorable;
  refresh.hidden=phase!=='refresh';
  check.hidden=phase!=='check';
  const name=get('title');
  if(name)name.readOnly=busy||!target.restorable;
 }
 function draw(next,content,heading='历史版本'){
  phase=next;flow.heading=heading;
  panel.innerHTML=content;
  controls(l);notify(l);
  el('s-body').scrollTop=0;
  el('s-heading').focus({preventScroll:true});
 }
 function leave(){
  epoch++;l.flow=null;
  panel.replaceChildren();
  panel.hidden=refresh.hidden=apply.hidden=check.hidden=true;
 }
 function back(){
  if(l.writing)return;
  epoch++;l.request?.abort();l.request=null;
  if(phase==='preview'||phase==='loading')return catalog(target.revision);
  leave();
  if(dirty)return load(l,id);
  showDetail(l,base);el('-history').focus({preventScroll:true});
 }
 function failed(error,uncertain=false){
  if(lostAccess(error))return;
  dirty=true;
  if(error.status===404&&error.code==='reply_list_missing'){
   leave();return load(l,null,'这份清单已删除，历史版本已清除。');
  }
  const changed=error.status===409;
  if(!uncertain){pending=null;target=null;}
  draw(uncertain?'check':'refresh',`<h3>${esc(base.title)}</h3><p>${uncertain?
   '核对只读取当前清单的还原记录，不会重新提交。':'请重新读取最新清单和历史版本，再选择要还原的内容。'}</p>`);
  notify(l,'',uncertain?'暂时无法确认还原结果。':changed?'清单、标记或资料权限已变化。':'未能核对历史版本。');
  (uncertain?check:refresh).focus();
 }
 function catalog(focus){
  target=null;pending=null;
  draw('catalog',`<h3>${esc(base.title)}</h3>
   <p class="reply-list-meta">当前为版本 ${base.revision} · ${base.count} 条回复 · 更新于 ${esc(time(base.updated_at,true))}</p>
   <p>保留最近 10 个旧版本。选择一个版本可预览当时的顺序。</p>
   ${versions.length?`<ol id="list-history-versions">${versions.map(row=>`<li>
     <button type="button" data-list-version="${row.revision}">
      <span class="list-history-number">版本 ${row.revision}</span>
      <span><strong>${esc(row.title)}</strong>
       <span class="reply-list-meta">${row.count} 条回复 · ${esc(time(row.updated_at,true))}</span>
      </span>${icon('chevron')}
     </button></li>`).join('')}</ol>`:
     '<p class="reply-lists-empty">还没有历史版本。下次更新清单或找回回复时，当前版本会保留在这里。</p>'}`);
  const button=panel.querySelector(focus?'[data-list-version="'+focus+'"]':'[data-list-version]');
  if(button){
   if(focus)el('s-body').scrollTop=top;
   button.focus({preventScroll:true});button.scrollIntoView({block:'nearest',behavior:'instant'});
  }
 }
 async function browse(reload){
  const step=++epoch;
  draw('browse','');notify(l,'正在读取历史版本…');
  try{
   if(reload){
    const packet=await send(l,path);
    if(!live(step))return;
    const latest=detail(packet,id);
    if(latest.revision<base.revision)throw Error('清单版本过旧。');
    base=latest;
   }
   const packet=await send(l,history);
   if(!live(step))return;
   versions=validate(packet);
   if(packet.revision!==base.revision)return failed({status:409});
   dirty=false;
   catalog();
  }catch(error){if(live(step))failed(error);}
 }
 function comparison(){
  const unavailable=target.items.filter(row=>!row).length;
  const positions=target.items.map(row=>row?base.items.findIndex(other=>sameCollectedReply(other,row))+1:null);
  const moved=positions.filter((p,i)=>p&&p!==i+1).length;
  const added=positions.filter(p=>p===0).length;
  const removed=base.items.flatMap((row,i)=>row&&!positions.includes(i+1)?[i+1]:[]);
  const difference=removed.length?`当前第 ${removed.slice(0,5).join('、')}${removed.length>5?' 等 '+removed.length:''} 条将不再出现在可用回复中。`:'';
  const note=target.restorable?
   `还原后将生成版本 ${base.revision+1}，当前版本仍可查看。回复标记保持不变。`:
   '有回复的原文或资料权限无法核实，暂时无法还原此版本。';
  draw('preview',`<div id="list-history-preview">
    <h3>版本 ${target.revision} · ${esc(target.title)}</h3>
    <p class="reply-list-meta">${esc(time(target.updated_at,true))} · ${target.count} 条回复</p>
    <p>当前清单「${esc(base.title)}」有 ${base.count} 条回复。${moved?'还原后 '+moved+' 条位置会变化。':''}${added?'有 '+added+' 条将回到清单。':''}</p>
    ${difference&&target.restorable?`<p class="reply-list-caution">${difference}</p>`:''}
    <p class="${target.restorable?'reply-list-meta':'reply-list-caution'}">${note}</p>
    ${unavailable?`<p class="reply-list-caution">${unavailable} 条回复已不可用。${target.restorable?'还原后将保留这些空位。':''}</p>`:''}
    ${target.restorable?`<label for="list-history-title">还原后的清单名称</label>
     <input type="text" autocomplete="off" id="list-history-title" aria-describedby="reply-lists-error">`:''}
    <ol>${target.items.map((row,i)=>`<li${row?'':' data-unavailable'}>
      <span class="reply-collection-index">${i+1}</span><div class="reply-collection-detail">
       ${row?`<span class="reply-list-meta">${positions[i]?positions[i]===i+1?'位置未变':'当前第 '+positions[i]+' 条':'将回到清单'}</span>
         ${replyLibrarySummary(row,'')}`:'这条回复已不可用'}
      </div></li>`).join('')}</ol>
   </div>`,'还原预览');
  if(target.restorable)get('title').value=target.title;
 }
 async function preview(header){
  const step=++epoch;
  top=el('s-body').scrollTop;target=header;
  draw('loading','','还原预览');notify(l,'正在核对这个版本的回复…');
  try{
   const packet=await send(l,history+'/'+header.revision);
   if(!live(step))return;
   if(packet?.id!==id||packet.revision!==base.revision||typeof packet.restorable!=='boolean')
    throw Error('历史版本不一致。');
   const version=detail({item:packet.version},id);
   if(!['revision','updated_at','title','count'].every(key=>version[key]===header[key]))
    throw Error('历史记录与预览不一致。');
   target={...version,restorable:packet.restorable};
   comparison();
  }catch(error){if(live(step))failed(error);}
 }
 function nameError(message){
  controls(l);notify(l,'',message);
  const input=get('title');input.focus();input.select();
 }
 async function restore(){
  const name=get('title').value;
  if(!validTitle(name))return nameError('请填写单行清单名称，最多 60 个字符。');
  const step=++epoch;
  pending={revision:base.revision,version:target.revision,title:name.trim(),
   available:target.items.flatMap((row,i)=>row?[i+1]:[]),request_id:crypto.randomUUID()};
  l.writing=true;
  notify(l,'正在还原为新版本…');
  try{
   const packet=await send(l,history+'/restore',pending);
   if(!live(step))return;
   l.writing=false;
   if(!accepted(packet))return failed({},true);
   return result();
  }catch(error){
   if(!live(step))return;
   l.writing=false;
   if(error.status===400){
    pending=null;
    return nameError('无法以此名称还原，请确认名称没有重复。');
   }
   failed(error,![404,405,409,413,415,422].includes(error.status));
  }
 }
 async function verify(){
  const step=++epoch;
  notify(l,'正在核对还原记录…');
  try{
   const packet=await send(l,history);
   if(!live(step))return;
   validate(packet);
   if(accepted(packet.last_restore))return result();
   failed({status:409});
   notify(l,'',packet.revision===base.revision?'清单尚未显示这次还原。':'当前版本与本次还原不一致。');
  }catch(error){if(live(step))failed(error,true);}
 }
 async function result(){
  const step=++epoch;
  dirty=true;
  draw('result','');notify(l,'正在核对还原后的清单…');
  try{
   const packet=await send(l,path);
   if(!live(step))return;
   const latest=detail(packet,id);
   if(latest.revision<pending.revision+1)throw Error('清单版本过旧。');
   if(latest.revision===pending.revision+1&&(latest.title!==pending.title||latest.count!==target.count||
      !target.items.every((row,i)=>row?sameCollectedReply(latest.items[i],row):latest.items[i]===null)))
    return failed({status:409});
   leave();showDetail(l,latest);
   notify(l,latest.revision===pending.revision+1?`已将版本 ${target.revision} 还原为版本 ${latest.revision}。`:
    '清单又有更新，已显示最新内容。');
  }catch(error){if(live(step))failed(error,true);}
 }
 function action(button){
  if(phase==='catalog'&&button.dataset.listVersion){
   const row=versions.find(entry=>entry.revision===Number(button.dataset.listVersion));
   if(row)return preview(row);
  }
  if(phase==='preview'&&target.restorable&&button===apply)return restore();
  if(phase==='refresh'&&button===refresh)return browse(true);
  if(phase==='check'&&button===check)return verify();
 }
 panel.hidden=false;
 show(l,'history');
 return browse(false);
}
