'use strict';

// Only an unconfirmed request survives a reload of this tab. Never persist
// task names, reminder notes or the user's selection before confirmation.
const reminderBatch=(()=>{
 const limit=100,memory=new Map();
 const key=scope=>'agent-reminder-batch:v1:'+scope;
 const uuid=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
 const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
 const validRows=rows=>Array.isArray(rows)&&rows.length>0&&rows.length<=limit&&
  rows.every(row=>exact(row,['task_id','revision'])&&draftCatalogIdentifier(row.task_id)&&
   Number.isSafeInteger(row.revision)&&row.revision>0)&&new Set(rows.map(r=>r.task_id)).size===rows.length;
 function validRequest(body){
  if(!uuid(body?.request_id))return false;
  if(body.action==='undo')return exact(body,['request_id','action','original_id'])&&
   uuid(body.original_id)&&body.original_id!==body.request_id;
  if(!validRows(body.items))return false;
  if(body.action==='reschedule')return exact(body,['request_id','action','items','due_at'])&&reminderTime.inRange(body.due_at);
  return body.action==='complete'&&exact(body,['request_id','action','items']);
 }
 // The request for an undo carries only the original request ID. Keep the
 // expected changes separately so even after reload we can check every row.
 function validExpected(body,expected){
  if(!Array.isArray(expected)||!validRows(expected.map(r=>({task_id:r?.task_id,revision:r?.revision}))))return false;
  if(body.items&&body.items.length!==expected.length)return false;
  return expected.every((r,i)=>{
   if(!exact(r,['task_id','revision','result_revision'])||!Number.isSafeInteger(r.result_revision))return false;
   const delta=r.result_revision-r.revision;
   if(delta!==1&&(delta!==0||body.action==='complete'))return false;
   const item=body.items?.[i];
   return !item||item.task_id===r.task_id&&item.revision===r.revision;
  });
 }
 function pending(scope){
  const name=key(scope);
  if(memory.has(name))return memory.get(name);
  let raw;
  try{raw=sessionStorage.getItem(name);}catch{return null;}
  if(raw===null)return null;
  try{
   const {body,expected}=JSON.parse(raw);
   if(validRequest(body)&&validExpected(body,expected))return {name,raw,body,expected,stored:true};
  }catch{}
  return {name,raw,invalid:true,stored:true};
 }
 function save(scope,body,expected){
  if(pending(scope)||!validRequest(body)||!validExpected(body,expected))return null;
  const name=key(scope),raw=JSON.stringify({body,expected}),record={body,expected,name,raw,stored:false};
  try{
   if(sessionStorage.getItem(name)!==null)return null;
   sessionStorage.setItem(name,raw);record.stored=sessionStorage.getItem(name)===raw;
  }catch{}
  memory.set(name,record);return record;
 }
 function forget(record){
  if(memory.get(record.name)?.raw===record.raw)memory.delete(record.name);
  if(!record.stored)return true;
  try{
   if(sessionStorage.getItem(record.name)===record.raw)sessionStorage.removeItem(record.name);
   return sessionStorage.getItem(record.name)!==record.raw;
  }catch{return false;}
 }
 function matches(receipt,{body,expected}){
  const entries=receipt?.items;
  if(receipt?.request_id!==body.request_id||receipt.action!==body.action||
     receipt.original_id!==(body.original_id??null)||receipt.due_at!==(body.due_at??null)||
     !Array.isArray(entries)||entries.length!==expected.length)return false;
  return entries.every((item,i)=>item?.task_id===expected[i].task_id&&
   item.revision===expected[i].revision&&item.result_revision===expected[i].result_revision);
 }
 const local=seconds=>reminderTime.local(seconds).replace('T',' ')+
  (seconds%60?':'+String(seconds%60).padStart(2,'0'):'')+' · '+reminderTime.zone(seconds);
 const label={reschedule:'改期',complete:'标为完成',undo:'撤销'};
 const btn=(id,text,style='text-button')=>`<button type="button" class="${style}" id="reminder-batch-${id}">${text}</button>`;
 function markup(feedback){
  return `<div id="reminder-batch-view">
   <div id="reminder-batch-edit">
    <section class="reminder-batch-source" aria-label="可选择的提醒">
     <div class="reminder-batch-bar">
      <h3 id="reminder-batch-count" aria-live="polite"></h3>
      ${btn('all','全选')}${btn('clear','清空')}
     </div>
     <div id="reminder-batch-list" role="group" aria-label="待跟进的提醒"></div>
    </section>
    <section id="reminder-batch-options" tabindex="0" aria-label="处理方式">
     <h3>处理方式</h3>
     <div role="group" class="reminder-batch-actions" aria-label="选择处理方式">
      ${btn('reschedule','统一改期','button secondary')}${btn('complete','标为完成','button secondary')}
     </div>
     <div id="reminder-batch-date">
      <label for="reminder-batch-time">新的跟进时间</label>
      <input type="datetime-local" id="reminder-batch-time" required aria-describedby="reminder-batch-zone">
      <div class="reminder-batch-times" role="group" aria-label="快捷时间">
       ${btn('hour','1 小时后')}${btn('tomorrow','明天 9 点')}${btn('week','一周后 9 点')}
      </div>
      <p id="reminder-batch-zone"></p>
     </div>
     <p id="reminder-batch-tip"></p>
    </section>
   </div>
   <section id="reminder-batch-summary" hidden tabindex="0" aria-labelledby="reminder-batch-caption">
    <h3 id="reminder-batch-caption"></h3>
    <p id="reminder-batch-result"></p>
    <ol id="reminder-batch-rows"></ol>
   </section>
   ${feedback}
   <div class="dialog-foot">
    <button type="button" class="text-button" id="reminder-back">返回列表</button>
    ${btn('review','核对更改','button primary')}
    ${btn('submit','确认','button primary')}
    ${btn('undo','撤销本次更改','button secondary')}
    ${btn('forget','放弃核对')}
    ${btn('retry','按原请求重试','button secondary')}
    ${btn('check','核对结果','button primary')}
   </div>
  </div>`;
 }
 function attach(rows,initial,ops){
  const field=id=>ops.field('batch-'+id),view=field('view'),list=field('list'),time=field('time');
  const back=ops.field('back'),close=ops.field('close'),status=ops.setStatus;
  let record=initial,mode='edit',action='reschedule',busy=false,precise,body,reviewed,receipt,missing=false;
  const choices=[];
  const selected=()=>choices.filter(c=>c.input.checked).map(c=>c.row);
  function controls(){
   const editing=mode==='edit',n=selected().length;
   field('edit').hidden=!editing;field('summary').hidden=editing;
   field('result').hidden=mode!=='result';
   field('review').hidden=!editing;field('review').disabled=!n;
   field('submit').hidden=!['review','undo'].includes(mode);
   field('undo').hidden=mode!=='result'||receipt?.action==='undo'||!receipt?.items.some(x=>x.revision!==x.result_revision);
   field('check').hidden=mode!=='pending'||record?.invalid;
   field('retry').hidden=mode!=='pending'||!missing;
   field('forget').hidden=!['pending','forget'].includes(mode);
   field('forget').textContent=mode==='forget'?'确认放弃核对':record?.invalid?'清除损坏记录':'放弃核对';
   back.textContent=({review:'返回调整',undo:'暂不撤销',forget:'保留记录'})[mode]||'返回列表';
   field('all').disabled=n===Math.min(limit,rows.length);
   field('all').textContent=rows.length>limit?'选满 100 项':'全选';
   field('clear').disabled=!n;
   field('count').textContent='已选 '+n+' / '+rows.length;
   for(const id of ['reschedule','complete'])field(id).setAttribute('aria-pressed',String(action===id));
   field('date').hidden=action==='complete';
   field('tip').textContent=action==='complete'?'保留原时间和备注。完成后可在「已完成」中查看或重新安排。':
    '所有选中项使用同一时间。备注保留，已导出的日历不会同步更新。';
   for(const el of [close,...view.querySelectorAll('button,input')]){
    if(!busy&&!el.hasAttribute('data-batch-busy'))continue;
    if(busy&&!el.disabled){el.setAttribute('data-batch-busy','');el.disabled=true;}
    else if(!busy){el.removeAttribute('data-batch-busy');el.disabled=false;}
   }
   view.setAttribute('aria-busy',String(busy));
  }
  function lock(message){busy=true;controls();status(message);}
  function unlock(){busy=false;controls();}
  function focus(el){el.focus({preventScroll:true});el.scrollIntoView({block:'nearest',behavior:'instant'});}
  function caption(){
   let text='本机时间';
   try{text+=' · '+reminderTime.zone(reminderTime.parse(time.value,precise));}catch{}
   field('zone').textContent=text;
  }
  function quick(id){
   precise=reminderTime.quick(id,ops.now()*1000);
   time.value=reminderTime.local(precise);caption();status();
  }
  function summary(title,lines){
   field('caption').textContent=title;
   const target=field('rows');target.replaceChildren();
   for(const {name,detail,note} of lines){
    const li=document.createElement('li'),strong=document.createElement('strong'),p=document.createElement('p');
    strong.textContent=name;p.textContent=detail;li.append(strong,p);
    if(note){const text=document.createElement('div');text.textContent=note;li.append(text);}
    target.append(li);
   }
   field('summary').scrollTop=0;
  }
  function describe(item,index,operation){
   const before=reviewed?.[index],row=before||ops.find(item.task_id);
   const name=row?(row.archived?'已归档 · ':'')+row.title:item.task_id;
   const unchanged=item.result_revision===item.revision;
   let detail=unchanged?'时间相同，保留原设置':label[operation.action];
   if(!unchanged&&operation.action==='reschedule')detail='改至 '+local(operation.due_at);
   if(!unchanged&&operation.action==='undo')detail=before?'恢复至 '+local(before.reminder.due_at):'恢复至上次操作前的设置';
   if(before&&operation.action!=='undo')detail=local(before.reminder.due_at)+' → '+detail;
   return {name,detail,note:before?.reminder.note};
  }
  function adjust(message=''){
   mode='edit';body=null;reviewed=null;
   controls();status('勾选要处理的提醒，每次最多 100 项。',message);
   focus(message?time:field('review'));
  }
  function review(){
   const selection=selected();
   if(!selection.length||selection.length>limit)return;
   let due;
   if(action==='reschedule'){
    try{
     due=reminderTime.parse(time.value,precise);
     if(due<=ops.now())throw Error('改期时间须晚于当前时间。');
    }catch(error){status('',error.message);focus(time);return;}
   }
   lock('正在核对所选提醒…');
   ops.refresh(items=>{
    unlock();
    const current=new Map(items.map(row=>[row.task_id,row]));
    for(const row of selection){
     const latest=current.get(row.task_id);
     if(!latest||latest.title!==row.title||latest.archived!==row.archived||
        ['status','revision','note','due_at'].some(k=>latest.reminder[k]!==row.reminder[k])){
      ops.leave(false,'所选提醒或任务已变化，整批未修改。请重新选择。');return;
     }
    }
    if(due&&due<=ops.now())return adjust('所选时间已过，请重新选择。');
    if(due&&selection.every(row=>row.reminder.due_at===due)){
     status('所选提醒都已是这个时间，无需改期。');focus(time);return;
    }
    reviewed=selection;
    body={request_id:crypto.randomUUID(),action,
     items:selection.map(row=>({task_id:row.task_id,revision:row.reminder.revision})),...(due?{due_at:due}:{})};
    mode='review';
    const changed=selection.filter(row=>row.reminder.due_at!==due).length;
    const verb=action==='complete'?'完成':'改期';
    field('submit').textContent='确认'+verb+' '+changed+' 项';
    summary('核对'+verb+'范围 · 已选 '+selection.length+' 项',body.items.map((item,i)=>
     describe({...item,result_revision:item.revision+Number(selection[i].reminder.due_at!==due)},i,body)));
    controls();status('仅更改提醒，保留备注和任务状态。任一提醒有变化时整批不改。');
    focus(field('summary'));
   },()=>{
    unlock();status('','暂时无法核对，未写入。已保留选择，请重试。');focus(field('review'));
   });
  }
  function showUndo(){
   mode='undo';
   body={request_id:crypto.randomUUID(),action:'undo',original_id:receipt.request_id};
   const entries=receipt.items.map((item,i)=>({item,i})).filter(x=>x.item.result_revision!==x.item.revision);
   summary('撤销本次更改 · '+entries.length+' 项',entries.map(({item,i})=>describe(item,i,body)));
   field('submit').textContent='确认撤销';controls();
   status('恢复原来的跟进时间和状态。已过原定时间的提醒会立即到期。');
   focus(back);
  }
  function result(message=''){
   mode='result';body=null;
   const changed=receipt.items.filter(item=>item.result_revision!==item.revision).length;
   const verb={reschedule:'已改期',complete:'已完成跟进',undo:'已撤销'}[receipt.action];
   summary(verb+' '+changed+' 项',receipt.items.map((item,i)=>describe(item,i,receipt)));
   field('result').textContent='本次处理 '+receipt.items.length+' 项'+(changed===receipt.items.length?'。':
    '，其中 '+(receipt.items.length-changed)+' 项时间未变。');
   controls();status(receipt.action==='undo'?'已恢复原提醒，任务状态未变。':'离开结果页后不能在此撤销。',message);
   focus(field('summary'));
  }
  function uncertain(message='',canRetry=false){
   mode='pending';missing=canRetry;
   const invalid=record.invalid,request=record.body;
   const title=invalid?'无法识别本页记录':'待核对 · '+label[request.action]+' '+record.expected.length+' 项';
   summary(title,(record.expected||[]).map((item,i)=>describe(item,i,request)));
   controls();
   status(invalid?'请先核对列表中的提醒，再清除本页记录。':
    record.stored?'核对只读取处理结果。关闭后可在本标签页继续核对。':'本页记录无法保存，请在刷新或离开前核对。',message);
   focus(field(invalid?'forget':canRetry?'retry':'check'));
  }
  function accept(packet){
   unlock();
   if(!matches(packet?.receipt,record))return uncertain('返回的内容与操作不符，请核对结果。');
   receipt=packet.receipt;
   const cleared=forget(record);record=null;
   result(cleared?'':'本页记录未能清除，请回列表再次核对。');
   ops.refresh(()=>{},()=>{if(mode==='result')status('更改已确认，请回列表刷新数量。');});
  }
  function check(){
   lock('正在读取上次处理结果…');
   ops.check(record.body.request_id,accept,error=>{
    unlock();
    if(error.status===404&&error.code==='reminder_receipt_missing'){
     uncertain('暂未查到本次记录。可以继续核对，或按原请求重试。',true);
    }else uncertain('暂时无法核对，请稍后重新读取。');
   });
  }
  function submit(retry=false){
   if(!retry){
    if(body.action==='reschedule'&&body.due_at<=ops.now())return adjust('所选时间已过，请重新选择。');
    const expected=body.action==='undo'?receipt.items.map(({task_id,revision,result_revision})=>({
     task_id,revision:result_revision,result_revision:result_revision+(result_revision-revision)
    })):body.items.map((item,i)=>({...item,
     result_revision:item.revision+Number(reviewed[i].reminder.due_at!==body.due_at)}));
    record=save(ops.scope,body,expected);
    if(!record)return ops.leave(false,'请先核对上次批量处理。');
   }
   lock('正在保存提醒…');
   ops.send(record.body,accept,error=>{
    unlock();
    if([400,409,413,422].includes(error.status)){
     forget(record);record=null;
     if(error.status===400&&!retry&&body.action==='reschedule')return adjust('时间无法使用，请重新选择。');
     return ops.leave(false,'所选提醒已变化或不可用，本次整批未修改。请核对后重选。');
    }
    uncertain('尚未确认保存结果，请先核对。');
   });
  }
  function leave(exit){
   if(busy)return;
   if(!exit&&mode==='review')return adjust();
   if(!exit&&mode==='undo')return result();
   if(!exit&&mode==='forget')return uncertain();
   ops.leave(exit);
  }
  function discard(){
   if(mode==='forget'){
    if(forget(record))return ops.leave(false,'已移除本页核对记录。请以列表中的最新状态为准。');
    return uncertain('无法清除本页记录，请稍后重试。');
   }
   mode='forget';
   summary('放弃核对这次操作？',[]);
   controls();status('清除记录后仍可能收到已发出的更改。此操作不会撤销已保存的提醒。');focus(back);
  }
  function selectAll(all){
   let available=limit-selected().length;
   for(const {input} of choices){
    if(!all)input.checked=false;
    else if(!input.checked&&available>0){input.checked=true;available--;}
   }
   controls();status(all&&rows.length>limit?'保留已选项，从列表开头补至 100 项。请核对范围。':'');
  }
  time.addEventListener('input',()=>{precise=null;caption();status();});
  list.addEventListener('focusin',event=>{
   for(const {input} of choices)input.tabIndex=input===event.target?0:-1;
  });
  list.addEventListener('change',e=>{
   if(selected().length>limit){
    e.target.checked=false;status('','一次最多勾选 100 项。');
   }else status();
   controls();
  });
  list.addEventListener('keydown',event=>{
   if(event.isComposing||state.composing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
   const index=choices.findIndex(c=>c.input===event.target);
   if(index<0)return;
   const next={ArrowUp:index-1,ArrowDown:index+1,Home:0,End:choices.length-1}[event.key];
   if(choices[next]){event.preventDefault();focus(choices[next].input);}
  });
  view.addEventListener('click',event=>{
   const button=event.target.closest('button');
   if(!ops.current()||busy||!button||button.disabled||button.hidden)return;
   switch(button.id){
    case 'reminder-batch-all':selectAll(true);break;
    case 'reminder-batch-clear':selectAll(false);break;
    case 'reminder-batch-complete':
    case 'reminder-batch-reschedule':
     action=button.id.slice('reminder-batch-'.length);status();controls();break;
    case 'reminder-batch-tomorrow':
    case 'reminder-batch-hour':
    case 'reminder-batch-week':quick(button.id.slice('reminder-batch-'.length));break;
    case 'reminder-batch-review':review();break;
    case 'reminder-batch-submit':submit();break;
    case 'reminder-batch-undo':showUndo();break;
    case 'reminder-batch-check':check();break;
    case 'reminder-batch-retry':submit(true);break;
    case 'reminder-batch-forget':discard();break;
   }
  });
  if(record){
   uncertain();
  }else{
   for(const row of rows){
    const item=document.createElement('label'),input=document.createElement('input');
    input.type='checkbox';input.dataset.batchReminder=row.task_id;input.tabIndex=choices.length?-1:0;
    const title=document.createElement('strong'),date=document.createElement('span');
    title.textContent=row.title;
    date.className='reminder-meta';
    date.textContent=reminderTime.local(row.reminder.due_at).replace('T',' ')+(row.archived?' · 已归档':'');
    const info=document.createElement('span');
    info.append(date,title);
    if(row.reminder.note){
     const note=document.createElement('span');note.className='reminder-excerpt';
     note.textContent=row.reminder.note;info.append(note);
    }
    item.append(input,info);list.append(item);
    choices.push({input,row});
   }
   quick('tomorrow');controls();status('仅列出筛选范围内待跟进的提醒。每次最多选择 100 项。');
   focus(choices[0].input);
  }
  return {leave,unsaved:()=>busy};
 }
 return {markup,attach,pending,unsaved:()=>[...memory.values()].some(record=>!record.stored)};
})();
