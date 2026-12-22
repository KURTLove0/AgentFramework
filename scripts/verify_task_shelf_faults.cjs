/* Exercise lost receipts, concurrent autosaves and late responses in a temporary workspace. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-shelf-faults',async({page,at,first,check,settle,sizes,capture,active})=>{
  const path='/api/task-shelf',draftPath='/api/task-draft',origin=page.url();
  const field=id=>at('#task-shelf-'+id),row=id=>at('button[data-shelf-id="'+id+'"]');
  const dialog=field('dialog'),confirm=field('confirm'),verify=field('check'),refresh=field('refresh');
  const search=field('search'),error=field('error'),preview=field('text'),compare=field('compare');
  const entry=at('#workbench-task-shelf'),create=at('#create-dialog'),goal=at('#task-goal');
  const secret='ShelfPrivate0426',markup='<img id=unsafe-shelf src=x>';
  const mine=secret+' 整理新一批出库记录 '+markup+'\n逐条核对 📦  ';
  const other=secret+' 邻页的修改',stale=secret+' 本页仍保留的版本';
  const headers=await page.evaluate(()=>({'X-Agent-Workspace':state.workspaceId,'X-Agent-Token':state.meta.csrf_token}));
  const peer=async(url=path,data)=>{
    const response=await page.context().request.fetch(new URL(url,origin).href,{headers,method:data?'POST':'GET',data});
    if(!response.ok())throw Error(url+' returned '+response.status());
    return response.json();
  };
  const change=(before,goal)=>peer(draftPath,{revision:before.revision,draft:{...before.draft,goal}});
  const writes=[],reads=[],unexpected=[],leaks=[],autosaves=[];
  page.on('console',m=>{if(m.text().includes(secret))leaks.push('console');});
  page.on('request',req=>{
    const url=new URL(req.url()),write=req.method()==='POST';
    if(req.url().includes(secret))leaks.push('URL');
    if(url.pathname===path||url.pathname.startsWith(path+'/')){
      const h=req.headers();
      if(h['x-agent-workspace']!==headers['X-Agent-Workspace']||h['x-agent-token']!==headers['X-Agent-Token']||
        url.search)unexpected.push('scope');
      if(write&&url.pathname===path)writes.push(req.postDataJSON());
      else if(req.method()==='GET')reads.push(url.pathname);
      else unexpected.push(req.method());
    }else if(write&&url.pathname===draftPath)autosaves.push(req.postDataJSON());
    else if(!['GET','HEAD'].includes(req.method()))unexpected.push(url.pathname);
  });
  const once=(url,handle)=>page.route(u=>u.pathname===url,handle,{times:1});
  const fail=(url,status=503)=>once(url,route=>route.fulfill({status,json:{error:'读取失败 '+markup}}));
  const reply=async(button,url=path,method='GET')=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===url&&r.request().method()===method),button.click()
    ]);
    await response.finished();await settle();
    return response;
  };
  const send=()=>reply(confirm,path,'POST');
  const inspect=()=>reply(verify,path+'/'+writes.at(-1).request_id);
  const hidden=async control=>{await control.waitFor({state:'hidden'});await settle();};
  const closed=async()=>{await hidden(dialog);await hidden(create);};
  const decide=async button=>{await button.click();await confirm.waitFor();await settle();};
  const home=async()=>{
    await page.evaluate(()=>navigate('workbench'));
    await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
    await entry.waitFor();await settle();
  };
  const prepare=async text=>{
    await at('#workbench-new-task').click();await goal.waitFor();
    await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.draftSaving&&!taskJourney.saving);
    await goal.fill(text);
    await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
      !taskJourney.draftIssue&&!taskHasChanges());
    await decide(at('#task-stash'));
    const {active}=await peer();
    if(active.draft?.goal!==text)throw Error('未能准备自动草稿');
    return active;
  };
  const uncertain=async()=>await verify.isVisible()&&await verify.isEnabled()&&await confirm.isHidden()&&
    !!await error.textContent()&&await active()==='task-shelf-check'&&!await at('#unsafe-shelf').count();
  const lose=async commit=>{
    let packet;
    await once(path,async route=>{
      if(commit)packet=await (await route.fetch()).json();
      await route.abort('failed');
    });
    await Promise.all([
      page.waitForEvent('requestfailed',r=>new URL(r.url()).pathname===path&&r.method()==='POST'),
      confirm.evaluate(button=>{button.click();button.click();})
    ]);
    await verify.waitFor();await settle();
    return packet;
  };

  await sizes(1280,'light','100%',800);await home();
  const saved=await prepare(mine),committed=await lose(true),firstId=writes[0].request_id;
  check('连点暂存只提交一次，服务已落盘但回执丢失时保留原表单并要求核对',
    writes.length===1&&!reads.length&&writes[0].revision===saved.revision&&committed.receipt.cleared&&
    committed.items.length===1&&committed.items[0].id===firstId&&same(committed.items[0].draft,saved.draft)&&
    await goal.inputValue()===mine&&await create.isVisible()&&await uncertain());
  await fail(path+'/'+firstId);
  check('核对请求失败仍只能再次核对，输入和服务端内容不变',
    (await inspect()).status()===503&&writes.length===1&&await uncertain()&&await goal.inputValue()===mine&&
    same(await peer(path+'/'+firstId),committed));
  await capture('shelf-check-failed');
  await field('back').click();await hidden(dialog);
  await at('#task-stash').click();await verify.waitFor();
  check('暂存未确认时返回编辑，重开同一份设置仍先核对原编号',
    await uncertain()&&writes.length===1&&await goal.inputValue()===mine);
  const checked=await (await inspect()).json();await closed();
  check('按原编号只读核对后关闭编辑器，无重复暂存或自动保存',
    same(checked,committed)&&writes.length===1&&autosaves.length===1&&same(reads,[path+'/'+firstId,path+'/'+firstId]));

  await prepare(secret+' 第二份设置');
  const previousReads=reads.length;
  await once(path,async route=>{
    const packet=await (await route.fetch()).json();
    packet.receipt.request_id=firstId;
    await route.fulfill({json:packet});
  });
  await send();const secondId=writes.at(-1).request_id;
  check('成功响应混入其他操作的回执不会自动关闭、重写或查询',
    await uncertain()&&await create.isVisible()&&writes.length===2&&reads.length===previousReads);
  await once(path+'/'+secondId,async route=>{
    const packet=await (await route.fetch()).json();
    packet.items.find(i=>i.id===secondId).draft.goal='错误的目标';
    await route.fulfill({json:packet});
  });
  await inspect();
  check('查询回执匹配但暂存正文不符时禁止直接重试',
    await uncertain()&&!(await dialog.textContent()).includes('错误的目标')&&writes.length===2);
  await inspect();await closed();
  check('重新核对真实回执后只有一份新增暂存',writes.length===2&&(await peer()).items.length===2);

  const third=await prepare(secret+' 请求未到达');
  await lose(false);
  const unsent=writes.at(-1),afterDrop=await peer();
  check('请求未到达服务端仍须先点核对，原自动草稿未被清空',
    writes.length===3&&await uncertain()&&same(afterDrop.active,third)&&afterDrop.items.length===2);
  const absent=await (await inspect()).json();
  check('仅在只读确认未查到回执后开放同号重试',
    absent.receipt===null&&same(absent,afterDrop)&&writes.length===3&&await confirm.isVisible()&&
    await confirm.isEnabled()&&await verify.isEnabled()&&await verify.isVisible());
  await capture('shelf-retry');
  const retried=await (await send()).json();await closed();
  check('手动重试沿用全部参数，只有一份设置入箱',
    writes.length===4&&same(writes.at(-1),unsent)&&retried.receipt.request_id===unsent.request_id&&
    retried.receipt.cleared&&retried.items.length===3&&retried.active.draft===null);

  const earlier=await prepare(stale),latest=await change(earlier,other);
  const kept=await (await send()).json();await closed();
  check('确认暂存期间邻页写入新版，提交过期版本仅保存本页快照',
    writes.at(-1).revision===earlier.revision&&!kept.receipt.cleared&&same(kept.active,latest)&&
    same(kept.items.find(i=>i.id===kept.receipt.id)?.draft,earlier.draft)&&(await peer()).items.length===4);

  await reply(entry);await row(firstId).click();await decide(field('resume'));
  const peerText=other+' 再次更新',newer=await change(latest,peerText);
  const [refreshed,conflict]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='GET'),send()
  ]);
  await refreshed.finished();await search.waitFor();await settle();
  const afterConflict=await peer();
  check('交换确认后邻页再次保存触发真实 409，刷新目录且不擅自交换',
    conflict.status()===409&&writes.length===6&&writes.at(-1).action==='resume'&&writes.at(-1).revision===latest.revision&&
    same(afterConflict.items,kept.items)&&same(afterConflict.active,newer)&&await create.isHidden()&&
    await row(firstId).isVisible()&&await confirm.isHidden()&&await verify.isHidden());
  await row(firstId).click();await decide(field('resume'));
  check('重新发起交换展示最新两份目标，等待用户确认',
    (await compare.textContent()).includes(peerText)&&(await compare.textContent()).includes(mine)&&
    !await at('#unsafe-shelf').count()&&writes.length===6);
  await capture('shelf-conflict');
  const exchanged=await lose(true);
  const further=await change(exchanged.active,other+' 交换后继续编辑');
  const historical=await (await inspect()).json();await search.waitFor();
  check('交换落盘后草稿再次变化，核对旧回执不会打开错误版本或再次交换',
    same(historical.receipt,exchanged.receipt)&&same(historical.active,further)&&same(historical.items,exchanged.items)&&
    await create.isHidden()&&await row(firstId).isHidden()&&await row(exchanged.receipt.displaced_id).isVisible()&&
    writes.length===7&&!!await field('status').textContent());

  await row(secondId).click();await decide(field('remove'));await fail(path);
  const failed=await send(),remove=writes.at(-1);
  check('删除失败不会乐观移除或直接重发，仍可核对原操作',
    failed.status()===503&&remove.action==='remove'&&remove.id===secondId&&await uncertain()&&
    same((await peer()).items,historical.items));
  await inspect();await confirm.waitFor();
  const removed=await lose(true);
  check('同号重试删除后响应又丢失，核对前不改动其他内容',
    same(writes.at(-1),remove)&&same(removed.active,further)&&same(removed.items,historical.items.filter(i=>i.id!==secondId))&&
    await uncertain());
  await inspect();await search.waitFor();
  check('核对删除结果只更新目录，没有第二次删除',
    writes.length===9&&await row(secondId).isHidden()&&same((await peer()).items,removed.items));

  const current=await preview.textContent();
  await fail(path);await reply(refresh);
  check('目录刷新失败仍可核对上次内容',!!current&&await preview.textContent()===current&&!!await error.textContent());
  // Finish the HTTP read before navigation, then release its result after the
  // route changed. Simply aborting a pending fetch would miss stale UI updates.
  await page.evaluate(path=>{
    const original=window.fetch;
    window.fetch=async(input,options)=>{
      if(new URL(input,location.href).pathname!==path)return original(input,options);
      window.fetch=original;
      const result=await original(input,{...options,signal:undefined});
      return new Promise(resolve=>{window.releaseShelf=()=>{delete window.releaseShelf;resolve(result);};});
    };
  },path);
  await refresh.click();await page.waitForFunction(()=>!!window.releaseShelf);
  await page.evaluate(id=>navigate('runs',id),first);
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,first);
  await hidden(dialog);await page.evaluate(()=>releaseShelf());await settle();
  const rendered=await at('body').innerText();
  check('切换路由后旧响应不会重新显示暂存内容',await dialog.isHidden()&&!(await dialog.textContent())&&
    await create.isHidden()&&!removed.items.some(item=>rendered.includes(item.draft.goal)));
  await home();await reply(entry);await row(unsent.request_id).waitFor();
  await fail(path,403);await reply(refresh);await hidden(dialog);
  check('会话失效后关闭暂存箱并移除正文',!(await dialog.textContent())&&await create.isHidden());
  check('所有操作带当前会话和工作空间，未自动提交任务、发送消息或额外保存草稿',
    !unexpected.length&&autosaves.length===4&&writes.length===9&&same((await peer()).active,further));
  check('目标没有进入地址、日志、浏览历史或浏览器存储',!leaks.length&&await page.evaluate(text=>
    !JSON.stringify([location.href,document.title,history.state,sessionStorage,localStorage]).includes(text),secret));
}).catch(error=>{console.error(error);process.exitCode=1;});
