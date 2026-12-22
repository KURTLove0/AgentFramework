'use strict';

// The file and the preview are local to this dialog. Only the existing
// schedule editor can submit settings or check a previous save receipt.
const dailyTransfer=(()=>{
 const file=dailyDraftFile,store=dailyDraftStore;
 const el=id=>document.getElementById('daily-transfer-'+id);
 const dialog=el('dialog'),opener='daily-draft-transfer';
 let active=null;
 const current=s=>s===active&&dialog.open&&(!s.editor||operationSettingsCurrent(s.editor))&&operationSettingsContextCurrent(s)&&
  state.routeHash===location.hash&&state.meta?.workspace?.id===s.workspace&&s.origin===directorySaveOrigin();
 const ongoing=(s,request)=>current(s)&&request===s.request&&!request.signal.aborted;
 const stamp=ms=>new Date(ms).toLocaleString('zh-CN',{hour12:false});
 const title=record=>(record.kind==='dates'?'日期调整':'计划设置')+' · v'+record.base.revision;
 const selected=s=>s.rows.filter(row=>row.checked&&!row.reason);
 const ready=s=>s.rows.filter(row=>!row.reason);
 const bytes=rows=>rows.reduce((sum,row)=>sum+row.bytes,0);
 const fits=(s,rows)=>rows.length<=file.maxItems&&bytes(rows)<=file.capacity(s.origin);
 function note(text='',error=''){
  el('status').textContent=text;
  el('error').textContent=error;
  el('feedback').scrollTop=error?el('feedback').scrollHeight:0;
 }
 function summary(record){
  if(record.kind==='dates')return record.day+(record.until?' 至 '+record.until+' · 范围待应用':'');
  const {draft,base,position}=record;
  const index=position?.index??draft.tasks.findIndex((t,i)=>!dailyMergeEqual(t,base.tasks[i]));
  const goal=(draft.tasks[index]?.goal||'').trim();
  if(!goal)return draft.tasks.length+' 项模板 · '+(draft.daily_time||'未填时间')+' '+draft.timezone;
  const chars=Array.from(goal);
  return chars.slice(0,80).join('')+(chars.length>80?'…':'');
 }
 function describe(settings){
  const timing=[settings.enabled?'定时派发':'手动生成',settings.daily_time||'未填时间',settings.timezone||'未填时区',
   settings.auto_start?'自动启动':'手动启动',settings.tasks.length+' 项模板'].join(' · ');
  return `<p>${esc(timing)}</p>`+settings.tasks.map((task,i)=>{
   const flags=[task.grant&&'业务写入',task.consent&&'发送上下文',task.mcp_consent&&'受控读取'].filter(Boolean);
   const date=dailyTemplateDateLabel(task);
   const agent=state.agents.find(a=>a.id===task.agent_id);
   return `<section>
    <h4>任务 ${i+1} · ${esc(agent?.name||task.agent_id)} · v${task.agent_revision}</h4>
    <p>${esc(dailyRepeatLabel(task.weekdays))} · ${task.execution_mode==='conversation'?'按目标执行':'业务任务'} · ${esc(task.change_id||'未填对象')}</p>
    <p>${flags.length?'已勾选 '+flags.join('、'):'未勾选授权'}${agent?' · '+esc(task.agent_id):' · 请核对智能体'}</p>
    ${date?`<p>${esc(date)}</p>`:''}
    <pre>${esc(task.goal||'（未填写目标）')}</pre>
   </section>`;
  }).join('');
 }
 function preview(s,index){
  const row=s.rows[index],target=el('preview');
  for(const button of el('list').querySelectorAll('[data-transfer-preview]'))
   button.setAttribute('aria-pressed',String(Number(button.dataset.transferPreview)===index));
  if(!row){
   target.textContent=s.reading?'正在核对…':s.importing?
    (s.packet?'文件已读取，请重新核对当前计划。':'请选择原账号和工作空间的计划草稿文件。'):
    '换浏览器前，先在原标签页备份草稿。已有文件时，点「从文件恢复」。';
   return;
  }
  s.index=index;
  const {record:r,updated_at:at}=row.item;
  target.innerHTML=`<h3>${title(r)} · ${esc(stamp(at))}</h3>
   ${r.kind==='dates'?`<p>${esc(summary(r))}</p>`:''}
   <p>${esc(row.reason||row.info||'本页副本')}${r.pending?' · 保存结果待核对':''}</p>
   <details><summary>查看编辑前的计划</summary>${describe(r.base)}</details>
   <h3>草稿内容</h3>${describe(r.draft)}`;
  target.scrollTop=0;
 }
 function controls(s){
  const rows=selected(s),available=ready(s).length;
  const blocked=s.reading||s.result||s.stale;
  el('submit').disabled=blocked||!rows.length;
  el('all').disabled=blocked||!available;
  el('all').textContent=rows.length&&rows.length===available?'取消全选':'全选';
  el('next').hidden=s.importing||!s.rows.some(r=>r.handedOff)||s.rows.every(r=>r.handedOff);
  el('next').disabled=blocked;
  el('tools').hidden=!!s.editor;
  el('submit').textContent=s.importing?'恢复所选':'下载备份';
  el('submit').hidden=s.result;
  el('done').hidden=!s.result;
  el('undo').hidden=!s.result||!s.created.length;
  el('all').hidden=s.result;
  el('back').hidden=!s.importing;
  el('choose').textContent=s.importing?'另选文件':'从文件恢复';
  el('refresh').hidden=s.importing&&!s.packet||s.result;
  el('refresh').disabled=s.reading;
  el('list').setAttribute('aria-busy',String(s.reading));
  for(const box of el('list').querySelectorAll('[data-transfer-select]')){
   const row=s.rows[Number(box.dataset.transferSelect)];
   box.checked=row.checked;
   box.disabled=blocked||!!row.reason;
  }
  if(s.result||s.reading||s.stale)return;
  if(!s.rows.length){
   note(s.importing?'':'本页暂无可备份的计划草稿。');
   return;
  }
  const skipped=s.rows.length-available;
  note('已选 '+rows.length+' / '+s.rows.length+' 份'+(skipped?' · 跳过 '+skipped+' 份':'')+
   (s.importing?' · 当前 v'+s.settings.revision:rows.length?' · '+Math.ceil(bytes(rows)/1024)+' KiB':''));
 }
 function draw(s){
  el('title').textContent=s.editor?'备份当前输入':s.importing?'恢复计划草稿':'备份计划草稿';
  el('notice').textContent=s.importing?
   '只恢复到本页，保留已有草稿。临时授权、定时和自动启动需重新确认。':
   '文件含明文目标、原计划、授权选项和账号标识，请妥善保管。'+
    (s.editor?'下载不更新本页副本。':'最多 32 份、4 MiB。');
  const list=el('list');
  list.innerHTML=s.rows.map((row,i)=>{
   const r=row.item.record;
   const label='第 '+(i+1)+' 份，'+title(r);
   return `<div data-transfer-row="${i}">
    <label><input type="checkbox" data-transfer-select="${i}" aria-label="选择${label}"></label>
    <button type="button" data-transfer-preview="${i}" aria-controls="daily-transfer-preview">
     ${title(r)}<time>${esc(stamp(row.item.updated_at))}</time>
     <bdi>${esc(summary(r))}</bdi>
     ${r.pending?'<span>保存结果待核对</span>':''}
     <span data-transfer-downloaded ${row.handedOff?'':'hidden'}>已交给浏览器下载</span>
     <span>${esc(row.reason||row.info||'')}</span>
    </button>
   </div>`;
  }).join('')||`<p>${s.reading?'正在读取…':s.importing?'等待核对':'没有可备份的草稿'}</p>`;
  list.scrollTop=0;
  preview(s,Math.min(s.index,s.rows.length-1));
  controls(s);
 }
 function showLocal(s){
  s.request?.abort();
  Object.assign(s,{importing:false,packet:null,reading:false,stale:false,result:false,index:0,rows:[],created:[]});
  try{
   const entries=store.list(s.origin);
   s.rows=entries.filter(e=>e.record).map(entry=>{
    const item={record:entry.record,updated_at:entry.at};
    return {item,bytes:file.itemBytes(item),entry,checked:false};
   });
   draw(s);
   const damaged=entries.length-s.rows.length;
   if(damaged)note('有 '+damaged+' 份草稿无法读取，已排除。');
  }catch(error){draw(s);note('',error.message);}
 }
 function download(s){
  const rows=selected(s);
  let url,link;
  try{
   if(!s.editor&&!rows.every(row=>store.current(s.origin,row.entry))){
    s.stale=true;controls(s);note('','所选草稿已变化，未下载。请重新核对。');return;
   }
   const raw=file.encode(s.origin,rows.map(r=>r.item));
   link=document.createElement('a');
   url=URL.createObjectURL(new Blob([raw],{type:'application/json;charset=utf-8'}));
   link.href=url;link.download='daily-drafts.json';
   dialog.append(link);link.click();
   for(const row of rows){
    row.handedOff=true;
    el('list').children[s.rows.indexOf(row)].querySelector('[data-transfer-downloaded]').hidden=false;
   }
   controls(s);
   note('已交给浏览器下载 '+rows.length+' 份草稿。请确认文件已保存。');
  }catch(error){note('',error.code?error.message:'备份下载失败，请重新核对后重试。');}
  finally{link?.remove();if(url)setTimeout(()=>URL.revokeObjectURL(url),30000);}
 }

 function classify(s,settings){
  const local=new Set(store.list(s.origin).filter(e=>e.record).map(e=>file.identity(e.record)));
  const seen=new Set();
  return s.packet.items.map(item=>{
   const {record}=item,base=record.base,key=file.identity(record);
   let reason='',info='';
   if(local.has(key))reason='本页已有相同草稿';
   else if(seen.has(key))reason='文件内重复，已跳过';
   else if(base.revision>settings.revision)reason='原计划版本比当前版本新，仅供预览';
   else if(base.revision===settings.revision&&operationSettingsComparable(base)!==operationSettingsComparable(settings))
    reason='原计划与当前版本不符，仅供预览';
   else if(base.revision<settings.revision)info='当前已更新至 v'+settings.revision+'，继续编辑时需核对';
   else info='可恢复到本页';
   seen.add(key);
   return {item,reason,info,checked:!reason};
  });
 }
 function restore(s){
  // Each insertion is independent. On quota errors leave the successful
  // copies visible, and never turn a retry into a duplicate or overwrite.
  const rows=selected(s);
  let error='';
  for(const row of rows){
   if(error){row.reason='本次未恢复';continue;}
   try{
    const entry=store.write(s.origin,null,row.item.record);
    s.created.push({row,entry});
    row.reason='已恢复到本页';
   }catch(e){
    error=e.message;row.reason='恢复失败';
   }
  }
  if(!s.created.length){
   s.stale=true;controls(s);note('未恢复任何草稿。',error+' 请重新核对。');return;
  }
  for(const row of s.rows){
   if(!row.reason)row.reason='本次未选';
   row.checked=false;
  }
  s.result=true;
  draw(s);
  note('已恢复 '+s.created.length+' / '+rows.length+' 份，未提交计划。',error);
  el('done').focus();
 }
 function undo(s){
  let removed=0;
  for(const {entry,row} of s.created){
   try{
    store.remove(s.origin,entry);
    row.reason='已撤销恢复';
    removed++;
   }catch{row.reason='无法撤销，请核对本页副本';}
  }
  const blocked=s.created.length-removed;
  s.created=[];
  draw(s);
  note('已撤销 '+removed+' 份草稿的恢复。',blocked?blocked+' 份副本有变化或无法读取，未删除。':'');
  el('done').focus();
 }
 function sameSettings(left,right){
  return left.revision===right.revision&&operationSettingsComparable(left)===operationSettingsComparable(right);
 }
 async function review(s,input=null,commit=false){
  s.request?.abort();
  const request=s.request=new AbortController();
  const previous=s.rows;
  s.reading=true;
  s.stale=false;
  if(input){
   Object.assign(s,{importing:true,packet:null,result:false,created:[],rows:[],index:0,settings:null});
   draw(s);
  }else controls(s);
  note(input?'正在读取备份…':'正在核对计划和本页草稿…');
  try{
   if(input){
    if(input.size>file.maxBytes)throw Error('备份文件超过 4 MiB，请选择较小的文件。');
    let raw;
    try{raw=new Uint8Array(await input.arrayBuffer());}
    catch{throw Error('文件读取失败，请重新选择。');}
    if(!ongoing(s,request))return;
    s.packet=file.decode(s.origin,raw);
   }
   const {settings}=await api('/api/workspace-schedule',undefined,15000,true,{
    workspace:s.workspace,requireSession:true,signal:request.signal
   });
   if(!ongoing(s,request))return;
   const known=state.dailyOperations?.settings;
   if(!Number.isSafeInteger(settings?.revision)||!Array.isArray(settings.tasks)||!known||
      [known,s.settings].some(v=>v&&(settings.revision<v.revision||
        settings.revision===v.revision&&!sameSettings(settings,v))))
    throw Error('尚未读到一致的计划版本。');
   const rows=classify(s,settings);
   const changed=commit&&(!sameSettings(s.settings,settings)||rows.some((row,i)=>row.reason!==previous[i].reason));
   if(!input&&previous.length)for(const [i,row] of rows.entries()){
    if(!row.reason)row.checked=previous[i].checked&&!previous[i].reason;
   }
   Object.assign(s,{rows,reading:false,settings});
   if(commit&&!changed)return restore(s);
   draw(s);
   if(changed)note('当前 v'+settings.revision,'计划或本页草稿已变化，未恢复。请核对后再确认。');
   if(input||changed)(el('list').querySelector('[data-transfer-preview]')||el('choose')).focus();
  }catch(error){
   if(!ongoing(s,request))return;
   s.reading=false;s.stale=true;
   if(!s.rows.length)draw(s);
   else controls(s);
   note('',s.packet?'核对未完成，请重新核对。'+(error.code?error.message:''):error.message);
   (s.packet?el('refresh'):el('choose')).focus();
  }
 }
 function toggle(s,index,checked){
  const row=s.rows[index];
  if(!row||row.reason)return;
  row.checked=checked;
  const overflow=!s.importing&&!fits(s,selected(s));
  if(overflow)row.checked=false;
  preview(s,index);controls(s);
  if(overflow)note('已选 '+selected(s).length+' 份。','超出单个文件上限，请分批备份。');
 }
 function all(s,next=false){
  const available=ready(s).filter(row=>!next||!row.handedOff);
  const clear=!next&&available.every(row=>row.checked);
  if(next)for(const row of s.rows)row.checked=false;
  let count=0,remaining=file.capacity(s.origin);
  for(const row of available){
   row.checked=!clear&&(s.importing||count<file.maxItems&&row.bytes<=remaining);
   if(row.checked){count++;remaining-=row.bytes||0;}
  }
  controls(s);
  if(next&&count){
   const index=s.rows.findIndex(row=>row.checked);
   preview(s,index);
   el('list').querySelector('[data-transfer-preview="'+index+'"]').focus();
  }
  if(!clear&&count<available.length)note('已选 '+count+' 份。','超出单个文件上限，请分批备份。');
 }
 // When storage is unavailable, take a detached snapshot of the current
 // form. No storage access is needed to preview or download this copy.
 function backupEditor(editor,record){
  if(dialog.open||!operationSettingsCurrent(editor)||editor.copy.origin!==directorySaveOrigin())return;
  const item={record,updated_at:Date.now()};
  const row={item,bytes:file.itemBytes(item),checked:true,info:'当前编辑器中的输入'};
  const s=active={...operationSettingsContext(),origin:editor.copy.origin,editor,created:[],index:0,rows:[row]};
  draw(s);
  dialog.showModal();
  el('preview').focus();
 }
 function open(){
  if(state.view!=='daily'||state.routeHash!==location.hash||$('dialog[open]')||
     !state.workspaceId||state.meta?.workspace?.id!==state.workspaceId)return;
  const s=active={...operationSettingsContext(),origin:directorySaveOrigin()};
  showLocal(s);
  dialog.showModal();
  (el('list').querySelector('[data-transfer-preview]')||el('choose')).focus();
 }
 function close(){
  const s=active;
  if(!s)return;
  s.request?.abort();active=null;
  el('file').value='';
  el('preview').replaceChildren();el('list').replaceChildren();
  note();
  if(s.editor){
   if(operationSettingsCurrent(s.editor))$('#daily-draft-export')?.focus();
   return;
  }
  if(!operationSettingsContextCurrent(s)||location.hash!==state.routeHash||state.meta?.workspace?.id!==s.workspace||
     s.origin!==directorySaveOrigin()||$('dialog[open]'))return;
  render();
  const key=s.created[0]?.entry.key;
  const target=key&&document.getElementById('resume-'+key)||document.getElementById(opener);
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 document.addEventListener('click',event=>{
  if(event.target.closest('#'+opener)?.isConnected)open();
 });
 dialog.addEventListener('close',()=>{if(!dialog.open)close();});
 window.addEventListener('hashchange',()=>{if(dialog.open)dialog.close();});
 dialog.addEventListener('change',event=>{
  const s=active;
  if(!s||!current(s))return;
  const input=event.target;
  if(input===el('file')&&!s.editor){
   const chosen=input.files[0];input.value='';
   if(chosen)void review(s,chosen);
  }else if(input.matches('[data-transfer-select]')&&!input.disabled)
   toggle(s,Number(input.dataset.transferSelect),input.checked);
 });
 dialog.addEventListener('click',event=>{
  const s=active,button=event.target.closest('button');
  if(!s||!current(s)||!button||button.disabled)return;
  if(button.hasAttribute('data-transfer-preview'))return preview(s,Number(button.dataset.transferPreview));
  if(s.editor&&button!==el('submit'))return;
  if(button===el('choose'))return el('file').click();
  if(button===el('back')){showLocal(s);el('choose').focus();return;}
  if(button===el('done'))return dialog.close();
  if(button===el('undo')&&s.result)return undo(s);
  if(s.reading||s.result)return;
  if(button===el('refresh'))return s.importing?void review(s):showLocal(s);
  if(s.stale)return;
  if(button===el('all'))all(s);
  if(button===el('next'))all(s,true);
  if(button===el('submit')&&selected(s).length){
   if(s.importing)void review(s,null,true);
   else download(s);
  }
 });
 return {backupEditor};
})();
