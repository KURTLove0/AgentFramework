/* Two independent tabs edit one follow-up in a disposable mock conversation. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-merge',async({
  page,at,editor,first,endpoint,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs
})=>{
  const field=name=>at('#chat-draft-'+name);
  const dialog=field('dialog'),merge=field('merge'),local=field('local'),remote=field('remote');
  const result=field('result'),insert=field('insert'),append=field('append'),apply=field('apply'),undo=field('undo');
  const review='#chat-draft-status [data-chat-draft-review]';
  const send=at('#task-chat-form button[type=submit]'),inbox=at('#draft-inbox-dialog');
  const token='【本页待补】',snippet='复核 📦 温控记录。\n保留  双空格 & <img id=merge-markup>。';
  const localLine='本页的复检清单 03 号';
  const mine='本页草稿｜周一交付 📝\n'+token+'\n'+localLine+'\n'+
    Array.from({length:45},(_,i)=>'第 '+(i+1)+' 批次核对库位、联系人与预计送达时间。').join('\n')+'\n本页末行。';
  const theirs='共享草稿｜周三检查 🗂️\n'+snippet+'\n'+
    Array.from({length:42},(_,i)=>'检查项目 '+(i+1)+'，记录质检人员与交接时间。').join('\n')+
    '\n'+'LongReference_'.repeat(18)+'\n共享末行。';
  const requests=[],posted=[],otherErrors=[];
  const other=await page.context().newPage();
  other.setDefaultTimeout(10000);
  other.on('pageerror',error=>otherErrors.push(error.message));
  for(const tab of [page,other])tab.on('request',request=>{
    const path=new URL(request.url()).pathname;
    requests.push(request.url()+' '+(request.postData()||''));
    if(request.method()==='POST'&&path===endpoint)posted.push(request.postDataJSON());
  });
  const read=()=>page.evaluate(async id=>(await api('/api/tasks/'+id)).conversation,first);
  const saved=(tab,text)=>tab.waitForFunction(text=>{
    const draft=readChatDraft();
    return draft?.tabSaved&&draft.sharedSaved&&!draft.saving&&draft.text===text;
  },text);
  const snapshot=tab=>tab.evaluate(()=>{
    const scope=taskChatScope();
    return {tab:readChatDraftTab(scope),shared:readSharedChatDraft(scope)};
  });
  const press=async button=>{await button.press('Enter');await settle();};
  const select=async(el,start,end=start)=>el.evaluate((node,[start,end])=>{
    node.focus();node.setSelectionRange(start,end,start===end?'none':'backward');
  },[start,end]);
  const caret=offset=>result.evaluate((node,offset)=>node===document.activeElement&&
    node.selectionStart===offset&&node.selectionEnd===offset,offset);
  const openReview=async()=>{
    await at(review).waitFor();
    await press(at(review));await dialog.waitFor();
    await local.waitFor();await remote.waitFor();
  };
  const begin=async()=>{
    await press(merge);
    await result.waitFor();
    await settle();
  };
  const screens=[
    [1440,900,'light','100%'],[1440,900,'dark','200%'],
    [1024,600,'light','100%'],[1024,600,'dark','100%'],
    [1024,600,'light','200%'],[1024,600,'dark','200%']
  ];
  const layout=async(stage,width,height,theme,scale)=>{
    const metrics=await dialog.evaluate(d=>{
      const visible=node=>node.getClientRects().length>0;
      const controls=[...d.querySelectorAll('button,textarea')].filter(visible);
      const rect=node=>node.getBoundingClientRect();
      const inside=node=>{
        const r=rect(node);
        return r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
      };
      const id=node=>node.id||node.innerText||node.className||node.nodeName;
      const buttons=controls.filter(node=>node.tagName==='BUTTON');
      const areas=controls.filter(node=>node.tagName==='TEXTAREA');
      const obscured=node=>{
        const r=rect(node);
        const body=node.closest('.dialog-body')?.getBoundingClientRect();
        if(body&&(r.top<body.top-1||r.bottom>body.bottom+1))return true;
        return !inside(node)||!node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      };
      const hidden=controls.filter(obscured).map(id);
      const overflow=[d,...controls,...d.querySelectorAll('.dialog-foot,.dialog-body,.dialog-head')]
        .filter(node=>node.scrollWidth>node.clientWidth+2).map(id);
      const target=d.querySelector('#chat-draft-result');
      return {inside:inside(d),hidden,overflow,theme:document.documentElement.dataset.theme,
        scale:parseFloat(getComputedStyle(document.documentElement).fontSize),controls:controls.map(id),
        heights:areas.map(el=>el.clientHeight),long:areas.every(el=>el.scrollHeight>el.clientHeight),
        atEnd:target.selectionStart===target.value.length&&target.scrollTop+target.clientHeight>=target.scrollHeight-2,
        minButton:Math.min(...buttons.map(button=>rect(button).height))};
    });
    geometry.push({stage,width,height,theme,scale,metrics});
    await capture(['merge',stage,width,height,theme,scale.slice(0,-1)].join('-'));
    const required=stage==='compare'?['local','remote','merge','return','save','adopt']:
      ['remote','view-local','view-remote','insert','append','result','undo','apply','back'];
    const ok=metrics.inside&&!metrics.hidden.length&&!metrics.overflow.length&&metrics.heights.length===2&&
      metrics.long&&Math.min(...metrics.heights)>=60&&metrics.theme===theme&&metrics.scale===(scale==='200%'?32:16)&&
      (stage==='compare'||metrics.atEnd)&&required.every(id=>metrics.controls.includes('chat-draft-'+id));
    if(!ok)console.error(stage,width,height,theme,scale,metrics);
    check([width+'×'+height,theme,scale,stage==='compare'?'原稿对照':'合并编辑'].join(' ')+' 两栏长文可读，所有操作直接可见且无横向溢出',ok);
  };
  try{
    const initial=await read();
    await editor.fill(mine);await saved(page,mine);
    await other.goto(page.url());const peer=other.locator('#task-chat-input');await peer.waitFor();
    check('另一标签页从同一任务的共享草稿开始编辑',await peer.inputValue()===mine);
    await peer.fill(theirs);await saved(other,theirs);
    await page.bringToFront();await at(review).waitFor();
    const before=await snapshot(page),peerBefore=await snapshot(other);
    const unchanged=async()=>same(await snapshot(page),before)&&same(await snapshot(other),peerBefore)&&
      await editor.inputValue()===mine&&await peer.inputValue()===theirs&&!posted.length;
    check('两页原文各自保留，只有后编辑的版本成为共享草稿',before.tab.text===mine&&peerBefore.tab.text===theirs&&
      before.tab.base!==before.shared.token&&peerBefore.tab.base===before.shared.token&&before.shared.text===theirs&&await unchanged());
    await openReview();
    check('冲突核对按原顺序完整展示只读的本页稿与共享稿',await local.inputValue()===mine&&
      await remote.inputValue()===theirs&&await local.evaluate(el=>el.readOnly)&&await remote.evaluate(el=>el.readOnly)&&
      await merge.isEnabled()&&await result.isHidden()&&await unchanged());
    for(const screen of screens){
      const [width,height,theme,scale]=screen;
      await sizes(width,theme,scale,height);
      await layout('compare',...screen);
      await begin();
      await layout('edit',...screen);
      if(screen!==screens.at(-1))await press(field('back'));
    }
    check('默认显示共享原文，合并区从本页全文开始且光标位于结尾',await remote.isVisible()&&
      await local.isHidden()&&await result.isEditable()&&await result.inputValue()===mine&&await caret(mine.length));
    await press(field('back'));
    check('未修改合并稿时可直接返回对照，不触发放弃确认',await merge.isVisible()&&await field('discard').isHidden()&&
      await result.isHidden()&&await unchanged());
    await begin();
    await select(remote,0);await select(result,mine.indexOf(token));
    await press(insert);
    const interim=mine.replace(token,theirs+token);
    check('原文无选区时完整插入共享稿，不附加换行或覆盖两份原稿',await result.inputValue()===interim&&await unchanged());
    await press(undo);
    check('撤销插入恢复此前的合并稿和插入位置，两份原文独立保留',
      await result.inputValue()===mine&&await caret(mine.indexOf(token))&&await unchanged());
    await press(insert);
    check('撤销后可按同一位置重新插入整篇原文',await result.inputValue()===interim);
    await press(field('back'));await field('keep').waitFor();
    check('改过的合并稿返回时需确认放弃，两份原稿均未变动',await field('discard').isVisible()&&await unchanged());
    await press(field('keep'));
    check('继续编辑恢复刚插入的合并稿',await result.inputValue()===interim&&await result.isVisible()&&
      await active()==='chat-draft-result'&&await field('discard').isHidden());
    await press(field('back'));await press(field('discard'));
    check('明确放弃后返回原文对照，不写入草稿也不发消息',await local.isVisible()&&await remote.isVisible()&&
      await local.inputValue()===mine&&await remote.inputValue()===theirs&&await result.isHidden()&&await unchanged());
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
    await settle();
    check('退出核对后冲突与编辑内容仍保留',await at(review).isVisible()&&await unchanged());

    // Applying a merge while conversation search is open should return to
    // the visible composer in short windows, where the two normally alternate.
    await sizes(1440,'light','100%',900);
    await press(at('#task-search-toggle'));
    await at('#task-search-input').fill('交付');
    await page.waitForFunction(()=>taskSearchState()?.applied==='交付');
    await openReview();await begin();
    check('重开合并不带入已放弃的内容，只恢复当前两份原稿',await result.inputValue()===mine&&
      await remote.inputValue()===theirs&&await remote.isVisible()&&await caret(mine.length));

    const replaceAt=mine.indexOf(token),from=theirs.indexOf(snippet);
    await select(remote,from,from+snippet.length);
    await select(result,replaceAt,replaceAt+token.length);
    await page.waitForFunction(()=>document.getElementById('chat-draft-insert').textContent.startsWith('替换'));
    check('两侧都有选区时明确提示用所选文字替换',await insert.innerText()==='替换为所选文字');
    await insert.click();await settle();
    const partial=mine.replace(token,snippet);
    check('共享草稿反向选区可精确替换合并稿选区，保留换行、空格、表情和标签原文',
      await result.inputValue()===partial&&await caret(replaceAt+snippet.length)&&!await at('#merge-markup').count()&&await unchanged());
    await press(field('view-local'));
    check('切换到本页只读原稿时保留合并稿，两个来源不会混用',await local.isVisible()&&await remote.isHidden()&&
      await local.inputValue()===mine&&await result.inputValue()===partial&&await local.evaluate(el=>el.readOnly));
    const sourceStart=mine.indexOf(localLine);
    await select(local,sourceStart,sourceStart+localLine.length);
    await select(result,partial.length);await press(insert);
    const combined=partial+localLine;
    check('键盘插入所选本页原文不添加分隔符，光标位于插入内容末尾',
      await result.inputValue()===combined&&await caret(combined.length)&&await unchanged());
    await press(field('view-remote'));
    await select(remote,from,from+snippet.length);
    await select(result,0,5);
    await press(append);
    const appended=combined+'\n'+theirs;
    check('追加忽略两侧选区，在末尾另起一行放入当前共享稿全文',
      await result.inputValue()===appended&&await caret(appended.length)&&await unchanged());
    const suffix='\n最终核对后交付，保留双方的说明。';
    await page.keyboard.insertText(suffix);
    const final=appended+suffix;
    await refreshChat();
    check('合并稿计数包含表情和换行，使用与输入框相同的长度上限',
      (await field('count').innerText()).replaceAll(',','').includes(String(final.length)));
    check('合并区可继续手工编辑，后台刷新不替换对照原文和合并稿',await dialog.isVisible()&&
      await result.inputValue()===final&&await remote.inputValue()===theirs&&await local.inputValue()===mine&&await unchanged());
    await sizes(1024,'dark','200%',600);
    check('显式保存前原文、两页本地记录和共享版本均未改动',
      await unchanged()&&await result.inputValue()===final&&await apply.isEnabled()&&
      (await read()).revision===initial.revision);
    const selection=final.length-5;
    await select(result,selection,final.length);
    await result.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    const reading=field=>field.evaluate(el=>({start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,
      top:el.scrollTop,max:el.scrollHeight-el.clientHeight}));
    const merging=await reading(result);
    geometry.push({stage:'before-save',...merging});
    await apply.press('Enter');
    await dialog.waitFor({state:'hidden'});await saved(page,final);
    await other.locator(review).waitFor();await settle();
    const merged=await snapshot(page),peerAfter=await snapshot(other);
    check('保存合并稿只更新本页与共享副本，两者原文、版本和时间一致',
      merged.tab.text===final&&merged.shared.text===final&&merged.tab.base===merged.shared.token&&
      merged.shared.token!==before.shared.token&&merged.tab.updated_at===merged.shared.updated_at&&
      Number.isSafeInteger(merged.shared.updated_at)&&merged.shared.updated_at>=before.shared.updated_at);
    check('另一页通过共享存储收到合并版本，自己的未发送输入保持不变',
      await peer.inputValue()===theirs&&same(peerAfter.tab,peerBefore.tab)&&same(peerAfter.shared,merged.shared));
    check('短窗保存后关闭查找并回到可编辑且可见的原对话输入区',await editor.inputValue()===final&&
      await active()==='task-chat-input'&&await at('#task-search-input').isHidden()&&await at(review).isHidden()&&
      await editor.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return r.top>=document.querySelector('.topbar').getBoundingClientRect().bottom-1&&r.bottom<=innerHeight+1&&
          el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }));
    await capture('merge-saved');
    const returned=await reading(editor);
    geometry.push({stage:'after-save',...returned});
    if(returned.top+5<returned.max)console.error('合并稿尾部选区',returned);
    check('返回输入区保留原合并稿的反向选区且文末可见',returned.start===selection&&returned.end===final.length&&
      returned.direction==='backward'&&returned.top+5>=returned.max);

    await other.locator(review).press('Enter');await other.locator('#chat-draft-dialog').waitFor();
    check('另一页重新核对时可并排查看自己的原稿与已保存的完整合并稿',
      await other.locator('#chat-draft-local').inputValue()===theirs&&await other.locator('#chat-draft-remote').inputValue()===final);
    await other.keyboard.press('Escape');await other.locator('#chat-draft-dialog').waitFor({state:'hidden'});
    await page.bringToFront();await page.reload();
    await editor.waitFor();await saved(page,final);await settle();
    check('刷新仍取回同一合并稿，本页冲突已解除且不会再次保存',
      await editor.inputValue()===final&&await at(review).isHidden()&&same(await snapshot(page),merged)&&!posted.length);
    await sizes(1280,'light','100%',800);
    await page.evaluate(()=>navigate('workbench'));
    await at('#workbench-drafts').waitFor();
    await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&!state.busy);
    const [context]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/draft-context'),
      at('#workbench-drafts').press('Enter')
    ]);
    await context.finished();await inbox.waitFor();await settle();
    const row=inbox.locator('[data-draft-task="'+first+'"]');
    await row.waitFor();
    check('草稿箱只展示一条本任务记录，预览为已合并全文',await inbox.locator('[data-draft-task]').count()===1&&
      await at('#draft-inbox-body').textContent()===final&&await at('#draft-inbox-continue').isEnabled()&&
      await at('#draft-inbox-views').isHidden()&&!await at('#merge-markup').count());
    await capture('merge-inbox');
    await at('#draft-inbox-continue').press('Enter');
    await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&document.activeElement.id==='task-chat-input',first);
    const pending=await read();
    check('继续编辑不发送、不新增轮次，核对与草稿箱只在本机处理草稿正文',await editor.inputValue()===final&&
      pending.turns.length===1&&pending.revision===initial.revision&&!posted.length&&
      !requests.some(value=>value.includes('周一交付')||value.includes('周三检查')||value.includes('merge-markup')));

    // Opening the fixture gate permits exactly the explicit follow-up below.
    await fs.writeFile(gate,'open');
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&r.request().method()==='POST'),
      send.click()
    ]);
    const {submission,conversation}=await response.json();
    check('明确发送一次才提交合并稿，真实回执与请求编号、正文和轮次一致',
      response.ok()&&posted.length===1&&posted[0].content===final&&posted[0].revision===initial.revision&&
      submission.task_id===first&&submission.request_id===posted[0].request_id&&submission.content===final&&
      submission.turn===2&&submission.run_id===conversation.turns[1].run_id&&conversation.turns[1].content===final);
    await waitForCompletedTurn(2);await refreshChat();await saved(page,'');
    await other.waitForFunction(()=>readSharedChatDraft(taskChatScope()).text==='');
    const complete=await read(),clean=await snapshot(page);
    check('第二轮模拟任务执行完成，已发送的合并稿从本页和共享草稿中清除',
      complete.turns.length===2&&complete.turns[1].status==='SUCCEEDED'&&complete.turns[1].content===final&&posted.length===1&&
      await editor.inputValue()===''&&clean.tab.text===''&&clean.shared.text===''&&
      await page.evaluate(()=>!taskMessagePending()&&sessionStorage.getItem(taskMessageKey())===null));
    check('发送完成仍保留另一标签页原稿，另一页无未捕获异常',
      await peer.inputValue()===theirs&&same((await snapshot(other)).tab,peerBefore.tab)&&!otherErrors.length);
  }finally{await other.close();}
});
