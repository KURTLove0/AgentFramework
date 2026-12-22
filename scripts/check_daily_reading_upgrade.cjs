/* Run the same frozen plan against an older wheel and a local candidate,
   then confirm updating the schedule during rollback does not leak into it. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
 const reads=[],writes=[],samples=[];
 page.on('request',r=>{
  const name=new URL(r.url()).pathname;
  if(name.startsWith('/api/')&&r.method()!=='GET')writes.push(name);
 });
 const read=url=>page.evaluate(url=>api(url),url);
 const send=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
 const {definition}=await read('/api/agent-definition-default?domain=general-assistant@1.0.0');
 const agent=await send('/api/agents',{name:'到货核验助手',description:'复核门店到货情况',runtime:'mock',model:'',
  prompt:'核对到货日期和签收凭证。',options:{},skills:[],mcp_servers:[],revision:0,definition});
 const goal=['先复核交接单及当天到货数量。','',
  ...Array.from({length:19},(_,i)=>'第 '+(i+1)+' 家门店　核对实收数量、异常原因和经办人。'),
  '','最后将交接单交给仓库负责人签字。'].join('\n');
 const schedule='/api/workspace-schedule',generate='/api/daily-plans/generate';
 const task={agent_id:agent.id,agent_revision:1,goal,change_id:'delivery-check',grant:false,consent:true,
  mcp_consent:true,execution_mode:'conversation'};
 const config={enabled:false,timezone:'Asia/Shanghai',daily_time:'09:00',auto_start:false,tasks:[task]};
 await send(schedule,{...config,revision:0});
 const plan=await send(generate,{}),endpoint='/api/daily-plans/'+plan.id;
 check('上一版生成一份待派发计划，固定原目标和智能体版本',plan.schedule_revision===1&&same(await read(endpoint),plan)&&
  plan.items.length===1&&plan.items[0].task.goal===goal&&plan.items[0].status==='READY'&&!plan.items[0].run_id);
 const leave=async()=>{await page.goto('about:blank');await stop();};
 const change=async install=>{await leave();install();await start(data);await ready();};
 const view=async()=>{
  await page.evaluate(id=>navigate('daily',id),plan.id);
  await at('[data-daily-search]').waitFor();
  await page.waitForFunction(()=>state.connected&&!state.busy);
  await page.evaluate(()=>document.documentElement.style.fontSize='150%');
 };
 const reader=at('.daily-goal-copy');
 const probe=async label=>{
  const top=await reader.evaluate(e=>{
   e.focus();e.scrollTop=100;
   const top=e.scrollTop;
   document.addEventListener('keyup',()=>render(),{once:true});
   return top;
  });
  await page.keyboard.press('End');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const result=await reader.evaluate(e=>({top:e.scrollTop,end:e.scrollHeight-e.clientHeight,
   focused:document.activeElement===e,selected:getSelection().toString()}));
  samples.push({label,before:top,...result});
  return result;
 };
 await view();await at('.daily-goal-detail>summary').click();
 const old=await probe('previous');
 check('旧版展开长目标，回放按键松开时后台重绘的时序',old.focused&&old.end>300&&await reader.textContent()===goal);
 const review=async(label,revision)=>{
  const count=writes.length;
  await view();
  const search=at('[data-daily-search]');
  await search.fill('交接单');
  await search.press('Shift+Enter');
  const dialog=at('#daily-match-dialog');
  await dialog.waitFor();
  check(label+'可从相同计划打开第二处命中，查看完整历史目标',
   await at('#daily-match-position').textContent()==='2 / 2 处'&&await at('#daily-match-text').textContent()===goal&&
   await at('#daily-match-text mark').textContent()==='交接单'&&await at('#daily-match-text').evaluate(el=>el.scrollTop>0));
  await page.screenshot({path:path.join(output,label+'.png')});
  await at('#daily-match-show').click();await dialog.waitFor({state:'hidden'});
  const selected=await reader.evaluate(el=>({at:getSelection().anchorOffset,text:getSelection().toString(),focused:el===document.activeElement}));
  check(label+'可返回原字段并选中末段文字',selected.focused&&selected.text==='交接单'&&selected.at===goal.lastIndexOf('交接单'));
  await page.evaluate(()=>getSelection().removeAllRanges());
  const result=await probe(label);
  check(label+'在同一重绘时序下仍准确抵达末尾',result.focused&&result.end>300&&Math.abs(result.top-result.end)<2);
  const saved=await read(endpoint),settings=(await read(schedule)).settings;
  reads.push({label,plan:saved.id,scheduleRevision:settings.revision,planRevision:saved.schedule_revision,selected});
  check(label+'计划和原文字节内容不变，查询及跳转均无写入',same(plan,saved)&&revision===settings.revision&&
   (revision===1?settings.tasks[0].goal===goal:!settings.tasks[0].goal.includes('交接单'))&&writes.length===count);
 };
 await change(upgrade);await review('升级后',1);
 await change(rollback);
 await send(schedule,{...config,revision:1,tasks:[{...task,goal:'以后只统计门店到货总数。'}]});
 check('回退后可以更新计划模板，未重新生成或派发',same(await read(endpoint),plan));
 await change(upgrade);await review('再次升级',2);
 await leave();
 const saved=cli('--data-dir',data,'backup',archive);
 const verified=cli('verify-backup',archive),restored=cli('restore-backup',archive,copy);
 check('验证备份并还原到独立目录',saved.valid&&verified.valid&&restored.valid);
 const original=await originalHashes();await start(copy);await ready();await review('还原后',2);
 check('整个演练只有预期的四次准备写入，恢复过程未改动原库',
   same(writes,['/api/agents',schedule,generate,schedule])&&same(original,await originalHashes()));
 return {reads,writes,samples};
}
verifyRestore('daily-reading',exercise,...process.argv.slice(2,5)).catch(error=>{console.error(error);process.exitCode=1;});
