/* Test two distinct agents with the same public name and revision against an
   isolated candidate wheel. Arguments: local wheel and offline wheelhouse. */
'use strict';
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

verifyRestore('source-identity',async({page,at,check,output})=>{
  const read=url=>page.evaluate(url=>api(url),url);
  const send=(url,data)=>page.evaluate(({url,data})=>api(url,data),{url,data});
  const {definition}=await read('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const prompt=['把项目例会记录整理成一份交接清单。','','一、交付进度','按负责人分组，每项标注预计完成时间。',
    '','二、风险与依赖','给出涉及的团队和最迟确认时间。','','三、未决事项','保留尚未确认的问题，不推测结论。'].join('\n');
  const base={name:'交付复核助手',description:'按负责人整理交接清单。',runtime:'mock',model:'',options:{},
    prompt,skills:[],mcp_servers:[],revision:0,definition};
  const original=await send('/api/agents',base),copy=await send('/api/agents',base);
  const domain=await send('/api/agent-domains',{name:'项目验收',description:'项目验收和进度核对。',
    work_method:'每条结论附上交接记录中的依据。'});
  const revised=await send('/api/agents',{...base,name:'项目验收助手',processing_domain_id:domain.id,
    processing_domain_revision:domain.revision,prompt:prompt.replace('按负责人','按项目').replace('最迟确认时间','下一步行动和截止日期')});
  const goal='根据周例会记录复核本月交付安排。';
  const task=await send('/api/tasks',{agent_id:original.id,agent_revision:1,goal,request_id:randomUUID(),clear_draft:false});
  const id=task.run.run_id;
  await waitForFinishedTasks(page,[id]);
  await at('#workbench-new-task').click();await at('#task-goal').waitFor();
  check('无来源的新任务不显示核对入口',await at('#task-source-compare').isHidden()&&await at('#task-source-note').isHidden());
  await page.keyboard.press('Escape');await at('#create-dialog').waitFor({state:'hidden'});
  await page.evaluate(id=>navigate('runs',id),id);
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,id);
  const reuse=at('#task-thread-properties [data-action="copy-run"]');
  if(!await reuse.isVisible())await at('.task-properties-toggle').click();
  await reuse.click();await at('#task-goal').waitFor();
  const compare=at('#task-source-compare'),config=at('#instruction-config'),status=at('#instruction-note');
  const writes=[];
  page.on('request',req=>{if(req.method()==='POST')writes.push(new URL(req.url()).pathname);});
  const inspect=async(selected,theme,filename)=>{
    await at('#appearance-select').selectOption(theme,{force:true});
    if(await at('#task-agent').inputValue()!==selected.id){
      await at('#task-agent').selectOption(selected.id);
      await page.waitForFunction(()=>taskJourney.ownsDraft&&!taskJourney.draftSaving&&!taskJourney.draftDirty&&!taskHasChanges());
    }
    const count=writes.length;
    await compare.press('Enter');await config.waitFor();await at('#instruction-before-text').waitFor();
    check(filename+' 按编号核对原执行者与本次选择，读取期间没有写入',
      await at('#task-agent').inputValue()===selected.id&&await at('#instruction-before-text').textContent()===prompt&&
      await at('#instruction-after-text').textContent()===selected.prompt&&await at('#task-goal').inputValue()===goal&&
      !await at('#instruction-use').isVisible()&&writes.length===count);
    await page.screenshot({path:path.join(output,filename+'.png')});
  };
  const close=async()=>{await page.keyboard.press('Escape');await at('#instruction-history-dialog').waitFor({state:'hidden'});};
  await inspect(original,'light','original');
  check('同一版本的同一智能体不误报变化',!await config.locator('.source-changed').count()&&
    (await status.innerText()).includes('一致')&&await at('#instruction-next').isHidden());
  await close();
  await inspect(copy,'light','same-name');
  check('同名、同版、同指令的不同智能体仍明确标记身份差异',copy.id!==original.id&&
    (await config.innerText()).includes('不同智能体')&&(await status.innerText()).includes('执行智能体')&&
    (await at('#instruction-position').innerText()).includes('相同')&&await at('#instruction-next').isHidden());
  await close();
  await inspect(revised,'dark','different-domain');
  check('改选其他领域的智能体可核对处理领域与每一处指令变化',
    (await config.innerText()).includes(domain.name)&&(await status.innerText()).includes('处理领域')&&
    await at('#instruction-next').isVisible());
  await close();
  const draft=(await read('/api/task-draft')).draft;
  check('本页只保存显式选择，没有改写原任务或提交其他任务',
    draft.source_run_id===id&&draft.agent_id===revised.id&&writes.length===2&&writes.every(url=>url==='/api/task-draft')&&
    (await read('/api/tasks/'+id)).run.snapshot.agent_profile.id===original.id);
  return {original:original.id,copy:copy.id,revised:revised.id,writes};
},...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
