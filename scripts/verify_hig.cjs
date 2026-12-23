/* Measurable desktop HIG checks. The fixture provides an agent, a completed
 * task and a populated workbench in a disposable workspace. */
'use strict';
const {verifyQueuedMessages}=require('./queued_message_fixture.cjs');

// Resolve the actual theme colors in Chromium, including out-of-gamut OKLCH.
function measureContrast(){
  const style=getComputedStyle(document.documentElement);
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  const luminance=token=>{
    const color=style.getPropertyValue('--'+token).trim();
    if(!CSS.supports('color',color))throw Error('Invalid color token '+token);
    context.fillStyle=color;
    context.fillRect(0,0,1,1);
    const [r,g,b]=Array.from(context.getImageData(0,0,1,1).data,byte=>{
      const value=byte/255;
      return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;
    });
    return .2126*r+.7152*g+.0722*b;
  };
  const measure=pairs=>Object.fromEntries(pairs.map(pair=>{
    const [foreground,background]=pair.split('/');
    luminance('canvas');
    const bg=luminance(background),fg=luminance(foreground);
    return [pair,(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)];
  }));
  return {
    text:measure(['ink/surface','muted/surface','muted/subtle','nav-muted/chrome','nav-text/chrome',
      'blue/nav-active','blue/feature','ink/feature','muted/feature','progress/progress-soft','blue/blue-soft','blue/surface','blue/subtle','blue/canvas',
      'color-accent-ink/action','color-accent-ink/action-hover','color-accent-ink/blue',
      'control-placeholder/control-background','green/green-soft','amber/amber-soft','red/red-soft']),
    edges:measure(['control-border/control-background','control-border/subtle','border-strong/subtle',
      'control-focus/surface','accent/canvas'])
  };
}

function inspectLayout(){
  const visible=el=>el.checkVisibility()&&!el.closest('[hidden],[inert],.enhanced-select');
  const controls=Array.from(document.querySelectorAll(
    '.sidebar :is(a,button),.topbar :is(a,button),#content :is(button,a[href],input,textarea,select,summary)'
  )).filter(visible);
  const identify=el=>el.id||el.outerHTML.slice(0,100);
  const clipped=controls.filter(el=>{
    const rect=el.getBoundingClientRect();
    return rect.left< -1||rect.right>innerWidth+1||(el.tagName==='BUTTON'&&el.scrollWidth>el.clientWidth+1);
  }).map(identify);
  const missing=controls.filter(el=>el.getAttribute('aria-controls')?.split(/\s+/).some(id=>!document.getElementById(id))).map(identify);
  const unnamed=controls.filter(el=>!el.getAttribute('aria-label')&&!el.getAttribute('aria-labelledby')&&
    !el.labels?.length&&!el.innerText.trim()&&!el.title).map(identify);
  const current=document.querySelectorAll('#main-navigation [aria-current="page"]');
  return {clipped,missing,unnamed,overflow:document.documentElement.scrollWidth-innerWidth,
    heading:document.querySelector('#content h1')?.innerText,
    route:current.length===1&&current[0].dataset.nav,
    error:!!document.querySelector('#content .route-error')};
}

verifyQueuedMessages('hig',async({page,at,check,settle,sizes,capture,geometry})=>{
  for(const theme of ['light','dark']){
    await sizes(1440,theme,'100%',900);
    const colors=await page.evaluate(measureContrast);
    geometry.push({theme,...colors});
    check(theme+' 正文、辅助文字、操作与占位文字色对比度至少 4.5∶1',Math.min(...Object.values(colors.text))>=4.5);
    check(theme+' 表单边界与焦点色对比度至少 3∶1',Math.min(...Object.values(colors.edges))>=3);
  }
  const routes=await at('#main-navigation [data-nav]').evaluateAll(links=>links.map(a=>a.dataset.nav));
  check('覆盖全部十二个导航入口',new Set(routes).size===12);
  for(const route of routes){
    await at('[data-nav="'+route+'"]').click();
    await page.mouse.move(1,1);
    await page.waitForFunction(view=>state.view===view&&!state.busy&&!state.selected&&
      !document.querySelector('#content .route-loading'),route);
    await settle();
    for(const [width,height] of [[1024,768],[1280,720],[1440,900],[1920,1080]]){
      for(const theme of ['light','dark'])for(const scale of ['100%','200%']){
        await sizes(width,theme,scale,height);
        const row=await page.evaluate(inspectLayout);
        const valid=row.route===route&&row.heading&&!row.error&&!row.clipped.length&&
          !row.missing.length&&!row.unnamed.length&&row.overflow<=1;
        geometry.push({width,height,theme,scale,...row});
        if(!valid)console.error(row);
        check([route,width,theme,scale].join(' / ')+' 标题、导航定位、可见控件名称与布局',valid);
        if(width===1440&&scale==='100%')await capture(route+'-'+theme);
      }
    }
  }
}).catch(error=>{console.error(error);process.exitCode=1;});
