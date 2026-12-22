'use strict';

// Only the reply projection is eligible for delivery. Keep document production
// independent of the live dialog, including any text injected after preview.
const replyReading=(()=>{
 const specs={
  'reply-excerpt':{name:'精选回复',file:'selected-replies.html'},
  'reply-collection':{name:'合并回复',file:'marked-replies.html'}
 };
 const field=(prefix,id)=>document.getElementById(prefix+'-'+id);
 const text=value=>typeof value==='string'&&!!value.trim()&&!value.includes('\0');
 const exact=(row,keys)=>row&&typeof row==='object'&&!Array.isArray(row)&&
  Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
 function validate(packet,items,withSources,multiple){
  const fail=()=>{throw Error('阅读版与所选回复或来源设置不符，请重新预览。');};
  if(packet?.format!=='reading'||packet.sources!==withSources||
     !Array.isArray(packet.sections)||packet.sections.length!==items.length)return fail();
  let bytes=0;
  for(const [index,row] of packet.sections.entries()){
   if(!exact(row,['heading','body','sources','limitations'])||
      row.heading!==(multiple?'回复 '+(index+1):'第 '+items[index].number+' 轮回复')||
      !text(row.body)||!Array.isArray(row.limitations)||!row.limitations.every(text)||
      !Array.isArray(row.sources)||(!withSources&&row.sources.length)||
      !row.sources.every(entry=>exact(entry,['label','ref','text'])&&Object.values(entry).every(text)))return fail();
   bytes+=new Blob([row.body,...row.limitations,...row.sources.flatMap(s=>[s.label,s.ref,s.text])]).size;
   if(bytes>4194304)throw Error('内容超过 4 MiB，请减少选择或分次导出。');
  }
 }
 function engine(){
  if(typeof markdownit!=='function')throw Error('阅读排版组件未加载，请刷新页面或改用 Markdown。');
  const md=markdownit({html:false,breaks:true,linkify:false,typographer:false,maxNesting:24});
  // Use the conversation's reference syntax. Plain [field]: value lines
  // must not disappear as unused relative-link definitions.
  const conversation=replyMarkdownEngine();
  md.validateLink=conversation.validateLink;
  const rules=md.renderer.rules;
  // Keep link destinations visible off line, without anchors, requests or
  // remote tracking pixels. A URL in the reply is never a resource to load.
  rules.link_open=(tokens,i,opts,env)=>{
   env.address=tokens[i].attrGet('href');
   return '<span class="reading-link">';
  };
  rules.link_close=(tokens,i,opts,env)=>'</span> <span class="reading-url">('+esc(env.address)+')</span>';
  rules.image=(tokens,i,opts,env,self)=>{
   const token=tokens[i],label=self.renderInlineAsText(token.children||[],opts,env);
   return '<span class="reading-link">'+esc(label||'图片')+'</span> <span class="reading-url">('+esc(token.attrGet('src'))+')</span>';
  };
  for(const type of ['heading_open','heading_close']){
   rules[type]=(tokens,i,opts,env,self)=>{
    tokens[i].tag='h'+Math.min(6,Number(tokens[i].tag.slice(1))+2);
    return self.renderToken(tokens,i,opts);
   };
  }
  rules.fence=rules.code_block=(tokens,i)=>'<pre><code>'+esc(tokens[i].content)+'</code></pre>\n';
  // markdown-it emits inline style for aligned cells. Do not carry arbitrary
  // attributes from the Markdown renderer into the page or its download.
  for(const tag of ['th','td']){
   rules[tag+'_open']=(tokens,i)=>{
    const align=/^text-align:(center|right)$/.exec(tokens[i].attrGet('style')||'');
    return '<'+tag+(tag==='th'?' scope="col"':'')+(align?' class="reading-'+align[1]+'"':'')+'>';
   };
  }
  return md;
 }
 function body(md,source,budget){
  // A small Markdown file can repeat a large URL or table heading thousands
  // of times. Keep the complete source readable if expansion would be costly.
  const plain=()=>'<p class="reading-literal">此条回复按原文显示。</p><pre>'+esc(source)+'</pre>';
  if(source.length>262144)return plain();
  const env={},tokens=md.parse(source,env);
  if(!tokens.length)return plain();
  let nodes=tokens.length,extra=0;
  for(const token of tokens){
   nodes+=token.children?.length||0;
   for(const inline of token.children||[]){
    if(inline.type==='link_open'||inline.type==='image')extra+=(inline.attrGet('href')||inline.attrGet('src')||'').length;
   }
  }
  if(nodes>budget.nodes||extra>budget.extra)return plain();
  const template=document.createElement('template');
  template.innerHTML=md.renderer.render(tokens,md.options,env);
  // A high column count can make even a fixed-width table clip on paper.
  // Present each record as labeled values, retaining row and column order.
  for(const table of template.content.querySelectorAll('table')){
   const headers=Array.from(table.tHead.rows[0].cells);
   if(headers.length<=5)continue;
   extra+=table.tHead.textContent.length*(table.rows.length-1);
   if(extra>budget.extra)return plain();
   const records=document.createElement('div');
   records.className='reading-records';
   if(!table.tBodies.length){
    const row=document.createElement('p');
    row.textContent=headers.map(node=>node.textContent).join(' · ');records.append(row);
   }
   for(const group of table.tBodies)for(const row of group.rows){
    const list=document.createElement('dl');
    for(const [index,cell] of Array.from(row.cells).entries()){
     const key=document.createElement('dt'),value=document.createElement('dd');
     key.textContent=headers[index]?.textContent||'第 '+(index+1)+' 列';
     value.append(...Array.from(cell.childNodes));
     list.append(key,value);
    }
    records.append(list);
   }
   table.replaceWith(records);
  }
  budget.nodes-=nodes;budget.extra-=extra;
  return template.innerHTML;
 }
 function section(md,row,budget){
  const sources=row.sources.map(s=>`<li><strong>${esc(s.label)}</strong> <span>[${esc(s.ref)}]</span><p>${esc(s.text)}</p></li>`).join('');
  const notes=row.limitations.map(note=>'<li>'+esc(note)+'</li>').join('');
  return `<section class="reading-entry"><h2>${esc(row.heading)}</h2>
   <div class="reading-body">${body(md,row.body,budget)}</div>
   ${sources?'<section class="reading-sources"><h3>来源</h3><ol>'+sources+'</ol></section>':''}
   ${notes?'<aside class="reading-limitations"><h3>限制与说明</h3><ul>'+notes+'</ul></aside>':''}</section>`;
 }
 function prepare(prefix,packet,items,sources){
  validate(packet,items,sources,prefix==='reply-collection');
  const sheet=document.getElementById('reply-reading-style')?.sheet;
  if(!sheet?.cssRules.length)throw Error('阅读版样式未加载，请刷新页面或改用 Markdown。');
  const styles=Array.from(sheet.cssRules,rule=>rule.cssText).join('\n');
  const md=engine(),budget={nodes:50000,extra:4194304};
  const entries=packet.sections.map(row=>section(md,row,budget)).join('\n');
  const count=items.length+' 条回复'+(packet.sections.some(row=>row.sources.length)?' · 含来源原文':'');
  const paper=title=>`<article class="reading-paper"><header><h1>${esc(title)}</h1><span>${count}</span></header>\n${entries}</article>`;
  const selection=JSON.stringify(items.map(item=>[item.run_id,item.checkpoint_version]).sort());
  return {paper,styles,selection};
 }
 function controls(prefix){
  return `<div class="reading-panel dialog-body" id="${prefix}-paper" hidden>
   <label class="reading-title-label">文档标题<input type="text" maxlength="120" placeholder="${specs[prefix].name}" id="${prefix}-paper-title" autocomplete="off"></label>
   <div class="reading-sheet" tabindex="0" role="region" aria-label="离线阅读版预览"></div>
  </div>`;
 }
 function sync(prefix,s,busy,empty=false){
  const reading=field(prefix,'reading'),preview=s.preview,active=!!preview?.paper;
  const paper=field(prefix,'paper'),label=field(prefix,'paper-title'),sheet=paper.querySelector('.reading-sheet');
  reading.hidden=!!preview;reading.disabled=empty;
  reading.setAttribute('aria-disabled',String(busy||empty));
  reading.setAttribute('aria-busy',String(busy&&s.reading===true));
  reading.textContent=busy&&s.reading?'正在准备…':'预览阅读版';
  field(prefix,'html').hidden=paper.hidden=!active;
  if(!active){
   sheet.replaceChildren();label.oninput=null;
   return;
  }
  const {name,file}=specs[prefix];
  if(s.titleSelection!==preview.selection)label.value='';
  s.titleSelection=preview.selection;
  field(prefix,'title').textContent='预览阅读版';
  field(prefix,'document').hidden=field(prefix,'copy').hidden=field(prefix,'download').hidden=true;
  const status=field(prefix,'status');
  const hint='分享前请核对内容。打开 HTML 可打印或另存为 PDF。';
  status.textContent=hint;
  const title=()=>label.value.trim()||name;
  sheet.innerHTML=preview.paper(title());
  label.oninput=()=>{
   sheet.querySelector('h1').textContent=title();
   status.textContent=hint;
   const error=field(prefix,'error');error.textContent='';
  };
  preview.download=()=>{
   const error=field(prefix,'error');error.textContent='';
   const link=document.createElement('a');
   let url;
   try{
    const heading=title();
    const html=`<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(heading)}</title>
<style>body{margin:0;padding:0;background:#f2f4f7}@media print{body{background:white}}\n${preview.styles}</style>
</head><body>${preview.paper(heading)}</body></html>`;
    const fileBlob=new Blob([html],{type:'text/html;charset=utf-8'});
    url=URL.createObjectURL(fileBlob);
    link.href=url;link.download=file;document.body.append(link);link.click();
    status.textContent=file+' 已交给浏览器下载，可打开后打印。';
   }catch{
    error.hidden=false;error.textContent='阅读版下载未完成。请重试，或返回选择后预览 Markdown。';
   }finally{
    link.remove();if(url)setTimeout(()=>URL.revokeObjectURL(url),1000);
   }
  };
  paper.scrollTop=0;
 }
 function renderText(source){
  return body(engine(),source,{nodes:50000,extra:4194304});
 }
 return {controls,prepare,sync,renderText};
})();
