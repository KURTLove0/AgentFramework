/* Candidate wheel, offline wheelhouse and previous wheel. Pass --without-history
   when the previous wheel predates the instruction history feature. */
'use strict';
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const {verifyRestore}=require('./installed_restore_fixture.cjs');
const withoutHistory=process.argv[5]==='--without-history';

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
  const states=[],writes=[];
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const send=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
  const leave=async()=>{await page.goto('about:blank');await stop();};
  const transition=async install=>{await leave();install();await start(data);await ready();};
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  const {definition}=await read('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const body={name:'原始交付助手',description:'交付事项复核',runtime:'mock',model:'',options:{},
    prompt:'核对纸质凭证。\n逐条标记 <待签收> 📦。',skills:[],mcp_servers:[],definition};
  const first=await send('/api/agents',{...body,revision:0});
  const profile='/api/agents/'+first.id,goal='整理试运行项目的交付清单。';
  const packet=await send('/api/tasks',{goal,agent_id:first.id,agent_revision:1,request_id:randomUUID(),clear_draft:false});
  const root=packet.run.run_id,task='/api/tasks/'+root;
  await waitForFinishedTasks(page,[root]);
  const {conversation}=await read(task);
  await send(task+'/messages',{content:'逐项列出待签收凭据及复核人。',revision:conversation.revision,request_id:randomUUID()});
  await waitForFinishedTasks(page,[root]);
  const original=await read(task),turns=original.conversation.turns,second=turns[1]?.run_id;
  const agentOf=run=>run.snapshot.agent_profile;
  const frozen=agentOf(original.run),follow=original.conversation.current.run;
  check('旧版真实执行首轮与追问，两份快照均使用原智能体 v1',
    turns.length===2&&turns.every(t=>t.status==='SUCCEEDED')&&turns[0].run_id===root&&second&&second!==root&&
    follow.run_id===second&&first.model==='builtin'&&
    [frozen,agentOf(follow)].every(a=>a.id===first.id&&a.revision===1&&a.prompt===body.prompt&&a.model===first.model));
  const v2=await send(profile,{...body,revision:1,name:'线上交付助手',prompt:'核对线上凭证。\n列出资料来源。'});
  check('升级前智能体另存 v2，原有执行记录不依赖当前指令',v2.revision===2&&v2.prompt!==frozen.prompt);
  const projection={id:first.id,name:body.name,revision:1,prompt:body.prompt,runtime:'mock',model:frozen.model,
    processing_domain:null,domain_pack_ref:frozen.definition.domain_pack_ref};
  const comparisonPath=run=>'/api/runs/'+run+'/agent-comparison';
  const verify=async(label,current)=>{
    const count=writes.length,latest=await read(profile);
    const history=await read(profile+'/instruction-history?revision=1');
    if(withoutHistory)check(label+'后目录没有留存 v1，仍能从运行记录核对',
      history.target===null&&!history.items.length&&history.current.revision===current.revision);
    const sources=await Promise.all([root,second].map(run=>read('/api/runs/'+run+'/source-agent')));
    const comparisons=await Promise.all([root,second].map(run=>read(comparisonPath(run))));
    states.push({label,current:{name:latest.name,revision:latest.revision},sources,comparisons,
      directory_revisions:history.items.map(r=>r.revision),directory_match:history.target?.revision??null});
    check(label+'后原任务与第二轮来源各自保留真实运行编号、轮次和完整 v1 配置',
      latest.revision===current.revision&&latest.name===current.name&&latest.prompt===current.prompt&&
      sources.every((s,i)=>same(s,{run_id:[root,second][i],task_id:root,number:i+1,title:goal,agent:projection})));
    const expected={id:first.id,name:current.name,revision:current.revision,prompt:current.prompt,
      runtime:current.runtime,model:current.model,domain_pack_ref:current.definition.domain_pack_ref,
      processing_domain:null,archived:false};
    check(label+'后两轮执行配置各自保留 v1，并准确对照同一智能体的当前 v'+current.revision,
      comparisons.every((item,i)=>same(item,{...sources[i],current:expected})));
    const unchanged=await read(task);
    check(label+'后读取执行配置不写入或改变目录、历史与任务快照',
      count===writes.length&&same(await read(profile),latest)&&same(await read(profile+'/instruction-history?revision=1'),history)&&
      same(agentOf(unchanged.run),frozen)&&same(agentOf(unchanged.conversation.current.run),agentOf(follow))&&
      same(unchanged.conversation.turns.map(t=>t.run_id),[root,second]));
  };
  const compare=async(current,name)=>{
    await page.evaluate(id=>navigate('runs',id),root);
    await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,root);
    const reuse=at('#task-thread-properties [data-action="copy-run"]');
    if(!await reuse.isVisible())await at('.task-properties-toggle').click();
    const entry=at('#task-thread-properties #task-agent-comparison'),count=writes.length;
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===comparisonPath(root)&&r.request().method()==='GET'),
      entry.press('Enter')
    ]);
    await page.waitForFunction(()=>document.getElementById('instruction-after-text')?.textContent);
    const execution=await at('#instruction-config').innerText();
    await page.screenshot({path:path.join(output,name+'-execution.png')});
    check('任务信息只读核对首轮 v1 和目录 v'+current.revision+'，不误用第二轮运行编号',
      response.ok()&&same(await response.json(),states.at(-1).comparisons[0])&&
      [first.name,current.name,'v1','v'+current.revision].every(text=>execution.includes(text))&&
      await at('#instruction-before-text').textContent()===first.prompt&&
      await at('#instruction-after-text').textContent()===current.prompt&&await at('#instruction-use').isHidden());
    await at('#instruction-close').click();await at('#instruction-history-dialog').waitFor({state:'hidden'});
    check('从目录 v'+current.revision+' 的执行对照返回原入口，未保存或启动任务',
      count===writes.length&&await entry.evaluate(el=>document.activeElement===el));
    await reuse.click();await at('#task-goal').waitFor();
    await at('#task-source-summary').press('Enter');await at('#task-source-compare').press('Enter');
    await page.waitForFunction(()=>document.getElementById('instruction-after-text')?.textContent);
    const config=await at('#instruction-config').innerText();
    await page.screenshot({path:path.join(output,name+'.png')});
    check('从旧任务新建时只读对照原始 v1 与本次选定 v'+current.revision,
      await at('#task-goal').inputValue()===goal&&await at('#task-agent').inputValue()===first.id&&
      [first.name,current.name,'v1','v'+current.revision].every(text=>config.includes(text))&&
      await at('#instruction-before-text').textContent()===first.prompt&&
      await at('#instruction-after-text').textContent()===current.prompt&&await at('#instruction-use').isHidden());
    await at('#instruction-close').click();await page.keyboard.press('Escape');
    await at('#create-dialog').waitFor({state:'hidden'});
  };
  await transition(upgrade);
  await verify('首次升级',v2);await compare(v2,'upgraded-v2');
  await transition(rollback);
  const v3=await send(profile,{...body,revision:2,name:'回退后改名的助手',prompt:'仅按项目组汇总最新进展。'});
  check('回退旧版可继续编辑原智能体并改名到 v3',v3.id===first.id&&v3.revision===3&&v3.name!==v2.name);
  await transition(upgrade);await verify('再次升级',v3);
  await leave();
  const backup=cli('--data-dir',data,'backup',archive),verified=cli('verify-backup',archive);
  const restored=cli('restore-backup',archive,copy);
  check('两轮任务与智能体通过离线备份核验并还原到独立目录',backup.valid&&verified.valid&&restored.valid);
  const hashes=await originalHashes();
  await start(copy);await ready();
  await verify('备份还原',v3);await compare(v3,'restored-v3');
  const after=await read(task);
  check('两轮快照与原任务一致，全部对照没有额外写入且源数据库未变化',
    same(agentOf(after.run),frozen)&&same(agentOf(after.conversation.current.run),agentOf(follow))&&
    same(after.conversation.turns.map(t=>t.run_id),[root,second])&&
    same(writes,['/api/agents','/api/tasks',task+'/messages',profile,profile])&&same(hashes,await originalHashes()));
  return {root,second,states,writes,unchanged_files:hashes};
}

verifyRestore('task-source',exercise,...process.argv.slice(2,5)).catch(error=>{console.error(error);process.exitCode=1;});
