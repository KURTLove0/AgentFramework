/* Only the agent revision changes after a dropped task receipt. Neither
 * the original run nor the later choice should disappear upon recovery. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');
const {isDeepStrictEqual:same}=require('node:util');
verifyQueuedMessages('task-agent-pending',async({page,at,check,capture,settle})=>{
 const text='核对本月发货记录。';
 const {id,existing}=await page.evaluate(async()=>{
  const id=state.detail.run.snapshot.agent_profile.id;
  const existing=await api('/api/task-draft',{revision:0,draft:{goal:'另一项设置',agent_id:id,agent_revision:1}});
  navigate('workbench');return {id,existing};
 });
 const requests=[],lookups=[];
 page.on('request',r=>{
  const url=new URL(r.url()).pathname;
  if(r.method()==='POST'&&url==='/api/tasks')requests.push(r.postDataJSON());
  if(url.startsWith('/api/task-submissions/'))lookups.push([r.method(),url]);
 });
 const agent=at('#task-agent'),goal=at('#task-goal'),start=at('#task-start');
 const saved=()=>page.evaluate(()=>api('/api/task-draft'));
 const read=()=>page.evaluate(()=>readTaskSubmission());
 const open=async()=>{
  await page.reload();await at('#workbench-review-task').click();await at('#task-submission-review').waitFor();await settle();
 };
 await at('#workbench-resume-task').waitFor();await at('#workbench-new-task').click();
 await agent.selectOption(id);await goal.fill(text);await at('#task-draft-restore').waitFor();
 let packet;
 await page.route('**/api/tasks',async route=>{
  const response=await route.fetch();packet=await response.json();await route.abort('connectionreset');
 },{times:1});
 await start.click();await at('#task-submission-review').waitFor();
 const initial=await read(),request=initial.payload.request_id;
 check('实际受理 v1 后模拟回执丢失，原编号和版本仍在',
  packet.submission.request_id===request&&packet.run.snapshot.agent_profile.revision===1&&
  initial.editing.agent_revision===1&&same(requests,[initial.payload])&&same(await saved(),existing));
 const upgraded=await page.evaluate(async id=>{
  const url='/api/agents/'+id;
  const {name,description,runtime,model,options,skills,mcp_servers,revision,definition}=await api(url);
  return api(url,{name,description,runtime,model,options,skills,mcp_servers,revision,definition,prompt:'核对发货并列出异常项。'});
 },id);
 await open();
 const info=await at('#task-agent-info').innerText();
 check('配置更新后刷新，原提交仍待核对，v2 未自动选中',
  upgraded.revision===2&&await agent.inputValue()===''&&await start.isDisabled()&&
  ['v1','v2','重新选择'].every(term=>info.includes(term))&&await goal.inputValue()===text&&!lookups.length);
 await capture('pending-version');
 await agent.selectOption(id);await settle();
 const later=await read();
 check('只重选 v2 时，原 v1 提交、目标与智能体编号均不变',
  same(later.payload,initial.payload)&&same(later.editing,{...initial.editing,agent_revision:2})&&
  await start.isDisabled()&&requests.length===1);
 await open();
 check('再次恢复保留待核对任务及其后选择的 v2',
  await agent.inputValue()===id&&(await at('#task-agent-info').innerText()).includes('v2')&&
  (await read()).payload.request_id===request&&await start.isDisabled());
 await at('#task-submission-review').click();await at('#task-submission-open').waitFor();
 check('按原编号只读核对，明确提示将保留版本差异',
  same(lookups,[['GET','/api/task-submissions/'+request]])&&requests.length===1&&
  (await at('#task-submission-status').innerText()).includes('当前标签页'));
 await capture('accepted-original-version');
 await at('#task-submission-open').click();
 await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id,packet.run.run_id);
 check('原任务仍采用受理的 v1 指令，未发送第二个任务',requests.length===1&&
  await page.evaluate(()=>state.detail.run.snapshot.agent_profile.revision===1&&!readTaskSubmission()));
 await page.evaluate(()=>navigate('workbench'));await at('#workbench-restore-task-local').click();await goal.waitFor();await settle();
 check('原文相同、编号相同，仍可单独找回之后选择的 v2，原草稿保持不变',
  await agent.inputValue()===id&&await goal.inputValue()===text&&same(await saved(),existing)&&
  await page.evaluate(()=>selectedTaskAgent().revision===2&&!taskJourney.ownsDraft)&&requests.length===1);
 await capture('recovered-later-version');
}).catch(error=>{console.error(error);process.exitCode=1;});
