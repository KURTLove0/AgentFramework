/* Local drops and asset editing with temporary files, drafts and offline data. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('local-text-assets',async({page,at,editor,first,check,settle,sizes,capture,active,geometry})=>{
 const ui=id=>at('#text-import-'+id),modal=ui('dialog'),apply=ui('apply');
 const content=at('#asset-content'),asset=at('#asset-dialog'),choose=at('#asset-content-import');
 const writes=[],locations=[];
 page.on('request',request=>{
  const url=new URL(request.url());
  locations.push(request.url()+' '+(request.postData()||''));
  if(request.method()==='POST'&&url.pathname==='/api/knowledge/assets')writes.push(request.postDataJSON());
 });
 const set=async(text,filename='保留本机-ONLY-HERE.md')=>{
  await ui('file').setInputFiles({name:filename,mimeType:'text/plain',buffer:Buffer.from(text)});
  await page.waitForFunction(text=>document.querySelector('#text-import-source')?.value===text,text);await settle();
 };
 const drop=async(locator,items)=>{
  const prevented=await locator.evaluate((el,items)=>{
   const dataTransfer=new DataTransfer();
   for(const [name,body] of items)dataTransfer.items.add(new File([body],name,{type:'text/plain'}));
   const event=type=>new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer});
   el.dispatchEvent(event('dragover'));
   return !el.dispatchEvent(event('drop'));
  },items);
  if(!prevented)throw Error('Native drop was not intercepted');
  await modal.waitFor();await settle();
 };
 const preview=()=>ui('preview').textContent();
 const select=async(field,start,end)=>{await field.focus();await field.evaluate((el,[a,b])=>el.setSelectionRange(a,b,'backward'),[start,end]);};
 const closed=async()=>{await modal.waitFor({state:'hidden'});await settle();};
 const cancel=async()=>{await page.keyboard.press('Escape');await closed();};
 const stored=()=>page.evaluate(()=>JSON.stringify([sessionStorage,localStorage,history.state,location.href]));
 const data='交接表\n请于周二前交回收货单。\n复核部门记录在内部工单 FLO-7429';
 const strip='【引用第 1 轮回复 · 第 1–3 字 · abcdef1234567890】';
 const rect=async(label)=>{
  const metrics=await modal.evaluate(el=>{
   const box=el.getBoundingClientRect(),nested=el.querySelectorAll('.import-tools,.import-panes,.dialog-head,.dialog-body,.dialog-foot,.import-file');
   return {width:innerWidth,height:innerHeight,theme:document.documentElement.dataset.theme,
    scale:document.documentElement.style.fontSize,inside:box.left>=0&&box.right<=innerWidth&&box.bottom<=innerHeight&&box.top>=0,
    overflow:[el,...nested].filter(node=>node.clientWidth&&node.scrollWidth>node.clientWidth+2).map(node=>node.className)};
  });
  geometry.push(metrics);
  check(label,metrics.inside&&!metrics.overflow.length);
 };
 await sizes(1024,'dark','200%',600);
 const initial='前文。原始选段。剩余部分。';
 await editor.fill(initial);await select(editor,3,8);
 await drop(editor,[['one.txt','一'],['two.txt','二']]);
 check('拖入多个文件时提示只选一个，保留原输入',await ui('error').isVisible()&&await apply.isDisabled()&&await editor.inputValue()===initial);
 await drop(modal,[['单份文件.txt',data]]);
 check('可直接拖入新文件重试，保留任务与原文选区',await ui('source').inputValue()===data&&await apply.isEnabled()&&await editor.inputValue()===initial);
 await rect('1024 × 600 双倍字号下拖放预览无横向溢出');
 await capture('asset-drop-chat');
 await ui('context').click();await settle();
 check('双倍字号的预览能核对替换后的相邻段落',await ui('preview').locator('mark').count()===1&&
  (await preview()).startsWith('前文。')&&(await preview()).endsWith('剩余部分。'));
 await capture('asset-drop-context');
 await cancel();
 check('取消拖放后恢复原光标与选区方向',await active()==='task-chat-input'&&
  await editor.evaluate(e=>e.selectionStart===3&&e.selectionEnd===8&&e.selectionDirection==='backward'));
 await editor.fill('示例'+strip);await select(editor,2,2);
 await drop(editor,[['换行.txt','材料']]);
 check('补入换行不会让原输入中的示例标记意外生效',await apply.isDisabled()&&/引用位置/.test(await ui('status').innerText()));
 await cancel();
 await editor.fill('');await select(editor,0,0);
 await drop(editor,[['日志.log',strip]]);
 await ui('quote').uncheck();
 check('直接带入独立的引用位置会被拦截',await apply.isDisabled()&&/引用位置/.test(await ui('status').innerText()));
 await ui('quote').check();
 check('按摘录插入时保留位置示例的文字含义',await apply.isEnabled()&&(await preview()).includes('> '+strip));
 await cancel();
 await sizes(1440,'light','100%',900);
 await page.evaluate(()=>navigate('library'));
 await page.waitForFunction(()=>!state.busy&&state.view==='library'&&!!state.library);
 const openAsset=async kind=>{
  await page.evaluate(k=>openAsset(null,k),kind);
  await asset.waitFor();await settle();
  await page.evaluate(()=>setAssetEditorPane('content'));await settle();
 };
 await openAsset('KNOWLEDGE');
 await at('#asset-name').fill('仓库签收说明');
 const raw='标题\n待补充\n附注',expected='标题\n请于周二前交回收货单。\n附注';
 await content.fill(raw);await select(content,3,6);
 await choose.press('Enter');await modal.waitFor();
 check('在知识正文中可以用键盘选择文件，预览前不会保存',await active()==='text-import-pick'&&writes.length===0);
 await capture('asset-choose');
 const picker=page.waitForEvent('filechooser');await ui('pick').click();
 const fileChooser=await picker;
 const utf16=Buffer.from('\uFEFF'+data.replaceAll('\n','\r\n'),'utf16le');
 await fileChooser.setFiles({name:'收货清单-WH-808.tsv',mimeType:'text/tab-separated-values',buffer:utf16});
 await page.waitForFunction(expected=>document.querySelector('#text-import-source')?.value===expected,data);await settle();
 check('UTF-16 表格按原文格式用于知识正文，不额外添加引用标签',await ui('mode').isHidden()&&await preview()===data&&await content.inputValue()===raw);
 await ui('lines').fill('2');await ui('lines').press('Enter');await settle();
 check('按单行选择后预览不带行末换行，保留原资料设置',await preview()==='请于周二前交回收货单。'&&await at('#asset-name').inputValue()==='仓库签收说明');
 await rect('宽屏知识正文预览可阅读');
 await capture('asset-selected');
 await cancel();
 check('关闭内层窗口后仍可编辑原资料',await asset.isVisible()&&await active()==='asset-content-import'&&await content.inputValue()===raw&&
  await content.evaluate(e=>e.selectionStart===3&&e.selectionEnd===6));
 await drop(content,[['收货-ONLY-HERE.md',data]]);
 await ui('lines').fill('2');await ui('select-lines').click();
 await apply.click();await closed();
 await page.waitForFunction(value=>readAssetDraft()?.fields?.[2]===value,expected);
 check('确认只替换正文选段并保留标签页草稿，未提交知识库',await active()==='asset-content'&&await content.inputValue()===expected&&writes.length===0);
 check('文件名、未选行没有进入草稿、URL 或任何请求',![...locations,await stored()].some(s=>/ONLY-HERE|WH-808|FLO-7429/.test(s)));
 await choose.click();await set('字'.repeat(20000));
 check('包含已有正文时超过资料编辑上限会被阻止',await apply.isDisabled()&&await content.inputValue()===expected);
 await cancel();
 await at('#asset-save').click();
 await page.waitForFunction(()=>!document.getElementById('asset-dialog').open&&!currentLibraryRead()?.pending);await settle();
 const saved=await page.evaluate(()=>libraryAssets().find(a=>a.title==='仓库签收说明'));
 check('手动保存得到待审核草稿，未自动发布，正文与预览一致',writes.length===1&&saved?.status==='DRAFT'&&saved.content.text===expected&&writes[0].content.text===expected);
 for(const kind of ['MEMORY','CAPABILITY','PREFERENCE']){
  await openAsset(kind);
  if(kind==='PREFERENCE'){
   check('偏好设置继续使用已有 JSON 编辑器，隐藏正文导入入口',await choose.isHidden());
  }else{
   await choose.click();await set('另一段说明');
   check((kind==='MEMORY'?'工作记忆':'能力方法')+'可以预览原文并取消',await ui('mode').isHidden()&&await apply.isEnabled()&&await preview()==='另一段说明');
   await cancel();
  }
  await asset.locator('.dialog-foot [data-close]').click();await asset.waitFor({state:'hidden'});
 }
 check('离开编辑器后文件预览已清空且没有额外写入',await modal.evaluate(el=>!el.children.length)&&writes.length===1);
 await page.evaluate(id=>navigate('runs',id),first);
 await editor.waitFor();await settle();
 await at('#task-chat-import').click();await set(data);
 const scope=await page.evaluate(()=>{
  const old=state.workspaceId;
  state.workspaceId='another-workspace';finishTaskLookupNavigation();
  const outcome=[document.getElementById('text-import-dialog').open,document.getElementById('text-import-dialog').childElementCount];
  state.workspaceId=old;return outcome;
 });
 check('同一路由切换工作空间会立即清空预览',!scope[0]&&scope[1]===0&&await editor.inputValue()==='');
}).catch(error=>{console.error(error);process.exitCode=1;});
