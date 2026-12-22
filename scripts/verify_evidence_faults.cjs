/* Verify tab-scoped recovery under storage failures, real concurrent writes and withdrawal. */
'use strict';
const {verifyEvidence}=require('./evidence_fixture.cjs');

verifyEvidence('evidence-faults',async({
  page,check,errors,data,settled,dialog,endpoint,quote,source,assertion,review,reading,field,save,
  notice,open,close,saved,writes,readData,reload,capture
})=>{
  const recovery=field('recovery'),retry=field('retry-storage'),clear=field('clear-storage');
  const conflict=field('conflict'),confirm=page.locator('#confirm-dialog');
  const key=await page.evaluate(ref=>'ontology-evidence:v1:'+libraryOperationKey(ref),data.ref);
  const otherKey=await page.evaluate(({ref,other})=>
    'ontology-evidence:v1:'+libraryOperationKey(ref,{...libraryScope(),workspace:other}),data);
  const stored=(id=key)=>page.evaluate(id=>sessionStorage.getItem(id),id);
  const hasText=(text)=>dialog.evaluate((node,value)=>node.textContent.includes(value)||
    Array.from(node.querySelectorAll('textarea,input')).some(el=>el.value.includes(value)),text);
  const answer=async accept=>{
    await confirm.waitFor();
    await confirm.locator(accept?'#confirm-submit':'.dialog-foot [data-close]').click();
    await confirm.waitFor({state:'hidden'});await settled();
  };
  const waitStored=exists=>page.waitForFunction(({key,exists})=>
    (sessionStorage.getItem(key)!==null)===exists,{key,exists});

  // A malformed recovery record must stay opaque and must not be silently replaced.
  const marker='未验证的片段 <sample> & 内容',damaged='{"quote":"'+marker+'"';
  await page.evaluate(({key,otherKey,damaged})=>{
    sessionStorage.setItem(key,damaged);sessionStorage.setItem(otherKey,'other-workspace');
  },{key,otherKey,damaged});
  await reload();await open();await clear.waitFor();
  check('损坏副本不回填，不将其中的文字显示在界面',
    await recovery.isVisible()&&!await hasText(marker)&&!await dialog.locator('sample').count()&&
    await quote.inputValue()===''&&await stored()===damaged);
  await clear.click();
  check('移除损坏副本前明确确认，尚未清理或写入服务',
    await confirm.isVisible()&&await stored()===damaged&&!writes().length);
  await answer(false);await close();await open();
  check('取消移除后重新打开，损坏副本仍原样保留',
    await clear.isVisible()&&await stored()===damaged&&!await hasText(marker));
  await clear.click();await answer(true);await waitStored(false);
  check('确认后仅清理当前空间的损坏副本',await stored(otherKey)==='other-workspace'&&
    !writes().length&&(await readData()).records.length===0);
  await close();await reload();await open();

  const local='交付流程 🚀';
  await page.evaluate(key=>{
    const original=Storage.prototype.setItem;
    window.restoreEvidenceStorage=()=>{Storage.prototype.setItem=original;};
    Storage.prototype.setItem=function(id,value){
      if(this===sessionStorage&&id===key)throw new DOMException('test quota','QuotaExceededError');
      return original.call(this,id,value);
    };
  },key);
  await quote.fill(local);await retry.waitFor();await settled();
  check('标签页空间不足时提示重试，输入完整且没有服务端写入',
    await recovery.isVisible()&&await quote.inputValue()===local&&await stored()===null&&!writes().length);
  await capture('quota');
  await field('draft-jump').click();
  check('检查副本从固定底栏直达重试入口',await retry.evaluate(button=>document.activeElement===button));
  await retry.click();await settled();
  check('存储仍不可用时保留重试入口和当前片段',
    await retry.isVisible()&&await quote.inputValue()===local&&await stored()===null);
  await page.evaluate(()=>window.restoreEvidenceStorage());
  await retry.click();await waitStored(true);await retry.waitFor({state:'hidden'});
  check('重试只写恢复副本，不缓存整份来源或向服务提交证据',
    !(await stored()).includes('第 105 段')&&!writes().length);
  await reload();await open();
  check('存储恢复后刷新可继续编辑当前片段',await quote.inputValue()===local&&
    await assertion.inputValue()===data.first&&await source.inputValue()===data.refs[0]&&!writes().length);

  // Use the same service from a second browser context. Keep first-page
  // request counts independent, including all reads during reload and conflict.
  const other=await page.context().browser().newContext();
  try{
    const peer=await other.newPage();
    peer.on('pageerror',error=>errors.push(error.message));
    await peer.goto(page.url());
    await peer.waitForFunction(()=>state.connected&&!state.busy);
    await page.bringToFront();
    const change=(revision,text)=>peer.evaluate(({endpoint,payload})=>api(endpoint,payload),{
      endpoint,payload:{path:data.first,source_ref:data.refs[0],quote:text,reviewed:false,revision,
        start:Array.from(data.raw.slice(0,data.raw.indexOf(text))).length}
    });
    const remote='末尾记录。',first=await change(0,remote);
    check('另一页面真实保存第一版证据',first.revision===1&&first.quote===remote&&!writes().length);
    await reload();await open();await conflict.waitFor();
    check('刷新时检测到新增的同位置证据，保留双方内容并阻止覆盖',
      await quote.inputValue()===local&&(await field('local').textContent()).includes(local)&&
      (await field('remote').textContent()).includes(remote)&&await save.getAttribute('aria-disabled')==='true'&&!writes().length);
    await field('form').evaluate(form=>form.requestSubmit());await settled();
    check('冲突未处理时表单也不能提交',!writes().length&&(await readData()).records[0].quote===remote);
    await capture('fresh-conflict');
    await field('keep').click();await settled();
    check('选择保留本页后仍需用户主动保存',await conflict.isHidden()&&
      await quote.inputValue()===local&&await save.getAttribute('aria-disabled')==='false'&&!writes().length);
    await save.click();await saved();await waitStored(false);
    const record=(await readData()).records[0];
    check('只提交一次并沿用刚核对的版本，提交成功后清理副本',
      writes().length===1&&writes()[0].body.revision===1&&record.revision===2&&record.quote===local);

    const nextLocal='最终确认 🚀',latest='首次说明。';
    await quote.fill(nextLocal);await waitStored(true);
    const third=await change(2,latest);
    await reload();await open();await conflict.waitFor();
    check('旧版本的后续修改也需要再次比对',third.revision===3&&
      (await field('remote').textContent()).includes(latest)&&await quote.inputValue()===nextLocal&&writes().length===1);
    await field('adopt').click();await answer(false);
    check('取消采用保留未保存片段，恢复记录未被清除',await quote.inputValue()===nextLocal&&
      await conflict.isVisible()&&await stored()!==null&&writes().length===1);
    await field('adopt').click();await answer(true);await waitStored(false);
    check('确认采用只读回另一页的结果，未生成新修订',
      await quote.inputValue()===latest&&await conflict.isHidden()&&writes().length===1&&
      (await readData()).records[0].revision===3);

    await quote.fill(nextLocal);await review.check();await waitStored(true);
    await peer.evaluate(ref=>api('/api/knowledge/assets/'+ref+'/withdraw',{}),data.refs[0]);
    await reload();await open();
    check('来源已撤回时不回填或展示标签页中未保存的引文',
      (await notice.innerText()).includes('来源已失效')&&await reading.isHidden()&&await reading.inputValue()===''&&
      !await hasText(nextLocal)&&await save.isHidden()&&await review.isDisabled());
    check('来源失效仍能核对服务已保存的历史记录',await quote.inputValue()===latest&&
      await field('records').locator('article').count()===1&&(await field('records').textContent()).includes(latest));
    await clear.waitFor();await capture('withdrawn');
    await clear.click();await answer(true);await waitStored(false);
    const final=await readData();
    check('清除不适用副本不改已存证据和其他空间数据',
      !final.sources_current&&final.records.length===1&&final.records[0].quote===latest&&
      final.records[0].revision===3&&writes().length===1&&await stored(otherKey)==='other-workspace');
    await close();
  }finally{await other.close();}
}).catch(error=>{console.error(error);process.exitCode=1;});
