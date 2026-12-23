/* Local typography preferences, tested against a disposable mock conversation. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('typography',async({page,at,editor,first,check,settle,active,sizes,capture,geometry})=>{
 const button=at('#typography-button'),dialog=at('#typography-dialog'),form=at('#typography-form');
 const defaults={typeface:'modern',reading:'sans',code:'system',scale:'standard'};
 const chosen={typeface:'rounded',reading:'song',code:'courier',scale:'large'};
 const radio=(name,value)=>at('input[type=radio][name="'+name+'"][value="'+value+'"]');
 const select=async(name,value)=>form.locator('label').filter({has:radio(name,value)}).click();
 const stored=()=>page.evaluate(()=>localStorage.getItem('af-typography'));
 const matches=expected=>page.evaluate(prefs=>Object.entries(prefs).every(([name,value])=>
  document.documentElement.dataset[name]===value&&
  document.getElementById('typography-form').elements.namedItem(name)?.value===value),expected);
 const rootSize=()=>page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).fontSize));
 const open=async()=>{
  await button.press('Enter');await dialog.waitFor();await settle();
 };
 const close=async action=>{
  if(action==='Escape')await page.keyboard.press('Escape');
  else await at('#typography-'+action).click();
  await dialog.waitFor({state:'hidden'});await settle();
  check(action+' 关闭设置后焦点回到入口',await active()==='typography-button');
 };
 const reload=async()=>{
  await page.reload();
  await page.waitForFunction(id=>!state.busy&&state.detail?.conversation?.id===id,first);
  await editor.waitFor();await settle();
 };

 const draft='请核对 Project A 的交付时间。\n第二行保留 0123456789 和 API v2。';
 await editor.fill(draft);
 const initial=await stored();
 await open();
 check('默认字体方案与页面设置一致',await matches(defaults)&&await rootSize()===16);
 await radio('typeface','modern').focus();await page.keyboard.press('ArrowRight');await settle();
 check('方向键可即时预览下一种界面字体',await matches({...defaults,typeface:'system'}));
 await select('scale','larger');await settle();
 check('特大字号预览采用 125%，未提前保存',await rootSize()===20&&await stored()===initial);
 await close('Escape');
 check('Esc 放弃预览并保留未发送消息',await rootSize()===16&&await stored()===initial&&await editor.inputValue()===draft);

 await open();
 for(const [name,value] of Object.entries(chosen))await select(name,value);
 await settle();
 check('界面、阅读、代码可分别设置，较大字号为 112.5%',await matches(chosen)&&await rootSize()===18);
 // Compare resolved families, including browser normalization of quotes and fallback lists.
 const roles=await page.evaluate(()=>{
  const answer=[...document.querySelectorAll('.task-chat-answer')].find(el=>el.getClientRects().length);
  const probe=document.createElement('span'),code=document.createElement('code');
  document.body.append(probe);answer.append(code);
  const family=node=>getComputedStyle(node).fontFamily;
  const token=name=>{probe.style.fontFamily='var(--'+name+')';return family(probe);};
  const ui=token('font'),reading=token('reading-font'),mono=token('mono');
  const result={
   separate:new Set([ui,reading,mono]).size===3,
   navigation:family(document.querySelector('#main-navigation a'))===ui&&family(document.getElementById('typography-button'))===ui,
   prose:family(answer)===reading&&family(document.getElementById('task-chat-input'))===reading,
   code:family(code)===mono
  };
  code.remove();probe.remove();
  return result;
 });
 check('导航和按钮使用界面字体，对话与输入框使用阅读字体，行内代码保持等宽',Object.values(roles).every(Boolean));
 await close('apply');
 const saved=await stored();
 check('确定后写入本地偏好，未改动会话或输入',!!saved&&saved!==initial&&await editor.inputValue()===draft&&
  await page.evaluate(id=>state.detail.conversation.id===id&&state.detail.conversation.turns.length===1,first));
 await reload();await open();
 check('刷新后恢复已保存方案',await matches(chosen)&&await rootSize()===18);
 await at('#typography-reset').click();await settle();
 check('恢复默认只更新预览',await matches(defaults)&&await rootSize()===16&&await stored()===saved);
 await close('cancel');
 check('取消恢复之前保存的方案',await rootSize()===18&&await stored()===saved);

 for(const bad of ['{broken',JSON.stringify({typeface:'__proto__',reading:'missing',code:42,scale:'900%'})]){
  await page.evaluate(raw=>localStorage.setItem('af-typography',raw),bad);
  await reload();await open();
  check((bad==='{broken'?'损坏的 JSON':'未知的选项')+' 安全回退到默认方案',await matches(defaults)&&await rootSize()===16);
  await close('Escape');
 }
 await at('.command-trigger').click();await at('#command-input').fill('字体与阅读');
 await at('#command-results .command-option').filter({hasText:'字体与阅读'}).waitFor();
 await at('#command-input').press('Enter');await dialog.waitFor();await settle();
 check('全局搜索可直接打开字体设置',await dialog.isVisible()&&!await at('#command-dialog').isVisible());
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await settle();
 check('关闭设置后返回原搜索入口',await at('.command-trigger').evaluate(e=>document.activeElement===e));
 // The fixture sets the root size inline for browser enlargement, independently of the preference.
 for(const [width,theme,scale] of [[1024,'light','200%'],[1024,'dark','100%'],[1280,'light','100%'],[1440,'dark','200%']]){
  await sizes(width,theme,scale);await open();
  await select('typeface','humanist');await select('reading','kai');await select('code','monaco');await settle();
  await at('#typography-apply').scrollIntoViewIfNeeded();
  const row=await dialog.evaluate(d=>{
   const box=d.getBoundingClientRect(),apply=d.querySelector('#typography-apply').getBoundingClientRect();
   return {
    inside:box.left>=-1&&box.top>=-1&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,
    action:apply.top>=box.top&&apply.bottom<=box.bottom&&apply.width>0,
    overflow:Math.max(...[document.documentElement,d,d.querySelector('form'),...d.querySelectorAll('[role=radiogroup],.dialog-body,button,label')]
     .filter(el=>el.clientWidth).map(el=>el.scrollWidth-el.clientWidth))
   };
  });
  geometry.push({width,theme,scale,...row});
  check([width,theme,scale].join(' / ')+' 选项无横向溢出，保存入口可见',row.inside&&row.action&&row.overflow<=1);
  await capture('typography-'+width+'-'+theme);
  await close('cancel');
 }
}).catch(error=>{console.error(error);process.exitCode=1;});
