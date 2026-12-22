/* Follow two tasks from triage to a real Markdown export in a disposable workspace. */
'use strict';
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('inbox-marks',async({page,at,first,append,waitForCompletedTurn,fs,gate,active,
 check,settle,sizes,capture,geometry})=>{
 const box=name=>at('#reply-inbox-'+name),reader=name=>at('#inbox-reader-'+name);
 const button=(kind,id)=>at(`[data-inbox-${kind}="${id}"]`);
 const bookmark=id=>button('mark',id),pressed=async el=>(await el.getAttribute('aria-pressed'))==='true';
 const root='/api/reply-inbox',opener=at('#workbench-reply-inbox');
 const rows=()=>at('[data-inbox-run]').evaluateAll(els=>els.map(el=>el.dataset.inboxRun));
 const list=async ids=>{
  await page.waitForFunction(ids=>{
   const list=document.getElementById('reply-inbox-results');
   return list?.clientHeight&&list.getAttribute('aria-busy')==='false'&&
    JSON.stringify(Array.from(list.querySelectorAll('li'),n=>n.dataset.inboxRun))===JSON.stringify(ids);
  },ids);await settle();
 };
 const gesture=async(control,ids)=>{await control.press('Enter');await list(ids);};
 const choose=async(name,value,ids)=>{await box(name).selectOption(value,{force:true});await list(ids);};
 const layout=async(stage,width,height,theme,scale)=>{
  await sizes(width,theme,scale,height);
  const metrics=await at('dialog[open]').evaluate(d=>{
   const visible=n=>n.getClientRects().length,body=[...d.querySelectorAll('.dialog-body')].find(visible);
   const nodes=[d,body,...d.querySelectorAll('button,select,input,.inbox-mark-confirm')].filter(visible);
   const outside=nodes.some(el=>{
    if(el!==body&&body.contains(el))return false;
    const b=el.getBoundingClientRect();
    return b.left<-1||b.top<-1||b.bottom>innerHeight+1||b.right>innerWidth+1;
   });
   const obscured=nodes.filter(el=>el.matches('button,select,input')&&!body.contains(el)).some(el=>{
    const b=el.getBoundingClientRect();
    return !el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
   });
   const overflow=nodes.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName);
   return {outside,obscured,overflow,bodyHeight:body.clientHeight};
  });
  geometry.push({stage,width,height,scale,theme,...metrics});
  await capture(stage+'-'+width);
  const ok=!metrics.outside&&!metrics.obscured&&!metrics.overflow.length&&metrics.bodyHeight>=100;
  if(!ok)console.error(geometry.at(-1));
  check(stage+' · '+width+' × '+height+' '+theme+' '+scale+'，操作可达且正文不溢出',ok);
 };
 await fs.writeFile(gate,'open');
 const phrase='签收回执',draft='暂不提交的搜索词';
 for(let n=2;n<=9;n++){
  const questions=['列出回访对象','检查打包清单','整理供应商交付时间','汇总发货数量','复核仓库地址','检查到货日期','跟进异常件','确认签收回执已归档'];
  await append(questions[n-2]);await waitForCompletedTurn(n);
 }
 const {other,ids}=await page.evaluate(async first=>{
  const task='/api/tasks/'+first;
  await api(task+'/name',{name:'华东仓到货复核',revision:0});
  const {conversation}=await api(task),[agent]=(await api('/api/agents?view=catalog')).agents;
  const {run}=await api('/api/tasks',{goal:'安排客户回访与售后支持',agent_id:agent.id,agent_revision:agent.revision,
   request_id:crypto.randomUUID(),clear_draft:false});
  return {other:run.run_id,ids:conversation.turns.map(t=>t.run_id)};
 },first);
 await waitForFinishedTasks(page,[other]);
 await page.evaluate(async id=>{
  await api('/api/tasks/'+id+'/archive',{archived:true,revision:0});navigate('workbench');
 },other);
 await page.waitForFunction(()=>state.view==='workbench'&&!state.busy&&!state.selected);
 const all=[other,...ids.toReversed()],p1=all.slice(0,8),latest=ids.at(-1);
 const read=path=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
 const snapshot=()=>read(root+'?status=all');
 const before=await snapshot(),marks=[],acks=[],lists=[];
 page.on('request',req=>{
  const url=new URL(req.url());
  if(url.pathname===root+'/mark')marks.push(req.postDataJSON());
  if(url.pathname===root&&req.method()==='POST')acks.push(req.postDataJSON());
  if(url.pathname===root&&req.method()==='GET'&&url.searchParams.has('mark'))lists.push(Object.fromEntries(url.searchParams));
 });
 await sizes(1440,'light','100%',900);
 await gesture(opener,p1);
 check('默认所有标记状态可见，列表按钮逐轮标注名称和状态',
  lists[0].mark==='all'&&await at('[data-inbox-mark][aria-pressed=false]').count()===8&&
  (await bookmark(latest).getAttribute('aria-label')).includes('华东仓到货复核」第 9 轮'));
 await bookmark(other).press('Enter');await at('[data-inbox-mark][aria-pressed=true]').waitFor();await list(p1);
 check('归档任务可从列表加书签，焦点留在同一轮，所有待阅记录保持不变',
  await pressed(bookmark(other))&&await bookmark(other).evaluate(n=>n===document.activeElement)&&
  same(await snapshot(),before)&&marks.length===1&&!acks.length);
 await gesture(button('toggle',latest),all.filter(id=>id!==latest).slice(0,8));
 await choose('status','all',p1);
 await button('preview',latest).click();await reader('mark').waitFor();
 await reader('mark').press('Enter');await at('#inbox-reader-mark[aria-pressed=true]:enabled').waitFor();
 check('已阅版本与标记版本独立，全文标记不跳转，也不触发重复已阅',
  marks[1].revision===0&&marks[1].run_id===latest&&marks[1].number===9&&acks.length===1&&
  await pressed(reader('toggle'))&&await active()==='inbox-reader-mark'&&
  (await reader('body').innerText()).includes(phrase));
 await layout('reader',1440,900,'light','100%');
 await reader('mark').press('Enter');
 check('取消标记先说明原清单影响并聚焦保留，尚未写入',
  await active()==='inbox-reader-keep'&&(await reader('warning').innerText()).includes('清单')&&marks.length===2);
 await layout('confirm',1024,600,'dark','200%');
 await page.keyboard.press('Escape');await settle();
 check('Esc 仅收起提示，保留全文、焦点和标记',await active()==='inbox-reader-mark'&&await pressed(reader('mark'))&&marks.length===2);
 await page.keyboard.press('ArrowRight');await at('#inbox-reader-mark[aria-pressed=false]:enabled').waitFor();
 await page.keyboard.press('ArrowLeft');await at('#inbox-reader-mark[aria-pressed=true]:enabled').waitFor();
 check('左右切换重新核实目标轮次，已阅和书签均保留',await pressed(reader('toggle'))&&marks.length===2);
 await page.keyboard.press('Escape');await list(p1);
 await layout('inbox',1024,600,'dark','200%');
 await layout('inbox',1440,900,'light','100%');
 await box('undo').click();await box('undo').waitFor({state:'hidden'});await list(p1);
 const reverted=await snapshot(),now=(await read('/api/reply-library')).items;
 check('标记后撤销只恢复阅览状态，同步到跨任务标记库的两条书签顺序正确',
  reverted.unread_count===10&&!reverted.items.some(r=>r.read)&&
  same(now.map(r=>r.run_id),[latest,other])&&marks.length===2&&acks.length===2&&!acks[1].read);
 await choose('mark','marked',[other,latest]);
 await choose('visibility','archived',[other]);
 await choose('status','read',[]);
 check('标记、归档和已阅三种条件同时生效，空结果仍显示全局待阅数',
  (await box('progress').innerText()).includes('10 条待阅')&&(await box('results').innerText()).includes('没有匹配'));
 await choose('status','all',[other]);await choose('visibility','all',[other,latest]);
 await box('search').fill(phrase);await gesture(box('search'),[latest]);
 check('正文命中只显示已标记的指定回复并高亮原文',await box('results').locator('mark').innerText()===phrase);
 await box('search').fill(draft);
 await box('library').press('Enter');await at('[data-reply-open]').first().waitFor();
 const library=at('#reply-library-dialog'),collection=name=>at('#reply-collection-'+name);
 check('直接进入已标记回复，提供跨任务整理，未沿用未提交的查找词',
  await library.isVisible()&&await at('#reply-library-search').inputValue()===''&&
  await library.locator('[data-reply-open]').count()===2);
 await layout('library',1024,600,'dark','200%');
 await collection('start').click();await collection('page').click();await collection('review').click();
 await collection('preview').click();await collection('text').waitFor();
 const document=await collection('text').textContent();
 check('合并预览同时包含两项任务，未选回复与搜索草稿均未进入文档',
  document.includes(phrase)&&document.includes('客户回访与售后支持')&&!document.includes('异常件')&&!document.includes(draft));
 const [download]=await Promise.all([page.waitForEvent('download'),collection('download').click()]);
 check('以 Markdown 下载后逐字核对合并结果',download.suggestedFilename().endsWith('.md')&&
  (await fs.readFile(await download.path(),'utf8')).replace(/^\ufeff/,'')===document);
 await layout('export',1440,900,'light','100%');
 await library.locator('button[data-close]:visible').click();await list([latest]);
 check('退出整理恢复收件箱的筛选、查找草稿和入口焦点',
  await box('mark').inputValue()==='marked'&&await box('search').inputValue()===draft&&await active()==='reply-inbox-library');
 await gesture(box('reset'),p1);
 check('重置同时清空关键词和标记限制，并恢复默认待阅范围',
  await box('mark').inputValue()==='all'&&await box('status').inputValue()==='unread'&&!await box('search').inputValue());
 await choose('mark','unmarked',all.slice(2));
 await button('preview',ids[1]).click();await reader('mark').waitFor();
 await reader('mark').click();await at('#inbox-reader-mark[aria-pressed=true]:enabled').waitFor();
 await reader('next').click();await at('#inbox-reader-mark[aria-pressed=false]:enabled').waitFor();
 check('在未标记结果中加书签后，继续阅读仍沿用进入时的顺序', (await reader('detail').innerText()).startsWith('第 1 轮'));
 await reader('back').click();await list(all.slice(2).filter(id=>id!==ids[1]));
 await choose('mark','marked',[other,latest,ids[1]]);
 await button('open',ids[1]).click();
 await at('#task-reply-mark-2[aria-pressed=true]').waitFor();
 await page.goBack();await list([other,latest,ids[1]]);
 check('原对话同步第二轮标记，浏览器返回恢复筛选和定位',await box('mark').inputValue()==='marked'&&
  await button('open',ids[1]).evaluate(el=>el===document.activeElement));
 await bookmark(latest).click();await box('keep').click();
 check('列表选择保留不发送取消请求',await pressed(bookmark(latest))&&marks.length===3);
 await bookmark(latest).click();
 await layout('remove',1024,600,'dark','200%');
 await gesture(box('unmark'),[other,ids[1]]);
 check('确认后从已标记列表移除，其他任务和阅读版本保持原样',
  marks.length===4&&!marks.at(-1).marked&&marks.at(-1).revision===1&&same(await snapshot(),reverted));
 await button('preview',ids[1]).click();await reader('mark').click();await reader('unmark').click();
 await at('#inbox-reader-mark[aria-pressed=false]:enabled').waitFor();
 await reader('back').click();await list([other]);
 check('全文取消只更新当前回复，所有写请求不含正文、标题或筛选条件',
  marks.length===5&&marks.every(payload=>Object.keys(payload).sort().join(',')==='checkpoint_version,marked,number,revision,run_id,task_id')&&
  (await read('/api/reply-library')).items.length===1&&same(await snapshot(),reverted));
 await choose('mark','unmarked',ids.toReversed().slice(0,8));
 await gesture(box('next'),[first]);
 check('未标记结果跨页保留筛选和有效游标，末页只剩一条',lists.at(-1).mark==='unmarked'&&
  !!lists.at(-1).cursor&&same(await rows(),[first])&&await box('next').isDisabled());
 await choose('mark','marked',[other]);
 await box('library').click();await at('[data-reply-remove]').waitFor();
 let resume;
 const gateWrite=new Promise(resolve=>{resume=resolve;});
 const route='/api/tasks/'+other+'/reply-marks';
 await page.route('**'+route,async r=>{await gateWrite;await r.continue();},{times:1});
 const prior=lists.length;
 try{
  await Promise.all([page.waitForRequest('**'+route),at('[data-reply-remove]').click()]);
  await library.locator('button[data-close]:visible').click();
  await box('dialog').waitFor();await settle();
  check('标记库写入仍在路上时允许返回，不提前取旧列表',
   lists.length===prior&&!(await rows()).length&&(await box('progress').innerText()).includes('更新标记'));
 }finally{resume();}
 await list([]);
 check('跨入口的取消请求完成后再读取，已标记结果中没有旧条目',
  lists.length===prior+1&&lists.at(-1).mark==='marked'&&!(await read('/api/reply-library')).items.length);
 await choose('mark','unmarked',all.slice(0,8));
 await bookmark(other).click();await list(all.slice(1,9));
 await choose('mark','marked',[other]);
 await page.evaluate(async id=>api('/api/tasks/'+id+'/reply-marks',
  {number:1,run_id:id,marked:false,revision:3}),other);
 await button('preview',other).click();await at('#inbox-reader-mark[aria-pressed=false]:enabled').waitFor();
 await reader('back').click();await list([]);
 check('其他窗口取消标记后，刷新全文并返回时列表同步移除且不保留旧成功提示',
  (await box('notice').textContent()).includes('标记有变化')&&same(await snapshot(),reverted));
});
