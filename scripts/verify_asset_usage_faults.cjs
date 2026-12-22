/* Read-only recovery and history navigation. Local Chrome, isolated mock runs. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('asset-usage-faults',async({
 page,at,first,append,waitForCompletedTurn,gate,fs,settle,check,capture,sizes,geometry
})=>{
 const request='请按 RavenDock 标准核对 QC-0467 的到货单，标明需要补交的签收材料。批号 '+
  'TASK-SHIPMENT-7914-'.repeat(13)+'\n'+
  Array.from({length:12},(_,i)=>'第 '+(i+1)+' 箱，核对包装和温度。').join('\n')+'\n末尾验收标识';
 const query='QC-0467',draft='尚未查询的质检单 S-790';
 const {asset,other,workspace,target}=await page.evaluate(async()=>{
  const add=async(title,text)=>{
   const path='/api/knowledge/assets';
   const a=await api(path,{kind:'KNOWLEDGE',title,content:{text},visibility:'PROJECT',
    source_uri:'local:wh-receiving',source_version:'2026.12'});
   await api(path+'/'+a.ref+'/review',{});
   return api(path+'/'+a.ref+'/publish',{});
  };
  const other=await add('排班安排','SunsetShift 周三进行下一轮排班。');
  const asset=await add('收货质检要求','RavenDock 按批次收货，送货单必须有当班负责人签字。');
  const changed=await api('/api/workspaces',{name:'外地仓库',business:'仓储',scenario:'验收',description:'浏览器临时验证',revision:0});
  await loadWorkspaces();
  return {asset,other,workspace:state.workspaceId,target:changed.id};
 });
 await fs.writeFile(gate,'dispatch');
 await append(request);await waitForCompletedTurn(2);
 const second=await page.evaluate(async id=>(await api('/api/tasks/'+id)).conversation.turns[1].run_id,first);
 const enter=async()=>{
  await page.evaluate(()=>navigate('library'));
  await page.waitForFunction(()=>state.view==='library'&&state.connected&&!state.busy&&!!state.library);
  await settle();
 };
 const endpoint=ref=>'/api/knowledge/assets/'+encodeURIComponent(ref)+'/usage';
 const usageURL=url=>url.pathname===endpoint(asset.ref);
 const reads=[],writes=[],responses=[];
 page.context().on('request',req=>{
  const url=new URL(req.url());
  if(!['GET','HEAD'].includes(req.method()))writes.push(url.pathname);
  if(usageURL(url))reads.push({params:Object.fromEntries(url.searchParams),workspace:req.headers()['x-agent-workspace'],
    session:!!req.headers()['x-agent-token']});
 });
 page.on('response',res=>{if(usageURL(new URL(res.url())))responses.push(res.status());});
 const field=id=>at('#asset-usage-'+id),dialog=field('dialog'),list=field('list'),search=field('query'),
  visibility=field('visibility'),retry=field('retry'),error=field('error'),reload=field('refresh');
 const rows=list.locator('li[data-usage-run]');
 const selected=list.locator('li[data-usage-run="'+second+'"] a[data-usage-open]');
 const opener=ref=>at('[data-asset-usage="'+ref+'"]');
 const open=async(ref=asset.ref)=>{
  const button=opener(ref);
  await button.evaluate(e=>{const menu=e.closest('details');if(menu)menu.open=true;});
  await button.click();await dialog.waitFor();
 };
 const close=async()=>{
  await field('close').click();await dialog.waitFor({state:'hidden'});await settle();
 };
 const read=async action=>{
  const [response]=await Promise.all([page.waitForResponse(r=>usageURL(new URL(r.url()))),action()]);
  await response.finished();await settle();
  return response;
 };
 const restored=async()=>{
  await selected.waitFor();await error.waitFor({state:'hidden'});await settle();
 };
 const waiting=async()=>{await error.waitFor();await retry.waitFor();await settle();};
 const once=fn=>page.route(usageURL,fn,{times:1});
 const fail=status=>once(route=>route.fulfill({status,json:{error:'使用位置测试读取失败'}}));
 const hidden=async()=>page.evaluate(({request,second})=>{
  const current=document.querySelector('#asset-usage-dialog');
  return !current||![request,second].some(token=>current.outerHTML.includes(token));
 },{request,second});
 const clean=async()=>page.evaluate(tokens=>tokens.every(token=>![location.href,JSON.stringify([history.state,
  localStorage,sessionStorage])].some(source=>source.includes(token)||source.includes(encodeURIComponent(token)))),
  [request,query,draft,'末尾验收标识']);
 const hold=async()=>{
  const gate=Promise.withResolvers(),arrived=Promise.withResolvers(),finished=Promise.withResolvers();
  await once(async route=>{
   try{
    const response=await route.fetch();
    arrived.resolve();await gate.promise;
    await route.fulfill({response});finished.resolve();
   }catch(error){arrived.reject(error);finished.reject(error);}
  });
  await reload.click();
  await Promise.race([arrived.promise,new Promise((_,reject)=>{
   setTimeout(()=>reject(Error('No usage request')),10000).unref();
  })]);
  return async()=>{gate.resolve();await finished.promise;await settle();};
 };

 await enter();
 check('进入知识库不预读任务使用记录',reads.length===0);
 await fail(503);await read(()=>open());await waiting();
 check('首次读取故障可原位重试，不显示旧任务',await rows.count()===0&&await hidden()&&reads.length===1);
 const initial=reads[0];
 const response=await read(()=>retry.click());
 await restored();
 const real=await response.json();
 check('恢复后读取原来的版本且只查询本人当前空间',same(initial,reads.at(-1))&&reads.length===2&&
  real.asset.ref===asset.ref&&real.total===1&&await rows.count()===1&&real.items[0].run_id===second&&
  real.items[0].task_id===first&&real.items[0].number===2&&real.items[0].kinds.includes('context'));
 await search.fill(query);await read(()=>field('apply').click());await restored();
 await read(()=>visibility.selectOption('active'));await restored();
 await read(()=>at('[data-usage-kind="context"]').click());await restored();
 const applied=reads.at(-1);
 check('已执行的关键词、范围和使用类型同时进入只读请求',applied.params.q===query&&
  applied.params.kind==='context'&&applied.params.visibility==='active'&&applied.params.limit==='8');
 await search.fill(draft);
 await once(route=>route.abort('internetdisconnected'));await reload.click();await waiting();
 check('刷新断网保留原记录、已执行筛选和新输入，明确标注读取未完成',await selected.isVisible()&&
  await search.inputValue()===draft&&same(reads.at(-1),applied)&&/保留|上次|之前|原有|仍为/.test(await error.innerText()));
 await capture('usage-offline');
 await read(()=>retry.click());await restored();
 check('重试按已执行条件重新读取，不擅自提交待查文字',same(reads.at(-1),applied)&&
  await search.inputValue()===draft&&await rows.count()===1);
 await fail(503);await read(()=>field('apply').click());await waiting();
 check('变更关键词失败后清除旧结果，避免误认为旧结果符合新搜索',await rows.count()===0&&
  await hidden()&&reads.at(-1).params.q===draft&&await search.inputValue()===draft);
 const failed=reads.at(-1);
 await read(()=>retry.click());await field('empty').waitFor();
 check('重试新条件沿用原请求，无使用记录时显示空态',same(reads.at(-1),failed)&&await rows.count()===0);
 await read(()=>field('clear').click());await restored();
 check('重置后恢复完整清单',await search.inputValue()===''&&await visibility.inputValue()==='all'&&
  reads.at(-1).params.kind==='all'&&await clean());
 const late=await hold();
 await search.fill(query);await read(()=>visibility.selectOption('archived'));await field('empty').waitFor();
 await late();
 check('同一窗口里慢请求不会覆盖后选的归档范围和关键词',await rows.count()===0&&
  await field('empty').isVisible()&&await hidden()&&await visibility.inputValue()==='archived'&&
  reads.at(-1).params.visibility==='archived'&&reads.at(-1).params.q===query);
 await read(()=>field('clear').click());await restored();
 const detail=list.locator('li[data-usage-run="'+second+'"] details'),goal=detail.locator('.relation-goal');
 await sizes(1024,'dark','200%',600);await detail.locator('summary').click();await settle();
 await goal.focus();await goal.press('End');
 await page.waitForFunction(()=>{const el=document.querySelector('#asset-usage-list .relation-goal');
  return el.scrollTop>0&&el.scrollTop+el.clientHeight>=el.scrollHeight-1;});
 const bounds=await dialog.evaluate(el=>{
  const body=el.querySelector('#asset-usage-results'),footer=el.querySelector('footer');
  const nodes=[el,body,...el.querySelectorAll('.structured-dialog-form,form,header,footer,li,details,dl,.relation-goal')];
  const excess=Math.max(...nodes.map(node=>node.scrollWidth-node.clientWidth));
  return {width:innerWidth,height:innerHeight,scale:document.documentElement.style.fontSize,excess,
   top:el.getBoundingClientRect().top,bottom:footer.getBoundingClientRect().bottom,bodyHeight:body.clientHeight};
 });
 geometry.push(bounds);await capture('usage-expanded-large-text');
 check('1024 × 600 放大文字至 200% 后可用键盘读完长要求，无横向溢出且底部操作可见',
  bounds.top>=0&&bounds.bottom<=bounds.height&&bounds.excess<=1&&bounds.bodyHeight>=75&&
  (await goal.textContent()).endsWith('末尾验收标识'));
 await sizes(1024,'light','100%');

 // Only the page-boundary scenario pads the real list. The link used below
 // is the original second turn, opened against the actual server.
 const results=field('results'),next=field('next'),prev=field('prev');
 const paged=async route=>{
  const url=new URL(route.request().url()),n=Number(url.searchParams.get('page')||1);
  url.searchParams.set('page','1');
  const response=await route.fetch({url:url.href});
  const packet=await response.json(),entry=packet.items[0];
  const counts={...packet.counts};
  for(const key of Object.keys(counts))counts[key]=counts[key]*16;
  const items=Array.from({length:8},(_,index)=>{
   const offset=(2-n)*8+7-index;
   return offset?{...entry,number:entry.number+offset,run_id:'usage-test-turn-'+offset}:entry;
  });
  await route.fulfill({response,json:{...packet,counts,items,total:16,page:n,pages:2}});
 };
 await page.route(usageURL,paged);
 await search.fill(query);await read(()=>visibility.selectOption('active'));
 await read(()=>at('[data-usage-kind="context"]').click());await next.waitFor();
 check('跨页前按当前输入及范围重新读取',await rows.count()===8&&await next.isEnabled()&&
  reads.at(-1).params.q===query&&reads.at(-1).params.visibility==='active');
 await fail(503);await read(()=>next.click());await waiting();
 check('翻页失败保留当前八项，显示失败说明和重试入口',
  await rows.count()===8&&await selected.count()===0&&reads.at(-1).params.page==='2');
 await read(()=>retry.click());await restored();
 check('重试下一页后才切换列表和分页控件',await rows.count()===8&&reads.at(-1).params.page==='2'&&
  await prev.isEnabled()&&await next.isDisabled());
 await search.fill(draft);await settle();
 check('输入新词后未提交时禁用翻页',await prev.isDisabled()&&await next.isDisabled());
 const stage=reads.length;
 await read(()=>reload.click());await restored();
 check('刷新仍然读取第二页，搜索输入保留未提交的文字',reads.length===stage+1&&
  reads.at(-1).params.page==='2'&&reads.at(-1).params.q===query&&await search.inputValue()===draft);
 await detail.locator('summary').click();
 const inner=await goal.evaluate(e=>{e.scrollTop=120;return e.scrollTop;});
 await selected.evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
 await selected.focus();await settle();
 const position=await results.evaluate(el=>el.scrollTop),before=reads.at(-1),beforeVisit=reads.length;
 await selected.press('Enter');
 await page.waitForFunction(first=>!state.busy&&state.detail?.conversation?.id===first&&
  document.activeElement.id==='task-reply-body-2',first);
 check('打开真实对话的第二轮，地址与存储不含查找条件和原要求',
  new URL(page.url()).hash==='#/runs/'+first+'/turn/2/assistant'&&await dialog.isHidden()&&
  await hidden()&&await clean()&&(await at('#chat-turn-2 .task-user-content').textContent()).includes(query));
 await page.goBack();await dialog.waitFor();await restored();
 await page.waitForFunction(id=>document.activeElement.closest('[data-usage-run]')?.dataset.usageRun===id,second);
 check('浏览器返回后重新读取同一版、已执行条件和第二页，恢复未提交输入',
  reads.length===beforeVisit+1&&same(before,reads.at(-1))&&await search.inputValue()===draft&&
  await visibility.inputValue()==='active'&&await rows.count()===8&&await prev.isDisabled());
 check('返回后恢复原结果的焦点和滚动位置',
  await selected.evaluate(e=>e===document.activeElement)&&position>0&&
  Math.abs(position-await results.evaluate(el=>el.scrollTop))<3);
 check('返回后保留展开的使用依据和长要求阅读位置',await goal.isVisible()&&
  inner>0&&Math.abs(inner-await goal.evaluate(el=>el.scrollTop))<3);
 await page.unroute(usageURL,paged);
 await read(()=>field('clear').click());await restored();
 check('清除返回后的筛选会从实际第一页重新读取',await rows.count()===1&&
  await search.inputValue()===''&&await clean());
 const [tab]=await Promise.all([page.context().waitForEvent('page',{timeout:10000}),
  selected.click({modifiers:['ControlOrMeta']})]);
 try{
  await tab.bringToFront();
  await tab.locator('#chat-turn-2 .task-user-content').waitFor({timeout:10000});
  check('Ctrl 或 Command 单击原生打开新标签，当前资料和使用清单保持原位',
   new URL(tab.url()).hash==='#/runs/'+first+'/turn/2/assistant'&&
   (await tab.locator('#chat-turn-2 .task-user-content').textContent()).includes(query)&&
   await dialog.isVisible()&&await selected.isVisible()&&await clean());
 }finally{await tab.close();await page.bringToFront();}

 for(const code of [403,404]){
  await fail(code);await read(()=>reload.click());await waiting();
  check('收到 '+code+' 后清除旧任务和隐藏正文',await rows.count()===0&&await hidden()&&await clean());
  await read(()=>retry.click());await restored();
  check('恢复访问后重试 '+code+' 重新核对原版本',await selected.isVisible()&&await rows.count()===1);
 }
 const foreign='误送的其他资料正文 7PX0';
 const alien={...real.items[0],goal:foreign,title:foreign};
 for(const [reason,packet] of [
  ['资料不符',{asset:{...real.asset,ref:other.ref,id:other.id},items:[alien]}],
  ['版本不符',{asset:{...real.asset,version:real.asset.version+1},items:[alien]}],
  ['缺少运行编号',{items:[{...alien,run_id:null}]}]
 ]){
  await once(route=>route.fulfill({json:{...real,...packet}}));
  await read(()=>reload.click());await waiting();
  check('响应'+reason+'时不显示其他资料，也不保留旧任务',await rows.count()===0&&
   await hidden()&&!(await dialog.textContent()).includes(foreign));
  await read(()=>retry.click());await restored();
 }

 // The real local server rejects an outdated token before dispatch. Change
 // only the usage request, since an independent catalog poll can renew too.
 const expire=()=>once(route=>{
  const headers=route.request().headers();
  return headers['x-agent-token']?route.continue({headers:{...headers,'x-agent-token':'expired-for-fixture'}}):
   route.continue();
 });
 const identity=await page.evaluate(()=>state.meta.principal);
 const start=reads.length;
 await expire();await reload.click();
 await page.waitForFunction(()=>document.querySelector('#asset-usage-results').getAttribute('aria-busy')!=='true');
 await restored();
 check('同一账号令牌过期时只重新核对一次',reads.length===start+2&&responses.slice(-2).join(',')==='403,200');
 const prior=reads.length;
 await page.route(url=>url.pathname==='/api/session',async route=>{
  const response=await route.fetch(),packet=await response.json();
  await route.fulfill({response,json:{...packet,principal:'another-reader'}});
 },{times:1});
 await expire();await reload.click();await waiting();
 check('账号发生变化时不重试他人的读取，也不显示原任务',
  reads.length===prior+1&&responses.at(-1)===403&&await rows.count()===0&&await hidden()&&
  await page.evaluate(()=>state.meta.principal)===identity);
 await close();await open();await restored();
 const unblock=await hold();
 check('读取尚未完成时清单标明等待状态',await results.getAttribute('aria-busy')==='true');
 await close();
 check('等待期间关闭窗口释放任务内容',await hidden()&&await clean());
 await open(other.ref);await field('empty').waitFor();await unblock();
 check('原请求迟到不覆盖另一份资料的结果',await field('empty').isVisible()&&
  (await field('name').textContent()).includes(other.title)&&await hidden()&&await rows.count()===0);
 await close();await open();await restored();
 await search.fill(draft);
 await page.evaluate(id=>{void switchWorkspace(id);},target);
 await page.waitForFunction(id=>typeof state!=='undefined'&&state.connected&&!state.busy&&
  state.workspaceId===id&&state.view==='workbench',target);
 await enter();
 check('切换实际工作空间后清空使用记录、未提交查询和返回目标',
  await page.evaluate(tokens=>tokens.every(text=>!document.body.textContent.includes(text)),
   [request,query,draft,asset.title])&&await dialog.isHidden()&&await clean());
 check('使用记录始终只读，携带本次空间与页面令牌',
  reads.length>15&&reads.every(r=>r.workspace===workspace&&r.session)&&writes.length===0);
}).catch(error=>{console.error(error);process.exitCode=1;});
