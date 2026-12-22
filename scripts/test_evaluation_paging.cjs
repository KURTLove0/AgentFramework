'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const script=fs.readFileSync(path.join(__dirname,'../agent_framework/webui/evaluation_history.js'),'utf8');

function fixture(){
 const requests=[];
 const ctx=vm.createContext({
  state:{view:'evaluations',routeVersion:7,meta:{tenant:'t',principal:'me'},workspaceId:'w'},
  document:{addEventListener(){},activeElement:null},$:()=>null,$$:()=>[],render(){},
  clearTimeout,setTimeout,
  api(path){return new Promise((resolve,reject)=>requests.push({path,resolve,reject}));}
 });
 vm.runInContext(script,ctx);
 return {ctx,h:ctx.evaluationHistoryState(),requests};
}
const first={cursor:'page1',has_more:true,next_cursor:'page2'};
const second={cursor:'page2',has_more:false,next_cursor:null};

test('后台刷新可合并，不能吞掉下一页或让迟到的首页覆盖第二页',async()=>{
 const {ctx,h,requests}=fixture();
 h.data=first;h.cursor=first.cursor;
 const background=ctx.loadEvaluationHistory({background:true});
 assert.equal(ctx.loadEvaluationHistory({background:true}),background);
 const next=ctx.changeEvaluationHistory('next');
 assert.equal(requests.length,2);
 assert.match(requests[1].path,/cursor=page2$/);
 assert.deepEqual([...h.stack],['page1']);
 assert.equal(ctx.changeEvaluationHistory('previous'),undefined);
 requests[1].resolve(second);
 assert.equal(await next,true);
 requests[0].resolve(first);
 assert.equal(await background,false);
 assert.equal(h.data,second);
 assert.equal(ctx.state.evaluations,second);
 assert.equal(h.cursor,'page2');
});

test('上一页等待期间旧轮询报错不会提前解锁或触发重复请求',async()=>{
 const {ctx,h,requests}=fixture();
 h.data=second;h.cursor=second.cursor;h.stack.push('page1');
 const background=ctx.loadEvaluationHistory({background:true});
 const previous=ctx.changeEvaluationHistory('previous');
 requests[0].reject(new Error('stale'));
 assert.equal(await background,false);
 assert.equal(h.pending,true);
 assert.equal(h.error,'');
 assert.equal(ctx.loadEvaluationHistory({background:true}),previous);
 assert.equal(requests.length,2);
 assert.match(requests[1].path,/cursor=page1$/);
 requests[1].resolve(first);
 assert.equal(await previous,true);
 assert.equal(h.pending,false);
 assert.equal(h.stack.length,0);
});

test('首次读取阻止重复请求，手动刷新可优先于同页轮询，失效后重新读取',async()=>{
 const {ctx,h,requests}=fixture();
 const initial=ctx.loadEvaluationHistory({background:true});
 assert.equal(h.pending,true);
 assert.equal(ctx.changeEvaluationHistory('retry'),undefined);
 requests[0].resolve(first);
 await initial;
 const poll=ctx.loadEvaluationHistory({background:true});
 const retry=ctx.changeEvaluationHistory('retry');
 assert.equal(requests.length,3);
 requests[1].resolve(first);
 assert.equal(await poll,false);
 requests[2].resolve(first);
 assert.equal(await retry,true);
 ctx.invalidateEvaluationHistory(h.scope);
 const stale=ctx.loadEvaluationHistory({background:true});
 ctx.invalidateEvaluationHistory(h.scope);
 const fresh=ctx.loadEvaluationHistory({background:true});
 assert.equal(requests.length,5);
 requests[3].resolve(second);
 assert.equal(await stale,false);
 requests[4].resolve(first);
 assert.equal(await fresh,true);
 assert.equal(h.data,first);
});
