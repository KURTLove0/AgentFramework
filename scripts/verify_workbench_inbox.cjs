/* Populated workbench and attention inbox with the mock runtime in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-workbench-inbox-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-inbox', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
    page.setDefaultTimeout(10000);
    const at=selector=>page.locator(selector);
    const countOf=selector=>at(selector).count();
    const ready=async()=>{await page.waitForFunction(()=>state.connected&&!state.busy&&!state.selected&&state.view==='workbench'&&!attentionState().pending);await settle();};

    const historyReady=async()=>{
      await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending&&runHistoryState().dataPath===runsRequest());await settle();
    };
    const matchingId=await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'跨部门项目交付与风险跟进助手（华东协作团队）',description:'核对项目进展与待办',runtime:'mock',model:'',options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
      const completedRuns=[];
      for(const goal of ['核对待归档的会议安排','上周复盘','本周进展与风险']){
        const packet=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
        completedRuns.push(packet.run.run_id);
      }
      return completedRuns[0];
    });
    await page.waitForFunction(()=>state.counts.succeeded===3&&state.runs.every(r=>!r.job?.active));

    // Simulate another tab archiving every remaining task while recent results are filtered.
    await ready();await at('#workbench-recent').click();await at('#run-search').fill('复盘');
    await page.evaluate(async()=>{
      for(const run of state.runs){
        await api('/api/tasks/'+run.run_id+'/archive',{archived:true,revision:run.archive.revision});
      }
    });
    await page.waitForFunction(()=>!state.busy&&state.runPage.filtered_total===0);await ready();
    check('全部归档后明确给出恢复入口，不展示旧列表',await at('.recent-runs .empty').innerText().then(t=>t.includes('均已归档'))&&await countOf('.recent-runs tbody tr')===0);
    await at('#recent-all').click();await historyReady();
    check('归档入口不会附带已隐藏的搜索条件',await page.evaluate(()=>state.runVisibility==='archived'&&state.runPage.filtered_total===3&&state.search===''&&state.filter==='all'));
    await page.evaluate(()=>clearRunFilters());await historyReady();
    const scopeChange=at('.run-empty-actions [data-run-expand-scope]');
    check('运行记录能区分全部归档与空工作空间',await at('.run-list-panel .empty').innerText().then(t=>t.includes('均已归档')&&t.includes('3 个已归档任务'))&&await scopeChange.innerText()==='查看已归档任务');
    await page.evaluate(()=>{state.runSort='updated_asc';state.search='核对';return refreshRunList();});await historyReady();
    await scopeChange.press('Enter');await historyReady();
    check('从空结果用键盘查找归档任务，保留搜索和排序并聚焦结果',await page.evaluate(()=>state.search==='核对'&&state.runSort==='updated_asc'&&state.runVisibility==='archived'&&state.runPage.filtered_total===1&&document.activeElement.id==='runs-heading'));
    await page.evaluate(()=>{state.runSort='created_desc';return clearRunFilters();});await historyReady();
    await page.goBack();await ready();
    await page.evaluate(async matchingId=>{
      const data=await api('/api/runs?visibility=archived');
      for(const run of data.runs){
        if(run.run_id!==matchingId)await api('/api/tasks/'+run.run_id+'/archive',{archived:false,revision:run.archive.revision});
      }
    },matchingId);

    await page.evaluate(async()=>{
      const goals=['核对上海项目组的发布材料','发布确认 <需核实>\n'+'请逐条列出本周尚未解决的依赖项、负责人、影响范围、预计完成时间以及需要协助的事项。\n'.repeat(38),'长编号_'+('NoBreak1234'.repeat(14)),'产品上线前的验收条件与待确认事项','项目范围调整','审核接口变更和回归结果','协调下一个迭代的安排','整理客户现场访谈','核对工时和项目预算','汇总最新进度'];
      for(const goal of goals){
        await api('/api/runs',{goal,runtime:'mock',start:false,grant:false,budget:{max_wall_seconds:600}});
      }
      await refresh();
    });
    await page.waitForFunction(()=>!state.busy&&attentionState().data?.tasks.length===10);await ready();
    await page.reload();await ready();

    const firstLink=at('.attention-open').first();
    const focused=()=>page.evaluate(()=>document.activeElement.id);
    const breakdown=at('#run-breakdown'),toggle=at('#run-breakdown-toggle');
    const countCell=(status,scope)=>at('#run-count-'+status+'-'+scope);
    // Read the live panel, focus and viewport together. A periodic redraw
    // can detach a previously resolved button before its bounds are read.
    const breakdownFocus=expanded=>page.evaluate(open=>{
      const panel=document.getElementById('run-breakdown');
      const button=document.getElementById('run-breakdown-toggle');
      const target=open?document.getElementById('run-count-SUCCEEDED-archived'):button;
      if(!panel||!button||!target||document.activeElement!==target)return false;
      const rect=target.getBoundingClientRect(),top=document.querySelector('.topbar')?.getBoundingClientRect().bottom||0;
      return button.getAttribute('aria-expanded')===String(open)&&panel.hidden===!open&&
        (panel.getClientRects().length>0)===open&&getComputedStyle(target).visibility==='visible'&&
        rect.width>0&&rect.height>0&&rect.top>=top-1&&rect.bottom<=innerHeight+1;
    },expanded);
    const visibleInPage=el=>el.evaluate(e=>{
      const r=e.getBoundingClientRect(),header=document.querySelector('.topbar')?.getBoundingClientRect();
      return r.width>0&&r.top>=(header?.bottom||0)-1&&r.bottom<=innerHeight+1;
    });
    check('其他状态全部为待启动时显示具体状态和数量',await at('#run-summary-neutral span').nth(1).innerText()==='待启动'&&await at('#run-summary-neutral strong').innerText()==='10');
    check('汇总默认折叠且关联明细表',await toggle.getAttribute('aria-expanded')==='false'&&await toggle.getAttribute('aria-controls')==='run-breakdown'&&await breakdown.isHidden());
    const exactCounts=await page.evaluate(async()=>{
      const counts=state.runStatusCounts;
      const queries=await Promise.all(['/api/runs?limit=1','/api/runs?search=未匹配的搜索词','/api/runs?visibility=archived&status=SUCCEEDED','/api/runs?favorites=only'].map(path=>api(path)));
      const page=await api('/api/runs?limit=1&cursor='+encodeURIComponent(queries[0].next_cursor));
      return counts.CREATED.active===10&&counts.CREATED.archived===0&&counts.SUCCEEDED.active===2&&counts.SUCCEEDED.archived===1&&queries[1].filtered_total===0&&queries[2].filtered_total===1&&
        [...queries,page].every(reply=>JSON.stringify(reply.status_counts)===JSON.stringify(counts));
    });
    check('明细基于完整工作空间，独立于搜索、收藏、归档筛选和游标',exactCounts);
    check('待办优先，汇总包含归档，最近运行只统计未归档任务',
      await at('#workbench-inbox').getAttribute('aria-selected')==='true'&&await at('#workbench-inbox span').innerText()==='10'&&
      await at('#workbench-recent span').innerText()==='12'&&await at('#run-summary-all').innerText().then(s=>s.includes('13')&&s.includes('含归档'))&&
      (await at('.run-composition-item strong').allInnerTexts()).join(',')==='0,0,3,10');
    check('按期限升序，首屏列表显示八项，带绝对时间与操作',await page.evaluate(()=>{
      const deadlines=Array.from(document.querySelectorAll('.attention-deadline'));
      return deadlines.length===8&&deadlines.every((node,i)=>node.title.includes('本机时间')&&(!i||node.dateTime>=deadlines[i-1].dateTime));
    }));
    for(const theme of ['light','dark'])for(const width of [1024,1280,1440,1920])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale,width===1024?768:900);
      const row=await page.evaluate(()=>{
        const action=document.querySelector('.attention-action').getBoundingClientRect();
        const overflow=selectors=>Array.from(document.querySelectorAll(selectors)).filter(el=>el.scrollWidth>el.clientWidth+1&&el.clientWidth>0).map(el=>el.className);
        return {actionBottom:action.bottom,height:innerHeight,documentOverflow:document.documentElement.scrollWidth-innerWidth,
          overflow:overflow('.run-composition,.run-composition-item,.workbench-tabs,.attention-panel,.attention-item,.attention-open,.attention-meta,.attention-title,.attention-pagination,.attention-head'),
          font:parseFloat(getComputedStyle(document.querySelector('.attention-deadline')).fontSize),
          clamp:Array.from(document.querySelectorAll('.attention-title strong')).every(el=>el.offsetHeight<=parseFloat(getComputedStyle(el).lineHeight)*2+1)};
      });
      if(width===1024||width===1440&&theme==='dark')await capture('top-'+theme+'-'+width+'-'+scale);
      await at('#attention-filter-toggle').click();await settle();
      row.filtersFit=await page.evaluate(()=>{
        const el=document.querySelector('#attention-filters');
        return el.scrollWidth<=el.clientWidth+1&&el.clientHeight>0&&[...el.querySelectorAll('button')].every(btn=>!btn.clientWidth||btn.scrollWidth<=btn.clientWidth+1);
      });
      await at('#attention-filter-toggle').click();
      geometry.push({theme,width,scale,...row});
      check([theme,width,scale].join(' / ')+' 待办、操作与筛选无横向溢出，字号与标题行数正确',
        row.documentOverflow<=1&&!row.overflow.length&&row.clamp&&row.filtersFit&&
        (scale==='100%'?row.actionBottom<=row.height&&row.font>=12:row.font>=24));
    }
    await sizes(1280,'light','100%',880);
    await toggle.press('Enter');await settle();await capture('breakdown');
    const cells=()=>breakdown.locator('tr').evaluateAll(rows=>rows.map(tr=>Array.from(tr.cells,cell=>cell.innerText.trim()).join('|')));
    check('按状态区分未归档、已归档及总数，零值不产生空链接',
      JSON.stringify(await cells())===JSON.stringify(['任务状态|未归档|已归档|全部','待启动|10|0|10','已完成|2|1|3','全部状态|12|1|13'])&&await breakdown.locator('button').count()===8);
    for(const theme of ['light','dark'])for(const width of [1024,1280,1440,1920])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale,width===1024?600:800);
      // Locate and measure in one browser task. A background refresh can replace
      // the entire table between resolving a locator and reading its styles.
      const dimensions=await page.evaluate(()=>{
        const node=document.querySelector('#run-breakdown');
        const table=node.querySelector('table').getBoundingClientRect();
        const items=Array.from(node.querySelectorAll('button,th,td'));
        const fits=items.every(el=>{
          const r=el.getBoundingClientRect();
          return r.left>=table.left-1&&r.right<=table.right+1&&el.scrollWidth<=el.clientWidth+1&&(el.tagName!=='BUTTON'||r.height>=44);
        });
        return {fits,overflow:document.documentElement.scrollWidth-innerWidth,font:parseFloat(getComputedStyle(node.querySelector('button')).fontSize),
          expanded:document.querySelector('#run-breakdown-toggle').getAttribute('aria-expanded')};
      });
      geometry.push({breakdown:true,theme,width,scale,...dimensions});
      if(!dimensions.fits||dimensions.overflow>1||dimensions.font<(scale==='100%'?14:28))console.log('状态明细尺寸异常',dimensions,await breakdown.evaluate(node=>Array.from(document.querySelectorAll('body *')).filter(el=>el.getBoundingClientRect().right>innerWidth+1||node.contains(el)&&el.clientWidth&&el.scrollWidth>el.clientWidth+1).slice(0,5).map(el=>[el.tagName,el.id,el.className,el.clientWidth,el.scrollWidth])));
      check([theme,width,scale].join(' / ')+' 状态明细完整，数字可键盘访问，文字随设置放大',
        dimensions.fits&&dimensions.overflow<=1&&dimensions.font>=(scale==='100%'?14:28)&&dimensions.expanded==='true');
    }
    await sizes(1024,'dark','200%',600);
    await countCell('SUCCEEDED','archived').focus();await settle();await capture('breakdown-large');
    await page.evaluate(()=>{state.fingerprint='';render();});await settle();
    check('重绘保留已展开的统计表和当前数字',await breakdownFocus(true));
    await page.keyboard.press('Escape');await settle();
    check('Esc 折叠并将焦点交还可见的状态明细',await breakdownFocus(false));
    await toggle.press('Space');await countCell('SUCCEEDED','archived').press('Enter');await historyReady();
    await capture('archived-result');
    check('数字打开对应的已归档任务并聚焦可见的结果标题',await page.evaluate(()=>state.filter==='SUCCEEDED'&&state.runVisibility==='archived'&&state.runPage.filtered_total===1&&state.runs[0].archive.archived&&state.runs[0].goal==='核对待归档的会议安排')&&await focused()==='runs-heading'&&await visibleInPage(at('#runs-heading')));
    await toggle.click();await settle();
    check('列表中的统计表标识已选范围并保留全部 13 个任务的统计',await countCell('SUCCEEDED','archived').getAttribute('aria-pressed')==='true'&&await countCell('all','all').innerText()==='13'&&await breakdown.locator('[aria-pressed=true]').count()===1);
    await countCell('CREATED','active').click();await historyReady();
    check('在列表内切换到未归档待启动任务会收起明细并显示实际结果',await breakdown.isHidden()&&await page.evaluate(()=>state.runVisibility==='active'&&state.filter==='CREATED'&&state.runs.length===10&&state.runs.every(r=>!r.archive.archived&&r.status==='CREATED'))&&await focused()==='runs-heading');
    await page.goBack();await ready();
    check('浏览器返回工作台恢复展开状态和原数字焦点',await breakdownFocus(true));
    await sizes(1280,'light','100%',880);
    for(const [status,scope,total] of [['SUCCEEDED','active',2],['SUCCEEDED','archived',1],['SUCCEEDED','all',3],['CREATED','all',10],['all','active',12],['all','archived',1],['all','all',13]]){
      await countCell(status,scope).click();await historyReady();
      const matches=await page.evaluate(({status,scope,total})=>state.filter===status&&state.runVisibility===scope&&state.runPage.filtered_total===total&&
        state.runs.every(r=>(status==='all'||r.status===status)&&(scope==='all'||r.archive.archived===(scope==='archived'))),{status,scope,total});
      check('明细与列表逐项一致 '+status+' '+scope+' '+total,matches&&await visibleInPage(at('#runs-heading')));
      if(status==='SUCCEEDED'&&scope!=='all'){
        const search=scope==='archived'?'上周复盘':'核对待归档的会议安排';
        await at('#run-search').fill(search);await historyReady();
        await scopeChange.waitFor();
        check(scope+' 无结果时可跨归档范围继续查找',await scopeChange.getAttribute('data-run-expand-scope')==='all'&&await at('.run-list-panel .empty h3').innerText()==='没有匹配的运行');
        await sizes(1024,'dark','200%',600);
        // The periodic refresh replaces the results node. Exercise the same
        // redraw while focused, and measure the live controls in one frame.
        for(const action of ['[data-action="clear-filter"]','[data-run-expand-scope]']){
          const result=await page.evaluate(async action=>{
            const selector='.run-empty-actions '+action;
            const sample=()=>{
              const button=document.querySelector(selector),rect=button.getBoundingClientRect();
              const top=document.querySelector('.topbar')?.getBoundingClientRect().bottom||0;
              const title=document.querySelector('.run-list-panel .empty h3');
              return {focus:document.activeElement===button,label:button.textContent,
                width:rect.width,height:rect.height,top:rect.top,left:rect.left,bottom:rect.bottom,right:rect.right,
                font:parseFloat(getComputedStyle(title).fontSize),overflow:document.documentElement.scrollWidth-innerWidth,
                fits:rect.width>0&&rect.height>0&&rect.left>=-1&&rect.right<=innerWidth+1&&
                  rect.top>=top-1&&rect.bottom<=innerHeight+1};
            };
            document.querySelector(selector).focus();
            const before=sample();
            state.fingerprint='';render();
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            return {before,after:sample()};
          },action);
          const {before,after}=result;
          geometry.push({empty:true,scope,action,...result});
          const valid=[before,after].every(r=>r.focus&&r.fits&&r.font>=32&&r.overflow<=1)&&before.label===after.label;
          if(!valid)console.error('空结果操作重绘异常',scope,action,JSON.stringify(result));
          check(scope+' 空结果标题随字号放大，重绘后操作仍可见且保留焦点 '+before.label,valid);
        }
        await settle();await capture('empty-'+scope+'-large');
        if(scope==='active'){
          // Another tab restores the one matching result while focus is on
          // the scope button. Its replacement must not inherit a pending Enter.
          const archiveMatch=archived=>page.evaluate(async({archived,matchingId})=>{
            const url='/api/tasks/'+matchingId+'/archive';
            const {runs}=await api('/api/runs?visibility='+(archived?'active':'archived'));
            const match=runs.find(row=>row.run_id===matchingId);
            await api(url,{archived,revision:match.archive.revision});
            await loadRunHistory({background:true,retry:true});
            render();
          },{archived,matchingId});
          await archiveMatch(false);await historyReady();
          check('后台出现匹配任务时，消失的操作将焦点交给结果标题',
            await page.evaluate(id=>state.runPage.filtered_total===1&&state.runs[0].run_id===id&&
              document.activeElement===document.getElementById('runs-heading')&&!document.querySelector('.run-empty-actions'),matchingId)&&
              await visibleInPage(at('#runs-heading')));
          await archiveMatch(true);await historyReady();await scopeChange.waitFor();
          check('操作重新出现后不抢走标题焦点',await focused()==='runs-heading');
          await scopeChange.focus();await settle();
        }
        await page.keyboard.press('Enter');await historyReady();
        check(scope+' 扩大范围只改变归档限制并显示匹配任务',await page.evaluate(search=>state.runVisibility==='all'&&state.search===search&&state.filter==='SUCCEEDED'&&
          state.runPage.filtered_total===1&&!document.querySelector('.run-empty-actions'),search)&&await focused()==='runs-heading');
        await sizes(1280,'light','100%',880);
      }
      await page.goBack();await ready();
    }
    await toggle.click();await settle();
    await at('#attention-next').click();
    check('下一页聚焦首条，末页不能继续向后',await countOf('.attention-open')===2&&await focused()===await firstLink.getAttribute('id')&&await at('#attention-next').isDisabled());
    const lastPageLink=await firstLink.getAttribute('id');
    await firstLink.click();
    await page.waitForFunction(()=>state.view==='runs'&&state.selected&&!state.busy&&state.detail);
    await page.goBack();await ready();
    check('从详情返回后保留页码、原事项焦点和状态',await focused()===lastPageLink&&await countOf('.attention-open')===2&&await firstLink.locator('.pill').innerText().then(text=>text.includes('启动')||text.includes('创建')));
    await at('#attention-prev').click();
    check('返回首批待办时，键盘可继续阅读',await countOf('.attention-open')===8&&await focused()===await firstLink.getAttribute('id'));

    const search=at('#attention-search');
    await search.fill('需核实');await settle();
    check('长目标支持搜索与转义，链接名称保持简短',await countOf('.attention-open')===1&&await at('.attention-title strong').textContent().then(t=>t.includes('<需核实>')&&t.length<=160));
    await at('.attention-full-goal summary').click();
    const facts=at('.attention-facts');
    const reading=await facts.evaluate(body=>{
      body.focus();const node=body.querySelector('dd').firstChild;
      document.getSelection().setBaseAndExtent(node,130,node,10);
      body.scrollTop=300;
      return {size:node.length,top:body.scrollTop,id:body.id,selection:String(document.getSelection())};
    });
    check('可独立展开完整目标、编号和期限，无需进入详情',reading.size>1500&&reading.top===300&&await facts.innerText().then(s=>s.includes('运行编号')&&s.includes('执行期限')));
    await page.evaluate(()=>{state.fingerprint='';render();});await settle();
    // Read the focus, selection and scroll position from the same render.
    const restoredReading=await facts.evaluate((body,r)=>{
      const selection=document.getSelection(),text=body.querySelector('dd').firstChild;
      return {focus:document.activeElement.id,top:body.scrollTop,sameText:String(selection)===r.selection,
        sameField:selection.anchorNode===text&&selection.focusNode===text,
        anchor:selection.anchorOffset,focusOffset:selection.focusOffset};
    },reading);
    const restoredLabel='重新渲染保留长目标的焦点、反向选区和滚动位置';
    assert.deepEqual(restoredReading,{focus:reading.id,top:reading.top,sameText:true,sameField:true,
      anchor:130,focusOffset:10},restoredLabel);
    checks.push(restoredLabel);console.log('PASS '+restoredLabel);
    await page.evaluate(()=>document.getSelection().removeAllRanges());
    await at('#workbench-inbox').press('ArrowRight');
    check('方向键切换到最近运行，焦点和面板对应，最多显示六条',await focused()==='workbench-recent'&&await at('#workbench-inbox-panel').isHidden()&&await countOf('.run-list-table tbody tr')===6);
    await at('#workbench-recent').press('Home');
    check('回到待办保留搜索、展开信息与阅读位置',await focused()==='workbench-inbox'&&await search.inputValue()==='需核实'&&await facts.evaluate(body=>body.scrollTop===300));
    await at('#attention-clear').click();
    check('清除查询聚焦搜索框',await focused()==='attention-search'&&await countOf('.attention-open')===8);
    await at('#attention-filter-toggle').click();await settle();
    await at('#attention-kind-picker').click();
    await page.keyboard.press('ArrowDown');
    await page.evaluate(async()=>{state.fingerprint='';await refresh();});await ready();
    check('后台同步不会关闭操作筛选或移走键盘焦点',await at('#attention-kind-picker').getAttribute('aria-expanded')==='true'&&await page.evaluate(()=>document.activeElement.getAttribute('role')==='listbox'));
    await page.keyboard.press('Enter');await settle();
    check('键盘确认操作后焦点回到筛选按钮',await focused()==='attention-kind-picker'&&await at('#attention-kind').inputValue()==='auth');
    await at('#attention-filter-toggle').click();
    check('折叠筛选后显示生效条件与空状态',await at('.attention-conditions').innerText().then(t=>t.includes('审查授权'))&&await at('.attention-empty').isVisible());
    await at('#attention-clear').click();await at('#workbench-inbox').press('End');
    await at('#run-search').fill('复盘');
    await at('#status-filter').selectOption('SUCCEEDED',{force:true});await settle();
    check('最近运行可独立按目标和状态筛选',await countOf('.run-list-table tbody tr')===1&&await at('.run-list-table').innerText().then(t=>t.includes('上周复盘')));
    await at('#recent-all').click();await historyReady();
    check('查看运行记录沿用最近运行条件，只搜索未归档任务',await page.evaluate(()=>state.search==='复盘'&&state.filter==='SUCCEEDED'&&state.runVisibility==='active'&&state.runPage.filtered_total===1));
    await page.goBack();await ready();
    check('从搜索结果返回聚焦原入口',await focused()==='recent-all');
    for(const [name,total,filter] of [['neutral',10,'group:other'],['green',3,'SUCCEEDED'],['blue',0,'group:running'],['amber',0,'group:waiting'],['all',13,'all']]){
      await at('#run-summary-'+name).click();await historyReady();
      const list=await page.evaluate(()=>({search:state.search,filter:state.filter,visibility:state.runVisibility,total:state.runPage.filtered_total}));
      check('任务状态汇总与打开的运行记录一致 '+filter+' '+total,!list.search&&list.filter===filter&&list.visibility==='all'&&list.total===total);
      if(name==='neutral')check('进入运行记录后，筛选标签仍说明当前的具体状态',(await at('#run-filter-remove-status').innerText()).includes('待启动'));
      await page.goBack();await ready();
      check('从汇总返回聚焦原状态 '+filter,await focused()==='run-summary-'+name);
    }
    check('返回工作台后最近运行保持原条件，独立于历史查询',await at('#run-search').inputValue()==='复盘'&&await at('#status-filter').inputValue()==='SUCCEEDED'&&await countOf('.run-list-table tbody tr')===1);
    await at('#recent-reset').click();
    check('清空最近运行条件后焦点回到输入框',await focused()==='run-search'&&await countOf('.run-list-table tbody tr')===6);
    await at('#workbench-recent').press('ArrowLeft');

    // Network overrides affect only this disposable browser context.
    let mode='error',attempts=0,release;
    const gate=new Promise(resolve=>{release=resolve;});
    await page.route('**/api/attention**',async route=>{
      if(mode==='error')return route.fulfill({status:503,json:{error:'测试读取失败'}});
      if(mode==='delayed'){attempts++;await gate;}
      if(mode==='normal'||mode==='delayed')return route.continue();
      const reply=await route.fetch(),data=await reply.json();
      if(mode==='empty')data.tasks=[];
      if(mode==='earlier')data.tasks.unshift({...data.tasks[0],run_id:'new-priority-item',deadline:data.tasks[0].deadline-5});
      return route.fulfill({response:reply,json:data});
    });
    await page.evaluate(()=>refresh());await at('.attention-error').waitFor();
    check('待办请求失败保留上次列表并说明数据状态',await countOf('.attention-open')===8&&await at('.attention-status').innerText().then(t=>t.includes('上次')));
    check('页面同步提示不把读取失败标记为同步成功',await at('#updated').textContent().then(s=>s.includes('待办读取未完成')));
    mode='normal';
    await at('.top-actions [data-action="refresh"]').click();
    await page.waitForFunction(()=>!state.pageRefresh&&!state.busy&&!attentionState().error);await ready();
    check('工作台全局刷新也能恢复待办读取',await countOf('.attention-error')===0&&await at('#updated').textContent().then(s=>s.includes('已同步')));
    mode='error';await page.evaluate(()=>refresh());await at('.attention-error').waitFor();
    await at('#workbench-recent').click();
    check('读取失败时最近运行仍可使用，另一标签有失败提示',await countOf('.run-list-table tbody tr')===6&&await at('.workbench-read-error').isVisible());
    await at('#workbench-inbox').click();mode='delayed';
    const retry=at('#attention-refresh');
    await Promise.all([page.waitForRequest(req=>req.url().includes('/api/attention')),retry.click()]);
    await retry.evaluate(el=>el.click());
    await search.focus();
    check('请求执行中阻止重复提交，并标记忙碌状态',await retry.getAttribute('aria-busy')==='true'&&attempts===1);
    mode='normal';release();await ready();
    check('重试成功解除错误，不抢回用户已移走的焦点',await countOf('.attention-error')===0&&await focused()==='attention-search'&&await countOf('.attention-open')===8);
    const eighth=at('.attention-open').nth(7),key=await eighth.getAttribute('id');
    await eighth.focus();mode='earlier';
    await page.evaluate(()=>refresh());await page.waitForFunction(()=>attentionState().data?.tasks.length===11);await ready();
    check('插入更早到期的待办后保持焦点所在任务可见',await focused()===key&&await firstLink.getAttribute('id')===key);
    mode='empty';await page.evaluate(()=>refresh());await at('#attention-empty').waitFor();
    check('事项全部消失后保留当前面板并提供可见焦点',await focused()==='attention-empty'&&await countOf('.attention-open')===0&&await at('#workbench-inbox span').innerText()==='0');
    await page.reload();await ready();
    check('无待办时首次加载直接展示最近运行',await at('#workbench-recent').getAttribute('aria-selected')==='true'&&await countOf('.run-list-table tbody tr')===6);
    mode='normal';await page.evaluate(()=>refresh());await page.waitForFunction(()=>attentionState().data?.tasks.length===10);await ready();
    check('新增待办只更新数量，不强制切换当前标签',await at('#workbench-recent').getAttribute('aria-selected')==='true'&&await at('#workbench-inbox span').innerText()==='10');
    await page.unroute('**/api/attention**');

    await page.route('**/api/runs',async route=>{
      const response=await route.fetch(),data=await response.json();
      delete data.counts.other;
      delete data.status_counts;
      await route.fulfill({response,json:data});
    });
    await page.reload();await ready();
    check('旧服务缺少全量数据时不推测具体状态和归档数量',!await toggle.count()&&!await breakdown.count()&&(await at('#run-summary-neutral').innerText()).includes('其他状态'));
    check('旧版服务的其余任务可见，不提供无效跳转',await at('#run-summary-neutral strong').innerText()==='10'&&await countOf('#run-summary-neutral[data-run-filter]')===0&&await countOf('#run-summary-green[data-run-filter]')===1);
    await at('#workbench-recent').click();
    check('旧版服务不向运行记录传递不支持的状态',await countOf('#status-filter option[value="group:other"]')===0);
    await page.unroute('**/api/runs');
    await page.reload();await ready();
    check('任务状态分组互斥，结束时仍活动的执行进程不重复统计',await page.evaluate(()=>{
      const groups=['group:running','group:waiting','SUCCEEDED','group:other'];
      const matches=(status,active)=>groups.filter(group=>runMatchesFilter({status,job:{active}},group)).join();
      return matches('CREATED',false)==='group:other'&&matches('CREATED',true)==='group:running'&&
        matches('WAITING_AUTH',true)==='group:waiting'&&matches('NEEDS_REVIEW',true)==='group:waiting'&&
        matches('FAILED',true)==='group:other'&&matches('SUCCEEDED',true)==='SUCCEEDED';
    }));

    // A real blocked daily plan and a workflow waiting on approval.
    await page.evaluate(async()=>{
      const create=async(name,ref)=>{
        const {definition}=await api('/api/agent-definition-default?domain='+ref);
        return api('/api/agents',{name,description:'验收待办',runtime:'mock',model:'',options:{},prompt:'检查输入。',skills:[],mcp_servers:[],revision:0,definition});
      };
      const worker=await create('每日核对助手','general-assistant@1.0.0');
      const tasks=[{agent_id:worker.id,agent_revision:worker.revision,goal:'每日检查库存与差异',change_id:'daily-inbox',grant:false,consent:true,mcp_consent:true,execution_mode:'conversation'}];
      await api('/api/workspace-schedule',{revision:0,enabled:false,timezone:'Asia/Shanghai',daily_time:'09:00',auto_start:false,tasks});
      await api('/api/agents/'+worker.id+'/archive',{revision:worker.revision,archived:true});
      await api('/api/daily-plans/generate',{});
      const agent=await create('项目风险评估','change-assessment@2.0.0');
      const nodes=[{id:'step-1',name:'核对变更',goal:'确认本周的变更是否可以发布。',agent_id:agent.id,agent_revision:agent.revision,depends_on:[]}];
      const w=await api('/api/workflows',{name:'核对项目变更工作流',description:'验收待办',nodes,revision:0});
      await api('/api/workflows/'+w.id+'/start',{revision:w.revision,change_id:'change-demo-001',grant:false,consent:false,mcp_consent:true,scenarios:{},request_id:crypto.randomUUID()});
    });
    await page.waitForFunction(()=>attentionState().data.daily_plans.length===1&&attentionState().data.workflow_runs.some(w=>w.attention_kind==='auth'));
    await ready();await at('#workbench-inbox').click();await at('#attention-filter-toggle').click();await settle();
    const type=at('#attention-type'),kind=at('#attention-kind');
    const optionSize=async(selector,value)=>Number((await selector.locator('option[value="'+value+'"]').textContent()).split(' · ').at(-1));
    const removeType=at('#attention-remove-type'),removeSearch=at('#attention-remove-search'),removeKind=at('#attention-remove-kind');
    const relax=at('#attention-relax');
    await type.selectOption('workflows',{force:true});await settle();
    check('选择工作流后操作计数只包含工作流',await optionSize(kind,'all')===1&&await optionSize(kind,'auth')===1&&await optionSize(kind,'start')===0&&await optionSize(type,'daily')===1);
    await kind.selectOption('auth',{force:true});await settle();
    check('操作筛选联动事项类型计数，不混入每日计划',await optionSize(type,'workflows')===1&&await optionSize(type,'daily')===0&&await optionSize(kind,'start')===0);
    await search.fill('库存');await settle();
    check('关键词与两项条件同时生效，清除关键词可以找回匹配项',await optionSize(type,'all')===0&&await optionSize(kind,'all')===0&&await relax.getAttribute('data-attention-remove')==='search'&&await countOf('.attention-open')===0);
    await relax.press('Enter');await settle();
    check('放宽关键词保留工作流和授权筛选，焦点转到匹配事项',await search.inputValue()===''&&await type.inputValue()==='workflows'&&await kind.inputValue()==='auth'&&await focused()===await firstLink.getAttribute('id')&&await countOf('.attention-open')===1);
    await type.selectOption('daily',{force:true});await search.fill('库存');await settle();
    check('可仅放宽操作限制时，建议数量等于目标条数',await optionSize(kind,'review')===1&&await optionSize(kind,'all')===1&&await optionSize(type,'all')===0&&await relax.getAttribute('data-attention-remove')==='kind'&&(await relax.innerText()).includes('1 项'));
    await at('#attention-filter-toggle').click();await settle();
    check('收起条件时每个筛选可单独移除，并预告移除后的数量',await removeType.isVisible()&&await removeSearch.isVisible()&&await removeKind.isVisible()&&(await removeKind.getAttribute('aria-label')).includes('1 项'));
    await at('#attention-panel').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));await settle();await capture('empty-filters');
    await removeKind.press('Enter');await settle();
    check('移除最后一个条件标签后聚焦前一个，不改变其他条件',await focused()==='attention-remove-type'&&await countOf('.attention-open')===1&&await search.inputValue()==='库存'&&await visibleInPage(removeType));
    await removeSearch.press('Enter');await settle();
    check('移除关键词后焦点移到后一个标签',await focused()==='attention-remove-type'&&await type.inputValue()==='daily'&&await search.inputValue()==='');
    await removeType.press('Enter');await settle();
    check('移除剩余条件后返回搜索框，结果恢复到第一页',await focused()==='attention-search'&&await page.evaluate(()=>attentionState().offset===0)&&!await countOf('.attention-conditions')&&await countOf('.attention-open')===8);
    await at('#attention-filter-toggle').click();await type.selectOption('workflows',{force:true});await kind.selectOption('review',{force:true});
    await search.fill('库存');await settle();
    check('有匹配的其他类型时，直接提供不限类型的建议',await relax.getAttribute('data-attention-remove')==='type'&&await optionSize(type,'daily')===1);
    await relax.click();await settle();
    check('采用建议后保留关键词和操作，显示对应每日计划',await firstLink.getAttribute('href').then(h=>h.startsWith('#/daily/'))&&await kind.inputValue()==='review'&&await search.inputValue()==='库存'&&await type.inputValue()==='all');
    await type.selectOption('workflows',{force:true});
    const longKeyword='<b>保留原文</b>'+'NoBreak1234'.repeat(140);
    await search.fill(longKeyword);await settle();
    check('冲突条件无法单独放宽时只提供清除筛选，长关键词以纯文本显示',!await relax.count()&&await removeSearch.innerText().then(t=>t.includes(longKeyword))&&!await removeSearch.locator('b').count()&&await at('.attention-empty').innerText().then(t=>t.includes('清除筛选')));
    for(const theme of ['light','dark'])for(const width of [1024,1280,1440,1920])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale,600);
      await removeSearch.focus();await settle();
      const metrics=await page.evaluate(()=>{
        const root=document.querySelector('.attention-panel'),nav=document.querySelector('.attention-pagination'),controls=[...document.querySelectorAll('.attention-conditions button')];
        const b=root.getBoundingClientRect();
        return {overflow:document.documentElement.scrollWidth>innerWidth+1||root.scrollWidth>root.clientWidth+1,
          fit:controls.every(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>=40&&r.left>=b.left&&r.right<=b.right&&el.scrollWidth<=el.clientWidth+1;}),
          accessible:controls.every(el=>el.tabIndex===0&&el.hasAttribute('aria-label')||el.id==='attention-clear'),
          sticky:getComputedStyle(nav).position==='sticky'?nav.getBoundingClientRect().height:0};
      });
      geometry.push({filters:true,width,theme,scale,...metrics});
      check([theme,width,scale].join(' / ')+' 待办筛选长词不会覆盖移除操作和列表',metrics.fit&&metrics.accessible&&!metrics.overflow&&metrics.sticky<=144);
    }
    await sizes(1024,'dark','200%',600);
    await removeSearch.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));await settle();await capture('filters-large');
    await removeSearch.press('Enter');await settle();
    check('大字号移除搜索后焦点仍可见',await focused()==='attention-remove-type'&&await visibleInPage(removeType));
    await at('#attention-clear').click();await settle();
    check('从短窗口清除筛选后搜索输入框可见',await focused()==='attention-search'&&await visibleInPage(search));
    await sizes(1280,'light','100%',880);
    // Use the interactive picker. A background redraw may detach a hidden
    // native select between resolving its locator and forcing the selection.
    const pickAttention=async(field,label)=>{
      await at('#attention-'+field+'-picker').click();
      await at('#attention-'+field+'-options [role=option]').filter({hasText:label}).click();
      await settle();
    };
    for(const [category,keyword,typeLabel,kindLabel] of [['daily','库存','每日计划','核对证据'],['workflows','项目变更','工作流','审查授权']]){
      if(!await at('#attention-filters').isVisible())await at('#attention-filter-toggle').click();
      await pickAttention('type',typeLabel);
      await pickAttention('kind',kindLabel);
      await search.fill(keyword);await settle();
      const linkId=await firstLink.getAttribute('id'),href=await firstLink.getAttribute('href');
      check(category+' 类型、操作和关键词同时生效，链接指向对应详情',await countOf('.attention-open')===1&&href.startsWith('#/'+category+'/'));
      if(category==='daily')await page.evaluate(id=>Object.assign(dailyPlanView(id),{status:'DISPATCHED',query:'没有匹配的旧筛选'}),href.split('/').at(-1));
      await firstLink.click();await page.waitForFunction(hash=>location.hash===hash&&!state.busy&&state.selected===hash.split('/').at(-1),href);
      if(category==='daily'){
        check('从工作台查看受阻项不受旧筛选影响，直接显示受阻原因',
          await at('[data-daily-filter=BLOCKED]').getAttribute('aria-pressed')==='true'&&await at('[data-daily-search]').inputValue()===''&&await at('.operations-reason').first().isVisible());
        await at('[data-daily-filter=all]').click();
        await page.evaluate(async()=>{await loadOperations();render();});
        check('后台刷新保留进入计划后手动切换的筛选',await at('[data-daily-filter=all]').getAttribute('aria-pressed')==='true');
      }
      await page.goBack();await ready();
      check(category+' 从详情返回恢复原事项和组合条件',await focused()===linkId&&await search.inputValue()===keyword&&await at('#attention-type').inputValue()===category);
      await at('#attention-clear').click();
    }

    // Exercise unusual counts without creating thousands of jobs or mutating the workspace.
    await sizes(1024,'dark','200%',600);
    const edges=await page.evaluate(()=>{
      const {counts,runStatusCounts}=state;
      const section=document.createElement('div');
      try{
        state.counts={total:999999,succeeded:999996,other:3,running:0,waiting:0};
        state.runStatusCounts={
          SUCCEEDED:{active:543210,archived:456786,group:'succeeded'},
          FAILED:{active:1,archived:0,group:'other'},EXPIRED:{active:0,archived:2,group:'other'}
        };
        section.innerHTML=runStatusComposition();
        section.querySelector('#run-breakdown').hidden=false;
        document.querySelector('#content').append(section);
        const label=section.querySelector('#run-summary-neutral').getAttribute('aria-label');
        const tiny=section.querySelector('#run-summary-neutral small').textContent;
        const large=section.querySelector('#run-summary-green small').textContent;
        const fits=[...section.querySelectorAll('button,th,td')].every(e=>e.scrollWidth<=e.clientWidth+1);
        state.runStatusCounts.FAILED.active=2;
        const inconsistent=runStatusRows().length===0&&!runStatusComposition().includes('run-breakdown-toggle');
        const empty=document.createElement('div');
        empty.innerHTML=attentionConditions({search:'待办',type:'all',kind:'all',data:null},{withoutSearch:0});
        return {tiny,large,label,fits,inconsistent,unknown:!empty.querySelector('button').title.includes('0 项')};
      }finally{
        section.remove();state.counts=counts;state.runStatusCounts=runStatusCounts;
      }
    });
    check('非零占比不显示 0%，尚有其他任务时不显示 100%',edges.tiny==='<1%'&&edges.large==='>99%');
    check('混合分组向辅助技术说明各状态数量',edges.label.includes('执行失败 1 个')&&edges.label.includes('已超时 2 个'));
    check('六位数状态统计放大后不遮挡',edges.fits);
    check('汇总不一致时隐藏明细，未读取待办时不预告结果数',edges.inconsistent&&edges.unknown);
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
