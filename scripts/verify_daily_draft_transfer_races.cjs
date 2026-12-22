/* File reads can finish after a different choice. Schedule checks can
   finish after navigation. Neither may restore an abandoned selection. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-transfer-races',async({page,at,check,settle,sizes,capture,active})=>{
  const path='/api/workspace-schedule',writes=[],errors=[];
  const peer=await page.context().newPage();
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  const base=await peer.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'配送核对员',description:'核对配送安排',runtime:'mock',
      model:'',options:{},prompt:'核对交付清单。',skills:[],mcp_servers:[],definition,revision:0});
    return api(path,{revision:0,enabled:false,auto_start:false,timezone:'UTC',daily_time:'09:30',
      tasks:[{goal:'核对当班配送清单',change_id:'dispatch',agent_id:agent.id,agent_revision:agent.revision,
        execution_mode:'conversation',grant:false,consent:false,mcp_consent:false,weekdays:[1,3,5],date_overrides:{}}]});
  },path);
  const read=()=>peer.evaluate(path=>api(path),path);
  const runs=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const count=await runs();
  const go=async view=>{
    await page.evaluate(view=>navigate(view),view);
    await page.waitForFunction(view=>state.connected&&!state.busy&&state.view===view&&
      state.routeHash===location.hash&&document.querySelector('#content')?.getAttribute('aria-busy')!=='true',view);
    await settle();
  };
  await page.bringToFront();
  await go('daily');
  await sizes(1440,'light','100%',900);
  page.on('request',r=>{
    const endpoint=new URL(r.url()).pathname;
    if(r.method()!=='GET'&&endpoint.startsWith('/api/'))writes.push(endpoint);
  });
  // Count writes as well as comparing the stored bytes. A transient copy
  // created and then removed by a late callback would otherwise go unnoticed.
  await page.evaluate(()=>{
    window.transferWrites=0;
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(this===sessionStorage&&key.startsWith('daily-draft:v1:'))window.transferWrites++;
      return set.call(this,key,value);
    };
  });
  const copies=()=>page.evaluate(()=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('daily-draft:v1:')));
  const writeCount=()=>page.evaluate(()=>window.transferWrites);
  const untouched=async()=>!writes.length&&!await writeCount()&&!(await copies()).length;
  const draft=goal=>{
    const settings=structuredClone(base);
    settings.tasks[0].goal=goal;
    return {kind:'templates',pending:false,base,draft:settings,position:null,day:'',until:''};
  };
  const chosen=draft('北区配送单需要核对签收时间'),omitted=draft('南区配送单暂缓恢复');
  const late=draft('旧文件中的西区配送单');
  const file=async(name,records)=>({name,mimeType:'application/json',buffer:Buffer.from(
    await page.evaluate(records=>dailyDraftFile.encode(directorySaveOrigin(),
      records.map(record=>({updated_at:Date.now(),record}))),records))});
  const current=await file('current.json',[chosen,omitted]),slow=await file('delayed.json',[late]);
  const field=id=>at('#daily-transfer-'+id);
  const dialog=field('dialog'),upload=field('file'),preview=field('preview'),list=field('list');
  const submit=field('submit'),retry=field('refresh'),done=field('done'),error=field('error');
  const boxes=list.locator('input[data-transfer-select]');
  const open=async()=>{
    await at('#daily-draft-transfer').click();
    await dialog.waitFor();
  };
  const idle=async()=>{
    await at('#daily-transfer-list[aria-busy=false]').waitFor();
    await settle();
  };
  const selection=()=>boxes.evaluateAll(nodes=>nodes.map(node=>node.checked));
  const holdFile=async()=>{
    await page.evaluate(()=>{
      const read=File.prototype.arrayBuffer;
      File.prototype.arrayBuffer=async function(){
        if(this.name!=='delayed.json')return read.call(this);
        File.prototype.arrayBuffer=read;
        const bytes=await read.call(this);
        await new Promise(resolve=>{window.releaseTransferFile=resolve;});
        delete window.releaseTransferFile;
        return bytes;
      };
    });
    await upload.setInputFiles(slow);
    await page.waitForFunction(()=>!!window.releaseTransferFile);
  };
  const releaseFile=async()=>{
    await page.evaluate(()=>window.releaseTransferFile());
    await page.waitForFunction(()=>!window.releaseTransferFile);
    await settle();
  };

  await open();
  await holdFile();
  check('读取文件期间允许改选，不可确认恢复',
    await list.getAttribute('aria-busy')==='true'&&await field('choose').isEnabled()&&await submit.isDisabled());
  await upload.setInputFiles(current);
  await boxes.nth(1).waitFor();
  await boxes.nth(1).uncheck();
  await list.locator('[data-transfer-preview="0"]').click();
  await submit.focus();
  await releaseFile();
  check('改选后旧文件迟到，不覆盖预览、勾选状态或键盘焦点',
    (await preview.innerText()).includes(chosen.draft.tasks[0].goal)&&!(await dialog.innerText()).includes(late.draft.tasks[0].goal)&&
    same(await selection(),[true,false])&&await active()==='daily-transfer-submit'&&await untouched());
  await holdFile();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>!document.querySelector('#daily-transfer-preview').childElementCount&&
    !document.querySelector('#daily-transfer-preview').textContent);
  await releaseFile();
  check('关闭后迟到的文件不重新打开窗口或填回内容',
    await dialog.isHidden()&&!await list.textContent()&&!await preview.textContent()&&!await error.textContent()&&await untouched());

  await open();
  await upload.setInputFiles(current);
  await boxes.nth(1).waitFor();
  await boxes.nth(1).uncheck();
  // Intercept the GET issued by this button only. A background poll must
  // not consume the injected 503 or the later delayed success.
  await page.evaluate(path=>{
    document.getElementById('daily-transfer-submit').addEventListener('click',()=>{
      const original=window.fetch;
      window.fetch=async(input,options)=>{
        if(input!==path||options?.method!=='GET')return original(input,options);
        window.fetch=original;
        return Response.json({error:'模拟核对服务暂不可用'},{status:503});
      };
    },{once:true,capture:true});
  },path);
  await submit.click();
  await error.filter({hasText:'核对未完成'}).waitFor();
  check('确认时核对失败，禁止恢复并保留原选择，可重新核对',
    await retry.isVisible()&&await retry.isEnabled()&&await submit.isDisabled()&&await done.isHidden()&&
    await boxes.first().isDisabled()&&same(await selection(),[true,false])&&await untouched());
  await capture('transfer-review-failed');
  await retry.click();
  await idle();
  check('无需重选文件即可重新读到 v1，仍未恢复或写入',
    !await error.textContent()&&(await field('status').innerText()).includes('当前 v1')&&await submit.isEnabled()&&
    same(await selection(),[true,false])&&await untouched()&&same((await read()).settings,base));

  const updated=await peer.evaluate(({path,base})=>api(path,{...base,daily_time:'11:45'}),{path,base});
  await submit.click();
  await error.filter({hasText:'未恢复'}).waitFor();
  await idle();
  check('确认前另一窗口保存 v2，提示计划已变化，保留选项并要求再次确认',
    updated.revision===2&&(await field('status').innerText()).includes('当前 v2')&&
    (await preview.innerText()).includes('已更新至 v2')&&await submit.isEnabled()&&await done.isHidden()&&
    same(await selection(),[true,false])&&await untouched());
  await capture('transfer-confirm-new-revision');
  await submit.click();
  await done.waitFor();
  const saved=await copies();
  check('再次确认只写入已选的一份原始 v1 草稿，不提交服务端设置',
    saved.length===1&&same(JSON.parse(saved[0][1]).record,chosen)&&await writeCount()===1&&
    !writes.length&&same((await read()).settings,updated));
  await done.click();
  await dialog.waitFor({state:'hidden'});
  await at('#daily-drafts [data-daily-resume]').waitFor();

  await open();
  await upload.setInputFiles(slow);
  await idle();
  // Delay delivery of the real, fully parsed GET result. Even a response
  // that made it past transport cancellation must not write after navigation.
  await page.evaluate(path=>{
    document.getElementById('daily-transfer-submit').addEventListener('click',()=>{
      const original=window.api;
      window.api=async(...args)=>{
        if(args[0]!==path||args[1]!==undefined)return original(...args);
        window.api=original;
        const packet=await original(...args);
        window.transferRevision=packet.settings.revision;
        await new Promise(resolve=>{window.releaseTransferReview=resolve;});
        delete window.releaseTransferReview;
        return packet;
      };
    },{once:true,capture:true});
  },path);
  await submit.click();
  await page.waitForFunction(()=>!!window.releaseTransferReview);
  check('正在核对 v2 时不能重复确认或改变选择',
    await page.evaluate(()=>window.transferRevision===2)&&await submit.isDisabled()&&await boxes.first().isDisabled()&&
    await list.getAttribute('aria-busy')==='true'&&same(await copies(),saved));
  await go('agents');
  await dialog.waitFor({state:'hidden'});
  await page.evaluate(()=>window.releaseTransferReview());
  await page.waitForFunction(()=>!window.releaseTransferReview);
  await settle();
  check('离开每日任务后迟到的确认结果不新增草稿或打断当前页面',
    await page.evaluate(()=>state.view==='agents'&&location.hash==='#/agents')&&!await at('dialog[open]').count()&&
    !await list.textContent()&&!await preview.textContent()&&same(await copies(),saved)&&await writeCount()===1&&!writes.length);
  await go('daily');
  const existing=at('#daily-drafts [data-daily-draft-kind="templates"]');
  await existing.waitFor();
  const final=await read();
  check('返回后仅有明确恢复的草稿，未提交设置、生成计划或启动任务',
    await existing.count()===1&&(await existing.innerText()).includes(chosen.draft.tasks[0].goal)&&
    same(await copies(),saved)&&await writeCount()===1&&same(final.settings,updated)&&
    !final.plans.length&&await runs()===count&&!writes.length&&!errors.length);
  await capture('transfer-returned');
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
