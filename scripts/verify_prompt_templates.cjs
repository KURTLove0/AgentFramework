/* Save a personal prompt, reuse it in two real mock turns, and manage the saved text. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('prompt-templates',async({page,at,first,editor,check,settle,active,gate,fs,sizes,geometry,capture})=>{
  await fs.writeFile(gate,'ready');
  const endpoint='/api/prompt-templates',writes=[],tasks=[],messages=[];
  page.on('request',request=>{
    if(request.method()!=='POST')return;
    const path=new URL(request.url()).pathname;
    if(path===endpoint)writes.push(request.postDataJSON());
    else if(path==='/api/tasks')tasks.push(request.postDataJSON());
    else if(/^\/api\/tasks\/[^/]+\/messages$/.test(path))messages.push(request.postDataJSON());
  });
  const field=name=>at('#prompt-'+name),dialog=field('dialog'),search=field('search'),preview=field('preview');
  const title=field('title'),body=field('body'),apply=field('apply');
  const goal=at('#task-goal'),agent=at('#task-agent'),fromGoal=at('#task-goal-prompts'),fromChat=at('#task-chat-prompts');
  const slot=name=>dialog.locator('[data-prompt-slot="'+name+'"]');
  const row=id=>field('list').locator('[data-prompt-id="'+id+'"]');
  const saved=()=>page.evaluate(async path=>(await api(path)).items,endpoint);
  const write=async action=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===endpoint),
      field(action).click()
    ]);
    const {item}=await response.json();
    if(!response.ok()||!item)throw Error('保存常用指令失败 '+response.status());
    if(item.deleted)await row(item.id).waitFor({state:'hidden'});
    else{await row(item.id).waitFor();await preview.waitFor();}
    await settle();
    return item;
  };
  const select=async(input,start,end=start)=>{
    await input.focus();
    await input.evaluate((el,[a,b])=>el.setSelectionRange(a,b,'backward'),[start,end]);
  };
  const selection=input=>input.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]);
  const close=async button=>{
    await button.click();await dialog.waitFor({state:'hidden'});await settle();
  };
  const query=async(text,ids)=>{
    await search.fill(text);
    await page.waitForFunction(expected=>{
      const rows=[...document.querySelectorAll('#prompt-list [data-prompt-id]')].filter(el=>el.getClientRects().length);
      return rows.length===expected.length&&rows.every(el=>expected.includes(el.dataset.promptId));
    },ids);
  };
  const completed=async n=>{
    await page.waitForFunction(({first,n})=>{
      const c=state.detail?.conversation;
      return !state.busy&&c&&c.id!==first&&c.turns.length===n&&c.turns.at(-1).status==='SUCCEEDED'&&
        c.turns.at(-1).reply&&!c.active&&!taskMessagePending();
    },{first,n},{timeout:30000});
    await settle();
  };
  const layout=async(stage,action,width,theme,scale)=>{
    await sizes(width,theme,scale);
    const metrics=await dialog.evaluate((d,action)=>{
      const visible=el=>{
        const box=el.getBoundingClientRect();
        return box.width>0&&box.height>0&&box.top>=-1&&box.left>=-1&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1;
      };
      const button=d.querySelector('#prompt-'+action);
      return {inside:visible(d)&&visible(button),overflow:d.scrollWidth-d.clientWidth};
    },action);
    geometry.push({stage,width,theme,scale,...metrics});
    await capture([stage,width,theme,scale].join('-'));
    check([stage,width,theme,scale].join(' ')+' 窗口和主操作可见，无横向溢出',metrics.inside&&metrics.overflow<=2);
  };
  const project='华东仓 <b>早班</b> $&',deadline='12 月 26 日';
  const name='验收清单',raw='整理{{项目}}的待办，按 [a+b] 分组。\n请在{{日期}}前复查{{项目}}。';
  const prefix='按照本周会议记录，\n',suffix='\n最后列出需补交的凭据。',original=prefix+raw+suffix;
  const expected='整理'+project+'的待办，按 [a+b] 分组。\n请在'+deadline+'前复查'+project+'。';
  const agentId=await page.evaluate(async()=>{
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    await newTask({agentId:agent.id});
    return agent.id;
  });
  await goal.fill(original);await select(goal,prefix.length,prefix.length+raw.length);
  const originalSelection=await selection(goal);
  await fromGoal.press('Enter');await field('new').waitFor();
  check('新建任务上方打开个人指令，原表单保留且没有创建任务',
    await at('#create-dialog[open]').isVisible()&&await dialog.isVisible()&&!(await saved()).length&&!tasks.length);
  await field('new').click();
  check('新建指令只取目标的反向选区，保留换行及占位符',await body.inputValue()===raw);
  await title.fill(name);
  await layout('edit','save',1440,'light','100%');
  await layout('edit','save',1024,'dark','200%');
  await sizes(1440,'light','100%');
  const template=await write('save'),id=template.id;
  check('服务仅保存选中原文和名称，表单中的智能体与目标未变',
    same(await saved(),[template])&&template.title===name&&template.body===raw&&template.revision===1&&
    writes.length===1&&same(writes[0],{id,revision:0,title:name,body:raw})&&
    await agent.inputValue()===agentId&&await goal.inputValue()===original&&!tasks.length);
  check('同名变量只需填写一次，另一个变量独立填写',await slot('项目').count()===1&&
    await slot('日期').count()===1&&await dialog.locator('[data-prompt-slot]').count()===2);
  await slot('项目').fill(project);await slot('日期').fill(deadline);
  check('预览按字面替换重复变量，标签、美元符号和换行保持原样',
    await preview.textContent()===expected&&!await preview.locator('b').count()&&await goal.inputValue()===original);
  await field('whole').click();
  check('全文预览包含选区前后原文，仅标出将填入的内容',
    await preview.textContent()===prefix+expected+suffix&&await preview.locator('mark').textContent()===expected&&
    await goal.inputValue()===original&&!await preview.locator('b').count());
  await capture('whole-preview');
  await field('whole').click();
  check('可切回指令预览，已填变量保持原样',await preview.textContent()===expected&&await slot('项目').inputValue()===project);
  await layout('preview','apply',1440,'light','100%');
  await layout('preview','apply',1024,'dark','200%');
  await sizes(1440,'light','100%');
  await close(field('close'));
  check('关闭预览保留目标内容、选区和执行配置',same(await selection(goal),originalSelection)&&
    await goal.inputValue()===original&&await agent.inputValue()===agentId&&writes.length===1&&!tasks.length);
  await fromGoal.click();await row(id).click();
  await slot('项目').fill(project);await slot('日期').fill(deadline);await close(apply);
  const expanded=prefix+expected+suffix;
  check('应用只替换选中段，保留首尾和智能体，焦点回到目标框',
    await active()==='task-goal'&&await goal.inputValue()===expanded&&await agent.inputValue()===agentId);
  await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty);
  const draft=await page.evaluate(async()=>(await api('/api/task-draft')).draft);
  check('应用后沿用任务草稿保存，未创建任务或改写常用指令',
    draft.goal===expanded&&draft.agent_id===agentId&&same(await saved(),[template])&&!tasks.length&&!messages.length);
  await at('#task-start').click();await completed(1);
  check('明确开始后真实模拟任务只执行一次，收到完整目标',
    tasks.length===1&&tasks[0].goal===expanded&&tasks[0].agent_id===agentId&&!messages.length&&
    await at('#chat-turn-1 .task-user-content').textContent()===expanded);

  await page.reload();await completed(1);
  const before='跟进事项 📦\n',after='\n请按日期排序。',question=before+after;
  await editor.fill(question);await select(editor,before.length);
  await fromChat.click();await row(id).waitFor();
  check('刷新后可在追问中读取已保存的常用指令',(await row(id).textContent()).includes(name));
  await field('new').click();
  check('无选区时新建指令带入整份追问',await body.inputValue()===question);
  await title.fill('补充排序要求');
  const other=await write('save');
  check('保存整段输入后再次插入会提示文字重复',await field('note').innerText().then(text=>text.includes('重复')));
  check('保存另一条常用指令不会发送或替换当前草稿',other.id!==id&&other.body===question&&
    await editor.inputValue()===question&&!messages.length);
  await query('[a+b]',[id]);
  check('正文搜索在列表中高亮实际匹配的原文',await row(id).locator('span mark').textContent()==='[a+b]');
  check('按正文逐字搜索，方括号和加号不参与模式匹配',await row(id).isVisible()&&await row(other.id).isHidden());
  await query('排序要求',[other.id]);await row(other.id).click();
  check('名称搜索保留上下文和高亮',await row(other.id).locator('strong mark').textContent()==='排序要求'&&
    await row(other.id).locator('strong').textContent()==='补充排序要求');
  check('搜索名称后可预览无变量的指令原文',await preview.textContent()===question);
  await query('查无此项',[]);
  check('空结果保留原始输入，未保存或发送消息',
    await editor.inputValue()===question&&writes.length===2&&!messages.length);
  await query('',[id,other.id]);await row(id).click();await field('edit').click();
  check('编辑时显示原始变量，未写入上次填写的值',await title.inputValue()===name&&await body.inputValue()===raw);
  const revisedName='确认验收时间',revisedBody='请列出{{项目}}的验收时间。\n逐项核对{{项目}}的负责人。';
  await title.fill(revisedName);await body.fill(revisedBody);
  const edited=await write('save');
  check('修改沿用原编号及修订号，其他指令不变',
    edited.id===id&&edited.revision===2&&edited.body===revisedBody&&edited.title===revisedName&&
    same(writes[2],{id,revision:1,title:revisedName,body:revisedBody})&&same(await saved(),[edited,other]));
  await slot('项目').fill('华南仓');
  const message='请列出华南仓的验收时间。\n逐项核对华南仓的负责人。',result=before+message+after;
  check('追问预览按新版本展开变量，仍可核对原输入',await preview.textContent()===message&&
    await slot('日期').count()===0&&await editor.inputValue()===question&&!messages.length);
  await close(apply);
  check('只在原光标位置插入，保留前后文字，焦点回到追问框',
    await editor.inputValue()===result&&await active()==='task-chat-input'&&!messages.length);
  await page.waitForFunction(text=>readChatDraft()?.sharedSaved&&readChatDraft().text===text,result);
  await page.reload();await completed(1);
  check('插入结果按追问草稿恢复，刷新未发送或修改模板',await editor.inputValue()===result&&
    !messages.length&&tasks.length===1&&writes.length===3);
  await at('#task-chat-form button[type=submit]').click();await completed(2);
  check('点击发送后仅追加一次追问，首轮执行内容不变',messages.length===1&&messages[0].content===result&&
    await at('#chat-turn-2 .task-user-content').textContent()===result&&
    await at('#chat-turn-1 .task-user-content').textContent()===expanded);

  await fromChat.click();await row(id).click();await field('delete').click();
  await field('delete-confirm').waitFor();await capture('confirm');
  check('点击删除先确认，服务仍保留原指令',writes.length===3&&same(await saved(),[edited,other]));
  await field('cancel').click();
  check('取消删除后仍可访问原指令',await row(id).isVisible()&&await field('delete-confirm').isHidden()&&writes.length===3);
  await field('delete').click();await write('delete-confirm');
  check('确认后仅删除当前版本，保留另一条指令',
    same(writes[3],{id,revision:2,delete:true})&&same(await saved(),[other])&&await row(other.id).isVisible());
  await close(field('close'));await page.reload();await completed(2);
  await fromChat.click();await row(other.id).waitFor();
  check('重载后删除生效，历史对话和已执行的消息不受影响',await row(id).isHidden()&&
    await at('#chat-turn-2 .task-user-content').textContent()===result&&tasks.length===1&&messages.length===1&&writes.length===4);
}).catch(error=>{console.error(error);process.exitCode=1;});
