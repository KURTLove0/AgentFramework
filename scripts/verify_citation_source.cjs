/* Check citation provenance with real local knowledge reads and an isolated mock conversation. */
'use strict';

const assert=require('node:assert/strict');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

async function prepare({fs,gate,page}){
 await fs.writeFile(gate,'ready');
 return page.evaluate(async()=>{
  const assets='/api/knowledge/assets';
  const publish=async data=>{
   const saved=await api(assets,data);
   await api(assets+'/'+saved.ref+'/review',{});
   return api(assets+'/'+saved.ref+'/publish',{});
  };
  // The offline knowledge planner quotes the first 600 Unicode code points.
  // Repeat that exact span across chapters, with a non-BMP character and CRLF.
  const lead=[
   '华东仓冷链货物到货后，收货员应先核对送货单、封签编号和运输温度记录，再由双方签字确认。',
   '一、核对单据',
   '核对订单号、承运方、发货时间与实际到仓时间。送货单上的批次号要与外箱标签逐项对应。遇到换单或临时拆单，保留原单号，并请承运方在回执上注明原因。',
   '二、检验包装',
   '查看外箱六面、封签与保温材料。标记为「📦 单独交接」的包裹应现场开箱清点，拍照后在回执中填写包装状况。破损、渗漏或封签异常时将该件移至复核区。',
   '三、核对温度',
   '签收前读取车载温度记录仪的全程曲线，核对设备编号、记录起止时间和本批次装卸时段。将曲线附在收货记录中，保留原始采集时间，不补填缺失数据。',
   '若温度超出该批次要求的范围，须注明发生时间、持续时长和复测读数。接收人和承运方应分别签字，由质控人员决定后续处理方式。',
   '四、交接留档',
   '收货员逐项核对送货单和签收回执上的件数、重量与批次。将设备记录、现场照片和签字回执按本批单号归档，交下一班复核。',
   '五、异常复查',
   '班组长在当班结束前逐笔确认异常件已移交到指定位置，记录保管人、复查结果与下一步安排。仍待处理的异常须当面交接。',
   '附录　各仓按月核对设备校验记录，抽查当月回执并追溯现场交接的时间。'
  ].join('\r\n');
  const quote=[lead,'交接凭证需注明责任人与复核时间，电子收据应保存扫描件。',
   '发现单号缺失时，联系发货方补齐，核实后更新台账和签收凭证。',
   '收货记录应能追溯到原订单，并附完整的签收凭证和现场照片。'].join('\r\n');
  const log=(site,start)=>Array.from({length:40},(_,i)=>
   site+' · '+(i+1)+' 号月台　核对交接清单和入库记录，留存回执 '+(start+i)+'。').join('\n');
  const tail='本版结束 · 归档号 WMS-EC-775';
  const original={id:'dock-manual',kind:'KNOWLEDGE',title:'华东仓冷链货物签收规范',visibility:'PROJECT',
   source_uri:'仓储运营手册 / 到货交接 / 华东区',source_version:'2026.09',
   content:{limitations:['仅限冷链货物交接。','异常批次需另附复核记录。'],text:[quote,'批次标签样例 <img src="/citation-probe">',log('杭州仓',41031),
    '第二章　宁波仓交接要求',quote,log('宁波仓',51031),'第三章　绍兴仓交接要求',quote,tail].join('\r\n\r\n')}};
  const manual=await publish(original);
  const receipt=await publish({id:'dock-receipt',kind:'KNOWLEDGE',title:'华东仓冷链货物签收凭证补充说明',
   visibility:'PRIVATE',source_uri:'收货组 / 签收记录',source_version:'2026.10',
   content:{text:'承运方留存一份签收回执，仓库留存另一份。签名旁应写明交接日期、时间和月台编号。'}});
  const answer=async goal=>{
   const {run}=await api('/api/runs',{domain_pack_ref:'knowledge-answer@1.0.0',runtime:'mock',goal,start:true});
   return run.run_id;
  };
  const finished=async(id,number)=>{
   const end=Date.now()+30000;
   while(Date.now()<end){
    const record=await api('/api/tasks/'+id);
    const turn=record.conversation.turns[number-1];
    if(turn?.status==='SUCCEEDED'&&!record.conversation.active&&!record.job?.active)return record.conversation;
    if(turn&&!['QUEUED','CREATED','RUNNING','VERIFYING','SUCCEEDED'].includes(turn.status))
     throw Error('Unexpected local knowledge task state '+turn.status);
    await new Promise(resolve=>setTimeout(resolve,90));
   }
   throw Error('Knowledge conversation did not finish');
  };
  const root=await answer('华东仓冷链货物签收');
  const conversation=await finished(root,1);
  await api('/api/tasks/'+root+'/messages',{content:'按签收顺序整理成完整的收货检查表。',
   request_id:crypto.randomUUID(),revision:conversation.revision});
  const [turn,second]=(await finished(root,2)).turns;
  const revision=await publish({...original,supersedes:manual.ref,title:'华东仓冷链货物签收规范（新版）',
   source_version:'2026.12',content:{text:'华东仓冷链货物签收后还应核对设备校验日期。仅适用新流程。'}});
  const newer=await answer('设备校验');
  const later=(await finished(newer,1)).turns[0];
  return {manual,receipt,revision,turn,second,later,quote,tail,workspace:state.workspaceId};
 });
}

