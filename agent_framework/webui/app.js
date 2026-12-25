'use strict';
const $ = (q, root=document) => root.querySelector(q);
const $$ = (q, root=document) => [...root.querySelectorAll(q)];
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const json = x => esc(JSON.stringify(x, null, 2));
const paths = {
 terminal:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM7 9l3 3-3 3m6 0h4',
 conversation:'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-6 3V7a3 3 0 0 1 3-3ZM7.5 9h9m-9 4h5',
 layers:'m12 3 10 5-10 5L2 8l10-5z M2 12l10 5 10-5 M2 16l10 5 10-5',
 moon:'M20.5 14.5A9 9 0 0 1 9.5 3.5a9 9 0 1 0 11 11Z',
 monitor:'M3 4h18v13H3z M12 17v3 M8 20h8',
 chevron:'M6 9l6 6 6-6',
 pencil:'M15 5l4 4M4 20l4-1L21 6l-4-4L4 15l-1 6z',
 pin:'m14 3 7 7-2 2-1-1-5 5v4l-9-9h4l5-5-1-1zM8 16l-5 5',
 bookmark:'M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z',
 orbit:'M8 4H4v4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4 M8 8h8v8H8z M12 4v4 M12 16v4 M4 12h4 M16 12h4',
 agent:'M9 3h6 M12 3v3 M5 8h14v12H5z M2 12h3 M19 12h3 M9 12h.01 M15 12h.01 M9 16h6',
 flow:'M4 3h6v6H4z M14 15h6v6h-6z M4 15h6v6H4z M7 9v6 M10 6h7v9',
 book:'M3 4h6a4 4 0 0 1 3 1.5A4 4 0 0 1 15 4h6v16h-6a4 4 0 0 0-3 1.5A4 4 0 0 0 9 20H3z M12 5.5v16',
 sliders:'M4 6h9 M17 6h3 M4 12h3 M11 12h9 M4 18h9 M17 18h3 M13 3v6 M7 9v6 M13 15v6',
 sun:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5l1.5 1.5 M5 19l1.5-1.5 M17.5 6.5 1.5-1.5',
 sidebar:'M3 4h18v16H3z M9 4v16 M5.5 8h1 M5.5 12h1',
 puzzle:'M3 3h6v3a3 3 0 1 0 6 0V3h6v6h-3a3 3 0 1 0 0 6h3v6h-6v-3a3 3 0 1 0-6 0v3H3v-6h3a3 3 0 1 0 0-6H3V3z',
 workspace:'M3 7h7l2 3h9v11H3z M3 7V3h7l2 3h9v4',
 grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 list:'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
 quote:'M4 13h6V6H4v7c0 3-1 4-2 5 M15 13h6V6h-6v7c0 3-1 4-2 5',
 inbox:'M3 14 6 4h12l3 10v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z M3 14h5l2 3h4l2-3h5',
 box:'m12 3 9 5-9 5-9-5 9-5z M3 8v9l9 5 9-5V8 M12 13v9 M7.5 5.5l9 5',
 help:'M9 9a3 3 0 0 1 6 0c0 2-3 2-3 4 M12 17h.01 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
 search:'m21 21-5-5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0',
 refresh:'M20 7v5h-5 M4 17v-5h5 M6 6a8 8 0 0 1 13 2l1 4 M18 18a8 8 0 0 1-13-2l-1-4',
 close:'m6 6 12 12 M6 18 18 6', plus:'M12 5v14 M5 12h14', play:'m8 4 12 8-12 8V4z',
 check:'m5 12 4 4L19 6', arrow:'m9 5 7 7-7 7', copy:'M9 9h11v12H9z M15 9V3H3v12h6',
 download:'M12 3v12m-5-5 5 5 5-5 M4 15v6h16v-6', calendar:'M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3 M3 10h18 M8 3v4 M16 3v4', clock:'M12 8v5l3 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
 alert:'m12 3 10 18H2L12 3z M12 9v4 M12 17h.01', stop:'M5 5h14v14H5z', shield:'M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6l-9-4z m-4 10 3 3 5-6',
 file:'M14 2H4v20h16V8l-6-6z M14 2v6h6 M8 13h8 M8 17h6', bolt:'m13 2-9 12h7l-1 8L21 9h-8l1-7z'
};
function icon(name){return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.file}"/></svg>`;}
// Two planes per symbol keep the section and its function legible in icon mode.
const navigationMarks={
 workbench:['M3 5q0-2 2-2h4v9H3zM14 12h7v7q0 2-2 2h-5z','M3 5q0-2 2-2h4v9H3zM3 16h6v5H5q-2 0-2-2zM14 3h5q2 0 2 2v3h-7zM14 12h7v7q0 2-2 2h-5z'],
 runs:['M12 3a9 9 0 1 1-9 9h9z','M3 12a9 9 0 1 0 2.6-6.4L3 8m0-5v5h5m4-1v5l3.5 2'],
 daily:['M3 6q0-2 2-2h14q2 0 2 2v3H3zM6 12h5v6H6z','M3 7q0-2 2-2h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2zM3 9h18M8 3v4m8-4v4M7 15l3 3 6-6'],
 evaluations:['M12 2 21 6v5q0 6-9 11Q3 17 3 11V6z','M12 2 21 6v5q0 6-9 11Q3 17 3 11V6zM8 12l2.5 2.5 5.5-6'],
 workspaces:['M3 9h19l-2 10q-.2 1-2 1H4z','M3 17V6q0-2 2-2h5l2 3h6q2 0 2 2v1M3 10h19l-2 9q-.2 1-2 1H5q-2 0-2-2z'],
 agents:['M3 9q0-3 3-3h12q3 0 3 3v9H3z','M12 3v3M9 3h6M4 10q0-3 3-3h10q3 0 3 3v7q0 3-3 3H7q-3 0-3-3zM9 12v2m6-2v2M2 12v3m20-3v3m-12 2h4'],
 workflows:['M3 3h7v7H3zM14 14h7v7h-7z','M3 3h7v7H3zM14 14h7v7h-7zM10 6h5q3 0 3 3v5M6 10v5q0 3 3 3h5'],
 skills:['M13 2 4 14h7l-1 8 10-13h-8z','M13 2 4 14h7l-1 8 10-13h-8z'],
 domains:['M12 2 22 7l-10 5L2 7zM12 12 22 7v10l-10 5z','M12 2 22 7v10l-10 5-10-5V7zM2 7l10 5 10-5m-10 5v10M7 4.5l10 5'],
 library:['M3 4q6 0 9 2v14q-3-2-9-2z','M3 4q6 0 9 2 3-2 9-2v14q-6 0-9 2-3-2-9-2zM12 6v14M6 9l3 .7M6 13l3 .7'],
 registry:['M12 2 22 7l-10 5L2 7zM2 12l10 5 10-5v4l-10 5-10-5z','M12 2 22 7l-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5'],
 runtimes:['M5 5h14v14H5z','M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3']
};
function navigationSymbol(view){
 const [tint,outline]=navigationMarks[view];
 return `<svg viewBox="0 0 24 24" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round"><path fill="currentColor" opacity=".18" d="${tint}"/><path fill="none" stroke="currentColor" d="${outline}"/></svg>`;
}
function hydrate(root=document){
 $$('[data-icon]',root).forEach(e=>{
  const view=e.parentElement?.dataset.nav;
  e.innerHTML=Object.hasOwn(navigationMarks,view)?navigationSymbol(view):icon(e.dataset.icon);
  e.removeAttribute('data-icon');
 });
}
hydrate();
const labels={QUEUED:'排队中',QUEUE_PAUSED:'队列已暂停',CANCELLING:'正在停止',CREATED:'待启动',RUNNING:'执行中',RECONCILING:'核对中',VERIFYING:'验收中',PAUSED:'已保存进度',INTERRUPTED:'中断待恢复',SUCCEEDED:'已完成',WAITING_AUTH:'等待授权',AUTHORIZED:'已授权，待继续',WAITING_INPUT:'等待材料',NEEDS_REVIEW:'待人工核对',FAILED:'执行失败',EXPIRED:'已超时',CANCELLED:'已取消'};
const pageNames={workbench:'任务工作台',runs:'运行记录',agents:'智能体',workflows:'工作流',skills:'技能',library:'知识库',daily:'每日任务',evaluations:'岗位评测',workspaces:'工作空间管理',registry:'能力与标准',domains:'处理领域',runtimes:'运行时配置'};
function showRouteLoading(){const name=pageNames[state.view];$('#crumb').textContent=name;document.title=name+' · Agent Framework';$$('[data-nav]').forEach(el=>{el.classList.toggle('active',el.dataset.nav===state.view);if(el.dataset.nav===state.view)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});$('#content').innerHTML=`<section class="route-loading" role="status" aria-label="正在载入${esc(name)}"><h1>${esc(name)}</h1><p class="muted">正在读取当前空间的内容…</p><div class="skeleton-row" aria-hidden="true"></div><div class="skeleton-panel" aria-hidden="true"></div></section>`;}
const terminal=new Set(['SUCCEEDED','FAILED','EXPIRED','CANCELLED','NEEDS_REVIEW']);
const checks={'result-complete':'结果内容完整','result-evidence':'引用来源可核对','report-sections':'报告章节与风险规则','critical-claims-evidence':'关键事实与证据引用','draft-readback':'草稿独立回读核对','answer-grounded':'回答与原文引用一致','answer-scope':'引用来源属于任务范围','answer-current':'来源状态与版本当前有效'};
const sections={summary:'评估摘要',impact:'影响范围',risks:'风险分析',test_results:'测试结果',rollback:'回滚方案',recommendation:'处理建议'};
const events={
 'conversation.queue_paused':'后续消息已暂停','conversation.queue_resumed':'后续消息已恢复',
 'conversation.queue_stepped':'单独处理队首消息',
 'run.cancel_requested':'停止请求已保存','run.cancel_retried':'已请求重试停止','run.cancel_failed':'停止处理受阻','run.cancel_completed':'停止请求处理已结束',
 'worker.interrupted':'执行进程已中断','worker.retry_requested':'已请求恢复原任务','worker.resumed':'已恢复原任务','worker.cancel_requested':'已请求停止中断任务',
 'context.compiled':'已整理本次任务上下文','agent.selected':'已选择岗位 Agent','runtime.config_selected':'已冻结运行时配置','model.started':'模型正在规划','run.waiting_input':'等待补充材料',
 'task.created':'任务已创建','run.resumed':'工作进程接管运行','plan.created':'结构化计划已生成','action.effect_confirmed':'已确认外部草稿存在','action.unknown':'写入响应不明，转入核对','task.verified':'独立验收已完成','decision.proposed':'规划器提出下一步动作','budget.charged':'记录步骤与调用预算','action.observed':'工具结果已保存为证据','run.paused_for_demo':'保存进度，准备下一动作','action.prepared':'动作提案已持久化','action.dispatched':'通过网关，执行工具动作','action.verified':'工具结果已验证','action.received':'收到工具响应','action.reconciled':'已核对外部写入结果','action.reconcile':'开始核对外部写入','report.composed':'评估报告已生成','report.validated':'报告通过本地校验','run.succeeded':'全部验收通过','run.finished':'运行已结束','run.paused':'已保存执行进度','grant.required':'草稿写入等待授权','run.waiting_auth':'草稿写入等待授权','run.cancelled':'运行已取消','model.sharing_consented':'已记录模型上下文发送许可','model.call.started':'请求模型生成结构化结果','model.call.completed':'模型结构化结果已接收','skill.activated':'已按任务激活 Skill','skill.resources_loaded':'已按需加载 Skill 资源'
};
const state={meta:null,runs:[],counts:{},attention:null,detail:null,selected:null,view:'workbench',agents:[],modelCatalogs:{},runtimeConfig:null,runtimeProvider:'codex',tab:'trace',search:'',filter:'all',runAgent:'',runDomain:'',runSort:'created_desc',runVisibility:'active',runFavorites:'all',runAfter:'',runBefore:'',runCursor:null,runCursorStack:[],runPage:null,fingerprint:'',busy:false,connected:false,commandIndex:0,commandItems:[]};
function statusPill(status){const cls=status==='SUCCEEDED'?'good':['FAILED','EXPIRED'].includes(status)?'bad':['WAITING_AUTH','AUTHORIZED','WAITING_INPUT','NEEDS_REVIEW','QUEUE_PAUSED'].includes(status)?'warn':['RUNNING','VERIFYING','RECONCILING','CANCELLING'].includes(status)?'busy':'';return `<span class="pill ${cls}">${esc(labels[status]||status)}</span>`;}
function time(t,full=false){
 const value=typeof t==='number'||typeof t==='string'&&t.trim()?Number(t):NaN;if(!Number.isFinite(value)||!value)return '—';
 const date=new Date(value*1000);if(!Number.isFinite(date.getTime()))return '—';
 const format={month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'};
 if(full||date.getFullYear()!==new Date().getFullYear())format.year='numeric';if(full)format.second='2-digit';
 return date.toLocaleString('zh-CN',format);
}
function scenario(id){return state.meta?.scenarios.find(x=>x.id===id)?.label||id;}
function toast(message){
 const previousFocus=document.activeElement;let target=$('#toast');const active=document.activeElement?.closest?.('dialog[open]');if(active){$('#toast').hidden=true;target=active.querySelector('.dialog-notice');if(!target){target=document.createElement('div');target.className='toast dialog-notice';target.setAttribute('role','status');(active.querySelector('.dialog-foot')||active).prepend(target);}}target.innerHTML=`<span class="toast-message">${esc(message)}</span><button type="button" class="toast-dismiss" aria-label="关闭提示">${icon('close')}</button>`;target.hidden=false;
 clearTimeout(toast.timer);const dismiss=()=>{const focused=target.contains(document.activeElement);target.hidden=true;if(focused){const usable=previousFocus&&previousFocus!==document.body&&previousFocus.isConnected&&!previousFocus.disabled&&previousFocus.getClientRects().length;(usable?previousFocus:active?.querySelector('.dialog-foot button:not(.toast-dismiss):not([disabled])')||$('#content'))?.focus({preventScroll:true});}};toast.timer=setTimeout(dismiss,5000);
 target.querySelector('button').onclick=dismiss;target.onmouseenter=()=>clearTimeout(toast.timer);target.onmouseleave=()=>{clearTimeout(toast.timer);toast.timer=setTimeout(dismiss,2800);};target.onfocusin=()=>clearTimeout(toast.timer);target.onfocusout=target.onmouseleave;
}
function downloadScope(workspace=state.workspaceId){
 const generation=state.meta?.stream_generation;
 return 'workspace_id='+encodeURIComponent(workspace||'workspace-default')+(generation?'&generation='+encodeURIComponent(generation):'');
}
async function renewPageSession(workspace,signal,timeoutMs=15000){
 const session=await api('/api/session',undefined,timeoutMs,false,{workspace,signal,reconnect:true});
 if((state.workspaceId||'workspace-default')!==workspace)throw Error('工作空间已切换，此操作未执行。请在目标空间重新发起。');
 if(!session||typeof session.csrf_token!=='string'||!session.csrf_token||
    (state.meta.stream_generation&&(!session.stream_generation||typeof session.stream_generation!=='string'||session.stream_generation===session.csrf_token))){
  throw Object.assign(Error('未能核对本地服务的会话，请检查服务版本并重新读取。'),{status:403,code:'SESSION_CHANGED'});
 }
 const original=state.meta.workspace;
 const changed=state.meta.tenant!==session.tenant?'服务环境':
  state.meta.principal!==undefined&&state.meta.principal!==session.principal?'服务身份':
  original&&['id','project_id','created_at'].some(field=>original[field]!==session.workspace?.[field])?'工作空间来源':null;
 if(changed)throw Object.assign(Error(changed+'已变化，请切回原服务或账号。'),{status:403,code:'SESSION_CHANGED'});
 const previous=state.meta.stream_generation;
 state.meta={...state.meta,csrf_token:session.csrf_token,stream_generation:session.stream_generation};
 // Dialogs and unchanged pages can survive a restart without a redraw.
 if(previous&&session.stream_generation&&previous!==session.stream_generation){
  for(const link of $$('a[download][href^="/api/"]')){
   const url=new URL(link.href);
   if(url.searchParams.get('generation')!==previous)continue;
   url.searchParams.set('generation',session.stream_generation);
   link.setAttribute('href',url.pathname+url.search);
  }
 }
}
async function api(path,body,timeoutMs=15000,refreshSession=true,requestContext=null){
 const context=requestContext||{workspace:state.workspaceId||'workspace-default',payload:body===undefined?undefined:JSON.stringify(body)};
 const boundRead=state.meta?.csrf_token&&path.startsWith('/api/')&&path!=='/api/session';
 const tokenRequired=body!==undefined||boundRead||path==='/api/prompt-templates'||context.requireSession||
  ['/api/knowledge-hub','/api/task-draft'].includes(path.split('?')[0]);
 const headers={'X-Agent-Workspace':context.workspace};
 if(context.reconnect&&path==='/api/session')headers['X-Agent-Reconnect']='1';
 if(body!==undefined)headers['Content-Type']='application/json';
 if(tokenRequired)headers['X-Agent-Token']=state.meta.csrf_token;
 const timeout=AbortSignal.timeout(timeoutMs),source=context.signal;
 let signal=timeout,release,response,data;
 if(source){
  if(typeof AbortSignal.any==='function')signal=AbortSignal.any([source,timeout]);
  else{
   const combined=new AbortController(),abort=e=>combined.abort(e.target.reason);
   signal=combined.signal;
   if(source.aborted)combined.abort(source.reason);
   else{
    source.addEventListener('abort',abort,{once:true});
    timeout.addEventListener('abort',abort,{once:true});
    release=()=>{source.removeEventListener('abort',abort);timeout.removeEventListener('abort',abort);};
   }
  }
 }
 try{
  response=await fetch(path,{method:body===undefined?'GET':'POST',headers,body:context.payload,signal});
  try{data=await response.json();}
  catch(error){
   // Preserve a refusal or a rate limit even if the response is plain text.
   if(body!==undefined||error.name!=='SyntaxError'||response.ok)throw error;
   data={};
  }
 }finally{release?.();}
 // A transport may finish parsing after the caller left. Never refresh a
 // session or retry an abandoned read in the new page's context.
 if(body===undefined&&source?.aborted)throw source.reason || new DOMException('读取已取消','AbortError');
 if(!response.ok){
 if(!data||typeof data!=='object')data={};
 // A stale CSRF token is rejected before dispatch. Retry only that explicit
 // rejection, once, preserving the original payload and workspace.
 if(response.status===403&&tokenRequired&&refreshSession&&typeof data.error==='string'&&data.error.includes('页面会话已失效')){
  const sourceWorkspace=body===undefined&&context.switchFrom?context.switchFrom:context.workspace;
  await renewPageSession(sourceWorkspace,context.signal,timeoutMs);
  return api(path,body,timeoutMs,false,context);
 }
 throw Object.assign(Error(data.error||(response.status===429?'请求过于频繁':`请求失败 (${response.status})`)),{status:response.status,
  ...(typeof data.code==='string'?{code:data.code}:{}),
  ...(Number.isSafeInteger(data.item_position)?{itemPosition:data.item_position}:{})});
}return data;}

function pageReadMessage(error){
 if(error?.name==='TimeoutError'||error?.status===408)return '本地服务响应超时。';
 if(error?.name==='TypeError'&&/fetch|network|load failed/i.test(error.message))return '无法连接本地服务。';
 if(error?.name==='SyntaxError')return '本地服务返回的内容无法读取。';
 if(error?.status===429)return '请求过于频繁，请稍后重试。';
 return error?.message||'本次读取未完成。';
}
function pageReadIssue(error){
 const status=error.status,limited=status===429,changed=error.code==='SESSION_CHANGED';
 const unavailable=!changed&&[401,403,404,410].includes(status);
 const reachable=!!status||error.name==='SyntaxError';
 const manual=status>=400&&status<500&&status!==408;
 const heading=changed?'当前会话已变化':limited?'请求过于频繁':
  unavailable?([401,403].includes(status)?'当前记录不可访问':'当前空间中找不到这条记录'):
  !reachable||status===408?pageReadMessage(error).replace(/。$/,''):'暂时无法读取页面';
 const message=limited&&error.message?error.message:pageReadMessage(error);
 const hint=changed?'自动同步已暂停。请先保留未保存的输入。':
  unavailable?'请核对当前工作空间，或返回列表查看其他记录。':
  limited?'请稍后重新读取。':manual?'请核对后重新读取。':
  '工作台会自动重试，也可以立即重新读取。';
 // Delays are measured from completion, never from the start of a slow
 // request. Only scheduled reads wait. Explicit refresh remains available.
 const delay=manual?0:Math.min(30000,(state.pageReadIssue?.delay||1500)*2);
 return {status,manual,reachable,heading,message,hint,unavailable,delay,retryAt:performance.now()+delay};
}
function showRouteError(issue,panel){
 const {heading,message,hint,unavailable}=issue;
 const key=JSON.stringify([heading,message,hint,unavailable]);
 const focused=panel?.contains(document.activeElement),previous=document.activeElement?.id;
 if(panel?.dataset.errorKey!==key){
  const action=unavailable?
   `<a class="button primary" id="route-error-return" href="#/${state.selected?state.view:'workspaces'}">${state.selected?'返回记录列表':'查看工作空间'}</a>`:
   '<button type="button" class="button primary" id="route-error-retry" data-action="refresh">重新读取</button>';
  const detail=message.replace(/。$/,'')!==heading&&issue.status!==429?`<p class="route-error-detail">${esc(message)}</p>`:'';
  $('#content').innerHTML=`<section class="panel route-error" data-error-key="${esc(key)}">
   <h1>${esc(pageNames[state.view])}</h1>
   <h2 id="route-error-title" tabindex="-1" aria-describedby="route-error-info">${esc(heading)}</h2>
   <div id="route-error-info">${detail}<p>${esc(hint)}</p></div>${action}
  </section>`;
  if(focused&&!$('dialog[open]'))(document.getElementById(previous)||$('#route-error-title')).focus({preventScroll:true});
  else if(state.routeFocus&&routeCanFocus())$('#route-error-title').focus({preventScroll:true});
  else $('#page-read-status').textContent=heading+' '+hint;
 }
 state.routeFocus=null;
}
function showPageReadError(error){
 const issue=pageReadIssue(error),{status,manual,reachable,message,hint}=issue;
 state.connected=reachable;
 const panel=$('#content .route-error'),empty=!!(panel||$('#content .route-loading'));
 state.pageReadIssue=issue;
 state.routeErrorStatus=manual?status:null;
 if(manual&&typeof closeTaskChatStream==='function')closeTaskChatStream();
 const connection=$('#connection'),degraded=status>=500||status===429||status===408||error.name==='SyntaxError';
 connection.dataset.status=reachable?(degraded?'degraded':'online'):'offline';
 connection.textContent=reachable?(degraded?'本地服务已响应 · 请求未完成':'本地服务已连接'):'连接中断 · 将自动重试';
 $('#updated').textContent=empty?'当前页面尚未读取成功':'更新未完成 · 显示上次读取的内容';
 const banner=$('#error-banner');
 if(empty){
  banner.hidden=true;
  showRouteError(issue,panel);
 }else{
  if(!$('#page-error-message',banner))banner.innerHTML='<div class="page-error-copy"><span id="page-error-message"></span><p id="page-error-context"></p></div><button type="button" id="page-error-retry" data-action="refresh">重新读取</button>';
  const text=$('#page-error-message'),context=$('#page-error-context');
  const copy='当前显示上次读取的内容'+(state.lastPageSync?'（'+state.lastPageSync+'）':'')+'。'+hint;
  if(text.textContent!==message)text.textContent=message;
  if(context.textContent!==copy)context.textContent=copy;
  banner.hidden=false;
 }
 syncPageRefresh();
}
function pageRefreshCurrent(record=state.pageRefresh){return !!record&&record.version===state.routeVersion&&record.workspace===(state.workspaceId||'workspace-default')&&(!record.identity||record.identity===JSON.stringify([state.meta?.tenant,state.meta?.principal]));}
function syncPageRefresh(){
 const pending=pageRefreshCurrent();
 $$('[data-action="refresh"]').forEach(button=>{
  if(pending){
   if(button.dataset.refreshIdleHtml===undefined){button.dataset.refreshIdleHtml=button.innerHTML;button.dataset.refreshIdleLabel=button.getAttribute('aria-label')||'';button.dataset.refreshIdleTitle=button.getAttribute('title')||'';}
   button.setAttribute('aria-disabled','true');button.setAttribute('aria-busy','true');
   if(button.classList.contains('icon-button')){button.setAttribute('aria-label','正在刷新数据');button.setAttribute('title','正在刷新数据');}else button.textContent='正在重新读取…';
  }else if(button.dataset.refreshIdleHtml!==undefined){
   button.innerHTML=button.dataset.refreshIdleHtml;for(const [attribute,key] of [['aria-label','refreshIdleLabel'],['title','refreshIdleTitle']]){const value=button.dataset[key];if(value)button.setAttribute(attribute,value);else button.removeAttribute(attribute);delete button.dataset[key];}
   delete button.dataset.refreshIdleHtml;button.removeAttribute('aria-disabled');button.removeAttribute('aria-busy');
  }
 });
}
function finishPageRefresh(){const record=state.pageRefresh;if(!record)return;state.pageRefresh=null;syncPageRefresh();record.resolve();}
function clearPageReadError(){
 finishPageRefresh();state.pageReadIssue=null;state.pageRecoveryFocus=null;state.lastPageSync=null;
 $('#error-banner').hidden=true;$('#page-read-status').textContent='';
}
function recoverPageRead(){
 const active=document.activeElement;if($('#error-banner').contains(active)||active?.closest?.('.route-error'))state.pageRecoveryFocus={version:state.routeVersion,workspace:state.workspaceId,origin:active};
 const recovered=!!state.pageReadIssue;
 state.pageReadIssue=null;state.routeErrorStatus=null;
 if(recovered){
  $('#page-read-status').textContent='已重新读取当前页面。';
  if(typeof syncTaskConversationStream==='function')syncTaskConversationStream();
 }
}
function restorePageRecoveryFocus(){
 const target=state.pageRecoveryFocus;state.pageRecoveryFocus=null;if(!target||target.version!==state.routeVersion||target.workspace!==state.workspaceId||$$('dialog[open]').length)return;
 if(document.activeElement===document.body||document.activeElement===target.origin)$('#content')?.focus({preventScroll:true});
}
function requestPageRefresh(button){
 if(pageRefreshCurrent())return state.pageRefresh.promise;
 if(state.runtimeSaving&&state.view==='runtimes'){toast('配置正在保存，请稍候。');return;}
 finishPageRefresh();state.routeErrorStatus=null;
 let resolve;const promise=new Promise(done=>resolve=done),record={version:state.routeVersion,workspace:state.workspaceId||'workspace-default',identity:state.meta?JSON.stringify([state.meta.tenant,state.meta.principal]):null,targetCycle:(state.refreshCycle||0)+1,promise,resolve};
 state.pageRefresh=record;syncPageRefresh();$('#updated').textContent='正在重新读取当前页面…';
 state.fingerprint='';refresh();
 return promise;
}


function route(){
 if(typeof closeRunAction==='function')closeRunAction();
 if(typeof leaveHelp==='function')leaveHelp();
 if(typeof closeDailyHistory==='function')closeDailyHistory();
 if(typeof closeDailyMatch==='function')closeDailyMatch(false);
 if(typeof closeDailyPreview==='function')closeDailyPreview(false);
 if(typeof dailyReport!=='undefined')dailyReport.close(false);
 if(typeof leaveDailyProgress==='function')leaveDailyProgress();
 if(typeof closeRunPresets==='function')closeRunPresets();
 if(typeof closeReplyLibrary==='function')closeReplyLibrary();
 if(typeof closeDraftInbox==='function')closeDraftInbox();
 if(typeof clearPageReadError==='function')clearPageReadError();
 if(typeof leaveRuntimeSettings==='function')leaveRuntimeSettings();
 if(typeof cancelTaskPreparation==='function')cancelTaskPreparation();
 if(typeof chatDraftReview!=='undefined')chatDraftReview.leave();
 if(typeof leaveTaskChatComposer==='function')leaveTaskChatComposer();
 state.compositionTarget=null;state.composing=false;
 if(typeof leaveTaskSearch==='function')leaveTaskSearch();
 if(typeof closeRunInspector==='function')closeRunInspector();
 if(typeof closeInstructionHistory==='function')closeInstructionHistory(false);
 if(typeof closeMessageHistory==='function')closeMessageHistory();
 if(typeof closeQueueEdit==='function')closeQueueEdit();
 if(typeof closeTaskRelations==='function')closeTaskRelations();
 if(typeof closeTaskExport==='function')closeTaskExport();
 if(typeof closeTaskName==='function')closeTaskName();
 if(typeof closeFlowChat==='function')closeFlowChat();
 if(typeof leaveLearningReview==='function')leaveLearningReview();
 if(typeof leaveLearningRequest==='function')leaveLearningRequest();
 if(typeof leaveOntologySave==='function')leaveOntologySave();
 if(typeof leaveOntologyExplorer==='function')leaveOntologyExplorer();
 if(typeof leaveOntologyEvidence==='function')leaveOntologyEvidence();
 if(typeof persistFlowDraft==='function')persistFlowDraft();
 const previousRunView=state.view,previousAttention=state.selected,previousRun=['workbench','runs'].includes(state.view)?state.selected:null,previousFlow=state.view==='workflows'?state.selected:null;
 const wasRouted=state.hasRouted,previousKey=state.routeKey,previousAgent=state.view==='agents'?state.selected:null;state.hasRouted=true;state.routeErrorStatus=null;
 saveRoutePosition(false);
 const bits=location.hash.replace(/^#\/?/,'').split('/');state.view=['runs','registry','runtimes','agents','library','workspaces','workflows','skills','domains','daily','evaluations'].includes(bits[0])?bits[0]:'workbench';
 const id=['workbench','runs','workflows','evaluations','agents','daily'].includes(state.view)?bits[1]||null:null;
 if(typeof leaveRunBatch==='function')leaveRunBatch();
 if(state.view!=='daily'&&state.dailyPlanNavigation)delete state.dailyPlanNavigation.historyReturn;
 if(state.view==='agents')state.agentDetailTab=['overview','instructions','skills','activity'].includes(bits[2])?bits[2]:'overview';
 state.routeKey=routePositionKey(state.workspaceId,state.view,id);state.routeHash=location.hash;state.routeVersion=(state.routeVersion||0)+1;const remembered=routePositions().get(state.routeKey),entry=historyRoutePosition(state.routeKey);state.routePosition={top:(wasRouted?remembered??entry:entry??remembered)??0};
 if(state.skillOpening&&typeof skillOpeningCurrent==='function'&&!skillOpeningCurrent(state.skillOpening))cancelSkillOpening();
 if(typeof skillEditor!=='undefined'&&skillEditor?.resourceUpload&&!skillResourceUploadCurrent(skillEditor.resourceUpload))cancelSkillResourceUpload();
 if(wasRouted)state.routeFocus=id?(state.view==='workflows'?'flow-run-detail':state.view==='evaluations'?'content':state.view==='daily'?'daily-plan-'+id:state.view==='agents'?(state.agentTabFocus||'agent-detail-heading'):'run-detail'):'content';
 if(state.view==='runs'&&!id&&previousRunView==='workbench'&&state.runHistory?.focusResultsFrom===state.routeVersion-1)state.routeFocus='runs-heading';
 if(state.view==='agents'&&!id&&previousAgent&&state.agentListReturn?.workspace===state.workspaceId)state.routeFocus=state.agentListReturn.focus||'content';
 if(!id&&previousRun&&state.view===previousRunView)state.routeFocus=runListLinkId(previousRun);
 const resume=state.resumeConversation;
 if(resume&&resume.workspace===state.workspaceId&&state.view==='workbench'&&id===resume.id&&resume.route===state.routeVersion-1){
  state.routeFocus='task-chat-input';
 }else{
  if(resume&&resume.workspace===state.workspaceId&&previousRun===resume.id&&state.view==='workbench'&&!id){
   state.routeFocus='continue-'+resume.id;
  }
  state.resumeConversation=null;
 }
 if(!id&&previousFlow&&state.view==='workflows'&&typeof flowRunReturnFocus==='function'){const focus=flowRunReturnFocus(previousFlow);if(focus)state.routeFocus=focus;}
 if(state.view==='evaluations'&&previousRun&&typeof evaluationHistoryReturnFocus==='function'){const focus=evaluationHistoryReturnFocus(previousRun);if(focus)state.routeFocus=focus;}
 if(state.view==='evaluations'&&previousRun&&typeof evaluationAlertReturnFocus==='function'){const focus=evaluationAlertReturnFocus(previousRun);if(focus)state.routeFocus=focus;}
 if(state.view==='daily'&&previousRun&&typeof dailyPlanReturnFocus==='function'){const focus=dailyPlanReturnFocus(previousRun);if(focus)state.routeFocus=focus;}
 if(state.view==='domains'&&previousRunView==='agents'&&typeof domainDirectoryReturnFocus==='function'){const focus=domainDirectoryReturnFocus();if(focus)state.routeFocus=focus;}
 if(state.view==='workbench'&&!id&&typeof attentionReturnFocus==='function'){const focus=attentionReturnFocus(previousRunView,previousAttention);if(focus)state.routeFocus=focus;}
 // Only GETs issued by page refreshes share this lifetime. Dialogs, writes
 // and their receipt lookups retain their own cancellation rules.
 const previousReads=state.routeReads;
 state.routeReads=new AbortController();
 previousReads?.abort();
 state.routeFocusOrigin=$('#content').contains(document.activeElement)?null:document.activeElement;
 state.agentTabFocus=null;
 if(state.selected!==id){state.selected=id;state.detail=null;state.tab='trace';state.runTabTouched=false;}
 state.fingerprint='';$('#toast').hidden=true;clearTimeout(toast.timer);if(previousKey!==state.routeKey||!state.connected)showRouteLoading();$('#content').setAttribute('aria-busy','true');$('#page-progress').hidden=false;refresh();
}
function runListLinkId(id){return 'run-link-'+Array.from(String(id),character=>character.codePointAt(0).toString(16)).join('-');}
function routeCanFocus(){
 const active=document.activeElement;
 return !$('dialog[open]')&&(active===document.body||active===state.routeFocusOrigin||$('#content').contains(active));
}
function focusRouteTarget(id){
 if(!routeCanFocus())return;
 if(id==='task-chat-input'&&!$('#task-chat-input:enabled'))id='run-detail';
 if(String(id).startsWith('continue-')&&state.view==='workbench'&&!state.selected){
  // A new reply may have reordered the list while the conversation was open.
  const run=id.slice('continue-'.length);
  const link=$$('.resume-actions [data-conversation]').find(item=>item.dataset.conversation===run);
  if(link?.closest('#conversation-choices'))setConversationChoices(true);
  id=link?.id||'content';
  if(!link)state.routePosition={top:0};
 }
 if(state.view==='runs'&&id==='runs-heading'&&$('#runs-heading')){
  state.routePosition={top:Math.max(0,$('#runs-heading').getBoundingClientRect().top+window.scrollY-(parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)||92))};
 }
 if(String(id).startsWith('run-count-')&&!document.getElementById(id))id=$('#run-breakdown-toggle')?'run-breakdown-toggle':'run-summary-all';
 const flowReturn=String(id).startsWith('flow-run-link-')&&state.view==='workflows'&&!state.selected;
 const evaluationReturn=String(id).startsWith('evaluation-history-')&&state.view==='evaluations';
 const alertReturn=String(id).startsWith('evaluation-alert-')&&state.view==='evaluations';
 const dailyReturn=/^daily-(link|preview|dispatch)-/.test(id)&&state.view==='daily';
 const domainReturn=String(id).startsWith('domain-control-')&&state.view==='domains';
 const attentionReturn=String(id).startsWith('attention-link-')&&state.view==='workbench'&&!state.selected;
 if((flowReturn||evaluationReturn||alertReturn||domainReturn||dailyReturn||attentionReturn)&&document.activeElement!==document.body&&document.activeElement!==$('#content')&&!document.activeElement?.closest('#content'))return;
 const requested=document.getElementById(id),target=requested||(flowReturn?$('#flow-runs-heading'):evaluationReturn?$('#evaluation-history-title'):alertReturn?$('#evaluation-alert-title'):domainReturn?$('#domains-heading'):attentionReturn?($('#attention-empty')||$('#workbench-inbox')||$('#attention-heading')):dailyReturn?(document.getElementById('daily-plan-'+state.dailyPlanNavigation?.returnFocus?.plan)||$('#daily-heading')):null)||$('#content');
 if(flowReturn&&!requested)state.routePosition={top:0};
 if(domainReturn&&!requested)state.routePosition={top:0};
 if(attentionReturn&&!requested)state.routePosition={top:Math.max(0,target.getBoundingClientRect().top+window.scrollY-parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop||'92'))};
 if(dailyReturn&&!requested)state.routePosition={top:Math.max(0,target.getBoundingClientRect().top+window.scrollY-parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop||'92'))};
 if((evaluationReturn||alertReturn)&&!requested)state.routePosition={top:Math.max(0,target.getBoundingClientRect().top+window.scrollY-parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop||'92'))};
 // Headings and regions need a programmatic focus target. Links, buttons and
 // roving tabs already declare their own keyboard order and must retain it.
 if(target.tabIndex<0&&!target.hasAttribute('tabindex'))target.setAttribute('tabindex','-1');
 target.focus({preventScroll:true});
}
function routePositionKey(workspace=state.workspaceId,view=state.view,id=state.selected){return JSON.stringify([workspace||'workspace-default',view,id||'']);}
function validRouteTop(top){return typeof top==='number'&&Number.isFinite(top)&&top>=0;}
function routePositionStorageKey(){return 'agent-route-positions:v1:'+location.pathname;}
function storedRoutePositions(){
 try{const entries=JSON.parse(sessionStorage.getItem(routePositionStorageKey())||'[]');return new Map(Array.isArray(entries)?entries.filter(entry=>Array.isArray(entry)&&typeof entry[0]==='string'&&validRouteTop(entry[1])).slice(-100):[]);}catch{return new Map();}
}
function routePositions(){
 if(!state.routePositions){
  // A normal navigation (including a new tab or a workspace switch) starts at
  // the top. Only document history/reload may reuse this tab's saved positions.
  const type=typeof performance!=='undefined'?performance.getEntriesByType?.('navigation')[0]?.type:null;
  state.routePositions=['back_forward','reload'].includes(type)?storedRoutePositions():new Map();
 }
 return state.routePositions;
}
function historyRoutePosition(key){try{const saved=history.state?.agentRoutePosition;return saved?.key===key&&validRouteTop(saved.top)?saved.top:undefined;}catch{return undefined;}}
function saveRoutePosition(persistEntry=true){
 const positions=routePositions();if(!state.routeKey||state.routePosition)return;
 const top=validRouteTop(window.scrollY)?window.scrollY:0;positions.delete(state.routeKey);positions.set(state.routeKey,top);
 const saved=storedRoutePositions();for(const [key,value] of positions){saved.delete(key);saved.set(key,value);}
 try{sessionStorage.setItem(routePositionStorageKey(),JSON.stringify([...saved].slice(-100)));}catch{/* Navigation still works when browser storage is unavailable. */}
 // hashchange runs after the target history entry is active. Never write the
 // outgoing route's position into that entry.
 if(persistEntry&&state.routeHash===location.hash&&typeof history!=='undefined')try{history.replaceState({...history.state,agentRoutePosition:{key:state.routeKey,top}},'');}catch{}
}
function navigate(view,id){if(typeof saveRunHistoryEntry==='function')saveRunHistoryEntry();const hash='#/'+view+(id?'/'+encodeURIComponent(id):'');if(location.hash===hash){route();return;}location.hash=hash;}
function runsRequest(){
 if(state.view!=='runs')return '/api/runs';
 const parts=['limit=50','sort='+encodeURIComponent(state.runSort)];
 if(state.search)parts.push('search='+encodeURIComponent(state.search));
 if(state.filter&&state.filter!=='all')parts.push('status='+encodeURIComponent(state.filter));
 if(state.runAgent)parts.push('agent_id='+encodeURIComponent(state.runAgent));
 if(state.runFavorites==='only')parts.push('favorites=only');
 if(state.runVisibility&&state.runVisibility!=='active')parts.push('visibility='+encodeURIComponent(state.runVisibility));
 if(state.runDomain)parts.push('domain='+encodeURIComponent(state.runDomain));
 if(state.runAfter)parts.push('created_after='+encodeURIComponent(new Date(state.runAfter+'T00:00:00').getTime()/1000));
 if(state.runBefore){const end=new Date(state.runBefore+'T00:00:00');end.setDate(end.getDate()+1);parts.push('created_before='+encodeURIComponent(end.getTime()/1000));}
 if(state.runCursor)parts.push('cursor='+encodeURIComponent(state.runCursor));
 return '/api/runs?'+parts.join('&');
}
function updateNavigationStatus(){
 const version=$('#version');
 version.textContent='v'+state.meta.version;
 version.title='Agent Framework · '+state.meta.version;
 const alerts=[];
 for(const [id,amount,label] of [
  ['reminder-nav-count',state.operationStatus?.due_reminder_count||0,'项跟进提醒已到期'],
  ['nav-count',state.counts.total||0,'个任务，含归档'],
  ['evaluation-nav-count',state.operationStatus?.open_alert_count||0,'条待确认提醒']
 ]){
  const badge=document.getElementById(id),link=badge.closest('a');
  const count=amount>99?'99+':String(amount);
  if(badge.textContent!==count)badge.textContent=count;
  badge.hidden=!amount;
  const description=amount?amount+' '+label:'';
  if(description&&id!=='nav-count')alerts.push(description);
  if(link.dataset.count!==description){
   link.dataset.count=description;
   link.setAttribute('aria-label',[pageNames[link.dataset.nav],description].filter(Boolean).join('，'));
   link.title=link.getAttribute('aria-label');
  }
 }
 const indicator=$('#nav-workspace-alerts'),summary=alerts.join('，');
 if(indicator.title!==summary){
  indicator.title=summary;
  indicator.firstElementChild.textContent=summary;
  indicator.hidden=!summary;
 }
}
function updatePageSyncLabel(completed=false){
 if(state.pageReadIssue||(!completed&&pageRefreshCurrent()))return;
 let message;
 if(state.view==='workbench'&&!state.selected&&state.attentionInbox?.error)message='待办读取未完成 · 可在工作台重试';
 else if(state.view==='daily'&&state.dailyOperations?.selected_plan_error)message='所选计划读取未完成 · 可重试';
 else if(state.view==='runs'&&!state.selected&&state.runHistory?.error)message='运行记录读取未完成 · 可刷新列表重试';
 else if(state.view==='library'&&currentLibraryRead()?.error)message='知识库读取未完成 · 可在目录重试';
 else if(state.view==='workflows'&&!state.selected&&state.flowHistory?.error)message='工作流运行记录读取未完成 · 可重试';
 else if(state.view==='evaluations'&&(state.evaluationHistory?.error||state.evaluationAlertList?.error))
  message=(state.evaluationHistory?.error?(state.evaluationAlertList?.error?'评测历史和提醒':'评测历史'):'评测提醒')+'读取未完成 · 可重试';
 else{
  state.lastPageSync=new Date().toLocaleTimeString('zh-CN',{hour12:false});
  message='更新于 '+state.lastPageSync+' · 已同步到本机';
 }
 $('#updated').textContent=message;
}
function pollPage(resume=false){
 if(document.hidden||state.busy||state.routeErrorStatus||state.pageReadIssue?.manual)return;
 if(!resume&&state.pageReadIssue?.retryAt>performance.now())return;
 void refresh();
}
function directoryFilterEditing(){
 // Finish the keyboard selection before the next poll repaints this directory.
 if(state.view==='library')return !!$('#library-directory .select-trigger[aria-expanded="true"]');
 if(state.view==='skills')return !!$('#skill-directory-controls .select-trigger[aria-expanded="true"]');
 return state.view==='agents'&&!state.selected&&!!$('#agent-directory-filters .select-trigger[aria-expanded="true"]');
}
async function refresh(){
 // A slow old page must not serialize navigation behind a fetch or a shared
 // promise that ignores abort. Keep coalescing refreshes within the same page.
 const version=state.routeVersion,signal=state.routeReads?.signal;
 if(state.busy&&(!state.activeRefresh||state.activeRefresh.version===version)){state.refreshAgain=true;return;}
 const cycle=state.refreshCycle=(state.refreshCycle||0)+1,view=state.view,selected=state.selected,mutationRevision=state.runMutationRevision||0;
 const owner=state.activeRefresh={version};
 state.busy=true;state.refreshAgain=false;
 const stale=()=>version!==state.routeVersion||mutationRevision!==(state.runMutationRevision||0);
 const read=path=>api(path,undefined,15000,true,{workspace:state.workspaceId||'workspace-default',signal});
 try{
  if(!state.meta){
   if(!await loadWorkspaces(signal)){if(!stale())state.refreshAgain=true;return;}
   const session=await read('/api/session');if(stale())return;
   state.meta=session;state.runtimeConfig=session.runtime_config;
   state.runtimeProvider=state.runtimeConfig.settings.default_runtime==='mock'?'codex':state.runtimeConfig.settings.default_runtime;initForm();
  }
  if(stale())return;
  const workspaceDirectory=view==='workspaces';
  if(workspaceDirectory&&!await loadWorkspaces(signal)){if(!stale())state.refreshAgain=true;return;}
  if(view==='library'&&typeof restoreLibraryNavigation==='function')restoreLibraryNavigation();
  const retry=!!state.pageReadIssue||(pageRefreshCurrent()&&cycle>=state.pageRefresh.targetCycle);
  if(view==='runs')await loadRunHistory({background:true,signal,retry});
  else if(!workspaceDirectory){const data=await read(runsRequest());if(stale())return;state.runs=data.runs;state.runDomains=data.processing_domains||[];state.counts=data.counts;state.runStatusCounts=data.status_counts;state.limit=data.limit;state.runPage={filtered_total:data.filtered_total};}
  if(stale())return;
  if(!workspaceDirectory&&typeof loadOperationStatus==='function')await loadOperationStatus(signal);
  if(stale())return;
  if(view==='workbench'){
   const [,draft]=await Promise.all([loadAttention({background:true,retry,signal}),read('/api/task-draft')]);
   if(stale())return;
   applyTaskDraftReceipt(draft,state.workspaceId);
  }
  if(['daily','evaluations'].includes(view))await loadOperations({signal,force:retry});
  if(['agents','runs','workbench'].includes(view)){
   if(view==='agents'&&typeof restoreAgentDirectoryEntry==='function')restoreAgentDirectoryEntry();
   const request=state.agentListRequest||0,directory=await read('/api/agents?view=catalog');
   // A save/archive completed after this read began. Keep its committed
   // profile visible and request a fresh list instead of applying old data.
   if(stale())return;
   if(request===(state.agentListRequest||0))state.agents=directory.agents;
   else state.refreshAgain=true;
   const runs=view==='agents'&&selected?(await read('/api/runs?agent_id='+encodeURIComponent(selected)+'&limit=50')).runs:null;
   if(stale())return;
   state.agentRuns=runs;
  }
  if(view==='registry'){
   const data=await read('/api/standards');if(stale())return;
   state.registryStandards=data.standards;
  }
  if(view==='domains')await loadDomainCatalog(()=>!stale(),state.workspaceId,signal);
  if(view==='skills')await loadSkills(()=>!stale(),state.workspaceId,signal);
  if(view==='library')try{await loadLibrary({reusePending:true,background:!pageRefreshCurrent(),signal});}catch(error){
   // An HTTP reply confirms the service is reachable. Keep the application
   // shell available and show this read's recovery controls in the library.
   if(!(error.status>=400&&error.status<600)||!currentLibraryRead()?.error)throw error;
  }
  if(view==='workflows')await loadFlows(signal,{force:retry});
  if(stale())return;
  let detail=selected&&['workbench','runs'].includes(view)?await read('/api/runs/'+encodeURIComponent(selected)):null;
  if(stale())return;
  if(detail&&detail.run?.run_id!==selected&&detail.conversation?.id!==selected)throw Error('返回的任务记录不匹配');
  if(detail&&typeof selectRunDetail==='function')detail=selectRunDetail(detail,state.detail,typeof isTaskChatStreaming==='function'&&isTaskChatStreaming());
  if(detail&&typeof syncRunActionReview==='function')syncRunActionReview(detail);
  state.detail=detail;if(detail&&!state.runTabTouched)state.tab=defaultRunTab(detail.run);if(typeof recoverPageRead==='function')recoverPageRead();state.connected=true;$('#error-banner').hidden=true;$('#connection').textContent='本地服务已连接';$('#connection').dataset.status='online';updatePageSyncLabel(true);renderWorkspacePicker();updateNavigationStatus();
  const fp=JSON.stringify([state.runs,state.counts,state.runStatusCounts,state.detail,state.view,state.tab,state.search,state.filter,state.agents,state.library,state.libraryRead?.error,state.workspaces,state.flows,state.flowDetail,state.flowChats,state.skills,state.dailyOperations,state.evaluations,state.evaluationHistory?.error,state.flowHistory?.error,state.evaluationAlertList?.data,state.evaluationAlertList?.error,state.evaluationAlertFeedback,state.operationStatus,state.attention,state.attentionInbox?.error,state.attentionInbox?.pending,state.runPage,state.runHistory?.pending,state.runHistory?.error,state.runHistory?.restored,state.agentRuns,state.savedTaskDraft,state.domainCatalog,state.registryStandards,view==='workbench'&&!selected?runCalendarDay(new Date()):null]);if(fp!==state.fingerprint&&!workbenchPickerOpen()&&!runFilterEditing()&&!directoryFilterEditing()){state.fingerprint=fp;const streaming=typeof isTaskChatStreaming==='function'&&isTaskChatStreaming()&&!state.routeFocus&&document.getElementById('run-detail')?.dataset.conversationId===state.detail?.conversation?.id&&typeof taskChatStructureMatches==='function'&&taskChatStructureMatches(state.detail.conversation);if(!streaming)render();}
 }catch(e){if(!stale())showPageReadError(e);}
 finally{
  if(state.activeRefresh===owner)finishRouteRead(cycle,stale());
 }
}
function finishRouteRead(cycle,stale){
 state.activeRefresh=null;
 state.busy=false;
 if(stale)state.refreshAgain=true;
 else{
  $('#content').removeAttribute('aria-busy');
  $('#page-progress').hidden=true;
  if(typeof finishHelpNavigation==='function')finishHelpNavigation();
  if(typeof finishTaskLookupNavigation==='function')finishTaskLookupNavigation();
  if(pageRefreshCurrent()&&cycle>=state.pageRefresh.targetCycle)finishPageRefresh();
  restorePageRecoveryFocus();
 }
 if(state.nextWorkspace){
  const next=state.nextWorkspace;state.nextWorkspace=null;state.refreshAgain=false;
  switchWorkspace(next).catch(reportWorkspaceSwitchError);
 }else if(state.refreshAgain){
  state.refreshAgain=false;queueMicrotask(refresh);
 }
}
function defaultRunTab(run){
 if(run.status==='SUCCEEDED')return 'report';
 if(run.status==='WAITING_AUTH')return 'actions';
 if(['NEEDS_REVIEW','WAITING_INPUT'].includes(run.status))return 'trace';
 return 'trace';
}
function taskArea(){
 if(state.detail)return `${draftResumeBanner()}${detail()}`;
 if(state.view==='runs')return `${heading()}${runList()}`;
 const empty=!state.counts.total,resume=draftResumeBanner(),hasResume=!!resume||taskJourney.returnToTask;
 const alert=state.operationStatus?.open_alert_count?`<section class="notice" role="status">${icon('alert')}<span>有 ${state.operationStatus.open_alert_count} 条智能体评测提醒待确认。</span><a class="button secondary" href="#/evaluations">查看岗位评测</a></section>`:'';
 const content=empty?attentionPanel()+onboarding(hasResume):runStatusComposition()+learningRequestNotice()+workbenchBoard();
 const body=resume+alert+content;
 return heading(hasResume)+(empty?body:`<div class="workbench-dashboard"><div class="workbench-body">${body}</div></div>`);
}
function render(){if(state.composing)return;const evaluationReading=typeof captureEvaluationReading==='function'?captureEvaluationReading():null;const dailyReading=typeof captureDailyReading==='function'?captureDailyReading():null;const domainReading=typeof captureDomainReading==='function'?captureDomainReading():null;const workspaceReading=typeof captureWorkspaceReading==='function'?captureWorkspaceReading():null;const libraryReading=typeof captureLibraryReading==='function'?captureLibraryReading():null;const agentReading=typeof captureAgentInstructionReading==='function'?captureAgentInstructionReading():null;const detailReading=typeof captureRunDetailReading==='function'?captureRunDetailReading():null;const reviewReading=typeof captureRunReviewReading==='function'?captureRunReviewReading($('#content')):null;if(typeof deferFlowDirectoryRender==='function'&&deferFlowDirectoryRender())return;if(state.view==='runtimes'&&$('#runtime-form')){if(state.runtimeSaving)setRuntimePending(true);if(typeof syncTaskReturnBanner==='function')syncTaskReturnBanner();return;}if(state.detail){const convo=state.detail.conversation,currentTurn=convo?.turns.find(t=>t.run_id===convo.active_run_id);const announcement=convo?convo.goal+'：'+(typeof taskChatStatus==='function'?taskChatStatus(convo):chatStatus(convo.status))+'，第 '+(currentTurn?.number||convo.turns.length)+' 轮'+(convo.queued_count?'，'+convo.queued_count+' 条消息排队':''):state.detail.run.run_id+'：'+(labels[state.detail.run.status]||state.detail.run.status);if($('#run-announcement').textContent!==announcement)$('#run-announcement').textContent=announcement;}else $('#run-announcement').textContent='';const titles=pageNames;$('#crumb').textContent=titles[state.view];document.title=(state.view==='agents'&&state.selected?(state.agents.find(a=>a.id===state.selected)?.name||titles[state.view]):titles[state.view])+' · Agent Framework';$$('[data-nav]').forEach(e=>{e.classList.toggle('active',e.dataset.nav===state.view);if(e.dataset.nav===state.view)e.setAttribute('aria-current','page');else e.removeAttribute('aria-current');});const active=document.activeElement;const focusId=active?.dataset.focusSource||active?.id;const selection=active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement?[active.selectionStart,active.selectionEnd,active.selectionDirection]:null;if(typeof captureTaskConversationUI==='function')captureTaskConversationUI();const openDetails=new Set($$('#content details[open]').map(e=>e.dataset.key).filter(Boolean));const scroll=window.scrollY;const body=state.view==='daily'?dailyPage():state.view==='evaluations'?evaluationsPage():state.view==='domains'?domainsPage():state.view==='skills'?skillsPage():state.view==='workflows'?flowsPage():state.view==='workspaces'?workspacesPage():state.view==='library'?libraryPage():state.view==='agents'?agentsPage():state.view==='runtimes'?runtimeConfigPage():state.view==='registry'?registry():taskArea();$('#content').innerHTML=body;if(state.view==='runtimes'){selectRuntimeProvider(state.runtimeProvider);if(typeof attachRuntimeSettings==='function')attachRuntimeSettings();if(state.runtimeSaving)setRuntimePending(true);}$$('#content details').forEach((e,index)=>{if(!e.dataset.key)e.dataset.key=state.view+':'+(state.selected||'')+':detail:'+index;if(openDetails.has(e.dataset.key)&&!e.hasAttribute('data-chat-progress'))e.open=true;});if(typeof prepareRunDetailReading==='function')prepareRunDetailReading(detailReading);const focusTarget=focusId?document.getElementById(focusId):null;if(focusTarget){const el=focusTarget;el.focus({preventScroll:true});if(selection&&(!active.hasAttribute('data-run-review-text')||el.value===active.value)&&el.setSelectionRange&&(el.tagName==='TEXTAREA'||['text','search','url','tel','password'].includes(el.type)))el.setSelectionRange(...selection);}window.scrollTo({top:scroll,behavior:'instant'});if(state.routeFocus){focusRouteTarget(state.routeFocus);state.routeFocus=null;}if(typeof syncPageRefresh==='function')syncPageRefresh();if(typeof syncRegistryReading==='function')syncRegistryReading();if(typeof syncAttentionNavigation==='function')syncAttentionNavigation(focusId);if(typeof syncRunListNavigation==='function')syncRunListNavigation(focusId);if(typeof syncFlowHistoryNavigation==='function')syncFlowHistoryNavigation();if(typeof syncEvaluationHistoryNavigation==='function')syncEvaluationHistoryNavigation();if(typeof syncEvaluationAlertNavigation==='function')syncEvaluationAlertNavigation();if(typeof afterJourneyRender==='function')afterJourneyRender(focusId);if(typeof focusSavedAgent==='function')focusSavedAgent();if(typeof restoreTaskConversationUI==='function')restoreTaskConversationUI();if(typeof focusRunTextMatch==='function')focusRunTextMatch();if(typeof syncTaskConversationStream==='function')syncTaskConversationStream();if(typeof focusDailyPlan==='function')focusDailyPlan();if(typeof syncSkillOpeningTrigger==='function')syncSkillOpeningTrigger();if(typeof syncRunReviewCopies==='function')syncRunReviewCopies($('#content'));if(typeof restoreRunReviewReading==='function')restoreRunReviewReading($('#content'),reviewReading);if(typeof restoreAgentInstructionReading==='function')restoreAgentInstructionReading(agentReading);if(typeof restoreLibraryReading==='function')restoreLibraryReading(libraryReading);if(typeof focusCommandAsset==='function')focusCommandAsset();if(typeof restoreWorkspaceReading==='function')restoreWorkspaceReading(workspaceReading);if(typeof restoreDomainReading==='function')restoreDomainReading(domainReading);if(typeof syncDomainArchivePending==='function')syncDomainArchivePending();if(typeof restoreDailyReading==='function')restoreDailyReading(dailyReading);if(typeof syncDailyOperations==='function')syncDailyOperations();if(typeof restoreEvaluationReading==='function')restoreEvaluationReading(evaluationReading);}
function workbenchTools(){
 return `<div class="workbench-tools">
   ${typeof replyInboxEntry==='function'?replyInboxEntry():''}
   ${typeof taskReminders!=='undefined'?taskReminders.entry():''}
   <button type="button" class="text-button" id="workbench-task-shelf" data-workbench-entry aria-haspopup="dialog">${icon('file')}任务暂存箱</button>
   <button type="button" class="text-button" id="workbench-drafts" aria-haspopup="dialog">${icon('pencil')}消息草稿</button>
  </div>`;
}
function heading(hasResume=false){
 const home=state.view==='workbench',firstTask=home&&!state.counts.total;
 return `<div class="page-head run-page-head ${home?'workbench-heading':'run-history-heading'}">
  <div><h1>${home?'任务工作台':'运行记录'}</h1></div>
  <div class="toolbar" role="group" aria-label="${home?'工作台操作':'任务操作'}" data-action-group>
   ${firstTask?workbenchTools():''}
   ${home?`<a class="button secondary" id="workbench-workflows" href="#/workflows">${icon('flow')}运行工作流</a>`:''}
   ${firstTask?'':`<button id="workbench-new-task" data-workbench-entry class="button ${hasResume?'secondary':'primary'}" data-action="new">${icon('plus')}新建任务</button>`}
  </div>
 </div>`;
}
function recentConversation(){
 // Retain the workspace visibility boundary of the existing workbench response.
 const chats=state.runs.filter(r=>r.execution_mode==='conversation'&&!r.archive?.archived&&r.run_id)
  .sort((a,b)=>(b.updated_at||b.created_at)-(a.updated_at||a.created_at));
 if(!chats.length)return '';
 const [latest,...others]=chats.slice(0,6),title=esc(latest.title||latest.goal);
 const link=run=>`href="#/workbench/${encodeURIComponent(run.run_id)}" data-conversation="${esc(run.run_id)}"`;
 const open=attentionState().conversationRoute===state.routeVersion;
 return `<div class="resume-actions">
  <a id="workbench-continue" ${link(latest)} title="${title}">
   ${icon('conversation')}<strong>继续对话</strong><span class="continue-title">${title}</span>
   ${statusPill(latest.status)}${icon('arrow')}
  </a>
  ${others.length?`<button type="button" class="button secondary" id="conversation-switch" aria-expanded="${open}" aria-controls="conversation-choices">其他对话${icon('chevron')}</button>
  <div id="conversation-choices" aria-label="近期对话" role="region" ${open?'':'hidden'}>
   ${others.map(run=>`<a id="continue-${esc(run.run_id)}" ${link(run)}>
    ${icon('conversation')}<span><strong>${esc(run.title||run.goal)}</strong><small>${esc(run.agent_name||'智能体')} · ${time(run.updated_at||run.created_at)}</small></span>
    ${statusPill(run.status)}${icon('arrow')}</a>`).join('')}
  </div>`:''}
 </div>`;
}
function setConversationChoices(open){
 const toggle=$('#conversation-switch');
 if(!toggle)return;
 attentionState().conversationRoute=open?state.routeVersion:null;
 toggle.setAttribute('aria-expanded',String(open));
 $('#conversation-choices').hidden=!open;
}
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!event.isComposing&&event.target.closest('.resume-actions')&&$('#conversation-choices:not([hidden])')){
  event.preventDefault();setConversationChoices(false);$('#conversation-switch').focus();
 }
});
document.addEventListener('click',event=>{
 const toggle=event.target.closest('#conversation-switch');
 if(toggle){setConversationChoices(toggle.getAttribute('aria-expanded')!=='true');return;}
 const link=event.target.closest('.resume-actions [data-conversation]');
 if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
 state.resumeConversation={workspace:state.workspaceId,id:link.dataset.conversation,route:state.routeVersion};
});
// Only the loaded unarchived page is available here. Never imply that
// counts on a truncated page are totals for the whole workspace.
function taskWeek(runs,now=new Date()){
 const days=Array.from({length:7},(_,i)=>({date:runCalendarDay(now,i-6),count:0}));
 const lookup=new Map(days.map(day=>[day.date,day]));
 for(const run of runs){
  if(run.archive?.archived||!Number.isFinite(run.created_at)||run.created_at<=0)continue;
  const day=lookup.get(runCalendarDay(new Date(run.created_at*1000)));
  if(day)day.count++;
 }
 return days;
}
function workbenchWeek(){
 const days=taskWeek(state.runs),peak=Math.max(1,...days.map(d=>d.count));
 const partial=state.runPage?.filtered_total>state.runs.length;
 const scope=partial?'最近 '+state.runs.length+' 个未归档任务':'未归档任务';
 const bars=days.map(({date,count},i)=>{
  const label=i===6?'今天':date.slice(5).replace('-','/'),height=count/peak*38;
  const description=date+' 新建 '+count+' 个'+(partial?'（限当前加载范围）':'')+'，查看当天的未归档任务';
  return `<button type="button" class="week-column" id="week-day-${date}" data-created-on="${date}" aria-label="${description}" title="${description}">
   <b>${count}</b>
   <svg viewBox="0 0 24 40" aria-hidden="true" fill="currentColor">
    <rect class="week-track" x="2" y="1" width="20" height="38" rx="4"/>
    ${count?`<rect x="2" y="${39-height}" width="20" height="${height}" rx="${Math.min(4,height/2)}"/>`:''}
   </svg><span>${label}</span>
  </button>`;
 });
 const compactOpen=!!attentionState().weekExpanded;
 return `<div class="task-week">
  <button type="button" id="week-disclosure" aria-expanded="${compactOpen}" aria-controls="week-plot" class="text-button">${icon('calendar')}近 7 天新建${icon('chevron')}</button>
  <div id="week-plot">
   <div class="week-heading"><h3>近 7 天新建</h3><small>${scope}</small></div>
   <div class="week-columns" role="group" data-action-group aria-label="近 7 天新建，${scope}，按日期查看">${bars.join('')}</div>
  </div>
 </div>`;
}
document.addEventListener('click',event=>{
 const toggle=event.target.closest('#week-disclosure');
 if(toggle){
  const h=attentionState();
  h.weekExpanded=!h.weekExpanded;
  toggle.setAttribute('aria-expanded',String(h.weekExpanded));
  return;
 }
 const day=event.target.closest('[data-created-on]');
 if(day)openHistoryFromWorkbench('all','','active',day.id,day.dataset.createdOn);
});
function statusRing(entries,total){
 let offset=0;
 const arcs=entries.filter(([,count])=>count).map(([,count,color])=>{
  const share=count/total*100,start=offset;
  offset+=share;
  return `<circle class="ring-${color}" cx="24" cy="24" r="20" pathLength="100" stroke-dasharray="${share===100?'none':share+' 100'}" stroke-dashoffset="${-start}"/>`;
 });
 return `<svg class="status-ring" aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke-width="6"><g transform="rotate(-90 24 24)">${arcs.join('')}</g></svg>`;
}
function statusTrack(entries,total){
 let offset=0;
 return `<svg class="run-composition-track" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">${entries.filter(([,count])=>count>0).map(([,count,color])=>{const x=offset,width=count/total*100;offset+=width;return `<rect class="run-composition-segment ${color}" x="${x}" y="0" width="${width}" height="10"></rect>`;}).join('')}</svg>`;
}
function runStatusRows(){
 // A filtered page of runs and the attention inbox both have narrower scopes.
 // Only use full workspace counts from the same response as the overview.
 const data=state.runStatusCounts;
 if(!data||state.counts.other==null)return [];
 const rows=[];
 let total=0;
 for(const [status,entry] of Object.entries(data)){
  if(!entry)return [];
  const {active,archived,group}=entry;
  if(!Object.hasOwn(labels,status)||![active,archived].every(n=>Number.isSafeInteger(n)&&n>=0))return [];
  if(!active&&!archived)continue;
  rows.push({status,active,archived,group,all:active+archived});
  total+=active+archived;
 }
 if(total!==state.counts.total)return [];
 const order=Object.keys(labels);
 return rows.sort((a,b)=>order.indexOf(a.status)-order.indexOf(b.status));
}
function runStatusBreakdown(rows,history){
 const visibility={active:'未归档',archived:'已归档',all:'全部'};
 const onlyStatus=history&&state.runFavorites!=='only'&&!state.search&&!state.runAgent&&!state.runDomain&&!state.runAfter&&!state.runBefore;
 const row=({status,active,archived,all})=>{
  const name=status==='all'?'全部状态':labels[status];
  const values={active,archived,all};
  const cells=Object.entries(visibility).map(([scope,title])=>{
   const count=values[scope],id='run-count-'+status+'-'+scope;
   if(!count)return '<td><span class="run-count-zero">0</span></td>';
   const selected=onlyStatus&&state.filter===status&&state.runVisibility===scope;
   return `<td><button type="button" id="${id}" data-run-filter="${status}" data-run-visibility="${scope}"
    aria-label="查看${name}，${scope==='all'?'含归档':title}，${count} 个任务" ${history?`aria-pressed="${selected}"`:''}>
    ${count}${icon('arrow')}</button></td>`;
  });
  return `<tr><th scope="row">${name}</th>${cells.join('')}</tr>`;
 };
 const archived=rows.reduce((sum,r)=>sum+r.archived,0),all=state.counts.total;
 const title=history?'点击数量查看对应任务，会清除其他筛选条件。':'点击数字查看任务。待办还包括工作流和每日计划。';
 return `<div id="run-breakdown" ${runStatusExpanded()?'':'hidden'}>
  <p id="run-breakdown-help">${title}</p>
  <table aria-label="各状态的任务数量" aria-describedby="run-breakdown-help">
   <thead><tr><th scope="col">任务状态</th>${Object.values(visibility).map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead>
   <tbody>${rows.map(row).join('')}</tbody>
   <tfoot>${row({status:'all',active:all-archived,archived,all})}</tfoot>
  </table>
 </div>`;
}
function runStatusContext(){
 return state.view==='workbench'?attentionState():runHistoryState();
}
function runStatusExpanded(){
 return !!runStatusContext().statusExpanded;
}
function toggleRunStatus(expand){
 const button=$('#run-breakdown-toggle'),panel=$('#run-breakdown');
 if(!button||!panel)return;
 runStatusContext().statusExpanded=expand;
 panel.hidden=!expand;
 button.setAttribute('aria-expanded',String(expand));
}
function runGroupSummary(filter,rows){
 if(!filter?.startsWith('group:'))return null;
 const group=filter.slice(6),members=rows.filter(row=>row.group===group);
 if(!members.length||members.reduce((sum,row)=>sum+row.all,0)!==state.counts[group])return null;
 const specific=members.length===1&&!(group==='running'&&members[0].status==='CREATED');
 return {label:specific?labels[members[0].status]:null,note:members.map(row=>labels[row.status]+' '+row.all+' 个').join('，')};
}
function archiveArtwork(){
 return `<svg class="archive-art" viewBox="0 0 144 122" fill="none" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
 <ellipse cx="70" cy="106" rx="58" ry="10" fill="currentColor" opacity=".09"/>
 <path d="M18 41 105 26l10 52-70 18-27-6Z" fill="currentColor"/>
 <path d="m29 53-4-25 22-4 9 5 42-7 3 18" fill="var(--object-edge)" stroke="currentColor"/>
 <g transform="rotate(10 81 51)"><rect x="53" y="11" width="55" height="78" rx="6" stroke="var(--feature-line)" fill="var(--surface)"/>
 <path d="M63 23h20m-20 7h34M63 37h29" stroke="currentColor" opacity=".65"/></g>
 <path d="M18 41 43 53l4 54-26-11Z" fill="var(--object-face)"/>
 <path d="m42 53 84-14-6 52-73 16Z" fill="var(--object-edge)" stroke="currentColor"/>
 <path d="M18 41 42 53l84-14-1 10-82 15L18 52Z" stroke="currentColor" fill="var(--object-light)"/>
 <path d="m68 69 30-6-1 13-28 6Z" stroke="currentColor" fill="var(--surface)"/>
 <path d="m76 74 14-3M17 16v10m-5-5h10m105 1v8m-4-4h8" stroke="currentColor"/>
 </svg>`;
}
function archiveDistribution(rows,total){
 if(!rows.length)return '';
 const archived=rows.reduce((n,r)=>n+r.archived,0);
 const option=(key,label,count)=>`<button class="archive-share" type="button" id="history-scope-${key}" data-run-visibility="${key}" data-run-filter="all" aria-label="查看全部${label}任务，${count} 个，清除其他筛选">
   <span>${label}</span><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width="${count/total*100}" height="6" fill="currentColor"/></svg>
   <b>${count}</b>${icon('arrow')}
  </button>`;
 return `<div class="archive-distribution" role="group" aria-label="按归档状态查看任务" data-action-group>
  ${archiveArtwork()}<div>${option('active','未归档',total-archived)}${option('archived','已归档',archived)}</div>
 </div>`;
}
function runStatusComposition(history=false){
 const {total,running,waiting,succeeded}=state.counts;if(!total)return '';
 const other=state.counts.other??Math.max(0,total-running-waiting-succeeded);
 const rows=runStatusRows();
 const entries=[
  ['执行中',running,'blue','group:running','执行、验收、核对或停止中'],
  ['等待响应',waiting,'amber','group:waiting','等待授权、材料、人工核对或恢复'],
  ['已完成',succeeded,'green','SUCCEEDED','已通过验收'],
  ['其他状态',other,'neutral',state.counts.other==null?null:'group:other','包括待启动、排队、失败、过期和已取消的任务']
 ];
 const percent=n=>n>0&&n/total<.005?'不足 1%':n<total&&n/total>=.995?'超过 99%':Math.round(n/total*100)+'%';
 const onlyStatus=history&&state.runVisibility==='all'&&state.runFavorites!=='only'&&!state.search&&!state.runAgent&&!state.runDomain&&!state.runAfter&&!state.runBefore;
 const legend=entries.map(([label,count,color,filter,note])=>{
  const summary=runGroupSummary(filter,rows);
  if(summary){label=summary.label||label;note=summary.note;}
  const share=percent(count);
  const content=`<span class="run-composition-dot" aria-hidden="true"></span><span>${label}</span><strong>${count}</strong><small>${share.replace('不足 ','&lt;').replace('超过 ','&gt;')}</small>`;
  const attrs=`id="run-summary-${color}" class="run-composition-item ${color}" title="${note}"`;
  if(!filter)return `<div ${attrs}>${content}</div>`;
  const pressed=history?`aria-pressed="${onlyStatus&&state.filter===filter}"`:'';
  return `<button type="button" ${attrs} data-run-filter="${filter}" ${pressed} aria-label="查看${label}任务，${count} 个，占${share}，含归档${summary&&!summary.label?'。'+note:''}">${content}</button>`;
 });
 return `<section class="run-composition panel ${history?'is-compact':'workbench-overview'}" aria-labelledby="run-composition-title">
  <div class="run-composition-heading"><div>
   <h2 id="run-composition-title">任务状态分布</h2>
   <button type="button" class="text-button" id="run-summary-all" data-run-filter="all" aria-label="查看全部 ${total} 个任务，含归档">全部 ${total} 个任务（含归档）${icon('arrow')}</button>
   ${history&&hasRunFilters()?'<span class="run-summary-note">汇总不随筛选变化</span>':''}
  </div>
  ${history?`<strong>${percent(succeeded)}<small>已完成</small></strong>`:''}
  ${rows.length?`<button type="button" id="run-breakdown-toggle" class="text-button" aria-controls="run-breakdown" aria-expanded="${runStatusExpanded()}">状态明细${icon('chevron')}</button>`:''}</div>
  ${history?`<div class="history-overview"><div>${statusTrack(entries,total)}`:`<div class="workbench-visuals"><div class="workbench-stats"><div class="status-share">${statusRing(entries,total)}<div><strong>${percent(succeeded)}</strong><small>完成率</small></div></div>`}
  <div class="run-composition-legend">${legend.join('')}</div>
  ${history?`</div>${archiveDistribution(rows,total)}</div>`:`</div>${workbenchWeek()}</div>`}
  ${rows.length?runStatusBreakdown(rows,history):''}
  ${history?'':recentConversation()}
 </section>`;
}
// The same assistant appears in the directory and beside the first task.
function workspaceDiagram(){
 return `<div class="workspace-diagram" aria-hidden="true">
  <svg viewBox="0 0 400 216" fill="none" stroke-linecap="round" stroke-linejoin="round">
   <g stroke="var(--feature-line)" stroke-width="1.5">
    <path d="m203 13 185 91-185 94L12 104Z" stroke-dasharray="3 6"/>
    <path d="M7 133 165 53m78 113 151-76M43 55l300 152M60 173 367 22" opacity=".64"/>
    <path d="M79 72v44l76 38m165-86v53l-66 33" stroke="var(--illustration)" stroke-dasharray="5 5"/>
   </g>
   <g fill="var(--illustration)"><circle cx="79" cy="116" r="3.5"/><circle cx="320" cy="121" r="3.5"/><circle cx="327" cy="199" r="3"/><circle cx="116" cy="79" r="2"/></g>
   <g transform="rotate(-8 64 65)" stroke="var(--blue)" stroke-width="2">
    <rect x="35" y="27" width="75" height="93" rx="12" fill="var(--feature-line)" stroke="none"/>
    <rect x="32" y="21" width="75" height="93" rx="12" fill="var(--surface)"/>
    <rect x="55" y="14" width="29" height="14" rx="5" fill="var(--feature-line)"/>
    <path d="m44 48 4 4 7-8m-11 24 4 4 7-8m-11 24 4 4 7-8" stroke-width="3"/>
    <path d="M64 48h29M64 68h25M64 88h18" stroke="var(--feature-line)" stroke-width="5"/>
   </g>
   <g transform="rotate(7 323 60)" stroke="var(--progress)" stroke-width="2">
    <path d="M296 25h63q12 0 12 12v34q0 12-12 12h-37l-20 16V83h-6q-12 0-12-12V37q0-12 12-12Z" stroke="none" fill="var(--progress)" opacity=".18"/>
    <path d="M292 19h63q12 0 12 12v34q0 12-12 12h-37l-20 16V77h-6q-12 0-12-12V31q0-12 12-12Z" fill="var(--surface)"/>
    <path d="M303 40h43m-43 15h29" stroke-width="5"/>
   </g>
   <g stroke="var(--blue)" stroke-width="2">
    <path d="M314 144h40m-20-20v40" opacity=".45"/>
    <circle cx="334" cy="144" r="15" fill="var(--blue)"/><path d="m327 144 5 5 9-10" stroke="var(--canvas)" stroke-width="3"/>
    <path d="M18 126v14m-7-7h14m252 54v12m-6-6h12M131 14v12m-6-6h12"/>
   </g>
  </svg>
  ${agentPortrait()}
 </div>`;
}
function emptyIllustration(glyph){
 // A small stack of sheets leaves room for a recovery action in filtered lists.
 return `<svg class="empty-illustration" viewBox="0 0 144 88" fill="none" aria-hidden="true" focusable="false">
  <g stroke="var(--feature-line)" stroke-width="1.5">
   <path d="M4 62h136M18 70h108" stroke-dasharray="3 5"/>
   <rect x="30" y="21" width="51" height="57" rx="8" transform="rotate(-16 55 50)" fill="var(--feature)"/>
   <rect x="63" y="20" width="51" height="57" rx="8" transform="rotate(14 88 49)" fill="var(--feature)"/>
   <rect x="45" y="8" width="54" height="66" rx="9" fill="var(--surface)"/>
   <path d="M59 58h26M64 64h16" stroke-linecap="round"/>
  </g>
  <path d="${paths[glyph]}" transform="translate(53 14) scale(1.6)" stroke="var(--blue)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
 </svg>`;
}
function onboarding(hasResume){
 const agents=(state.agents||[]).filter(agent=>!agent.archived),single=agents.length===1?agents[0]:null;
 const current=agents.length?1:0,draft=typeof readAgentDraft==='function'?readAgentDraft():null;
 const steps=[['准备智能体','选择运行方式，写下可重复使用的工作指令。'],['交代任务目标','说明背景、要求和期望的交付物。'],['查看结果与追问','跟进进度，在同一对话中补充要求。']];
 const style=hasResume?'secondary':'primary';
 const resumeAgent=draft&&!draft.invalid?`<button id="workbench-resume-agent" data-workbench-entry class="button ${current?'secondary':style}" data-agent-draft-resume>${draft.requestId?'核对智能体保存':'继续编辑智能体'}${icon('arrow')}</button>`:'';
 let title='创建你的第一个智能体',description='为智能体命名，选择运行方式并写下工作指令。';
 let action=`<button id="workbench-create-agent" data-workbench-entry class="button ${style}" data-action="new-agent">创建执行智能体${icon('arrow')}</button>`;
 let link='runtimes',label='配置真实模型',note='模拟运行无需 API Key，不会调用真实模型。';
 if(current){
  title='交办你的第一个任务';
  description=single?`<a class="onboarding-agent" href="${agentDirectoryHref(single)}" title="${esc(single.name)}">${esc(single.name)}</a><span>${esc(agentRuntimeLabel(single.runtime))} · v${single.revision}</span>`:`有 ${agents.length} 个可用智能体。选择一个，再写下你的任务目标。`;
  action=`<button id="workbench-first-task" data-workbench-entry class="button ${style}" data-action="new" ${single?`data-onboarding-agent="${esc(single.id)}" data-onboarding-revision="${single.revision}"`:''}>创建第一个任务${icon('arrow')}</button>`;
  link='agents';label='管理智能体';note=single?.runtime==='mock'?note:'确认目标和智能体后，再点击「开始任务」。';
 }else if(draft){
  title=draft.invalid?'智能体草稿无法读取':draft.requestId?'核对上次保存结果':'继续准备智能体';
  description=draft.invalid?'请前往智能体目录，检查当前标签页的恢复副本。':`<span class="onboarding-agent" title="${esc(draft.fields.name)}">${esc(draft.fields.name||'未命名智能体')}</span>`;
  action=draft.invalid?`<a id="workbench-check-agent" class="button ${style}" href="#/agents">检查恢复副本${icon('arrow')}</a>`:resumeAgent;
  note=draft.invalid?'未读取草稿内容，也未发送保存请求。':'恢复副本仅保留在当前标签页。';
 }
 return `<section class="panel onboarding" aria-labelledby="onboarding-title">
  <div class="onboarding-lead">
   <div class="onboarding-intro">
   <div class="onboarding-kicker">${icon(current?'pencil':draft?'file':'agent')}${current?'开始任务':draft?'智能体草稿':'开始使用'}</div>
   <h2 id="onboarding-title">${title}</h2>
   <p class="onboarding-description">${description}</p>
   <div class="onboarding-actions">${action}${current&&resumeAgent?resumeAgent:`<a class="text-button" href="#/${link}">${label}${icon('arrow')}</a>`}</div>
   <p class="onboarding-note">${icon('shield')}${note}</p>
   </div>
   ${workspaceDiagram()}
  </div>
  <ol class="onboarding-steps" aria-label="开始使用的步骤">${steps.map(([name,help],index)=>`<li class="${index<current?'is-complete':index===current?'is-current':''}" ${index===current?'aria-current="step"':''}>
   <span class="onboarding-step-marker" aria-hidden="true">${index<current?icon('check'):index+1}</span>
   <div><div class="onboarding-step-heading"><strong>${name}</strong>${index<=current?`<span class="onboarding-step-state">${index<current?'已保存':'第 '+(index+1)+' 步，共 3 步'}</span>`:''}</div><small>${help}</small></div>
  </li>`).join('')}</ol>
  ${!current&&!draft&&!hasResume?onboardingExamples():''}
 </section>`;
}

