/* Fault injection stays inside a fresh Chrome context. The second tab uses
 * the same origin and account, but does not inherit the first tab's mocks. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('preset-transfer-faults',async({page,at,first,check,settle,capture,sizes})=>{
  const other=await page.evaluate(async()=>{
    const target=await api('/api/workspaces',{name:'独立筛选空间',business:'测试',scenario:'筛选',description:'',revision:0});
    navigate('runs');
    return target.id;
  });
  await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='runs'&&!state.selected);
  await sizes(1280,'light','100%',800);
  const liveSearch='交付计划';
  await at('#run-search').fill(liveSearch);
  await page.waitForFunction(search=>state.search===search&&!state.busy&&
    state.runHistory?.dataPath===runsRequest()&&!state.runHistory.pending,liveSearch);
  const {scope,key,query}=await page.evaluate(()=>({
    scope:{tenant:state.meta.tenant,workspace:state.workspaceId,principal:state.meta.principal},
    key:runPresetKey(),query:runPresetQuery()
  }));
  assert.equal(Object.keys(query).length,9);
  const peer=await page.context().newPage();
  await peer.goto(page.url());
  await peer.waitForFunction(key=>state.connected&&!state.busy&&runPresetKey()===key,key);
  await page.bringToFront();
  const foreignKey='agent-run-presets:v1:'+JSON.stringify([scope.tenant,other,scope.principal]);
  const marker='PRIVATE-FILTER-785',markup='<img id=preset-risk src=x>';
  const preset=(name,search=marker)=>({name,query:{...query,search},relative:''});
  const original={id:'local-one',...preset('交付复核','保留已有条件')};
  const foreign={id:'other-one',...preset('其他空间筛选','保持原空间的设置')};
  const incoming=preset('核对签收 '+markup),replacement=preset(original.name,'导入文件中的条件');
  const backup=(...items)=>({...scope,format:'agent-framework/run-presets',version:1,
    created_at:Date.now(),items});
  const valid=backup(incoming),conflicting=backup(incoming,replacement);
  const restoreRaw=async(name,value)=>peer.evaluate(({name,value})=>localStorage.setItem(name,value),{name,value});
  const raw=(name=key)=>peer.evaluate(name=>localStorage.getItem(name),name);
  const task=()=>peer.evaluate(async id=>{
    const d=await api('/api/tasks/'+id);
    return {archive:d.archive,task_name:d.task_name,run:d.run,revision:d.conversation.revision,
      turns:d.conversation.turns.map(t=>[t.run_id,t.number,t.status,t.content,t.reply,t.event_seq,t.checkpoint_version])};
  },first);
  const initial=JSON.stringify([original]),untouched=JSON.stringify([foreign]);
  await restoreRaw(key,initial);await restoreRaw(foreignKey,untouched);
  const taskBefore=await task();
  const view=()=>page.evaluate(()=>({url:location.href,query:runHistoryQuery(),
    text:document.querySelector('#run-search').value,workspace:state.workspaceId,selected:state.selected,
    rows:Array.from(document.querySelectorAll('[data-run]'),e=>e.dataset.run)}));
  const before=await view(),writes=[],downloads=[],leaks=[];
  page.context().on('request',r=>{
    if(!['GET','HEAD'].includes(r.method()))writes.push(new URL(r.url()).pathname);
    if(r.url().includes(marker)||r.postData()?.includes(marker))leaks.push('request');
  });
  page.on('console',m=>{if(m.text().includes(marker))leaks.push('console');});
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  const dialog=at('#run-presets-dialog'),error=at('#run-presets-error'),entry=at('#run-presets');
  const field=id=>at('#preset-'+id),file=field('file'),confirm=field('confirm'),undo=field('undo');
  const list=dialog.locator('li[data-preset-index]');
  const row=i=>dialog.locator('li[data-preset-index="'+i+'"]');
  const choice=i=>row(i).locator('select[data-no-picker]');
  const checked=i=>row(i).locator('input[type=checkbox]').isChecked();
  const blocked=async button=>!await button.isVisible()||await button.isDisabled();
  const safe=async()=>!writes.length&&!leaks.length&&
    !await dialog.locator('#preset-risk').count()&&await raw(foreignKey)===untouched&&same(await view(),before);
  const restore=async()=>{
    await field('restore').click();await field('choose').waitFor();await settle();
  };
  const back=async()=>{
    await field('return').click();await field('restore').waitFor();await settle();
  };
  const upload=async(data,name='run-presets.json')=>{
    const buffer=Buffer.isBuffer(data)?data:Buffer.from(typeof data==='string'?data:JSON.stringify(data));
    await file.setInputFiles({name,mimeType:'application/json',buffer});
  };
  const load=async data=>{
    await upload(data);
    await row(data.items.length-1).waitFor();await settle();
    assert.equal(await list.count(),data.items.length);
  };
  const failure=async()=>{
    await error.waitFor();await settle();
    assert((await error.innerText()).trim(),'未显示失败原因');
  };
  const refuse=async method=>page.evaluate(({method,key})=>{
    const original=Storage.prototype[method];
    Storage.prototype[method]=function(k,...args){
      if(this===localStorage&&k===key){
        throw new DOMException('fixture storage refused',method==='getItem'?'SecurityError':'QuotaExceededError');
      }
      return original.call(this,k,...args);
    };
    window.restorePresetStorage=()=>{
      Storage.prototype[method]=original;
      delete window.restorePresetStorage;
    };
  },{method,key});
  const recover=()=>page.evaluate(()=>window.restorePresetStorage());

  await entry.click();await dialog.waitFor();
  const badQuery=change=>backup(incoming,{...replacement,query:{...replacement.query,...change}});
  const excessive=backup(...Array.from({length:201},(_,i)=>preset('筛选 '+i)));
  const brokenUTF8=Buffer.from(JSON.stringify(valid));
  brokenUTF8[brokenUTF8.indexOf(marker)]=0xff;
  const rejected=[
    ['不完整 JSON','{"items":['],
    ['无效 UTF-8 字节',brokenUTF8],
    ['其他文件类型',{...valid,format:'agent-framework/message-drafts'}],
    ['未知备份版本',{...valid,version:2}],
    ['其他租户',{...valid,tenant:'other-tenant'}],
    ['其他账号',{...valid,principal:'other-user'}],
    ['另一个真实工作空间',{...valid,workspace:other}],
    ['空条目列表',backup()],
    ['201 条筛选',excessive],
    ['多出一字节的 1 MiB 文件',JSON.stringify(valid)+' '.repeat(1024*1024+1-Buffer.byteLength(JSON.stringify(valid)))],
    ['空白名称',backup(incoming,preset('   '))],
    ['超长名称',backup(incoming,preset('筛'.repeat(49)))],
    ['重复名称',backup(incoming,{...incoming,query:query})],
    ['外部记录编号',backup({...incoming,id:'local-one'})],
    ['不存在的相对日期',backup(incoming,{...replacement,relative:'never'})],
    ['禁止的任务编号字段',badQuery({selected:first})],
    ['分页游标',badQuery({runCursor:'opaque'})],
    ['未知任务状态',badQuery({filter:'UNKNOWN'})],
    ['未知排序值',badQuery({runSort:'constructor'})],
    ['不合法归档条件',badQuery({runVisibility:'*'})],
    ['错误收藏条件类型',badQuery({runFavorites:true})],
    ['不存在的日期',badQuery({runAfter:'2025-02-29'})],
    ['日期范围倒置',badQuery({runAfter:'2026-01-10',runBefore:'2026-01-09'})],
    ['搜索词含换行',badQuery({search:'两行\n条件'})],
    ['搜索词超出 200 字',badQuery({search:'搜'.repeat(201)})]
  ];
  for(const [label,data] of rejected){
    await restore();
    assert(!await error.isVisible());
    await upload(data);
    await failure().catch(e=>{throw Error('文件校验未拦截'+label,{cause:e});});
    check('拒绝'+label+'，没有部分恢复或改变当前筛选',
      await blocked(confirm)&&await raw()===initial&&await safe()&&!downloads.length);
    if(label==='另一个真实工作空间')await capture('preset-foreign-workspace');
    await back();
  }

  await restore();await load(valid);
  check('有效文件预览按纯文字处理标签，未确认前不写入',
    await checked(0)&&(await row(0).innerText()).includes(markup)&&await raw()===initial&&await safe());
  await upload('{bad');await failure();
  check('重选损坏文件后清除上一份文件的选择，不会误恢复旧内容',
    !await list.count()&&await blocked(confirm)&&await raw()===initial);
  await back();

  // Return the bytes only after the original panel has been closed. A late
  // completion must not replace a newer preview or move its keyboard focus.
  await restore();
  await page.evaluate(()=>{
    const read=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=async function(){
      if(this.name!=='delayed.json')return read.call(this);
      File.prototype.arrayBuffer=read;
      const bytes=await read.call(this);
      return new Promise(resolve=>{window.releasePresetFile=()=>{
        delete window.releasePresetFile;resolve(bytes);
      };});
    };
  });
  const delayed=preset('不得覆盖当前选择','旧文件内容');
  await upload(backup(delayed),'delayed.json');
  await page.waitForFunction(()=>!!window.releasePresetFile);
  await page.keyboard.press('Escape');await field('restore').waitFor();
  await restore();await load(valid);
  await confirm.focus();
  await page.evaluate(()=>window.releasePresetFile());await settle();
  check('读取期间按 Esc 返回，再打开后迟到的旧结果不替换新预览或焦点',
    (await row(0).innerText()).includes(incoming.name)&&!((await dialog.textContent()).includes(delayed.name))&&
    await checked(0)&&await confirm.evaluate(el=>el===document.activeElement)&&await safe());

  for(const method of ['setItem','getItem']){
    await refuse(method);
    try{
      await confirm.click();await failure();
      check(method==='setItem'?'本地写入配额不足时未报告恢复成功，保留原始筛选':
        '确认前读取权限被撤销时阻止覆盖，未将读取失败当作空列表',
        await raw()===initial&&!await undo.isVisible()&&await safe());
      if(method==='setItem')await capture('preset-storage-refused');
    }finally{await recover();}
    await back();
    if(method==='setItem'){await restore();await load(valid);}
  }

  await restore();await load(conflicting);
  assert.equal(await choice(1).inputValue(),'skip');
  await choice(1).selectOption('replace');
  const deferLock=()=>page.evaluate(()=>{
    const locks=navigator.locks,native=locks.request;
    locks.request=function(key,opts,write){
      if(key!==runPresetKey())return native.call(this,key,opts,write);
      locks.request=native;
      return new Promise(resolve=>{
        window.finishPresetLock=lock=>{delete window.finishPresetLock;resolve(write(lock));};
      });
    };
  });
  await deferLock();await confirm.click();
  await page.waitForFunction(()=>typeof window.finishPresetLock==='function');
  check('等待写入锁时冻结选择、同名处理方式和确认入口，不能改动已核对的替换选项',
    await choice(1).isDisabled()&&await field('choice-0').isDisabled()&&await confirm.isDisabled()&&
    await raw()===initial&&await safe());
  await page.evaluate(()=>window.finishPresetLock(null));await failure();
  check('未取得锁时保留原选择并重新开放控件，原始数据未变',
    await choice(1).isEnabled()&&await choice(1).inputValue()==='replace'&&await confirm.isEnabled()&&await raw()===initial);
  await choice(1).selectOption('skip');
  await peer.evaluate(key=>{
    void navigator.locks.request(key,()=>new Promise(resolve=>{window.unlockPresets=resolve;}));
  },key);
  await peer.waitForFunction(()=>typeof window.unlockPresets==='function');
  try{
    await confirm.click();await failure();
    check('同一来源的另一标签页持锁时不抢写，保留本机的选择仍然有效',
      (await error.innerText()).includes('其他页面')&&await choice(1).inputValue()==='skip'&&await raw()===initial);
  }finally{await peer.evaluate(()=>{window.unlockPresets();delete window.unlockPresets;});}
  await confirm.click();await undo.waitFor();
  check('锁释放后明确重试时只新增一项，同名筛选确实按最新选择保留本机条件',
    same(JSON.parse(await raw()).find(row=>row.id===original.id),original)&&await safe());
  await undo.click();await field('restore').waitFor();
  await restore();await load(conflicting);await choice(1).selectOption('replace');
  const newer=JSON.stringify([{...original,query:{...query,search:'另一页刚保存的条件'}}]);
  await restoreRaw(key,newer);
  await confirm.click();await failure();await field('recheck').waitFor();
  check('另一页在预览后修改了同名条件，保留新版本，新增项也没有部分写入',
    await raw()===newer&&!await undo.isVisible()&&await safe());
  await capture('preset-review-conflict');
  await field('recheck').click();await choice(1).waitFor();await settle();
  check('按最新数据重新核对，不沿用发生冲突前的覆盖授权',
    await choice(1).inputValue()==='skip'&&await checked(0)&&await raw()===newer);
  await choice(1).selectOption('replace');
  await confirm.press('Enter');await undo.waitFor();await settle();
  const imported=JSON.parse(await raw());
  const replaced=imported.find(v=>v.name===original.name);
  check('重新选择替换后才写入完整两条，使用本地编号，不自动应用筛选',
    imported.length===2&&new Set(imported.map(v=>v.id)).size===2&&replaced?.id===original.id&&
    same(replaced.query,replacement.query)&&same(imported.find(v=>v.name===incoming.name)?.query,incoming.query)&&
    await safe());
  const updated=JSON.stringify(imported.map(item=>item.name===incoming.name?
    {...item,query:{...item.query,search:'恢复后另一页再次编辑'}}:item));
  await restoreRaw(key,updated);
  await undo.click();await failure();
  check('撤销前另一页又编辑了已导入项，撤销不覆盖或删除新内容',
    await raw()===updated&&await safe());
  await capture('preset-undo-conflict');
  await field('done').click();await field('backup').waitFor();

  await field('backup').click();await field('all').waitFor();
  await field('all').click();await settle();
  assert(await checked(0)&&await checked(1));
  await page.evaluate(()=>{
    const native=HTMLAnchorElement.prototype.click;
    window.restorePresetDownload=()=>{HTMLAnchorElement.prototype.click=native;delete window.restorePresetDownload;};
    HTMLAnchorElement.prototype.click=function(){
      if(this.download&&this.href.startsWith('blob:')){
        window.blockedPresetDownload=true;
        throw new DOMException('fixture download denied','NotAllowedError');
      }
      return native.call(this);
    };
  });
  try{
    await confirm.click();await failure();
    check('浏览器拒绝下载时显示错误，保留勾选和重试入口，不会自动下载',
      await page.evaluate(()=>window.blockedPresetDownload)&&!downloads.length&&await confirm.isEnabled()&&
      await checked(0)&&await checked(1)&&await raw()===updated&&await safe());
    await capture('preset-download-denied');
  }finally{await page.evaluate(()=>window.restorePresetDownload());}
  const [fileDownload]=await Promise.all([page.waitForEvent('download'),confirm.press('Enter')]);
  assert.equal(await fileDownload.failure(),null);
  check('明确重试仅触发一次下载，常用筛选及其他工作空间保持原样',
    downloads.length===1&&await raw()===updated&&await safe());
  check('导入导出全程没有写入服务或改变任务、当前列表及搜索内容',
    same(await task(),taskBefore)&&same(await view(),before)&&await safe());
  await back();await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  await restoreRaw(key,'not-json');await entry.click();
  await at('[data-preset-action=reset]').click();
  await deferLock();await at('[data-preset-action=confirm-reset]').click();
  await page.evaluate(()=>{
    document.getElementById('run-presets-dialog').close();
    window.finishPresetLock({});
  });
  await settle();
  check('原生窗口关闭后才取得锁时，取消执行已失效的重置请求',await raw()==='not-json'&&await safe());
  await restoreRaw(key,updated);
  await peer.close();
});
