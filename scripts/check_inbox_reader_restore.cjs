/* Keep the original tab through backup and restore, including its pending
 * read receipt. The service token rotates. No reply body is persisted by the UI. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output}){
 const field=name=>at('#inbox-reader-'+name),entry=at('#workbench-reply-inbox');
 const row=id=>at('[data-inbox-preview="'+id+'"]');
 const endpoint='/api/reply-inbox',writes=[],reads=[],lookups=[];
 const token=()=>page.evaluate(()=>state.meta.csrf_token);
 const snapshot=()=>page.evaluate(()=>api('/api/reply-inbox?status=all'));
 await page.evaluate(async()=>{
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const agent=await api('/api/agents',{name:'到货复核',description:'模拟签收',runtime:'mock',model:'',
   options:{},prompt:'核对进度',skills:[],mcp_servers:[],revision:0,definition});
  for(const goal of ['核对清单 INBOX-RESTORE-31','查看签收时间 INBOX-RESTORE-32']){
   await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,
    request_id:crypto.randomUUID(),clear_draft:false});
  }
 });
 const deadline=Date.now()+30000,firstToken=await token();
 let original=await snapshot();
 while(original.unread_count!==2&&Date.now()<deadline){
  await new Promise(resolve=>setTimeout(resolve,150));
  original=await snapshot();
 }
 assert.equal(original.items.length,2);
 const [current,next]=original.items;
 const ref=({task_id,run_id,number,revision,checkpoint_version})=>({task_id,run_id,number,revision,checkpoint_version});
 page.on('request',req=>{
  if(req.method()!=='POST')return;
  const p=new URL(req.url()).pathname;
  if(p===endpoint)writes.push(req.postDataJSON());
  if(p===endpoint+'/preview')reads.push(req.postDataJSON());
  if(p===endpoint+'/lookup')lookups.push(req.postDataJSON());
 });
 await entry.click();await row(current.run_id).click();await field('advance').waitFor();
 const text=await field('body').innerText();
 check('首次阅读没有改变待阅状态，仅请求首条全文',
  text.includes('INBOX-RESTORE-')&&same(reads,[ref(current)])&&same(original,await snapshot())&&!writes.length);
 await page.route('**'+endpoint,async route=>{
  const result=await route.fetch();assert.equal(result.status(),200);
  await route.abort('connectionreset');
 },{times:1});
 await field('advance').click();await field('check').waitFor();
 const confirmed=await snapshot();
 check('服务已确认第一条，回执丢失后仍在原文，另一条保持待阅',
  same(writes,[{items:[ref(current)],read:true}])&&confirmed.unread_count===1&&
  same(confirmed.items,[{...current,read:true,revision:1},next])&&reads.length===1&&
  await field('body').innerText()===text&&await field('advance').isDisabled());
 await stop();
 const hashes=await originalHashes();
 assert(cli('--data-dir',data,'backup',archive).valid);
 const backup=cli('verify-backup',archive);
 assert(backup.valid&&cli('restore-backup',archive,copy).valid);
 await start(copy);
 check('备份包含两条已完成的模拟对话，原标签页没有重发请求',
  backup.contents.counts.conversations===2&&backup.contents.counts.execution_records===2&&
  await field('check').isVisible()&&!lookups.length&&writes.length===1);
 await field('check').click();await at('#inbox-reader-toggle[aria-pressed=true]:enabled').waitFor();
 const secondToken=await token();
 check('同一标签页通过新会话核对原定位字段，留在第一条，未重复写入',
  secondToken!==firstToken&&lookups.length>=1&&lookups.length<=2&&
  lookups.every(data=>same(data,{items:[ref(current)]}))&&same(await snapshot(),confirmed)&&
  await field('body').innerText()===text&&writes.length===1&&reads.length===1);
 await page.screenshot({path:path.join(output,'checked.png')});
 await field('next').click();await at('#inbox-reader-toggle[aria-pressed=false]:enabled').waitFor();
 check('手动前进后从还原库获取下一条，不更改其状态',
  same(reads,[ref(current),ref(next)])&&await field('body').innerText()!==text&&
  same(await snapshot(),confirmed)&&writes.length===1);
 await field('back').click();await row(next.run_id).waitFor();
 await at('#reply-inbox-undo').click();await row(current.run_id).waitFor();
 const reverted=await snapshot();
 check('列表上手动撤销只使用已确认的版本，两条回复重新待阅',
  writes.length===2&&same(writes[1],{items:[ref(confirmed.items[0])],read:false})&&
  same(reverted,{...original,items:[{...current,revision:2},next]}));
 await page.screenshot({path:path.join(output,'reverted.png')});
 await page.goto('about:blank');await stop();await start(copy);await ready();
 await entry.click();await row(current.run_id).click();await field('advance').waitFor();
 check('再次重启后恢复全文与已撤销的版本，源数据库未变',
  await token()!==secondToken&&same(await snapshot(),reverted)&&same(hashes,await originalHashes())&&
  same(reads.at(-1),ref(reverted.items[0]))&&await field('body').innerText()===text&&writes.length===2);
 return {counts:backup.contents.counts,reads,writes,lookups,original,confirmed,reverted};
}
verifyRestore('inbox',exercise,...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
