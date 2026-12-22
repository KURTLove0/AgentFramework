/* Compare real instruction revisions and copy just the chosen prompt into the
   regular editor. Every profile and task belongs to the disposable fixture. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('agent-instruction-history',async({page,at,first,check,settle,sizes,capture,geometry,active})=>{
  const id=await page.evaluate(()=>state.detail.run.snapshot.agent_profile.id);
  const profile='/api/agents/'+id,history=profile+'/instruction-history';
  const tab=at('#agent-detail-tab-instructions'),entry=at('#agent-instruction-history');
  const dialog=at('#instruction-history-dialog'),rows=dialog.locator('[data-instruction-revision]');
  const row=n=>dialog.locator('[data-instruction-revision="'+n+'"]');
  const before=at('#instruction-before-text'),after=at('#instruction-after-text');
  const use=at('#instruction-use'),next=at('#instruction-next'),previous=at('#instruction-previous');
  const editor=at('#agent-dialog'),field=at('#agent-prompt');
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const send=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
  const v1=await read(profile),firstTask=await read('/api/tasks/'+first);
  const presses=async key=>{await page.keyboard.press(key);await settle();};
  const instructions=async()=>{
    await tab.waitFor();
    if(await tab.getAttribute('aria-selected')!=='true')await tab.press('Enter');
    await page.waitForFunction(()=>!state.busy&&state.view==='agents'&&state.agentDetailTab==='instructions'&&
      document.getElementById('agent-detail-panel')?.getAttribute('aria-labelledby')==='agent-detail-tab-instructions');
    await entry.waitFor();await settle();
  };
  const open=async()=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===history&&r.request().method()==='GET'),
      entry.press('Enter')
    ]);
    if(!response.ok())throw Error('读取指令历史失败 '+response.status());
    const data=await response.json();
    await dialog.waitFor();
    if(data.items.length)await row(data.items[0].revision).waitFor();
    await settle();return data;
  };
  const close=async()=>{
    await presses('Escape');await dialog.waitFor({state:'hidden'});await settle();
    return await active()==='agent-instruction-history';
  };
  const versions=()=>rows.evaluateAll(nodes=>nodes.map(el=>Number(el.dataset.instructionRevision)));
  const focused=n=>row(n).evaluate(el=>el===document.activeElement);
  const displayed=async(left,right)=>await before.textContent()===left&&await after.textContent()===right;
  const record=({revision,prompt,updated_at,archived})=>({revision,prompt,updated_at,archived});
  const matches=(data,current,items)=>data.agent_id===id&&same(data.current,record(current))&&
    same(data.items,items.map(record))&&data.next_before===null&&data.target==null;
  const others=({revision,prompt,updated_at,...rest})=>rest;
  const posts=[];
  page.on('request',request=>{
    if(request.method()==='POST')posts.push({url:new URL(request.url()).pathname,body:request.postDataJSON()});
  });
  await sizes(1440,'light','100%',900);
  await page.evaluate(id=>navigate('agents',id),id);await instructions();
  const empty=await open();
  check('首次保存的智能体仅有当前工作指令，无旧版可带入',
    v1.revision===1&&v1.runtime==='mock'&&matches(empty,v1,[])&&!(await rows.count())&&
    (await use.isHidden()||await use.isDisabled())&&await at('#instruction-empty').isVisible()&&
    await active()==='instruction-close'&&!posts.length);
  await capture('instruction-history-empty');
  check('空历史按 Esc 返回工作指令入口，不修改当前配置',await close()&&
    await at('.agent-instructions-content').textContent()===v1.prompt&&same(await read(profile),v1)&&!posts.length);

  // Two adjacent edits, a final change far below and the same internal blank lines make it
  // possible to test real scrolling independently of the diff algorithm.
  const common=Array.from({length:64},(_,i)=>'第 '+(i+1)+' 组交付清单，分别核对项目、负责人、原始记录和下次复核日期。');
  const sample='原样保留 </pre><b data-instruction-test="true">待核实</b> & “已交付” 🧭';
  const oldText=['任务复核 📋','先核对纸质记录，缺失材料需补录。','',sample,...common,'','尾项交由原负责人签字。','结束。'].join('\n');
  const newText=['任务复核 📋','先核对线上记录，缺失材料需核实。','',sample,...common,'','尾项交由项目组复核。','结束。'].join('\n');
  const {runtime,model,options,skills,mcp_servers,definition}=v1;
  const commonFields={runtime,model,options,skills,mcp_servers,definition};
  const second=await send(profile,{...commonFields,revision:1,name:'原交接助手',description:'按旧版纸质记录复核。',prompt:oldText});
  const domain=await send('/api/agent-domains',{name:'验收与交付',description:'核对项目进展与待办。',work_method:'核对材料后再给出结论。'});
  const third=await send(profile,{...commonFields,revision:2,name:'项目交付复核助手',description:'仅列出可追溯的交付结果。',
    processing_domain_id:domain.id,processing_domain_revision:domain.revision,prompt:newText});
  check('同一模拟智能体依次保存不同工作指令，v3 另有独立名称、用途和处理领域',
    second.id===id&&third.id===id&&second.revision===2&&third.revision===3&&second.prompt===oldText&&
    third.prompt===newText&&third.processing_domain?.id===domain.id&&second.name!==third.name&&second.description!==third.description);
  const prepared=posts.length;
  await page.reload();await instructions();
  check('详情原样显示当前指令中的中文、换行、表情和 HTML 文本',
    await at('.agent-instructions-content').textContent()===newText&&!await at('[data-instruction-test]').count());
  const data=await open();
  check('历史接口返回当前 v3 与按新到旧排列的完整 v2 和 v1',
    matches(data,third,[second,v1])&&same(await versions(),[2,1])&&posts.length===prepared);
  check('默认对照最近一次保存，历史与当前指令逐字保留且不解析 HTML',
    await focused(2)&&await displayed(oldText,newText)&&!await dialog.locator('[data-instruction-test]').count());
  await presses('ArrowDown');
  check('下键选择 v1，右栏仍为已保存的 v3，版本列表只有一个 Tab 停留点',
    await focused(1)&&await displayed(v1.prompt,newText)&&await rows.evaluateAll(nodes=>nodes.filter(n=>n.tabIndex===0).length===1));
  await presses('ArrowUp');
  check('上键切回 v2 恢复长文本对照',await focused(2)&&await displayed(oldText,newText));
  await presses('End');
  check('End 直达最早的工作指令',await focused(1)&&await displayed(v1.prompt,newText));
  await presses('Home');
  check('Home 回到最近历史版本，浏览全程未保存',await focused(2)&&await displayed(oldText,newText)&&posts.length===prepared);
  await capture('instruction-history-compare');
  const position=async n=>new RegExp('\\b'+n+'\\s*/\\s*3\\b').test(await at('#instruction-position').innerText());
  const offset=el=>el.evaluate(node=>{
    while(node&&!node.matches('dialog')){
      if(node.scrollHeight>node.clientHeight+1&&/auto|scroll/.test(getComputedStyle(node).overflowY))return node.scrollTop;
      node=node.parentElement;
    }
    return 0;
  });
  const offsets=()=>Promise.all([offset(before),offset(after)]);
  const initial=await offsets();
  check('选择后定位三处差异中的第一处',await position(1));
  await next.press('Enter');await settle();
  check('同一段内的两处变化可以逐字核对',await position(2)&&
    await before.locator('mark.active').textContent()==='补录'&&await after.locator('mark.active').textContent()==='核实');
  await next.press('Enter');await settle();
  const last=await offsets();
  check('下一处同步滚动两栏到尾部差异并保留按钮焦点',
    await position(3)&&await active()==='instruction-next'&&last.every((top,i)=>top>initial[i]+100));
  await capture('instruction-history-last-difference');
  await presses('Enter');
  check('末尾继续向下回到首处差异',await position(1)&&await active()==='instruction-next'&&
    (await offsets()).every((top,i)=>Math.abs(top-initial[i])<=2));
  await previous.press('Enter');await settle();
  check('首处向上循环到末尾且不改变版本与原文',await position(3)&&await active()==='instruction-previous'&&
    (await offsets()).every((top,i)=>Math.abs(top-last[i])<=2)&&await displayed(oldText,newText));
  await presses('Enter');
  for(const [width,height,theme,scale] of [[1440,900,'light','100%'],[1280,768,'dark','100%'],
    [1024,768,'light','200%'],[1024,600,'dark','200%']]){
    await sizes(width,theme,scale,height);
    const box=await dialog.evaluate(el=>{
      const rect=node=>{
        const r=node.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return {width:r.width,height:r.height,top:r.top,bottom:r.bottom,
          visible:r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1&&
            r.height>0&&r.width>0&&node.contains(hit),overflow:node.scrollWidth-node.clientWidth};
      };
      return {dialog:rect(el),panes:['before','after'].map(key=>rect(document.getElementById('instruction-'+key+'-text'))),
        controls:['close','previous','next','use'].map(key=>rect(document.getElementById('instruction-'+key))),
        root:parseFloat(getComputedStyle(document.documentElement).fontSize)};
    });
    geometry.push({width,height,theme,scale,...box});
    await capture('instruction-history-'+theme+'-'+width+'x'+height);
    check(width+'×'+height+' '+theme+' '+scale+' 两栏正文可读，切换差异、带入与关闭均可达',
      box.dialog.overflow<=1&&box.controls.every(b=>b.visible)&&
      box.panes.every(b=>b.width>100&&b.height>=box.root&&b.overflow<=1)&&await displayed(oldText,newText));
  }
  check('对照中返回后焦点回到工作指令入口，服务端版本和原文未改变',
    await close()&&same(await read(profile),third)&&posts.length===prepared);
  await sizes(1440,'light','100%',900);await open();
  await row(1).click();await settle();
  check('点击更早的版本刷新左侧内容，当前栏仍固定为 v3',await focused(1)&&await displayed(v1.prompt,newText));
  await row(2).click();await use.press('Enter');
  await editor.waitFor();await field.waitFor();
  await page.waitForFunction(()=>!state.agentOpening&&!state.agentModelLoading);await settle();
  check('带入 v2 只打开原智能体编辑器并聚焦工作指令，不自动保存',
    await dialog.isHidden()&&await active()==='agent-prompt'&&await field.inputValue()===oldText&&
    await page.evaluate(()=>state.agentDirty)&&same(await read(profile),third)&&posts.length===prepared);
  check('带入历史文字保留 v3 当前名称、用途、处理领域和模拟运行方式',
    await at('#agent-name').inputValue()===third.name&&await at('#agent-description').inputValue()===third.description&&
    await at('#agent-runtime').inputValue()==='mock'&&await at('#agent-domain').inputValue()===domain.id&&
    await at('#agent-form').getAttribute('data-revision')==='3'&&!await at('[data-instruction-test]').count());
  await capture('instruction-history-editor');
  await at('#agent-config-tab-advanced').click();await settle();
  check('普通确认配置步骤仍等待明确保存，不生成其他请求',posts.length===prepared&&await at('#agent-save').isEnabled());
  const [response]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname===profile&&r.request().method()==='POST'),
    at('#agent-save').press('Enter')
  ]);
  if(!response.ok())throw Error('带入工作指令后保存失败 '+response.status());
  await page.waitForFunction(()=>!document.getElementById('agent-dialog').open&&!state.agentSaving&&
    state.agentSavedNotice?.revision===4);
  const fourth=await read(profile),writes=posts.slice(prepared);
  check('普通保存只提交一次，基于 v3 创建 v4 并完整采用旧版原文',
    writes.length===1&&writes[0].url===profile&&writes[0].body.revision===3&&writes[0].body.prompt===oldText&&
    fourth.id===id&&fourth.revision===4&&fourth.prompt===oldText&&same(others(fourth),others(third)));
  await instructions();
  const finalHistory=await open();
  check('保存后历史保留每一次配置，v4 对照 v3，旧版没有被覆盖或去重',
    matches(finalHistory,fourth,[third,second,v1])&&same(await versions(),[3,2,1])&&await displayed(newText,oldText));
  await row(2).click();await settle();
  check('相同指令可查看两版原文，不提供无变化的差异跳转',
    await displayed(oldText,oldText)&&(await next.isHidden()||await next.isDisabled())&&
    (await previous.isHidden()||await previous.isDisabled()));
  await capture('instruction-history-identical');
  check('保存后重新对照和关闭不会重复提交',await close()&&posts.length===prepared+1&&
    await at('.agent-instructions-content').textContent()===oldText&&same(await read(history),finalHistory));
  const packet=await send('/api/tasks',{goal:'核对本周交付进度与责任人。',agent_id:id,agent_revision:4,
    request_id:crypto.randomUUID(),clear_draft:false});
  const run=packet.run.run_id;
  await page.evaluate(run=>navigate('runs',run),run);
  await page.waitForFunction(run=>state.detail?.conversation?.id===run&&!state.busy&&
    state.detail.conversation.turns[0]?.status==='SUCCEEDED'&&!state.detail.conversation.active,run,{timeout:30000});
  const snapshot=await page.evaluate(()=>state.detail.run.snapshot.agent_profile);
  check('新模拟任务使用 v4 快照，指令取自 v2，名称与处理领域沿用 v3',
    run!==first&&snapshot.id===id&&snapshot.revision===4&&snapshot.prompt===oldText&&
    snapshot.name===third.name&&snapshot.processing_domain?.id===domain.id);
  const prior=await read('/api/tasks/'+first);
  check('v1 原任务及其配置快照不变，新建和保存均无重复写入',
    same(prior.run.snapshot.agent_profile,firstTask.run.snapshot.agent_profile)&&
    prior.run.snapshot.agent_profile.revision===1&&prior.run.snapshot.agent_profile.prompt===v1.prompt&&
    same(posts.slice(prepared).map(r=>r.url),[profile,'/api/tasks']));
}).catch(error=>{console.error(error);process.exitCode=1;});
