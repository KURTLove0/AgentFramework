'use strict';

// Review a quotation in its original version. This surface only reads the
// historical record. It never grants permission to reuse a retired source.
const citationSource=(()=>{
 const lifecycle={active:'已发布',expired:'已过期',future:'尚未生效',withdrawn:'已撤回'};
 let current=null;

 function button(run,index){
  const version=run.checkpoint_version??run.version;
  if(run.status!=='SUCCEEDED'||!Number.isSafeInteger(version))return '';
  return `<button type="button" class="text-button" aria-haspopup="dialog"
   id="citation-open-${esc(run.run_id)}-${index}" data-citation-source="${index}"
   data-citation-run="${esc(run.run_id)}" data-citation-version="${version}"
   aria-label="核对第 ${index} 条引用原文">${icon('file')}核对原文</button>`;
 }
 function report(run){
  const detail=state.detail;
  const record=detail?.conversation?.turns.find(turn=>turn.run_id===run)||
   (detail?.run?.run_id===run?detail.run:null);
  if(record?.status!=='SUCCEEDED')return null;
  const citations=(record.reply||record.report)?.citations;
  if(!Array.isArray(citations)||!citations.length)return null;
  return {version:record.checkpoint_version??record.version,citations,number:record.number};
 }
 function active(r){
  if(!r||current!==r||!r.dialog.open||r.scope!==runTextScope()||r.route!==state.routeVersion||
     r.hash!==location.hash||state.selected!==r.task||[401,403,404,410].includes(state.routeErrorStatus))return false;
  const live=report(r.run);
  return live?.version===r.version&&JSON.stringify(live.citations)===r.sign;
 }
 function close(r,restore=false){
  if(!r||current!==r)return;
  current=null;
  r.request?.abort();
  if(r.dialog.open)r.dialog.close();
  r.dialog.remove();
  if(!restore||r.scope!==runTextScope()||r.route!==state.routeVersion||r.hash!==location.hash||$('dialog[open]'))return;
  const entry=document.getElementById(r.opener);
  const target=entry?.checkVisibility()?entry:entry?.closest('details')?.querySelector('summary')||$('#run-detail');
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 function finish(){if(current&&!active(current))close(current);}
 function mount(r){
  const dialog=r.dialog=document.createElement('dialog');
  dialog.id='citation-source-dialog';dialog.className='structured-dialog';
  dialog.setAttribute('aria-labelledby','citation-source-title');
  dialog.setAttribute('aria-describedby','citation-source-name citation-source-state');
  dialog.innerHTML=`<section class="structured-dialog-form">
   <header class="dialog-head">
    <h2 id="citation-source-title">核对引用原文</h2>
    <span class="citation-origin">${r.number?'第 '+r.number+' 轮':''}</span>
    <select id="citation-source-select" data-no-picker aria-label="选择本轮引用" ${r.citations.length<=1?'hidden':''}>
     ${r.citations.map((_,i)=>`<option value="${i+1}">引用 ${i+1} / ${r.citations.length}</option>`).join('')}
    </select>
    <button class="icon-button" type="button" id="citation-source-dismiss" aria-label="关闭引用原文" data-close>${icon('close')}</button>
   </header>
   <div class="citation-heading" hidden>
    <h3 id="citation-source-name"></h3>
    <span id="citation-source-state"></span>
   </div>
   <div class="citation-tools" hidden>
    <div role="tablist" aria-label="查看引用资料">
     <button type="button" id="citation-source-text-tab" role="tab" aria-controls="citation-source-text">资料原文</button>
     <button type="button" id="citation-source-info-tab" role="tab" aria-controls="citation-source-info">资料信息</button>
    </div>
    <div class="citation-positions" role="group" aria-label="在原文中定位这段引文">
     <button type="button" class="text-button" id="citation-source-locate" title="回到当前引文">定位引文</button>
     <button type="button" class="icon-button" id="citation-source-prev" aria-label="上一处引文" title="上一处引文">${icon('chevron')}</button>
     <span id="citation-source-count" role="status" aria-live="polite"></span>
     <button type="button" class="icon-button" id="citation-source-next" aria-label="下一处引文" title="下一处引文">${icon('chevron')}</button>
    </div>
   </div>
   <div id="citation-source-text" class="dialog-body" tabindex="0" role="tabpanel" aria-labelledby="citation-source-text-tab" hidden></div>
   <div id="citation-source-info" class="dialog-body" tabindex="0" role="tabpanel" aria-labelledby="citation-source-info-tab" hidden></div>
   <footer class="dialog-foot">
    <div class="citation-feedback">
     <span id="citation-source-status" role="status"></span>
     <span id="citation-source-error" role="alert" hidden></span>
    </div>
    <button type="button" id="citation-source-refresh" class="button secondary">重新读取</button>
    <button type="button" id="citation-source-close" class="button secondary" data-close>关闭</button>
   </footer>
  </section>`;
  document.body.append(dialog);
  const get=r.get=id=>dialog.querySelector('#citation-source-'+id);
  r.text=get('text');r.info=get('info');r.select=get('select');
  r.select.value=String(r.index);
  r.select.addEventListener('change',()=>{
   const index=Number(r.select.value);
   if(!active(r)||!r.citations[index-1]||r.index===index)return;
   if(r.data){
    r.positions.set(r.index,{hit:r.hit,top:r.showInfo?r.beforeInfo:r.text.scrollTop});
   }
   r.index=index;
   reset(r);
   void read(r);
  });
  get('refresh').addEventListener('mousedown',event=>{
   // Let a mouse refresh keep the reader's backwards or cross-node selection.
   const selection=document.getSelection();
   if(event.button===0&&!selection?.isCollapsed&&[r.text,r.info].some(panel=>
      panel.contains(selection?.anchorNode)&&panel.contains(selection?.focusNode)))event.preventDefault();
  });
  dialog.addEventListener('close',()=>close(r,true));
  dialog.addEventListener('keydown',event=>{
   if(!event.target.matches('[role="tab"]')||event.altKey||event.metaKey||event.ctrlKey||
      !['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
   event.preventDefault();
   const info=event.key==='End'||event.key!=='Home'&&!r.showInfo;
   pane(r,info);
   get(info?'info-tab':'text-tab').focus();
  });
  dialog.addEventListener('click',event=>{
   const b=event.target.closest('button');
   if(!b||!active(r))return;
   if(b===get('refresh')&&!r.request)return void read(r);
   if(!r.data)return;
   if(b===get('info-tab')||b===get('text-tab'))return pane(r,b===get('info-tab'));
   if(b===get('locate'))return locate(r);
   if(b===get('next')||b===get('prev')){
    r.hit=(r.hit+r.offsets.length+(b===get('next')?1:-1))%r.offsets.length;
    highlight(r);
    locate(r);
   }
  });
 }
 function pane(r,info){
  if(info&&!r.showInfo)r.beforeInfo=r.text.scrollTop;
  const returning=r.showInfo&&!info&&r.data;
  r.showInfo=info;
  for(const key of ['text','info']){
   const selected=(key==='info')===info;
   const tab=r.get(key+'-tab');
   tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;
   r.get(key).hidden=!selected||!r.data;
  }
  $('.citation-positions',r.dialog).hidden=info;
  if(returning)r.text.scrollTop=r.beforeInfo;
 }
 function reset(r){
  r.data=null;r.offsets=[];r.hit=0;r.beforeInfo=0;r.metadata='';
  r.text.replaceChildren();r.info.replaceChildren();
  r.get('name').textContent=r.get('name').title=r.get('state').textContent=r.get('count').textContent='';
  $('.citation-heading',r.dialog).hidden=$('.citation-tools',r.dialog).hidden=true;
  pane(r,false);
 }
 function locate(r){
  const mark=$('mark',r.text);
  if(!mark||r.text.hidden)return;
  const box=mark.getBoundingClientRect(),container=r.text.getBoundingClientRect();
  // Leave room for the heading above a long quotation. It can be the only
  // visible difference between two occurrences of the same passage.
  const line=parseFloat(getComputedStyle(r.text).lineHeight);
  const gap=Math.min(r.text.clientHeight*.3,Math.max(line*2.85,(r.text.clientHeight-box.height)/2));
  r.text.scrollTop+=box.top-container.top-gap;
 }
 function highlight(r){
  const {text,quote}=r.data,offset=r.offsets[r.hit];
  const mark=document.createElement('mark');
  mark.textContent=quote;
  // Text nodes preserve literal CRLF, emoji and angle brackets in authored material.
  r.text.replaceChildren(text.slice(0,offset),mark,text.slice(offset+quote.length));
  const total=r.offsets.length;
  r.get('prev').hidden=r.get('next').hidden=total<2;
  r.get('count').textContent=total>1?(r.hit+1)+' / '+total:'1 处匹配';
 }
 function metadata(d,title){
  const stamp=t=>new Date(t*1000).toLocaleString('zh-CN',{hourCycle:'h23'});
  const rows=[
   ['资料名称',title],['资料版本',d.asset_ref],['可见范围',d.visibility==='PROJECT'?'工作空间共享':'仅本人'],
   ['来源',d.source_uri],['来源版本',d.source_version],
   ['生效时间',stamp(d.effective_at)],['失效时间',stamp(d.effective_until)],
   ['使用限制',d.limitations.join('\n')||'未注明'],['证据编号',d.evidence_ref],['运行编号',d.run_id],
   ['内容校验值',d.content_hash]
  ];
  return `<dl>${rows.map(([label,value])=>`<dt>${label}</dt><dd>${esc(value||'未记录')}</dd>`).join('')}</dl>`;
 }
 function verify(r,d){
  const c=r.citations[r.index-1];
  const valid=d&&d.run_id===r.run&&d.checkpoint_version===r.version&&d.index===r.index&&d.total===r.citations.length&&
   ['asset_ref','content_hash','evidence_ref','quote'].every(k=>typeof d[k]==='string'&&d[k].trim()&&d[k]===c[k])&&
   typeof d.title==='string'&&d.title.length>0&&typeof d.text==='string'&&d.text.includes(d.quote)&&
   typeof d.availability==='string'&&Object.hasOwn(lifecycle,d.availability)&&
   d.status===(d.availability==='withdrawn'?'WITHDRAWN':'PUBLISHED')&&
   ['PROJECT','PRIVATE'].includes(d.visibility)&&typeof d.source_uri==='string'&&typeof d.source_version==='string'&&
   Array.isArray(d.limitations)&&d.limitations.every(s=>typeof s==='string')&&
   Number.isFinite(d.effective_at)&&Number.isFinite(d.effective_until)&&d.effective_until>d.effective_at;
  // The same version cannot acquire a new body during a refresh.
  if(!valid||r.data&&r.data.text!==d.text)
   throw Object.assign(Error('原文与这条引用的记录不一致，请重新读取。'),{invalid:true});
 }
 function display(r,d){
  const {get}=r,fresh=!r.data;
  r.data=d;r.dialog.classList.remove('source-empty');
  $('.citation-heading',r.dialog).hidden=$('.citation-tools',r.dialog).hidden=false;
  const name=get('name'),stateLabel=get('state');
  // Older documents may have a whitespace-only title. Keep their immutable version identifiable.
  const title=d.title.trim()?d.title:d.asset_ref;
  if(name.textContent!==title)name.textContent=name.title=title;
  stateLabel.dataset.current=String(d.availability==='active');
  stateLabel.textContent='v'+d.asset_ref.split('@').pop()+' · '+lifecycle[d.availability]+
   (d.availability==='active'?'':' · 仅供核对');
  const markup=metadata(d,title);
  if(fresh||markup!==r.metadata){r.info.innerHTML=markup;r.metadata=markup;}
  if(!fresh)return;
  // Citations store literal text without a position. Count overlapping
  // matches as well and never claim to know which occurrence was intended.
  for(let i=d.text.indexOf(d.quote);i!==-1;i=d.text.indexOf(d.quote,i+1))r.offsets.push(i);
  const saved=r.positions.get(r.index);
  r.hit=Math.min(saved?.hit||0,r.offsets.length-1);
  pane(r,false);
  highlight(r);
  r.info.scrollTop=0;
  if(saved)r.text.scrollTop=saved.top;
  else locate(r);
 }
 function controls(r){
  const {get,request,data,error}=r;
  get('refresh').setAttribute('aria-disabled',String(!!request));
  get('refresh').setAttribute('aria-busy',String(!!request));
  get('refresh').textContent=error?'重试读取':'重新读取';
  get('error').hidden=!error;
  get('error').textContent=error?error+(data?' 保留上次读取的原文。':''):'';
  get('status').hidden=!!error;
  get('status').textContent=error?'':request?'正在核对引用与原文…':
   r.offsets.length>1?`原文有 ${r.offsets.length} 处相同文字，引用记录未指定位置。`:'引文与所选版本的原文一致。';
  r.dialog.classList.toggle('source-empty',!data);
 }
 async function read(r){
  if(!active(r))return;
  r.request?.abort();
  const request=r.request=new AbortController();
  const valid=()=>active(r)&&r.request===request;
  const params=new URLSearchParams({index:r.index,checkpoint_version:r.version});
  r.error='';controls(r);
  let focusText=false;
  try{
   const result=await api('/api/runs/'+encodeURIComponent(r.run)+'/citation-source?'+params,undefined,15000,true,
    {workspace:r.workspace,requireSession:true,signal:request.signal});
   if(!valid())return;
   verify(r,result);
   focusText=!r.data&&[r.get('dismiss'),r.get('refresh'),r.dialog].includes(document.activeElement);
   display(r,result);
  }catch(error){
   if(!valid())return;
   if(error.invalid||error.name==='SyntaxError'||(error.status>=400&&error.status<500&&![408,429].includes(error.status))){
    reset(r);r.positions.clear();
   }
   r.error=error.name==='TimeoutError'?'核对超时，请稍后重试。':
    error.name==='TypeError'?'暂时无法连接本地服务。':
    error.name==='SyntaxError'?'未收到完整记录，请重试。':error.message||'读取未完成。';
  }finally{
   if(valid()){
    r.request=null;controls(r);
    if(focusText)r.text.focus({preventScroll:true});
    if(r.error&&[r.get('dismiss'),r.dialog,document.body].includes(document.activeElement))r.get('refresh').focus({preventScroll:true});
   }else finish();
  }
 }
 function open(entry){
  if(current||!entry.isConnected||$('dialog[open]')||!state.selected||[401,403,404,410].includes(state.routeErrorStatus))return;
  const run=entry.dataset.citationRun,index=Number(entry.dataset.citationSource);
  const live=report(run);
  if(!live||live.version!==Number(entry.dataset.citationVersion)||!live.citations[index-1])return;
  const r=current={...live,sign:JSON.stringify(live.citations),run,index,task:state.selected,scope:runTextScope(),
   workspace:state.workspaceId,route:state.routeVersion,hash:location.hash,opener:entry.id,positions:new Map()};
  mount(r);reset(r);controls(r);
  r.dialog.showModal();r.get('dismiss').focus({preventScroll:true});
  void read(r);
 }
 document.addEventListener('click',event=>{
  const entry=event.target.closest('[data-citation-source]');
  if(entry)open(entry);
 });
 window.addEventListener('hashchange',finish);
 window.addEventListener('pagehide',()=>close(current));
 return {button,finish};
})();
