'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=name=>readFileSync(require.resolve('../agent_framework/webui/'+name+'.js'),'utf8');
const {encode,decode,same,validQuery,validHistoryQuery,maxItems,maxBytes}=require('../agent_framework/webui/run_preset_file.js');
const scope={tenant:'local',workspace:'work-1',principal:'user.test'};
const now=Date.UTC(2026,11,19);
const query={search:'',filter:'all',runAgent:'',runDomain:'',runSort:'created_desc',
  runVisibility:'active',runFavorites:'all',runAfter:'',runBefore:''};
const history={...query,runCursor:null,runCursorStack:[]};
const row={name:'待核对',query,relative:''};
const packet={format:'agent-framework/run-presets',version:1,...scope,created_at:now,items:[row]};
const read=value=>decode(scope,Buffer.from(JSON.stringify(value)));
function rejectRow(item){
  assert.throws(()=>encode(scope,[item],now));
  assert.throws(()=>read({...packet,items:[item]}));
}
function withQuery(changes,relative=''){
  return {...row,query:{...query,...changes},relative};
}

test('round trip preserves text, order and Unicode, omitting unrelated session data',()=>{
  const text='🔖 e\u0301 👩🏽‍💻 <img src=x onerror=alert(1)> & </script> "\\": { : } \\\\';
  const items=[{...withQuery({search:'  '+text+'  ',runAgent:'a:b',runDomain:'域名 🪐'}),name:'<b>仅文本</b>'},row];
  const expected={...packet,items};
  const raw=encode({...scope,token:'unused'},items,now);
  assert.deepEqual(JSON.parse(raw),expected);
  assert.deepEqual(decode(scope,new TextEncoder().encode(raw).buffer),expected);
  assert.deepEqual(decode(scope,Buffer.from('!\ufeff'+raw+'!').subarray(1,-1)),expected);
  assert.deepEqual(read(expected),expected);
  assert.ok(Number.isSafeInteger(JSON.parse(encode(scope,[row])).created_at));
});

test('the browser module accepts current run filters, sort labels and date shortcuts',()=>{
  const target={addEventListener(){}};
  const ui=runInNewContext(source('run_preset_file')+'\n'+source('run_history')+
    '\n;({runPresetFile,runPresetQuery,runHistoryQuery,runDateRange,runDateOptions,runSortLabels})',
    {document:target,$:()=>target,state:history,structuredClone,TextDecoder,TextEncoder,Uint8Array,ArrayBuffer});
  assert.deepEqual(structuredClone(ui.runPresetQuery()),query);
  assert.deepEqual(structuredClone(ui.runHistoryQuery()),history);
  const app=source('app');
  const statuses=runInNewContext(app.match(/^const labels=.*$/m)[0]+'\n'+
    app.match(/^function runGroupLabels\(\)\{[^]*?^\}/m)[0]+'\n;({...runGroupLabels(),...labels})',{state:{counts:{other:0}}});
  // AUTHORIZED is a display label for an approved WAITING_AUTH run.
  delete statuses.AUTHORIZED;
  for(const filter of ['all',...Object.keys(statuses)]){
    assert.ok(ui.runPresetFile.validQuery({...query,filter}),filter);
    assert.ok(validHistoryQuery({...history,filter}),filter);
  }
  for(const runSort of Object.keys(ui.runSortLabels))assert.ok(validQuery({...query,runSort}),runSort);
  for(const runVisibility of ['active','all','archived'])for(const runFavorites of ['all','only'])
    assert.ok(validQuery({...query,runVisibility,runFavorites}));
  for(const relative of Object.keys(ui.runDateOptions)){
    const item=withQuery(ui.runDateRange(relative,new Date(2020,2,10,12)),relative);
    const raw=ui.runPresetFile.encode(scope,[item],now);
    assert.deepEqual(decode(scope,Buffer.from(raw)).items,[item]);
  }
});

