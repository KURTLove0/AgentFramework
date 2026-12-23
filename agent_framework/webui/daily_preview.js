'use strict';

let dailyPreviewSession=null;
const dailyPreviewDialog=document.getElementById('daily-preview-dialog');
const dailyPreviewLabels={CREATE:'预计新建',EXISTING:'已派发',DUPLICATE:'复用待办',BLOCKED:'受阻'};

function dailyPreviewControl(plan,{counts,current,stale,request}){
 if(!plan.items.length)return '';
 const delivered=!counts.READY&&counts.DISPATCHED>0&&request!=='FAILED';
 const ready=current&&!stale&&counts.READY&&request!=='PENDING';
 const label=delivered?'核对已派发任务':ready||request==='FAILED'?'核对派发范围':'核对任务状态';
 const id=dailyPlanControl(plan.id,delivered?'dispatch':'preview');
 return `<button type="button" id="${esc(id)}" class="button secondary" data-daily-preview="${esc(plan.id)}" aria-haspopup="dialog">${label}</button>`;
}
function currentDailyPlan(button){
 const card=button?.closest('[data-daily-plan]');
 if(!card||state.view!=='daily'||state.routeHash!==location.hash||
    card.dataset.dailyScope!==operationSettingsScope())return null;
 return state.dailyOperations?.plans.find(p=>p.id===card.dataset.dailyPlan);
}
function dailyPreviewCurrent(s){
 return s===dailyPreviewSession&&dailyPreviewDialog.open&&operationSettingsContextCurrent(s)&&state.routeHash===location.hash;
}
function closeDailyPreview(restore=true){
 const s=dailyPreviewSession;
 if(!s)return;
 dailyPreviewSession=null;
 s.abort.abort();
 if(dailyPreviewDialog.open)dailyPreviewDialog.close();
 for(const id of ['items','context','summary','notice','hint'])$('#daily-preview-'+id).replaceChildren();
 $('#daily-preview-submit').hidden=true;
 if(restore&&operationSettingsContextCurrent(s)&&!$('dialog[open]')){
  (document.getElementById(s.trigger)||document.getElementById('daily-plan-'+s.plan.id))?.focus({preventScroll:true});
 }
}
function dailyPreviewNotice(message){
 const target=$('#daily-preview-notice');
 target.textContent=message;
 target.hidden=!message;
}
function invalidateDailyPreview(s){
 if(s.stale)return;
 s.stale=true;
 s.abort.abort();
 s.data=null;
 $('#daily-preview-items').replaceChildren();
 $('#daily-preview-items').removeAttribute('aria-busy');
 $('#daily-preview-summary').textContent='计划已更新';
 $('#daily-preview-submit').hidden=true;
 $('#daily-preview-hint').textContent='';
 dailyPreviewNotice('当前记录与打开时的计划不同。请刷新计划，再核对最新范围。');
 const button=$('#daily-preview-refresh');
 button.removeAttribute('aria-disabled');
 button.textContent='刷新计划';
 button.focus({preventScroll:true});
}
function syncDailyPreview(){
 const s=dailyPreviewSession;
 if(!s)return;
 if(!dailyPreviewCurrent(s))return closeDailyPreview(false);
 const current=state.dailyOperations?.plans.find(p=>p.id===s.plan.id);
 if(!current||!document.getElementById('daily-plan-'+s.plan.id)||
    state.dailyOperations.settings.revision!==s.settingsRevision||
    current.schedule_revision!==s.plan.schedule_revision||dailySummary(current).current!==s.today||
    current.dispatch?.state!==s.plan.dispatch?.state||
    current.items.length!==s.plan.items.length||current.items.some((item,i)=>{
     const prior=s.plan.items[i];
     return item.id!==prior.id||item.status!==prior.status||item.run_id!==prior.run_id;
    }))invalidateDailyPreview(s);
}
function openDailyPreview(button){
 const plan=currentDailyPlan(button);
 if(!plan||dailyPreviewSession||$('dialog[open]')||!button.isConnected||
    dailyOperationsPending.has(dailyOperationKey('dispatch',plan.id)))return;
 const view=dailyPlanView(plan.id);
 const hidden=new Set(plan.items.filter(item=>!dailyPlanMatches(item,view)).map(item=>item.id));
 const s=dailyPreviewSession={...operationSettingsContext(),plan:structuredClone(plan),trigger:button.id,
  today:dailySummary(plan).current,settingsRevision:state.dailyOperations.settings.revision,
  hidden,abort:new AbortController(),loading:false,data:null};
 $('#daily-preview-title').textContent=button.dataset.dispatchPlan?'核对派发范围':button.textContent.trim();
 $('#daily-preview-context').textContent=plan.day+' · 配置 v'+plan.schedule_revision+' · '+
  (plan.auto_start?'派发后自动启动':'派发后手动启动');
 $('#daily-preview-submit').hidden=true;
 $('#daily-preview-items').scrollTop=0;
 $('#daily-preview-summary').textContent='正在核对整份计划…';
 dailyPreviewNotice('');
 dailyPreviewDialog.showModal();
 void readDailyPreview(s);
}
function validDailyPreview(s,data){
 const plan=s.plan;
 if(data?.id!==plan.id||data.day!==plan.day||data.schedule_revision!==plan.schedule_revision||
    !Number.isSafeInteger(data.settings_revision)||data.settings_revision<0||
    data.dispatch_state!==(plan.dispatch?.state??null)||data.auto_start!==plan.auto_start||
    typeof data.preview_id!=='string'||!/^[a-f0-9]{64}$/.test(data.preview_id)||
    !Array.isArray(data.items)||data.items.length!==plan.items.length)return false;
 return data.items.every((row,i)=>{
  const item=plan.items[i],task=item.task;
  if(row?.id!==item.id||row.goal!==task.goal||row.agent_id!==task.agent_id||
     row.agent_revision!==task.agent_revision||row.status!==item.status||
     !Object.hasOwn(dailyPreviewLabels,row.action)||typeof row.reason!=='string')return false;
  if(row.run_id===null?row.run_status!==null:!taskSubmissionIdentifier(row.run_id)||typeof row.run_status!=='string')return false;
  if(row.action==='CREATE')return row.status==='READY'&&row.run_id===null;
  if(row.action==='BLOCKED')return row.status!=='SKIPPED'&&row.run_id===null&&!!row.reason;
  if(row.action==='EXISTING')return !!row.run_id&&['READY','DISPATCHED'].includes(row.status)&&
    (!item.run_id||item.run_id===row.run_id);
  return ['READY','SKIPPED'].includes(row.status)&&(!item.existing_run_id||!row.run_id||row.run_id===item.existing_run_id);
 });
}
function dailyPreviewDispatchButton(s,data){
 if(!data||s.stale||data.dispatch_state==='PENDING'||data.dispatch_state==='COMPLETE')return null;
 const retry=data.dispatch_state==='FAILED';
 if(!retry&&(!s.today||data.settings_revision!==data.schedule_revision||
    !data.items.some(row=>row.status==='READY')))return null;
 const button=document.getElementById('daily-dispatch-'+s.plan.id);
 return button?.dataset.dispatchPlan===s.plan.id&&button.dataset.planRevision===String(data.schedule_revision)&&
    !button.disabled&&!dailyOperationsPending.has(dailyOperationKey('dispatch',s.plan.id))?button:null;
}
function dailyPreviewRow(s,row,i){
 const original=s.plan.items[i],number=/^daily-task-(\d+)$/.exec(row.id)?.[1]||i+1;
 const hidden=s.hidden.has(row.id);
 const agent=dailyItemAgentName(original)||row.agent_id;
 const action=dailyPreviewLabels[row.action];
 const stateLabel=Object.hasOwn(labels,row.run_status)?labels[row.run_status]:row.run_status;
 const link=row.run_id?`<a class="text-button" href="#/workbench/${encodeURIComponent(row.run_id)}" data-preview-run="${esc(row.run_id)}">查看任务 · ${esc(stateLabel)}</a>`:'';
 return `<section data-preview-item="${esc(row.id)}" data-preview-action="${row.action}" data-preview-hidden="${hidden}" tabindex="-1" aria-label="任务 ${number} · ${action}">
  <div class="daily-preview-heading"><strong>任务 ${number}</strong><span class="daily-preview-action">${action}</span>
   ${hidden?'<span class="daily-preview-hidden">筛选已隐藏</span>':''}${link}</div>
  <div class="daily-preview-body">
  <p class="daily-preview-goal">${esc(row.goal)}</p>
  <p class="daily-preview-agent">${esc(agent)} · v${row.agent_revision}${original.task.grant?' · 已授予草稿创建权限':''}</p>
  ${row.reason?`<p class="daily-preview-reason">${esc(row.reason)}</p>`:''}
  ${row.action==='BLOCKED'?dailyRepairButton(s.plan,original,true):''}
  <details><summary>完整目标</summary><p tabindex="0" role="region" aria-label="任务 ${number} 完整目标">${esc(row.goal)}</p></details>
  </div>
 </section>`;
}
function sameDailyPreview(previous,data){
 return previous.preview_id===data.preview_id&&previous.settings_revision===data.settings_revision&&
  data.items.every((row,i)=>{
   const prior=previous.items[i];
   return row.action===prior.action&&row.reason===prior.reason&&row.run_id===prior.run_id&&row.run_status===prior.run_status;
  });
}
function renderDailyPreview(s,data,changed){
 const items=$('#daily-preview-items');
 const updated=!s.data||changed;
 if(updated){
  const open=new Set($$('details[open]',items).map(d=>d.closest('[data-preview-item]').dataset.previewItem));
  items.innerHTML=data.items.map((row,i)=>dailyPreviewRow(s,row,i)).join('');
  for(const d of $$('details',items))d.open=open.has(d.closest('[data-preview-item]').dataset.previewItem);
  items.scrollTop=0;
 }
 s.data=data;
 const names=Object.keys(dailyPreviewLabels);
 const count=k=>data.items.filter(row=>row.action===k).length;
 const hiddenCreates=data.items.filter(row=>s.hidden.has(row.id)&&row.action==='CREATE').length;
 if(updated){
  const groups=names.filter(k=>count(k)||k==='CREATE'&&data.items.some(row=>row.status==='READY'));
  const links=groups.map(k=>{
   const label=dailyPreviewLabels[k],n=count(k),text=label+' <strong>'+n+'</strong> 项';
   if(!n||groups.length===1)return '<span>'+text+'</span>';
   return `<button type="button" data-preview-jump="${k}" aria-controls="daily-preview-items" aria-label="${label} ${n} 项，定位到第一项">${text}${icon('chevron')}</button>`;
  });
  $('#daily-preview-summary').innerHTML='<div data-action-group>'+links.join('')+'</div>';
 }
 const canSubmit=dailyPreviewDispatchButton(s,data),retry=data.dispatch_state==='FAILED';
 const submit=$('#daily-preview-submit');
 submit.hidden=!canSubmit;
 submit.textContent=retry?'确认重试原计划':!count('CREATE')?'确认处理计划':data.auto_start?'确认派发并启动':'确认派发';
 $('#daily-preview-hint').textContent=canSubmit?
  (s.hidden.size?'筛选隐藏 '+s.hidden.size+' 项，预计新建其中 '+hiddenCreates+' 项。':'处理整份计划，提交时再次核对。'):
  data.dispatch_state==='PENDING'?'正在处理原计划，无需重复派发。':
  data.settings_revision!==data.schedule_revision&&!data.dispatch_state?'设置已更新，请重新生成今日计划。':'仅查看任务状态，不会派发或启动任务。';
 dailyPreviewNotice(changed?'核对结果已变化，本次未提交。请检查更新后的任务清单。':'');
 if(changed)$('#daily-preview-notice').focus({preventScroll:true});
}
async function readDailyPreview(s,confirm=false){
 if(!dailyPreviewCurrent(s)||s.loading||s.stale||dailyRepairRequest?.review===s)return;
 const previous=s.data;
 if(confirm&&!dailyPreviewDispatchButton(s,previous))return;
 s.loading=true;
 const submit=$('#daily-preview-submit'),refreshButton=$('#daily-preview-refresh');
 submit.disabled=true;refreshButton.setAttribute('aria-disabled','true');
 refreshButton.textContent='核对中…';
 const body=$('#daily-preview-items');
 body.setAttribute('aria-busy','true');
 dailyPreviewNotice('');
 try{
  const data=await api('/api/daily-plans/'+encodeURIComponent(s.plan.id)+'/preview',undefined,15000,true,
    {workspace:s.workspace,requireSession:true,signal:s.abort.signal});
  if(!dailyPreviewCurrent(s)||s.stale)return;
  if(!validDailyPreview(s,data)){invalidateDailyPreview(s);return;}
  const changed=previous&&!sameDailyPreview(previous,data);
  if(confirm&&!changed){
   const dispatch=dailyPreviewDispatchButton(s,data);
   if(!dispatch){invalidateDailyPreview(s);return;}
   // Retain both the pinned plan revision and the server's preview identifier.
   // The service rechecks the latter before it claims the plan.
   closeDailyPreview(false);
   void performDailyOperation(dispatch,'dispatch',data.id,data.preview_id);
   return;
  }
  renderDailyPreview(s,data,!!changed);
 }catch(error){
  if(!dailyPreviewCurrent(s)||s.stale)return;
  s.data=null;
  body.replaceChildren();
  submit.hidden=true;
  $('#daily-preview-summary').textContent='未完成核对';
  $('#daily-preview-hint').textContent='没有提交派发请求。';
  dailyPreviewNotice(pageReadMessage(error));
  refreshButton.focus({preventScroll:true});
 }finally{
  s.loading=false;
  if(dailyPreviewCurrent(s)&&!s.stale){
   body.removeAttribute('aria-busy');
   refreshButton.textContent='重新核对';
   refreshButton.removeAttribute('aria-disabled');
   submit.disabled=false;
  }
 }
}
dailyPreviewDialog.addEventListener('cancel',event=>{event.preventDefault();closeDailyPreview();});
dailyPreviewDialog.addEventListener('close',()=>{if(!dailyPreviewDialog.open)closeDailyPreview();});
dailyPreviewDialog.addEventListener('click',event=>{
 const s=dailyPreviewSession;
 if(!s||!dailyPreviewCurrent(s))return;
 if(event.target.closest('#daily-preview-close'))closeDailyPreview();
 const jump=event.target.closest('[data-preview-jump]');
 if(jump){
  const target=$$('[data-preview-item]',dailyPreviewDialog).find(item=>item.dataset.previewAction===jump.dataset.previewJump);
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:'start',behavior:'instant'});
  return;
 }
 if(event.target.closest('#daily-preview-refresh')){
  if(s.stale){closeDailyPreview();void refresh();}
  else void readDailyPreview(s);
 }
 if(event.target.closest('#daily-preview-submit'))void readDailyPreview(s,true);
 const link=event.target.closest('[data-preview-run]');
 if(link&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){
  dailyPlanNavigation().returnFocus={route:state.routeHash,run:link.dataset.previewRun,control:s.trigger,plan:s.plan.id,top:scrollY};
  closeDailyPreview(false);
 }
});
document.addEventListener('click',event=>{
 const button=event.target.closest('[data-daily-preview]');
 if(button)openDailyPreview(button);
});
