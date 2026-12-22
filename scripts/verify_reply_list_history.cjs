/* A list can return to an earlier order without silently restoring bookmarks. */
'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyReplyCollection,checkListLayout}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-list-history',async env=>{
 const {page,at,check,settle,active,workspace,first,other,second,turns,open,close,dialog,archivedTitle,
  source,unique,previews,writes,downloads,capture}=env;
 const base='/api/reply-lists',main='rl-'+randomUUID(),spare='rl-'+randomUUID();
 const path=id=>base+'/'+id;
 const request=(url,body)=>page.evaluate(({url,body})=>api(url,body,15000,true,
  {workspace:state.workspaceId,requireSession:true,payload:body===undefined?undefined:JSON.stringify(body)}),{url,body});
 const record=async id=>(await request(path(id))).item;
 const marks=()=>request('/api/reply-library');
 const original=()=>Promise.all([first,other].map(async id=>{
  const task=await request('/api/tasks/'+id);
  return [task.conversation,task.task_name,task.archive];
 }));
 const before=await original();
 const [a,b,c]=turns.map(({number,run_id,checkpoint_version})=>({task_id:run_id===other?other:first,run_id,number,checkpoint_version,revision:1}));
 const save=(id,revision,title,items)=>request(base,{id,revision,title,items});
 const old='签收跟进 · 交付计划',middle='签收跟进 · 内部顺序',latest='华东仓 · 本周核对';
 const custom='签收跟进 · 交付复盘';
 const item=name=>at('#reply-list-'+name),lists=name=>at('#reply-lists-'+name),field=name=>at('#list-history-'+name);
 const row=version=>at('[data-list-version="'+version+'"]');
 const panel=field('panel'),view=field('preview'),apply=field('apply'),title=field('title'),history=item('history');
 const revisions=()=>panel.locator('[data-list-version]').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.listVersion)));
 const escape=async()=>{await page.keyboard.press('Escape');await settle();};
 const begin=async(id=main)=>{
  await open();await lists('open').click();await at('[data-reply-list-id="'+id+'"]').click();
  await history.waitFor();await settle();
 };
 const browse=async n=>{
  await history.press('Enter');await row(n).waitFor();await settle();
 };
 const preview=async n=>{
  await row(n).press('Enter');await view.waitFor();await settle();
 };
 const restore=async()=>{
  await apply.press('Enter');await history.waitFor();await settle();
 };
 const layout=(stage,label)=>checkListLayout(env,'history',stage,label);
 const route=path(main)+'/history',traffic=[],posts=[];
 page.on('request',req=>{
  const url=new URL(req.url());
  if(!url.pathname.includes('/history')||!url.pathname.startsWith(base+'/'))return;
  traffic.push([url.pathname,url.search,req.headers()['x-agent-workspace'],!!req.headers()['x-agent-token']]);
  if(req.method()==='POST')posts.push(req.postDataJSON());
 });
 await save(main,0,old,[a,c,b]);await begin();
 check('浏览普通清单不预取历史',!traffic.length&&await history.isVisible()&&!await panel.isVisible());
 await history.click();await panel.locator('.reply-lists-empty').waitFor();await settle();
 check('首次保存仅提示后续会保留版本',
  (await panel.innerText()).includes('还没有')&&!await apply.isVisible()&&same(await revisions(),[]));
 await escape();
 check('查看空历史未创建版本，关闭后焦点回原入口',await active()==='reply-list-history'&&(await record(main)).revision===1&&!posts.length);
 await close();
 await save(main,1,middle,[b,c,a]);
 await save(main,2,latest,[b,a]);
 await save(spare,0,old,[a]);
 const current=await record(main),neighbor=await record(spare),initial=await marks();
 await begin();await browse(2);
 check('按版本倒序读取表头，未读取旧回复，没有把别的清单混入',
  same(await revisions(),[2,1])&&traffic.every(([p])=>p===route)&&!(await panel.innerText()).includes(unique)&&
  (await panel.innerText()).includes(latest)&&!(await panel.innerText()).includes(archivedTitle)&&
  await row(2).evaluate(el=>el===document.activeElement));
 await layout('catalog','历史目录');
 await page.keyboard.press('ArrowDown');
 const older=await row(1).evaluate(el=>el===document.activeElement);
 await page.keyboard.press('ArrowUp');
 check('方向键切换版本时不请求正文',
  older&&await row(2).evaluate(el=>el===document.activeElement)&&traffic.every(([p])=>p===route));
 await preview(1);
 const previewText=await view.innerText();
 check('按原顺序展示旧回复与当前位次，预览包含归档提示，名称可改，尚未写入',
  traffic.at(-1)[0]===route+'/1'&&previewText.includes(archivedTitle)&&previewText.includes('已归档')&&
  previewText.includes('当前第 2 条')&&previewText.includes('将回到清单')&&await title.inputValue()===old&&
  !await dialog.locator('#collection-markup').count()&&same(await record(main),current)&&!posts.length);
 await layout('preview','还原预览');
 await title.fill('临时输入，不保存');await escape();
 check('Esc 放弃改名并返回选择的版本，不发送写入',
  await row(1).evaluate(el=>document.activeElement===el)&&!posts.length&&same(await marks(),initial));
 await preview(1);await title.fill(' '.repeat(7));await apply.click();await settle();
 check('拒绝空白名称且不发请求',await active()==='list-history-title'&&!posts.length&&await lists('error').isVisible());
 await title.fill('甲'.repeat(61));await apply.click();await settle();
 check('校验名称长度，原版本和勾选标记保留',!posts.length&&same(await record(main),current)&&same(await marks(),initial));
 await title.fill(old);await apply.click();await lists('error').filter({hasText:'重复'}).waitFor();await settle();
 check('旧名已被另一份清单使用，可原地改名继续还原',
  posts.length===1&&await apply.isEnabled()&&await title.inputValue()===old&&same(await record(main),current)&&
  same(await record(spare),neighbor));
 await title.fill('  '+custom+'  ');await restore();
 const restored=await record(main);
 check('还原只发送目标版本、当前版本、可用位置、名称和唯一请求号',
  posts.length===2&&new Set(posts.map(p=>p.request_id)).size===2&&posts.every(p=>/^[a-f0-9-]{36}$/.test(p.request_id))&&
  same(posts[1],{revision:3,version:1,title:custom,available:[1,2,3],request_id:posts[1].request_id}));
 check('生成新版本并恢复完整顺序，原任务、标记和另一份清单未受影响',
  restored.revision===4&&restored.title===custom&&same(restored.items.map(i=>i.run_id),[first,other,second])&&
  same(await record(spare),neighbor)&&same(await marks(),initial)&&same(await original(),before)&&
  (await lists('status').innerText()).includes('版本 4')&&!writes.length);
 await capture('history-restored');
 await browse(3);await preview(3);
 check('还原前指出现清单中即将移出的位置',(await view.innerText()).includes('当前第 2 条将不再出现'));
 await restore();
 const reverted=await record(main);
 check('可通过历史恢复还原前的清单，不丢掉旧版本',
  reverted.revision===5&&reverted.title===latest&&same(reverted.items,current.items)&&same(await marks(),initial));
 await close();
 await request('/api/tasks/'+first+'/reply-marks',{number:b.number,run_id:b.run_id,revision:1,marked:false});
 const reduced=await marks();
 await begin();await browse(4);await preview(4);
 check('撤销标记的条目只显示匿名占位，预览未自动重标',
  await view.locator('[data-unavailable]').count()===1&&!(await view.innerText()).includes(unique)&&
  await apply.isVisible()&&same(await marks(),reduced));
 await layout('gaps','失效位置');
 await restore();
 const partial=await record(main);
 check('保留占位和原索引，仅核对预览可用位置，找回仍需主动选择',
  same(posts.at(-1).available,[1,2])&&partial.revision===6&&same(partial.items.map(r=>r&&r.run_id),[first,other,null])&&
  await item('repair').isVisible()&&same(await marks(),reduced));
 await item('repair').click();await at('[data-repair-position="3"]').check();
 await at('#list-repair-apply').click();await history.waitFor();await browse(6);await preview(6);
 check('找回也保留操作前版本，查看旧标记版本不会沿用新标记',
  await view.locator('[data-unavailable]').count()===1&&!(await view.innerText()).includes(unique)&&
  (await record(main)).items[2].revision===3);
 await close();
 await save(main,7,'本周安排',[a]);
 await request('/api/knowledge/assets/'+source+'/withdraw',{});
 await begin();await browse(7);await preview(7);
 check('来源撤回时不展示受影响摘要，禁止还原整份版本',
  !await apply.isVisible()&&!(await view.innerText()).includes(archivedTitle)&&!(await view.innerText()).includes(source)&&
  (await view.innerText()).includes('无法还原')&&await view.locator('[data-unavailable]').count()===1);
 await layout('denied','资料权限变化');await close();
 for(let revision=8;revision<13;revision++)
  await save(main,revision,revision===8?'私有清单 <img id=history-title src=x>':'手工更新 '+revision,[a]);
 await begin();await browse(12);
 check('只显示最近十个历史版本，名称作为文本展示',
  same(await revisions(),[12,11,10,9,8,7,6,5,4,3])&&
  (await panel.innerText()).includes('<img id=history-title')&&!await dialog.locator('#history-title').count());
 await page.keyboard.press('End');
 check('按 End 到达十个版本中的最早一项',await row(3).evaluate(el=>document.activeElement===el));
 await preview(3);await restore();
 check('可还原即将被淘汰的最早版本，成功后才裁剪历史',
  (await record(main)).revision===14&&posts.at(-1).version===3&&same(posts.at(-1).available,[2]));
 await browse(13);
 check('还原后的历史目录保留原本的当前版本',same(await revisions(),[13,12,11,10,9,8,7,6,5,4]));
 await escape();await item('delete').click();
 check('删除前明确提示历史将一并清除',(await item('deletion').innerText()).includes('全部历史版本'));
 await item('confirm').click();await at('[data-reply-list-id="'+spare+'"]').waitFor();
 check('删除后检索不到任何历史，另一份清单仍在',
  await page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true})
   .then(()=>false,e=>e.status===404&&e.code==='reply_list_missing'),route)&&same(await record(spare),neighbor));
 check('历史读写均限定本工作空间与当前会话，地址、存储和下载中没有清单数据',
  !previews.length&&!downloads.length&&traffic.every(([p,q,w,t])=>p.startsWith(route)&&!q&&w===workspace&&t)&&
  await page.evaluate(values=>{
   const text=JSON.stringify([localStorage,sessionStorage,location.href,history.state]);
   return values.every(v=>!text.includes(v)&&!text.includes(encodeURIComponent(v)));
  },[old,custom,unique,main,source]));
 await close();
});
