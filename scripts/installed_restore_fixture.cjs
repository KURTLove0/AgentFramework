/* Recover a committed operation in the same browser tab against a restored
 * offline installation. Arguments are a trusted wheel and local wheelhouse. */
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises');
const {execFileSync,spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');

async function verifyRestore(name,exercise,wheel,wheelhouse,previous){
 if(!wheel?.endsWith('.whl')||!wheelhouse)throw Error('Provide a local application wheel and local dependency wheelhouse.');
 wheel=await fs.realpath(wheel);wheelhouse=await fs.realpath(wheelhouse);
 if(previous){
  if(!previous.endsWith('.whl'))throw Error('Provide a local previous application wheel.');
  previous=await fs.realpath(previous);
 }
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'agent-'+name+'-restore-'));
 const output=path.join(root,'report');await fs.mkdir(output);
 const checks=[],errors=[];
 const check=(label,condition)=>{assert.ok(condition,label);checks.push(label);console.log('PASS '+label);};
 const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
 const options={cwd:root,env:{PATH:process.env.PATH,HOME:root,TMPDIR:root,LANG:'en_US.UTF-8'}};
 const basePython=path.resolve(process.env.AGENT_TEST_PYTHON||path.join(__dirname,'../.venv/bin/python'));
 const run=(executable,args)=>execFileSync(executable,['-I','-B',...args],{...options,encoding:'utf8',timeout:60000});
 const venv=path.join(root,'venv'),python=path.join(venv,'bin/python');
 run(basePython,['-m','venv',venv]);
 const install=file=>run(python,['-m','pip','--isolated','install','--no-index','--no-cache-dir','--only-binary=:all:',
  '--find-links',wheelhouse,'--force-reinstall',file]);
 install(previous||wheel);
 const code=`
from agent_framework import web
from pathlib import Path
import sys
assert Path(web.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())
web.serve(sys.argv[1],'restore-check',port=int(sys.argv[2]),principal='operator')
`;
 let server,browser,page,origin,upgraded=false;
 const upgrade=()=>{
  assert(previous&&!server&&!upgraded,'Stop the earlier service before upgrading.');
  install(wheel);upgraded=true;
 };
 const rollback=()=>{
  assert(previous&&!server&&upgraded,'Stop the candidate before rolling back.');
  install(previous);upgraded=false;
 };
 const start=async data=>{
  const child=spawn(python,['-I','-B','-c',code,data,origin?new URL(origin).port:'0'],options);
  const exit=new Promise(resolve=>{
   child.once('exit',(status,signal)=>resolve({status,signal}));
   child.once('error',error=>resolve({error}));
  });
  server={child,exit};
  let log='';
  const actual=await new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>reject(Error('No loopback service. '+log)),20000);
   child.stderr.on('data',b=>{log=(log+b).slice(-1500);});
   child.stdout.on('data',b=>{
    log=(log+b).slice(-1500);
    const match=log.match(/http:\/\/127\.0\.0\.1:\d+\s/);
    if(match){clearTimeout(timeout);resolve(match[0].trim());}
   });
   exit.then(({error})=>{clearTimeout(timeout);reject(error||Error('Service exited. '+log));});
  });
  if(origin)assert.equal(actual,origin);
  origin=actual;
 };
 const stop=async()=>{
  if(!server)return;
  const {child,exit}=server;
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGINT');
  const deadline=setTimeout(()=>child.kill('SIGKILL'),12000);
  const outcome=await exit;clearTimeout(deadline);server=null;
  if(outcome.error)throw outcome.error;
  assert.equal(outcome.status,0);
 };
 const data=path.join(root,'source'),copy=path.join(root,'restored'),archive=path.join(root,'before-undo.zip');
 const originalHashes=()=>Promise.all(['runtime.sqlite3','mock-business.sqlite3'].map(f=>hash(path.join(data,f))));
 const cli=(...args)=>JSON.parse(run(python,['-m','agent_framework',...args]));
 try{
  await start(data);
  browser=await chromium.launch({headless:true,channel:process.env.AGENT_TEST_BROWSER||'chrome'});
  page=await browser.newPage({reducedMotion:'reduce',viewport:{width:1280,height:800}});
  page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
  const at=selector=>page.locator(selector);
  const ready=async()=>{
   await page.goto(origin,{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>state.connected&&!state.busy&&state.view==='workbench');
  };
  await ready();
  const details=await exercise({page,at,check,ready,start,stop,data,copy,archive,originalHashes,cli,output,upgrade,rollback});
  if(previous){
   assert(upgraded,'The candidate was not installed.');
   details.previous_wheel_sha256=await hash(previous);
  }
  check('浏览器无未捕获错误',errors.length===0);
  await fs.writeFile(path.join(output,'results.json'),JSON.stringify({checks,errors,wheel_sha256:await hash(wheel),...details},null,2));
  console.log(JSON.stringify({output,checks:checks.length,errors}));
 }catch(error){
  console.error('Evidence: '+output);
  await page?.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});throw error;
 }finally{await browser?.close();await stop();}
}

module.exports={verifyRestore};
