/* Real competing autosaves and an accepted task whose network response is
 * lost. Both tabs run in the same disposable mock workspace. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-recovery-faults',async({page,at,check,settle,capture})=>{
  const peer=await page.context().newPage(),prefix='task-local:v1:';
  const errors=[],posts=[],unexpected=[],lookups=[];
  peer.setDefaultTimeout(10000);
  peer.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(path.startsWith('/api/task-submissions/'))lookups.push([request.method(),path]);
    if(request.method()==='GET'||!path.startsWith('/api/'))return;
    if(path==='/api/tasks'&&request.method()==='POST')posts.push(request.postDataJSON());
    else unexpected.push(path);
  });
  let cancelLeave=false;
  page.on('dialog',async dialog=>{
    if(dialog.type()!=='beforeunload')errors.push(dialog.type());
    if(cancelLeave)await dialog.dismiss();else await dialog.accept();
  });
  const ready=async(tab=page)=>{
    await tab.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench'&&!state.selected);
    await tab.locator('#workbench-new-task').waitFor();
  };
  const home=async()=>{await page.evaluate(()=>navigate('workbench'));await ready();};
  const reload=async()=>{await page.reload();await ready();};
  const goal=at('#task-goal'),restore=at('#workbench-restore-task-local'),local=at('#task-local-resume');
  const resume=at('#workbench-resume-task'),pending=at('#workbench-review-task');
  const draft=()=>peer.evaluate(()=>api('/api/task-draft'));
  const count=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const entries=()=>page.evaluate(prefix=>Object.entries(sessionStorage).filter(([k])=>k.startsWith(prefix)),prefix);
  const raw=key=>page.evaluate(key=>sessionStorage.getItem(key),key);
  const seed=(key,value)=>page.evaluate(([key,value])=>sessionStorage.setItem(key,value),[key,value]);
  const warning=at('#task-local-status'),retry=at('#task-local-retry');
  // Refuse only local settings writes. Leave the independent pending
  // submission store and earlier settings snapshots readable.
  const denyWrites=()=>page.evaluate(prefix=>{
    const set=Storage.prototype.setItem;
    window.failedSettingsWrites=0;
    Storage.prototype.setItem=function(key,value){
      if(this===sessionStorage&&key.startsWith(prefix)){
        window.failedSettingsWrites++;
        throw new DOMException('fixture local settings quota','QuotaExceededError');
      }
      return set.call(this,key,value);
    };
    window.allowSettingsWrites=()=>{Storage.prototype.setItem=set;};
  },prefix);
  const retryLocal=async()=>{
    await page.evaluate(()=>window.allowSettingsWrites());
    await retry.click();await retry.waitFor({state:'hidden'});
  };
  const edit=async button=>{
    await button.click();await goal.waitFor();
    await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.draftSaving);
  };
  const updateElsewhere=async text=>{
    await peer.locator('#task-goal').fill(text);
    await peer.waitForFunction(text=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
      !taskJourney.draftIssue&&state.savedTaskDraft?.draft?.goal===text,text);
    return draft();
  };
  // Trigger navigation in the same event loop turn as the last input.
  // There is no Playwright round trip in which the 450ms timer could run.
  const pasteAndReload=async text=>{
    await goal.click();
    await Promise.all([page.waitForEvent('domcontentloaded'),goal.evaluate((el,text)=>{
      el.value=text;
      el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:text}));
      location.reload();
    },text)]);
    await ready();
  };
  const conflict=async(kind,latest,value)=>{
    await edit(restore);
    await at('#task-draft-status').waitFor();
    // A change after recovery must not silently replace the new server draft.
    const revised=value+'，本页继续编辑';
    const resumed=await goal.inputValue();
    await goal.fill(revised);await page.waitForTimeout(550);
    return resumed===value&&await goal.inputValue()===revised&&
      (await at('#task-draft-comparison').textContent()).includes(latest.draft.goal)&&
      await page.evaluate(kind=>taskJourney.draftIssue?.kind===kind,kind)&&
      same(await draft(),latest)&&!unexpected.length;
  };
  await home();await peer.goto(page.url());await ready(peer);
  const agent=await peer.evaluate(async()=>(await api('/api/agents?view=catalog')).agents[0].id);
  await peer.locator('#workbench-new-task').click();
  await peer.locator('#task-agent').selectOption(agent);
  const initial=await updateElsewhere('服务端原设置 A');
  const own='新表单独有目标 B 📝\n保留末尾两个空格  ';
  await edit(at('#workbench-new-task'));await at('#task-agent').selectOption(agent);
  await pasteAndReload(own);
  const records=await entries();
  check('已有自动草稿时刚粘贴就刷新，工作台分别提供本页和服务端版本',
    records.length===1&&await restore.isVisible()&&await resume.isVisible()&&same(await draft(),initial));
  const [[key,original]]=records,entry=JSON.parse(original);
  check('本页设置逐字保留目标及智能体，不继承原草稿所有权或任何授权',
    key.endsWith(entry.id)&&entry.draft.goal===own&&entry.draft.agent_id===agent&&!entry.ownsDraft&&
    !['consent','mcp_consent','grant','scenario','request_id'].some(k=>Object.hasOwn(entry.draft,k))&&
    await page.evaluate(value=>!JSON.stringify(localStorage).includes(value),own.slice(0,6)));
  const second=await updateElsewhere('另一页更新的设置 A2');
  check('恢复全新表单会对照另一页最新设置，继续输入不触发覆盖',
    second.revision>initial.revision&&await conflict('existing',second,own)&&
    await page.evaluate(()=>!taskJourney.ownsDraft)&&!posts.length);
  await capture('new-form-conflict');

  // Save a genuine 202 receipt, but make the client observe a dropped
  // response. The original request id remains the only one to reconcile.
  const loseReceipt=async()=>{
    let accepted;
    await page.route('**/api/tasks',async route=>{
      const response=await route.fetch();
      accepted={status:response.status(),packet:await response.json()};
      await route.abort('connectionreset');
    },{times:1});
    await at('#task-start').click();await at('#task-submission-review').waitFor();
    if(accepted?.status!==202||accepted.packet.submission.request_id!==posts.at(-1)?.request_id)
      throw Error('服务未按原请求编号受理任务');
    return accepted.packet;
  };
  const openAccepted=async id=>{
    await at('#task-submission-open').click();
    await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id,id);
    await home();await reload();
  };
  const verifyAndRemove=async text=>{
    const all=await entries();
    if(all.length!==1||JSON.parse(all[0][1]).draft.goal!==text)throw Error('未能保留唯一的新目标副本');
    await edit(restore);
    if(await goal.inputValue()!==text)throw Error('实际恢复的目标不符');
    await at('#task-keep-local').click();await at('#create-dialog').waitFor({state:'hidden'});
    await at('#workbench-discard-task-local').click();
    await at('#confirm-submit').click();await local.waitFor({state:'hidden'});
    if((await entries()).length)throw Error('本页副本未移除');
  };
  const submitted=await goal.inputValue(),prior=await count();
  const accepted=await loseReceipt(),requestId=posts[0]?.request_id;
  check('任务已受理但丢失回执时只创建一次，原自动草稿保留',
    posts.length===1&&accepted.run.run_id&&requestId&&
    posts[0].goal===submitted.trim()&&posts[0].clear_draft===false&&await count()===prior+1&&
    same(await draft(),second));
  const afterSubmit='等待核对期间继续写的目标';
  await pasteAndReload(afterSubmit);
  check('强刷优先核对未决提交，不显示普通本页恢复入口或自动重发',
    await pending.isVisible()&&await restore.isHidden()&&await local.isHidden()&&
    posts.length===1&&!lookups.length&&same(await draft(),second));
  await edit(pending);
  check('核对前保留原提交编号和之后编辑的目标，禁止直接再次提交',
    await goal.inputValue()===afterSubmit&&await at('#task-start').isDisabled()&&
    await page.evaluate(()=>taskJourney.submission?.payload.request_id)===requestId&&!lookups.length);
  await at('#task-submission-review').click();await at('#task-submission-open').waitFor();
  check('用户核对只按原请求编号读取已受理任务，原目标和后续编辑分开显示',
    same(lookups,[['GET','/api/task-submissions/'+requestId]])&&posts.length===1&&
    await at('#task-submission-original-text').textContent()===submitted.trim()&&
    await goal.inputValue()===afterSubmit);
  await capture('accepted-original');
  await denyWrites();await at('#task-submission-open').click();await retry.waitFor();
  check('新目标无法单独保留时暂不打开原任务，回执和编辑内容仍可重试',
    await page.evaluate(()=>window.failedSettingsWrites>0)&&await warning.isVisible()&&
    await goal.inputValue()===afterSubmit&&await at('#task-submission-open').isVisible()&&
    await page.evaluate(()=>readTaskSubmission()?.payload.request_id)===requestId&&!(await entries()).length);
  await retryLocal();
  await openAccepted(accepted.run.run_id);
  const remaining=await entries();
  check('打开原任务并刷新仅保留受理后修改的新目标，原提交设置不复活',
    await pending.isHidden()&&await restore.isVisible()&&await resume.isVisible()&&
    remaining.length===1&&JSON.parse(remaining[0][1]).draft.goal===afterSubmit&&
    same(await draft(),second)&&await count()===prior+1&&posts.length===1);
  await verifyAndRemove(afterSubmit);
  check('受理后修改的目标可独立恢复和移除，不影响另一页自动草稿',same(await draft(),second));

  // The server accepts the second task. The handoff to submission storage
  // succeeds, but cleanup of the old copy is denied until the page reloads.
  const unchanged='已经成功提交且没有再修改的原目标';
  await edit(at('#workbench-new-task'));await at('#task-agent').selectOption(agent);
  await goal.fill(unchanged);
  const [[oldKey,oldRaw]]=await entries();
  await page.evaluate(prefix=>{
    const remove=Storage.prototype.removeItem;
    window.blockedCleanup=0;
    Storage.prototype.removeItem=function(key){
      if(this===sessionStorage&&key.startsWith(prefix)){
        window.blockedCleanup++;throw new DOMException('fixture blocked cleanup','SecurityError');
      }
      return remove.call(this,key);
    };
  },prefix);
  const again=await loseReceipt();
  const refused=await page.evaluate(()=>window.blockedCleanup>0);
  await reload();
  check('交接时旧副本清理失败，刷新仍优先核对原提交且不新增任务',
    refused&&JSON.parse(oldRaw).draft.goal===unchanged&&await pending.isVisible()&&await restore.isHidden()&&
    posts.length===2&&await count()===prior+2);
  await edit(pending);await at('#task-submission-review').click();await at('#task-submission-open').waitFor();
  await openAccepted(again.run.run_id);
  check('恢复存储后核对未修改的已受理目标，旧副本不会再次出现',
    await pending.isHidden()&&await restore.isHidden()&&await raw(oldKey)===null&&!(await entries()).length&&
    same(await draft(),second)&&posts.length===2);

  const copy='明确保留并另建的本页目标';
  await edit(at('#workbench-new-task'));await at('#task-agent').selectOption(agent);
  await goal.fill('第三笔需要核对的提交');await loseReceipt();await goal.fill(copy);
  await at('#task-submission-review').click();await at('#task-submission-copy').click();
  await reload();
  check('另建任务后未再次编辑就刷新，仍能恢复本页修改且不自动提交',
    await pending.isHidden()&&await restore.isVisible()&&posts.length===3&&await count()===prior+3&&
    same(await draft(),second));
  await verifyAndRemove(copy);
  check('三次受理分别只核对各自的原请求编号，未自动重放',
    new Set(posts.map(p=>p.request_id)).size===3&&
    same(lookups,posts.map(p=>['GET','/api/task-submissions/'+p.request_id])));

  const stale='正在编辑服务端草稿的本页更改';
  await edit(resume);await pasteAndReload(stale);
  const [[ownedKey,ownedRaw]]=await entries(),snapshot=JSON.parse(ownedRaw);
  const third=await updateElsewhere('又一次改版的设置 A3');
  check('原先继续自动草稿的本页版本已经过期，恢复后必须核对新版本',
    snapshot.ownsDraft&&snapshot.revision===second.revision&&third.revision>second.revision&&
    await conflict('conflict',third,stale));
  await capture('stale-owned-version');

  const previous=await raw(ownedKey),blocked='浏览器拒绝保存期间输入的内容 🧪';
  await denyWrites();await goal.fill(blocked);
  await retry.waitFor();
  check('标签页拒绝写入时说明恢复风险并提供重试，先前副本不会被清空',
    await page.evaluate(()=>window.failedSettingsWrites>0)&&await warning.isVisible()&&
    (await warning.innerText()).length>0&&await retry.isEnabled()&&await raw(ownedKey)===previous&&
    await goal.inputValue()===blocked&&same(await draft(),third));
  await capture('blocked-tab-storage');
  cancelLeave=true;
  try{
    await goal.click();
    const [prompt]=await Promise.all([page.waitForEvent('dialog'),
      page.evaluate(()=>{setTimeout(()=>location.reload(),0);})]);
    await settle();
    check('恢复副本尚未写入时触发浏览器离开保护，取消刷新保留正在编辑的目标',
      prompt.type()==='beforeunload'&&await goal.inputValue()===blocked&&await raw(ownedKey)===previous);
  }finally{cancelLeave=false;}
  await retryLocal();
  check('恢复存储后重试仅更新本页副本，不替换另一页的服务器草稿',
    JSON.parse(await raw(ownedKey)).draft.goal===blocked&&same(await draft(),third)&&!unexpected.length);
  await reload();

  const intact=await raw(ownedKey),record=JSON.parse(intact);
  const marker='RecoveryScopePrivate';
  const forged={...record,draft:{...record.draft,goal:marker+' <img id="recovery-injection">'}};
  const foreign={...forged,scope:{...forged.scope,principal:forged.scope.principal+'-other'}};
  const foreignKey=await page.evaluate(row=>taskRecoveryStore.prefix(row.scope)+row.id,foreign);
  await seed(foreignKey,JSON.stringify(foreign));
  const cases=[['租户','tenant'],['账号','principal'],['空间','workspace'],['项目','project']].map(
    ([label,name])=>[label+'不符',{...forged,scope:{...record.scope,[name]:record.scope[name]+'-other'}}]);
  cases.push(['编号不符',{...forged,id:'00000000-0000-4000-8000-000000000001'}],
    ['版本未知',{...forged,version:42}],['含授权字段',{...forged,draft:{...forged.draft,grant:true}}],
    ['无法解析',JSON.stringify(forged).slice(0,-1)]);
  // Swap values under the expected key. Checking the prefix alone must
  // never make a record belonging to another principal restorable.
  for(const [label,value] of cases){
    const bytes=typeof value==='string'?value:JSON.stringify(value);
    await seed(ownedKey,bytes);await reload();
    check('本页记录'+label+'时禁止恢复，不显示正文且保留原始记录',
      (await restore.isHidden()||await restore.isDisabled())&&await resume.isVisible()&&
      !(await at('body').textContent()).includes(marker)&&!await at('#recovery-injection').count()&&
      !(await goal.inputValue()).includes(marker)&&await raw(ownedKey)===bytes);
  }
  await seed(ownedKey,intact);await reload();await edit(restore);
  check('恢复正确范围的副本后可找回重试内容，仍须核对最新服务端草稿',
    await goal.inputValue()===blocked&&await raw(foreignKey)===JSON.stringify(foreign)&&
    await at('#task-draft-status').isVisible()&&
    (await at('#task-draft-comparison').textContent()).includes(third.draft.goal));
  check('只有三次明确点击开始任务才产生提交，服务端草稿无额外写入',
    !errors.length&&!unexpected.length&&posts.length===3&&await count()===prior+3&&same(await draft(),third));
}).catch(error=>{console.error(error);process.exitCode=1;});
