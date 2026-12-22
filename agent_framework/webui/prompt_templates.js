'use strict';

// A prompt is only text. The target composer still owns drafts, consent,
// permissions and sending. The dialog never submits either of its callers.
(()=>{
 const dialog=$('#prompt-dialog'),endpoint='/api/prompt-templates';
 let session=null;
 const current=r=>r&&session===r&&dialog.open&&commandScopeMatches(r.scope);
 const attached=r=>r.hash===location.hash&&r.route===state.routeVersion;
 function target(r){
  if(!current(r)||!attached(r))return null;
  const field=$(r.goal?'#task-goal':'#task-chat-input');
  if(!field||field.disabled||field.readOnly)return null;
  if(r.goal)return $('#create-dialog').open&&!taskJourney.saving&&taskJourney.editorSession===r.editor?field:null;
  return field.dataset.chatDraftScope===r.editor&&taskChatScope()===r.editor?field:null;
 }
 function close(r,restore=true){
  if(session!==r)return;
  session=null;r.controller.abort();
  if(dialog.open)dialog.close();
  dialog.replaceChildren();
  if(restore&&commandScopeMatches(r.scope)&&r.route===state.routeVersion&&location.hash===r.hash)
   document.getElementById(r.button)?.focus({preventScroll:true});
 }
 function open(button){
  const goal=button.id==='task-goal-prompts',field=$(goal?'#task-goal':'#task-chat-input');
  if(session||!field||field.disabled||field.readOnly||state.composing||!goal&&$('dialog[open]'))return;
  const r=session={button:button.id,goal,editor:goal?taskJourney.editorSession:field.dataset.chatDraftScope,
   hash:location.hash,route:state.routeVersion,scope:commandScope(),controller:new AbortController(),
   original:field.value,start:field.selectionStart,end:field.selectionEnd,limit:field.maxLength,
   items:[],query:'',values:new Map()};
  dialog.innerHTML=`<section class="structured-dialog-form">
   <div class="dialog-head"><h2 id="prompt-heading">常用指令</h2>
    <span id="prompt-scope">当前工作空间 · 仅自己可见</span>
    <button class="icon-button" id="prompt-close" type="button" aria-label="关闭常用指令">${icon('close')}</button></div>
   <div id="prompt-content"></div>
   <div class="dialog-foot"><div class="prompt-messages">
    <div id="prompt-alert" role="alert" hidden></div><div id="prompt-note" role="status"></div>
   </div><div class="toolbar" id="prompt-actions"></div></div>
  </section>`;
  dialog.showModal();load(r);
 }
 function note(message='',error=''){
  $('#prompt-alert').textContent=error;$('#prompt-alert').hidden=!error;
  $('#prompt-note').textContent=message;
 }
 function request(r,body){
  return api(endpoint,body,15000,true,{workspace:r.scope.workspace,payload:JSON.stringify(body),signal:r.controller.signal});
 }
 const validItem=item=>item&&typeof item.id==='string'&&/^pt-[0-9a-f-]{36}$/.test(item.id)&&
  Number.isSafeInteger(item.revision)&&item.revision>0&&typeof item.title==='string'&&!!item.title.trim()&&
  typeof item.body==='string'&&!!item.body.trim()&&Number.isFinite(item.updated_at);
 async function fetchList(r){
  const {items}=await request(r);
  if(!Array.isArray(items)||items.length>60||!items.every(validItem)||new Set(items.map(i=>i.id)).size!==items.length)
   throw Error('常用指令列表格式异常。');
  return items;
 }
 async function load(r){
  r.loading=true;
  $('#prompt-content').innerHTML='<p class="prompt-empty" role="status">正在读取常用指令…</p>';
  $('#prompt-actions').replaceChildren();note();
  try{
   const items=await fetchList(r);
   if(!current(r))return;
   r.items=items;catalog(r);
  }catch{
   if(!current(r))return;
   $('#prompt-content').innerHTML='<div class="prompt-empty"><h3>暂时无法读取常用指令</h3><p>原输入已保留。可以重试，或关闭窗口继续填写。</p><button id="prompt-reload" class="button secondary" type="button">重新读取</button></div>';
   $('#prompt-reload').focus();
  }finally{r.loading=false;}
 }
 function catalog(r,feedback=''){
  r.edit=null;
  $('#prompt-close').disabled=false;
  $('#prompt-heading').textContent='常用指令';
  if(attached(r))$('#prompt-scope').textContent='当前工作空间 · 仅自己可见'+(r.items.length>=60?' · 已存满 60 条':'');
  $('#prompt-content').innerHTML=`<div class="prompt-shelf">
   <div class="prompt-find"><input id="prompt-search" type="search" aria-label="搜索指令名称或正文" placeholder="搜索指令" maxlength="200" autocomplete="off">
    <button id="prompt-new" type="button" class="button secondary" aria-label="新建指令">${icon('plus')}新建</button></div>
   <div id="prompt-list" role="group" aria-label="我的常用指令"></div></div>
   <section id="prompt-detail" aria-labelledby="prompt-name"></section>`;
  $('#prompt-search').value=r.query;
  $('#prompt-actions').innerHTML='<button type="button" class="button primary" id="prompt-apply"></button>';
  renderList(r);
  if(feedback)$('#prompt-note').textContent=feedback+' '+$('#prompt-note').textContent;
  (r.items.length?$('#prompt-search'):$('#prompt-new')).focus({preventScroll:true});
 }
 function renderList(r){
  const query=r.query.trim(),hits=[];
  for(const item of r.items){
   const title=commandMatch(item.title,query),body=commandMatch(item.body,query);
   if(!query||body||title)hits.push({item,title,body});
  }
  if(!hits.some(h=>h.item.id===r.selected))r.selected=hits[0]?.item.id;
  const list=$('#prompt-list');
  list.innerHTML=hits.map(({item,title,body})=>`<button type="button" data-prompt-id="${esc(item.id)}" aria-pressed="${item.id===r.selected}" tabindex="${item.id===r.selected?0:-1}">
    <strong>${title?.html||esc(item.title)}</strong><span>${body?.html||esc(item.body.slice(0,160))}</span></button>`).join('');
  if(!hits.length)list.innerHTML=r.items.length?'<p>没有匹配的指令</p><button id="prompt-clear" class="text-button" type="button">清空搜索</button>':'<p>还没有保存指令</p>';
  $('#prompt-new').disabled=r.items.length>=60;
  list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
  preview(r);
 }
 // Only simple, named fields are recognized. No expressions, recursion or
 // evaluation of the supplied values. Text containing braces can be used raw.
 function slots(text){
  const pattern=/(?<!\{)\{\{[ \t]*([\p{L}\p{N}_][\p{L}\p{N}\p{M} _-]{0,29})[ \t]*\}\}(?!\})/gu;
  return Array.from(text.matchAll(pattern),m=>({start:m.index,end:m.index+m[0].length,name:m[1].trim()}));
 }
 function selection(r){return r.items.find(item=>item.id===r.selected);}
 function preview(r){
  const item=selection(r),panel=$('#prompt-detail');
  panel.scrollTop=0;
  $('#prompt-apply').hidden=!item||!attached(r);
  if(!item){
   panel.innerHTML=r.items.length?'<div class="prompt-empty"><h3 id="prompt-name">换个关键词试试</h3><p>可以搜索指令名称和正文。</p></div>':
    `<div class="prompt-empty"><h3 id="prompt-name">保存经常用到的要求</h3>
     <p>${r.original.trim()?'点「新建」带入当前'+(r.end>r.start?'选中的文字':'输入')+'，可在保存前修改。':'点「新建」写下第一条指令，可在任务目标和追问中使用。'}</p>
     <p>用 {{项目}} 标出每次要填的内容。例如，列出 {{项目}} 下周的里程碑和负责人。</p></div>`;
   note();return;
  }
  const fields=slots(item.body),names=[...new Set(fields.map(s=>s.name))];
  if(!r.values.has(item.id))r.values.set(item.id,{raw:false,inputs:new Map()});
  const saved=r.values.get(item.id);
  r.fields=fields;
  panel.innerHTML=`<div class="prompt-detail-heading"><h3 id="prompt-name">${esc(item.title)}</h3>
   <div class="toolbar"><button class="text-button" type="button" id="prompt-edit">编辑</button>
    <button class="text-button" type="button" id="prompt-delete">删除</button></div></div>
   <div id="prompt-fields" ${!names.length?'hidden':''}>
    <label class="prompt-literal"><input id="prompt-raw" type="checkbox" ${saved.raw?'checked':''}>保留双花括号，直接使用原文</label>
    <div id="prompt-slots" ${saved.raw?'hidden':''}>${names.length>12?'<p>变量超过 12 个，请编辑指令或选择使用原文。</p>':
     names.map((name,index)=>`<label for="prompt-value-${index}">${esc(name)}<textarea rows="1" id="prompt-value-${index}" data-prompt-slot="${esc(name)}" autocomplete="off" required></textarea></label>`).join('')}</div>
   </div>
   <div class="prompt-preview-heading"><h4>插入预览</h4>
    <button type="button" class="text-button" id="prompt-whole" aria-controls="prompt-preview"
     ${!attached(r)||r.end-r.start===r.original.length?'hidden':''}>查看插入后全文</button></div>
   <div id="prompt-preview" tabindex="0" role="region" aria-label="指令内容"></div>`;
  for(const field of $$('[data-prompt-slot]',panel))field.value=saved.inputs.get(field.dataset.promptSlot)||'';
  updatePreview(r);
 }
 function updatePreview(r){
  const item=selection(r),saved=r.values.get(item.id),preview=$('#prompt-preview');
  let offset=0,length=item.body.length,missing=false;
  const pieces=[];
  for(const field of saved.raw?[]:r.fields){
   const value=saved.inputs.get(field.name);
   if(!value){missing=true;continue;}
   length+=value.length-(field.end-field.start);
   pieces.push(item.body.slice(offset,field.start),value);offset=field.end;
  }
  // Count repeated fields before joining. One large pasted value can occur
  // thousands of times in a short template.
  pieces.push(item.body.slice(offset));
  const fits=length+r.original.length-(r.end-r.start)<=r.limit;
  r.insert=!missing&&fits?pieces.join(''):null;
  const text=length>32000?'展开后的指令过长，请缩短填写的内容。':r.insert??pieces.join('');
  const whole=$('#prompt-whole');
  if(r.whole&&!whole.hidden){
   whole.textContent='只看指令';
   const mark=document.createElement('mark');mark.textContent=text;
   preview.replaceChildren(r.original.slice(0,r.start),mark,r.original.slice(r.end));
  }else preview.textContent=text;
  const destination=r.goal?'任务目标':'追问',apply=$('#prompt-apply');
  if(!attached(r)){note('原页面已切换。回到输入框再打开常用指令即可插入。');return;}
  apply.disabled=r.insert===null;
  apply.textContent=r.start!==r.end?'替换选中文字':'插入'+destination;
  const count=length+r.original.length-(r.end-r.start);
  note(missing?'请填好全部变量，或选择使用原文。':
   fits?destination+' · '+(r.start!==r.end?'替换选中文字':r.original?'插入光标处':'只填入文字')+' · '+count+' / '+r.limit:'',
   !missing&&!fits?destination+'最多 '+r.limit+' 个字符，插入后超出 '+(count-r.limit)+' 个。请缩短内容。':'');
  if(r.original&&r.start===r.end&&r.insert===r.original){
   apply.textContent='再插入一份';
   note('这段文字已在输入框中，再次插入会重复。');
  }
 }
 function choose(r,button,focus){
  if(!button?.dataset.promptId)return;
  r.selected=button.dataset.promptId;
  for(const node of $$('[data-prompt-id]',dialog)){
   node.setAttribute('aria-pressed',String(node===button));node.tabIndex=node===button?0:-1;
  }
  if(focus)button.focus({preventScroll:true});
  button.scrollIntoView({block:'nearest'});preview(r);
 }
 function apply(r){
  if(!selection(r)||r.insert===null)return;
  const field=target(r);
  if(!field||field.value!==r.original||field.maxLength!==r.limit){
   note('','原输入已变化，未插入指令。请关闭后核对当前文字。');return;
  }
  close(r,false);
  field.focus({preventScroll:true});
  field.setRangeText(r.insert,r.start,r.end,'end');
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.scrollIntoView({block:'nearest'});
  if(r.end===r.original.length)field.scrollTop=field.scrollHeight;
 }
 function edit(r,mode){
  const original=mode==='new'?null:selection(r);
  const e=r.edit={id:original?.id||'pt-'+crypto.randomUUID(),revision:original?.revision||0,
   title:original?.title||'',body:original?.body??(r.original.slice(r.start,r.end)||r.original),remove:mode==='delete'};
  $('#prompt-heading').textContent=e.remove?'删除常用指令':original?'编辑常用指令':'新建常用指令';
  const content=$('#prompt-content');
  content.innerHTML=`<div class="prompt-edit">
   ${e.remove?`<h3>${esc(e.title)}</h3><p>删除后将无法再从常用指令中插入。已填写的目标、追问和历史对话都会保留。</p>
    <div id="prompt-delete-body" tabindex="0"></div>`:`
    <label for="prompt-title">指令名称</label><input id="prompt-title" autocomplete="off" placeholder="例如，每周进度汇总" required>
    <div class="prompt-body-heading"><label for="prompt-body">指令正文</label>
    <button class="text-button" id="prompt-variable" type="button">插入变量</button></div>
    <textarea id="prompt-body" rows="8" placeholder="汇总 {{项目}} 本周的进展，列出下周的安排。" aria-describedby="prompt-hint" required></textarea>
    <p id="prompt-hint">用 {{项目}} 标出每次要填写的内容。同名变量只需填一次，每条指令最多填写 12 个不同变量。</p>`}
    <div id="prompt-compare" hidden></div></div>`;
  if(e.remove)$('#prompt-delete-body').textContent=e.body;
  else{
   $('#prompt-title').value=e.title;
   $('#prompt-body').value=e.body;
  }
  editActions(r);
  (e.remove?$('#prompt-cancel'):$('#prompt-title')).focus();
 }
 function editActions(r,error=''){
  const e=r.edit,locked=!!(e.busy||e.attempt||e.conflict||e.discard),actions=$('#prompt-actions');
  for(const f of $$('#prompt-title,#prompt-body'))f.readOnly=locked;
  if(!e.remove)$('#prompt-variable').disabled=locked;
  $('#prompt-close').disabled=!!e.busy;
  actions.innerHTML='<button type="button" id="prompt-cancel" class="button secondary">取消</button>';
  const primary=(id,label,style='primary')=>actions.insertAdjacentHTML('beforeend',
   `<button type="button" class="button ${style}" id="prompt-${id}">${label}</button>`);
  if(e.discard){
   actions.replaceChildren();primary('stay','继续编辑','secondary');primary('discard','放弃修改','danger');
   note('','放弃本页尚未保存的修改？');return;
  }
  if(e.busy){
   actions.innerHTML=`<button type="button" class="button secondary" disabled aria-busy="true">${e.busy}</button>`;
   note('请稍候…');return;
  }
  if(e.conflict){
   $('#prompt-cancel').textContent='返回列表';
   if(!e.remove)primary('fork','另存副本');
   note('',error);return;
  }
  if(e.attempt){
   primary('check','核对'+(e.remove?'删除':'保存')+'结果');note('',error);return;
  }
  if(e.remove)primary('delete-confirm','确认删除','danger');
  else primary('save','保存指令');
  note(e.remove?'删除后无法撤销。':'指令保存在本机服务，插入前可预览。',error);
 }
 function dirty(r){
  const e=r.edit;
  return e&&!e.remove&&(e.fork||$('#prompt-title').value!==e.title||$('#prompt-body').value!==e.body);
 }
 function cancel(r,closing=false){
  const e=r.edit;
  if(e?.busy)return;
  if(e?.discard){stay(r);return;}
  if(e&&(dirty(r)||e.attempt)){
   e.discard=closing?'close':'catalog';e.issue=$('#prompt-alert').textContent;
   editActions(r);
   if(e.attempt)note('','结果仍待核对。离开不会取消已发出的请求。');
   $('#prompt-stay').focus();return;
  }
  if(!e||closing)close(r);
  else catalog(r);
 }
 function stay(r){
  const e=r.edit;
  e.discard=null;editActions(r,e.issue);
  ($('#prompt-check')||$('#prompt-fork')||$('#prompt-body')||$('#prompt-cancel')).focus();
 }
 function addVariable(){
  const field=$('#prompt-body'),start=field.selectionStart,end=field.selectionEnd;
  const value=field.value.slice(start,end)||'变量名',tag='{{'+value+'}}';
  if(!slots(tag).some(s=>s.start===0&&s.end===tag.length)){
   note('','变量名请用 1 至 30 个文字、数字、空格、下划线或短横线，首字符请用文字、数字或下划线。');
   field.focus();return;
  }
  field.focus();field.setRangeText(tag,start,end);
  field.setSelectionRange(start+2,start+2+value.length);
  note('替换选中文字即可修改变量名。');
 }
 function matchesWrite(item,data){
  return item?.id===data.id&&item.revision===data.revision+1&&
   (data.delete?item.deleted===true:validItem(item)&&item.title===data.title&&item.body===data.body);
 }
 function finish(r,item,message){
  const e=r.edit;
  r.items=r.items.filter(i=>i.id!==e.id);
  if(!e.remove)r.items.unshift(item);
  r.values.delete(e.id);r.selected=e.remove?null:e.id;r.query='';
  catalog(r,message);
 }
 async function save(r){
  const e=r.edit;
  if(e.busy||e.attempt||e.conflict||e.discard)return;
  const data={id:e.id,revision:e.revision};
  if(e.remove)data.delete=true;
  else{
   data.title=$('#prompt-title').value.trim();data.body=$('#prompt-body').value;
   if(!data.title||Array.from(data.title).length>60){
    note('','请填写指令名称，最多 60 个字符。');$('#prompt-title').focus();return;
   }
   if(!data.body.trim()||Array.from(data.body).length>16000){
    note('','请填写指令正文，最多 16000 个字符。');$('#prompt-body').focus();return;
   }
  }
  e.busy=e.remove?'正在删除…':'正在保存…';editActions(r);
  try{
   const {item}=await request(r,data);
   if(!current(r)||r.edit!==e)return;
   if(!matchesWrite(item,data))throw Error('回执内容不符');
   finish(r,item,e.remove?'已删除。':'已保存。');
  }catch(error){
   if(!current(r)||r.edit!==e)return;
   e.busy=null;
   if(error.status>=400&&error.status<500&&![408,409].includes(error.status)){
    editActions(r,error.message);($('#prompt-title')||$('#prompt-cancel')).focus();
   }else{
    e.attempt=data;
    editActions(r,error.status===409?'指令已在其他页面变化。请先核对最新版本。':'没有收到完整回执，请先核对结果。');
    $('#prompt-check').focus();
   }
  }
 }
 async function check(r){
  const e=r.edit,data=e.attempt;
  if(e.busy||!data)return;
  e.busy='正在核对…';editActions(r);
  try{
   const items=await fetchList(r);
   if(!current(r)||r.edit!==e)return;
   const oldVersions=new Map(r.items.map(item=>[item.id,item.revision]));
   for(const item of items)if(oldVersions.get(item.id)!==item.revision)r.values.delete(item.id);
   r.items=items;e.busy=null;e.attempt=null;
   const latest=items.find(i=>i.id===e.id);
   if(e.remove&&!latest){finish(r,null,'已核对，列表中已无这条指令。');return;}
   if(matchesWrite(latest,data)){finish(r,latest,'已核对，当前版本与本页一致。');return;}
   if((latest?.revision||0)===e.revision){
    editActions(r,'暂未查到本次更改。可核对内容后重新提交。');
    ($('#prompt-save')||$('#prompt-cancel')).focus();return;
   }
   e.conflict=true;r.values.delete(e.id);
   if(latest){
    const compare=$('#prompt-compare');compare.hidden=false;
    compare.innerHTML='<h3>当前保存的版本</h3><p></p><div tabindex="0"></div>';
    compare.querySelector('p').textContent=latest.title;compare.querySelector('div').textContent=latest.body;
    compare.scrollIntoView({block:'nearest'});
   }
   editActions(r,(latest?'其他页面已更新指令。':'指令已删除。')+(e.remove?'请返回列表核对。':'本页内容保留，可另存副本。'));
   ($('#prompt-fork')||$('#prompt-cancel')).focus();
  }catch{
   if(!current(r)||r.edit!==e)return;
   e.busy=null;editActions(r,'读取失败，本页内容保留。请重试核对。');$('#prompt-check').focus();
  }
 }
 function fork(r){
  const e=r.edit;
  if(!e.conflict||e.remove)return;
  e.conflict=false;e.fork=true;e.id='pt-'+crypto.randomUUID();e.revision=0;
  $('#prompt-heading').textContent='另存常用指令';$('#prompt-compare').hidden=true;
  editActions(r);note('请确认新名称和正文，原指令保持不变。');
  $('#prompt-title').focus();$('#prompt-title').select();
 }
 dialog.addEventListener('click',event=>{
  const r=session,button=event.target.closest('button');
  if(!current(r)||!button||button.disabled)return;
  if(button.dataset.promptId){choose(r,button,false);return;}
  switch(button.id){
   case 'prompt-close':cancel(r,true);break;
   case 'prompt-reload':if(!r.loading)load(r);break;
   case 'prompt-clear':r.query='';$('#prompt-search').value='';renderList(r);$('#prompt-search').focus();break;
   case 'prompt-new':edit(r,'new');break;
   case 'prompt-edit':edit(r,'edit');break;
   case 'prompt-delete':edit(r,'delete');break;
   case 'prompt-save':case 'prompt-delete-confirm':save(r);break;
   case 'prompt-apply':apply(r);break;
   case 'prompt-whole':
    r.whole=!r.whole;button.textContent=r.whole?'只看指令':'查看插入后全文';
    updatePreview(r);
    ($('#prompt-preview mark')||$('#prompt-preview')).scrollIntoView({block:'nearest'});
    break;
   case 'prompt-variable':addVariable();break;
   case 'prompt-check':check(r);break;
   case 'prompt-fork':fork(r);break;
   case 'prompt-cancel':cancel(r);break;
   case 'prompt-stay':stay(r);break;
   case 'prompt-discard':if(r.edit.discard==='close')close(r);else catalog(r);break;
  }
 });
 function change(event){
  const r=session,field=event.target;
  if(!current(r)||event.isComposing)return;
  if(field.id==='prompt-search'){r.query=field.value;renderList(r);}
  else if(field.dataset.promptSlot||field.id==='prompt-raw'){
   const saved=r.values.get(r.selected);
   if(field.id==='prompt-raw'){
    saved.raw=field.checked;$('#prompt-slots').hidden=field.checked;
   }else saved.inputs.set(field.dataset.promptSlot,field.value.trim()?field.value:'');
   updatePreview(r);
  }else if(field.id==='prompt-title'||field.id==='prompt-body')note('指令保存在本机服务，插入前可预览。');
 }
 dialog.addEventListener('input',change);
 dialog.addEventListener('compositionend',change);
 dialog.addEventListener('keydown',event=>{
  const r=session;
  if(!current(r)||event.isComposing||event.keyCode===229)return;
  const search=event.target.id==='prompt-search';
  if(!search&&!event.target.dataset.promptId)return;
  const rows=$$('[data-prompt-id]',dialog),i=rows.findIndex(node=>node.dataset.promptId===r.selected);
  if(i<0)return;
  if(event.key==='Enter'&&search){event.preventDefault();choose(r,rows[i],true);return;}
  const next={'ArrowUp':i-1,'ArrowDown':i+1,...(search?{}:{Home:0,End:rows.length-1})}[event.key];
  if(Number.isInteger(next)){
   event.preventDefault();choose(r,rows[Math.max(0,Math.min(rows.length-1,next))],!search);
  }
 });
 dialog.addEventListener('cancel',event=>{
  event.preventDefault();
  if(current(session))cancel(session);
 });
 dialog.addEventListener('close',()=>{if(session&&!dialog.open)close(session,false);});
 document.addEventListener('click',event=>{
  const button=event.target.closest('#task-goal-prompts,#task-chat-prompts');
  if(button)open(button);
 });
 $('#create-dialog').addEventListener('close',()=>{if(session?.goal&&!$('#create-dialog').open)close(session,false);});
 window.addEventListener('hashchange',()=>{
  const r=session;
  if(!r||attached(r))return;
  // History navigation can leave the conversation while a write is in flight.
  // Preserve the editor and its receipt, never reuse the old insertion target.
  if(!current(r)||!r.edit){close(r,false);return;}
  $('#prompt-scope').textContent='原页面已切换 · 可继续编辑';
 });
 window.addEventListener('pagehide',()=>{if(session)close(session,false);});
 window.addEventListener('beforeunload',event=>{
  if(session&&(session.edit?.attempt||session.edit?.busy||dirty(session))){
   event.preventDefault();event.returnValue='';
  }
 });
})();
