/* Transfer real, unsent drafts between two independent Chrome storage contexts. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('draft-backup',async({page,first,check,gate,fs,geometry})=>{
  const output=path.dirname(gate);
  const save=async(p,text)=>{
    await p.locator('#task-chat-input').fill(text);
    await p.waitForFunction(value=>{
      const record=readChatDraft();
      return record?.sharedSaved&&record.tabSaved&&!record.saving&&record.text===value;
    },text);
  };
  const ready=async(p,id)=>{
    await p.waitForFunction(id=>state.connected&&!state.busy&&state.detail?.conversation?.id===id&&
      !state.detail.conversation.active&&state.detail.conversation.turns[0].status==='SUCCEEDED',id,{timeout:30000});
    await p.locator('#task-chat-input').waitFor();
  };
  const settle=async p=>{
    await p.waitForFunction(()=>!controlsQueued);
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  };
  const workbench=async p=>{
    await p.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
    await p.locator('#workbench-drafts').waitFor();await settle(p);
  };
  const scope=p=>p.evaluate(()=>({tenant:state.meta.tenant,principal:state.meta.principal,workspace:state.workspaceId}));
  const storage=p=>p.evaluate(()=>[localStorage,sessionStorage].map(area=>Object.keys(area)
    .filter(k=>/^task-(chat-(draft|tab)|message|queue-edit):/.test(k)).sort().map(k=>[k,area.getItem(k)])));
  const catalog=p=>p.evaluate(()=>scanDraftCatalog().items.map(({task,text,updated_at})=>({task,text,updated_at})));
  const snapshots=async ids=>page.evaluate(ids=>Promise.all(ids.map(async id=>{
    const {archive,task_name,conversation}=await api('/api/tasks/'+id);
    return {archive,task_name,revision:conversation.revision,turns:conversation.turns.map(t=>
      [t.run_id,t.number,t.checkpoint_version,t.status,t.content,t.reply])};
  })),ids);

  // Fill mounted conversation editors, including a full 16,000 UTF-16 code units.
  const lot='WMS-0514',receipt='RECEIPT-0612',ignored='OUTSIDE-0740',foreign='FOREIGN-0834';
  const tail='\n末尾核对编号 '+lot+'　\n  ';
  const firstText=('\n  交接前请逐项确认 📦\t签收日期、责任人、温度记录。\n'+
    '现场记录含字面文本 <img id=draft-backup-markup src=x> & <reference>。\n'+
    '核对纸质签收单与电子回执，缺失项另行登记。\n'.repeat(85)).padEnd(16000-tail.length,'X')+tail;
  const archivedText='  '+receipt+' 北仓到货签收 📦\n\t复核收件人姓名和回单日期。\n';
  const skippedText='另一个事项的私有备注 '+ignored;
  const firstName='华东仓交接清单',archivedName='北仓历史签收',skippedName='暂不移交的事项';
  const create=async goal=>{
    const id=await page.evaluate(async goal=>{
      const [agent]=(await api('/api/agents?view=catalog')).agents;
      const packet=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,
        request_id:crypto.randomUUID(),clear_draft:false});
      navigate('runs',packet.run.run_id);return packet.run.run_id;
    },goal);
    await ready(page,id);
    return id;
  };
  await save(page,firstText);
  const archived=await create(archivedName);await save(page,archivedText);
  const skipped=await create(skippedName);await save(page,skippedText);
  await page.evaluate(async({first,firstName,archived,foreign})=>{
    await api('/api/tasks/'+first+'/name',{name:firstName,revision:0});
    await api('/api/tasks/'+archived+'/archive',{archived:true,revision:0});
    const {tenant,principal}=state.meta,workspace=state.workspaceId;
    for(const parts of [[tenant+'2',workspace,principal],[tenant,workspace+'2',principal],[tenant,workspace,principal+'2']]){
      const scope=[...parts,'outside-task'].join(':');
      localStorage.setItem(chatDraftSharedKey(scope),JSON.stringify({v:1,text:foreign,stamp:crypto.randomUUID()}));
    }
    navigate('workbench');
  },{first,firstName,archived,foreign});
  await workbench(page);
  const identity=await scope(page),all=[first,archived,skipped].sort(),pair=[first,archived].sort();
  const before=await catalog(page),beforeStorage=await storage(page),beforeTasks=await snapshots(all);
  const ids=items=>items.map(row=>row.task).sort();
  const drafts=before.filter(row=>row.task!==skipped);
  check('三个独立对话已保留草稿，长稿包含表情并达到输入框上限',
    same(ids(before),all)&&before.every(row=>Number.isSafeInteger(row.updated_at))&&
    firstText.length===16000&&Array.from(firstText).length===15999&&before.find(r=>r.task===first).text===firstText);

  const contextPath='/api/draft-context',reads=[],writes=[],requests=[],downloads=[],errors=[];
  const observe=p=>{
    p.on('request',r=>{
      const url=new URL(r.url());
      requests.push(url.href+' '+(r.postData()||''));
      if(url.pathname===contextPath)reads.push({page:p===page?'origin':'destination',
        workspace:r.headers()['x-agent-workspace'],token:!!r.headers()['x-agent-token'],body:r.postDataJSON()});
      else if(!['GET','HEAD'].includes(r.method()))writes.push(url.pathname);
    });
    p.on('download',download=>downloads.push(download.suggestedFilename()));
  };
  const ui=p=>{
    const field=k=>p.locator('#draft-backup-'+k),inbox=k=>p.locator('#draft-inbox-'+k);
    const box=id=>p.locator('input[data-backup-kind="draft"][data-backup-task="'+id+'"]');
    const row=id=>p.locator('[data-draft-task="'+id+'"]');
    const found=(selector='')=>p.locator('input[data-backup-task]'+selector)
      .evaluateAll(nodes=>nodes.map(el=>el.dataset.backupTask).sort());
    const escape=async()=>{await p.keyboard.press('Escape');await settle(p);};
    const open=async()=>{
      await p.locator('#workbench-drafts').press('Enter');await inbox('dialog').waitFor();
      await p.waitForFunction(()=>document.getElementById('draft-inbox-refresh')?.getAttribute('aria-busy')==='false');
      await settle(p);
    };
    const preview=async id=>{
      const index=await box(id).inputValue();
      await p.locator('button[data-backup-preview="'+index+'"]').press('Enter');await settle(p);
    };
    return {field,inbox,box,row,found,escape,open,preview,submit:field('submit'),text:field('text')};
  };
  const layoutChecks=[];
  const layout=async(p,stage)=>{
    const label={export:'备份草稿',import:'恢复预览',saved:'恢复结果'}[stage];
    for(const [width,height,theme,scale] of [
      [1440,900,'light','100%'],[1920,1080,'dark','100%'],[1024,600,'dark','200%'],[1280,768,'light','150%']
    ]){
      await p.setViewportSize({width,height});
      await p.locator('#appearance-select').selectOption(theme,{force:true});
      await p.evaluate(scale=>{document.documentElement.style.fontSize=scale;},scale);await settle(p);
      const metrics=await p.locator('#draft-backup-view').evaluate(view=>{
        const rect=el=>el.getBoundingClientRect(),inside=el=>{
          const b=rect(el);
          return b.width>0&&b.height>0&&b.left>=-1&&b.top>=-1&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1;
        };
        const text=view.querySelector('#draft-backup-text'),dialog=view.closest('dialog');
        const visible=[dialog,view,...view.querySelectorAll('button,pre,input,.dialog-foot,.dialog-head,li')].filter(el=>el.getClientRects().length);
        const fixed=visible.filter(el=>!el.matches('[data-backup-task],[data-backup-preview],li'));
        const foot=visible.find(el=>el.matches('.dialog-foot'));
        const root=parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {inside:fixed.every(inside),bodyHeight:text.clientHeight,root,theme:document.documentElement.dataset.theme,
          type:parseFloat(getComputedStyle(text).fontSize)/root,overlap:!!foot&&rect(text).bottom>rect(foot).top+1,
          overflow:visible.filter(el=>!el.matches('input')&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
      });
      geometry.push({stage,width,height,scale,...metrics});
      if(width===1440||width===1024)await p.screenshot({path:path.join(output,'draft-'+stage+'-'+width+'.png')});
      const valid=metrics.inside&&!metrics.overlap&&!metrics.overflow.length&&metrics.bodyHeight>=100&&
        metrics.root===16*parseInt(scale,10)/100&&metrics.theme===theme&&metrics.type>=.8;
      if(!valid)console.error(geometry.at(-1));
      layoutChecks.push([[label,width+'×'+height,theme==='dark'?'深色':'浅色',scale].join(' ')+
        ' 原文可阅读，操作可见且无横向溢出',valid]);
    }
    await p.setViewportSize({width:1440,height:900});
    await p.locator('#appearance-select').selectOption('light',{force:true});
    await p.evaluate(()=>{document.documentElement.style.fontSize='100%';});await settle(p);
  };
  observe(page);
  const source=ui(page);
  await source.open();
  const inboxReads=reads.length;
  await source.inbox('backup').press('Enter');await source.box(first).waitFor();
  check('键盘打开备份时没有预选，只有当前账号和空间的草稿',
    same(await source.found(),all)&&!(await source.found(':checked')).length&&!downloads.length&&
    !(await source.field('view').textContent()).includes(foreign)&&await source.submit.isDisabled());
  const search=source.field('search');
  await search.fill(lot);await search.press('ArrowDown');await page.keyboard.press('Enter');await settle(page);
  check('按长稿尾部文字搜索可聚焦唯一结果，并定位末尾匹配',same(await source.found(':visible'),[first])&&
    await page.evaluate(()=>document.activeElement.hasAttribute('data-backup-preview'))&&
    await source.text.evaluate(el=>{
      const mark=el.querySelector('mark')?.getBoundingClientRect(),body=el.getBoundingClientRect();
      return mark&&el.scrollTop>0&&mark.top>=body.top-1&&mark.bottom<=body.bottom+1;
    }));
  await search.fill('');await settle(page);
  await source.preview(first);
  check('逐字预览长草稿，保留换行、制表符和字面标签',
    await source.text.textContent()===firstText&&!await source.field('view').locator('img,reference').count());
  check('预览明确说明备份为明文',/明文/.test(await source.field('view').innerText()));
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedDraft=text;}}});
  });
  await source.field('copy').press('Enter');
  check('复制原文保留长稿全部内容，不改变勾选或自动下载',
    await page.evaluate(()=>window.copiedDraft)===firstText&&!(await source.found(':checked')).length&&!downloads.length);
  await source.box(first).press('Space');
  await search.fill(archivedName);await settle(page);
  check('可按任务名找到已归档对话',same(await source.found(':visible'),[archived])&&
    (await source.field('view').innerText()).includes('已归档'));
  await source.field('all').press('Enter');await search.fill('');await settle(page);
  check('只全选当前匹配项，先前勾选的草稿保留，其他任务未加入',
    same(await source.found(':checked'),pair)&&!await source.box(skipped).isChecked());
  await source.preview(first);await layout(page,'export');
  const [file]=await Promise.all([page.waitForEvent('download'),source.submit.press('Enter')]);
  const bytes=await fs.readFile(await file.path()),raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const packet=JSON.parse(raw);
  check('下载一个固定文件名的 UTF-8 JSON 文件',same(downloads,['message-drafts.json'])&&
    file.suggestedFilename()==='message-drafts.json'&&bytes.equals(Buffer.from(raw,'utf8')));
  check('备份仅包含格式、时间、身份与所选草稿，无标题、会话令牌或未选原文',
    Number.isSafeInteger(packet.created_at)&&packet.created_at>=Math.max(...drafts.map(item=>item.updated_at))&&
    same(packet,{...identity,format:'agent-framework/message-drafts',version:1,created_at:packet.created_at,items:packet.items})&&
    same(ids(packet.items),pair)&&![firstName,archivedName,skippedName,skipped,ignored,foreign].some(value=>raw.includes(value)));
  check('文件逐字保留两份原文、所属任务和编辑时间，每条只有必需字段',
    drafts.every(original=>same(packet.items.find(row=>row.task===original.task),{...original,kind:'draft'})));
  check('备份沿用草稿箱已取得的任务名称，搜索、预览和下载均未再次查询名称',
    inboxReads>0&&reads.length===inboxReads);
  await source.field('next').waitFor();
  await source.field('next').press('Enter');await settle(page);
  check('选择下一批仅勾选尚未下载的草稿，等待手动下载',
    same(await source.found(':checked'),[skipped])&&await source.submit.isEnabled()&&
    same(downloads,['message-drafts.json'])&&reads.length===inboxReads);
  await source.escape();
  check('Esc 返回原草稿箱，备份不修改本机副本',
    await source.inbox('backup').isVisible()&&same(await storage(page),beforeStorage));
  await source.escape();await source.inbox('dialog').waitFor({state:'hidden'});

  const browser=page.context().browser();
  const importFile=async(p,target)=>{
    await target.inbox('restore').press('Enter');await target.field('choose').waitFor();
    const [picker]=await Promise.all([p.waitForEvent('filechooser'),target.field('choose').press('Enter')]);
    await picker.setFiles({name:file.suggestedFilename(),mimeType:'application/json',buffer:bytes});
    await target.box(first).waitFor();await target.box(archived).waitFor();await settle(p);
  };
  const restored=(p,n)=>p.waitForFunction(count=>{
    const status=document.querySelector('#draft-backup-status')?.innerText||'';
    return Number(status.match(/已恢复\s*(\d+)/)?.[1])===count;
  },n);
  const track=p=>{
    p.setDefaultTimeout(10000);
    p.on('pageerror',error=>{errors.push(error.message);console.error(error.stack||error.message);});
    observe(p);
  };
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  try{
    const peer=await context.newPage();
    track(peer);await peer.goto(page.url());await workbench(peer);
    const target=ui(peer),empty=await storage(peer);
    check('新浏览器环境使用相同账号和工作空间，尚无本机草稿',
      same(await scope(peer),identity)&&!(await catalog(peer)).length&&empty.every(group=>!group.length));
    await target.open();
    await importFile(peer,target);
    const importedText=await target.field('view').innerText();
    check('选择真实下载的文件后仅预览，名称与归档状态从任务读取',
      same(await target.found(),pair)&&!(await target.found(':checked')).length&&
      [firstName,archivedName,'已归档'].every(value=>importedText.includes(value))&&
      same(await storage(peer),empty));
    await target.preview(first);
    check('导入预览和备份前完全一致，不把 HTML 当成页面元素',
      await target.text.textContent()===firstText&&!await target.field('view').locator('img,reference').count());
    await target.box(first).press('Space');await target.escape();
    check('取消导入没有写草稿，返回空草稿箱',await target.inbox('restore').isVisible()&&same(await storage(peer),empty));
    await importFile(peer,target);
    check('重新打开文件不会继承取消前的勾选',!(await target.found(':checked')).length);
    await target.field('all').press('Enter');await target.preview(archived);
    check('手动选择后仍需明确恢复，归档草稿可单独预览',
      same(await target.found(':checked'),pair)&&await target.text.textContent()===archivedText&&same(await storage(peer),empty));
    await layout(peer,'import');
    await target.submit.press('Enter');
    await restored(peer,2);
    await settle(peer);
    check('恢复完成后禁用两项，原文与原始编辑时间都已写入',
      await target.box(first).isDisabled()&&await target.box(archived).isDisabled()&&same(await catalog(peer),drafts));
    await layout(peer,'saved');
    await target.field('back').click();await target.row(first).waitFor();await target.row(archived).waitFor();
    await peer.reload();await workbench(peer);
    check('刷新后仍保留两份原文与编辑时间，没有恢复未选择的草稿',same(await catalog(peer),drafts));
    await target.open();
    await target.row(archived).press('Enter');
    check('原草稿箱可核对归档任务的恢复内容，归档标记未消失',
      await target.inbox('body').textContent()===archivedText&&(await target.row(archived).textContent()).includes('已归档'));
    await target.row(first).press('Enter');await target.inbox('continue').press('Enter');
    await ready(peer,first);
    await peer.waitForFunction(()=>document.activeElement.id==='task-chat-input');
    const editor=peer.locator('#task-chat-input');
    check('继续编辑直达原对话，完整保留开头换行和末尾空格，光标位于文末',
      await editor.inputValue()===firstText&&await editor.evaluate(el=>el.selectionStart===el.value.length&&el.selectionEnd===el.value.length));
    const revised='补充核对交接日期。\n'+firstText.slice(0,140)+'\n'+lot;
    await save(peer,revised);await peer.reload();await ready(peer,first);
    check('恢复后的真实草稿可以继续编辑，刷新显示修改后的原文',await editor.inputValue()===revised&&
      await peer.evaluate(()=>state.detail.conversation.turns.length===1&&!readChatDraft().conflict));
    await peer.screenshot({path:path.join(output,'draft-resume.png')});
  }finally{await context.close();await page.bringToFront();}

  // Enter through the command palette with an empty editor already mounted.
  // A storage-only restore could otherwise be lost on the next render.
  const taskPage=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  try{
    track(taskPage);
    await taskPage.goto(new URL('#/runs/'+first,page.url()).href);await ready(taskPage,first);
    const task=ui(taskPage),input=taskPage.locator('#task-chat-input'),send=taskPage.locator('#task-chat-form button[type=submit]');
    check('另一独立环境的对话输入框初始为空，发送键停用',await input.inputValue()===''&&await send.isDisabled());
    await taskPage.keyboard.press('Control+k');
    await taskPage.locator('#command-input').fill('消息草稿');
    await taskPage.waitForFunction(()=>state.commandItems[state.commandIndex]?.key==='command:message-drafts');
    await taskPage.locator('#command-input').press('Enter');await task.inbox('dialog').waitFor();
    await importFile(taskPage,task);await task.box(first).press('Space');
    check('通过命令入口选择一份恢复，提交前不改动正在打开的输入框',
      same(await task.found(':checked'),[first])&&await input.inputValue()===''&&await send.isDisabled());
    await task.submit.press('Enter');await restored(taskPage,1);await task.field('back').press('Enter');
    await task.row(first).waitFor();await task.escape();await task.inbox('dialog').waitFor({state:'hidden'});
    check('只恢复勾选的一份，正在打开的输入框同步显示原文并可手动发送',
      same(await catalog(taskPage),drafts.filter(d=>d.task===first))&&await input.inputValue()===firstText&&await send.isEnabled());
    await taskPage.evaluate(()=>render());await settle(taskPage);
    check('重绘后恢复内容仍在，未产生新轮次',
      await input.inputValue()===firstText&&await taskPage.evaluate(()=>state.detail.conversation.turns.length===1));
  }finally{await taskPage.close();await page.bringToFront();}
  check('两个恢复环境均无未捕获错误或自动下载',!errors.length&&downloads.length===1);
  check('目标浏览器的修改不影响原浏览器草稿',same(await storage(page),beforeStorage)&&same(await catalog(page),before));
  check('两端仅向任务名称接口提交本空间任务编号，未上传草稿文本或文件',
    reads.some(r=>r.page==='origin')&&reads.some(r=>r.page==='destination')&&
    reads.every(r=>r.workspace===identity.workspace&&r.token&&same(Object.keys(r.body),['task_ids'])&&
      r.body.task_ids.every(id=>(r.page==='origin'?all:pair).includes(id)))&&
    !requests.some(value=>[lot,receipt,ignored,foreign,'message-drafts.json'].some(token=>value.includes(token))));
  check('导出、导入与继续编辑均未发送消息或变更服务端任务和归档状态',
    !writes.length&&same(await snapshots(all),beforeTasks));

  // Use a fresh context and local records only. Open the empty inbox first
  // so the service does not need to resolve any synthetic task IDs.
  const batch=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
  try{
    track(batch);await batch.goto(page.url());await workbench(batch);
    const local=ui(batch),toggle=local.field('all'),warning=local.field('error');
    await local.open();
    const beforeLimit=reads.length;
    const tasks=Array.from({length:101},(_,i)=>'batch-'+(500-i));
    const now=Date.now(),chinese='稿'.repeat(16000);
    const seed=(count,text)=>batch.evaluate(({tasks,now,count,text})=>{
      const {tenant,principal}=state.meta;
      tasks.forEach((id,i)=>{
        const key=chatDraftSharedKey([tenant,state.workspaceId,principal,id].join(':'));
        if(i<count)localStorage.setItem(key,JSON.stringify({v:1,text,stamp:'sample-'+i,updated_at:now-i}));
        else localStorage.removeItem(key);
      });
    },{tasks,now,count,text});
    const chosen=()=>batch.locator('input[data-backup-task]:checked').evaluateAll(nodes=>nodes.map(el=>el.dataset.backupTask));
    await seed(101,'待核对');await local.inbox('backup').press('Enter');await local.box(tasks[100]).waitFor();
    await toggle.click();
    check('101 份小草稿全选只取最新的 100 份，提示分批选择',
      same(await chosen(),tasks.slice(0,100))&&/100.*分批/.test(await warning.innerText()));
    await local.box(tasks[100]).click();
    check('单独勾选第 101 份也会提示超限，原选择不变',
      same(await chosen(),tasks.slice(0,100))&&/100.*分批/.test(await warning.innerText())&&
      await toggle.innerText()==='取消匹配项');
    await toggle.click();
    check('达到数量上限后仍可一次清空勾选',!(await chosen()).length&&await local.submit.isDisabled());
    await seed(100,chinese);await local.field('refresh').press('Enter');
    const size=n=>Buffer.byteLength(JSON.stringify({...identity,format:'agent-framework/message-drafts',
      version:1,created_at:now,items:tasks.slice(0,n).map((task,i)=>({task,kind:'draft',text:chinese,updated_at:now-i}))}));
    const limit=4*1024*1024;
    check('100 份中文长稿中，前 87 份编码为 JSON 后未超 4 MiB，第 88 份会超限',
      (await local.found()).length===100&&size(87)<=limit&&size(88)>limit);
    await toggle.click();
    check('全选按顺序选入能容纳的 87 份中文长稿，并提示按文件大小分批',
      same(await chosen(),tasks.slice(0,87))&&/4\s*MiB.*分批/.test(await warning.innerText()));
    await local.box(tasks[87]).click();
    check('单选第 88 份不会超出备份容量，仍可取消已选匹配项',
      same(await chosen(),tasks.slice(0,87))&&/4\s*MiB.*分批/.test(await warning.innerText())&&
      await toggle.innerText()==='取消匹配项');
    await toggle.click();
    check('容量上限后清空勾选，批量选择全程未下载文件或发送合成记录',
      !(await chosen()).length&&await local.submit.isDisabled()&&reads.length===beforeLimit&&
      downloads.length===1&&!writes.length&&!errors.length);
  }finally{await batch.close();await page.bringToFront();}
  for(const [label,valid] of layoutChecks)check(label,valid);
}).catch(error=>{console.error(error);process.exitCode=1;});
