'use strict';

// The chosen replies and their preview live only in this export dialog.
// Markdown and the standalone reading document use separate snapshots.
// A missing optional renderer must leave Markdown export available.
function readingOptions(prefix){
 return typeof replyReading==='object'?replyReading.controls(prefix):'';
}
function syncReadingOptions(prefix,s,busy,empty){
 if(typeof replyReading==='object')replyReading.sync(prefix,s,busy,empty);
 else document.getElementById(prefix+'-reading').hidden=true;
}
function openReplyExcerpt(r,selectedRuns=null){
 if(r.excerpt||r.loading)return;
 const form=r.dialog.querySelector('.structured-dialog-form');
 form.hidden=true;
 r.dialog.setAttribute('aria-labelledby','reply-excerpt-title');
 r.dialog.insertAdjacentHTML('beforeend',`<section id="reply-excerpt-view" class="structured-dialog-form">
  <div class="dialog-head">
   <h2 id="reply-excerpt-title" tabindex="-1">挑选回复</h2>
   <button type="button" class="icon-button" data-close aria-label="关闭任务导出">${icon('close')}</button>
  </div>
  <div id="reply-excerpt-picker" class="dialog-body">
   <p>按对话顺序导出已完成的回复，保留限制说明。文件不附带提问、任务名称或执行记录。</p>
   <fieldset aria-label="选择回复">
    <div class="reply-excerpt-choices">
     <button type="button" id="reply-excerpt-marked" class="text-button">选已标记</button>
     <button type="button" id="reply-excerpt-latest" class="text-button">选最新一条</button>
     <button type="button" id="reply-excerpt-all" class="text-button">全选</button>
     <button type="button" id="reply-excerpt-clear" class="text-button">清空</button>
    </div>
    <label class="reply-sources"><input type="checkbox" id="reply-excerpt-sources">附带来源原文和引用标识</label>
    <div id="reply-excerpt-items"></div>
   </fieldset>
  </div>
  <div id="reply-excerpt-document" class="dialog-body" hidden>
   <p>以下是将要复制或下载的全部内容。回复可能复述提问，分享前请核对敏感信息。</p>
   <pre id="reply-excerpt-text" tabindex="0" aria-label="Markdown 原文"></pre>
  </div>
  ${readingOptions('reply-excerpt')}
  <div id="reply-excerpt-feedback">
   <span id="reply-excerpt-status" role="status"></span>
   <span id="reply-excerpt-error" role="alert" hidden></span>
  </div>
  <div class="dialog-foot">
   <button type="button" class="button secondary" id="reply-excerpt-back">返回完整导出</button>
   <button type="button" class="button secondary" id="reply-excerpt-edit" hidden>调整选择</button>
   <div class="toolbar">
    <button type="button" class="button secondary" id="reply-excerpt-cancel" hidden>取消准备</button>
    <button type="button" class="button secondary" id="reply-excerpt-reading">预览阅读版</button>
    <button type="button" class="button primary" id="reply-excerpt-html" hidden>下载 HTML</button>
    <button type="button" class="button primary" id="reply-excerpt-preview">预览 Markdown</button>
    <button type="button" class="button secondary" id="reply-excerpt-copy" hidden>复制全文</button>
    <button type="button" class="button primary" id="reply-excerpt-download" hidden>下载 Markdown</button>
   </div>
  </div>
 </section>`);
 r.excerpt={selected:new Set(),turns:[],signature:null,preview:null};
 syncReplyExcerpt(r);
 if(selectedRuns){
  r.excerpt.selected=new Set(r.excerpt.turns.filter(t=>selectedRuns.has(t.run_id)).map(t=>t.run_id));
  renderReplyExcerpt(r);
 }else if(!r.excerpt.turns.some(replyMarkUncertain)){
  chooseReplyExcerpt(r,r.excerpt.turns.some(confirmedReplyMark)?'marked':'latest');
 }
 $('#reply-excerpt-title').focus({preventScroll:true});
}
function leaveReplyExcerpt(r){
 if(r.controller)return;
 r.excerpt=null;
 $('#reply-excerpt-view').remove();
 r.dialog.querySelector('.structured-dialog-form').hidden=false;
 r.dialog.setAttribute('aria-labelledby','task-export-title');
 syncTaskExportContext();
 ($('#task-export-excerpt:not(:disabled)')||$('#task-export-format input:checked')).focus();
}
function replyExcerptRow(t){
 const body=replyBodyText(t),chars=Array.from(body.slice(0,322)),marked=confirmedReplyMark(t);
 const preview=chars.slice(0,160).join('')+(chars.length>160?'…':'');
 return `<label class="reply-excerpt-row">
  <input type="checkbox" id="reply-excerpt-turn-${t.number}" data-excerpt-turn="${t.number}">
  <span><strong>第 ${t.number} 轮</strong>${marked?`<span class="reply-mark-total">${icon('bookmark')}已标记</span>`:''}
   <span class="reply-excerpt-summary">${esc(preview)}</span></span>
 </label>`;
}
function sameReplyVersion(a,b){
 return a?.number===b.number&&a.run_id===b.run_id&&a.checkpoint_version===b.checkpoint_version;
}
function syncReplyExcerpt(r){
 const s=r.excerpt,turns=state.detail.conversation.turns.filter(canSelectReply);
 const signature=JSON.stringify(turns.map(t=>[t.number,t.run_id,t.checkpoint_version,replyMarkFor(t).marked,replyMarkUncertain(t)]));
 if(s.signature===signature)return;
 const first=s.signature===null;
 const byRun=new Map(turns.map(t=>[t.run_id,t]));
 // Incoming replies never opt themselves in, even after a previous "select all".
 const removed=s.turns.filter(t=>s.selected.has(t.run_id)&&!sameReplyVersion(byRun.get(t.run_id),t));
 for(const t of removed)s.selected.delete(t.run_id);
 s.turns=turns;s.signature=signature;
 const list=$('#reply-excerpt-items'),focus=list.contains(document.activeElement)?document.activeElement.id:null;
 const body=$('#reply-excerpt-picker'),scroll=body.scrollTop;
 list.innerHTML=turns.map(replyExcerptRow).join('');
 $('#reply-excerpt-marked').disabled=!turns.some(confirmedReplyMark);
 $('#reply-excerpt-all').disabled=$('#reply-excerpt-latest').disabled=!turns.length;
 if(removed.length){
  if(r.controller)cancelReplyExcerpt(r);
  s.preview=null;
  renderReplyExcerpt(r,'部分回复已变化，已移出选择。请核对后重新预览。');
 }else if(!first&&s.preview){
  $('#reply-excerpt-status').textContent='对话有更新。下方操作仍使用当前预览，点「调整选择」可重新挑选。';
 }else renderReplyExcerpt(r);
 if(focus)(document.getElementById(focus)||$('#reply-excerpt-title')).focus({preventScroll:true});
 body.scrollTop=scroll;
}
function chooseReplyExcerpt(r,choice){
 const s=r.excerpt;
 const turns=choice==='all'?s.turns:choice==='marked'?s.turns.filter(confirmedReplyMark):
  choice==='latest'?s.turns.slice(-1):[];
 if(turns.some(t=>!s.selected.has(t.run_id)))$('#reply-excerpt-sources').checked=false;
 s.selected=new Set(turns.map(t=>t.run_id));
 renderReplyExcerpt(r);
}
function renderReplyExcerpt(r,error=''){
 const s=r.excerpt,ready=!!s.preview,busy=!!r.controller;
 const picker=$('#reply-excerpt-picker'),download=$('#reply-excerpt-download'),preview=$('#reply-excerpt-preview');
 $('#reply-excerpt-title').textContent=ready?'预览精选回复':'挑选回复';
 picker.hidden=ready;
 picker.querySelector('fieldset').disabled=busy;
 $('#reply-excerpt-document').hidden=!ready;
 if(!ready){
  $('#reply-excerpt-text').replaceChildren();
  $('#reply-excerpt-copy').removeAttribute('aria-busy');
  $('#reply-excerpt-copy').removeAttribute('aria-disabled');
 }
 $('#reply-excerpt-back').hidden=ready||busy;
 $('#reply-excerpt-edit').hidden=$('#reply-excerpt-copy').hidden=download.hidden=!ready;
 $('#reply-excerpt-cancel').hidden=!busy;
 preview.hidden=ready;preview.disabled=!s.selected.size;
 preview.setAttribute('aria-busy',String(busy&&!s.reading));preview.setAttribute('aria-disabled',String(busy||!s.selected.size));
 preview.textContent=busy&&!s.reading?'正在准备…':'预览 Markdown';
 const feedback=$('#reply-excerpt-error');
 feedback.hidden=!error;feedback.textContent=error;
 const count=s.selected.size;
 const selectedTurns=s.turns.filter(t=>s.selected.has(t.run_id));
 const selectedNumbers=new Set(selectedTurns.map(t=>t.number));
 const sources=$('#reply-excerpt-sources');
 sources.disabled=!selectedTurns.some(t=>t.reply?.citations?.length||t.reply?.claims?.length);
 if(sources.disabled)sources.checked=false;
 sources.parentElement.hidden=sources.disabled;
 const scope=count&&count<=4?'第 '+[...selectedNumbers].join('、')+' 轮':count+' 条回复';
 const pending=s.turns.some(replyMarkUncertain);
 const note=pending?' · 有标记尚未确认，请手动勾选。':state.detail.conversation.turns.length>s.turns.length?' · 仅列出已完成的回复':'';
 $('#reply-excerpt-status').textContent=ready?`${scope}${sources.checked?' · 含来源原文':''} · selected-replies.md`:
  `已选 ${count} / ${s.turns.length} 条回复`+note;
 for(const input of $$('input[data-excerpt-turn]'))input.checked=selectedNumbers.has(Number(input.dataset.excerptTurn));
 $('#reply-excerpt-clear').disabled=!count;
 syncReadingOptions('reply-excerpt',s,busy,!count);
}
function cancelReplyExcerpt(r,message=''){
 if(!r.controller)return;
 const controller=r.controller;
 clearTimeout(r.timeout);r.controller=null;controller.abort();
 const restore=document.activeElement===$('#reply-excerpt-cancel');
 renderReplyExcerpt(r,message);
 if(restore)$(r.excerpt.reading?'#reply-excerpt-reading':'#reply-excerpt-preview').focus();
}
async function prepareReplyExcerpt(r,reading=false){
 const s=r.excerpt;
 if(r.controller||!s.selected.size||s.preview)return;
 const items=s.turns.filter(t=>s.selected.has(t.run_id)).map(({number,run_id,checkpoint_version})=>({number,run_id,checkpoint_version}));
 s.reading=reading;
 const sources=$('#reply-excerpt-sources').checked,request={items,sources,...(reading?{format:'reading'}:{})},payload=JSON.stringify(request);
 if(new Blob([payload]).size>65536)return renderReplyExcerpt(r,'选择的轮次过多，请分次预览。');
 const controller=r.controller=new AbortController();
 const current=()=>taskExportCurrent(r)&&r.excerpt===s&&r.controller===controller&&!controller.signal.aborted;
 renderReplyExcerpt(r);
 const timer=r.timeout=setTimeout(()=>{if(current())cancelReplyExcerpt(r,'读取回复超时，请重试。');},30000);
 try{
  const packet=await api('/api/tasks/'+encodeURIComponent(r.task)+'/reply-excerpt',request,30000,true,
   {workspace:r.workspace,payload,signal:controller.signal});
  if(!current())return;
  if(packet?.task_id!==r.task||packet.sources!==sources||!Array.isArray(packet.items)||packet.items.length!==items.length||
     !items.every((item,i)=>sameReplyVersion(packet.items[i],item))||!reading&&(typeof packet.markdown!=='string'||!packet.markdown.trim()))
   throw Error('返回内容与所选任务或轮次不符，请重新核对。');
  s.preview=reading?replyReading.prepare('reply-excerpt',packet,items,sources):{text:packet.markdown};
  r.controller=null;
  if(!reading)$('#reply-excerpt-text').textContent=packet.markdown;
  renderReplyExcerpt(r);
  $('#reply-excerpt-document').scrollTop=0;
  if(!document.activeElement.closest('.dialog-head'))$('#reply-excerpt-title').focus({preventScroll:true});
 }catch(error){
  if(!current())return;
  r.controller=null;
  const cancelled=document.activeElement===$('#reply-excerpt-cancel');
  renderReplyExcerpt(r,error instanceof TypeError?'未能读取回复，请检查本地服务后重试。':error.message);
  if(cancelled)$(reading?'#reply-excerpt-reading':'#reply-excerpt-preview').focus();
 }finally{clearTimeout(timer);}
}
// Both export views deliver the exact preview. Only its owner may publish
// clipboard feedback or move focus after an asynchronous copy.
async function copyReplyPreview(preview,prefix,current){
 if(!preview||preview.copying)return;
 const button=$(prefix+'-copy'),status=$(prefix+'-status');
 preview.copying=true;
 button.setAttribute('aria-busy','true');button.setAttribute('aria-disabled','true');
 status.textContent='正在复制全文…';
 try{
  await navigator.clipboard.writeText(preview.text);
  if(current())status.textContent='已复制预览全文。';
 }catch{
  if(!current())return;
  status.textContent='浏览器未能自动复制，可选中原文手动复制。';
  if(document.activeElement===button){
   const text=$(prefix+'-text'),range=document.createRange();
   text.focus();range.selectNodeContents(text);
   const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
  }
 }finally{
  preview.copying=false;
  if(current()){button.removeAttribute('aria-busy');button.removeAttribute('aria-disabled');}
 }
}
function downloadReplyPreview(preview,filename,status){
 if(!preview)return;
 const blob=new Blob([preview.text],{type:'text/markdown;charset=utf-8'});
 const link=document.createElement('a'),url=URL.createObjectURL(blob);
 link.href=url;link.download=filename;document.body.append(link);
 try{
  link.click();
  status.textContent=`${filename} · ${blob.size.toLocaleString('zh-CN')} 字节，已交给浏览器下载。`;
 }catch{
  status.textContent='下载未完成，可重试或复制预览全文。';
 }finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
document.addEventListener('click',event=>{
 const button=event.target.closest('#task-export-dialog button'),r=taskExportRequest;
 if(!button||button.disabled||!r||!taskExportCurrent(r))return;
 if(button.id==='task-export-excerpt')return openReplyExcerpt(r);
 if(!r.excerpt)return;
 if(button.id==='reply-excerpt-cancel')return cancelReplyExcerpt(r);
 if(r.controller)return;
 if(r.excerpt.preview?.paper&&!['reply-excerpt-html','reply-excerpt-edit'].includes(button.id))return;
 const choice=/^reply-excerpt-(marked|latest|all|clear)$/.exec(button.id);
 if(choice)return chooseReplyExcerpt(r,choice[1]);
 switch(button.id){
  case 'reply-excerpt-back':return leaveReplyExcerpt(r);
  case 'reply-excerpt-preview':return prepareReplyExcerpt(r);
  case 'reply-excerpt-reading':return prepareReplyExcerpt(r,true);
  case 'reply-excerpt-html':return r.excerpt.preview?.download?.();
  case 'reply-excerpt-edit':
   r.excerpt.preview=null;renderReplyExcerpt(r);$('#reply-excerpt-title').focus({preventScroll:true});return;
  case 'reply-excerpt-copy':{
   const preview=r.excerpt.preview;
   return copyReplyPreview(preview,'#reply-excerpt',()=>taskExportCurrent(r)&&r.excerpt?.preview===preview);
  }
  case 'reply-excerpt-download':return downloadReplyPreview(r.excerpt.preview,'selected-replies.md',$('#reply-excerpt-status'));
 }
});
document.addEventListener('change',event=>{
 const input=event.target,r=taskExportRequest;
 if(!input.matches('#reply-excerpt-picker input')||!r?.excerpt||r.excerpt.preview||!taskExportCurrent(r)||r.controller)return;
 const turn=r.excerpt.turns.find(t=>t.number===Number(input.dataset.excerptTurn));
 if(turn){
  if(input.checked){
   $('#reply-excerpt-sources').checked=false;
   r.excerpt.selected.add(turn.run_id);
  }
  else r.excerpt.selected.delete(turn.run_id);
 }
 renderReplyExcerpt(r);
});
