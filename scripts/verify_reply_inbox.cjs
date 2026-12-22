/* Real offline mock conversations with disposable service, Chrome and workspace. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reply-inbox',async({page,at,first,append,waitForCompletedTurn,check,settle,sizes,capture,active,geometry,gate,fs})=>{
  const path='/api/reply-inbox',lookup=path+'/lookup';
  const field=name=>at('#reply-inbox-'+name),dialog=field('dialog'),results=field('results');
  const opener=at('#workbench-reply-inbox'),search=field('search'),visibility=field('visibility'),status=field('status');
  const item=id=>results.locator('li[data-inbox-run="'+id+'"]');
  const jump=id=>item(id).locator('[data-inbox-open]'),toggle=id=>item(id).locator('[data-inbox-toggle]');
  const rows=()=>results.locator('[data-inbox-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.inboxRun));
  const key=({task_id,run_id,number,revision,checkpoint_version})=>({task_id,run_id,number,revision,checkpoint_version});
  const reads=[],writes=[],lookups=[];
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname===lookup)lookups.push(request.postDataJSON());
    if(url.pathname!==path)return;
    if(request.method()==='GET')reads.push({workspace:request.headers()['x-agent-workspace'],
      scoped:!!request.headers()['x-agent-token'],params:Object.fromEntries(url.searchParams)});
    else writes.push(request.postDataJSON());
  });
  const matches=(request,method,endpoint)=>request.method()===method&&new URL(request.url()).pathname===endpoint;
  const exchange=async(method,endpoint,action,code=200)=>{
    const [response]=await Promise.all([page.waitForResponse(r=>matches(r.request(),method,endpoint)),action()]);
    assert.equal(response.status(),code);
    await response.finished();await settle();
  };
  const read=action=>exchange('GET',path,action);
  const write=(action,code)=>exchange('POST',path,action,code);
  const open=()=>read(()=>opener.press('Enter'));
  const close=async()=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();};
  const show=name=>read(()=>field(name).click());
  const choose=(select,value)=>read(()=>select.selectOption(value,{force:true}));
  const submit=async value=>{await search.fill(value);await read(()=>search.press('Enter'));};
  const expectRows=async ids=>{
    await page.waitForFunction(ids=>JSON.stringify(Array.from(document.querySelectorAll('#reply-inbox-results li[data-inbox-run]'),
      el=>el.dataset.inboxRun))===JSON.stringify(ids),ids);
    await settle();
  };
  const layout=async(width,height,theme,scale)=>{
    await sizes(width,theme,scale,height);
    const metrics=await dialog.evaluate(d=>{
      const list=d.querySelector('#reply-inbox-results');
      const inside=el=>{
        const r=el.getBoundingClientRect();
        return r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
      };
      const visible=[d,list,...d.querySelectorAll('button,input,select')].filter(el=>el.getClientRects().length);
      return {listHeight:list.clientHeight,inside:visible.filter(el=>!list.contains(el)).every(inside),
        overflow:visible.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
    });
    geometry.push({width,height,theme,scale,...metrics});
    await capture('inbox-'+width+'-'+height);
    check([width,height,theme,scale].join(' ')+' 列表可读，操作区可见且无横向溢出',
      metrics.inside&&metrics.listHeight>=100&&!metrics.overflow.length);
  };

  // Use independent requests for assertions and to emulate another writer.
  // They share the session but do not count as reads or writes by the UI.
  const client=page.context().request,url=new URL(page.url()).origin;
  const headers=await page.evaluate(()=>({'X-Agent-Workspace':state.workspaceId,'X-Agent-Token':state.meta.csrf_token}));
  const get=async endpoint=>{
    const response=await client.get(url+endpoint,{headers});
    assert.equal(response.status(),200);
    return response.json();
  };
  const snapshot=()=>get(path+'?status=all&visibility=all&limit=25');
  const byId=(items,id)=>items.find(i=>i.run_id===id);
  const countLabel=async count=>(await opener.getAttribute('aria-label'))?.includes(count+' 条待阅');
  const literal='华东 [v2.3]',title='本周签收复查';
  const queued=await append('核对'+literal+' <img id=reply-inbox-markup src=x> 📦');
  const initial=await snapshot();
  check('排队追问未产生回复，只有已完成的首轮进入待阅列表',queued==='QUEUED'&&initial.unread_count===1&&
    initial.items.length===1&&initial.items[0].run_id===first&&!initial.items[0].read);
  await fs.writeFile(gate,'ready');await waitForCompletedTurn(2);
  const messages=[
    '请补充交付时限','请整理客户反馈','请列出到货清单',
    '请核对以下编号 '+'WMS-2026-'.repeat(32)+' 以及实际接收时间',
    '按区域整理运单号','检查签收日期和异常件','列出未完成的验收项',
    '准备一份客户回访提纲','整理明早例会要跟进的问题','按优先级列出本周的后续工作'
  ];
  for(const [index,message] of messages.entries()){
    await append(message);await waitForCompletedTurn(index+3);
  }
  const {other,ids,workspace}=await page.evaluate(async({first,title})=>{
    const task='/api/tasks/'+first,{conversation}=await api(task);
    await api(task+'/name',{name:title,revision:0});
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const {run}=await api('/api/tasks',{goal:'检查上周已交付订单',agent_id:agent.id,
      agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
    navigate('runs',run.run_id);
    return {other:run.run_id,ids:conversation.turns.map(t=>t.run_id),workspace:state.workspaceId};
  },{first,title});
  await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id&&
    state.detail.conversation.turns[0].status==='SUCCEEDED'&&!state.detail.conversation.active,other,{timeout:30000});
  await page.evaluate(async id=>{
    await api('/api/tasks/'+id+'/archive',{archived:true,revision:0});
    navigate('workbench');
  },other);
  await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
  await opener.waitFor();await settle();
  const activeIds=ids.toReversed(),all=[other,...activeIds],second=ids[1],p1=all.slice(0,8),p2=all.slice(8);
  const attention=await get('/api/attention');
  check('工作台只展示当前空间待阅总数，不预取回复列表',attention.unread_reply_count===all.length&&
    (await opener.innerText()).includes(String(all.length))&&await countLabel(all.length)&&!reads.length&&!writes.length);
  await sizes(1024,'dark','200%');
  await opener.focus();await settle();
  await capture('workbench-1024-768');
  check('工作台大字体下收件箱入口可见且待阅数量完整',await opener.evaluate(el=>{
    const r=el.getBoundingClientRect();
    return el.scrollWidth<=el.clientWidth+2&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
  }));
  await open();
  check('键盘打开时焦点落在搜索框，按当前工作空间读取八条待阅回复',await active()==='reply-inbox-search'&&
    reads.length===1&&reads[0].workspace===workspace&&reads[0].scoped&&reads[0].params.limit==='8'&&
    await status.inputValue()==='unread'&&await visibility.inputValue()==='all'&&same(await rows(),p1));
  check('最新回复在前，已归档任务可辨认，批量操作标明本页数量',
    (await item(other).innerText()).includes('已归档')&&(await field('page').innerText()).includes('8'));
  await layout(1440,900,'light','100%');
  await layout(1024,768,'dark','200%');
  await jump(p1.at(-1)).focus();await page.keyboard.press('Tab');await settle();
  check('大字体下 Tab 在列表中移到同一条回复的阅读开关，焦点可见',
    await toggle(p1.at(-1)).evaluate(el=>{
      const r=el.getBoundingClientRect();
      return document.activeElement===el&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    }));
  await search.focus();
  await results.evaluate(el=>el.scrollTop=0);
  await layout(1024,600,'light','100%');
  await read(()=>field('next').press('Enter'));
  check('下一页使用服务端游标，轮次不重不漏',!!reads.at(-1).params.cursor&&same(await rows(),p2)&&
    /第\s*2\s*轮/.test(await item(second).innerText()));
  await show('prev');
  check('上一页恢复先前结果',same(await rows(),p1));
  await submit(literal.toUpperCase());
  check('正文的逐字搜索安全高亮原文，不解析标签',same(await rows(),[second])&&
    await item(second).locator('mark').first().textContent()===literal&&(await item(second).textContent()).includes('<img')&&
    !await dialog.locator('img').count());
  await submit(title);
  check('按任务的新名称搜索可找到多轮回复',same(await rows(),activeIds.slice(0,8)));
  await submit('没有匹配的交付编号');
  check('无匹配时可重置，不能误标记其他回复',!(await rows()).length&&await field('reset').isVisible()&&
    (!await field('page').isVisible()||await field('page').isDisabled()));
  await show('reset');
  await choose(visibility,'archived');
  check('归档范围只显示已归档任务',same(await rows(),[other]));
  await choose(visibility,'active');await submit('离线模拟');await show('next');
  check('未归档范围和关键词翻页时同时生效',same(await rows(),activeIds.slice(8)));

  // Exact turn navigation must not mutate the user's reading list.
  await jump(second).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  await jump(second).focus();await settle();
  const top=await results.evaluate(el=>el.scrollTop);
  const openSecond=async()=>{
    await jump(second).press('Enter');
    await page.waitForFunction(id=>state.selected===id&&state.detail?.conversation?.id===id&&!state.busy&&
      document.activeElement.id==='task-reply-body-2',first);
  };
  await openSecond();
  const chat=at('[data-chat-read="'+second+'"]');
  check('打开指定轮次的原文，不自动标记已阅或泄露关键词到地址栏',
    new URL(page.url()).hash==='#/runs/'+first+'/turn/2/assistant'&&await dialog.isHidden()&&
    (await at('#task-reply-body-2').textContent()).includes(literal)&&await chat.getAttribute('aria-pressed')==='false'&&
    (await snapshot()).unread_count===all.length&&!writes.length);
  await page.goBack();await dialog.waitFor();
  await page.waitForFunction(id=>document.activeElement.matches('[data-inbox-open]')&&
    document.activeElement.closest('[data-inbox-run]')?.dataset.inboxRun===id,second);await settle();
  check('浏览器返回恢复筛选、页码、原结果焦点与滚动位置',await search.inputValue()==='离线模拟'&&
    await visibility.inputValue()==='active'&&same(await rows(),activeIds.slice(8))&&
    top>0&&Math.abs(await results.evaluate(el=>el.scrollTop)-top)<3);
  await openSecond();
  for(const readState of [true,false]){
    const previous=byId((await snapshot()).items,second);
    await write(()=>chat.press('Enter'));
    await at('[data-chat-read="'+second+'"][aria-pressed="'+readState+'"]').waitFor({state:'attached'});
    const current=await snapshot();
    check('对话内将第二轮设为'+(readState?'已阅':'待阅')+'，其余轮次保持待阅',
      same(writes.at(-1),{read:readState,items:[key(previous)]})&&byId(current.items,second).read===readState&&
      current.unread_count===all.length-Number(readState));
  }
  await page.goBack();await dialog.waitFor();await jump(second).waitFor();await settle();
  await show('first');
  check('回到首页沿用当前范围和搜索词',same(await rows(),activeIds.slice(0,8))&&!reads.at(-1).params.cursor);
  await show('reset');
  check('重置清除范围和搜索，恢复全部待阅回复',await visibility.inputValue()==='all'&&
    await search.inputValue()===''&&same(await rows(),p1));
  const single=byId((await snapshot()).items,other);
  await write(()=>toggle(other).press('Enter'));await expectRows(all.slice(1,9));
  check('仅标记一条已归档回复，待阅列表用下一页的结果补齐',
    same(writes.at(-1),{read:true,items:[key(single)]})&&(await snapshot()).unread_count===all.length-1&&
    await countLabel(all.length-1));
  await choose(status,'read');
  check('已阅筛选只展示刚才标记的回复',same(await rows(),[other]));
  await choose(status,'all');
  check('全部状态显示已阅与待阅，批量按钮只统计本页待阅数',same(await rows(),p1)&&
    (await field('page').innerText()).includes('7'));
  await write(()=>toggle(other).press('Enter'));
  await field('undo').waitFor();
  check('单条可重新设为待阅',byId((await snapshot()).items,other).read===false);
  await write(()=>field('undo').press('Enter'));
  const before=await snapshot();
  check('撤销单条操作恢复原已阅状态',byId(before.items,other).read&&before.unread_count===all.length-1);
  await show('refresh');

  // Delay the page operation, then let an additional follow-up finish.
  // Compare the actual submitted identities and versions to the rendered page.
  const batch=before.items.slice(0,8).filter(i=>!i.read).map(key);
  const held=Promise.withResolvers(),count=writes.length;
  await page.route('**'+path,async route=>{await held.promise;await route.continue();},{times:1});
  try{
    await Promise.all([page.waitForRequest(req=>matches(req,'POST',path)),field('page').press('Enter')]);
    await field('page').evaluate(el=>el.click());await settle();
    check('批量操作只提交屏幕上的待阅回复及其版本，在途重复激活不会重发',
      same(writes.slice(count),[{read:true,items:batch}]));
    await append('再次确认临时新增的到货清单');await waitForCompletedTurn(ids.length+1);
  }finally{held.resolve();}
  await field('undo').waitFor();
  const after=await snapshot(),newest=after.items[0].run_id,updated=[newest,...all];
  await expectRows(updated.slice(0,8));
  check('提交期间新到的回复和下一页仍为待阅，原已阅回复版本未变',
    !all.includes(newest)&&same(after.items.filter(i=>!i.read).map(i=>i.run_id),[newest,...p2])&&
    after.unread_count===1+p2.length&&same(key(byId(after.items,other)),key(byId(before.items,other))));
  await write(()=>field('undo').press('Enter'));
  const restored=await snapshot();
  check('撤销本页只使用七条成功更新后的版本，不撤销原已阅项或改变其他页',
    same(writes.at(-1),{read:false,items:batch.map(i=>key(byId(after.items,i.run_id)))})&&
    same(restored.items.filter(i=>i.read).map(i=>i.run_id),[other])&&restored.unread_count===all.length);
  await choose(status,'unread');
  const pageIds=[newest,...activeIds.slice(0,7)];
  await expectRows(pageIds);

  // Discard a successful acknowledgement only after the server has committed.
  // Verification must use the read-only lookup, never replay the write.
  const expected=pageIds.map(id=>key(byId(restored.items,id))),prior=writes.length;
  let committed;
  await page.route('**'+path,async route=>{
    committed=(await route.fetch()).status();
    await route.abort('failed');
  },{times:1});
  await field('page').click();await field('check').waitFor();await settle();
  const lost=await snapshot();
  check('本页八条确已保存，回执丢失时仅提供核对且不自动重发',
    committed===200&&same(writes.slice(prior),[{read:true,items:expected}])&&!lookups.length&&
    same(lost.items.filter(i=>!i.read).map(i=>i.run_id),activeIds.slice(7)));
  await capture('inbox-unconfirmed');
  await exchange('POST',lookup,()=>field('check').press('Enter'));
  await field('undo').waitFor();await expectRows(activeIds.slice(7));
  check('核对按原顺序只读查询这八条，刷新结果并保持服务端版本不变',
    same(lookups,[{items:expected}])&&writes.length===prior+1&&same(await snapshot(),lost));
  await write(()=>field('undo').press('Enter'));await expectRows(pageIds);
  const recovered=await snapshot();
  check('核对后仍能用已确认的版本完整撤销本页',
    same(writes.at(-1),{read:false,items:pageIds.map(id=>key(byId(lost.items,id)))})&&
    same(recovered.items.filter(i=>i.read).map(i=>i.run_id),[other]));

  // A single matching change may be an idempotent retry. Flip the last
  // reply twice elsewhere to make the original revision unambiguously stale.
  const stale=pageIds.at(-1);
  let remote=byId(recovered.items,stale);
  for(const read of [true,false]){
    const response=await client.post(url+path,{headers,data:{read,items:[key(remote)]}});
    assert.equal(response.status(),200);
    remote=(await response.json()).items[0];
  }
  const external=await snapshot(),attempts=writes.length;
  await write(()=>field('page').click(),409);
  await field('error').waitFor();
  check('另一窗口已更改最后一项时整页冲突，没有部分成功或静默重试',
    writes.length===attempts+1&&writes.at(-1).items.length===8&&same(await snapshot(),external)&&
    (await field('error').innerText()).trim().length>0);
  await capture('inbox-conflict');
  await field('page').evaluate(el=>el.click());
  await toggle(stale).evaluate(el=>el.click());await settle();
  check('冲突后整页和单条更改都已禁用，重复激活不会提交过时版本',
    await field('page').isDisabled()&&await toggle(stale).isDisabled()&&writes.length===attempts+1);
  await show('refresh');

  // The service commits the right update, but the transport returns a
  // successful HTTP response for an unrelated reply. Do not trust that body.
  await page.route('**'+path,async route=>{
    const response=await route.fetch(),packet=await response.json();
    packet.items[0].run_id=newest;
    await route.fulfill({response,json:packet});
  },{times:1});
  await write(()=>toggle(stale).press('Enter'));
  await field('check').waitFor();
  const synced=await snapshot();
  check('冲突后主动刷新可按最新版本单独标记',
    same(writes.at(-1),{read:true,items:[key(remote)]})&&byId(synced.items,stale).read);
  check('成功响应中的运行编号不匹配，仍需核对且没有据此提供撤销',
    writes.length===attempts+2&&lookups.length===1&&!await field('undo').isVisible()&&same(await rows(),pageIds));
  await exchange('POST',lookup,()=>field('check').press('Enter'));
  const finalPage=synced.items.filter(i=>!i.read).slice(0,8).map(i=>i.run_id);
  await expectRows(finalPage);await field('undo').waitFor();
  check('只读核对原始单条请求后恢复列表，不覆盖无关回复或重发',
    same(lookups.at(-1),{items:[key(remote)]})&&writes.length===attempts+2&&same(await snapshot(),synced));

  // Emulate transport that cannot be cancelled once it has a response.
  await page.evaluate(path=>{
    const original=window.fetch;
    window.fetch=async(url,options)=>{
      if(new URL(url,location.href).pathname!==path)return original(url,options);
      window.fetch=original;
      const response=await original(url,{...options,signal:undefined});
      return new Promise(resolve=>{window.releaseInboxRead=()=>resolve(response);});
    };
  },path);
  await field('refresh').click();await page.waitForFunction(()=>!!window.releaseInboxRead);
  await close();
  await page.evaluate(()=>releaseInboxRead());await settle();
  check('Esc 关闭后迟到的响应不会重开收件箱或抢走焦点',
    await active()==='workbench-reply-inbox'&&await dialog.isHidden()&&writes.length===attempts+2);

  await page.evaluate(()=>navigate('runs'));
  await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending);
  await page.keyboard.press('Control+k');
  const command=at('#command-input');
  await command.fill('回复收件箱');
  await page.waitForFunction(()=>state.commandItems?.[state.commandIndex]?.key==='command:reply-inbox');
  await read(()=>command.press('Enter'));
  check('在运行记录使用搜索与命令打开收件箱，关键词相互独立',
    await active()==='reply-inbox-search'&&await search.inputValue()===''&&same(await rows(),finalPage));
  await submit(literal);await search.press('ArrowDown');
  check('在搜索框按方向键可聚焦匹配的回复',await jump(second).evaluate(el=>document.activeElement===el));
  await openSecond();await page.goBack();await dialog.waitFor();
  await page.waitForFunction(id=>document.activeElement.dataset.inboxOpen===id,second);
  check('从命令入口定位原文后，返回运行记录恢复收件箱、搜索和焦点',
    new URL(page.url()).hash==='#/runs'&&await search.inputValue()===literal&&same(await rows(),[second]));
  await close();

  const target=await page.evaluate(async()=>{
    const item=await api('/api/workspaces',{name:'新交付空间',business:'交付',scenario:'追踪',description:'临时',revision:0});
    await loadWorkspaces();return item.id;
  });
  const switchTo=async id=>{
    await page.evaluate(id=>{void switchWorkspace(id);},id);
    await page.waitForFunction(id=>typeof state!=='undefined'&&state.connected&&!state.busy&&
      state.workspaceId===id&&state.view==='workbench',id);
    await opener.waitFor();await settle();
  };
  await switchTo(target);await open();
  const privateText=[title,literal,'再次确认临时新增的到货清单'];
  const text=await dialog.textContent();
  check('切换工作空间后空列表没有原文、旧操作或核对记录',
    reads.at(-1).workspace===target&&await countLabel(0)&&!(await rows()).length&&!await field('check').isVisible()&&
    !await field('undo').isVisible()&&privateText.every(token=>!text.includes(token))&&
    await page.evaluate(tokens=>![localStorage,sessionStorage].some(s=>Object.values(s)
      .some(value=>tokens.some(token=>value.includes(token)))),privateText));
  await capture('inbox-empty');
  await close();await switchTo(workspace);await open();
  check('切回原空间后待阅数量和每条状态持久化，跨空间没有额外写入',
    reads.at(-1).workspace===workspace&&same(await rows(),finalPage)&&
    (await get('/api/attention')).unread_reply_count===synced.unread_count&&
    same(await snapshot(),synced)&&writes.length===attempts+2);
  await close();
}).catch(error=>{console.error(error);process.exitCode=1;});
