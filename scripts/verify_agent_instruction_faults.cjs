/* Isolated mock workspace. Reading a pinned instruction never accepts a newer
   agent, submits a task or replaces an existing configuration draft. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('instruction-faults',async({page,at,check,capture,sizes,active,settle})=>{
  const id=await page.evaluate(()=>state.detail.run.snapshot.agent_profile.id);
  const url='/api/agents/'+id,history=url+'/instruction-history',draft='/api/task-draft';
  const read=path=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
  const post=(path,body)=>page.evaluate(({path,body})=>api(path,body),{path,body});
  const v1=await read(url),{name,description,runtime,model,options,skills,mcp_servers,definition}=v1;
  const write=(revision,prompt)=>post(url,{name,description,runtime,model,options,skills,mcp_servers,definition,revision,prompt});
  const dialog=at('#instruction-history-dialog'),entry=at('#agent-instruction-history');
  const before=at('#instruction-before-text'),after=at('#instruction-after-text'),use=at('#instruction-use');
  const retry=at('#instruction-retry'),more=at('#instruction-more'),rows=dialog.locator('[data-instruction-revision]');
  const version=n=>at('[data-instruction-revision="'+n+'"]');
  const compare=at('#task-instruction-history'),goal=at('#task-goal'),title='按原要求核对交付进度，保留来源。';
  const requests=[],writes=[];
  page.on('request',req=>{
    const u=new URL(req.url());
    if(u.pathname===history)requests.push(u.search);
    if(req.method()==='POST'&&[url,draft,'/api/tasks',url+'/archive'].includes(u.pathname))writes.push(u.pathname);
  });
  const close=async()=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();};
  const open=async revision=>{await entry.click();await version(revision).waitFor();await settle();};
  const showAgent=async()=>{
    await page.evaluate(id=>navigate('agents',id),id);
    await at('#agent-detail-tab-instructions').click();
    await entry.waitFor();await settle();
  };
  await sizes(1280,'dark','100%');
  await page.evaluate(()=>navigate('workbench'));
  await at('#workbench-new-task').click();
  await goal.waitFor();
  await at('#task-agent-picker').press('Enter');
  await at('#task-agent-options [role=option]').filter({hasText:name}).click();
  await goal.fill(title);
  await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&!taskHasChanges());
  const initial=await read(draft);
  check('版本相同时任务表单无需对比',initial.draft.agent_revision===1&&await compare.isHidden());
  const large='跟进要点\n'+'甲'.repeat(7995);
  for(let n=1;n<=12;n++)await write(n,n===1?large:'第 '+(n+1)+' 版\n请核对交付计划、交付时间与负责人。');
  const current=await read(url),count=writes.length;
  await page.reload();await at('#workbench-resume-task').click();await compare.waitFor();await settle();
  const unchanged=async()=>await goal.inputValue()===title&&await at('#task-agent').inputValue()===''&&
    await at('#task-start').isDisabled()&&same(await read(draft),initial)&&writes.length===count&&
    await page.evaluate(()=>['grant','consent','mcp_consent'].every(k=>!document.querySelector('#create-form').elements[k].checked));
  await compare.press('Enter');await after.waitFor();await settle();
  check('恢复任务直接读取跨页的 v1，与当前 v13 对照且只读',
    requests.at(-1)==='?revision=1'&&await before.textContent()===v1.prompt&&
    await after.textContent()===current.prompt&&!await rows.count()&&await use.isHidden()&&await unchanged());
  await capture('pinned');await close();
  check('Esc 关闭内层窗口，保留任务、审批状态与版本提醒',await active()==='task-instruction-history'&&await unchanged());
  const route='**'+history+'*';
  const respond=transform=>page.route(route,async r=>{
    const response=await r.fetch();
    await r.fulfill({response,json:transform(await response.json())});
  },{times:1});
  await respond(data=>({...data,target:null}));
  await compare.click();await at('#instruction-empty').waitFor();
  check('历史缺失时明确告知 v1 不可用，绝不以附近版本代替',
    (await at('#instruction-empty').innerText()).includes('v1')&&await before.isHidden()&&
    await before.textContent()===''&&await after.textContent()===current.prompt&&await use.isHidden());
  await capture('missing');await close();
  await respond(data=>({...data,target:data.items[0]}));
  await compare.click();await retry.waitFor();
  check('错误目标版本被拦截，不显示错误指令',await before.isHidden()&&await after.isHidden()&&await unchanged());
  await retry.click();await before.waitFor();
  check('重试仍锁定 v1，未接受新配置',await before.textContent()===v1.prompt&&requests.at(-1)==='?revision=1'&&await unchanged());
  await close();await page.reload();await at('#workbench-resume-task').waitFor();await showAgent();
  await open(12);
  check('智能体详情先取最近十个旧版',await rows.count()===10&&await more.isVisible()&&await version(3).isVisible());
  await page.route(route,r=>r.fulfill({status:503,json:{error:'暂时无法读取'}}),{times:1});
  await more.click();await retry.waitFor();
  check('翻页失败保留正在阅读的 v12 和当前 v13',await rows.count()===10&&
    (await before.innerText()).startsWith('第 12 版')&&await after.textContent()===current.prompt);
  await retry.press('Enter');await version(1).waitFor();await settle();
  check('重试按排他游标翻页，焦点落在新加载的 v2，没有重复或截断',
    requests.at(-1)==='?before=3'&&await rows.count()===12&&await more.isHidden()&&
    await active()==='instruction-revision-2'&&await before.textContent()===large&&
    (await at('#instruction-position').innerText()).includes('整段'));
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText:async text=>{window.copied=text;}
  }}));
  await at('[data-instruction-copy="before"]').click();
  check('复制完整 8000 字旧指令，去除界面标记',await page.evaluate(()=>window.copied)===large);
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied');};});
  await at('[data-instruction-copy="after"]').click();await settle();
  check('剪贴板不可用时保留两版原文和手动复制提示',
    (await dialog.innerText()).includes('手动复制')&&await before.textContent()===large&&await after.textContent()===current.prompt);
  await close();
  await open(12);
  const v14=await write(13,'新规则\n逐行标注信息来源，列出待核实项。');
  await more.click();await retry.waitFor();
  check('连续读取期间发生保存，不混用不同时间的版本列表',
    await rows.count()===10&&await after.textContent()===current.prompt&&await use.isHidden());
  await retry.click();await version(13).waitFor();await settle();
  check('重新读取从最新版本开始',await after.textContent()===v14.prompt&&await before.textContent()===current.prompt);
  const v15=await write(14,'仅列出本周待办和下次复核日期。');
  await use.click();await version(14).waitFor();await settle();
  check('编辑前重新读到 v15 时停止带入，展示变化并要求重新核对',
    await at('#agent-dialog').isHidden()&&await after.textContent()===v15.prompt&&
    (await at('#instruction-status').innerText()).includes('已变化')&&writes.length===count+2);
  await capture('changed');await close();

  let release,started;
  const pending=new Promise(resolve=>{started=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  await page.route(route,async r=>{
    const response=await r.fetch();started();await gate;
    await r.fulfill({response,json:{...await response.json(),agent_id:'unexpected'}}).catch(()=>{});
  },{times:1});
  await entry.click();await pending;await close();await open(14);release();await settle();
  check('关闭后重开不接受前次延迟的错误响应',await retry.isHidden()&&await after.textContent()===v15.prompt);
  await use.click();await at('#agent-prompt').waitFor();
  await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);
  const unsaved='仍需与团队确认的草稿';
  await at('#agent-prompt').fill(unsaved);
  await at('#agent-keep-draft').click();await at('#agent-draft-resume').waitFor();
  await showAgent();await open(14);
  check('已有配置草稿时历史只读，不覆盖未完成编辑',
    await use.isHidden()&&(await at('#instruction-note').innerText()).includes('草稿')&&
    await page.evaluate(()=>readAgentDraft().fields.prompt)===unsaved&&writes.length===count+2);
  await page.evaluate(()=>navigate('workbench'));await dialog.waitFor({state:'hidden'});await settle();
  check('离开详情清空指令原文和版本列表',await before.textContent()===''&&await after.textContent()===''&&!await rows.count());
  await post(url+'/archive',{revision:15,archived:true});await page.reload();await at('#workbench-resume-task').waitFor();
  await showAgent();await open(15);await version(14).click();await settle();
  check('已归档的智能体仍可对比，但无法带入编辑器',
    (await at('#instruction-after-label').innerText()).includes('已归档')&&await before.textContent()===v14.prompt&&
    await use.isHidden()&&writes.length===count+3&&same(await read(draft),initial));
  await capture('archived');
}).catch(error=>{console.error(error);process.exitCode=1;});
