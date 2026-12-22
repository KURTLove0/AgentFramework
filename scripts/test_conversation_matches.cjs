'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const file=require.resolve('../agent_framework/webui/conversation_matches.js');
const {scan,windowFor,selection}=require(file);

function compact(result,count){
  assert.deepEqual(Object.keys(result).sort(),['count','offsets']);
  assert.equal(result.count,count);
  assert.ok(result.offsets instanceof Uint32Array);
  assert.equal(result.offsets.length,count);
  // A sparse hit must not retain a large capacity buffer through a subarray.
  assert.equal(result.offsets.buffer.byteLength,Uint32Array.BYTES_PER_ELEMENT*count);
  return result.offsets;
}
function expect(text,query,expected){
  assert.deepEqual(compact(scan(text,query),expected.length),Uint32Array.from(expected));
}
function group(turn,role,offsets){
  return Object.freeze({turn,role,offsets:Uint32Array.from(offsets)});
}

test('classic browser script and CommonJS expose the same pure search behavior',()=>{
  const browser=vm.runInNewContext(readFileSync(file,'utf8')+'\nconversationMatches');
  const result=browser.scan('💡Ab aB',' ab ');
  assert.deepEqual(structuredClone(result),scan('💡Ab aB',' ab '));
  assert.deepEqual(Array.from(browser.windowFor(result.count,1,1)),[1,2]);
  const message={turn:'2',role:'assistant',offsets:result.offsets};
  assert.equal(browser.selection([message],{turn:'2',role:'assistant',offset:5},0),1);
});

test('empty and whitespace queries never match, and only edge whitespace is trimmed',()=>{
  expect('','anything',[]);
  for(const word of ['',' ','\t\r\n','\uFEFF\u2002\u3000'])expect('a b\nc',word,[]);
  expect('a b a  b A  B a\tb',' \ta  b\u3000',[4,9]);
  expect('foo\nbarfoo\r\nbar',' foo\nbar ',[0]);
  expect(' no result ','absent',[]);
  expect('aaaaa','aa',[0,2]);
  expect('ABabAbab','aba',[0,4]);
  expect('对话对话对话','对话对话',[0]);
});

test('regex syntax and markup are literal, including otherwise invalid patterns',()=>{
  for(const word of ['.*','?','+','^','$','[abc]','[','(',')','|','{2,}','\\','/','\\p{L}',
    '(?=a)','(a+)+$','[.*+?^{}()|[\\]\\]','<mark>','&lt;','"a"','a-b']){
    const prefix='💡',gap=' 中 ';
    expect(prefix+word+gap+word,'\t'+word+' ',[prefix.length,prefix.length+word.length+gap.length]);
  }
});

test('case-insensitive Unicode uses original UTF-16 offsets without normalization or expansion',()=>{
  expect('👩‍💻🧩🧩','🧩',[5,7]);
  expect('字🚀Ab🚀aB','ab',[3,7]);
  expect('\u{10400}A\u{10428}','\u{10428}',[0,3]);
  expect('İİK k Kı','k',[2,4,6]);
  expect('İiIı','I',[1,2]);
  expect('Σσς','σ',[0,1,2]);
  expect('ſsS','s',[0,1,2]);
  expect('Straße STRASSE','ss',[11]);
  expect('é e\u0301 E\u0301','é',[0]);
  expect('é e\u0301 E\u0301','e\u0301',[2,5]);
  expect('🚀','\ud83d',[]);
});

test('large dense and sparse messages keep every match in independent, exact-sized buffers',()=>{
  for(const n of [1,15,16,17,499,500,501,1024,1025,65537]){
    const offsets=compact(scan('x'.repeat(n),'X'),n);
    assert.equal(offsets[n-1],n-1);
  }
  const repetitions=131073;
  const dense=compact(scan('Aa💡'.repeat(repetitions),'a'),2*repetitions);
  const long='中'.repeat(1<<20);
  expect(long+'💡target','TARGET',[long.length+2]);
  expect(long,'没有',[]);
  // The subsequent scans must not overwrite earlier message indexes.
  for(let i=0;i<dense.length;i++)assert.equal(dense[i],Math.floor(i/2)*4+i%2);
});

