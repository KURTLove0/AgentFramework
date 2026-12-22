/* Assertion evidence review in disposable local data; no external model or action execution. */
'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {isDeepStrictEqual}=require('node:util');
const {verifyEvidence}=require('./evidence_fixture.cjs');

verifyEvidence('ontology-evidence',async({page,url,output,check,geometry,data,settled,entry,dialog,endpoint,
    quote,source,assertion,review,reading,requests,fail,gate,field,save,refresh,feedback,notice,issue,
    ready,choose,open,close,saved,selected,writes,contents,readData,card})=>{
    const summary=card.locator('.asset-full-content>summary'),more=card.locator('.resource-actions-more>summary');
    const description=card.locator('.asset-reading-body').nth(0),outline=card.locator('.asset-reading-body').nth(1);
    check('本体目录只有一个生成入口，常用操作可见，撤回和导出默认收起',await page.locator('[data-new-ontology]').count()===1&&await entry.isVisible()&&await card.locator('[data-ontology-explore]').isVisible()&&await card.locator('[data-edit-ontology]').isVisible()&&await card.locator('[data-asset-op="withdraw"]').isHidden()&&await card.locator('a[download]').isHidden());
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await page.setViewportSize({width,height:768});await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
      // A poll may replace the whole directory between locator resolution and
      // evaluation. Locate, scroll and measure the live card in one browser task.
      const row=await page.evaluate(({ref,...args})=>{
        const e=document.getElementById('library-asset-'+ref);
        e.scrollIntoView({block:'center',behavior:'instant'});
        const root=parseFloat(getComputedStyle(document.documentElement).fontSize),box=e.getBoundingClientRect(),lines=n=>n.getBoundingClientRect().height/parseFloat(getComputedStyle(n).lineHeight);
        const controls=[...e.querySelectorAll('button,summary')].filter(b=>b.checkVisibility());
        const entry=e.querySelector('[data-ontology-evidence]').getBoundingClientRect();
        return {...args,root,height:box.height,entry:entry.top-box.top,title:lines(e.querySelector('h3')),preview:lines(e.querySelector('.asset-preview')),overflow:Math.max(e.scrollWidth-e.clientWidth,document.documentElement.scrollWidth-innerWidth),fits:controls.every(b=>b.getBoundingClientRect().height>=43.9&&parseFloat(getComputedStyle(b).fontSize)>=root*.8&&b.getBoundingClientRect().right<=box.right+1)};
      },{ref:data.ref,width,theme,scale,view:'directory'});
      geometry.push(row);
      check('本体长标题和领域说明各至多两行，主要操作在卡片首屏 '+[width,theme,scale].join('/'),row.height>0&&row.title>0&&row.title<=2.05&&row.preview>0&&row.preview<=2.05&&row.entry>=0&&row.entry<620&&row.overflow<=2&&row.fits);
      if(width===1024&&theme==='dark'||width===1440&&theme==='light'&&scale==='100%')await page.screenshot({path:path.join(output,'catalog-'+width+'-'+theme+'-'+scale+'.png')});
    }
    await page.setViewportSize({width:1024,height:768});await settled();
    const picker=page.locator('#hub-status-picker'),options=page.locator('#hub-status-options');
    // Another page changes the catalog during a pending keyboard selection.
    // Wait for the real background read, without forcing a refresh or a delay.
    const peer=await page.context().browser().newPage();
    try{
      await peer.goto(url);await peer.waitForFunction(()=>state.connected&&!state.busy);
      await page.bringToFront();
      await picker.press('Enter');await options.waitFor();
      await page.keyboard.press('End');await page.keyboard.press('ArrowUp');await settled();
      const pending=()=>page.evaluate(()=>{
        const list=document.getElementById('hub-status-options'),option=document.getElementById(list?.getAttribute('aria-activedescendant'));
        return document.activeElement===list&&option?.textContent==='已发布'&&document.getElementById('hub-status').value===''&&
          document.getElementById('hub-status-picker').getAttribute('aria-expanded')==='true';
      });
      check('资料状态高亮已发布，回车前仍保留原筛选',await pending());
      const added=await peer.evaluate(async()=>(await api('/api/knowledge/assets',{
        kind:'KNOWLEDGE',title:'另一页新增的交付清单',content:{text:'核对本体目录刷新。'},visibility:'PROJECT',
        source_uri:'https://example.invalid/evidence-poll',source_version:'1',
        effective_at:Date.now()/1000-3600,effective_until:Date.now()/1000+86400
      })).ref);
      await page.waitForFunction(ref=>!state.busy&&state.library?.knowledge.some(item=>item.ref===ref),added);await settled();
      await page.screenshot({path:path.join(output,'catalog-status-after-poll.png')});
      check('另一页新增资料触发目录刷新后保留筛选菜单、焦点和待选项',await pending());
      await page.keyboard.press('Enter');await settled();
      check('回车应用已发布状态后焦点返回筛选按钮，仍在原本体目录',await card.isVisible()&&
        await page.evaluate(()=>state.libraryTab==='ontology'&&state.libraryStatus==='PUBLISHED'&&
          document.activeElement.id==='hub-status-picker'&&document.activeElement.getAttribute('aria-expanded')==='false'));
      await picker.press('Enter');await options.waitFor();await page.keyboard.press('Home');await page.keyboard.press('Enter');await settled();
      check('键盘可切回全部状态',await page.locator('#hub-status').inputValue()===''&&await card.isVisible());
    }finally{await peer.close();}
    await summary.nth(0).press('Enter');await summary.nth(1).press('Enter');await settled();
    check('完整说明保留换行、转义和末尾，长标题可以完整阅读',await card.locator('.asset-full-title').textContent().then(t=>t.endsWith('完整标题'))&&await description.textContent().then(t=>t.includes('<reference> & 原文。\n')&&t.endsWith('完整说明末尾'))&&await card.locator('reference').count()===0);
    check('关系文字标明方向、两侧概念、全部属性及每条引用来源',await outline.textContent().then(t=>['跨团队核验要求'.repeat(14)+' → 依赖 → ','验收属性9','需要检查的说明','交付项目必须在发布前核对材料与负责人。',...data.refs].every(v=>t.includes(v))));
    // Measure a fresh, connected graph inside each browser task. A locator
    // resolved just before a poll can otherwise report zero for all widths.
    const measured=await page.evaluate(ref=>{
      const find=()=>document.getElementById('library-asset-'+ref).querySelector('.ontology-graph');
      const measure=()=>{
        const e=find(),svg=e.querySelector('svg'),line=e.querySelector('line'),target=e.querySelectorAll('rect')[1];
        return {visible:e.isConnected&&e.checkVisibility(),scroll:e.scrollWidth,width:e.clientWidth,
          svg:svg.getBoundingClientRect().width,pageOverflow:document.documentElement.scrollWidth-innerWidth,
          x:line.x2.baseVal.value,y:line.y2.baseVal.value,target:target.x.baseVal.value,
          middle:target.y.baseVal.value+target.height.baseVal.value/2};
      };
      const before=measure();
      render();
      return {before,after:measure()};
    },data.ref);
    geometry.push({view:'ontology-graph',width:1024,theme:'dark',scale:'200%',...measured});
    check('大字号关系图在自身范围滚动，箭头不被目标节点覆盖',
      [measured.before,measured.after].every(g=>g.visible&&g.scroll>g.width&&g.width>0&&g.svg===1216&&
        g.x<g.target&&g.y===g.middle&&g.pageOverflow<=0));
    const graphKey=async key=>{
      // Redraw in the same event, before native scroll animation could run.
      await page.evaluate(()=>document.addEventListener('keydown',()=>render(),{once:true}));
      await page.keyboard.press(key);await settled();
      return page.evaluate(ref=>{
        const graph=document.getElementById('library-asset-'+ref).querySelector('.ontology-graph');
        return {focus:graph===document.activeElement,left:graph.scrollLeft,max:graph.scrollWidth-graph.clientWidth,top:scrollY};
      },data.ref);
    };
    await page.evaluate(ref=>{
      const graph=document.getElementById('library-asset-'+ref).querySelector('.ontology-graph');
      graph.scrollIntoView({block:'center',behavior:'instant'});graph.focus({preventScroll:true});
    },data.ref);
    const home=await graphKey('Home'),right=await graphKey('ArrowRight'),end=await graphKey('End');
    const left=await graphKey('ArrowLeft'),backHome=await graphKey('Home');
    check('方向键及 Home、End 在重绘时仍能横向读图，不带走页面或键盘焦点',
      [home,right,end,left,backHome].every(s=>s.focus&&Math.abs(s.top-home.top)<=1)&&home.left===0&&
      right.left>0&&right.left<right.max&&end.left===end.max&&left.left>0&&left.left<end.left&&backHome.left===0);
    const selectText=async(selector,anchor,focus,alter=false)=>page.evaluate(({ref,selector,anchor,focus,alter})=>{
      const find=()=>document.getElementById('library-asset-'+ref).querySelector(selector);
      const label=find(),selection=getSelection();
      label.scrollIntoView({block:'center',behavior:'instant'});
      if(alter)label.firstChild.data+='（已变化）';
      selection.setBaseAndExtent(label.firstChild,anchor,label.firstChild,focus);
      const text=selection.toString(),top=scrollY;
      render();
      const current=find().firstChild;
      return {text,cleared:selection.isCollapsed,preserved:!!text&&selection.toString()===text&&
        selection.anchorNode===current&&selection.anchorOffset===anchor&&selection.focusNode===current&&
        selection.focusOffset===focus&&Math.abs(scrollY-top)<=1};
    },{ref:data.ref,selector,anchor,focus,alter});
    const nodeLabel='.ontology-graph svg g text:not(.ontology-edge-label)';
    check('关系图节点内的反向选区在目录重绘后仍可复制',(await selectText(nodeLabel,8,2)).preserved);
    await page.screenshot({path:path.join(output,'catalog-graph-selection.png')});
    check('完整标题的正向选区在重绘后仍保持原文与方向',(await selectText('.asset-full-title',2,12)).preserved);
    check('标题内容变化时不把旧选区套到新文字',(await selectText('.asset-full-title',2,12,true)).cleared);
    // A simultaneous directory poll can detach a locator between resolving it
    // and reading its scroll position. Read one live DOM snapshot per step.
    const readingState=redraw=>page.evaluate(({ref,redraw})=>{
      const card=document.getElementById('library-asset-'+ref);
      const [description,outline]=card.querySelectorAll('.asset-reading-body');
      const graph=card.querySelector('.ontology-graph'),selection=getSelection();
      if(redraw){
        graph.scrollLeft=157;
        description.scrollTop=221;
        outline.focus();
        selection.setBaseAndExtent(outline.firstChild,90,outline.firstChild,66);
        outline.scrollTop=119;
      }
      const snapshot={active:document.activeElement===outline,
        anchor:selection.anchorNode===outline.firstChild&&selection.anchorOffset,
        focus:selection.focusNode===outline.firstChild&&selection.focusOffset,
        top:outline.scrollTop,left:graph.scrollLeft,description:description.scrollTop,
        expanded:[description,outline].map(el=>el.closest('details').open)};
      if(redraw)render();
      return snapshot;
    },{ref:data.ref,redraw});
    const expected={active:true,anchor:90,focus:66,top:119,left:157,description:221,expanded:[true,true]};
    const beforeRedraw=await readingState(true);
    await settled();
    const afterRedraw=await readingState(false);
    const preserved=[beforeRedraw,afterRedraw].every(row=>isDeepStrictEqual(row,expected));
    if(!preserved)console.error({expected,beforeRedraw,afterRedraw});
    check('重绘恢复各阅读区与图形的滚动、反向选区、焦点和展开状态',preserved);
    await card.locator('.technical-details>summary').press('Enter');await settled();
    check('原始来源可单独核对',await page.evaluate(({ref,refs})=>{
      const e=document.getElementById('library-asset-'+ref).querySelectorAll('.asset-reading-body')[2];
      return e.checkVisibility()&&refs.every(ref=>JSON.parse(e.textContent).sources.some(s=>s.ref===ref&&s.content_hash));
    },{ref:data.ref,refs:data.refs}));
    await summary.nth(0).click();await page.evaluate(()=>{document.documentElement.style.fontSize='100%';document.documentElement.dataset.theme='light';});await settled();
    await page.evaluate(ref=>{
      const graph=document.getElementById('library-asset-'+ref).querySelector('.ontology-graph');
      graph.scrollLeft=0;graph.scrollIntoView({block:'center',behavior:'instant'});
    },data.ref);
    await page.screenshot({path:path.join(output,'catalog-graph.png')});await summary.nth(1).click();
    await more.press('Enter');await settled();
    const historyButton=card.locator('[data-asset-history]');
    // A background refresh can replace the card between individual locator
    // reads. Wait for the native disclosure, then check one connected card.
    const actions=card.locator('.resource-actions-more[open] .resource-actions-body');
    await actions.locator('a[download]').waitFor({state:'visible'});
    check('次要操作可用键盘展开，导出链接对应所选本体和空间',await actions.evaluate((menu,path)=>{
      const visible=selector=>{
        const item=menu.querySelector(selector);
        return item?.checkVisibility({visibilityProperty:true})&&item.getClientRects().length>0;
      };
      const link=new URL(menu.querySelector('a[download]').href);
      return menu.isConnected&&visible('[data-ontology-validate]')&&visible('[data-asset-op="withdraw"]')&&
        visible('a[download]')&&link.origin===location.origin&&link.pathname===path&&link.searchParams.get('workspace_id')===state.workspaceId&&
        [...link.searchParams.keys()].sort().join()==='generation,workspace_id'&&!!state.meta.stream_generation&&
        link.searchParams.get('generation')===state.meta.stream_generation&&state.meta.stream_generation!==state.meta.csrf_token;
    },endpoint.replace('/evidence','/export')));
    const [download]=await Promise.all([page.waitForEvent('download'),actions.locator('a[download]').click()]);
    const scheme=JSON.parse(await fs.readFile(await download.path(),'utf8'))['@graph'][0];
    check('本体导出使用本次启动标识并下载所选版本的 JSON-LD',download.suggestedFilename()==='ontology.jsonld'&&
      scheme['@id']==='urn:agent-framework:ontology:'+data.ref.split('@')[0]+':scheme'&&
      scheme['owl:versionInfo']===data.ref.split('@')[1]);
    await historyButton.click();await page.waitForFunction(()=>libraryInspection?.dialog.open&&!libraryInspection.busy);await settled();
    check('版本审计显示本体全文',await page.locator('#library-record-reading').textContent().then(t=>t.includes('完整说明末尾')&&t.includes('验收属性9')));
    await page.evaluate(()=>render());await page.locator('#library-record-close').click();await page.waitForFunction(()=>!libraryInspection);await settled();
    check('审计期间目录重绘，关闭后仍回到该版本入口',await historyButton.evaluate(e=>e===document.activeElement));
    await more.click();
    // Publishing or explicitly enabling another version must never leave two
    // "current" cards, even when the post-write catalog refresh fails.
    const draft=await page.evaluate(async ref=>{
      const content=structuredClone(libraryAssets().find(item=>item.ref===ref).content);
      content.name='交付与评审第二版';content.description='修订说明';
      const saved=await api('/api/ontologies/'+encodeURIComponent(ref)+'/revise',{content});
      await loadLibrary();render();return saved.ref;
    },data.ref);
    const secondCard=page.locator('[id="library-asset-'+draft+'"]');
    const catalogReady=async()=>{await page.waitForFunction(()=>libraryPendingOperations.size===0&&!currentLibraryRead()?.pending);await settled();};
    const failRefresh=async op=>{
      const match=u=>u.pathname==='/api/knowledge-hub';
      const handler=async route=>{
        if(!await page.evaluate(op=>libraryPendingOperations.size>0&&state.libraryFeedback?.operation===op,op))return route.continue();
        await route.fulfill({status:503,json:{error:'目录暂不可用'}});await page.unroute(match,handler);
      };
      await page.route(match,handler);
    };
    const reread=async()=>{await page.locator('#library-feedback-refresh').click();await page.waitForFunction(()=>!state.libraryFeedback.refreshing&&!state.libraryFeedback.refreshError);await settled();};
    const activeCard=async(e)=>await e.locator('.pill').innerText()==='当前生效'&&await e.locator('[data-ontology-explore]').isVisible();
    await picker.click();await options.getByRole('option',{name:'草稿',exact:true}).click();await settled();
    await secondCard.locator('[data-asset-op="review"]').click();await catalogReady();
    check('送审后尊重原草稿筛选，并提供定位入口',await secondCard.count()===0&&await page.locator('#library-feedback-locate').isVisible());
    await page.locator('#library-feedback-locate').click();await catalogReady();
    // A catalog refresh may replace a resolved locator with a new card. Read
    // focus and controls together, then require the same state after a redraw.
    const located=await page.evaluate(ref=>{
      const snapshot=()=>{
        const card=document.getElementById('library-asset-'+ref);
        const publish=card?.querySelector('[data-asset-op="publish"]');
        return {tab:document.getElementById('hub-tab-ontology')?.getAttribute('aria-selected'),
          focused:document.activeElement?.id,publish:!!publish?.checkVisibility({visibilityProperty:true})&&
            publish.getBoundingClientRect().width>0&&publish.getBoundingClientRect().height>0};
      };
      const before=snapshot();
      render();
      return {before,after:snapshot()};
    },draft);
    geometry.push({view:'located-ontology',...located});
    check('从回执解除原筛选后仍在本体目录并聚焦该版本',Object.values(located).every(
      row=>row.tab==='true'&&row.focused==='library-asset-'+draft&&row.publish));
    await failRefresh('publish');await secondCard.locator('[data-asset-op="publish"]').click();await catalogReady();
    check('发布后目录读取失败，凭回执只标识新版本生效',await activeCard(secondCard)&&await card.locator('[data-ontology-activate]').isVisible()&&await card.locator('[data-ontology-explore]').isHidden()&&await page.locator('#library-feedback-refresh').isVisible());
    await reread();await secondCard.locator('.resource-actions-more>summary').click();
    await failRefresh('withdraw');await secondCard.locator('[data-asset-op="withdraw"]').click();await catalogReady();
    check('撤回已生效版本后目录读取失败，旧版不会自动启用',await secondCard.locator('.pill').innerText()==='已撤回'&&await page.locator('[data-ontology-explore]').count()===0&&await card.locator('[data-ontology-activate]').isVisible()&&await page.locator('#library-feedback-refresh').isVisible());
    await reread();
    const activationPath=endpoint.replace('/evidence','/activate');
    let allowActivation,activationPending;
    const heldActivation=new Promise(r=>allowActivation=r),started=new Promise(r=>activationPending=r);
    await page.route(u=>u.pathname===activationPath,async route=>{activationPending();await heldActivation;await route.continue();},{times:1});
    await failRefresh('activate');await card.locator('[data-ontology-activate]').click();await started;
    await page.evaluate(()=>render());await settled();
    check('启用请求等待期间重绘仍禁用相同本体的写操作',await card.locator('[data-ontology-activate]').isDisabled()&&await card.locator('[data-asset-op="withdraw"]').isDisabled());
    await page.locator('#hub-query').fill('新输入');allowActivation();await catalogReady();
    check('启用后保留新输入和焦点，回执和生效状态一致',await page.locator('#hub-query').evaluate(e=>e===document.activeElement&&e.value==='新输入')&&await activeCard(card)&&await page.locator('#library-feedback').innerText().then(t=>t.includes('已启用此版本')&&t.includes('本次结果已保留')));
    await reread();await page.locator('#library-feedback-close').click();await page.locator('#hub-query').fill('');await catalogReady();
    const directoryWrites=requests.filter(r=>r.method==='POST');
    check('重读不重发版本操作，启用只发送一次并绑定先前生效引用',await activeCard(card)&&directoryWrites.length===5&&directoryWrites.at(-1).path===activationPath&&directoryWrites.at(-1).body.expected_active_ref===draft);
    requests.length=0;
    const readGate=await gate(u=>u.pathname===endpoint);
    await entry.click();await readGate.arrived;
    check('原文尚未返回即可关闭，界面不会泄露其他记录',await dialog.isVisible()&&await field('close').isEnabled()&&await field('form').isHidden()&&(await contents(notice)).includes('正在读取'));
    await close();await readGate.release();await settled();
    check('关闭后迟到的初次读取不会重新打开窗口',await dialog.count()===0&&await entry.evaluate(e=>e===document.activeElement));
    await fail(endpoint);await entry.click();await page.waitForFunction(()=>document.querySelector('#ontology-evidence-refresh')?.textContent==='重试读取');
    check('首次失败只提供读取重试，不显示可写表单',await field('form').isHidden()&&await notice.getAttribute('role')==='alert'&&await save.isHidden());
    await refresh.click();await ready();
    check('重试后聚焦可搜索的断言选择器',await page.evaluate(()=>document.activeElement.id==='ontology-assertion-picker'));
    await page.locator('#ontology-assertion-picker').click();const query=dialog.locator('.select-search input:visible');
    await query.fill('验收属性8');await query.press('Enter');await settled();
    check('可用键盘检索并选择较长断言列表中的属性',await assertion.inputValue()==='concept-property:concept-1:field-8');
    for(const [id,description] of [[data.first,'交付项目必须在发布前核对材料与负责人。'],['concept-property:concept-1:field-8','需要检查的说明'],['relation:concept-1:REQUIRES:concept-2','依赖'],['type:project','主键 key'],['property:project:count','最小值 0'],['link-type:related','一对多'],['object:one','"done": false'],['link:related:one:two','one → 相关项目 → two'],['action:read-project','change.read@1.0.0']]){
      await choose(assertion,id);
      check('所核对的断言有实际内容 '+id,(await field('identity').textContent()).includes(description)&&(await field('description').textContent()).includes(description));
    }
    await choose(assertion,data.first);await choose(source,data.refs[0]);
    const lf=data.raw.replace(/\r\n/g,'\n'),last=lf.lastIndexOf(data.repeated),start=Array.from(data.raw.slice(0,data.raw.lastIndexOf(data.repeated))).length;
    check('来源原文包含完整换行和转义内容，没有插入来源中的标签',await reading.inputValue()===lf&&await reading.getAttribute('readonly')!==null&&await dialog.locator('reference').count()===0);
    await field('context').locator('summary').click();
    check('可展开完整断言、版本和来源标识',await contents(field('identity')).then(t=>[data.first,data.ref,data.refs[0],'跨团队核验要求'.repeat(14)].every(v=>t.includes(v))));
    await field('context').locator('summary').click();
    for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
      await page.setViewportSize({width,height:768});await page.evaluate(({theme,scale})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.fontSize=scale;},{theme,scale});await settled();
      await dialog.locator('.evidence-body').evaluate(e=>e.scrollTop=0);
      const row=await dialog.evaluate((e,args)=>{
        const root=parseFloat(getComputedStyle(document.documentElement).fontSize),body=e.querySelector('.evidence-body'),form=e.querySelector('form'),reading=e.querySelector('#ontology-evidence-text'),quote=e.querySelector('#ontology-evidence-quote');
        const rect=n=>n.getBoundingClientRect();
        return {...args,root,widths:[e,body,form,reading,quote,...e.querySelectorAll('.evidence-choices,.evidence-columns,.dialog-head,.dialog-foot')].map(n=>[n.clientWidth,n.scrollWidth]),bodyHeight:body.clientHeight,head:rect(e.querySelector('.dialog-head')).top,top:rect(e).top,foot:rect(e.querySelector('.dialog-foot')).bottom,frame:e.scrollTop,reading:[reading.clientHeight,reading.scrollHeight],side:rect(quote).left>rect(reading).right,fonts:[...e.querySelectorAll('label,textarea,.button,summary,.evidence-muted,.select-trigger')].filter(n=>n.checkVisibility()).map(n=>parseFloat(getComputedStyle(n).fontSize)),actions:[...e.querySelectorAll('summary,.button,.select-trigger,.text-button')].filter(n=>n.checkVisibility()).map(n=>rect(n).height)};
      },{width,theme,scale});
      geometry.push(row);
      check(width+'px '+theme+' '+scale+' 原文、片段与底栏无溢出，字号和高度可用',row.widths.every(([w,s])=>s<=w+2)&&row.bodyHeight>=250&&row.head>=row.top&&row.foot<=768&&row.frame===0&&row.reading[0]<row.reading[1]&&row.reading[0]<=370&&row.fonts.every(n=>n>=row.root*.8)&&row.actions.every(n=>n>=44)&&row.side===(scale==='100%'));
      if(width===1024||width===1440)await page.screenshot({path:path.join(output,'review-'+width+'-'+theme+'-'+scale+'.png')});
    }
    await page.setViewportSize({width:1024,height:768});await page.evaluate(()=>document.documentElement.style.fontSize='200%');await settled();
    await reading.focus();await page.keyboard.press(process.platform==='darwin'?'Meta+ArrowDown':'Control+End');
    await page.waitForFunction(()=>{const e=document.querySelector('#ontology-evidence-text');return e.scrollTop>e.scrollHeight-e.clientHeight-5;},{},{timeout:4000});
    check('键盘可阅读来源末尾，窗口本身不会滚走',await dialog.evaluate(e=>!e.scrollTop));
    await selected(last,last+data.repeated.length);await field('use').click();
    check('选取后填写原文并标明第二处的真实 Unicode 位置',await quote.inputValue()===data.repeated&&(await contents(field('match'))).includes('第 2 / 2')&&(await contents(field('match'))).includes(String(start))&&!await review.isChecked());
    await review.check();await quote.evaluate(e=>e.setSelectionRange(1,7,'backward'));
    const prior=await reading.evaluate(e=>[e.scrollTop,e.selectionStart,e.selectionEnd,e.selectionDirection]);
    await choose(source,data.refs[1]);check('切换来源不会带入上一来源的核对状态或片段',await quote.inputValue()===''&&!await review.isChecked()&&await reading.inputValue().then(t=>t.includes('另一份来源')));
    await quote.fill('保持来源独立。');await choose(assertion,data.second);
    check('相同来源的不同断言也有独立草稿',await quote.inputValue()===''&&await source.locator('option').count()===1);
    await choose(assertion,data.first);
    check('返回断言恢复上次来源与未保存输入',await source.inputValue()===data.refs[1]&&await quote.inputValue()==='保持来源独立。');
    await choose(source,data.refs[0]);
    const restored=await reading.evaluate(e=>[e.scrollTop,e.selectionStart,e.selectionEnd,e.selectionDirection]);
    check('返回原来源恢复两处选区、阅读位置及人工勾选',await quote.inputValue()===data.repeated&&await review.isChecked()&&await quote.evaluate(e=>e.selectionStart===1&&e.selectionEnd===7&&e.selectionDirection==='backward')&&JSON.stringify(prior)===JSON.stringify(restored));
    await field('prev').click();check('更换重复片段位置需重新人工勾选',!await review.isChecked()&&await reading.evaluate(e=>e.selectionStart===e.value.indexOf('需在发布前核对材料与责任人。')&&e.scrollTop<50));
    await field('next').click();check('返回下一个匹配会实际滚动到对应文字',await reading.evaluate((e,last)=>e.selectionStart===last&&e.scrollTop>e.scrollHeight-e.clientHeight-20,last));
    await review.check();await close();
    const entryBeforeRender=await entry.innerText();await page.evaluate(()=>render());await settled();
    check('关闭后仅对应版本标明未完成数量，目录重绘后仍能找到',entryBeforeRender==='断言证据 · 2 处待处理'&&await entry.innerText()===entryBeforeRender&&await secondCard.locator('[data-ontology-evidence]').innerText()==='断言证据');
    await open();
    check('同页关闭重开保留未保存的选区位置与手工核对',await quote.inputValue()===data.repeated&&await review.isChecked()&&(await contents(field('match'))).includes(String(start)));
    await save.click();await saved();
    const firstRecord=(await readData()).records[0];
    check('真实保存命中第二处，冻结引文和核对人一致',firstRecord?.quote===data.repeated&&firstRecord.start===start&&firstRecord.end===start+Array.from(data.repeated).length&&firstRecord.reviewer==='reviewer'&&firstRecord.revision===1&&writes().length===1);
    await save.click();await saved();check('无变化时不重复创建修订',writes().length===1);
    const exported=await page.evaluate(path=>api(path.replace('/evidence','/export')),endpoint);
    check('JSON-LD 导出偏移与实际保存位置一致',exported['@graph'].some(r=>r['@type']==='af:AssertionEvidence'&&r['af:startOffset']===start&&r['rdf:value']===data.repeated&&r['af:reviewed']===true));
    await field('jump').click();
    check('已存记录可直接定位并展开完整偏移信息',await field('heading').evaluate(e=>e===document.activeElement)&&await field('records').locator('article').count()===1);
    const record=field('records').locator('article').first();await record.locator('summary').click();
    check('完整记录包含人工核对、断言标识和来源位置',await contents(record).then(t=>[data.first,data.repeated,'核对人 reviewer',String(start)].every(item=>t.includes(item))));
    await record.locator('[data-evidence-pair]').click();await settled();
    check('从已存记录返回正确的断言与来源并恢复焦点',await source.inputValue()===data.refs[0]&&await assertion.inputValue()===data.first&&await page.evaluate(()=>document.activeElement.id==='ontology-assertion-picker'));
    await quote.fill('不存在的原文');await save.click();
    check('手工修改自动取消已核对，找不到原文时聚焦片段且不提交',!await review.isChecked()&&await quote.evaluate(e=>e===document.activeElement&&e.getAttribute('aria-invalid')==='true')&&writes().length===1);
    await quote.fill(' ');await save.click();check('拒绝纯空白并引导选取原文',await contents(issue).then(t=>t.includes('非空'))&&writes().length===1);
    await quote.fill('测'.repeat(2001));await save.click();check('超长片段不截断，保留输入并提示上限',await quote.inputValue().then(t=>t.length===2001)&&(await contents(issue)).includes('2000')&&writes().length===1);
    await quote.fill(data.repeated);await save.click();
    check('手工输入重复句不能静默采用第一处',await field('next').evaluate(e=>e===document.activeElement)&&(await contents(issue)).includes('多处')&&writes().length===1);
    await selected(0,2300);await field('use').click();check('不使用超限选区覆盖现有片段',await quote.inputValue()===data.repeated&&(await contents(issue)).includes('缩短'));
    await selected(0,0);await field('use').click();check('空选区保留已有输入并提示选取',await quote.inputValue()===data.repeated&&(await contents(issue)).includes('选中'));
    await field('reset').click();await page.locator('#confirm-dialog .dialog-foot [data-close]').click();await settled();
    check('取消放弃修改后保留草稿和焦点',await quote.inputValue()===data.repeated&&!await review.isChecked()&&await field('reset').evaluate(e=>e===document.activeElement));
    await field('reset').click();await page.locator('#confirm-submit').click();await settled();
    check('放弃当前修改仅恢复当前记录，保留其他来源草稿',await review.isChecked()&&(await contents(field('match'))).includes(String(start))&&await field('drafts').locator('button').count()===1);
    await field('drafts').locator('summary').click();await field('drafts').locator('button').click();await settled();
    check('草稿清单可以直接跳到另一未保存的来源',await source.inputValue()===data.refs[1]&&await quote.inputValue()==='保持来源独立。');
    await save.click();await saved();check('另一来源独立保存，待处理计数清空',await field('drafts').isHidden()&&writes().at(-1).body.revision===0&&(await readData()).records.length===2);
    await choose(source,data.refs[0]);
    const prefix=lf.slice(0,lf.indexOf('第 1 段')),rawPrefix=data.raw.slice(0,data.raw.indexOf('第 1 段'));
    await selected(0,prefix.length);await field('use').click();await review.check();
    const hold=await gate(u=>u.pathname===endpoint);await save.click();await hold.arrived;
    await save.evaluate(e=>e.click());await settled();
    check('等待时保留按钮焦点并阻止重复写入',writes().length===3&&await save.getAttribute('aria-busy')==='true'&&await save.evaluate(e=>e===document.activeElement));
    await quote.fill('末尾记录。');await quote.evaluate(e=>e.setSelectionRange(0,2,'backward'));await hold.release();await saved();
    const secondRecord=(await readData()).records.find(r=>r.source_ref===data.refs[0]);
    check('多行原文保留 CRLF、非 BMP 字符及原始偏移',secondRecord.quote===rawPrefix&&secondRecord.start===0&&secondRecord.end===Array.from(rawPrefix).length&&secondRecord.revision===2);
    check('成功回执保留随后编辑的内容、选区及独立核对状态',await quote.inputValue()==='末尾记录。'&&!await review.isChecked()&&await quote.evaluate(e=>e===document.activeElement&&e.selectionDirection==='backward'&&e.selectionEnd===2)&&(await contents(feedback)).includes('后续修改未保存'));
    const delayed=await gate(u=>u.pathname===endpoint);await save.click();await delayed.arrived;
    await choose(assertion,data.second);await quote.fill('另一份来源中的逐字引文。');await delayed.release();await settled();
    await page.waitForFunction(()=>document.querySelector('#ontology-evidence-refresh').getAttribute('aria-disabled')==='false');
    check('迟到保存回执不会覆盖另一断言的输入与提示',await quote.inputValue()==='另一份来源中的逐字引文。'&&await quote.evaluate(e=>e===document.activeElement)&&!(await contents(feedback)).includes('已保存')&&writes().length===4);
    await choose(assertion,data.first);
    check('切回后看到原断言已确认的新版本',await quote.inputValue()==='末尾记录。'&&(await contents(feedback)).includes('v3'));
    const missing=await gate(u=>u.pathname===endpoint,true);await quote.fill('交付流程 🚀');await save.click();await missing.arrived;
    await quote.fill('最终确认 🚀');await missing.release();await saved();
    check('回执丢失后保留后续修改，要求先核对保存结果',await refresh.innerText()==='核对保存结果'&&await save.getAttribute('aria-disabled')==='true'&&await quote.inputValue()==='最终确认 🚀'&&writes().length===5);
    await fail(endpoint);await refresh.click();await ready();
    check('核对读取失败仍不能重复提交，并保留编辑内容',await refresh.innerText()==='重试读取'&&await save.getAttribute('aria-disabled')==='true'&&await quote.inputValue()==='最终确认 🚀'&&writes().length===5);
    await refresh.click();await ready();
    check('只读核对确认写入，不覆盖后续片段或重复提交',await contents(feedback).then(t=>t.includes('已核实')&&t.includes('后续修改未保存'))&&await quote.inputValue()==='最终确认 🚀'&&writes().length===5);
    await save.click();await saved();
    check('新修改基于回读后的版本保存',writes().at(-1).body.revision===4&&writes().length===6&&(await contents(feedback)).includes('v5'));
    const external=async (revision,text)=>page.evaluate(({endpoint,revision,text})=>api(endpoint,{path:evidenceFixture.first,source_ref:evidenceFixture.refs[0],quote:text,reviewed:false,revision}),{endpoint,revision,text});
    await external(5,'末尾记录。');await quote.fill('交付流程');await save.click();await saved();
    check('真实版本冲突保留草稿并阻止重复提交',await quote.inputValue()==='交付流程'&&await refresh.innerText()==='核对保存结果'&&writes().length===8);
    await refresh.click();await ready();
    check('读取新版本后并列呈现服务端与本页片段',await field('conflict').isVisible()&&(await contents(field('remote'))).includes('末尾记录。')&&(await contents(field('local'))).includes('交付流程')&&await field('local').evaluate(e=>e.getBoundingClientRect().right<document.querySelector('#ontology-evidence-remote').getBoundingClientRect().left)&&await quote.inputValue()==='交付流程'&&await save.getAttribute('aria-disabled')==='true');
    check('核对后聚焦版本对比并在放大字号下露出选择操作',await field('conflict').evaluate(e=>e===document.activeElement&&e.querySelector('button').getBoundingClientRect().bottom<=document.querySelector('#ontology-evidence-dialog .dialog-foot').getBoundingClientRect().top));
    await page.screenshot({path:path.join(output,'conflict.png')});
    await field('keep').click();await save.click();await saved();
    check('明确保留后以最新修订号保存自己的片段',writes().length===9&&writes().at(-1).body.revision===6&&(await contents(feedback)).includes('v7'));
    await quote.fill('最终确认 🚀');await external(7,'末尾记录。');await refresh.click();await ready();
    await field('adopt').click();await page.locator('#confirm-submit').click();await settled();
    check('主动重读发现并发修改，采用已存版本不发生新写入',writes().length===10&&await quote.inputValue()==='末尾记录。'&&await field('conflict').isHidden()&&(await contents(feedback)).includes('v8'));
    const unresolved=await gate(u=>u.pathname===endpoint,true);await quote.fill('交付流程');await save.click();await unresolved.arrived;await close();
    await entry.click();await dialog.waitFor();
    check('保存未返回时重开，等待原请求且无法再提交',await notice.innerText().then(t=>t.includes('等待上次保存'))&&await save.isHidden()&&writes().length===11);
    await unresolved.release();await ready();
    check('关闭再打开后自动读取并核实丢失的保存回执',await quote.inputValue()==='交付流程'&&(await contents(feedback)).includes('已核实证据 v9')&&writes().length===11);
    await page.route(u=>u.pathname===endpoint,r=>r.abort('failed'),{times:1});await quote.fill('末尾记录。');await save.click();await saved();await refresh.click();await ready();
    check('实际未送达的保存不误报成功，可主动再试',await contents(issue).then(t=>t.includes('尚未发现'))&&await save.getAttribute('aria-disabled')==='false'&&writes().length===12);
    await save.click();await saved();check('显式重试使用原基线，仅增加一次成功修订',writes().length===13&&writes().at(-1).body.revision===9&&(await contents(feedback)).includes('v10'));
    const invalids=await page.evaluate(async path=>{
      const a=evidenceFixture,body={path:a.first,source_ref:a.refs[0],quote:a.repeated,revision:10,reviewed:false};
      const send=async payload=>{try{await api(path,payload);return 200;}catch(e){return e.status;}};
      return Promise.all([-1,0,1.2,null,true,'12',99999999].map(start=>send({...body,start})).concat([send({...body,extra:'ignored'}),send({...body,path:a.second,start:12})]));
    },endpoint);
    check('后端拒绝错误位置、非整数、未知字段和未引用来源，原记录没有被修改',invalids.every(s=>s===400)&&(await readData()).records.find(r=>r.source_ref===data.refs[0]).revision===10);
    const oldClient=await external(10,data.repeated);
    check('旧调用仍能省略位置并按原有首处规则保存',oldClient.start===Array.from(data.raw.slice(0,data.raw.indexOf(data.repeated))).length&&oldClient.revision===11);
    const isolated=await page.evaluate(async path=>{
      const a=evidenceFixture,body={path:a.first,source_ref:a.refs[0],quote:a.repeated,reviewed:false,revision:11,start:12};
      return Promise.all([undefined,body].map(async payload=>{try{await api(path,payload,15000,true,{workspace:a.other,payload:JSON.stringify(payload)});return 200;}catch(error){return error.status;}}));
    },endpoint);
    check('隔离空间不能读取也不能修改同一版本的断言证据',isolated.every(status=>[403,404].includes(status))&&(await readData()).records.find(r=>r.source_ref===data.refs[0]).revision===11);
    const slowRead=await gate(u=>u.pathname===endpoint);
    await refresh.click();await slowRead.arrived;await choose(assertion,data.second);await quote.fill('保持来源独立。');await quote.evaluate(e=>e.setSelectionRange(0,3,'backward'));
    await slowRead.release();await ready();
    check('重读期间切换断言并输入时不抢走焦点或清除新选区',await quote.inputValue()==='保持来源独立。'&&await assertion.inputValue()===data.second&&await quote.evaluate(e=>e===document.activeElement&&e.selectionStart===0&&e.selectionEnd===3&&e.selectionDirection==='backward'));
    await page.evaluate(()=>render());await settled();await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});await settled();
    check('目录重绘后按退出键返回同一版本入口',await entry.evaluate(e=>e===document.activeElement));
    await open();
    check('重开后同一版本草稿仍在，未提交额外请求',await assertion.inputValue()===data.second&&await quote.inputValue()==='保持来源独立。');
    const blockedRead=await gate(u=>u.pathname===endpoint,true);
    await refresh.click();await blockedRead.arrived;await page.evaluate(()=>navigate('agents'));await page.waitForFunction(()=>state.view==='agents'&&!state.busy);
    await blockedRead.release();await settled();
    check('离开目录时关闭窗口，旧请求不在新页面显示错误',await dialog.count()===0&&await page.evaluate(()=>state.view==='agents'&&!document.querySelector('dialog[open]')));
    await page.evaluate(()=>navigate('library'));await page.waitForFunction(()=>state.view==='library'&&!state.busy);await page.locator('#hub-tab-ontology').click();await settled();await open();
    check('在同一工作空间重新进入可继续未完成的片段',await quote.inputValue()==='保持来源独立。'&&await source.inputValue()===data.refs[1]);
    await field('reset').click();await page.locator('#confirm-submit').click();await settled();
    await choose(assertion,data.first);await choose(source,data.refs[0]);
    const readonly=async route=>{const response=await route.fetch();await route.fulfill({response,json:{...await response.json(),editable:false}});};
    await page.route(u=>u.pathname===endpoint,readonly,{times:1});await refresh.click();await ready();
    const writesBefore=writes().length;
    await field('form').evaluate(e=>e.requestSubmit());await settled();
    check('只读回执保留已存记录和原文，移除修改入口且拒绝提交',await reading.isVisible()&&await quote.evaluate(e=>e.readOnly)&&await save.isHidden()&&await field('use').isHidden()&&await review.isDisabled()&&await field('records').locator('article').count()===2&&writes().length===writesBefore);
    await refresh.click();await ready();
    await page.route(u=>u.pathname===endpoint,route=>route.fulfill({status:403,json:{error:'当前版本不可访问'}}),{times:1});await refresh.click();
    await page.waitForFunction(()=>document.querySelector('#ontology-evidence-refresh')?.textContent==='重试读取');
    check('访问被拒绝时隐藏旧表单与记录，可显式重试读取',await field('form').isHidden()&&await field('records').isHidden()&&await field('jump').isHidden()&&await save.isHidden());
    await refresh.click();await ready();check('重新获得读取权限后只展示当前版本',await quote.inputValue()===data.repeated&&await save.isVisible()&&await field('records').isVisible());
    await quote.fill('交付流程');await review.check();
    await page.evaluate(async()=>api('/api/knowledge/assets/'+evidenceFixture.refs[0]+'/withdraw',{}));
    await save.click();await saved();
    check('保存时发现来源已撤回，立即隐藏来源并阻止继续提交',await save.isHidden()&&await reading.isHidden()&&await review.isDisabled()&&(await contents(notice)).includes('来源已失效'));
    await refresh.click();await ready();
    check('来源失效仅可回看，未保存片段不会冒充已存记录',await notice.innerText().then(t=>t.includes('来源已失效'))&&await field('records').locator('article').count()===2&&await quote.inputValue()==='交付流程'&&(await contents(feedback)).includes('未保存草稿')&&await save.isHidden()&&await reading.inputValue()==='');
    await page.screenshot({path:path.join(output,'unavailable.png')});
    await field('reset').click();await page.locator('#confirm-submit').click();await settled();
    check('只读状态仍可明确清除本页草稿并返回历史记录',await quote.inputValue()===data.repeated&&await review.isDisabled()&&await field('drafts').isHidden());
    await close();await open();
    check('撤回后初次进入也可按断言与来源查阅已有片段',await quote.inputValue()===data.repeated&&await save.isHidden()&&await reading.isHidden()&&await review.isDisabled());
    check('除测试撤回来源，整个核对流程只写入证据端点',requests.filter(r=>r.method==='POST').every(r=>r.path===endpoint||r.path==='/api/knowledge/assets/'+data.refs[0]+'/withdraw')&&writes().length===writesBefore+1);
    await close();
    check('处理完成后入口恢复原标签且不再阻拦刷新',await entry.innerText()==='断言证据'&&await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))));
}).catch(error=>{console.error(error);process.exitCode=1;});
