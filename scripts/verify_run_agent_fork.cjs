'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('run-agent-fork',async({page,at,editor,check,settle,sizes,capture,active})=>{
 const get=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
 const post=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
 const {definition}=await get('/api/agent-definition-default?domain=general-assistant@1.0.0');
 const domain=await post('/api/agent-domains',{name:'合同整理',description:'分类保存来件。',work_method:'整理附件。'});
 const prompt='请将来件按原始顺序编号。\n\n保留字面值 <b data-test-fork>待定</b>。📋\n最后检查有无重号。';
 const suffix=' · v1 指令',prefix='归档'.repeat(35)+'组';
 const original=await post('/api/agents',{name:prefix+'📃原始',description:'仅用于历史任务',runtime:'mock',model:'',
  options:{},prompt,definition,processing_domain_id:domain.id,processing_domain_revision:domain.revision,
  skills:[{name:'原有方法',instructions:'本次不带入',enabled:false}],
  mcp_servers:[{name:'private',transport:'stdio',command:'never-run',url:'',args:[],env_vars:['PRIVATE_KEY'],
    bearer_env:'',tools:[],enabled:false}],revision:0});
 const profile='/api/agents/'+original.id;
 const job=await post('/api/tasks',{goal:'记录本周来件。',agent_id:original.id,agent_revision:1,request_id:randomUUID(),clear_draft:false});
 const root=job.run.run_id,task='/api/tasks/'+root;
 const entry=at('#task-agent-comparison'),toggle=at('#task-properties-toggle'),dialog=at('#instruction-history-dialog'),
  fork=at('#instruction-fork'),form=at('#agent-dialog'),resume=at('#agent-draft-resume');
 const thread=async()=>{
  await page.evaluate(root=>navigate('runs',root),root);
  await page.waitForFunction(root=>!state.busy&&state.detail?.conversation?.id===root&&
   state.detail.conversation.turns[0].status==='SUCCEEDED'&&!state.detail.conversation.active,root);
  await settle();
  if(!await entry.isVisible())await toggle.click();
  await entry.waitFor();
 };
 await sizes(1440,'light','100%',900);await thread();
 const before=await get(task);
 await post(profile+'/archive',{revision:1,archived:true});
 const archived=await get(profile);
 check('准备已归档智能体，原配置包含独立领域、内置方法与停用的外部工具',
   archived.revision===2&&archived.archived&&archived.processing_domain.id===domain.id&&
   archived.skills.length===1&&archived.mcp_servers.length===1);
 const text='这条追问还要再核对。';
 await editor.fill(text);await page.waitForFunction(()=>readChatDraft().sharedSaved);
 const writes=[];
 page.on('request',req=>{
  const path=new URL(req.url()).pathname;
  if(req.method()==='POST'&&(/^\/api\/agents(?:\/|$)/.test(path)||path==='/api/tasks'||path===task+'/messages'))
   writes.push({path,data:req.postDataJSON()});
 });
 const ready=async()=>{
  await form.waitFor();await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);await settle();
 };
 const clean=p=>p.revision===0&&p.runtime==='mock'&&p.processing_domain_id===''&&p.prompt===prompt&&
   !p.skills.length&&!p.skill_bindings.length&&!p.mcp_servers.length&&p.definition.domain_pack_ref==='general-assistant@1.0.0';
 const start=async button=>{
  await button.press('Enter');await fork.waitFor();
  await fork.press('Enter');await ready();
 };
 await entry.press('Enter');await fork.waitFor();
 check('归档后显示执行时指令与目录归档标志，提示新建默认模拟运行',
   (await at('#instruction-config').innerText()).includes('已归档')&&
   (await at('#instruction-note').innerText()).includes('模拟运行')&&await at('#instruction-use').isHidden());
 await fork.press('Enter');await ready();
 const initial=await page.evaluate(()=>agentSavePayload(false));
 check('从执行记录新建会选中建议名称，长名称按输入框长度截断并保留完整字符',
   initial.name===prefix+suffix&&await active()==='agent-name'&&
   await at('#agent-name').evaluate(el=>el.value.length<=el.maxLength&&el.selectionStart===0&&el.selectionEnd===el.value.length));
 check('空白新建表单只带入当时的工作指令与建议名称，原领域、工具、技能和用途均未带入',
   clean(initial)&&initial.description===''&&await at('#agent-form').getAttribute('data-id')===''&&
   await page.evaluate(()=>state.agentDirty)&&await dialog.isHidden()&&!writes.length&&!await at('[data-test-fork]').count());
 await capture('run-agent-new');
 await page.keyboard.press('Escape');await at('#confirm-submit').click();await form.waitFor({state:'hidden'});await settle();
 check('放弃新建后回到原任务按钮，保留未发送的追问，未写入目录',
   await active()==='task-agent-comparison'&&await editor.inputValue()===text&&!writes.length&&
   !await page.evaluate(()=>!!readAgentDraft()));
 const inspect=at('#chat-turn-1 .chat-answer-actions [data-chat-inspect-run]');
 await inspect.click();await start(at('#run-inspector-agent-comparison'));
 await page.keyboard.press('Escape');await at('#confirm-submit').click();await form.waitFor({state:'hidden'});await settle();
 check('从完整记录放弃新建后，焦点留在该轮核对按钮',
   await at('#task-chat-run-dialog').isVisible()&&await active()==='run-inspector-agent-comparison'&&!writes.length);
 await page.keyboard.press('Escape');await at('#task-chat-run-dialog').waitFor({state:'hidden'});
 await start(entry);await at('#agent-keep-draft').click();await resume.waitFor();
 const draft=await page.evaluate(()=>readAgentDraft());
 check('保留为新建草稿，未使用原智能体编号，尚未提交创建请求',
   !draft.identity&&draft.fields.prompt===prompt&&draft.fields.name===initial.name&&!writes.length);
 await thread();await entry.click();await at('#instruction-before-text').waitFor();await settle();
 check('已有草稿时仍可核对，隐藏新建入口并说明原因，未覆盖草稿',
   await fork.isHidden()&&(await at('#instruction-note').innerText()).includes('草稿')&&
   same(draft,await page.evaluate(()=>readAgentDraft()))&&!writes.length);
 await at('#instruction-close').click();await page.evaluate(()=>navigate('agents'));await resume.click();await ready();
 const name='来件编号助手';
 await at('#agent-name').fill(name);await at('#agent-config-tab-runtime').click();await settle();
 check('恢复草稿后工作指令逐字一致，编辑名称未影响默认模拟模式',
  await at('#agent-prompt').inputValue()===prompt&&clean(await page.evaluate(()=>agentSavePayload(false)))&&!writes.length);
 await capture('run-agent-restored');
 await at('#agent-config-tab-advanced').click();await settle();
 const [response]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&
   new URL(r.url()).pathname==='/api/agents'),at('#agent-save').click()]);
 const saved=await response.json();
 await form.waitFor({state:'hidden'});await settle();
 check('明确保存后仅创建一个独立的 v1，原智能体仍按归档版本保留',
   response.ok()&&writes.length===1&&clean(writes[0].data)&&saved.id!==original.id&&saved.name===name&&
   saved.revision===1&&saved.prompt===prompt&&saved.runtime==='mock'&&!saved.processing_domain&&
   !saved.skills.length&&!saved.mcp_servers.length&&same(archived,await get(profile)));
 const after=await get(task);
 check('旧任务执行快照和轮次原样保留，新建草稿已清理',
   same(before.run.snapshot,after.run.snapshot)&&same(before.conversation.turns,after.conversation.turns)&&
   !await page.evaluate(()=>!!readAgentDraft()));
});
