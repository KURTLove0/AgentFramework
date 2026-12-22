/* A real mock conversation and a second API client share a temporary store.
 * Faults can be injected before dispatch, after commit or after closing a view. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-reminder-faults',async({page,at,first,check,settle,capture,sizes,geometry})=>{
  const path='/api/tasks/'+first+'/reminder',catalog='/api/task-reminders';
  const origin=page.url(),field=id=>at('#reminder-'+id);
  const dialog=at('#task-reminders-dialog'),entry=at('#workbench-reminders');
  const editor=field('editor'),time=field('time'),note=field('note'),save=field('save');
  const verify=field('check'),latest=field('latest'),revise=field('revise'),adopt=field('adopt');
  const preview=field('text'),refresh=field('refresh'),error=field('error');
  const row=at('[data-reminder-task="'+first+'"]'),pick=at('[data-reminder-pick="'+first+'"]');
  const secret='PrivateFollowUp',snippet='<img src=x id=unsafe-reminder>';
  const original=secret+' 核对交付 '+snippet+' 📦\n保留第二行  ';
  const local=secret+' 本页的修改',other=secret+' 另一端刚保存 '+snippet;
  const invalid='不属于当前任务的内容';
  const {workspace,token,target}=await page.evaluate(async()=>{
    const space=await api('/api/workspaces',{name:'独立跟进',business:'测试',scenario:'提醒',description:'',revision:0});
    await loadWorkspaces();
    return {workspace:state.workspaceId,token:state.meta.csrf_token,target:space.id};
  });
  const peer=async(data,url=path)=>{
    const response=await page.context().request.fetch(new URL(url,origin).href,{
      headers:{'X-Agent-Workspace':workspace,'X-Agent-Token':token},
      method:data?'POST':'GET',data
    });
    if(!response.ok())throw Error(url+' returned '+response.status());
    return response.json();
  };
  const record=async()=> (await peer()).reminder;
  const update=(revision,note,due_at=1700000007)=>peer({revision,status:'scheduled',due_at,note});
  const requests=[],posts=[],unrelated=[],leaks=[];
  page.on('console',message=>{if(message.text().includes(secret))leaks.push('console');});
  page.on('request',req=>{
    const url=new URL(req.url()),write=req.method()==='POST';
    if(req.url().includes(secret))leaks.push('URL');
    if(url.pathname===path||url.pathname===catalog){
      const headers=req.headers();
      requests.push({url:url.pathname,method:req.method(),workspace:headers['x-agent-workspace'],
        token:!!headers['x-agent-token'],query:url.search});
      if(write&&url.pathname===path)posts.push(req.postDataJSON());
      else if(req.method()!=='GET')unrelated.push(url.pathname);
    }else if(!['GET','HEAD'].includes(req.method()))unrelated.push(url.pathname);
  });
  const privateOnly=()=>page.evaluate(secret=>
    !JSON.stringify([location.href,document.title,history.state,sessionStorage,localStorage]).includes(secret),secret);
  const safe=async()=>!await dialog.locator('#unsafe-reminder').count()&&
    !(await dialog.textContent()).includes(invalid)&&!leaks.length&&!unrelated.length&&await privateOnly();
  const blocked=async button=>!await button.isVisible()||await button.isDisabled();
  const once=(url,handler)=>page.route(u=>u.pathname===url,handler,{times:1});
  const fail=(url,status=503,message='服务暂不可用 '+snippet)=>once(url,
    route=>route.fulfill({status,json:{error:message}}));
  const reply=async(button,url=path,method='GET')=>{
    const [res]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===url&&r.request().method()===method),
      button.click()
    ]);
    await res.finished();await settle();
    return res;
  };
  const directory=async()=>{
    await field('directory').waitFor();
    await page.waitForFunction(()=>document.querySelector('#reminder-refresh')?.getAttribute('aria-busy')==='false');
    await settle();
  };
  const edit=async()=>{
    await field('edit').click();await editor.waitFor();await settle();
  };
  const close=async()=>{
    await field('close').click();await dialog.waitFor({state:'hidden'});await settle();
  };
  const layout=async(stage,ids,compact=false)=>{
    if(compact)await sizes(1024,'dark','200%',600);
    await settle();
    const results=await editor.evaluate((panel,ids)=>{
      const bounds=panel.getBoundingClientRect(),clipped=[],covered=[];
      for(const id of ids){
        const node=panel.querySelector('#reminder-'+id),r=node.getBoundingClientRect();
        if(!r.width||!r.height||r.left<bounds.left-1||r.right>bounds.right+1||
          r.top<bounds.top-1||r.bottom>bounds.bottom+1)clipped.push(id);
        if(!node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))covered.push(id);
      }
      return {width:innerWidth,height:innerHeight,root:parseFloat(getComputedStyle(document.documentElement).fontSize),
        clipped,covered,overflow:panel.scrollWidth-panel.clientWidth};
    },ids);
    geometry.push({stage,...results});
    if(results.clipped.length||results.covered.length||results.overflow>2)console.error(stage,results);
    await capture('reminder-'+stage);
    if(compact)await sizes(1280,'light','100%',800);
  };
  const lost=async(button,commit)=>{
    let receipt;
    await once(path,async route=>{
      if(commit)receipt=await (await route.fetch()).json();
      await route.abort('failed');
    });
    await Promise.all([
      page.waitForEvent('requestfailed',req=>new URL(req.url()).pathname===path),
      button.evaluate(el=>{el.click();el.click();})
    ]);
    await verify.waitFor();await settle();
    return receipt;
  };
  // Finish a real response outside the signal, then release it only once its
  // panel was replaced. An abort on its own would hide stale-rendering bugs.
  const hold=async(url,button)=>{
    await page.evaluate(path=>{
      const original=window.fetch;
      window.fetch=async(input,options)=>{
        if(new URL(input,location.href).pathname!==path)return original(input,options);
        window.fetch=original;
        const result=await original(input,{...options,signal:undefined});
        return new Promise(resolve=>{window.releaseReminder=()=>{
          delete window.releaseReminder;resolve(result);
        };});
      };
    },url);
    await button.click();await page.waitForFunction(()=>!!window.releaseReminder);
    return async()=>{await page.evaluate(()=>releaseReminder());await settle();};
  };

  await sizes(1280,'light','100%',800);
  await at('#task-actions-toggle').press('ArrowDown');
  await fail(path);
  const initial=await reply(at('#task-reminder-action'));await field('retry').waitFor();
  check('任务详情读取失败后可重试，不创建空白提醒或启用提交',
    initial.status()===503&&!await editor.count()&&!posts.length&&await safe());
  const fresh=await peer();
  await once(path,r=>r.fulfill({json:{...fresh,task_id:'other-task',title:invalid}}));
  await reply(field('retry'));
  check('读取回执属于另一个任务时，隐藏其内容并保留重试入口',
    await field('retry').isVisible()&&!await editor.count()&&!posts.length&&await safe());
  await reply(field('retry'));await editor.waitFor();
  await time.fill('2020-03-12T11:22');await note.fill(original);
  await field('close').click();await field('keep').waitFor();await field('keep').click();
  check('关闭前选择继续编辑保留全部文字和时间，不向服务端保存草稿',
    !posts.length&&await note.inputValue()===original&&await time.inputValue()==='2020-03-12T11:22'&&await safe());
  const created=await lost(save,true);
  check('连续点击保存仅发出一次请求，提交成功但回执中断时需手动核对',
    posts.length===1&&created.reminder.revision===1&&same(await record(),created.reminder)&&
    await verify.isEnabled()&&await blocked(save)&&await note.inputValue()===original&&await safe());
  await fail(path);const offline=await reply(verify);
  check('核对服务暂时离线时保留原输入与只读核对入口，不重发保存',
    offline.status()===503&&posts.length===1&&await verify.isEnabled()&&await blocked(save)&&
    await note.inputValue()===original&&await safe());
  await capture('reminder-check-offline');
  await field('back').click();await field('keep').waitFor();
  check('上次提交未核实时尝试离开会提醒请求可能已发出',
    await field('confirm').isVisible()&&await field('question').isVisible()&&posts.length===1);
  await field('keep').click();
  await reply(verify);await directory();
  check('重读确认已提交后返回目录，备注按原文显示且只更新一次',
    posts.length===1&&await preview.textContent()===original&&await row.isVisible()&&await safe());
  await field('search').fill(secret);await fail(catalog);
  const unavailable=await reply(refresh,catalog);
  check('目录刷新失败仍可筛选并查看上一份列表',
    unavailable.status()===503&&await error.isVisible()&&await field('search').inputValue()===secret&&
    await preview.textContent()===original&&await refresh.isEnabled()&&await safe());
  await once(catalog,r=>r.fulfill({json:{now:1700000000,items:[created,{...created,title:invalid}]}}));
  await reply(refresh,catalog);
  check('拒绝重复任务的异常目录，避免替换正确的任务与备注',
    await error.isVisible()&&await row.count()===1&&await preview.textContent()===original&&await safe());
  await field('search').fill('');await reply(refresh,catalog);
  const release=await hold(path,field('edit'));
  await field('back').click();await directory();await release();
  check('返回目录后迟到的单项读取不能重新打开编辑器',
    await row.isVisible()&&!await editor.count()&&posts.length===1&&await safe());

  const picker=u=>u.pathname==='/api/task-reminders/targets'&&u.searchParams.get('limit')==='20';
  await page.route(picker,r=>r.fulfill({status:503,json:{error:snippet}}),{times:1});
  await field('new').click();await field('more').waitFor();
  check('选择任务时读取失败允许重试，不回显服务错误中的标记',
    await error.isVisible()&&!await field('options').locator('button').count()&&await safe());
  await field('more').click();await pick.waitFor();
  await field('find').fill('没有这个交付目标');
  await page.waitForFunction(()=>document.querySelector('#reminder-status')?.textContent.includes('找不到'));
  check('选择任务搜索无匹配时清空旧选项，不误选原任务',
    !await pick.count()&&!await editor.count()&&posts.length===1);
  await field('find').fill('交付计划');await pick.waitFor();
  await pick.click();await editor.waitFor();
  check('选择已有提醒的任务回填服务端正文，不能从空版本另建一条',
    await note.inputValue()===original&&await time.inputValue()==='2020-03-12T11:22'&&posts.length===1);
  await note.fill(local);
  await lost(save,false);
  await once(path,r=>r.fulfill({json:fresh}));
  await reply(verify);
  check('核对读到比编辑基准更早的版本时继续锁定写操作，原文仍在',
    posts.length===2&&await verify.isEnabled()&&await blocked(save)&&await note.inputValue()===local);
  await reply(verify);
  check('提交前网络断开，核对原版本未变才恢复编辑，不自动重发',
    posts.length===2&&await note.inputValue()===local&&await save.isEnabled()&&
    !await verify.isVisible()&&same(await record(),created.reminder));
  await once(path,async route=>{
    const saved=await (await route.fetch()).json();
    await route.fulfill({json:{...saved,reminder:{...saved.reminder,note:invalid}}});
  });
  await reply(save,path,'POST');await verify.waitFor();
  check('成功状态码携带不一致的备注时不采信回执，也不丢弃原输入',
    posts.length===3&&same(posts[1],posts[2])&&await blocked(save)&&
    await note.inputValue()===local&&await safe());
  await reply(verify);await directory();
  check('独立重读找回正确的第二版提醒，没有附加写入',
    posts.length===3&&(await record()).revision===2&&await preview.textContent()===local);

  // The competing client writes directly to the same service. Chrome must
  // receive a real 409 and must not interpret it as permission to overwrite.
  await edit();await note.fill(original);await time.fill('2034-04-16T10:09');
  const rival=await update(2,other);
  const conflict=await reply(save,path,'POST');await verify.waitFor();
  check('另一端改期后保存返回冲突，本页未丢失修改且只能先核对',
    conflict.status()===409&&posts.length===4&&await blocked(save)&&
    await note.inputValue()===original&&await time.inputValue()==='2034-04-16T10:09'&&
    same(await record(),rival.reminder));
  await reply(verify);await latest.waitFor();
  check('冲突并排保留两版内容，可选用最新或继续审阅本页版本',
    (await latest.textContent()).includes(other)&&await note.inputValue()===original&&
    await adopt.isEnabled()&&await revise.isEnabled()&&await blocked(save)&&await safe());
  const comparison=['local-title','note','latest-title','latest-text','adopt','revise','back'];
  await layout('conflict',comparison);
  await layout('conflict-compact',comparison,true);
  await revise.click();await settle();
  check('保留本页输入只切换审阅基准，未直接覆盖另一端的时间和备注',
    posts.length===4&&await save.isEnabled()&&await note.inputValue()===original&&
    await time.inputValue()==='2034-04-16T10:09'&&same(await record(),rival.reminder));
  await reply(save,path,'POST');await directory();
  const revised=await record();
  check('手动保存使用最新版本号，精确保留本页原有时间和备注',
    posts.length===5&&same(posts[4],{...posts[3],revision:3})&&revised.revision===4&&
    revised.note===original&&revised.due_at===posts[3].due_at);

  await edit();await field('remove').click();await field('confirm').waitFor();
  await layout('confirm-compact',['question','confirm','keep'],true);
  const changed=await update(4,other);
  const cancelConflict=await reply(field('confirm'),path,'POST');await verify.waitFor();
  await reply(verify);await latest.waitFor();
  check('确认取消期间发生修改，不提供直接对新版重复取消的入口',
    cancelConflict.status()===409&&posts.length===6&&await blocked(revise)&&
    await adopt.isEnabled()&&same(await record(),changed.reminder));
  await adopt.click();await settle();
  check('采用最新只更新编辑器，不取消他人刚修改的提醒',
    posts.length===6&&await note.inputValue()===other&&same(await record(),changed.reminder)&&await safe());
  await field('remove').click();await field('confirm').waitFor();
  const removed=await lost(field('confirm'),true);
  await reply(verify);await directory();
  check('确认取消的回执丢失后，重读已取消版本即完成，清空正文和时间',
    posts.length===7&&same(posts[6],{status:'none',revision:5,note:'',due_at:null})&&
    removed.reminder.revision===6&&same(await record(),removed.reminder)&&
    !await row.count()&&!(await dialog.textContent()).includes(secret));
  await close();

  await page.evaluate(()=>navigate('workbench'));
  await page.waitForFunction(()=>state.view==='workbench'&&!state.busy&&!state.selected);
  const restored=await update(6,original);
  await fail(catalog);await reply(entry,catalog);await directory();
  check('初次读取目录失败时提示重试，不显示上一次会话的条目',
    await error.isVisible()&&await refresh.isEnabled()&&!await row.count()&&await safe());
  await reply(refresh,catalog);await row.waitFor();
  const releaseClosed=await hold(catalog,refresh);
  await close();await releaseClosed();
  check('关闭后迟到的列表结果不会重新挂载弹窗或残留内容',
    !await dialog.isVisible()&&!await dialog.textContent()&&await safe());
  for(const code of [401,410]){
    await reply(entry,catalog);await row.waitFor();
    await fail(path,code);await reply(field('edit'));await dialog.waitFor({state:'hidden'});
    check('服务返回 '+code+' 后关闭跟进窗口并清空旧数据',
      !await dialog.textContent()&&posts.length===7&&await safe());
  }
  await reply(entry,catalog);await edit();await note.fill(local);
  await fail(path,403,'页面会话已失效');
  await once('/api/session',async route=>{
    const session=await (await route.fetch()).json();
    await route.fulfill({json:{...session,principal:'another-reader'}});
  });
  await reply(save,path,'POST');await dialog.waitFor({state:'hidden'});
  check('保存遭拒且刷新会话发现账号改变，不向新账号重发正文',
    posts.length===8&&!await dialog.textContent()&&same(await record(),restored.reminder)&&await safe());
  check('全部提醒读写携带当前空间和会话令牌，不在网址、浏览器存储或控制台记录正文',
    requests.every(req=>req.workspace===workspace&&req.token&&!req.query)&&await safe());
  await reply(entry,catalog);await row.waitFor();
  await hold(path,field('edit'));
  await page.evaluate(id=>{void switchWorkspace(id);},target);
  await page.waitForFunction(id=>typeof state!=='undefined'&&state.connected&&!state.busy&&
    state.workspaceId===id&&state.view==='workbench',target);
  await reply(entry,catalog);await directory();
  check('核对旧任务时切换真实工作空间，新空间的目录没有旧提醒、原文或操作记录',
    requests.at(-1).workspace===target&&requests.at(-1).token&&!await row.count()&&
    !(await dialog.textContent()).includes(secret)&&posts.length===8&&await safe());
  await capture('reminder-scope');await close();
  for(const {stage,clipped,covered,overflow,width,height,root} of geometry){
    const name=stage.startsWith('conflict')?'冲突对照':'确认取消';
    check(name+' '+width+' × '+height+' '+(root/16*100)+'% 关键内容和操作可见且无横向溢出',
      !clipped.length&&!covered.length&&overflow<=2);
  }
}).catch(error=>{console.error(error);process.exitCode=1;});
