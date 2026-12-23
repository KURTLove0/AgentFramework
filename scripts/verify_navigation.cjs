/* Desktop shell, navigation and workspace picker with the mock runtime in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-navigation-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-navigation', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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

    const createSpaces=async()=>{
      const space=await page.evaluate(async()=>{
        const common={business:'跨部门核对资料与长期协同'+('进度、材料和未完成事项'.repeat(8)),scenario:'交付跟踪',description:'检查工作空间切换与导航',revision:0};
        const active=await api('/api/workspaces',{...common,name:'跨部门项目协作与交付跟踪空间 · '+('协作与审阅'.repeat(9))+' <本地 08>'});
        for(let n=1;n<=7;n++)await api('/api/workspaces',{...common,business:'销售支持 · 区域 '+n,name:'跨部门项目协作与交付跟踪空间 · '+n});
        return active;
      });
      return space;
    };
    const toSpace=async id=>{
      await page.goto(url+'/?workspace_id='+id+'#/workbench');
      await page.waitForFunction(id=>state.connected&&!state.busy&&state.workspaceId===id&&state.meta?.workspace?.id===id,id);await settle();
    };

    const activeId=()=>page.evaluate(()=>document.activeElement.id);
    const nav=at('#main-navigation'),toggle=at('#sidebar-toggle'),switcher=at('#workspace-picker-picker');
    const workspaceMenu=at('#workspace-title .select-popover'),query=workspaceMenu.locator('input');
    const ready=async view=>{
      await page.waitForFunction(view=>state.connected&&!state.busy&&state.view===view&&document.querySelector('a[aria-current="page"]')?.dataset.nav===view,view);await settle();
    };
    const collapsed=async value=>{
      if(await toggle.getAttribute('aria-expanded')===String(value))await toggle.click();
      await settle();
    };
    const waitForOptions=async()=>{
      await page.waitForFunction(()=>document.getElementById('workspace-picker-options').getAttribute('aria-busy')!=='true');
      await settle();
    };
    const space=await createSpaces();
    await toSpace(space.id);

    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      const height=width===1024?768:width===1280?720:900;
      await sizes(width,theme,scale,height);
      await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
      await at('#appearance-select').selectOption('system',{force:true});await settle();
      const measure=async()=>page.evaluate(()=>{
        const el=s=>document.querySelector(s),box=s=>el(s).getBoundingClientRect(),font=s=>parseFloat(getComputedStyle(el(s)).fontSize);
        const controls=['#sidebar-toggle','#workspace-picker-picker','#crumb','.command-trigger','#appearance-select-picker','#typography-button','.top-actions [data-action=refresh]'];
        const fits=controls.every((s,i)=>{
          const r=box(s);
          return r.width>=40&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=box('.topbar').bottom&&
            Math.abs(r.top+r.height/2-box('#sidebar-toggle').top-box('#sidebar-toggle').height/2)<=2&&
            (!i||r.left>=box(controls[i-1]).right-1)&&el(s).scrollWidth<=el(s).clientWidth+1;
        });
        const sidebar=el('.sidebar'),navigation=el('#main-navigation'),links=[...navigation.querySelectorAll('a')];
        const navBox=navigation.getBoundingClientRect();
        const visible=links.filter(link=>{
          const r=link.getBoundingClientRect();return r.top>=navBox.top-1&&r.bottom<=navBox.bottom+1;
        }).length;
        const identity=el('#workspace-picker-selected');
        const suffix=identity.lastElementChild;
        return {fits,visible,sidebarOverflow:sidebar.scrollHeight-sidebar.clientHeight,widthOverflow:document.documentElement.scrollWidth-innerWidth,
          linkOverflow:links.some(a=>a.scrollWidth>a.clientWidth+1||a.getBoundingClientRect().height<39),
          navHeight:navBox.height,
          helpVisible:box('.sidebar-help').bottom<=innerHeight&&box('.sidebar-help').top>=navBox.bottom,
          themeWidth:el('#appearance-select-selected').scrollWidth-el('#appearance-select-selected').clientWidth,
          workspaceSize:font('#workspace-picker-selected'),crumbSize:font('#crumb'),name:identity.textContent,
          suffixVisible:!!suffix&&suffix.scrollWidth<=suffix.clientWidth+1&&suffix.textContent.includes('08>')};
      });
      const label=[theme,width,scale].join(' / ');
      for(const folded of [false,true]){
        await collapsed(folded);
        const m=await measure();geometry.push({width,height,theme,scale,folded,...m});
        if(!folded&&((width===1024&&theme==='light')||(width===1440&&theme==='dark')))await capture([width,theme,scale].join('-'));
        if(!m.fits||m.linkOverflow||!m.suffixVisible||m.themeWidth>1||m.sidebarOverflow>1)console.log({label,folded,m});
        check(label+(folded?' 收起':' 展开')+' 导航与空间名称可辨，顶部操作不重叠',
          m.fits&&m.widthOverflow<=1&&m.sidebarOverflow<=1&&!m.linkOverflow&&m.helpVisible&&m.themeWidth<=1&&
          m.name===space.name&&m.suffixVisible&&m.crumbSize>=(scale==='200%'?28:14)&&m.workspaceSize===m.crumbSize&&
          (scale==='100%'?m.visible===12:m.visible>=5));
      }
      await collapsed(false);
      await switcher.click();await waitForOptions();
      if(width===1024&&theme==='light')await capture('switcher-'+scale);
      const valid=await workspaceMenu.evaluate((menu,space)=>{
        const r=menu.getBoundingClientRect(),list=menu.querySelector('[role=listbox]'),selected=list.querySelector('[aria-selected=true]');
        return r.top>0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth&&r.height>200&&menu.scrollHeight<=menu.clientHeight+1&&
          list.scrollWidth<=list.clientWidth+1&&list.clientHeight>=132&&selected.textContent===space.name+space.business&&
          selected.querySelector('small').textContent===space.business&&menu.querySelector('input')===document.activeElement;
      },space);
      check(label+' 切换列表完整展示长名称与所属业务，搜索框可用',valid);
      await page.keyboard.press('Escape');
      await at('#appearance-select').selectOption(theme,{force:true});
    }

    await sizes(1280,'light','100%',800);
    const group=nav.locator('button[aria-controls=nav-build]'),agents=nav.locator('[data-nav=agents]');
    await agents.press('ArrowLeft');await settle();
    check('左方向键收起当前分组并保留标题焦点',await agents.isHidden()&&await group.getAttribute('aria-expanded')==='false'&&
      await group.evaluate(b=>document.activeElement===b)&&await page.evaluate(()=>state.view==='workbench'));
    await page.reload();await ready('workbench');
    check('重载后保留收起的分组，其余入口仍可见',await agents.isHidden()&&await nav.locator('a:visible').count()===9);
    await nav.locator('[data-nav=workspaces]').press('ArrowDown');
    check('方向键可到达已收起的分组',await group.evaluate(b=>document.activeElement===b));
    await group.press('ArrowRight');await page.keyboard.press('ArrowRight');
    check('右方向键展开后可进入首项，不改变当前页面',await agents.evaluate(a=>a===document.activeElement)&&
      await group.getAttribute('aria-expanded')==='true'&&await page.evaluate(()=>state.view==='workbench'));
    await group.click();await collapsed(true);
    check('收起侧栏后所有图标都能直接访问',await nav.locator('a:visible').count()===12&&await group.isHidden());
    await collapsed(false);
    check('从图标模式返回时恢复分组偏好',await agents.isHidden());
    await at('#workbench-workflows').click();await ready('workflows');
    check('从正文跳转时自动展开当前页面所在分组',await agents.isVisible()&&await group.getAttribute('aria-expanded')==='true');
    await at('#flow-section-definitions').press('ArrowRight');await settle();
    check('工作流分段选择与对应面板同步，切换后焦点仍可见',await activeId()==='flow-section-runs'&&
      await at('.content-tabs [role=tab]').evaluateAll(tabs=>tabs.every(tab=>{
        const panel=document.getElementById(tab.getAttribute('aria-controls'));
        return panel?.role==='tabpanel'&&panel.getAttribute('aria-labelledby')===tab.id&&
          panel.hidden===(tab.getAttribute('aria-selected')==='false')&&!tab.classList.contains('primary');
      })));
    await nav.locator('[data-nav=workbench]').click();await ready('workbench');
    await at('#workbench-reply-inbox').press('End');
    check('工具栏首尾与方向键移动焦点，不打开弹窗或切页',await activeId()==='workbench-workflows'&&
      await page.keyboard.press('ArrowLeft').then(activeId)==='workbench-drafts'&&
      await page.keyboard.press('Home').then(activeId)==='workbench-reply-inbox'&&!await at('dialog[open]').count());
    await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
    await group.press('ArrowRight');
    check('强制颜色模式下当前页和键盘焦点都有边界，减少动态效果时停用动画',await page.evaluate(()=>{
      const current=document.querySelector('#main-navigation [aria-current=page]');
      return getComputedStyle(current).outlineStyle!=='none'&&document.activeElement.matches('[data-nav=agents]:focus-visible')&&
        getComputedStyle(document.activeElement).outlineStyle!=='none'&&getComputedStyle(document.querySelector('.nav-label svg')).transitionDuration==='0s';
    }));
    await page.emulateMedia({forcedColors:'none',reducedMotion:'reduce'});
    await sizes(1024,'dark','200%',600);
    const pages=await nav.locator('a[data-nav]').evaluateAll(links=>links.map(a=>a.dataset.nav));
    for(const name of pages){
      const link=nav.locator('[data-nav="'+name+'"]');
      await link.focus();await link.press('Enter');await ready(name);
      const result=await page.evaluate(()=>{
        const side=document.querySelector('#app-sidebar'),nav=document.getElementById('main-navigation');
        const active=nav.querySelector('[aria-current=page]'),box=active?.getBoundingClientRect(),bounds=nav.getBoundingClientRect();
        const bar=document.querySelector('.topbar'),crumb=document.getElementById('crumb');
        return {active:active?.dataset.nav,title:crumb.textContent,visible:box&&box.top>=bounds.top-1&&box.bottom<=bounds.bottom+1,
          sidebarOverflow:side.scrollHeight-side.clientHeight,barOverflow:bar.scrollWidth-bar.clientWidth,crumbOverflow:crumb.scrollWidth-crumb.clientWidth,
          content:document.getElementById('content').innerText.trim().length,issue:!!state.pageReadIssue,top:bar.offsetHeight};
      });
      check('600 像素高、双倍字号可定位 '+result.title,
        result.active===name&&result.visible&&result.sidebarOverflow<=1&&result.barOverflow<=1&&result.crumbOverflow<=1&&result.content>0&&!result.issue&&result.top<110);
    }
    await nav.locator('[data-nav=workbench]').click();await ready('workbench');

    await sizes(1024,'dark','200%',600);
    await page.mouse.move(930,300);
    const first=at('[data-nav=workbench]'),last=at('[data-nav=runtimes]');
    const down=at('[data-nav-scroll=down]'),up=at('[data-nav-scroll=up]');
    const inside=link=>link.evaluate(a=>{
      const r=a.getBoundingClientRect(),n=a.closest('nav').getBoundingClientRect();
      return r.top>=n.top-1&&r.bottom<=n.bottom+1;
    });
    await page.evaluate(()=>window.scrollTo(0,200));
    await first.focus();
    const pageTop=await page.evaluate(()=>scrollY);
    await page.keyboard.press('End');await settle();
    check('End 定位末项，不改变当前路由或正文位置',await inside(last)&&await last.evaluate((a,y)=>a===document.activeElement&&state.view==='workbench'&&scrollY===y,pageTop));
    await page.keyboard.press('ArrowUp');
    check('向上选择相邻入口',await page.evaluate(()=>document.activeElement.dataset.nav==='registry'));
    await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await ready('runtimes');
    check('确认后当前页标记唯一，焦点进入正文',await last.getAttribute('aria-current')==='page'&&await nav.locator('[aria-current=page]').count()===1&&await inside(last)&&await page.evaluate(()=>document.getElementById('content').contains(document.activeElement)));
    await up.click();await settle();
    const manual=await nav.evaluate(el=>el.scrollTop);
    await page.evaluate(()=>refresh());await settle();
    check('手动查看其他导航时，重新读取保留导航滚动位置',await nav.evaluate((el,top)=>Math.abs(el.scrollTop-top)<2,manual));
    await down.click();await settle();
    check('导航滚动按钮单独翻动侧栏',await nav.evaluate((el,top)=>el.scrollTop>top,manual));
    await last.press('Home');
    check('Home 只选择首项，不自动跳转',await inside(first)&&await first.evaluate(a=>a===document.activeElement&&state.view==='runtimes'));
    await page.keyboard.press('Enter');await ready('workbench');
    await down.focus();await sizes(1440,'light','100%',900);
    check('放大窗口时滚动按钮消失，焦点回到当前页',await down.isHidden()&&await first.evaluate(a=>a===document.activeElement));
    await collapsed(true);await page.reload();await ready('workbench');
    check('刷新保留收起偏好和当前工作空间',await toggle.getAttribute('aria-expanded')==='false'&&await switcher.isVisible()&&await at('#workspace-picker').inputValue()===space.id);
    const hint=at('#navigation-hint');
    await first.hover();await hint.waitFor();
    check('收起时悬停显示入口名称',await hint.textContent()==='任务工作台');
    await page.mouse.move(850,420);await first.focus();await page.keyboard.press('End');await hint.waitFor();
    check('键盘移动时浮层跟随焦点，位于侧栏外',await hint.textContent()==='运行时配置'&&await hint.evaluate(el=>el.getBoundingClientRect().left>document.querySelector('.sidebar').getBoundingClientRect().right));
    await page.keyboard.press('Escape');
    check('Esc 只关闭提示，不移动焦点',await hint.isHidden()&&await last.evaluate(a=>a===document.activeElement));
    await page.evaluate(()=>{state.counts.total=12543;state.operationStatus={open_alert_count:105,due_reminder_count:3};updateNavigationStatus();});
    await first.focus();
    check('图标模式下工作台保留到期提醒标记和数量',await first.evaluate(a=>getComputedStyle(a,'::after').content!=='none')&&
      (await hint.textContent()).includes('3 项跟进提醒已到期'));
    const alert=at('[data-nav=evaluations]');
    await alert.focus();
    check('收起时仍能辨认待确认提醒与精确数量',await hint.textContent().then(t=>t.includes('105 条待确认提醒'))&&await alert.evaluate(a=>getComputedStyle(a,'::after').content!=='none'));
    await collapsed(false);
    const workspaceGroup=nav.locator('button[aria-controls=nav-workspace]'),alerts=at('#nav-workspace-alerts');
    await workspaceGroup.click();await settle();
    check('折叠工作空间时仍提示两类提醒，读屏名称不计入任务总数',await alerts.isVisible()&&
      await page.getByRole('button',{name:/工作空间.*3 项跟进提醒已到期，105 条待确认提醒$/}).count()===1);
    await page.evaluate(()=>{state.operationStatus={};updateNavigationStatus();});
    check('仍有任务但没有提醒时移除分组标记',await alerts.isHidden()&&!await alerts.textContent());
    await workspaceGroup.click();await settle();
    await page.evaluate(()=>{state.counts.total=12543;state.operationStatus={open_alert_count:105};updateNavigationStatus();});
    check('展开工作空间后仅在对应页面显示提醒',await alerts.isHidden()&&await at('#evaluation-nav-count').isVisible());
    check('计数徽标省略大数，辅助名称保留原数',await at('#nav-count').innerText()==='99+'&&await at('[data-nav=runs]').getAttribute('aria-label').then(t=>t.includes('12543')));
    await page.evaluate(()=>refresh());await settle();
    await sizes(1024,'dark','200%',768);
    await at('.sidebar-help').click();await at('#help-dialog').waitFor();
    check('使用指南可阅读导航快捷键，标题和操作未被撑出窗口',await at('#help-dialog').evaluate(d=>{
      const b=d.querySelector('.help-body');return d.scrollHeight<=d.clientHeight+1&&b.scrollWidth<=b.clientWidth+1&&b.textContent.includes('Home')&&parseFloat(getComputedStyle(b.querySelector('.help-shortcuts dt')).fontSize)>=28;
    }));
    await page.keyboard.press('Escape');await at('#help-dialog').waitFor({state:'hidden'});
    check('关闭指南回到入口',await at('.sidebar-help').evaluate(b=>b===document.activeElement));
    await at('.command-trigger').click();await at('#command-dialog').waitFor();await page.keyboard.press('Escape');await settle();
    check('搜索与命令在放大字号下可以开关、返回',await at('#command-dialog').isHidden()&&await at('.command-trigger').evaluate(e=>document.activeElement===e));
    await at('#appearance-select-picker').click();await page.keyboard.press('Home');await page.keyboard.press('Enter');
    await page.emulateMedia({colorScheme:'light'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
    check('跟随系统模式响应外观变化，使用独立图标',await page.evaluate(()=>document.documentElement.dataset.appearance==='system'&&document.querySelector('#appearance-icon path').getAttribute('d')===paths.monitor));
    await sizes(920,'light','100%');await toggle.click();
    await page.keyboard.press('Shift+Tab');
    check('较窄窗口打开导航后正文不可交互，焦点保持在面板内',await page.evaluate(()=>document.querySelector('.shell').inert&&document.activeElement.classList.contains('sidebar-help')));
    await page.keyboard.press('Escape');await settle();
    check('关闭导航恢复顶部入口和工作空间切换',await activeId()==='sidebar-toggle'&&await switcher.isVisible()&&await page.evaluate(()=>!document.querySelector('.shell').inert));

    await sizes(1024,'light','200%',768);await collapsed(true);
    const options=at('#workspace-picker-options'),notice=at('.workspace-picker-notice');
    const current=()=>page.evaluate(()=>[state.workspaceId,document.querySelector('#workspace-picker').value,sessionStorage.getItem('agent-workspace'),new URL(location.href).searchParams.get('workspace_id')]);
    const openPicker=async()=>{await switcher.click();await waitForOptions();};
    const activeChoice=()=>query.evaluate(input=>document.getElementById(input.getAttribute('aria-activedescendant'))?.textContent);
    await openPicker();
    await query.evaluate(input=>{
      input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      input.value='xiao';
      input.dispatchEvent(new InputEvent('input',{isComposing:true,bubbles:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
      refreshFormControls();
    });await settle();
    check('中文输入法组词期间后台同步不筛掉原列表或确认切换',await workspaceMenu.isVisible()&&await options.locator('[role=option]').count()===9&&await query.inputValue()==='xiao');
    await query.evaluate(input=>{
      input.value='销售支持';
      input.dispatchEvent(new CompositionEvent('compositionend',{data:input.value,bubbles:true}));
    });await settle();
    check('可按所属业务搜索，过滤结果不改变正在使用的工作空间',await options.locator('[role=option]').count()===7&&(await current()).every(id=>id===space.id));
    await query.fill('<本地 08>');await settle();
    check('按名称尾部精确查找，完整名称按文本显示',await options.locator('[role=option]').count()===1&&await options.textContent()===space.name+space.business);
    await query.fill('不存在的区域');await settle();
    check('无匹配时可用清除按钮恢复列表',await workspaceMenu.locator('.select-empty').isVisible()&&await options.locator('[role=option]').count()===0);
    await workspaceMenu.locator('.select-empty button').click();
    check('恢复全部选项后焦点仍在搜索框',await options.locator('[role=option]').count()===9&&await query.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Escape');
    check('关闭空间列表返回切换按钮',await activeId()==='workspace-picker-picker');
    let catalogMode='failed',release,started;
    const responseGate=new Promise(resolve=>{release=resolve;});
    const requestStarted=new Promise(resolve=>{started=resolve;});
    await page.route('**/api/workspaces',async route=>{
      if(route.request().method()!=='GET')return route.continue();
      if(catalogMode==='failed')return route.fulfill({status:503,json:{error:'空间列表暂不可用'}});
      if(catalogMode==='delayed'){started();await responseGate;}
      return route.continue();
    });
    await openPicker();await query.fill('区域 4');
    check('读取失败仍可搜索原列表并重试',await notice.isVisible()&&await notice.textContent().then(t=>t.includes('上次'))&&await options.locator('[role=option]').count()===1);
    catalogMode='delayed';
    await notice.locator('button').click();await requestStarted;
    await query.fill('销售支持');await query.press('ArrowDown');
    const pendingChoice=await activeChoice();
    check('重试中可继续调整搜索和键盘选项',await options.getAttribute('aria-busy')==='true'&&pendingChoice.includes('区域 5'));
    await page.evaluate(async()=>{
      const prior=state.workspaces.find(w=>w.business.endsWith('区域 1'));
      await api('/api/workspaces/'+prior.id+'/delete',{revision:prior.revision});
    });
    release();await waitForOptions();
    check('其他选项移除后仍聚焦原工作空间，查询不丢失',await activeChoice()===pendingChoice&&await query.inputValue()==='销售支持'&&await notice.isHidden()&&await options.locator('[role=option]').count()===6);
    await page.unroute('**/api/workspaces');
    await page.evaluate(async()=>{
      const prior=state.workspaces.find(w=>w.business.endsWith('区域 5'));
      await api('/api/workspaces/'+prior.id+'/delete',{revision:prior.revision});
      await loadWorkspaces();
    });await settle();
    check('待选空间消失后取消高亮，说明需要重新选择',!(await activeChoice())&&await workspaceMenu.locator('.select-result-count').innerText().then(t=>t.includes('重新选择')));
    await page.evaluate(async()=>{
      const prior=state.workspaces.find(w=>w.business.endsWith('区域 7'));
      await api('/api/workspaces/'+prior.id+'/delete',{revision:prior.revision});
      await loadWorkspaces();
    });await settle();
    check('后续列表更新也不会默认选中其他空间',!(await activeChoice())&&await options.locator('[role=option]').count()===4);
    await query.press('Enter');await settle();
    check('此时 Enter 不会误切换到替补项',await workspaceMenu.isVisible()&&(await current()).every(id=>id===space.id));
    await query.press('ArrowDown');
    check('方向键可重新选择仍可用的空间',await activeChoice().then(t=>t.includes('区域 2'))&&await workspaceMenu.locator('.select-result-count').innerText().then(t=>t.includes('4 个可选项')));
    await query.press('Escape');
    const target=await page.evaluate(()=>state.workspaces.find(w=>w.business.endsWith('区域 2')));
    let rejectTarget=true;
    await page.route('**/api/session',async route=>{
      if(rejectTarget&&route.request().headers()['x-agent-workspace']===target.id)return route.fulfill({status:503,json:{error:'无法读取目标空间'}});
      return route.continue();
    });
    const enterTarget=async()=>{
      await openPicker();await query.fill('区域 2');await query.press('Enter');
    };
    await enterTarget();await at('#workspace-switch-dialog').waitFor();
    check('目标读取失败不改变页面、地址或标签页偏好',(await current()).every(id=>id===space.id)&&await at('#workspace-picker-selected').textContent()===space.name&&await at('#workspace-switch-retry').isVisible());
    await at('#workspace-switch-cancel').click();await settle();
    check('取消切换返回顶部工作空间入口',await activeId()==='workspace-picker-picker'&&await switcher.isEnabled());
    rejectTarget=false;
    await enterTarget();await page.waitForURL('**/?workspace_id='+target.id+'#/workbench');await ready('workbench');
    check('实际切换后同步名称、地址和偏好，保留导航收起状态',(await current()).every(id=>id===target.id)&&await at('#workspace-picker-selected').textContent()===target.name&&await toggle.getAttribute('aria-expanded')==='false');
    await page.goBack();await ready('workbench');
    check('浏览器返回恢复原空间和完整空间名称',await at('#workspace-picker-selected').textContent()===space.name&&(await current()).every(id=>id===space.id));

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
