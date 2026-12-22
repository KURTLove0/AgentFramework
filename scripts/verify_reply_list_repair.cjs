/* Review missing slots, explicitly restore a subset and reuse a repaired list. */
'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyReplyCollection,checkListLayout}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-list-repair',async({
 page,at,check,settle,sizes,geometry,capture,active,workspace,first,second,other,turns,archivedTitle,
 unique,source,dialog,rows,read,open,close,writes,previews,downloads
})=>{
 const base='/api/reply-lists',main='rl-'+randomUUID(),spare='rl-'+randomUUID();
 const mainTitle='交付跟进 · 华东仓 <img id=repair-title src=x>';
 const path=id=>base+'/'+id;
 const apiCall=(path,body)=>page.evaluate(({path,body})=>api(path,body,15000,true,
  {workspace:state.workspaceId,requireSession:true,payload:body===undefined?undefined:JSON.stringify(body)}),{path,body});
 const record=async id=>(await apiCall(path(id))).item;
 const marks=async()=> (await apiCall('/api/reply-library')).items;
 const original=async()=>Promise.all([first,other].map(async id=>{
  const task=await apiCall('/api/tasks/'+id);
  return [task.conversation,task.archive,task.task_name];
 }));
 const ref=({run_id,number,checkpoint_version},revision=1)=>({task_id:run_id===other?other:first,run_id,number,checkpoint_version,revision});
 const [a,b,c]=turns.map(row=>ref(row));
 const toggle=({task_id,run_id,number,revision},marked)=>apiCall('/api/tasks/'+task_id+'/reply-marks',{run_id,number,revision,marked});
 const item=name=>at('#reply-list-'+name),lists=name=>at('#reply-lists-'+name),collect=name=>at('#reply-collection-'+name);
 const panel=at('#list-repair-panel'),all=at('#list-repair-all'),apply=at('#list-repair-apply');
 const pick=position=>panel.locator('[data-repair-position="'+position+'"]');
 const checked=()=>panel.locator('[data-repair-position]:checked').evaluateAll(els=>els.map(e=>+e.dataset.repairPosition));
 const view=async id=>{
  await at('[data-reply-list-id="'+id+'"]').press('Enter');
  await item('use').waitFor();await settle();
 };
 const begin=async id=>{
  await open();await lists('open').click();await view(id);
 };
 const review=async()=>{
  await item('repair').click();await all.waitFor();await settle();
 };
 const confirm=async()=>{
  await apply.press('Enter');await item('use').waitFor();await settle();
 };
 const layout=stage=>checkListLayout({sizes,geometry,capture,dialog,check},'repair',stage,
  {detail:'清单详情',review:'核对回复',partial:'部分找回',empty:'无可用原文'}[stage]);
 await apiCall(base,{id:main,title:mainTitle,revision:0,items:[b,c,a]});
 await apiCall(base,{id:spare,title:'另一份清单',revision:0,items:[a,c,b]});
 const tasks=await original();
 for(const row of [a,b,c])await toggle(row,false);
 await toggle(ref(c,2),true);
 const prior=await marks(),snapshot=await record(main),untouched=await record(spare),commands=[],reviews=[];
 const writeCount=writes.length;
 page.on('request',request=>{
  const url=new URL(request.url());
  if(!url.pathname.startsWith(base+'/')||request.method()!=='POST')return;
  (url.pathname.endsWith('/repair')?commands:reviews).push([url.pathname+url.search,
   request.headers()['x-agent-workspace'],!!request.headers()['x-agent-token'],request.postDataJSON()]);
 });
 await begin(main);
 check('全部位置失效的清单仅展示占位，允许主动找回，未自动读取候选或启用空清单',
  same(snapshot.items,[null,null,null])&&await item('use').isDisabled()&&await item('repair').isVisible()&&
  !reviews.length&&!commands.length&&!(await item('detail').innerText()).includes(unique));
 await layout('detail');await review();
 const content=await panel.innerText();
 check('原顺序含归档任务，重标与沿用标记分开说明，标题和回复中的标签只显示文本',
  await pick(2).locator('..').innerText().then(t=>t.includes('沿用现有标记')&&t.includes(archivedTitle))&&
  content.includes('将重新标记')&&content.includes(unique)&&content.includes(mainTitle)&&
  !await dialog.locator('#repair-title,#collection-markup').count()&&!content.includes(source));
 check('默认全不选，预览只提交清单版本，标记和清单未变化',
  await apply.isDisabled()&&same(await checked(),[])&&same(reviews,[[path(main)+'/repair-preview',workspace,true,{revision:1}]])&&
  same(await marks(),prior)&&same(await record(main),snapshot));
 await all.press('Space');await pick(2).uncheck();
 check('全选后可按原位置取消，半选与重新标记数量保持一致',same(await checked(),[1,3])&&
  await all.evaluate(el=>el.indeterminate)&&(await lists('status').innerText()).includes('2 条将重新标记'));
 await page.keyboard.press('Escape');await settle();
 check('放弃本次选择后焦点回到找回入口，没有发生写入',await active()==='reply-list-repair'&&!commands.length&&
  same(await marks(),prior)&&same(await record(main),snapshot));
 await review();await pick(2).check();await pick(1).check();
 check('反向勾选两项只需重新标记一条',same(await checked(),[1,2])&&(await lists('status').innerText()).includes('1 条将重新标记'));
 await layout('review');await confirm();
 const partial=await record(main),afterMarks=await marks();
 check('提交按原位置排列，仅含已核对的标识、状态和版本',
  same(commands,[[path(main)+'/repair',workspace,true,{revision:1,items:[
   {position:1,...ref(b,2),marked:false},{position:2,...ref(c,3),marked:true}]}]]));
 check('只填回两个原位置，清单名称保留，未选项仍可找回，另一份清单不受影响',
  partial.revision===2&&partial.title===mainTitle&&same(partial.items.map(r=>r&&ref(r,r.revision)),[ref(b,3),ref(c,3),null])&&
  same(await record(spare),untouched)&&await item('use').isEnabled()&&await item('repair').isVisible()&&
  (await lists('status').innerText()).includes('找回 2 条'));
 check('重新添加的标记排在最前，已标记项保留原时间与版本',afterMarks.length===2&&
  afterMarks[0].run_id===second&&afterMarks[0].revision===3&&same(afterMarks.slice(1),prior));
 await layout('partial');await review();
 check('再次找回只列出未选位置',!await pick(1).count()&&!await pick(2).count()&&await pick(3).isVisible()&&await apply.isDisabled());
 await pick(3).check();await confirm();
 const complete=await record(main);
 check('按原顺序补齐后隐藏找回入口',complete.revision===3&&same(complete.items.map(r=>r.run_id),[second,other,first])&&
  !await item('repair').isVisible()&&!await item('detail').locator('[data-unavailable]').count());
 await lists('back').click();await read(()=>lists('back').click());
 check('返回标记列表会读取最新结果',same(await rows(),[first,second,other])&&writes.length===writeCount);
 await lists('open').click();await view(main);await item('use').click();await collect('order').waitFor();
 check('使用已找回清单时仍需单独选择来源，顺序与原清单一致',
  !await collect('sources').isChecked()&&!previews.length&&same(await collect('order').locator('[data-collected-run]')
   .evaluateAll(nodes=>nodes.map(n=>n.dataset.collectedRun)),[second,other,first]));
 await collect('preview').click();await collect('text').waitFor();await settle();
 check('预览沿用新版本且未附加来源、改写任务或下载文件',
  same(previews,[{method:'POST',workspace,body:{items:[ref(b,3),ref(c,3),ref(a,3)],sources:false}}])&&
  !(await collect('text').innerText()).includes(source)&&!downloads.length&&same(tasks,await original()));
 await close();
 await apiCall('/api/knowledge/assets/'+source+'/withdraw',{});
 await begin(spare);await review();
 check('来源撤回后候选跳过原位置且不透露标题或资料',!await pick(2).count()&&await pick(1).isVisible()&&
  await pick(3).isVisible()&&!(await panel.innerText()).includes(archivedTitle)&&!(await panel.innerText()).includes(source));
 await all.check();await confirm();
 const preserved=await record(spare);
 check('跳过的失效位置保留，其他回复继续按原位置恢复',
  same(preserved.items.map(row=>row&&row.run_id),[first,null,second])&&preserved.revision===2);
 await item('repair').click();await at('#list-repair-refresh').waitFor();await settle();
 check('只剩无法核实的回复时提供空状态，未新增标记也未泄露内容',
  (await panel.innerText()).includes('暂时没有')&&!await apply.isVisible()&&!await panel.locator('input').count()&&
  !await dialog.locator('#repair-title,#collection-markup').count()&&commands.length===3&&
  same(await record(spare),preserved)&&same((await marks()).map(row=>row.revision),[3,3,3]));
 await layout('empty');await close();
});
