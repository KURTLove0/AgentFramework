'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {getEventListeners}=require('node:events');
const {read,ranges,accept,maxBytes}=require('../agent_framework/webui/local_text.js');
const file=(value,name='示例.txt',type='')=>new File([value],name,{type});
const unreadable={name:'输入.txt',size:1,arrayBuffer:()=>{throw Error('private path');}};

test('UTF-8 with and without BOM keeps spacing and normalizes mixed line endings',async()=>{
 const input=' \t仓库📦  \r\n\r换行👩‍💻\n  \r';
 const expected=' \t仓库📦  \n\n换行👩‍💻\n  \n';
 for(const prefix of ['','\uFEFF']){
  assert.equal(await read(file(prefix+input)),expected);
 }
 assert.equal(await read(file('<script>示例</script>\t&& &lt;')),'<script>示例</script>\t&& &lt;');
});

test('UTF-16 requires its BOM and works in both byte orders',async()=>{
 const original=Buffer.from('\uFEFF提货📦\r\n明细','utf16le');
 for(const bytes of [original,Buffer.from(original).swap16()]){
  assert.equal(await read(file(bytes)),'提货📦\n明细');
 }
 await assert.rejects(read(file(Buffer.from('hello','utf16le'))),/纯文本/);
});

test('malformed input never silently falls back to replacement text',async()=>{
 for(const bytes of [[0xc0,0x80],[0xef,0xbb,0xbf,0xff],[0xed,0xa0,0x80],[0xff,0xfe,0x80],
                     [0xff,0xfe,0x00,0xd8],[0xfe,0xff,0xdc,0x00],[0xe4,0xb8]]){
  await assert.rejects(read(file(Uint8Array.from(bytes))),/编码.*UTF-8/);
 }
 await assert.rejects(read(file('已有乱码\uFFFD')),/编码/);
});

test('empty files, blank content and binary or control characters are rejected',async()=>{
 await assert.rejects(read(file('')),/为空/);
 for(const blank of ['\uFEFF','\n\r\t \u3000','\u200B\u200D\uFE0F',Buffer.from([0xff,0xfe])])
  await assert.rejects(read(file(blank)),/空白/);
 for(const text of ['正文\x00','正文\x08','正文\x0b','正文\x0c','正文\x1b[31m','正文\x7f','正文\u0085',
                    'PK\x03\x04','%PDF-1.7\n%%EOF','{\\rtf1 hello}','GIF89a']){
  await assert.rejects(read(file(text,'示例.MD','text/plain')),/纯文本/);
 }
});

test('the extension is checked before reading, including archives with spoofed MIME types',async()=>{
 for(const name of ['file.pdf','file.XLSX','list.txt.zip','log.tar.gz','app.exe','file.png','file.bin','.env']){
  await assert.rejects(read({...unreadable,name,type:'text/plain'}),/不支持这种文件格式/);
 }
 for(const item of [null,{},file('x',''),file('x','../test.txt'),file('x','a\\b.txt'),
                     {...unreadable,isDirectory:true},{...unreadable,kind:'directory'}])
  await assert.rejects(read(item),/文件夹/);
});

test('common data and source files, multi-dot names and extensionless text',async()=>{
 for(const name of ['README','发布清单','📄.TXT','batch.2027.LOG','交接.Md','意见.Markdown','测试.CSV','table.tsv',
                    'api.jsonl','record.NDJSON','config.YAML','a.XML','query.sql','example.d.ts','main.py','main.cpp']){
  assert.equal(await read(file('x',name)),'x');
 }
 const picker=new Set(accept.split(','));
 for(const type of ['text/plain','.txt','.md','.log','.csv','.json','.yaml','.sql','.ts'])
  assert.ok(picker.has(type),type);
});

test('2 MiB is an inclusive byte budget and oversize files are rejected before reading',async()=>{
 assert.equal(maxBytes,2097152);
 const exact='📦'.repeat(maxBytes/4);
 assert.equal(await read(file(exact)),exact);
 await assert.rejects(read(file(exact+'p')),/超过 2 MiB/);
 await assert.rejects(read({...unreadable,size:maxBytes+1}),/超过 2 MiB/);
 for(const size of [NaN,-1,1.01,Infinity,undefined]){
  await assert.rejects(read({...unreadable,size}),/文件大小/);
 }
});

test('read failures omit underlying details and a partial read never returns partial text',async()=>{
 for(const input of [unreadable,{...unreadable,arrayBuffer:async()=>{throw Error('private data');}}]){
  const {signal}=new AbortController();
  await assert.rejects(read(input,signal),error=>/读取失败/.test(error.message)&&!error.message.includes('private'));
  assert.equal(getEventListeners(signal,'abort').length,0);
 }
 const changed={name:'data.csv',size:10,arrayBuffer:()=>file('x,y').arrayBuffer()};
 await assert.rejects(read(changed),/文件大小发生变化/);
});

test('abort settles without waiting, cleans up listeners and discards late completion',async()=>{
 const cancelled=new AbortController();
 cancelled.abort('internal reason');
 await assert.rejects(read(unreadable,cancelled.signal),{name:'AbortError'});
 for(const lateError of [false,true]){
  const controller=new AbortController(),{signal}=controller;
  const pending=Promise.withResolvers();
  const first=read({...unreadable,arrayBuffer:()=>pending.promise},signal);
  assert.equal(getEventListeners(signal,'abort').length,1);
  controller.abort();
  await assert.rejects(first,{name:'AbortError'});
  assert.equal(getEventListeners(signal,'abort').length,0);
  const newer=new AbortController();
  const second=read(file('新文件'),newer.signal);
  if(lateError)pending.reject(Error('private data'));
  else pending.resolve(await file('a').arrayBuffer());
  assert.equal(await second,'新文件');
  assert.equal(getEventListeners(newer.signal,'abort').length,0);
 }
});

test('line starts match textarea UTF-16 offsets without inventing a final blank line',async()=>{
 assert.deepEqual(ranges(''),[]);
 assert.deepEqual(ranges('x'),[0]);
 assert.deepEqual(ranges('\n'),[0]);
 assert.deepEqual(ranges('\n\n'),[0,1]);
 const text=await read(file('📦\r\n\r复核\ne\u0301\n'));
 const starts=ranges(text);
 assert.deepEqual(starts,[0,3,4,7]);
 assert.deepEqual(starts.map((start,i)=>text.slice(start,starts[i+1])),['📦\n','\n','复核\n','e\u0301\n']);
 assert.deepEqual(ranges(text.trimEnd()),starts);
});
