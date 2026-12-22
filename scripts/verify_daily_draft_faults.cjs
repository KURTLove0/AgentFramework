/* Browser failures target only tab-local plan drafts. Verify the last good
   copy byte for byte, including when a removal confirmation becomes stale. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-faults',async({page,at,check,settle,capture,sizes})=>{
  const path='/api/workspace-schedule',prefix='daily-draft:v1:';
  const base=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const a=await api('/api/agents',{name:'入库复核员',description:'复核入库单',runtime:'mock',model:'',
      options:{},prompt:'核对入库日期和数量。',skills:[],mcp_servers:[],revision:0,definition});
    const settings=await api(path,{revision:0,enabled:false,auto_start:false,daily_time:'11:35',timezone:'UTC',
      tasks:[{goal:'统计入库数量',change_id:'inventory-001',execution_mode:'conversation',grant:false,consent:false,
        mcp_consent:false,agent_id:a.id,agent_revision:a.revision,weekdays:[1,2,3,4,5],date_overrides:{}}]});
    navigate('daily');return settings;
  },path);
  const ready=async()=>{
    await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='daily'&&
      state.dailyOperations?.settings.revision===1);
    await at('#daily-settings').waitFor();await settle();
  };
  await ready();
  await sizes(1280,'light','100%',800);
  const marker='CorruptPlanPrivateText',writes=[],leaks=[];
  page.on('request',req=>{
    const url=new URL(req.url());
    if(url.pathname.startsWith('/api/')&&req.method()!=='GET')writes.push(url.pathname);
    if((req.url()+' '+(req.postData()||'')).includes(marker))leaks.push(url.pathname);
  });
  const dialog=at('#operations-dialog'),goal=at('#daily-goal-0');
  const keep=at('#daily-draft-keep'),warning=at('#daily-draft-warning'),retry=at('#daily-draft-retry');
  const good=at('#daily-drafts [data-daily-draft-kind=templates]');
  const bad=at('#daily-drafts [data-daily-draft-kind=damaged]');
  const forget=bad.locator('[data-daily-forget]'),confirm=at('#confirm-dialog'),accept=at('#confirm-submit');
  const entries=()=>page.evaluate(prefix=>Object.entries(sessionStorage).filter(([k])=>k.startsWith(prefix)),prefix);
  const raw=key=>page.evaluate(key=>sessionStorage.getItem(key),key);
  const replace=(key,bytes)=>page.evaluate(([key,bytes])=>sessionStorage.setItem(key,bytes),[key,bytes]);
  const stored=async text=>{
    await page.waitForFunction(({prefix,text})=>Object.entries(sessionStorage).some(([key,value])=>
      key.startsWith(prefix)&&JSON.parse(value).record.draft.tasks[0].goal===text),{prefix,text});
    await settle();
  };
  const begin=async()=>{
    await at('#daily-settings').click();await goal.waitFor();await settle();
  };
  const closeWithCopy=async()=>{
    await keep.click();await dialog.waitFor({state:'hidden'});await settle();
  };
  const hidden=()=>page.evaluate(marker=>!document.body.textContent.includes(marker)&&
    !document.querySelector('#damaged-draft-markup')&&
    ![...document.querySelectorAll('input,textarea')].some(el=>el.value.includes(marker)),marker);
  const reloadDamaged=async()=>{
    await page.reload();await ready();await forget.waitFor();
  };
  const inspectDamage=async()=>{
    await forget.press('Enter');await confirm.waitFor();await settle();
  };
  const remove=async()=>{
    await accept.click();await confirm.waitFor({state:'hidden'});await settle();
  };
  const first='暂存第一份入库单，待补录单号';
  const blocked='标签页存储已满时继续录入 🧾';
  const latest='改为保留新的入库单号\nQC-001 & 交接日期';
  const second='另存草稿，按仓库列出实际到货日期';
  await begin();await goal.fill(first);await stored(first);
  const [[key,previous]]=await entries();
  check('已有可读取的本页副本，尚未提交设置',JSON.parse(previous).record.draft.tasks[0].goal===first&&!writes.length);

  // Simulate an exhausted storage quota, then denial of access to the same
  // key. Other browser stores and ordinary app requests stay available.
  await page.evaluate(prefix=>{
    const {getItem:get,setItem:set}=Storage.prototype;
    const matches=(target,key)=>target===sessionStorage&&String(key).startsWith(prefix);
    window.draftTest={mode:'quota',denied:0,full:0,read:key=>get.call(sessionStorage,key),
      allow:()=>{Storage.prototype.setItem=set;Storage.prototype.getItem=get;}};
    Storage.prototype.setItem=function(key,value){
      if(matches(this,key)&&window.draftTest.mode==='quota'){
        window.draftTest.full++;
        throw new DOMException('fixture quota','QuotaExceededError');
      }
      return set.call(this,key,value);
    };
    Storage.prototype.getItem=function(key){
      if(matches(this,key)&&window.draftTest.mode==='denied'){
        window.draftTest.denied++;
        throw new DOMException('fixture storage denied','SecurityError');
      }
      return get.call(this,key);
    };
  },prefix);
  await goal.fill(blocked);
  await retry.waitFor();
  check('存储空间耗尽时提示失败，可重试，旧副本完整保留',
    await page.evaluate(()=>window.draftTest.full>0)&&await warning.isVisible()&&await retry.isEnabled()&&
    await goal.inputValue()===blocked&&await raw(key)===previous&&!writes.length);
  await capture('draft-quota');
  await keep.click();await settle();
  check('保留草稿失败不会关闭编辑器或覆盖旧内容',
    await dialog.isVisible()&&await warning.isVisible()&&await goal.inputValue()===blocked&&await raw(key)===previous);
  await page.evaluate(()=>{window.draftTest.mode='denied';});
  await goal.fill(latest);await retry.click();await settle();
  check('读取权限被拒绝时继续保护最新输入，拒绝覆盖无法核对的副本',
    await page.evaluate(({key,previous})=>window.draftTest.denied>0&&window.draftTest.read(key)===previous,{key,previous})&&
    await goal.inputValue()===latest&&await retry.isVisible()&&await warning.isVisible()&&
    !await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))));
  // Keep the denial in place until the actual retry. A pending cursor save
  // can otherwise succeed between pointer events and hide the retry button.
  await retry.evaluate(button=>button.addEventListener('click',event=>{
    window.draftTest.retried=event.isTrusted;
    window.draftTest.allow();
  },{once:true,capture:true}));
  await retry.click();await stored(latest);await retry.waitFor({state:'hidden'});
  check('恢复存储后仅更新原副本，写入的是最后一次输入',
    await page.evaluate(()=>window.draftTest.retried)&&(await entries()).length===1&&
    JSON.parse(await raw(key)).record.draft.tasks[0].goal===latest&&
    await goal.inputValue()===latest&&!writes.length);
  await closeWithCopy();
  const intact=await raw(key);
  await begin();
  check('新开的编辑器使用已保存设置，不替换先前暂存的草稿',
    await goal.inputValue()===base.tasks[0].goal&&await raw(key)===intact);
  await goal.fill(second);await closeWithCopy();
  const rows=await entries(),sibling=rows.find(([k])=>k!==key);
  check('两份草稿分开保留，没有覆盖第一份或写入服务端',
    rows.length===2&&await good.count()===2&&await raw(key)===intact&&
    JSON.parse(sibling[1]).record.draft.tasks[0].goal===second&&!writes.length);

  // A record under the right key may still belong to another principal.
  // No user-provided text from that record should reach the page or API.
  const corrupt=JSON.parse(intact),origin=JSON.parse(corrupt.origin);
  origin[1]+='-other';
  corrupt.origin=JSON.stringify(origin);
  corrupt.record.draft.tasks[0].goal=marker+' <img id=damaged-draft-markup>';
  const damaged=JSON.stringify(corrupt);
  await replace(key,damaged);await reloadDamaged();
  check('记录归属与当前身份不符时屏蔽正文和恢复操作，另一份仍能恢复',
    await good.count()===1&&await bad.count()===1&&await good.locator('[data-daily-resume]').isVisible()&&
    !await bad.locator('[data-daily-resume]').count()&&await hidden()&&await raw(key)===damaged&&await raw(sibling[0])===sibling[1]);
  await capture('draft-damaged');
  await inspectDamage();
  check('移除损坏记录前要求确认，提示中没有泄露正文',await accept.isVisible()&&await hidden()&&await raw(key)===damaged);
  await confirm.locator('[data-close]').first().click();await confirm.waitFor({state:'hidden'});await settle();
  check('取消移除后两份副本逐字未变',await raw(key)===damaged&&await raw(sibling[0])===sibling[1]);
  await inspectDamage();
  const changed=damaged.slice(0,-1);
  await replace(key,changed);await remove();
  check('确认期间原键的内容发生变化时不删除新内容',
    await raw(key)===changed&&await raw(sibling[0])===sibling[1]&&await hidden());
  await reloadDamaged();
  check('刷新后损坏的 JSON 仍可单独移除，不能恢复或看到内容',
    await bad.count()===1&&!await bad.locator('[data-daily-resume]').count()&&await hidden()&&await raw(key)===changed);
  await inspectDamage();await remove();await bad.waitFor({state:'hidden'});
  check('重新核对并明确移除后只清理已查看的损坏副本',same(await entries(),[sibling])&&
    await good.count()===1&&await hidden());
  await good.locator('[data-daily-resume]').click();await goal.waitFor();await settle();
  check('另一份草稿仍可按原内容打开',await goal.inputValue()===second&&await hidden());
  await page.keyboard.press('Escape');await accept.click();await dialog.waitFor({state:'hidden'});await settle();
  const result=await page.evaluate(async path=>({overview:await api(path),runs:(await api('/api/runs')).counts.total}),path);
  check('全部明确移除后副本为空，未发送草稿内容、修改设置、生成计划或启动任务',
    !(await entries()).length&&!writes.length&&!leaks.length&&same(result.overview.settings,base)&&
    !result.overview.plans.length&&result.runs===1);
  await begin();await goal.fill(first);await stored(first);
  const [[originalKey,original]]=await entries();
  const changedCopy=JSON.parse(original);
  changedCopy.record.draft.tasks[0].goal=second;
  const external=JSON.stringify(changedCopy);
  await replace(originalKey,external);
  await goal.fill(latest);await retry.waitFor();
  check('编辑途中存储内容变化时，原窗口不会覆盖新内容',
    (await retry.innerText()).includes('另存一份')&&await raw(originalKey)===external);
  await retry.click();await stored(latest);await closeWithCopy();
  check('另存新副本后可以关闭，原键的内容未被改动',
    (await entries()).length===2&&await raw(originalKey)===external&&await good.count()===2&&!writes.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
