'use strict';
let ontologyExplorerState=null;
function ontologyExplorerScope(){return JSON.stringify([state.meta?.tenant,state.meta?.principal,state.workspaceId,state.view,state.selected,state.routeVersion,location.hash,state.libraryTab]);}
function ontologyExplorerCurrent(u){return !!u&&u===ontologyExplorerState&&u.dialog.open&&u.scope===ontologyExplorerScope();}
function ontologyExplorerKey(filter){return JSON.stringify([filter.query,filter.type,filter.offset]);}
function ontologyExplorerId(id,part){return 'ontology-object-'+part+'-'+Array.from(id,c=>c.codePointAt(0).toString(16)).join('-');}
function ontologyExplorerError(error){return error.name==='TimeoutError'?'读取超时，请重新读取。':error instanceof TypeError&&/fetch|network/i.test(error.message)?'连接中断，请检查连接后重新读取。':error.message;}
function ontologyExplorerCall(u,path,body){return api(path,body,15000,true,{workspace:u.workspace,payload:body===undefined?undefined:JSON.stringify(body)});}
function ontologyExplorerDialog(){
 let dialog=$('#ontology-explorer');if(dialog)return dialog;
 dialog=document.createElement('dialog');dialog.id='ontology-explorer';dialog.className='ontology-explorer-dialog';dialog.setAttribute('aria-labelledby','ontology-explorer-title');
 dialog.innerHTML=`<header class="dialog-head"><h2 id="ontology-explorer-title">业务对象浏览</h2><button id="ontology-explorer-dismiss" class="icon-button" data-close aria-label="关闭业务对象浏览">${icon('close')}</button></header><form id="ontology-object-search"><label>对象类型<select id="ontology-object-filter"><option value="">全部类型</option></select></label><label>搜索编号或属性<input id="ontology-object-query" type="search" maxlength="2000"></label><button id="ontology-object-submit" class="button primary" type="submit">搜索</button></form><div class="ontology-explorer-body"><details id="ontology-explorer-context"><summary>本体版本与使用说明</summary><p id="ontology-explorer-name"></p><p id="ontology-explorer-ref"></p><p>查看所选已发布版本的结构化对象与冻结来源。动作核对只检查岗位映射，不执行动作，也不授予工具权限。</p></details><div class="ontology-explorer-state"><p id="ontology-explorer-notice" tabindex="-1" role="status"></p><button id="ontology-object-reset" class="button secondary" type="button" hidden>清除筛选</button><button id="ontology-object-restore" class="button secondary" type="button" hidden>返回上次结果</button></div><div id="ontology-agent-state"><p id="ontology-agent-notice" role="status"></p><button id="ontology-agent-retry" class="button secondary" type="button" hidden>重新读取岗位</button></div><section id="ontology-explorer-results" aria-label="业务对象查询结果"></section></div><footer class="dialog-foot"><button id="ontology-explorer-close" class="button secondary" data-close>关闭</button><nav aria-label="对象分页"><button id="ontology-object-prev" class="button secondary" type="button">上一页</button><span id="ontology-object-page" role="status"></span><button id="ontology-object-next" class="button secondary" type="button">下一页</button></nav><button id="ontology-object-refresh" class="button secondary" type="button">重新读取</button></footer>`;
 document.body.append(dialog);
 dialog.addEventListener('close',()=>{const u=ontologyExplorerState;if(!u||u.dialog!==dialog||dialog.open)return;clearTimeout(u.timer);ontologyExplorerState=null;if(u.leaving||u.scope!==ontologyExplorerScope()||$('dialog[open]'))return;const active=document.activeElement;if(active!==document.body&&active!==u.trigger&&!dialog.contains(active))return;const target=$$('[data-ontology-explore]').find(b=>b.dataset.ontologyExplore===u.ref)||$('#hub-query');if(target?.checkVisibility()){target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',behavior:'instant'});}});
 dialog.querySelector('form').addEventListener('submit',event=>{event.preventDefault();const u=ontologyExplorerState;if(ontologyExplorerCurrent(u))loadOntologyObjects(u,ontologyExplorerFilter());});
 document.addEventListener('selectionchange',()=>{const u=ontologyExplorerState;if(ontologyExplorerCurrent(u)&&document.activeElement?.matches('.ontology-object-reading')&&document.getSelection()?.isCollapsed)u.selectionObject=null;});
 dialog.addEventListener('pointerdown',event=>{const u=ontologyExplorerState;if(ontologyExplorerCurrent(u)&&event.target.closest('#ontology-object-refresh,#ontology-object-prev,#ontology-object-next'))rememberOntologyObjects(u);});
 dialog.addEventListener('input',event=>{if(event.target.id==='ontology-object-query'&&!event.isComposing)scheduleOntologyObjects();});
 dialog.addEventListener('compositionend',event=>{if(event.target.id==='ontology-object-query')scheduleOntologyObjects();});
 dialog.addEventListener('change',event=>{
  const u=ontologyExplorerState;if(!ontologyExplorerCurrent(u))return;
  if(event.target.id==='ontology-object-filter')loadOntologyObjects(u,ontologyExplorerFilter());
  if(event.target.hasAttribute('data-action-agent')){u.agentsSelected.set(event.target.dataset.actionAgent,event.target.value);renderOntologyActions(u);}
 });
 dialog.addEventListener('click',event=>{
  const u=ontologyExplorerState;if(!ontologyExplorerCurrent(u))return;
  const id=event.target.closest('button')?.id,preview=event.target.closest('[data-preview-ontology-action]');
  if(id==='ontology-object-refresh')loadOntologyObjects(u,ontologyExplorerFilter(true));
  if(id==='ontology-agent-retry'||event.target.closest('[data-ontology-agent-refresh]'))loadOntologyAgents(u);
  if(id==='ontology-object-reset'){setOntologyExplorerFilter({query:'',type:'',offset:0});loadOntologyObjects(u,ontologyExplorerFilter());$('#ontology-object-query').focus({preventScroll:true});}
  if(id==='ontology-object-restore'&&u.data){clearTimeout(u.timer);++u.request;u.pending=false;u.error='';u.activeKey=null;u.wanted={...u.applied};u.restored=true;setOntologyExplorerFilter(u.applied);renderOntologyExplorerState(u);$('#ontology-explorer-notice').focus({preventScroll:true});}
  if(['ontology-object-prev','ontology-object-next'].includes(id)&&!u.pending&&!u.unavailable&&u.data&&ontologyExplorerKey(u.applied)===ontologyExplorerKey(u.wanted)){const offset=id==='ontology-object-prev'?Math.max(0,u.applied.offset-u.data.limit):u.data.next_offset;if(offset!==null)loadOntologyObjects(u,{...u.applied,offset},true);}
  if(preview)previewOntologyAction(u,preview);
 });
 return dialog;
}
function setOntologyExplorerFilter(filter){$('#ontology-object-query').value=filter.query;$('#ontology-object-filter').value=filter.type;}
function ontologyExplorerFilter(keepPage=false){const u=ontologyExplorerState,query=$('#ontology-object-query').value.trim(),type=$('#ontology-object-filter').value;return {query,type,offset:keepPage&&u.applied?.query===query&&u.applied.type===type?u.applied.offset:0};}
async function openOntologyExplorer(ref,trigger=document.activeElement){
 if($('dialog[open]'))return;const dialog=ontologyExplorerDialog(),asset=allLibraryAssets().find(a=>a.ref===ref);
 const u=ontologyExplorerState={dialog,ref,workspace:state.workspaceId,scope:ontologyExplorerScope(),trigger,request:0,wanted:{query:'',type:'',offset:0},applied:null,data:null,hash:null,error:'',unavailable:false,pending:false,activeKey:null,restored:false,agents:[],agentsBusy:false,agentsError:'',agentReads:0,agentsSelected:new Map(),selectionObject:null,previews:new Map(),views:new Map()};
 $('#ontology-explorer-name').textContent=asset?.title||ref;$('#ontology-explorer-ref').textContent='所选版本：'+ref;$('#ontology-explorer-context').open=false;
 $('#ontology-object-filter').innerHTML='<option value="">全部类型</option>';$('#ontology-object-filter').ontologyOptions=null;setOntologyExplorerFilter(u.wanted);$('#ontology-explorer-results').innerHTML='';$('.ontology-explorer-body',dialog).scrollTop=0;
 dialog.showModal();$('#ontology-explorer-notice').focus({preventScroll:true});
 await Promise.allSettled([loadOntologyObjects(u,u.wanted),loadOntologyAgents(u)]);
}
function leaveOntologyExplorer(){const u=ontologyExplorerState;if(u){u.leaving=true;clearTimeout(u.timer);u.dialog.close();}}
function scheduleOntologyObjects(){const u=ontologyExplorerState;if(!ontologyExplorerCurrent(u))return;clearTimeout(u.timer);rememberOntologyObjects(u);u.wanted=ontologyExplorerFilter();u.pending=true;u.error='';u.restored=false;u.activeKey=null;++u.request;renderOntologyExplorerState(u);u.timer=setTimeout(()=>loadOntologyObjects(u,u.wanted),250);}
async function loadOntologyObjects(u,filter,focusResult=false){
 if(!ontologyExplorerCurrent(u))return;const key=ontologyExplorerKey(filter);if(u.pending&&u.activeKey===key)return;
 clearTimeout(u.timer);rememberOntologyObjects(u);const request=++u.request,focused=document.activeElement;
 u.wanted={...filter};u.pending=true;u.error='';u.restored=false;u.activeKey=key;renderOntologyExplorerState(u);
 try{
  const params=new URLSearchParams({query:filter.query,offset:String(filter.offset),limit:'50'});if(filter.type)params.set('type_id',filter.type);
  const data=await ontologyExplorerCall(u,'/api/ontologies/'+encodeURIComponent(u.ref)+'/objects?'+params);if(!ontologyExplorerCurrent(u)||request!==u.request)return;
  if(data.ontology_ref!==u.ref||!Array.isArray(data.items)||!Array.isArray(data.object_types)||data.offset!==filter.offset||(u.hash&&u.hash!==data.ontology_hash))throw Error('返回的对象版本或页码不匹配，请重新打开本体。');
  const changed=JSON.stringify(data)!==JSON.stringify(u.data);u.data=data;u.hash=data.ontology_hash;u.applied={...filter};u.unavailable=false;
  const select=$('#ontology-object-filter'),options='<option value="">全部类型</option>'+modelOptions(data.object_types,'');if(select.ontologyOptions!==options){const value=select.value;select.innerHTML=options;select.ontologyOptions=options;select.value=value||filter.type;}
  if(changed)renderOntologyObjects(u);
  restoreOntologySelection(u,focused);
 }catch(error){if(ontologyExplorerCurrent(u)&&request===u.request){u.error=ontologyExplorerError(error);if([403,404].includes(error.status))u.unavailable=true;}}
 finally{if(ontologyExplorerCurrent(u)&&request===u.request){u.pending=false;u.activeKey=null;renderOntologyExplorerState(u);if((focusResult||focused?.id==='ontology-explorer-notice')&&(document.activeElement===focused||document.activeElement===document.body)){$('#ontology-explorer-notice').focus({preventScroll:true});$('.ontology-explorer-body',u.dialog).scrollTop=0;}}}
}
async function loadOntologyAgents(u){
 if(!ontologyExplorerCurrent(u)||u.agentsBusy)return;u.agentsBusy=true;u.agentsError='';++u.agentReads;renderOntologyAgentState(u);renderOntologyActions(u);
 try{const data=await ontologyExplorerCall(u,'/api/agents?view=catalog');if(!ontologyExplorerCurrent(u))return;u.agents=data.agents.filter(a=>!a.archived);}
 catch(error){if(ontologyExplorerCurrent(u))u.agentsError=ontologyExplorerError(error);}
 finally{if(ontologyExplorerCurrent(u)){u.agentsBusy=false;renderOntologyAgentState(u);renderOntologyActions(u);}}
}
function renderOntologyAgentState(u){
 if(!ontologyExplorerCurrent(u))return;const p=$('#ontology-agent-notice');p.textContent=u.agentsError?'岗位目录读取未完成，仍可浏览对象。'+u.agentsError:u.agentsBusy?'正在读取可用于核对的岗位…':!u.agents.length?'当前空间没有可用于核对的岗位，仍可浏览对象。':u.agentReads>1?`已读取 ${u.agents.length} 个岗位，后续核对使用当前版本。`:'';$('#ontology-agent-state').hidden=!p.textContent;$('#ontology-agent-retry').hidden=!u.agentsError&&u.agentReads<2;$('#ontology-agent-retry').setAttribute('aria-disabled',String(u.agentsBusy));$('#ontology-agent-retry').setAttribute('aria-busy',String(u.agentsBusy));$('#ontology-agent-retry').textContent=u.agentsBusy?'正在读取岗位…':'更新岗位列表';
}
function renderOntologyExplorerState(u){
 if(!ontologyExplorerCurrent(u))return;const matches=u.data&&ontologyExplorerKey(u.applied)===ontologyExplorerKey(u.wanted),p=$('#ontology-explorer-notice'),total=u.data?.total||0,start=total?u.applied.offset+1:0,end=total?u.applied.offset+u.data.items.length:0;
 p.textContent=u.unavailable&&!u.pending?(matches?'此本体版本当前不可用，以下仅为上次读取的对象。':'此本体版本当前不可用，请检查发布状态与来源。')+(u.error?' '+u.error:''):u.error?(matches?'重新读取未完成，以下仍是上次读取的结果。':'查询未完成，未展示旧条件的结果。')+' '+u.error:u.pending?(matches?'正在重新读取，以下保留上次结果…':'正在查找对象…'):!total?(u.wanted.query||u.wanted.type?'没有匹配的对象。可调整关键词、对象类型，或清除筛选。':'此版本没有对象实例。可在本体编辑中补充实例，校验后审核发布。'):`${u.restored?'已返回上次读取的结果。':''}显示第 ${start}–${end} 项，共 ${total} 个对象。`;
 p.setAttribute('role',u.error||u.unavailable?'alert':'status');p.classList.toggle('inline-error',!!u.error||u.unavailable);
 const results=$('#ontology-explorer-results');results.hidden=!matches;results.setAttribute('aria-busy',String(u.pending));
 $('#ontology-object-filter').disabled=!u.data;$('#ontology-object-submit').setAttribute('aria-busy',String(u.pending));
 const refresh=$('#ontology-object-refresh');refresh.textContent=u.pending?'正在读取…':u.error?'重试读取':'重新读取';refresh.setAttribute('aria-busy',String(u.pending));refresh.setAttribute('aria-disabled',String(u.pending));
 $('#ontology-object-reset').hidden=!u.wanted.query&&!u.wanted.type;$('#ontology-object-restore').hidden=!u.error||!u.data||!!matches;
 $('#ontology-object-prev').disabled=!matches||u.pending||u.unavailable||u.applied.offset===0;$('#ontology-object-next').disabled=!matches||u.pending||u.unavailable||u.data.next_offset===null;
 $('#ontology-object-page').textContent=matches&&total?`${Math.floor(u.applied.offset/u.data.limit)+1} / ${Math.ceil(total/u.data.limit)}`:'—';renderOntologyActions(u);
}
function ontologyObjectValue(value){return typeof value==='boolean'?(value?'true（是）':'false（否）'):Array.isArray(value)||value&&typeof value==='object'?JSON.stringify(value,null,2):String(value);}
function ontologyObjectText(u,object,type){const data=u.data,links=data.links.filter(l=>l.source===object.id||l.target===object.id);return `业务名称：${ontologyObjectValue(object.values[type?.primary_key]??object.id)}\n对象类型：${type?.label||object.type_id}\n对象标识：${object.id}\n\n`+Object.entries(object.values).map(([key,value])=>(type?.properties.find(p=>p.id===key)?.label||key)+'：'+ontologyObjectValue(value)).join('\n\n')+'\n\n冻结来源：\n'+object.source_refs.join('\n')+(links.length?'\n\n对象关系：\n'+links.map(l=>(data.link_types.find(t=>t.id===l.type_id)?.label||l.type_id)+'：'+l.source+' → '+l.target).join('\n'):'');}
function rememberOntologyObjects(u){
 const selection=document.getSelection();for(const card of $$('.ontology-object-card',u.dialog)){const text=$('.ontology-object-reading',card);if(selection&&!selection.isCollapsed&&selection.anchorNode===text.firstChild&&selection.focusNode===text.firstChild)u.selectionObject=card.dataset.objectId;u.views.set(card.dataset.objectId,{details:[...card.querySelectorAll('details')].map(e=>e.open),top:text.scrollTop,text:text.textContent,selection:selection&&!selection.isCollapsed&&selection.anchorNode===text.firstChild&&selection.focusNode===text.firstChild?[selection.anchorOffset,selection.focusOffset]:document.activeElement===text?null:u.views.get(card.dataset.objectId)?.selection||null});}
}
function restoreOntologySelection(u,focused){
 const selection=document.getSelection();if(!selection?.isCollapsed||document.activeElement!==focused||!focused?.matches('#ontology-object-refresh,#ontology-object-prev,#ontology-object-next,#ontology-explorer-notice'))return;
 for(const card of $$('.ontology-object-card',u.dialog)){
  const saved=u.views.get(card.dataset.objectId),text=$('.ontology-object-reading',card);if(card.dataset.objectId!==u.selectionObject||!saved?.selection||!text.checkVisibility()||saved.text!==text.textContent)continue;
  const body=$('.ontology-explorer-body',u.dialog),top=body.scrollTop,inside=text.scrollTop;selection.setBaseAndExtent(text.firstChild,saved.selection[0],text.firstChild,saved.selection[1]);text.scrollTop=inside;body.scrollTop=top;break;
 }
}
function renderOntologyObjects(u){
 const data=u.data;$('#ontology-explorer-results').hidden=false;$('#ontology-explorer-results').innerHTML=data.items.map(object=>{const type=data.object_types.find(t=>t.id===object.type_id),actions=data.action_types.filter(a=>a.target_type===object.type_id),heading=ontologyExplorerId(object.id,'title');return `<article class="ontology-object-card" data-object-id="${esc(object.id)}" aria-labelledby="${heading}"><h3 id="${heading}">${esc(ontologyObjectValue(object.values[type?.primary_key]??object.id))}</h3><p class="ontology-object-type">${esc(type?.label||object.type_id)}</p><dl class="ontology-object-preview">${Object.entries(object.values).filter(([key])=>key!==type?.primary_key).slice(0,3).map(([key,value])=>`<div><dt>${esc(type?.properties.find(p=>p.id===key)?.label||key)}</dt><dd>${esc(ontologyObjectValue(value))}</dd></div>`).join('')}</dl><details class="ontology-object-full"><summary>完整属性、关系与来源</summary><div id="${ontologyExplorerId(object.id,'reading')}" class="ontology-object-reading" tabindex="0" role="region" aria-label="业务对象完整信息">${esc(ontologyObjectText(u,object,type))}</div></details>${actions.length?`<details class="ontology-object-actions"><summary>核对动作映射 · ${actions.length} 项</summary><div class="ontology-agent-control"><label>核对岗位<select id="${ontologyExplorerId(object.id,'agent')}" data-action-agent="${esc(object.id)}"><option value="">请选择岗位</option></select></label><button type="button" class="button secondary" data-ontology-agent-refresh>更新岗位列表</button></div><div class="toolbar">${actions.map(a=>`<button id="${ontologyExplorerId(object.id,a.id)}" type="button" class="button secondary" data-preview-ontology-action="${esc(a.id)}" data-object-id="${esc(object.id)}">核对 ${esc(a.label)}</button>`).join('')}</div><div id="${ontologyExplorerId(object.id,'feedback')}" data-action-preview-result="${esc(object.id)}" role="status"></div></details>`:''}</article>`;}).join('');
 for(const card of $$('.ontology-object-card',u.dialog)){const saved=u.views.get(card.dataset.objectId),text=$('.ontology-object-reading',card);if(saved){[...card.querySelectorAll('details')].forEach((e,i)=>e.open=!!saved.details[i]);if(saved.text===text.textContent){text.scrollTop=saved.top;}}}
 renderOntologyActions(u);
}
function ontologyPreviewKey(object,action,agent){return JSON.stringify([object,action,agent.id,agent.revision]);}
function renderOntologyActions(u){
 if(!ontologyExplorerCurrent(u))return;
 for(const button of $$('[data-ontology-agent-refresh]',u.dialog)){button.setAttribute('aria-disabled',String(u.agentsBusy));button.setAttribute('aria-busy',String(u.agentsBusy));button.textContent=u.agentsBusy?'正在读取岗位…':'更新岗位列表';}
 for(const select of $$('[data-action-agent]',u.dialog)){
  const id=select.dataset.actionAgent,selected=u.agentsSelected.get(id)||'',options='<option value="">请选择岗位</option>'+u.agents.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} · v${a.revision}</option>`).join('');if(select.ontologyOptions!==options){select.innerHTML=options;select.ontologyOptions=options;select.value=selected;}select.disabled=u.agentsBusy||!u.agents.length;
  const agent=u.agents.find(a=>a.id===select.value),actions=u.data?.action_types.filter(a=>a.target_type===u.data.items.find(o=>o.id===id)?.type_id)||[],messages=[];
  for(const action of actions){const button=document.getElementById(ontologyExplorerId(id,action.id)),op=agent?u.previews.get(ontologyPreviewKey(id,action.id,agent)):null;button.disabled=!agent||u.pending||u.unavailable||u.agentsBusy;button.setAttribute('aria-disabled',String(!!op?.pending));button.setAttribute('aria-busy',String(!!op?.pending));button.textContent=op?.pending?'正在核对 '+action.label+'…':'核对 '+action.label;
   if(op)messages.push(`<div class="ontology-preview-feedback ${op.error?'inline-error':''}"><strong>${esc(action.label)}</strong><p>${esc(op.agent.name)} · v${op.agent.revision}</p><p>${esc(op.pending?'正在核对登记情况…':op.error?'核对未完成：'+op.error:op.message)}</p></div>`);
  }
  if(u.unavailable)messages.unshift('<p class="inline-error">此本体版本当前不可用；已有核对结果仅供回看，不能继续核对。</p>');
  const feedback=document.getElementById(ontologyExplorerId(id,'feedback')),markup=messages.join('');if(feedback.ontologyHTML!==markup){feedback.innerHTML=markup;feedback.ontologyHTML=markup;}
 }
}
async function previewOntologyAction(u,button){
 if(button.disabled||button.getAttribute('aria-disabled')==='true'||u.pending||u.unavailable)return;
 const object=button.dataset.objectId,action=button.dataset.previewOntologyAction,agent=u.agents.find(a=>a.id===u.agentsSelected.get(object));if(!agent)return;
 const key=ontologyPreviewKey(object,action,agent);if(u.previews.get(key)?.pending)return;
 const op={pending:true,agent:{...agent},error:'',message:''};u.previews.set(key,op);renderOntologyActions(u);
 try{const result=await ontologyExplorerCall(u,'/api/ontologies/'+encodeURIComponent(u.ref)+'/action-preview',{action_id:action,object_id:object,agent_id:agent.id,agent_revision:agent.revision});if(!ontologyExplorerCurrent(u))return;
  if(result.executed!==false||result.object?.id!==object||result.action?.id!==action||result.agent_ref!==agent.id+'@'+agent.revision||typeof result.available_to_agent!=='boolean'||!['READ','WRITE'].includes(result.effect))throw Error('核对回复与所选对象、动作或岗位版本不匹配。');
  op.message=(result.available_to_agent?'此岗位已登记该能力':'此岗位未登记该能力')+'；'+(result.effect==='WRITE'?'写入动作仍需任务授权':'读取仍需任务范围校验')+'。本次未执行动作。';
 }catch(error){if(ontologyExplorerCurrent(u))op.error=ontologyExplorerError(error);}
 finally{op.pending=false;if(ontologyExplorerCurrent(u))renderOntologyActions(u);}
}
document.addEventListener('click',event=>{const button=event.target.closest('[data-ontology-explore]');if(button&&!button.disabled)openOntologyExplorer(button.dataset.ontologyExplore,button);});
