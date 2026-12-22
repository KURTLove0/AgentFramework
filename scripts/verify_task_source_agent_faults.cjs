/* Recover the exact reply run even when the draft only has a source ID.
   Keep partial, mismatched and late source reads out of the form. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('source-agent-faults',async({page,at,first,check,settle,capture,active,fs,gate,append,waitForCompletedTurn,refreshChat})=>{
  const read=url=>page.evaluate(url=>api(url),url);
  const send=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
  const dialog=at('#instruction-history-dialog'),button=at('#task-source-compare'),retry=at('#instruction-retry');
  const left=at('#instruction-before-text'),right=at('#instruction-after-text'),config=at('#instruction-config');
  const form=at('#create-dialog'),goal=at('#task-goal'),picker=at('#task-agent'),draft='/api/task-draft';
  const summary=at('#task-source-summary'),link=at('#task-source-open');
  const task='/api/tasks/'+first;
  await fs.writeFile(gate,'go');await append('补充核查周五前交付的事项。');await waitForCompletedTurn(2);await refreshChat();
  const detail=await read(task),original=detail.run.snapshot.agent_profile,second=detail.conversation.turns[1];
  const source='/api/runs/'+second.run_id+'/source-agent',path='**'+source;
  const profile='/api/agents/'+original.id;
  const {name,description,runtime,model,options,skills,mcp_servers,definition}=await read(profile);
  const current=await send(profile,{name,description,runtime,model,options,skills,mcp_servers,definition,
    revision:1,prompt:'核对原始资料后，按截止日期列出待办。'});
  const seen=[],writes=[];
  page.on('request',req=>{
    const u=new URL(req.url());
    if(u.pathname.endsWith('/source-agent'))seen.push(u.pathname);
    if(req.method()==='POST'&&[draft,'/api/tasks',profile].includes(u.pathname))writes.push(u.pathname);
  });
  const saved=async()=>{
    await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&!taskHasChanges());
    return read(draft);
  };
  const close=async()=>{
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
    return await form.isVisible()&&await active()==='task-source-compare';
  };
  const reopen=async()=>{
    await page.reload();await at('#workbench-resume-task').click();await button.waitFor();await settle();
  };
  const fake=transform=>page.route(path,async r=>{
    const response=await r.fetch();
    await r.fulfill({response,json:transform(await response.json())});
  },{times:1});
  await at('#task-reply-quote-2').click();await at('#reply-quote-task').click();
  await button.waitFor();await settle();
  const quote=await goal.inputValue();
  check('选取第二轮回复后进入新建表单，尚未读取来源或提交任务',
    await picker.inputValue()===current.id&&quote.includes('第 2 轮')&&!seen.length&&!writes.length);
  await button.press('Enter');await left.waitFor();await settle();
  check('核对原任务时直达回复的实际运行，保留本次选择和引文',
    same(seen,[source])&&await left.textContent()===original.prompt&&await right.textContent()===current.prompt&&
    (await at('#instruction-context').textContent()).includes('第 2 轮')&&!writes.length&&await close()&&await goal.inputValue()===quote);
  const text='请复查以下交付事项。'+quote;
  await goal.fill(text);const before=await saved();
  check('保存的草稿仅携带精确来源编号，不复制原配置或指令',
    before.draft.source_run_id===second.run_id&&!JSON.stringify(before).includes(original.prompt)&&
    same(Object.keys(before.draft).filter(k=>k.startsWith('source')),['source_run_id']));
  await page.evaluate(()=>navigate('workbench'));await reopen();
  const count=writes.length;
  const unchanged=async()=>same(await read(draft),before)&&await goal.inputValue()===text&&
    await picker.inputValue()===current.id&&writes.length===count;
  check('跨页面恢复只有来源编号的草稿时不虚构来源元数据',
    await summary.locator('strong').textContent()===second.run_id&&seen.length===1&&await unchanged());
  await page.route(path,r=>r.fulfill({status:404,json:{error:'不可用'}}),{times:1});
  await button.click();await retry.waitFor();
  check('来源不可用时保留原稿与重试入口，不显示上一次的文字',
    (await at('#instruction-status').innerText()).includes('无法读取')&&await left.textContent()===''&&
    await right.textContent()===''&&await config.textContent()===''&&await unchanged());
  await fake(data=>({...data,run_id:first,title:'错误来源'}));
  await retry.press('Enter');await retry.waitFor();await settle();
  check('拒绝以根运行冒充所选轮次，不改写来源卡片',
    (await at('#instruction-status').innerText()).includes('不匹配')&&
    await summary.locator('strong').textContent()===second.run_id&&await unchanged());
  await retry.click();await left.waitFor();await settle();
  check('重试成功后显示原始指令并将来源链接定位到真实根任务的第二轮',
    await left.textContent()===original.prompt&&await right.textContent()===current.prompt&&
    await summary.locator('strong').textContent()===detail.run.task.goal&&
    (await link.getAttribute('href')).endsWith('#/runs/'+first+'/turn/2/assistant')&&await unchanged());
  await capture('recovered');await close();
  await summary.press('Enter');await settle();
  check('恢复后继续展示真实版本提醒，没有写入副本',
    (await at('#task-source-version').innerText()).includes('原任务 v1，本次 v2')&&
    (await at('.task-source-details dl').innerText()).includes(second.run_id)&&await unchanged());
  await capture('resolved-card');

  await fake(data=>({...data,number:3}));
  await button.click();await retry.waitFor();
  check('再次读取相同运行时验证已确认的轮次，不冒用其他回复',
    await left.textContent()===''&&(await link.getAttribute('href')).endsWith('#/runs/'+first+'/turn/2/assistant'));
  await close();
  await fake(data=>({...data,number:1,task_id:second.run_id}));
  await button.click();await retry.waitFor();
  check('已经定位的根任务不可被后续不匹配的元数据替换',
    await left.textContent()===''&&(await link.getAttribute('href')).endsWith('#/runs/'+first+'/turn/2/assistant'));
  await close();
  await fake(data=>({...data,agent:null}));
  await button.click();await at('#instruction-empty').waitFor();
  check('来源快照缺失时只展示本次选择，不回填原任务或目录中的配置',
    await left.isHidden()&&await left.textContent()===''&&await right.textContent()===current.prompt&&
    (await at('#instruction-empty').innerText()).includes('未保留')&&await unchanged());
  await capture('missing-source');await close();

  let release,received;
  const hold=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{received=resolve;});
  await page.route(path,async r=>{
    const response=await r.fetch();received();await hold;
    await r.fulfill({response,json:{...await response.json(),title:'已取消的旧读取'}}).catch(()=>{});
  },{times:1});
  await button.click();await started;await close();
  await button.click();await left.waitFor();release();await settle();
  check('先关闭后重开的窗口不接受被取消的迟到读取',
    await summary.locator('strong').textContent()===detail.run.task.goal&&await left.textContent()===original.prompt&&
    seen.every(value=>value===source)&&await unchanged());
  await close();
  await send(profile+'/archive',{revision:2,archived:true});await reopen();
  check('智能体归档后保留版本提醒，执行人留空且不能开始任务',
    await picker.inputValue()===''&&await at('#task-start').isDisabled()&&await button.innerText()==='查看来源配置');
  const archivedCount=writes.length;
  await button.click();await left.waitFor();await settle();
  check('没有可选智能体时仍能查看原执行配置，不恢复许可或当前选择',
    await left.textContent()===original.prompt&&await right.isHidden()&&await right.textContent()===''&&
    await at('#instruction-use').isHidden()&&await picker.inputValue()===''&&await goal.inputValue()===text&&
    await page.evaluate(()=>['grant','consent','mcp_consent'].every(k=>!document.querySelector('#create-form').elements[k].checked)));
  await capture('frozen-only');await close();
  await at('#task-instruction-history').click();await right.waitFor();await settle();
  check('切换到草稿版本对比时不沿用来源配置或来源指令',
    await config.isHidden()&&await config.textContent()===''&&await left.textContent()===current.prompt&&
    await right.textContent()===current.prompt&&await at('#instruction-use').isHidden());
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
  check('多次只读核对后草稿、归档状态和运行数均不变',
    writes.length===archivedCount&&same(await read(draft),before)&&(await read(profile)).archived&&
    !writes.includes('/api/tasks')&&same((await read(task)).conversation.turns,detail.conversation.turns));
}).catch(error=>{console.error(error);process.exitCode=1;});
