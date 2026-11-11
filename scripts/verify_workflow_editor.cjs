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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-editor-'));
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
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const a=await api('/api/agents',{name:'跨团队项目进展与交付风险核对智能体',description:'编辑器验收',runtime:'mock',model:'',options:{},prompt:'按节点目标整理内容。',skills:[],mcp_servers:[],revision:0,definition});
      const nodes=Array.from({length:6},(_,n)=>({id:'step-'+(n+1),name:'第 '+(n+1)+' 步：跨团队项目事实、依赖与交付风险核对',goal:Array.from({length:10},()=> '逐项核对材料来源 <draft>、负责人和截止时间，说明缺失输入、风险依据与下一步。').join('\n'),agent_id:a.id,agent_revision:1,depends_on:n?['step-'+n]:[]}));
      window.auditWorkflow=await api('/api/workflows',{name:'跨团队项目进展与交付风险复盘工作流（上海项目组及客户协作办公室）',description:'逐项核对输入、依赖与执行结论。',nodes,revision:0});navigate('workflows');
    });
    await page.waitForFunction(()=>!state.busy&&!!document.querySelector('[data-edit-flow]'));
    const id=await page.evaluate(()=>auditWorkflow.id),trigger=page.locator('[data-edit-flow="'+id+'"]'),dialog=page.locator('#flow-editor-dialog'),inspector=page.locator('#flow-inspector'),editorBody=dialog.locator('.flow-editor-body'),submit=dialog.locator('[type=submit]');
    const settled=()=>page.waitForFunction(()=>document.getElementById('flow-editor-dialog').dataset.compact===String(flowIsMobile())&&!controlsQueued);
    const choose=async value=>{await page.locator('#flow-node-picker').selectOption(value,{force:true});await page.waitForFunction(value=>flowDesign.selected===value&&!controlsQueued,value);};
    const field=name=>inspector.locator('[data-design-field="'+name+'"]');
    await trigger.click();await settled();
    check('打开已保存流程显示版本与未修改状态',await page.locator('#flow-editor-state').innerText().then(t=>t.includes('v1')&&t.includes('尚无新更改'))&&await page.evaluate(()=>!flowEditorIsDirty()));
    check('窄布局直接进入节点配置，完整名称和目标可编辑',await page.evaluate(()=>flowDesign.mobilePane==='inspector')&&await field('name').inputValue()===await page.evaluate(()=>auditWorkflow.nodes[0].name)&&await field('goal').inputValue()===await page.evaluate(()=>auditWorkflow.nodes[0].goal));
    check('次要画布操作默认收起，所有原工具仍可用',await dialog.locator('.flow-tools-more').getAttribute('open')===null&&await dialog.locator('.flow-tools-more-body [data-flow-branch]').count()===1&&await dialog.locator('.flow-tools-more-body [data-flow-zoom]').count()===3&&await dialog.locator('.flow-tools-more-body [data-flow-rag-template]').count()===1);
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
      for(const width of [1024,1280,1440,1920]){
        await page.setViewportSize({width,height:768});
        for(const scale of ['100%','200%']){
          await page.evaluate(scale=>document.documentElement.style.fontSize=scale,scale);await settled();
          await page.evaluate(()=>flowSetMobilePane('inspector'));
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          const config=await dialog.evaluate(e=>{
            const b=e.querySelector('.flow-editor-body'),i=e.querySelector('#flow-inspector'),f=e.querySelector('.dialog-foot'),r=e.getBoundingClientRect();
            return {compact:e.dataset.compact,overflow:e.scrollWidth>e.clientWidth+1||b.scrollWidth>b.clientWidth+1,clipped:e.scrollHeight>e.clientHeight+2,scrollRegions:[e,...e.querySelectorAll('form,.flow-editor-body,.flow-designer,.flow-canvas-viewport,#flow-inspector')].map(x=>({id:x.id||x.className,height:x.clientHeight,scroll:x.scrollHeight,top:x.getBoundingClientRect().top,position:getComputedStyle(x).position,overflow:getComputedStyle(x).overflowY})),inside:r.top>=0&&r.bottom<=innerHeight,footer:f.getBoundingClientRect().bottom<=innerHeight,inspector:{width:i.clientWidth,height:i.clientHeight,overflow:i.scrollWidth>i.clientWidth+1},
              fonts:[...e.querySelectorAll('#flow-editor-state,#flow-metadata>summary,.flow-node-picker>span,#flow-inspector label,#flow-inspector .field-help,#flow-inspector legend,.dialog-foot .button')].filter(x=>x.checkVisibility()).map(x=>parseFloat(getComputedStyle(x).fontSize))};
          });
          await page.evaluate(()=>flowSetMobilePane('canvas'));
          const canvas=await page.evaluate(()=>{
            const c=document.querySelector('.flow-canvas-node'),e=document.getElementById('flow-editor-dialog'),b=e.querySelector('.flow-editor-body');
            return {ratio:c.getBoundingClientRect().width/c.offsetWidth,scale:flowCanvasScale(),overflow:b.scrollWidth>b.clientWidth+1,logical:flowPositions()['step-1']};
          });
          await dialog.locator('.flow-tools-more>summary').click();
          const tools=await dialog.locator('.flow-tools-more-body').evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth,actions:[...e.querySelectorAll('.button')].map(b=>b.getBoundingClientRect().height>=44&&b.scrollWidth<=b.clientWidth+1),font:parseFloat(getComputedStyle(e.querySelector('.button')).fontSize)}));
          await dialog.locator('.flow-tools-more>summary').click();await page.evaluate(()=>flowSetMobilePane('inspector'));
          geometry.push({theme,width,scale,config,canvas,tools});
          check(theme+' / '+width+' / '+scale+'：配置空间、文字缩放、画布和保存操作正常',!config.overflow&&!config.clipped&&config.inside&&config.footer&&!config.inspector.overflow&&config.inspector.height>=360&&config.inspector.width>=(config.compact==='true'?700:350)&&config.fonts.every(f=>f>=(scale==='200%'?26:13))&&!canvas.overflow&&Math.abs(canvas.ratio-canvas.scale)<.02&&canvas.logical.x===36&&tools.width>=tools.scroll-1&&tools.actions.every(Boolean)&&tools.font>=(scale==='200%'?28:14));
        }
      }
      await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();await field('name').focus();await field('name').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
      await page.screenshot({path:path.join(output,'workflow-editor-large-'+theme+'.png')});
      await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();await editorBody.evaluate(e=>e.scrollTop=0);
      await page.screenshot({path:path.join(output,'workflow-editor-'+theme+'.png')});
    }
    check('改变主题、宽度、字号和查看工具不会修改流程',await page.evaluate(()=>!flowEditorIsDirty()&&flowDesign.nodes.length===6));
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    await page.locator('#flow-pane-inspector').focus();await page.keyboard.press('ArrowLeft');
    check('键盘可切到画布并更新页签状态',await page.locator('#flow-pane-canvas').getAttribute('aria-selected')==='true'&&await inspector.isHidden());
    await page.keyboard.press('ArrowRight');
    check('键盘切回配置不会丢失选中节点',await page.locator('#flow-pane-inspector').getAttribute('aria-selected')==='true'&&await page.evaluate(()=>flowDesign.selected==='step-1')&&await inspector.isVisible());
    await choose('step-3');await page.locator('#flow-pane-canvas').click();await page.evaluate(()=>flowRevealNode());
    await page.locator('#flow-canvas-region').focus();await page.keyboard.press('+');
    check('画布缩放叠加字号比例，仍保留逻辑坐标',await page.evaluate(()=>Math.abs(flowCanvasZoom()-1.2)<.001&&Math.abs(flowCanvasScale()-2.4)<.001&&flowPositions()['step-3'].x===676));
    await page.keyboard.press('0');
    const before=await page.evaluate(()=>flowPositions()['step-3']),handle=page.locator('[data-flow-drag=step-3]');
    await page.evaluate(()=>flowRevealNode());const rect=await handle.boundingBox();
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();await page.mouse.move(rect.x+rect.width/2+64,rect.y+rect.height/2,{steps:5});await page.mouse.up();
    const moved=await page.evaluate(()=>flowPositions()['step-3']);
    check('200% 字号拖动按正确比例移动并对齐八像素网格',moved.x===Math.round((before.x+64/2)/8)*8&&moved.y===before.y&&await page.evaluate(()=>flowDesign.zoom===1));
    await page.setViewportSize({width:1440,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='100%');await settled();
    check('字号恢复后保留原逻辑布局位置',await page.evaluate(x=>flowPositions()['step-3'].x===x,moved.x));
    await choose('step-1');
    const updated='已更新的交付核对目标。\n'+await page.evaluate(()=>auditWorkflow.nodes[0].goal);
    await field('goal').fill(updated);
    check('实际编辑后显示尚未保存状态',await page.locator('#flow-editor-state').innerText().then(t=>t.includes('有未保存的更改')));
    await field('goal').focus();await field('goal').evaluate(e=>{e.setSelectionRange(12,40,'backward');e.scrollTop=60;});await inspector.evaluate(e=>e.scrollTop=180);
    const reading=await field('goal').evaluate(e=>({start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection,top:e.scrollTop,inspector:e.closest('#flow-inspector').scrollTop}));
    await choose('step-2');await choose('step-1');
    const restored=await field('goal').evaluate(e=>({start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection,top:e.scrollTop,inspector:e.closest('#flow-inspector').scrollTop}));
    check('往返节点保留目标选区、方向和阅读位置',JSON.stringify(restored)===JSON.stringify(reading)&&await field('goal').inputValue()===updated);
    await field('goal').focus();await page.keyboard.press('Escape');await page.waitForFunction(()=>document.getElementById('confirm-dialog').open);
    await page.locator('#confirm-dialog .dialog-foot [data-close]').click();await page.waitForFunction(()=>!document.getElementById('confirm-dialog').open);
    check('取消放弃更改回到正在编辑的目标',await page.evaluate(()=>document.activeElement?.dataset.designField==='goal')&&await field('goal').inputValue()===updated);
    await choose('step-6');await inspector.locator('[data-design-toggle=condition]').check();
    await inspector.locator('[data-condition-field=value]').fill('UNIQUE_NEVER_MATCH_8a76');await inspector.locator('[data-condition-field=operator]').selectOption('not_contains',{force:true});await settled();
    check('分支配置保持可编辑且同步到当前节点',await page.evaluate(()=>flowDesign.nodes[5].condition.operator==='not_contains'&&flowDesign.nodes[5].condition.value==='UNIQUE_NEVER_MATCH_8a76'));
    await inspector.locator('[data-flow-delete]').click();await page.locator('[data-flow-undo]').click();await settled();
    check('删除与撤销恢复节点及其分支规则',await page.evaluate(()=>flowDesign.nodes.length===6&&flowDesign.selected==='step-6'&&flowDesign.nodes[5].condition.value==='UNIQUE_NEVER_MATCH_8a76'));
    await page.locator('[data-add-flow-node]').click();await settled();const added=await page.evaluate(()=>flowDesign.selected);
    await choose('step-1');await submit.click();await page.waitForFunction(()=>!document.getElementById('flow-editor-error').hidden);
    check('保存定位未完成的其他节点并提供修正入口',await page.evaluate(id=>flowDesign.selected===id,added)&&await page.locator('[data-flow-focus-invalid]').isVisible());
    await page.locator('[data-flow-focus-invalid]').click();await field('goal').fill('核对完成后的总结。');
    let saves=0;const savePattern='**/api/workflows/'+id;
    await page.route(savePattern,route=>{if(route.request().method()!=='POST')return route.continue();saves++;return saves===1?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：保存暂时不可用'})}):route.continue();});
    await submit.click();await page.waitForFunction(()=>flowSaveEditor.attempt?.uncertain&&!flowSaveEditor.busy);
    check('保存失败保留七个节点和修改，并显示核对操作',await page.evaluate(()=>flowDesign.nodes.length===7&&flowDesign.nodes[0].goal.startsWith('已更新'))&&await page.locator('[data-flow-save-action=review]').isVisible()&&saves===1);
    await page.locator('[data-flow-save-action=review]').click();await page.waitForFunction(()=>!flowSaveEditor.busy&&flowSaveEditor.issue?.latest);
    check('核对原保存只读取版本，不重复提交',saves===1&&await page.evaluate(()=>flowSaveEditor.issue.latest.revision===1));
    await page.locator('[data-flow-save-action=retry]').click();
    await page.waitForFunction(()=>!document.getElementById('flow-editor-dialog').open&&!state.busy);
    await page.waitForFunction(id=>state.flows.workflows.find(w=>w.id===id)?.revision===2,id);
    check('明确重试保存为 v2，节点内容和布局完整保留',saves===2&&await page.evaluate(({id,x})=>{const w=state.flows.workflows.find(w=>w.id===id);return w.nodes.length===7&&w.nodes[0].goal.startsWith('已更新')&&flowLoadLayout(id)['step-3'].x===x;},{id,x:moved.x}));
    await trigger.click();await settled();
    check('重开已保存版本显示干净状态和保存布局',await page.locator('#flow-editor-state').innerText().then(t=>t.includes('v2')&&t.includes('尚无新更改'))&&await page.evaluate(x=>flowPositions()['step-3'].x===x,moved.x));
    await dialog.locator('.dialog-foot [data-close]').click();await page.waitForFunction(()=>!document.getElementById('flow-editor-dialog').open);
    await page.locator('[data-start-flow="'+id+'"]').click();await page.waitForFunction(()=>flowStartEditor.ready&&!flowStartEditor.opening);await page.locator('#flow-start-form [type=submit]').click();
    await page.waitForFunction(()=>state.flowDetail?.run?.status==='SUCCEEDED'&&!document.getElementById('flow-start-dialog').open,null,{timeout:60000});
    check('保存后的真实流程成功执行七个模拟节点',await page.evaluate(()=>Object.values(state.flowDetail.run.nodes).length===7&&Object.values(state.flowDetail.run.nodes).every(n=>n.status==='SUCCEEDED')));
    await page.evaluate(()=>{state.flowSection='definitions';navigate('workflows');});await page.waitForFunction(()=>!state.busy&&!!document.getElementById('flow-definition-directory'));
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await page.locator('[data-flow-new]').first().click();await settled();
    check('新建在大字号下仍能填写基本信息且保存操作可见',await page.evaluate(()=>document.activeElement?.id==='flow-name')&&await dialog.evaluate(e=>e.scrollHeight<=e.clientHeight+2&&e.querySelector('.dialog-foot').getBoundingClientRect().bottom<=innerHeight));
    await page.locator('#flow-name').fill('本地草稿恢复验收');await page.locator('#flow-description').fill('草稿保留后继续编辑。');
    await page.locator('#flow-pane-inspector').click();await field('goal').fill('整理输入并给出结论。');await page.locator('#flow-keep-draft').click();
    await page.waitForFunction(()=>!document.getElementById('flow-editor-dialog').open&&!!document.getElementById('flow-draft-resume'));await page.reload();await page.waitForFunction(()=>state.connected&&!state.busy&&!!document.getElementById('flow-draft-resume'));
    await page.locator('#flow-draft-resume').click();await settled();
    check('刷新恢复草稿后仍显示未保存状态并保留内容',await page.locator('#flow-name').inputValue()==='本地草稿恢复验收'&&await page.evaluate(()=>flowDesign.nodes[0].goal==='整理输入并给出结论。')&&await page.locator('#flow-editor-state').innerText().then(t=>t.includes('有未保存的更改')));
    await submit.click();await page.waitForFunction(()=>!document.getElementById('flow-editor-dialog').open&&!state.busy);
    check('恢复草稿可实际保存为新工作流',await page.evaluate(()=>state.flows.workflows.some(w=>w.name==='本地草稿恢复验收'&&w.revision===1)&&!readFlowDraft()));
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({passed:checks.length,checks,geometry,errors},null,2));console.log('Evidence: '+output);
  }finally{
    if(browser)await browser.close();
    if(server.exitCode===null){server.kill('SIGINT');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    await fs.writeFile(path.join(output,'server.log'),serverLog);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

