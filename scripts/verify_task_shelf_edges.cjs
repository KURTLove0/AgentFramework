/* Exercise command search, autosave timing, capacity and post-resume races
 * against an isolated service. A second client changes the same user's draft. */
'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-shelf-edges',async({page,first,at,check,active,settle,sizes,capture})=>{
  const path='/api/task-shelf',draftPath='/api/task-draft',origin=page.url();
  const field=id=>at('#task-shelf-'+id),row=id=>at('button[data-shelf-id="'+id+'"]');
  const dialog=field('dialog'),search=field('search'),confirm=field('confirm'),compare=field('compare');
  const edit=at('#create-dialog'),goal=at('#task-goal'),stash=at('#task-stash');
  const entry=at('#workbench-task-shelf'),newTask=at('#workbench-new-task');
  const headers=await page.evaluate(()=>({'X-Agent-Workspace':state.workspaceId,'X-Agent-Token':state.meta.csrf_token}));
  const peer=async(url=path,data)=>{
    const response=await page.context().request.fetch(new URL(url,origin).href,{headers,method:data?'POST':'GET',data});
    if(!response.ok())throw Error(url+' returned '+response.status());
    return response.json();
  };
  const autosaves=[],writes=[],unexpected=[];
  page.on('request',request=>{
    if(['GET','HEAD'].includes(request.method()))return;
    const url=new URL(request.url()).pathname;
    if(url===draftPath)autosaves.push(request.postDataJSON());
    else if(url===path)writes.push(request.postDataJSON());
    else unexpected.push(url);
  });
  const responseFor=(url,method='GET')=>page.waitForResponse(r=>
    new URL(r.url()).pathname===url&&r.request().method()===method);
  const submit=async(expected=200)=>{
    const [response]=await Promise.all([responseFor(path,'POST'),confirm.click()]);
    if(response.status()!==expected)throw Error('Expected '+expected+', received '+response.status());
    await response.finished();await settle();
    return response.json();
  };
  const hide=async locator=>{await locator.waitFor({state:'hidden'});await settle();};
  const escape=async locator=>{await page.keyboard.press('Escape');await hide(locator);};
  const home=async()=>{
    await page.evaluate(()=>navigate('workbench'));
    await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
    await entry.waitFor();await settle();
  };
  const open=async shortcut=>{
    if(shortcut){
      await page.keyboard.press(shortcut);
      await at('#command-input').fill('任务暂存箱');
      await at('#command-results [data-command][aria-selected=true]').filter({hasText:'任务暂存箱'}).waitFor();
    }
    const [response]=await Promise.all([responseFor(path),
      shortcut?at('#command-input').press('Enter'):entry.click()]);
    await response.finished();await search.waitFor();await settle();
    return response.json();
  };
  const start=async()=>{
    await newTask.click();await goal.waitFor();
    await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.draftSaving);
  };
  const saved=async text=>{
    await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
      !taskJourney.draftIssue&&!taskHasChanges());
    const {active}=await peer();
    if(active.draft?.goal!==text)throw Error('未能自动保存初始目标');
    return active;
  };
  const choose=async id=>{
    await row(id).click();await field('resume').click();await confirm.waitFor();await settle();
  };
  // Perform input, blur and click within a single browser turn, regardless of
  // the cost of a Playwright round trip on a slow CI runner.
  const immediate=async text=>{
    await goal.evaluate((el,text)=>{
      el.focus();el.value=text;
      el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:text}));
      const button=document.getElementById('task-stash');button.focus();button.click();
    },text);
    await confirm.waitFor();await settle();
  };

  await sizes(1280,'light','100%',800);
  const empty=await open('Control+k');
  check('任务对话可用 Ctrl+K 打开空暂存箱，搜索自动聚焦且不切换页面',
    !empty.items.length&&!empty.active.draft&&await active()==='task-shelf-search'&&
    await at('#command-dialog').isHidden()&&new URL(page.url()).hash==='#/runs/'+first);
  await escape(dialog);await home();await start();
  await stash.click();await settle();
  check('空目标点击暂存只提示并聚焦目标，不写入任何设置',
    await dialog.isHidden()&&await edit.isVisible()&&await active()==='task-goal'&&
    (await edit.locator('.dialog-notice').textContent()).includes('目标')&&!writes.length&&!autosaves.length);
  await edit.locator('.toast-dismiss').click();

  // Delay the reply after the service has committed, so the test cannot
  // confuse a blocked request with an autosave that never ran.
  await page.evaluate(path=>{
    const original=window.fetch;
    window.fetch=async(input,options)=>{
      if(new URL(input,location.href).pathname!==path||options?.method!=='POST')return original(input,options);
      window.fetch=original;
      const result=await original(input,options);
      return new Promise(resolve=>{window.finishAutosave=()=>{delete window.finishAutosave;resolve(result);};});
    };
  },draftPath);
  const waiting='逐一确认候补供应商的报价',edited=waiting+'，并补全联系人。';
  await goal.fill(waiting);await page.waitForFunction(()=>!!window.finishAutosave);
  const pending=(await peer()).active;
  await goal.fill(edited);await stash.click();await confirm.waitFor();await settle();
  await confirm.evaluate(button=>button.click());
  check('自动保存已提交但回执仍在路上时，暂存确认等待并阻止提交',
    pending.draft.goal===waiting&&await confirm.isDisabled()&&!writes.length&&autosaves.length===1&&
    (await field('status').textContent()).includes('自动保存')&&await goal.inputValue()===edited);
  await capture('shelf-waiting-for-autosave');
  await page.evaluate(()=>finishAutosave());
  await page.waitForFunction(()=>!taskJourney.draftSaving&&document.getElementById('task-shelf-confirm')?.disabled===false);
  const settled=(await peer()).active;
  check('旧回执返回后等待输入期间的第二次自动保存，确认页显示最新目标',
    settled.revision===pending.revision+1&&settled.draft.goal===edited&&autosaves.length===2&&
    !writes.length&&(await compare.textContent()).includes(edited));
  const one=await submit();await hide(edit);
  check('确认使用最后一次自动保存的版本，清除对应草稿并且仅暂存一次',
    writes.length===1&&writes[0].revision===settled.revision&&same(writes[0].draft,settled.draft)&&
    one.receipt.cleared&&one.active.draft===null&&one.items.length===1&&same(one.items[0].draft,settled.draft));

  await start();
  const pasted='核对上周签收单',updated='核对本周签收单\n保留末尾空格  ';
  await immediate(pasted);
  check('刚粘贴便进入暂存确认，自动保存尚未发出',autosaves.length===2&&writes.length===1);
  await page.goBack();await hide(dialog);
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,first);
  const initial=await saved(pasted);
  check('同工作空间浏览器后退保留编辑器并恢复自动保存，未执行暂存',
    await edit.isVisible()&&await goal.inputValue()===pasted&&autosaves.length===3&&writes.length===1&&
    same((await peer()).items,one.items));
  await immediate(updated);
  check('自动保存计时器触发前打开确认，预览采用本页新值',
    (await compare.locator('pre').textContent())===updated&&same((await peer()).active,initial)&&autosaves.length===3);
  const two=await submit();await hide(edit);await home();
  await start();
  const quick='还没自动保存便暂存的全新目标';
  await immediate(quick);const three=await submit();await hide(edit);
  // Allow both cancelled 450 ms autosave timers to expire before checking
  // for a ghost draft or a duplicate write.
  await page.waitForTimeout(550);
  check('修改后立即暂存保留逐字输入，清除旧草稿且不会被定时器重新写回',
    two.receipt.cleared&&writes[1].revision===initial.revision&&writes[1].draft.goal===updated&&
    two.items.find(item=>item.id===two.receipt.id)?.draft.goal===updated&&autosaves.length===3);
  check('全新表单直接暂存不清理其他草稿，无迟到自动保存',
    writes[2].revision===null&&!three.receipt.cleared&&same(three.active,two.active)&&
    three.items.length===3&&three.items.find(item=>item.id===three.receipt.id)?.draft.goal===quick&&
    same((await peer()).active,three.active)&&writes.length===3);

  for(let i=three.items.length;i<60;i++){
    await peer(path,{action:'stash',request_id:randomUUID(),revision:null,draft:{goal:'测试用交接记录 '+(i+1)}});
  }
  await start();
  const fullGoal='第 61 份设置，暂存失败也要保留本页输入。';
  await goal.fill(fullGoal);
  const unshelved=await saved(fullGoal);
  const full=await peer();
  await stash.click();await confirm.waitFor();await submit(400);
  check('第 61 份暂存失败后保留已存的 60 份、自动草稿和本页输入',
    full.items.length===60&&same(await peer(),full)&&await edit.isVisible()&&await dialog.isVisible()&&
    (await field('error').textContent()).includes('60')&&await field('check').isHidden()&&
    await goal.inputValue()===unshelved.draft.goal&&await field('back').isEnabled());
  await capture('shelf-full');
  await field('back').click();await hide(dialog);
  check('容量不足可返回原编辑器继续操作，未提交、清空或重复保存',
    await active()==='task-stash'&&await goal.inputValue()===unshelved.draft.goal&&writes.length===4&&autosaves.length===4);
  await escape(edit);
  const listed=await open('Meta+k');
  check('⌘K 打开满箱目录可查看全部 60 份，工作台原草稿未变化',
    same(listed,full)&&await at('button[data-shelf-id]').count()===60&&await active()==='task-shelf-search');
  await search.fill('候补供应商');await choose(one.receipt.id);
  check('满箱仍允许交换，确认前逐项显示将取回和换入的目标',
    same(await compare.locator('pre').allTextContents(),[edited,unshelved.draft.goal])&&await confirm.isEnabled());
  const swap=await submit();await goal.waitFor();await settle();
  const displaced=swap.items.find(i=>i.id===swap.receipt.displaced_id);
  check('满箱原子交换只替换一份设置，取回后原草稿仍可找回',
    swap.items.length===60&&same(displaced?.draft,unshelved.draft)&&same(swap.active.draft,settled.draft)&&
    same(swap.items.filter(i=>i!==displaced),full.items.filter(i=>i.id!==one.receipt.id))&&await goal.inputValue()===edited);
  await escape(edit);

  // The run view does not poll the workbench draft. Its first draft GET
  // after resume belongs to preparation of the new-task form.
  await page.evaluate(id=>navigate('runs',id),first);
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,first);
  await open('Control+k');await choose(two.receipt.id);
  let newer;
  await page.route(u=>u.pathname===path,async route=>{
    const response=await route.fetch(),{active}=await response.json();
    newer=await peer(draftPath,{revision:active.revision,draft:{...active.draft,goal:'另一页在取回后刚刚保存的版本'}});
    await route.fulfill({response});
  },{times:1});
  const [preflight,resumed]=await Promise.all([responseFor(draftPath),submit()]);
  await preflight.finished();await at('#toast').filter({hasText:'核对'}).waitFor();
  await page.waitForFunction(()=>!taskJourney.opening);await settle();
  const after=await peer();
  check('取回成功后邻页已改版，预读拿到新版且不会误开旧设置或新草稿',
    resumed.active.draft.goal===updated&&newer.revision===resumed.active.revision+1&&
    same(await preflight.json(),newer)&&same(after.active,newer)&&same(after.items,resumed.items)&&
    await edit.isHidden()&&await dialog.isHidden()&&await at('#task-opening-dialog').isHidden());
  await capture('shelf-draft-changed');
  await home();await at('#workbench-resume-task').click();await goal.waitFor();await settle();
  check('明确回到工作台继续编辑时仅打开邻页保留的最新草稿',
    await goal.inputValue()===newer.draft.goal&&same(await peer(),after));
  check('边界操作未创建或发送任务，未重复暂存、交换或额外自动保存',
    !unexpected.length&&autosaves.length===4&&same(writes.map(w=>w.action),['stash','stash','stash','stash','resume','resume']));
}).catch(error=>{console.error(error);process.exitCode=1;});
