'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const control={addEventListener(){}};
const context=vm.createContext({$:()=>control,flowSetDialog:control,batchDialog:control});
const ui=name=>readFileSync(require.resolve('../agent_framework/webui/'+name+'.js'),'utf8');
const escaping=ui('app').split('\n').filter(line=>/^const (esc|json) =/.test(line)).join('\n');
vm.runInContext(escaping+'\n'+ui('workflow_assertions'),context);

const {flowAssertionKeys:keys,flowAssertionLookup:get,flowAssertValue:parse,
  flowAssertionOverview:overview,flowAssertionJSON:output,flowAssertionResults:results,
  flowAssertionBadge:badge}=context;

test('assertion paths address JSON data without crossing objects, array indexes or prototypes',()=>{
  const data={items:[{title:'标题','a.b':{'引"号':false},count:0,empty:null}],other:{'0':'数字键'}};
  assert.equal(get(data,keys('')),data);
  assert.equal(get(data,keys('items[0].title')),'标题');
  assert.equal(get(data,keys('items[0]["a.b"]["引\\"号"]')),false);
  assert.equal(get(data,keys('items[0].count')),0);
  assert.equal(get(data,keys('items[0].empty')),null);
  assert.equal(get(data,keys('other["0"]')),'数字键');
  for(const path of ['items[1]','items["0"]','items.length','other[0]','constructor','__proto__.x','items[0].toString']){
    assert.equal(get(data,keys(path)),undefined);
  }
  for(const path of ['.title','items[-1]','items[01]','items[0]title','a..b','a[1].','items[*]','items()']){
    assert.throws(()=>keys(path));
  }
});

test('expected values preserve JSON types, quoted strings and plain text',()=>{
  assert.equal(parse('  成功 '),'成功');
  assert.equal(parse(' "01" '),'01');
  assert.equal(parse('""'),'');
  assert.equal(parse('false'),false);
  assert.equal(parse('0.5'),0.5);
  assert.equal(parse('null'),null);
  assert.equal(JSON.stringify(parse('{"list":[true,null,1]}')),'{"list":[true,null,1]}');
  for(const raw of ['',' {a}', '[1,]', '"', '1e999','{"n":9007199254740993}'])assert.throws(()=>parse(raw));
});

test('whole-output checks mark just the differing nested value and escape both sides',()=>{
  const actual={items:[{title:'<a href="#">',count:4}]};
  const rule={node_id:'n',op:'eq',path:'',expected:{items:[{title:'<script>',count:4}]},
    fields:['items[0].title'],passed:false,message:'<message>'};
  const details=overview([rule],{status:'SUCCEEDED',output:actual});
  assert.match(details,/<mark>items\[0\]\.title<\/mark>/);
  assert.match(details,/&lt;script&gt;/);
  assert.match(details,/&lt;a href=/);
  assert.doesNotMatch(details,/<script>|<message>|<a href=|count/);
  const rendered=output(actual,[rule]);
  assert.equal(rendered.split('<mark>').length,2);
  assert.match(rendered,/<mark>&quot;&lt;a href=.*&gt;&quot;<\/mark>/);
  assert.equal(rendered.replace(/<\/?mark>/g,''),output(actual,[]));
});

test('comparison is relative to the asserted field and distinguishes an absent key from explicit null',()=>{
  const rule={op:'eq',path:'payload[0]',expected:{'点.号':0,extra:'预期'},
    fields:['payload[0]["点.号"]','payload[0].extra'],passed:false,message:'不一致'};
  const entry={status:'SUCCEEDED',output:{payload:[{'点.号':null}]}};
  const detail=overview([rule],entry);
  assert.match(detail,/<code>等于 0<\/code>/);
  assert.match(detail,/<code>null<\/code>/);
  assert.match(detail,/缺少该字段/);
  assert.match(detail,/预期<\/span><code>等于/);
  assert.match(output(entry.output,[rule]),/<mark>null<\/mark>/);
  assert.match(overview([rule],{status:'SKIPPED'}),/没有可用输出/);
});

test('history uses the stored verdict and suppresses details for withdrawn output',()=>{
  const report={total:1,passed:0,failed:1,status:'FAILED',results:[
    {node_id:'n',op:'exists',path:'secret',fields:['secret'],passed:false,message:'缺失'}]};
  assert.equal(results({assertion_report:report}).get('n').length,1);
  assert.equal(results({assertion_report:report,output_unavailable:true}).size,0);
  assert.equal(overview(report.results,{output_unavailable:true}),'');
  assert.match(badge(report),/未通过/);
  assert.match(badge({...report,status:'CANCELLED'}),/测试已停止/);
  assert.match(badge({status:'UNCHECKED',total:0}),/未配置断言/);
  assert.equal(badge(), '');
});
