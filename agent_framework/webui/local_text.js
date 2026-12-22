'use strict';

// Decode only the File supplied by the picker or drop event. File.type can be
// empty and the same source extension can have different OS associations.
const localText=(()=>{
 const maxBytes=2*1024*1024;
 const extensions=new Set((
  'txt text log md markdown mdx rst csv tsv json jsonl ndjson jsonc yaml yml xml sql toml ini cfg conf '+
  'html htm css scss less vue svelte js mjs cjs jsx ts tsx mts cts py pyi rb php java kt kts scala '+
  'go rs c h cc cpp cxx hpp cs swift m mm r lua sh bash zsh fish ps1 bat cmd pl dart gradle proto'
 ).split(' '));
 const accept=['text/plain',...Array.from(extensions,ext=>'.'+ext)].join(',');
 const encodingError='无法识别文字编码，请另存为 UTF-8 或带 BOM 的 UTF-16 文本。';
 const aborted=()=>new DOMException('已取消读取文件。','AbortError');

 function validate(file){
  if(!file||file.isDirectory||file.kind==='directory'||typeof file.arrayBuffer!=='function'||
     typeof file.name!=='string'||!file.name.trim()||/[\\/\x00-\x1f\x7f-\x9f]/.test(file.name))
   throw Error('请选择单个文本文件，不能读取文件夹。');
  const dot=file.name.lastIndexOf('.');
  if(dot!==-1&&!extensions.has(file.name.slice(dot+1).toLowerCase()))
   throw Error('不支持这种文件格式。请先另存为 TXT、Markdown 或 CSV 等文本文件。');
  if(!Number.isSafeInteger(file.size)||file.size<0)throw Error('无法确认文件大小，请重新选择。');
  if(file.size>maxBytes)throw Error('文件超过 2 MiB，请拆分后再选择。');
  if(!file.size)throw Error('文件为空。请选择有正文的文本文件。');
 }

 async function read(file,signal){
  if(signal?.aborted)throw aborted();
  validate(file);
  // Blob.arrayBuffer() has no signal option. Stop waiting immediately and
  // discard any completion of the old read, including a late rejection.
  let buffer,cancel;
  try{
   const pending=[];
   if(signal)pending.push(new Promise(resolve=>{
    cancel=()=>resolve(null);
    signal.addEventListener('abort',cancel,{once:true});
   }));
   pending.push(file.arrayBuffer());
   buffer=await Promise.race(pending);
  }catch{
   if(signal?.aborted)throw aborted();
   throw Error('文件读取失败，请确认文件仍可打开后重新选择。');
  }finally{
   if(cancel)signal.removeEventListener('abort',cancel);
  }
  if(signal?.aborted)throw aborted();
  if(buffer?.byteLength!==file.size)throw Error('读取期间文件大小发生变化，请重新选择。');
  const bytes=new Uint8Array(buffer);
  const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':
   bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
  let text;
  try{text=new TextDecoder(encoding,{fatal:true}).decode(bytes);}
  catch{throw Error(encodingError);}
  if(text.includes('\uFFFD'))throw Error(encodingError);
  // Keep tabs and line endings. Also catch printable document headers in
  // files with misleading text extensions.
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)||/^(?:%PDF-\d|{\\rtf\d|GIF8[79]a)/.test(text))
   throw Error('文件含二进制内容或控制字符，请另存为纯文本后再选择。');
  // Ignore zero-width spacing for the emptiness check only. Keep joiners
  // and variation selectors intact in ordinary text and emoji sequences.
  if(!/[^\s\p{Default_Ignorable_Code_Point}]/u.test(text))throw Error('正文只有空白。请选择有文字的文件。');
  return text.replace(/\r\n?/g,'\n');
 }

 // Offset units match HTML text selection, including non-BMP characters.
 // A terminal LF belongs to the previous line and creates no extra row.
 function ranges(text){
  const starts=[];
  for(let i=0;i<text.length;){
   starts.push(i);
   const next=text.indexOf('\n',i);
   if(next<0)break;
   i=next+1;
  }
  return starts;
 }
 return {read,ranges,maxBytes,accept};
})();

if(typeof module!=='undefined'&&module.exports)module.exports=localText;
