/* Exercise the installed UI against an isolated queue and service. */
'use strict';
const assert=require('node:assert/strict');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('inbox-reader',async({page,first,append,waitForCompletedTurn,at,check,settle,sizes,capture,active,geometry,gate,fs})=>{
 const path='/api/reply-inbox',preview=path+'/preview';
 const entry=at('#workbench-reply-inbox'),dialog=at('#reply-inbox-dialog'),reader=at('#inbox-reader');
 const field=name=>at('#inbox-reader-'+name),body=field('body'),content=field('content');
 const list=at('#reply-inbox-results'),search=at('#reply-inbox-search'),button=id=>at('[data-inbox-preview="'+id+'"]');
 const requests=[],writes=[],pages=[],remote=[];
 page.on('request',request=>{
  const url=new URL(request.url());
  if(url.pathname===preview)requests.push(request.postDataJSON());
  if(url.pathname===path){
   if(request.method()==='GET')pages.push(Object.fromEntries(url.searchParams));
   else writes.push(request.postDataJSON());
  }
  if(url.hostname==='example.invalid')remote.push(request.url());
 });
 const wait=async(number,read=false)=>{
  await page.waitForFunction(({number,read})=>{
   const q=name=>document.getElementById('inbox-reader-'+name),toggle=q('toggle');
   return toggle&&!toggle.hidden&&!toggle.disabled&&toggle.getAttribute('aria-pressed')===String(read)&&
     q('detail').textContent.startsWith('第 '+number+' 轮')&&q('body').textContent.trim();
  },{number,read});await settle();
 };
 const layout=async(width,height,theme,scale)=>{
  await sizes(width,theme,scale,height);
  const metrics=await reader.evaluate(r=>{
   const article=r.querySelector('.dialog-body');
   const controls=[r,article,...r.querySelectorAll('button')].filter(n=>n.getClientRects().length);
   const outside=controls.filter(n=>!article.contains(n)||n===article).some(n=>{
    const b=n.getBoundingClientRect();
    return b.x<0||b.y<0||b.bottom>innerHeight+1||b.right>innerWidth+1;
   });
   const overflow=controls.some(n=>n.scrollWidth>n.clientWidth+2);
   const font=selector=>parseFloat(getComputedStyle(r.querySelector(selector)).fontSize);
   const tableRatio=font('td')/font('article');
   return {outside,overflow,bodyHeight:article.clientHeight,tableRatio};
  });
  geometry.push({width,height,theme,scale,...metrics});
  await capture('reader-'+width+'-'+height);
  check('阅读区与操作按钮在 '+width+' × '+height+'，'+theme+' '+scale+' 下完整可用',
   !metrics.outside&&!metrics.overflow&&metrics.bodyHeight>=115&&metrics.tableRatio>.9);
 };
 await fs.writeFile(gate,'ready');
 const phrase='到货单 [HD-26]',title='华东仓库交付进度';
 for(let i=2;i<=11;i++){
  await append(i===11?'请核对'+phrase+'和签收日期':'第 '+i+' 轮需要复核的交接记录');
  await waitForCompletedTurn(i);
 }
 const ids=await page.evaluate(async({first,title})=>{
  const task='/api/tasks/'+first;
  await api(task+'/name',{name:title,revision:0});
  const {conversation}=await api(task);
  navigate('workbench');return conversation.turns.map(row=>row.run_id);
 },{first,title});
 await page.waitForFunction(()=>state.view==='workbench'&&!state.busy);
 await entry.press('Enter');await button(ids[10]).waitFor();
 check('列表只读取八条摘要，不预取正文',pages.length===1&&await list.locator('li').count()===8&&!requests.length);
 await search.fill('还没提交的查找词');
 await button(ids[3]).focus();await settle();
 const scroll=await list.evaluate(n=>n.scrollTop);
 await button(ids[3]).press('Enter');await wait(4);
 check('读全文使用原有对话框，保留标题与轮次并聚焦可滚动的正文',
  await field('title').textContent()===title&&await active()==='inbox-reader-content'&&
  await dialog.getAttribute('aria-labelledby')==='inbox-reader-title'&&requests[0].run_id===ids[3]&&!writes.length);
 await page.keyboard.press('Escape');await button(ids[3]).waitFor();await settle();
 check('取消阅读恢复原搜索草稿、列表位置与焦点，没有重取或标为已阅',
  pages.length===1&&!writes.length&&await search.inputValue()==='还没提交的查找词'&&
  await button(ids[3]).evaluate(n=>document.activeElement===n)&&Math.abs(await list.evaluate(n=>n.scrollTop)-scroll)<=1);
 await search.fill(phrase.toLowerCase());await search.press('Enter');await list.locator('mark').first().waitFor();
 await button(ids[10]).click();await wait(11);
 check('正文命中时直接显示原文，逐字高亮并保留大小写',
  await body.locator('mark').first().textContent()===phrase&&await field('format').textContent()==='看排版'&&
  await field('prev').isDisabled()&&await field('next').isDisabled()&&await field('advance').isHidden());
 await field('format').click();await settle();
 check('同一条可以切换排版，切换没有发起请求',await body.locator('p').count()>0&&requests.length===2&&!writes.length);
 await field('back').click();
 await at('#reply-inbox-reset').click();await button(ids[3]).waitFor();
 const rich=['## 本周交接清单','','**周三上午** 确认送达时间，收货后请补录运单号。','',
  '| 区域 | 待办 | 负责人 |','| --- | --- | --- |','| 华东 | 复核入库数量 | 林雪 |','| 华南 | 联系承运商 | 陈星 |',
  '','> 签收时请保留外包装。','','1. 确认发货时间','2. 核对收货清单','',
  '![示意图](https://example.invalid/tracker)','[退货说明](https://example.invalid/help)',
  '<img src="https://example.invalid/x">','```','WH-2026-'.repeat(60),'```'].join('\n');
 const note='物流时效仅供参考，需与现场确认。';
 await page.route('**'+preview,async route=>{
  const response=await route.fetch(),json=await response.json();
  await route.fulfill({response,json:{...json,text:rich,has_sources:true,limitations:[note]}});
 },{times:1});
 await button(ids[10]).click();await wait(11);
 check('表格、标题与强调按回复排版，保留限制说明并阻止远程图片、链接和 HTML',
  await body.locator('h4').count()===1&&await body.locator('strong').count()===1&&await body.locator('tr').count()===3&&
  !await body.locator('img,script,a,iframe').count()&&(await field('notes').textContent()).includes(note)&&
  (await field('detail').textContent()).includes('参考资料')&&!remote.length);
 for(const size of [[1440,900,'light','100%'],[1024,600,'dark','200%'],[1280,720,'light','150%'],[1920,1080,'dark','100%']])await layout(...size);
 await field('format').click();await settle();
 check('原文逐字保留 Markdown、HTML 与长代码行，限制说明没有消失',
  await body.textContent()===rich&&(await field('notes').textContent()).includes(note)&&!remote.length);
 await field('back').click();await button(ids[3]).click();await wait(4);
 await append('阅读期间到达的新消息');await waitForCompletedTurn(12);
 await page.keyboard.press('ArrowRight');await wait(3);
 check('右方向键用当前页游标读取下一页，新回复没有插入阅读顺序',
  pages.at(-1).cursor&&requests.at(-1).run_id===ids[2]&&!writes.length&&!(await field('notes').textContent()).includes(note));
 const count=pages.length;
 await page.keyboard.press('ArrowLeft');await wait(4);
 check('返回上一页重新核对当前正文，保留最初的顺序',requests.at(-1).run_id===ids[3]&&pages.length===count);
 await field('advance').click();await wait(3);
 check('已阅并继续跨页只保存当前一轮',writes.length===1&&writes[0].read&&writes[0].items.length===1&&
   writes[0].items[0].run_id===ids[3]&&requests.at(-1).run_id===ids[2]);
 await field('prev').click();await wait(4,true);
 check('回看刚确认的回复会显示已阅状态，禁止重复已阅并继续',await field('advance').isHidden()&&
   await field('toggle').textContent()==='标为待阅'&&writes.length===1);
 await field('toggle').click();await wait(4);
 check('可以原地改回待阅，引用最新版本',writes.length===2&&!writes[1].read&&
   writes[1].items[0].revision===writes[0].items[0].revision+1);
 await field('next').click();await wait(3);await field('next').click();await wait(2);
 await field('next').click();await wait(1);
 check('最后一条保留手动切换，停止继续翻页',await field('advance').isHidden()&&await field('next').isDisabled());
 await field('back').click();await button(ids[0]).waitFor();await settle();
 check('改动后返回当前阅读页，重新读取最新状态并定位末条',
  pages.length===count+1&&pages.at(-1).cursor&&await button(ids[0]).evaluate(n=>document.activeElement===n)&&
  (await at('#reply-inbox-progress').innerText()).includes('12 条待阅'));
 await button(ids[1]).press('Enter');await wait(2);
 await field('open').click();await dialog.waitFor({state:'hidden'});
 await page.waitForFunction(id=>location.hash==='#/runs/'+id+'/turn/2/assistant'&&!state.busy,first);
 await page.goBack();await button(ids[1]).waitFor();await settle();
 check('从全文打开指定对话轮次后，浏览器后退回到同一列表页并恢复焦点',
   await button(ids[1]).evaluate(n=>document.activeElement===n)&&pages.at(-1).cursor&&writes.length===2);
 // The 12th reply arrived after the first page was displayed. Its cursor
 // still separates turns four and three, even after navigating Back.
 await button(ids[2]).click();await wait(3);
 const pageCount=pages.length;
 await field('prev').click();await wait(4);
 check('从第二页进入阅读后，即使收到了新回复也能准确回到原来紧邻的上一条',
   requests.at(-1).run_id===ids[3]&&pages.length===pageCount&&!await field('next').isDisabled());
 await field('next').click();await wait(3);
 check('从前一页前进可回到起点，不重复或跳过回复',requests.at(-1).run_id===ids[2]&&pages.length===pageCount);
 await field('back').click();await button(ids[2]).waitFor();
 await at('#reply-inbox-first').click();await button(ids[4]).waitFor();
 await button(ids[4]).click();await wait(5);await field('next').click();await wait(4);
 const boundary=pages.at(-1).cursor;
 await page.route('**'+path,async route=>{
  const result=await route.fetch();assert.equal(result.status(),200);
  await route.abort('connectionreset');
 },{times:1});
 await field('advance').click();await field('check').waitFor();
 await page.keyboard.press('Escape');await button(ids[2]).waitFor();
 check('跨页后保存回执丢失，Esc 返回刚阅读的页并保留核对入口',
   boundary&&pages.at(-1).cursor===boundary&&await at('#reply-inbox-check').isVisible()&&writes.length===3);
 await at('#reply-inbox-check').click();await at('#reply-inbox-undo').waitFor();
 await button(ids[2]).waitFor();await settle();
 check('核对后刷新当前阅读页，不退回第一页或再次写入',
  pages.at(-1).cursor===boundary&&await button(ids[3]).count()===0&&writes.length===3);
 check('所有预览只提交五个定位字段，没有把回复正文写入地址或请求',
  requests.every(req=>Object.keys(req).sort().join(',')==='checkpoint_version,number,revision,run_id,task_id')&&
  !page.url().includes('HD-26')&&!remote.length&&await content.count()===0);
});
