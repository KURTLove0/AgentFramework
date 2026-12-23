'use strict';
let evaluationNavigationObserver=null,evaluationNavigationNode=null;
function evaluationSectionReturn(section){return '<button type="button" id="evaluation-'+section+'-return" class="icon-button evaluation-section-return" data-evaluation-section="evaluation-section-navigation" aria-label="返回评测页内导航" title="返回页内导航">'+icon('arrow')+'</button>';}
document.addEventListener('click',event=>{const button=event.target.closest('[data-evaluation-section]');if(!button||state.view!=='evaluations')return;const target=document.getElementById(button.dataset.evaluationSection);if(!target)return;target.focus({preventScroll:true});target.scrollIntoView({block:'start',behavior:'instant'});});
function syncEvaluationHistoryNavigation(){
 const navigation=$('#evaluation-history-navigation');if(navigation===evaluationNavigationNode)return;
 evaluationNavigationObserver?.disconnect();evaluationNavigationObserver=null;evaluationNavigationNode=navigation;
 if(!navigation||typeof ResizeObserver==='undefined')return;
 const measure=()=>{if(navigation.isConnected)navigation.closest('#evaluation-history-panel').style.setProperty('--evaluation-navigation-height',(getComputedStyle(navigation).position==='sticky'?navigation.getBoundingClientRect().height:0)+'px');};
 measure();evaluationNavigationObserver=new ResizeObserver(measure);evaluationNavigationObserver.observe(navigation);
}
function evaluationHistoryControlId(id,kind='record'){return 'evaluation-history-'+kind+'-'+Array.from(String(id),character=>character.codePointAt(0).toString(16)).join('-');}
function evaluationHistoryReturnFocus(run){
 const h=state.evaluationHistory,back=h?.returnFocus;
 if(!back||h.scope!==evaluationHistoryScope()||back.run!==run||back.route!==location.hash)return null;
 return evaluationHistoryControlId(back.record,back.kind);
}
function evaluationHistoryScope(){return JSON.stringify([state.workspaceId,state.meta?.tenant,state.meta?.principal]);}
function evaluationHistoryState(){
 const scope=evaluationHistoryScope(),agent=state.selected||null,prior=state.evaluationHistory;
 if(!prior||prior.scope!==scope||prior.agent!==agent){
  const retain=prior?.scope===scope?prior:{};
  state.evaluationHistory={scope,agent,search:retain.search||'',verdict:retain.verdict||'all',period:retain.period||'window',cursor:null,stack:[],data:null,pending:false,error:'',request:0};
 }
 return state.evaluationHistory;
}
function evaluationHistoryPath(h=evaluationHistoryState()){
 return '/api/agent-evaluations?view=page&limit=50&search='+encodeURIComponent(h.search.trim())+'&verdict='+h.verdict+'&period='+h.period+(h.agent?'&agent_id='+encodeURIComponent(h.agent):'')+(h.cursor?'&cursor='+encodeURIComponent(h.cursor):'');
}
function renderEvaluationHistory(){if(state.view==='evaluations'){state.fingerprint='';render();}}
function loadEvaluationHistory({background=false,signal}={}){
 const h=evaluationHistoryState(),path=evaluationHistoryPath(h),route=state.routeVersion;
 if(background&&h.pendingPath===path&&h.route===route&&h.promise)return h.promise;
 if(background&&(h.error||h.timer))return Promise.resolve(false);
 const request=++h.request,workspace=state.workspaceId;
 const ownsPage=()=>state.view==='evaluations'&&route===state.routeVersion&&h===evaluationHistoryState()&&request===h.request;
 const current=()=>ownsPage()&&path===evaluationHistoryPath(h);
 const retryFocused=document.activeElement?.id==='evaluation-history-retry';
 // Deduplicate in-flight reads via h.promise. A silent refresh keeps the visible page interactive.
 h.pending=!background||!h.data;h.pendingPath=path;h.route=route;h.error='';if(!background){renderEvaluationHistory();if(retryFocused)$('#evaluation-history-search')?.focus({preventScroll:true});}
 h.promise=(async()=>{
  try{const data=await api(path,undefined,15000,true,{workspace,payload:undefined,signal});if(!current())return false;
   h.data=data;h.cursor=data.cursor;h.pending=false;state.evaluations=data;if(!background)renderEvaluationHistory();return true;
  }catch(error){if(!current())return false;h.error=pageReadMessage(error);h.pending=false;renderEvaluationHistory();return false;}
  finally{
   if(request===h.request){h.pending=false;h.promise=null;}
   if(!background&&ownsPage()&&state.connected)updatePageSyncLabel();
  }
 })();return h.promise;
}
function changeEvaluationHistory(action,value){
 const h=evaluationHistoryState();
 if(action==='next'&&(!h.data?.next_cursor||h.pending))return;
 if(action==='previous'&&(!h.stack.length||h.pending))return;
 if(action==='retry'){if(h.pending)return;return loadEvaluationHistory();}
 clearTimeout(h.timer);h.timer=null;h.request++;h.promise=null;
 if(['search','period','verdict'].includes(action)){h[action]=value;h.cursor=null;h.stack=[];}
 else if(action==='reset')Object.assign(h,{search:'',verdict:'all',period:'window',cursor:null,stack:[]});
 else if(action==='all-time')Object.assign(h,{period:'all',cursor:null,stack:[]});
 else if(action==='next'){h.stack.push(h.cursor);h.cursor=h.data.next_cursor;}
 else if(action==='previous')h.cursor=h.stack.pop();
 else if(action==='latest'){h.cursor=null;h.stack=[];}
 else return;
 h.data=null;h.error='';h.pending=true;
 if(action==='search'){
  renderEvaluationHistory();h.timer=setTimeout(()=>{h.timer=null;if(h===evaluationHistoryState()&&state.view==='evaluations')loadEvaluationHistory();},260);
 }else{
  const promise=loadEvaluationHistory();
  if(['next','previous','latest','reset','all-time'].includes(action)&&!$$('dialog[open]').length){
   const route=state.routeVersion,request=h.request;
   const target=action==='reset'?'evaluation-history-search':'evaluation-history-title';
   const reveal=()=>$('#'+target)?.scrollIntoView?.({block:action==='reset'?'nearest':'start',behavior:'instant'});
   $('#'+target)?.focus({preventScroll:true});reveal();
   promise.then(()=>{if(state.view==='evaluations'&&state.routeVersion===route&&state.evaluationHistory===h&&h.request===request&&document.activeElement?.id===target)reveal();});
  }
  return promise;
 }
}
function invalidateEvaluationHistory(scope){
 if(scope!==evaluationHistoryScope())return;
 const h=evaluationHistoryState();clearTimeout(h.timer);h.timer=null;h.request++;h.promise=null;h.cursor=null;h.stack=[];h.data=null;h.error='';h.pending=false;
 state.operationsRequest=(state.operationsRequest||0)+1;
}
const evaluationHistoryOperations=new Map();
function evaluationActionError(error){if(error?.name==='TimeoutError')return '等待响应超时，请核对当前结果。';if(error?.name==='TypeError'&&/fetch|network/i.test(error.message))return '连接中断，未能收到完整响应。';return error?.message||'本次读取未完成';}
function evaluationActionRoute(){return JSON.stringify([state.view,state.routeVersion,state.selected,location.hash]);}
function evaluationActionRender(scope){if(evaluationAlertScopeCurrent(scope)&&state.view==='evaluations'){state.fingerprint='';render();}}
function focusEvaluationAction(id){const e=document.getElementById(id);e?.focus({preventScroll:true});e?.scrollIntoView({block:'nearest',behavior:'instant'});}
let evaluationStatusRead=0;
async function readEvaluationOperationStatus(scope){
 const request=++evaluationStatusRead;
 const status=await api('/api/operation-status',undefined,15000,true,{workspace:scope.workspace,requireSession:true});
 if(!evaluationAlertScopeCurrent(scope)||request!==evaluationStatusRead)return;
 state.operationStatus=status;if(state.evaluations)state.evaluations.open_alert_count=status.open_alert_count;
 updateNavigationStatus();
}
function evaluationHistoryOperation(){return evaluationHistoryOperations.get(evaluationHistoryScope());}
function evaluationEvaluateControl(){
 const f=evaluationHistoryOperation(),busy=f?.phase==='pending'||f?.reading,review=f?.phase==='unconfirmed';
 return '<button id="evaluation-evaluate" type="button" class="button primary" data-operation="evaluate-history" '+(busy?'aria-disabled="true" aria-busy="true"':'')+'>'+icon('check')+(f?.phase==='pending'?'正在评测…':f?.reading?'正在读取…':review?'先核对评测结果':f?.phase==='observed'?'重新评测执行历史':'评测执行历史')+'</button>';
}
function evaluationHistoryFeedback(){
 const f=evaluationHistoryOperation();if(!f)return '';
 const title=f.phase==='pending'?'正在评测执行历史':f.phase==='confirmed'?'历史评测已完成':f.phase==='observed'?'已读取当前评测':'本次历史评测尚未确认';
 const message=f.phase==='pending'?'处理当前空间近 '+f.days+' 天已结束的执行，查看条件不改变补评范围。':f.phase==='confirmed'?'本次已评测 '+f.evaluated+' 次执行；离线与取消任务仍不计分。':f.phase==='observed'?'已读取当前结果；原请求是否完整完成仍未确认。请核对后再决定是否重新评测。':'请求可能已处理部分或全部执行。先读取当前结果，再决定下一步。';
 return '<section id="evaluation-history-feedback" class="evaluation-operation-feedback" tabindex="-1" data-phase="'+f.phase+'"><div role="status"><strong>'+title+'</strong><p>'+message+'</p>'+(f.error?'<p>'+esc(f.error)+'</p>':'')+(f.readError?'<p>评测列表或汇总读取未完成：'+esc(f.readError)+'</p>':'')+'</div><div class="toolbar">'+(f.phase!=='pending'?'<button id="evaluation-history-check" type="button" class="button secondary" data-evaluation-operation="check" '+(f.reading?'aria-disabled="true" aria-busy="true"':'')+'>'+(f.reading?'正在读取…':'读取当前评测')+'</button>':'')+(f.phase==='confirmed'||f.phase==='observed'?'<button id="evaluation-history-latest" type="button" class="button secondary" data-evaluation-history="latest">查看最新评测</button>':'')+(f.phase!=='pending'&&f.phase!=='unconfirmed'&&!f.reading?'<button id="evaluation-history-dismiss" type="button" class="text-button" data-evaluation-operation="dismiss">收起提示</button>':'')+'</div></section>';
}
async function readEvaluationHistoryOperation(f=evaluationHistoryOperation()){
 if(!f||f!==evaluationHistoryOperation()||f.reading||f.phase==='pending')return;
 const route=evaluationActionRoute(),history=evaluationHistoryState(),list=evaluationAlertInboxState();f.reading=true;f.readError='';evaluationActionRender(f.scope);
 const results=await Promise.allSettled([loadEvaluationHistory(),loadEvaluationAlerts({reusePending:false}),readEvaluationOperationStatus(f.scope)]);
 f.reading=false;if(f!==evaluationHistoryOperation()||route!==evaluationActionRoute())return;
 const errors=results.filter(r=>r.status==='rejected').map(r=>evaluationActionError(r.reason));if(state.evaluationHistory===history&&history.error)errors.push(history.error);if(evaluationAlertListCurrent(list)&&list.error)errors.push(list.error);
 f.readError=[...new Set(errors)].join('；');if(!f.readError&&f.phase==='unconfirmed'){if(results[0].value===true&&results[1].value===true){f.phase='observed';f.error='';}else f.readError='查看条件已变化，请按当前条件重新读取。';}
 const focus=document.activeElement?.id==='evaluation-history-check';evaluationActionRender(f.scope);if(focus&&!$('dialog[open]'))focusEvaluationAction('evaluation-history-feedback');
}
async function performEvaluationHistory(button){
 const scope=evaluationAlertScope(),key=evaluationHistoryScope(),prior=evaluationHistoryOperation();if(button.disabled||prior?.phase==='pending'||prior?.reading)return;
 if(prior?.phase==='unconfirmed')return readEvaluationHistoryOperation(prior);
 const route=evaluationActionRoute(),f={scope,phase:'pending',days:state.evaluations.policy.window_days,error:'',readError:'',reading:false};evaluationHistoryOperations.set(key,f);evaluationActionRender(scope);
 try{const result=await api('/api/agent-evaluations/evaluate',{},60000,true,{workspace:scope.workspace,payload:'{}'});if(!Number.isInteger(result.evaluated)||result.evaluated<0)throw Error('评测回执不完整，请核对当前结果。');f.evaluated=result.evaluated;f.phase='confirmed';}
 catch(error){f.phase='unconfirmed';f.error=evaluationActionError(error);}
 if(!evaluationAlertScopeCurrent(scope)||state.view!=='evaluations')return;
 const focus=route===evaluationActionRoute()&&!$('dialog[open]')&&(document.activeElement?.id==='evaluation-evaluate'||document.activeElement===document.body);evaluationActionRender(scope);if(focus)focusEvaluationAction('evaluation-history-feedback');
 if(f.phase==='confirmed'&&route===evaluationActionRoute())await readEvaluationHistoryOperation(f);
}
document.addEventListener('click',event=>{
 const action=event.target.closest('[data-evaluation-operation]');if(!action||state.view!=='evaluations')return;
 const f=evaluationHistoryOperation();if(!f)return;
 if(action.dataset.evaluationOperation==='check')readEvaluationHistoryOperation(f);
 if(action.dataset.evaluationOperation==='dismiss'&&!f.reading&&['confirmed','observed'].includes(f.phase)){const focus=action===document.activeElement;evaluationHistoryOperations.delete(evaluationHistoryScope());evaluationActionRender(f.scope);if(focus&&!$('dialog[open]'))$('#evaluation-evaluate')?.focus({preventScroll:true});}
});
function evaluationHistoryCard(r){
 const structural=r.assessment?.scope==='STRUCTURAL',label=r.verdict==='SIMULATED'?'离线演示不计分':r.verdict==='EXCLUDED'?'取消不计分':(structural?'结构检查 ':'业务规则检查 ')+r.score+' 分 · '+(r.verdict==='PASS'?'达标':'未达标');
 return `<article class="evaluation-history-row" data-evaluation-id="${esc(r.id)}"><div><h3><button type="button" id="${evaluationHistoryControlId(r.id)}" class="evaluation-history-title-button" data-view-evaluation="${esc(r.id)}" data-evaluation-origin="history" aria-label="查看评测明细：${esc(r.goal)}" title="${esc(r.goal)}"><span>${esc(r.goal)}</span></button></h3><p class="evaluation-history-agent field-help">${esc(r.agent_name)}</p><p class="field-help">${r.agent_revision?'Agent v'+r.agent_revision:'内置岗位'} · ${time(r.created_at,true)}</p><p class="field-help">${r.verdict==='SIMULATED'?'离线执行仅验证流程，不计入平均分。':r.verdict==='EXCLUDED'?'人工取消的任务不计入平均分。':structural?'目标达成质量尚未评估。':'依据执行时冻结的职责与客观验收规则。'}</p></div><div class="evaluation-history-actions"><span class="pill ${r.verdict==='FAIL'?'warn':r.verdict==='PASS'?'good':''}">${esc(label)}</span><a id="${evaluationHistoryControlId(r.id,'run')}" class="text-button evaluation-history-run-link" href="#/workbench/${encodeURIComponent(r.run_id)}" aria-label="查看原执行记录：${esc(r.goal)}">查看原执行记录</a></div></article>`;
}
function evaluationHistoryPager(h){
 const data=h.data;
 if(!h.stack.length&&!data?.has_more)return '';
 return `<nav class="evaluation-history-pager" id="evaluation-history-navigation" aria-label="评测历史分页">
   <button type="button" class="text-button" id="evaluation-history-first" data-evaluation-history="latest" ${h.pending||!h.stack.length?'disabled':''}>第一页</button>
   <div class="evaluation-history-page-actions">
   <button type="button" class="button secondary" id="evaluation-history-previous" data-evaluation-history="previous" ${h.pending||!h.stack.length?'disabled':''}>上一页</button><span class="evaluation-history-page-number">第 ${h.stack.length+1} 页</span>
   <button type="button" class="button secondary" id="evaluation-history-next" data-evaluation-history="next" ${h.pending||!data?.has_more?'disabled':''}>下一页</button></div>
 </nav>`;
}
function evaluationHistoryEmpty(h){
 const data=h.data;
 if(!data||h.pending||h.error)return '';
 if(data.filtered_total>0||data.newer_count>0)return `<div class="empty"><h3>当前页没有记录</h3><p>${data.filtered_total>0?'评测结论或位置已变化，仍有 '+data.filtered_total+' 条匹配记录。':'有新评测，返回第一页可重新核对筛选结果。'}</p><button type="button" class="button secondary" data-evaluation-history="latest">返回第一页</button></div>`;
 const filtered=h.search.trim()||h.verdict!=='all';
 return `<div class="empty evaluation-history-empty">
  <h3>${filtered?'没有符合条件的评测':h.period==='window'?'近期暂无评测':'暂无评测记录'}</h3>
  <p>${filtered?'可以缩短关键词或更换评测结论。':h.agent?'可以切换评测对象，查看其他智能体的记录。':'可在页面上方使用“评测执行历史”，补评已结束的执行。'}</p>
  ${h.period==='window'?'<button type="button" class="button secondary" data-evaluation-history="all-time">在全部历史中查看</button>':''}
 </div>`;
}
function evaluationHistoryPanel(){
 const h=evaluationHistoryState(),data=h.data,days=state.evaluations?.policy?.window_days;
 const filtered=h.search||h.verdict!=='all'||h.period!=='window';
 const verdicts=[['all','全部结论'],['PASS','达标'],['FAIL','未达标'],['EXCLUDED','取消不计分'],['SIMULATED','离线演示不计分']];
 const count=data?(data.reports.length?`显示 ${data.offset+1}–${data.offset+data.reports.length} / ${data.filtered_total} 条匹配`:'本页无记录')+' · 当前时间范围共 '+data.total+' 次执行':'';
 const status=h.pending?(data?'正在刷新，以下为上次读取的结果。':'正在读取评测历史…'):h.error?(data?'读取失败，以下为上次读取的结果。':'评测历史读取失败。'):data?count:'尚未读取评测历史。';
 return `<section class="panel" id="evaluation-history-panel" aria-labelledby="evaluation-history-title">
  <div class="panel-heading">
   <div><h2 id="evaluation-history-title" tabindex="-1">执行评测明细</h2><p class="field-help">选择任务目标查看最近一次评测。下方筛选只影响明细，提醒保留产生时的评测记录。</p></div>
   ${evaluationSectionReturn('history')}
  </div>
  <div class="evaluation-history-filters">
   <label for="evaluation-history-search">搜索历史<span class="evaluation-search-input">${icon('search')}<input type="search" id="evaluation-history-search" maxlength="2000" value="${esc(h.search)}" placeholder="目标、岗位、运行或评测标识"></span></label>
   <label for="evaluation-history-period">历史范围<select id="evaluation-history-period"><option value="window" ${h.period==='window'?'selected':''}>${days?'近 '+days+' 天执行':'近期窗口'}</option><option value="all" ${h.period==='all'?'selected':''}>全部历史</option></select></label>
   <label for="evaluation-history-verdict">评测结论<select id="evaluation-history-verdict">${verdicts.map(([value,name])=>`<option value="${value}" ${h.verdict===value?'selected':''}>${name}</option>`).join('')}</select></label>
   <button type="button" class="button secondary" id="evaluation-history-refresh" data-evaluation-history="retry" aria-disabled="${h.pending}" aria-busy="${h.pending}">${icon('refresh')}刷新本页</button>
  </div>
  <div class="evaluation-history-summary">
   <p class="evaluation-history-status" role="status">${status}</p>
   ${filtered?'<button type="button" id="evaluation-history-reset" class="text-button" data-evaluation-history="reset">重置历史筛选</button>':''}
  </div>
  ${h.error?`<div class="evaluation-history-error"><p class="inline-error" role="alert">${esc(h.error)}</p><div class="toolbar"><button type="button" class="button secondary" id="evaluation-history-retry" data-evaluation-history="retry">重试读取</button><button type="button" class="text-button" data-evaluation-history="latest">返回最新评测</button></div></div>`:''}
  ${!h.error&&data?.newer_count&&data.reports.length?`<p class="field-help">有 ${data.newer_count} 份新评测。<button type="button" class="text-button" data-evaluation-history="latest">查看最新评测</button></p>`:''}
  ${evaluationHistoryPager(h)}
  <div id="evaluation-history-rows" aria-busy="${h.pending}">${data?data.reports.map(evaluationHistoryCard).join('')||evaluationHistoryEmpty(h):''}</div>
 </section>`;
}
document.addEventListener('input',event=>{if(event.target.id==='evaluation-history-search'&&!event.isComposing)changeEvaluationHistory('search',event.target.value);});
document.addEventListener('compositionend',event=>{if(event.target.id==='evaluation-history-search')changeEvaluationHistory('search',event.target.value);});
document.addEventListener('keydown',event=>{
 if(event.target.id!=='evaluation-history-search'||event.isComposing||event.defaultPrevented||event.key!=='ArrowDown'||
    event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
 const history=evaluationHistoryState();
 if(history.pending||history.error||history.search!==event.target.value)return;
 const first=$('#evaluation-history-rows .evaluation-history-title-button');
 if(first){
  event.preventDefault();
  first.focus({preventScroll:true});
  first.scrollIntoView({block:'nearest',behavior:'instant'});
 }
});
document.addEventListener('change',event=>{if(event.target.id==='evaluation-history-period')changeEvaluationHistory('period',event.target.value);if(event.target.id==='evaluation-history-verdict')changeEvaluationHistory('verdict',event.target.value);});
document.addEventListener('click',event=>{const button=event.target.closest('[data-evaluation-history]');if(button)changeEvaluationHistory(button.dataset.evaluationHistory);});
document.addEventListener('click',event=>{
 if(state.view!=='evaluations'||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 const link=event.target.closest('a[href^="#/workbench/"]');if(!link)return;
 const row=link.closest('[data-evaluation-id]'),record=typeof evaluationRecordState!=='undefined'?evaluationRecordState:null;
 const identity=row?.dataset.evaluationId||(record?.origin==='history'&&link.closest('#operations-dialog')?record.identity:null);
 const h=evaluationHistoryState(),report=h.data?.reports.find(r=>r.id===identity);if(!report)return;
 // The dialog's link handler may already have changed location.hash.
 if(state.evaluationAlertList)state.evaluationAlertList.returnFocus=null;
 h.returnFocus={route:state.routeHash,run:report.run_id,record:identity,kind:row?'run':'record'};
});
