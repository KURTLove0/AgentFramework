/* Two valid edits would exceed the calendar capacity on all 16 tasks.
   Verify that no day gets trimmed to make room and none moves between tasks. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-merge-capacity',async({page,at,check,sizes,settle,capture,geometry})=>{
 const path='/api/workspace-schedule';
 const base=await page.evaluate(async path=>{
  const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const a=await api('/api/agents',{name:'仓库盘点',description:'核对出入库情况',runtime:'mock',model:'',
   prompt:'整理盘点凭据。',skills:[],mcp_servers:[],definition,revision:0,options:{}});
  const tasks=Array.from({length:16},(_,i)=>({
   agent_id:a.id,agent_revision:a.revision,goal:('盘点 '+(i+1)+' 号仓库的周转记录\n').padEnd(1980,'张')+' <单据> & 人员',
   change_id:'inventory-'+i,execution_mode:'conversation',consent:false,grant:false,mcp_consent:false,
   weekdays:[1,2,3,4,5,6,7],date_overrides:{}}));
  const zone=[23,0].includes(new Date().getUTCHours())?'Asia/Shanghai':'UTC';
  const result=await api(path,{enabled:false,timezone:zone,daily_time:'12:30',auto_start:false,revision:0,tasks});
  navigate('daily');
  return result;
 },path);
 await page.waitForFunction(()=>state.view==='daily'&&state.dailyOperations?.settings.revision===1&&!state.busy);
 const peer=await page.context().newPage();
 await peer.goto(new URL(page.url()).origin);
 await peer.waitForFunction(()=>state.connected&&!state.busy);
 const read=()=>peer.evaluate(p=>api(p),path);
 const {today,date_override_limit:limit}=await read();
 const day=i=>new Date(Date.parse(today+'T00:00:00Z')+i*86400000).toISOString().slice(0,10);
 const overrides=start=>Object.fromEntries(Array.from({length:limit},(_,i)=>[day(i+start),false]));
 const local=overrides(1),remote=overrides(1+limit);
 const copies=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('daily-draft:v1:'))
   .map(k=>JSON.parse(sessionStorage.getItem(k)).record));
 const writes=[];
 page.on('request',r=>{if(r.method()==='POST')writes.push({path:new URL(r.url()).pathname,body:r.postDataJSON()});});
 await sizes(1024,'dark','200%',600);
 await at('#daily-week-toggle').click();
 await at('button[data-week-day="'+day(1)+'"]').click();
 await at('#daily-date-edit').click();
 await at('#daily-date-range summary').click();
 await at('#daily-date-until').fill(day(limit));
 await at('#daily-date-apply-range').click();
 check('一次连续跳过得到 16 项模板各 128 天的日期草稿',limit===128&&
   await at('#daily-date-changes [data-adjust-day]').count()===128&&writes.length===0);
 await settle();
 const stored=await copies();
 check('全部长目标与 2048 项日期调整已在同一份本页副本中，原计划未变',
   stored.length===1&&same(stored[0].base,base)&&!stored[0].pending&&
   same(stored[0].draft,{...base,tasks:base.tasks.map(t=>({...t,date_overrides:local}))})&&
   same((await read()).settings,base));
 const v2=await peer.evaluate(({path,draft})=>api(path,draft),{path,draft:{...base,tasks:base.tasks.map(t=>({...t,date_overrides:remote}))}});
 const save=at('#operations-form [type=submit]');
 await save.click();
 await at('#operations-check').click();
 await at('#daily-merge-open-dates').click();
 const apply=at('#daily-merge-apply'),jump=at('#daily-merge-jump');
 check('两份安排合并会有 256 天，16 项都需要选择完整日期安排',
  await at('[data-merge-kind=task]').count()===16&&await at('[data-merge-choice]').count()===32&&await apply.isDisabled()&&
  writes.length===1&&writes[0].body.tasks.every(t=>same(t.date_overrides,local)));
 for(let n=1;n<=16;n++){
  await jump.press('Enter');
  const entry=at('[data-merge-number="'+n+'"]'),side=n%2?'local':'remote';
  if(!await entry.evaluate(el=>el.contains(document.activeElement)))throw Error('定位异常 '+n);
  if(n===16){
   await settle();
   const metrics=await entry.evaluate(el=>{
    const field=document.activeElement,rect=field.getBoundingClientRect();
    return {visible:[rect.top+2,rect.bottom-2].every(y=>field.contains(document.elementFromPoint(rect.left+10,y))),
      overflow:Math.max(...[el,el.closest('dialog'),el.closest('.dialog-body')].map(e=>e.scrollWidth-e.clientWidth)),
      last:el.dataset.mergeNumber};
   });
   geometry.push(metrics);
   check('在 1024 × 600 深色 200% 视图中，键盘逐项跳转到最后一项仍可见',metrics.visible&&metrics.overflow<=1&&metrics.last==='16');
   await capture('last-decision');
  }
  await entry.locator('[data-merge-choice='+side+']').press('Enter');
 }
 await apply.click();
 await at('#operations-current').waitFor({state:'hidden'});
 check('只在草稿中保留选择，256 个不同日期均出现在安排清单',
  writes.length===1&&same((await read()).settings,v2)&&await at('#daily-date-changes [data-adjust-day]').count()===256);
 const expected={...v2,tasks:v2.tasks.map((t,i)=>({...t,date_overrides:i%2?remote:local}))};
 await settle();
 const merged=await copies();
 check('合并后原副本以 v2 为基准更新，逐项保留所选日期，未留下待核对标志',
   merged.length===1&&same(merged[0].base,v2)&&same(merged[0].draft,expected)&&!merged[0].pending);
 await save.click();await at('#operations-dialog').waitFor({state:'hidden'});
 const {settings,plans}=await read();
 check('仅明确保存后才更新，全部 2048 项日期调整、长目标和权限逐项一致',
   same(writes[1]?.body,expected)&&same(settings,{...expected,revision:3})&&
   writes.length===2&&writes.every(w=>w.path===path)&&!plans.length);
 check('保存成功后已移除整份日期草稿',!(await copies()).length);
 await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
