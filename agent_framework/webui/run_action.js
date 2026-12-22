'use strict';
let runActionContext=null;
function runActionDetail(detail=state.detail){return detail?.conversation?.current||detail;}
function runActionCurrent(record){return record===runActionContext&&$('#confirm-dialog').open&&$('#confirm-submit').onclick===record.handler&&record.workspace===state.workspaceId&&record.tenant===state.meta?.tenant&&record.principal===state.meta?.principal&&record.route===state.routeVersion&&record.selected===state.selected;}
function runActionReady(action,detail){
 const run=detail?.run;if(!run||terminal.has(run.status))return false;
 if(action==='cancel')return !run.cancellation?.pending||Boolean(run.cancellation?.error);
 if(action==='revoke')return Boolean(detail.grant?.valid&&detail.permissions?.revoke_token);
 return run.status==='WAITING_AUTH'&&!run.cancellation?.pending&&!detail.permissions?.request&&Boolean(detail.permissions?.grant_token&&pendingRunWrite(run)?.args);
}
function runActionOrder(incoming,previous=state.detail){
 if(!previous||!incoming)return 0;
 const before=previous.conversation,after=incoming.conversation;
 if(before&&after&&before.id===after.id){
  if(before.snapshot_format===1&&after.snapshot_format===1&&typeof taskChatOrder==='function')return taskChatOrder(before,after);
  if(before.revision!==after.revision)return Math.sign(after.revision-before.revision);
  const a=before.active_run_id||runActionDetail(previous)?.run?.run_id,b=after.active_run_id||runActionDetail(incoming)?.run?.run_id;
  if(a!==b){const oldTurn=before.turns?.find(t=>t.run_id===a),newTurn=after.turns?.find(t=>t.run_id===b);if(oldTurn&&newTurn)return Math.sign(newTurn.number-oldTurn.number);}
 }
 const a=runActionDetail(previous),b=runActionDetail(incoming);if(!a?.run||a.run.run_id!==b?.run?.run_id)return 0;
 // Checkpoints and event sequences advance even when the wall clock moves back.
 const version=(b.run.version||0)-(a.run.version||0),events=(b.events?.at(-1)?.seq||0)-(a.events?.at(-1)?.seq||0);
 if(version||events)return Math.sign(version||events);
 const ac=a.run.cancellation,bc=b.run.cancellation,generation=(bc?.generation||0)-(ac?.generation||0);
 if(generation)return Math.sign(generation);
 if(Boolean(ac)!==Boolean(bc))return bc?1:-1;
 if(ac&&bc){if(ac.pending!==bc.pending)return bc.pending?-1:1;if(Boolean(ac.error)!==Boolean(bc.error))return bc.error?1:-1;}
 return Number(terminal.has(b.run.status))-Number(terminal.has(a.run.status));
}
function runActionOlder(incoming){return runActionOrder(incoming)<0;}
function selectRunDetail(incoming,previous=state.detail,streaming=false){
 const withArchive=chosen=>{
  const other=chosen===incoming?previous:incoming;
  let merged=typeof mergeTaskArchive==='function'?mergeTaskArchive(chosen,other):chosen;
  if(typeof mergeTaskName==='function')merged=mergeTaskName(merged,other);
  if(typeof mergeTaskFavorite==='function')merged=mergeTaskFavorite(merged,other);
  if(typeof mergeReplyReads==='function')merged=mergeReplyReads(merged,other);
  return typeof mergeReplyMarks==='function'?mergeReplyMarks(merged,other):merged;
 };
 const order=runActionOrder(incoming,previous);if(order<0)return withArchive(previous);if(order>0)return withArchive(incoming);
 if(previous?.conversation&&incoming?.conversation?.id===previous.conversation.id){
  const before=previous.conversation,after=incoming.conversation;
  if(typeof taskChatShouldPreserve==='function'?taskChatShouldPreserve(before,after,streaming):before.updated_at>after.updated_at)return withArchive(previous);
 }
 return withArchive(incoming);
}
function applyRunActionDetail(record,detail){
 if(!runActionCurrent(record))return false;
 if(detail?.run?.run_id!==record.selected&&detail?.conversation?.id!==record.selected)throw Error('返回的任务记录不匹配');
 if(runActionOlder(detail))return false;
 state.runMutationRevision=(state.runMutationRevision||0)+1;state.detail=selectRunDetail(detail);state.fingerprint='';render();return true;
}
function runActionCopy(record){
 const r=record.detail.run;
 if(record.action==='grant'){
  if(record.detail.permissions?.authorized)return ['确认继续运行','本次写入已有授权。确认后将沿用原授权继续执行，授权到期时间不变。','确认继续'];
  return ['授权并继续运行','确认后，任务会尝试写入下方报告草稿并核对写入结果。','授权并继续'];
 }
 if(record.action==='revoke')return ['撤销写入授权','撤销后，新的写入需要重新授权。已经开始的操作仍会继续核对，已有草稿会保留。','撤销授权'];
 const stopping=r.cancellation?.pending&&r.cancellation?.error;
 const note=r.status==='CREATED'?'取消后，任务将不再启动。':r.status==='WAITING_AUTH'&&!record.detail.permissions?.request?'取消后，任务将停止。已生成的报告和运行记录会保留。':r.task.execution_mode==='direct'?'停止当前模型调用，保留已收到的输出和运行记录。':'当前操作返回后会先核对结果再停止。已创建的草稿和运行记录会保留。';
 return [stopping?'重试停止运行':'取消当前运行',note,stopping?'重试停止':'确认取消'];
}
function runActionGoal(goal){
 const text=String(goal||''),short=text.trim().replace(/\s+/g,' '),chars=Array.from(short);
 if(chars.length<=62&&short===text)return `<p class="action-goal-short">${esc(text)}</p>`;
 return `<details class="action-goal"><summary><span>${esc(chars.slice(0,62).join(''))}${chars.length>62?'…':''}</span><span class="action-goal-toggle">完整要求</span></summary>
  <div tabindex="0" id="run-action-goal" role="region" aria-label="完整任务要求">${esc(text)}</div>
 </details>`;
}
function runActionReport(report){
 if(!report)return '';
 const fields=Object.keys(sections).filter(key=>report.sections?.[key]!=null);
 const level=report.risk_level;
 return `<section class="action-report" aria-label="本次写入的报告">
  <div class="action-report-head">
   <h3>${esc(report.title||'评估报告草稿')}</h3>
   ${level?`<span class="pill ${level==='HIGH'?'bad':level==='MEDIUM'?'warn':level==='LOW'?'good':''}">${esc(reportRiskName(level))}</span>`:''}
  </div>
  ${fields.length?`<details id="run-action-report">
   <summary>预览报告正文</summary>
   <div class="action-report-body" tabindex="0" role="region" aria-label="准备写入的报告正文">
    ${fields.map(key=>`<h4>${esc(sections[key])}</h4><p>${esc(report.sections[key])}</p>`).join('')}
    ${report.limitations?.length?`<h4>说明</h4><p>${esc(report.limitations.join('\n'))}</p>`:''}
   </div>
  </details>`:''}
 </section>`;
}
function runProposalDetails(pending){
 if(!pending?.args)return '<p class="inline-error">未读到待写入的参数，请核对当前状态。</p>';
 return `<details id="run-action-proposal">
  <summary id="run-action-proposal-summary">审查工具参数</summary>
  <dl class="facts action-technical">${fact('工具',pending.tool_ref,true)}${fact('操作编号',pending.logical_id,true)}${fact('参数摘要',pending.args_hash,true)}</dl>
  <div class="action-find" role="search" aria-label="查找工具参数">
   <label>${icon('search')}<input id="run-args-query" type="search" maxlength="200" autocomplete="off" placeholder="查找字段或内容" aria-label="查找字段或内容" aria-controls="run-action-args" aria-describedby="run-args-count"></label>
   <span id="run-args-count" role="status"></span>
   <button class="icon-button" type="button" id="run-args-prev" aria-label="上一处匹配" title="上一处匹配（Shift + Enter）" disabled>${icon('chevron')}</button>
   <button class="icon-button" type="button" id="run-args-next" aria-label="下一处匹配" title="下一处匹配（Enter）" disabled>${icon('chevron')}</button>
  </div>
  <pre id="run-action-args" tabindex="0" role="region" aria-label="待审查工具参数">${json(pending.args)}</pre>
 </details>`;
}
function runActionScope(record,note){
 const detail=record.detail,r=detail.run,task=r.task,grant=record.action==='grant';
 const pending=grant?pendingRunWrite(r):null,args=pending?.args,resource=pending?.resource;
 const agent=r.snapshot.agent_profile?.name||r.snapshot.agent.identity.name;
 const change=args?.change_id??(task.execution_mode==='direct'?null:task.change_id);
 const operation=grant?(pending?runToolName(pending.tool_ref):'写入操作待核对'):agent;
 const workspace=state.workspaces?.find(item=>item.id===record.workspace)?.name||record.workspace;
 const expires=record.action==='revoke'||detail.permissions?.authorized?detail.grant?.expires_at:null;
 return `<section id="run-action-scope" class="confirm-scope" aria-label="审查操作范围">
  <div class="action-context"><h3>${esc(operation)}</h3>${statusPill(runDisplayStatus(detail))}</div>
  <p class="confirm-copy">${esc(note)}</p>
  <dl class="facts action-target">
   ${fact('项目',args?.project_id??resource?.project_id??task.project_id,true)}
   ${fact('环境',resource?.environment??task.environment,true)}
   ${change?fact('变更',change,true):''}${args?.source_version!=null?fact('来源版本',args.source_version,true):''}
   ${expires?fact('授权到期',time(expires,true)):''}
   ${fact('工作空间',workspace)}${fact('执行身份',task.principal,true)}
  </dl>
  ${grant?runActionReport(args?.report)+runProposalDetails(pending):''}
  <div class="action-task">
   <h4>任务要求</h4>${runActionGoal(task.goal)}
   <dl class="facts">${grant?fact('执行智能体',agent):''}${fact('运行 ID',r.run_id,true)}</dl>
  </div>
 </section>`;
}
function clearRunArgumentMarks(){
 globalThis.CSS?.highlights?.delete('run-argument-match');
}
function setupRunArgumentSearch(record){
 const root=record.scopeNode,input=$('#run-args-query',root);
 if(!input)return;
 const pre=$('#run-action-args',root),prev=$('#run-args-prev',root),next=$('#run-args-next',root),count=$('#run-args-count',root);
 const find=$('.action-find',root);
 const source=pre.textContent;
 let hits=[],index=0,capped=false,composing=false,compositionEnded=0,top=0,query='';
 const show=()=>{
  clearRunArgumentMarks();
  prev.disabled=next.disabled=hits.length<2;
  count.textContent=!query?'':hits.length?(index+1)+' / '+hits.length+(capped?'+':''):'无匹配';
  if(!hits.length){pre.scrollTop=top;return;}
  const match=hits[index],range=document.createRange();
  range.setStart(pre.firstChild,match.start);range.setEnd(pre.firstChild,match.end);
  if(globalThis.CSS?.highlights&&typeof Highlight==='function')CSS.highlights.set('run-argument-match',new Highlight(range));
  else document.getSelection()?.setBaseAndExtent(pre.firstChild,match.start,pre.firstChild,match.end);
  const body=$('#confirm-body'),edge=body.getBoundingClientRect(),bar=find.getBoundingClientRect();
  const rect=pre.getBoundingClientRect(),height=Math.min(pre.clientHeight,body.clientHeight-bar.height-32);
  if(bar.top<edge.top||rect.bottom>edge.bottom)body.scrollTop+=bar.top-edge.top-8;
  pre.scrollTop+=range.getBoundingClientRect().top-pre.getBoundingClientRect().top-Math.max(20,height/3);
  const end=range.getBoundingClientRect().bottom;
  if(end>edge.bottom)body.scrollTop+=end-edge.bottom+12;
 };
 const search=()=>{
  if(composing||!runActionCurrent(record)||query===input.value.trim())return;
  if(!query)top=pre.scrollTop;
  query=input.value.trim();({hits,capped}=taskSearchOffsets(source,query));index=0;show();
 };
 const move=step=>{if(hits.length){index=(index+step+hits.length)%hits.length;show();}};
 prev.addEventListener('click',()=>move(-1));next.addEventListener('click',()=>move(1));
 input.addEventListener('input',search);
 input.addEventListener('compositionstart',()=>{composing=true;});
 input.addEventListener('compositionend',()=>{composing=false;compositionEnded=Date.now();search();});
 input.addEventListener('keydown',event=>{
  if(composing||event.isComposing||event.keyCode===229)return;
  if(event.key==='Escape'&&input.value){event.preventDefault();event.stopPropagation();input.value='';search();}
  if(event.key==='Enter'){
   event.preventDefault();
   if(Date.now()-compositionEnded>150)move(event.shiftKey?-1:1);
  }
 });
}
// A read can change which turn is active. Never retarget a confirmation to another run.
function runActionMatches(action,reviewed,current){
 if(!reviewed||!current||reviewed.run.run_id!==current.run.run_id||!runActionReady(action,current))return false;
 if(action==='cancel')return reviewed.run.cancellation?.generation===current.run.cancellation?.generation;
 const token=action+'_token';
 return reviewed.permissions?.[token]===current.permissions?.[token];
}
function runActionReviewMessage(record,latest){
 const request=latest.permissions?.request;
 if(latest.run.run_id!==record.detail.run.run_id)return '任务已进入另一轮。请关闭窗口，回到任务查看当前运行。';
 if(terminal.has(latest.run.status))return '本次运行已结束，可关闭窗口查看结果。';
 if(latest.run.cancellation?.pending&&!latest.run.cancellation.error)return '停止请求已保存，正在处理。';
 if(record.action==='revoke'&&!latest.grant?.valid)return '当前授权已失效或已撤销，无需重复提交。';
 if(record.action==='grant'&&request)return request.error||'授权已保存，'+(request.state==='RUNNING'?'正在执行。':'正在排队。')+'无需再次授权。';
 if(record.action==='grant'&&latest.permissions?.authorized)return '本次写入已有授权。请核对执行进度，确认需要继续时再重新审查。';
 if(!runActionReady(record.action,latest))return '当前状态不支持此操作，请关闭窗口查看任务进度。';
 return '下方保留原审查内容。选择“重新审查当前内容”后，可检查最新信息并决定是否提交。';
}
function runActionComparison(record,latest){
 const original=record.detail;
 if(latest.run.run_id!==original.run.run_id)return '';
 if(terminal.has(latest.run.status)){
  const {run}=latest;
  return `<div class="action-receipt">${statusPill(run.status)}
   ${run.draft?.id?`<span>草稿编号 <code>${esc(run.draft.id)}</code></span>`:''}
  </div>`;
 }
 const compareProposal=record.action==='grant'&&!!pendingRunWrite(latest.run);
 const describe=detail=>{
  const run=detail.run,grant=detail.grant;
  const pending=pendingRunWrite(run),resource=pending?.resource,args=pending?.args;
  const display=runDisplayStatus(detail);
  const status=Object.hasOwn(labels,display)?labels[display]:display;
  return {
   '运行 ID':run.run_id,'运行状态':status,'项目':args?.project_id??run.task.project_id,
   '环境':resource?.environment??run.task.environment,
   '写入授权':grant?.valid?'有效':'无有效授权',
   '授权到期':grant?.valid?time(grant.expires_at,true):null,
   ...compareProposal&&{
    '变更':args?.change_id,'来源版本':args?.source_version,'报告标题':args?.report?.title,
    '变更风险':args?.report?.risk_level?reportRiskName(args.report.risk_level):null,'操作编号':pending?.logical_id,'参数摘要':pending?.args_hash
   }
  };
 };
 const before=describe(original),after=describe(latest);
 const changes=Object.keys(before).filter(key=>before[key]!==after[key]);
 if(!changes.length)return '';
 return `<dl class="action-changes">${changes.map(key=>`<div><dt>${key}</dt>
  <dd><span>原内容</span>${esc(before[key]??'—')}</dd>
  <dd><span>最新内容</span>${esc(after[key]??'—')}</dd></div>`).join('')}</dl>`;
}
function runActionFeedback(record){
 const latest=record.review&&runActionDetail(record.review);
 const adopt=latest&&latest.run.run_id===record.detail.run.run_id&&runActionReady(record.action,latest);
 const panel=$('#run-action-feedback');
 panel.hidden=!record.issue;
 if(!record.issue)return;
 panel.classList.toggle('is-complete',latest?.run.run_id===record.detail.run.run_id&&latest.run.status==='SUCCEEDED');
 const heading=latest?'已核对当前状态':record.unknown?'操作结果待确认':'需要核对当前状态';
 const title=$('h3',panel),note=$('p',panel);
 if(title.textContent!==heading)title.textContent=heading;
 if(note.textContent!==record.issue)note.textContent=record.issue;
 const changes=$('.action-comparison',panel);
 if(record.compared!==latest){
  changes.innerHTML=latest?runActionComparison(record,latest):'';
  record.compared=latest;
 }
 const review=$('#run-action-review'),prepare=$('#run-action-prepare');
 review.textContent=record.busy?'正在核对…':latest?'再次核对':'核对当前状态';
 if(record.busy){review.setAttribute('aria-disabled','true');review.setAttribute('aria-busy','true');}
 else{review.removeAttribute('aria-disabled');review.removeAttribute('aria-busy');}
 prepare.hidden=!adopt;prepare.disabled=record.busy;
}
function renderRunAction(record){
 if(!runActionCurrent(record))return;
 const body=$('#confirm-body'),submit=$('#confirm-submit'),active=document.activeElement;
 const origin=active?.closest?.('#run-action-scope')?active.getBoundingClientRect().top:null;
 const fresh=!record.scopeNode||!body.contains(record.scopeNode),copy=runActionCopy(record);
 if(fresh){
  clearRunArgumentMarks();
  $('#confirm-error').hidden=true;
  body.innerHTML=`<section id="run-action-feedback" class="run-action-recovery" aria-label="核对运行操作" hidden>
    <h3></h3><p role="status"></p><div class="action-comparison"></div>
   </section><p id="run-action-original" hidden>原审查内容</p>${runActionScope(record,copy[1])}`;
  record.scopeNode=$('#run-action-scope');
  setupRunArgumentSearch(record);
  body.scrollTop=0;
 }
 const showReview=record.blocked&&!!record.issue;
 const title=$('#confirm-title'),heading=showReview?'核对运行状态':copy[0];
 if(title.textContent!==heading)title.textContent=heading;
 $('#run-action-original').hidden=!showReview;
 // The original proposal stays readable, but its old status and instructions
 // no longer describe what the user can do in a read-only review.
 $('.action-context .pill',record.scopeNode).hidden=showReview;
 $('.confirm-copy',record.scopeNode).hidden=showReview;
 const foot=submit.closest('.dialog-foot');
 let recovery=$('#run-action-controls',foot);
 if(!recovery&&showReview){
  recovery=document.createElement('div');recovery.id='run-action-controls';
  recovery.innerHTML=`<button type="button" id="run-action-review" class="button secondary" data-run-action-review aria-controls="run-action-feedback">核对当前状态</button>
   <button type="button" id="run-action-prepare" class="button secondary" data-run-action-prepare hidden>重新审查当前内容</button>`;
  foot.insertBefore(recovery,submit);
 }
 if(recovery)recovery.hidden=!showReview;
 submit.className='button '+(record.action==='cancel'?'danger':'primary');
 submit.disabled=record.blocked||!runActionReady(record.action,record.detail);
 submit.textContent=record.busyKind==='submit'?'正在提交…':copy[2];
 if(record.busyKind==='submit'){submit.setAttribute('aria-busy','true');submit.setAttribute('aria-disabled','true');}
 else{submit.removeAttribute('aria-busy');submit.removeAttribute('aria-disabled');}
 runActionFeedback(record);
 if(fresh||showReview&&(active===submit||active===$('#run-action-review')||active===$('#run-action-prepare'))){
  body.scrollTop=0;
  if(showReview)$('#run-action-review').focus({preventScroll:true});
  else if(active?.id==='run-action-prepare')$('#confirm-dialog .dialog-head [data-close]').focus({preventScroll:true});
 }else if(origin!==null&&active.isConnected)body.scrollTop+=active.getBoundingClientRect().top-origin;
}
function syncRunActionReview(packet=state.detail){
 const record=runActionContext;
 if(!record||!runActionCurrent(record)||record.busy||record.blocked&&!record.review)return;
 const reviewed=record.review?runActionDetail(record.review):record.detail;
 if(record.review&&!runActionReady(record.action,reviewed))return;
 if(runActionMatches(record.action,reviewed,runActionDetail(packet)))return;
 record.blocked=true;record.review=null;
 record.issue='运行或授权内容已变化。原审查内容已保留，请先核对当前状态。';
 renderRunAction(record);
}
function closeRunAction(){
 const record=runActionContext;
 if(!record||$('#confirm-submit').onclick!==record.handler)return;
 record.returnTo=null;
 if($('#confirm-dialog').open)$('#confirm-dialog').close();
}
function releaseRunAction(record){
 const dialog=$('#confirm-dialog'),submit=$('#confirm-submit');
 if(runActionContext!==record||dialog.open&&submit.onclick===record.handler)return;
 clearRunArgumentMarks();runActionContext=null;
 $('#run-action-controls')?.remove();
 if(submit.onclick!==record.handler)return;
 submit.removeAttribute('aria-busy');submit.removeAttribute('aria-disabled');
 submit.disabled=false;submit.onclick=null;
 $('#confirm-body').replaceChildren();
 if(typeof restoreTaskDialogReturn==='function')restoreTaskDialogReturn(record.returnTo,dialog);
}
function openRunAction(action,packet=state.detail){
 if(!['grant','cancel','revoke'].includes(action)||!packet)return;
 const detail=runActionDetail(packet);if(!detail?.run)return;
 const dialog=$('#confirm-dialog'),previous=runActionContext,adopting=previous&&runActionCurrent(previous);
 if(dialog.open&&!adopting)return;
 if(adopting&&(!previous.review||previous.busy||action!==previous.action||previous.detail.run.run_id!==detail.run.run_id))return;
 const returnTo=adopting?previous.returnTo:typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn():null;
 const record=runActionContext={returnTo,action,detail:structuredClone(detail),workspace:state.workspaceId,tenant:state.meta?.tenant,
  principal:state.meta?.principal,selected:state.selected,route:state.routeVersion,busy:false,busyKind:null,blocked:false,review:null,issue:null};
 record.payload=action==='cancel'?{}:{proof:detail.permissions?.[action+'_token']};
 record.handler=()=>submitRunAction(record);
 $('#confirm-submit').onclick=record.handler;
 dialog.addEventListener('close',()=>releaseRunAction(record),{once:true});
 if(!dialog.open)dialog.showModal();
 if(!runActionMatches(action,record.detail,runActionDetail())){
  record.blocked=true;record.issue='当前状态已变化。请先核对，没有提交请求。';
 }
 renderRunAction(record);
}
async function submitRunAction(record=runActionContext){
 if(!record||!runActionCurrent(record)||record.busy||record.blocked)return;
 syncRunActionReview();
 if(record.blocked)return;
 record.busy=true;record.busyKind='submit';renderRunAction(record);
 try{
  const detail=await api('/api/runs/'+encodeURIComponent(record.detail.run.run_id)+'/'+record.action,record.payload,15000,true,{workspace:record.workspace,payload:JSON.stringify(record.payload)});
  if(!runActionCurrent(record))return;
  applyRunActionDetail(record,detail);record.busy=false;record.busyKind=null;
  $('#confirm-dialog').close();
  toast(record.action==='grant'?'授权请求已保存，可查看实际执行进度':record.action==='cancel'?'停止请求已保存，已有结果保留':'撤销请求已保存，已在途的操作仍会被核对');await refresh();
 }catch(error){
  if(!runActionCurrent(record))return;
  record.blocked=true;record.unknown=['TypeError','TimeoutError','SyntaxError'].includes(error.name)||error.status>=500;
  record.issue=(record.unknown?'暂时无法确认操作结果。':error.message+'。')+'请先核对当前状态，核对不会重复提交。';
 }finally{record.busy=false;record.busyKind=null;if(runActionCurrent(record))renderRunAction(record);}
}
async function reviewRunAction(){
 const record=runActionContext;if(!record||!runActionCurrent(record)||record.busy||!record.blocked)return;
 record.busy=true;record.busyKind='review';renderRunAction(record);
 try{
  const detail=await api('/api/runs/'+encodeURIComponent(record.selected),undefined,15000,true,{workspace:record.workspace,payload:undefined});
  if(!runActionCurrent(record))return;
  applyRunActionDetail(record,detail);
  record.review=state.detail;
  record.issue=runActionReviewMessage(record,runActionDetail(record.review));
 }catch(error){
  if(!runActionCurrent(record))return;
  record.review=null;
  record.issue='核对未完成。'+error.message+'。原审查内容已保留，请稍后重试。';
 }finally{record.busy=false;record.busyKind=null;if(runActionCurrent(record))renderRunAction(record);}
}
function pendingRunWrite(run){
 return run.actions?.find(a=>a.tool_ref==='report.draft.create@1.0.0'&&a.status==='PREPARED');
}
function runPermissionNotice(detail){
 const run=detail?.run,request=detail?.permissions?.request;if(!run||terminal.has(run.status)||run.cancellation?.pending)return '';
 const revoke=detail.grant?.valid&&detail.permissions?.revoke_token?'<button type="button" class="text-button" data-action="revoke" aria-haspopup="dialog">撤销写入授权</button>':'';
 if(request)return `<section class="run-permission-notice notice" role="status"><div><strong>${request.error?'授权已保存，继续执行受阻':request.state==='RUNNING'?'授权已保存，正在执行':'授权已保存，等待执行'}</strong><p>${esc(request.error||(request.state==='RUNNING'?'正在处理原任务，可查看实际进度；无需再次授权。':'执行请求已保留，队列可用后会继续原任务；无需再次授权。'))}</p></div><div class="toolbar">${request.error?`<button type="button" class="button secondary" data-retry-permission="${esc(run.run_id)}">重试继续执行</button>`:''}${revoke}</div></section>`;
 if(run.status==='WAITING_AUTH'&&!detail.job?.active){
  const proposal=pendingRunWrite(run);
  if(detail.permissions?.authorized)return `<section class="run-permission-notice notice" role="status"><p>本次写入已授权，任务尚未继续。</p><div class="toolbar">${run.interruption?'':'<button type="button" class="button primary" data-action="grant" aria-haspopup="dialog">核对并继续</button>'}${revoke}</div></section>`;
  return `<section class="run-permission-notice notice" role="status">
   <div><strong>${proposal?'待授权 · '+esc(runToolName(proposal.tool_ref)):'写入操作等待授权'}</strong>
   <p>请先核对工具参数。授权后，任务将继续执行。</p></div>
   <div class="toolbar"><button type="button" class="button primary" data-action="grant" aria-haspopup="dialog">确认具体操作</button>${revoke}</div>
  </section>`;
 }
 return revoke?`<section class="run-permission-notice notice"><p>本次写入授权有效，后续写入仍需通过运行时检查。</p>${revoke}</section>`:'';
}
document.addEventListener('click',async event=>{
 if(event.target.closest('[data-run-action-review]')){event.preventDefault();return reviewRunAction();}
 if(event.target.closest('[data-run-action-prepare]')){event.preventDefault();const r=runActionContext;if(r?.review&&!r.busy&&runActionCurrent(r))openRunAction(r.action,r.review);}
 const retry=event.target.closest('[data-retry-permission]');if(retry&&!retry.disabled){retry.disabled=true;const workspace=state.workspaceId,route=state.routeVersion;try{const updated=await api('/api/runs/'+encodeURIComponent(retry.dataset.retryPermission)+'/resume',{},15000,true,{workspace,payload:'{}'});if(workspace===state.workspaceId&&route===state.routeVersion){toast(updated.permissions?.request?'继续执行请求已保留，可查看排队状态':updated.job?.active?'任务已进入执行':'已核对当前状态，请查看任务详情');await refresh();}}catch(error){if(workspace===state.workspaceId&&route===state.routeVersion)toast(error.message);}finally{retry.disabled=false;}}
});
