/* Mark, retrieve and deliver selected saved replies in a disposable mock workspace. */
'use strict';
const {isDeepStrictEqual: same} = require('node:util');
const {verifyQueuedMessages} = require('./queued_message_fixture.cjs');

verifyQueuedMessages('reply-delivery',async({page,at,first,append,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs,editor})=>{
  const task='/api/tasks/'+first,markPath=task+'/reply-marks',excerptPath=task+'/reply-excerpt';
  const writes=[],reads=[],previews=[],downloads=[];
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(path===markPath){
      if(request.method()==='POST')writes.push(request.postDataJSON());
      else if(request.method()==='GET')reads.push(path);
    }
    if(path===excerptPath)previews.push({method:request.method(),workspace:request.headers()['x-agent-workspace'],body:request.postDataJSON()});
  });
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  const mark=n=>at('#task-reply-mark-'+n),review=n=>at('#task-reply-review-'+n);
  const marked=async(n,value=true)=>{
    await at('#task-reply-mark-'+n+'[aria-pressed="'+value+'"]:not([aria-disabled="true"])').waitFor();
    await settle();
  };
  const conversation=()=>page.evaluate(()=>state.detail.conversation);
  const openTask=async id=>{
    await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id&&
      state.detail.conversation.turns[0].status==='SUCCEEDED'&&document.getElementById('task-reply-mark-1'),id,{timeout:30000});
    await settle();
  };
  const directory=at('#turn-dialog'),query=at('#turn-query'),flagged=at('#turn-marked');
  const matches=()=>at('.turn-option').evaluateAll(list=>list.map(e=>Number(e.dataset.turnNumber)));
  const dialog=at('#task-export-dialog'),excerpt=name=>at('#reply-excerpt-'+name);
  const pick=n=>at('input[data-excerpt-turn="'+n+'"]'),text=excerpt('text'),preview=excerpt('preview');
  const picked=()=>at('input[data-excerpt-turn]:checked').evaluateAll(list=>list.map(e=>Number(e.dataset.excerptTurn)));
  const choose=async()=>{
    const open=at('#task-export-open');
    if(!await open.isVisible())await at('#task-actions-toggle').click();
    await open.press('Enter');
    await at('#task-export-excerpt').press('Enter');
    await preview.waitFor();await settle();
  };
  const close=async()=>{
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!taskExportRequest);
    await settle();
  };
  const layout=async(width,theme,scale,stage)=>{
    await sizes(width,theme,scale);
    const controls=stage==='选择'?['preview']:['copy','download'];
    const metrics=await dialog.evaluate((d,controls)=>{
      const action=controls.map(id=>d.querySelector('#reply-excerpt-'+id));
      const inside=e=>{
        const b=e.getBoundingClientRect();
        return b.width>0&&b.height>0&&b.left>=0&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1;
      };
      const visible=[d,...d.querySelectorAll('button,.dialog-body,pre')].filter(e=>e.getClientRects().length);
      return {inside:[d,...action].every(inside),overflow:visible.filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.tagName)};
    },controls);
    geometry.push({width,theme,scale,stage,...metrics});
    check([width,theme,scale,stage].join(' ')+' 页面操作可见且不横向溢出',metrics.inside&&!metrics.overflow.length);
    if(width===1024||width===1440)await capture((stage==='选择'?'selection':'preview')+'-'+width);
  };
  const matrix=async stage=>{
    for(const [width,theme,scale] of [[1440,'light','100%'],[1920,'dark','100%'],[1024,'dark','200%'],[1280,'light','100%']])
      await layout(width,theme,scale,stage);
  };

  // Keep the second reply out of the final selection. The mock model repeats
  // its own input as part of the reply, so compare to saved bodies directly.
  const omitted='仅供内部核查的报价底稿',queued='仍在排队的订单备注',cancelled='已取消的签收记录';
  const draft='尚未发送的内部问题',latest='提炼对外交付事项，参照第 1 轮 <img id=delivery-markup src=x> 📦';
  await fs.writeFile(gate,'ready');
  for(const [n,content] of [[2,omitted],[3,latest]]){
    await append(content);
    await waitForCompletedTurn(n);
  }
  await fs.unlink(gate);
  await append(cancelled);await append(queued);await refreshChat();
  await at('[data-chat-cancel-queue="4"]').click();
  await page.waitForFunction(()=>state.detail.conversation.turns[3]?.cancelled_queue);
  const original=await conversation(),turns=original.turns;
  const selectedItems=ns=>ns.map(n=>{
    const {number,run_id,checkpoint_version}=turns[n-1];
    return {number,run_id,checkpoint_version};
  });
  check('已保存的三条成功回复提供标记，排队和已取消轮次不可标记',
    turns[4].status==='QUEUED'&&await mark(1).isVisible()&&await mark(2).isVisible()&&await mark(3).isVisible()&&
    !await mark(4).count()&&!await mark(5).count());
  await choose();
  check('没有标记时默认选中最近一条已完成回复',same(await picked(),[3]));
  check('未完成轮次不可选',!await at('input:is([data-excerpt-turn="4"],[data-excerpt-turn="5"]):enabled').count());
  await excerpt('back').click();await at('#task-export-markdown').waitFor();
  check('返回完整导出时仍选中原格式，尚未发出精选请求',await at('#task-export-markdown').isChecked()&&!previews.length);
  await close();

  // Preserve the identity of a pending write through a full page repaint.
  const held=Promise.withResolvers();
  await page.route('**'+markPath,async route=>{await held.promise;await route.continue();},{times:1});
  try{
    await Promise.all([page.waitForRequest('**'+markPath),mark(1).press('Space')]);
    await page.evaluate(()=>render());await settle();
    await mark(1).evaluate(el=>el.click());
    check('重绘后重复激活只发一次原轮次、原版本的标记',
      same(writes,[{number:1,run_id:first,revision:0,marked:true}]));
    await choose();
    check('标记保存期间不自动选入其他轮次',same(await picked(),[])&&await preview.isDisabled()&&
      (await excerpt('status').innerText()).includes('尚未确认'));
    await close();
  }finally{held.resolve();}
  await marked(1);
  await mark(2).click();await marked(2);
  await mark(2).click();await marked(2,false);
  check('取消单轮标记采用该轮独立版本，不影响其他标记',writes.at(-1).revision===1&&
    writes.at(-1).number===2&&!writes.at(-1).marked&&await mark(1).getAttribute('aria-pressed')==='true');
  await page.route('**'+markPath,async route=>{await route.fetch();await route.abort('failed');},{times:1});
  await mark(3).click();await review(3).waitFor();
  const before=writes.length,readCount=reads.length;
  await review(3).press('Enter');await marked(3);
  check('丢失回执只读核对，未再次提交',reads.length===readCount+1&&writes.length===before&&await review(3).isHidden());
  const after=await conversation();
  check('标记未修改对话与执行版本',after.revision===original.revision&&
    same(after.turns.map(t=>t.checkpoint_version),turns.map(t=>t.checkpoint_version)));
  await page.reload();await openTask(first);
  check('刷新后只恢复持久化的标记',await mark(1).getAttribute('aria-pressed')==='true'&&
    await mark(2).getAttribute('aria-pressed')==='false'&&await mark(3).getAttribute('aria-pressed')==='true');
  const other=await page.evaluate(async()=>{
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const result=await api('/api/tasks',{goal:'另一项独立工作',agent_id:agent.id,
      agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
    navigate('runs',result.run.run_id);return result.run.run_id;
  });
  await openTask(other);
  check('同一工作空间的另一项任务不会继承第一轮标记',await mark(1).getAttribute('aria-pressed')==='false');
  await page.goBack();await openTask(first);
  await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);

  await at('#task-turns').press('Enter');
  await query.fill('离线模拟');
  check('默认目录只搜索提问',!await at('.turn-option').count());
  await flagged.click();await query.fill('离线模拟');await settle();
  check('标记筛选匹配回复正文且只返回对应轮次',same(await matches(),[1,3])&&
    (await at('#turn-options').innerText()).includes('离线模拟')&&!await directory.locator('img').count());
  await capture('marked');
  await query.fill('第 1 轮');
  check('明确输入轮号只匹配指定轮次，排除提及相同轮号的回复',same(await matches(),[1]));
  await query.fill('离线模拟');
  await query.press('ArrowDown');await page.evaluate(()=>render());await settle();
  check('目录重绘保留键盘选项与回复筛选',await page.evaluate(()=>document.activeElement.dataset.turnNumber==='1')&&
    await flagged.getAttribute('aria-pressed')==='true');
  await page.keyboard.press('Enter');await directory.waitFor({state:'hidden'});await settle();
  check('选择标记后直接聚焦对应回复，输入草稿原样保留',await at('#chat-turn-1 .is-assistant .task-chat-answer').evaluate(el=>{
    const r=el.getBoundingClientRect(),list=document.getElementById('task-message-list').getBoundingClientRect();
    return el===document.activeElement&&r.top<Math.min(innerHeight,list.bottom)&&
      r.bottom>Math.max(list.top,document.querySelector('.topbar').getBoundingClientRect().bottom);
  })&&await editor.inputValue()===draft);

  await at('#task-turns').click();await flagged.click();await query.fill('提炼对外交付事项');
  await at('#turn-export-marked').click();await preview.waitFor();
  check('从目录只带入搜索匹配的标记，仍需主动预览和下载',
    same(await picked(),[3])&&!previews.length&&!downloads.length);
  await page.evaluate(()=>render());await close();
  check('由目录进入导出后可返回目录入口',await active()==='task-turns');

  await choose();
  check('默认选中已标记回复，来源需明确选择',same(await picked(),[1,3])&&!await excerpt('sources').isChecked());
  // Exercise the opt-in with a saved-citation shape. The fixture's actual
  // mock replies have no citations and remain unchanged in the service.
  const sourceConsent=await page.evaluate(()=>{
    const conversation=state.detail.conversation;
    const original=conversation.turns;
    try{
      conversation.turns=original.map(t=>!t.reply?t:{...t,reply:{...t.reply,
        citations:[{asset_ref:'record',evidence_ref:'section',quote:'仅供核对'}]}});
      document.getElementById('reply-excerpt-back').click();
      document.getElementById('task-export-excerpt').click();
      const optIn=document.getElementById('reply-excerpt-sources');
      const initiallyOff=!optIn.checked&&!optIn.disabled&&!!optIn.getClientRects().length;
      optIn.click();
      const explicitlyOn=optIn.checked;
      document.getElementById('reply-excerpt-all').click();
      return initiallyOff&&explicitlyOn&&!optIn.checked;
    }finally{
      conversation.turns=original;
      document.getElementById('reply-excerpt-back').click();
      document.getElementById('task-export-excerpt').click();
    }
  });
  check('加入其他带引用的轮次时重新征求来源选择',sourceConsent);
  await excerpt('latest').click();check('只取最近一条成功回复',same(await picked(),[3]));
  await excerpt('all').click();check('全部仅选中正式回复',same(await picked(),[1,2,3]));
  await excerpt('marked').click();check('恢复已标记回复',same(await picked(),[1,3]));
  await pick(1).uncheck();await pick(3).uncheck();
  await preview.evaluate(el=>el.click());await settle();
  check('清空选择不会产生请求和空文件',!(await picked()).length&&!previews.length&&!downloads.length);
  await pick(3).check();await pick(1).press('Space');
  await refreshChat();
  check('刷新保留手动选择和键盘焦点',same(await picked(),[1,3])&&await pick(1).evaluate(e=>e===document.activeElement));
  await matrix('选择');

  const request=async()=>{
    await Promise.all([page.waitForResponse('**'+excerptPath),preview.click()]);
    await excerpt('cancel').waitFor({state:'hidden'});
    await settle();
  };
  const failure='读取回复暂时失败 <img id=bad-response>';
  await page.route('**'+excerptPath,route=>route.fulfill({status:503,json:{error:failure}}),{times:1});
  await request();
  check('准备失败保留选择、显示纯文本错误并允许重试',same(await picked(),[1,3])&&
    (await dialog.innerText()).includes(failure)&&!await dialog.locator('img').count()&&await preview.isEnabled());
  await page.route('**'+excerptPath,async route=>{
    const packet=await (await route.fetch()).json();
    await route.fulfill({json:{...packet,task_id:other,markdown:'其他任务的回复'}});
  },{times:1});
  await request();
  check('错误任务的正文不能进入预览或下载',!(await dialog.innerText()).includes('其他任务的回复')&&
    await excerpt('download').isHidden()&&await preview.isEnabled());

  // Simulate a read that finishes after cancellation, even if its transport
  // ignores abort. A different, later selection must keep its own preview.
  await page.evaluate(path=>{
    const fetchNow=window.fetch;
    window.fetch=async(url,options)=>{
      if(new URL(url,location.href).pathname!==path)return fetchNow(url,options);
      window.fetch=fetchNow;
      const response=await fetchNow(url,{...options,signal:undefined});
      return new Promise(resolve=>{window.releaseOldReply=()=>resolve(response);});
    };
  },excerptPath);
  await preview.press('Enter');await page.waitForFunction(()=>!!window.releaseOldReply);
  await excerpt('cancel').click();await settle();
  check('取消准备后可继续选择，未自动下载',await preview.isEnabled()&&same(await picked(),[1,3])&&!downloads.length);
  await excerpt('latest').click();await request();await text.waitFor();
  const single=await text.textContent();
  check('单条预览直接使用已保存正文，并保留回复的限制说明',
    single.startsWith(turns[2].reply.content)&&turns[2].reply.limitations.every(value=>single.includes(value))&&
    !single.includes(turns[0].reply.content)&&same(previews.at(-1).body.items,selectedItems([3])));
  await page.evaluate(()=>releaseOldReply());await settle();
  check('已取消的迟到响应不会替换新预览',await text.textContent()===single&&!downloads.length);
  await excerpt('edit').click();await pick(1).check();
  check('从预览返回时保留选择，允许补选',same(await picked(),[1,3]));
  if(await excerpt('sources').isEnabled())await excerpt('sources').check();
  const sources=await excerpt('sources').isChecked();
  await request();await text.waitFor();
  const markdown=await text.textContent(),sent=previews.at(-1);
  check('仅提交当前空间的所选轮次、运行标识、版本和来源选项',
    sent.method==='POST'&&sent.workspace===await page.evaluate(()=>state.workspaceId)&&
    same(sent.body,{items:selectedItems([1,3]),sources}));
  check('按轮次顺序交付正文，标签及表情安全保留',markdown.includes(turns[0].reply.content)&&
    markdown.indexOf(turns[2].reply.content)>markdown.indexOf(turns[0].reply.content)&&
    markdown.includes(latest)&&!await dialog.locator('img').count());
  check('预览排除未选回复、排队及取消消息、草稿、编号和原始对话标签',
    ![omitted,queued,cancelled,draft,'## 你 ·',...turns.map(t=>t.run_id)].some(token=>markdown.includes(token)));
  await matrix('预览');
  const prepared=previews.length;
  await page.evaluate(()=>{
    window.replyClipboard=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>replyClipboard.push(value)}});
  });
  await excerpt('copy').press('Enter');
  await page.waitForFunction(()=>replyClipboard.length===1);
  check('复制结果与预览逐字一致',await page.evaluate(()=>replyClipboard[0])===markdown);
  const [file]=await Promise.all([page.waitForEvent('download'),excerpt('download').click()]);
  const bytes=await fs.readFile(await file.path());
  check('下载文件为同一份 UTF-8 预览，文件名不暴露任务信息',
    same(downloads,['selected-replies.md'])&&bytes.equals(Buffer.from(markdown,'utf8')));
  check('复制和下载不重复请求或改动标记',previews.length===prepared&&writes.length===before);
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('blocked');};});
  await excerpt('copy').press('Enter');
  await page.waitForFunction(()=>document.activeElement.id==='reply-excerpt-text');
  check('复制失败时选中同一份原文，支持手动复制',await page.evaluate(()=>getSelection().toString())===markdown);
  await page.evaluate(()=>{navigator.clipboard.writeText=()=>new Promise(resolve=>{window.finishReplyCopy=resolve;});});
  await excerpt('copy').press('Enter');await page.waitForFunction(()=>!!window.finishReplyCopy);
  await excerpt('edit').click();await excerpt('latest').click();await request();await text.waitFor();
  const beforeOldCopy=await excerpt('status').innerText();
  await page.evaluate(()=>finishReplyCopy());await settle();
  check('迟到的复制结果不会确认后来的版本或锁住按钮',await text.textContent()===single&&
    await excerpt('status').innerText()===beforeOldCopy&&await excerpt('copy').getAttribute('aria-busy')!=='true');
  await excerpt('edit').click();await excerpt('back').click();await close();
  check('导出结束回到原入口，未发送的草稿仍保留',await active()==='task-export-open'&&await editor.inputValue()===draft);
}).catch(error=>{console.error(error);process.exitCode=1;});
