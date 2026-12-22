/* Cross-task reply lookup, return navigation and undo against real mock runs. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reply-library',async({page,at,first,append,waitForCompletedTurn,check,settle,sizes,capture,active,geometry,gate,fs})=>{
  const path='/api/reply-library',task='/api/tasks/'+first,marks=task+'/reply-marks';
  const field=name=>at('#reply-library-'+name),dialog=field('dialog'),results=field('results');
  const opener=at('#run-reply-library'),search=field('search'),visibility=field('visibility');
  const item=id=>at('[data-reply-open="'+id+'"]'),remove=id=>at('[data-reply-remove="'+id+'"]');
  const rows=()=>results.locator('[data-reply-open]').evaluateAll(nodes=>nodes.map(el=>el.dataset.replyOpen));
  const reads=[],writes=[];
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname===path)reads.push({method:request.method(),workspace:request.headers()['x-agent-workspace'],params:Object.fromEntries(url.searchParams)});
    if(url.pathname.endsWith('/reply-marks')&&request.method()==='POST')writes.push({path:url.pathname,body:request.postDataJSON()});
  });
  const read=async action=>{
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path),action()]);
    await response.finished();await settle();
  };
  const submit=async value=>{await search.fill(value);await read(()=>search.press('Enter'));};
  const scope=value=>read(()=>visibility.selectOption(value,{force:true}));
  const close=async()=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();};
  const layout=async(width,height,theme,scale)=>{
    await sizes(width,theme,scale,height);
    const metrics=await dialog.evaluate(d=>{
      const list=d.querySelector('#reply-library-results');
      const inside=el=>{
        const r=el.getBoundingClientRect();
        return r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
      };
      const visible=[d,list,...d.querySelectorAll('button')].filter(el=>el.getClientRects().length);
      const fixed=visible.filter(el=>!list.contains(el));
      return {inside:fixed.every(inside),height:list.clientHeight,overflow:visible.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
    });
    geometry.push({width,height,theme,scale,...metrics});
    await capture('marked-'+width+'-'+height);
    check([width,height,theme,scale].join(' ')+' 列表可阅读，操作可见且无横向溢出',metrics.inside&&metrics.height>=100&&!metrics.overflow.length);
  };

  // Mark several replies from one conversation in an order different from
  // their turn numbers. The mock model includes each request in its reply.
  const literal='华东 [v2.3]',omitted='未标记的内部备忘',title='本周签收复查';
  const messages=[
    '核对'+literal+' <img id=reply-library-markup src=x> 📦',
    omitted,'请补充交付时限','请整理客户反馈','请列出到货清单',
    '请核对以下编号 '+'WMS-2026-'.repeat(32)+' 以及实际接收时间'
  ];
  await fs.writeFile(gate,'ready');
  for(const [index,message] of messages.entries()){
    await append(message);await waitForCompletedTurn(index+2);
  }
  const {other,marked,skipped,workspace}=await page.evaluate(async({task,title})=>{
    const {conversation}=await api(task);
    await api(task+'/name',{name:title,revision:0});
    const marked=[];
    for(const number of [1,2,5,4,6,7]){
      const {run_id}=conversation.turns[number-1];
      await api(task+'/reply-marks',{number,run_id,revision:0,marked:true});
      marked.unshift(run_id);
    }
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const {run}=await api('/api/tasks',{goal:'检查上周已交付订单',agent_id:agent.id,
      agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
    navigate('runs',run.run_id);
    return {other:run.run_id,marked,skipped:conversation.turns[2].run_id,workspace:state.workspaceId};
  },{task,title});
  await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id&&
    state.detail.conversation.turns[0].status==='SUCCEEDED'&&!state.detail.conversation.active,other,{timeout:30000});
  await page.evaluate(async id=>{
    await api('/api/tasks/'+id+'/reply-marks',{number:1,run_id:id,revision:0,marked:true});
    await api('/api/tasks/'+id+'/archive',{archived:true,revision:0});
    navigate('runs');
  },other);
  await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending);
  await opener.waitFor();await settle();
  const all=[other,...marked],second=marked.at(-2);
  writes.length=0;
  check('普通任务列表不会预取私有回复内容',reads.length===0);
  await read(()=>opener.press('Enter'));
  check('键盘打开后聚焦搜索框，按当前工作空间只读获取标记',await active()==='reply-library-search'&&
    reads.length===1&&reads[0].method==='GET'&&reads[0].workspace===workspace&&reads[0].params.limit==='25');
  check('按标记时间显示各任务的独立轮次，默认含已归档任务',same(await rows(),all)&&
    (await item(other).innerText()).includes('已归档')&&(await item(second).innerText()).includes(title)&&
    /第\s*2\s*轮/.test(await item(second).innerText()));
  check('未标记的轮次和正文不出现在列表',!await item(skipped).count()&&!(await results.textContent()).includes(omitted));
  await layout(1440,900,'light','100%');
  await layout(1024,768,'dark','200%');
  await layout(1024,600,'light','100%');
  await submit(literal.toUpperCase());
  check('逐字搜索保留大小写和原文标签，匹配片段以纯文本高亮',same(await rows(),[second])&&
    await item(second).locator('mark').first().textContent()===literal&&(await item(second).textContent()).includes('<img')&&
    !await dialog.locator('img').count());
  await submit(title);
  check('以最新任务名称找回该任务的全部已标记回复',same(await rows(),marked));
  await submit(omitted);
  check('无匹配时提供重置入口',!(await rows()).length&&await field('reset').isVisible());
  await read(()=>field('reset').click());
  check('重置后恢复完整结果',await search.inputValue()===''&&await visibility.inputValue()==='all'&&same(await rows(),all));
  await scope('archived');
  check('仅查看已归档任务中的标记',same(await rows(),[other]));
  await scope('active');await submit('离线模拟');
  check('未归档范围和正文关键词同时生效',same(await rows(),marked)&&await results.locator('mark').count()>=marked.length);

  // Restore a non-zero scroll position and the original reply, even when the
  // underlying history list is rendered again on returning from the task.
  await item(second).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  await item(second).focus();await settle();
  const top=await results.evaluate(el=>el.scrollTop);
  await item(second).press('Enter');
  await page.waitForFunction(id=>state.selected===id&&state.detail?.conversation?.id===id&&!state.busy&&
    document.activeElement.id==='task-reply-body-2',first);
  check('打开指定回复时定位精确轮次，关键词未进入地址栏',new URL(page.url()).hash==='#/runs/'+first+'/turn/2/assistant'&&
    (await at('#task-reply-body-2').textContent()).includes(literal)&&await dialog.isHidden());
  await page.goBack();await dialog.waitFor();
  await page.waitForFunction(id=>document.activeElement.dataset.replyOpen===id,second);await settle();
  check('浏览器返回后恢复搜索条件、滚动和原结果焦点',await search.inputValue()==='离线模拟'&&
    await visibility.inputValue()==='active'&&same(await rows(),marked)&&top>0&&Math.abs(await results.evaluate(el=>el.scrollTop)-top)<3);
  await read(()=>field('reset').click());
  check('重置同时清除归档范围和文字',await visibility.inputValue()==='all'&&await search.inputValue()===''&&same(await rows(),all));

  // Exercise real cursor boundaries using small pages in the test transport.
  const match=url=>url.pathname===path;
  const narrow=route=>{
    const url=new URL(route.request().url());url.searchParams.set('limit','2');
    return route.continue({url:url.href});
  };
  await page.route(match,narrow);
  await read(()=>field('refresh').click());
  check('首页只展示实际读取的两条结果',same(await rows(),all.slice(0,2))&&await field('next').isEnabled());
  await read(()=>field('next').press('Enter'));
  check('下一页沿用服务端游标且没有重复项',same(await rows(),all.slice(2,4))&&!!reads.at(-1).params.cursor);
  await read(()=>field('prev').click());
  check('上一页回到最初的结果',same(await rows(),all.slice(0,2)));
  await page.unroute(match,narrow);
  await read(()=>field('refresh').click());

  await page.route(match,route=>route.fulfill({status:503,json:{error:'模拟读取失败'}}),{times:1});
  await submit(literal);await field('retry').waitFor();
  const failed=reads.at(-1);
  await read(()=>field('retry').press('Enter'));
  check('读取失败保留条件，重试沿用原请求且没有写入',failed.params.search===literal&&same(reads.at(-1),failed)&&
    same(await rows(),[second])&&!writes.length);
  await read(()=>field('reset').click());
  const held=Promise.withResolvers();
  await page.route('**'+marks,async route=>{await held.promise;await route.continue();},{times:1});
  try{
    await Promise.all([page.waitForRequest('**'+marks),remove(second).press('Enter')]);
    await page.evaluate(id=>document.querySelector('[data-reply-remove="'+id+'"]')?.click(),second);
    await settle();
    check('取消标记在途时重复激活只发送原轮次和版本',same(writes,[
      {path:marks,body:{number:2,run_id:second,revision:1,marked:false}}
    ]));
  }finally{held.resolve();}
  await field('undo').waitFor();await item(second).waitFor({state:'hidden'});await settle();
  check('只移除目标回复，其他任务与轮次不变',same(await rows(),all.filter(id=>id!==second)));
  await field('undo').press('Enter');await item(second).waitFor();await settle();
  check('撤销使用服务端确认的新版本，恢复后排在最新位置',writes.length===2&&
    same(writes[1],{path:marks,body:{number:2,run_id:second,revision:2,marked:true}})&&
    same(await rows(),[second,...all.filter(id=>id!==second)]));
  check('撤销结果已持久化且未变更任务名称与对话轮次',await page.evaluate(async({task,second,title})=>{
    const detail=await api(task),mark=detail.reply_marks.marks.find(m=>m.run_id===second);
    return mark?.revision===3&&mark.marked&&detail.task_name.name===title&&detail.conversation.turns.length===7;
  },{task,second,title}));

  // A delayed read may finish after Escape even if the client has aborted it.
  await page.evaluate(path=>{
    const original=window.fetch;
    window.fetch=async(url,options)=>{
      if(new URL(url,location.href).pathname!==path)return original(url,options);
      window.fetch=original;
      const response=await original(url,{...options,signal:undefined});
      return new Promise(resolve=>{window.releaseLibraryRead=()=>resolve(response);});
    };
  },path);
  await field('refresh').click();await page.waitForFunction(()=>!!window.releaseLibraryRead);
  await close();
  check('读取期间关闭后返回原入口',await active()==='run-reply-library');
  await page.evaluate(()=>releaseLibraryRead());await settle();
  check('迟到的响应不重开对话框或抢走焦点',await dialog.isHidden()&&await active()==='run-reply-library'&&writes.length===2);

  await page.keyboard.press('Control+k');
  const command=at('#command-input');
  await command.fill('已标记回复');
  await page.waitForFunction(()=>state.commandItems?.[state.commandIndex]?.key==='command:marked-replies');
  await read(()=>command.press('Enter'));
  check('全局命令可以打开当前空间的标记，搜索词相互独立',await active()==='reply-library-search'&&
    await search.inputValue()===''&&same(await rows(),[second,...all.filter(id=>id!==second)]));
  await search.press('ArrowDown');
  check('从搜索框按下方向键可直接进入首条回复',await item(second).evaluate(el=>el===document.activeElement));
  await page.route('**'+marks,async route=>{
    await route.fetch();
    await route.abort('failed');
  },{times:1});
  await read(()=>remove(second).click());
  check('取消标记回执丢失后只读核对成功，仍可撤销',writes.length===3&&await field('undo').isVisible()&&
    (await field('notice').innerText()).includes('已核对')&&!await item(second).count());
  await layout(1024,600,'dark','200%');
  await sizes(1280,'light','100%');

  // A second client has re-marked, then removed the same reply. Undoing our
  // own edit must not change that newer choice or send a new version silently.
  await page.evaluate(async({marks,second})=>{
    for(const revision of [4,5])await api(marks,{number:2,run_id:second,revision,marked:revision===4});
  },{marks,second});
  await read(()=>field('undo').click());
  check('撤销遇到其他窗口的更新时保留对方选择，不自动覆盖或重发',writes.length===6&&
    writes.at(-1).body.revision===4&&!await item(second).count()&&await field('undo').isHidden()&&
    (await field('notice').innerText()).includes('已变化')&&await page.evaluate(async({marks,second})=>{
      const current=(await api(marks)).marks.find(m=>m.run_id===second);
      return current.revision===6&&!current.marked;
    },{marks,second}));
  await page.evaluate(path=>{
    const original=window.fetch;
    window.fetch=async(url,options)=>{
      if(new URL(url,location.href).pathname!==path)return original(url,options);
      window.fetch=original;
      const response=await original(url,{...options,signal:undefined});
      return new Promise(resolve=>{window.releaseOldSearch=()=>resolve(response);});
    };
  },path);
  await search.fill(title);await search.press('Enter');await page.waitForFunction(()=>!!window.releaseOldSearch);
  await submit('上周已交付');
  await page.evaluate(()=>releaseOldSearch());await settle();
  check('迟到的旧查询不能替换新结果',same(await rows(),[other])&&await search.inputValue()==='上周已交付');
  await close();
  check('关闭时清空私有列表及搜索文字，焦点返回打开命令的控件',await dialog.innerHTML()===''&&await active()==='run-reply-library');
}).catch(error=>{console.error(error);process.exitCode=1;});
