/* Functional screens use the disposable mock workspace and a private clipboard stub. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('function-pages',async({page,at,editor,first,check,settle,sizes,capture,active,refreshChat})=>{
  const go=async view=>{
    await page.evaluate(view=>navigate(view),view);
    await page.waitForFunction(view=>state.view===view&&!state.selected&&!state.busy,view);
    await settle();
  };
  const shot=async name=>{
    await page.mouse.move(1,1);
    await settle();
    check(name+' 页面无横向溢出',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await capture(name);
  };
  const task=goal=>page.evaluate(async goal=>{
    const agent=state.agents.find(a=>a.runtime==='mock');
    const result=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
    return result.run.run_id;
  },goal);
  await sizes(1440,'light','100%',900);
  const second=await task('汇总本周客户反馈，按影响范围排出优先级');
  await go('workbench');
  const toggle=at('#conversation-switch'),other=at('#continue-'+first);
  await toggle.click();
  await other.focus();
  await page.keyboard.press('Escape');
  check('Esc 收起对话列表并恢复按钮焦点',await active()==='conversation-switch'&&!await other.isVisible());
  await toggle.click();
  await shot('conversations');
  await other.press('Enter');
  await editor.waitFor();
  await settle();
  check('从次要入口继续指定对话',await active()==='task-chat-input'&&await page.evaluate(id=>state.detail.conversation.id===id,first));
  await page.goBack();
  await other.waitFor();
  check('返回时展开列表，恢复原对话焦点',await active()==='continue-'+first);
  await at('#workbench-continue').press('Enter');
  await editor.waitFor();
  await task('整理新版上线前的验收清单');
  await refreshChat();
  await page.goBack();
  await at('#continue-'+second).waitFor();
  check('新增任务引起重排后仍返回原对话',await active()==='continue-'+second);

  const domain=await page.evaluate(()=>api('/api/agent-domains',{name:'产品研究',description:'整理访谈要点和使用场景。',work_method:'从原始反馈中提取问题，合并相似需求，标注每项结论的来源。'}));
  await go('domains');
  await at('#domain-control-'+domain.id+'-edit').click();
  const before=at('#domain-preview [data-preview-field="description"]');
  await at('#domain-description').fill('<研究> 收集一线反馈，识别影响留存的关键问题。');
  await before.locator('summary').click();
  check('领域原值和新值可核对，特殊符号按原文显示',await before.locator('[role=region]').innerText()==='整理访谈要点和使用场景。'&&
    (await before.locator('p').innerText()).startsWith('<研究>')&&(await at('#domain-preview .directory-preview-meta').innerText()).includes('已修改 1 项'));
  await at('#domain-description').fill('收集一线反馈，识别影响留存的关键问题。');
  await shot('domain');
  await at('#domain-dialog .dialog-foot [data-close]').click();
  await at('#confirm-submit').click();
  await at('#domain-dialog').waitFor({state:'hidden'});
  await go('workspaces');
  await at('.workspace-card.is-current [data-edit-workspace]').click();
  const description=at('#workspace-description'),original=await description.inputValue();
  await description.fill('产品与研究团队共用。用于跟进调研计划、整理访谈和维护发布清单。');
  const field=at('#workspace-preview [data-preview-field="description"]');
  await field.locator('summary').click();
  check('工作空间核对显示原始说明或未填写',await field.locator('[role=region]').innerText()===(original||'未填写'));
  await shot('workspace');
  await description.fill(original);
  check('恢复原值会移除修改提示',!await field.locator('summary').isVisible());
  await at('#workspace-dialog .dialog-foot [data-close]').click();
  await at('#workspace-dialog').waitFor({state:'hidden'});

  await go('registry');
  const search=at('#registry-search');
  await search.fill('没有这个能力标识');
  check('分类数字随搜索更新',await at('.registry-kinds .registry-count').evaluateAll(nodes=>nodes.length>=4&&nodes.every(n=>n.textContent==='0')));
  await at('#registry-reset').click();
  const entry=at('[data-registry-entry]').first(),copy=entry.locator('[data-registry-copy]');
  await entry.locator('summary').click();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copiedContract=text}}));
  await copy.click();
  check('只复制当前完整约定',await page.evaluate(()=>window.copiedContract)===await entry.locator('pre').textContent());
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied');};});
  await copy.click();
  check('复制被拒后选中原文',await page.evaluate(()=>getSelection().toString())===await entry.locator('pre').textContent());
  await page.evaluate(()=>getSelection().removeAllRanges());

  await go('library');
  await sizes(1024,'dark','200%');
  await at('#hub-tab-knowledge').press('End');
  await at('#hub-tab-ontology[aria-selected=true]').waitFor();
  await page.evaluate(()=>render());
  check('放大字体切换到最后一个模块，重绘后所选标签仍可见',await at('#hub-tab-ontology').evaluate(el=>{
    const tab=el.getBoundingClientRect(),bar=el.parentElement.getBoundingClientRect();
    return tab.left>=bar.left-1&&tab.right<=bar.right+1;
  }));
  await sizes(1440,'dark','100%',900);
  await at('#hub-tab-knowledge').click();
  await at('[data-action="new-asset"]').first().click();
  const content=at('#asset-content'),writing=at('#asset-focus-writing');
  const body=['访谈记录整理指南','一、保留用户原话\n每条记录附上访谈日期、用户角色与触发场景。将用户描述和团队判断分开记录。','二、归纳待解决的问题\n按使用阶段整理重复出现的问题。标出涉及的用户数量和影响范围，并保留对应的原始记录。','三、安排下一次回访\n列出需要验证的假设、负责人和预期时间。优先确认会影响下一版本的需求。'].join('\n\n');
  await at('#asset-name').fill('产品研究 · 访谈整理指南');
  await content.fill(body);
  await shot('library');
  await content.evaluate(el=>el.setSelectionRange(0,8));
  await writing.click();
  check('收起设置保留正文选区和焦点',!await at('#asset-editor-settings').isVisible()&&await active()==='asset-content'&&
    await content.evaluate(el=>el.selectionStart===0&&el.selectionEnd===8)&&(await at('#asset-content-meter').innerText()).startsWith(body.length+' /'));
  await shot('writing');
  await page.setViewportSize({width:1024,height:768});
  await at('#asset-pane-settings').click();
  check('窄窗口切换设置保留未保存内容',await at('#asset-name').isVisible()&&await content.inputValue()===body);
  await at('#asset-keep-draft').click();
  await at('#asset-dialog').waitFor({state:'hidden'});

  await sizes(1440,'light','100%',900);
  await page.route('**/api/runtime-config/models?*',route=>route.fulfill({json:{
    provider:new URL(route.request().url()).searchParams.get('provider'),source:'本地模型目录',fetched_at:Date.now()/1000,
    models:[{id:'project-review',name:'交付分析模型',efforts:['low','medium','high'],default_effort:'medium'}]
  }}));
  await go('runtimes');
  await at('#runtime-provider').selectOption('codex',{force:true});
  const advanced=at('#codex-runtime-advanced');
  await advanced.locator('summary').click();
  await at('#codex-timeout').fill('92');
  await advanced.locator('summary').click();
  await settle();
  check('收起参数后保留超时值和未保存提示',/92 秒.*未保存/.test(await advanced.locator('summary').innerText()));
  await shot('runtime');
}).catch(error=>{console.error(error);process.exitCode=1;});