function setRunListFilter(key,value,debounce=false){
 if(state.view==='workbench'){
  attentionState().recent[key]=value;
  renderAttention();
 }else{
  state[key]=value;
  refreshRunList(debounce);
 }
}
function openHistoryFromWorkbench(filter,search='',visibility='all',control='',day=''){
 const history=runHistoryState(),fromCount=control.startsWith('run-count-');
 if(state.view==='workbench'){
  attentionState().returnFocus={view:'runs',id:null,route:location.hash,control,top:window.scrollY};
 }
 Object.assign(state,{filter,search,runVisibility:visibility,runFavorites:'all',runAgent:'',runDomain:'',runAfter:day,runBefore:day,runDateDraft:null,runSort:'created_desc',runFiltersOpen:false});
 resetRunCursor();
 if(fromCount||day){
  history.statusExpanded=false;
  if(state.view==='runs')state.routeFocus='runs-heading';
  else history.focusResultsFrom=state.routeVersion;
 }
 if(state.view==='runs'&&!state.selected)refreshRunList();else navigate('runs');
}
document.addEventListener('keydown',event=>{
 if(event.key!=='Escape'||event.isComposing||!event.target.closest?.('#run-breakdown,#run-breakdown-toggle')||!runStatusExpanded())return;
 event.preventDefault();
 toggleRunStatus(false);
 $('#run-breakdown-toggle').focus();
});
document.addEventListener('click',event=>{
 const toggle=event.target.closest('#run-breakdown-toggle');
 if(toggle)return toggleRunStatus(toggle.getAttribute('aria-expanded')!=='true');
 const summary=event.target.closest('[data-run-filter]');
 if(summary)return openHistoryFromWorkbench(summary.dataset.runFilter,'',summary.dataset.runVisibility||'all',summary.id);
 if(state.view!=='workbench'||state.selected)return;
 if(event.target.closest('[data-recent-reset]')){
  attentionState().recent={search:'',filter:'all'};renderAttention();$('#run-search')?.focus({preventScroll:true});
 }
 if(event.target.closest('[data-recent-history]')){
  const {filter,search}=attentionState().recent;
  if(state.runPage?.filtered_total===0)openHistoryFromWorkbench('all','','archived','recent-all');
  else openHistoryFromWorkbench(filter,search.trim(),'active','recent-all');
 }
});
function hasRunFilters(){return (state.view==='runs'&&state.runFavorites==='only')||(state.view==='runs'&&state.runVisibility&&state.runVisibility!=='active')||!!(state.search||state.filter!=='all'||state.runAgent||state.runDomain||state.runAfter||state.runBefore);}
function runAgentFilterLabel(id){const agent=(state.agents||[]).find(a=>a.id===id);return agent?agent.name+(agent.archived?' · 已归档':''):'目录中未找到 · '+id;}
function runDomainFilterLabel(id){return id==='none'?'未指定领域':(state.runDomains||[]).find(d=>d.id===id)?.name||'目录中未找到 · '+id;}
function runFilterChips(query=state){
 const items=[];
 if(query.search)items.push(['search','搜索：'+query.search]);
 if(query.filter!=='all'){
  const label=runGroupLabels()[query.filter]||labels[query.filter]||query.filter;
  const specific=query===state&&runGroupSummary(query.filter,runStatusRows())?.label;
  items.push(['status','状态：'+label+(specific?'（'+specific+'）':'')]);
 }
 if(query.runFavorites==='only')items.push(['favorites','只看收藏']);
 if(query.runAgent)items.push(['agent','智能体：'+runAgentFilterLabel(query.runAgent)]);
 if(query.runDomain)items.push(['domain','领域：'+runDomainFilterLabel(query.runDomain)]);
 if(query.runAfter)items.push(['after','自 '+query.runAfter]);if(query.runBefore)items.push(['before','至 '+query.runBefore]);
 if(query.runVisibility&&query.runVisibility!=='active')items.push(['visibility',query.runVisibility==='archived'?'已归档任务':'包含已归档任务']);
 return items;
}
function runListRow(r,batch){
 const title=r.title||r.goal,agent=r.agent_name||'内置 Agent',updated=r.updated_at||r.created_at;
 const mode=r.execution_mode?'按目标执行':r.scenario==='normal'?'业务流程':scenario(r.scenario),linkId=runListLinkId(r.run_id);
 const info=(label,value,cls='')=>`<div><dt>${label}</dt><dd class="${cls}">${esc(value||'—')}</dd></div>`;
 const review=!r.job?.active&&!['CREATED','RUNNING','VERIFYING','RECONCILING','CANCELLING'].includes(r.status);
 return `<tr data-run="${esc(r.run_id)}" class="${r.run_id===state.selected?'selected':''}">
  ${batch?runBatchCell(r,linkId,title):''}
  <td class="run-row-task"><span class="run-type-mark" title="${r.execution_mode==='conversation'?'任务对话':'执行记录'}" aria-hidden="true">${icon(r.execution_mode==='conversation'?'conversation':'list')}</span><a id="${linkId}" class="task-link" href="#/${state.view}/${encodeURIComponent(r.run_id)}" data-run="${esc(r.run_id)}">${esc(title)}</a>
   <details class="run-row-info" data-key="${esc('run-info:'+state.workspaceId+':'+r.run_id)}"><summary id="${linkId}-info" aria-label="任务信息：${esc(title)}"><span class="run-row-agent">${esc(agent)}</span><span class="run-row-info-label">任务信息<span aria-hidden="true">›</span></span></summary>
    <dl class="run-row-facts">${r.title&&r.title!==r.goal?info('任务名称',r.title):''}${info('任务目标',r.goal,'run-row-goal')}${info('执行智能体',agent)}${info('执行方式',mode)}${info('运行时',runtimeLabel(r.planner_ref))}<div><dt>最近更新</dt><dd>${time(updated,true)}</dd></div>${info('运行 ID',r.run_id,'mono')}${r.change_id?info('变更 ID',r.change_id,'mono'):''}</dl>
   </details>${typeof renderRunTextMatch==='function'?renderRunTextMatch(r):''}
  </td>
  <td class="status-cell"><div class="run-row-status">${statusPill(r.status)}${r.queue_paused&&r.status!=='QUEUE_PAUSED'?'<span class="pill warn">队列已暂停</span>':''}${r.favorite?.favorited?'<span class="pill">已收藏</span>':''}${r.archive?.archived?'<span class="pill">已归档</span>':''}</div><span class="run-row-compact-time"><span>最近更新</span><span class="run-updated-time">${time(updated)}</span></span></td>
  <td class="run-row-updated"><span class="run-updated-time">${time(updated)}</span></td>
  ${batch?'':`<td class="arrow-cell">${review?`<button class="button secondary run-review-button" data-retrospective="${esc(r.run_id)}" aria-label="复盘 ${esc(title)}">复盘</button>`:`<span aria-hidden="true">${icon('arrow')}</span>`}</td>`}
 </tr>`;
}
function timelineRows(rows){
 const update=state.runSort.startsWith('updated'),label=update?'更新':'创建';
 const grouped=new Map();
 for(const row of rows){
  const stamp=update?(row.updated_at||row.created_at):row.created_at;
  const day=Number.isFinite(stamp)&&stamp>0?runCalendarDay(new Date(stamp*1000)):'日期未知';
  if(!grouped.has(day))grouped.set(day,[]);
  grouped.get(day).push(row);
 }
 return [...grouped].map(([date,items])=>`<tbody class="timeline-day">
  <tr class="timeline-stamp"><th scope="rowgroup" colspan="4">${icon('calendar')}${date}<small>本页${label} ${items.length} 个任务</small></th></tr>
  ${items.map(row=>runListRow(row,null)).join('')}</tbody>`).join('');
}
document.addEventListener('click',event=>{
 const button=event.target.closest('#run-timeline');
 if(!button||state.view!=='runs'||state.selected)return;
 const h=runHistoryState();
 h.timeline=!h.timeline;
 render();
});
function runListTable(rows,pending,batch=null){
 const timeline=state.view==='runs'&&!batch&&runHistoryState().timeline;
 return `<div class="table-wrap" aria-busy="${pending}"><table class="run-list-table${timeline?' run-timeline':''}">
  <colgroup>${batch?'<col class="run-col-select">':''}<col><col class="run-col-status"><col class="run-col-updated">${batch?'':'<col class="run-col-actions">'}</colgroup>
  <thead><tr>${batch?'<th scope="col" class="run-batch-select">选择</th>':''}<th scope="col">任务 / 智能体</th><th scope="col">状态</th><th scope="col" class="run-row-updated">最近更新</th>${batch?'':'<th scope="col">操作</th>'}</tr></thead>
  ${timeline?timelineRows(rows):`<tbody>${rows.map(r=>runListRow(r,batch)).join('')}</tbody>`}</table></div>`;
}
function runGroupLabels(){
 return {'group:running':'执行中与核对中','group:waiting':'全部等待响应',...(state.counts.other==null?{}:{'group:other':'其他状态'})};
}
function runStatusFilter(filter){
 // AUTHORIZED describes permission inside a WAITING_AUTH run. It never
 // appears as a separate catalog status or a valid history filter.
 const {AUTHORIZED,...runLabels}=labels;
 const options={...runGroupLabels(),...runLabels};
 return `<select id="status-filter" data-picker-search="false" aria-label="按运行状态筛选"><option value="all">全部状态</option>${Object.entries(options).map(([key,val])=>`<option value="${key}" ${filter===key?'selected':''}>${val}</option>`).join('')}</select>`;
}
function recentRuns(){
 const {search,filter}=attentionState().recent,q=search.trim().toLowerCase();
 const rows=state.runs.filter(r=>runMatchesFilter(r,filter)&&[r.title,r.goal,r.change_id,r.run_id,r.agent_name,scenario(r.scenario)].join(' ').toLowerCase().includes(q));
 const active=state.runPage?.filtered_total??state.runs.length,filtered=!!q||filter!=='all',limited=state.runs.length<active;
 const range=limited?`最近 ${state.runs.length} 个未归档任务`:'未归档任务';
 const count=filtered?`${range}中匹配 ${rows.length} 条`:`共 ${active} 个未归档任务`;
 return `<section class="panel run-list-panel recent-runs" aria-labelledby="runs-heading">
  <h2 id="runs-heading" class="sr-only" tabindex="-1">最近运行</h2>
  ${active?`<div class="run-filter-toolbar">
   <div class="filter-input">${icon('search')}<input id="run-search" type="search" maxlength="200" aria-label="搜索${range}" placeholder="搜索名称、目标、智能体或运行 ID" value="${esc(search)}"></div>
   ${runStatusFilter(filter)}
   ${filtered?'<button id="recent-reset" class="text-button" type="button" data-recent-reset>清除筛选</button>':''}
  </div>`:''}
  <div class="recent-results"><span role="status">${count}${rows.length?' · 显示 '+Math.min(rows.length,6)+' 条':''}</span>
   <button type="button" id="recent-all" class="text-button" data-recent-history>${!active?'查看归档任务':filtered?'在运行记录中搜索':'查看未归档任务'}${icon('arrow')}</button></div>
  ${rows.length?runListTable(rows.slice(0,6),false):`<div class="empty">${emptyIllustration(active?'search':'clock')}<h3>${active?'最近运行中没有匹配项':'任务均已归档'}</h3><p>${active?'可更换关键词，或在运行记录中搜索完整消息。':'可在运行记录中查看或恢复已归档任务。'}</p></div>`}
 </section>`;
}
function runList(){
 const history=runHistoryState(),ready=Boolean(history.data&&history.dataPath===runsRequest()),rows=ready?state.runs:[],total=ready?(state.runPage?.filtered_total??0):'—';
 const chips=runFilterChips(),dates=state.runDateDraft||{after:state.runAfter,before:state.runBefore};
 const missingAgent=state.runAgent&&!(state.agents||[]).some(a=>a.id===state.runAgent),missingDomain=state.runDomain&&state.runDomain!=='none'&&!(state.runDomains||[]).some(d=>d.id===state.runDomain);
 const dateAttrs=state.runDateDraft?' aria-invalid="true" aria-describedby="run-date-error"':'';
 const advanced=`<div id="run-filter-panel" class="run-advanced-filters" role="region" aria-label="更多筛选条件" ${state.runFiltersOpen?'':'hidden'}><label>显示范围<select id="run-visibility-filter" aria-label="任务归档范围" data-picker-search="false"><option value="active" ${!state.runVisibility||state.runVisibility==='active'?'selected':''}>未归档任务</option><option value="archived" ${state.runVisibility==='archived'?'selected':''}>已归档任务</option><option value="all" ${state.runVisibility==='all'?'selected':''}>全部任务（含归档）</option></select></label><label>执行智能体<select id="run-agent-filter" aria-label="按智能体筛选"><option value="">全部智能体</option>${missingAgent?`<option value="${esc(state.runAgent)}" selected disabled>${esc(runAgentFilterLabel(state.runAgent))}</option>`:''}${(state.agents||[]).map(a=>`<option value="${esc(a.id)}" ${state.runAgent===a.id?'selected':''}>${esc(a.name)}${a.archived?' · 已归档':''}</option>`).join('')}</select></label><label>处理领域<select id="run-domain-filter" aria-label="按处理领域筛选"><option value="">全部领域</option>${missingDomain?`<option value="${esc(state.runDomain)}" selected disabled>${esc(runDomainFilterLabel(state.runDomain))}</option>`:''}<option value="none" ${state.runDomain==='none'?'selected':''}>未指定领域</option>${(state.runDomains||[]).map(d=>`<option value="${esc(d.id)}" ${state.runDomain===d.id?'selected':''}>${esc(d.name)}</option>`).join('')}</select></label>${runDateShortcuts(dates)}<label>创建日期 · 从<input id="run-after" type="date" value="${esc(dates.after)}" ${dates.before?'max="'+esc(dates.before)+'"':''} aria-label="创建开始日期"${dateAttrs}></label><label>创建日期 · 至<input id="run-before" type="date" value="${esc(dates.before)}" ${dates.after?'min="'+esc(dates.after)+'"':''} aria-label="创建结束日期"${dateAttrs}></label><p id="run-date-error" class="run-date-error" role="alert" ${state.runDateDraft?'':'hidden'}>日期范围未应用：结束日期不能早于开始日期，请调整日期。</p></div>`;
 const sort=`<button id="run-favorites-filter" type="button" class="run-filter-toggle" data-run-favorites aria-pressed="${state.runFavorites==='only'}">只看收藏</button><select id="run-sort" data-picker-search="false" aria-label="运行排序">${Object.entries(runSortLabels).map(([key,label])=>`<option value="${key}" ${state.runSort===key?'selected':''}>${label}</option>`).join('')}</select><button id="run-filters-toggle" type="button" class="run-filter-toggle" data-action="toggle-run-filters" aria-expanded="${!!state.runFiltersOpen}" aria-controls="run-filter-panel" aria-label="更多筛选条件${chips.length?`，当前已应用 ${chips.length} 项条件`:''}">${icon('sliders')}筛选${chips.length?`<span class="run-filter-count">${chips.length}</span>`:''}</button>`;
 const applied=hasRunFilters()?`<div class="run-filter-chips" role="group" aria-label="已应用的筛选条件"><span class="run-filter-caption">当前条件</span>${chips.map(([key,label])=>`<button id="run-filter-remove-${key}" type="button" class="run-filter-chip" data-run-clear="${key}" aria-label="移除${esc(label)}" title="${esc(label)}"><span>${esc(label)}</span>${icon('close')}</button>`).join('')}<button id="run-filters-clear" type="button" class="text-button" data-action="clear-filter">清除全部</button>
 <button id="run-preset-save" type="button" class="text-button" data-run-presets="new" aria-haspopup="dialog">保存筛选</button></div>`:'';
 const pagination=state.runCursorStack.length||state.runPage?.next_cursor?`<div class="run-pagination"><span>第 ${state.runCursorStack.length+1} 页</span><div class="toolbar"><button class="button secondary" data-run-page="prev" ${state.runCursorStack.length&&!history.pending&&!history.error?'':'disabled'}>上一页</button><button class="button secondary" data-run-page="next" ${state.runPage?.next_cursor&&!history.pending&&!history.error?'':'disabled'}>下一页</button></div></div>`:'';
 const resultCount=!ready?'等待读取结果':total?'显示 '+rows.length+' / '+total+' 条':'共 0 条记录';
 const batch=runBatchControls(history,rows);
 const navigation=pagination||batch.bar?`<div id="run-list-navigation" class="run-list-navigation" role="${batch.bar?'group':'navigation'}" aria-label="${batch.bar?'批量整理与分页':'运行记录分页'}">${pagination?`<span class="run-result-count">${resultCount}</span>${pagination}`:''}${batch.bar}</div>`:'';
 return `${typeof learningRequestNotice==='function'?learningRequestNotice():''}${runStatusComposition(true)}<section class="panel run-list-panel" aria-labelledby="runs-heading"><div class="panel-heading run-list-heading"><h2 id="runs-heading" tabindex="-1">${state.runVisibility==='archived'?'已归档任务':state.runVisibility==='all'?'全部运行（含归档）':'未归档任务'} <small>${total}</small></h2>
  <div class="run-heading-tools">
   ${history.batch?'':`<button id="run-timeline" type="button" class="text-button" aria-pressed="${!!history.timeline}" title="按当前排序日期分组">${icon('clock')}时间轴</button>`}
   <button type="button" id="run-reply-library" aria-haspopup="dialog" class="text-button">${icon('bookmark')}已标记回复</button>
   ${batch.toggle}
   <button type="button" id="run-presets" aria-haspopup="dialog" class="text-button" data-run-presets="list">${icon('sliders')}常用筛选</button>
   <button id="run-history-refresh" type="button" class="button secondary" data-run-history="retry" ${history.pending?'disabled aria-busy="true"':''}>刷新列表</button>
  </div>
 </div>
 <div class="run-filter-toolbar"><div class="filter-input">${icon('search')}<input id="run-search" type="search" maxlength="200" aria-label="搜索任务、消息正文或运行 ID" placeholder="搜索任务、消息或运行 ID" value="${esc(state.search)}"></div>${runStatusFilter(state.filter)}${sort}</div>${applied}${advanced}
 ${state.runDateDraft&&!state.runFiltersOpen?'<button type="button" class="text-button run-date-warning" id="run-fix-date">日期范围未应用，调整日期</button>':''}
 ${runHistoryNotice()}${navigation}${rows.length?runListTable(rows,Boolean(history?.pending),history.batch):(!ready||history.pending||history.error)?'':runHistoryEmpty(total)}<div class="table-bottom"><span>${resultCount}</span></div></section>`;
}
function fact(label,value,mono=false){return `<div class="fact"><dt>${esc(label)}</dt><dd class="${mono?'mono':''}">${esc(value??'—')}</dd></div>`;}
function detail(){return renderRunDetail(state.detail);}
function download(id,kind,title){return `<a href="/api/runs/${encodeURIComponent(id)}/download?kind=${kind}&${downloadScope()}" download>${icon('download')}${title}</a>`;}
function trace(d){return renderRunProcess(d);}
function eventLabel(kind){if(kind.includes('reconcil'))return '核对外部写入状态';if(kind.includes('retry'))return '按预算重试工具动作';if(kind.includes('check'))return '记录独立验收结果';if(kind.includes('grant'))return '更新任务写入授权';if(kind.includes('report'))return '更新评估报告';if(kind.includes('model'))return '模型规划记录';if(kind.includes('failed'))return '执行失败，保存原因';if(kind.includes('waiting'))return '运行等待进一步处理';return kind;}
function emptyTab(title,text){return `<div class="empty">${icon('file')}<h3>${esc(title)}</h3><p>${esc(text)}</p></div>`;}
function report(d){const r=d.run.report;if(r?.content)return `<div class="report-head"><h3>${esc(r.title)}</h3><span class="pill ${d.run.status==='SUCCEEDED'?'good':''}">${d.run.status==='NEEDS_REVIEW'?'结果待确认':'任务结果'}</span></div><div class="report-section task-deliverable">${esc(r.content)}</div>${r.citations?.length?`<section class="answer-sources"><h3>来源引用</h3>${r.citations.map((c,i)=>`<div class="citation-entry"><blockquote>${esc(c.quote)}</blockquote><div class="citation-entry-meta"><p class="field-help">${esc(c.asset_ref)}</p>${citationSource.button(d.run,i+1)}</div></div>`).join('')}</section>`:''}${r.limitations?.length?`<p class="muted">${esc(r.limitations.join(' '))}</p>`:''}`;if(r?.answer)return `<div class="report-head"><h3>${esc(r.question)}</h3><span class="pill good">引用回答</span></div><p class="report-section knowledge-answer">${esc(r.answer)}</p><section class="answer-sources" aria-label="回答来源"><h3>来源与原文引用</h3>${r.citations.map((c,i)=>`<details class="evidence-card"><summary>来源 ${i+1} · 原文引用</summary><blockquote>${esc(c.quote||'')}</blockquote><div class="citation-entry-meta"><p class="field-help">知识版本：${esc(c.asset_ref)}</p>${citationSource.button(d.run,i+1)}</div><details><summary>查看引用记录</summary><pre>${json(c)}</pre></details></details>`).join('')}</section><p class="muted">${esc(r.limitations.join(' '))}</p>`;if(!r&&(d.run.task.execution_mode==='direct'||d.run.task.domain_pack_ref==='general-assistant@1.0.0'))return emptyTab('任务结果尚未生成','智能体会按任务目标与执行指令组织交付内容。');if(!r)return emptyTab('评估报告尚未生成','完成变更与规范读取后，规划器将生成带事实引用的报告。');return `<div class="report-head"><h3>${esc(r.title)}</h3><span class="pill ${r.risk_level==='HIGH'?'bad':r.risk_level==='MEDIUM'?'warn':'good'}">${esc(reportRiskName(r.risk_level))}</span></div>${Object.keys(sections).filter(key=>key in r.sections).map(key=>[key,r.sections[key]]).map(([key,value])=>`<section class="report-section"><h3>${esc(sections[key]||key)}</h3><p>${esc(value)}</p></section>`).join('')}<div class="report-limits">${esc((r.limitations||[]).join(' '))}</div><details class="evidence-card" data-key="claims"><summary>查看 ${r.claims.length} 条事实引用</summary><pre>${json(r.claims)}</pre></details>`;}
function reportRiskName(level){
 return level==='HIGH'?'高风险':level==='MEDIUM'?'中风险':level==='LOW'?'低风险':level+' 风险';
}
function evidence(d){
 const rows=d.run.task.acceptance.map(id=>{
  const name=Object.hasOwn(checks,id)?checks[id]:id,check=d.run.checks[id];
  const pass=check?.passed===true,fail=check?.passed===false;
  return `<div class="check-row ${pass?'pass':fail?'fail':''}">
    <span class="check-icon">${icon(pass?'check':fail?'close':'clock')}</span>
    <div>${esc(name)}${name!==id?`<small>${esc(id)}</small>`:''}</div>
    <span class="pill ${pass?'good':fail?'bad':''}">${pass?'已通过':fail?'未通过':'待验收'}</span>
   </div>${check?`<details class="evidence-card" data-key="check-${esc(id)}"><summary>验收依据<span class="sr-only">，${esc(name)}</span></summary><pre>${json(check)}</pre></details>`:''}`;
 }).join('');
 const snapshots=Object.entries(d.evidence);
 return `${contextSources(d)}
   <div class="mini-heading"><h3>${d.run.task.execution_mode?'来源与结果检查':'独立验收'}</h3><small>共 ${d.run.task.acceptance.length} 项</small></div>
   ${rows?`<div class="check-list">${rows}</div>`:'<p class="muted">本轮没有配置检查项。</p>'}
   <div class="mini-heading"><h3>证据快照</h3><small>共 ${snapshots.length} 条</small></div>
   ${snapshots.map(([ref,item])=>`<details class="evidence-card" data-key="snapshot-${esc(ref)}"><summary><span class="mono">${esc(ref)}</span></summary><pre>${json(item)}</pre></details>`).join('')||'<p class="muted">工具返回经过验证后会在此保存证据。</p>'}`;
}
function actions(d,{inspector=false}={}){
 if(!d.run.actions.length)return emptyTab('暂无工具操作','本次运行还没有工具操作记录。可在运行过程中查看已返回的动态。');
 const states={
  PREPARED:'已准备',DISPATCHED:'已派发',OBSERVED:'已收到回执',UNKNOWN:'结果未知',RECONCILING:'核对中',
  VERIFIED:'已核验',FAILED:'执行失败',CONFIRMED_NOT_APPLIED:'确认未生效',NEEDS_REVIEW:'待人工核对'
 };
 const pending=d.run.status==='WAITING_AUTH'&&!d.permissions?.request&&!d.run.cancellation?.pending?pendingRunWrite(d.run):null;
 const heading=inspector?'':`<div class="mini-heading"><h3>工具操作与执行结果</h3><small>展开查看参数和回执</small></div>`;
 return heading+d.run.actions.map((a,i)=>{
  const badge=a.status==='VERIFIED'?'good':a.status==='FAILED'?'bad':['UNKNOWN','RECONCILING','PREPARED','NEEDS_REVIEW'].includes(a.status)?'warn':'';
  const name=a===pending?(d.permissions?.authorized?labels.AUTHORIZED:labels.WAITING_AUTH):Object.hasOwn(states,a.status)?states[a.status]:a.status;
  const ref=String(a.tool_ref),chars=Array.from(ref);
  const preview=inspector&&chars.length>52?chars.slice(0,32).join('')+'…'+chars.slice(-15).join(''):ref;
  return `<details class="action-card" data-key="action-${esc(a.logical_id||i)}">
    <summary>${inspector?`<span class="mono" title="${esc(ref)}">${esc(preview)}</span>`:
      `<span class="run-action-label">${esc(runToolName(ref))}<span class="mono">${esc(ref)}</span></span>`}
     <span class="pill ${badge}" title="${esc(a.status)}">${esc(name)}</span></summary>
    <small>${esc(a.proposal?.decision_summary||a.logical_id)}${Number.isFinite(a.attempts)?' · 尝试 '+a.attempts+' 次':''}${Number.isFinite(a.reconcile_attempts)?' · 核对 '+a.reconcile_attempts+' 次':''}</small>
    <pre>${json(a)}</pre>
   </details>`;
 }).join('')+'<p class="aside-note">展开操作只会显示已保存的记录。</p>';
}
function registryBrowse(){
 const scope=JSON.stringify([state.meta?.tenant,state.workspaceId,state.meta?.principal]);
 if(state.registryBrowse?.scope!==scope)state.registryBrowse={scope,query:'',kind:'all',expanded:new Set(),scroll:new Map()};
 return state.registryBrowse;
}
function registryControl(kind,ref,part){return 'registry-'+part+'-'+Array.from(kind+':'+ref,c=>c.codePointAt(0).toString(16)).join('-');}
function registryEntries(){
 const copy={
  'change.read':['读取变更信息','读取任务范围内的变更详情，为风险评估提供事实依据。'],
  'standards.read':['读取业务规范','读取任务适用的业务规范，用于核对变更与交付要求。'],
  'report.draft.create':['创建评估草稿','将已校验的评估报告保存为草稿，随后独立回读核对。执行前需要具体写入提案与授权。'],
  'report.read':['回读草稿结果','独立读取已创建的草稿，核对实际保存的内容。'],
  'knowledge.search':['检索已发布资料','在任务配置的知识范围内检索已发布且当前有效的资料。'],
  'knowledge.read':['读取资料原文','读取已选资料的原文，为回答提供可核对的引用。']
 };
 const caps=Object.values(state.meta?.capability_contracts||{}).map(contract=>{
  const ref=String(contract.ref||''),known=copy[ref.split('@')[0]],kind=['READ','WRITE'].includes(contract.effect)?contract.effect:'OTHER';
  return {ref,kind,name:known?.[0]||ref,description:known?.[1]||'用途与调用要求见完整能力约定。',checks:[],contract};
 });
 return caps.concat((state.registryStandards||[]).map(contract=>{
  const ref=String(contract.ref||''),known=typeof roleLabels!=='undefined'?roleLabels[ref]:null;
  return {ref,kind:'STANDARD',name:known?.[0]||ref,description:known?.[1]||'按登记的验收项检查任务交付。',checks:(contract.verifier_refs||[]).map(ref=>typeof checkLabels!=='undefined'?checkLabels[ref]||ref:ref),contract};
 }));
}
function registryMatches(entry,query){
 const text=[entry.name,entry.ref,entry.description,...entry.checks,JSON.stringify(entry.contract)].join(' ').toLocaleLowerCase();
 return String(query||'').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean).every(word=>text.includes(word));
}
function captureRegistryReading(){
 const nav=registryBrowse(),root=$('#registry-catalog');
 if(root?.dataset.scope!==nav.scope)return;
 $$('[data-registry-entry]',root).forEach(detail=>{
  const key=detail.dataset.registryEntry;
  if(detail.open)nav.expanded.add(key);else nav.expanded.delete(key);
  const pre=$('pre',detail);if(detail.open&&pre)nav.scroll.set(key,{top:pre.scrollTop,left:pre.scrollLeft});
 });
}
function syncRegistryReading(){
 if(state.view!=='registry')return;
 const nav=registryBrowse();
 $$('[data-registry-entry][open]').forEach(detail=>{const saved=nav.scroll.get(detail.dataset.registryEntry),pre=$('pre',detail);if(saved&&pre){pre.scrollTop=saved.top;pre.scrollLeft=saved.left;}});
}
async function copyDisplayedText(element,label){
 if(!element)return;
 try{
  await navigator.clipboard.writeText(element.textContent);
  if(element.isConnected)toast(label+'已复制');
 }catch{
  if(!element.isConnected||$('dialog[open]')||!element.getClientRects().length)return;
  document.getSelection()?.selectAllChildren(element);
  toast('浏览器未允许复制。已选中'+label+'，请使用系统复制命令。');
 }
}
// Original vector objects for the catalog and execution settings. Their ink,
// surfaces and reflected light follow the selected appearance.
function consoleFigure(kind){
 const face='var(--object-face)',light='var(--object-light)',base='var(--object-edge)',paper='var(--surface)';
 const layer=y=>`<g transform="translate(0 ${y})"><path d="M11 30v6l42 21q3 1.5 6 0l42-21v-6" fill="${base}"/><path d="M13 27 53 7q3-1.5 6 0l40 20q4 2 0 4L59 51q-3 1.5-6 0L13 31q-4-2 0-4Z" fill="${light}"/></g>`;
 const art={
  all:()=>`${layer(29)}${layer(15)}${layer(1)}
   <path d="m29 30 27-14 27 14-27 14Z" stroke="none" fill="${face}"/>
   <path d="m49 30 7-4 7 4-7 4z" fill="${paper}"/>`,
  READ:()=>`<path d="M10 22q22-4 44 8 18-12 44-9v52Q74 72 54 84 33 72 10 74Z" fill="${face}"/>
   <path d="M15 15q20-3 39 9 19-12 39-9v51Q73 64 54 76 35 64 15 66Z" fill="${paper}"/>
   <path d="M54 24v52q-19-12-39-10V15q20-3 39 9Z" fill="${light}"/>
   <path d="M24 27q9 0 21 6M24 36q9 0 17 4M24 45q9 0 14 3m25-17q10-5 20-5"/>
   <circle cx="73" cy="55" r="17" fill="${light}" stroke-width="5"/>
   <path d="M65 54a8 8 0 0 1 8-8" stroke="${paper}" stroke-width="4"/>
   <path d="m86 68 13 13" stroke-width="8"/>`,
  WRITE:()=>`<rect x="20" y="17" width="56" height="66" rx="7" fill="${face}" transform="rotate(-9 48 50)"/>
   <path d="M33 9h34l16 16v49q0 6-6 6H33q-6 0-6-6V15q0-6 6-6Z" fill="${paper}"/>
   <path d="M67 9v16h16M38 29h18M38 39h27M38 49h20M38 62h12"/>
   <path d="m53 74 6-16 29-33q3-4 7 0l6 5q3 3-1 7L70 70Z" fill="${light}"/>
   <path d="m59 58 11 12-17 4ZM83 31l12 11 5-6q3-3-1-7l-5-5q-3-2-6 1Z" fill="${face}"/>`,
  STANDARD:()=>`<path d="M49 6 14 20v24q2 30 39 44l9-3 27-55-28-19Z" fill="${base}"/>
   <path d="M57 7 94 22v22q0 26-37 43Q20 70 20 44V22Z" fill="${face}"/>
   <path d="M57 16 85 28v16q0 20-28 33Q29 64 29 44V28Z" fill="${light}"/>
   <path d="M57 17v59Q29 64 29 44V28Z" fill="${paper}" stroke="none"/>
   <path d="m43 45 10 10 19-21" stroke-width="6"/>`,
  terminal:()=>`<rect x="10" y="15" width="88" height="62" rx="9" fill="${base}"/>
   <rect x="15" y="10" width="88" height="61" rx="9" fill="${paper}"/>
   <path d="M15 27h88M26 19h1m7 0h1m7 0h1" stroke-width="3"/>
   <path d="m31 38 13 10-13 10m23 0h17" stroke-width="5"/>
   <rect x="74" y="56" width="30" height="26" rx="6" fill="${face}"/><path d="M82 69h14m-7-7v14" stroke="${paper}" stroke-width="3"/>`,
  chip:()=>`<path d="M36 7v82m13-82v82m14-82v82M76 7v82M14 28h84M14 41h84M14 54h84M14 67h84" stroke-width="4"/>
   <rect x="21" y="17" width="70" height="63" rx="9" fill="${base}"/>
   <rect x="21" y="14" width="70" height="61" rx="9" fill="${light}"/>
   <path d="M56 26 78 37v16L56 64 34 53V37Z" fill="${face}"/><path d="m34 37 22-11 22 11-22 11z" fill="${paper}"/><path d="M56 48v16"/>`,
  limit:()=>`<circle cx="54" cy="50" r="36" fill="${base}"/><circle cx="57" cy="46" r="36" fill="${paper}"/>
   <path d="M31 53a27 27 0 0 1 52 0" stroke="${light}" stroke-width="8"/>
   <path d="M31 53a27 27 0 0 1 25-34" stroke="${face}" stroke-width="8"/>
   <path d="M57 46V29m0 17 13 7" stroke-width="4"/><circle cx="57" cy="46" r="4" fill="${face}"/>
   <rect x="45" y="62" width="24" height="5" rx="2.5" fill="${base}"/>`
 };
 return `<svg class="console-figure" viewBox="0 0 112 96" aria-hidden="true" focusable="false" fill="none">
  <ellipse cx="56" cy="81" rx="42" ry="8" fill="currentColor" opacity=".1"/>
  <g stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${(art[kind]||art.all)()}</g>
 </svg>`;
}
function registryFilterGraphic(kind,groups,matched){
 let x=0;
 const segments=(kind==='all'?groups:groups.filter(g=>g.kind===kind)).map(group=>{
  const width=matched.length?matched.filter(e=>e.kind===group.kind).length/matched.length*100:0;
  const rect=`<rect data-registry-tone="${group.kind}" x="${x}" y="0" width="${width}" height="5" fill="currentColor"/>`;
  x+=width;
  return rect;
 });
 return `<svg class="registry-measure" aria-hidden="true" viewBox="0 0 100 5" preserveAspectRatio="none">${segments.join('')}</svg>`;
}
function registryEntry(entry,nav){
 const key=entry.kind+':'+entry.ref,summary=registryControl(entry.kind,entry.ref,'summary'),contract=registryControl(entry.kind,entry.ref,'contract');
 return `<li class="registry-entry" data-kind="${esc(entry.kind)}"><span>${icon(entry.kind==='WRITE'?'shield':entry.kind==='STANDARD'?'check':'book')}</span><div><strong>${esc(entry.name)}</strong><p class="registry-purpose">${esc(entry.description)}</p><small class="registry-reference">${esc(entry.ref)}</small>${entry.checks.length?`<p class="registry-checks">验收：${entry.checks.map(esc).join(' · ')}</p>`:''}</div><details data-registry-entry="${esc(key)}" data-key="${esc('registry:'+nav.scope+':'+key)}" ${nav.expanded.has(key)?'open':''}><summary id="${summary}">${entry.kind==='STANDARD'?'标准约定':'能力约定'}<span class="sr-only">：${esc(entry.name)} · ${esc(entry.ref)}</span></summary><pre id="${contract}" tabindex="0" role="region" aria-label="${esc(entry.name)}的完整约定">${json(entry.contract)}</pre><button class="text-button registry-copy" type="button" id="${registryControl(entry.kind,entry.ref,'copy')}" data-registry-copy="${contract}">${icon('copy')}复制约定<span class="sr-only">（${esc(entry.name)}）</span></button></details></li>`;
}
function registry(){
 captureRegistryReading();
 const nav=registryBrowse(),entries=registryEntries(),groups=[
  {kind:'READ',name:'读取能力',hint:'按任务配置的范围读取，并保留实际来源记录。'},
  {kind:'WRITE',name:'业务操作',hint:'具体写入提案经确认后执行。当前业务适配器使用本地模拟系统。'},
  {kind:'STANDARD',name:'结果标准',hint:'检查交付内容与引用依据；运行记录保留当时使用的标准版本。'},
  ...(entries.some(e=>e.kind==='OTHER')?[{kind:'OTHER',name:'其他能力',hint:'效果与使用要求以完整能力约定为准。'}]:[])
 ];
 const matched=entries.filter(entry=>registryMatches(entry,nav.query)),visible=matched.filter(entry=>nav.kind==='all'||entry.kind===nav.kind),filtered=nav.query.trim()||nav.kind!=='all';
 const count=(kind,source=matched)=>source.filter(entry=>kind==='all'||entry.kind===kind).length;
 const choice=(kind,name)=>`<button type="button" id="registry-kind-${kind}" class="button secondary" data-registry-kind="${kind}" data-registry-tone="${kind}" aria-pressed="${nav.kind===kind}">
   ${consoleFigure(kind)}
   <span class="registry-visual-label"><span>${name}</span><span class="registry-count">${count(kind)}</span>${registryFilterGraphic(kind,groups,matched)}</span>
  </button>`;
 const sections=groups.filter(group=>nav.kind==='all'||nav.kind===group.kind).filter(group=>!filtered||visible.some(entry=>entry.kind===group.kind)).map(group=>{
  const items=visible.filter(entry=>entry.kind===group.kind),total=count(group.kind,entries);
  return `<section class="panel registry-group ${group.kind==='STANDARD'?'registry-skill':''}" aria-labelledby="registry-heading-${group.kind}"><div class="registry-group-heading"><h2 id="registry-heading-${group.kind}">${group.name}</h2><span class="registry-count">${items.length===total?total:items.length+' / '+total} 项</span></div><p class="field-help">${group.hint}</p>${items.length?`<ul class="capability-list">${items.map(entry=>registryEntry(entry,nav)).join('')}</ul>`:'<p class="registry-empty-group">暂无已登记条目。</p>'}</section>`;
 }).join('');
 return `<div class="page-head"><div><p class="eyebrow">CAPABILITIES & STANDARDS</p><h1>能力与标准</h1><p>了解可绑定的能力与验收标准。实际使用范围由智能体的已保存配置决定。</p></div><a class="button secondary" href="#/agents">配置智能体</a></div><div id="registry-catalog" data-scope="${esc(nav.scope)}"><div class="registry-tools"><label for="registry-search"><span class="sr-only">搜索能力与标准</span><span class="filter-input">${icon('search')}<input type="search" id="registry-search" value="${esc(nav.query)}" placeholder="搜索名称、用途、标识或约定内容" aria-describedby="registry-results-count" autocomplete="off"></span></label><button type="button" id="registry-reset" class="button secondary" data-registry-reset ${filtered?'':'disabled'}>清除筛选</button></div><div class="registry-kinds" data-action-group role="group" aria-label="条目类型">${choice('all','全部')}${groups.map(group=>choice(group.kind,group.name)).join('')}</div><p class="resource-results" id="registry-results-count" role="status" aria-live="polite" aria-atomic="true">${filtered?'找到 '+visible.length+' 项，共 '+entries.length+' 项':'共 '+entries.length+' 项能力与标准'}</p>${visible.length?`<div class="registry-grid">${sections}</div>`:`<div class="empty"><h2>${entries.length?'没有匹配的条目':'暂无能力与标准'}</h2><p>${entries.length?'可尝试更短的名称或标识，也可清除筛选查看全部条目。':'当前目录尚未登记能力与标准。'}</p></div>`}</div>`;
}
document.addEventListener('input',event=>{if(event.target.id==='registry-search'&&!event.isComposing){captureRegistryReading();registryBrowse().query=event.target.value;render();}});
document.addEventListener('compositionend',event=>{if(event.target.id==='registry-search'){captureRegistryReading();registryBrowse().query=event.target.value;}});
document.addEventListener('click',event=>{
 const copy=event.target.closest('[data-registry-copy]');
 if(copy)return copyDisplayedText(document.getElementById(copy.dataset.registryCopy),'完整约定');
 const kind=event.target.closest('[data-registry-kind]'),reset=event.target.closest('[data-registry-reset]');if(!kind&&!reset)return;
 captureRegistryReading();const nav=registryBrowse();if(reset){nav.query='';nav.kind='all';}else nav.kind=kind.dataset.registryKind;
 render();if(reset)$('#registry-search')?.focus({preventScroll:true});
});
document.addEventListener('toggle',event=>{
 if(!event.target.matches?.('[data-registry-entry]')||!event.target.isConnected)return;
 const nav=registryBrowse();if(event.target.closest('#registry-catalog')?.dataset.scope!==nav.scope)return;
 const key=event.target.dataset.registryEntry;if(event.target.open)nav.expanded.add(key);else nav.expanded.delete(key);
},true);
document.addEventListener('scroll',event=>{
 const pre=event.target;if(!pre.matches?.('[data-registry-entry]>pre')||!pre.isConnected)return;
 const nav=registryBrowse();if(pre.closest('#registry-catalog')?.dataset.scope!==nav.scope)return;
 nav.scroll.set(pre.parentElement.dataset.registryEntry,{top:pre.scrollTop,left:pre.scrollLeft});
},true);


