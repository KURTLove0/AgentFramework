/* Exchange a real download between two isolated browser profiles. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('preset-transfer',async({page,first,at,check,settle,sizes,capture,active,fs,geometry})=>{
 const ready=p=>p.waitForFunction(()=>state.connected&&!state.busy&&state.view==='runs'&&!state.selected&&
  !runHistoryState().pending&&runHistoryState().dataPath===runsRequest()&&document.querySelector('#run-presets'));
 const read=p=>p.evaluate(()=>readRunPresets(runPresetKey()));
 const raw=p=>p.evaluate(()=>localStorage.getItem(runPresetKey()));
 const store=(p,list)=>p.evaluate(list=>localStorage.setItem(runPresetKey(),JSON.stringify(list)),list);
 const ctrl=id=>at('#preset-'+id),row=i=>at('[data-preset-index="'+i+'"]'),tick=i=>row(i).locator('input[type=checkbox]');
 const current=()=>page.evaluate(()=>runHistoryQuery());
 const entry=at('#run-presets'),dialog=at('#run-presets-dialog');
 const layout=async(width,height,theme,scale)=>{
  await sizes(width,theme,scale,height);
  const info=await dialog.evaluate(d=>{
   const body=d.querySelector('.run-presets-body'),area=body.getBoundingClientRect();
   const inside=el=>{
    const r=el.getBoundingClientRect();
    return r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;
   };
   const fixed=[d,body,...d.querySelectorAll('.dialog-head,.dialog-foot,.dialog-foot button')];
   const elements=[...fixed,...d.querySelectorAll('li,select,button,label,summary,p')].filter(el=>el.getClientRects().length);
   return {outside:fixed.some(element=>!inside(element)),overflow:elements.some(e=>e.scrollWidth>e.clientWidth+2),
    bodyHeight:body.clientHeight,obscured:area.bottom>d.querySelector('.dialog-foot').getBoundingClientRect().top+1};
  });
  geometry.push({width,height,theme,scale,...info});
  await capture('restore-'+width);
  check('文件预览、原条件与固定操作区可用 '+width+' × '+height+' '+theme+' '+scale,
   !info.outside&&!info.obscured&&!info.overflow&&info.bodyHeight>145);
 };
 await page.evaluate(()=>navigate('runs'));await ready(page);
 check('运行状态菜单只提供能保存且目录能识别的筛选项',await page.evaluate(()=>
  [...document.querySelector('#status-filter').options].every(o=>validPresetQuery({...runPresetQuery(),filter:o.value}))&&
  !document.querySelector('#status-filter option[value=AUTHORIZED]')));
 const ctx=await page.context().browser().newContext({viewport:{width:1280,height:800},reducedMotion:'reduce'});
 const errors=[];
 let bytes,original,source,scope,sourceText;
 const marker='华南仓待处理',primary='本周交付',conflict='异常处理',third='查看本月签收';
 try{
  const p=await ctx.newPage();p.setDefaultTimeout(10000);p.on('pageerror',err=>errors.push(err.message));
  await p.goto(page.url());await ready(p);
  const control=id=>p.locator('#'+id);
  const {base,tenant,workspace,principal}=await p.evaluate(()=>({base:runPresetQuery(),tenant:state.meta.tenant,workspace:state.workspaceId,principal:state.meta.principal}));
  scope={tenant,workspace,principal};
  const item=(name,id,values,relative='')=>({name,id,query:{...base,...values},relative});
  source=[
   item(conflict,'a1',{filter:'group:waiting',runVisibility:'all',search:'需要现场确认'}),
   item(third,'a2',{search:'到货签收',runAfter:'2025-01-01',runBefore:'2025-01-31',runSort:'updated_asc'}),
   item('最近一周','a3',{runAfter:'2025-02-27',runBefore:'2025-03-05'},'week'),
   item('仅本机使用','a4',{search:'PRIVATE-DO-NOT-BACK-UP'})
  ];
  await store(p,source);
  await p.evaluate(search=>{
   Object.assign(state,runDateRange('week'),{search,filter:'SUCCEEDED',runSort:'updated_desc',runFavorites:'only',runVisibility:'all'});
   refreshRunList();
  },marker);
  await ready(p);
  await control('run-preset-save').click();await control('run-preset-name').fill(primary);
  await control('run-preset-relative').check();await control('run-preset-confirm').click();
  await control('run-presets-dialog').waitFor({state:'hidden'});
  source=await read(p);sourceText=await raw(p);
  check('从运行列表真实保存相对日期筛选，另一浏览器未同步私有条件',
   source.length===5&&source[0].relative==='week'&&source[0].query.search===marker&&await raw(page)===null);
  await control('run-presets').press('Enter');await control('preset-backup').press('Enter');
  check('导出默认没有勾选，不会误带其他关键词',await control('preset-confirm').isDisabled()&&
   !await p.locator('[data-preset-index] input:checked').count());
  await control('preset-all').click();await control('preset-choice-4').uncheck();
  const [download]=await Promise.all([p.waitForEvent('download'),control('preset-confirm').press('Enter')]);
  bytes=await fs.readFile(await download.path());
  const packet=JSON.parse(bytes),project=({id,...item})=>item;
  check('下载只包含四组勾选条件与必要文件标识，不含页码、本机 ID、会话或未选关键词',
   download.suggestedFilename()==='run-presets.json'&&same(packet,{...scope,format:'agent-framework/run-presets',version:1,
    created_at:packet.created_at,items:source.slice(0,4).map(project)})&&Number.isSafeInteger(packet.created_at)&&
    !bytes.includes('PRIVATE-DO-NOT-BACK-UP')&&!bytes.includes(first)&&!bytes.includes(await p.evaluate(()=>state.meta.csrf_token)));
  check('下载不改变源列表与本机存储',await raw(p)===sourceText&&!errors.length);
  original=[
   item(conflict,'b1',{filter:'FAILED',runVisibility:'active'}),
   item(third,'b2',{search:'签收日期',runAfter:'2024-01-01',runBefore:'2024-01-31'}),
   item('最近一周','b3',{runAfter:'2024-12-01',runBefore:'2024-12-07'},'week'),
   item(third+'（副本）','b4',{filter:'CANCELLED'})
  ];
 }finally{await ctx.close();}
 const upload=async()=>{
  await ctrl('file').setInputFiles({name:'常用筛选.json',mimeType:'application/json',buffer:bytes});
  await row(3).waitFor();await settle();
 };
 await entry.click();
 check('没有已保存筛选也可以从备份恢复',await ctrl('restore').isVisible()&&!await ctrl('backup').count());
 await ctrl('restore').press('Enter');await upload();
 await ctrl('confirm').press('Enter');await ctrl('undo').waitFor();
 let restored=await read(page);
 check('空浏览器恢复全部条件，保留顺序并生成新编号',
  same(restored.map(x=>x.name),source.slice(0,4).map(x=>x.name))&&restored.every((x,i)=>x.id!==source[i].id&&same(x.query,source[i].query)));
 await ctrl('undo').click();await ctrl('restore').waitFor();
 check('撤销首次恢复后原本不存在的存储项仍然不存在',await raw(page)===null);
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
 await store(page,original);
 await at('#run-search').fill('交付');
 await page.waitForFunction(()=>state.search==='交付'&&!runHistoryState().pending);
 const query=await current(),previous=await raw(page);
 await entry.click();await ctrl('restore').click();await upload();
 check('新增默认勾选，同名默认保留，相同动态规则仅保存日期不同时自动跳过',
  await tick(0).isChecked()&&await row(1).locator('select').inputValue()==='skip'&&await row(2).locator('select').inputValue()==='skip'&&
  !await row(3).locator('input,select').count()&&(await row(3).innerText()).includes('相同'));
 check('同名筛选同时显示本机和备份的不同条件，尚未改动存储或应用筛选',
  (await row(1).innerText()).includes('失败')&&(await row(1).innerText()).includes('需要现场确认')&&
  await raw(page)===previous&&same(await current(),query));
 await ctrl('all').click();check('取消新增项后无操作时不可确认',await ctrl('confirm').isDisabled());
 await ctrl('all').click();
 const choose=async()=>{
  await row(1).locator('select').selectOption('replace');
  await row(2).locator('select').selectOption('copy');
 };
 await choose();await settle();
 const copyName=third+'（副本2）';
 check('自动避开已有副本名称，明确区分替换和新增',
  (await row(2).innerText()).includes(copyName)&&/新增 2 项.*替换 1 项/.test(await ctrl('count').innerText()));
 for(const size of [[1440,900,'light','100%'],[1024,600,'dark','200%'],[1280,720,'light','150%'],[1920,1080,'dark','100%']])
  await layout(...size);
 await sizes(1024,'dark','200%',600);
 await ctrl('choice-2').focus();await settle();
 check('大字号下键盘能聚焦冲突选择，焦点没有藏在固定操作区下方',await ctrl('choice-2').evaluate(el=>{
  const rect=el.getBoundingClientRect(),region=el.closest('.run-presets-body').getBoundingClientRect();
  return el===document.activeElement&&rect.top>=region.top-1&&rect.bottom<=region.bottom+1;
 }));
 await capture('resolve-conflict');
 await ctrl('confirm').press('Enter');await ctrl('undo').waitFor();await settle();
 restored=await read(page);
 const named=name=>restored.find(x=>x.name===name);
 check('替换保留本机编号和列表顺序，副本保留两份原筛选，其他项逐字相同',
  restored.length===6&&named(conflict).id==='b1'&&same(named(conflict).query,source[1].query)&&
  same(named(copyName).query,source[2].query)&&same(restored.slice(-3),original.slice(-3))&&same(await current(),query));
 await ctrl('undo').press('Enter');await ctrl('restore').waitFor();
 check('一次撤销恢复逐字一致的原始列表与当前查询条件',await raw(page)===previous&&same(await current(),query));
 await sizes(1440,'light','100%',900);
 await ctrl('restore').click();await upload();await ctrl('confirm').click();await ctrl('done').waitFor();await ctrl('done').click();
 restored=await read(page);
 check('默认确认只追加新增项，不覆盖同名内容，返回原常用筛选入口',
  restored.length===5&&same(restored.slice(1),original)&&await active()==='preset-restore'&&same(await current(),query));
 await page.reload();await ready(page);await entry.click();await ctrl('restore').click();await upload();
 check('刷新后重复恢复不会产生重复项，仍需明确选择冲突处理方式',
  await ctrl('confirm').isDisabled()&&same(await read(page),restored)&&!await row(0).locator('input,select').count());
 await page.keyboard.press('Escape');await ctrl('restore').waitFor();
 await at('#run-preset-apply-'+named(primary).id).press('Enter');await dialog.waitFor({state:'hidden'});await ready(page);
 const applied=await current(),expected=await page.evaluate(()=>runDateRange('week'));
 check('只有主动应用后才查询任务，动态日期重新计算，排序、收藏、归档与起始页正确',
  same(applied,{...source[0].query,...expected,runCursor:null,runCursorStack:[]}));
 await entry.click();await at('#run-preset-apply-b2').click();await ready(page);
 check('原本的固定起止日期不会跟随本机日期变化',same(await current(),{...original[1].query,runCursor:null,runCursorStack:[]}));
});
