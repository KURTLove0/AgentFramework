/* All records and links belong to the disposable mock workspace. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

async function seedResources(){
  await api('/api/workspaces',{name:'发布检查',business:'版本发布',scenario:'分析发布风险',description:'核对版本检查项与团队协作安排。',revision:0});
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const domains=[
    ['产品研究','收集用户反馈，识别高频问题与使用场景。','合并相似问题，保留原话和来源，按影响范围排序。',4],
    ['项目复盘','整理项目产出与回顾会议结论。','对照计划与交付记录，找出偏差并安排跟进。',2],
    ['客户服务','核对客户咨询与历史处理记录。','先确认问题，再依据服务规范整理答复。',1],
    ['需求评审','梳理需求边界，明确验收条件。','对照访谈和需求文档，标注待确认的用户场景。',0]
  ];
  const ids=[];
  for(const [name,description,work_method,count] of domains){
    const domain=await api('/api/agent-domains',{name,description,work_method});
    ids.push(domain.id);
    for(let i=1;i<=count;i++)await api('/api/agents',{
      name:name+'助理 '+i,description,runtime:'mock',model:'',options:{},prompt:work_method,skills:[],mcp_servers:[],
      revision:0,definition,processing_domain_id:domain.id,processing_domain_revision:domain.revision
    });
  }
  const now=Date.now()/1000;
  for(const [title,text] of [
    ['访谈记录整理指南','记录访谈日期、用户角色和实际场景。区分用户原话和研究判断，标明结论对应的资料来源。'],
    ['需求评审检查清单','逐项核对需求范围、负责人、验收条件和预期时间。'],
    ['项目复盘模板','从目标与实际交付出发，记录本次亮点和后续动作。']
  ]){
    const asset=await api('/api/knowledge/assets',{
      kind:'KNOWLEDGE',title,content:{text},source_uri:'https://example.invalid/operations',source_version:'v1',
      visibility:'PROJECT',effective_at:now-3600,effective_until:now+86400*365
    });
    await api('/api/knowledge/assets/'+asset.ref+'/review',{});
    await api('/api/knowledge/assets/'+asset.ref+'/publish',{});
  }
  return ids;
}

verifyQueuedMessages('resource-visuals',async({at,active,check,settle,capture,page,sizes,geometry})=>{
  const sections={
    domains:['处理领域','.domain-art'],workspaces:['工作空间','.workspace-resource-map'],library:['知识库','.library-distribution']
  };
  async function inspect(view,start=false){
    const [name,selector]=sections[view],file=view+(start?'-start':'');
    await page.evaluate(view=>navigate(view),view);
    await page.waitForFunction(view=>state.view===view&&!state.busy,view);
    await at(selector).waitFor();
    await page.mouse.move(6,6);
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await sizes(width,theme,scale,width===1440?900:768);
      const measurements=await page.evaluate(()=>{
        const delta=node=>node.scrollWidth-node.clientWidth;
        const panel=document.querySelector('.domain-bindings,.domain-empty,.workspace-resource-map,.library-distribution .hub-tabs');
        return {page:delta(document.documentElement),panel:delta(panel)};
      });
      geometry.push({view,start,width,theme,scale,...measurements});
      check([name,start?'初始':'有数据',width,theme,scale].join(' · ')+' 页面和图表无横向溢出',
        measurements.page<=1&&measurements.panel<=2);
      if(width===1440&&scale==='100%')await capture(file+'-'+theme);
      if(width===1024&&theme==='dark'&&scale==='200%')await capture(file+'-large');
    }
    await sizes(1440,'light','100%',900);
  }

  await inspect('domains',true);
  check('空目录用示意图说明领域用途，不显示关联数',await at('.domain-start .domain-art').isVisible()&&!await at('.domain-bindings').count());
  await inspect('workspaces',true);
  await inspect('library',true);
  check('知识空状态提供导引，目录仍显示其他模块',await at('.library-folio').isVisible()&&await at('#hub-tab-knowledge small').innerText()==='0');

  const ids=await page.evaluate(seedResources);
  await inspect('workspaces');
  check('仅当前空间提供三个资源入口',await at('.workspace-card.is-current .workspace-resource-map a').count()===3&&
    await at('.workspace-card:not(.is-current)').count()===1&&!await at('.workspace-card:not(.is-current) .workspace-resource-map').count());
  await at('#workspace-resource-library').press('Enter');
  await at('#hub-tab-knowledge').waitFor();
  check('键盘打开知识库保留当前空间',await page.evaluate(()=>state.workspaceId==='workspace-default'&&state.view==='library'));

  await inspect('library');
  const matchesCatalog=()=>page.evaluate(()=>{
    const c=state.library.counts;
    const counts=[c.knowledge,c.preferences+c.episodes+c.notes,c.experience,c.capabilities+c.capability_methods,c.ontologies];
    const total=counts.reduce((a,b)=>a+b,0),nonempty=counts.filter(n=>n>0);
    const tabs=[...document.querySelectorAll('[data-hub-tab]')];
    const arcs=[...document.querySelectorAll('.library-total circle[stroke-dasharray]')];
    const matches=(value,n)=>Math.abs(parseFloat(value)-100*n/total)<.01;
    return c.knowledge===3&&Number(document.querySelector('.library-total strong').textContent)===total&&
      tabs.length===counts.length&&tabs.every((button,i)=>Number(button.querySelector('small').textContent)===counts[i]&&
        matches(button.querySelector('.library-share rect:last-child').getAttribute('width'),counts[i]))&&
      arcs.length===nonempty.length&&arcs.every((arc,i)=>matches(arc.getAttribute('stroke-dasharray'),nonempty[i]));
  });
  check('目录总量、模块占比和每段圆弧均与接口计数一致',await matchesCatalog());
  await at('#hub-status').selectOption('DRAFT',{force:true});
  await settle();
  check('筛选结果为空时图表仍按全目录计算',!await at('.asset-version-card').count()&&await matchesCatalog());
  await at('#hub-tab-knowledge').press('End');
  await at('#hub-tab-ontology[aria-selected=true]').waitFor();
  check('键盘切换模块后图表仍与目录一致',await matchesCatalog()&&await active()==='hub-tab-ontology');

  await inspect('domains');
  const bars=at('[data-domain-jump]');
  check('关联总数、排名及条形长度来自实际智能体绑定',await at('.domain-bindings strong').innerText()==='7'&&
    await bars.evaluateAll((items,ids)=>items.length===3&&items.every((item,i)=>item.dataset.domainJump===ids[i]&&
      Number(item.querySelector('svg rect:last-child').getAttribute('width'))===[100,50,25][i]),ids));
  await bars.first().press('Enter');
  check('按回车定位对应领域并转移焦点',await active()==='domain-row-'+ids[0]);
  await at('#domain-search').fill('项目');
  await settle();
  check('搜索后只汇总匹配领域',await at('.domain-bindings strong').innerText()==='2'&&await bars.count()===1&&await bars.first().getAttribute('data-domain-jump')===ids[1]);
}).catch(error=>{console.error(error);process.exitCode=1;});
