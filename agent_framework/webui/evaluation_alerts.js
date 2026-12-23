'use strict';
const evaluationAlertWrites=new Set(),evaluationAlertOperations=new Map();
let evaluationAlertNavigationObserver=null,evaluationAlertNavigationNode=null;
function syncEvaluationAlertNavigation(){
 const navigation=$('#evaluation-alert-navigation');if(navigation===evaluationAlertNavigationNode)return;
 evaluationAlertNavigationObserver?.disconnect();evaluationAlertNavigationObserver=null;evaluationAlertNavigationNode=navigation;
 if(!navigation||typeof ResizeObserver==='undefined')return;
 const measure=()=>{if(navigation.isConnected)navigation.closest('#evaluation-alert-inbox').style.setProperty('--evaluation-alert-navigation-height',(getComputedStyle(navigation).position==='sticky'?navigation.getBoundingClientRect().height:0)+'px');};
 measure();evaluationAlertNavigationObserver=new ResizeObserver(measure);evaluationAlertNavigationObserver.observe(navigation);
}
function evaluationAlertControlId(id,kind='record'){return 'evaluation-alert-'+kind+'-'+Array.from(String(id),character=>character.codePointAt(0).toString(16)).join('-');}
function evaluationAlertReturnFocus(run){
 const list=state.evaluationAlertList,back=list?.returnFocus;
 if(!back||!evaluationAlertScopeCurrent(list.scope)||back.run!==run||back.route!==location.hash)return null;
 return back.control;
}
function focusEvaluationAlert(id){
 const target=$('#'+id);target?.focus({preventScroll:true});target?.scrollIntoView?.({block:id==='evaluation-alert-title'?'start':'nearest',behavior:'instant'});
}

