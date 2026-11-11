/* Real mock-runtime task in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-editor-'));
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
      const folder='project-delivery-review-and-evidence-checklist',description='用于跨团队项目交付的材料梳理、负责人核对与风险分析。'.repeat(24);
      const content='---\nname: '+folder+'\ndescription: "'+description+'"\n---\n\n# 项目交付复盘\n\n'+Array.from({length:90},(_,i)=>(i+1)+'. 核对交付材料 <draft> 与来源；说明负责人、完成时间、风险依据及下一步。').join('\n');
      const files={'SKILL.md':{encoding:'utf-8',content}};
      for(let i=0;i<24;i++)files['references/project-'+(i+1)+'/cross-team-delivery-review-checklist.md']={encoding:'utf-8',content:'# 第 '+(i+1)+' 组交付核对\n\n'+('请逐项核对风险、责任人与来源。\n'.repeat(100))};
      files['assets/evidence.bin']={encoding:'base64',content:'//79/A=='};
      const s=await api('/api/skills',{folder,files,revision:0,request_id:'skill-save-'+crypto.randomUUID()}),published=await api('/api/skills/'+s.id+'/publish',{revision:s.revision,version:s.version});
      files['SKILL.md'].content+='\n\n## v2 新增复核要点\n对照负责人再次核对。';
      window.auditSkill=await api('/api/skills/'+s.id,{folder,files,revision:published.revision,request_id:'skill-save-'+crypto.randomUUID()});navigate('skills');
    });await page.waitForFunction(()=>!state.busy&&!!document.querySelector('[data-skill-view]'));
    const id=await page.evaluate(()=>auditSkill.id),dialog=page.locator('#skill-editor-dialog'),field=page.locator('#skill-file-content'),body=dialog.locator('.dialog-body'),list=page.locator('#skill-file-list'),ref='references/project-8/cross-team-delivery-review-checklist.md';
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const open=async part=>{await page.locator('#skill-control-'+id+'-'+part).click();await page.waitForFunction(()=>document.getElementById('skill-editor-dialog').open&&!state.skillOpening);await settled();};
    const close=async()=>{await dialog.locator('.dialog-foot [data-close]').click();await page.waitForFunction(()=>!document.getElementById('skill-editor-dialog').open);};
    const pane=async name=>{if(await page.locator('#skill-editor-panes').isVisible())await page.locator('#skill-pane-'+name).click();};
    const choose=async path=>{await pane('files');await page.locator('#skill-file-search').fill(path);await page.locator('#skill-file-search').press('ArrowDown');await page.keyboard.press('Enter');await settled();};
    await page.locator('#skill-search').fill('项目交付');await page.locator('#skill-filter').selectOption('published',{force:true});await settled();
    check('最新草稿仍显示可选用的已发布旧版本',await page.locator('#skill-card-'+id+' .skill-availability').innerText().then(t=>t.includes('v1')&&t.includes('v2')));
    await open('view');
    check('查看真实技能显示 v2 草稿、完整内容和 26 个文件',await page.evaluate(()=>skillEditor.version===2&&skillEditor.readonly&&Object.keys(skillEditor.files).length===26)&&await field.inputValue().then(t=>t.includes('v2 新增复核要点')&&t.includes('<draft>')));
    check('已有技能默认收起包信息，主要阅读操作直接可用',!(await page.locator('#skill-package-settings').evaluate(e=>e.open))&&await page.locator('#skill-edit-latest').isVisible()&&await field.getAttribute('readonly')!==null);
    const original=await field.inputValue();await field.evaluate(e=>{e.focus();e.setSelectionRange(1200,1240,'backward');e.scrollTop=700;});const reading=await field.evaluate(e=>({start:e.selectionStart,end:e.selectionEnd,dir:e.selectionDirection,top:e.scrollTop}));
    await page.locator('#skill-pane-content').focus();await page.keyboard.press('End');
    check('键盘切换完整文件导航并更新页签语义',await page.locator('#skill-pane-files').getAttribute('aria-selected')==='true'&&await page.locator('#skill-editor-files').getAttribute('role')==='tabpanel'&&await page.locator('#skill-file-search').isVisible());
    await page.locator('#skill-file-search').fill('project-8/');await page.locator('#skill-file-search').press('Enter');
    check('搜索定位嵌套路径，键盘进入匹配文件',await page.locator('#skill-file-count').innerText()==='1 / 26 个文件'&&await page.evaluate(()=>document.activeElement?.dataset.skillFile==='references/project-8/cross-team-delivery-review-checklist.md'));
    await page.keyboard.press('Enter');await settled();
    check('选择文件自动返回正文并显示完整路径',await page.locator('#skill-current-path').innerText()===ref&&await page.evaluate(()=>document.activeElement?.id==='skill-file-content'&&skillEditor.pane==='content'));
    await choose('SKILL.md');
    check('往返文件保留选区、选取方向和文本滚动位置',await field.evaluate((e,r)=>e.selectionStart===r.start&&e.selectionEnd===r.end&&e.selectionDirection===r.dir&&Math.abs(e.scrollTop-r.top)<2,reading));
    await page.locator('#skill-file-wrap').uncheck();await settled();
    check('关闭自动换行可横向阅读源码，不修改文本或草稿状态',await field.evaluate(e=>e.scrollWidth>e.clientWidth+100)&&await field.inputValue()===original&&await page.evaluate(()=>!skillEditor.dirty));
    await page.locator('#skill-file-wrap').check();await pane('files');await page.locator('[data-skill-file-search-clear]').click();await pane('content');
    for(const width of [1024,1280,1440,1920]){
      await page.setViewportSize({width,height:768});
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();await pane('content');await body.evaluate(e=>e.scrollTop=0);
        const row=await dialog.evaluate((e,args)=>{
          const f=e.querySelector('#skill-file-content'),b=e.querySelector('.dialog-body'),foot=e.querySelector('.dialog-foot'),root=parseFloat(getComputedStyle(document.documentElement).fontSize),font=s=>parseFloat(getComputedStyle(e.querySelector(s)).fontSize);
          return {...args,root,dialog:[e.clientWidth,e.scrollWidth,e.clientHeight,e.scrollHeight],field:[f.clientWidth,f.clientHeight,f.scrollWidth,f.getBoundingClientRect().top,f.getBoundingClientRect().bottom],body:[b.getBoundingClientRect().top,b.getBoundingClientRect().bottom],footer:[foot.getBoundingClientRect().top,foot.getBoundingClientRect().bottom],fonts:[font('h2'),font('#skill-editor-status'),font('#skill-current-path'),font('#skill-file-content'),font('#skill-edit-latest')],buttons:[...foot.querySelectorAll('button')].filter(x=>x.checkVisibility()).map(x=>{const r=x.getBoundingClientRect();return {height:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom};}),compact:e.dataset.compact==='true'};
        },{width,theme,scale});
        await pane('files');Object.assign(row,await list.evaluate(e=>({files:[e.clientWidth,e.clientHeight,e.scrollWidth],fileFont:parseFloat(getComputedStyle(e.querySelector('.skill-file-item')).fontSize),folderFont:parseFloat(getComputedStyle(e.querySelector('.skill-file-name small')).fontSize)})));geometry.push(row);
        check(width+'px '+theme+' '+scale+'：正文与文件导航可读，主要操作完整可达',row.dialog[0]+2>=row.dialog[1]&&row.dialog[2]+2>=row.dialog[3]&&row.field[0]>=560&&row.field[1]>=340&&row.field[2]<=row.field[0]+2&&row.field[3]>=row.body[0]-2&&row.field[4]<=row.footer[0]+4&&row.footer[1]<=752&&row.fonts[0]>=row.root*1.3&&row.fonts.slice(1).every(n=>n>=row.root*.8)&&row.files[1]>=200&&row.files[2]<=row.files[0]+2&&row.fileFont>=row.root*.875&&row.folderFont>=row.root*.8&&row.buttons.every(b=>b.height>=44&&b.left>=16&&b.right<=width-16&&b.top>=row.footer[0]&&b.bottom<=row.footer[1]));
        if(width===1024&&scale==='200%'){await page.screenshot({path:path.join(output,'files-large-'+theme+'.png')});await pane('content');await field.evaluate(e=>{e.setSelectionRange(0,0);e.scrollTop=0;});await page.screenshot({path:path.join(output,'content-large-'+theme+'.png')});}
      }
    }
    await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();await page.locator('#skill-file-search').focus();await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    check('字号放大后保留正在操作的文件导航和焦点',await page.evaluate(()=>skillEditor.pane==='files'&&document.activeElement?.id==='skill-file-search'));
    await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();await field.focus();await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    check('字号放大后保留正在阅读的正文和焦点',await page.evaluate(()=>skillEditor.pane==='content'&&document.activeElement?.id==='skill-file-content'));
    await page.setViewportSize({width:1024,height:768});await settled();await pane('content');
    await page.locator('#skill-package-settings-toggle').click();await page.locator('#skill-version').selectOption('1',{force:true});await page.waitForFunction(()=>skillEditor.version===1&&!state.skillOpening);await settled();
    check('切换历史版本读取真实 v1 内容，不混入 v2 更改',!(await field.inputValue()).includes('v2 新增复核要点')&&await page.locator('#skill-editor-status').innerText().then(t=>t.includes('只读')&&t.includes('v1')));
    await page.locator('#skill-edit-latest').click();await page.waitForFunction(()=>!skillEditor.readonly&&skillEditor.version===2&&!state.skillOpening);await settled();
    check('从旧版阅读进入编辑时明确读取最新 v2',await field.inputValue().then(t=>t.includes('v2 新增复核要点'))&&await page.locator('#skill-save').isVisible()&&!(await page.locator('#skill-edit-latest').isVisible()));
    await field.fill((await field.inputValue())+'\n编辑器验收补充。');await field.evaluate(e=>{e.focus();e.setSelectionRange(1250,1280,'backward');e.scrollTop=800;});await page.keyboard.press('Escape');await page.waitForFunction(()=>document.getElementById('confirm-dialog').open);await page.locator('#confirm-dialog [data-close]').first().click();await page.waitForFunction(()=>!document.getElementById('confirm-dialog').open);
    check('取消放弃更改后仍可继续编辑原文件',await page.evaluate(()=>document.getElementById('skill-editor-dialog').open&&skillEditor.dirty&&document.activeElement?.id==='skill-file-content')&&await field.inputValue().then(t=>t.endsWith('编辑器验收补充。')));
    await pane('files');await page.locator('#skill-resource-tools-toggle').click();await page.locator('#skill-new-path').fill('../invalid.md');await page.locator('[data-skill-add-file]').click();
    check('非法文件路径给出可读错误，原文件集合保持完整',await page.locator('#skill-editor-error').innerText().then(t=>t.includes('相对路径'))&&await page.evaluate(()=>Object.keys(skillEditor.files).length===26));
    await page.locator('#skill-new-path').fill('references/new-checklist.md');await page.locator('[data-skill-add-file]').click();await settled();await field.fill('# 新核对表\n\n核对负责人和截止时间。');
    check('新增文本文件自动打开正文、清除旧路径错误并标记未保存',await page.evaluate(()=>skillEditor.path==='references/new-checklist.md'&&skillEditor.dirty&&skillEditor.pane==='content'&&document.getElementById('skill-editor-error').hidden)&&await page.locator('#skill-editor-status').innerText().then(t=>t.includes('未保存')));
    await pane('files');await page.locator('#skill-resource-tools').evaluate(e=>e.open=true);await page.locator('#skill-resource-upload').setInputFiles([{name:'guide.txt',mimeType:'text/plain',buffer:Buffer.from('补充核对指南\n请核对来源。')},{name:'chart.bin',mimeType:'application/octet-stream',buffer:Buffer.from([255,254,253,252])}]);await page.waitForFunction(()=>!skillEditor.resourceUpload&&skillEditor.resourceNotice?.kind==='success');await settled();
    check('实际上传保留文本与二进制资源，并更新包内文件数',await page.evaluate(()=>Object.keys(skillEditor.files).length===29&&skillEditor.files['assets/guide.txt'].encoding==='utf-8'&&skillEditor.files['assets/chart.bin'].encoding==='base64'));
    await choose('assets/chart.bin');
    check('二进制文件显示明确说明，不误当作文本编辑',await page.locator('#skill-binary-info').isVisible()&&!(await field.isVisible())&&!(await page.locator('.skill-wrap-control').isVisible()));
    await page.locator('[data-skill-remove-file]').click();await settled();
    check('移除文件后回到根说明，原其他文件继续保留',await page.evaluate(()=>!skillEditor.files['assets/chart.bin']&&skillEditor.path==='SKILL.md'&&Object.keys(skillEditor.files).length===28));
    await choose(ref);await field.fill((await field.inputValue())+'\n本页新增核对。');await page.locator('#skill-file-wrap').uncheck();await field.evaluate(e=>{e.focus();e.setSelectionRange(120,150,'backward');e.scrollTop=500;});const savedReading=await field.evaluate(e=>({start:e.selectionStart,end:e.selectionEnd,dir:e.selectionDirection,top:e.scrollTop}));
    await pane('files');await page.locator('#skill-save').click();await page.waitForFunction(()=>skillEditor.version===3&&!skillEditor.saving);await settled();
    check('实际保存为 v3 后保留当前文件、文件查找和导航页签',await page.evaluate(path=>skillEditor.path===path&&skillEditor.fileQuery===path&&skillEditor.pane==='files'&&!skillEditor.dirty&&!skillEditor.wrap,ref));
    await pane('content');
    check('保存后返回正文保留选区、方向、滚动与换行偏好',await field.evaluate((e,r)=>e.selectionStart===r.start&&e.selectionEnd===r.end&&e.selectionDirection===r.dir&&Math.abs(e.scrollTop-r.top)<2,savedReading)&&!(await page.locator('#skill-file-wrap').isChecked()));
    await page.locator('[data-skill-validate]').click();await page.waitForFunction(()=>document.getElementById('skill-validation-result').textContent.includes('校验通过'));
    check('完整包通过后端标准校验',await page.locator('#skill-validation-result').innerText().then(t=>t.includes('标准包校验通过')));
    await page.locator('#skill-publish-current').click();await page.waitForFunction(()=>skillEditor.version===3&&skillEditor.status==='PUBLISHED'&&!skillEditor.saving);await settled();
    check('发布 v3 后保留当前文件与阅读方式，状态切到只读',await page.evaluate(path=>skillEditor.readonly&&skillEditor.path===path&&!skillEditor.wrap,ref)&&await field.isEditable()===false);
    await close();await page.waitForFunction(id=>document.activeElement?.id==='skill-control-'+id+'-view',id);
    check('查看、编辑、保存、发布后关闭仍返回原目录入口',true);
    await page.route('**/api/skills/'+id+'*',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：技能读取暂不可用'})}),{times:1});
    await page.locator('#skill-control-'+id+'-edit').click();await page.waitForFunction(()=>document.getElementById('skill-opening-dialog').open&&!document.getElementById('skill-opening-retry').hidden);
    check('打开失败保留目录上下文并提供重新读取',await page.locator('#skill-opening-status').innerText().then(t=>t.includes('测试注入'))&&!(await dialog.isVisible()));
    await page.locator('#skill-opening-retry').click();await page.waitForFunction(()=>document.getElementById('skill-editor-dialog').open&&!state.skillOpening);await settled();
    check('重新读取进入同一技能最新发布版本',await page.evaluate(id=>skillEditor.id===id&&skillEditor.version===3&&!skillEditor.readonly,id));
    await choose(ref);await field.fill((await field.inputValue())+'\n原请求保存内容。');
    let saves=0;const savePattern='**/api/skills/'+id+'*';await page.route(savePattern,async route=>{if(route.request().method()!=='POST'||new URL(route.request().url()).pathname!=='/api/skills/'+id)return route.continue();saves++;if(saves===1){await route.fetch();return route.abort('failed');}return route.continue();});
    await page.locator('#skill-save').click();await page.waitForFunction(()=>skillEditor.saveAttempt?.uncertain&&!skillEditor.saving);
    check('保存响应中断后保留文件与核对入口',await page.locator('[data-skill-save-review]').isVisible()&&await field.inputValue().then(t=>t.includes('原请求保存内容。'))&&saves===1);
    await field.fill((await field.inputValue())+'\n断网后的后续修改。');await page.locator('[data-skill-save-review]').click();await page.waitForFunction(()=>skillEditor.saveRecovery?.receipt&&skillEditor.saveRecovery?.latest&&!skillEditor.reviewing);
    check('只读核对找到实际已保存 v4，不重复提交',await page.evaluate(()=>skillEditor.saveRecovery.receipt.version===4&&skillEditor.saveRecovery.latest.version===4)&&saves===1);
    await page.locator('#skill-comparison-4').click();await page.locator('#skill-save-recovery ul').evaluate(e=>e.scrollTop=150);const comparisonTop=await page.locator('#skill-save-recovery ul').evaluate(e=>e.scrollTop);await page.locator('[data-skill-save-review]').click();await page.waitForFunction(()=>!skillEditor.reviewing);await settled();
    check('再次核对保留文件差异展开状态与列表阅读位置',await page.locator('[data-skill-comparison="4"]').evaluate(e=>e.open)&&Math.abs(await page.locator('#skill-save-recovery ul').evaluate(e=>e.scrollTop)-comparisonTop)<2&&saves===1);
    await page.locator('[data-skill-save-keep]').click();await page.waitForFunction(()=>skillEditor.version===5&&!skillEditor.saving&&!skillEditor.saveRecovery);await settled();
    check('明确保留本页修改后保存为 v5，原 v4 和已发布 v3 均可追溯',saves===2&&await page.evaluate(async({id,ref})=>{const current=await api('/api/skills/'+id),old=await api('/api/skills/'+id+'?version=4');return current.version===5&&current.package.files[ref].content.includes('断网后的后续修改。')&&!old.package.files[ref].content.includes('断网后的后续修改。')&&current.versions.find(v=>v.version===3).status==='PUBLISHED';},{id,ref}));
    await close();await page.waitForFunction(id=>document.activeElement?.id==='skill-control-'+id+'-edit',id);
    check('读取重试与保存恢复后关闭仍返回原编辑入口',true);
    await page.locator('#skill-create').click();await settled();
    check('创建新技能展开必需的包名称并给出可编辑初始内容',await page.locator('#skill-package-settings').evaluate(e=>e.open)&&await page.locator('#skill-folder').isEditable()&&await page.evaluate(()=>document.activeElement?.id==='skill-folder'));
    await page.locator('#skill-folder').fill('new-delivery-review');await page.locator('#skill-folder').press('Tab');await pane('content');await field.fill('---\nname: new-delivery-review\ndescription: 交付材料复核\n---\n\n# 复核方法\n逐项核对来源。');await page.locator('#skill-save').click();await page.waitForFunction(()=>skillEditor.version===1&&!skillEditor.saving);
    check('新建技能实际保存为独立草稿',await page.evaluate(()=>skillEditor.id!==auditSkill.id&&skillEditor.status==='DRAFT')&&await page.locator('#skill-folder').inputValue()==='new-delivery-review');
    await close();
    await page.evaluate(async()=>{const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');window.bindingAgent=await api('/api/agents',{name:'技能协作验收智能体',description:'核对材料',runtime:'mock',model:'',options:{},prompt:'按任务目标整理。',skills:[],mcp_servers:[],revision:0,definition});navigate('agents',bindingAgent.id);});await page.waitForFunction(()=>!state.busy&&state.agents.some(a=>a.name==='技能协作验收智能体'));
    const agentID=await page.evaluate(()=>bindingAgent.id);await page.locator('[data-edit-agent="'+agentID+'"]').first().click();await page.waitForFunction(()=>document.getElementById('agent-dialog').open&&!state.agentOpening);
    await page.locator('#agent-name').fill('技能协作验收智能体 · 保留未保存名称');await page.locator('#agent-config-tab-advanced').click();await page.locator('#agent-review-skills>summary').click();await page.locator('#agent-dialog button[data-manage-skills]').click();await page.waitForFunction(()=>state.view==='skills'&&!state.busy&&!!currentSkillManagementSession());
    await page.locator('#skill-filter').selectOption('all',{force:true});await settled();await open('view');await close();await page.locator('#skill-control-'+id+'-versions').click();await page.locator('#skill-control-'+id+'-bind-3').click();await page.waitForFunction(()=>document.getElementById('agent-dialog').open&&!state.skillManagementReturn);
    check('从 Agent 管理技能再返回，保留原未保存配置并固定选中 v3',await page.locator('#agent-name').inputValue()==='技能协作验收智能体 · 保留未保存名称'&&await page.evaluate(id=>state.agentSkillBindings.some(b=>b.skill_id===id&&b.version===3&&b.enabled),id));
    await page.locator('#agent-save').click();await page.waitForFunction(()=>!document.getElementById('agent-dialog').open&&!state.busy);
    check('实际保存 Agent 后保留所选已发布版本，未绑定最新草稿 v5',await page.evaluate(async({id,agentID})=>{const a=await api('/api/agents/'+agentID);return a.name==='技能协作验收智能体 · 保留未保存名称'&&a.skill_bindings.some(b=>b.skill_id===id&&b.version===3&&b.enabled);},{id,agentID}));
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));console.log('Evidence: '+output);
  }finally{
    if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});