test('default window fills both ends, including the first match after the old 500 cap',()=>{
  assert.deepEqual(windowFor(0,0),[0,0]);
  assert.deepEqual(windowFor(-1,3),[0,0]);
  assert.deepEqual(windowFor(800,500,0),[0,0]);
  assert.deepEqual(windowFor(800,500,-3),[0,0]);
  assert.deepEqual(windowFor(499,-2),[0,499]);
  assert.deepEqual(windowFor(500,999),[0,500]);
  assert.deepEqual(windowFor(501,500),[1,501]);
  assert.deepEqual(windowFor(1501,0),[0,500]);
  assert.deepEqual(windowFor(1501,500),[250,750]);
  assert.deepEqual(windowFor(1501,1500),[1001,1501]);
  assert.deepEqual(windowFor(1501,Number.MAX_SAFE_INTEGER),[1001,1501]);
});

test('custom windows stay centered and bounded for odd, even, single and very large result sets',()=>{
  for(const total of [1,2,7,499,500,501,3000,2**32+123]){
    for(const limit of [1,2,5,6,499,500,501]){
      for(const position of [-10,0,1,249,250,499,500,Math.floor(total/2),total-2,total-1,total+10]){
        const [start,end]=windowFor(total,position,limit);
        const current=Math.max(0,Math.min(total-1,position));
        assert.ok(Number.isInteger(start)&&Number.isInteger(end));
        assert.ok(0<=start&&start<=current&&current<end&&end<=total);
        assert.equal(end-start,Math.min(total,limit));
        const left=current-start,right=end-1-current;
        if(start>0)assert.ok(right<=left+1);
        if(end<total)assert.ok(left<=right+1);
      }
    }
  }
});

test('selection follows the same turn, role and offset across edits to earlier groups',()=>{
  const before=group('1','user',[]),user=group('2','user',[0,4,11]);
  const answer=group('2','assistant',[0,4,11]),tail=group('10','assistant',[4]);
  const selected=Object.freeze({turn:'2',role:'assistant',offset:4});
  const groups=Object.freeze([before,user,answer,tail]);
  assert.equal(selection(groups,selected,0),4);
  assert.equal(selection([tail,before,user,answer],selected,4),5);
  const dense=Object.freeze({turn:'1',role:'assistant',offsets:scan('a'.repeat(1200),'A').offsets});
  assert.equal(selection([before,dense,user,answer,tail],selected,4),1204);
  assert.equal(selection([answer,tail],selected,1204),1);
  assert.equal(selection(groups,{...selected,offset:0},-4),3);
  assert.equal(selection(groups,{...selected,offset:11},99),5);
  assert.equal(selection(groups,{...selected,turn:'10'},0),6);
});

test('missing and stale selections clamp the prior global position, including empty messages',()=>{
  const empty=group('1','user',[]),present=group('2','user',[0,3,7]);
  const anchor={turn:'1',role:'user',offset:0};
  for(const stale of [null,undefined,anchor,{turn:'1',role:'user'},{turn:'2',role:'assistant',offset:0},
    {turn:'2',role:'user',offset:-1},{turn:'2',role:'user',offset:4},{turn:'2',role:'user',offset:8}]){
    assert.equal(selection([],stale,4),-1);
    assert.equal(selection([empty],stale,0),-1);
    assert.equal(selection([empty,present],stale,-9),0);
    assert.equal(selection([present,empty],stale,1),1);
    assert.equal(selection([present,empty],stale,300),2);
  }
});

test('restoring a late selected occurrence does not walk every previous hit',()=>{
  const offsets=compact(scan('xy'.repeat(131073),'y'),131073);
  let reads=0;
  const measured=new Proxy(offsets,{get(target,field){
    if(typeof field==='string'&&/^\d+$/.test(field))reads++;
    return Reflect.get(target,field,target);
  }});
  const groups=['1','2','3'].map(turn=>({turn,role:'user',offsets:measured}));
  const last={turn:'3',role:'user',offset:offsets.at(-1)};
  assert.equal(selection(groups,last,0),offsets.length*groups.length-1);
  assert.ok(reads<=64,'lookup should use the sorted offsets, not scan the entire conversation');
});
