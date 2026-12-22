/* Domain directory, editor and version reuse against disposable local data. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'domain-ui-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-domains', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const waitDirectory=async()=>{await page.waitForFunction(()=>state.view==='domains'&&!state.busy&&!!$('.domain-toolbar'));await settled();};
    const closed=async()=>{await page.waitForFunction(()=>!$('#domain-dialog').open&&!state.domainEditorSaving);await settled();};
    const control=(id,part)=>page.locator('#domain-control-'+id+'-'+part),row=id=>page.locator('#domain-row-'+id);
    await page.goto(url);await page.waitForFunction(()=>state.connected&&!state.busy);
    const fixture=await page.evaluate(async()=>{
      const long={name:'跨团队业务资料审阅与长期知识沉淀领域——'+'复核与协同'.repeat(10),description:Array.from({length:8},(_,i)=>'第 '+(i+1)+' 段：对照原始业务依据、负责人和版本，核对交付材料。 <scope>\n'+('保留来源与解释。'.repeat(5))).join('\n\n')+'\nTailPurposeNeedle',work_method:Array.from({length:24},(_,i)=>'第 '+(i+1)+' 步：先核对资料与来源，然后解释判断依据，最后列出待确认事项。 <method>\n'+('根据原始材料逐项检查，不省略异常情况。'.repeat(4))).join('\n\n')+'\nTailMethodNeedle'};
      const first=await api('/api/agent-domains',long),second=await api('/api/agent-domains',{name:'团队问题梳理',description:'收集需求、识别分歧。',work_method:'整理资料后逐项核对。'}),archived=await api('/api/agent-domains',{...long,name:'已归档：'+long.name});await api('/api/agent-domains/'+archived.id+'/archive',{revision:archived.revision,archived:true});
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'领域引用验收智能体',description:'保留已选领域版本',runtime:'mock',model:'',options:{},prompt:'根据原始资料核对结论。',skills:[],mcp_servers:[],revision:0,definition,processing_domain_id:first.id,processing_domain_revision:first.revision});navigate('domains');return {first,second,archived,agent};
    });await waitDirectory();const {first,second,archived,agent}=fixture;
    check('真实目录显示可用领域、归档计数与引用数量',await page.evaluate(id=>state.domainCatalog.length===3&&filteredDomains().length===2&&state.domainCatalog.find(d=>d.id===id).agent_count===1,first.id));
    await control(first.id,'description').click();await control(first.id,'method').click();
    check('完整领域名称、用途和工作方式按原文转义展示',await row(first.id).evaluate((e,d)=>e.querySelector('#domain-control-'+d.id+'-name-reading').textContent===d.name&&e.querySelector('#domain-control-'+d.id+'-description-reading').textContent===d.description&&e.querySelector('#domain-control-'+d.id+'-method-reading').textContent===d.work_method&&!e.querySelector('scope,method'),first));
    await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    await control(first.id,'method-reading').evaluate(e=>{e.focus();getSelection().setBaseAndExtent(e.firstChild,220,e.firstChild,50);e.scrollTop=210;});const reading=await control(first.id,'method-reading').evaluate(e=>({top:e.scrollTop,window:scrollY}));await page.evaluate(()=>render());await settled();
    check('目录重绘保留工作方式选区方向、焦点与滚动',await control(first.id,'method-reading').evaluate((e,b)=>document.activeElement===e&&getSelection().anchorOffset===220&&getSelection().focusOffset===50&&e.scrollTop===b.top&&Math.abs(scrollY-b.window)<2,reading));
    await control(first.id,'method-reading').evaluate(e=>{getSelection().removeAllRanges();e.focus();});await page.keyboard.press('End');await page.waitForFunction(id=>{const e=document.getElementById('domain-control-'+id+'-method-reading');return e.scrollTop+e.clientHeight>=e.scrollHeight-2;},first.id);
    check('长工作方式可用键盘阅读至末尾',await control(first.id,'method-reading').evaluate(e=>e.scrollHeight>e.clientHeight));
    await control(first.id,'description').click();await control(first.id,'method').click();
    for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
        const g=await row(first.id).evaluate((e,args)=>{const root=parseFloat(getComputedStyle(document.documentElement).fontSize),dir=document.querySelector('.domains-page'),table=document.querySelector('.domain-table');return {...args,root,page:[document.documentElement.clientWidth,document.documentElement.scrollWidth],directory:[dir.clientWidth,dir.scrollWidth],table:[table.clientWidth,table.scrollWidth],lines:[e.querySelector('td>strong'),e.querySelector('.domain-description-preview'),e.querySelector('.domain-method-preview')].map(n=>n.clientHeight/parseFloat(getComputedStyle(n).lineHeight)),fonts:[...e.querySelectorAll('td>strong,summary,button,small')].filter(n=>n.checkVisibility()).map(n=>parseFloat(getComputedStyle(n).fontSize)),actions:[...e.querySelectorAll('button,summary')].filter(n=>n.checkVisibility()).map(n=>n.getBoundingClientRect().height)};},{width,theme,scale});
        await control(first.id,'edit').click();await settled();g.editor=await page.locator('#domain-dialog').evaluate(d=>{const rect=d.getBoundingClientRect(),footer=d.querySelector('.dialog-foot').getBoundingClientRect();return {top:rect.top,bottom:rect.bottom,width:rect.width,overflow:d.scrollWidth-d.clientWidth,footer:footer.bottom,font:parseFloat(getComputedStyle(document.getElementById('domain-save')).fontSize),input:document.getElementById('domain-name').getBoundingClientRect().width,body:d.querySelector('.dialog-body').clientHeight};});geometry.push(g);
        check(width+'px '+theme+' '+scale+'：领域信息与表单随字号放大且无横向溢出',g.page[1]<=g.page[0]+2&&g.directory[1]<=g.directory[0]+2&&g.table[1]<=g.table[0]+2&&g.lines.every(n=>n<=2.05)&&g.fonts.every(n=>n>=g.root*.8)&&g.actions.every(n=>n>=44)&&g.editor.top>=0&&g.editor.bottom<=768&&g.editor.footer<=768&&g.editor.overflow<=2&&g.editor.font>=g.root*.8&&g.editor.body>=180&&g.editor.input>=500);
        if(width===1024&&scale==='200%')await page.screenshot({path:path.join(output,'editor-'+theme+'.png')});await page.locator('#domain-dialog .dialog-foot [data-close]').click();await closed();
        if(width===1024&&scale==='200%'){await row(first.id).evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(output,'directory-'+theme+'.png')});}
      }
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    await page.locator('#domain-search').fill('TailMethodNeedle');check('搜索匹配工作方式末尾的完整内容',await page.locator('.domain-table tbody tr').count()===1);
    await control(first.id,'agents').click();await page.waitForFunction(()=>state.view==='agents'&&!state.busy);check('关联入口展示真实引用此领域的智能体',await page.evaluate(id=>state.agentDomain===id&&filteredAgents().length===1,first.id));
    await page.locator('#domain-directory-return').click();await waitDirectory();await page.waitForFunction(id=>document.activeElement.id==='domain-control-'+id+'-agents',first.id);
    check('返回领域目录恢复搜索和原关联入口',await page.locator('#domain-search').inputValue()==='TailMethodNeedle');
    await page.locator('#domain-search').fill('没有匹配的领域');await page.locator('#domain-create').click();await page.locator('#domain-save').click();
    check('空名称定位字段并关联错误说明',await page.evaluate(()=>document.activeElement.id==='domain-name'&&$('#domain-name').getAttribute('aria-invalid')==='true'&&!!$('#domain-name').dataset.validationError));
    await page.locator('#domain-name').fill('  ');await page.locator('#domain-save').click();check('纯空格名称被明确阻止',await page.evaluate(()=>document.getElementById($('#domain-name').dataset.validationError).textContent.includes('空格')));
    await page.locator('#domain-name').fill(first.name);await page.locator('#domain-method').fill('新输入保留。');await page.locator('#domain-save').click();await page.waitForFunction(()=>!state.domainEditorSaving&&$('#domain-name').getAttribute('aria-invalid')==='true');
    check('实际同名冲突定位可编辑名称并保留工作方式',await page.evaluate(()=>document.activeElement.id==='domain-name'&&!$('#domain-name').disabled&&$('#domain-method').value==='新输入保留。'&&$('#domain-method').getAttribute('aria-describedby').includes('domain-method-help')));
    await page.locator('#domain-name').fill('新建问题审阅领域');await page.locator('#domain-method').fill(first.work_method);await page.locator('#domain-method').evaluate(e=>{e.focus();e.setSelectionRange(50,220,'backward');e.scrollTop=240;});const editReading=await page.locator('#domain-method').evaluate(e=>({top:e.scrollTop,body:$('#domain-form .dialog-body').scrollTop}));
    await page.keyboard.press('Escape');await page.locator('#confirm-dialog [data-close]').first().click();await page.waitForFunction(()=>document.activeElement.id==='domain-method'&&$('#domain-method').selectionStart===50&&$('#domain-method').selectionDirection==='backward');await settled();
    check('返回领域编辑恢复选区方向和阅读位置',await page.locator('#domain-method').evaluate((e,b)=>e.selectionEnd===220&&e.scrollTop===b.top&&$('#domain-form .dialog-body').scrollTop===b.body,editReading));
    await page.locator('#domain-save').click();await closed();const created=await page.evaluate(()=>state.domainCatalog.find(d=>d.name==='新建问题审阅领域'));
    check('实际创建保留原搜索并提供定位入口',created?.revision===1&&await page.locator('#domain-search').inputValue()==='没有匹配的领域'&&await page.locator('[data-domain-locate]').count()===1);
    await page.locator('[data-domain-locate]').click();check('主动定位才清除条件并聚焦结果行',await page.evaluate(id=>document.activeElement.id==='domain-row-'+id&&state.domainQuery===''&&state.domainStatus==='active',created.id));
    await control(created.id,'edit').click();check('重新打开不残留错误且保留帮助关联',await page.evaluate(()=>!$('#domain-name').hasAttribute('aria-invalid')&&!$('#domain-name').dataset.validationError&&$('#domain-method').getAttribute('aria-describedby')==='domain-method-help'));
    await page.locator('#domain-description').fill('本地尚未保存的用途');await page.evaluate(async id=>{const current=state.domainCatalog.find(d=>d.id===id);await api('/api/agent-domains/'+id,{name:current.name,description:'另一页面更新',work_method:current.work_method,revision:current.revision});},created.id);
    await page.locator('#domain-save').click();await page.waitForFunction(()=>!state.domainEditorSaving&&!$('#domain-error').hidden);
    check('真实版本冲突保留输入并聚焦错误',await page.evaluate(()=>$('#domain-description').value==='本地尚未保存的用途'&&document.activeElement.id==='domain-error'&&!$('#domain-description').disabled));
    await page.locator('#domain-dialog .dialog-foot [data-close]').click();await page.locator('#confirm-submit').click();await closed();await page.evaluate(async()=>{await loadDomainCatalog();render();});await settled();
    await control(created.id,'edit').click();await page.locator('#domain-description').fill('请求失败后继续保留的用途');
    await page.route('**/api/agent-domains/'+created.id,route=>route.request().method()==='POST'?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'暂时无法保存，请稍后再试。'})}):route.continue());
    await page.locator('#domain-save').click();await page.waitForFunction(()=>!state.domainEditorSaving&&!$('#domain-recovery').hidden);
    check('保存失败恢复可编辑表单并保留用户内容',await page.evaluate(()=>$('#domain-description').value==='请求失败后继续保留的用途'&&!$('#domain-description').disabled&&!$('#domain-save').disabled&&document.activeElement.id==='domain-recovery'&&$('#domain-save').textContent==='核对保存结果'));
    await page.unroute('**/api/agent-domains/'+created.id);await page.locator('#domain-save').click();
    await page.waitForFunction(()=>!state.domainEditorSaving&&$('#domain-save').textContent==='重试原保存');
    check('服务错误后先只读核对，未收到原提交才允许同号重试',await page.evaluate(()=>$('#domain-dialog').open&&$('#domain-recovery').textContent.includes('暂未查到')));
    await page.locator('#domain-save').click();await closed();
    check('明确重试完成实际更新',await page.evaluate(id=>state.domainCatalog.find(d=>d.id===id).revision===3&&state.domainCatalog.find(d=>d.id===id).description==='请求失败后继续保留的用途',created.id));
    let saveRelease,saveSeen,savePosts=0;const saveGate=new Promise(r=>saveRelease=r),saveStarted=new Promise(r=>saveSeen=r);
    await page.route('**/api/agent-domains/'+created.id,async route=>{if(route.request().method()!=='POST')return route.continue();savePosts++;const response=await route.fetch();saveSeen();await saveGate;await route.fulfill({response});});
    await control(created.id,'edit').click();await page.locator('#domain-name').fill('已更新且保留页面的领域');await page.locator('#domain-save').click();await saveStarted;
    check('等待保存时冻结输入并阻止重复请求',await page.evaluate(()=>state.domainEditorSaving&&$('#domain-name').disabled&&$('#domain-save').disabled&&$('#domain-form').getAttribute('aria-busy')==='true'));
    await page.evaluate(()=>{$('#domain-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));navigate('agents');});await page.waitForFunction(()=>state.view==='agents'&&!state.busy);saveRelease();await closed();await page.unroute('**/api/agent-domains/'+created.id);
    check('迟到保存不打断新的页面导航',await page.evaluate(id=>state.view==='agents'&&state.domainCatalog.find(d=>d.id===id).name==='已更新且保留页面的领域',created.id)&&savePosts===1);
    await page.evaluate(()=>navigate('domains'));await waitDirectory();
    check('后续普通页面往返不再恢复过期的关联查询',await page.evaluate(()=>state.domainQuery===''&&!state.domainDirectoryReturn&&filteredDomains().length===3));
    // A later catalog revision must win over an earlier write response.
    let olderRelease,olderSeen;const olderGate=new Promise(r=>olderRelease=r),olderStarted=new Promise(r=>olderSeen=r);
    await page.route('**/api/agent-domains/'+created.id+'/archive',async route=>{if(route.request().headers()['x-ui-independent'])return route.continue();const response=await route.fetch();olderSeen();await olderGate;await route.fulfill({response});});
    await control(created.id,'archive').click();await page.locator('#confirm-submit').click();await olderStarted;
    await page.evaluate(async id=>{const result=await api('/api/agent-domains?include_archived=1'),latest=result.domains.find(d=>d.id===id);const response=await fetch('/api/agent-domains/'+id+'/archive',{method:'POST',headers:{'Content-Type':'application/json','X-Agent-Workspace':state.workspaceId,'X-Agent-Token':state.meta.csrf_token,'X-UI-Independent':'1'},body:JSON.stringify({revision:latest.revision,archived:false})});if(!response.ok)throw Error('fixture restore failed');await loadDomainCatalog();},created.id);
    olderRelease();await page.waitForFunction(()=>!$('#confirm-dialog').open);await page.unroute('**/api/agent-domains/'+created.id+'/archive');await settled();
    check('迟到旧响应不覆盖更高版本或留下过时归档结果',await page.evaluate(id=>state.domainCatalog.find(d=>d.id===id).revision===6&&!state.domainCatalog.find(d=>d.id===id).archived&&state.domainFeedback?.id!==id,created.id));
    // A canceled confirmation may be reused while its already-accepted request is pending.
    // Split submission from receipt. A real background read can already
    // see a committed archive and correctly remove it from the active list.
    let release,seen,submit,committed,posts=0;
    const gate=new Promise(r=>release=r),started=new Promise(r=>seen=r);
    const accept=new Promise(r=>submit=r),saved=new Promise(r=>committed=r);
    await page.route('**/api/agent-domains/'+first.id+'/archive',async route=>{
      posts++;seen();await accept;
      const response=await route.fetch();
      committed(response.status());await gate;await route.fulfill({response});
    });
    await control(first.id,'archive').click();await settled();
    const confirm=await page.locator('#confirm-dialog').evaluate(d=>({height:d.getBoundingClientRect().height,footer:d.querySelector('.dialog-foot').getBoundingClientRect().bottom,overflow:d.scrollHeight-d.clientHeight,name:d.querySelector('.domain-archive-name').textContent}));
    check('长名称归档确认完整可读且操作保持可见',confirm.name===first.name&&confirm.height<=736&&confirm.footer<=768&&confirm.overflow<=2);await page.screenshot({path:path.join(output,'archive-confirm.png')});
    await page.locator('#confirm-submit').click();await started;await page.locator('#confirm-dialog [data-close]').first().click();await page.waitForFunction(()=>!$('#confirm-dialog').open);await page.evaluate(()=>render());await settled();
    check('关闭确认并重绘后同一领域仍显示操作等待',await control(first.id,'archive').isDisabled()&&await control(first.id,'archive').getAttribute('aria-busy')==='true');
    submit();assert.equal(await saved,200);
    await page.evaluate(()=>requestPageRefresh());await waitDirectory();
    check('归档已落库时刷新可用目录，不保留过期的可用记录',await row(first.id).count()===0&&
      await page.evaluate(id=>state.domainCatalog.find(d=>d.id===id)?.archived,first.id));
    await page.locator('#domain-status-archived').click();
    check('回执抵达前已归档目录也阻止重复恢复',await control(first.id,'archive').innerText()==='恢复'&&
      await control(first.id,'archive').isDisabled()&&await control(first.id,'archive').getAttribute('aria-busy')==='true'&&posts===1);
    await page.locator('#domain-status-active').click();
    await control(second.id,'edit').click();await page.locator('#domain-description').fill('新编辑不受之前操作影响');await page.locator('#domain-dialog .dialog-foot [data-close]').click();
    release();await page.waitForFunction(id=>state.domainFeedback?.id===id&&!domainArchivePending.has(domainArchiveKey(id)),first.id);await settled();await page.unroute('**/api/agent-domains/'+first.id+'/archive');
    check('归档迟到响应不关闭后来打开的放弃确认',await page.evaluate(()=>$('#confirm-dialog').open&&$('#confirm-title').textContent.includes('放弃领域')&&$('#domain-dialog').open&&$('#domain-description').value==='新编辑不受之前操作影响'&&!$('#confirm-submit').disabled)&&posts===1);
    await page.locator('#confirm-submit').click();await closed();await page.locator('[data-domain-locate]').click();
    check('归档后的关联智能体仍保留原领域版本',await page.evaluate(async({id,agentId})=>{const saved=await api('/api/agents/'+agentId);return saved.processing_domain.id===id&&saved.processing_domain.revision===1;},{id:first.id,agentId:agent.id}));
    await control(first.id,'archive').click();await page.locator('#confirm-submit').click();await page.waitForFunction(id=>!state.domainCatalog.find(d=>d.id===id).archived,first.id);await page.waitForFunction(()=>!$('#confirm-dialog').open);await settled();
    check('恢复保留已归档筛选并允许明确定位',await page.evaluate(()=>state.domainStatus==='archived'&&!!$('[data-domain-locate]')));
    await page.locator('[data-domain-locate]').click();await control(first.id,'edit').click();await page.locator('#domain-description').fill('更新后的领域用途，供后续智能体选用。');await page.locator('#domain-save').click();await closed();
    check('更新领域创建新版本且保持已有引用版本',await page.evaluate(async({id,agentId})=>{const current=state.domainCatalog.find(d=>d.id===id),saved=await api('/api/agents/'+agentId);return current.revision===4&&saved.processing_domain.revision===1;},{id:first.id,agentId:agent.id}));
    await control(first.id,'use').click();await page.waitForFunction(()=>$('#agent-dialog').open&&!state.agentOpening&&!state.agentModelLoading&&state.agentProcessingDomain?.revision===4);await settled();
    check('从领域创建智能体采用最新已保存版本',await page.evaluate(id=>state.agentProcessingDomain.id===id&&state.agentSelectedDomain===id&&$('#agent-domain-version').textContent.includes('v4'),first.id));
    await page.locator('#agent-name').fill('领域往返保留的智能体名称');await page.locator('[data-manage-domains]').click();
    // The directory is already mounted behind the editor while its catalog is loading.
    await page.locator('#agent-dialog').waitFor({state:'hidden'});await waitDirectory();
    check('管理领域保留未保存的智能体配置',await page.evaluate(()=>!!domainManagementSession()&&!$('#agent-dialog').open&&$('#agent-name').value==='领域往返保留的智能体名称'));
    await control(second.id,'use').click();await page.waitForFunction(()=>$('#agent-dialog').open&&!state.domainManagementReturning);await settled();
    check('选用并返回保留智能体输入且切换领域',await page.evaluate(id=>state.agentProcessingDomain.id===id&&$('#agent-name').value==='领域往返保留的智能体名称'&&!state.domainManagementReturn,second.id));
    check('浏览器无未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));console.log('Evidence: '+output);
  }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

