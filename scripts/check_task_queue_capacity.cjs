/* Exercise a long queue and an out-of-date review in two real tabs. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-queue-capacity',async({
  page,at,editor,first,endpoint,check,refreshChat,sizes,capture,geometry,gate,fs,settle,active
})=>{
  const count=18,last=count+1,route='/api/tasks/'+first+'/queue';
  const ui=name=>at('#task-queue-'+name),preview=ui('text'),toggle=ui('toggle');
  const read=tab=>tab.evaluate(route=>api(route,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),route);
  const selected=()=>at('#task-queue-list button[aria-pressed=true]').getAttribute('data-queue-number');
  const displayed=()=>at('#task-queue-list button').evaluateAll(rows=>rows.map(el=>Number(el.dataset.queueNumber)));
  const writes=[],errors=[];
  await sizes(1024,'dark','200%',600);
  await ui('open').click();await toggle.click();await ui('dialog').waitFor({state:'hidden'});
  await fs.writeFile(gate,'open');
  const paused=await read(page);
  check('先暂停空队列，再开放正常调度',paused.paused&&paused.queued.length===0);
  const contents=await page.evaluate(async({count,revision,endpoint})=>{
    const texts=[];
    for(let i=1;i<=count;i++){
      const prefix='第 '+i+' 批 · 核对仓库与交付日期\n',suffix='\n验收清单 #'+i+' 结束';
      const text=prefix+(i===count?'📦':'验').repeat(16000-prefix.length-suffix.length)+suffix;
      const response=await api(endpoint,{content:text,revision,request_id:crypto.randomUUID()});
      if(response.conversation.active||response.conversation.queued_count!==i)throw Error('queue advanced unexpectedly');
      revision=response.conversation.revision;
      texts.push(text);
    }
    return texts;
  },{count,revision:paused.revision,endpoint});
  await refreshChat();
  const before=await read(page),numbers=before.queued.map(t=>t.number);
  check('连续加入 18 条 16000 字消息，每一条都完整保留并且没有执行',
    before.paused&&before.revision===paused.revision+count&&same(before.queued.map(t=>t.content),contents)&&
    contents.every(t=>Array.from(t).length===16000)&&same(numbers,Array.from({length:count},(_,i)=>i+2)));
  const draft='草稿仍在输入框，暂不加入队列。';
  await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
  await ui('open').click();await ui('list').waitFor();await settle();
  check('列表与服务端顺序一致，预览展示第一条全文',same(await displayed(),numbers)&&await preview.textContent()===contents[0]);
  const peer=await page.context().newPage();
  peer.on('pageerror',e=>errors.push(e.message));
  for(const tab of [page,peer])tab.on('request',req=>{
    if(req.method()==='POST'&&new URL(req.url()).pathname===route)writes.push(req.postDataJSON());
  });
  await peer.goto(page.url());
  await peer.locator('#task-queue-open').click();await peer.locator('#task-queue-list').waitFor();
  check('第二个标签页读到同一版本，第一条和最后一条分属不同轮次',
    same(await read(peer),before)&&await peer.locator('#task-queue-list button').count()===count&&numbers.at(-1)===last);
  await at('#task-queue-list button').first().press('End');
  check('End 直达末轮，双码元字符和末尾文字没有截断',
    await selected()===String(last)&&await preview.textContent()===contents.at(-1)&&
    await at('#task-queue-list button').last().evaluate(b=>b===document.activeElement&&b.querySelector('strong').textContent.endsWith('…')));
  await preview.focus();await preview.press('End');
  await page.waitForFunction(()=>{const e=document.querySelector('#task-queue-text');return e.scrollHeight-e.clientHeight-e.scrollTop<2;});
  await settle();
  const measurements=()=>page.evaluate(()=>{
    const text=document.querySelector('#task-queue-text'),list=document.querySelector('#task-queue-list');
    const row=list.querySelector('[aria-pressed=true]').getBoundingClientRect(),box=list.getBoundingClientRect();
    const buttons=['locate','edit','toggle','back'].map(id=>document.querySelector('#task-queue-'+id).getBoundingClientRect());
    return {scrollTop:text.scrollTop,listTop:list.scrollTop,height:text.clientHeight,atEnd:text.scrollHeight-text.clientHeight-text.scrollTop<2,
      overflow:[text,list,document.querySelector('#task-queue-dialog')].some(e=>e.scrollWidth>e.clientWidth+1),
      visible:row.bottom<=box.bottom+1&&row.top>=box.top-1&&buttons.every(b=>b.height>0&&b.top>=0&&b.bottom<=innerHeight)};
  });
  const metrics=await measurements();geometry.push(metrics);
  check('1024×600 和 200% 字号下末项与主要按钮可见，全文可纵向滚动',
    metrics.scrollTop>0&&metrics.listTop>0&&metrics.height>60&&!metrics.overflow&&metrics.visible&&metrics.atEnd);
  await capture('queue-18-tail');
  const refresh=async(hold=false)=>{
    // Receiving the last network byte can precede parsing and drawing the
    // preview. Exercise that interval explicitly using the real response.
    if(hold)await page.evaluate(path=>{
      const fetchOriginal=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!==path)return fetchOriginal(url,options);
        window.fetch=fetchOriginal;
        const response=await fetchOriginal(url,options),json=response.json.bind(response);
        response.json=async()=>{
          const body=await json();
          await new Promise(resolve=>{window.finishQueueRead=resolve;});
          return body;
        };
        return response;
      };
    },route);
    const [res]=await Promise.all([page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname===route),
      ui('refresh').click()]);
    await res.finished();
    if(!res.ok())throw Error('queue read returned '+res.status());
    if(hold){
      await page.waitForFunction(()=>!!window.finishQueueRead);
      check('网络读取结束而界面仍在处理时，禁止恢复并保留当前预览',
        await ui('refresh').getAttribute('aria-busy')==='true'&&await toggle.isDisabled()&&
        await preview.textContent()===contents.at(-1)&&!writes.length);
      await page.evaluate(()=>{window.finishQueueRead();delete window.finishQueueRead;});
    }
    await at('#task-queue-refresh[aria-busy="false"]').waitFor();
    await ui('feedback').waitFor({state:'hidden'});await settle();
  };
  await refresh(true);
  const refreshed=await measurements();geometry.push(refreshed);
  if(!same(refreshed,metrics))console.error({metrics,refreshed});
  check('重新读取同一版本保留选择、列表位置和预览阅读位置',
    await selected()===String(last)&&same(refreshed,metrics)&&!writes.length);
  const updated=await peer.evaluate(async({endpoint,revision,last})=>{
    await api(endpoint+'/6/cancel',{revision});
    const text='末轮正文已更新，请重新核对，暂时不要处理。';
    await api(endpoint+'/'+last+'/edit',{content:text,revision:0,request_id:crypto.randomUUID()});
    return text;
  },{endpoint,revision:before.revision,last});
  const after=await read(peer);
  check('邻页撤销中间一条并修改末条，其他消息均保持不变',
    after.paused&&after.revision===before.revision+2&&same(after.queued.slice(0,-1),before.queued.slice(0,-1).filter(t=>t.number!==6))&&
    same(after.queued.at(-1),{...before.queued.at(-1),edit_revision:1,content:updated}));
  // Force the page's regular poll to observe the edit before another
  // action. verify_task_queue_faults exercises the real HTTP 409 race.
  await refreshChat();
  check('后台刷新检测到旧版本时禁止直接恢复，保留原预览供核对',
    !writes.length&&await toggle.isDisabled()&&await ui('error').isVisible()&&
    await preview.textContent()===contents.at(-1)&&await ui('mode').textContent()==='状态待刷新');
  await refresh();
  await page.waitForFunction(text=>document.querySelector('#task-queue-text').textContent===text,updated);
  await settle();
  check('刷新后仍定位同一轮次，显示新正文并回到开头',
    await selected()===String(last)&&same(await displayed(),numbers.filter(n=>n!==6))&&await preview.evaluate(e=>e.scrollTop===0));
  check('恢复按钮同步显示剩余数量',/17/.test(await toggle.textContent())&&!await toggle.isDisabled());
  await capture('queue-17-reread');
  await ui('locate').press('Enter');await ui('dialog').waitFor({state:'hidden'});await settle();
  check('跳至修订后的轮次，保留输入框中未发送的草稿',
    await active()==='chat-turn-'+last&&await editor.inputValue()===draft&&
    await at('#chat-turn-'+last+' .task-user-content').textContent()===updated);
  check('两个标签页都未自动恢复，17 条追问仍在等待',same(await read(page),after)&&same(await read(peer),after)&&
    !writes.length&&!errors.length&&await page.evaluate(()=>!state.detail.conversation.active&&
      state.detail.conversation.turns.slice(1).every(t=>t.checkpoint_version===null)));
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
