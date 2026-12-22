'use strict';

const reminderEditor=(()=>{
 function markup(row){
  return `<div id="reminder-editor">
   <div id="reminder-fields">
    <strong id="reminder-local-title" hidden></strong>
    <h3 id="reminder-subject" tabindex="0">${row.archived?'已归档 · ':''}${esc(row.title)}</h3>
    <div class="reminder-time-caption"><label for="reminder-time">跟进时间</label>
     <span id="reminder-zone"></span></div>
    <div class="reminder-schedule">
     <input type="datetime-local" id="reminder-time" required aria-describedby="reminder-zone">
     <div class="reminder-quick" role="group" aria-label="快捷选择跟进时间">
      <button type="button" class="text-button" data-reminder-quick="hour">1 小时后</button>
      <button type="button" class="text-button" data-reminder-quick="tomorrow">明天 9 点</button>
      <button type="button" class="text-button" data-reminder-quick="week">一周后 9 点</button>
     </div>
    </div>
    <div class="reminder-note-caption"><label for="reminder-note">跟进备注</label>
     <span id="reminder-length"></span></div>
    <textarea id="reminder-note" rows="5" placeholder="例如，核对本周签收记录，再联系仓库确认差异。" aria-describedby="reminder-length" autocomplete="off"></textarea>
   </div>
   <section id="reminder-latest" hidden aria-label="核对最新提醒">
    <strong id="reminder-latest-title"></strong>
    <pre id="reminder-latest-text" tabindex="0"></pre>
   </section>
   <div id="reminder-prompt" role="alertdialog" aria-labelledby="reminder-question" hidden>
    <p id="reminder-question"></p>
    <div class="reminder-actions">
     <button type="button" id="reminder-keep" class="button secondary">继续编辑</button>
     <button type="button" id="reminder-confirm" class="button primary"></button>
    </div>
   </div>
   <div class="reminder-feedback">
    <span id="reminder-status" role="status"></span><span id="reminder-error" role="alert"></span>
    <button type="button" id="reminder-check" class="text-button" hidden>核对结果</button>
   </div>
   <div class="dialog-foot">
    <button type="button" id="reminder-back" class="text-button">返回列表</button>
    <button type="button" id="reminder-adopt" class="button secondary" hidden>载入最新提醒</button>
    <button type="button" id="reminder-revise" class="button secondary" hidden>保留本页输入</button>
    <button type="button" id="reminder-remove" class="text-button">取消提醒</button>
    <button type="button" id="reminder-complete" class="button secondary">标为完成</button>
    <button type="button" id="reminder-save" class="button primary">保存提醒</button>
   </div>
  </div>`;
 }
 function attach(row,ops){
  const {field,setStatus}=ops;
  const input=field('time'),note=field('note'),editor=field('editor');
  let item=row.reminder,initial,precise,attempt,latest,prompt,busy=false,missing=false;
  const dirty=()=>initial.time!==input.value||initial.note!==note.value;
  const same=(a,b)=>a.status===b.status&&a.due_at===b.due_at&&a.note===b.note;
  function sync(){
   const lock=!!(busy||attempt||missing||prompt);
   field('close').disabled=busy;
   field('back').disabled=busy||!!prompt;
   field('save').disabled=field('remove').disabled=lock;
   field('save').setAttribute('aria-busy',String(busy));
   field('remove').hidden=item.status==='none'||!!latest;
   field('complete').hidden=item.status!=='scheduled'||!!latest;
   field('save').hidden=!!latest;
   field('adopt').hidden=field('local-title').hidden=!latest;
   field('revise').hidden=!latest||attempt?.status!=='scheduled';
   editor.classList.toggle('comparing',!!latest);
   editor.querySelector('.dialog-foot').inert=!!prompt;
   field('complete').disabled=lock||dirty();
   field('complete').title=dirty()?'先保存修改，再标为完成':'仅完成提醒';
   field('save').textContent=item.status==='completed'?'重新安排':'保存提醒';
   field('check').hidden=!attempt||!!latest||missing;
   field('check').disabled=busy||!!prompt;
   field('latest').hidden=!latest;
   field('latest').inert=!!prompt;
   input.readOnly=note.readOnly=lock;
   for(const b of editor.querySelectorAll('[data-reminder-quick]'))b.disabled=lock;
   const length=Array.from(note.value).length;
   field('length').textContent=length+' / 500';
   field('length').classList.toggle('over',length>500);
   let caption='本机时间';
   try{
    const due=reminderTime.parse(input.value,precise);
    caption+=' · '+reminderTime.zone(due)+(due*1000<=Date.now()?' · 保存后立即到期':'');
   }catch{/* Explain an incomplete local date on submission. */}
   field('zone').textContent=caption;
  }
  function reset(keep=false){
   const value=item.due_at??reminderTime.quick('tomorrow');
   initial={time:reminderTime.local(value),note:item.note.replace(/\r\n?/g,'\n')};
   if(!keep){precise=value;input.value=initial.time;note.value=initial.note;}
   attempt=null;latest=null;
   field('latest-text').textContent='';
   field('heading').textContent=item.status==='none'?'设置跟进提醒':item.status==='completed'?'重新安排跟进':'编辑跟进提醒';
   sync();
  }
  function dismissPrompt(){
   if(!prompt)return false;
   const {from}=prompt;prompt=null;
   field('prompt').hidden=true;field('fields').inert=false;sync();
   (from?.isConnected&&!from.disabled?from:note).focus({preventScroll:true});
   return true;
  }
  function ask(message,button,action){
   prompt={action,from:document.activeElement};
   field('question').textContent=message;field('confirm').textContent=button;
   field('prompt').hidden=false;field('fields').inert=true;
   sync();field('keep').focus();
  }
  function leave(exit){
   if(busy||dismissPrompt())return;
   if(dirty()||attempt){
    ask(attempt?'尚未核对上次更改。离开不会撤回已经发出的请求，本页输入将丢失。':'离开后将放弃本页尚未保存的修改。','放弃修改',()=>ops.leave(exit));
   }else ops.leave(exit);
  }
  function accepted(saved){
   return same(attempt,saved)&&saved.revision===attempt.revision+(same(attempt,item)?0:1);
  }
  function finish(result){
   const label={scheduled:'已保存跟进提醒。',completed:'已完成跟进，原任务没有变化。',none:'已取消提醒并清除备注。'};
   ops.saved(label[attempt.status],result);
  }
  function uncertain(message){
   busy=false;sync();setStatus('',message);field('check').focus();
  }
  function failure(error){
   if(error.status===404){
    missing=true;busy=false;attempt=null;sync();
    setStatus('','原任务已不可访问，无法保存。可先复制本页备注。');note.focus();return;
   }
   if(error.status===409)return uncertain('其他页面已修改提醒，请核对最新内容。');
   if([400,413,422].includes(error.status)){
    busy=false;attempt=null;sync();
    setStatus('',error.message||'请核对时间和备注。');return;
   }
   uncertain('尚未确认保存结果，请先核对。');
  }
  function save(status){
   if(busy||attempt||missing||prompt)return;
   const body={status,revision:item.revision,note:item.note,due_at:item.due_at};
   if(status==='scheduled'){
    try{body.due_at=reminderTime.parse(input.value,precise);}
    catch(error){setStatus('',error.message);input.focus();return;}
    if(Array.from(note.value).length>500||/[\u0000\ud800-\udfff]/u.test(note.value)){
     setStatus('','备注最多 500 个字符，请检查内容。');note.focus();return;
    }
    if(note.value!==initial.note||item.status==='none')body.note=note.value;
   }else if(status==='none'){body.note='';body.due_at=null;}
   attempt=body;busy=true;sync();setStatus('正在保存提醒…');
   ops.save(body,result=>{
    if(accepted(result.reminder))finish(result);
    else uncertain('保存结果与提交内容不符，请先核对。');
   },failure);
  }
 function check(){
   if(!attempt||busy)return;
   busy=true;sync();setStatus('正在核对上次更改…');
   ops.read(result=>{
    busy=false;
    const saved=result.reminder;
    if(accepted(saved))return finish(result);
    if(saved.revision===item.revision&&same(saved,item)){
     attempt=null;sync();
     setStatus('尚未查到本次更改。请核对保留的输入后再决定是否重试。');
     note.focus();return;
    }
    if(saved.revision<=item.revision)return uncertain('返回的版本无法核对，请重试。');
    latest=result;
    field('latest-title').textContent=saved.status==='none'?'最新状态 · 已取消提醒':
     '最新提醒 · '+(saved.status==='completed'?'已完成 · ':'')+reminderTime.local(saved.due_at).replace('T',' ');
    field('latest-text').textContent=saved.note||'未填写跟进备注';
    field('heading').textContent='核对两个版本';
    field('local-title').textContent='本页输入 · '+input.value.replace('T',' ');
    note.scrollTop=0;
    sync();setStatus('请对照时间和备注，选择要保留的版本。');
    field('adopt').focus();
   },error=>{
    if(error.status===404)return failure(error);
    uncertain('暂时无法读取最新提醒，本页输入已保留。请重试。');
   });
  }
  function resolve(keep){
   if(!latest)return;
   const latestTitle=(latest.archived?'已归档 · ':'')+latest.title;
   field('subject').textContent=latestTitle;
   item=latest.reminder;reset(keep);
   setStatus(keep?'本页输入仍未保存。请核对后点保存，替换刚查看的版本。':'已载入最新内容。');
   note.focus();
  }
  function complete(){if(!dirty()&&item.status==='scheduled')save('completed');}
  editor.addEventListener('input',event=>{
   if(![input,note].includes(event.target)||busy||attempt)return;
   if(event.target===input)precise=item.due_at;
   setStatus();sync();
  });
  editor.addEventListener('click',event=>{
   const b=event.target.closest('button');
   if(!b||busy||b.disabled)return;
   if(b.dataset.reminderQuick){
    precise=reminderTime.quick(b.dataset.reminderQuick);input.value=reminderTime.local(precise);
    setStatus();sync();return;
   }
   switch(b.id){
    case 'reminder-keep':return dismissPrompt();
    case 'reminder-confirm':{
     const action=prompt?.action;dismissPrompt();return action?.();
    }
    case 'reminder-remove':return ask('取消后将清除这条提醒的时间和备注，原任务会保留。','确认取消',()=>save('none'));
    case 'reminder-save':return save('scheduled');
    case 'reminder-complete':return complete();
    case 'reminder-check':return check();
    case 'reminder-adopt':return resolve(false);
    case 'reminder-revise':return resolve(true);
   }
  });
  reset();setStatus('到期后在工作台显示，不会执行任务或发送通知。');input.focus();
  return {leave,complete,dismissPrompt,unsaved:()=>dirty()||!!attempt};
 }
 return {markup,attach};
})();
