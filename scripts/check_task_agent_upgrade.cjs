/* Prove that legacy clients can still read the same data directory and
 * that old edits never acquire the version from a different set of settings. */
'use strict';
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
 const states=[],writes=[];
 const action=async(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
 const saved='/api/task-draft',shelf='/api/task-shelf';
 const goal=at('#task-goal'),agent=at('#task-agent'),message=at('#task-agent-info'),submit=at('#task-start');
 const shot=name=>page.screenshot({path:path.join(output,name+'.png')});
 const record=async label=>{
  const state=await action(shelf);
  states.push({label,...state});return state;
 };
 const transition=async(install,root=data)=>{
  await page.goto('about:blank');await stop();install();await start(root);await ready();
 };
 const pick=async id=>{
  await agent.selectOption(id);
  await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
    !taskJourney.draftIssue&&!taskHasChanges());
  return action(saved);
 };
 const locked=async(text,...parts)=>await goal.inputValue()===text&&await agent.inputValue()===''&&
   await submit.isDisabled()&&await message.evaluate((n,terms)=>terms.every(x=>n.textContent.includes(x)),parts)&&
   await page.evaluate(()=>['grant','consent','mcp_consent'].every(k=>!document.getElementById('create-form').elements[k].checked));
 const close=async()=>{
  await page.keyboard.press('Escape');await at('#create-dialog').waitFor({state:'hidden'});
 };
 const resume=async()=>{
  await at('#workbench-resume-task').press('Enter');await goal.waitFor();
 };
 const seed=await page.evaluate(async()=>{
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const body={name:'交付复核',description:'核对交付明细',runtime:'mock',model:'',options:{},
   prompt:'按日期列出明细。',skills:[],mcp_servers:[],revision:0,definition};
  const a=await api('/api/agents',body);
  return {id:a.id,body};
 });
 const initial={goal:'第一份旧任务，核对四月交付进展。',agent_id:seed.id};
 const second={goal:'第二份旧任务，核对五月发货明细。',agent_id:seed.id};
 const oldRequest={action:'stash',request_id:randomUUID(),revision:null,draft:second};
 const active=await action(saved,{revision:0,draft:initial});
 await action(shelf,oldRequest);
 const old=await record('old');
 check('旧版确实只保存智能体编号，自动草稿和暂存目标均可读',
  same(old.active.draft,initial)&&same(old.items[0].draft,second)&&old.items.length===1);
 page.on('request',r=>{
  const url=new URL(r.url()).pathname;
  if(url.startsWith('/api/')&&r.method()==='POST')writes.push({url,action:r.postDataJSON().action});
 });
 await transition(upgrade);
 await resume();
 check('从旧版升级不会猜测版本，编辑区保留目标与重选提醒',
  await locked(initial.goal,'未记录版本','当前 v1','重新选择')&&same(await record('upgraded'),old)&&!writes.length);
 await shot('legacy-draft');
 const pinned=await pick(seed.id);
 check('主动重选后才写入 v1，原目标不变',
  pinned.revision===active.revision+1&&pinned.draft.agent_revision===1&&pinned.draft.goal===initial.goal);
 await close();
 await at('#workbench-task-shelf').click();await at('#task-shelf-resume').waitFor();
 check('旧暂存显示未记录版本', (await at('#task-shelf-agent').innerText()).includes('未记录版本'));
 await at('#task-shelf-resume').click();await at('#task-shelf-confirm').waitFor();
 const compare=await at('#task-shelf-compare').innerText();
 check('交换前可分辨未知版本与已选 v1',compare.includes('未记录版本')&&compare.includes('v1'));
 await shot('legacy-swap');
 await at('#task-shelf-confirm').click();await goal.waitFor();
 const swap=await record('swap');
 check('交换后旧暂存仍需重选，原自动草稿带着 v1 移入暂存箱',
  await locked(second.goal,'未记录版本','重新选择')&&same(swap.active.draft,second)&&same(swap.items[0].draft,pinned.draft));
 await shot('legacy-shelf');
 await close();
 const current=await action('/api/agents/'+seed.id,{...seed.body,revision:1,prompt:'按负责人核对明细。'});
 await resume();
 check('旧记录在目录升级到 v2 后依然要求选择',current.revision===2&&await locked(second.goal,'未记录版本','当前 v2'));
 const confirmed=await pick(seed.id);
 await close();
 const both=await record('confirmed');
 check('同一智能体的草稿 v2 和暂存 v1 可独立保存',confirmed.draft.agent_revision===2&&
  same(both.active,confirmed)&&same(both.items,swap.items));
 await page.goto('about:blank');await stop();
 const backup=cli('--data-dir',data,'backup',archive);
 const verified=cli('verify-backup',archive),restored=cli('restore-backup',archive,copy);
 check('完整备份包含一份草稿和一份暂存，可验收并恢复到新目录',
  backup.valid&&verified.valid&&restored.valid&&verified.contents.counts.saved_task_drafts===1&&
  verified.contents.counts.shelved_tasks===1);
 rollback();await start(data);await ready();
 const legacy=await record('rollback');
 const unversioned=d=>{const {agent_revision,...other}=d;return other;};
 check('旧版可读取新草稿和暂存的原文，只看见原有字段',
  same(legacy.active.draft,unversioned(confirmed.draft))&&same(legacy.items[0].draft,unversioned(pinned.draft)));
 const changed=await action(saved,{revision:legacy.active.revision,draft:{...legacy.active.draft,goal:'回退后用旧版重新编辑的目标。'}});
 await transition(upgrade);
 const next=await record('reupgraded');
 await resume();
 check('旧版改写后重新升级，只对被改写的草稿撤销版本关联',
  await locked(changed.draft.goal,'未记录版本','当前 v2')&&same(next.active,changed)&&same(next.items,both.items));
 await shot('after-rollback');
 await close();
 await page.goto('about:blank');await stop();
 const hashes=await originalHashes();
 await start(copy);await ready();await resume();
 const fromCopy=await record('restored');
 check('从备份恢复后两份版本逐字一致，仍可继续已确认的 v2',
  same(fromCopy,both)&&await agent.inputValue()===seed.id&&await goal.inputValue()===second.goal&&
  await submit.isEnabled()&&(await message.innerText()).includes('v2'));
 await close();
 await at('#workbench-task-shelf').click();await at('#task-shelf-resume').click();
 await at('#task-shelf-confirm').waitFor();await shot('restored-exchange');
 await at('#task-shelf-confirm').click();await goal.waitFor();
 const exchanged=await record('restored-exchanged');
 check('恢复后交换 v1 和 v2，取出的 v1 要求重选，换入的 v2 仍保留',
  same(exchanged.active.draft,pinned.draft)&&same(exchanged.items[0].draft,confirmed.draft)&&
  await locked(initial.goal,'v1','当前 v2','重新选择'));
 await shot('restored-locked');
 await close();
 await at('#workbench-first-task').click();await at('#task-draft-restore').click();
 check('从独立表单切到已保存设置同样需要重选，不能绕过版本核对',
  await locked(initial.goal,'v1','当前 v2','重新选择')&&same(await record('reviewed'),exchanged));
 await shot('switch-to-saved');
 await at('#task-stash').click();await at('#task-shelf-confirm').click();
 await at('#create-dialog').waitFor({state:'hidden'});
 const stashed=await record('stashed-again');
 check('未确认时再次暂存，分别保留 v1 和 v2，自动草稿清空',
  !stashed.active.draft&&stashed.items.length===2&&same(stashed.items[0].draft,pinned.draft)&&
  same(stashed.items[1].draft,confirmed.draft));
 const permitted=[saved,shelf,'/api/agents/'+seed.id];
 check('仅执行预期的七次设置写入，未创建任务，恢复演练未更改源数据',
  writes.length===7&&writes.every(w=>permitted.includes(w.url))&&(await action('/api/runs')).counts.total===0&&
  same(hashes,await originalHashes()));
 return {states,writes,unchanged_files:hashes};
}
verifyRestore('agent-version',exercise,...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
