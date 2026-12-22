/* A real conversation and an archived, source-grounded reply in a disposable workspace. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');
const {setTimeout:delay}=require('node:timers/promises');

function verifyReplyCollection(name,run){
  return verifyQueuedMessages(name,async env=>{
    const {page,at,first,append,waitForCompletedTurn,gate,fs,settle}=env;
    const title='交付计划 · 内部任务名',archivedTitle='归档记录 · 内部任务名';
    const unique='签收期限',message='核对'+unique+' <img id=collection-markup src=x> 📦\n'+'WMS-2026-'.repeat(32);
    const skipped='未标记的采购成本估算',question='内部问题编号 C14 签收流程';
    await fs.writeFile(gate,'ready');
    await append(message);await waitForCompletedTurn(2);
    await append(skipped);await waitForCompletedTurn(3);
    // The regular offline conversation has no citations. A knowledge-answer
    // run exercises the real search, read and verification pipeline as well.
    const {other,source}=await page.evaluate(async({first,title,question})=>{
      const task='/api/tasks/'+first;
      const {conversation}=await api(task);
      await api(task+'/name',{name:title,revision:0});
      for(const {number,run_id} of conversation.turns.slice(0,2))
        await api(task+'/reply-marks',{number,run_id,revision:0,marked:true});
      const source=await api('/api/knowledge/assets',{kind:'KNOWLEDGE',title:'签收流程',
        content:{text:'签收流程需先核对收件人。\n完成后保留签收凭证。'},source_uri:'https://example.invalid/checklist',
        source_version:'1',visibility:'PROJECT',effective_at:Date.now()/1000-3600,effective_until:Date.now()/1000+86400});
      for(const action of ['review','publish'])
        await api('/api/knowledge/assets/'+source.ref+'/'+action,{});
      const {run}=await api('/api/runs',{domain_pack_ref:'knowledge-answer@1.0.0',runtime:'mock',goal:question,start:true});
      return {other:run.run_id,source:source.ref};
    },{first,title,question});
    const deadline=Date.now()+30000;
    while(true){
      const {status,active}=await page.evaluate(async id=>{
        const {run,job}=await api('/api/tasks/'+id);
        return {status:run.status,active:job?.active};
      },other);
      if(status==='SUCCEEDED'&&!active)break;
      if(Date.now()>deadline)throw Error('Knowledge reply did not finish: '+status);
      await delay(150);
    }
    const {turns,omitted,workspace}=await page.evaluate(async({first,other,archivedTitle})=>{
      const task='/api/tasks/'+other;
      await api(task+'/name',{name:archivedTitle,revision:0});
      await api(task+'/reply-marks',{number:1,run_id:other,revision:0,marked:true});
      await api(task+'/archive',{archived:true,revision:0});
      const regular=(await api('/api/tasks/'+first)).conversation.turns;
      const archived=(await api(task)).conversation.turns[0];
      navigate('runs');
      return {turns:[...regular.slice(0,2),archived],omitted:regular[2].run_id,workspace:state.workspaceId};
    },{first,other,archivedTitle});
    await page.waitForFunction(()=>state.view==='runs'&&!state.selected&&!state.busy&&!runHistoryState().pending);
    const second=turns[1].run_id,marked=[other,second,first];
    const path='/api/reply-library',endpoint=path+'/excerpt';
    const field=name=>at('#reply-library-'+name),dialog=field('dialog'),results=field('results');
    const opener=at('#run-reply-library'),search=field('search'),visibility=field('visibility');
    const rows=()=>results.locator('[data-reply-open]:visible,input[data-collect-run]:visible')
      .evaluateAll(nodes=>nodes.map(el=>el.dataset.replyOpen||el.dataset.collectRun));
    const writes=[],previews=[],downloads=[];
    page.on('request',request=>{
      const url=new URL(request.url());
      if(url.pathname.endsWith('/reply-marks')&&request.method()==='POST')
        writes.push({path:url.pathname,body:request.postDataJSON()});
      if(url.pathname===endpoint)previews.push({method:request.method(),
        workspace:request.headers()['x-agent-workspace'],body:request.postDataJSON()});
    });
    page.on('download',file=>downloads.push(file.suggestedFilename()));
    const read=async action=>{
      const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path),action()]);
      await response.finished();await settle();
    };
    const submit=async value=>{await search.fill(value);await read(()=>search.press('Enter'));};
    const scope=value=>read(()=>visibility.selectOption(value,{force:true}));
    const open=()=>read(()=>opener.press('Enter'));
    const close=async()=>{
      await dialog.locator('[data-close]:visible').click();
      await dialog.waitFor({state:'hidden'});await settle();
    };
    await opener.waitFor();await settle();
    await run({...env,workspace,marked,other,second,turns,omitted,title,archivedTitle,unique,message,skipped,
      question,source,path,endpoint,field,dialog,results,opener,search,visibility,rows,read,submit,scope,open,
      close,writes,previews,downloads});
  });
}

async function checkListLayout({sizes,geometry,capture,dialog,check},prefix,stage,label){
  for(const [width,height,theme,scale] of [[1440,900,'light','100%'],[1024,600,'dark','200%'],[1280,768,'light','150%']]){
   await sizes(width,theme,scale,height);
   const metrics=await dialog.evaluate(d=>{
    const body=d.querySelector('#reply-lists-body'),footer=d.querySelector('#reply-lists-view footer');
    const visible=[d,...d.querySelectorAll('button,li,label,.toolbar,.dialog-foot,.dialog-body,.dialog-head')].filter(el=>el.getClientRects().length);
    const controls=visible.filter(el=>!body.contains(el));
    const inside=controls.every(el=>{
     const b=el.getBoundingClientRect();
     return b.left>=-1&&b.right<=innerWidth+1&&b.top>=-1&&b.bottom<=innerHeight+1;
    });
    const root=document.documentElement;
    return {inside,bodyHeight:body.clientHeight,applied:root.dataset.theme,root:parseFloat(getComputedStyle(root).fontSize),
     overlap:body.getBoundingClientRect().bottom>footer.getBoundingClientRect().top+1,
     overflow:visible.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName)};
   });
   geometry.push({stage,width,height,theme,scale,...metrics});
   if(width!==1280)await capture(prefix+'-'+stage+'-'+width);
   const valid=metrics.inside&&!metrics.overlap&&metrics.bodyHeight>=100&&!metrics.overflow.length&&
    metrics.applied===theme&&metrics.root===16*parseInt(scale,10)/100;
   if(!valid)console.error(geometry.at(-1));
   check(label+' '+width+'×'+height+' '+scale+' 操作区可见，列表可滚动且无横向溢出',valid);
  }
  await sizes(1440,'light','100%',900);
}

module.exports={verifyReplyCollection,checkListLayout};
