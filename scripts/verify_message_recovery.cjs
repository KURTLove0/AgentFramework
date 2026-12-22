'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('message-recovery',async({page,at,editor,first,endpoint,check,settle,capture,active,gate,fs,sizes,geometry})=>{
  await fs.writeFile(gate,'ready');
  const send=at('#task-chat-form button[type=submit]'),review=at('#task-message-review'),resolve=at('#task-message-resolve');
  const abandon=at('#task-message-abandon'),confirm=at('#task-message-abandon-confirm'),back=at('#task-message-abandon-back');
  const retry=at('#task-message-retry'),cleanup=at('#task-message-cleanup');
  const task='/api/tasks/'+first,receipts=task+'/message-submissions/';
  const writes=[],abandonments=[];
  page.on('request',request=>{
    if(request.method()!=='POST')return;
    const path=new URL(request.url()).pathname;
    if(path===endpoint)writes.push(request.postDataJSON());
    if(path.startsWith(receipts)&&path.endsWith('/abandon'))abandonments.push({path,body:request.postDataJSON()});
  });
  const ready=async count=>{
    await page.waitForFunction(n=>{
      const c=state.detail?.conversation;
      return !state.busy&&c?.turns.length===n&&c.turns.at(-1).reply&&!c.active&&!taskMessagePending();
    },count,{timeout:30000});
    await settle();
  };
  const snapshot=()=>page.evaluate(async path=>(await api(path)).conversation,task);
  const submit=async text=>{await editor.fill(text);await send.click();};
  const replaceOnce=(path,change)=>page.route('**'+path,async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:change(await response.json())});
  },{times:1});

  // Let the service accept each message, then corrupt only the browser response.
  const before=await snapshot(),original='请标出需要升级的交付风险。';
  await replaceOnce(endpoint,packet=>({...packet,conversation:before}));
  await submit(original);await review.waitFor();
  check('同一任务的旧快照不能确认新消息，原文仍保留',await editor.inputValue()===original&&await send.isDisabled()&&await resolve.isHidden());
  for(const [field,value,label] of [['turn',999,'轮次'],['run_id',first,'运行编号'],['content','同编号下的另一条消息','原文']]){
    const path=receipts+writes[0].request_id;
    await replaceOnce(path,packet=>({...packet,submission:{...packet.submission,[field]:value}}));
    const response=page.waitForResponse(r=>new URL(r.url()).pathname===path);
    await review.click();await response;await review.waitFor();await settle();
    check('核对回执的'+label+'与对话不符时不允许结束核对',await resolve.isHidden()&&await abandon.isHidden()&&await retry.isHidden()&&await editor.inputValue()===original&&await send.isDisabled());
  }
  await review.click();await resolve.click();await ready(2);
  check('重新核对正确回执后只清除已提交的草稿',writes.length===1&&await editor.inputValue()===''&&await active()==='task-chat-input');

  const second='列出每项风险的负责人。',later='还需确认交付地点。';
  await replaceOnce(endpoint,packet=>({...packet,submission:{...packet.submission,request_id:writes[0].request_id}}));
  await submit(second);await review.waitFor();
  check('发送响应中的编号不匹配时保留原稿',await editor.inputValue()===second&&await send.isDisabled());
  await editor.fill(later);await review.click();await resolve.click();await ready(3);
  check('核对成功后保留后续编辑，未重复发送',await editor.inputValue()===later&&await send.isEnabled()&&writes.length===2);

  const miss=async(text,draft)=>{
    await page.route('**'+endpoint,route=>route.abort('failed'),{times:1});
    await submit(text);await review.waitFor();
    const payload=writes.at(-1);
    await editor.fill(draft);await review.click();await abandon.waitFor();
    check('查不到“'+text+'”的回执时可选重试或放弃',await retry.isVisible()&&await send.isDisabled()&&await editor.inputValue()===draft&&payload.content===text);
    return payload;
  };
  // Deliver the exact request that failed to reach the service on its first attempt.
  const deliver=payload=>page.evaluate(async({path,payload})=>{
    try{return (await api(path,payload)).submission;}
    catch(error){return error.status;}
  },{path:endpoint,payload});
  const discarded=await miss('将交付日期提前。',later);
  await abandon.click();await confirm.waitFor();await capture('confirm');
  await back.click();await abandon.waitFor();
  check('取消确认不会放弃或重发原消息',!abandonments.length&&writes.length===3&&await retry.isVisible()&&await editor.inputValue()===later);
  await abandon.click();await confirm.click();await ready(3);
  const action=abandonments[0];
  check('确认只提交原发送编号与版本',abandonments.length===1&&action.path===receipts+discarded.request_id+'/abandon'&&action.body.revision===discarded.revision&&Object.keys(action.body).length===1);
  check('放弃后可直接编辑并发送后来写的内容',await active()==='task-chat-input'&&await editor.inputValue()===later&&await send.isEnabled()&&await review.isHidden());
  check('放弃之后迟到的原提交返回冲突，未产生额外轮次',await deliver(discarded)===409&&(await snapshot()).turns.length===3);

  const lost=await miss('取消原定交付。','等待客户回复。');
  let saved;
  await page.route('**'+receipts+lost.request_id+'/abandon',async route=>{
    saved=await (await route.fetch()).json();
    await route.abort('failed');
  },{times:1});
  await abandon.click();await confirm.click();await review.waitFor();
  check('放弃已生效但回执丢失时保留待核对状态',saved?.abandoned?.task_id===first&&saved.abandoned.request_id===lost.request_id&&saved.abandoned.revision===lost.revision&&await send.isDisabled());
  await page.waitForFunction(()=>readChatDraft().sharedSaved);
  await page.reload();await review.waitFor();await review.click();await abandon.waitFor();
  check('刷新后继续处理放弃结果，不把原消息当成待重发的草稿',await retry.isHidden()&&await send.isDisabled());
  await abandon.click();await confirm.click();await ready(3);
  const repeated=await snapshot();
  check('刷新后可重复确认放弃，既不推进版本也不重发',abandonments.length===3&&abandonments[2].body.revision===lost.revision&&repeated.revision===saved.detail.conversation.revision&&repeated.turns.length===3&&writes.length===5&&await send.isEnabled()&&await editor.inputValue()==='等待客户回复。');

  const raced=await miss('确认各方的时间。',later);
  let accepted;
  await page.route('**'+receipts+raced.request_id+'/abandon',async route=>{
    accepted=await deliver(raced);
    await route.continue();
  },{times:1});
  await abandon.click();await confirm.click();await resolve.waitFor();await capture('accepted');
  check('确认放弃前刚被接收的消息会提示返回对话',accepted?.request_id===raced.request_id&&await retry.isHidden()&&await abandon.isHidden()&&await editor.inputValue()===later);
  await resolve.click();await ready(4);
  const completed=await snapshot();
  check('已接收的原消息只执行一轮，后续草稿仍可发送',completed.turns.length===4&&completed.turns[3].run_id===accepted.run_id&&completed.turns[3].content===raced.content&&!completed.turns[3].cancelled_queue&&await editor.inputValue()===later&&await send.isEnabled());

  await page.evaluate(()=>{
    const key=taskMessageKey(),remove=Storage.prototype.removeItem;
    window.restoreRemoval=()=>{Storage.prototype.removeItem=remove;};
    Storage.prototype.removeItem=function(name){
      if(this===sessionStorage&&name===key)throw Error('无法移除发送记录');
      return remove.call(this,name);
    };
  });
  const sent=writes.length;
  await send.click();await cleanup.waitFor();await ready(5);
  check('清理失败时已确认的消息不会再次要求核对',await review.isHidden()&&await editor.inputValue()===''&&await page.evaluate(()=>!!sessionStorage.getItem(taskMessageKey())));
  await submit('补充收货人名单。');await ready(6);await cleanup.waitFor();
  check('清理失败期间仍可发送下一条消息',writes.length===sent+2&&writes.at(-1).content==='补充收货人名单。'&&await editor.inputValue()==='');
  await page.evaluate(()=>window.restoreRemoval());
  await page.waitForFunction(()=>readChatDraft().sharedSaved);
  await page.reload();await cleanup.waitFor();await ready(6);
  check('可写入时用已处理标记替换旧原文，刷新不恢复已确认的请求',
    await review.isHidden()&&await page.evaluate(()=>!sessionStorage.getItem(taskMessageKey()).includes('收货人名单')));
  await editor.fill(later);await cleanup.click();await cleanup.waitFor({state:'hidden'});await settle();
  check('重试清理只清除本地记录，不重发也不清空新草稿',writes.length===sent+2&&await page.evaluate(()=>sessionStorage.getItem(taskMessageKey())===null)&&await editor.inputValue()===later&&await send.isEnabled());

  const long='<img src=x> '+'交付条件'.repeat(220)+'\n确认时间';
  await page.route('**'+endpoint,route=>route.abort('failed'),{times:1});
  await submit(long);await review.click();await abandon.click();await back.waitFor();
  const originalText=at('#task-message-original');
  check('放弃前默认聚焦取消，原文按纯文本显示',await active()==='task-message-abandon-back'&&await originalText.textContent()===long&&!await originalText.locator('img').count());
  await originalText.focus();
  const top=await originalText.evaluate(el=>{el.scrollTop=(el.scrollHeight-el.clientHeight)/2;return el.scrollTop;});
  await page.evaluate(()=>render());await settle();
  check('重绘保留长消息的核对位置和焦点',top>0&&await active()==='task-message-original'&&await originalText.evaluate((el,top)=>Math.abs(el.scrollTop-top)<2,top));
  await page.keyboard.press('Escape');await abandon.waitFor();
  check('Esc 返回原操作，保留待核对状态',await active()==='task-message-abandon'&&await retry.isVisible()&&await send.isDisabled());
  for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
    await sizes(width,theme,scale);
    const measure=()=>page.evaluate(()=>{
      const panel=document.querySelector('#task-message-status'),nodes=[panel,...panel.querySelectorAll('button,#task-message-original')];
      return document.documentElement.scrollWidth<=innerWidth+1&&nodes.every(el=>el.scrollWidth<=el.clientWidth+1)&&
        [...panel.querySelectorAll('button')].every(el=>el.clientHeight>=40&&parseFloat(getComputedStyle(el).fontSize)>=parseFloat(getComputedStyle(document.documentElement).fontSize)*.8);
    });
    const choices=await measure();
    await abandon.press('Enter');await confirm.waitFor();await settle();
    const details=await measure();
    geometry.push({width,theme,scale,choices,details});
    check([width,theme,scale].join(' / ')+' 核对和确认时文字、按钮可读且无横向溢出',choices&&details);
    if(width===1024&&theme==='dark'&&scale==='200%')await capture('confirm-large');
    await back.click();await abandon.waitFor();
  }
  await sizes(1024,'light','100%');
  await abandon.click();await confirm.click();await ready(6);
  check('放弃未到达的消息时，未经改写的原稿也完整保留',await editor.inputValue()===long&&await send.isEnabled()&&await active()==='task-chat-input');

  // A retry uses the source turn as its identity and never owns the composer.
  await fs.writeFile(gate,'fail-dispatch');
  const failed='补充当前交付批次。',retryTurn=at('#chat-retry-7'),retryPath=endpoint+'/7/retry';
  await submit(failed);await retryTurn.waitFor();
  await fs.writeFile(gate,'ready');
  await editor.fill(failed);
  let old;
  await page.route('**'+retryPath,async route=>{old=route.request().postDataJSON();await route.abort('failed');},{times:1});
  await retryTurn.click();await review.click();await abandon.click();await confirm.click();
  await page.waitForFunction(()=>!taskMessagePending());
  const conflict=await page.evaluate(async({path,old})=>{
    try{await api(path,old);return false;}catch(error){return error.status===409;}
  },{path:retryPath,old});
  check('放弃未送达的失败轮次重试后，旧请求失效且同文草稿保留',conflict&&await retryTurn.isEnabled()&&await editor.inputValue()===failed);
  await page.route('**'+retryPath,async route=>{await route.fetch();await route.abort('failed');},{times:1});
  await retryTurn.click();await review.click();await resolve.click();await ready(8);
  const recovered=await snapshot();
  check('重新发起重试后只读核对关联轮次，输入区的同文草稿不被清空',
    recovered.turns[6].retried_by===8&&recovered.turns[7].retry_of===7&&recovered.turns[7].content===failed&&await editor.inputValue()===failed&&await send.isEnabled());
}).catch(error=>{console.error(error);process.exitCode=1;});
