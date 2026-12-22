/* Process one reviewed follow-up at a time, keeping the real mock queue paused. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('queue-step',async({
  page,at,editor,first,endpoint,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs
})=>{
  const task='/api/tasks/'+first,queue=task+'/queue',step=queue+'/next';
  const field=name=>at('#task-queue-'+name),dialog=field('dialog'),open=field('open');
  const next=field('next'),head=field('first'),toggle=field('toggle'),text=field('text');
  const row=n=>field('list').locator('button[data-queue-number="'+n+'"]');
  const selected=()=>field('list').locator('button[aria-pressed=true]').getAttribute('data-queue-number');
  const send=at('#task-chat-form button[type=submit]'),edit=at('#queue-edit-input');
  const original='先列出本周需要核对的交付清单。',cancelled='也复查上季度的退货记录。';
  const revised='先核对本周交付清单 📦\n只列出未签收的批次，按日期排序。\n'+
    Array.from({length:28},(_,i)=>'第 '+(i+1)+' 批，检查温度记录、交接人和异常说明。').join('\n')+'\n最后标明风险。';
  const second='再列出这些批次分别由谁跟进。',third='最后整理成一段给周会用的简报。';
  const later='补充核对下一批货的到仓时间。',draft='\n这段草稿留待后续补充 📌\n暂不发送。  ';
  const scope=await page.evaluate(()=>({workspace:state.workspaceId,token:state.meta.csrf_token}));
  const posts=[],sent=[],steps=[],switches=[],unscoped=[];
  const uuid=value=>/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
  page.on('request',request=>{
    const url=new URL(request.url()),path=url.pathname;
    if(path===queue||path.startsWith(queue+'/')){
      const h=request.headers();
      if(h['x-agent-workspace']!==scope.workspace||h['x-agent-token']!==scope.token||url.search)unscoped.push(path);
    }
    if(['GET','HEAD'].includes(request.method()))return;
    posts.push(path);
    if(path===endpoint)sent.push(request.postDataJSON().content);
    else if(path===step)steps.push(request.postDataJSON());
    else if(path===queue)switches.push(request.postDataJSON());
  });
  const read=path=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
  const ready=async()=>{
    await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&!taskMessagePending(),first);
    await open.waitFor();await settle();
  };
  const reload=async()=>{await page.reload();await ready();};
  const response=(path,method='POST')=>page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()===method);
  const press=async(button,path,method)=>{
    const [result]=await Promise.all([response(path,method),button.press('Enter')]);
    if(!result.ok())throw Error(path+' returned '+result.status());
    return result.json();
  };
  const inspect=async()=>{
    const packet=await press(open,queue,'GET');
    await at('#task-queue-refresh[aria-busy=false]').waitFor();await settle();
    const shown=await field('list').locator('button[data-queue-number]').evaluateAll(rows=>rows.map(b=>Number(b.dataset.queueNumber)));
    if(packet.task_id!==first||packet.receipt!==null||!same(shown,packet.queued.map(t=>t.number)))
      throw Error('管理框未展示当前任务的实际排队顺序');
    return packet;
  };
  const closed=async()=>{await dialog.waitFor({state:'hidden'});await settle();};
  const submit=async content=>{
    const n=sent.length+2;
    await editor.fill(content);
    const {conversation:c}=await press(send,endpoint);
    await page.waitForFunction(n=>state.detail?.conversation?.turns.length===n&&!taskMessagePending(),n);
    await settle();
    check('第 '+n+' 轮只发送一次并进入队列',sent.length===n-1&&sent.at(-1)===content&&
      c.turns.at(-1).number===n&&c.turns.at(-1).status==='QUEUED'&&await editor.inputValue()==='');
  };
  const layout=async(stage,width,height,theme,scale)=>{
    await sizes(width,theme,scale,height);
    const metrics=await dialog.evaluate(d=>{
      const visible=e=>e.getClientRects().length>0;
      const buttons=[...d.querySelectorAll('button:not([data-queue-number])')].filter(visible);
      const inside=e=>{
        const b=e.getBoundingClientRect();
        return b.width>0&&b.height>0&&b.top>=-1&&b.left>=-1&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1;
      };
      const exposed=e=>{
        const b=e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
      };
      const fields=[...d.querySelectorAll('#task-queue-note,#task-queue-text,#task-queue-list,#task-queue-feedback,.dialog-foot')].filter(visible);
      return {inside:inside(d),buttons:buttons.map(b=>b.id),
        hidden:buttons.filter(b=>!inside(b)||!exposed(b)).map(b=>b.id),
        overflow:[d,...buttons,...fields].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className),
        preview:d.querySelector('#task-queue-text').clientHeight,
        font:parseFloat(getComputedStyle(document.documentElement).fontSize),theme:document.documentElement.dataset.theme};
    });
    geometry.push({stage,width,height,scale,...metrics});
    await capture('queue-step-'+stage+'-'+width);
    const ok=metrics.inside&&metrics.buttons.includes('task-queue-next')&&metrics.buttons.includes('task-queue-toggle')&&
      (stage!=='later'||metrics.buttons.includes('task-queue-first'))&&metrics.preview>=50&&
      !metrics.hidden.length&&!metrics.overflow.length&&metrics.theme===theme&&metrics.font===16*parseInt(scale,10)/100;
    if(!ok)console.error(geometry.at(-1));
    check((stage==='later'?'选择后续消息':'预览队首')+' '+width+'×'+height+' '+scale+' 操作可见且无横向溢出',ok);
  };
  const inspectState=async(label,numbers,completed)=>{
    const [{conversation:c},packet,runs,attention]=await Promise.all([read(task),read(queue),read('/api/runs'),read('/api/attention')]);
    const run=runs.runs.find(r=>r.run_id===first),todos=attention.tasks.filter(t=>t.run_id===first);
    const status=numbers.length?'QUEUE_PAUSED':'SUCCEEDED';
    const kept=c.turns.filter(t=>t.status==='QUEUED');
    check(label+'，只剩指定轮次排队，均未创建执行记录',
      !c.active&&c.queue_paused&&packet.paused&&packet.revision===c.revision&&c.queued_count===numbers.length&&
      same(kept.map(t=>t.number),numbers)&&kept.every(t=>!t.reply&&t.checkpoint_version===null)&&
      same(packet.queued,kept.map(({number,run_id,content,edit_revision})=>({number,run_id,content,edit_revision}))));
    check(label+'，已处理轮次都有回复，已取消的第 3 轮从未启动',
      same(c.turns.filter(t=>t.status==='SUCCEEDED'&&t.reply).map(t=>t.number),[1,...completed])&&
      c.turns[2].status==='CANCELLED'&&c.turns[2].cancelled_queue&&!c.turns[2].reply&&
      c.turns[2].checkpoint_version===null&&c.turns[2].content===cancelled);
    check(label+'，任务列表和工作台待办显示最新排队数量',
      c.status===status&&run?.status===status&&run.queue_paused&&run.queued_count===numbers.length&&
      runs.counts.total===1&&(numbers.length?todos.length===1&&todos[0].attention_kind==='queue'&&
      todos[0].queued_count===numbers.length:!todos.length));
    return packet;
  };
  const workbench=async count=>{
    await page.evaluate(()=>navigate('workbench'));
    await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy&&!!attentionState()?.data);
    const inbox=at('#workbench-inbox'),link=at('[data-attention-open="task:'+first+'"]');
    await inbox.click();await settle();
    if(count){
      await link.waitFor();
      check('工作台待办显示剩余 '+count+' 条，可返回原任务',
        (await link.innerText()).includes(count+' 条待处理')&&(await link.getAttribute('href')).endsWith('#/runs/'+first));
      await link.press('Enter');
    }else{
      check('队列清空后任务从工作台待办消失',!await link.count()&&await inbox.locator('span').innerText()==='0');
      await page.goBack();
    }
    await ready();
  };
  const runStep=async(before,number,hold=false)=>{
    const head=before.queued[0],count=steps.length;
    check('处理前已选中第 '+number+' 轮并预览确切原文',head.number===number&&await selected()===String(number)&&
      await text.textContent()===head.content&&await next.isEnabled()&&(await next.innerText()).trim()==='仅处理下一条');
    let packet;
    if(hold){
      // Hold the HTTP request before sending it, then let the real worker pause
      // inside the mock turn. These are two different busy states.
      await fs.writeFile(gate,'hold-turn');
      let release;
      const held=new Promise(resolve=>{release=resolve;});
      await page.route(u=>u.pathname===step,async route=>{await held;await route.continue();},{times:1});
      const result=response(step);
      try{
        await Promise.all([page.waitForRequest(r=>new URL(r.url()).pathname===step),next.press('Enter')]);
        await settle();
        check('请求在途时禁止处理下一条或恢复全部',await dialog.isVisible()&&
          (await next.isHidden()||await next.isDisabled())&&(await toggle.isHidden()||await toggle.isDisabled())&&steps.length===1);
      }finally{release();}
      const res=await result;
      if(!res.ok())throw Error(step+' returned '+res.status());
      packet=await res.json();
    }else packet=await press(next,step);
    await closed();
    const body=steps.at(-1),identity={number,run_id:head.run_id,edit_revision:head.edit_revision};
    check('第 '+number+' 轮只按所见队首版本提交一次，回执对应原编号且保留暂停',
      steps.length===count+1&&uuid(body.request_id)&&same(body,{request_id:body.request_id,revision:before.revision,...identity})&&
      packet.task_id===first&&packet.paused&&packet.revision===before.revision+1&&same(packet.queued,before.queued.slice(1))&&
      same(packet.receipt,{request_id:body.request_id,revision:before.revision+1,...identity}));
    check('第 '+number+' 轮提交后焦点回到队列按钮，未提交草稿原样保留',
      await active()==='task-queue-open'&&await editor.inputValue()===draft);
    const receipt=await read(step+'/'+body.request_id);
    check('只读核对第 '+number+' 轮的处理结果不会再启动消息',
      same(receipt.receipt,packet.receipt)&&same(receipt.queued,packet.queued)&&receipt.paused&&steps.length===count+1);
    if(hold){
      await page.waitForFunction(()=>state.detail?.conversation?.active);
      const activeQueue=await inspect();
      check('第 2 轮执行期间仍能阅读队列，不能并行启动第 4 轮',
        activeQueue.paused&&same(activeQueue.queued,packet.queued)&&await selected()==='4'&&
        await next.isVisible()&&await next.isDisabled()&&steps.length===1);
      await capture('queue-step-active');
      await fs.writeFile(gate,'open');
    }
    await waitForCompletedTurn(number);await refreshChat();await ready();
    await page.waitForFunction(n=>state.detail.conversation.turns[n-1].status==='SUCCEEDED'&&!state.detail.conversation.active,number);
    if(hold){
      await at('#task-queue-next:enabled').waitFor();
      check('上轮结束后已打开的队列重新允许处理第 4 轮，但没有自动启动它',
        await selected()==='4'&&await text.textContent()===second&&steps.length===1);
      await page.keyboard.press('Escape');await closed();
    }
    check('第 '+number+' 轮已实际回复，使用刚才核对的消息并保留草稿',
      await at('#chat-turn-'+number+' .task-user-content').textContent()===head.content&&
      await at('#chat-turn-'+number+' .task-chat-answer').isVisible()&&await editor.inputValue()===draft);
  };

  await sizes(1440,'light','100%',900);await ready();
  const empty=await inspect();
  check('正常模式的空队列不提供单条处理入口',!empty.paused&&!empty.queued.length&&await next.isHidden());
  await page.keyboard.press('Escape');await closed();
  await submit(original);
  const waiting=await inspect();
  check('自动处理模式已有排队项时仍不显示单条处理入口',
    !waiting.paused&&waiting.queued.length===1&&await next.isHidden());
  await press(toggle,queue);await closed();
  await fs.writeFile(gate,'open');
  await submit(cancelled);await submit(second);await submit(third);
  await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
  await press(at('#chat-cancel-queue-3'),endpoint+'/3/cancel');
  await at('#chat-turn-3 .chat-cancelled-note').waitFor();await settle();
  const initial=await inspect();
  check('暂停后四条追问中取消一条，其余按原顺序排队，默认选中第 2 轮',
    initial.paused&&same(initial.queued.map(t=>t.number),[2,4,5])&&await selected()==='2'&&
    await text.textContent()===original&&await next.isEnabled()&&await head.isHidden());
  await field('edit').press('Enter');await edit.fill(revised);
  await edit.press('Escape');await at('#queue-edit-dialog').waitFor({state:'hidden'});
  await inspect();
  check('本页有未提交的队首修改，不能用旧原文单独执行或恢复全部',
    await next.isDisabled()&&await toggle.isDisabled()&&await text.textContent()===original&&!steps.length);
  await field('edit').press('Enter');await edit.waitFor();
  check('再次编辑恢复尚未提交的修改，输入框里的下一条草稿未变',
    await edit.inputValue()===revised&&await editor.inputValue()===draft);
  await press(at('#queue-edit-save'),endpoint+'/2/edit');
  await at('#queue-edit-dialog').waitFor({state:'hidden'});await settle();
  const current=await inspectState('队首编辑完成',[2,4,5],[]);
  const listed=await inspect();
  check('核对修改后的队首全文，轮次与运行编号不变，编辑版本递增',
    same(listed,current)&&listed.queued[0].run_id===initial.queued[0].run_id&&
    listed.queued[0].edit_revision===1&&listed.queued[0].content===revised&&await text.textContent()===revised);
  await layout('head',1440,900,'light','100%');
  await layout('head',1024,600,'dark','200%');
  await row(2).press('End');await settle();
  check('键盘选择末项只能预览，不能越过前面的消息处理',
    await selected()==='5'&&await text.textContent()===third&&await row(5).evaluate(e=>e===document.activeElement)&&
    await next.isVisible()&&await next.isDisabled()&&await head.isEnabled()&&(await head.innerText()).trim()==='回到队首');
  await layout('later',1024,600,'dark','200%');
  await layout('later',1440,900,'light','100%');
  await head.press('Enter');await settle();
  check('回到队首恢复选中与键盘焦点，可以处理已修改的第一条',
    await selected()==='2'&&await row(2).evaluate(e=>e===document.activeElement)&&await text.textContent()===revised&&
    await next.isEnabled()&&await head.isHidden()&&!steps.length);

  await runStep(listed,2,true);
  const remaining=await inspectState('仅处理第 2 轮后',[4,5],[2]);
  await workbench(2);await reload();
  const fourth=await inspect();
  check('刷新后仍暂停，跳过取消的第 3 轮，恢复草稿且第 4 轮尚未启动',
    same(fourth,remaining)&&await selected()==='4'&&await text.textContent()===second&&await editor.inputValue()===draft);
  await runStep(fourth,4);
  const one=await inspectState('仅处理第 4 轮后',[5],[2,4]);
  const fifth=await inspect();
  check('剩一条时仍能选择只处理队首，区别于恢复全部',same(fifth,one)&&await next.isEnabled()&&await toggle.isEnabled());
  await runStep(fifth,5);
  const drained=await inspectState('处理最后一条后',[],[2,4,5]);
  await workbench(0);await reload();
  const stillPaused=await inspect();
  check('队列清空并刷新后继续暂停，无单条处理入口，输入框草稿未被自动发送',
    same(stillPaused,drained)&&await next.isHidden()&&await head.isHidden()&&await toggle.isEnabled()&&
    await editor.inputValue()===draft&&sent.length===4);
  await capture('queue-step-empty');
  await page.keyboard.press('Escape');await closed();
  await submit(later);await reload();
  const again=await inspectState('排空后再发追问',[6],[2,4,5]);
  const final=await inspect();
  check('新追问保持暂停，必须显式选择处理第 6 轮',same(final,again)&&await selected()==='6'&&
    await text.textContent()===later&&await next.isEnabled()&&await toggle.isEnabled());
  const previous=await read(step+'/'+steps[0].request_id);
  check('队列变化后仍能按编号查到最初的单条回执，当前队列保持最新状态',
    previous.receipt.number===2&&previous.receipt.run_id===listed.queued[0].run_id&&previous.receipt.edit_revision===1&&
    previous.receipt.request_id===steps[0].request_id&&previous.receipt.revision===listed.revision+1&&
    previous.revision===again.revision&&same(previous.queued,again.queued)&&previous.paused);
  check('只暂停一次、逐条处理三次，未恢复整条队列或重复发送，所有操作都在当前会话内',
    !unscoped.length&&switches.length===1&&switches[0].paused&&same(steps.map(b=>b.number),[2,4,5])&&
    new Set(steps.map(b=>b.request_id)).size===3&&same(sent,[original,cancelled,second,third,later])&&
    same(posts,[endpoint,queue,endpoint,endpoint,endpoint,endpoint+'/3/cancel',endpoint+'/2/edit',step,step,step,endpoint]));
}).catch(error=>{console.error(error);process.exitCode=1;});
