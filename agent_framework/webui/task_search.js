'use strict';
const taskSearches=new Map(),TASK_SEARCH_LIMIT=500;
const TASK_SEARCH_CONTROLS='.reply-code-header,.reply-copy-status,button,input,textarea,select,[role="button"]';
function taskSearchState(){
 const scope=typeof taskChatScope==='function'?taskChatScope():null;if(!scope)return null;
 if(!taskSearches.has(scope))taskSearches.set(scope,{scope,open:false,query:'',applied:'',filter:'all',
  matches:[],groups:[],index:-1,position:-1,total:0,selected:null,composing:false,compositionEnded:0,timer:null});
 return taskSearches.get(scope);
}
function taskSearchCurrent(h=taskSearchState()){
 const list=document.getElementById('task-message-list');return !!h&&h===taskSearchState()&&list?.dataset.chatScope===h.scope;
}
function taskSearchHoldsReading(){const h=taskSearchState();return !!h?.open&&!!h.applied.trim()&&taskSearchCurrent(h);}
function taskSearchToggle(){const h=taskSearchState();return h?`<button type="button" id="task-search-toggle" class="text-button task-search-toggle" data-task-search="open" aria-expanded="${h.open}" aria-controls="task-search-panel">${icon('search')}查找对话</button>`:'';}
function taskSearchPanel(){
 const h=taskSearchState();if(!h)return '';
 const scopes=[['all','全部消息'],['user','我的要求'],['assistant','智能体回复']];
 const options=scopes.map(([value,label])=>`<option value="${value}"${h.filter===value?' selected':''}>${label}</option>`).join('');
 return `<section class="task-search-panel" id="task-search-panel" role="search" aria-label="查找当前对话" ${h.open?'':'hidden'}>
  <div class="task-search-controls">
   <label class="task-box-search" for="task-search-input"><span class="sr-only">查找文字</span>${icon('search')}
    <input id="task-search-input" type="search" maxlength="200" value="${esc(h.query)}" placeholder="查找对话" aria-describedby="task-search-status" autocomplete="off">
   </label>
   <div class="task-search-actions">
    <button type="button" class="button secondary" data-task-search="previous" id="task-search-previous" aria-label="上一处匹配" title="上一处匹配（Shift+Enter）">${icon('chevron')}</button>
    <button type="button" class="button secondary" data-task-search="next" id="task-search-next" aria-label="下一处匹配" title="下一处匹配（Enter）">${icon('chevron')}</button>
    <button type="button" class="text-button" data-task-search="close" id="task-search-close" aria-label="关闭对话查找" title="关闭对话查找（Esc）">${icon('close')}</button>
   </div>
  </div>
  <div class="task-search-refine">
   <select id="task-search-scope" aria-label="查找范围" data-no-picker>${options}</select>
   <p id="task-search-status" role="status" aria-live="polite"></p>
   <div class="task-search-jump" role="group" aria-label="按匹配序号跳转">
    <input type="text" id="task-search-position" inputmode="numeric" maxlength="12" placeholder="序号" autocomplete="off"
     value="${esc(h.jumpText??(h.total?String(h.position+1):''))}" aria-label="匹配序号" aria-describedby="task-search-status">
    <button type="button" class="button secondary" id="task-search-go" data-task-search="go">跳转</button>
   </div>
  </div>
 </section>`;
}
function taskSearchComposerReturn(){
 const h=taskSearchState();
 return `<div class="task-search-composer-return" id="task-search-composer-return" ${h?.open?'':'hidden'}>
  <span class="has-draft">已保留未发送的草稿</span><span class="no-draft">正在查找对话</span>
  <button type="button" id="task-search-compose" class="button secondary" data-task-search="compose" aria-controls="task-chat-form">返回输入区</button>
 </div>`;
}
function taskSearchOffsets(text,query,limit=TASK_SEARCH_LIMIT){
 const value=query.trim();if(!value)return {hits:[],capped:false};
 const pattern=new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu'),hits=[];let match;
 while((match=pattern.exec(text))){if(hits.length>=limit)return {hits,capped:true};hits.push({start:match.index,end:match.index+match[0].length});}
 return {hits,capped:false};
}
function taskSearchText(body){
 const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT),nodes=[];let text='',node;
 while((node=walker.nextNode())){
  if(node.parentElement?.closest(TASK_SEARCH_CONTROLS+',[hidden]'))continue;
  const start=text.length;text+=node.textContent;nodes.push({node,start,end:text.length});
 }
 return {text,nodes};
}
function releaseTaskSearchIndex(h){
 h.observer?.disconnect();h.observer=null;h.indexRoot=null;h.textIndex=null;h.queryIndex=null;h.indexQuery=null;h.indexDirty=true;
 h.groups=[];h.matches=[];h.index=-1;
}
function invalidateTaskSearchIndex(h,records){
 for(const record of records){
  const target=record.target.nodeType===3?record.target.parentElement:record.target;
  // A progress event can update the counter several times without changing
  // a question, reply or streaming preview.
  if(target?.closest?.(TASK_SEARCH_CONTROLS+',.task-turn-progress'))continue;
  if(record.type==='childList'){
   const changed=[...record.addedNodes,...record.removedNodes];
   if(changed.length&&changed.every(node=>node.nodeType===1&&node.matches(TASK_SEARCH_CONTROLS)))continue;
  }
  h.indexDirty=true;
  const body=target?.closest?.('.task-user-content,.task-chat-answer');
  if(body){h.textIndex?.delete(body);h.queryIndex?.delete(body);}
  else if(record.type==='attributes')for(const child of target?.querySelectorAll?.('.task-user-content,.task-chat-answer')||[]){h.textIndex?.delete(child);h.queryIndex?.delete(child);}
 }
}
function prepareTaskSearchIndex(h,list){
 if(typeof MutationObserver!=='function'){releaseTaskSearchIndex(h);return false;}
 if(h.indexRoot!==list){
  releaseTaskSearchIndex(h);h.indexRoot=list;h.textIndex=new WeakMap();h.queryIndex=new WeakMap();
  h.observer=new MutationObserver(records=>invalidateTaskSearchIndex(h,records));
  h.observer.observe(list,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden']});
 }
 // A stream patch calls refresh before the observer's microtask has run.
 invalidateTaskSearchIndex(h,h.observer.takeRecords());
 if(h.indexQuery!==h.applied){h.indexQuery=h.applied;h.queryIndex=new WeakMap();h.indexDirty=true;}
 return true;
}
function taskSearchBodyIndex(h,body,cached){
 let entry=cached?h.textIndex.get(body):null;
 if(!entry){entry=taskSearchText(body);if(cached)h.textIndex.set(body,entry);}
 let found=cached?h.queryIndex.get(body):null;
 if(!found){found=conversationMatches.scan(entry.text,h.applied);if(cached)h.queryIndex.set(body,found);}
 return {...entry,found};
}
function taskSearchRange(nodes,start,end){
 function containing(offset){
  let lo=0,hi=nodes.length;
  while(lo<hi){
   const mid=Math.floor((lo+hi)/2);
   if(nodes[mid].end<=offset)lo=mid+1;else hi=mid;
  }
  return nodes[lo];
 }
 const first=containing(start),last=containing(end-1);
 const range=document.createRange();
 range.setStart(first.node,start-first.start);range.setEnd(last.node,end-last.start);return range;
}
let paintedTaskSearch=null;
function clearTaskSearchHighlights(){
 paintedTaskSearch?.current?.body.classList.remove('task-search-current-message');
 paintedTaskSearch=null;
 if(globalThis.CSS?.highlights){CSS.highlights.delete('task-search-matches');CSS.highlights.delete('task-search-current');}
}
function paintTaskSearch(h){
 if(!h.open||!taskSearchCurrent(h)||h.index<0){clearTaskSearchHighlights();return;}
 const current=h.matches[h.index],sameWindow=paintedTaskSearch?.matches===h.matches;
 if(sameWindow&&paintedTaskSearch.current===current)return;
 const previous=paintedTaskSearch?.current?.body;
 if(globalThis.CSS?.highlights&&typeof Highlight==='function'){
  if(!sameWindow)CSS.highlights.set('task-search-matches',new Highlight(...h.matches.map(match=>match.range)));
  const highlight=new Highlight(current.range);
  highlight.priority=1;CSS.highlights.set('task-search-current',highlight);
 }
 if(previous!==current.body)previous?.classList.remove('task-search-current-message');
 current.body.classList.add('task-search-current-message');
 paintedTaskSearch={matches:h.matches,current};
}
function taskSearchStatus(h){
 const match=h.matches[h.index],fallback=!(globalThis.CSS?.highlights&&typeof Highlight==='function');
 if(h.composing)return '正在输入，确认文字后查找。';
 if(!h.applied.trim())return 'Enter 下一处，Shift+Enter 上一处，Esc 关闭。';
 if(!match)return h.filter==='all'?'对话正文中没有匹配文字。':'当前范围没有匹配文字，可改为查找全部消息。';
 if(h.jumpInvalid)return '请输入 1 到 '+h.total+' 之间的整数。当前在第 '+(h.position+1)+' 处。';
 return `第 ${h.position+1} / ${h.total} 处 · 第 ${match.turn} 轮 · ${match.role==='user'?'你的要求':match.preview?'生成片段':'智能体回复'}${fallback?'。浏览器未提供文字高亮，已标出所在消息。':''}`;
}
function updateTaskSearchControls(h){
 if(!taskSearchCurrent(h))return;
 const status=document.getElementById('task-search-status'),text=taskSearchStatus(h);
 if(status.textContent!==text)status.textContent=text;
 const returning=document.getElementById('task-search-composer-return');if(returning)returning.hidden=!h.open;
 const field=document.getElementById('task-search-position');
 const value=h.jumpText??(h.total?String(h.position+1):'');
 if(field.value!==value)field.value=value;
 field.setAttribute('aria-invalid',String(!!h.jumpInvalid));
 status.toggleAttribute('data-error',!!h.jumpInvalid);
 for(const button of document.querySelectorAll('#task-search-previous,#task-search-next,#task-search-go,#task-search-position')){
  const focused=document.activeElement===button;
  button.disabled=h.composing||!h.total;
  if(focused&&button.disabled)document.getElementById('task-search-input')?.focus({preventScroll:true});
 }
}
// Keep the absolute ordinal separate from the bounded set of live ranges.
// Stepping inside this set only updates the selected range and its outline.
function selectTaskMatch(h,position){
 if(position<0){
  h.position=h.index=-1;h.selected=null;h.matches=[];return;
 }
 if(!h.matches.length||position<h.start||position>=h.start+h.matches.length){
  const [start,end]=conversationMatches.windowFor(h.total,position,TASK_SEARCH_LIMIT);
  const length=h.applied.trim().length;
  h.start=start;h.matches=[];
  for(const {turn,role,preview,body,nodes,offsets,base} of h.groups){
   if(base>=end)break;
   if(base+offsets.length<=start)continue;
   for(let i=Math.max(0,start-base);i<Math.min(end-base,offsets.length);i++){
    const offset=offsets[i],range=taskSearchRange(nodes,offset,offset+length);
    h.matches.push({turn,role,preview,body,range,offset});
   }
  }
 }
 h.position=position;h.index=position-h.start;
 const {turn,role,offset}=h.matches[h.index];
 h.selected={turn,role,offset};
}
function refreshTaskSearch({adopt=false,jump=false,target=null}={}){
 const h=taskSearchState();
 if(!taskSearchCurrent(h)||!h.open){clearTaskSearchHighlights();return;}
 if(h.composing)return;
 const changed=adopt&&h.applied!==h.query;
 if(adopt)h.applied=h.query;
 const list=document.getElementById('task-message-list'),cached=prepareTaskSearchIndex(h,list);
 if(!cached||h.indexDirty||h.indexFilter!==h.filter||target){
  const groups=[];
  let total=0;
  if(h.applied.trim())for(const turn of list.querySelectorAll('[data-chat-turn]')){
   for(const body of turn.querySelectorAll('.task-user-content,.task-chat-answer')){
    const role=body.classList.contains('task-user-content')?'user':'assistant';
    if(h.filter!=='all'&&h.filter!==role)continue;
    const {nodes,found}=taskSearchBodyIndex(h,body,cached);
    if(!found.count)continue;
    groups.push({turn:turn.dataset.chatTurn,role,preview:!!body.closest('[data-chat-preview]'),
     nodes,body,offsets:found.offsets,base:total});
    total+=found.count;
   }
  }
  const fallback=changed||h.indexFilter!==h.filter?0:h.position;
  h.indexFilter=h.filter;h.indexDirty=false;h.total=total;h.groups=groups;h.matches=[];
  // A deep link from the inbox can refer to a reply far beyond the first
  // range window. Never substitute a match in a different message.
  const position=target?groups.find(group=>group.turn===String(target.turn)&&group.role===target.role)?.base??-1:
   conversationMatches.selection(groups,changed?null:h.selected,fallback);
  selectTaskMatch(h,position);
  if(!total||changed){h.jumpText=null;h.jumpInvalid=false;}
 }
 paintTaskSearch(h);updateTaskSearchControls(h);if(jump)locateTaskSearch(h);
}
// A match may wrap or span inline elements. Keep all its fragments in view
// when they fit, otherwise start reading at the first one.
function taskMatchBounds(range,height,width=Infinity){
 const parts=range.getClientRects();
 if(parts.length<2)return parts[0];
 const bounds=range.getBoundingClientRect();
 return bounds.height<=height&&bounds.width<=width?bounds:parts[0];
}
function locateTaskSearch(h=taskSearchState(),{reveal=true}={}){
 if(!taskSearchCurrent(h)||!h.open)return;const match=h.matches[h.index],list=document.getElementById('task-message-list');if(!match)return;
 h.followMatch=true;
 const pane=match.range.startContainer.parentElement?.closest('.reply-table-scroll,pre');
 if(pane&&match.body.contains(pane)){
  const rect=taskMatchBounds(match.range,pane.clientHeight-32,pane.clientWidth-32),box=pane.getBoundingClientRect();if(rect){
   if(rect.left<box.left+12)pane.scrollLeft+=rect.left-box.left-16;else if(rect.right>box.right-12)pane.scrollLeft+=Math.min(rect.left-box.left-16,rect.right-box.right+16);
   if(rect.top<box.top+12)pane.scrollTop+=rect.top-box.top-16;else if(rect.bottom>box.bottom-12)pane.scrollTop+=Math.min(rect.top-box.top-16,rect.bottom-box.bottom+16);
  }
 }
 const panel=reveal&&!document.querySelector('dialog[open]')?document.getElementById('task-search-panel').getBoundingClientRect():null;
 const safeTop=(document.querySelector('.topbar')?.getBoundingClientRect().bottom||0)+12;
 const box=list.getBoundingClientRect();
 const room=panel?Math.min(list.clientHeight,innerHeight-safeTop-(box.top-panel.top)-16):list.clientHeight;
 const rect=taskMatchBounds(match.range,room);
 if(rect){
  const context=Math.min(80,list.clientHeight*.25,Math.max(0,room-rect.height));
  list.scrollTop+=rect.top-box.top-context;
 }
 taskChatUI.scroll.set(h.scope,{top:list.scrollTop,follow:false,signature:list.dataset.chatSignature});
 if(panel){
  const hit=taskMatchBounds(match.range,room);
  if(hit&&(panel.top<safeTop||hit.bottom>innerHeight-12)){
   const shift=panel.top<safeTop?Math.max(panel.top-safeTop,hit.bottom-innerHeight+16):Math.min(hit.bottom-innerHeight+80,panel.top-safeTop);
   window.scrollBy({top:shift,behavior:'instant'});
  }
 }
}
// A reader may scroll past the selected match. Only an explicit search
// navigation should start tracking that match again.
for(const event of ['wheel','touchstart','pointerdown','keydown'])document.addEventListener(event,e=>{
 if(!e.target.closest?.('#task-message-list'))return;
 const h=taskSearchState();if(h?.open)h.followMatch=false;
},{passive:true});
function openTaskSearch(){
 const h=taskSearchState();if(!taskSearchCurrent(h))return;
 if(!h.open)captureTaskEditor();
 h.open=true;const panel=document.getElementById('task-search-panel');panel.hidden=false;
 document.getElementById('task-search-toggle').setAttribute('aria-expanded','true');
 const input=document.getElementById('task-search-input');input.focus({preventScroll:true});input.select();
 panel.scrollIntoView({block:'nearest',behavior:'instant'});
 refreshTaskSearch({adopt:true,jump:true});
}
function closeTaskSearch({compose=false}={}){
 const h=taskSearchState();if(!taskSearchCurrent(h)||!h.open)return;
 captureTaskEditor();
 h.open=false;h.composing=false;clearTimeout(h.timer);h.timer=null;h.jumpText=null;h.jumpInvalid=false;
 releaseTaskSearchIndex(h);clearTaskSearchHighlights();
 document.getElementById('task-search-panel').hidden=true;
 const returning=document.getElementById('task-search-composer-return');if(returning)returning.hidden=true;
 const toggle=document.getElementById('task-search-toggle');toggle.setAttribute('aria-expanded','false');
 const input=document.getElementById('task-chat-input');
 const target=compose&&input&&!input.disabled?input:toggle;
 target.focus({preventScroll:true});restoreTaskEditor();
 (target===input?input.form:target).scrollIntoView({block:'nearest',behavior:'instant'});
}
function moveTaskSearch(direction,absolute=false){
 const h=taskSearchState();if(!taskSearchCurrent(h)||!h.open||h.composing)return;
 clearTimeout(h.timer);h.timer=null;
 const field=document.getElementById('task-search-position'),requested=field.value.trim();
 const pending=h.query!==h.applied;
 h.jumpText=null;h.jumpInvalid=false;
 refreshTaskSearch({adopt:true,jump:pending&&!absolute});
 if(!h.total||pending&&!absolute)return;
 if(absolute&&(!/^\d+$/.test(requested)||Number(requested)<1||Number(requested)>h.total)){
  h.jumpText=requested;h.jumpInvalid=true;updateTaskSearchControls(h);
  field.focus({preventScroll:true});field.select();return;
 }
 const position=absolute?Number(requested)-1:(h.position+direction+h.total)%h.total;
 selectTaskMatch(h,position);paintTaskSearch(h);updateTaskSearchControls(h);locateTaskSearch(h);
 if(absolute&&document.activeElement===field)field.select();
}
function scheduleTaskSearch(){
 const h=taskSearchState();if(!taskSearchCurrent(h)||!h.open)return;
 h.query=document.getElementById('task-search-input').value.slice(0,200);
 h.jumpText=null;h.jumpInvalid=false;
 clearTimeout(h.timer);h.timer=null;
 if(h.composing){updateTaskSearchControls(h);return;}
 h.timer=setTimeout(()=>{h.timer=null;if(taskSearchCurrent(h)&&h.open&&!h.composing)refreshTaskSearch({adopt:true,jump:true});},160);
}
function leaveTaskSearch(){
 for(const h of taskSearches.values()){
  clearTimeout(h.timer);h.timer=null;h.composing=false;h.jumpText=null;h.jumpInvalid=false;releaseTaskSearchIndex(h);
  if(h.applied!==h.query){h.applied=h.query;h.selected=null;h.position=0;}
 }
 clearTaskSearchHighlights();
}
document.addEventListener('click',event=>{
 const button=event.target.closest('[data-task-search]');if(!button||button.disabled)return;
 event.preventDefault();
 const action=button.dataset.taskSearch;
 if(action==='open')openTaskSearch();
 else if(action==='close'||action==='compose')closeTaskSearch({compose:action==='compose'});
 else if(action==='go')moveTaskSearch(0,true);
 else moveTaskSearch(action==='next'?1:-1);
});
document.addEventListener('change',event=>{
 if(event.target.id!=='task-search-scope')return;
 const h=taskSearchState();
 if(!taskSearchCurrent(h)||!h.open||!['all','user','assistant'].includes(event.target.value))return;
 clearTimeout(h.timer);h.timer=null;h.filter=event.target.value;h.jumpText=null;h.jumpInvalid=false;
 refreshTaskSearch({adopt:true,jump:true});
});
document.addEventListener('input',event=>{
 if(event.target.id==='task-search-input')scheduleTaskSearch();
 if(event.target.id==='task-search-position'){
  const h=taskSearchState();if(!taskSearchCurrent(h)||!h.open)return;
  h.jumpText=event.target.value;h.jumpInvalid=false;updateTaskSearchControls(h);
 }
});
document.addEventListener('compositionstart',event=>{if(event.target.id!=='task-search-input')return;const h=taskSearchState();if(h){h.composing=true;clearTimeout(h.timer);h.timer=null;updateTaskSearchControls(h);}});
document.addEventListener('compositionend',event=>{if(event.target.id!=='task-search-input')return;const h=taskSearchState();if(h){h.composing=false;h.compositionEnded=Date.now();scheduleTaskSearch();}});
document.addEventListener('keydown',event=>{
 if(!event.target.closest?.('#task-search-panel,#task-search-compose'))return;
 const h=taskSearchState();
 if(!taskSearchCurrent(h)||!h.open||event.isComposing||event.keyCode===229||h.composing||Date.now()-h.compositionEnded<150)return;
 if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeTaskSearch();}
 else if(event.key==='Enter'&&event.target.id==='task-search-input'){event.preventDefault();moveTaskSearch(event.shiftKey?-1:1);}
 else if(event.key==='Enter'&&event.target.id==='task-search-position'){event.preventDefault();moveTaskSearch(0,true);}
});

