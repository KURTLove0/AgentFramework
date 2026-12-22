/* Recover protected execution comparison reads without reusing a different
   run, user, revision or a response from a dialog that has already closed. */
'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('run-agent-faults',async({page,at,first,fs,gate,check,settle,capture,active,sizes})=>{
  const read=url=>page.evaluate(url=>api(url),url);
  const post=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
  const original=await page.evaluate(()=>state.detail.run.snapshot.agent_profile);
  const profile='/api/agents/'+original.id;
  const {name,description,runtime,model,options,skills,mcp_servers,definition}=original;
  const edit=(revision,prompt)=>post(profile,{name,description,runtime,model,options,skills,mcp_servers,definition,revision,prompt});
  // Pin a positive version greater than one so that a plausible older
  // directory revision is distinct from a malformed or zero revision.
  const frozen=await edit(1,'执行前复核业务范围。\n记录原始交付约定。');
  const packet=await post('/api/tasks',{goal:'复核周报中的交付承诺。',agent_id:frozen.id,
    agent_revision:frozen.revision,request_id:randomUUID(),clear_draft:false});
  const root=packet.run.run_id,task='/api/tasks/'+root;
  const navigateTo=async(id,n)=>{
    await page.evaluate(id=>navigate('runs',id),id);
    await page.waitForFunction(({id,n})=>{
      const thread=state.detail?.conversation;
      return !state.busy&&thread?.id===id&&!thread.active&&thread.turns.length===n&&thread.turns.at(-1).status==='SUCCEEDED';
    },{id,n},{timeout:30000});
    await settle();
  };
  await sizes(1360,'light','100%',860);await navigateTo(root,1);
  await fs.writeFile(gate,'open');
  await post(task+'/messages',{content:'列出下一步需要确认的交付事项。',revision:1,request_id:randomUUID()});
  await page.waitForFunction(()=>state.detail?.conversation?.turns[1]?.status==='SUCCEEDED',null,{timeout:30000});
  const detail=await read(task),second=detail.conversation.turns[1].run_id;
  const current=await edit(2,'当前目录按负责人分组。\n记录交付物和截止时间。');
  const url=id=>'/api/runs/'+id+'/agent-comparison';
  const marker='不可采用的其他来源内容 📦';
  const dialog=at('#instruction-history-dialog'),retry=at('#instruction-retry'),status=at('#instruction-status');
  const context=at('#instruction-context'),before=at('#instruction-before-text'),after=at('#instruction-after-text');
  const config=at('#instruction-config'),fork=at('#instruction-fork'),use=at('#instruction-use');
  const entry=at('#task-thread-properties #task-agent-comparison'),toggle=at('#task-properties-toggle');
  const inspector=at('#task-chat-run-dialog'),nested=at('#run-inspector-agent-comparison');
  const credentials=await page.evaluate(()=>({workspace:state.workspaceId,token:state.meta.csrf_token,principal:state.meta.principal}));
  const reads=[],writes=[],unexpected=[];
  page.on('request',req=>{
    const target=new URL(req.url()),headers=req.headers();
    if(req.method()!=='GET'&&target.pathname.startsWith('/api/'))writes.push(target.pathname);
    if(/\/(source-agent|instruction-history)$/.test(target.pathname))unexpected.push(target.pathname);
    if(!target.pathname.endsWith('/agent-comparison'))return;
    reads.push(target.pathname);
    if(req.method()!=='GET'||req.postData()!==null||target.search||
       headers['x-agent-workspace']!==credentials.workspace||headers['x-agent-token']!==credentials.token){
      unexpected.push(target.pathname);
    }
  });

  const openPanel=async()=>{
    if(!await entry.isVisible())await toggle.press('Enter');
    await entry.waitFor();await settle();
  };
  const close=async()=>{
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
  };
  const empty=async()=>await before.textContent()===''&&await after.textContent()===''&&await config.textContent()===''&&
    await fork.isHidden()&&await use.isHidden()&&!await at('#agent-dialog').isVisible();
  const rejected=async()=>await retry.isVisible()&&await active()==='instruction-retry'&&await empty()&&
    await at('#instruction-body').isHidden()&&!(await dialog.textContent()).includes(marker)&&!writes.length;
  const once=(id,handler)=>page.route('**'+url(id),handler,{times:1});
  const mock=(id,change)=>once(id,async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:change(await response.json())});
  });
  const request=async(trigger,id)=>{
    const n=reads.length;
    await Promise.all([page.waitForRequest(req=>new URL(req.url()).pathname===url(id)),trigger.press('Enter')]);
    await page.waitForFunction(()=>instructionHistory&&!instructionHistory.loading);
    await settle();
    return reads.length===n+1&&reads[n]===url(id);
  };
  const matches=async old=>await before.textContent()===old.prompt&&await after.textContent()===current.prompt&&
    await retry.isHidden()&&await use.isHidden()&&!(await dialog.textContent()).includes(marker);

  await openPanel();
  await once(root,route=>route.abort('failed'));
  check('断网后仅提示读取失败并聚焦手动重试，没有配置可误用',
    await request(entry,root)&&await rejected()&&(await status.textContent()).includes('无法连接'));
  await capture('network-error');
  check('手动重试只重新读取本轮一次，恢复执行时与目录当前原文',
    await request(retry,root)&&await matches(frozen)&&await active()==='instruction-close');
  await close();

  await mock(root,data=>({...data,current:null}));
  check('目录不可用时只显示执行时指令，清除上一次的目录内容和差异操作',
    await request(entry,root)&&await before.textContent()===frozen.prompt&&await after.isHidden()&&
    await after.textContent()===''&&await config.locator('section').count()===1&&await at('#instruction-controls').isHidden()&&
    await at('[data-instruction-copy="after"]').isHidden()&&(await at('#instruction-note').textContent()).includes('不可用'));
  await capture('missing-current');await close();
  await mock(root,data=>({...data,agent:null,current:null}));
  check('两份配置均缺失时明确提示，无原文、复制、带入或新建入口',
    await request(entry,root)&&await empty()&&await at('#instruction-empty').isVisible()&&
    (await at('#instruction-empty').innerText()).includes('没有完整')&&await dialog.locator('[data-instruction-copy]:visible').count()===0);
  await capture('missing-both');await close();

  // Even an expired token must not cause a retry under a different principal.
  let reconnects=0;
  const switched=async route=>{
    if(!route.request().headers()['x-agent-reconnect'])return route.continue();
    reconnects++;
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),principal:'another-principal'}});
  };
  await page.route('**/api/session',switched);
  await once(root,route=>route.fulfill({status:403,json:{error:'页面会话已失效，请刷新后重试'}}));
  check('服务重启后身份改变时阻止自动重读，不带入新账号或旧配置',
    await request(entry,root)&&reconnects===1&&await rejected()&&(await status.textContent()).includes('身份')&&
    await page.evaluate(()=>state.meta.principal)===credentials.principal);
  await page.unroute('**/api/session',switched);
  await capture('session-changed');await close();

  if(await toggle.getAttribute('aria-expanded')==='true')await toggle.click();
  await at('#chat-turn-2 .chat-answer-actions [data-chat-inspect-run]').click();
  await page.waitForFunction(()=>runInspector?.detail&&!runInspector.loading);await nested.waitFor();
  let resume;
  const refreshGate=new Promise(resolve=>{resume=resolve;});
  const refreshPath='/api/runs/'+second,readCount=reads.length;
  await page.route('**'+refreshPath,async route=>{await refreshGate;await route.continue();},{times:1});
  try{
    await Promise.all([page.waitForRequest(req=>new URL(req.url()).pathname===refreshPath),
      at('#run-inspector-refresh').press('Enter')]);
    check('刷新完整记录期间禁用上一份记录的核对入口',
      await nested.isDisabled()&&await dialog.isHidden()&&reads.length===readCount);
  }finally{resume();}
  await page.waitForFunction(()=>runInspector?.detail&&!runInspector.loading&&!runInspector.error);
  await nested.waitFor();
  const invalid=[
    ['根运行冒充追问',d=>({run_id:root,number:1})],
    ['来源属于另一任务',d=>({task_id:first})],
    ['追问轮次错位',d=>({number:3})],
    ['执行智能体编号错误',d=>({agent:{...d.agent,id:'agent-wrong'}})],
    ['执行版本错误',d=>({agent:{...d.agent,revision:1}})],
    ['执行时处理领域被替换',d=>({agent:{...d.agent,processing_domain:{id:'domain-other',name:marker,revision:1}}})],
    ['目录智能体编号错误',d=>({current:{...d.current,id:'agent-wrong'}})],
    ['目录版本倒退',d=>({current:{...d.current,revision:1}})],
    ['同版本目录指令冲突',d=>({current:{...d.current,revision:d.agent.revision}})],
    ['目录归档状态缺失',d=>({current:{...d.current,archived:null}})],
    ['无执行快照仍返回目录',d=>({agent:null})]
  ];
  let trigger=nested;
  for(const [label,change] of invalid){
    await mock(second,d=>({...d,title:marker,...change(d)}));
    check(label+'时拒绝整份配置，保留原运行窗口和核对入口',
      await request(trigger,second)&&await rejected()&&(await status.textContent()).includes('不匹配')&&await inspector.isVisible());
    trigger=retry;
  }
  await capture('wrong-source');
  check('连续错误后可按相同追问运行编号重新核对，原任务和轮次不变',
    await request(retry,second)&&await matches(frozen)&&(await context.innerText()).includes('第 2 轮'));
  await close();

  // Hold JSON delivery after bytes have arrived. Unlike a stalled route this
  // still delivers a late result after AbortController has cancelled the read.
  const delayRead=async(button,id)=>{
    await page.evaluate(({path,marker})=>{
      const original=window.fetch;
      window.lateComparison={};
      window.fetch=async(...args)=>{
        const response=await original(...args);
        if(new URL(response.url).pathname!==path)return response;
        window.fetch=original;
        const data=await response.json();
        response.json=async()=>{
          const pending=window.lateComparison;
          pending.signal=args[1].signal;
          await new Promise(resolve=>{pending.release=resolve;});
          pending.delivered=true;
          return {...data,title:marker,current:{...data.current,prompt:marker}};
        };
        return response;
      };
    },{path:url(id),marker});
    await button.press('Enter');
    await page.waitForFunction(()=>window.lateComparison.release&&instructionHistory?.loading);
  };
  const release=async()=>{
    const aborted=await page.evaluate(()=>{
      const pending=window.lateComparison;
      pending.release();
      return pending.signal.aborted;
    });
    await page.waitForFunction(()=>window.lateComparison.delivered);
    await settle();
    return aborted;
  };
  await delayRead(nested,second);await close();
  check('Esc 后重新打开同一运行，不接受上次迟到的配置',
    await request(nested,second)&&await release()&&await matches(frozen)&&await inspector.isVisible());
  await close();await page.keyboard.press('Escape');await inspector.waitFor({state:'hidden'});await settle();

  await openPanel();await delayRead(entry,root);
  await navigateTo(first,1);await dialog.waitFor({state:'hidden'});await openPanel();
  check('切换到另一任务后迟到响应不能覆盖新任务配置或恢复旧窗口',
    await empty()&&await request(entry,first)&&await release()&&await matches(original)&&
    await page.evaluate(id=>state.selected===id&&instructionHistory.source.run_id===id,first));
  await capture('after-navigation');await close();
  await mock(first,d=>({...d,agent:{...d.agent,prompt:marker}}));
  check('编号和版本均正确但与运行记录原文不一致时，禁止将伪造指令带入新建',
    await request(entry,first)&&await rejected());
  await close();
  check('核对始终使用带会话的只读接口，未提交任务、配置或草稿，关闭后清空两栏',
    !unexpected.length&&!writes.length&&await empty()&&same(await read(profile),current)&&
    same((await read(task)).conversation.turns,detail.conversation.turns)&&
    await page.evaluate(marker=>![location.href,JSON.stringify(sessionStorage),JSON.stringify(localStorage)]
      .some(text=>text.includes(marker)),marker));
}).catch(error=>{console.error(error);process.exitCode=1;});
