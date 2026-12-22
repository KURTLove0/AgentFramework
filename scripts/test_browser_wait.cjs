'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {waitForBrowserResult,waitForFinishedTasks}=require('./browser_wait.cjs');

test('an unresolved browser read cannot satisfy a condition or overlap a second poll',async()=>{
 let calls=0,reading=false;
 const page={evaluate:async(predicate,arg)=>{
  assert.equal(reading,false);
  reading=true;
  const result=await predicate(arg);
  reading=false;
  return result;
 }};
 await waitForBrowserResult(page,async limit=>{
  await new Promise(resolve=>setTimeout(resolve,3));
  return ++calls>=limit;
 },3,{polling:1,timeout:2000});
 assert.equal(calls,3);
});

test('the browser helper propagates a rejected read and fails a false condition at the deadline',async()=>{
 const page={evaluate:fn=>fn()};
 await assert.rejects(waitForBrowserResult(page,async()=>{throw Error('read failed');}),/read failed/);
 await assert.rejects(waitForBrowserResult(page,async()=>false,null,{timeout:0,polling:1}),/Timed out/);
});

test('all tasks must be successful and both the conversation and its worker must be idle',async()=>{
 const calls=[];
 const page={evaluate:async(fn,ids)=>{
  const attempt=calls.length;
  const api=async path=>{
   assert.match(path,/^\/api\/tasks\/(one|two)$/);
   const last=path.endsWith('two');
   return {conversation:{status:last&&!attempt?'RUNNING':'SUCCEEDED',active:last&&attempt===1},
    job:{active:last&&attempt===2}};
  };
  calls.push(ids);
  // The predicate runs in the browser's global scope in the actual driver.
  globalThis.api=api;
  try{return await fn(ids);}finally{delete globalThis.api;}
 }};
 await waitForFinishedTasks(page,['one','two']);
 assert.deepEqual(calls,Array(4).fill(['one','two']));
});
