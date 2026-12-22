/* Exercise an old task mark, a lost current receipt and a restored database at
 * the same origin. Arguments: candidate wheel, wheelhouse, previous wheel. */
'use strict';
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade}){
 const endpoint='/api/reply-inbox',marks=[],lookups=[],acks=[];
 const read=path=>page.evaluate(path=>api(path,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),path);
 const receipts=()=>read(endpoint+'?status=all');
 const library=()=>read('/api/reply-library');
 const select=state=>at('#reply-inbox-mark').selectOption(state,{force:true});
 const row=id=>at('[data-inbox-mark="'+id+'"]');
 const token=()=>page.evaluate(()=>state.meta.csrf_token);
 const open=()=>at('#workbench-reply-inbox').click();
 const target=await page.evaluate(async()=>{
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const agent=await api('/api/agents',{name:'项目跟进助手',description:'到货复核',runtime:'mock',model:'',
   options:{},prompt:'请整理交付情况。',skills:[],mcp_servers:[],revision:0,definition});
  const ids=[];
  for(const goal of ['重点客户交付回访','准备到货核对表']){
   const {run}=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,
    request_id:crypto.randomUUID(),clear_draft:false});
   ids.push(run.run_id);
  }
  return ids;
 });
 // A reply can already be visible while the worker is still finalizing its
 // checkpoint. Take the comparison snapshot only after both jobs settle.
 await waitForFinishedTasks(page,target);
 const [first,second]=target;
 const before=await receipts();
 await page.evaluate(id=>navigate('runs',id),first);
 await at('#task-reply-mark-1').click();
 await at('#task-reply-mark-1[aria-pressed=true]').waitFor();
 const original=await library();
 assert.deepEqual(await receipts(),before);
 assert.deepEqual(original.items.map(i=>i.run_id),[first]);
 check('上一版对话标记了一条回复，未修改两条待阅状态',
  original.items.length===1&&original.items[0].run_id===first&&before.unread_count===2&&same(before,await receipts()));
 await page.goto('about:blank');await stop();upgrade();await start(data);await ready();
 const savedToken=await token();
 await open();await select('marked');await row(first).waitFor();
 check('升级后可从收件箱筛出原标记，顺序和标记时间未变',
  await row(first).getAttribute('aria-pressed')==='true'&&!await row(second).count()&&
  same(original,await library())&&same(before,await receipts()));
 await select('unmarked');await row(second).waitFor();
 await at('[data-inbox-preview="'+second+'"]').click();
 const markButton=at('#inbox-reader-mark'),body=at('#inbox-reader-body'),verify=at('#inbox-reader-check');
 await markButton.waitFor();const text=await body.innerText();
 const {task_id,run_id,number,checkpoint_version}=before.items.find(i=>i.run_id===second);
 const key={task_id,run_id,number,checkpoint_version};
 page.on('request',req=>{
  if(req.method()!=='POST')return;
  const route=new URL(req.url()).pathname;
  if(route===endpoint+'/mark')marks.push(req.postDataJSON());
  if(route===endpoint+'/mark-lookup')lookups.push(req.postDataJSON());
  if(route===endpoint)acks.push(req.postDataJSON());
 });
 await page.route('**'+endpoint+'/mark',async route=>{
  const result=await route.fetch();
  assert.equal(result.status(),200);
  await route.abort('connectionreset');
 },{times:1});
 await markButton.click();await verify.waitFor();
 const committed=await library();
 check('保存已生效但浏览器丢失回执，保留原文且只提交一次',
  same(marks,[{...key,revision:0,marked:true}])&&same(committed.items.map(i=>i.run_id),[second,first])&&
  text.includes('到货核对表')&&await body.innerText()===text&&same(before,await receipts()));
 await stop();const hashes=await originalHashes();
 assert(cli('--data-dir',data,'backup',archive).valid);
 const backup=cli('verify-backup',archive);
 assert(backup.valid&&cli('restore-backup',archive,copy).valid);
 await start(copy);
 await verify.click();await at('#inbox-reader-mark[aria-pressed=true]:enabled').waitFor();
 check('同一浏览器标签页在还原库更新会话并只读核对原轮次，不重放写入',
  await token()!==savedToken&&lookups.length>=1&&lookups.length<=2&&lookups.every(p=>same(p,key))&&
  marks.length===1&&!acks.length&&same(before,await receipts())&&same(committed,await library())&&await body.innerText()===text);
 await page.screenshot({path:path.join(output,'checked.png')});
 await markButton.click();await at('#inbox-reader-unmark').click();
 await at('#inbox-reader-mark[aria-pressed=false]:enabled').waitFor();
 await at('#inbox-reader-back').click();await row(second).waitFor();
 check('确认取消使用已核对版本，原有标记和待阅状态完全保留',
  marks.length===2&&same(marks[1],{...key,revision:1,marked:false})&&!acks.length&&
  same(original,await library())&&same(before,await receipts()));
 await page.goto('about:blank');await stop();await start(copy);await ready();
 await open();await row(second).waitFor();
 const now=await read(endpoint+'?mark=all&status=all');
 check('还原库再次启动后保留取消版本，原数据库没有变化',
  now.items.find(i=>i.run_id===second).mark.revision===2&&await row(second).getAttribute('aria-pressed')==='false'&&
  await row(first).getAttribute('aria-pressed')==='true'&&same(original,await library())&&
  same(before,await receipts())&&same(hashes,await originalHashes())&&marks.length===2&&!acks.length);
 await page.screenshot({path:path.join(output,'restarted.png')});
 return {counts:backup.contents.counts,marks,lookups,acks,original,committed,now};
}

verifyRestore('inbox-marks',exercise,...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
