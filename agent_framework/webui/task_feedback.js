'use strict';
// Shared presentation only; each operation owns its receipt and recovery guards.
function taskFeedbackNotice({kind,tone,title,message='',detail='',actions=''}){
 const glyph={pending:'clock',success:'check',review:'alert',info:'box'}[tone]||'alert';
 return `<section class="notice task-feedback task-${kind}-notice" data-feedback-state="${tone}" aria-label="任务${kind==='favorite'?'收藏':'归档'}状态">${icon(glyph)}<div class="task-feedback-body"><div class="task-feedback-copy" role="status" aria-atomic="true"><strong>${esc(title)}</strong>${message?`<p>${esc(message)}</p>`:''}${detail?`<p>${esc(detail)}</p>`:''}</div>${actions?`<div class="task-feedback-actions">${actions}</div>`:''}</div></section>`;
}
function taskFeedbackDismissButton(kind,label){
 return `<button id="task-${kind}-dismiss" type="button" class="text-button" data-task-${kind}-dismiss aria-label="${esc(label)}">收起提示</button>`;
}
function restoreTaskFeedbackFocus(actionId){
 if(document.activeElement!==document.body||document.querySelector('dialog[open]'))return;
 const target=document.getElementById(actionId)||document.getElementById('content'),menu=target?.closest('.task-actions-menu');
 (menu&&!menu.open?menu.querySelector('summary'):target)?.focus({preventScroll:true});
}
