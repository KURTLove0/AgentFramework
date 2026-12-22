/* Recover a template edit in its original browser tab. The extra page shares
   the disposable mock service, but must never receive the other tab's copy. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft',async({page,at,check,settle,sizes,capture,geometry})=>{
  const path='/api/workspace-schedule',prefix='daily-draft:v1:';
  const base=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
    const agent=await api('/api/agents',{name:'交接审核员',description:'复核交接材料',runtime:'mock',
      model:'',options:{},prompt:'核对交接情况。',skills:[],mcp_servers:[],definition,revision:0});
    const template={agent_id:agent.id,agent_revision:agent.revision,grant:false,consent:false,mcp_consent:false,
      weekdays:[1,3,5],date_overrides:{'2036-06-11':false}};
    const initial=await api(path,{revision:0,daily_time:'08:10',timezone:'UTC',enabled:false,auto_start:false,tasks:[
      {...template,execution_mode:'conversation',change_id:'morning',goal:'整理早班到货记录'},
      {...template,change_id:'delivery009',goal:'核对交接材料',weekdays:[2,4],date_overrides:{'2036-06-12':true}}
    ]});
    navigate('daily');
    return initial;
  },path);
  const ready=async revision=>{
    await page.waitForFunction(v=>state.connected&&!state.busy&&state.view==='daily'&&
      state.dailyOperations?.settings.revision===v&&!state.operationSettingsFeedback?.refreshing,revision);
    await settle();
  };
  await ready(1);
  const writes=[],prompts=[],errors=[];
  page.on('dialog',async dialog=>{
    prompts.push(dialog.type());
    if(dialog.type()==='beforeunload')await dialog.accept();else await dialog.dismiss();
  });
  page.on('request',request=>{
    const url=new URL(request.url()).pathname;
    if(request.method()==='POST'&&(url===path||url.startsWith('/api/daily-plans')||url==='/api/tasks'))
      writes.push({url,body:request.postDataJSON()});
  });
  const dialog=at('#operations-dialog'),save=at('#operations-form [type=submit]');
  const drafts=at('#daily-drafts [data-daily-draft-kind=templates]');
  const resume=drafts.locator('[data-daily-resume]'),forget=drafts.locator('[data-daily-forget]');
  const keep=at('#daily-draft-keep'),confirm=at('#confirm-dialog');
  const goal=i=>at('#daily-goal-'+i),grant=at('[data-daily-task="1"] [data-task-field=grant]');
  const copies=(tab=page)=>tab.evaluate(prefix=>Object.keys(sessionStorage).filter(k=>k.startsWith(prefix))
    .map(k=>sessionStorage.getItem(k)),prefix);
  const reload=async ver=>{await page.reload();await ready(ver);await resume.waitFor();};
  const inspect=async(button,name)=>{
    await button.focus();
    await button.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await settle();
    const measures=await button.evaluate(el=>{
      const root=el.closest('#daily-drafts,dialog'),rect=el.getBoundingClientRect();
      const visible=[rect.top+3,rect.bottom-3].every(y=>el.contains(document.elementFromPoint(rect.left+rect.width/2,y)));
      const overflow=Math.max(...[document.documentElement,root,el,...root.querySelectorAll('.dialog-body,.dialog-foot')]
        .map(node=>node.scrollWidth-node.clientWidth));
      return {width:innerWidth,height:innerHeight,font:parseFloat(getComputedStyle(document.documentElement).fontSize),
        focused:document.activeElement===el,visible,overflow,top:rect.top,bottom:rect.bottom};
    });
    geometry.push({name,...measures});await capture(name);
    check(name+' 键盘操作可见，窗口和按钮没有横向裁切',measures.visible&&measures.focused&&
      measures.width===1024&&measures.height===600&&measures.font===32&&measures.overflow<=1);
  };
  const marker='恢复核对单 ✍️',text=marker+'\n<img id=daily-draft-markup> & 原件  保留空格\n'+
    '核对交班人、收货时间和材料编号。\n'.repeat(30)+'请把末尾记录留给  夜班审核员。';
  const selection={start:text.lastIndexOf('夜班'),end:text.length-1,direction:'backward'};
  const open=async()=>{await at('#daily-settings').click();await goal(1).waitFor();await settle();};
  await sizes(1440,'light','100%',900);
  await open();
  check('打开已有模板没有创建空草稿',!(await copies()).length&&!writes.length);
  await at('#daily-schedule-options > summary').click();
  await at('#schedule-time').fill('06:35');
  await at('#schedule-zone').fill('Asia/Tokyo');
  await at('#daily-weekday-1-6').check();
  await goal(1).fill(text);
  await grant.check();
  await goal(1).evaluate((el,pos)=>{
    el.focus();el.setSelectionRange(pos.start,pos.end,pos.direction);el.scrollTop=el.scrollHeight;
  },selection);
  await page.waitForFunction(({prefix,marker})=>Object.keys(sessionStorage).some(k=>k.startsWith(prefix)&&
    sessionStorage.getItem(k).includes(marker)),{prefix,marker});
  await settle();
  check('编辑后本页自动保留一份草稿，用户勾选的授权尚未提交',
    (await copies()).length===1&&await grant.isChecked()&&!writes.length);
  await reload(1);
  check('重新加载后按需恢复，未自动打开编辑器或将目标当成页面标记',
    await drafts.count()===1&&await forget.isVisible()&&await dialog.isHidden()&&!await at('#daily-draft-markup').count()&&
    !(await page.evaluate(marker=>Object.keys(localStorage).some(k=>localStorage.getItem(k).includes(marker)),marker))&&!writes.length);
  const peer=await page.context().newPage();
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(page.url());
  await peer.waitForFunction(()=>state.connected&&!state.busy&&state.view==='daily'&&state.dailyOperations?.settings.revision===1);
  const read=()=>peer.evaluate(p=>api(p),path);
  check('同一工作空间的新标签页没有原标签页的草稿，服务端仍为初始模板',
    !(await copies(peer)).length&&await peer.locator('[data-daily-resume]').isHidden()&&same((await read()).settings,base));
  await page.bringToFront();
  await sizes(1024,'dark','200%',600);
  await inspect(resume,'resume-1024x600-dark-200');
  await sizes(1440,'light','100%',900);
  await resume.press('Enter');
  await goal(1).waitFor();
  await settle();
  check('恢复原模板的长目标、星期和日期调整，换行、空格与特殊字符逐字保留',
    await goal(1).inputValue()===text&&!await at('#daily-draft-markup').count()&&
    await at('#daily-weekday-1-6').isChecked()&&same(await page.evaluate(()=>state.dailyTaskDraft[1].date_overrides),
      base.tasks[1].date_overrides));
  const cursor=await goal(1).evaluate(el=>({start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,
    focused:document.activeElement===el,top:el.scrollTop,max:el.scrollHeight-el.clientHeight}));
  check('焦点和文末反向选区回到第 2 项，长目标仍停留在末尾',cursor.focused&&cursor.start===selection.start&&
    cursor.end===selection.end&&cursor.direction===selection.direction&&cursor.max>0&&cursor.top+3>=cursor.max);
  await capture('restored-selection');
  check('恢复时间和时区，未启用派发或沿用本页临时勾选的模拟写入授权',
    await at('#schedule-time').inputValue()==='06:35'&&await at('#schedule-zone').inputValue()==='Asia/Tokyo'&&
    !await at('#schedule-enabled').isChecked()&&!await at('#schedule-autostart').isChecked()&&!await grant.isChecked()&&
    await page.evaluate(()=>!state.dailyTaskDraft[1].grant)&&!writes.length);
  await page.keyboard.press('Escape');await confirm.waitFor();
  await confirm.locator('[data-close]').first().click();
  await confirm.waitFor({state:'hidden'});
  check('取消放弃后仍保留原编辑内容和本页副本',
    await dialog.isVisible()&&await goal(1).inputValue()===text&&(await copies()).length===1);
  await page.keyboard.press('Escape');await at('#confirm-submit').click();
  await dialog.waitFor({state:'hidden'});await settle();
  check('明确放弃清除当前副本，不影响服务端 v1',
    !(await copies()).length&&await resume.isHidden()&&!writes.length&&same((await read()).settings,base));

  const next='按片区核对早班到货\n保留 <交接单> 和负责人';
  await sizes(1024,'dark','200%',600);
  await open();await goal(0).fill(next);await at('#daily-weekday-0-7').check();
  await inspect(keep,'keep-1024x600-dark-200');
  await keep.press('Enter');await dialog.waitFor({state:'hidden'});await resume.waitFor();
  check('主动保留并关闭后，草稿可继续编辑，没有提交或生成任务',
    (await copies()).length===1&&await confirm.isHidden()&&!writes.length&&same((await read()).settings,base));
  await sizes(1440,'light','100%',900);
  await resume.click();await goal(0).waitFor();
  const finalGoal=next+'，请附交班时间。';
  await goal(0).fill(finalGoal);
  const remote={...base,daily_time:'12:30',tasks:[base.tasks[0],{...base.tasks[1],goal:'核对夜班入库记录',
    weekdays:[3,6],date_overrides:{'2036-06-13':false}}]};
  const latest=await peer.evaluate(({path,remote})=>api(path,remote),{path,remote});
  await reload(2);
  check('另一页保存 v2 后刷新本页，只保留一份正在修改的草稿',
    latest.revision===2&&(await copies()).length===1&&await drafts.count()===1&&!writes.length);
  await resume.click();await at('#daily-merge').waitFor();await settle();
  const apply=at('#daily-merge-apply'),review=await at('#daily-merge').innerText();
  check('跨版本恢复直接进入合并核对，保留本页目标和另页已保存的修改',
    review.includes(finalGoal)&&review.includes(latest.tasks[1].goal)&&await apply.isEnabled()&&
    await save.isDisabled()&&same((await read()).settings,latest)&&!writes.length);
  await capture('restore-merge');
  await apply.click();await at('#operations-current').waitFor({state:'hidden'});await settle();
  check('合并后继续编辑，以 v2 为准带入最新执行时间与日期，仍未提交',
    await goal(0).inputValue()===finalGoal&&await goal(1).inputValue()===latest.tasks[1].goal&&
    await at('#daily-weekday-0-7').isChecked()&&await at('#schedule-time').inputValue()==='12:30'&&
    await save.isEnabled()&&!writes.length&&same((await read()).settings,latest));
  const expected={...latest,tasks:[{...latest.tasks[0],goal:finalGoal,weekdays:[1,3,5,7]},latest.tasks[1]]};
  await save.click();await dialog.waitFor({state:'hidden'});await ready(3);
  const result=await read();
  check('明确保存只提交一次，服务端 v3 精确保留两页内容并移除本页草稿',
    same(writes,[{url:path,body:expected}])&&same(result.settings,{...expected,revision:3})&&
    !(await copies()).length&&await resume.isHidden());
  await page.reload();await ready(3);
  check('再次刷新没有旧草稿，整个过程没有生成计划或启动任务，两个窗口没有异常',
    !result.plans.length&&!await drafts.count()&&writes.length===1&&prompts.every(k=>k==='beforeunload')&&
    await peer.evaluate(async()=>(await api('/api/runs')).counts.total===1)&&!errors.length);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
