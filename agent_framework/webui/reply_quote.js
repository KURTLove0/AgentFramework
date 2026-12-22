'use strict';

function replyQuoteButton(turn){
 if(!canSelectReply(turn)||!Number.isSafeInteger(turn.checkpoint_version))return '';
 return `<button type="button" class="text-button" id="task-reply-quote-${turn.number}"
  data-chat-quote="${turn.number}" data-quote-run="${esc(turn.run_id)}" data-quote-version="${turn.checkpoint_version}"
  aria-label="引用第 ${turn.number} 轮回复" aria-haspopup="dialog">${icon('quote')}引用回复</button>`;
}
// Match the standalone reference lines accepted by reply_references.py.
function replyReferenceRanges(text){
 const ranges=[];
 if(!text?.includes('【引用第 '))return ranges;
 let fence='';
 for(const [index,raw] of text.split('\n').entries()){
  const line=raw.trim();
  if(fence){
   if(line.startsWith(fence)&&Array.from(line).every(c=>c===fence[0]))fence='';
   continue;
  }
  if(/^(?:    |\t)/.test(raw))continue;
  const opening=line.match(/^(?:\x60{3,}|~{3,})/);
  if(opening){fence=opening[0];continue;}
  const match=line.match(/^【引用第 ([1-9]\d{0,15}) 轮回复 · 第 ([1-9]\d{0,7})–([1-9]\d{0,7}) 字 · [a-f0-9]{16}】$/u);
  if(match)ranges.push({index,turn:Number(match[1]),label:line,length:Number(match[3])-Number(match[2])+1});
 }
 return ranges;
}
function replyReferenceButton(turn){
 if(!replyReferenceRanges(turn.content).length)return '';
 return `<button type="button" class="text-button" id="task-reply-references-${turn.number}"
  data-chat-references="${turn.number}" data-quote-run="${esc(turn.run_id)}"
  aria-label="查看第 ${turn.number} 轮消息中的引用" aria-haspopup="dialog">${icon('quote')}查看引用</button>`;
}

