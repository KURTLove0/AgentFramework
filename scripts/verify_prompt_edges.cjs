/* Verify protected focus, safe preview and session changes with real task drafts. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('prompt-edges',async({page,at,first,editor,check,settle,active,capture,sizes})=>{
 const endpoint='/api/prompt-templates';
 const field=name=>at('#prompt-'+name),opener=at('#task-chat-prompts');
 const dialog=field('dialog'),preview=field('preview'),apply=field('apply'),body=field('body');
 const open=async()=>{await opener.click();await field('new').waitFor();};
 const close=async()=>{await field('close').click();await dialog.waitFor({state:'hidden'});};
 const insert=async(title,body)=>page.evaluate(async({title,body,endpoint})=>
  (await api(endpoint,{id:'pt-'+crypto.randomUUID(),revision:0,title,body})).item,{title,body,endpoint});
 const literal='\n{{模板}}\n模板内部保留 \n';
 const firstItem=await insert('原始格式',literal);
 const many=await insert('超过字段数',Array.from({length:13},(_,i)=>'{{字段'+i+'}}').join('\n'));
 const repeated=await insert('重复填入','{{项目}}'.repeat(2000));
 const row=item=>at('[data-prompt-id="'+item.id+'"]');
 const requests=[];
 page.on('request',request=>{
  if(new URL(request.url()).pathname===endpoint)requests.push(request.method());
 });

 const stale=await page.evaluate(async path=>{
  state.meta.csrf_token='inactive-session';
  return (await fetch(path)).status;
 },endpoint);
 check('读取私人指令需要有效的页面会话',stale===403);
 await page.route('**/api/session',async route=>{
  const response=await route.fetch();
  await route.fulfill({json:{...await response.json(),principal:'different-user'}});
 },{times:1});
 await opener.click();await field('reload').waitFor();
 check('刷新失效会话时发现身份改变，不加载其他人的指令',!await row(firstItem).count()&&requests.length===2);
 await field('reload').click();await row(firstItem).waitFor();
 check('同身份恢复会话后只重试读取，未新增指令',requests.length===4&&requests.every(m=>m==='GET'));
 await field('search').press('ArrowDown');
 check('搜索框方向键切换选择并保留输入焦点',await active()==='prompt-search'&&await row(many).getAttribute('aria-pressed')==='true');
 await field('search').press('Enter');await page.keyboard.press('Home');
 check('进入列表后可用键盘选择第一条指令',await row(repeated).evaluate(el=>el===document.activeElement)&&await apply.isDisabled());
 await at('[data-prompt-slot="项目"]').fill('长正文'.repeat(1500));
 check('大量重复变量超过限制时预览保持有界',await apply.isDisabled()&&(await preview.textContent()).length<100&&await field('alert').isVisible());
 await row(many).click();
 check('超过 12 个字段时不会只填入部分变量',!await at('[data-prompt-slot]').count()&&await apply.isDisabled());
 await field('raw').check();
 check('保留原文模式完整保留所有字段',await preview.textContent()===many.body&&await apply.isEnabled());
 await row(firstItem).click();
 await at('[data-prompt-slot="模板"]').fill('{{第二层}}');
 check('不对变量值做二次展开',await preview.textContent()===literal.replace('模板','第二层')&&await at('[data-prompt-slot]').count()===1);
 await field('raw').check();
 await apply.click();await dialog.waitFor({state:'hidden'});
 await page.waitForFunction(value=>readChatDraft().sharedSaved&&readChatDraft().text===value,literal);
 await page.reload();await editor.waitFor();await settle();
 check('刷新后保留输入开头和结尾的换行与空格',await editor.inputValue()===literal&&await active()!=='prompt-apply');

 await sizes(1024,'light','200%',600);
 await open();await row(firstItem).click();await field('edit').click();
 await body.fill('交付 {{日期}}');await body.evaluate(el=>el.setSelectionRange(0,2));
 await field('variable').click();
 check('插入变量只包围选中文字并保留选区',await body.inputValue()==='{{交付}} {{日期}}'&&
  await body.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd))==='交付');
 await page.keyboard.press('Escape');await field('stay').waitFor();await capture('unsaved-short');
 await field('stay').click();
 check('取消放弃时保留编辑内容，没有写入',await body.inputValue()==='{{交付}} {{日期}}'&&requests.every(m=>m==='GET'));
 await field('close').click();await field('discard').click();await dialog.waitFor({state:'hidden'});
 check('明确放弃后返回原入口，追问草稿不变',await active()==='task-chat-prompts'&&await editor.inputValue()===literal);
 await open();await row(firstItem).click();
 await at('[data-prompt-slot="模板"]').fill('本次填写');
 await editor.evaluate(el=>{el.value='其他来源已改写';el.dispatchEvent(new Event('input',{bubbles:true}));});
 await apply.click();await field('alert').waitFor();
 check('原输入变化后不会将文字插入旧位置',await editor.inputValue()==='其他来源已改写'&&await dialog.isVisible());
 await close();

 await open();await row(firstItem).click();await field('edit').click();
 const edited='页面跳转时保留编辑内容 {{文本}}';
 await body.fill(edited);
 await page.evaluate(()=>{location.hash='#/runs';});
 await page.waitForFunction(()=>!state.busy&&!state.selected&&state.view==='runs');
 check('同页历史导航后未保存修改仍在原编辑框',await body.inputValue()===edited);
 await field('save').click();await preview.waitFor();
 check('可以保存脱离原输入框的修改，不能插入其他任务',!await apply.isVisible()&&await preview.textContent()===edited&&requests.filter(m=>m==='POST').length===1);
 await close();
 await page.evaluate(id=>{location.hash='#/runs/'+id;},first);await editor.waitFor();
 check('回到原对话后草稿仍是最后一次明确填写的文字',await editor.inputValue()==='其他来源已改写');
 check('关闭后不保留指令内容和变量',await dialog.evaluate(d=>!d.children.length&&!d.textContent));
}).catch(error=>{console.error(error);process.exitCode=1;});
