/* Read-only version comparison against knowledge created in a temporary local service. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

async function seed(page){
 return page.evaluate(async()=>{
  const path='/api/knowledge/assets';
  const defaults={
   kind:'KNOWLEDGE',visibility:'PROJECT',source_uri:'仓储手册 / 收货作业',
   source_version:'2026.09',effective_at:Date.UTC(2026,8,1,4)/1000,
   effective_until:Date.UTC(2027,8,1,4)/1000
  };
  const save=(body,previous)=>api(path,{...defaults,...body,...(previous&&{id:previous.id,supersedes:previous.ref})});
  const move=(asset,step)=>api(path+'/'+encodeURIComponent(asset.ref)+'/'+step,{});
  const single=await save({title:'夜间到货安排',content:{text:'抵达前请联系值班员。'}});
  const pref=await save({kind:'PREFERENCE',title:'交接报告',visibility:'PRIVATE',
   content:{language:'zh',report_style:'concise'}});
  const revised=await save({kind:'PREFERENCE',title:pref.title,visibility:pref.visibility,
   content:{language:'zh',report_style:'detailed',report_title_prefix:'仓库周报'}},pref);

  // Keep HTML-shaped data in the version body and metadata. The URL is
  // same-origin so even a regression cannot send requests outside this test.
  const literal='<img src="/asset-compare-probe" alt="标记示例">';
  const previous=await save({title:'单据模板',content:{text:'旧单据\n'+'甲'.repeat(19996)}});
  const documentBody={title:'单据模板',content:{text:literal+'\n'+'乙'.repeat(19999-literal.length)}};
  const changed=await save(documentBody,previous);
  const settings={...documentBody,source_uri:'单据字段 '+literal,
   content:{...documentBody.content,limitations:['仅限仓内交接','不含退货']},conflict_key:'receipt-v2'};
  const meta=await save(settings,changed);
  const identical=await save(settings,meta);

  const original=await save({title:'到货签收须知',content:{text:'请在到货当天完成签收，并交回收货单。'}});
  const published=await move(await move(original,'review'),'publish');
  const checklist=[
   '一、到货核验',
   '核对送货单号、车牌和封签，确认收货仓与预约一致。',
   '到货后 30 分钟内完成清点，按批次记录实收件数。',
   '',
   '二、异常处理',
   '发现破损时，拍摄外箱照片并联系承运方。',
   '短缺或错发的货品单独存放，等待复核。',
   '',
   '三、回单归档',
   '当班负责人核实单据后签字，标注交接时间。',
   '请在次日中午前上传签收回单。',
   '',
   '四、交接复核',
   '交班前核对异常清单和待跟进批次。',
   '交接记录保留 90 天。'
  ];
  const draft=await save({title:'到货签收操作规范',visibility:'PRIVATE',
   source_version:'2026.11',content:{text:checklist.join('\n'),limitations:['常温仓']},
   conflict_key:'receiving'},published);
  checklist[2]=checklist[2].replace('30','45');
  checklist[5]=checklist[5].replace('外箱','外箱和封签');
  checklist[10]=checklist[10].replace('次日中午','当天 18 时');
  checklist[14]=checklist[14].replace('90','365');
  const review=await move(await save({title:'华东仓到货签收规范',
   visibility:'PROJECT',source_uri:'华东仓手册 / 入库验收',source_version:'2026.12',
   content:{text:checklist.join('\n'),limitations:['常温仓','冷藏仓']},conflict_key:'receiving',
   effective_at:Date.UTC(2026,11,1,4)/1000,effective_until:Date.UTC(2027,11,1,4)/1000
  },draft),'review');
  navigate('library');
  return {single,pref,revised,previous,changed,meta,identical,published,draft,review,literal};
 });
}

verifyQueuedMessages('library-compare',async({page,at,check,settle,sizes,capture,geometry})=>{
 const {single,pref,revised,previous,changed,meta,identical,published,draft,review,literal}=await seed(page);
 await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library&&!currentLibraryRead()?.pending);
 await sizes(1440,'light','100%',900);
 const record=id=>at('#library-record-'+id),cmp=id=>at('#library-compare-'+id);
 const dialog=record('dialog'),pane=record('compare'),tab=record('tab-compare');
 const base=cmp('base'),target=record('select'),before=cmp('before'),after=cmp('after');
 const fields=cmp('fields'),field=name=>fields.locator('[data-field="'+name+'"]');
 const writes=[],reads=[],probes=[];
 page.on('request',request=>{
  const path=new URL(request.url()).pathname;
  if(!['GET','HEAD'].includes(request.method()))writes.push(path);
  if(path.endsWith('/history'))reads.push(path);
  if(path==='/asset-compare-probe')probes.push(path);
 });
 const card=asset=>at('[id="library-asset-'+asset.ref+'"]');
 const ready=async()=>{
  await page.waitForFunction(()=>libraryInspection?.dialog.open&&!libraryInspection.busy);
  await settle();
 };
 const open=async(asset,shortcut=false)=>{
  const row=card(asset),entry=row.locator(shortcut?'[data-asset-compare]':'[data-asset-history]');
  await row.waitFor();
  if(!await entry.isVisible()){
   const more=row.locator('.resource-actions-more');
   if(!await more.evaluate(el=>el.open))await more.locator('summary').first().click();
  }
  await entry.click();await ready();
  return entry;
 };
 const close=async()=>{
  await record('close').click();await page.waitForFunction(()=>!libraryInspection);await settle();
 };
 const choose=async(select,asset)=>{await select.selectOption(asset.ref,{force:true});await settle();};
 const click=async el=>{await el.click();await settle();};
 const focused=el=>el.evaluate(e=>e===document.activeElement);
 const pair=async(a,b)=>await base.inputValue()===a.ref&&await target.inputValue()===b.ref;
 const bodyPair=async(a,b)=>await pair(a,b)&&await before.textContent()===a.content.text&&await after.textContent()===b.content.text;
 const activeChange=async index=>pane.evaluate((el,index)=>{
  const regions=Array.from(el.querySelectorAll('.message-history-text'));
  return regions.length===2&&regions.every(region=>{
   const marks=region.querySelectorAll('mark.active');
   if(marks.length!==1||marks[0].dataset.change!==String(index))return false;
   const rect=marks[0].getClientRects()[0],view=region.getBoundingClientRect();
   return rect&&rect.bottom>=view.top&&rect.top<=view.bottom;
  });
 },index);
 const layout=async(label,mode='text')=>{
  const metrics=await dialog.evaluate((el,mode)=>{
   const visible=node=>node.checkVisibility(),rect=node=>node.getBoundingClientRect();
   const inside=node=>{
    const r=rect(node);
    return r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
   };
   const controls=[...el.querySelectorAll('#library-record-toolbar button,.dialog-foot button,#library-record-compare button')].filter(visible);
   const regions=[...el.querySelectorAll(mode==='text'?'.message-history-text':'#library-compare-fields')].filter(visible);
   const bottom=rect(el.querySelector('.dialog-foot')).top;
   const overflow=[el,...el.querySelectorAll('.library-record-shell,.library-record-body,.library-record-panels,#library-record-compare,#library-record-toolbar,.dialog-foot'),...regions]
    .filter(node=>visible(node)&&node.scrollWidth>node.clientWidth+2).map(node=>node.id||node.className);
   return {mode,width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme,scale:document.documentElement.style.fontSize,
    inside:inside(el)&&controls.every(inside)&&regions.every(r=>inside(r)&&rect(r).bottom<=bottom+1),
    overflow,heights:regions.map(r=>Math.round(rect(r).height)),
    root:parseFloat(getComputedStyle(document.documentElement).fontSize),fonts:regions.map(r=>parseFloat(getComputedStyle(r).fontSize))};
  },mode);
  geometry.push(metrics);
  const ok=metrics.inside&&!metrics.overflow.length&&metrics.heights.length===(mode==='text'?2:1)&&
   metrics.heights.every(h=>h>=60)&&metrics.fonts.every(f=>f>=metrics.root*.8);
  if(!ok)console.error(metrics);
  check(label,ok);
 };

 const entry=await open(review);
 check('从待审核版本打开，正文、版本和来源入口与所选记录一致',
  await record('reading').textContent()===review.content.text&&await target.inputValue()===review.ref&&
  await tab.isVisible()&&await tab.getAttribute('aria-controls')==='library-record-compare');
 await record('reading').evaluate(el=>{
  el.focus();document.getSelection().setBaseAndExtent(el.firstChild,18,el.firstChild,8);
 });
 await record('tab-content').press('End');await settle();
 check('键盘进入对比页，焦点与页签状态同步',
  await focused(tab)&&await tab.getAttribute('aria-selected')==='true'&&await pane.isVisible()&&await record('reading').isHidden());
 check('默认比较直接前版和所选版本，含换行的原文完整保留',await bodyPair(draft,review));
 check('基准可选其他两版，当前目标不在其中',
  await base.locator('option:not([disabled])').evaluateAll((options,refs)=>options.length===refs.length&&refs.every(ref=>options.some(x=>x.value===ref)),[draft.ref,published.ref]));
 const count=await after.locator('mark').count();
 check('首处替换同时高亮原始和修订数值',
  count===4&&await activeChange(0)&&await before.locator('mark.active').textContent()==='30'&&
  await after.locator('mark.active').textContent()==='45'&&(await cmp('position').innerText()).includes('1 / '+count));
 await click(cmp('text'));await page.mouse.move(0,0);
 await layout('1440 × 900 浅色主题下，双栏正文与操作区可见');await capture('compare-text');
 await cmp('next').press('Enter');await settle();
 check('键盘前往第二处，新增文字与另一侧空位对应',
  await activeChange(1)&&await before.locator('mark.active.history-gap').count()===1&&
  await after.locator('mark.active').textContent()==='和封签'&&await focused(cmp('next')));
 await click(cmp('prev'));
 check('返回上一处时两栏恢复首处高亮',await activeChange(0));
 await click(cmp('prev'));
 check('从开头反向定位到末处，两栏同步跟随',await activeChange(count-1));
 await click(cmp('next'));
 check('末处可继续向前循环',await activeChange(0));

 await click(cmp('meta'));await page.mouse.move(0,0);
 check('资料信息对比可独立阅读，正文不占用显示区',await fields.isVisible()&&await before.isHidden());
 for(const [key,label,values] of [
  ['title','标题',[draft.title,review.title]],
  ['source_uri','来源',[draft.source_uri,review.source_uri]],
  ['source_version','来源版本',[draft.source_version,review.source_version]],
  ['visibility','适用范围',['仅本人','共享']],
  ['content.limitations','使用限制',['1. 常温仓','1. 常温仓\n2. 冷藏仓']]
 ]){
  const row=field(key),cells=await row.locator('td').allTextContents();
  check('标记'+label+'变化并显示原始值和修订值',await row.getAttribute('data-changed')==='true'&&
   cells.length===2&&values.every((v,i)=>cells[i].includes(v)));
 }
 for(const key of ['effective_at','effective_until']){
  const row=field(key),text=await row.innerText();
  const times=await page.evaluate(v=>v.map(t=>time(t,true)),[draft[key],review[key]]);
  check((key==='effective_at'?'生效时间':'有效期截止时间')+'显示两版实际日期',
   await row.getAttribute('data-changed')==='true'&&times.every(t=>text.includes(t)));
 }
 check('未变化的冲突标识不会误标为改动',await field('conflict_key').getAttribute('data-changed')==='false'&&
  (await field('conflict_key').innerText()).includes('receiving'));
 await sizes(1440,'light','100%',1080);
 await layout('资料信息与版本操作无横向溢出','meta');await capture('compare-fields');
 await click(cmp('text'));
 check('切回正文后仍保留原来的版本组合与高亮',await bodyPair(draft,review)&&await activeChange(0));

 for(const [width,height,theme,scale] of [
  [1280,768,'light','200%'],[1920,900,'dark','100%'],[1024,768,'dark','200%']
 ]){
  await sizes(width,theme,scale,height);
  await layout([width,height,theme,scale].join(' ')+' 双栏可读，无横向溢出');
  await click(cmp('prev'));
  check(width+'px 仍可定位末处并看到双栏高亮',await activeChange(count-1));
  await click(cmp('next'));
  if(width===1024){
   await page.mouse.move(0,0);await capture('compare-dark');
   await click(cmp('meta'));await layout('1024 双倍字号可展开资料信息','meta');
   await field('effective_until').scrollIntoViewIfNeeded();
   check('大字号资料信息区可滚动至有效期，仍可核对两版表头',await fields.evaluate(el=>{
    const title=el.querySelector('thead th').getBoundingClientRect();
    const date=el.querySelector('[data-field=effective_until]').getBoundingClientRect();
    const area=el.getBoundingClientRect();
    return el.scrollTop>0&&Math.abs(title.top-area.top)<=2&&date.bottom<=area.bottom+1&&date.bottom>title.bottom;
   }));
   await click(cmp('text'));
  }
 }
 await sizes(1024,'light','200%',600);
 await layout('1024 × 600 双倍字号下仍可定位双栏正文');
 await click(cmp('next'));await click(cmp('prev'));
 check('低窗口中的两个标记都在可视区',await activeChange(0));
 await page.mouse.move(0,0);await capture('compare-compact');
 await sizes(1440,'light','100%',900);
 await tab.press('Home');await settle();
 check('回到正文，原版内容和反向选区保留',await focused(record('tab-content'))&&
  await record('reading').evaluate(el=>document.getSelection().anchorNode===el.firstChild&&
   document.getSelection().anchorOffset===18&&document.getSelection().focusOffset===8));
 await click(tab);
 await cmp('base-picker').press('End');await page.keyboard.press('Enter');await settle();
 check('键盘选取已发布版本作为基准，所选目标未改变',await bodyPair(published,review)&&await focused(cmp('base-picker')));
 await click(cmp('swap'));
 check('对调后版本号、左右全文与目标标题同步改变',
  await bodyPair(review,published)&&await record('name').innerText()===published.title);
 await click(cmp('swap'));await click(record('tab-audit'));
 check('对调回来可核对原目标对应的审计记录',await record('version-3').getAttribute('aria-current')==='true');
 await click(tab);
 check('往返审计保留手动选择的非相邻版本',await bodyPair(published,review));
 check('定位、切换、对调与核对资料信息复用同一次历史读取',reads.length===1&&writes.length===0);
 await record('refresh').click();await ready();
 check('重新读取后保留两版并恢复刷新按钮焦点',reads.length===2&&await bodyPair(published,review)&&await focused(record('refresh')));
 await choose(target,draft);
 check('更换目标会显示所选草稿并排除自身',await target.inputValue()===draft.ref&&
  await base.inputValue()!==draft.ref&&await after.textContent()===draft.content.text);
 await close();
 check('更换过目标后关闭，仍返回最初的版本与审计按钮',await focused(entry));

 const status=at('#hub-status');
 await status.selectOption('REVIEW',{force:true});await settle();
 const shortcut=await open(review,true);
 check('目录筛选待审核后，快捷对比仍能读到前版草稿',await card(draft).count()===0&&await pane.isVisible()&&await bodyPair(draft,review));
 await close();
 check('关闭后焦点返回快捷入口并保留筛选',await focused(shortcut)&&await status.inputValue()==='REVIEW');
 await status.selectOption('',{force:true});await settle();
 await open(published,true);
 check('从首版开始对比时选用相邻后版作为基准，目标仍为首版',await bodyPair(draft,published));
 await close();
 await open(single);
 check('只有一个版本时隐藏对比入口，仍可查看正文',await tab.isHidden()&&
  await card(single).locator('[data-asset-compare]').isHidden()&&await record('reading').textContent()===single.content.text);
 await record('tab-content').press('End');await settle();
 check('单版本键盘导航跳过隐藏页签',await focused(record('tab-audit'))&&await record('audit').isVisible());
 await close();

 await open(meta);await click(tab);
 check('仅资料信息变化时默认打开信息对比',await pair(changed,meta)&&await fields.isVisible()&&
  (await cmp('text').innerText()).includes('正文相同')&&await field('conflict_key').getAttribute('data-changed')==='true'&&
  await field('content.limitations').getAttribute('data-changed')==='true'&&await field('title').getAttribute('data-changed')==='false');
 check('来源字段保留原始标记文字，不创建图片', (await field('source_uri').innerText()).includes(literal)&&await fields.locator('img').count()===0);
 await click(cmp('text'));
 check('全文相同且没有定位标记，仍可核对长原文',await bodyPair(changed,meta)&&await pane.locator('mark').count()===0);
 await choose(target,identical);await choose(base,meta);
 check('两次保存的内容与信息完全相同，不因观察时间、前版引用不同而报告改动',
  await pair(meta,identical)&&await pane.locator('mark').count()===0&&await fields.locator('[data-changed="true"]').count()===0&&
  (await cmp('position').innerText()).includes('均相同'));
 await choose(target,changed);await choose(base,previous);
 if(await before.isHidden())await click(cmp('text'));
 check('两万字整段重写按段标注，两个版本完整保留',
  await bodyPair(previous,changed)&&await before.locator('mark').count()===1&&await after.locator('mark').count()===1&&
  (await cmp('position').innerText()).includes('整段'));
 check('原文中的标签只作为文字显示，未加载图片或触发请求',await pane.locator('img').count()===0&&probes.length===0);
 await close();
 await click(at('#hub-tab-memory'));await open(revised);await click(tab);
 check('仅本人可见的偏好按结构化 JSON 对比',
  await pair(pref,revised)&&JSON.parse(await before.textContent()).report_style==='concise'&&
  JSON.parse(await after.textContent()).report_title_prefix==='仓库周报');
 await close();
 check('所有版本核对均未写入、切换审核状态或调用发布',writes.length===0);
}).catch(error=>{console.error(error);process.exitCode=1;});
