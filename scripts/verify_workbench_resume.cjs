/* A deliberate jump back to a task must never send a message. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('workbench-resume',async({page,at,editor,first,check,settle,sizes,capture,active,geometry})=>{
  const draft='我想补充两项要求，先别发送。',link=at('#workbench-continue');
  await editor.fill(draft);
  const writes=[];
  page.on('request',request=>{
    if(request.method()!=='GET'&&request.url().includes('/messages'))writes.push(request.url());
  });
  await at('[data-nav="workbench"]').click();
  await link.waitFor();
  await page.mouse.move(1,1);
  await settle();
  check('在工作台展示真实会话的名称和链接',await link.getAttribute('href')==='#/workbench/'+first&&
    await link.locator('.continue-title').innerText()==='梳理下周的交付计划和待确认事项');
  check('排除已归档和非对话任务，优先最近更新的会话，并转义标题',await page.evaluate(()=>{
    const original=state.runs,run=original[0];
    try{
      state.runs=[{...run,archive:{archived:true}},{...run,execution_mode:null}];
      if(recentConversation())return false;
      state.runs.push({...run,updated_at:1},{...run,run_id:'older',updated_at:3,title:'<img>会议回顾'},{...run,updated_at:2});
      const node=document.createElement('div');
      node.innerHTML=recentConversation();
      return !node.querySelector('img')&&node.querySelector('a').hash==='#/workbench/older'&&node.querySelector('.continue-title').textContent==='<img>会议回顾';
    }finally{state.runs=original;}
  }));
  for(const width of [1024,1280,1440,1920])for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
    await sizes(width,theme,scale,width===1024?600:width===1280?720:900);
    const layout=await page.evaluate(()=>{
      const box=id=>document.getElementById(id).getBoundingClientRect();
      const targets=['workbench-new-task','workbench-continue','run-summary-blue','run-breakdown-toggle'];
      return {resume:box('workbench-continue').bottom,height:innerHeight,newTask:box('workbench-new-task').bottom,
        fit:targets.every(id=>box(id).height>=40&&box(id).left>=0&&box(id).right<=innerWidth&&box(id).top>=0&&box(id).bottom<=innerHeight)&&document.documentElement.scrollWidth<=innerWidth+1,
        breakdown:document.querySelectorAll('.status-ring circle').length};
    });
    geometry.push({width,theme,scale,...layout});
    check([width,theme,scale].join(' / ')+' 主操作与进度可见，可用键盘继续对话',
      layout.fit&&layout.newTask<=layout.height&&layout.breakdown===1);
    if(width===1024&&theme==='dark')await capture('actions-'+scale);
  }
  await sizes(1024,'dark','200%');
  await link.press('Enter');
  await editor.waitFor();
  await settle();
  check('窄窗口放大文字后，光标所在的输入区域仍可见',await editor.evaluate(input=>{
    const box=input.getBoundingClientRect();
    return document.activeElement===input&&box.top>=document.querySelector('.topbar').getBoundingClientRect().bottom-1&&box.bottom<=innerHeight+1;
  }));
  await page.goBack();
  await link.waitFor();
  await sizes(1440,'light','100%',900);
  await link.press('Enter');
  await editor.waitFor();
  await settle();
  check('继续对话时焦点回到原会话输入框，未发送的内容保持完整',
    await active()==='task-chat-input'&&await editor.inputValue()===draft&&await page.evaluate(id=>state.detail.conversation.id===id,first));
  await page.goBack();
  await link.waitFor();
  await settle();
  check('返回工作台恢复入口焦点，没有消息写入',await active()==='workbench-continue'&&!writes.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
