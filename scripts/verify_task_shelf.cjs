/* Move task drafts between the active slot and the shelf using an isolated mock service. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-shelf',async({page,at,first,check,settle,sizes,capture,geometry,active})=>{
  const endpoint='/api/task-shelf',field=name=>at('#task-shelf-'+name);
  const dialog=field('dialog'),search=field('search'),text=field('text'),confirm=field('confirm');
  const create=at('#create-dialog'),goal=at('#task-goal'),agent=at('#task-agent'),stash=at('#task-stash');
  const entry=at('#workbench-task-shelf'),newTask=at('#workbench-new-task'),start=at('#task-start');
  const row=id=>field('list').locator('button[data-shelf-id="'+id+'"]');
  const rows=()=>field('list').locator('button[data-shelf-id]:visible')
    .evaluateAll(nodes=>nodes.map(n=>n.dataset.shelfId).sort());
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const shelf=()=>read(endpoint);
  const forGoal=(packet,value)=>packet.items.find(item=>item.draft.goal===value);
  const goals=packet=>packet.items.map(item=>item.draft.goal).sort();
  const press=async button=>{await button.press('Enter');await settle();};
  const hide=async control=>{await control.waitFor({state:'hidden'});await settle();};
  const escape=async()=>{await page.keyboard.press('Escape');await settle();};
  const home=async()=>{
    await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
    await entry.waitFor();await settle();
  };
  const goHome=async()=>{await page.evaluate(()=>navigate('workbench'));await home();};
  const editor=async()=>{
    await goal.waitFor();
    await page.waitForFunction(()=>!taskJourney.opening&&!taskJourney.draftSaving&&!taskJourney.saving);
    await settle();
  };
  const autosaved=async()=>{
    await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&
      !taskJourney.draftIssue&&!taskHasChanges());
    return (await shelf()).active;
  };
  const open=async(button=entry)=>{
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&
      r.request().method()==='GET'),button.press('Enter')]);
    if(!response.ok())throw Error('读取暂存箱失败 '+await response.text());
    await response.finished();await search.waitFor();await settle();
    return response.json();
  };
  const writes=[],tasks=[],other=[],requests=[];
  const options=await page.evaluate(()=>({workspace:state.workspaceId,agent:state.detail.run.snapshot.agent_profile.id,
    name:state.detail.run.snapshot.agent_profile.name}));
  page.on('request',r=>{
    const url=new URL(r.url());
    requests.push(url.href);
    if(['GET','HEAD'].includes(r.method()))return;
    if(url.pathname===endpoint)writes.push({action:r.postDataJSON().action,workspace:r.headers()['x-agent-workspace']});
    else if(url.pathname==='/api/tasks')tasks.push(r.postDataJSON());
    else if(url.pathname!=='/api/task-draft')other.push(url.pathname);
  });
  const send=async(action,button=confirm)=>{
    const prior=writes.length;
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&
      r.request().method()==='POST'),button.press('Enter')]);
    if(!response.ok())throw Error('暂存箱操作失败 '+await response.text());
    await response.finished();await settle();
    const {receipt,active,items}=await response.json(),body=response.request().postDataJSON();
    const stored=await shelf();
    const label={stash:'暂存',resume:'取回',remove:'删除'}[action];
    check(label+'操作仅提交一次，回执与当前工作空间重新读取的结果一致',writes.length===prior+1&&
      receipt.action===action&&receipt.request_id===body.request_id&&receipt.id===(body.id||body.request_id)&&
      receipt.revision===active.revision&&same(active,stored.active)&&same(items,stored.items)&&
      same(writes.at(-1),{action,workspace:options.workspace}));
    return {active,items,receipt};
  };
  const ask=async button=>{await press(button);await confirm.waitFor();await settle();};
  const store=async()=>{
    const packet=await send('stash');
    await hide(dialog);await hide(create);
    return packet;
  };
  const resume=async button=>{
    const packet=await send('resume',button);
    await hide(dialog);await editor();
    return packet;
  };

  const layouts=[];
  const layout=async stage=>{
    const setting=stage==='create',root=setting?create:dialog;
    const label={create:'任务设置',list:'暂存箱',stash:'暂存确认',swap:'交换确认'}[stage];
    for(const [width,height,theme,scale] of [
      [1440,900,'light','100%'],[1280,768,'light','150%'],[1024,600,'dark','200%']
    ]){
      await sizes(width,theme,scale,height);
      const metrics=await root.evaluate((d,setting)=>{
        const visible=el=>el&&el.getClientRects().length>0;
        const rect=el=>el.getBoundingClientRect();
        const controls=[d,...d.querySelectorAll(setting?'.dialog-head button,.dialog-foot button,#task-stash':
          'button:not([data-shelf-id]),input,.dialog-head,.dialog-foot')].filter(visible);
        const content=d.querySelector(setting?'.simple-task-body':'#task-shelf-text');
        const cards=[...d.querySelectorAll('#task-shelf-compare pre')].filter(visible).map(el=>el.clientHeight);
        const clipped=[...d.querySelectorAll('#task-shelf-compare section>span,#task-shelf-date')]
          .filter(el=>visible(el)&&el.scrollHeight>el.clientHeight+2).map(el=>el.id||el.tagName);
        const outside=controls.filter(el=>{
          const r=rect(el);
          return r.left< -1||r.top< -1||r.right>innerWidth+1||r.bottom>innerHeight+1||r.width<1||r.height<1;
        }).map(el=>el.id||el.tagName);
        const interactive=controls.filter(el=>el.matches('button,input'));
        const obscured=interactive.filter(el=>{
          const {left,top,width,height}=rect(el);
          return !el.contains(document.elementFromPoint(left+width/2,top+height/2));
        }).map(el=>el.id||el.tagName);
        const overflow=[...controls,...d.querySelectorAll('pre,.dialog-body,#task-shelf-list,[data-shelf-id],.simple-task-body')]
          .filter(el=>visible(el)&&!el.matches('input')&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName);
        return {outside,obscured,overflow,cards,clipped,bodyHeight:visible(content)?content.clientHeight:null,
          root:parseFloat(getComputedStyle(document.documentElement).fontSize),theme:document.documentElement.dataset.theme};
      },setting);
      geometry.push({stage,width,height,scale,...metrics});
      if(width!==1280)await capture('shelf-'+stage+'-'+width);
      const ok=!metrics.outside.length&&!metrics.obscured.length&&!metrics.overflow.length&&!metrics.clipped.length&&
        metrics.root===16*parseInt(scale,10)/100&&metrics.theme===theme&&
        (setting||stage==='list'?metrics.bodyHeight>=80:
          metrics.cards.length===(stage==='swap'?2:1)&&metrics.cards.every(height=>height>=44));
      if(!ok)console.error(geometry.at(-1));
      layouts.push([[label,width+'×'+height,theme==='dark'?'深色':'浅色',scale].join(' ')+
        ' 操作可见且无横向溢出',ok]);
    }
    await sizes(1440,'light','100%',900);
  };

  const original=await read('/api/tasks/'+first);
  const sourceGoal='汇总周一交接结果，列出仍需确认的快递批次和责任人。';
  const token='STOCK-0426',tail='\n\t最后复核 '+token+'　\n  ';
  const details=Array.from({length:80},(_,i)=>'第 '+(i+1)+' 批货物，核对签收单、收货日期和冷链温度记录，标注缺失的交接凭证。');
  const longGoal=('\n  📦 整理入库记录 <img id=shelf-markup src=x> & 电子回单。\n'+
    details.join('\n')).slice(0,2000-tail.length)+tail;
  const revised='确认下周冷链运输计划和各批次的交接人。';
  const separate='整理供应商评价表，保留补充材料清单。';
  await sizes(1440,'light','100%',900);
  const empty=await shelf();
  check('临时账号在新工作空间中没有自动草稿、暂存项或上次回执',
    empty.active.draft===null&&!empty.items.length&&empty.receipt===null);

  // Preserve the source identity through a real "create from task" journey.
  const reuse=at('#task-thread-properties [data-action="copy-run"]');
  if(!await reuse.isVisible())await at('.task-properties-toggle').click();
  await reuse.click();await editor();await goal.fill(sourceGoal);
  const saved=await autosaved();
  check('基于原任务新建后，自动草稿记录原智能体和来源',saved.draft.goal===sourceGoal&&
    saved.draft.agent_id===options.agent&&saved.draft.source_run_id===first&&await stash.isEnabled());
  await ask(stash);
  check('打开暂存确认不会提前移动或启动任务',!writes.length&&!tasks.length&&same((await shelf()).active,saved));
  await press(field('back'));await hide(dialog);
  check('取消暂存后回到原表单，焦点及内容保留',await create.isVisible()&&await active()==='task-stash'&&
    await goal.inputValue()===sourceGoal&&await agent.inputValue()===options.agent&&!writes.length);
  await ask(stash);
  const one=await store(),source=forGoal(one,sourceGoal);
  check('同一版本的自动草稿移入暂存箱，未重复保留或启动',one.items.length===1&&
    same(source.draft,saved.draft)&&one.receipt.cleared&&one.active.draft===null&&one.active.revision>saved.revision&&!tasks.length);
  // The native dialog dispatches close after its open flag has changed.
  await page.waitForFunction(()=>taskJourney.dialogReturn===null);
  check('回到原任务后焦点恢复到新建来源入口',await reuse.evaluate(el=>document.activeElement===el));
  await page.evaluate(()=>{state.fingerprint='';render();});await settle();
  check('后台重新绘制后焦点仍在原任务的新建来源入口',await reuse.evaluate(el=>document.activeElement===el));
  await goHome();
  check('工作台不再显示已移入暂存箱的自动草稿',!await at('#workbench-resume-task').isVisible()&&await entry.isEnabled());

  await press(newTask);await editor();
  check('普通新建没有残留原智能体或任务来源',await agent.inputValue()===''&&await goal.inputValue()===''&&
    await at('#task-source-note').isHidden());
  await goal.fill(longGoal);
  const longSaved=await autosaved();
  check('无智能体时也能保存达到输入上限的目标，逐字保留表情和尾部空白',
    longGoal.length===2000&&longSaved.draft.goal===longGoal&&!longSaved.draft.agent_id&&await stash.isEnabled());
  await layout('create');
  await ask(stash);
  check('保存前可核对整份长目标，默认焦点不会意外提交',await active()==='task-shelf-back'&&
    await field('compare').locator('pre').textContent()===longGoal&&!await field('compare').locator('img').count());
  await layout('stash');
  const two=await store(),long=forGoal(two,longGoal);
  check('第二份暂存与第一份相互独立，未选择智能体也能暂存',
    same(goals(two),[longGoal,sourceGoal].sort())&&same(long.draft,longSaved.draft)&&long.id!==source.id&&
    same(forGoal(two,sourceGoal),source)&&two.active.draft===null&&!tasks.length);
  check('暂存后返回工作台可见操作入口',['workbench-new-task','workbench-task-shelf'].includes(await active()));
  await sizes(1024,'dark','200%',600);
  const toolbar=await entry.evaluate(el=>{
    const buttons=[...el.parentElement.querySelectorAll('button,a')].filter(b=>b.getClientRects().length);
    const visible=buttons.every(b=>{
      const r=b.getBoundingClientRect();
      return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&
        b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    });
    return {visible,root:parseFloat(getComputedStyle(document.documentElement).fontSize),
      overflow:document.documentElement.scrollWidth>innerWidth+1||el.scrollWidth>el.clientWidth+1};
  });
  geometry.push({stage:'workbench',width:1024,height:600,theme:'dark',scale:'200%',...toolbar});
  await capture('shelf-workbench-1024');
  layouts.push(['工作台 1024×600 深色 200% 暂存箱与相邻操作均可见，不溢出屏幕',
    toolbar.visible&&!toolbar.overflow&&toolbar.root===32]);
  await sizes(1440,'light','100%',900);
  await page.reload();await home();const listed=await open();
  check('重载后从工作台用键盘打开暂存箱，自动聚焦搜索，列出两份独立目标',
    same(listed.items,two.items)&&same(await rows(),[source.id,long.id].sort())&&await active()==='task-shelf-search');
  await press(row(long.id));
  check('预览逐字显示长目标，特殊标签仅作为文字',await text.textContent()===longGoal&&
    !await dialog.locator('img,#shelf-markup').count());
  await layout('list');
  await text.focus();await page.keyboard.press('End');
  await page.waitForFunction(()=>{
    const el=document.getElementById('task-shelf-text');
    return el.scrollTop>0&&el.scrollHeight-el.clientHeight-el.scrollTop<2;
  });
  check('键盘可读到长目标末尾，未自动启动',await active()==='task-shelf-text'&&!tasks.length);
  await search.fill('找不到的目标');await settle();
  check('搜索无结果时旧正文不可见',!(await rows()).length&&
    (!await text.isVisible()||!((await text.textContent())||'').includes(token)));
  await search.fill(options.name);await search.press('ArrowDown');await settle();
  check('按智能体名称搜索并用方向键进入唯一匹配任务',same(await rows(),[source.id])&&
    await row(source.id).evaluate(el=>document.activeElement===el)&&await text.textContent()===sourceGoal);
  await search.fill(token);await settle();
  check('按长目标末尾的编号搜索仅返回匹配项，并定位到高亮内容',same(await rows(),[long.id])&&
    await text.textContent()===longGoal&&await text.evaluate(el=>{
      const mark=el.querySelector('mark')?.getBoundingClientRect(),r=el.getBoundingClientRect();
      return mark&&el.scrollTop>0&&mark.top>=r.top-1&&mark.bottom<=r.bottom+1;
    }));
  await open(field('refresh'));
  check('手动刷新保留搜索和选中原文，浏览不改变草稿或写入 URL',await search.inputValue()===token&&
    same(await rows(),[long.id])&&await text.textContent()===longGoal&&same((await shelf()).items,two.items)&&
    !requests.some(url=>url.includes(token))&&writes.length===2);
  await press(field('close'));await hide(dialog);
  check('关闭暂存箱后焦点恢复到工作台暂存入口',await active()==='workbench-task-shelf');
  await open();await press(row(long.id));
  const restored=await resume(field('resume'));
  check('无自动草稿时直接取回，仅移出所选目标，未选智能体仍可补选',
    !restored.receipt.displaced_id&&same(restored.active.draft,long.draft)&&same(restored.items,[source])&&await goal.inputValue()===longGoal&&
    await agent.inputValue()===''&&await at('#task-source-note').isHidden()&&!tasks.length);
  check('取回后焦点落在可编辑的目标或智能体选择上',
    ['task-agent-picker','task-agent','task-goal'].includes(await active()));
  await agent.selectOption(options.agent);await goal.fill(revised);
  const retained=await autosaved();
  check('补选智能体并编辑后沿用自动草稿，其他暂存仍在',retained.draft.goal===revised&&
    retained.draft.agent_id===options.agent&&retained.revision>restored.active.revision&&same((await shelf()).items,[source]));
  await escape();await hide(create);await at('#workbench-resume-task').waitFor();

  // The independent editor deliberately leaves the active autosave untouched.
  await press(newTask);await editor();await at('#task-draft-restore').waitFor();
  check('存在自动草稿时新建仍是独立表单，保留原草稿核对入口',await goal.inputValue()===''&&
    same((await shelf()).active,retained));
  await goal.fill(separate);await agent.selectOption(options.agent);
  await ask(stash);await capture('shelf-existing');
  const independent=await store(),additional=forGoal(independent,separate);
  check('独立表单可另行暂存，不替换原有自动草稿',!independent.receipt.cleared&&same(independent.active,retained)&&
    same(goals(independent),[separate,sourceGoal].sort())&&additional.draft.agent_id===options.agent&&
    same(forGoal(independent,sourceGoal),source)&&!tasks.length);
  await open();await press(row(source.id));await ask(field('resume'));
  check('交换前按取回和换入的顺序展示目标，默认焦点位于返回',
    same(await field('compare').locator('pre').allTextContents(),[sourceGoal,revised])&&await active()==='task-shelf-back');
  check('取回前需明确确认交换，原有两份内容仍在服务端',
    same((await shelf()).active,retained)&&same((await shelf()).items,independent.items)&&writes.length===4);
  await layout('swap');
  await press(field('back'));await row(source.id).waitFor();
  check('撤销交换保留原选择和暂存记录',await text.textContent()===sourceGoal&&
    same((await shelf()).items,independent.items)&&same((await shelf()).active,retained));
  await ask(field('resume'));
  const swapped=await resume(confirm),former=forGoal(swapped,revised);
  check('取回所选设置并将原自动草稿放回暂存箱，其他暂存项原样保留',
    same(swapped.active.draft,source.draft)&&same(former.draft,retained.draft)&&swapped.receipt.displaced_id===former.id&&
    same(forGoal(swapped,separate),additional)&&
    same(goals(swapped),[revised,separate].sort())&&swapped.active.revision>retained.revision);
  check('取回后的表单保留原智能体和来源链接，焦点在目标且未自动启动',
    await goal.inputValue()===sourceGoal&&await agent.inputValue()===options.agent&&
    await at('#task-source-note').isVisible()&&(await at('#task-source-open').getAttribute('href')).endsWith('#/runs/'+first)&&
    await active()==='task-goal'&&!tasks.length);
  await capture('shelf-restored');

  const [created]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks'&&
    r.request().method()==='POST'),start.click()]);
  const packet=await created.json(),submitted=packet.run.run_id;
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&
    state.detail.conversation.turns[0]?.status==='SUCCEEDED'&&!state.detail.conversation.active,submitted,{timeout:30000});
  check('明确开始后仅提交所选一份，创建独立的模拟任务并保留来源关系',
    created.ok()&&submitted!==first&&tasks.length===1&&tasks[0].goal===sourceGoal&&tasks[0].agent_id===options.agent&&
    tasks[0].source_run_id===first&&tasks[0].clear_draft&&tasks[0].draft_revision===swapped.active.revision&&
    await page.evaluate(id=>state.detail.run.task.source_run_id===id&&state.detail.conversation.turns.length===1,first));
  const after=await shelf(),prior=await read('/api/tasks/'+first);
  check('提交成功只清除对应自动草稿，另两份暂存和原任务对话不变',
    after.active.draft===null&&same(after.items,swapped.items)&&same(original.conversation,prior.conversation));
  await goHome();await page.reload();await home();await open();
  check('实际启动后重载仍能找回原来两份暂存',same(await rows(),[additional.id,former.id].sort()));
  const remove=async item=>{
    await press(row(item.id));await ask(field('remove'));
    const saved=await send('remove');await hide(row(item.id));
    return saved;
  };
  await press(row(additional.id));await ask(field('remove'));
  check('删除须二次确认，确认前无写入',same((await shelf()).items,after.items)&&writes.length===5);
  await press(field('back'));await row(additional.id).waitFor();
  check('返回取消删除，保留选中内容',await text.textContent()===separate&&same((await shelf()).items,after.items));
  const remaining=await remove(additional);
  check('确认删除仅移除指定项，交换保留的草稿仍可阅读',same(remaining.items,[former])&&
    same(await rows(),[former.id])&&await text.textContent()===revised);
  const cleared=await remove(former);
  check('删除最后一份后为空，工作台不会重新生成自动草稿',!cleared.items.length&&
    !cleared.active.draft&&!(await rows()).length);
  await capture('shelf-empty');await escape();await hide(dialog);
  check('暂存、交换、删除没有额外创建任务或发送消息',
    same(writes.map(w=>w.action),['stash','stash','resume','stash','resume','remove','remove'])&&
    tasks.length===1&&!other.length&&await active()==='workbench-task-shelf');
  for(const [label,ok] of layouts)check(label,ok);
}).catch(error=>{console.error(error);process.exitCode=1;});
