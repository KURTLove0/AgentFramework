/* Keep tab copies outside the evidence record and reject stale recovery data. */
'use strict';
const {verifyEvidence}=require('./evidence_fixture.cjs');

verifyEvidence('evidence-storage',async({page,check,data,entry,dialog,endpoint,quote,review,reading,
  field,save,refresh,ready,open,close,saved,writes,reload,capture,readData,settled})=>{
 const key=await page.evaluate(ref=>'ontology-evidence:v1:'+libraryOperationKey(ref),data.ref);
 const read=()=>page.evaluate(key=>sessionStorage.getItem(key),key);
 const put=value=>page.evaluate(([key,value])=>sessionStorage.setItem(key,value),[key,value]);
 const notice=field('recovery'),retry=field('retry-storage'),clear=field('clear-storage');
 const requiresWarning=()=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
 const local='交付流程 🚀',pending='待整理的引文 <sample> & 原字面内容\n';
 await open();await quote.fill(local);await review.check();
 const snapshot=await read();
 check('已定位片段只保存原文坐标，无原文或本地长期副本',!snapshot.includes(local)&&!snapshot.includes(data.repeated)&&
  await page.evaluate(key=>!localStorage.getItem(key),key)&&!await requiresWarning());
 await quote.fill(pending);
 const unlocated=await read();
 check('未匹配的输入仍可恢复，不发送额外记录',unlocated.includes('待整理的引文')&&!writes().length);
 await close();await reload();
 await page.route(u=>u.pathname===endpoint,async route=>{
  const response=await route.fetch(),payload=await response.json();
  await route.fulfill({response,json:{...payload,scope:{...payload.scope,principal:'another-user'}}});
 },{times:1});
 await entry.click();
 await page.waitForFunction(()=>document.getElementById('ontology-evidence-refresh')?.innerText==='重试读取');
 check('服务身份与原页面不符时不填入任何引文或来源',
  await field('form').isHidden()&&await quote.inputValue()===''&&await reading.inputValue()===''&&await read()===unlocated);
 await refresh.click();await ready();
 check('按原身份重读才能继续编辑，未匹配输入按文字显示',await quote.inputValue()===pending&&
  await notice.isVisible()&&!await dialog.locator('sample').count()&&!await review.isChecked());
 await close();
 for(const [label,alter] of [
  ['工作空间',copy=>copy.key='another-workspace'],
  ['项目',copy=>copy.project='another-project'],
  ['本体版本',copy=>copy.ontologyHash='f'.repeat(64)],
  ['来源',copy=>copy.rows[0].hash='e'.repeat(64)],
  ['断言',copy=>copy.rows[0].path='concept:gone'],
  ['重复记录',copy=>copy.rows.push(copy.rows[0])],
  ['越界位置',copy=>copy.rows[0].value={start:90000000,size:7}]
 ]){
  const copy=JSON.parse(unlocated);alter(copy);
  const raw=JSON.stringify(copy);
  await put(raw);await reload();await open();
  check(label+'不匹配时不回填或自动清理本地副本',await quote.inputValue()===''&&
   await clear.isVisible()&&await read()===raw&&!writes().length);
  await close();
 }
 await put(snapshot);await reload();
 await page.evaluate(key=>{
  const get=Storage.prototype.getItem;
  Storage.prototype.getItem=function(k){if(this===sessionStorage&&k===key)throw Error('不可读取');return get.call(this,k);};
  window.allowRead=()=>{Storage.prototype.getItem=get;};
 },key);
 await open();
 check('浏览器禁止读取时不呈现副本内容',await quote.inputValue()===''&&await retry.isVisible());
 await page.evaluate(()=>allowRead());await retry.click();await ready();
 check('重试读取成功后可核对原位置，未继承勾选',await quote.inputValue()===local&&!await review.isChecked()&&!writes().length);
 await page.evaluate(key=>{
  const remove=Storage.prototype.removeItem;
  Storage.prototype.removeItem=function(k){if(this===sessionStorage&&k===key)throw Error('不可清理');return remove.call(this,k);};
  window.allowRemoval=()=>{Storage.prototype.removeItem=remove;};
 },key);
 await save.click();await saved();
 check('服务已保存但副本清理失败，明确提示并保留离开提醒',writes().length===1&&await retry.isVisible()&&
  !!await read()&&await requiresWarning()&&(await readData()).records[0].quote===local);
 await page.evaluate(()=>allowRemoval());await retry.click();await settled();
 check('重试清理仅移除本地副本，不产生重复提交',await read()===null&&!await requiresWarning()&&await retry.isHidden()&&writes().length===1);
 await review.check();await reload();await open();
 check('只改核对勾选时刷新也有待处理提示，不能自动认定为人工核对',
  !await review.isChecked()&&await field('drafts').isVisible()&&await field('reset').isVisible()&&!(await readData()).records[0].reviewed);
 await review.check();await save.click();await saved();
 check('主动再次勾选后才能提交审核结果并移除副本',writes().length===2&&(await readData()).records[0].reviewed&&await read()===null);
 await page.evaluate(()=>{document.documentElement.style.fontSize='200%';document.documentElement.dataset.theme='light';});
 await quote.fill(pending);await settled();
 await page.setViewportSize({width:1024,height:650});await settled();await capture('large-text');
 check('调整窗口后聚焦的引文编辑框完整露出，保留输入',
  await quote.inputValue()===pending&&await quote.evaluate(el=>{
   const box=el.getBoundingClientRect(),clip=el.closest('.evidence-body').getBoundingClientRect();
   return el===document.activeElement&&box.top>=clip.top-1&&box.bottom<=clip.bottom+1;
  }));
 check('短窗口与两倍字号下保存和关闭可见，弹窗不横向溢出',await dialog.evaluate(d=>{
  const visible=id=>{const r=d.querySelector('#ontology-evidence-'+id).getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.right<=innerWidth;};
  return visible('close')&&visible('save')&&d.scrollWidth<=d.clientWidth+1;
 }));
}).catch(error=>{console.error(error);process.exitCode=1;});
