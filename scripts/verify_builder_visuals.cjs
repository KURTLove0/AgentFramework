/* Real catalog reads in a disposable workspace. Only the mock planner is used. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

async function createCatalog(){
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const domain=await api('/api/agent-domains',{name:'产品研究',description:'收集用户反馈，归纳需求',work_method:'从用户原话提炼关键问题'});
  const agents=[state.agents[0]];
  for(const [name,description] of [
    ['访谈整理','提炼用户原话与关键问题。'],
    ['交付评审','按影响范围和优先级核对交付风险。'],
    ['产品周报助手','汇总交付进展、下周计划和待办事项。']
  ]){
    agents.push(await api('/api/agents',{
      name,description,runtime:'mock',model:'',options:{},definition,prompt:'整理交付事项，标出风险。',
      skills:[],mcp_servers:[],revision:0,processing_domain_id:domain.id,processing_domain_revision:domain.revision
    }));
  }

  // Deliberately store the join first so a source-order preview cannot pass.
  const node=(id,name,agent,depends_on)=>({id,name,depends_on,goal:'逐项核对下周安排。',agent_id:agent.id,agent_revision:agent.revision});
  const workflow=await api('/api/workflows',{
    name:'产品周报生成与复核',description:'在整理访谈后并行核对交付风险，归纳待办事项，再汇总为周报。',revision:0,
    nodes:[node('wrap','汇总周报',agents[3],['audit','tag']),node('read','整理访谈',agents[1],[]),
      node('audit','核对风险',agents[2],['read']),node('tag','归纳待办',agents[0],['read'])]
  });
  const text=content=>({encoding:'utf-8',content});
  const files={
    'SKILL.md':text('---\nname: weekly-review\ndescription: 整理项目周报，标注本周交付风险和跟进清单。\n---\n\n# 每周复盘\n按领域收集反馈。'),
    'references/guide.md':text('项目风险与优先级评估方法。'),
    'assets/tasks.md':text('事项清单。')
  };
  const skill=await api('/api/skills',{folder:'weekly-review',files,revision:0,request_id:'skill-save-'+crypto.randomUUID()});
  const sizes=Object.values(files).map(file=>new TextEncoder().encode(file.content).length);
  return {agent:agents[3].id,workflow:workflow.id,skill:skill.id,sizes};
}

verifyQueuedMessages('builder-visuals',async({page,at,check,settle,sizes,capture,active})=>{
  const go=async view=>{
    await page.evaluate(view=>navigate(view),view);
    await page.waitForFunction(view=>!state.busy&&state.view===view&&!state.selected,view);
    await page.mouse.move(2,2);
    await settle();
  };
  const screens=async(label,selector)=>{
    for(const [width,theme,scale] of [[1440,'light','100%'],[1440,'dark','100%'],[1024,'dark','200%']]){
      await sizes(width,theme,scale,900);
      check(label+' / '+theme+' '+width+' '+scale+' 可见且页面无横向溢出',
        await at(selector).first().isVisible()&&await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await capture(label+'-'+theme+width);
    }
    await sizes(1440,'light','100%',900);
  };
  const redraw=async()=>{await page.evaluate(()=>render());await settle();};
  await go('workflows');
  await screens('empty','.flow-first-use');
  const ids=await page.evaluate(createCatalog);

  await go('agents');
  await screens('agents','#agent-preview');
  const locate=at('#agent-preview-locate'),previewId=()=>locate.getAttribute('data-agent-locate'),first=await previewId();
  await at('#agent-preview-next').press('Enter');
  const current=await previewId();
  check('切换预览并保留按钮焦点',current!==first&&await active()==='agent-preview-next');
  await redraw();
  check('重绘后仍是原预览',await previewId()===current);
  await locate.click();
  check('从预览定位对应智能体',await active()==='agent-open-'+current);
  await at('#agent-search').fill('产品周报助手');
  check('查询缩小结果后预览与领域同步',await previewId()===ids.agent&&(await at('#agent-preview dl').innerText()).includes('产品研究'));

  await go('skills');
  const chart='#skill-card-'+ids.skill+' .skill-composition';
  await screens('skills',chart);
  const widths=await at(chart+' rect').evaluateAll(items=>items.map(rect=>Number(rect.getAttribute('width'))));
  check('技能包各类别宽度按实际文件字节数绘制',widths.length===ids.sizes.length&&widths.every((width,i)=>width===ids.sizes[i]));

  await go('workflows');
  const card=at('#flow-definition-'+ids.workflow);
  await screens('workflow','.flow-preview');
  const lanes=await card.locator('.flow-preview-lane').evaluateAll(items=>items.map(lane=>
    [...lane.querySelectorAll('strong')].map(el=>el.textContent).join('、')));
  check('依赖图显示正确的并行分支与汇合关系',lanes.join('/')==='整理访谈/核对风险、归纳待办/汇总周报'&&await card.locator('.flow-preview-track>svg path').count()===4);
  await sizes(1024,'dark','200%');
  const end=card.locator('.flow-preview-step').last();
  await end.focus();
  await redraw();
  check('重绘后聚焦节点仍在放大的图内',await end.evaluate(el=>{
    const frame=el.closest('.flow-preview').getBoundingClientRect(),item=el.getBoundingClientRect();
    return el===document.activeElement&&item.left>=frame.left-1&&item.right<=frame.right+1&&item.top>=frame.top-1&&item.bottom<=frame.bottom+1;
  }));
  await end.press('Enter');
  await settle();
  const detailSelected=()=>card.locator('.flow-card-details').evaluate(el=>el.open&&
    el.querySelector('.flow-graph>li')===document.activeElement&&document.activeElement.querySelector('strong').textContent==='汇总周报');
  check('汇合点跳转到定义中排在首位的对应节点',await detailSelected());
  await redraw();
  check('展开中的节点重绘后焦点保留',await detailSelected());
}).catch(error=>{console.error(error);process.exitCode=1;});
