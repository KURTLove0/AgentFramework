/* Real drafts and a competing browser tab against the disposable mock service. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-inbox',async({page,at,editor,first,check,settle,sizes,capture,active,geometry})=>{
  const path='/api/draft-context',field=name=>at('#draft-inbox-'+name);
  const open=at('#workbench-drafts'),dialog=field('dialog'),list=field('list');
  const search=field('search'),body=field('body'),copy=field('copy'),resume=field('continue');
  const row=id=>list.locator('[data-draft-task="'+id+'"]');
  const view=name=>dialog.locator('[data-draft-view="'+name+'"]');
  const rows=()=>list.locator('[data-draft-task]').evaluateAll(nodes=>nodes.map(el=>el.dataset.draftTask).sort());
  const read=async action=>{
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path),action()]);
    await response.finished();await settle();
  };
  const close=async()=>{
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
  };
  const query=async (value,count,expected)=>{
    await search.fill(value);
    await page.waitForFunction(n=>document.querySelectorAll('#draft-inbox-list [data-draft-task]').length===n,count);
    if(expected)await row(expected).waitFor();
    await settle();
  };
  const save=async text=>{
    await editor.fill(text);
    await page.waitForFunction(value=>readChatDraft()?.sharedSaved&&readChatDraft().text===value,text);
  };
  const copied=async text=>{
    const previous=await page.evaluate(()=>window.inboxCopies.length);
    await copy.click();
    await page.waitForFunction(n=>window.inboxCopies.length>n,previous);
    return page.evaluate(({previous,text})=>window.inboxCopies.length===previous+1&&window.inboxCopies.at(-1)===text,{previous,text});
  };
  const snapshot=()=>page.evaluate(()=>[sessionStorage,localStorage].map(storage=>Object.keys(storage)
    .filter(key=>/^task-chat-(?:draft|tab):/.test(key)).sort().map(key=>[key,storage.getItem(key)])));
  const layout=async(width,height,theme,scale)=>{
    await sizes(width,theme,scale,height);
    const metrics=await dialog.evaluate(d=>{
      const targets=[d,...['search','list','body','copy','continue','refresh'].map(id=>d.querySelector('#draft-inbox-'+id))];
      const clipped=targets.filter(el=>{
        const box=el.getBoundingClientRect();
        return box.top< -1||box.left< -1||box.bottom>innerHeight+1||box.right>innerWidth+1||
          !box.width||!box.height||el.scrollWidth>el.clientWidth+2;
      }).map(el=>el.id);
      return {clipped,list:targets[2].clientHeight,body:targets[3].clientHeight};
    });
    geometry.push({width,height,theme,scale,...metrics});
    await capture('inbox-'+[width,height,theme,scale].join('-'));
    if(metrics.clipped.length)console.error(metrics);
    check([width,height,theme,scale].join(' ')+' 任务与长草稿可阅读，复制和继续按钮可见',
      !metrics.clipped.length&&metrics.list>=60&&metrics.body>=60);
  };

  const probe='WMS-Draft-Private',foreign='其他身份的输入',title='六月签收安排';
  const firstText='  '+probe+' <img id=draft-inbox-markup src=x> 📦\n'+
    '安排到货复检，记录每次复检日期。\n'.repeat(100)+'X'.repeat(400)+'\n末尾 [a+b]%  ';
  const local=probe+' 本页修改的仓库记录',shared=probe+' 另一页的核验日期';
  await save(firstText);
  const {other,legacy,workspace}=await page.evaluate(async({first,title,foreign})=>{
    await api('/api/tasks/'+first+'/name',{name:title,revision:0});
    await api('/api/tasks/'+first+'/archive',{archived:true,revision:0});
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const create=async goal=>(await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,
      request_id:crypto.randomUUID(),clear_draft:false})).run.run_id;
    const {tenant,principal}=state.meta,workspace=state.workspaceId;
    const legacy=[];
    for(let index=1;index<=6;index++){
      const id=await create('上月交接记录 '+index);
      legacy.push(id);
      localStorage.setItem('task-chat-draft:'+ [tenant,workspace,principal,id].join(':'),'未完成的历史备注 '+index);
    }
    for(const [i,parts] of [[tenant+'2',workspace,principal],[tenant,workspace+'2',principal],[tenant,workspace,principal+'2']].entries()){
      const scope=[...parts,'other-'+i].join(':');
      localStorage.setItem(chatDraftSharedKey(scope),JSON.stringify({v:1,text:foreign,stamp:crypto.randomUUID()}));
      sessionStorage.setItem(chatDraftTabKey(scope),JSON.stringify({v:1,scope,text:foreign,base:null}));
    }
    const other=await create('确认周转仓收货记录');
    navigate('runs',other);
    return {other,legacy,workspace};
  },{first,title,foreign});
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&
    state.detail.conversation.turns[0].status==='SUCCEEDED',other,{timeout:30000});
  await save(local);
  const secondTab=await page.context().newPage();
  try{
    await secondTab.goto(page.url());
    const secondInput=secondTab.locator('#task-chat-input');await secondInput.waitFor();
    check('同一浏览器的新标签页可读取共享草稿',await secondInput.inputValue()===local);
    await secondInput.fill(shared);
    await secondTab.waitForFunction(text=>readChatDraft()?.sharedSaved&&readChatDraft().text===text,shared);
  }finally{await secondTab.close();await page.bringToFront();}
  await at('#chat-draft-status [data-chat-draft-review]').waitFor();
  check('共享版本变化时原标签页保留自己的草稿',await editor.inputValue()===local);
  await page.evaluate(()=>{
    window.inboxCopies=[];navigator.clipboard.writeText=async text=>{inboxCopies.push(text);};
    navigate('workbench');
  });
  await open.waitFor();await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
  const drafts=[first,other,...legacy].sort(),before=await snapshot(),requests=[],writes=[],contexts=[];
  page.on('request',request=>{
    const url=new URL(request.url()),data=request.postData()||'';
    requests.push(decodeURIComponent(url.href)+data);
    if(url.pathname===path)contexts.push({method:request.method(),workspace:request.headers()['x-agent-workspace'],body:request.postDataJSON()});
    else if(request.method()!=='GET')writes.push(url.pathname);
  });
  await read(()=>open.press('Enter'));await row(first).waitFor();
  check('键盘打开后聚焦搜索框，合并同一任务的多份副本',await active()==='draft-inbox-search'&&same(await rows(),drafts));
  check('只提交当前账号和空间的任务编号，跨身份副本不可见',contexts.length===1&&contexts[0].method==='POST'&&
    contexts[0].workspace===workspace&&same(Object.keys(contexts[0].body),['task_ids'])&&
    same([...contexts[0].body.task_ids].sort(),drafts)&&!(await dialog.textContent()).includes(foreign));
  check('历史草稿关联当前任务名及归档状态',(await row(first).textContent()).includes(title)&&
    (await row(first).textContent()).includes('已归档')&&(await row(legacy[0]).textContent()).includes('上月交接记录 1'));
  await row(first).press('Enter');await settle();
  check('草稿预览逐字保留空格、换行和标签，标签不会被执行',await body.textContent()===firstText&&
    !await dialog.locator('img').count());
  await layout(1440,900,'light','100%');
  await layout(1024,768,'dark','200%');
  await layout(1024,600,'light','100%');
  check('长草稿可以滚动到底部',await body.evaluate(el=>{
    el.scrollTop=el.scrollHeight;return el.scrollTop>0&&el.scrollHeight-el.scrollTop-el.clientHeight<2;
  }));
  check('复制使用完整原文',await copied(firstText));
  await query(foreign,0);check('搜索不返回其他账号或工作空间的草稿',!(await rows()).length);
  await query(title,1,first);check('按任务名称查找已归档任务',same(await rows(),[first]));
  await query(legacy[0],1,legacy[0]);check('按任务编号找回旧版草稿',same(await rows(),[legacy[0]]));
  await query('末尾 [a+b]%',1,first);
  check('逐字搜索长稿末尾并直接定位匹配的原文',same(await rows(),[first])&&await body.textContent()===firstText&&
    await body.evaluate(el=>{
      const hit=el.querySelector('mark')?.getBoundingClientRect(),box=el.getBoundingClientRect();
      return hit&&el.scrollTop>0&&hit.top>=box.top&&hit.bottom<=box.bottom;
    }));
  await query('另一页的核验日期',1,other);check('共享版本的正文也能命中对应任务',same(await rows(),[other]));
  await query('',drafts.length);
  check('搜索全程在本地执行，浏览和复制未写入草稿',contexts.length===1&&!writes.length&&
    !requests.some(value=>value.includes(probe)||value.includes('[a+b]')||value.includes('另一页的核验日期'))&&same(await snapshot(),before));
  await row(other).click();await view('draft').click();
  check('冲突时可独立查看本页原文',await body.textContent()===local);
  await view('shared').click();await capture('conflict');
  check('查看和复制另一页版本不替换本页输入',await body.textContent()===shared&&await copied(shared)&&same(await snapshot(),before));
  await close();
  check('关闭草稿箱后焦点回到工作台入口',await active()==='workbench-drafts');

  await page.route('**'+path,route=>route.fulfill({status:503,json:{error:'模拟名称读取失败'}}),{times:1});
  await read(()=>open.click());await row(first).click();
  check('名称服务不可用时仍能复制原文',await body.textContent()===firstText&&await copied(firstText)&&same(await snapshot(),before));
  await read(()=>field('refresh').click());
  check('刷新后恢复任务名称，保留原始草稿',(await row(first).textContent()).includes(title)&&same(await snapshot(),before));
  await query('末尾 [a+b]%',1);await row(first).click();await resume.press('Enter');
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&document.activeElement.id==='task-chat-input',first);
  check('继续编辑定位原对话输入框，不发送、不解除归档',await editor.inputValue()===firstText&&
    new URL(page.url()).hash==='#/runs/'+first&&await page.evaluate(()=>state.detail.archive?.archived&&state.detail.conversation.turns.length===1));
  await page.goBack();await dialog.waitFor();await row(first).waitFor();await settle();
  check('浏览器返回草稿箱后恢复原查询与所选正文',await search.inputValue()==='末尾 [a+b]%'&&
    same(await rows(),[first])&&await body.textContent()===firstText);
  await query('',drafts.length);await row(other).click();await view('shared').click();await resume.click();
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&document.activeElement.matches('[data-chat-draft-review]'),other);
  check('冲突时继续编辑先定位核对入口，保留双方内容',await editor.inputValue()===local&&
    await page.evaluate(text=>readSharedChatDraft(taskChatScope()).text===text,shared));
  check('整个浏览过程没有发送消息、恢复归档或上传正文',!writes.length&&
    !requests.some(value=>value.includes(probe)||value.includes('另一页的核验日期'))&&same(await snapshot(),before));
}).catch(error=>{console.error(error);process.exitCode=1;});
