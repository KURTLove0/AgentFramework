'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright'),{waitFor}=require('./browser_poll.cjs');
const base=process.env.CHAT_DRAFT_URL,out=process.env.CHAT_DRAFT_OUTPUT;if(!base||!out)throw Error('Use the chat-drafts fixture.');fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),a=await context.newPage(),b=await context.newPage(),checks=[],errors=[],posts=[],layouts=[],storageLayouts=[];let leavePrompts=0,release,dismissLeave=false;
 for(const page of [a,b]){
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',async d=>{
   assert.equal(d.type(),'beforeunload');
   leavePrompts++;
   if(page===a&&dismissLeave){await d.dismiss();dismissLeave=false;}
   else await d.accept();
  });
  page.on('request',r=>{if(r.method()==='POST'&&/\/api\/tasks\/[^/]+\/messages$/.test(new URL(r.url()).pathname))posts.push(r.postDataJSON());});
 }
 const call=(page,url,data)=>page.evaluate(({url,data})=>api(url,data),{url,data}),pass=s=>{checks.push(s);console.log('PASS '+s);};
 const nav=async(page,id)=>{await page.goto(base+'#/workbench/'+id);await page.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,id);await page.locator('#task-chat-input').waitFor();};
 const saved=page=>page.waitForFunction(()=>readChatDraft()?.sharedSaved&&!readChatDraft()?.saving);
 const text=page=>page.locator('#task-chat-input').inputValue(),shared=page=>page.evaluate(()=>readSharedChatDraft(taskChatScope()).text);
 const review=async page=>{await page.locator('#chat-draft-status [data-chat-draft-review]').click();await page.locator('#chat-draft-dialog[open]').waitFor();};
 const reload=async page=>{await page.reload();await page.waitForFunction(()=>state.connected&&!state.busy);await page.locator('#task-chat-input').waitFor();};
 try{
  for(const page of [a,b]){
   await page.goto(base);
   await page.waitForFunction(()=>state.connected&&!state.busy);
  }
  const definition=(await call(a,'/api/agent-definition-default?domain=general-assistant@1.0.0')).definition;
  const agent=await call(a,'/api/agents',{name:'草稿恢复助手',description:'合成消息草稿验收',runtime:'mock',model:'builtin',options:{},prompt:'按要求整理结果。',skills:[],mcp_servers:[],definition,revision:0});
  const start=async goal=>{
   const d=await call(a,'/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,request_id:'draft-'+Date.now()});
   await waitFor(async()=>{
    const {conversation}=await call(a,'/api/tasks/'+d.run.run_id);
    return conversation.status==='SUCCEEDED'&&!conversation.active;
   },'Task did not complete');
   return d.run.run_id;
  };
  const root=await start('验证未发送消息的多个副本');await nav(a,root);await nav(b,root);
  await a.locator('#task-chat-input').fill('甲页独立输入');await saved(a);await b.locator('#task-chat-input').fill('乙页独立输入');await b.getByText('另一页面有不同草稿，本页输入已保留，请核对后保存。',{exact:true}).waitFor();
  assert.equal(await shared(a),'甲页独立输入');await reload(a);await reload(b);assert.equal(await text(a),'甲页独立输入');assert.equal(await text(b),'乙页独立输入');assert.equal(posts.length,0);pass('两个标签页刷新后分别恢复自己的输入，冲突不会自动覆盖共享副本或发送消息');

  await review(b);assert.equal(await b.locator('#chat-draft-local').inputValue(),'乙页独立输入');assert.equal(await b.locator('#chat-draft-remote').inputValue(),'甲页独立输入');
  await a.locator('#task-chat-input').fill('甲页核对后的新内容');await saved(a);await b.locator('#chat-draft-save').click();await b.getByText('共享草稿又有更新，请重新核对；本页输入没有覆盖它。',{exact:true}).waitFor();assert.equal(await shared(b),'甲页核对后的新内容');
  await b.locator('#chat-draft-dialog [data-chat-draft-review]').click();await b.locator('#chat-draft-save').click();await b.locator('#chat-draft-dialog').waitFor({state:'hidden'});assert.equal(await shared(b),'乙页独立输入');assert.equal(await text(a),'甲页核对后的新内容');assert.equal(posts.length,0);pass('核对窗口固定展示两份内容，更新期间拒绝旧确认，重新核对后才保存本页草稿');

  await review(a);await a.locator('#chat-draft-adopt').click();await a.locator('#chat-draft-dialog').waitFor({state:'hidden'});assert.equal(await text(a),'乙页独立输入');assert.equal(await text(b),'乙页独立输入');assert.equal(posts.length,0);pass('明确采用共享草稿只替换本标签页输入，不自动发送');

  await a.locator('#task-chat-input').fill('本次发送的原文字');await saved(a);await b.waitForFunction(()=>readChatDraft()?.conflict);await review(b);await b.locator('#chat-draft-adopt').click();
  let accepted;const submitted=new Promise(resolve=>accepted=resolve),gate=new Promise(resolve=>release=resolve);await a.route(base+'/api/tasks/'+root+'/messages',async route=>{const response=await route.fetch();assert.equal(response.status(),202);accepted();await gate;await route.fulfill({response});});
  await a.locator('#task-chat-form button[type=submit]').click();await submitted;await b.locator('#task-chat-input').fill('另一页在发送期间的新要求');await saved(b);release();release=null;
  await a.waitForFunction(()=>!taskMessagePending());await a.unroute(base+'/api/tasks/'+root+'/messages');assert.equal(await text(a),'');assert.equal(await shared(a),'另一页在发送期间的新要求');await reload(a);assert.equal(await text(a),'');assert.equal(await text(b),'另一页在发送期间的新要求');assert.equal(posts.length,1);pass('发送回执到达只清理本页原输入，另一页后来保存的草稿和刷新恢复均保留');

  const next=await start('存储失败时保留未发送内容');await nav(a,next);
  await a.evaluate(()=>{const original=Storage.prototype.setItem;window.restoreDraftStorage=()=>Storage.prototype.setItem=original;Storage.prototype.setItem=function(key,value){if(key.startsWith('task-chat-tab:')||key.startsWith('task-chat-draft:v2:'))throw new DOMException('fixture quota','QuotaExceededError');return original.call(this,key,value);};});
  await a.locator('#task-chat-input').fill('存储失败仍需保留 <文字> 与换行\n第二行');await a.getByText('浏览器暂时无法保存草稿，请保留本页并复制输入。',{exact:true}).waitFor();assert.equal(await text(a),'存储失败仍需保留 <文字> 与换行\n第二行');
  await context.grantPermissions(['clipboard-read','clipboard-write']);await a.locator('[data-chat-draft-copy]').click();assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),await text(a));
  await a.evaluate(()=>window.restoreDraftStorage());await a.locator('[data-chat-draft-retry]').click();await saved(a);await reload(a);assert.equal(await text(a),'存储失败仍需保留 <文字> 与换行\n第二行');assert.equal(posts.length,1);pass('浏览器写入失败时明确提示并可复制，恢复后重试保存与刷新继续保留原输入');

  await a.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('task-chat-draft:v2:'))throw new DOMException('fixture shared quota','QuotaExceededError');return original.call(this,key,value);};});
  await a.locator('#task-chat-input').fill('仅标签页保存的后续输入');await a.waitForFunction(()=>readChatDraft()?.tabSaved&&!readChatDraft()?.sharedSaved&&!readChatDraft()?.saving);await reload(a);assert.equal(await text(a),'仅标签页保存的后续输入');await a.getByText('本页草稿已恢复，尚未保存到共享副本。可重试保存或复制备份。',{exact:true}).waitFor();await a.locator('[data-chat-draft-retry]').click();await saved(a);pass('只保存到标签页的输入刷新后明确显示待保存，并可重试更新共享副本');
  await nav(b,next);await a.locator('#task-chat-input').evaluate(el=>{el.focus();el.setSelectionRange(3,3);window.draftInput=el;});await b.locator('#task-chat-input').fill('另一页的可核对内容');await saved(b);await a.waitForFunction(()=>readChatDraft()?.conflict);
  assert(await a.evaluate(()=>document.activeElement===window.draftInput&&document.getElementById('task-chat-input')===window.draftInput&&window.draftInput.selectionStart===3));await review(a);
  for(const theme of ['light','dark'])for(const width of [1440,1024,375,320]){
   await a.setViewportSize({width,height:width<600?900:1000});await a.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
   const bounds=await a.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const dialog=document.querySelector('#chat-draft-dialog'),save=document.querySelector('#chat-draft-save').getBoundingClientRect();return {overflow:document.documentElement.scrollWidth>innerWidth||dialog.scrollWidth>dialog.clientWidth,save:{top:save.top,bottom:save.bottom,height:save.height},height:innerHeight};});assert(!bounds.overflow);assert(bounds.save.height>=44&&bounds.save.top>=0&&bounds.save.bottom<=bounds.height);layouts.push({theme,width,...bounds});await a.screenshot({path:path.join(out,'draft-review-'+theme+'-'+width+'.png'),animations:'disabled'});
  }
  await a.keyboard.press('Escape');assert.equal(await text(a),'仅标签页保存的后续输入');pass('另一页面更新不移动本页输入焦点，核对窗口在桌面及窄屏深浅主题下可读可操作');

  const legacy=await start('旧版消息草稿恢复');
  await a.evaluate(id=>{const input=document.querySelector('#task-chat-input');window.oldDraftInput=input;input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));input.value+='（输入法未结束）';window.oldDraftText=input.value;input.dispatchEvent(new Event('input',{bubbles:true}));navigate('workbench',id);},legacy);
  await a.waitForFunction(id=>state.detail?.conversation?.id===id&&!state.busy,legacy);
  const original=await a.evaluate(async()=>{window.oldDraftInput.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));await sendTaskMessage();return window.oldDraftText;});
  assert.equal(posts.length,1);assert.equal(await text(a),'');await nav(a,next);assert.equal(await text(a),original);pass('输入法组合期间切换任务，原输入单独恢复且不会发送到新任务');
  await nav(a,legacy);await a.evaluate(()=>{const scope=taskChatScope();sessionStorage.removeItem(chatDraftTabKey(scope));localStorage.removeItem(chatDraftSharedKey(scope));localStorage.setItem('task-chat-draft:'+scope,'旧版未发送文字');});await reload(a);assert.equal(await text(a),'旧版未发送文字');assert(await a.evaluate(()=>localStorage.getItem(chatDraftSharedKey(taskChatScope()))===null));await a.locator('#task-chat-input').fill('旧版未发送文字，继续编辑');await saved(a);await reload(a);assert.equal(await text(a),'旧版未发送文字，继续编辑');assert.equal(posts.length,1);pass('旧版纯文本草稿按原文恢复，继续编辑后保存为新格式，恢复过程不自动发送');
  await a.setViewportSize({width:1440,height:1000});const fallback=await start('标签页写入失败后的刷新恢复');await nav(a,fallback);await a.locator('#task-chat-input').fill('标签页原有输入');await saved(a);
  const failTab=async(remove=false)=>a.evaluate(remove=>{const set=Storage.prototype.setItem,drop=Storage.prototype.removeItem;window.restoreTabStorage=()=>{Storage.prototype.setItem=set;Storage.prototype.removeItem=drop;};Storage.prototype.setItem=function(key,value){if(key.startsWith('task-chat-tab:'))throw new DOMException('fixture tab quota','QuotaExceededError');return set.call(this,key,value);};Storage.prototype.removeItem=function(key){if(remove&&key.startsWith('task-chat-tab:'))throw new DOMException('fixture tab cleanup','SecurityError');return drop.call(this,key);};},remove);
  await failTab();await a.locator('#task-chat-input').fill('共享保存成功后的新输入');await saved(a);await a.getByText('草稿已保存到本机，但标签页副本暂不可用。刷新将读取共享草稿。',{exact:true}).waitFor();assert(await a.evaluate(()=>sessionStorage.getItem(chatDraftTabKey(taskChatScope()))===null));await reload(a);assert.equal(await text(a),'共享保存成功后的新输入');assert.equal(posts.length,1);
  pass('标签页写入失败而共享保存成功时，移除旧标签页副本，当前页面刷新恢复新输入');
  await failTab();await a.locator('#task-chat-form button[type=submit]').click();await a.waitForFunction(()=>!taskMessagePending()&&readChatDraft()?.sharedSaved&&!readChatDraft()?.saving);assert.equal(await text(a),'');await reload(a);assert.equal(await text(a),'');assert.equal(posts.length,2);
  pass('发送成功后的空草稿也能在标签页写入失败时刷新恢复，不重新出现已发送的内容');
  await a.locator('#task-chat-input').fill('本页待替换的旧输入');await saved(a);await nav(b,fallback);await b.locator('#task-chat-input').fill('明确采用的共享输入');await saved(b);await a.waitForFunction(()=>readChatDraft()?.conflict);await review(a);await failTab();const stamp=await a.evaluate(()=>readSharedChatDraft(taskChatScope()).token);await a.locator('#chat-draft-adopt').click();await a.locator('#chat-draft-dialog').waitFor({state:'hidden'});assert.equal(await text(a),'明确采用的共享输入');await reload(a);assert.equal(await text(a),'明确采用的共享输入');assert.equal(await a.evaluate(()=>readSharedChatDraft(taskChatScope()).token),stamp);assert.equal(posts.length,2);
  pass('采用已核对的共享草稿遇到标签页写入失败时，刷新不恢复已被替换的旧文字，也不写入或发送共享内容');
  await failTab(true);await a.locator('#task-chat-form button[type=submit]').click();await a.waitForFunction(()=>!taskMessagePending()&&readChatDraft()?.sharedSaved&&!readChatDraft()?.saving);assert.equal(await text(a),'');assert.equal(await shared(a),'');await a.getByText('草稿已保存到本机，但标签页旧副本无法清理。刷新可能恢复旧输入，请先核对或复制。',{exact:true}).waitFor();assert.equal(posts.length,3);
  await a.waitForFunction(()=>state.detail?.conversation?.status==='SUCCEEDED'&&!state.detail.conversation.active&&!state.busy);
  await a.evaluate(()=>document.styleSheets[0].insertRule('#chat-draft-status p,#chat-draft-status button{font-size:28px!important}',0));
  for(const theme of ['light','dark']){
   await a.setViewportSize({width:1024,height:900});await a.evaluate(async theme=>{document.documentElement.dataset.theme=theme;await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));},theme);const retry=a.locator('#chat-draft-status [data-chat-draft-retry]');await retry.scrollIntoViewIfNeeded();const bounds=await retry.evaluate(el=>{const r=el.getBoundingClientRect();return {font:parseFloat(getComputedStyle(el).fontSize),left:r.left,right:r.right,top:r.top,bottom:r.bottom,overflow:document.documentElement.scrollWidth>innerWidth};});assert(bounds.font===28&&!bounds.overflow&&bounds.left>=0&&bounds.right<=1025&&bounds.top>=0&&bounds.bottom<=900,JSON.stringify(bounds));storageLayouts.push({theme,width:1024,scale:2,bounds});await a.screenshot({path:path.join(out,'draft-tab-cleanup-'+theme+'.png'),animations:'disabled'});
  }
  // The browser should cancel this reload. Wait for the prompt to be dismissed,
  // not for a navigation which must never commit.
  dismissLeave=true;const prompts=leavePrompts;
  await a.evaluate(()=>setTimeout(()=>location.reload(),0));
  await waitFor(()=>!dismissLeave,'Missing beforeunload protection for an uncleared draft',{timeoutMs:5000});
  assert.equal(leavePrompts,prompts+1);assert.equal(await text(a),'');
  assert(await a.evaluate(()=>readChatDraft().tabCleanupError));
  await a.evaluate(()=>window.restoreTabStorage());
  await a.locator('#chat-draft-status [data-chat-draft-retry]').click();
  await saved(a);await reload(a);assert.equal(await text(a),'');assert.equal(posts.length,3);
  pass('旧副本连清理也失败时说明刷新风险，空输入仍触发离开保护；恢复存储并重试后刷新保持为空且不重复发送');
  assert.deepEqual(errors,[]);assert(leavePrompts>0);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({checks,errors,posts,layouts,storageLayouts,leavePrompts,root,next,legacy,fallback},null,2));
 }catch(error){await a.screenshot({path:path.join(out,'failure.png'),animations:'disabled'}).catch(()=>{});fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({checks,errors,error:error.message,text:await a.locator('body').innerText()},null,2));throw error;}
 finally{if(release)release();await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
