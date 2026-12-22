/* Verifying full-text search in long multi-turn conversations with the mock runtime in a disposable workspace; no user data or model calls. */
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
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-conversation-search-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-conversation-search', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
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
    const id=await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'交付跟进助手',description:'核对项目进展与待办',runtime:'mock',model:'',options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
      const packet=await api('/api/tasks',{goal:'逐项检查交付资料，校样须保留原序号。',agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      navigate('runs',packet.run.run_id);return packet.run.run_id;
    });
    await ready(1);

    const term='校样', many=527, total=(many+1)*2;
    const long=Array.from({length:many},(_,i)=>'样本 '+String(i+1).padStart(3,'0')+' '+term+'。').join(' ');
    await editor.fill(long);await send.click();await ready(2);
    const count=selector=>at(selector).evaluateAll((elements,term)=>elements.reduce((n,el)=>n+el.textContent.split(term).length-1,0),term);
    const questions=await count('#task-message-list .task-user-content'),answers=await count('#task-message-list .task-chat-answer');
    check('两轮真实模拟对话的提问和回复各有 '+(many+1)+' 处匹配，单条消息超过 500 处',questions===many+1&&answers===many+1);
    const writes=[];
    page.on('request',request=>{
      const endpoint=new URL(request.url()).pathname;
      if (request.method()==='POST' && (endpoint==='/api/tasks'||endpoint==='/api/tasks/'+id+'/messages')) writes.push(endpoint);
    });
    const query=at('#task-search-input'),toggle=at('#task-search-toggle'),status=at('#task-search-status');
    const scope=at('#task-search-scope'),position=at('#task-search-position'),go=at('#task-search-go');
    const next=at('#task-search-next'),previous=at('#task-search-previous'),compose=at('#task-search-compose');
    const find=async text=>{
      await query.fill(text);
      await page.waitForFunction(text=>taskSearchState().applied===text,text);
      await settle();
    };
    const jump=async(n,click=false)=>{
      await position.fill(String(n));
      if(click)await go.click();else await position.press('Enter');
      await settle();
    };
    const filter=async role=>{
      await scope.focus();await scope.selectOption(role);await settle();
    };
    const hit=()=>page.evaluate(term=>{
      const h=taskSearchState(),match=h.matches[h.index],range=match?.range;
      const body=range?.startContainer.parentElement?.closest('.task-user-content,.task-chat-answer');
      const selected=document.querySelector('#task-search-scope').value;
      const selector={all:'.task-user-content,.task-chat-answer',assistant:'.task-chat-answer',user:'.task-user-content'}[selected];
      const list=document.querySelector('#task-message-list');
      // Count the text before the actual highlighted Range. A correct status
      // string alone cannot distinguish two adjacent hits in the same message.
      let ordinal=0;
      for(const element of list.querySelectorAll(selector)){
        if(element===body){
          const prefix=range.cloneRange();prefix.selectNodeContents(element);
          prefix.setEnd(range.startContainer,range.startOffset);
          ordinal+=prefix.toString().split(term).length;break;
        }
        ordinal+=element.textContent.split(term).length-1;
      }
      const box=list.getBoundingClientRect(),top=Math.max(box.top,document.querySelector('.topbar').getBoundingClientRect().bottom);
      const rects=range?[...range.getClientRects()].filter(rect=>rect.width>0):[];
      const visible=rects.length>0&&rects.every(rect=>rect.top>=top-1&&rect.bottom<=Math.min(innerHeight,box.bottom)+1&&
        rect.left>=box.left-1&&rect.right<=box.right+1&&
        body.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)));
      const all=CSS.highlights.get('task-search-matches'),current=CSS.highlights.get('task-search-current');
      return {
        total:h.total,ordinal,selected,visible,focus:document.activeElement.id,
        role:body?.matches('.task-user-content')?'user':'assistant',turn:Number(body?.closest('[data-chat-turn]').dataset.chatTurn),
        text:range?.toString(),count:h.matches.length,painted:all?.size,
        marked:current?.size===1&&current.has(range)&&all?.has(range)&&body.classList.contains('task-search-current-message'),
        status:document.querySelector('#task-search-status').innerText,position:document.querySelector('#task-search-position').value
      };
    },term);
    const expectHit=async(name,n,selected='all',focus=null)=>{
      const actual=await hit(),limit=selected==='all'?total:many+1;
      const role=selected==='all'?(n===1||n>2&&n<=many+2?'user':'assistant'):selected;
      const turn=n<=(selected==='all'?2:1)?1:2;
      const ok=actual.total===limit&&actual.ordinal===n&&actual.position===String(n)&&actual.selected===selected&&actual.visible&&
        actual.text===term&&actual.role===role&&actual.turn===turn&&(!focus||actual.focus===focus)&&
        actual.count<=500&&actual.painted===actual.count&&actual.marked&&
        actual.status.includes('第 '+n+' / '+limit+' 处')&&actual.status.includes('第 '+turn+' 轮')&&
        actual.status.includes(role==='user'?'你的要求':'智能体回复');
      if(!ok)console.error(name,actual);
      check(name,ok);
    };
    const draft='未发送的校样批注，保留反向选区。\n请暂时不要运行。';
    await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);await settle();
    await editor.evaluate(el=>el.setSelectionRange(4,9,'backward'));
    await toggle.press('Enter');await find(term);
    const first=await status.innerText();
    check('查找显示完整的 '+total+' 处匹配，不计入未发送的草稿',first.includes('第 1 / '+total+' 处'));
    await expectHit('首处高亮第一轮提问，当前最多绘制 500 处',1,'all','task-search-input');
    await jump(500);
    await expectHit('输入序号并回车，准确定位同一提问中的第 500 处',500);
    await query.press('Enter');await settle();
    await expectHit('按 Enter 越过第 500 处，实际高亮第 501 处',501,'all','task-search-input');
    await capture('search-501');
    await query.press('Shift+Enter');await settle();
    await expectHit('按 Shift+Enter 从第 501 处回到第 500 处',500,'all','task-search-input');
    await jump(total,true);
    await expectHit('使用跳转按钮到达末轮回复的最后一处',total);
    await next.press('Enter');await settle();
    await expectHit('下一处从末尾回到开头',1,'all','task-search-next');
    await previous.press('Space');await settle();
    await expectHit('上一处从开头回到末尾',total,'all','task-search-previous');
    await filter('assistant');
    await expectHit('只看回复时原命中保留，序号调整为回复中的最后一处',answers,'assistant','task-search-scope');
    await page.keyboard.press('Tab');
    check('范围选择后按 Tab 可直接输入匹配序号',await active()==='task-search-position');
    await jump(500);await next.click();await settle();
    await expectHit('回复范围内也能由第 500 处前进到第 501 处',501,'assistant');
    await filter('user');
    await expectHit('改看提问后，之前命中不在范围内，定位第一轮提问',1,'user');
    await jump(questions);
    await expectHit('按绝对序号跳至第二轮提问末尾',questions,'user');
    await filter('all');
    await expectHit('恢复全部范围时仍选中同一处提问，重算全局序号',many+2);
    await next.click();await settle();
    await expectHit('跨越发言人边界，直接进入末轮回复第一处',many+3);
    for(const invalid of ['0','无效',String(total+1)]){
      await jump(invalid);
      const after=await hit();
      check('无效序号「'+invalid+'」说明错误且原位置不变',await position.getAttribute('aria-invalid')==='true'&&
        after.status.includes('1')&&after.status.includes(String(total))&&after.status.includes('整数')&&
        after.ordinal===many+3&&after.visible&&after.marked);
    }
    await position.fill('501');await page.evaluate(()=>render());await settle();
    check('尚未跳转的序号在重绘后保留，实际匹配未提前改变',await position.inputValue()==='501'&&
      await active()==='task-search-position'&&(await hit()).ordinal===many+3);
    await position.press('Enter');await settle();
    check('修正序号后清除输入错误',await position.getAttribute('aria-invalid')!=='true');
    await expectHit('错误后可以直接重试有效序号',501);
    await find('未发送的校样批注');
    check('无结果时清除旧高亮，禁用翻页和跳转',await next.isDisabled()&&await previous.isDisabled()&&await go.isDisabled()&&
      await page.evaluate(()=>!taskSearchState().total&&!taskSearchState().matches.length&&!CSS.highlights.get('task-search-current')?.size));
    await filter('user');await find('离线模拟运行时');
    check('只在回复出现的文字不会被计入提问，空结果仍可更改范围',await position.isDisabled()&&await scope.isEnabled()&&
      await page.evaluate(()=>taskSearchState().total===0));
    await filter('assistant');
    check('从空结果切换到回复后按当前关键词重新计数并启用跳转',await position.isEnabled()&&await go.isEnabled()&&
      await page.evaluate(()=>taskSearchState().total===2&&taskSearchState().matches[taskSearchState().index].role==='assistant'));
    await find(term);await filter('user');await jump(501);
    await page.evaluate(()=>render());await settle();
    await expectHit('整页重绘保留提问筛选、绝对序号和实际命中',501,'user');
    await query.press('Escape');await settle();
    check('Esc 返回查找入口，释放旧高亮并保留草稿',await active()==='task-search-toggle'&&await query.isHidden()&&
      await editor.inputValue()===draft&&await page.evaluate(()=>!taskSearchState().matches.length&&!taskSearchState().groups.length&&
        !CSS.highlights.has('task-search-current')&&!CSS.highlights.has('task-search-matches')));
    await toggle.press('Enter');await settle();
    await expectHit('重开查找时仍是第 501 处提问',501,'user','task-search-input');
    await compose.click();await settle();
    check('返回输入区后草稿、反向选区和编辑焦点完整保留',await active()==='task-chat-input'&&
      await editor.inputValue()===draft&&await editor.evaluate(el=>el.selectionStart===4&&el.selectionEnd===9&&el.selectionDirection==='backward'));
    await page.evaluate(()=>navigate('runs'));
    await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!document.querySelector('#task-message-list'));
    await page.evaluate(([task,q])=>openRunTurn(task,2,'assistant',q),[id,term]);
    await page.waitForFunction(()=>state.routeHash?.endsWith('/turn/2/assistant')&&!state.busy);
    await ready(2);
    await expectHit('由任务列表指定第二轮回复时清除提问筛选，定位第 '+(many+3)+' 处',many+3);
    await capture('search-turn-link');

    const dimensions=()=>page.evaluate(()=>{
      const panel=document.querySelector('#task-search-panel'),list=document.querySelector('#task-message-list');
      const controls=[...panel.querySelectorAll('input,select,button')];
      const top=document.querySelector('.topbar').getBoundingClientRect().bottom;
      const hidden=controls.filter(el=>{
        const rect=el.getBoundingClientRect();
        return rect.top<top-1||rect.bottom>innerHeight+1||rect.width<1||rect.height<1||
          !el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
      }).map(el=>el.id);
      const over=[document.documentElement,panel,list,document.querySelector('.task-thread-main'),
        ...panel.querySelectorAll('button,select,.task-search-controls,.task-search-actions,.task-search-refine,.task-search-jump,#task-search-status')]
        .filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.nodeName);
      return {
        width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme,
        font:parseFloat(getComputedStyle(document.documentElement).fontSize),hidden,over,
        reading:list.clientHeight,panel:panel.clientHeight,count:controls.length,
        controlHeight:Math.min(...controls.map(el=>el.getBoundingClientRect().height))
      };
    });
    for(const [width,height] of [[1024,600],[1024,768],[1440,900]]){
      for(const [theme,scale] of [['light','100%'],['dark','200%'],['light','200%']]){
        await sizes(width,theme,scale,height);
        await jump(1001);
        const result=await dimensions(),label=width+'×'+height+' '+theme+' '+scale;
        geometry.push(result);
        await capture('search-'+width+'-'+height+'-'+theme+'-'+scale.slice(0,-1));
        const ok=result.width===width&&result.height===height&&result.theme===theme&&result.count>=7&&
          result.font===(scale==='200%'?32:16)&&!result.over.length&&!result.hidden.length&&result.reading>=180;
        if(!ok)console.error(label,result);
        check(label+' 查找范围、序号和导航按钮均可见且无横向溢出',ok);
        await expectHit(label+' 末轮正文准确高亮第 1001 处，最多绘制 500 处',1001);
      }
    }

    // Apply text patches and refresh synchronously, as the stream does before
    // MutationObserver delivery. The server keeps its original conversation.
    await sizes(1440,'light','100%',900);
    await jump(1001);
    const reuse=await page.evaluate(term=>{
      const h=taskSearchState(),first=h.matches[h.index].range,window=CSS.highlights.get('task-search-matches');
      const progress=document.querySelector('#chat-turn-1 .task-turn-progress .chat-process-count');
      const previous=progress.textContent;
      progress.textContent=term.repeat(50);
      refreshTaskSearch();
      const untouched=first===h.matches[h.index].range&&window===CSS.highlights.get('task-search-matches');
      progress.textContent=previous;
      moveTaskSearch(1);
      const stepped=h.position===1001&&window===CSS.highlights.get('task-search-matches')&&
        first!==h.matches[h.index].range&&CSS.highlights.get('task-search-current').has(h.matches[h.index].range);
      moveTaskSearch(-1);
      return {untouched,stepped,total:h.total,original:first===h.matches[h.index].range};
    },term);
    check('进度计数变化不改动正文命中或重建高亮',reuse.untouched&&reuse.total===total);
    check('在同一段匹配中前后移动只切换当前高亮，复用已有文字范围',reuse.stepped&&reuse.original);
    const changes=await page.evaluate(term=>{
      const h=taskSearchState(),current=()=>h.matches[h.index].range;
      const anchor=current().startContainer,offset=current().startOffset;
      const earlier=document.querySelector('#chat-turn-1 .task-user-content');
      const sample=()=>{
        refreshTaskSearch();
        const range=current();
        return {
          stable:range.startContainer===anchor&&range.startOffset===offset&&range.toString()===term&&
            CSS.highlights.get('task-search-current')?.has(range)&&h.matches.length<=500,
          total:h.total,position:document.querySelector('#task-search-position').value,
          status:document.querySelector('#task-search-status').innerText
        };
      };
      // Add enough matches to move the anchor outside the old range window,
      // then remove every occurrence in this earlier message.
      earlier.firstChild.appendData(term.repeat(531));
      const added=sample();
      earlier.replaceChildren(document.createTextNode('早先一条消息已改写。'));
      const removed=sample();
      const preview=document.createElement('div');
      preview.dataset.chatPreview='';preview.hidden=true;preview.inert=true;
      const content=document.createElement('div');
      content.className='task-chat-answer';content.textContent=term.repeat(701);
      preview.append(content);
      document.querySelector('#chat-turn-1').append(preview);
      const hidden=sample();
      render();
      return {added,removed,hidden};
    },term);
    const shifted=(data,delta)=>data.stable&&data.total===total+delta&&data.position===String(1001+delta)&&
      data.status.includes('第 '+(1001+delta)+' / '+(total+delta)+' 处');
    check('前文新增 531 处后，原回复同一文字保持高亮，序号从 1001 变为 1532',shifted(changes.added,531));
    check('前文删除全部匹配后，同一正文锚点重新编号为第 1000 处',shifted(changes.removed,-1));
    check('未展示的生成片段不计入总数，不挤占正文高亮',shifted(changes.hidden,-1));
    await settle();
    await expectHit('按服务端原文重绘后重新定位到同一处，序号恢复为 1001',1001);

    // Submit the next query in the same event loop turn as its input event.
    // This exercises the pending debounce regardless of browser machine speed.
    const changeImmediately=async(text,role)=>{
      await position.fill('9');
      await query.evaluate((field,{text,role})=>{
        field.focus();field.value=text;field.dispatchEvent(new Event('input',{bubbles:true}));
        if(role){
          const select=document.querySelector('#task-search-scope');
          select.focus();select.value=role;select.dispatchEvent(new Event('change',{bubbles:true}));
        }else field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      },{text,role});
      await settle();
    };
    await changeImmediately('样本');
    check('刚输入的单个序号不会污染新关键词，立即回车从新结果第一处开始',
      await position.inputValue()==='1'&&await active()==='task-search-input'&&
      await page.evaluate(many=>{
        const h=taskSearchState();
        return !h.timer&&h.applied==='样本'&&h.total===many*2&&h.matches[h.index].range.toString()==='样本';
      },many));
    await changeImmediately(term,'user');
    await expectHit('在查找延时内切换范围，按最新关键词定位并忽略暂未确认的序号',1,'user','task-search-scope');
    await jump(501);
    const missing='逐项检查交付资料';
    check('失效链接的关键词仅在其他轮次存在',await at('#chat-turn-1 .task-chat-answer').evaluate((el,q)=>el.textContent.includes(q),missing)&&
      !await at('#chat-turn-2').evaluate((el,q)=>el.textContent.includes(q),missing));
    await page.evaluate(()=>navigate('runs'));
    await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!document.querySelector('#task-message-list'));
    check('带着有效查找离开对话后释放所有正文引用和高亮',await page.evaluate(()=>
      [...taskSearches.values()].every(h=>!h.groups.length&&!h.matches.length&&!h.indexRoot)&&
      !CSS.highlights.has('task-search-current')&&!CSS.highlights.has('task-search-matches')));
    await page.evaluate(([task,q])=>openRunTurn(task,2,'assistant',q),[id,missing]);
    await page.waitForFunction(()=>state.routeHash?.endsWith('/turn/2/assistant')&&!state.busy);
    await ready(2);
    const toast=at('#toast');
    check('指定回复没有原关键词时，焦点仍在第二轮回复并明确说明未找到',
      await active()==='task-reply-body-2'&&await toast.isVisible()&&
      (await toast.innerText()).includes('第 2 轮')&&(await toast.innerText()).includes('未找到'));
    check('链接失效时不高亮其他轮次，原查找范围已清除',await query.isHidden()&&await scope.inputValue()==='all'&&
      await page.evaluate(()=>!taskSearchState().groups.length&&!taskSearchState().matches.length&&
        !document.querySelector('.task-search-current-message')&&!CSS.highlights.has('task-search-current')));
    await capture('search-missing-turn-text');
    await toggle.press('Enter');await find(term);
    await compose.click();await settle();
    const original=await page.evaluate(async id=>(await api('/api/tasks/'+id)).conversation.turns,id);
    check('重进对话后草稿仍可继续编辑，没有重复发送或创建新任务',await editor.inputValue()===draft&&
      await editor.isEditable()&&await active()==='task-chat-input'&&!writes.length&&original.length===2&&original[1].content===long);
    check('浏览器没有未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){
    const page=browser?.contexts()[0]?.pages()[0];
    if(page){console.error('Evidence: '+output);await page.screenshot({path:path.join(output,'failure.png')});}
    throw error;
  }finally{if(browser)await browser.close();server.kill('SIGTERM');}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

