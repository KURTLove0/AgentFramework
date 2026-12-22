'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-activity',async({page,at,first,endpoint,editor,append,refreshChat,settle,check,sizes,capture})=>{
  const field=id=>at('#draft-inbox-'+id);
  const dialog=field('dialog'),body=field('body'),resume=field('continue');
  const choice=name=>at('[data-draft-view="'+name+'"]');
  const context='/api/draft-context',writes=[],reads=[];
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname===context)reads.push(request.postDataJSON());
    else if(request.method()==='POST')writes.push(url.pathname);
  });
  const command=async()=>{
    await page.keyboard.press('Control+k');
    await at('#command-input').fill('消息草稿');
    await page.waitForFunction(()=>state.commandItems[state.commandIndex]?.key==='command:message-drafts');
    await at('#command-input').press('Enter');await dialog.waitFor();await settle();
  };
  await command();
  check('空草稿箱不请求任何任务名称',await field('empty').isVisible()&&!reads.length&&!writes.length);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});

  const queued='更新原始批次',editing='未保存的排队修改 <b>批次二</b>',lost='请核对出库时间',draft='接下来确认入库记录';
  await append(queued);await refreshChat();
  await at('#chat-turn-2 [data-queue-edit]').click();await at('#queue-edit-input').fill(editing);
  await page.keyboard.press('Escape');await at('.queue-edit-notice').waitFor();
  await page.route('**'+endpoint,r=>r.abort('failed'),{times:1});
  await editor.fill(lost);await at('#task-chat-form button[type=submit]').click();
  await at('#task-message-review').waitFor();await editor.fill(draft);
  await page.waitForFunction(()=>readChatDraft().sharedSaved);
  await page.evaluate(()=>navigate('workbench'));
  await at('#workbench-drafts').waitFor();await page.reload();await at('#workbench-drafts').waitFor();
  writes.length=0;
  await command();await page.waitForFunction(()=>!document.getElementById('draft-inbox-continue').disabled);
  check('页面重载后合并同一任务的草稿、发送记录和排队修改',
    await at('[data-draft-task]').count()===1&&await body.textContent()===draft&&
    await choice('pending').isVisible()&&await choice('queue').isVisible());
  await field('review').click();
  check('只看待核对时优先显示待确认的原消息',await body.textContent()===lost&&await choice('pending').getAttribute('aria-pressed')==='true');
  await choice('queue').click();
  check('可以预览具体排队修改，保留字面标签',await body.textContent()===editing&&!await body.locator('b').count());
  await sizes(1024,'dark','200%',600);await capture('pending-larger');
  check('短窗口大字号可到达版本按钮、正文与继续操作',await dialog.evaluate(d=>{
    const body=d.querySelector('#draft-inbox-body'),box=body.getBoundingClientRect(),foot=d.querySelector('.dialog-foot').getBoundingClientRect();
    return box.height>=60&&box.bottom<=foot.top+1&&foot.bottom<=innerHeight&&d.scrollWidth<=d.clientWidth+1&&
      [...d.querySelectorAll('[data-draft-view]')].every(el=>el.getBoundingClientRect().bottom<=box.top);
  }));
  await sizes(1280,'light','100%');
  await resume.click();
  await page.waitForFunction(()=>document.activeElement.matches('.queue-edit-notice [data-queue-edit]'));
  check('返回排队修改只定位原入口，未提交修改',!await at('#queue-edit-dialog').isVisible()&&await editor.inputValue()===draft&&!writes.length);
  await page.goBack();await dialog.waitFor();await page.waitForFunction(()=>!document.getElementById('draft-inbox-continue').disabled);
  check('后退时恢复核对筛选和查看的版本',await body.textContent()===editing&&await field('review').getAttribute('aria-pressed')==='true');
  await choice('pending').click();await resume.click();
  await page.waitForFunction(()=>document.activeElement.id==='task-message-review');
  check('重新定位发送记录不重发、不替换后写的内容',
    await editor.inputValue()===draft&&await at('#task-message-original').textContent()===lost&&!writes.length);
  await page.goBack();await dialog.waitFor();await choice('draft').click();

  const remote='另一页更改了草稿';
  const second=await page.context().newPage();
  try{
    await second.goto(new URL('#/runs/'+first,page.url()).href);
    await second.locator('#task-chat-input').fill(remote);
    await second.waitForFunction(value=>readChatDraft().sharedSaved&&readChatDraft().text===value,remote);
  }finally{await second.close();await page.bringToFront();}
  await page.waitForFunction(()=>document.getElementById('draft-inbox-status').textContent.includes('有更新'));
  check('共享副本变更时保留正在阅读的原文，阻止按旧版本继续',await body.textContent()===draft&&await resume.isDisabled());
  await field('refresh').click();await choice('shared').click();
  check('显式刷新后可同时核对本页、共享、发送和排队版本',await body.textContent()===remote&&await at('[data-draft-view]').count()===4);
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('clipboard unavailable');};});
  await field('copy').click();
  check('复制失败允许手动复制，只选中当前这份正文',await page.evaluate(()=>getSelection().toString())===remote);
  await page.evaluate(()=>{
    navigator.clipboard.writeText=()=>new Promise(resolve=>{window.finishDraftCopy=resolve;});
  });
  await field('copy').click();await choice('pending').click();await page.evaluate(()=>finishDraftCopy());await settle();
  check('迟到的复制回执不确认另一份内容',await body.textContent()===lost&&!(await field('feedback').innerText()).includes('已复制'));

  await page.evaluate(()=>{
    const fetchOriginal=window.fetch;
    window.fetch=async(url,options)=>{
      if(!String(url).startsWith('/api/draft-context'))return fetchOriginal(url,options);
      window.fetch=fetchOriginal;
      const response=await fetchOriginal(url,{...options,signal:undefined});
      return new Promise(resolve=>{window.finishDraftRead=()=>resolve(response);});
    };
  });
  await field('refresh').click();await page.waitForFunction(()=>!!window.finishDraftRead);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  await page.evaluate(()=>finishDraftRead());await settle();
  check('关闭后清空原文，迟到的名称读取不会重开窗口',await dialog.innerHTML()===''&&await dialog.isHidden());
  check('核对全过程只读取原任务名称，未触发任何消息写入',!writes.length&&reads.length>0&&
    reads.every(value=>JSON.stringify(value)===JSON.stringify({task_ids:[first]})));
}).catch(error=>{console.error(error);process.exitCode=1;});
