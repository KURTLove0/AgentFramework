'use strict';
let taskQueueEditor=null;
const taskQueueDrafts=new Map();
function queueEditKey(task=state.detail?.conversation?.id){return task?'task-queue-edit:'+JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal,task]):null;}
function queueEditCurrentScope(r){return r.key===queueEditKey()&&r.route===state.routeVersion;}
function queueEditCurrent(r){return r===taskQueueEditor&&r.dialog.open&&queueEditCurrentScope(r);}
function queueEditTurn(r){return state.detail?.conversation?.turns.find(t=>t.number===r.turn);}
function queueEditable(t){return t?.status==='QUEUED'&&t.dispatch_state==='QUEUED'&&t.checkpoint_version===null;}
function parseQueueEditDraft(raw){
 if(raw===null)return null;const invalid=reason=>({invalid:reason,stored:raw});
 if(raw.length>300000)return invalid('副本过大，无法直接恢复为可编辑内容。');
 try{
  const d=JSON.parse(raw);if(!d||typeof d!=='object'||Array.isArray(d))return invalid('副本内容不完整或格式无法识别。');
  if(d.v!==1)return invalid('此副本的格式与当前版本不兼容。');const p=d.payload;
  if(!Number.isSafeInteger(d.turn)||d.turn<2||typeof d.content!=='string'||d.content.length>32000||!Number.isSafeInteger(d.revision)||d.revision<0)return invalid('副本内容不完整或格式无法识别。');
  if(p!=null&&(Object.keys(p).length!==3||typeof p.content!=='string'||!p.content||p.content.trim()!==p.content||[...p.content].length>16000||p.revision!==d.revision||typeof p.request_id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(p.request_id)))return invalid('副本中的修改请求无法核对，不能自动恢复。');
  return {v:1,turn:d.turn,content:d.content,revision:d.revision,payload:p||null,rejected:!!d.rejected,needsReview:!!d.needsReview||!!p,stored:raw,cleanupOnly:false,cleanupReason:null};
 }catch{return invalid('副本内容不完整或格式无法识别。');}
}
function decodeQueueEditDraft(raw){
 const d=parseQueueEditDraft(raw);
 if(d&&!d.invalid&&!state.detail?.conversation?.turns.some(t=>t.number===d.turn))
  return {invalid:'当前对话中找不到此副本对应的消息。',stored:raw};
 return d;
}
function queueEditDraft(){
 const key=queueEditKey();if(!key)return null;if(taskQueueDrafts.has(key))return taskQueueDrafts.get(key);
 try{const saved=decodeQueueEditDraft(sessionStorage.getItem(key));if(saved)taskQueueDrafts.set(key,saved);return saved;}catch{return null;}
}
function persistQueueEdit(r){
 if(!queueEditCurrent(r)||r.invalid)return false;
 if(r.saved&&taskQueueDrafts.get(r.key)!==r.saved){r.storageError='本页恢复记录已变化，未覆盖较新的记录。请先复制本页输入，再刷新核对。';return false;}
 const data={v:1,turn:r.turn,content:r.content,revision:r.revision,payload:r.payload||null,needsReview:!!r.needsReview,rejected:!!r.rejected},saved={...data,stored:r.stored??null};
 taskQueueDrafts.set(r.key,saved);r.saved=saved;
 try{
  const current=sessionStorage.getItem(r.key);
  if(current!==null&&current!==r.stored){
   saved.storageError=r.storageError='恢复副本已变化，请先复制输入，再刷新核对。';return false;
  }
  const value=JSON.stringify(data);sessionStorage.setItem(r.key,value);
  r.stored=value;saved.stored=value;r.storageError='';return true;
 }catch{saved.storageError=r.storageError='无法保存恢复副本，请在刷新或离开前复制本页输入。';return false;}
}
function clearQueueEdit(r){
 if(!queueEditCurrent(r))return false;
 if((taskQueueDrafts.get(r.key)??null)!==r.saved){r.storageError=r.invalid?'本页恢复记录已变化，未移除新的内容。请重新读取副本后核对。':'本页恢复记录已变化，未清理较新的记录。请先复制本页输入，再刷新核对。';return false;}
 try{
  const current=sessionStorage.getItem(r.key);if(current!==null&&current!==r.stored){r.storageError=r.invalid?'恢复副本已变化，未移除新的内容。请重新读取副本后核对。':'本标签页的恢复副本已变化，未清理该副本。请先复制本页输入，再刷新核对。';return false;}
  if(current!==null){sessionStorage.removeItem(r.key);if(sessionStorage.getItem(r.key)!==null)throw Error('recovery remains');}
  taskQueueDrafts.delete(r.key);r.stored=null;r.storageError='';return true;
 }catch{r.storageError=r.invalid?'无法移除此副本。请重试，或先复制、下载后关闭窗口。':'无法清理恢复副本。关闭或刷新后，旧副本可能再次出现。';return false;}
}
function closeQueueEdit(){const r=taskQueueEditor;taskQueueEditor=null;if(r){r.resize?.disconnect();if(r.dialog.open)r.dialog.close();r.dialog.replaceChildren();r.dialog.classList.remove('queue-comparing');}}
function queueEditChanged(r){
 return r.content.trim()!==r.base?.trim();
}
function syncQueueEditDraft(r){
 // Opening the editor and undoing back to the original are both read-only.
 if(!r.payload&&!r.needsReview&&!queueEditChanged(r)){
  if(r.saved){
   if(clearQueueEdit(r))r.saved=null;
   else if(taskQueueDrafts.get(r.key)===r.saved){
    r.saved.content=r.content;r.saved.storageError=r.storageError;
   }
  }
  return;
 }
 persistQueueEdit(r);
}
function syncQueueEditTurn(){
 const r=taskQueueEditor;
 if(!r||r.invalid||!queueEditCurrent(r)||r.pending||r.cleanupOnly)return;
 const turn=queueEditTurn(r),review=r.inspected;
 if(review&&turn?.edit_revision===review.edit_revision&&turn.status===review.status&&turn.content===review.content&&queueEditable(turn)===queueEditable(review))return;
 if(!review&&(r.needsReview||queueEditable(turn)&&turn.edit_revision===r.revision))return;
 r.inspected=null;r.needsReview=true;
 r.message=!queueEditable(turn)?queueEditLockedReason(turn):'消息已在其他页面更新，请核对后再保存。';
 if(r.saved||queueEditChanged(r))persistQueueEdit(r);
 renderQueueEdit(r);
}
function taskQueueEditNotice(){
 syncQueueEditTurn();
 const d=queueEditDraft();if(!d)return '';
 const turn=!d.invalid&&queueEditTurn(d);
 const review=d.payload||d.needsReview||!queueEditable(turn)||turn.edit_revision!==d.revision;
 let label=review?'核对修改':'继续修改';
 let text='第 '+d.turn+' 轮'+(review?'有待核对的修改。':'有未保存的修改。');
 if(d.storageError)text='第 '+d.turn+' 轮修改仅在当前页面保留，请在刷新前复制。';
 if(d.invalid){text='本标签页有一份无法自动恢复的编辑副本，原始内容已保留。';label='处理恢复副本';}
 if(d.cleanupOnly){text='第 '+d.turn+' 轮'+(d.cleanupReason==='saved'?'的修改已保存，':'的')+'恢复副本尚未清理。';label='处理恢复副本';}
 return `<section class="notice info queue-edit-notice" aria-label="排队消息编辑"><p>${text}</p><button type="button" class="button secondary" data-queue-edit="${d.invalid?0:d.turn}" aria-haspopup="dialog">${label}</button></section>`;
}
function taskQueueEditButton(turn){
 const draft=queueEditDraft(),blocked=draft&&!draft.invalid&&draft.turn!==turn.number;
 return `<button type="button" class="text-button" data-queue-edit="${turn.number}" aria-haspopup="dialog" ${blocked?'disabled title="请先处理其他轮次保留的修改"':''}>修改消息</button>`;
}
function queueEditDialog(){
 let d=document.getElementById('queue-edit-dialog');if(d)return d;
 d=document.createElement('dialog');d.id='queue-edit-dialog';d.className='structured-dialog';d.setAttribute('aria-labelledby','queue-edit-title');
 d.addEventListener('close',()=>{
  const r=taskQueueEditor;
  if(d.open||r?.dialog!==d)return;
  closeQueueEdit();
  if(!queueEditCurrentScope(r))return;
  state.fingerprint='';render();
  if(typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(r.returnTo,d);
 });
 document.body.append(d);return d;
}

function updateQueueEditCopy(r){
 const button=document.getElementById('queue-edit-copy'),feedback=document.getElementById('queue-edit-copy-feedback'),copy=r.copy;
 if(feedback){
  if(feedback.textContent!==(r.copyMessage||''))feedback.textContent=r.copyMessage||'';
  feedback.classList.toggle('copy-error',copy?.status==='error');
 }
 if(!button)return;button.textContent=copy?.pending?'正在复制…':copy?.status==='error'?'重试复制':r.invalid?'复制原始副本':'复制本页输入';
 if(copy?.pending){button.setAttribute('aria-disabled','true');button.setAttribute('aria-busy','true');}else{button.removeAttribute('aria-disabled');button.removeAttribute('aria-busy');}
 const status=$('.queue-edit-status',r.dialog);
 if(status)status.tabIndex=status.scrollHeight>status.clientHeight?0:-1;
}
function queueEditInputError(r){const text=r.content.trim(),length=[...text].length;return !text?'请输入消息内容。':length>16000?'消息超过 16000 字，请减少 '+(length-16000)+' 字后保存。':'';}
function updateQueueEditInput(r){
 const input=document.getElementById('queue-edit-input'),count=document.getElementById('queue-edit-count'),error=document.getElementById('queue-edit-input-error');
 input.setAttribute('aria-invalid',String(!!r.inputError));
 count.textContent='已输入 '+[...r.content.trim()].length+' / 16000 字（不计首尾空白）';
 if(error.textContent!==(r.inputError||''))error.textContent=r.inputError||'';
 error.hidden=!r.inputError||!!r.inspected;
}
function mountQueueEdit(r){
 r.dialog.innerHTML=`<form id="queue-edit-form" class="structured-dialog-form">
  <div class="dialog-head">
   <div><h2 id="queue-edit-title">修改第 ${r.turn} 轮排队消息</h2>
    <p id="queue-edit-help"></p></div>
   <button id="queue-edit-dismiss" type="button" class="icon-button" data-close aria-label="关闭修改窗口">${icon('close')}</button>
  </div>
  <div class="dialog-body">
   <section id="queue-edit-writing">
    <div class="queue-edit-meta">
     <label for="queue-edit-input">消息内容</label><span id="queue-edit-count"></span>
     <button type="button" id="queue-edit-import" class="text-button" data-import-text="queue-edit-input" aria-haspopup="dialog">导入文本</button>
    </div>
    <textarea id="queue-edit-input" rows="9" maxlength="32000" aria-describedby="queue-edit-count queue-edit-input-error queue-edit-help queue-edit-feedback"></textarea>
   </section>
   <section id="queue-edit-comparison" aria-label="核对排队消息" hidden>
    <div class="queue-edit-meta">
     <div class="queue-edit-switch" role="group" aria-label="选择右侧对比内容">
      <button type="button" class="text-button" data-queue-preview="current" aria-pressed="true">本页输入</button>
      <button type="button" class="text-button" data-queue-preview="submitted" aria-pressed="false">上次提交</button>
     </div>
     <div class="message-history-jump">
      <span id="queue-edit-position" role="status" data-difference-position></span>
      <button type="button" class="icon-button" data-queue-move="-1" aria-label="上一处差异" title="上一处差异">${icon('chevron')}</button>
      <button type="button" class="icon-button" data-queue-move="1" aria-label="下一处差异" title="下一处差异">${icon('chevron')}</button>
     </div>
    </div>
    <div class="message-change-grid">
     <section class="message-history-field">
      <h3 id="queue-edit-current-label"></h3>
      <div id="queue-edit-current" class="message-history-text" tabindex="0" role="region" aria-labelledby="queue-edit-current-label"></div>
     </section>
     <section class="message-history-field">
      <h3 id="queue-edit-local-label"></h3>
      <div id="queue-edit-local" class="message-history-text" tabindex="0" role="region" aria-labelledby="queue-edit-local-label"></div>
     </section>
    </div>
   </section>
  </div>
  <div class="queue-edit-status" role="region" aria-label="修改提示">
   <p id="queue-edit-input-error" role="alert" hidden></p>
   <p id="queue-edit-storage" role="alert" hidden></p>
   <p id="queue-edit-feedback" role="status"></p>
   <p id="queue-edit-copy-feedback" role="status"></p>
  </div>
  <div class="dialog-foot">
   <button id="queue-edit-copy" type="button" class="text-button" data-queue-edit-copy aria-describedby="queue-edit-copy-feedback">复制本页修改</button>
   <button id="queue-edit-discard" type="button" class="button secondary" data-queue-edit-discard>放弃修改</button>
   <button id="queue-edit-review" type="button" class="button secondary" data-queue-edit-review hidden>核对当前消息</button>
   <button id="queue-edit-adopt" type="button" class="button secondary" data-queue-edit-adopt hidden>使用当前消息</button>
   <button id="queue-edit-keep" type="button" class="button primary" data-queue-edit-keep hidden>保留输入，继续修改</button>
   <button id="queue-edit-retry" type="button" class="button primary" data-queue-edit-retry hidden>重试原修改</button>
   <button id="queue-edit-save" type="submit" class="button primary">保存修改</button>
  </div>
 </form>`;
 r.input=$('#queue-edit-input');r.input.value=r.content;
 r.panel=$('#queue-edit-comparison');
}
function queueEditUnresolved(r){return !!r.payload&&!r.receipt&&!r.rejected;}
function queueEditPreview(r){
 const review=r.inspected,unresolved=queueEditUnresolved(r);
 const distinct=r.payload&&r.payload.content!==r.content;
 if(!distinct)r.submitted=false;
 const local=r.submitted?r.payload.content:r.content;
 $('.queue-edit-switch',r.panel).hidden=!distinct;
 for(const button of $$('[data-queue-preview]',r.panel))button.setAttribute('aria-pressed',String((button.dataset.queuePreview==='submitted')===!!r.submitted));
 const heading=review.checkpoint_version!=null?'执行要求':'当前消息';
 const status=review.cancelled_queue?'已取消排队，未执行':review.status==='ERROR'?'处理失败':labels[review.status]||review.status;
 $('#queue-edit-current-label').textContent=heading+' · '+status;
 $('#queue-edit-local-label').textContent=r.submitted?'上次提交'+(unresolved?' · 重试内容':''):'本页输入';
 if(r.preview?.remote===review.content&&r.preview?.local===local)return;
 r.preview={remote:review.content,local};
 r.resize?.disconnect();
 r.diff=messageEditRanges(review.content,local);r.index=0;
 const fields=[$('#queue-edit-current'),$('#queue-edit-local')];
 fields.forEach((field,i)=>{
  field.replaceChildren();field.scrollTop=0;
  fillMessageHistoryField(field,i?local:review.content,r.diff.ranges,i?'after':'before');
 });
 for(const button of $$('[data-queue-move]',r.panel))button.hidden=r.diff.ranges.length<2;
 if(!r.diff.ranges.length)$('#queue-edit-position').textContent='内容相同';
 else{
  moveMessageDifference(r,0);
  watchMessageMarks(r,()=>queueEditCurrent(r)&&!!r.inspected);
 }
}
function queueEditLockedReason(turn){
 if(turn?.cancelled_queue)return '消息已取消排队，无法再修改。';
 if(turn?.status==='SUCCEEDED')return '消息已执行完毕，无法再修改。';
 if(turn?.status==='ERROR')return '消息处理失败，无法再修改。';
 return '消息已开始处理，无法再修改。';
}
function queueEditControls(r){
 const dirty=queueEditChanged(r),review=r.inspected,unresolved=queueEditUnresolved(r);
 const locked=r.needsReview||!queueEditable(queueEditTurn(r));
 $('#queue-edit-import').disabled=!!(locked||r.pending||r.cleanupOnly);
 const save=$('#queue-edit-save'),discard=$('#queue-edit-discard'),read=$('#queue-edit-review');
 const retry=$('#queue-edit-retry'),keep=$('#queue-edit-keep'),adopt=$('#queue-edit-adopt');
 save.hidden=locked||r.cleanupOnly;save.disabled=!dirty&&!r.pending;
 discard.hidden=!r.cleanupOnly&&(!!review||unresolved||!dirty&&!r.saved);
 discard.disabled=r.pending;
 discard.textContent=r.cleanupOnly?'重试清理并关闭':'放弃修改';
 read.hidden=r.cleanupOnly||!locked;
 read.classList.toggle('primary',!review);read.classList.toggle('secondary',!!review);
 adopt.hidden=!review||unresolved||r.cleanupOnly;adopt.disabled=r.pending;
 const same=review?.content===r.content;
 adopt.textContent=same?'完成核对':queueEditable(review)?'使用当前消息':'结束编辑';
 adopt.classList.toggle('primary',same);adopt.classList.toggle('secondary',!same);
 keep.hidden=!queueEditable(review)||unresolved||r.cleanupOnly||review?.content===r.content;
 keep.disabled=r.pending;
 retry.hidden=!review||!unresolved||!queueEditable(review)||r.cleanupOnly;
 // The retry always sends the original request, even after more typing.
 const showOriginal=!retry.hidden&&r.payload.content!==r.content&&!r.submitted;
 for(const [button,mode,label,busy] of [[save,'save','保存修改','正在保存…'],[read,'review',review?'重新核对':'核对当前消息','正在核对…'],[retry,'retry',showOriginal?'查看重试内容':'重试原修改','正在重试…']]){
  const waiting=r.pending&&r.pendingMode===mode;
  button.textContent=waiting?busy:label;
  button.setAttribute('aria-disabled',String(r.pending||button.disabled));
  button.setAttribute('aria-busy',String(waiting));
 }
 const help=$('#queue-edit-help');
 help.textContent=review?'核对已保存的内容和'+(r.submitted?'上次提交':'本页输入')+'。':locked?'本页输入已保留，请先核对当前消息。':'保存后排队位置不变。消息开始处理后无法修改。';
 const feedback=$('#queue-edit-feedback');
 let message=r.message||'';
 if(r.pending)message=r.pendingMode==='review'?'正在读取当前消息…':r.pendingMode==='retry'?'正在重试原修改…':'正在保存，仍可继续编辑。';
 else if(!message&&!locked)message=dirty&&!r.storageError?'关闭后可在本标签页继续修改。':'';
 else if(!message&&locked)message='请核对当前消息，确认修改是否已保存。';
 if(review&&!r.pending&&unresolved)message=showOriginal?'未找到回执。重试将提交上次的内容。':'未找到回执。重试将沿用原提交编号。';
 if(review&&!r.pending&&!unresolved&&!same){
  if(!queueEditable(review))message=queueEditLockedReason(review)+'结束编辑前请复制本页输入。';
  else if(r.receipt)message=(r.receipt.revision!==review.edit_revision?'上次提交已保存，之后消息又有变化。':'上次提交已保存。')+'使用当前消息会丢弃本页输入。';
  else message='使用当前消息会丢弃本页输入。继续修改后仍需保存。';
 }
 if(feedback.textContent!==message)feedback.textContent=message;
 const confirmed=review&&!!r.receipt&&same;
 feedback.classList.toggle('needs-review',!!locked&&!r.pending&&!confirmed);
 feedback.classList.toggle('confirmed',!!confirmed&&!r.pending);
 const storage=$('#queue-edit-storage');
 if(storage.textContent!==r.storageError)storage.textContent=r.storageError||'';
 storage.hidden=!r.storageError;
}
function renderQueueEdit(r){
 // The initial render mounts the form before showModal sets focus.
 if(r!==taskQueueEditor||!queueEditCurrentScope(r))return;
 if(r.invalid){renderInvalidQueueEdit(r);return;}
 if(!r.input)mountQueueEdit(r);
 const active=document.activeElement,inside=r.dialog.contains(active);
 const compare=!!r.inspected&&!r.cleanupOnly;
 r.dialog.classList.toggle('queue-comparing',compare);
 $('#queue-edit-writing').hidden=compare;r.panel.hidden=!compare;
 if(!compare){r.resize?.disconnect();r.preview=null;r.diff=null;}
 queueEditControls(r);updateQueueEditInput(r);updateQueueEditCopy(r);
 if(compare)queueEditPreview(r);
 else{
  $('#queue-edit-current').replaceChildren();$('#queue-edit-local').replaceChildren();
  $('#queue-edit-position').textContent='';
 }
 if(inside&&(compare&&active.id==='queue-edit-review'&&!r.pending||!active.isConnected||!active.getClientRects().length||active.disabled)){
  const target=r.cleanupOnly?$('#queue-edit-discard'):compare?$('#queue-edit-current'):r.needsReview?$('#queue-edit-review'):r.input;
  target.focus({preventScroll:true});
 }
}
async function copyQueueEdit(r=taskQueueEditor){
 if(!r||!queueEditCurrent(r)||r.copy?.pending)return;const text=r.content,copy={pending:true,status:null};r.copy=copy;r.copyMessage=r.invalid?'正在复制原始副本…':'正在复制本页修改…';updateQueueEditCopy(r);
 try{await navigator.clipboard.writeText(text);copy.status='success';}catch{copy.status='error';}copy.pending=false;
 if(!queueEditCurrent(r)||r.copy!==copy)return;
 r.copyMessage=r.content!==text?'输入已更新，请重新复制当前内容。':copy.status==='success'?(r.invalid?'原始副本已复制。':'本页修改已复制。'):r.invalid?'复制未完成，可展开原始副本手动复制，或下载完整副本。':'复制未完成，可在消息输入框中选择并复制。';updateQueueEditCopy(r);
}
function queueEditCleanupMessage(reason){
 if(reason==='saved')return '消息已保存，无需再次提交。';
 if(reason==='adopt')return '已选择使用当前消息。重试清理后可关闭窗口。';
 return '本页输入仍保留。可重试清理或继续修改。';
}
function openInvalidQueueEdit(draft,trigger){
 closeQueueEdit();const r={key:queueEditKey(),route:state.routeVersion,invalid:draft.invalid,content:draft.stored,stored:draft.stored,saved:draft,needsReview:true,dialog:queueEditDialog()};
 r.returnTo=typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(trigger):null;taskQueueEditor=r;renderQueueEdit(r);r.dialog.showModal();document.getElementById('queue-recovery-summary').focus();
}
function renderInvalidQueueEdit(r){
 if(!r.input){
  r.dialog.innerHTML=`<div class="structured-dialog-form">
   <div class="dialog-head"><h2 id="queue-edit-title">处理无法恢复的编辑</h2><button id="queue-edit-dismiss" type="button" class="icon-button" data-close aria-label="关闭恢复窗口">${icon('close')}</button></div>
   <div class="dialog-body"><div class="form-grid">
    <p class="full" id="queue-recovery-reason"></p>
    <p class="full">可先复制或下载原始内容，再移除此副本。此操作只影响当前标签页。</p>
    <details class="full" id="queue-recovery-details">
     <summary id="queue-recovery-summary">查看原始副本</summary>
     <label for="queue-edit-input">原始内容（只读）</label>
     <textarea id="queue-edit-input" rows="6" readonly aria-describedby="queue-recovery-preview-note"></textarea>
     <p id="queue-recovery-preview-note"></p>
    </details>
    <div class="full toolbar"><button id="queue-edit-copy" type="button" class="text-button" data-queue-edit-copy aria-describedby="queue-edit-copy-feedback">复制原始副本</button><button id="queue-recovery-read" type="button" class="text-button" data-queue-recovery-read>重新读取副本</button></div>
    <p class="full" id="queue-edit-copy-feedback" role="status"></p>
    <p class="full" id="queue-edit-feedback" role="status"></p>
   </div></div>
   <div class="queue-edit-status" role="region" aria-label="恢复提示"><p id="queue-edit-storage" role="alert" hidden></p></div>
   <p class="notice" id="queue-recovery-confirmation" role="alert" hidden>只移除本标签页副本？移除后无法恢复，已提交的修改仍会保留。</p>
   <div class="dialog-foot">
    <button id="queue-recovery-download" type="button" class="button secondary" data-queue-recovery-download>下载原始副本</button>
    <button id="queue-recovery-discard" type="button" class="button secondary" data-queue-recovery-discard>移除此副本…</button>
    <button id="queue-recovery-cancel" type="button" class="button secondary" data-queue-recovery-cancel>保留副本</button>
    <button id="queue-recovery-confirm" type="button" class="button danger" data-queue-recovery-confirm aria-describedby="queue-recovery-confirmation">确认移除</button>
   </div>
  </div>`;
  r.input=$('#queue-edit-input');
 }
 if(r.preview!==r.content){
  // Bound the preview without splitting a surrogate pair or parsing the raw text as HTML.
  const preview=Array.from(r.content.slice(0,64000)).slice(0,32000).join('');
  r.input.value=preview;r.preview=r.content;
  $('#queue-recovery-preview-note').textContent=preview!==r.content?'仅预览前 32000 个字符。复制和下载保留完整副本。':r.content.length?'复制和下载保留原始文字与空格。':'副本为空，仍可下载后移除。';
 }
 $('#queue-recovery-reason').textContent=r.invalid+'原始内容已保留。';
 $('#queue-edit-feedback').textContent=r.message||'';
 $('#queue-edit-storage').textContent=r.storageError||'';
 $('#queue-edit-storage').hidden=!r.storageError;
 $('#queue-recovery-discard').hidden=!!r.confirmDiscard;
 for(const id of ['confirmation','cancel','confirm'])$('#queue-recovery-'+id).hidden=!r.confirmDiscard;
 updateQueueEditCopy(r);
}
function discardInvalidQueueEdit(r=taskQueueEditor){
 if(!r||!r.invalid||!r.confirmDiscard||!queueEditCurrent(r))return;
 if(!clearQueueEdit(r)){renderQueueEdit(r);return;}
 closeQueueEdit();state.fingerprint='';render();if(typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(r.returnTo,r.dialog);toast('本标签页的恢复副本已移除');
}
function reloadInvalidQueueEdit(r=taskQueueEditor){
 if(!r||!r.invalid||!queueEditCurrent(r))return;
 let next;try{const owner=taskQueueDrafts.get(r.key);next=owner&&owner!==r.saved?owner:decodeQueueEditDraft(sessionStorage.getItem(r.key));}catch{r.storageError='暂时无法读取恢复副本，当前查看的内容仍保留。请稍后重试。';renderQueueEdit(r);return;}
 if(next)taskQueueDrafts.set(r.key,next);else taskQueueDrafts.delete(r.key);
 if(next?.invalid){r.saved=next;r.content=next.stored;r.stored=next.stored;r.invalid=next.invalid;r.confirmDiscard=false;r.storageError='';r.message='已重新读取副本，请核对后处理。';r.copy=null;r.copyMessage='';renderQueueEdit(r);return;}
 closeQueueEdit();state.fingerprint='';render();
 if(next){openQueueEdit(next.turn);if(taskQueueEditor&&queueEditCurrent(taskQueueEditor))taskQueueEditor.returnTo=r.returnTo;}
 else{if(typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(r.returnTo,r.dialog);toast('恢复副本已不存在，可重新修改消息');}
}
function downloadInvalidQueueEdit(r=taskQueueEditor){
 if(!r||!r.invalid||!queueEditCurrent(r))return;let url,link;
 try{url=URL.createObjectURL(new Blob([r.content],{type:'text/plain;charset=utf-8'}));link=document.createElement('a');link.href=url;link.download='queued-message-recovery.txt';document.body.append(link);link.click();r.message='已准备原始副本下载，请确认文件已保留后再移除。';}
 catch{r.message='下载未完成，可重试下载或复制原始副本。';}
 finally{link?.remove();if(url)setTimeout(()=>URL.revokeObjectURL(url),1000);}
 const feedback=document.getElementById('queue-edit-feedback');if(feedback)feedback.textContent=r.message;
}
function finishQueueEdit(r,reason=r.cleanupReason||'discard'){
 if(!queueEditCurrent(r))return false;
 if(!clearQueueEdit(r)){
  r.cleanupOnly=true;r.cleanupReason=reason;r.message=queueEditCleanupMessage(reason);
  r.copy=null;r.copyMessage='';
  if(taskQueueDrafts.get(r.key)===r.saved){r.saved={...r.saved,content:r.content,revision:r.revision,payload:r.payload||null,needsReview:!!r.needsReview,cleanupOnly:true,cleanupReason:reason,storageError:r.storageError};taskQueueDrafts.set(r.key,r.saved);}
  if(!r.pending)renderQueueEdit(r);return false;
 }
 closeQueueEdit();state.fingerprint='';render();if(typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(r.returnTo,r.dialog);if(reason==='saved')toast('排队消息已修改');return true;
}
function openQueueEdit(number,trigger){
 const c=state.detail?.conversation,turn=c?.turns.find(t=>t.number===number),draft=queueEditDraft();if(!c)return;
 if(taskQueueEditor&&queueEditCurrent(taskQueueEditor))return;
 if(draft?.invalid){openInvalidQueueEdit(draft,trigger);return;}if(!turn||draft&&draft.turn!==number)return;
 if(!draft&&!queueEditable(turn))return;
 closeQueueEdit();const r={key:queueEditKey(),identity:c.id,chatScope:taskChatScope(),workspace:state.workspaceId,route:state.routeVersion,turn:number,content:draft?.content??turn.content,revision:draft?.revision??turn.edit_revision??0,payload:draft?.payload||null,rejected:!!draft?.rejected,needsReview:!!draft?.needsReview||!!draft?.payload||!!draft&&draft.revision!==(turn.edit_revision||0)||!queueEditable(turn),pending:false,stamp:0,dialog:queueEditDialog()};
 r.saved=draft;r.stored=draft?.stored??null;r.cleanupOnly=!!draft?.cleanupOnly;r.cleanupReason=draft?.cleanupReason||null;r.storageError=draft?.storageError||'';if(r.cleanupOnly)r.message=queueEditCleanupMessage(r.cleanupReason);
 r.base=turn.content;r.run=turn.run_id;
 r.returnTo=typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(trigger):null;taskQueueEditor=r;
 renderQueueEdit(r);r.dialog.showModal();
 document.getElementById(r.cleanupOnly?'queue-edit-discard':r.needsReview?'queue-edit-review':'queue-edit-input').focus();
}
function adoptQueueEdit(r,packet){
 if(packet?.task_id!==r.identity||packet.detail?.conversation?.id!==r.identity)throw Error('返回的对话不匹配');
 const turn=packet.detail.conversation.turns.find(t=>t.number===r.turn);
 if(!turn||turn.run_id!==r.run||typeof turn.content!=='string'||!Number.isSafeInteger(turn.edit_revision)||turn.edit_revision<r.revision||
    packet.receipt&&(turn.edit_revision<packet.receipt.revision||turn.edit_revision===packet.receipt.revision&&turn.content!==packet.receipt.content))throw Error('返回的消息版本无法核对');
 if(queueEditCurrent(r)){state.runMutationRevision=(state.runMutationRevision||0)+1;applyTaskConversationReceipt(packet.detail,r.chatScope);return queueEditTurn(r);}
 return turn;
}
function validateQueueReceipt(r,packet){const p=r.payload,v=packet?.receipt;if(v&&(v.request_id!==p?.request_id||v.turn!==r.turn||v.content!==p.content||v.revision!==p.revision+1))throw Error('返回的修改回执不匹配');}
async function postQueueEdit(r){
 if(!queueEditCurrent(r)||r.pending||r.cleanupOnly||!r.payload)return;const p=r.payload,stamp=r.stamp;r.pending=true;r.pendingMode=r.needsReview?'retry':'save';r.message='';persistQueueEdit(r);renderQueueEdit(r);
 try{
  const packet=await api('/api/tasks/'+encodeURIComponent(r.identity)+'/messages/'+r.turn+'/edit',p,15000,true,{workspace:r.workspace,payload:JSON.stringify(p)});
  validateQueueReceipt(r,packet);if(!packet.receipt)throw Error('修改回执缺失');const current=adoptQueueEdit(r,packet);if(!queueEditCurrent(r))return;
  r.receipt=packet.receipt;
  if(current.edit_revision!==packet.receipt.revision){r.needsReview=true;r.inspected=current;r.message='本次修改已保存，之后消息又有变化。请核对当前内容。';}
  else{
   r.revision=current.edit_revision;r.base=current.content;r.payload=null;r.inspected=null;r.needsReview=!queueEditable(current);
   if(stamp===r.stamp&&r.content.trim()===p.content){finishQueueEdit(r,'saved');return;}
   if(!queueEditChanged(r)){r.message='修改已保存。';return;}
   r.message='上次提交已保存。'+(r.needsReview?queueEditLockedReason(current)+'请复制后续输入。':'后续输入尚未保存。');
  }
 }catch(error){if(queueEditCurrent(r)){r.inspected=null;r.needsReview=true;r.rejected=[400,403,404,409].includes(error.status);r.message=(error.status?error.message:'暂未收到修改回执。')+' 请核对当前消息。';}}
 finally{r.pending=false;if(queueEditCurrent(r)){if(!r.cleanupOnly)syncQueueEditDraft(r);renderQueueEdit(r);}}
}
function saveQueueEdit(){
 const r=taskQueueEditor;if(!r||!queueEditCurrent(r)||r.pending||r.cleanupOnly||r.needsReview||!queueEditChanged(r)||state.composing)return;
 if(!queueEditable(queueEditTurn(r))||queueEditTurn(r).edit_revision!==r.revision){r.needsReview=true;r.message='消息状态或内容已有变化，请先核对。';persistQueueEdit(r);renderQueueEdit(r);return;}
 const content=r.content.trim();r.inputError=queueEditInputError(r);if(r.inputError){renderQueueEdit(r);document.getElementById('queue-edit-input')?.focus({preventScroll:true});document.getElementById('queue-edit-input-error')?.scrollIntoView?.({block:'nearest'});return;}
 r.payload={content,revision:r.revision,request_id:crypto.randomUUID()};r.receipt=null;r.inspected=null;r.rejected=false;return postQueueEdit(r);
}
async function reviewQueueEdit(){
 const r=taskQueueEditor;if(!r||!queueEditCurrent(r)||r.pending||r.invalid)return;r.pending=true;r.pendingMode='review';renderQueueEdit(r);
 try{
  const packet=await api('/api/tasks/'+encodeURIComponent(r.identity)+'/messages/'+r.turn+'/edit'+(r.payload?'?request_id='+encodeURIComponent(r.payload.request_id):''),undefined,15000,true,{workspace:r.workspace,payload:undefined});
  validateQueueReceipt(r,packet);const current=adoptQueueEdit(r,packet);if(!queueEditCurrent(r))return;
  r.receipt=packet.receipt;r.inspected=current;r.submitted=false;
  if(r.payload&&!r.receipt&&(!queueEditable(current)||current.edit_revision!==r.payload.revision))r.rejected=true;
  r.message=r.receipt?'已确认上次提交保存成功。':'已读取当前消息。';
 }catch(error){if(queueEditCurrent(r)){r.inspected=null;r.message='核对未完成。'+(error.status?error.message:'请重试核对。');}}
 finally{r.pending=false;if(queueEditCurrent(r)){if(r.saved||queueEditChanged(r))persistQueueEdit(r);renderQueueEdit(r);}}
}
document.addEventListener('submit',e=>{if(e.target.id==='queue-edit-form'){e.preventDefault();void saveQueueEdit();}});
document.addEventListener('input',e=>{
 const r=taskQueueEditor;
 if(!r||r.invalid||e.target!==r.input||!queueEditCurrent(r))return;
 r.content=r.input.value;r.stamp++;
 if(!r.copy?.pending){r.copy=null;r.copyMessage='';}
 if(r.cleanupOnly){r.cleanupOnly=false;r.cleanupReason=null;r.message='';}
 if(!r.needsReview)r.message='';
 r.inputError=r.inputError||[...r.content.trim()].length>16000?queueEditInputError(r):'';
 updateQueueEditInput(r);
 syncQueueEditDraft(r);
 queueEditControls(r);
 updateQueueEditCopy(r);
});
document.addEventListener('click',e=>{
 const open=e.target.closest('[data-queue-edit]');if(open)return openQueueEdit(Number(open.dataset.queueEdit),open);
 const r=taskQueueEditor;if(!r||!queueEditCurrent(r))return;
 if(e.target.closest('[data-queue-edit-copy]')){void copyQueueEdit(r);return;}
 if(r.invalid){
  if(e.target.closest('[data-queue-recovery-read]'))reloadInvalidQueueEdit(r);
  if(e.target.closest('[data-queue-recovery-download]'))downloadInvalidQueueEdit(r);
  if(e.target.closest('[data-queue-recovery-discard]')){r.confirmDiscard=true;renderQueueEdit(r);document.getElementById('queue-recovery-cancel')?.focus();}
  if(e.target.closest('[data-queue-recovery-cancel]')){r.confirmDiscard=false;renderQueueEdit(r);document.getElementById('queue-recovery-discard')?.focus();}
  if(e.target.closest('[data-queue-recovery-confirm]'))discardInvalidQueueEdit(r);
  return;
 }
 if(r.pending)return;
 if(e.target.closest('[data-queue-edit-review]')){void reviewQueueEdit();return;}
 if(e.target.closest('[data-queue-edit-discard]')&&(r.cleanupOnly||!queueEditUnresolved(r))){finishQueueEdit(r);return;}
 if(!r.inspected)return;
 syncQueueEditTurn();
 if(!r.inspected)return;
 const move=e.target.closest('[data-queue-move]'),preview=e.target.closest('[data-queue-preview]');
 if(move){moveMessageDifference(r,Number(move.dataset.queueMove));return;}
 if(preview){r.submitted=preview.dataset.queuePreview==='submitted';renderQueueEdit(r);return;}
 if(queueEditUnresolved(r)){
  if(e.target.closest('[data-queue-edit-retry]')&&queueEditable(r.inspected)){
   if(!r.submitted&&r.payload.content!==r.content){r.submitted=true;renderQueueEdit(r);return;}
   void postQueueEdit(r);
  }
  return;
 }
 if(e.target.closest('[data-queue-edit-adopt]')){finishQueueEdit(r,'adopt');return;}
 if(e.target.closest('[data-queue-edit-keep]')&&queueEditable(r.inspected)){
  r.revision=r.inspected.edit_revision;r.base=r.inspected.content;r.payload=null;r.needsReview=false;
  r.inspected=null;r.receipt=null;r.rejected=false;r.submitted=false;
  r.message='已保留本页输入，保存后将替换当前消息。';
  syncQueueEditDraft(r);renderQueueEdit(r);r.input.focus({preventScroll:true});
 }
});
window.addEventListener('pagehide',closeQueueEdit);window.addEventListener('hashchange',closeQueueEdit);
