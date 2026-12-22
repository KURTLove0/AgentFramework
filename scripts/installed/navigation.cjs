'use strict';

async function settled(page){
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
}

async function nav(page,view,id){
 await page.evaluate(({view,id})=>navigate(view,id),{view,id});
 await page.waitForFunction(v=>state.view===v&&!state.busy&&state.connected&&
  !document.querySelector('#content[aria-busy=true]'),view);
 await settled(page);
}

async function switchSpace(page,id){
 await Promise.all([
  page.waitForURL(url=>url.searchParams.get('workspace_id')===id,{waitUntil:'domcontentloaded'}),
  page.evaluate(async id=>{await loadWorkspaces();await switchWorkspace(id);},id).catch(error=>{
   if(!/Execution context was destroyed|navigation/.test(error.message))throw error;
  })
 ]);
 await page.waitForFunction(id=>typeof state!=='undefined'&&state.workspaceId===id&&
  state.connected&&!state.busy,id);
}

module.exports={settled,nav,switchSpace};
