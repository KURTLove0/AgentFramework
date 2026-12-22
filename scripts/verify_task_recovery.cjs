/* Recover an unsynced new task without disturbing another saved draft. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-recovery',async({page,at,first,check,settle,sizes,capture,geometry,active})=>{
  const create=at('#create-dialog'),goal=at('#task-goal'),agent=at('#task-agent');
  const newTask=at('#workbench-new-task'),serverResume=at('#workbench-resume-task');
  const card=at('#task-local-resume'),restore=at('#workbench-restore-task-local'),remove=at('#workbench-discard-task-local');
  const confirm=at('#confirm-dialog'),yes=at('#confirm-submit'),keep=at('#task-keep-local');
  const start=at('#task-start'),serverDraft='/api/task-draft';
  const agentId=await page.evaluate(()=>state.detail.run.snapshot.agent_profile.id);
  const a='服务端自动草稿 A：按清单原序核对周一的交付资料。';
  const marker='未保存任务 B';
  const b=marker+'｜保留原始输入 🧭\n<img id=task-local-markup> & 空格  不压缩。\n'+
    '收货前核对每项资料的负责人和最终确认日期。\n'.repeat(76)+'末尾补录的追踪编号 B-732。';
  const writes=[],dialogs=[];
  page.on('request',request=>{
    if(request.method()==='POST')writes.push({path:new URL(request.url()).pathname,body:request.postDataJSON()});
  });
  page.on('dialog',async dialog=>{
    dialogs.push(dialog.type());
    if(dialog.type()==='beforeunload')await dialog.accept();
    else await dialog.dismiss();
  });
  const press=async el=>{await el.press('Enter');await settle();};
  const escape=async()=>{await page.keyboard.press('Escape');await settle();};
  const home=async()=>{
    await page.waitForFunction(()=>state.view==='workbench'&&!state.selected&&state.connected&&!state.busy);
    await newTask.waitFor();await settle();
  };
  const goHome=async()=>{await page.evaluate(()=>navigate('workbench'));await home();};
  const reload=async()=>{await page.reload();await home();};
  const ready=async()=>{
    await goal.waitFor();await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.saving);
    await settle();
  };
  const startNew=async()=>{await press(newTask);await ready();};
  const openCopy=async()=>{await restore.waitFor();await press(restore);await ready();};
  const hide=async locator=>{await locator.waitFor({state:'hidden'});await settle();};
  const shelf=()=>page.evaluate(()=>api('/api/task-shelf',undefined,15000,true,{workspace:state.workspaceId,requireSession:true}));
  const copies=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key.startsWith('task-local:v1:'))
    .map(key=>JSON.parse(sessionStorage.getItem(key))));
  const scope=await page.evaluate(()=>({tenant:state.meta.tenant,principal:state.meta.principal,
    workspace:state.workspaceId,project:state.meta.workspace.project_id}));
  const saved=async text=>{
    await page.waitForFunction(text=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
      !taskJourney.draftIssue&&!taskHasChanges()&&state.savedTaskDraft?.draft?.goal===text,text);
    return (await shelf()).active;
  };
  const layout=async stage=>{
    const labels={home:'工作台恢复入口',form:'恢复后的任务设置',remove:'移除确认'};
    for(const [width,height,theme,scale] of [
      [1440,900,'light','100%'],[1280,768,'light','150%'],[1024,600,'dark','200%']
    ]){
      await sizes(width,theme,scale,height);
      // Resolve the currently mounted workbench and scroll it into view in
      // one browser turn, as the background poll can replace all its nodes.
      const metrics=await page.evaluate(stage=>{
        const root=document.querySelector({home:'#task-local-resume',form:'#create-dialog',remove:'#confirm-dialog'}[stage]);
        const selector={home:'#workbench-restore-task-local,#workbench-discard-task-local',
          form:'#task-keep-local,#task-start,#task-stash',remove:'#confirm-submit,.dialog-foot [data-close]'}[stage];
        const buttons=[...root.querySelectorAll(selector)];
        const rect=el=>el.getBoundingClientRect();
        const top=stage==='home'?rect(document.querySelector('.topbar')).bottom:0;
        if(stage==='home')root.scrollIntoView({block:'center',behavior:'instant'});
        if(stage==='form')document.getElementById('task-keep-local').scrollIntoView({block:'center',behavior:'instant'});
        const visible=el=>{
          const r=rect(el);
          return r.left>=-1&&r.right<=innerWidth+1&&r.top>=top-1&&r.bottom<=innerHeight+1&&r.width>0&&r.height>0&&
            el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        };
        // The close icon intentionally extends into the dialog padding.
        // Check its hit target against the dialog, not the header content box.
        const hidden=[...buttons,...root.querySelectorAll('.dialog-head [data-close]')].filter(el=>!visible(el)).map(el=>el.id||el.textContent||'close');
        const overflow=[document.documentElement,root,...root.querySelectorAll('.toolbar,.dialog-foot,.simple-task-body,#confirm-body'),
          ...buttons].filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.nodeName);
        return {width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme,
          font:parseFloat(getComputedStyle(document.documentElement).fontSize),count:buttons.length,hidden,overflow,
          buttonHeight:Math.min(...buttons.map(el=>rect(el).height))};
      },stage);
      geometry.push({stage,scale,...metrics});
      await capture(['recovery',stage,width,height,theme,scale.slice(0,-1)].join('-'));
      const ok=metrics.width===width&&metrics.height===height&&metrics.theme===theme&&
        metrics.font===parseInt(scale,10)*.16&&metrics.count===(stage==='form'?3:2)&&
        !metrics.hidden.length&&!metrics.overflow.length&&metrics.buttonHeight>=36;
      if(!ok)console.error(stage,metrics);
      check([labels[stage],width+'×'+height,theme,scale].join(' ')+' 操作可达且无横向裁切',ok);
    }
    await sizes(1440,'light','100%',900);
  };
  await goHome();await startNew();
  await agent.selectOption(agentId,{force:true});await goal.fill(a);
  const retained=await saved(a);
  await escape();await create.waitFor({state:'hidden'});await serverResume.waitFor();
  check('A 已真实自动保存并可从工作台继续',retained.revision>0&&retained.draft.goal===a&&
    retained.draft.agent_id===agentId&&writes.length>0&&writes.every(r=>r.path==='/api/task-draft'));
  const baseline=writes.length;
  await startNew();await at('#task-draft-restore').waitFor();
  await agent.selectOption(agentId,{force:true});await goal.fill(b);
  // Seed old inert permission fields defensively. The compact editor does
  // not expose them and recovery must never carry a checked permission.
  await create.evaluate(dialog=>{
    const form=dialog.querySelector('form');
    for(const key of ['grant','consent','mcp_consent'])form.elements[key].checked=true;
    form.elements.grant.dispatchEvent(new Event('change',{bubbles:true}));
  });
  const cursor={start:b.length-5,end:b.length,direction:'backward'};
  await goal.evaluate((el,{start,end,direction})=>{
    el.focus();el.setSelectionRange(start,end,direction);el.scrollTop=el.scrollHeight;
  },cursor);
  await settle();await capture('recovery-before-refresh');
  check('另建任务 B 后仍保留 A 的版本和内容，未发送新任务',await goal.inputValue()===b&&
    b.length<2000&&b.length>1500&&same((await shelf()).active,retained)&&writes.length===baseline);
  await reload();await capture('recovery-after-refresh');
  const restored=await copies(),copy=restored[0];
  check('刷新后本标签页保留尚未提交的长输入 B，工作台仍能分别继续 A 和 B',
    restored.length===1&&copy.draft.goal===b&&copy.draft.agent_id===agentId&&
    await card.isVisible()&&await restore.isVisible()&&await remove.isVisible()&&await serverResume.isVisible()&&
    await create.isHidden()&&!await at('#task-local-markup').count()&&same((await shelf()).active,retained)&&writes.length===baseline);
  check('副本关联当前身份与工作空间，不保存模型许可、授权或提交编号',
    same(copy.scope,scope)&&copy.version===1&&!copy.ownsDraft&&copy.revision===retained.revision&&
    ['grant','consent','mcp_consent','request_id'].every(key=>!(key in copy.draft)&&!(key in copy)));
  const peer=await page.context().newPage();
  try{
    await peer.goto(page.url());
    await peer.locator('#workbench-resume-task').waitFor({timeout:10000});
    check('另一标签页只能继续已同步的 A，不能看到本页副本 B',
      await peer.locator('#task-local-resume').isHidden()&&!await peer.evaluate(marker=>
        [...Object.keys(localStorage).map(k=>localStorage.getItem(k)),document.body.innerText].some(s=>s.includes(marker)),marker));
  }finally{await peer.close();await page.bringToFront();}
  await layout('home');
  await press(remove);await confirm.waitFor();await layout('remove');
  await escape();await hide(confirm);
  check('Esc 取消移除后焦点回到移除按钮，服务草稿和本页副本均原样保留',
    await active()==='workbench-discard-task-local'&&same(await copies(),restored)&&same((await shelf()).active,retained)&&writes.length===baseline);
  await sizes(1024,'dark','100%',768);
  await openCopy();
  check('键盘恢复 B 后完整保留长目标、智能体和编辑焦点，不引入任何权限',
    await goal.inputValue()===b&&await agent.inputValue()===agentId&&await active()==='task-goal'&&
    await create.evaluate(dialog=>['grant','consent','mcp_consent'].every(key=>!dialog.querySelector('form').elements[key].checked))&&
    await at('#task-draft-restore').isVisible()&&!await at('#task-local-markup').count());
  const reading=await goal.evaluate(el=>({start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,
    top:el.scrollTop,max:el.scrollHeight-el.clientHeight,bottom:el.getBoundingClientRect().bottom,
    viewport:el.closest('.simple-task-body').getBoundingClientRect().bottom}));
  geometry.push({stage:'restored-selection',before:copy.position,reading});
  if(reading.start!==cursor.start||reading.top+3<reading.max||reading.bottom>reading.viewport+1)console.error('selection',copy.position,reading);
  check('长目标恢复文末的反向选区和文本框滚动位置',reading.start===cursor.start&&reading.end===cursor.end&&
    reading.direction===cursor.direction&&reading.max>0&&reading.top+3>=reading.max);
  await capture('recovery-selection');
  check('文末选区所在的文本框底端在滚动区可见，未被固定页脚遮挡',
    reading.bottom<=reading.viewport+1&&await goal.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return document.elementFromPoint(rect.x+rect.width/2,rect.bottom-8)===el;
    }));
  await layout('form');
  await press(at('#task-draft-saved-summary'));
  check('核对区显示同一份 A，恢复 B 不自动提交、不替换、不改动服务版本',
    (await at('#task-draft-comparison').innerText()).includes(a)&&
    await goal.inputValue()===b&&same((await shelf()).active,retained)&&writes.length===baseline);
  const [response]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks'&&r.request().method()==='POST'),start.press('Enter')
  ]);
  const packet=await response.json(),submitted=packet.run.run_id,submission=response.request().postDataJSON();
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&
    state.detail.conversation.turns[0].status==='SUCCEEDED'&&!state.detail.conversation.active,submitted,{timeout:30000});
  check('明确开始才创建一份模拟任务 B，不携带授权、不清理 A',
    response.ok()&&submitted!==first&&writes.length===baseline+1&&writes.at(-1).path==='/api/tasks'&&
    submission.goal===b&&submission.agent_id===agentId&&submission.clear_draft===false&&
    ['grant','consent','mcp_consent','draft_revision'].every(key=>!(key in submission))&&
    await page.evaluate(text=>state.detail.conversation.turns.length===1&&state.detail.conversation.turns[0].content===text,b)&&
    same((await shelf()).active,retained));
  await goHome();await reload();
  check('提交后刷新不再提示恢复 B，A 的版本及正文均未改变',
    await card.isHidden()&&!(await copies()).length&&await serverResume.isVisible()&&same((await shelf()).active,retained));

  const afterCreate=writes.length;
  const retain=async text=>{
    await startNew();await agent.selectOption(agentId,{force:true});await goal.fill(text);
    await keep.waitFor();await press(keep);await hide(create);await restore.waitFor();
    return (await copies()).find(row=>row.draft.goal===text);
  };
  const c=await retain('本页副本 C：整理发货清单。');
  const d=await retain('本页副本 D：跟进库位确认。');
  await reload();
  check('先后保留并关闭两次，刷新后仍可分别继续两份独立设置',
    !!c&&!!d&&c.id!==d.id&&(await copies()).length===2&&await card.locator('[data-task-local-restore]').count()===2&&
    await card.locator('[data-task-local-discard]').count()===2&&
    (await card.innerText()).includes(d.draft.goal)&&same((await shelf()).active,retained)&&writes.length===afterCreate);
  await press(at('#task-local-others > summary'));
  const older=at('#task-local-others [data-task-local-discard]');
  check('键盘展开较早副本，移除按钮对应较早的 C',
    (await at('#task-local-others').innerText()).includes(c.draft.goal)&&await older.isVisible());
  await press(older);await confirm.waitFor();
  check('移除前明确核对 C，D 与已保存的 A 不在本次操作中',
    (await at('#confirm-body').textContent()).includes(c.draft.goal)&&
    !(await at('#confirm-body').textContent()).includes(d.draft.goal)&&(await copies()).length===2);
  await press(yes);await hide(confirm);
  check('确认只移除 C，D 保持原内容和标识且可继续',same(await copies(),[d])&&
    await restore.isVisible()&&await at('#task-local-others').isHidden()&&writes.length===afterCreate);
  await openCopy();
  check('通过剩余入口恢复 D，仍以 A 作为受保护的已保存版本',await goal.inputValue()===d.draft.goal&&
    await agent.inputValue()===agentId&&await at('#task-draft-restore').isVisible()&&same((await shelf()).active,retained));
  await press(keep);await hide(create);await remove.waitFor();
  check('再次保留同一份 D 不生成重复副本',(await copies()).length===1&&(await copies())[0].id===d.id);
  await press(remove);await confirm.waitFor();await press(yes);await hide(confirm);
  check('移除最后一份本页副本只影响当前标签，A 仍完整可用',!(await copies()).length&&
    await card.isHidden()&&same((await shelf()).active,retained)&&writes.length===afterCreate);

  // The fixture has a known non-zero revision after discarding A. A local
  // recovery into the empty slot must compare against that exact revision.
  await press(at('#workbench-discard-task'));await confirm.waitFor();await press(yes);await hide(confirm);
  const empty=(await shelf()).active;
  check('明确放弃服务草稿 A 后空槽位仍保留其最新版本',empty.draft===null&&empty.revision>retained.revision&&
    writes.length===afterCreate+1&&writes.at(-1).path===serverDraft+'/discard'&&writes.at(-1).body.revision===retained.revision);
  const beforeReload=writes.length;
  const e='恢复独立输入 E 🧾\n  这里保留连续空格  和换行。\n'+'分项登记付款日期。\n'.repeat(109)+'最后一项尚待确认。';
  await startNew();
  // Navigate during the very same input turn, before the 450ms autosave can
  // run. No machine-speed assumptions and no delay while the page is dirty.
  await Promise.all([
    page.waitForEvent('framenavigated',{predicate:frame=>frame===page.mainFrame()}),
    goal.evaluate((el,value)=>{
      el.value=value;
      el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:value}));
      location.reload();
    },e)
  ]);
  await page.waitForLoadState('domcontentloaded');await home();
  const interrupted=await copies();
  check('首次输入同一帧刷新，服务端尚未收到自动保存，工作台仍可恢复原文 E',
    interrupted.length===1&&interrupted[0].draft.goal===e&&interrupted[0].revision===empty.revision&&
    await restore.isVisible()&&await serverResume.isHidden()&&writes.length===beforeReload&&same((await shelf()).active,empty));
  await openCopy();
  check('恢复未选智能体的 E 保留原文和空选择，不自动创建任务',await goal.inputValue()===e&&
    await agent.inputValue()===''&&await start.isVisible()&&writes.filter(item=>item.path==='/api/tasks').length===1);
  const sync=await saved(e);
  check('空槽位版本未变时自动保存一次，沿用刷新前版本且只清理已同步副本',
    sync.revision>empty.revision&&sync.draft.goal===e&&writes.length===beforeReload+1&&
    writes.at(-1).path===serverDraft&&writes.at(-1).body.revision===empty.revision&&!(await copies()).length);
  await escape();await hide(create);await reload();
  check('同步完成再刷新只剩服务端自动草稿 E，原首轮任务及回执不变',
    await card.isHidden()&&await serverResume.isVisible()&&same((await shelf()).active,sync)&&
    writes.length===beforeReload+1&&dialogs.every(kind=>kind==='beforeunload')&&
    await page.evaluate(async first=>(await api('/api/tasks/'+first)).conversation.turns.length===1,first));
  await capture('recovery-synced');
}).catch(error=>{console.error(error);process.exitCode=1;});
