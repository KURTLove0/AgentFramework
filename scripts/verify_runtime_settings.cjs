/* Runtime settings with a disposable database and synthetic CLI directories. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'runtime-settings-'));
  const longName='项目材料分析与交付核验模型——'+'完整模型名称'.repeat(18),modelId=id=>id+'-'+('project-evidence-'.repeat(6))+'model',catalog=id=>({provider:id,source:'本地验收模型目录',fetched_at:Date.now()/1000,models:[{id:modelId(id),name:longName,efforts:['low','medium','high'],default_effort:'medium'},{id:id+'-model-b',name:'备用交付分析模型',efforts:['low','medium','high'],default_effort:'medium'}]});
  // Exercise the real model-membership check without launching installed CLIs.
  const testServer = 'import json,sys\nfrom agent_framework.model_catalog import ModelCatalog\nfixtures=json.loads(sys.argv.pop(1))\nModelCatalog._codex=staticmethod(lambda:fixtures["codex"]["models"])\nModelCatalog._cursor=staticmethod(lambda:fixtures["cursor"]["models"])\nModelCatalog._qoder=staticmethod(lambda:fixtures["qoder"]["models"])\nfrom agent_framework.cli import main\nmain()';
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-c', testServer, JSON.stringify(Object.fromEntries(['codex','cursor','qoder'].map(id=>[id,catalog(id)]))), '--data-dir', path.join(output, 'data'), '--tenant', 'ui-runtime-settings', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    let modelFailure=null,modelGate=null,detectGate=null;const modelReads=[],detections=[];
    await page.route('**/api/runtime-config/models?*',async route=>{const id=new URL(route.request().url()).searchParams.get('provider');modelReads.push(id);if(modelFailure===id){modelFailure=null;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：模型目录暂不可读'})});return;}if(modelGate?.provider===id){const gate=modelGate;modelGate=null;gate.arrive();await gate.wait;}await route.fulfill({contentType:'application/json',body:JSON.stringify(catalog(id))});});
    await page.route('**/api/runtime-config/detect*',async route=>{const {provider}=route.request().postDataJSON();detections.push(provider);if(detectGate){const gate=detectGate;detectGate=null;gate.arrive();await gate.wait;}await route.fulfill({contentType:'application/json',body:JSON.stringify({provider,ok:false,installed:false,version:null,message:'本地验证：未找到可用的 CLI。'+('请检查安装位置和终端登录状态。'.repeat(70))})});});
    await page.goto(url);await page.waitForFunction(()=>state.connected&&!state.busy);
    const baseline=await page.evaluate(async ids=>{const cfg=await api('/api/runtime-config'),profiles=Object.fromEntries(['codex','cursor','qoder'].map(id=>[id,{model:ids[id],timeout:60,max_attempts:2,...(id==='codex'?{reasoning_effort:'medium'}:{})}]));const packet=await api('/api/runtime-config',{revision:cfg.settings.revision,default_runtime:'mock',profiles,request_id:crypto.randomUUID()});state.runtimeProvider='codex';navigate('runtimes');return packet.settings;},Object.fromEntries(['codex','cursor','qoder'].map(id=>[id,modelId(id)])));
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const ready=async()=>{await page.waitForFunction(()=>state.view==='runtimes'&&!state.busy&&runtimeSettingsEditor&&!runtimeSettingsEditor.busy&&!state.runtimeSaving&&!Object.keys(state.modelRequests||{}).length&&![...document.querySelectorAll('#runtime-form select')].some(s=>s.runtimeModelLoading));await settled();};
    const provider=async id=>{await page.locator('#runtime-provider').selectOption(id,{force:true});await ready();};
    const advanced=async id=>{await page.locator('#'+id+'-runtime-advanced').evaluate(e=>e.open=true);await settled();};
    const gate=()=>{let release,arrive;return {wait:new Promise(r=>release=r),arrived:new Promise(r=>arrive=r),release,arrive};};
    const readGate=async()=>{const g=gate();let finish;g.finished=new Promise(r=>finish=r);await page.route(u=>u.pathname==='/api/runtime-config',async route=>{if(route.request().method()!=='GET'){await route.fallback();return;}const response=await route.fetch();g.arrive();await g.wait;await route.fulfill({response});finish();},{times:1});return g;};
    const configWrites=[];page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/runtime-config')configWrites.push(r.postDataJSON());});
    await ready();check('打开实际配置并将模型置于主要编辑区域',await page.locator('#codex-model').inputValue()===baseline.profiles.codex.model&&await page.locator('#codex-runtime-advanced').evaluate(e=>!e.open)&&await page.locator('.runtime-login').first().evaluate(e=>!e.open));
    for(const theme of ['light','dark'])for(const scale of [100,200])for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});await page.evaluate(([t,s])=>{document.documentElement.dataset.theme=t;document.documentElement.style.fontSize=s+'%';},[theme,scale]);await settled();await page.evaluate(()=>window.scrollTo(0,0));
      const g=await page.evaluate(()=>{const form=$('#runtime-form'),m=$('#codex-model-picker'),f=$('#runtime-form-foot'),root=parseFloat(getComputedStyle(document.documentElement).fontSize),rect=e=>e.getBoundingClientRect().toJSON();return {layout:form.dataset.runtimeLayout,form:rect(form),model:rect(m),footer:rect(f),root,overflow:document.documentElement.scrollWidth-innerWidth,fonts:[$('#runtime-save-state-title'),$('#runtime-save'),$('.runtime-choice-head strong')].map(e=>parseFloat(getComputedStyle(e).fontSize)),selector:rect(form.dataset.runtimeLayout==='wide'?$('.runtime-selector'):$('#runtime-provider-picker')),actions:[...form.querySelectorAll('.runtime-editor-actions button,#runtime-form-foot button')].filter(e=>e.checkVisibility()).map(rect)};});geometry.push({theme,scale,width,...g});
      check(`${theme} ${width}px / ${scale}%：模型在首屏可见且字号与保存操作一致`,g.overflow<=1&&g.model.width>=400&&g.model.top>=0&&g.model.bottom<=g.footer.top&&g.footer.bottom<=768&&g.fonts.every(n=>n>=g.root*.8)&&g.actions.every(r=>r.height>=44)&&g.selector.width>0);
      if(width===1024&&scale===200)await page.screenshot({path:path.join(output,'settings-'+theme+'.png')});
    }
    await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();await page.locator('#runtime-provider-codex').focus();await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    check('布局收起侧栏时焦点转到可见的运行时选择器',await page.locator('#runtime-provider-picker').evaluate(e=>e===document.activeElement&&e.checkVisibility()));
    await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();check('布局恢复侧栏后焦点返回对应运行时',await page.locator('#runtime-provider-codex').evaluate(e=>e===document.activeElement&&e.checkVisibility()));
    await page.setViewportSize({width:1024,height:768});await settled();await page.locator('#runtime-provider-picker').focus();await page.keyboard.press('End');await page.keyboard.press('Enter');await ready();check('紧凑选择器支持键盘切换运行时',await page.evaluate(()=>state.runtimeProvider==='qoder')&&await page.locator('[data-runtime-fields="qoder"]').isVisible());await provider('codex');
    await page.locator('#codex-model-details>summary').click();const description=page.locator('#codex-model-description');check('长模型名称和完整标识可直接展开核对',await description.innerText()===longName+' · '+modelId('codex'));
    await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();await description.focus();await page.keyboard.press('End');await page.waitForFunction(()=>{const e=$('#codex-model-description');return e.scrollTop>=e.scrollHeight-e.clientHeight-2;});check('完整模型名称可用键盘独立滚动',await description.evaluate(e=>e.scrollHeight>e.clientHeight&&e.scrollTop>0));
    await page.locator('#codex-model-details').evaluate(e=>e.open=false);await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();await advanced('codex');await page.locator('#codex-timeout').fill('0');await page.locator('#codex-runtime-advanced').evaluate(e=>e.open=false);await provider('cursor');await page.locator('#runtime-save').click();await ready();
    check('隐藏参数错误自动切换运行时并展开定位',await page.evaluate(()=>state.runtimeProvider==='codex')&&await page.locator('#codex-runtime-advanced').evaluate(e=>e.open)&&await page.locator('#codex-timeout').evaluate(e=>e===document.activeElement&&e.getAttribute('aria-invalid')==='true')&&configWrites.length===0);
    check('错误信息就近出现且输入不被底栏遮挡',await page.locator('#codex_timeout-error').isVisible()&&await page.locator('#codex-timeout').evaluate(e=>{const r=e.getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===e;}));
    await page.locator('#codex-timeout').fill('90.5');await settled();check('修正参数清除对应错误提示',await page.locator('#codex_timeout-error').count()===0&&await page.locator('#codex-timeout').getAttribute('aria-invalid')===null);
    await provider('cursor');await advanced('cursor');await page.locator('#cursor-timeout').fill('75');await provider('qoder');await advanced('qoder');await page.locator('#qoder-timeout').fill('80');await page.locator('#default-runtime').selectOption('cursor',{force:true});await provider('codex');await page.locator('#codex-model').selectOption('codex-model-b',{force:true});await settled();
    check('跨运行时编辑保留各自输入并标注未保存数量',await page.locator('#runtime-save-state-title').innerText()==='5 项未保存修改'&&await page.locator('#runtime-provider option[value="cursor"]').innerText().then(t=>t.includes('1 项未保存'))&&await page.locator('#codex-timeout').inputValue()==='90.5');
    await page.locator('#codex-runtime-advanced').evaluate(e=>e.open=false);await page.locator('#runtime-review-changes').click();await page.locator('#runtime-change-codex_timeout').click();await settled();check('修改清单入口能展开对应参数并返回字段',await page.locator('#codex-runtime-advanced').evaluate(e=>e.open)&&await page.locator('#codex-timeout').evaluate(e=>e===document.activeElement));
    await page.locator('#runtime-save').click();await ready();const saved=await page.evaluate(async()=> (await api('/api/runtime-config')).settings);
    check('实际保存所有运行时为同一新配置版本',saved.revision===baseline.revision+1&&saved.default_runtime==='cursor'&&saved.profiles.codex.timeout===90.5&&saved.profiles.cursor.timeout===75&&saved.profiles.qoder.timeout===80&&saved.profiles.codex.model==='codex-model-b');
    check('保存确认后状态和默认标记同步更新',await page.locator('#runtime-save-state-title').innerText()==='全部配置已保存'&&await page.locator('#runtime-provider option[value="cursor"]').innerText().then(t=>t.includes('默认')&&!t.includes('未保存'))&&await page.locator('#runtime-save').evaluate(e=>e===document.activeElement));
    detectGate=gate();const detection=detectGate;await page.locator('[data-action="detect-runtime"]').click();await detection.arrived;await page.keyboard.press('Enter');await settled();check('CLI 检测等待保留焦点并避免重复请求',detections.length===1&&await page.locator('[data-action="detect-runtime"]').evaluate(e=>e===document.activeElement&&e.getAttribute('aria-disabled')==='true'));
    await provider('cursor');detection.release();await page.waitForFunction(()=>!runtimeSettingsEditor.detections.get('codex').pending);check('迟到的检测结果不会显示在另一运行时',await page.locator('#runtime-detection').isHidden());await provider('codex');
    check('检测失败保留完整诊断且可以键盘滚动',await page.locator('#runtime-detection').innerText().then(t=>t.includes('未找到可用的 CLI'))&&await page.locator('#runtime-detection').evaluate(e=>e.tabIndex===0&&e.scrollHeight>e.clientHeight&&e.clientHeight<=innerHeight*.35+1));
    await page.evaluate(()=>{runtimeSettingsEditor.detections.clear();renderRuntimeDetection();});modelGate={...gate(),provider:'codex'};const models=modelGate,n=modelReads.length;await page.locator('[data-model-target="codex"]').click();await models.arrived;await page.keyboard.press('Enter');await settled();
    check('模型目录读取显示等待并阻止重复刷新',modelReads.length===n+1&&await page.locator('[data-model-target="codex"]').evaluate(e=>e===document.activeElement&&e.getAttribute('aria-busy')==='true'));
    await page.locator('#codex-model').selectOption(modelId('codex'),{force:true});models.release();await ready();check('模型目录迟到响应保留后续选择和完整名称',await page.locator('#codex-model').inputValue()===modelId('codex')&&await description.textContent()===longName+' · '+modelId('codex'));
    modelFailure='codex';await page.locator('[data-model-target="codex"]').click();await ready();check('目录失败保留现有选择并提示原位重试',await page.locator('[data-model-status="codex"]').innerText().then(t=>t.includes('暂不可读')&&t.includes('刷新模型'))&&await page.locator('#codex-model').inputValue()===modelId('codex'));await page.locator('[data-model-target="codex"]').click();await ready();
    check('目录重试只读取模型，不提交配置',await page.locator('[data-model-status="codex"]').innerText().then(t=>t.includes('本地验收模型目录'))&&configWrites.length===1);
    await page.route(u=>u.pathname==='/api/runtime-config',async route=>{if(route.request().method()!=='POST'){await route.fallback();return;}await route.fetch();await route.abort('failed');},{times:1});await page.locator('#runtime-save').click();await ready();check('保存已受理但响应丢失时显示原保存核对入口',await page.evaluate(()=>!!runtimeSettingsEditor.attempt&&runtimeSettingsEditor.review)&&await page.locator('#runtime-recovery-check').isVisible());
    await advanced('codex');await page.locator('#codex-timeout').fill('95');const lostCount=configWrites.length;await page.locator('#runtime-recovery-check').click();await ready();
    check('只读核对找回真实保存并保留后续输入',configWrites.length===lostCount&&await page.evaluate(()=>!runtimeSettingsEditor.attempt&&!runtimeSettingsEditor.review&&runtimeSettingsEditor.base.revision===3)&&await page.locator('#codex-timeout').inputValue()==='95');
    await page.evaluate(async()=>{const packet=await api('/api/runtime-config');await api('/api/runtime-config',{revision:packet.settings.revision,default_runtime:'qoder',profiles:{...packet.settings.profiles,cursor:{...packet.settings.profiles.cursor,timeout:81}},request_id:crypto.randomUUID()});});
    await page.locator('[data-action="reload-runtime"]').click();await ready();check('并发更新显示当前版本供明确采用或保留输入',await page.evaluate(()=>runtimeSettingsEditor.review&&runtimeSettingsEditor.canResolve&&runtimeSettingsEditor.latest.settings.revision===4)&&await page.locator('#runtime-recovery-adopt').isVisible()&&await page.locator('#runtime-recovery-keep').isVisible());
    await page.route(u=>u.pathname==='/api/runtime-config',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：配置核对暂不可读'})}),{times:1});await page.locator('#runtime-recovery-check').click();await ready();
    check('核对失败保留原输入和已读配置并提供重试',await page.locator('#runtime-form-error').innerText().then(t=>t.includes('配置核对暂不可读'))&&await page.locator('#codex-timeout').inputValue()==='95'&&await page.locator('#runtime-current-summary').innerText().then(t=>t.includes('v4'))&&await page.locator('#runtime-recovery-check').evaluate(e=>e===document.activeElement));
    await page.locator('#runtime-recovery-check').click();await ready();
    await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();const reread=await readGate();await page.locator('#runtime-recovery-check').click();await reread.arrived;const table=page.locator('#runtime-table-current');await table.focus();await table.evaluate(e=>{const n=e.querySelector('td').firstChild;document.getSelection().setBaseAndExtent(n,70,n,30);e.scrollTop=150;});const readPosition=await table.evaluate(e=>({top:e.scrollTop,text:document.getSelection().toString(),anchor:document.getSelection().anchorOffset}));reread.release();await reread.finished;await ready();
    check('配置核对重读保留表格选区方向、焦点和滚动',await table.evaluate((e,p)=>e===document.activeElement&&e.scrollTop===p.top&&document.getSelection().toString()===p.text&&document.getSelection().anchorOffset===p.anchor,readPosition));
    check('大字号核对表格不拆分运行时名称',await table.locator('tbody th').evaluateAll(cells=>cells.every(e=>{const range=document.createRange(),text=e.firstChild;range.setStart(text,0);range.setEnd(text,text.textContent.split(' ')[0].length);return range.getClientRects().length===1;})));await page.screenshot({path:path.join(output,'recovery-reading.png')});
    await page.locator('#runtime-recovery-keep').click();await ready();check('明确保留后按当前版本继续且不自动保存',await page.evaluate(()=>!runtimeSettingsEditor.review&&runtimeSettingsEditor.base.revision===4)&&await page.locator('#codex-timeout').inputValue()==='95');await page.evaluate(()=>{document.getSelection().removeAllRanges();document.documentElement.style.fontSize='100%';});await settled();await page.locator('#runtime-save').click();await ready();
    check('保留输入后实际保存为下一配置版本',await page.evaluate(async()=>{const s=(await api('/api/runtime-config')).settings;return s.revision===5&&s.profiles.codex.timeout===95&&s.profiles.cursor.timeout===75&&s.default_runtime==='cursor';}));
    await page.locator('#codex-timeout').fill('96');
    // A failed shell poll and a configuration comparison have independent recovery controls.
    const refreshReads=[],writesBeforeRetry=configWrites.length;
    const observeRefresh=request=>{
      const endpoint=new URL(request.url()).pathname;
      if(request.method()==='GET'&&(endpoint==='/api/operation-status'||endpoint.startsWith('/api/runtime-config')))refreshReads.push(endpoint);
    };
    page.on('request',observeRefresh);
    const banner=page.locator('#error-banner'),retry=page.locator('#page-error-retry');
    for(const [label,button,target] of [
      ['错误横幅',retry,'#content'],
      ['顶部刷新',page.locator('.topbar [data-action="refresh"]'),'.topbar [data-action="refresh"]']
    ]){
      let limitedAt;
      await page.route('**/api/operation-status',route=>{
        limitedAt=refreshReads.length;
        return route.fulfill({status:429,json:{error:'页面状态读取过于频繁'}});
      },{times:1});
      await retry.waitFor({timeout:6000});
      await ready();
      if(button===retry)await delay(1700); // Cross the next scheduled 1.5 s poll.
      check(label+'重试前保留页面限流提示和未保存参数',await banner.isVisible()&&
        (await banner.innerText()).includes('页面状态读取过于频繁')&&await retry.innerText()==='重新读取'&&
        limitedAt===refreshReads.length&&await page.locator('#codex-timeout').inputValue()==='96');
      const before=refreshReads.length;
      await button.press('Enter');await ready();
      const calls=refreshReads.slice(before);
      const focus=await page.evaluate(()=>document.activeElement.id||document.activeElement.dataset.action||document.activeElement.tagName);
      geometry.push({label,calls,focus});
      check(label+'按回车只重试页面读取，不进入配置核对',calls.length>0&&calls.every(path=>path==='/api/operation-status')&&
        await banner.isHidden()&&await page.evaluate(()=>!state.pageReadIssue&&!runtimeSettingsEditor.review));
      check(label+'成功后焦点可用且原配置编辑仍在',await page.locator(target).evaluate(node=>node===document.activeElement&&node.checkVisibility())&&
        await page.locator('#codex-timeout').inputValue()==='96'&&await page.locator('#runtime-save-state-title').innerText()==='1 项未保存修改'&&configWrites.length===writesBeforeRetry);
    }
    const beforeCompare=refreshReads.length;
    await page.locator('[data-action="reload-runtime"]').click();await ready();
    page.off('request',observeRefresh);
    check('配置专用刷新仍只读一次配置并允许核对未保存修改',refreshReads.slice(beforeCompare).filter(p=>p.startsWith('/api/runtime-config')).join()==='/api/runtime-config'&&
      await page.locator('#runtime-recovery-adopt').isVisible()&&await page.locator('#codex-timeout').inputValue()==='96'&&configWrites.length===writesBeforeRetry);
    await page.locator('#runtime-recovery-adopt').click();await ready();check('明确采用当前配置可以放弃本页差异',await page.locator('#codex-timeout').inputValue()==='95'&&await page.locator('#runtime-save-state-title').innerText()==='没有未保存修改');
    await page.evaluate(()=>{window.savedStorageSet=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('runtime-settings-draft:'))throw new DOMException('测试注入','QuotaExceededError');return savedStorageSet.call(this,key,value);};});await page.locator('#codex-timeout').fill('97');await settled();check('恢复副本失败明确提醒并提供可复制配置',await page.locator('#runtime-settings-recovery').innerText().then(t=>t.includes('无法保存恢复副本'))&&await page.locator('#runtime-copy-summary').isVisible()&&await page.locator('#runtime-save-state-title').innerText()==='恢复副本需要处理');
    await page.evaluate(()=>Storage.prototype.setItem=savedStorageSet);await page.locator('#codex-timeout').fill('98');await page.reload();await ready();await provider('codex');await advanced('codex');check('刷新恢复本标签页的未保存参数',await page.locator('#codex-timeout').inputValue()==='98'&&await page.evaluate(()=>runtimeSettingsEditor.base.revision===5&&!runtimeSettingsEditor.review));
    await page.locator('[data-action="runtime-create-agent"]').click();await page.waitForFunction(()=>document.getElementById('agent-dialog').open&&!state.agentOpening&&!state.agentModelLoading);await settled();
    check('从运行时新建智能体使用已保存配置，不混入未保存参数',await page.locator('#agent-runtime').inputValue()==='codex'&&await page.locator('#agent-model').inputValue()===modelId('codex')&&await page.locator('#agent-timeout').inputValue()==='95');
    await page.locator('#agent-name').fill('运行时配置验证助理');await page.locator('#agent-config-tab-advanced').click();await settled();await page.locator('#agent-save').click();
    try{await page.waitForFunction(()=>!document.getElementById('agent-dialog').open&&!state.agentSaving&&!state.busy);}catch(error){console.log('Agent creation state',await page.evaluate(()=>({open:$('#agent-dialog').open,saving:state.agentSaving,busy:state.busy,error:$('#agent-form-error').textContent,issues:agentConfigurationSteps().flatMap(s=>s.issues).map(i=>({message:i.message,fields:i.fields.map(f=>f.id)})),recovery:state.agentSaveRecovery})));await page.screenshot({path:path.join(output,'agent-creation-failure.png')});throw error;}
    const created=await page.evaluate(async()=> (await api('/api/agents?view=catalog')).agents.find(a=>a.name==='运行时配置验证助理'));
    check('实际创建的智能体绑定已保存的模型与参数',created?.runtime==='codex'&&created.model===modelId('codex')&&created.options.timeout===95);
    await page.evaluate(()=>navigate('runtimes'));await ready();await provider('codex');await advanced('codex');check('创建智能体往返后仍保留运行时未保存输入',await page.locator('#codex-timeout').inputValue()==='98');
    const leave=await readGate();await page.locator('[data-action="reload-runtime"]').click();await leave.arrived;await page.evaluate(()=>navigate('agents'));await page.waitForFunction(()=>state.view==='agents'&&!state.busy);leave.release();await leave.finished;await settled();check('离开页面后迟到读取不会打开窗口或改变当前页面',await page.evaluate(()=>state.view==='agents'&&!document.querySelector('dialog[open]')));
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors,writes:configWrites,modelReads,detections},null,2));console.log('Evidence: '+output);
  }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
