/* Transfer two unresolved save receipts. The service committed the first
   attempt and never received the second. Neither check may resubmit. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-transfer-pending',async({page,at,check,settle,sizes,capture})=>{
  const schedule='/api/workspace-schedule';
  const {current,json}=await page.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=change-assessment@2.0.0');
    const agent=await api('/api/agents',{name:'交接复核员',description:'复核签收记录',runtime:'mock',
      model:'',options:{},prompt:'核对交班单。',skills:[],mcp_servers:[],definition,revision:0});
    const base=await api(path,{revision:0,daily_time:'08:00',timezone:'UTC',enabled:false,auto_start:false,
      tasks:[{agent_id:agent.id,agent_revision:agent.revision,goal:'复核入库单',change_id:'handover117',
        grant:false,consent:false,mcp_consent:false,weekdays:[1,3],date_overrides:{'2037-08-09':false}}]});
    const sent={...base,daily_time:'09:15',tasks:[{...base.tasks[0],weekdays:[1,3,5],
      goal:'  QC-811 复核早班到货单\n核对 <交接单> & 签收日期  '}]};
    const current=await api(path,sent);
    const unsent={...current,enabled:true,auto_start:true,daily_time:'11:40',
      tasks:[{...current.tasks[0],goal:'QC-812 晚班签收人\n标注缺失凭证',grant:true,consent:true,mcp_consent:true}]};
    const item=(base,draft,updated_at)=>({updated_at,record:{base,draft,kind:'templates',
      pending:true,position:null,day:'',until:''}});
    const now=Date.now();
    const json=dailyDraftFile.encode(directorySaveOrigin(),[item(base,sent,now-1),item(current,unsent,now)]);
    navigate('daily');
    return {current,json};
  },schedule);
  const [committed,unconfirmed]=JSON.parse(json).items.map(item=>item.record);
  const ready=async()=>{
    await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='daily'&&
      state.dailyOperations?.settings.revision===2&&!state.operationSettingsFeedback?.refreshing);
    await settle();
  };
  await ready();await sizes(1440,'light','100%',900);
  const writes=[],reads=[],leaks=[];
  page.on('request',req=>{
    const path=new URL(req.url()).pathname;
    if(!path.startsWith('/api/'))return;
    if(req.method()==='GET')reads.push(path);else writes.push(path);
    if((req.url()+(req.postData()||'')).includes('QC-81'))leaks.push(path);
  });
  const copies=()=>page.evaluate(()=>Object.entries(sessionStorage).filter(([key])=>key.startsWith('daily-draft:v1:'))
    .map(([,value])=>JSON.parse(value).record).sort((a,b)=>a.base.revision-b.base.revision));
  const field=id=>at('#daily-transfer-'+id),editor=at('#operations-dialog'),feedback=at('#operation-settings-feedback');
  const drafts=at('#daily-drafts [data-daily-draft-kind=templates]');
  const resume=marker=>drafts.filter({hasText:marker}).locator('[data-daily-resume]');
  const saved=resume('QC-811'),pending=resume('QC-812'),goal=at('#daily-goal-0');
  const checkedSince=cursor=>reads.slice(cursor).includes(schedule)&&!writes.length;
  check('服务端已按第一份请求保存 v2，目标首尾空格已规范化，标签页为空',
    committed.base.revision===1&&current.revision===2&&same(unconfirmed.base,current)&&
    current.tasks[0].goal===committed.draft.tasks[0].goal.trim()&&!(await copies()).length);
  await at('#daily-draft-transfer').press('Enter');await field('dialog').waitFor();
  await field('file').setInputFiles({name:'daily-pending.json',mimeType:'application/json',buffer:Buffer.from(json)});
  await field('list').locator('input[data-transfer-select]:checked').nth(1).waitFor();
  const labels=await field('list').locator('[data-transfer-row]').allInnerTexts();
  check('两个版本都标为保存结果待核对，预览没有认定请求已成功或写入本页',
    labels.length===2&&labels.every(label=>label.includes('保存结果待核对'))&&
    (await field('preview').innerText()).includes('保存结果待核对')&&
    !(await copies()).length&&await feedback.isHidden()&&!writes.length);
  await capture('transfer-pending-review');
  await field('submit').press('Enter');await field('done').waitFor();
  check('恢复保留两份完整的原提交副本及待核对标记，不自动打开设置',
    same(await copies(),[committed,unconfirmed])&&await editor.isHidden()&&!writes.length);
  await field('done').press('Enter');await field('dialog').waitFor({state:'hidden'});await pending.waitFor();
  check('本页分别提供两个核对保存结果入口',await drafts.count()===2&&
    (await saved.innerText()).includes('核对保存结果')&&(await pending.innerText()).includes('核对保存结果'));

  const first=reads.length;
  await saved.press('Enter');await feedback.waitFor();
  await page.waitForFunction(()=>state.operationSettingsFeedback?.observed&&state.operationSettingsFeedback.revision===2);
  await settle();
  check('重新读取确认 v1 请求已保存为 v2，仅移除匹配副本，不打开编辑器或重复提交',
    checkedSince(first)&&(await feedback.innerText()).includes('v2')&&await editor.isHidden()&&
    await saved.isHidden()&&await pending.isVisible()&&same(await copies(),[unconfirmed]));
  await capture('transfer-pending-confirmed');

  await page.reload();await ready();await pending.waitFor();
  const second=reads.length;
  await pending.press('Enter');await goal.waitFor();await settle();
  check('未送达的 v2 请求重新核对后仍可编辑，保留原文、星期与时间，清楚标出未确认状态',
    checkedSince(second)&&await goal.isEnabled()&&await goal.inputValue()===unconfirmed.draft.tasks[0].goal&&
    await at('#daily-weekday-0-5').isChecked()&&await at('#schedule-time').inputValue()==='11:40'&&
    (await at('.daily-draft-resumed').innerText()).includes('未能确认')&&
    (await at('#daily-draft-status').innerText()).includes('保存待核对')&&await at('#operations-form [type=submit]').isEnabled());
  check('文件中的未保存授权、定时派发和自动启动均需重新确认，待核对原件保持不变',
    !await at('[data-task-field=grant]').isChecked()&&!await at('#schedule-enabled').isChecked()&&
    !await at('#schedule-autostart').isChecked()&&await page.evaluate(()=>['grant','consent','mcp_consent']
      .every(key=>state.dailyTaskDraft[0][key]===false))&&same(await copies(),[unconfirmed])&&!writes.length);
  await capture('transfer-pending-unconfirmed');
  await at('#daily-draft-keep').press('Enter');await editor.waitFor({state:'hidden'});await settle();
  const result=await page.evaluate(async path=>({overview:await api(path),runs:(await api('/api/runs')).counts.total}),schedule);
  check('暂存关闭后仍可核对第二份原件，服务端维持 v2，全程未提交、外发草稿或生成任务',
    await drafts.count()===1&&(await pending.innerText()).includes('核对保存结果')&&same(await copies(),[unconfirmed])&&
    same(result.overview.settings,current)&&!result.overview.plans.length&&result.runs===1&&!writes.length&&!leaks.length);
}).catch(error=>{console.error(error);process.exitCode=1;});