test('history keeps long edits, page anchors, stack limits and the original serialized size bound',()=>{
  assert.ok(validHistoryQuery({...history,search:'中'.repeat(16000)}));
  assert.ok(!validHistoryQuery({...history,search:'a'.repeat(16001)}));
  assert.ok(!validQuery({...query,search:'中'.repeat(201)}));
  assert.ok(!validQuery(history));
  assert.ok(!validHistoryQuery(query));
  const next={...history,runCursor:'x'.repeat(2048),runCursorStack:[null,...Array(999).fill('abc')]};
  assert.ok(validHistoryQuery(next));
  assert.ok(validHistoryQuery({...next,runCursorStack:[null]}));
  for(const change of [{runCursor:null},{runCursor:''},{runCursor:'x'.repeat(2049)},{runCursorStack:'bad'},
      {runCursorStack:[]},{runCursorStack:['bad']},{runCursorStack:[null,null]},
      {runCursorStack:[null,'x'.repeat(2049)]},{runCursorStack:[...next.runCursorStack,'a']},
      {runCursorStack:[null,...Array(700).fill('x'.repeat(2000))]},{extra:0}]){
    assert.equal(validHistoryQuery({...next,...change}),false);
  }
});

test('scope, timestamp and packet format are mandatory and must match exactly',()=>{
  for(const key of Object.keys(scope)){
    assert.throws(()=>read({...packet,[key]:'other'}),/账号或工作空间/);
    for(const value of [null,2,'','a/b','a:b','a'.repeat(101),'a\n']){
      const invalid={...scope,[key]:value};
      assert.throws(()=>encode(invalid,[row]),/账号或工作空间/);
      assert.throws(()=>decode(invalid,Buffer.from(JSON.stringify({...packet,...invalid}))),/账号或工作空间/);
    }
  }
  for(const created_at of [0,-1,'1',null,12.5,8640000000000001]){
    assert.throws(()=>read({...packet,created_at}));
    assert.throws(()=>encode(scope,[row],created_at));
  }
  for(const value of [null,[],0,'text',{}, {...packet,version:2},{...packet,version:'1'},{...packet,format:'other'},
      {...packet,token:'secret'},{...packet,principal:undefined},{...packet,['__proto__']:{extra:true}}])
    assert.throws(()=>read(value));
});

test('JSON rejects duplicate keys at every depth, including escaped spellings and discarded objects',()=>{
  const raw=JSON.stringify(packet);
  for(const changed of [raw.replace('{','{"version":2,'),raw.replace('{','{"\\u0074enant":"other",'),
      raw.replace('"name":','"name":{"discard":true}, "name":'),
      raw.replace('"query":','"qu\\u0065ry":null,"query":'),
      raw.replace('"filter":','"filt\\u0065r":"all","filter":')]){
    assert.deepEqual(JSON.parse(changed),packet);
    assert.throws(()=>decode(scope,Buffer.from(changed)),/重复/);
  }
  const tricky='":""\\":{"name":"abc"},"x":';
  assert.equal(read({...packet,items:[withQuery({search:tricky})]}).items[0].query.search,tricky);
});

test('preset names must be unique and fields cannot inject IDs, navigation data or unknown options',()=>{
  for(const name of ['',null,7,'  ',' 前导','尾随 ','a'.repeat(49)])rejectRow({...row,name});
  for(const item of [null,[],{...row,id:'id'},{...row,relative:null},{...row,relative:undefined},
      {...row,['__proto__']:{polluted:true}},{...row,constructor:'bad'},{...row,query:history}])rejectRow(item);
  for(const extra of [{filter:'AUTHORIZED'},{filter:'group:all'},{filter:'__proto__'},{runSort:'constructor'},
      {runSort:'updated'},{runVisibility:'private'},{runFavorites:true},{search:null},{runAfter:0},{runBefore:false},
      {runCursor:null},{runCursorStack:[]},{page:1},{['__proto__']:{polluted:true}},{runDomain:'a'.repeat(201)},
      {runAgent:'a'.repeat(201)},{search:'𠮷'.repeat(201)}]){
    assert.equal(validQuery({...query,...extra}),false);
    rejectRow(withQuery(extra));
  }
  for(const key of Object.keys(query)){
    const partial={...query};delete partial[key];
    rejectRow({...row,query:partial});
  }
  const items=[row,withQuery({filter:'RUNNING'})];
  assert.throws(()=>encode(scope,items),/重复/);
  assert.throws(()=>read({...packet,items}),/重复/);
  assert.equal({}.polluted,undefined);
});

