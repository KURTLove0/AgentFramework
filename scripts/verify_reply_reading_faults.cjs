/* Real mock replies and versioned marks. Intercept response delivery to check
 * that an offline document can only be produced from the accepted preview. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyReplyCollection}=require('./reply_collection_fixture.cjs');

verifyReplyCollection('reply-reading-faults',async({
  page,at,first,second,other,source,workspace,check,settle,active,capture,open,close,fs,
  endpoint,writes,downloads
})=>{
  const merged='reply-collection',single='reply-excerpt';
  const url=mode=>mode===merged?endpoint:'/api/tasks/'+first+'/reply-excerpt';
  const field=(mode,id)=>at('#'+mode+'-'+id);
  const c=id=>field(merged,id),e=id=>field(single,id);
  const selected=()=>c('order').locator('[data-collected-run]').evaluateAll(rows=>rows.map(row=>row.dataset.collectedRun));
  const picked=()=>at('input[data-excerpt-turn]:checked').evaluateAll(rows=>rows.map(row=>Number(row.dataset.excerptTurn)));
  const order=[first,other,second];
  const marker='RejectedReadingPacket',title='本机预览草稿 OfflineTitle935';
  const sent=[],leaks=[];
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if([url(merged),url(single)].includes(path)){
      sent.push({path,method:request.method(),token:!!request.headers()['x-agent-token'],
        workspace:request.headers()['x-agent-workspace'],body:request.postDataJSON()});
    }
    if((request.url()+' '+(request.postData()||'')).includes('OfflineTitle935'))leaks.push(path);
  });
  const untouched=async mode=>{
    const f=id=>field(mode,id);
    return await f('reading').isEnabled()&&await f('preview').isEnabled()&&
      await f('html').isHidden()&&await f('download').isHidden()&&await f('copy').isHidden()&&
      await f('paper').isHidden()&&!await f('paper').locator('.reading-paper').count()&&
      !(await f('view').textContent()).includes(marker)&&!writes.length;
  };
  const once=(mode,handler)=>page.route(u=>u.pathname===url(mode),handler,{times:1});
  const submit=async(mode,action='reading')=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===url(mode)),field(mode,action).click()
    ]);
    await response.finished();await field(mode,'cancel').waitFor({state:'hidden'});await settle();
    return response;
  };
  const reject=async(mode,label,change)=>{
    const count=sent.length,delivered=downloads.length;
    await once(mode,async route=>{
      const result=await (await route.fetch()).json();
      result.sections[0].body=marker;
      change(result);
      await route.fulfill({json:result});
    });
    await submit(mode);
    const intact=mode===merged?same(await selected(),order):same(await picked(),[1,2]);
    check(label+'时拒绝预览，保留当前选择且不开放文件操作',
      intact&&sent.length===count+1&&sent.at(-1).body.format==='reading'&&
      downloads.length===delivered&&await field(mode,'error').isVisible()&&await untouched(mode));
  };
  // A response can finish despite cancellation. Keep the real service reply
  // pending until another preview or dialog has taken ownership of the UI.
  const hold=async mode=>{
    await page.evaluate(path=>{
      const original=window.fetch;
      window.fetch=async(input,options)=>{
        if(new URL(input,location.href).pathname!==path)return original(input,options);
        window.fetch=original;
        const response=await original(input,{...options,signal:undefined});
        return new Promise(resolve=>{window.releaseReading=()=>{
          delete window.releaseReading;resolve(response);
        };});
      };
    },url(mode));
    await field(mode,'reading').click();await field(mode,'cancel').waitFor();
    await page.waitForFunction(()=>!!window.releaseReading);
    return async()=>{await page.evaluate(()=>releaseReading());await settle();};
  };
  const download=async button=>{
    const [file]=await Promise.all([page.waitForEvent('download'),button.click()]);
    const content=await fs.readFile(await file.path(),'utf8');
    await settle();return content;
  };

  await open();await c('start').click();
  for(const id of order)await at('input[data-collect-run="'+id+'"]').check();
  await c('review').click();await c('reading').waitFor();
  check('真实已标记回复包含归档资料，默认不带来源且未自动提交',
    same(await selected(),order)&&await c('sources').isVisible()&&!await c('sources').isChecked()&&!sent.length);
  await once(merged,r=>r.fulfill({status:400,json:{error:'旧版本不支持阅读版 <img id=reading-error>'}}));
  const legacy=await submit(merged);
  const initial=sent[0].body;
  check('旧服务拒绝阅读版时保留原选择，不自动回退或执行错误内容',
    legacy.status()===400&&sent.length===1&&initial.format==='reading'&&!initial.sources&&
    same(initial.items.map(row=>row.run_id),order)&&await untouched(merged)&&
    !await at('#reading-error').count()&&await c('error').isVisible()&&!downloads.length);
  const fallback=await submit(merged,'preview');
  check('用户主动选择 Markdown 后使用原请求格式和服务返回的原文',
    same(sent.at(-1).body,{items:initial.items,sources:false})&&await c('html').isHidden()&&
    await c('text').textContent()===(await fallback.json()).markdown&&await c('download').isEnabled());
  await c('edit').click();
  for(const [label,change] of [
    ['旧版仅返回 Markdown',result=>{delete result.sections;delete result.format;result.markdown=marker;}],
    ['标记版本不符',result=>result.items[0].revision++],
    ['回复索引错序',result=>result.items.reverse()],
    ['章节错序',result=>result.sections.reverse()],
    ['章节缺失',result=>result.sections.pop()],
    ['正文为空',result=>result.sections[1].body=' \n'],
    ['正文混入对象',result=>result.sections[1].body={text:marker}],
    ['正文超过 4 MiB',result=>result.sections[1].body='a'.repeat(4194305)],
    ['说明结构异常',result=>result.sections[1].limitations=[{text:marker}]],
    ['章节夹带未声明字段',result=>result.sections[1].task_name=marker],
    ['来源选项被篡改',result=>result.sources=true],
    ['关闭来源后仍返回来源',result=>result.sections[1].sources=[{label:source,ref:'e1',text:marker}]]
  ])await reject(merged,label,change);
  await c('sources').check();
  await reject(merged,'引用缺少证据编号',result=>delete result.sections[1].sources[0].ref);
  await reject(merged,'来源夹带私有元数据',result=>result.sections[1].sources[0].prompt=marker);

  const sentBefore=sent.length;
  const release=await hold(merged);
  await c('reading').evaluate(el=>el.click());await c('preview').evaluate(el=>el.click());
  await settle();
  check('等待阅读版时重复激活两个预览入口也只请求一次',
    sent.length===sentBefore+1&&sent.at(-1).body.sources&&await c('html').isHidden()&&
    await c('download').isHidden()&&!downloads.length);
  await c('cancel').click();await settle();
  check('取消准备后回到阅读版入口，顺序和来源选择未丢失',
    await active()==='reply-collection-reading'&&await c('sources').isChecked()&&
    same(await selected(),order)&&await untouched(merged));
  await c('sources').uncheck();await submit(merged);await c('paper').waitFor();
  const paper=c('paper').locator('.reading-paper');
  await c('paper-title').fill(title);
  const snapshot=await paper.innerHTML();
  await release();
  check('撤销来源授权后，迟到的旧版响应不能带回引文或覆盖新标题',
    same(sent.at(-1).body,initial)&&await paper.innerHTML()===snapshot&&
    !await paper.locator('.reading-sources').count()&&await c('paper-title').inputValue()===title&&
    !downloads.length&&!writes.length);

  // Fail after the object URL exists, and retry without looking up the
  // selection again. Only the original accepted preview may be delivered.
  const beforeDownload=sent.length;
  await page.evaluate(()=>{
    const click=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){
      if(this.download!=='marked-replies.html')return click.call(this);
      HTMLAnchorElement.prototype.click=click;
      throw new Error('浏览器拒绝下载');
    };
  });
  await c('html').click();await c('error').waitFor();await settle();
  check('下载失败保留标题和整份预览，清除临时下载链接并允许原地重试',
    await c('html').isEnabled()&&await paper.innerHTML()===snapshot&&
    await c('paper-title').inputValue()===title&&!await at('a[download="marked-replies.html"]').count()&&
    !downloads.length&&sent.length===beforeDownload);
  await capture('reading-download-retry');
  const html=await download(c('html'));
  const matches=await page.evaluate(({html,snapshot})=>{
    const doc=new DOMParser().parseFromString(html,'text/html');
    return doc.querySelector('.reading-paper')?.innerHTML===snapshot&&!doc.querySelector('.reading-sources');
  },{html,snapshot});
  check('重试下载只输出已核对的预览，不重新请求、添加来源或携带临时错误',
    matches&&html.includes(title)&&!html.includes('浏览器拒绝下载')&&same(downloads,['marked-replies.html'])&&
    sent.length===beforeDownload&&!leaks.length);
  await c('edit').click();

  const token=await page.evaluate(()=>state.meta.csrf_token);
  const changeMark=async(revision,marked)=>{
    const response=await page.context().request.post(new URL('/api/tasks/'+other+'/reply-marks',page.url()).href,{
      headers:{'X-Agent-Workspace':workspace,'X-Agent-Token':token},data:{number:1,run_id:other,revision,marked}
    });
    if(!response.ok())throw Error('Cannot update independent mark: '+response.status());
    return (await response.json()).mark.revision;
  };
  const removed=await changeMark(initial.items[1].revision,false);
  await changeMark(removed,true);
  const stale=await submit(merged);
  const invalid=c('order').locator('[aria-invalid="true"]');
  check('另一端撤标又重标后真实服务返回 409，仅指示过期项，不复用旧预览或跳过该条',
    stale.status()===409&&(await stale.json()).item_position===2&&await invalid.count()===1&&
    await invalid.getAttribute('data-collected-run')===other&&same(sent.at(-1).body,initial)&&
    same(await selected(),order)&&await untouched(merged)&&downloads.length===1);
  await capture('reading-conflict');
  await invalid.locator('[data-collect-move="remove"]').click();
  await submit(merged);await c('paper').waitFor();
  check('手动移出后重试只保留两条有效回复，顺序未变',
    same(sent.at(-1).body.items,[initial.items[0],initial.items[2]])&&
    await paper.locator('.reading-entry').count()===2&&!await invalid.count()&&!writes.length);
  await close();

  await page.evaluate(id=>navigate('runs',id),first);
  await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id&&
    state.detail.conversation.turns.length===3,first);
  const choose=async()=>{
    if(!await at('#task-export-open').isVisible())await at('#task-actions-toggle').click();
    await at('#task-export-open').press('Enter');await at('#task-export-excerpt').press('Enter');
    await e('reading').waitFor();await settle();
  };
  await choose();
  await reject(single,'单任务返回其他任务编号',result=>result.task_id=other);
  await reject(single,'单任务执行版本不符',result=>result.items[0].checkpoint_version++);
  await reject(single,'单任务伪造原轮次标题',result=>result.sections[1].heading='第 9 轮回复');
  await reject(single,'单任务未选来源却夹带引文',result=>result.sections[0].sources=[{label:'A',ref:'B',text:marker}]);
  await page.evaluate(()=>{document.getElementById('reply-reading-style').id='unavailable-reading-style';});
  try{
    await submit(single);
    check('缺少阅读版样式时提示用户，仍可使用原有 Markdown 预览',
      await e('error').isVisible()&&await untouched(single)&&same(await picked(),[1,2]));
  }finally{
    await page.evaluate(()=>{document.getElementById('unavailable-reading-style').id='reply-reading-style';});
  }
  const releaseSingle=await hold(single);
  await e('cancel').click();await e('latest').click();
  const markdown=await submit(single,'preview'),raw=(await markdown.json()).markdown;
  await releaseSingle();
  check('切换到末轮 Markdown 后，较早的阅读版结果不能替换原文或打开 HTML 下载',
    same(await picked(),[3])&&await e('text').textContent()===raw&&await e('paper').isHidden()&&
    await e('html').isHidden()&&!Object.hasOwn(sent.at(-1).body,'format'));
  const file=await download(e('download'));
  check('旧版下载保持原有文件名和逐字 Markdown 内容',file===raw&&
    same(downloads,['marked-replies.html','selected-replies.md']));
  await e('edit').click();
  const releaseClosed=await hold(single);
  await at('#reply-excerpt-view [data-close]').click();
  await at('#task-export-dialog').waitFor({state:'hidden'});await settle();
  await choose();await submit(single);await e('paper').waitFor();
  const reopened=await e('paper').innerHTML();
  await releaseClosed();
  check('关闭旧窗口再重新导出，迟到的单轮结果不能覆盖新窗口里两轮预览',
    same(await picked(),[1,2])&&await e('paper').innerHTML()===reopened&&
    await e('paper').locator('.reading-entry').count()===2&&await e('html').isVisible());
  await at('#reply-excerpt-view [data-close]').click();await settle();
  check('所有预览都限定当前空间与会话，无额外标记写入、自动下载或本机标题外传',
    sent.every(row=>row.method==='POST'&&row.token&&row.workspace===workspace)&&
    !leaks.length&&!writes.length&&downloads.length===2&&await page.evaluate(()=>
      !JSON.stringify([location.href,history.state,sessionStorage,localStorage]).includes('OfflineTitle935')));
}).catch(error=>{console.error(error);process.exitCode=1;});