function initForm(){const meta=state.meta;$('#scenario-select').innerHTML=meta.scenarios.map(s=>`<option value="${s.id}">${esc(s.label)}</option>`).join('');updateRuntimeOptions();updateForm();}
function updateRuntimeOptions(){const config=state.runtimeConfig;const select=$('#planner-select');select.innerHTML=config.providers.map(p=>`<option value="${p.id}" ${p.id===config.settings.default_runtime?'selected':''}>${esc(p.name)}${p.id===config.settings.default_runtime?' · 默认':''}${p.installed?'':' · 未安装'}</option>`).join('');}
function updateForm(){if($('#create-form').dataset?.simple==='true')return updateCompactTask();const form=$('#create-form'),provider=form.planner.value,live=provider!=='mock';$('#model-consent').hidden=!live;form.consent.required=live;const agent=selectedTaskAgent();const profile=agent?{...agent.options,model:agent.model}:state.runtimeConfig?.settings.profiles[provider];const name=state.runtimeConfig?.providers.find(p=>p.id===provider)?.name||provider;$('#model-note').textContent=name+' · '+(profile?.model||'未配置模型')+' · 使用本机 CLI 登录态';$('#runtime-task-note').innerHTML=live?`模型：${esc(profile?.model||'未配置')} · ${agent?'Agent v'+agent.revision:'配置版本 '+state.runtimeConfig.settings.revision} · <a href="${agent?'#/agents':'#/runtimes'}" data-action="open-runtime-config">${agent?'查看 Agent 配置':'编辑配置'}</a>`:`离线执行，无需模型服务。 <a href="${agent?'#/agents':'#/runtimes'}" data-action="open-runtime-config">${agent?'查看 Agent 配置':'查看运行时配置'}</a>`;$('#scenario-description').textContent=state.meta.scenarios.find(s=>s.id===form.scenario.value)?.description||'';}
function taskPreparationScope(){return JSON.stringify([state.meta?.tenant,state.meta?.principal,state.workspaceId,state.meta?.workspace?.project_id,state.routeVersion,state.selected]);}
function beginTaskPreparation(trigger,retry,resuming=false){
 cancelTaskPreparation();
 if(trigger?.id&&!trigger.isConnected)trigger=document.getElementById(trigger.id)||trigger;
 const request={scope:taskPreparationScope(),trigger,retry,resuming,controller:new AbortController(),pending:new Set()};
 const workspace=state.workspaceId;
 request.read=async(url,label)=>{
  request.pending.add(label);
  try{
   return await api(url,undefined,15000,true,{workspace,signal:request.controller.signal});
  }catch(error){
   const detail=error.name==='TimeoutError'?'等待时间过长，请稍后重试。':
    error instanceof TypeError?'请检查本机服务是否可用。':error.message;
   throw Error('未能读取'+label+'。'+(detail||'请稍后重试。'));
  }finally{
   request.pending.delete(label);
   if(request.pending.size&&!request.error&&$('#task-opening-dialog').open)showTaskPreparation(request);
  }
 };
 taskJourney.preparation=request;taskJourney.opening=true;taskJourney.editorSession=(taskJourney.editorSession||0)+1;taskJourney.submissionReviewing=false;
 taskJourney.dialogReturn=typeof captureTaskDialogReturn==='function'?captureTaskDialogReturn(trigger):null;
 request.dialogObserver=new MutationObserver(()=>{if(taskJourney.preparation===request&&!taskPreparationCurrent(request))cancelTaskPreparation();});
 request.dialogObserver.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
 request.timer=setTimeout(()=>showTaskPreparation(request),500);
 if(trigger){trigger.disabled=true;trigger.setAttribute('aria-busy','true');}return request;
}
function taskPreparationCurrent(request){return taskJourney.preparation===request&&request.scope===taskPreparationScope()&&!$$('dialog[open]').some(dialog=>dialog!==$('#task-opening-dialog'));}
function showTaskPreparation(request,message=null){
 if(!taskPreparationCurrent(request))return;
 request.error=message;const dialog=$('#task-opening-dialog');
 $('#task-opening-title').textContent=request.resuming?
  (message?'暂时无法继续设置':'正在恢复任务设置'):(message?'暂时无法准备任务':'正在准备任务');
 const status=$('#task-opening-status');
 status.textContent=message||'正在读取'+[...request.pending].join('、')+'。';
 status.scrollTop=0;
 $('#task-opening-note').textContent=message?'任务尚未开始。可以重新读取，或取消后返回。':'尚未开始执行，可以取消等待。';
 status.setAttribute('aria-busy',String(!message));$('#task-opening-retry').hidden=!message;
 dialog.dataset.failed=String(!!message);
 if(!dialog.open)dialog.showModal();
}
function hideTaskPreparation(request){
 clearTimeout(request.timer);request.dialogObserver.disconnect();if(taskJourney.preparation===request&&$('#task-opening-dialog').open)$('#task-opening-dialog').close();
}
function finishTaskPreparation(request){
 if(taskJourney.preparation!==request)return;clearTimeout(request.timer);taskJourney.opening=false;
 request.controller.abort();
 if(request.trigger){request.trigger.disabled=false;request.trigger.removeAttribute('aria-busy');}
 if(!request.error||!taskPreparationCurrent(request)){hideTaskPreparation(request);taskJourney.preparation=null;}
}
function cancelTaskPreparation(restoreFocus=false){
 const request=taskJourney.preparation;if(!request)return;
 const focus=restoreFocus===true&&taskPreparationCurrent(request)&&$('#task-opening-dialog').open;
 request.error=null;finishTaskPreparation(request);
 if(focus&&taskJourney.dialogReturn)return restoreTaskDialogReturn(taskJourney.dialogReturn,$('#task-opening-dialog'));
 if(focus&&!$$('dialog[open]').length){const trigger=request.trigger;(trigger?.isConnected&&!trigger.disabled&&trigger.getClientRects().length?trigger:$('#content'))?.focus({preventScroll:true});}
}
function retryTaskPreparation(){
 const request=taskJourney.preparation;if(!request?.error||taskJourney.opening||!taskPreparationCurrent(request))return;
 const retry=request.retry;cancelTaskPreparation();return retry();
}
$('#task-opening-dialog').addEventListener('cancel',event=>{event.preventDefault();cancelTaskPreparation(true);});
document.addEventListener('click',event=>{if(event.target.closest('[data-task-opening-cancel]'))cancelTaskPreparation(true);if(event.target.closest('#task-opening-retry'))void retryTaskPreparation();});
window.addEventListener('pagehide',cancelTaskPreparation);
async function newTask(options={},trigger=null,onReady){
 if(taskJourney.opening||taskJourney.saving||taskJourney.submissionReviewing||taskJourney.draftSaving||taskJourney.draftDiscarding)return;
 if(taskJourney.returnToTask)return returnToTaskDraft(trigger,()=>{
  if(options.sourceRun){
   $('#task-return-note').textContent='已先打开保留中的任务设置。请完成或放弃这些设置后，再基于所选任务新建。';
   $('#task-return-note').hidden=false;
  }
  onReady?.();
 });
 if($('#create-dialog').open){$('#task-goal').focus();return;}
 const retryOptions=structuredClone(options),local=retryOptions.localCopy,resuming=options.restoreDraft===true||!!local;
 const request=beginTaskPreparation(trigger,()=>newTask(retryOptions,trigger,onReady),resuming),read=request.read;
 try{
  const form=$('#create-form'),simple=form.dataset.simple==='true';
  const draftRequest=read('/api/task-draft','任务草稿').then(saved=>{
   if(!validTaskDraftReceipt(saved))throw Error('未能核对任务草稿，请重新读取。');
   return saved;
  }).catch(error=>{
   if(resuming)throw error;
   return {draft:null,revision:null,updated_at:null,error:error.message};
  });
  const knowledgeRequest=simple?Promise.resolve({}):read('/api/knowledge-hub','知识库').catch(error=>({error:error.message}));
  const [runtime,agentData,savedDraft,knowledge]=await Promise.all([
   read('/api/runtime-config','运行配置'),read('/api/agents?view=catalog','智能体列表'),draftRequest,knowledgeRequest]);
  if(!taskPreparationCurrent(request))return;
  if(options.shelfRevision!=null&&(savedDraft.revision!==options.shelfRevision||!savedDraft.draft||
    (state.savedTaskDraft?.revision||0)>savedDraft.revision)){
   cancelTaskPreparation(true);toast('取回后自动草稿已变化或暂时无法读取，请回工作台核对。');return;
  }
  if(resuming){
   if(!applyTaskDraftReceipt(savedDraft,state.workspaceId))throw Error('任务草稿已有更新，请重新读取最新版本。');
   if(local)taskRecovery.check(local);
   else if(!savedDraft.draft)throw Error('这份任务草稿已不在工作台。请返回工作台核对已提交的任务或暂存箱。');
  }
  const quote=retryOptions.replyQuote;
  if(quote&&(!simple||!taskQuoteSourceCurrent(retryOptions.sourceRun,quote))){
   cancelTaskPreparation(true);toast('来源回复已变化，请回到原文重新选择。');return;
  }
  form.reset();clearTaskFieldErrors();state.taskChoosingAgent=false;form.project_id.value=state.meta.workspace.project_id;state.wasReadOnlyTask=false;
  taskJourney.sourceRun=null;taskJourney.ownsDraft=false;taskJourney.draftDirty=false;taskJourney.submitKey=null;taskJourney.requestId=null;taskJourney.draftIssue=null;clearTimeout(taskJourney.draftTimer);
  state.runtimeConfig=runtime;state.agents=agentData.agents;
  if(!resuming)applyTaskDraftReceipt(savedDraft,state.workspaceId);
  taskJourney.serverRevision=savedDraft.revision||0;taskJourney.draftIssue=savedDraft.error?{kind:'error',message:savedDraft.error}:null;
  state.taskKnowledge=knowledge.error?null:knowledge;state.taskKnowledgeError=knowledge.error||'';
  updateTaskAgentOptions();updateRuntimeOptions();
  const active=state.agents.filter(agent=>!agent.archived);
  if(options.onboardingAgent&&active.length===1&&active[0].id===options.onboardingAgent&&active[0].revision===options.revision)form.agent_id.value=options.onboardingAgent;
  if(options.agentId){if(!state.agents.some(a=>a.id===options.agentId&&!a.archived))throw Error('该 Agent 已不可用，请重新选择。');$('#task-agent').value=options.agentId;}
  $('#planner-select').disabled=false;form.mcp_consent.checked=false;form.consent.checked=false;form.grant.checked=false;
  updateTaskAgent();form.goal.value='';form.max_wall_seconds.value=$('#planner-select').value==='mock'?120:600;
  taskRecovery.reset(local);
  let restored=false,changed=false;
  if(local)changed=taskRecovery.restore(local,savedDraft);
  else if(options.sourceRun){
   const run=quote?state.detail.run:options.sourceRun,profile=run.snapshot.agent_profile,agentId=profile?.id;
   form.domain_pack_ref.value=run.task.domain_pack_ref;form.agent_id.value=state.agents.some(a=>a.id===agentId&&!a.archived)?agentId||'':'';
   updateTaskAgent();
   if(!form.agent_id.value)form.planner.value=run.snapshot.planner_ref?.startsWith('codex')?'codex':run.snapshot.planner_ref?.startsWith('cursor')?'cursor':run.snapshot.planner_ref?.startsWith('qoder')?'qoder':'mock';
   form.goal.value=quote?quote.goal:taskReuseGoal(run.task.goal);form.change_id.value=run.task.change_id;form.max_steps.value=run.task.budget.max_steps;form.max_wall_seconds.value=run.task.budget.max_wall_seconds;
   taskJourney.sourceRun={run_id:quote?quote.run_id:run.run_id,...(quote?{task_id:quote.task_id,number:quote.number}:{}),
    omittedReferences:!quote&&form.goal.value!==run.task.goal,
    title:state.detail?.run?.run_id===run.run_id&&typeof taskNameDisplay==='function'?taskNameDisplay(state.detail):run.task.goal,
    agent_id:agentId,agent_name:profile?.name,agent_revision:profile?.revision};updateTaskDomain();updateForm();
  }else if(options.restoreDraft===true&&!options.agentId&&savedDraft.draft){applyTaskDraft(savedDraft.draft);restored=true;}
  if(typeof updateTaskExperience==='function')updateTaskExperience();updateForm();updateTaskReview();
  $('#create-error').hidden=true;$('#task-return-note').hidden=true;if(typeof initializeTaskSubmission==='function')initializeTaskSubmission();
  if(savedDraft.draft&&!taskJourney.ownsDraft&&!taskJourney.draftIssue)taskJourney.draftIssue={kind:'existing',message:'本页输入尚未保存为草稿。直接开始任务会保留已保存草稿；也可核对后选择使用或替换它。',latest:savedDraft};
  hideTaskPreparation(request);beginTaskJourney();
  if(local&&!taskJourney.submission)taskRecovery.resumed(local,changed);
  if(quote&&!taskJourney.submission){
   form.goal.focus();form.goal.setSelectionRange(0,0);form.goal.scrollTop=0;
  }
  if(restored&&savedDraft.draft.step)setTaskStep(savedDraft.draft.step,false);
  if(options.sourceRun&&taskJourney.submission){$('#task-return-note').textContent='已先恢复上次尚未核对的提交。本次尚未基于所选任务新建，请先处理原提交结果。';$('#task-return-note').hidden=false;}
  else if(!taskJourney.submission&&(options.sourceRun&&!simple||restored)){$('#task-return-note').textContent=simple?(options.sourceRun?'已带入初始目标，请核对智能体配置后开始新任务。':form.agent_id.value?'已恢复任务目标与智能体。':'已恢复任务目标，请选择可用的智能体。'):options.sourceRun?'基于 '+options.sourceRun.run_id+' 创建新任务；原授权、模型许可、MCP 许可和故障场景均未复制。':'已恢复上次保存的任务设置；请重新审查本次许可。';$('#task-return-note').hidden=false;}
 }catch(e){if(taskPreparationCurrent(request))showTaskPreparation(request,e.message);return;}finally{finishTaskPreparation(request);}
 onReady?.();
}
function confirmAction(action){return openRunAction(action);}
function resetRunCursor(){state.runCursor=null;state.runCursorStack=[];}
function refreshRunList(debounce=false){
 resetRunCursor();
 if(state.view!=='runs'){state.fingerprint='';render();return;}
 return changeRunHistory(debounce);
}
function clearRunFilters(){
 state.search='';state.filter='all';state.runVisibility='active';state.runFavorites='all';state.runAgent='';state.runDomain='';state.runAfter='';state.runBefore='';state.runDateDraft=null;
 const pending=refreshRunList();$('#run-search')?.focus({preventScroll:true});return pending;
}
function removeRunFilter(key){
 const fields={search:['search',''],status:['filter','all'],favorites:['runFavorites','all'],visibility:['runVisibility','active'],agent:['runAgent',''],domain:['runDomain',''],after:['runAfter',''],before:['runBefore','']};
 const field=fields[key],keys=runFilterChips().map(([id])=>id),index=keys.indexOf(key);if(!field||index<0)return;
 const restore=document.activeElement?.id==='run-filter-remove-'+key;
 state[field[0]]=field[1];if(key==='after'||key==='before')state.runDateDraft=null;
 const pending=refreshRunList();
 if(restore&&!document.querySelector('dialog[open]')){
  const next=keys[index+1]||keys[index-1];
  (document.getElementById('run-filter-remove-'+next)||$('#run-search'))?.focus({preventScroll:true});
 }
 return pending;
}
function updateRunDates(){
 const after=$('#run-after').value,before=$('#run-before').value;
 if(after&&before&&after>before){state.runDateDraft={after,before};render();return;}
 state.runDateDraft=null;state.runAfter=after;state.runBefore=before;return refreshRunList();
}
document.addEventListener('click',e=>{
 const toggle=e.target.closest('[data-action="toggle-run-filters"]');
 if(toggle){state.runFiltersOpen=!state.runFiltersOpen;if(typeof saveRunHistoryEntry==='function')saveRunHistoryEntry();render();$('#run-filters-toggle')?.focus({preventScroll:true});return;}
 const chip=e.target.closest('[data-run-clear]');if(!chip)return;
 void removeRunFilter(chip.dataset.runClear);
});
function changeRunPage(direction){
 const h=runHistoryState();if(h.pending||h.error)return;
 if(direction==='next'&&state.runPage?.next_cursor){state.runCursorStack.push(state.runCursor);state.runCursor=state.runPage.next_cursor;}
 else if(direction==='prev'&&state.runCursorStack.length){state.runCursor=state.runCursorStack.pop()||null;}
 else return;
 const pending=loadRunHistory();$('#runs-heading')?.focus({preventScroll:true});return pending;
}
document.addEventListener('click',event=>{const page=event.target.closest('[data-run-page]');if(page)changeRunPage(page.dataset.runPage);const agentRuns=event.target.closest('[data-agent-run-filter]');if(agentRuns){state.runAgent=agentRuns.dataset.agentRunFilter;resetRunCursor();}});
async function act(action,button){if(action==='help-new-task')return startTaskFromHelp();if(action==='new')return newTask(button.dataset.onboardingAgent?{onboardingAgent:button.dataset.onboardingAgent,revision:Number(button.dataset.onboardingRevision)}:{},button);if(action==='resume-saved-draft')return newTask({restoreDraft:true},button);if(action==='discard-saved-draft')return discardSavedTaskDraft(button);if(action==='task-add-knowledge')return leaveTaskForKnowledge();if(action==='copy-run'){if(button?.dataset.sourceRun&&button.dataset.sourceRun!==state.detail?.run?.run_id)return toast('任务已变化，请从当前任务重新选择。');return newTask({sourceRun:state.detail.run},button);}if(action==='detect-runtime')return detectRuntime(button);if(action==='reload-runtime'){try{return await reloadRuntimeConfig();}catch(e){toast(e.message);return;}}if(action==='task-configure-agent'||action==='open-runtime-config')return leaveTaskForConfiguration();if(action==='help')return openHelp(button);if(action==='command')return openCommand();if(action==='clear-filter')return clearRunFilters();if(action==='refresh'){if(state.pageReadIssue||state.view!=='runtimes'||!$('#runtime-form'))return requestPageRefresh(button);state.routeErrorStatus=null;if(state.runtimeSaving){toast('配置正在保存，请稍候。');return;}if(button){button.setAttribute('aria-busy','true');button.disabled=true;}try{return await reloadRuntimeConfig();}catch(e){toast(e.message);return;}finally{if(button){button.removeAttribute('aria-busy');button.disabled=false;}}}if(['grant','cancel','revoke'].includes(action))return confirmAction(action);if(action==='copy-id'){try{await navigator.clipboard.writeText(state.selected);toast('运行 ID 已复制');}catch(e){toast('复制不可用，请选中运行 ID 复制');}return;}if(action==='resume'){button.disabled=true;try{await api('/api/runs/'+state.detail.run.run_id+'/resume',{});toast('已开始恢复运行');state.fingerprint='';await refresh();}catch(e){toast(e.message);button.disabled=false;}}}
document.addEventListener('click',e=>{const close=e.target.closest('[data-close]');if(close){close.closest('dialog').close();return;}const provider=e.target.closest('[data-provider]');if(provider){selectRuntimeProvider(provider.dataset.provider);return;}const action=e.target.closest('[data-action]');if(action){if(action.tagName==='A')e.preventDefault();act(action.dataset.action,action);return;}const tab=e.target.closest('[data-tab]');if(tab){selectRunContent(tab.dataset.tab);return;}if(e.target.closest('.run-row-info,.run-batch-select'))return;
const checkbox=e.target.closest('tr[data-run]')?.querySelector('[data-batch-task]');
if(checkbox&&!e.target.closest('a,button')){checkbox.click();return;}
const row=e.target.closest('[data-run]');if(row){if(e.target.closest('a[href]')){if(typeof saveRunHistoryEntry==='function')saveRunHistoryEntry();return;}if(!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey)navigate(state.view,row.dataset.run);}});
document.addEventListener('input',e=>{if(e.target.id==='run-search'&&!e.isComposing){setRunListFilter('search',e.target.value,true);}if(e.target.id==='command-input'&&!e.isComposing){scheduleCommandSearch();}});
document.addEventListener('change',e=>{if(e.target.id==='status-filter'){setRunListFilter('filter',e.target.value);}if(e.target.id==='run-visibility-filter'){state.runVisibility=e.target.value;refreshRunList();}if(e.target.id==='run-agent-filter'){state.runAgent=e.target.value;refreshRunList();}if(e.target.id==='run-domain-filter'){state.runDomain=e.target.value;refreshRunList();}if(e.target.id==='run-sort'){state.runSort=e.target.value;refreshRunList();}if(['run-after','run-before'].includes(e.target.id))updateRunDates();if(e.target.id==='scenario-select'||e.target.id==='planner-select'){if(e.target.id==='planner-select')$('#create-form').max_wall_seconds.value=e.target.value==='mock'?120:600;updateForm();}});
$('#create-form').addEventListener('submit',event=>submitTaskForm(event));
function openCommand(){return startCommandSearch();}
$('#command-results').addEventListener('click',e=>{const el=e.target.closest('[data-command]');if(el)runCommand(Number(el.dataset.command));});
document.addEventListener('keydown',e=>{if(e.isComposing||state.composing||e.keyCode===229)return;if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();if($('#command-dialog').open)$('#command-dialog').close();else if(!$$('dialog[open]').length)openCommand();}if($('#command-dialog').open&&e.target.id==='command-input'){if(!e.shiftKey&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();moveCommandSelection(e.key==='ArrowDown'?1:-1);}if(e.key==='Enter'){e.preventDefault();runCommand(state.commandIndex);}}const tab=e.target.closest('[data-tab]');if(tab&&['ArrowRight','ArrowLeft','Home','End'].includes(e.key)){e.preventDefault();moveRunContent(tab,e.key);}});
function runtimeLabel(ref){return ref?.startsWith('qoder')?'Qoder CLI':ref?.startsWith('cursor')?'Cursor CLI':ref?.startsWith('codex')?'Codex CLI':'Mock';}
function runtimeConfigPage(){return runtimeSettingsPage();}
function selectRuntimeProvider(provider){state.runtimeProvider=provider;$$('[data-provider]').forEach(e=>{e.classList.toggle('selected',e.dataset.provider===provider);e.setAttribute('aria-pressed',String(e.dataset.provider===provider));});$$('[data-runtime-fields]').forEach(e=>{e.hidden=e.dataset.runtimeFields!==provider;if(e.tagName==='FIELDSET')e.disabled=e.hidden;});const editing=state.runtimeConfig.providers.find(p=>p.id===provider)?.name||provider,defaultProvider=state.runtimeConfig.providers.find(p=>p.id===state.runtimeConfig.settings.default_runtime)?.name||state.runtimeConfig.settings.default_runtime;$('#runtime-editor-title').textContent=editing;$('#runtime-editor-context').textContent='正在编辑 '+editing+' · 新建智能体默认：'+defaultProvider+'。';const choice=$('#runtime-provider');if(choice)choice.value=provider;const info=$('#runtime-provider-description');if(info){const item=state.runtimeConfig.providers.find(p=>p.id===provider);info.textContent=(item?.description||'')+' · '+(item?.installed?(item.command?'已发现本机命令':'内置，无需安装'):'未找到 '+item?.command);}showRuntimeMap();renderRuntimeDetection();loadRuntimeModels(provider);if(typeof refreshFormControls==='function')refreshFormControls();}
async function reloadRuntimeConfig(){return readRuntimeSettings();}
function renderRuntimeDetection(e=runtimeSettingsEditor){
 if(!e||!runtimeSettingsCurrent(e))return;
 const button=$('[data-action="detect-runtime"]'),output=$('#runtime-detection');if(!button||!output)return;
 const record=e.detections?.get(state.runtimeProvider),pending=!!record?.pending;
 // Saving snapshots disabled states. Keep that snapshot in sync if a probe
 // finishes during the save, without unlocking the live controls early.
 if(button.dataset.runtimeDisabled!==undefined)button.dataset.runtimeDisabled='false';
 button.disabled=!!state.runtimeSaving;button.setAttribute('aria-disabled',String(pending));button.innerHTML=icon('refresh')+(pending?'检测中…':'检测 CLI');
 if(pending)button.setAttribute('aria-busy','true');else button.removeAttribute('aria-busy');
 output.hidden=!record;output.tabIndex=0;output.setAttribute('aria-label','CLI 检测结果');output.className='runtime-detection'+(record&&!pending?(record.ok?' ok':' failed'):'');
 const name=state.runtimeConfig.providers.find(p=>p.id===state.runtimeProvider)?.name||state.runtimeProvider;
 output.textContent=record?name+' · '+(pending?'正在检测本机 CLI…':(record.version?record.version+' · ':'')+record.message):'';
}
async function detectRuntime(button){
 const e=runtimeSettingsEditor;if(!e||!runtimeSettingsCurrent(e)||state.runtimeSaving)return;
 const provider=state.runtimeProvider;e.detections||=new Map();if(e.detections.get(provider)?.pending)return;
 const record={pending:true};e.detections.set(provider,record);renderRuntimeDetection(e);
 try{
  const data=await api('/api/runtime-config/detect',{provider});if(!runtimeSettingsCurrent(e))return;
  if(!data||data.provider!==provider||typeof data.ok!=='boolean'||typeof data.installed!=='boolean'||typeof data.message!=='string'||data.version!=null&&typeof data.version!=='string')throw Error('CLI 检测响应无效，请重试。');
  Object.assign(record,{ok:data.ok,version:data.version,message:data.message});
 }catch(error){if(runtimeSettingsCurrent(e))Object.assign(record,{ok:false,message:error.message||'CLI 检测未完成，请重试。'});}
 finally{record.pending=false;if(runtimeSettingsCurrent(e))renderRuntimeDetection(e);}
}
function setRuntimePending(pending){
 const form=$('#runtime-form');if(!form)return;
 for(const el of $$('#content button,#content input,#content select,#content textarea')){if(pending){if(el.dataset.runtimeDisabled===undefined)el.dataset.runtimeDisabled=String(el.disabled);el.disabled=true;}else if(el.dataset.runtimeDisabled!==undefined){el.disabled=el.dataset.runtimeDisabled==='true';delete el.dataset.runtimeDisabled;}}
 if(pending)form.setAttribute('aria-busy','true');else form.removeAttribute('aria-busy');const button=$('#runtime-save');button.textContent=pending?'保存中…':'保存全部配置';if(pending)button.setAttribute('aria-busy','true');else button.removeAttribute('aria-busy');
 renderRuntimeDetection();
}
async function saveRuntimeConfig(form){return saveRuntimeSettings(form);}

