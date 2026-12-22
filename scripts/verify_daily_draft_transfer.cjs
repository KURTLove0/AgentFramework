/* Move a real tab-local draft between independent Chrome contexts. */
'use strict';
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-transfer',async({page,at,check,settle,sizes,geometry,gate,fs})=>{
  const output=path.dirname(gate),schedule='/api/workspace-schedule';
  const base=await page.evaluate(async url=>{
    const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
    const agent=await api('/api/agents',{name:'仓库交接审核员',description:'核对到货单与签收人',runtime:'mock',
      model:'',options:{},prompt:'复核交接材料。',skills:[],mcp_servers:[],definition,revision:0});
    const settings=await api(url,{revision:0,daily_time:'08:10',timezone:'UTC',enabled:false,auto_start:false,
      tasks:[{agent_id:agent.id,agent_revision:agent.revision,grant:false,consent:false,mcp_consent:false,
        weekdays:[1,3,5],date_overrides:{'2036-06-11':false},change_id:'delivery009',goal:'核对早班到货记录'}]});
    navigate('daily');
    return settings;
  },schedule);
  const ready=(p,revision)=>p.waitForFunction(v=>state.connected&&!state.busy&&state.view==='daily'&&
    state.dailyOperations?.settings.revision===v&&!state.operationSettingsFeedback?.refreshing,revision);
  await ready(page,1);
  const selected='WMS-7814',omitted='PRIVATE-5029',last='末段确认交接单号和夜班负责人。';
  const text=selected+' 北仓交接 📋\n<img id=daily-transfer-markup> & 纸质回执  两份\n'+
    '逐项核对运单、签收人和交接日期，缺失记录单独列出。\n'.repeat(36)+'编号 '+ 'AB1234'.repeat(38)+'\n'+last;
  const writes=[],leaks=[],errors=[];
  const observe=p=>p.on('request',req=>{
    const url=new URL(req.url());
    if(!url.pathname.startsWith('/api/'))return;
    const body=req.postData()||'';
    if(url.href.includes(selected)||(url.href+body).includes(omitted)||body.includes(selected)&&url.pathname!==schedule)
      leaks.push(url.pathname);
    if(req.method()!=='GET')writes.push({method:req.method(),url:url.pathname,body});
  });
  observe(page);
  const stored=p=>p.evaluate(()=>Object.entries(sessionStorage).filter(([key])=>key.startsWith('daily-draft:v1:'))
    .map(([,value])=>JSON.parse(value)).sort((a,b)=>b.at-a.at));
  const read=p=>p.evaluate(async url=>({overview:await api(url),runs:(await api('/api/runs')).counts.total}),schedule);
  const controls=p=>{
    const field=id=>p.locator('#daily-transfer-'+id);
    const rows=field('list').locator('[data-transfer-row]');
    const open=async()=>{
      await p.locator('#daily-draft-transfer').press('Enter');
      await field('dialog').waitFor();
    };
    return {open,rows,dialog:field('dialog'),preview:field('preview'),all:field('all'),submit:field('submit'),
      file:field('file'),done:field('done'),close:field('close'),error:field('error'),status:field('status'),
      boxes:rows.locator('input[data-transfer-select]'),checked:rows.locator('input[data-transfer-select]:checked'),
      show:i=>rows.nth(i).locator('button[data-transfer-preview]').press('Enter')};
  };
  const inspect=async(p,name)=>{
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const size=await p.locator('#daily-transfer-dialog').evaluate(dialog=>{
      const preview=dialog.querySelector('#daily-transfer-preview');
      const visible=el=>{
        const r=el.getBoundingClientRect();
        return [r.top+3,r.bottom-3].every(y=>el.contains(document.elementFromPoint(r.left+r.width/2,y)));
      };
      const actions=[...dialog.querySelectorAll('.dialog-head button,#daily-transfer-tools button,.dialog-foot button')]
        .filter(el=>el.checkVisibility());
      const boxes=[dialog,preview,...dialog.querySelectorAll('.dialog-foot,#daily-transfer-tools,#daily-transfer-list,[data-transfer-row]')];
      return {width:innerWidth,height:innerHeight,font:parseFloat(getComputedStyle(document.documentElement).fontSize),
        readingHeight:preview.clientHeight,actions:actions.map(el=>el.id),visible:actions.every(visible),
        overflow:Math.max(...boxes.filter(el=>el.checkVisibility()).map(el=>el.scrollWidth-el.clientWidth))};
    });
    geometry.push({name,...size});
    await p.screenshot({path:path.join(output,name+'.png')});
    check(name+' 短窗口的操作区可见，列表与预览无横向溢出',size.width===1024&&size.height===600&&
      size.font===32&&size.readingHeight>=96&&size.actions.includes('daily-transfer-close')&&
      size.actions.some(id=>['daily-transfer-submit','daily-transfer-done'].includes(id))&&size.visible&&size.overflow<=1);
  };
  const create=async(value,permissions)=>{
    await at('#daily-settings').click();
    await at('#daily-goal-0').fill(value);
    if(permissions){
      await at('#daily-weekday-0-6').check();
      await at('[data-task-field=grant]').check();
      await at('#daily-schedule-options > summary').click();
      await at('#schedule-enabled').check();
      await at('#schedule-autostart').check();
    }
    await at('#daily-draft-keep').click();
    await at('#operations-dialog').waitFor({state:'hidden'});await settle();
  };
  await sizes(1440,'light','100%',900);
  await create(omitted+' 南仓签收单不随备份转移',false);
  await create(text,true);
  const original=await stored(page),chosen=original.find(item=>item.record.draft.tasks[0].goal===text);
  check('本页已有两份独立草稿，长目标中的授权及定时启动尚未生效',
    original.length===2&&chosen?.record.draft.tasks[0].grant&&chosen.record.draft.enabled&&
    chosen.record.draft.auto_start&&!writes.length&&same((await read(page)).overview.settings,base));
  await sizes(1024,'dark','200%',600);
  const source=controls(page);
  await source.open();await source.boxes.nth(1).waitFor();
  check('下载前默认不选择任何草稿',await source.boxes.count()===2&&!await source.checked.count()&&await source.submit.isDisabled());
  await source.all.press('Enter');
  check('键盘全选两份可下载的草稿',await source.checked.count()===2);
  await source.show(0);await source.preview.waitFor();
  const index=(await source.preview.textContent()).includes(selected)?0:1;
  await source.boxes.nth(1-index).press('Space');
  await source.show(index);
  check('只勾选交接单，预览完整保留换行、长编号和 HTML 字面文本',
    await source.checked.count()===1&&await source.boxes.nth(index).isChecked()&&
    (await source.preview.textContent()).includes(text)&&!await at('#daily-transfer-markup').count());
  await inspect(page,'export-preview-1024x600-dark-200');
  const reading=()=>page.evaluate(()=>document.querySelector('#daily-transfer-preview').contains(document.activeElement)&&
    document.activeElement.scrollHeight>document.activeElement.clientHeight);
  for(let i=0;i<12&&!await reading();i++)await page.keyboard.press('Tab');
  check('键盘能进入可滚动的长目标预览',await reading());
  await page.keyboard.press('End');
  await page.waitForFunction(()=>{
    const el=document.activeElement;
    return el.scrollTop>0&&el.scrollHeight-el.clientHeight-el.scrollTop<=1;
  });
  check('滚到文末后仍可读到最后一段，长编号未横向裁切',await source.preview.evaluate((el,last)=>{
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    for(let node;node=walker.nextNode();){
      const offset=node.data.lastIndexOf(last);
      if(offset<0)continue;
      const range=document.createRange();
      range.setStart(node,offset);range.setEnd(node,offset+last.length);
      const r=range.getBoundingClientRect(),body=document.activeElement,box=body.getBoundingClientRect();
      return body.contains(node)&&body.scrollWidth<=body.clientWidth+1&&r.top>=box.top-1&&r.bottom<=box.bottom+1;
    }
    return false;
  },last));
  await inspect(page,'export-end-1024x600-dark-200');
  const [download]=await Promise.all([page.waitForEvent('download'),source.submit.press('Enter')]);
  const file=path.join(output,'daily-plan-drafts.json');
  await download.saveAs(file);
  const bytes=await fs.readFile(file,'utf8'),packet=JSON.parse(bytes);
  check('真实下载仅包含选中的计划副本、所属空间和版本，原标签页两份副本保持不变',
    download.suggestedFilename().endsWith('.json')&&packet.format==='agent-framework/daily-drafts'&&
    packet.version===1&&packet.origin===chosen.origin&&packet.created_at>0&&packet.items.length===1&&
    packet.items[0].updated_at===chosen.at&&packet.items[0].record.draft.tasks[0].goal===text&&
    !bytes.includes(omitted)&&!bytes.includes(chosen.key)&&!bytes.includes(chosen.stamp)&&
    await source.dialog.isVisible()&&same(await stored(page),original)&&!writes.length);
  await page.keyboard.press('Escape');await source.dialog.waitFor({state:'hidden'});

  const context=await page.context().browser().newContext({viewport:{width:1024,height:600},reducedMotion:'reduce'});
  const peer=await context.newPage();
  peer.setDefaultTimeout(10000);peer.on('pageerror',error=>errors.push(error.message));observe(peer);
  try{
    await peer.goto(page.url());await ready(peer,1);
    const find=selector=>peer.locator(selector),target=controls(peer);
    const resume=find('#daily-drafts [data-daily-draft-kind=templates] [data-daily-resume]');
    const editor=find('#operations-dialog'),goal=find('#daily-goal-0');
    await find('#appearance-select').selectOption('dark',{force:true});
    await peer.evaluate(()=>{document.documentElement.style.fontSize='200%';});
    check('新浏览器上下文打开同一空间，没有原标签页草稿',!(await stored(peer)).length&&!await resume.count()&&
      same((await read(peer)).overview.settings,base));
    await target.open();await target.file.setInputFiles(file);
    await target.checked.waitFor();await target.show(0);
    check('核对文件时默认选中唯一可恢复项，完整显示原文，尚未写入本页或服务端',
      await target.rows.count()===1&&await target.submit.isEnabled()&&(await target.preview.textContent()).includes(text)&&
      !await find('#daily-transfer-markup').count()&&!await target.error.isVisible()&&!(await stored(peer)).length&&!writes.length);
    await inspect(peer,'import-preview-1024x600-dark-200');
    await target.submit.press('Enter');await target.done.waitFor();
    const restored=await stored(peer);
    check('确认恢复只在新标签页创建独立副本，未打开编辑器、生成计划或启动任务',
      restored.length===1&&restored[0].key!==chosen.key&&restored[0].record.draft.tasks[0].goal===text&&
      !JSON.stringify(restored).includes(omitted)&&await editor.isHidden()&&!writes.length);
    await inspect(peer,'import-done-1024x600-dark-200');
    await target.done.press('Enter');await target.dialog.waitFor({state:'hidden'});await resume.waitFor();
    await target.open();await target.file.setInputFiles(file);
    await target.rows.locator('input[data-transfer-select]:disabled').waitFor();
    check('再次选择同一文件时跳过重复项，恢复入口禁用，原副本未被重写',
      await target.rows.count()===1&&!await target.checked.count()&&await target.submit.isDisabled()&&
      !!(await target.status.innerText()).trim()&&same(await stored(peer),restored)&&!writes.length);
    await inspect(peer,'import-duplicate-1024x600-dark-200');
    await target.close.press('Enter');await target.dialog.waitFor({state:'hidden'});
    await peer.reload();await ready(peer,1);await resume.waitFor();
    await resume.press('Enter');await goal.waitFor();
    check('刷新后手动继续恢复目标和星期，文件里的授权、定时派发和自动启动没有生效',
      await goal.inputValue()===text&&await find('#daily-weekday-0-6').isChecked()&&
      !await find('[data-task-field=grant]').isChecked()&&!await find('#schedule-enabled').isChecked()&&
      !await find('#schedule-autostart').isChecked()&&!await find('#daily-transfer-markup').count()&&
      !writes.length&&!leaks.length&&same((await read(peer)).overview.settings,base));
    const expected={...base,tasks:[{...base.tasks[0],goal:text,weekdays:[1,3,5,6]}]};
    await find('#operations-form [type=submit]').press('Enter');
    await editor.waitFor({state:'hidden'});await ready(peer,2);
    const {overview,runs}=await read(peer);
    check('明确保存仅一次提交已核对的设置，移除目标页副本，原页草稿和现有任务保持不变',
      writes.length===1&&writes[0].method==='POST'&&writes[0].url===schedule&&same(JSON.parse(writes[0].body),expected)&&
      same(overview.settings,{...expected,revision:2})&&!overview.plans.length&&runs===1&&
      !(await stored(peer)).length&&!await resume.count()&&same(await stored(page),original)&&!leaks.length&&!errors.length);
  }catch(error){
    await peer.screenshot({path:path.join(output,'import-failure.png')}).catch(()=>{});
    throw error;
  }finally{await context.close();}
}).catch(error=>{console.error(error);process.exitCode=1;});
