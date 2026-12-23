'use strict';

const commandSources={runs:'任务运行',agents:'智能体',flows:'工作流定义',flowRuns:'流程运行',skills:'技能',library:'知识与资料'};
const commandKinds={all:'全部',tasks:'任务',agents:'智能体',workflows:'工作流',skills:'技能',library:'资料',commands:'命令'};
const commandSourceKinds={runs:'tasks',agents:'agents',flows:'workflows',flowRuns:'workflows',skills:'skills',library:'library'};
const commandRemoteSources=['runs','library','flowRuns'];
function commandItemKind(item){
 const prefix=item.key.split(':')[0];
 return ({run:'tasks',agent:'agents',flow:'workflows','flow-run':'workflows',skill:'skills',asset:'library',command:'commands'})[prefix];
}
function commandScope(){return {workspace:state.workspaceId,tenant:state.meta?.tenant,principal:state.meta?.principal};}
function commandScopeMatches(scope){const now=commandScope();return scope&&Object.keys(now).every(key=>scope[key]===now[key]);}
function commandCurrent(session){return state.commandSession===session&&$('#command-dialog').open&&commandScopeMatches(session.scope)&&session.route===location.hash&&session.routeVersion===state.routeVersion;}
function commandRemember(session){if(session&&commandScopeMatches(session.scope))state.commandHistory={scope:session.scope,query:$('#command-input').value,kind:session.kind,selectedKey:session.resumeKey||state.commandSelectedKey};}
function commandFocusTarget(candidate){
 const target=candidate?.isConnected?candidate:candidate?.id?document.getElementById(candidate.id):null;
 return target&&!target.disabled&&(target.tabIndex>=0||target.hasAttribute?.('tabindex')||target.isContentEditable)&&!target.closest?.('[inert],dialog:not([open])')&&target.getClientRects?.().length?target:$('[data-action="command"]');
}
async function startTaskFromCommand(opener){
 const target=commandFocusTarget(opener),scope=commandScope(),route=location.hash,version=state.routeVersion;
 return newTask({},target,()=>{
  const session=taskJourney.editorSession;
  $('#create-dialog').addEventListener('close',()=>{
   if(session===taskJourney.editorSession&&commandScopeMatches(scope)&&route===location.hash&&version===state.routeVersion&&!$$('dialog[open]').length)commandFocusTarget(target)?.focus({preventScroll:true});
  },{once:true});
 });
}
function closeCommandSearch(activated=false){
 const session=state.commandSession;if(!session)return;
 commandRemember(session);session.activated=activated;clearTimeout(session.timer);state.commandSession=null;
 if($('#command-dialog').open)$('#command-dialog').close();
 if(!activated&&commandScopeMatches(session.scope)&&session.route===location.hash&&session.routeVersion===state.routeVersion&&!$$('dialog[open]').length)commandFocusTarget(session.opener)?.focus({preventScroll:true});
}
function startCommandSearch(){
 if($('#command-dialog').open||$$('dialog[open]').length)return;
 const scope=commandScope(),history=commandScopeMatches(state.commandHistory?.scope)?state.commandHistory:null;
 const session={scope,route:location.hash,routeVersion:state.routeVersion,query:(history?.query||'').trim(),kind:history?.query?.trim()&&Object.hasOwn(commandKinds,history.kind)?history.kind:'all',opener:document.activeElement,sources:{},generation:0,resumeKey:history?.selectedKey||null,followFirst:true,revealSelection:true};
 state.commandSession=session;state.commandPage=0;state.commandIndex=0;state.commandSelectedKey=null;
 $('#command-input').value=history?.query||'';$('#command-dialog').showModal();$('#command-input').focus();
 for(const key of Object.keys(commandSources)){
  session.sources[key]={generation:0};
  resetCommandSource(session.sources[key],key,session.query);
 }
 renderCommands();
 return Promise.all(Object.keys(commandSources).map(key=>readCommandSource(session,key)));
}
function commandSourcePath(key,query){
 return ({runs:'/api/runs?limit=50&visibility=all&search='+encodeURIComponent(query),agents:'/api/agents?view=catalog',flows:'/api/workflows?view=definitions',flowRuns:'/api/workflow-runs?limit=50&search='+encodeURIComponent(query),skills:'/api/skills',library:'/api/knowledge-hub?query='+encodeURIComponent(query)})[key];
}
function resetCommandSource(source,key,query){
 const limited=key==='runs'&&Array.from(query).length>200;
 Object.assign(source,{limited,pending:!limited,data:null,error:'',retrying:false});
 source.generation++;
}
async function readCommandSource(session,key){
 if(!commandCurrent(session))return false;
 if(session.sources[key].limited)return false;
 const source=session.sources[key],generation=++source.generation;
 if(source.error){
  Object.assign(source,{pending:true,retrying:true,error:'',data:null});
  renderCommands();
 }
 // A new query invalidates the three remote sources immediately, even before
 // the debounce fires. The other catalogs remain usable across queries.
 let data,failure='';
 try{
  data=await api(commandSourcePath(key,session.query),undefined,15000,true,{workspace:session.scope.workspace,payload:undefined});
 }catch(error){
  failure=error.message||'读取未完成';
 }
 if(!commandCurrent(session)||generation!==source.generation)return false;
 Object.assign(source,{pending:false,retrying:false,error:failure,data});
 renderCommands();return !failure;
}
function retryCommandSource(key){
 const session=state.commandSession;
 if(session?.sources[key]?.error)return readCommandSource(session,key);
}
function scheduleCommandSearch(){
 const session=state.commandSession;if(!session||!commandCurrent(session))return;
 clearTimeout(session.timer);session.query=$('#command-input').value.trim();session.generation++;session.resumeKey=null;session.followFirst=true;session.revealSelection=true;
 if(!session.query)session.kind='all';
 state.commandIndex=0;state.commandPage=0;state.commandSelectedKey=null;
 for(const key of commandRemoteSources)resetCommandSource(session.sources[key],key,session.query);
 commandRemember(session);renderCommands();
 const generation=session.generation;
 session.timer=setTimeout(()=>{if(commandCurrent(session)&&generation===session.generation)Promise.all(commandRemoteSources.map(key=>readCommandSource(session,key)));},260);
}
function setCommandKind(kind){
 const session=state.commandSession;if(!session||!commandCurrent(session)||!Object.hasOwn(commandKinds,kind))return;
 session.kind=session.query?kind:'all';session.resumeKey=null;session.followFirst=true;session.revealSelection=true;
 state.commandPage=0;state.commandIndex=0;state.commandSelectedKey=null;
 renderCommands();$('#command-results').scrollTop=0;
}
function clearCommandQuery(){
 if(!state.commandSession||!commandCurrent(state.commandSession))return;
 $('#command-input').value='';$('#command-input').focus({preventScroll:true});scheduleCommandSearch();
}
function openLibraryAsset(ref,tab,bodyQuery){
 state.libraryTab=tab;state.libraryQuery='';state.librarySearch='';state.libraryStatus='';
 state.commandAssetTarget={ref,tab,bodyQuery,scope:commandScope(),route:state.routeVersion+1};
 prepareLibraryNavigation();navigate('library');
}
function focusCommandAsset(){
 const intent=state.commandAssetTarget;
 if(!intent||state.routeVersion<intent.route)return;
 if(!commandScopeMatches(intent.scope)||state.routeVersion!==intent.route||state.view!=='library'||intent.tab!==state.libraryTab||state.libraryQuery){
  state.commandAssetTarget=null;return;
 }
 const read=currentLibraryRead();
 if(!read||read.pending||read.route!==intent.route)return;
 state.commandAssetTarget=null;
 if(read.error||$('dialog[open]'))return;
 const card=document.getElementById('library-asset-'+intent.ref);
 if(!card){toast('当前目录中找不到这份资料，请重新搜索。');return;}
 const body=card.querySelector('.asset-reading-body'),node=body?.firstChild;
 const match=intent.bodyQuery&&node?.nodeType===Node.TEXT_NODE&&taskSearchOffsets(node.data,intent.bodyQuery,1).hits[0];
 if(!match){card.scrollIntoView({block:'center',behavior:'instant'});card.focus({preventScroll:true});return;}
 // Use a native selection. The reader can copy it and keeps the same text node
 // and offsets when a background refresh restores the reading position.
 body.closest('details').open=true;
 body.scrollIntoView({block:'center',behavior:'instant'});body.focus({preventScroll:true});
 const range=document.createRange();
 range.setStart(node,match.start);range.setEnd(node,match.end);
 const selection=document.getSelection();selection.removeAllRanges();selection.addRange(range);
 const rect=range.getClientRects()[0];
 if(rect)body.scrollTop+=rect.top-body.getBoundingClientRect().top-body.clientHeight/3;
}
function openCommandWorkflow(identity){if(typeof resetFlowDirectory==='function')resetFlowDirectory();state.flowSection='definitions';state.commandFlowTarget={id:identity,scope:commandScope()};state.flows=null;navigate('workflows');}
function focusCommandWorkflow(){
 const target=state.commandFlowTarget;if(!target)return;
 if(!commandScopeMatches(target.scope)){state.commandFlowTarget=null;return;}
 if(state.view!=='workflows'||state.selected||!state.flows)return;
 const card=document.getElementById('flow-definition-'+target.id);state.commandFlowTarget=null;
 if(!card){toast('这条流程定义已不可用，可重新搜索或查看当前目录。');return;}
 const details=card.querySelector('.flow-card-details');if(details)details.open=true;
 card.scrollIntoView({block:'center',behavior:'instant'});if(!$$('dialog[open]').length)card.focus({preventScroll:true});
}
function commandHistoryAvailable(session,key){
 const {data}=session.sources[key];
 return !!session.query&&(session.kind==='all'||session.kind===commandSourceKinds[key])&&data?.filtered_total>data?.runs?.length;
}
function openCommandHistory(key){
 const session=state.commandSession;
 if(!session||!commandCurrent(session)||session.query!==$('#command-input').value.trim()||state.composing||!commandHistoryAvailable(session,key))return;
 closeCommandSearch(true);
 if(key==='runs')return openHistoryFromWorkbench('all',session.query);
 const h=flowHistory();
 clearTimeout(h.timer);
 Object.assign(h,{search:session.query,status:'all',cursor:null,stack:[],timer:null,pending:false,data:null,error:''});
 h.request++;state.flowSection='runs';navigate('workflows');
}
function commandMeta(...values){return values.filter(Boolean).join(' · ');}
function commandRunItem(r,query){
 const hit=validRunTextMatch(r.search_match)?r.search_match:null;
 const title=r.title||r.goal||r.run_id,agent=r.agent_name||'',updated=r.updated_at||r.created_at;
 const status=commandMeta(r.archive?.archived&&'已归档',r.favorite?.favorited&&'已收藏',labels[r.status]||r.status);
 const date=updated&&time(updated),sub=commandMeta(status,agent,date,r.run_id);
 return {key:'run:'+r.run_id,group:query?'任务':'最近任务',title,sub,icon:'file',matched:true,
  meta:commandMeta(status,agent),date,identity:r.run_id,hit,
  fields:[['任务目标',title!==r.goal&&r.goal],['变更 ID',r.change_id],['场景',scenario(r.scenario)],['场景 ID',r.scenario]],
  fn:()=>hit?openRunTextMatch(r,query):navigate('runs',r.run_id)};
}
function commandFlowRunItem(r){
 const status=r.display_status||r.status,meta=commandMeta(flowLabels[status]||status,r.workflow_revision&&'v'+r.workflow_revision);
 const date=r.created_at&&time(r.created_at);
 return {key:'flow-run:'+r.id,group:'工作流运行',title:r.name||r.id,sub:commandMeta(meta,date,r.id),icon:'flow',matched:true,
  meta,date,identity:r.id,fields:[['工作流 ID',r.workflow_id],['变更 ID',r.change_id]],
  fn:()=>{state.flowSection='runs';navigate('workflows',r.id);}};
}
function commandResourceItems(query){
 const session=state.commandSession;if(!session||!commandCurrent(session))return [];
 const ready=key=>session.sources[key].data;
 const items=(ready('runs')?.runs||[]).slice(0,query?50:5).map(r=>commandRunItem(r,query));
 if(!query)return items;
 const agents=ready('agents'),flows=ready('flows'),flowRuns=ready('flowRuns'),skills=ready('skills'),hub=ready('library');
 for(const a of agents?.agents||[]){
  items.push({key:'agent:'+a.id,group:'智能体',title:a.name,sub:commandMeta(a.description||a.definition?.identity?.role||'Agent',a.archived?'已归档':'可用',a.id),icon:'agent',fn:()=>navigate('agents',a.id)});
 }
 for(const w of flows?.workflows||[]){
  items.push({key:'flow:'+w.id,group:'工作流定义',title:w.name,sub:commandMeta(w.description,w.archived?'已归档':'v'+w.revision,w.nodes.length+' 个节点',w.id),icon:'flow',fn:()=>openCommandWorkflow(w.id)});
 }
 for(const r of flowRuns?.runs||[])items.push(commandFlowRunItem(r));
 for(const s of skills?.skills||[]){
  items.push({key:'skill:'+s.id,group:'技能',title:s.name,sub:commandMeta(s.metadata?.description,s.archived?'已归档':skillStatus[s.status]||s.status,s.id),status:s.status,icon:'puzzle',fn:()=>{navigate('skills');openSkillEditor(s.id,'view');}});
 }
 if(hub){
  const groups=[['knowledge',hub.knowledge||[],'知识'],['memory',hub.memory?.preferences||[],'私有偏好'],['memory',hub.memory?.notes||[],'工作记忆'],['experience',hub.experience||[],'经验'],['capabilities',hub.capability_methods||[],'能力方法'],['ontology',hub.ontologies||[],'业务本体']];
  for(const [tab,assets,label] of groups)for(const a of assets){
   const sub=commandMeta(assetStatuses[a.status]||a.status,assetVersionLabel(a),a.ref);
   const body=tab==='ontology'?a.content?.description:a.content?.text||a.content?.lesson;
   items.push({key:'asset:'+a.ref,group:label,title:a.title,sub,
    fields:[['正文',body]],icon:tab==='ontology'?'box':'book',matched:true,
    fn:()=>openLibraryAsset(a.ref,tab,body&&!commandMatch(a.title,query)&&!commandMatch(sub,query)?query:'')});
  }
 }
 const needle=query.toLowerCase();
 return items.filter(item=>item.matched||[item.title,item.sub,item.group,item.status].join(' ').toLowerCase().includes(needle));
}
function commandActions(){
 return [
  {key:'new',title:'新建任务',icon:'plus',sub:'使用已保存的智能体创建任务',fn:opener=>startTaskFromCommand(opener)},
  {key:'reply-inbox',title:'回复收件箱',icon:'inbox',sub:'按待阅、已阅或标记状态查找，连续读全文、加书签或按页标为已阅',fn:opener=>openReplyInbox(opener)},
  {key:'marked-replies',title:'已标记回复',icon:'bookmark',sub:'查找当前工作空间的回复书签，跨任务整理导出 Markdown',fn:opener=>openReplyLibrary(opener)},
  {key:'reply-lists',title:'回复清单',icon:'bookmark',sub:'找回回复、还原历史版本或按清单顺序导出',fn:opener=>openReplyLibrary(opener,null,true)},
  {key:'message-drafts',title:'消息草稿',icon:'pencil',sub:'查找本机未发送的追问、待核对的发送记录和排队修改',fn:opener=>openDraftInbox(opener)},
  {key:'task-shelf',title:'任务暂存箱',icon:'file',sub:'查看暂存的任务设置草稿，取回后继续编辑',fn:opener=>taskShelf.open(opener)},
  {key:'task-reminders',title:'跟进提醒',icon:'clock',sub:'查看到期任务、设置备注、批量改期或完成、导出日历 .ics',fn:opener=>taskReminders.open(opener)},
  ...Object.entries(pageNames).map(([view,title])=>({key:'nav:'+view,title,icon:({workbench:'grid',runs:'list',agents:'agent',workflows:'flow',skills:'puzzle',library:'book',daily:'clock',evaluations:'shield',workspaces:'workspace',registry:'box',domains:'box',runtimes:'bolt'})[view],fn:()=>navigate(view)})),
  {key:'typography',title:'字体与阅读',icon:'sliders',sub:'调整界面、正文和代码字体，放大字号',fn:()=>$('#typography-button').click()},
  {key:'help',title:'使用指南',icon:'help',fn:opener=>openHelp(opener)}
 ].map(item=>({...item,key:'command:'+item.key,group:'命令',sub:item.sub||'导航与帮助'}));
}
// Limit the context before a match so it stays visible even at enlarged text.
// Server excerpts keep the original matched characters (Unicode case can expand).
function commandExcerpt(before,match,after){
 const left=Array.from(before.slice(-32)),right=Array.from(after.slice(0,104));
 const start=(left.length>12?'…':'')+left.slice(-12).join('');
 const end=right.slice(0,48).join('')+(right.length>48?'…':'');
 return {html:esc(start)+'<mark>'+esc(match)+'</mark>'+esc(end),text:start+match+end};
}
function commandMatch(value,query){
 if(!query||!value)return '';
 const hit=taskSearchOffsets(value,query,1).hits[0];
 return hit?commandExcerpt(value.slice(0,hit.start),value.slice(hit.start,hit.end),value.slice(hit.end)):'';
}
function commandOption(item,index,query){
 const isSelected=index===state.commandIndex;
 const titleMatch=commandMatch(item.title,query);
 let secondary=item.sub,detail='',fullDetail='';
 if(item.identity){
  const idMatch=commandMatch(item.identity,query);
  const shortId=item.identity.length>12?'…'+item.identity.slice(-8):item.identity;
  secondary=commandMeta(item.meta,item.date,idMatch?item.identity:shortId);
 }
 const subMatch=commandMatch(secondary,query);
 if(item.hit){
  const {before,match,after}=item.hit,label=runTextMatchLabel(item.hit);
  detail=esc(label)+'　'+commandExcerpt(before,match,after).html;
  fullDetail=runTextMatchSummary(item.hit);
 }else if(!titleMatch&&!subMatch&&query){
  for(const [label,value] of item.fields||[]){
   const excerpt=commandMatch(value,query);
   if(!excerpt)continue;
   detail=esc(label)+'　'+excerpt.html;fullDetail=label+' · '+excerpt.text;break;
  }
 }
 const full=[item.title,fullDetail,item.sub].filter(Boolean).join('\n');
 const compact=!query&&item.key.startsWith('command:nav:');
 return `<button type="button" class="command-option${isSelected?' selected':''}" role="option" tabindex="-1" aria-selected="${isSelected}" id="cmd-${index}" data-command="${index}" aria-label="${esc(item.group+'，'+full)}">
  ${icon(item.icon)}<span class="command-option-copy" title="${esc(full)}">
   <strong class="command-option-title">${titleMatch?.html||esc(item.title)}</strong>
   ${detail?`<small class="command-match-context">${detail}</small>`:''}
   ${compact?'':`<small class="command-option-meta">${subMatch?.html||esc(secondary)}</small>`}
  </span></button>`;
}
function renderCommandStatus(session,count){
 const {query,kind,sources}=session;
 const relevant=Object.keys(commandSources).filter(key=>kind==='all'||commandSourceKinds[key]===kind);
 const pending=relevant.filter(key=>sources[key].pending),failed=relevant.filter(key=>sources[key].error);
 const limited=relevant.includes('runs')&&sources.runs.limited;
 const status=query?[commandKinds[kind],'已加载 '+count+' 条匹配']:[];
 if(pending.length)status.push('正在读取'+pending.map(key=>commandSources[key]).join('、'));
 if(failed.length)status.push('部分结果读取失败');
 if(limited)status.push('搜索任务请将关键词缩短到 200 个字符以内');
 const summary=$('#command-summary'),text=status.join(' · ');
 if(summary.textContent!==text)summary.textContent=text;
 $('#command-scope-note').hidden=!!query||!!status.length;
 const errors=$('#command-errors'),markup=relevant.filter(key=>sources[key].error||sources[key].retrying).map(key=>{
  const source=sources[key];
  return `<div class="command-read-error"><p ${source.error?'role="alert"':''}><strong>${esc(commandSources[key])}</strong> · ${esc(source.error||'正在重新读取…')}</p><button type="button" class="button secondary" id="command-retry-${key}" data-command-retry="${key}" aria-disabled="${source.pending}" aria-busy="${source.pending}">${source.pending?'正在读取…':'重试'+esc(commandSources[key])}</button></div>`;
 }).join('');
 if(errors.innerHTML!==markup)errors.innerHTML=markup;
 for(const [key,id,label] of [['runs','command-all-runs','任务'],['flowRuns','command-all-flows','流程运行']]){
  const button=document.getElementById(id);
  button.hidden=!commandHistoryAvailable(session,key);
  if(!button.hidden)button.textContent='查看全部 '+sources[key].data.filtered_total+' 条'+label;
 }
 $('#command-results').setAttribute('aria-busy',String(pending.length>0));
 $('#command-empty-title').textContent=pending.length?'正在查找匹配结果':failed.length?'搜索尚未完成':limited?'关键词过长':kind==='all'?'没有找到匹配结果':'没有匹配的'+commandKinds[kind];
 $('#command-empty-help').textContent=pending.length?'可以继续输入或切换类型，结果会自动更新。':failed.length?'部分资源暂时无法读取，请重试上方的失败项目。':limited?'任务搜索最多支持 200 个字符，请缩短关键词后再试。':kind!=='all'?'试试其他类型，或查看全部匹配结果。':'试试名称、标识，或缩短关键词。';
}
function revealCommandSelection(){
 const session=state.commandSession,option=$('#cmd-'+state.commandIndex);
 if(!session?.revealSelection||!option)return;
 const list=$('#command-results'),box=list.getBoundingClientRect(),rect=option.getBoundingClientRect();
 if(state.commandIndex===0&&list.firstElementChild.offsetHeight+rect.height<=list.clientHeight-16)list.scrollTop=0;
 else if(rect.top<box.top||rect.height>list.clientHeight)list.scrollTop+=rect.top-box.top-8;
 else if(rect.bottom>box.bottom)list.scrollTop+=rect.bottom-box.bottom+8;
}
function renderCommands(){
 const session=state.commandSession;if(!session)return;
 if(!commandCurrent(session)){if($('#command-dialog').open)closeCommandSearch();return;}
 const query=$('#command-input').value.trim();
 // A composition or programmatic input change must never activate old results.
 if(query!==session.query){state.commandItems=[];$('#command-results').innerHTML='';$('#command-input').removeAttribute('aria-activedescendant');return;}
 const actions=commandActions().filter(i=>(i.title+' '+i.sub+' '+i.group).toLowerCase().includes(query.toLowerCase()));
 const resources=commandResourceItems(query);
 const matches=query?[...resources,...actions]:[actions[0],...resources,...actions.slice(1)];
 const all=matches.filter(item=>session.kind==='all'||commandItemKind(item)===session.kind),size=query?12:20;
 const list=$('#command-results'),focus=document.activeElement?.id;
 const reading=session.revealSelection?null:commandReadingAnchor(list);
 if(session.resumeKey&&all.some(item=>item.key===session.resumeKey)){
  state.commandSelectedKey=session.resumeKey;session.resumeKey=null;session.followFirst=false;
 }
 if(session.followFirst){state.commandSelectedKey=null;state.commandPage=0;}
 const selected=all.findIndex(item=>item.key===state.commandSelectedKey);
 if(selected>=0)state.commandPage=Math.floor(selected/size);
 state.commandPage=Math.min(state.commandPage||0,Math.max(0,Math.ceil(all.length/size)-1));
 session.total=all.length;session.size=size;
 state.commandItems=all.slice(state.commandPage*size,(state.commandPage+1)*size);
 state.commandIndex=Math.max(0,state.commandItems.findIndex(item=>item.key===state.commandSelectedKey));
 state.commandSelectedKey=state.commandItems[state.commandIndex]?.key||null;
 $('#command-clear').hidden=!$('#command-input').value;
 $('#command-filters').hidden=!query;
 for(const button of $$('#command-filters [data-command-kind]')){
  const kind=button.dataset.commandKind,count=kind==='all'?matches.length:matches.filter(item=>commandItemKind(item)===kind).length;
  button.setAttribute('aria-pressed',String(kind===session.kind));button.setAttribute('aria-label',commandKinds[kind]+'，'+count+' 条已读匹配');button.querySelector('small').textContent=count;
 }
 renderCommandStatus(session,all.length);
 let previousGroup='';
 list.innerHTML=state.commandItems.map((item,index)=>{
  const heading=item.group!==previousGroup?`<div class="command-group-label" role="presentation">${esc(item.group)}</div>`:'';
  previousGroup=item.group;
  return heading+commandOption(item,index,query);
 }).join('');
 list.hidden=!state.commandItems.length;
 $('#command-empty').hidden=!!state.commandItems.length;
 $('#command-reset-kind').hidden=session.kind==='all';$('#command-empty-clear').hidden=!query;
 $('#command-guide').hidden=!!all.length||list.getAttribute('aria-busy')==='true'||!['all','commands'].includes(session.kind)||!query||query.length>160||
  typeof helpMatches!=='function'||!helpMatches(query).length;
 updateCommandInput();
 $('#command-page').textContent=all.length?(state.commandPage*size+1)+'–'+Math.min((state.commandPage+1)*size,all.length)+' / '+all.length:'';
 $('#command-prev').disabled=state.commandPage===0;$('#command-next').disabled=(state.commandPage+1)*size>=all.length;
 $('#command-pagination').hidden=all.length<=size;
 if(focus?.startsWith('command-retry-')){
  const retry=document.getElementById(focus);
  (retry||$('#command-input')).focus({preventScroll:true});
  retry?.scrollIntoView({block:'nearest',behavior:'instant'});
 }
 if(['command-reset-kind','command-empty-clear','command-all-runs','command-all-flows'].includes(focus)&&!document.getElementById(focus).getClientRects().length)$('#command-input').focus({preventScroll:true});
 if(reading){
  const index=state.commandItems.findIndex(item=>item.key===reading.key);
  if(index>=0)list.scrollTop+=$('#cmd-'+index).getBoundingClientRect().top-list.getBoundingClientRect().top-reading.offset;
 }
 commandRemember(session);revealCommandSelection();
}
function commandReadingAnchor(list){
 const box=list.getBoundingClientRect();
 for(const option of list.querySelectorAll('[data-command]')){
  const rect=option.getBoundingClientRect();
  if(rect.bottom>box.top)return {key:state.commandItems[option.dataset.command].key,offset:rect.top-box.top};
 }
}
function updateCommandInput(){
 const input=$('#command-input');
 if(state.commandItems.length)input.setAttribute('aria-activedescendant','cmd-'+state.commandIndex);
 else input.removeAttribute('aria-activedescendant');
}
function moveCommandSelection(delta){
 const session=state.commandSession;
 if(!session||!state.commandItems?.length)return;
 const position=(state.commandPage*session.size+state.commandIndex+delta+session.total)%session.total;
 const page=Math.floor(position/session.size),index=position%session.size;
 if(page!==state.commandPage)return changeCommandPage(page-state.commandPage,index);
 session.resumeKey=null;session.followFirst=false;session.revealSelection=true;
 const previous=$('#cmd-'+state.commandIndex),next=$('#cmd-'+index);
 previous.classList.remove('selected');previous.setAttribute('aria-selected','false');
 next.classList.add('selected');next.setAttribute('aria-selected','true');
 state.commandIndex=index;state.commandSelectedKey=state.commandItems[index].key;
 updateCommandInput();commandRemember(session);revealCommandSelection();
}
function changeCommandPage(delta,index=0){
 const session=state.commandSession;
 if(!session||!commandCurrent(session))return;
 session.resumeKey=null;session.followFirst=false;session.revealSelection=true;
 state.commandPage=Math.max(0,state.commandPage+delta);state.commandSelectedKey=null;
 $('#command-input').focus({preventScroll:true});
 renderCommands();
 if(index)moveCommandSelection(index);
}
function runCommand(n){
 const session=state.commandSession;if(!session||!commandCurrent(session)||session.query!==$('#command-input').value.trim()||state.composing)return;
 const item=state.commandItems[n];if(item){session.resumeKey=null;state.commandSelectedKey=item.key;closeCommandSearch(true);item.fn(session.opener);}
}
$('#command-all-runs').addEventListener('click',()=>openCommandHistory('runs'));
$('#command-all-flows').addEventListener('click',()=>openCommandHistory('flowRuns'));
$('#command-errors').addEventListener('click',event=>{const button=event.target.closest('[data-command-retry]');if(button)retryCommandSource(button.dataset.commandRetry);});
$('#command-filters').addEventListener('click',event=>{const button=event.target.closest('[data-command-kind]');if(button)setCommandKind(button.dataset.commandKind);});
$('#command-clear').addEventListener('click',clearCommandQuery);
$('#command-empty-clear').addEventListener('click',clearCommandQuery);
$('#command-guide').addEventListener('click',()=>{
 const session=state.commandSession;
 if(!session||!commandCurrent(session)||state.composing||session.query!==$('#command-input').value.trim())return;
 closeCommandSearch(true);openHelp(session.opener,session.query);
});
$('#command-reset-kind').addEventListener('click',()=>{setCommandKind('all');$('#command-input').focus({preventScroll:true});});
$('#command-prev').addEventListener('click',()=>changeCommandPage(-1));$('#command-next').addEventListener('click',()=>changeCommandPage(1));
$('#command-dialog').addEventListener('close',()=>{if(!$('#command-dialog').open)closeCommandSearch();});
window.addEventListener('hashchange',()=>{if(state.commandSession&&!commandCurrent(state.commandSession))closeCommandSearch(true);if(state.commandFlowTarget&&location.hash!=='#/workflows')state.commandFlowTarget=null;});
// Manual reading takes precedence over late source arrivals. Arrow navigation
// or reopening the palette explicitly resumes following the selected result.
for(const type of ['wheel','pointerdown','touchstart'])$('#command-results').addEventListener(type,()=>{
 const session=state.commandSession;
 if(session){session.resumeKey=null;session.followFirst=false;session.revealSelection=false;}
},{passive:true});
new ResizeObserver(revealCommandSelection).observe($('#command-results'));
