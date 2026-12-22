/* Ordered, personal reply lists in a disposable workspace with real mock replies. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyReplyCollection}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-lists',async({
  page,at,check,settle,sizes,geometry,capture,active,workspace,first,second,other,turns,marked,
  title,archivedTitle,unique,source,endpoint,dialog,results,rows,open,close,writes,previews,downloads
})=>{
  const field=key=>at('#reply-list-'+key),lists=key=>at('#reply-lists-'+key),collect=key=>at('#reply-collection-'+key);
  const search=lists('search'),name=field('title'),order=collect('order'),sources=collect('sources');
  const row=id=>at('[data-reply-list-id="'+id+'"]');
  const pick=id=>at('[data-collect-run="'+id+'"]');
  const move=(id,key)=>order.locator('[data-collected-run="'+id+'"] [data-collect-move="'+key+'"]');
  const sequence=()=>order.locator('[data-collected-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectedRun));
  const checked=()=>results.locator('input[data-collect-run]:checked').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectRun));
  const visibleIds=()=>dialog.locator('[data-reply-list-id]:visible').evaluateAll(nodes=>nodes.map(el=>el.dataset.replyListId));
  const focused=locator=>locator.evaluate(el=>document.activeElement===el);
  const escape=async()=>{await page.keyboard.press('Escape');await settle();};
  const path='/api/reply-lists',requests=[],changes=[];
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname!==path&&!url.pathname.startsWith(path+'/'))return;
    requests.push({method:request.method(),workspace:request.headers()['x-agent-workspace'],
      token:!!request.headers()['x-agent-token'],query:url.search});
    if(request.method()==='POST')changes.push(request.postDataJSON());
  });
  const request=async(method,url,action)=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.request().method()===method&&new URL(r.url()).pathname===url),action()
    ]);
    if(!response.ok())throw Error(method+' '+url+' returned '+response.status()+' '+await response.text());
    const payload=await response.json();
    await settle();
    return payload;
  };
  const catalog=async()=>{
    const packet=await request('GET',path,()=>lists('open').press('Enter'));
    await search.waitFor();
    return packet.items;
  };
  const detail=async id=>{
    const packet=await request('GET',path+'/'+id,()=>row(id).press('Enter'));
    await field('detail').waitFor();await field('use').waitFor();
    return packet.item;
  };
  const edit=async()=>{
    await field('save').press('Enter');await name.waitFor();await settle();
  };
  const save=async(action=()=>name.press('Enter'))=>{
    const {item}=await request('POST',path,action);
    await order.waitFor();await settle();
    return item;
  };
  const expected=ids=>ids.map(id=>{
    const {number,run_id,checkpoint_version}=turns.find(turn=>turn.run_id===id);
    return {task_id:id===other?other:first,number,run_id,checkpoint_version,revision:1};
  });
  const references=item=>item.items.map(({task_id,run_id,number,revision,checkpoint_version})=>
    ({task_id,run_id,number,revision,checkpoint_version}));
  const originalTasks=()=>page.evaluate(async ids=>Promise.all(ids.map(async id=>{
    const detail=await api('/api/tasks/'+id);
    return {marks:detail.reply_marks,archive:detail.archive,name:detail.task_name,
      revision:detail.conversation.revision,versions:detail.conversation.turns.map(t=>t.checkpoint_version)};
  })),[first,other]);
  const layout=async stage=>{
    for(const [width,height,theme,scale] of [
      [1440,900,'light','100%'],[1920,1080,'dark','100%'],[1024,600,'dark','200%'],[1280,768,'light','150%']
    ]){
      await sizes(width,theme,scale,height);
      const metrics=await dialog.evaluate(d=>{
        const shown=el=>el.getClientRects().length>0;
        const inside=el=>{
          const b=el.getBoundingClientRect();
          return b.width>0&&b.height>0&&b.left>=-1&&b.right<=innerWidth+1&&b.top>=-1&&b.bottom<=innerHeight+1;
        };
        const visible=[d,...d.querySelectorAll('.dialog-head,.dialog-body,.dialog-foot,button,input,li')].filter(shown);
        const body=visible.find(el=>el.matches('.dialog-body')),foot=visible.find(el=>el.matches('.dialog-foot'));
        const fixed=visible.filter(el=>!body?.contains(el));
        const buttons=visible.filter(el=>el.matches('button')&&el.innerText.trim());
        const root=parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {inside:fixed.every(inside)&&!!body&&inside(body),bodyHeight:body?.clientHeight,
          overlap:!!body&&!!foot&&body.getBoundingClientRect().bottom>foot.getBoundingClientRect().top+1,
          root,applied:document.documentElement.dataset.theme,
          type:Math.min(...buttons.map(el=>parseFloat(getComputedStyle(el).fontSize)/root)),
          overflow:visible.filter(el=>el.tagName!=='INPUT'&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
      });
      geometry.push({stage,width,height,theme,scale,...metrics});
      if(width===1440||width===1024)await capture('lists-'+stage+'-'+width);
      const valid=metrics.inside&&!metrics.overlap&&metrics.bodyHeight>=100&&!metrics.overflow.length&&
        metrics.applied===theme&&metrics.root===16*parseInt(scale,10)/100&&Number.isFinite(metrics.type)&&metrics.type>=0.8;
      if(!valid)console.error(geometry.at(-1));
      const label={save:'保存',detail:'清单内容',catalog:'清单列表',delete:'确认删除'}[stage];
      check([label,width+'×'+height,theme==='dark'?'深色':'浅色',scale].join(' ')+' 操作可见，字号随页面缩放且无横向溢出',valid);
    }
    await sizes(1440,'light','100%',900);
  };

  const original=await originalTasks();
  await open();
  check('标记列表不预读私人清单，原有三条标记均可见',same(await rows(),marked)&&!requests.length);
  const empty=await catalog();
  check('首次打开没有清单，提供空列表提示和返回入口',!empty.length&&!(await visibleIds()).length&&
    await lists('back').isVisible()&&/没有|暂无|尚未/.test(await lists('view').innerText()));
  await escape();
  check('Esc 返回标记列表和清单入口，未改动选择',await focused(lists('open'))&&same(await rows(),marked));
  await collect('start').click();
  await pick(other).check();await pick(second).check();
  await collect('review').press('Enter');await order.waitFor();
  await move(second,'up').press('Enter');await sources.check();
  const pair=[second,other],firstTitle='华东仓 · 周一签收汇总';
  check('可混合挑选已归档任务和普通追问，排好顺序后尚未保存或准备导出',
    same(await sequence(),pair)&&!changes.length&&!previews.length);
  await edit();
  check('新清单聚焦空名称，只有明确保存才写入服务',await focused(name)&&!await name.inputValue()&&!changes.length);
  for(const value of ['　','📦'.repeat(61)]){
    await name.fill(value);await name.press('Enter');await lists('error').waitFor();await settle();
    check((value.trim()?'名称超过 60 个字符':'名称全为空白')+'时提示修改，保留原输入且不提交',
      await focused(name)&&await name.inputValue()===value&&!changes.length);
  }
  await name.fill(firstTitle);await escape();
  check('Esc 取消命名后保留顺序和本次来源选择',await order.isVisible()&&same(await sequence(),pair)&&
    await sources.isChecked()&&!changes.length);
  await edit();await name.fill(firstTitle);
  await layout('save');
  const initial=await save(),id=initial.id;
  check('按 Enter 创建清单，仅提交名称、编号、版本和有序引用，未保存来源授权或原文',
    /^rl-[0-9a-f-]{36}$/.test(id)&&same(changes,[{id,revision:0,title:firstTitle,items:expected(pair)}]));
  check('保存回执确认首版和条数，原有顺序保留',initial.title===firstTitle&&initial.count===2&&initial.revision===1&&
    same(await sequence(),pair)&&/已保存|保存成功/.test(await collect('status').innerText()));
  await close();
  check('关闭后清空清单和预览并回到原入口',!await dialog.textContent()&&await active()==='run-reply-library');
  await page.reload();
  await page.waitForFunction(()=>state.connected&&state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending);
  await open();
  check('刷新后临时选择已清空，未自动读取清单内容',await collect('start').isVisible()&&
    !await pick(second).count()&&requests.length===2);
  const catalogFirst=await catalog();
  check('重新打开时列表只读取清单摘要，保留名称、版本和保存时间',
    same(catalogFirst,[initial])&&same(await visibleIds(),[id])&&
    same(Object.keys(initial).sort(),['count','id','revision','title','updated_at'])&&
    Number.isFinite(initial.updated_at)&&initial.updated_at>0&&(await row(id).innerText()).includes(firstTitle));
  await search.press('ArrowDown');
  check('按下方向键聚焦第一个清单',await focused(row(id)));
  const restored=await detail(id);
  const labels=await field('items').locator(':scope > li').allInnerTexts();
  check('读取原顺序和精确版本，界面区分两条回复及其归档状态',
    restored.id===id&&restored.revision===1&&same(references(restored),expected(pair))&&
    labels.length===2&&labels[0].includes(title)&&labels[0].includes(unique)&&
    labels[1].includes(archivedTitle)&&labels[1].includes('已归档')&&!await dialog.locator('img').count());
  await layout('detail');
  await field('use').press('Enter');await order.waitFor();
  check('使用清单恢复原顺序，不沿用上次附带来源的勾选，不提前导出',
    same(await sequence(),pair)&&await sources.isVisible()&&!await sources.isChecked()&&!previews.length);
  const preview=await request('POST',endpoint,()=>collect('preview').press('Enter'));
  await collect('text').waitFor();
  const plain=[turns[1].reply,turns[2].reply].map((reply,i)=>{
    const parts=['## 回复 '+(i+1),reply.content||reply.answer];
    if(reply.limitations.length)parts.push('### 限制与说明',...reply.limitations);
    return parts.join('\n\n');
  }).join('\n\n');
  check('使用清单后预览仍逐条核对当前版本，按原顺序合并且省略来源标识',
    same(previews,[{method:'POST',workspace,body:{items:expected(pair),sources:false}}])&&
    (await collect('text').textContent())===plain&&preview.markdown===plain&&!preview.markdown.includes(source));
  await escape();await collect('back').click();
  check('继续挑选仅勾选原清单中的两条回复',same(await checked(),[other,second]));
  await pick(first).check();await pick(second).uncheck();
  await collect('review').click();await move(first,'up').click();
  const updatedOrder=[first,other],updatedTitle='华东仓 · 到货与交接';
  await edit();
  check('编辑打开时沿用清单名称和身份，调整选择尚未覆盖已保存版本',
    await name.inputValue()===firstTitle&&await field('copy').isVisible()&&changes.length===1);
  await name.fill(updatedTitle);
  await capture('lists-update');
  const updated=await save(()=>field('submit').click());
  check('改名和调整条目按原编号同时更新，版本递增一次',
    updated.id===id&&updated.title===updatedTitle&&updated.revision===2&&updated.count===2&&
    changes.length===2&&same(changes[1],{id,revision:1,title:updatedTitle,items:expected(updatedOrder)})&&
    same(await sequence(),updatedOrder));
  await move(other,'up').click();await edit();
  await field('copy').press('Enter');await lists('error').waitFor();
  check('副本与原清单同名时先提示修改，没有提交或覆盖原清单',changes.length===2&&await focused(name));
  const prefix='备份 📦 <img id=list-markup src=x> ';
  const copyTitle=prefix+'HANDOVER'.repeat(4).slice(0,60-Array.from(prefix).length);
  await name.fill(copyTitle);
  const copy=await save(()=>field('copy').click()),copyOrder=[other,first];
  check('含表情的 60 字符名称可以另存为副本，使用独立编号和新顺序',
    Array.from(copyTitle).length===60&&copy.id!==id&&copy.revision===1&&copy.title===copyTitle&&copy.count===2&&changes.length===3&&
    same(changes[2],{id:copy.id,revision:0,title:copyTitle,items:expected(copyOrder)}));
  await edit();
  check('副本保存后再次编辑保留副本名称',await name.inputValue()===copyTitle);
  await escape();await close();await open();
  const all=await catalog();
  check('新副本排在首位，原清单保持第二版，带标签的名称按文字显示',
    same(all,[copy,updated])&&same(await visibleIds(),[copy.id,id])&&
    (await row(copy.id).textContent()).includes(copyTitle)&&!await dialog.locator('img').count());
  await layout('catalog');
  const beforeSearch=requests.length;
  await search.fill('交接');await settle();
  check('按名称搜索可区分原清单与副本',same(await visibleIds(),[id]));
  await search.fill('不存在的清单');await settle();
  check('无结果时保留名称搜索框',!(await visibleIds()).length&&await search.isVisible());
  await search.fill('备份');await settle();
  check('在本地切换搜索词不追加请求',same(await visibleIds(),[copy.id])&&requests.length===beforeSearch);
  await search.fill('');await settle();
  const copied=await detail(copy.id);
  check('副本实际读取新顺序，不会执行名称中的标签',
    copied.title===copyTitle&&same(references(copied),expected(copyOrder))&&!await dialog.locator('img').count());
  await field('delete').press('Enter');await field('confirm').waitFor();
  check('删除前可核对名称，未直接提交删除',changes.length===3&&(await lists('view').innerText()).includes(copyTitle));
  await escape();
  check('Esc 取消删除仍可继续使用原有清单',changes.length===3&&await field('use').isVisible()&&await field('confirm').isHidden());
  await field('delete').click();await field('confirm').waitFor();
  await layout('delete');
  const deletion=await request('POST',path,()=>field('confirm').click());
  await search.waitFor();await row(id).waitFor();await settle();
  check('确认只删除所选版本，原清单仍在列表',
    same(deletion.item,{id:copy.id,revision:2,deleted:true})&&same(await visibleIds(),[id])&&
    changes.length===4&&same(changes[3],{id:copy.id,revision:1,delete:true}));
  const kept=await detail(id);
  check('原清单保留上次更新后的名称、顺序与两个精确版本',
    kept.revision===2&&kept.title===updatedTitle&&same(references(kept),expected(updatedOrder)));
  await capture('lists-restored');
  await escape();
  check('从详情返回原清单的键盘入口',await focused(row(id)));
  await lists('back').click();
  check('返回标记列表时三个原始标记与列表顺序不变',same(await rows(),marked));
  await close();
  const markReads=[];
  page.on('request',r=>{if(new URL(r.url()).pathname==='/api/reply-library')markReads.push(r.url());});
  const shortcut=async()=>{
    await page.keyboard.press('Control+k');
    const command=at('#command-input');
    await command.fill('回复清单');
    await page.waitForFunction(()=>state.commandItems?.[state.commandIndex]?.key==='command:reply-lists');
    await command.press('Enter');await row(id).waitFor();await settle();
  };
  await shortcut();
  check('全局搜索直接打开保存的清单，不预读标记列表',await focused(search)&&!markReads.length);
  await lists('back').click();await results.locator('[data-reply-open]').first().waitFor();
  check('从快捷入口返回时读取当前标记，焦点移到标记搜索框',
    same(await rows(),marked)&&markReads.length===1&&await active()==='reply-library-search');
  await close();await shortcut();await detail(id);await field('use').click();await order.waitFor();
  check('从快捷入口恢复保存的顺序，来源保持关闭',same(await sequence(),updatedOrder)&&!await sources.isChecked()&&markReads.length===1);
  await collect('back').click();await pick(first).waitFor();
  check('继续挑选时载入当前标记并勾选原清单',markReads.length===2&&await pick(first).isChecked()&&await pick(other).isChecked()&&!await pick(second).isChecked());
  await close();
  check('清单请求均使用页面令牌和原工作空间，名称和清单编号不进入浏览器存储和地址',
    requests.every(r=>r.workspace===workspace&&r.token&&!r.query)&&await page.evaluate(tokens=>{
      const stored=JSON.stringify([history.state,location.href,localStorage,sessionStorage]);
      return tokens.every(value=>!stored.includes(value)&&!stored.includes(encodeURIComponent(value)));
    },[id,copy.id,firstTitle,updatedTitle,copyTitle]));
  check('保存、使用和删除清单没有改动原标记、任务或归档记录，也没有下载文件',
    !writes.length&&!downloads.length&&changes.length===4&&same(await originalTasks(),original));
}).catch(error=>{console.error(error);process.exitCode=1;});
