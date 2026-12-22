/* Private draft import with real mock conversations, synthetic recovery records,
 * another tab and controlled storage/network failures. No external model. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-backup-faults',async({
  page,at,first,editor,check,settle,capture,active,sizes,geometry
})=>{
  const secret='DraftTransferSecret',mine=secret+' 本页继续输入',theirs=secret+' 对方新增';
  const text=secret+' <img src=x id=imported-html> 📦\n末行保留空格  ';
  await editor.fill(mine);
  await page.waitForFunction(value=>readChatDraft()?.sharedSaved&&readChatDraft().text===value,mine);
  const {scope,tasks}=await page.evaluate(async({first,secret,theirs})=>{
    const {tenant,principal}=state.meta,workspace=state.workspaceId;
    const scope={tenant,workspace,principal};
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const tasks={conflict:first};
    for(const key of ['pending','queue','corrupt','brokenTab','legacy','ready','race','blocked','partial','free']){
      const {run}=await api('/api/tasks',{goal:'检查仓库交接记录 '+key,agent_id:agent.id,
        agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      tasks[key]=run.run_id;
    }
    const key=task=>[tenant,workspace,principal,task].join(':');
    const messageScope={...scope,task:tasks.pending};
    sessionStorage.setItem(taskMessageKey(messageScope),JSON.stringify({
      scope:messageScope,payload:{request_id:crypto.randomUUID(),content:secret+' 待核对发送',revision:1}
    }));
    sessionStorage.setItem(queueEditKey(tasks.queue),JSON.stringify({
      v:1,turn:2,content:secret+' 排队修改',revision:0,needsReview:true
    }));
    localStorage.setItem(chatDraftSharedKey(key(first)),JSON.stringify({v:1,text:theirs,stamp:crypto.randomUUID()}));
    localStorage.setItem(chatDraftSharedKey(key(tasks.corrupt)),'{"v":');
    sessionStorage.setItem(chatDraftTabKey(key(tasks.brokenTab)),'{"scope":"broken"}');
    localStorage.setItem('task-chat-draft:'+key(tasks.legacy),secret+' 旧版草稿');
    navigate('workbench');return {scope,tasks};
  },{first,secret,theirs});
  await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
  const path='/api/draft-context',requests=[],contexts=[],writes=[],downloads=[];
  const isContext=req=>new URL(req.url()).pathname===path;
  page.on('request',req=>{
    requests.push(req.url()+' '+(req.postData()||''));
    if(isContext(req))contexts.push({workspace:req.headers()['x-agent-workspace'],token:!!req.headers()['x-agent-token'],
      method:req.method(),body:req.postDataJSON()});
    else if(req.method()!=='GET')writes.push(new URL(req.url()).pathname);
  });
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  const snapshot=()=>page.evaluate(()=>{
    const values=s=>Object.keys(s).filter(key=>/^task-(chat-draft|chat-tab|message|queue-edit):/.test(key))
      .sort().map(key=>[key,s.getItem(key)]);
    return {shared:values(localStorage),tab:values(sessionStorage),edited:Array.from(taskChatUI.drafts),
      records:Array.from(chatDraftRecords.values(),r=>[r.scope,r.base,r.text,r.updated_at])};
  });
  const scopeFor=task=>[scope.tenant,scope.workspace,scope.principal,task].join(':');
  const fresh=task=>page.evaluate(key=>!chatDraftRecords.has(key)&&!taskChatUI.drafts.has(key)&&
    sessionStorage.getItem(chatDraftTabKey(key))===null&&localStorage.getItem(chatDraftSharedKey(key))===null,scopeFor(task));
  const field=key=>at('#draft-backup-'+key),back=field('back'),view=field('view'),file=field('file');
  const error=field('error'),submit=field('submit'),refresh=field('refresh');
  const restore=at('#draft-inbox-restore'),dialog=at('#draft-inbox-dialog');
  const box=(task,kind='draft')=>view.locator('input[data-backup-task="'+task+'"][data-backup-kind="'+kind+'"]');
  const blocked=async task=>!await box(task).count()||await box(task).isDisabled();
  const read=async action=>{
    const [res]=await Promise.all([page.waitForResponse(isContext),action()]);
    await res.finished();await settle();return res;
  };
  const open=async()=>{
    await restore.click();await field('choose').waitFor();await settle();
  };
  const exit=async()=>{
    await back.click();await view.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.querySelector('#draft-inbox-refresh')?.getAttribute('aria-busy')==='false');
    await settle();
  };
  const draft=(task,value=text)=>({task,kind:'draft',text:value,updated_at:1748999999999});
  const backup=(...items)=>({...scope,format:'agent-framework/message-drafts',version:1,created_at:1750000000000,items});
  const upload=data=>file.setInputFiles({name:'message-drafts.json',mimeType:'application/json',
    buffer:Buffer.from(typeof data==='string'?data:JSON.stringify(data))});
  const load=async data=>read(()=>upload(data));
  const once=handler=>page.route(u=>u.pathname===path,handler,{times:1});
  const forbid=()=>once(route=>route.fulfill({status:503,json:{error:'读取失败 <img id=imported-html src=x>'}}));
  const before=await snapshot(),valid=backup(draft(tasks.ready));
  await read(()=>at('#workbench-drafts').click());
  await at('#draft-inbox-backup').click();await box(first,'shared').waitFor();
  check('备份提供冲突双方的原稿，未替用户选择版本',
    await box(first).isEnabled()&&await box(first,'shared').isEnabled()&&!await box(first).isChecked()&&
    !await box(first,'shared').isChecked());
  await box(first).check();await box(first,'shared').check();
  check('本页输入与共享副本可同时选择，勾选不修改现有记录或自动下载',
    await box(first).isChecked()&&await box(first,'shared').isChecked()&&!downloads.length&&same(await snapshot(),before));
  check('仅有发送记录或排队修改的任务不能导出为普通草稿',
    await blocked(tasks.pending)&&await blocked(tasks.queue)&&!(await view.textContent()).includes(secret+' 待核对发送')&&
    !(await view.textContent()).includes(secret+' 排队修改'));
  const prior=await page.evaluate(key=>{
    const shared=chatDraftSharedKey(key),value=localStorage.getItem(shared);
    localStorage.setItem(shared,JSON.stringify({v:1,text:'更新后的共享副本',stamp:crypto.randomUUID()}));
    return value;
  },scopeFor(first));
  await submit.click();await settle();
  check('备份前另一版本已经变化，拒绝下载过期或不完整的文件',
    !downloads.length&&/变化/.test(await error.innerText()));
  await page.evaluate(({key,prior})=>localStorage.setItem(chatDraftSharedKey(key),prior),{key:scopeFor(first),prior});
  await exit();

  for(const [label,data] of [
    ['无法解析的 JSON','{"items": ['],
    ['版本不支持',{...valid,version:2}],
    ['租户不同',{...valid,tenant:scope.tenant+'2'}],
    ['账号不同',{...valid,principal:scope.principal+'2'}],
    ['工作空间不同',{...valid,workspace:scope.workspace+'2'}],
    ['任务编号无效',backup(draft('../other'))],
    ['重复的草稿版本',backup(draft(tasks.ready),draft(tasks.ready,'另一份'))],
    ['带有未确认发送记录的文件',backup({...draft(tasks.ready),kind:'pending'})],
    ['正文含无效代理项',backup(draft(tasks.ready,secret+'\ud800'))],
    ['正文超出编辑器长度',backup(draft(tasks.ready,secret+'🧾'.repeat(8000)))]
  ]){
    await open();const count=contexts.length;
    await upload(data);await error.waitFor();await settle();
    check('拒绝导入（'+label+'），没有查找任务或保留正文',
      contexts.length===count&&!(await view.textContent()).includes(secret)&&
      !await view.locator('input[data-backup-task]').count()&&same(await snapshot(),before));
    await exit();
  }
  await open();await forbid();
  const unavailable=await load(valid);await error.waitFor();
  check('任务名称读取失败时不允许恢复，保留只读重试入口',
    unavailable.status()===503&&await blocked(tasks.ready)&&await refresh.isEnabled()&&
    !await dialog.locator('#imported-html').count()&&same(await snapshot(),before));
  await read(()=>refresh.click());await box(tasks.ready).waitFor();
  check('重新读取任务只发送本次文件的任务编号，草稿未默认勾选',
    same(contexts.at(-1).body,{task_ids:[tasks.ready]})&&!await box(tasks.ready).isChecked()&&
    await box(tasks.ready).isEnabled()&&same(await snapshot(),before));
  const unrequested='不属于所选任务的标题';
  await once(route=>route.fulfill({json:{tasks:[
    {task_id:tasks.ready,title:'原任务',archived:false},{task_id:first,title:unrequested,archived:false}
  ]}}));
  await read(()=>refresh.click());await error.waitFor();
  check('响应夹带未请求的任务时拒绝整组结果，不显示额外标题',
    !(await view.textContent()).includes(unrequested)&&await blocked(tasks.ready)&&same(await snapshot(),before));
  await exit();

  await page.evaluate(()=>{Object.defineProperty(navigator,'locks',{value:null,configurable:true});});
  await open();await load(valid);
  check('浏览器不能协调多页写入时仍可查看文件，不开放恢复',
    await box(tasks.ready).isDisabled()&&await fresh(tasks.ready));
  await page.evaluate(()=>{delete navigator.locks;});await exit();

  const alternate=secret+' 共享版本已更换';
  await open();await load(backup(draft(tasks.ready),{...draft(tasks.ready,alternate),kind:'shared'}));
  await field('all').click();
  check('同任务的两个版本不由全选决定，需先核对并手动选择',
    !await box(tasks.ready).isChecked()&&!await box(tasks.ready,'shared').isChecked());
  await box(tasks.ready).check();await field('search').fill('共享版本已更换');
  check('只匹配未勾选副本时不会提示取消另一个版本的选择',
    !await box(tasks.ready).count()&&!await box(tasks.ready,'shared').isChecked()&&
    (await field('all').isDisabled()||!(await field('all').textContent()).includes('取消')));
  await box(tasks.ready,'shared').check();await field('search').fill('');
  check('切换副本自动取消同一任务的旧勾选，不改动任何草稿',
    !await box(tasks.ready).isChecked()&&await box(tasks.ready,'shared').isChecked()&&
    await field('text').textContent()===alternate&&same(await snapshot(),before));
  const priorReads=contexts.length;
  await upload({...valid,principal:scope.principal+'2'});await error.waitFor();await settle();
  check('选择其他账号文件时清空先前预览和勾选，不继续查找任务',
    contexts.length===priorReads&&!await view.locator('input[data-backup-task]').count()&&
    !(await view.textContent()).includes(secret)&&await submit.isDisabled());
  await exit();

  const ghost='not-registered-'+first;
  const blockedIds=[tasks.conflict,tasks.pending,tasks.queue,tasks.corrupt,tasks.brokenTab,tasks.legacy,ghost];
  await open();await load(backup(...[...blockedIds,tasks.ready].map(t=>draft(t))));
  await box(tasks.ready).waitFor();
  for(const [i,caption] of ['本页与共享草稿发生冲突','存在未核对的发送','存在未保存的排队修改',
    '共享副本损坏','本标签页副本损坏','旧版草稿仍有内容','服务端未找到原任务'].entries()){
    check(caption+'时禁用恢复并保留原有记录',
      await box(blockedIds[i]).isDisabled()&&!await box(blockedIds[i]).isChecked()&&same(await snapshot(),before));
  }
  await field('all').click();
  check('全选跳过不可恢复的记录，预览和选择不会触发写入',
    same(await view.locator('input[data-backup-task]:checked').evaluateAll(els=>els.map(e=>e.dataset.backupTask)),[tasks.ready])&&
    !await dialog.locator('#imported-html').count()&&!writes.length&&!downloads.length&&same(await snapshot(),before));
  await capture('backup-blocked');
  await forbid();
  const submitFailed=await read(()=>submit.click());await error.waitFor();
  check('提交前再次核对原任务，服务中断时不凭预览写入',
    submitFailed.status()===503&&await fresh(tasks.ready)&&same(await snapshot(),before));
  await exit();
  await open();await load(valid);await box(tasks.ready).check();
  await once(route=>route.fulfill({json:{tasks:[]}}));
  await read(()=>submit.click());
  check('预览后原任务不可见则跳过，即使本地输入仍为空',
    await fresh(tasks.ready)&&same(await snapshot(),before)&&await blocked(tasks.ready));
  await exit();

  const done=async n=>{
    await page.waitForFunction(n=>{
      const btn=document.querySelector('#draft-backup-submit');
      return btn?.getAttribute('aria-busy')!=='true'&&
        document.querySelector('#draft-backup-status')?.textContent.includes('已恢复 '+n+' 份');
    },n);
    await settle();
  };
  const rowState=(task,key)=>page.evaluate(({task,key})=>({
    shared:localStorage.getItem(chatDraftSharedKey(key)),tab:sessionStorage.getItem(chatDraftTabKey(key)),
    draft:taskChatUI.drafts.get(key),record:chatDraftRecords.get(key)?.text,
    message:sessionStorage.getItem(taskMessageKey({tenant:state.meta.tenant,workspace:state.workspaceId,
      principal:state.meta.principal,task}))
  }),{task,key:scopeFor(task)});

  // Clearing a draft after preview changes its revision even if it is empty
  // again. A fresh import may adopt the new baseline after explicit review.
  await open();await load(valid);await box(tasks.ready).check();
  const cleared=await page.evaluate(key=>{
    const entry=JSON.stringify({v:1,text:'',stamp:crypto.randomUUID()});
    localStorage.setItem(chatDraftSharedKey(key),entry);
    return entry;
  },scopeFor(tasks.ready));
  await submit.click();await done(0);
  const unchanged=await rowState(tasks.ready);
  check('预览后另一页清空草稿时，版本已变化，不能因为内容为空就覆盖',
    unchanged.shared===cleared&&unchanged.tab===null&&unchanged.draft===undefined&&unchanged.record===undefined);
  await exit();
  await page.evaluate(key=>localStorage.removeItem(chatDraftSharedKey(key)),scopeFor(tasks.ready));

  // Between the preview and commit, a local recovery record appears first.
  await open();await load(backup(draft(tasks.blocked)));await box(tasks.blocked).check();
  const changed=await page.evaluate(({scope,task,secret})=>{
    const record={scope:{...scope,task},payload:{content:secret+' 最新发送记录',request_id:crypto.randomUUID(),revision:7}};
    const raw=JSON.stringify(record);
    sessionStorage.setItem(taskMessageKey(record.scope),raw);return raw;
  },{scope,task:tasks.blocked,secret});
  await submit.click();await done(0);
  check('提交前新增发送记录时不覆盖或更改该请求副本',
    await fresh(tasks.blocked)&&(await rowState(tasks.blocked)).message===changed&&await blocked(tasks.blocked));
  await exit();

  // Hold the lock through completion. The other selected row must still
  // restore, without scheduling a later write to the busy row.
  const rival=await page.context().newPage(),key=scopeFor(tasks.race);
  const competing=secret+' 另一页刚保存',available='同时选择的空白任务 📦';
  try{
    await rival.goto(page.url());await rival.waitForFunction(()=>state.connected&&!state.busy);
    await page.bringToFront();
    await open();await load(backup(draft(tasks.race),draft(tasks.free,available)));await field('all').click();
    await rival.evaluate(({key,competing})=>new Promise(start=>{
      const shared=chatDraftSharedKey(key);
      void navigator.locks.request(shared,()=>new Promise(release=>{
        window.commitRival=()=>{
          localStorage.setItem(shared,JSON.stringify({v:1,text:competing,stamp:crypto.randomUUID()}));
          release();
        };
        start();
      }));
    }),{key,competing});
    await read(()=>submit.click());
    await done(1);
    check('另一标签页持有同名草稿锁时不抢先写入',await fresh(tasks.race)&&
      (await view.innerText()).includes('其他页面正在保存')&&await blocked(tasks.race));
    check('不等待其他页面释放草稿锁，同批空白任务仍可恢复',
      (await rowState(tasks.free)).record===available&&await page.evaluate(async key=>
        !(await navigator.locks.query()).pending.some(row=>row.name===chatDraftSharedKey(key)),key));
    await rival.evaluate(()=>commitRival());
    await page.waitForFunction(({key,competing})=>
      JSON.parse(localStorage.getItem(chatDraftSharedKey(key)))?.text===competing,{key,competing});
    const current=await rowState(tasks.race);
    check('锁释放前另一页已保存的文字完整保留，本页没有创建冲突副本',
      JSON.parse(current.shared).text===competing&&current.tab===null&&
      current.draft===undefined&&current.record===undefined&&!writes.length);
    await capture('backup-race');
    await exit();
  }finally{await rival.close();await page.bringToFront();}

  const accepted='同批另一份草稿，完整保留。📦';
  await open();await load(backup(draft(tasks.ready),draft(tasks.partial,accepted)));
  await field('all').click();
  await page.evaluate(key=>{
    const original=Storage.prototype.setItem;
    window.endQuotaFault=()=>{Storage.prototype.setItem=original;};
    Storage.prototype.setItem=function(name,value){
      if(this===localStorage&&name===chatDraftSharedKey(key))throw new DOMException('storage full','QuotaExceededError');
      return original.call(this,name,value);
    };
  },scopeFor(tasks.ready));
  await submit.click();await done(1);await page.evaluate(()=>endQuotaFault());
  check('浏览器配额不足时不声称成功，也不留下标签页副本或内存草稿',
    await fresh(tasks.ready)&&!writes.length&&!downloads.length);
  const partial=await rowState(tasks.partial);
  check('一项存储失败不妨碍同批另一项恢复，成功项保留原文和编辑时间',
    partial.record===accepted&&partial.draft===accepted&&JSON.parse(partial.shared).text===accepted&&
    JSON.parse(partial.tab).text===accepted&&JSON.parse(partial.shared).updated_at===draft(tasks.partial).updated_at);
  await capture('backup-quota');
  await sizes(1024,'dark','200%',600);
  const compact=await view.evaluate(section=>{
    const el=key=>section.querySelector('#draft-backup-'+key),text=el('text'),notice=el('feedback');
    const fixed=[section,text,notice,el('list'),el('submit'),el('back'),el('refresh')];
    return {stage:'quota',theme:document.documentElement.dataset.theme,width:innerWidth,height:innerHeight,
      root:parseFloat(getComputedStyle(document.documentElement).fontSize),bodyHeight:text.clientHeight,
      type:parseFloat(getComputedStyle(text).fontSize)/parseFloat(getComputedStyle(document.documentElement).fontSize),
      inside:fixed.every(e=>{
        const b=e.getBoundingClientRect();
        return b.width>0&&b.height>0&&b.left>=-1&&b.top>=-1&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1;
      }),
      overlap:text.getBoundingClientRect().bottom>notice.getBoundingClientRect().top+1||
        notice.getBoundingClientRect().bottom>el('back').getBoundingClientRect().top+1,
      overflow:fixed.filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.id)};
  });
  geometry.push({...compact,scale:'200%'});await capture('backup-quota-large');
  const fits=compact.inside&&!compact.overlap&&!compact.overflow.length&&compact.bodyHeight>=60&&
    compact.root===32&&compact.theme==='dark'&&compact.type>=.8;
  if(!fits)console.error(compact);
  check('双倍字号小窗口中能区分部分恢复与跳过结果，原文和操作仍可见',fits);
  await sizes(1280,'light','100%',800);
  await exit();

  // Delay a successful lookup even after the old file view aborts. The late
  // result must not replace a different file that the user subsequently chose.
  await open();
  await page.evaluate(path=>{
    const fetchTarget=window.fetch;
    window.fetch=async(url,options)=>{
      if(new URL(url,location.href).pathname!==path)return fetchTarget(url,options);
      window.fetch=fetchTarget;
      const response=await fetchTarget(url,{...options,signal:undefined});
      return new Promise(resolve=>{window.releaseDraftLookup=()=>resolve(response);});
    };
  },path);
  await upload(backup(draft(tasks.race,secret+' 旧文件')));
  await page.waitForFunction(()=>!!window.releaseDraftLookup);
  await exit();await open();await load(valid);await box(tasks.ready).waitFor();
  const visible=await view.textContent(),focus=await active();
  await page.evaluate(()=>releaseDraftLookup());await settle();
  check('已退出页面的文件读取迟到时不覆盖当前预览或焦点',
    await view.textContent()===visible&&await active()===focus&&await box(tasks.ready).isEnabled()&&
    !await box(tasks.race).count()&&await fresh(tasks.ready));
  await box(tasks.ready).check();

  const originalCount=contexts.length;
  await once(route=>route.fulfill({status:403,json:{error:'页面会话已失效'}}));
  await page.route('**/api/session',async route=>{
    const session=await (await route.fetch()).json();
    await route.fulfill({json:{...session,principal:'unrelated-principal'}});
  },{times:1});
  await submit.click();await dialog.waitFor({state:'hidden'});await settle();
  check('恢复前身份变更时关闭窗口并清空内容，不向其他账号重发',
    contexts.length===originalCount+1&&!await dialog.textContent()&&await fresh(tasks.ready));
  const validTasks=new Set([...Object.values(tasks),ghost]);
  check('每次服务核对仅携带账号令牌、原工作空间及任务编号',
    contexts.length>0&&contexts.every(r=>r.method==='POST'&&r.token&&r.workspace===scope.workspace&&
      same(Object.keys(r.body),['task_ids'])&&r.body.task_ids.length>0&&
      r.body.task_ids.every(id=>validTasks.has(id))&&new Set(r.body.task_ids).size===r.body.task_ids.length));
  check('没有提交、发送或下载，未恢复的原文没有写入网址、浏览历史或浏览器存储',
    !writes.length&&!downloads.length&&!requests.some(r=>r.includes(secret)||r.includes(accepted)||r.includes(available))&&
    await page.evaluate(text=>!JSON.stringify([location.href,history.state,localStorage,sessionStorage]).includes(
      text.slice(0,text.indexOf('📦'))),text));
}).catch(error=>{console.error(error);process.exitCode=1;});
