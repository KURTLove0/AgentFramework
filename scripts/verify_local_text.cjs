/* Import local text in three real composers. All files and conversations are synthetic. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('local-text',async({
  page,at,editor,first,endpoint,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs
})=>{
  const field=id=>at('#text-import-'+id);
  const dialog=field('dialog'),file=field('file'),apply=field('apply'),quote=field('quote');
  const source=field('source'),search=field('search'),preview=field('preview'),error=field('error');
  const context=field('context'),highlight=preview.locator('mark');
  const chatButton=at('#task-chat-import'),goalButton=at('#task-goal-import'),queueButton=at('#queue-edit-import');
  const goal=at('#task-goal'),queue=at('#queue-edit-input');
  const quoted=s=>'> 文件摘录\n> '+s.replaceAll('\n','\n> ');
  const originalFile='仓库交接记录-SH1226.txt';
  const passage='华南仓 📦  12 月 26 日前完成复核。\n  回执缺页时请注明批次号。';
  const repeated='批次 [A+1]';
  const content=[repeated,'收货清单与质检记录已核对。',passage,'',repeated,'异常工单 WMS-8102，待回复。',''].join('\n');
  const start=content.indexOf(passage),end=start+passage.length;
  const requests=[],messages=[],edits=[],starts=[],drafts=[];
  const writes=new Map([[endpoint,messages],[endpoint+'/2/edit',edits],['/api/tasks',starts],['/api/task-draft',drafts]]);
  page.on('request',request=>{
    const url=new URL(request.url()),body=request.postData()||'';
    requests.push(url.href+'\n'+body);
    if(request.method()!=='POST')return;
    const log=writes.get(url.pathname);
    if(log)log.push(request.postDataJSON());
  });
  const unchanged=()=>!messages.length&&!edits.length&&!starts.length&&!drafts.length;
  const privateDataAbsent=async(...tokens)=>{
    const stored=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,history.state,location.href]));
    return tokens.every(token=>![stored,...requests].some(value=>value.includes(token)||value.includes(encodeURIComponent(token))||
      value.includes(JSON.stringify(token).slice(1,-1))));
  };
  const selection=input=>input.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]);
  const select=async(input,a,b=a)=>{
    await input.focus();
    await input.evaluate((el,[a,b])=>el.setSelectionRange(a,b,'backward'),[a,b]);
    await settle();
  };
  const waitDraft=async text=>{
    await page.waitForFunction(text=>{
      const d=readChatDraft();
      return d?.text===text&&d.tabSaved&&d.sharedSaved&&!d.saving;
    },text);
  };
  const open=async (button=chatButton)=>{
    await button.press('Enter');
    await dialog.waitFor();
    await file.waitFor({state:'attached'});await settle();
  };
  const closed=async()=>{await dialog.waitFor({state:'hidden'});await settle();};
  const cancel=async()=>{await field('close').press('Enter');await closed();};
  const insert=async()=>{await apply.press('Enter');await closed();};
  const choose=(buffer,name=originalFile)=>file.setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(buffer)});
  const load=async(text,name,normalized=text)=>{
    await choose(text,name);
    await page.waitForFunction(expected=>document.querySelector('#text-import-source')?.value===expected,normalized);
    await settle();
  };
  const shown=()=>preview.evaluate(el=>el.value??el.textContent);
  const find=async query=>{await search.fill(query);await search.press('Enter');await settle();};
  const layout=async(width,height,theme,scale)=>{
    await sizes(width,theme,scale,height);
    const metrics=await dialog.evaluate(d=>{
      const inside=el=>{
        const b=el.getBoundingClientRect();
        return b.width>0&&b.height>0&&b.top>=-1&&b.bottom<=innerHeight+1&&b.left>=-1&&b.right<=innerWidth+1;
      };
      const field=id=>d.querySelector('#text-import-'+id);
      const controls=[d,field('apply'),field('close')];
      const all=[d,...d.querySelectorAll('button,textarea,pre,.dialog-head,.dialog-body,.dialog-foot')];
      return {inside:controls.every(inside),sourceHeight:field('source').clientHeight,previewHeight:field('preview').clientHeight,
        font:parseFloat(getComputedStyle(field('source')).fontSize),
        overflow:all.filter(el=>el.getClientRects().length&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
    });
    geometry.push({width,height,theme,scale,...metrics});
    await capture('import-'+width+'-'+height);
    check([width,height,theme,scale].join(' ')+' 原文与预览可读，操作可见，无横向溢出',
      metrics.inside&&metrics.sourceHeight>=64&&metrics.previewHeight>=40&&
      metrics.font>=(scale==='200%'?26:13)&&!metrics.overflow.length);
  };

  const prefix='请核对这份清单。',suffix='最后列出还需谁确认。';
  const old='保留我的选区',draft=prefix+old+suffix;
  await editor.fill(draft);await waitDraft(draft);
  await select(editor,prefix.length,prefix.length+old.length);
  const expectedSelection=await selection(editor);
  await open();
  check('键盘打开导入，未选文件时不可写入',await dialog.isVisible()&&
    await apply.isDisabled()&&await file.evaluate(el=>el.type==='file'&&!el.multiple)&&await editor.inputValue()===draft);
  await capture('import-empty');
  await load('\uFEFF'+content.replaceAll('\n','\r\n'),originalFile,content);
  check('读取 UTF-8 BOM，统一换行，正文只读，默认逐行引用且保留结尾换行',
    await source.evaluate(el=>el.readOnly)&&await quote.isChecked()&&(await shown()).trimStart().startsWith(quoted(content)));
  await select(source,start,end);
  check('选取多行只预览选段，保留缩进、表情与字间空格',
    (await shown()).trim()===quoted(passage)&&await apply.isEnabled()&&await editor.inputValue()===draft);
  await layout(1440,900,'light','100%');
  const inserted='\n\n'+quoted(passage)+'\n\n';
  await context.press('Enter');await settle();
  check('查看前后文仅高亮待插入文字，包含分隔符，被替换的原选区仍保留在草稿中',
    await shown()===prefix+inserted+suffix&&await highlight.count()===1&&await highlight.textContent()===inserted&&
    await editor.inputValue()===draft&&unchanged());
  await capture('import-context');
  await context.press('Enter');await settle();
  check('再次切换恢复选段预览，不改变原文选区和插入内容',
    await shown()===inserted&&!await highlight.count()&&same((await selection(source)).slice(0,2),[start,end])&&await apply.isEnabled());
  await layout(1024,768,'dark','200%');
  await layout(1024,600,'light','100%');
  await sizes(1280,'light','100%');
  await find(repeated);
  check('查找按字面选择第一处，保留文件中的方括号和加号',
    (await selection(source))[0]===content.indexOf(repeated)&&(await shown()).trim()===quoted(repeated));
  await search.press('Enter');await settle();
  check('Enter 前往下一处，未触发发送或任务创建',(await selection(source))[0]===content.lastIndexOf(repeated)&&unchanged());
  await search.press('Shift+Enter');await settle();
  check('Shift + Enter 返回前一处',(await selection(source))[0]===content.indexOf(repeated));
  await find('查无此记录 QX-71');
  check('搜索未命中后不能误插入旧选区',await apply.isDisabled()&&await editor.inputValue()===draft);
  await field('all').click();await settle();
  check('明确恢复全文后可以重新选取',await apply.isEnabled()&&(await shown()).trimStart().startsWith(quoted(content)));
  await source.focus();await page.keyboard.press('Escape');await closed();
  check('取消恢复反向选区、入口焦点和原草稿',same(await selection(editor),expectedSelection)&&
    await active()==='task-chat-import'&&await editor.inputValue()===draft);
  check('预览和取消未发送、保存或留下文件名和正文',unchanged()&&
    await privateDataAbsent('SH1226','WMS-8102',passage.split('\n')[0])&&
    !await dialog.evaluate(el=>el.textContent.includes('WMS-8102')||!!el.querySelector('textarea')?.value));

  await open();
  const markup='<img src=x id=import-probe> <b>保持文本</b>';
  await load(markup,'片段.md');
  check('文件中标记按普通文字展示，不创建对应元素',(await shown()).includes(markup)&&
    !await dialog.locator('#import-probe').count()&&!requests.some(r=>r.includes('/x\n')));
  await context.click();await settle();
  check('前后文中的文件内容仍是纯文字，不触发图片请求',await shown()===prefix+'\n\n'+quoted(markup)+'\n\n'+suffix&&
    !await preview.locator('img,b').count()&&!requests.some(r=>r.includes('/x\n')));
  await context.click();await settle();
  const reject=async(name,data,description,reason)=>{
    await choose(data,name);
    await error.waitFor();await settle();
    check(description,(await error.innerText()).includes(reason)&&await apply.isDisabled()&&
      await editor.inputValue()===draft&&unchanged()&&!await dialog.evaluate((d,markup)=>
        d.textContent.includes(markup)||d.querySelector('textarea')?.value?.includes(markup),markup));
  };
  await reject('清单.txt',Buffer.from([0xff,0xff,0x41]),'解码失败清除旧预览，不能误用上一份正文','文字编码');
  await reject('明细.txt','二进制\u0000伪装','拒绝含二进制的文本文件','控制字符');
  await reject('运输单.zip','压缩文档','禁用的文件类型不会写入编辑框','文件格式');
  await reject('空文档.md',' \r\n\t ','仅含空白的文件不能导入','空白');
  await reject('过大.log',Buffer.alloc(2*1024*1024+1,65),'拒绝大于 2 MiB 的文件','2 MiB');
  await capture('import-size');
  const csv='批次,数量\n华北仓 📦,80';
  await load(Buffer.from('\uFEFF'+csv.replace('\n','\r\n'),'utf16le'),'明细.csv',csv);
  check('取消错误后可导入带 BOM 的 UTF-16 文件，换行和表情完整',
    await apply.isEnabled()&&await error.isHidden()&&(await shown()).trim()===quoted(csv));
  const tail='最后一笔记录 🧾';
  const lines=Array.from({length:1400},(_,i)=>'记录 '+(i+1)+'：华东仓签收待核对，请检查回执。');
  const long=lines.join('\n')+'\n'+tail;
  await choose(long,'历史记录.log');
  await field('forward').waitFor();await settle();
  const firstPage=await source.inputValue();
  check('更换文件恢复读取，超长正文分页显示，禁止截断后写入',await error.isHidden()&&
    await apply.isDisabled()&&firstPage.length>0&&long.startsWith(firstPage)&&!firstPage.includes(tail)&&await editor.inputValue()===draft);
  await field('forward').click();await settle();
  check('翻页可读后续记录，不改变原输入',!(await source.inputValue()).includes(lines[0])&&
    await field('back').isEnabled()&&await editor.inputValue()===draft);
  await field('back').click();await settle();
  check('返回文件首屏展示原始行序',await source.inputValue()===firstPage);
  await field('lines').fill('498-503');await field('lines').press('Enter');await settle();
  check('按行号跨页选择，预览完整六行及两侧分隔符',
    await shown()==='\n\n'+quoted(lines.slice(497,503).join('\n'))+'\n\n'&&await apply.isEnabled());
  await capture('import-lines');
  await field('lines').fill('7-2');await field('select-lines').click();await settle();
  check('行号次序错误时不会误插入上一段',await apply.isDisabled()&&await editor.inputValue()===draft);
  await find(tail);
  const lastPage=await source.inputValue();
  check('从长文件中找到末尾并使用正确的选段',await apply.isEnabled()&&lastPage.includes(tail)&&
    (await selection(source))[0]===lastPage.indexOf(tail)&&(await shown()).trim()===quoted(tail));
  // Both the shortened preview and the first raw page cut through an emoji.
  const singleLine='A'.repeat(1199)+'🎯'+'A'.repeat(47999-1201)+'📦'+'B'.repeat(3000)+'装卸区';
  await choose(singleLine,'单行.txt');
  await page.waitForFunction(()=>document.querySelector('#text-import-source')?.value.startsWith('AAAAA'));
  await settle();
  const beforeBoundary=await source.inputValue();
  const shortened=await shown();
  check('过长预览标明省略，截取时不拆开第 1200 个码元处的表情，也不能提交',
    shortened.isWellFormed()&&!shortened.includes('\uFFFD')&&shortened.includes('A'.repeat(1199))&&
    shortened.includes('…')&&!shortened.includes('装卸区')&&(await field('status').innerText()).includes('预览')&&
    await apply.isDisabled()&&await editor.inputValue()===draft);
  await field('forward').click();await settle();
  const afterBoundary=await source.inputValue();
  check('超长单行分页完整，不拆分表情或遗漏字符',beforeBoundary.isWellFormed()&&afterBoundary.isWellFormed()&&
    beforeBoundary+afterBoundary===singleLine&&await apply.isDisabled());
  await cancel();

  // Keep a real read pending even after the user cancels its dialog.
  const hold=async()=>{
    await page.evaluate(()=>{
      const original=File.prototype.arrayBuffer;
      File.prototype.arrayBuffer=async function(...args){
        File.prototype.arrayBuffer=original;
        const bytes=await original.apply(this,args);
        return new Promise(resolve=>{window.releaseImport=()=>{delete window.releaseImport;resolve(bytes);};});
      };
    });
    await choose('上一份未读取完的文件 LATE-FILE-77','上次.txt');
    await page.waitForFunction(()=>!!window.releaseImport);
  };
  const release=async()=>{await page.evaluate(()=>window.releaseImport());await settle();};
  await open();await hold();
  check('文件读取期间不能确认',await apply.isDisabled()&&unchanged());
  await page.keyboard.press('Escape');await closed();
  await open();await load(content);await release();
  check('取消后迟到内容不会覆盖下一次预览或原稿',
    await source.inputValue()===content&&!(await shown()).includes('LATE-FILE-77')&&await editor.inputValue()===draft);
  const changed='另一处修改后的内容，请保留。';
  await editor.evaluate((el,changed)=>{el.value=changed;el.dispatchEvent(new Event('input',{bubbles:true}));},changed);
  await waitDraft(changed);
  // The preview can disable this button while Playwright is preparing a
  // pointer click. Native click() attempts the action only if still enabled.
  await apply.evaluate(button=>button.click());
  await error.waitFor();
  check('导入期间追问被修改，禁止覆盖新输入',await apply.isDisabled()&&
    (await error.innerText()).includes('已变化')&&await editor.inputValue()===changed&&
    unchanged()&&await privateDataAbsent('WMS-8102','LATE-FILE-77'));
  await cancel();

  // Check the actual composed value, including separators, against the chat limit.
  const expected=prefix+inserted+suffix;
  const exact='余'.repeat(16000-expected.length);
  await editor.fill(exact+draft+'多');await select(editor,exact.length+prefix.length,exact.length+prefix.length+old.length);
  await open();await load(content);await select(source,start,end);
  check('引文前缀、邻文分隔符和已有内容合计超出一个字符时拒绝写入',
    await apply.isDisabled()&&await editor.inputValue()===exact+draft+'多');
  await cancel();
  await editor.fill(exact+draft);await select(editor,exact.length+prefix.length,exact.length+prefix.length+old.length);
  await open();await load(content);await select(source,start,end);
  check('恰好填满追问上限时可使用当前区间',await apply.isEnabled());
  await cancel();

  await editor.fill(draft);await waitDraft(draft);
  await select(editor,prefix.length,prefix.length+old.length);
  await open();await load(content);
  await field('lines').fill('3-4');await field('lines').press('Enter');await settle();
  check('按行号选择多行不带入结尾换行',(await shown()).trim()===quoted(passage));
  await refreshChat();
  check('任务刷新后文件选段和待替换目标仍完整',
    await dialog.isVisible()&&(await shown()).trim()===quoted(passage)&&await editor.inputValue()===draft&&unchanged());
  await insert();await waitDraft(expected);
  check('确认插入只替换原选区，保留前后文并按段分隔，未自动发送',
    await active()==='task-chat-input'&&await editor.inputValue()===expected&&
    same((await selection(editor)).slice(0,2),Array(2).fill(expected.length-suffix.length))&&unchanged());
  await capture('import-chat');
  const current=async id=>page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id,id);
  await page.reload();await current(first);await settle();
  check('刷新后沿用追问草稿恢复，文件名和未选段落未保存',
    await editor.inputValue()===expected&&await privateDataAbsent('SH1226','WMS-8102')&&unchanged());
  await at('#task-chat-form button[type=submit]').click();
  await page.waitForFunction(()=>state.detail?.conversation?.turns[1]?.status==='QUEUED'&&!taskMessagePending());
  const queued=at('#chat-turn-2 [data-queue-edit]');
  await queued.waitFor();
  check('明确发送才创建一条排队消息，仅提交核对过的片段',
    messages.length===1&&messages[0].content===expected&&!edits.length&&!starts.length);
  const next='下一条追问的草稿仍须保留。';
  await editor.fill(next);await waitDraft(next);
  await queued.click();await queue.waitFor();
  await select(queue,0,prefix.length);
  const queueSelection=await selection(queue);
  await open(queueButton);await load('字'.repeat(16001),'来往记录.txt');
  await quote.uncheck();
  check('排队编辑采用实际消息上限，未截断或提交',await apply.isDisabled()&&
    await queue.inputValue()===expected&&!edits.length&&await editor.inputValue()===next);
  await page.keyboard.press('Escape');await closed();
  check('关闭内层导入只返回排队编辑，原选区和草稿保留',
    await active()==='queue-edit-import'&&same(await selection(queue),queueSelection)&&
    await queue.inputValue()===expected&&!await page.evaluate(()=>queueEditDraft()));
  await open(queueButton);
  const replacement='核对甲仓和乙仓。\n  另附验收表。';
  await load(replacement,'备注.md');await quote.uncheck();await settle();
  check('纯文本预览精确保留原文空格和换行',await shown()===replacement&&await queue.inputValue()===expected);
  const revised=replacement+expected.slice(prefix.length);
  await insert();
  check('排队编辑确认后只更新本标签页副本，服务器和下一条追问仍保持原样',
    await active()==='queue-edit-input'&&await queue.inputValue()===revised&&
    await page.evaluate(text=>queueEditDraft()?.content===text,revised)&&!edits.length&&
    await at('#chat-turn-2 .task-user-content').textContent()===expected&&await editor.inputValue()===next);
  await capture('import-queue');
  await at('#queue-edit-save').click();
  await page.waitForFunction(()=>!taskQueueEditor&&!taskMessagePending());
  check('点击保存后仅更新原消息一次，保留原有发送位置',edits.length===1&&edits[0].content===revised&&
    edits[0].revision===0&&messages.length===1&&!await page.evaluate(()=>queueEditDraft()));
  await fs.writeFile(gate,'ready');await waitForCompletedTurn(2);await refreshChat();
  check('恢复派发后由真实模拟任务执行修改后的消息',await page.evaluate(text=>
    state.detail.conversation.turns.length===2&&state.detail.conversation.turns[1].content===text&&
    state.detail.conversation.turns[1].status==='SUCCEEDED',revised)&&await editor.inputValue()===next);

  // Opening the nested dialog must not submit the underlying task form.
  const agentId=await page.evaluate(async()=>{
    const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
    const agent=await api('/api/agents',{name:'变更核查助手',description:'核对实际变更',runtime:'mock',model:'builtin',
      options:{},prompt:'核对提交人指定的变更。',skills:[],mcp_servers:[],revision:0,definition});
    await newTask({agentId:agent.id});return agent.id;
  });
  const goalSuffix='核查 change-REAL 的待办。',initial='替换旧段落'+goalSuffix;
  const savedGoal=async value=>{
    await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty);
    const draft=await page.evaluate(async()=>(await api('/api/task-draft')).draft);
    assert.equal(draft.goal,value);assert.equal(draft.agent_id,agentId);
  };
  await goal.fill(initial);await savedGoal(initial);
  await select(goal,0,initial.indexOf(goalSuffix));
  const before=drafts.length,goalSelection=await selection(goal);
  await open(goalButton);await load('原'.repeat(2001),'长文本.txt');
  // Opening a preview blurs the saved goal. Observe a full 450 ms autosave
  // cycle to catch redundant writes that would spuriously advance its revision.
  await page.waitForTimeout(550);
  check('新任务导入遵循目标上限和当前智能体，预览不改写目标或任务草稿',
    await apply.isDisabled()&&await goal.inputValue()===initial&&await at('#task-agent').inputValue()===agentId&&
    drafts.length===before&&!starts.length);
  await cancel();
  check('取消后仍停留在新建任务，原选区和焦点可用',await at('#create-dialog').isVisible()&&
    await active()==='task-goal-import'&&same(await selection(goal),goalSelection)&&await goal.inputValue()===initial);
  await open(goalButton);
  const oldCode='旧版本 change-OLD 作为对照。\n【引用第 1 轮回复 · 第 1–4 字 · abcdef0123456789】';
  const target=quoted(oldCode)+'\n\n'+goalSuffix;
  await load('本机保留 CONFIDENTIAL-82\n'+oldCode,'对照.md');
  await field('lines').fill('2-3');await field('select-lines').click();await settle();
  await quote.uncheck();await settle();
  check('文件内的引用位置不能作为纯文本意外生效',await apply.isDisabled()&&
    (await field('status').innerText()).includes('引用')&&await goal.inputValue()===initial);
  await quote.check();await settle();
  check('选取两行材料仍需确认，初始目标与追问均未改变',
    await shown()===quoted(oldCode)+'\n\n'&&await goal.inputValue()===initial&&
    await editor.inputValue()===next&&before===drafts.length&&!starts.length);
  await insert();await savedGoal(target);
  check('确认后只保存所选行和其余目标，保留执行配置，未创建任务',!starts.length&&
    await goal.inputValue()===target&&await active()==='task-goal'&&await at('#task-agent').inputValue()===agentId&&
    drafts.at(-1).draft.goal===target&&await privateDataAbsent('CONFIDENTIAL-82'));
  await capture('import-goal');
  await at('#task-start').click();
  await page.waitForFunction(initial=>!state.busy&&state.selected!==initial&&
    state.detail?.conversation?.id===state.selected&&state.detail.conversation.turns[0]?.status==='SUCCEEDED',first,{timeout:30000});
  const newId=await page.evaluate(()=>state.selected);
  check('明确开始后仅提交一次，文件中的旧编号和定位文字均作为普通引文',
    starts.length===1&&starts[0].agent_id===agentId&&starts[0].goal===target&&
    await page.evaluate(target=>state.detail.run.task.change_id==='change-REAL'&&
      state.detail.conversation.turns[0].content===target&&!document.querySelector('#task-reply-references-1'),target));

  await open();await hold();
  await page.evaluate(id=>navigate('runs',id),first);
  await current(first);await release();
  check('读取期间切换任务会关闭导入，迟到文件不进入另一对话',
    await dialog.isHidden()&&await editor.inputValue()===next&&messages.length===1&&edits.length===1&&starts.length===1);
  await page.evaluate(id=>navigate('runs',id),newId);await current(newId);
  check('返回后没有新增输入或遗留的导入预览',await editor.inputValue()===''&&await dialog.isHidden()&&
    await privateDataAbsent('SH1226','WMS-8102','CONFIDENTIAL-82','LATE-FILE-77'));
}).catch(error=>{console.error(error);process.exitCode=1;});