function evaluationAlertScope(){return {workspace:state.workspaceId,tenant:state.meta?.tenant,principal:state.meta?.principal};}
function evaluationAlertScopeCurrent(scope){const current=evaluationAlertScope();return Object.keys(current).every(key=>scope[key]===current[key]);}
function evaluationAlertInboxState(){
 const agent=state.selected||null,status=state.evaluationAlertStatus||'open';
 let list=state.evaluationAlertList;
 if(!list||!evaluationAlertScopeCurrent(list.scope)||list.agent!==agent||list.status!==status)state.evaluationAlertList=list={scope:evaluationAlertScope(),agent,status,cursor:null,stack:[],data:null,pending:false,error:'',request:0,expanded:new Set()};
 return list;
}
function evaluationAlertListCurrent(list){return state.evaluationAlertList===list&&evaluationAlertScopeCurrent(list.scope)&&list.agent===(state.selected||null)&&list.status===(state.evaluationAlertStatus||'open');}
function renderEvaluationAlerts(list){if(evaluationAlertListCurrent(list)&&state.view==='evaluations'){state.fingerprint='';render();}}
async function loadEvaluationAlerts({reusePending=true,interactive=false,background=false,signal}={}){
 const list=evaluationAlertInboxState(),route=state.routeVersion;
 if(reusePending&&list.pending&&list.route===route&&list.promise)return list.promise;
 // Keep the recovery button in place. An explicit read, filter change or
 // return visit can retry after a failed read on this page.
 if(background&&list.error&&list.route===route)return false;
 const request=++list.request,cursor=list.cursor;list.route=route;list.pending=true;list.interactive=interactive;list.error='';
 const current=()=>state.view==='evaluations'&&route===state.routeVersion&&evaluationAlertListCurrent(list)&&request===list.request&&cursor===list.cursor;
 const promise=(async()=>{
  try{
   const url='/api/agent-alerts?status='+list.status+(list.agent?'&agent_id='+encodeURIComponent(list.agent):'')+(cursor?'&cursor='+encodeURIComponent(cursor):'');
   const data=await api(url,undefined,15000,true,{workspace:list.scope.workspace,payload:undefined,signal});
   if(!current()||signal?.aborted)return false;list.data=data;list.dataCursor=cursor;
   for(const f of evaluationAlertOperations.values())if(f.phase==='confirmed'&&evaluationAlertScopeCurrent(f.scope))f.listError='';
   return true;
  }catch(error){if(current()&&!signal?.aborted)list.error=pageReadMessage(error);return false;}
  finally{
   if(request===list.request)list.pending=false;
   if(!background&&current()&&state.connected)updatePageSyncLabel();
  }
 })();list.promise=promise;return promise;
}
async function changeEvaluationAlerts(action,value){
 let list=evaluationAlertInboxState();captureEvaluationAlertDetails(list);
 if(action==='status'){if(!['open','acknowledged','all'].includes(value))return;state.evaluationAlertStatus=value;state.evaluationAlertList=null;list=evaluationAlertInboxState();}
 else if(list.pending&&list.interactive)return;
 else if(action==='next'){if(!list.data?.has_more)return;list.stack.push(list.cursor);list.cursor=list.data.next_cursor;}
 else if(action==='previous'){if(!list.stack.length)return;list.cursor=list.stack.pop();}
 else if(action==='latest'){list.cursor=null;list.stack=[];}
 else if(action!=='retry')return;
 const pending=loadEvaluationAlerts({reusePending:false,interactive:true}),request=list.request,route=location.hash,routeVersion=state.routeVersion;
 renderEvaluationAlerts(list);
 const focus=action==='status'?'evaluation-alert-filter-'+value:'evaluation-alert-title';
 if(state.view==='evaluations'&&!$$('dialog[open]').length)focusEvaluationAlert(focus);
 const applied=await pending;
 if(evaluationAlertListCurrent(list)&&request===list.request&&state.view==='evaluations'&&location.hash===route&&state.routeVersion===routeVersion){renderEvaluationAlerts(list);if(document.activeElement?.id===focus)focusEvaluationAlert(focus);}
 return applied;
}
function evaluationAlertContext(list){return JSON.stringify([list.scope,list.agent,list.status,list.cursor]);}
function captureEvaluationAlertDetails(list){
 const inbox=$('#evaluation-alert-inbox');if(inbox?.dataset?.alertContext!==evaluationAlertContext(list))return;
 for(const detail of inbox.querySelectorAll('details[data-alert-detail]')){if(detail.open)list.expanded.add(detail.dataset.alertDetail);else list.expanded.delete(detail.dataset.alertDetail);}
}
function evaluationAlertCard(a,list){
 const operation=evaluationAlertOperation(a.id),pending=evaluationAlertWrites.has(JSON.stringify([list.scope,a.id]))||operation?.reading,message=String(a.message||''),flat=message.replace(/\s+/g,' ').trim(),chars=Array.from(flat),preview=chars.slice(0,160).join('')+(chars.length>160?'…':'');
 return '<article class="operations-item evaluation-alert-row '+(a.acknowledged_at==null?'operations-warning':'')+'" data-alert-id="'+esc(a.id)+'"><div><div class="evaluation-alert-heading"><strong>'+esc(a.agent_name)+'</strong><span class="pill warn">'+esc(a.score)+' 分 / 阈值 '+esc(a.threshold)+'</span></div><p class="field-help">产生于 '+time(a.created_at,true)+(a.acknowledged_at==null?'':' · 确认于 '+time(a.acknowledged_at,true))+'</p><p class="evaluation-alert-message">'+esc(preview)+'</p><details class="evaluation-alert-reasons" data-alert-detail="'+esc(a.id)+'" '+(list.expanded.has(a.id)?'open':'')+' data-key="'+esc(evaluationAlertControlId(a.id,'reasons'))+'"><summary id="'+esc(evaluationAlertControlId(a.id,'reasons'))+'">完整提醒与原因 · '+a.reasons.length+' 项</summary><p class="evaluation-reading" id="'+evaluationAlertControlId(a.id,'agent')+'" tabindex="0" role="region" aria-label="完整智能体名称">'+esc(a.agent_name)+'</p><p class="evaluation-alert-original evaluation-reading" id="'+evaluationAlertControlId(a.id,'message')+'" tabindex="0" role="region" aria-label="完整提醒">'+esc(message)+'</p><div class="evaluation-reading" id="'+evaluationAlertControlId(a.id,'reading')+'" tabindex="0" role="region" aria-label="完整提醒原因"><ul>'+a.reasons.map(reason=>'<li>'+esc(reason)+'</li>').join('')+'</ul></div></details><div class="evaluation-alert-links"><a id="'+evaluationAlertControlId(a.id,'run')+'" class="text-button" href="#/workbench/'+encodeURIComponent(a.run_id)+'">查看运行与证据 '+icon('arrow')+'</a><button id="'+evaluationAlertControlId(a.id)+'" type="button" class="text-button" data-view-evaluation="'+esc(a.evaluation_id)+'">查看此提醒的评测记录</button>'+(a.acknowledged_at==null?'<button id="acknowledge-'+esc(a.id)+'" type="button" class="button secondary" data-acknowledge-alert="'+esc(a.id)+'" '+(pending?'aria-disabled="true" aria-busy="true"':'')+'>'+(pending?'正在处理…':operation?.phase==='unconfirmed'?'核对已阅状态':'确认已阅')+'</button>':'<span class="pill">已确认</span>')+'</div></div></article>';
}
function evaluationReadingNodes(element){const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT),nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);return nodes;}
function captureEvaluationReading(){
 const selection=document.getSelection();return $$('#content .evaluation-reading').filter(e=>e.checkVisibility()).map(e=>{const nodes=evaluationReadingNodes(e),anchor=nodes.indexOf(selection?.anchorNode),focus=nodes.indexOf(selection?.focusNode);return {id:e.id,text:e.textContent,top:e.scrollTop,left:e.scrollLeft,selection:!$('dialog[open]')&&selection&&!selection.isCollapsed&&anchor>=0&&focus>=0?[anchor,selection.anchorOffset,focus,selection.focusOffset]:null};});
}
function restoreEvaluationReading(saved){
 for(const item of saved||[]){const e=document.getElementById(item.id);if(!e?.checkVisibility()||e.textContent!==item.text)continue;const selection=document.getSelection();if(item.selection&&!$('dialog[open]')&&selection?.isCollapsed){const n=evaluationReadingNodes(e),[a,ao,f,fo]=item.selection;if(n[a]&&n[f]&&ao<=n[a].length&&fo<=n[f].length){const top=scrollY;selection.setBaseAndExtent(n[a],ao,n[f],fo);window.scrollTo({top,behavior:'instant'});}}e.scrollTop=item.top;e.scrollLeft=item.left;}
}
function evaluationAlertInbox(){
 // A failed refresh can keep the last page, but a failed page turn must
 // never present the previous page's reminders under the new cursor.
 const list=evaluationAlertInboxState(),data=list.dataCursor===list.cursor?list.data:null,counts=list.data?.counts;captureEvaluationAlertDetails(list);
 const feedback=evaluationAlertOperationNotices();
 const filters=[['open','未确认'],['acknowledged','已确认'],['all','全部']];
 const controls=filters.map(([value,name])=>`<button id="evaluation-alert-filter-${value}" type="button" class="button" aria-controls="evaluation-alert-rows" aria-pressed="${list.status===value}" data-alert-status="${value}">${name} <span>${counts?counts[value]:'…'}</span></button>`).join('');
 const waiting=list.pending&&(list.interactive||!data),range=waiting?'正在读取提醒…':list.error?'本页提醒读取失败':data?'第 '+(list.stack.length+1)+' 页 · 本页 '+data.alerts.length+' 条 / 共 '+counts[list.status]+' 条':'尚未读取提醒';
 const pager='<nav id="evaluation-alert-navigation" class="evaluation-alert-pager" aria-label="提醒分页"><p role="status">'+range+'</p><div class="toolbar"><button id="evaluation-alert-first" type="button" class="text-button" data-alert-page="latest" '+(!list.cursor||waiting?'disabled':'')+'>返回最新提醒</button><button id="evaluation-alert-previous" type="button" class="button secondary" data-alert-page="previous" '+(list.stack.length&&!waiting?'':'disabled')+'>上一页</button><button id="evaluation-alert-next" type="button" class="button secondary" data-alert-page="next" '+(data?.has_more&&!waiting&&!list.error?'':'disabled')+'>下一页</button></div></nav>';
 let body;
 if(!data&&!list.error)body='<p class="evaluation-alert-state" role="status">正在读取提醒…</p>';
 else if(list.error){
  body='<div class="evaluation-alert-state" role="status"><p>提醒读取失败：'+esc(list.error)+(data?.alerts.length?' 以下为上次读取的提醒。':'')+'</p><div class="toolbar"><button id="evaluation-alert-retry" type="button" class="button primary" data-alert-page="retry">重试本页</button><button id="evaluation-alert-restart" type="button" class="button secondary" data-alert-page="latest">返回最新提醒</button></div></div>';
  if(data)body+=data.alerts.map(a=>evaluationAlertCard(a,list)).join('');
 }
 else{
  const empty=list.cursor?'当前页已没有符合条件的提醒，可返回上一页或查看最新提醒。':list.status==='open'?'当前范围没有未确认提醒。已确认记录仍可查看。':'当前范围没有符合条件的提醒。';
  body=(list.pending?'<p class="evaluation-alert-state" role="status">正在同步，以下为上次读取的提醒。</p>':'')+data.alerts.map(a=>evaluationAlertCard(a,list)).join('');
  if(!data.alerts.length)body+='<p class="evaluation-alert-state evaluation-alert-empty">'+icon(!list.cursor&&list.status==='open'?'check':'inbox')+'<span>'+empty+'</span></p>';
 }
 return `<section id="evaluation-alert-inbox" data-alert-context="${esc(evaluationAlertContext(list))}" class="panel operations-alerts" aria-labelledby="evaluation-alert-title">
  <div class="panel-heading">
   <div><h2 id="evaluation-alert-title" tabindex="-1">基础标准提醒</h2><p class="field-help">确认已阅会保留评测与执行记录，不代表问题已经解决。</p></div>
   <div class="segmented-control evaluation-alert-filters" role="group" aria-label="按确认状态筛选提醒">${controls}</div>
   ${evaluationSectionReturn('alert')}
  </div>
  ${feedback}${list.stack.length||data?.has_more?pager:'<p class="sr-only" role="status">'+range+'</p>'}
  <div id="evaluation-alert-rows" aria-busy="${waiting}">${body}</div>
 </section>`;
}
function evaluationAlertOperationKey(identity,scope=evaluationAlertScope()){return JSON.stringify([scope,identity]);}
function evaluationAlertOperation(identity){return evaluationAlertOperations.get(evaluationAlertOperationKey(identity));}
function evaluationAlertOperationNotices(){
 return [...evaluationAlertOperations.values()].filter(f=>evaluationAlertScopeCurrent(f.scope)&&(f.phase!=='pending'||!state.evaluationAlertList?.data?.alerts.some(a=>a.id===f.identity))).map(f=>{
  const title=f.phase==='pending'?'正在确认已阅':f.phase==='confirmed'?'提醒已确认':f.phase==='observed'?'读取时仍未确认已阅':'已阅确认尚未核实';
  const message=f.phase==='pending'?'正在保存，请稍候。':f.phase==='confirmed'?'原评测与执行记录已保留；确认已阅不代表问题已经解决。':f.phase==='observed'?'读取时尚未确认，原请求仍可能在处理。可再次核对，或重新确认已阅。':'响应未能确认是否保存成功，请先核对这条提醒的状态。';
  const pending=f.phase==='pending'||f.reading,id=evaluationAlertControlId(f.identity,'feedback');
  return '<section class="evaluation-alert-feedback evaluation-operation-feedback" id="'+id+'" tabindex="-1" data-alert-operation="'+esc(f.identity)+'" data-phase="'+f.phase+'"><div role="status"><strong>'+title+'</strong><p class="evaluation-operation-context">'+esc(f.record?.agent_name||'所选提醒')+'</p><p class="field-help">产生于 '+time(f.record?.created_at,true)+(f.record?.score!=null?' · '+esc(f.record.score)+' 分':'')+'</p><p>'+message+'</p>'+(f.error?'<p>'+esc(f.error)+'</p>':'')+(f.listError||f.statusError?'<p>'+(f.phase==='confirmed'?'提醒已确认；':'核对读取未完成；')+'列表或汇总读取失败，可重试读取。'+esc([f.listError,f.statusError].filter(Boolean).join('；'))+'</p>':'')+'</div><div class="toolbar">'+(f.phase!=='pending'?'<button id="'+evaluationAlertControlId(f.identity,'check')+'" type="button" class="button secondary" data-alert-operation-check="'+esc(f.identity)+'" '+(f.reading?'aria-disabled="true" aria-busy="true"':'')+'>'+(f.reading?'正在核对…':f.phase==='confirmed'?'重新读取提醒':'核对已阅状态')+'</button>':'')+(f.phase==='observed'?'<button id="'+evaluationAlertControlId(f.identity,'retry')+'" type="button" class="button secondary" data-acknowledge-alert="'+esc(f.identity)+'" '+(pending?'aria-disabled="true"':'')+'>重新确认已阅</button>':'')+(f.record?.evaluation_id?'<button type="button" class="text-button" data-view-evaluation="'+esc(f.record.evaluation_id)+'">查看对应评测记录</button>':'')+(!pending&&['confirmed','observed'].includes(f.phase)?'<button type="button" class="text-button" data-alert-operation-dismiss="'+esc(f.identity)+'">收起提示</button>':'')+'</div></section>';
 }).join('');
}
function applyEvaluationAlertReceipt(f,receipt){
 if(!evaluationAlertScopeCurrent(f.scope)||state.view!=='evaluations')return null;
 const list=evaluationAlertInboxState(),records=list.data?.alerts||[],index=records.findIndex(a=>a.id===f.identity),record=records[index],neighbor=list.status==='open'?(records[index+1]||records[index-1]):record;
 if(record&&record.acknowledged_at==null){list.request++;list.pending=false;state.operationsRequest=(state.operationsRequest||0)+1;record.acknowledged_at=receipt.acknowledged_at;list.data.counts.open=Math.max(0,list.data.counts.open-1);list.data.counts.acknowledged++;if(list.status==='open')list.data.alerts=records.filter(a=>a.id!==f.identity);}
 return neighbor?evaluationAlertControlId(neighbor.id):'evaluation-alert-title';
}
async function refreshEvaluationAlertOperation(f){
 const route=evaluationActionRoute(),list=evaluationAlertInboxState();
 const results=await Promise.allSettled([loadEvaluationAlerts({reusePending:false}),readEvaluationOperationStatus(f.scope)]);
 if(!evaluationAlertScopeCurrent(f.scope)||route!==evaluationActionRoute())return;
 if(evaluationAlertListCurrent(list))f.listError=list.error||'';
 f.statusError=results[1].status==='rejected'?evaluationActionError(results[1].reason):'';
}
async function readEvaluationAlertOperation(f){
 if(!f||evaluationAlertOperation(f.identity)!==f||f.reading||f.phase==='pending')return;
 const route=evaluationActionRoute(),rowFocused=document.activeElement?.id==='acknowledge-'+f.identity;f.reading=true;f.error='';evaluationActionRender(f.scope);if(rowFocused&&!$('dialog[open]'))focusEvaluationAction(evaluationAlertControlId(f.identity,'feedback'));
 try{
  if(f.phase!=='confirmed'){
   const record=await api('/api/agent-alerts/'+encodeURIComponent(f.identity),undefined,15000,true,{workspace:f.scope.workspace,payload:undefined});
   if(record.id!==f.identity)throw Error('返回的提醒与本次选择不一致，请重新核对。');
   f.record=record;f.phase=record.acknowledged_at==null?'observed':'confirmed';if(f.phase==='confirmed')applyEvaluationAlertReceipt(f,record);
  }
  if(evaluationAlertScopeCurrent(f.scope)&&route===evaluationActionRoute())await refreshEvaluationAlertOperation(f);
 }catch(error){f.error=evaluationActionError(error);}
 finally{
  f.reading=false;if(evaluationAlertScopeCurrent(f.scope)&&state.view==='evaluations'){
   const focus=route===evaluationActionRoute()&&document.activeElement?.id===evaluationAlertControlId(f.identity,'check');evaluationActionRender(f.scope);if(focus&&!$('dialog[open]'))focusEvaluationAction(evaluationAlertControlId(f.identity,'feedback'));
  }
 }
}
async function acknowledgeEvaluationAlert(button){
 const source=button.id,identity=button.dataset.acknowledgeAlert,scope=evaluationAlertScope(),key=evaluationAlertOperationKey(identity,scope),prior=evaluationAlertOperation(identity),route=evaluationActionRoute();
 if(button.disabled||evaluationAlertWrites.has(key)||prior?.reading)return;
 if(prior?.phase==='unconfirmed')return readEvaluationAlertOperation(prior);
 if(prior?.phase==='confirmed')return;
 for(const [oldKey,old] of evaluationAlertOperations)if(evaluationAlertScopeCurrent(old.scope)&&old.phase==='confirmed'&&!old.reading&&!old.listError&&!old.statusError)evaluationAlertOperations.delete(oldKey);
 const f={identity,scope,phase:'pending',record:prior?.record||evaluationAlertInboxState().data?.alerts.find(a=>a.id===identity),reading:false,error:'',listError:'',statusError:''};
 evaluationAlertOperations.set(key,f);state.evaluationAlertFeedback=f;evaluationAlertWrites.add(key);evaluationActionRender(scope);
 let nextFocus=null;
 try{
  const receipt=await api('/api/agent-alerts/'+encodeURIComponent(identity)+'/acknowledge',{},15000,true,{workspace:scope.workspace,payload:'{}'});
  if(receipt.id!==identity||!Number.isFinite(receipt.acknowledged_at))throw Error('确认回执不完整，请核对提醒状态。');
  f.phase='confirmed';f.reading=evaluationAlertScopeCurrent(scope)&&route===evaluationActionRoute();const following=applyEvaluationAlertReceipt(f,receipt);
  if(evaluationAlertScopeCurrent(scope)&&state.view==='evaluations'){
   const focus=route===evaluationActionRoute()&&Boolean(source)&&document.activeElement?.id===source;evaluationActionRender(scope);if(focus&&!$('dialog[open]')){nextFocus=following;focusEvaluationAlert(nextFocus);}
   if(route===evaluationActionRoute()){f.reading=true;await refreshEvaluationAlertOperation(f);}
  }
 }catch(error){if(f.phase==='confirmed')f.listError=evaluationActionError(error);else{f.phase='unconfirmed';f.error=evaluationActionError(error);}}
 finally{
  f.reading=false;evaluationAlertWrites.delete(key);
  if(evaluationAlertScopeCurrent(scope)&&state.view==='evaluations'){
   const focus=route===evaluationActionRoute()&&(Boolean(source)&&document.activeElement?.id===source||nextFocus&&document.activeElement?.id===nextFocus);evaluationActionRender(scope);
   if(focus&&!$('dialog[open]')){if(f.phase==='unconfirmed'||f.listError||f.statusError)focusEvaluationAction(evaluationAlertControlId(identity,'feedback'));else if(nextFocus)focusEvaluationAlert($('#'+nextFocus)?nextFocus:'evaluation-alert-title');}
  }
 }
}
document.addEventListener('click',event=>{
 const check=event.target.closest('[data-alert-operation-check]');if(check){readEvaluationAlertOperation(evaluationAlertOperation(check.dataset.alertOperationCheck));return;}
 const dismiss=event.target.closest('[data-alert-operation-dismiss]');if(!dismiss)return;
 const f=evaluationAlertOperation(dismiss.dataset.alertOperationDismiss);if(!f||f.reading||!['confirmed','observed'].includes(f.phase))return;
 const focus=dismiss===document.activeElement;evaluationAlertOperations.delete(evaluationAlertOperationKey(f.identity));if(state.evaluationAlertFeedback===f)state.evaluationAlertFeedback=null;evaluationActionRender(f.scope);if(focus&&!$('dialog[open]'))focusEvaluationAlert('evaluation-alert-filter-'+evaluationAlertInboxState().status);
});
document.addEventListener('click',event=>{
 const status=event.target.closest('[data-alert-status]');if(status){changeEvaluationAlerts('status',status.dataset.alertStatus);return;}
 const page=event.target.closest('[data-alert-page]');if(page)changeEvaluationAlerts(page.dataset.alertPage);
});

document.addEventListener('click',event=>{
 if(state.view!=='evaluations'||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 const link=event.target.closest('a[href^="#/workbench/"]');if(!link)return;
 const row=link.closest('[data-alert-id]'),record=typeof evaluationRecordState!=='undefined'?evaluationRecordState:null,list=state.evaluationAlertList;
 if(!list||!evaluationAlertScopeCurrent(list.scope))return;
 const alert=row?list.data?.alerts.find(a=>a.id===row.dataset.alertId):record?.origin==='alert'&&link.closest('#operations-dialog')?list.data?.alerts.find(a=>a.evaluation_id===record.identity):null;
 if(!alert)return;
 captureEvaluationAlertDetails(list);
 list.returnFocus={route:state.routeHash,run:alert.run_id,control:evaluationAlertControlId(alert.id,row?'run':'record')};
 if(state.evaluationHistory)state.evaluationHistory.returnFocus=null;
});
