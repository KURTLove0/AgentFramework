/* A real local service and browser. All conversations and sources are disposable. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reply-quote',async({
  page,at,editor,first,endpoint,append,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs
})=>{
  const task='/api/tasks/'+first,path=task+'/reply-quote';
  const field=name=>at('#reply-quote-'+name),trigger=n=>at('#task-reply-quote-'+n);
  const dialog=field('dialog'),text=field('text'),search=field('search'),preview=field('preview');
  const chat=field('chat'),create=field('task'),error=field('error');
  const form=at('#create-dialog'),goal=at('#task-goal');
  const selection=el=>el.evaluate(e=>({start:e.selectionStart,end:e.selectionEnd}));
  const payload=({number,run_id,checkpoint_version})=>({number,run_id,checkpoint_version});
  const quote=(n,body)=>'> 引用第 '+n+' 轮回复\n> '+body.split('\n').join('\n> ');
  const get=path=>page.evaluate(path=>api(path),path);
  const detail=()=>get(task);
  const sync=async n=>{
    await waitForCompletedTurn(n);
    await refreshChat();
    await trigger(n).waitFor();
    await page.waitForFunction(()=>!state.busy&&!taskMessagePending()&&!state.detail.conversation.active);
  };
  const setRange=async(start,end)=>{
    await text.focus();
    await text.evaluate((el,[start,end])=>el.setSelectionRange(start,end),[start,end]);
    await settle();
  };
  const waitDraft=async value=>{
    await page.waitForFunction(value=>{
      const d=readChatDraft();
      return d?.text===value&&d.tabSaved&&d.sharedSaved&&!d.saving;
    },value);
  };
  const apiPost=(request,target)=>request.method()==='POST'&&new URL(request.url()).pathname===target;
  const send=async number=>{
    // A freshly restored editor suppresses Enter during the IME safety window.
    await page.waitForFunction(()=>!taskChatUI.composing&&Date.now()-taskChatUI.compositionEnded>150&&!state.busy);
    await Promise.all([page.waitForRequest(req=>apiPost(req,endpoint)),editor.press('Enter')]);
    await sync(number);
  };
  const exchange=async(action,status=200)=>{
    const [response]=await Promise.all([page.waitForResponse(r=>apiPost(r.request(),path)),action()]);
    assert.equal(response.status(),status);
    await response.finished();
    await settle();
    return response.json();
  };
  const open=async n=>{
    const packet=await exchange(()=>trigger(n).press('Enter'));
    await text.waitFor();
    await page.waitForFunction(value=>document.querySelector('#reply-quote-text')?.value===value,packet.text);
    await settle();
    return packet;
  };
  const closed=async()=>{await dialog.waitFor({state:'hidden'});await settle();};
  const cancel=async()=>{await field('close').press('Enter');await closed();};
  const layout=async(width,height,theme,scale)=>{
    await sizes(width,theme,scale,height);
    const metrics=await dialog.evaluate(d=>{
      const inside=el=>{
        const r=el.getBoundingClientRect();
        return r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
      };
      const controls=['chat','task','close'].map(id=>d.querySelector('#reply-quote-'+id));
      const all=[d,...d.querySelectorAll('button,input,textarea,pre,.dialog-body,.dialog-foot')];
      return {inside:[d,...controls].every(inside),
        overflow:all.filter(el=>el.getClientRects().length&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className),
        rawHeight:d.querySelector('#reply-quote-text').clientHeight,
        previewHeight:d.querySelector('#reply-quote-preview').clientHeight};
    });
    geometry.push({width,height,theme,scale,...metrics});
    await capture('quote-'+width+'-'+height);
    check([width,height,theme,scale].join(' ')+' 原文和预览可读，操作区可见，无横向溢出',
      metrics.inside&&metrics.rawHeight>=64&&metrics.previewHeight>0&&!metrics.overflow.length);
  };

  const repeated='WMS [v2.3]',marker='<img id=quote-markup src=x>';
  const passage='华东仓 📦 '+repeated+' 请核对批次号。\n  第二批 14:30 交付，签收前再次确认。';
  const followup='请核对以下到货记录。\n'+passage+'\n'+repeated+' 应保留原版本。\n如有缺件，请在签收单上单独注明。';
  const status=await append(followup);
  await refreshChat();
  check('已成功的首轮可引用，尚未执行的追问没有引用入口',status==='QUEUED'&&
    await trigger(1).getAttribute('data-chat-quote')==='1'&&!await trigger(2).count());
  await fs.writeFile(gate,'ready');await sync(2);
  const tail='最后一批货物已签收 🧾';
  const long='跨区域签收记录\n'+marker+'\n'+'请核对运输批次、签收时间与质检结果。\n'.repeat(125)+tail;
  await append(long);await sync(3);
  const original=await detail(),[one,two,three]=original.conversation.turns;
  const body=two.reply.content,start=body.indexOf(passage),end=start+passage.length;
  assert.ok(start>=0&&three.reply.content.length>2000);
  const workspace=await page.evaluate(()=>state.workspaceId);
  const checks=[],sends=[],starts=[],edits=[],lookups=[];
  page.on('request',req=>{
    if(apiPost(req,path))checks.push({payload:req.postDataJSON(),workspace:req.headers()['x-agent-workspace'],
      scoped:!!req.headers()['x-agent-token']});
    if(apiPost(req,endpoint))sends.push(req.postDataJSON());
    if(apiPost(req,'/api/tasks'))starts.push(req.postDataJSON());
    if(apiPost(req,'/api/task-draft'))edits.push(req.postDataJSON());
    if(apiPost(req,task+'/reply-references'))lookups.push(req.postDataJSON());
  });

  const draft='请先保留这一段。🌱\n草稿中已选中的内容仍须保留。';
  await editor.fill(draft);await waitDraft(draft);
  await editor.evaluate(el=>el.setSelectionRange(2,8,'backward'));
  const selected=await open(2);
  check('键盘打开第二轮，按工作空间、任务和精确执行版本读取，未上送草稿或全文',checks.length===1&&
    same(checks[0],{payload:payload(two),workspace,scoped:true})&&selected.task_id===first&&
    same(payload(selected),payload(two))&&selected.has_sources===false&&selected.text===body);
  check('原文只读，默认逐行引用完整正文',
    await text.evaluate(el=>el.readOnly)&&await text.inputValue()===body&&await preview.textContent()===quote(2,body));
  await sizes(1440,'light','100%',900);
  await setRange(start,end);
  check('多行选段保留空格和表情，只在预览中出现所选文字',
    await preview.textContent()===quote(2,passage)&&await editor.inputValue()===draft);
  await layout(1440,900,'light','100%');
  await layout(1024,768,'dark','200%');
  await layout(1024,600,'light','100%');
  await sizes(1280,'light','100%');
  await field('all').click();await settle();
  check('恢复全文时不丢失原文换行',await preview.textContent()===quote(2,body));
  const find=async query=>{await search.fill(query);await search.press('Enter');await settle();};
  await find(repeated);
  const firstMatch=await selection(text);
  check('特殊字符按字面查找，可直接引用第一处匹配',firstMatch.start===body.indexOf(repeated)&&
    firstMatch.end-firstMatch.start===repeated.length&&await preview.textContent()===quote(2,repeated));
  await search.press('Enter');await settle();
  check('再次按 Enter 前往第二处匹配，查找不会发送消息', (await selection(text)).start===body.lastIndexOf(repeated)&&
    !sends.length&&!starts.length&&await editor.inputValue()===draft);
  await find('未找到的货物编号 0514');
  check('搜索无匹配时不能误带入之前的选段或全文',
    await chat.isDisabled()&&await create.isDisabled()&&checks.length===1);
  await setRange(start,end);
  check('无匹配后手动选段恢复操作',await chat.isEnabled()&&await create.isEnabled()&&
    await preview.textContent()===quote(2,passage));
  await find('未找到的货物编号 2310');
  await field('all').click();await settle();
  check('无匹配后明确选择全文可恢复完整预览和操作',
    await preview.textContent()===quote(2,body)&&await chat.isEnabled()&&await create.isEnabled());
  await text.focus();await page.keyboard.press('Escape');await closed();
  check('Esc 取消恢复原操作焦点，草稿及原选区未改写',
    await active()==='task-reply-quote-2'&&await editor.inputValue()===draft&&
    same(await selection(editor),{start:2,end:8})&&checks.length===1);

  // The two target fields have different limits. Neither may truncate a quote.
  await open(3);
  check('长回复中的 HTML 字符串按原文预览，不创建对应的图片元素',
    (await preview.textContent()).includes(marker)&&!await dialog.locator('img').count());
  check('长回复可用于追问，超过新目标上限时禁止带入新任务',
    await preview.textContent()===quote(3,three.reply.content)&&await chat.isEnabled()&&await create.isDisabled());
  await find(tail);
  check('长回复末尾可被定位，选段后新建任务重新可用',await preview.textContent()===quote(3,tail)&&
    (await selection(text)).start===three.reply.content.indexOf(tail)&&await create.isEnabled());
  await cancel();
  const exact='余'.repeat(16000-quote(2,passage).length-4);
  await editor.fill(exact+'多');await waitDraft(exact+'多');await open(2);await setRange(start,end);
  check('原草稿、引用前缀与换行均计入 16000 字输入上限，超长不截断',
    await chat.isDisabled()&&await create.isEnabled()&&await editor.inputValue()===exact+'多');
  await cancel();await editor.fill(exact);await waitDraft(exact);await open(2);await setRange(start,end);
  check('含多行表情的选段恰好填满追问框时仍可带入',await chat.isEnabled());
  await cancel();await editor.fill(draft);await waitDraft(draft);

  // Simulate lost and mismatched reads. A retry may only reread the source.
  const fail=async status=>page.route('**'+path,route=>route.fulfill({
    status,contentType:'application/json',body:JSON.stringify({error:'请重新核对这一轮回复。'})
  }),{times:1});
  await fail(503);
  await exchange(()=>trigger(2).click(),503);
  await field('retry').waitFor();
  check('读取失败可重试且没有预填内容',await error.isVisible()&&await editor.inputValue()===draft&&
    !await form.isVisible()&&!sends.length&&!starts.length);
  await exchange(()=>field('retry').click());
  await text.waitFor();
  check('重新读取同一轮只恢复预览',same(checks.at(-1).payload,payload(two))&&
    await text.inputValue()===body&&await editor.inputValue()===draft);
  await fail(409);
  await exchange(()=>create.click(),409);
  await error.waitFor();await field('retry').waitFor();
  check('带入任务前回复版本变化时不打开任务表单，也不修改输入',
    await dialog.isVisible()&&await form.isHidden()&&await editor.inputValue()===draft&&
    same(checks.at(-1).payload,payload(two))&&!starts.length&&!edits.length);
  await capture('quote-conflict');await cancel();
  await open(2);
  await page.route('**'+path,async route=>{
    const response=await route.fetch(),packet=await response.json();
    await route.fulfill({response,json:{...packet,run_id:one.run_id}});
  },{times:1});
  await exchange(()=>chat.click());await error.waitFor();
  check('复查误返回其他轮次的编号时拒绝插入',await dialog.isVisible()&&
    await editor.inputValue()===draft&&!sends.length);
  await cancel();

  // Hold a real reply after transport has completed, including across abort().
  const hold=async action=>{
    await page.evaluate(path=>{
      const original=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!==path)return original(url,options);
        window.fetch=original;
        const response=await original(url,{...options,signal:undefined});
        return new Promise(resolve=>{window.releaseQuote=()=>{delete window.releaseQuote;resolve(response);};});
      };
    },path);
    await action();await page.waitForFunction(()=>!!window.releaseQuote);
  };
  const release=async()=>{await page.evaluate(()=>releaseQuote());await settle();};
  await hold(()=>trigger(2).press('Enter'));
  await dialog.waitFor();await page.keyboard.press('Escape');await closed();
  await open(1);await release();
  check('取消后迟到的旧回复不会覆盖另一次打开的首轮预览',
    await text.inputValue()===one.reply.content&&await preview.textContent()===quote(1,one.reply.content)&&
    await editor.inputValue()===draft);
  await cancel();
  await open(2);await hold(()=>create.click());await page.keyboard.press('Escape');await closed();await release();
  check('确认期间取消，迟到结果不会弹出新任务或抢走焦点',
    await active()==='task-reply-quote-2'&&await form.isHidden()&&await dialog.isHidden()&&
    await editor.inputValue()===draft&&!starts.length&&!edits.length);
  await open(2);await hold(()=>chat.click());
  const changed='核对期间更新的输入，不能被引用覆盖。';
  await editor.evaluate((el,changed)=>{
    el.value=changed;el.dispatchEvent(new Event('input',{bubbles:true}));
  },changed);
  await waitDraft(changed);await release();
  check('复查期间原输入有变化，拒绝写入并保留新草稿',
    await error.isVisible()&&await editor.inputValue()===changed&&await page.evaluate(()=>taskChatDraft())===changed&&!sends.length);
  await cancel();
  check('只预览和取消不会标为已阅、标记回复或改写原对话',
    await page.evaluate(async({task,reads,marks})=>{
      const d=await api(task);
      return d.conversation.turns.length===3&&JSON.stringify(d.reply_reads)===JSON.stringify(reads)&&
        JSON.stringify(d.reply_marks)===JSON.stringify(marks);
    },{task,reads:original.reply_reads,marks:original.reply_marks}));

  // Quoting from a search result must reveal the composer and retain its draft.
  await editor.fill(draft);await waitDraft(draft);
  await editor.evaluate(el=>el.setSelectionRange(4,10));
  await at('#task-search-toggle').click();
  await at('#task-search-input').fill(repeated);
  await page.waitForFunction(()=>taskSearchState().matches.length>0);
  await open(2);await setRange(start,end);
  const block=quote(2,passage),expected=draft+'\n\n'+block+'\n\n';
  const pending=checks.length;
  await hold(()=>chat.press('Enter'));
  await chat.evaluate(el=>el.click());await settle();
  check('复查中重复激活仅请求一次，传入原轮次和执行版本',
    same(checks.slice(pending),[{payload:payload(two),workspace,scoped:true}])&&await editor.inputValue()===draft);
  await release();await closed();await waitDraft(expected);
  check('引用追加至草稿末尾，保留原选区文字，搜索收起并聚焦续写位置',
    await editor.inputValue()===expected&&await editor.isVisible()&&await active()==='task-chat-input'&&
    await at('#task-search-panel').isHidden()&&same(await selection(editor),{start:expected.length,end:expected.length}));
  check('带入引用不会自动发送、预建任务或改写服务端任务草稿',!sends.length&&!starts.length&&!edits.length);
  await capture('quote-draft');
  await page.reload();
  await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id&&!!document.getElementById('task-chat-input'),first);
  await settle();
  check('刷新后完整恢复追问草稿与多行选段',await editor.inputValue()===expected&&!sends.length);
  const question='请把这两批货物的签收安排合并。',message=expected+question;
  await editor.focus();await editor.evaluate(el=>el.setSelectionRange(el.value.length,el.value.length));
  await page.keyboard.insertText(question);
  await send(4);
  const next=await detail();
  check('手动按 Enter 仅发一次，服务端保存完整追问与所选原文，成功后清空输入',
    sends.length===1&&sends[0].content===message&&next.conversation.turns.length===4&&
    next.conversation.turns[3].content===message&&await editor.inputValue()==='');
  check('追问不会改写来源轮次的已交付回复',same(next.conversation.turns[1].reply,two.reply)&&
    next.conversation.turns[1].checkpoint_version===two.checkpoint_version);

  // A new task is prepared only. A separate saved task draft and this chat
  // draft must survive both the preparation and an explicit submission.
  const pendingChat='另一条未发送的追问，请单独保留。';
  await editor.fill(pendingChat);await waitDraft(pendingChat);
  const {other,independent}=await page.evaluate(async()=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const other=await api('/api/agents',{name:'验收跟进助手',description:'复核签收记录',runtime:'mock',
      model:'',options:{},prompt:'整理批次和时限。',skills:[],mcp_servers:[],revision:0,definition});
    const {revision}=await api('/api/task-draft');
    const independent=await api('/api/task-draft',{revision,draft:{goal:'独立任务草稿',agent_id:other.id,step:0}});
    return {other,independent};
  });
  const savedEdits=edits.length;
  const prepareTask=async()=>{
    await open(2);await setRange(start,end);
    await exchange(()=>create.press('Enter'));
    await closed();await form.waitFor();await settle();
  };
  await prepareTask();
  check('带入新任务仅预填选段，在引用之前留出可编辑位置，未自动提交',
    await goal.inputValue()==='\n\n'+block&&await active()==='task-goal'&&same(await selection(goal),{start:0,end:0})&&
    same(checks.at(-1).payload,payload(two))&&await editor.inputValue()===pendingChat&&!starts.length);
  check('新任务标明第二轮来源，保留原智能体和已保存的独立任务草稿',
    /第\s*2\s*轮/.test(await at('#task-source-summary').innerText())&&
    await at('#task-agent').inputValue()===original.run.snapshot.agent_profile.id&&
    await at('#task-draft-status').isVisible()&&same(await get('/api/task-draft'),independent));
  await capture('quote-task');
  await at('#task-source-summary').press('Enter');
  const [popup]=await Promise.all([page.waitForEvent('popup'),at('#task-source-open').click()]);
  try{
    await popup.waitForFunction(()=>document.activeElement?.id==='task-reply-body-2');
    check('来源在新标签定位根任务第二轮回复，原表单保持打开',
      new URL(popup.url()).hash==='#/runs/'+first+'/turn/2/assistant'&&
      new URL(popup.url()).searchParams.get('workspace_id')===workspace&&await form.isVisible()&&await goal.inputValue()==='\n\n'+block);
  }finally{await popup.close();}
  await at('#create-dialog .dialog-head [data-close]').click();
  await form.waitFor({state:'hidden'});await settle();
  check('取消未编辑的新任务回到原轮引用按钮，不清空两份草稿',
    await active()==='task-reply-quote-2'&&await editor.inputValue()===pendingChat&&
    same(await get('/api/task-draft'),independent)&&!starts.length&&edits.length===savedEdits);
  await prepareTask();
  await at('#task-agent').selectOption(other.id,{force:true});
  const instruction='请单独制定验收清单。',newGoal=instruction+'\n\n'+block;
  await goal.focus();await goal.evaluate(el=>el.setSelectionRange(0,0));await page.keyboard.insertText(instruction);
  check('切换执行者和补充要求不会丢失选段或轮次来源',await goal.inputValue()===newGoal&&
    await at('#task-agent').inputValue()===other.id&&await page.evaluate(id=>taskJourney.sourceRun?.run_id===id,two.run_id));
  await at('#task-start').click();
  await page.waitForFunction(source=>!state.busy&&state.selected!==source&&state.detail?.conversation?.id===state.selected&&
    state.detail.conversation.turns[0].status==='SUCCEEDED'&&!state.detail.conversation.active,first,{timeout:30000});
  const newId=await page.evaluate(()=>state.selected),child=await get('/api/tasks/'+newId);
  const from=await get('/api/tasks/'+newId+'/relations'),to=await get(task+'/relations');
  check('手动新建只提交一次，使用所选轮次的运行编号和新执行者',
    starts.length===1&&starts[0].source_run_id===two.run_id&&starts[0].agent_id===other.id&&
    starts[0].goal===newGoal&&starts[0].clear_draft===false&&child.run.task.source_run_id===two.run_id);
  check('新任务只有独立首轮，原对话及已保存的独立任务草稿完整保留',
    child.conversation.turns.length===1&&child.conversation.turns[0].content===newGoal&&
    same((await detail()).conversation.turns,next.conversation.turns)&&same(await get('/api/task-draft'),independent)&&
    edits.length===savedEdits);
  check('从新旧任务均可查到正确的第二轮关联',from.source.task.id===first&&
    from.source.source_run_id===two.run_id&&from.source.turn===2&&to.items.length===1&&
    to.items[0].id===newId&&to.items[0].source_turn===2);
  await page.evaluate(id=>navigate('runs',id),first);
  await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id,first);await settle();
  check('返回来源任务后仍可继续编辑原追问',await editor.inputValue()===pendingChat);

  // Publish real temporary knowledge matching the upcoming request. Even
  // uncited material supplied to the mock runtime creates a source dependency.
  const asset=await page.evaluate(async()=>{
    const item=await api('/api/knowledge/assets',{kind:'KNOWLEDGE',title:'MistralDelivery 质检办法',
      content:{text:'MistralDelivery 逐项核对签收凭据。'},source_uri:'https://example.invalid/delivery',
      source_version:'v1',visibility:'PROJECT',effective_at:Date.now()/1000-3600,effective_until:Date.now()/1000+86400});
    await api('/api/knowledge/assets/'+item.ref+'/review',{});
    await api('/api/knowledge/assets/'+item.ref+'/publish',{});
    return item.ref;
  });
  const portion='第七批签收 🧾 回执';
  await append('按照 MistralDelivery 质检办法 📦 核对 '+portion);
  await sync(5);
  const five=(await detail()).conversation.turns[4];
  const protectedReply=await open(5),raw=protectedReply.text;
  const left=raw.indexOf(portion),right=left+portion.length;
  assert.ok(left>=0&&protectedReply.has_sources);
  const offset={start:[...raw.slice(0,left)].length,end:[...raw.slice(0,right)].length};
  await setRange(left,right);
  await capture('quote-protected');
  const verified=await exchange(()=>chat.click());await closed();
  const label='【引用第 5 轮回复 · 第 '+(offset.start+1)+'–'+offset.end+' 字 · '+verified.reference+'】';
  const protectedDraft=pendingChat+'\n\n'+label+'\n\n';
  check('涉及资料时仅提交所选 Unicode 字符范围，引用与范围绑定',
    same(checks.at(-1).payload,{...payload(five),selection:offset})&&/^[a-f0-9]{16}$/.test(verified.reference));
  check('受资料权限约束的回复只带入定位标记，未把选段复制进追问',
    await editor.inputValue()===protectedDraft&&!protectedDraft.includes(portion));
  await waitDraft(protectedDraft);
  const follow='请单独复核这一项。';
  await page.keyboard.insertText(follow);
  await send(6);
  const six=(await detail()).conversation.turns[5];
  check('提交的消息仍是定位标记和补充要求，已完成第六轮不包含受保护的原文',
    sends.at(-1).content===protectedDraft+follow&&six.content===protectedDraft+follow&&
    !six.content.includes(portion)&&six.status==='SUCCEEDED');
  const sourceButton=at('#task-reply-references-6'),references=field('references');
  const inspect=async status=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>apiPost(r.request(),task+'/reply-references')),sourceButton.press('Enter')
    ]);
    assert.equal(response.status(),status);
    await response.finished();await settle();
  };
  await inspect(200);await references.locator('pre').waitFor();
  check('查看引用只提交已保存的消息编号，服务端按原始范围返回对应片段',
    same(lookups,[{number:6,run_id:six.run_id}])&&same(await references.locator('pre').allTextContents(),[portion]));
  await capture('quote-reference');await cancel();
  check('关闭引文回到对应用户消息的查看按钮',await active()==='task-reply-references-6');

  // A marker inside a fenced example would be literal text, so only the
  // current chat is blocked until the user closes the fence.
  const unclosed='核对以下资料。\n~~~text\n签收日期与送达日期一致',beforeCode=sends.length;
  await editor.fill(unclosed);await waitDraft(unclosed);
  await open(5);await setRange(left,right);
  check('追问代码块尚未闭合时说明原因并禁用带入追问，新任务仍可用',
    await chat.isDisabled()&&await create.isEnabled()&&(await field('status').innerText()).includes('代码块'));
  await capture('quote-code-block');
  await exchange(()=>create.click());await closed();await form.waitFor();await settle();
  check('代码块不影响将所选资料带入新任务，未改写原追问',
    await goal.inputValue()==='\n\n'+label&&await editor.inputValue()===unclosed&&starts.length===1);
  await at('#create-dialog .dialog-head [data-close]').click();
  await form.waitFor({state:'hidden'});await settle();
  check('取消新建保留未闭合的代码块和独立草稿',await editor.inputValue()===unclosed&&
    await page.evaluate(()=>taskChatDraft())===unclosed&&same(await get('/api/task-draft'),independent));
  const fenced=unclosed+'\n~~~',withMarker=fenced+'\n\n'+label+'\n\n';
  await editor.fill(fenced);await waitDraft(fenced);
  await open(5);await setRange(left,right);
  check('闭合代码块后可以继续引用且警告消失',
    await chat.isEnabled()&&!(await field('status').innerText()).includes('代码块'));
  await exchange(()=>chat.click());await closed();await waitDraft(withMarker);
  check('定位标记追加到闭合代码块之后，追问没有自动发送',
    await editor.inputValue()===withMarker&&sends.length===beforeCode);

  // The reference count is local to the receiving message. Prepare an
  // independent task with the same passage while the current chat is full.
  const crowded=(label+'\n\n').repeat(8);
  await editor.fill(crowded);await waitDraft(crowded);
  await open(5);await setRange(left,right);
  check('原追问已有八处引用时不能再追加第九处，新任务仍可使用所选片段',
    await chat.isDisabled()&&await create.isEnabled()&&await editor.inputValue()===crowded);
  await exchange(()=>create.click());await closed();await form.waitFor();await settle();
  check('受保护选段在新任务目标中只显示引用位置并指向正确的轮次',
    await goal.inputValue()==='\n\n'+label&&/第\s*5\s*轮/.test(await at('#task-source-summary').innerText())&&
    await editor.inputValue()===crowded&&starts.length===1);
  const requirements=['单独核对这一份签收凭证。','请列出待补充的材料。'];
  const protectedGoal=requirements.join('\n'+label+'\n');
  await goal.fill(protectedGoal);await at('#task-start').click();
  await page.waitForFunction(source=>!state.busy&&state.selected!==source&&state.detail?.conversation?.id===state.selected&&
    state.detail.conversation.turns[0].status==='SUCCEEDED'&&!state.detail.conversation.active,first,{timeout:30000});
  const linkedId=await page.evaluate(()=>state.selected),linked=await get('/api/tasks/'+linkedId);
  const manifest=linked.context_manifests.find(row=>row.phase==='execute');
  check('独立任务成功运行，执行清单携带来源版本及所选位置，不保存受保护片段',
    starts.length===2&&starts[1].goal===protectedGoal&&starts[1].source_run_id===five.run_id&&
    linked.run.task.goal===protectedGoal&&same(manifest.reply_references,[label])&&
    manifest.conversation_sources.some(item=>item.asset_ref===asset)&&!JSON.stringify(manifest).includes(portion));
  await at('#task-reply-references-1').press('Enter');await references.locator('pre').waitFor();
  check('独立任务首轮仍可展开来源任务的准确选段',
    same(await references.locator('pre').allTextContents(),[portion]));
  await cancel();
  const linkedDraft='后续还需检查承运方信息。';
  await editor.fill(linkedDraft);await waitDraft(linkedDraft);
  const reuse=at('#task-thread-properties [data-action="copy-run"]');
  if(!await reuse.isVisible())await at('.task-properties-toggle').click();
  await reuse.click();await form.waitFor();await settle();
  check('再次新建仅移除来自更早任务的引用行，前后两项要求都保留',
    await goal.inputValue()===requirements.join('\n'));
  const sourceLink=new URL(await at('#task-source-open').getAttribute('href'),page.url());
  check('再次新建以当前独立任务为来源，并提示回到原回复重新选取',
    await page.evaluate(id=>taskJourney.sourceRun?.run_id===id,linkedId)&&
    sourceLink.hash==='#/runs/'+linkedId&&sourceLink.searchParams.get('workspace_id')===workspace&&
    (await at('#task-source-note').innerText()).includes('重新选取'));
  await capture('quote-reuse');
  await at('#create-dialog .dialog-head [data-close]').click();
  await form.waitFor({state:'hidden'});await settle();
  check('取消再次新建不提交、不改写当前追问和已保存的独立任务草稿',
    await editor.inputValue()===linkedDraft&&await page.evaluate(()=>taskChatDraft())===linkedDraft&&
    same(await get('/api/task-draft'),independent)&&starts.length===2&&edits.length===savedEdits);
  await page.evaluate(id=>navigate('runs',id),first);
  await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id,first);await settle();
  check('跨任务查看后原追问的八个引用不丢失',await editor.inputValue()===crowded);
  await editor.fill(pendingChat);await waitDraft(pendingChat);
  await open(5);await setRange(left,right);
  await page.evaluate(ref=>api('/api/knowledge/assets/'+ref+'/withdraw',{}),asset);
  await exchange(()=>create.click(),409);await error.waitFor();
  check('预览期间资料被撤回，复查阻止新建任务并保留原草稿',
    await dialog.isVisible()&&await form.isHidden()&&await editor.inputValue()===pendingChat&&
    await text.inputValue()===''&&await preview.textContent()===''&&
    starts.length===2&&same(await get('/api/task-draft'),independent));
  await capture('quote-withdrawn');await cancel();
  await inspect(409);await error.waitFor();
  check('资料撤回后再次查看会重新核对，不回显上一次看到的片段',
    same(lookups,[{number:6,run_id:six.run_id},{number:6,run_id:six.run_id}])&&
    !(await dialog.textContent()).includes(portion)&&await editor.inputValue()===pendingChat);
  await cancel();

  // A response received after leaving this task can never fill a different chat.
  await open(2);await hold(()=>chat.click());
  await page.evaluate(id=>navigate('runs',id),newId);
  await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id,newId);
  await release();
  check('切换任务后迟到的复查不进入其他对话，也不复开原窗口',
    await dialog.isHidden()&&await editor.inputValue()===''&&await form.isHidden()&&starts.length===2);
  check('每次原文核对均携带当前工作空间与页面令牌',checks.every(c=>c.workspace===workspace&&c.scoped));
}).catch(error=>{console.error(error);process.exitCode=1;});
