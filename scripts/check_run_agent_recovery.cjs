/* Interrupt editor initialization and lose a committed create response.
   Resume after reload, then resolve via the receipt with no second POST. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('run-agent-recovery',async({page,at,first,check,settle,sizes,capture})=>{
 const read=url=>page.evaluate(url=>api(url),url);
 const task='/api/tasks/'+first;
 const snapshot=(await read(task)).run.snapshot;
 const old=snapshot.agent_profile,profile='/api/agents/'+old.id;
 const current=await page.evaluate(({profile,old})=>api(profile,{
  name:old.name,description:old.description,runtime:old.runtime,model:old.model,options:old.options,
  definition:old.definition,skills:[],mcp_servers:[],revision:old.revision,
  prompt:'先核对项目背景和交付资料，再按负责人列出待确认事项。'
 }),{profile,old});
 const writes=[],lookups=[];
 page.on('request',req=>{
  const path=new URL(req.url()).pathname;
  if(req.method()==='POST'&&/^\/api\/(?:tasks|agents)(?:\/|$)/.test(path))writes.push({path,body:req.postDataJSON()});
  if(req.method()==='GET'&&path.startsWith('/api/agents/save-requests/'))lookups.push(path);
 });
 const entry=at('#task-agent-comparison'),editor=at('#agent-dialog'),resume=at('#agent-draft-resume');
 await sizes(1440,'light','100%',900);
 if(!await entry.isVisible())await at('#task-properties-toggle').click();
 await entry.click();await at('#instruction-fork').waitFor();
 check('核对首轮执行时的 v1 与同一智能体的 v2',
   old.revision===1&&current.revision===2&&await at('#instruction-before-text').textContent()===old.prompt&&
   await at('#instruction-after-text').textContent()===current.prompt&&old.prompt!==current.prompt);
 await page.route('**/api/agent-definition-default?*',r=>r.fulfill({status:503,json:{error:'通用助手配置暂时不可用'}}),{times:1});
 await at('#instruction-fork').click();await at('[data-agent-opening-retry]').waitFor();
 check('新建所需的默认配置读取失败时可重试，未打开空表单或自动创建',
   await editor.isHidden()&&!writes.length&&await page.evaluate(()=>!readAgentDraft()));
 await at('[data-agent-opening-retry]').click();await editor.waitFor();
 await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);await settle();
 check('重试后保留当时的指令和建议名称，默认模拟运行',
   await at('#agent-prompt').inputValue()===old.prompt&&await at('#agent-runtime').inputValue()==='mock'&&
   await at('#agent-name').inputValue()===old.name+' · v1 指令'&&!writes.length);
 await capture('suggested');
 const name='交付资料核对助手';
 await at('#agent-name').fill(name);
 await at('#agent-config-tab-runtime').click();await settle();await capture('instructions');
 await at('#agent-config-tab-advanced').click();
 let committed;
 await page.route('**/api/agents',async route=>{
  if(route.request().method()!=='POST')return route.continue();
  const response=await route.fetch();
  if(!response.ok())return route.fulfill({response});
  committed=await response.json();
  await route.abort('connectionreset');
 });
 await at('#agent-save').click();await at('[data-agent-save-review]').waitFor();
 await page.waitForFunction(()=>!state.agentSaving&&!!readAgentDraft()?.requestId);
 const attempt=await page.evaluate(()=>readAgentDraft());
 check('服务端创建成功但浏览器未收到响应，保留本次请求编号和输入',
   writes.length===1&&writes[0].path==='/api/agents'&&writes[0].body.revision===0&&
   committed.id!==old.id&&committed.revision===1&&attempt.requestId===writes[0].body.request_id&&
   attempt.fields.name===name&&attempt.fields.prompt===old.prompt&&!attempt.identity);
 await at('#agent-keep-draft').click();await resume.waitFor();
 await page.reload();await resume.click();await at('[data-agent-save-review]').waitFor();
 check('重新加载后继续核对原保存，没有自动重发',
   writes.length===1&&await at('#agent-prompt').inputValue()===old.prompt&&
   await page.evaluate(()=>state.agentSaveAttempt.requestId)===attempt.requestId);
 await at('[data-agent-save-review]').click();await at('[data-agent-save-use]').waitFor();await settle();
 check('按原编号找回同一份 v1 保存回执，重试按钮已收起',
   same(lookups,['/api/agents/save-requests/'+attempt.requestId])&&
   await page.evaluate(()=>state.agentSaveRecovery.latest.id)===committed.id&&
   await at('[data-agent-save-retry]').isHidden()&&writes.length===1);
 await capture('receipt');
 await at('[data-agent-save-use]').click();await editor.waitFor({state:'hidden'});
 await page.waitForFunction(id=>state.view==='agents'&&state.selected===id&&!state.busy,committed.id);
 const saved=await read('/api/agents/'+committed.id);
 check('选择已保存配置后清除恢复副本，只有一个独立的新智能体',
   saved.revision===1&&saved.prompt===old.prompt&&saved.runtime==='mock'&&saved.name===name&&
   writes.length===1&&!await page.evaluate(()=>!!readAgentDraft()));
 check('原智能体仍是 v2，旧任务执行快照不变',same(await read(profile),current)&&same((await read(task)).run.snapshot,snapshot));
});
