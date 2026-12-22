'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {dailyMatchOffsets}=require('../agent_framework/webui/daily_matches.js');

test('daily search finds literal multi-word occurrences in document order',()=>{
 const text='📦 [A+] 第一项。\n<补充>，第二项 [a+]。';
 const matches=dailyMatchOffsets(text,['<补充>','[a+]','项','[a+]']);
 assert.deepEqual(matches.map(([a,b])=>text.slice(a,b)),['[A+]','项','<补充>','项','[a+]']);
 assert.equal(matches[0][0],3);
});
test('daily search does not repeat overlaps, empty terms or duplicate tokens',()=>{
 assert.deepEqual(dailyMatchOffsets('材料材料',['','材料','材','材料']),[[0,2],[2,4]]);
 assert.deepEqual(dailyMatchOffsets('aaaaa',['aa','a','aaa']),[[0,3],[3,5]]);
 assert.deepEqual(dailyMatchOffsets('无结果',['','缺席']),[]);
});
test('expanded case folding keeps source offsets and complete characters',()=>{
 const source='İ📦İHello';
 const matches=dailyMatchOffsets(source,['i','hello','📦']);
 assert.deepEqual(matches,[[0,1],[1,3],[3,4],[4,9]]);
 assert.equal(matches.map(([a,b])=>source.slice(a,b)).join(''),source);
 assert.deepEqual(dailyMatchOffsets(source,['\u0307']),[[0,1],[3,4]]);
});
test('a frequent term can reach the last character of a long original',()=>{
 const matches=dailyMatchOffsets('核'.repeat(8000),['核']);
 assert.equal(matches.length,8000);
 assert.deepEqual(matches.at(-1),[7999,8000]);
});
