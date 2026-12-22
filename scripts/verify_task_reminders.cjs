/* Browser lifecycle of per-task reminders in a disposable mock workspace. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-reminders',async({page,first,at,check,settle,sizes,capture,active,geometry})=>{
  const directoryPath='/api/task-reminders',path=id=>'/api/tasks/'+id+'/reminder';
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const dueCount=async()=> (await read('/api/attention')).due_reminder_count;
  const dialog=at('#task-reminders-dialog'),entry=at('#workbench-reminders'),field=id=>at('#reminder-'+id);
  const directory=field('directory'),edit=field('editor'),time=field('time'),note=field('note');
  const search=field('search'),text=field('text'),row=id=>at('button[data-reminder-task="'+id+'"]');
  const rows=()=>at('button[data-reminder-task]:visible').evaluateAll(nodes=>nodes.map(n=>n.dataset.reminderTask).sort());
  const filter=key=>at('[data-reminder-filter="'+key+'"]');
  const loaded=async()=>{
    await directory.waitFor();await at('#reminder-refresh[aria-busy="false"]').waitFor();await settle();
  };
  const badge=async n=> (await entry.getAttribute('aria-label')).includes(n+' 项已到期');
  const press=async control=>{await control.press('Enter');await settle();};
  const escape=async()=>{await page.keyboard.press('Escape');await settle();};
  const close=async()=>{await escape();await dialog.waitFor({state:'hidden'});await settle();};
  const ready=async id=>{
    await page.waitForFunction(id=>state.connected&&!state.busy&&state.detail?.conversation?.id===id&&
      !state.detail.conversation.active&&state.detail.conversation.turns[0].status==='SUCCEEDED',id,{timeout:30000});
    await at('#task-actions-toggle').waitFor();await settle();
  };
  const openEditor=async()=>{
    await at('#task-actions-toggle').press('ArrowDown');
    await at('#task-reminder-action').waitFor();await press(at('#task-reminder-action'));
    await page.waitForFunction(()=>document.activeElement.id==='reminder-time');
  };
  const openDirectory=async action=>{
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===directoryPath),action()]);
    await response.finished();await loaded();
    return response.json();
  };
  const select=async id=>{await row(id).waitFor();await press(row(id));await field('preview').waitFor();};
  const query=async value=>{await search.fill(value);await settle();};
  const snapshot=()=>page.evaluate(async ids=>Promise.all(ids.map(async id=>{
    const {archive,task_name,conversation}=await api('/api/tasks/'+id);
    return {archive,task_name,revision:conversation.revision,turns:conversation.turns.map(t=>
      [t.run_id,t.number,t.checkpoint_version,t.status,t.content,t.reply])};
  })),[first,archived]);

  // Local date arithmetic must also work where the UTC offset isn't a whole hour.
  const zone='Asia/Kathmandu',cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTimezoneOverride',{timezoneId:zone});
  const local=ms=>new Date(ms+345*60000).toISOString().slice(0,16);
  const unix=localTime=>Date.parse(localTime+':00+05:45')/1000;
  const quick=async(key,label,days)=>{
    const expected=now=>days?local(now+days*86400000).slice(0,10)+'T09:00':local(now+3600000);
    const from=Date.now();
    await press(at('[data-reminder-quick="'+key+'"]'));
    const value=await time.inputValue();
    check(label+'按浏览器本地日历精确到分钟',[expected(from),expected(Date.now())].includes(value));
    return value;
  };

  const firstName='华东仓交接计划',archiveName='北仓签收回执',token='WMS-0514';
  const head=[
    '📦 请在周会前核对华东仓的签收回执。',
    '周一收到北仓补寄的三张签收单。其中两张缺少复核人签字，另一张的批次与入库系统不一致。',
    '先联系当班同事核对交接记录，再请仓管补传原件。',
    '',
    '需要确认的事项',
    '1. 核实纸质签收单与电子回执上的收件人是否一致。',
    '2. 复查异常批次的温度记录，标注运输途中缺失的时间段。',
    '3. 确认货物是否已经分拣，避免把正在核查的箱号合并入库。',
    '4. 收齐照片后更新交接表，并在下次周会上说明处理结果。',
    '',
    '分区盘点记录',
    ...Array.from({length:12},(_,i)=>'货架 '+(i+10)+' 号，已清点 '+(18+i)+' 箱，待复核 '+(i%4+1)+' 箱。')
  ].join('\n');
  const tail='\n导入字段 <reference> & <img id=reminder-untrusted>。\n异常批次 '+token;
  const fullNote=Array.from(head).slice(0,500-tail.length).join('')+tail;
  const archiveNote='归档后请确认回单寄送日期。\n编号 RECEIPT-0612';
  const archived=await page.evaluate(async({first,firstName,archiveName})=>{
    await api('/api/tasks/'+first+'/name',{name:firstName,revision:0});
    const [agent]=(await api('/api/agents?view=catalog')).agents;
    const {run}=await api('/api/tasks',{goal:archiveName,agent_id:agent.id,agent_revision:agent.revision,
      request_id:crypto.randomUUID(),clear_draft:false});
    navigate('runs',run.run_id);return run.run_id;
  },{first,firstName,archiveName});
  await ready(archived);
  await page.evaluate(async({first,archived})=>{
    await api('/api/tasks/'+archived+'/archive',{archived:true,revision:0});
    navigate('runs',first);
  },{first,archived});
  await ready(first);
  const both=[first,archived].sort(),original=await snapshot(),writes=[],expectedWrites=[];
  page.on('request',r=>{
    if(!['GET','HEAD'].includes(r.method()))writes.push([r.method(),new URL(r.url()).pathname]);
  });
  const change=async(button,id,revision,status)=>{
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path(id)&&
      r.request().method()==='POST'),press(field(button))]);
    const sent=response.request().postDataJSON();
    expectedWrites.push(['POST',path(id)]);
    await response.finished();await loaded();
    if(status==='none')await row(id).waitFor({state:'hidden'});
    else await row(id).waitFor();
    const record=await read(path(id)),saved=record.reminder;
    check('提交 '+button+' 后仅写入目标提醒一次，版本 '+revision+' → '+(revision+1),
      response.ok()&&sent.revision===revision&&sent.status===status&&record.task_id===id&&
      saved.revision===revision+1&&saved.status===status&&same(writes,expectedWrites));
    return saved;
  };

  const layoutChecks=[];
  const workbenchLayout=async()=>{
    await sizes(1024,'dark','200%',600);
    const metrics=await entry.evaluate(button=>{
      const rect=el=>el.getBoundingClientRect(),b=rect(button),view=document.documentElement;
      const controls=[...button.parentElement.querySelectorAll('a,button')].filter(el=>el.getClientRects().length);
      const visible=controls.every(el=>{
        const r=rect(el);
        return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&
          el.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2));
      });
      return {visible,width:innerWidth,height:innerHeight,root:parseFloat(getComputedStyle(view).fontSize),
        theme:view.dataset.theme,buttonHeight:b.height,buttonWidth:b.width,overflow:button.scrollWidth>button.clientWidth+1||
          view.scrollWidth>innerWidth+1};
    });
    geometry.push({stage:'workbench',scale:'200%',...metrics});
    await capture('reminder-workbench-1024');
    const ok=metrics.visible&&!metrics.overflow&&metrics.root===32&&metrics.buttonHeight>=44&&await badge(1);
    if(!ok)console.error(geometry.at(-1));
    layoutChecks.push(['工作台 1024×600 深色 200% 提醒计数和相邻操作可见，无横向溢出',ok]);
    await sizes(1440,'light','100%',900);
  };
  const layout=async stage=>{
    const editing=stage==='editor';
    for(const [width,height,theme,scale] of [
      [1440,900,'light','100%'],[1280,768,'light','150%'],[1024,600,'dark','200%']
    ]){
      await sizes(width,theme,scale,height);
      const metrics=await dialog.evaluate((d,editing)=>{
        const area=d.querySelector(editing?'#reminder-editor':'#reminder-directory');
        const body=d.querySelector(editing?'#reminder-note':'#reminder-text');
        const elements=[d,area,...d.querySelectorAll('button,input,pre,textarea,li')]
          .filter(el=>el.getClientRects().length);
        const rect=el=>el.getBoundingClientRect();
        const fixed=elements.filter(el=>!el.matches('[data-reminder-task],li'));
        const outside=fixed.filter(el=>{
          const r=rect(el);
          return r.left< -1||r.top< -1||r.right>innerWidth+1||r.bottom>innerHeight+1||r.width<1||r.height<1;
        }).map(el=>el.id||el.tagName);
        const buttons=fixed.filter(el=>el.matches('button,input,pre,textarea'));
        const overlap=buttons.some((el,i)=>buttons.slice(i+1).some(other=>{
          const a=rect(el),b=rect(other);
          return Math.min(a.right,b.right)>Math.max(a.left,b.left)+1&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)+1;
        }));
        const root=parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {outside,overlap,root,theme:document.documentElement.dataset.theme,bodyHeight:body.clientHeight,
          type:parseFloat(getComputedStyle(body).fontSize)/root,
          overflow:elements.filter(el=>!el.matches('input')&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
      },editing);
      geometry.push({stage,width,height,scale,...metrics});
      if(width!==1280)await capture('reminder-'+stage+'-'+width);
      const valid=!metrics.outside.length&&!metrics.overlap&&!metrics.overflow.length&&metrics.bodyHeight>=64&&
        metrics.root===16*parseInt(scale,10)/100&&metrics.theme===theme&&metrics.type>=.8;
      if(!valid)console.error(geometry.at(-1));
      layoutChecks.push([(editing?'提醒编辑':'提醒目录')+' '+width+'×'+height+' '+(theme==='dark'?'深色':'浅色')+
        ' '+scale+' 备注可阅读，操作可见，无重叠及横向溢出',valid]);
    }
    await sizes(1440,'light','100%',900);
  };

  await sizes(1440,'light','100%',900);
  check('两个根任务尚未设置提醒，到期数为零',!(await read(directoryPath)).items.length&&
    (await read(path(first))).reminder.status==='none'&&await dueCount()===0);
  await openEditor();
  check('从任务更多操作用键盘进入编辑器，焦点落在本机日期时间',await edit.isVisible()&&
    await active()==='reminder-time'&&await time.getAttribute('type')==='datetime-local'&&await note.inputValue()===''&&
    (await field('zone').innerText()).includes('UTC+05:45'));
  await quick('hour','一小时后',0);
  await quick('week','一周后上午九点',7);
  const tomorrow=await quick('tomorrow','明天上午九点',1);
  await note.fill(fullNote+'超');
  await press(field('save'));
  check('超过 500 个字符时保留原文并拒绝写入',await edit.isVisible()&&!writes.length&&
    await note.inputValue()===fullNote+'超'&&(await field('error').innerText()).includes('500')&&
    await field('length').innerText()==='501 / 500'&&await active()==='reminder-note');
  await note.fill(fullNote);await press(field('back'));await field('keep').waitFor();
  check('修改后返回需选择放弃或继续编辑，未写入服务端',await field('confirm').isVisible()&&!writes.length);
  await press(field('keep'));
  check('继续编辑保留已选时间和含表情的 500 字备注',await time.inputValue()===tomorrow&&
    Array.from(fullNote).length===500&&fullNote.length===501&&await note.inputValue()===fullNote&&
    await field('length').innerText()==='500 / 500');
  const initial=await change('save',first,0,'scheduled');
  check('首次保存选中对应任务，完整保留原文及本机时间，尚未到期',
    same(await rows(),[first])&&initial.note===fullNote&&initial.due_at===unix(tomorrow)&&
    await text.textContent()===fullNote&&!await dialog.locator('img,reference').count()&&await dueCount()===0);
  await press(field('edit'));await edit.waitFor();
  check('编辑能回填当前时间与完整备注',await time.inputValue()===tomorrow&&await note.inputValue()===fullNote);
  await layout('editor');
  const overdue=local(Date.now()-7200000);
  await time.fill(overdue);
  const moved=await change('save',first,1,'scheduled');
  check('改期后仍只有一份提醒，过去时间计入到期数',moved.due_at===unix(overdue)&&
    moved.note===fullNote&&same(await rows(),[first])&&await dueCount()===1);
  await close();
  check('任务页退出目录时恢复更多操作菜单并聚焦可用的原提醒按钮',await active()==='task-reminder-action'&&
    await at('#task-reminder-action').isVisible()&&await at('#task-reminder-action').isEnabled());
  await page.keyboard.press('Enter');await edit.waitFor();
  check('直接按 Enter 可再次编辑刚保存的提醒',await time.inputValue()===overdue&&await note.inputValue()===fullNote);
  await escape();await loaded();await close();
  await page.evaluate(id=>navigate('runs',id),archived);await ready(archived);await openEditor();
  check('已归档任务也能独立设置提醒',await page.evaluate(()=>state.detail.archive.archived)&&
    await note.inputValue()===''&&await edit.isVisible());
  const future=await quick('week','归档任务的一周后',7);
  await note.fill(archiveNote);
  const second=await change('save',archived,0,'scheduled');
  check('保存后选中已归档任务，目录同时保留另一份提醒',same(await rows(),both)&&
    (await row(archived).innerText()).includes('已归档')&&second.due_at===unix(future)&&
    await text.textContent()===archiveNote&&await dueCount()===1);
  await close();
  await page.evaluate(()=>navigate('workbench'));
  await entry.waitFor();await page.reload();
  await page.waitForFunction(()=>state.connected&&!state.selected&&state.view==='workbench'&&!state.busy);
  await entry.waitFor();await settle();
  check('刷新后工作台只显示已到期且未完成的提醒数',/1/.test(await entry.innerText())&&await badge(1)&&await dueCount()===1);
  await workbenchLayout();
  const list=await openDirectory(()=>entry.press('Enter'));
  check('工作台入口聚焦目录搜索框，默认列出两项并保留归档信息',await active()==='reminder-search'&&
    same(await rows(),both)&&same(list.items.map(item=>item.task_id).sort(),both)&&
    list.items.find(item=>item.task_id===archived).archived&&list.now>moved.due_at&&list.now<second.due_at);
  await select(first);await layout('directory');
  await row(first).press('End');await settle();
  check('目录按到期时间排序，End 选择最晚的提醒',await row(archived).evaluate(el=>el===document.activeElement)&&
    await text.textContent()===archiveNote);
  await page.keyboard.press('Home');await settle();
  check('Home 选回最早到期的提醒，本机时间及偏移正确',await row(first).evaluate(el=>el===document.activeElement)&&
    (await field('date').innerText()).includes(overdue.replace('T',' ')+' · UTC+05:45'));
  await press(filter('due'));
  check('到期筛选只列出已过期的任务',same(await rows(),[first]));
  await press(filter('upcoming'));
  check('待跟进筛选只列出将来的归档任务',same(await rows(),[archived]));
  await press(filter('completed'));
  check('尚未完成提醒时完成筛选为空',!(await rows()).length);
  await press(filter('all'));await query(firstName);
  check('通过任务名称查找提醒',same(await rows(),[first]));
  await query(archived);
  check('完整任务编号可定位归档提醒',same(await rows(),[archived]));
  await query(token);await search.press('ArrowDown');await settle();
  check('长备注末尾的编号可命中，方向键将焦点移至匹配结果',same(await rows(),[first])&&
    await row(first).evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Enter');await settle();
  check('键盘选择显示完整备注，标签按字面值展示并滚动至匹配处',await text.textContent()===fullNote&&
    !await dialog.locator('img,reference').count()&&await text.evaluate(el=>{
      const mark=el.querySelector('mark')?.getBoundingClientRect(),bounds=el.getBoundingClientRect();
      return !!mark&&mark.top>=bounds.top-1&&mark.bottom<=bounds.bottom+1;
    }));
  await query(archiveName);await select(archived);await press(field('open'));await ready(archived);
  check('打开原任务定位归档对话，未解除归档',new URL(page.url()).hash==='#/runs/'+archived&&
    !await dialog.isVisible()&&await page.evaluate(()=>state.detail.archive.archived));
  await page.goBack();await loaded();await row(archived).waitFor();
  check('浏览器后退恢复提醒目录、查询与选中备注',await search.inputValue()===archiveName&&
    same(await rows(),[archived])&&await text.textContent()===archiveNote);
  await query('');await openDirectory(()=>press(field('refresh')));
  check('手动刷新仍能查看两条提醒，浏览及筛选未写回',same(await rows(),both)&&same(writes,expectedWrites));
  await select(first);await press(field('edit'));await edit.waitFor();await escape();await loaded();
  check('编辑未变动时 Esc 只退回目录',await dialog.isVisible()&&await text.textContent()===fullNote&&same(writes,expectedWrites));
  await press(field('edit'));await note.fill('临时修改');await escape();await field('confirm').waitFor();
  await press(field('confirm'));await loaded();
  check('编辑有变动时 Esc 需确认放弃，原有备注保留',await text.textContent()===fullNote&&same(writes,expectedWrites));
  await select(first);
  const completed=await change('done',first,2,'completed');
  check('目录直接完成后到期数清零，原时间和备注保留',completed.note===fullNote&&
    completed.due_at===unix(overdue)&&await dueCount()===0&&await badge(0)&&same(await rows(),both));
  await close();
  check('浏览器后退恢复的目录按 Esc 关闭后焦点回到工作台提醒入口',await active()==='workbench-reminders');
  await page.keyboard.press('Control+k');await at('#command-input').fill('跟进提醒');
  await at('#command-results [data-command]').filter({hasText:'跟进提醒'}).first().waitFor();
  await openDirectory(()=>at('#command-input').press('Enter'));
  check('命令面板直接打开提醒目录，默认包含已完成项',same(await rows(),both)&&await active()==='reminder-search');
  await press(filter('completed'));
  check('已完成筛选只列出刚完成的提醒',same(await rows(),[first]));
  await select(first);await press(field('edit'));await edit.waitFor();
  const reopenedTime=local(Date.now()-3600000);
  await time.fill(reopenedTime);
  const reopened=await change('save',first,3,'scheduled');
  check('已完成的提醒改期保存后重新跟进，回到全部目录并恢复计数',
    reopened.note===fullNote&&reopened.due_at===unix(reopenedTime)&&same(await rows(),both)&&await dueCount()===1&&await badge(1));
  await select(first);await press(field('edit'));await edit.waitFor();
  await change('complete',first,4,'completed');
  check('编辑器也能直接完成，工作台到期统计同步清零',await dueCount()===0&&await badge(0)&&same(await rows(),both));

  const remove=async(id,revision)=>{
    await select(id);await press(field('edit'));await edit.waitFor();
    await press(field('remove'));await field('confirm').waitFor();
    check('取消提醒须再次确认，确认前原记录仍存在',same(writes,expectedWrites)&&
      (await read(path(id))).reminder.revision===revision);
    await change('confirm',id,revision,'none');
  };
  await remove(first,5);
  check('取消一条提醒不影响其他任务',same(await rows(),[archived])&&same((await read(path(archived))).reminder,second));
  await remove(archived,1);
  check('全部取消后目录为空，服务端无待处理提醒',!(await rows()).length&&
    !(await read(directoryPath)).items.length&&await dueCount()===0);
  await capture('reminder-empty');
  const pick=at('button[data-reminder-pick="'+archived+'"]'),find=field('find');
  await press(field('new'));await pick.waitFor();
  check('空目录可以新建，选择器列出归档及未归档任务',await active()==='reminder-find'&&
    await at('button[data-reminder-pick]').count()===2&&(await pick.innerText()).includes('已归档'));
  await find.fill(archiveName);await pick.waitFor();await find.press('ArrowDown');await settle();
  check('按名称搜索后方向键定位唯一归档任务',await at('button[data-reminder-pick]').count()===1&&
    await pick.evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Enter');await edit.waitFor();
  check('取消后重新安排时不会回填已清除的备注',await note.inputValue()===''&&await field('remove').isHidden());
  await time.fill(overdue);await note.fill('再次跟进签收回执');
  await change('save',archived,2,'scheduled');
  check('归档任务也计入到期数，重新安排后仍只有一份提醒',same(await rows(),[archived])&&
    await badge(1)&&await dueCount()===1);
  await press(field('new'));await pick.waitFor();
  check('已有提醒的任务在选择器中有标记',(await pick.innerText()).includes('已有提醒'));
  await press(pick);await edit.waitFor();
  check('选择已有提醒直接回到原有内容',await note.inputValue()==='再次跟进签收回执'&&await time.inputValue()===overdue);
  await escape();await loaded();await remove(archived,3);
  check('最后一份到期提醒取消后工作台计数清零',await badge(0)&&await dueCount()===0&&!(await rows()).length);
  await close();
  check('提醒全流程只写提醒接口，未发送消息、执行任务或修改归档状态',
    same(writes,expectedWrites)&&same(await snapshot(),original));
  for(const [label,valid] of layoutChecks)check(label,valid);
}).catch(error=>{console.error(error);process.exitCode=1;});
