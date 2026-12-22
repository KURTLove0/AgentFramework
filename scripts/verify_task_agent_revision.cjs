/* A shelved task must not silently adopt a newer agent definition. Both
   tabs use the same disposable workspace and the fixture's mock runtime. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-agent-revision',async({page,at,first,check,settle,sizes,capture,geometry,gate})=>{
  const id=await page.evaluate(()=>state.detail.run.snapshot.agent_profile.id);
  const profile='/api/agents/'+id,shelf='/api/task-shelf',draft='/api/task-draft',tasks='/api/tasks';
  const form=at('#create-dialog'),goal=at('#task-goal'),agent=at('#task-agent'),picker=at('#task-agent-picker');
  const start=at('#task-start'),info=at('#task-agent-info'),resume=at('#workbench-resume-task');
  const text='请核对四月交付进展，按原计划列出待核实的事项。';
  const revised=text+'\n保留逐项核对的结果，列出负责人。';
  const newPrompt='按负责人分组，每项进度注明信息来源。';
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const original=await read(profile);
  const posts=[];
  page.on('request',request=>{
    const url=new URL(request.url()).pathname;
    if(request.method()==='POST'&&[draft,shelf,tasks].includes(url))posts.push({url,body:request.postDataJSON()});
  });
  const sent=()=>posts.filter(r=>r.url===tasks).map(r=>r.body);
  const submit=async(tab,url,button)=>{
    const [response]=await Promise.all([
      tab.waitForResponse(r=>new URL(r.url()).pathname===url&&r.request().method()==='POST'),
      button.click()
    ]);
    if(!response.ok())throw Error('保存失败 '+url+' '+response.status());
    return response.json();
  };
  const home=async()=>{
    await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
    await at('#workbench-task-shelf').waitFor();await settle();
  };
  const editor=async()=>{
    await goal.waitFor();
    await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.draftSaving&&!taskJourney.saving);
    await settle();
  };
  const saved=async()=>{
    await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
      !taskJourney.draftIssue&&!taskHasChanges());
    await settle();
    return read(draft);
  };
  const reopen=async()=>{
    await page.reload();await home();await resume.press('Enter');await editor();
  };
  const choose=async()=>{
    await picker.press('Enter');
    await at('#task-agent-options [role=option]').filter({hasText:original.name}).click();
    await settle();
  };
  const stash=async()=>{
    await at('#task-stash').click();
    const data=await submit(page,shelf,at('#task-shelf-confirm'));
    await form.waitFor({state:'hidden'});await home();
    return data;
  };
  const retrieve=async(name)=>{
    await at('#workbench-task-shelf').click();
    const take=at('#task-shelf-resume');
    await take.waitFor();await settle();
    if(name)await capture(name);
    const data=await submit(page,shelf,take);
    await editor();return data;
  };
  const bound=(d,value,version)=>d?.goal===value&&d.agent_id===id&&d.agent_revision===version;
  const selected=async version=>await agent.inputValue()===id&&
    await page.evaluate(v=>selectedTaskAgent()?.revision===v,version)&&
    (await info.innerText()).includes('v'+version)&&!(await info.innerText()).includes('重新选择');
  const unauthorized=()=>page.evaluate(()=>['grant','consent','mcp_consent'].every(k=>!document.querySelector('#create-form').elements[k].checked));
  const needsChoice=async value=>{
    const message=await info.innerText();
    return await agent.inputValue()===''&&await goal.inputValue()===value&&await info.isVisible()&&
      ['v1','v2','重新选择'].every(part=>message.includes(part))&&await unauthorized()&&!sent().length;
  };
  const blocked=async()=>{
    if(await start.isEnabled())await start.click();
    await settle();
    return await form.isVisible()&&!sent().length&&await agent.inputValue()===''&&
      (await start.isDisabled()||await at('#task-agent-hint-error').isVisible()||await at('#create-error').isVisible());
  };

  await sizes(1440,'light','100%',900);
  await page.evaluate(()=>navigate('workbench'));await home();
  await at('#workbench-new-task').click();await editor();
  await choose();await goal.fill(text);
  const before=await saved();
  check('明确选择 v1 时自动草稿保留原智能体和配置版本',
    original.runtime==='mock'&&original.revision===1&&await selected(1)&&bound(before.draft,text,1)&&
    posts.some(r=>r.url===draft&&same(r.body.draft,before.draft)));
  await capture('agent-revision-original');
  await reopen();
  check('配置未变时恢复自动草稿仍选中 v1，目标与服务端版本不变',
    await selected(1)&&await goal.inputValue()===text&&same(await read(draft),before)&&await unauthorized());
  const firstStash=await stash();
  check('移入暂存箱后完整保留 v1，自动草稿已清空',
    firstStash.receipt.cleared&&!firstStash.active.draft&&firstStash.items.length===1&&
    same(firstStash.items[0].draft,before.draft));
  const unchanged=await retrieve();
  check('取回未变更的智能体时沿用原选择并恢复目标',
    !unchanged.items.length&&same(unchanged.active.draft,before.draft)&&
    await selected(1)&&await goal.inputValue()===text&&!sent().length);
  const staged=await stash();
  check('再次暂存的记录仍绑定 v1，未开始任务',
    staged.items.length===1&&!staged.active.draft&&bound(staged.items[0].draft,text,1)&&!sent().length);

  const other=await page.context().newPage();other.setDefaultTimeout(10000);
  const shot=name=>other.screenshot({path:path.join(path.dirname(gate),name+'.png')});
  try{
    await other.setViewportSize({width:1440,height:900});
    await other.goto(new URL('/#/agents/'+id,page.url()).href);
    await other.waitForFunction(()=>state.connected&&!state.busy);
    await other.locator('.agent-detail-page [data-edit-agent]').first().click();
    await other.locator('#agent-dialog[open]').waitFor();
    await other.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);
    await other.locator('#agent-config-tab-runtime').click();
    const prompt=other.locator('#agent-prompt');
    check('第二个标签页从 v1 的工作指令开始编辑',await prompt.inputValue()===original.prompt);
    await prompt.fill(newPrompt);await shot('agent-revision-edit');
    await other.locator('#agent-config-tab-advanced').click();
    await submit(other,profile,other.locator('#agent-save'));
    await other.locator('#agent-dialog').waitFor({state:'hidden'});
  }catch(error){await shot('agent-revision-edit-failure');throw error;}finally{await other.close();}
  const current=await read(profile);
  check('另页同名同运行方式的 v2 保存成功，暂存内容仍为原版',
    current.revision===2&&current.id===id&&current.runtime==='mock'&&current.name===original.name&&
    current.prompt===newPrompt&&same((await read(shelf)).items,staged.items));
  await page.reload();await home();
  const changed=await retrieve('agent-revision-shelf');
  await capture('agent-revision-changed');
  check('取回后不代选 v2，原文与 v1 引用保留，提示两个版本并要求重新选择',
    same(changed.active.draft,before.draft)&&await needsChoice(text));
  check('未重新选择时无法直接开始任务',await blocked());
  const count=posts.length;
  await reopen();
  check('再次恢复自动草稿仍要求核对版本，没有额外保存或启动',
    await needsChoice(text)&&posts.length===count&&same(await read(draft),changed.active));
  await goal.fill(revised);
  const edited=await saved();
  check('只修改任务目标不会误确认 v2，自动保存仍绑定 v1',
    edited.revision>changed.active.revision&&bound(edited.draft,revised,1)&&await needsChoice(revised));
  await reopen();
  await sizes(1024,'dark','200%',600);
  check('刷新后新目标保持，v1 到 v2 的差异仍明确可见',await needsChoice(revised));
  await info.scrollIntoViewIfNeeded();await settle();
  const layout=await info.evaluate(node=>{
    const rect=node.getBoundingClientRect(),dialog=node.closest('dialog');
    return {width:innerWidth,height:innerHeight,top:rect.top,bottom:rect.bottom,
      overflow:Math.max(node.scrollWidth-node.clientWidth,dialog.scrollWidth-dialog.clientWidth,
        document.documentElement.scrollWidth-innerWidth)};
  });
  geometry.push(layout);
  await capture('agent-revision-review-dark');
  check('短窗口两倍字号下版本提示可读且对话框无横向溢出',
    layout.top>=-1&&layout.bottom<=layout.height+1&&layout.overflow<=1);
  check('修改目标并刷新后仍不能跳过重新选择',await blocked());
  await choose();
  const adopted=await saved();
  check('主动选用 v2 后自动草稿才写入新版本，不夹带授权或自动发送',
    adopted.revision>edited.revision&&bound(adopted.draft,revised,2)&&await selected(2)&&
    await unauthorized()&&!sent().length);
  await reopen();await sizes(1440,'light','100%',900);
  check('明确选用的 v2 可恢复，目标完整且允许手动开始',
    await selected(2)&&await goal.inputValue()===revised&&await start.isEnabled()&&
    same(await read(draft),adopted)&&await unauthorized()&&!sent().length);
  await capture('agent-revision-adopted');
  const packet=await submit(page,tasks,start),runId=packet.run.run_id;
  await page.waitForFunction(runId=>state.detail?.conversation?.id===runId&&!state.busy&&
    state.detail.conversation.turns[0]?.status==='SUCCEEDED'&&!state.detail.conversation.active,runId,{timeout:30000});
  await settle();
  const snapshot=await page.evaluate(()=>state.detail.run.snapshot.agent_profile);
  const [body]=sent();
  check('仅手动开始一次，提交与实际运行快照均采用已确认的 v2 指令',
    sent().length===1&&runId!==first&&bound(body,revised,2)&&body.draft_revision===adopted.revision&&
    snapshot.id===id&&snapshot.revision===2&&snapshot.runtime==='mock'&&snapshot.prompt===newPrompt);
  check('启动后对应草稿已清除，原任务快照仍是 v1',
    !(await read(draft)).draft&&(await read('/api/tasks/'+first)).run.snapshot.agent_profile.revision===1);

  // Exercise the ordinary return path. The saved-agent shortcut is an
  // explicit choice and must not stand in for the generic return button.
  const next='另拟五月交付清单，保留每项的责任人与原始记录。';
  const instructions='每项同时给出项目阶段、负责人和最后一次核实日期。';
  const goHome=async()=>{await page.evaluate(()=>navigate('workbench'));await home();};
  const archive=(revision,archived)=>page.evaluate(({url,revision,archived})=>
    api(url,{revision,archived}),{url:profile+'/archive',revision,archived});
  await goHome();
  await at('#workbench-new-task').press('Enter');await editor();
  await choose();await goal.fill(next);
  const prior=await saved();
  check('新任务以 v2 独立保存，提供查看或调整智能体入口',
    bound(prior.draft,next,2)&&await selected(2)&&(await at('#task-agent-configure').innerText()).includes('查看或调整智能体'));
  await at('#task-agent-configure').press('Enter');
  await at('#agent-dialog[open]').waitFor();
  await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);
  await at('#agent-config-tab-runtime').click();
  check('从当前任务进入配置时读取同一个智能体的 v2 指令',
    await at('#agent-prompt').inputValue()===newPrompt&&await form.isHidden());
  await at('#agent-prompt').fill(instructions);
  await at('#agent-config-tab-advanced').click();
  await submit(page,profile,at('#agent-save'));
  await at('#agent-dialog').waitFor({state:'hidden'});
  await page.waitForFunction(id=>state.view==='agents'&&state.agentSavedNotice?.id===id&&
    state.agentSavedNotice.revision===3&&!state.agentSaving,id);
  await goHome();
  const back=at('#task-return-open'),beforeReturn=posts.length;
  await back.press('Enter');await editor();
  const warning=await info.innerText();
  check('普通返回任务保留目标，提示 v2 已更新至 v3，选择与授权均为空',
    await goal.inputValue()===next&&await agent.inputValue()===''&&await unauthorized()&&
    ['v2','v3','重新选择'].every(label=>warning.includes(label)));
  check('返回只读取配置，未自动覆盖草稿或开始任务',
    posts.length===beforeReturn&&same(await read(draft),prior)&&sent().length===1);
  await capture('agent-revision-config-return');
  check('从配置界面普通返回而未重新选择时开始按钮已禁用',await start.isDisabled());
  const view=at('#task-agent-configure');
  check('待确认时提供直接核对当前智能体的入口',await view.innerText()==='查看当前配置');
  await view.press('Enter');await at('#agent-dialog[open]').waitFor();
  await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);
  await at('#agent-config-tab-runtime').click();
  check('不必先选用新版本就能查看当前工作指令',await at('#agent-prompt').inputValue()===instructions);
  await at('#agent-dialog .dialog-head [data-close]').click();
  await at('#agent-dialog').waitFor({state:'hidden'});
  await goHome();await back.press('Enter');await editor();
  check('仅查看当前配置不会采纳新版本或改写草稿',
    await start.isDisabled()&&await agent.inputValue()===''&&await goal.inputValue()===next&&
    posts.length===beforeReturn&&same(await read(draft),prior));
  await choose();
  const confirmed=await saved();
  check('明确重新选择后采用 v3，解除创建限制并保存新版本',
    await selected(3)&&bound(confirmed.draft,next,3)&&confirmed.revision>prior.revision&&
    (await read(profile)).prompt===instructions&&await start.isEnabled()&&sent().length===1);
  const archived=await archive(3,true);
  await reopen();
  const unavailable=await info.innerText();
  check('已归档的 v3 不再可选，恢复时显示不可用并阻止开始',
    archived.archived&&await agent.inputValue()===''&&!(await agent.locator('option[value="'+id+'"]').count())&&
    unavailable.includes('v3')&&unavailable.includes('不可用')&&await start.isDisabled()&&
    await goal.inputValue()===next&&same(await read(draft),confirmed)&&await unauthorized());
  await capture('agent-revision-archived');
  const restored=await archive(archived.revision,false);
  await reopen();
  const changedAgain=await info.innerText();
  check('恢复使用后仍要求从 v3 显式确认当前版本，保留原稿且没有误发',
    !restored.archived&&restored.revision>archived.revision&&await agent.inputValue()===''&&
    ['v3','v'+restored.revision,'重新选择'].every(label=>changedAgain.includes(label))&&await start.isDisabled()&&
    await goal.inputValue()===next&&same(await read(draft),confirmed)&&sent().length===1);
  await capture('agent-revision-reactivated');
  await choose();
  const final=await saved();
  check('恢复使用并重新选择后才可创建，当前版本写回，始终未自动发送',
    await selected(restored.revision)&&bound(final.draft,next,restored.revision)&&final.revision>confirmed.revision&&
    await start.isEnabled()&&await unauthorized()&&sent().length===1);
}).catch(error=>{console.error(error);process.exitCode=1;});
