'use strict';

// Only explicit saves persist a selection. A saved list never opts the user
// into including source material on the next export.
const replyLists=(()=>{
 const endpoint='/api/reply-lists';
 const listId=/^rl-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
 const validTitle=title=>typeof title==='string'&&!!title.trim()&&Array.from(title.trim()).length<=60&&
  !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u.test(title);
 const summary=item=>item&&typeof item.id==='string'&&listId.test(item.id)&&validTitle(item.title)&&
  Number.isSafeInteger(item.revision)&&item.revision>0&&Number.isFinite(item.updated_at)&&
  Number.isInteger(item.count)&&item.count>=1&&item.count<=replyCollectionLimit;
 const matches=(rows,expected)=>rows.length===expected.length&&
  expected.every((item,i)=>item&&rows[i]&&sameCollectedReply(rows[i],item));
 function changed(s){return !matches(s.rows,s.saved.items);}
 function detail(packet,id){
  const item=packet?.item;
  if(!summary(item)||item.id!==id||!Array.isArray(item.items)||item.items.length!==item.count)
   throw Error('回复清单不完整。');
  const live=item.items.filter(row=>row!==null);
  validateReplyLibraryPage({items:live,next_cursor:null},replyCollectionLimit);
  if(!live.every(collectableReply)||new Set(live.map(row=>JSON.stringify([row.task_id,row.number]))).size!==live.length)
   throw Error('回复清单中的记录有误。');
  return item;
 }
 function open(r,button){
  const editing=button.id==='reply-list-save',s=r.collection;
  if(r.read||r.write||r.lists||editing!==!!s||s&&(!s.reviewing||s.request||s.preview))return;
  const previous=editing?$('#reply-collection-view'):$('#reply-library-browser');
  const l=r.lists={r,button,previous,editing,rows:[],request:null,pending:null,backTop:0};
  previous.hidden=true;
  r.dialog.setAttribute('aria-labelledby','reply-lists-heading');
  r.dialog.insertAdjacentHTML('beforeend',`<section id="reply-lists-view" class="structured-dialog-form">
   <header class="dialog-head">
    <h2 id="reply-lists-heading" tabindex="-1">回复清单</h2>
    <button type="button" class="text-button" id="reply-list-history" hidden>${icon('clock')}历史版本</button>
    <button type="button" class="text-button" id="reply-lists-refresh">${icon('refresh')}刷新</button>
    <button type="button" id="reply-lists-close" class="icon-button" data-close aria-label="关闭已标记回复">${icon('close')}</button>
   </header>
   <div id="reply-lists-filter">
    <input id="reply-lists-search" type="search" aria-label="搜索清单名称" autocomplete="off" placeholder="搜索清单名称">
    <span id="reply-lists-count"></span>
   </div>
   <div class="dialog-body" id="reply-lists-body" tabindex="0">
    <div id="reply-lists-catalog"></div>
    <div id="reply-list-detail" hidden></div>
    <section id="list-repair-panel" hidden></section>
    <section id="list-history-panel" hidden></section>
    <div id="reply-list-deletion" hidden></div>
    <form id="reply-list-editor" hidden>
     <label for="reply-list-title">清单名称</label>
     <input type="text" autocomplete="off" id="reply-list-title" aria-describedby="reply-list-hint reply-lists-error" placeholder="例如，三月交付复盘">
     <p id="reply-list-hint">最多 60 个字符。同一空间可保存 60 份个人清单。</p>
     <div id="reply-list-changes"></div>
     <p>清单仅自己可见。更新时保留最近 10 个旧版本，记录名称和回复顺序。下次导出如需来源原文，请重新勾选。</p>
    </form>
   </div>
   <div id="reply-lists-feedback">
    <span id="reply-lists-status" role="status"></span><span id="reply-lists-error" role="alert"></span>
   </div>
   <footer class="dialog-foot">
    <button type="button" class="button secondary" id="reply-lists-back">返回标记</button>
    <div class="toolbar">
     <button type="button" class="text-button" id="reply-list-delete">删除清单</button>
     <button type="button" class="button secondary" id="reply-list-repair">找回回复</button>
     <button type="button" class="button secondary" id="list-repair-refresh" hidden>重新核对</button>
     <button type="button" class="button primary" id="list-repair-apply" hidden>确认找回</button>
     <button type="button" class="button primary" id="list-repair-check" hidden>核对结果</button>
     <button type="button" class="button secondary" id="list-history-refresh" hidden>重新核对</button>
     <button type="button" class="button primary" id="list-history-apply" hidden>还原为新版本</button>
     <button type="button" class="button primary" id="list-history-check" hidden>核对结果</button>
     <button type="button" class="button primary" id="reply-list-use">使用清单</button>
     <button type="button" class="button danger" id="reply-list-confirm">确认删除</button>
     <button type="button" class="button secondary" id="reply-list-copy">另存为副本</button>
     <button type="submit" class="button primary" form="reply-list-editor" id="reply-list-submit">保存</button>
     <button type="button" class="button primary" id="reply-list-check">核对结果</button>
     <button type="button" class="button secondary" id="reply-list-retry">重试原请求</button>
    </div>
   </footer>
  </section>`);
  l.view=$('#reply-lists-view');
  l.el=id=>l.view.querySelector('#reply-list'+id);
  l.view.addEventListener('click',event=>{
   const button=event.target.closest('button');
   if(button&&!button.disabled&&current(l))action(l,button);
  });
  l.el('-editor').addEventListener('submit',event=>{
   event.preventDefault();
   if(current(l)&&l.editing)save(l,false);
  });
  const search=l.el('s-search');
  search.addEventListener('input',()=>filter(l));
  l.view.addEventListener('keydown',event=>{
   if(event.isComposing||state.composing||event.keyCode===229||!current(l))return;
   if(event.key==='Escape'){
    event.preventDefault();event.stopPropagation();
    if(event.target===search&&search.value){search.value='';filter(l);}
    else back(l);
    return;
   }
   if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
   const version=l.mode==='history'&&event.target.hasAttribute('data-list-version');
   if(!version&&l.mode!=='catalog')return;
   const rows=Array.from(l.view.querySelectorAll(version?'[data-list-version]':'[data-reply-list-id]'));
   const i=rows.indexOf(event.target);
   if(!rows.length||i<0&&event.target!==search)return;
   if(event.key==='ArrowDown'){event.preventDefault();rows[Math.min(rows.length-1,i+1)].focus();}
   if(event.key==='ArrowUp'&&i>=0){event.preventDefault();(rows[i-1]||(version?rows[0]:search)).focus();}
   if(i>=0&&event.key==='Home'){event.preventDefault();rows[0].focus();}
   if(i>=0&&event.key==='End'){event.preventDefault();rows.at(-1).focus();}
  });
  if(editing)edit(l);else load(l);
 }
 function current(l){return replyLibraryCurrent(l.r)&&l.r.lists===l;}
 function leave(l){
  const {r,previous,button}=l;
  r.lists=null;l.request?.abort();l.view.remove();
  previous.hidden=false;
  r.dialog.setAttribute('aria-labelledby',l.editing?'reply-collection-title':'reply-library-title');
  button.focus({preventScroll:true});
 }
 function back(l){
  if(l.writing)return;
  if(l.flow)return l.flow.back();
  if(l.mode==='delete'&&!l.pending&&!l.conflict)return showDetail(l,l.item);
  if(l.mode==='detail'||l.mode==='delete'){
   l.request?.abort();l.request=null;
   l.generation=null;
   if(l.pending||l.missing||l.conflict){
    l.pending=null;l.conflict=false;
    return load(l);
   }
   showCatalog(l);
   return;
  }
  leave(l);
  if(l.r.deferred&&!l.editing){
   $('#reply-library-search').focus();
   readReplyLibrary(l.r,l.r.page);
  }
 }
 function notify(l,status='',error=''){
  l.el('s-status').textContent=status;
  l.el('s-error').textContent=error;
  l.el('s-feedback').hidden=!status&&!error;
  l.el('s-feedback').scrollTop=error?l.el('s-feedback').scrollHeight:0;
 }
 function controls(l){
  const {el,mode,request,editing,pending,item}=l;
  const catalog=mode==='catalog',detail=mode==='detail',deleting=mode==='delete';
  const busy=!!request;
  const original=l.r.collection?.saved;
  el('s-heading').textContent=l.flow?l.flow.heading:catalog?'回复清单':detail?'清单内容':deleting?'删除清单':original?'更新清单':'保存清单';
  el('s-filter').hidden=el('s-catalog').hidden=!catalog;
  el('-detail').hidden=!detail;
  el('-deletion').hidden=!deleting;
  el('-editor').hidden=!editing;
  el('s-refresh').hidden=editing||deleting||!!l.flow;
  el('-history').hidden=!detail||!item;
  el('-history').disabled=busy;
  el('s-refresh').disabled=busy;
  el('s-back').textContent=l.flow?'返回详情':catalog?'返回标记':detail?'返回清单':pending?'返回': '取消';
  el('s-back').disabled=el('s-close').disabled=!!l.writing;
  el('-title').readOnly=busy||!!pending;
  el('-delete').hidden=el('-use').hidden=!detail||!item;
  el('-repair').hidden=!detail||!item?.items.includes(null);
  el('-confirm').hidden=!deleting||!!pending;
  el('-copy').hidden=!editing||!original||!!pending;
  el('-submit').hidden=!editing||!!pending;
  el('-submit').textContent=original?'更新清单':'保存清单';
  el('-check').hidden=!pending;
  el('-retry').hidden=!pending||!l.retry;
  for(const button of l.view.querySelectorAll('.toolbar button'))button.disabled=busy;
  l.flow?.controls(busy);
  if(l.conflict)el(deleting?'-confirm':'-submit').disabled=true;
  if(detail&&item){
   const count=item.items.filter(Boolean).length;
   el('-use').disabled=busy||!count;
   el('-use').textContent=count&&count<item.count?'使用可用的 '+count+' 条':'使用清单';
  }
  el('s-body').setAttribute('aria-busy',String(busy));
 }
 function show(l,mode){
  l.mode=mode;l.conflict=false;l.missing=false;l.retry=false;
  controls(l);notify(l);
  l.el('s-body').scrollTop=0;
  l.el('s-heading').focus({preventScroll:true});
 }
 function filter(l){
  const {el,rows}=l;
  if(l.mode!=='catalog'||l.request||!l.loaded)return;
  const term=el('s-search').value.trim().toLowerCase();
  const found=rows.filter(row=>row.title.toLowerCase().includes(term));
  el('s-count').textContent=term?'匹配 '+found.length+' / '+rows.length:'共 '+rows.length+' 份';
  el('s-catalog').innerHTML=found.length?`<ol>${found.map(row=>`<li>
   <button type="button" data-reply-list-id="${esc(row.id)}">
    <span><strong>${esc(row.title)}</strong><span class="reply-list-meta">${row.count} 条回复 · 更新于 ${esc(time(row.updated_at,true))}</span></span>
    ${icon('chevron')}
   </button></li>`).join('')}</ol>`:`<p class="reply-lists-empty">${rows.length?'没有匹配的清单。请换个关键词。':'还没有清单。请返回「已标记回复」，点「整理导出」，挑选回复后在「查看已选」里保存清单。'}</p>`;
  el('s-body').scrollTop=0;
 }
 function showCatalog(l,message=''){
  const prior=l.id;
  l.id=null;l.item=null;
  l.el('-detail').replaceChildren();l.el('-deletion').replaceChildren();
  show(l,'catalog');filter(l);
  const target=prior&&l.view.querySelector('[data-reply-list-id="'+prior+'"]');
  if(target){
   l.el('s-body').scrollTop=l.backTop;
   target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',behavior:'instant'});
  }else l.el('s-search').focus({preventScroll:true});
  notify(l,message);
 }
 function showDetail(l,item){
  const index=l.rows.findIndex(row=>row.id===item.id);
  if(index>=0){
   const {items,...header}=item;
   l.rows[index]=header;
   l.rows.sort((a,b)=>b.updated_at-a.updated_at);
  }
  l.item=item;
  show(l,'detail');
  l.el('-deletion').replaceChildren();
  const lost=item.items.filter(row=>!row).length;
  l.el('-detail').innerHTML=`<h3>${esc(item.title)}</h3><p class="reply-list-meta">版本 ${item.revision} · ${item.count} 条回复 · 更新于 ${esc(time(item.updated_at,true))}</p>
   ${lost?`<p class="reply-list-caution">${lost} 条回复已不可用，可能已取消标记或内容已变化。点「找回回复」可核对原文并按原顺序恢复。</p>`:''}
   <ol id="reply-list-items">${item.items.map((row,i)=>`<li${row?'':' data-unavailable'}>
    <span class="reply-collection-index">${i+1}</span>
    <div class="reply-collection-detail">${row?replyLibrarySummary(row,''):'这条回复已不可用'}</div></li>`).join('')}</ol>`;
 }
 function edit(l){
  const s=l.r.collection,prior=s.saved;
  show(l,'edit');
  const lost=prior?.items.filter(row=>!row).length||0;
  const hasChanges=prior&&changed(s);
  const counts=`${s.rows.length} 条回复 · ${new Set(s.rows.map(row=>row.task_id)).size} 个任务`;
  l.el('-changes').innerHTML=`<strong>${counts}</strong>${prior?`<p>原清单「${esc(prior.title)}」有 ${prior.items.length} 条。${hasChanges?'更新会以当前选择和顺序替换原清单。':'回复和顺序未变，可修改名称。'}</p>`:''}
    ${lost?`<p class="reply-list-caution">更新会移除原清单中不可用的 ${lost} 条。若要保留原清单，请换名另存为副本。</p>`:''}`;
  const title=l.el('-title');
  title.value=prior?.title||'';
  title.focus({preventScroll:true});title.select();
 }
 async function send(l,path,body){
  const request=l.request=new AbortController();
  // Disabling the focused action can move focus outside the dialog and
  // bypass the list's Escape handler during a pending write or read.
  if(l.flow||l.writing)l.el('s-heading').focus({preventScroll:true});
  controls(l);
  try{
   return await api(path,body,15000,true,{workspace:l.r.workspace,signal:request.signal,
    payload:body===undefined?undefined:JSON.stringify(body),requireSession:true});
  }finally{
   if(l.request===request)l.request=null;
  }
 }
 function lostAccess(error){
  if(![401,403,410].includes(error.status))return false;
  closeReplyLibrary(true);
  toast('当前会话无法读取清单，请刷新页面后重试。');
  return true;
 }
 async function load(l,id=null,message=''){
  if(l.request)return;
  const {el}=l;
  if(id&&l.mode==='catalog')l.backTop=el('s-body').scrollTop;
  l.id=id;l.item=null;
  if(!id){
   l.rows=[];l.loaded=false;
   el('s-catalog').replaceChildren();el('s-count').textContent='';
  }
  el('-detail').replaceChildren();el('-deletion').replaceChildren();
  show(l,id?'detail':'catalog');
  if(!id)el('s-search').focus();
  notify(l,id?'正在核对清单中的回复…':'正在读取清单…');
  // A back action can keep this view alive and start another read.
  const generation=l.generation={};
  const active=()=>current(l)&&l.generation===generation&&l.id===id;
  try{
   const packet=await send(l,endpoint+(id?'/'+id:''));
   if(!active())return;
   if(id){
    showDetail(l,detail(packet,id));
   }else{
    const rows=packet?.items;
    if(!Array.isArray(rows)||rows.length>60||!rows.every(summary)||new Set(rows.map(r=>r.id)).size!==rows.length)
     throw Error('清单列表不完整。');
    l.rows=rows;l.loaded=true;
    showCatalog(l,message);
   }
  }catch(error){
   if(!active()||lostAccess(error))return;
   l.missing=error.status===404;
   controls(l);
   notify(l,message,l.missing?'这份清单已不存在，请返回清单重新读取。':'未能读取回复清单，请刷新重试。');
   if(document.activeElement!==el('s-search'))el('s-refresh').focus();
  }
 }
 function use(l){
  const {r,item}=l;
  const available=item.items.filter(Boolean);
  if(!available.length)return;
  leave(l);
  setCollectionMode(r,true);
  const s=r.collection;
  s.rows=available;s.saved=item;
  replyLibraryControls(r);openCollectionOrder(r);
  if(item.count>available.length)syncCollectionOrder(s,`带入 ${available.length} 条可用回复，${item.count-available.length} 条不可用。原清单未更改。`);
 }
 function confirmDelete(l){
  show(l,'delete');
  l.el('-deletion').innerHTML=`<h3>删除「${esc(l.item.title)}」？</h3>
   <p>将永久删除这份清单、其中 ${l.item.count} 条回复的排序和全部历史版本。任务、回复和原标记都会保留。</p>`;
  l.el('s-back').focus();
 }
 function save(l,copy){
  if(l.request||l.pending||l.conflict&&!copy)return;
  const s=l.r.collection,prior=s.saved;
  const name=l.el('-title'),title=name.value.trim();
  if(!validTitle(name.value)||copy&&title===prior?.title){
   notify(l,'',copy&&title===prior?.title?'请为副本填写另一个名称。':'请填写单行清单名称，最多 60 个字符。');
   name.focus();name.select();return;
  }
  const items=s.rows.map(({task_id,run_id,number,revision,checkpoint_version})=>
   ({task_id,run_id,number,revision,checkpoint_version}));
  const create=copy||!prior;
  write(l,{id:create?'rl-'+crypto.randomUUID():prior.id,revision:create?0:prior.revision,title,items});
 }
 function receipt(item,body){
  if(item?.id!==body.id||item.revision!==body.revision+1)return false;
  if(body.delete)return item.deleted===true;
  return summary(item)&&item.title===body.title&&item.count===body.items.length;
 }
 function complete(l,body,verified){
  const prefix=verified?'已核对，':'';
  l.pending=null;l.retry=false;
  if(body.delete){
   l.el('s-search').value='';
   load(l,null,prefix+'清单已删除，原标记保留。');
   return;
  }
  const s=l.r.collection;
  s.saved={id:body.id,title:body.title,revision:body.revision+1,items:body.items};
  leave(l);
  syncCollectionOrder(s,prefix+(body.revision?'已更新清单':'已保存清单')+'「'+body.title+'」');
 }
 function conflict(l,error){
  l.pending=null;l.retry=false;l.conflict=!error.itemPosition;
  const message=error.itemPosition?'第 '+error.itemPosition+' 条回复或标记已变化，请返回调整顺序并移出这条回复。':
   l.editing?'清单已在其他窗口更改或删除。请换名另存为副本，或返回清单查看最新内容。':
   '清单已在其他窗口更改或删除。请返回后刷新清单再核对。';
  controls(l);notify(l,'',message);
  (l.editing?l.el('-title'):l.el('s-back')).focus();
 }
 async function write(l,body){
  if(l.request)return;
  l.writing=true;l.retry=false;
  notify(l,body.delete?'正在删除清单…':'正在保存清单…');
  try{
   const packet=await send(l,endpoint,body);
   if(!current(l))return;
   l.writing=false;
   if(!receipt(packet?.item,body))throw Error('清单回执不一致。');
   complete(l,body,false);
  }catch(error){
   if(!current(l)||lostAccess(error))return;
   l.writing=false;
   if(error.status===409)return conflict(l,error);
   if([400,404,405,413,415,422].includes(error.status)){
    l.pending=null;controls(l);notify(l,'',error.message);
    (l.editing?l.el('-title'):l.el('s-back')).focus();
    return;
   }
   l.pending=body;
   controls(l);notify(l,'','未能确认'+(body.delete?'删除':'保存')+'结果。请先核对，关闭后可从回复清单查看。');
   l.el('-check').focus();
  }
 }
 async function check(l){
  const body=l.pending;
  if(l.request||!body)return;
  let missing=false,record;
  l.retry=false;
  notify(l,'正在核对清单，仅读取当前结果…');
  try{
   const packet=await send(l,endpoint+'/'+body.id);
   if(!current(l)||l.pending!==body)return;
   record=detail(packet,body.id);
  }catch(error){
   if(!current(l)||l.pending!==body||lostAccess(error))return;
   // A missing workspace or endpoint says nothing about the pending write.
   if(error.status!==404||error.code!=='reply_list_missing'){
    controls(l);notify(l,'','暂时无法核对，请稍后重试。');
    l.el('-check').focus();return;
   }
   missing=true;
  }
  if(missing&&body.delete||!missing&&!body.delete&&receipt(record,body)&&matches(record.items,body.items))
   return complete(l,body,true);
  if((missing?0:record.revision)!==body.revision)return conflict(l,{});
  l.retry=true;controls(l);
  notify(l,'清单仍未显示这次更改。可以再次核对，或用原请求重试。');
  l.el('-check').focus();
 }
 function action(l,button){
  if(button.id==='reply-lists-back')return back(l);
  if(l.request)return;
  if(l.flow)return l.flow.action(button);
  if(button.dataset.replyListId&&l.mode==='catalog')return load(l,button.dataset.replyListId);
  switch(button.id){
   case 'reply-lists-refresh':return load(l,l.id);
   case 'reply-list-history':
    if(l.mode==='detail'&&l.item)return openListHistory(l,endpoint+'/'+l.id,views);
    return;
   case 'reply-list-repair':
    if(l.mode==='detail'&&l.item?.items.includes(null))
     return openListRepair(l,endpoint+'/'+l.id,views);
    return;
   case 'reply-list-use':return use(l);
   case 'reply-list-delete':return confirmDelete(l);
   case 'reply-list-confirm':return write(l,{id:l.item.id,revision:l.item.revision,delete:true});
   case 'reply-list-copy':return save(l,true);
   case 'reply-list-check':return check(l);
   case 'reply-list-retry':if(l.retry&&l.pending)return write(l,l.pending);
  }
 }
 const views={current,show,send,notify,controls,lostAccess,detail,summary,validTitle,load,showDetail};
 return {open,changed};
})();
