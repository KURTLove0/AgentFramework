'use strict';

let libraryInspection=null;
function libraryInspectionDialog(){
 let dialog=$('#library-record-dialog');if(dialog)return dialog;
 dialog=document.createElement('dialog');dialog.id='library-record-dialog';dialog.className='structured-dialog';dialog.setAttribute('aria-labelledby','library-record-title');
 dialog.innerHTML=`<section class="library-record-shell"><header class="dialog-head"><div><h2 id="library-record-title"></h2><p id="library-record-name"></p></div><button id="library-record-dismiss" type="button" class="icon-button" data-close aria-label="关闭记录">×</button></header><div id="library-record-toolbar" class="library-record-toolbar" hidden><label for="library-record-select"><span id="library-record-select-label">版本</span><select id="library-record-select" data-picker-search="false"></select></label><nav role="tablist" aria-label="记录阅读区域"><button id="library-record-tab-content" class="button secondary" type="button" role="tab" aria-controls="library-record-content" data-library-record-pane="content">正文</button><button id="library-record-tab-audit" class="button secondary" type="button" role="tab" aria-controls="library-record-audit" data-library-record-pane="audit">版本与审计</button></nav></div><div class="library-record-body"><p id="library-record-notice" tabindex="-1" role="status"></p><div class="library-record-panels" hidden><section id="library-record-content" role="tabpanel" aria-labelledby="library-record-tab-content"><details id="library-record-meta"><summary>来源、适用范围与完整标题</summary><div id="library-record-metadata"></div></details><div id="library-record-reading" tabindex="0" role="region"></div></section><section id="library-record-audit" role="tabpanel" aria-labelledby="library-record-tab-audit" hidden><div id="library-record-audit-list"></div><details id="library-record-raw"><summary>完整原始记录 JSON</summary><pre id="library-record-json" tabindex="0" role="region" aria-label="完整原始记录 JSON"></pre></details></section></div></div><footer class="dialog-foot"><button id="library-record-close" type="button" class="button secondary" data-close>关闭记录</button><button id="library-record-refresh" type="button" class="button secondary">重新读取</button></footer></section>`;
 document.body.append(dialog);libraryCompare.install(dialog);
 // Native pointer focus on a button collapses a text selection before
 // click. Give refresh keyboard focus without dropping the reviewer's place.
 $('#library-record-refresh',dialog).addEventListener('mousedown',event=>{
  const selection=document.getSelection(),panels=$('.library-record-panels',dialog);
  if(event.button!==0||selection?.isCollapsed||!panels.contains(selection?.anchorNode)||!panels.contains(selection?.focusNode))return;
  event.preventDefault();event.currentTarget.focus({preventScroll:true});
 });
 dialog.addEventListener('close',()=>{if(dialog.open)return;const view=libraryInspection;if(!view)return;libraryInspection=null;clearLibraryInspectionRecords(view);
  if(view.kind==='preview'){
   $('#library-record-close').textContent='关闭记录';$('#library-record-refresh').hidden=false;
   if(assetSaveCurrent(view.session)&&view.trigger.isConnected)view.trigger.focus({preventScroll:true});
  }else restoreLibraryInspectionEntry(view);});
 dialog.addEventListener('click',event=>{const pane=event.target.closest('[data-library-record-pane]'),version=event.target.closest('[data-library-record-version]');if(pane){setLibraryInspectionPane(pane.dataset.libraryRecordPane);return;}if(version){selectLibraryInspectionVersion(version.dataset.libraryRecordVersion,true);return;}if(event.target.closest('#library-record-refresh'))readLibraryInspection(libraryInspection);});
 dialog.addEventListener('change',event=>{if(event.target.id==='library-record-select')selectLibraryInspectionVersion(event.target.value);});
 dialog.addEventListener('keydown',event=>{if(!event.target.closest('[data-library-record-pane]')||event.isComposing||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();
  const tabs=$$('[data-library-record-pane]',dialog).filter(t=>!t.hidden);
  const index=tabs.findIndex(t=>t.dataset.libraryRecordPane===libraryInspection.pane);
  const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+tabs.length+(event.key==='ArrowRight'?1:-1))%tabs.length;
  setLibraryInspectionPane(tabs[next].dataset.libraryRecordPane);tabs[next].focus({preventScroll:true});
 });
 return dialog;
}
function libraryInspectionCurrent(view){return view&&libraryInspection===view&&view.dialog.open&&libraryScopeCurrent(view.scope)&&state.view===view.view&&location.hash===view.route&&state.routeVersion===view.routeVersion;}
function libraryInspectionRecords(view){return view.kind==='history'?(view.data?.versions||[]).slice().sort((a,b)=>b.version-a.version):(view.data?.evaluations||[]).slice().reverse();}
function libraryInspectionRecord(view){return libraryInspectionRecords(view).find(item=>(view.kind==='history'?item.ref:item.id)===view.selected);}
function rememberLibraryInspection(view){
 if(!view?.displayKey)return;const position=view.positions.get(view.displayKey)||{},reading=$('#library-record-reading'),audit=$('#library-record-audit'),selection=document.getSelection();
 if(reading.checkVisibility()){position.top=reading.scrollTop;position.left=reading.scrollLeft;position.text=reading.textContent;if(selection&&!selection.isCollapsed&&selection.anchorNode===reading.firstChild&&selection.focusNode===reading.firstChild)position.selection=[selection.anchorOffset,selection.focusOffset];else if(document.activeElement===reading)position.selection=null;}
 if(audit.checkVisibility()){position.auditTop=audit.scrollTop;position.rawTop=$('#library-record-json').scrollTop;}
 position.meta=$('#library-record-meta').open;if($('#library-record-metadata').checkVisibility())position.metaTop=$('#library-record-metadata').scrollTop;position.raw=$('#library-record-raw').open;view.positions.set(view.displayKey,position);
}
function restoreLibraryInspectionReading(view){
 const position=view.positions.get(view.selected)||{},reading=$('#library-record-reading'),audit=$('#library-record-audit');$('#library-record-meta').open=Boolean(position.meta);$('#library-record-metadata').scrollTop=position.metaTop||0;$('#library-record-raw').open=Boolean(position.raw);
 if(reading.checkVisibility()){const selection=document.getSelection();if(position.selection&&position.text===reading.textContent&&reading.firstChild?.nodeType===Node.TEXT_NODE&&selection?.isCollapsed)selection.setBaseAndExtent(reading.firstChild,position.selection[0],reading.firstChild,position.selection[1]);reading.scrollTop=position.top||0;reading.scrollLeft=position.left||0;}
 if(audit.checkVisibility()){audit.scrollTop=position.auditTop||0;$('#library-record-json').scrollTop=position.rawTop||0;}
}
function libraryInspectionHTML(element,markup){if(element.recordHTML!==markup){element.innerHTML=markup;element.recordHTML=markup;}}
function libraryInspectionText(element,text){if(element.textContent!==text)element.textContent=text;}
function libraryVersionMetadata(record){return `<p class="library-record-full-title">${esc(record.title)}</p><dl>${fact('资料版本','v'+record.version)}${fact('来源',record.source_uri,true)}${fact('来源版本',assetSourceVersion(record))}${fact('适用范围',record.visibility==='PRIVATE'?'仅本人':'当前空间共享')}${fact('生效时间',time(record.effective_at,true))}${fact('有效至',time(record.effective_until,true))}</dl>`;}
function libraryVersionAudit(view,record){
 const events=view.data.events.filter(event=>event.version===record.version),labels={created:'创建资料',DRAFT:'创建草稿',REVIEW:'提交审核',PUBLISHED:'发布资料',WITHDRAWN:'撤回资料','retrospective.deposited':'从复盘沉淀',evaluated:'离线评测'};
 return `<h3>v${record.version} 的生命周期事件</h3><ol class="library-event-list">${events.map(event=>`<li><strong>${esc(labels[event.event]||event.event)}</strong><p>${time(event.time,true)} · ${esc(event.actor)}</p></li>`).join('')||'<li>此版本尚无生命周期事件。</li>'}</ol><h3>版本记录 · ${libraryInspectionRecords(view).length}</h3><div class="library-version-list">${libraryInspectionRecords(view).map(item=>`<button type="button" class="library-version-entry" id="library-record-version-${item.version}" data-library-record-version="${esc(item.ref)}" ${item.ref===record.ref?'aria-current="true"':''}><strong>v${item.version} · ${esc(assetStatuses[item.status]||item.status)}${item.ref===view.ref?' · 打开时所选版本':''}</strong><span>${esc(item.title)}</span></button>`).join('')}</div>`;
}
function libraryEvaluationContent(record){
 const cases=record.cases||[],sources=record.sources||[],passed=cases.filter(item=>item.passed).length;
 return `<h3>${record.passed?'评测通过':'评测未通过'}</h3><p>${time(record.created_at,true)} · ${esc(record.actor||'未记录评测人')}</p><dl>${fact('检查用例',passed+' / '+cases.length+' 项通过')}${fact('来源记录',sources.length+' 项')}${fact('外部模型调用',record.live_model_calls??'未记录')}${fact('历史写入重放',record.historical_write_replays??'未记录')}</dl><p>离线评测核对记录中的来源与检查规则，不授予业务权限，也不证明经验适用于所有任务。</p><p class="field-help">在“来源与用例”中查看各项依据；发布需要在目录中另行操作。</p>`;
}
function libraryEvaluationAudit(record){
 const names={'complete-deliverable':'完整交付','empty-deliverable':'空交付','forged-citation':'伪造引用','forged-answer':'无依据回答',normal:'正常流程','response-lost':'响应丢失',unverifiable:'无法核对','tampered-draft':'草稿被修改',denied:'未获授权','premature-finish':'提前结束'};
 return `<h3>来源记录</h3><div class="library-evaluation-sources">${(record.sources||[]).map((item,index)=>`<article><h4>来源 ${index+1} · ${item.consistent?'核对一致':'核对不一致'}</h4><p>原运行结果：${esc(typeof labels!=='undefined'?labels[item.outcome]||item.outcome:item.outcome)}</p><a class="button secondary" href="#/runs/${encodeURIComponent(item.run_id)}">查看原始运行</a></article>`).join('')||'<p>未记录来源。</p>'}</div><h3>检查用例</h3><p class="field-help">反例用例用于检验异常是否被识别。“符合预期”表示整体结果符合该用例的判断标准；各项检查仍保留原始通过或未通过结果。</p><div class="library-evaluation-cases">${(record.cases||[]).map((item,index)=>`<article><h4>${index+1}. ${esc(names[item.scenario]||item.scenario)} · ${item.passed?'符合预期':'不符合预期'}</h4><p>${item.kind==='counterexample'?'反例用例':'正常用例'}</p>${item.checks?`<ul>${Object.entries(item.checks).map(([name,passed])=>`<li>${esc(typeof checkLabels!=='undefined'?checkLabels[name]||name:name)}：${passed?'通过':'未通过'}</li>`).join('')}</ul>`:''}${item.status?`<p>用例结果：${esc(typeof labels!=='undefined'?labels[item.status]||item.status:item.status)}</p>`:''}${item.write_calls!==undefined?`<p>用例写入调用 ${esc(item.write_calls)} 次</p>`:''}</article>`).join('')||'<p>未记录检查用例。</p>'}</div>`;
}
function clearLibraryInspectionRecords(view){
 libraryCompare.reset(view);
 view.data=null;view.name='';view.positions.clear();view.displayKey='';
 for(const id of ['select','metadata','reading','audit-list','json','name']){
  const node=$('#library-record-'+id);
  node.replaceChildren();node.recordHTML=null;
  node.removeAttribute('aria-label');node.removeAttribute('title');
 }
}
function renderLibraryInspection(view){
 if(libraryInspection!==view)return;rememberLibraryInspection(view);const history=view.kind==='history',record=libraryInspectionRecord(view),records=libraryInspectionRecords(view),name=history?record?.title||view.name:view.name;
 libraryInspectionText($('#library-record-title'),history?'资料版本与审计':'经验评测记录');libraryInspectionText($('#library-record-name'),name||view.ref);$('#library-record-name').title=name||view.ref;
 const notice=$('#library-record-notice'),message=view.error?(view.data?'未能重新读取，以下仍是上次读取的记录。':'读取未完成。')+' '+view.error:view.busy?(view.data?'正在重新读取，已有记录仍可查看。':'正在读取记录…'):!record?'此版本尚无评测记录。':view.warning||'';
 libraryInspectionText(notice,message);notice.hidden=!message;notice.classList.toggle('inline-error',Boolean(view.error));notice.setAttribute('role',view.error?'alert':'status');
 $('#library-record-toolbar').hidden=!record;$('.library-record-panels',view.dialog).hidden=!record;$('.library-record-body',view.dialog).setAttribute('aria-busy',String(view.busy));
 const refresh=$('#library-record-refresh');refresh.setAttribute('aria-disabled',String(view.busy));refresh.setAttribute('aria-busy',String(view.busy));refresh.textContent=view.busy?'正在读取…':view.error?'重试读取':'重新读取';
 if(!record)return;
 $('#library-record-tab-compare').hidden=!history||records.length<2;
 $('#library-record-select-label').textContent=view.pane==='compare'?'目标':history?'版本':'评测';const select=$('#library-record-select'),options=records.map((item,index)=>`<option value="${esc(history?item.ref:item.id)}">${history?'v'+item.version+' · '+(assetStatuses[item.status]||item.status):'第 '+(records.length-index)+' 次 · '+(item.passed?'通过':'未通过')}</option>`).join('');libraryInspectionHTML(select,options);select.value=view.selected;
 $('#library-record-tab-content').textContent=history?'正文':'评测结果';$('#library-record-tab-audit').textContent=history?'版本与审计':'来源与用例';
 for(const pane of ['content','audit','compare']){const selected=view.pane===pane;$('#library-record-'+pane).hidden=!selected;$('#library-record-tab-'+pane).setAttribute('aria-selected',String(selected));$('#library-record-tab-'+pane).tabIndex=selected?0:-1;}
 libraryCompare.render(view,record,records);
 const reading=$('#library-record-reading');reading.classList.toggle('is-prose',history);reading.classList.toggle('mono',history&&['PREFERENCE','ONTOLOGY'].includes(record.kind));reading.setAttribute('aria-label',history?record.title+' · v'+record.version+' 正文':'评测结果');$('#library-record-meta').hidden=!history;
 if(history){libraryInspectionHTML($('#library-record-metadata'),libraryVersionMetadata(record));libraryInspectionText(reading,assetVersionContent(record));reading.recordHTML=null;libraryInspectionHTML($('#library-record-audit-list'),libraryVersionAudit(view,record));}
 else{libraryInspectionHTML(reading,libraryEvaluationContent(record));libraryInspectionHTML($('#library-record-audit-list'),libraryEvaluationAudit(record));}
 libraryInspectionText($('#library-record-json'),JSON.stringify(view.data,null,2));view.displayKey=view.selected;restoreLibraryInspectionReading(view);
}
function setLibraryInspectionPane(pane){const view=libraryInspection;if(!libraryInspectionCurrent(view))return;rememberLibraryInspection(view);if(!['content','audit','compare'].includes(pane)||$('#library-record-tab-'+pane).hidden)return;view.pane=pane;renderLibraryInspection(view);}
function selectLibraryInspectionVersion(key,showContent=false){
 const view=libraryInspection;if(!libraryInspectionCurrent(view)||!libraryInspectionRecords(view).some(item=>(view.kind==='history'?item.ref:item.id)===key))return;rememberLibraryInspection(view);view.selected=key;if(showContent)view.pane='content';renderLibraryInspection(view);if(showContent)$('#library-record-reading').focus({preventScroll:true});
}
async function readLibraryInspection(view){
 if(!libraryInspectionCurrent(view)||view.busy||view.kind==='preview')return;const request=++view.request;view.busy=true;view.error='';view.warning='';renderLibraryInspection(view);
 try{
  const path=view.kind==='history'?'/api/knowledge/assets/'+encodeURIComponent(view.ref)+'/history':'/api/experiences/'+encodeURIComponent(view.ref)+'/evaluations',data=await api(path,undefined,15000,true,{workspace:view.scope.workspace,requireSession:true});
  if(!libraryInspectionCurrent(view)||view.request!==request)return;
  if(view.kind==='history'){
   const visible=new Set(data.versions.map(item=>item.ref));
   if(!visible.has(view.ref)||!visible.has(view.selected))
    throw Object.assign(Error('所选版本不在返回的可读记录中，请重新核对。'),{status:404});
   for(const key of view.positions.keys())if(!visible.has(key))view.positions.delete(key);
   if(visible.size<2&&view.pane==='compare'){
    view.warning='只有一个可读版本，已返回正文。';
    view.pane='content';libraryCompare.reset(view);
   }
  }
  view.data=data;if(view.kind==='evaluation'&&!data.evaluations.some(item=>item.id===view.selected))view.selected=data.evaluations.at(-1)?.id||'';
 }catch(error){
  if(libraryInspectionCurrent(view)&&view.request===request){
   if([401,403,404,410].includes(error.status))clearLibraryInspectionRecords(view);
   view.error=error.name==='TimeoutError'?'读取超时，请重试。':error.name==='TypeError'?'无法连接本地服务，请检查连接后重试。':error.message;
  }
 }
 finally{if(libraryInspectionCurrent(view)&&view.request===request){view.busy=false;const focused=document.activeElement?.id;renderLibraryInspection(view);if(['library-record-notice','library-record-refresh'].includes(focused))(view.error||!libraryInspectionRecord(view)?$('#library-record-notice'):focused==='library-record-refresh'?$('#library-record-refresh'):view.pane==='compare'?$('#library-record-tab-compare'):$('#library-record-reading')).focus({preventScroll:true});}}
}
// Local review does not assign a version to unsaved text, fetch a record,
// or change the underlying editor's draft or recovery state.
function openAssetComparison(trigger,base,payload){
 const dialog=libraryInspectionDialog();
 if(dialog.open||!assetSaveCurrent())return;
 const target={...payload,ref:null},session=assetDialogState.session;
 const view={dialog,kind:'preview',session,scope:libraryScope(),route:location.hash,routeVersion:state.routeVersion,
  view:state.view,pane:'compare',selected:null,trigger,bases:new Map([[null,base.ref]]),positions:new Map()};
 libraryInspection=view;
 $('#library-record-title').textContent='核对本次修改';
 const name=$('#library-record-name');
 name.textContent=name.title=target.title||base.title;
 $('#library-record-notice').hidden=true;$('#library-record-toolbar').hidden=true;
 $('.library-record-panels',dialog).hidden=false;
 $('.library-record-body',dialog).setAttribute('aria-busy','false');
 $('#library-record-content').hidden=$('#library-record-audit').hidden=true;
 $('#library-record-compare').hidden=false;
 $('#library-record-refresh').hidden=true;$('#library-record-close').textContent='返回编辑';
 dialog.showModal();
 libraryCompare.render(view,target,[base,target]);
 $('#library-record-close').focus({preventScroll:true});
}
async function openLibraryInspection(button,kind,compare=false){
 if(button.disabled||$('dialog[open]'))return;const ref=compare?button.dataset.assetCompare:kind==='history'?button.dataset.assetHistory:button.dataset.experienceEvaluation,asset=libraryAssets().find(item=>item.ref===ref),dialog=libraryInspectionDialog();
 const view={dialog,kind,ref,name:asset?.title||state.libraryFeedback?.ref===ref&&state.libraryFeedback.title||ref,selected:kind==='history'?ref:'',scope:libraryScope(),view:state.view,route:location.hash,routeVersion:state.routeVersion,trigger:button.id,attribute:compare?'data-asset-compare':kind==='history'?'data-asset-history':'data-experience-evaluation',pane:compare?'compare':'content',bases:new Map(),data:null,error:'',busy:false,request:0,positions:new Map(),displayKey:null};
 $('#library-record-close').textContent='关闭记录';$('#library-record-refresh').hidden=false;
 libraryInspection=view;renderLibraryInspection(view);dialog.showModal();$('#library-record-notice').focus({preventScroll:true});await readLibraryInspection(view);
}
function restoreLibraryInspectionEntry(view){
 if(!libraryScopeCurrent(view.scope)||state.view!==view.view||location.hash!==view.route||state.routeVersion!==view.routeVersion||$('dialog[open]'))return;const active=document.activeElement;if(active!==document.body&&!view.dialog.contains(active))return;
 const target=(view.trigger?document.getElementById(view.trigger):null)||$$('['+view.attribute+']').find(element=>element.getAttribute(view.attribute)===view.ref&&element.checkVisibility())||document.getElementById('library-asset-'+view.ref)||$('#hub-query');if(target?.checkVisibility()){target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',behavior:'instant'});}
}
$('#asset-dialog').addEventListener('close',()=>{
 const view=libraryInspection;
 if(view?.kind==='preview'&&!assetSaveCurrent(view.session))view.dialog.close();
});
window.addEventListener('hashchange',()=>{const view=libraryInspection;if(view?.dialog.open&&!libraryInspectionCurrent(view))view.dialog.close();});
