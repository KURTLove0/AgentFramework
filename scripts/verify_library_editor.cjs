/* Library editing and recovery in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'library-editor-'));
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
      let a=await api('/api/knowledge/assets',body);await api('/api/knowledge/assets/'+a.ref+'/review',{});await api('/api/knowledge/assets/'+a.ref+'/publish',{});window.auditAsset=await api('/api/knowledge/assets',{...body,id:a.id,supersedes:a.ref,content:{text:content+'\n第二版说明。'}});navigate('library');
    });await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library);

    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const dialog=page.locator('#asset-dialog'),content=page.locator('#asset-content'),name=page.locator('#asset-name'),save=page.locator('#asset-save'),pane=n=>page.locator('#asset-pane-'+n);
    const original=await page.evaluate(()=>auditAsset),writes=[];page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/knowledge/assets')writes.push(r.postDataJSON());});
    const open=async ref=>{
      const card=page.locator('[id="library-asset-'+ref+'"]');
      const edit=card.locator('[data-revise-asset]');
      // Opening a detached details node has no effect. Use the visible
      // disclosure, then check that an actual redraw preserves it.
      if(!await edit.isVisible())await card.locator('.resource-actions-more > summary').click();
      await page.evaluate(()=>render());
      await edit.click();
      await dialog.waitFor({state:'visible'});await settled();
    };
    const selectPane=async p=>{await page.evaluate(p=>setAssetEditorPane(p),p);await settled();};
    const close=()=>dialog.locator('.dialog-foot [data-close]').click();
    await open(original.ref);
    check('编辑真实 v2 资料默认打开完整正文，保留已发布 v1',await page.evaluate(()=>assetDialogState.base.version===2&&assetDialogState.pane==='content'&&document.activeElement.id==='asset-content')&&await content.inputValue()===original.content.text);
    check('正文页签显示当前资料完整标题文字，长标题保持单行预览',await page.locator('#asset-editor-name').innerText()===original.title&&await page.locator('#asset-editor-name').evaluate(e=>getComputedStyle(e).textOverflow==='ellipsis'));
    check('来源与有效期按需展开，原字段值完整保留',!await page.locator('#asset-advanced').evaluate(e=>e.open)&&await page.locator('#asset-source').inputValue()===original.source_uri&&await page.locator('#asset-editor-status').innerText().then(t=>t.includes('v2')));
    await pane('content').focus();await page.keyboard.press('ArrowRight');
    check('方向键切换设置页签并更新面板与焦点',await pane('settings').getAttribute('aria-selected')==='true'&&await name.isVisible()&&await page.evaluate(()=>document.activeElement.id==='asset-pane-settings'));
    await page.keyboard.press('Home');await content.focus();await content.evaluate(e=>{e.setSelectionRange(150,210,'backward');e.scrollTop=1100;});const reading=await content.evaluate(e=>[e.selectionStart,e.selectionEnd,e.selectionDirection,e.scrollTop]);await pane('settings').click();await pane('content').click();
    check('正文与设置往返保留选区方向及阅读位置',JSON.stringify(await content.evaluate(e=>[e.selectionStart,e.selectionEnd,e.selectionDirection,e.scrollTop]))===JSON.stringify(reading));
    for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();await selectPane('content');await page.locator('#asset-form>.dialog-body').evaluate(e=>e.scrollTop=0);
        const row=await page.evaluate(args=>{const d=document.getElementById('asset-dialog'),f=document.getElementById('asset-content'),body=document.querySelector('#asset-form>.dialog-body'),foot=document.querySelector('#asset-form>.dialog-foot'),rect=f.getBoundingClientRect(),root=parseFloat(getComputedStyle(document.documentElement).fontSize);return {...args,root,field:{width:rect.width,height:rect.height,bottom:rect.bottom,top:rect.top},foot:foot.getBoundingClientRect().top,body:[body.clientWidth,body.scrollWidth],dialog:[d.clientHeight,d.scrollHeight],fonts:[...document.querySelectorAll('#asset-form h2,#asset-editor-status,#asset-editor-panes button,#asset-form>.dialog-foot button,#asset-content-help')].filter(e=>e.checkVisibility()).map(e=>parseFloat(getComputedStyle(e).fontSize)),buttons:[...foot.querySelectorAll('button')].map(e=>{const r=e.getBoundingClientRect();return {height:r.height,left:r.left,right:r.right,bottom:r.bottom};})};},{width,theme,scale});geometry.push(row);
        check(width+'px '+theme+' '+scale+'：正文、标题与保存操作完整可读',row.field.height>=200&&row.field.bottom<=row.foot+2&&row.body[1]<=row.body[0]+2&&row.dialog[1]<=row.dialog[0]+2&&row.fonts.every(v=>v>=row.root*.8)&&row.buttons.every(r=>r.height>=44&&r.left>=16&&r.right<=width-16&&r.bottom<=752));
        if(width===1024&&scale==='200%')await page.screenshot({path:path.join(output,'editor-'+theme+'.png')});
        await selectPane('settings');await page.locator('#asset-advanced').evaluate(e=>e.open=true);await settled();
        assert.ok(await page.locator('#asset-editor-settings').evaluate(e=>e.scrollWidth<=e.clientWidth+2),'settings must not overflow');
      }
    }
    check('字号与视觉切换不改变正文或草稿状态',await content.inputValue()===original.content.text&&!await page.evaluate(()=>assetHasUnsavedChanges()));
    await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();await content.evaluate(e=>{e.setSelectionRange(320,360,'backward');e.scrollTop=1400;});await name.focus();await page.evaluate(()=>{document.documentElement.style.fontSize='200%';const e=document.getElementById('asset-content');window.beforeHiddenReading=[e.selectionStart,e.selectionEnd,e.selectionDirection,e.scrollTop];});await settled();
    check('大字号收起双栏时保留正在操作的设置与焦点',await name.isVisible()&&await page.evaluate(()=>document.activeElement.id==='asset-name'&&assetDialogState.pane==='settings'));
    await selectPane('content');check('双栏转页签隐藏正文后，再打开仍保留原阅读位置',await content.evaluate(e=>e.selectionStart===320&&e.selectionEnd===360&&e.selectionDirection==='backward'&&Math.abs(e.scrollTop-beforeHiddenReading[3])<2&&e.scrollTop>1000));
    await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();await content.focus();await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    check('正文编辑中放大字号继续显示正文并保留输入焦点',await content.isVisible()&&await page.evaluate(()=>document.activeElement.id==='asset-content'&&assetDialogState.pane==='content'));
    await page.setViewportSize({width:1024,height:768});await settled();await selectPane('settings');await name.fill('');await selectPane('content');await save.click();await page.waitForFunction(()=>document.activeElement.id==='asset-name');
    check('隐藏设置中的必填标题错误自动定位，未发送保存',await name.isVisible()&&await name.getAttribute('aria-invalid')==='true'&&writes.length===0);
    await name.fill('经过复核的交付资料');await selectPane('content');await content.fill('');await selectPane('settings');await save.click();await page.waitForFunction(()=>document.activeElement.id==='asset-content');
    check('正文缺失时切回正文并显示就近错误',await content.isVisible()&&await content.getAttribute('aria-invalid')==='true'&&writes.length===0);
    const edited=original.content.text+'\n经过人工复核的新内容。';await content.fill(edited);await selectPane('settings');await page.locator('#asset-end').fill('2020-01-01T00:00');await page.locator('#asset-advanced').evaluate(e=>e.open=false);await selectPane('content');await save.click();await settled();
    check('有效期错误自动打开设置和来源区域，保留原文',await page.locator('#asset-advanced').evaluate(e=>e.open)&&await page.locator('#asset-end').getAttribute('aria-invalid')==='true'&&await page.evaluate(()=>document.activeElement.id==='asset-end')&&await content.inputValue()===edited&&writes.length===0);
    await page.locator('#asset-end').fill('2030-01-01T00:00');await selectPane('content');await content.focus();await content.evaluate(e=>{e.setSelectionRange(220,290,'backward');e.scrollTop=900;});const cancelReading=await content.evaluate(e=>[e.selectionStart,e.selectionEnd,e.selectionDirection,e.scrollTop]);await close();await page.waitForFunction(()=>document.getElementById('confirm-dialog').open);await page.locator('#confirm-dialog [data-close]').first().click();await page.waitForFunction(()=>document.activeElement.id==='asset-content');
    check('取消放弃更改后恢复正文选区、方向和滚动',JSON.stringify(await content.evaluate(e=>[e.selectionStart,e.selectionEnd,e.selectionDirection,e.scrollTop]))===JSON.stringify(cancelReading)&&await dialog.isVisible());
    await save.click();await page.waitForFunction(()=>!document.getElementById('asset-dialog').open&&!currentLibraryRead()?.pending);await settled();const v3=await page.evaluate(()=>libraryAssets().find(a=>a.title==='经过复核的交付资料'&&a.version===3));
    check('实际保存为 v3，新正文和设置生效且回到目录结果',v3?.content.text===edited&&v3.source_uri===original.source_uri&&v3.status==='DRAFT'&&await page.evaluate(()=>document.activeElement.id==='library-feedback'));
    check('已发布 v1 与旧草稿 v2 保留原内容',await page.evaluate(async ref=>{const h=await api('/api/knowledge/assets/'+ref+'/history');return h.versions.some(v=>v.version===1&&v.status==='PUBLISHED')&&h.versions.find(v=>v.version===2).content.text===auditAsset.content.text;},v3.ref));
    await open(v3.ref);await page.evaluate(()=>render());await close();await page.waitForFunction(ref=>document.activeElement?.dataset.reviseAsset===ref,v3.ref);check('关闭未修改的编辑器后返回已重绘的原目录按钮',true);
    await open(v3.ref);await content.fill(edited+'\n第四版提交。');let accepted;
    await page.route('**/api/knowledge/assets*',async route=>{if(route.request().method()!=='POST')return route.continue();const response=await route.fetch();accepted=await response.json();await route.abort('failed');},{times:1});
    await save.click();await page.waitForFunction(()=>!!assetDialogState.recovery&&!assetDialogState.saving);await settled();
    check('已受理但响应中断时保留输入和核对入口',accepted?.version===4&&await dialog.isVisible()&&await page.locator('[data-asset-save-review]').isVisible()&&await page.locator('#asset-editor-status').innerText()==='保存待核对');
    await selectPane('content');const later=edited+'\n第四版提交。\n响应中断后补充的第五版内容。';await content.fill(later);const writeCount=writes.length;await page.locator('[data-asset-save-review]').click();await page.waitForFunction(()=>!!assetDialogState.recovery?.receipt&&!assetDialogState.reviewing);await settled();
    check('只读核对找回实际 v4，不重复提交，也不覆盖后续输入',writes.length===writeCount&&await content.inputValue()===later&&await page.evaluate(()=>assetDialogState.recovery.receipt.version===4&&assetDialogState.recovery.latest.version===4));
    await page.locator('[data-asset-save-keep]').click();await settled();check('明确保留后续编辑后显示设置，基于已确认版本继续',await name.isVisible()&&await page.evaluate(()=>assetDialogState.base.version===4&&!assetDialogState.saveAttempt)&&await content.inputValue()===later);
    await save.click();await page.waitForFunction(()=>!document.getElementById('asset-dialog').open&&!currentLibraryRead()?.pending);const v5=await page.evaluate(()=>libraryAssets().find(a=>a.version===5&&a.title==='经过复核的交付资料'));
    check('再次保存创建 v5，v4 内容与 v5 后续更改可分别追溯',v5?.content.text===later&&await page.evaluate(async ref=>(await api('/api/knowledge/assets/'+ref+'/history')).versions.find(v=>v.version===4).content.text.endsWith('第四版提交。'),v5.ref));
    await page.locator('#hub-tab-memory').click();await page.locator('[data-new-memory]').last().click();await settled();check('新增工作记忆先定位标题，类型与私有范围明确',await name.isVisible()&&await page.evaluate(()=>document.activeElement.id==='asset-name')&&await page.locator('#asset-kind').inputValue()==='MEMORY'&&await page.locator('#asset-visibility').isDisabled()&&await page.locator('#asset-visibility').inputValue()==='PRIVATE');
    await name.fill('待整理的工作记忆');await selectPane('content');await content.fill('只有本人可见的复盘记录。');await page.evaluate(()=>{window.originalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.startsWith('asset-edit:'))throw Error('测试注入：存储失败');return originalSetItem.call(this,k,v);};});await page.evaluate(()=>persistAssetDraft());await settled();check('恢复副本写入失败在正文页签直接提醒，不藏在设置中',await page.locator('#asset-draft-alert').isVisible()&&await content.isVisible()&&await page.locator('#asset-draft-alert').innerText().then(t=>t.includes('浏览器未能保留')));await page.locator('#asset-keep-draft').click();await settled();
    check('浏览器无法保留副本时不关闭编辑器，原输入仍在',await dialog.isVisible()&&await content.inputValue()==='只有本人可见的复盘记录。'&&await page.locator('#asset-error').innerText().then(t=>t.includes('未能保留')));
    await page.evaluate(()=>Storage.prototype.setItem=originalSetItem);await page.locator('#asset-keep-draft').click();await page.waitForFunction(()=>!document.getElementById('asset-dialog').open&&document.activeElement.id==='asset-draft-resume');await page.reload();await page.waitForFunction(()=>state.connected&&!state.busy);await page.locator('#asset-draft-resume').click();await settled();
    check('保留编辑并刷新后恢复标题、正文、类型和私有范围',await name.inputValue()==='待整理的工作记忆'&&await content.inputValue()==='只有本人可见的复盘记录。'&&await page.locator('#asset-kind').inputValue()==='MEMORY'&&await page.locator('#asset-visibility').inputValue()==='PRIVATE'&&await name.isVisible());
    await save.click();await page.waitForFunction(()=>!document.getElementById('asset-dialog').open&&!currentLibraryRead()?.pending);
    check('恢复的记忆实际保存为独立私有资料',await page.evaluate(()=>state.library.memory.notes.some(a=>a.title==='待整理的工作记忆'&&a.visibility==='PRIVATE'&&a.content.text==='只有本人可见的复盘记录。')));
    await page.locator('[data-new-preference]').last().click();await settled();await name.fill('报告语言偏好');await selectPane('content');await content.fill('{broken');await selectPane('settings');await save.click();await page.waitForFunction(()=>document.activeElement.id==='asset-content');
    check('偏好 JSON 格式错误定位正文，保留错误输入',await content.isVisible()&&await content.inputValue()==='{broken'&&await content.getAttribute('aria-invalid')==='true'&&await content.getAttribute('data-format')==='json');
    await content.fill('{"language":"zh","report_style":"concise"}');await save.click();await page.waitForFunction(()=>!document.getElementById('asset-dialog').open&&!currentLibraryRead()?.pending);
    check('私有偏好保存结构化 JSON，未转成普通正文',await page.evaluate(()=>state.library.memory.preferences.some(a=>a.title==='报告语言偏好'&&a.visibility==='PRIVATE'&&a.content.language==='zh'&&!a.content.text)));
    await page.locator('#hub-tab-capabilities').click();await page.locator('[data-new-capability]').first().click();await settled();await name.fill('可复用的材料核对方法');await selectPane('content');await content.fill('输入材料后核对负责人、来源和结论。');await save.click();await page.waitForFunction(()=>!document.getElementById('asset-dialog').open&&!currentLibraryRead()?.pending);
    check('能力方法使用同一编辑器保存为共享草稿',await page.evaluate(()=>state.library.capability_methods.some(a=>a.title==='可复用的材料核对方法'&&a.kind==='CAPABILITY'&&a.visibility==='PROJECT'&&a.status==='DRAFT')));
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));console.log('Evidence: '+output);
  }finally{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
