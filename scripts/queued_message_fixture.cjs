/* Queued message editing and history with the mock runtime in a disposable workspace; no user data or model calls. */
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

async function verifyQueuedMessages(name,run) {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-'+name+'-'));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const python = process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python');
  // Keep follow-ups queued until the fixture explicitly allows dispatch.
  const gate = path.join(output, 'dispatch');
  const service = `
from agent_framework import web
from agent_framework.task_conversations import TaskConversations
from pathlib import Path
from unittest.mock import patch
import sys, time
dispatch = TaskConversations.dispatch
def controlled(self, identity, *args, **kwargs):
    if args or kwargs:
        return dispatch(self, identity, *args, **kwargs)
    gate = Path(sys.argv[3])
    if gate.exists() and gate.read_text() == 'fail-dispatch':
        with patch.object(self.app.agents, 'assert_skills_available', side_effect=ValueError('测试技能暂不可用')):
            return dispatch(self, identity)
    if gate.exists() or len(self.rows(self.root(identity))) == 1:
        return dispatch(self, identity)
    return False
TaskConversations.dispatch = controlled
work = web.Application._work
def controlled_work(self, run_id, job, store):
    gate = Path(sys.argv[3])
    deadline = time.monotonic() + 25
    while (run_id.startswith('turn-') and gate.exists() and gate.read_text() == 'hold-turn'
           and not job['cancel'].is_set() and not self.closed and time.monotonic() < deadline):
        time.sleep(.03)
    return work(self, run_id, job, store)
web.Application._work = controlled_work
web.serve(sys.argv[1], 'ui-message-edits', port=int(sys.argv[2]), principal='reviewer')
`;
  const server = spawn(python, ['-c', service, path.join(output, 'data'), String(port), gate], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let launchError, serverLog = '', browser;
  server.on('error', error => { launchError = error; });
  server.stdout.on('data', data => { serverLog += data; });
  server.stderr.on('data', data => { serverLog += data; });
  const checks = [], geometry = [];
  const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log('PASS ' + name); };
  try {
    const url = 'http://127.0.0.1:' + port;
    for (let attempt = 0; ; attempt++) {
      if (launchError) throw launchError;
      if (server.exitCode !== null || attempt > 100) throw new Error('Test service failed: ' + serverLog);
      try { if ((await fetch(url + '/api/session')).ok) break; } catch {}
      await delay(100);
    }
    browser = await chromium.launch({headless: true, channel: process.env.AGENT_TEST_BROWSER || 'chrome'});
    const context = await browser.newContext({viewport: {width: 1024, height: 768}, reducedMotion: 'reduce'});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => {
      errors.push(error.message);
      console.error(error.stack||error.message);
    });
    await page.goto(url);
    await page.waitForFunction(() => state.connected && !state.busy);

    const settle=async()=>{await page.waitForFunction(()=>!controlsQueued);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
    const sizes=async(width,theme,scale,height=768)=>{
      await page.setViewportSize({width,height});await page.locator('#appearance-select').selectOption(theme,{force:true});
      await page.evaluate(scale=>{document.documentElement.style.fontSize=scale;window.scrollTo(0,0);},scale);await settle();
    };
    const at=selector=>page.locator(selector);
    page.setDefaultTimeout(10000);
    const capture=name=>page.screenshot({path:path.join(output,name+'.png')});
    const editor=at('#task-chat-input');
    const active=()=>page.evaluate(()=>document.activeElement.id);
    const ready=async n=>{
      await page.waitForFunction(n=>!state.busy&&state.detail?.conversation?.turns.length===n&&state.detail.conversation.turns[n-1].reply&&!taskMessagePending()&&!state.detail.conversation.active,n,{timeout:30000});
      await settle();
    };
    const first=await page.evaluate(async()=>{
      const {definition}=await api('/api/agent-definition-default?domain=general-assistant@1.0.0');
      const agent=await api('/api/agents',{name:'交付跟进助手',description:'核对项目进展与待办',runtime:'mock',model:'',options:{},prompt:'核对背景和资料。',skills:[],mcp_servers:[],revision:0,definition});
      const packet=await api('/api/tasks',{goal:'梳理下周的交付计划和待确认事项',agent_id:agent.id,agent_revision:agent.revision,request_id:crypto.randomUUID(),clear_draft:false});
      navigate('runs',packet.run.run_id);return packet.run.run_id;
    });
    await ready(1);
    const endpoint='/api/tasks/'+first+'/messages';
    const append=async content=>page.evaluate(async({path,content})=>{
      const {conversation}=await api(path.split('/messages')[0]);
      return (await api(path,{content,request_id:crypto.randomUUID(),revision:conversation.revision})).conversation.turns.at(-1).status;
    },{path:endpoint,content});
    const edit=async (revision,content,turn=2)=>page.evaluate(async({path,revision,content})=>{
      return (await api(path,{content,revision,request_id:crypto.randomUUID()})).receipt.revision;
    },{path:endpoint+'/'+turn+'/edit',revision,content});
    // Poll the resolved API result even when a dialog pauses UI updates.
    const waitForCompletedTurn=async number=>{
      const deadline=Date.now()+30000;
      let status;
      do{
        status=await page.evaluate(async({first,number})=>
          (await api('/api/tasks/'+first)).conversation.turns[number-1]?.status,{first,number});
        if(status==='SUCCEEDED')return;
        if(['CANCELLED','ERROR','FAILED','EXPIRED','NEEDS_REVIEW'].includes(status))break;
        await delay(150);
      }while(Date.now()<deadline);
      throw Error(`Expected turn ${number} to succeed, got ${status}`);
    };
    const refreshChat=async()=>{
      // During a background read, refresh() schedules a new cycle and returns
      // immediately. Wait for that cycle to finish before inspecting the UI.
      const target=await page.evaluate(()=>{
        const next=(state.refreshCycle||0)+1;
        state.fingerprint='';refresh();return next;
      });
      await page.waitForFunction(next=>state.refreshCycle>=next&&!state.busy,target);
      await settle();
    };
    await run({page,at,editor,first,endpoint,append,edit,waitForCompletedTurn,refreshChat,check,settle,sizes,capture,active,geometry,gate,fs});
    check('浏览器无未捕获异常',errors.length===0);
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,geometry,errors},null,2));
    console.log(JSON.stringify({output,checks:checks.length,errors}));
  }catch(error){
    const page=browser?.contexts()[0]?.pages()[0];
    if(page){console.error('Evidence: '+output);await page.screenshot({path:path.join(output,'failure.png')});}
    throw error;
  }finally{if(browser)await browser.close();server.kill('SIGTERM');}
}
module.exports={verifyQueuedMessages};
