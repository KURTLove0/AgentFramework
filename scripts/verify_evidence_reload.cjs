/* Recover only after the scoped evidence endpoint has returned the current version.
 * Every reload below starts a new document against the same disposable service. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyEvidence}=require('./evidence_fixture.cjs');

verifyEvidence('evidence-reload',async({page,check,data,settled,entry,dialog,endpoint,quote,source,
    assertion,review,reading,gate,field,save,refresh,ready,choose,open,close,saved,selected,writes,
    readData,reload,capture})=>{
  page.setDefaultTimeout(12000);
  const {first,second,refs,repeated,raw}=data;
  const original=raw.replace(/\r\n/g,'\n');
  const last=original.lastIndexOf(repeated);
  const start=Array.from(raw.slice(0,raw.lastIndexOf(repeated))).length;
  const extra='保持来源独立。',other='另一份来源中的逐字引文。';
  const count=()=>field('drafts').locator('[data-evidence-pair]').count();
  const position=field=>field.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection,el.scrollTop]);
  const record=async(path=first,ref=refs[0])=>(await readData()).records.find(r=>r.path===path&&r.source_ref===ref);
  const pending=async n=>await entry.innerText()===(n?'断言证据 · '+n+' 处待处理':'断言证据');
  const submit=async()=>{await save.click();await saved();};
  const pair=async(path,ref)=>await assertion.inputValue()===path&&await source.inputValue()===ref;

  await open();
  check('空白版本既无草稿也无已存记录',await pair(first,refs[0])&&await field('drafts').isHidden()&&!(await readData()).records.length);
  await choose(assertion,second);await quote.fill(other);await review.check();
  await choose(assertion,first);await choose(source,refs[1]);await quote.fill(extra);
  await choose(source,refs[0]);
  await selected(last,last+repeated.length);await field('use').click();await review.check();
  await reading.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await quote.focus();await quote.evaluate(el=>el.setSelectionRange(1,7,'backward'));await settled();
  const beforeSource=await position(reading),beforeQuote=await position(quote);
  check('刷新前保留三处独立草稿和原文末尾的反向选区',
    await count()===3&&await review.isChecked()&&beforeSource[0]===last&&beforeSource[2]==='backward'&&beforeSource[3]>0&&
    beforeQuote[2]==='backward'&&await quote.inputValue()===repeated&&!writes().length);
  await reload();
  check('刷新后目录准确提示三处待处理，未自动打开窗口或提交',await pending(3)&&!await dialog.count()&&!writes().length);
  const heldRead=await gate(u=>u.pathname===endpoint);
  await entry.click();await heldRead.arrived;
  check('本体授权和冻结来源尚未读取时不展示恢复内容',
    await field('form').isHidden()&&await quote.inputValue()===''&&await reading.inputValue()===''&&!writes().length);
  await heldRead.release();await ready();
  check('校验后回到上次编辑的位置，重新核对未提交的人工勾选',
    await pair(first,refs[0])&&await quote.inputValue()===repeated&&!await review.isChecked()&&
    await count()===3&&await field('recovery').innerText().then(t=>t.includes('已恢复')));
  const match=await field('match').innerText();
  check('同一句话的第二处仍按未归一化原文的 Unicode 码点定位',
    match.includes('第 2 / 2')&&match.includes(start+'–'+(start+Array.from(repeated).length))&&await reading.inputValue()===original);
  check('恢复来源和片段的反向选区及滚动位置',same(await position(reading),beforeSource)&&same(await position(quote),beforeQuote));
  await capture('recovered');
  await field('draft-jump').click();
  check('底栏可直接定位待处理清单，输入和焦点不丢失',
    await field('drafts').evaluate(el=>el.open&&el.querySelector('summary')===document.activeElement)&&await count()===3&&await quote.inputValue()===repeated);
  await field('drafts').locator('summary').click();
  await choose(source,refs[1]);
  check('同一断言的第二份来源保留自己的输入，仍未写入证据',await quote.inputValue()===extra&&!writes().length&&!(await readData()).records.length);
  await submit();
  check('明确保存只移除当前来源的草稿',await count()===2&&(await record(first,refs[1])).quote===extra&&writes().length===1);
  await choose(assertion,second);
  check('使用同一来源的其他断言独立恢复，未继承人工确认',await pair(second,refs[1])&&await quote.inputValue()===other&&!await review.isChecked());
  await review.check();await submit();
  check('手动重新核对后真实保存当前断言',await count()===1&&(await record(second,refs[1])).reviewer==='reviewer'&&writes().length===2);
  await choose(assertion,first);await choose(source,refs[0]);await review.check();await submit();
  const initial=await record(),submitted=writes().at(-1).body,context=await readData();
  check('恢复并明确提交后仅保存第二处原文和对应版本',
    writes().length===3&&initial.revision===1&&initial.start===start&&initial.quote===repeated&&initial.reviewed&&
    submitted.ontology_hash===context.ontology_hash&&!!submitted.ontology_hash&&submitted.source_hash===initial.source_hash&&
    context.records.length===3&&await field('drafts').isHidden());

  const prefix=original.slice(0,original.indexOf('第 1 段')),rawPrefix=raw.slice(0,raw.indexOf('第 1 段'));
  await selected(0,prefix.length);await field('use').click();await close();await reload();await open();
  check('关闭后再刷新可继续含表情、换行和标签文字的片段',
    await quote.inputValue()===prefix&&!await review.isChecked()&&await count()===1&&!await dialog.locator('reference').count()&&writes().length===3);
  // Actually commit the POST, edit the input during the delay, then discard
  // the server response. Recovery must compare the submitted value separately.
  const missing=await gate(u=>u.pathname===endpoint,true);
  await review.check();await save.click();await missing.arrived;
  await quote.fill('末尾记录。');await missing.release();await saved();
  check('原保存回执丢失后保留后来编辑的片段，暂停再次提交',
    await quote.inputValue()==='末尾记录。'&&await save.getAttribute('aria-disabled')==='true'&&
    await refresh.innerText()==='核对保存结果'&&writes().length===4);
  await reload();await open();
  const received=await record();
  check('刷新核对服务中已提交的原文，保留 CRLF、末尾换行和人工核对结果',
    received.revision===2&&received.quote===rawPrefix&&received.start===0&&received.end===Array.from(rawPrefix).length&&
    received.reviewed&&received.reviewer==='reviewer'&&writes().length===4);
  check('核实已写入后没有重发或覆盖后续编辑',await quote.inputValue()==='末尾记录。'&&!await review.isChecked()&&
    await count()===1&&await field('conflict').isHidden()&&await save.getAttribute('aria-disabled')==='false');
  await submit();
  const revised=await record();
  check('后续修改明确提交时以刚核实的新版本为基线',writes().length===5&&writes().at(-1).body.revision===2&&
    revised.quote==='末尾记录。'&&revised.revision===3&&!revised.reviewed&&await field('drafts').isHidden());

  const lost=await gate(u=>u.pathname===endpoint,true);
  await quote.fill('最终确认 🚀');await review.check();await save.click();await lost.arrived;await lost.release();await saved();
  await reload();await open();
  check('回执丢失且没有后续改动时，以服务端真实核对结果清除待处理状态',
    await pair(first,refs[0])&&await quote.inputValue()==='最终确认 🚀'&&await review.isChecked()&&await field('drafts').isHidden()&&
    (await record()).revision===4&&writes().length===6);
  await submit();
  check('核对后再次点击保存不生成重复修订',writes().length===6&&(await record()).revision===4);
  await choose(assertion,second);await review.uncheck();await reload();await open();
  check('仅取消原人工勾选也能恢复为未保存修改',await pair(second,refs[1])&&await quote.inputValue()===other&&
    !await review.isChecked()&&await count()===1&&(await record(second,refs[1])).reviewed);
  await field('reset').click();await page.locator('#confirm-submit').click();await settled();
  check('确认放弃仅恢复已存证据，不发送写入',await review.isChecked()&&await field('drafts').isHidden()&&writes().length===6);

  // Reload while the request itself is still pending. Reverting the field to
  // its former baseline is a real edit once the new revision has committed.
  await choose(assertion,first);await choose(source,refs[1]);
  const inFlight=await gate(u=>u.pathname===endpoint,true);
  await quote.fill(other);await save.click();await inFlight.arrived;
  await quote.fill(extra);
  check('刷新时服务已受理，界面仍在等待回执',await save.getAttribute('aria-busy')==='true'&&writes().length===7);
  try{await reload();}finally{await inFlight.release();}
  await open();
  const during=await record(first,refs[1]);
  check('在途保存期间刷新的回读确认服务新版本，保留用户改回的旧文字',
    await pair(first,refs[1])&&during.revision===2&&during.quote===other&&await quote.inputValue()===extra&&
    await count()===1&&await field('conflict').isHidden()&&await save.getAttribute('aria-disabled')==='false'&&writes().length===7);
  await field('reset').click();await page.locator('#confirm-submit').click();await settled();
  check('放弃后续编辑时回到新确认的版本',await quote.inputValue()===other&&await field('drafts').isHidden()&&writes().length===7);
  await close();await reload();
  check('全部完成后刷新无待处理标记或退出拦截',await pending(0)&&await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))));
  await open();
  check('清理后再次打开仅显示三份真实证据',await field('drafts').isHidden()&&await field('records').locator('article').count()===3&&writes().length===7);
}).catch(error=>{console.error(error);process.exitCode=1;});
