'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('queue-cancel',async({page,at,editor,first,endpoint,append,edit,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,gate,fs})=>{
  const task='/api/tasks/'+first,draft='下一条消息还在修改中';
  const action=n=>at('#chat-cancel-queue-'+n),retry=n=>at('#chat-cancel-queue-'+n+'-retry');
  const controls=n=>at('#chat-turn-'+n+' .chat-queue-cancel');
  const waitFor=async(n,kind)=>{
    await at('#chat-turn-'+n+' [data-queue-action="'+kind+'"]:not([aria-busy])').waitFor();
    await settle();
  };
  const cancelled=async n=>{
    await at('#chat-turn-'+n+' .chat-cancelled-note').waitFor();await settle();
    check('第 '+n+' 轮已取消，保留消息并移除操作',!await controls(n).count()&&await action(n).innerText()==='已取消排队');
  };
  const writes=[],reads=[];
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(path.startsWith(endpoint+'/')&&path.endsWith('/cancel'))writes.push({path,...request.postDataJSON()});
    if(path===task&&request.method()==='GET')reads.push(path);
  });
  const count=n=>writes.filter(w=>w.path===endpoint+'/'+n+'/cancel').length;
  const once=(n,fn)=>page.route('**'+(n?endpoint+'/'+n+'/cancel':task),fn,{times:1});
  const hold=async(n,trigger=action(n))=>{
    let release,started;
    const wait=new Promise(resolve=>{started=resolve;});
    await once(n,async route=>{
      await new Promise(resolve=>{release=resolve;started();});
      await route.continue();
    });
    await trigger.press('Enter');await wait;
    return release;
  };

  for(const n of [2,3,4,5])await append('核对第 '+n+' 轮的到货时间。');
  await refreshChat();await editor.fill(draft);
  await action(2).focus();
  const release=await hold(2);
  await page.evaluate(()=>render());await settle();
  await action(2).press('Enter');
  check('重绘保留取消进度和焦点，按键不会重复提交',count(2)===1&&await active()==='chat-cancel-queue-2'&&await action(2).getAttribute('aria-busy')==='true'&&await action(2).getAttribute('aria-disabled')==='true');
  check('取消一条消息不锁住其他轮次',await action(3).isEnabled()&&await at('#chat-turn-3 [data-queue-edit]').isEnabled());
  await editor.evaluate(el=>{el.focus();el.setSelectionRange(1,4,'backward');});
  release();await cancelled(2);
  check('取消完成不打断后来编辑的草稿',await active()==='task-chat-input'&&await editor.inputValue()===draft&&await editor.evaluate(el=>el.selectionStart===1&&el.selectionEnd===4&&el.selectionDirection==='backward'));

  await once(3,async route=>{await route.fetch();await route.abort('failed');});
  await action(3).click();
  await page.waitForFunction(()=>document.querySelector('#chat-turn-3 :is(.chat-cancelled-note,[data-queue-action=review])'));
  if(await action(3).getAttribute('data-queue-action')==='review')await action(3).click();
  await cancelled(3);
  check('取消回执丢失后通过读取恢复，未重复写入',count(3)===1&&await active()==='chat-cancel-queue-3');

  await once(4,route=>route.abort('failed'));await action(4).click();await waitFor(4,'review');
  check('请求未送达时提供核对入口',await active()==='chat-cancel-queue-4'&&await action(4).innerText()==='核对排队状态'&&!await retry(4).count());
  await once(0,route=>route.fulfill({status:503,json:{error:'读取超时'}}));
  await action(4).click();await waitFor(4,'review');
  check('读取失败保留核对入口',(await controls(4).innerText()).includes('核对未完成')&&count(4)===1);
  await once(0,async route=>{
    const data=await (await route.fetch()).json();
    data.conversation.turns[3].run_id='unrelated-run';
    await route.fulfill({json:data});
  });
  await action(4).press('Enter');await waitFor(4,'review');
  check('错误轮次标识未被采纳',!await retry(4).count()&&await page.evaluate(()=>state.detail.conversation.turns[3].run_id!=='unrelated-run'));
  const before=reads.length,resume=await hold(0,action(4));await page.evaluate(()=>render());await action(4).press('Enter');
  check('核对期间只读一次，重绘不恢复取消入口',reads.length===before+1&&count(4)===1&&await action(4).getAttribute('aria-busy')==='true');
  await edit(0,'本周只核对已确认的批次。',4);
  resume();await retry(4).waitFor();await settle();
  check('另一页更新后提示核对新内容，键盘焦点默认放在结束核对',await active()==='chat-cancel-queue-4'&&await action(4).innerText()==='结束核对'&&(await controls(4).innerText()).includes('消息已修改')&&count(4)===1);
  await sizes(1024,'dark','200%');await retry(4).focus();await controls(4).scrollIntoViewIfNeeded();await capture('changed');
  check('放大文字时核对和重试均无横向溢出',await controls(4).evaluate(el=>el.scrollWidth<=el.clientWidth+1&&[...el.querySelectorAll('button')].every(b=>b.clientWidth>=b.scrollWidth-1&&parseFloat(getComputedStyle(b).fontSize)>=26)));
  await sizes(1024,'light','100%');await retry(4).focus();
  await edit(1,'核对已确认批次，补充交付日期。',4);await refreshChat();await waitFor(4,'review');
  check('核对之后内容再次变化，撤下旧取消入口并聚焦核对操作',!await retry(4).count()&&count(4)===1&&await active()==='chat-cancel-queue-4');
  await action(4).click();await retry(4).waitFor();
  const revision=await page.evaluate(()=>state.detail.conversation.revision);
  await retry(4).press('Enter');await cancelled(4);
  check('仅在明确重试时使用当前版本，完成后聚焦已取消标记',count(4)===2&&writes.at(-1).revision===revision&&await active()==='chat-cancel-queue-4');

  await once(5,async route=>{await route.fulfill({json:await page.evaluate(()=>state.detail)});});
  await action(5).click();await waitFor(5,'review');
  check('取消回执仍为排队时不误报成功',count(5)===1&&!await retry(5).count());
  await action(5).click();await retry(5).waitFor();await action(5).click();
  check('结束核对后可继续编辑且无额外写入',await at('#chat-turn-5 [data-queue-edit]').isVisible()&&count(5)===1);

  await append('计划外的批次不再安排。');await refreshChat();
  const delayed=await hold(6);
  await page.evaluate(()=>navigate('runs'));await at('#run-search').waitFor();await at('#run-search').focus();
  const received=page.waitForResponse(response=>response.url().endsWith(endpoint+'/6/cancel'));
  delayed();await received;await settle();
  check('离开对话后迟到的回执不改变当前页面或焦点',await active()==='run-search'&&!await at('#task-message-list').count());
  await page.goBack();await cancelled(6);
  check('重新打开对话读取已取消记录且保留草稿',count(6)===1&&await editor.inputValue()===draft);

  await once(5,route=>route.abort('failed'));await action(5).click();await waitFor(5,'review');
  await edit(0,'确认可开始处理。',5);await fs.writeFile(gate,'open');
  await waitForCompletedTurn(5);
  await refreshChat();await waitFor(5,'dismiss');
  check('消息已开始处理后不再提供取消排队，说明可以收起',(await controls(5).innerText()).includes('已开始处理')&&!await retry(5).count()&&count(5)===2);
  await action(5).click();
  check('收起反馈后保留本页输入与消息',!await controls(5).count()&&await editor.inputValue()===draft&&await at('#chat-turn-5 .task-user-content').innerText()==='确认可开始处理。');
}).catch(error=>{console.error(error);process.exitCode=1;});
