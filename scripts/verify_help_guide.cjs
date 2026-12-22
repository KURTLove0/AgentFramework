/* Verify contextual help, keyboard reading and real destinations using a disposable workspace. */
'use strict';
const {waitForBrowserResult}=require('./browser_wait.cjs');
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-guide-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-guide', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    const dialog=at('#help-dialog'),query=at('#help-search'),topics=at('#help-topics'),reader=at('#help-reading');
    const toggle=at('#help-topics-toggle'),hits=at('[data-help-hit]'),back=at('#help-back');
    const topic=id=>at('[data-help-topic="'+id+'"]'),selected=()=>at('[data-help-topic][aria-current]').getAttribute('data-help-topic');
    const focus=()=>page.evaluate(()=>document.activeElement.id);
    const show=async()=>{await at('.sidebar-help').click();await dialog.waitFor();await settle();};
    const closed=async()=>{await dialog.waitFor({state:'hidden'});await settle();};
    const close=async()=>{await dialog.locator('[data-close]').click();await closed();};
    const choose=async id=>{if(await toggle.isVisible()&&!await topics.isVisible())await toggle.click();await topic(id).click();await settle();};
    const ready=async(view,id=null)=>{
      await page.waitForFunction(({view,id})=>state.view===view&&state.selected===id&&state.routeHash===location.hash&&!state.busy&&state.connected,{view,id});await settle();
    };
    const go=async view=>{await page.evaluate(view=>navigate(view),view);await ready(view);};
    const type=async value=>{await query.fill(value);await settle();};
    const activePage=at('[data-help-page]:visible');
    const submit=async()=>{await query.press('Enter');await back.waitFor();await settle();};
    const isWithin=locator=>locator.evaluate(el=>{
      const b=el.getBoundingClientRect();
      return b.width>0&&b.height>0&&b.left>=-1&&b.right<=innerWidth+1&&b.top>=-1&&b.bottom<=innerHeight+1;
    });
    await sizes(1280,'light','100%',800);await show();
    check('空工作空间按步骤介绍首个任务，焦点在本地搜索框',await selected()==='start'&&await focus()==='help-search'&&await activePage.locator('li').count()===3);
    check('每个导航页面均有指南主题，所有链接指向有效页面',await dialog.evaluate(d=>{
      const routes=Array.from(document.querySelectorAll('[data-nav]'),a=>a.getAttribute('href'));
      return routes.length===12&&routes.every(hash=>d.querySelector('[data-help-topic="'+hash.slice(2)+'"]'))&&
        Array.from(d.querySelectorAll('a')).every(a=>routes.includes(a.hash));
    }));
    const missing=await page.evaluate(()=>helpTopics.flatMap(topic=>{
      const page=$('[data-help-page="'+topic.id+'"]'),articles=helpArticles(topic);
      if(!page||$$('.help-list>li,.help-shortcuts>div',page).length!==articles.length)return ['主题条目数量 '+topic.id];
      return articles.flatMap(({title},index)=>helpMatches(title).some(hit=>hit.topic.id===topic.id&&hit.index===index)?[]:[title]);
    }));
    if(missing.length)console.error('Missing help',missing);
    check('可搜索每一条操作说明和快捷键，主题和页内目标一一对应',!missing.length);
    await capture('overview-light');
    await query.press('ArrowDown');await page.keyboard.press('End');
    check('主题列表可用方向键定位并只保留一个 Tab 入口',await topic('local').evaluate(el=>el===document.activeElement)&&await at('[data-help-topic][tabindex="0"]').count()===1);
    await page.keyboard.press('Enter');
    check('本地运行说明保留启动命令，并聚焦正文',await selected()==='local'&&await activePage.locator('code').textContent()==='sh scripts/start.sh'&&await activePage.locator('h3').evaluate(el=>el===document.activeElement));
    await choose('shortcuts');
    check('快捷键使用平台修饰键，导航首尾与对话快捷键可读',await activePage.evaluate(el=>
      el.textContent.includes('Home')&&el.textContent.includes('End')&&el.textContent.includes('工作流对话')&&el.querySelector('kbd').textContent===(helpMacPlatform?'⌘':'Ctrl')));
    await reader.evaluate(el=>el.scrollTop=el.scrollHeight);
    const readingTop=await reader.evaluate(el=>el.scrollTop);
    let guideRequests=0;
    page.on('request',request=>{if(decodeURIComponent(request.url()).includes('导出对话'))guideRequests++;});
    await type('导出对话');
    check('同义词匹配导出说明，指南搜索不向服务端提交关键词',await hits.count()===1&&await hits.first().innerText().then(t=>t.includes('导出任务'))&&guideRequests===0);
    await type('如何设置定时？');await submit();
    check('定时派发与自动启动单独说明，操作入口为计划设置',await at('.help-located').innerText().then(t=>t.includes('定时')&&t.includes('自动启动'))&&
      await at('.help-located a[data-help-destination="#daily-settings"]').isVisible());
    await type('每日任务 派发中断');
    check('按主题与操作组合查找，预览高亮匹配词',await hits.count()===2&&await hits.first().getAttribute('data-help-hit')==='daily'&&await hits.first().locator('strong').innerText().then(t=>t.includes('派发中断'))&&await hits.first().locator('mark').count()>0);
    await capture('search');
    await query.press('ArrowDown');await page.keyboard.press('Enter');await settle();
    check('键盘阅读定位到匹配的步骤，保留查询',await selected()==='daily'&&await at('.help-located').evaluate(el=>el===document.activeElement&&el.textContent.includes('重试原计划'))&&await query.inputValue()==='每日任务 派发中断');
    await page.keyboard.press('Escape');
    check('从阅读页返回原搜索结果并保持焦点',await hits.first().evaluate(el=>el===document.activeElement)&&await dialog.isVisible());
    await page.keyboard.press('Escape');
    check('清除搜索后恢复原来的主题与阅读位置',await selected()==='shortcuts'&&await focus()==='help-search'&&await reader.evaluate((el,top)=>Math.abs(el.scrollTop-top)<2,readingTop));
    await type('任务');await query.press('ArrowDown');await page.keyboard.press('End');await settle();
    const top=await at('#help-hits').evaluate(el=>el.scrollTop);
    check('长结果列表只保留当前条目的 Tab 入口',await hits.last().getAttribute('tabindex')==='0'&&await at('[data-help-hit][tabindex="0"]').count()===1);
    await page.keyboard.press('Enter');await back.click();
    check('浏览长列表尾部后恢复原滚动位置与条目',top>0&&await hits.last().evaluate(el=>el===document.activeElement)&&await at('#help-hits').evaluate((el,top)=>Math.abs(el.scrollTop-top)<=1,top));
    await type(' <img onerror=throw> .+ [');await capture('empty');
    check('特殊字符为普通文本，无结果提供恢复入口',!await hits.count()&&!await dialog.locator('img').count()&&await at('[data-help-reset]').isVisible());
    await at('[data-help-reset]').click();await settle();
    check('清除空结果保留原主题和搜索焦点',await query.inputValue()===''&&await selected()==='shortcuts'&&await focus()==='help-search');
    await query.evaluate(input=>{
      input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      input.value='gui';input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,isComposing:true,key:'Enter'}));
    });
    check('中文输入法选词期间不刷新或打开旧结果',!await hits.count()&&await selected()==='shortcuts'&&await dialog.isVisible());
    await query.evaluate(input=>{input.value='归档';input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));});
    check('中文提交后匹配多条说明',await hits.count()>1);
    await query.evaluate(el=>{
      el.value='未更新的输入';
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    });
    check('输入变化时不会通过回车激活旧结果',await back.isHidden()&&await hits.count()>1);
    await type('归档');
    await query.press('ArrowDown');await page.keyboard.press('ArrowUp');
    check('搜索结果首条向上返回查询框',await focus()==='help-search');
    await type('请问，如何导出对话？');await submit();
    check('用问句查找操作，支持全角标点',await at('.help-located strong').innerText()==='导出任务与对话');
    await type('派发中断怎么办？');await submit();
    check('问题描述定位到故障处理步骤',await at('.help-located strong').innerText().then(t=>t.startsWith('处理派发中断')));
    await type(await page.evaluate(()=>helpMacPlatform?'Cmd+K':'Ctrl+K'));await submit();
    check('按平台常用快捷键写法查找搜索入口',await selected()==='shortcuts'&&await at('.help-located dt').innerText().then(t=>t.includes('搜索任务')));
    await type('Shift + Enter');await submit();
    check('可按快捷键组合查找对应说明',await selected()==='shortcuts'&&await at('.help-located').innerText().then(t=>t.includes('换行')));
    await close();
    check('关闭后清空本地关键词并恢复原入口',await query.inputValue()===''&&await at('.sidebar-help').evaluate(b=>b===document.activeElement));
    const views=['agents','workflows','skills','library','domains','registry','runtimes','evaluations','workspaces','runs','daily'];
    for(const view of views){
      await go(view);await show();
      check(view+' 从当前页面进入匹配的指南，筛选与说明入口正确',await selected()===view&&await activePage.getAttribute('data-help-page')===view&&
        await activePage.evaluate(el=>el.querySelectorAll('li').length>=2&&Array.from(el.querySelectorAll('[data-help-focus]')).every(b=>document.querySelector(b.dataset.helpFocus)?.getClientRects().length)));
      await close();
    }
    await at('#daily-settings').focus();await page.keyboard.press('?');await dialog.waitFor();
    await page.evaluate(()=>render());await settle();
    await page.keyboard.press('Escape');await closed();
    check('页面重绘后关闭问号指南，返回新渲染的同名入口',await focus()==='daily-settings');
    await show();await activePage.locator('li').filter({hasText:'生成每日计划'}).locator('[data-help-focus="#daily-settings"]').click();await closed();
    check('定位计划设置只移焦，不打开或提交表单',await focus()==='daily-settings'&&!await at('dialog[open]').count()&&await isWithin(at('#daily-settings')));
    await show();await type('已归档任务');await submit();
    await activePage.locator('.help-located a[href="#/runs"]').click();await ready('runs');
    check('指引可前往运行记录，关闭后不抢回焦点',!await dialog.isVisible()&&await focus()==='run-filters-toggle');
    const runQuery=at('#run-search');
    await runQuery.fill('节奏');await runQuery.press('?');
    check('输入框中的问号用于输入，未触发指南',!await dialog.isVisible()&&await runQuery.inputValue()==='节奏?');
    await runQuery.fill('');await show();await type('每日任务');await page.goBack();await ready('daily');await closed();
    check('路由变更关闭旧指南，清理输入和结果',!await hits.count()&&await query.inputValue()==='');
    await go('workbench');
    await show();await activePage.locator('[data-action="help-new-task"]').click();
    await at('#create-dialog').waitFor();await settle();
    check('新建任务打开真实表单，不会同时打开两个窗口',!await dialog.isVisible()&&await at('dialog[open]').count()===1);
    await page.keyboard.press('Escape');await at('#create-dialog').waitFor({state:'hidden'});await settle();
    check('取消新建后回到使用指南入口',await at('.sidebar-help').evaluate(b=>b===document.activeElement));
    const command=at('#command-input'),commandButton=at('[data-action="command"]');
    await commandButton.click();await command.fill('导出对话');await at('#command-guide').waitFor();
    await at('#command-guide').click();await dialog.waitFor();await settle();
    check('全局搜索无匹配时可携带关键词查阅本地说明',await query.inputValue()==='导出对话'&&await hits.count()===1&&await focus()==='help-search'&&!await at('#command-dialog').isVisible());
    await close();
    check('从命令搜索打开指南，关闭后恢复命令入口',await commandButton.evaluate(b=>b===document.activeElement));
    await commandButton.click();await command.waitFor();
    check('重开全局搜索仍保留原查询',await command.inputValue()==='导出对话');
    await command.fill('使用指南');await at('#command-results .command-option').first().waitFor();await command.press('Enter');await dialog.waitFor();
    check('使用指南命令仍可直接打开当前页面的说明',await selected()==='start'&&await focus()==='help-search');
    await close();
    await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'交付跟进助手',description:'核对项目进展与待办',runtime:'mock',model:'',options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
      const packet=await api('/api/tasks',{goal:'梳理下周的交付计划和待确认事项',agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      navigate('runs',packet.run.run_id);
    });
    await page.waitForFunction(()=>state.view==='runs'&&!state.busy&&state.detail?.conversation?.turns[0]?.reply&&document.getElementById('task-actions-toggle'));
    const composer=at('#task-chat-input');
    await composer.fill('下次再发的草稿');
    await show();await type('导出任务');await submit();
    check('在任务详情打开对话指南，可定位实际操作入口',await selected()==='conversation'&&await at('.help-located [data-help-focus="#task-actions-toggle"]').isVisible());
    await at('.help-located [data-help-focus]').click();await closed();
    check('定位更多操作时保留输入草稿且不触发导出',await focus()==='task-actions-toggle'&&await composer.inputValue()==='下次再发的草稿'&&!await at('#task-export-dialog').isVisible());
    await go('workbench');await show();
    check('已有任务时优先展示工作台的待办与最近运行',await selected()==='workbench');
    await close();
    await show();await type('生成每日计划');await submit();
    await activePage.locator('.help-located a[href="#/daily"]').click();await ready('daily');
    check('从其他页面按指引进入每日任务后，直接聚焦计划设置且未打开窗口',
      await focus()==='daily-settings'&&await isWithin(at('#daily-settings'))&&!await at('dialog[open]').count());
    await show();await type('创建执行智能体');await submit();
    await activePage.locator('.help-located a[href="#/agents"]').click();await ready('agents');
    check('跨页创建引导定位真实按钮，未主动编辑内容',await at('.agent-directory-head [data-action="new-agent"]').evaluate(b=>b===document.activeElement)&&!await at('dialog[open]').count());
    await show();await type('定位提问和回复');await submit();
    check('不在对话中时，可以从指南进入运行记录选取任务',await at('.help-located a[href="#/runs"]').isVisible());
    await close();
    const standalone=await page.evaluate(async()=>{
      const packet=await api('/api/runs',{goal:'独立等待授权的模拟变更评估',runtime:'mock',start:true,grant:false,budget:{max_wall_seconds:600}});
      return packet.run.run_id;
    });
    await waitForBrowserResult(page,async id=>{const detail=await api('/api/runs/'+id);return detail.run.status==='WAITING_AUTH'&&!detail.job?.active;},standalone,{polling:150});
    await page.evaluate(id=>navigate('workbench',id),standalone);await ready('workbench',standalone);
    await page.waitForFunction(()=>state.detail?.run.status==='WAITING_AUTH'&&!state.detail.job?.active);
    await show();
    check('独立运行详情提供运行过程与来源指引，不显示不可用的对话操作',
      await selected()==='run'&&await activePage.locator('[data-help-focus="#tab-trace"]').isVisible()&&!await activePage.locator('[data-help-focus="#task-actions-toggle"]').count());
    await activePage.locator('[data-help-focus="#run-configuration-summary"]').click();await closed();
    await page.evaluate(()=>render());await settle();
    check('后台刷新后保留运行配置入口焦点',await focus()==='run-configuration-summary');
    check('运行标识入口可直接定位，未授权或展开配置',await at('.run-configuration summary').evaluate(el=>el===document.activeElement&&!el.parentElement.open&&state.detail.run.status==='WAITING_AUTH'));
    await show();await type('待授权');await submit();
    await at('.help-located [data-help-focus="#tab-actions"]').click();await closed();
    check('指引只定位工具操作，不提交授权',await focus()==='tab-actions'&&await page.evaluate(async()=>!$('dialog[open]')&&(await api('/api/runs/'+state.selected)).run.status==='WAITING_AUTH'));
    await show();await type('添加资料');await submit();
    await at('.help-located a[href="#/library"]').click();await ready('library');
    check('添加资料指引聚焦知识页签，不打开新建窗口',await focus()==='hub-tab-knowledge'&&!await at('dialog[open]').count());
    await show();await type('业务本体');await submit();
    await at('.help-located [data-help-focus="#hub-tab-ontology"]').click();await closed();
    check('点按定位说明后只改变焦点，原页签仍保留',await focus()==='hub-tab-ontology'&&await at('#hub-tab-knowledge').getAttribute('aria-selected')==='true');
    await show();await type('查阅能力约定');await submit();
    await activePage.locator('.help-located a[href="#/registry"]').click();await ready('registry');
    check('按说明跨页面定位能力搜索并可直接输入',await focus()==='registry-search');
    await page.keyboard.type('knowledge');await settle();
    await show();await page.evaluate(()=>render());await close();
    check('查看指南不影响页面搜索条件',await at('#registry-search').inputValue()==='knowledge');
    await show();await choose('runs');await activePage.locator('[data-help-command]').click();await closed();
    check('可从指南回到搜索与命令，不叠加弹窗',await at('#command-dialog').isVisible()&&await at('dialog[open]').count()===1&&await focus()==='command-input');
    await command.fill('指南未收录的操作@@');await at('#command-empty').waitFor();await settle();
    check('资源和帮助均无匹配时不显示无效链接',!await at('#command-guide').isVisible());
    await command.press('Escape');await at('#command-dialog').waitFor({state:'hidden'});
    await go('daily');
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      const height=width===1024?600:800;
      await sizes(width,theme,scale,height);await show();
      const checkGeometry=async mode=>{
        const result=await dialog.evaluate((d,mode)=>{
          const body=d.querySelector('.help-body');
          const available=d.querySelector('#help-results').hidden?d.querySelector('#help-reading'):d.querySelector('#help-hits');
          const visible=e=>e.getClientRects().length;
          const contained=e=>{
            const b=e.getBoundingClientRect(),p=d.getBoundingClientRect();
            return b.left>=p.left-1&&b.right<=p.right+1&&b.top>=p.top-1&&b.bottom<=p.bottom+1;
          };
          const controls=[...d.querySelectorAll('.dialog-head button,.dialog-head input,#help-back,#help-topics-toggle')].filter(visible);
          const horizontal=[...d.querySelectorAll('button,#help-topics,#help-hits,#help-reading,p,dt,dd,code,h3,li')].filter(visible).filter(el=>!el.matches('.sr-only')&&el.scrollWidth>el.clientWidth+2);
          const focus=document.activeElement.getBoundingClientRect(),region=available.getBoundingClientRect();
          const first=available.querySelector(mode==='search'?'[data-help-hit] strong':'[data-help-page]:not([hidden]) h3')?.getBoundingClientRect();
          return {
            mode,available:available.clientHeight,scroll:available.scrollHeight,topic:!!visible(d.querySelector('#help-topics')),
            frame:contained(d)&&d.getBoundingClientRect().bottom<=innerHeight+1&&d.getBoundingClientRect().top>=-1&&body.scrollWidth<=body.clientWidth+1&&d.scrollHeight<=d.clientHeight+1,
            controls:controls.every(e=>contained(e)&&e.offsetHeight>=40),horizontal:horizontal.map(el=>el.id||el.className||el.tagName),
            readable:mode==='reader'?focus.top>=region.top-2&&focus.top+Math.min(focus.height,64)<=region.bottom+1:
             first.top>=region.top-1&&first.bottom<=region.bottom+1,
            size:parseFloat(getComputedStyle(d.querySelector('#help-search')).fontSize) / parseFloat(getComputedStyle(document.documentElement).fontSize)
          };
        },mode);
        geometry.push({width,height,scale,theme,...result});
        if(!result.frame||!result.controls||result.horizontal.length||!result.readable||result.size<.94||result.available<188){
          console.log('Unexpected layout',geometry.at(-1));return false;
        }
        return true;
      };
      const context=await checkGeometry('context');
      if(width===1024&&theme==='dark'&&scale==='200%')await capture('overview-dark');
      if(await toggle.isVisible()){
        await toggle.press('Enter');await settle();
        if(!await topics.isVisible()||!await topic('daily').evaluate(e=>document.activeElement===e))throw Error('菜单焦点丢失');
        await page.keyboard.press('Escape');
        if(!await toggle.evaluate(e=>document.activeElement===e)||!await reader.isVisible())throw Error('菜单返回失败');
      }
      await type('任务');await settle();
      const search=await checkGeometry('search');
      if(width===1024&&theme==='dark'&&scale==='200%')await capture('search-dark');
      await query.press('ArrowDown');await page.keyboard.press('End');await settle();
      const keyboard=await hits.last().evaluate(el=>{
        const r=el.getBoundingClientRect(),p=el.parentElement.getBoundingClientRect();
        return el===document.activeElement&&r.bottom<=p.bottom+1&&r.top>=p.top-1;
      });
      await type('派发中断');await submit();await settle();
      const match=await checkGeometry('reader');
      if(width===1024&&theme==='dark'&&scale==='200%')await capture('reader-dark');
      if(width===1280&&theme==='light'&&scale==='100%')await capture('reader-light');
      await back.press('Enter');await query.fill('');await settle();await choose('shortcuts');
      const shortcuts=await checkGeometry('shortcuts');
      await reader.focus();await page.keyboard.press('End');await settle();
      if(!keyboard)console.log('Keyboard result clipped',await hits.count());
      check(width+'px '+theme+' '+scale+' 检索、定位和快捷键正文独立滚动，标题与操作可见',context&&search&&keyboard&&match&&shortcuts&&
        await reader.evaluate(el=>el.scrollHeight<=el.clientHeight+2||el.scrollTop>0));
      await close();
    }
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
