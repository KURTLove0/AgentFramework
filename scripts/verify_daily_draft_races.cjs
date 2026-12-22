/* A delayed read must not outlive the action that requested it. Exercise
   both a superseded resume and a page change during merge verification. */
'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('daily-draft-races',async({page,at,check,settle,capture})=>{
  const path='/api/workspace-schedule';
  const peer=await page.context().newPage(),errors=[],writes=[];
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(new URL(page.url()).origin);
  await peer.waitForFunction(()=>state.connected&&!state.busy);
  const base=await peer.evaluate(async path=>{
    const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
    const agent=await api('/api/agents',{name:'发货凭据审核员',description:'按站点核对凭据',runtime:'mock',
      options:{},model:'',prompt:'核对签收情况。',skills:[],mcp_servers:[],definition,revision:0});
    return api(path,{revision:0,enabled:false,auto_start:false,daily_time:'10:30',timezone:'UTC',
      tasks:[{change_id:'handover',execution_mode:'conversation',goal:'按站点整理签收凭据',agent_id:agent.id,
        agent_revision:agent.revision,weekdays:[1,3,5],date_overrides:{},grant:false,consent:false,mcp_consent:false}]});
  },path);
  const read=()=>peer.evaluate(p=>api(p),path);
  const runs=()=>peer.evaluate(async()=>(await api('/api/runs')).counts.total);
  const count=await runs();
  const records=()=>page.evaluate(()=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('daily-draft:v1:')));
  const go=async view=>{
    await page.evaluate(v=>{location.hash='#/'+v;},view);
    await page.waitForFunction(v=>state.connected&&state.view===v&&!state.busy&&state.routeHash===location.hash&&
      document.querySelector('#content')?.getAttribute('aria-busy')!=='true',view);
    await settle();
  };
  await page.bringToFront();await go('daily');
  page.on('request',req=>{
    const name=new URL(req.url()).pathname;
    if(req.method()!=='GET'&&name.startsWith('/api/'))writes.push(name);
  });
  const settings=at('#daily-settings'),dialog=at('#operations-dialog'),goal=at('#daily-goal-0');
  const keep=at('#daily-draft-keep'),resume=at('#daily-drafts [data-daily-resume]');
  const save=at('#operations-form [type=submit]'),merge=at('#daily-merge'),apply=at('#daily-merge-apply');
  const local=merge.locator('[data-merge-choice=local]'),remote=merge.locator('[data-merge-choice=remote]');
  const text='本页调整发货凭据\n补记领取人和签收时间';
  await settings.click();await goal.fill(text);await keep.click();
  await dialog.waitFor({state:'hidden'});await resume.waitFor();
  const original=await records();
  check('暂存后只有一份本页草稿，原计划设置没有变化',
    original.length===1&&JSON.parse(original[0][1]).record.draft.tasks[0].goal===text&&
    same((await read()).settings,base)&&!writes.length);

  // Arm the delay during the actual click so a polling GET cannot consume it.
  // Let the real request and JSON parse finish before pausing delivery. This
  // also covers a transport finishing despite a subsequent navigation abort.
  const hold=async(button,fail=false)=>{
    await page.evaluate(({path,selector,fail})=>{
      const state=window.draftRead={};
      const gate=new Promise(resolve=>{state.release=resolve;});
      document.addEventListener('click',function arm(event){
        if(!event.target.closest(selector))return;
        document.removeEventListener('click',arm,true);
        const original=window.fetch;
        window.fetch=async(input,options)=>{
          if(input!==path||options?.method!=='GET')return original(input,options);
          window.fetch=original;
          const response=await original(input,options);
          const parse=response.json.bind(response);
          const result=fail?new Response(null,{status:503}):response;
          result.json=async()=>{
            const packet=await parse();
            state.revision=packet.settings.revision;
            await gate;
            state.returned=true;
            return fail?{error:'模拟暂时无法读取计划'}:packet;
          };
          return result;
        };
      },true);
    },{path,selector:button===resume?'[data-daily-resume]':'#daily-merge-apply',fail});
    await button.click();
    await page.waitForFunction(()=>!!window.draftRead.revision);
    return page.evaluate(()=>window.draftRead.revision);
  };
  const release=async()=>{
    await page.evaluate(()=>window.draftRead.release());
    await page.waitForFunction(()=>window.draftRead.returned);await settle();
  };
  check('恢复正在读取 v1 时，草稿入口提示核对中',
    await hold(resume)===1&&await resume.getAttribute('aria-busy')==='true'&&await dialog.isHidden());
  await settings.click();await goal.waitFor();
  check('恢复请求未完成时另开设置，编辑器使用当前已保存的目标',
    await goal.inputValue()===base.tasks[0].goal&&same(await records(),original));
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  await release();
  check('打开又关闭新编辑器后迟到的恢复结果不会重新打开旧窗口',
    await dialog.isHidden()&&await resume.isVisible()&&await resume.getAttribute('aria-busy')!=='true'&&
    same(await records(),original)&&!writes.length);
  await capture('resume-superseded');
  await hold(resume,true);await release();
  await at('#daily-drafts .daily-draft-alert').waitFor();
  check('恢复读取失败保留原始副本，允许再次读取',
    await dialog.isHidden()&&await resume.isEnabled()&&same(await records(),original)&&!writes.length);
  await capture('resume-read-failed');
  await resume.click();await goal.waitFor();await settle();
  check('重新读取后仍可继续原目标，未自动保存',await goal.inputValue()===text&&!writes.length);
  await keep.click();await dialog.waitFor({state:'hidden'});await resume.waitFor();

  const current=await peer.evaluate(({path,base})=>api(path,{...base,
    tasks:[{...base.tasks[0],goal:'另一窗口先核对仓库和站点'}]}),{path,base});
  const beforeMerge=await records();
  await resume.click();await merge.waitFor();await settle();
  check('另一窗口更新同一模板后，必须重新核对本页草稿和 v2',
    current.revision===2&&await apply.isDisabled()&&await local.isVisible()&&await remote.isVisible()&&
    (await merge.innerText()).includes(text)&&(await merge.innerText()).includes(current.tasks[0].goal));
  await local.click();
  check('合并前重读 v2 期间不能重复应用或提交设置',
    await hold(apply)===2&&await apply.isDisabled()&&await save.isDisabled()&&!writes.length);
  await go('agents');
  check('离开每日任务后旧窗口立即关闭，原草稿保留',
    await dialog.isHidden()&&!await at('dialog[open]').count()&&same(await records(),beforeMerge));
  await release();
  check('合并核对的迟到响应不覆盖智能体目录，不触发写入',
    await page.evaluate(()=>state.view==='agents'&&location.hash==='#/agents')&&await dialog.isHidden()&&
    same(await records(),beforeMerge)&&same((await read()).settings,current)&&!writes.length);
  await capture('late-merge-agents');
  await go('daily');await resume.waitFor();await resume.click();await merge.waitFor();await settle();
  check('回到每日任务仍可合并，离开前的选择没有自动沿用',
    await local.getAttribute('aria-pressed')==='false'&&await remote.getAttribute('aria-pressed')==='false'&&
    await apply.isDisabled()&&same(await records(),beforeMerge));
  await capture('resume-merge-again');
  await local.click();await apply.click();await goal.waitFor();await settle();
  check('重新选择后继续编辑原稿，始终未提交设置、生成计划或启动任务',
    await goal.inputValue()===text&&await save.isEnabled()&&same((await read()).settings,current)&&
    !(await read()).plans.length&&await runs()===count&&!writes.length&&!errors.length);
  await peer.close();
}).catch(error=>{console.error(error);process.exitCode=1;});
