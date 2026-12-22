/* Keep an accepted follow-up response in flight while the sender explicitly
 * saves a new draft which happens to match the original submission. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-merge-receipt',async({page,at,editor,first,endpoint,check,capture,gate,fs,waitForCompletedTurn})=>{
 const text='核对现场反馈和收货数量。',peerText='周三补录仓库数据。';
 const peer=await page.context().newPage();
 const errors=[],writes=[];
 peer.on('pageerror',error=>errors.push(error.message));
 page.context().on('request',request=>{
  if(new URL(request.url()).pathname===endpoint&&request.method()==='POST')writes.push(request.postDataJSON());
 });
 const saved=async(tab,value)=>tab.waitForFunction(value=>{
  const d=readChatDraft();return d?.text===value&&d.sharedSaved&&!d.saving;
 },value);
 const held=Promise.withResolvers(),release=Promise.withResolvers();
 try{
  await editor.fill(text);await saved(page,text);
  await peer.goto(page.url());await saved(peer,text);
  await fs.writeFile(gate,'open');
  await page.route('**'+endpoint,async route=>{
   try{
    const response=await route.fetch();
    held.resolve(await response.json());
    await release.promise;
    await route.fulfill({response});
   }catch(error){held.reject(error);throw error;}
  },{times:1});
  const timeout=setTimeout(()=>held.reject(Error('Missing message receipt')),12000);
  let packet;
  try{
   await at('#task-chat-form button[type=submit]').click();
   packet=await held.promise;
  }finally{clearTimeout(timeout);}
  check('只提交一次真实追问，服务已受理，浏览器仍在等待回执',
    packet.submission.task_id===first&&packet.submission.request_id===writes[0].request_id&&
    packet.submission.content===text&&await page.evaluate(()=>taskMessagePending().sending&&!taskMessagePending().edited));
  await peer.locator('#task-chat-input').fill(peerText);await saved(peer,peerText);
  await page.bringToFront();
  await at('#chat-draft-status [data-chat-draft-review]').click();
  await at('#chat-draft-merge').click();
  const result=at('#chat-draft-result');
  await result.fill('新的合并稿');await result.fill(text);
  await at('#chat-draft-apply').click();await at('#chat-draft-dialog').waitFor({state:'hidden'});
  await saved(page,text);
  check('合并稿与原消息同文，仍记录为独立编辑且不改变原请求编号',
    await page.evaluate(id=>taskMessagePending()?.edited&&JSON.parse(sessionStorage.getItem(taskMessageKey())).edited&&
      taskMessagePending().payload.request_id===id,writes[0].request_id));
  release.resolve();await page.waitForFunction(()=>!taskMessagePending());
  await waitForCompletedTurn(2);
  const correct=async()=>page.evaluate(({first,text})=>{
   const r=readChatDraft(),tab=readChatDraftTab(r.scope),shared=readSharedChatDraft(r.scope);
   return state.detail?.conversation?.id===first&&tab.text===text&&shared.text===text&&r.text===text&&
     tab.base===shared.token&&r.base===shared.token&&sessionStorage.getItem(taskMessageKey())===null;
  },{first,text});
  check('迟到回执只清理发送记录，未清空本页和共享合并稿',await correct()&&await editor.inputValue()===text);
  await page.reload();await saved(page,text);await editor.waitFor();
  await capture('merged-after-receipt');
  check('刷新后仍可继续同文合并稿，原任务只有两轮且没有再次提交',
    await correct()&&await editor.inputValue()===text&&writes.length===1&&
    await page.evaluate(()=>state.detail.conversation.turns.length===2&&state.detail.conversation.turns[1].status==='SUCCEEDED'));
  check('另一个标签页仍保留自己的输入，未发生异常',await peer.locator('#task-chat-input').inputValue()===peerText&&!errors.length);
 }finally{release.resolve();await peer.close();}
}).catch(error=>{console.error(error);process.exitCode=1;});