test('file strings reject controls and isolated surrogates, counting search in Unicode code points',()=>{
  const full={...withQuery({search:'𠮷'.repeat(200),runAgent:'a'.repeat(200),runDomain:'中'.repeat(200)}),name:'🌱'.repeat(24)};
  assert.deepEqual(read({...packet,items:[full]}).items,[full]);
  for(const bad of ['\0','\t','\n','\r','\u001b','\u007f','\u0085','\u2028','\u2029','\ud800','\udfff']){
    const text='A'+bad+'B';
    rejectRow({...row,name:text});
    for(const key of ['search','runAgent','runDomain'])rejectRow(withQuery({[key]:text}));
  }
});

test('dates use real calendar boundaries and relative periods work long after the original save',()=>{
  for(const runAfter of ['2025-02-29','2024-02-30','2025-13-01','2025-01-00','2024-2-29','today','2024-02-29Z'])
    rejectRow(withQuery({runAfter}));
  rejectRow(withQuery({runAfter:'2024-03-01',runBefore:'2024-02-29'}));
  for(const [relative,runAfter] of [['today','2024-03-01'],['yesterday','2024-03-01'],['week','2024-02-24'],['month','2024-02-01']]){
    const item=withQuery({runAfter,runBefore:'2024-03-01'},relative);
    assert.deepEqual(read({...packet,items:[item]}).items,[item]);
    rejectRow(withQuery({runAfter},relative));
    rejectRow(withQuery({runAfter,runBefore:'2024-03-02'},relative));
  }
  for(const relative of ['all','last_week','constructor','__proto__',true,{},['today']])
    rejectRow(withQuery({runAfter:'2024-03-01',runBefore:'2024-03-01'},relative));
  for(const range of [{runAfter:'2024-02-29'},{runBefore:'2024-02-29'},{}])assert.ok(validQuery({...query,...range}));
});

test('same compares the named conditions independently of key order, IDs and rolling dates',()=>{
  const first=withQuery({runAfter:'2024-03-01',runBefore:'2024-03-07'},'week');
  const last=withQuery({runAfter:'2026-03-01',runBefore:'2026-03-07'},'week');
  assert.ok(same({...first,id:'local'},{...last,query:Object.fromEntries(Object.entries(last.query).reverse())}));
  assert.ok(!same({...first,relative:''},{...last,relative:''}));
  assert.ok(!same(first,{...first,relative:''}));
  assert.ok(!same(first,{...first,name:'其他'}));
  for(const [key,value] of Object.entries({search:'a',filter:'FAILED',runAgent:'b',runDomain:'c',runSort:'updated_asc',
      runVisibility:'archived',runFavorites:'only'}))assert.ok(!same(first,{...last,query:{...last.query,[key]:value}}));
});

test('invalid UTF-8 and damaged files fail without echoing file fragments',()=>{
  const raw=Buffer.from(JSON.stringify({...packet,items:[withQuery({search:'secret'})]}));
  const broken=Buffer.from(raw);broken[broken.indexOf('secret')]=0xff;
  for(const data of [broken,raw.subarray(0,-1),Buffer.from('secret'),new Uint8Array(),null,raw.toString(),new Uint16Array(20)]){
    assert.throws(()=>decode(scope,data),error=>!error.message.includes('secret')&&/UTF-8|为空/.test(error.message));
  }
});

test('item counts and UTF-8 file byte limits include whitespace and byte order marks',()=>{
  assert.equal(maxItems,200);assert.equal(maxBytes,1024*1024);
  const items=Array.from({length:maxItems},(_,i)=>({...row,name:'筛选 '+i}));
  for(const invalid of [[],null,{},[...items,row]]){
    assert.throws(()=>encode(scope,invalid),/200/);
    assert.throws(()=>read({...packet,items:invalid}),/200/);
  }
  const raw=Buffer.from(encode(scope,items,now));
  const exact=Buffer.alloc(maxBytes,32);raw.copy(exact);
  assert.deepEqual(decode(scope,exact).items,items);
  for(const bytes of [Buffer.concat([exact,Buffer.from(' ')]),Buffer.concat([Buffer.from('\ufeff'),exact])])
    assert.throws(()=>decode(scope,bytes),/1 MiB/);
});
