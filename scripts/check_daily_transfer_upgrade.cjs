/* Offline upgrade exercise. Supply candidate wheel, local dependency
   wheelhouse and the preceding wheel with tab drafts but no file transfer. */
'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
 const endpoint='/api/workspace-schedule',origin=new URL(page.url()).origin;
 const reads=[],writes=[],errors=[];
 const capture=(tab,name)=>tab.screenshot({path:path.join(output,name+'.png')});
 const request=(tab,url,body)=>tab.evaluate(({url,body})=>api(url,body),{url,body});
 const stored=tab=>tab.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('daily-draft:v1:'))
  .map(k=>JSON.parse(sessionStorage.getItem(k))));
 const observe=(tab,who)=>tab.on('request',r=>{
  const url=new URL(r.url()).pathname;
  if(url.startsWith('/api/')&&r.method()!=='GET')
   writes.push({who,url,method:r.method(),revision:r.postDataJSON()?.revision});
 });
 const daily=async(tab,revision)=>{
  await tab.evaluate(()=>navigate('daily'));
  await tab.waitForFunction(v=>state.view==='daily'&&state.connected&&!state.busy&&
   !state.operationSettingsFeedback?.refreshing&&state.dailyOperations?.settings.revision===v,revision);
  await tab.locator('#daily-settings').waitFor();
 };
 const leave=async tab=>{await tab.goto('about:blank');await stop();};
 const {definition}=await request(page,'/api/agent-definition-default?domain=change-assessment@2.0.0');
 const agent=await request(page,'/api/agents',{name:'签收审核员',description:'核对签收单',runtime:'mock',model:'',
  options:{},prompt:'复核今日交接材料。',skills:[],mcp_servers:[],revision:0,definition});
 const task={agent_id:agent.id,agent_revision:agent.revision,grant:false,consent:false,mcp_consent:false,
  weekdays:[1,2,3,4,5,6,7],date_overrides:{}};
 const timezone=[15,16,17].includes(new Date().getUTCHours())?'UTC':'Asia/Shanghai';
 const first=await request(page,endpoint,{revision:0,enabled:false,auto_start:false,daily_time:'09:15',timezone,tasks:[
  {...task,change_id:'delivery009',goal:'核对早班签收数量'},
  {...task,execution_mode:'conversation',change_id:'night',goal:'核对夜班交接清单'}
 ]});
 const plan=await request(page,'/api/daily-plans/generate',{});
 const verify=async(tab,label,expected,copies)=>{
  const {settings,plans}=await request(tab,endpoint),runs=(await request(tab,'/api/runs')).counts.total;
  const count=(await stored(tab)).length;
  reads.push({label,settings,plan:plans[0]?.id,planRevision:plans[0]?.schedule_revision,runs,copies:count});
  check(label+'设置及本页副本数正确，原计划保持 v1，没有新任务',
   same(settings,expected)&&same(plans,[plan])&&plan.schedule_revision===1&&runs===0&&count===copies);
 };
 const text='复核早班交接单 📋\n核对 <签收时间> & 经手人';
 const input={...first,daily_time:'12:45',tasks:[{...first.tasks[0],goal:text},first.tasks[1]]};
 const second={...input,revision:2};
 const trigger='#daily-draft-transfer',resume='#daily-drafts [data-daily-resume]';
 const grant='[data-daily-task="0"] [data-task-field=grant]';
 const select='#daily-transfer-list input[data-transfer-select]';
 const submit='#daily-transfer-submit',dialog='#daily-transfer-dialog';
 observe(page,'source');
 await daily(page,1);
 await at('#daily-settings').click();
 await at('#daily-goal-0').fill(text);
 await at(grant).check();
 await at('#daily-schedule-options > summary').click();
 await at('#schedule-time').fill(input.daily_time);
 await at('#schedule-enabled').check();
 await at('#schedule-autostart').check();
 await at('#daily-draft-keep').click();
 await at('#operations-dialog').waitFor({state:'hidden'});
 await at(resume).waitFor();
 const [source]=await stored(page);
 check('旧包只提供本页暂存，保留修改的目标、时间及尚未生效的授权选项',
  !await at(trigger).count()&&same(source.record.base,first)&&source.record.draft.tasks[0].goal===text&&
  source.record.draft.daily_time===input.daily_time&&source.record.draft.tasks[0].grant&&
  source.record.draft.enabled&&source.record.draft.auto_start&&!writes.length);
 await verify(page,'旧包暂存后',first,1);
 await capture(page,'original-draft');

 await leave(page);upgrade();await start(data);await ready();await daily(page,1);
 await verify(page,'原目录升级后',first,1);
 check('新包识别旧包的草稿，未重写原始副本',
  await at(trigger).isVisible()&&await at(resume).isVisible()&&same(await stored(page),[source]));
 await at(trigger).click();
 await at(select).waitFor();
 check('备份前需要主动选择草稿',!await at(select).isChecked()&&await at(submit).isDisabled());
 await at(select).check();
 const [file]=await Promise.all([page.waitForEvent('download'),at(submit).click()]);
 const filename=file.suggestedFilename();
 check('浏览器下载计划草稿 JSON 文件',filename==='daily-drafts.json');
 const saved=path.join(output,filename);
 await file.saveAs(saved);
 const bytes=await fs.readFile(saved,'utf8'),packet=JSON.parse(bytes);
 check('真实文件保留旧包的计划快照和编辑内容，不含本页存储标识或当前会话令牌',
  packet.format==='agent-framework/daily-drafts'&&packet.version===1&&packet.created_at>0&&packet.origin===source.origin&&
  same(packet.items,[{updated_at:source.at,record:source.record}])&&!bytes.includes(source.key)&&
  !bytes.includes(source.stamp)&&!bytes.includes(await page.evaluate(()=>state.meta.csrf_token))&&
  same(await stored(page),[source])&&!writes.length);
 await capture(page,'upgrade-download');
 await at('#daily-transfer-close').click();
 await at(dialog).waitFor({state:'hidden'});
 await at('#daily-drafts [data-daily-forget]').click();
 await at('#confirm-submit').click();
 await at(resume).waitFor({state:'hidden'});
 await verify(page,'通过界面移除原副本后',first,0);
 await leave(page);

 const backup=cli('--data-dir',data,'backup',archive),verified=cli('verify-backup',archive);
 const hashes=await originalHashes();
 const restored=cli('restore-backup',archive,copy);
 check('离线完整备份通过校验并还原到独立目录，原库未变',
  backup.valid&&verified.valid&&restored.valid&&same(await originalHashes(),hashes)&&!writes.length);
 const target=await page.context().browser().newPage({reducedMotion:'reduce',viewport:{width:1280,height:800}});
 target.setDefaultTimeout(12000);
 target.on('pageerror',e=>errors.push(e.message));
 observe(target,'restored');
 const find=selector=>target.locator(selector);
 const boot=async revision=>{
  await start(copy);
  await target.goto(origin,{waitUntil:'domcontentloaded'});
  await target.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench');
  await daily(target,revision);
 };
 try{
  await boot(1);
  await verify(target,'空白浏览器打开还原目录后',first,0);
  check('还原目录保留账号和空间，未自动带入浏览器草稿',
   await target.evaluate(()=>directorySaveOrigin())===source.origin&&!await find(resume).count()&&!writes.length);
  await find(trigger).click();
  await find('#daily-transfer-file').setInputFiles(saved);
  await find(select+':checked').waitFor();
  check('读取下载文件仅预览，待用户确认后才能恢复',
   await find(submit).isEnabled()&&(await find('#daily-transfer-preview').textContent()).includes(text)&&
   !(await stored(target)).length&&!writes.length);
  await capture(target,'restore-preview');
  await find(submit).click();
  await find('#daily-transfer-done').click();
  await find(dialog).waitFor({state:'hidden'});
  await find(resume).waitFor();
  const [entry]=await stored(target);
  check('恢复仅在草稿列表新建独立副本，未打开编辑器或保存设置',
   entry.key!==source.key&&entry.stamp!==source.stamp&&same(entry.record,source.record)&&
   await find('#operations-dialog').isHidden()&&!writes.length);
  await verify(target,'文件恢复到本页后',first,1);
  await capture(target,'restored-list');
  await find(resume).click();
  await find('#daily-goal-0').waitFor();
  check('手动继续编辑恢复目标和时间，未继承写入授权、定时派发或自动启动',
   await find('#daily-goal-0').inputValue()===text&&await find('#schedule-time').inputValue()===input.daily_time&&
   !await find(grant).isChecked()&&!await find('#schedule-enabled').isChecked()&&
   !await find('#schedule-autostart').isChecked()&&!writes.length);
  await verify(target,'继续编辑尚未保存时',first,1);
  await capture(target,'restored-editor');
  const [response]=await Promise.all([
   target.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==='POST'),
   find('#operations-form [type=submit]').click()
  ]);
  await find('#operations-dialog').waitFor({state:'hidden'});
  await target.waitForFunction(()=>!state.busy&&!state.operationSettingsFeedback?.refreshing&&
   state.dailyOperations?.settings.revision===2);
  check('明确保存只按 v1 提交一次已核对的修改，清除接收页副本',
   response.ok()&&same(response.request().postDataJSON(),input)&&same(await response.json(),second)&&
   writes.length===1&&await find(resume).isHidden());
  await verify(target,'接收页明确保存后',second,0);

  await leave(target);rollback();await boot(2);
  await verify(target,'还原目录回退到旧包后',second,0);
  check('旧包能读取新版保存的计划，未重新出现草稿或备份入口',
   !await find(trigger).count()&&!await find(resume).count()&&same(await target.evaluate(()=>state.dailyOperations.settings),second));
  await capture(target,'rollback');
  await leave(target);upgrade();await boot(2);
  await verify(target,'还原目录再次升级后',second,0);
  check('再次升级恢复备份入口，全流程仅明确保存一次，下载文件和源数据库均未改变',
   await find(trigger).isVisible()&&!await find(resume).count()&&
   same(writes,[{who:'restored',url:endpoint,method:'POST',revision:1}])&&
   await fs.readFile(saved,'utf8')===bytes&&same(await originalHashes(),hashes)&&!errors.length);
  await capture(target,'upgraded-again');
  return {reads,writes,download:filename};
 }catch(error){
  await capture(target,'restored-failure').catch(()=>{});
  throw error;
 }finally{await target.close();}
}
verifyRestore('daily-transfer',exercise,...process.argv.slice(2,5)).catch(error=>{console.error(error);process.exitCode=1;});
