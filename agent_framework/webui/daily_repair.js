'use strict';

// A generated day's row number is the original template number. Exclusions
// and filters mean its position in either visible list cannot identify it.
function dailyRepairIndex(plan,item,overview){
 if(!plan||!item||!overview?.settings||overview.today!==plan.day||
    overview.settings.revision!==plan.schedule_revision||plan.dispatch?.state==='PENDING')return -1;
 const number=/^daily-task-([1-9]\d*)$/.exec(item.id)?.[1];
 if(!number)return -1;
 const index=Number(number)-1,template=overview.settings.tasks?.[index];
 if(!template)return -1;
 const {date_overrides,...original}=template;
 return operationSettingsComparable(original)===operationSettingsComparable(item.task)?index:-1;
}
function dailyRepairButton(plan,item,preview=false){
 if(dailyRepairIndex(plan,item,state.dailyOperations)<0||(!preview&&item.status!=='BLOCKED'))return '';
 const future=dailyPlanFrozen(plan);
 if(preview&&(future||plan.dispatch?.state==='COMPLETE'))return '';
 const id=dailyPlanControl(plan.id,preview?'preview-repair':'repair',item.id);
 const label=future?'编辑后续模板':'修正任务模板';
 return `<button type="button" class="text-button daily-repair" id="${esc(id)}" data-daily-repair="${esc(item.id)}"
  aria-haspopup="dialog" aria-label="${label} · 任务 ${esc(item.id.slice(11))}">${label}</button>`;
}
let dailyRepairRequest=null;
async function openDailyRepair(button){
 const review=button.closest('#daily-preview-dialog')?dailyPreviewSession:null;
 if(!button.isConnected||review?.loading||review?.stale)return;
 const plan=review?review.plan:currentDailyPlan(button);
 const item=plan?.items.find(row=>row.id===button.dataset.dailyRepair);
 const index=dailyRepairIndex(plan,item,state.dailyOperations);
 if(index<0||review&&(!dailyPreviewCurrent(review)||
    !review.data?.items.some(row=>row.id===item.id&&row.action==='BLOCKED'))||
    !review&&(item.status!=='BLOCKED'||$('dialog[open]')))return;
 const session={...operationSettingsContext(),opener:review?.trigger||button.id,review,button};
 const current=()=>dailyRepairRequest===session&&operationSettingsContextCurrent(session)&&
  state.routeHash===location.hash&&(review?dailyPreviewCurrent(review)&&!review.stale:!$('dialog[open]'));
 if(dailyRepairRequest?.button===button)return;
 dailyRepairRequest=session;
 button.setAttribute('aria-busy','true');
 button.setAttribute('aria-disabled','true');
 if(review){
  $('#daily-preview-submit').disabled=true;
  $('#daily-preview-refresh').setAttribute('aria-disabled','true');
  dailyPreviewNotice('正在核对原模板和智能体版本…');
 }
 try{
  const read=path=>api(path,undefined,15000,true,{workspace:session.workspace,requireSession:true,
    signal:review?.abort.signal||state.routeReads?.signal});
  const [overview,catalog]=await Promise.all([read('/api/workspace-schedule'),read('/api/agents?view=catalog')]);
  if(!current())return;
  const latest=overview?.plans?.find(p=>p.id===plan.id),target=latest?.items.find(row=>row.id===item.id);
  const local=state.dailyOperations?.plans.find(p=>p.id===plan.id);
  if(!latest||!local||!target||dailyRepairIndex(latest,target,overview)!==index||
     dailyRepairIndex(plan,item,state.dailyOperations)!==index||
     operationSettingsComparable(latest)!==operationSettingsComparable(plan)||
     operationSettingsComparable(local)!==operationSettingsComparable(plan)){
   if(review)invalidateDailyPreview(review);
   else{toast('计划或模板已变化，请核对刷新后的计划。');void refresh();}
   return;
  }
  acceptDailyCatalog(catalog);
  if(review)closeDailyPreview(false);
  document.getElementById(session.opener)?.focus({preventScroll:true});
  openScheduleSettings({index,opener:session.opener,future:dailyPlanFrozen(plan)});
 }catch(error){
  if(!current())return;
  const message='未打开模板，未修改计划。'+pageReadMessage(error);
  if(review){
   dailyPreviewNotice(message);
   if(document.activeElement===button)button.scrollIntoView({block:'nearest',behavior:'instant'});
  }else toast(message);
 }finally{
  button.removeAttribute('aria-busy');button.removeAttribute('aria-disabled');
  if(dailyRepairRequest===session){
   dailyRepairRequest=null;
   if(review&&dailyPreviewCurrent(review)&&!review.stale){
    $('#daily-preview-submit').disabled=false;
    $('#daily-preview-refresh').removeAttribute('aria-disabled');
   }
  }
 }
}
document.addEventListener('click',event=>{
 const button=event.target.closest('[data-daily-repair]');
 if(button)void openDailyRepair(button);
});

