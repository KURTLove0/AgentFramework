/* Recover a committed operation in the same browser tab against a restored
 * offline installation. Arguments are a trusted wheel and local wheelhouse. */
'use strict';
const {waitForFinishedTasks}=require('./browser_wait.cjs');
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output}){
  const posts=[],reads=[],button=id=>at('#reminder-batch-'+id);
  const open=async()=>{
   await at('#workbench-reminders').click();
   await at('#reminder-refresh[aria-busy=false]').waitFor();
   await at('#reminder-batch').click();
  };
  const ids=await page.evaluate(async()=>{
   const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
   const agent=await api('/api/agents',{name:'阶段核对',description:'模拟交接',runtime:'mock',model:'',
    options:{},prompt:'核对进度',skills:[],mcp_servers:[],revision:0,definition});
   const ids=[];
   for(const goal of ['核对西区发运明细','核对东区到货日期']){
    const {run}=await api('/api/tasks',{goal,agent_id:agent.id,agent_revision:agent.revision,
     request_id:crypto.randomUUID(),clear_draft:false});
    ids.push(run.run_id);
    await api('/api/tasks/'+run.run_id+'/reminder',{revision:0,status:'scheduled',due_at:1700000000+ids.length,
     note:'签收记录 '+ids.length+' 📦\n核对末尾空格  '});
   }
   return ids;
  });
  await waitForFinishedTasks(page,ids);
  const snapshot=()=>page.evaluate(async()=>{
   const {items}=await api('/api/task-reminders',undefined,15000,true,{workspace:state.workspaceId,requireSession:true});
   return items.sort((a,b)=>a.task_id.localeCompare(b.task_id));
  });
  const token=()=>page.evaluate(()=>state.meta.csrf_token);
  const pending=id=>page.evaluate(id=>JSON.stringify(sessionStorage).includes(id),id);
  const firstToken=await token(),original=await snapshot();
  const operation='/api/task-reminders/batch';
  page.on('request',req=>{
   const p=new URL(req.url()).pathname;
   if(!['GET','HEAD'].includes(req.method()))posts.push({path:p,body:req.postDataJSON()});
   else if(p.startsWith(operation+'/'))reads.push(p);
  });
  let saved;
  await page.route('**'+operation,async route=>{
   const res=await route.fetch();
   saved=await res.json();await route.abort('connectionreset');
  },{times:1});
  await open();await button('all').click();await button('week').click();
  await button('review').click();await button('submit').click();await button('check').waitFor();
  const request=posts[0].body,changed=await snapshot();
  check('断线前服务已接受两项改期，浏览器仅保留一笔待核对操作',
   posts.length===1&&posts[0].path===operation&&request.action==='reschedule'&&
   saved.receipt.request_id===request.request_id&&await pending(request.request_id)&&changed.length===2&&
   changed.every(({reminder:r},i)=>r.revision===2&&r.due_at===request.due_at&&r.note===original[i].reminder.note));
  await page.goto('about:blank');await stop();
  const hashes=await originalHashes();
  assert(cli('--data-dir',data,'backup',archive).valid);
  const backup=cli('verify-backup',archive);
  check('安装版 CLI 生成并核对独立备份，数据仍为两个对话、两条执行记录',
   backup.valid&&backup.contents.counts.conversations===2&&backup.contents.counts.execution_records===2);
  assert(cli('restore-backup',archive,copy).valid);await start(copy);await ready();
  const secondToken=await token();
  check('同标签页回到新进程，操作编号仍在，未发生自动写入',
   secondToken!==firstToken&&await pending(request.request_id)&&same(await snapshot(),changed)&&posts.length===1);
  await open();await button('check').waitFor();
  check('保留核对入口，恢复页面没有自动重试或提前认定成功',
   !await button('result').isVisible()&&reads.length===0&&posts.length===1);
  await button('check').click();await button('undo').waitFor();
  check('一次读取查回还原库中的同一批改期，浏览器清理已核实记录',
   same(reads,[operation+'/'+request.request_id])&&posts.length===1&&!await pending(request.request_id)&&same(await snapshot(),changed));
  await page.screenshot({path:path.join(output,'checked.png')});
  await button('undo').click();await button('submit').click();await button('result').waitFor();
  const reverted=await snapshot();
  check('仅手动确认撤销时产生第二笔请求，逐条恢复到秒和原始备注',
   posts.length===2&&posts[1].body.action==='undo'&&posts[1].body.original_id===request.request_id&&
   reverted.length===2&&reverted.every(({reminder:r,...row},i)=>same({...row,reminder:{...r,revision:1,
    updated_at:original[i].reminder.updated_at}},original[i])&&r.revision===3));
  await page.goto('about:blank');await stop();await start(copy);await ready();
  check('再重启一次，撤销仍有效，两项重新到期，原库保持逐字节一致',
   await token()!==secondToken&&same(await snapshot(),reverted)&&same(hashes,await originalHashes())&&
   await page.evaluate(async()=>(await api('/api/attention')).due_reminder_count===2)&&posts.length===2);
  return {counts:backup.contents.counts,posts,reads,original,changed,reverted};
}
verifyRestore('reminder',exercise,...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
