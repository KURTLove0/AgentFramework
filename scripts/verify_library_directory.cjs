/* Library browsing and lifecycle in a disposable workspace; no user data or model calls. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'library-directory-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-agent-editor', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [];
  const check = (name, condition) => { if(!condition)console.error('Last geometry: '+JSON.stringify(geometry.at(-1)));assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
  try {
    const url = 'http://127.0.0.1:' + port;
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw new Error('Test service failed: ' + serverLog);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const page = await browser.newPage({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => state.connected && !state.busy);

    await page.evaluate(async()=>{
      const content=Array.from({length:110},(_,i)=>'第 '+(i+1)+' 段：项目材料需要逐项核对，保留负责人、来源及完整的审阅依据。 <reference>\n'+('正文示例与可追溯结论。'.repeat(4))).join('\n\n');
      const body={kind:'KNOWLEDGE',title:'跨团队项目交付、材料核对与异常处理说明——'+('长期维护说明'.repeat(16)),content:{text:content},source_uri:'https://example.invalid/evidence/'+('long-source/'.repeat(20)),source_version:'2026.11-evidence-review',visibility:'PROJECT',effective_at:Date.now()/1000-3600,effective_until:Date.now()/1000+86400*365};
      let a=await api('/api/knowledge/assets',body);await api('/api/knowledge/assets/'+a.ref+'/review',{});await api('/api/knowledge/assets/'+a.ref+'/publish',{});window.auditAsset=await api('/api/knowledge/assets',{...body,id:a.id,supersedes:a.ref,content:{text:content+'\n第二版说明。 TailNeedleCatalogUnique.'}});window.auditRecords={};
      for(const [key,kind,title,status] of [['review','KNOWLEDGE','待发布的培训资料','REVIEW'],['withdrawn','KNOWLEDGE','已撤回的参考资料','WITHDRAWN'],['memory','MEMORY','本人的工作记忆','DRAFT'],['preference','PREFERENCE','本人的输出偏好','DRAFT'],['method','CAPABILITY','材料核对方法','DRAFT']]){
        let r=await api('/api/knowledge/assets',{...body,kind,title,visibility:['MEMORY','PREFERENCE'].includes(kind)?'PRIVATE':'PROJECT',content:kind==='PREFERENCE'?{language:'zh',report_style:'concise'}:{text:title+'。\n完整参考内容。'}});
        if(status!=='DRAFT')r=await api('/api/knowledge/assets/'+r.ref+'/review',{});
        if(status==='WITHDRAWN')r=await api('/api/knowledge/assets/'+r.ref+'/withdraw',{});auditRecords[key]=r;
      }
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');window.auditAgent=await api('/api/agents',{name:'知识库验证助理',description:'整理本地材料。',runtime:'mock',model:'',options:{},prompt:'核对材料并给出清晰结论。',skills:[],mcp_servers:[],revision:0,definition});
      window.auditRun=(await api('/api/tasks',{goal:'整理本地项目进展与交付检查项。',agent_id:auditAgent.id,agent_revision:auditAgent.revision,request_id:crypto.randomUUID(),clear_draft:false})).run.run_id;navigate('library');
    });await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library);


    // Poll resolved API values; an async waitForFunction predicate is immediately truthy.
    for(let attempt=0;;attempt++){
      if(await page.evaluate(async()=>{try{return (await api('/api/learning/run/'+auditRun)).experience_allowed;}catch{return false;}}))break;
      if(attempt>=300)throw Error('Timed out waiting for a completed learning source');
      await delay(100);
    }
    await page.evaluate(async()=>{const proposal=await api('/api/learning-proposals',{request_id:'catalog-review-'+crypto.randomUUID(),purpose:'retrospective',run_id:auditRun,agent_id:auditAgent.id,agent_revision:auditAgent.revision,instruction:'提炼便于复用的交付检查经验。'});const item=proposal.output.items.find(i=>i.kind==='EXPERIENCE');const saved=await api('/api/learning-proposals/'+proposal.id+'/deposit',{revision:proposal.revision,item_ids:[item.id]});auditRecords.experience=saved.receipt.assets[0];await loadLibrary();render();});
    const original=await page.evaluate(()=>auditAsset),records=await page.evaluate(()=>auditRecords),card=ref=>page.locator('[id="library-asset-'+ref+'"]'),control=async(ref,part)=>page.locator('#'+await page.evaluate(([r,p])=>assetControlId(r,p),[ref,part]));
    const search=page.locator('#hub-query'),status=page.locator('#hub-status');
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const ready=async()=>{await page.waitForFunction(()=>libraryPendingOperations.size===0&&!currentLibraryRead()?.pending);await settled();};
    const filter=async value=>{await status.selectOption(value,{force:true});await settled();};
    const tab=async value=>{await page.locator('#hub-tab-'+value).click();await settled();};
    const failRead=async(query='')=>{
      const pattern=u=>u.pathname==='/api/knowledge-hub'&&u.searchParams.get('query')===query;
      const handler=async route=>{
        // Avoid consuming a timer read when resubmitting the same query.
        const targeted=await page.evaluate(query=>query
          ?currentLibraryRead()?.interactive&&currentLibraryRead()?.pending&&currentLibraryRead()?.query===query
          :libraryPendingOperations.size>0&&!!state.libraryFeedback&&libraryPendingOperations.has(libraryOperationKey(state.libraryFeedback.ref)),query);
        if(!targeted)return route.continue();
        await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：目录读取不可用'})});
        await page.unroute(pattern,handler);
      };
      await page.route(pattern,handler);
    };
    const more=async ref=>{await card(ref).locator('.resource-actions-more').evaluate(e=>e.open=true);await settled();};
    const writes=[];page.on('request',r=>{if(r.method()==='POST'&&/^\/api\/(knowledge\/assets|experiences)\/[^/]+\/(review|publish|withdraw|evaluate)$/.test(new URL(r.url()).pathname))writes.push(new URL(r.url()).pathname);});
    check('知识目录同时展示各个真实资料版本和状态',await page.locator('.asset-version-card').count()===4&&await card(original.ref).locator('.pill').first().innerText()==='草稿'&&await card(original.ref).locator('.asset-subtitle').innerText().then(t=>t.includes('有效至')));
    await (await control(original.ref,'content')).click();const body=card(original.ref).locator('.asset-reading-body');
    check('展开后保留完整标题、原文换行与转义标记',await card(original.ref).locator('.asset-full-title').innerText()===original.title&&await body.innerText()===original.content.text&&await body.locator('reference').count()===0);
    await body.focus();await body.evaluate(e=>{const n=e.firstChild;document.getSelection().setBaseAndExtent(n,180,n,120);e.scrollTop=1200;});const reading=await body.evaluate(e=>({top:e.scrollTop,selection:document.getSelection().toString()}));await page.evaluate(()=>render());await settled();
    check('重绘保留正文展开、焦点、选区方向与独立滚动',await card(original.ref).locator('.asset-full-content').evaluate(e=>e.open)&&await body.evaluate((e,s)=>e===document.activeElement&&e.scrollTop===s.top&&document.getSelection().toString()===s.selection&&document.getSelection().anchorOffset===180,reading));
    await page.evaluate(()=>document.getSelection().removeAllRanges());await body.focus();await page.keyboard.press('End');await page.waitForFunction(()=>{const e=document.querySelector('.asset-full-content[open] .asset-reading-body');return e&&e.scrollTop>e.scrollHeight-e.clientHeight-3;});await settled();
    check('长正文可用键盘滚动到末尾',await body.evaluate(e=>e.scrollTop>e.scrollHeight-e.clientHeight-3));
    const setReadingOpen=open=>page.evaluate(({ref,open})=>{
      document.getElementById('library-asset-'+ref).querySelector('.asset-full-content').open=open;
    },{ref:original.ref,open});
    await setReadingOpen(false);
    await search.fill('TailNeedleCatalogUnique');await page.locator('#hub-search-submit').click();await ready();
    check('全文搜索可以命中两行预览之外的内容',await page.locator('.asset-version-card').count()===1&&await card(original.ref).isVisible());
    const failedQuery='未完成的另一次搜索',attempts=[];
    page.on('response',r=>{const url=new URL(r.url());if(url.pathname==='/api/knowledge-hub'&&url.searchParams.get('query')===failedQuery)attempts.push(r.status());});
    await search.fill(failedQuery);await failRead(failedQuery);await page.locator('#hub-search-submit').click();await ready();
    await page.locator('[data-library-search-restore]').focus();
    const cycle=await page.evaluate(()=>state.refreshCycle);
    await page.waitForFunction(last=>state.refreshCycle>last&&!state.busy,cycle);
    check('自动刷新后仍保留失败查询和上次结果恢复入口，响应 '+attempts.join(','),attempts.length===1&&attempts[0]===503&&await page.locator('[data-library-search-restore]').isVisible());
    check('刷新后焦点保留在恢复入口，状态栏如实显示目录读取失败',await page.locator('[data-library-search-restore]').evaluate(e=>e===document.activeElement)&&await page.locator('#updated').innerText().then(t=>t.includes('读取未完成')));
    check('主动搜索读取失败明确显示错误，不混用旧结果',await page.locator('.library-search-state').innerText().then(t=>t.includes('搜索未完成')&&t.includes('未完成的另一次搜索'))&&await page.locator('.asset-version-card').count()===0);
    await page.locator('[data-library-search-restore]').click();await settled();check('失败搜索可返回上次结果及原关键词',await search.inputValue()==='TailNeedleCatalogUnique'&&await card(original.ref).isVisible());
    await failRead('TailNeedleCatalogUnique');await page.locator('#hub-search-submit').click();await ready();
    await search.fill('稍后继续的输入');await page.locator('[data-library-search-retry]').click();await ready();
    check('手动重试原查询时保留后来输入的文字及搜索焦点',await card(original.ref).isVisible()&&await search.inputValue()==='稍后继续的输入'&&await search.evaluate(e=>document.activeElement===e)&&await page.evaluate(()=>state.libraryQuery==='TailNeedleCatalogUnique'));
    await search.fill('TailNeedleCatalogUnique');await failRead('TailNeedleCatalogUnique');await page.locator('#hub-search-submit').click();await ready();
    await page.locator('.topbar [data-action="refresh"]').click();await page.waitForFunction(()=>!state.pageRefresh&&!state.busy);await ready();
    check('用户主动刷新仍会恢复搜索，停留在原筛选范围',await card(original.ref).isVisible()&&await page.locator('.library-search-state').count()===0&&await search.inputValue()==='TailNeedleCatalogUnique');
    await page.locator('#library-clear-toolbar').click();await ready();await filter('PUBLISHED');check('状态筛选只显示已发布的确切版本',await page.locator('.asset-version-card').count()===1&&await card(original.id+'@1').isVisible());await filter('');
    await page.locator('#hub-tab-knowledge').focus();await page.keyboard.press('ArrowRight');await settled();check('键盘切换记忆模块并显示两类私有资料',await page.evaluate(()=>state.libraryTab==='memory'&&document.activeElement.id==='hub-tab-memory')&&await card(records.memory.ref).innerText().then(t=>t.includes('仅本人'))&&await card(records.preference.ref).isVisible());
    await tab('knowledge');
    // A background refresh replaces #content. Resolve and measure in the
    // same browser task, keeping the original visibility and size criteria.
    const measureReading=redraw=>page.evaluate(({ref,redraw})=>{
      const find=()=>document.getElementById('library-asset-'+ref).querySelector('.asset-reading-body');
      const measure=e=>({connected:e.isConnected,open:e.closest('details').open,visible:e.checkVisibility(),height:e.clientHeight,scrollHeight:e.scrollHeight,width:e.clientWidth,scrollWidth:e.scrollWidth,limit:innerHeight*.55});
      const before=find();
      if(redraw)render();
      return {previous:redraw?measure(before):null,current:measure(find())};
    },{ref:original.ref,redraw});
    const bounded=e=>e.connected&&e.open&&e.visible&&e.height>0&&e.width>0&&e.height<=e.limit&&e.scrollWidth<=e.width+2&&e.scrollHeight>e.height;
    await setReadingOpen(true);
    const snapshot=await measureReading(true);
    check('重绘后当前节点保留展开且正文可见',bounded(snapshot.current));
    await setReadingOpen(false);
    for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
        // Locator evaluation can receive an old card after a background render.
        // Read all dimensions from the live document in one synchronous task.
        const row=await page.evaluate(({ref,...args})=>{
          const card=document.getElementById('library-asset-'+ref);
          const directory=document.getElementById('library-directory'),toolbar=document.getElementById('hub-search-form');
          const widths=el=>[el.clientWidth,el.scrollWidth];
          const lines=el=>el.clientHeight/parseFloat(getComputedStyle(el).lineHeight);
          const visible=selector=>[...card.querySelectorAll(selector)].filter(el=>el.checkVisibility());
          const controls=[document.getElementById('hub-query'),document.getElementById('hub-search-submit'),
            toolbar.querySelector('.library-status-field .select-trigger')];
          return {...args,root:parseFloat(getComputedStyle(document.documentElement).fontSize),
            card:widths(card),directory:widths(directory),toolbar:widths(toolbar),
            controlBottoms:controls.map(el=>el.getBoundingClientRect().bottom),
            title:lines(card.querySelector('h3')),preview:lines(card.querySelector(':scope>.asset-preview')),
            fonts:visible('.asset-subtitle,.pill,summary,button').map(el=>parseFloat(getComputedStyle(el).fontSize)),
            actions:visible('button,summary,a').map(el=>el.getBoundingClientRect().height)};
        },{ref:original.ref,width,theme,scale});
        geometry.push(row);
        check(width+'px '+theme+' '+scale+'：两行预览、筛选和操作文字完整可读',
          row.card[0]>0&&row.title>0&&row.title<=2.05&&row.preview>0&&row.preview<=2.05&&
          row.card[1]<=row.card[0]+2&&row.directory[1]<=row.directory[0]+2&&row.toolbar[1]<=row.toolbar[0]+2&&
          Math.max(...row.controlBottoms)-Math.min(...row.controlBottoms)<=2&&
          row.fonts.length>0&&row.fonts.every(f=>f>=row.root*.8)&&row.actions.length>0&&row.actions.every(h=>h>=44));
        if(width===1024&&scale==='200%'){await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.join(output,'toolbar-'+theme+'.png')});}
        await setReadingOpen(true);await settled();
        const {current:fullReading}=await measureReading(false);row.fullReading=fullReading;
        assert.ok(bounded(fullReading),'full reading remains bounded: '+JSON.stringify({width,theme,scale,fullReading}));
        if(width===1024&&scale==='200%'){await body.evaluate(e=>e.scrollTop=0);await body.evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));await page.screenshot({path:path.join(output,'reading-'+theme+'.png')});}
        await setReadingOpen(false);
        if(width===1024&&scale==='200%'){await card(original.ref).evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(output,'directory-'+theme+'.png')});}
      }
    }
    await page.setViewportSize({width:1024,height:768});await settled();await filter('DRAFT');await failRead();await (await control(original.ref,'review')).click();await ready();
    check('审核已成功但目录刷新失败时保留真实状态和明确重读入口',await page.evaluate(ref=>libraryAssets().find(a=>a.ref===ref).status==='REVIEW',original.ref)&&await page.locator('#library-feedback').innerText().then(t=>t.includes('操作已完成')&&t.includes('本次结果已保留'))&&await page.locator('#library-feedback-refresh').isVisible()&&writes.length===1);
    check('原草稿筛选保持生效，不再展示已送审版本',await status.inputValue()==='DRAFT'&&await card(original.ref).count()===0);
    await page.locator('#library-feedback-refresh').click();await page.waitForFunction(()=>!state.libraryFeedback.refreshing&&!state.libraryFeedback.refreshError);await settled();check('重新读取只发 GET，并保留筛选与结果焦点',writes.length===1&&await status.inputValue()==='DRAFT'&&await page.evaluate(()=>document.activeElement.id==='library-feedback'));
    await page.locator('#library-feedback-locate').click();await ready();check('查看结果版本可以显式解除筛选并定位实际卡片',await card(original.ref).isVisible()&&await status.inputValue()===''&&await page.evaluate(ref=>document.activeElement.id==='library-asset-'+ref,original.ref));
    await page.evaluate(()=>render());await settled();check('包含版本符号的卡片焦点在重绘后保持且无选择器异常',await page.evaluate(ref=>document.activeElement.id==='library-asset-'+ref,original.ref));
    await page.locator('#library-feedback-close').click();await settled();check('收起反馈后仍返回对应版本',await page.evaluate(ref=>document.activeElement.id==='library-asset-'+ref,original.ref));
    await failRead();await (await control(original.ref,'publish')).click();await ready();check('发布结果在刷新失败时立即显示，旧发布版本仍保留',await card(original.ref).locator('.pill').first().innerText()==='已发布'&&await card(original.id+'@1').locator('.pill').first().innerText()==='已发布');
    await page.locator('#library-feedback-refresh').click();await page.waitForFunction(()=>!state.libraryFeedback.refreshing);await more(original.id+'@1');await failRead();await (await control(original.id+'@1','withdraw')).click();await ready();
    check('撤回指定旧版不改变新版，失败刷新仍展示两版真实状态',await card(original.id+'@1').locator('.pill').first().innerText()==='已撤回'&&await card(original.ref).locator('.pill').first().innerText()==='已发布');
    await page.locator('#library-feedback-refresh').click();await page.waitForFunction(()=>!state.libraryFeedback.refreshing);
    let release,arrived;const gate=new Promise(r=>release=r),arrival=new Promise(r=>arrived=r);await page.route('**/api/knowledge/assets/'+encodeURIComponent(records.review.ref)+'/publish*',async route=>{const response=await route.fetch();arrived();await gate;await route.fulfill({response});},{times:1});
    await (await control(records.review.ref,'publish')).click();await arrival;
    const background=await page.evaluate(async()=>{const applied=await loadLibrary({background:true});render();return applied;});
    check('发布回执未返回时后台刷新不提前切换操作',background===false);
    await settled();check('请求等待期间重绘仍禁用同一版本的操作',await (await control(records.review.ref,'publish')).isDisabled()&&await (await control(records.review.ref,'publish')).getAttribute('aria-busy')==='true');
    await search.fill('正在输入的新查询');await search.focus();release();await ready();check('迟到成功结果保留新输入和搜索焦点',await search.inputValue()==='正在输入的新查询'&&await page.evaluate(()=>document.activeElement.id==='hub-query'));
    await search.fill('');await ready();await more(records.review.ref);let releaseDialog,dialogArrived;const dialogGate=new Promise(r=>releaseDialog=r),dialogArrival=new Promise(r=>dialogArrived=r);await page.route('**/api/knowledge/assets/'+encodeURIComponent(records.review.ref)+'/withdraw*',async route=>{const response=await route.fetch();dialogArrived();await dialogGate;await route.fulfill({response});},{times:1});await (await control(records.review.ref,'withdraw')).click();await dialogArrival;
    await more(original.ref);await (await control(original.ref,'edit')).click();await page.waitForFunction(()=>document.getElementById('asset-dialog').open);releaseDialog();await ready();check('迟到操作结果不关闭正在编辑的资料，也不夺走输入焦点',await page.evaluate(()=>document.getElementById('asset-dialog').open&&document.activeElement.id==='asset-content'));
    await page.locator('#asset-dialog .dialog-foot [data-close]').click();await page.waitForFunction(()=>!document.getElementById('asset-dialog').open);
    await tab('experience');await failRead();await (await control(records.experience.ref,'evaluate')).click();await ready();check('真实离线评测成功后即使刷新失败也显示评测和发布入口',await page.evaluate(ref=>{const a=libraryAssets().find(a=>a.ref===ref);return a.status==='EVALUATED'&&a.latest_evaluation?.passed;},records.experience.ref)&&await (await control(records.experience.ref,'publish-experience')).isVisible());
    await page.locator('#library-feedback-refresh').click();await page.waitForFunction(()=>!state.libraryFeedback.refreshing);await (await control(records.experience.ref,'publish-experience')).click();await ready();check('经验明确发布后显示服务端实际发布状态',await card(records.experience.ref).locator('.pill').first().innerText()==='已发布');
    await tab('capabilities');await (await control(records.method.ref,'review')).click();await ready();check('能力方法使用相同审核反馈且不自动切换模块',await card(records.method.ref).locator('.pill').first().innerText()==='待审核'&&await page.evaluate(()=>state.libraryTab==='capabilities'));
    let releaseRoute,routeArrived;const routeGate=new Promise(r=>releaseRoute=r),routeArrival=new Promise(r=>routeArrived=r);await page.route('**/api/knowledge/assets/'+encodeURIComponent(records.method.ref)+'/publish*',async route=>{const response=await route.fetch();routeArrived();await routeGate;await route.fulfill({response});},{times:1});await (await control(records.method.ref,'publish')).click();await routeArrival;await page.evaluate(()=>navigate('agents'));await page.waitForFunction(()=>state.view==='agents'&&!state.busy);releaseRoute();await ready();check('离开目录后迟到结果不改变当前页面或打开窗口',await page.evaluate(()=>state.view==='agents'&&!document.querySelector('dialog[open]')));
    await page.evaluate(()=>navigate('library'));
    await page.waitForFunction(()=>state.view==='library'&&!state.busy&&document.getElementById('hub-tab-capabilities'));
    await tab('capabilities');await more(records.method.ref);
    const [download]=await Promise.all([page.waitForEvent('download'),card(records.method.ref).locator('a[download]').click()]);
    const exportUrl=new URL(download.url()),params=exportUrl.searchParams;
    check('已发布方法原生导出绑定精确版本、空间和本次服务启动标识',
      exportUrl.origin===url&&exportUrl.pathname==='/api/capability-methods/'+encodeURIComponent(records.method.ref)+'/skill'&&
      [...params.keys()].sort().join()==='generation,workspace_id'&&
      await page.evaluate(([workspace,generation])=>workspace===state.workspaceId&&!!generation&&
        generation===state.meta.stream_generation&&generation!==state.meta.csrf_token,[params.get('workspace_id'),params.get('generation')]));
    const zip=await fs.readFile(await download.path());
    check('能力方法可下载为含对应说明文件的技能包',download.suggestedFilename()==='capability-method.zip'&&
      zip.readUInt32LE(0)===0x04034b50&&zip.includes('method-'+records.method.id+'/SKILL.md'));
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,redraw:snapshot,errors,writes},null,2));console.log('Evidence: '+output);
  }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
