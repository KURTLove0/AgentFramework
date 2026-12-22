'use strict';

// The file and the search state live only for the lifetime of this dialog.
// The original editor is still the sole owner of draft saving and submission.
const finishTextImportNavigation=(()=>{
 const dialog=$('#text-import-dialog'),get=id=>document.getElementById('text-import-'+id);
 const editors='#task-goal,#task-chat-input,#queue-edit-input,#asset-content';
 let session=null;
 function current(r){return r&&session===r&&dialog.open&&localTextTargets.attached(r.target);}
 function close(r,restore=true){
  if(!r||session!==r)return;
  session=null;
  r.controller?.abort();
  clearTimeout(r.deadline);
  if(dialog.open)dialog.close();
  dialog.replaceChildren();
  dialog.classList.remove('import-ready','import-dragging');
  if(restore)localTextTargets.restore(r.target);
 }
 function open(id){
  if(session||state.composing||taskChatUI.composing)return;
  const target=localTextTargets.capture(id);
  if(!target)return;
  const asset=id==='asset-content',r=session={target,asset};
  dialog.innerHTML=`<section class="structured-dialog-form">
   <div class="dialog-head">
    <h2 id="text-import-heading">导入文本</h2>
    <span id="text-import-destination"></span>
    <button id="text-import-close" type="button" class="icon-button" aria-label="关闭导入">${icon('close')}</button>
   </div>
   <input type="file" id="text-import-file" hidden>
   <div id="text-import-choose" class="dialog-body">
    <div class="import-drop">
     ${icon('file')}
     <strong id="text-import-hint">拖入一个文本文件</strong>
     <p>支持 TXT、Markdown、CSV、日志和常见代码文件，最大 2 MiB。<br>请使用 UTF-8 或带 BOM 的 UTF-16 编码。</p>
     <button class="button primary" type="button" id="text-import-pick">选择文件</button>
    </div>
    <p class="import-privacy">文件只在浏览器中预览。确认插入后，所选文字将按原编辑器的规则保存。请先检查是否包含敏感信息。</p>
   </div>
   <div id="text-import-work" hidden>
    <div class="import-file">
     ${icon('file')}<bdi id="text-import-name"></bdi><span id="text-import-meta"></span>
     <button type="button" id="text-import-replace" class="text-button">更换文件</button>
    </div>
    <div class="import-tools">
     <div class="import-search" role="search" aria-label="在文件中查找">
      <input id="text-import-search" type="search" autocomplete="off" aria-label="查找文件原文" placeholder="查找原文，按 Enter 选中" maxlength="200">
      <span id="text-import-matches" role="status"></span>
      <button type="button" id="text-import-prev" class="icon-button" aria-label="上一处匹配" title="上一处匹配（Shift + Enter）">${icon('chevron')}</button>
      <button type="button" id="text-import-next" class="icon-button" aria-label="下一处匹配" title="下一处匹配（Enter）">${icon('chevron')}</button>
     </div>
     <div class="import-range">
      <input type="text" id="text-import-lines" aria-label="文件行号或范围，如 2-5" placeholder="行号 2-5" maxlength="23" autocomplete="off">
      <button type="button" id="text-import-select-lines" class="button secondary">按行选取</button>
      <button type="button" id="text-import-all" class="text-button">选取全文</button>
     </div>
    </div>
    <div class="import-panes">
     <div class="import-pane">
      <div class="import-title">
       <label for="text-import-source">文件原文</label>
       <div id="text-import-pages">
        <button type="button" id="text-import-back" aria-label="上一页" class="icon-button">${icon('chevron')}</button>
        <span id="text-import-page"></span>
        <button type="button" id="text-import-forward" aria-label="下一页" class="icon-button">${icon('chevron')}</button>
       </div>
      </div>
      <textarea id="text-import-source" readonly spellcheck="false" aria-label="文件原文，可选中文字"></textarea>
     </div>
     <div class="import-pane">
      <div class="import-title">
       <span id="text-import-preview-title">插入预览</span>
       <button type="button" class="text-button" id="text-import-context" aria-controls="text-import-preview" hidden>查看前后文</button>
       <label class="check-label" id="text-import-mode"><input type="checkbox" id="text-import-quote">作为摘录</label>
      </div>
      <pre tabindex="0" id="text-import-preview" aria-labelledby="text-import-preview-title"></pre>
     </div>
    </div>
    <p id="text-import-note"></p>
   </div>
   <div class="dialog-foot">
    <div class="import-feedback">
     <div id="text-import-error" role="alert" hidden></div>
     <div id="text-import-status" role="status"></div>
    </div>
    <button type="button" class="button secondary" id="text-import-cancel">取消</button>
    <button type="button" class="button primary" id="text-import-apply" disabled>插入</button>
   </div>
  </section>`;
  get('destination').textContent=target.label;
  get('file').accept=localText.accept;
  get('mode').hidden=asset;
  get('quote').checked=!asset;
  get('apply').textContent=target.start===target.end?'插入文字':'替换选区';
  dialog.showModal();ready(false);get('pick').focus();
  return r;
 }
 function ready(value){
  dialog.classList.toggle('import-ready',value);
  get('choose').hidden=value;
  get('work').hidden=!value;
  get('cancel').hidden=get('apply').hidden=!value;
  get('apply').disabled=true;
 }
 function error(message){
  get('error').textContent=message;get('error').hidden=!message;
  if(message){get('apply').disabled=true;get('status').textContent='';}
 }
 function reset(r){
  r.controller?.abort();r.controller=null;
  clearTimeout(r.deadline);
  r.text=r.lines=r.pages=r.range=r.query=r.search=r.preview=null;
  r.context=false;
  r.warning='';
  for(const id of ['source','search','lines','file'])get(id).value='';
  for(const id of ['name','preview','matches','status','meta'])get(id).textContent='';
  get('hint').textContent='拖入一个文本文件';
  get('pick').textContent='选择文件';
  ready(false);error('');
 }
 async function read(r,files,directory=false){
  if(!current(r))return;
  reset(r);
  if(files.length!==1||directory){
   error('请一次选择一个文本文件，不能导入文件夹。');get('pick').focus();return;
  }
  const file=files[0],controller=r.controller=new AbortController();
  const active=()=>current(r)&&r.controller===controller;
  get('hint').textContent='正在本地读取…';
  get('pick').textContent='重新选择';get('pick').focus();
  r.deadline=setTimeout(()=>controller.abort(),15000);
  try{
   const text=await localText.read(file,controller.signal);
   if(!active())return;
   r.text=text;r.lines=localText.ranges(text);r.pages=pageOffsets(text,r.lines);
   get('name').textContent=file.name;get('name').title=file.name;
   get('meta').textContent=r.lines.length.toLocaleString()+' 行';
   ready(true);
   entire(r);get('search').focus();
  }catch(e){
   if(!active())return;
   reset(r);
   error(e.name==='AbortError'?'读取超时，请重新选择文件。':e.message);
   get('pick').focus();
  }finally{
   if(active()){clearTimeout(r.deadline);r.controller=null;}
  }
 }

 // Keep the editable DOM bounded, even for a file with millions of lines.
 // Offsets and all selections are absolute UTF-16 positions in the normalized text.
 function indexAt(starts,value){
  let a=0,b=starts.length;
  while(a+1<b){
   const m=(a+b)>>1;
   if(starts[m]<=value)a=m;else b=m;
  }
  return a;
 }
 function pageOffsets(text,lines){
  const pages=[0];
  for(let begin=0;begin<text.length;){
   const bound=Math.min(lines[indexAt(lines,begin)+500]??text.length,begin+48000);
   let end=bound;
   if(end<text.length){
    const line=lines[indexAt(lines,end)];
    if(line>begin)end=line;
    if(/[\uDC00-\uDFFF]/.test(text[end]))end--;
   }
   pages.push(end);begin=end;
  }
  return pages;
 }
 function page(r,n,through=0){
  r.page=n;
  const field=get('source'),begin=r.pages[n],end=Math.max(r.pages[n+1],through);
  field.value=r.text.slice(begin,end);field.scrollTop=field.scrollLeft=0;
  get('pages').hidden=r.pages.length===2;
  get('back').disabled=n===0;get('forward').disabled=n===r.pages.length-2;
  get('page').textContent=(n+1)+' / '+(r.pages.length-1);
  get('page').title='第 '+(indexAt(r.lines,begin)+1)+'–'+(indexAt(r.lines,end-1)+1)+' 行';
 }
 function select(r,start,end,all=false){
  r.range={start,end,all};r.warning='';
  const n=indexAt(r.pages,start),field=get('source');
  const through=!all&&end-start<=r.target.limit?end:0;
  if(r.page!==n||through>r.pages[n]+field.value.length||field.value.length>r.pages[n+1]-r.pages[n])
   page(r,n,through);
  const left=all?0:start-r.pages[n],right=all?0:Math.min(field.value.length,end-r.pages[n]);
  field.setSelectionRange(left,right);r.shown=[left,right];
  if(left){
   const copy=field.cloneNode(false);
   copy.removeAttribute('id');copy.className='import-measure';copy.tabIndex=-1;
   copy.setAttribute('aria-hidden','true');copy.value=field.value.slice(0,left)+'|';
   field.after(copy);field.scrollTop=copy.scrollHeight-field.clientHeight/2;copy.remove();
  }else field.scrollTop=0;
  paint(r);
 }
 function entire(r){
  r.page=-1;r.query=null;
  get('lines').value=get('search').value=get('matches').textContent='';
  select(r,0,r.text.length,true);
 }
 function idle(r,warning){
  r.range=null;r.warning=warning;
  paint(r);
 }
 function move(r,direction){
  const n=r.page+direction;
  if(n<0||n>=r.pages.length-1)return;
  page(r,n);r.shown=[0,0];get('source').setSelectionRange(0,0);
  get('matches').textContent='';r.query=null;
  idle(r,'请选择这一页的文字，或按行号选取。');
 }
 function find(r,step){
  const query=get('search').value.trim();
  if(!query)return;
  if(query!==r.query){
   r.query=query;r.search=taskSearchOffsets(r.text,query,10000);r.match=-1;
  }
  const {hits,capped}=r.search;
  if(!hits.length){get('matches').textContent='未找到';idle(r,'未找到匹配文字，请更换关键词或重新选择。');return;}
  r.match=r.match<0?(step<0?hits.length-1:0):(r.match+step+hits.length)%hits.length;
  const hit=hits[r.match];
  get('matches').textContent=(r.match+1)+' / '+hits.length+(capped?'+':'');
  get('lines').value='';
  select(r,hit.start,hit.end);
 }
 function byLine(r){
  const match=/^([1-9]\d{0,7})(?:\s*[-–—]\s*([1-9]\d{0,7}))?$/.exec(get('lines').value.trim());
  const a=Number(match?.[1]),b=Number(match?.[2]||a);
  if(!match||b<a||b>r.lines.length){idle(r,'请输入 1 到 '+r.lines.length+' 之间的行号或范围，例如 1-3。');return;}
  const start=r.lines[a-1],end=r.lines[b]??r.text.length;
  get('matches').textContent='';r.query=null;
  select(r,start,r.text[end-1]==='\n'?end-1:end);
 }

 function prepare(r){
  const {original,start,end,limit,trimmedLimit}=r.target;
  if(!r.range)return {warning:r.warning||'请在文件原文中选取文字。'};
  const {start:a,end:b}=r.range;
  if(a===b)return {warning:'这行没有文字，请重新选取。'};
  const large=b-a>limit;
  const cutoff=large?a+1200:b;
  const part=r.text.slice(a,large&&/[\uDC00-\uDFFF]/.test(r.text[cutoff])?cutoff-1:cutoff);
  const before=original.slice(0,start),after=original.slice(end);
  const quote=!r.asset&&get('quote').checked;
  let text=part;
  if(quote){
   const prefix=before&&!before.endsWith('\n\n')?(before.endsWith('\n')?'\n':'\n\n'):'';
   const suffix=after&&!after.startsWith('\n\n')?(after.startsWith('\n')?'\n':'\n\n'):'';
   text=prefix+'> 文件摘录\n> '+part.replaceAll('\n','\n> ')+suffix;
  }
  const result=before+text+after;
  if(large)return {preview:text+'…',warning:'所选文字超过 '+limit+' 个字符，仅预览开头。请缩短选段。'};
  if(!part.trim())return {warning:'选区只有空白，请重新选择。'};
  if(!part.isWellFormed()||!result.isWellFormed())return {warning:'选区包含不完整的字符，请重新选择。'};
  if(result.length>limit)return {preview:text,warning:'插入后超过上限 '+(result.length-limit)+' 个字符，请缩短选段。'};
  let remaining=limit-result.length;
  if(trimmedLimit){
   const extra=Array.from(result.trim()).length-trimmedLimit;
   if(extra>0)return {preview:text,warning:'排队消息超出 '+extra+' 字，请缩短选段。'};
   remaining=Math.min(remaining,Math.abs(extra));
  }
  if(!r.asset){
   // A pasted file cannot activate a governed reference. Also guard cases
   // where a new line would turn a previously literal example into a locator.
   const previous=replyReferenceRanges(original.trim()).map(x=>x.label);
   const newReference=replyReferenceRanges(result.trim()).some(x=>{
    const i=previous.indexOf(x.label);
    if(i<0)return true;
    previous.splice(i,1);return false;
   });
   if(!quote&&/^[ \t]*【引用第 .+轮回复 · 第 .+ 字 · /mu.test(text))
    return {preview:text,warning:'选段中包含引用位置。请勾选「作为摘录」或重新选择。'};
   if(newReference)return {preview:text,warning:'插入会让原文中的引用位置生效。请关闭后调整插入位置。'};
  }
  return {text,preview:text,remaining,before,after};
 }
 function showPreview(r,{text,preview='',before,after}){
  const view=get('preview'),toggle=get('context');
  const canCompare=!!text&&!!(before||after);
  if(!canCompare)r.context=false;
  toggle.hidden=!canCompare;
  toggle.textContent=r.context?'只看选段':'查看前后文';
  toggle.setAttribute('aria-pressed',String(r.context));
  get('preview-title').textContent=r.context?'插入后':'插入预览';
  if(r.preview===preview&&r.comparing===r.context)return;
  r.preview=preview;r.comparing=r.context;
  view.replaceChildren();view.scrollTop=0;
  if(r.context){
   const inserted=document.createElement('mark');
   inserted.textContent=text;
   view.append(before,inserted,after);
   // Keep the insert in view even at the very end of a long draft.
   view.scrollTop=inserted.getBoundingClientRect().top-view.getBoundingClientRect().top-view.clientHeight/4;
  }else{
   view.textContent=preview;
   // In a short viewport, leading separator lines can consume all the room.
   if(get('quote').checked&&preview.startsWith('\n')){
    const lines=preview.startsWith('\n\n')?2:1;
    view.scrollTop=lines*parseFloat(getComputedStyle(view).lineHeight);
   }
  }
 }
 function paint(r){
  if(!current(r)||!r.text)return;
  const result=prepare(r),{text,warning,remaining}=result;
  showPreview(r,result);
  const stale=!localTextTargets.current(r.target);
  error(stale?'原输入或编辑状态已变化。请关闭后核对，再重新导入。':'');
  get('prev').disabled=get('next').disabled=!get('search').value.trim();
  get('select-lines').disabled=!get('lines').value.trim();
  get('apply').disabled=stale||!text;
  const status=get('status'),range=r.range;
  status.classList.toggle('is-warning',!!warning);
  const first=range&&indexAt(r.lines,range.start)+1,last=range&&indexAt(r.lines,range.end-1)+1;
  const position=range?.all?'全文':'第 '+first+(first===last?'':'–'+last)+' 行';
  const replaced=r.target.end-r.target.start;
  const summary=position+(replaced?' · 替换 '+replaced+' 个字符':'')+' · 剩余 '+remaining?.toLocaleString()+' 个字符';
  const message=stale?'':warning||summary;
  if(status.textContent!==message)status.textContent=message;
  get('note').textContent=r.asset?'仅写入资料正文。请核对来源、可见范围和有效期，再保存资料。':
   get('quote').checked?'仅插入所选文字与引用格式。请核对敏感信息，插入后会按现有规则保存草稿。':
   '将按原文插入。文字中的变更编号可能用于任务，请核对内容后再发送。';
 }
 function apply(r){
  if(!current(r)||!r.text)return;
  const {text}=prepare(r);
  if(!text||!localTextTargets.current(r.target)){paint(r);return;}
  close(r,false);
  if(!localTextTargets.apply(r.target,text)){
   localTextTargets.restore(r.target);
   toast('原输入已变化，未插入文件内容。');
  }
 }
 function manual(event){
  const r=session,field=event.target;
  if(!current(r)||!r.text||field!==get('source'))return;
  const a=field.selectionStart,b=field.selectionEnd;
  if(a===r.shown[0]&&b===r.shown[1])return;
  r.shown=[a,b];r.query=null;
  get('matches').textContent='';get('lines').value='';
  if(a===b){idle(r,'请选中文字，或点击「选取全文」。');return;}
  r.range={start:r.pages[r.page]+a,end:r.pages[r.page]+b};paint(r);
 }
 function finish(){
  if(session&&!current(session))close(session,false);
  else if(session&&!state.composing&&session.text)paint(session);
 }
 document.addEventListener('click',event=>{
  const button=event.target.closest('button[data-import-text]');
  if(!button)return;
  event.preventDefault();
  if(!open(button.dataset.importText)&&!session)toast('当前无法编辑，请核对输入状态后再导入。');
 });
 dialog.addEventListener('click',event=>{
  const button=event.target.closest('button'),r=session;
  if(!current(r)||!button||button.disabled)return;
  switch(button.id){
   case 'text-import-apply':return apply(r);
   case 'text-import-context':r.context=!r.context;return paint(r);
   case 'text-import-close':case 'text-import-cancel':return close(r);
   case 'text-import-pick':case 'text-import-replace':return get('file').click();
   case 'text-import-prev':return find(r,-1);
   case 'text-import-next':return find(r,1);
   case 'text-import-back':return move(r,-1);
   case 'text-import-forward':return move(r,1);
   case 'text-import-all':return entire(r);
   case 'text-import-select-lines':return byLine(r);
  }
 });
 dialog.addEventListener('change',event=>{
  if(!current(session))return;
  if(event.target===get('file')&&event.target.files.length)read(session,Array.from(event.target.files));
  if(event.target===get('quote'))paint(session);
 });
 dialog.addEventListener('input',event=>{
  if(!current(session))return;
  if(event.target===get('search')||event.target===get('lines')){
   get('matches').textContent='';session.query=null;
   idle(session,'按 Enter 确认选段，或直接在原文中选取文字。');
  }
 });
 dialog.addEventListener('keydown',event=>{
  if(!current(session)||event.isComposing||event.keyCode===229||state.composing)return;
  if(event.key==='Escape'){event.preventDefault();return close(session);}
  if(event.key!=='Enter')return;
  if(event.target===get('search')){event.preventDefault();find(session,event.shiftKey?-1:1);}
  if(event.target===get('lines')){event.preventDefault();byLine(session);}
 });
 dialog.addEventListener('select',manual);
 dialog.addEventListener('selectionchange',manual,true);
 dialog.addEventListener('cancel',event=>{event.preventDefault();close(session);});
 dialog.addEventListener('close',()=>{if(!dialog.open)close(session);});
 document.addEventListener('close',event=>{if(event.target!==dialog&&session)finish();},true);
 window.addEventListener('hashchange',finish);
 window.addEventListener('pagehide',()=>close(session,false));

 // Keep native text drops and the skill package uploader independent.
 for(const name of ['dragover','drop']){
  document.addEventListener(name,event=>{
   const data=event.dataTransfer,field=event.target.closest(editors);
   if(!data?.types.includes('Files')||!field&&!dialog.open)return;
   event.preventDefault();event.stopPropagation();
   if(name==='dragover'){
    data.dropEffect='copy';dialog.classList.toggle('import-dragging',dialog.open);return;
   }
   dialog.classList.remove('import-dragging');
   const r=dialog.open?session:open(field.id);
   if(!r){toast('当前无法导入文本。');return;}
   const folder=Array.from(data.items).some(item=>item.webkitGetAsEntry?.()?.isDirectory);
   read(r,Array.from(data.files),folder);
  },true);
 }
 dialog.addEventListener('dragleave',event=>{
  if(!dialog.contains(event.relatedTarget))dialog.classList.remove('import-dragging');
 });
 return finish;
})();
