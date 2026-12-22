/* Restore older selections on a real disposable service. Only the UI page
 * sees injected faults. A separate client reads state and races the page. */
'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyReplyCollection}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-list-history-faults',async({
  page,at,workspace,first,second,other,unique,open,close,dialog,check,settle,active,sizes,capture,
  writes,previews,downloads
})=>{
  const path='/api/reply-lists',library='/api/reply-library';
  const url=id=>path+'/'+id,history=id=>url(id)+'/history',version=(id,n)=>history(id)+'/'+n;
  const restore=id=>history(id)+'/restore';
  const box=name=>at('#reply-lists-'+name),field=name=>at('#list-history-'+name);
  const start=at('#reply-list-history'),detail=at('#reply-list-detail'),error=box('error');
  const panel=field('panel'),preview=field('preview'),title=field('title'),apply=field('apply');
  const verify=field('check'),refresh=field('refresh'),back=box('back');
  const row=id=>at('[data-reply-list-id="'+id+'"]'),choose=n=>at('[data-list-version="'+n+'"]');
  const blocked=async b=>!await b.isVisible()||await b.isDisabled()||await b.getAttribute('aria-disabled')==='true';
  const focused=b=>b.evaluate(el=>document.activeElement===el);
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
  const refs=await marks();
  const ref=({task_id,run_id,number,revision,checkpoint_version})=>({task_id,run_id,number,revision,checkpoint_version});
  const save=(id,revision,title,ids)=>peer(path,{id,revision,title,
    items:ids.map(id=>ref(refs.find(r=>r.run_id===id)))});
  const main='rl-'+randomUUID(),spare='rl-'+randomUUID(),doomed='rl-'+randomUUID();
  const prior='原签收清单 <img id=history-title src=x>',middle='第二次复核',latest='当前跟进清单';
  const desired='签收记录 · 恢复后',changed='另一窗口调整了清单',unknown='WRONG-HISTORY-379';
  await save(main,0,prior,[second,other,first]);
  await save(main,1,middle,[first,second]);
  await save(main,2,latest,[first]);
  await save(spare,0,prior,[second]); // the original name is now taken
  await save(doomed,0,'临时清单 · 旧名称',[second]);
  await save(doomed,1,'临时清单 · 新名称',[first]);
  const original=await record(main),unchanged=await record(spare),initial=await peer(history(main));
  const turns=()=>Promise.all([first,other].map(async id=>{
    const {archive,conversation:c}=await peer('/api/tasks/'+id);
    return {archive,revision:c.revision,turns:c.turns.map(t=>[t.number,t.run_id,t.status,t.content,t.reply,
      t.checkpoint_version,t.edit_revision,t.event_seq])};
  }));
  const before=await turns();
  check('模拟清单已改名和换序两次，原名称被另一份清单占用',
    original.revision===3&&original.title===latest&&unchanged.title===prior&&before[1].archive.archived&&
    initial.last_restore===null&&same(initial.versions.map(v=>[v.revision,v.title]),[[2,middle],[1,prior]]));

  const reads=[],posts=[],unexpected=[];
  const matches=(r,endpoint)=>new URL(r.url()).pathname===endpoint;
  page.on('request',r=>{
    const {pathname,search}=new URL(r.url()),headers=r.headers();
    if(pathname!==path&&!pathname.startsWith(path+'/')){
      if(!['GET','HEAD'].includes(r.method()))unexpected.push(pathname);
      return;
    }
    if(search||headers['x-agent-workspace']!==workspace||headers['x-agent-token']!==token)unexpected.push('scope');
    if(r.method()==='GET')reads.push(pathname);
    else if(r.method()==='POST'&&[main,doomed].some(id=>pathname===restore(id)))posts.push([pathname,r.postDataJSON()]);
    else unexpected.push(pathname);
  });
  const sent=(id,revision,n,title,available)=>{
    const [endpoint,data]=posts.at(-1),{request_id}=data;
    return endpoint===restore(id)&&same(data,{revision,version:n,title,available,request_id})&&
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(request_id);
  };
  const safe=async()=>!unexpected.length&&!writes.length&&!previews.length&&!downloads.length&&
    !await dialog.locator('#collection-markup,#history-title,#history-error').count()&&
    !(await dialog.textContent()).includes(unknown)&&same(await record(spare),unchanged);
  const exchange=async(endpoint,control,status=200)=>{
    const [response]=await Promise.all([page.waitForResponse(res=>matches(res,endpoint)),
      typeof control==='function'?control():control.press('Enter')]);
    assert.equal(response.status(),status,endpoint);
    await response.finished();await settle();
    return response;
  };
  const once=(endpoint,handler)=>page.route(u=>u.pathname===endpoint,handler,{times:1});
  const offline=endpoint=>once(endpoint,r=>r.fulfill({status:503,json:{error:'稍后再试 <img id=history-error src=x>'}}));
  const corrupt=(endpoint,mutate)=>once(endpoint,async route=>{
    const res=await route.fetch();
    assert.equal(res.status(),200);
    const data=await res.json();
    mutate(data);
    await route.fulfill({json:data});
  });
  const pending=async()=>{
    await verify.waitFor();await settle();
    assert(await verify.isEnabled()&&await blocked(apply)&&await error.isVisible());
  };
  const stale=async()=>{
    await refresh.waitFor();await settle();
    assert(await refresh.isEnabled()&&await blocked(apply)&&await error.isVisible());
  };
  const begin=async id=>{
    await open();await exchange(path,box('open'));await exchange(url(id),row(id));
  };
  const review=async(id,n)=>{
    await exchange(version(id,n),choose(n));await preview.waitFor();await title.waitFor();await settle();
    assert(!await blocked(apply));
  };
  const escape=async()=>{await page.keyboard.press('Escape');await settle();};
  const reload=async()=>{
    await exchange(history(main),()=>exchange(url(main),refresh));await choose(1).waitFor();
    assert(!await preview.isVisible()&&await blocked(apply));
  };
  const lose=async(id,commit)=>{
    await once(restore(id),async route=>{
      if(commit)assert.equal((await route.fetch()).status(),200);
      await route.abort('failed');
    });
    await Promise.all([page.waitForEvent('requestfailed',r=>matches(r,restore(id))),apply.press('Enter')]);
    await pending();
  };
  // Deliberately ignore abort signals and release a completed response after
  // the user has moved to another version or list.
  const hold=async(endpoint,button)=>{
    await page.evaluate(endpoint=>{
      const send=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!==endpoint)return send(url,options);
        window.fetch=send;
        const response=await send(url,{...options,signal:undefined});
        await new Promise(resolve=>{window.releaseHistory=()=>{delete window.releaseHistory;resolve();};});
        return response;
      };
    },endpoint);
    await button.press('Enter');
    await page.waitForFunction(()=>typeof window.releaseHistory==='function');
    return async()=>{await page.evaluate(()=>window.releaseHistory());await settle();};
  };

  await sizes(1280,'light','100%',800);await begin(main);
  await offline(history(main));await exchange(history(main),start,503);await stale();
  check('历史目录离线时不能提交，保留原清单和重新核对入口',
    await panel.isVisible()&&!posts.length&&same(await record(main),original)&&await safe());
  for(const [label,mutate] of [
    ['清单编号不符',p=>{p.id=spare;}],
    ['当前版本不符',p=>{p.revision--;}],
    ['历史版本重复',p=>{p.versions[1].revision=p.versions[0].revision;}]
  ]){
    await corrupt(history(main),packet=>{packet.versions[0].title=unknown;mutate(packet);});
    await exchange(history(main),()=>exchange(url(main),refresh));await stale();
    check('目录'+label+'时不显示错配的旧名称或开放恢复',!posts.length&&await safe());
  }
  await reload();
  const releasePreview=await hold(version(main,1),choose(1));
  await escape();await choose(2).waitFor();await review(main,2);
  const edited='保留新预览中的输入',content=await preview.innerText();
  await title.fill(edited);await releasePreview();
  check('取消后迟到的第一版预览不会改写第二版内容、输入或焦点',
    await focused(title)&&await title.inputValue()===edited&&await preview.innerText()===content&&
    !posts.length&&await safe());
  await escape();await choose(2).waitFor();await escape();await start.waitFor();
  check('Esc 逐层退出预览和历史目录，未提交的输入不写入清单',
    await detail.isVisible()&&!await panel.isVisible()&&same(await record(main),original)&&!posts.length);
  await exchange(history(main),start);
  for(const [label,mutate] of [
    ['另一份清单',p=>{p.version.id=doomed;}],
    ['另一历史版本',p=>{p.version.revision=2;}],
    ['当前清单已更新',p=>{p.revision++;}],
    ['重复回复',p=>{p.version.items[1]=p.version.items[0];}],
    ['回复执行版本无效',p=>{p.version.items[1].checkpoint_version=-1;}]
  ]){
    await corrupt(version(main,1),packet=>{packet.version.items[0].before=unknown;mutate(packet);});
    await exchange(version(main,1),choose(1));await stale();
    check('预览收到'+label+'时拒绝使用错误内容且不写入',!posts.length&&await safe());
    await reload();
  }
  await review(main,1);await title.fill(desired);
  const {task_id,run_id,number,revision}=refs.find(r=>r.run_id===other);
  await peer('/api/tasks/'+task_id+'/reply-marks',{run_id,number,revision,marked:false});
  const frozen=await marks();
  await exchange(restore(main),apply,409);await stale();
  check('另一页撤销归档回复的标记，旧预览的可用位置作废，恢复整批拒绝',
    posts.length===1&&sent(main,3,1,desired,[1,2,3])&&same(await record(main),original)&&
    same(await peer(history(main)),initial)&&same(await marks(),frozen)&&await safe());
  await capture('history-availability-conflict');
  await reload();await review(main,1);
  assert.equal(await title.inputValue(),prior);
  await exchange(restore(main),apply,400);await error.waitFor();
  check('旧名称已被其他清单使用，保留原预览和更名操作，失效位置不参与提交',
    posts.length===2&&sent(main,3,1,prior,[1,3])&&await preview.isVisible()&&await title.inputValue()===prior&&
    await title.isEditable()&&same(await record(main),original)&&await safe());
  await capture('history-name-taken');
  await title.fill(desired);await lose(main,false);
  const readStart=reads.length;
  await exchange(history(main),verify);await stale();
  check('改名后请求送达前断线，核对只读历史并要求重新选择，不自动重发',
    posts.length===3&&sent(main,3,1,desired,[1,3])&&same(reads.slice(readStart),[history(main)])&&
    same(await record(main),original)&&same(await peer(history(main)),initial));
  await reload();await review(main,1);
  await title.fill(desired);await lose(main,true);
  const saved=await record(main),receipt=(await peer(history(main))).last_restore;
  check('真实提交后回执丢失，恢复顺序与原位置一致，未重新标记已失效的归档回复',
    posts.length===4&&sent(main,3,1,desired,[1,3])&&saved.title===desired&&saved.revision===4&&
    same(receipt,{id:main,revision:4,version:1,request_id:posts.at(-1)[1].request_id,title:desired,count:3})&&
    same(saved.items.map(r=>r?.run_id||null),[second,null,first])&&same(await marks(),frozen)&&await safe());
  await capture('history-unconfirmed');
  const beforeCheck=reads.length;
  await offline(history(main));await exchange(history(main),verify,503);await pending();
  check('核对离线时保留核对入口，未写入新版本或触发导出',
    posts.length===4&&same(await record(main),saved)&&await safe());
  for(const [label,mutate] of [
    ['清单不匹配',p=>{p.id=spare;}],
    ['恢复请求编号不合法',p=>{p.last_restore.request_id='missing';}],
    ['恢复版本与当前版本不符',p=>{p.last_restore.revision--;}]
  ]){
    await corrupt(history(main),mutate);
    await exchange(history(main),verify);await pending();
    check('结果核对遇到'+label+'，只允许继续核对',posts.length===4&&!await detail.isVisible()&&await safe());
  }
  await exchange(url(main),()=>exchange(history(main),verify));await detail.waitFor();
  check('核对完全一致才重新打开详情，四次失败和一次重查没有再次提交',
    same(reads.slice(beforeCheck),[...Array(5).fill(history(main)),url(main)])&&posts.length===4&&
    (await detail.innerText()).includes(desired)&&await detail.locator('[data-unavailable]').count()===1&&
    same(await record(main),saved)&&same(await marks(),frozen)&&await safe());

  await exchange(history(main),start);await review(main,2);
  await save(main,4,changed,[second]);
  const newState=await record(main);
  await exchange(restore(main),apply,409);await stale();
  check('另一页先更新清单，按旧当前版本提交收到冲突，未覆盖最新名称或顺序',
    posts.length===5&&sent(main,4,2,middle,[1,2])&&newState.revision===5&&
    same(await record(main),newState)&&(await peer(history(main))).last_restore===null);
  await reload();await choose(4).waitFor();await review(main,2);
  // This response is completely authentic and has the requested title,
  // version, count and order. Only its request ID belongs to another editor.
  const alternate=randomUUID();
  await once(restore(main),async route=>{
    const data={...route.request().postDataJSON(),request_id:alternate};
    await route.fulfill({json:await peer(restore(main),data)});
  });
  const release=await hold(restore(main),apply);
  try{
    await escape();
    assert(await panel.isVisible(),'提交期间 Esc 不能退出历史版本');
    await page.keyboard.press('Enter');
    await apply.evaluate(el=>{el.click();el.click();});
    await settle();
    check('恢复提交中 Esc、连按与多次点击不会重复写入或提前离开',
      posts.length===6&&sent(main,5,2,middle,[1,2])&&await blocked(apply)&&await blocked(back)&&
      await blocked(box('close'))&&await panel.isVisible()&&await safe());
    await capture('history-restore-pending');
  }finally{await release();}
  await pending();
  const otherWrite=await record(main);
  check('恢复回执来自另一请求，即使其他字段完全一致也不能确认本页提交',
    posts.length===6&&posts.at(-1)[1].request_id!==alternate&&otherWrite.revision===6&&
    (await peer(history(main))).last_restore.request_id===alternate&&await blocked(apply));
  await exchange(history(main),verify);await stale();
  check('核对发现另一页先完成同样的恢复，要求重新核对，不误报本页成功',
    posts.length===6&&await error.isVisible()&&same(await record(main),otherWrite)&&await safe());
  await capture('history-different-request');
  await reload();await choose(5).waitFor();

  // A delayed check should have no effect after leaving the modal, even
  // when the new list happens to share a title with an old version.
  await review(main,1);await title.fill('迟到的核对');await lose(main,false);
  const releaseCheck=await hold(history(main),verify);
  await escape();await close();await begin(spare);
  const text=await detail.innerText(),focus=await active(),total=reads.length;
  await releaseCheck();
  check('核对期间离开，迟到的结果不会抢焦点或覆盖另一份同名清单',
    text.includes(prior)&&await detail.innerText()===text&&await active()===focus&&
    !await panel.isVisible()&&posts.length===7&&reads.length===total&&await safe());

  await back.click();await exchange(url(doomed),row(doomed));
  await exchange(history(doomed),start);await review(doomed,1);
  await lose(doomed,false);
  await once(history(doomed),route=>route.fulfill({status:404,json:{error:'找不到资源'}}));
  await exchange(history(doomed),verify,404);await pending();
  check('一般 404 不代表清单已删除，不得误报成功或丢掉核对入口',
    posts.length===8&&sent(doomed,2,1,'临时清单 · 旧名称',[1])&&(await record(doomed)).revision===2);
  await peer(path,{id:doomed,revision:2,delete:true});
  await exchange(path,()=>exchange(history(doomed),verify,404));await row(main).waitFor();
  check('另一页删除清单后核对返回最新目录，不再显示或恢复旧内容',
    !await row(doomed).count()&&!await panel.isVisible()&&!await detail.isVisible()&&
    !(await dialog.textContent()).includes('临时清单 · 旧名称')&&posts.length===8&&
    (await peer(path)).items.length===2&&await safe());
  check('各次确认编号独立，浏览器未留存名称，不影响原任务、归档、标记或其他清单',
    new Set(posts.map(([,p])=>p.request_id)).size===posts.length&&same(await record(main),otherWrite)&&
    same(await turns(),before)&&same(await marks(),frozen)&&await safe()&&await page.evaluate(words=>{
      const data=JSON.stringify([location.href,history.state,localStorage,sessionStorage]);
      return words.every(w=>!data.includes(w)&&!data.includes(encodeURIComponent(w)));
    },[prior,desired,middle,changed,unique,unknown]));
  await close();
});
