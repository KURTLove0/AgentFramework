/* Exercise pointer gestures in a fresh, disposable mock workspace. */
'use strict';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {chromium} = require('playwright');

async function verify(page, url, directory) {
  const errors = [], checks = [];
  const pass = name => { checks.push(name); console.log('PASS ' + name); };
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => state.connected && !state.busy);
  const libraryAgent = await page.evaluate(async () => {
    const {definition} = await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    // Create the non-default agent first, keeping 材料助手 first in the newest-first list.
    const extra = {name:'风险复核助手', description:'节点库验收', runtime:'mock', model:'', options:{},
      prompt:'核对风险。', skills:[], mcp_servers:[], revision:0, definition};
    const archived = await api('/api/agents', {...extra,name:'已归档的旧智能体'});
    await api('/api/agents/'+archived.id+'/archive',{revision:archived.revision,archived:true});
    const initial = await api('/api/agents', extra);
    const updated = await api('/api/agents/'+initial.id, {...extra, revision:initial.revision, prompt:'逐条复核交付风险。'});
    await api('/api/agents', {name:'材料助手', description:'工作流验收', runtime:'mock', model:'', options:{},
      prompt:'按节点目标整理内容。', skills:[], mcp_servers:[], revision:0, definition});
    const now = Date.now()/1000;
    const asset = await api('/api/knowledge/assets', {
      kind:'KNOWLEDGE', title:'交付标准', content:{text:'交付标准要求列出风险，标明材料来源。'},
      source_uri:'https://example.invalid/workflow-drag', source_version:'1', visibility:'PROJECT',
      effective_at:now-3600, effective_until:now+86400
    });
    await api('/api/knowledge/assets/'+asset.ref+'/review', {});
    await api('/api/knowledge/assets/'+asset.ref+'/publish', {});
    navigate('workflows');
    return {id:updated.id, revision:updated.revision, archived:archived.id};
  });
  await page.waitForFunction(() => !state.busy && state.agents.length && document.querySelector('[data-flow-new]'));
  const dialog = page.locator('#flow-editor-dialog');
  const viewport = dialog.locator('.flow-canvas-viewport');
  const cards = dialog.locator('[data-flow-position]');
  const library = dialog.locator('#flow-node-library');
  const toggleLibrary = dialog.locator('[data-flow-library-toggle]');
  const collapseLibrary = async () => {
    await toggleLibrary.click();
    await library.waitFor({state:'hidden'});
  };
  const discard = async () => {
    await dialog.locator('.dialog-foot [data-close]').click();
    await page.locator('#confirm-submit').click();
    await dialog.waitFor({state:'hidden'});
  };
  const add = dialog.locator('[data-add-flow-node]');
  const goal = dialog.locator('[data-design-field=goal]');
  const output = index => cards.nth(index).locator('[data-flow-output]');
  const input = index => cards.nth(index).locator('[data-flow-input]');
  const execute = dialog.locator('[data-flow-run-all]');
  const execution = dialog.locator('#flow-execution');
  const retry = execution.locator('[data-flow-retry-failed]');
  const executionStatus = status => dialog.locator('#flow-execution[data-status="'+status+'"]').waitFor({timeout:20000});
  const launch = async (button=execute) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url()===url+'/api/workflow-debug' && r.request().method()==='POST'),
      button.click(),
    ]);
    const payload = response.request().postDataJSON();
    assert.equal(payload.mode,'workflow');
    assert.equal(response.status(),202,await response.text());
    return {payload,receipt:await response.json()};
  };
  const replay=page.locator('#flow-replay-dialog');
  const replayItem=id=>replay.locator('[data-replay-item="'+id+'"]');
  const replayCard=node=>replay.locator('[data-replay-node="'+node.id+'"]');
  const replayDetail=async id=>{
    await page.waitForFunction(key=>flowReplay?.detail?.request_id===key&&!flowReplay.job&&!flowReplay.starting,id,{timeout:15000});
    await replay.locator('#flow-replay-stage').waitFor();
    return page.evaluate(()=>flowReplay.detail);
  };
  const inspectHistory=async id=>{
    await replayItem(id).click();
    return replayDetail(id);
  };
  const replayPath=async nodes=>{
    const edges=await replay.locator('#flow-replay-canvas path.flow-path-active[data-flow-from][data-flow-to]')
      .evaluateAll(paths=>paths.map(p=>[p.dataset.flowFrom,p.dataset.flowTo]).sort());
    assert.deepEqual(edges,nodes.slice(1).map((node,i)=>[nodes[i].id,node.id]).sort());
    if(!edges.length)return;
    // A global icon size can clip every path while leaving its data and class intact.
    const geometry=await replay.locator('#flow-replay-canvas').evaluate(canvas=>{
      const svg=canvas.querySelector('svg');
      const bounds=el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height};};
      return {svg:bounds(svg),canvas:bounds(canvas),paths:[...svg.querySelectorAll('path.flow-path-active')].map(path=>{
        const style=getComputedStyle(path);
        return {stroke:style.stroke,width:parseFloat(style.strokeWidth),visible:path.checkVisibility({opacityProperty:true,visibilityProperty:true}),
          length:path.getTotalLength()};
      })};
    });
    for(const key of ['x','y','width','height']){
      assert.ok(Math.abs(geometry.svg[key]-geometry.canvas[key])<2,'历史连线图层未覆盖画布 '+JSON.stringify(geometry));
    }
    for(const edge of geometry.paths){
      assert.ok(edge.visible&&edge.length>0&&edge.width>0&&!['none','transparent','rgba(0, 0, 0, 0)'].includes(edge.stroke),
        '高亮路径必须可见 '+JSON.stringify(edge));
    }
  };
  const replayValues=async tab=>{
    await replay.locator('[data-replay-tab="'+tab+'"]').click();
    return JSON.parse(await replay.locator('#flow-replay-data pre').innerText());
  };
  const closeReplay=async()=>{
    await replay.locator('[data-replay-close]').click();
    await replay.waitFor({state:'hidden'});
  };
  const graph = () => page.evaluate(() => ({nodes:flowDesign.nodes, positions:flowPositions()}));
  const center = async locator => {
    const b = await locator.boundingBox();
    assert.ok(b, '拖拽控件应可见 ' + locator);
    return {x:b.x + b.width / 2, y:b.y + b.height / 2};
  };
  const blank = async (x, y) => {
    const b = await viewport.boundingBox();
    const point = {x:b.x + b.width * x, y:b.y + b.height * y};
    assert.ok(await viewport.evaluate((el, p) => {
      const target = document.elementFromPoint(p.x, p.y);
      return el.contains(target) && !target.closest('[data-flow-position]');
    }, point), '落点必须在画布可见空白区域');
    return dialog.locator('#flow-canvas').evaluate((canvas, {x, y}) => {
      const rect = canvas.getBoundingClientRect();
      return {x, y, logicalX:(x - rect.left) * canvas.offsetWidth / rect.width,
        logicalY:(y - rect.top) * canvas.offsetHeight / rect.height};
    }, point);
  };
  const drag = async (source, target, cancel = false, preview = '') => {
    const start = await center(source);
    assert.ok(await source.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), start),
      '拖拽起点必须可见且未被遮挡 ' + source);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, {steps:12});
    if (preview) {
      assert.ok(await dialog.locator('.flow-drop-preview').isVisible());
      assert.ok(await dialog.locator('.flow-link-preview').isVisible());
      await page.screenshot({path:path.join(directory, preview + '.png')});
    }
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  const checkDrop = async (count, point, parents) => {
    assert.equal(await cards.count(), count, '拖放后应恰好新增一个节点');
    const node = (await graph()).nodes[count - 1];
    assert.deepEqual(node.depends_on, parents);
    const card = cards.nth(count - 1);
    assert.equal(await card.locator('[data-flow-select]').getAttribute('aria-pressed'), 'true');
    const {x, y, w, h} = await card.evaluate(c => ({x:c.offsetLeft, y:c.offsetTop, w:c.offsetWidth, h:c.offsetHeight}));
    assert.ok(point.logicalX >= x - 12 && point.logicalX <= x + w + 12 &&
      point.logicalY >= y - 12 && point.logicalY <= y + h + 12, '节点应位于鼠标放开的画布坐标');
    return node.id;
  };
  async function verifyLargeCanvas(){
    await page.locator('[data-flow-new]').first().click();
    await dialog.locator('#flow-name').fill('多节点画布');
    await dialog.locator('#flow-metadata>summary').click();
    await library.locator('[data-flow-library-kind=retrieval]').click();
    await dialog.locator('[data-retrieval-field=query]').fill('交付标准');
    await library.locator('[data-flow-library-kind=branch]').click();
    const count=dialog.locator('[data-condition-field=value]');
    await count.fill('');
    await cards.nth(0).locator('[data-flow-select]').click();
    await execute.click();
    await dialog.locator('#flow-editor-error').filter({hasText:'引用数量'}).waitFor();
    assert.equal(await count.inputValue(),'');
    await count.fill('0');
    assert.equal(await page.evaluate(()=>serializeFlowDesign()[1].condition.value),0);
    await cards.nth(1).locator('[data-flow-port=true]').click();
    await add.click();
    const full='已'.repeat(1995);
    await goal.fill(full);
    await dialog.locator('[data-flow-variables=goal]>summary').click();
    await dialog.locator('[data-flow-variable="content"]').first().dragTo(goal);
    assert.equal(await goal.inputValue(),full);
    assert.equal((await graph()).nodes.at(-1).goal,full);
    pass('清空引用数量后切换节点不会把空值当成 0，拖放超长变量不会留下半个表达式');
    await goal.fill('整理输入');
    for(let i=3;i<13;i++){
      await output(i-1).click();
      await add.click();
      await goal.fill('检查步骤 '+i);
    }
    const before=await graph();
    await dialog.locator('.flow-tools-more>summary').click();
    await dialog.locator('[data-flow-fit]').click();
    await dialog.locator('.flow-tools-more>summary').click();
    for(const scale of [100,200,100]){
      await page.evaluate(s=>document.documentElement.style.fontSize=s+'%',scale);
      await page.waitForFunction(()=> {
        const box=document.querySelector('#flow-canvas-region').getBoundingClientRect();
        const all=[...document.querySelectorAll('#flow-canvas [data-flow-position]')];
        return all.length===13&&all.every(card=>{
          const rect=card.getBoundingClientRect();
          return rect.width>0&&rect.left>=box.left-1&&rect.right<=box.right+1&&
            rect.top>=box.top-1&&rect.bottom<=box.bottom+1;
        });
      },null,{timeout:5000});
    }
    assert.ok(await page.evaluate(()=>persistFlowDraft()&&readFlowDraft().zoom<.35));
    await cards.first().locator('[data-flow-select]').click();
    assert.equal(await page.evaluate(()=>flowCanvasZoom()),1);
    await drag(cards.first().locator('[data-flow-select]'),await center(cards.nth(1)));
    assert.deepEqual(await graph(),before);
    assert.match(await dialog.locator('#flow-designer-status').innerText(),/恢复原位置/);
    pass('13 个串联节点在 100% 和 200% 字号下均可完整适配，点击放大定位，重叠落点恢复原位置');
    await discard();
  }
  async function verifyLibrary() {
    await page.locator('[data-flow-new]').first().click();
    await dialog.locator('#flow-metadata > summary').click();
    await library.waitFor();
    const seed = (await graph()).nodes[0];
    const search = library.locator('#flow-library-search');
    const agent = library.locator('[data-flow-library-agent="' + libraryAgent.id + '"]');
    const other = library.locator('[data-flow-library-agent="' + seed.agent_id + '"]');
    assert.notEqual(libraryAgent.id, seed.agent_id);
    assert.equal(await library.locator('[data-flow-library-agent="' + libraryAgent.archived + '"]').count(), 0);
    assert.ok(await agent.isVisible() && await other.isVisible());
    await search.fill('已归档的旧智能体');
    assert.equal(await library.locator('button').count(), 0);
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    assert.ok(await dialog.isVisible());
    await search.fill('风险复核');
    await other.waitFor({state:'hidden'});
    assert.ok(await agent.isVisible());
    assert.ok(await page.evaluate(() => !flowEditorIsDirty()), '搜索不应修改工作流');
    const start = await blank(.23, .68);
    await drag(agent, start);
    const source = await checkDrop(1, start, []);
    assert.notEqual(source, seed.id);
    const node = (await graph()).nodes[0];
    assert.equal(node.agent_id, libraryAgent.id);
    assert.equal(node.agent_revision, libraryAgent.revision);
    assert.equal(await dialog.locator('[data-design-field=agent_id]').inputValue(), libraryAgent.id);
    await goal.fill('核对材料中的交付风险。');
    await search.fill('');
    await other.waitFor();
    pass('节点库可搜索已有智能体，拖入非默认智能体替换预置起点并绑定指定版本');

    const branchTool = library.locator('[data-flow-library-kind=branch]');
    const before = await graph();
    await drag(branchTool, await blank(.74,.28), true);
    assert.deepEqual(await graph(), before, '取消分支拖放不应留下部分节点');
    await drag(branchTool, await blank(.74, .28));
    const split = await graph();
    assert.equal(split.nodes.length, 2);
    const branch = split.nodes[1];
    assert.equal(branch.type, 'if');
    assert.equal(branch.agent_id, undefined);
    assert.equal(branch.goal, undefined);
    assert.deepEqual(branch.depends_on, [source]);
    assert.equal(branch.condition.source, source);
    assert.equal(await goal.count(), 0);
    assert.equal(await dialog.locator('[data-design-field=agent_id]').count(), 0);
    const port = side => cards.nth(1).locator('[data-flow-port="'+side+'"]');
    assert.equal(await output(1).count(), 2);
    assert.ok((await center(port('true'))).y < (await center(port('false'))).y);
    pass('条件分支是独立 IF 节点，有两个可拖动的输出端口，无智能体和节点目标');

    const predicate = field => dialog.locator('[data-condition-field="'+field+'"]');
    await predicate('field').selectOption('citations_count',{force:true});
    await predicate('operator').selectOption('gte',{force:true});
    await predicate('value').fill('0');
    assert.deepEqual((await graph()).nodes[1].condition, {field:'citations_count', source, operator:'gte', value:0});
    await predicate('field').selectOption('content',{force:true});
    await predicate('operator').selectOption('contains',{force:true});
    await predicate('value').fill('需升级');
    const incoming = dialog.locator('[data-flow-disconnect="'+source+'"]');
    await incoming.focus();
    await incoming.press('Enter');
    const orphan = (await graph()).nodes[1];
    assert.deepEqual(orphan.depends_on, []);
    assert.equal(orphan.condition.source, '');
    assert.equal(orphan.condition.value, '需升级');
    await drag(output(0), await center(input(1)));
    assert.equal((await graph()).nodes[1].condition.source, source);
    pass('断开和重新连接 IF 输入保留原有判断条件，引用数量允许零边界');

    const retrieval = await blank(.23, .28);
    await drag(library.locator('[data-flow-library-kind=retrieval]'), retrieval);
    await checkDrop(3, retrieval, []);
    assert.equal((await graph()).nodes[2].type,'retrieval');
    assert.equal(await goal.count(),0);
    assert.equal(await dialog.locator('[data-design-field=agent_id]').count(),0);
    await dialog.locator('[data-retrieval-field=query]').fill('交付标准');
    await dialog.locator('[data-retrieval-field=top_k]').fill('5');
    const withRetrieval = await graph();
    assert.deepEqual(withRetrieval.nodes[2].retrieval, {query:'交付标准', top_k:5});
    await drag(output(2), await center(input(0)));
    const variables=key=>dialog.locator('[data-flow-variables="'+key+'"]');
    const insert=async (key,name)=>variables(key).locator('[data-flow-variable="'+name+'"]').click();
    const searchNode=withRetrieval.nodes[2];
    await goal.fill('核对材料中的交付风险，共有若干条资料。');
    await goal.evaluate(e=>e.setSelectionRange(e.value.indexOf('若干'),e.value.indexOf('若干')+2));
    await variables('goal').locator('summary').click();
    await insert('goal','count');
    assert.equal(await goal.inputValue(),'核对材料中的交付风险，共有{{nodes.'+searchNode.id+'.count}}条资料。');
    assert.match(await dialog.locator('[data-flow-references=goal]').innerText(),/知识检索 · 结果数量/);
    await cards.nth(1).locator('[data-flow-select]').click();
    await variables('value').locator('summary').click();
    await variables('value').locator('[data-flow-variable-source]').selectOption(searchNode.id,{force:true});
    await predicate('value').evaluate(e=>e.setSelectionRange(e.value.length,e.value.length));
    await insert('value','count');
    assert.equal(await predicate('value').inputValue(),'需升级{{nodes.'+searchNode.id+'.count}}');
    pass('点击变量可替换目标中的选区，文本条件可插入间接上游的输出');
    await drag(output(2), await center(input(1)));
    assert.deepEqual((await graph()).nodes[1].depends_on, [source], '禁止为 IF 接入第二个上游');
    const wired = await graph();
    await collapseLibrary();
    await toggleLibrary.click();
    await library.waitFor();
    assert.deepEqual(await graph(), wired, '收起再展开节点库应保留工作流与布局');
    pass('节点库拖入知识检索可配置查询和条数，折叠展开后保留连接');

    await viewport.focus();
    for(let i=0;i<3;i++)await page.keyboard.press('-');
    await drag(agent, await blank(.83,.24));
    await dialog.locator('[data-design-field=name]').fill('升级复核');
    await goal.fill('给出需要升级处理的风险。');
    await drag(other, await blank(.83,.64));
    await dialog.locator('[data-design-field=name]').fill('常规处理');
    await goal.fill('整理常规风险。');
    const unlinked = await graph();
    await drag(port('false'),await center(input(4)),true);
    assert.deepEqual(await graph(),unlinked,'取消 False 连线不应影响其他连线');
    await drag(port('true'),await center(input(3)));
    await drag(port('false'),await center(cards.nth(4)));
    const linked = await graph();
    const [yes,no] = linked.nodes.slice(3);
    for(const [side,child] of [['true',yes],['false',no]]){
      assert.deepEqual(child.depends_on,[branch.id]);
      assert.deepEqual(child.input_ports,{[branch.id]:side});
      const y = await dialog.locator('.flow-edges > path.flow-route-'+side).evaluate(el=>{
        const p=el.getPointAtLength(0);
        return new DOMPoint(p.x,p.y).matrixTransform(el.getScreenCTM()).y;
      });
      assert.ok(Math.abs(y-(await center(port(side))).y)<2,'线条起始位置应对齐端口');
    }
    await drag(port('true'),await center(input(4)));
    assert.deepEqual(await graph(),linked,'不能覆盖同一目标已选择的互斥端口');
    pass('缩放后分别从 True 和 False 拖到下游，连线坐标和保存的端口一致');
    const link = dialog.locator('[data-flow-disconnect="'+branch.id+'"][data-flow-to="'+no.id+'"]');
    await link.press('Enter');
    assert.equal((await graph()).nodes[4].input_ports,undefined);
    await dialog.locator('[data-flow-undo]').click();
    assert.deepEqual(await graph(),linked);
    await link.press('Enter');
    await port('false').click();
    await input(4).click();
    const selectedPort = dialog.locator('[data-flow-dependency="'+branch.id+'"]');
    assert.equal(await selectedPort.inputValue(),'false');
    await selectedPort.selectOption('true',{force:true});
    assert.equal((await graph()).nodes[4].input_ports[branch.id],'true');
    await selectedPort.selectOption('false',{force:true});
    assert.deepEqual(await graph(),linked);
    pass('断线清除端口，撤销、点击连线和配置区切换均保留正确路由');

    await cards.nth(1).locator('[data-flow-select]').click();
    await dialog.locator('#flow-inspector').evaluate(el=>el.scrollTop=0);
    await page.screenshot({path:path.join(directory, 'workflow-library.png')});
    await drag(library.locator('[data-flow-library-kind=merge]'),await center(cards.nth(3)));
    const joined=(await graph()).nodes[5];
    assert.equal(joined.type,'merge');
    assert.equal(await goal.count(),0);
    assert.equal(await dialog.locator('[data-design-field=agent_id]').count(),0);
    assert.deepEqual(joined.depends_on,[yes.id,no.id]);
    assert.equal(await dialog.locator('[data-design-field=join]').inputValue(),'any');
    await output(5).click();
    await other.click();
    await goal.fill('汇总已验收的风险结论。');
    await goal.evaluate(e=>e.setSelectionRange(e.value.length,e.value.length));
    await variables('goal').locator('summary').click();
    await insert('goal','content');
    assert.equal(await goal.inputValue(),'汇总已验收的风险结论。{{nodes.'+joined.id+'.content}}');
    assert.equal(await variables('goal').locator('option').count(),6);
    pass('汇合独立收集两路结果，下游智能体可引用汇合正文与全部祖先节点');
    await dialog.locator('.flow-tools-more>summary').click();
    await dialog.locator('[data-flow-arrange]').click();
    await dialog.locator('.flow-tools-more>summary').click();
    await dialog.locator('[data-flow-fit]').click();
    const complete = await graph();
    const merge = complete.nodes[5];
    assert.deepEqual(merge.depends_on, [yes.id,no.id]);
    assert.equal(merge.join, 'any');
    await cards.nth(1).locator('[data-flow-select]').click();
    await dialog.locator('#flow-inspector').evaluate(el=>el.scrollTop=0);
    await page.screenshot({path:path.join(directory,'workflow-library-merge.png')});
    await cards.nth(5).locator('[data-flow-debug-run]').click();
    const debugPanel=dialog.locator('#flow-debug-panel');
    await cards.nth(5).locator('[data-flow-debug-view][data-status=SUCCEEDED]').waitFor({timeout:15000});
    await debugPanel.locator('[data-debug-field="items[0].node_id"]').waitFor();
    assert.equal(await cards.nth(6).locator('[data-flow-debug-view]').isHidden(),true);
    await debugPanel.locator('#flow-debug-source').selectOption(branch.id);
    await debugPanel.locator('[data-debug-field=matched]').waitFor();
    const route=await page.evaluate(id=>flowDebug.rows.get(id).output.matched,branch.id);
    assert.equal(typeof route,'boolean');
    assert.equal(await cards.nth(route?4:3).locator('[data-flow-debug-view]').getAttribute('data-status'),'SKIPPED');
    await debugPanel.locator('[data-flow-debug-tab=input]').click();
    await debugPanel.locator('[data-flow-debug-json]').click();
    assert.equal(JSON.parse(await debugPanel.locator('pre').innerText()).condition.value,'需升级1');
    assert.deepEqual(await graph(),complete);
    pass('调试汇合只运行必要的上游，可逐个核对 IF 判断、未选分支和汇合项');
    await toggleLibrary.click();
    await library.waitFor();
    const history=await verifyCanvasExecution(complete);
    await dialog.locator('#flow-metadata > summary').click();
    await dialog.locator('#flow-name').fill('节点库分支验收');
    await dialog.locator('[type=submit]').click();
    await dialog.waitFor({state:'hidden'});
    assert.ok(await page.evaluate(() => !readFlowDraft()));
    await page.locator('[data-edit-flow]').first().click();
    await dialog.waitFor();
    assert.deepEqual(await graph(), complete);
    const savedId=await dialog.locator('#flow-editor-form').getAttribute('data-id');
    await dialog.locator('[data-flow-history-open=editor]').click();
    await replayItem(history.rerun).waitFor();
    const bound=await inspectHistory(history.initial);
    assert.equal(bound.workflow_id,savedId);
    assert.equal(bound.nodes[branch.id].output.matched,true);
    assert.equal(bound.definition.nodes[1].condition.value,'核对材料');
    await closeReplay();
    assert.deepEqual(await graph(),complete);
    assert.equal(await page.evaluate(()=>flowEditorIsDirty()),false);
    pass('未命名草稿保存后仍可查看旧版本的执行历史，关闭回放不影响当前版本');
    await dialog.locator('.dialog-foot [data-close]').click();
    await page.locator('[data-start-flow]').first().click();
    await page.waitForFunction(() => flowStartEditor?.ready && !flowStartEditor.opening);
    await page.locator('#flow-start-form [type=submit]').click();
    await page.waitForFunction(()=>state.flowDetail?.run?.status==='SUCCEEDED',{},{timeout:60000});
    const result=await page.evaluate(()=>state.flowDetail.run.nodes);
    assert.equal(result[searchNode.id].run_id,null);
    assert.equal(result[searchNode.id].output.count,1);
    assert.equal(result[source].resolved_goal,'核对材料中的交付风险，共有1条资料。');
    assert.equal(result[branch.id].routing.condition.value,'需升级1');
    assert.equal(result[branch.id].status,'SUCCEEDED');
    assert.equal(result[merge.id].run_id,null);
    assert.equal(result[merge.id].output.count,1);
    assert.equal(result[complete.nodes[6].id].resolved_goal,'汇总已验收的风险结论。'+result[merge.id].output.content);
    pass('运行时检索与汇合均不创建智能体任务，目标与条件使用当次输出');
    assert.equal(result[branch.id].run_id,null);
    const matched=result[branch.id].routing.matched;
    assert.equal(typeof matched,'boolean');
    const active=matched?yes:no, skipped=matched?no:yes;
    assert.equal(result[active.id].status,'SUCCEEDED');
    assert.equal(result[skipped.id].status,'SKIPPED');
    assert.equal(result[skipped.id].run_id,null);
    assert.equal(result[active.id].inputs[0].run_id,result[source].run_id);
    assert.deepEqual(result[merge.id].inputs.map(i=>i.node_id),[active.id]);
    const binding=page.locator('#flow-run-detail .flow-run-nodes>li').nth(1).locator('.flow-run-node-meta').first();
    const expectedRoute='条件分支 · '+(matched?'True':'False')+' → '+active.name;
    await binding.filter({hasText:expectedRoute}).waitFor({state:'visible'});
    assert.equal(await binding.innerText(),expectedRoute);
    pass('保存重开后 IF 透传已验收的结果，运行详情显示命中方向，汇合只接收成功路径');
    const runId=await page.evaluate(()=>state.flowDetail.run.id);
    await page.locator('#flow-run-detail [data-flow-history-open=formal]').click();
    const formal=await replayDetail(runId);
    assert.equal(formal.source,'formal');
    assert.equal(formal.workflow_id,savedId);
    assert.equal(formal.nodes[branch.id].output.matched,matched);
    assert.equal(formal.nodes[active.id].duration_ms,result[active.id].duration_ms);
    assert.equal(await replayCard(skipped).getAttribute('data-status'),'SKIPPED');
    await replayPath([searchNode,complete.nodes[0],branch,active,merge,complete.nodes[6]]);
    await replayCard(merge).click();
    assert.deepEqual(await replayValues('output'),result[merge.id].output);
    assert.deepEqual((await replayValues('input')).inputs.map(i=>i.node_id),[active.id]);
    await page.screenshot({path:path.join(directory,'workflow-replay-formal.png')});
    const {payload:fork}=await launch(replay.locator('[data-replay-rerun]'));
    assert.equal(fork.start_node_id,merge.id);
    assert.equal(fork.workflow_id,savedId);
    assert.equal(fork.rerun_of,undefined);
    const isolated=await replayDetail(fork.request_id);
    assert.equal(isolated.source,'canvas');
    assert.equal(isolated.status,'SUCCEEDED');
    assert.equal(isolated.reused,0);
    assert.deepEqual(isolated.nodes[merge.id].input_ids,[active.id]);
    await replay.locator('[data-replay-source=formal]').click();
    assert.deepEqual(await replayDetail(runId),formal);
    assert.equal(await replay.locator('[data-replay-item]').count(),1);
    await replay.locator('[data-replay-source=canvas]').click();
    const draft=await inspectHistory(history.initial);
    assert.equal(draft.source,'canvas');
    assert.equal(draft.workflow_id,savedId);
    await closeReplay();
    assert.equal(await page.evaluate(()=>state.flowDetail.run.id),runId);
    pass('从正式运行记录回放实际命中路径、耗时及汇合输入输出，切换画布记录后仍保留原正式运行');
    await page.locator('#flow-run-detail [data-flow-history-open=formal]').click();
    await replayDetail(runId);
    await replayCard(skipped).click();
    assert.ok(await replay.locator('[data-replay-pin]').isHidden());
    await replayCard(merge).click();
    await replay.locator('[data-replay-pin]').click();
    await dialog.waitFor();
    await page.waitForFunction(id=>!flowPinBusy()&&flowDebug.pins.has(id),merge.id);
    assert.deepEqual(await page.evaluate(id=>flowDebug.pins.get(id).output,merge.id),result[merge.id].output);
    assert.ok(await page.evaluate(()=>!flowEditorIsDirty()));
    await dialog.locator('[data-flow-unpin]').click();
    await page.waitForFunction(()=>!flowDebug.pins.size&&!flowPinBusy());
    await dialog.locator('.dialog-foot [data-close]').click();
    await dialog.waitFor({state:'hidden'});
    pass('从正式运行详情直接打开当前工作流并固定汇合输出，跳过的分支不提供固定入口');
    await page.evaluate(()=>{state.flowSection='definitions';navigate('workflows');});
    await page.waitForFunction(()=>!state.busy && !!document.querySelector('[data-flow-new]'));
  }

  async function verifyCanvasExecution(complete){
    const [source,branch,lookup,yes,no,merge,report]=complete.nodes;
    const card=node=>dialog.locator('[data-flow-position="'+node.id+'"]');
    const select=node=>card(node).locator('[data-flow-select]').click();
    const badge=node=>card(node).locator('[data-flow-debug-view]');
    const rows=()=>page.evaluate(()=>Object.fromEntries(flowDebug.rows));
    const highlighted=()=>dialog.locator('path.flow-path-active[data-flow-from][data-flow-to]').evaluateAll(
      edges=>edges.map(edge=>[edge.dataset.flowFrom,edge.dataset.flowTo,edge.dataset.status]).sort());
    const route=async (path,lastStatus='SUCCEEDED')=>{
      const expected=path.slice(1).map((node,i)=>[path[i].id,node.id,i===path.length-2?lastStatus:'SUCCEEDED']);
      assert.deepEqual(await highlighted(),expected.sort(),'只能高亮本次实际传递输入的连线');
    };
    const timed=async (node,status='SUCCEEDED')=>{
      assert.equal(await badge(node).getAttribute('data-status'),status,node.name);
      const elapsed=card(node).locator('[data-flow-duration]');
      assert.ok(await elapsed.isVisible(),node.name+' 应展示实际耗时');
      assert.match(await elapsed.innerText(),/\d+(?:\.\d+)?\s*(?:ms|s|毫秒|秒)/,node.name);
    };
    const comparison=dialog.locator('[data-condition-field=value]');
    assert.equal(await dialog.locator('#flow-name').inputValue(),'');
    await select(branch);
    await comparison.fill('核对材料');
    await collapseLibrary();
    const before=await page.evaluate(()=>flowEditorSnapshot());
    const {payload:started}=await launch();
    assert.equal(started.nodes.length,7);
    assert.ok(!started.retry_of);
    await executionStatus('SUCCEEDED');
    assert.equal(await page.evaluate(()=>flowEditorSnapshot()),before);
    const first=await rows();
    assert.ok(Object.values(first).every(row=>!row.reused),'整图运行不应复用单节点调试数据');
    assert.equal(first[branch.id].output.matched,true);
    assert.equal(await badge(no).getAttribute('data-status'),'SKIPPED');
    assert.ok(await badge(no).locator('[data-flow-duration]').isHidden());
    assert.equal(await execution.locator('progress').evaluate(el=>el.value),complete.nodes.length);
    assert.deepEqual(first[merge.id].inputs.map(i=>i.node_id),[yes.id]);
    const active=[lookup,source,branch,yes,merge,report];
    for(const node of active)await timed(node);
    await route(active);
    await page.mouse.move(8,8);
    await page.screenshot({path:path.join(directory,'workflow-canvas-success.png')});
    pass('未命名草稿可整图运行，卡片显示状态与耗时，仅高亮实际命中的 True 路径及汇合输入');

    // Recreate the SVG and node cards, then switch to the compact layout.
    await select(no);
    await page.setViewportSize({width:1024,height:900});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='200%';
      document.documentElement.dataset.theme='light';
    });
    await dialog.locator('#flow-pane-canvas').click();
    await route(active);
    await timed(report);
    for(const box of [execution,dialog.locator('.flow-editor-body')]){
      assert.ok(await box.evaluate(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth+1),'大字号下运行状态不应横向溢出');
    }
    await page.screenshot({path:path.join(directory,'workflow-canvas-large.png')});
    await page.setViewportSize({width:1600,height:1080});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='100%';
      document.documentElement.dataset.theme='dark';
    });
    await select(branch);
    await route(active);
    pass('选择未命中分支、切换外观及 1024px 和 200% 字号重绘后保留真实执行路径');

    // Switch to False, then request a real but absent search item to fail
    // expansion after the preceding Agent and IF have successfully run.
    await comparison.fill(branch.condition.value);
    await executionStatus('STALE');
    await select(no);
    await goal.fill('{{nodes.'+lookup.id+'.items[7].title}}');
    await select(report);
    const {payload:failed}=await launch();
    assert.ok(!failed.retry_of);
    await executionStatus('FAILED');
    await timed(no,'FAILED');
    const broken=await rows();
    assert.equal(broken[branch.id].output.matched,false);
    assert.match(broken[no.id].error,/items\[7\]/);
    assert.match(await execution.locator('[data-flow-execution-error]').innerText(),/items\[7\]/);
    assert.equal(await card(no).locator('[data-flow-select]').getAttribute('aria-pressed'),'true');
    for(const node of [merge,report])assert.equal(await badge(node).getAttribute('data-status'),'BLOCKED');
    assert.equal(broken[report.id].output,null);
    assert.ok(await retry.isVisible());
    await route([lookup,source,branch,no],'FAILED');
    await page.screenshot({path:path.join(directory,'workflow-canvas-failed.png')});
    pass('重新运行会清除旧路径，缺失字段使 False 分支失败并阻止下游继续');

    await select(report);
    await execution.locator('[data-flow-execution-locate]').click();
    const panel=dialog.locator('#flow-debug-panel');
    await panel.locator('.inline-error').waitFor();
    assert.equal(await panel.locator('#flow-debug-source').inputValue(),no.id);
    assert.match(await panel.locator('.inline-error').innerText(),/items\[7\]/);
    await panel.locator('[data-flow-debug-tab=input]').click();
    await panel.locator('[data-flow-debug-json]').click();
    assert.deepEqual(JSON.parse(await panel.locator('pre').innerText()).inputs,broken[no.id].inputs);
    await page.screenshot({path:path.join(directory,'workflow-canvas-locate.png')});
    await dialog.locator('[data-flow-debug-toggle]').click();
    pass('定位失败节点会选回出错分支并打开调试面板，可核对失败原因与实际输入');

    await goal.fill(no.goal);
    await executionStatus('STALE');
    const {payload:resumed}=await launch(retry);
    assert.equal(resumed.retry_of,failed.request_id);
    assert.notEqual(resumed.request_id,failed.request_id);
    await executionStatus('SUCCEEDED');
    const final=await rows();
    for(const node of [lookup,source,branch]){
      assert.equal(final[node.id].reused,true,node.name+' 应复用');
      assert.match(await badge(node).innerText(),/复用/);
      assert.deepEqual(final[node.id].output,broken[node.id].output);
    }
    for(const node of [no,merge,report]){
      await timed(node);
      assert.equal(final[node.id].reused,false,node.name+' 应重新执行');
    }
    assert.equal(final[yes.id].status,'SKIPPED');
    assert.deepEqual(final[merge.id].inputs.map(i=>i.node_id),[no.id]);
    assert.equal(final[report.id].resolved_goal,'汇总已验收的风险结论。'+final[merge.id].output.content);
    await route([lookup,source,branch,no,merge,report]);
    assert.ok(await retry.isHidden());
    assert.deepEqual(await graph(),complete);
    await page.screenshot({path:path.join(directory,'workflow-canvas-retry.png')});
    pass('修复后从失败节点重试可复用验收过的上游，继续汇合和交付并保留模板与布局');

    await select(merge);
    const {payload:fromMerge}=await launch(dialog.locator('[data-flow-run-from="'+merge.id+'"]'));
    assert.equal(fromMerge.start_node_id,merge.id);
    assert.equal(fromMerge.rerun_of,resumed.request_id);
    await executionStatus('SUCCEEDED');
    const partial=await rows();
    for(const node of [lookup,source,branch,no])assert.equal(partial[node.id].reused,true);
    for(const node of [merge,report]){
      assert.equal(partial[node.id].reused,false);
      await timed(node);
    }
    await route([lookup,source,branch,no,merge,report]);
    assert.deepEqual(await graph(),complete);
    pass('画布从已成功的汇合节点重跑，可复用有效输入并重新执行交付节点');

    const snapshot=await page.evaluate(()=>flowEditorSnapshot());
    const posts=[];
    const track=request=>{
      if(request.method()==='POST'&&request.url()===url+'/api/workflow-debug')posts.push(request.postDataJSON());
    };
    page.on('request',track);
    await dialog.locator('[data-flow-history-open=editor]').click();
    await replayDetail(fromMerge.request_id);
    const ids=await replay.locator('[data-replay-item]').evaluateAll(items=>items.map(item=>item.dataset.replayItem));
    assert.deepEqual(ids,[fromMerge.request_id,resumed.request_id,failed.request_id,started.request_id]);
    assert.ok(await replay.locator('[data-replay-source=formal]').isHidden());

    const mistake=await inspectHistory(failed.request_id);
    assert.equal(mistake.failed_node_id,no.id);
    assert.match(await replay.locator('#flow-replay-data').innerText(),/items\[7\]/);
    assert.equal(await replayCard(no).getAttribute('data-status'),'FAILED');
    assert.equal(await replayCard(report).getAttribute('data-status'),'BLOCKED');
    await replayPath([lookup,source,branch,no]);
    assert.deepEqual((await replayValues('input')).inputs,broken[no.id].inputs);
    await page.screenshot({path:path.join(directory,'workflow-replay-failed.png')});
    pass('草稿执行历史按时间倒序排列，失败记录可核对当时的路径、错误、实际输入和未执行的下游');

    const original=await inspectHistory(started.request_id);
    assert.deepEqual(original.definition.nodes,started.nodes);
    assert.deepEqual(original.positions,started.positions);
    assert.equal(original.nodes[branch.id].output.matched,true);
    assert.equal(await replayCard(no).getAttribute('data-status'),'SKIPPED');
    for(const node of active){
      assert.equal(await replayCard(node).getAttribute('data-status'),'SUCCEEDED');
      assert.match(await replayCard(node).innerText(),/\d+(?:\.\d+)?\s*(?:ms|s)/);
      assert.equal(original.nodes[node.id].duration_ms,first[node.id].duration_ms);
    }
    await replayPath(active);
    await replayCard(merge).click();
    assert.deepEqual(await replayValues('output'),first[merge.id].output);
    assert.deepEqual((await replayValues('input')).inputs,first[merge.id].inputs);
    await page.screenshot({path:path.join(directory,'workflow-replay-success.png')});
    pass('修改条件后仍可回放旧版 True 路径、节点耗时与原始输入输出，保留当时的图和布局');

    await page.setViewportSize({width:1024,height:900});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='200%';
      document.documentElement.dataset.theme='light';
    });
    await replay.locator('[data-replay-list]').click();
    await replay.locator('#flow-replay-sidebar').waitFor({state:'hidden'});
    await replayPath(active);
    await page.screenshot({path:path.join(directory,'workflow-replay-large.png')});
    assert.ok(await replay.evaluate(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth+1),
      '回放对话框在 1024 像素和 200% 字号下不能横向溢出');
    assert.ok(await replay.locator('[data-replay-rerun]').evaluate(button=>{
      const rect=button.getBoundingClientRect(),bounds=button.closest('dialog').getBoundingClientRect();
      return rect.height>0&&rect.bottom<=bounds.bottom&&rect.top>=bounds.top;
    }),'大字号下重跑按钮应保留在视口内');
    await page.setViewportSize({width:1600,height:1080});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='100%';
      document.documentElement.dataset.theme='dark';
    });
    await replay.locator('[data-replay-list]').click();
    await replay.locator('#flow-replay-sidebar').waitFor();
    const seek=replay.locator('#flow-replay-seek');
    const play=replay.locator('[data-replay-play]');
    await seek.press('Home');
    await replayPath([]);
    assert.equal(await replayCard(lookup).getAttribute('data-status'),'PENDING');
    assert.equal(await replay.locator('#flow-replay-data pre').count(),0);
    await play.click();
    await page.waitForFunction(()=>flowReplay.step>0);
    await play.click();
    await seek.press('Home');
    await replay.locator('[data-replay-next]').click();
    assert.equal(await replayCard(lookup).getAttribute('data-status'),'SUCCEEDED');
    assert.equal(await replayCard(source).getAttribute('data-status'),'PENDING');
    await replay.locator('[data-replay-next]').click();
    await replayPath([lookup,source]);
    await replay.locator('[data-replay-prev]').click();
    await replayPath([]);
    await seek.press('End');
    await replayPath(active);
    assert.deepEqual(posts,[],'仅播放和变更进度不能触发工作流执行');
    pass('播放、暂停、单步进退和进度条定位只显示已到达的数据与路径，回放不会调用智能体');

    await replayCard(yes).click();
    const {payload:rerun}=await launch(replay.locator('[data-replay-rerun]'));
    assert.equal(rerun.start_node_id,yes.id);
    assert.equal(rerun.rerun_of,started.request_id);
    assert.deepEqual(rerun.nodes,started.nodes);
    const repeated=await replayDetail(rerun.request_id);
    assert.equal(repeated.status,'SUCCEEDED');
    assert.equal(repeated.nodes[branch.id].output.matched,true);
    for(const node of [lookup,source,branch])assert.equal(repeated.nodes[node.id].reused,true);
    for(const node of [yes,merge,report]){
      assert.equal(repeated.nodes[node.id].reused,false);
      assert.equal(repeated.nodes[node.id].status,'SUCCEEDED');
    }
    await replayPath(active);
    assert.equal(posts.length,1);
    page.off('request',track);
    await page.screenshot({path:path.join(directory,'workflow-replay-rerun.png')});
    assert.deepEqual(await inspectHistory(started.request_id),original);
    await inspectHistory(resumed.request_id);
    const remove=replay.locator('[data-replay-delete]');
    await remove.click();
    assert.match(await remove.innerText(),/确认/);
    assert.ok(await replayItem(resumed.request_id).isVisible());
    await remove.click();
    await replayDetail(rerun.request_id);
    assert.equal(await replayItem(resumed.request_id).count(),0);
    assert.ok(await replayItem(started.request_id).isVisible());
    pass('需二次确认才能删除单次画布运行，列表保留原始快照和独立重跑记录');
    await closeReplay();
    assert.equal(await page.evaluate(()=>flowEditorSnapshot()),snapshot);
    assert.deepEqual(await graph(),complete);
    assert.deepEqual(await rows(),partial);
    await route([lookup,source,branch,no,merge,report]);
    pass('从历史任意成功节点重新执行生成新记录，复用上游，原记录和画布中的不同草稿与执行结果保持不变');
    return {initial:started.request_id,rerun:rerun.request_id};
  }

  async function verifyCanvasStop(large){
    // Let the first poll update the canvas. Hold the next one until we
    // have checked the displayed snapshot and requested cancellation.
    let release,polled=false;
    const gate=new Promise(resolve=>{release=resolve;});
    await page.route('**/api/workflow-debug/*',async route=>{
      if(polled)await gate;
      polled=true;
      await route.continue();
    },{times:2});
    await collapseLibrary();
    const stop=execution.locator('[data-flow-stop-all]');
    const {payload,receipt}=await launch();
    let terminal=receipt.status;
    try{
      assert.equal(payload.nodes.length,large.nodes.length);
      if(receipt.status==='RUNNING'){
        await page.waitForFunction(ms=>!flowDebug.job||flowDebug.execution.duration>ms,receipt.duration_ms);
        terminal=await execution.getAttribute('data-status');
      }
      if(terminal==='RUNNING'){
        await stop.waitFor();
        assert.ok(await execute.isDisabled());
        assert.ok(await cards.first().locator('[data-flow-debug-run]').isDisabled());
        assert.ok(await retry.isHidden());
        assert.equal(await execution.locator('progress').evaluate(el=>el.max),large.nodes.length);
        const active=await page.evaluate(()=>[...flowDebug.rows].find(([,row])=>row.status==='RUNNING'));
        if(active){
          const [id,row]=active;
          const badge=cards.locator('[data-flow-debug-view="'+id+'"][data-status=RUNNING]');
          const time=badge.locator('[data-flow-duration]');
          assert.ok(await time.isVisible());
          if(row.duration_ms<1000)assert.equal(await time.innerText(),row.duration_ms+' ms');
          for(const input of row.inputs){
            const edge=dialog.locator('path[data-flow-from="'+input.node_id+'"][data-flow-to="'+id+'"].flow-path-active');
            assert.equal(await edge.getAttribute('data-status'),'RUNNING');
          }
        }
        await page.screenshot({path:path.join(directory,'workflow-canvas-running.png')});
        const [cancel]=await Promise.all([
          page.waitForResponse(r=>r.url()===url+'/api/workflow-debug/'+payload.request_id+'/cancel'&&r.request().method()==='POST'),
          stop.click(),
        ]);
        assert.ok(cancel.ok());
        // A run may already be complete when the stop arrives.
        terminal=(await cancel.json()).status==='SUCCEEDED'?'SUCCEEDED':'CANCELLED';
      }
    }finally{release();}
    assert.ok(['SUCCEEDED','CANCELLED'].includes(terminal));
    await executionStatus(terminal);
    assert.ok(await execute.isEnabled()&&await stop.isHidden()&&await retry.isHidden());
    assert.equal(await cards.locator('[data-flow-debug-view]:is([data-status=RUNNING],[data-status=PENDING])').count(),0);
    if(terminal==='CANCELLED')assert.ok(await cards.locator('[data-flow-debug-view][data-status=CANCELLED]').count());
    await execution.locator('[data-flow-execution-clear]').click();
    await execution.waitFor({state:'hidden'});
    assert.equal(await cards.locator('[data-flow-debug-view]:visible').count(),0);
    assert.equal(await dialog.locator('path.flow-path-active').count(),0);
    assert.deepEqual(await graph(),large);
    pass('画布运行中阻止重复启动，可请求停止并按服务端终态清空本次数据，保留流程原配置');
  }

  async function verifyDataNodes(){
    await page.locator('[data-flow-new]').first().click();
    await dialog.locator('#flow-name').fill('知识汇集');
    await dialog.locator('#flow-metadata > summary').click();
    await dialog.locator('.flow-tools-more>summary').click();
    await dialog.locator('[data-flow-rag-template]').click();
    const template=(await graph()).nodes;
    assert.equal(template[0].type,'retrieval');
    assert.ok(!('agent_id' in template[0]));
    assert.ok(template[1].goal.includes('{{nodes.'+template[0].id+'.content}}'));
    await discard();
    pass('RAG 模板使用独立检索，并预填下游的正文引用');

    await page.locator('[data-flow-new]').first().click();
    await dialog.locator('#flow-name').fill('无智能体知识汇集');
    await dialog.locator('#flow-metadata > summary').click();
    const search=library.locator('[data-flow-library-kind=retrieval]');
    const name=dialog.locator('[data-design-field=name]');
    const query=dialog.locator('[data-retrieval-field=query]');
    await drag(search,await blank(.23,.49));
    await name.fill('查交付标准');
    await query.fill('交付标准');
    const first=(await graph()).nodes[0];
    assert.equal(first.type,'retrieval');
    await library.locator('[data-flow-library-kind=branch]').click();
    assert.deepEqual((await graph()).nodes[1].condition,{source:first.id,field:'citations_count',operator:'gte',value:1});
    await dialog.locator('[data-flow-delete]').click();
    await output(0).click();
    await search.click();
    await name.fill('查配套资料');
    const picker=dialog.locator('[data-flow-variables=query]');
    await picker.locator('summary').click();
    const body=picker.locator('[data-flow-variable=content]');
    await body.dragTo(query);
    const token='{{nodes.'+first.id+'.content}}';
    assert.equal(await query.inputValue(),token);
    assert.equal((await graph()).nodes[1].retrieval.query,token);
    await dialog.locator('[data-flow-dependency="'+first.id+'"]').uncheck();
    assert.ok(await dialog.locator('[data-flow-references=query].is-invalid').isVisible());
    await dialog.locator('[type=submit]').click();
    await dialog.locator('#flow-editor-error').waitFor();
    assert.match(await dialog.locator('#flow-editor-error').innerText(),/未连接/);
    await dialog.locator('[data-flow-dependency="'+first.id+'"]').check();
    assert.equal(await query.inputValue(),token);
    assert.ok(await dialog.locator('#flow-editor-error').isHidden());
    pass('上游输出可拖入检索词，断线阻止保存，重新连接后恢复原引用');
    await cards.nth(0).locator('[data-flow-select]').click();
    await name.fill('交付标准检索');
    await cards.nth(1).locator('[data-flow-select]').click();
    assert.match(await dialog.locator('[data-flow-references=query]').innerText(),/交付标准检索/);
    assert.equal(await query.inputValue(),token);
    await library.locator('[data-flow-library-kind=merge]').click();
    await dialog.locator('[data-design-field=join]').selectOption('all',{force:true});
    await dialog.locator('[data-flow-dependency="'+first.id+'"]').check();
    const data=await graph();
    assert.equal(data.nodes[2].join,'all');
    assert.deepEqual(data.nodes[2].depends_on,[data.nodes[1].id,first.id]);
    for(const node of data.nodes){
      for(const key of ['agent_id','agent_revision','goal'])assert.ok(!(key in node));
    }
    await dialog.locator('.flow-tools-more>summary').click();
    await dialog.locator('[data-flow-fit]').click();
    await cards.nth(1).locator('[data-flow-select]').click();
    await picker.locator('summary').click();
    await query.evaluate(field=>{
      const inspector=field.closest('#flow-inspector');
      inspector.scrollTop+=field.getBoundingClientRect().top-inspector.getBoundingClientRect().top-70;
    });
    await query.scrollIntoViewIfNeeded();
    const edge=dialog.locator('[data-flow-disconnect="'+first.id+'"][data-flow-to="'+data.nodes[2].id+'"]');
    const edgePoint=await center(edge);
    await page.mouse.move(edgePoint.x,edgePoint.y);
    assert.ok(await edge.evaluate((el,p)=>el.contains(document.elementFromPoint(p.x,p.y)),edgePoint),'跨节点的汇合连线不能被中间卡片遮住');
    await page.mouse.move(30,30);
    await page.screenshot({path:path.join(directory,'workflow-variables.png')});
    await dialog.locator('#flow-keep-draft').click();
    await page.locator('#flow-draft-resume').waitFor();
    await page.reload();
    await page.locator('#flow-draft-resume').click();
    await dialog.waitFor();
    assert.deepEqual(await graph(),data);
    await dialog.locator('[type=submit]').click();
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(()=>state.flows.workflows.some(w=>w.name==='无智能体知识汇集'));
    const savedID=await page.evaluate(()=>state.flows.workflows.find(w=>w.name==='无智能体知识汇集').id);
    await page.locator('[data-start-flow="'+savedID+'"]').click();
    await page.waitForFunction(()=>flowStartEditor?.ready&&!flowStartEditor.opening);
    await page.locator('#flow-start-form [type=submit]').click();
    await page.waitForFunction(()=>state.flowDetail?.run?.status==='SUCCEEDED',null,{timeout:60000});
    const result=await page.evaluate(()=>state.flowDetail.run.nodes);
    assert.ok(Object.values(result).every(node=>node.run_id===null));
    assert.equal(result[data.nodes[1].id].resolved_query,result[first.id].output.content);
    assert.equal(result[data.nodes[2].id].output.count,2);
    const details=page.locator('#flow-run-detail .flow-run-nodes>li');
    await details.nth(2).locator('.flow-run-node-meta').filter({hasText:'汇合 2 个结果'}).waitFor();
    await details.nth(1).locator('summary').click();
    assert.equal(await details.nth(1).locator('.flow-run-resolved-query').textContent(),result[first.id].output.content);
    assert.match(await details.nth(1).locator('.flow-run-output').textContent(),/交付标准/);
    pass('上游改名保留变量绑定，纯检索与汇合流程可恢复草稿、保存、执行并核对输出');
    await page.evaluate(()=>{state.flowSection='definitions';navigate('workflows');});
    await page.waitForFunction(()=>!state.busy&&!!document.querySelector('[data-flow-new]'));
  }

  async function verifyDebug(){
    await page.locator('[data-flow-new]').first().click();
    await dialog.locator('#flow-metadata > summary').click();
    await dialog.locator('.flow-tools-more>summary').click();
    await dialog.locator('[data-flow-rag-template]').click();
    const [lookup,agent]=(await graph()).nodes;
    const run=i=>cards.nth(i).locator('[data-flow-debug-run]');
    const result=i=>cards.nth(i).locator('[data-flow-debug-view]');
    const panel=dialog.locator('#flow-debug-panel');
    const query=dialog.locator('[data-retrieval-field=query]');
    const waitStatus=async (i,status='SUCCEEDED')=>{
      await cards.nth(i).locator('[data-flow-debug-view][data-status="'+status+'"]').waitFor({timeout:12000});
    };
    await query.fill('交付标准');
    await cards.nth(1).locator('[data-flow-select]').click();
    await goal.fill('');
    const before=await graph();
    const saved=await page.evaluate(()=>flowEditorSnapshot());
    await run(0).click();
    await waitStatus(0);
    const title=panel.locator('[data-debug-field="items[0].title"]');
    await title.waitFor();
    assert.equal(await title.locator('..').locator('.flow-debug-value').innerText(),'交付标准');
    assert.ok(await result(1).isHidden());
    assert.deepEqual(await graph(),before);
    assert.equal(await page.evaluate(()=>flowEditorSnapshot()),saved);
    await title.dragTo(cards.first().locator('[data-flow-select]'));
    assert.equal(await query.inputValue(),'交付标准');
    await panel.locator('[data-flow-debug-tab=input]').click();
    assert.match(await panel.locator('#flow-debug-data').innerText(),/交付标准/);
    await panel.locator('[data-flow-debug-tab=output]').click();
    await panel.locator('[data-flow-debug-json]').click();
    const data=JSON.parse(await panel.locator('pre').innerText());
    assert.equal(data.items[0].title,'交付标准');
    await panel.locator('[data-flow-debug-json]').click();
    pass('未命名工作流可独立试跑检索，忽略未完成的下游，逐项或按 JSON 查看实际输入输出');
    await cards.nth(1).locator('[data-flow-select]').click();
    await title.dragTo(goal);
    const template='{{nodes.'+lookup.id+'.items[0].title}}';
    assert.equal(await goal.inputValue(),template);
    assert.equal((await graph()).nodes[1].goal,template);
    await page.mouse.move(10,10);
    await page.screenshot({path:path.join(directory,'workflow-debug.png')});
    await page.setViewportSize({width:1024,height:900});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='200%';
      document.documentElement.dataset.theme='light';
      flowSetMobilePane('inspector');
    });
    await goal.fill('');
    await title.dragTo(goal);
    assert.equal(await goal.inputValue(),template);
    for(const box of [panel,panel.locator('#flow-debug-data'),dialog.locator('#flow-inspector')]){
      assert.ok(await box.evaluate(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth+1),'调试数据及配置不应横向溢出 '+box);
    }
    await page.screenshot({path:path.join(directory,'workflow-debug-large.png')});
    pass('浅色 1024px 和 200% 字号下调试面板与节点配置可并排拖放');
    await page.setViewportSize({width:1600,height:1080});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='100%';
      document.documentElement.dataset.theme='dark';
      flowSetMobilePane('canvas');
    });
    await dialog.locator('#flow-inspector [data-flow-debug-run]').click();
    await waitStatus(1);
    assert.equal(await page.evaluate(id=>flowDebug.rows.get(id).reused,lookup.id),true);
    assert.match(await panel.locator('#flow-debug-data').innerText(),/交付标准/);
    assert.match(await panel.locator('#flow-debug-status').innerText(),/模拟/);
    await panel.locator('[data-flow-debug-tab=input]').click();
    await panel.locator('[data-flow-debug-json]').click();
    const resolved=JSON.parse(await panel.locator('pre').innerText());
    assert.equal(resolved.goal,'交付标准');
    assert.deepEqual(resolved.inputs[0].artifact,data);
    assert.equal(await goal.inputValue(),template);
    assert.equal(await page.evaluate(()=>JSON.stringify(flowSavePayload()).includes('要求列出风险')),false);
    pass('实际嵌套字段可拖入下游智能体目标，调试复用上游、展开变量并保留原模板');
    await result(0).click();
    await goal.fill('');
    await title.dragTo(cards.nth(1).locator('[data-flow-select]'));
    assert.equal(await goal.inputValue(),template);
    await panel.locator('[data-debug-field="count"]').click();
    assert.equal(await goal.inputValue(),template+'{{nodes.'+lookup.id+'.count}}');
    await waitStatus(1,'STALE');
    await cards.first().locator('[data-flow-select]').click();
    await query.fill('完全不同的搜索');
    await waitStatus(0,'STALE');
    assert.equal(await title.count(),0);
    await run(1).click();
    await waitStatus(1,'FAILED');
    assert.match(await panel.locator('.inline-error').innerText(),/items\[0\]/);
    assert.equal(await page.evaluate(id=>flowDebug.rows.get(id).output,agent.id),null);
    await panel.locator('[data-flow-debug-tab=input]').click();
    await panel.locator('[data-flow-debug-json]').click();
    const failed=JSON.parse(await panel.locator('pre').innerText());
    assert.equal(failed.inputs[0].artifact.count,0);
    // Hold a real acknowledgement while the user edits the draft.
    await cards.first().locator('[data-flow-select]').click();
    await query.fill('交付标准');
    let release,received;
    const gate=new Promise(resolve=>{release=resolve;});
    const accepted=new Promise(resolve=>{received=resolve;});
    await page.route('**/api/workflow-debug',async route=>{
      const response=await route.fetch();
      received();
      await gate;
      await route.fulfill({response});
    },{times:1});
    await run(0).click();
    await accepted;
    try{
      assert.ok(await panel.locator('[data-flow-debug-stop]').isVisible());
      assert.ok(await run(1).isDisabled());
      await query.fill('aquaquartz');
    }finally{release();}
    await page.waitForFunction(()=>!flowDebug.job);
    await waitStatus(0,'STALE');
    assert.equal(await title.count(),0);
    assert.equal(await query.inputValue(),'aquaquartz');
    pass('调试接受后仍可修改配置，迟到的旧响应不会覆盖新输入或重新显示过期字段');
    const ref=await page.evaluate(async()=>{
      const asset=await api('/api/knowledge/assets',{kind:'KNOWLEDGE',title:'aquaquartz',
        content:{text:'sensitive preview sample'},visibility:'PRIVATE'});
      await api('/api/knowledge/assets/'+asset.ref+'/review',{});
      await api('/api/knowledge/assets/'+asset.ref+'/publish',{});
      return asset.ref;
    });
    await run(0).click();
    await waitStatus(0);
    await title.waitFor();
    assert.match(await panel.innerText(),/sensitive preview sample/);
    await toggleLibrary.click();
    await library.waitFor();
    await page.evaluate(ref=>api('/api/knowledge/assets/'+ref+'/withdraw',{}),ref);
    await result(0).click();
    await waitStatus(0,'FAILED');
    assert.equal(await title.count(),0);
    assert.doesNotMatch(await panel.innerText(),/sensitive preview sample/);
    assert.match(await panel.innerText(),/来源不可用/);
    pass('知识撤回后再次查看调试结果会隐藏失效内容与拖放字段');
    await panel.locator('[data-flow-debug-clear]').click();
    assert.ok(await result(0).isHidden()&&await result(1).isHidden());
    await discard();
    pass('支持拖入下游卡片和点击插入，修改配置会清除旧数据，缺失字段可定位并查看失败输入');
  }

  async function verifyPins(){
    await page.locator('[data-flow-new]').first().click();
    await dialog.locator('#flow-name').fill('固定输出回归');
    await dialog.locator('#flow-metadata > summary').click();
    await dialog.locator('.flow-tools-more>summary').click();
    await dialog.locator('[data-flow-rag-template]').click();
    await dialog.locator('[data-retrieval-field=query]').fill('交付标准');
    await output(1).click();
    await add.click();
    const [search,summary,target]=(await graph()).nodes;
    assert.deepEqual(target.depends_on,[summary.id]);
    await goal.fill('收集摘要。');
    const panel=dialog.locator('#flow-debug-panel');
    const editor=page.locator('#flow-pin-dialog');
    const text=editor.locator('#flow-pin-json');
    const save=editor.locator('[data-flow-pin-save]');
    const card=cards.nth(1);
    const badge=card.locator('[data-flow-debug-view]');
    const active=card.locator('[data-flow-debug-view][data-flow-pinned]');
    const run=i=>cards.nth(i).locator('[data-flow-debug-run]');
    const before=await page.evaluate(()=>flowEditorSnapshot());
    await run(1).click();
    const pin=panel.locator('[data-flow-pin]');
    await pin.waitFor();
    await pin.click();
    await active.waitFor();
    assert.match(await active.innerText(),/已固定/);
    assert.equal(await active.locator('[data-flow-duration]').isHidden(),true);
    await panel.locator('[data-flow-pin-edit]').click();
    const original=JSON.parse(await text.inputValue());
    const fixture={...original,content:'只供画布调试的摘要',title:'固定样本 A'};
    await text.fill('{bad');
    await save.click();
    await editor.locator('#flow-pin-json-error').waitFor();
    assert.match(await editor.innerText(),/JSON 格式无效/);
    await text.fill('[]');
    await save.click();
    assert.match(await editor.innerText(),/非空 JSON 对象/);
    await editor.locator('[data-flow-pin-reset]').click();
    assert.deepEqual(JSON.parse(await text.inputValue()),original);
    await text.fill(JSON.stringify(fixture));
    await editor.locator('[data-flow-pin-format]').click();
    assert.deepEqual(JSON.parse(await text.inputValue()),fixture);
    await page.screenshot({path:path.join(directory,'workflow-pin-edit.png')});
    await save.click();
    await editor.waitFor({state:'hidden'});
    assert.match(await active.innerText(),/已编辑/);
    assert.equal(await page.evaluate(()=>flowEditorSnapshot()),before);
    assert.equal(await page.evaluate(()=>JSON.stringify(flowSavePayload()).includes('只供画布调试的摘要')),false);
    pass('可固定真实智能体输出，编辑 JSON 时拦截无效内容并支持还原和格式化，固定值不写入工作流');
    await cards.nth(2).locator('[data-flow-select]').click();
    await goal.fill('');
    await panel.locator('[data-debug-field=content]').dragTo(goal);
    assert.equal(await goal.inputValue(),'{{nodes.'+summary.id+'.content}}');
    await page.screenshot({path:path.join(directory,'workflow-pin.png')});
    const [request]=await Promise.all([
      page.waitForRequest(r=>r.url()===url+'/api/workflow-debug'&&r.method()==='POST'),
      run(2).click()
    ]);
    const posted=request.postDataJSON();
    assert.deepEqual(Object.keys(posted.pinned),[summary.id]);
    assert.equal(JSON.stringify(posted).includes(fixture.content),false);
    const inspect=async()=>{
      await page.waitForFunction(id=>!flowDebug.job&&flowDebug.rows.get(id)?.status==='SUCCEEDED',target.id);
      const rows=await page.evaluate(()=>Object.fromEntries(flowDebug.rows));
      assert.equal(rows[search.id].status,'BLOCKED');
      assert.equal(rows[summary.id].pinned,true);
      assert.deepEqual(rows[summary.id].inputs,[]);
      assert.deepEqual(rows[target.id].inputs[0].artifact,fixture);
      assert.equal(rows[target.id].resolved_goal,fixture.content);
    };
    await inspect();
    const setDialog=page.locator('#flow-set-dialog');
    const manage=panel.locator('[data-flow-set-manage]');
    const picker=panel.locator('#flow-set-picker');
    const saveGroup=async name=>{
      await manage.click();
      await setDialog.locator('#flow-set-name').fill(name);
      await setDialog.locator('[data-flow-set-save]').click();
      await setDialog.waitFor({state:'hidden'});
      assert.equal(await picker.locator('option:checked').innerText(),name);
      return picker.inputValue();
    };
    const groupA=await saveGroup('交付标准 · 常规');
    await panel.locator('[data-flow-debug-clear]').click();
    await active.waitFor();
    await dialog.locator('#flow-keep-draft').click();
    await page.locator('#flow-draft-resume').waitFor();
    await page.reload();
    await page.locator('#flow-draft-resume').click();
    await active.waitFor();
    const writes=[];
    const captureSave=req=>{
      if(req.method()!=='POST')return;
      const path=new URL(req.url()).pathname;
      if(['/api/workflows','/api/workflow-executions/bind'].includes(path))writes.push(req.postDataJSON());
    };
    page.on('request',captureSave);
    const loseFirst=async route=>{
      if(route.request().method()!=='POST')return route.continue();
      const response=await route.fetch();
      assert.equal(response.status(),201);
      await route.abort('failed');
    };
    await page.route('**/api/workflows',loseFirst);
    await dialog.locator('[type=submit]').click();
    await page.waitForFunction(()=>flowSaveEditor.attempt?.uncertain&&!flowSaveEditor.busy);
    await page.unroute('**/api/workflows',loseFirst);
    assert.equal(writes.length,1);
    assert.equal(writes[0].history_id,await page.evaluate(()=>flowDesign.historyId));
    assert.equal(JSON.stringify(writes[0]).includes(fixture.content),false);
    await page.reload();
    await page.locator('#flow-draft-resume').click();
    await dialog.locator('[data-flow-save-action=retry]').click();
    await dialog.waitFor({state:'hidden'});
    page.off('request',captureSave);
    assert.equal(writes.length,2);
    assert.deepEqual(writes[1],writes[0]);
    await page.waitForFunction(()=>state.flows.workflows.some(w=>w.name==='固定输出回归'));
    assert.equal(await page.evaluate(()=>state.flows.workflows.filter(w=>w.name==='固定输出回归').length),1);
    const savedId=await page.evaluate(()=>state.flows.workflows.find(w=>w.name==='固定输出回归').id);
    await page.locator('[data-edit-flow="'+savedId+'"]').click();
    await active.waitFor();
    await badge.click();
    await page.waitForFunction(()=>!flowPinBusy());
    assert.equal(await picker.inputValue(),groupA);
    pass('新建工作流已保存但响应丢失时，刷新重试使用同一请求和草稿编号，固定数据和测试组一起恢复');
    const {payload:historical}=await launch();
    await executionStatus('SUCCEEDED');
    await inspect();
    assert.match(await execution.innerText(),/1 固定/);
    assert.equal(await dialog.locator('path.flow-path-active').count(),1);
    pass('下游直接复用固定值并跳过上游，字段仍可拖入目标，清空调试、刷新草稿和保存重开后固定仍在');
    await badge.click();
    await panel.locator('[data-flow-unpin]').click();
    await active.waitFor({state:'hidden'});
    await run(2).click();
    await page.waitForFunction(id=>!flowDebug.job&&flowDebug.rows.get(id)?.status==='SUCCEEDED',target.id);
    const fresh=await page.evaluate(()=>Object.fromEntries(flowDebug.rows));
    assert.equal(fresh[search.id].status,'SUCCEEDED');
    assert.ok(!fresh[summary.id].pinned);
    assert.notEqual(fresh[target.id].resolved_goal,fixture.content);
    assert.ok(await page.evaluate(()=>!flowEditorIsDirty()));
    pass('取消固定后恢复真实调试路径，旧固定输出不再影响下游，也不会使已保存流程变脏');
    const saved=await page.evaluate(()=>flowEditorSnapshot());
    const importHistory=async(node,replace=false)=>{
      await dialog.locator('[data-flow-history-open=editor]').click();
      const record=await replayDetail(historical.request_id);
      await replayCard(node).click();
      const button=replay.locator('[data-replay-pin]');
      await replay.locator('[data-replay-tab="input"]').click();
      assert.ok(await button.isHidden());
      await replayValues('output');
      if(replace){
        await button.click();
        await button.filter({hasText:'确认替换'}).waitFor();
      }else if(node===summary){
        await page.screenshot({path:path.join(directory,'workflow-history-pin.png')});
      }
      const [post]=await Promise.all([
        page.waitForRequest(r=>r.url()===url+'/api/workflow-pins/history'&&r.method()==='POST'),
        button.click()
      ]);
      assert.equal(post.postDataJSON().output,undefined);
      assert.equal(post.postDataJSON().node_id,node.id);
      await replay.waitFor({state:'hidden'});
      await page.waitForFunction(id=>!flowPinBusy()&&flowDebug.pins.has(id),node.id);
      assert.equal(await panel.locator('#flow-debug-source').inputValue(),node.id);
      assert.deepEqual(await page.evaluate(id=>flowDebug.pins.get(id).output,node.id),record.nodes[node.id].output);
    };
    await importHistory(summary);
    assert.equal(await picker.inputValue(),groupA);
    assert.equal(await page.evaluate(id=>flowDebug.rows.get(id).status,target.id),'STALE');
    pass('从画布历史选取当时固定的节点输出，无需执行即可恢复，草稿保存后仍能匹配数据组');
    const fixtureB={...fixture,content:'检查缺少交付材料时的处理',title:'固定样本 B',
      timestamp:1729300000,checks:[{requestId:'review-104',created_at:'2026-06-02T08:00:00Z',approved:false,count:0}]};
    await panel.locator('[data-flow-pin-edit]').click();
    await text.fill(JSON.stringify(fixtureB));
    await save.click();
    await editor.waitFor({state:'hidden'});
    await picker.selectOption(groupA);
    await setDialog.locator('[data-flow-set-back]').click();
    await setDialog.locator('#flow-set-name').fill('交付标准 · 缺少材料');
    await setDialog.locator('[data-flow-set-save]').click();
    await setDialog.waitFor({state:'hidden'});
    const groupB=await picker.inputValue();
    assert.notEqual(groupA,groupB);
    await importHistory(target);
    await cards.nth(2).locator('[data-flow-select]').click();
    await dialog.locator('[data-flow-delete]').click();
    await page.evaluate(()=>flowPinsLoad(flowDebug));
    assert.equal(await picker.inputValue(),groupB);
    await picker.selectOption(groupA);
    await page.waitForFunction(id=>!flowPinBusy()&&document.querySelector('#flow-set-picker').value===id,groupA);
    await dialog.locator('[data-flow-undo]').click();
    assert.equal(await picker.inputValue(),'');
    await picker.selectOption(groupB);
    await setDialog.locator('[data-flow-set-confirm]').waitFor();
    await setDialog.locator('[data-flow-set-back]').click();
    await setDialog.locator('[data-close]').click();
    assert.equal(await page.evaluate(()=>flowDebug.pins.size),2);
    pass('删除已固定节点后刷新能识别当前测试组，撤销删除后切换需确认，取消保留两份固定值');
    const groupC=await saveGroup('汇总结果 · 双节点');
    await manage.click();
    assert.equal(await setDialog.locator('[data-set-id]').count(),3);
    await page.screenshot({path:path.join(directory,'workflow-test-sets.png')});
    await page.setViewportSize({width:1024,height:900});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='200%';
      document.documentElement.dataset.theme='light';
    });
    await page.screenshot({path:path.join(directory,'workflow-test-sets-large.png')});
    assert.ok(await setDialog.locator('.dialog-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await setDialog.locator('[data-close]').click();
    assert.ok(await panel.locator('#flow-set-bar').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.setViewportSize({width:1600,height:1080});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='100%';
      document.documentElement.dataset.theme='dark';
    });
    pass('1024 像素、浅色及 200% 字号下数据组管理与快速切换不横向溢出');
    const switchGroup=async id=>{
      await picker.selectOption(id);
      await page.waitForFunction(set=>!flowPinBusy()&&document.querySelector('#flow-set-picker').value===set,id);
    };
    await switchGroup(groupA);
    assert.deepEqual(await page.evaluate(()=>[...flowDebug.pins.keys()]),[summary.id]);
    await run(2).click();
    await inspect();
    await switchGroup(groupB);
    assert.equal(await page.evaluate(id=>flowDebug.rows.get(id).status,target.id),'STALE');
    await run(2).click();
    await page.waitForFunction(id=>!flowDebug.job&&flowDebug.rows.get(id)?.status==='SUCCEEDED',target.id);
    const rowsB=await page.evaluate(()=>Object.fromEntries(flowDebug.rows));
    assert.equal(rowsB[search.id].status,'BLOCKED');
    assert.deepEqual(rowsB[target.id].inputs[0].artifact,fixtureB);
    assert.equal(rowsB[target.id].resolved_goal,fixtureB.content);
    await page.screenshot({path:path.join(directory,'workflow-test-switch.png')});
    pass('切换单节点及多节点组会替换固定范围，未保存的值先提示，调试下游只使用新组数据');
    await importHistory(summary,true);
    assert.equal(await picker.inputValue(),groupA);
    await manage.click();
    const row=setDialog.locator('[data-set-id="'+groupC+'"]');
    await row.locator('[data-flow-set-action=update]').click();
    await setDialog.locator('[data-flow-set-confirm]').click();
    await setDialog.waitFor({state:'hidden'});
    assert.equal(await picker.inputValue(),groupC);
    await manage.click();
    await row.locator('[data-flow-set-action=delete]').click();
    await setDialog.locator('[data-flow-set-confirm]').click();
    await setDialog.waitFor({state:'hidden'});
    assert.equal(await picker.inputValue(),groupA);
    assert.equal(await picker.locator('option').count(),2);
    assert.equal(await page.evaluate(()=>flowEditorSnapshot()),saved);
    assert.equal(await page.evaluate(()=>JSON.stringify(flowSavePayload()).includes('只供画布调试的摘要')),false);
    pass('历史输出替换、覆盖和删除数据组均有确认，删除组保留当前固定值，工作流定义不变');

    // Keep the same graph for every case. A terminal fixture cuts off both
    // upstream nodes, while an incomplete summary must fail at the consumer.
    await importHistory(target);
    const terminal=await saveGroup('交付标准 · 固定最终结果');
    await switchGroup(groupA);
    await badge.click();
    await panel.locator('[data-flow-pin-edit]').click();
    await text.fill(JSON.stringify({title:'缺少正文的摘要'}));
    await save.click();
    await editor.waitFor({state:'hidden'});
    const missing=await saveGroup('交付标准 · 缺少正文');
    await switchGroup(groupA);
    const cases=[groupA,groupB,terminal,missing];
    const pinSnapshot=()=>page.evaluate(id=>api('/api/workflow-pins?workflow_id='+id),savedId);
    const baseline=await pinSnapshot();
    const requests=[],mutations=[];
    const monitor=req=>{
      if(req.method()!=='POST')return;
      const path=new URL(req.url()).pathname;
      if(path==='/api/workflow-debug')requests.push(req.postDataJSON());
      if(path.startsWith('/api/workflow-pins'))mutations.push(path);
    };
    const batch=page.locator('#flow-batch-dialog');
    const openBatch=panel.locator('[data-flow-batch-open]');
    const batchGroup=id=>batch.locator('button[data-batch-group="'+id+'"]');
    const batchNode=node=>batch.locator('button[data-batch-node="'+node.id+'"]');
    const inspector=batch.locator('[data-batch-inspect]');
    const done=()=>page.locator('#flow-batch-dialog[open][data-state=done]').waitFor({timeout:20000});
    page.on('request',monitor);
    await openBatch.click();
    const selected=batch.locator('[data-batch-check]:checked');
    await selected.first().waitFor();
    assert.deepEqual(await selected.evaluateAll(items=>items.map(input=>input.value).sort()),[...cases].sort());
    const check=batch.locator('[data-batch-check][value="'+terminal+'"]');
    await check.uncheck();
    assert.equal(await selected.count(),3);
    await check.check();
    await page.screenshot({path:path.join(directory,'workflow-batch-setup.png')});
    await batch.locator('[data-batch-start]').click();
    await done();
    assert.equal(requests.length,cases.length);
    assert.equal(new Set(requests.map(r=>r.request_id)).size,cases.length);
    assert.equal(new Set(requests.map(r=>r.test_set.batch_id)).size,1);
    assert.ok(requests[0].test_set.batch_id);
    assert.deepEqual(requests.map(r=>r.test_set.id).sort(),[...cases].sort());
    for(const req of requests){
      assert.equal(req.mode,'workflow');
      assert.equal(req.workflow_id,savedId);
      assert.equal(req.pinned,undefined);
      assert.equal(req.test_set.version,baseline.sets.find(s=>s.id===req.test_set.id).version);
      assert.deepEqual(req.nodes,requests[0].nodes);
      assert.equal(JSON.stringify(req).includes(fixture.content),false);
      assert.equal(JSON.stringify(req).includes(fixtureB.content),false);
    }
    const records=await page.evaluate(ids=>Promise.all(ids.map(id=>api('/api/workflow-executions/'+id))),
      requests.map(r=>r.request_id));
    const byGroup=new Map(records.map(r=>[r.test_set.id,r]));
    for(const id of cases){
      const status=id===missing?'FAILED':'SUCCEEDED';
      const record=byGroup.get(id);
      assert.equal(record.status,status);
      if(status==='SUCCEEDED'){
        assert.equal(record.assertion_report.status,'UNCHECKED');
        assert.equal(await batchGroup(id).getAttribute('data-verdict'),'UNCHECKED');
      }
      assert.equal(record.test_set.batch_id,requests[0].test_set.batch_id);
      assert.equal(await batchGroup(id).getAttribute('data-status'),status);
      const elapsed=await page.evaluate(ms=>flowElapsed(ms),record.duration_ms);
      assert.ok((await batchGroup(id).innerText()).includes(elapsed));
    }
    assert.deepEqual(byGroup.get(terminal).order,[target.id]);
    for(const [id,data] of [[groupA,fixture],[groupB,fixtureB]]){
      const record=byGroup.get(id);
      assert.deepEqual(record.order,[summary.id,target.id]);
      assert.deepEqual(record.nodes[summary.id].output,data);
      assert.equal(record.nodes[target.id].resolved_goal,data.content);
      assert.equal(record.nodes[target.id].reused,false);
    }
    assert.equal(byGroup.get(missing).failed_node_id,target.id);
    pass('批量执行按组版本保存独立历史，缺少正文时只让该组失败，其他组各自按实际路径完成');

    const base=batch.locator('#flow-batch-base');
    assert.equal(await base.inputValue(),groupA);
    await batchGroup(terminal).click();
    assert.match(await batchNode(summary).innerText(),/路径变化/);
    await batchGroup(groupB).click();
    const onlyChanges=batch.locator('[data-batch-filter]');
    await onlyChanges.check();
    await batchNode(summary).waitFor();
    assert.ok(await batchNode(search).isHidden());
    assert.ok(await batchNode(summary).isVisible());
    await batchNode(summary).click();
    assert.match(await batchNode(summary).innerText(),/输出变化/);
    const changes=await inspector.innerText();
    assert.ok(changes.includes(fixture.content)&&changes.includes(fixtureB.content));
    assert.match(changes,/content/);
    const fits=async()=>assert.deepEqual(await batch.evaluate(el=>
      [el,...el.querySelectorAll('#flow-batch-results,.batch-layout,#flow-batch-main,[data-batch-inspect]')]
        .filter(item=>item.scrollWidth>item.clientWidth+1)
        .map(item=>item.id||item.className||item.tagName)),[]);
    await fits();
    await page.screenshot({path:path.join(directory,'workflow-batch-compare.png')});
    await onlyChanges.uncheck();
    await base.selectOption(groupB);
    await batchGroup(groupA).click();
    await batchNode(target).click();
    assert.match(await batchNode(target).innerText(),/输出变化/);
    await batch.locator('[data-batch-failed]').click();
    await inspector.filter({hasText:'上游结果缺少可用正文'}).waitFor();
    assert.match(await inspector.innerText(),/上游结果缺少可用正文/);
    await page.setViewportSize({width:1024,height:900});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='200%';
      document.documentElement.dataset.theme='light';
    });
    await fits();
    await page.screenshot({path:path.join(directory,'workflow-batch-failed-large.png')});
    await page.setViewportSize({width:1600,height:1080});
    await page.evaluate(()=>{
      document.documentElement.style.fontSize='100%';
      document.documentElement.dataset.theme='dark';
    });
    await page.screenshot({path:path.join(directory,'workflow-batch-failed.png')});
    pass('切换基准组、筛选异常可核对路径、字段与实际耗时，窄屏和大字号下能一键定位失败原因');
    await batch.locator('[data-batch-locate]').click();
    await batch.waitFor({state:'hidden'});
    assert.equal(await cards.nth(2).locator('[data-flow-select]').getAttribute('aria-pressed'),'true');
    await openBatch.click();
    await done();
    assert.equal(await batchGroup(missing).getAttribute('data-status'),'FAILED');
    await batchGroup(missing).click();
    await batch.locator('[data-batch-replay]').click();
    const replayed=await replayDetail(byGroup.get(missing).request_id);
    assert.deepEqual(replayed.test_set,byGroup.get(missing).test_set);
    assert.ok((await replay.locator('#flow-replay-meta').innerText()).includes(replayed.test_set.name));
    await replay.locator('[data-replay-batch]').click();
    await done();
    assert.equal(await batch.locator('button[data-batch-group]').count(),cases.length);
    assert.equal(requests.length,cases.length);
    pass('批量结果可定位画布节点并与执行历史双向跳转，重新查看不重复执行');

    // Recheck both snapshots on selection. A previously visible fixture
    // may now be redacted by the service.
    await base.selectOption(missing);
    await batchGroup(groupA).click();
    await onlyChanges.check();
    await batchNode(target).filter({hasText:'已恢复'}).waitFor();
    await batchNode(summary).click();
    assert.ok((await inspector.innerText()).includes(fixture.content));
    await batchGroup(groupB).click();
    await batchNode(summary).waitFor();
    const recordPath='**/api/workflow-executions/'+byGroup.get(groupA).request_id+'?source=canvas';
    await page.route(recordPath,async route=>{
      const fresh=structuredClone(byGroup.get(groupA));
      fresh.output_unavailable=true;
      fresh.error='该组引用的资料已撤回';
      for(const row of Object.values(fresh.nodes)){
        row.output_unavailable=true;
        row.output=null;
        row.inputs=[];
      }
      await route.fulfill({json:fresh});
    },{times:1});
    await onlyChanges.uncheck();
    await batchGroup(groupA).click();
    await batchNode(summary).click();
    assert.match(await inspector.innerText(),/资料已失效/);
    assert.ok(!(await inspector.innerText()).includes(fixture.content));
    assert.ok(await inspector.locator('[data-expect-open]').isHidden());
    pass('以失败组为基准可找到恢复节点，重新选择时已失效的历史输出不会从缓存显示');

    // Hold the accepted first response so even a zero-duration fixture can
    // exercise Stop before the browser submits any other groups.
    const reset=batch.locator('[data-batch-configure]');
    const start=batch.locator('[data-batch-start]');
    await reset.click();
    const accepted=Promise.withResolvers(),gate=Promise.withResolvers();
    await page.route('**/api/workflow-debug',async route=>{
      const response=await route.fetch();
      accepted.resolve(response);
      await gate.promise;
      await route.fulfill({response});
    },{times:1});
    try{
      const [request]=await Promise.all([
        page.waitForRequest(req=>req.method()==='POST'&&req.url()===url+'/api/workflow-debug'),
        start.click()
      ]);
      const key=request.postDataJSON().request_id;
      assert.equal((await accepted.promise).status(),202);
      assert.ok(await batch.locator('[data-batch-close]').isDisabled());
      await page.keyboard.press('Escape');
      assert.equal(await batch.getAttribute('data-state'),'running');
      const [cancelled]=await Promise.all([
        page.waitForResponse(res=>res.url()===url+'/api/workflow-debug/'+key+'/cancel'),
        batch.locator('[data-batch-stop]').click()
      ]);
      assert.ok(cancelled.ok());
    }finally{gate.resolve();}
    await done();
    assert.equal(requests.length,cases.length+1);
    assert.equal(await batch.locator('[data-batch-group][data-status=NOT_STARTED]').count(),cases.length-1);
    await reset.click();
    await batch.locator('[data-batch-all]').click();
    assert.ok(await start.isDisabled());
    for(const id of [groupA,groupB])await batch.locator('[data-batch-check][value="'+id+'"]').check();
    // A response lost after admission must be recovered by GET. Resubmitting
    // a new run would charge twice and would create duplicate history.
    let lostRequest;
    await page.route('**/api/workflow-debug',async route=>{
      lostRequest=route.request().postDataJSON().request_id;
      const response=await route.fetch();
      assert.equal(response.status(),202);
      await route.abort('failed');
    },{times:1});
    const recovered=page.waitForRequest(r=>r.method()==='GET'&&r.url()===url+'/api/workflow-debug/'+lostRequest);
    await start.click();
    await done();
    await recovered;
    assert.equal(requests.length,cases.length+3);
    assert.deepEqual(requests.slice(-2).map(r=>r.test_set.id).sort(),[groupA,groupB].sort());
    assert.equal(new Set(requests.map(r=>r.test_set.batch_id)).size,3);
    assert.equal(await batch.locator('[data-batch-group][data-status=SUCCEEDED]').count(),2);
    await batch.locator('[data-batch-close]').click();
    await batch.waitFor({state:'hidden'});
    page.off('request',monitor);
    assert.deepEqual(mutations,[]);
    assert.deepEqual(await pinSnapshot(),baseline);
    assert.equal(await picker.inputValue(),groupA);
    assert.equal(await page.evaluate(()=>flowEditorSnapshot()),saved);
    pass('停止后不再提交排队组，重新勾选两组时丢失首个响应可只读恢复，画布、固定版本和数据组不变');

    // Both groups execute successfully. Judge their outputs independently
    // from execution status, including when comparing a group to itself.
    await openBatch.click();
    await done();
    await reset.click();
    await batch.locator('[data-batch-all]').click();
    for(const id of [groupA,groupB])await batch.locator('[data-batch-check][value="'+id+'"]').check();
    const editRules=id=>batch.locator('[data-assert-edit="'+id+'"]').click();
    const rules=page.locator('#flow-assert-dialog');
    const rows=rules.locator('[data-assert-row]');
    const saveRules=async()=>{
      const [response]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===url+'/api/workflow-pins/sets/assertions'),
        rules.locator('[data-assert-save]').click()
      ]);
      assert.ok(response.ok(),await response.text());
      await rules.waitFor({state:'hidden'});
    };
    const ruleValues=(content,object)=>[
      {node_id:target.id,path:'content',op:'contains',expected:content},
      {node_id:summary.id,path:'',op:'eq',expected:object}
    ];
    const expectedA=ruleValues(fixture.content,fixture);
    const expectedB=ruleValues('交付材料齐全，允许发布',{...fixtureB,title:'交付材料已验收'});
    const size=async large=>{
      await page.setViewportSize(large?{width:1024,height:900}:{width:1600,height:1080});
      await page.evaluate(large=>{
        document.documentElement.style.fontSize=large?'200%':'100%';
        document.documentElement.dataset.theme=large?'light':'dark';
      },large);
    };
    for(const [id,values] of [[groupA,expectedA],[groupB,expectedB]]){
      await editRules(id);
      await rows.first().waitFor();
      assert.equal(await rows.count(),1);
      for(const [i,value] of values.entries()){
        if(i)await rules.locator('[data-assert-add]').click();
        const entry=rows.nth(i);
        await entry.locator('[data-assert-node]').selectOption(value.node_id);
        await entry.locator('[data-assert-op]').selectOption(value.op);
        await entry.locator('[data-assert-path]').fill(value.path);
        await entry.locator('[data-assert-expected]').fill(JSON.stringify(value.expected));
      }
      if(id===groupB){
        await rules.locator('[data-assert-add]').click();
        await rows.nth(2).locator('[data-assert-remove]').click();
        assert.equal(await rows.count(),2);
        for(const large of [false,true]){
          await size(large);
          assert.ok(await rules.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
          await page.screenshot({path:path.join(directory,large?'workflow-assertions-large.png':'workflow-assertions.png')});
        }
        await size(false);
        const field=rows.first().locator('[data-assert-path]');
        await field.fill('content..value');
        await rules.locator('[data-assert-save]').click();
        await rules.locator('#flow-assert-error').waitFor();
        assert.equal((await pinSnapshot()).sets.find(set=>set.id===id).version,baseline.sets.find(set=>set.id===id).version);
        await field.fill('content');
      }
      await saveRules();
      assert.deepEqual(await selected.evaluateAll(items=>items.map(input=>input.value).sort()),[groupA,groupB].sort());
    }
    const configured=await pinSnapshot();
    assert.deepEqual(configured.pins,baseline.pins);
    for(const [id,values] of [[groupA,expectedA],[groupB,expectedB]]){
      const updated=configured.sets.find(set=>set.id===id);
      assert.notEqual(updated.version,baseline.sets.find(set=>set.id===id).version);
      assert.deepEqual(updated.assertions,values);
    }
    pass('可分别为测试组配置整份预期输出和下游字段断言，保存后保留勾选范围与画布固定值');

    const sent=requests.length;
    page.on('request',monitor);
    await start.click();
    await done();
    page.off('request',monitor);
    assert.equal(requests.length,sent+2);
    assert.deepEqual(mutations,[]);
    const tested=await page.evaluate(ids=>Promise.all(ids.map(id=>api('/api/workflow-executions/'+id))),
      requests.slice(sent).map(req=>req.request_id));
    const resultFor=id=>tested.find(record=>record.test_set.id===id);
    for(const id of [groupA,groupB]){
      const record=resultFor(id),report=record.assertion_report;
      assert.equal(record.status,'SUCCEEDED');
      assert.equal(record.test_set.version,configured.sets.find(set=>set.id===id).version);
      assert.equal(report.status,id===groupA?'PASSED':'FAILED');
      assert.equal(report.total,2);
      assert.equal(report.passed,id===groupA?2:0);
      assert.equal(report.failed,id===groupA?0:2);
      assert.equal(await batchGroup(id).getAttribute('data-verdict'),report.status);
      assert.equal(await batchGroup(id).getAttribute('data-status'),'SUCCEEDED');
    }
    const failedReport=resultFor(groupB).assertion_report;
    assert.deepEqual(failedReport.results.find(r=>r.node_id===summary.id).fields,['title']);
    assert.deepEqual(failedReport.results.find(r=>r.node_id===target.id).fields,['content']);
    await batchGroup(groupA).click();
    await batchNode(target).waitFor();
    assert.equal(await batch.locator('[data-batch-node][data-assert-failed]').count(),0);
    await base.selectOption(groupB);
    await batch.locator('[data-batch-assertion]').click();
    await onlyChanges.check();
    await batchNode(target).waitFor();
    assert.equal(await batchGroup(groupB).getAttribute('aria-pressed'),'true');
    assert.deepEqual(await batch.locator('[data-batch-node][data-assert-failed]').evaluateAll(
      items=>items.map(item=>item.dataset.batchNode).sort()),[summary.id,target.id].sort());
    const mismatch=inspector.locator('[data-assert-mismatch]');
    await batchNode(summary).click();
    const titleDiff=await mismatch.filter({hasText:'title'}).innerText();
    assert.ok(titleDiff.includes(fixtureB.title)&&titleDiff.includes(expectedB[1].expected.title));
    const marked=inspector.locator('pre mark');
    assert.deepEqual(await marked.allTextContents(),[JSON.stringify(fixtureB.title)]);
    assert.deepEqual(JSON.parse(await inspector.locator('pre').innerText()),fixtureB);
    await batchNode(target).click();
    const contentDiff=await mismatch.filter({hasText:'content'}).innerText();
    assert.ok(contentDiff.includes(fixtureB.content)&&contentDiff.includes(expectedB[0].expected));
    for(const large of [false,true]){
      await size(large);
      await fits();
      await mismatch.first().scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(directory,large?'workflow-assert-failed-large.png':'workflow-assert-failed.png')});
    }
    await size(false);
    pass('执行成功与断言通过独立显示，比较自身时筛选仍定位不合预期的节点和字段，并展示实际值与预期值');

    await batch.locator('[data-batch-locate]').click();
    await batch.waitFor({state:'hidden'});
    assert.equal(await cards.nth(2).locator('[data-flow-select]').getAttribute('aria-pressed'),'true');
    await openBatch.click();
    await done();
    await reset.click();
    await editRules(groupB);
    await rows.nth(1).waitFor();
    const expected=rows.first().locator('[data-assert-expected]');
    assert.ok([expectedB[0].expected,JSON.stringify(expectedB[0].expected)].includes(await expected.inputValue()));
    await expected.fill(JSON.stringify(fixtureB.content));
    await rows.nth(1).locator('[data-assert-remove]').click();
    await saveRules();
    const revised=await pinSnapshot();
    assert.deepEqual(revised.sets.find(s=>s.id===groupB).assertions,[{...expectedB[0],expected:fixtureB.content}]);
    await batch.locator('#flow-batch-past').selectOption(resultFor(groupB).test_set.batch_id);
    await done();
    await batchGroup(groupB).click();
    await batchNode(target).click();
    assert.ok((await mismatch.filter({hasText:'content'}).innerText()).includes(expectedB[0].expected));
    await batch.locator('[data-batch-replay]').click();
    const old=await replayDetail(resultFor(groupB).request_id);
    assert.deepEqual(old.assertion_report,failedReport);
    assert.equal(await replay.locator('[data-replay-node][data-assert-failed]').count(),2);
    await replayCard(summary).click();
    assert.deepEqual(await replayValues('output'),fixtureB);
    assert.ok((await replay.locator('#flow-replay-data [data-assert-mismatch]').innerText()).includes(expectedB[1].expected.title));
    assert.deepEqual(await replay.locator('#flow-replay-data pre mark').allTextContents(),[JSON.stringify(fixtureB.title)]);
    await page.screenshot({path:path.join(directory,'workflow-assert-replay.png')});
    assert.deepEqual(revised.pins,baseline.pins);
    assert.equal(await page.evaluate(()=>flowEditorSnapshot()),saved);
    pass('断言可定位画布节点，更新规则后历史批次与回放仍显示原预期和判定结果');

    // Convert trusted snapshots into field rules. Only paths and source
    // references should leave the browser, never copies of preview values.
    const generate=page.locator('#flow-expect-dialog');
    const destination=generate.locator('[data-expect-set]');
    const saveExpected=generate.locator('[data-expect-save]');
    const field=name=>generate.locator('[data-expect-path="'+name+'"]');
    const paths=()=>generate.locator('[data-expect-path]:checked').evaluateAll(
      inputs=>inputs.map(el=>el.dataset.expectPath).sort());
    const chooseFields=async names=>{
      const visible=await generate.locator('[data-expect-path]').evaluateAll(inputs=>inputs.map(el=>el.dataset.expectPath));
      for(const name of visible)await field(name).setChecked(names.includes(name));
      assert.deepEqual(await paths(),[...names].sort());
    };
    const submitExpected=async(source,node,reference)=>{
      const chosen=await paths(),setId=await destination.inputValue();
      const [res]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===url+'/api/workflow-pins/sets/expected'),
        saveExpected.click()
      ]);
      assert.ok(res.ok(),await res.text());
      const req=res.request().postDataJSON();
      assert.equal(req.source,source);
      assert.equal(req.node_id,node.id);
      assert.equal(req[source==='pin'?'pin_version':'request_id'],reference);
      assert.deepEqual(req.paths.slice().sort(),chosen);
      if(setId)assert.equal(req.set_id,setId);
      for(const key of ['output','expected','assertions'])assert.equal(req[key],undefined);
      assert.ok(!JSON.stringify(req).includes(fixtureB.content));
      const {saved_set_id}=await res.json();
      await generate.waitFor({state:'hidden'});
      const group=(await pinSnapshot()).sets.find(s=>s.id===saved_set_id);
      assert.ok(group&&(!setId||group.id===setId));
      return group;
    };
    const eq=(node,path,expected)=>({node_id:node.id,path,op:'eq',expected});
    const replayExpected=replay.locator('#flow-replay-pin [data-expect-open]');
    await replay.locator('[data-replay-tab=input]').click();
    assert.ok(await replayExpected.isHidden());
    await replay.locator('[data-replay-tab=output]').click();
    await replayExpected.click();
    await field('title').waitFor();
    assert.equal(await destination.inputValue(),groupB);
    const dynamic=['timestamp','checks[0].requestId','checks[0].created_at'];
    for(const name of dynamic)assert.equal(await field(name).isChecked(),false);
    for(const name of ['content','title','checks[0].count','checks[0].approved'])assert.ok(await field(name).isChecked());
    await field(dynamic[1]).check();
    assert.ok((await paths()).includes(dynamic[1]));
    await generate.locator('[data-expect-ignore]').click();
    for(const name of dynamic)assert.equal(await field(name).isChecked(),false);
    for(const large of [false,true]){
      await size(large);
      assert.ok(await generate.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await page.screenshot({path:path.join(directory,large?'workflow-expected-large.png':'workflow-expected.png')});
    }
    await size(false);
    await chooseFields([]);
    assert.ok(await saveExpected.isDisabled());
    const searchFields=generate.locator('[data-expect-search]');
    await searchFields.fill('approved');
    assert.ok(await field('title').isHidden());
    await field('checks[0].approved').check();
    await searchFields.clear();
    await field('title').waitFor();
    assert.deepEqual(await paths(),['checks[0].approved']);
    await generate.locator('[data-expect-all]').click();
    for(const name of dynamic)assert.ok(await field(name).isChecked());
    await chooseFields(['title','checks[0].approved','checks[0].count']);
    const fromReplay=await submitExpected('canvas',summary,old.request_id);
    const derived=[eq(summary,'title',fixtureB.title),eq(summary,'checks[0].approved',false),eq(summary,'checks[0].count',0)];
    const manual={...expectedB[0],expected:fixtureB.content};
    assert.deepEqual(new Set(fromReplay.assertions),new Set([manual,...derived]));
    assert.ok(await replay.isVisible());
    assert.deepEqual((await replayDetail(old.request_id)).assertion_report,failedReport);
    pass('历史输出默认排除时间戳与嵌套 ID，可手动重新勾选。仅为所选字段生成断言，零值和布尔值保留原类型');

    await replay.locator('[data-replay-batch]').click();
    await done();
    await batchNode(target).click();
    assert.equal(await batchGroup(groupB).getAttribute('data-verdict'),'FAILED');
    const batchExpected=inspector.locator('[data-expect-open]');
    await batchExpected.click();
    await field('content').waitFor();
    assert.equal(await destination.inputValue(),groupB);
    await chooseFields(['content']);
    const fromBatch=await submitExpected('canvas',target,old.request_id);
    assert.deepEqual(new Set(fromBatch.assertions),new Set([...derived,manual,eq(target,'content',old.nodes[target.id].output.content)]));
    assert.equal(await batchGroup(groupB).getAttribute('data-verdict'),'FAILED');
    await batchGroup(groupA).click();
    await batchNode(summary).click();
    await batchExpected.click();
    await field('title').waitFor();
    assert.equal(await destination.inputValue(),groupA);
    await chooseFields(['title']);
    const converted=await submitExpected('canvas',summary,resultFor(groupA).request_id);
    assert.deepEqual(new Set(converted.assertions),new Set([expectedA[0],eq(summary,'title',fixture.title)]));
    assert.deepEqual((await pinSnapshot()).pins,baseline.pins);
    pass('从批次结果更新预期只替换选中节点的等值断言，保留其他节点、手写包含规则、画布固定值和旧批次判定');

    await reset.click();
    await batch.locator('[data-batch-all]').click();
    for(const id of [groupA,groupB])await batch.locator('[data-batch-check][value="'+id+'"]').check();
    await start.click();
    await done();
    for(const id of [groupA,groupB])assert.equal(await batchGroup(id).getAttribute('data-verdict'),'PASSED');
    const frozen=await page.evaluate(id=>api('/api/workflow-executions/'+id),old.request_id);
    assert.deepEqual(frozen.assertion_report,failedReport);
    await batch.locator('[data-batch-close]').click();
    await batch.waitFor({state:'hidden'});
    pass('按新预期再次运行时两个测试组自动通过，旧记录保留原始失败字段');

    await badge.click();
    const debugExpected=panel.locator('#flow-pin-actions [data-expect-open]');
    await debugExpected.click();
    await field('title').waitFor();
    await destination.selectOption(groupA);
    await chooseFields(['content']);
    const fromPin=await submitExpected('pin',summary,baseline.pins.find(pin=>pin.node_id===summary.id).version);
    assert.deepEqual(new Set(fromPin.assertions),new Set([expectedA[0],eq(summary,'content',fixture.content)]));
    await panel.locator('[data-flow-unpin]').click();
    await active.waitFor({state:'hidden'});
    await run(2).click();
    await page.waitForFunction(id=>!flowDebug.job&&flowDebug.rows.get(id)?.status==='SUCCEEDED',target.id);
    const live=await page.evaluate(id=>flowDebug.rows.get(id),target.id);
    await debugExpected.click();
    await field('content').waitFor();
    await destination.selectOption('');
    await generate.locator('[data-expect-name]').fill('交付标准 · 完整执行');
    await chooseFields(['content']);
    const created=await submitExpected('debug',target,live.request);
    assert.deepEqual(created.node_ids,[]);
    assert.deepEqual(created.assertions,[eq(target,'content',live.output.content)]);
    assert.deepEqual((await pinSnapshot()).pins,[]);
    await openBatch.click();
    await done();
    await reset.click();
    await batch.locator('[data-batch-all]').click();
    await batch.locator('[data-batch-check][value="'+created.id+'"]').check();
    await start.click();
    await done();
    assert.equal(await batchGroup(created.id).getAttribute('data-verdict'),'PASSED');
    await batchNode(target).click();
    assert.equal(await batch.locator('[data-batch-node]').count(),3);
    await batch.locator('[data-batch-close]').click();
    await batch.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>flowEditorSnapshot()),saved);
    pass('固定数据与单节点调试结果均可设为预期，无固定输入时可直接创建完整执行的测试组，工作流定义不变');
    await dialog.locator('.dialog-foot [data-close]').click();
    await dialog.waitFor({state:'hidden'});
  }

  await verifyLargeCanvas();
  await verifyDebug();
  await verifyLibrary();
  await verifyDataNodes();
  await verifyPins();
  await page.setViewportSize({width:1024,height:900});
  await page.evaluate(()=>{
    document.documentElement.style.fontSize='200%';
    document.documentElement.dataset.theme='light';
  });
  await page.locator('[data-flow-new]').first().click();
  await dialog.locator('#flow-metadata > summary').click();
  const search = library.locator('#flow-library-search');
  await search.fill('风险复核');
  await search.press('Enter');
  const choice = library.locator('[data-flow-library-agent="'+libraryAgent.id+'"]');
  assert.ok(await choice.evaluate(el=>el===document.activeElement));
  await dialog.locator('.flow-designer').evaluate(el=>el.scrollIntoView({block:'start'}));
  const libBounds=await library.boundingBox(), canvasBounds=await viewport.boundingBox();
  assert.ok(libBounds.x+libBounds.width<=canvasBounds.x+1 && canvasBounds.width>480);
  assert.ok(await library.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.querySelector('#flow-library-list').scrollWidth<=el.clientWidth+1));
  await page.screenshot({path:path.join(directory,'workflow-library-large.png')});
  await drag(choice, {x:canvasBounds.x+canvasBounds.width*.5, y:canvasBounds.y+canvasBounds.height*.48});
  assert.ok(await library.isVisible() && await viewport.isVisible());
  assert.equal((await graph()).nodes[0].agent_id,libraryAgent.id);
  assert.equal(await cards.count(),1);
  await discard();
  pass('1024px 和 200% 字号下节点库与画布并排可用，键盘选择及拖拽有效');
  await page.setViewportSize({width:1600,height:1080});
  await page.evaluate(()=>{
    document.documentElement.style.fontSize='100%';
    document.documentElement.dataset.theme='dark';
  });
  await page.locator('[data-flow-new]').first().click();
  await collapseLibrary();
  await dialog.locator('#flow-name').fill('工作流拖拽验收');
  await dialog.locator('#flow-metadata > summary').click();
  const seed = await graph();
  const firstDrop = await blank(.39, .26);
  await drag(add, firstDrop, true);
  assert.deepEqual(await graph(), seed, '尚未配置的起点也能取消拖入');
  await drag(add, firstDrop);
  const first = await checkDrop(1, firstDrop, []);
  assert.notEqual(first, seed.nodes[0].id, '第一次拖入应替换未配置起点');
  const body = cards.first().locator('[data-flow-select]');
  const beforeMove = await graph();
  await drag(body, await center(goal));
  assert.deepEqual(await graph(), beforeMove, '整卡拖到配置区域应还原位置');
  const origin = await center(body);
  await drag(body, {x:origin.x - 168, y:origin.y});
  assert.equal((await graph()).positions[first].x, beforeMove.positions[first].x - 168);
  pass('首次拖入替换未配置起点，整张卡片可移动和越界取消');
  await goal.fill('列出要点。');
  assert.equal(await cards.count(), 1);
  const drop = await blank(.58, .30);
  await drag(add, drop);
  const second = await checkDrop(2, drop, []);
  await goal.fill('提炼风险。');
  pass('工具栏拖放新增独立节点，落点及选中状态正确');

  await drag(output(0), await center(input(1)));
  const linked = await graph();
  assert.deepEqual(linked.nodes[1].depends_on, [first]);
  assert.ok(await dialog.locator('[data-flow-dependency="' + first + '"]').isChecked());
  await drag(output(0), await center(input(1)));
  assert.deepEqual(await graph(), linked, '重复连线不修改工作流');
  await drag(output(1), await center(cards.first()));
  assert.deepEqual(await graph(), linked, '禁止反向连接形成循环');
  await drag(output(0), await center(input(0)));
  assert.deepEqual(await graph(), linked, '禁止自连接');
  await drag(output(0), await center(output(1)));
  assert.deepEqual(await graph(), linked, '禁止输出端口之间直接连线');
  pass('拖动输出端口建立依赖并同步配置，拒绝重复、循环和自连接');

  const condition = dialog.locator('[data-design-toggle=condition]');
  await condition.check();
  await dialog.locator('[data-condition-field=value]').fill('已完成');
  const conditional = await graph();
  await viewport.focus();
  await page.keyboard.press('Tab');
  assert.ok(await dialog.locator('[data-flow-disconnect]').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  assert.deepEqual((await graph()).nodes[1].depends_on, []);
  assert.equal((await graph()).nodes[1].condition, undefined);
  await dialog.locator('[data-flow-undo]').click();
  assert.deepEqual(await graph(), conditional, '撤销断线应恢复原有条件和依赖');
  await condition.uncheck();
  const edge = await center(dialog.locator('[data-flow-disconnect]'));
  await page.mouse.move(edge.x, edge.y);
  await dialog.locator('[data-flow-disconnect]').click();
  assert.deepEqual((await graph()).nodes[1].depends_on, []);
  await output(0).click();
  await input(1).click();
  assert.deepEqual(await graph(), linked, '点击两端口仍能建立原有连接');
  pass('键盘和鼠标均能断线、撤销恢复条件、点击两端口重新连接');

  const empty = await blank(.65, .75);
  await drag(output(1), empty, true);
  await drag(add, empty, true);
  await drag(output(1), await center(goal));
  await drag(add, await center(goal));
  assert.deepEqual(await graph(), linked, 'Esc 或画布外放手不修改工作流');
  assert.ok(await dialog.isVisible() && await page.locator('#confirm-dialog').isHidden());
  assert.ok(await page.evaluate(() => !flowPointer && !flowDesign.connecting));
  pass('Esc 与画布外放手取消拖拽，编辑器保持可用');

  await viewport.focus();
  await page.keyboard.press('-');
  assert.ok(await page.evaluate(() => flowCanvasZoom() < 1));
  const next = await blank(.78, .70);
  await drag(output(1), next, false, 'workflow-preview');
  const third = await checkDrop(3, next, [second]);
  await goal.fill('综合上游信息。');
  const rag = await blank(.23, .70);
  await drag(dialog.locator('[data-flow-add-retrieval]'), rag);
  const fourth = await checkDrop(4, rag, []);
  assert.equal(await goal.count(),0);
  await dialog.locator('[data-retrieval-field=query]').fill('交付标准');
  await drag(output(3), await center(cards.nth(2)));
  const saved = await graph();
  assert.equal(saved.nodes[2].id, third);
  assert.deepEqual(saved.nodes[2].depends_on, [second, fourth]);
  assert.equal(saved.nodes[3].retrieval.query, '交付标准');
  pass('缩放后拖至空白创建下游、拖入知识检索、拖至节点卡片汇合');
  await page.screenshot({path:path.join(directory, 'workflow-drag.png')});

  await dialog.locator('#flow-keep-draft').click();
  await page.locator('#flow-draft-resume').waitFor();
  await page.reload();
  await page.locator('#flow-draft-resume').click();
  await dialog.waitFor();
  await collapseLibrary();
  assert.deepEqual(await graph(), saved, '刷新并恢复草稿后保留节点、连接和布局');
  await dialog.locator('[type=submit]').click();
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>state.flows.workflows.some(w=>w.name==='工作流拖拽验收'));
  const savedId=await page.evaluate(()=>state.flows.workflows.find(w=>w.name==='工作流拖拽验收').id);
  await page.locator('[data-edit-flow="'+savedId+'"]').click();
  await dialog.waitFor();
  await collapseLibrary();
  assert.deepEqual(await graph(), saved, '保存后重新编辑保留节点、连接和布局');
  assert.ok(await page.evaluate(() => !flowEditorIsDirty() && !readFlowDraft()));
  pass('刷新恢复草稿和保存重开均保留拖拽布局与连接');
  await page.setViewportSize({width:1024,height:900});
  await dialog.locator('#flow-pane-canvas').click();
  await page.evaluate(() => document.documentElement.dataset.theme='light');
  await dialog.locator('#flow-canvas-region').focus();
  await page.keyboard.press('0');
  await drag(add, await blank(.84, .39));
  assert.equal(await cards.count(), 5);
  assert.ok(await viewport.isVisible(), '窄屏拖拽后应留在画布上');
  await page.screenshot({path:path.join(directory, 'workflow-narrow.png')});
  for (let i=5; i<12; i++) await add.click();
  assert.equal(await cards.count(), 12);
  assert.ok(await add.isEnabled() && await dialog.locator('[data-flow-add-retrieval]').isEnabled());
  await toggleLibrary.click();
  await library.waitFor();
  assert.ok(await library.locator('[data-flow-library-kind=branch]').isEnabled());
  assert.ok(await library.locator('[data-flow-library-kind=merge]').isEnabled());
  await collapseLibrary();
  await drag(output(11), await blank(.8, .5));
  assert.equal(await cards.count(),13);
  const last = await graph();
  assert.deepEqual(last.nodes[12].depends_on,[last.nodes[11].id]);
  await dialog.locator('#flow-keep-draft').click();
  await page.locator('#flow-draft-resume').waitFor();
  await page.reload();
  await page.locator('#flow-draft-resume').click();
  await dialog.waitFor();
  assert.deepEqual(await graph(),last);
  pass('窄屏第 12 个节点仍可拖出第 13 个节点，刷新恢复草稿保留所有节点和连接');
  await discard();
  await page.locator('[data-start-flow="'+savedId+'"]').click();
  await page.waitForFunction(() => flowStartEditor && !flowStartEditor.opening);
  assert.ok(await page.evaluate(() => flowStartEditor.ready), await page.locator('#flow-start-form').innerText());
  await page.locator('#flow-start-form [type=submit]').click();
  await page.waitForFunction(id => state.flowDetail?.run?.status === 'SUCCEEDED' && state.flowDetail.run.nodes[id],third,{timeout:60000});
  const executed = await page.evaluate(() => state.flowDetail.run.nodes);
  assert.equal(Object.keys(executed).length, 4);
  for (const node of saved.nodes) {
    const result = executed[node.id];
    assert.equal(result.status, 'SUCCEEDED');
    assert.deepEqual(result.inputs.map(i => i.node_id), node.depends_on);
    for (const input of result.inputs) {
      const parent=saved.nodes.find(n=>n.id===input.node_id);
      if(parent.type==='retrieval'){
        assert.deepEqual(input.artifact,executed[parent.id].output);
        assert.equal(input.run_id,await page.evaluate(()=>state.flowDetail.run.id));
      }else assert.equal(input.run_id,executed[input.node_id].run_id);
      assert.ok(input.artifact && input.content_hash);
    }
  }
  pass('四节点模拟运行成功，汇合节点实际收到两条连线的上游产物');
  // Create a second graph from scratch using output-to-empty-space gestures.
  await page.setViewportSize({width:1600,height:1080});
  await page.evaluate(()=>{state.flowSection='definitions';navigate('workflows');});
  await page.waitForFunction(()=>!state.busy && !!document.querySelector('[data-flow-new]'));
  await page.locator('[data-flow-new]').first().click();
  await dialog.locator('#flow-name').fill('多节点分流验收');
  await dialog.locator('#flow-metadata > summary').click();
  await viewport.focus();
  await page.keyboard.press('-');
  await page.keyboard.press('-');
  await drag(library.locator('[data-flow-library-agent="'+libraryAgent.id+'"]'),await blank(.16,.50));
  await goal.fill('检查交付清单，标记需要复核的事项。');
  await drag(library.locator('[data-flow-library-kind=branch]'),await blank(.49,.50));
  const gate=(await graph()).nodes[1];
  await dialog.locator('[data-design-field=name]').fill('需要复核？');
  await dialog.locator('[data-condition-field=value]').fill('需要复核');
  for(const [side,row,name,task] of [
    ['true',.25,'人工复核','整理复核要点与待确认问题。'],
    ['false',.75,'常规归档','输出材料清单与归档说明。']
  ]){
    await drag(cards.nth(1).locator('[data-flow-port="'+side+'"]'),await blank(.83,row));
    const child=(await graph()).nodes.at(-1);
    assert.deepEqual(child.depends_on,[gate.id]);
    assert.deepEqual(child.input_ports,{[gate.id]:side});
    await dialog.locator('[data-design-field=name]').fill(name);
    await goal.fill(task);
  }
  await cards.nth(1).locator('[data-flow-select]').click();
  await dialog.locator('#flow-inspector').evaluate(el=>el.scrollTop=0);
  await page.screenshot({path:path.join(directory,'workflow-if.png')});
  await cards.nth(1).locator('[data-flow-port=false]').click();
  await library.locator('[data-flow-library-agent="'+libraryAgent.id+'"]').click();
  assert.deepEqual((await graph()).nodes[4].input_ports,{[gate.id]:'false'});
  await goal.fill('补充低风险说明。');
  pass('分别从 True 和 False 拖到空白创建下游，同一端口可继续连接多个智能体');
  for(let i=5;i<13;i++){
    await add.click();
    await goal.fill('核对资料 '+(i+1));
  }
  const large=await graph();
  assert.equal(large.nodes.length,13);
  await dialog.locator('#flow-keep-draft').click();
  await page.locator('#flow-draft-resume').waitFor();
  await page.reload();
  await page.locator('#flow-draft-resume').click();
  await dialog.waitFor();
  assert.deepEqual(await graph(),large);
  await dialog.locator('[type=submit]').click();
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>state.flows.workflows.some(w=>w.name==='多节点分流验收'));
  const largeId=await page.evaluate(()=>state.flows.workflows.find(w=>w.name==='多节点分流验收').id);
  await page.locator('[data-edit-flow="'+largeId+'"]').click();
  await dialog.waitFor();
  assert.deepEqual(await graph(),large);
  pass('含独立 IF 和两条输出的 13 节点工作流可恢复草稿、保存和重新编辑');
  await verifyCanvasStop(large);
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(directory,'results.json'), JSON.stringify({passed:checks.length,checks,errors}, null, 2));
  console.log('Evidence: ' + directory);
}

async function main() {
  const root = path.resolve(__dirname, '..');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-drag-'));
  console.error('Workflow test directory: ' + directory);
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.on('error', reject).listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'),
    ['-m', 'agent_framework', '--data-dir', path.join(directory, 'data'), '--tenant', 'ui-workflow-drag',
      'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd:root});
  let browser, page, launchError, log = '';
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { log += data; });
  server.stderr.on('data', data => { log += data; });
  try {
    const url = 'http://127.0.0.1:' + port;
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw Error('Test service failed: ' + log);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless:true, channel:process.env.AGENT_TEST_BROWSER || 'chrome'});
    page = await browser.newPage({viewport:{width:1600, height:1080}, reducedMotion:'reduce'});
    await verify(page, url, directory);
  } catch (error) {
    await page?.screenshot({path:path.join(directory, 'failure.png')}).catch(() => {});
    throw error;
  } finally {
    await browser?.close();
    if (server.pid && server.exitCode === null) {
      server.kill('SIGINT');
      await Promise.race([new Promise(resolve => server.once('exit', resolve)), delay(3000, null, {ref:false})]);
      if (server.exitCode === null) server.kill('SIGKILL');
    }
    await fs.writeFile(path.join(directory, 'server.log'), log);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
