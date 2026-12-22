/* Repairs are exercised through the UI. An independent scoped HTTP client
 * makes concurrent edits and verifies the real list and bookmark versions. */
'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyReplyCollection}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-list-repair-faults',async({
  page,at,workspace,first,second,other,unique,open,close,dialog,check,settle,active,sizes,capture,
  previews,writes,downloads
})=>{
  const path='/api/reply-lists',library='/api/reply-library';
  const url=id=>path+'/'+id,preview=id=>url(id)+'/repair-preview',repair=id=>url(id)+'/repair';
  const box=name=>at('#reply-lists-'+name),list=name=>at('#reply-list-'+name);
  const panel=at('#list-repair-panel'),apply=at('#list-repair-apply'),verify=at('#list-repair-check');
  const refresh=at('#list-repair-refresh'),start=list('repair'),detail=list('detail'),error=box('error');
  const pick=n=>panel.locator('input[data-repair-position="'+n+'"]');
  const options=panel.locator('input[data-repair-position]');
  const row=id=>at('[data-reply-list-id="'+id+'"]');
  const blocked=async button=>!await button.isVisible()||await button.isDisabled()||
    await button.getAttribute('aria-disabled')==='true';
  const origin=page.url(),token=await page.evaluate(()=>state.meta.csrf_token);
  const peer=async(endpoint,data)=>{
    const response=await page.context().request.fetch(new URL(endpoint,origin).href,{
      method:data?'POST':'GET',data,headers:{'X-Agent-Workspace':workspace,'X-Agent-Token':token}
    });
    assert.equal(response.status(),200,endpoint+' '+await response.text());
    return response.json();
  };
  const record=async id=>(await peer(url(id))).item;
  const marks=async()=>(await peer(library)).items;
  const reference=({task_id,run_id,number,checkpoint_version,revision})=>
    ({task_id,run_id,number,checkpoint_version,revision});
  const create=async(title,items)=>{
    const id='rl-'+randomUUID();
    await peer(path,{id,title,revision:0,items:items.map(reference)});
    return id;
  };
  const flip=async item=>{
    const {task_id,run_id,number,revision}=item;
    const {mark}=await peer('/api/tasks/'+task_id+'/reply-marks',{run_id,number,revision,marked:!item.marked});
    return {...item,...mark};
  };
  const refs=await marks(),ref=id=>({...reference(refs.find(r=>r.run_id===id)),marked:true});
  const valid=ref(first),mainName='部分失效 · 签收检查',spareName='独立清单 · 保留原文';
  let parcel=ref(second),archive=ref(other);
  const main=await create(mainName,[parcel,valid,archive]),spare=await create(spareName,[valid]);
  const stale=await create('待改名 · 归档交付',[archive,parcel]),broken=await create('全部失效 · 运输复核',[parcel,archive]);
  const disputedName='同名清单 · 核对顺序',disputed=await create(disputedName,[archive,parcel]);
  const untouched=await record(spare);
  parcel=await flip(parcel);archive=await flip(await flip(archive));
  const initial=await record(main),initialMarks=await marks();
  const turns=async()=>Promise.all([first,other].map(async id=>{
    const {conversation:c,archive}=await peer('/api/tasks/'+id);
    return {archive,revision:c.revision,turns:c.turns.map(t=>[t.run_id,t.number,t.status,t.content,t.reply,
      t.checkpoint_version,t.event_seq,t.edit_revision])};
  }));
  const before=await turns();
  check('一份清单部分失效，另一份全部失效，原位置分别对应已取消和已重新添加的标记',
    same(initial.items.map(r=>r?.run_id||null),[null,first,null])&&same((await record(broken)).items,[null,null])&&
    !parcel.marked&&archive.marked&&initialMarks.length===2&&before[1].archive.archived);

  const reads=[],submissions=[],candidates=[],unexpected=[];
  const match=(r,endpoint)=>new URL(r.url()).pathname===endpoint;
  page.on('request',r=>{
    const {pathname,search}=new URL(r.url()),headers=r.headers();
    if(pathname!==path&&!pathname.startsWith(path+'/')){
      if(!['GET','HEAD'].includes(r.method()))unexpected.push(pathname);
      return;
    }
    if(search||headers['x-agent-workspace']!==workspace||headers['x-agent-token']!==token)unexpected.push('scope');
    if(r.method()==='GET')reads.push(pathname);
    else if(r.method()==='POST'&&pathname.endsWith('/repair-preview'))candidates.push([pathname,r.postDataJSON()]);
    else if(r.method()==='POST'&&pathname.endsWith('/repair'))submissions.push([pathname,r.postDataJSON()]);
    else unexpected.push(pathname);
  });
  const safe=async()=>!unexpected.length&&!writes.length&&!downloads.length&&!previews.length&&
    !await dialog.locator('#collection-markup,#wrong-repair').count()&&same(await record(spare),untouched);
  const exchange=async(endpoint,control,status=200)=>{
    const [res]=await Promise.all([page.waitForResponse(r=>match(r,endpoint)),
      typeof control==='function'?control():control.press('Enter')]);
    assert.equal(res.status(),status,endpoint);
    await res.finished();await settle();
    return res;
  };
  const begin=async()=>{await open();await exchange(path,box('open'));};
  const show=id=>exchange(url(id),row(id));
  const escape=async()=>{await page.keyboard.press('Escape');await settle();};
  const once=(endpoint,handler)=>page.route(u=>u.pathname===endpoint,handler,{times:1});
  const offline=endpoint=>once(endpoint,r=>r.fulfill({status:503,json:{error:'暂时无法读取 <img id=wrong-repair src=x>'}}));
  const corrupt=(endpoint,mutate)=>once(endpoint,async route=>{
    const res=await route.fetch();
    assert.equal(res.status(),200);
    const packet=await res.json();
    mutate(packet);
    await route.fulfill({json:packet});
  });
  // Complete the server request first. Defer only delivery to the UI, even
  // when the original controller has been aborted in the meantime.
  const hold=async(endpoint,control)=>{
    await page.evaluate(endpoint=>{
      const send=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!==endpoint)return send(url,options);
        window.fetch=send;
        const response=await send(url,{...options,signal:undefined});
        await new Promise(resolve=>{window.releaseRepair=()=>{delete window.releaseRepair;resolve();};});
        return response;
      };
    },endpoint);
    await control.press('Enter');
    await page.waitForFunction(()=>typeof window.releaseRepair==='function');
    return async()=>{await page.evaluate(()=>window.releaseRepair());await settle();};
  };
  const ready=async positions=>{
    await pick(positions[0]).waitFor();await settle();
    assert.deepEqual(await options.evaluateAll(inputs=>inputs.map(i=>[Number(i.dataset.repairPosition),i.checked])),
      positions.map(n=>[n,false]));
    assert(await blocked(apply));
  };
  const review=async(id,positions)=>{
    await exchange(preview(id),start);await ready(positions);
  };
  const refreshMain=async()=>{
    await exchange(preview(main),()=>exchange(url(main),refresh));
    await ready([1,3]);
  };
  const unresolved=async()=>{
    await verify.waitFor();await settle();
    assert(await verify.isEnabled()&&await blocked(apply));
  };
  const lose=async commit=>{
    await once(repair(main),async route=>{
      if(commit)assert.equal((await route.fetch()).status(),200);
      await route.abort('failed');
    });
    await Promise.all([page.waitForEvent('requestfailed',r=>match(r,repair(main))),apply.press('Enter')]);
    await unresolved();
  };
  const entry=(position,item)=>({position,...item});
  const request=(id,...items)=>[repair(id),{revision:1,items}];
  const firstRequest=request(main,entry(1,parcel),entry(3,archive));
  await sizes(1280,'light','100%',800);
  await begin();await show(main);
  const releasePreview=await hold(preview(main),start);
  await escape();await start.waitFor();await box('back').click();await show(spare);
  const spareText=await detail.innerText(),focus=await active();
  await releasePreview();
  check('读取候选时按 Esc 可退出，迟到的候选不会覆盖另一份清单、抢占焦点或自动修复',
    spareText.includes(spareName)&&await detail.innerText()===spareText&&await active()===focus&&
    !await panel.isVisible()&&!await start.isVisible()&&!submissions.length&&await safe());
  await box('back').click();await show(main);
  await offline(preview(main));await exchange(preview(main),start,503);await refresh.waitFor();
  check('候选服务暂不可用时只提供重新核对，未泄露失效回复摘要',
    await error.isVisible()&&await blocked(apply)&&!(await panel.innerText()).includes(unique)&&await safe());
  const unknown='不属于当前清单的内容';
  for(const [label,mutate] of [
    ['清单编号错配',p=>{p.id=spare;}],
    ['清单版本错配',p=>{p.revision++;}],
    ['重复位置',p=>{p.candidates[1].position=1;}],
    ['覆盖有效位置',p=>{p.candidates[0].position=2;}],
    ['无效执行版本',p=>{p.candidates[0].checkpoint_version=-1;}],
    ['无效标记状态',p=>{p.candidates[1].marked='false';}]
  ]){
    await corrupt(preview(main),packet=>{packet.candidates[0].before=unknown;mutate(packet);});
    await exchange(preview(main),()=>exchange(url(main),refresh));
    await error.waitFor();await settle();
    check(label+'的候选不会显示错误摘要或开放部分修复',
      await refresh.isVisible()&&await blocked(apply)&&!await options.count()&&
      !(await dialog.textContent()).includes(unknown)&&!submissions.length);
  }
  await capture('repair-preview-rejected');
  await refreshMain();
  check('重新核对只传原版本，未默认勾选，不改变清单、标记或来源',
    candidates.every(([u,data])=>u===preview(main)&&same(data,{revision:1}))&&
    same(await record(main),initial)&&same(await marks(),initialMarks)&&!submissions.length&&await safe());

  // The second chosen item now has a different bookmark revision, although
  // its visible state is the same. The first item must not be restored alone.
  await pick(3).check();await pick(1).check();
  archive=await flip(await flip(archive));
  const newer=await marks();
  await exchange(repair(main),apply,409);await refresh.waitFor();
  check('另一页来回切换归档回复标记，提交旧版本时整批拒绝，首条仍未恢复',
    same(submissions,[firstRequest])&&await error.isVisible()&&await blocked(apply)&&
    same(await marks(),newer)&&same(await record(main),initial)&&await safe());
  await capture('repair-mark-conflict');
  await refreshMain();
  const current=request(main,entry(1,parcel),entry(3,archive));
  await pick(1).check();await pick(3).check();
  await lose(false);
  const checksBefore=reads.length,previewsBefore=candidates.length;
  await exchange(url(main),verify);await refresh.waitFor();
  check('请求送达前断线，只读核对发现清单未变化，等待用户重新选择',
    same(submissions,[firstRequest,current])&&reads.length===checksBefore+1&&
    candidates.length===previewsBefore&&await blocked(apply)&&same(await record(main),initial)&&same(await marks(),newer));
  await refreshMain();
  await pick(1).check();await pick(3).check();
  await lose(true);
  const restored=await record(main),restoredMarks=await marks();
  const renewed={...parcel,revision:parcel.revision+1,marked:true};
  check('真实修复已提交，回执中断后只提供核对，不重复添加标记或递增已有版本',
    same(submissions,[firstRequest,current,current])&&restored.revision===2&&restored.title===mainName&&
    same(restored.items.map(reference),[renewed,valid,archive].map(reference))&&restoredMarks.length===3&&
    restoredMarks.every(r=>same(reference(r),reference([renewed,valid,archive].find(x=>x.run_id===r.run_id))))&&
    await safe());
  await capture('repair-receipt-lost');
  await offline(url(main));await exchange(url(main),verify,503);await unresolved();
  check('结果核对离线时保留核对按钮，未重试写入或读其他清单',
    await error.isVisible()&&submissions.length===3&&reads.at(-1)===url(main)&&await safe());
  await once(url(main),route=>route.fulfill({json:{item:untouched}}));
  await exchange(url(main),verify);await unresolved();
  check('核对收到另一份真实清单时保留原核对入口，未切换到错误内容',
    await error.isVisible()&&!await detail.isVisible()&&!(await panel.innerText()).includes(spareName)&&
    submissions.length===3&&await safe());
  await exchange(url(main),verify);await detail.waitFor();await settle();
  check('正确核对后打开原详情，顺序、归档记录与原有标记均保留',
    !await panel.isVisible()&&!await start.isVisible()&&await list('use').isEnabled()&&
    (await detail.innerText()).includes(mainName)&&(await list('items').locator('li').first().innerText()).includes(unique)&&
    !await detail.locator('[data-unavailable]').count()&&submissions.length===3&&
    same(await record(main),restored)&&same(await marks(),restoredMarks)&&await safe());

  await box('back').click();await show(stale);await review(stale,[1,2]);
  await pick(1).check();
  const changedTitle='另一页调整后的顺序';
  await peer(path,{id:stale,title:changedTitle,revision:1,items:[valid,archive].map(reference)});
  const changed=await record(stale);
  await exchange(repair(stale),apply,409);await refresh.waitFor();
  check('另一页改名并换序后不再允许修复旧清单，其他条目未受影响',
    submissions.length===4&&same(submissions.at(-1),request(stale,entry(1,archive)))&&
    await blocked(apply)&&same(await record(stale),changed)&&same(await marks(),restoredMarks));
  const previewCount=candidates.length;
  await exchange(url(stale),refresh);await detail.waitFor();await settle();
  check('重新核对发现清单已更新，仅展示新详情，未照搬旧选择或请求旧候选',
    (await detail.innerText()).includes(changedTitle)&&!await start.isVisible()&&
    candidates.length===previewCount&&submissions.length===4&&await safe());

  await box('back').click();
  check('返回目录能看到另一页的新名称，旧详情没有覆盖目录', (await row(stale).innerText()).includes(changedTitle));
  await show(broken);await review(broken,[1,2]);
  await pick(1).check();await pick(2).check();
  await corrupt(repair(broken),packet=>{packet.items[1].revision++;});
  const releaseReceipt=await hold(repair(broken),apply);
  try{
    const focusBefore=await active();
    await escape();
    assert(await panel.isVisible(),'提交期间 Esc 意外退出预览，之前的焦点 '+focusBefore+'，现在的焦点 '+await active());
    await page.keyboard.press('Enter');
    await apply.evaluate(el=>{el.click();el.click();});
    await settle();
    check('修复提交中 Esc 不能退出，多击和重复按键也只提交一次',
      submissions.length===5&&same(submissions.at(-1),request(broken,entry(1,renewed),entry(2,archive)))&&
      await panel.isVisible()&&await blocked(apply)&&await blocked(box('back'))&&
      (await record(broken)).revision===2&&same(await marks(),restoredMarks));
    await capture('repair-pending');
  }finally{await releaseReceipt();}
  await unresolved();
  check('回执中有一条最终标记版本错误，不能将整份修复报告为成功',
    await panel.isVisible()&&await error.isVisible()&&submissions.length===5&&await safe());
  const releaseCheck=await hold(url(broken),verify);
  await escape();await panel.waitFor({state:'hidden'});
  await close();await begin();await show(spare);
  const oldFocus=await active(),traffic=reads.length,posted=candidates.length;
  await releaseCheck();
  check('核对期间按 Esc 返回并切换清单，原请求迟到不抢焦点、重读或改写另一份清单',
    await detail.innerText()===spareText&&await active()===oldFocus&&reads.length===traffic&&
    candidates.length===posted&&submissions.length===5&&!await panel.isVisible());
  // The list ID, title, count and version all look like a successful repair.
  // Only checking the actual positions can tell this other edit apart.
  await box('back').click();await show(disputed);await review(disputed,[1,2]);
  await pick(1).check();await pick(2).check();
  await once(repair(disputed),route=>route.abort('failed'));
  await Promise.all([page.waitForEvent('requestfailed',r=>match(r,repair(disputed))),apply.press('Enter')]);
  await unresolved();
  await peer(path,{id:disputed,revision:1,title:disputedName,items:[renewed,archive].map(reference)});
  await exchange(url(disputed),verify);await detail.waitFor();
  check('请求丢失后另一页同名同版本但顺序不同，核对显示变化并采用最新顺序，不误报找回成功',
    submissions.length===6&&same(submissions.at(-1),request(disputed,entry(1,archive),entry(2,renewed)))&&
    (await list('items').locator('li').first().innerText()).includes(unique)&&
    /变化|变更|更改/.test(await box('status').innerText())&&await safe());
  const repaired=await record(broken);
  check('清单和标记版本与实际提交一致，原任务、归档、其余清单、浏览器存储与导出均未受影响',
    repaired.revision===2&&same(repaired.items.map(reference),[renewed,archive].map(reference))&&
    same(await record(main),restored)&&same(await record(stale),changed)&&same(await marks(),restoredMarks)&&
    same(await turns(),before)&&candidates.every(([u,b])=>[main,stale,broken,disputed].map(preview).includes(u)&&
      same(b,{revision:1}))&&await safe()&&await page.evaluate(words=>{
        const data=JSON.stringify([location.href,history.state,localStorage,sessionStorage]);
        return words.every(w=>!data.includes(w)&&!data.includes(encodeURIComponent(w)));
      },[mainName,spareName,changedTitle,unique,unknown]));
  await close();
});
