/* Real session storage, with only the second insertion denied. A later
   editor can acquire a new handle to the same key before undo runs. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-transfer-storage',async({page,at,check,settle,capture,sizes})=>{
  const schedule='/api/workspace-schedule';
  const base=await page.evaluate(async path=>{
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const settings=await api(path,{revision:0,enabled:false,auto_start:false,daily_time:'08:10',timezone:'UTC',
      tasks:[{agent_id:agent.id,agent_revision:agent.revision,execution_mode:'conversation',change_id:'handover',
        goal:'核对各仓交接明细',grant:false,consent:false,mcp_consent:false,weekdays:[1,3,5],date_overrides:{}}]});
    navigate('daily');
    return settings;
  },schedule);
  const ready=()=>page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='daily'&&
    state.dailyOperations?.settings.revision===1);
  await ready();await sizes(1280,'light','100%',800);
  const original='QC-701 本页已有的南仓复核单',first='QC-702 早班交接',second='QC-703 中班交接',
    third='QC-704 夜班交接',edited=second+'，补录一份新回执';
  const writes=[],leaks=[];
  page.on('request',req=>{
    const path=new URL(req.url()).pathname;
    if(!path.startsWith('/api/'))return;
    if(req.method()!=='GET')writes.push(path);
    if((req.url()+(req.postData()||'')).includes('QC-70'))leaks.push(path);
  });
  const json=await page.evaluate(({base,original,goals})=>{
    const origin=directorySaveOrigin(),updated_at=Date.now();
    const record=goal=>({kind:'templates',base,draft:{...base,tasks:[{...base.tasks[0],goal}]},
      pending:false,position:null,day:'',until:''});
    dailyDraftStore.write(origin,null,record(original));
    render();
    const items=goals.map((goal,i)=>({updated_at:updated_at-i,record:record(goal)}));
    // Cursor and timestamp differences must not defeat duplicate checks.
    items[4].record.position={index:0,start:1,end:3,direction:'forward',top:0};
    return dailyDraftFile.encode(origin,items);
  },{base,original,goals:[first,second,third,original,first]});
  const file={name:'daily-copies.json',mimeType:'application/json',buffer:Buffer.from(json)};
  const copies=()=>page.evaluate(()=>Object.entries(sessionStorage)
    .filter(([key])=>key.startsWith('daily-draft:v1:'))
    .map(([key,raw])=>({key,raw,goal:JSON.parse(raw).record.draft.tasks[0].goal}))
    .sort((a,b)=>a.key.localeCompare(b.key)));
  const contains=(rows,prior)=>prior.every(item=>rows.some(row=>same(item,row)));
  const goals=(rows,...expected)=>same(rows.map(r=>r.goal).sort(),expected.sort());
  const field=id=>at('#daily-transfer-'+id),list=field('list'),submit=field('submit'),done=field('done');
  const undo=field('undo'),error=field('error'),status=field('status');
  const row=i=>list.locator('[data-transfer-row="'+i+'"]');
  const states=()=>list.locator('input[data-transfer-select]').evaluateAll(inputs=>
    inputs.map(box=>box.disabled?'disabled':box.checked?'selected':'unselected'));
  const restore=async()=>{
    await submit.press('Enter');await done.waitFor();await settle();
  };
  const open=async()=>{
    await at('#daily-draft-transfer').click();await field('dialog').waitFor();
    await field('file').setInputFiles(file);
    await row(4).waitFor();await at('#daily-transfer-list[aria-busy=false]').waitFor();
  };
  const close=async()=>{
    await done.press('Enter');await field('dialog').waitFor({state:'hidden'});
    await page.waitForFunction(()=>!document.getElementById('daily-transfer-list').childElementCount);
    await settle();
  };
  const before=await copies();
  await open();
  check('已有副本与文件内重复项均被排除，光标位置和编辑时间不影响去重',
    goals(before,original)&&same(await copies(),before)&&
    same(await states(),['selected','selected','selected','disabled','disabled'])&&
    (await row(3).innerText()).includes('本页已有')&&(await row(4).innerText()).includes('文件内重复'));

  await page.evaluate(()=>{
    const set=Storage.prototype.setItem,attempts=[],prefix=dailyDraftStore.prefix(directorySaveOrigin());
    window.releaseQuota=()=>{Storage.prototype.setItem=set;delete window.releaseQuota;return attempts;};
    Storage.prototype.setItem=function(key,raw){
      if(this===sessionStorage&&key.startsWith(prefix)){
        attempts.push(JSON.parse(raw).record.draft.tasks[0].goal);
        if(attempts.length>=2)throw new DOMException('No more draft storage','QuotaExceededError');
      }
      return set.call(this,key,raw);
    };
  });
  let attempts;
  try{await restore();}
  finally{attempts=await page.evaluate(()=>window.releaseQuota());}
  const partial=await copies();
  check('第 2 份写入遇到配额限制后停止，保留第 1 份及本页原始副本',
    same(attempts,[first,second])&&goals(partial,original,first)&&contains(partial,before)&&
    (await status.innerText()).includes('1 / 3')&&(await error.innerText()).includes('存储空间已满')&&
    (await row(0).innerText()).includes('已恢复')&&(await row(1).innerText()).includes('恢复失败')&&
    (await row(2).innerText()).includes('未恢复')&&await undo.isVisible()&&!writes.length);
  await capture('partial-quota');await close();
  await open();
  check('恢复存储后重开原文件，只勾选上次失败和未尝试的两份',
    same(await states(),['disabled','selected','selected','disabled','disabled'])&&
    (await row(0).innerText()).includes('本页已有')&&same(await copies(),partial));
  await restore();
  const complete=await copies();
  check('重试仅新增两份，先前成功的副本与已有副本逐字不变',
    goals(complete,original,first,second,third)&&contains(complete,partial)&&
    (await status.innerText()).includes('2 / 2')&&!(await error.textContent())&&await undo.isVisible());

  // Simulate an editor saving the first of the two newly restored copies.
  const change=await page.evaluate(({second,edited})=>{
    const origin=directorySaveOrigin(),store=dailyDraftStore;
    const entry=store.list(origin).find(e=>e.record.draft.tasks[0].goal===second);
    const record=structuredClone(entry.record);
    record.draft.tasks[0].goal=edited;
    const saved=store.write(origin,entry,record);
    return saved.key===entry.key&&!store.current(origin,entry)&&store.current(origin,saved);
  },{second,edited});
  const changed=await copies();
  check('其他编辑器在同一键上保存了新内容，原恢复记录已过期',
    change&&goals(changed,original,first,edited,third)&&contains(changed,partial));
  await undo.press('Enter');await undo.waitFor({state:'hidden'});
  const after=await copies();
  check('撤销只移除本次未改动的副本，跳过已编辑的副本并逐项说明结果',
    same(after,changed.filter(item=>item.goal!==third))&&contains(after,partial)&&
    (await row(1).innerText()).includes('无法撤销')&&(await row(2).innerText()).includes('已撤销')&&
    (await status.innerText()).includes('已撤销 1')&&(await error.innerText()).includes('未删除')&&!writes.length);
  await capture('undo-protected-edit');await close();

  // An independent insertion after preview changes what the user approved.
  await open();
  check('修改过的副本保留，源文件的原内容仍可另行恢复',
    same(await states(),['disabled','selected','selected','disabled','disabled']));
  await page.evaluate(json=>{
    dailyDraftStore.write(directorySaveOrigin(),null,JSON.parse(json).items[1].record);
  },json);
  const concurrent=await copies();
  await submit.press('Enter');await error.waitFor();
  check('核对后新增同内容副本时，确认会先更新列表并暂停整批恢复',
    goals(concurrent,original,first,edited,second)&&contains(concurrent,after)&&same(await copies(),concurrent)&&
    same(await states(),['disabled','disabled','selected','disabled','disabled'])&&
    (await error.innerText()).includes('已变化')&&await done.isHidden()&&await submit.isEnabled());
  await restore();
  check('再次明确确认才写入剩余一份，已有四份不变',
    goals(await copies(),original,first,edited,second,third)&&contains(await copies(),concurrent));
  await undo.click();await undo.waitFor({state:'hidden'});
  check('正常撤销只清理最后一次恢复的副本，没有遗留错误',
    same(await copies(),concurrent)&&!(await error.textContent())&&(await status.innerText()).includes('已撤销 1'));
  await close();await page.reload();await ready();
  const result=await page.evaluate(async url=>({overview:await api(url),runs:(await api('/api/runs')).counts.total}),schedule);
  check('刷新后剩余四份均可继续编辑，全程无草稿外发、服务端设置变更或任务派发',
    same(await copies(),concurrent)&&await at('#daily-drafts [data-daily-resume]').count()===4&&
    !writes.length&&!leaks.length&&same(result.overview.settings,base)&&!result.overview.plans.length&&result.runs===1);
}).catch(error=>{console.error(error);process.exitCode=1;});