const finishReplyQuoteNavigation=(()=>{
 const dialog=$('#reply-quote-dialog'),field=id=>document.getElementById('reply-quote-'+id);
 let session=null;
 const current=r=>!!r&&session===r&&dialog.open&&r.route===state.routeVersion&&r.hash===location.hash&&
  commandScopeMatches(r.scope)&&taskChatScope()===r.editor&&state.detail?.conversation?.id===r.task;
 const original=r=>{
  const turn=state.detail?.conversation?.turns.find(t=>t.number===r.number);
  if(!turn||turn.run_id!==r.run)return false;
  return r.inspect?turn.content===r.message:turn.checkpoint_version===r.version&&canSelectReply(turn)&&body(turn)===r.body;
 };
 function body(turn){
  const {content,answer,sections:parts}=turn.reply;
  const text=[content,answer].find(v=>typeof v==='string'&&v.trim())||
   Object.entries(parts||{}).filter(([k,v])=>Object.hasOwn(sections,k)&&typeof v==='string'&&v.trim())
    .map(([k,v])=>'### '+sections[k]+'\n'+v).join('\n\n');
  return text.replace(/\r\n?/g,'\n');
 }
 function close(r,restore=true){
  if(!r||session!==r)return;
  r.request?.abort();session=null;
  if(dialog.open)dialog.close();
  dialog.replaceChildren();
  dialog.classList.remove('quote-unavailable');
  if(restore&&commandScopeMatches(r.scope)&&state.routeVersion===r.route&&location.hash===r.hash&&!$('dialog[open]')){
   const target=document.getElementById(r.opener);
   target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});
  }
 }
 function open(button){
  if(session||!button.isConnected||state.composing||taskChatUI.composing||$('dialog[open]'))return;
  const inspect=!!button.dataset.chatReferences,number=Number(button.dataset.chatReferences||button.dataset.chatQuote);
  const conversation=state.detail?.conversation,turn=conversation?.turns.find(t=>t.number===number);
  if(!turn||turn.run_id!==button.dataset.quoteRun||!inspect&&
   (!canSelectReply(turn)||turn.checkpoint_version!==Number(button.dataset.quoteVersion)))return;
  const editor=$('#task-chat-input');
  const r=session={scope:commandScope(),route:state.routeVersion,hash:location.hash,task:conversation.id,
   editor:taskChatScope(),draft:editor?.value,limit:editor?.maxLength,opener:button.id,
   inspect,number,run:turn.run_id,version:turn.checkpoint_version,body:inspect?'':body(turn),
   message:inspect?turn.content:'',request:null,error:'',packet:null,ranges:replyReferenceRanges(editor?.value?.trim())};
  dialog.innerHTML=`<section class="structured-dialog-form">
   <div class="dialog-head">
    <h2 id="reply-quote-title">${inspect?'第 '+number+' 轮消息的引用':'引用第 '+number+' 轮回复'}</h2>
    <button class="icon-button" id="reply-quote-close" type="button" aria-label="关闭引用">${icon('close')}</button>
   </div>
   ${inspect?'<div class="dialog-body" id="reply-quote-references" tabindex="0"></div>':`
   <div id="reply-quote-tools" role="search" aria-label="在回复中查找">
    <input type="search" id="reply-quote-search" placeholder="查找原文，按 Enter 选中下一处" maxlength="200"
     aria-label="查找回复原文" autocomplete="off" aria-describedby="reply-quote-matches">
    <span id="reply-quote-matches" role="status"></span>
    <button type="button" id="reply-quote-prev" class="icon-button" aria-label="上一处匹配" title="上一处匹配（Shift + Enter）">${icon('chevron')}</button>
    <button type="button" id="reply-quote-next" class="icon-button" aria-label="下一处匹配" title="下一处匹配（Enter）">${icon('chevron')}</button>
    <button type="button" id="reply-quote-all" class="text-button">引用全文</button>
   </div>
   <div class="dialog-body" id="reply-quote-content">
    <div class="reply-quote-pane">
     <label for="reply-quote-text">回复原文<span>可选中部分文字</span></label>
     <textarea id="reply-quote-text" spellcheck="false" readonly></textarea>
    </div>
    <div class="reply-quote-pane">
     <div id="reply-quote-label">引用预览<span id="reply-quote-count"></span></div>
     <pre id="reply-quote-preview" aria-labelledby="reply-quote-label" tabindex="0"></pre>
    </div>
   </div>
   <p id="reply-quote-note"></p>`}
   <div class="dialog-foot">
    <div class="reply-quote-feedback">
     <span id="reply-quote-status" role="status"></span>
     <span id="reply-quote-error" role="alert" hidden></span>
    </div>
    <div class="toolbar">
     <button type="button" id="reply-quote-retry" class="button secondary" hidden>重新读取</button>
     ${inspect?'':`<button type="button" id="reply-quote-task" class="button secondary" disabled>带入新任务</button>
     <button type="button" id="reply-quote-chat" class="button primary" disabled>带入追问</button>`}
    </div>
   </div>
  </section>`;
  dialog.showModal();
  if(!inspect)field('search').focus();
  request(r);
 }
 function chatTarget(r){
  const input=$('#task-chat-input');
  return input&&!input.disabled&&!input.readOnly&&input.dataset.chatDraftScope===r.editor&&
   input.value===r.draft&&input.maxLength===r.limit&&state.detail.conversation.can_reply&&!taskChatUI.composing?input:null;
 }
 function selection(r){
  const raw=field('text'),text=r.packet.text;
  const full=raw.selectionStart===raw.selectionEnd;
  const left=full?0:raw.selectionStart,right=full?text.length:raw.selectionEnd;
  const part=text.slice(left,right);
  // DOM offsets count UTF-16 units. Source positions in the service count
  // Unicode code points, including for emoji before the selected passage.
  const start=Array.from(text.slice(0,left)).length,length=Array.from(part).length,end=start+length;
  const block=r.packet.has_sources?`【引用第 ${r.number} 轮回复 · 第 ${start+1}–${end} 字 · 0000000000000000】`:
   '> 引用第 '+r.number+' 轮回复\n> '+part.replaceAll('\n','\n> ');
  const value=(r.draft||'')+(r.draft?'\n\n':'')+block+'\n\n';
  return {part,full,left,right,start,end,length,block,value};
 }
 function availability(r,s){
  if(r.missed)return {warning:'没有找到匹配文字。请另选一段或引用全文。'};
  if(!s.part.trim())return {warning:'选区只有空白，请重新选择。'};
  if(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(s.part))return {warning:'选区包含不完整的字符，请重新选择。'};
  if(r.packet.has_sources&&s.length>16000)return {warning:'带来源的引文最多 16000 字，请缩短选区。'};
  const governed=r.packet.has_sources;
  const overCount=governed&&r.ranges.length>=8;
  const overLength=governed&&r.ranges.reduce((n,item)=>n+item.length,s.length)>16000;
  const inCode=governed&&replyReferenceRanges(s.value.trim()).length!==r.ranges.length+1;
  const chat=chatTarget(r)&&s.value.length<=r.limit&&!overCount&&!overLength&&!inCode;
  const task=s.block.length+2<=2000&&state.detail.run.run_id===r.task;
  const warnings=[];
  if(!chatTarget(r))warnings.push('当前无法带入追问，请核对原输入。');
  else if(inCode)warnings.push('请先闭合追问中的代码块，再带入引用。');
  else if(overCount)warnings.push('追问已有 8 处带来源的引用，请先移除一处。');
  else if(overLength)warnings.push('追问中的带来源引文合计超过 16000 字，请缩短选区。');
  else if(!chat)warnings.push('追问超出 '+(s.value.length-r.limit)+' 个字符。');
  if(!task)warnings.push(s.block.length+2>2000?'新任务目标超出 '+(s.block.length+2-2000)+' 个字符。':'请从原对话新建任务。');
  return {chat,task,warning:warnings.join('')};
 }
 function paint(r){
  if(!current(r))return;
  const busy=!!r.request,locked=busy||!!r.error||!r.packet;
  field('error').hidden=!r.error;field('error').textContent=r.error;
  field('retry').hidden=!r.error||busy||r.changed;
  field('status').textContent=busy?'正在核对回复和来源…':'';
  field('dialog').setAttribute('aria-busy',String(busy));
  dialog.classList.toggle('quote-unavailable',!!r.error&&!r.packet);
  if(r.inspect)return;
  for(const id of ['chat','task','all'])field(id).disabled=locked;
  field('prev').disabled=field('next').disabled=locked||!field('search').value.trim();
  if(!r.packet)return;
  const s=selection(r),mode=r.packet.has_sources;
  const preview=mode?s.part:s.block;
  if(field('preview').textContent!==preview){
   field('preview').textContent=preview;field('preview').scrollTop=0;
  }
  field('count').textContent=(s.full?'全文':'选段')+' · '+s.length+' 字';
  field('note').textContent=mode?'这条回复使用了知识资料。草稿只保留引用位置，请将它单独放一行。执行前会重新核对来源。':
   '引文会作为可编辑文字保存在草稿中。请核对内容后再发送或开始任务。';
  const {chat,task,warning}=availability(r,s);
  field('task').disabled=locked||!task;
  field('chat').disabled=locked||!chat;
  if(!locked){
   field('status').textContent=warning||(r.draft?'将追加到现有追问末尾。':'带入后可继续编辑。');
   field('status').classList.toggle('is-warning',!!warning);
  }
 }
 function search(r,step){
  if(!current(r)||!r.packet||r.request)return;
  const input=field('search'),text=field('text'),query=input.value.trim();
  const {hits,capped}=taskSearchOffsets(r.packet.text,query);
  const index=hits.findIndex(h=>h.start===text.selectionStart&&h.end===text.selectionEnd);
  if(!query||!hits.length){
   field('matches').textContent=query?'未找到':'';
   r.missed=query?[text.selectionStart,text.selectionEnd]:null;
   paint(r);
   return;
  }
  r.missed=null;
  const next=index<0?(step<0?hits.length-1:0):(index+step+hits.length)%hits.length;
  const hit=hits[next];
  field('matches').textContent=(next+1)+' / '+hits.length+(capped?'+':'');
  text.setSelectionRange(hit.start,hit.end);
  // Reveal the selection without moving focus away from keyboard search.
  const before=text.value.slice(0,hit.start),copy=text.cloneNode(false);
  copy.removeAttribute('id');copy.className='reply-quote-measure';copy.value=before+'|';
  copy.setAttribute('aria-hidden','true');copy.tabIndex=-1;
  text.after(copy);
  text.scrollTop=copy.scrollHeight-text.clientHeight/2;
  copy.remove();paint(r);
 }

 function showReferences(r,packet){
  const items=packet?.items,refs=replyReferenceRanges(r.message);
  if(!Array.isArray(items)||items.length!==refs.length||items.some((item,index)=>
    item.role!=='assistant'||typeof item.content!=='string'||item.turn!==refs[index].turn||
    !item.content.trim()||item.reference!==refs[index].label||Array.from(item.content).length!==refs[index].length))throw Error();
  const list=field('references');
  list.innerHTML=items.length?items.map(item=>`<section><h3>${esc(item.reference)}</h3>
   <pre>${esc(item.content)}</pre></section>`).join(''):'<p>此消息没有可展开的引用。</p>';
  list.focus({preventScroll:true});
 }
 function deliver(r,destination,s,packet){
  const selected=selection(r);
  if(s.left!==selected.left||s.right!==selected.right){
   r.error='选区已变化，请重新核对。';return;
  }
  const input=chatTarget(r);
  if(destination==='chat'&&!input){
   r.changed=true;r.error='原输入已变化，未带入引用。请关闭后核对追问。';return;
  }
  if(!availability(r,s)[destination])return;
  const block=packet.has_sources?s.block.replace('0000000000000000',packet.reference):s.block;
  if(destination==='task'){
   if(taskJourney.opening||taskJourney.saving||taskJourney.submissionReviewing||taskJourney.draftSaving||taskJourney.draftDiscarding){
    r.error='正在处理另一项任务设置，请稍后重新读取。';return;
   }
   const replyQuote={task_id:r.task,run_id:r.run,number:r.number,checkpoint_version:r.version,goal:'\n\n'+block};
   const trigger=document.getElementById(r.opener);
   close(r,false);
   void newTask({sourceRun:state.detail.run,replyQuote},trigger);
   return;
  }
  close(r,false);
  closeTaskSearch({compose:true});
  input.focus({preventScroll:true});
  input.setRangeText((r.draft?'\n\n':'')+block+'\n\n',r.draft.length,r.draft.length,'end');
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.scrollTop=input.scrollHeight;
  input.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 async function request(r,destination=null){
  if(!current(r)||r.request||destination&&(!r.packet||r.error))return;
  const s=destination?selection(r):null;
  if(s&&!availability(r,s)[destination]){paint(r);return;}
  const controller=r.request=new AbortController();
  const valid=()=>current(r)&&r.request===controller;
  const payload={number:r.number,run_id:r.run};
  if(!r.inspect)payload.checkpoint_version=r.version;
  if(s&&r.packet.has_sources)payload.selection={start:s.start,end:s.end};
  const endpoint='/api/tasks/'+encodeURIComponent(r.task)+(r.inspect?'/reply-references':'/reply-quote');
  r.error='';paint(r);
  try{
   const packet=await api(endpoint,payload,15000,true,{workspace:r.scope.workspace,payload:JSON.stringify(payload),signal:controller.signal});
   if(!valid())return;
   if(!original(r)){r.changed=true;r.error='原消息已变化，请关闭后重新选择。';return;}
   if(packet?.task_id!==r.task||packet.run_id!==r.run||packet.number!==r.number)throw Error();
   if(r.inspect){showReferences(r,packet);return;}
   if(packet.checkpoint_version!==r.version||packet.text!==r.body||typeof packet.has_sources!=='boolean'||
      payload.selection&&!(typeof packet.reference==='string'&&/^[a-f0-9]{16}$/.test(packet.reference)))throw Error();
   if(s){
    if(packet.has_sources!==r.packet.has_sources)throw Error();
    deliver(r,destination,s,packet);
   }else{
    if(field('text').value!==packet.text){
     field('text').value=packet.text;
     field('text').setSelectionRange(0,0);field('text').scrollTop=0;
    }
    r.packet=packet;
    if(document.activeElement===field('retry')||document.activeElement===document.body)field('search').focus();
   }
  }catch(error){
   if(!valid())return;
   r.error=error.status===409?'回复或来源已变化，无法使用本次引用。':
    /身份已变化|环境已变化/.test(error.message)?error.message:'未能核对回复，请重新读取。';
   if(error.status===409&&!r.inspect){
    r.packet=null;field('text').value='';field('preview').textContent='';
    field('count').textContent='';field('note').textContent='';
   }
  }finally{
   if(valid()){
    r.request=null;paint(r);
    if(r.error)(r.changed?field('close'):field('retry')).focus({preventScroll:true});
   }
  }
 }
 document.addEventListener('click',event=>{
  const button=event.target.closest('[data-chat-quote],[data-chat-references]');
  if(button)open(button);
 });
 dialog.addEventListener('close',()=>{if(!dialog.open)close(session);});
 dialog.addEventListener('cancel',event=>{event.preventDefault();close(session);});
 dialog.addEventListener('click',event=>{
  const button=event.target.closest('button'),r=session;
  if(!current(r)||!button||button.disabled)return;
  switch(button.id){
   case 'reply-quote-close':return close(r);
   case 'reply-quote-retry':return request(r);
   case 'reply-quote-chat':return request(r,'chat');
   case 'reply-quote-task':return request(r,'task');
   case 'reply-quote-next':return search(r,1);
   case 'reply-quote-prev':return search(r,-1);
   case 'reply-quote-all':
    r.missed=null;
    field('text').setSelectionRange(0,0);field('text').scrollTop=0;
    field('matches').textContent='';field('search').value='';return paint(r);
  }
 });
 dialog.addEventListener('input',event=>{
  if(event.target===field('search')){
   field('matches').textContent='';
   paint(session);
  }
 });
 dialog.addEventListener('keydown',event=>{
  if(!current(session)||event.isComposing||event.keyCode===229||state.composing)return;
  if(event.target===field('search')&&event.key==='Enter'){
   event.preventDefault();search(session,event.shiftKey?-1:1);
  }
  if(event.key==='Escape'){event.preventDefault();close(session);}
 });
 const update=event=>{
  if(!current(session)||event.target!==field('text'))return;
  const {missed}=session;
  if(missed&&(missed[0]!==event.target.selectionStart||missed[1]!==event.target.selectionEnd)){
   session.missed=null;field('matches').textContent='';
  }
  paint(session);
 };
 dialog.addEventListener('select',update);
 dialog.addEventListener('selectionchange',update,true);
 const finish=()=>{if(session&&!current(session))close(session,false);};
 window.addEventListener('hashchange',finish);
 window.addEventListener('pagehide',()=>close(session,false));
 return finish;
})();
