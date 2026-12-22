/* Compare the mounted preview to the actual download in an offline, scriptless Chrome context. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {verifyReplyCollection}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-reading-export',async({
  page,at,check,settle,sizes,geometry,capture,active,fs,gate,workspace,first,second,other,turns,omitted,
  title,archivedTitle,skipped,question,source,endpoint,open,close,writes,downloads,append,waitForCompletedTurn
})=>{
  const out=path.dirname(gate),code='const reference = "'+'ORDER-2026-'.repeat(32)+'";';
  const table=[
    '整理发货记录。','','## 交接清单','','复核 **冷链签收** 的记录。',
    '','| 仓库 | 状态 |','| --- | --- |','| 北仓 | 待签收 |','| 东仓 | 已复核 |',
    '','| 日期 | 单号 | 数量 | 送达 | 签收 | 备注 |','|---|---|---|---|---|---|',
    '| 周一 | WMS-41 | 64 箱 | 上午 | 下午 | 核对照片 |',
    '','- [核对说明](https://example.invalid/instructions)','- ![回执照片](https://example.invalid/photo.png)',
    '','~~~js',code,'~~~','','<script>打印前核对</script>','',
    '## 来源','','这是正文中的小标题。'
  ].join('\n');
  // The offline assistant echoes its input. This gives a real, unmarked turn
  // with Markdown constructs, without replacing the UI or the excerpt service.
  await append(table);await waitForCompletedTurn(4);
  const current=await page.evaluate(async id=>(await api('/api/tasks/'+id)).conversation.turns,first);
  const rich=current[3],knowledge=turns[2],citation=knowledge.reply.citations[0];
  check('临时任务包含真实排版正文、已归档来源和限制说明',rich.reply.content.includes(code)&&
    citation.asset_ref===source&&knowledge.reply.limitations.length>0&&turns[0].reply.limitations.length>0);
  const snapshot=()=>page.evaluate(ids=>Promise.all(ids.map(async id=>{
    const {reply_marks,task_name,archive,conversation}=await api('/api/tasks/'+id);
    return {reply_marks,task_name,archive,revision:conversation.revision,
      turns:conversation.turns.map(t=>[t.run_id,t.status,t.number,t.checkpoint_version,t.reply])};
  })),[first,other]);
  const initial=await snapshot(),privateDraft='本机尚未发送的签收记录 09-A';
  const metadata=await page.evaluate(()=>[state.meta.principal,state.meta.tenant,state.meta.csrf_token]);
  const privateValues=[title,archivedTitle,question,skipped,privateDraft,omitted,workspace,...metadata,
    first,second,other,rich.run_id,'https://example.invalid/checklist'].filter(Boolean);
  const privateFree=value=>!privateValues.some(token=>value.includes(token));
  const logs=[],requests=[],remote=[];
  const singlePath='/api/tasks/'+first+'/reply-excerpt',archivePath='/api/tasks/'+other+'/reply-excerpt';
  page.on('request',r=>{
    const uri=new URL(r.url());
    requests.push(uri.href+' '+(r.postData()||''));
    if([endpoint,singlePath,archivePath].includes(uri.pathname))logs.push({url:uri.pathname,method:r.method(),
      workspace:r.headers()['x-agent-workspace'],body:r.postDataJSON()});
  });
  await page.route(url=>/^https?:$/.test(url.protocol)&&url.origin!==new URL(page.url()).origin,route=>{
    remote.push(route.request().url());return route.abort();
  });
  const press=async el=>{await el.press('Enter');await settle();};
  const escape=async()=>{await page.keyboard.press('Escape');await settle();};
  const view=mode=>{
    const multi=mode==='collection',prefix='#reply-'+mode+'-',field=k=>at(prefix+k);
    const container=field('paper');
    return {field,mode,multi,container,root:container.locator('.reading-paper'),input:field('paper-title'),
      label:multi?'合并回复':'精选回复',url:multi?endpoint:singlePath,
      filename:multi?'marked-replies.html':'selected-replies.html'};
  };
  const collection=view('collection'),excerpt=view('excerpt');
  const unsafe=root=>root.evaluate(el=>{
    const forbidden='script,iframe,frame,object,embed,form,svg,math,canvas,audio,video,source,picture,img,base,link,'+
      'meta[http-equiv="refresh" i],[src],[srcset],[href],[action],[poster],[data],[ping],[autofocus]';
    return !!el.querySelector(forbidden)||[el,...el.querySelectorAll('*')].some(node=>
      [...node.attributes].some(attr=>/^on/i.test(attr.name)||attr.name==='style'&&/url\s*\(/i.test(attr.value)))||
      [...el.querySelectorAll('style')].some(node=>/@import|url\s*\(/i.test(node.textContent));
  });
  const prepare=async(ui,chosen,sources=false)=>{
    const n=logs.length,d=downloads.length;
    const items=chosen.map(({number,run_id,checkpoint_version})=>({number,run_id,checkpoint_version,
      ...(ui.multi?{task_id:run_id===other?other:first,revision:1}:{})}));
    const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===ui.url),
      ui.field('reading').press('Enter')]);
    if(!response.ok())throw Error('预览失败 '+await response.text());
    const packet=await response.json();
    await ui.root.waitFor();await settle();
    check(ui.label+'只提交所选回复的编号、版本、来源选项和阅读版格式',
      logs.length===n+1&&same(logs.at(-1),{url:ui.url,workspace,method:'POST',body:{items,sources,format:'reading'}})&&
      downloads.length===d&&!await ui.field('download').isVisible()&&await ui.field('html').isVisible());
    const sections=chosen.map(({number,reply},i)=>({
      heading:ui.multi?'回复 '+(i+1):'第 '+number+' 轮回复',body:reply.content||reply.answer,
      sources:sources?reply.citations.map(c=>({label:c.asset_ref,ref:c.evidence_ref,text:c.quote})):[],
      limitations:reply.limitations
    }));
    check(ui.label+'接口逐条返回已保存的正文、来源和限制，不拼接为一段 Markdown',
      packet.format==='reading'&&packet.sources===sources&&same(packet.sections,sections)&&!('markdown' in packet));
    const entries=await ui.root.locator('.reading-entry').evaluateAll(nodes=>nodes.map(node=>{
      const body=node.querySelector('.reading-body'),source=node.querySelector(':scope > .reading-sources');
      return {heading:node.querySelector('h2').textContent,body:body.textContent,rest:source?.textContent||'',
        notes:[...node.querySelectorAll(':scope > .reading-limitations li')].map(li=>li.textContent)};
    }));
    const compact=s=>s.replace(/\s/g,'');
    check(ui.label+'按所选顺序编号，限制说明独立于正文',same(entries.map(x=>x.heading),sections.map(x=>x.heading))&&
      sections.every((s,i)=>same(s.limitations,entries[i].notes)&&s.limitations.every(t=>!entries[i].body.includes(t))&&
        (chosen[i]===rich?entries[i].body.includes('交接清单'):compact(entries[i].body)===compact(s.body))));
    const html=await ui.root.innerHTML(),refs=[source,citation.evidence_ref];
    const cited=entries[chosen.indexOf(knowledge)];
    check(ui.label+(sources?'仅在已授权的回复后附带来源原文和标识':'默认不包含来源标识或引用区'),
      sources?refs.every(v=>cited.rest.includes(v)&&!cited.body.includes(v))&&
        compact(cited.rest).includes(compact(citation.quote))&&
        entries.every(entry=>entry===cited||!entry.rest):!refs.some(v=>html.includes(v))&&entries.every(entry=>!entry.rest));
    check(ui.label+'预览只展示本次内容，标题默认为空，焦点留在预览窗口',
      privateFree(html)&&!await unsafe(ui.root)&&await ui.input.inputValue()===''&&
      await ui.root.locator('h1').textContent()===ui.label&&
      await ui.container.evaluate(el=>el.closest('dialog').contains(document.activeElement)&&
        !!document.activeElement.getClientRects().length&&document.activeElement!==el.closest('dialog')));
  };
  const rename=async(ui,name)=>{
    const before=logs.length;
    await ui.input.fill(name);await settle();
    check(ui.label+'标题实时更新，标签按字面显示，修改不重读原文',await ui.root.locator('h1').textContent()===(name||ui.label)&&
      !await unsafe(ui.root)&&await ui.input.evaluate(el=>el===document.activeElement)&&logs.length===before);
  };

  const layoutChecks=[];
  const layout=async ui=>{
    for(const [width,height,theme,scale] of [
      [1440,900,'light','100%'],[1280,768,'dark','150%'],[1024,600,'dark','200%']
    ]){
      await sizes(width,theme,scale,height);
      const metrics=await ui.container.evaluate(host=>{
        const paper=host.querySelector('.reading-paper'),dialog=host.closest('dialog');
        const rect=el=>el.getBoundingClientRect(),visible=el=>!!el.getClientRects().length;
        const controls=[dialog,host,...dialog.querySelectorAll('button,.dialog-foot,input')].filter(visible);
        const footer=controls.find(el=>el.matches('.dialog-foot'));
        const outside=controls.filter(el=>{
          const r=rect(el);
          return !r.width||!r.height||r.left< -1||r.top< -1||r.right>innerWidth+1||r.bottom>innerHeight+1;
        }).map(el=>el.id||el.tagName);
        const root=parseFloat(getComputedStyle(document.documentElement).fontSize);
        const height=Math.min(rect(host).bottom,rect(paper).bottom)-Math.max(rect(host).top,rect(paper).top);
        return {outside,root,height,theme:document.documentElement.dataset.theme,
          clear:!!footer&&rect(host).bottom<=rect(footer).top+1,
          type:parseFloat(getComputedStyle(paper.querySelector('.reading-body')).fontSize)/root,
          overflow:[...controls,paper,...paper.querySelectorAll('.reading-entry,.reading-body,pre,table')]
            .filter(el=>!el.matches('input')&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
      });
      geometry.push({stage:ui.mode,width,height,theme,scale,metrics});
      if(width!==1280)await capture('reading-'+ui.mode+'-'+width);
      const ok=!metrics.outside.length&&metrics.clear&&metrics.height>=80&&metrics.type>=.8&&!metrics.overflow.length&&
        metrics.root===16*parseInt(scale,10)/100&&metrics.theme===theme;
      if(!ok)console.error(geometry.at(-1));
      layoutChecks.push([[ui.label,width+'×'+height,theme==='dark'?'深色':'浅色',scale].join(' ')+
        ' 预览可读，操作可见，无横向溢出',ok]);
    }
    await ui.input.focus();await page.keyboard.press('Tab');await settle();
    const sheet=ui.container.locator('.reading-sheet');
    check(ui.label+'大字号下 Tab 从文档标题进入阅读区',await sheet.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('End');
    await page.waitForFunction(id=>{
      const el=document.getElementById(id);
      return el.scrollTop>0&&el.scrollHeight-el.scrollTop-el.clientHeight<=2;
    },await ui.container.getAttribute('id'));
    check(ui.label+'按 End 可读到最后一条限制说明且下载按钮仍可用',
      await ui.container.evaluate(el=>{
        const bottom=[...el.querySelectorAll('.reading-limitations li')].at(-1).getBoundingClientRect().bottom;
        return bottom>el.getBoundingClientRect().top&&bottom<=el.getBoundingClientRect().bottom+1;
      })&&await ui.field('html').isEnabled());
    await capture('reading-'+ui.mode+'-end');
    await page.keyboard.press('Home');await page.waitForFunction(id=>document.getElementById(id).scrollTop===0,
      await ui.container.getAttribute('id'));
    await sizes(1440,'light','100%',900);
  };

  const save=async(ui,variant,sources)=>{
    const before=logs.length,name=await ui.root.locator('h1').textContent(),preview=await ui.root.innerHTML();
    const [download]=await Promise.all([page.waitForEvent('download'),ui.field('html').press('Enter')]);
    const file=path.join(out,'reading-'+variant+'.html');
    await download.saveAs(file);
    const bytes=await fs.readFile(file),html=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    check(ui.label+'下载独立的 UTF-8 文件，文件名固定，不重发预览请求',
      download.suggestedFilename()===ui.filename&&logs.length===before&&/<\!doctype html>/i.test(html)&&
      privateFree(html)&&[source,citation.evidence_ref].every(v=>html.includes(v)===sources));
    const offline=await page.context().browser().newContext({offline:true,javaScriptEnabled:false,
      viewport:{width:1280,height:850},reducedMotion:'reduce'});
    const reader=await offline.newPage(),url=pathToFileURL(file).href,errors=[],network=[];
    reader.on('request',r=>{if(r.url()!==url)network.push(r.url());});
    reader.on('pageerror',e=>errors.push(e.message));
    reader.setDefaultTimeout(10000);
    try{
      await reader.goto(url);
      const root=reader.locator('.reading-paper');
      check(ui.label+'断网并禁用脚本后文档标题、排版与预览逐项相同',
        await root.count()===1&&await reader.title()===name&&await root.innerHTML()===preview&&await root.isVisible());
      check(ui.label+'下载文件没有脚本、事件处理器、外部链接或资源',!await unsafe(reader.locator('html')));
      check(ui.label+'文件声明默认拒绝外部资源和发送来源网址',await reader.evaluate(()=>
        document.querySelector('meta[http-equiv="Content-Security-Policy" i]')?.content.includes("default-src 'none'")&&
        document.querySelector('meta[name="referrer"]')?.content==='no-referrer'));
      for(const [width,height,theme,scale] of [[390,844,'dark','200%'],[1280,850,'light','100%']]){
        await reader.setViewportSize({width,height});await reader.emulateMedia({colorScheme:theme});
        await reader.reload();
        await reader.evaluate(scale=>{document.documentElement.style.fontSize=scale;},scale);
        const metrics=await root.evaluate(paper=>{
          const root=document.documentElement,body=paper.querySelector('.reading-body');
          const font=el=>parseFloat(getComputedStyle(el).fontSize);
          return {width:innerWidth,root:font(root),body:font(body),dark:matchMedia('(prefers-color-scheme: dark)').matches,
            overflow:[root,paper,...paper.querySelectorAll('.reading-body,.reading-entry,pre,table')].filter(el=>
              el.scrollWidth>el.clientWidth+2).map(el=>el.tagName)};
        });
        geometry.push({stage:'offline-'+variant,width,height,theme,scale,metrics});
        const ok=metrics.width===width&&metrics.root===16*parseInt(scale,10)/100&&metrics.body>=.8*metrics.root&&
          metrics.dark===(theme==='dark')&&!metrics.overflow.length;
        if(!ok)console.error(geometry.at(-1));
        layoutChecks.push([[ui.label,'离线',width+'×'+height,theme==='dark'?'深色':'浅色',scale].join(' ')+
          ' 文档响应字号和视口，无横向溢出',ok]);
        await reader.screenshot({path:path.join(out,'reading-offline-'+variant+'-'+width+'.png')});
      }
      await reader.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
      await reader.emulateMedia({media:'print',colorScheme:'light'});
      const pdf=await reader.pdf({format:'A4',path:path.join(out,'reading-'+variant+'.pdf'),printBackground:true});
      check(ui.label+'离线可打印为 A4 PDF，打印和阅读均未请求外部资源',
        pdf.subarray(0,5).toString()==='%PDF-'&&/\/Type\s*\/Page\b/.test(pdf.toString('latin1'))&&
        pdf.subarray(-24).toString().includes('%%EOF')&&!errors.length&&!network.length);
    }finally{await offline.close();await page.bringToFront();}
  };

  await sizes(1440,'light','100%',900);
  const c=collection.field,order=()=>at('[data-collected-run]').evaluateAll(nodes=>nodes.map(el=>el.dataset.collectedRun));
  await open();await press(c('start'));
  for(const id of [other,second,first])await at('input[data-collect-run="'+id+'"]').press('Space');
  await press(c('review'));
  await press(at('[data-collected-run="'+second+'"] [data-collect-move="up"]'));
  const ordered=[second,other,first],chosen=[turns[1],knowledge,turns[0]];
  check('跨任务勾选后可调整导出顺序，来源默认关闭',same(await order(),ordered)&&
    await c('sources').isVisible()&&!await c('sources').isChecked()&&!logs.length&&!downloads.length);
  await prepare(collection,chosen);
  await save(collection,'collection-private',false);
  await press(c('edit'));
  check('调整顺序保留当前选择，清空先前预览',same(await order(),ordered)&&await c('reading').isVisible()&&
    await c('paper').isHidden()&&!await c('sources').isChecked());
  await c('sources').check();await prepare(collection,chosen,true);
  const shareTitle='签收核对 <北仓> & 东仓 📦';
  await rename(collection,shareTitle);await layout(collection);await save(collection,'collection-sources',true);
  await escape();
  check('合并预览 Esc 只返回排序，来源选择和顺序不变',await c('order').isVisible()&&same(await order(),ordered)&&
    await c('sources').isChecked()&&await c('html').isHidden());
  await escape();
  check('再按 Esc 回到已标记列表，原勾选保持，焦点落回查看已选',
    await active()==='reply-collection-review'&&await at('input[data-collect-run]:checked').count()===3);
  await close();
  check('退出合并后焦点回到原入口',await active()==='run-reply-library');

  await page.evaluate(id=>navigate('runs',id),first);
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy&&state.detail.conversation.turns.length===4,first);
  await at('#task-chat-input').fill(privateDraft);
  await at('#task-actions-toggle').click();await press(at('#task-export-open'));await press(at('#task-export-excerpt'));
  const e=excerpt.field,picked=()=>at('input[data-excerpt-turn]:checked').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.excerptTurn)));
  check('详情导出默认仅选中已标记回复，没有来源时不提供附带选项',
    same(await picked(),[1,2])&&!await e('sources').isChecked()&&await e('sources').isHidden());
  await press(e('clear'));
  check('未选择时不能预览阅读版',await e('reading').isDisabled());
  for(const n of [4,1,2])await at('input[data-excerpt-turn="'+n+'"]').press('Space');
  await prepare(excerpt,[turns[0],turns[1],rich]);
  const body=excerpt.root.locator('.reading-body').last();
  check('Markdown 表格、加粗和代码正常排版，保留长代码及字面标签',
    await body.locator('table').count()===1&&await body.locator('strong').textContent()==='冷链签收'&&
    (await body.locator('pre code').textContent()).trimEnd()===code&&(await body.textContent()).includes('<script>打印前核对</script>')&&
    (await excerpt.root.textContent()).includes('<img id=collection-markup src=x>'));
  check('宽表按顺序列出字段及对应值，避免窄屏和打印裁切',
    same(await body.locator('.reading-records dt').allTextContents(),['日期','单号','数量','送达','签收','备注'])&&
    same(await body.locator('.reading-records dd').allTextContents(),['周一','WMS-41','64 箱','上午','下午','核对照片']));
  check('图片和链接保留可读说明与目标地址，不载入目标资源',
    same(await body.locator('.reading-link').allTextContents(),['核对说明','回执照片'])&&
    same(await body.locator('.reading-url').allTextContents(),['(https://example.invalid/instructions)','(https://example.invalid/photo.png)'])&&!remote.length);
  const singleTitle='交接记录 <img src=x> & 核对事项';
  await rename(excerpt,singleTitle);await rename(excerpt,'');await rename(excerpt,singleTitle);
  await layout(excerpt);await save(excerpt,'excerpt',false);
  await press(e('edit'));
  check('调整选择保留非连续轮次并退出阅读版',same(await picked(),[1,2,4])&&await e('reading').isVisible()&&await e('html').isHidden());
  await press(e('latest'));
  await prepare(excerpt,[rich]);
  check('更换回复后新文件不会沿用上一次的私人标题',await excerpt.input.inputValue()===''&&
    await excerpt.root.locator('h1').textContent()==='精选回复'&&!(await excerpt.root.textContent()).includes(singleTitle));
  await press(e('edit'));
  await press(e('back'));await escape();await at('#task-export-dialog').waitFor({state:'hidden'});await settle();
  check('关闭导出返回原任务操作，未发送的草稿保留',await active()==='task-export-open'&&
    await at('#task-chat-input').inputValue()===privateDraft);
  await page.evaluate(id=>navigate('runs',id),other);
  await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,other);
  await at('#task-actions-toggle').click();await press(at('#task-export-open'));await press(at('#task-export-excerpt'));
  check('归档任务的精选导出重新征求来源许可，不继承另一任务的标题',same(await picked(),[1])&&
    await e('sources').isVisible()&&!await e('sources').isChecked()&&await excerpt.input.inputValue()==='');
  await e('sources').check();await prepare({...excerpt,url:archivePath},[knowledge],true);
  await save(excerpt,'excerpt-sources',true);
  await escape();await at('#task-export-dialog').waitFor({state:'hidden'});await settle();
  check('单任务阅读版 Esc 直接退出导出并聚焦原入口',await active()==='task-export-open'&&
    !await excerpt.root.count()&&await page.evaluate(()=>state.detail.archive.archived));
  check('文件题名仅用于本地预览和下载，未上传、写入存储或留在网址中',
    [shareTitle,singleTitle].every(v=>!requests.some(t=>t.includes(v)||t.includes(encodeURIComponent(v))))&&
    await page.evaluate(titles=>titles.every(v=>!location.href.includes(encodeURIComponent(v))&&
      ![localStorage,sessionStorage].some(store=>Object.values(store).some(text=>text.includes(v)))),[shareTitle,singleTitle]));
  check('只发生五次主动预览和四次下载，未更改任务、标记、归档或原文',
    logs.length===5&&same(downloads,[collection.filename,collection.filename,excerpt.filename,excerpt.filename])&&
    !writes.length&&!remote.length&&same(await snapshot(),initial));
  for(const [name,valid] of layoutChecks)check(name,valid);
}).catch(error=>{console.error(error);process.exitCode=1;});
