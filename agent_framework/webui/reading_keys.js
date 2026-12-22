'use strict';

// Polling can replace a reading pane during the browser's keyboard scroll
// animation. Finish the step before the redraw captures the pane's position.
function scrollReadingPane(event){
 if(event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
 const pane=event.target;
 if(pane!==document.activeElement||!pane.matches?.('#content :is(.daily-reading,.asset-reading-body,.evaluation-reading,.domain-reading,.workspace-reading,.ontology-graph[data-reading-key])[tabindex]')||
    pane.isContentEditable||pane.matches('input,textarea,select'))return;
 const {key}=event;
 if(pane.matches('.ontology-graph')&&['ArrowLeft','ArrowRight','Home','End'].includes(key)&&pane.scrollWidth>pane.clientWidth){
  const step=Math.max(40,pane.clientWidth/8);
  const left=key==='End'?pane.scrollWidth:key==='Home'?0:pane.scrollLeft+(key==='ArrowLeft'?-step:step);
  event.preventDefault();
  pane.scrollTo({left,behavior:'instant'});
  return;
 }
 if(!['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(key))return;
 const height=pane.clientHeight,end=pane.scrollHeight-height;
 if(height<1||end<1)return;
 const style=getComputedStyle(pane);
 if(!['scroll','auto'].includes(style.overflowY))return;
 const line=parseFloat(style.lineHeight)||parseFloat(style.fontSize)*1.5;
 const page=Math.max(height/2,height-line);
 const delta=key.startsWith('Arrow')?line:page;
 const top=key==='End'?end:key==='Home'?0:pane.scrollTop+(key.endsWith('Up')?-delta:delta);
 event.preventDefault();
 pane.scrollTo({top,behavior:'instant'});
}
document.addEventListener('keydown',scrollReadingPane);
