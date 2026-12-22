'use strict';

// The working selection stays in the open library. Only an explicit save
// persists its ordered references, never the preview or source preference.
// Filtering only changes the visible page. New rows never opt into a preview.
const replyCollectionLimit=50;
function collectableReply(row){
 return Number.isSafeInteger(row.checkpoint_version)&&row.checkpoint_version>=0&&typeof row.has_sources==='boolean';
}
function sameCollectedReply(a,b){
 return sameReplyVersion(a,b)&&a.task_id===b.task_id&&a.revision===b.revision;
}
function reconcileCollectionPage(r){
 const s=r.collection,visible=new Map(r.items.map(row=>[row.run_id,row]));
 const before=s.rows.length;
 s.rows=s.rows.filter(row=>{
  const latest=visible.get(row.run_id);
  return !latest||sameCollectedReply(latest,row)&&latest.has_sources===row.has_sources;
 });
 if(before!==s.rows.length){
  s.sources=false;
  s.warning=`本页有 ${before-s.rows.length} 条已选回复发生变化，已移出选择。请核对后重新勾选。`;
 }
}
function syncCollectionPicker(r){
 const s=r.collection,busy=!!(r.read||r.write);
 const start=$('#reply-collection-start'),review=$('#reply-collection-review'),page=$('#reply-collection-page');
 const available=r.items.length>0&&r.items.every(collectableReply);
 $('#reply-lists-open').hidden=!!s;
 $('#reply-lists-open').disabled=busy;
 start.hidden=!!s||!available;start.disabled=busy;
 $('#reply-collection-exit').hidden=!s;
 $('#reply-library-title').textContent=s?'挑选已标记回复':'已标记回复';
 $('#reply-library-submit').classList.toggle('primary',!s);
 $('#reply-library-submit').classList.toggle('secondary',!!s);
 review.hidden=page.hidden=!s;
 if(!s)return;
 const selected=new Set(s.rows.map(row=>row.run_id));
 for(const box of r.dialog.querySelectorAll('[data-collect-run]')){
  box.checked=selected.has(box.dataset.collectRun);
  box.disabled=!available||busy;
 }
 page.disabled=!available||busy;
 page.textContent=available&&r.items.every(row=>selected.has(row.run_id))?'取消本页':'本页全选';
 review.textContent=`查看已选（${s.rows.length}）`;
 review.disabled=busy||!s.rows.length;
}
function setCollectionMode(r,on){
 const list=$('#reply-library-results'),top=list.scrollTop;
 r.collection=on?{rows:[],sources:false,warning:'',reviewing:false,preview:null,request:null}:null;
 if(r.items.length)renderReplyLibraryRows(r);
 replyLibraryControls(r);list.scrollTop=top;
 const target=on?$('#reply-collection-page'):$('#reply-collection-start');
 (target.hidden||target.disabled?$('#reply-library-search'):target).focus({preventScroll:true});
}
function selectCollectionRows(r,rows,add){
 const s=r.collection;
 if(!s||s.reviewing||r.read||!r.items.every(collectableReply))return;
 s.warning='';
 if(add){
  const selected=new Set(s.rows.map(row=>row.run_id));
  const extra=rows.filter(row=>!selected.has(row.run_id));
  if(s.rows.length+extra.length>replyCollectionLimit){
   s.warning='最多选择 50 条。本次未添加，请减少选择或分次导出。';
  }else if(extra.length){
   s.rows.push(...extra);s.sources=false;
  }
 }else{
  const removed=new Set(rows.map(row=>row.run_id));
  s.rows=s.rows.filter(row=>!removed.has(row.run_id));
  if(!s.rows.some(row=>row.has_sources))s.sources=false;
 }
 replyLibraryControls(r);
}
function openCollectionOrder(r){
 const s=r.collection;
 if(!s.rows.length||s.reviewing||r.read)return;
 s.reviewing=true;s.warning='';
 $('#reply-library-browser').hidden=true;
 r.dialog.setAttribute('aria-labelledby','reply-collection-title');
 r.dialog.insertAdjacentHTML('beforeend',`<section class="structured-dialog-form" id="reply-collection-view">
  <div class="dialog-head">
   <h2 id="reply-collection-title" tabindex="-1">调整导出顺序</h2>
   <button type="button" class="text-button" id="reply-list-save">保存清单</button>
   <button type="button" class="icon-button" data-close aria-label="关闭已标记回复">${icon('close')}</button>
  </div>
  <div id="reply-collection-arrange" class="dialog-body">
   <p>按下列顺序合并回复。保留限制说明，省略任务名称、提问和执行记录。</p>
   <label class="reply-collection-option"><input type="checkbox" id="reply-collection-sources">附带来源原文和引用标识</label>
   <ol id="reply-collection-order" aria-label="导出顺序"></ol>
  </div>
  <div id="reply-collection-document" class="dialog-body" hidden>
   <p>以下是将要复制或下载的全文。回复可能复述提问，分享前请核对敏感信息。</p>
   <pre id="reply-collection-text" tabindex="0" aria-label="Markdown 原文"></pre>
  </div>
  ${readingOptions('reply-collection')}
  <div id="reply-collection-feedback">
   <span id="reply-collection-status" role="status"></span>
   <span id="reply-collection-error" role="alert"></span>
  </div>
  <div class="dialog-foot">
   <button type="button" class="button secondary" id="reply-collection-back">继续挑选</button>
   <button type="button" class="button secondary" id="reply-collection-edit" hidden>调整顺序</button>
   <div class="toolbar">
    <button type="button" class="button secondary" id="reply-collection-cancel" hidden>取消准备</button>
    <button type="button" class="button secondary" id="reply-collection-reading">预览阅读版</button>
    <button type="button" class="button primary" id="reply-collection-html" hidden>下载 HTML</button>
    <button type="button" class="button primary" id="reply-collection-preview">预览 Markdown</button>
    <button type="button" class="button secondary" id="reply-collection-copy" hidden>复制全文</button>
    <button type="button" class="button primary" id="reply-collection-download" hidden>下载 Markdown</button>
   </div>
  </div>
 </section>`);
 renderCollectionOrder(s);
 $('#reply-collection-title').focus({preventScroll:true});
}
function renderCollectionOrder(s,message=''){
 const actions=[['up','上移'],['down','下移'],['remove','移出']];
 $('#reply-collection-order').innerHTML=s.rows.map((row,i)=>{
  const buttons=actions.map(([key,label])=>{
   const disabled=key==='up'&&!i||key==='down'&&i===s.rows.length-1;
   return `<button type="button" class="text-button" data-collect-move="${key}" aria-label="${label}第 ${i+1} 条回复"${disabled?' disabled':''}>${label}</button>`;
  }).join('');
  return `<li data-collected-run="${esc(row.run_id)}">
   <span class="reply-collection-index">${i+1}</span>
   <div class="reply-collection-detail">${replyLibrarySummary(row,'')}</div>
   <div class="reply-collection-actions">${buttons}</div>
  </li>`;
 }).join('');
 syncCollectionOrder(s,message);
}
function syncCollectionOrder(s,message='',error=''){
 const busy=!!s.request,ready=!!s.preview;
 const save=$('#reply-list-save');
 save.hidden=ready||busy;
 save.textContent=s.saved?'更新清单':'保存清单';
 const selector=$('#reply-collection-sources'),preview=$('#reply-collection-preview');
 $('#reply-collection-title').textContent=ready?'预览合并回复':'调整导出顺序';
 $('#reply-collection-arrange').hidden=ready;
 $('#reply-collection-arrange').inert=busy;
 $('#reply-collection-document').hidden=!ready;
 selector.parentElement.hidden=!s.rows.some(row=>row.has_sources);
 if(selector.parentElement.hidden)s.sources=false;
 selector.checked=s.sources;
 $('#reply-collection-back').hidden=ready||busy;
 $('#reply-collection-edit').hidden=$('#reply-collection-copy').hidden=$('#reply-collection-download').hidden=!ready;
 $('#reply-collection-cancel').hidden=!busy;
 preview.hidden=ready;preview.textContent=busy&&!s.reading?'正在准备…':'预览 Markdown';
 preview.setAttribute('aria-busy',String(busy&&!s.reading));preview.setAttribute('aria-disabled',String(busy));
 const count=`${s.rows.length} 条回复 · ${new Set(s.rows.map(row=>row.task_id)).size} 个任务`;
 const list=s.saved&&!ready?'「'+s.saved.title+'」'+(replyLists.changed(s)?' · 更改未保存':'')+' · ':'';
 $('#reply-collection-status').textContent=message||list+count+(s.sources?' · 含来源原文':'')+(ready?' · marked-replies.md':'');
 $('#reply-collection-error').textContent=error;
 syncReadingOptions('reply-collection',s,busy);
 const prior=$('#reply-collection-order [aria-invalid]');
 if(prior){
  prior.removeAttribute('aria-invalid');prior.removeAttribute('aria-describedby');
  prior.querySelector('.reply-collection-issue').remove();
 }
 $('#reply-collection-feedback').scrollTop=error?$('#reply-collection-feedback').scrollHeight:0;
 if(!ready){
  $('#reply-collection-text').replaceChildren();
  for(const attr of ['aria-busy','aria-disabled'])$('#reply-collection-copy').removeAttribute(attr);
 }
}
function returnToCollectionPicker(r){
 const s=r.collection;
 s.reviewing=false;s.preview=null;
 $('#reply-collection-view').remove();
 r.dialog.setAttribute('aria-labelledby','reply-library-title');
 $('#reply-library-browser').hidden=false;
 if(r.deferred){
  $('#reply-library-search').focus({preventScroll:true});
  readReplyLibrary(r,r.page);
  return;
 }
 replyLibraryControls(r);
 const target=s.rows.length?$('#reply-collection-review'):$('#reply-collection-page');
 (target.disabled?$('#reply-library-search'):target).focus({preventScroll:true});
}
function moveCollectedReply(r,button){
 const s=r.collection,key=button.dataset.collectMove;
 const id=button.closest('[data-collected-run]').dataset.collectedRun;
 const from=s.rows.findIndex(row=>row.run_id===id);
 if(from<0)return;
 let to=from,message='';
 if(key==='remove'){
  s.rows.splice(from,1);
  if(!s.rows.length)return returnToCollectionPicker(r);
  to=Math.min(from,s.rows.length-1);
  message=`已移出第 ${from+1} 条，剩余 ${s.rows.length} 条。原标记保留。`;
 }else{
  to+=key==='up'?-1:1;
  if(to<0||to>=s.rows.length)return;
  [s.rows[from],s.rows[to]]=[s.rows[to],s.rows[from]];
  message=`已从第 ${from+1} 条移至第 ${to+1} 条。`;
 }
 renderCollectionOrder(s,message);
 const item=$('#reply-collection-order').children[to];
 const target=item.querySelector('[data-collect-move="'+key+'"]:enabled')||item.querySelector('button:enabled');
 target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',behavior:'instant'});
}
function stepBackCollection(r){
 const s=r.collection;
 if(s.request){
  s.request.abort();s.request=null;
  syncCollectionOrder(s,'已取消准备，选择和顺序已保留。');
  $(s.reading?'#reply-collection-reading':'#reply-collection-preview').focus();
 }else if(s.preview){
  s.preview=null;syncCollectionOrder(s);
  $('#reply-collection-title').focus({preventScroll:true});
 }else if(s.reviewing)returnToCollectionPicker(r);
 else setCollectionMode(r,false);
}
async function previewCollection(r,reading=false){
 const s=r.collection;
 if(!s.rows.length||s.request||s.preview)return;
 const items=s.rows.map(({task_id,run_id,number,revision,checkpoint_version})=>({task_id,run_id,number,revision,checkpoint_version}));
 s.reading=reading;
 const sources=s.sources,body={items,sources,...(reading?{format:'reading'}:{})};
 const request=s.request=new AbortController();
 const current=()=>replyLibraryCurrent(r)&&r.collection===s&&s.request===request;
 syncCollectionOrder(s);
 try{
  const result=await api('/api/reply-library/excerpt',body,30000,true,
   {workspace:r.workspace,payload:JSON.stringify(body),signal:request.signal});
  if(!current())return;
  if(!Array.isArray(result?.items)||result.items.length!==items.length||result.sources!==sources||
    !items.every((item,index)=>sameCollectedReply(result.items[index],item))||
    !reading&&(typeof result.markdown!=='string'||!result.markdown.trim()||new Blob([result.markdown]).size>4*1024*1024))
   throw Error('返回内容与所选回复或顺序不符，请重新预览。');
  s.preview=reading?replyReading.prepare('reply-collection',result,items,sources):{text:result.markdown};
  s.request=null;
  if(!reading)$('#reply-collection-text').textContent=result.markdown;
  syncCollectionOrder(s);
  $('#reply-collection-document').scrollTop=0;
  if(!document.activeElement.closest('.dialog-head'))$('#reply-collection-title').focus({preventScroll:true});
 }catch(error){
  if(!current())return;
  s.request=null;
  const message=error.name==='TimeoutError'?'读取回复超时，请重试。':
   error instanceof TypeError||error instanceof SyntaxError?'读取回复失败，请检查本地服务后重试。':error.message;
  const onCancel=document.activeElement===$('#reply-collection-cancel');
  syncCollectionOrder(s,'',message);
  if(error.status===409&&error.itemPosition>=1&&error.itemPosition<=items.length){
   const stale=$('#reply-collection-order').children[error.itemPosition-1];
   stale.setAttribute('aria-invalid','true');
   stale.setAttribute('aria-describedby','reply-collection-error');
   stale.querySelector('.reply-library-caption').insertAdjacentHTML('afterbegin',
    '<span class="reply-collection-issue">需核对</span>');
   stale.scrollIntoView({block:'nearest',behavior:'instant'});
  }
  if(onCancel)$(reading?'#reply-collection-reading':'#reply-collection-preview').focus();
 }
}
function collectionAction(r,button){
 const id=button.id,s=r.collection;
 if(!s){
  if(id==='reply-collection-start'&&!r.read&&r.items.length&&r.items.every(collectableReply))setCollectionMode(r,true);
  return;
 }
 if(!s.reviewing){
  if(id==='reply-collection-exit')return setCollectionMode(r,false);
  if(id==='reply-collection-review')return openCollectionOrder(r);
  if(id==='reply-collection-page'){
   const selected=new Set(s.rows.map(row=>row.run_id));
   selectCollectionRows(r,r.items,r.items.some(row=>!selected.has(row.run_id)));
  }
  return;
 }
 if(s.request){
  if(id==='reply-collection-cancel')stepBackCollection(r);
  return;
 }
 const preview=s.preview;
 if(preview){
  if(id==='reply-collection-edit')return stepBackCollection(r);
  if(id==='reply-collection-html')return preview.download?.();
  if(preview.paper)return;
  if(id==='reply-collection-copy')return copyReplyPreview(preview,'#reply-collection',
    ()=>replyLibraryCurrent(r)&&r.collection?.preview===preview);
  if(id==='reply-collection-download')return downloadReplyPreview(preview,'marked-replies.md',$('#reply-collection-status'));
  return;
 }
 if(button.dataset.collectMove)return moveCollectedReply(r,button);
 if(id==='reply-collection-preview')return previewCollection(r);
 if(id==='reply-collection-reading')return previewCollection(r,true);
 if(id==='reply-collection-back')return returnToCollectionPicker(r);
}
replyLibraryDialog.addEventListener('change',event=>{
 const r=replyLibrary;
 if(!replyLibraryCurrent(r)||!r.collection||r.collection.request||r.collection.preview)return;
 const box=event.target;
 if(box.id==='reply-collection-sources')r.collection.sources=box.checked;
 if(!box.dataset.collectRun)return;
 const row=r.items.find(item=>item.run_id===box.dataset.collectRun);
 if(row)selectCollectionRows(r,[row],box.checked);
});
