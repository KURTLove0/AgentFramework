/* Exercise a previous installation's saved reply positions through restart,
 * selective repair and offline restore. Arguments: candidate wheel, local
 * dependency wheelhouse, previous wheel with reply lists. */
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade}){
 const endpoint='/api/reply-lists',title='交付复盘 · 重点回访';
 const read=path=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
 const receipts=()=>read('/api/reply-inbox?status=all');
 const library=()=>read('/api/reply-library');
 const click=id=>at('#'+id).click();
 const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
 const order=()=>at('[data-collected-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectedRun));
 const gaps=()=>at('#reply-list-items > li').evaluateAll(nodes=>nodes.flatMap((el,i)=>el.hasAttribute('data-unavailable')?[i+1]:[]));
 const open=async()=>{
  await page.evaluate(()=>navigate('runs'));
  await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy);
  await click('run-reply-library');
  await at('#reply-collection-start').waitFor();
 };
 const tasks=await page.evaluate(async()=>{
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const agent=await api('/api/agents',{name:'交付跟进助手',description:'交付复盘',runtime:'mock',model:'',
   options:{},prompt:'请整理交付事项。',skills:[],mcp_servers:[],revision:0,definition});
  const ids=[];
  for(const goal of ['签收情况回访','补充出库记录','复核重点订单','跟进到货时间']){
   const {run}=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,
    request_id:crypto.randomUUID(),clear_draft:false});
   ids.push(run.run_id);
  }
  return ids;
 });
 await waitForFinishedTasks(page,tasks);
 const before=await receipts();
 const change=(id,revision,marked)=>page.evaluate(({id,revision,marked})=>
  api('/api/tasks/'+id+'/reply-marks',{number:1,run_id:id,revision,marked}),{id,revision,marked});
 for(const id of tasks)await change(id,0,true);
 const ids=[tasks[2],tasks[0],tasks[3],tasks[1]];
 await open();
 await click('reply-collection-start');
 for(const id of ids)await at('[data-collect-run="'+id+'"]').check();
 await click('reply-collection-review');
 await at('#reply-collection-order').waitFor();
 assert.deepEqual(await order(),ids);
 await click('reply-list-save');
 await at('#reply-list-title').fill(title);await click('reply-list-submit');
 await at('#reply-collection-order').waitFor();
 const {items:[summary]}=await read(endpoint);
 const url=endpoint+'/'+summary.id;
 const detail=async()=>(await read(url)).item;
 const original=await detail();
 check('旧版界面保存的四个位置与手动选择顺序一致',
  summary.revision===1&&summary.title===title&&same(original.items.map(i=>i.run_id),ids)&&
  original.items.every(i=>i.revision===1)&&before.unread_count===4);
 for(const i of [0,2,3])await change(ids[i],1,false);
 await change(ids[2],2,true);
 const missing=await detail(),marks=await library();
 check('旧版取消三条标记后重新标记其中一条，原清单仍保留三个空位',
  same(missing,{...original,items:[null,original.items[1],null,null]})&&
  same(marks.items.map(i=>i.run_id),[ids[2],ids[1]])&&same(await receipts(),before));

 await page.goto('about:blank');await stop();upgrade();await start(data);await ready();
 check('升级未自动修复清单或更改标记和待阅状态',
  same(await detail(),missing)&&same(await library(),marks)&&same(await receipts(),before));
 await page.goto('about:blank');await stop();await start(data);await ready();
 const previews=[],repairs=[],otherWrites=[],lookups=[];
 page.on('request',req=>{
  const route=new URL(req.url()).pathname;
  if(req.method()==='GET'&&route===url)lookups.push(!!req.headers()['x-agent-token']);
  if(req.method()!=='POST')return;
  if(route===url+'/repair-preview')previews.push(req.postDataJSON());
  else if(route===url+'/repair')repairs.push(req.postDataJSON());
  else if(route===endpoint||route.startsWith('/api/reply-inbox')||route.endsWith('/reply-marks'))otherWrites.push(route);
 });
 const show=async()=>{
  await open();await click('reply-lists-open');
  await at('[data-reply-list-id="'+summary.id+'"]').click();
  await at('#reply-list-items > li').first().waitFor();
 };
 await show();
 check('重启后普通详情仍隐藏失效回复，未提前读取找回候选',
  same(await gaps(),[1,3,4])&&!previews.length&&!repairs.length&&same(await detail(),missing));
 await click('reply-list-repair');
 const boxes=at('input[data-repair-position]');
 const box=n=>at('input[data-repair-position="'+n+'"]');
 await box(4).waitFor();
 const positions=await boxes.evaluateAll(nodes=>nodes.map(el=>[Number(el.dataset.repairPosition),el.checked]));
 check('仅按原位展示可找回项，默认均未选中，查看不更改书签',
  same(previews,[{revision:1}])&&same(positions,[[1,false],[3,false],[4,false]])&&
  await at('#list-repair-apply').isDisabled()&&same(await library(),marks)&&!repairs.length);
 await box(1).check();await box(3).check();
 await capture('selected');
 const items=[1,3].map(position=>{
  const {task_id,run_id,number,checkpoint_version}=original.items[position-1];
  return {position,task_id,run_id,number,checkpoint_version,revision:position===1?2:3,marked:position===3};
 });
 // Lose the response after a real commit. Only the subsequent detail GET
 // can confirm that both positions now point at the reviewed revisions.
 await page.route('**'+url+'/repair',async route=>{
  const response=await route.fetch();
  assert.equal(response.status(),200);
  await route.abort('connectionreset');
 },{times:1});
 const priorReads=lookups.length;
 await click('list-repair-apply');await at('#list-repair-check').waitFor();
 check('提交只包含两项已核对的引用，丢失回执后等待用户核对',
  same(repairs,[{revision:1,items}])&&lookups.length===priorReads&&!otherWrites.length);
 await capture('lost-response');
 await click('list-repair-check');
 await at('#reply-lists-status').filter({hasText:'已按原顺序找回 2 条回复'}).waitFor();
 check('手动核对只读取清单详情，不重复提交，第四个空位仍保留',
  lookups.length===priorReads+1&&lookups.every(Boolean)&&repairs.length===1&&same(await gaps(),[4]));
 const repaired=await detail(),afterMarks=await library();
 const renewed=afterMarks.items[0];
 check('仅第一条重新标记，第三条沿用旧标记的版本、时间与顺序',
  repaired.revision===2&&repaired.title===title&&repaired.count===4&&
  same(renewed,{...original.items[0],revision:3,marked_at:renewed.marked_at})&&Number.isFinite(renewed.marked_at)&&
  same(afterMarks.items.slice(1),marks.items)&&same(repaired.items,[renewed,original.items[1],marks.items[0],null])&&
  same(await receipts(),before)&&!otherWrites.length);
 await capture('repaired');

 await page.goto('about:blank');await stop();
 const hashes=await originalHashes();
 assert(cli('--data-dir',data,'backup',archive).valid);
 const backup=cli('verify-backup',archive);
 assert(backup.valid&&cli('restore-backup',archive,copy).valid);
 await start(copy);await ready();await show();
 check('还原数据完整保留清单位置、标记及待阅状态',
  same(await detail(),repaired)&&same(await gaps(),[4])&&same(await library(),afterMarks)&&same(await receipts(),before));
 await click('reply-list-use');await at('#reply-collection-order').waitFor();
 check('还原后可按原序使用三条回复，未补齐未选位置或写入原数据库',
  same(await order(),ids.slice(0,3))&&same(await detail(),repaired)&&same(hashes,await originalHashes())&&
  previews.length===1&&repairs.length===1&&!otherWrites.length);
 await capture('restored');
 return {counts:backup.contents.counts,original,missing,repaired,previews,repairs,otherWrites,lookups};
}

verifyRestore('reply-list-repair',exercise,...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
