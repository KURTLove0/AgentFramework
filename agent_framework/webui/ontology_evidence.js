'use strict';

// Keep active editors in memory. Restore a tab copy only after a scoped read.
const ontologyEvidence = (() => {
 const sessions = new Map();
 let active;
 const keyOf = item => JSON.stringify([item.path,item.source_ref]);
 const current = u => active===u && u.dialog.open && libraryOperationCurrent(u.context);
 const el = name => document.getElementById('ontology-evidence-'+name);
 const same = (a,b) => a.quote===b.quote && a.start===b.start && a.reviewed===b.reviewed;
 const baseline = record => record || {quote:'',start:null,reviewed:false,revision:0};
 const changed = d => !same(d,baseline(d.base));
 const unfinished = d => changed(d) || d.pending || d.attempt || d.conflict || d.recheck;
 const drafts = session => [...session.entries.values()].filter(unfinished);
 function entryLabel(ref){
  const key=libraryOperationKey(ref),session=sessions.get(key);
  const count=session?drafts(session).length:evidenceDraftStore.count(key);
  if(count===null||session?.cache?.failed||session?.cache?.blocked)return '断言证据 · 检查恢复副本';
  return count?'断言证据 · '+count+' 处待处理':'断言证据';
 }
 function updateEntry(u){
  if(!libraryScopeCurrent(u.context.scope))return;
  const button=$$('[data-ontology-evidence]').find(b=>b.dataset.ontologyEvidence===u.ref);
  if(button)button.textContent=entryLabel(u.ref);
 }
 const endpoint = u => '/api/ontologies/'+encodeURIComponent(u.ref)+'/evidence';
 const request = (u,body) => api(endpoint(u),body,15000,true,{workspace:u.context.scope.workspace,requireSession:true,payload:body===undefined?undefined:JSON.stringify(body)});
 const errorMessage = error => error.name==='TimeoutError'?'请求超时。':error instanceof TypeError && /fetch|network/i.test(error.message)?'与本地服务的连接中断。':error.message;
 const normalized = text => text.replace(/\r\n?/g,'\n');
 const showText = (node,text) => {if(node.textContent!==text)node.textContent=text;node.hidden=!text;};
 const message = (d,text='',error='') => {d.message=text;d.error=error;};
 const editable = u => u.data?.editable && u.data.sources_current && !u.denied && !!u.source;
 const busy = u => [...u.session.entries.values()].some(d=>d.pending);

 function shell(){
  const dialog=document.createElement('dialog');
  dialog.id='ontology-evidence-dialog';
  dialog.setAttribute('aria-labelledby','ontology-evidence-title');
  dialog.innerHTML=`
   <header class="dialog-head">
    <h2 id="ontology-evidence-title">断言原文证据</h2>
    <button id="ontology-evidence-jump" type="button" class="text-button" hidden></button>
    <button id="ontology-evidence-dismiss" type="button" class="icon-button" data-close aria-label="关闭断言证据">${icon('close')}</button>
   </header>
   <div class="evidence-body">
    <p id="ontology-evidence-notice" tabindex="-1" role="status">正在读取断言与原文…</p>
    <div id="ontology-evidence-recovery" hidden>
     <p id="ontology-evidence-storage-note" role="status" tabindex="-1"></p>
     <button type="button" class="text-button" id="ontology-evidence-retry-storage" hidden>重试保存副本</button>
     <button type="button" class="text-button" id="ontology-evidence-clear-storage" hidden>移除本地副本</button>
    </div>
    <form id="ontology-evidence-form" novalidate hidden>
     <div class="evidence-choices">
      <label for="ontology-assertion">选择断言<select id="ontology-assertion" data-picker-search="true"></select></label>
      <label for="ontology-evidence-source">冻结来源<select id="ontology-evidence-source"></select></label>
     </div>
     <details id="ontology-evidence-context"><summary>核对内容与来源详情<span id="ontology-evidence-description"></span></summary>
      <div class="evidence-reading" tabindex="0" role="region" aria-label="当前断言与来源详情" id="ontology-evidence-identity"></div>
     </details>
     <div class="evidence-columns">
      <section id="ontology-evidence-original" aria-label="来源原文">
       <div class="evidence-row">
        <label for="ontology-evidence-text">来源原文</label>
        <button class="button secondary" id="ontology-evidence-use" type="button">引用选中内容</button>
       </div>
       <textarea id="ontology-evidence-text" rows="9" readonly spellcheck="false" aria-describedby="ontology-evidence-help"></textarea>
       <p class="evidence-muted" id="ontology-evidence-help">选中原文后直接引用，保留所选位置和换行。</p>
      </section>
      <section id="ontology-evidence-editor" aria-label="当前证据">
       <div class="evidence-row">
        <label for="ontology-evidence-quote">逐字原文片段</label>
        <span id="ontology-evidence-length" class="evidence-muted"></span>
       </div>
       <textarea id="ontology-evidence-quote" rows="5" aria-describedby="ontology-evidence-length ontology-evidence-match ontology-evidence-error" placeholder="从来源原文选取，或粘贴逐字片段" required></textarea>
       <div class="evidence-row evidence-position">
        <p class="evidence-muted" id="ontology-evidence-match"></p>
        <button class="text-button" type="button" id="ontology-evidence-locate" hidden>定位原文</button>
        <button class="text-button" type="button" id="ontology-evidence-prev" hidden>上一处</button>
        <button class="text-button" type="button" id="ontology-evidence-next" hidden>下一处</button>
       </div>
       <label class="check-label"><input id="ontology-evidence-reviewed" type="checkbox"><span>我已核对该片段与此断言的对应关系</span></label>
       <p id="ontology-evidence-error" role="alert" class="inline-error" tabindex="-1" hidden></p>
       <section id="ontology-evidence-conflict" tabindex="-1" aria-labelledby="ontology-evidence-remote-title" hidden>
        <div class="evidence-comparison">
         <div><h3 id="ontology-evidence-local-title"></h3>
          <div class="evidence-reading" tabindex="0" role="region" aria-label="当前未保存片段" id="ontology-evidence-local"></div>
         </div>
         <div><h3 id="ontology-evidence-remote-title"></h3>
          <div class="evidence-reading" tabindex="0" role="region" aria-label="服务端已保存片段" id="ontology-evidence-remote"></div>
         </div>
        </div>
        <div class="evidence-row">
         <button type="button" id="ontology-evidence-keep" class="button secondary">保留我的修改</button>
         <button type="button" id="ontology-evidence-adopt" class="button secondary">采用已存版本</button>
        </div>
       </section>
       <button type="button" id="ontology-evidence-reset" class="text-button" hidden>放弃当前修改</button>
      </section>
     </div>
     <details id="ontology-evidence-drafts" hidden><summary></summary>
      <p class="evidence-muted">恢复副本仅限当前标签页。刷新后重新打开此版本可继续编辑，未提交的人工核对需重新确认。关闭标签页前请保存需要保留的证据。</p>
      <div class="evidence-list"></div>
     </details>
    </form>
    <section id="ontology-evidence-records" aria-labelledby="ontology-evidence-heading" hidden>
     <div class="evidence-row"><h3 id="ontology-evidence-heading" tabindex="-1"></h3><button class="text-button" id="ontology-evidence-back" type="button">返回断言</button></div>
     <div class="evidence-list"></div>
    </section>
   </div>
   <footer class="dialog-foot">
    <button type="button" id="ontology-evidence-close" class="button secondary" data-close>关闭</button>
    <p id="ontology-evidence-feedback" role="status"></p>
    <button type="button" id="ontology-evidence-draft-jump" class="text-button" hidden></button>
    <button type="button" id="ontology-evidence-refresh" class="button secondary">重新读取</button>
    <button type="submit" id="ontology-evidence-save" form="ontology-evidence-form" class="button primary" hidden>保存证据</button>
   </footer>`;
  document.body.append(dialog);
  return dialog;
 }

 // A textarea exposes LF and UTF-16 offsets. Build the conversion once per source
 // so a selected occurrence round-trips through Python and the JSON-LD export.
 function indexSource(source){
  const raw=source.text, starts=[0], offsets=[0];
  let cp=0;
  for(let i=0;i<raw.length;){
   const units=raw.codePointAt(i)>0xffff?2:1;
   if(raw[i]==='\r'&&raw[i+1]==='\n'){i++;cp++;}
   if(units===2){starts.push(null);offsets.push(null);}
   i+=units;cp++;starts.push(i);offsets.push(cp);
  }
  return {text:normalized(raw),raw,starts,offsets};
 }
 function occurrence(index,from,to){
  const {starts,offsets,raw}=index;
  if(starts[from]==null||starts[to]==null)return null;
  return {from,to,start:offsets[from],end:offsets[to],quote:raw.slice(starts[from],starts[to])};
 }
 function matches(u,value){
  if(!u.index||!value.trim()||value.length>4000)return [];
  const result=[];
  for(let at=u.index.text.indexOf(value);at!==-1;at=u.index.text.indexOf(value,at+1)){
   const item=occurrence(u.index,at,at+value.length);
   if(item)result.push(item);
  }
  return result;
 }
 function setQuote(u,value,start=null){
  const d=u.entry, before={quote:d.quote,start:d.start};
  u.matches=matches(u,value);
  const match=u.matches.find(m=>m.start===start)||(u.matches.length===1?u.matches[0]:null);
  d.quote=match?.quote??value;
  d.start=match?.start??null;
  if(d.quote!==before.quote||d.start!==before.start){d.reviewed=false;d.recheck=false;}
  if(!d.attempt&&!d.conflict)message(d);
  el('quote').removeAttribute('aria-invalid');
 }
 function addEntry(record,path,source_ref){
  const {quote,start,reviewed}=baseline(record);
  return {path,source_ref,base:record,quote,start,reviewed,top:0,fieldTop:0,selection:[0,0,'none'],range:[0,0,'none']};
 }
 function selectedRange(field){return [field.selectionStart,field.selectionEnd,field.selectionDirection];}
 function remember(u){
  if(!u.entry)return;
  u.entry.selection=selectedRange(el('text'));u.entry.top=el('text').scrollTop;
  u.entry.range=selectedRange(el('quote'));u.entry.fieldTop=el('quote').scrollTop;
 }
 function restoreField(field,value,range,top){
  if(field.value!==value)field.value=value;
  field.setSelectionRange(...range);field.scrollTop=top;
 }
 function focus(node){
  node.focus({preventScroll:true});node.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 function focusAssertion(){
  const field=$('#ontology-assertion');
  focus(formPickers.get(field)?.trigger||field);
 }
 function assertionText(content,path){
  if(!content)return '';
  const [kind,id,a,b]=path.split(':'),model=content.model;
  const concept=key=>content.concepts.find(n=>n.id===key);
  const type=key=>model?.object_types.find(t=>t.id===key);
  const label=key=>type(key)?.label||key;
  switch(kind){
   case 'concept':return concept(id)?.definition;
   case 'concept-property':return concept(id)?.properties.find(p=>p.id===a)?.description;
   case 'relation':return [concept(id)?.label,ontologyPredicates[a]||a,concept(b)?.label].join(a==='RELATED_TO'?' ↔ ':' → ');
   case 'type':{
    const t=type(id);
    return t&&[concept(t.concept_id)?.label,'主键 '+t.primary_key,t.properties.map(p=>p.label).join('、')].join(' · ');
   }
   case 'property':{
    const p=type(id)?.properties.find(item=>item.id===a);
    if(!p)return '';
    return [p.description,p.type,'数量 '+p.min_count+'–'+p.max_count,
     p.min_value!=null?'最小值 '+p.min_value:'',p.max_value!=null?'最大值 '+p.max_value:'',
     p.enum_values.length?'允许值 '+JSON.stringify(p.enum_values):''].filter(Boolean).join(' · ');
   }
   case 'object':{
    const o=model?.objects.find(item=>item.id===id);
    return o&&[label(o.type_id),JSON.stringify(o.values,null,2)].join('\n');
   }
   case 'link':return [a,model?.link_types.find(item=>item.id===id)?.label||id,b].join(' → ');
   case 'link-type':{
    const link=model?.link_types.find(item=>item.id===id);
    return link&&[label(link.source_type),ontologyCardinalities[link.cardinality],label(link.target_type)].join(' → ');
   }
   case 'action':{
    const action=model?.action_types.find(item=>item.id===id);
    return action&&[label(action.target_type),action.capability_ref].join(' → ');
   }
  }
 }
 function choose(u,path,ref,rememberCurrent=true){
  if(rememberCurrent)remember(u);
  const assertion=u.assertions.get(path)||u.data.assertions[0];
  if(!assertion)return;
  $('#ontology-assertion').value=assertion.path;
  const refs=assertion.source_refs, picker=el('source');
  const options=refs.map(id=>{
   const source=u.sources.get(id);
   return `<option value="${esc(id)}">${esc(source?source.title+' · '+id:id)}</option>`;
  }).join('');
  if(picker.evidenceOptions!==options){picker.innerHTML=options;picker.evidenceOptions=options;}
  picker.value=[ref,u.session.choices.get(assertion.path),refs[0]].find(id=>refs.includes(id));
  const pair={path:assertion.path,source_ref:picker.value},key=keyOf(pair);
  u.session.choices.set(pair.path,pair.source_ref);u.session.last=pair;
  u.source=u.sources.get(pair.source_ref);
  u.index=u.source?indexSource(u.source):null;
  if(!u.session.entries.has(key))u.session.entries.set(key,addEntry(u.records.get(key),pair.path,pair.source_ref));
  const d=u.entry=u.session.entries.get(key);
  if(u.source)d.sourceHash=u.source.content_hash;
  const description=assertionText(u.asset?.content,assertion.path);
  showText(el('description'),description||'');
  const identity=[u.asset?.title||'当前本体',u.ref,assertion.label,description,assertion.path,u.source?.title,pair.source_ref,u.data.policy].filter(Boolean).join('\n');
  if(el('identity').textContent!==identity){el('identity').textContent=identity;el('identity').scrollTop=0;}
  el('original').hidden=!u.source;
  el('help').textContent=editable(u)?'选中原文后直接引用，保留所选位置和换行。':'来源为只读，可选取原文进行比对。';
  el('quote').placeholder=editable(u)?'从来源原文选取，或粘贴逐字片段':'当前断言与来源没有已保存的证据';
  el('quote').removeAttribute('aria-invalid');
  restoreField(el('text'),u.index?.text||'',d.selection,d.top);
  restoreField(el('quote'),normalized(d.quote),d.range,d.fieldTop);
  u.matches=matches(u,normalized(d.quote));
  refreshFormControls();render(u);
 }

 function renderRecords(u){
  const records=[...u.records.values()],list=$('.evidence-list',el('records'));
  const count='已保存的证据 · '+records.length;
  el('heading').textContent=count;el('jump').textContent='查看记录 '+records.length;
  el('jump').hidden=!records.length;
  const saved=new Map([...list.querySelectorAll('article')].map(node=>[node.dataset.key,node]));
  if(!records.length){list.innerHTML='<p class="evidence-muted">此版本还没有保存过证据。</p>';return;}
  if(!saved.size)list.replaceChildren();
  for(const r of records){
   const key=keyOf(r),previous=saved.get(key);saved.delete(key);
   if(previous?.dataset.revision===String(r.revision))continue;
   const node=document.createElement('article'),label=u.assertions.get(r.path)?.label||r.path;
   node.dataset.key=key;node.dataset.revision=String(r.revision);
   node.innerHTML=`<h4>${esc(label)}</h4>
    <p class="evidence-muted">${r.reviewed?'已人工核对':'待人工核对'} · 证据 v${r.revision} · ${esc(r.source_ref)}</p>
    <blockquote>${esc(r.quote)}</blockquote>
    <details><summary>完整片段与原文位置</summary>
     <div class="evidence-reading" role="region" tabindex="0" aria-label="完整证据片段">${esc([label,r.path,r.quote,'原文偏移 '+r.start+'–'+r.end+'（不含末位）',r.reviewed?'核对人 '+r.reviewer:'待人工核对'].join('\n\n'))}</div>
    </details>
    <button type="button" class="text-button" data-evidence-pair="${esc(key)}">查看此断言</button>`;
   if(previous)previous.replaceWith(node);else list.append(node);
  }
  for(const node of saved.values())node.remove();
 }
 function renderDrafts(u){
  const section=el('drafts'),items=drafts(u.session);
  section.hidden=!items.length;
  const html=items.map(d=>`<button type="button" class="text-button" data-evidence-pair="${esc(keyOf(d))}"><span>${esc(u.assertions.get(d.path)?.label||d.path)}</span><span>${esc(u.sources.get(d.source_ref)?.title||d.source_ref)}</span><strong>${d.pending?'保存中':d.conflict?'版本待处理':d.attempt?'待核实':'未保存'}</strong></button>`).join('');
  if(section.contents===html)return;
  section.contents=html;
  $('summary',section).textContent='本页待处理 · '+items.length+' 处';
  $('.evidence-list',section).innerHTML=html;
 }
 function persist(u){
  const s=u.session;
  if(!s.cache)return;
  if(current(u)&&!el('form').hidden)remember(u);
  evidenceDraftStore.write(s.cache,drafts(s),s.last);
 }
 function recoveryNotice(u){
  const cache=u.session.cache,box=el('recovery');
  if(!cache||u.denied){box.hidden=true;return;}
  const count=drafts(u.session).length;
  const problems={
   read:'浏览器无法读取本标签页的副本。刷新前请先保存或复制输入。',
   write:'浏览器未能保存最新副本。刷新前请重试，或先复制输入。',
   cleanup:'浏览器未能清理旧副本。请重试清理，已存证据不受影响。',
   size:'草稿过多或片段过长。请先保存部分证据或缩短输入，再刷新页面。',
   invalid:'恢复副本损坏或与当前资料不符，未填入内容。移除前不会覆盖原副本。',
   denied:'当前无法编辑该版本，未填入本地副本。可稍后重新读取或移除副本。',
   changed:'本地副本有变化，未覆盖。请先保留本页输入，再核对副本。'
  };
  const issue=cache.failed||cache.blocked;
  let text=problems[issue];
  if(!issue&&count&&cache.restored){
   const recheck=drafts(u.session).some(d=>d.recheck);
   text='已恢复本标签页的修改。';
   if(recheck)text+='未提交的人工核对需重新勾选。';
  }
  if(!count)cache.restored=false;
  box.hidden=!text;
  box.classList.toggle('is-warning',!!issue);
  showText(el('storage-note'),text||'');
  const retry=el('retry-storage');
  retry.hidden=!cache.failed||cache.failed==='size'||!!cache.blocked;
  retry.textContent=cache.failed==='read'?'重试读取副本':cache.failed==='cleanup'?'重试清理':'重试保存副本';
  el('clear-storage').hidden=!cache.blocked;
 }
 function restoreCopies(u){
  const s=u.session,data=u.data;
  const cache=s.cache={key:u.key,project:data.scope.project,ontologyHash:data.ontology_hash};
  const restored=evidenceDraftStore.read(cache,data,u.assertions,u.sources,u.records);
  if(!restored)return;
  if(drafts(s).length){cache.blocked='changed';return;}
  // The server owns the baseline and any confirmed approval. A tab may
  // identify an outstanding write, but can never approve a restored edit.
  for(const row of restored.rows){
   const record=u.records.get(row.id),sent=row.attempt;
   const confirmed=!!(sent&&record&&record.revision===sent.revision+1&&same(record,sent));
   const d=addEntry(record,row.path,row.source_ref);
   Object.assign(d,{selection:row.selection,range:row.range,top:row.top,fieldTop:row.fieldTop,sourceHash:row.sourceHash});
   if(record&&same(record,row)){
    message(d,confirmed?'已核实证据 v'+record.revision:'与已存证据一致');
   }else{
    Object.assign(d,{quote:row.quote,start:row.start,reviewed:false,recheck:row.reviewed});
    const base=row.base;
    const conflict=record&&(row.conflict||!base||base.revision!==record.revision||base.start!==record.start||
     base.size!==record.end-record.start||base.reviewed!==record.reviewed);
    if(confirmed)message(d,'已核实，后续修改未保存');
    else if(conflict){
     d.conflict=record;
     message(d,'','已存证据有变化，请比对两份片段。');
    }else if(sent)message(d,'',sent.rejected?'上次保存未被接受。':'尚未发现上次保存结果，可重新读取或手动保存。');
   }
   s.entries.set(row.id,d);s.choices.set(d.path,d.source_ref);
   if(row.id===restored.last)s.last=d;
  }
  cache.restored=true;
 }
 async function storageAction(u,clear){
  if(u.loading||u.confirming||busy(u)||u.denied)return;
  const cache=u.session.cache;
  if(clear){
   u.confirming=true;
   const answer=confirmDialogDiscard(u.dialog,'移除本标签页的恢复副本？','将移除这一本体版本未能恢复的副本。已存证据和本页正在编辑的内容会保留。');
   $('#confirm-submit').textContent='移除副本';
   const accepted=await answer;
   u.confirming=false;
   if(!accepted||!current(u)||cache!==u.session.cache)return;
   if(!evidenceDraftStore.clear(cache)){recoveryNotice(u);return;}
  }else if(cache.failed==='read'){
   await read(u);return;
  }
  render(u);updateEntry(u);
  const retry=el('retry-storage');
  focus(!retry.hidden?retry:!el('clear-storage').hidden?el('clear-storage'):u.entry?el('quote'):el('refresh'));
 }
 function jumpToDrafts(){
  const box=el('recovery');
  if(!box.hidden&&box.classList.contains('is-warning')){
   const action=$('button:not([hidden])',box);
   focus(action||el('storage-note'));return;
  }
  const list=el('drafts');
  list.open=true;focus($('summary',list));
 }
 function render(u){
  if(!current(u))return;
  const d=u.entry,save=el('save'),read=el('refresh'),notice=el('notice'),ready=editable(u);
  const problem=u.readError||u.denied;
  const readOnly=u.data&&(!u.data.sources_current?'来源已失效。可回看已有证据，无法继续保存。':!u.data.editable?'当前版本只允许所有者维护证据。你可以查看原文与已存记录。':'');
  const noticeText=problem||(u.loading?(u.data?'正在重新读取，当前输入会保留。':'正在读取断言与原文…'):readOnly||(!d?'没有可核对的断言。':''));
  notice.setAttribute('role',problem?'alert':'status');
  notice.classList.toggle('inline-error',!!problem);showText(notice,noticeText);
  read.textContent=u.loading?'读取中…':u.readError?'重试读取':d?.attempt?'核对保存结果':'重新读取';
  read.setAttribute('aria-disabled',String(u.loading||busy(u)));read.setAttribute('aria-busy',String(u.loading));
  save.hidden=!d||!ready;
  persist(u);recoveryNotice(u);
  if(!d||u.denied)el('draft-jump').hidden=true;
  if(!d)return;
  el('quote').readOnly=!ready;el('reviewed').disabled=!ready;el('use').hidden=!ready;
  const length=Array.from(d.quote).length,n=u.matches.length,idx=u.matches.findIndex(m=>m.start===d.start);
  const valid=idx>=0&&length<=2000,match=u.matches[idx];
  const matchText=!u.index?'':!d.quote.trim()?'需逐字引用来源中的内容。':length>2000?'片段超过 2000 字，请缩短。':!n?'未找到逐字一致的片段。':idx<0?`找到 ${n} 处，请选择原文位置。`:(n>1?`第 ${idx+1} / ${n} 处 · `:'')+`原文偏移 ${match.start}–${match.end}`;
  el('length').textContent=length+' / 2000 字';
  el('match').textContent=matchText;
  el('locate').hidden=!valid;el('next').hidden=el('prev').hidden=!ready||n<2;
  el('reviewed').checked=d.reviewed;
  el('reset').hidden=!(changed(d)||d.recheck)||!!d.pending||!!d.attempt||!!d.conflict;
  el('conflict').hidden=!d.conflict;
  if(d.conflict){
   const r=d.conflict;
   el('local-title').textContent='本页修改 · '+(d.reviewed?'已人工核对':'待人工核对');
   showText(el('local'),(d.quote||'（空片段）')+'\n'+(match?'原文偏移 '+match.start+'–'+match.end:'未确认原文位置'));
   el('remote-title').textContent='已存证据 v'+r.revision+' · '+(r.reviewed?'已人工核对':'待人工核对');
   showText(el('remote'),r.quote+'\n原文偏移 '+r.start+'–'+r.end);
   el('keep').hidden=!ready;
  }
  const blocked=!!(u.loading||d.pending||d.attempt||d.conflict||!ready);
  save.setAttribute('aria-disabled',String(blocked));save.setAttribute('aria-busy',String(!!d.pending));
  save.textContent=d.pending?'正在保存…':d.attempt?'待核实':d.conflict?'待处理':'保存证据';
  showText(el('error'),d.error||'');
  const items=drafts(u.session);
  const problemWithCopy=u.session.cache?.failed||u.session.cache?.blocked;
  const jump=el('draft-jump');
  jump.hidden=!!u.denied||(!problemWithCopy&&!items.some(item=>item!==d));
  jump.textContent=problemWithCopy?'检查副本':'待处理 '+items.length;
  jump.classList.toggle('warn-text',!!problemWithCopy);
  el('feedback').textContent=feedback(d,ready,problemWithCopy)+(problemWithCopy?' · 副本异常':'');
  renderDrafts(u);
 }
 function feedback(d,ready,problemWithCopy){
  if(!ready)return changed(d)?'只读 · 当前片段为未保存草稿':'只读';
  if(d.pending)return '正在保存当前证据…';
  if(d.attempt)return '结果未确认，请核对。';
  if(d.conflict)return '版本已变更，请比对。';
  if(d.error)return '未保存，请查看提示。';
  if(d.message)return d.message;
  if(d.recheck)return '请重新核对片段';
  if(changed(d))return problemWithCopy?'当前片段未保存':'当前片段未保存 · 本标签页可恢复';
  return d.base?'已存证据 v'+d.base.revision:'当前断言尚未保存';
 }

 function showIssue(u,text,field){
  const d=u.entry;
  message(d,'',text);
  if(field===el('quote'))field.setAttribute('aria-invalid','true');
  render(u);focus(field||el('error'));
 }
 function quoteSelection(u){
  if(!editable(u))return;
  const field=el('text'),item=occurrence(u.index,field.selectionStart,field.selectionEnd);
  if(!item?.quote.trim())return showIssue(u,'请先在来源原文中选中要引用的文字。',field);
  if(item.end-item.start>2000)return showIssue(u,'所选片段超过 2000 字，请缩短选区。',field);
  setQuote(u,normalized(item.quote),item.start);
  el('quote').value=normalized(item.quote);el('quote').scrollTop=0;
  render(u);focus(el('quote'));
 }
 // Mirror the line wrapping of the read-only textarea to reveal offscreen matches.
 function locate(u,step=0){
  const d=u.entry,n=u.matches.length;
  if(!n||(!editable(u)&&step))return;
  const index=u.matches.findIndex(m=>m.start===d.start);
  const item=u.matches[index<0?(step<0?n-1:0):(index+step+n)%n];
  if(step){
   setQuote(u,normalized(item.quote),item.start);
   render(u);
  }
  const field=el('text'),style=getComputedStyle(field),mirror=document.createElement('div');
  mirror.style.cssText='position:fixed;visibility:hidden;inset:0 auto auto 0;box-sizing:border-box;pointer-events:none';
  for(const key of ['font','lineHeight','letterSpacing','padding','whiteSpace','overflowWrap','wordBreak','tabSize'])mirror.style[key]=style[key];
  mirror.style.width=field.clientWidth+'px';
  mirror.textContent=field.value.slice(0,item.from);
  const cursor=document.createElement('span');cursor.textContent='\u200b';mirror.append(cursor);u.dialog.append(mirror);
  const top=cursor.offsetTop;mirror.remove();
  focus(field);field.setSelectionRange(item.from,item.to);
  field.scrollTop=Math.max(0,top-field.clientHeight/3);
 }

 function resetEntry(d,record){
  const {quote,start,reviewed}=baseline(record);
  Object.assign(d,{quote,start,reviewed,base:record,conflict:null,attempt:null,recheck:false,error:'',message:'',range:[0,0,'none'],fieldTop:0});
 }
 function reconcile(d,record){
  if(d.pending)return;
  const editedAfterSubmit=d.attempt&&!same(d,d.attempt);
  if(d.attempt){
   const sent=d.attempt;
   if(record&&record.revision===sent.revision+1&&same(record,sent)){
    d.base=record;d.attempt=null;d.conflict=null;
    message(d,changed(d)?'已核实，后续修改未保存':'已核实证据 v'+record.revision);
    return;
   }
   d.attempt=null;
   if(!record||record.revision===sent.revision){
    message(d,'',sent.rejected?'保存未被接受，输入已保留。':'读取时尚未发现本次修改。原请求可能仍在处理，可再读取或手动保存。');
    return;
   }
  }
  if(!record||record.revision===d.base?.revision&&same(record,d.base))return;
  if((!changed(d)&&!d.recheck&&!editedAfterSubmit)||same(d,record)){
   resetEntry(d,record);message(d,'已读取证据 v'+record.revision);
  }else{
   d.conflict=record;
   message(d,'','其他页面更新了证据。请比对已存片段，再决定保留哪一份。');
  }
 }
 function acceptData(u,data){
  if(data?.ontology_ref!==u.ref||!['assertions','sources','records'].every(k=>Array.isArray(data[k]))||
     typeof data.sources_current!=='boolean'||typeof data.editable!=='boolean')throw Error('读取结果与当前本体不匹配，请重试。');
  const scope=u.context.scope,cache=u.session.cache;
  if(data.scope?.tenant!==scope.tenant||data.scope?.principal!==scope.principal||
     data.scope?.project!==state.meta.workspace.project_id||!data.ontology_hash||
     u.asset?.content_hash!==data.ontology_hash||cache&&cache.ontologyHash!==data.ontology_hash)
   throw Object.assign(Error('身份或本体已变化，请刷新目录。'),{status:403});
  const assertions=new Map(data.assertions.map(a=>[a.path,a])),sources=new Map(data.sources.map(s=>[s.ref,s]));
  const records=new Map(data.records.map(r=>[keyOf(r),r]));
  if(records.size!==data.records.length)throw Error('同一断言与来源返回了多条记录，请重新读取。');
  for(const r of records.values()){
   if(!assertions.get(r.path)?.source_refs.includes(r.source_ref)||!Number.isSafeInteger(r.revision)||r.revision<1||
      typeof r.quote!=='string'||!r.quote.trim()||typeof r.reviewed!=='boolean'||
      !Number.isSafeInteger(r.start)||r.start<0||r.end!==r.start+Array.from(r.quote).length||
      (data.sources_current&&sources.get(r.source_ref)?.content_hash!==r.source_hash))throw Error('证据与所选来源不匹配，请重新读取。');
  }
  if(data.sources_current&&data.assertions.some(a=>a.source_refs.some(id=>typeof sources.get(id)?.text!=='string')))throw Error('未收到完整来源，请重新读取。');
  remember(u);
  for(const [key,d] of u.session.entries){
   const record=records.get(key);
   if(d.base&&(!record||record.revision<d.base.revision))records.set(key,d.base);
   else reconcile(d,record);
  }
  const first=!u.data;
  Object.assign(u,{data,assertions,sources,records,denied:'',readError:''});
  if(!cache||cache.failed==='read'||cache.blocked==='denied'&&data.editable)restoreCopies(u);
  if(first)$('#ontology-assertion').innerHTML=data.assertions.map(a=>`<option value="${esc(a.path)}">${esc(a.label)}</option>`).join('');
  el('form').hidden=!data.assertions.length;el('records').hidden=false;
  const last=u.session.last;
  choose(u,last?.path,last?.source_ref,false);
  renderRecords(u);
 }
 async function read(u){
  if(!current(u)||u.loading||busy(u))return;
  const initial=!u.data,focused=document.activeElement;
  u.loading=true;u.readError='';render(u);
  try{
   const data=await request(u);
   if(!current(u))return;
   acceptData(u,data);
   if([el('notice'),el('refresh')].includes(focused)&&[focused,document.body].includes(document.activeElement)){
    queueMicrotask(()=>{
     if(!current(u)||![focused,document.body].includes(document.activeElement))return;
     if(!editable(u))focus(el('notice'));
     else if(u.entry.conflict)focus(el('conflict'));
     else if(u.entry.error)focus(el('error'));
     else if(initial)focusAssertion();
    });
   }
  }catch(error){
   if(!current(u))return;
   if([403,404].includes(error.status)){
    u.denied='此本体版本暂不可访问，无法继续保存。';
    el('form').hidden=true;el('records').hidden=true;el('jump').hidden=true;
   }
   u.readError=errorMessage(error)+(u.denied?' '+u.denied:u.data?' 保留上次读取的内容，可重试。':' 请重试读取。');
   render(u);
   if(focused===document.activeElement)focus(el('notice'));
  }finally{u.loading=false;if(current(u))render(u);}
 }

 async function save(u){
  const d=u.entry;
  if(!current(u)||!editable(u)||u.loading||!d||d.pending||d.attempt||d.conflict)return;
  if(!d.quote.trim())return showIssue(u,'请选取原文或填写非空片段。',el('quote'));
  if(Array.from(d.quote).length>2000)return showIssue(u,'原文片段最多 2000 字，请先缩短。',el('quote'));
  if(!u.matches.length)return showIssue(u,'片段与来源不一致，请检查标点、空格和换行。',el('quote'));
  if(d.start===null)return showIssue(u,'原文中有多处相同文字。请用“下一处”定位，或从原文选取。',el('next'));
  if(!u.matches.some(m=>m.start===d.start&&m.quote===d.quote))
   return showIssue(u,'原文位置与片段不符，请重新选取。',el('text'));
  if(!changed(d)){d.recheck=false;message(d,'与已存证据一致');render(u);return;}
  const {path,source_ref,quote,reviewed,start}=d,body={path,source_ref,quote,reviewed,start,revision:d.base?.revision||0};
  const hash=u.source.content_hash;
  d.inflight=body;d.pending=true;message(d);render(u);
  try{
   const r=await request(u,{...body,ontology_hash:u.data.ontology_hash,source_hash:hash});
   if(!r||keyOf(r)!==keyOf(d)||!same(r,body)||r.revision!==body.revision+1||r.source_hash!==hash||
      r.end!==start+Array.from(quote).length)throw Error('未能确认保存回执。');
   d.base=r;d.recheck=false;
   message(d,changed(d)?'已保存 v'+r.revision+'，后续修改未保存':'已保存证据 v'+r.revision);
   if(current(u)){u.records.set(keyOf(d),r);renderRecords(u);}
  }catch(error){
   if(error.status===409){
    d.attempt={...body,rejected:true};
    if(current(u)&&/来源已失效|内容已变化/.test(error.message)){
     u.denied=error.message+'。请重新读取。';
     u.sources.clear();u.source=null;u.index=null;u.matches=[];
     el('original').hidden=true;el('text').value='';
    }
    message(d,'',error.message+'。请重新读取并核对，当前修改已保留。');
   }else if([400,403,404,413,415,422].includes(error.status)){
    message(d,'',errorMessage(error));
    if([403,404].includes(error.status)&&current(u))u.denied='暂时无法维护证据，请重新读取。';
   }else{
    d.attempt=body;message(d,'',errorMessage(error)+' 保存结果尚未确认，请先核对保存结果。');
   }
  }finally{
   d.pending=false;d.inflight=null;
   if(!current(u))persist(u);
   if(current(u)){
    render(u);
    if(u.denied&&[el('save'),document.body].includes(document.activeElement))focus(el('notice'));
    else if(d===u.entry&&d.error&&document.activeElement===el('save'))focus(el('error'));
   }else if(active&&active.session===u.session&&current(active)&&!busy(active)){
    // Reopening during a write waits for a fresh, scoped read of all records.
    read(active);
   }else if(!drafts(u.session).length&&!u.session.cache?.failed&&sessions.get(u.key)===u.session)sessions.delete(u.key);
   if(!current(u))updateEntry(u);
  }
 }
 async function resolve(u,action){
  const d=u.entry;
  if(!d||d.pending||u.loading||d.attempt)return;
  if(action==='keep'&&d.conflict&&editable(u)){
   d.base=d.conflict;d.conflict=null;message(d,'已保留修改，请确认后保存');
  }else if(action==='adopt'&&d.conflict||action==='reset'&&!d.conflict&&(changed(d)||d.recheck)){
   const base=d.conflict||d.base;
   u.confirming=true;
   const accepted=await confirmDialogDiscard(u.dialog,'放弃当前片段的修改？','将恢复这一断言与来源的已存记录。其他草稿会保留。');
   u.confirming=false;
   if(!accepted||!current(u)||u.entry!==d)return;
   remember(u);resetEntry(d,base);
   choose(u,d.path,d.source_ref,false);
  }else return;
  render(u);focus(el('quote'));
 }
 function attach(u){
  const dialog=u.dialog;
  const body=$('.evidence-body',dialog);
  const resize=new ResizeObserver(()=>{
   const field=document.activeElement;
   if(!current(u)||![el('text'),el('quote')].includes(field)||!field.getClientRects().length)return;
   const clip=body.getBoundingClientRect(),box=field.getBoundingClientRect();
   if(box.bottom>clip.bottom||box.top<clip.top)field.scrollIntoView({block:'nearest',behavior:'instant'});
  });
  resize.observe(body);
  $('#ontology-assertion').onchange=e=>{if(current(u))choose(u,e.target.value);};
  el('source').onchange=e=>{if(current(u))choose(u,u.entry.path,e.target.value);};
  el('quote').oninput=e=>{
   if(!current(u)||!editable(u))return;
   setQuote(u,e.target.value,normalized(u.entry.quote)===e.target.value?u.entry.start:null);render(u);
  };
  el('reviewed').onchange=e=>{
   if(!current(u)||!editable(u))return;
   const d=u.entry;d.reviewed=e.target.checked;d.recheck=false;
   if(!d.attempt&&!d.conflict)message(d);
   render(u);
  };
  el('form').onsubmit=e=>{e.preventDefault();save(u);};
  dialog.addEventListener('click',event=>{
   if(!current(u))return;
   const button=event.target.closest('button');
   if(!button)return;
   if(button.dataset.evidencePair){
    const [path,ref]=JSON.parse(button.dataset.evidencePair);
    choose(u,path,ref);focusAssertion();return;
   }
   switch(button.id){
    case 'ontology-evidence-refresh':read(u);break;
    case 'ontology-evidence-use':quoteSelection(u);break;
    case 'ontology-evidence-locate':locate(u);break;
    case 'ontology-evidence-prev':locate(u,-1);break;
    case 'ontology-evidence-next':locate(u,1);break;
    case 'ontology-evidence-jump':focus(el('heading'));break;
    case 'ontology-evidence-back':focusAssertion();break;
    case 'ontology-evidence-adopt':resolve(u,'adopt');break;
    case 'ontology-evidence-keep':resolve(u,'keep');break;
    case 'ontology-evidence-reset':resolve(u,'reset');break;
    case 'ontology-evidence-retry-storage':storageAction(u,false);break;
    case 'ontology-evidence-clear-storage':storageAction(u,true);break;
    case 'ontology-evidence-draft-jump':jumpToDrafts();break;
   }
  });
  dialog.addEventListener('close',()=>{
   resize.disconnect();
   if(active!==u)return;
   remember(u);persist(u);active=null;
   for(const [key,d] of u.session.entries)if(!unfinished(d))u.session.entries.delete(key);
   if(!u.session.entries.size&&!u.session.cache?.failed)sessions.delete(u.key);
   else if(!u.session.entries.has(keyOf(u.session.last||{})))u.session.last=drafts(u.session)[0];
   updateEntry(u);
   dialog.remove();
   if(u.leaving||!libraryOperationCurrent(u.context)||$('dialog[open]'))return;
   if(document.activeElement!==document.body&&document.activeElement!==u.trigger)return;
   const target=$$('[data-ontology-evidence]').find(b=>b.dataset.ontologyEvidence===u.ref)||$('#hub-query');
   if(target?.checkVisibility())focus(target);
  });
 }
 function open(ref,trigger){
  if(active||$('dialog[open]'))return;
  const key=libraryOperationKey(ref),context=libraryOperationContext(trigger);
  if(!libraryOperationCurrent(context))return;
  const session=sessions.get(key)||{entries:new Map(),choices:new Map()};
  sessions.set(key,session);
  const u=active={ref,key,context,session,trigger,dialog:shell(),asset:libraryAssets().find(a=>a.ref===ref)};
  attach(u);u.dialog.showModal();el('notice').focus({preventScroll:true});
  if(busy(u)){
   el('notice').textContent='正在等待上次保存，完成后将重新读取。';
   el('refresh').setAttribute('aria-disabled','true');
  }else read(u);
 }
 function leave(){
  if(!active)return;
  active.leaving=true;
  if(active.confirming)$('#confirm-dialog').close();
  active.dialog.close();
 }
 document.addEventListener('click',event=>{
  const trigger=event.target.closest('[data-ontology-evidence]');
  if(trigger&&!trigger.disabled)open(trigger.dataset.ontologyEvidence,trigger);
 });
 window.addEventListener('beforeunload',event=>{
  if(active&&current(active))persist(active);
  if([...sessions.values()].some(s=>s.cache?.failed==='cleanup'||drafts(s).length&&(s.cache?.failed||s.cache?.blocked))){
   event.preventDefault();event.returnValue='';
  }
 });
 window.addEventListener('pagehide',()=>{if(active&&current(active))persist(active);});
 document.addEventListener('visibilitychange',()=>{if(document.hidden&&active&&current(active))persist(active);});
 return {leave,entryLabel};
})();
function leaveOntologyEvidence(){ontologyEvidence.leave();}
