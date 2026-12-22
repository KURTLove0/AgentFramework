/* Arguments: candidate wheel, offline dependency wheelhouse, previous wheel
 * with saved reply lists but no history. All services use disposable data. */
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade}){
  const endpoint='/api/reply-lists';
  const read=route=>page.evaluate(route=>api(route,undefined,15000,true,
    {workspace:state.workspaceId,requireSession:true}),route);
  const click=id=>at('#'+id).click();
  const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
  const library=()=>read('/api/reply-library'),inbox=()=>read('/api/reply-inbox?status=all');
  const order=()=>at('#reply-collection-order [data-collected-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectedRun));
  const move=(id,action)=>at('[data-collected-run="'+id+'"] [data-collect-move="'+action+'"]').click();
  const open=async()=>{
    await page.evaluate(()=>navigate('runs'));
    await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy);
    await click('run-reply-library');await at('#reply-collection-start').waitFor();
  };
  const save=async title=>{
    await click('reply-list-save');await at('#reply-list-title').fill(title);
    await click('reply-list-submit');await at('#reply-collection-order').waitFor();
  };
  const restart=async install=>{
    await page.goto('about:blank');await stop();
    if(install)upgrade();
    await start(data);await ready();
  };
  const tasks=await page.evaluate(async()=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'交付跟进助手',description:'交付复盘',runtime:'mock',model:'',
      options:{},prompt:'请整理交付事项。',skills:[],mcp_servers:[],revision:0,definition});
    const ids=[];
    for(const goal of ['签收情况回访','补充出库记录','复核重点订单']){
      const {run}=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,
        request_id:crypto.randomUUID(),clear_draft:false});
      ids.push(run.run_id);
    }
    return ids;
  });
  await waitForFinishedTasks(page,tasks);
  await page.evaluate(async ids=>{
    for(const id of ids)await api('/api/tasks/'+id+'/reply-marks',{number:1,run_id:id,revision:0,marked:true});
  },tasks);
  const marks=await library(),received=await inbox(),[a,b,c]=tasks;
  const first='交付复盘 · 初稿',prior='交付复盘 · 旧版定稿',latest='交付复盘 · 新版定稿';
  const saves=[],restores=[],unexpected=[],downloads=[];
  page.on('request',req=>{
    if(['GET','HEAD'].includes(req.method()))return;
    const route=new URL(req.url()).pathname;
    if(req.method()==='POST'&&route===endpoint)saves.push(req.postDataJSON());
    else if(req.method()==='POST'&&route.endsWith('/history/restore'))restores.push({route,body:req.postDataJSON()});
    else unexpected.push(route);
  });
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  await open();await click('reply-collection-start');
  const initial=[c,a,b],oldOrder=[c,b,a],newOrder=[a,b];
  for(const id of initial)await at('[data-collect-run="'+id+'"]').check();
  await click('reply-collection-review');await at('#reply-collection-order').waitFor();
  assert.deepEqual(await order(),initial);
  await save(first);
  const {items:[summary]}=await read(endpoint);
  const url=endpoint+'/'+summary.id,history=url+'/history';
  const detail=async()=>(await read(url)).item;
  const versions=()=>read(history);
  const ids=item=>item.items.map(row=>row.run_id);
  const header=({revision,title,updated_at,count})=>({revision,title,updated_at,count});
  const show=async()=>{
    await open();await click('reply-lists-open');
    await at('[data-reply-list-id="'+summary.id+'"]').click();await at('#reply-list-items > li').first().waitFor();
  };
  const preview=async item=>{
    await click('reply-list-history');
    await at('[data-list-version="'+item.revision+'"]').click();
    await at('#list-history-title').waitFor();
    assert.equal(await at('#list-history-title').inputValue(),item.title);
    assert.equal(await at('#list-history-preview li').count(),item.count);
    assert(await at('#list-history-apply').isEnabled());
    const packet=await read(history+'/'+item.revision);
    assert(packet.restorable);
    assert.deepEqual(packet.version,item);
  };
  const apply=async(revision,item)=>{
    await click('list-history-apply');await at('#reply-list-items > li').first().waitFor();
    const current=await detail(),catalog=await versions();
    const {route,body}=restores.at(-1),{request_id}=body;
    assert.equal(route,history+'/restore');
    assert.match(request_id,/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    assert.deepEqual(body,{revision,version:item.revision,title:item.title,available:item.items.map((_,i)=>i+1),request_id});
    assert.deepEqual(catalog.last_restore,{id:summary.id,revision:revision+1,version:item.revision,
      request_id,title:item.title,count:item.count});
    assert.deepEqual(current,{...item,revision:revision+1,updated_at:current.updated_at});
    return {current,catalog};
  };
  check('旧版界面按手动选择顺序创建三条回复的清单',summary.revision===1&&summary.title===first&&
    same(ids(await detail()),initial)&&marks.items.length===3&&received.unread_count===3);
  await move(b,'up');await save(prior);
  const old=await detail();
  check('旧版界面改名和换序保留同一清单编号，版本递增一次',
    old.title===prior&&old.revision===2&&same(ids(old),oldOrder)&&saves.length===2&&
    saves.every((post,i)=>post.id===summary.id&&post.revision===i));
  await capture('history-upgrade-previous');

  await restart(true);await show();
  await click('reply-list-history');await at('#list-history-panel .reply-lists-empty').waitFor();
  check('原地升级后保留旧版定稿，不推测旧版没有保存的第一版',
    same(await detail(),old)&&same(await versions(),{id:summary.id,revision:2,versions:[],last_restore:null})&&
    !await at('[data-list-version]').count()&&same(await library(),marks)&&same(await inbox(),received));
  await capture('history-upgrade-empty');
  await click('reply-lists-back');await click('reply-list-use');await at('#reply-collection-order').waitFor();
  assert.deepEqual(await order(),oldOrder);
  await move(c,'remove');await move(a,'up');await save(latest);
  const updated=await detail(),catalog=await versions();
  check('升级后首次更新生成版本三，历史中仅收录原来的版本二',
    updated.revision===3&&updated.title===latest&&same(ids(updated),newOrder)&&saves.length===3&&
    saves[2].id===summary.id&&saves[2].revision===2&&
    same(catalog,{id:summary.id,revision:3,versions:[header(old)],last_restore:null}));

  await restart(false);await show();await preview(old);
  check('重启后能按旧标题和三条原始引用预览版本二，当前清单仍是版本三',
    same(await versions(),catalog)&&same(await detail(),updated)&&!restores.length&&same(await library(),marks));
  await capture('history-upgrade-restart');
  await page.goto('about:blank');await stop();
  const hashes=await originalHashes();
  assert(cli('--data-dir',data,'backup',archive).valid);
  const backup=cli('verify-backup',archive);
  assert(backup.valid&&cli('restore-backup',archive,copy).valid);
  await start(copy);await ready();await show();await preview(old);
  check('离线备份恢复到新目录后，当前清单和历史预览都可核对',
    same(await detail(),updated)&&same(await versions(),catalog)&&!restores.length&&
    same(await library(),marks)&&same(await inbox(),received));
  await capture('history-upgrade-restored');
  const fourth=await apply(3,old);
  check('还原旧版定稿生成版本四，版本三仍保留在历史记录',
    same(ids(fourth.current),oldOrder)&&same(fourth.catalog.versions,[header(updated),header(old)])&&restores.length===1);
  await preview(updated);await capture('history-upgrade-before-return');
  const fifth=await apply(4,updated);
  check('还原前的版本三可再次还原为版本五，之前的三个旧版本均可见',
    same(ids(fifth.current),newOrder)&&restores.length===2&&restores[0].body.request_id!==restores[1].body.request_id&&
    same(fifth.catalog.versions,[header(fourth.current),header(updated),header(old)]));
  await click('reply-list-use');await at('#reply-collection-order').waitFor();
  check('版本五可继续整理，未改变标记和已阅状态、触发导出或写入原数据库',
    same(await order(),newOrder)&&same(await library(),marks)&&same(await inbox(),received)&&
    saves.length===3&&!unexpected.length&&!downloads.length&&same(await originalHashes(),hashes));
  await capture('history-upgrade-reused');
  return {counts:backup.contents.counts,saves,restores,catalog,after: fifth.catalog,unexpected,downloads};
}

verifyRestore('reply-list-history',exercise,...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
