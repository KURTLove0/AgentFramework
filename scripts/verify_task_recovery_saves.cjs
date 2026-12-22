/* Exercise the hand-off between tab copies, autosave receipts and the task
   shelf. Every intercepted save reaches the isolated server exactly once. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-recovery-saves',async({page,at,first,check,settle,sizes,capture,active})=>{
  const drafts='/api/task-draft',shelfPath='/api/task-shelf';
  const create=at('#create-dialog'),goal=at('#task-goal'),agent=at('#task-agent');
  const keep=at('#task-keep-local'),review=at('#task-draft-read'),adopt=at('#task-draft-restore');
  const newTask=at('#workbench-new-task'),restore=at('#workbench-restore-task-local');
  const shelfDialog=at('#task-shelf-dialog'),confirm=at('#task-shelf-confirm');
  const agentId=await page.evaluate(()=>state.detail.run.snapshot.agent_profile.id);
  const copies=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key.startsWith('task-local:v1:'))
    .map(key=>JSON.parse(sessionStorage.getItem(key))));
  const shelf=()=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),shelfPath);
  const press=async button=>{await button.press('Enter');await settle();};
  const hide=async el=>{await el.waitFor({state:'hidden'});await settle();};
  const home=async()=>{
    await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&state.connected&&!state.busy);
    await newTask.waitFor();await settle();
  };
  const open=async(button=newTask)=>{
    await press(button);await goal.waitFor();
    await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.saving);await settle();
  };
  const ready=async()=>{await page.waitForFunction(()=>!taskJourney.draftSaving);await settle();};
  const label=()=>at('#task-draft-progress').getAttribute('data-state');
  const writes=[],saves=[],errors=[];
  page.on('request',request=>{
    if(request.method()!=='POST')return;
    const path=new URL(request.url()).pathname;
    writes.push(path);
    if(path===drafts)saves.push(request.postDataJSON());
  });
  const a='第一次保存 A｜仓储清单。';
  const b='后续输入 B｜补齐复核人和期限。\n'+'保留前一份回执之后的修改。\n'.repeat(61)+'尾号 B-520。';
  const c='回执应当与本次内容吻合 C。',d='回执不能夹带许可 D。',wrong='这份内容从未由当前表单提交。';
  const e='只暂存本页 E。\n请保留自动草稿和另一份本页稿。';
  const f='独立副本 F｜恢复前检查执行智能体配置。';
  const gates=[a,b].map(text=>({text,received:Promise.withResolvers(),release:Promise.withResolvers()}));
  const received=async gate=>{
    const timeout=setTimeout(()=>gate.received.reject(Error('未收到真实自动保存 '+gate.text.slice(0,12))),10000);
    try{return await gate.received.promise;}finally{clearTimeout(timeout);}
  };
  const matches=url=>url.pathname===drafts;
  const intercept=async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const text=route.request().postDataJSON().draft.goal;
    const gate=gates.find(item=>text===item.text);
    try{
      const response=await route.fetch(),body=await response.json();
      if(!response.ok())throw Error('模拟服务保存失败 '+response.status());
      if(gate){
        gate.received.resolve(body);await gate.release.promise;
      }
      if(text===c||text===d){
        const draft=text===c?{...body.draft,goal:wrong}:{...body.draft,grant:true};
        return await route.fulfill({response,json:{...body,draft}});
      }
      await route.fulfill({response});
    }catch(error){
      errors.push(error.message);
      await route.abort('failed').catch(()=>{});
    }
  };
  const reviewLatest=async(expected,local,version)=>{
    // Blur commits the textarea's change event and updates its tab stamp.
    await review.focus();await settle();
    const before=await copies(),count=writes.length;
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===drafts&&r.request().method()==='GET'),
      review.press('Enter')
    ]);
    await response.finished();await adopt.waitFor();await ready();
    const data=await response.json();
    return data.revision===version&&data.draft.goal===expected&&await goal.inputValue()===local&&
      (await at('#task-draft-comparison').textContent()).includes(expected)&&
      same(await copies(),before)&&writes.length===count;
  };
  await page.evaluate(()=>navigate('workbench'));await home();
  await sizes(1280,'light','100%',800);
  const start=(await shelf()).active;
  await open();await page.route(matches,intercept);
  let preserved,untouched;
  try{
    await goal.fill(a);
    const acceptedA=await received(gates[0]),[firstCopy]=await copies();
    check('服务端已收到 A 时，本页仍保留正在等待回执的原稿',
      acceptedA.revision===start.revision+1&&acceptedA.draft.goal===a&&firstCopy.draft.goal===a&&
      firstCopy.revision===start.revision&&saves.length===1&&await label()==='pending');
    await goal.fill(b);await agent.selectOption(agentId,{force:true});
    const [writing]=await copies();
    check('第一份回执在途仍可改写为 B，原位更新本页副本且不并发提交',
      await goal.isEditable()&&await goal.inputValue()===b&&writing.id===firstCopy.id&&writing.draft.goal===b&&
      writing.draft.agent_id===agentId&&saves.length===1&&same((await shelf()).active,acceptedA));
    gates[0].release.resolve();
    const acceptedB=await received(gates[1]),during=await copies();
    check('确认 A 后 B 的副本仍在，下一次保存沿用 A 的确切版本',
      during.length===1&&during[0].id===writing.id&&during[0].revision===acceptedA.revision&&
      same(during[0].draft,writing.draft)&&saves.length===2&&saves[1].revision===acceptedA.revision&&
      writing.agentRevision===1&&same(saves[1].draft,{...writing.draft,agent_revision:writing.agentRevision})&&
      same(acceptedB,(await shelf()).active)&&await label()==='pending');
    await capture('recovery-save-in-flight');
    gates[1].release.resolve();await ready();
    check('收到与 B 完全一致的回执才释放本页副本，没有第三次提交',
      !(await copies()).length&&saves.length===2&&await goal.inputValue()===b&&
      await label()==='saved'&&await page.evaluate(revision=>taskJourney.serverRevision===revision,acceptedB.revision));

    for(const [text,problem,version] of [[c,'回执包含另一份草稿',acceptedB.revision],[d,'回执额外包含许可',acceptedB.revision+1]]){
      await goal.fill(text);
      await review.waitFor();await ready();
      const actual=(await shelf()).active,retained=(await copies()).find(row=>row.draft.goal===text);
      check(problem+'时显示重新核对，保留原文和旧版本，不误报成功',
        actual.draft.goal===text&&actual.revision===version+1&&retained.revision===version&&retained.draft.goal===text&&
        !('grant' in retained.draft)&&await label()==='review'&&await goal.inputValue()===text&&
        (await at('#task-draft-status').innerText()).includes('不一致')&&
        await page.evaluate(version=>taskJourney.serverRevision===version&&!document.querySelector('#create-form').grant.checked,version));
      const local=text===c?f:e;
      await goal.fill(local);
      if(text===d){preserved=actual;await capture('recovery-save-mismatched');}
      check(problem+'时重新读取仅核对服务版本，后续输入与本页副本保持独立',
        await reviewLatest(text,local,actual.revision));
      if(text===c){
        [untouched]=await copies();
        await press(adopt);await hide(adopt);
        check('明确使用重新核对的 C 后仍可找回后来编辑的 F，核对和采用全程只读',
          untouched.draft.goal===f&&same(await copies(),[untouched])&&await goal.inputValue()===c&&await label()==='saved'&&saves.length===3);
      }
    }
    check('两次回执异常均未自动重试或提交夹带权限的草稿',
      !errors.length&&same(saves.map(body=>body.draft.goal),[a,b,c,d])&&saves.every(body=>!('grant' in body.draft)));
  }finally{
    for(const gate of gates)gate.release.resolve();
    await page.unroute(matches,intercept);
  }

  await press(keep);await hide(create);await restore.waitFor();
  const toStash=(await copies()).find(row=>row.draft.goal===e);
  await page.reload();await home();
  check('核对后保留的 E 和采用 C 之前的 F 分别可恢复，D 仍为原服务版本',
    (await copies()).length===2&&toStash.draft.goal===e&&untouched.id!==toStash.id&&
    await restore.getAttribute('data-task-local-restore')===toStash.id&&same((await shelf()).active,preserved)&&saves.length===4);
  await open(restore);
  check('恢复未同步的 E 不覆盖 D，也不沿用任何未核准的授权',
    await goal.inputValue()===e&&await agent.inputValue()===agentId&&await adopt.isVisible()&&
    await page.evaluate(()=>['grant','consent','mcp_consent'].every(key=>!document.querySelector('#create-form').elements[key].checked)));
  await press(at('#task-stash'));await shelfDialog.waitFor();await confirm.waitFor();
  const staged=await copies();
  check('暂存预览期间原副本仍在，点击确认之前没有写入暂存箱',
    staged.length===2&&staged.some(row=>row.id===toStash.id&&row.draft.goal===e)&&
    (await at('#task-shelf-compare pre').first().textContent())===e&&!writes.includes(shelfPath));
  await capture('recovery-save-stash');
  const [reply]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname===shelfPath&&r.request().method()==='POST'),confirm.press('Enter')
  ]);
  await hide(shelfDialog);await hide(create);await home();
  const packet=await reply.json(),body=reply.request().postDataJSON(),after=await shelf();
  check('明确暂存 E 后只移除对应副本，另一份 F 和自动草稿 D 均保持不变',
    reply.ok()&&body.action==='stash'&&body.revision===null&&body.draft.goal===e&&
    packet.receipt.request_id===body.request_id&&!packet.receipt.cleared&&same(after.active,preserved)&&
    after.items.length===1&&same(after.items[0].draft,body.draft)&&same(await copies(),[untouched])&&
    same(writes,[drafts,drafts,drafts,drafts,shelfPath]));
  await page.reload();await home();
  check('重载后不再出现已暂存的 E，F 保留原标识且可继续',
    await restore.getAttribute('data-task-local-restore')===untouched.id&&
    same(await copies(),[untouched])&&same((await shelf()).items,after.items));

  const updated=await page.evaluate(async id=>{
    const path='/api/agents/'+id;
    const {name,description,runtime,model,options,skills,mcp_servers,revision,definition}=await api(path);
    return api(path,{name,description,runtime,model,options,skills,mcp_servers,revision,definition,prompt:'变更后的模拟任务提示词。'});
  },agentId);
  await open(restore);
  check('原智能体配置已升级时保留 F 原文并要求重新选择，不自动代选新版本',
    updated.revision>untouched.agentRevision&&await goal.inputValue()===f&&await agent.inputValue()===''&&
    await active()==='task-goal'&&(await at('#task-return-note').innerText()).includes('重新选择')&&
    same((await shelf()).active,preserved)&&saves.length===4);
  check('智能体选择处直接说明配置变化，目标与提示都在可见区域',await at('#task-agent-info').evaluate(info=>{
    const body=document.getElementById('task-purpose').getBoundingClientRect();
    return info.textContent.includes('重新选择')&&info.getBoundingClientRect().bottom<=body.bottom+1&&
      document.getElementById('task-goal').getBoundingClientRect().top>=body.top-1;
  }));
  await capture('recovery-save-agent-changed');
  const original=await page.evaluate(async id=>(await api('/api/tasks/'+id)).conversation,first);
  check('全部编辑、核对与暂存流程没有创建新任务或发送追问',original.turns.length===1&&
    same(writes,[drafts,drafts,drafts,drafts,shelfPath,'/api/agents/'+agentId]));
}).catch(error=>{console.error(error);process.exitCode=1;});
