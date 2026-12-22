/* Check the downloaded iCalendar bytes against a private, disposable reminder directory. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

// Parse the file independently of the browser's exporter. In particular,
// alarm DESCRIPTION is separate from the event's optional private note.
function parseCalendar(bytes){
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  assert.ok(raw.endsWith('\r\n')&&!/[\r\n]/.test(raw.replaceAll('\r\n','')),'日历使用 CRLF 换行');
  assert.ok(raw.split('\r\n').every(line=>Buffer.byteLength(line)<=75),'日历按 UTF-8 字节折行');
  const unfolded=raw.replace(/\r\n[ \t]/g,''),stack=[{children:[]}];
  for(const line of unfolded.slice(0,-2).split('\r\n')){
    const i=line.indexOf(':');
    assert.ok(i>0,'日历属性格式完整');
    const key=line.slice(0,i).split(';')[0],value=line.slice(i+1);
    if(key==='BEGIN'){
      const part={kind:value,children:[],fields:{}};
      stack.at(-1).children.push(part);stack.push(part);
    }else if(key==='END'){
      assert.equal(stack.pop().kind,value,'日历组件成对闭合');
    }else (stack.at(-1).fields[key]??=[]).push(value);
  }
  assert.equal(stack.length,1);
  const [calendar]=stack[0].children;
  assert.equal(stack[0].children.length,1);
  assert.equal(calendar.kind,'VCALENDAR');assert.deepEqual(calendar.fields.VERSION,['2.0']);
  assert.ok(calendar.fields.PRODID?.[0]&&calendar.children.every(item=>item.kind==='VEVENT'));
  return {unfolded,events:calendar.children};
}
const utc=seconds=>new Date(seconds*1000).toISOString().replace(/[-:]/g,'').replace('.000Z','Z');
const kathmandu=seconds=>new Date((seconds+345*60)*1000).toISOString().slice(0,19).replace('T',' ');
const escaped=text=>text.replaceAll('\\','\\\\').replaceAll(';','\\;').replaceAll(',','\\,').replaceAll('\n','\\n');

verifyQueuedMessages('reminder-calendar',async({
  page,at,first,check,settle,sizes,capture,active,geometry,fs,gate
})=>{
  const route='/api/task-reminders',dialog=at('#task-reminders-dialog'),entry=at('#workbench-reminders');
  const preview=at('#task-reminders-dialog[data-mode=calendar]'),launch=at('#reminder-calendar');
  const field=key=>at('#reminder-calendar-'+key),search=at('#reminder-search');
  const titles=field('titles'),notes=field('notes'),alarm=field('alarm'),download=field('download');
  const row=id=>at('button[data-reminder-task="'+id+'"]'),box=id=>at('input[data-calendar-task="'+id+'"]');
  const filter=key=>at('[data-reminder-filter="'+key+'"]');
  const choices=(checked=false)=>preview.locator('input[data-calendar-task]:enabled'+(checked?':checked':''))
    .evaluateAll(nodes=>nodes.map(n=>n.dataset.calendarTask).sort());
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const press=async(button,key='Enter')=>{await button.press(key);await settle();};
  const directory=async()=>{
    await at('#reminder-directory').waitFor();await at('#reminder-refresh[aria-busy=false]').waitFor();await settle();
  };
  const show=async()=>{await press(launch);await preview.waitFor();await download.waitFor();await settle();};
  const back=async escape=>{
    if(escape)await page.keyboard.press('Escape');else await press(at('#reminder-back'));
    await directory();
  };
  const defaults=async()=>!await titles.isChecked()&&!await notes.isChecked()&&await alarm.isChecked();
  const zone=await page.context().newCDPSession(page);
  await zone.send('Emulation.setTimezoneOverride',{timezoneId:'Asia/Kathmandu'});
  const now=(await read(route)).now,day=(Math.floor(now/86400)+3)*86400;
  const token='东区',longNote='请核对 📦,交接;温度 \\ 记录\n'+
    Array.from({length:13},(_,i)=>'第 '+(i+1)+' 批次的到货时间、库位与签收人。').join('\n')+'\n最后复核批号 EAST-0618。';
  const seed=[
    {title:'东区,冷链;复核 \\ 交接 📦',note:longNote,due:day+23*3600+58*60+49},
    {title:'东区已归档的签收回执',note:'签收人,班次;日期\n补齐回单 ARCHIVE-0622。',due:day+86400+103,archived:true},
    {title:'北仓盘点清单',note:'其他站点，独立复核 NORTH-008。',due:day+2*86400+17},
    {title:'东区已到期记录',note:'已经到期 DUE-003。',due:now-3600},
    {title:'东区已完成记录',note:'已核对 FINISHED-004。',due:day+3611,completed:true}
  ];
  const scope=await page.evaluate(async({first,seed})=>{
    const agent=state.detail.run.snapshot.agent_profile,ids=[first];
    for(const [i,item] of seed.entries()){
      if(i){
        const {run}=await api('/api/tasks',{goal:'内部演示任务 ORIGINAL-GOAL-'+i,agent_id:agent.id,
          agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
        ids.push(run.run_id);
        const deadline=Date.now()+30000;
        for(;;){
          const {conversation}=await api('/api/tasks/'+run.run_id);
          if(conversation.turns[0].status==='SUCCEEDED'&&!conversation.active)break;
          if(Date.now()>deadline)throw Error('模拟任务未能及时完成');
          await new Promise(resolve=>setTimeout(resolve,80));
        }
      }
      const task='/api/tasks/'+ids[i];
      await api(task+'/name',{name:item.title,revision:0});
      if(item.archived)await api(task+'/archive',{archived:true,revision:0});
      const data={status:'scheduled',due_at:item.due,note:item.note,revision:0};
      await api(task+'/reminder',data);
      if(item.completed)await api(task+'/reminder',{...data,status:'completed',revision:1});
    }
    navigate('workbench');
    return {ids,workspace:state.workspaceId,tenant:state.meta.tenant,principal:state.meta.principal,
      token:state.meta.csrf_token,project:state.meta.workspace.project_id,agent:agent.id};
  },{first,seed});
  const [main,archived,other,due,done]=scope.ids,eligible=[main,archived,other].sort(),matched=[main,archived].sort();
  const snapshot=async()=>{
    const records=await page.evaluate(ids=>Promise.all(ids.map(async id=>{
      const {archive,task_name,conversation:c}=await api('/api/tasks/'+id);
      return {id,archive,task_name,revision:c.revision,turns:c.turns.map(t=>
        [t.number,t.run_id,t.content,t.status,t.checkpoint_version,t.event_seq,t.reply])};
    })),scope.ids);
    return {records,items:(await read(route)).items,due:(await read('/api/attention')).due_reminder_count};
  };
  await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.busy&&!state.selected);
  await sizes(1440,'light','100%',900);
  const before=await snapshot(),requests=[],writes=[],downloads=[],outside=[];
  check('五个独立任务含归档、已到期、已完成及三个未来提醒',before.items.length===5&&before.due===1&&
    before.items.every(item=>{
      const record=seed[scope.ids.indexOf(item.task_id)];
      return item.title===record.title&&item.archived===!!record.archived&&item.reminder.note===record.note&&
        item.reminder.due_at===record.due&&item.reminder.status===(record.completed?'completed':'scheduled');
    }));
  page.on('download',d=>downloads.push(d.suggestedFilename()));
  const origin=new URL(page.url()).origin;
  page.on('request',request=>{
    const url=new URL(request.url()),headers=request.headers();
    if(url.protocol!=='blob:'&&url.origin!==origin)outside.push(url.protocol);
    if(!['GET','HEAD'].includes(request.method()))writes.push(url.pathname);
    if(url.pathname===route)requests.push(request.method()==='GET'&&!url.search&&
      headers['x-agent-workspace']===scope.workspace&&headers['x-agent-token']===scope.token);
  });
  const idsByTask=new Map();
  const save=async(label,file,indices,{name=false,note=false,alert=true}={})=>{
    const previewed=await field('preview').locator('article').allTextContents();
    check(label+'的预览逐项显示本机时间、提醒设置与所选全文',
      previewed.length===indices.length&&indices.every((i,n)=>{
        const item=seed[i],text=previewed[n];
        return text.startsWith(name?item.title:'任务跟进')&&text.includes(kathmandu(item.due))&&
          text.includes('UTC+05:45')&&text.includes(alert?'到点提醒':'不设提醒')&&
          (note?text.endsWith(item.note):!text.includes(item.note));
      }));
    const d=downloads.length,n=requests.length;
    const [output,response]=await Promise.all([page.waitForEvent('download'),
      page.waitForResponse(r=>new URL(r.url()).pathname===route&&r.request().method()==='GET'),download.press('Enter')]);
    await response.finished();await at('#reminder-calendar-download[aria-busy=false]').waitFor();await settle();
    const dest=path.join(path.dirname(gate),'calendar-'+file+'.ics');
    await output.saveAs(dest);
    const {events,unfolded}=parseCalendar(await fs.readFile(dest));
    check(label+'前只读核对一次提醒，下载一个 .ics 文件并保留预览和焦点',
      response.ok()&&requests.length===n+1&&requests.at(-1)&&downloads.length===d+1&&
      output.suggestedFilename()==='task-reminders.ics'&&await preview.isVisible()&&await active()==='reminder-calendar-download'&&
      same(await choices(true),indices.map(i=>scope.ids[i]).sort())&&!writes.length);
    const privateFields=[...scope.ids,scope.workspace,scope.tenant,scope.principal,scope.token,scope.project,scope.agent,
      'ORIGINAL-GOAL-',origin,'127.0.0.1',...seed.flatMap((s,i)=>[
        ...(!name||!indices.includes(i)?[escaped(s.title)]:[]),...(!note||!indices.includes(i)?[escaped(s.note)]:[])
      ])].filter(Boolean);
    check(label+'不含未选内容、身份、任务编号、服务地址或外部邀请',
      !privateFields.some(v=>unfolded.includes(v))&&!/^(?:ORGANIZER|ATTENDEE|LOCATION|GEO|URL|ATTACH)[:;]/m.test(unfolded));
    check(label+'只包含指定事件，起止为精确 UTC 秒，持续 15 分钟',
      events.length===indices.length&&indices.every(i=>{
        const due=seed[i].due,event=events.find(e=>same(e.fields.DTSTART,[utc(due)]));
        return event&&same(event.fields.DTEND,[utc(due+900)])&&/^\d{8}T\d{6}Z$/.test(event.fields.DTSTAMP?.[0]);
      }));
    for(const i of indices){
      const item=seed[i],event=events.find(e=>e.fields.DTSTART[0]===utc(item.due));
      const uid=event.fields.UID;
      assert.ok(uid?.length===1&&uid[0]);
      if(idsByTask.has(i))assert.equal(uid[0],idsByTask.get(i),'同一任务重复导出的 UID 一致');
      idsByTask.set(i,uid[0]);
      assert.deepEqual(event.fields.SUMMARY,[name?escaped(item.title):'任务跟进']);
      assert.deepEqual(event.fields.DESCRIPTION,note?[escaped(item.note)]:undefined);
      assert.deepEqual(event.fields.SEQUENCE,[String(before.items.find(e=>e.task_id===scope.ids[i]).reminder.revision)]);
    }
    check(label+'按勾选写入任务名和备注，文本转义、折行、版本和事件标识正确',
      new Set(idsByTask.values()).size===idsByTask.size);
    check(label+'标记为私密日程且不占用忙碌时间',
      events.every(e=>same(e.fields.CLASS,['PRIVATE'])&&same(e.fields.TRANSP,['TRANSPARENT'])));
    check(label+'到点提示遵循当前选项',events.every(event=>{
      if(!alert)return event.children.length===0;
      const [a]=event.children;
      return event.children.length===1&&a.kind==='VALARM'&&same(a.fields.ACTION,['DISPLAY'])&&same(a.fields.DESCRIPTION,['任务跟进'])&&
        a.fields.TRIGGER?.length===1&&/^[+-]?PT0[SMH]$/.test(a.fields.TRIGGER[0]);
    }));
  };
  const layout=async(width,height,theme,scale)=>{
    await sizes(width,theme,scale,height);
    const m=await dialog.evaluate(d=>{
      const visible=e=>e.getClientRects().length>0;
      const buttons=[...d.querySelectorAll('button,input:not([data-calendar-task])')].filter(visible);
      const boxes=[...d.querySelectorAll('input[data-calendar-task]')].filter(visible);
      const rect=e=>e.getBoundingClientRect();
      const inside=e=>{
        const b=rect(e);return b.width>0&&b.height>0&&b.left>=-1&&b.right<=innerWidth+1&&b.top>=-1&&b.bottom<=innerHeight+1;
      };
      const exposed=e=>{
        const b=rect(e);return e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
      };
      const body=d.querySelector('#reminder-calendar-preview');
      return {inside:inside(d),choices:boxes.filter(exposed).length,preview:body.clientHeight,
        hidden:buttons.filter(e=>!inside(e)||!exposed(e)).map(e=>e.id),
        overflow:[d,body,...buttons].filter(e=>!e.matches('input')&&e.scrollWidth>e.clientWidth+2).map(e=>e.id),
        root:parseFloat(getComputedStyle(document.documentElement).fontSize),theme:document.documentElement.dataset.theme};
    });
    geometry.push({width,height,scale,...m});await capture('calendar-preview-'+width);
    const ok=m.inside&&m.choices>0&&m.preview>=40&&!m.hidden.length&&!m.overflow.length&&
      m.root===16*parseInt(scale,10)/100&&m.theme===theme;
    if(!ok)console.error(geometry.at(-1));
    check(width+'×'+height+' '+scale+' 预览和选项可读，主要操作未被遮挡且无横向溢出',ok);
  };

  await press(entry);await directory();
  check('目录可用键盘打开导出，五条记录都可见',await active()==='reminder-search'&&await launch.isEnabled()&&
    await at('button[data-reminder-task]').count()===5);
  await press(row(due));await show();
  check('选中已到期项时不预选任何任务，候选仅含尚未到期的提醒',
    same(await choices(),eligible)&&!await box(due).count()&&!await box(done).count()&&
    !((await choices(true)).length)&&await download.isDisabled()&&await defaults());
  await press(box(main),'End');
  check('End 可直接定位末项，键盘移动不改变勾选',await box(other).evaluate(e=>document.activeElement===e)&&
    !(await choices(true)).length);
  await press(box(other),'ArrowUp');
  check('↑ 回到上一项，空格键才切换选择',await box(archived).evaluate(e=>document.activeElement===e)&&
    !(await choices(true)).length);
  await press(field('all'));
  check('全选包含未来的归档提醒，焦点移至清空',same(await choices(true),eligible)&&
    await active()==='reminder-calendar-clear'&&await download.isEnabled());
  await press(field('clear'));
  check('清空后移回全选，禁止空文件下载且未发生自动下载',!(await choices(true)).length&&
    await active()==='reminder-calendar-all'&&await download.isDisabled()&&!downloads.length);
  await press(box(main),'Space');
  const basic=await field('preview').innerText();
  check('空格勾选一条，预览默认只显示通用标题并启用到点提醒',
    await box(main).evaluate(e=>e===document.activeElement)&&same(await choices(true),[main])&&await defaults()&&
    basic.includes('任务跟进')&&!basic.includes(seed[0].title)&&!basic.includes('EAST-0618'));
  await capture('calendar-default');
  await save('默认导出','default',[0]);
  await back(true);
  check('Esc 返回原目录和已到期行，焦点回到导出入口',
    await active()==='reminder-calendar'&&await row(due).getAttribute('aria-pressed')==='true');
  await press(row(done));await show();
  check('选中已完成提醒时也不会自动勾选其他任务',
    !(await choices(true)).length&&await download.isDisabled()&&same(await choices(),eligible));
  await back(false);
  await press(filter('due'));
  check('仅查看已到期项目时不可导出',await launch.isDisabled());
  await press(filter('completed'));
  check('仅查看已完成项目时不可导出',await launch.isDisabled());
  await press(filter('upcoming'));await search.fill(token);await settle();
  await press(row(archived));await show();
  check('按状态和关键字缩小范围，默认只选择当前归档任务',
    same(await choices(),matched)&&same(await choices(true),[archived])&&await defaults()&&
    await box(archived).evaluate(e=>e===document.activeElement)&&(await dialog.innerText()).includes('已归档'));
  await press(titles,'Space');
  const named=await field('preview').innerText();
  check('单独开启任务名后预览展示归档标题，备注仍然隐藏',
    named.includes(seed[1].title)&&!named.includes('ARCHIVE-0622')&&!await notes.isChecked());
  await save('仅导出任务名','title',[1],{name:true});
  await press(titles,'Space');await press(notes,'Space');await press(field('all'));
  check('筛选后全选只选中两条匹配的未来提醒',same(await choices(true),matched));
  await save('仅含备注的多选导出','notes',[0,1],{note:true});
  await press(titles,'Space');await press(alarm,'Space');
  await layout(1440,900,'light','100%');await layout(1024,600,'dark','200%');
  await field('preview').press('End');
  await page.waitForFunction(()=>{
    const e=document.getElementById('reminder-calendar-preview');
    return e.scrollTop+e.clientHeight>=e.scrollHeight-2;
  });
  check('大字号下键盘可读到长备注之后的最后一项，焦点不离开预览',
    await active()==='reminder-calendar-preview'&&await field('preview').evaluate(e=>{
      const last=e.lastElementChild.getBoundingClientRect(),box=e.getBoundingClientRect();
      return e.scrollTop>0&&last.bottom<=box.bottom+1&&last.bottom>box.top;
    }));
  await capture('calendar-preview-tail-1024');
  await save('关闭到点提示的完整导出','full',[0,1],{name:true,note:true,alert:false});
  await back(false);
  check('返回保留搜索、筛选、原选择与键盘焦点',await active()==='reminder-calendar'&&
    await search.inputValue()===token&&await filter('upcoming').getAttribute('aria-pressed')==='true'&&
    await row(archived).getAttribute('aria-pressed')==='true');
  await show();
  check('重新打开重置全部共享选项和勾选范围',await defaults()&&same(await choices(true),[archived]));
  await back(true);await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
  check('关闭提醒目录回到工作台，下载全程无其他写入或外部请求',
    await active()==='workbench-reminders'&&downloads.length===4&&requests.every(Boolean)&&
    !outside.length&&!writes.length);
  check('导出前后提醒内容、版本、到期数、原始任务和归档状态完全一致',same(await snapshot(),before)&&!writes.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
