'use strict';

// A comparison is anchored to two readable revisions, never to their list indices.
const libraryCompare=(()=>{
 const get=id=>document.getElementById('library-compare-'+id);
 const option=item=>item.ref===null?'本页编辑':'v'+item.version+' · '+(assetStatuses[item.status]||item.status);
 function install(dialog){
  const toolbar=$('#library-record-toolbar',dialog);
  toolbar.insertAdjacentHTML('afterbegin',`
   <label id="library-compare-picker" for="library-compare-base" hidden>
    <span>基准</span><select id="library-compare-base" data-picker-search="false"></select>
   </label>
   <button id="library-compare-swap" class="icon-button" type="button" aria-label="对调基准与目标版本" title="对调版本" hidden>
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h17l-4-4M21 16H4l4 4"/></svg>
   </button>`);
  $('nav',toolbar).insertAdjacentHTML('beforeend',`<button class="button secondary" id="library-record-tab-compare" type="button" role="tab" data-library-record-pane="compare" aria-controls="library-record-compare" hidden>版本对比</button>`);
  $('.library-record-panels',dialog).insertAdjacentHTML('beforeend',`
   <section id="library-record-compare" role="tabpanel" aria-labelledby="library-record-tab-compare" hidden>
    <div class="library-compare-tools">
     <div id="library-compare-modes" role="group" aria-label="对比内容">
      <button id="library-compare-text" type="button" aria-controls="library-compare-columns">正文</button>
      <button id="library-compare-meta" type="button" aria-controls="library-compare-fields">资料信息</button>
     </div>
     <div class="message-history-jump">
      <span id="library-compare-position" data-difference-position role="status"></span>
      <button class="icon-button" type="button" id="library-compare-prev" aria-label="上一处正文改动" title="上一处改动">${icon('arrow')}</button>
      <button class="icon-button" type="button" id="library-compare-next" aria-label="下一处正文改动" title="下一处改动">${icon('arrow')}</button>
     </div>
    </div>
    <div id="library-compare-columns" class="message-change-grid">
     ${['before','after'].map(side=>`<div class="message-history-field">
      <div id="library-compare-${side}-label"></div>
      <div class="message-history-text" id="library-compare-${side}" tabindex="0" role="region" aria-labelledby="library-compare-${side}-label"></div>
     </div>`).join('')}
    </div>
    <div id="library-compare-fields" role="region" aria-label="资料信息对比" tabindex="0" hidden></div>
   </section>`);
  dialog.addEventListener('change',event=>{
   const view=libraryInspection;
   if(event.target!==get('base')||!libraryInspectionCurrent(view))return;
   const ref=event.target.value;
   if(ref!==view.selected&&view.data.versions.some(v=>v.ref===ref)){
    view.bases.set(view.selected,ref);
    renderLibraryInspection(view);
   }
  });
  dialog.addEventListener('click',event=>{
   const view=libraryInspection,button=event.target.closest('button');
   if(!button||!libraryInspectionCurrent(view)||view.pane!=='compare'||!view.comparison)return;
   const r=view.comparison;
   if(button===get('swap')){
    view.bases.set(r.base,view.selected);
    selectLibraryInspectionVersion(r.base);
   }else if(button===get('next')||button===get('prev')){
    moveMessageDifference(r,button===get('next')?1:-1);
   }else if(button===get('text')||button===get('meta')){
    show(r,button===get('meta'));
   }
  });
 }

 function pickBase(target,records){
  // Records are descending. A superseded version might not be readable.
  return records.find(v=>v.ref===target.supersedes)||
   records.find(v=>v.version<target.version)||records.at(-1);
 }
 function fieldRows(base,target){
  const scope=v=>v==='PRIVATE'?'仅本人':'当前工作空间共享';
  const definitions=[
   ['title','标题'],['visibility','适用范围',scope],
   ['source_uri','来源'],['source_version','来源版本'],
   ['effective_at','生效时间'],['effective_until','有效至'],
   ['content.limitations','使用限制',v=>v.length?v.map((line,i)=>(i+1)+'. '+line).join('\n'):'未设置'],
   ['critical','关键资料',v=>v?'是':'否'],['standard_ref','执行标准'],['conflict_key','冲突标识']
  ];
  const rows=[];
  for(const [key,label,format] of definitions){
   const read=record=>{
    if(key==='content.limitations')return Array.isArray(record.content?.limitations)?record.content.limitations:undefined;
    // New assets receive these defaults in the save endpoint.
    if(key==='critical')return record.critical??false;
    if(key==='conflict_key'||key==='standard_ref')return record[key]??'';
    return record[key];
   };
   const a=read(base),b=read(target),changed=JSON.stringify(a)!==JSON.stringify(b);
   if(!changed&&!a&&!['source_uri','source_version','effective_at'].includes(key))continue;
   const display=value=>{
    if(value===null||value===undefined||value==='')return '未设置';
    if(key==='effective_at'||key==='effective_until'){
     const stamp=n=>n===0?new Date(0).toLocaleString('zh-CN'):time(n,true);
     return stamp(value)+(changed&&stamp(a)===stamp(b)?' ('+value+')':'');
    }
    return format?format(value):String(value);
   };
   rows.push({key,label,changed,left:display(a),right:display(b)});
  }
  return rows.sort((a,b)=>Number(b.changed)-Number(a.changed));
 }
 function showFields(r,base,target){
  const cells=r.rows.map(row=>`<tr data-field="${row.key}" data-changed="${row.changed}">
    <th scope="row">${row.label}${row.changed?'<small>有改动</small>':''}</th>
    <td>${esc(row.left)}</td><td>${esc(row.right)}</td></tr>`).join('');
  libraryInspectionHTML(get('fields'),`<table aria-label="两个版本的资料信息"><thead><tr><th scope="col">字段</th><th scope="col">基准 · v${base.version}</th><th scope="col">${target.ref===null?'本页编辑':'目标 · v'+target.version}</th></tr></thead><tbody>${cells}</tbody></table>`);
 }
 function show(r,meta){
  const text=get('text'),fields=get('fields'),columns=get('columns');
  const count=r.diff.ranges.length,changes=r.rows.filter(row=>row.changed).length;
  const heading=count?(r.diff.coarse?'正文有改动':'正文 '+count+' 处'):'正文相同';
  const fieldHeading=changes?'资料信息 '+changes+' 项':'资料信息相同';
  libraryInspectionText(text,heading);libraryInspectionText(get('meta'),fieldHeading);
  const switching=r.meta!==meta;
  r.meta=meta;
  text.setAttribute('aria-pressed',String(!meta));get('meta').setAttribute('aria-pressed',String(meta));
  columns.hidden=meta;fields.hidden=!meta;
  get('prev').hidden=get('next').hidden=meta||count<2;
  if(meta)libraryInspectionText(get('position'),changes?'有改动的字段在前':'资料信息相同');
  else if(!count)libraryInspectionText(get('position'),changes?'正文相同':'正文和资料信息均相同');
  else if(switching||!get('position').textContent){
   moveMessageDifference(r,0);
  }
 }
 function clear(view){
  view.comparison?.resize?.disconnect();
  view.comparison=null;
  for(const side of ['before','after']){
   const field=get(side);
   field.removeEventListener('scroll',recordMessageFieldScroll);
   field.replaceChildren();get(side+'-label').textContent='';
  }
  libraryInspectionHTML(get('fields'),'');
  get('position').textContent='';
  get('modes').hidden=get('columns').hidden=get('fields').hidden=true;
  get('prev').hidden=get('next').hidden=true;
 }
 function reset(view){
  clear(view);view.bases.clear();
  libraryInspectionHTML(get('base'),'');
  get('picker').hidden=get('swap').hidden=true;
  view.dialog.classList.remove('is-comparing');
 }
 function render(view,record,records){
  const comparing=view.pane==='compare',panel=$('#library-record-compare');
  view.dialog.classList.toggle('is-comparing',comparing);
  get('picker').hidden=get('swap').hidden=!comparing||view.kind==='preview';
  if(!comparing){
   if(view.comparison&&[view.comparison.base,view.comparison.target].some(ref=>!records.some(v=>v.ref===ref)))clear(view);
   return;
  }
  const others=records.filter(v=>v.ref!==record.ref);
  if(!view.bases.has(record.ref))view.bases.set(record.ref,pickBase(record,others).ref);
  const base=others.find(v=>v.ref===view.bases.get(record.ref));
  const select=get('base');
  libraryInspectionHTML(select,(base?'':'<option value="" disabled>请选择版本</option>')+
   others.map(v=>`<option value="${esc(v.ref)}">${esc(option(v))}</option>`).join(''));
  select.value=base?.ref||'';get('swap').disabled=!base;
  if(!base){
   clear(view);
   get('position').textContent='基准版本已不可用，请重新选择基准版本。';
   return;
  }
  const before=assetVersionContent(base),after=assetVersionContent(record);
  const old=view.comparison,changed=!old||old.base!==base.ref||old.target!==record.ref||old.before!==before||old.after!==after;
  if(changed){
   clear(view);
   // Very large structured ontologies are displayed in full, with one
   // coarse interval instead of constructing unbounded grapheme arrays.
   const diff=before!==after&&Math.max(before.length,after.length)>48000?
    {ranges:[{before:[0,before.length],after:[0,after.length]}],coarse:true}:messageEditRanges(before,after);
   const r=view.comparison={panel,base:base.ref,target:record.ref,before,after,diff,index:0};
   for(const side of ['before','after']){
    const field=get(side);
    fillMessageHistoryField(field,r[side],diff.ranges,side);
    field.classList.toggle('mono',['PREFERENCE','ONTOLOGY'].includes(record.kind));
    field.scrollTop=0;
   }
   watchMessageMarks(r,()=>libraryInspectionCurrent(view)&&view.comparison===r&&view.pane==='compare'&&!r.meta);
  }
  const r=view.comparison;
  libraryInspectionText(get('before-label'),'基准 · '+option(base));
  libraryInspectionText(get('after-label'),'目标 · '+option(record));
  get('modes').hidden=false;
  r.rows=fieldRows(base,record);
  showFields(r,base,record);
  if(changed)get('fields').scrollTop=0;
  show(r,r.meta??(!r.diff.ranges.length&&r.rows.some(row=>row.changed)));
 }
 return {install,render,reset,fieldRows};
})();
