/* Workspace directory, editing and navigation against disposable local data. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-ui-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  let server, serverLog = '', browser;
  const url = 'http://127.0.0.1:' + port;
  const startServer = async () => {
    server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-workspaces', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let launchError;
    server.on('error', error => { launchError = error; });
    server.stdout.on('data', data => { serverLog += data; });
    server.stderr.on('data', data => { serverLog += data; });
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw new Error('Test service failed: ' + serverLog);
      try {
        const response=await fetch(url + '/api/session');
        if(response.ok)return await response.json();
      } catch {}
      await delay(100);
    }
  };
  const stopServer = async () => {
    if (!server?.pid || server.exitCode!==null || server.signalCode!==null) return;
    const stopped=new Promise(resolve=>server.once('exit',resolve));
    server.kill('SIGINT');
    const timer=setTimeout(()=>server.kill('SIGKILL'),3000);
    await stopped;
    clearTimeout(timer);
  };
  const checks = [], geometry = [];
  const check = (name, condition) => { if(!condition)console.error('Last geometry: '+JSON.stringify(geometry.at(-1)));assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
  try {
    await startServer();
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const page = await browser.newPage({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const waitEditorClosed=()=>page.waitForFunction(()=>!$('#workspace-dialog').open&&!workspaceDialogState.saving);
    await page.goto(url);await page.waitForFunction(()=>state.connected&&!state.busy);
    const spaces=await page.evaluate(async()=>{
      const body={name:'跨团队业务协作与知识沉淀空间——'+'长期项目管理'.repeat(9),business:'业务资料核对与长期协同'+('跨团队资料核对'.repeat(12)),scenario:'项目交付材料整理与异常处理'+('需求汇总、依赖核对与风险审阅。'.repeat(11)),description:Array.from({length:10},(_,i)=>'第 '+(i+1)+' 段：保留完整来源、负责人和原始结论，核对交付资料。 <workspace>\n'+('说明与原始依据。'.repeat(5))).join('\n\n')+'\nTailWorkspaceNeedle'};
      const records=[];for(let i=1;i<=4;i++)records.push(await api('/api/workspaces',{...body,name:body.name+' '+i,revision:0}));records[3]=await api('/api/workspaces/'+records[3].id+'/delete',{revision:1});await loadWorkspaces();navigate('workspaces');return records;
    });await page.waitForFunction(()=>state.view==='workspaces'&&!state.busy);await settled();
    const first=spaces[0],card=()=>page.locator('#workspace-card-'+first.id),reading=()=>page.locator('#workspace-reading-description-'+first.id);
    check('实际目录区分当前、可用与已删除空间',await page.evaluate(()=>$('.workspace-card.is-current')?.id==='workspace-card-workspace-default'&&$$('.workspace-card').length===4&&$$('[data-restore-workspace]').length===1));
    await page.locator('#workspace-description-'+first.id).click();
    check('完整信息保留所有字段、换行和转义文本',await card().evaluate((e,w)=>['name','business','scenario','description'].every(k=>e.querySelector('#workspace-reading-'+k+'-'+w.id).textContent===w[k])&&!e.querySelector('workspace'),first));
    await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    await reading().evaluate(e=>{e.focus();document.getSelection().setBaseAndExtent(e.firstChild,180,e.firstChild,35);e.scrollTop=170;});
    const before=await reading().evaluate(e=>({top:e.scrollTop,selection:[getSelection().anchorOffset,getSelection().focusOffset]}));await page.evaluate(()=>render());await settled();
    check('目录重绘保留原文选区方向、焦点与滚动',await reading().evaluate((e,b)=>e===document.activeElement&&e.scrollTop===b.top&&getSelection().anchorOffset===b.selection[0]&&getSelection().focusOffset===b.selection[1],before));
    await reading().evaluate(e=>{getSelection().removeAllRanges();e.focus();});await page.keyboard.press('End');await page.waitForFunction(id=>{const e=document.getElementById(id);return e.scrollTop+e.clientHeight>=e.scrollHeight-2;},'workspace-reading-description-'+first.id);
    check('完整说明可用键盘滚动至结尾',await reading().evaluate(e=>e.scrollHeight>e.clientHeight));
    await page.locator('#workspace-description-'+first.id).click();
    for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
        const row=await card().evaluate((e,args)=>{const root=parseFloat(getComputedStyle(document.documentElement).fontSize),h=e.querySelector('h2'),p=e.querySelector('.workspace-card-description'),dir=document.querySelector('.workspace-directory');return {...args,root,title:h.clientHeight/parseFloat(getComputedStyle(h).lineHeight),preview:p.clientHeight/parseFloat(getComputedStyle(p).lineHeight),card:[e.clientWidth,e.scrollWidth],directory:[dir.clientWidth,dir.scrollWidth],fonts:[...e.querySelectorAll('summary,.fact,button')].filter(n=>n.checkVisibility()).map(n=>parseFloat(getComputedStyle(n).fontSize)),actions:[...e.querySelectorAll('button,summary')].filter(n=>n.checkVisibility()).map(n=>n.getBoundingClientRect().height)};},{width,theme,scale});
        await page.locator('#workspace-edit-'+first.id).click();await settled();
        row.editor=await page.locator('#workspace-dialog').evaluate(d=>{const r=d.getBoundingClientRect(),foot=d.querySelector('.dialog-foot').getBoundingClientRect(),input=document.getElementById('workspace-business'),save=document.getElementById('workspace-save');return {width:r.width,top:r.top,bottom:r.bottom,overflow:d.scrollWidth-d.clientWidth,footer:[foot.top,foot.bottom],fieldWidth:input.getBoundingClientRect().width,font:parseFloat(getComputedStyle(save).fontSize),body:d.querySelector('.dialog-body').clientHeight};});geometry.push(row);
        check(width+'px '+theme+' '+scale+'：目录两行预览、文字放大与弹窗固定操作区',row.title<=2.05&&row.preview<=2.05&&row.card[1]<=row.card[0]+2&&row.directory[1]<=row.directory[0]+2&&row.fonts.every(f=>f>=row.root*.8)&&row.actions.every(h=>h>=44)&&row.editor.top>=0&&row.editor.bottom<=768&&row.editor.overflow<=2&&row.editor.footer[1]<=768&&row.editor.font>=row.root*.8&&row.editor.body>=170&&row.editor.fieldWidth>=340);
        if(width===1024&&scale==='200%')await page.screenshot({path:path.join(output,'editor-'+theme+'.png')});
        await page.locator('#workspace-dialog .dialog-foot [data-close]').click();await waitEditorClosed();
        if(width===1024&&scale==='200%'){await card().evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(output,'directory-'+theme+'.png')});}
      }
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    await page.locator('#workspace-directory-search').fill('TailWorkspaceNeedle');
    check('搜索覆盖未显示的说明结尾和已删除空间',await page.evaluate(()=>$$('.workspace-card').length===3&&$('.workspace-archive').open));
    await page.locator('#workspace-directory-search').fill('没有匹配项');
    check('空结果提供明确恢复入口',await page.locator('#workspace-directory-empty-clear').isVisible());await page.locator('#workspace-directory-empty-clear').click();
    check('清除筛选返回搜索框',await page.evaluate(()=>document.activeElement.id==='workspace-directory-search'&&!workspaceDirectoryState().query));
    await page.locator('#workspace-create').click();await page.locator('#workspace-save').click();
    check('必填错误关联字段并定位第一项',await page.evaluate(()=>document.activeElement.id==='workspace-name'&&$('#workspace-name').getAttribute('aria-invalid')==='true'));
    await page.locator('#workspace-name').fill('   ');await page.locator('#workspace-business').fill('合作业务');await page.locator('#workspace-scenario').fill('资料审阅');await page.locator('#workspace-save').click();
    check('纯空格名称在提交前明确提示',await page.evaluate(()=>document.activeElement.id==='workspace-name'&&document.getElementById($('#workspace-name').dataset.validationError).textContent.includes('空格')));
    await page.locator('#workspace-name').fill(first.name);await page.locator('#workspace-save').click();await page.waitForFunction(()=>!workspaceDialogState.saving&&$('#workspace-name').getAttribute('aria-invalid')==='true');
    check('实际同名冲突可原位修改',await page.evaluate(()=>document.activeElement.id==='workspace-name'&&$('#workspace-business').value==='合作业务'&&document.getElementById($('#workspace-name').dataset.validationError).textContent.includes('同名')));
    await page.locator('#workspace-name').fill('新建审阅空间');await page.locator('#workspace-description').fill(first.description);
    await page.locator('#workspace-description').evaluate(e=>{e.focus();e.setSelectionRange(40,190,'backward');e.scrollTop=190;});const editorReading=await page.locator('#workspace-description').evaluate(e=>({top:e.scrollTop,body:$('#workspace-form .dialog-body').scrollTop}));
    await page.keyboard.press('Escape');await page.locator('#confirm-dialog [data-close]').first().click();await page.waitForFunction(()=>document.activeElement.id==='workspace-description'&&$('#workspace-description').selectionStart===40&&$('#workspace-description').selectionDirection==='backward');await settled();
    check('取消放弃后保留编辑选区、方向和阅读位置',await page.locator('#workspace-description').evaluate((e,b)=>e.selectionStart===40&&e.selectionEnd===190&&e.selectionDirection==='backward'&&e.scrollTop===b.top&&$('#workspace-form .dialog-body').scrollTop===b.body,editorReading));
    let listRelease,listStarted;const listGate=new Promise(r=>listRelease=r),listSeen=new Promise(r=>listStarted=r);
    await page.route('**/api/workspaces',async route=>{if(route.request().method()!=='GET')return route.continue();listStarted();await listGate;await route.continue();});
    await page.locator('#workspace-save').click();await waitEditorClosed();await listSeen;
    check('创建得到服务端确认后立即解除保存等待',await page.evaluate(()=>state.workspaceFeedback?.operation==='create'&&!workspaceDialogState.saving&&state.workspaceId==='workspace-default'));
    const created=await page.evaluate(()=>state.workspaces.find(w=>w.name==='新建审阅空间'));
    await page.locator('#workspace-directory-search').fill('后续输入');const listResponse=page.waitForResponse(r=>r.url()===url+'/api/workspaces'&&r.request().method()==='GET');listRelease();await listResponse;await page.unroute('**/api/workspaces');await settled();
    check('创建后迟到的列表刷新保留后续搜索和焦点',await page.evaluate(()=>document.activeElement.id==='workspace-directory-search'&&$('#workspace-directory-search').value==='后续输入'));
    await page.locator('[data-workspace-locate]').click();
    check('明确定位操作显示新空间并保留当前空间',await page.evaluate(id=>document.activeElement.id==='workspace-card-'+id&&state.workspaceId==='workspace-default'&&workspaceDirectoryState().status==='active',created.id));
    await page.locator('[data-workspace-feedback-close]').click();check('收起结果后焦点回到搜索',await page.evaluate(()=>document.activeElement.id==='workspace-directory-search'));
    // An accepted update remains successful even when the following directory read fails.
    await page.locator('#workspace-edit-'+created.id).click();await page.locator('#workspace-name').fill('已保存的审阅空间');
    await page.route('**/api/workspaces',route=>route.request().method()==='GET'?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'目录暂时不可用'})}):route.continue());
    await page.locator('#workspace-save').click();await waitEditorClosed();await page.waitForFunction(()=>document.body.textContent.includes('列表刷新失败'));await page.unroute('**/api/workspaces');
    check('保存成功后目录读取失败不撤销已确认结果',await page.evaluate(id=>state.workspaces.find(w=>w.id===id)?.revision===2&&state.workspaceFeedback.operation==='save',created.id));
    await page.locator('#workspace-edit-'+created.id).click();await page.locator('#workspace-scenario').fill('本地未保存的场景');
    await page.evaluate(async id=>{const w=await api('/api/workspaces/'+id);await api('/api/workspaces/'+id,{name:w.name,business:w.business,scenario:'另一窗口更新',description:w.description,revision:w.revision});},created.id);
    await page.locator('#workspace-save').click();await page.waitForFunction(()=>!workspaceDialogState.saving&&!$('#workspace-error').hidden);
    check('真实版本冲突保留未保存输入并提示错误',await page.evaluate(()=>$('#workspace-scenario').value==='本地未保存的场景'&&document.activeElement.id==='workspace-error'));
    await page.locator('#workspace-dialog .dialog-foot [data-close]').click();await page.locator('#confirm-submit').click();await waitEditorClosed();await page.evaluate(async()=>{await loadWorkspaces();render();});await settled();
    // A late directory refresh cannot close or focus a newly opened editor.
    let releaseLater,seenLater;const laterGate=new Promise(r=>releaseLater=r),laterSeen=new Promise(r=>seenLater=r);
    await page.route('**/api/workspaces',async route=>{if(route.request().method()!=='GET')return route.continue();seenLater();await laterGate;await route.continue();});
    await page.locator('#workspace-edit-'+created.id).click();await page.locator('#workspace-business').fill('更新后的合作业务');await page.locator('#workspace-save').click();await waitEditorClosed();await laterSeen;
    await page.locator('#workspace-edit-'+first.id).click();await page.locator('#workspace-name').fill('后续编辑仍保留');const responseLater=page.waitForResponse(r=>r.url()===url+'/api/workspaces'&&r.request().method()==='GET');releaseLater();await responseLater;await page.unroute('**/api/workspaces');await settled();
    check('保存后的延迟刷新不打断新开的编辑',await page.evaluate(()=>$('#workspace-dialog').open&&document.activeElement.id==='workspace-name'&&$('#workspace-name').value==='后续编辑仍保留'));
    await page.locator('#workspace-dialog .dialog-foot [data-close]').click();await page.locator('#confirm-submit').click();await waitEditorClosed();
    // The server can commit before its response reaches this tab.
    let saveRelease,saveSeen,savePosts=0;const saveGate=new Promise(r=>saveRelease=r),saveStarted=new Promise(r=>saveSeen=r);
    await page.route('**/api/workspaces/'+created.id,async route=>{if(route.request().method()!=='POST')return route.continue();savePosts++;const response=await route.fetch();saveSeen();await saveGate;await route.fulfill({response});});
    await page.locator('#workspace-edit-'+created.id).click();await page.locator('#workspace-scenario').fill('延迟响应的已保存场景');await page.locator('#workspace-save').click();await saveStarted;
    check('保存等待冻结表单并阻止重复提交',await page.evaluate(()=>$('#workspace-form').getAttribute('aria-busy')==='true'&&$('#workspace-name').disabled&&$('#workspace-save').disabled));
    await page.evaluate(()=>{$('#workspace-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));navigate('agents');});await page.waitForFunction(()=>state.view==='agents'&&!state.busy);
    saveRelease();await waitEditorClosed();await page.unroute('**/api/workspaces/'+created.id);await settled();
    check('迟到保存不会把新页面带回空间目录',await page.evaluate(id=>state.view==='agents'&&state.workspaces.find(w=>w.id===id).scenario==='延迟响应的已保存场景',created.id)&&savePosts===1);
    await page.evaluate(()=>navigate('workspaces'));await page.waitForFunction(()=>state.view==='workspaces'&&!state.busy);await settled();
    // Server deletion checks and lifecycle writes remain authoritative.
    await page.locator('#workspace-delete-'+created.id).click();await page.waitForFunction(()=>!$('#confirm-submit').disabled);
    check('删除前读取真实阻塞检查',await page.locator('#workspace-delete-check').textContent().then(t=>t.includes('当前没有阻止删除')));
    await page.locator('#confirm-submit').click();await page.waitForFunction(()=>!$('#confirm-dialog').open);await page.waitForFunction(id=>state.workspaces.find(w=>w.id===id)?.deleted,created.id);
    check('删除保留历史记录并提供恢复入口',await page.evaluate(id=>state.workspaceFeedback?.id===id&&state.workspaceFeedback.operation==='delete'&&state.workspaces.find(w=>w.id===id).deleted,created.id));
    await page.locator('#workspace-feedback [data-restore-workspace]').click();await page.waitForFunction(id=>!state.workspaces.find(w=>w.id===id)?.deleted,created.id);
    check('恢复实际空间并同步目录',await page.locator('#workspace-card-'+created.id).count()===1);
    await page.evaluate(async id=>{await workspaceLifecycle(id,true);},created.id);
    let restoreRelease,restoreSeen;const restoreGate=new Promise(r=>restoreRelease=r),restoreStarted=new Promise(r=>restoreSeen=r);
    await page.route('**/api/workspaces/'+created.id+'/restore',async route=>{const response=await route.fetch();restoreSeen();await restoreGate;await route.fulfill({response});});
    await page.locator('#workspace-feedback [data-restore-workspace]').click();await restoreStarted;await page.locator('#workspace-directory-search').fill('后续搜索');restoreRelease();await page.waitForFunction(id=>!state.workspaces.find(w=>w.id===id).deleted,created.id);await settled();await page.unroute('**/api/workspaces/'+created.id+'/restore');
    check('迟到恢复结果保留后续搜索和焦点',await page.evaluate(()=>document.activeElement.id==='workspace-directory-search'&&$('#workspace-directory-search').value==='后续搜索'));
    await page.locator('#workspace-directory-empty-clear').click();
    // Full-length target names must not push cancellation outside the switch dialog.
    let switchRelease,switchSeen;const switchGate=new Promise(r=>switchRelease=r),switchStarted=new Promise(r=>switchSeen=r);
    await page.route('**/api/session',async route=>{if(route.request().headers()['x-agent-workspace']!==first.id)return route.continue();switchSeen();await switchGate;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'目标空间读取失败，请重试。'})});});
    await page.locator('#workspace-enter-'+first.id).click();await switchStarted;await page.waitForFunction(()=>$('#workspace-switch-dialog').open);
    check('切换等待读取时仍明确显示当前空间',await page.evaluate(()=>state.workspaceId==='workspace-default'&&$('#workspace-switch-current').textContent.includes('默认工作空间')&&$('#workspace-switch-cancel').checkVisibility()));
    switchRelease();await page.waitForFunction(()=>!$('#workspace-switch-retry').hidden);
    check('切换失败保留原空间并提供重试',await page.evaluate(()=>state.workspaceId==='workspace-default'&&$('#workspace-switch-status').textContent.includes('读取失败')));
    const switchGeometry=await page.locator('#workspace-switch-dialog').evaluate(d=>({overflow:d.scrollHeight-d.clientHeight,foot:d.querySelector('.dialog-foot').getBoundingClientRect().toJSON(),body:d.querySelector('.workspace-switch-body').clientHeight}));
    check('200%字号下切换弹窗的取消和重试始终可达',switchGeometry.overflow<=2&&switchGeometry.foot.bottom<=768&&switchGeometry.body>100);
    await page.screenshot({path:path.join(output,'switch-error.png')});await page.locator('#workspace-switch-cancel').click();await page.waitForFunction(id=>document.activeElement.id==='workspace-enter-'+id,first.id);await page.unroute('**/api/session');
    check('取消切换返回发起按钮',await page.evaluate(()=>!$('#workspace-switch-dialog').open&&state.workspaceId==='workspace-default'));
    let cancelRelease,cancelSeen;const cancelGate=new Promise(r=>cancelRelease=r),cancelStarted=new Promise(r=>cancelSeen=r);
    await page.route('**/api/session',async route=>{if(route.request().headers()['x-agent-workspace']!==first.id)return route.continue();const response=await route.fetch();cancelSeen();await cancelGate;await route.fulfill({response});});
    await page.locator('#workspace-enter-'+first.id).click();await cancelStarted;await page.waitForFunction(()=>$('#workspace-switch-dialog').open);
    // Cancellation can resume a queued refresh of the current workspace.
    // Exercise that overlap and distinguish its busy flag from a pending switch.
    const cycle=await page.evaluate(()=>{void refresh();return state.refreshCycle;});
    await page.locator('#workspace-switch-cancel').click();
    const canceledResponse=page.waitForResponse(r=>r.url()===url+'/api/session'&&r.request().headers()['x-agent-workspace']===first.id);cancelRelease();await canceledResponse;await page.unroute('**/api/session');await settled();
    const cancelled=()=>state.workspaceId==='workspace-default'&&!workspaceSwitchAttempt&&!state.workspaceSwitching&&
      !state.nextWorkspace&&!$('#workspace-switch-dialog').open;
    const stayed=await page.evaluate(cancelled);
    await page.waitForFunction(before=>state.refreshCycle>before&&!state.busy,cycle);
    check('取消后迟到的成功预检不会切换空间',stayed&&await page.evaluate(cancelled));
    await page.locator('#workspace-enter-'+first.id).click();await page.waitForURL(u=>u.searchParams.get('workspace_id')===first.id);await page.waitForFunction(()=>state.connected&&!state.busy);
    check('真实切换打开目标空间与独立页面地址',await page.evaluate(id=>state.workspaceId===id&&state.meta.workspace.id===id&&state.view==='workbench',first.id));
    await page.goBack();await page.waitForFunction(()=>state.connected&&!state.busy&&state.workspaceId==='workspace-default');
    check('浏览器返回恢复原空间目录',await page.evaluate(()=>state.view==='workspaces'&&state.meta.workspace.id==='workspace-default'));
    // Keep the tab alive while another client removes its current workspace.
    // Restart on the same port, with no browser reload or synthetic token.
    await page.locator('#workspace-enter-'+first.id).click();
    await page.waitForURL(u=>u.searchParams.get('workspace_id')===first.id);
    await page.waitForFunction(()=>state.connected&&!state.busy);
    const openDirectory=async()=>{
      await page.evaluate(()=>navigate('workspaces'));
      await page.waitForFunction(()=>state.view==='workspaces'&&!state.busy);
    };
    const removeSpace=async(space,token)=>{
      const response=await fetch(url+'/api/workspaces/'+space.id+'/delete',{
        method:'POST',headers:{'Content-Type':'application/json','X-Agent-Token':token},
        body:JSON.stringify({revision:space.revision})
      });
      assert.equal(response.status,200);return response.json();
    };
    const directory=async()=>{
      const response=await fetch(url+'/api/workspaces');
      assert.equal(response.status,200);return (await response.json()).workspaces;
    };
    const writes=[];
    page.on('request',request=>{if(request.method()==='POST')writes.push(new URL(request.url()).pathname);});
    for(const [source,target,refresh] of [[first,spaces[1],true],[spaces[1],spaces[2],false]]){
      await openDirectory();
      // Simulate a background tab until the user returns. An automatic poll
      // between restart and switch would mask the stale-token preflight.
      const token=await page.evaluate(()=>{
        Object.defineProperty(document,'hidden',{value:true,configurable:true});
        return state.meta.csrf_token;
      });
      const deleted=await removeSpace(source,token),saved=await directory();
      await stopServer();
      const restarted=await startServer();
      const mode=refresh?'刷新后':'直接';
      check('重启服务后旧页面仍在已删除的空间，原会话令牌已过期（'+mode+'切换）',
        deleted.deleted&&restarted.csrf_token!==token&&await page.evaluate(({id,token})=>state.workspaceId===id&&state.meta.csrf_token===token,{id:source.id,token}));
      if(refresh)await page.evaluate(()=>{delete document.hidden;return requestPageRefresh();});
      const preflights=[];
      const capture=request=>{
        if(request.url()===url+'/api/runs'&&request.headers()['x-agent-workspace']===target.id){
          const sent=request.headers()['x-agent-token'];
          preflights.push(sent===token?'old':sent===restarted.csrf_token?'new':'other');
        }
      };
      page.on('request',capture);
      await page.locator('#workspace-enter-'+target.id).click();
      await page.waitForFunction(id=>typeof state!=='undefined'&&!state.busy&&
        (state.workspaceId===id&&state.connected||document.querySelector('#workspace-switch-dialog[open] #workspace-switch-retry:not([hidden])')),
        target.id,{timeout:10000});
      page.off('request',capture);
      if(await page.locator('#workspace-switch-dialog').isVisible()){
        console.error('Switch error:',await page.locator('#workspace-switch-status').innerText());
        await page.screenshot({path:path.join(output,'switch-after-restart-error.png')});
      }
      check('当前空间已删除且服务重启后，可从旧目录'+mode+'切换到另一可用空间',
        await page.evaluate(target=>state.workspaceId===target.id&&state.meta.workspace.id===target.id&&
          state.meta.workspace.project_id===target.project_id&&state.view==='workbench'&&
          new URL(location.href).searchParams.get('workspace_id')===target.id&&!state.pageReadIssue,target));
      if(!refresh)check('直接切换的预检使用旧令牌，核对来源后重新读取目标空间',
        preflights[0]==='old'&&preflights[1]==='new');
      assert.deepEqual(await directory(),saved);
    }
    check('重新进入未恢复已删除空间或更改其他空间，页面没有提交写操作',writes.length===0);
    await openDirectory();
    const saved=await directory(),blocked=saved.find(w=>w.id===created.id);
    const token=await page.evaluate(()=>state.meta.csrf_token);
    let removed;
    await page.route('**/api/session',async route=>{
      if(route.request().headers()['x-agent-workspace']===blocked.id)removed=await removeSpace(blocked,token);
      await route.continue();
    });
    await page.locator('#workspace-enter-'+blocked.id).click();
    await page.locator('#workspace-switch-dialog[open] #workspace-switch-retry').waitFor({timeout:10000});
    await page.unroute('**/api/session');
    check('预检期间目标空间被其他窗口删除，留在原空间且允许取消',
      removed?.deleted&&await page.evaluate(id=>state.workspaceId===id&&state.meta.workspace.id===id&&
        new URL(location.href).searchParams.get('workspace_id')===id&&!$('#workspace-switch-cancel').disabled,spaces[2].id));
    await page.locator('#workspace-switch-cancel').click();
    assert.deepEqual(await directory(),saved.map(w=>w.id===blocked.id?removed:w));
    check('取消后不自动恢复已删除目标或提交其他更改',writes.length===0);
    check('浏览器无未捕获错误',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));console.log('Evidence: '+output);
  }finally{if(browser)await browser.close();await stopServer();await fs.writeFile(path.join(output,'server.log'),serverLog);}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

