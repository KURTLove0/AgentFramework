/* Faults use real marked replies and a disposable local service. Drop receipts
 * after commit and compare each recovery with an independent scoped reader. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {randomUUID}=require('node:crypto');
const {verifyReplyCollection}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-lists-faults',async({
  page,at,first,second,other,workspace,unique,check,settle,active,capture,open,close,
  dialog,rows,previews,writes,downloads,geometry,sizes
})=>{
  const collection=name=>at('#reply-collection-'+name);
  const pick=id=>at('input[data-collect-run="'+id+'"]');
  const selected=()=>collection('order').locator('[data-collected-run]')
    .evaluateAll(nodes=>nodes.map(el=>el.dataset.collectedRun));
  const begin=async ids=>{
    await open();await collection('start').click();
    for(const id of ids)await pick(id).check();
    await collection('review').click();await collection('preview').waitFor();await settle();
  };
  const origin=page.url(),token=await page.evaluate(()=>state.meta.csrf_token);
  const peer=async(path,data)=>{
    const response=await page.context().request.fetch(new URL(path,origin).href,{
      headers:{'X-Agent-Workspace':workspace,'X-Agent-Token':token},
      method:data?'POST':'GET',data
    });
    if(!response.ok())throw Error(path+' failed '+response.status()+' '+await response.text());
    return response.json();
  };
  const mark=async({task_id,run_id,number,revision},marked)=>{
    const result=await peer('/api/tasks/'+task_id+'/reply-marks',{run_id,number,revision,marked});
    return {...result.mark,task_id};
  };
  const ids=[second,other],name='到货清单 <img id=list-markup src=x> 🧾';
  const refs=(await peer('/api/reply-library')).items;
  const selection=ids.map(id=>{
    const {task_id,run_id,number,revision,checkpoint_version}=refs.find(row=>row.run_id===id);
    return {task_id,run_id,number,revision,checkpoint_version};
  });
  const clean=values=>page.evaluate(tokens=>{
    const meta=JSON.stringify([history.state,location.href,sessionStorage,localStorage]);
    return tokens.every(token=>!meta.includes(token)&&!meta.includes(encodeURIComponent(token)));
  },values);
  const path='/api/reply-lists',detail=id=>path+'/'+id;
  const lists=name=>at('#reply-lists-'+name),item=name=>at('#reply-list-'+name);
  const save=item('save'),editor=item('editor'),title=item('title'),submit=item('submit');
  const verify=item('check'),retry=item('retry'),copy=item('copy'),use=item('use');
  const alert=lists('error'),reload=lists('refresh'),entry=lists('open');
  const listing=id=>at('[data-reply-list-id="'+id+'"]'),lines=item('items').locator(':scope > li');
  const folder=()=>peer(path).then(r=>r.items),record=id=>peer(detail(id)).then(r=>r.item);
  const requests=[],posts=[];
  const samePath=(request,url)=>new URL(request.url()).pathname===url;
  page.on('request',request=>{
    const {pathname,search}=new URL(request.url());
    if(pathname!==path&&!pathname.startsWith(path+'/'))return;
    const headers=request.headers();
    requests.push({path:pathname,method:request.method(),search,
      workspace:headers['x-agent-workspace'],token:!!headers['x-agent-token']});
    if(request.method()==='POST')posts.push(request.postDataJSON());
  });
  const response=async(button,url=path,method='GET')=>{
    const [result]=await Promise.all([
      page.waitForResponse(r=>samePath(r,url)&&r.request().method()===method),button.click()
    ]);
    await result.finished();await settle();
    return result;
  };
  const once=(url,callback)=>page.route(u=>u.pathname===url,callback,{times:1});
  const fail=url=>once(url,r=>r.fulfill({status:503,json:{error:'无法读取 <img id=failure-marker src=x>'}}));
  const noMarkup=async()=>!await dialog.locator('#list-markup,#failure-marker,#collection-markup').count();
  const lost=async(button,commit)=>{
    let receipt;
    await once(path,async route=>{
      if(commit)receipt=(await (await route.fetch()).json()).item;
      await route.abort('failed');
    });
    await Promise.all([page.waitForEvent('requestfailed',req=>samePath(req,path)),button.click()]);
    await verify.waitFor();await settle();
    return receipt;
  };
  const safe=()=>!previews.length&&!writes.length&&!downloads.length;
  const compact=async(stage,button)=>{
    await sizes(1024,'dark','200%',600);
    const bounds=await button.evaluate(el=>{
      const panel=el.closest('dialog'),section=el.closest('.structured-dialog-form');
      const body=section.querySelector('.dialog-body'),foot=section.querySelector('.dialog-foot');
      const visible=[panel,section,body,foot,...section.querySelectorAll('button,[role="alert"]')]
        .filter(node=>node?.getClientRects().length);
      const inside=node=>{
        const r=node.getBoundingClientRect();
        return r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
      };
      const box=el.getBoundingClientRect();
      return {width:innerWidth,height:innerHeight,bodyHeight:body?.clientHeight,
        inside:visible.every(n=>body?.contains(n)&&n!==body||inside(n)),
        overlap:body?.getBoundingClientRect().bottom>foot?.getBoundingClientRect().top+1,
        overflow:visible.filter(n=>n.scrollWidth>n.clientWidth+2).map(n=>n.id||n.tagName),
        clickable:el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))};
    });
    geometry.push({stage,theme:'dark',scale:'200%',...bounds});
    await capture(stage+'-compact');
    const valid=bounds.clickable&&bounds.inside&&!bounds.overlap&&bounds.bodyHeight>=100&&!bounds.overflow.length;
    if(!valid)console.error(geometry.at(-1));
    check(stage+' 在 1024 × 600 双倍字号下仍可阅读，操作区可直接点击',valid);
    await sizes(1280,'light','100%',800);
  };
  const beginLists=async()=>{await open();await response(entry);};
  const readItem=id=>response(listing(id),detail(id));
  const staleSession=async url=>{
    await once(url,r=>r.fulfill({status:403,json:{error:'页面会话已失效'}}));
    await once('/api/session',async route=>{
      const session=await (await route.fetch()).json();
      await route.fulfill({json:{...session,principal:'other-reader'}});
    });
  };
  // Let a browser response finish after the original request was cancelled.
  const hold=async(button,url)=>{
    await page.evaluate(path=>{
      const original=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!==path)return original(url,options);
        window.fetch=original;
        const result=await original(url,{...options,signal:undefined});
        return new Promise(resolve=>{window.releaseReplyList=()=>{
          delete window.releaseReplyList;resolve(result);
        };});
      };
    },url);
    await button.click();await page.waitForFunction(()=>!!window.releaseReplyList);
    return async()=>{await page.evaluate(()=>releaseReplyList());await settle();};
  };

  // A save can commit even though the browser receives no response.
  await begin(ids);await collection('sources').check();await save.click();await editor.waitFor();
  await title.fill(name);
  check('填写清单名称时不写入，服务器仍无清单',!posts.length&&!(await folder()).length&&safe());
  const created=await lost(submit,true);
  const original=posts[0],id=created.id;
  check('保存只提交名称和有序的版本引用，不发送回复正文、预览或来源选项',
    posts.length===1&&same(original,{id,revision:0,title:name,items:selection})&&
    created.revision===1&&created.count===2&&safe());
  check('保存回执丢失后保留本次输入，未开放直接重发',
    await title.inputValue()===name&&await verify.isEnabled()&&await retry.isHidden()&&await noMarkup());
  await fail(detail(id));const failedCheck=await response(verify,detail(id));await alert.waitFor();
  check('服务暂时不可用时仍可只读核对，错误文字未渲染成网页',
    failedCheck.status()===503&&posts.length===1&&await verify.isEnabled()&&
    await retry.isHidden()&&await noMarkup());
  await capture('list-save-recovery');
  await compact('list-save-recovery',verify);
  const verified=await response(verify,detail(id));await save.waitFor();
  const stored=(await verified.json()).item;
  check('只读核对已提交的清单，选择顺序、版本与存储一致',
    stored.id===id&&stored.revision===1&&stored.title===name&&posts.length===1&&
    same(stored.items.map(row=>row.run_id),ids)&&same(await selected(),ids)&&await noMarkup());
  check('手工保存不触发导出，名称与回复摘要未写入网页地址或浏览器存储',
    safe()&&await clean([name,unique]));

  // Change the same list in an independent client before submitting here.
  const mine='待交付清单（本页）',peerItems=selection.slice().reverse();
  await save.click();await title.fill(mine);
  const peerSaved=await peer(path,{...original,revision:1,items:peerItems});
  const conflict=await response(submit,path,'POST');await alert.waitFor();
  check('另一窗口调整顺序后，当前窗口的旧版本保存被拒绝，名称和选择仍在',
    peerSaved.item.revision===2&&conflict.status()===409&&posts.length===2&&posts[1].revision===1&&
    await title.inputValue()===mine&&same(await selected(),ids)&&await copy.isEnabled());
  await capture('list-version-conflict');
  await lost(copy,false);
  const duplicate=posts[2],newId=duplicate.id;
  check('另存副本在请求送达前断线，使用新编号且未改动原清单',
    newId!==id&&same(duplicate,{...original,id:newId,title:mine})&&
    same((await record(id)).items.map(r=>r.run_id),ids.slice().reverse())&&(await folder()).length===1);
  const missing=await response(verify,detail(newId));await retry.waitFor();
  check('确认新编号尚未写入后才允许重试，核对过程未发起写入',
    missing.status()===404&&posts.length===3&&await retry.isEnabled());
  const copied=await response(retry,path,'POST');await save.waitFor();
  check('重试副本严格沿用原请求，两个版本和两种排列顺序均独立保留',
    copied.ok()&&posts.length===4&&same(posts[3],duplicate)&&(await folder()).length===2&&
    (await record(id)).revision===2&&same((await record(newId)).items.map(r=>r.run_id),ids)&&safe());
  await close();

  await open();await fail(path);await response(entry);await alert.waitFor();
  check('清单目录初次加载失败可手动刷新，没有沿用上次名称',
    await reload.isEnabled()&&!await listing(id).count()&&!await listing(newId).count()&&posts.length===4);
  const recovered=await response(reload);await listing(id).waitFor();
  const catalog=(await recovered.json()).items;
  check('目录只获取清单摘要，含标签的名称按字面显示',
    catalog.length===2&&catalog.every(row=>same(Object.keys(row).sort(),['count','id','revision','title','updated_at']))&&
    (await listing(id).textContent()).includes(name)&&await noMarkup());
  await fail(detail(id));await readItem(id);await alert.waitFor();
  check('读取清单详情失败不会启用未核对的回复',
    await reload.isEnabled()&&(!await use.isVisible()||await use.isDisabled())&&safe());
  await response(reload,detail(id));await use.waitFor();
  check('重试详情读取原编号的最新顺序，没有触发保存或变更标记',
    await lines.count()===2&&(await lines.nth(1).textContent()).includes(unique)&&
    await use.isEnabled()&&posts.length===4&&await noMarkup()&&safe());
  const marker='不属于这份清单的文字';
  for(const [label,mutate] of [
    ['编号不一致',entry=>{entry.id=newId;}],
    ['条数不一致',entry=>{entry.count++;}],
    ['重复回复',entry=>{entry.items[1]=entry.items[0];}],
    ['运行版本无效',entry=>{entry.items[0].checkpoint_version=-1;}]
  ]){
    await once(detail(id),async route=>{
      const packet=await (await route.fetch()).json();
      packet.item.items[0].before=marker;
      mutate(packet.item);
      await route.fulfill({json:packet});
    });
    await response(reload,detail(id));await alert.waitFor();
    check(label+'的详情不能带入整理，也不会展示未核实的文字',
      !(await dialog.textContent()).includes(marker)&&(!await use.isVisible()||await use.isDisabled())&&safe());
    await response(reload,detail(id));await use.waitFor();
  }
  await close();
  await beginLists();await listing(id).waitFor();
  const release=await hold(listing(id),detail(id));await close();
  check('读取详情期间关闭清单，原窗口不再保留正文',await dialog.evaluate(d=>!d.textContent));
  await beginLists();await readItem(newId);await use.waitFor();
  const opened=await item('detail').textContent(),focus=await active();
  await release();
  check('迟到的旧清单详情不会覆盖新窗口的名称、顺序和焦点',
    opened.includes(mine)&&await item('detail').textContent()===opened&&
    (await lines.first().textContent()).includes(unique)&&await active()===focus);
  await item('delete').click();await item('confirm').waitFor();
  check('删除需要单独确认，点击删除入口尚未写入',posts.length===4&&(await folder()).length===2);
  const deleted=await lost(item('confirm'),true);
  check('删除成功但回执中断仍可核对，单次删除只提交编号和原版本',
    deleted.id===newId&&deleted.deleted&&posts.length===5&&same(posts[4],{id:newId,revision:1,delete:true})&&
    await verify.isEnabled());
  await once(detail(newId),route=>route.fulfill({status:404,json:{error:'找不到这个工作空间'}}));
  await response(verify,detail(newId));await alert.waitFor();
  check('其他原因的 404 不能当作已删除回执，也不能触发写入重试',
    await verify.isVisible()&&await verify.isEnabled()&&await retry.isHidden()&&posts.length===5);
  const gone=await response(verify,detail(newId));await listing(id).waitFor();
  check('只读核对已删除的副本，保留原清单和全部标记',
    gone.status()===404&&posts.length===5&&await listing(newId).isHidden()&&
    same((await folder()).map(row=>row.id),[id])&&(await peer('/api/reply-library')).items.length===3&&safe());
  await close();

  // A malformed acknowledgement still requires reading the exact references,
  // even when the ID, title, revision and count on the server all look right.
  await beginLists();await readItem(id);await use.click();await save.click();
  const disputed='清单顺序复核';
  await title.fill(disputed);
  await once(path,async route=>{
    const body=route.request().postDataJSON();
    const {item}=await peer(path,{...body,items:body.items.slice().reverse()});
    await route.fulfill({json:{item:{...item,count:item.count+1}}});
  });
  await response(submit,path,'POST');await verify.waitFor();
  check('回执数量与保存请求不符时保留核对入口',
    posts.length===6&&same(posts.at(-1).items,peerItems)&&await title.inputValue()===disputed);
  await response(verify,detail(id));await alert.waitFor();
  check('核对发现同名同版本的顺序不同，不误报保存成功，也不重发旧选择',
    posts.length===6&&await editor.isVisible()&&await retry.isHidden()&&
    same(await selected(),ids.slice().reverse())&&same((await record(id)).items.map(r=>r.run_id),ids));
  await close();

  // A peer edits an open deletion confirmation. Returning should read the
  // catalog again, not reveal the obsolete detail behind the confirmation.
  const side={...original,id:'rl-'+randomUUID(),title:'临时转运清单'};
  await peer(path,side);
  await beginLists();await readItem(side.id);await item('delete').click();
  const renamed=await peer(path,{...side,title:'临时转运清单（已修订）',revision:1});
  const staleDelete=await response(item('confirm'),path,'POST');await alert.waitFor();
  check('删除确认期间清单更新时拒绝旧请求，不删除他处保存的新版本',
    staleDelete.status()===409&&posts.length===7&&posts.at(-1).revision===1&&
    await item('confirm').isDisabled()&&(await record(side.id)).revision===2);
  await response(lists('back'));await listing(side.id).waitFor();
  check('从删除冲突返回后重读目录名称，不显示过期的清单详情',
    (await listing(side.id).textContent()).includes(renamed.item.title)&&
    await item('detail').isHidden()&&posts.length===7);
  await readItem(side.id);await item('delete').click();
  const committed=await lost(item('confirm'),true);
  const releaseDelete=await hold(verify,detail(side.id));
  await response(lists('back'));await readItem(id);await use.waitFor();
  const afterReturn=requests.length;
  await releaseDelete();
  check('返回后到达的删除核对结果不会覆盖已打开的另一份清单',
    committed.deleted&&committed.revision===3&&posts.length===8&&requests.length===afterReturn&&
    await item('detail').isVisible()&&(await item('detail').textContent()).includes(disputed)&&safe());
  await close();

  await beginLists();await readItem(id);await use.click();await save.click();
  const removed=await mark(selection[0],false);
  await title.fill('版本已过期的清单');
  const outdated=await response(submit,path,'POST');await alert.waitFor();
  check('整理期间撤销标记，保存按原位置指出冲突，不覆盖最新版本',
    outdated.status()===409&&(await outdated.json()).item_position===1&&posts.length===9&&
    same(await selected(),ids)&&(await record(id)).revision===3);
  await close();
  await beginLists();await readItem(id);await use.waitFor();
  const invalid=at('#reply-list-items > li[data-unavailable]');
  check('已撤标的一行保留占位和原顺序，详情不展示失效回复摘要',
    await lines.count()===2&&await invalid.count()===1&&await lines.first().getAttribute('data-unavailable')!==null&&
    !(await item('detail').textContent()).includes(unique)&&same((await record(id)).items.map(r=>r?.run_id||null),[null,other]));
  const fresh=await mark(removed,true);await response(reload,detail(id));
  check('取消后恢复标记仍不能自动采用新版本，需要主动重新选取',
    fresh.revision===selection[0].revision+2&&await invalid.count()===1&&
    !(await item('detail').textContent()).includes(unique)&&await use.isEnabled()&&safe());
  await capture('list-unavailable');
  await compact('list-unavailable',use);
  await use.click();await save.waitFor();
  check('打开部分有效的清单仅选中可用回复，不自动重写原清单或附带来源',
    same(await selected(),[other])&&!await collection('sources').isChecked()&&
    posts.length===9&&(await record(id)).count===2&&safe());
  await save.click();await editor.waitFor();
  check('更新前提示不可用项，关闭编辑不会移除已保存的位置',
    /不可用|失效|无法读取|无法使用/.test(await lists('view').innerText())&&posts.length===9);
  await close();
  await mark(selection[1],false);await mark(fresh,false);
  await mark(refs.find(r=>r.run_id===first),false);
  await beginLists();await readItem(id);await settle();
  check('全部标记取消后仍可查看原清单，所有位置标为不可用且禁止整理空清单',
    same(await rows(),[])&&await invalid.count()===2&&await use.isDisabled()&&
    await item('delete').isEnabled()&&same((await record(id)).items,[null,null]));
  await close();

  await open();const requestsBefore=requests.length;
  await staleSession(path);const denied=await response(entry);await dialog.waitFor({state:'hidden'});
  check('刷新会话时身份已变，不向新账号重发读取，原窗口内容已清空',
    denied.status()===403&&requests.length===requestsBefore+1&&!await dialog.textContent()&&safe());
  await beginLists();await listing(id).waitFor();
  check('恢复原账号可重新读取，所有清单请求都携带当前空间和会话令牌',
    requests.every(r=>r.token&&r.workspace===workspace&&!r.search)&&posts.length===9&&
    await clean([name,mine,disputed,unique])&&safe());
  const target=await page.evaluate(async()=>{
    const item=await api('/api/workspaces',{name:'物资管理',business:'到货',scenario:'复核',description:'临时',revision:0});
    await loadWorkspaces();return item.id;
  });
  await hold(listing(id),detail(id));
  await page.evaluate(id=>{void switchWorkspace(id);},target);
  await page.waitForFunction(id=>typeof state!=='undefined'&&state.connected&&!state.busy&&
    state.workspaceId===id&&state.view==='workbench',target);
  await page.evaluate(()=>navigate('runs'));
  await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending);
  await beginLists();
  check('详情读取期间切换真实工作空间，目录、地址和浏览器存储均不带入原清单',
    requests.at(-1).workspace===target&&requests.at(-1).token&&
    !await at('[data-reply-list-id]').count()&&!(await dialog.textContent()).includes(disputed)&&
    await clean([name,mine,disputed,unique])&&safe()&&posts.length===9);
  await close();
}).catch(error=>{console.error(error);process.exitCode=1;});
