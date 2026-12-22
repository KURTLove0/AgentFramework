/* Compare the source task's frozen instructions with the agent selected in
   the new task form. Only the final explicit submit starts a mock task. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-source-agent',async({page,at,first,check,settle,sizes,capture,geometry,active})=>{
  const tasks='/api/tasks',draft='/api/task-draft',source='/api/runs/'+first+'/source-agent';
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const send=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
  const original=await read(tasks+'/'+first),frozen=original.run.snapshot.agent_profile;
  const profile='/api/agents/'+frozen.id;
  const {runtime,model,options,skills,mcp_servers,definition}=await read(profile);
  const common={runtime,model,options,skills,mcp_servers,definition};
  const domain=await send('/api/agent-domains',{name:'交付验收',description:'复核交付清单。',work_method:'按原始凭据核查。'});
  const updated={...common,name:'项目交付复核助手',description:'按日期复核进度。',processing_domain_id:domain.id,
    processing_domain_revision:domain.revision,prompt:'核对项目背景和原始资料。\n\n逐项复核 📦 <b data-source-example>待签收</b>。'};
  const chosen=await send(profile,{...updated,revision:1});
  const other=await send('/api/agents',{...common,revision:0,name:'交接计划助理',description:'核对交接时间。',
    prompt:'先核对日期和凭据。\n'+Array.from({length:36},(_,i)=>'第 '+(i+1)+' 项，注明负责人、复核日期和缺失资料。').join('\n')});
  check('来源为 v1 真实任务，同一智能体已改名并保存为 v2，另有独立智能体',
    frozen.revision===1&&chosen.revision===2&&chosen.id===frozen.id&&chosen.name!==frozen.name&&
    other.id!==frozen.id&&runtime==='mock'&&chosen.processing_domain.id===domain.id);

  const form=at('#create-dialog'),goal=at('#task-goal'),agent=at('#task-agent'),compare=at('#task-source-compare');
  const dialog=at('#instruction-history-dialog'),config=at('#instruction-config');
  const left=at('#instruction-before-text'),right=at('#instruction-after-text'),use=at('#instruction-use');
  const writes=[],responses=[];
  page.on('request',request=>{
    if(request.method()==='POST')writes.push({url:new URL(request.url()).pathname,body:request.postDataJSON()});
  });
  page.on('response',response=>{
    if(new URL(response.url()).pathname===source)responses.push(response);
  });
  const picked=version=>page.evaluate(({id,revision})=>{
    const a=selectedTaskAgent();return a?.id===id&&a.revision===revision;
  },{id:version.id,revision:version.revision});
  const saved=async()=>{
    await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
      !taskJourney.draftIssue&&!taskHasChanges());
    return read(draft);
  };
  const open=async()=>{
    await compare.press('Enter');await dialog.waitFor();await right.waitFor();
    await page.waitForFunction(()=>document.getElementById('instruction-after-text')?.textContent);
    await settle();
  };
  const matches=async current=>{
    const text=await config.innerText();
    return await config.isVisible()&&await use.isHidden()&&await picked(current)&&
      await left.textContent()===frozen.prompt&&await right.textContent()===current.prompt&&
      [frozen.name,'v'+frozen.revision,current.name,'v'+current.revision,'模拟运行','内置规划器'].every(s=>text.includes(s))&&
      !await dialog.locator('[data-source-example]').count();
  };
  const close=async escape=>{
    if(escape)await page.keyboard.press('Escape');else await at('#instruction-close').press('Enter');
    await dialog.waitFor({state:'hidden'});await settle();
    return await form.isVisible()&&await active()==='task-source-compare';
  };
  await sizes(1440,'light','100%',900);
  const reuse=at('#task-thread-properties [data-action="copy-run"]');
  if(!await reuse.isVisible())await at('.task-properties-toggle').click();
  await reuse.press('Enter');await goal.waitFor();
  await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.saving);await settle();
  const notice=await at('#task-source-version').innerText();
  check('基于原任务新建沿用目标，预选同一智能体 v2 并说明与 v1 的差别',
    await goal.inputValue()===original.run.task.goal&&await agent.inputValue()===chosen.id&&
    await picked(chosen)&&notice.includes('v1')&&notice.includes('v2'));
  const amended='复核五月交接事项。\n核对待签收项目，列出责任人和期限。';
  await goal.fill(amended);
  const pending=await saved(),before=writes.length;
  await at('#task-source-summary').press('Enter');await settle();
  check('来源卡片保留原执行者、运行编号与可用的配置对照入口',
    await compare.isVisible()&&
    await at('#task-source-note').evaluate((el,parts)=>parts.every(s=>el.innerText.includes(s)),[frozen.name,first]));
  await capture('task-source-agent-origin');
  await open();
  const response=responses.at(-1),packet=response&&await response.json();
  check('只读来源接口返回原任务实际执行快照，不按同名或当前目录推断',
    response?.ok()&&response.request().method()==='GET'&&packet.run_id===first&&packet.task_id===first&&packet.number===1&&
    packet.title===original.run.task.goal&&packet.agent?.domain_pack_ref===frozen.definition.domain_pack_ref&&
    ['id','name','revision','prompt','runtime','model'].every(k=>packet.agent[k]===frozen[k])&&packet.agent.processing_domain===null);
  check('并列显示原任务与所选配置的名称、版本、模型、领域和原始指令，不提供带入编辑',
    await matches(chosen)&&(await config.innerText()).includes(domain.name)&&writes.length===before);
  const position=at('#instruction-position'),next=at('#instruction-next'),previous=at('#instruction-previous');
  const firstPosition=await position.innerText();
  await next.press('Enter');await settle();
  check('键盘切到下一处差异，两栏高亮同一处并保留焦点',await active()==='instruction-next'&&
    (await position.innerText())!==firstPosition&&await left.locator('mark.active').getAttribute('data-change')==='1'&&
    await right.locator('mark.active').getAttribute('data-change')==='1');
  await previous.press('Enter');await settle();
  check('上一处回到首个差异，不改动表单草稿或所选版本',await position.innerText()===firstPosition&&
    await matches(chosen)&&same(await read(draft),pending)&&writes.length===before);
  for(const [width,height,theme,scale] of [[1440,900,'light','100%'],[1024,600,'dark','200%']]){
    await sizes(width,theme,scale,height);
    const layout=await dialog.evaluate(root=>{
      const box=key=>{
        const node=document.getElementById('instruction-'+key),r=node.getBoundingClientRect();
        return {width:r.width,height:r.height,overflow:node.scrollWidth-node.clientWidth,
          visible:r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1&&r.height>0&&
            node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
      };
      return {overflow:root.scrollWidth-root.clientWidth,fields:['before-text','after-text'].map(box),
        controls:['close','next','previous'].map(box),config:box('config')};
    });
    geometry.push({width,height,theme,scale,...layout});await capture('task-source-agent-'+theme);
    check(width+'×'+height+' '+theme+' '+scale+' 配置与指令并列可读，差异与关闭操作可达',
      layout.overflow<=1&&layout.config.overflow<=1&&layout.controls.every(b=>b.visible)&&
      layout.fields.every(b=>b.visible&&b.height>=32&&b.width>100&&b.overflow<=1)&&await matches(chosen));
    if(scale==='200%'){
      const expand=at('#instruction-expand-config');
      await expand.press('Enter');await settle();
      check('大字号可单独展开配置并阅读末项',await active()==='instruction-config'&&await left.isHidden()&&
        await config.evaluate(el=>el.querySelector('p:last-child').getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1));
      await capture('task-source-agent-expanded');
      await expand.press('Enter');await settle();
      check('回到对比保留原差异位置和两栏内容',await position.innerText()===firstPosition&&await matches(chosen)&&await left.isVisible());
    }
  }
  check('关闭对照返回原按钮，未创建任务或覆盖已编辑的目标',
    await close(false)&&await goal.inputValue()===amended&&same(await read(draft),pending)&&writes.length===before);
  await sizes(1440,'light','100%',900);

  // The catalog advances, but the form still refers to the v2 the user saw.
  const latest=await send(profile,{...updated,revision:2,name:'交付复核第三版',prompt:'新目录中的指令，尚未在本页选用。'});
  await page.evaluate(()=>refresh());
  await page.waitForFunction(id=>!state.busy&&state.agents.some(a=>a.id===id&&a.revision===3),chosen.id);
  await open();
  check('后台读取 v3 后再次对照仍使用表单实际选中的 v2，未静默切换',
    latest.revision===3&&await matches(chosen)&&!(await config.innerText()).includes(latest.name)&&
    same(await read(draft),pending)&&writes.length===before+1);
  check('Esc 只关闭对照，焦点返回来源按钮且原文与选择保留',
    await close(true)&&await goal.inputValue()===amended&&await picked(chosen));
  await at('#task-agent-picker').press('Enter');
  await at('#task-agent-options [role=option]').filter({hasText:other.name}).click();
  const final=await saved(),count=writes.length;
  await open();
  check('改选不同智能体后左栏仍为原任务，右栏更新为新选择及完整长指令',
    await matches(other)&&!(await config.innerText()).includes(chosen.name)&&
    final.draft.source_run_id===first&&final.draft.agent_id===other.id&&final.draft.agent_revision===other.revision);
  await capture('task-source-agent-different');
  check('跨智能体对照全程只读，不改原任务或恢复授权',
    await close(false)&&writes.length===count&&same(await read(draft),final)&&
    await page.evaluate(()=>['grant','consent','mcp_consent'].every(k=>!document.getElementById('create-form').elements[k].checked)));
  const [created]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname===tasks&&r.request().method()==='POST'),
    at('#task-start').press('Enter')
  ]);
  const run=(await created.json()).run.run_id;
  await page.waitForFunction(run=>state.detail?.conversation?.id===run&&!state.busy&&
    state.detail.conversation.turns[0]?.status==='SUCCEEDED'&&!state.detail.conversation.active,run,{timeout:30000});
  const taskWrites=writes.filter(r=>r.url===tasks),body=taskWrites[0].body;
  const actual=await read(tasks+'/'+run),snapshot=actual.run.snapshot.agent_profile;
  check('手动开始仅提交一次，实际任务使用最终选择、来源与完整目标',
    created.ok()&&run!==first&&taskWrites.length===1&&body.agent_id===other.id&&body.agent_revision===other.revision&&
    body.source_run_id===first&&body.goal===amended&&actual.run.task.source_run_id===first&&actual.run.task.goal===amended&&
    snapshot.id===other.id&&snapshot.revision===other.revision&&snapshot.prompt===other.prompt);
  const prior=await read(tasks+'/'+first);
  check('原任务配置快照、目标和对话未变，未产生额外写入',
    same(prior.run.snapshot,original.run.snapshot)&&same(prior.run.task,original.run.task)&&
    same(prior.conversation.turns,original.conversation.turns)&&same(writes.filter(r=>r.url!==draft).map(r=>r.url),[profile,tasks]));
}).catch(error=>{console.error(error);process.exitCode=1;});
