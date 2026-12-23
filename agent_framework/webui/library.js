'use strict';
const assetStatuses={DRAFT:'草稿',REVIEW:'待审核',PUBLISHED:'已发布',WITHDRAWN:'已撤回',CANDIDATE:'经验候选',EVALUATED:'已评测'};
const libraryPendingOperations=new Map();
function libraryScope(){return {workspace:state.workspaceId,tenant:state.meta?.tenant,principal:state.meta?.principal};}
function libraryScopeCurrent(scope){return scope.workspace===state.workspaceId&&scope.tenant===state.meta?.tenant&&scope.principal===state.meta?.principal;}
function libraryAssets(){const d=state.library;return d?[...(d.knowledge||[]),...(d.memory?.preferences||[]),...(d.memory?.notes||[]),...(d.experience||[]),...(d.capability_methods||[]),...(d.ontologies||[])]:[];}
function assetVersionNumber(asset){if(Number.isInteger(asset?.version)&&asset.version>0)return asset.version;const value=String(asset?.ref||'').match(/@([1-9][0-9]*)$/);return value&&Number.isSafeInteger(Number(value[1]))?Number(value[1]):null;}
function assetVersionLabel(asset){const version=assetVersionNumber(asset);return version?'资料版本 v'+version:'资料版本未记录';}
function assetSourceVersion(asset){return asset.source_version===undefined||asset.source_version===null||asset.source_version===''?'未标注':String(asset.source_version);}
function assetControlId(ref,part){return 'library-'+part+'-'+Array.from(String(ref),character=>character.codePointAt(0).toString(16)).join('-');}
function assetVersionContent(asset){if(asset.kind==='PREFERENCE'||asset.kind==='ONTOLOGY')return JSON.stringify(asset.content,null,2);return String(asset.kind==='EXPERIENCE'?asset.content.lesson:asset.content.text||'');}
// An SVG label's text node belongs to <text>, not the scrolling container.
// Preserve anchor and focus separately so backward selections stay backward.
const libraryReadingLabels='.mini-heading h3,.asset-preview,.asset-full-title,.asset-reading-body,.ontology-graph svg text';
function captureLibrarySelection(){
 const selection=document.getSelection();
 if(!selection||selection.isCollapsed||$('dialog[open]'))return null;
 const card=selection.anchorNode?.parentElement?.closest('#library-directory .library-asset');
 const key=card?.querySelector('.asset-reading-body')?.dataset.readingKey;
 if(!key||!card.contains(selection.focusNode))return null;
 const labels=$$(libraryReadingLabels,card);
 const point=(node,offset)=>{
  const index=labels.findIndex(el=>el.firstChild===node);
  return index>=0&&node.nodeType===Node.TEXT_NODE?{index,offset,text:node.data}:null;
 };
 const anchor=point(selection.anchorNode,selection.anchorOffset),focus=point(selection.focusNode,selection.focusOffset);
 return anchor&&focus?{id:card.id,key,anchor,focus,text:selection.toString()}:null;
}
function captureLibraryReading(){
 const panes=$$('.asset-reading-body,.ontology-graph[data-reading-key]').filter(e=>e.checkVisibility())
  .map(e=>({id:e.id,key:e.dataset.readingKey,text:e.textContent,top:e.scrollTop,left:e.scrollLeft}));
 return {panes,selection:captureLibrarySelection(),tabsLeft:$('#library-directory .hub-tabs')?.scrollLeft};
}
function restoreLibrarySelection(saved){
 if(!saved||$('dialog[open]'))return;
 const selection=document.getSelection(),card=document.getElementById(saved.id);
 if(!selection?.isCollapsed||card?.querySelector('.asset-reading-body')?.dataset.readingKey!==saved.key)return;
 const labels=$$(libraryReadingLabels,card);
 const resolve=({index,text})=>{
  const el=labels[index],node=el?.firstChild;
  return node?.nodeType===Node.TEXT_NODE&&node.data===text&&el.checkVisibility()?node:null;
 };
 const anchor=resolve(saved.anchor),focus=resolve(saved.focus);
 if(!anchor||!focus)return;
 const top=scrollY;
 selection.setBaseAndExtent(anchor,saved.anchor.offset,focus,saved.focus.offset);
 if(selection.toString()!==saved.text)selection.removeAllRanges();
 window.scrollTo({top,behavior:'instant'});
}
function restoreLibraryReading(saved){
 const tabs=$('#library-directory .hub-tabs'),selected=tabs?.querySelector('[aria-selected=true]');
 if(selected){
  tabs.scrollLeft=saved?.tabsLeft||0;
  const box=tabs.getBoundingClientRect(),active=selected.getBoundingClientRect();
  if(active.right>box.right)tabs.scrollLeft+=active.right-box.right;
  else if(active.left<box.left)tabs.scrollLeft-=box.left-active.left;
 }
 restoreLibrarySelection(saved?.selection);
 for(const item of saved?.panes||[]){
  const element=document.getElementById(item.id);
  if(!element||!element.checkVisibility()||element.dataset.readingKey!==item.key||element.textContent!==item.text)continue;
  element.scrollTop=item.top;element.scrollLeft=item.left;
 }
}
function libraryOperationKey(ref,scope=libraryScope()){return JSON.stringify([scope.tenant,scope.principal,scope.workspace,ref]);}
function libraryOperationContext(button){return {scope:libraryScope(),route:location.hash,routeVersion:state.routeVersion,tab:state.libraryTab,trigger:button?.id};}
function libraryOperationCurrent(context){return libraryScopeCurrent(context.scope)&&state.view==='library'&&location.hash===context.route&&state.routeVersion===context.routeVersion&&state.libraryTab===context.tab;}
// Publishing and activating an ontology change the active version of its siblings.
function libraryMutationKey(button){return libraryOperationKey(button.dataset.ontologyId||button.dataset.ref);}
function syncLibraryOperations(){for(const button of $$('[data-asset-op]')){const busy=libraryPendingOperations.has(libraryMutationKey(button));button.disabled=busy;if(busy)button.setAttribute('aria-busy','true');else button.removeAttribute('aria-busy');}}
function focusLibraryOperation(feedback,context){
 if(state.libraryFeedback!==feedback||!libraryOperationCurrent(context)||$('dialog[open]'))return;const active=document.activeElement;if(active===document.body||active?.id===context.trigger||active?.id==='library-feedback')focusLibraryFeedback();
}
function applyLibraryReceipt(record,op){
 const data=state.library;if(!data)return;const field=record.kind==='PREFERENCE'?data.memory?.preferences:record.kind==='MEMORY'?data.memory?.notes:record.kind==='EXPERIENCE'?data.experience:record.kind==='CAPABILITY'?data.capability_methods:record.kind==='ONTOLOGY'?data.ontologies:data.knowledge;
 const index=field?.findIndex(a=>a.ref===record.ref)??-1;if(index>=0)field[index]={...field[index],...record};
 if(record.kind!=='ONTOLOGY')return;
 // Transition receipts omit the directory's computed fields. Never leave a
 // withdrawn or superseded card active if the following directory GET fails.
 if(op==='withdraw'&&index>=0)field[index].usable=false;
 if(op!=='publish'&&op!=='activate')return;
 for(const item of field||[]){
  if(item.id!==record.id)continue;
  item.active_ref=record.ref;
  item.usable=item.ref===record.ref&&(op==='publish'||record.usable===true);
  if(item.usable)Object.assign(item,{effective:true,sources_current:true,unavailable_reason:''});
  else if(item.ref!==record.ref&&item.status==='PUBLISHED'&&item.effective&&item.sources_current)item.unavailable_reason='此版本未生效。可明确启用此版本。';
 }
}
async function refreshLibraryOperation(feedback,context){
 if(!libraryScopeCurrent(context.scope))return;
 const pending=loadLibrary({interactive:Boolean(currentLibraryRead()?.interactive)}),read=state.libraryRead;
 try{if(await pending)feedback.refreshError='';}
 catch(error){if(!libraryScopeCurrent(context.scope)||state.libraryFeedback!==feedback)return;feedback.refreshError=error.message;const prior=libraryPreviousResult();if(state.libraryRead===read&&prior?.query===read.query&&prior.memory?.cursor===read.memoryCursor)read.error='';}
 finally{if(libraryScopeCurrent(context.scope)&&state.view==='library')render();}
}
async function retryLibraryFeedback(button){
 const feedback=state.libraryFeedback;if(!feedback||feedback.refreshing||!feedback.scope||!libraryScopeCurrent(feedback.scope))return;const context=libraryOperationContext(button);feedback.refreshing=true;render();try{await refreshLibraryOperation(feedback,context);}finally{feedback.refreshing=false;if(libraryScopeCurrent(context.scope)&&state.libraryFeedback===feedback&&state.view==='library'){render();focusLibraryOperation(feedback,context);}}
}
const assetDialogState={initial:'',saving:false,reviewing:false,focus:null,session:0,workspace:null,tenant:null,principal:null,base:null,saveAttempt:null,recovery:null};
function ensureAssetEditorLayout(){
 if($('#asset-editor-panes'))return;
 const form=$('#asset-form'),dialog=$('#asset-dialog'),head=$('.dialog-head',form),body=$('.dialog-body',form),title=$('#asset-title'),heading=document.createElement('div');title.before(heading);heading.append(title);heading.insertAdjacentHTML('beforeend','<span id="asset-editor-status" class="pill" role="status"></span><p id="asset-editor-name" hidden></p>');
 const layout=document.createElement('div');layout.id='asset-editor-layout';
 const content=document.createElement('section'),settings=document.createElement('section');content.id='asset-editor-content';settings.id='asset-editor-settings';
 const source=$('#asset-content'),headingRow=document.createElement('div');
 headingRow.className='asset-content-heading';
 headingRow.append(source.closest('label'));
 headingRow.insertAdjacentHTML('beforeend',`<span id="asset-content-meter" class="field-meter"></span>
  <button type="button" id="asset-content-import" class="text-button" data-import-text="asset-content" aria-haspopup="dialog">${icon('file')}导入文本</button>
  <button type="button" class="text-button" id="asset-focus-writing" aria-controls="asset-editor-settings" aria-expanded="true">${icon('sidebar')}<span>收起设置</span></button>`);
 const focusWriting=headingRow.querySelector('#asset-focus-writing');
 focusWriting.addEventListener('click',()=>{
  const selection=[source.selectionStart,source.selectionEnd,source.selectionDirection],top=source.scrollTop;
  assetDialogState.writing=!assetDialogState.writing;
  assetDialogState.pane='content';
  updateAssetEditorLayout();
  source.setSelectionRange(...selection);
  source.scrollTop=top;
  if(assetDialogState.writing)source.focus({preventScroll:true});
 });
 content.append(headingRow,source,$('#asset-content-help'));
 for(const child of [...body.children])if(!['asset-save-recovery','asset-error'].includes(child.id))settings.append(child);
 layout.append(content,settings);body.prepend(layout);layout.insertAdjacentHTML('beforebegin','<p id="asset-draft-alert" role="alert" hidden></p>');
 body.insertAdjacentHTML('beforebegin','<nav id="asset-editor-panes" role="tablist" aria-label="资料编辑区域"><button id="asset-pane-content" type="button" class="button secondary" role="tab" data-asset-pane="content" aria-controls="asset-editor-content">正文</button><button id="asset-pane-settings" type="button" class="button secondary" role="tab" data-asset-pane="settings" aria-controls="asset-editor-settings">标题与设置</button></nav>');
 form.addEventListener('click',event=>{const tab=event.target.closest('[data-asset-pane]');if(tab)setAssetEditorPane(tab.dataset.assetPane);});
 form.addEventListener('keydown',event=>{if(!event.target.closest('[data-asset-pane]')||event.isComposing||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();setAssetEditorPane(event.key==='Home'?'content':event.key==='End'?'settings':assetDialogState.pane==='content'?'settings':'content');$('#asset-pane-'+assetDialogState.pane).focus({preventScroll:true});});
 let invalidField=null;form.addEventListener('invalid',event=>{if(invalidField)return;invalidField=event.target;revealAssetField(invalidField);queueMicrotask(()=>{const field=invalidField;invalidField=null;revealAssetField(field);focusFormControl(field);});},true);
 for(const type of ['input','change'])form.addEventListener(type,updateAssetEditorLayout);
 if(typeof ResizeObserver==='function'){const observer=new ResizeObserver(()=>{if(dialog.open)updateAssetEditorLayout();});for(const element of [dialog,head,$('.dialog-foot',form)])observer.observe(element);}
 dialog.addEventListener('close',()=>{assetDialogState.writing=false;restoreAssetEntry();});
}
function updateAssetEditorLayout(){
 if(!$('#asset-editor-panes'))return;
 const dialog=$('#asset-dialog'),u=assetDialogState,active=document.activeElement,compact=Math.min(innerWidth-32,1200)<66*(parseFloat(getComputedStyle(document.documentElement).fontSize)||16),source=$('#asset-content'),wasVisible=source.checkVisibility(),reading=wasVisible?[source.selectionStart,source.selectionEnd,source.selectionDirection,source.scrollTop,source.scrollLeft]:null;
 if(compact&&dialog.dataset.compact==='false'){if(active?.closest('#asset-editor-settings'))u.pane='settings';else if(active?.closest('#asset-editor-content'))u.pane='content';}
 $('#asset-compare').hidden=!u.base;$('#asset-compare').disabled=!!(u.saving||u.reviewing);
 dialog.dataset.compact=String(compact);$('#asset-editor-panes').hidden=!compact;
 const toggle=$('#asset-focus-writing');
 if(compact)u.writing=false;
 const writing=!!u.writing;
 dialog.dataset.writing=String(writing);
 toggle.hidden=compact;
 toggle.setAttribute('aria-expanded',String(!writing));
 const label=writing?'展开设置':'收起设置';
 if(toggle.lastElementChild.textContent!==label)toggle.lastElementChild.textContent=label;
 if(compact&&active===toggle)source.focus({preventScroll:true});
 const meter=$('#asset-content-meter'),count=source.value.length+' / '+source.maxLength;
 if(meter.textContent!==count)meter.textContent=count;
 meter.classList.toggle('near-limit',source.value.length>source.maxLength*.9);
 const title=$('#asset-name').value,name=$('#asset-editor-name');name.hidden=!title;if(name.textContent!==title){name.textContent=title;name.title=title;}
 for(const name of ['content','settings']){const panel=$('#asset-editor-'+name),tab=$('#asset-pane-'+name),selected=name===(u.pane||'content');panel.hidden=compact?!selected:writing&&name==='settings';tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;if(compact){panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',tab.id);}else{panel.removeAttribute('role');panel.removeAttribute('aria-labelledby');}}
 if(!compact&&active?.closest('#asset-editor-panes'))(u.pane==='settings'?$('#asset-name'):$('#asset-content')).focus({preventScroll:true});
 const status=u.saving?'正在保存…':u.reviewing?'正在核对…':u.saveAttempt?'保存待核对':assetHasUnsavedChanges()?'有未保存更改':u.base?'基于 v'+u.base.version+' · '+(assetStatuses[u.base.status]||u.base.status):'新资料';if($('#asset-editor-status').textContent!==status)$('#asset-editor-status').textContent=status;
 const alert=$('#asset-draft-alert'),height=dialog.clientHeight-[$('.dialog-head',dialog),$('#asset-editor-panes'),$('.dialog-foot',dialog)].reduce((sum,e)=>sum+(e.hidden?0:e.getBoundingClientRect().height),0)-40-(alert.hidden?0:alert.getBoundingClientRect().height+12);dialog.style.setProperty('--asset-pane-height',Math.max(260,height)+'px');
 if(wasVisible&&!source.checkVisibility())u.reading=reading;else if(!wasVisible&&source.checkVisibility()&&u.reading){source.setSelectionRange(...u.reading.slice(0,3));source.scrollTop=u.reading[3];source.scrollLeft=u.reading[4];}
}
function setAssetEditorPane(pane){
 if(pane==='settings')assetDialogState.writing=false;
 assetDialogState.pane=pane==='settings'?'settings':'content';updateAssetEditorLayout();
}
function revealAssetField(field){
 const panel=field.closest('#asset-editor-content,#asset-editor-settings');if(panel)setAssetEditorPane(panel.id==='asset-editor-content'?'content':'settings');for(let parent=field.parentElement;parent&&parent!==$('#asset-form');parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
}
function captureAssetEntry(){
 const active=document.activeElement,attributes=['data-revise-asset','data-action','data-new-memory','data-new-preference','data-new-capability','data-asset-draft-resume'],attribute=attributes.find(name=>active?.hasAttribute(name));return {scope:libraryScope(),route:location.hash,routeVersion:state.routeVersion,id:active?.id,attribute,value:attribute?active.getAttribute(attribute):null};
}
function restoreAssetEntry(){
 const entry=assetDialogState.entry,active=document.activeElement;if(!entry||!libraryScopeCurrent(entry.scope)||location.hash!==entry.route||state.routeVersion!==entry.routeVersion||$('dialog[open]')||active!==document.body&&!active?.closest('#asset-dialog'))return;
 const target=(entry.id?document.getElementById(entry.id):null)||(entry.attribute?$$('['+entry.attribute+']').find(e=>e.getAttribute(entry.attribute)===entry.value&&e.checkVisibility()):null)||$('#hub-tab-'+state.libraryTab);if(target?.checkVisibility()){target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',behavior:'instant'});}
}
const libraryModules={knowledge:'为 Agent 提供经过审核的事实与依据。',memory:'保留个人偏好与每次任务的可靠事实。',experience:'把任务结果沉淀为可验证、可复用的方法。',capabilities:'沉淀可复用的能力方法，并查看 Agent 的执行契约。',ontology:'以概念、属性与关系组织知识，保留来源并扩展检索。'};
function libraryMemoryState(){const query=state.libraryQuery||'';if(!state.libraryMemory||!libraryScopeCurrent(state.libraryMemory.scope)||state.libraryMemory.query!==query)state.libraryMemory={scope:libraryScope(),query,cursor:null,stack:[]};return state.libraryMemory;}
function currentLibraryRead(){const read=state.libraryRead;return read&&libraryScopeCurrent(read.scope)&&read.query===(state.libraryQuery||'')&&read.memory===state.libraryMemory&&read.memoryCursor===state.libraryMemory?.cursor?read:null;}
function libraryPreviousResult(){const result=state.libraryResult;return result&&state.library&&libraryScopeCurrent(result.scope)?result:null;}
async function loadLibrary({reusePending=false,interactive=false,background=false,signal}={}){
 const active=currentLibraryRead();if(reusePending&&active?.pending&&active.route===state.routeVersion&&active.promise)return active.promise;
 // A timer must not replace a failed search or its previous-result recovery.
 const retrying=active?.interactive&&active.error&&active.route===state.routeVersion;
 // The server may already have committed a write while the view still awaits
 // its receipt. Don't swap the pending control for the next lifecycle action.
 const waitingForReceipt=()=>background&&Array.from(libraryPendingOperations.values()).some(libraryOperationCurrent);
 if(background&&retrying||waitingForReceipt())return false;
 const request=state.libraryRequest=(state.libraryRequest||0)+1,scope=libraryScope(),query=state.libraryQuery||'',memory=libraryMemoryState(),read={request,scope,query,memory,memoryCursor:memory.cursor,interactive:interactive||Boolean(retrying),route:state.routeVersion,pending:true,error:''};
 if(state.libraryResult&&!libraryScopeCurrent(state.libraryResult.scope)){state.library=null;state.libraryResult=null;}
 state.libraryRead=read;
 if(typeof saveLibraryNavigation==='function')saveLibraryNavigation();
 const current=()=>request===state.libraryRequest&&currentLibraryRead()===read;
 const promise=(async()=>{
  try{const data=await api('/api/knowledge-hub?memory_page=1&query='+encodeURIComponent(query)+(memory.cursor?'&memory_cursor='+encodeURIComponent(memory.cursor):''),undefined,15000,true,{workspace:scope.workspace,payload:undefined,signal});if(!current()||signal?.aborted||waitingForReceipt())return false;memory.cursor=data.memory?.episode_page?.cursor??memory.cursor;read.memoryCursor=memory.cursor;state.library=data;state.libraryResult={scope,query,memory:{...memory,stack:[...memory.stack]}};return true;}
  catch(error){if(!current()||signal?.aborted)return false;read.error=error.name==='TimeoutError'?'读取超时，请重新读取。':error instanceof TypeError&&/fetch|network/i.test(error.message)?'连接中断，请检查本地服务后重试。':error.message;throw error;}
  finally{if(current())read.pending=false;}
 })();read.promise=promise;return promise;
}
function librarySearchBusy(){const read=currentLibraryRead();return Boolean(read?.pending&&read.interactive&&(state.librarySearch??state.libraryQuery??'')===read.query);}
function librarySearchInputHint(){return (state.librarySearch??state.libraryQuery??'')!==(state.libraryQuery||'')?'搜索词已更改，点击“搜索”或按 Enter 后更新结果。':'输入关键词后点击“搜索”，或按 Enter。';}
function syncLibrarySearchControls(){
 const button=$('#hub-search-submit'),busy=librarySearchBusy();if(button){button.disabled=busy;button.textContent=busy?'搜索中…':'搜索';button.setAttribute('aria-busy',String(busy));}
 const hint=$('#library-query-hint'),text=librarySearchInputHint();if(hint&&hint.textContent!==text)hint.textContent=text;
}
async function requestLibrarySearch(query,{clearStatus=false,focus=false,replaceInput=true,preservePage=false}={}){
 const read=currentLibraryRead();if(read?.pending&&read.interactive&&read.query===query){if(replaceInput)state.librarySearch=query;if(clearStatus)state.libraryStatus='';if(state.view==='library'){render();if(focus&&!$$('dialog[open]').length)$('#hub-query')?.focus({preventScroll:true});}return false;}
 const scope=libraryScope(),route=location.hash,routeVersion=state.routeVersion;
 state.libraryQuery=query;if(!preservePage)state.libraryMemory=null;if(replaceInput)state.librarySearch=query;if(clearStatus)state.libraryStatus='';
 const pending=loadLibrary({interactive:true}),request=state.libraryRequest;
 const current=()=>libraryScopeCurrent(scope)&&state.view==='library'&&location.hash===route&&state.routeVersion===routeVersion&&request===state.libraryRequest;
 state.fingerprint='';if(current()){render();if(focus&&!$$('dialog[open]').length)$('#hub-query')?.focus({preventScroll:true});}
 try{const applied=await pending;if(applied&&current())render();return applied;}
 catch(error){if(current()){state.fingerprint='';render();}return false;}
}
function restoreLibrarySearch(){
 const result=libraryPreviousResult();if(!result)return;
 state.libraryRequest=(state.libraryRequest||0)+1;state.libraryRead=null;state.libraryQuery=result.query;state.librarySearch=result.query;state.libraryMemory=result.memory?{...result.memory,stack:[...result.memory.stack]}:null;state.fingerprint='';
 if(state.view==='library'){render();if(!$$('dialog[open]').length)$('#hub-query')?.focus({preventScroll:true});}
}
async function requestLibraryMemoryPage(direction){
 const read=currentLibraryRead();if((read?.pending&&read.interactive)||!['next','previous','latest'].includes(direction))return false;
 const memory=libraryMemoryState(),page=state.library?.memory?.episode_page;
 if(direction==='next'){if(!page?.has_more||!page.next_cursor)return false;memory.stack.push(memory.cursor);memory.cursor=page.next_cursor;}
 else if(direction==='previous'){if(!memory.stack.length)return false;memory.cursor=memory.stack.pop();}
 else{memory.cursor=null;memory.stack=[];}
 const pending=requestLibrarySearch(state.libraryQuery||'',{preservePage:true,replaceInput:false}),request=state.libraryRequest,route=location.hash,routeVersion=state.routeVersion;
 if(state.view==='library'&&!$$('dialog[open]').length)$('#hub-panel')?.focus({preventScroll:true});
 const applied=await pending;
 if(applied&&request===state.libraryRequest&&state.view==='library'&&state.libraryTab==='memory'&&location.hash===route&&state.routeVersion===routeVersion&&document.activeElement?.id==='hub-panel'&&!$$('dialog[open]').length){$('#library-memory-heading')?.focus({preventScroll:true});$('#library-memory-heading')?.scrollIntoView({block:'start',behavior:'instant'});}
 return applied;
}
function librarySearchResults(d,tab){
 const read=currentLibraryRead(),query=read?.query||'',previous=libraryPreviousResult();
 const cached=previous&&previous.query===read?.query&&previous.memory?.cursor===read?.memoryCursor;
 if((read?.pending&&(read.interactive||!cached))||read?.error)return `<section class="panel library-search-state" role="status"><h2>${read.pending?(query?'正在搜索':'正在读取资料'):(query?'搜索未完成':'资料读取失败')}</h2><p>${query?'本次关键词：'+esc(query):'当前范围：当前空间的全部资料。'}</p><p>${read.pending?'结果准备好后会显示在这里。':esc(read.error)}</p><p id="library-query-hint" class="field-help">${librarySearchInputHint()}</p><div class="library-search-actions">${read.error?'<button type="button" class="button primary" id="library-search-retry" data-library-search-retry>重试本次读取</button>':''}${read.error&&state.libraryMemory?.cursor?'<button type="button" class="button secondary" data-library-memory-page="latest">从最新记录开始</button>':''}${previous?'<button type="button" class="button secondary" id="library-search-restore" data-library-search-restore>返回上次结果</button>':''}</div></section>`;
 const applied=previous?.query??state.libraryQuery??'';
 const status=assetStatuses[state.libraryStatus],scope=status&&(tab==='memory'?'状态仅筛选工作记忆与私有偏好；情节记忆仍按关键词查找。':tab==='capabilities'?'状态仅筛选能力方法；能力契约与领域内置方法仍按关键词查找。':'');
 const summary=applied?'当前结果对应关键词“'+esc(applied)+'”'+(status?' · 状态：'+esc(status):''):status?'当前显示'+esc(status)+'资料':'当前显示全部资料';
 return `<div class="resource-results" role="status"><span class="resource-result-summary">${read?.pending?'正在同步，先显示上次已读取的结果。 ':''}${summary}${scope?`<small class="resource-filter-scope">${scope}</small>`:''}</span><span id="library-query-hint">${librarySearchInputHint()}</span></div>${hubContent(d,tab)}`;
}
function libraryFolio(){
 return `<svg class="library-folio" viewBox="0 0 306 166" fill="none" aria-hidden="true" focusable="false">
  <g stroke="var(--feature-line)" stroke-width="1.5">
   <path d="m23 107 125-58 134 54-130 59Z" stroke-dasharray="3 5"/>
   <path d="m15 119 41 18 35-15m140 7 36 15 26-14"/>
   <circle cx="15" cy="119" r="3" fill="var(--surface)"/><circle cx="293" cy="130" r="3" fill="var(--surface)"/>
  </g>
  <g stroke-linejoin="round" stroke-linecap="round">
   <path d="m43 113 78-29 134 27-86 43-83-10Z" fill="var(--feature-line)" opacity=".65"/>
   <path d="M40 108 57 39l92 33 88-33 23 70q2 5-2 7l-94 30q-12 6-27 0l-95-28q-5-2-2-10Z" fill="#12624e"/>
   <path d="m39 110 17-77 95 29 87-30 22 77-99 32q-10 3-23-1Z" fill="#27ae87"/>
   <path d="M151 136 48 106l17-67 87 20 81-17 19 63Z" fill="#86c3b5"/>
   <path d="M151 132Q105 111 51 101l16-72q53 7 84 30 42-27 81-29l16 71q-56 10-97 31Z" fill="#e3f3ee" stroke="#99cabe" stroke-width="1.5"/>
   <path d="M151 127Q115 102 54 94l17-73q52 3 80 31 42-29 78-30l15 72q-54 8-93 33Z" fill="#fbfefc" stroke="#a6ccc0" stroke-width="1.5"/>
   <path d="M151 52v75" stroke="#b2d4ca" stroke-width="2"/>
   <path d="M86 39q32 5 50 20" stroke="#41ad90" stroke-width="5"/>
   <path d="M84 53q32 5 51 18M81 65q34 5 53 17m-55-6q18 3 29 7m60-18q18-12 46-18m-45 31q19-12 48-19m-47 31q16-10 30-13" stroke="#9cbdb8" stroke-width="3.5"/>
   <path d="M105 91q12 3 22 8l-4 42-10-13-12 7Z" fill="#e7a453"/>
   <path d="M105 91q12 3 22 8l-2 17-22-10Z" fill="#ffcc7f"/>
   <g transform="translate(231 33)">
    <circle r="24" fill="var(--surface)" stroke="var(--feature-line)" stroke-width="1.5"/>
    <circle r="19" fill="var(--blue-soft)"/>
    <path d="m-9 0 6 6L9-6" stroke="var(--blue)" stroke-width="3.5"/>
   </g>
   <path d="M46 10v15M39 18h14m217 43v14m-7-7h14M21 77v9m-4-5h8" stroke="var(--illustration)" stroke-width="2"/>
  </g>
 </svg>`;
}
function resourceEmpty(title,description,action=''){
 const first=(state.libraryTab||'knowledge')==='knowledge'&&!state.libraryQuery&&!state.libraryStatus;
 if(first)return `<div class="resource-empty library-start">${libraryFolio()}<div><h3>${esc(title)}</h3><p>${esc(description)}</p>${action}</div></div>`;
 return `<div class="resource-empty">${emptyIllustration(state.libraryQuery||state.libraryStatus?'search':'file')}<h3>${esc(title)}</h3><p>${esc(description)}</p>${action}</div>`;
}
function libraryClearFilterButton(section,toolbar=false){return `<button id="library-clear-${esc(section)}" type="button" class="${toolbar?'text-button':'button secondary'}" data-hub-clear>清除筛选</button>`;}
function libraryPrimaryAction(tab){
 if(tab==='memory')return `<details class="resource-create-menu"><summary class="button primary">添加记忆</summary><div><button type="button" class="button secondary" data-new-memory>工作记忆</button><button type="button" class="button secondary" data-new-preference>私有偏好</button></div></details>`;
 if(tab==='experience')return '<a class="button primary" href="#/runs">从运行复盘创建</a>';
 if(tab==='capabilities')return `<button class="button primary" data-new-capability>${icon('plus')}添加能力方法</button>`;
 if(tab==='ontology')return `<button class="button primary" id="library-new-ontology" data-new-ontology>${icon('plus')}生成本体</button>`;
 return `<button class="button primary" data-action="new-asset">${icon('plus')}新增知识</button>`;
}
// The hub returns totals for the whole visible catalog, even while the
// results below it are filtered or paginated. Always chart that same scope.
function libraryDistribution(tabs,tab){
 const tones={knowledge:'blue',memory:'progress',experience:'amber',capabilities:'violet',ontology:'cyan'};
 const glyphs={knowledge:'book',memory:'clock',experience:'bookmark',capabilities:'layers',ontology:'flow'};
 const total=tabs.reduce((n,[,,count])=>n+count,0);
 const share=count=>total>0?100*count/total:0;
 let offset=0;
 const segments=tabs.map(([id,,count])=>{
  if(!count)return '';
  const length=share(count),start=offset;
  offset+=length;
  return `<circle cx="50" cy="50" r="43" pathLength="100" stroke="var(--${tones[id]})" stroke-dasharray="${length} 100" stroke-dashoffset="${-start}"/>`;
 }).join('');
 return `<div class="library-distribution">
  <div class="library-total">
   <svg viewBox="0 0 100 100" fill="none" stroke-width="10" aria-hidden="true" focusable="false">
    <circle cx="50" cy="50" r="43" stroke="var(--border)"/>${segments}
   </svg>
   <span>目录总量</span><strong>${total}</strong>
  </div>
  <div class="hub-tabs" role="tablist" aria-label="知识库模块" aria-describedby="library-distribution-scope">
   ${tabs.map(([id,name,count])=>`<button id="hub-tab-${id}" class="button" role="tab" tabindex="${tab===id?'0':'-1'}" aria-selected="${tab===id}" aria-controls="hub-panel" data-hub-tab="${id}">
    <span>${icon(glyphs[id])}${name}</span><small aria-label="${count} 项">${count}</small>
    <svg class="library-share" aria-hidden="true" viewBox="0 0 100 6" preserveAspectRatio="none"><rect width="100" height="6" fill="var(--border)"/><rect width="${share(count)}" height="6" fill="var(--${tones[id]})"/></svg>
   </button>`).join('')}
  </div>
  <span class="sr-only" id="library-distribution-scope">当前空间内可见的全部条目，含资料的不同版本，不受搜索和状态筛选影响。</span>
 </div>`;
}
function libraryPage(){
 const d=state.library;
 if(!d){
  const read=currentLibraryRead();
  if(read&&(read.pending||read.error))return `<div id="library-directory" class="library-page"><div class="page-head"><div><h1>知识库</h1><p>${esc(libraryModules[state.libraryTab||'knowledge'])}</p></div></div>${typeof libraryNavigationFeedback==='function'?libraryNavigationFeedback():''}<div id="hub-panel" tabindex="-1" aria-busy="${read.pending}">${librarySearchResults(null,state.libraryTab||'knowledge')}</div></div>`;
  return '<div class="loading" role="status">正在加载知识库…</div>';
 }

 const tab=state.libraryTab||'knowledge',counts=d.counts,tabs=[['knowledge','知识',counts.knowledge],['memory','记忆',counts.preferences+counts.episodes+(counts.notes||0)],['experience','经验',counts.experience],['capabilities','能力',counts.capabilities+(counts.capability_methods||0)],['ontology','业务本体',counts.ontologies||0]];
 const statusOptions=Object.entries(assetStatuses).filter(([id])=>(tab==='experience'?['CANDIDATE','EVALUATED','PUBLISHED','WITHDRAWN']:['DRAFT','REVIEW','PUBLISHED','WITHDRAWN']).includes(id));if(state.libraryStatus&&!statusOptions.some(([id])=>id===state.libraryStatus))state.libraryStatus='';const filtered=Boolean(state.librarySearch||state.libraryQuery||state.libraryStatus),canFilter=true;
 if(typeof saveLibraryNavigation==='function')saveLibraryNavigation();
 return `<div id="library-directory" class="library-page"><div class="page-head"><div><p class="eyebrow">CONTEXT LIBRARY</p><h1>知识库</h1><p>${esc(libraryModules[tab])}<span class="library-permission-note">${icon('shield')}知识与经验提供指导，业务动作仍需独立授权。</span></p></div>${libraryPrimaryAction(tab)}</div>${typeof assetDraftNotice==='function'?assetDraftNotice():''}${libraryFeedback()}${typeof libraryNavigationFeedback==='function'?libraryNavigationFeedback():''}${typeof learningRequestNotice==='function'?learningRequestNotice():''}${typeof ontologySaveNotice==='function'?ontologySaveNotice():''}${libraryDistribution(tabs,tab)}<form id="hub-search-form" class="hub-search resource-toolbar" role="search" aria-label="检索当前空间知识库"><div class="resource-search">${icon('search')}<label for="hub-query" class="sr-only">检索知识库</label><input id="hub-query" type="search" value="${esc(state.librarySearch??state.libraryQuery??'')}" maxlength="2000" placeholder="搜索标题、正文或能力"></div><button id="hub-search-submit" class="button secondary" type="submit" ${librarySearchBusy()?'disabled aria-busy="true"':''}>${librarySearchBusy()?'搜索中…':'搜索'}</button>${canFilter?`<label class="library-status-field" for="hub-status"><span>资料状态</span><select id="hub-status" aria-label="按资料状态筛选"><option value="">全部状态</option>${statusOptions.map(([id,name])=>`<option value="${id}" ${state.libraryStatus===id?'selected':''}>${name}</option>`).join('')}</select></label>`:''}${filtered?libraryClearFilterButton('toolbar',true):''}</form>${!currentLibraryRead()?.pending&&!currentLibraryRead()?.error&&state.libraryQuery&&d.ontology_matches?.length?`<p class="field-help ontology-search-note">已通过本体关联 ${d.ontology_matches.length} 个概念，检索包含其当前有效来源。</p>`:''}<div id="hub-panel" role="tabpanel" aria-labelledby="hub-tab-${tab}" tabindex="0" aria-busy="${Boolean(currentLibraryRead()?.pending)}">${librarySearchResults(d,tab)}</div></div>`;
}
function libraryEpisodeSection(d){
 const items=d.memory.episodes,page=d.memory.episode_page,memory=libraryMemoryState();
 const range=page?(items.length?'第 '+(page.offset+1)+'–'+(page.offset+items.length)+' 条 / '+page.filtered_total+' 条':'共 '+page.filtered_total+' 条'):'共 '+items.length+' 条';
 const pager=page?`<nav class="library-memory-nav" aria-label="情节记忆分页"><p role="status">${range}${state.libraryQuery?' · 按摘要匹配':''}</p><div class="library-search-actions"><button id="library-memory-previous" type="button" class="button secondary" data-library-memory-page="previous" ${memory.stack.length?'':'disabled'}>上一页</button><button id="library-memory-next" type="button" class="button secondary" data-library-memory-page="next" ${page.has_more?'':'disabled'}>下一页</button>${page.offset>0||page.newer_count?'<button id="library-memory-latest" type="button" class="text-button" data-library-memory-page="latest">从最新记录开始</button>':''}</div></nav>`:'';
 return `<section class="panel registry-skill library-episodes"><div class="panel-heading"><h2 id="library-memory-heading" tabindex="-1">情节记忆 <span class="section-count">${page?.filtered_total??items.length}</span></h2><small>任务结束后自动归档事实</small></div><p class="field-help">按归档顺序从新到旧浏览，仅本人可见；资料状态筛选不影响这些任务事实。</p>${page?.newer_count?`<p class="library-memory-update" role="status">有 ${page.newer_count} 条新归档记忆。当前浏览位置已保留，可从最新记录开始查看。</p>`:''}${pager}${items.map(e=>`<details class="evidence-card" data-key="episode-${esc(e.run_id)}"><summary>${esc(e.summary)}</summary><p><span class="pill">${esc(typeof labels!=='undefined'?(labels[e.outcome]||e.outcome):e.outcome)}</span> <span class="mono">${esc(e.domain_pack_ref)}</span></p><a class="button secondary" href="#/workbench/${encodeURIComponent(e.run_id)}">查看原始任务与证据</a><details class="technical-details"><summary>原始记忆记录</summary><pre>${json(e)}</pre></details></details>`).join('')||resourceEmpty(state.libraryQuery?'没有匹配的情节记忆':'尚无情节记忆',state.libraryQuery?'清除关键词，查看当前空间的任务记忆。':'任务完成后，系统会保留结果、领域与证据，便于后续追溯。',state.libraryQuery?libraryClearFilterButton('episodes'):'<a class="button secondary" href="#/workbench">前往任务工作台</a>')}</section>`;
}
function hubContent(d,tab){
 if(tab==='ontology')return ontologyLibraryPage(d);
 const multiple=new Set(libraryAssets().filter(a=>assetVersionNumber(a)>1).map(a=>a.id));
 const renderRow=a=>assetRow(a,multiple.has(a.id));
 const filter=items=>items.filter(a=>!state.libraryStatus||a.status===state.libraryStatus),noMatch=state.libraryQuery||state.libraryStatus;
 if(tab==='knowledge')return `<section class="panel"><div class="panel-heading"><h2>知识资料 <span class="section-count">${filter(d.knowledge).length}</span></h2><small>编辑生成新版本，保留已发布内容</small></div>${filter(d.knowledge).map(renderRow).join('')||resourceEmpty(noMatch?'没有匹配的知识':'还没有知识资料',noMatch?'试试其他关键词，或清除筛选查看全部资料。':'添加业务规范、操作说明或参考资料，审核发布后即可供 Agent 检索。',noMatch?libraryClearFilterButton('knowledge'):'<button class="button secondary" data-action="new-asset">新增第一份资料</button>')}</section>`;
 if(tab==='memory')return `<section class="panel"><div class="panel-heading"><h2>工作记忆 <span class="section-count">${filter(d.memory.notes||[]).length}</span></h2><button class="button secondary" data-new-memory>添加记忆</button></div><p class="field-help">复盘沉淀的工作记忆仅本人可见，经审核发布后可供后续任务参考。</p>${filter(d.memory.notes||[]).map(renderRow).join('')||resourceEmpty(noMatch?'没有匹配的工作记忆':'还没有工作记忆',noMatch?'调整关键词或清除筛选，查看当前空间的工作记忆。':'可从运行记录发起复盘，或手动添加。',noMatch?libraryClearFilterButton('memory'):'<a class="button secondary" href="#/runs">前往运行记录</a>')}</section><section class="panel"><div class="panel-heading"><div><h2>私有偏好 <span class="section-count">${filter(d.memory.preferences).length}</span></h2><p class="field-help">仅 ${esc(d.identity.principal)} 可见，例如语言、报告风格和标题前缀。</p></div><button class="button secondary" data-new-preference>${icon('plus')}添加偏好</button></div>${filter(d.memory.preferences).map(assetRow).join('')||resourceEmpty(noMatch?'没有匹配的偏好':'让 Agent 了解你的偏好',noMatch?'调整关键词或状态筛选后重试。':'保存常用语言和输出习惯，后续任务会在适用范围内参考。',noMatch?libraryClearFilterButton('preferences'):'<button class="button secondary" data-new-preference>添加第一个偏好</button>')}</section>${libraryEpisodeSection(d)}`;
 if(tab==='experience')return `<section class="panel"><div class="panel-heading"><h2>经验与评测 <span class="section-count">${filter(d.experience).length}</span></h2></div><p class="hub-note">任务结果生成经验候选，通过隔离回放与反例评测，再审核发布。Agent 只会使用已发布经验。</p>${filter(d.experience).map(renderRow).join('')||resourceEmpty(noMatch?'没有匹配的经验':'等待第一条经验',noMatch?'调整关键词或清除筛选，查看已有经验。':'任务结束后生成候选。你可以先评测，再决定是否发布供后续任务使用。',noMatch?libraryClearFilterButton('experience'):'<a class="button secondary" href="#/workbench">前往任务工作台</a>')}</section>`;
 return `<section class="panel"><div class="panel-heading"><h2>能力方法 <span class="section-count">${filter(d.capability_methods||[]).length}</span></h2><button class="button secondary" data-new-capability>添加能力方法</button></div><p class="field-help">复盘产生的方法需审阅发布。它们是操作指导，不会注册工具或扩大权限；已发布方法可导出为标准 Skill，再到 Skills 管理中导入。</p>${filter(d.capability_methods||[]).map(renderRow).join('')||resourceEmpty(noMatch?'没有匹配的能力方法':'还没有能力方法',noMatch?'调整关键词或清除筛选，查看当前空间的能力方法。':'从运行复盘提取输入、步骤、输出与验收方式。',noMatch?libraryClearFilterButton('methods'):'<a class="button secondary" href="#/runs">前往运行记录</a>')}</section><section class="panel"><div class="panel-heading"><h2>能力契约 <span class="section-count">${d.capabilities.length}</span></h2><a class="button secondary" href="#/agents">配置 Agent</a></div><p class="hub-note">能力来自受信目录，经统一网关执行。每个动作都有输入范围、幂等策略和验收要求。</p>${d.capabilities.map(c=>`<article class="library-asset"><div class="mini-heading"><h3 class="mono">${esc(c.ref)}</h3><span class="pill ${c.effect==='READ'?'good':'warn'}">${c.effect==='READ'?'读取':c.effect==='WRITE'?'写入':esc(c.effect)} · ${esc(c.phase)}</span></div><dl class="asset-meta"><div><dt>执行适配器</dt><dd class="mono">${esc(c.adapter_ref)}</dd></div><div><dt>幂等策略</dt><dd>${esc(c.idempotency)}</dd></div></dl><p class="field-help">已绑定 Agent：${c.agents.map(a=>esc(a.name)+' v'+a.revision).join('、')||'尚未绑定'}</p><details class="technical-details" data-key="cap-${esc(c.ref)}"><summary>查看输入、核对与验收契约</summary><pre>${json(c)}</pre></details></article>`).join('')||resourceEmpty('没有匹配的能力','尝试其他关键词查看受信能力目录。',libraryClearFilterButton('contracts'))}</section><section class="panel registry-skill"><div class="panel-heading"><div><h2>领域内置方法</h2><p class="field-help">随领域提供的执行方法；可复用标准包在 Skills 中独立管理。</p></div><a class="button secondary" href="#/skills">管理 Skills</a></div>${d.skills.map(s=>`<details class="evidence-card" data-key="library-skill-${esc(s.ref)}"><summary>${esc(s.ref)}</summary><pre>${json(s)}</pre></details>`).join('')||resourceEmpty('尚无匹配方法','调整搜索条件查看领域方法。')}</section>`;
}
function assetLifecycle(a){
 if(a.status==='WITHDRAWN')return '<p class="asset-lifecycle withdrawn">已撤回 · 历史版本和审计继续保留</p>';
 const exp=a.kind==='EXPERIENCE',steps=exp?[['CANDIDATE','候选'],['EVALUATED','已评测'],['PUBLISHED','已发布']]:[['DRAFT','草稿'],['REVIEW','待审核'],['PUBLISHED','已发布']],index=Math.max(0,steps.findIndex(([status])=>status===a.status));
 return `<ol class="asset-lifecycle" aria-label="资源生命周期">${steps.map(([status,label],i)=>`<li class="${i<index?'done':i===index?'current':''}">${i<index?icon('check'):'<span class="lifecycle-dot"></span>'}${label}</li>`).join('')}</ol>`;
}
function assetRow(a,canCompare=false){
 const exp=a.kind==='EXPERIENCE',evaluation=a.latest_evaluation,content=String(exp?a.content.lesson:a.kind==='PREFERENCE'?JSON.stringify(a.content,null,2):a.content.text||''),preview=content.replace(/\s+/g,' ').trim(),primary=[],secondary=[],pending=libraryPendingOperations.has(libraryOperationKey(a.ref))?' disabled aria-busy="true"':'';
 if(a.provenance?.run_id)secondary.push(`<a class="button secondary" href="#/runs/${esc(a.provenance.run_id)}">查看原始运行</a>`);
 if(a.kind==='CAPABILITY'&&a.status==='PUBLISHED')secondary.push(`<a class="button secondary" href="/api/capability-methods/${encodeURIComponent(a.ref)}/skill?${downloadScope()}" download>导出标准 Skill</a>`,'<a class="button secondary" href="#/skills">管理 Skills</a>');
 if(!exp&&canCompare)primary.push(`<button class="button secondary" type="button" id="${assetControlId(a.ref,'compare')}" data-asset-compare="${esc(a.ref)}" aria-label="对比 ${esc(a.title)} v${assetVersionNumber(a)} 与其他版本">版本对比</button>`);
 if(!exp)secondary.push(`<button class="button secondary" id="${assetControlId(a.ref,'history')}" data-asset-history="${esc(a.ref)}" aria-label="查看 ${esc(a.title)} 的版本与审计">版本与审计</button>`);
 if(!exp&&a.owner===state.library.identity.principal)secondary.push(`<button class="button secondary" id="${assetControlId(a.ref,'edit')}" data-revise-asset="${esc(a.ref)}" aria-label="将 ${esc(a.title)} 编辑为新版本">编辑新版本</button>`);
 if(a.status==='DRAFT')primary.push(`<button class="button primary" id="${assetControlId(a.ref,'review')}" data-asset-op="review"${pending} data-ref="${esc(a.ref)}">提交审核</button>`);
 if(a.status==='REVIEW')primary.push(`<button class="button primary" id="${assetControlId(a.ref,'publish')}" data-asset-op="publish"${pending} data-ref="${esc(a.ref)}">发布资料</button>`);
 if(exp&&['CANDIDATE','EVALUATED'].includes(a.status)&&!(a.status==='EVALUATED'&&evaluation?.passed))primary.push(`<button class="button primary" id="${assetControlId(a.ref,'evaluate')}" data-asset-op="evaluate"${pending} data-ref="${esc(a.ref)}">离线评测</button>`);
 if(exp&&evaluation)secondary.push(`<button class="button secondary" id="${assetControlId(a.ref,'evaluation')}" data-experience-evaluation="${esc(a.ref)}">查看评测记录</button>`);
 if(exp&&a.status==='EVALUATED'&&evaluation?.passed)primary.push(`<button class="button primary" id="${assetControlId(a.ref,'publish-experience')}" data-asset-op="publish-experience"${pending} data-ref="${esc(a.ref)}" data-evaluation="${esc(evaluation.id)}">审核并发布</button>`);
 if(['PUBLISHED','WITHDRAWN'].includes(a.status))secondary.push(`<button type="button" class="button secondary" id="${assetControlId(a.ref,'usage')}" data-asset-usage="${esc(a.ref)}" aria-haspopup="dialog" aria-label="查看使用位置 · ${esc(a.title)} v${assetVersionNumber(a)}">查看使用位置</button>`);
 if(['PUBLISHED','REVIEW','EVALUATED','CANDIDATE'].includes(a.status))secondary.push(`<button class="text-button danger-text" id="${assetControlId(a.ref,'withdraw')}" data-asset-op="withdraw"${pending} data-ref="${esc(a.ref)}" aria-label="撤回 ${esc(a.title)}">撤回</button>`);
 return `<article id="library-asset-${esc(a.ref)}" tabindex="-1" aria-labelledby="${assetControlId(a.ref,'title')}" class="library-asset asset-version-card ${state.libraryFeedback?.ref===a.ref?'resource-highlight':''}">
  <div class="mini-heading"><div><h3 id="${assetControlId(a.ref,'title')}">${esc(a.title)}</h3><div class="asset-subtitle"><span>${icon(a.visibility==='PRIVATE'?'shield':'workspace')}${a.visibility==='PRIVATE'?'仅本人':'空间共享'}</span><span>${esc(assetVersionLabel(a))}</span><span>有效至 ${time(a.effective_until,true)}</span>${evaluation?`<span class="${evaluation.passed?'good-text':'warn-text'}">最近评测${evaluation.passed?'通过':'未通过'}</span>`:''}</div></div><span class="pill ${a.status==='PUBLISHED'?'good':a.status==='REVIEW'||a.status==='CANDIDATE'?'warn':''}">${esc(assetStatuses[a.status]||a.status)}</span></div>
  <p class="asset-preview ${a.kind==='PREFERENCE'?'mono':''}">${esc(preview)}</p>
  <details class="asset-full-content" data-key="asset-content-${esc(a.ref)}"><summary id="${assetControlId(a.ref,'content')}">标题与完整${exp?'经验':'正文'}</summary><p class="asset-full-title">${esc(a.title)}</p><div id="${assetControlId(a.ref,'body')}" class="asset-reading-body ${a.kind==='PREFERENCE'?'mono':''}" tabindex="0" role="region" aria-label="${esc(a.title)} · ${esc(assetVersionLabel(a))}正文" data-reading-key="${esc(JSON.stringify([libraryScope(),a.ref]))}">${esc(content)}</div></details>
  <div class="asset-card-footer">
    <details class="technical-details asset-details" data-key="asset-${esc(a.ref)}"><summary id="${assetControlId(a.ref,'details')}">来源、适用范围与版本信息</summary><dl class="asset-meta">${fact('来源',a.source_uri,true)}${fact('适用范围',a.visibility==='PRIVATE'?'仅本人':'当前工作空间共享')}${fact('资料版本',assetVersionNumber(a)?'v'+assetVersionNumber(a):'未记录')}${fact('来源版本',assetSourceVersion(a))}${fact('生效时间',time(a.effective_at,true))}${fact('有效至',time(a.effective_until,true))}</dl>${assetLifecycle(a)}<details class="technical-details" data-key="asset-record-${esc(a.ref)}"><summary id="${assetControlId(a.ref,'record')}">原始资料记录</summary><pre>${json(a)}</pre></details></details>
    <div class="agent-card-actions">${primary.join('')}${secondary.length?`<details class="resource-actions-more" data-key="asset-actions-${esc(a.ref)}"><summary id="${assetControlId(a.ref,'actions')}" class="text-button">更多操作</summary><div class="resource-actions-body">${secondary.join('')}</div></details>`:''}</div>
  </div>
 </article>`;
}
async function mutateLibraryAsset(button){
 const context=libraryOperationContext(button),scope=context.scope,op=button.dataset.assetOp,ref=button.dataset.ref,key=libraryMutationKey(button);
 if(libraryPendingOperations.has(key)){toast('这份资料正在更新，请稍候。');return;}libraryPendingOperations.set(key,context);const asset=libraryAssets().find(a=>a.ref===ref);let feedback=null;syncLibraryOperations();
 try{
  let packet;const write=(path,data,timeout=15000)=>api(path,data,timeout,true,{workspace:scope.workspace,payload:JSON.stringify(data)});
  if(op==='evaluate')packet=await write('/api/experiences/'+encodeURIComponent(ref)+'/evaluate',{},120000);
  else if(op==='publish-experience')packet=await write('/api/experiences/'+encodeURIComponent(ref)+'/publish',{evaluation_id:button.dataset.evaluation});
  else if(op==='activate'){
   if(asset?.kind!=='ONTOLOGY'||asset.active_ref===ref)throw Error('请刷新本体列表，核对当前生效的版本。');
   packet=await write('/api/ontologies/'+encodeURIComponent(ref)+'/activate',{expected_active_ref:asset.active_ref});
  }
  else packet=await write('/api/knowledge/assets/'+encodeURIComponent(ref)+'/'+op,{});
  if(!libraryScopeCurrent(scope))return;
  const accepted=op==='evaluate'&&asset&&packet?.ref===ref?{...asset,status:'EVALUATED',latest_evaluation:packet}:packet?.ref===ref?packet:null;
  if(!accepted||op==='activate'&&accepted.active_ref!==ref)throw Error('返回的资料版本与本次操作不符，请重新读取目录核对。');applyLibraryReceipt(accepted,op);
  feedback=state.libraryFeedback={workspace:scope.workspace,scope,ref,title:accepted.title,version:assetVersionNumber(accepted),kind:accepted.kind,status:accepted.status,operation:op,refreshError:''};state.fingerprint='';
  if(state.view==='library')render();await refreshLibraryOperation(feedback,context);
 }catch(error){if(libraryScopeCurrent(scope))toast(error.message);}
 finally{libraryPendingOperations.delete(key);if(libraryScopeCurrent(scope)){syncLibraryOperations();if(feedback)focusLibraryOperation(feedback,context);}}
}
function contextSources(d){const manifests=d.context_manifests||[];return `<div class="mini-heading"><h3>上下文来源</h3><small>${manifests.length} 份来源清单</small></div>${manifests.map(m=>`<details class="evidence-card" data-key="${esc(m.id)}"><summary>${esc(m.phase)} · ${m.selected.length} 项资料</summary><p class="field-help mono">${esc(m.id)}</p><pre>${json(m)}</pre></details>`).join('')||'<p class="muted">此任务保留历史上下文，未生成新的来源清单。</p>'}`;}
function configureAssetContent(kind){const preference=kind==='PREFERENCE',privateOnly=['PREFERENCE','MEMORY'].includes(kind);if(!$('#asset-form').dataset.ref){const titles={KNOWLEDGE:'新增知识资料',PREFERENCE:'添加私有偏好',MEMORY:'添加工作记忆',CAPABILITY:'添加能力方法'};$('#asset-title').textContent=titles[kind]||'新增资料';}$('#asset-content-import').hidden=preference;$('#asset-content').labels[0].firstChild.textContent=preference?'偏好 JSON':'正文';$('#asset-content').dataset.format=preference?'json':'text';$('#asset-content').placeholder=preference?'{"language":"zh","report_style":"concise"}':'填写业务事实、规范或参考内容…';$('#asset-content').setAttribute('aria-label',preference?'偏好 JSON':'知识正文');$('#asset-content-help').textContent=preference?'填写 JSON 对象，例如 {"language":"zh","report_style":"concise"}。偏好仅对当前用户可见。':'使用清晰的文本描述事实与规范。保存为草稿后，需审核发布才会供任务检索。';$('#asset-visibility').value=privateOnly?'PRIVATE':'PROJECT';$('#asset-visibility').disabled=privateOnly;}
function openAsset(ref=null,kind='KNOWLEDGE',options={}){if(assetDialogState.saving||assetDialogState.reviewing||$('#asset-dialog').open&&assetHasUnsavedChanges()){toast('请先处理或关闭当前资料编辑。');return;}if(!options.restoreDraft&&typeof assetDraftBlocksOpen==='function'&&assetDraftBlocksOpen())return;ensureAssetEditorLayout();assetDialogState.entry=captureAssetEntry();const d=state.library,a=ref?[...d.knowledge,...d.memory.preferences,...(d.memory.notes||[]),...(d.capability_methods||[])].find(x=>x.ref===ref):null,form=$('#asset-form');if(ref&&!a){toast('原资料不在当前列表中，请刷新后重新打开；未创建新资料。');return;}Object.assign(assetDialogState,{session:assetDialogState.session+1,workspace:state.workspaceId,tenant:state.meta?.tenant,principal:state.meta?.principal,base:a?structuredClone(a):null,saveAttempt:null,recovery:null,reviewing:false});form.reset();form.dataset.ref=ref||'';$('#asset-kind').value=a?.kind||kind;$('#asset-kind').disabled=!!a;$('#asset-title').textContent=a?'编辑为新版本':kind==='PREFERENCE'?'添加私有偏好':kind==='MEMORY'?'添加工作记忆':kind==='CAPABILITY'?'添加能力方法':'新增知识资料';$('#asset-name').value=a?.title||'';$('#asset-content').value=a?(a.kind==='PREFERENCE'?JSON.stringify(a.content,null,2):a.content.text):'';$('#asset-source').value=a?.source_uri||'local:curated';$('#asset-source-version').value=a?.source_version||'1';configureAssetContent(a?.kind||kind);$('#asset-visibility').value=a?.visibility||(['PREFERENCE','MEMORY'].includes(kind)?'PRIVATE':'PROJECT');$('#asset-start').value=assetLocalMinute(a?.effective_at??Date.now()/1000);$('#asset-end').value=assetLocalMinute(a?.effective_until??Date.now()/1000+365*86400);$('#asset-error').hidden=true;if(typeof renderAssetSaveRecovery==='function')renderAssetSaveRecovery();$('#asset-advanced').open=false;$('#asset-advanced summary small').textContent=a?'检查当前来源与有效期':'使用默认值，可按需调整';assetDialogState.initial=assetFormSnapshot();assetDialogState.saving=false;assetDialogState.focus=null;assetDialogState.recoveryFocus=null;$('#asset-save').disabled=false;$('#asset-save').textContent='保存草稿';form.removeAttribute('aria-busy');assetDialogState.reading=null;assetDialogState.pane=a?'content':'settings';$('#asset-editor-content').scrollTop=0;$('#asset-editor-settings').scrollTop=0;$('.dialog-body',form).scrollTop=0;$('#asset-dialog').showModal();updateAssetEditorLayout();if(typeof initializeAssetDraftEditing==='function')initializeAssetDraftEditing();$('#asset-keep-draft').disabled=false;(a?$('#asset-content'):$('#asset-name')).focus({preventScroll:true});}
document.addEventListener('click',async e=>{
 const tab=e.target.closest('[data-hub-tab]');if(tab){state.libraryTab=tab.dataset.hubTab;state.libraryStatus='';state.fingerprint='';render();$('#hub-tab-'+state.libraryTab)?.focus({preventScroll:true});return;}
 if(e.target.closest('[data-action="new-asset"]')){openAsset();return;}if(e.target.closest('[data-new-preference]')){openAsset(null,'PREFERENCE');return;}if(e.target.closest('[data-new-memory]')){openAsset(null,'MEMORY');return;}if(e.target.closest('[data-new-capability]')){openAsset(null,'CAPABILITY');return;}
 const revise=e.target.closest('[data-revise-asset]');if(revise){openAsset(revise.dataset.reviseAsset);return;}
 const memoryPage=e.target.closest('[data-library-memory-page]');if(memoryPage){await requestLibraryMemoryPage(memoryPage.dataset.libraryMemoryPage);return;}
 if(e.target.closest('[data-library-search-retry]')){await requestLibrarySearch(state.libraryQuery||'',{replaceInput:false,preservePage:true,focus:true});return;}
 if(e.target.closest('[data-library-search-restore]')){restoreLibrarySearch();return;}
 if(e.target.closest('[data-hub-clear]')){await clearLibraryFilters();return;}
 const locate=e.target.closest('[data-library-feedback-locate]');if(locate){await locateLibraryFeedback(locate);return;}
 if(e.target.closest('[data-library-feedback-refresh]')){await retryLibraryFeedback(e.target.closest('[data-library-feedback-refresh]'));return;}
 if(e.target.closest('[data-library-feedback-close]')){const ref=state.libraryFeedback?.ref;state.libraryFeedback=null;render();const target=document.getElementById('library-asset-'+ref)||$('#hub-query');target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});return;}
 const compare=e.target.closest('[data-asset-compare]');if(compare){await openLibraryInspection(compare,'history',true);return;}
 const history=e.target.closest('[data-asset-history]');if(history){await openLibraryInspection(history,'history');return;}
 const evalButton=e.target.closest('[data-experience-evaluation]');if(evalButton){await openLibraryInspection(evalButton,'evaluation');return;}
 const button=e.target.closest('[data-asset-op]');if(!button)return;await mutateLibraryAsset(button);
});
document.addEventListener('input',async e=>{if(e.target.id==='hub-query'){state.librarySearch=e.target.value;syncLibrarySearchControls();if(!e.target.value&&state.libraryQuery)await clearLibraryFilters(false);}});
document.addEventListener('change',e=>{if(e.target.id==='hub-status'){state.libraryStatus=e.target.value;render();}if(e.target.id==='asset-kind')configureAssetContent(e.target.value);});
document.addEventListener('submit',async e=>{if(e.target.id==='hub-search-form'){e.preventDefault();await requestLibrarySearch($('#hub-query').value,{focus:true});}});
document.addEventListener('keydown',e=>{const tab=e.target.closest('[data-hub-tab]');if(!tab||!['ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;e.preventDefault();const tabs=['knowledge','memory','experience','capabilities','ontology'];let i=tabs.indexOf(tab.dataset.hubTab);i=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:tabs.length-1))%tabs.length;state.libraryTab=tabs[i];state.libraryStatus='';render();$('#hub-tab-'+tabs[i]).focus();});

function assetFormSnapshot(){return JSON.stringify(['kind','name','content','source','source-version','visibility','start','end'].map(id=>$('#asset-'+id).value));}
function assetHasUnsavedChanges(){return Boolean(assetDialogState.saveAttempt)||assetFormSnapshot()!==assetDialogState.initial;}
function restoreAssetEditingFocus(){const saved=assetDialogState.focus,field=saved?.id?$('#'+saved.id):$('#asset-name');if(field)revealAssetField(field);field?.focus({preventScroll:true});if(saved?.selection&&field?.setSelectionRange)field.setSelectionRange(...saved.selection);if(saved?.scroll){field.scrollTop=saved.scroll[0];field.scrollLeft=saved.scroll[1];}}
function requestAssetDialogClose(){
 if(assetDialogState.saving||assetDialogState.reviewing){toast('资料正在保存或核对，请稍候。');return;}
 const editor=$('#asset-dialog');if(!assetHasUnsavedChanges()){editor.close();return;}
 const dialog=$('#confirm-dialog'),submit=$('#confirm-submit');$('#confirm-title').textContent='放弃未保存的资料更改？';$('#confirm-body').innerHTML=assetDialogState.saveAttempt?'<p>原保存结果仍需核对。关闭不会撤销已受理或在途的保存；本页后续输入将关闭，可先返回继续核对。</p>':'<p>这份资料的更改尚未保存。返回可继续编辑，放弃后不会保存本次更改。</p>';$('#confirm-error').hidden=true;submit.disabled=false;submit.removeAttribute('aria-busy');submit.textContent='放弃更改';submit.className='button danger';let discarded=false;dialog.addEventListener('close',()=>{if(!discarded&&editor.open)restoreAssetEditingFocus();},{once:true});submit.onclick=()=>{discarded=true;if(typeof completeAssetDraft==='function')completeAssetDraft();dialog.close();editor.close();render();};dialog.showModal();dialog.querySelector('[data-close]')?.focus();
}
$('#asset-form').addEventListener('focusin',e=>{if(['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName))assetDialogState.focus={id:e.target.id,selection:typeof e.target.selectionStart==='number'?[e.target.selectionStart,e.target.selectionEnd,e.target.selectionDirection]:null,scroll:[e.target.scrollTop,e.target.scrollLeft]};});
$('#asset-form').addEventListener('focusout',e=>{if(assetDialogState.focus?.id===e.target.id&&typeof e.target.selectionStart==='number'){assetDialogState.focus.selection=[e.target.selectionStart,e.target.selectionEnd,e.target.selectionDirection];assetDialogState.focus.scroll=[e.target.scrollTop,e.target.scrollLeft];}});
$('#asset-dialog').addEventListener('cancel',e=>{if(assetDialogState.saving||assetHasUnsavedChanges()){e.preventDefault();requestAssetDialogClose();}});
// User close actions are guarded; successful saves can close the dialog directly.
document.addEventListener('click',e=>{if(e.target.closest('#asset-dialog [data-close]')&&(assetDialogState.saving||assetHasUnsavedChanges())){e.preventDefault();e.stopImmediatePropagation();requestAssetDialogClose();}},true);

async function clearLibraryFilters(clearStatus=true){return requestLibrarySearch('',{clearStatus,focus:true});}
function focusLibraryFeedback(){const target=document.getElementById('library-feedback');target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',behavior:'instant'});}
function libraryFeedback(){
 const feedback=state.libraryFeedback;if(!feedback||feedback.workspace!==state.workspaceId)return '';const ontology=feedback.kind==='ONTOLOGY';
 const messages={activate:['已启用此版本','此版本已设为当前生效版本。撤回后不会自动恢复其他版本。'],save_confirmed:['保存结果已确认','原保存和所示版本已核对，当前状态见资料卡片。'],save:['已保存为草稿','检查来源与有效期，提交审核后再决定是否发布。'],review:['已提交审核','确认内容、来源与适用范围无误后，发布供任务检索。'],publish:ontology?['已发布本体','发布时已将此版本设为当前生效版本。']:['已发布','后续任务会按身份、空间与有效期检索这份资料。'],withdraw:ontology?['已撤回本体','撤回当前版本不会自动启用旧版本。历史证据和审计继续保留。']:['已撤回','后续任务不再使用此版本，历史证据和审计继续保留。'],evaluate:['评测已完成','审查评测记录，通过后仍需你明确审核发布。'],'publish-experience':['经验已发布','已通过评测并审核的经验，可供后续任务按范围参考。']},[title,message]=messages[feedback.operation]||['资料已更新','可继续查看当前版本。'];let next='';
 if(ontology||['DRAFT','REVIEW'].includes(feedback.status))next=`<button type="button" class="button secondary" id="library-feedback-locate" data-library-feedback-locate="${esc(feedback.ref)}">查看此版本</button>`;else if(feedback.operation==='evaluate')next=`<button id="library-feedback-evaluation" class="button secondary" data-experience-evaluation="${esc(feedback.ref)}">查看评测记录</button>`;else if(feedback.status==='PUBLISHED')next='<a class="button secondary" href="#/agents">前往 Agent 配置</a>';
 return `<section id="library-feedback" tabindex="-1" class="resource-feedback" role="status"><div><strong>${esc(feedback.title)} · ${esc(assetVersionLabel(feedback))} · ${title}</strong><p>${message}</p>${feedback.refreshError?`<p>操作已完成，本次结果已保留。目录暂未更新：${esc(feedback.refreshError)}</p>`:''}</div><div class="resource-next-step">${feedback.refreshError?`<button id="library-feedback-refresh" class="button secondary" data-library-feedback-refresh ${feedback.refreshing?'disabled aria-busy="true"':''}>${feedback.refreshing?'正在读取…':'重新读取目录'}</button>`:''}${next}<button id="library-feedback-close" class="text-button" data-library-feedback-close aria-label="收起资料操作结果">收起</button></div></section>`;
}

async function locateLibraryFeedback(button){
 const feedback=state.libraryFeedback,ref=button.dataset.libraryFeedbackLocate,context=libraryOperationContext(button);let target=document.getElementById('library-asset-'+ref);
 if(!target&&feedback?.ref===ref&&feedback.workspace===state.workspaceId){state.libraryTab=['MEMORY','PREFERENCE'].includes(feedback.kind)?'memory':feedback.kind==='CAPABILITY'?'capabilities':feedback.kind==='EXPERIENCE'?'experience':feedback.kind==='ONTOLOGY'?'ontology':'knowledge';context.tab=state.libraryTab;const applied=await requestLibrarySearch('',{clearStatus:true});if(!applied||!libraryOperationCurrent(context)||state.libraryFeedback!==feedback||state.librarySearch!=='')return;target=document.getElementById('library-asset-'+ref);}
 if(target&&libraryOperationCurrent(context)&&!$('dialog[open]')){target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',behavior:'instant'});}
}
