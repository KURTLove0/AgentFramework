'use strict';

// A backup contains only explicitly selected message text. Task identity is
// resolved separately and is checked again immediately before local restore.
const draftBackup=(()=>{
 const current=u=>draftInboxCurrent(u.r)&&u.r.backup===u;
 const ids=rows=>Array.from(new Set(rows.map(row=>row.item.task)));
 const scope=()=>({tenant:state.meta.tenant,workspace:state.workspaceId,principal:state.meta.principal});
 function open(r,opener){
  if(r.backup)return;
  const restore=opener.id==='draft-inbox-restore';
  const u=r.backup={r,restore,opener,owner:scope(),inbox:r.dialog.firstElementChild,
   rows:[],names:new Map(r.names),query:'',request:null,selected:null,results:new Set()};
  r.controller?.abort();r.controller=null;
  u.inbox.hidden=true;
  r.dialog.setAttribute('aria-labelledby','draft-backup-title');
  r.dialog.insertAdjacentHTML('beforeend',`<section class="structured-dialog-form" id="draft-backup-view">
   <div class="dialog-head">
    <h2 id="draft-backup-title" tabindex="-1">${restore?'恢复消息草稿':'备份消息草稿'}</h2>
    <button type="button" class="text-button" id="draft-backup-refresh">${icon('refresh')}重新核对</button>
    <button type="button" class="icon-button" id="draft-backup-close" data-close aria-label="关闭消息草稿">${icon('close')}</button>
   </div>
   <p class="draft-backup-hint">${restore?'仅恢复到原任务。保留已有草稿，不发送消息。':'文件含明文草稿和账号标识，请妥善保管。'}</p>
   <input type="file" accept=".json,application/json" id="draft-backup-file" hidden>
   <div class="draft-backup-tools">
    <button type="button" class="button secondary" id="draft-backup-choose" ${restore?'':'hidden'}>选择备份文件</button>
    <input type="search" autocomplete="off" id="draft-backup-search" placeholder="搜索任务名称、编号或正文" aria-label="搜索任务名称、编号或正文" maxlength="200">
    <button type="button" id="draft-backup-all" class="text-button">全选匹配项</button>
   </div>
   <div class="draft-inbox-panes" id="draft-backup-panes">
    <div id="draft-backup-list" role="group" aria-label="草稿选择"></div>
    <div id="draft-backup-preview">
     <div class="draft-backup-preview-head">
      <strong id="draft-backup-name"></strong>
      <button type="button" class="text-button" id="draft-backup-copy">复制原文</button>
     </div>
     <div id="draft-backup-source"></div>
     <pre id="draft-backup-text" tabindex="0" aria-label="草稿原文"></pre>
    </div>
    <div id="draft-backup-empty"></div>
   </div>
   <div id="draft-backup-feedback">
    <span id="draft-backup-status" role="status"></span>
    <span id="draft-backup-error" role="alert"></span>
   </div>
   <div class="dialog-foot">
    <button type="button" class="button secondary" id="draft-backup-back">返回草稿箱</button>
    <button type="button" class="text-button" id="draft-backup-next" hidden>选择下一批</button>
    <button type="button" class="button primary" id="draft-backup-submit">${restore?'恢复所选':'下载备份'}</button>
   </div>
  </section>`);
  u.view=$('#draft-backup-view');
  const el=u.el=id=>u.view.querySelector('#draft-backup-'+id);
  el('file').addEventListener('change',()=>{
   const file=el('file').files[0];el('file').value='';
   if(current(u)&&file&&!u.saving)readFile(u,file);
  });
  el('search').addEventListener('input',()=>{
   u.query=el('search').value.trim();draw(u);
  });
  u.view.addEventListener('keydown',event=>{
   if(!current(u)||event.isComposing||state.composing||event.keyCode===229)return;
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();back(u);return;}
   if(event.altKey||event.ctrlKey||event.shiftKey||event.metaKey)return;
   const target=event.target,buttons=Array.from(el('list').querySelectorAll('[data-backup-preview]'));
   if(target===el('search')&&['Enter','ArrowDown'].includes(event.key)){
    event.preventDefault();buttons[0]?.focus();
   }
   if(!target.hasAttribute('data-backup-preview'))return;
   const index=buttons.indexOf(target),next={ArrowUp:index-1,ArrowDown:index+1,Home:0,End:buttons.length-1}[event.key];
   if(buttons[next]){event.preventDefault();buttons[next].focus();buttons[next].click();}
  });
  u.view.addEventListener('click',event=>{
   const button=event.target.closest('button');
   if(!button||button.disabled||!current(u))return;
   if(button.hasAttribute('data-backup-preview'))return preview(u,u.rows[Number(button.dataset.backupPreview)]);
   switch(button.id){
    case 'draft-backup-choose':return el('file').click();
    case 'draft-backup-back':return back(u);
    case 'draft-backup-copy':return copy(u);
    case 'draft-backup-all':return selectVisible(u);
    case 'draft-backup-next':return nextBatch(u);
    case 'draft-backup-refresh':return refresh(u);
    case 'draft-backup-submit':return submit(u);
   }
  });
  el('list').addEventListener('change',event=>{
   const box=event.target;
   if(!box.dataset.backupTask||!current(u)||u.request)return;
   const row=u.rows[Number(box.value)];
   if(box.checked&&!u.restore){
    const warning=limitMessage(budget(u),row);
    if(warning){notify(u,'',warning);return;}
   }
   if(box.checked&&u.restore)for(const other of u.rows){
    if(other!==row&&other.item.task===row.item.task)other.checked=false;
   }
   row.checked=box.checked;
   preview(u,row);
   notify(u);
  });
  if(restore){draw(u);notify(u);el('choose').focus();}
  else{refresh(u);el('search').focus();}
 }
 function back(u){
  if(u.saving)return;
  const {r}=u;
  r.backup=null;u.request?.abort();u.view.remove();u.inbox.hidden=false;
  r.dialog.setAttribute('aria-labelledby','draft-inbox-title');
  u.opener.focus({preventScroll:true});
  if(u.results.size){
   r.onlyReview=false;r.query='';r.selected=u.results.values().next().value;r.view=null;
   $('#draft-inbox-search').value='';
  }
  loadDraftInbox(r);
 }
 function selectedRows(u){return u.rows.filter(row=>row.checked&&!row.reason);}
 function budget(u){
  const checked=selectedRows(u);
  return {count:draftBackupFile.maxItems-checked.length,
   bytes:draftBackupFile.capacity(u.owner)-checked.reduce((sum,row)=>sum+row.bytes,0)};
 }
 function limitMessage(remaining,row){
  if(!remaining.count)return '每次最多 100 份。请分批选择。';
  return row.bytes>remaining.bytes?'文件上限为 4 MiB，请分批备份。':'';
 }
 function allSelected(u){
  const tasks=new Set(u.filtered.filter(row=>row.checked&&!row.reason).map(row=>row.item.task));
  if(!u.restore&&tasks.size){
   const next=u.filtered.find(row=>!row.reason&&!row.checked);
   return !next||!!limitMessage(budget(u),next);
  }
  return u.filtered.every(row=>row.reason||row.checked||u.restore&&tasks.has(row.item.task));
 }
 function sync(u){
  const {el,request,filtered,restore}=u;
  const count=selectedRows(u).length;
  for(const box of el('list').querySelectorAll('[data-backup-task]')){
   const row=u.rows[Number(box.value)];
   box.checked=row.checked;box.disabled=!!request||!!row.reason;
  }
  el('all').textContent=filtered.some(row=>!row.reason)&&allSelected(u)?'取消匹配项':'全选匹配项';
  el('all').disabled=!!request||!filtered.some(row=>!row.reason);
  el('next').hidden=restore||!u.rows.some(row=>row.handedOff)||!filtered.some(row=>!row.handedOff);
  el('refresh').disabled=!!request;
  el('refresh').hidden=restore&&!u.file;
  el('submit').disabled=!!request||!count;
  el('submit').setAttribute('aria-busy',String(!!u.saving));
  el('submit').textContent=(u.saving?'正在恢复…':restore?'恢复所选':'下载备份')+(count&&!u.saving?'（'+count+'）':'');
  el('back').disabled=el('close').disabled=el('choose').disabled=!!u.saving;
  el('search').hidden=el('all').hidden=restore&&!u.rows.length;
  el('choose').textContent=u.file?'更换文件':'选择备份文件';
 }
 function notify(u,message='',error=''){
  const {el}=u;
  const count=selectedRows(u).length;
  const caption=u.restore?'同一任务只恢复一个版本。':'每次最多 100 份，文件上限 4 MiB。';
  el('status').textContent=message||(u.rows.length?`已选 ${count} / ${u.rows.length} 份 · ${caption}`:
   u.restore?'备份文件只在本机读取。':'');
  el('error').textContent=error;
  el('feedback').scrollTop=error?el('feedback').scrollHeight:0;
  sync(u);
 }
 function nextBatch(u){
  // Only preselect remaining matches. The user still initiates each download.
  for(const row of u.rows)row.checked=false;
  selectVisible(u,true);
  const first=u.filtered.find(row=>row.checked);
  if(!first)return;
  preview(u,first);
  u.el('list').querySelector('[data-backup-preview="'+first.index+'"]')?.focus();
 }
 function selectVisible(u,remainingOnly=false){
  const add=!allSelected(u);
  const prior=new Set(selectedRows(u).map(row=>row.item.task));
  const duplicates=new Set();
  const remaining=budget(u);
  let warning='';
  for(const row of u.filtered){
   if(row.reason||row.checked===add||remainingOnly&&row.handedOff)continue;
   if(add){
    if(u.restore&&prior.has(row.item.task)){
     if(!u.filtered.some(other=>other.checked&&other.item.task===row.item.task))duplicates.add(row.item.task);
     continue;
    }
    if(u.restore&&row.pair){
     duplicates.add(row.item.task);continue;
    }
    if(!u.restore){
     warning=limitMessage(remaining,row);
     if(warning)break;
     remaining.count--;remaining.bytes-=row.bytes;
    }
   }
   row.checked=add;
  }
  notify(u,'',warning||(duplicates.size?'同一任务有两份草稿，请逐一核对后手动选择。':''));
 }
 function title(u,row){return u.names.get(row.item.task)?.title||row.item.task;}
 function label(u,row){
  const t=row.item.updated_at;
  return [u.names.get(row.item.task)?.archived&&'已归档',row.item.kind==='shared'?'共享副本':row.pair?'本页副本':'消息草稿',
   t&&time(t/1000,true)].filter(Boolean).join(' · ');
 }
 function preview(u,row){
  u.selected=row;
  const {el}=u;
  el('preview').hidden=!row;
  el('name').textContent=row?title(u,row):'';
  el('name').title=el('name').textContent;
  el('source').textContent=row?(row.reason?[row.reason,row.item.task]:[row.item.task,label(u,row)]).join(' · '):'';
  el('source').title=el('source').textContent;
  el('text').replaceChildren();
  if(row)showDraftText(el('text'),row.item.text,u.query);
  for(const button of el('list').querySelectorAll('[data-backup-preview]'))
   button.setAttribute('aria-pressed',String(u.rows[Number(button.dataset.backupPreview)]===row));
  el('copy').disabled=false;
 }
 function draw(u){
  const {el,query,rows}=u;
  const term=query.toLowerCase(),visible=u.filtered=rows.filter(row=>!term||
   [row.item.task,title(u,row),row.item.text].some(value=>value.toLowerCase().includes(term)));
  const list=el('list');
  list.hidden=!visible.length;el('empty').hidden=!!visible.length;
  el('empty').textContent=visible.length?'':rows.length?'没有匹配的草稿，请更换关键词。':
   u.reading?'正在读取备份…':u.file?u.request?'正在核对原任务…':'备份仍在本页，可重试或更换文件。':
   u.restore?'选择从「消息草稿」下载的 JSON 文件。可先核对每份原文，再选择要恢复的草稿。':
   '没有可备份的消息草稿。待核对的发送和排队修改请回到原对话处理。';
  list.innerHTML=visible.map(row=>{
   const name=title(u,row),note=label(u,row),i=row.index;
   return `<div class="draft-backup-row">
    <input type="checkbox" data-backup-task="${esc(row.item.task)}" data-backup-kind="${row.item.kind}" value="${i}"
     aria-label="选择${esc(name+' · '+note)}" aria-describedby="draft-backup-note-${i}">
    <button type="button" data-backup-preview="${i}" aria-controls="draft-backup-preview">
     <strong>${esc(name)}</strong>
     <span>${esc(note)}</span>
     <span id="draft-backup-note-${i}" class="${row.ok?'is-restored':'is-skipped'}">${esc(row.reason||'')}</span>
    </button>
   </div>`;
  }).join('');
  preview(u,visible.includes(u.selected)?u.selected:visible[0]);
  sync(u);
 }
 async function copy(u){
  const row=u.selected;
  if(!row)return;
  u.el('copy').disabled=true;
  try{
   await navigator.clipboard.writeText(row.item.text);
   if(current(u)&&u.selected===row)notify(u,'已复制草稿原文。');
  }catch{
   if(!current(u)||u.selected!==row)return;
   const text=u.el('text'),range=document.createRange();
   text.focus();range.selectNodeContents(text);
   const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
   notify(u,'','无法自动复制，已选中原文，可手动复制。');
  }finally{if(current(u)&&u.selected===row)u.el('copy').disabled=false;}
 }
 function collect(){
  const {items,warnings}=scanDraftCatalog(),files=[];
  for(const item of items){
   // An unconfirmed send or queue edit must never be turned into a new
   // message. A separate draft typed after sending can still be saved.
   for(const kind of ['draft','shared']){
    const text=kind==='draft'?item.text:item.shared;
    if(!text||text===item.pending?.text||text===item.queue?.text)continue;
    let updated_at=item.updated_at;
    if(kind==='shared'){
     const {tenant,workspace,principal}=scope();
     try{
      const other=readSharedChatDraft([tenant,workspace,principal,item.task].join(':'));
      if(other.text!==text)throw Error();
      updated_at=other.updated_at;
     }catch{warnings.push('部分共享副本已变化，请重新核对。');continue;}
    }
    files.push({task:item.task,kind,text,updated_at});
   }
  }
  return {files,warnings};
 }
 function makeRows(items){
  const counts=new Map();
  for(const {task} of items)counts.set(task,(counts.get(task)||0)+1);
  return items.map((item,index)=>({item,index,bytes:draftBackupFile.itemBytes(item),checked:false,pair:counts.get(item.task)>1}));
 }
 function download(u,rows){
  const {files}=collect();
  if(!rows.every(({item})=>files.some(current=>current.task===item.task&&current.kind===item.kind&&
     current.text===item.text&&current.updated_at===item.updated_at))){
   notify(u,'','所选草稿已有变化，未下载。请重新核对后选择。');
   return;
  }
  let raw;
  try{raw=draftBackupFile.encode(u.owner,rows.map(row=>row.item));}
  catch(error){notify(u,'',error.message);return;}
  let link,url;
  try{
   link=document.createElement('a');
   url=URL.createObjectURL(new Blob([raw],{type:'application/json;charset=utf-8'}));
   link.href=url;link.download='message-drafts.json';
   u.view.append(link);link.click();
   for(const row of rows)row.handedOff=true;
   notify(u,`已将 ${rows.length} 份草稿交给浏览器下载。请确认文件已保存。`);
  }catch{notify(u,'','未能下载备份，请重试或复制原文。');}
  finally{link?.remove();if(url)setTimeout(()=>URL.revokeObjectURL(url),30000);}
 }
 const active=(u,request)=>current(u)&&u.request===request&&!request.signal.aborted;
 async function readFile(u,file){
  u.request?.abort();
  const request=u.request=new AbortController();
  u.reading=true;u.file=null;u.rows=[];u.query='';u.el('search').value='';
  draw(u);notify(u,'正在读取备份…');
  try{
   if(file.size>draftBackupFile.maxBytes)throw Error('备份文件超过 4 MiB，请选择较小的文件。');
   const bytes=new Uint8Array(await file.arrayBuffer());
   if(!active(u,request))return;
   u.file=draftBackupFile.decode(u.owner,bytes);
  }catch(error){
   if(!active(u,request))return;
   u.reading=false;u.request=null;
   draw(u);notify(u,'',error instanceof DOMException?'文件读取失败，请重新选择。':error.message);
   u.el('choose').focus();return;
  }
  u.reading=false;u.request=null;
  refresh(u);
 }
 function deny(error){
  if(![401,403,410].includes(error.status))return false;
  closeDraftInbox(true);toast('当前会话已变化，请刷新页面后核对。');return true;
 }
 async function refresh(u){
  if(u.saving||u.restore&&!u.file)return;
  u.request?.abort();
  u.query='';u.el('search').value='';u.selected=null;
  if(!u.restore){
   // The inbox may be offline. Reuse any titles it already loaded.
   const {files,warnings}=collect();
   u.rows=makeRows(files);
   draw(u);notify(u,'',warnings.join(' '));return;
  }
  const request=u.request=new AbortController();
  const rows=makeRows(u.file.items);
  u.rows=[];u.names.clear();
  draw(u);notify(u,'正在核对原任务和本机草稿…');
  try{
   const tasks=await readDraftNames(u.r,ids(rows),request.signal);
   if(!active(u,request))return;
   for(const task of tasks)u.names.set(task.task_id,task);
  }catch(error){
   if(!active(u,request)||deny(error))return;
   u.request=null;
   draw(u);notify(u,'','暂时无法核对原任务，未写入。请重新核对。');
   u.el('refresh').focus();return;
  }
  u.request=null;u.rows=rows;
  for(const row of rows){
   const task=row.item.task;
   if(!u.names.has(task)){row.reason='找不到可访问的原任务';continue;}
   row.before=draftRestore.inspect(u.owner,task);
   row.reason=row.before.reason;
  }
  draw(u);
  const count=rows.filter(row=>row.reason).length;
  notify(u,`${time(u.file.created_at/1000,true)} 的备份 · ${rows.length} 份${count?' · '+count+' 份不可恢复':''}`);
  u.el('search').focus({preventScroll:true});
 }
 async function submit(u){
  if(u.request)return;
  const rows=selectedRows(u);
  if(!rows.length)return;
  if(!u.restore)return download(u,rows);
  const tasks=ids(rows);
  if(tasks.length!==rows.length){notify(u,'','每个任务请选择一份草稿。');return;}
  const request=u.request=new AbortController();
  const valid=()=>active(u,request);
  u.saving=true;
  notify(u,'正在重新核对原任务…');
  let verified;
  try{
   verified=await readDraftNames(u.r,tasks,request.signal);
  }catch(error){
   if(!valid()||deny(error))return;
   u.request=null;u.saving=false;
   notify(u,'','无法核对原任务，未写入。请检查连接后重试。');
   u.el('submit').focus();return;
  }
  if(!valid())return;
  const allowed=new Set(verified.map(row=>row.task_id));
  let saved=0;
  for(const [i,row] of rows.entries()){
   if(!valid())return;
   u.el('status').textContent=`正在恢复 ${i+1} / ${rows.length}…`;
   const result=allowed.has(row.item.task)?
    await draftRestore.apply(u.owner,row.item,row.before,valid):{reason:'原任务已不可访问'};
   if(!valid())return;
   if(result.ok){saved++;u.results.add(row.item.task);}
   else if(!allowed.has(row.item.task))u.names.delete(row.item.task);
   for(const other of u.rows){
    if(other.item.task!==row.item.task)continue;
    other.checked=false;other.ok=other===row&&result.ok;
    other.reason=other!==row&&result.ok?'此任务已恢复另一个版本':result.reason;
   }
  }
  u.request=null;u.saving=false;
  draw(u);
  const skipped=rows.length-saved;
  notify(u,`已恢复 ${saved} 份${skipped?'，跳过 '+skipped+' 份':''}。未发送消息。`,
   skipped?'请查看各项原因，处理后可重新核对。':'');
  u.el('back').focus({preventScroll:true});
 }
 return {open};
})();
