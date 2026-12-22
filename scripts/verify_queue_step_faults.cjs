/* Explicitly hold the queue while other tabs edit or consume its head. */
'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('queue-step-faults',async({
  page,at,first,endpoint,append,refreshChat,waitForCompletedTurn,check,settle,editor,capture,sizes,active,fs,gate
})=>{
  const task='/api/tasks/'+first,path=task+'/queue',step=path+'/next';
  const field=name=>at('#task-queue-'+name),open=field('open'),dialog=field('dialog'),next=field('next');
  const inspect=field('check'),toggle=field('toggle'),text=field('text'),refresh=field('refresh');
  const draft='另外一份尚未发出的追问 📦',prefix='试验单号-22539-',content=n=>prefix+'第 '+n+' 轮请核对签收记录。';
  const {workspace,token}=await page.evaluate(()=>({workspace:state.workspaceId,token:state.meta.csrf_token}));
  const peer=async(route=path,data)=>{
    const response=await page.context().request.fetch(new URL(route,page.url()).href,{
      headers:{'X-Agent-Token':token,'X-Agent-Workspace':workspace},method:data?'POST':'GET',data
    });
    if(!response.ok())throw Error(route+' returned '+response.status());
    return response.json();
  };
  const single=data=>{
    const {number,run_id,edit_revision}=data.queued[0];
    return {request_id:randomUUID(),revision:data.revision,number,run_id,edit_revision};
  };
  const once=(path,handle)=>page.route(url=>url.pathname===path,handle,{times:1});
  const response=(route,method='GET')=>page.waitForResponse(r=>new URL(r.url()).pathname===route&&r.request().method()===method);
  const request=async(button,route,method='GET')=>{
    const [res]=await Promise.all([response(route,method),button.press('Enter')]);
    await res.finished();await settle();
    return res;
  };
  const ready=async()=>{
    await page.waitForFunction(first=>state.detail?.conversation?.id===first&&!state.busy&&!state.detail.conversation.active,first);
    await open.waitFor();await settle();
  };
  const closed=async()=>{await dialog.waitFor({state:'hidden'});await settle();};
  const displayed=async(button=open)=>{
    const res=await request(button,path);
    await at('#task-queue-next:enabled').waitFor();await settle();
    return res.json();
  };
  const stored=id=>page.evaluate(id=>JSON.stringify(sessionStorage).includes(id),id);
  const blocked=async button=>await button.isHidden()||await button.isDisabled();
  const uncertain=async()=>await dialog.isVisible()&&await blocked(next)&&await blocked(toggle)&&
    await inspect.isEnabled()&&await inspect.isVisible()&&await stored(posts.at(-1).request_id);
  const posts=[],lookups=[],unexpected=[];
  await sizes(1280,'light','100%',800);
  const empty=await peer();
  await peer(path,{paused:true,revision:empty.revision,request_id:randomUUID()});
  await fs.writeFile(gate,'open');
  for(let n=2;n<=7;n++)await append(content(n));
  await refreshChat();await ready();
  await editor.fill(draft);await page.waitForFunction(()=>readChatDraft().sharedSaved);
  page.on('request',req=>{
    const {pathname,search}=new URL(req.url()),h=req.headers();
    if(pathname===step||pathname.startsWith(step+'/')){
      if(h['x-agent-workspace']!==workspace||h['x-agent-token']!==token||search)unexpected.push('scope');
      if(req.method()==='POST'&&pathname===step)posts.push(req.postDataJSON());
      else if(req.method()==='GET')lookups.push(pathname);
      else unexpected.push(pathname);
    }else if(req.method()==='POST')unexpected.push(pathname);
  });
  const lookup=()=>step+'/'+posts.at(-1).request_id;
  const lose=async commit=>{
    let result;
    await once(step,async route=>{
      if(commit)result=await (await route.fetch()).json();
      await route.abort('failed');
    });
    await Promise.all([page.waitForEvent('requestfailed',req=>new URL(req.url()).pathname===step),
      next.evaluate(el=>{el.click();el.click();})]);
    await at('#task-queue-check:enabled').waitFor();await settle();
    return result;
  };
  const initial=await displayed();
  check('同一任务预先暂停六条消息，首轮已有答复',initial.paused&&initial.queued.length===6&&
    await text.textContent()===content(2)&&await editor.inputValue()===draft);
  const accepted=await lose(true);
  check('服务已受理但响应丢失，连点只提交首条一次，等待核对',
    accepted.receipt.number===2&&posts.length===1&&await uncertain()&&accepted.paused&&accepted.queued.length===5);
  check('浏览器恢复记录仅有请求与队首身份，消息正文未写入恢复记录或地址',
    !page.url().includes(prefix)&&await page.evaluate(({body,prefix})=>{
      const data=Object.values(sessionStorage).find(value=>value.includes(body.request_id));
      return data&&JSON.stringify(JSON.parse(data))===JSON.stringify(body)&&!data.includes(prefix)&&
        !JSON.stringify([sessionStorage,localStorage]).includes(prefix);
    },{body:posts[0],prefix}));
  await waitForCompletedTurn(2);
  await once(lookup(),async route=>{
    const data=await (await route.fetch()).json();
    await route.fulfill({json:{...data,receipt:{...data.receipt,run_id:initial.queued[1].run_id}}});
  });
  await request(inspect,lookup());
  check('错误的运行编号不能确认上次操作，也不允许继续处理队首',
    await uncertain()&&posts.length===1&&lookups.length===1&&await active()==='task-queue-check');
  await capture('step-uncertain');
  await page.reload();await ready();
  check('刷新页面仍提示核对，下一条草稿保留',/核对/.test(await open.innerText())&&await editor.inputValue()===draft);
  await request(open,lookup());await closed();
  const after=await peer();
  check('重开自动只读核对，仅第二轮获准执行，下一条仍暂停',
    posts.length===1&&same(lookups,[lookup(),lookup()])&&same(after.queued,initial.queued.slice(1))&&after.paused&&
    !await stored(posts[0].request_id)&&await active()==='task-queue-open');

  await displayed();await lose(false);
  const missed=posts.at(-1);
  check('请求未送到服务时也不会自动重发',posts.length===2&&await uncertain()&&same(after,await peer()));
  await once(lookup(),async route=>{
    const data=await (await route.fetch()).json();
    data.queued[0].edit_revision++;
    await route.fulfill({json:data});
  });
  await request(inspect,lookup());
  check('回执为空但首条编辑版本错误，不开放原编号重试',await uncertain()&&posts.length===2);
  await request(inspect,lookup());
  await at('#task-queue-next:enabled').waitFor();
  check('首条与版本一致才可明确重试，全队恢复按钮保持隐藏',
    (await next.innerText()).includes('原编号')&&await toggle.isHidden()&&await inspect.isVisible()&&
    await text.textContent()===content(3)&&posts.length===2&&await stored(missed.request_id));
  await capture('step-retry');
  const retry=await request(next,step,'POST');await closed();await waitForCompletedTurn(3);await refreshChat();
  check('手动重试沿用全部原参数，第三轮仅创建一次',retry.ok()&&posts.length===3&&same(posts[2],missed)&&
    !await stored(missed.request_id)&&same((await peer()).queued,initial.queued.slice(2)));

  const beforeEdit=await displayed(),revised=content(4)+' 补充件数。';
  await once(step,async route=>{
    await peer(endpoint+'/4/edit',{content:revised,revision:0,request_id:randomUUID()});
    await route.continue();
  });
  const editConflict=await request(next,step,'POST');
  check('另一页提前修改队首，旧正文不能获准执行',
    editConflict.status()===409&&await blocked(next)&&await blocked(toggle)&&
    await field('error').isVisible()&&posts[3].revision===beforeEdit.revision&&posts.length===4);
  await capture('step-conflict');
  const beforeCancel=await displayed(refresh);
  check('重新读取显示修订全文和原队首编号，等待再次确认',
    beforeCancel.queued[0].number===4&&await text.textContent()===revised&&beforeCancel.queued[0].edit_revision===1);
  await once(step,async route=>{
    await peer(endpoint+'/4/cancel',{revision:beforeCancel.revision});
    await route.continue();
  });
  const cancelled=await request(next,step,'POST');
  check('取消队首后旧提交不会自动选中下一轮',cancelled.status()===409&&
    posts[4].edit_revision===1&&posts[4].number===4&&await blocked(next)&&
    (await peer()).queued[0].number===5&&posts.length===5);

  const race=await displayed(refresh);
  await once(step,async route=>{
    await peer(step,single(race));
    await route.continue();
  });
  const conflict=await request(next,step,'POST');await waitForCompletedTurn(5);
  const current=await peer();
  check('两页同时处理同一条，仅先到的请求获准，队列仍暂停',
    conflict.status()===409&&posts.length===6&&posts[5].number===5&&current.paused&&
    same(current.queued,initial.queued.slice(4)));
  await displayed(refresh);await lose(false);
  const absent=posts.at(-1);
  await peer(endpoint+'/6/cancel',{revision:current.revision});
  await request(inspect,lookup());
  check('失联后版本已变化，清除旧请求，重新展示最新首条且不代为执行',
    await text.textContent()===content(7)&&!await stored(absent.request_id)&&await inspect.isHidden()&&
    posts.length===7&&(await peer()).queued.length===1);
  const latest=await peer(task);
  check('真实运行只包含首轮和明确处理的三条，撤销与暂留消息从未创建执行记录',
    same(latest.conversation.turns.map(t=>t.status),['SUCCEEDED','SUCCEEDED','SUCCEEDED','CANCELLED','SUCCEEDED','CANCELLED','QUEUED'])&&
    latest.conversation.turns.filter(t=>[4,6,7].includes(t.number)).every(t=>t.checkpoint_version===null)&&
    latest.conversation.queue_paused&&!latest.conversation.active);
  check('七次尝试均为单条操作，核对使用原编号，未恢复全队或发送草稿',
    !unexpected.length&&posts.every(body=>same(Object.keys(body).sort(),['edit_revision','number','request_id','revision','run_id']))&&
    lookups.every(url=>posts.some(body=>url===step+'/'+body.request_id))&&await editor.inputValue()===draft);
}).catch(error=>{console.error(error);process.exitCode=1;});
