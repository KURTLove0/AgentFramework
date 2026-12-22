/* Compare local edits with the saved version, a concurrent revision and a recovered receipt. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('library-compare-edit',async({page,at,check,settle,sizes,capture,active,geometry})=>{
 // Only this test tab observes New York time. January and August have
 // different UTC offsets. Neither stored timestamp is minute-aligned.
 const client=await page.context().newCDPSession(page);
 await client.send('Emulation.setTimezoneOverride',{timezoneId:'America/New_York'});
 const endpoint='/api/knowledge/assets';
 const originalText=[
  '到货后核对预约单和送货单，按批次登记实收件数。',
  '发现差异时，保留外箱照片并交由仓管员复核。',
  '',
  '当班负责人核对单据后签收。',
  '当天 18 时前提交签收回单。'
 ].join('\n');
 const edited=originalText.replace('外箱','外箱和封签').replace('18','17');
 const {original,pref}=await page.evaluate(async({endpoint,originalText})=>{
  const dates={effective_at:Date.UTC(2026,0,10,15,21,44,375)/1000,effective_until:Date.UTC(2029,7,3,15,21,16,875)/1000};
  const original=await api(endpoint,{kind:'KNOWLEDGE',visibility:'PROJECT',source_version:'2026.11',
   title:'收货交接流程',source_uri:'仓库手册 / 收货组',...dates,
   content:{text:originalText,limitations:['冷藏仓']},conflict_key:'receiving'});
  const pref=await api(endpoint,{kind:'PREFERENCE',visibility:'PRIVATE',title:'交接简报偏好',...dates,
   content:{language:'zh',report_style:'concise'}});
  navigate('library');
  return {original,pref};
 },{endpoint,originalText});
 await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library&&!currentLibraryRead()?.pending);
 await sizes(1440,'light','100%',900);

 const ui=id=>at('#asset-'+id),rec=id=>at('#library-record-'+id),cmp=id=>at('#library-compare-'+id);
 const editor=ui('dialog'),button=ui('compare'),content=ui('content'),save=ui('save'),advanced=ui('advanced');
 const dialog=rec('dialog'),left=cmp('before'),right=cmp('after'),fields=cmp('fields');
 const latest=at('[data-asset-compare-latest]'),receipt=at('[data-asset-compare-receipt]');
 const action=name=>at('[data-asset-save-'+name+']');
 const writes=[],reads=[],otherWrites=[];
 page.on('request',r=>{
  const path=new URL(r.url()).pathname;
  if(path===endpoint&&r.method()==='POST')writes.push(r.postDataJSON());
  else if(!['GET','HEAD'].includes(r.method()))otherWrites.push(path);
  else if(path.endsWith('/history')||path.startsWith('/api/asset-saves/'))reads.push(path);
 });
 const closed=async()=>{
  await page.waitForFunction(()=>!document.querySelector('#asset-dialog').open&&!currentLibraryRead()?.pending);
  await settle();
 };
 const discard=async()=>{
  await editor.locator('.dialog-foot [data-close]').click();await at('#confirm-submit').click();await closed();
 };
 const open=async ref=>{
  const target=at('[data-revise-asset="'+ref+'"]');
  await target.waitFor({state:'attached'});
  await target.evaluate(el=>{const group=el.closest('details');if(group)group.open=true;});
  await target.click();await editor.waitFor();await settle();
 };
 const compare=async(trigger=button)=>{
  const prior=[writes.length,reads.length,otherWrites.length].join();
  await trigger.click();await dialog.waitFor();await settle();
  if(!await rec('compare').isVisible()||!await editor.isVisible())throw Error('Expected comparison nested inside the asset editor');
  if(prior!==[writes.length,reads.length,otherWrites.length].join())throw Error('A preview must reuse the local snapshots');
 };
 const back=async(escape=false)=>{
  if(escape)await page.keyboard.press('Escape');else await rec('close').click();
  await page.waitForFunction(()=>!libraryInspection);await settle();
 };
 const showFields=async()=>{
  if(!await fields.isVisible())await cmp('meta').click();
  await fields.waitFor();await settle();
 };
 const pair=async(a,b)=>await left.textContent()===a&&await right.textContent()===b;
 const changed=key=>fields.locator('[data-field="'+key+'"]').getAttribute('data-changed');
 const unchangedTimes=async()=>await changed('effective_at')==='false'&&await changed('effective_until')==='false';
 const advancedOpen=async()=>{if(!await advanced.evaluate(e=>e.open))await advanced.locator('summary').click();};
 const position=()=>content.evaluate(e=>[e.selectionStart,e.selectionEnd,e.selectionDirection,e.scrollTop].join());
 const previewRect=async label=>{
  const row=await dialog.evaluate(d=>{
   const visible=[...d.querySelectorAll('#library-record-compare, .message-history-text, #library-compare-fields,.dialog-head,.dialog-foot')].filter(el=>el.checkVisibility());
   const rect=d.getBoundingClientRect(),bottom=d.querySelector('.dialog-foot').getBoundingClientRect().top;
   return {width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme,scale:document.documentElement.style.fontSize,
    inside:rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight&&
     visible.filter(el=>el.matches('.message-history-text,#library-compare-fields')).every(el=>el.clientHeight>40&&el.getBoundingClientRect().bottom<=bottom+1),
    overflow:[d,...visible].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className)};
  });
  geometry.push(row);check(label,row.inside&&!row.overflow.length);
 };

 await at('[data-action=new-asset]:visible').first().click();await editor.waitFor();await settle();
 check('新建资料不显示需要基准版本的核对按钮',await button.isHidden());
 await editor.locator('.dialog-foot [data-close]').click();await closed();

 await open(original.ref);
 check('按生效日和失效日各自的时区偏移展示冬夏时间',
  (await ui('start').inputValue()).startsWith('2026-01-10T10:21')&&
  (await ui('end').inputValue()).startsWith('2029-08-03T11:21'));
 await compare();
 check('尚未修改时可以核对相同的内容与资料信息',
  await pair(originalText,originalText)&&await dialog.locator('mark').count()===0&&
  await fields.locator('[data-changed=true]').count()===0&&(await cmp('position').innerText()).includes('相同'));
 check('本页编辑没有虚构版本号，内层预览只提供返回编辑',
  (await cmp('before-label').innerText()).includes('v1')&&!/v\d+/.test(await cmp('after-label').innerText())&&
  (await cmp('after-label').innerText()).includes('编辑')&&await rec('close').innerText()==='返回编辑'&&
  await rec('refresh').isHidden()&&await rec('toolbar').isHidden()&&await cmp('swap').isHidden());
 await back();
 check('核对原版没有产生草稿、请求或未保存状态',!await page.evaluate(()=>assetHasUnsavedChanges()||!!readAssetDraft())&&
  reads.length===0&&writes.length===0);
 await content.fill(edited);await content.evaluate(e=>e.setSelectionRange(3,12,'backward'));
 const savedSelection=await position();
 await compare();
 check('用已保存原文对比本页编辑，保留逐处增加与替换',await pair(originalText,edited)&&
  await right.locator('mark').count()===2&&await right.locator('mark.active').textContent()==='和封签');
 await page.mouse.move(0,0);await previewRect('保存前预览双栏与返回入口完整可见');
 await capture('edit-preview');
 await cmp('next').click();await showFields();
 check('只改正文时来源、适用范围和有效期秒数未发生变化',await unchangedTimes()&&await fields.locator('[data-changed=true]').count()===0);
 await back(true);
 check('Esc 只关闭核对窗口，原反向选区、输入和编辑器均保留',await editor.isVisible()&&
  await content.inputValue()===edited&&await position()===savedSelection&&await at('#confirm-dialog').isHidden()&&writes.length===0);
 await save.click();await closed();
 const saved=await page.evaluate(id=>libraryAssets().find(a=>a.id===id&&a.version===2),original.id);
 check('明确保存才创建第二版，提交与服务端记录精确保留两处毫秒时间',
  writes.length===1&&saved.status==='DRAFT'&&saved.content.text===edited&&saved.content.limitations[0]==='冷藏仓'&&
  [writes[0],saved].every(r=>r.effective_at===original.effective_at&&r.effective_until===original.effective_until));

 await open(saved.ref);await advancedOpen();
 const later=edited.replace('17','16')+'\n保留一份签字回执。';
 await content.fill(later);await ui('source').fill('仓管手册 / 交接组');
 await ui('source-version').fill('2027.01');
 await ui('visibility').selectOption('PRIVATE',{force:true});
 const checkEnd=async(date,reason)=>{
  await ui('end').fill(date);await button.click();await settle();
  check(reason,await dialog.isHidden()&&await active()==='asset-end'&&
   await ui('end').getAttribute('aria-invalid')==='true'&&await content.inputValue()===later&&writes.length===1);
 };
 await checkEnd('2025-06-01T13:20','截止时间早于生效时间时返回日期字段并保留编辑');
 await checkEnd('2028-03-12T02:15','夏令时不存在的当地时刻被拦截，不悄悄改为另一个时间');
 await ui('end').fill('2030-06-20T10:15');await compare();await showFields();
 check('只调整截止时间时生效时刻保留，范围、来源和来源版本分别标记',
  await changed('effective_at')==='false'&&await changed('effective_until')==='true'&&
  await changed('visibility')==='true'&&await changed('source_uri')==='true'&&await changed('source_version')==='true'&&
  (await fields.innerText()).includes('仓管手册 / 交接组')&&(await fields.innerText()).includes('仅本人'));
 await page.mouse.move(0,0);await capture('edit-fields');await back();
 check('返回编辑后只保留输入，未写入服务端',await content.inputValue()===later&&await ui('visibility').inputValue()==='PRIVATE'&&writes.length===1);

 // Simulate another tab saving between local edits. Only that tab creates
 // these two competing versions, so its requests are outside the UI count.
 const peer=await page.context().newPage();
 try{
  await peer.goto(page.url());
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  const compete=(base,text)=>peer.evaluate(({base,text,endpoint})=>api(endpoint,{
   id:base.id,supersedes:base.ref,kind:base.kind,title:base.title,
   source_uri:base.source_uri,source_version:base.source_version,visibility:base.visibility,
   effective_at:base.effective_at,effective_until:base.effective_until,
   content:{...base.content,text},conflict_key:base.conflict_key
  }),{base,text,endpoint});
  const concurrent=await compete(saved,edited.replace('17','19'));
  const waitIssue=async()=>{
   await page.waitForFunction(()=>assetDialogState.recovery&&!assetDialogState.saving);
   await settle();
  };
  const review=async()=>{
   await action('review').click();
   await page.waitForFunction(()=>!assetDialogState.reviewing&&!!assetDialogState.recovery?.latest);
   await settle();
  };
  await save.click();await waitIssue();
  check('另一标签页抢先保存时显示冲突，原版和本页编辑仍可核对',
   concurrent.version===3&&writes.length===2&&writes[1].supersedes===saved.ref&&
   await button.isEnabled()&&await action('review').isVisible()&&await content.inputValue()===later);
  check('修改后的截止时间按夏令时提交，生效时间的毫秒精度不变',
   writes[1].effective_until===Date.UTC(2030,5,20,14,15)/1000&&writes[1].effective_at===original.effective_at);
  await compare();check('核对改动仍以原来打开的第二版为准',await pair(edited,later));await back();
  await review();
  check('冲突核对只读回执与历史，未找到回执时只显示最新版本入口',
   writes.length===2&&reads.length===2&&await latest.isVisible()&&await receipt.isHidden()&&await save.isDisabled());
  await compare(latest);
  check('可直接对比第三版与本页内容，未自动采用其他标签页的改动',
   await pair(concurrent.content.text,later)&&(await cmp('before-label').innerText()).includes('v3'));
  await page.mouse.move(0,0);await capture('edit-conflict');await back(true);
  check('退出内层预览仍可继续处理冲突，恢复记录不变',
   await latest.isVisible()&&await save.isDisabled()&&await content.inputValue()===later&&
   await page.evaluate(ref=>assetDialogState.base.ref===ref&&readAssetDraft()?.attempt?.payload?.supersedes===ref,saved.ref));
  await action('keep').click();await settle();await compare();
  check('明确继续编辑后才采用新基准，仍保留原稿',await pair(concurrent.content.text,later)&&writes.length===2);
  await back();
  // Write a real version and then lose its response. A later remote save
  // should not be confused with the original receipt.
  let accepted;
  await page.route(url=>url.pathname===endpoint,async route=>{
   const response=await route.fetch();accepted=await response.json();await route.abort('failed');
  },{times:1});
  await save.click();await waitIssue();
  check('实际写入第四版后响应中断，未将未确认结果当作成功',
   writes.length===3&&accepted?.version===4&&accepted.content.text===later&&
   accepted.effective_at===original.effective_at&&accepted.effective_until===writes[1].effective_until&&await action('review').isVisible());
  const amended=later+'\n另附当班人员签字页。';
  await content.fill(amended);
  const newest=await compete(accepted,later.replace('一份','两份'));
  await review();
  check('原保存回执和更新的第五版可以分别核对，没有重发提交',
   writes.length===3&&reads.length===4&&newest.version===5&&await latest.isVisible()&&await receipt.isVisible());
  const summaries=async(saved,latest)=>{
   await settle();
   const summary=name=>at('[data-asset-compare-summary="'+name+'"]').innerText();
   return (await summary('receipt')).includes(saved)&&(await summary('latest')).includes(latest);
  };
  check('核对完成时本页内容与回执、最新版本均有改动',await summaries('有改动','有改动'));
  await content.fill(accepted.content.text);
  check('改回回执正文后仅回执提示相同，编辑焦点保留',
   await summaries('相同','有改动')&&await active()==='asset-content');
  await content.fill(newest.content.text);
  check('改成最新正文后仅最新版本提示相同',await summaries('有改动','相同'));
  await advancedOpen();await ui('source-version').fill('2027.02');
  check('只改来源版本也会刷新核对摘要',await summaries('有改动','有改动'));
  await ui('source-version').fill(newest.source_version);await ui('end').fill('2025-06-01T13:20');
  check('继续编辑时日期无效，两个摘要都提示修正并保留入口',
   await summaries('请修正','请修正')&&await latest.isVisible()&&await receipt.isVisible());
  await ui('end').fill('2030-06-20T10:15');
  check('修正日期后无需再次请求，摘要恢复准确状态',await summaries('有改动','相同')&&reads.length===4&&writes.length===3);
  await content.fill(amended);
  check('再次补充正文后，两项摘要均基于最新输入',await summaries('有改动','有改动'));
  await compare(receipt);
  check('回执对比指向第四版和后续修改，未混入第五版',
   await pair(accepted.content.text,amended)&&(await cmp('before-label').innerText()).includes('v4'));
  await back();await compare(latest);
  check('最新版本对比指向第五版，右栏仍为未保存内容',await pair(newest.content.text,amended));
  await back();
  check('多次只读预览未覆盖后续编辑、清除回执或再次写入',
   await content.inputValue()===amended&&writes.length===3&&await save.isDisabled()&&
   await page.evaluate(id=>assetDialogState.saveAttempt.key===id&&assetDialogState.recovery.receipt.version===4,writes[2].request_id));
  await discard();
 }finally{await peer.close();}

 await at('#hub-tab-memory').click();await settle();await open(pref.ref);
 await sizes(1024,'dark','200%',768);
 for(const [input,reason] of [['{broken','偏好 JSON 无法解析'],['[]','偏好 JSON 不是对象']]){
  await content.fill(input);await button.click();await settle();
  check(reason+'时留在编辑器，定位原输入并显示格式提示',await dialog.isHidden()&&await active()==='asset-content'&&
   await content.inputValue()===input&&await content.getAttribute('aria-invalid')==='true'&&(await ui('error').innerText()).includes('JSON'));
 }
 const updated='{"language":"zh","report_style":"detailed"}';
 await content.fill(updated);await compare();
 check('修复 JSON 后可核对结构化偏好，未改变原输入格式',
  JSON.parse(await left.textContent()).report_style==='concise'&&JSON.parse(await right.textContent()).report_style==='detailed');
 await previewRect('1024 深色双倍字号可核对偏好并返回编辑');await back();
 check('返回后本页 JSON 保持原格式，未触发提交',await content.inputValue()===updated&&writes.length===3&&otherWrites.length===0);
 await discard();
}).catch(error=>{console.error(error);process.exitCode=1;});
