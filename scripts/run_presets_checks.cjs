/* Exercise the list and its local preferences inside the disposable run-filter fixture. */
'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');

module.exports=async function checkRunPresets({page,output,check,errors,settled}){
  const at=selector=>page.locator(selector),active=()=>page.evaluate(()=>document.activeElement.id);
  const dialog=at('#run-presets-dialog'),input=at('#run-preset-name'),save=at('#run-preset-confirm');
  const open=at('#run-presets'),direct=at('#run-preset-save'),error=at('#run-presets-error');
  const action=key=>dialog.locator('[data-preset-action="'+key+'"]').first();
  const getStored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem(runPresetKey())||'[]'));
  // Saving now coordinates all writers through a per-workspace browser lock.
  // Read the result only after that same request has settled.
  const commit=async(button=save,keyboard=false)=>{
    if(keyboard)await button.press('Enter');else await button.click();
    await button.page().waitForFunction(()=>!runPresetsSession?.writing);
  };
  const wait=async()=>{
    await page.waitForFunction(()=>!controlsQueued);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  };
  const closed=async()=>{await dialog.waitFor({state:'hidden'});await wait();};
  const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
  const size=async(width,theme,scale,height=768)=>{
    await page.setViewportSize({width,height});
    await at('#appearance-select').selectOption(theme,{force:true});
    await page.evaluate(scale=>document.documentElement.style.fontSize=scale,scale);await wait();
  };
  const data=()=>page.evaluate(()=>runHistoryQuery());
  const current=await data(),search=at('#run-search'),toggle=at('#run-filters-toggle');
  const subpage=async workspace=>{
    const other=await page.context().newPage();other.setDefaultTimeout(8500);
    other.on('pageerror',e=>errors.push(e.message));
    const url=new URL(page.url());if(workspace)url.searchParams.set('workspace_id',workspace);
    await other.goto(url.toString());
    await other.waitForFunction(()=>state.view==='runs'&&!state.busy&&state.connected&&document.querySelector('#run-presets'));
    return other;
  };
  await size(1024,'light','100%');
  await page.evaluate(()=>window.scrollTo(0,0));await wait();await capture('history-top');
  check('1024px 默认窗口首屏能读完第一条任务及主要操作',await at('[data-run] .task-link').first().evaluate(link=>{
    const row=link.closest('tr').getBoundingClientRect();
    return row.bottom<=innerHeight&&row.top>0;
  }));
  await at('#run-sort-picker').click();await page.keyboard.press('ArrowDown');
  check('刷新保留正在选择的排序、候选项和焦点',await page.evaluate(async()=>{
    const previous=document.activeElement,option=pickerOpen.activeOption;
    state.fingerprint='';await refresh();
    return runFilterEditing()&&previous===document.activeElement&&pickerOpen.activeOption===option;
  }));
  await page.keyboard.press('Escape');await wait();
  await page.evaluate(()=>{state.runVisibility='archived';return refreshRunList();});await settled();
  check('没有已归档任务时说明范围，不误报搜索结果',await at('.run-list-panel .empty h3').innerText()==='还没有已归档任务');
  await at('[data-run-expand-scope="active"]').click();await settled();
  check('保留原条件切回未归档任务',JSON.stringify(await data())===JSON.stringify(current)&&await at('.run-list-panel a.task-link').count()===1);
  if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
  const applyDate=async(key)=>{await at('#run-date-'+key).press('Enter');await settled();await wait();};
  await applyDate('week');
  const week=await data();
  check('近七天保留关键词、状态和排序，界面和查询使用同一组本地日期',
    await page.evaluate(()=>{
      const local=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
      const end=new Date(),start=new Date();start.setDate(end.getDate()-6);
      const url=new URL(runsRequest(),location.origin);
      const after=Number(url.searchParams.get('created_after')),before=Number(url.searchParams.get('created_before'));
      return state.runAfter===local(start)&&state.runBefore===local(end)&&$('#run-after').value===state.runAfter&&$('#run-before').value===state.runBefore&&
        after===start.setHours(0,0,0,0)/1000&&before===end.setHours(24,0,0,0)/1000&&state.runs.length===1&&$('#run-date-week').getAttribute('aria-pressed')==='true';
    })&&week.search===current.search&&week.filter===current.filter&&week.runSort===current.runSort&&await active()==='run-date-week');
  check('跨年、闰年、月末按日历计算',await page.evaluate(()=>
    runDateRange('week',new Date(2026,0,1)).runAfter==='2025-12-26'&&
    runDateRange('yesterday',new Date(2024,2,1)).runAfter==='2024-02-29'&&
    runDateRange('month',new Date(2026,1,28)).runAfter==='2026-01-30'));
  await applyDate('yesterday');
  check('昨天范围只含一个完整日，不显示今天创建的任务',await page.evaluate(()=>state.runAfter===state.runBefore&&!state.runs.length&&state.runPage.filtered_total===0));
  await applyDate('all');
  check('不限日期只清除日期，恢复原有筛选结果',await page.evaluate(()=>!state.runAfter&&!state.runBefore&&state.runs.length===1&&state.search==='检查'));
  await applyDate('today');await at('#run-after').fill('2099-12-31');await at('#run-after').press('Tab');
  await at('#run-date-error').waitFor();await toggle.click();
  check('收起后仍能发现未应用的日期',await at('#run-fix-date').isVisible());
  await direct.click();await wait();
  check('未应用日期不能悄悄保存，自动展开并返回日期输入',await dialog.isHidden()&&await active()==='run-after'&&await at('#run-date-error').isVisible());
  await applyDate('week');await toggle.click();await wait();
  check('日期更正后解除错误，手动筛选期间未保存搜索词',!await at('#run-fix-date').count()&&!(await getStored()).length);
  await open.press('Enter');await dialog.waitFor();
  check('空列表解释存储位置与用途',await dialog.innerText().then(s=>s.includes('还没有保存')&&s.includes('此浏览器')));
  await page.keyboard.press('Escape');await closed();
  check('退出常用筛选回到原控件',await active()==='run-presets');
  const title='本周复盘 <内部> & 团队';
  await direct.press('Enter');await input.waitFor();await input.fill('  ');await commit();
  check('名称不能为空，错误与输入框关联',await error.isVisible()&&await active()==='run-preset-name'&&await input.getAttribute('aria-invalid')==='true');
  await input.fill(title);await input.evaluate(el=>el.setSelectionRange(2,6,'backward'));
  await page.evaluate(()=>renderRunHistory());await wait();
  check('后台重绘保留输入、焦点与反向选区',await input.evaluate(el=>document.activeElement===el&&el.selectionStart===2&&el.selectionEnd===6&&el.selectionDirection==='backward')&&await input.inputValue()===title);
  check('明确提示保存关键词且默认保留具体起止日期',await dialog.innerText().then(s=>s.includes('关键词')&&s.includes(week.runAfter)&&s.includes(week.runBefore))&&!await at('#run-preset-relative').isChecked());
  await at('#run-preset-relative').check();await capture('save-filter');
  await commit();await closed();
  const [first]=await getStored();
  check('只保存名称、查询与日期规则，排除任务内容、结果、游标和翻页栈',
    first.name===title&&first.relative==='week'&&first.query.search===current.search&&first.query.runSort===current.runSort&&
    !('runCursor' in first.query)&&!('runCursorStack' in first.query)&&!JSON.stringify(first).includes('阅读与操作体验')&&await active()==='run-preset-save');
  await direct.click();await input.fill(title);await commit();
  check('重名不会覆盖已有筛选',await error.innerText().then(s=>s.includes('已在使用'))&&(await getStored()).length===1);
  await input.fill('固定时间');await commit();await closed();
  check('固定日期与按使用日计算的筛选可分别保留',(await getStored())[0].relative==='');
  await at('#run-filters-clear').click();await settled();
  await at('#run-sort').selectOption('created_asc',{force:true});await settled();
  await page.reload();await settled();
  await open.click();await dialog.waitFor();
  check('筛选或排序有差异时不会误标为相同',!await dialog.locator('.run-preset-match').count());
  check('重载后保持两项，名称中的标签与特殊字符按原文显示',await action('apply').count()===1&&await dialog.locator('li').count()===2&&
    await dialog.locator('[data-preset-action=apply]').last().innerText()===title&&!await dialog.locator('内部').count());
  await dialog.locator('[data-preset-action=apply]').last().press('Enter');await closed();await settled();
  const applied=await data();
  check('应用后重新查询并回到列表首屏，恢复全部筛选条件与排序',
    JSON.stringify(applied)===JSON.stringify(week)&&await active()==='runs-heading'&&
    await page.evaluate(()=>state.runs.length===1&&!state.runFiltersOpen&&$('#runs-heading').getBoundingClientRect().top>=$('.topbar').getBoundingClientRect().bottom-1));
  const other=await subpage();
  const otherAt=selector=>other.locator(selector);
  await other.clock.setFixedTime(await other.evaluate(end=>new Date(new Date(end+'T12:00:00').getTime()+86400000).getTime(),week.runBefore));
  await otherAt('#run-presets').click();
  await otherAt('[data-preset-action=apply]').first().click();
  await other.waitForFunction(()=>!runHistoryState().pending);
  check('隔日使用固定日期时保留原范围',await other.evaluate(()=>state.runBefore)===week.runBefore);
  await otherAt('#run-presets').click();await otherAt('[data-preset-action=apply]').last().click();
  await other.waitForFunction(()=>!runHistoryState().pending);
  check('隔日使用相对日期时重新计算起止时间',await other.evaluate(()=>state.runBefore===runDateRange('week').runBefore&&state.runAfter===runDateRange('week').runAfter)&&await other.evaluate(()=>state.runBefore)!==week.runBefore);
  await otherAt('#run-presets').click();
  check('隔日只标记重新计算后仍与列表一致的筛选',await otherAt('.run-preset-match').count()===1&&await otherAt('#run-presets-dialog li').last().locator('.run-preset-match').isVisible());
  await otherAt('[data-preset-action=update]').last().click();
  check('仅更新其他条件时默认保留已有的相对日期规则',await otherAt('#run-preset-relative').isChecked());
  await commit(otherAt('#run-preset-confirm'));
  check('更新后的近七天在次日仍按使用日期计算',(await getStored()).at(-1).relative==='week');
  await other.keyboard.press('Escape');await otherAt('#run-presets-dialog').waitFor({state:'hidden'});
  await open.click();await action('delete').click();
  await otherAt('#run-presets').click();await otherAt('[data-preset-action=rename]').first().click();
  await otherAt('#run-preset-name').fill('另一页面改名');await commit(otherAt('#run-preset-confirm'));
  await commit();await error.waitFor();
  check('另一标签页更改后，旧删除操作必须重新核对',(await getStored())[0].name==='另一页面改名'&&await error.innerText().then(t=>t.includes('另一页面')));
  await action('reload').click();await other.close();
  await action('delete').click();await at('#run-presets-back').click();
  check('取消删除回到同一项，保留原值',(await getStored()).length===2&&await active()==='run-preset-delete-'+(await getStored())[0].id);
  await action('delete').click();await commit();
  check('确认删除只移除选中的本地筛选，当前列表保持原样',
    (await getStored()).length===1&&await active()==='run-preset-apply-'+first.id&&JSON.stringify(await data())===JSON.stringify(week));
  await page.keyboard.press('Escape');await closed();
  // An update compares the saved conditions with a new snapshot and never changes the query by itself.
  const long='评审任务中的检索范围'.repeat(11)+' <code> & 结尾';
  await page.evaluate(async search=>{
    Object.assign(state,{search,runVisibility:'all',runFavorites:'only',runAgent:'missing-legacy-agent',runDomain:'missing-domain@1.0.0',
      filter:'FAILED',runSort:'updated_asc',runAfter:'2026-01-01',runBefore:'2026-06-01'});
    await refreshRunList();
  },long);await settled();
  const advanced=await data();
  await open.click();await action('update').click();await wait();
  check('确认更新前可核对新旧条件和完整关键词',await dialog.innerText().then(t=>t.includes('原条件')&&t.includes('新条件')&&t.includes('检查'))&&
    await dialog.locator('details').count()===1);
  await dialog.locator('details summary').press('Enter');
  check('长条件可展开，包含完整关键词、缺失资源、范围与排序',await dialog.innerText().then(t=>t.includes(long)&&t.includes('missing-legacy-agent')&&t.includes('missing-domain')&&t.includes('含归档')&&t.includes('最早更新'))&&!await dialog.locator('code').count());
  await commit();await wait();
  check('确认更新沿用原名称与标识，保持当前条件',(await getStored())[0].id===first.id&&(await getStored())[0].name===first.name&&JSON.stringify(await data())===JSON.stringify(advanced));
  await size(1024,'dark','200%',600);
  await action('new').click();await commit();await wait();
  check('小窗口放大文字时名称错误和输入框同时可见',await dialog.evaluate(node=>{
    const area=node.querySelector('.run-presets-body').getBoundingClientRect();
    return document.activeElement.id==='run-preset-name'&&['#run-preset-name','#run-presets-error'].every(selector=>{
      const el=node.querySelector(selector),r=el.getBoundingClientRect();
      return r.top>=area.top-1&&r.bottom<=area.bottom+1&&r.height>0&&el.scrollHeight<=el.clientHeight+1;
    });
  }));
  await at('#run-presets-back').click();await size(1280,'dark','100%');
  const longName='华东项目组交付评审与执行风险跟进'.repeat(2)+' <内部>';
  await action('rename').click();await input.fill(longName);await commit(save,true);await wait();
  check('重命名保留原查询，不附带相对日期',(await getStored())[0].name===longName&&(await getStored())[0].relative===''&&(await getStored())[0].query.search===long);
  await action('new').click();await input.fill('保存失败后重试');
  await page.evaluate(()=>{
    window.beforeBlock=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key===runPresetKey())throw new DOMException('No room','QuotaExceededError');
      return beforeBlock.call(this,key,value);
    };
  });
  await commit();
  check('存储写入失败后保留输入和原有数据，允许再次提交',await error.isVisible()&&await input.inputValue()==='保存失败后重试'&&(await getStored()).length===1);
  await page.evaluate(()=>{Storage.prototype.setItem=beforeBlock;delete window.beforeBlock;});
  await input.fill('上半年失败任务');await commit();await wait();
  check('重试只新增一份记录',(await getStored()).length===2&&await dialog.locator('li').count()===2);
  for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
    await size(width,theme,scale,width===1024?600:768);
    await dialog.locator('li').last().locator('summary').focus();
    await dialog.locator('li').last().locator('summary').press('Enter');
    await wait();
    const fit=await dialog.evaluate(node=>{
      const d=node.getBoundingClientRect(),content=node.querySelector('.run-presets-body');
      const c=content.getBoundingClientRect(),foot=node.querySelector('.dialog-foot').getBoundingClientRect();
      const s=document.activeElement.getBoundingClientRect(),heading=node.querySelector('h2').getBoundingClientRect();
      const items=[node,content,...node.querySelectorAll('li,button,summary,p:not([hidden])')].filter(el=>el.clientWidth);
      return d.left>=0&&d.top>=0&&d.right<=innerWidth+1&&d.bottom<=innerHeight+1&&c.top>=heading.bottom&&c.bottom<=foot.top+1&&
        s.top>=c.top-1&&s.bottom+Math.min(70,c.height*0.4)<=c.bottom+1&&c.height>=120&&items.every(el=>el.scrollWidth<=el.clientWidth+1&&
        (!el.matches('button,summary')||el.offsetHeight>=44))&&
        parseFloat(getComputedStyle(content.querySelector('li button')).fontSize)>=parseFloat(getComputedStyle(document.documentElement).fontSize);
    });
    check([width,theme,scale].join(' / ')+' 长名称、条件详情和键盘操作可读，无横向溢出',fit);
    if(width===1024&&theme==='dark'&&scale==='200%')await capture('saved-large');
    await dialog.locator('li').last().locator('summary').press('Enter');
  }
  await size(1280,'dark','100%',850);
  await page.evaluate(()=>{$('.run-presets-body').scrollTop=0;});await capture('saved-list');
  await page.keyboard.press('Escape');await closed();await page.evaluate(()=>clearRunFilters());await settled();
  await open.click();await action('apply').press('Enter');await closed();await settled();
  check('应用复杂筛选完整保留归档、收藏、缺失资源、关键词、日期和排序',
    JSON.stringify(await data())===JSON.stringify(advanced)&&await at('[data-run-clear]').count()===8&&!await at('.run-list-panel code').count());
  await open.click();await action('rename').click();await input.fill('离开页面不应保存');
  const listBefore=await getStored();
  await page.evaluate(()=>navigate('workbench'));await closed();
  await page.waitForFunction(()=>state.view==='workbench'&&!state.busy);
  await page.goBack();await settled();
  check('跳转离开编辑时关闭窗口，返回不写入未确认名称',JSON.stringify(await getStored())===JSON.stringify(listBefore)&&await dialog.isHidden());
  const secondId=await page.evaluate(async()=>(await api('/api/workspaces',{name:'常用筛选隔离验证',business:'测试',scenario:'跨空间',description:'仅用于临时服务',revision:0})).id);
  const second=await subpage(secondId);
  await second.locator('#run-presets').click();
  check('同一账号的另一个真实空间看不到保存的条件',await second.evaluate(id=>state.workspaceId===id&&readRunPresets(runPresetKey()).length===0,secondId)&&
    await second.locator('#run-presets-content').innerText().then(t=>t.includes('还没有保存')&&!t.includes(longName)));
  await second.close();
  check('同空间不同身份各自使用不同存储键',await page.evaluate(()=>{
    const {principal,tenant}=state.meta,key=runPresetKey();
    try{
      state.meta.principal='other-reviewer';const userKey=runPresetKey();
      state.meta.principal=principal;state.meta.tenant='other-tenant';const tenantKey=runPresetKey();
      return key!==userKey&&userKey!==tenantKey&&key!==tenantKey&&!localStorage.getItem(userKey)&&!localStorage.getItem(tenantKey);
    }finally{Object.assign(state.meta,{principal,tenant});}
  }));
  await page.evaluate(()=>{
    const key=runPresetKey();
    window.presetListBackup=localStorage.getItem(key);
    const records=JSON.parse(presetListBackup);
    records[0].query.selected='arbitrary-id';localStorage.setItem(key,JSON.stringify(records));
  });
  await open.click();await error.waitFor();
  check('意外的持久化字段被拒绝，保留未识别数据，不应用也不允许覆盖',await error.innerText().then(t=>t.includes('无法识别'))&&
    !await at('[data-preset-action=apply]').count()&&!await save.count()&&await page.evaluate(()=>!state.selected&&localStorage.getItem(runPresetKey()).includes('arbitrary-id')));
  const raw=await page.evaluate(()=>localStorage.getItem(runPresetKey()));
  const [backup]=await Promise.all([page.waitForEvent('download'),action('backup').click()]);
  check('可先下载原始副本，保留所有未识别内容',await fs.readFile(await backup.path(),'utf8')===raw);
  await action('reset').click();
  check('确认重置前默认聚焦取消',await active()==='run-presets-back');
  await at('#run-presets-back').press('Enter');
  check('取消后原数据保持不变',await page.evaluate(()=>localStorage.getItem(runPresetKey()))===raw);
  await action('reset').click();
  await page.evaluate(()=>localStorage.setItem(runPresetKey(),presetListBackup));
  await commit(action('confirm-reset'));
  check('等待确认期间已恢复的数据不会被重置',await dialog.locator('li').count()===2&&await dialog.innerText().then(t=>t.includes('未执行重置')));
  await page.keyboard.press('Escape');await closed();
  await page.evaluate(()=>{
    localStorage.setItem(runPresetKey(),'{broken');
    localStorage.setItem(runPresetKey()+'-other','untouched');
  });
  await direct.click();await action('reset').click();await commit(action('confirm-reset'));
  check('明确重置仅移除当前范围的损坏数据',await page.evaluate(()=>localStorage.getItem(runPresetKey())===null&&localStorage.getItem(runPresetKey()+'-other')==='untouched'));
  await action('new').click();await at('#run-presets-back').click();
  check('从保存入口恢复后可取消并返回常用筛选',await dialog.isVisible()&&await action('new').isVisible());
  await page.keyboard.press('Escape');await closed();
  await page.evaluate(()=>{
    localStorage.removeItem(runPresetKey()+'-other');
    localStorage.setItem(runPresetKey(),presetListBackup);delete window.presetListBackup;
    window.originalGetItem=Storage.prototype.getItem;
    Storage.prototype.getItem=function(key){
      if(key===runPresetKey())throw new DOMException('blocked','SecurityError');
      return originalGetItem.call(this,key);
    };
  });
  await open.click();await error.waitFor();
  check('读取权限受限时仅提供重试，无法下载或清除本地条件',!await action('reset').count()&&!await action('backup').count()&&await error.innerText().then(t=>t.includes('权限')));
  await page.evaluate(()=>{Storage.prototype.getItem=originalGetItem;delete window.originalGetItem;});
  await action('reload').click();await wait();
  check('存储恢复可直接重读',await dialog.locator('li').count()===2&&!await error.isVisible());
  await page.keyboard.press('Escape');await closed();await page.evaluate(()=>clearRunFilters());await settled();
  await size(1024,'light','100%');
};
