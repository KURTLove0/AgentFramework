/* Verify ambiguous queue switches, concurrent edits and late reads against local mock tasks. */
'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-queue-faults',async({
  page,at,editor,first,endpoint,append,refreshChat,check,settle,sizes,capture,active
})=>{
  const origin=page.url(),task='/api/tasks/'+first,path=task+'/queue';
  const field=name=>at('#task-queue-'+name);
  const dialog=field('dialog'),open=field('open'),toggle=field('toggle'),verify=field('check');
  const refresh=field('refresh'),error=field('error'),preview=field('text');
  const secret='PrivateQueue0521',original=secret+' 请核实交付记录。\n只处理本周批次。';
  const newer=secret+' 邻页已确认，请只列出华东仓的批次。',latest=secret+' 增补冷链温度。';
  const draft='尚未提交的文字 📦\n切换任务后需要继续核对。';
  const {workspace,token,other}=await page.evaluate(async()=>{
    const profile=state.detail.run.snapshot.agent_profile;
    const second=await api('/api/tasks',{goal:'核对另一组库存记录',agent_id:profile.id,
      agent_revision:profile.revision,request_id:crypto.randomUUID(),clear_draft:false});
    return {workspace:state.workspaceId,token:state.meta.csrf_token,other:second.run.run_id};
  });
  const otherPath='/api/tasks/'+other+'/queue';
  const peer=async(url=path,data)=>{
    const response=await page.context().request.fetch(new URL(url,origin).href,{
      headers:{'X-Agent-Workspace':workspace,'X-Agent-Token':token},method:data?'POST':'GET',data
    });
    if(!response.ok())throw Error(url+' returned '+response.status());
    return response.json();
  };
  const revise=async(content,revision)=>{
    await peer(endpoint+'/2/edit',{content,revision,request_id:randomUUID()});
    return peer();
  };
  const ready=async id=>{
    await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&!state.detail.conversation.active,id);
    await open.waitFor();await settle();
  };
  await sizes(1280,'light','100%',800);
  await append(original);await refreshChat();await ready(first);
  await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
  const before=await peer();
  check('初始任务含一条排队消息，另一个任务的队列独立',
    !before.paused&&before.queued.length===1&&before.queued[0].content===original&&!(await peer(otherPath)).queued.length);

  const posts=[],gets=[],unexpected=[],leaks=[];
  page.on('console',message=>{if(message.text().includes(secret))leaks.push('console');});
  page.on('request',request=>{
    const url=new URL(request.url()),method=request.method();
    if(request.url().includes(secret))leaks.push('url');
    if(url.pathname===path||url.pathname.startsWith(path+'/')||url.pathname===otherPath){
      const headers=request.headers();
      if(headers['x-agent-workspace']!==workspace||headers['x-agent-token']!==token||url.search)unexpected.push('scope');
      if(method==='POST'&&url.pathname===path)posts.push(request.postDataJSON());
      else if(method==='GET')gets.push(url.pathname);
      else unexpected.push(method);
    }else if(!['GET','HEAD'].includes(method))unexpected.push(url.pathname);
  });
  const privateOnly=()=>page.evaluate(secret=>
    !JSON.stringify([location.href,document.title,history.state,sessionStorage,localStorage]).includes(secret),secret);
  const stored=id=>page.evaluate(id=>JSON.stringify(sessionStorage).includes(id),id);
  const lookup=()=>path+'/'+posts.at(-1).request_id;
  const once=(url,handler)=>page.route(u=>u.pathname===url,handler,{times:1});
  const response=(url,method='GET')=>page.waitForResponse(r=>new URL(r.url()).pathname===url&&r.request().method()===method);
  const press=async(button,url=path,method='GET')=>{
    const [res]=await Promise.all([response(url,method),button.press('Enter')]);
    await res.finished();await settle();
    return res;
  };
  const show=async()=>{
    const result=await press(open);
    await dialog.waitFor();await settle();
    return result.json();
  };
  const submit=()=>press(toggle,path,'POST');
  const inspect=()=>press(verify,lookup());
  const closed=async()=>{await dialog.waitFor({state:'hidden'});await settle();};
  const blocked=async control=>await control.isHidden()||await control.isDisabled()||await control.getAttribute('aria-disabled')==='true';
  const uncertain=async()=>await dialog.isVisible()&&!await blocked(verify)&&await blocked(toggle)&&
    await editor.inputValue()===draft&&await stored(posts.at(-1).request_id);
  const lastKnown=async()=>(await field('mode').innerText()).trim()==='状态待核对'&&
    (await field('note').innerText()).includes('上次读取')&&await preview.textContent()===original;
  const lose=async commit=>{
    let committed;
    await once(path,async route=>{
      if(commit)committed=await (await route.fetch()).json();
      await route.abort('failed');
    });
    await Promise.all([
      page.waitForEvent('requestfailed',r=>new URL(r.url()).pathname===path&&r.method()==='POST'),
      toggle.evaluate(button=>{button.click();button.click();})
    ]);
    await verify.waitFor();await settle();
    return committed;
  };

  await show();
  const committed=await lose(true),pause=posts[0];
  check('暂停已落盘但回执丢失，连点只提交一次，核对前不能重发',
    posts.length===1&&gets.length===1&&pause.paused&&committed.receipt.request_id===pause.request_id&&
    (await peer()).paused&&await uncertain()&&await privateOnly());
  check('写入回执丢失时显示状态待核对，保留的消息标明来自上次读取',await lastKnown());
  await once(lookup(),route=>route.fulfill({status:503,json:{error:'核对服务暂不可用'}}));
  const failure=await inspect();
  check('查询失败仍可继续核对，保留输入与请求编号',failure.status()===503&&posts.length===1&&
    await uncertain()&&!!await error.textContent());
  check('核对失败后继续标明状态待核对和上次读取的消息，避免误报自动处理',await lastKnown());
  await capture('queue-check-failed');
  await once(lookup(),async route=>{
    const packet=await (await route.fetch()).json();
    packet.receipt.paused=false;
    await route.fulfill({json:packet});
  });
  await inspect();
  check('核对回执开关值与原请求不符时不当作成功',posts.length===1&&await uncertain());
  const resolved=await (await inspect()).json();await closed();
  check('只读找回原暂停回执后清除待核对记录，不重复提交',
    same(resolved.receipt,committed.receipt)&&!await stored(pause.request_id)&&posts.length===1&&
    await active()==='task-queue-open'&&await editor.inputValue()===draft);

  await show();await lose(false);
  const missing=posts.at(-1);
  check('恢复请求没有送到服务时，必须先核对且服务仍暂停',
    !missing.paused&&posts.length===2&&await uncertain()&&(await peer()).paused);
  const absent=await (await inspect()).json();
  check('确认没有回执且版本未变后，开放同号重试并等待用户操作',
    absent.receipt===null&&absent.revision===missing.revision&&absent.paused&&
    !await blocked(toggle)&&posts.length===2&&await stored(missing.request_id));
  await capture('queue-same-id-retry');
  const retry=await (await submit()).json();await closed();
  check('手动重试使用原编号和全部原参数，实际只改变一次状态',
    posts.length===3&&same(posts[2],missing)&&retry.receipt.request_id===missing.request_id&&
    retry.revision===missing.revision+1&&!retry.paused&&!await stored(missing.request_id));

  await show();
  await once(path,async route=>{
    const packet=await (await route.fetch()).json();
    packet.receipt.request_id=pause.request_id;
    await route.fulfill({json:packet});
  });
  await submit();await verify.waitFor();await settle();
  const mismatched=posts.at(-1);
  check('写入回执混入另一次暂停编号，不会自动关闭或再次写入',
    posts.length===4&&mismatched.paused&&await uncertain()&&await privateOnly());
  await page.keyboard.press('Escape');await closed();
  await page.reload();await ready(first);
  const prior=gets.length,restored=await (await press(open,lookup())).json();
  await closed();
  check('关闭并刷新后再次打开，自动按原编号核对回执，未重复暂停',
    same(gets.slice(prior),[lookup()])&&restored.receipt.request_id===mismatched.request_id&&
    restored.paused&&!await stored(mismatched.request_id)&&posts.length===4&&await editor.inputValue()===draft);

  const stale=await show();
  // Apply the peer edit only after the browser has assembled the switch.
  // The service itself must reject the obsolete conversation revision.
  let changed,peerError;
  await once(path,async route=>{
    try{changed=await revise(newer,0);}
    catch(error){peerError=error;return route.fulfill({status:409,json:{error:'模拟修改未成功'}});}
    await route.continue();
  });
  const [readAgain,conflict]=await Promise.all([response(path),submit()]);
  if(peerError)throw peerError;
  await readAgain.finished();await settle();
  const rejected=posts.at(-1);
  check('邻页改动排队正文触发真实 409，自动读取新内容但不会恢复处理',
    conflict.status()===409&&posts.length===5&&rejected.revision===stale.revision&&
    changed.revision>stale.revision&&changed.paused&&same(await readAgain.json(),changed)&&
    await preview.textContent()===newer&&!await blocked(toggle)&&!await stored(rejected.request_id));
  await capture('queue-concurrent-edit');
  await lose(false);
  const outdated=posts.at(-1),latestQueue=await revise(latest,1);
  const advanced=await (await inspect()).json();
  check('未收到回执且对话版本已更新，不会按过期编号自动重试',
    advanced.receipt===null&&advanced.revision>outdated.revision&&same(advanced,latestQueue)&&
    advanced.paused&&posts.length===6&&!await stored(outdated.request_id));
  if(await dialog.isHidden())await show();
  check('新版本必须重新预览当前消息后才能继续',await preview.textContent()===latest&&!await blocked(toggle));
  const resumed=await (await submit()).json();await closed();
  check('明确恢复时使用新编号与当前版本，保留邻页改动和后续草稿',
    posts.length===7&&posts.at(-1).request_id!==outdated.request_id&&posts.at(-1).revision===advanced.revision&&
    !resumed.paused&&resumed.queued[0].content===latest&&await editor.inputValue()===draft);

  await show();
  // Hold the already completed read in the browser so navigating cannot just
  // abort the network request and hide a stale-response bug.
  await page.evaluate(path=>{
    const fetch=window.fetch;
    window.fetch=async(input,options)=>{
      if(new URL(input,location.href).pathname!==path)return fetch(input,options);
      window.fetch=fetch;
      const result=await fetch(input,{...options,signal:undefined});
      return new Promise(resolve=>{window.releaseQueueRead=()=>{delete window.releaseQueueRead;resolve(result);};});
    };
  },path);
  await refresh.click();await page.waitForFunction(()=>!!window.releaseQueueRead);
  await page.evaluate(id=>navigate('runs',id),other);await ready(other);
  check('离开任务时收起管理框并清除原任务文字',
    await dialog.isHidden()&&!(await dialog.textContent()).includes(secret)&&!await editor.inputValue());
  await press(open,otherPath);await dialog.waitFor();
  await field('close').focus();
  await page.evaluate(()=>releaseQueueRead());await settle();
  check('旧任务的迟到响应不会更换新任务的队列、正文或焦点',
    await active()==='task-queue-close'&&await dialog.isVisible()&&!await dialog.locator('[data-queue-number]').count()&&
    !(await dialog.textContent()).includes(secret)&&posts.length===7);
  await field('close').click();await closed();await page.goBack();await ready(first);
  const final=await show();
  check('返回原任务仍可检查最新队列，未发送草稿和消息均保留',
    !final.paused&&same(final.queued,latestQueue.queued)&&await preview.textContent()===latest&&await editor.inputValue()===draft);
  check('核对及恢复未发送其他请求，队列正文不进入地址、日志和浏览器存储',
    posts.length===7&&!unexpected.length&&!leaks.length&&await privateOnly());
}).catch(error=>{console.error(error);process.exitCode=1;});
