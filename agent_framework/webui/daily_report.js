'use strict';

const dailyReport=(()=>{
 const model=dailyProgressModel;
 const field=id=>document.getElementById('daily-report-'+id);
 const dialog=field('dialog'),preview=field('preview'),notice=field('notice'),status=field('status');
 const grid=field('table'),pageSize=12;
 const breakdown=document.createElement('div');
 breakdown.className='daily-report-breakdown';
 field('summary').append(breakdown);
 let session=null;
 function current(s){
  return s&&s===session&&dialog.open&&operationSettingsContextCurrent(s)&&state.routeHash===location.hash;
 }
 function message(text){
  notice.hidden=!text;notice.textContent=text;
 }
 function controls(s){
  const ready=!!s.file,reading=!!s.request;
  dialog.setAttribute('aria-busy',String(reading));
  field('refresh').setAttribute('aria-disabled',String(reading));
  field('refresh').textContent=reading?'读取中…':s.dirty?'生成报告':'刷新报告';
  field('copy').disabled=!ready;field('download').disabled=!ready;
  field('copy').setAttribute('aria-disabled',String(!!s.copy));
  field('detail').disabled=!ready||!(s.summary.total.tasks||s.summary.total.items);
  field('summary').hidden=!ready;
  field('view').hidden=!s.file?.rows;
  preview.hidden=!ready||!!s.file.rows&&!s.raw;
 }
 function resetGrid(s){
  s.page=0;s.raw=false;
  grid.replaceChildren();grid.hidden=true;
  field('view').textContent='查看原文';
  field('pager').hidden=true;field('page').textContent='';field('dedup').hidden=false;
 }
 function showGrid(s){
  const {rows,detail}=s.file;
  const pages=Math.ceil((rows.length-1)/pageSize),start=1+s.page*pageSize;
  const range=rows.slice(start,start+pageSize);
  field('prev').disabled=s.page===0;field('next').disabled=s.page+1>=pages;
  field('pager').hidden=pages===1;field('dedup').hidden=pages>1;
  field('page').textContent=(s.page+1)+' / '+pages;
  const head=rows[0].map(label=>'<th scope="col">'+esc(label)+'</th>').join('');
  const body=range.map(([key,...values])=>'<tr'+(key==='合计（任务去重）'?' class="report-total"':'')+'>'+
   '<th scope="row">'+esc(key)+'</th>'+values.map(value=>'<td>'+esc(value)+'</td>').join('')+'</tr>').join('');
  grid.innerHTML='<table aria-label="'+(detail?'任务明细':'逐日统计')+'" class="'+(detail?'report-detail':'report-days')+
   '"><thead><tr>'+head+'</tr></thead><tbody>'+body+'</tbody></table>';
  grid.hidden=false;grid.scrollTop=0;
 }
 function showContent(s,raw){
  s.raw=raw;
  field('view').textContent=raw?'表格预览':'查看原文';
  controls(s);
  if(!s.file.rows||raw){
   grid.hidden=true;field('pager').hidden=true;field('dedup').hidden=false;
  }else showGrid(s);
 }
 function reportStatus(file){
  if(!file.rows)return '读取于 '+file.readTime;
  return '复制和下载包含全部 '+(file.rows.length-1)+' 行。';
 }
 function step(s,delta){
  if(!current(s)||grid.hidden||field(delta<0?'prev':'next').disabled)return;
  s.page+=delta;showGrid(s);grid.focus({preventScroll:true});
 }
 function clear(s){
  s.request?.abort();
  s.request=null;s.data=null;s.summary=null;s.file=null;s.copy=null;
  resetGrid(s);
  field('detail').checked=false;
  for(const key of ['plans','items','tasks'])field(key).textContent='';
  preview.value='';status.textContent='';breakdown.replaceChildren();
  field('hint').textContent='默认仅统计数量。附上内容会包含目标、名称、智能体和受阻原因。';
  controls(s);
 }
 function close(restore=true){
  const s=session;
  if(!s)return;
  session=null;
  if(dialog.open)dialog.close();
  clear(s);message('');
  field('start').value='';field('end').value='';
  field('pending').checked=false;field('format').value='text';field('range').value='week';
  if(restore&&operationSettingsContextCurrent(s)){
   const trigger=document.getElementById(s.opener);
   if(trigger?.checkVisibility()&&(!$('dialog[open]')||trigger.closest('dialog[open]')))trigger.focus({preventScroll:true});
  }
 }
 function sync(){
  if(session&&!current(session))close(false);
 }
 function renderReport(s){
  if(!current(s)||!s.data)return;
  const includePending=field('pending').checked,format=field('format').value;
  if(!s.summary||s.includePending!==includePending){
   s.summary=model.summarize(s.data,includePending);s.includePending=includePending;
  }
  const {days,total}=s.summary;
  if(!total.tasks&&!total.items)field('detail').checked=false;
  const detail=field('detail').checked;
  s.copy=null;s.downloadResult='';status.textContent='';resetGrid(s);
  s.file=dailyReportFile.build(s.data,s.summary,{includePending,detail,format},labels);
  field('plans').textContent=days.length;
  field('items').textContent=total.items;
  field('tasks').textContent=total.tasks;
  const groups=[['待处理',total.action,'amber'],['进行中',total.active,'blue'],['已完成',total.success,'green'],['未成功',total.ended,'neutral']];
  breakdown.innerHTML=total.tasks?statusTrack(groups,total.tasks)+groups.map(([label,count,tone])=>
   `<span class="${tone}">${label} ${count}</span>`).join(''):'';
  preview.value=s.file.text;
  preview.setSelectionRange(0,0);preview.scrollTop=0;preview.scrollLeft=0;
  if(!total.tasks&&!total.items){
   field('hint').textContent=s.data.tasks.length?
    '所选计划只有空间待办。勾选「含其他待办」可统计 '+s.data.tasks.length+' 个任务。':
    '所选计划没有任务条目或空间待办。';
  }else{
   field('hint').textContent=detail?
    '已含目标、名称、智能体和未关联原因，分享前请核对内容。':
    '仅统计数量。附任务内容后会列出目标、名称、智能体和未关联原因。';
  }
  field('download').textContent=format==='csv'?'下载 CSV':'下载文本';
  message('');
  status.textContent=reportStatus(s.file);
  showContent(s,false);
 }
 function dateProblem(){
  const start=field('start').value,end=field('end').value;
  const reason=model.rangeError(start,end);
  for(const id of ['start','end'])field(id).setAttribute('aria-invalid',String(!!reason&&(!field(id).value||!!(start&&end))));
  return reason;
 }
 function editDates(){
  const s=session;
  if(!current(s))return;
  field('range').value='custom';
  s.dirty=true;clear(s);
  message(dateProblem()||'日期已修改。点击「生成报告」读取这段时间的计划。');
 }
 async function read(s){
  if(!current(s)||s.request)return;
  clear(s);
  const problem=dateProblem();
  if(problem){message(problem);return;}
  const start=field('start').value,end=field('end').value;
  const request=new AbortController();
  s.request=request;s.dirty=false;
  controls(s);message('正在读取计划和任务进展…');
  const active=()=>current(s)&&s.request===request;
  try{
   const data=await api('/api/daily-plan-report?'+new URLSearchParams({start,end}),undefined,30000,true,
    {workspace:s.workspace,requireSession:true,signal:request.signal});
   if(!active())return;
   if(!model.validReport(data,start,end,labels))throw new SyntaxError();
   if(!data.plans.length){message('这段时间没有已生成的计划。请调整起止日期后重试。');return;}
   s.data=data;renderReport(s);
  }catch(error){
   if(!active())return;
   clear(s);
   message([401,403,404].includes(error.status)?'无法读取所选计划或相关任务。请核对账号和工作空间后重试。':
    error.name==='SyntaxError'?'报告数据不完整或与所选日期不符，请重新读取。':
    '暂时无法生成报告。请检查本地服务后重试。');
  }finally{
   if(active()){s.request=null;controls(s);}
  }
 }
 function preset(s,mode){
  if(mode==='custom'){field('start').focus();return;}
  const dates=model.dates(s.anchor,{day:1,week:7,month:30}[mode]);
  field('start').value=dates.start;field('end').value=dates.end;
  field('range').value=mode;
  clear(s);read(s);
 }
 function open(button){
  const fromProgress=button.id==='daily-progress-report',parent=fromProgress?dailyProgressSession:null;
  if(session||state.view!=='daily'||state.routeHash!==location.hash||!state.dailyOperations||
     (fromProgress?(!parent||!currentProgress(parent)||parent.stale):$('dialog[open]')))return;
  const data=state.dailyOperations;
  const anchor=parent?.plan.day||data.plans.find(p=>p.id===state.selected)?.day||data.today;
  const s={...operationSettingsContext(),opener:button.id,anchor};
  session=s;
  field('range').options[0].textContent=anchor===data.today?'今天':'所选日';
  field('range').value=fromProgress?'day':'week';
  field('format').value='text';field('pending').checked=false;
  dialog.showModal();field('range').focus();
  preset(s,field('range').value);
 }
 function canExport(s){
  return current(s)&&s.file&&!s.request&&s.data.start===field('start').value&&s.data.end===field('end').value;
 }
 async function copy(s){
  if(!canExport(s)||s.copy)return;
  const attempt={file:s.file,superseded:false};
  s.copy=attempt;s.downloadResult='';controls(s);status.textContent='正在复制…';
  const active=()=>current(s)&&s.copy===attempt&&s.file===attempt.file;
  try{
   await navigator.clipboard.writeText(attempt.file.text);
   if(active()&&!attempt.superseded)status.textContent='报告已复制。';
  }catch{
   if(!active()||attempt.superseded)return;
   if(document.activeElement===field('copy')||document.activeElement===document.body){
    if(s.file.rows)showContent(s,true);
    preview.focus({preventScroll:true});preview.select();
    status.textContent='已选中全文，请手动复制。';
   }else status.textContent='无法访问剪贴板，请在预览中手动复制。';
  }finally{
   if(active()){s.copy=null;controls(s);}
  }
 }
 function download(s){
  if(!canExport(s))return;
  if(s.copy)s.copy.superseded=true;
  const file=s.file,link=document.createElement('a');
  let url;
  try{
   const blob=new Blob([dailyReportFile.content(file)],{type:file.type+';charset=utf-8'});
   url=URL.createObjectURL(blob);
   link.href=url;link.download=file.name;
   dialog.append(link);link.click();
   s.downloadResult='已请求下载，请查看浏览器下载记录。';
  }catch{
   s.downloadResult='无法下载，请重试或复制报告。';
  }finally{
   if(current(s)&&s.file===file)status.textContent=s.downloadResult;
   link.remove();if(url)setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
 }
 document.addEventListener('click',event=>{
  const button=event.target.closest('#daily-report-open,#daily-progress-report');
  if(button)open(button);
 });
 field('range').addEventListener('change',()=>{if(current(session))preset(session,field('range').value);});
 for(const id of ['start','end']){
  field(id).addEventListener('input',editDates);
  field(id).addEventListener('keydown',event=>{
   if(!event.isComposing&&event.key==='Enter'){event.preventDefault();read(session);}
  });
 }
 for(const key of ['detail','pending','format'])field(key).addEventListener('change',()=>renderReport(session));
 field('refresh').addEventListener('click',()=>read(session));
 field('view').addEventListener('click',()=>{
  if(!current(session)||!session.file?.rows)return;
  if(session.copy)session.copy.superseded=true;
  showContent(session,!session.raw);
  status.textContent=session.downloadResult||reportStatus(session.file);
 });
 field('prev').addEventListener('click',()=>step(session,-1));
 field('next').addEventListener('click',()=>step(session,1));
 grid.addEventListener('keydown',event=>{
  if(event.ctrlKey||event.altKey||event.metaKey||event.shiftKey||event.isComposing)return;
  if(event.key==='PageUp'||event.key==='PageDown'){
   event.preventDefault();step(session,event.key==='PageUp'?-1:1);
  }else if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
   event.preventDefault();grid.scrollLeft+=(event.key==='ArrowLeft'?-1:1)*Math.floor(grid.clientWidth*.5);
  }
 });
 field('copy').addEventListener('click',()=>copy(session));
 field('download').addEventListener('click',()=>download(session));
 field('close').addEventListener('click',()=>close());
 dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
 dialog.addEventListener('close',()=>{if(!dialog.open)close();});
 return {close,sync};
})();
