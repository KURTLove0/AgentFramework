/* Assertion evidence review in disposable local data; no external model or action execution. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function verifyEvidence(name,run) {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), name+'-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python'), ['-m', 'agent_framework', '--data-dir', path.join(output, 'data'), '--tenant', 'ui-ontology-evidence', 'serve', '--host', '127.0.0.1', '--port', String(port), '--principal', 'reviewer'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [];
  const check = (name, condition) => { if(!condition)console.error('Last geometry: '+JSON.stringify(geometry.at(-1)));assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
  try {
    const url = 'http://127.0.0.1:' + port;
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw new Error('Test service failed: ' + serverLog);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const page = await browser.newPage({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => {console.error(error.stack||error.message);errors.push(error.message);});
    await page.goto(url);
    await page.waitForFunction(() => state.connected && !state.busy);
    await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      window.auditAgent=await api('/api/agents',{name:'通用材料核对助理—'+('完整岗位说明'.repeat(9)),description:'整理本地材料。',runtime:'mock',model:'',options:{},prompt:'核对材料。',skills:[],mcp_servers:[],revision:0,definition});
      const repeated='需在发布前核对材料与责任人。';
      const raw='交付流程 🚀 首次说明。'+repeated+'\r\n补充说明 <reference> & 原文。\r\n'+Array.from({length:105},(_,i)=>'第 '+(i+1)+' 段｜项目需要核对负责人、材料来源与交付条件。').join('\n')+'\n最终确认 🚀 '+repeated+'\n末尾记录。';
      const refs=[];
      for(const [i,text] of [raw,'另一份来源中的逐字引文。保持来源独立。'].entries()){
        const source=await api('/api/knowledge/assets',{kind:'KNOWLEDGE',title:i?'补充说明与评审记录':'项目交付核对清单'+('与跨团队配合说明'.repeat(17)),content:{text},source_uri:'https://example.invalid/evidence-'+i,source_version:'1',visibility:'PROJECT',effective_at:Date.now()/1000-3600,effective_until:Date.now()/1000+86400});
        await api('/api/knowledge/assets/'+source.ref+'/review',{});await api('/api/knowledge/assets/'+source.ref+'/publish',{});refs.push(source.ref);
      }
      const proposal=await api('/api/learning-proposals',{request_id:crypto.randomUUID(),purpose:'ontology',source_refs:refs,agent_id:auditAgent.id,agent_revision:auditAgent.revision,instruction:'提取业务概念。',operational:true});
      const output=proposal.output;
      output.name='项目交付与评审本体'+('跨团队协作与交付标准'.repeat(14))+'完整标题';
      output.description='说明 <reference> & 原文。\n'+('项目交付需要明确负责人，发布前应核对材料与验收记录。'.repeat(55))+'完整说明末尾';
      output.concepts[0].label='项目交付规则与核对事项'+('跨团队核验要求'.repeat(14));
      output.concepts[0].source_refs=refs;
      output.concepts[0].properties=Array.from({length:10},(_,i)=>({id:'field-'+i,label:'验收属性'+i,type:'string',description:'需要检查的说明'}));
      output.concepts[1].source_refs=[refs[1]];
      output.concepts[0].definition='交付项目必须在发布前核对材料与负责人。';
      output.relations=[{source:output.concepts[0].id,predicate:'REQUIRES',target:output.concepts[1].id,source_refs:refs}];
      const prop=(id,label,type)=>({id,label,type,description:'对象取值范围',min_count:1,max_count:1,min_value:type==='number'?0:null,max_value:type==='number'?20:null,enum_values:[]});
      output.model.object_types=[{id:'project',label:'交付项目',concept_id:output.concepts[0].id,primary_key:'key',properties:[prop('key','标识','string'),prop('count','数量','number'),prop('done','完成','boolean')],source_refs:refs}];
      output.model.link_types=[{id:'related',label:'相关项目',source_type:'project',target_type:'project',cardinality:'ONE_TO_MANY',source_refs:refs}];
      output.model.objects=['one','two'].map(id=>({id,type_id:'project',values:{key:id,count:0,done:false},source_refs:refs}));
      output.model.links=[{source:'one',target:'two',type_id:'related',source_refs:refs}];
      output.model.action_types=[{id:'read-project',label:'读取发布信息',target_type:'project',capability_ref:'change.read@1.0.0',source_refs:refs}];
      const saved=await api('/api/learning-proposals/'+proposal.id,{revision:proposal.revision,output});
      const ontology=(await api('/api/learning-proposals/'+proposal.id+'/deposit',{revision:saved.revision,item_ids:['ontology']})).receipt.assets[0];
      await api('/api/knowledge/assets/'+ontology.ref+'/review',{});await api('/api/knowledge/assets/'+ontology.ref+'/publish',{});
      const other=await api('/api/workspaces',{name:'断言隔离空间',business:'校核',scenario:'仅测试',description:'临时',revision:0});
      window.evidenceFixture={refs,raw,repeated,ref:ontology.ref,first:'concept:'+output.concepts[0].id,second:'concept:'+output.concepts[1].id,other:other.id};
      navigate('library');
    });
    await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library);await page.locator('#hub-tab-ontology').click();
    const settled=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};await settled();
    const data=await page.evaluate(()=>evidenceFixture),entry=page.locator('[data-ontology-evidence="'+data.ref+'"]'),dialog=page.locator('#ontology-evidence-dialog');
    const endpoint='/api/ontologies/'+encodeURIComponent(data.ref)+'/evidence';
    const quote=dialog.locator('#ontology-evidence-quote'),source=dialog.locator('#ontology-evidence-source'),assertion=dialog.locator('#ontology-assertion'),review=dialog.locator('#ontology-evidence-reviewed'),reading=dialog.locator('#ontology-evidence-text');
    const requests=[];page.on('request',r=>{const url=new URL(r.url());if(url.pathname.startsWith('/api/'))requests.push({path:url.pathname,method:r.method(),query:url.search,body:r.method()==='POST'?r.postDataJSON():null});});
    const fail=async(path)=>page.route(u=>u.pathname===path,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试注入：读取暂不可用'})}),{times:1});
    const gate=async(pattern,abort=false)=>{let release,arrive,finish,intercepted=false;const pending=new Promise(r=>release=r),arrived=new Promise(r=>arrive=r),finished=new Promise(r=>finish=r);const handler=async route=>{if(intercepted)return route.fallback();intercepted=true;const response=await route.fetch();arrive();await pending;if(abort)await route.abort('failed');else await route.fulfill({response});finish();};await page.route(pattern,handler);return{arrived,release:async()=>{release();await finished;await page.unroute(pattern,handler);}};};
    const field=name=>dialog.locator('#ontology-evidence-'+name);
    const save=field('save'),refresh=field('refresh'),feedback=field('feedback'),notice=field('notice'),issue=field('error');
    const ready=async()=>{await field('form').waitFor();await page.waitForFunction(()=>document.querySelector('#ontology-evidence-refresh')?.getAttribute('aria-busy')==='false');await settled();};
    const choose=async(picker,id)=>{await picker.selectOption(id,{force:true});await settled();};
    const open=async()=>{await entry.click();await ready();};
    const close=async()=>{await field('close').click();await dialog.waitFor({state:'detached'});await settled();};
    const saved=async()=>{await page.waitForFunction(()=>document.querySelector('#ontology-evidence-save')?.getAttribute('aria-busy')==='false');await settled();};
    const selected=async(start,end)=>{await reading.focus();await reading.evaluate((e,[start,end])=>e.setSelectionRange(start,end,'backward'),[start,end]);};
    const writes=()=>requests.filter(r=>r.path===endpoint&&r.method==='POST');
    const contents=async locator=>await locator.innerText();
    const readData=()=>page.evaluate(path=>api(path),endpoint);
    const card=page.locator('[id="library-asset-'+data.ref+'"]');
    const capture=label=>page.screenshot({path:path.join(output,label+'.png')});
    const reload=async()=>{
      // Simulate an explicit reload even when a recovery write failed.
      const confirm=prompt=>prompt.type()==='beforeunload'?prompt.accept():prompt.dismiss();
      page.on('dialog',confirm);
      try{await page.reload();}finally{page.off('dialog',confirm);}
      await page.waitForFunction(()=>state.connected&&!state.busy);
      if(!await page.evaluate(()=>state.view==='library'))await page.evaluate(()=>navigate('library'));
      await page.waitForFunction(()=>state.view==='library'&&!state.busy&&!!state.library);
      await page.locator('#hub-tab-ontology').click();
      await entry.waitFor();await settled();
    };
    await run({page,output,url,errors,check,checks,geometry,data,settled,entry,dialog,endpoint,quote,source,
      assertion,review,reading,requests,fail,gate,field,save,refresh,feedback,notice,issue,ready,choose,
      open,close,saved,selected,writes,contents,readData,card,reload,capture});
    check('浏览器无未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){
    const page=browser?.contexts()[0]?.pages()[0];
    if(page){console.error('Evidence: '+output);await page.screenshot({path:path.join(output,'failure.png')});}
    throw error;
  }finally{if(browser)await browser.close();server.kill('SIGTERM');}
}
module.exports={verifyEvidence};
