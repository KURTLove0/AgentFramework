'use strict';

// A transfer lives only inside the current run history dialog. No task data,
// request IDs, page cursors or local preset IDs belong in the file.
const runPresetTransfer=(()=>{
 const dialog=$('#run-presets-dialog'),form=$('#run-presets-form'),content=$('#run-presets-content');
 const footer=$('.dialog-foot',dialog),title=$('#run-presets-title'),alert=$('#run-presets-error');
 const el=id=>document.getElementById('preset-'+id);
 const active=u=>!!u&&runPresetCurrent(u.session)&&u.session.transfer===u&&dialog.open;
 const project=({name,query,relative})=>({name,query,relative});
 function open(session,kind){
  const importing=kind==='import';
  const scope={tenant:state.meta.tenant,workspace:state.workspaceId,principal:state.meta.principal};
  const u=session.transfer={session,scope,importing,version:0,rows:[],done:false};
  session.mode=kind;dialog.classList.add('preset-transfer');
  title.textContent=importing?'恢复常用筛选':'备份常用筛选';
  content.innerHTML=importing?`
   <div id="preset-source">
    <p id="preset-source-summary">选择从「常用筛选」下载的 JSON 文件，最大 1 MiB。文件仅在本机读取。</p>
    <input type="file" id="preset-file" accept=".json,application/json" hidden>
    <button class="button secondary" type="button" id="preset-choose">选择文件</button>
   </div>`:'<p>选择要下载的筛选，每份文件最多 200 项。文件包含关键词、筛选条件及账号和工作空间标识，请妥善保管。</p>';
  content.insertAdjacentHTML('beforeend',`
   <div id="preset-tools" hidden>
    <p id="preset-total" role="status"></p>
    <button id="preset-all" class="text-button" type="button"></button>
   </div>
   <ul id="preset-items" aria-label="筛选内容"></ul>`);
  footer.innerHTML=`
   <button id="preset-return" type="button" class="button secondary">返回</button>
   <span id="preset-count" role="status"></span>
   <button id="preset-confirm" type="button" class="button primary" disabled>${importing?'恢复所选':'下载备份'}</button>`;
  alert.hidden=true;alert.replaceChildren();$('.run-presets-body',dialog).scrollTop=0;
  if(importing)el('choose').focus();
  else{review(u);if(alert.hidden)title.focus();}
 }
 function back(u){
  u.version++;
  loadRunPresets(u.session,'list',u.importing?'preset-restore':'preset-backup');
 }
 function copyName(name,reserved){
  for(let i=1;;i++){
   const suffix='（副本'+(i===1?'':i)+'）';
   let root=name.slice(0,48-suffix.length).replace(/[\ud800-\udbff]$/,'').trimEnd();
   const candidate=root+suffix;
   if(!reserved.has(candidate)){reserved.add(candidate);return candidate;}
  }
 }
 function makeRows(u,local){
  const items=u.importing?u.packet.items:local.map(project);
  const byName=new Map(local.map(row=>[row.name,row]));
  const reserved=new Set([...byName.keys(),...items.map(row=>row.name)]);
  return items.map(item=>{
   const found=u.importing&&byName.get(item.name);
   if(!found)return {item,kind:'new',choice:u.importing?'add':'skip'};
   if(runPresetFile.same(found,item))return {item,kind:'same',choice:'skip'};
   return {item,found,kind:'conflict',choice:'skip',copy:copyName(item.name,reserved)};
  });
 }
 function rowHTML(u,row,i){
  const {item,kind,found,choice}=row,name=esc(item.name);
  const meta=item=>runPresetPreview(item.query,item.relative);
  const label=`<strong id="preset-name-${i}">${name}</strong>`;
  if(kind==='conflict')return `<li data-preset-index="${i}" class="preset-conflict">
   <div class="preset-name">${label}<span>同名，条件不同</span></div>
   <div class="preset-compare">
    <div><b>本机</b>${meta(found)}</div><div><b>备份</b>${meta(item)}</div>
   </div>
   <div class="preset-resolution">
    <select data-no-picker aria-label="同名筛选「${name}」的处理方式" id="preset-choice-${i}">
     <option value="skip">保留本机</option><option value="copy">另存副本</option><option value="replace">替换本机</option>
    </select>
    <span id="preset-difference-${i}"></span>
   </div>
  </li>`;
  if(kind==='same')return `<li data-preset-index="${i}">
   <div class="preset-name">${label}<span>条件相同，已跳过</span></div>${meta(item)}
  </li>`;
  return `<li data-preset-index="${i}">
   <label class="preset-tick"><input type="checkbox" id="preset-choice-${i}" ${choice==='add'?'checked':''}>${label}</label>
   ${meta(item)}
  </li>`;
 }
 function selections(u){
  return u.rows.filter(row=>row.choice!=='skip');
 }
 function update(u){
  const chosen=selections(u),n=chosen.length,total=u.rows.filter(row=>row.kind==='new').length;
  const replace=chosen.filter(row=>row.choice==='replace').length;
  const over=n>runPresetFile.maxItems;
  const count=over?'最多选择 200 项':u.importing?`新增 ${n-replace} 项 · 替换 ${replace} 项`:`已选 ${n} 项`;
  el('count').textContent=count;
  el('confirm').disabled=!n||over||u.stale||u.session.writing;
  el('all').hidden=!total;
  u.all=total===chosen.filter(row=>row.kind==='new').length;
  el('all').textContent=u.importing?(u.all?'取消选择新增项':'全选新增项'):(u.all?'取消全选':'全选');
  if(u.importing){
   const conflicts=u.rows.filter(row=>row.kind==='conflict').length;
   el('total').textContent=`共 ${u.rows.length} 项 · 可新增 ${total} 项 · 同名条件不同 ${conflicts} 项`;
  }else el('total').textContent=`本机共 ${total} 项`;
 }
 function changed(u,message){
  u.stale=true;
  runPresetError(message);
  if(!u.done){
   el('confirm').disabled=true;
   const recheck=document.createElement('button');
   recheck.type='button';recheck.id='preset-recheck';recheck.textContent='重新核对';recheck.className='text-button';
   alert.append(recheck);
  }else el('undo').disabled=true;
 }
 function review(u){
  if(!active(u))return;
  alert.hidden=true;alert.replaceChildren();u.stale=false;
  let local;
  try{
   u.raw=runPresetRaw(u.session.key);
   local=readRunPresets(u.session.key,u.raw);
  }catch(error){
   changed(u,error.message);return;
  }
  u.rows=makeRows(u,local);u.local=local;
  el('items').innerHTML=u.rows.map((row,i)=>rowHTML(u,row,i)).join('');
  el('tools').hidden=false;
  update(u);
  $('.run-presets-body',dialog).scrollTop=0;
  if(u.importing||!content.contains(document.activeElement))title.focus({preventScroll:true});
 }
 async function selectFile(u,file){
  if(!file)return;
  const version=++u.version;
  alert.hidden=true;alert.replaceChildren();
  u.packet=null;u.rows=[];u.stale=false;
  el('items').replaceChildren();el('tools').hidden=true;el('confirm').disabled=true;
  el('count').textContent='正在读取…';
  el('source-summary').textContent='读取文件期间可返回，或选择另一份备份。';
  el('choose').textContent='重新选择';
  try{
   if(file.size>runPresetFile.maxBytes)throw Error('文件超过 1 MiB，请选择较小的备份。');
   let bytes;
   try{bytes=new Uint8Array(await file.arrayBuffer());}catch{throw Error('读取文件失败，请重新选择。');}
   if(!active(u)||version!==u.version)return;
   u.packet=runPresetFile.decode(u.scope,bytes);
   el('source-summary').textContent=`${file.name} · ${time(u.packet.created_at/1000,true)} 备份。只恢复选中的筛选，当前列表条件保持不变。`;
   review(u);
  }catch(error){
   if(!active(u)||version!==u.version)return;
   el('count').textContent='';
   el('source-summary').textContent='请选择原账号和工作空间导出的筛选备份。';
   runPresetError(error.message);
  }
 }
 function download(u){
  if(!active(u)||u.stale||!selections(u).length)return;
  let text;
  try{
   if(runPresetRaw(u.session.key)!==u.raw)return changed(u,'本机筛选已更改，请重新核对后下载。');
   text=runPresetFile.encode(u.scope,selections(u).map(row=>row.item));
  }catch(error){runPresetError(error.message);return;}
  const link=document.createElement('a');
  let url;
  try{
   url=URL.createObjectURL(new Blob([text],{type:'application/json;charset=utf-8'}));
   link.href=url;link.download='run-presets.json';link.click();
   alert.hidden=true;
   el('total').textContent='已请求下载，请在浏览器中确认文件。';
  }catch{runPresetError('未能下载备份。请检查浏览器下载权限后重试。');}
  finally{if(url)setTimeout(()=>URL.revokeObjectURL(url),30000);}
 }
 function merged(u){
  const list=u.local.slice(),newRows=[];
  for(const {item,choice,found,copy} of selections(u)){
   if(choice==='replace'){
    list[list.indexOf(found)]={...item,id:found.id};
   }else{
    newRows.push({...item,name:choice==='copy'?copy:item.name,id:crypto.randomUUID()});
   }
  }
  return [...newRows,...list];
 }
 function saved(u){
  const chosen=selections(u),n=chosen.filter(row=>row.choice==='replace').length;
  u.done=true;u.version++;u.rows=[];u.packet=null;u.local=null;
  title.textContent='已恢复常用筛选';
  alert.hidden=true;alert.replaceChildren();
  content.innerHTML=`<p role="status">新增 ${chosen.length-n} 项，替换 ${n} 项。当前列表的筛选条件没有改变。</p>
   <p class="run-presets-local">可以在这里撤销本次恢复。离开后将关闭撤销入口。</p>`;
  footer.innerHTML=`<button type="button" id="preset-undo" class="text-button">撤销本次恢复</button>
   <button type="button" id="preset-done" class="button primary">返回常用筛选</button>`;
  title.focus();
 }
 function commit(u,undo){
  if(!active(u)||u.stale||!u.importing||u.done!==undo||!undo&&(!u.packet||!selections(u).length))return;
  const key=u.session.key,version=u.version;
  writeRunPresets(u.session,()=>{
   if(!active(u)||u.stale||version!==u.version)return;
   try{
    if(runPresetRaw(key)!==(undo?u.written:u.raw))
     return changed(u,undo?'本机筛选已再次更改，无法撤销。已保留最新内容。':'本机筛选已在另一页面更改，未恢复。请重新核对。');
    const next=undo?u.raw:JSON.stringify(merged(u));
    if(next!==null)readRunPresets(key,next);
    if(next===null)localStorage.removeItem(key);
    else localStorage.setItem(key,next);
    if(undo)return loadRunPresets(u.session,'list','preset-restore','已撤销本次恢复。');
    u.written=next;saved(u);
   }catch{runPresetError('保存失败，未更改本机筛选。请检查浏览器存储权限和可用空间后重试。');}
  });
 }
 form.addEventListener('change',event=>{
  const u=runPresetsSession?.transfer;
  if(!active(u)||u.done||u.session.writing)return;
  const control=event.target;
  if(control===el('file')){
   const file=control.files[0];control.value='';selectFile(u,file);return;
  }
  const i=control.closest('[data-preset-index]')?.dataset.presetIndex;
  if(i===undefined||control!==el('choice-'+i))return;
  const row=u.rows[i];
  if(row.kind==='new')row.choice=control.checked?'add':'skip';
  if(row.kind==='conflict'){
   row.choice=control.value;
   el('difference-'+i).textContent=row.choice==='copy'?'另存为「'+row.copy+'」':row.choice==='replace'?'将使用备份中的条件':'';
  }
  if(!u.stale)alert.hidden=true;
  update(u);
 });
 form.addEventListener('click',event=>{
  const button=event.target.closest('button'),u=runPresetsSession?.transfer;
  if(!active(u)||!button||button.disabled||u.session.writing)return;
  switch(button.id){
   case 'preset-done':case 'preset-return':return back(u);
   case 'preset-choose':return el('file').click();
   case 'preset-recheck':return review(u);
   case 'preset-undo':return commit(u,true);
   case 'preset-confirm':return u.importing?commit(u,false):download(u);
   case 'preset-all':
    u.rows.forEach((row,i)=>{
     if(row.kind==='new'){row.choice=u.all?'skip':'add';el('choice-'+i).checked=!u.all;}
    });
    update(u);break;
  }
 });
 dialog.addEventListener('cancel',event=>{
  const u=runPresetsSession?.transfer;
  if(active(u)){event.preventDefault();back(u);}
 });
 return {open};
})();
