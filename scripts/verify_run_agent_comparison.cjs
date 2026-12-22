/* Read-only comparison from the task information panel and a later turn's
   full execution record. Both runs are made by the disposable mock service. */
'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('run-agent-comparison',async({page,at,editor,fs,gate,check,settle,sizes,capture,geometry,active,refreshChat})=>{
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const send=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
  const {definition}=await read('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const records=Array.from({length:40},(_,i)=>'第 '+(i+1)+' 组核对原始材料、经手人、预计交付日期和核验结果。');
  const prompt=(source,owner)=>['先核对'+source+'凭证。','','📦 保留 </pre><b data-run-original>待签收</b> 字样。',
    ...records,'','最后由'+owner+'复核。'].join('\n');
  const data={name:'仓库签收助手',description:'核对收货记录',prompt:prompt('纸质','仓库'),
    runtime:'mock',model:'',options:{},skills:[],mcp_servers:[],definition};
  const agent=await send('/api/agents',{...data,revision:0});
  const title='核对本周仓库签收情况和未完成的交接事项。';
  const packet=await send('/api/tasks',{goal:title,agent_id:agent.id,agent_revision:1,request_id:randomUUID(),clear_draft:false});
  const root=packet.run.run_id,task='/api/tasks/'+root,profile='/api/agents/'+agent.id;
  const ready=async n=>{
    await page.waitForFunction(({root,n})=>{
      const c=state.detail?.conversation;
      return !state.busy&&c?.id===root&&c.turns.length===n&&c.turns[n-1].status==='SUCCEEDED'&&
        c.turns[n-1].reply&&!c.active&&!taskMessagePending();
    },{root,n},{timeout:30000});
    await settle();
  };
  await sizes(1440,'light','100%',900);
  await page.evaluate(root=>navigate('runs',root),root);await ready(1);
  await fs.writeFile(gate,'open');
  const question='请逐项列出待复核的交付资料。\n'+records.join('\n');
  await editor.fill(question);await at('#task-chat-form button[type=submit]').click();await ready(2);
  const detail=await read(task),second=detail.conversation.turns[1].run_id;
  const executes=[detail.run,detail.conversation.current.run];
  check('首轮与真实追问分别完成，两个执行快照都保留 v1 与完整指令',
    root!==second&&executes.every((run,i)=>run.run_id===[root,second][i]&&
      run.snapshot.agent_profile.id===agent.id&&run.snapshot.agent_profile.revision===1&&
      run.snapshot.agent_profile.prompt===data.prompt));
  const domain=await send('/api/agent-domains',{name:'物流交付',description:'核对物流交接资料。',work_method:'按单据逐项复核。'});
  const current=await send(profile,{...data,name:'交付复核助手',revision:1,prompt:prompt('电子','项目组'),
    processing_domain_id:domain.id,processing_domain_revision:domain.revision});
  await refreshChat();await ready(2);
  check('目录中的同一智能体已改名、调整工作指令并关联处理领域',
    current.id===agent.id&&current.revision===2&&current.name!==agent.name&&current.prompt!==agent.prompt&&
    current.processing_domain?.id===domain.id);

  const draft='尚未发送的追问 📋\n保留原凭证和经手人姓名。';
  await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);await settle();
  const draftState=()=>page.evaluate(()=>{
    const {text,base,sharedSaved}=readChatDraft();
    return {text,base,sharedSaved,input:document.getElementById('task-chat-input').value};
  });
  const pending=await draftState(),writes=[],reads=[];
  page.on('request',request=>{
    const url=new URL(request.url()).pathname;
    if(request.method()==='POST')writes.push(url);
    if(url.endsWith('/agent-comparison'))reads.push(url);
  });
  const list=at('#task-message-list'),toggle=at('#task-properties-toggle');
  const entry=at('#task-thread-properties #task-agent-comparison');
  const inspector=at('#task-chat-run-dialog'),body=at('#run-inspector-body');
  const inspect=at('#chat-turn-2 .chat-answer-actions [data-chat-inspect-run]');
  const nested=inspector.locator('#run-inspector-agent-comparison');
  const dialog=at('#instruction-history-dialog'),config=at('#instruction-config');
  const left=at('#instruction-before-text'),right=at('#instruction-after-text');
  const next=at('#instruction-next'),previous=at('#instruction-previous'),position=at('#instruction-position');
  const scroll=el=>el.evaluate(node=>node.scrollTop);
  const intact=async top=>Math.abs(await scroll(list)-top)<=2&&same(await draftState(),pending)&&
    pending.input===draft&&pending.text===draft&&pending.sharedSaved&&!writes.length;
  const pathFor=run=>'/api/runs/'+run+'/agent-comparison';
  const subset=({id,name,revision,prompt,runtime,model,processing_domain,definition})=>({
    id,name,revision,prompt,runtime,model,domain_pack_ref:definition.domain_pack_ref,
    processing_domain:processing_domain?{id:processing_domain.id,name:processing_domain.name,revision:processing_domain.revision}:null
  });
  const compare=async(trigger,number)=>{
    const run=executes[number-1],url=pathFor(run.run_id);
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===url&&r.request().method()==='GET'),
      trigger.press('Enter')
    ]);
    const data=await response.json();
    check('第 '+number+' 轮按实际执行编号读取对应快照和同一智能体当前配置',
      response.ok()&&data.run_id===run.run_id&&data.task_id===root&&data.number===number&&data.title===title&&
      same(data.agent,subset(run.snapshot.agent_profile))&&same(data.current,{...subset(current),archived:false}));
    await dialog.waitFor();await right.waitFor();
    await page.waitForFunction(()=>document.getElementById('instruction-after-text')?.textContent);await settle();
    const text=await config.innerText();
    check('第 '+number+' 轮两栏原文、名称、版本、模型与领域可核对，HTML 仅作文本显示',
      [agent.name,current.name,'v1','v2','模拟运行','内置规划器',domain.name].every(part=>text.includes(part))&&
      await left.textContent()===agent.prompt&&await right.textContent()===current.prompt&&
      !await dialog.locator('[data-run-original]').count()&&await at('#instruction-use').isHidden()&&!writes.length);
  };
  const layout=async(label,theme,scale)=>{
    const row=await dialog.evaluate(root=>{
      const measure=key=>{
        const node=document.getElementById('instruction-'+key),r=node.getBoundingClientRect();
        return {width:r.width,height:r.height,overflow:node.scrollWidth-node.clientWidth,
          visible:r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&
            node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
      };
      return {width:innerWidth,height:innerHeight,overflow:root.scrollWidth-root.clientWidth,
        config:measure('config'),fields:['before-text','after-text'].map(measure),
        controls:['close','next','previous'].map(measure)};
    });
    geometry.push({label,theme,scale,...row});
    await capture('run-agent-'+label);
    check(row.width+'×'+row.height+' '+theme+' '+scale+' 可阅读两栏指令并操作差异与关闭按钮',
      row.overflow<=1&&row.config.overflow<=1&&row.controls.every(b=>b.visible)&&
      row.fields.every(b=>b.visible&&b.height>=32&&b.width>100&&b.overflow<=1));
  };

  if(!await entry.isVisible())await toggle.press('Enter');
  await entry.waitFor();await entry.focus();
  await list.evaluate(el=>{el.scrollTop=Math.round((el.scrollHeight-el.clientHeight)*.4);});await settle();
  const reading=await scroll(list);
  check('任务信息入口可由键盘操作，背景停留在对话中段',reading>0&&await active()==='task-agent-comparison');
  await compare(entry,1);await layout('task-light','light','100%');
  const initial=await position.innerText();
  await next.press('Enter');await settle();
  check('下一处同步滚动到两栏末尾的第二处差异，焦点仍在操作按钮',
    await active()==='instruction-next'&&await position.innerText()!==initial&&await scroll(left)>0&&await scroll(right)>0&&
    await left.locator('mark.active').textContent()==='仓库'&&await right.locator('mark.active').textContent()==='项目组');
  await capture('run-agent-difference');
  await previous.press('Enter');await settle();
  check('上一处返回首个差异，核对不修改草稿或背景阅读位置',
    await active()==='instruction-previous'&&await position.innerText()===initial&&await intact(reading));
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
  check('Esc 返回首轮任务信息原按钮，保持草稿和对话位置',await active()==='task-agent-comparison'&&await intact(reading));

  if(await toggle.getAttribute('aria-expanded')==='true')await toggle.click();
  await sizes(1024,'dark','200%',600);
  await inspect.scrollIntoViewIfNeeded();await inspect.focus();await settle();
  const behind=await scroll(list);
  await inspect.press('Enter');await inspector.waitFor();
  await page.waitForFunction(()=>runInspector?.detail&&!runInspector.loading);await nested.waitFor();
  await nested.scrollIntoViewIfNeeded();await nested.focus();await settle();
  const inspectorTop=await scroll(body);
  check('第二轮完整记录提供独立对照入口，仍停留在原对话',
    await active()==='run-inspector-agent-comparison'&&await page.evaluate(id=>runInspector.detail.run.run_id===id,second));
  await compare(nested,2);await layout('inspector-dark','dark','200%');
  const expand=at('#instruction-expand-config');
  if(await config.evaluate(el=>el.scrollHeight>el.clientHeight+1)){
    await expand.press('Enter');await settle();
    check('短窗口可单独展开执行与目录配置，仍为只读',await active()==='instruction-config'&&
      await left.isHidden()&&await at('#instruction-use').isHidden()&&(await config.innerText()).includes(domain.name));
    await capture('run-agent-config');
    await expand.press('Enter');await settle();
  }else check('短窗口已完整显示执行与目录配置',await config.isVisible()&&
    await config.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1));
  await at('#instruction-close').press('Enter');await dialog.waitFor({state:'hidden'});await settle();
  check('关闭第二轮对照只返回原完整记录，保留入口焦点与其滚动位置',
    await inspector.isVisible()&&await active()==='run-inspector-agent-comparison'&&
    Math.abs(await scroll(body)-inspectorTop)<=2&&await intact(behind));
  await page.keyboard.press('Escape');await inspector.waitFor({state:'hidden'});await settle();
  check('再按 Esc 回到第二轮完整记录入口，草稿、阅读位置和共享版本不变',
    await inspect.evaluate(el=>el===document.activeElement)&&await intact(behind));
  const after=await read(task);
  check('两次核对各自只读对应运行，不发送消息、不写配置、不更改原始快照',
    same(reads,[pathFor(root),pathFor(second)])&&!writes.length&&same(await read(profile),current)&&
    same(after.conversation.turns,detail.conversation.turns)&&same(after.run.snapshot,detail.run.snapshot)&&
    same(after.conversation.current.run.snapshot,detail.conversation.current.run.snapshot));
}).catch(error=>{console.error(error);process.exitCode=1;});
