/* Candidate wheel, offline wheelhouse, previous wheel without instruction
   history. Never infer the contents of revisions replaced by a legacy writer. */
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {verifyRestore}=require('./installed_restore_fixture.cjs');

async function exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback}){
  const states=[],writes=[],saved=[];
  const read=url=>page.evaluate(url=>api(url,undefined,15000,true,{workspace:state.workspaceId,requireSession:true}),url);
  const write=(url,body)=>page.evaluate(({url,body})=>api(url,body),{url,body});
  const leave=async()=>{await page.goto('about:blank');await stop();};
  const transition=async install=>{await leave();install();await start(data);await ready();};
  page.on('request',request=>{
    if(request.method()!=='POST')return;
    const url=new URL(request.url()).pathname;
    writes.push({url,revision:request.postDataJSON()?.revision});
  });
  const {definition}=await read('/api/agent-definition-default?domain=general-assistant@1.0.0');
  const body={name:'交付明细复核助手',description:'按原始凭证复核交付情况',runtime:'mock',model:'',
    options:{},skills:[],mcp_servers:[],definition};
  const instruction=({revision,prompt,updated_at,archived})=>({revision,prompt,updated_at,archived});
  const create=await write('/api/agents',{...body,revision:0,prompt:'第一版，按交付日期排序。'});
  const id=create.id,profile='/api/agents/'+id,history=profile+'/instruction-history';
  saved.push(instruction(create));
  const save=async(revision,prompt)=>{
    const result=await write(profile,{...body,revision:revision-1,prompt});
    assert.equal(result.id,id);
    assert.equal(result.revision,revision);
    assert.equal(result.prompt,prompt);
    assert.equal(result.archived,false);
    saved.push(instruction(result));
    return result;
  };
  const record=async(label,query='')=>{
    const result=await read(history+(query?'?'+query:''));
    states.push({label,query,...result});return result;
  };
  const version=n=>saved[n-1];
  const matches=(result,current,items,target=null,next=null)=>result.agent_id===id&&
    same(result.current,version(current))&&same(result.items,items.map(version))&&
    same(result.target,target===null?null:version(target))&&result.next_before===next;
  const show=async(label,expected)=>{
    await page.evaluate(id=>navigate('agents',id),id);
    await at('#agent-detail-tab-instructions').click();
    await at('#agent-instruction-history').press('Enter');
    const dialog=at('#instruction-history-dialog');
    await dialog.waitFor();
    await dialog.locator('[data-instruction-revision="'+expected[0]+'"]').waitFor();
    const list=await dialog.locator('[data-instruction-revision]').evaluateAll(nodes=>
      nodes.map(node=>Number(node.dataset.instructionRevision)));
    await page.screenshot({path:path.join(output,label+'.png')});
    assert.deepEqual(list,expected);
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  };

  const legacy=await save(2,'第二版 📦\n按交付日期和负责人核对。\n\n标记 <待签收>。');
  check('旧版创建 v1 并保存 v2，升级前可逐字读取当前指令',
    create.revision===1&&legacy.prompt!==create.prompt&&same(await read(profile),legacy)&&writes.length===2);
  await transition(upgrade);
  const initial=await record('upgraded','revision=1');
  check('初次升级保留 v2 原文和时间，未留存的 v1 没有历史条目也不能精确命中',
    matches(initial,2,[])&&same(await read(profile),legacy)&&writes.length===2);
  const third=await save(3,'第三版，按项目逐项确认。\n附交付负责人。');
  const captured=await record('saved-v3','revision=2');
  check('新版保存 v3 后历史只包含实际替换的 v2，精确读取与旧版记录完全一致',
    matches(captured,3,[2],2)&&matches(await record('still-missing-v1','revision=1'),3,[2])&&
    same(await read(profile),third));
  await transition(rollback);
  check('回退后旧应用可读取新版保存的 v3 指令与配置',same(await read(profile),third));
  const fourth=await save(4,'回退期间保存的第四版。\n复核人：交付组 🧭');
  check('旧应用可在同一目录继续保存并回读 v4',same(await read(profile),fourth)&&writes.length===4);
  await transition(upgrade);
  const gap=await record('reupgraded','revision=3');
  check('再次升级后 v4 可读，旧应用覆盖的 v3 不由 v2 或 v4 冒充',
    matches(gap,4,[2])&&same(await read(profile),fourth));
  check('回退前已保存的 v2 仍可精确读取，查询没有补写版本',
    matches(await record('surviving-v2','revision=2'),4,[2],2)&&writes.length===4);
  const fifth=await save(5,'第五版，逐项核对日期。\n\n保留原始证据和签字记录。');
  const latest=await record('saved-v5','revision=4');
  check('继续保存 v5 仅新增 v4，历史保持 v4、v2 原始顺序和时间',
    matches(latest,5,[4,2],4)&&same(await read(profile),fifth));
  check('跨缺口翻查仅返回已有版本，缺失版本仍无法定位',
    matches(await record('before-v4','before=4&revision=3'),5,[2])&&
    matches(await record('before-v2','before=2&revision=1'),5,[]));
  await show('reupgraded-v5',[4,2]);
  await leave();
  const backup=cli('--data-dir',data,'backup',archive);
  const verified=cli('verify-backup',archive),restored=cli('restore-backup',archive,copy);
  check('含版本间隔的智能体可离线备份、核验并恢复到独立目录',
    backup.valid&&verified.valid&&restored.valid&&writes.length===5);
  const hashes=await originalHashes();
  await start(copy);await ready();
  check('恢复后的 v5 及两份真实历史与源目录完全相同，版本间隔仍保留',
    same(await read(profile),fifth)&&same(await record('restored','revision=4'),latest)&&
    matches(await record('restored-gap','revision=3'),5,[4,2]));

  // The first page now contains v13 through v4. The earlier v2 is accessible
  // by direct lookup as well as via the actual continuation cursor.
  for(let n=6;n<=14;n++)await save(n,'恢复演练第 '+n+' 版。\n复核交付清单，保留原始凭据。');
  const firstPage=await record('page-one','revision=2');
  const newest=Array.from({length:10},(_,i)=>13-i);
  check('副本继续保存到 v14，首页只显示十项，仍能跨页直接读取 v2',
    matches(firstPage,14,newest,2,4));
  const previous=await record('page-two','before='+firstPage.next_before+'&revision=3');
  check('按实际游标翻到 v2，跨越缺失的 v3 后没有重项、补项或遗漏',
    matches(previous,14,[2])&&same([...firstPage.items,...previous.items],newest.concat(2).map(version)));
  await show('restored-v14',newest);
  const expected=saved.map(({revision})=>({url:revision===1?'/api/agents':profile,revision:revision-1}));
  check('仅按预期写入十四次配置，浏览历史未创建任务，源库文件保持不变',
    same(writes,expected)&&(await read('/api/runs')).counts.total===0&&same(await originalHashes(),hashes));
  return {states,writes,unchanged_files:hashes};
}

verifyRestore('agent-instruction',exercise,...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
