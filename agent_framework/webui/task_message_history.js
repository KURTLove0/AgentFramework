'use strict';
let messageEditHistory=null;
function messageHistoryScope(){return JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal,state.selected,state.detail?.conversation?.id,state.routeVersion]);}
function messageHistoryCurrent(r){return r===messageEditHistory&&r.scope===messageHistoryScope()&&r.dialog.open;}
function closeMessageHistory({restore=false}={}){
 const r=messageEditHistory;if(!r)return;
 messageEditHistory=null;
 r.resize?.disconnect();
 if(r.dialog.open)r.dialog.close();
 r.dialog.replaceChildren();
 if(restore&&typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(r.returnTo,r.dialog);
}

// Compare graphemes, retaining UTF-16 offsets for the unmodified source text.
// A bounded edit frontier keeps large rewrites out of the quadratic worst case.
function messageEditRanges(before,after){
 if(before===after)return {ranges:[],coarse:false};
 const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;
 const split=text=>segmenter?Array.from(segmenter.segment(text),s=>s.segment):Array.from(text);
 const a=split(before),b=split(after);
 let start=0,endA=a.length,endB=b.length;
 while(start<endA&&start<endB&&a[start]===b[start])start++;
 while(endA>start&&endB>start&&a[endA-1]===b[endB-1]){endA--;endB--;}
 const offsets=parts=>{
  const result=[0];
  for(const part of parts)result.push(result.at(-1)+part.length);
  return result;
 };
 const left=offsets(a),right=offsets(b);
 const range=(x,y,u,v)=>{
  // Keep shared punctuation with the preceding sentence when there are
  // several equivalent ways to place an insertion or deletion.
  if((x===u||y===v)&&u===endA&&v===endB){
   while(u<a.length&&v<b.length&&a[x]===b[y]&&a[u]===b[v]&&/^[。！？.!?，,]$/.test(a[x])){
    x++;y++;u++;v++;
   }
  }
  return {before:[left[x],left[u]],after:[right[y],right[v]]};
 };
 const span=()=>[range(start,start,endA,endB)];
 if(start===endA||start===endB)return {ranges:span(),coarse:false};
 // Myers' shortest edit path. Keep each diagonal's furthest equal run and
 // reconstruct only the changed intervals once both endpoints are reached.
 const limit=160,frontier=new Map([[1,{x:start,tail:null}]]);
 for(let depth=0;depth<=limit;depth++){
  for(let k=-depth;k<=depth;k+=2){
   const down=frontier.get(k+1),across=frontier.get(k-1);
   const insert=k===-depth||k!==depth&&across.x<down.x;
   const previous=insert?down:across;
   let x=previous.x+(insert?0:1),y=x-k,tail=previous.tail;
   if(depth){
    const ax=previous.x,by=y-(insert?1:0);
    tail=tail&&tail.u===ax&&tail.v===by?{...tail,u:x,v:y}:{x:ax,y:by,u:x,v:y,prev:tail};
   }
   while(x<endA&&y<endB&&a[x]===b[y]){x++;y++;}
   frontier.set(k,{x,tail});
   if(x===endA&&y===endB){
    const ranges=[];
    for(let item=tail;item;item=item.prev)ranges.push(range(item.x,item.y,item.u,item.v));
    return {ranges:ranges.reverse(),coarse:false};
   }
  }
 }
 return {ranges:span(),coarse:true};
}

function messageHistoryDialog(){
 let d=$('#message-history-dialog');if(d)return d;
 d=document.createElement('dialog');d.id='message-history-dialog';d.className='structured-dialog';
 d.setAttribute('aria-labelledby','message-history-title');
 d.addEventListener('close',()=>{if(!d.open&&messageEditHistory?.dialog===d)closeMessageHistory({restore:true});});
 d.addEventListener('keydown',e=>{
  const tab=e.target.closest('[data-history-key]');
  if(!tab||e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||e.isComposing)return;
  const tabs=$$('[data-history-key]',d),index=tabs.indexOf(tab);
  const next={ArrowDown:(index+1)%tabs.length,ArrowUp:(index+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1}[e.key];
  if(!Number.isInteger(next))return;
  e.preventDefault();selectMessageVersion(messageEditHistory,tabs[next].dataset.historyKey);
 });
 d.addEventListener('click',e=>{
  const tab=e.target.closest('[data-history-key]'),read=e.target.closest('[data-message-history-read]'),copy=e.target.closest('[data-message-history-copy]'),move=e.target.closest('[data-history-move]');
  if(tab)selectMessageVersion(messageEditHistory,tab.dataset.historyKey);
  if(move)moveMessageDifference(messageEditHistory,Number(move.dataset.historyMove));
  if(read)void readMessageHistory(read.dataset.messageHistoryRead);
  if(copy)void copyMessageHistory(copy.dataset.messageHistoryCopy);
 });
 document.body.append(d);return d;
}
function mountMessageHistory(r){
 r.dialog.innerHTML=`<section class="structured-dialog-form">
  <div class="dialog-head">
   <div><h2 id="message-history-title">第 ${r.turn} 轮消息修改记录</h2>
    <p id="message-history-context"></p></div>
   <button type="button" class="icon-button" id="message-history-dismiss" data-close aria-label="关闭修改记录">${icon('close')}</button>
  </div>
  <div class="dialog-body">
   <div id="message-history-versions" role="tablist" aria-orientation="vertical" aria-label="消息版本"></div>
   <div id="message-history-panel" role="tabpanel"></div>
  </div>
  <section id="message-history-empty" hidden>
   <h3></h3><p></p>
  </section>
  <div id="message-history-alert" role="alert" tabindex="0" hidden></div>
  <div id="message-history-feedback" role="status" aria-atomic="true" hidden></div>
  <div class="dialog-foot">
   <button id="message-history-refresh" type="button" class="button secondary" data-message-history-read="refresh">刷新记录</button>
   <button id="message-history-restart" type="button" class="button secondary" data-message-history-read="refresh" hidden>从最新记录重读</button>
   <button id="message-history-more" type="button" class="button secondary" data-message-history-read="more" hidden>加载更早修改</button>
   <span id="message-history-count" role="status"></span>
   <button id="message-history-close" type="button" class="button secondary" data-close>关闭</button>
  </div>
 </section>`;
 r.tabs=$('#message-history-versions');r.panel=$('#message-history-panel');r.body=$('.dialog-body',r.dialog);
}
function messageHistoryVersion(r,key){
 const data=r.data;if(!data)return null;
 if(key==='current')return {title:data.execution?'本轮执行采用的要求':'当前消息',content:data.execution?.content??data.current.content};
 if(key==='original')return {title:'最初提交的消息',content:data.original_content};
 return data.changes.find(c=>String(c.revision)===key);
}
function messageHistoryCopyText(r,key){
 const [side,revision]=key.split(':');
 if(side==='current'||side==='original')return messageHistoryVersion(r,side)?.content;
 if(side==='before'||side==='after')return messageHistoryVersion(r,revision)?.[side];
}
function messageHistoryTab(key,title,meta=''){
 const id=key==='current'||key==='original'?key:'revision-'+key;
 return `<button type="button" role="tab" id="message-history-${id}" data-history-key="${key}" aria-controls="message-history-panel" aria-selected="false" tabindex="-1">
   <span>${esc(title)}</span>${meta?`<time>${esc(meta)}</time>`:''}
  </button>`;
}
function updateMessageVersions(r,more,previous){
 const {data,tabs}=r;
 const tab=c=>messageHistoryTab(String(c.revision),'第 '+c.revision+' 次修改',time(c.saved_at,true));
 if(more)tabs.insertAdjacentHTML('beforeend',data.changes.slice(previous.changes.length).map(tab).join(''));
 else if(!previous||previous.changes.length!==data.changes.length||data.changes.some((item,i)=>item.revision!==previous.changes[i].revision||item.saved_at!==previous.changes[i].saved_at)){
  const top=tabs.scrollTop,focused=tabs.contains(document.activeElement);
  tabs.innerHTML=messageHistoryTab('current',data.execution?'执行要求':'当前消息')+messageHistoryTab('original','原始消息')+data.changes.map(tab).join('');
  tabs.scrollTop=top;
  if(focused){
   const selected=tabs.querySelector('[data-history-key="'+r.key+'"]');
   selected?.focus({preventScroll:true});
   selected?.scrollIntoView({block:'nearest',behavior:'instant'});
  }
 }
 $('#message-history-current span').textContent=data.execution?'执行要求':'当前消息';
}
function messageHistoryField(key,label){
 const suffix=key.replace(':','-');
 const heading=key==='current'||key==='original'?'h3':'h4';
 return `<section class="message-history-field">
  <div><${heading}>${esc(label)}</${heading}><button type="button" id="message-history-copy-${suffix}" class="text-button" data-message-history-copy="${key}" data-copy-label="${esc(label)}" aria-label="复制${esc(label)}全文">${icon('copy')}<span>复制</span></button></div>
  <div id="message-history-text-${suffix}" class="message-history-text" role="region" aria-label="${esc(label)}全文" tabindex="0"></div>
 </section>`;
}
function fillMessageHistoryField(field,text,ranges,side){
 let offset=0;
 ranges.forEach((item,index)=>{
  const [start,end]=item[side];
  field.append(text.slice(offset,start));
  const mark=document.createElement('mark'),fragment=text.slice(start,end);mark.dataset.change=index;
  if(start===end)mark.className='history-gap';
  else if(/^\s+$/.test(fragment)){
   mark.className='history-space';
   mark.dataset.symbol=fragment.includes('\n')?'↵':'␣';
  }else if(fragment.length>60||fragment.trim().includes('\n'))mark.className='history-passage';
  mark.textContent=fragment;field.append(mark);
  offset=end;
 });
 field.append(text.slice(offset));
}
function alignMessageMarks(r){
 const fields=$$('.message-history-text',r.panel).filter(field=>field.followMark);
 const points=fields.map(field=>{
  const rect=$('mark.active',field).getClientRects()[0];
  const y=field.scrollTop+(rect?rect.top-field.getBoundingClientRect().top:0);
  return {field,y,lower:y-(field.scrollHeight-field.clientHeight),upper:Math.min(y,field.clientHeight-(rect?.height||0)-4)};
 });
 if(!points.length)return;
 // Line up the two marks when both columns have enough surrounding text.
 const lower=Math.max(...points.map(p=>p.lower)),upper=Math.min(...points.map(p=>p.upper));
 const ideal=Math.max(8,fields[0].clientHeight*.28);
 const target=lower<=upper?Math.min(upper,Math.max(ideal,lower)):ideal;
 for(const {field,y} of points){
  field.scrollTop=y-target;
  field.alignedTop=field.scrollTop;
  field.alignedWidth=field.clientWidth;field.alignedHeight=field.clientHeight;
 }
}
function moveMessageDifference(r,step){
 if(!r?.diff?.ranges.length)return;
 const {ranges,coarse}=r.diff;
 r.index=(r.index+step+ranges.length)%ranges.length;
 const {before,after}=ranges[r.index];
 const action=before[0]===before[1]?'新增':after[0]===after[1]?'删除':'替换';
 $('[data-difference-position]',r.panel).textContent=coarse?'改动较多，按整段标记':action+' · '+(r.index+1)+' / '+ranges.length+' 处';
 for(const field of $$('.message-history-text',r.panel)){
  $('mark.active',field)?.classList.remove('active');
  const mark=$('mark[data-change="'+r.index+'"]',field);
  mark.classList.add('active');
  field.followMark=true;
 }
 alignMessageMarks(r);
}
function recordMessageFieldScroll(event){
 const field=event.currentTarget;
 // Resizing can also clamp scrollTop before the resize observer runs.
 if(field.clientWidth===field.alignedWidth&&field.clientHeight===field.alignedHeight&&Math.abs(field.scrollTop-field.alignedTop)>1)field.followMark=false;
}
function watchMessageMarks(r,isCurrent){
 if(typeof ResizeObserver!=='function')return;
 r.resize??=new ResizeObserver(()=>{if(isCurrent()&&r.diff?.ranges.length)alignMessageMarks(r);});
 for(const field of $$('.message-history-text',r.panel)){
  field.addEventListener('scroll',recordMessageFieldScroll);
  r.resize.observe(field);
 }
}
function showMessageVersion(r,key,focus=false){
 const view=messageHistoryVersion(r,key);
 if(!view)return;
 const tab=r.tabs.querySelector('[data-history-key="'+key+'"]');
 const old=$('[aria-selected="true"]',r.tabs);
 if(old!==tab){
  if(old){old.tabIndex=-1;old.setAttribute('aria-selected','false');}
  tab.tabIndex=0;tab.setAttribute('aria-selected','true');
 }
 if(focus)tab.focus({preventScroll:true});
 if(focus||r.key!==key)tab.scrollIntoView({block:'nearest',behavior:'instant'});
 r.panel.setAttribute('aria-labelledby',tab.id);
 // Keep live nodes, selection and both reading positions during page loads.
 const saved=r.view;
 if(r.key===key&&saved&&view.title===saved.title&&view.content===saved.content&&view.before===saved.before&&view.after===saved.after)return;
 const focused=r.panel.contains(document.activeElement)?document.activeElement.id:null;
 r.resize?.disconnect();
 r.key=key;r.view=view;r.index=0;r.diff=null;
 if(view.revision){
  const revision=view.revision;
  r.diff=messageEditRanges(view.before,view.after);
  const many=r.diff.ranges.length>1;
  r.panel.innerHTML=`<div class="message-history-heading">
    <h3>第 ${revision} 次修改</h3>
    <div class="message-history-jump">
     <span id="message-history-position" data-difference-position role="status">${r.diff.ranges.length?'':'内容相同'}</span>
     ${many?`<button type="button" class="icon-button" data-history-move="-1" aria-label="上一处改动" title="上一处改动">${icon('chevron')}</button><button type="button" class="icon-button" data-history-move="1" aria-label="下一处改动" title="下一处改动">${icon('chevron')}</button>`:''}
    </div>
   </div>
   <div class="message-change-grid">
    ${messageHistoryField('before:'+revision,'修改前')}
    ${messageHistoryField('after:'+revision,'修改后')}
   </div>`;
  for(const side of ['before','after'])fillMessageHistoryField($('#message-history-text-'+side+'-'+revision),view[side],r.diff.ranges,side);
  moveMessageDifference(r,0);
  watchMessageMarks(r,()=>messageHistoryCurrent(r));
 }else{
  r.panel.innerHTML=messageHistoryField(key,view.title);
  $('.message-history-text',r.panel).textContent=view.content;
 }
 if(focused)(document.getElementById(focused)||tab).focus({preventScroll:true});
}
function selectMessageVersion(r,key){
 if(!r||!messageHistoryCurrent(r)||!r.data)return;
 if(r.key!==key&&r.copy?.status!=='pending')r.copy=null;
 showMessageVersion(r,key,true);updateMessageHistoryCopy(r);
}
function updateMessageHistoryCopy(r){
 const feedback=$('#message-history-feedback'),copy=r.copy;
 const content=copy?.status==='pending'?'正在复制'+copy.label+'…':copy?.message||'';
 if(feedback.textContent!==content)feedback.textContent=content;
 feedback.hidden=!content;feedback.classList.toggle('bad',copy?.status==='error');
 for(const button of $$('[data-message-history-copy]',r.dialog)){
  const key=button.dataset.messageHistoryCopy,label=button.dataset.copyLabel;
  const matching=copy?.key===key&&copy.text===messageHistoryCopyText(r,key),pending=copy?.status==='pending';
  const action=matching?(pending?'复制中':copy.status==='success'?'已复制':copy.status==='error'?'重试':'复制'):'复制';
  $('span',button).textContent=action;
  button.setAttribute('aria-label',(action==='重试'?'重试复制':action)+label+'全文');
  button.setAttribute('aria-disabled',String(pending));button.setAttribute('aria-busy',String(!!(pending&&matching)));
 }
}
async function copyMessageHistory(key){
 const r=messageEditHistory;if(!r||!messageHistoryCurrent(r)||r.copy?.status==='pending')return;
 const text=messageHistoryCopyText(r,key);if(typeof text!=='string')return;
 const button=$('[data-message-history-copy="'+key+'"]',r.panel);if(!button)return;
 const label=(r.view.revision?'第 '+r.key+' 次':'')+button.dataset.copyLabel;
 const copy={key,text,label,status:'pending'};r.copy=copy;
 updateMessageHistoryCopy(r);
 try{await navigator.clipboard.writeText(text);copy.status='success';}
 catch{copy.status='error';}
 if(!messageHistoryCurrent(r)||r.copy!==copy)return;
 if(messageHistoryCopyText(r,key)!==text){
  copy.status='changed';copy.message='内容已更新，请重新复制。';copy.text=null;
 }else copy.message=copy.status==='success'?label+'全文已复制。':'复制未完成，可重试或手动选择全文复制。';
 updateMessageHistoryCopy(r);
}
function syncMessageHistoryContext(){
 const r=messageEditHistory;if(!r||!messageHistoryCurrent(r))return;
 const turn=state.detail.conversation.turns.find(t=>t.number===r.turn);
 const data=r.data,context=$('#message-history-context');
 const count=$('#message-history-count'),parts=[];
 const draft=typeof queueEditDraft==='function'&&queueEditDraft();
 if(data){
  const status=data.current.status;
  const label=!data.execution&&status==='CANCELLED'?'已取消排队，未执行':status==='ERROR'?'处理失败':labels[status]||status;
  parts.push(label,'已修改 '+data.latest_revision+' 次');
 }
 if(draft?.turn===r.turn&&!draft.cleanupOnly)parts.push(draft.needsReview||draft.payload?'另有修改待核对':'不含未保存的修改');
 const text=parts.join(' · ');
 if(context.textContent!==text)context.textContent=text;
 const newEdits=data&&Math.max(turn?.edit_revision||0,data.latest_revision)>data.snapshot_revision;
 const changed=data&&turn?.status&&turn.status!==data.current.status&&turn.edit_revision===data.latest_revision;
 const status=r.loading?(r.loadingMode==='more'?'正在加载更早修改…':data?'正在读取修改记录…':''):
  newEdits?'有新修改，刷新后查看':changed?'状态已变化，请刷新':data?data.total?'已加载 '+data.changes.length+' / '+data.total+' 条':'这条消息没有保存过修改':'';
 if(count.textContent!==status)count.textContent=status;
 count.classList.toggle('message-history-new',!!(newEdits||changed));
}
function showMessageHistoryBody(r){
 const empty=$('#message-history-empty');
 empty.hidden=!!r.data;r.body.hidden=!r.data;
 r.dialog.classList.toggle('history-unavailable',!r.data);
 if(!r.data){
  $('h3',empty).textContent=r.loading?'正在读取修改记录…':'暂时无法查看修改记录';
  $('p',empty).textContent=r.loading?'':'可以重试读取，或关闭窗口返回对话。';
 }
}
function paintMessageHistory(r){
 const {data,loading,error}=r;
 const refresh=$('#message-history-refresh'),more=$('#message-history-more'),restart=$('#message-history-restart');
 const alert=$('#message-history-alert'),retryMore=error&&r.failedMode==='more';
 showMessageHistoryBody(r);
 r.body.setAttribute('aria-busy',String(loading));
 alert.hidden=!error;
 const text=error?error+(data?' 仍显示上次读取的内容。':''):'';
 if(alert.textContent!==text){alert.textContent=text;alert.scrollTop=0;}
 refresh.dataset.messageHistoryRead=error?'retry':'refresh';
 const refreshing=loading&&(r.loadingMode!=='more'||r.retry);
 refresh.textContent=refreshing?'正在读取…':retryMore?'重试加载':error?'重试读取':'刷新记录';
 more.textContent=loading&&r.loadingMode==='more'?'正在加载…':'加载更早修改';
 restart.hidden=!retryMore;
 more.hidden=!data?.next_cursor||!!error||!!(loading&&r.retry);
 for(const control of [refresh,more]){
  control.setAttribute('aria-disabled',String(loading));
  control.setAttribute('aria-busy',String(control===refresh?refreshing:loading&&!refreshing));
 }
 syncMessageHistoryContext();
 updateMessageHistoryCopy(r);
}
function validateMessageHistory(r,data,more){
 const integer=n=>Number.isSafeInteger(n)&&n>=0,text=s=>typeof s==='string'&&s.length<=32000;
 const current=data?.current,execution=data?.execution;
 if(data?.task_id!==r.task||data.turn!==r.turn||!text(data.original_content)||!text(current?.content)||typeof current.status!=='string'||
    !integer(data.snapshot_revision)||!integer(data.latest_revision)||current.revision!==data.latest_revision||data.latest_revision<data.snapshot_revision||
    data.total!==data.snapshot_revision||!Array.isArray(data.changes)||data.changes.length>20||
    !(data.next_cursor===null||typeof data.next_cursor==='string'&&data.next_cursor.length>0&&data.next_cursor.length<=1024)||
    execution!==null&&(!text(execution?.content)||execution.run_id!==r.run))throw Error('返回的修改记录无法核对。');
 const old=r.data;
 if(more&&(data.snapshot_revision!==old.snapshot_revision||data.original_content!==old.original_content||
    data.latest_revision<old.latest_revision||data.next_cursor===old.next_cursor))throw Error('修改记录的查看范围已变化，请从最新记录重读。');
 let revision=data.snapshot_revision-(more?old.changes.length:0);
 let expected=more?old.changes.at(-1)?.before:data.snapshot_revision===data.latest_revision?current.content:null;
 for(const change of data.changes){
  if(!revision||change?.revision!==revision||!text(change.before)||!text(change.after)||!Number.isFinite(change.saved_at)||
     expected!==null&&change.after!==expected)throw Error('修改记录不连续，请重新读取。');
  revision--;
  expected=change.before;
 }
 if(data.next_cursor?(!data.changes.length||!revision):revision||expected!==data.original_content)throw Error('修改记录分页不完整，请重新读取。');
 if(more)return {...data,changes:[...old.changes,...data.changes]};
 if(data.snapshot_revision!==data.latest_revision||old&&data.latest_revision<old.latest_revision)throw Error('修改记录版本已过期，请重新读取。');
 // Immutable edits already read from the same snapshot stay available.
 if(old&&old.original_content===data.original_content&&old.changes.length){
  const overlap=data.changes.findIndex(c=>c.revision===old.snapshot_revision);
  const shared=data.changes.length-overlap;
  if(overlap>=0&&shared<old.changes.length&&data.changes.slice(overlap).every((c,i)=>c.before===old.changes[i].before&&c.after===old.changes[i].after)){
   // An older cursor is bound to its original revision. Only reuse a tail
   // across snapshots if it is complete, so no stale cursor is carried over.
   if(!overlap||!old.next_cursor)return {...data,changes:data.changes.concat(old.changes.slice(shared)),next_cursor:old.next_cursor};
  }
 }
 return data;
}
async function readMessageHistory(mode='refresh',r=messageEditHistory){
 if(!r||!messageHistoryCurrent(r)||r.loading)return;
 r.retry=mode==='retry';
 if(r.retry)mode=r.failedMode||'refresh';
 const more=mode==='more',previous=r.data,restart=mode==='refresh'&&r.failedMode==='more';
 if(more&&(!previous?.next_cursor||r.error&&!r.retry))return;
 const refresh=$('#message-history-refresh'),load=$('#message-history-more');
 if(document.activeElement.id==='message-history-restart')refresh.focus({preventScroll:true});
 r.loading=true;r.loadingMode=mode;r.error=null;
 if(r.copy?.status!=='pending')r.copy=null;
 const initialKey=r.key;
 paintMessageHistory(r);
 try{
  const cursor=more?'?cursor='+encodeURIComponent(previous.next_cursor):'';
  const data=await api('/api/tasks/'+encodeURIComponent(r.task)+'/messages/'+r.turn+'/edits'+cursor,undefined,15000,true,{workspace:r.workspace,payload:undefined});
  if(!messageHistoryCurrent(r))return;
  r.data=validateMessageHistory(r,data,more);r.failedMode=null;
  const active=document.activeElement;
  const fromFooter=active===load||active===refresh&&r.retry;
  const jump=more&&fromFooter||!previous&&active.id==='message-history-dismiss';
  const latest=String(r.data.changes[0]?.revision||'current');
  const reset=!previous||!more&&(restart||previous.snapshot_revision!==r.data.snapshot_revision)&&initialKey===r.key&&active===refresh;
  const target=more&&fromFooter?String(data.changes[0].revision):reset||!messageHistoryVersion(r,r.key)?latest:r.key;
  // Lay out the fields before positioning the selected change.
  showMessageHistoryBody(r);
  updateMessageVersions(r,more,previous);
  showMessageVersion(r,target,jump);
  if(reset&&!jump)r.tabs.scrollTop=0;
  if(!document.activeElement.closest('#message-history-dialog')&&r.dialog.open)refresh.focus({preventScroll:true});
 }catch(error){
  if(!messageHistoryCurrent(r))return;
  r.error=error.name==='TimeoutError'?'读取超时，请重试。':error instanceof TypeError?'无法连接本地服务，请重试。':error.message||'读取未完成。';
  r.failedMode=mode;
  if([401,403,404].includes(error.status)){
   r.error=error.status===404?'找不到这条消息，请返回对话核对。':'当前无法访问这条消息，请核对工作空间和登录状态。';
   if(r.body.contains(document.activeElement))refresh.focus({preventScroll:true});
   r.data=r.view=r.key=r.diff=r.copy=null;r.failedMode='refresh';
   r.resize?.disconnect();
   r.panel.replaceChildren();r.tabs.replaceChildren();r.panel.removeAttribute('aria-labelledby');
  }
  if(document.activeElement===load||!previous&&document.activeElement.id==='message-history-dismiss')refresh.focus({preventScroll:true});
 }finally{
  r.loading=false;
  if(messageHistoryCurrent(r))paintMessageHistory(r);
 }
}
async function openMessageHistory(number,trigger){
 const c=state.detail?.conversation,t=c?.turns.find(t=>t.number===number);
 if(!t?.edit_revision||messageEditHistory&&messageHistoryCurrent(messageEditHistory))return;
 closeMessageHistory();
 const r={task:c.id,turn:number,run:t.run_id,scope:messageHistoryScope(),workspace:state.workspaceId,dialog:messageHistoryDialog(),
  data:null,key:null,loading:false,error:null,failedMode:null,returnTo:typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(trigger):null};
 messageEditHistory=r;mountMessageHistory(r);r.dialog.showModal();return readMessageHistory('refresh',r);
}
document.addEventListener('click',e=>{
 const open=e.target.closest('[data-message-history]');if(open)void openMessageHistory(Number(open.dataset.messageHistory),open);
});
window.addEventListener('pagehide',closeMessageHistory);
window.addEventListener('hashchange',closeMessageHistory);
