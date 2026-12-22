'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const path=require('node:path');
const fs=require('node:fs');
const vm=require('node:vm');

// Run the shipped, shared comparison code with no DOM or network.
const events={addEventListener(){}};
const context=vm.createContext({window:events,document:events,time:n=>String(Math.floor(n))});
for(const file of ['task_message_history.js','library_compare.js']){
 const source=fs.readFileSync(path.join(__dirname,'../agent_framework/webui',file),'utf8');
 vm.runInContext(source,context,{filename:file});
}
const {messageEditRanges,fieldRows}=vm.runInContext('({messageEditRanges,fieldRows:libraryCompare.fieldRows})',context);
const segmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const boundaries=text=>new Set([text.length,...Array.from(segmenter.segment(text),s=>s.index)]);

function checkEdits(before,after){
 const {ranges,coarse}=messageEditRanges(before,after);
 const a=boundaries(before),b=boundaries(after);
 let i=0,j=0,reconstructed='';
 for(const {before:[start,end],after:[next,last]} of ranges){
  assert.ok(start>=i&&end>=start&&next>=j&&last>=next);
  assert.ok(a.has(start)&&a.has(end)&&b.has(next)&&b.has(last));
  const same=before.slice(i,start);
  assert.equal(same,after.slice(j,next));
  assert.notEqual(before.slice(start,end),after.slice(next,last));
  reconstructed+=same+after.slice(next,last);
  i=end;j=last;
 }
 assert.equal(before.slice(i),after.slice(j));
 assert.equal(reconstructed+before.slice(i),after);
 assert.equal(ranges.length===0,before===after);
 return {ranges,coarse};
}

test('change intervals reconstruct both versions across repeated punctuation and Unicode',()=>{
 const tokens=['甲','乙','。','。','，','？',' ','\t','\r\n','\n','📦','🧑🏻‍🔧','e\u0301','🇨🇳'];
 let seed=43519;
 const take=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 const make=()=>Array.from({length:take(25)},()=>tokens[take(tokens.length)]).join('');
 for(let i=0;i<500;i++){
  const prefix=make(),suffix=make(),before=prefix+make()+suffix,after=prefix+make()+suffix;
  assert.equal(checkEdits(before,after).coarse,false);
  assert.equal(checkEdits(after,before).coarse,false);
 }
});

test('empty, identical and whitespace-only passages retain exact source boundaries',()=>{
 const sample='签收单\r\n\t尾注   ';
 for(const a of ['',sample,' ','\n'])for(const b of ['',sample,'  ','\r\n'])checkEdits(a,b);
});

test('large replacements preserve the entire common prefix and suffix',()=>{
 const prefix='同意。🧑🏻‍🔧',suffix='📦\n等待交接。';
 const {ranges,coarse}=checkEdits(prefix+'甲'.repeat(19000)+suffix,prefix+'乙'.repeat(19000)+suffix);
 assert.equal(coarse,true);
 assert.equal(ranges.length,1);
 for(const side of ['before','after']){
  assert.equal(ranges[0][side][0],prefix.length);
  assert.equal(ranges[0][side][1],prefix.length+19000);
 }
});

const saved={title:'验收标准',content:{text:'第一版'},visibility:'PROJECT',source_uri:'仓库',source_version:'1',
 effective_at:1234.125,effective_until:1245.875,critical:false,conflict_key:'',standard_ref:null};
test('server defaults and lifecycle stamps do not create editorial changes',()=>{
 const {critical,conflict_key,standard_ref,...form}=saved;
 const rows=fieldRows({...saved,status:'REVIEW',version:2,observed_at:123},form);
 assert.ok(rows.length>=6);
 assert.equal(rows.some(row=>row.changed),false);
});
test('two different effective times within a second remain distinguishable',()=>{
 const first=fieldRows(saved,{...saved,effective_at:saved.effective_at+.125})[0];
 assert.equal(first.key,'effective_at');
 assert.equal(first.changed,true);
 assert.notEqual(first.left,first.right);
});
test('restrictions, scope and source changes appear before unchanged metadata',()=>{
 const rows=fieldRows(saved,{...saved,visibility:'PRIVATE',source_version:'2',content:{...saved.content,limitations:['同批次','签收后']}});
 assert.deepEqual(Array.from(rows.slice(0,3),row=>row.key),['visibility','source_version','content.limitations']);
 assert.ok(rows.slice(0,3).every(row=>row.changed));
 assert.ok(rows.slice(3).every(row=>!row.changed));
 assert.match(rows[2].right,/同批次\n2\. 签收后/);
});
