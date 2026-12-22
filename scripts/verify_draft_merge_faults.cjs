/* Two tabs on the same disposable mock conversation. Exercise the real
 * storage events and Web Locks, including failure paths before a commit. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-merge-faults',async({page,at,editor,first,check,capture})=>{
  const other=await page.context().newPage();
  other.setDefaultTimeout(10000);
  const errors=[],writes=[],leaks=[],secret='DraftMergePrivate';
  other.on('pageerror',e=>errors.push(e.message));
  page.context().on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname.startsWith('/api/')&&request.method()!=='GET')writes.push(url.pathname);
    if((url.href+' '+(request.postData()||'')).includes(secret))leaks.push(url.pathname);
  });
  await other.goto(page.url());
  await other.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,first);
  const field=name=>at('#chat-draft-'+name);
  const dialog=field('dialog'),error=field('review-error'),result=field('result'),apply=field('apply');
  const review=async()=>{
    await field('status').locator('[data-chat-draft-review]').click();
    await dialog.waitFor();
  };
  const enterMerge=async()=>{
    await review();await field('merge').click();await result.waitFor();
  };
  const writeOther=async text=>{
    await other.locator('#task-chat-input').fill(text);
    await other.waitForFunction(value=>{
      const draft=readChatDraft();
      return draft?.text===value&&draft.sharedSaved&&!draft.saving;
    },text);
  };
  const writeHere=async text=>{
    await editor.fill(text);
    await page.waitForFunction(value=>readChatDraft()?.text===value&&!readChatDraft().saving,text);
  };
  const snapshot=()=>page.evaluate(()=>{
    const {scope,text,base,updated_at}=readChatDraft();
    return {text,base,updated_at,tab:sessionStorage.getItem(chatDraftTabKey(scope)),
      shared:localStorage.getItem(chatDraftSharedKey(scope))};
  });
  const blockWrites=()=>page.evaluate(()=>{
    const write=Storage.prototype.setItem,key=chatDraftSharedKey(taskChatScope());
    window.failedDraftWrites=0;
    Storage.prototype.setItem=function(name,value){
      if(this===localStorage&&name===key){
        window.failedDraftWrites++;
        throw new DOMException('fixture draft quota','QuotaExceededError');
      }
      return write.call(this,name,value);
    };
    window.restoreDraftWrites=()=>{Storage.prototype.setItem=write;return window.failedDraftWrites;};
  });
  const unblockWrites=()=>page.evaluate(()=>window.restoreDraftWrites());
  const refresh=dialog.locator('[data-chat-draft-review]');
  const unchanged=async (original,text)=>same(await snapshot(),original)&&
    await editor.inputValue()===original.text&&await result.inputValue()===text;
  // Let a second page hold the real draft lock. Queue a barrier behind
  // pending work on release, so a late write cannot evade the assertion.
  const holdLock=()=>other.evaluate(()=>new Promise((resolve,reject)=>{
    const key=chatDraftSharedKey(taskChatScope());
    navigator.locks.request(key,{ifAvailable:true},lock=>{
      if(!lock)throw Error('前一次草稿操作尚未释放锁');
      return new Promise(release=>{window.releaseDraftLock=release;resolve();});
    }).catch(reject);
  }));
  const waiting=(count=1)=>page.waitForFunction(async count=>{
    const key=chatDraftSharedKey(taskChatScope());
    return (await navigator.locks.query()).pending.filter(row=>row.name===key).length===count;
  },count);
  const releaseLock=()=>other.evaluate(async()=>{
    window.releaseDraftLock();
    await navigator.locks.request(chatDraftSharedKey(taskChatScope()),()=>{});
  });

  const theirs=secret+' 另一页先保存 📌',mine=secret+' 本页独有内容';
  await writeOther(theirs);await writeHere(mine);
  const before=await snapshot();
  check('两页分别保留共享原文和本页独有输入',
    JSON.parse(before.tab).text===mine&&JSON.parse(before.shared).text===theirs&&
    await page.evaluate(()=>readChatDraft().conflict));
  await review();await blockWrites();await field('save').click();await error.waitFor();
  const failed=await snapshot(),attempts=await unblockWrites(),notice=await error.innerText();
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  const edited=mine+'，继续输入';
  await writeHere(edited);
  const after=await snapshot();
  await capture('failed-save-continued-edit');
  check('保存本页内容失败不推进基线，继续编辑仍不能覆盖另一页',
    attempts===1&&notice.includes('空间')&&same(failed,before)&&after.base===before.base&&after.shared===before.shared&&
    JSON.parse(after.tab).text===edited&&JSON.parse(after.tab).base===before.base&&
    await page.evaluate(()=>readChatDraft().conflict&&!readChatDraft().sharedSaved));

  const merged=edited+'\n'+theirs+'\n合并后的手工修改 <img id="draft-injection">  ';
  await enterMerge();
  await result.fill(merged);await blockWrites();await apply.click();await error.waitFor();
  check('共享存储写入受阻时保留合并稿、两份原文和原始版本',
    await unblockWrites()===1&&await unchanged(after,merged)&&(await error.innerText()).includes('空间')&&
    await at('#draft-injection').count()===0);
  await capture('merge-quota');

  // Both tabs start saving the same pair of versions while the lock is
  // held. The merge must re-read the other writer's update *inside* its lock.
  await refresh.click();await error.waitFor({state:'hidden'});
  const newer=theirs+'\n对方核对后新写的内容';
  await holdLock();
  try{
    await other.locator('#task-chat-input').fill(newer);await waiting();
    await apply.click();await waiting(2);
  }finally{await releaseLock();}
  await error.waitFor();
  const latest=await snapshot();
  check('另一页再次保存时拒绝旧确认，保留原对照和未提交的手工修改',
    latest.base===after.base&&latest.tab===after.tab&&JSON.parse(latest.shared).text===newer&&
    await unchanged(latest,merged)&&await field('remote').inputValue()===theirs&&
    (await error.innerText()).includes('核对'));
  await capture('merge-stale');
  await refresh.click();await error.waitFor({state:'hidden'});
  check('重新核对只刷新对照原文，保留合并稿并等待再次确认',
    await field('remote').inputValue()===newer&&await field('local').inputValue()===edited&&
    await unchanged(latest,merged)&&await apply.isEnabled());

  // Even an identical string has a new version after a save and revert.
  await writeOther(theirs);await writeOther(newer);
  const reverted=await snapshot();
  await apply.click();await error.waitFor();
  check('另一页改回相同文字仍须重新核对共享版本',
    reverted.shared!==latest.shared&&JSON.parse(reverted.shared).text===newer&&
    await unchanged(reverted,merged)&&(await error.innerText()).includes('核对'));
  await refresh.click();await error.waitFor({state:'hidden'});

  // Route changes can bypass a modal's close button. Leave mid-save, then
  // return in the same document. Only this task may resume the unsaved text.
  await result.evaluate(node=>node.setSelectionRange(2,8,'backward'));
  await holdLock();
  try{
    await apply.click();await waiting();
    await page.evaluate(()=>navigate('workbench'));
    await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
    await dialog.waitFor({state:'hidden'});
  }finally{await releaseLock();}
  const cleared=await dialog.locator('textarea').evaluateAll(nodes=>nodes.every(node=>node.value===''));
  await page.evaluate(()=>history.back());
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,first);
  const heldNotice=await field('status').innerText();
  await review();await result.waitFor();
  check('等待时离开任务会取消写入，返回原任务可找回合并稿和选区',
    cleared&&heldNotice.includes('合并稿')&&await unchanged(reverted,merged)&&
    await result.evaluate(node=>node.selectionStart===2&&node.selectionEnd===8&&node.selectionDirection==='backward'));
  await capture('merge-resumed');
  await refresh.click();await error.waitFor({state:'hidden'});

  await holdLock();
  try{
    await apply.click();await waiting();
    await page.keyboard.press('Escape');await field('keep').click();
    await result.waitFor();
  }finally{await releaseLock();}
  check('锁等待期间按 Escape 并继续编辑，锁释放后旧确认不再写入',
    await dialog.isVisible()&&await unchanged(reverted,merged)&&await apply.isEnabled());
  await holdLock();
  try{
    await apply.click();await waiting();
    await field('close').click();await field('discard').click();
    await dialog.waitFor({state:'hidden'});
  }finally{await releaseLock();}
  check('关闭并放弃正在等待保存的合并稿，不会在解锁后迟到覆盖',
    same(await snapshot(),reverted)&&await editor.inputValue()===edited);

  await page.evaluate(()=>{Object.defineProperty(navigator,'locks',{value:undefined,configurable:true});});
  try{
    await review();
    const saveBlocked=await field('save').isDisabled();
    await field('merge').click();await result.waitFor();
    check('缺少 Web Locks 时保留两份草稿且禁用共享写入',
      saveBlocked&&await apply.isDisabled()&&await unchanged(reverted,edited)&&
      (await field('hint').innerText()).includes('复制'));
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  }finally{await page.evaluate(()=>delete navigator.locks);}

  await enterMerge();
  await result.fill('  \n  ');
  check('纯空白合并稿不能保存或清空原文',await apply.isDisabled()&&same(await snapshot(),reverted));
  const limit='稿'.repeat(15998)+'📌',oversized=limit+'终';
  await result.fill(oversized);
  check('超过一万六千个 UTF-16 单元的合并稿完整可修改，禁止提交',
    await apply.isDisabled()&&await unchanged(reverted,oversized));
  await result.fill(limit);
  const validAtLimit=await apply.isEnabled();
  await field('append').click();await error.waitFor();
  check('追加整篇原文会超限时不截断也不改动已有文字',
    validAtLimit&&await unchanged(reverted,limit)&&(await error.innerText()).includes('超出'));
  const revised=merged+'\n我已核对最新版本，手动缩短后保存。';
  await result.fill(revised);await apply.click();await dialog.waitFor({state:'hidden'});
  const saved=await snapshot();
  check('手动缩短并显式保存后两份副本一致，另一页的输入框仍保留其原文',
    saved.text===revised&&JSON.parse(saved.tab).text===revised&&JSON.parse(saved.shared).text===revised&&
    saved.base===JSON.parse(saved.tab).base&&await editor.inputValue()===revised&&
    await other.locator('#task-chat-input').inputValue()===newer&&
    await page.evaluate(()=>readChatDraft().sharedSaved&&!readChatDraft().conflict));
  check('另一页无异常，草稿不进入请求且没有发送或提交',!errors.length&&!writes.length&&!leaks.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