verifyQueuedMessages('citation-source',async fixture=>{
 const {page,at,check,settle,sizes,capture,geometry}=fixture;
 const {manual,receipt,revision,turn,second,later,quote,tail,workspace}=await prepare(fixture);
 check('离线知识问答产生两条独立引用，后续追问没有新增引用',
  turn.reply.citations.length===2&&turn.reply.citations[0].asset_ref===manual.ref&&
  turn.reply.citations[1].asset_ref===receipt.ref&&second.number===2&&!second.reply.citations.length);
 check('旧版原文有三处完整引文，保留非 BMP 字符与换行符',
  turn.reply.citations[0].quote===quote&&manual.content.text.split(quote).length===4&&
  quote.includes('📦')&&quote.includes('\r\n')&&Array.from(quote).length===600);
 check('修订后问答只引用同一资料的第二版',later.reply.citations.length===1&&
  later.reply.citations[0].asset_ref===revision.ref&&revision.id===manual.id&&revision.version===2);

 const field=id=>at('#citation-source-'+id);
 const dialog=field('dialog'),text=field('text'),mark=text.locator('mark'),info=field('info');
 const select=field('select'),next=field('next'),prev=field('prev'),count=field('count');
 const section=at('#chat-turn-1 details.chat-citations');
 const entry=index=>section.locator('button[data-citation-source="'+index+'"]');
 const focused=el=>el.evaluate(node=>document.activeElement===node);
 const reads=[],writes=[],probes=[];
 page.on('request',req=>{
  const url=new URL(req.url());
  if(url.pathname==='/citation-probe')probes.push(url.pathname);
  if(url.pathname.endsWith('/citation-source'))reads.push(url.pathname);
  if(url.pathname.startsWith('/api/')&&!['GET','HEAD'].includes(req.method()))writes.push(url.pathname);
 });
 const visit=async run=>{
  await page.evaluate(id=>navigate('runs',id),run.run_id);
  await page.waitForFunction(id=>!state.busy&&state.detail?.run?.run_id===id,run.run_id);
  await settle();
 };
 const expand=async()=>{
  await section.waitFor();
  if(!await section.evaluate(e=>e.open))await section.locator('summary').first().press('Enter');
  await settle();
 };
 const read=async(run,index,asset,action,availability='active')=>{
  const path='/api/runs/'+run.run_id+'/citation-source';
  const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path),action()]);
  const url=new URL(response.url()),req=response.request();
  assert.equal(req.method(),'GET');
  assert.equal(url.searchParams.get('index'),String(index));
  assert.equal(url.searchParams.get('checkpoint_version'),String(run.checkpoint_version));
  assert.equal(req.headers()['x-agent-workspace'],workspace);
  assert.ok(req.headers()['x-agent-token']);
  assert.equal(response.status(),200);
  const packet=await response.json(),citation=run.reply.citations[index-1];
  assert.deepEqual([packet.run_id,packet.index,packet.total,packet.checkpoint_version],
   [run.run_id,index,run.reply.citations.length,run.checkpoint_version]);
  for(const key of ['quote','asset_ref','evidence_ref','content_hash'])assert.equal(packet[key],citation[key],key);
  for(const key of ['title','source_uri','source_version','visibility'])assert.equal(packet[key],asset[key],key);
  assert.equal(packet.availability,availability);
  assert.equal(packet.asset_ref,asset.ref);
  assert.equal(packet.text,asset.content.text);
  assert.deepEqual(packet.limitations,asset.content.limitations||[]);
  await dialog.waitFor();
  await at('#citation-source-refresh[aria-busy="false"]').waitFor();
  await page.waitForFunction(title=>document.getElementById('citation-source-name')?.textContent.includes(title)&&
    !!document.querySelector('#citation-source-text mark'),asset.title);
  await settle();
  assert.ok(await field('error').isHidden());
  assert.equal(await mark.count(),1);
  assert.equal(await mark.textContent(),citation.quote);
  assert.equal(await text.textContent(),asset.content.text);
  assert.ok((await field('state').innerText()).includes('v'+asset.version));
 };
 const close=async keyboard=>{
  if(keyboard)await page.keyboard.press('Escape');
  else await field('close').click();
  await dialog.waitFor({state:'hidden'});await settle();
 };
 const location=async()=>{
  await settle();
  return text.evaluate(el=>{
   const mark=el.querySelector('mark'),r=document.createRange();
   r.selectNodeContents(el);r.setEndBefore(mark);
   const first=mark.getClientRects()[0],body=el.getBoundingClientRect();
   return {start:r.toString().length,top:el.scrollTop,visible:first.top<body.bottom&&first.bottom>body.top};
  });
 };
 const starts=[manual.content.text.indexOf(quote),manual.content.text.indexOf(quote,1),manual.content.text.lastIndexOf(quote)];
 const positioned=async n=>{
  const reading=await location();
  return reading.start===starts[n-1]&&reading.visible&&await mark.count()===1&&
   await mark.textContent()===quote&&await text.textContent()===manual.content.text;
 };
 const layout=async(stage,width,height,theme,scale,shot)=>{
  await sizes(width,theme,scale,height);
  const metrics=await dialog.evaluate((d,stage)=>{
   const body=d.querySelector('#citation-source-'+stage);
   const inside=el=>{
    const r=el.getBoundingClientRect();
    return r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
   };
   const controls=[...d.querySelectorAll('button,select')].filter(el=>el.getClientRects().length);
   const visible=[d,body,...controls,...d.querySelectorAll('header,footer,.dialog-body,dl,dd')].filter(el=>el.getClientRects().length);
   return {inside:[d,body,...controls].every(inside),height:body.clientHeight,
    type:parseFloat(getComputedStyle(body).fontSize)/parseFloat(getComputedStyle(document.documentElement).fontSize),
    overlap:controls.some(el=>!body.contains(el)&&el.getBoundingClientRect().top<body.getBoundingClientRect().bottom-1&&
      el.getBoundingClientRect().bottom>body.getBoundingClientRect().top+1),
    overflow:visible.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
  },stage);
  const valid=metrics.inside&&metrics.height>=100&&metrics.type>=.8&&!metrics.overlap&&!metrics.overflow.length;
  const {height:bodyHeight,...values}=metrics;
  geometry.push({stage,width,height,theme,scale,bodyHeight,...values});
  if(!valid)console.error(geometry.at(-1));
  if(shot)await capture(shot);
  check([stage==='text'?'原文':'来源信息',width,height,theme,scale].join(' ')+' 文字随字号放大，操作可见且不遮挡正文，无横向溢出',valid);
 };

 await sizes(1440,'light','100%',900);
 await visit(turn);await expand();
 check('只为实际引用资料的回复显示入口，展开来源列表不预取原文',
  !reads.length&&await section.locator('[data-citation-source]').count()===2&&
  !await at('#chat-turn-2 [data-citation-source]').count());
 check('首轮两个入口分别绑定原运行的第一条与第二条引用',
  await section.locator('[data-citation-source]').evaluateAll((nodes,id)=>nodes.every((node,i)=>
   node.dataset.citationSource===String(i+1)&&node.dataset.citationRun===id&&node.textContent.includes('核对原文')),turn.run_id));
 await entry(1).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));await settle();
 await capture('citation-list');
 const originalUrl=page.url();
 await read(turn,1,manual,()=>entry(1).press('Enter'));
 check('键盘打开原文对话框，直接定位到已发布版的第一处逐字引用',
  await focused(text)&&await positioned(1)&&/已发布/.test(await field('state').innerText())&&
  (await count.innerText()).includes('3')&&await select.inputValue()==='1');
 check('回复仍指向旧版的标题、原文与哈希，后续发布的第二版未混入',
  !(await dialog.textContent()).includes(revision.content.text)&&!(await dialog.textContent()).includes(revision.title));
 check('保留原始换行、表情、标签文字和末尾的归档号，不请求正文中的地址',
  (await text.textContent()).endsWith(tail)&&!await text.locator('img').count()&&!probes.length);
 await capture('citation-original');
 await next.press('Enter');
 check('下一处定位到第二章的相同原句，未改变正文，也未重新请求',await positioned(2)&&reads.length===1);
 const middleTop=await text.evaluate(el=>el.scrollTop);
 await next.click();
 check('第三处命中滚动到第二章以后',await positioned(3)&&await text.evaluate(el=>el.scrollTop)>middleTop);
 await next.press('Enter');
 check('最后一处继续向后循环到第一处',await positioned(1));
 await prev.press('Enter');
 check('第一处向前循环到最后一处',await positioned(3));
 await prev.click();
 check('向前回到第二章，只有当前命中被标注',await positioned(2));
 await text.focus();await page.keyboard.press('End');
 await page.waitForFunction(()=>{
  const el=document.querySelector('#citation-source-text');
  return el.scrollTop>0&&el.scrollHeight-el.clientHeight-el.scrollTop<3;
 });
 check('原文区域可独立滚动到文末',!(await location()).visible&&await focused(text));
 await field('locate').press('Enter');
 check('手动滚动后可以回到原来核对的第二处',await positioned(2));
 await field('text-tab').press('ArrowRight');await info.waitFor();await settle();
 const metadata=await info.innerText();
 check('方向键打开资料信息，展示原始来源、资料版本和实际证据编号',
  await focused(field('info-tab'))&&await text.isHidden()&&
  [manual.source_uri,manual.source_version,manual.ref,...manual.content.limitations,manual.content_hash,turn.run_id,turn.reply.citations[0].evidence_ref].every(item=>metadata.includes(item)));
 await layout('info',1440,900,'light','100%','citation-metadata');
 await layout('info',1024,600,'dark','200%','citation-metadata-large');
 await info.press('End');
 await page.waitForFunction(()=>{
  const el=document.querySelector('#citation-source-info');
  return el.scrollTop>0&&el.scrollHeight-el.clientHeight-el.scrollTop<3;
 });
 check('放大两倍后可以用键盘读到完整校验值',await info.evaluate(el=>{
  const dd=el.querySelector('dd:last-of-type'),r=dd.getBoundingClientRect(),panel=el.getBoundingClientRect();
  return r.bottom<=panel.bottom&&r.top>=panel.top;
 }));
 await field('info-tab').press('Home');await text.waitFor();await settle();
 check('Home 切回原文后保留正在核对的出现位置',await focused(field('text-tab'))&&(await location()).start===starts[1]);
 await field('text-tab').press('End');await info.waitFor();await settle();
 await field('info-tab').press('ArrowLeft');await text.waitFor();await settle();
 check('End 与左方向键可在两个页签间往返，未重新读取',await focused(field('text-tab'))&&reads.length===1);
 await field('locate').click();
 await layout('text',1024,600,'dark','200%','citation-compact');
 await layout('text',1024,768,'light','100%');
 await layout('text',1280,800,'light','150%');
 await layout('text',1920,1080,'dark','100%');
 await layout('text',1440,900,'light','100%');
 await field('locate').click();await settle();
 const saved=await text.evaluate(el=>{
  const node=el.querySelector('mark').firstChild;
  document.getSelection().setBaseAndExtent(node,24,node,8);
  return {top:el.scrollTop,selected:String(document.getSelection())};
 });
 await read(turn,1,manual,()=>field('refresh').click());
 check('重新核对同一原文保留当前命中、滚动与反向文字选区',await positioned(2)&&await text.evaluate((el,s)=>{
  const range=document.getSelection();
  return Math.abs(s.top-el.scrollTop)<2&&s.selected&&s.selected===String(range)&&range.anchorOffset===24&&range.focusOffset===8;
 },saved));
 await page.evaluate(()=>document.getSelection().removeAllRanges());
 await select.focus();
 await read(turn,2,receipt,()=>select.selectOption('2'));
 check('在同一窗口换到第二条引用后，焦点留在选择器，单处命中隐藏前后切换',
  await focused(select)&&await select.inputValue()==='2'&&await prev.isHidden()&&await next.isHidden());
 check('短原文完整显示，先前的长文、标注和标题已清除',
  !(await dialog.textContent()).includes(tail)&&await mark.textContent()===receipt.content.text&&
  !(await dialog.textContent()).includes(manual.title));
 await field('info-tab').click();await info.waitFor();
 check('资料信息随引用同步变化，不残留上一条来源',
  (await info.innerText()).includes('仅本人')&&(await info.innerText()).includes(receipt.source_uri)&&!(await info.innerText()).includes(manual.source_uri));
 await field('text-tab').click();
 await read(turn,1,manual,()=>select.selectOption('1'));
 check('重新选中原先的引用时，回到切换前的出现位置和滚动高度',
  await positioned(2)&&Math.abs((await location()).top-saved.top)<2);
 await close(true);
 check('Esc 关闭时回到发起核对的按钮，原来源列表保持展开且地址不变',
  await focused(entry(1))&&await section.evaluate(el=>el.open)&&page.url()===originalUrl);
 await read(turn,2,receipt,()=>entry(2).click());
 check('从第二条入口直接打开其原文',await select.inputValue()==='2'&&await mark.textContent()===receipt.content.text);
 await close(false);
 check('点击关闭时焦点返回第二条来源',await focused(entry(2)));
 check('浏览、切换、刷新、定位全程仅读取，未修改运行、草稿或资料',writes.length===0&&!probes.length);

 // Withdraw the cited revision while it is open, as if via another tab.
 await read(turn,1,manual,()=>entry(1).press('Enter'));
 await next.click();await settle();
 await page.evaluate(ref=>api('/api/knowledge/assets/'+ref+'/withdraw',{}),manual.ref);
 await read(turn,1,manual,()=>field('refresh').press('Enter'),'withdrawn');
 const retired=async()=>/已撤回/.test(await field('state').innerText())&&/仅供核对/.test(await field('state').innerText());
 check('原版本撤回后重新核对，保留已读位置并明确标出撤回和历史用途',await retired()&&await positioned(2));
 check('相同引文不能推断唯一位置，界面说明资料中有多处匹配',/未指定位置/.test(await field('status').innerText()));
 await layout('text',1440,900,'dark','100%','citation-withdrawn');
 await field('locate').click();
 await text.evaluate(el=>{
  const box=el.getBoundingClientRect(),mark=el.querySelector('mark').getBoundingClientRect();
  el.scrollTop+=mark.top-box.top-parseFloat(getComputedStyle(el).lineHeight)*3;
 });
 await page.mouse.move(10,10);await settle();
 check('向前滚动查看章节上下文时，出现位置与全文保持一致',
  await positioned(2)&&(await count.textContent()).replace(/\s/g,'')==='2/3');
 await capture('citation-context');
 await close(true);
 await read(turn,1,manual,()=>entry(1).click(),'withdrawn');
 check('重新打开原回复时仍能核对已撤回的原版，默认从第一处阅读',
  await retired()&&await positioned(1)&&!await dialog.locator('img').count()&&!probes.length);
 await close(false);

 await sizes(1280,'light','100%',800);
 await visit(later);await expand();
 await read(later,1,revision,()=>entry(1).click());
 check('后续问答显示第二版的原文和发布状态，单条引用不显示选择器',
  /已发布/.test(await field('state').innerText())&&await select.isHidden()&&
  !(await dialog.textContent()).includes(tail)&&await next.isHidden()&&await prev.isHidden());
 await capture('citation-revision');
 await close(true);

 // Emulate the conversation-free detail layout of a standalone report.
 // The run, its report, all citation requests and responses stay untouched.
 const independent=url=>url.pathname==='/api/runs/'+turn.run_id;
 await page.route(independent,async route=>{
  const response=await route.fetch(),packet=await response.json();
  delete packet.conversation;
  await route.fulfill({response,json:packet});
 });
 await visit(turn);
 const reportTab=at('#tab-report');
 if(await reportTab.getAttribute('aria-selected')!=='true')await reportTab.click();
 const row=at('.answer-sources .evidence-card').first();
 await row.locator('summary').first().press('Enter');
 const fromReport=row.locator('[data-citation-source="1"]');
 await read(turn,1,manual,()=>fromReport.press('Enter'),'withdrawn');
 check('独立报告中的来源入口可核对同一运行的已撤回原文',await retired()&&await positioned(1));
 await close(true);
 check('关闭后焦点回到独立报告的原引用按钮',await focused(fromReport)&&await row.evaluate(el=>el.open));
 check('除模拟另一窗口撤回原资料外全程未写业务数据，原文不会触发外部加载',
  writes.length===1&&writes[0]==='/api/knowledge/assets/'+manual.ref+'/withdraw'&&!probes.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