function acceptDailyCatalog(catalog){
 if(!Array.isArray(catalog?.agents))throw Error('未读到智能体列表，请刷新后重试。');
 const versions=new Map(state.agents.map(a=>[a.id,a.revision]));
 if(catalog.agents.some(a=>!a?.id||!Number.isSafeInteger(a.revision)||versions.get(a.id)>a.revision))
  throw Error('智能体列表已变化，请刷新后重试。');
 state.operationsRequest=(state.operationsRequest||0)+1;
 state.agents=catalog.agents;
}
async function refreshDailyPins(session){
 const catalog=await api('/api/agents?view=catalog',undefined,15000,true,
   {workspace:session.workspace,requireSession:true,signal:state.routeReads?.signal});
 if(!operationSettingsCurrent(session))return -1;
 acceptDailyCatalog(catalog);
 // The failed POST froze the form. Its exact snapshot includes unsaved
 // targets, dates and authorizations, even after unrelated page refreshes.
 state.dailyTaskDraft=structuredClone(session.attempt.tasks);
 renderDailyTaskFields();
 refreshFormControls();
 return state.dailyTaskDraft.findIndex(t=>dailyPinWarning(t,state.agents.find(a=>a.id===t.agent_id)));
}
function dailyPinWarning(task,agent){
 if(!agent)return '原智能体不可用，请重新选择。';
 if(agent.archived)return agent.name+' 已归档，请选择其他智能体。';
 if(agent.revision!==task.agent_revision)return agent.name+' 已从 v'+task.agent_revision+' 更新到 v'+agent.revision+'，请重新选择。';
 return '';
}
function dailyAgentField(task,index,agent){
 const warning=dailyPinWarning(task,agent);
 const heading=task.execution_mode==='conversation'?'执行智能体':'执行 Agent';
 // Never give the stale placeholder the same value as a selectable revision.
 // Native select.value and the enhanced picker must make the same choice.
 const options=state.agents.filter(a=>!a.archived).map(a=>{
  const label=a.name+' · v'+a.revision+' · '+runtimeLabel(a.runtime);
  return `<option value="${esc(a.id)}" data-revision="${a.revision}" ${!warning&&a.id===task.agent_id?'selected':''}>${esc(label)}</option>`;
 }).join('');
 const hint=warning||(!options?'当前没有可用的智能体。':'');
 return `<div class="mini-heading"><label for="daily-agent-${index}">${heading}
  <select id="daily-agent-${index}" data-task-field="agent_id" required ${hint?'aria-describedby="daily-pin-'+index+'"':''}>
   ${warning?`<option value="" selected disabled>原固定版本 v${task.agent_revision} 不可用，请重新选择</option>`:''}${options}
  </select></label>
  <button class="text-button danger-text" type="button" data-remove-daily-task="${index}" aria-label="删除任务 ${index+1}">删除</button></div>
  ${hint?`<p class="daily-pin-warning" id="daily-pin-${index}">${esc(hint)}${!options?'请先创建或恢复智能体，或移除此模板。':''}</p>`:''}`;
}
function dailyAgentPermissions(task,agent){
 if(dailyPinWarning(task,agent))return '';
 const conversation=task.execution_mode==='conversation';
 const live=agent.runtime!=='mock',reads=agent.definition?.native_read_refs?.length||agent.mcp_servers?.some(s=>s.enabled);
 const allowDraft=!conversation&&agent.definition?.domain_pack_ref!=='knowledge-answer@1.0.0';
 const check=(key,title,detail,required)=>`<label class="check-label">
  <input data-task-field="${key}" type="checkbox" ${task[key]?'checked':''} ${required?'required':''}>
  <span>${title}<small>${detail}</small></span></label>`;
 return (allowDraft?check('grant','允许此模板创建模拟草稿','限当前空间、指定对象与 test 环境。',false):'')+
  (live?check('consent','允许真实模型接收任务、证据、范围内知识与本人记忆','使用所选 CLI 的模型服务和登录态。',true):'')+
  (reads?check('mcp_consent','允许此智能体使用受控读取','按所选版本配置的读取范围执行。',true):'');
}
function focusDailyAgent(index){
 const select=$('#daily-agent-'+index);
 if(!select||!canEditDailyTemplates())return;
 const target=$('#daily-agent-'+index+'-picker')||select;
 target.focus({preventScroll:true});
 const scroll=target.closest('.dialog-body,.structured-dialog-body');
 if(!scroll){target.scrollIntoView({block:'center',behavior:'instant'});return;}
 const toolbar=$('.daily-template-toolbar',scroll);
 // The toolbar still sits below the schedule options before the first scroll.
 // Its sticky position, not its current screen position, bounds the editor.
 const top=scroll.getBoundingClientRect().top+(toolbar?.offsetHeight||0);
 const row=target.closest('[data-daily-task]');
 const warning=row.querySelector('.daily-pin-warning');
 const bottom=warning?.getBoundingClientRect().bottom??target.getBoundingClientRect().bottom;
 const space=scroll.getBoundingClientRect().bottom-top-24;
 const start=Math.min(target.getBoundingClientRect().top,Math.max(row.getBoundingClientRect().top,bottom-space));
 scroll.scrollTop+=start-top-12;
}
document.addEventListener('invalid',event=>{
 const field=event.target;
 if(!field.matches('#daily-task-fields select[data-task-field="agent_id"]'))return;
 const index=Number(field.closest('[data-daily-task]').dataset.dailyTask);
 queueMicrotask(()=>{
  if(field.isConnected&&document.activeElement?.dataset.focusSource===field.id)focusDailyAgent(index);
 });
},true);
