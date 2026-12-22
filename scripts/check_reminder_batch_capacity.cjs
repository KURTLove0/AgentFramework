/* Optional high-volume check. Every row is a real reminder attached to a
 * separate, completed mock task in the fixture's private temporary workspace. */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

const started=performance.now();
verifyQueuedMessages('reminder-batch-capacity',async({page,at,first,check,settle,capture,sizes,geometry})=>{
  const catalog='/api/task-reminders',batch=catalog+'/batch';
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const stamp=(await read(catalog)).now;
  const ids=await page.evaluate(async({first,stamp})=>{
    const agent=state.detail.run.snapshot.agent_profile,ids=[first];
    const seed=async(id,index)=>{
      const end=Date.now()+30000;
      for(;;){
        const {conversation:c}=await api('/api/tasks/'+id);
        if(c.id===id&&c.turns.length===1&&c.turns[0].status==='SUCCEEDED'&&!c.active)break;
        if(Date.now()>end)throw Error('第 '+(index+1)+' 个模拟任务未完成');
        await new Promise(resolve=>setTimeout(resolve,90));
      }
      // Distinct due times fix the catalog ordering independently of which
      // mock completed first. All are overdue, including the last record.
      await api('/api/tasks/'+id+'/reminder',{revision:0,status:'scheduled',
        due_at:stamp-86400+index*60,note:'核对签收单 '+String(index+1).padStart(3,'0')});
      return id;
    };
    await seed(first,0);
    for(let offset=1;offset<=100;offset+=4){
      const next=await Promise.all(Array.from({length:4},async(_,i)=>{
        const index=offset+i;
        const {run}=await api('/api/tasks',{agent_id:agent.id,agent_revision:agent.revision,
          request_id:crypto.randomUUID(),clear_draft:false,goal:'复核第 '+(index+1)+' 批货物的交付时间'});
        return seed(run.run_id,index);
      }));
      ids.push(...next);
    }
    navigate('workbench');
    return ids;
  },{first,stamp});
  await page.waitForFunction(()=>state.connected&&state.view==='workbench'&&!state.selected&&!state.busy);
  const records=async()=>{
    const {items}=await read(catalog);
    assert.equal(items.length,101);
    return new Map(items.map(row=>[row.task_id,row]));
  };
  const due=async()=> (await read('/api/attention')).due_reminder_count;
  const before=await records();
  check('101 个独立模拟任务均已完成首轮，每个任务恰有一项到期提醒',
    ids.length===101&&new Set(ids).size===101&&before.size===101&&await due()===101&&
    ids.every((id,i)=>{
      const r=before.get(id)?.reminder;
      return r?.status==='scheduled'&&r.revision===1&&r.due_at===stamp-86400+i*60;
    }));
  const last=ids[100],excluded=ids[99],selected=[...ids.slice(0,99),last];
  const dialog=at('#task-reminders-dialog'),field=id=>at('#reminder-batch-'+id);
  const list=field('list'),all=field('all'),submit=field('submit'),result=field('result');
  const boxes=list.locator('input[data-batch-reminder]');
  const chosen=()=>boxes.evaluateAll(nodes=>nodes.filter(n=>n.checked).map(n=>n.dataset.batchReminder));
  const press=async key=>{await page.keyboard.press(key);await settle();};
  const focus=async id=>list.evaluate((list,id)=>{
    const candidates=[...list.querySelectorAll('input[data-batch-reminder]')].filter(n=>n.tabIndex===0);
    const node=document.activeElement;
    if(candidates.length!==1||candidates[0]!==node||node.dataset.batchReminder!==id)return false;
    const r=node.getBoundingClientRect(),b=list.getBoundingClientRect();
    return r.top>=b.top-1&&r.bottom<=b.bottom+1&&r.left>=b.left-1&&r.right<=b.right+1;
  },id);
  const layout=async(stage,label,action)=>{
    await settle();
    const info=await dialog.evaluate((d,action)=>{
      const b=d.getBoundingClientRect(),button=d.querySelector('#reminder-batch-'+action);
      const r=button.getBoundingClientRect();
      const panels=[document.documentElement,d,...d.querySelectorAll(
        '.structured-dialog-form,.dialog-head,.dialog-foot,.reminder-feedback,.reminder-batch-bar,'+
        '#reminder-batch-view,#reminder-batch-edit,#reminder-batch-list,#reminder-batch-options,'+
        '#reminder-batch-summary,#reminder-batch-rows'
      )].filter(node=>node.clientWidth>0);
      return {width:innerWidth,height:innerHeight,font:parseFloat(getComputedStyle(document.documentElement).fontSize),
        fits:b.left>=-1&&b.top>=-1&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1,
        visible:r.height>0&&r.top>=0&&r.bottom<=innerHeight&&
          button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),
        overflow:panels.filter(node=>node.scrollWidth>node.clientWidth+2)
          .map(node=>[node.id||node.className||node.tagName,node.scrollWidth,node.clientWidth])};
    },action);
    geometry.push({stage,...info});
    await capture('reminder-capacity-'+stage);
    if(!info.visible||!info.fits||info.overflow.length)console.error(stage,info);
    check('1024×600、200% 下'+label+'无横向溢出且主按钮可见',
      info.width===1024&&info.height===600&&info.font===32&&info.fits&&info.visible&&!info.overflow.length);
  };
  const posts=[],unexpected=[];
  page.on('request',r=>{
    const path=new URL(r.url()).pathname;
    if(r.method()==='POST'&&path===batch)posts.push(r.postDataJSON());
    else if(!['GET','HEAD'].includes(r.method()))unexpected.push(path);
  });
  const transact=async(action,revision,original)=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===batch&&r.request().method()==='POST'),
      submit.press('Enter')
    ]);
    assert(response.ok(),'整批提交返回 '+response.status());
    await result.waitFor();await settle();
    const {receipt}=await response.json(),attempt=posts.at(-1);
    const items=selected.map(task_id=>({task_id,revision}));
    assert.deepEqual(attempt,original?{action,request_id:attempt.request_id,original_id:original}:
      {action,request_id:attempt.request_id,items});
    assert.deepEqual(receipt,{request_id:attempt.request_id,action,original_id:original??null,
      due_at:null,items:items.map(item=>({...item,result_revision:revision+1}))});
    assert.deepEqual(await read(batch+'/'+attempt.request_id),{receipt});
    return attempt.request_id;
  };
  const verifyRows=async(status,revision)=>{
    const data=await records();
    assert.equal(data.size,101);
    for(const id of selected){
      const original=before.get(id),row=data.get(id);
      assert(Number.isSafeInteger(row.reminder.updated_at));
      assert.deepEqual(row,{...original,reminder:{...original.reminder,status,revision,updated_at:row.reminder.updated_at}});
    }
    return same(data.get(excluded),before.get(excluded));
  };
  await sizes(1024,'dark','200%',600);
  await at('#workbench-reminders').click();
  await at('#reminder-refresh[aria-busy=false]').waitFor();
  await at('#reminder-batch').click();await list.waitFor();await settle();
  check('按提醒时间列出全部 101 条且初始未选中，列表仅首项可用 Tab 访问',
    same(await boxes.evaluateAll(nodes=>nodes.map(n=>n.dataset.batchReminder)),ids)&&
    !(await chosen()).length&&await focus(first)&&await all.innerText()==='选满 100 项');
  await press('End');assert(await focus(last));
  await press('ArrowUp');assert(await focus(excluded));
  await press('ArrowDown');assert(await focus(last));
  await press('Home');assert(await focus(first));
  await press('End');
  check('Home、End 和上下键移动唯一焦点并把复选框滚入视野，不改变选择',
    await focus(last)&&!(await chosen()).length);
  await all.click();await settle();
  assert.deepEqual(await chosen(),ids.slice(0,100));
  await boxes.last().press('Space');await settle();
  check('从空选区填满后，再次手动勾选第 101 行会提示已达上限',
    await focus(last)&&same(await chosen(),ids.slice(0,100))&&await all.isDisabled()&&
    (await at('#reminder-error').innerText()).includes('100'));
  await field('clear').click();await settle();
  assert(await all.isEnabled()&&!(await chosen()).length);
  await boxes.last().focus();
  await press('Space');
  check('先用键盘勾选末项，仅第 101 条被选中',same(await chosen(),[last]));
  await press('Tab');
  assert(!await list.evaluate(el=>el.contains(document.activeElement)));
  await press('Shift+Tab');
  check('Tab 一次离开长列表，反向 Tab 回到之前的末项',await focus(last));
  await all.click();await settle();
  check('补齐最前 99 条并保留手选末项，达到上限后禁用选满按钮',
    same(await chosen(),selected)&&await all.isDisabled()&&!posts.length);
  await boxes.nth(99).press('Space');await settle();
  check('再手动勾选第 100 行时拦截超限，已有 100 项保持不变',
    same(await chosen(),selected)&&await all.isDisabled()&&await focus(excluded)&&
    (await at('#reminder-error').innerText()).includes('100')&&!posts.length);
  await layout('selection','选择页','review');
  await field('complete').click();
  await field('review').click();await submit.waitFor();
  const titles=()=>field('rows').locator('li > strong').allTextContents();
  const expectedTitles=selected.map(id=>before.get(id).title);
  check('完成确认页逐条列出选中的 100 条，未夹入跳过的第 100 行',
    same(await titles(),expectedTitles)&&!posts.length&&same(await records(),before));
  await layout('review','完成确认页','submit');
  const original=await transact('complete',1);
  check('一次完成 100 项，逐条核对回执、备注与版本，未选项完全不变，到期计数剩 1',
    posts.length===1&&same(await titles(),expectedTitles)&&await verifyRows('completed',2)&&await due()===1);
  await layout('completed','完成结果页','undo');
  await field('undo').click();await submit.waitFor();
  check('撤销确认页对应同一批 100 项，确认前没有再次写入',
    same(await titles(),expectedTitles)&&posts.length===1);
  await layout('undo','撤销确认页','submit');
  const reversal=await transact('undo',2,original);
  check('整批撤销恢复原时间和备注，选中项版本各增一次，未选项原版本不动，到期计数恢复 101',
    reversal!==original&&posts.length===2&&await verifyRows('scheduled',3)&&await due()===101);
  await at('#reminder-back').click();await at('#reminder-refresh[aria-busy=false]').waitFor();
  check('重新读取目录仍有 101 项，除了批量完成和撤销未发起任何写请求',
    await at('button[data-reminder-task]').count()===101&&posts.length===2&&!unexpected.length);
  console.log('Elapsed '+Math.round((performance.now()-started)/1000)+'s');
});