// The default directory lists questions. The marked view searches only
// saved answers. Full-text search keeps its own cursor and includes previews.
let turnDirectory=null;
function closeTurnDirectory(){
 const view=turnDirectory;turnDirectory=null;
 if(view?.dialog.open)view.dialog.close();
}
function openTurnDirectory(){
 const dialog=document.getElementById('turn-dialog'),list=document.getElementById('task-message-list');
 if(!dialog||!list||document.querySelector('dialog[open]'))return;
 const input=document.getElementById('turn-query');
 input.value='';
 turnDirectory={dialog,input,scope:list.dataset.chatScope,route:state.routeVersion,current:taskChatCurrentTurn(list),marked:false};
 dialog.showModal();
 renderTurnDirectory();
 input.focus({preventScroll:true});
}
function turnDirectoryCurrent(view){
 return !!view&&view===turnDirectory&&view.dialog.open&&view.scope===taskChatScope()&&view.route===state.routeVersion;
}
function turnDirectoryPreview(text,query){
 const match=query&&taskSearchOffsets(text,query,1).hits[0];
 if(!match)return esc(text.length>120?Array.from(text.slice(0,242)).slice(0,118).join('')+'…':text);
 const {start,end}=match;
 const before=Array.from(text.slice(Math.max(0,start-40),start)).slice(-16).join('');
 const after=Array.from(text.slice(end,end+164)).slice(0,80).join('');
 return (start>before.length?'…':'')+esc(before)+'<mark>'+esc(text.slice(start,end))+'</mark>'+esc(after)+(end+after.length<text.length?'…':'');
}
function renderTurnDirectory(){
 const view=turnDirectory;
 if(!view||!turnDirectoryCurrent(view)||view.composing)return;
 const turns=state.detail.conversation.turns,query=view.input.value.trim().toLowerCase();
 const options=document.getElementById('turn-options'),focused=document.activeElement?.dataset.turnNumber;
 const marked=turns.filter(t=>confirmedReplyMark(t)&&canSelectReply(t));
 const signature=JSON.stringify([view.marked,marked.map(t=>t.run_id),turns.map(t=>[t.number,t.status,t.edit_revision,t.cancelled_queue])]);
 if(view.signature===signature&&view.query===query)return;
 const top=query===view.query&&view.mode===view.marked?options.scrollTop:0;
 const number=/^(?:第\s*)?(\d+)(?:\s*轮)?$/.exec(query)?.[1];
 const toggle=document.getElementById('turn-marked');
 toggle.setAttribute('aria-pressed',String(view.marked));
 toggle.textContent='只看已标记回复 · '+marked.length;
 view.input.placeholder=view.marked?'输入轮次或已标记的回复内容':'输入轮次或提问内容';
 view.input.setAttribute('aria-label',view.marked?'按轮次或已标记的回复查找':'按轮次或提问查找');
 const text=t=>view.marked?replyBodyText(t):t.content;
 // "第 3 轮" identifies one turn. A bare number can also occur in an answer.
 const exactTurn=number&&(!view.marked||query.startsWith('第')||query.endsWith('轮'));
 const matches=(view.marked?marked:turns).filter(t=>!query||number===String(t.number)||(!exactTurn&&text(t).toLowerCase().includes(query)));
 const exportButton=document.getElementById('turn-export-marked');
 view.selectedRuns=view.marked?new Set(matches.map(t=>t.run_id)):null;
 exportButton.hidden=!view.selectedRuns?.size;
 exportButton.textContent='导出这 '+matches.length+' 条回复';
 options.innerHTML=matches.map(t=>{
  const status=t.cancelled_queue?'已取消排队':t.status==='SUCCEEDED'?'已回复':labels[t.status]||chatStatus(t.status);
  const current=String(t.number)===view.current;
  return `<button type="button" class="turn-option" data-turn-number="${t.number}" ${current?'aria-current="true"':''}>
   <span class="turn-meta"><strong>第 ${t.number} 轮</strong>${current?'<span>当前</span>':''}<span>${esc(status)}</span><time>${time(t.created_at)}</time></span>
   <span class="turn-preview">${turnDirectoryPreview(text(t),query)}</span></button>`;
 }).join('');
 document.getElementById('turn-empty').hidden=!!matches.length;
 document.querySelector('#turn-empty p').textContent=view.marked?marked.length?'没有找到匹配的已标记回复':'还没有标记。点击回复下方的「标记回复」即可在这里找回。':'没有找到匹配的提问';
 document.getElementById('turn-clear').hidden=!query;
 document.getElementById('turn-count').textContent=view.marked?'显示 '+matches.length+' 条回复':query?'找到 '+matches.length+' 轮对话':'共 '+turns.length+' 轮';
 options.hidden=!matches.length;options.scrollTop=top;
 const current=options.querySelector('[aria-current=true]');
 if(!view.signature)current?.scrollIntoView({block:'center',behavior:'instant'});
 if(focused)(options.querySelector('[data-turn-number="'+focused+'"]')||view.input).focus({preventScroll:true});
 view.query=query;view.signature=signature;view.mode=view.marked;
}
function chooseTurn(option){
 const view=turnDirectory;
 if(!turnDirectoryCurrent(view)||view.composing||!option)return;
 const number=Number(option.dataset.turnNumber);
 if(!state.detail.conversation.turns.some(t=>t.number===number))return;
 closeTurnDirectory();closeTaskSearch();focusTaskChatTurn(number,view.marked);
}
function setupTurnDirectory(dialog){
 const input=dialog.querySelector('#turn-query'),options=dialog.querySelector('#turn-options');
 document.addEventListener('click',event=>{if(event.target.closest('#task-turns'))openTurnDirectory();});
 dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  const view=turnDirectory;turnDirectory=null;
  options.replaceChildren();input.value='';
  if(view&&view.scope===taskChatScope()&&view.route===state.routeVersion&&!document.querySelector('dialog[open]'))document.getElementById('task-turns')?.focus({preventScroll:true});
 });
 input.addEventListener('compositionstart',()=>{if(turnDirectory)turnDirectory.composing=true;});
 input.addEventListener('compositionend',()=>{
  if(!turnDirectory)return;
  turnDirectory.composing=false;turnDirectory.compositionEnded=Date.now();renderTurnDirectory();
 });
 input.addEventListener('input',renderTurnDirectory);
 dialog.querySelector('#turn-marked').addEventListener('click',()=>{
  const view=turnDirectory;if(!turnDirectoryCurrent(view)||view.composing)return;
  view.marked=!view.marked;renderTurnDirectory();input.focus({preventScroll:true});
 });
 dialog.querySelector('#turn-export-marked').addEventListener('click',()=>{
  const view=turnDirectory;
  if(!turnDirectoryCurrent(view)||view.composing||!view.selectedRuns?.size)return;
  closeTurnDirectory();
  openTaskExport('markdown',document.getElementById('task-turns'));
  if(taskExportRequest&&taskExportCurrent(taskExportRequest))openReplyExcerpt(taskExportRequest,view.selectedRuns);
 });
 dialog.querySelector('#turn-clear').addEventListener('click',()=>{input.value='';renderTurnDirectory();input.focus();});
 options.addEventListener('click',event=>chooseTurn(event.target.closest('[data-turn-number]')));
 dialog.addEventListener('keydown',event=>{
  if(event.isComposing||turnDirectory?.composing||event.keyCode===229||event.shiftKey||event.ctrlKey||event.metaKey||event.altKey)return;
  const current=event.target.closest('[data-turn-number]'),first=options.firstElementChild,last=options.lastElementChild;
  if(!current&&event.target!==input)return;
  if(event.key==='Escape'){event.preventDefault();dialog.close();return;}
  if(event.key==='Enter'&&!current&&input.value.trim()){
   event.preventDefault();
   if(!turnDirectory?.compositionEnded||Date.now()-turnDirectory.compositionEnded>150)chooseTurn(first);
   return;
  }
  let target;
  if(event.key==='ArrowDown')target=current?current.nextElementSibling:first;
  else if(event.key==='ArrowUp')target=current?current.previousElementSibling||input:last;
  else if(current&&event.key==='Home')target=first;
  else if(current&&event.key==='End')target=last;
  else return;
  event.preventDefault();target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});
 });
}
if(document.getElementById('turn-dialog'))setupTurnDirectory(document.getElementById('turn-dialog'));
