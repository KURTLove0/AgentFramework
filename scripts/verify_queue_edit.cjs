'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('queue-edit',async({page,at,editor,first,endpoint,append,edit,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs})=>{
    const original='核对本周各批次到货日期。\n'+'请检查每一批的采购清单、包装规格和交付条件。\n'.repeat(45)+'上海仓：10 月 1 日。\n负责人：周宁。';
    const local=original.replace('1 日','5 日'),remote=original.replace('1 日','3 日');
    const draft='下一条待发送的消息';
    const input=at('#queue-edit-input'),dialog=at('#queue-edit-dialog'),entry=at('#chat-turn-2 [data-queue-edit]');
    const review=at('#queue-edit-review'),keep=at('#queue-edit-keep'),current=at('#queue-edit-current');
    const submit=at('#queue-edit-save'),close=at('#queue-edit-dismiss'),discard=at('#queue-edit-discard');
    const idle=async()=>{await page.waitForFunction(()=>taskQueueEditor&&!taskQueueEditor.pending);await settle();};
    const closed=async()=>{await page.waitForFunction(()=>!taskQueueEditor);await settle();};
    check('队列中有一条待修改消息',await append(original)==='QUEUED');
    await refreshChat();await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
    await sizes(1024,'light','100%');
    const localField=at('#queue-edit-local'),adopt=at('#queue-edit-adopt'),retry=at('#queue-edit-retry');
    const notice=at('.queue-edit-notice'),copy=at('#queue-edit-copy'),feedback=at('#queue-edit-feedback');
    const originalRequest=at('[data-queue-preview="submitted"]'),laterText=at('[data-queue-preview="current"]');
    const queueKey=()=>page.evaluate(()=>queueEditKey()),saved=()=>page.evaluate(()=>queueEditDraft());
    const writes=[],reads=[],pattern='**'+endpoint+'/2/edit*';
    page.on('request',req=>{
      if(new URL(req.url()).pathname!==endpoint+'/2/edit')return;
      if(req.method()==='POST')writes.push(req.postDataJSON());else reads.push(req.url());
    });
    const layout=async(width,theme,scale,height=768)=>{
      await sizes(width,theme,scale,height);
      const m=await dialog.evaluate(d=>{
        const editing=!d.querySelector('#queue-edit-writing').hidden;
        const area=d.querySelector('.dialog-body'),box=d.getBoundingClientRect();
        const fields=[...d.querySelectorAll(editing?'textarea':'.message-history-text')];
        const controls=[...d.querySelectorAll('button')].filter(el=>el.getClientRects().length);
        const visible=el=>{
          const b=el.getBoundingClientRect();
          return b.left>=box.left&&b.right<=box.right&&b.top>=box.top&&b.bottom<=box.bottom;
        };
        return {editing,inside:box.left>=0&&box.top>=0&&box.right<=innerWidth&&box.bottom<=innerHeight,
          controls:controls.every(visible),bodyScroll:area.scrollHeight-area.clientHeight,
          minHeight:Math.min(...fields.map(e=>e.clientHeight)),font:parseFloat(getComputedStyle(fields[0]).fontSize),
          overflow:[area,d,...fields].some(e=>e.scrollWidth>e.clientWidth+2),
          marks:editing||fields.every(field=>{
            const mark=field.querySelector('mark.active');
            if(!mark)return false;
            const rect=mark.getClientRects()[0],bounds=field.getBoundingClientRect();
            return rect.top>=bounds.top-1&&rect.top<bounds.bottom-5;
          })};
      });
      geometry.push({width,height,theme,scale,...m});
      check([width,height,theme,scale,m.editing?'编辑':'核对'].join(' ')+' 正文及操作可见，字号随页面放大，差异定位准确',m.inside&&m.controls&&m.bodyScroll<=1&&m.minHeight>=110&&m.font>=(scale==='200%'?28:14)&&!m.overflow&&m.marks);
    };
    const matrix=async()=>{
      for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%'])await layout(width,theme,scale);
      await layout(1024,'dark','200%',600);
    };
    await entry.click();await idle();await capture('initial');
    check('打开时聚焦原文，没有改动时不允许提交',await active()==='queue-edit-input'&&await input.inputValue()===original&&await submit.isDisabled()&&!await saved());
    await matrix();await capture('writing-large');await sizes(1024,'light','100%');
    await close.click();await closed();
    check('仅打开和关闭不产生副本或未保存提示',!await saved()&&!await notice.count()&&await entry.evaluate(el=>document.activeElement===el));
    await entry.click();await input.fill(local);
    check('实际输入后仅保存本标签页副本', (await saved()).content===local&&!writes.length&&!reads.length);
    await input.fill(original);await settle();
    check('撤销到原文后移除临时副本，避免多余版本',!await saved()&&await submit.isDisabled()&&await discard.isHidden());
    await input.fill('  ');await submit.click();
    check('空白输入定位校验提示，不发请求',await active()==='queue-edit-input'&&await input.getAttribute('aria-invalid')==='true'&&!writes.length);
    await input.fill('字'.repeat(16001));await submit.click();
    check('超出限制时给出精确字数并保持输入',await input.evaluate(e=>e.value.length===16001)&&(await at('#queue-edit-input-error').innerText()).includes('减少 1 字')&&!writes.length);
    await input.fill(local);await page.keyboard.press('Escape');await closed();
    check('Esc 关闭后立即提供继续修改入口',await notice.isVisible()&&await editor.inputValue()===draft);
    await notice.locator('button').click();await idle();
    check('重新打开恢复本页修改，保留后续草稿',await input.inputValue()===local&&await editor.inputValue()===draft&&await submit.isEnabled());
    const select=()=>input.evaluate(el=>{el.focus();el.setSelectionRange(150,200,'backward');el.scrollTop=160;return el.scrollTop;});
    const retained=top=>input.evaluate((el,top)=>el.selectionStart===150&&el.selectionEnd===200&&el.selectionDirection==='backward'&&Math.abs(el.scrollTop-top)<2,top);
    const top=await select();
    await edit(0,remote);await refreshChat();await review.waitFor();await settle();await capture('conflict');
    check('并发修改保留输入、选区与焦点并阻止直接覆盖',await retained(top)&&await active()==='queue-edit-input'&&await submit.isHidden()&&await input.inputValue()===local);
    await review.click();await idle();await capture('compare');
    check('已保存的文字保留原样，差异标记不显示删除线',await current.locator('mark.active').evaluate(el=>getComputedStyle(el).textDecorationLine==='none'));
    check('只读核对两个完整版本，聚焦冲突内容',reads.length===1&&writes.length===1&&await current.textContent()===remote&&await localField.textContent()===local&&await current.locator('mark.active').textContent()==='3'&&await localField.locator('mark.active').textContent()==='5');
    await matrix();await capture('large');
    await sizes(1024,'light','100%');
    await keep.click();await idle();
    check('继续修改恢复原输入选区且不自动提交',await active()==='queue-edit-input'&&await retained(top)&&await input.inputValue()===local&&writes.length===1&&await submit.isEnabled());
    await submit.click();await closed();
    check('保存使用核对后的版本并保留后续草稿',writes.length===2&&writes[1].revision===1&&writes[1].content===local&&!await saved()&&await editor.inputValue()===draft&&!await notice.count());
    check('保存后消息位置未变，内容更新，可查看记录',await at('#chat-turn-2 .task-user-content').textContent()===local&&await at('[data-message-history="2"]').isVisible());
    const pathFor=endpoint+'/2/edit';
    const pauseRequest=async(method='POST')=>{
      let release,started;
      const wait=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>started=resolve);
      await page.route(pattern,async route=>{
        if(route.request().method()!==method)throw Error('Unexpected edit method');
        const response=await route.fetch();started();await wait;
        await route.fulfill({response});
      },{times:1});
      return {ready,release:async()=>{
        const finished=page.waitForEvent('requestfinished',r=>r.url().includes(pathFor));
        release();await finished;await settle();
      }};
    };
    const reload=async()=>{
      await page.reload();await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,first);await settle();
    };
    const missOnce=delivered=>page.route(pattern,async route=>{
      if(delivered)await route.fetch();
      await route.abort('failed');
    },{times:1});
    const recovered=async()=>{await notice.locator('button').click();await idle();};
    const inspect=async()=>{await review.click();await idle();};
    const submitted='重新核对交付清单，提交时间改为 11 月 1 日。';
    const later='另加备注，提交时间改为 11 月 2 日。';
    await entry.click();await input.fill(submitted);
    await missOnce(false);await submit.click();await idle();
    check('回执丢失时禁止直接保存或清除原提交',await review.isVisible()&&await discard.isHidden()&&await submit.isHidden()&&writes.length===3);
    await input.fill(later);await close.click();await closed();await reload();
    await recovered();
    check('刷新后保留原提交和后来编辑，优先聚焦核对',await active()==='queue-edit-review'&&await input.inputValue()===later&&(await saved()).payload.content===submitted&&writes.length===3);
    await inspect();
    check('只读核对带上原请求编号，不自动重试',reads.length===2&&new URL(reads.at(-1)).searchParams.get('request_id')===writes[2].request_id&&writes.length===3&&await localField.textContent()===later);
    check('未送达时可选择查看重试原文',await retry.innerText()==='查看重试内容'&&await adopt.isHidden()&&await keep.isHidden());
    await retry.click();await settle();
    check('重试前准确展示原提交内容，两份输入可分别查看',await localField.textContent()===submitted&&await current.textContent()===local&&writes.length===3&&await retry.innerText()==='重试原修改');
    await laterText.click();check('切回本页输入不丢新文字',await localField.textContent()===later&&await retry.innerText()==='查看重试内容');
    await originalRequest.click();await sizes(1024,'dark','200%',600);await capture('retry');
    await sizes(1024,'light','100%');
    await retry.click();await idle();
    check('手动重试只发原内容和编号，保留后续输入',writes.length===4&&JSON.stringify(writes[2])===JSON.stringify(writes[3])&&await input.inputValue()===later&&await submit.isEnabled()&&await retry.isHidden());
    check('原提交已写入但后续内容尚未保存',await at('#chat-turn-2 .task-user-content').textContent()===submitted&&!(await saved()).payload);
    await missOnce(true);await submit.click();await idle();
    check('已送达但丢失回执时仍先核对',await review.isVisible()&&writes.length===5&&writes[4].content===later);
    await inspect();await capture('receipt');
    check('已核对且内容相同时突出完成操作',await adopt.evaluate(el=>el.classList.contains('primary'))&&await feedback.evaluate(el=>el.classList.contains('confirmed')));
    check('核对成功不自动重发，明确显示内容相同和完成入口',await localField.textContent()===later&&await current.textContent()===later&&await at('#queue-edit-position').innerText()==='内容相同'&&await retry.isHidden()&&await keep.isHidden()&&await adopt.innerText()==='完成核对'&&writes.length===5);
    await adopt.click();await closed();
    check('完成核对后清理本页副本，下一条消息仍在',!await saved()&&await editor.inputValue()===draft);

    const slow=await pauseRequest();
    await entry.click();await input.fill('这是第一次发送的内容');await submit.click();await slow.ready;
    await submit.press('Enter');await page.evaluate(()=>document.getElementById('queue-edit-form').requestSubmit());await settle();
    check('保存中重复点击或提交只发一次请求',writes.length===6&&await submit.getAttribute('aria-busy')==='true'&&await input.isEditable());
    const follow='后续输入文档\n'.repeat(92)+'长尾备注';
    await input.fill(follow);const pendingTop=await select();
    await slow.release();await idle();
    check('等待时继续输入，回执返回后保留文字、选区和读取位置',await retained(pendingTop)&&await input.inputValue()===follow&&await active()==='queue-edit-input'&&await submit.isEnabled()&&(await feedback.innerText()).includes('后续输入'));
    await discard.click();await closed();
    check('放弃后续输入不会撤销已保存消息',await at('#chat-turn-2 .task-user-content').textContent()==='这是第一次发送的内容'&&!await saved());

    await entry.click();await input.fill('本页再改一次');
    await edit(5,'由另一标签页修改');await refreshChat();await inspect();
    check('再次冲突仍可选择保留输入',await keep.isVisible()&&await current.textContent()==='由另一标签页修改');
    await edit(6,'核对后再次更新');await refreshChat();
    check('核对期间出现新修改时使旧决定失效',await keep.isHidden()&&await adopt.isHidden()&&await input.inputValue()==='本页再改一次'&&await review.isVisible());
    await inspect();await adopt.click();await closed();
    check('使用当前消息清除本页输入，不覆盖服务器新版',writes.length===8&&!await saved()&&await at('#chat-turn-2 .task-user-content').textContent()==='核对后再次更新');
    const storage=at('#queue-edit-storage'),copyResult=at('#queue-edit-copy-feedback');
    await page.evaluate(()=>{
      window.queueCopies=[];
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>window.queueCopies.push(t)}});
      window.originalSet=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){
        if(k.startsWith('task-queue-edit:'))throw Error('no space');
        return window.originalSet.call(this,k,v);
      };
    });
    await entry.click();await input.fill(local);await storage.waitFor();
    check('存储失败提示离开前复制，不影响编辑或提交',await input.inputValue()===local&&await submit.isEnabled()&&(await storage.innerText()).includes('复制'));
    await close.click();await closed();
    check('关闭后说明修改仅保留在当前页面',(await notice.innerText()).includes('当前页面'));
    await recovered();
    check('同一页面可恢复临时输入并保留存储警告',await input.inputValue()===local&&await storage.isVisible());
    await page.evaluate(()=>{
      Storage.prototype.setItem=window.originalSet;
      window.writeOriginal=navigator.clipboard.writeText;
      navigator.clipboard.writeText=async()=>{throw Error('blocked');};
    });
    await copy.click();await settle();
    check('复制失败说明手动复制路径并允许重试',(await copyResult.innerText()).includes('选择并复制')&&await copy.innerText()==='重试复制');
    await page.evaluate(()=>{navigator.clipboard.writeText=async t=>new Promise(resolve=>window.completeCopy=()=>resolve(window.writeOriginal(t)));});
    await copy.click();await input.fill('复制时仍能输入');
    await page.evaluate(()=>window.completeCopy());await settle();
    check('复制期间有新输入时不误报成功',(await copyResult.innerText()).includes('重新复制')&&await page.evaluate(()=>window.queueCopies[0])===local&&await storage.isHidden());
    await page.evaluate(()=>{navigator.clipboard.writeText=window.writeOriginal;});
    await copy.click();await settle();
    check('重试只复制当前输入',await page.evaluate(()=>window.queueCopies.at(-1))===await input.inputValue()&&(await copyResult.innerText()).includes('已复制'));
    await page.evaluate(()=>{
      window.originalRemove=Storage.prototype.removeItem;
      Storage.prototype.removeItem=function(k){
        if(k.startsWith('task-queue-edit:'))throw Error('cannot remove');
        return window.originalRemove.call(this,k);
      };
    });
    await submit.click();await idle();await capture('cleanup');
    check('消息已保存但清理失败时禁止再次提交',await submit.isHidden()&&await retry.isHidden()&&await discard.innerText()==='重试清理并关闭'&&writes.length===9&&await storage.isVisible());
    await close.click();await closed();await recovered();
    check('重新打开后只需清理残留副本',await active()==='queue-edit-discard'&&await submit.isHidden()&&(await feedback.innerText()).includes('已保存'));
    await page.evaluate(()=>{Storage.prototype.removeItem=window.originalRemove;});
    await discard.click();await closed();
    check('清理只移除本地记录且不重发',!await saved()&&writes.length===9&&await editor.inputValue()===draft);

    const putRaw=async raw=>page.evaluate(({key,raw})=>sessionStorage.setItem(key,raw),{key:await queueKey(),raw});
    const getRaw=async()=>page.evaluate(()=>sessionStorage.getItem(queueEditKey()));
    const raw='\n<img alt="原样">\n'+'🧭'.repeat(32000)+'末尾  ';
    await putRaw(raw);await reload();
    await page.evaluate(()=>{
      window.queueCopies=[];
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>window.queueCopies.push(t)}});
    });
    await recovered();
    check('损坏副本只允许查看或导出，不显示保存入口',await active()==='queue-recovery-summary'&&!await submit.count()&&!await review.count());
    await at('#queue-recovery-summary').click();
    check('只读预览保留首行空白和完整表情，不渲染 HTML',!await input.isEditable()&&await input.inputValue()===Array.from(raw).slice(0,32000).join('')&&!await dialog.locator('img').count());
    await copy.click();await settle();
    check('原始副本复制包含预览之外的全文',await page.evaluate(()=>window.queueCopies.at(-1))===raw);
    const event=page.waitForEvent('download');await at('#queue-recovery-download').click();const download=await event;
    check('下载逐字保留完整副本和空格',await fs.readFile(await download.path(),'utf8')===raw);
    const remove=at('#queue-recovery-discard'),confirm=at('#queue-recovery-confirm'),cancel=at('#queue-recovery-cancel');
    await sizes(1024,'dark','200%',600);const rawTop=await select();
    await remove.click();await settle();await capture('invalid');
    check('移除提示完整可读且不被底栏遮挡',await at('#queue-recovery-confirmation').evaluate(el=>el.scrollHeight<=el.clientHeight&&el.getBoundingClientRect().bottom<=document.querySelector('#queue-edit-dialog .dialog-foot').getBoundingClientRect().top+1));
    check('放大时移除需要确认，默认聚焦保留，原文选区仍在',await active()==='queue-recovery-cancel'&&await retained(rawTop)&&await confirm.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight)&&await getRaw()===raw);
    await cancel.click();await settle();
    check('取消后回到移除入口且副本未变',await active()==='queue-recovery-discard'&&await getRaw()===raw);
    const mismatch=JSON.stringify({v:1,turn:2,revision:7,content:'本地内容',payload:{request_id:'unknown',content:'旧内容',revision:2}});
    await remove.click();await putRaw(mismatch);await confirm.click();await settle();
    check('二次确认时若副本变更则停止清理',await storage.isVisible()&&await getRaw()===mismatch);
    await at('#queue-recovery-read').click();await settle();
    check('新副本版本不匹配时保留原文，需要重新确认',await input.inputValue()===mismatch&&await confirm.isHidden()&&await remove.isVisible()&&!await submit.count());
    await remove.click();await confirm.click();await closed();
    check('确认移除仅影响当前标签页，不发请求或清除下一条草稿',await getRaw()===null&&!await saved()&&writes.length===9&&await editor.inputValue()===draft);
    await sizes(1024,'light','100%');
    const tamper=()=>page.route(pattern,async route=>{
      const packet=await (await route.fetch()).json();
      packet.receipt.turn=33;
      await route.fulfill({json:packet});
    },{times:1});
    await entry.click();await input.fill(local);await tamper();await submit.click();await idle();
    check('返回其他轮次的回执时拒绝结束编辑',await input.inputValue()===local&&await review.isVisible()&&await retry.isHidden()&&await submit.isHidden()&&writes.length===10);
    await tamper();await inspect();
    check('核对回执也校验轮次，异常时不允许采用或重试原提交',await current.isHidden()&&await adopt.isHidden()&&await retry.isHidden()&&(await feedback.innerText()).includes('未完成'));
    await page.route(pattern,route=>route.fulfill({status:503,json:{error:'暂时无法核对，请重试。'}}),{times:1});
    await inspect();
    check('核对服务暂不可用时保留本页输入，可直接重读',await active()==='queue-edit-review'&&await input.inputValue()===local&&await review.isEnabled()&&writes.length===10);
    await inspect();
    check('读取成功时聚焦当前消息，原修改可直接确认',await active()==='queue-edit-current'&&await current.textContent()===local&&await adopt.innerText()==='完成核对'&&writes.length===10);
    await adopt.click();await closed();

    const late=await pauseRequest();
    await entry.click();await input.fill('消息已保存后才收到回执');await submit.click();await late.ready;
    await input.fill('关闭前的后续输入');await close.click();await closed();await recovered();
    await late.release();
    check('关闭后重开的窗口不被旧的保存结果替换',await input.inputValue()==='关闭前的后续输入'&&await review.isVisible()&&writes.length===11);
    await inspect();
    check('只核对旧提交，后续输入仍可保留',await keep.isVisible()&&await localField.textContent()==='关闭前的后续输入'&&await current.textContent()==='消息已保存后才收到回执'&&writes.length===11);
    const leaving=await pauseRequest('GET');
    await review.click();await leaving.ready;
    await page.evaluate(()=>navigate('workbench'));await page.waitForFunction(()=>state.view==='workbench'&&!state.busy);
    await leaving.release();
    check('离开任务后旧核对结果不会打开窗口或泄漏内容',await dialog.isHidden()&&await dialog.innerHTML()===''&&await page.evaluate(()=>!taskQueueEditor));
    await page.goBack();await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,first);await recovered();
    check('回到对话仍能找回关闭前的输入',await input.inputValue()==='关闭前的后续输入'&&await review.isVisible());
    await inspect();await adopt.click();await closed();

    await append('请确认入库记录。');await refreshChat();
    await at('#chat-turn-3 [data-queue-edit]').click();await input.fill('请确认收货与入库记录。');await close.click();await closed();
    await at('[data-chat-cancel-queue="3"]').click();await page.waitForFunction(()=>state.detail.conversation.turns[2].cancelled_queue);
    await recovered();await inspect();await capture('cancelled');
    const label=at('#queue-edit-current-label');
    check('取消排队后明确说明未执行，禁止覆盖', (await label.innerText()).includes('已取消排队')&&(await feedback.innerText()).includes('已取消排队')&&await keep.isHidden()&&await submit.isHidden()&&await retry.isHidden()&&await adopt.innerText()==='结束编辑');
    await copy.click();await settle();
    check('取消排队后仍可复制本地原文',await page.evaluate(()=>window.queueCopies.at(-1))==='请确认收货与入库记录。');
    await adopt.click();await closed();

    const final='实际执行使用的要求',unsubmitted='稍后补充的记录';
    const revision=await page.evaluate(()=>state.detail.conversation.turns[1].edit_revision);
    await entry.click();await input.fill(unsubmitted);
    // The recovery worker can start a queued turn as soon as the gate opens.
    // Persist the competing edit first, then let that exact revision execute.
    await edit(revision,final);
    await fs.writeFile(gate,'ready');
    await waitForCompletedTurn(2);
    await refreshChat();await review.waitFor();await inspect();await capture('executed');
    check('完成状态标注实际执行的要求，核对时可逐处跳转',(await label.innerText()).includes('执行要求')&&(await feedback.innerText()).includes('执行完毕')&&await at('[data-queue-move="1"]').isVisible());
    await at('[data-queue-move="1"]').press('Enter');await settle();
    check('跳转后两侧同步突出下一处，全文及操作保持不变',await current.locator('mark.active').getAttribute('data-change')==='1'&&await localField.locator('mark.active').getAttribute('data-change')==='1'&&await current.textContent()===final&&await localField.textContent()===unsubmitted&&writes.length===12);
    await sizes(1024,'dark','200%',600);await capture('executed-large');
    check('已执行要求在短窗口下仍可比较并复制',await current.evaluate(e=>e.clientHeight>=110)&&await copy.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    await sizes(1024,'light','100%');
    check('消息在编辑期间开始执行后仅能核对和复制，不允许覆盖',await current.textContent()===final&&await localField.textContent()===unsubmitted&&(await label.innerText()).includes('已完成')&&await keep.isHidden()&&await retry.isHidden()&&await submit.isHidden()&&writes.length===12);
    await copy.click();await settle();await adopt.click();await closed();
    check('结束编辑只清理本页输入，执行要求和下一条草稿保留',await page.evaluate(()=>window.queueCopies.at(-1))===unsubmitted&&!await saved()&&await at('#chat-turn-2 .task-user-content').textContent()===final&&await editor.inputValue()===draft&&writes.length===12);
}).catch(error=>{console.error(error);process.exitCode=1;});
