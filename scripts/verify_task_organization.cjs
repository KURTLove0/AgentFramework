/* Exercise multi-page task organization in a disposable workspace with the mock runtime. */
'use strict';
const {isDeepStrictEqual} = require('node:util');
const {verifyQueuedMessages} = require('./queued_message_fixture.cjs');

verifyQueuedMessages('task-organization', async ({page,at,first,check,settle,sizes,capture,geometry}) => {
  const writes = [], receipts = [];
  const applyPath = '/api/task-organization/apply';
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === applyPath) writes.push(request.postDataJSON());
    if (path.startsWith('/api/task-organization/receipts/')) receipts.push(path.split('/').at(-1));
  });
  const {latest,pending} = await page.evaluate(async () => {
    let pending;
    for (let i = 1; i <= 50; i++) {
      const packet = await api('/api/runs',{goal:'待启动的交付核对 '+i,runtime:'mock',start:false,grant:false,budget:{max_wall_seconds:600}});
      pending = packet.run.run_id;
    }
    const [agent] = (await api('/api/agents?view=catalog')).agents;
    const packet = await api('/api/tasks',{goal:'核对发布 <img id=batch-markup> '+('LongChecklistItem_'.repeat(10)),
      agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
    navigate('runs');
    return {latest:packet.run.run_id,pending};
  });
  const ready = async (pageNumber = 1) => {
    await page.waitForFunction(n => state.view === 'runs' && !state.selected && !state.busy &&
      state.runCursorStack.length === n-1 && !runHistoryState().pending && runHistoryState().dataPath === runsRequest() &&
      document.querySelector('.run-list-panel') && document.getElementById('content').getAttribute('aria-busy') !== 'true', pageNumber);
    await settle();
  };
  const snapshot = () => page.evaluate(async () => {
    const {runs} = await api('/api/runs?visibility=all&limit=100');
    return Object.fromEntries(runs.map(r => [r.run_id,{favorite:r.favorite,archive:r.archive}]));
  });
  const savedBatches = () => page.evaluate(() => Object.keys(sessionStorage)
    .filter(key => key.startsWith('agent-run-batch:v1:')).map(key => JSON.parse(sessionStorage.getItem(key))));
  const control = name => at('#run-batch-'+name);
  const box = id => at('tr[data-run="'+id+'"] input[data-batch-task]');
  const countIs = async n => new RegExp('已选\\s*'+n+'\\s*项').test(await control('count').innerText());
  const dialog = control('dialog');
  const statuses = status => dialog.locator('li[data-batch-status="'+status+'"]');
  const preview = async (action, n = 1) => {
    await control(action).click();
    await statuses('ready').first().waitFor();
    check(action+' 预览可提交 '+n+' 项',await statuses('ready').count() === n && await control('confirm').isEnabled());
  };
  const confirm = async (n = 1) => {
    await control('confirm').press('Enter');
    await statuses('changed').first().waitFor();
    check('结果显示已更新 '+n+' 项',await statuses('changed').count() === n);
  };
  const done = async () => {
    await control('done').click();
    await dialog.waitFor({state:'hidden'});
    await ready();
    check('完成后退出批量模式',await control('bar').isHidden());
  };
  const turnPage = async (direction, number) => {
    await at('[data-run-page="'+direction+'"]').click();
    await ready(number);
  };
  await page.waitForFunction(id => state.view === 'runs' && state.runs.some(r => r.run_id === id && r.status === 'SUCCEEDED' && !r.job?.active), latest);
  await ready();
  const initial = await snapshot();
  await control('toggle').press('Enter');
  await box(latest).press('Space');
  check('空格选中任务，本页显示部分选择',await countIs(1) && await control('all').evaluate(el => el.indeterminate));
  await page.evaluate(() => renderRunHistory());
  check('列表重绘后仍选中原任务并保留键盘焦点',await box(latest).evaluate(el => el.checked && document.activeElement === el));
  await at('tr[data-run="'+latest+'"] .task-link').click();
  await page.waitForFunction(id => state.selected === id && state.detail?.run?.run_id === id && !state.busy,latest);
  await page.goBack();
  await ready();
  check('查看任务详情再返回仍保留选择',await countIs(1) && await box(latest).isChecked());
  await control('clear').click();
  // A background response can replace state.runs before the table is redrawn.
  const visibleItems = await page.evaluate(() => {
    const rows = state.runs;
    try {
      state.runs = rows.slice(1).map(row => ({...row,favorite:{...row.favorite,revision:row.favorite.revision+1}}));
      document.getElementById('run-batch-all').click();
    } finally {
      state.runs = rows;
    }
    return rows.map(row => ({task_id:row.run_id,revision:row.favorite.revision}));
  });
  check('全选限于本页 50 项',await countIs(50) && await control('all').isChecked() && await at('input[data-batch-task]:checked').count() === 50);
  const [previewRequest] = await Promise.all([page.waitForRequest('**/api/task-organization/preview'),preview('favorite',50)]);
  check('后台数据先于表格更新时，全选仍使用屏幕上的任务和版本',isDeepStrictEqual(previewRequest.postDataJSON().items,visibleItems));
  await control('back').click();
  await dialog.waitFor({state:'hidden'});
  await at('#run-sort').selectOption('created_asc',{force:true});
  await ready();
  check('改变排序清空选择，保留批量模式',await countIs(0) && await box(first).isVisible());
  await at('#run-sort').selectOption('created_desc',{force:true});
  await ready();
  await box(latest).click();
  await at('#run-search').fill('核对发布');
  await page.waitForFunction(() => state.search === '核对发布' && state.runPage?.filtered_total === 1);
  await ready();
  check('搜索后清空选择，不误选同一条结果',await countIs(0) && !await box(latest).isChecked());
  await at('#run-search').fill('');
  await page.waitForFunction(() => state.search === '' && state.runPage?.filtered_total === 52);
  await ready();
  await box(latest).click();
  // Hold a real first-page background refresh until the second page renders.
  // A visible, enabled pagination control must accept the first click.
  const reading = Promise.withResolvers(), release = Promise.withResolvers();
  const firstPage = url => url.pathname === '/api/runs' && !url.searchParams.has('cursor');
  await page.route(firstPage, async route => {
    const response = await route.fetch();
    reading.resolve();
    await release.promise;
    await route.fulfill({response});
  },{times:1});
  const deadline = setTimeout(() => reading.reject(Error('First page refresh did not arrive')),10000);
  try {
    await page.evaluate(() => { void refresh(); });
    await reading.promise;
    await at('[data-run-page="next"]').click();
    check('后台刷新期间首次点击下一页立即生效',await page.evaluate(() => state.runCursorStack.length === 1));
    await box(first).waitFor();
  } finally {
    clearTimeout(deadline);
    release.resolve();
  }
  await ready(2);
  check('迟到的第一页结果不会覆盖末页和跨页选择',await box(first).isVisible() && !await box(latest).count() && await countIs(1));
  await control('all').click();
  check('末页全选保留前一页的选择',await countIs(3) && await box(first).isChecked());
  await control('all').click();
  check('取消本页全选不影响前一页',await countIs(1) && !await box(first).isChecked());
  await box(first).click();
  await control('clear').click();
  await turnPage('prev',1);
  check('清空同时移除其他页的选择',await countIs(0) && !await box(latest).isChecked());
  await box(latest).click();
  await turnPage('next',2);
  await box(first).click();
  await turnPage('prev',1);
  check('往返翻页后按任务编号保留两项选择',await countIs(2) && await box(latest).isChecked() && !await box(pending).isChecked());

  for (const [width,theme,scale] of [[1024,'light','100%'],[1280,'dark','100%'],[1440,'light','100%'],[1920,'light','200%'],[1024,'dark','200%']]) {
    await sizes(width,theme,scale);
    // A refresh can detach a locator's element handle before evaluate runs.
    // Resolve, reveal and measure the live bar in a single browser turn.
    const layout = await page.evaluate(() => {
      const el=document.getElementById('run-batch-bar');
      if (!el) throw Error('Missing batch bar after viewport change');
      el.scrollIntoView({block:'nearest',behavior:'instant'});
      const rect=el.getBoundingClientRect();
      return {
        top:rect.top,bottom:rect.bottom,pageTop:scrollY,
        visible:rect.bottom>0 && rect.top<innerHeight && rect.height>0,
        width:el.clientWidth,scroll:el.scrollWidth,overflow:document.documentElement.scrollWidth-innerWidth,
        clipped:[...el.querySelectorAll('button')].filter(b => b.scrollWidth>b.clientWidth+1 || b.scrollHeight>b.clientHeight+1).map(b => b.id)
      };
    });
    const measurement={viewport:width,theme,scale,...layout};
    geometry.push(measurement);
    const fits=layout.visible && layout.width>0 && layout.scroll<=layout.width+1 && layout.overflow<=1 && !layout.clipped.length;
    if (!fits) console.error('Batch layout:',measurement);
    check(width+' '+scale+' 批量操作区和按钮无裁切',fits);
    await capture('selection-'+width+'-'+theme);
  }
  await preview('favorite',2);
  check('任务标题作为文本展示',!(await dialog.locator('#batch-markup').count()) && (await dialog.innerText()).includes('<img id=batch-markup>'));
  check('放大后确认按钮能在对话框内操作',await control('confirm').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left>=0 && rect.top>=0 && rect.right<=innerWidth+1 && rect.bottom<=innerHeight+1;
  }));
  await capture('preview-1024');
  await control('back').press('Enter');
  await dialog.waitFor({state:'hidden'});
  check('返回选择没有写入，跨页选择仍在',!writes.length && await countIs(2) && isDeepStrictEqual(initial,await snapshot()));
  await sizes(1280,'light','100%');
  await preview('favorite',2);
  await confirm(2);
  const favorites = await snapshot();
  check('一次写入收藏跨页两项，未选任务保持原样',writes.length === 1 && writes[0].action === 'favorite' &&
    favorites[first].favorite.favorited && favorites[latest].favorite.favorited && !favorites[pending].favorite.favorited);
  await done();
  await at('#run-favorites-filter').click();
  await ready();
  check('只看收藏可以找到刚收藏的两项',await page.evaluate(() => state.runPage.filtered_total === 2));
  await control('toggle').click();
  await control('all').click();
  await preview('unfavorite',2);
  await confirm(2);
  await done();
  check('取消收藏后筛选列表立即变空',await page.evaluate(() => state.runPage.filtered_total === 0));
  await at('#run-favorites-filter').click();
  await ready();

  await control('toggle').click();
  await box(latest).click();
  await box(pending).click();
  await preview('archive');
  check('待启动任务单独列为不可归档',await statuses('blocked').count() === 1);
  await capture('archive-preview');
  await confirm();
  await done();
  check('只提交可归档的任务并刷新列表',writes.at(-1).items.length === 1 && writes.at(-1).items[0].task_id === latest &&
    !await at('tr[data-run="'+latest+'"]').count() && await at('tr[data-run="'+pending+'"]').isVisible());
  await at('#run-visibility-filter').selectOption('all',{force:true});
  await ready();
  await control('toggle').click();
  await box(latest).click();
  await box(pending).click();
  await preview('restore');
  check('已在列表中的任务无需移回',await statuses('unchanged').count() === 1);
  await confirm();
  await done();
  const restored = await snapshot();
  check('移回后归档版本递增，待启动任务仍未变化',!restored[latest].archive.archived && restored[latest].archive.revision === 2 &&
    isDeepStrictEqual(initial[pending],restored[pending]));

  // A second client changes one row after the preview. Undo must leave that row alone.
  await control('toggle').click();
  await box(latest).click();
  await box(pending).click();
  await preview('favorite',2);
  await page.evaluate(async id => {
    const revision = state.runs.find(r => r.run_id === id).favorite.revision;
    await api('/api/tasks/'+id+'/favorite',{favorited:true,revision});
  },latest);
  await confirm();
  check('预览后并发修改的一项报告冲突，另一项成功',await statuses('conflict').count() === 1);
  await capture('partial-result');
  await preview('undo');
  await confirm();
  await done();
  const reverted = await snapshot();
  check('撤销只处理本次实际修改的任务',writes.at(-1).action === 'unfavorite' && writes.at(-1).items.length === 1 &&
    writes.at(-1).items[0].task_id === pending && reverted[latest].favorite.favorited && !reverted[pending].favorite.favorited);

  // Lose the reply after the server commits. Refresh and reconcile without a second POST.
  await control('toggle').click();
  await box(latest).click();
  await preview('unfavorite');
  await page.route('**'+applyPath,async route => { await route.fetch(); await route.abort('failed'); },{times:1});
  await control('confirm').click();
  await control('review').waitFor();
  const sent = writes.length;
  await page.reload();
  await ready();
  check('刷新后本页仅保留操作、请求编号、任务编号和版本',isDeepStrictEqual(await savedBatches(),[{
    action:'unfavorite',request_id:writes[sent-1].request_id,items:[{task_id:latest,revision:reverted[latest].favorite.revision}]
  }]));
  await control('recover').click();
  await control('review').click();
  await statuses('changed').waitFor();
  check('刷新后按原编号核对已提交回执，无重复写入',receipts.at(-1) === writes[sent-1].request_id && writes.length === sent && !(await snapshot())[latest].favorite.favorited);
  await done();

  // Drop the request before it reaches the server. A missing receipt permits an identical retry.
  await control('toggle').click();
  await box(latest).click();
  await preview('favorite');
  await page.route('**'+applyPath,route => route.abort('failed'),{times:1});
  await control('confirm').click();
  await control('review').click();
  await control('retry').waitFor();
  check('无回执时未自动重发',writes.length === sent+1 && receipts.at(-1) === writes.at(-1).request_id && !(await snapshot())[latest].favorite.favorited);
  await control('retry').click();
  await statuses('changed').waitFor();
  check('重试保留原请求编号、版本和任务',writes.length === sent+2 && isDeepStrictEqual(writes.at(-1),writes.at(-2)) && (await snapshot())[latest].favorite.favorited);
  await done();
  check('核对与重试完成后清除本页记录和入口',await control('recover').isHidden() && !(await savedBatches()).length);

  // A generic 404 (e.g. an unavailable endpoint) cannot authorize another submission.
  const beforeDiscard = await snapshot();
  await control('toggle').click();
  await box(latest).click();
  await preview('unfavorite');
  await page.route('**'+applyPath,route => route.abort('failed'),{times:1});
  await control('confirm').click();
  await control('review').waitFor();
  const dropped = writes.length;
  await page.route('**/api/task-organization/receipts/*',route =>
    route.fulfill({status:404,json:{error:'核对接口暂时不可用'}}),{times:1});
  await control('review').click();
  await control('error').filter({hasText:'核对接口暂时不可用'}).waitFor();
  check('普通 404 不提供重发，仍能再次核对',await control('retry').isHidden() && await control('review').isVisible() && writes.length === dropped);
  await control('review').click();
  await control('retry').waitFor();
  await control('discard').click();
  await control('confirm-discard').waitFor();
  check('专属回执缺失响应允许放弃，确认之前仍保留记录',receipts.at(-1) === writes.at(-1).request_id &&
    isDeepStrictEqual(await savedBatches(),[writes.at(-1)]));
  await control('confirm-discard').click();
  await dialog.waitFor({state:'hidden'});
  await ready();
  await control('toggle').waitFor();
  check('放弃仅清除本页核对入口和记录，不写入任务',await control('recover').isHidden() && !(await savedBatches()).length &&
    writes.length === dropped && isDeepStrictEqual(beforeDiscard,await snapshot()));

  // Keep background reads failing until the user retries the list explicitly.
  await control('toggle').click();
  await box(latest).click();
  await preview('unfavorite');
  const listPath = /\/api\/runs\?/;
  const failRead = route => route.request().method() === 'GET'
    ? route.fulfill({status:503,json:{error:'列表读取暂时不可用'}}) : route.continue();
  await page.route(listPath,failRead);
  try {
    await confirm();
    await control('done').click();
    await dialog.waitFor({state:'hidden'});
    await at('#run-history-retry').waitFor();
    check('提交成功后读取失败只显示列表重试入口',writes.length === dropped+1 && await control('recover').isHidden() &&
      !(await savedBatches()).length && await at('.run-history-error').filter({hasText:'列表读取暂时不可用'}).isVisible());
  } finally {
    await page.unroute(listPath,failRead);
  }
  await Promise.all([
    page.waitForResponse(response => listPath.test(response.url()) && response.request().method() === 'GET' && response.ok()),
    at('#run-history-retry').click()
  ]);
  await ready();
  check('重试只读取最新列表，未重复提交已完成的改动',writes.length === dropped+1 && await at('#run-history-retry').isHidden() &&
    await page.evaluate(id => state.runs.find(r => r.run_id === id)?.favorite.favorited === false,latest) &&
    (await snapshot())[latest].favorite.revision === beforeDiscard[latest].favorite.revision+1);

  await control('toggle').click();
  await box(latest).click();
  await page.evaluate(async id => {
    const revision = state.runs.find(r => r.run_id === id).favorite.revision;
    await api('/api/tasks/'+id+'/favorite',{favorited:true,revision});
  },latest);
  await at('#run-history-refresh').click();
  await ready();
  await control('favorite').click();
  await statuses('conflict').waitFor();
  check('刷新已勾选任务后仍按原版本预览，不会覆盖其他客户端的更改',await box(latest).isChecked() &&
    await control('confirm').isHidden() && writes.length === dropped+1);
  await control('back').click();
  await dialog.waitFor({state:'hidden'});
  await box(latest).click();
  await box(latest).click();
  await preview('unfavorite');
  await page.evaluate(() => {
    window.savedBatchRemove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function(key) {
      if (key.startsWith('agent-run-batch:v1:')) throw new DOMException('Storage unavailable','SecurityError');
      return window.savedBatchRemove.call(this,key);
    };
  });
  await confirm();
  check('回执已确认但会话记录清理受阻时，仍显示成功和撤销入口',
    await control('error').isVisible() && await control('undo').isVisible() && (await savedBatches()).length === 1);
  await done();
  await page.evaluate(() => { Storage.prototype.removeItem = window.savedBatchRemove; });
  const confirmed = writes.length;
  await control('cleanup').click();
  check('重试清理不会重复提交或误报待核对',!await control('recover').count() &&
    !await control('cleanup').count() && writes.length === confirmed && !(await savedBatches()).length);
  await page.evaluate(() => {
    sessionStorage.setItem(runBatchKey(),JSON.stringify({action:'archive',items:[],request_id:'invalid'}));
    renderRunHistory();
  });
  await control('recover').click();
  check('损坏的记录只能清理或保留',await control('reset').isVisible() && !await control('retry').count() && !await control('review').count());
  await control('reset').click();
  await dialog.waitFor({state:'hidden'});
  check('清理损坏记录后可再次批量整理',await control('toggle').isVisible() && !(await savedBatches()).length && writes.length === confirmed);
}).catch(error => { console.error(error); process.exitCode = 1; });
