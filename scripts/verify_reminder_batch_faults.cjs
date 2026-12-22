/* Exercise ambiguous writes on the real loopback service. A separate page edits
 * a reminder without sharing the first page’s request interception or state. */
'use strict';
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reminder-batch-faults',async({page,first,at,check,settle,capture,sizes})=>{
  const batch='/api/task-reminders/batch',catalog='/api/task-reminders';
  const secret='PRIVATE-FOLLOWUP-417',markup='<img id=batch-risk src=x>';
  const dialog=at('#task-reminders-dialog'),entry=at('#workbench-reminders');
  const field=id=>at('#reminder-'+id),error=field('error'),status=field('status');
  const {workspace,token,ids}=await page.evaluate(async({first,secret,markup})=>{
    const agent=state.detail.run.snapshot.agent_profile,ids=[first];
    for(const goal of ['与库房复核签收日期','暂不调整的送货单']){
      const {run}=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,
        request_id:crypto.randomUUID(),clear_draft:false});
      ids.push(run.run_id);
    }
    const epoch=Math.floor(Date.now()/1000);
    for(const [i,id] of ids.entries()){
      await api('/api/tasks/'+id+'/reminder',{revision:0,status:'scheduled',
        due_at:epoch+(i-1)*86400-3600,note:secret+' '+(i+1)+' 📦\n'+markup});
    }
    navigate('workbench');
    return {workspace:state.workspaceId,token:state.meta.csrf_token,ids};
  },{first,secret,markup});
  const [,second,untouched]=ids;
  await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench'&&!state.selected);
  const peer=await page.context().newPage();
  await peer.goto(page.url());
  await peer.waitForFunction(workspace=>state.connected&&!state.busy&&state.workspaceId===workspace,workspace);
  await waitForFinishedTasks(peer,ids);
  const read=url=>peer.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const records=async()=>{
    const {items}=await read(catalog);
    assert.equal(items.length,ids.length);
    return Object.fromEntries(items.map(row=>[row.task_id,row.reminder]));
  };
  const editElsewhere=async(old,note)=>{
    const {revision,due_at}=old[second];
    const {reminder}=await peer.evaluate(({id,data})=>api('/api/tasks/'+id+'/reminder',data),
      {id:second,data:{revision,status:'scheduled',due_at:due_at+17,note}});
    assert.equal(reminder.revision,revision+1);
    return {...old,[second]:reminder};
  };
  const initial=await records();
  const posts=[],reads=[],unexpected=[],leaks=[];
  page.on('request',req=>{
    const {pathname,search}=new URL(req.url());
    const write=req.method()==='POST',headers=req.headers();
    if(req.url().includes(secret)||req.postData()?.includes(secret))leaks.push('request');
    if(write&&pathname===batch)posts.push(req.postDataJSON());
    else if(req.method()==='GET'&&pathname.startsWith(batch+'/'))reads.push(pathname);
    else if(!['GET','HEAD'].includes(req.method()))unexpected.push(pathname);
    if(pathname.startsWith(batch)&&(search||headers['x-agent-token']!==token||
       headers['x-agent-workspace']!==workspace))unexpected.push('scope');
  });
  page.on('console',m=>{if(m.text().includes(secret))leaks.push('console');});
  const safe=async()=>!leaks.length&&!unexpected.length&&!await at('#batch-risk').count()&&
    await page.evaluate(secret=>!JSON.stringify([location.href,document.title,history.state,
      localStorage,sessionStorage]).includes(secret),secret);
  const once=(path,handler)=>page.route(url=>url.pathname===path,handler,{times:1});
  const blocked=async button=>!await button.isVisible()||await button.isDisabled()||
    await button.getAttribute('aria-disabled')==='true';
  const double=button=>button.evaluate(b=>{b.click();b.click();});
  const receiptPath=attempt=>batch+'/'+attempt.request_id;
  const button=id=>field('batch-'+id),launch=field('batch');
  const box=id=>at('input[data-batch-reminder="'+id+'"]');
  const review=button('review'),submit=button('submit'),retry=button('retry');
  const verify=button('check'),undo=button('undo'),result=button('result');
  const date='2042-05-22T14:35',target=await page.evaluate(d=>new Date(d).getTime()/1000,date);
  const directory=async()=>{
    await at('#reminder-refresh[aria-busy=false]').waitFor();
    await launch.waitFor();
    await settle();
  };
  const open=async()=>{await entry.click();await directory();};
  const pick=async action=>{
    await launch.click();
    await button('view').waitFor();
    await box(first).check();
    await box(second).check();
    assert(!await box(untouched).isChecked());
    if(action==='complete')await button('complete').click();
    else await button('time').fill(date);
  };
  const prepare=async action=>{
    await pick(action);
    await review.click();
    await submit.waitFor();
    await settle();
  };
  const pending=async()=>{
    await verify.waitFor();
    await settle();
    assert(await verify.isEnabled()&&await blocked(retry)&&await blocked(submit));
    assert(!await result.isVisible());
  };
  const ready=async()=>{
    await result.waitFor();
    await settle();
    assert(await blocked(submit)&&await blocked(verify)&&await blocked(retry));
  };
  const response=async(path,control,method='GET')=>{
    const [res]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()===method),
      control.click()
    ]);
    await res.finished();await settle();
    return res;
  };
  const verifyRead=async(attempt,expected)=>{
    const count=posts.length,before=reads.length,path=receiptPath(attempt);
    const res=await response(path,verify);
    assert.equal(res.status(),expected);
    assert.deepEqual(reads.slice(before),[path]);
    assert.equal(posts.length,count);
  };
  const changed=async(before,action)=>{
    const after=await records();
    for(const id of [first,second]){
      const old=before[id],next=after[id];
      assert(Number.isSafeInteger(next.updated_at));
      assert.deepEqual(next,{...old,revision:old.revision+1,updated_at:next.updated_at,
        ...(action==='complete'?{status:'completed'}:action==='undo'?{status:'scheduled'}:{due_at:target})});
    }
    assert.deepEqual(after[untouched],initial[untouched]);
    return after;
  };
  const payload=(before,action)=>{
    const attempt=posts.at(-1);
    assert(attempt?.request_id);
    assert.deepEqual(attempt,{action,request_id:attempt.request_id,
      items:[first,second].map(task_id=>({task_id,revision:before[task_id].revision})),
      ...(action==='reschedule'?{due_at:target}:{})});
    return attempt;
  };
  const saved=id=>page.evaluate(id=>JSON.stringify(sessionStorage).includes(id),id);
  const offline=path=>once(path,route=>route.fulfill({status:503,json:{error:'离线，请稍后再试'}}));
  const disconnect=async(control,commit=false)=>{
    const count=posts.length;
    await once(batch,async route=>{
      if(commit){
        const res=await route.fetch();
        assert(res.ok(),'The service must commit before losing the reply');
      }
      await route.abort('failed');
    });
    await Promise.all([
      page.waitForEvent('requestfailed',r=>new URL(r.url()).pathname===batch),
      double(control)
    ]);
    await pending();
    assert.equal(posts.length,count+1);
    return posts.at(-1);
  };
  const conflict=async expected=>{
    const count=posts.length;
    const res=await response(batch,submit,'POST');
    assert.equal(res.status(),409);
    await directory();
    assert.equal(posts.length,count+1);
    assert.deepEqual(await records(),expected);
    assert.match(await status.innerText(),/整批未修改/);
    assert(!await saved(posts.at(-1).request_id));
  };

  await sizes(1280,'light','100%',800);
  await open();
  await pick('reschedule');
  await offline(catalog);
  const offlineReview=await response(catalog,review);
  await at('#reminder-error:not(:empty)').waitFor();
  check('核对所选提醒时离线，保留两条勾选和改期时间，未开放提交',
    offlineReview.status()===503&&await blocked(submit)&&await review.isEnabled()&&
    await box(first).isChecked()&&await box(second).isChecked()&&await button('time').inputValue()===date&&
    posts.length===0&&same(await records(),initial)&&await safe());

  // Exercise both sides of the preflight boundary. Neither conflict can
  // partially apply the first item when the second revision goes stale.
  const beforeReview=await editElsewhere(initial,'另一页在核对前改动了备注');
  await review.click();await directory();
  check('核对时发现另一页已改动第二条，返回最新目录且未发出批处理请求',
    (await status.innerText()).includes('整批未修改')&&!posts.length&&same(await records(),beforeReview));

  await prepare('complete');
  const beforeSubmit=await editElsewhere(beforeReview,'另一页在确认前补充了交付说明');
  await conflict(beforeSubmit);
  const rejected=payload(beforeReview,'complete');
  check('确认后另一页抢先更新，服务拒绝整批完成，第一条也未改动',
    posts.length===1&&await safe());
  await capture('reminder-batch-conflict');

  await prepare('reschedule');
  const attempted=await disconnect(submit);
  check('连续确认改期但请求未送达，只保留一个待核对编号，不显示成功',
    posts.length===2&&attempted.request_id!==rejected.request_id&&payload(beforeSubmit,'reschedule')===attempted&&
    await saved(attempted.request_id)&&same(await records(),beforeSubmit)&&await safe());
  const lookup=receiptPath(attempted);
  await offline(lookup);await verifyRead(attempted,503);await pending();
  check('结果核对遇到服务离线，禁止直接重发，保留原请求',
    !!(await error.innerText()).trim()&&await saved(attempted.request_id)&&posts.length===2);
  await capture('reminder-batch-offline');

  await page.keyboard.press('Escape');await directory();
  assert.match(await launch.innerText(),/核对批量结果/);
  const lookups=reads.length;
  await launch.click();await pending();
  check('离开待核对页再返回，不会自动核对或重发',
    reads.length===lookups&&posts.length===2&&await safe());
  await once(lookup,r=>r.fulfill({status:404,json:{error:'页面不存在'}}));
  await verifyRead(attempted,404);await pending();
  check('普通 404 不代表批次未受理，不能绕过核对直接重试',
    await saved(attempted.request_id)&&posts.length===2);
  await verifyRead(attempted,404);
  await retry.waitFor();
  check('只读核对确实未找到请求后才允许手动重试，尚无新写入',
    await retry.isEnabled()&&posts.length===2&&same(await records(),beforeSubmit));

  // Gate a real successful response, after its transaction has committed.
  const gate=Promise.withResolvers(),arrived=Promise.withResolvers();
  await once(batch,async route=>{
    const res=await route.fetch({timeout:10000});
    arrived.resolve(res.status());
    await gate.promise;
    await route.fulfill({response:res});
  });
  let rescheduled;
  const deadline=setTimeout(()=>arrived.reject(Error('未收到原请求的改期回执')),15000);
  try{
    await double(retry);
    const committed=await arrived.promise;
    assert(committed>=200&&committed<300,'原请求改期未受理');
    await settle();
    await page.keyboard.press('Escape');
    await dialog.evaluate(d=>{
      for(const id of ['back','close','batch-retry','batch-submit']){
        d.querySelector('#reminder-'+id)?.click();
      }
    });
    await settle();
    rescheduled=await changed(beforeSubmit,'reschedule');
    check('原请求改期已受理而回执仍在路上，重复按键、返回、关闭和 Esc 均不会离开或重发',
      posts.length===3&&same(posts.at(-1),attempted)&&await dialog.isVisible()&&
      await button('view').isVisible()&&!await result.isVisible()&&await blocked(retry)&&await blocked(submit));
    await capture('reminder-batch-pending');
  }finally{clearTimeout(deadline);gate.resolve();}
  await ready();
  check('明确重试后每条版本只递增一次，未选中项不变，成功后清除待核对状态',
    await undo.isEnabled()&&!await saved(attempted.request_id)&&same(await records(),rescheduled)&&await safe());

  await undo.click();await submit.waitFor();
  const beforeUndo=await editElsewhere(rescheduled,'另一页在撤销前重新安排了时间');
  await conflict(beforeUndo);
  const deniedUndo=posts.at(-1);
  check('撤销前第二条已被改动，整个撤销被拒绝，保留第一页改期及第二页新备注',
    posts.length===4&&same(deniedUndo,{action:'undo',original_id:attempted.request_id,request_id:deniedUndo.request_id})&&
    deniedUndo.request_id!==attempted.request_id);

  // A well-formed reply for a different operation must not be mistaken for
  // the receipt of this operation. The GET must also prove every item matches.
  await prepare('complete');
  let genuine;
  await once(batch,async route=>{
    const res=await route.fetch();assert(res.ok());
    genuine=(await res.json()).receipt;
    await route.fulfill({json:{receipt:{...genuine,request_id:attempted.request_id}}});
  });
  await double(submit);await pending();
  const completed=await changed(beforeUndo,'complete'),completion=payload(beforeUndo,'complete');
  check('完成回执的请求编号错配，即使数据已落盘也不误报成功或开放撤销',
    genuine.request_id===completion.request_id&&genuine.request_id!==attempted.request_id&&
    posts.length===5&&await blocked(undo)&&await saved(completion.request_id));
  await once(receiptPath(completion),route=>route.fulfill({json:{
    receipt:{...genuine,items:[genuine.items[0],genuine.items[0]]}
  }}));
  await verifyRead(completion,200);await pending();
  check('核对回执缺第二项且第一项重复，继续保留核对入口，不重发完成',
    await saved(completion.request_id)&&posts.length===5&&await safe());

  const countBeforeReload=reads.length;
  await page.reload();
  await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench');
  await open();
  assert.match(await launch.innerText(),/核对批量结果/);
  await launch.click();await pending();
  check('刷新后只恢复本工作空间的待核对入口，不自动查回执或补发完成',
    reads.length===countBeforeReload&&posts.length===5);
  await verifyRead(completion,200);await ready();
  check('真实回执核对通过后恢复结果和撤销入口，未写第二次',
    same(await records(),completed)&&await undo.isEnabled()&&!await saved(completion.request_id));

  await undo.click();await submit.waitFor();
  const undone=await disconnect(submit,true),restored=await changed(completed,'undo');
  check('撤销已受理但回执断线，只撤销原批次并保持待核对',
    posts.length===6&&same(undone,{action:'undo',request_id:undone.request_id,original_id:completion.request_id})&&
    undone.request_id!==completion.request_id&&await saved(undone.request_id));
  // After a reload there is no in-memory result panel to identify the set of
  // reminders being undone. Matching request IDs alone cannot attest to it.
  await page.reload();
  await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench');
  await open();await launch.click();await pending();
  const acceptedUndo=await read(receiptPath(undone));
  const receipt=structuredClone(acceptedUndo.receipt);
  assert.equal(receipt.items[1].task_id,second);
  receipt.items[1].task_id=untouched;
  await once(receiptPath(undone),r=>r.fulfill({json:{receipt}}));
  await verifyRead(undone,200);
  check('刷新后撤销回执的两个操作编号虽正确，夹入未选中的第三个任务仍拒绝确认',
    await verify.isVisible()&&!await result.isVisible()&&await saved(undone.request_id)&&posts.length===6);
  await verifyRead(undone,200);await ready();
  check('核对撤销只读取回执，未再写入或提供第二次撤销，未选中的提醒保持原状',
    same(await records(),restored)&&posts.length===6&&await blocked(undo)&&await safe());
  await capture('reminder-batch-undo-checked');
  await field('back').click();await directory();

  await prepare('complete');
  const unsent=await disconnect(submit);
  const forget=button('forget'),beforeForget=reads.length;
  await forget.click();await settle();
  check('放弃核对要求再次确认，首次点击不清除原编号或提交请求',
    await saved(unsent.request_id)&&await forget.isVisible()&&posts.length===7);
  await forget.click();await directory();
  check('明确放弃核对后允许重新选择，未调用写接口、未发送任务消息或泄漏备注',
    !await saved(unsent.request_id)&&!(await launch.innerText()).includes('核对批量结果')&&
    reads.length===beforeForget&&posts.length===7&&same(await records(),restored)&&await safe());

  // A quota failure leaves the pending request in this page's memory only.
  // A native unload prompt must protect it even after the dialog has closed.
  await prepare('complete');
  await page.evaluate(()=>{
    const set=Storage.prototype.setItem;
    window.restoreBatchStorage=()=>{
      Storage.prototype.setItem=set;
      delete window.restoreBatchStorage;
    };
    Storage.prototype.setItem=function(key,value){
      if(this===sessionStorage&&key.startsWith('agent-reminder-batch:')){
        throw new DOMException('fixture quota','QuotaExceededError');
      }
      return set.call(this,key,value);
    };
  });
  const volatile=await disconnect(submit,true),final=await changed(restored,'complete');
  check('存储配额耗尽时明确提示保留本页核对，未把待核对记录误报为已保存',
    posts.length===8&&!await saved(volatile.request_id)&&
    /无法保存|未能保存/.test(await status.innerText())&&await safe());
  await page.keyboard.press('Escape');await directory();
  assert.match(await launch.innerText(),/核对批量结果/);
  await field('close').click();await dialog.waitFor({state:'hidden'});
  const dismissed=Promise.withResolvers();
  page.once('dialog',async prompt=>{
    try{await prompt.dismiss();dismissed.resolve(prompt.type());}
    catch(e){dismissed.reject(e);}
  });
  const timeout=setTimeout(()=>dismissed.reject(Error('关闭目录后刷新没有触发离开保护')),5000);
  try{
    await page.evaluate(()=>setTimeout(()=>location.reload(),0));
    assert.equal(await dismissed.promise,'beforeunload');
  }finally{clearTimeout(timeout);}
  await page.evaluate(()=>window.restoreBatchStorage());
  await open();await launch.click();await pending();
  check('关闭提醒目录后刷新仍触发离开保护，取消刷新后内存中的原请求可继续核对',
    !await saved(volatile.request_id)&&posts.length===8);
  await verifyRead(volatile,200);await ready();
  await field('close').click();await dialog.waitFor({state:'hidden'});
  let extraPrompts=0;
  const accept=async prompt=>{extraPrompts++;await prompt.accept();};
  page.on('dialog',accept);
  try{await page.reload();}finally{page.off('dialog',accept);}
  await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench');
  await open();
  check('核对成功后解除离开保护，刷新不再提示或补写批次',
    extraPrompts===0&&!(await launch.innerText()).includes('核对批量结果')&&
    posts.length===8&&same(await records(),final)&&await safe());
  await peer.close();
});
