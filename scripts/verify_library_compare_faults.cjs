/* Compare real versions in a disposable workspace. Faults target read-only history and session checks. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('library-compare-faults',async({page,at,check,settle,sizes,capture,active})=>{
 const lines=(start,count)=>Array.from({length:count},(_,i)=>
    '第 '+(i+start)+' 批次　核对分拨单、托盘数量和收货地址，签收单交由当天负责人复核。').join('\n');
 const prefix=lines(1,108)+'\n验收人员：',middle='\n'+lines(109,150)+'\n核对异常',tail='记录。\n'+lines(259,92)+'\n处理顺序：';
 const oldText=prefix+'👩🏽‍🔧'+middle+tail+'先扫描，后登记。';
 const newText=prefix+'🧑🏻‍🔧'+middle+'  '+tail+'先扫描，再复核，后登记。';
 const firstText='早期草案，仅用于校验基准切换。';
 const rewrites=['备货前核对单号。\n'+'甲'.repeat(19000)+'\n核实后签字。',
  '备货前核对单号。\n'+'乙'.repeat(19000)+'\n核实后签字。'];
 const {refs,other,workspace,target}=await page.evaluate(async({examples,rewrites})=>{
  const create=async(title,texts)=>{
   const refs=[];let previous;
   for(const text of texts){
    const next=await api('/api/knowledge/assets',{title,kind:'KNOWLEDGE',visibility:'PRIVATE',
     content:{text},source_uri:'local:logistics',source_version:String(refs.length+1),
     ...(previous?{id:previous.id,supersedes:previous.ref}:{})});
    refs.push(next.ref);previous=next;
   }
   return refs;
  };
  const refs=await create('入库与签收安排',examples),other=await create('批次验收记录',rewrites);
  const target=await api('/api/workspaces',{name:'其他配送中心',business:'仓储',scenario:'收货验收',description:'临时空间',revision:0});
  await loadWorkspaces();
  return {refs,other,workspace:state.workspaceId,target:target.id};
 },{examples:[firstText,oldText,newText],rewrites});
 const enterLibrary=async()=>{
  await page.evaluate(()=>navigate('library'));
  await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library&&!currentLibraryRead()?.pending);
  await settle();
 };
 await enterLibrary();
 const writes=[],reads=[],statuses=[];
 const historyPath='/api/knowledge/assets/'+encodeURIComponent(refs[2])+'/history';
 page.on('request',req=>{
  const path=new URL(req.url()).pathname;
  if(!['GET','HEAD'].includes(req.method()))writes.push(path);
  if(path===historyPath)reads.push(req.headers()['x-agent-workspace']);
 });
 page.on('response',res=>{if(new URL(res.url()).pathname===historyPath)statuses.push(res.status());});
 const record=id=>at('#library-record-'+id),compare=id=>at('#library-compare-'+id);
 const dialog=record('dialog'),reload=record('refresh'),notice=record('notice'),panel=record('compare');
 const base=compare('base'),selected=record('select'),position=compare('position');
 const left=compare('before'),right=compare('after'),next=compare('next'),prev=compare('prev');
 const ready=async()=>{await page.waitForFunction(()=>libraryInspection?.dialog.open&&!libraryInspection.busy);await settle();};
 const open=async(ref=refs[2])=>{
  const button=at('[data-asset-compare="'+ref+'"]');
  await button.evaluate(el=>{const menu=el.closest('details');if(menu)menu.open=true;});
  await button.click();await ready();
 };
 const close=async()=>{
  await record('close').click();await page.waitForFunction(()=>!libraryInspection);await settle();
 };
 const refresh=async()=>{await reload.click();await ready();};
 const choose=async(field,ref)=>{await field.selectOption(ref,{force:true});await settle();};
 const step=async button=>{await button.click();await settle();};
 const once=handler=>page.route(url=>url.pathname===historyPath,handler,{times:1});
 const fail=status=>once(route=>route.fulfill({status,json:{error:'记录暂时不可读'}}));
 const omit=(...missing)=>once(async route=>{
  const response=await route.fetch(),json=await response.json();
  json.versions=json.versions.filter(item=>!missing.includes(item.version));
  json.events=json.events.filter(item=>!missing.includes(item.version));
  await route.fulfill({response,json});
 });
 const hold=async()=>{
  const gate=Promise.withResolvers(),arrived=Promise.withResolvers(),finished=Promise.withResolvers();
  await once(async route=>{
   try{
    const response=await route.fetch();
    arrived.resolve();await gate.promise;await route.fulfill({response});finished.resolve();
   }catch(error){arrived.reject(error);finished.reject(error);}
  });
  await reload.click();
  await Promise.race([arrived.promise,new Promise((_,reject)=>{
   setTimeout(()=>reject(Error('History read did not arrive')),10000).unref();
  })]);
  return async()=>{gate.resolve();await finished.promise;await settle();};
 };
 const pair=async(a,b)=>await panel.isVisible()&&await left.textContent()===a&&await right.textContent()===b;
 const marked=async(a,b)=>panel.locator('.message-history-text mark.active').evaluateAll((marks,values)=>
  marks.length===2&&marks.every((mark,i)=>{
   const frame=mark.parentElement.getBoundingClientRect(),box=mark.getClientRects()[0];
   return mark.textContent===values[i]&&box&&box.top>=frame.top-1&&box.top<frame.bottom-5&&box.width>0;
  }),[a,b]);
 const absent=async(...texts)=>page.evaluate(texts=>{
  const content=document.getElementById('library-record-dialog')?.textContent||'';
  const saved=JSON.stringify([libraryInspection?.data,Array.from(libraryInspection?.positions?.values()||[])]);
  return texts.every(text=>!content.includes(text)&&!saved.includes(text));
 },texts);
 const noBody=async()=>await panel.isHidden()&&await record('reading').isHidden()&&
  await absent(firstText,'👩🏽‍🔧','🧑🏻‍🔧','再复核，');
 await sizes(1280,'light','100%',800);await open();
 check('长文对比呈现两版完整正文并定位首处组合表情',await pair(oldText,newText)&&
  await marked('👩🏽‍🔧','🧑🏻‍🔧')&&await left.evaluate(e=>e.scrollTop>0));
 await step(next);
 check('插入的两个空格可见，标记不改写正文',await marked('','  ')&&await pair(oldText,newText)&&
  await right.locator('mark.active').evaluate(e=>getComputedStyle(e,'::before').content.includes('␣')));
 await step(next);
 check('前往文末的新增短语，基准侧也定位到同一段落',await marked('','再复核，')&&
  (await position.innerText()).includes('新增'));
 await step(prev);await sizes(1024,'dark','200%');
 check('缩放后两栏都保留当前改动',await marked('','  '));
 await sizes(1280,'light','100%',800);
 const snapshot=()=>page.evaluate(()=>{
  const left=document.getElementById('library-compare-before'),right=document.getElementById('library-compare-after');
  const selection=document.getSelection();
  return {left:left.scrollTop,right:right.scrollTop,anchor:selection.anchorOffset,focus:selection.focusOffset,
   text:selection.toString(),inRight:right.contains(selection.anchorNode)&&right.contains(selection.focusNode)};
 });
 // Select backwards while both panes have distinct manual scroll positions.
 await left.evaluate(e=>e.scrollTop=500);
 await right.evaluate(e=>{
  e.focus();e.scrollTop=220;
  const text=e.firstChild;
  document.getSelection().setBaseAndExtent(text,330,text,310);
 });
 await settle();
 const reading=await snapshot(),retained=async()=>{
  const current=await snapshot();
  if(JSON.stringify(current)===JSON.stringify(reading))return true;
  console.error('Reading position changed', {reading,current});return false;
 };
 check('两栏可独立滚动并保留反向选区',reading.left>reading.right&&reading.right>0&&reading.text.length===20&&
  reading.inRight&&reading.anchor>reading.focus);
 await reload.press('Enter');await ready();
 check('键盘重读时保留两栏滚动和反向选区',await retained()&&await active()==='library-record-refresh');
 await right.focus();
 await once(route=>route.abort('internetdisconnected'));await refresh();
 check('鼠标重读断网时保留两栏阅读位置、反向选区和当前版本组合',await retained()&&await pair(oldText,newText)&&
  await base.inputValue()===refs[1]&&await selected.inputValue()===refs[2]&&await notice.isVisible()&&
  /上次读取.*连接/.test(await notice.innerText()));
 await capture('comparison-offline');
 await refresh();
 check('重试成功后撤去旧提示，仍可从选区和原改动继续阅读',await retained()&&await notice.isHidden()&&
  await right.locator('mark.active').textContent()==='  ');
 await page.evaluate(()=>document.getSelection().removeAllRanges());
 await fail(503);await refresh();
 check('服务繁忙仍标明正在查看旧记录，可原位重试',await pair(oldText,newText)&&
  (await notice.innerText()).includes('记录暂时不可读')&&(await reload.innerText()).includes('重试'));
 await refresh();await step(next);
 check('恢复后能从原位置前往下一处',await marked('','再复核，')&&await notice.isHidden());

 const count=reads.length,release=await hold();
 await reload.press('Enter');await settle();
 check('慢读取中阻止重复刷新并保留键盘入口',await reload.getAttribute('aria-busy')==='true'&&
  reads.length===count+1&&await active()==='library-record-refresh');
 await choose(base,refs[0]);await left.focus();await release();await ready();
 check('刷新完成不覆盖后来选择的基准和阅读焦点',await base.inputValue()===refs[0]&&await pair(firstText,newText)&&
  await active()==='library-compare-before');
 await omit(1);await refresh();
 check('基准版本不再可读时清除旧文本，等待主动选择',await base.inputValue()===''&&
  await absent(firstText)&&(await position.innerText()).includes('基准版本已不可用')&&
  await selected.inputValue()===refs[2]);
 await capture('comparison-base-removed');
 await choose(base,refs[1]);
 check('另选可用基准后恢复高亮',await pair(oldText,newText)&&await marked('👩🏽‍🔧','🧑🏻‍🔧'));
 await omit(1,2);await refresh();
 check('只剩目标一版时返回正文，隐藏对比入口并说明原因',await panel.isHidden()&&
  await record('tab-compare').isHidden()&&await record('reading').isVisible()&&
  await record('reading').textContent()===newText&&await notice.isVisible()&&await absent(firstText,'👩🏽‍🔧'));
 await close();await open();
 await choose(selected,refs[1]);await choose(base,refs[0]);
 await step(record('tab-content'));await choose(selected,refs[2]);
 await omit(2);await refresh();
 check('在正文中重新读取后清除失效版本的隐藏对比及阅读记录',
  await absent('👩🏽‍🔧')&&await record('reading').textContent()===newText);
 await close();await open();
 await choose(selected,refs[1]);await omit(2);await refresh();
 check('已选目标不再可读时移除原文、对比和隐藏记录',await noBody()&&await notice.isVisible());
 await close();
 for(const status of [403,404]){
  await open();await compare('meta').click();await fail(status);await refresh();
  check('读取返回 '+status+' 时移除旧版本信息与正文',await noBody()&&await notice.isVisible()&&
   !await compare('fields').isVisible());
  await refresh();
  check('恢复访问后可以重新读取该资料 '+status,await notice.isHidden()&&await selected.inputValue()===refs[2]&&
   (await dialog.textContent()).includes('再复核，'));
  await close();
 }

 // The server rejects a stale session before reading history. A change of
 // identity during session renewal must not expose the new user's records.
 // Expire this specific read. The library catalog can also renew its
 // session in the background, independently of the foreground dialog.
 const expire=()=>once(route=>{
  const headers=route.request().headers();
  if(!headers['x-agent-token'])return route.continue();
  return route.continue({headers:{...headers,'x-agent-token':'expired-fixture-only'}});
 });
 await open();await expire();
 const sameUser=reads.length;
 await refresh();
 check('同一账号的会话失效后重新核对一次，保留原对比',
  reads.length===sameUser+2&&statuses.slice(-2).join(',')==='403,200'&&await pair(oldText,newText)&&await notice.isHidden());
 const previousUser=await page.evaluate(()=>state.meta.principal);
 await page.route(url=>url.pathname==='/api/session',async route=>{
  const response=await route.fetch(),session=await response.json();
  await route.fulfill({response,json:{...session,principal:'different-reader'}});
 },{times:1});
 await expire();const changedUser=reads.length;
 await refresh();
 check('身份变更后停止重读，清除原对比和隐藏记录，不采用他人会话',
  reads.length===changedUser+1&&statuses.at(-1)===403&&await noBody()&&await notice.isVisible()&&
  await page.evaluate(()=>state.meta.principal)===previousUser);
 await close();

 await open();const late=await hold();await close();
 check('关闭时清除版本正文和隐藏记录',await noBody());
 await open(other[1]);await late();await ready();
 check('迟到响应没有覆盖后来打开的另一份资料',await selected.inputValue()===other[1]&&
  await pair(...rewrites)&&await absent(firstText,'👩🏽‍🔧','🧑🏻‍🔧'));
 check('大段改写明确说明按段标记，并保留完整公共前后文',/整段|改动较多/.test(await position.innerText())&&
  await left.locator('mark.active').textContent()==='甲'.repeat(19000)&&
  await right.locator('mark.active').textContent()==='乙'.repeat(19000));
 await close();await open();
 await page.evaluate(id=>{void switchWorkspace(id);},target);
 await page.waitForFunction(id=>typeof state!=='undefined'&&state.connected&&!state.busy&&
  state.workspaceId===id&&state.view==='workbench',target);
 await enterLibrary();
 check('实际切换工作空间后目录、地址与浏览器存储不含旧对比正文',
  await page.evaluate(tokens=>tokens.every(text=>![document.body.textContent,location.href,
   JSON.stringify([sessionStorage,localStorage,history.state])].some(value=>value.includes(text))),
   [firstText,'入库与签收安排','👩🏽‍🔧','🧑🏻‍🔧','再复核，'])&&await dialog.isHidden());
 check('版本对比只读取原空间，不发送写入请求',reads.length>10&&reads.every(w=>w===workspace)&&writes.length===0);
}).catch(error=>{console.error(error);process.exitCode=1;});
