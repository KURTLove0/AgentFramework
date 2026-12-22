/* Skill lifecycle and reading in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-directory-'));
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
    const context = await browser.newContext({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => state.connected && !state.busy);

    await page.evaluate(async()=>{
      window.auditSkills=[];
      for(let i=0;i<5;i++){
        const folder='cross-team-project-delivery-and-evidence-review-package-'+(i+1),description=(i?'项目交付核对。':'第一段说明 <draft>。\n\n'+('逐项核对项目风险、负责人和材料来源。'.repeat(38))+' 唯一检索标记：完整说明尾部。');
        const files={'SKILL.md':{encoding:'utf-8',content:'---\nname: '+folder+'\ndescription: '+JSON.stringify(description)+'\n---\n\n# 交付复核\n核对材料。'}};
        let s=await api('/api/skills',{folder,files,revision:0,request_id:'skill-save-'+crypto.randomUUID()});
        if(i!==1)s=await api('/api/skills/'+s.id+'/publish',{revision:s.revision,version:s.version});
        if(i===0){files['SKILL.md'].content+='\n更多核对。';s=await api('/api/skills/'+s.id,{folder,files,revision:s.revision,request_id:'skill-save-'+crypto.randomUUID()});}
        if(i===3)s=await api('/api/skills/'+s.id+'/withdraw',{revision:s.revision,version:s.version});
        if(i===4)s=await api('/api/skills/'+s.id+'/archive',{revision:s.revision,version:s.version});
        auditSkills.push(s);
      }
      navigate('skills');
    });await page.waitForFunction(()=>!state.busy&&!!document.querySelector('.skill-card'));

    const ids=await page.evaluate(()=>auditSkills.map(s=>s.id)),card=i=>page.locator('#skill-card-'+ids[i]),control=(i,part)=>page.locator('#skill-control-'+ids[i]+'-'+part),search=page.locator('#skill-search'),filter=page.locator('#skill-filter');
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const ready=async()=>{await page.waitForFunction(()=>skillPendingOperations.size===0);await settled();};
    const picker=page.locator('#skill-filter-picker'),options=page.locator('#skill-filter-options');
    const selectFilter=async value=>{
      if(await filter.inputValue()===value)return;
      const label=await filter.locator('option[value="'+value+'"]').innerText();
      await picker.click();
      await options.getByRole('option',{name:label,exact:true}).click();
      await settled();assert.equal(await filter.inputValue(),value);
    };
    const all=async()=>{await selectFilter('all');await search.fill('cross-team-project');await settled();};
    const visibleIDs=()=>page.locator('.skill-card').evaluateAll(es=>es.map(e=>e.id.replace('skill-card-','')));
    const confirm=page.locator('#confirm-dialog'),submit=page.locator('#confirm-submit');
    const openVersions=async i=>{if(!(await card(i).locator('.skill-versions').evaluate(e=>e.open)))await control(i,'versions').click();};
    // The 1.5 s background poll also requests the catalog. Arm the fault
    // only when the operation has committed, before delivering its receipt.
    const failCatalogAfter=async(index,operation)=>{
      await page.route(url=>url.pathname==='/api/skills/'+ids[index]+'/'+operation,async route=>{
        assert.equal(route.request().method(),'POST');
        const response=await route.fetch();
        if(response.ok())await page.route(url=>url.pathname==='/api/skills',read=>{
          assert.equal(read.request().method(),'GET');
          return read.fulfill({status:503,json:{error:'测试注入：目录读取暂不可用'}});
        },{times:1});
        await route.fulfill({response});
      },{times:1});
      // Exercise the competing read deterministically before the click.
      await page.evaluate(()=>loadSkills());
    };
    const writes=[];page.on('request',r=>{if(r.method()==='POST'&&/\/api\/skills\/[^/]+\/(publish|withdraw|archive|restore)$/.test(new URL(r.url()).pathname))writes.push({path:new URL(r.url()).pathname,body:r.postDataJSON()});});
    await all();
    check('五个真实技能包分别展示可选用、待发布、暂无可用版本和归档状态',await visibleIDs().then(a=>a.length===5)&&await card(0).locator('.pill').first().innerText()==='可选用 v1'&&await card(1).locator('.pill').first().innerText()==='待发布'&&await card(3).locator('.pill').first().innerText()==='暂无可用版本'&&await card(4).locator('.pill').first().innerText()==='已归档');
    check('已有发布版与最新草稿明确区分，归档卡片直接提供恢复',await card(0).locator('.skill-availability').innerText().then(t=>t.includes('最新 v2')&&t.includes('草稿')&&t.includes('可选用 v1'))&&await control(4,'restore').isVisible()&&await card(4).locator('[data-skill-edit],[data-skill-operation="publish"]').count()===0);
    await openVersions(0);
    const [download]=await Promise.all([page.waitForEvent('download'),control(0,'export').click()]);
    const exportUrl=new URL(download.url()),params=exportUrl.searchParams;
    check('技能包原生导出绑定最新草稿版本、空间和本次服务启动标识',
      exportUrl.origin===url&&exportUrl.pathname==='/api/skills/'+ids[0]+'/export'&&params.get('version')==='2'&&
      [...params.keys()].sort().join()==='generation,version,workspace_id'&&
      await page.evaluate(([workspace,generation])=>workspace===state.workspaceId&&!!generation&&
        generation===state.meta.stream_generation&&generation!==state.meta.csrf_token,[params.get('workspace_id'),params.get('generation')]));
    const zip=await fs.readFile(await download.path());
    check('导出的技能包包含技能说明文件',download.suggestedFilename()===await page.evaluate(()=>auditSkills[0].name+'.zip')&&
      zip.readUInt32LE(0)===0x04034b50&&zip.includes('SKILL.md'));
    await control(0,'versions').click();
    await control(0,'description').click();
    check('完整说明保留原文、换行和完整名称，标记按文本显示',await card(0).locator('.skill-full-description>p').last().innerText().then(t=>t.includes('\n\n')&&t.includes('<draft>')&&t.includes('完整说明尾部'))&&await card(0).locator('.skill-full-name').innerText().then(t=>t.endsWith('package-1'))&&await card(0).locator('draft').count()===0);
    await control(0,'description').focus();const top=await page.evaluate(()=>scrollY);await page.evaluate(()=>render());await settled();
    check('目录重绘保留完整说明展开、焦点与阅读位置',await card(0).locator('.skill-full-description').evaluate(e=>e.open)&&await page.evaluate(id=>document.activeElement?.id==='skill-control-'+id+'-description',ids[0])&&Math.abs(await page.evaluate(()=>scrollY)-top)<2);
    await search.fill('完整说明尾部');await settled();check('搜索能命中预览之外的完整说明',await visibleIDs().then(a=>a.length===1&&a[0]===ids[0]));
    await all();await selectFilter('published');check('可用筛选包含有旧发布版的新草稿，排除撤回与归档',await visibleIDs().then(a=>a.length===2&&a.includes(ids[0])&&a.includes(ids[2])));
    await selectFilter('draft');check('草稿筛选按最新版本筛选，同时保留旧发布版信息',await visibleIDs().then(a=>a.length===2&&a.includes(ids[0])&&a.includes(ids[1])));
    await selectFilter('archived');check('归档筛选只保留可恢复的包',await visibleIDs().then(a=>a.length===1&&a[0]===ids[4]));
    await search.fill('no-matching-skill');await settled();await page.locator('.resource-empty [data-skill-clear]').click();await settled();check('无结果清除筛选恢复目录并回到搜索框',await search.inputValue()===''&&await filter.inputValue()==='all'&&await page.evaluate(()=>document.activeElement?.id==='skill-search'));
    await all();await card(0).locator('.skill-full-description').evaluate(e=>e.open=false);
    for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();await openVersions(0);
        const row=await card(0).evaluate((e,args)=>{
          const root=parseFloat(getComputedStyle(document.documentElement).fontSize),p=e.querySelector('.skill-description'),title=e.querySelector('h2'),dir=document.getElementById('skill-directory'),controls=document.getElementById('skill-directory-controls'),version=e.querySelector('.skill-versions');
          return {...args,root,width:e.clientWidth,scroll:e.scrollWidth,preview:p.clientHeight/parseFloat(getComputedStyle(p).lineHeight),name:title.clientHeight/parseFloat(getComputedStyle(title).lineHeight),directory:[dir.clientWidth,dir.scrollWidth],controls:[controls.clientWidth,controls.scrollWidth],text:[...e.querySelectorAll('.skill-card-identity small,.skill-full-description>summary,.skill-availability,.skill-versions>summary,.skill-versions button')].filter(x=>x.checkVisibility()).map(x=>parseFloat(getComputedStyle(x).fontSize)),hash:[...version.querySelectorAll('small,.section-count')].map(x=>parseFloat(getComputedStyle(x).fontSize)),actions:[...e.querySelectorAll('button,a,summary')].filter(x=>x.checkVisibility()).map(x=>{const r=x.getBoundingClientRect(),card=e.getBoundingClientRect();return {height:r.height,inside:r.left>=card.left&&r.right<=card.right};})};
        },{width,theme,scale});geometry.push(row);
        check(width+'px '+theme+' '+scale+'：两行预览、完整管理操作与辅助文字可读',row.preview<=2.05&&row.name<=2.05&&row.scroll<=row.width+2&&row.directory[1]<=row.directory[0]+2&&row.controls[1]<=row.controls[0]+2&&row.text.every(f=>f>=row.root*.8)&&row.hash.every(f=>f>=row.root*.75)&&row.actions.every(a=>a.height>=44&&a.inside));
        if(width===1024&&scale==='200%'){await card(0).locator('.skill-versions').evaluate(e=>e.open=false);await card(0).evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(output,'directory-large-'+theme+'.png')});}
      }
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();await all();
    // Hold a real keyboard choice across a poll that observes another tab's
    // new skill. Its name deliberately falls outside the five fixture matches.
    const peer=await context.newPage();
    peer.on('pageerror',error=>errors.push(error.message));
    try{
      await peer.goto(url+'/#/skills');
      await peer.waitForFunction(()=>state.connected&&!state.busy&&!!document.getElementById('skill-filter'));
      await page.bringToFront();
      await picker.press('Enter');await options.waitFor();await page.keyboard.press('End');await settled();
      const choosingArchived=()=>page.evaluate(()=>{
        const list=document.getElementById('skill-filter-options'),button=document.getElementById('skill-filter-picker');
        const active=document.getElementById(list?.getAttribute('aria-activedescendant'));
        return document.activeElement===list&&button?.getAttribute('aria-expanded')==='true'&&
          active?.textContent==='已归档'&&document.getElementById('skill-filter').value==='all';
      });
      check('键盘移到已归档时只高亮选项，暂不改变当前筛选',await choosingArchived());
      const added=await peer.evaluate(async()=>{
        const folder='catalog-poll-change',files={'SKILL.md':{encoding:'utf-8',content:'---\nname: '+folder+'\ndescription: 验证目录同步\n---\n\n查看项目进度。'}};
        return (await api('/api/skills',{folder,files,revision:0,request_id:'skill-save-'+crypto.randomUUID()})).id;
      });
      await page.waitForFunction(id=>!state.busy&&state.skills?.some(s=>s.id===id),added);
      await settled();
      await page.screenshot({path:path.join(output,'directory-keyboard-after-poll.png')});
      check('另一页新增技能后自然刷新保留展开的菜单、键盘焦点和待确认选择',await choosingArchived());
      await page.keyboard.press('Enter');await settled();
      check('刷新后回车应用归档筛选，搜索词不变且焦点回到筛选按钮',
        await filter.inputValue()==='archived'&&await search.inputValue()==='cross-team-project'&&
        await picker.evaluate(e=>e===document.activeElement&&e.getAttribute('aria-expanded')==='false')&&
        await visibleIDs().then(a=>a.length===1&&a[0]===ids[4]));
      await selectFilter('all');await search.fill('catalog-poll-change');await settled();
      check('确认选择后可搜索到另一页刚刚新增的技能',await visibleIDs().then(a=>a.length===1&&a[0]===added));
      await all();
    }finally{await peer.close();}
    await control(1,'view').click();await page.waitForFunction(()=>document.getElementById('skill-editor-dialog').open&&!state.skillOpening);await page.locator('#skill-editor-dialog .dialog-foot [data-close]').click();await page.waitForFunction(id=>document.activeElement?.id==='skill-control-'+id+'-view',ids[1]);
    check('查看技能后关闭返回原目录操作',true);
    await failCatalogAfter(1,'publish');await control(1,'publish').click();await ready();
    check('发布已成功但目录读取失败时保留真实结果和重读入口',await card(1).locator('.pill').first().innerText()==='可选用 v1'&&await page.locator('#skill-feedback').innerText().then(t=>t.includes('操作已完成')&&t.includes('本次结果已保留'))&&await page.locator('#skill-feedback-refresh').isVisible()&&writes.length===1);
    await page.locator('#skill-feedback-refresh').click();await page.waitForFunction(()=>!state.skillFeedback.refreshing&&!state.skillFeedback.refreshError);await settled();
    check('重新读取目录只发 GET，焦点落在已确认结果',writes.length===1&&await page.evaluate(()=>document.activeElement?.id==='skill-feedback'));
    await page.locator('#skill-feedback-close').click();await page.waitForFunction(id=>document.activeElement?.id==='skill-card-'+id,ids[1]);check('收起结果后返回对应技能卡片',true);
    await all();await openVersions(1);await control(1,'archive').click();await page.waitForFunction(()=>document.getElementById('confirm-dialog').open);await page.evaluate(()=>render());await confirm.locator('[data-close]').first().click();await page.waitForFunction(id=>document.activeElement?.id==='skill-control-'+id+'-archive',ids[1]);
    check('取消归档在目录重绘后仍返回原按钮，未发请求',writes.length===1);
    await control(1,'archive').click();await submit.click();await page.waitForFunction(()=>!document.getElementById('confirm-dialog').open&&skillPendingOperations.size===0);await settled();
    check('确认归档后显示实际归档结果并将焦点移到结果',await card(1).locator('.pill').first().innerText()==='已归档'&&await filter.inputValue()==='archived'&&await page.evaluate(()=>document.activeElement?.id==='skill-feedback'));
    await control(1,'restore').click();await ready();check('恢复操作直接可达，恢复后编辑和已发布版本重新可用',await card(1).locator('.pill').first().innerText()==='可选用 v1'&&await control(1,'edit').isVisible()&&await page.evaluate(()=>document.activeElement?.id==='skill-feedback'));
    await all();await openVersions(0);await control(0,'withdraw-1').click();await failCatalogAfter(0,'withdraw');await submit.click();await page.waitForFunction(()=>!document.getElementById('confirm-dialog').open&&skillPendingOperations.size===0);await settled();
    check('撤回旧版后即使刷新失败，也保留最新 v2 草稿而非退回 v1',await page.evaluate(id=>{const s=state.skills.find(s=>s.id===id);return s.version===2&&s.status==='DRAFT'&&s.versions.find(v=>v.version===1).status==='WITHDRAWN';},ids[0])&&await card(0).locator('.pill').first().innerText()==='待发布'&&await page.locator('#skill-feedback-refresh').isVisible());
    await page.locator('#skill-feedback-refresh').click();await page.waitForFunction(()=>!state.skillFeedback.refreshing&&!state.skillFeedback.refreshError);
    check('旧发布版撤回后保留历史内容且不再可绑定',await page.evaluate(async id=>{const old=await api('/api/skills/'+id+'?version=1');return old.status==='WITHDRAWN'&&old.package.files['SKILL.md'].content.includes('交付复核');},ids[0]));
    await all();await openVersions(2);await control(2,'archive').click();
    await page.evaluate(async id=>{const s=await api('/api/skills/'+id),files=Object.fromEntries(Object.entries(s.package.files).map(([p,f])=>[p,{encoding:f.encoding,content:f.content}]));files['SKILL.md'].content+='\n新版本';await api('/api/skills/'+id,{folder:s.name,files,revision:s.revision,request_id:'skill-save-'+crypto.randomUUID()});await loadSkills();render();},ids[2]);await submit.click();await page.waitForFunction(()=>!document.getElementById('confirm-error').hidden);
    check('确认期间版本已变化时沿用原修订号，阻止对新版误操作',writes.at(-1).body.revision===2&&writes.at(-1).body.version===1&&await page.evaluate(id=>state.skills.find(s=>s.id===id).version===2&&!state.skills.find(s=>s.id===id).archived,ids[2])&&await page.locator('#confirm-error').innerText().then(t=>t.includes('已更新')));
    await confirm.locator('[data-close]').first().click();await page.waitForFunction(()=>!document.getElementById('confirm-dialog').open);
    let release,arrived;const gate=new Promise(r=>release=r),arrival=new Promise(r=>arrived=r);const postPattern='**/api/skills/'+ids[2]+'/publish*';
    await page.route(postPattern,async route=>{const response=await route.fetch();arrived();await gate;await route.fulfill({response});},{times:1});
    await control(2,'publish').click();await arrival;
    await page.evaluate(async()=>{await loadSkills();render();});await settled();
    check('后台已读取发布版，操作回执到达前保留原版本和具体进度',
      await page.evaluate(id=>state.skills.find(s=>s.id===id).status==='PUBLISHED',ids[2])&&
      await card(2).locator('[data-skill-progress]').innerText()==='正在发布 v2…'&&await control(2,'publish').innerText()==='发布 v2');
    check('请求处理中目录重绘仍保持操作禁用与忙碌状态',await control(2,'publish').isDisabled()&&await control(2,'publish').getAttribute('aria-busy')==='true');
    await search.fill('package-4');await search.focus();release();await ready();
    check('等待期间修改筛选，迟到结果保留新关键词和输入焦点',await search.inputValue()==='package-4'&&await page.evaluate(()=>document.activeElement?.id==='skill-search')&&await visibleIDs().then(a=>a.length===1&&a[0]===ids[3]));
    await all();
    check('回执到达后切换至已确认版本，清除处理中提示',!await control(2,'publish').count()&&!await card(2).locator('[data-skill-progress]').isVisible()&&await card(2).locator('.pill').first().innerText()==='可选用 v2');
    await openVersions(1);let releaseOld,oldArrived;const oldGate=new Promise(r=>releaseOld=r),oldReady=new Promise(r=>oldArrived=r);
    await page.route('**/api/skills/'+ids[1]+'/archive*',async route=>{const response=await route.fetch();oldArrived();await oldGate;await route.fulfill({response});},{times:1});
    await control(1,'archive').click();await submit.click();await oldReady;await confirm.locator('[data-close]').first().click();await page.waitForFunction(()=>!document.getElementById('confirm-dialog').open);
    await openVersions(2);await control(2,'withdraw-2').click();const newTitle=await page.locator('#confirm-title').innerText();releaseOld();await ready();
    check('关闭旧确认后新开另一次确认，不被迟到结果关闭或改写',await confirm.isVisible()&&await page.locator('#confirm-title').innerText()===newTitle&&await submit.isEnabled());
    await confirm.locator('[data-close]').first().click();await page.waitForFunction(()=>!document.getElementById('confirm-dialog').open);
    await all();await openVersions(2);let releaseRoute,routeArrived;const routeGate=new Promise(r=>releaseRoute=r),routeReady=new Promise(r=>routeArrived=r);
    await page.route('**/api/skills/'+ids[2]+'/archive*',async route=>{const response=await route.fetch();routeArrived();await routeGate;await route.fulfill({response});},{times:1});
    await control(2,'archive').click();await submit.click();await routeReady;await confirm.locator('[data-close]').first().click();await page.evaluate(()=>navigate('agents'));await page.waitForFunction(()=>state.view==='agents'&&!state.busy);releaseRoute();await ready();
    check('离开技能目录后旧结果不会改变当前页面或打开对话框',await page.evaluate(()=>state.view==='agents'&&!document.querySelector('dialog[open]')));
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors,writes},null,2));console.log('Evidence: '+output);
  }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

