/* AGENT_DRAFT_OLD and AGENT_DRAFT_NEW each point to a local trusted wheel or
 * its unpacked root. AGENT_DRAFT_REPORT optionally names a new JSON report.
 * Use the old UI to type drafts. No browser storage or database fixtures are
 * injected. Add --restore-server to also move the server to another data
 * directory and port via a core backup before importing the draft file.
 */
'use strict';
const assert=require('node:assert/strict');
const {isDeepStrictEqual:same}=require('node:util');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

const python=path.resolve(process.env.AGENT_TEST_PYTHON||path.join(__dirname,'../.venv/bin/python'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const browserChannel=process.env.AGENT_TEST_BROWSER||'chrome';
const transfer=process.argv.includes('--restore-server');
const serverCode=`
from pathlib import Path
import sys
root, data, port = sys.argv[1:]
sys.path.insert(0,root)
from agent_framework import web
assert Path(web.__file__).resolve() == Path(root).resolve()/'agent_framework'/'web.py'
web.serve(data,'ui-draft-upgrade',host='127.0.0.1',port=int(port),principal='reviewer')
`;

async function migrate(tmp){
  const checks=[];
  const check=(message,value)=>{assert.ok(value,message);checks.push(message);};
  let data=path.join(tmp,'data');
  const options={cwd:tmp,env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,LANG:'en_US.UTF-8'}};
  const prepare=async(label,input)=>{
    if(!input)throw Error('Set AGENT_DRAFT_OLD and AGENT_DRAFT_NEW to the releases to compare.');
    const file=await fs.realpath(input);
    const wheel=file.endsWith('.whl');
    const root=wheel?path.join(tmp,label):file;
    if(wheel)execFileSync(python,['-I','-B','-m','zipfile','-e',file,root],options);
    const index=await fs.readFile(path.join(root,'agent_framework/webui/index.html'));
    const info={input:path.basename(file),index_sha256:sha(index)};
    if(wheel)info.wheel_sha256=sha(await fs.readFile(file));
    return {root,info};
  };
  const before=await prepare('old',process.env.AGENT_DRAFT_OLD);
  const after=await prepare('new',process.env.AGENT_DRAFT_NEW);
  const snapshot=()=>JSON.parse(execFileSync(python,['-I','-B','-c',`
import hashlib,json,sqlite3,sys
from pathlib import Path
db=sqlite3.connect(Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True)
assert db.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
runs=db.execute('SELECT id,version,state FROM runs ORDER BY id').fetchall()
assert all('DRAFT-MIGRATION-' not in line for line in db.iterdump())
print(json.dumps(dict(runs=len(runs),runs_sha256=hashlib.sha256(json.dumps(runs).encode()).hexdigest(),
    followups=db.execute('SELECT count(*) FROM task_conversation_turns WHERE number>1').fetchone()[0])))
db.close()
`,path.join(data,'runtime.sqlite3')],{...options,encoding:'utf8'}));

  let running,browser;
  const start=async(release,port=0)=>{
    const child=spawn(python,['-I','-B','-c',serverCode,release.root,data,String(port)],options);
    let log='';
    running={child,log:()=>log,exit:new Promise(resolve=>{
      child.once('exit',(code,signal)=>resolve({code,signal}));
      child.once('error',error=>resolve({error}));
    })};
    const url=await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('Service did not become ready. '+log)),20000);
      child.stderr.on('data',chunk=>{log=(log+chunk).slice(-2048);});
      child.stdout.on('data',chunk=>{
        log=(log+chunk).slice(-2048);
        const origin=log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if(origin){clearTimeout(timeout);resolve(origin);}
      });
      running.exit.then(({error})=>{clearTimeout(timeout);reject(error||Error('Service exited. '+log));});
    });
    const page=await fetch(url,{signal:AbortSignal.timeout(10000)});
    assert.equal(sha(Buffer.from(await page.arrayBuffer())),release.info.index_sha256);
    return url;
  };
  const stop=async()=>{
    if(!running)return;
    const {child,exit,log}=running;
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGINT');
    const deadline=setTimeout(()=>child.kill('SIGKILL'),10000);
    const {code,error,signal}=await exit;clearTimeout(deadline);running=null;
    if(error)throw error;
    assert.equal(code,0,'Server did not exit gracefully. '+signal+' '+log());
  };

  try{
    const base=await start(before);
    let destination=base;
    browser=await chromium.launch({headless:true,channel:browserChannel,downloadsPath:tmp});
    const errors=[],contexts=[],unexpected=[],external=[],leaks=[];
    let provisioning=true;
    const fresh=async()=>{
      const context=await browser.newContext({acceptDownloads:true,reducedMotion:'reduce'});
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin===destination)return route.continue();
        external.push(url.origin);return route.abort();
      });
      const page=await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror',error=>errors.push(error.message));
      page.on('request',request=>{
        const url=new URL(request.url()),raw=request.postData()||'';
        if([decodeURIComponent(url.href),raw].some(s=>s.includes('DRAFT-MIGRATION-')))leaks.push(url.pathname);
        if(url.pathname==='/api/draft-context')contexts.push({
          body:request.postDataJSON(),token:!!request.headers()['x-agent-token'],
          workspace:request.headers()['x-agent-workspace']
        });
        else if(!['GET','HEAD'].includes(request.method())&&!(provisioning&&
          (/^\/api\/(agents|tasks)$/.test(url.pathname)||/^\/api\/tasks\/[^/]+\/archive$/.test(url.pathname))))
          unexpected.push(url.pathname);
      });
      return page;
    };
    const workbench=async page=>{
      await page.goto(destination);
      await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench');
    };
    const ready=async(page,task)=>{
      await page.waitForFunction(id=>state.connected&&!state.busy&&state.detail?.conversation?.id===id&&
        !state.detail.conversation.active&&state.detail.conversation.turns[0].status==='SUCCEEDED',task,{timeout:30000});
      await page.locator('#task-chat-input').waitFor();
    };
    const inbox=async page=>{
      await page.locator('#workbench-drafts').click();
      await page.waitForFunction(()=>document.getElementById('draft-inbox-refresh')?.getAttribute('aria-busy')==='false');
    };
    const scope=page=>page.evaluate(()=>({tenant:state.meta.tenant,principal:state.meta.principal,workspace:state.workspaceId}));
    const catalog=page=>page.evaluate(()=>scanDraftCatalog().items.map(({task,text,updated_at})=>
      ({task,text,updated_at,kind:'draft'})));
    const storage=page=>page.evaluate(()=>[localStorage,sessionStorage].map(s=>Object.keys(s)
      .filter(key=>/^task-chat-(draft|tab):/.test(key)).sort().map(key=>[key,s.getItem(key)])));
    const tasks=[];
    const records=page=>page.evaluate(ids=>Promise.all(ids.map(async id=>{
      const {conversation,archive}=await api('/api/tasks/'+id);
      return {archive,revision:conversation.revision,turns:conversation.turns.map(t=>
        [t.run_id,t.number,t.checkpoint_version,t.status,t.content,t.reply])};
    })),tasks);
    const original=await fresh();await workbench(original);
    const owner=await scope(original);
    check('旧版工作台尚未提供草稿备份',await original.evaluate(()=>typeof draftBackup==='undefined'));
    const agent=await original.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      return api('/api/agents',{name:'交接审核助手',description:'整理交接说明',runtime:'mock',
        model:'',options:{},prompt:'按清单检查。',skills:[],mcp_servers:[],revision:0,definition});
    });
    const drafts=[
      '  DRAFT-MIGRATION-1 📦\n复核签收数量。\t保留字面内容 <reference>。\n末行留空  ',
      '\nDRAFT-MIGRATION-2 待复核\n'+'保留交接单和封签记录。\n'.repeat(80)+'完成后通知仓储负责人。  '
    ];
    for(const [i,text] of drafts.entries()){
      const id=await original.evaluate(async({agent,i})=>{
        const {run}=await api('/api/tasks',{goal:'仓储交接第 '+(i+1)+' 批',agent_id:agent.id,
          agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
        navigate('runs',run.run_id);return run.run_id;
      },{agent,i});
      tasks.push(id);await ready(original,id);
      await original.locator('#task-chat-input').fill(text);
      await original.waitForFunction(value=>{
        const saved=readChatDraft();
        return saved.sharedSaved&&saved.tabSaved&&!saved.saving&&saved.text===value;
      },text);
    }
    await original.evaluate(id=>api('/api/tasks/'+id+'/archive',{archived:true,revision:0}),tasks[1]);
    provisioning=false;
    const initial=await records(original),saved=await catalog(original),local=await storage(original);
    check('旧版真实模拟任务各完成一轮，第二项已归档，草稿未发送',
      initial.every(r=>r.turns.length===1&&r.turns[0][3]==='SUCCEEDED')&&initial[1].archive.archived&&
      saved.length===tasks.length&&saved.every(r=>Number.isSafeInteger(r.updated_at)&&drafts[tasks.indexOf(r.task)]===r.text));
    await original.goto('about:blank');
    await stop();
    const oldDb=snapshot();
    const restarted=await start(after,Number(new URL(base).port));
    check('新进程复用原服务端口和临时数据目录，实际加载新版界面',
      restarted===base&&after.info.index_sha256!==before.info.index_sha256);
    await workbench(original);
    check('升级后同源页面保留任务记录、归档状态、草稿原文及原始编辑时间',
      same(await scope(original),owner)&&same(await catalog(original),saved)&&
      same(await storage(original),local)&&same(await records(original),initial));

    await inbox(original);await original.locator('#draft-inbox-backup').click();
    await original.locator('#draft-backup-all').click();
    const [download]=await Promise.all([original.waitForEvent('download'),original.locator('#draft-backup-submit').click()]);
    assert.equal(download.suggestedFilename(),'message-drafts.json');
    const file=path.join(tmp,download.suggestedFilename());
    await download.saveAs(file);
    const bytes=await fs.readFile(file),packet=JSON.parse(bytes.toString('utf8'));
    check('实际下载的 JSON 逐字保留两份旧草稿，只携带约定字段',
      Number.isSafeInteger(packet.created_at)&&same(packet,{...owner,format:'agent-framework/message-drafts',
        version:1,created_at:packet.created_at,items:saved}));

    const originalState={records:await records(original),storage:await storage(original)};
    let backup=null;
    if(transfer){
      await original.context().close();await stop();
      const restored=path.join(tmp,'restored');
      backup=JSON.parse(execFileSync(python,['-I','-B','-c',`
from pathlib import Path
import json,sys,zipfile
root, current, restored, archive = map(Path, sys.argv[1:])
sys.path.insert(0,str(root))
from agent_framework import backups
assert Path(backups.__file__).resolve() == root.resolve()/'agent_framework'/'backups.py'
assert backups.create_backup(current,archive)['valid']
inspection=backups.verify_backup(archive)
with zipfile.ZipFile(archive) as files:
    assert all(b'DRAFT-MIGRATION-' not in files.read(f) for f in files.namelist())
assert backups.restore_backup(archive,restored)['valid']
print(json.dumps(dict(valid=inspection['valid'],counts=inspection['contents']['counts'],
                      contains_draft_text=False)))
`,after.root,data,restored,path.join(tmp,'server.zip')],{...options,encoding:'utf8'}));
      check('服务端完整备份只有两条原任务，没有浏览器草稿内容',
        backup.valid&&backup.counts.execution_records===2&&backup.counts.saved_task_drafts===0&&
        !backup.contains_draft_text&&same(oldDb,snapshot()));
      data=restored;
      destination=await start(after);
      check('从备份还原到新目录，通过不同端口打开原任务',destination!==base);
    }
    const target=await fresh();await workbench(target);
    check('新浏览器上下文属于原账号且没有本机草稿',
      same(await scope(target),owner)&&same(await records(target),initial)&&
      same(await storage(target),[[],[]])&&!((await catalog(target)).length));
    await inbox(target);await target.locator('#draft-inbox-restore').click();
    const [chooser]=await Promise.all([target.waitForEvent('filechooser'),target.locator('#draft-backup-choose').click()]);
    await chooser.setFiles(file);
    await target.locator('input[data-backup-task]').nth(1).waitFor();
    check('选择下载文件后仍待确认，既未勾选也未写入',
      !await target.locator('input[data-backup-task]:checked').count()&&same(await storage(target),[[],[]]));
    await target.locator('#draft-backup-all').click();
    await target.locator('#draft-backup-submit').click();
    await target.waitForFunction(()=>/已恢复\s*2/.test(document.querySelector('#draft-backup-status')?.innerText));
    check('主动恢复后两份草稿及编辑时间与旧服务时期一致',same(await catalog(target),saved));
    for(const [i,task] of tasks.entries()){
      await workbench(target);await inbox(target);
      await target.locator('[data-draft-task="'+task+'"]').click();
      await target.locator('#draft-inbox-continue').click();await ready(target,task);
      check((i?'已归档':'未归档')+'任务重载后回到原对话，输入框原文完整且没有自动发送',
        await target.locator('#task-chat-input').inputValue()===drafts[i]&&
        await target.evaluate(()=>state.detail.conversation.turns.length===1&&!readChatDraft().conflict));
    }
    check('新旧上下文的任务、草稿和归档状态保持一致',
      same(await records(target),initial)&&same(originalState.records,initial)&&
      same(originalState.storage,local)&&same(await catalog(target),saved)&&
      (transfer||same(await records(original),initial)&&same(await storage(original),local)));
    check('使用会话与工作空间核对任务，仅提交任务编号，没有传输草稿或执行外部请求',
      contexts.length>0&&contexts.every(r=>r.token&&r.workspace===owner.workspace&&
        same(Object.keys(r.body),['task_ids'])&&r.body.task_ids.every(task=>tasks.includes(task)))&&
      !external.length&&!leaks.length&&!unexpected.length);
    await browser.close();browser=null;await stop();
    const newDb=snapshot();
    check('升级前后数据库运行内容一致，无追问记录或草稿正文',
      same(oldDb,newDb)&&newDb.runs===2&&newDb.followups===0);
    check('两个上下文均无页面错误',errors.length===0);
    return {verified_at:new Date().toISOString(),old:before.info,new:after.info,browser:browserChannel,
      same_origin:base===restarted,same_data_directory:true,contexts:2,external_requests:external.length,
      import_on_new_origin:destination!==base,server_backup:backup,
      unexpected_writes:unexpected.length,context_lookups:contexts.length,uploaded_draft_text:!!leaks.length,
      saved_drafts:saved.length,download:{size:bytes.length,sha256:sha(bytes)},
      database_before:oldDb,database_after:newDb,check_count:checks.length,checks,errors};
  }finally{
    try{await browser?.close();}finally{await stop();}
  }
}

async function main(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'agent-draft-migration-'));
  let report;
  try{report=await migrate(tmp);}
  finally{await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});}
  const json=JSON.stringify({...report,temporary_directory_removed:true},null,2)+'\n';
  if(process.env.AGENT_DRAFT_REPORT)await fs.writeFile(process.env.AGENT_DRAFT_REPORT,json,{flag:'wx'});
  process.stdout.write(json);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