document.addEventListener('submit',e=>{if(e.target.id==='runtime-form'){e.preventDefault();saveRuntimeConfig(e.target);}});

if(typeof history!=='undefined'&&'scrollRestoration' in history)history.scrollRestoration='manual';
// A cached document keeps its memory and tab storage. Updating history while
// that document freezes can evict it from the browser's back/forward cache.
window.addEventListener('pagehide',event=>saveRoutePosition(!event.persisted));
window.addEventListener('pageshow',event=>{if(event.persisted){renderWorkspacePicker();const top=routePositions().get(state.routeKey)??historyRoutePosition(state.routeKey)??0;window.scrollTo({top,behavior:'instant'});}});
document.addEventListener('click',event=>{
 if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 const link=event.target.closest('#main-navigation a[data-nav]');
 const samePage=link&&!state.selected&&(link.hash===location.hash||(!location.hash&&link.dataset.nav==='workbench'));
 if(!samePage&&!event.target.closest('a.skip[href="#content"]'))return;
 event.preventDefault();
 const content=$('#content');
 content.focus({preventScroll:true});
 content.scrollIntoView({block:'start',behavior:'instant'});
 if(state.routePosition)state.routePosition.top=0;
});
window.addEventListener('hashchange',route);
document.addEventListener('DOMContentLoaded',route);
setInterval(pollPage,1500);
window.addEventListener('online',()=>{if(state.pageReadIssue&&!state.pageReadIssue.reachable)pollPage(true);});

document.addEventListener('compositionend',e=>{if(e.target.id==='run-search'){setRunListFilter('search',e.target.value);}if(e.target.id==='command-input'){scheduleCommandSearch();}});

document.addEventListener('compositionstart',event=>{state.compositionTarget=event.target;state.composing=true;});
document.addEventListener('compositionend',event=>{if(state.compositionTarget&&state.compositionTarget!==event.target)return;state.compositionTarget=null;state.composing=false;queueMicrotask(()=>{if(state.composing)return;state.fingerprint='';if(event.target.id!=='task-chat-input')render();});});

document.addEventListener('click',e=>{if(e.target.closest('[data-run-favorites]')){state.runFavorites=state.runFavorites==='only'?'all':'only';refreshRunList();}});
