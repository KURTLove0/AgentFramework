/* Exercise the standalone document renderer with deterministic synthetic reports.
   The export and fault journeys cover the selection, service and version checks. */
'use strict';
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

verifyQueuedMessages('reply-reading-document',async({page,check,geometry,gate,fs})=>{
  const out=path.dirname(gate);
  const entries=[
    {heading:'回复 1',body:[
      '## 到货核对', '本次共核对 **96 箱**，其中 94 箱已签收，2 箱需要补齐记录。',
      '| 交接点 | 到货 | 已签收 | 待复核 |','| --- | ---: | ---: | ---: |',
      '| 北仓 | 42 | 41 | 1 |','| 东仓 | 54 | 53 | 1 |','| 合计 | 96 | 94 | 2 |',
      '', '先按交接单号核对两条差异，再联系当班人员补齐凭证。'
    ].join('\n'),sources:[{label:'当日交接记录',ref:'示例 A',text:'北仓 42 箱，东仓 54 箱。两处各有 1 箱待复核。'}],
    limitations:['示例数据仅用于演示排版。']},
    {heading:'回复 2',body:['## 复核清单','1. 核对交接时间与箱号。','2. 收到清晰的回执后，再更新签收状态。',
      '', '| 仓库 | 单号 | 箱号 | 当前状态 | 缺少材料 | 下一步 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| 北仓 | N-014 | 041 | 待核对 | 签收照片 | 补拍签收页 |',
      '| 东仓 | E-006 | 053 | 待核对 | 回执编号 | 核实编号 |',
      '', '> 请保留原始回执，方便后续追溯。'
    ].join('\n'),sources:[],limitations:[]}
  ];
  // Mount the same document controls as the two export dialogs without
  // editing any task content or depending on a particular model's reply.
  const prepare=async(rows,title)=>{
    await page.evaluate(({rows,title})=>{
      const prefix='reply-collection',node=document.createElement('div');
      node.id='fixture-reading';
      document.getElementById(node.id)?.remove();
      node.innerHTML=replyReading.controls(prefix)+['reading','html','title','document','copy','download','status','error']
        .map(name=>'<button id="'+prefix+'-'+name+'"></button>').join('');
      document.body.append(node);
      const items=rows.map((_,i)=>({number:i+1}));
      const preview=replyReading.prepare(prefix,{format:'reading',sources:true,sections:rows},items,true);
      replyReading.sync(prefix,{preview},false);
      const input=node.querySelector('input');
      input.value=title;input.dispatchEvent(new Event('input'));
      node.querySelector('#reply-collection-html').onclick=preview.download;
    },{rows,title});
  };
  const download=async name=>{
    const [item]=await Promise.all([page.waitForEvent('download'),page.locator('#reply-collection-html').press('Enter')]);
    const file=path.join(out,name+'.html');
    await item.saveAs(file);
    return file;
  };
  const context=await page.context().browser().newContext({viewport:{width:1180,height:910},offline:true});
  const offline=await context.newPage(),requests=[],errors=[];
  offline.on('pageerror',error=>errors.push(error.message));
  offline.on('request',r=>{if(!r.url().startsWith('file:'))requests.push(r.url());});
  try{
    const heading='到货签收与差异复核';
    await prepare(entries,heading);
    const original=await page.locator('#fixture-reading .reading-paper').innerHTML();
    await page.locator('#fixture-reading .reading-body').first().evaluate(el=>el.textContent='无关页面内容');
    const sample=await download('reading-sample');
    await offline.goto(pathToFileURL(sample).href);
    const at=selector=>offline.locator(selector);
    check('下载使用原预览，不复制页面上后来插入的内容',await at('.reading-paper').innerHTML()===original&&await offline.title()===heading);
    check('普通表格保留列标题和数值对齐',await at('table th[scope=col]').count()===4&&
      (await at('table td').allTextContents()).join(',')==='北仓,42,41,1,东仓,54,53,1,合计,96,94,2'&&
      await at('table td').nth(1).evaluate(el=>getComputedStyle(el).textAlign==='right'));
    check('六列表格按行显示字段，顺序、空位和前导零不丢失',
      (await at('.reading-records dt').allTextContents()).join(',')===Array(2).fill('仓库,单号,箱号,当前状态,缺少材料,下一步').join(',')&&
      (await at('.reading-records dd').allTextContents()).join(',')==='北仓,N-014,041,待核对,签收照片,补拍签收页,东仓,E-006,053,待核对,回执编号,核实编号');
    check('来源与限制仅在对应回复中出现',await at('.reading-entry').first().locator('.reading-sources,.reading-limitations').count()===2&&
      await at('.reading-entry').last().locator('.reading-sources,.reading-limitations').count()===0);
    await offline.screenshot({path:path.join(out,'reading-sample.png'),fullPage:true});
    for(const [media,width] of [['screen',390],['screen',1024],['print',660]]){
      await offline.setViewportSize({width,height:850});await offline.emulateMedia({media});
      const metrics=await offline.evaluate(()=>({
        overflow:document.documentElement.scrollWidth-innerWidth,
        clipped:[...document.querySelectorAll('th,td,dt,dd,h1,h2,h3,pre,p,li')].filter(el=>el.scrollWidth>el.clientWidth+2||el.scrollHeight>el.clientHeight+2).map(el=>el.tagName)
      }));
      geometry.push({media,width,...metrics});
      check(media+' '+width+' 表格和记录无裁切',metrics.overflow<=1&&!metrics.clipped.length);
    }
    await offline.pdf({path:path.join(out,'reading-sample.pdf'),format:'A4',printBackground:true,
      margin:{left:'18mm',right:'18mm',top:'16mm',bottom:'16mm'}});
    await offline.emulateMedia({media:'screen'});
    const literal='</style><img src="https://example.invalid/a"><script>window.injected=1</script>';
    const rows=[
      {heading:'回复 1',body:literal+'\n\n## 回复 2\n\n```sh\n# 代码没有闭合\n',
        sources:[{label:literal,ref:'[链接](https://example.invalid)',text:'```\n# 来源内容\n'+literal}],
        limitations:['### 回复 2\n'+literal]},
      {heading:'回复 2',body:'**第二条独立回复**',sources:[],limitations:[]}
    ];
    await prepare(rows,literal);
    await offline.goto(pathToFileURL(await download('reading-boundaries')).href);
    check('标题、来源与限制中的标签按原样显示，没有执行代码',await offline.title()===literal&&
      await at('h1').textContent()===literal&&await at('.reading-limitations li').textContent()===rows[0].limitations[0]&&
      await at('.reading-sources p').textContent()===rows[0].sources[0].text&&
      !await at('script,img,iframe,video,audio,object,[href],[src]').count()&&!await offline.evaluate(()=>window.injected));
    check('伪造分隔标题与未闭合代码块不影响下一条和限制说明',
      await at('.reading-entry').count()===2&&await at('h2').count()===2&&
      await at('pre code').textContent()==='# 代码没有闭合\n'&&
      await at('.reading-entry').last().locator('strong').textContent()==='第二条独立回复');
    const fields='[批次]: WMS-2026\n[进度]: 已完成\n\n请核对库存。';
    const onlyLink='[项目]: https://example.invalid';
    await prepare([{...rows[0],body:fields},{...rows[1],body:onlyLink}],'交付状态');
    const blocks=await page.locator('#fixture-reading .reading-body').allTextContents();
    check('方括号键值行和仅有引用定义的内容仍可阅读',blocks[0].includes('[批次]: WMS-2026')&&
      blocks[0].includes('[进度]: 已完成')&&blocks[1].includes(onlyLink));
    const long='第一行\n'+'字'.repeat(280000)+'\n完整末尾 📦';
    const repeated='[A]: https://example.invalid/'+'x'.repeat(16384)+'\n\n'+'[A] '.repeat(300);
    await prepare([{...rows[0],body:long},{...rows[1],body:repeated}],'原文保留测试');
    const large=await download('reading-large');
    const source=await fs.readFile(large,'utf8');
    check('超长内容完整保留，重复引用没有放大成数兆字节',source.includes(long)&&source.includes(repeated)&&
      (source.match(/class="reading-literal"/g)||[]).length===2&&Buffer.byteLength(source)<1100000);
    check('离线阅读期间没有外部资源请求或脚本异常',requests.length===0&&errors.length===0);
  }finally{await context.close();}
});
