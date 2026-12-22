/* Exercise the real knowledge history and offline task APIs in a disposable workspace. */
'use strict';

const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

async function prepare({page,first,append,gate,fs,waitForCompletedTurn}){
 const init=await page.evaluate(async()=>{
  const assets='/api/knowledge/assets';
  const publish=async data=>{
   const asset=await api(assets,data);
   await api(assets+'/'+asset.ref+'/review',{});
   return api(assets+'/'+asset.ref+'/publish',{});
  };
  const source={kind:'KNOWLEDGE',title:'华东仓到货签收规范',
   content:{text:'华东仓签收时应核对送货单、外箱和封签，冷链到货须复核交接温度。原文编号 SH-SECRET-775。'},
   visibility:'PROJECT',source_uri:'物流手册 / 收货组',source_version:'2026.09'};
  const asset=await publish(source);
  const unused=await publish({...source,title:'未使用的培训材料',content:{text:'登山和滑雪教练名册。'}});
  const [agent]=(await api('/api/agents?view=catalog')).agents;
  return {asset,unused,source,agent:{agent_id:agent.id,agent_revision:agent.revision},workspace:state.workspaceId};
 });
 await fs.writeFile(gate,'ready');
 await append('请核对华东仓下周到货清单并标注冷链批次。');await waitForCompletedTurn(2);
 await append('把上一轮华东仓冷链批次的结果整理成一页摘要。');await waitForCompletedTurn(3);
 return page.evaluate(async({first,asset,unused,agent,source,workspace})=>{
  const assets='/api/knowledge/assets';
  const task='/api/tasks/'+first;
  const {conversation}=await api(task);
  const [one,two,three]=conversation.turns;
  const title='下周配送与到货安排';
  await api(task+'/name',{name:title,revision:0});
  const second=await api('/api/runs/'+two.run_id),third=await api('/api/runs/'+three.run_id);
  const finished=async id=>{
   const deadline=Date.now()+30000;
   while(Date.now()<deadline){
    const d=await api('/api/runs/'+id);
    if(d.run.status==='SUCCEEDED'&&!d.job?.active&&!d.conversation?.active)return d;
    if(!['RUNNING','SUCCEEDED','CREATED'].includes(d.run.status))throw Error('Unexpected local run state '+d.run.status);
    await new Promise(r=>setTimeout(r,90));
   }
   throw Error('Local run did not finish');
  };
  const create=async(goal,extra={})=>{
   const {run}=await api('/api/tasks',{goal,...agent,request_id:crypto.randomUUID(),clear_draft:false,...extra});
   return finished(run.run_id);
  };
  const selected=(detail,ref)=>detail.context_manifests.some(m=>m.selected.some(v=>v.ref===ref));
  const inherited=detail=>detail.context_manifests.some(m=>m.conversation_sources?.some(v=>v.asset_ref===asset.ref));
  const quote=await api(task+'/reply-quote',{number:2,run_id:two.run_id,
   checkpoint_version:two.checkpoint_version,selection:{start:0,end:8}});
  const linked=await create('把这份周报改写成三句话。\n【引用第 2 轮回复 · 第 1–8 字 · '+quote.reference+'】',{source_run_id:two.run_id});
  const linkedId=linked.run.run_id;
  const linkedTitle='配送周报摘要';
  await api('/api/tasks/'+linkedId+'/name',{name:linkedTitle,revision:0});
  const unrelated=await create('梳理下月出勤排班');
  const goals=[
   '华东仓运输周报 · 7 月冷链到货统计',
   '整理华东仓签收记录，逐项复核低温运输到货单和卸货交接时间。请比对承运方回执和入库明细，找出下列单号的差异。'
    +Array.from({length:48},(_,i)=>'WMS-HZ-'+(121601+i)).join('、')+'。保留模板末尾定位标记 <img src="/usage-probe">',
   '核对杭州配送点的冷链到货预约',
   '列出华东仓签收异常的处理步骤',
   '补充绍兴站冷链交接表中的缺项',
   '汇总宁波站本周五的到货批次'
  ];
  const normal=[];
  for(const goal of goals){
   const record=await create(goal);
   if(!selected(record,asset.ref))throw Error('Expected retrieved document in '+goal);
   normal.push(record.run.run_id);
  }
  const archived=normal.at(-1);
  await api('/api/tasks/'+archived+'/archive',{archived:true,revision:0});
  const answer=await api('/api/runs',{domain_pack_ref:'knowledge-answer@1.0.0',runtime:'mock',
   goal:'华东仓冷链到货时需要核对哪些凭据？',start:true});
  const direct=await finished(answer.run.run_id);
  const draft=await api(assets,{...source,id:asset.id,supersedes:asset.ref,source_version:'2026.12',
   title:source.title+'（修订）',content:{text:'华东仓冷链交接时还要记录温度计编号。'}});
  await api(assets+'/'+draft.ref+'/review',{});
  const newer=await api(assets+'/'+draft.ref+'/publish',{});
  const after=await create('请按新版规范核验华东仓冷链交接明细。');
  await api(assets+'/'+asset.ref+'/withdraw',{});
  return {asset,newer,unused,title,workspace,first:one.run_id,second:two.run_id,third:three.run_id,
   firstText:one.content,secondText:two.content,linkedId,linkedTitle,normal,archived,cited:direct.run.run_id,
   last:after.run.run_id,agent:second.run.snapshot.agent_profile?.name,
   flags:{selected:[second,third,direct].every(record=>selected(record,asset.ref)),inherited:inherited(third),referenced:inherited(linked),
    unselected:!selected(linked,asset.ref),unrelated:!selected(unrelated,asset.ref),
    precise:selected(after,newer.ref)&&!selected(after,asset.ref),
    cited:direct.run.report.citations?.some(c=>c.asset_ref===asset.ref&&c.content_hash===asset.content_hash),
    tool:direct.run.observations.knowledge_documents?.data?.documents?.some(d=>d.ref===asset.ref)}
  };
 },{first,...init});
}

