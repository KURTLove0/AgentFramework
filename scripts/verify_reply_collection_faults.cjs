/* Cross-task export failures against isolated mock replies and real mark revisions. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyReplyCollection}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-collection-faults',async({
  page,at,first,second,other,turns,workspace,unique,check,settle,active,capture,open,close,
  dialog,endpoint,field,path,read,rows,previews,writes,downloads
})=>{
  const control=name=>at('#reply-collection-'+name),start=control('start'),review=control('review');
  const preview=control('preview'),cancel=control('cancel'),edit=control('edit'),text=control('text');
  const error=control('error'),status=control('status'),copy=control('copy'),download=control('download');
  const sources=control('sources'),pick=id=>at('input[data-collect-run="'+id+'"]');
  const row=id=>at('[data-collected-run="'+id+'"]');
  const onlySecondStale=async()=>await row(second).getAttribute('aria-invalid')==='true'&&
    await row(other).getAttribute('aria-invalid')!=='true';
  const selected=()=>control('order').locator('[data-collected-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectedRun));
  const begin=async ids=>{
    await open();await start.click();
    for(const id of ids)await pick(id).check();
    await review.click();await preview.waitFor();await settle();
  };
  const request=async()=>{
    const [response]=await Promise.all([page.waitForResponse('**'+endpoint),preview.click()]);
    await response.finished();await cancel.waitFor({state:'hidden'});await settle();
    return response;
  };
  const inaccessible=async()=>await text.isHidden()&&await copy.isHidden()&&await download.isHidden()&&
    !downloads.length&&!writes.length;
  // A transport may deliver a result even after its AbortSignal was cancelled.
  // Hold an actual response rather than replaying a fabricated preview.
  const hold=async()=>{
    await page.evaluate(path=>{
      const original=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!==path)return original(url,options);
        window.fetch=original;
        const result=await original(url,{...options,signal:undefined});
        return new Promise(resolve=>{window.releaseCollection=()=>{
          delete window.releaseCollection;resolve(result);
        };});
      };
    },endpoint);
    await preview.press('Enter');await cancel.waitFor();await page.waitForFunction(()=>!!window.releaseCollection);
  };
  const release=async()=>{await page.evaluate(()=>releaseCollection());await settle();};

  const ids=[second,other],bodies=turns.map(turn=>turn.reply.content||turn.reply.answer);
  // Only expire the request under test. The background operation-status poll
  // can otherwise refresh the shared token between the denial and the retry.
  const expireOnce=target=>page.route(url=>url.pathname===target,route=>
    route.continue({headers:{...route.request().headers(),'x-agent-token':'expired-page-token'}}),{times:1});
  const changedIdentity=async target=>{
    await expireOnce(target);
    await page.route('**/api/session',async route=>{
      const session=await (await route.fetch()).json();
      await route.fulfill({json:{...session,principal:'other-user'}});
    },{times:1});
  };
  // An old page must not accept another user's replies after a restart.
  await changedIdentity(path);
  const [listDenied]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path),open()]);
  await field('retry').waitFor();
  check('读取标记时身份已变，原窗口不加载新身份的回复',listDenied.status()===403&&same(await rows(),[]));
  await expireOnce(path);
  await field('retry').click();await dialog.locator('[data-reply-open]').first().waitFor();
  check('恢复原身份后允许重新读取，不自动导出',same(await rows(),[other,second,first])&&!previews.length);
  // Older services still provide the original lookup and jump-to-reply rows,
  // but those rows do not have a frozen version suitable for export.
  const legacy=()=>page.route(url=>url.pathname===path,async route=>{
    const packet=await (await route.fetch()).json();
    for(const item of packet.items){delete item.checkpoint_version;delete item.has_sources;}
    await route.fulfill({json:packet});
  },{times:1});
  const refresh=()=>read(()=>field('refresh').click());
  await legacy();await refresh();
  check('旧版列表仍可阅读和跳转，版本不完整时隐藏导出入口',same(await rows(),[other,second,first])&&
    await dialog.locator('[data-reply-open]').first().isEnabled()&&await start.isHidden());
  await refresh();await start.click();await legacy();await refresh();
  check('挑选过程中读到旧版列表时本页不可勾选，没有自动提交',
    await pick(first).isDisabled()&&await control('page').isDisabled()&&await review.isDisabled()&&!previews.length);
  await close();
  await begin(ids);
  const failure='暂时无法读取 <img id=collection-error>';
  await page.route('**'+endpoint,route=>route.fulfill({status:503,json:{error:failure}}),{times:1});
  await request();await error.waitFor();
  check('服务暂不可用时保留顺序和重试入口，错误文字不能生成图片',
    same(await selected(),ids)&&await preview.isEnabled()&&await inaccessible()&&!await dialog.locator('img').count());
  const expected=previews.at(-1).body;
  const attempts=previews.length;
  await page.route('**'+endpoint,async route=>{
    await route.fetch();
    await route.abort('failed');
  },{times:1});
  await Promise.all([page.waitForEvent('requestfailed',r=>new URL(r.url()).pathname===endpoint),preview.click()]);
  await cancel.waitFor({state:'hidden'});await error.waitFor();await settle();
  check('读取完毕后连接中断不自动重发，也不开放不完整的预览',
    previews.length===attempts+1&&same(previews.at(-1).body,expected)&&same(await selected(),ids)&&
    await preview.isEnabled()&&await inaccessible());
  const marker='不属于当前选择的正文';
  for(const [label,change] of [
    ['次序',p=>p.items.reverse()],
    ['条数',p=>p.items.pop()],
    ['任务',p=>p.items[1].task_id=first],
    ['运行',p=>p.items[1].run_id=first],
    ['轮次',p=>p.items[1].number++],
    ['标记版本',p=>p.items[1].revision++],
    ['执行版本',p=>p.items[1].checkpoint_version++],
    ['来源选项',p=>p.sources=!p.sources],
    ['正文类型',p=>p.markdown=[marker]],
    ['正文大小',p=>p.markdown=marker+'字'.repeat(1400000)],
    ['空正文',p=>p.markdown=' \n ']
  ]){
    await page.route('**'+endpoint,async route=>{
      const packet={...route.request().postDataJSON(),markdown:marker};
      change(packet);await route.fulfill({json:packet});
    },{times:1});
    await request();await error.waitFor();
    check('成功响应的'+label+'不符时拒绝整份预览，未暴露正文或改变选择',
      !(await dialog.textContent()).includes(marker)&&await inaccessible()&&same(await selected(),ids)&&
      same(previews.at(-1).body,expected)&&await preview.isEnabled());
  }

  await sources.check();
  const before=previews.length;
  await hold();
  await preview.evaluate(el=>el.click());await settle();
  check('在途重复激活只提交一次，不提前开放复制和下载',previews.length===before+1&&
    previews.at(-1).body.sources&&await inaccessible());
  await cancel.click();await settle();
  check('取消准备保留已选回复，允许继续调整',same(await selected(),ids)&&
    await inaccessible()&&await preview.isEnabled());
  await row(other).locator('[data-collect-move="remove"]').click();
  await request();await text.waitFor();
  const single=await text.textContent();
  await release();
  check('取消的跨任务响应迟到时不覆盖单条预览，也不带回已移除的来源',
    single.includes(bodies[1])&&!single.includes(bodies[2])&&!previews.at(-1).body.sources&&
    await text.textContent()===single&&!downloads.length);

  await page.evaluate(()=>{
    window.copyAttempts=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async value=>{copyAttempts.push(value);throw Error('denied');}
    }});
  });
  await copy.press('Enter');await page.waitForFunction(()=>document.activeElement.id==='reply-collection-text');
  check('剪贴板拒绝访问时只选中当前预览全文，便于手动复制',
    await page.evaluate(()=>getSelection().toString())===single&&same(await page.evaluate(()=>copyAttempts),[single])&&
    !downloads.length);
  await page.evaluate(()=>{
    navigator.clipboard.writeText=value=>new Promise(resolve=>{
      copyAttempts.push(value);window.finishCopy=resolve;
    });
  });
  await copy.press('Enter');await page.waitForFunction(()=>!!window.finishCopy);
  await copy.evaluate(el=>el.click());await settle();
  check('重复点击复制没有创建额外的在途请求',same(await page.evaluate(()=>copyAttempts),[single,single]));
  await edit.click();await hold();await close();
  check('准备期间关闭窗口清空选择及预览正文',await dialog.evaluate(d=>!d.textContent&&!d.children.length));
  await begin([other]);await request();await text.waitFor();
  const current=await text.textContent(),notice=await status.textContent(),focus=await active();
  await release();await page.evaluate(()=>finishCopy());await settle();
  check('旧窗口的预览与复制回执不替换新窗口的内容、状态和焦点',
    await text.textContent()===current&&current.includes(bodies[2])&&!current.includes(bodies[1])&&
    await status.textContent()===notice&&await active()===focus&&await copy.getAttribute('aria-busy')!=='true');
  await close();

  // Simulate a scoped token refresh after a process change on the same port.
  await begin(ids);
  await changedIdentity(endpoint);
  const sent=previews.length;
  const denied=await request();await error.waitFor();
  check('失效会话的身份变化时不会把原选择重发给新身份',denied.status()===403&&
    previews.length===sent+1&&await inaccessible()&&same(await selected(),ids));
  await expireOnce(endpoint);
  await preview.click();await text.waitFor();
  check('原身份恢复后只重试原版本与空间，返回所选两条回复',
    previews.length===sent+3&&previews.slice(sent).every(p=>p.workspace===workspace&&same(p.body,expected))&&
    (await text.textContent()).includes(bodies[1])&&(await text.textContent()).includes(bodies[2]));
  await edit.click();

  // A second client removes and re-marks one selection. Its latest revision
  // must never be silently substituted into our stale request.
  const token=await page.evaluate(()=>state.meta.csrf_token);
  const peer=async(revision,marked)=>{
    const response=await page.context().request.post(new URL('/api/tasks/'+first+'/reply-marks',page.url()).href,{
      headers:{'X-Agent-Workspace':workspace,'X-Agent-Token':token},data:{number:2,run_id:second,revision,marked}
    });
    if(!response.ok())throw Error('Could not change peer mark: '+await response.text());
    return (await response.json()).mark;
  };
  const removed=await peer(expected.items[0].revision,false);
  const restored=await peer(removed.revision,true),n=previews.length;
  const conflict=await request();await error.waitFor();
  check('他处取消后重新标记仍视为版本冲突，没有静默更新或只导出其余回复',
    conflict.status()===409&&previews.length===n+1&&same(previews.at(-1).body,expected)&&
    !(await conflict.json()).markdown&&await inaccessible()&&same(await selected(),ids));
  check('冲突只标出选择中的首条过期标记，其他任务的回复仍有效',await onlySecondStale());
  await capture('conflict');
  await control('back').click();
  await refresh();
  check('刷新标记列表只移出版本变化的回复，保留其余选择',
    !await pick(second).isChecked()&&await pick(other).isChecked()&&!await pick(first).isChecked());
  await pick(second).check();await review.click();await request();await text.waitFor();
  check('主动重新选择才使用最新标记版本，其他选择不变',
    same(previews.at(-1).body.items,[expected.items[1],{...expected.items[0],revision:restored.revision}])&&
    !writes.length&&!downloads.length);

  // This time the mark disappears completely. Refresh cannot drop absent
  // selections automatically, since they could be on other pages.
  await edit.click();await peer(restored.revision,false);
  const removedResponse=await request();await error.waitFor();
  check('另一页彻底取消标记后，冲突跟随新的导出顺序准确定位第二条',
    removedResponse.status()===409&&same(await selected(),[other,second])&&
    await onlySecondStale()&&await inaccessible());
  await capture('removed-mark');
  const afterRemoval=previews.length;
  await control('back').click();await refresh();
  check('刷新后列表不再显示已取消的标记，其他任务仍保持勾选',
    !await pick(second).count()&&await pick(other).isChecked());
  await review.click();
  check('列表中找不到的旧选择仍可核对和手动移出',
    same(await selected(),[other,second])&&await row(second).locator('[data-collect-move="remove"]').isEnabled());
  await row(second).locator('[data-collect-move="remove"]').click();
  check('手动移出过期项不会自动提交或恢复标记',
    same(await selected(),[other])&&await preview.isEnabled()&&previews.length===afterRemoval&&await inaccessible());
  await request();await text.waitFor();
  check('主动重试只预览保留的回复，没有被移出的正文',
    same(previews.at(-1).body,{items:[expected.items[1]],sources:false})&&
    (await text.textContent()).includes(bodies[2])&&!(await text.textContent()).includes(bodies[1])&&
    !writes.length&&!downloads.length);

  // Use an actual document transition so the outgoing page's in-flight
  // selection cannot be inherited by the new workspace on the same origin.
  const target=await page.evaluate(async()=>{
    const item=await api('/api/workspaces',{name:'空白空间',business:'整理',scenario:'导出',description:'临时',revision:0});
    await loadWorkspaces();return item.id;
  });
  await edit.click();await hold();
  await page.evaluate(id=>{void switchWorkspace(id);},target);
  await page.waitForFunction(id=>typeof state!=='undefined'&&state.connected&&!state.busy&&
    state.workspaceId===id&&state.view==='workbench',target);
  await page.evaluate(()=>navigate('runs'));
  await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending);
  await open();
  const snippets=[unique,bodies[2].split('\n')[0]],visible=await dialog.textContent();
  check('切换到新工作空间后没有原选择、预览或自动下载',same(await rows(),[])&&
    snippets.every(value=>!visible.includes(value))&&await inaccessible()&&
    await page.evaluate(tokens=>![localStorage,sessionStorage].some(s=>Object.values(s)
      .some(value=>tokens.some(token=>value.includes(token)))),snippets));
  await close();
}).catch(error=>{console.error(error);process.exitCode=1;});
