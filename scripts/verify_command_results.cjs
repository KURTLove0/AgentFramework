/* Global search results and filtered history with the mock runtime in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-command-results-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-commands', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [];
  const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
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

    const settle=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const sizes=async(width,theme,scale,height=768)=>{
      await page.setViewportSize({width,height});await page.locator('#appearance-select').selectOption(theme,{force:true});
      await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;window.scrollTo(0,0);},scale);await settle();
    };
    const at=selector=>page.locator(selector);
    page.setDefaultTimeout(10000);
    const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
    const input=at('#command-input'),results=at('#command-results'),selected=at('.command-option[aria-selected="true"]');
    const filter=kind=>at('[data-command-kind="'+kind+'"]');
    const loaded=async()=>{await page.waitForFunction(()=>state.commandSession&&Object.values(state.commandSession.sources).every(source=>!source.pending));await settle();};
    const open=async()=>{await at('[data-action="command"]').click();await loaded();};
    const search=async value=>{await input.fill(value);await loaded();};
    const seeded=await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'交付跟进助手',description:'核对项目进展与待办',runtime:'mock',model:'',options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
      const ids=[];
      for(const goal of ['检查交付进度','检查交付进度','核对产品范围与交付节点。'.repeat(20)+'华东 [v2.3] <img src=x> 交付安排']){
        const packet=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
        ids.push(packet.run.run_id);
      }
      return ids;
    });
    await page.waitForFunction(()=>state.counts.succeeded===3&&state.runs.every(r=>!r.job?.active),undefined,{timeout:30000});
    await page.evaluate(async id=>{await api('/api/tasks/'+id+'/archive',{archived:true,revision:0});},seeded[0]);
    await page.waitForFunction(()=>!state.busy);
    const within=async selector=>at(selector).evaluate(element=>{
      const parent=element.closest('#command-results,.command-context,#command-dialog');
      const box=parent.getBoundingClientRect(),rect=element.getBoundingClientRect();
      return rect.height>0&&rect.top>=box.top-1&&rect.bottom<=box.bottom+1&&rect.left>=box.left-1&&rect.right<=box.right+1;
    });
    const active=()=>page.evaluate(()=>document.activeElement.id);
    const selectedKey=()=>page.evaluate(()=>state.commandSelectedKey);
    const historyReady=async()=>{
      await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending&&runHistoryState().dataPath===runsRequest());await settle();
    };
    await sizes(1024,'light','100%');await open();await capture('recent');
    check('快捷命令下方直接显示最近任务',await selectedKey()==='command:new'&&await at('#cmd-1 .command-option-title').count()===1&&await at('.command-group-label').nth(1).innerText()==='最近任务');
    await search('交付');await capture('similar');
    check('首选项按展示顺序定位首条任务',await selectedKey()==='run:'+seeded[2]&&await input.getAttribute('aria-activedescendant')==='cmd-0');
    check('同名任务展示状态、智能体、时间和编号末尾，归档可辨认',await page.evaluate(ids=>{
      const labels=Array.from(document.querySelectorAll('.command-option')).map(option=>[option.getAttribute('aria-label'),option.innerText]);
      return ids.every((id,index)=>labels.some(([name,text])=>name.includes(id)&&text.includes(id.slice(-8))&&!text.includes(id)&&text.includes('交付跟进助手')&&text.includes('已完成')&&/\d\d:\d\d/.test(text)&&text.includes('已归档')===(index===0)));
    },seeded));
    await search('华东 [V2.3]');
    check('长目标末尾的匹配文字按原文标记，正则符号和 HTML 按文本处理',await selected.locator('mark').first().innerText()==='华东 [v2.3]'&&(await selected.innerText()).includes('<img src=x>')&&!await results.locator('img').count());
    check('截取可见片段的同时保留完整目标和编号',(await selected.getAttribute('aria-label')).includes('核对产品范围与交付节点。'.repeat(20))&&(await selected.locator('.command-option-copy').getAttribute('title')).includes(seeded[2]));
    await search(seeded[1].slice(10,22));
    check('可直接用编号的中段找回目标',await selectedKey()==='run:'+seeded[1]&&await selected.locator('mark').innerText()===seeded[1].slice(10,22));
    await search('检查交付进度');await at('#cmd-1').click();
    await page.waitForFunction(id=>state.selected===id&&!state.busy,seeded[0]);await open();
    check('鼠标打开非首项后重新搜索也能回到原记录',await selectedKey()==='run:'+seeded[0]&&await active()==='command-input');
    await search('检查交付进度 ');await input.press('Enter');await page.waitForFunction(id=>state.selected===id&&state.detail?.conversation?.id===id&&!state.busy,seeded[1]);await settle();await at('#task-chat-input').waitFor();
    await at('#task-chat-input').fill('请逐项核实前置条件，确认相关联系人和预计时间。'.repeat(5)+'演示清单 [A.2] <img src=x>');await at('#task-chat-form button[type=submit]').click();
    await at('.task-chat-answer').nth(1).waitFor();await page.waitForFunction(()=>!state.busy&&!state.detail?.run?.job?.active);
    await page.evaluate(()=>navigate('workbench'));await page.waitForFunction(()=>state.view==='workbench'&&!state.busy);
    await open();await search('演示清单 [a.2]');
    check('追问命中显示轮次、角色与原文片段',await selectedKey()==='run:'+seeded[1]&&(await selected.innerText()).includes('第 2 轮 · 你的要求')&&await selected.locator('.command-match-context mark').innerText()==='演示清单 [A.2]'&&!await selected.locator('img').count());
    await capture('conversation');await input.press('Enter');
    await at('#task-search-panel').waitFor();
    check('打开搜索结果定位对话，地址只含任务和轮次',new URL(page.url()).hash==='#/runs/'+seeded[1]+'/turn/2/user'&&await at('#task-search-input').inputValue()==='演示清单 [a.2]'&&(await at('#task-search-status').innerText()).includes('第 2 轮'));
    await page.evaluate(async id=>{await api('/api/tasks/'+id+'/name',{name:'新一轮计划',revision:0});},seeded[2]);
    await open();await search('华东 [v2.3]');
    check('修改名称后可分辨原目标命中和当前名称',await selected.locator('strong').innerText()==='新一轮计划'&&(await selected.locator('.command-match-context').innerText()).includes('任务目标')&&await selected.locator('mark').innerText()==='华东 [v2.3]');
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale);
      const size=width+'-'+theme+'-'+scale;
      const row=await page.evaluate(()=>{
        const dialog=document.getElementById('command-dialog'),option=dialog.querySelector('[aria-selected=true]'),list=document.getElementById('command-results');
        const within=(child,parent)=>{const a=child.getBoundingClientRect(),b=parent.getBoundingClientRect();return a.top>=b.top-1&&a.bottom<=b.bottom+1&&a.left>=b.left-1&&a.right<=b.right+1&&a.height>0;};
        return {width:innerWidth,scale:document.documentElement.style.fontSize,theme:document.documentElement.dataset.theme,
          overflow:[dialog,list,dialog.querySelector('.command-context'),dialog.querySelector('.command-foot')].some(el=>el.scrollWidth>el.clientWidth+1),
          visible:within(option,list)&&within(option.querySelector('mark'),option)&&within(list,dialog)&&within(dialog.querySelector('.command-foot'),dialog)&&within(dialog.querySelector('[data-close]'),dialog),
          font:parseFloat(getComputedStyle(option.querySelector('small')).fontSize),height:list.clientHeight};
      });
      geometry.push(row);
      check(size+' 搜索与选中行可见，编号和匹配片段随文字放大',!row.overflow&&row.visible&&row.font>=(scale==='200%'?24:12));
      if(width===1024)await capture(size);
    }
    await sizes(1024,'dark','200%');await input.press('Escape');
    // Keep the records unstarted and use the actual search API and cursor.
    await page.evaluate(async()=>{
      for(let i=0;i<53;i++)await api('/api/runs',{goal:'合规清单 '+String(i).padStart(2,'0'),runtime:'mock',start:false,grant:false,budget:{max_wall_seconds:600}});
    });
    await open();await search('合规清单');await filter('tasks').click();await input.focus();
    const history=at('#command-all-runs');
    await capture('pagination');
    check('完整历史入口在第一组，筛选计数不包含入口',await filter('tasks').locator('small').innerText()==='50'&&(await history.innerText()).includes('53 条任务')&&await within('#command-all-runs')&&await within('#command-page'));
    check('放大字号显示首条和页码工具栏',await within('#cmd-0')&&await within('#command-next')&&await at('#command-page').innerText()==='1–12 / 50');
    const pageAndIndex=()=>page.evaluate(()=>[state.commandPage,state.commandIndex].join('-'));
    await input.press('ArrowUp');
    check('向上跨到末页最后一项',await pageAndIndex()==='4-1'&&await within('#cmd-1')&&await input.getAttribute('aria-activedescendant')==='cmd-1');
    await input.press('ArrowDown');
    check('向下从末尾返回第一条',await pageAndIndex()==='0-0'&&await within('#cmd-0'));
    for(let i=0;i<12;i++)await input.press('ArrowDown');
    check('方向键连续跨组不需要切换焦点',await pageAndIndex()==='1-0'&&await active()==='command-input'&&await within('#cmd-0'));
    await input.press('ArrowUp');
    check('从第二组首项返回上一组末项',await pageAndIndex()==='0-11'&&await within('#cmd-11'));
    const last=await selectedKey();await input.press('Home');await input.press('Shift+ArrowDown');
    check('带修饰键的方向键保留输入框选区行为',await selectedKey()===last&&await input.evaluate(el=>el.selectionEnd>el.selectionStart));
    await input.press('Escape');await open();
    check('重开后恢复较远的记录并滚入视野',await selectedKey()===last&&await within('#cmd-11'));
    await filter('agents').click();
    check('切换类型隐藏无关的任务入口',await history.isHidden()&&await at('#command-empty-title').innerText()==='没有匹配的智能体');
    await filter('tasks').click();await history.focus();await page.keyboard.press('Enter');await historyReady();
    check('从对话跳转全部历史，保留关键词并包含归档',await at('#run-search').inputValue()==='合规清单'&&await page.evaluate(()=>state.runVisibility==='all'&&state.runPage.filtered_total===53&&state.runs.length===50));
    await at('[data-run-page="next"]').click();await historyReady();
    check('在历史中确实能找到最早的一条记录',await page.evaluate(()=>state.runCursorStack.length===1&&state.runs.length===3&&state.runs.some(r=>r.goal==='合规清单 00')));
    await at('#run-preset-save').click();await at('#run-preset-name').fill('所有合规记录');await at('#run-preset-confirm').click();
    await at('#run-presets-dialog').waitFor({state:'hidden'});
    check('在第二页保存条件时仍在第二页',await page.evaluate(()=>state.runCursorStack.length===1&&state.runs.length===3));
    await at('#run-presets').click();await at('[data-preset-action=apply]').click();await historyReady();
    check('重用保存的筛选从第一页读取完整匹配集',await page.evaluate(()=>state.search==='合规清单'&&!state.runCursor&&!state.runCursorStack.length&&state.runs.length===50&&state.runPage.filtered_total===53));
    await at('[data-run-page="next"]').click();await historyReady();
    await at('#run-favorites-filter').click();await historyReady();
    await at('#run-filters-toggle').click();await at('#run-after').fill('2020-10-01');await at('#run-after').press('Tab');await historyReady();
    await open();await history.click();await historyReady();
    check('当前页面已有翻页、收藏和日期条件时回到完整匹配第一页',await page.evaluate(()=>state.runCursor===null&&!state.runCursorStack.length&&!state.runDateDraft&&!state.runAfter&&!state.runFiltersOpen&&state.runFavorites==='all'&&state.runPage.filtered_total===53));
    // Simulate a single unavailable source and a slow request without replacing
    // the other catalogs or the run-history route.
    let fail=false,release,hold=false;const searches=[];
    await page.route('**/api/runs?**',async route=>{
      const params=new URL(route.request().url()).searchParams;
      if(params.get('limit')==='50'&&!params.has('sort')&&params.has('search')){
        searches.push(params.get('search'));
        if(fail)return route.fulfill({status:503,json:{error:'任务目录稍后恢复 <img src=x>'}});
        if(hold){hold=false;await new Promise(resolve=>{release=resolve;});}
      }
      await route.continue();
    });
    await open();await filter('all').click();
    fail=true;await search('交付');await capture('retry');
    check('任务来源不可用时仍能选择其他类型，不解析错误详情中的标记',await selectedKey()!=='run:'+seeded[2]&&await results.isVisible()&&!await at('#command-errors img').count()&&await at('#command-retry-runs').isVisible());
    await filter('commands').click();
    check('独立类型不受其他来源失败影响',await at('#command-empty-title').innerText()==='没有匹配的命令'&&await at('#command-retry-runs').isHidden());
    await filter('tasks').click();
    check('失败来源保留重试入口，不能误报为空结果',await at('#command-empty-title').innerText()==='搜索尚未完成'&&await within('#command-retry-runs'));
    fail=false;await at('#command-retry-runs').focus();await page.keyboard.press('Enter');await loaded();
    check('重试后回到搜索框，读回任务并保留筛选',await active()==='command-input'&&await selectedKey().then(key=>key.startsWith('run:'))&&await filter('tasks').getAttribute('aria-pressed')==='true');
    const long='示'.repeat(201);await search(long);
    check('过长关键词提示缩短，没有无效请求和重试',!searches.includes(long)&&!await at('#command-retry-runs').count()&&await at('#command-empty-title').innerText()==='关键词过长'&&(await at('#command-empty-help').innerText()).includes('200'));
    await input.press('Escape');await open();
    check('重开超长词后仍然避免无效读取',await input.inputValue()===long&&!searches.includes(long));
    await filter('all').click();
    const exact='😃'.repeat(200);await search(exact);
    check('任务上限按 Unicode 字符计算',searches.includes(exact)&&!await at('#command-retry-runs').count());
    hold=true;release=null;await input.fill('交付');await at('.command-option').first().waitFor();
    for(let i=0;!release&&i<150;i++)await delay(20);
    assert.ok(release,'Delayed search did not reach run catalog');
    check('部分结果可先行选择',await selectedKey().then(key=>key.startsWith('agent:'))&&await results.getAttribute('aria-busy')==='true');
    await input.press('ArrowDown');const chosen=await selectedKey();release();await loaded();
    check('迟到的任务结果不抢走手动选择，放大时选中项滚入视口',chosen===await selectedKey()&&await within('.command-option[aria-selected=true]'));
    // Newer tasks occupy the top of the empty-query list when they arrive.
    // Someone already reading the navigation commands should keep their place.
    hold=true;release=null;await at('#command-clear').click();
    for(let i=0;!release&&i<150;i++)await delay(20);
    assert.ok(release,'Recent tasks did not start loading');
    await page.waitForFunction(()=>Object.entries(state.commandSession.sources).every(([key,source])=>key==='runs'||!source.pending));
    await results.hover();await page.mouse.wheel(0,430);await page.waitForFunction(()=>document.getElementById('command-results').scrollTop>320);await settle();
    const topItem=()=>results.evaluate(list=>{
      const box=list.getBoundingClientRect(),node=Array.from(list.querySelectorAll('[role=option]')).find(el=>el.getBoundingClientRect().bottom>box.top);
      return {name:node.getAttribute('aria-label'),offset:node.getBoundingClientRect().top-box.top};
    });
    const reading=await topItem();release();await loaded();const after=await topItem();
    check('近期任务迟到时保留用户正在阅读的命令及行位置',reading.name===after.name&&Math.abs(reading.offset-after.offset)<2);
    await input.press('ArrowDown');
    check('继续键盘选择后恢复跟随选中行',await within('.command-option[aria-selected=true]')&&await selectedKey().then(key=>key.startsWith('run:')));
    await input.fill('合规清单');await loaded();
    await input.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      el.value='演示清单';el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
    });
    await page.keyboard.press('Enter');
    check('输入法候选确认不会误开旧任务',await at('#command-dialog').isVisible()&&await active()==='command-input');
    await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));await loaded();
    check('输入法确认后按新词搜索',await selectedKey()==='run:'+seeded[1]);
    await search('合规清单');await input.press('ArrowDown');await input.press('ArrowDown');
    const lock=await selectedKey();await input.press('Escape');await open();
    check('重新打开时恢复用户选中项',lock===await selectedKey());
    await input.press('Escape');
    await sizes(1280,'light','100%',900);
    const records=await page.evaluate(async()=>{
      const asset=await api('/api/knowledge/assets',{kind:'KNOWLEDGE',title:'交接注意事项',content:{text:'完整资料已归档。'.repeat(340)+'海棠手册 <file> 请核对。'+'表格已确认。'.repeat(180)},source_uri:'https://example.invalid/manual',source_version:'2026.11',visibility:'PROJECT',effective_at:Date.now()/1000-3600,effective_until:Date.now()/1000+86400*365});
      const agent=(await api('/api/agents?view=catalog')).agents.find(a=>a.name==='交付跟进助手');
      const nodes=[{id:'review',name:'项目复核',goal:'根据现有材料总结状态',agent_id:agent.id,agent_revision:agent.revision,depends_on:[]}];
      const flow=await api('/api/workflows',{name:'项目汇总',description:'整理项目材料',nodes,revision:0});
      const started=await api('/api/workflows/'+flow.id+'/start',{revision:flow.revision,change_id:'change-demo-001',grant:false,consent:false,mcp_consent:true,scenarios:{},request_id:crypto.randomUUID()});
      return {ref:asset.ref,flow:flow.id,run:started.run.id};
    });
    await open();await search('海棠手册');await filter('library').click();
    check('知识正文单独命中时可看到匹配片段和标题',await selectedKey()==='asset:'+records.ref&&await selected.locator('strong').innerText()==='交接注意事项'&&await selected.locator('.command-match-context mark').innerText()==='海棠手册'&&!await selected.locator('file').count());
    check('悬停说明和读屏名称只引用命中片段',await selected.evaluate(option=>[option.getAttribute('aria-label'),option.querySelector('.command-option-copy').title].every(text=>text.includes('海棠手册')&&text.length<300)));
    await input.press('Enter');await page.waitForFunction(()=>document.activeElement.matches('.asset-reading-body'));await settle();await capture('library-hit');
    const bodyLocation=()=>page.evaluate(ref=>{
      const body=document.activeElement,selection=document.getSelection(),rect=selection.rangeCount&&selection.getRangeAt(0).getBoundingClientRect(),box=body.getBoundingClientRect();
      return body.closest('article')?.id==='library-asset-'+ref&&body.scrollTop>0&&selection.toString()==='海棠手册'&&rect.top>=box.top&&rect.bottom<=box.bottom&&rect.bottom<=innerHeight;
    },records.ref);
    check('进入知识库时展开对应版本，定位、选中正文命中处',await bodyLocation());
    await page.evaluate(()=>render());await settle();check('目录重绘后正文选区和阅读位置仍在',await bodyLocation());
    await page.evaluate(()=>{document.getSelection().removeAllRanges();document.querySelector('.asset-full-content').open=false;});
    await open();await search('交接注意事项');await input.press('Enter');await page.waitForFunction(ref=>document.activeElement.id==='library-asset-'+ref,records.ref);
    check('仅命中标题时落在资料卡，不展开全文',await active()==='library-asset-'+records.ref&&!await at('.asset-full-content[open]').count());
    await open();await search('项目汇总');await filter('workflows').click();
    check('流程定义和运行分别标记来源',(await at('.command-group-label').allInnerTexts()).join(',')==='工作流定义,工作流运行');
    await input.press('Enter');await page.waitForFunction(id=>document.activeElement.id==='flow-definition-'+id,records.flow);
    check('打开目标工作流定义后可核对详情',await at('.flow-card-details[open]').count()===1);
    await open();await search('change-demo-001');
    check('流程历史标明是变更编号命中',await selectedKey()==='flow-run:'+records.run&&(await selected.locator('.command-match-context').innerText()).includes('变更 ID')&&await selected.locator('mark').innerText()==='change-demo-001');
    await input.press('Enter');await page.waitForFunction(id=>state.view==='workflows'&&state.selected===id&&!state.busy,records.run);
    check('流程运行直达详情',await at('#flow-run-detail').isVisible());
    // Only inflate the count in the command dialog. The destination still reads
    // the real filtered workflow history and must contain the seeded record.
    await page.route('**/api/workflow-runs?**',async route=>{
      const p=new URL(route.request().url()).searchParams;
      if(p.has('status')||p.get('search')!=='change-demo-001')return route.continue();
      const response=await route.fetch();
      await route.fulfill({response,json:{...await response.json(),filtered_total:58}});
    });
    await open();await capture('workflow');
    check('更多流程运行具有独立历史入口',await at('#command-all-flows').isVisible()&&await history.isHidden()&&await filter('workflows').locator('small').innerText()==='1');
    await at('#command-all-flows').click();await at('#flow-history-search').waitFor();
    await page.waitForFunction(id=>flowHistory().data?.runs.some(row=>row.id===id)&&!flowHistory().pending,records.run);
    check('进入流程历史时清除旧筛选并携带原搜索词',await at('#flow-history-search').inputValue()==='change-demo-001'&&await page.evaluate(()=>flowHistory().status==='all'&&!flowHistory().stack.length));

    check('浏览器无未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){
    const page=browser?.contexts()[0]?.pages()[0];
    if(page){console.error('Evidence: '+output);await page.screenshot({path:path.join(output,'failure.png')});}
    throw error;
  }finally{if(browser)await browser.close();server.kill('SIGTERM');}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
