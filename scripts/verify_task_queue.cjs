/* Pause, inspect and release real follow-ups in a disposable mock conversation. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-queue',async({
  page,at,editor,first,endpoint,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs
})=>{
  const task='/api/tasks/'+first,queue=task+'/queue',field=name=>at('#task-queue-'+name);
  const open=field('open'),dialog=field('dialog'),toggle=field('toggle'),text=field('text');
  const rows=field('list').locator('button[data-queue-number]');
  const row=n=>field('list').locator('button[data-queue-number="'+n+'"]');
  const numbers=()=>rows.evaluateAll(nodes=>nodes.map(el=>Number(el.dataset.queueNumber)));
  const send=at('#task-chat-form button[type=submit]'),status=at('.chat-task-status');
  const original='列出下周待验收的交付批次与负责人。';
  const cancelled='把上季度已经关单的批次也列进来。';
  const last='最后复核各项负责人、依赖和截止时间。\n输出一页可供周会使用的摘要。';
  const revised='先检查本周的交付清单 📦\n<strong id="queue-markup">保留原文</strong> & 交接记录\n'+
    '冷链批号 '+('ABC-2027-'.repeat(40))+'\n'+
    Array.from({length:38},(_,i)=>'第 '+(i+1)+' 批请核对到货日、温度与签收情况。').join('\n')+'\n末尾补充仓库验收人的姓名。';
  const draft='\n还没写完的补充要求 📌\n先不发送，等待确认。  ';
  const scope=await page.evaluate(()=>({workspace:state.workspaceId,token:state.meta.csrf_token}));
  const changes=[],sent=[],writes=[],badRequests=[];
  const uuid=value=>/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
  page.on('request',request=>{
    const url=new URL(request.url()),path=url.pathname,method=request.method();
    if(path===queue){
      const h=request.headers();
      if(h['x-agent-workspace']!==scope.workspace||h['x-agent-token']!==scope.token||url.search)badRequests.push(method);
      if(method==='POST')changes.push(request.postDataJSON());
      else if(method!=='GET')badRequests.push(method);
    }else if(method==='POST'&&path===endpoint)sent.push(request.postDataJSON());
    if(!['GET','HEAD'].includes(method))writes.push(path);
  });
  const read=path=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
  const conversation=async()=>(await read(task)).conversation;
  const ready=async()=>{
    await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&!taskMessagePending(),first);
    await open.waitFor();await settle();
  };
  const reload=async()=>{await page.reload();await ready();};
  const press=async(button,path,method='POST')=>{
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path&&
      r.request().method()===method),button.press('Enter')]);
    if(!response.ok())throw Error(method+' '+path+' returned '+response.status());
    await response.finished();await settle();
    return response.json();
  };
  const inspect=async(button=open,held=false)=>{
    const data=await press(button,queue,'GET');
    await dialog.waitFor();await settle();
    check('管理框只读当前任务队列且未携带写入回执',
      data.task_id===first&&data.receipt===null&&await toggle.isVisible()&&await toggle.isDisabled()===held&&!badRequests.length);
    return data;
  };
  const hidden=async()=>{await dialog.waitFor({state:'hidden'});await settle();};
  const change=async before=>{
    const count=changes.length,result=await press(toggle,queue),body=changes[count];
    await hidden();
    const paused=!before.paused;
    await page.waitForFunction(paused=>state.detail?.conversation?.queue_paused===paused,paused);
    await settle();
    check((paused?'暂停':'恢复')+'只写一次，使用当前对话版本并核对操作编号',
      changes.length===count+1&&uuid(body.request_id)&&same(body,{paused,revision:before.revision,request_id:body.request_id})&&
      result.task_id===first&&result.paused===paused&&result.revision===before.revision+1&&
      result.receipt.request_id===body.request_id&&result.receipt.revision===result.revision&&result.receipt.paused===paused);
    check((paused?'暂停':'恢复')+'成功后回到原来的队列按钮',await active()==='task-queue-open');
    return result;
  };
  const submit=async content=>{
    const count=sent.length;
    await editor.fill(content);
    await send.focus();
    await page.evaluate(()=>render());
    check('第 '+(count+2)+' 轮加入队列前重绘保留按钮焦点与输入',
      await send.evaluate(el=>el===document.activeElement&&!el.disabled)&&await editor.inputValue()===content&&sent.length===count);
    const receipt=await press(send,endpoint);
    await page.waitForFunction(n=>state.detail?.conversation?.turns.length===n&&!taskMessagePending(),count+2);
    await settle();
    const c=receipt.conversation,last=c.turns.at(-1);
    check('第 '+last.number+' 轮从对话发送一次，进入暂停队列且输入框仍可编辑',
      sent.length===count+1&&sent[count].content===content&&last.content===content&&last.status==='QUEUED'&&
      last.number===count+2&&c.queued_count===count+1&&c.queue_paused===true&&!c.active&&
      await editor.isEditable()&&await editor.inputValue()==='');
  };
  const summaries=async(label,expected)=>{
    const [detail,catalog,attention]=await Promise.all([conversation(),read('/api/runs'),read('/api/attention')]);
    const run=catalog.runs.find(r=>r.run_id===first),todos=attention.tasks.filter(t=>t.run_id===first);
    check(label+'，对话和任务列表状态一致',detail.status===expected&&run?.status===expected&&
      run.queue_paused===detail.queue_paused&&run.queued_count===detail.queued_count&&
      catalog.status_counts[expected]?.active===1&&catalog.counts.total===1);
    check(label+'，工作台只为有待处理消息的暂停队列显示一项待办',expected==='QUEUE_PAUSED'?
      todos.length===1&&todos[0].attention_kind==='queue'&&todos[0].status===expected&&attention.counts.tasks===1:
      !todos.length&&attention.counts.tasks===0);
    return detail;
  };
  const layout=async(stage,width,height,theme,scale)=>{
    await sizes(width,theme,scale,height);
    const chat=stage==='chat',target=chat?open:dialog;
    if(chat)await ready();
    const metrics=await target.evaluate((el,chat)=>{
      // Resizing may replace the conversation header on a background render.
      // Scroll and measure the same attached button in one browser turn.
      if(chat)el.scrollIntoView({block:'center',behavior:'instant'});
      const root=chat?document.querySelector('#task-chat-form'):el;
      const visible=e=>e&&e.getClientRects().length;
      const controls=chat?[el]:[...root.querySelectorAll('button:not([data-queue-number])')].filter(visible);
      const fields=chat?[root,document.querySelector('#task-chat-input')]:
        [root.querySelector('#task-queue-list'),root.querySelector('#task-queue-text'),root.querySelector('#task-queue-status')].filter(visible);
      const rect=e=>e.getBoundingClientRect();
      const inside=e=>{
        const r=rect(e);return r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
      };
      const exposed=e=>{
        const r=rect(e);return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      };
      const preview=root.querySelector('#task-queue-text');
      return {inside:inside(el),buttons:controls.length,
        hidden:controls.filter(e=>!inside(e)||!exposed(e)).map(e=>e.id||e.tagName),
        overflow:[el,...controls,...fields].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.tagName),
        preview:visible(preview)?preview.clientHeight:null,
        font:parseFloat(getComputedStyle(document.documentElement).fontSize),theme:document.documentElement.dataset.theme};
    },chat);
    geometry.push({stage,width,height,scale,...metrics});
    await capture('queue-'+stage+'-'+width);
    const ok=metrics.inside&&metrics.buttons&&!metrics.hidden.length&&!metrics.overflow.length&&
      metrics.theme===theme&&metrics.font===16*parseInt(scale,10)/100&&(stage!=='list'||metrics.preview>=50);
    if(!ok)console.error(geometry.at(-1));
    check(({chat:'对话入口',empty:'空队列',list:'队列预览'})[stage]+' '+width+'×'+height+' '+scale+
      ' 主要操作可见且没有横向溢出',ok);
  };
  const wide=stage=>layout(stage,1440,900,'light','100%');
  const short=stage=>layout(stage,1024,600,'dark','200%');

  await ready();
  const initial=await conversation(),empty=await inspect();
  check('原任务已回复，空队列也可以提前暂停',
    initial.status==='SUCCEEDED'&&!initial.queue_paused&&empty.paused===false&&empty.revision===initial.revision&&
    !empty.queued.length&&!await rows.count()&&(await toggle.innerText()).includes('暂停')&&!writes.length);
  await wide('empty');await short('empty');
  await sizes(1440,'light','100%',900);
  const paused=await change(empty);
  const idle=await summaries('暂停空队列','SUCCEEDED');
  check('暂停后原回复不变，不会自动发送消息',
    idle.queue_paused&&idle.revision===paused.revision&&!idle.queued_count&&idle.turns.length===1&&
    same(idle.turns[0],{...initial.turns[0],event_seq:idle.turns[0].event_seq})&&!sent.length);
  check('对话说明可逐条处理或恢复自动处理，发送按钮改为加入队列',
    /逐条.*恢复/.test(await at('#task-chat-help').innerText())&&(await send.innerText()).includes('加入队列'));

  await submit(original);await submit(cancelled);
  // The third real send wakes the dispatcher with the fixture gate open.
  // Only the product's pause setting can now keep these turns queued.
  await fs.writeFile(gate,'open');
  await submit(last);
  await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
  await reload();
  const waiting=await summaries('暂停后有三条排队消息','QUEUE_PAUSED');
  check('每条消息都明确提示需手动恢复，不会提示上一轮结束后自动开始',
    same(await at('.chat-queue-cancel > span').allTextContents(),Array(3).fill('等待你处理队列')));
  const waitingGroup=await read('/api/runs?status=group%3Awaiting'),pausedOnly=await read('/api/runs?status=QUEUE_PAUSED');
  check('等待响应分组和队列已暂停筛选都能找到原任务',
    [waitingGroup,pausedOnly].every(group=>group.counts.waiting===1&&group.filtered_total===1&&
      group.runs[0].run_id===first&&group.status_counts.QUEUE_PAUSED.group==='waiting'));
  check('刷新后仍为暂停，放开模拟执行限制也没有开始处理，下一条输入保留',
    waiting.queue_paused&&waiting.queued_count===3&&!waiting.active&&waiting.turns.slice(1).every(t=>
      t.status==='QUEUED'&&!t.reply&&t.checkpoint_version===null)&&await editor.inputValue()===draft&&
    (await status.innerText()).includes('暂停')&&changes.length===1);
  await page.evaluate(()=>navigate('workbench'));
  const inbox=at('#workbench-inbox'),attention=at('[data-attention-open="task:'+first+'"]');
  await inbox.waitFor();await inbox.click();await attention.waitFor();await settle();
  await at('#attention-filter-toggle').click();await settle();
  await at('#attention-kind-picker').click();
  await page.keyboard.press('End');await page.keyboard.press('Enter');await settle();
  check('工作台保留原有待办顺序，按 End 可选中新增的排队消息筛选',
    await active()==='attention-kind-picker'&&await at('#attention-kind').inputValue()==='queue'&&
    await at('#attention-kind option').nth(1).getAttribute('value')==='auth'&&await attention.isVisible());
  check('工作台待办能直接返回原对话，工作台没有对话队列按钮',
    !await open.count()&&(await attention.innerText()).includes('暂停')&&
    (await attention.getAttribute('href')).endsWith('#/runs/'+first));
  await attention.press('Enter');await ready();
  check('从待办返回后仍为暂停且没有发送草稿',
    await editor.inputValue()===draft&&sent.length===3&&changes.length===1&&await page.evaluate(()=>state.detail.conversation.queue_paused));

  await inspect();await row(3).click();await field('locate').press('Enter');await hidden();
  check('从管理框直接定位到选中的排队消息，不会开始处理',
    await active()==='chat-turn-3'&&await editor.inputValue()===draft&&changes.length===1);
  await inspect();await row(2).click();await field('edit').press('Enter');
  const edit=at('#queue-edit-input');await edit.waitFor();
  check('从管理框编辑指定消息时载入对应原文',await edit.inputValue()===original&&await active()==='queue-edit-input');
  await edit.fill(revised);await edit.press('Escape');await at('#queue-edit-dialog').waitFor({state:'hidden'});
  await inspect(open,true);
  check('本页有未提交的排队修改时，禁止直接恢复并显示处理提示',
    await toggle.isDisabled()&&(await field('error').innerText()).includes('修改')&&await text.textContent()===original&&changes.length===1);
  await row(4).click();
  check('待处理的修改只允许继续编辑同一轮次',await field('edit').isDisabled());
  await row(2).click();await field('edit').press('Enter');await edit.waitFor();
  check('从队列重新打开时完整恢复本页修改和下一条草稿',
    await edit.inputValue()===revised&&await editor.inputValue()===draft);
  await press(at('#queue-edit-save'),endpoint+'/2/edit');
  await at('#queue-edit-dialog').waitFor({state:'hidden'});await settle();
  check('暂停期间可以修改排队消息，原轮次和下一条草稿不变',
    await at('#chat-turn-2 .task-user-content').textContent()===revised&&await editor.inputValue()===draft);
  await press(at('#chat-cancel-queue-3'),endpoint+'/3/cancel');
  await at('#chat-turn-3 .chat-cancelled-note').waitFor();await settle();
  const edited=await conversation(),expected=edited.turns.filter(t=>t.status==='QUEUED')
    .map(({number,run_id,content,edit_revision})=>({number,run_id,content,edit_revision}));
  check('取消中间一条，保留第 2 和第 4 轮的原编号与顺序',
    edited.queue_paused&&edited.queued_count===2&&edited.turns[2].cancelled_queue&&
    same(expected.map(t=>t.number),[2,4])&&same(expected.map(t=>t.content),[revised,last])&&
    expected[0].edit_revision===1&&expected.every(t=>t.run_id===waiting.turns[t.number-1].run_id));

  await wide('chat');await short('chat');
  const listed=await inspect();
  check('队列窗口只列出仍会处理的两条消息，编号、全文与编辑版本匹配',
    listed.paused&&listed.revision===edited.revision&&same(listed.queued,expected)&&same(await numbers(),[2,4])&&
    await text.textContent()===revised&&!await at('#queue-markup').count());
  check('恢复操作明确告知将开始处理排队消息',
    (await toggle.innerText()).includes('恢复')&&/处理|开始/.test(await dialog.innerText()));
  await short('list');
  await text.focus();await text.press('End');
  await page.waitForFunction(()=>{
    const e=document.getElementById('task-queue-text');
    return e.scrollTop+e.clientHeight>=e.scrollHeight-2;
  });
  check('大字号下长消息能阅读到末尾，原文未被截断',
    await text.evaluate(e=>e.scrollHeight>e.clientHeight&&e.scrollTop+e.clientHeight>=e.scrollHeight-2)&&
    (await text.textContent()).endsWith('末尾补充仓库验收人的姓名。'));
  await row(2).press('ArrowDown');await settle();
  check('方向键跳过已取消的轮次并同步预览，切换后回到正文顶部',
    await row(4).evaluate(e=>e===document.activeElement)&&await text.textContent()===last&&await text.evaluate(e=>!e.scrollTop));
  const reread=await inspect(field('refresh'));
  check('手动刷新保留所选轮次及预览，仅重新读取队列',
    same(reread.queued,expected)&&await text.textContent()===last&&changes.length===1&&sent.length===3);
  await row(4).press('ArrowUp');await settle();
  check('向上返回已修改的第一条消息',await row(2).evaluate(e=>e===document.activeElement)&&await text.textContent()===revised);
  await wide('list');
  await page.keyboard.press('Escape');await hidden();
  check('Esc 退出仅返回入口，未发送的内容完整保留',await active()==='task-queue-open'&&
    await editor.inputValue()===draft&&changes.length===1&&sent.length===3);

  const before=await inspect();
  check('再次打开前后仍然暂停，查看、编辑与取消均不会开始执行',
    before.paused&&same(before.queued,expected)&&same((await conversation()).turns,edited.turns));
  await change(before);
  check('恢复使用独立编号，不会提交输入框里的消息',
    changes[1].request_id!==changes[0].request_id&&sent.length===3&&await editor.inputValue()===draft);
  await waitForCompletedTurn(2);await waitForCompletedTurn(4);await refreshChat();await ready();
  const finished=await summaries('恢复后排队项均已完成','SUCCEEDED');
  const [root,second,third,fourth]=finished.turns;
  check('恢复后按顺序处理最新原文，已取消的中间消息没有运行记录或回复',
    !finished.queue_paused&&!finished.active&&!finished.queued_count&&finished.turns.length===4&&same(root.reply,initial.turns[0].reply)&&
    second.content===revised&&fourth.content===last&&second.status==='SUCCEEDED'&&fourth.status==='SUCCEEDED'&&
    second.reply&&fourth.reply&&second.updated_at<=fourth.updated_at&&third.status==='CANCELLED'&&
    third.cancelled_queue&&!third.reply&&third.checkpoint_version===null&&third.content===cancelled);
  check('处理完成后仍保留对话入口焦点和未发送的草稿',
    await active()==='task-queue-open'&&await editor.inputValue()===draft&&!(await status.innerText()).includes('暂停'));
  await reload();const final=await inspect();
  check('再次刷新后队列为空，已恢复为正常处理模式',
    final.paused===false&&!final.queued.length&&!await rows.count()&&(await toggle.innerText()).includes('暂停'));
  await field('close').click();await hidden();
  check('关闭回到原按钮，草稿、已编辑的消息、已取消的记录和两条新回复可见',
    await active()==='task-queue-open'&&await editor.inputValue()===draft&&
    await at('#chat-turn-2 .task-user-content').textContent()===revised&&await at('#chat-turn-3 .chat-cancelled-note').isVisible()&&
    await at('#chat-turn-2 .task-chat-answer').isVisible()&&await at('#chat-turn-4 .task-chat-answer').isVisible());
  check('所有队列操作携带当前空间与会话凭据，仅三次发送、一次修改、一次取消、一次暂停与恢复',
    !badRequests.length&&same(sent.map(m=>m.content),[original,cancelled,last])&&same(changes.map(m=>m.paused),[true,false])&&
    same(writes,[queue,endpoint,endpoint,endpoint,endpoint+'/2/edit',endpoint+'/3/cancel',queue]));
}).catch(error=>{console.error(error);process.exitCode=1;});
