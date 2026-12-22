/* Optional volume check. Use actual mock runs and the public API for every row. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reply-lists-capacity',async({page,at,first,check,capture,settle,sizes,gate})=>{
  const ids=await page.evaluate(async first=>{
    const {agents:[agent]}=await api('/api/agents');
    const ids=[first];
    for(let i=1;i<=50;i++){
      const {run}=await api('/api/tasks',{goal:'整理第 '+i+' 批仓库交接记录，核对到货与签收。',agent_id:agent.id,
        agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      const end=Date.now()+30000;
      while(true){
        const {run:current,job,conversation}=await api('/api/tasks/'+run.run_id);
        if(current.status==='SUCCEEDED'&&!job?.active&&!conversation.active)break;
        if(Date.now()>end||!['CREATED','QUEUED','RUNNING','VERIFYING','SUCCEEDED'].includes(current.status))
          throw Error('任务未完成 '+current.status);
        await new Promise(r=>setTimeout(r,100));
      }
      ids.push(run.run_id);
    }
    for(const id of ids)await api('/api/tasks/'+id+'/reply-marks',{number:1,run_id:id,revision:0,marked:true});
    navigate('runs');
    return ids.reverse();
  },first);
  check('51 个不同的模拟任务均完成且成功标记',ids.length===51&&new Set(ids).size===51);
  const click=id=>at('#'+id).click();
  const open=async()=>{
    await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy);
    await click('run-reply-library');
    await at('#reply-collection-start').waitFor();
  };
  const next=async firstId=>{
    await click('reply-library-next');
    await at('[data-collect-run="'+firstId+'"]').waitFor();
  };
  const order=()=>at('[data-collected-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectedRun));
  await open();
  await click('reply-collection-start');
  await click('reply-collection-page');await next(ids[25]);
  await click('reply-collection-page');await next(ids[50]);
  await click('reply-collection-page');
  check('第三页超限时保留前两页的 50 条选择',!(await at('[data-collect-run]').isChecked())&&
    (await at('#reply-collection-warning').innerText()).includes('50'));
  await click('reply-collection-review');
  const expected=ids.slice(0,50);
  check('选择顺序跨过第 25 条的分页边界',same(await order(),expected));
  await at('[data-collected-run="'+ids[25]+'"] [data-collect-move="up"]').click();
  [expected[24],expected[25]]=[expected[25],expected[24]];
  await click('reply-list-save');
  const title='本月入库核对';
  await at('#reply-list-title').fill(title);await click('reply-list-submit');
  await at('#reply-collection-order').waitFor();
  const saved=await page.evaluate(async()=>(await api('/api/reply-lists',undefined,15000,true,
    {workspace:state.workspaceId,requireSession:true})).items[0]);
  check('保存整份 50 条的清单',saved.title===title&&saved.count===50&&saved.revision===1);
  await page.reload();
  await open();await click('reply-lists-open');
  await at('[data-reply-list-id="'+saved.id+'"]').click();await at('#reply-list-use').waitFor();
  check('重新打开后完整恢复 50 项，没有误用标记库的每页 25 条上限',
    await at('#reply-list-items li').count()===50&&!await at('[data-unavailable]').count());
  await sizes(1280,'light','100%',800);
  await at('#reply-list-items li').last().scrollIntoViewIfNeeded();
  await capture('lists-capacity-last');
  await click('reply-list-use');
  check('跨页移动的两项仍按保存顺序排列',same(await order(),expected));
  await click('reply-collection-preview');await at('#reply-collection-text').waitFor();
  const markdown=await at('#reply-collection-text').textContent();
  check('导出预览按顺序编号至 50，跳过超限条目',
    same([...markdown.matchAll(/^## 回复 (\d+)$/gm)].map(m=>Number(m[1])),Array.from({length:50},(_,i)=>i+1))&&
    markdown.indexOf('第 25 批')>=0&&markdown.indexOf('第 25 批')<markdown.indexOf('第 26 批')&&
    !markdown.includes('梳理下周的交付计划'));
  await click('reply-collection-edit');
  await click('reply-collection-reading');
  const article=at('#reply-collection-paper .reading-paper');
  await article.waitFor();
  const entries=await article.locator('.reading-entry').allTextContents();
  const batches=Array.from({length:50},(_,i)=>50-i);
  [batches[24],batches[25]]=[batches[25],batches[24]];
  check('50 条阅读版预览逐条对应原批次，跨页调整仍然有效',entries.length===50&&
    entries.every((text,i)=>text.includes('第 '+batches[i]+' 批')&&!text.includes('梳理下周的交付计划')));
  check('未使用私人清单标题、来源与任务编号',await article.locator('h1').textContent()==='合并回复'&&
    !await article.locator('.reading-sources').count()&&!entries.some(text=>text.includes(title)||ids.some(id=>text.includes(id))));
  const [download]=await Promise.all([page.waitForEvent('download'),click('reply-collection-html')]);
  const file=path.join(path.dirname(gate),'capacity-reading.html');
  await download.saveAs(file);
  const context=await page.context().browser().newContext({offline:true,javaScriptEnabled:false});
  try{
    const standalone=await context.newPage(),urls=[];
    standalone.on('request',request=>urls.push(request.url()));
    await standalone.goto(pathToFileURL(file).href);
    check('禁用脚本并断网后，50 条回复内容和顺序与预览完全相同',
      same(await standalone.locator('.reading-entry').allTextContents(),entries)&&
      same(await standalone.locator('h2').allTextContents(),batches.map((_,i)=>'回复 '+(i+1)))&&
      same(urls,[pathToFileURL(file).href]));
    await standalone.locator('.reading-entry').last().scrollIntoViewIfNeeded();
    await standalone.screenshot({path:path.join(path.dirname(gate),'reading-capacity-last.png')});
  }finally{await context.close();}
  await at('#reply-library-dialog [data-close]:visible').click();
  await page.evaluate(async id=>{
    const {item}=await api('/api/reply-lists/'+id,undefined,15000,true,{workspace:state.workspaceId,requireSession:true});
    const {task_id,number,run_id,revision,checkpoint_version}=item.items[0];
    for(let i=1;i<=59;i++)await api('/api/reply-lists',{id:'rl-'+crypto.randomUUID(),revision:0,
      title:'交接批次 '+i,items:[{task_id,number,run_id,revision,checkpoint_version}]});
  },saved.id);
  await open();await click('reply-lists-open');
  await at('[data-reply-list-id="'+saved.id+'"]').waitFor();
  check('完整显示 60 份清单',await at('[data-reply-list-id]').count()===60);
  await at('#reply-lists-search').fill(title);await settle();
  check('能从 60 份清单中找回最早保存的内容',await at('[data-reply-list-id]').count()===1);
  await at('[data-reply-list-id]').click();await click('reply-list-use');await click('reply-list-save');
  await at('#reply-list-title').fill('新增副本');await click('reply-list-copy');await at('#reply-lists-error').waitFor();
  check('超过清单配额时允许继续编辑，原有 50 条选择保持完整',
    (await at('#reply-lists-error').innerText()).includes('60')&&same(await order(),expected));
  await capture('lists-capacity-limit');
  await at('#reply-library-dialog [data-close]:visible').click();
  // Every position now has an obsolete revision. Half of the marks have
  // already been restored elsewhere, so their timestamps must be preserved.
  const inspect=id=>page.evaluate(async id=>{
    const options={workspace:state.workspaceId,requireSession:true};
    const get=path=>api('/api/reply-lists'+path,undefined,15000,true,options);
    const {items}=await get(''),{item}=await get('/'+id);
    return {item,others:items.filter(row=>row.id!==id)};
  },id);
  const originals=await inspect(saved.id);
  const existing=await page.evaluate(async ids=>{
    const existing=[];
    for(const [i,id] of ids.entries()){
      const set=marked=>api('/api/tasks/'+id+'/reply-marks',{number:1,run_id:id,revision:marked?2:1,marked});
      await set(false);
      if(i%2)await set(true);
    }
    const page=await api('/api/reply-library?limit=25',undefined,15000,true,{workspace:state.workspaceId,requireSession:true});
    for(const row of page.items)existing.push([row.run_id,row.marked_at]);
    return existing;
  },expected);
  await open();await click('reply-lists-open');
  await at('[data-reply-list-id="'+saved.id+'"]').click();await click('reply-list-repair');
  const options=at('[data-repair-position]');
  await options.last().waitFor();
  check('满额清单中的 50 个失效位置均可找回且初始未勾选',
    same(await options.evaluateAll(nodes=>nodes.map(el=>[+el.dataset.repairPosition,el.checked])),
      expected.map((_,i)=>[i+1,false]))&&await at('#list-repair-apply').isDisabled());
  await at('#list-repair-all').check();await options.last().scrollIntoViewIfNeeded();
  await sizes(1024,'dark','200%',600);await options.last().scrollIntoViewIfNeeded();
  check('大字号滚动到末项仍可确认，准确提示需恢复的 25 枚标记',
    await at('[data-repair-position]:checked').count()===50&&
    (await at('#reply-lists-status').innerText()).includes('25 条将重新标记')&&
    await at('#list-repair-apply').evaluate(el=>{
      const b=el.getBoundingClientRect(),body=document.getElementById('reply-lists-body');
      return b.right<=innerWidth&&b.bottom<=innerHeight&&b.top>=body.getBoundingClientRect().bottom-1&&
        body.clientWidth>=body.scrollWidth-1&&body.scrollTop>0;
    }));
  await capture('lists-repair-last');
  const posts=[];
  page.on('request',r=>{
    if(new URL(r.url()).pathname==='/api/reply-lists/'+saved.id+'/repair')posts.push(r.postDataJSON());
  });
  await click('list-repair-apply');await at('#reply-list-use:enabled').waitFor();
  const {item,others}=await inspect(saved.id);
  check('一次提交完整 50 条，清单只递增一个版本，其他 59 份保持原样',
    posts.length===1&&same(posts[0],{revision:1,items:originals.item.items.map(({task_id,run_id,number,checkpoint_version},i)=>
      ({position:i+1,task_id,run_id,number,checkpoint_version,marked:!!(i%2),revision:i%2?3:2}))})&&
    item.revision===2&&item.title===title&&others.length===59&&same(others,originals.others));
  const times=new Map(existing);
  check('已标记项保留时间，其余项全部重新标记，跨页顺序不变',
    times.size===25&&same(item.items.map(row=>row.run_id),expected)&&
    item.items.every((row,i)=>row.revision===3&&(i%2?row.marked_at===times.get(row.run_id):Number.isFinite(row.marked_at))));
  await sizes(1280,'light','100%',800);await click('reply-list-use');await at('#reply-collection-order').waitFor();
  await click('reply-collection-preview');await at('#reply-collection-text').waitFor();
  check('修复后的 50 条回复生成与原来完全一致的 Markdown',await at('#reply-collection-text').textContent()===markdown);
  await at('#reply-library-dialog [data-close]:visible').click();
  await open();await click('reply-lists-open');
  await at('[data-reply-list-id="'+saved.id+'"]').click();
  const preview=async version=>{
    await click('reply-list-history');
    await at('[data-list-version="'+version+'"]').click();
    await at('#list-history-apply').waitFor();
  };
  const restores=[];
  page.on('request',r=>{
    if(new URL(r.url()).pathname==='/api/reply-lists/'+saved.id+'/history/restore')restores.push(r.postDataJSON());
  });
  await preview(1);
  check('修复前版本保留 50 个匿名空位，没有沿用更新后的标记',
    await at('#list-history-preview [data-unavailable]').count()===50&&
    !await at('#list-history-preview .reply-library-excerpt').count());
  await click('list-history-apply');await at('#reply-list-use:disabled').waitFor();
  const blank=await inspect(saved.id);
  check('还原全空版本不会自动重标，历史不消耗清单配额',
    blank.item.revision===3&&same(blank.item.items,Array(50).fill(null))&&
    same(blank.others,others)&&restores.length===1&&same(restores[0].available,[]));
  await preview(2);
  await sizes(1024,'dark','200%',600);
  const last=at('#list-history-preview li').last();
  await last.scrollIntoViewIfNeeded();
  check('历史重新解析全部 50 条回复，末项可见且确认按钮在滚动区域外',
    await at('#list-history-preview .reply-library-excerpt').count()===50&&
    (await last.innerText()).includes('第 1 批')&&await last.evaluate(node=>{
      const footer=document.querySelector('#list-history-apply').getBoundingClientRect();
      const body=document.querySelector('#reply-lists-body');
      return node.getBoundingClientRect().bottom<=footer.top&&footer.bottom<=innerHeight&&
       body.scrollWidth<=body.clientWidth+1&&body.scrollTop>0;
    }));
  await capture('lists-history-last');
  await click('list-history-apply');await at('#reply-list-use:enabled').waitFor();
  const full=await inspect(saved.id);
  check('再次还原只提交位置，50 个标记时间和 59 份相邻清单都不变',
    restores.length===2&&same(restores[1].available,expected.map((_,i)=>i+1))&&
    full.item.revision===4&&same(full.item.items,item.items)&&same(full.others,others)&&
    !expected.some(id=>JSON.stringify(restores).includes(id)));
  await sizes(1280,'light','100%',800);await click('reply-list-use');await at('#reply-collection-order').waitFor();
  await click('reply-collection-preview');await at('#reply-collection-text').waitFor();
  check('两次还原后的 50 条导出仍与最初预览完全一致',await at('#reply-collection-text').textContent()===markdown);
});
