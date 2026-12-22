'use strict';

// In this Playwright build waitForFunction tests the returned Promise itself.
// Await each browser-side API check before deciding whether to poll again.
async function waitForBrowserResult(page,predicate,arg,{polling=100,timeout=30000}={}){
 const deadline=Date.now()+timeout;
 do{
  if(await page.evaluate(predicate,arg))return;
  await new Promise(resolve=>setTimeout(resolve,polling));
 }while(Date.now()<deadline);
 throw Error('Timed out waiting for browser condition: '+String(predicate).slice(0,180));
}

async function waitForFinishedTasks(page,ids){
 await waitForBrowserResult(page,async ids=>{
  const details=await Promise.all(ids.map(id=>api('/api/tasks/'+id)));
  return details.every(d=>d.conversation.status==='SUCCEEDED'&&!d.conversation.active&&!d.job?.active);
 },ids);
}

module.exports={waitForBrowserResult,waitForFinishedTasks};
