/* Verify the read-only citation dialog with real mock evidence and isolated response faults. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('citation-source-faults',async({page,at,check,capture,geometry,sizes,settle})=>{
 const documents=['签收','退货'].map((section,i)=>({
  id:'pallet-manual-'+i,title:i===1?'　':'托盘交接手册 · '+section+'流程',kind:'KNOWLEDGE',visibility:'PROJECT',
  source_uri:'local:receiving-procedure/'+section,source_version:'2026-12-'+(i+12),
  content:{text:'PalletHandover '+section+'流程\n'+Array.from({length:74},(_,n)=>
   '第 '+(n+1)+' 批需要逐箱核对外包装、件数、温度和封签，记录'+section+'单号和经办人。').join('\n')+
   '\n'+section+'清单末页 · 数据校验编号 L09-'+i}
 }));
 const {run,version,workspace,other,assets,quotes}=await page.evaluate(async docs=>{
  const path='/api/knowledge/assets',assets=[];
  for(const doc of docs){
   const draft=await api(path,doc);
   await api(path+'/'+draft.ref+'/review',{});
   assets.push(await api(path+'/'+draft.ref+'/publish',{}));
  }
  const other=await api('/api/workspaces',{name:'仓储培训',business:'入库',scenario:'复核',description:'测试',revision:0});
  await loadWorkspaces();
  const {run}=await api('/api/runs',{domain_pack_ref:'knowledge-answer@1.0.0',runtime:'mock',goal:'PalletHandover',start:true});
  const deadline=Date.now()+30000;
  while(Date.now()<deadline){
   const d=await api('/api/runs/'+run.run_id);
   if(d.run.status==='SUCCEEDED'&&!d.job?.active&&!d.conversation?.active){
    return {run:run.run_id,version:d.run.version,workspace:state.workspaceId,other:other.id,assets,
     quotes:d.run.report.citations};
   }
   if(!['CREATED','RUNNING','SUCCEEDED'].includes(d.run.status))throw Error('任务未完成 '+d.run.status);
   await new Promise(resolve=>setTimeout(resolve,80));
  }
  throw Error('模拟问答未能按时完成');
 },documents);
 const indexOf=doc=>quotes.findIndex(q=>q.asset_ref===doc.ref)+1;
 const [a,b]=assets,[first,second]=[indexOf(a),indexOf(b)];
 check('本机模拟问答实际生成两份独立来源，每份引文都能在原资料中核对',
  first>0&&second>0&&first!==second&&quotes.length===2&&assets.every(doc=>{
   const q=quotes[indexOf(doc)-1];return q.content_hash===doc.content_hash&&q.quote&&doc.content.text.startsWith(q.quote);
  }));
 const endpoint=url=>url.pathname==='/api/runs/'+run+'/citation-source';
 const field=key=>at('#citation-source-'+key);
 const dialog=field('dialog'),body=field('text'),error=field('error'),refresh=field('refresh'),select=field('select');
 const button=index=>at('.chat-citations [data-citation-run="'+run+'"][data-citation-source="'+index+'"]');
 const reads=[],responses=[],writes=[];
 page.on('request',request=>{
  const url=new URL(request.url());
  if(!['GET','HEAD'].includes(request.method()))writes.push(url.pathname);
  if(endpoint(url))reads.push({query:Object.fromEntries(url.searchParams),workspace:request.headers()['x-agent-workspace'],
   token:!!request.headers()['x-agent-token']});
 });
 page.on('response',res=>{if(endpoint(new URL(res.url())))responses.push(res.status());});
 const enter=async()=>{
  await page.evaluate(run=>navigate('runs',run),run);
  await page.waitForFunction(run=>state.detail?.conversation?.id===run&&!state.busy,run);
  await settle();
  const menu=at('.chat-citations').first();
  if(!await menu.evaluate(e=>e.open))await menu.locator('summary').click();
  await settle();
 };
 const open=async(index=first)=>{await button(index).click();await dialog.waitFor();};
 const close=async()=>{await field('close').click();await dialog.waitFor({state:'hidden'});await settle();};
 const read=async action=>{
  const [response]=await Promise.all([page.waitForResponse(res=>endpoint(new URL(res.url()))),action()]);
  await response.finished();await settle();
  return response;
 };
 const ready=async(doc=a)=>{
  await error.waitFor({state:'hidden'});await body.waitFor();
  await page.waitForFunction(expected=>document.querySelector('#citation-source-text')?.textContent===expected,doc.content.text);
  await settle();
 };
 const retry=async(doc=a)=>{
  await read(()=>refresh.click());await ready(doc);
 };
 const failed=async()=>{await error.waitFor();await refresh.waitFor();await settle();};
 const once=fn=>page.route(endpoint,fn,{times:1});
 const fail=status=>once(route=>route.fulfill({status,json:{error:'核对原文暂时不可用'}}));
 const pick=index=>select.selectOption(String(index));
 const hold=async action=>{
  const gate=Promise.withResolvers(),arrived=Promise.withResolvers(),done=Promise.withResolvers();
  await once(async route=>{
   try{
    const response=await route.fetch();
    arrived.resolve();await gate.promise;
    await route.fulfill({response});done.resolve();
   }catch(error){arrived.reject(error);done.reject(error);}
  });
  await action();
  await Promise.race([arrived.promise,new Promise((_,reject)=>{
   setTimeout(()=>reject(Error('未收到核对原文的读取请求')),10000).unref();
  })]);
  return async()=>{gate.resolve();await done.promise;await settle();};
 };
 const foreign='出错响应中的无关原文 WMS-9871';
 const hidden=async(doc=a)=>page.evaluate(tokens=>{
  const ui=document.querySelector('#citation-source-dialog');
  return !ui||!tokens.some(value=>ui.outerHTML.includes(value));
 },[doc.content.text.slice(-18),doc.source_uri,doc.source_version,foreign]);
 const clean=async()=>page.evaluate(tokens=>{
  const data=JSON.stringify([history.state,location.href,sessionStorage,localStorage]);
  return tokens.every(value=>!data.includes(value)&&!data.includes(encodeURIComponent(value)));
 },[a.content.text.slice(-18),b.content.text.slice(-18),a.source_uri,b.source_uri,foreign]);

 await enter();
 check('展开回复引用时尚未请求核对原文接口',reads.length===0&&await button(first).isVisible());
 await fail(503);await read(()=>open());await failed();
 check('首次读取失败可重试，窗口内没有残留正文',reads.length===1&&await hidden()&&await refresh.isEnabled());
 const original=reads[0],recovered=await read(()=>refresh.click());await ready();
 const real=await recovered.json();
 check('真实重试按运行版本和引用序号核对原文，接口没有在地址中携带引文或标题',
  reads.length===2&&same(reads[1],original)&&same(original.query,{index:String(first),checkpoint_version:String(version)})&&
  real.run_id===run&&real.asset_ref===a.ref&&real.index===first&&real.checkpoint_version===version&&
  real.quote===quotes[first-1].quote&&real.text===a.content.text&&await clean());
 await sizes(1024,'dark','200%',600);
 await body.focus();await body.press('End');
 await page.waitForFunction(()=>{const el=document.querySelector('#citation-source-text');
  return el.scrollTop>0&&el.scrollTop+el.clientHeight>=el.scrollHeight-1;});
 const bounds=await dialog.evaluate(el=>{
  const body=el.querySelector('#citation-source-text'),footer=el.querySelector('footer');
  const nodes=[el,body,...el.querySelectorAll('header,footer,form,button,select')].filter(n=>n.getClientRects().length);
  const excess=Math.max(...nodes.map(n=>n.scrollWidth-n.clientWidth));
  return {width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme,
   scale:document.documentElement.style.fontSize,excess,inside:el.getBoundingClientRect().top>=0&&
   (footer||el).getBoundingClientRect().bottom<=innerHeight,overflow:excess>1,bodyHeight:body.clientHeight};
 });
 geometry.push(bounds);await capture('source-reading-large');
 check('1024 × 600 双倍字号下可用键盘读到资料末尾，操作区可见且无需横向滚动',
  bounds.inside&&!bounds.overflow&&bounds.bodyHeight>=70&&await body.evaluate(el=>el===document.activeElement));
 const readsBefore=reads.length;
 const finish=await hold(()=>refresh.click());
 await refresh.focus();await page.keyboard.press('Enter');await settle();
 check('核对中显示忙碌状态，连续按回车不会加发请求',await refresh.getAttribute('aria-busy')==='true'&&
  reads.length===readsBefore+1);
 await body.focus();
 const reading=async prepare=>body.evaluate((el,prepare)=>{
  const selection=document.getSelection();
  if(prepare){
   const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let current,tail;
   while((current=walker.nextNode()))if(current.length>=30)tail=current;
   selection.setBaseAndExtent(tail,tail.length-2,tail,tail.length-26);
   el.scrollTop=el.scrollHeight;
  }
  return {top:el.scrollTop,text:String(selection),anchor:selection.anchorOffset,focus:selection.focusOffset,
   focused:document.activeElement===el};
 },prepare);
 const before=await reading(true);await finish();
 check('重新读取期间仍能阅读，完成后保持原文焦点、反向选区和滚动位置',
  before.text&&before.anchor>before.focus&&before.focused&&before.top>0&&same(before,await reading(false)));
 await once(route=>route.abort('internetdisconnected'));await refresh.click();await failed();
 check('刷新断网保留本条原文并明确告知尚未重读',await body.textContent()===a.content.text&&
  /保留|上次|之前|原有|仍为/.test(await error.innerText()));
 await capture('source-disconnected');await sizes(1280,'light','100%',800);await retry();
 check('断网后可使用原运行版本重试，本次查找不创建写入',same(reads.at(-1),original)&&writes.length===0&&await clean());
 for(const code of [408,429,503]){
  await fail(code);await read(()=>refresh.click());await failed();
  check('刷新暂时受阻 '+code+' 时注明并保留已核对的原文',await body.textContent()===a.content.text&&
   /保留|上次|之前|原有|仍为/.test(await error.innerText()));
  await retry();
 }

 await fail(503);await read(()=>pick(second));await failed();
 check('换一条引用后读取失败不沿用前一份原文',await hidden(a)&&await hidden(b)&&
  reads.at(-1).query.index===String(second));
 await retry(b);
 check('旧资料标题全为空白时，改用版本编号标识原文和资料信息',
  !b.title.trim()&&await field('name').textContent()===b.ref&&
  await field('info').locator('dd').first().textContent()===b.ref);
 check('重试仍核对新选引用并展示对应原文',await hidden(a)&&await select.inputValue()===String(second));
 const stale=await hold(()=>refresh.click());
 await read(()=>pick(first));await ready();await stale();
 check('同一窗口里较慢的第二份资料不会覆盖后选的第一份资料',await hidden(b)&&
  await body.textContent()===a.content.text&&await select.inputValue()===String(first));
 await field('info-tab').click();await field('info').waitFor();
 check('切到资料信息能确认核对中的来源和版本',await field('info').evaluate((e,source)=>
  e.textContent.includes(source.source_uri)&&e.textContent.includes(source.source_version),a));
 await fail(403);await read(()=>refresh.click());await failed();
 check('阅读资料信息时权限失效，隐藏的正文和已显示的来源一起清除',await hidden()&&await clean());
 await close();await open();await ready();
 for(const code of [401,403,404,409,410]){
  await fail(code);await read(()=>refresh.click());await failed();
  check('服务返回 '+code+' 后清空旧原文和隐藏的来源信息',await hidden()&&await clean());
  await retry();
  check('恢复 '+code+' 后可按同一引用重新核对',same(reads.at(-1),original)&&
   await body.textContent()===a.content.text);
 }
 // Change just one property at a time so the body equality check cannot
 // mask missing validation of the run, citation, evidence or version.
 for(const [caseName,changed] of [
  ['运行编号',{run_id:'run-stale'}],
  ['执行版本',{checkpoint_version:version+1}],
  ['引文序号',{index:second}],
  ['引文总数',{total:real.total+1}],
  ['资料版本',{asset_ref:b.ref}],
  ['资料摘要',{content_hash:b.content_hash}],
  ['证据编号',{evidence_ref:'evidence-unknown'}],
  ['引用内容',{quote:real.quote.slice(0,20)}],
  ['资料状态',{status:'WITHDRAWN'}],
  ['缺失标题',{title:''}],
  ['无效标题',{title:null}],
  ['可见范围',{visibility:'invalid'}],
  ['使用限制',{limitations:[null]}],
  ['有效时间',{effective_until:real.effective_at}],
  ['同版正文被替换',{text:real.text+foreign}],
  ['缺少对应原文',{text:foreign}],
 ]){
  await once(route=>route.fulfill({json:{...real,...changed}}));
  await read(()=>refresh.click());await failed();
  check('拒收核对不符的响应并清空前次记录 · '+caseName,await hidden()&&await hidden(b)&&await clean());
  await retry();
 }
 await once(route=>route.fulfill({contentType:'application/json',body:'{"text":"'+foreign}));
 await read(()=>refresh.click());await failed();
 check('无法解析的响应不会在错误提示中回显正文或沿用旧记录',await hidden()&&await clean());
 await retry();

 // Expire only this read. Polling and unrelated browser traffic use the valid token.
 const expire=()=>once(route=>route.continue({headers:{...route.request().headers(),'x-agent-token':'expired-for-fixture'}}));
 const identity=await page.evaluate(()=>({principal:state.meta.principal,tenant:state.meta.tenant}));
 const prior=reads.length;
 await expire();
 await Promise.all([page.waitForResponse(r=>endpoint(new URL(r.url()))&&r.status()===200),refresh.click()]);
 await ready();
 check('令牌失效后同一身份仅自动重试一次，两次都核对同一条引用',
  reads.length===prior+2&&responses.slice(-2).join(',')==='403,200'&&same(reads.at(-1),original));
 for(const field of ['principal','tenant']){
  const baseline=reads.length;
  await page.route(url=>url.pathname==='/api/session',async route=>{
   const response=await route.fetch(),packet=await response.json();
   await route.fulfill({response,json:{...packet,[field]:'unrelated-reader'}});
  },{times:1});
  await expire();await refresh.click();await failed();
  check((field==='tenant'?'服务环境':'账号')+'变化不重试，也不保留旧资料',
   reads.length===baseline+1&&responses.at(-1)===403&&await hidden()&&
   await page.evaluate(field=>state.meta[field],field)===identity[field]);
  await close();await open();await ready();
 }

 const late=await hold(()=>refresh.click());
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
 check('等待期间按 Esc 关闭后释放窗口内容并恢复焦点',await hidden()&&
  await button(first).evaluate(e=>e===document.activeElement));
 await open(second);await ready(b);await late();
 check('旧窗口请求迟到时保持新窗口的来源和内容',await hidden(a)&&
  await body.textContent()===b.content.text&&await select.inputValue()===String(second));
 const delayed=await hold(()=>refresh.click());
 await page.evaluate(()=>navigate('workbench'));
 await page.waitForFunction(()=>state.view==='workbench'&&!state.busy);
 await delayed();
 check('离开对话时关闭核对窗口，迟到的读取不会重新显示资料',
  await dialog.isHidden()&&await hidden(b)&&await clean());
 await enter();await open();await ready();
 await page.evaluate(id=>{void switchWorkspace(id);},other);
 await page.waitForFunction(id=>typeof state!=='undefined'&&state.connected&&!state.busy&&
  state.workspaceId===id&&state.view==='workbench',other);
 check('实际切换工作空间后不保留核对窗口和原资料',await dialog.isHidden()&&await hidden()&&
  !((await at('body').textContent()).includes(a.title))&&await clean());
 check('所有原文查询均携带页面令牌和原工作空间，未触发写请求',
  reads.length>20&&reads.every(item=>item.token&&item.workspace===workspace)&&writes.length===0);
}).catch(error=>{console.error(error);process.exitCode=1;});
