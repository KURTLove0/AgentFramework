/* Optional full-volume transfer through actual mock tasks. Keep the test data
 * and real download files inside the disposable fixture and browser contexts. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-backup-capacity',async({page,first,check,fs,capture})=>{
  const ids=await page.evaluate(async first=>{
    const {agents:[agent]}=await api('/api/agents');
    const ids=[first];
    for(let i=1;i<=100;i++){
      const {run}=await api('/api/tasks',{goal:'复核第 '+i+' 份仓库交接记录',agent_id:agent.id,
        agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      const deadline=Date.now()+30000;
      while(true){
        const {run:current}=await api('/api/tasks/'+run.run_id);
        if(current.status==='SUCCEEDED')break;
        if(Date.now()>deadline||!['CREATED','QUEUED','RUNNING','VERIFYING'].includes(current.status))
          throw Error('任务未完成 '+current.status);
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      ids.push(run.run_id);
    }
    navigate('workbench');return ids;
  },first);
  check('101 个不同的模拟任务均已完成',ids.length===101&&new Set(ids).size===101);
  const failures=[],lookups=[];
  const observe=p=>{
    p.on('pageerror',error=>failures.push(error.message));
    p.on('request',req=>{
      if(req.method()==='GET')return;
      if(new URL(req.url()).pathname!=='/api/draft-context')return failures.push('unexpected write');
      const body=req.postDataJSON();
      if(!same(Object.keys(body),['task_ids'])||!body.task_ids.every(id=>ids.includes(id)))failures.push('unexpected body');
      lookups.push(body.task_ids.length);
    });
  };
  const open=async p=>{
    await p.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.busy);
    await p.locator('#workbench-drafts').click();
    await p.waitForFunction(()=>document.querySelector('#draft-inbox-refresh')?.getAttribute('aria-busy')==='false');
  };
  const seed=Date.now();
  const expected=async(p,write=false)=>p.evaluate(({ids,seed,write})=>{
    const {tenant,principal}=state.meta;
    const stored=new Map(scanDraftCatalog().items.map(row=>[row.task,row]));
    return ids.every((id,i)=>{
      const text='  原稿编号 '+i+'\n'+'草稿'.repeat(6750)+'\n📦  ',updated_at=seed-i;
      if(write){
        // The first task already has a tab copy because the fixture opens it.
        // Write through the editor to keep both versions consistent.
        const scope=[tenant,state.workspaceId,principal,id].join(':');
        const record=readChatDraft(scope);
        record.text=text;record.updated_at=updated_at;
        return writeSharedChatDraft(record,readSharedChatDraft(scope))&&record.tabSaved;
      }
      const row=stored.get(id);
      return row?.text===text&&row.updated_at===updated_at&&!row.conflict;
    });
  },{ids,seed,write});
  await page.waitForFunction(()=>state.view==='workbench'&&!state.busy);
  await page.reload();await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.busy);
  observe(page);
  check('用编辑器保存逻辑写入 101 份双副本长稿',await expected(page,true));
  await page.reload();await open(page);
  check('真实任务的名称按 100 和 1 两批核对',same(lookups,[100,1])&&await expected(page));
  await page.locator('#draft-inbox-backup').click();
  await page.locator('#draft-backup-all').click();
  const downloads=[],selected=[];
  for(const count of [100,1]){
    const chosen=page.locator('[data-backup-task]:checked');
    check('下载前仅勾选本批的 '+count+' 条草稿',await chosen.count()===count);
    const [item]=await Promise.all([page.waitForEvent('download'),page.locator('#draft-backup-submit').click()]);
    const bytes=await fs.readFile(await item.path());
    const packet=JSON.parse(bytes);
    check('实际下载的 '+count+' 条草稿在大小限制内',packet.items.length===count&&bytes.length<=4*1024*1024&&
      (count!==100||bytes.length>4000000));
    selected.push(...packet.items.map(row=>row.task));
    downloads.push({file:await item.path(),count,bytes:bytes.length});
    if(count===100){
      await capture('first-batch');await page.locator('#draft-backup-next').click();
    }
  }
  check('两次导出按编辑时间覆盖全部任务，没有重复或遗漏',same(selected,ids));
  const target=await page.context().browser().newPage({reducedMotion:'reduce'});
  try{
    observe(target);await target.goto(page.url());await open(target);
    await target.locator('#draft-inbox-restore').click();
    for(const {file,count} of downloads){
      await target.locator('#draft-backup-file').setInputFiles(file);
      await target.waitForFunction(n=>document.querySelectorAll('[data-backup-task]:enabled').length===n,count);
      await target.locator('#draft-backup-all').click();
      await target.locator('#draft-backup-submit').click();
      await target.waitForFunction(n=>document.getElementById('draft-backup-status')?.innerText.includes('已恢复 '+n+' 份'),count);
      check('完整恢复 '+count+' 条，成功后不再选中',!await target.locator('[data-backup-task]:checked').count()&&
        await target.locator('[data-backup-task]:disabled').count()===count);
    }
    await target.reload();await target.waitForFunction(()=>state.connected&&!state.busy);
    check('刷新后全部 101 份正文、起止空白和原始时间与源浏览器一致',await expected(target)&&await expected(page));
    check('两批任务均在预览和恢复前核对，没有发送、传输正文或未捕获错误',
      same(lookups,[100,1,100,100,1,1])&&!failures.length);
    console.log('Batch data '+JSON.stringify({bytes:downloads.map(x=>x.bytes),lookups}));
  }finally{await target.close();}
}).catch(error=>{console.error(error);process.exitCode=1;});
