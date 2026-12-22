/* Read the same archived thread in two tabs against a temporary mock server.
 * Intercept only the reader tab, never the independent state checks. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('inbox-reader-faults',async({
  page,first,at,append,waitForCompletedTurn,gate,fs,editor,check,settle,capture,sizes
})=>{
  const path='/api/reply-inbox',preview=path+'/preview',lookup=path+'/lookup';
  const root='/api/tasks/'+first,opener=at('#workbench-reply-inbox');
  const inbox=at('#reply-inbox-dialog'),reader=at('#inbox-reader');
  const field=name=>at('#inbox-reader-'+name),row=id=>at('[data-inbox-preview="'+id+'"]');
  const retry=field('retry'),next=field('next'),body=field('body'),error=field('error');
  const toggle=field('toggle'),advance=field('advance'),verify=field('check');
  const secondMarker='ORDER-SECOND-820',thirdMarker='ORDER-THIRD-951';
  const draft='尚未发送的核对问题 📦\n保留本页 ORIGINAL-DRAFT-391';
  const alien='WRONG-PREVIEW-120',markup='<img id=reader-risk src=x>';
  const title='已归档的交付清单';

  await fs.writeFile(gate,'open');
  await append('请补充签收日期 '+secondMarker+'。');await waitForCompletedTurn(2);
  await append('请核对退货情况 '+thirdMarker+' '+markup);await waitForCompletedTurn(3);
  await page.waitForFunction(()=>state.detail?.conversation?.turns.length===3&&
    state.detail.conversation.turns[2].reply&&!state.detail.conversation.active&&!state.busy,null,{timeout:30000});
  await editor.fill(draft);
  await page.waitForFunction(text=>readChatDraft()?.sharedSaved&&!readChatDraft()?.saving&&
    readChatDraft().text===text,draft);
  const {workspace,token,scope}=await page.evaluate(async({root,title})=>{
    const scope=taskChatScope(),{conversation}=await api(root);
    await api(root+'/name',{name:title,revision:conversation.task_name.revision});
    await api(root+'/archive',{archived:true,revision:conversation.archive.revision});
    navigate('workbench');
    return {workspace:state.workspaceId,token:state.meta.csrf_token,scope};
  },{root,title});
  await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
  const peer=await page.context().newPage();
  await peer.goto(page.url());
  await peer.waitForFunction(workspace=>state.connected&&state.workspaceId===workspace&&!state.busy,workspace);
  await page.bringToFront();
  const read=url=>peer.evaluate(url=>api(url,undefined,15000,true,
    {workspace:state.workspaceId,requireSession:true}),url);
  const snapshot=()=>read(path+'?status=all&visibility=all&limit=8');
  const thread=async()=>{
    const {conversation:c,archive,task_name}=await read(root);
    return {archive,task_name,revision:c.revision,turns:c.turns.map(t=>[
      t.number,t.run_id,t.status,t.content,t.reply,t.checkpoint_version,t.event_seq,t.edit_revision
    ])};
  };
  const drafts=()=>page.evaluate(scope=>({
    tab:sessionStorage.getItem(chatDraftTabKey(scope)),shared:localStorage.getItem(chatDraftSharedKey(scope))
  }),scope);
  const initial=await snapshot(),original=await thread(),copies=await drafts();
  const [latest,second,oldest]=initial.items;
  const key=({task_id,run_id,number,revision,checkpoint_version})=>({task_id,run_id,number,revision,checkpoint_version});
  const stateOf=(packet,item)=>packet.items.find(row=>row.run_id===item.run_id);
  const receipt=async(item,read)=>peer.evaluate(({path,item,read})=>api(path,{items:[item],read}),
    {path,item:key(item),read});
  check('独立模拟任务有三轮待阅回复，归档和两份未发送草稿已经就绪',
    initial.unread_count===3&&same(initial.items.map(r=>r.number),[3,2,1])&&
    initial.items.every(i=>i.task_id===first&&i.archived&&!i.read)&&original.archive.archived&&
    JSON.parse(copies.shared).text===draft&&JSON.parse(copies.tab).text===draft);

  const writes=[],previews=[],lookups=[],unexpected=[],lists=[];
  const matches=(r,url)=>r.method()==='POST'&&new URL(r.url()).pathname===url;
  page.on('request',request=>{
    const url=new URL(request.url()),headers=request.headers();
    if(url.pathname===path&&request.method()==='GET')lists.push(url.search);
    if(['GET','HEAD'].includes(request.method()))return;
    if(url.search||headers['x-agent-workspace']!==workspace||headers['x-agent-token']!==token){
      unexpected.push('scope');
    }
    if(matches(request,path))writes.push(request.postDataJSON());
    else if(matches(request,preview))previews.push(request.postDataJSON());
    else if(matches(request,lookup))lookups.push(request.postDataJSON());
    else unexpected.push(url.pathname);
  });
  const safe=async()=>!unexpected.length&&!await inbox.locator('#reader-risk').count()&&
    !(await inbox.textContent()).includes(alien)&&!JSON.stringify([writes,previews,lookups,lists]).includes(draft)&&
    await page.evaluate(markers=>markers.every(text=>!JSON.stringify([
      location.href,document.title,history.state,localStorage,sessionStorage
    ]).includes(text)),[alien,secondMarker,thirdMarker]);
  const blocked=async control=>!await control.isVisible()||await control.isDisabled()||
    await control.getAttribute('aria-disabled')==='true';
  const once=(endpoint,handler)=>page.route(r=>r.pathname===endpoint,handler,{times:1});
  const offline=endpoint=>once(endpoint,r=>r.fulfill({status:503,json:{error:'暂时无法读取，请重试。'}}));
  const exchange=async(endpoint,button,expected=200)=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>matches(r.request(),endpoint)),button.press('Enter')
    ]);
    assert.equal(response.status(),expected);
    await response.finished();await settle();
    return response;
  };
  const loaded=async(marker,read=false)=>{
    await body.filter({hasText:marker}).waitFor();
    await at('#inbox-reader-toggle[aria-pressed="'+read+'"]:enabled').waitFor();
    await settle();
    assert((await toggle.innerText()).includes(read?'标为待阅':'标为已阅'));
  };
  const unavailable=async()=>{
    await retry.waitFor();await error.waitFor();await settle();
    assert((await error.innerText()).trim()&&await blocked(toggle)&&await blocked(advance));
  };
  // Let the server finish its response and deliberately ignore abort signals.
  // Releasing it later exercises the UI's response ownership check.
  const hold=async(endpoint,control)=>{
    await page.evaluate(endpoint=>{
      const fetchNow=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!==endpoint||options?.method!=='POST'){
          return fetchNow(url,options);
        }
        window.fetch=fetchNow;
        const response=await fetchNow(url,{...options,signal:undefined});
        return new Promise(resolve=>{
          window.releaseReader=()=>{delete window.releaseReader;resolve(response);};
        });
      };
    },endpoint);
    await control.press('Enter');
    await page.waitForFunction(()=>typeof window.releaseReader==='function');
    return async()=>{await page.evaluate(()=>window.releaseReader());await settle();};
  };

  await sizes(1280,'light','100%',800);
  await opener.press('Enter');await row(latest.run_id).waitFor();
  await offline(preview);
  await exchange(preview,row(latest.run_id),503);await unavailable();
  check('读取全文离线时只显示重试，不开放标记或提交，预览只传当前轮次及版本',
    same(previews,[key(latest)])&&!writes.length&&!lookups.length&&await safe());
  await capture('inbox-reader-offline');

  // Keep the task ID and all other fields valid. A wrong turn of the same
  // task and a wrong execution checkpoint must both be rejected.
  for(const mismatch of [{run_id:second.run_id},{checkpoint_version:latest.checkpoint_version+1}]){
    await once(preview,async route=>{
      const res=await route.fetch();
      assert(res.ok());
      const response=await res.json();
      await route.fulfill({json:{...response,item:{...response.item,...mismatch},text:alien,title:alien}});
    });
    await exchange(preview,retry);await unavailable();
    check('预览回执的'+(mismatch.run_id?'运行编号':'执行版本')+'错配时不显示错误正文，也不误标已阅',
      same(previews.at(-1),key(latest))&&!writes.length&&await safe());
  }
  await exchange(preview,retry);await loaded(thirdMarker);
  check('显式重试恢复归档任务的第三轮回复，HTML 片段不执行',
    (await field('title').innerText()).includes(title)&&same(await snapshot(),initial)&&await safe());

  const release=await hold(preview,next);
  check('下一条仍在读取时立即清空上一条全文，旧内容不能被标记',
    same(previews.at(-1),key(second))&&!(await body.textContent()).includes(thirdMarker)&&
    await blocked(toggle)&&await blocked(advance)&&!writes.length);
  await page.keyboard.press('Escape');await reader.waitFor({state:'hidden'});await row(latest.run_id).waitFor();
  await exchange(preview,row(latest.run_id));await loaded(thirdMarker);
  const current=await body.innerText(),focus=await page.evaluate(()=>document.activeElement.id);
  await release();
  check('取消的第二轮预览即使迟到也不会改写再次打开的第三轮正文、焦点和状态',
    lists.length===1&&await body.innerText()===current&&await page.evaluate(()=>document.activeElement.id)===focus&&
    !writes.length&&same(await snapshot(),initial)&&await safe());

  const saved=await hold(path,toggle);
  try{
    await page.keyboard.press('Enter');await page.keyboard.press('Space');
    await reader.evaluate(r=>{
      for(const id of ['toggle','advance'])r.querySelector('#inbox-reader-'+id)?.click();
    });
    await settle();
    check('已阅请求已受理但回执尚在途中，连续按键和重复点击均只提交当前一条',
      same(writes,[{read:true,items:[key(latest)]}])&&await blocked(toggle)&&await blocked(advance)&&
      (await body.innerText())===current&&(await snapshot()).unread_count===2);
    await capture('inbox-reader-pending');
  }finally{await saved();}
  await loaded(thirdMarker,true);
  const afterToggle=await snapshot();
  check('回执到达后停在原回复，只有当前阅读版本增加一次',
    writes.length===1&&same(stateOf(afterToggle,latest),{...latest,read:true,revision:latest.revision+1})&&
    same(stateOf(afterToggle,second),second)&&same(stateOf(afterToggle,oldest),oldest));

  await exchange(preview,next);await loaded(secondMarker);
  const requests=previews.length;
  await once(path,async route=>{
    const res=await route.fetch();
    assert.equal(res.status(),200);
    await route.abort('failed');
  });
  await Promise.all([page.waitForEvent('requestfailed',r=>matches(r,path)),advance.press('Enter')]);
  await verify.waitFor();await settle();
  const afterLoss=await snapshot();
  check('已阅并继续的真实回执丢失，保留第二轮正文且只提供核对，不自动前进或重发',
    writes.length===2&&same(writes.at(-1),{read:true,items:[key(second)]})&&
    afterLoss.unread_count===1&&stateOf(afterLoss,second).read&&stateOf(afterLoss,second).revision===second.revision+1&&
    (await field('detail').textContent()).includes('待核对')&&
    await blocked(toggle)&&await blocked(advance)&&await verify.isEnabled()&&previews.length===requests&&
    !lookups.length&&(await body.innerText()).includes(secondMarker));
  await capture('inbox-reader-unconfirmed');
  await offline(lookup);
  await exchange(lookup,verify,503);
  check('核对服务离线时保留原文和只读核对入口',
    await verify.isEnabled()&&await blocked(advance)&&await blocked(toggle)&&writes.length===2&&
    (await body.innerText()).includes(secondMarker)&&same(lookups,[{items:[key(second)]}]));
  const unrelated=stateOf(afterLoss,latest);
  await once(lookup,r=>r.fulfill({json:{items:[{...key(unrelated),read:true}],unread_count:afterLoss.unread_count}}));
  await exchange(lookup,verify);
  check('同一任务的另一轮也已阅，错配的核对结果不能当作当前回复的回执',
    await verify.isEnabled()&&await blocked(advance)&&await blocked(toggle)&&writes.length===2&&
    previews.length===requests&&same(await snapshot(),afterLoss));
  await exchange(lookup,verify);await loaded(secondMarker,true);
  check('真实核对结果只更新当前状态，三次查询均使用原始版本，未再次写入或自动前进',
    writes.length===2&&lookups.length===3&&lookups.every(body=>same(body,{items:[key(second)]}))&&
    previews.length===requests&&same(await snapshot(),afterLoss)&&await safe());

  // A single concurrent write can be an idempotent replay. Flip twice in
  // another page to obtain a different revision with the same visible state.
  const firstMarker=original.turns[0][3];
  await exchange(preview,next);await loaded(firstMarker);
  const remoteRead=(await receipt(oldest,true)).items[0];
  const remoteUnread=(await receipt(remoteRead,false)).items[0];
  const remote=await snapshot();
  assert.equal(remoteUnread.revision,oldest.revision+2);
  await exchange(path,toggle,409);
  await unavailable();
  check('另一页两次修改后阅读状态相同但版本已变，旧版本写入被拒绝，未覆盖对方更新',
    writes.length===3&&same(writes.at(-1),{read:true,items:[key(oldest)]})&&
    same(await snapshot(),remote)&&await safe());
  await capture('inbox-reader-conflict');
  await exchange(preview,retry);await loaded(firstMarker);
  check('冲突后重新读取原轮次最新版本，不补发已阅请求',
    same(previews.at(-1),key(oldest))&&writes.length===3&&same(await snapshot(),remote));
  await exchange(path,toggle);await loaded(firstMarker,true);
  const final=await snapshot();
  check('用户再次确认才按另一页的最新阅读版本写入，所有待阅计数归零',
    writes.length===4&&same(writes.at(-1),{read:true,items:[key(remoteUnread)]})&&
    final.unread_count===0&&stateOf(final,oldest).revision===remoteUnread.revision+1&&
    same(stateOf(final,second),stateOf(afterLoss,second))&&same(stateOf(final,latest),stateOf(afterToggle,latest)));
  const [updated]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='GET'),
    field('back').click()
  ]);
  await updated.finished();await reader.waitFor({state:'hidden'});await settle();
  check('写入后返回收件箱重新请求待阅列表，服务端和列表均已清空',
    (await updated.json()).items.length===0&&!(await at('[data-inbox-preview]').count())&&
    (await read('/api/attention')).unread_reply_count===0);
  check('全部预览只传五项定位字段，不改归档、原对话或两份未发送草稿，也未触发其他写入',
    previews.every(value=>same(value,key(initial.items.find(row=>row.run_id===value.run_id))))&&
    writes.length===4&&same(await thread(),original)&&same(await drafts(),copies)&&await safe());
  await peer.close();
});
