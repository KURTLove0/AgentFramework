'use strict';
const assert=require('node:assert/strict');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('message-history',async({page,at,editor,first,endpoint,append,edit,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs})=>{
    const original='核对以下批次的到货日期和交付条件。\n'+'检查供应清单，确认每批规格是否与计划相符。\n'.repeat(58)+'上海仓交付时间 10 月 1 日\n包装要求保持不变。';
    const version=n=>original.replace('10 月 1 日','10 月 '+(n+1)+' 日')+(n>=12?'\n由周宁跟进。':'');
    check('临时服务保留排队中的第二轮',await append(original)==='QUEUED');
    for(let n=1;n<=12;n++)assert.equal(await edit(n-1,version(n)),n);
    await refreshChat();
    const dialog=at('#message-history-dialog'),body=dialog.locator('.dialog-body'),open=at('[data-message-history="2"]');
    const reload=at('#message-history-refresh'),more=at('#message-history-more'),close=at('#message-history-close');
    const loaded=async()=>{await page.waitForFunction(()=>messageEditHistory&&!messageEditHistory.loading);await settle();};
    const show=async()=>{await open.click();await loaded();};
    const dismiss=async()=>{await close.click();await page.waitForFunction(()=>!messageEditHistory);await settle();};
    const draft='待确认下次发货的物流单号';
    await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
    const current=at('#message-history-current'),originalTab=at('#message-history-original'),versions=at('#message-history-versions');
    const tab=n=>at('#message-history-revision-'+n),after=at('#message-history-text-after-12'),before=at('#message-history-text-before-12');
    const position=at('#message-history-position'),count=at('#message-history-count'),heading=at('#message-history-context');
    const next=at('[data-history-move="1"]'),back=at('[data-history-move="-1"]');
    const copy=at('#message-history-copy-after-12'),notice=at('#message-history-alert'),feedback=at('#message-history-feedback');
    const restart=at('#message-history-restart'),readEdits=endpoint+'/2/edits',pattern='**'+readEdits+'*';
    const once=(json,status=200)=>page.route(pattern,route=>route.fulfill({json,status}),{times:1});
    const failed=(status=503)=>once({error:'无法读取历史记录。'},status);
    const visibleMarks=()=>dialog.locator('mark.active').evaluateAll(marks=>marks.length===2&&marks.every(mark=>{
      const field=mark.parentElement.getBoundingClientRect(),rect=mark.getClientRects()[0];
      return rect&&rect.top>=field.top-1&&rect.top<field.bottom-5;
    }));
    const layout=async(width,theme,scale,height=768)=>{
      await sizes(width,theme,scale,height);
      const metrics=await dialog.evaluate(d=>{
        const box=d.getBoundingClientRect(),body=d.querySelector('.dialog-body');
        const controls=[...d.querySelectorAll('.dialog-foot button,.message-history-field button,.message-history-jump button')].filter(c=>!c.hidden);
        const visible=controls.every(c=>{
          const rect=c.getBoundingClientRect();
          return rect.left>=box.left&&rect.right<=box.right&&rect.top>=box.top&&rect.bottom<=box.bottom;
        });
        const overflow=[d,body,...d.querySelectorAll('#message-history-panel,#message-history-versions,.message-history-field,.dialog-foot,.message-history-text')].some(el=>el.scrollWidth>el.clientWidth+1);
        return {inside:box.left>=0&&box.top>=0&&box.bottom<=innerHeight&&box.right<=innerWidth,visible,overflow,
          height:Math.min(...[...d.querySelectorAll('.message-history-text')].map(el=>el.clientHeight)),
          bodyScroll:body.scrollHeight-body.clientHeight};
      });
      geometry.push({width,height,theme,scale,...metrics});
      check([width,height,theme,scale].join(' ')+' 控件可见、正文可读，无横向溢出',metrics.visible&&metrics.inside&&!metrics.overflow&&metrics.height>=100&&metrics.bodyScroll<=1);
    };
    const requests=[];
    page.on('request',req=>{if(req.url().includes('/messages'))requests.push({url:req.url(),method:req.method()});});
    await sizes(1024,'light','100%');await show();await capture('initial');
    check('默认定位最新版本，显示已读数量和排队状态',await active()==='message-history-revision-12'&&await tab(12).getAttribute('aria-selected')==='true'&&(await heading.innerText()).includes('排队中')&&(await count.innerText()).includes('10 / 12'));
    check('直接展示改动处并保留完整的前后文字',await visibleMarks()&&await before.textContent()===version(11)&&await after.textContent()===version(12));
    check('逐字定位日期替换',await before.locator('mark.active').textContent()==='2'&&await after.locator('mark.active').textContent()==='3'&&(await position.innerText()).includes('1 / 2'));
    await next.click();
    check('第二处新增与前文分开，空侧可见且不插入额外字符',await visibleMarks()&&await before.locator('mark.active').textContent()===''&&await after.locator('mark.active').textContent()==='\n由周宁跟进。'&&(await position.innerText()).includes('新增'));
    await back.click();await layout(1024,'dark','200%');await capture('big');
    check('放大字号仍可直接看到选中的改动',await visibleMarks());
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%'])await layout(width,theme,scale);
    await layout(1024,'dark','200%',600);await capture('short');
    check('从宽屏连续缩至短窗口后仍定位同一处改动',await visibleMarks());
    await layout(1024,'light','100%');
    await tab(12).focus();await page.keyboard.press('ArrowDown');
    check('向下切换旧版，只有当前选项进入 Tab 顺序',await active()==='message-history-revision-11'&&await versions.locator('[tabindex="0"]').count()===1&&await at('#message-history-text-after-11').textContent()===version(11));
    await page.keyboard.press('End');
    check('End 到达最早已载入的版本，焦点跟随滚动',await active()==='message-history-revision-3'&&await versions.evaluate(e=>e.scrollTop>0));
    await page.keyboard.press('Home');
    check('Home 查看排队中的当前内容',await active()==='message-history-current'&&await at('#message-history-text-current').textContent()===version(12));
    await page.keyboard.press('ArrowDown');
    check('原始消息内容与换行完全一致',await active()==='message-history-original'&&await at('#message-history-text-original').textContent()===original);
    await page.keyboard.press('ArrowDown');await settle();
    const saveReading=async()=>after.evaluate(el=>{
      el.focus();el.scrollTop=185;
      const text=el.firstChild;document.getSelection().setBaseAndExtent(text,106,text,76);
      return el.scrollTop;
    });
    const restored=top=>after.evaluate((el,top)=>{
      const s=document.getSelection();
      return el.scrollTop===top&&s.anchorNode===el.firstChild&&s.anchorOffset===106&&s.focusNode===el.firstChild&&s.focusOffset===76;
    },top);
    const reading=await saveReading();
    check('手动选择正文后有可验证的独立阅读位置',reading>0&&await restored(reading));
    await refreshChat();check('对话重绘保留正文焦点、滚动和反向选区',await restored(reading)&&await active()==='message-history-text-after-12');
    await page.evaluate(()=>readMessageHistory());await loaded();
    check('同版本重读不重置正文阅读',await restored(reading)&&await active()==='message-history-text-after-12');
    await sizes(1024,'dark','200%');check('手动滚动后缩放不会跳回标记',await after.evaluate(el=>el.scrollTop<500));
    await sizes(1024,'light','100%');
    await page.evaluate(()=>{
      window.historyClipboard=[];
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{historyClipboard.push(text);}}});
    });
    await copy.click();
    check('复制取完整修改后原文，反馈始终可见',await page.evaluate(()=>historyClipboard[0])===version(12)&&(await feedback.innerText()).includes('已复制'));
    await page.evaluate(()=>navigator.clipboard.writeText=async()=>{throw Error('denied');});
    await copy.click();
    check('拒绝剪贴板时提供手动复制和重试',await copy.innerText()==='重试'&&(await feedback.innerText()).includes('手动'));
    await page.evaluate(()=>navigator.clipboard.writeText=async text=>{historyClipboard.push(text);});
    await copy.click();
    check('重试仅复制指定原文',await page.evaluate(()=>historyClipboard.length===2)&&await copy.innerText()==='已复制');
    check('浏览和复制没有写入请求',requests.every(r=>r.method==='GET'));
    await dismiss();
    check('关闭后回到原始消息入口，未发草稿仍在',await open.evaluate(e=>document.activeElement===e)&&await editor.inputValue()===draft);

    const queue=at('#chat-turn-2 [data-queue-edit]'),queueInput=at('#queue-edit-input'),unsaved='尚未保存的第十三次修改';
    await queue.click();await queueInput.fill(unsaved);await at('#queue-edit-dismiss').click();
    await page.waitForFunction(()=>!taskQueueEditor&&!!queueEditDraft());await settle();
    await show();
    check('未保存修改只显示提示且不带入历史', (await heading.innerText()).includes('未保存')&&!(await dialog.innerText()).includes(unsaved));
    await failed();await more.click();await loaded();await capture('retry');
    check('加载失败保留正文并聚焦重试，提供重新读取',await notice.isVisible()&&await restart.isVisible()&&await active()==='message-history-refresh'&&await after.textContent()===version(12)&&await more.isHidden());
    await reload.click();await loaded();
    check('重试加载更早页后聚焦第一条补充的版本',await active()==='message-history-revision-2'&&await tab(1).isVisible()&&await more.isHidden()&&(await count.innerText()).includes('12 / 12'));
    await tab(1).click();await reload.click();await loaded();
    check('同版本刷新保留已加载的更早页和已选版本',await more.isHidden()&&await tab(1).getAttribute('aria-selected')==='true');
    await dismiss();await queue.click();check('返回修改消息仍可继续编辑',await queueInput.inputValue()===unsaved);
    await at('#queue-edit-discard').click();await page.waitForFunction(()=>!taskQueueEditor&&!queueEditDraft());await settle();

    const hold=async()=>{
      let release,started;
      const pending=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>started=resolve);
      await page.route(pattern,async route=>{
        const response=await route.fetch();started();await pending;await route.fulfill({response});
      },{times:1});
      return {ready,release:async()=>{
        const end=page.waitForEvent('requestfinished',req=>req.url().includes(readEdits));
        release();await end;await settle();
      }};
    };
    await show();
    await tab(12).focus();await page.evaluate(()=>readMessageHistory());await loaded();
    check('重读后版本目录焦点和选中项保持一致',await active()==='message-history-revision-12'&&await tab(12).getAttribute('aria-selected')==='true');
    const slow=await hold();await more.click();await slow.ready;
    const running=requests.length;await more.press('Enter');await settle();
    check('重复请求不会叠加，加载状态可辨',requests.length===running&&await more.getAttribute('aria-busy')==='true');
    await tab(7).click();const read7=at('#message-history-text-after-7');await read7.focus();
    await slow.release();await loaded();
    check('等待期间切换版本后，补页不会抢回焦点',await active()==='message-history-text-after-7'&&await read7.textContent()===version(7)&&await tab(1).isVisible());
    const late=await hold();await reload.click();await late.ready;await dismiss();await show();await late.release();
    check('关闭前的迟到响应不覆盖重新打开的窗口',await tab(12).getAttribute('aria-selected')==='true'&&await more.isVisible()&&!await tab(1).count());
    const pageOne=await page.evaluate(path=>api(path),readEdits);
    const pageTwo=await page.evaluate(({path,cursor})=>api(path+'?cursor='+cursor),{path:readEdits,cursor:pageOne.next_cursor});
    await once({...pageTwo,changes:[{...pageTwo.changes[0],after:'无关内容'},pageTwo.changes[1]]});
    await more.click();await loaded();
    check('分页边界内容不连续时拒绝拼接，保留原内容',await restart.isVisible()&&await after.textContent()===version(12)&&!(await dialog.innerText()).includes('无关内容'));
    await restart.click();await loaded();
    check('重新读取恢复最新记录与可用分页',await notice.isHidden()&&await more.isVisible()&&await active()==='message-history-refresh');
    await failed();await more.click();await loaded();
    const restarting=await hold();await restart.click();await restarting.ready;await tab(8).click();await restarting.release();await loaded();
    check('重读期间更换版本时尊重后来选择',await active()==='message-history-revision-8'&&await tab(8).getAttribute('aria-selected')==='true');
    await tab(12).click();
    for(const [name,packet] of [['任务',{...pageOne,task_id:'other'}],['轮次',{...pageOne,turn:1}],['执行记录',{...pageOne,execution:{run_id:'unrelated',content:'未授权文字'}}],['顺序',{...pageOne,changes:pageOne.changes.slice(1)}]]){
      await once(packet);await reload.click();await loaded();
      check('拒绝无法核对的'+name,await notice.isVisible()&&await after.textContent()===version(12)&&!(await dialog.innerText()).includes('未授权文字'));
      await reload.click();await loaded();
    }
    for(const status of [401,403,404]){
      await failed(status);await reload.click();await loaded();
      check(status+' 时清除旧文本及复制入口',await notice.isVisible()&&!await versions.locator('button').count()&&!await dialog.locator('.message-history-text,[data-message-history-copy]').count()&&await feedback.isHidden());
      await reload.click();await loaded();check(status+' 后可重新获取',await notice.isHidden()&&await after.textContent()===version(12));
    }

    const added=version(13)+'\n交付前核对 <img src=x> 和 👩🏽‍💻。';
    await edit(12,added);await refreshChat();
    check('保存新修改后提示刷新，仍定位上次读取的内容',(await count.innerText()).includes('有新修改')&&await after.textContent()===version(12)&&!await tab(13).count());
    await more.click();await loaded();
    check('翻页仍沿用原查看范围，新增在刷新后读取',await tab(1).isVisible()&&!await tab(13).count()&&(await count.innerText()).includes('有新修改'));
    await reload.click();await loaded();
    check('刷新可见新修改且完整保留旧页',await tab(13).getAttribute('aria-selected')==='true'&&await tab(1).isVisible()&&!await more.isVisible());
    check('标记文本与表情按原文显示',!await dialog.locator('img').count()&&await at('#message-history-text-after-13').textContent()===added);
    await originalTab.click();check('多次更新后仍可查看原始消息',await at('#message-history-text-original').textContent()===original);

    const unicode=await page.evaluate(()=>{
      const compare=(a,b)=>messageEditRanges(a,b).ranges.map(c=>[a.slice(...c.before),b.slice(...c.after)]);
      return [compare('值👩🏽‍💻。','值👩🏻‍💻。'),compare('e\u0301','e'),compare('甲 乙','甲乙'),compare('甲\n乙','甲乙'),compare('相同','相同')];
    });
    check('按完整 emoji、组合字符、空格和换行比较，识别相同内容',JSON.stringify(unicode)===JSON.stringify([[['👩🏽‍💻','👩🏻‍💻']],[['e\u0301','e']],[[' ','']],[['\n','']],[]]));
    const longChange='🧭'.repeat(16000);
    await edit(13,longChange);await reload.click();await loaded();
    check('整段改写有明确提示并保留 16000 个字符全文',(await position.innerText()).includes('按整段标记')&&await at('#message-history-text-after-14').textContent()===longChange);
    await edit(14,added);await reload.click();await loaded();
    await dismiss();await refreshChat();
    check('实际编辑之后对话显示最新修改次数',(await open.innerText()).includes('15 次')&&await editor.inputValue()===draft);
    const queue3=at('#chat-turn-3 [data-queue-edit]'),open3=at('[data-message-history="3"]');
    await append('核对备注与签收日期');await refreshChat();await queue3.click();
    await queueInput.fill('核对签收日期');await at('#queue-edit-save').click();
    await page.waitForFunction(()=>!taskQueueEditor&&state.detail.conversation.turns[2]?.edit_revision===1);
    await open3.click();await loaded();
    check('通过编辑窗口保存后历史直接显示删除的文字',(await position.innerText()).includes('删除')&&await at('#message-history-text-before-1 mark.active').textContent()==='备注与'&&await at('#message-history-text-after-1').textContent()==='核对签收日期');
    await dismiss();await at('[data-chat-cancel-queue="3"]').click();
    await page.waitForFunction(()=>state.detail.conversation.turns[2]?.cancelled_queue);await open3.click();await loaded();
    check('取消排队的消息仍有历史，明确未执行', (await heading.innerText()).includes('未执行')&&await current.innerText()==='当前消息');
    await dismiss();

    await failed();await show();await capture('unavailable');
    check('首读失败时收起空目录，保留恢复说明',await body.isHidden()&&await at('#message-history-empty').isVisible()&&await dialog.evaluate(e=>e.clientHeight<400));
    check('首读失败时可直接重试，旧轮次不可见',await active()==='message-history-refresh'&&await notice.isVisible()&&!await versions.locator('button').count()&&!(await dialog.innerText()).includes('核对签收日期'));
    await reload.press('Enter');await loaded();
    check('首次重试后回到当前轮次',await tab(15).isVisible()&&await notice.isHidden());
    await once({error:'分页失败。'.repeat(32)},503);await more.click();await loaded();
    await sizes(1024,'dark','200%',600);await capture('short-error');
    check('长段改写全文可读，改动仍有标记',await at('#message-history-text-before-15 mark').evaluate(el=>el.classList.contains('history-passage')&&getComputedStyle(el).textDecorationLine==='none'));
    check('大字号长错误可滚动，重读和重试操作固定可见',await notice.evaluate(el=>el.scrollHeight>el.clientHeight)&&await restart.evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight)&&await reload.evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
    await restart.click();await loaded();
    await sizes(1024,'light','100%');
    await current.click();
    await page.evaluate(()=>{
      navigator.clipboard.writeText=text=>new Promise(resolve=>{window.lateCopy=()=>{historyClipboard.push(text);resolve();};});
    });
    const copyCurrent=at('#message-history-copy-current');
    await copyCurrent.click();await copyCurrent.press('Enter');await settle();
    check('复制在途时防止重复操作',await copyCurrent.getAttribute('aria-busy')==='true'&&await copyCurrent.getAttribute('aria-disabled')==='true');
    const final='请列出本周已确认的到货批次。';
    await edit(15,final);
    await fs.writeFile(gate,'ready');
    await waitForCompletedTurn(2);
    await refreshChat();
    check('已执行的新要求不会自动覆盖正在核对的内容',await at('#message-history-text-current').textContent()===added&&(await count.innerText()).includes('有新修改'));
    await reload.click();await loaded();await page.evaluate(()=>lateCopy());await settle();
    check('复制完成前版本变化时提示重新复制，旧回执不会确认新版',(await feedback.innerText()).includes('重新复制')&&await page.evaluate(()=>historyClipboard.length===3&&historyClipboard.at(-1))===added);
    await current.click();await capture('executed');
    check('执行后显示实际采用的消息及完成状态',await current.innerText()==='执行要求'&&await at('#message-history-text-current').textContent()===final&&(await heading.innerText()).includes('已完成'));
    await copyCurrent.click();await dismiss();await show();await page.evaluate(()=>lateCopy());await settle();
    check('旧窗口的复制结果不会进入新窗口',await feedback.isHidden()&&await tab(16).getAttribute('aria-selected')==='true');
    await page.keyboard.press('Escape');await page.waitForFunction(()=>!messageEditHistory);
    check('Esc 关闭后恢复消息入口和未发草稿',await open.evaluate(el=>document.activeElement===el)&&await editor.inputValue()===draft);
    await show();
    const leaving=await hold();await reload.click();await leaving.ready;
    await page.evaluate(()=>navigate('workbench'));await page.waitForFunction(()=>state.view==='workbench'&&!state.busy);
    await leaving.release();
    check('返回工作台后丢弃在途读取和旧内容',!await dialog.isVisible()&&await dialog.innerHTML()===''&&await page.evaluate(()=>!messageEditHistory));
}).catch(error=>{console.error(error);process.exitCode=1;});
