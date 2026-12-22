/* Use two tabs and a disposable service's real SQLite writes. Drop only the
 * browser response so recovery must identify a change that already committed. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('prompt-recovery',async({page,at,check,settle,capture})=>{
  const path='/api/prompt-templates',field=name=>at('#prompt-'+name);
  const open=at('#task-goal-prompts'),goal=at('#task-goal'),dialog=field('dialog');
  const title=field('title'),body=field('body'),review=field('check'),preview=field('preview');
  const apply=field('apply'),fork=field('fork'),alert=field('alert');
  const row=id=>field('list').locator('[data-prompt-id="'+id+'"]');
  const matches=(r,method)=>new URL(r.url()).pathname===path&&r.request().method()===method;
  const items=()=>page.evaluate(async path=>(await api(path)).items,path);
  const writes=[],tasks=[];
  page.on('request',request=>{
    if(request.method()!=='POST')return;
    const route=new URL(request.url()).pathname;
    if(route===path)writes.push(request.postDataJSON());
    if(route==='/api/tasks')tasks.push(request.postDataJSON());
  });
  const read=async button=>{
    const [response]=await Promise.all([page.waitForResponse(r=>matches(r,'GET')),button.click()]);
    await response.finished();await settle();
    return response.ok();
  };
  const dropReply=async button=>{
    let accepted;
    await page.route('**'+path,async route=>{
      const response=await route.fetch();
      if(response.ok()&&route.request().method()==='POST')accepted=(await response.json()).item;
      await route.abort('failed');
    },{times:1});
    await button.click();await review.waitFor();
    return accepted;
  };
  const savedGoal=()=>page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty);
  const close=async()=>{await field('close').click();await dialog.waitFor({state:'hidden'});};

  const seed='先保留我的任务目标。',name='本周交付',text='核对本周交付时间。';
  await page.evaluate(()=>newTask());
  await goal.fill(seed);await savedGoal();
  await page.route('**'+path,r=>r.abort('failed'),{times:1});
  await open.click();await field('reload').waitFor();
  check('列表读取中断时可在原窗口重试，目标保留',await dialog.isVisible()&&await goal.inputValue()===seed&&!writes.length);
  const loaded=await read(field('reload'));
  await field('new').waitFor();
  check('重新读取成功后可新增指令，未发送写入',loaded&&!writes.length&&await field('new').isEnabled());
  await field('new').click();await title.fill(name);await body.fill(text);
  const created=await dropReply(field('save'));
  check('服务已保存但回执中断时提供核对入口',writes.length===1&&created?.id===writes[0].id&&
    created.revision===1&&created.body===text&&await review.isEnabled());
  const checked=await read(review);
  await row(created.id).waitFor();await preview.waitFor();
  check('保存核对只读回原文，没有再次创建或递增版本',checked&&writes.length===1&&await review.isHidden()&&
    await preview.textContent()===text&&(await items()).some(item=>item.id===created.id&&item.revision===1));

  // Keep the original editor open on v1 while a second real tab commits v2.
  const mine='按日期汇总未完成项。\n保留行尾  ',other='列出本周各项交付的负责人。',copy='本周交付（我的副本）';
  await field('edit').click();await body.fill(mine);
  const second=await page.context().newPage(),errors=[];
  second.setDefaultTimeout(10000);
  second.on('pageerror',error=>errors.push(error.message));
  try{
    await second.goto(page.url());
    await second.waitForFunction(()=>state.connected&&!state.busy);
    await second.evaluate(()=>newTask());
    await second.locator('#task-goal-prompts').click();
    await second.locator('#prompt-list [data-prompt-id="'+created.id+'"]').click();
    await second.locator('#prompt-edit').click();await second.locator('#prompt-body').fill(other);
    const [saved]=await Promise.all([second.waitForResponse(r=>matches(r,'POST')),second.locator('#prompt-save').click()]);
    const {item}=await saved.json();
    check('第二页保存同一条指令的新版本',saved.ok()&&item.id===created.id&&item.revision===2&&item.body===other&&!errors.length);
  }finally{await second.close();await page.bringToFront();}

  const [conflict]=await Promise.all([page.waitForResponse(r=>matches(r,'POST')),field('save').click()]);
  await at('#prompt-fork:visible,#prompt-check:visible').first().waitFor();
  if(!await fork.isVisible())await read(review);
  await fork.waitFor();await capture('conflict');
  check('旧版本更新被拒绝，保留本页未保存原文',conflict.status()===409&&writes.length===2&&writes[1].revision===1&&
    await body.inputValue()===mine&&await title.inputValue()===name);
  await fork.click();
  check('另存前保留全部输入，不立即提交',writes.length===2&&await body.inputValue()===mine);
  await title.fill(copy);await field('save').click();await body.waitFor({state:'hidden'});await preview.waitFor();
  const list=await items(),duplicate=list.find(item=>item.title===copy),current=list.find(item=>item.id===created.id);
  check('另存新编号后，第二页版本和本页副本分别保留',writes.length===3&&writes[2].revision===0&&
    list.length===2&&current?.revision===2&&current.body===other&&duplicate?.revision===1&&
    duplicate.id!==created.id&&duplicate.body===mine);
  check('核对与另存均不更改任务目标',await goal.inputValue()===seed&&!tasks.length);

  await row(duplicate.id).click();await field('delete').click();
  const deleted=await dropReply(field('delete-confirm'));
  check('删除回执中断时保留待核对状态',writes.length===4&&writes[3].delete===true&&
    deleted?.id===duplicate.id&&deleted.deleted===true&&await review.isEnabled());
  const reviewed=await read(review);
  await review.waitFor({state:'hidden'});await row(created.id).waitFor();
  const remaining=await items();
  check('删除核对只读取最新列表，保留另一页保存的指令',reviewed&&writes.length===4&&await row(duplicate.id).isHidden()&&
    remaining.length===1&&remaining[0].id===created.id&&remaining[0].body===other);
  await close();

  // The same template overflows at the caret and fits when replacing one character.
  const limit=await goal.evaluate(el=>el.maxLength),original='字'.repeat(limit-other.length+1);
  await goal.fill(original);await savedGoal();
  const select=async end=>{
    await goal.focus();await goal.evaluate((el,end)=>el.setSelectionRange(1,end),end);
    await open.click();await row(created.id).click();await preview.waitFor();await settle();
  };
  await select(1);
  if(await apply.isEnabled()){await apply.click();await alert.waitFor();}
  check('目标超出上限一个字时不截断、不插入，用户仍可核对原文',limit===2000&&await dialog.isVisible()&&
    await preview.textContent()===other&&await goal.inputValue()===original&&
    (await apply.isDisabled()||await alert.isVisible()));
  await capture('goal-limit');await close();await select(2);
  await apply.click();await dialog.waitFor({state:'hidden'});await savedGoal();
  const expected=original.slice(0,1)+other+original.slice(2);
  check('替换一个字恰好达到上限，目标和自动保存的草稿完整一致',expected.length===2000&&
    await goal.inputValue()===expected&&await page.evaluate(async()=> (await api('/api/task-draft')).draft.goal)===expected);
  check('原标签页仅提交四次明确的指令操作，未创建任务',writes.length===4&&!tasks.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
