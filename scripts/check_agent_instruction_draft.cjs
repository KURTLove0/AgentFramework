/* Verify cancellation and tab-local recovery after reusing an instruction.
   Arguments are a candidate wheel and a local offline wheelhouse. */
'use strict';
const path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

verifyRestore('instruction-draft',async({page,at,check,output})=>{
  const read=url=>page.evaluate(url=>api(url),url);
  const write=(url,data)=>page.evaluate(({url,data})=>api(url,data),{url,data});
  const {definition}=await read('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const base={name:'项目周报助手',description:'从例会纪要中整理进展、风险和下周安排。',
    runtime:'mock',model:'',options:{},skills:[],mcp_servers:[],definition};
  const first='根据本周例会纪要，整理一份可以发给项目组的周报。';
  const earlier=[first,'','一、本周进展','按项目列出已完成事项，附上相关记录的日期。','',
    '二、风险与依赖','注明影响范围。没有明确结论时写「待确认」。','',
    '三、下周计划','列出负责人和预计交付日，缺失的信息留空。'].join('\n');
  const latest=earlier.replace('按项目','按优先级').replace('注明影响范围','注明影响范围及应对措施').replace('留空','标为「待补充」');
  const prompts=[first,earlier,earlier.replace('相关记录','原始记录'),latest];
  let url='/api/agents',saved;
  for(const [revision,prompt] of prompts.entries()){
    saved=await write(url,{...base,prompt,revision});
    url='/api/agents/'+saved.id;
  }
  const writes=[];
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  const shot=file=>page.screenshot({path:path.join(output,file+'.png')});
  const field=at('#agent-prompt'),entry=at('#agent-instruction-history');
  const editor=async()=>{
    await field.waitFor();
    await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);
  };
  const unchanged=async()=>{
    const current=await read(url);
    return current.prompt===latest&&current.revision===4&&!writes.length;
  };
  const reuse=async theme=>{
    await at('#appearance-select').selectOption(theme,{force:true});
    await entry.press('Enter');
    await at('[data-instruction-revision="3"]').waitFor();
    await page.keyboard.press('ArrowDown');
    await at('[data-instruction-revision="2"][aria-selected="true"]').waitFor();
    await at('#instruction-next').press('Enter');
    await shot('weekly-'+theme);
    await at('#instruction-use').press('Enter');await editor();
  };
  await page.evaluate(id=>navigate('agents',id),saved.id);
  await at('#agent-detail-tab-instructions').click();await entry.waitFor();
  await reuse('light');
  check('用键盘从 v4 选取 v2，只将旧指令带入编辑器',await field.inputValue()===earlier&&await unchanged());
  await shot('weekly-edit');
  await page.keyboard.press('Escape');await at('#confirm-submit').waitFor();
  check('取消未保存的指令需要先确认',await field.inputValue()===earlier&&await unchanged());
  await page.keyboard.press('Escape');await page.waitForFunction(()=>document.activeElement.id==='agent-prompt');
  check('返回编辑器保留原文和键盘焦点',await field.inputValue()===earlier&&await unchanged());
  await page.keyboard.press('Escape');await at('#confirm-submit').click();
  await page.waitForFunction(()=>document.activeElement.id==='agent-instruction-history');
  check('明确放弃后回到历史入口，清理当前标签页的副本',
    await page.evaluate(()=>!readAgentDraft())&&await unchanged());
  await reuse('dark');
  const draft=earlier+'\n\n只列出有会议记录支持的事项。';
  await field.fill(draft);await at('#agent-keep-draft').click();
  await at('#agent-draft-resume').waitFor();
  check('保留草稿不会改动服务端的配置',await unchanged());
  await page.reload();await at('#agent-draft-resume').click();await editor();
  check('刷新后继续编辑，取回旧指令和后续输入，仍以 v4 为基准',
    await field.inputValue()===draft&&await at('#agent-form').getAttribute('data-revision')==='4'&&await unchanged());
  await shot('weekly-resumed');
  const history=await read(url+'/instruction-history');
  check('草稿没有增加历史记录，也没有发出配置或任务提交',
    history.items.map(row=>row.revision).join(',')==='3,2,1'&&await unchanged());
  return {writes,current:history.current.revision,history:history.items.map(row=>row.revision)};
},...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
