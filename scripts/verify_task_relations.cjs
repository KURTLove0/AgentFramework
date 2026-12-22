/* Cross-page task relations with the mock runtime in a disposable workspace; no user data or model calls. */
'use strict';
const {waitForFinishedTasks}=require('./browser_wait.cjs');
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-relations-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const python = process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python');
  const server = spawn(python, ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-relations', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    const context = await browser.newContext({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const page = await context.newPage();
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
    const editor=at('#task-chat-input'),send=at('#task-chat-form button[type=submit]');
    const active=()=>page.evaluate(()=>document.activeElement.id);
    const ready=async n=>{
      await page.waitForFunction(n=>!state.busy&&state.detail?.conversation?.turns.length===n&&state.detail.conversation.turns[n-1].reply&&!taskMessagePending()&&!state.detail.conversation.active,n,{timeout:30000});
      await settle();
    };
    const first=await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'交付跟进助手',description:'核对项目进展与待办',runtime:'mock',model:'',options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
      const packet=await api('/api/tasks',{goal:'梳理下周的交付计划和待确认事项',agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      navigate('runs',packet.run.run_id);return packet.run.run_id;
    });
    await ready(1);
    const longGoal='分项目汇总交付风险，给出优先级、待办和责任人。\n'.repeat(36)+'到货时间 <img src=x>';
    await editor.fill(longGoal);await send.click();await ready(2);
    const second=await page.evaluate(()=>state.detail.conversation.turns[1].run_id);


    const info=at('#task-properties-toggle'),entry=at('#task-thread-properties [data-task-relations]');
    const dialog=at('#task-relations-dialog'),body=dialog.locator('.dialog-body'),close=at('#task-relations-close');
    const more=at('#task-relations-more'),reload=at('#task-relations-refresh');
    const loaded=async()=>{await page.waitForFunction(()=>taskRelations&&!taskRelations.loading);await settle();};
    const visit=async id=>{
      await page.evaluate(id=>navigate('runs',id),id);
      await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id&&state.detail.conversation.status==='SUCCEEDED',id);
      await settle();
    };
    const show=async()=>{
      if(await info.getAttribute('aria-expanded')!=='true')await info.click();
      await entry.click();await loaded();
    };
    const add=async(goal,source)=>page.evaluate(async({goal,source})=>{
      const agent=state.detail.conversation.agent;
      const packet=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false,source_run_id:source});
      return packet.run.run_id;
    },{goal,source});
    const parent=await add('上海供应商交付复盘，跟进各组标记的风险',second);
    await visit(parent);
    const draft='待确认的内部备注';
    await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
    const original=await add('首批到货跟进，项目代号 OrBiT_100%\n第二批日期暂未定。',parent);
    const short=await add('复核发货清单和到货通知',parent);
    const large=await add(longGoal,parent);
    await page.evaluate(async id=>{await api('/api/tasks/'+id+'/name',{name:'分组风险跟进 <img src=x>',revision:0});},large);
    await sizes(1024,'light','100%');

    const pathFor=id=>'/api/tasks/'+id+'/relations';
    const read=async(id,params={})=>page.evaluate(async url=>{try{return await api(url);}catch(e){return {error:e.message,status:e.status};}},pathFor(id)+'?'+new URLSearchParams(params));
    await waitForFinishedTasks(page,[original]);
    await page.evaluate(async id=>{await api('/api/tasks/'+id+'/archive',{archived:true,revision:0});},original);
    const firstPage=await read(parent,{limit:2}),next=await read(parent,{cursor:firstPage.next_cursor});
    check('直接新建任务按加入顺序从新到旧，含归档',firstPage.total===3&&firstPage.items[0].id===large&&firstPage.items[1].id===short&&next.items.length===1&&next.items[0].id===original&&next.items[0].archived);
    check('来源指向根任务第二轮',firstPage.source.task.id===first&&firstPage.source.turn===2&&firstPage.source.source_run_id===second);
    const origin=await read(second);
    check('同一任务的追问不单独列出，子任务标记来源轮次',origin.task_id===first&&origin.source.state==='none'&&origin.total===1&&origin.items[0].id===parent&&origin.items[0].source_turn===2);
    const fromEnd=await read(parent,{query:' orbit_100% ',visibility:'archived'});
    check('关键词命中下一页、大小写不敏感，保留来源',fromEnd.total===1&&fromEnd.items[0].id===original&&fromEnd.source.task.id===first&&fromEnd.query==='orbit_100%'&&fromEnd.visibility==='archived');
    check('归档与未归档范围分开',(await read(parent,{visibility:'active'})).total===2&&(await read(parent,{visibility:'active',query:'orbit'})).total===0);
    check('百分号和下划线是普通文本',(await read(parent,{query:'%'})).total===1&&(await read(parent,{query:'_'})).total===1);
    check('按改名、原始目标、任务编号、智能体名称查找',(await read(parent,{query:'风险跟进'})).items[0]?.id===large&&(await read(parent,{query:'到货时间'})).items[0]?.id===large&&(await read(parent,{query:short})).total===1&&(await read(parent,{query:'交付跟进'})).total===3);
    for(const [label,opts] of [['其他任务',{}],['其他关键词',{query:'交付跟进'}],['其他归档范围',{visibility:'active'}]]){
      const invalid=await read(label==='其他任务'?first:parent,{cursor:firstPage.next_cursor,...opts});
      check('分页位置不跨'+label,invalid.status===400&&invalid.error.includes('刷新'));
    }
    for(const [label,params] of [['超长关键词',{query:'字'.repeat(121)}],['无效范围',{visibility:'everything'}],['重复条件',[['query','a'],['query','b']]]]){
      check('拒绝'+label,(await read(parent,params)).status===400);
    }
    const matches=await read(parent,{query:'交付跟进',limit:1});
    const older=await read(parent,{query:'交付跟进',cursor:matches.next_cursor});
    check('相同筛选分页不遗漏、不重复',older.snapshot===matches.snapshot&&older.items.map(t=>t.id).join() === [short,original].join());

    const menu=at('#task-actions-toggle'),open=at('#task-relations-open'),query=at('#task-relations-query'),scope=at('#task-relations-visibility');
    const reset=at('#task-relations-clear'),apply=at('#task-relations-apply'),count=at('#task-relations-count');
    const cards=at('#task-relations-list>li'),title=at('#task-relations-current'),source=at('#task-relation-source');
    const last=at('#task-relation-'+original),expand=at('#task-relation-expand-'+large),full=at('#task-relation-goal-'+large);
    const empty=at('#task-relations-empty'),notice=at('#task-relations-note'),restart=at('#task-relations-restart');
    const finish=async()=>{await page.waitForFunction(()=>!taskRelations);await settle();};
    const search=async input=>{await query.fill(input);await query.press('Enter');await loaded();};
    const reads=[];
    page.on('request',request=>{if(request.url().includes(pathFor(parent)))reads.push(request.url());});
    await show();await capture('short');
    check('任务信息入口聚焦搜索，显示当前名称和关联总数',await active()==='task-relations-query'&&(await title.innerText()).includes('上海供应商')&&(await count.innerText()).includes('3 / 3'));
    check('来源链接指向实际对话轮次',await source.getAttribute('href')==='#/runs/'+first+'/turn/2/user'&&(await at('#task-relations-source').innerText()).includes('源自第 2 轮'));
    check('直接关联项各有一条原生链接，含归档标记',await cards.locator('a').count()===3&&await last.getAttribute('href')==='#/runs/'+original&&(await cards.last().innerText()).includes('已归档'));
    check('初始预览不渲染标签且一屏可读三项',!await dialog.locator('img').count()&&await full.isHidden()&&await body.evaluate(e=>e.scrollHeight<=e.clientHeight+1));
    await sizes(1024,'dark','200%');await capture('big');
    check('大字号下首个关联标题仍在首屏',await cards.first().locator('a').evaluate(a=>a.getBoundingClientRect().top<a.closest('.dialog-body').getBoundingClientRect().bottom));
    await expand.focus();await page.keyboard.press('Enter');await full.focus();
    // End can still have a final compositor pixel pending when the position
    // first rounds to the bottom. Finish that gesture before setting our own
    // exact scroll position for the redraw and selection assertions below.
    await full.evaluate(el=>{
      el.addEventListener('scrollend',()=>{
        if(el.scrollHeight-el.scrollTop-el.clientHeight<=1)el.dataset.endReached='true';
      },{once:true});
    });
    await page.keyboard.press('End');
    await page.waitForFunction(()=>document.querySelector('#task-relations-list .relation-goal')?.dataset.endReached==='true');
    check('完整目标可独立阅读，保留换行与标签原文',await full.textContent()===longGoal&&!await full.locator('img').count());
    const selectText=async()=>full.evaluate(el=>{
      el.focus();document.getSelection().setBaseAndExtent(el.firstChild,40,el.firstChild,12);
      el.scrollTop=180;return el.scrollTop;
    });
    const selected=async top=>full.evaluate((el,top)=>{
      const s=document.getSelection();return el.scrollTop===top&&s.anchorNode===el.firstChild&&s.focusNode===el.firstChild&&s.anchorOffset===40&&s.focusOffset===12;
    },top);
    const saved=await selectText();
    const cycle=await page.evaluate(()=>{const next=state.refreshCycle+1;state.fingerprint='';refresh();return next;});
    await page.waitForFunction(next=>state.refreshCycle>=next&&!state.busy,cycle);await settle();
    check('对话重绘保留窗口焦点、展开状态与反向选区',await active()==='task-relation-goal-'+large&&await selected(saved));
    await page.evaluate(()=>readTaskRelations());await loaded();
    check('重读时保留相同目标的选区和位置',await selected(saved)&&await active()==='task-relation-goal-'+large);
    await sizes(1024,'light','100%');await expand.click();await query.focus();
    const before=reads.length;
    await query.fill('到货时间');await settle();
    check('未提交时明确提示并保留当前结果',await cards.count()===3&&(await count.innerText()).includes('尚未应用')&&reads.length===before);
    await query.press('Enter');await loaded();await capture('hit');
    check('搜索覆盖改名前的目标末尾，命中高亮且安全',await cards.count()===1&&await cards.locator('.relation-match mark').textContent()==='到货时间'&&!await dialog.locator('img').count()&&await source.isVisible());
    await query.press('Escape');await loaded();
    check('第一次 Esc 清除关键词，窗口继续可用',await query.inputValue()===''&&await cards.count()===3&&await active()==='task-relations-query');
    await scope.selectOption('archived');await loaded();
    check('归档状态立即生效，来源始终保留',await cards.count()===1&&await last.isVisible()&&await source.isVisible()&&(await count.innerText()).includes('已归档'));
    await search('没有匹配的名称');await capture('empty');
    check('无结果可查看全部',await empty.isVisible()&&!await cards.count()&&await source.isVisible());
    await empty.locator('button').click();await loaded();
    check('重置同时恢复关键词、归档和搜索焦点',await query.inputValue()===''&&await scope.inputValue()==='all'&&await active()==='task-relations-query'&&await cards.count()===3);
    await query.press('Escape');await finish();
    check('关闭后回到重绘后的原入口，草稿完好',await entry.evaluate(e=>document.activeElement===e)&&await editor.inputValue()===draft);
    await info.click();await menu.click();await open.click();await loaded();
    check('更多操作直达关联任务，重新打开不残留旧关键词或展开项',await query.inputValue()===''&&!await full.isVisible()&&await active()==='task-relations-query');
    await close.click();await finish();
    check('从菜单进入后原位返回',await active()==='task-relations-open'&&await open.isVisible());
    await open.click();await loaded();

    const pattern='**'+pathFor(parent)+'*';
    const once=(json,status=200)=>page.route(pattern,route=>route.fulfill({json,status}),{times:1});
    const errorOnce=(status=503)=>once({error:'读取失败，请重试。'},status);
    await waitForFinishedTasks(page,[large]);
    await query.press('ArrowDown');
    check('方向键从搜索进入第一项',await active()==='task-relation-'+large);
    const archive=(id,archived,revision)=>page.evaluate(async({id,archived,revision})=>api('/api/tasks/'+id+'/archive',{archived,revision}),{id,archived,revision});
    const beforeSwap=await read(parent,{visibility:'active',limit:1});
    await archive(short,true,0);await archive(original,false,1);
    const swapped=await read(parent,{visibility:'active',cursor:beforeSwap.next_cursor});
    check('归档互换后总数不变也不能混用筛选页',swapped.status===400&&swapped.error.includes('刷新')&&(await read(parent,{visibility:'active'})).total===beforeSwap.total);
    await archive(original,true,2);await archive(short,false,1);

    await once(await read(parent,{limit:2}));await reload.click();await loaded();
    check('首批任务读取后提供分页入口',await cards.count()===2&&await more.isVisible());
    const fresh=await add('新项目跨组排期跟进',parent);
    await errorOnce();await more.click();await loaded();await capture('retry');
    check('加载失败保留旧页，焦点移到重试并提供从头重读',await active()==='task-relations-refresh'&&await reload.innerText()==='重试加载'&&await restart.isVisible()&&await cards.count()===2&&await notice.isVisible());
    await reload.press('Enter');await loaded();
    check('重试继续原分页，末页定位新增行，提示稍后加入的记录',await cards.count()===3&&await active()==='task-relation-'+original&&await more.isHidden()&&await notice.isHidden()&&(await count.innerText()).includes('新增 1 项')&&!await at('#task-relation-'+fresh).count());
    await sizes(1024,'dark','200%');await expand.click();await full.focus();
    const selectionTop=await selectText();
    const relative=()=>full.evaluate(el=>el.getBoundingClientRect().top-el.closest('.dialog-body').getBoundingClientRect().top);
    const readingOffset=await relative();
    await page.evaluate(()=>readTaskRelations());await loaded();
    check('刷新插入新任务后保留原目标焦点、滚动和文字选区',await cards.count()===4&&await active()==='task-relation-goal-'+large&&await selected(selectionTop)&&Math.abs(await relative()-readingOffset)<2);
    await sizes(1024,'light','100%');await expand.click();
    const partial=await read(parent,{limit:2});
    await once(partial);await reload.click();await loaded();
    await once({...partial,next_cursor:'broken'});await more.click();await loaded();
    check('异常分页不会写入重复结果',await cards.count()===2&&(await notice.innerText()).includes('重复'));
    await restart.click();await loaded();
    check('从最新结果重读回到列表开头',await cards.count()===4&&await body.evaluate(el=>el.scrollTop===0)&&await notice.isHidden()&&await active()==='task-relations-refresh');

    await errorOnce();await search('到货时间');await query.fill('跨组');
    check('搜索失败仍可查看原结果，明确失败条件',await cards.count()===4&&(await notice.innerText()).includes('到货时间')&&await reload.innerText()==='重试搜索');
    await reload.click();await loaded();
    check('只重试失败的关键词，保留后来编辑的输入',await cards.count()===1&&await expand.isVisible()&&await query.inputValue()==='跨组'&&(await count.innerText()).includes('尚未应用'));
    await apply.click();await loaded();
    check('新搜索取代重试结果',await cards.count()===1&&await at('#task-relation-'+fresh).isVisible()&&!await notice.isVisible());
    await reset.click();await loaded();
    const all=await read(parent),legacy={...all};delete legacy.query;delete legacy.visibility;
    await once(legacy);await reload.click();await loaded();
    check('旧服务仍可浏览，隐藏不可用筛选并说明升级办法',await cards.count()===4&&await query.isHidden()&&(await count.innerText()).includes('重启'));
    await reload.click();await loaded();check('升级后刷新自动恢复筛选',await query.isVisible());
    await once(legacy);await search('上海');
    check('旧服务忽略筛选参数时不把全量数据当作命中',await notice.isVisible()&&(await notice.innerText()).includes('仅支持浏览')&&await query.isVisible());
    await reset.click();await loaded();
    await once({...all,source:{state:'unavailable'}});await reload.click();await loaded();
    check('不可见的来源不泄露编号、标题或链接',!await source.count()&&!(await dialog.innerHTML()).includes(first)&&!(await dialog.innerText()).includes('下周的交付计划'));
    for(const status of [401,403,404]){
      await errorOnce(status);await reload.click();await loaded();
      check(status+' 后清除旧列表和来源',!await cards.count()&&!await source.count()&&await notice.isVisible()&&!(await dialog.innerHTML()).includes(large));
      await reload.click();await loaded();
      check(status+' 后可重新读取',await cards.count()===4&&await source.isVisible()&&await notice.isHidden());
    }
    const startIme=reads.length;
    await query.focus();
    await query.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      el.value='跨组';el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',isComposing:true,bubbles:true,cancelable:true}));
      el.form.requestSubmit();
    });
    await settle();
    check('输入法选词期间不抢焦点或发起搜索',await active()==='task-relations-query'&&reads.length===startIme);
    await query.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));await settle();
    check('结束选词后提示尚未提交',await query.inputValue()==='跨组'&&(await count.innerText()).includes('尚未应用'));

    const hold=async()=>{
      let release,started;
      const ready=new Promise(resolve=>started=resolve);
      const wait=new Promise(resolve=>release=resolve);
      await page.route(pattern,async route=>{
        const response=await route.fetch();started();await wait;await route.fulfill({response});
      },{times:1});
      return {ready,release:async()=>{
        const finished=page.waitForEvent('requestfinished',r=>r.url().includes(pathFor(parent)));
        release();await finished;await settle();
      }};
    };
    const slow=await hold();await query.press('Enter');await slow.ready;
    const pendingCount=reads.length;await query.press('Enter');await settle();
    check('在途相同条件只读取一次',reads.length===pendingCount&&await apply.getAttribute('aria-busy')==='true');
    await search('发货清单');await slow.release();
    check('迟到的响应不会覆盖后发的搜索',await cards.count()===1&&await at('#task-relation-'+short).isVisible()&&await query.inputValue()==='发货清单');
    const abandoned=await hold();await reload.click();await abandoned.ready;
    await close.click();await finish();await open.click();await loaded();await abandoned.release();
    check('关闭重开后忽略旧窗口的响应',await cards.count()===4&&!await query.inputValue()&&await active()==='task-relations-query');

    const layout=async(name,width,theme,scale,height)=>{
      await sizes(width,theme,scale,height);
      const metrics=await dialog.evaluate(d=>{
        const bounds=d.getBoundingClientRect(),body=d.querySelector('.dialog-body');
        const buttons=[...d.querySelectorAll('button,input,select')].filter(e=>e.offsetWidth&&!body.contains(e));
        const controls=buttons.every(el=>{
          const box=el.getBoundingClientRect();
          return box.top>=bounds.top&&box.bottom<=bounds.bottom&&box.left>=bounds.left&&box.right<=bounds.right;
        });
        const overflow=[d,body,...d.querySelectorAll('summary,.task-relation-card,.dialog-foot,#task-relations-filter,.task-relation-context')].some(e=>e.scrollWidth>e.clientWidth+1);
        return {controls,overflow,available:body.clientHeight,inside:bounds.top>=0&&bounds.bottom<=innerHeight&&bounds.left>=0&&bounds.right<=innerWidth};
      });
      geometry.push({name,width,height,theme,scale,...metrics});
      check([name,width,height,theme,scale].join(' ')+' 控件完整，列表可滚动，无横向溢出',metrics.controls&&metrics.inside&&!metrics.overflow&&metrics.available>80);
    };
    await expand.click();
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%'])await layout('展开目标',width,theme,scale,768);
    await expand.click();
    await once(partial);await reload.click();await loaded();
    await once({error:'网络读取失败，请重试。'.repeat(25)},503);await more.click();await loaded();
    await layout('长错误',1024,'dark','200%',600);await capture('error-large');
    check('长错误保留可见的重试和重新读取入口',await reload.isVisible()&&await restart.isVisible()&&await notice.evaluate(el=>el.scrollHeight>el.clientHeight));
    await restart.click();await loaded();
    await search('长关键词'.repeat(30));
    await layout('长关键词',1024,'light','200%',600);await capture('query-large');
    check('无匹配时查看全部按钮完整可见',await empty.locator('button').evaluate(el=>{
      const button=el.getBoundingClientRect(),list=el.closest('.dialog-body').getBoundingClientRect();
      return button.top>=list.top&&button.bottom<=list.bottom;
    }));
    await reset.click();await loaded();await sizes(1024,'light','100%');
    await source.click();
    await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!taskRelations&&!state.busy,first);await settle();
    check('来源链接跳转后定位实际第二轮',await active()==='chat-turn-2'&&page.url().endsWith('#/runs/'+first+'/turn/2/user'));
    await page.goBack();await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,parent);await settle();
    check('浏览器返回后仍保留对话草稿',await editor.inputValue()===draft);
    await show();await last.click();
    await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!taskRelations&&!state.busy,original);await settle();
    check('归档任务可直接打开',page.url().endsWith('#/runs/'+original));
    await show();await capture('leaf');
    check('尚未新建任务的空列表解释复用入口',await empty.isVisible()&&(await empty.innerText()).includes('基于此任务新建')&&!await empty.locator('button').isVisible());
    await close.click();await finish();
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
