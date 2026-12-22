/* Corrupt a single synthetic tab record in a temporary mock workspace.
 * Preserve exact bytes unless the user explicitly replaces the reviewed copy. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-damage',async({page,at,first,check,capture})=>{
  const secret='TabRepairPrivate',hidden=secret+'Hidden',errors=[],writes=[],leaks=[],contexts=[];
  page.context().on('request',req=>{
    const url=new URL(req.url());
    if(url.pathname==='/api/draft-context'&&req.method()==='POST')contexts.push(req.postDataJSON());
    else if(req.method()!=='GET'&&url.pathname.startsWith('/api/'))writes.push(url.pathname);
    if((url.href+' '+(req.postData()||'')).includes(secret))leaks.push(url.pathname);
  });
  page.on('dialog',async dialog=>{
    if(dialog.type()!=='beforeunload')errors.push(dialog.type());
    await dialog.accept();
  });
  const {scope,parts,revision}=await page.evaluate(()=>({
    scope:taskChatScope(),parts:[state.meta.tenant,state.workspaceId,state.meta.principal,state.detail.conversation.id],
    revision:state.detail.conversation.revision
  }));
  const others=parts.map((_,i)=>parts.map((v,j)=>i===j?v+'-other':v).join(':'));
  const siblings=others.slice(0,3).map(scope=>[scope,JSON.stringify({v:1,scope,text:hidden+' sibling',base:null})]);
  for(const [suffix,fields] of [['wrong-scope',{scope:others[2]}],['unknown',{v:2}],['empty',{text:''}]]){
    const key=scope+'-'+suffix;
    siblings.push([key,JSON.stringify({v:1,scope:key,text:hidden,base:123,...fields})]);
  }
  await page.evaluate(rows=>{
    for(const [scope,raw] of rows)sessionStorage.setItem(chatDraftTabKey(scope),raw);
  },siblings);
  const field=name=>at('#chat-draft-repair-'+name);
  const repair=at('#chat-draft-status [data-chat-draft-repair]'),dialog=field('dialog'),text=field('text');
  const use=field('use'),confirm=field('confirm'),error=field('error');
  const merge=at('#chat-draft-dialog'),result=at('#chat-draft-result'),apply=at('#chat-draft-apply');
  const ready=async tab=>{
    await tab.waitForFunction(id=>state.connected&&!state.busy&&state.detail?.conversation?.id===id,first);
    await tab.locator('#task-chat-input').waitFor();
  };
  const replaceRaw=raw=>page.evaluate(({scope,raw})=>sessionStorage.setItem(chatDraftTabKey(scope),raw),{scope,raw});
  const reload=async raw=>{
    if(raw!==undefined)await replaceRaw(raw);
    await page.reload();await ready(page);
  };
  const snapshot=()=>page.evaluate(scope=>({
    tab:sessionStorage.getItem(chatDraftTabKey(scope)),shared:localStorage.getItem(chatDraftSharedKey(scope)),
    input:document.getElementById('task-chat-input').value
  }),scope);
  const type=async(tab,value)=>{
    await tab.locator('#task-chat-input').fill(value);
    await tab.waitForFunction(value=>readChatDraft()?.text===value&&!readChatDraft().saving,value);
  };
  const open=async()=>{await repair.click();await dialog.waitFor();};
  const close=async()=>{
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  };
  const recover=async()=>{
    await open();await use.click();await dialog.waitFor({state:'hidden'});await result.waitFor();
  };
  const remove=async()=>{await field('remove').click();await confirm.waitFor();};
  const privateTextAbsent=()=>page.evaluate(hidden=>!document.body.textContent.includes(hidden)&&
    ![...document.querySelectorAll('input,textarea')].some(node=>node.value.includes(hidden)),hidden);
  const denyWrites=target=>page.evaluate(({scope,target})=>{
    const set=Storage.prototype.setItem;
    const storage=target==='tab'?sessionStorage:localStorage;
    const key=target==='tab'?chatDraftTabKey(scope):chatDraftSharedKey(scope);
    let blocked=0;
    Storage.prototype.setItem=function(name,value){
      if(this===storage&&name===key){
        blocked++;throw new DOMException('fixture storage quota','QuotaExceededError');
      }
      return set.call(this,name,value);
    };
    window.unblockDraft=()=>{Storage.prototype.setItem=set;return blocked;};
  },{scope,target});
  const unblock=()=>page.evaluate(()=>window.unblockDraft());
  const recovered=secret+' 可找回的标签页原文 📦\n<img id="repair-markup">  ';
  const damaged=JSON.stringify({v:1,scope,text:recovered,base:{broken:true},updated_at:1700000000000});
  await reload(damaged);
  const empty=await snapshot();
  check('没有共享草稿时打开对话仍保留损坏的唯一副本',
    empty.tab===damaged&&empty.shared===null&&empty.input===''&&await repair.isVisible());

  // Check both the editor cache and a cold workbench with no loaded draft.
  const inbox=at('#draft-inbox-dialog'),review=at('#draft-inbox-review'),resume=at('#draft-inbox-continue');
  const copy=at('#draft-inbox-copy'),rows=inbox.locator('[data-draft-task]');
  const openInbox=async (cold=false)=>{
    await page.evaluate(()=>navigate('workbench'));
    await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
    if(cold)await page.reload();
    await at('#workbench-drafts').click();await inbox.waitFor();
    await page.waitForFunction(()=>document.getElementById('draft-inbox-refresh')?.getAttribute('aria-busy')==='false');
  };
  const returnToRepair=async()=>{
    await resume.click();await ready(page);
    await page.waitForFunction(()=>document.activeElement.matches('[data-chat-draft-repair]'));
  };
  for(const mode of ['从任务返回','刷新工作台']){
    await openInbox(mode==='刷新工作台');
    const unfiltered=await rows.count();
    await review.click();
    check(mode+'后只看待核对能找到唯一可读副本，跳过无文字、未知版本和其他范围记录',
      unfiltered===1&&await rows.count()===1&&await rows.first().getAttribute('data-draft-task')===first&&
      await review.getAttribute('aria-pressed')==='true'&&await resume.isEnabled()&&
      (await resume.innerText()).includes('检查异常副本')&&same(contexts.at(-1),{task_ids:[first]}));
    check(mode+'后消息草稿列表隐藏异常原文并禁用复制',
      !(await inbox.textContent()).includes(secret)&&(await copy.isHidden()||await copy.isDisabled())&&
      await page.evaluate(scope=>sessionStorage.getItem(chatDraftTabKey(scope)),scope)===damaged);
    if(mode==='刷新工作台')await capture('damage-inbox');
    await returnToRepair();
  }
  const focusedOnly=await dialog.isHidden();
  await page.keyboard.press('Enter');await dialog.waitFor();
  check('从消息草稿跳回原任务只聚焦检查按钮，再次操作后才显示修复原文',
    focusedOnly&&await text.inputValue()===recovered&&same(await snapshot(),empty));
  await close();
  const current=secret+' 当前输入';
  await type(page,current);const typed=await snapshot();
  await reload();
  check('继续输入可正常保存共享草稿，刷新按共享内容恢复且不动损坏原件',
    typed.tab===damaged&&JSON.parse(typed.shared).text===current&&typed.input===current&&
    same(await snapshot(),typed)&&await repair.isVisible());
  await openInbox();
  const normal=await at('#draft-inbox-body').textContent()===current&&await copy.isEnabled();
  await inbox.locator('[data-draft-view="repair"]').click();
  check('共享草稿和异常副本并存时分开核对，切换后不再复制或展示正文',
    normal&&await copy.isDisabled()&&!(await at('#draft-inbox-body').textContent()).includes(secret)&&
    !(await inbox.textContent()).includes('可找回的标签页原文')&&(await resume.innerText()).includes('检查异常副本'));
  await returnToRepair();
  await open();
  check('仅基线损坏且范围匹配时按只读纯文本显示原文',
    await text.isVisible()&&await text.inputValue()===recovered&&await text.evaluate(el=>el.readOnly)&&
    await use.isVisible()&&await confirm.isHidden()&&!await at('#repair-markup').count()&&
    await privateTextAbsent()&&same(await snapshot(),typed));
  await capture('damage-readable');
  await close();await open();await dialog.getByRole('button',{name:/关闭/}).click();
  await dialog.waitFor({state:'hidden'});
  check('按 Escape 或关闭不会替换副本或改变当前输入',same(await snapshot(),typed));

  // Change the bytes in the same document so that a prior readable
  // inspection cannot be reused to expose an unrelated draft.
  const different=JSON.stringify({v:1,scope:others[2],text:hidden,base:null});
  await open();await replaceRaw(different);await use.click();await error.waitFor();
  check('检查后原键换成另一账号记录时，旧的带入操作不能打开合并稿',
    await merge.isHidden()&&await privateTextAbsent()&&same(await snapshot(),{...typed,tab:different}));
  await close();await open();
  check('重新检查未知归属记录既不暴露新内容也不残留上一次可读正文',
    await use.isHidden()&&await text.isHidden()&&await text.inputValue()===''&&await privateTextAbsent());
  await remove();await field('cancel').click();
  check('取消二次确认可继续检查，原件与共享版本均未改变',
    await dialog.isVisible()&&await confirm.isHidden()&&await field('remove').isVisible()&&
    same(await snapshot(),{...typed,tab:different}));
  await close();await replaceRaw(damaged);

  const other=await page.context().newPage();
  other.on('pageerror',e=>errors.push(e.message));other.setDefaultTimeout(10000);
  await other.goto(page.url());await ready(other);
  const remote=secret+' 另一页已保存',local=current+'，这部分只在本页';
  await type(other,remote);await page.waitForFunction(()=>readChatDraft().conflict);
  await type(page,local);
  const conflict=await snapshot();
  check('发生共享冲突后本页仍可输入，保留另一页和损坏的原件',
    conflict.tab===damaged&&conflict.input===local&&JSON.parse(conflict.shared).text===remote&&
    await repair.isVisible()&&await other.locator('#task-chat-input').inputValue()===remote);
  await recover();
  check('选择找回只带入合并稿，当前输入与共享原文仍可对照',
    await result.inputValue()===recovered&&await at('#chat-draft-local').inputValue()===local&&
    await at('#chat-draft-remote').inputValue()===remote&&same(await snapshot(),conflict));
  await page.keyboard.press('Escape');await at('#chat-draft-discard').click();await merge.waitFor({state:'hidden'});
  check('放弃找回的合并稿保留损坏副本和原有两版输入',
    same(await snapshot(),conflict)&&await repair.isVisible());
  await recover();
  // Reformat the same JSON without changing its parsed text. A stale
  // confirmation must not authorize writes against a different raw copy.
  const reformatted=damaged+' ';
  await replaceRaw(reformatted);await apply.click();await at('#chat-draft-review-error').waitFor();
  check('合并期间副本字节变化时阻止保存，不预先改动共享原文',
    same(await snapshot(),{...conflict,tab:reformatted})&&await result.inputValue()===recovered);
  await page.keyboard.press('Escape');await at('#chat-draft-discard').click();await merge.waitFor({state:'hidden'});
  await recover();
  const combined=recovered+'\n'+local+'\n'+remote;
  await result.fill(combined);await denyWrites('shared');await apply.click();
  await at('#chat-draft-review-error').waitFor();
  check('保存合并稿时共享写入失败保留三份原文与完整编辑结果',
    await unblock()>0&&same(await snapshot(),{...conflict,tab:reformatted})&&await result.inputValue()===combined);
  await apply.click();await merge.waitFor({state:'hidden'});
  const repaired=await snapshot();
  check('明确保存成功后更新已核对的损坏副本和共享版本，不影响另一页输入',
    repaired.input===combined&&JSON.parse(repaired.shared).text===combined&&
    await page.evaluate(value=>{
      const scope=taskChatScope(),tab=readChatDraftTab(scope),shared=readSharedChatDraft(scope);
      return tab?.text===value&&tab.base===shared.token;
    },combined)&&await repair.isHidden()&&await other.locator('#task-chat-input').inputValue()===remote);
  await reload();
  check('修复成功后刷新不再次提示或另存',same(await snapshot(),repaired)&&await repair.isHidden());

  const bad={v:1,scope,text:hidden,base:null};
  const rejected=[
    ['无法解析的 JSON',JSON.stringify(bad).slice(0,-1)],
    ['未知版本',{...bad,v:2}],
    ['错误正文类型',{...bad,text:{value:hidden}}],
    ['正文超长',{...bad,text:hidden+'📦'.repeat(8000)}],
    ...['租户','工作空间','账号','任务'].map((name,i)=>[name+'不匹配',{...bad,scope:others[i]}])
  ];
  for(const [label,value] of rejected){
    const raw=typeof value==='string'?value:JSON.stringify(value);
    await reload(raw);await open();
    check('损坏副本拒绝展示和采用（'+label+'）',
      await text.isHidden()&&await use.isHidden()&&await privateTextAbsent()&&
      same(await snapshot(),{...repaired,tab:raw}));
    if(label==='账号不匹配')await capture('damage-isolated');
    await close();
  }
  const malformed=(await snapshot()).tab;
  await open();await remove();
  check('请求替换无法恢复的副本需要二次确认，第一步不写入',
    same(await snapshot(),{...repaired,tab:malformed})&&await privateTextAbsent());
  const replaced=JSON.stringify({...bad,text:hidden+' 后来的版本',v:3});
  await replaceRaw(replaced);await confirm.click();await error.waitFor();
  check('二次确认时原始字节已变化则中止，后来的副本不被覆盖',
    same(await snapshot(),{...repaired,tab:replaced})&&await privateTextAbsent()&&await error.innerText()!=='');
  await capture('damage-changed');

  await reload();await open();await remove();await denyWrites('tab');await confirm.click();await error.waitFor();
  check('标签页存储配额不足时显式替换失败也不删除异常原件',
    await unblock()>0&&same(await snapshot(),{...repaired,tab:replaced})&&await privateTextAbsent());
  await reload();await open();await remove();await confirm.click();await dialog.waitFor({state:'hidden'});
  check('确认替换只用当前输入重建标签页副本，不改写共享草稿',
    await repair.isHidden()&&same(await snapshot(),repaired));

  await reload(damaged);await recover();
  const partial=recovered+'\n共享已保存但本页空间不足';
  await result.fill(partial);await denyWrites('tab');await apply.click();await merge.waitFor({state:'hidden'});
  const savedShared=await snapshot();
  check('共享保存后标签页写入失败，保留原始损坏记录和修复入口',
    await unblock()>0&&savedShared.tab===damaged&&savedShared.input===partial&&
    JSON.parse(savedShared.shared).text===partial&&await repair.isVisible());
  await reload();
  check('部分保存后刷新仍取回最新共享内容并保留待修复原件',
    same(await snapshot(),savedShared)&&await repair.isVisible());
  check('其他范围的副本未改变，未发送消息或向服务提交草稿正文',
    !writes.length&&!leaks.length&&!errors.length&&contexts.length===3&&
    contexts.every(body=>same(body,{task_ids:[first]}))&&await page.evaluate(async({siblings,first,revision})=>{
      const {conversation}=await api('/api/tasks/'+first);
      return conversation.turns.length===1&&conversation.revision===revision&&
        siblings.every(([scope,raw])=>sessionStorage.getItem(chatDraftTabKey(scope))===raw);
    },{siblings,first,revision}));
}).catch(error=>{console.error(error);process.exitCode=1;});
