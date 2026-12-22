/* Compile saved replies across tasks using the local browser and real mock results. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyReplyCollection}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-collection',async({
  page,at,check,settle,sizes,geometry,capture,active,fs,workspace,first,second,other,turns,
  marked,omitted,title,archivedTitle,unique,message,skipped,question,source,path,endpoint,
  field,dialog,results,search,visibility,rows,read,submit,scope,open,close,writes,previews,downloads
})=>{
  const control=name=>at('#reply-collection-'+name);
  const start=control('start'),review=control('review'),selectPage=control('page'),exit=control('exit');
  const order=control('order'),sources=control('sources'),preview=control('preview'),text=control('text');
  const copy=control('copy'),download=control('download');
  const pick=id=>at('input[data-collect-run="'+id+'"]');
  const move=(id,direction)=>order.locator('[data-collected-run="'+id+'"] [data-collect-move="'+direction+'"]');
  const selected=()=>results.locator('input[data-collect-run]:checked').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectRun));
  const sequence=()=>order.locator('[data-collected-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectedRun));
  const focused=el=>el.evaluate(e=>e===document.activeElement);
  const back=async()=>{await page.keyboard.press('Escape');await settle();};
  const showOrder=async()=>{await review.press('Enter');await order.waitFor();await settle();};
  const prepare=async()=>{
    const [response]=await Promise.all([page.waitForResponse('**'+endpoint),preview.press('Enter')]);
    if(!response.ok())throw Error('Could not preview selected replies: '+await response.text());
    await text.waitFor();await settle();return await text.textContent();
  };
  const snapshot=()=>page.evaluate(async ids=>Promise.all(ids.map(async id=>{
    const detail=await api('/api/tasks/'+id);
    return {marks:detail.reply_marks,archive:detail.archive,name:detail.task_name,
      revision:detail.conversation.revision,versions:detail.conversation.turns.map(t=>t.checkpoint_version)};
  })),[first,other]);
  const byRun=new Map(turns.map(turn=>[turn.run_id,turn]));
  const expected=ids=>ids.map(id=>{
    const {number,run_id,checkpoint_version}=byRun.get(id);
    return {task_id:id===other?other:first,number,run_id,checkpoint_version,revision:1};
  });
  // Compare complete text from independently loaded replies. In this mock,
  // regular answers repeat their own question, but the knowledge reply does not.
  const documentText=(ids,withSources)=>ids.map((id,index)=>{
    const {reply}=byRun.get(id),parts=[reply.content||reply.answer];
    if(ids.length>1)parts.unshift('## 回复 '+(index+1));
    if(withSources&&reply.citations.length){
      parts.push('### 来源',...reply.citations.map(c=>c.asset_ref+' ['+c.evidence_ref+']\n\n'+c.quote));
    }
    if(reply.limitations.length)parts.push('### 限制与说明',...reply.limitations);
    return parts.join('\n\n');
  }).join('\n\n');
  const layout=async stage=>{
    for(const [width,height,theme,scale] of [
      [1440,900,'light','100%'],[1920,1080,'dark','100%'],[1024,650,'dark','200%'],[1280,768,'light','100%']
    ]){
      await sizes(width,theme,scale,height);
      const metrics=await dialog.evaluate(d=>{
        const rect=el=>el.getBoundingClientRect();
        const inside=el=>rect(el).left>=-1&&rect(el).right<=innerWidth+1&&rect(el).top>=-1&&rect(el).bottom<=innerHeight+1;
        const visible=[d,...d.querySelectorAll('button,.dialog-body,.dialog-foot,pre,li,label')]
          .filter(el=>el.getClientRects().length);
        const body=visible.find(el=>el.matches('.dialog-body'));
        const footer=visible.find(el=>el.matches('.dialog-foot'));
        const actions=visible.filter(el=>el.matches('button')&&!body?.contains(el));
        const sample=body?.querySelector('pre,.reply-library-excerpt');
        const type=parseFloat(getComputedStyle(sample).fontSize)/parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {inside:!!body&&!!footer&&!!actions.length&&[d,body,footer,...actions].every(inside),
          bodyHeight:body?.clientHeight,type,clear:body&&footer&&rect(body).bottom<=rect(footer).top+1,
          overflow:visible.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
      });
      geometry.push({stage,width,height,theme,scale,...metrics});
      if(width===1024||width===1440)await capture(stage+'-'+width);
      const valid=metrics.inside&&metrics.bodyHeight>=100&&metrics.type>=0.8&&metrics.clear&&!metrics.overflow.length;
      if(!valid)console.error(geometry.at(-1));
      check([stage,width,height,theme,scale].join(' ')+' 操作可见，正文未受底栏遮挡且无横向溢出',valid);
    }
  };

  const original=await snapshot();
  // Obtain a real next cursor without generating 26 tasks for each browser run.
  const match=url=>url.pathname===path;
  const narrow=route=>{
    const url=new URL(route.request().url());url.searchParams.set('limit','2');
    return route.continue({url:url.href});
  };
  await page.route(match,narrow);
  await open();await start.press('Enter');await settle();
  check('键盘进入整理时无预选、无取消标记操作，不预取完整回复',
    same(await rows(),marked.slice(0,2))&&!(await selected()).length&&await review.isDisabled()&&
    !await results.locator('[data-reply-remove]').count()&&!previews.length);
  await search.press('ArrowDown');
  check('搜索框按下方向键进入第一条已归档回复的复选框',await focused(pick(other))&&
    (await results.innerText()).includes('已归档'));
  await page.keyboard.press('Space');
  await read(()=>field('next').press('Enter'));
  check('翻页后仅首轮在第二页，未选的同一任务回复不会自动加入',
    same(await rows(),[first])&&!(await selected()).length&&await review.isEnabled());
  await selectPage.click();
  check('本页全选加入第二页回复',same(await selected(),[first]));
  await layout('选择');
  await selectPage.click();
  check('取消本页不清空其他页的选择',!(await selected()).length&&await review.isEnabled());
  await pick(first).press('Space');
  await read(()=>field('prev').click());
  check('回到上一页，跨页选择仍可见',same(await selected(),[other]));
  await page.unroute(match,narrow);
  await scope('active');await submit(unique);
  check('按未归档和正文查找同一任务的第二轮，命中高亮且不解释标签',
    same(await rows(),[second])&&await results.locator('mark').first().textContent()===unique&&
    !await dialog.locator('img').count());
  await pick(second).check();
  await submit(skipped);
  check('无结果时仍可核对已选清单，未标记轮次无法加入',!await pick(omitted).count()&&
    !(await rows()).length&&await review.isEnabled());
  await showOrder();
  check('合并清单保留跨页和跨筛选的勾选顺序，来源默认关闭',
    same(await sequence(),[other,first,second])&&await sources.isVisible()&&!await sources.isChecked()&&
    (await order.innerText()).includes(unique)&&!await order.locator('mark,img').count()&&!previews.length&&!downloads.length);
  await layout('排序');
  await move(first,'down').press('Enter');
  check('下移只交换相邻两条，焦点保留在被移动的回复中',same(await sequence(),[other,second,first])&&
    await page.evaluate(id=>document.activeElement.closest('[data-collected-run]')?.dataset.collectedRun===id,first));
  await move(second,'up').press('Enter');
  check('上移后不同任务的回复可交错排列',same(await sequence(),[second,other,first]));
  await move(first,'remove').click();
  check('从清单移除只改变此次选择，不取消个人标记',same(await sequence(),[second,other])&&!writes.length);
  const pair=[second,other],plain=await prepare();
  check('预览按清单顺序发送当前工作空间的标记版本和执行版本',same(previews,[{
    method:'POST',workspace,body:{items:expected(pair),sources:false}
  }]));
  check('跨任务的回复依次编号，正文与限制说明逐字一致，来源未附加',
    plain===documentText(pair,false)&&!plain.includes(source)&&plain.includes(message)&&
    !plain.includes(turns[0].reply.content)&&!await dialog.locator('img').count());
  check('预览不附加名称、原始问题、内部编号、执行过程或其他轮次',
    ![title,archivedTitle,question,skipped,omitted,...marked,'## 你 ·'].some(part=>plain.includes(part)));
  await control('edit').click();await sources.check();await control('back').click();
  check('继续挑选恢复筛选状态和原关键词',await search.inputValue()===skipped&&await visibility.inputValue()==='active');
  await submit(title);
  check('按任务名称找回其余轮次，已移除项不再勾选',same(await rows(),[second,first])&&same(await selected(),[second]));
  await selectPage.click();await showOrder();
  check('添加新回复后保留已调整的顺序，并重新征求来源选择',
    same(await sequence(),[second,other,first])&&!await sources.isChecked());
  await sources.check();
  const all=[second,other,first],markdown=await prepare();
  check('明确同意后按预览加入所选原文和引用，其他轮次内容与顺序不变',
    previews.length===2&&same(previews[1].body,{items:expected(all),sources:true})&&
    markdown===documentText(all,true)&&markdown.includes(source)&&!downloads.length);
  check('私有预览不会进入网址或浏览器存储',await page.evaluate(text=>
    !location.href.includes(encodeURIComponent(text))&&![localStorage,sessionStorage].some(s=>
      Object.values(s).some(value=>value.includes(text))),source));
  await layout('预览');
  await page.evaluate(()=>{
    window.collectionClipboard=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async value=>collectionClipboard.push(value)
    }});
  });
  await copy.press('Enter');await page.waitForFunction(()=>collectionClipboard.length===1);
  check('复制的全文与预览完全一致',await page.evaluate(()=>collectionClipboard[0])===markdown);
  const [file]=await Promise.all([page.waitForEvent('download'),download.click()]);
  check('Markdown 下载保留 UTF-8 字节，文件名不含隐私信息',
    same(downloads,['marked-replies.md'])&&(await fs.readFile(await file.path())).equals(Buffer.from(markdown,'utf8')));
  check('复制与下载使用同一份预览，不重复请求或改变任务、标记与归档',
    previews.length===2&&!writes.length&&same(await snapshot(),original));

  await back();check('Esc 从预览返回调整，原顺序保留',await order.isVisible()&&same(await sequence(),all));
  await back();check('再次 Esc 返回挑选，保留当前筛选下的勾选',await review.isVisible()&&same(await selected(),[second,first]));
  await back();check('退出整理回到原标记列表，恢复整理入口焦点',
    await focused(start)&&same(await rows(),[second,first])&&await search.inputValue()===title);
  await start.click();
  check('重新整理从空选择开始',!(await selected()).length&&await review.isDisabled());
  await selectPage.click();await exit.click();await start.click();
  check('主动退出同样清空选择，不删除标记',!(await selected()).length&&!writes.length);
  await pick(second).check();await showOrder();
  check('只选无引用回复时隐藏来源选项',await sources.isHidden());
  const single=await prepare();
  check('单条只含原文和限制说明，无多余标题',single===documentText([second],false)&&!previews.at(-1).body.sources);
  await close();
  check('关闭窗口清空预览和列表，焦点回到原入口',
    !await dialog.textContent()&&await active()==='run-reply-library');
  await open();await start.click();
  check('重开窗口恢复完整标记，不继承上次选择、来源或预览',same(await rows(),marked)&&
    !(await selected()).length&&await text.isHidden()&&await review.isDisabled()&&!writes.length);
  await close();

  // Exercise the 50-item picker limit with three synthetic list pages. Never
  // send their fabricated IDs to the service or replace a real saved mark.
  const beforeLimit=previews.length;
  const items=Array.from({length:51},(_,i)=>({
    task_id:'sample-'+i,run_id:'sample-'+i,number:1,revision:1,checkpoint_version:4,
    has_sources:false,archived:false,marked_at:null,title:'批次 '+(i+1),before:'模拟分页记录',match:'',after:''
  }));
  const pages=route=>{
    const offset=Number(new URL(route.request().url()).searchParams.get('cursor'));
    const end=offset+(offset===25?24:25);
    return route.fulfill({json:{items:items.slice(offset,end),next_cursor:end<items.length?String(end):null}});
  };
  await page.route(match,pages);
  await open();await start.click();await selectPage.click();
  await read(()=>field('next').click());await selectPage.click();
  await read(()=>field('next').click());await selectPage.click();
  check('模拟分页已选 49 条，全选最后两条时提示超限，不部分加入',
    same(await rows(),['sample-49','sample-50'])&&!(await selected()).length&&
    (await control('warning').innerText()).includes('50')&&await control('warning').isVisible());
  await pick('sample-49').press('Space');await pick('sample-50').press('Space');
  check('模拟分页已选 50 条，单选超限时说明上限并回退勾选',
    !await pick('sample-50').isChecked()&&(await control('warning').innerText()).includes('50'));
  await selectPage.click();await showOrder();
  check('本页全选超限时保留前 50 条顺序，未提前提交',
    same(await sequence(),items.slice(0,50).map(x=>x.run_id))&&previews.length===beforeLimit);
  await move('sample-49','remove').click();await control('back').click();
  await pick('sample-50').check();await showOrder();
  check('移出一条后可继续追加，顺序和条数正确',
    same(await sequence(),[...items.slice(0,49).map(x=>x.run_id),'sample-50'])&&!writes.length&&previews.length===beforeLimit);
  await close();await page.unroute(match,pages);
}).catch(error=>{console.error(error);process.exitCode=1;});