verifyQueuedMessages('asset-usage',async fixture=>{
 const {page,at,check,settle,sizes,capture,geometry}=fixture;
 const data=await prepare(fixture);
 check('模拟任务保留了检索、历史带入、工具与可核验引用的原始证据',Object.values(data.flags).every(Boolean));
 const field=id=>at('#asset-usage-'+id);
 const dialog=field('dialog'),query=field('query'),visibility=field('visibility'),list=field('list');
 const card=asset=>at('[id="library-asset-'+asset.ref+'"]');
 const kind=id=>dialog.locator('[data-usage-kind="'+id+'"]');
 const item=id=>list.locator('li[data-usage-run="'+id+'"]');
 const ids=packet=>packet.items.map(row=>row.run_id);
 const rows=()=>list.locator('li[data-usage-run]').evaluateAll(items=>items.map(item=>item.dataset.usageRun));
 const matches=(a,b)=>same([...a].sort(),[...b].sort());
 const reads=[],writes=[],probes=[];
 page.on('request',request=>{
  const url=new URL(request.url());
  if(url.pathname.startsWith('/api/')&&!['GET','HEAD'].includes(request.method()))writes.push(url.pathname);
  if(url.pathname==='/usage-probe')probes.push(url.pathname);
  if(url.pathname.endsWith('/usage'))reads.push({
   scoped:!!request.headers()['x-agent-token'],workspace:request.headers()['x-agent-workspace']
  });
 });
 let current;
 const read=async action=>{
  const path='/api/knowledge/assets/'+current.ref+'/usage';
  const [response]=await Promise.all([page.waitForResponse(r=>
   decodeURIComponent(new URL(r.url()).pathname)===path&&r.request().method()==='GET'),action()]);
  assert.equal(response.status(),200);
  const packet=await response.json();
  assert.ok(!JSON.stringify(packet).includes('SH-SECRET-775'),'查询结果不应附带资料正文');
  await at('#asset-usage-results[aria-busy="false"]').waitFor();
  await settle();
  assert.deepEqual(await rows(),ids(packet),'界面与当前查询的记录和顺序不一致');
  const hrefs=await list.locator('a[data-usage-open]').evaluateAll(links=>links.map(link=>link.hash));
  assert.deepEqual(hrefs,packet.items.map(row=>row.conversation?
   '#/runs/'+row.task_id+'/turn/'+row.number+'/assistant':'#/runs/'+row.run_id),'任务链接指向错误的轮次');
  const badges=await dialog.locator('[data-usage-kind]').evaluateAll(buttons=>
   Object.fromEntries(buttons.map(button=>[button.dataset.usageKind,Number(button.querySelector('span').innerText)])));
  assert.deepEqual(badges,packet.counts,'各类别汇总与当前查询不一致');
  return packet;
 };
 const open=async asset=>{
  current=asset;
  const entry=card(asset).locator('[data-asset-usage="'+asset.ref+'"]');
  const more=card(asset).locator('.resource-actions-more');
  if(!await more.evaluate(el=>el.open))await more.locator('summary').first().press('Enter');
  await entry.waitFor();
  return read(()=>entry.press('Enter'));
 };
 const close=async shortcut=>{
  if(shortcut)await page.keyboard.press('Escape');
  else await field('close').click();
  await dialog.waitFor({state:'hidden'});await settle();
 };
 const click=id=>read(()=>field(id).click());
 const filter=id=>read(()=>kind(id).click());
 const show=value=>read(()=>visibility.selectOption(value));
 const search=async value=>{await query.fill(value);return read(()=>query.press('Enter'));};
 const expand=async id=>{await item(id).locator('details>summary').first().press('Enter');await settle();};
 const layout=async(width,height,theme,scale,topRow)=>{
  await sizes(width,theme,scale,height);
  if(topRow)await item(topRow).evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
  const metrics=await dialog.evaluate(d=>{
   const list=d.querySelector('#asset-usage-results');
   const inside=el=>{
    const r=el.getBoundingClientRect();
    return r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
   };
   const visible=[d,list,...d.querySelectorAll('input,button,select,li,summary,a,details')].filter(el=>el.getClientRects().length);
   return {listHeight:list.clientHeight,inside:visible.filter(el=>!list.contains(el)).every(inside),
    overflow:visible.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
  });
  geometry.push({width,height,theme,scale,...metrics});
  await capture('usage-'+width+'-'+height);
  check([width,height,theme,scale].join(' ')+' 筛选和翻页按钮可见，列表可读且无横向溢出',
   metrics.inside&&metrics.listHeight>=100&&!metrics.overflow.length);
 };

 await page.evaluate(()=>navigate('library'));
 await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library&&!currentLibraryRead()?.pending);
 await sizes(1440,'light','100%',900);
 const {asset,newer,unused,first,second,third,cited,linkedId,archived,normal}=data;
 const expected=[second,third,linkedId,...normal,cited];
 check('打开知识库时按需提供查看入口，不预取使用记录',reads.length===0&&
  await card(asset).locator('[data-asset-usage]').count()===1&&await card(newer).locator('[data-asset-usage]').count()===1);
 const old=await open(asset);
 check('键盘从更多操作打开已撤回版本，搜索栏获得焦点',await dialog.isVisible()&&
  (await field('name').innerText()).includes(asset.title)&&(await field('version').innerText()).includes('已撤回')&&
  await fixture.active()==='asset-usage-query');
 check('已撤回版本按任务和轮次独立计数，同轮匹配多种证据只计一次',
  old.total===10&&old.task_count===9&&old.items.length===8&&
  (await field('count').innerText()).includes('10')&&await field('prev').isDisabled()&&await field('next').isEnabled());

 await query.press('ArrowDown');
 check('从搜索栏按向下键可直接选中首条任务',await item(old.items[0].run_id).locator('[data-usage-open]').evaluate(el=>el===document.activeElement));
 await query.focus();
 await layout(1440,900,'light','100%');
 await layout(1024,600,'dark','100%');
 await layout(1024,768,'light','200%');
 await sizes(1440,'dark','100%',900);
 const lastPage=await click('next');
 check('使用类型分别按全量记录计数，翻页不改变分组汇总',
  same(old.counts,{all:10,context:9,citation:1,tool:1,history:2})&&same(lastPage.counts,old.counts)&&await field('unverified').isHidden());
 check('第二页与首页合并恰好覆盖全部轮次，排除同一资料新版、无关任务及早期未用资料的轮次',
  lastPage.items.length===2&&matches([...ids(old),...ids(lastPage)],expected)&&
  (await field('page').innerText()).replace(/\s/g,'')==='2/2'&&await field('prev').isEnabled()&&await field('next').isDisabled());
 const refreshed=await click('refresh');
 check('刷新保留当前页，上一页能回到首批结果',matches(ids(refreshed),ids(lastPage))&&matches(ids(await click('prev')),ids(old)));

 const citation=await filter('citation');
 check('明确引用只显示有来源证据的回复，工具返回可在同一条记录中核对',
  matches(ids(citation),[cited])&&citation.items[0].citation_count>0&&citation.items[0].kinds.includes('tool')&&
  (await item(cited).innerText()).includes('明确引用')&&(await item(cited).innerText()).includes('工具返回'));
 await expand(cited);
 const proof=await item(cited).innerText();
 check('展开可以对照运行编号、阶段和本轮要求',proof.includes('生成回复')&&proof.includes(cited)&&proof.includes(citation.items[0].goal));
 await click('refresh');
 check('刷新相同结果时保留展开的使用依据',await item(cited).locator('details[open]').isVisible());
 await capture('usage-citation');
 check('工具返回筛选不混入仅进入上下文的任务',matches(ids(await filter('tool')),[cited]));
 const history=await filter('history');
 check('历史带入包含同任务追问与引用回复新建的任务',
  matches(ids(history),[third,linkedId])&&!history.items.find(r=>r.run_id===linkedId).kinds.includes('context')&&
  (await item(linkedId).innerText()).includes(data.linkedTitle));
 const context=await filter('context');
 check('任务上下文只计实际检索到当前资料的轮次',context.total===9&&
  matches([...ids(context),...ids(await click('next'))],[second,third,...normal,cited]));
 const archivedOnly=await show('archived');
 check('从第二页切到已归档会回到首页并保留当前证据类别',
  matches(ids(archivedOnly),[archived])&&await field('prev').isDisabled()&&
  (await item(archived).innerText()).includes('已归档')&&await kind('context').getAttribute('aria-pressed')==='true');
 const active=await show('active');
 check('未归档筛选排除归档任务',matches(ids(active),[second,third,...normal.filter(id=>id!==archived),cited]));
 const cleared=await click('clear');
 check('重置同时清除分类、归档与页码条件',await visibility.inputValue()==='all'&&matches(ids(cleared),ids(old)));
 const noMatch=await search('没有匹配的单据');
 check('搜索无匹配时清空列表，不残留上一批任务',noMatch.total===0&&await field('empty').isVisible()&&
  await list.locator('[data-usage-open]').count()===0);
 const reset=field('empty').locator('button');
 check('从空结果中直接清除筛选，恢复完整记录和搜索焦点',
  matches(ids(await read(()=>reset.click())),ids(old))&&await query.inputValue()===''&&await fixture.active()==='asset-usage-query');
 await query.fill(data.agent);
 const agent=await click('apply');
 check('按智能体名称搜索能区分独立知识问答与普通任务',agent.total===9&&!ids(agent).includes(cited));
 const long=normal[1],record=item(long),goal=record.locator('.relation-goal'),link=record.locator('a[data-usage-open]');
 await expand(long);
 const title=await link.getAttribute('title'),body=await goal.innerText();
 check('长标题和要求均在截断处显示省略号，防止把半截单号误认成完整值',
  title.startsWith('整理华东仓')&&title.endsWith('…')&&body.startsWith('整理华东仓')&&body.endsWith('…')&&
  body.length>title.length&&!body.includes('末尾定位')&&(await record.locator('details').innerText()).includes(title));
 await layout(1280,800,'dark','150%',long);
 check('输入运行编号能精确命中追问',matches(ids(await search(second)),[second]));
 const tail=await search('末尾定位');
 await expand(long);
 const excerpt=await goal.innerText();
 check('搜索长要求末尾，列表和展开的正文都展示命中片段并标明省略的前文',
  matches(ids(tail),[long])&&excerpt.startsWith('…')&&excerpt.includes('末尾定位')&&
  (await link.innerText()).startsWith('…')&&await link.locator('mark').innerText()==='末尾定位');
 check('带标记的长文本按原文显示，不加载标签中的地址',
  excerpt.includes('<img src="/usage-probe">')&&await record.locator('img').count()===0&&probes.length===0);
 await close(true);
 check('Esc 关闭后，键盘焦点返回发起查询的资料卡',await card(asset).evaluate(el=>el.contains(document.activeElement)));

 await sizes(1440,'light','100%',900);
 const empty=await open(unused);
 check('从未进入任务的资料显示空状态，重新打开不沿用先前搜索词',
  empty.total===0&&await field('empty').isVisible()&&await reset.isHidden()&&await query.inputValue()==='');
 await capture('usage-unused');
 await close(false);
 const updated=await open(newer);
 check('同一份资料的新版本只显示修订后的使用记录',matches(ids(updated),[data.last])&&
  (await field('name').innerText()).includes(newer.title));
 await close(true);

 await open(asset);
 const pageTwo=await read(()=>field('next').press('Enter'));
 const top=pageTwo.items[0];
 check('键盘翻到末页后，焦点停在新页首条任务上',
  pageTwo.page===2&&await item(top.run_id).locator('a[data-usage-open]').evaluate(el=>el===document.activeElement));
 await page.keyboard.press('Enter');
 await page.waitForFunction(row=>state.view==='runs'&&!state.busy&&state.detail?.conversation?.id===row.task_id&&
  document.activeElement.id==='task-reply-body-'+row.number,top);
 check('无需再次选择即可回车打开新页首条任务的对应轮次',
  new URL(page.url()).hash==='#/runs/'+top.task_id+'/turn/'+top.number+'/assistant'&&await dialog.isHidden());
 await read(()=>page.goBack());
 const original=await search('待确认事项');
 const hit=item(second).locator('.relation-match');
 check('改名任务命中首轮原始要求时，标出出处并保留实际使用的追问轮次',
  matches(ids(original),[second,third])&&original.items.every(r=>r.initial_goal===data.firstText)&&
  (await hit.innerText()).includes('首轮要求')&&await hit.locator('mark').innerText()==='待确认事项');
 await item(second).locator('details>summary').first().click();await settle();
 check('展开能分别核对首轮和本轮要求',
  (await item(second).locator('details').innerText()).includes(data.firstText)&&
  await item(second).locator('.relation-goal').innerText()===data.secondText);
 await capture('usage-initial-goal');
 const follow=await search('下周到货清单');
 check('只命中追问时标明本轮要求，不展示无关的首轮原文',matches(ids(follow),[second])&&
  (await hit.innerText()).includes('本轮要求')&&await hit.locator('mark').innerText()==='下周到货清单'&&
  !(await item(second).textContent()).includes(data.firstText));
 const named=await search(data.title);
 check('按改名后的任务标题检索可区分同一对话中的两轮记录',
  named.task_count===1&&matches(ids(named),[second,third])&&
  named.items.every(r=>r.task_id===first&&r.number===(r.run_id===second?2:3)));
 await item(second).locator('details>summary').first().click();await settle();
 check('子轮次展示本轮实际要求和运行编号', (await item(second).innerText()).includes(data.secondText)&&
  (await item(second).innerText()).includes(second));
 await capture('usage-follow-up');
 check('查看和筛选只读取当前会话与工作空间的记录',
  writes.length===0&&reads.length>0&&reads.every(r=>r.scoped&&r.workspace===data.workspace));
 await item(second).locator('a[data-usage-open]').press('Enter');
 await page.waitForFunction(id=>state.view==='runs'&&!state.busy&&state.detail?.conversation?.id===id&&
  document.activeElement.id==='task-reply-body-2',first);
 check('键盘打开精确定位到第 2 轮，地址中没有检索词',
  new URL(page.url()).hash==='#/runs/'+first+'/turn/2/assistant'&&await dialog.isHidden());
}).catch(error=>{console.error(error);process.exitCode=1;});
