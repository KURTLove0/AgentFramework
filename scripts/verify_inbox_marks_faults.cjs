/* Only the inbox tab sees simulated network faults. A second tab in the
 * same disposable workspace inspects real state and makes concurrent edits. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('inbox-marks-faults',async({
  page,first,at,append,waitForCompletedTurn,gate,fs,editor,check,settle,capture,sizes,active
})=>{
  const path='/api/reply-inbox',mark=path+'/mark',lookup=path+'/mark-lookup',preview=path+'/preview';
  const task='/api/tasks/'+first,draft='先保留这条问题 📦\nPRIVATE-BOOKMARK-DRAFT-428';
  const box=name=>at('#reply-inbox-'+name),reader=name=>at('#inbox-reader-'+name);
  const inbox=box('dialog'),opener=at('#workbench-reply-inbox'),filter=box('mark');
  const row=(kind,item)=>at('[data-inbox-'+kind+'="'+item.run_id+'"]');
  const pin=item=>row('mark',item),full=item=>row('preview',item);
  const readerPin=reader('mark'),verify=reader('check'),body=reader('body');
  const secondText='签收核实 SECOND-049',thirdText='物流复核 THIRD-237';

  await fs.writeFile(gate,'open');
  await append(secondText);await waitForCompletedTurn(2);
  await append(thirdText);await waitForCompletedTurn(3);
  await page.waitForFunction(()=>state.detail?.conversation?.turns[2]?.reply&&
    !state.detail.conversation.active&&!state.busy,null,{timeout:30000});
  await editor.fill(draft);
  await page.waitForFunction(text=>readChatDraft()?.sharedSaved&&!readChatDraft().saving&&
    readChatDraft().text===text,draft);
  const {scope,workspace,token}=await page.evaluate(async task=>{
    const scope=taskChatScope(),{conversation}=await api(task);
    await api(task+'/archive',{archived:true,revision:conversation.archive.revision});
    navigate('workbench');
    return {scope,workspace:state.workspaceId,token:state.meta.csrf_token};
  },task);
  await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench'&&!state.selected);
  await sizes(1280,'light','100%',800);
  const peer=await page.context().newPage();
  await peer.goto(page.url());
  await peer.waitForFunction(id=>state.connected&&!state.busy&&state.workspaceId===id,workspace);
  await page.bringToFront();
  const remote=(url,data)=>peer.evaluate(({url,data})=>api(url,data,15000,true,
    {workspace:state.workspaceId,requireSession:true,payload:JSON.stringify(data)}),{url,data});
  const snapshot=()=>remote(path+'?mark=all&status=all&visibility=all&limit=8');
  const originals=async()=>{
    const {conversation:c,archive}=await remote(task);
    const drafts=await page.evaluate(scope=>[
      sessionStorage.getItem(chatDraftTabKey(scope)),localStorage.getItem(chatDraftSharedKey(scope))
    ],scope);
    return {drafts,archive,revision:c.revision,turns:c.turns.map(t=>[
      t.number,t.run_id,t.status,t.content,t.reply,t.checkpoint_version,t.event_seq,t.edit_revision
    ])};
  };
  const expected=await snapshot(),before=await originals(),[latest,second,oldest]=expected.items;
  const key=({task_id,run_id,number,checkpoint_version})=>({task_id,run_id,number,checkpoint_version});
  const request=item=>({...key(item),revision:item.mark.revision,marked:!item.mark.marked});
  const commit=item=>{
    item.mark={...item.mark,revision:item.mark.revision+1,marked:!item.mark.marked};
  };
  // A single intervening change can look like an idempotent replay. Flip
  // twice to create a real conflict despite an unchanged visible state.
  const changeInPeer=async item=>{
    for(let n=0;n<2;n++){
      const response=await remote(mark,request(item));
      commit(item);
      assert.deepEqual(response.mark,item.mark);
    }
  };
  check('三轮归档回复都未读且未标记，两份未发送草稿就绪',
    before.archive.archived&&before.drafts.every(v=>JSON.parse(v).text===draft)&&expected.unread_count===3&&
    same(expected.items.map(r=>r.number),[3,2,1])&&expected.items.every(r=>r.archived&&!r.read&&r.revision===0&&
      r.task_id===first&&same(r.mark,{run_id:r.run_id,number:r.number,revision:0,marked:false})));

  const writes=[],checks=[],previews=[],unexpected=[],lists=[];
  const matches=(r,url)=>new URL(r.url()).pathname===url&&r.method()===(url===path?'GET':'POST');
  page.on('request',r=>{
    const url=new URL(r.url()),headers=r.headers();
    if(matches(r,path))lists.push(url.searchParams.get('mark'));
    if(r.method()==='GET'||r.method()==='HEAD')return;
    if(url.search||headers['x-agent-workspace']!==workspace||headers['x-agent-token']!==token)unexpected.push('scope');
    if(matches(r,mark))writes.push(r.postDataJSON());
    else if(matches(r,lookup))checks.push(r.postDataJSON());
    else if(matches(r,preview))previews.push(r.postDataJSON());
    else unexpected.push(url.pathname);
  });
  const safe=async()=>!unexpected.length&&same(await snapshot(),expected);
  const blocked=async button=>!await button.isVisible()||await button.isDisabled()||
    await button.getAttribute('aria-disabled')==='true';
  const focused=button=>button.evaluate(el=>el===document.activeElement);
  const marked=async(button,value)=>await button.getAttribute('aria-pressed')===String(value);
  const enter=button=>button.press('Enter');
  const escape=async()=>{await page.keyboard.press('Escape');await settle();};
  const exchange=async(url,action,code=200)=>{
    const [res]=await Promise.all([
      page.waitForResponse(r=>matches(r.request(),url)),
      typeof action==='function'?action():enter(action)
    ]);
    assert.equal(res.status(),code);
    await res.finished();await settle();
  };
  const filterBy=value=>exchange(path,()=>filter.selectOption(value,{force:true}));
  const rows=()=>box('results').locator('[data-inbox-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.inboxRun));
  const once=(url,handler)=>page.route(u=>u.pathname===url,handler,{times:1});
  const corrupt=(url,modify)=>once(url,async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.fulfill({json:modify(await response.json())});
  });
  const offline=()=>once(lookup,r=>r.fulfill({status:503,json:{error:'临时不可用'}}));
  const loaded=async(text,value)=>{
    await body.filter({hasText:text}).waitFor();
    await at('#inbox-reader-mark[aria-pressed="'+value+'"]:enabled').waitFor();
    await settle();
    assert(await marked(reader('toggle'),false));
  };
  const retry=reader('retry');
  const failedPreview=async()=>{
    await retry.waitFor();await reader('error').waitFor();await settle();
    assert(await blocked(readerPin)&&await blocked(reader('toggle'))&&await blocked(reader('advance')));
  };

  await exchange(path,opener);
  const lost=request(latest);
  await once(mark,async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.abort('failed');
  });
  await Promise.all([page.waitForEvent('requestfailed',r=>matches(r,mark)),enter(pin(latest))]);
  await box('check').waitFor();await settle();commit(latest);
  check('列表保存后回执丢失，只发了一次标记请求，焦点移到核对结果',
    same(writes,[lost])&&!checks.length&&await focused(box('check'))&&await blocked(filter)&&
    await blocked(pin(second))&&await blocked(box('page'))&&await blocked(row('toggle',latest))&&await safe());
  await capture('inbox-mark-lost');
  await escape();await inbox.waitFor({state:'hidden'});
  check('核对前可关闭收件箱，焦点返回工作台入口，未补发写入',await focused(opener)&&writes.length===1);
  await exchange(path,opener);await box('check').waitFor();
  check('重新打开后保留核对入口，自动刷新列表不会代替核对或重试写入',
    await box('check').isEnabled()&&await blocked(pin(second))&&!checks.length&&writes.length===1);
  await offline();await exchange(lookup,box('check'),503);
  check('核对离线后保留原记录，允许显式重试',
    same(checks,[key(latest)])&&await box('check').isVisible()&&await box('check').isEnabled()&&
    await blocked(pin(latest))&&await blocked(box('page'))&&writes.length===1);
  for(const delta of [{checkpoint_version:latest.checkpoint_version+1},{mark:{...latest.mark,run_id:second.run_id}}]){
    await corrupt(lookup,result=>({...result,...delta}));
    await exchange(lookup,box('check'));
    check('核对结果'+(delta.mark?'运行编号':'执行版本')+'错配时继续阻止写入',
      await box('check').isVisible()&&await box('check').isEnabled()&&await blocked(pin(second))&&
      writes.length===1&&await safe());
  }
  await exchange(path,()=>exchange(lookup,box('check')));
  check('显式核对只传原回复的四个定位字段，刷新后仅第三轮已标记',
    checks.length===4&&checks.every(d=>same(d,key(latest)))&&writes.length===1&&await marked(pin(latest),true)&&
    await marked(pin(second),false)&&!await box('check').isVisible()&&await safe());
  await enter(pin(latest));await box('unmark').waitFor();await escape();
  check('列表取消标记需确认，Esc 先回原按钮，未删除书签',
    await inbox.isVisible()&&!await box('unmark').isVisible()&&await focused(pin(latest))&&
    writes.length===1&&await safe());

  await filterBy('unmarked');
  const stale=request(second);
  await changeInPeer(second);
  await exchange(mark,pin(second),409);
  await box('error').waitFor();
  check('另一页来回切换后列表保存遇到版本冲突，阻止继续写入并提示刷新',
    lists.at(-1)==='unmarked'&&same(writes,[lost,stale])&&await blocked(pin(second))&&
    await focused(box('refresh'))&&await safe());
  await capture('inbox-mark-conflict');
  await exchange(path,box('refresh'));
  check('刷新保留未标记筛选，没有覆盖另一页的新版本',
    same(await rows(),[second.run_id,oldest.run_id])&&await filter.inputValue()==='unmarked'&&
    !await blocked(pin(second))&&writes.length===2&&await safe());

  await corrupt(preview,data=>({...data,mark:latest.mark}));
  await exchange(preview,full(second));await failedPreview();
  check('预览误发同任务其他轮的标记时，不允许在错配的正文上操作',
    !(await body.textContent()).trim()&&await focused(retry)&&writes.length===2&&await safe());
  await exchange(preview,retry);await loaded(secondText,false);
  const current=request(second),originalText=await body.innerText();
  await corrupt(mark,data=>({...data,mark:{...data.mark,revision:data.mark.revision+1}}));
  await exchange(mark,readerPin);await verify.waitFor();commit(second);
  check('全文保存回执版本跳跃，保持原文和位置，禁止切换、阅读写入和重复标记',
    same(writes,[lost,stale,current])&&await body.innerText()===originalText&&
    await blocked(readerPin)&&await blocked(reader('next'))&&await blocked(reader('toggle'))&&
    await blocked(reader('advance'))&&await focused(verify)&&await safe());
  await capture('inbox-reader-mark-unconfirmed');
  await offline();await exchange(lookup,verify,503);
  check('全文核对失败仍停在当前回复，重试入口可用',
    await verify.isVisible()&&await verify.isEnabled()&&await body.innerText()===originalText&&
    await blocked(readerPin)&&writes.length===3&&checks.length===5);
  await corrupt(lookup,data=>({...data,mark:{...data.mark,revision:1}}));
  await exchange(lookup,verify);
  check('同一回复的陈旧核对结果不能回退标记版本',
    await verify.isVisible()&&await blocked(readerPin)&&writes.length===3&&await safe());
  await exchange(lookup,verify);await loaded(secondText,true);
  check('重新核对只读原轮次，确认完成后留在全文并聚焦标记按钮',
    await focused(readerPin)&&await body.innerText()===originalText&&checks.length===7&&
    checks.slice(4).every(p=>same(p,key(second)))&&writes.length===3&&await safe());

  await enter(readerPin);await reader('unmark').waitFor();await settle();
  check('取消标记默认聚焦保留按钮，未确认前不会修改书签',
    await focused(reader('keep'))&&writes.length===3&&await safe());
  await escape();
  check('全文按 Esc 先退出取消确认，仍显示原文且焦点回到标记',
    await focused(readerPin)&&!await reader('unmark').isVisible()&&await body.innerText()===originalText&&
    await marked(readerPin,true)&&writes.length===3);

  // Delay a real receipt while Escape returns to the list. The server has
  // already committed the change before any of the repeated keys are sent.
  const remove=request(second);
  await page.evaluate(mark=>{
    const send=window.fetch;
    window.fetch=async(url,options)=>{
      if(new URL(url,location.href).pathname!==mark)return send(url,options);
      window.fetch=send;
      const response=await send(url,options);
      await new Promise(resolve=>{window.releaseInboxMark=()=>{
        delete window.releaseInboxMark;resolve();
      };});
      return response;
    };
  },mark);
  const release=()=>page.evaluate(()=>window.releaseInboxMark?.());
  await enter(readerPin);await enter(reader('unmark'));
  try{
    await page.waitForFunction(()=>typeof window.releaseInboxMark==='function');
    commit(second);
    await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');
    await at('#inbox-reader').evaluate(el=>{
      for(const name of ['mark','unmark','toggle','advance','next'])el.querySelector('#inbox-reader-'+name)?.click();
    });
    await settle();
    check('取消已在服务端完成，迟到回执期间连按快捷键不重复提交或切换到其他回复',
      same(writes,[lost,stale,current,remove])&&previews.length===2&&await body.innerText()===originalText&&
      await blocked(readerPin)&&await blocked(reader('toggle'))&&await blocked(reader('next'))&&await safe());
    await escape();await at('#inbox-reader').waitFor({state:'hidden'});
    check('回执在途时可退回原列表，禁止切换筛选或误写其他行',
      await inbox.isVisible()&&await filter.inputValue()==='unmarked'&&await blocked(filter)&&await blocked(pin(oldest))&&
      await blocked(row('toggle',oldest))&&await blocked(full(oldest))&&writes.length===4);
    await capture('inbox-mark-pending');
    await exchange(path,release);
  }finally{await release();}
  check('迟到的取消回执按原筛选刷新，未覆盖其他轮或重新打开全文',
    same(await rows(),[second.run_id,oldest.run_id])&&await marked(pin(second),false)&&
    !await blocked(pin(oldest))&&!await at('#inbox-reader').isVisible()&&writes.length===4&&await safe());

  const firstText=before.turns[0][3],old=request(oldest);
  await exchange(preview,full(oldest));await loaded(firstText,false);
  await changeInPeer(oldest);
  await exchange(mark,readerPin,409);await failedPreview();
  check('全文遇到真实版本冲突后只允许重新读取，未覆盖另一页或错改阅览状态',
    same(writes.at(-1),old)&&writes.length===5&&await focused(retry)&&await safe());
  await exchange(preview,retry);await loaded(firstText,false);
  const fresh=request(oldest);
  await once(mark,r=>r.fulfill({status:503,json:{error:'服务暂不可用'}}));
  await exchange(mark,readerPin,503);await verify.waitFor();
  check('再次手动操作使用最新标记版本，未受理的请求也先核对',
    same(writes.at(-1),fresh)&&writes.length===6&&fresh.revision===old.revision+2&&await safe());
  await escape();await box('check').waitFor();
  check('全文未确认时返回列表可继续核对，焦点落在核对入口',
    await focused(box('check'))&&await blocked(pin(second))&&checks.length===7);
  await exchange(path,()=>exchange(lookup,box('check')));
  check('核对发现请求未受理，按实际状态恢复，不自动重发或添加标记',
    same(checks.at(-1),key(oldest))&&checks.length===8&&writes.length===6&&
    !await box('check').isVisible()&&!await blocked(pin(oldest))&&await marked(pin(oldest),false)&&await safe());
  await corrupt(path,data=>({...data,items:[...data.items,oldest]}));
  await filterBy('marked');await box('error').waitFor();
  check('已标记列表若混入未标记回复，先提示异常并阻止操作',
    lists.at(-1)==='marked'&&!(await rows()).length&&await focused(box('refresh'))&&writes.length===6);
  await exchange(path,box('refresh'));
  check('切换到已标记后只剩第三轮，核对过的失败操作不会生成多余书签',
    lists.at(-1)==='marked'&&same(await rows(),[latest.run_id])&&await marked(pin(latest),true));
  await escape();await inbox.waitFor({state:'hidden'});
  check('所有预览沿用阅读版本，没有写入已阅状态、任务、归档或两份草稿',
    previews.length===4&&previews.every(p=>{
      const item=expected.items.find(r=>r.run_id===p.run_id);
      return item&&same(p,{...key(item),revision:item.revision});
    })&&same(writes,[lost,stale,current,remove,old,fresh])&&same(await originals(),before)&&
    (await remote('/api/attention')).unread_reply_count===3&&await active()==='workbench-reply-inbox'&&await safe());
  await peer.close();
});
