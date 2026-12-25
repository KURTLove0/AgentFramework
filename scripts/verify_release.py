"""Verify a wheel or bundle in a fresh, offline-installed environment."""
import argparse
from datetime import date,datetime,timedelta,timezone
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path,PurePosixPath
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import unquote,urljoin,urlsplit
from urllib.request import Request,urlopen
from uuid import uuid4
import zipfile

ROOT=Path(__file__).resolve().parents[1]
MAX_BYTES=32*1024*1024
MAX_MEMBERS=2048


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def safe_name(name):
    if (not isinstance(name,str) or not name or name.startswith('/') or '\\' in name
            or ':' in name or any(part in ('','.','..') for part in name.split('/'))):
        raise ValueError('unsafe artifact member: '+str(name))
    return PurePosixPath(name)


def wheel_manifest(wheel):
    with zipfile.ZipFile(wheel) as archive:
        entries=archive.infolist()
        if len(entries)>MAX_MEMBERS or sum(item.file_size for item in entries)>MAX_BYTES:
            raise ValueError('wheel exceeds verification budget')
        if len({item.filename for item in entries})!=len(entries):raise ValueError('duplicate wheel member')
        result={};version=None
        for item in entries:
            safe_name(item.filename.rstrip('/'))
            if stat.S_ISLNK(item.external_attr>>16):raise ValueError('wheel contains a symlink')
            if not item.filename.startswith(('agent_framework/','bounded_agent_mvp-')):
                raise ValueError('unexpected wheel package')
            if item.filename.endswith('/'):continue
            if item.filename.startswith('agent_framework/'):
                result[item.filename]=hashlib.sha256(archive.read(item)).hexdigest()
            elif item.filename.endswith('.dist-info/METADATA'):
                versions=re.findall(r'^Version: (.+)$',archive.read(item).decode(),re.M)
                if len(versions)!=1 or version is not None:raise ValueError('ambiguous wheel version')
                version=versions[0]
        if not version or not result:raise ValueError('wheel metadata missing')
        return version,result


def extract_bundle(artifact,destination):
    destination.mkdir()
    names=set();roots=set();total=0
    with tarfile.open(artifact,'r:gz') as archive:
        for item in archive:
            name=item.name.rstrip('/');relative=safe_name(name)
            if name in names:raise ValueError('duplicate bundle member')
            names.add(name);roots.add(relative.parts[0]);total+=item.size
            if len(names)>MAX_MEMBERS or total>MAX_BYTES:raise ValueError('bundle exceeds verification budget')
            if not(item.isdir() or item.isfile()):raise ValueError('bundle contains a link or special file')
            target=destination.joinpath(*relative.parts)
            if item.isdir():target.mkdir(parents=True,exist_ok=True)
            else:
                target.parent.mkdir(parents=True,exist_ok=True)
                stream=archive.extractfile(item)
                if stream is None:raise ValueError('bundle member unreadable')
                with stream,target.open('xb') as output:shutil.copyfileobj(stream,output)
    if len(roots)!=1:raise ValueError('bundle must have one root')
    return destination/next(iter(roots))


def verify_bundle(bundle):
    expected={}
    for line in (bundle/'SHA256SUMS').read_text().splitlines():
        match=re.fullmatch(r'([0-9a-f]{64})  (.+)',line)
        if not match:raise ValueError('invalid bundle checksum line')
        name=match[2];safe_name(name)
        if name in expected:raise ValueError('duplicate bundle checksum')
        expected[name]=match[1]
    actual={str(path.relative_to(bundle)):sha256(path) for path in bundle.rglob('*') if path.is_file() and path!=bundle/'SHA256SUMS'}
    if actual!=expected:raise ValueError('bundle checksum or inventory mismatch')
    manifest=json.loads((bundle/'release.json').read_text())
    name=manifest.get('wheel');safe_name(name)
    if len(PurePosixPath(name).parts)!=1:raise ValueError('wheel must be inside bundle root')
    wheel=bundle/name
    version,source=wheel_manifest(wheel)
    if (manifest.get('version')!=version or manifest.get('contains_runtime_data') is not False
            or manifest.get('wheel_sha256')!=sha256(wheel) or manifest.get('source_sha256')!=source):
        raise ValueError('bundle source manifest mismatch')
    if bundle.name!='agent-framework-'+version:raise ValueError('bundle version directory mismatch')
    return wheel,version,source


class UIResources(HTMLParser):
    def __init__(self):
        super().__init__();self.paths=[]
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if tag=='script' and attrs.get('src'):self.paths.append(attrs['src'])
        if tag=='link' and ('stylesheet' in attrs.get('rel','').split() or attrs.get('as')=='font'):
            if attrs.get('href'):self.paths.append(attrs['href'])


def verify_resources(base,source):
    # Bound the graph by the actual wheel inventory. Each local member can
    # be fetched once, even when a page references several encoded aliases.
    prefix='agent_framework/webui/'
    resources={key[len(prefix):]:digest for key,digest in source.items() if key.startswith(prefix)}
    if len(resources)>MAX_MEMBERS:raise ValueError('UI resource graph exceeds budget')
    pending=['/'];seen={};remaining=MAX_BYTES
    while pending:
        path=pending.pop()
        filename='index.html' if path=='/' else unquote(urlsplit(path).path).lstrip('/')
        safe_name(filename)
        expected=resources.get(filename)
        if not expected:raise ValueError('UI resource missing from wheel: '+path)
        if filename in seen:
            if seen[filename]!=path:raise ValueError('ambiguous UI resource path: '+path)
            continue
        seen[filename]=path
        with urlopen(base+path,timeout=5) as response:body=response.read(remaining+1)
        remaining-=len(body)
        if remaining<0:raise ValueError('UI resource bytes exceed budget')
        if hashlib.sha256(body).hexdigest()!=expected:raise ValueError('installed UI bytes differ: '+path)
        refs=[]
        if path=='/':
            parser=UIResources();parser.feed(body.decode());refs=parser.paths
        elif filename.endswith('.css'):
            refs=re.findall(r'url\(\s*["\']?([^"\')\s]+)',body.decode())
        for ref in refs:
            if ref.startswith(('data:','#')):continue
            target=urlsplit(urljoin(base+path,ref))
            if target.scheme!='http' or target.netloc!=urlsplit(base).netloc:raise ValueError('unexpected external UI resource')
            pending.append(target.path)
    return len(seen)


def stop_server(process,timeout=8):
    """Reap the owned server even when graceful shutdown times out."""
    if process.poll() is not None:return False
    process.send_signal(signal.SIGINT)
    try:process.wait(timeout)
    except subprocess.TimeoutExpired:
        process.kill();process.wait();return False
    return True


def wait_for_session(process,base,log_path,version):
    deadline=time.monotonic()+15
    while True:
        if process.poll() is not None:raise RuntimeError('installed server exited:\n'+log_path.read_text())
        try:
            with urlopen(base+'/api/session',timeout=.5) as response:session=json.load(response)
            break
        except OSError:
            if time.monotonic()>deadline:raise RuntimeError('installed startup timed out:\n'+log_path.read_text())
            time.sleep(.05)
    if (session['version']!=version or session['tenant']!='delivery-tenant' or session['principal']!='delivery-user'):
        raise ValueError('installed session scope differs')
    return session


def check_reply_collection(api,identities,sources=False):
    """Compare a multi-task preview with independent single-task exports, in caller order."""
    library=api('/api/reply-library')
    if library['next_cursor'] or [row['task_id'] for row in library['items']]!=identities[::-1]:
        raise ValueError('installed marks or their browse order differ')
    selected=[]
    parts=[]
    for index,row in enumerate(reversed(library['items']),1):
        if row['number']!=1 or row['task_id']!=row['run_id'] or row['revision']!=1:
            raise ValueError('installed selection identity differs')
        turn={key:row[key] for key in ('run_id','number','checkpoint_version')}
        request={'items':[turn],'sources':sources}
        single=api('/api/tasks/'+row['task_id']+'/reply-excerpt',request)
        if not single['markdown'].strip():raise ValueError('installed individual reply is empty')
        selected.append({**turn,'task_id':row['task_id'],'revision':row['revision']})
        parts.append(f"## 回复 {index}\n\n"+single['markdown'])
    data={'items':selected,'sources':sources}
    expected={**data,'markdown':'\n\n'.join(parts)}
    if sources and '### 来源' not in expected['markdown']:
        raise ValueError('installed selection has no source sample')
    if api('/api/reply-library/excerpt',data)!=expected or api('/api/reply-library')!=library:
        raise ValueError('installed combined preview or marks differ')
    return data,expected


def check_reading_export(api,selection):
    """Compare both reading projections and independently rebuild the approved Markdown."""
    items=selection['items']
    results=[]
    for include in (False, True):
        request={'items':items,'sources':include,'format':'reading'}
        combined=api('/api/reply-library/excerpt',request)
        expected=[]
        for index,item in enumerate(items,1):
            turn={key:item[key] for key in ('number','run_id','checkpoint_version')}
            path='/api/tasks/'+item['task_id']+'/reply-excerpt'
            payload={'items':[turn],'sources':include}
            reading=api(path,{**payload,'format':'reading'})
            section,=reading['sections']
            if (reading!={**payload,'format':'reading','task_id':item['task_id'],'sections':[section]}
                    or set(section)!={'heading','body','sources','limitations'}
                    or section['heading']!=f"第 {turn['number']} 轮回复" or not section['body'].strip()):
                raise ValueError('individual reading metadata or heading differs')
            parts=[section['body']]
            if section['sources']:
                if not include:raise ValueError('sources present without opt-in')
                parts.append('### 来源')
                for source in section['sources']:
                    if set(source)!={'label','ref','text'}:raise ValueError('unexpected source fields')
                    parts.append(f"{source['label']} [{source['ref']}]\n\n{source['text']}")
            if section['limitations']:parts.extend(['### 限制与说明',*section['limitations']])
            if '\n\n'.join(parts)!=api(path,payload)['markdown']:
                raise ValueError('reading projection differs from selected reply')
            expected.append({**section,'heading':f'回复 {index}'})
        if combined!={**request,'sections':expected}:raise ValueError('combined reading projection differs')
        results.append(combined)
    if selection['sources'] and not any(row['sources'] for row in results[1]['sections']):
        raise ValueError('reading fixture missing opted-in sources')
    return results


def save_reply_list(api,selected,prior=None):
    """Test ordered references independently of the Markdown and its opt-in."""
    path='/api/reply-lists'
    payload={'id':'rl-a91a71bd-678e-4ec4-a38e-db974f2e02ea','revision':prior['revision'] if prior else 0,
             'title':'交接清单 · 更新' if prior else '交接清单','items':selected}
    item=api(path,payload)['item']
    if item!={'id':payload['id'],'revision':payload['revision']+1,'title':payload['title'],
              'updated_at':item['updated_at'],'count':len(selected)} or api(path,payload)!={'item':item}:
        raise ValueError('installed list receipt or replay differs')
    rows={row['run_id']:row for row in api('/api/reply-library')['items']}
    expected={**item,'items':[rows[r['run_id']] for r in selected]}
    check_saved_list(api,expected)
    return expected


def check_task_queue(api,expected):
    task,payload,saved=expected
    path='/api/tasks/'+task
    current=api(path+'/queue')
    receipt={'request_id':payload['request_id'],'revision':payload['revision']+1,'paused':True}
    if (current!=saved or api(path+'/queue/'+payload['request_id'])!={**saved,'receipt':receipt}
            or api(path+'/queue',payload)!={**saved,'receipt':receipt}):
        raise ValueError('paused queue or receipt changed during recovery or replay')
    conv=api(path)['conversation']
    turn=conv['turns'][-1]
    if (conv['status']!='QUEUE_PAUSED' or not conv['queue_paused'] or conv['active'] or conv['queued_count']!=1
            or conv['revision']!=saved['revision'] or turn['status']!='QUEUED' or turn['checkpoint_version'] is not None
            or saved['queued']!=[{k:turn[k] for k in ('number','run_id','content','edit_revision')}]):
        raise ValueError('held message dispatched or conversation queue differs')


def pause_task_queue(api,task):
    path='/api/tasks/'+task
    before=api(path+'/queue')
    if before['paused'] or before['queued'] or before['receipt'] is not None:
        raise ValueError('expected a fresh queue with automatic dispatch')
    payload={'paused':True,'revision':before['revision'],'request_id':str(uuid4())}
    hold=api(path+'/queue',payload)
    content='重启后仍须人工恢复的追问\n核对消息正文与顺序。'
    api(path+'/messages',{'content':content,'request_id':str(uuid4()),'revision':hold['revision']})
    saved=api(path+'/queue')
    if (not saved['paused'] or saved['task_id']!=task or saved['revision']!=before['revision']+2
            or not saved['updated_at'] or saved['updated_at']!=hold['updated_at'] or saved['receipt'] is not None
            or len(saved['queued'])!=1 or saved['queued'][0]['content']!=content):
        raise ValueError('unexpected message or revision after pause')
    expected=task,payload,saved
    check_task_queue(api,expected)
    return expected


def check_queue_step(api,expected):
    task,body,accepted,turns=expected
    path='/api/tasks/'+task
    before=api(path)['conversation']
    lookup=api(path+'/queue/next/'+body['request_id'])
    replay=api(path+'/queue/next',body)
    after=api(path)['conversation']
    if (lookup!=accepted or replay!=accepted or api(path+'/queue')!={**accepted,'receipt':None}):
        raise ValueError('step receipt or remaining queue differs after replay')
    for conv in (before,after):
        if (conv['turns']!=turns or conv['revision']!=accepted['revision'] or conv['active']
                or conv['queued_count']!=1 or not conv['queue_paused'] or conv['status']!='QUEUE_PAUSED'):
            raise ValueError('step replay changed the paused conversation')


def take_queue_step(api,paused):
    """Use a previously held turn, with a later turn that must remain held."""
    check_task_queue(api,paused)
    task,_,saved=paused
    path='/api/tasks/'+task
    head=saved['queued'][0]
    revised='仅执行这一条已核对的消息。'
    api(path+'/messages/'+str(head['number'])+'/edit',
        {'content':revised,'request_id':str(uuid4()),'revision':head['edit_revision']})
    api(path+'/messages',{'content':'等待下一次手动处理','revision':saved['revision']+1,'request_id':str(uuid4())})
    current=api(path+'/queue')
    if (not current['paused'] or len(current['queued'])!=2 or current['queued'][0]!={**head,
            'content':revised,'edit_revision':head['edit_revision']+1}):
        raise ValueError('expected edited queue head and one later message')
    body={k:current['queued'][0][k] for k in ('number','run_id','edit_revision')}
    body.update(request_id=str(uuid4()),revision=current['revision'])
    if api(path+'/queue/next/'+body['request_id'])!=current:
        raise ValueError('unexpected step receipt before submission')
    receipt={**body,'revision':body['revision']+1}
    accepted=api(path+'/queue/next',body)
    if accepted!={**current,'queued':current['queued'][1:],'revision':receipt['revision'],'receipt':receipt}:
        raise ValueError('single message receipt did not match the selected head')
    deadline=time.monotonic()+20
    while True:
        conv=api(path)['conversation']
        if not conv['active'] and conv['status']=='QUEUE_PAUSED':break
        if time.monotonic()>deadline:raise ValueError('approved follow-up did not settle')
        time.sleep(.05)
    turns=conv['turns']
    if (len(turns)!=3 or turns[1]['run_id']!=head['run_id'] or turns[1]['content']!=revised
            or turns[1]['status']!='SUCCEEDED' or not turns[1]['reply']
            or turns[2]['status']!='QUEUED' or turns[2]['checkpoint_version'] is not None):
        raise ValueError('step did not process exactly the reviewed message')
    result=task,body,accepted,turns
    check_queue_step(api,result)
    return result


def check_task_shelf(api,expected):
    path='/api/task-shelf'
    current={'items':[entry['item'] for entry in expected],'active':api('/api/task-draft'),'receipt':None}
    if api(path)!=current:
        raise ValueError('task shelf contents, order or active draft differ')
    for entry in expected:
        receipt={**current,'receipt':entry['receipt']}
        if api(path+'/'+entry['item']['id'])!=receipt or api(path,entry['payload'])!=receipt:
            raise ValueError('task shelf receipt differs or replay changed current settings')


def save_task_shelf(api,prior):
    check_task_shelf(api,prior)
    identity=str(uuid4())
    draft={'goal':'检查升级后的材料。\n保留空格 📦  ' if prior else '稍后再核对收货单。  ','step':0}
    payload={'action':'stash','request_id':identity,'draft':draft,'revision':None}
    active=api('/api/task-draft')
    result=api('/api/task-shelf',payload)
    item={'id':identity,'draft':draft,'updated_at':result['items'][0]['updated_at']}
    receipt={'action':'stash','request_id':identity,'id':identity,'revision':active['revision'],
             'displaced_id':None,'cleared':False}
    if not item['updated_at'] or result['active']!=active or result['receipt']!=receipt:
        raise ValueError('stashing independent settings modified the active draft')
    expected=[{'item':item,'receipt':receipt,'payload':payload},*prior]
    check_task_shelf(api,expected)
    return expected


def check_reminder(api,expected):
    rows=api('/api/task-reminders')
    if rows['items']!=([expected] if expected else []) or type(rows['now']) is not int:
        raise ValueError('personal reminder catalog differs')
    if expected and api('/api/tasks/'+expected['task_id']+'/reminder')!=expected:
        raise ValueError('task reminder revision, title or content differs')
    if expected:
        targets=api('/api/task-reminders/targets?search='+expected['task_id'])
        target={'run_id':expected['task_id'],'title':expected['title'],'archive':{'archived':expected['archived']}}
        if target not in targets['runs']:
            raise ValueError('saved reminder task missing from picker or title differs')
    due=bool(expected and expected['reminder']['due_at']<=rows['now'] and expected['reminder']['status']=='scheduled')
    if api('/api/attention')['due_reminder_count']!=int(due):
        raise ValueError('workbench reminder count differs')


def save_reminder(api,task,prior=None):
    path='/api/tasks/'+task+'/reminder'
    before=api(path)
    if before!=prior and (prior or before['reminder']!={'revision':0,'status':'none','note':'','due_at':None,'updated_at':None}):
        raise ValueError('initial reminder differs')
    payload={'revision':before['reminder']['revision'],'status':'scheduled',
             'note':'核对已归档的附件。\n保留末尾空格 📦  ' if prior else '下次核对收货单。','due_at':1700000000 if prior else 4050000000}
    result=api(path,payload)
    saved={**payload,'revision':payload['revision']+1,'updated_at':result['reminder']['updated_at']}
    if (not saved['updated_at'] or before['task_id']!=task or result!={**before,'reminder':saved}
            or api(path,payload)!=result):
        raise ValueError('reminder save or replay differs')
    check_reminder(api,result)
    return result


def change_reminder_batch(api,prior,*,original=None):
    """Perform a real reschedule, or restore the prior instant through its receipt."""
    before=prior['reminder']
    chosen={'task_id':prior['task_id'],'revision':before['revision']}
    payload={'request_id':str(uuid4())}
    if original:
        payload.update(action='undo',original_id=original['request']['request_id'])
        due=original['previous_due']
    else:
        due=4050000061 if before['due_at']!=4050000061 else 4050000123
        payload.update(action='reschedule',due_at=due,items=[chosen])
    expected={'receipt':{'original_id':None,'due_at':None,**payload,
                         'items':[{**chosen,'result_revision':before['revision']+1}]}}
    if api('/api/task-reminders/batch',payload)!=expected:
        raise ValueError('installed batch reminder receipt changed')
    current=api('/api/tasks/'+prior['task_id']+'/reminder')
    if current!={**prior,'reminder':{**before,'due_at':due,'revision':before['revision']+1,
                                      'updated_at':current['reminder']['updated_at']}}:
        raise ValueError('installed batch reminder changed the wrong fields')
    check_reminder(api,current)
    return current,{'request':payload,'response':expected,'previous_due':before['due_at']}


def check_reminder_receipts(api,current,records):
    """Read receipts before replay so a missing receipt cannot be recreated unnoticed."""
    path='/api/task-reminders/batch'
    check_reminder(api,current)
    for record in records:
        data=record['request']
        if api(path+'/'+data['request_id'])!=record['response'] or api(path,data)!=record['response']:
            raise ValueError('installed batch reminder could not be replayed')
        check_reminder(api,current)


def check_saved_list(api,expected):
    path='/api/reply-lists'
    catalog={'items':[]} if not expected else {'items':[{k:v for k,v in expected.items() if k!='items'}]}
    if api(path)!=catalog or expected and api(path+'/'+expected['id'])!={'item':expected}:
        raise ValueError('saved reply list, ordering or current previews differ')


def check_list_history(api,current,prior):
    """An update retains the complete old order once, including on replay."""
    route='/api/reply-lists/'+current['id']+'/history'
    header={'id':current['id'],'revision':current['revision']}
    versions=[] if not prior else [{k:prior[k] for k in ('revision','title','updated_at','count')}]
    if api(route)!={**header,'versions':versions,'last_restore':None}:
        raise ValueError('unexpected reply list history or restore receipt')
    if prior and api(route+'/'+str(prior['revision']))!={**header,'version':prior,'restorable':True}:
        raise ValueError('the original reply list is not recoverable in its original order')


def installed_evidence(api,agent):
    """Exercise the installed review flow with a repeated quote after a non-BMP character and CRLF."""
    def publish(ref):
        for step in ('review','publish'):
            api('/api/knowledge/assets/'+ref+'/'+step,{})
    quote='确认材料。'
    text='上线 🚀\r\n'+quote+'\r\n'+quote
    source=api('/api/knowledge/assets',{'kind':'KNOWLEDGE','title':'验收清单','content':{'text':text},
        'source_uri':'https://example.invalid/checklist','source_version':'1','visibility':'PROJECT',
        'effective_at':time.time()-3600,'effective_until':time.time()+86400})
    publish(source['ref'])
    proposal=api('/api/learning-proposals',{'request_id':'installed-evidence','purpose':'ontology',
        'source_refs':[source['ref']],'agent_id':agent['id'],'agent_revision':agent['revision'],
        'instruction':'提取业务概念。','operational':True})
    path='/api/learning-proposals/'+proposal['id']
    saved=api(path,{'revision':proposal['revision'],'output':proposal['output']})
    receipt=api(path+'/deposit',{'revision':saved['revision'],'item_ids':['ontology']})['receipt']
    ref=receipt['assets'][0]['ref']
    publish(ref)
    endpoint='/api/ontologies/'+ref+'/evidence'
    snapshot=api(endpoint)
    if (not snapshot['editable'] or snapshot['records'] or len(snapshot['sources'])!=1
            or snapshot['sources'][0]['text']!=text or snapshot['ontology_ref']!=ref):
        raise ValueError('installed evidence source differs')
    data={'path':snapshot['assertions'][0]['path'],'source_ref':source['ref'],'quote':quote,
          'reviewed':True,'start':text.rindex(quote),'source_hash':snapshot['sources'][0]['content_hash']}
    record=api(endpoint,{**data,'revision':0,'ontology_hash':snapshot['ontology_hash']})
    if not record.get('updated_at') or record!={**data,'revision':1,'end':len(text),'actor':'delivery-user',
            'reviewer':'delivery-user','updated_at':record['updated_at']}:
        raise ValueError('installed evidence position or reviewer differs')
    snapshot['records']=[record]
    if api(endpoint)!=snapshot:raise ValueError('installed evidence readback differs')
    return snapshot


def schedule_fixture(agent):
    return {'revision':0,'enabled':False,'daily_time':'09:00','timezone':'Asia/Shanghai',
            'auto_start':False,'tasks':[{'agent_id':agent['id'],'agent_revision':agent['revision'],
                'goal':'跟进项目进度','change_id':'schedule-review','execution_mode':'conversation',
                'grant':False,'consent':True,'mcp_consent':True}]}


def add_schedule_exceptions(api,schedule):
    """Place one off-day and one extra working day in the next six local dates."""
    overview=api('/api/workspace-schedule')
    if overview.get('date_override_limit')!=128:raise ValueError('missing date adjustment capability')
    today=date.fromisoformat(overview['today'])
    days=[today+timedelta(days=i) for i in range(1,7)]
    task=schedule['tasks'][0]
    skip=next(d for d in days if d.isoweekday() in task['weekdays'])
    extra=next(d for d in days if d.isoweekday() not in task['weekdays'])
    task['date_overrides']={skip.isoformat():False,extra.isoformat():True}


def check_weekly_schedule(api,expected):
    """Compare the whole inactive schedule and its projection after reopening the store."""
    current=api('/api/workspace-schedule')
    if (current['settings']!=expected or current['plans'] or current['next_run_at'] is not None
            or current['catch_up_pending']):
        raise ValueError('disabled schedule or its dispatch state changed')
    today=date.fromisoformat(current['today'])
    week=[]
    for offset in range(7):
        day=today+timedelta(days=offset)
        numbers=[]
        for n,t in enumerate(expected['tasks'],1):
            on=day.isoweekday() in t.get('weekdays',range(1,8))
            if day.isoformat() in t.get('date_overrides',{}):
                on=t['date_overrides'][day.isoformat()]
            if on:numbers.append(n)
        week.append({'day':day.isoformat(),'weekday':day.isoweekday(),'template_numbers':numbers})
    if current['upcoming']!=week:raise ValueError('weekly template preview differs')


def check_backup_inventory(contents, expected):
    """Compare the counts from a stopped snapshot with the installed server's API."""
    summary = contents['inventory']
    workspace = contents['workspaces']['items'][0]
    counts = {
        'reply_marks': len(expected['reply_library']['items']),
        'reply_inbox': len(expected['reply_inbox']['items']),
        'unread_replies': expected['reply_inbox']['unread_count'],
        'reply_lists': 1, 'reply_list_history': 1, 'prompt_templates': 1,
        'task_favorites': 0, 'scheduled_reminders': 1, 'completed_reminders': 0,
        'shelved_tasks': len(expected['task_shelf']), 'saved_task_drafts': 0,
    }
    page = [{'tenant': workspace['tenant'], 'id': workspace['id'], 'counts': counts}]
    if summary != {'version': 1, 'totals': counts, 'unassigned': dict.fromkeys(counts, 0),
                   'workspaces': page, 'unavailable': []}:
        raise ValueError('installed personal backup inventory differs from saved state: ' + repr(summary))


def check_restored_copy(cli, archive, directory, inspected):
    names = (*inspected['files'], 'restore-receipt.json')
    before = {name: sha256(directory / name) for name in names}
    result = cli('verify-restore', archive, directory)
    expected = {name: {'size': (directory / name).stat().st_size, 'sha256': before[name]}
                for name in inspected['files']}
    if (not result['valid'] or result['verification_version'] != 1 or result['legacy_receipt']
            or result['files'] != expected or result['source_files'] != inspected['files']
            or before != {name: sha256(directory / name) for name in names}
            or set(names) != {p.name for p in directory.iterdir()}):
        raise ValueError('installed offline restore verification differs')
    return {'verified_before_start': True, 'files': expected, 'receipt_sha256': before['restore-receipt.json']}


def check_inbox_read(api,task):
    """Acknowledge one fresh reply and check both detail and count, including replay."""
    before=api('/api/reply-inbox?status=all')
    rows=[row for row in before['items'] if row['run_id']==task]
    if len(rows)!=1 or rows[0]['read'] or rows[0]['revision']!=0 or not rows[0]['received_at']:
        raise ValueError('missing fresh unread reply')
    ref={key:rows[0][key] for key in ('task_id','run_id','number','revision','checkpoint_version')}
    receipt={**ref,'read':True,'revision':1}
    count=before['unread_count']-1
    for _ in range(2):
        result=api('/api/reply-inbox',{'items':[ref],'read':True})
        if result!={'items':[receipt],'unread_count':count}:
            raise ValueError('installed reading state differs after replay')
    after=api('/api/reply-inbox?status=all')
    rows[0].update(receipt)
    if (after!={**before,'unread_count':count} or api('/api/attention')['unread_reply_count']!=count
            or api('/api/tasks/'+task)['reply_reads']!={'task_id':task,'items':[receipt]}):
        raise ValueError('inconsistent reading state across inbox, task and workbench')
    return after


def add_inbox_mark(api,run_id):
    """Verify both receipt replay and lookup against an actual installed checkpoint."""
    row=next(r for r in api('/api/reply-inbox?status=all&mark=unmarked')['items'] if r['run_id']==run_id)
    ref={k:row[k] for k in ('task_id','run_id','number','checkpoint_version')}
    if row['mark']['revision']!=0:raise ValueError('expected a fresh bookmark')
    expected={'task_id':ref['task_id'],'checkpoint_version':ref['checkpoint_version'],
              'mark':{**row['mark'],'revision':1,'marked':True}}
    for path,body in [('mark',{**ref,'revision':0,'marked':True})]*2+[('mark-lookup',ref)]:
        if api('/api/reply-inbox/'+path,body)!=expected:
            raise ValueError('unexpected installed inbox mark receipt')


def check_inbox_marks(api):
    """Compare inbox state and both filters against the independent task projections."""
    path='/api/reply-inbox?status=all'
    before=api(path)
    if before['next_cursor']:raise ValueError('expected one page of test replies')
    rows=[]
    for row in before['items']:
        task=api('/api/tasks/'+row['task_id']+'/reply-marks')
        mark=next((m for m in task['marks'] if m['run_id']==row['run_id']),
                  {'number':row['number'],'run_id':row['run_id'],'marked':False,'revision':0})
        rows.append({**row,'mark':mark})
    for key,state in [('all',None),('marked',True),('unmarked',False)]:
        visible=[row for row in rows if state is None or row['mark']['marked'] is state]
        if api(path+'&mark='+key)!={**before,'items':visible}:
            raise ValueError('inbox mark filtering changed reading state or lost a bookmark')
    return {r['run_id']:r['mark'] for r in rows}


def check_inbox_preview(api,run_ids,*,withdrawn=None,marks=False):
    """Compare the full text with the authorized quote, without acknowledging it."""
    path='/api/reply-inbox/preview'
    before=api('/api/reply-inbox?status=all')
    rows={row['run_id']:row for row in before['items']}
    bookmarks=check_inbox_marks(api) if marks else {}
    previews={}
    for run_id in run_ids:
        row=rows.get(run_id)
        if not row:raise ValueError('missing reply for installed inbox preview')
        turn={key:row[key] for key in ('run_id','number','checkpoint_version')}
        ref={**turn,'task_id':row['task_id'],'revision':row['revision']}
        if run_id==withdrawn:
            try:
                api(path,ref)
            except HTTPError as exc:
                if exc.code!=409:raise
                with exc:denied=json.load(exc)
                if set(denied)!={'error'} or not denied['error']:
                    raise ValueError('withdrawn reply preview must only return a conflict')
            else:
                raise ValueError('inbox preview exposed a reply whose source was withdrawn')
            continue
        run=api('/api/runs/'+run_id)['run']
        quote=api('/api/tasks/'+ref['task_id']+'/reply-quote',turn)
        if run['version']!=turn['checkpoint_version'] or not quote['text'].strip():
            raise ValueError('installed inbox preview checkpoint or body differs')
        expected={'item':{**ref,'read':row['read']},'title':row['title'],'archived':row['archived'],
                  'received_at':row['received_at'],'text':quote['text'],'has_sources':quote['has_sources'],
                  'limitations':run['report'].get('limitations',[])}
        # A tab may still have the initial reading revision after another tab acknowledged it.
        # Bookmarks can change separately from the preview, e.g. between
        # installation and restore. Check them against the current task above.
        wire={**expected,'mark':bookmarks[run_id]} if marks else expected
        if api(path,ref)!=wire or ref['revision'] and api(path,{**ref,'revision':0})!=wire:
            raise ValueError('installed inbox preview differs from its reply or current reading state')
        previews[run_id]=expected
    if (api('/api/reply-inbox?status=all')!=before or
            api('/api/attention')['unread_reply_count']!=before['unread_count']):
        raise ValueError('preview changed installed inbox reading state')
    return previews


def check_reply_quotes(api,task,business):
    """Preview existing replies and bind a selected passage to its exact source."""
    result=[]
    for identity in (task,business):
        path='/api/tasks/'+identity+'/reply-quote'
        run=api('/api/runs/'+identity)['run']
        request={'number':1,'run_id':identity,'checkpoint_version':run['version']}
        reply=api(path,request)
        if (reply.get('task_id')!=identity or any(reply.get(k)!=v for k,v in request.items())
                or type(reply.get('has_sources')) is not bool or not reply.get('text','').strip()):
            raise ValueError('reply preview differs from the expected run')
        result.append(reply)
    if not reply['has_sources']:
        raise ValueError('business report unexpectedly lost its source dependencies')
    end=min(len(reply['text']),32)
    bound=api(path,{**request,'selection':{'start':0,'end':end}})
    key=bound.pop('reference')
    if bound!=reply or len(key)!=16 or not all(c in '0123456789abcdef' for c in key):
        raise ValueError('selected reply was not bound to its reviewed version')
    marker=f'【引用第 1 轮回复 · 第 1–{end} 字 · {key}】'
    return result,{'role':'assistant','turn':1,'content':reply['text'][:end],'reference':marker}


def verify_restart_state(api,expected):
    """Check durable reads first, then prove old requests cannot change them."""
    def equal(actual,wanted,label):
        if actual!=wanted:raise ValueError('installed restart differs: '+label)
    def reads():
        equal(api('/api/runtime-config')['settings'],expected['settings'],'runtime settings')
        equal(api('/api/runtime-config/requests/installed-settings')['receipt'],expected['settings_receipt'],'runtime receipt')
        equal(api('/api/task-draft'),expected['draft'],'task draft')
        equal(api('/api/agents/'+expected['agent']['id']),expected['agent'],'agent')
        equal(api('/api/agents/save-requests/installed-agent'),expected['agent_receipt'],'agent receipt')
        equal(len(api('/api/agents')['agents']),1,'agent count')
        equal(api('/api/runs')['counts']['total'],2,'task count')
        receipt=api('/api/task-submissions/installed-task')
        equal(receipt['submission'],expected['submission'],'task receipt')
        equal(receipt['run'],expected['task_run'],'task history')
        if 'weekly' in expected:
            check_weekly_schedule(api,expected['weekly'])
        if 'reply_library' in expected:
            equal(api('/api/reply-library'),expected['reply_library'],'marked reply and timestamp')
        if 'reply_inbox' in expected:
            equal(api('/api/reply-inbox?status=all'),expected['reply_inbox'],'reply inbox')
            equal(api('/api/attention')['unread_reply_count'],expected['reply_inbox']['unread_count'],'unread count')
        if 'inbox_preview' in expected:
            equal(check_inbox_preview(api,expected['inbox_preview'],marks='inbox_marks' in expected),
                  expected['inbox_preview'],'read-only inbox preview')
        if 'inbox_marks' in expected:
            equal(check_inbox_marks(api),expected['inbox_marks'],'inbox marks')
        if 'reply_quotes' in expected:
            equal(check_reply_quotes(api,expected['task_run']['run_id'],expected['business_run']['run_id']),
                  expected['reply_quotes'],'reply preview and selected reference')
        if 'reply_collection' in expected:
            request,document=expected['reply_collection']
            equal(api('/api/reply-library/excerpt',request),document,'combined marked Markdown and citations')
            if 'reading_export' in expected:
                equal(check_reading_export(api,request),expected['reading_export'],'reading document and source opt-in')
        if 'saved_list' in expected:
            check_saved_list(api,expected['saved_list'])
            if 'list_history' in expected:
                check_list_history(api,expected['saved_list'],expected['list_history'])
        if 'reminder' in expected:
            check_reminder(api,expected['reminder'])
        if 'reminder_batch' in expected:
            check_reminder_receipts(api,expected['reminder'],expected['reminder_batch'])
        if 'task_shelf' in expected:
            check_task_shelf(api,expected['task_shelf'])
        if 'task_queue' in expected:
            check_task_queue(api,expected['task_queue'])
        if 'draft_context' in expected:
            task_id=expected['task_run']['run_id']
            equal(api('/api/draft-context',{'task_ids':[task_id]}),expected['draft_context'],'draft task name')
        if 'prompt_template' in expected:
            equal(api('/api/prompt-templates'),{'items':[expected['prompt_template']]},'personal prompt text and revision')
        if 'evidence' in expected:
            ref=expected['evidence']['ontology_ref']
            equal(api('/api/ontologies/'+ref+'/evidence'),expected['evidence'],'evidence source, quote and review')
        detail=api('/api/runs/'+expected['business_run']['run_id'])
        equal(detail['run'],expected['business_run'],'business history')
        equal(detail['external'],expected['external'],'simulated external write')
    reads()
    settings=api('/api/runtime-config',expected['settings_payload'])
    equal(settings['receipt'],expected['settings_receipt'],'replayed runtime receipt')
    equal(settings['settings'],expected['settings'],'replay must preserve newer settings')
    equal(api('/api/agents',expected['agent_payload']),expected['agent_receipt'],'replayed agent receipt')
    task=api('/api/tasks',expected['task_payload'])
    equal(task['submission'],expected['submission'],'replayed task identity')
    equal(task['run'],expected['task_run'],'replayed task history')
    equal(task['task_draft'],expected['draft'],'replay must preserve independent draft')
    if 'prompt_template' in expected:
        equal(api('/api/prompt-templates',expected['prompt_request']),
              {'item':expected['prompt_template']},'personal prompt replay')
    reads()


def workflow_recovery_snapshot(api,fixture):
    """Capture durable workflow facts through the installed service only."""
    def read(path):return api(path,workspace=fixture['workspace'])
    runs=[]
    for index,identity in enumerate(fixture['roots']):
        detail=read('/api/workflow-runs/'+identity)
        if (detail.get('job') or {}).get('active') or detail['queue'] is not None:
            raise ValueError('workflow recovery snapshot requires settled dispatches')
        if detail['run']['nodes']['review']['run_id']!=fixture['children'][index]:
            raise ValueError('workflow recovery child identity changed')
        child=read('/api/tasks/'+fixture['children'][index])
        receipt=read('/api/workflow-starts/installed-flow-'+str(index))
        if receipt['run']!=detail['run']:raise ValueError('workflow start receipt differs')
        runs.append({'run':detail['run'],'events':detail['events'],'children':detail['children'],
            'child_run':child['run'],'external':child['external']})
    return {'workflow':read('/api/workflows/'+fixture['workflow']), 'runs':runs,
        'workflow_count':read('/api/workflow-runs?limit=50')['total'],
        'child_count':read('/api/runs')['counts']['total']}


def verify_workflow_recovery(api,fixture,expected,proposal):
    """Read before replay, then verify replay cannot create another write."""
    def check():
        if workflow_recovery_snapshot(api,fixture)!=expected:
            raise ValueError('installed workflow recovery differs')
    check()
    api('/api/workflow-runs/'+fixture['roots'][1]+'/grant',proposal,workspace=fixture['workspace'])
    check()


BROWSER_MIN_CHECKS={'task_submissions':4,'task_opening':4,'task_names':7,'task_archive':7,
                    'task_favorites':7,'installed_exports':7,'installed_workflows':7,'chat_drafts':13}
BROWSER_JOURNEYS=tuple(BROWSER_MIN_CHECKS)


def verify_journey_evidence(name,directory,stdout):
    """Bind the driver's current pass log to the saved checks and layout coverage."""
    path=directory/'results.json'
    evidence=json.loads(path.read_text())
    checks=evidence.get('checks') if isinstance(evidence,dict) else None
    if (not isinstance(checks,list) or len(checks)<BROWSER_MIN_CHECKS[name]
            or not all(isinstance(c,str) and c.strip() for c in checks) or len(set(checks))!=len(checks)
            or [line[5:] for line in stdout.splitlines() if line.startswith('PASS ')]!=checks
            or evidence.get('errors')!=[]):
        raise ValueError('installed '+name+' browser evidence is incomplete')
    themes=('light','dark')
    desktop={(theme,width,scale,None) for theme in themes for width in (1024,1440) for scale in (1,2)}
    enlarged={(theme,1024,2,None) for theme in themes}
    expected={} if name=='task_submissions' else {'layouts':desktop}
    if name=='task_names':
        expected['cleanupLayouts']=enlarged
    if name=='task_favorites':
        expected['layouts']={(t,w,s,'favorite-'+view) for t,w,s,_ in desktop for view in ('detail','list','cleanup')}
    if name=='installed_exports':
        expected['pendingLayouts']=desktop
    if name=='chat_drafts':
        expected['layouts']={(t,w,None,None) for t in themes for w in (320,375,1024,1440)}
        expected['storageLayouts']=enlarged
    for key,required in expected.items():
        rows=evidence.get(key)
        if (not isinstance(rows,list) or len(rows)!=len(required)
                or not all(isinstance(row,dict) for row in rows)
                or {(r.get('theme'),r.get('width'),r.get('scale'),r.get('label')) for r in rows}!=required):
            raise ValueError('installed '+name+' missing '+key+' coverage')
    if name in ('task_names','task_archive','task_favorites','installed_workflows'):
        fixture=json.loads((directory/'fixture.json').read_text())
        if name=='installed_workflows':
            if evidence.get('fixture')!=fixture or evidence.get('externalModelCalls')!=0:
                raise ValueError('installed workflow evidence differs from the fixture')
        elif evidence.get('roots')!=fixture['roots']:
            raise ValueError('installed '+name+' task identities differ from the fixture')
    if name=='installed_exports':
        files=evidence.get('files')
        downloads={'complete-task.zip','conversation.json','conversation.md',
                   'keyboard-task.zip','retry-json.json','retry-markdown.md'}
        if (not isinstance(files,list) or len(files)!=len(downloads)
                or {row['file'] for row in files}!=downloads or evidence.get('downloads')!=len(files)
                or evidence.get('posts')!=[] or evidence.get('damaged_copy_rejected') is not True):
            raise ValueError('installed export evidence is incomplete')
        for row in files:
            file=directory/row['file']
            if (file.is_symlink() or not file.is_file() or file.stat().st_size!=row['bytes']
                    or row.get('exact_response_bytes') is not True or sha256(file)!=row['sha256']):
                raise ValueError('installed export bytes differ from the download')
    return {'results':str(path),'results_sha256':sha256(path),'checks':len(checks),
            'passed':checks,'layouts':sum(map(len,expected.values()))}


def verify_browser_journeys(api,base,environment,output,*,journeys=BROWSER_JOURNEYS):
    """Exercise the installed service; create all fixtures through its public API."""
    if api('/api/runtime-config')['settings']['default_runtime']!='mock':
        raise ValueError('installed browser checks require the mock runtime')
    if not journeys or set(journeys)-set(BROWSER_JOURNEYS) or len(set(journeys))!=len(journeys):
        raise ValueError('unknown or empty browser journey selection')
    output.mkdir(parents=True,exist_ok=False)
    drivers=ROOT/'scripts'/'installed'
    results={}
    def run(name,variables,directory):
        directory.mkdir(parents=True,exist_ok=True)
        driver=drivers/('verify_'+name+'.cjs')
        print('Checking restored service: '+name,file=sys.stderr,flush=True)
        browser=subprocess.run(['node',str(driver)],
            cwd=ROOT,env=environment|variables,text=True,capture_output=True,timeout=120)
        (directory/'browser.log').write_text(browser.stdout+browser.stderr)
        if browser.returncode:raise RuntimeError('installed '+name+' browser check failed:\n'+browser.stdout+browser.stderr)
        results[name]=verify_journey_evidence(name,directory,browser.stdout)
        results[name]['sha256']=sha256(driver)
    if 'task_submissions' in journeys:
        baseline=api('/api/runs')['counts']['total']
        run('task_submissions',{'TASK_SUBMISSION_URL':base,'TASK_SUBMISSION_OUTPUT':str(output)},output)
        if api('/api/runs')['counts']['total']!=baseline+5:
            raise ValueError('installed task submission replay changed the expected number of tasks')
    def workspace(name):
        return api('/api/workspaces',{'name':name,'business':'隔离验收','scenario':'安装后任务流程',
            'description':'临时合成数据，仅使用 mock 运行时','revision':0})['id']
    if 'task_opening' in journeys:
        opening=workspace('安装后首次任务验收')
        directory=output/'task-opening'
        run('task_opening',{'TASK_OPENING_URL':base+'?workspace_id='+opening,
            'TASK_OPENING_OUTPUT':str(directory)},directory)
    for suite,label,count in [('task_names','名称',4),('task_archive','归档',4),('task_favorites','收藏',51)]:
        if suite not in journeys:continue
        selected=workspace('安装后任务'+label+'验收');other=workspace('安装后'+label+'空白切换空间')
        definition=api('/api/agent-definition-default?domain=general-assistant@1.0.0',workspace=selected)['definition']
        agent=api('/api/agents',{'name':label+'恢复验收助手','description':'合成数据验收',
            'runtime':'mock','model':'builtin','options':{},'prompt':'按目标交付。','skills':[],
            'mcp_servers':[],'revision':0,'definition':definition},workspace=selected)
        roots=[]
        for offset in range(0,count,4):
            batch=[]
            for index in range(offset,min(offset+4,count)):
                task=api('/api/tasks',{'goal':f'历史目标-{index:04d}','agent_id':agent['id'],
                    'agent_revision':agent['revision'],'request_id':f'installed-{suite}-{index}'},workspace=selected)
                batch.append(task['run']['run_id'])
            deadline=time.monotonic()+20
            while True:
                details=[api('/api/tasks/'+identity,workspace=selected) for identity in batch]
                if all(item['run']['status']=='SUCCEEDED' and not item['conversation']['active'] for item in details):break
                if time.monotonic()>deadline:raise ValueError('installed '+suite+' fixture tasks did not complete')
                time.sleep(.05)
            roots.extend(batch)
        directory=output/suite.replace('_','-');directory.mkdir(parents=True,exist_ok=True)
        (directory/'fixture.json').write_text(json.dumps({'workspace':selected,'other_workspace':other,'roots':roots}))
        run(suite,{'RUN_HISTORY_URL':base,'RUN_HISTORY_OUTPUT':str(directory)},directory)
        results[suite]['fixture_tasks']=count
    if 'installed_exports' in journeys:
        selected=workspace('安装后多轮导出验收')
        definition=api('/api/agent-definition-default?domain=general-assistant@1.0.0',workspace=selected)['definition']
        agent=api('/api/agents',{'name':'导出交付验收助手','description':'安装后多轮任务导出',
            'runtime':'mock','model':'builtin','options':{},'prompt':'按目标交付。','skills':[],
            'mcp_servers':[],'revision':0,'definition':definition},workspace=selected)
        goals=['整理交付内容，保留原文与换行 😀\n'+('中文说明与 English 内容。'*25)+'\n```text\n<原文标记>\n```','用于切换任务的独立结果']
        roots=[api('/api/tasks',{'goal':goal,'agent_id':agent['id'],'agent_revision':agent['revision'],
            'request_id':'installed-export-'+str(index)},workspace=selected)['run']['run_id'] for index,goal in enumerate(goals)]
        def completed(identity,turns):
            deadline=time.monotonic()+20
            while True:
                detail=api('/api/tasks/'+identity,workspace=selected);conversation=detail['conversation']
                if (len(conversation['turns'])==turns and not conversation['active']
                        and all(turn['status']=='SUCCEEDED' for turn in conversation['turns'])):return detail
                if time.monotonic()>deadline:raise ValueError('installed export fixture did not complete')
                time.sleep(.05)
        detail=completed(roots[0],1);completed(roots[1],1)
        followup='补充第二轮交付说明 😀\n'+('逐项核对：保留每轮要求与实际回复。\n'*80)+'结束标记：完整第二轮。'
        api('/api/tasks/'+roots[0]+'/messages',{'content':followup,'request_id':'installed-export-followup',
            'revision':detail['conversation']['revision']},workspace=selected)
        detail=completed(roots[0],2);name='安装后两轮交付记录'
        api('/api/tasks/'+roots[0]+'/name',{'name':name,'revision':detail['conversation']['task_name']['revision']},workspace=selected)
        api('/api/tasks/'+roots[0]+'/archive',{'archived':True,'revision':detail['conversation']['archive']['revision']},workspace=selected)
        directory=output/'installed-exports';directory.mkdir(parents=True,exist_ok=True)
        (directory/'fixture.json').write_text(json.dumps({'workspace':selected,'roots':roots,'name':name,'contents':[goals[0],followup]},ensure_ascii=False))
        run('installed_exports',{'INSTALLED_EXPORT_URL':base,'INSTALLED_EXPORT_OUTPUT':str(directory),
            'INSTALLED_EXPORT_PYTHON':str(Path(environment['AGENT_VENV_DIR'])/'bin/python')},directory)
        results['installed_exports'].update(fixture_tasks=2,fixture_execution_records=3)
    if 'installed_workflows' in journeys:
        selected=workspace('安装后工作流恢复验收')
        definition=api('/api/agent-definition-default?domain=change-assessment@2.0.0',workspace=selected)['definition']
        agent=api('/api/agents',{'name':'安装后流程核对助手','description':'模拟变更与提案核对',
            'runtime':'mock','model':'builtin','options':{},'prompt':'按模拟证据执行并保留独立验收。','skills':[],
            'mcp_servers':[],'revision':0,'definition':definition},workspace=selected)
        workflow=api('/api/workflows',{'name':'安装后流程恢复与授权','description':'公开接口创建的隔离模拟流程',
            'revision':0,'nodes':[{'id':'review','name':'核对变更提案','agent_id':agent['id'],
            'agent_revision':agent['revision'],'goal':'评估模拟变更并准备草稿，写入前等待明确授权。','depends_on':[]}]},workspace=selected)
        roots=[api('/api/workflows/'+workflow['id']+'/start',{'revision':workflow['revision'],
            'request_id':'installed-flow-'+str(index),'change_id':'installed-flow-change-'+str(index),
            'grant':False,'consent':False,'mcp_consent':False},workspace=selected)['run']['id'] for index in range(2)]
        deadline=time.monotonic()+20
        while True:
            details=[api('/api/workflow-runs/'+identity,workspace=selected) for identity in roots]
            if all(item['run']['status']=='WAITING_AUTH' and not (item.get('job') or {}).get('active')
                    and item['queue'] is None for item in details):break
            if time.monotonic()>deadline:raise ValueError('installed workflow fixtures did not reach authorization wait')
            time.sleep(.05)
        directory=output/'installed-workflows';directory.mkdir(parents=True,exist_ok=True)
        (directory/'fixture.json').write_text(json.dumps({'workspace':selected,'workflow':workflow['id'],
            'roots':roots,'children':[item['run']['nodes']['review']['run_id'] for item in details]},ensure_ascii=False))
        run('installed_workflows',{'INSTALLED_FLOW_URL':base,'INSTALLED_FLOW_OUTPUT':str(directory),
            'INSTALLED_FLOW_PYTHON':str(Path(environment['AGENT_VENV_DIR'])/'bin/python')},directory)
        results['installed_workflows'].update(fixture_workflows=1,fixture_workflow_runs=2,fixture_child_tasks=2)
    if 'chat_drafts' in journeys:
        directory=output/'chat-drafts'
        run('chat_drafts',{'CHAT_DRAFT_URL':base,'CHAT_DRAFT_OUTPUT':str(directory)},directory)
    if set(results)!=set(journeys):
        raise ValueError('missing installed browser journeys')
    return results


UI_SUITES={
    'workflows':('workflow_directory','workflow_editor','workflow_drag','workflow_chat','workflow_start','workflow_run'),
    'navigation':('page_recovery','desktop_access','navigation','help_guide','command_results','agent_directory',
                  'agent_instruction_history','agent_instruction_faults'),
    'reconnection':('service_recovery','runtime_settings','workflow_directory','conversation','conversation_search','task_export'),
    'downloads':('workspace_ui','run_detail','skill_directory','library_directory'),
    'directory-saves':('domain_ui','directory_recovery','directory_drafts','directory_moves'),
    'preparation':('task_preparation','task_recovery','task_recovery_faults','task_recovery_saves'),
    'queue':('task_queue','task_queue_faults','queue_step','queue_step_faults'),
    'task-shelf':('task_shelf','task_shelf_faults','task_shelf_edges','task_shelf_pending','task_agent_revision'),
    'reading':('reply_reading_export','reply_reading_faults','reply_reading_document'),
    'reminders':('task_reminders','task_reminder_faults','reminder_calendar','reminder_calendar_faults'),
    'reminder-batch':('reminder_batch','reminder_batch_faults'),
    'draft-backup':('draft_backup','draft_backup_faults'),
    'lists':('reply_lists','reply_lists_faults'),
    'list-repair':('reply_list_repair','reply_list_repair_faults'),
    'list-history':('reply_list_history','reply_list_history_faults'),
    'evaluations':('evaluation_actions','evaluation_ui'),
    'citations':('citation_source','citation_source_faults'),
    'usage':('asset_usage','asset_usage_faults'),
    'versions':('library_compare','library_compare_edit','library_compare_faults'),
    'import':('local_text','local_text_assets'),
    'quotes':('reply_quote',),
    'inbox':('reply_inbox',),
    'inbox-reader':('inbox_reader','inbox_reader_faults'),
    'inbox-marks':('inbox_marks','inbox_marks_faults'),
    'run-filters':('run_filters','preset_transfer','preset_transfer_faults','workbench_inbox'),
    'dates':('daily_dates','daily_merge_dates','daily_draft_dates','daily_draft_edges','daily_draft_transfer_dates'),
    'weekly':('daily_weekdays','daily_overlap','daily_ui','daily_history','daily_archive','daily_archive_faults','daily_progress','daily_progress_faults',
              'daily_report','daily_report_table','daily_report_faults','daily_matches','daily_preview','daily_preview_faults',
              'daily_repair','daily_repair_preview','daily_repair_conflict',
              'daily_merge','daily_merge_lists','daily_merge_recheck','daily_draft','daily_draft_faults',
              'daily_draft_pending','daily_draft_races','daily_draft_rebase','daily_draft_transfer',
              'daily_draft_transfer_files','daily_draft_transfer_pending','daily_draft_transfer_races',
              'daily_draft_transfer_storage'),
    'inspector':('run_inspector','run_agent_comparison','run_agent_fork','run_agent_faults'),
    'replies':('reply_library','reply_delivery','reply_collection','reply_collection_faults'),
    'evidence':('ontology_evidence','evidence_faults','evidence_reload','evidence_storage'),
    'prompts':('prompt_templates','prompt_recovery','prompt_edges'),
    'drafts':('draft_inbox','draft_activity','draft_merge','draft_merge_faults','draft_damage'),
    'relations':('task_relations',),
    'source-agent':('task_reuse','task_source_agent','task_source_agent_faults'),
}


def verify_installed_ui(root,python,suites):
    """Run self-contained browser fixtures without a source checkout in the import path."""
    # The fixture server starts with its own empty data directory. Copy only
    # the JS drivers so an accidental fallback to checkout code fails loudly.
    work=root/'ui';scripts=work/'scripts';scripts.mkdir(parents=True)
    env={key:value for key,value in os.environ.items() if not key.startswith(('PYTHON','AGENT_'))}
    env.update(AGENT_TEST_PYTHON=str(python),PYTHONSAFEPATH='1',NODE_PATH=str(ROOT/'node_modules'),
               TMPDIR=str(work),TEMP=str(work),TMP=str(work))
    if os.environ.get('AGENT_TEST_BROWSER'):env['AGENT_TEST_BROWSER']=os.environ['AGENT_TEST_BROWSER']
    names=list(dict.fromkeys(name for suite in suites for name in UI_SUITES[suite]))
    fixtures=['queued_message_fixture.cjs','reply_collection_fixture.cjs','evidence_fixture.cjs']
    if set(names).intersection({'task_relations','reminder_batch','reminder_batch_faults','inbox_marks','help_guide'}):
        fixtures.append('browser_wait.cjs')
    if 'run_filters' in names:
        fixtures.append('run_presets_checks.cjs')
    for filename in fixtures+['verify_'+name+'.cjs' for name in names]:
        shutil.copyfile(ROOT/'scripts'/filename,scripts/filename)
    results={}
    for name in names:
        filename='verify_'+name+'.cjs'
        print('Checking installed UI: '+name,file=sys.stderr,flush=True)
        run=subprocess.run(['node',str(scripts/filename)],cwd=work,env=env,capture_output=True,text=True,timeout=180)
        if run.returncode:
            raise RuntimeError(filename+' failed:\n'+run.stdout[-2000:]+run.stderr[-2000:])
        lines=run.stdout.strip().splitlines()
        if not lines:raise ValueError(filename+' did not report a result')
        # Desktop drivers reporting an evidence directory put their count
        # in results.json. Check the full ordered stdout list independently.
        directory_only=lines[-1].startswith('Evidence: ')
        summary={} if directory_only else json.loads(lines[-1])
        if not isinstance(summary,dict):raise ValueError(filename+' did not report a result')
        directory=lines[-1][len('Evidence: '):] if directory_only else summary.get('output')
        if not isinstance(directory,str) or not directory:raise ValueError(filename+' did not report a directory')
        result_path=(Path(directory)/'results.json').resolve()
        if not result_path.is_relative_to(work.resolve()):raise ValueError(filename+' wrote outside the test directory')
        result=json.loads(result_path.read_text())
        if not isinstance(result,dict):raise ValueError(filename+' did not report a result')
        checks=result.get('checks')
        count=result.get('passed') if directory_only else summary.get('checks')
        if (result.get('errors')!=[] or not isinstance(checks,list) or not checks
                or type(count) is not int or len(checks)!=count or not all(isinstance(s,str) and s.strip() for s in checks)
                or (directory_only and checks!=[s[5:] for s in lines if s.startswith('PASS ')])
                or (not directory_only and summary.get('errors')!=[])):
            raise ValueError(filename+' did not produce a complete check report')
        results[filename]={'sha256':sha256(scripts/filename),'checks':checks}
    return {'browser':env.get('AGENT_TEST_BROWSER','chrome'),'scope':'fresh-mock-data-per-script',
            'check_count':sum(len(r['checks']) for r in results.values()),
            'fixtures':{name:sha256(scripts/name) for name in fixtures},'results':results}


def verify(artifact,wheelhouse,report_path=None,browser_check=False,ui_suites=()):
    artifact=artifact.resolve();wheelhouse=wheelhouse.resolve()
    if report_path:
        report_path=report_path.resolve()
        if report_path.exists():raise FileExistsError('verification report already exists')
        if not report_path.parent.is_dir():raise ValueError('verification report parent must exist')
        if browser_check and report_path.with_name(report_path.stem+'-browser').exists():
            raise FileExistsError('browser evidence directory already exists, choose a new report name')
    if not wheelhouse.is_dir():raise ValueError('provide a local dependency wheelhouse')
    with tempfile.TemporaryDirectory(prefix='agent installed delivery ',dir='/private/tmp' if Path('/private/tmp').is_dir() else None) as temp:
        root=Path(temp)
        if artifact.name.endswith('.tar.gz'):
            bundle=extract_bundle(artifact,root/'unpacked')
            wheel,version,source=verify_bundle(bundle);scope='bundled-install-and-start-scripts'
        else:
            version,source=wheel_manifest(artifact);scope='wheel-with-current-source-launchers'
            bundle=root/'wheel installation';(bundle/'scripts').mkdir(parents=True)
            wheel=bundle/artifact.name;shutil.copy2(artifact,wheel)
            for name in ('install.sh','start.sh'):shutil.copy2(ROOT/'scripts'/name,bundle/'scripts'/name)
            (bundle/'requirements.txt').write_text('PyYAML==6.0.3\n./'+wheel.name+'\n')
        shadow=root/'caller project';(shadow/'agent_framework').mkdir(parents=True)
        marker=root/'caller-code-ran'
        poison='from pathlib import Path\nPath('+repr(str(marker))+').write_text("unexpected")\nraise RuntimeError("caller import executed")\n'
        (shadow/'agent_framework/__init__.py').write_text('')
        for name in ('agent_framework/__main__.py','json.py','venv.py','pip.py'):(shadow/name).write_text(poison)
        environment={key:value for key,value in os.environ.items() if not key.startswith('PIP_')}
        environment.update(PYTHON=sys.executable,PYTHONPATH=str(shadow),PYTHONHOME=str(shadow/'invalid python home'),
            PIP_NO_INDEX='1',PIP_FIND_LINKS=wheelhouse.as_uri(),PIP_CONFIG_FILE=os.devnull,
            PIP_DISABLE_PIP_VERSION_CHECK='1',PIP_NO_CACHE_DIR='1',AGENT_VENV_DIR=str(root/'clean environment'))
        installed=subprocess.run(['sh',str(bundle/'scripts/install.sh')],cwd=shadow,env=environment,text=True,capture_output=True,timeout=90)
        if installed.returncode:raise RuntimeError('fresh offline installation failed:\n'+installed.stdout+installed.stderr)
        python=Path(environment['AGENT_VENV_DIR'])/'bin/python'
        probe="""import importlib,json,pkgutil,sys
from pathlib import Path
import agent_framework,yaml
prefix=Path(sys.prefix).resolve()
assert Path(yaml.__file__).resolve().is_relative_to(prefix)
assert yaml.__version__=='6.0.3'
count=0
for item in pkgutil.walk_packages(agent_framework.__path__,'agent_framework.'):
 if item.name.endswith('.__main__'):continue
 module=importlib.import_module(item.name)
 assert Path(module.__file__).resolve().is_relative_to(prefix),item.name
 count+=1
print(json.dumps({'version':agent_framework.__version__,'modules':count,'yaml_version':yaml.__version__}))
"""
        result=subprocess.run([str(python),'-I','-c',probe],cwd=shadow,env=environment,capture_output=True,text=True,timeout=20,check=True)
        modules=json.loads(result.stdout)
        if modules['version']!=version:raise ValueError('installed version differs')
        with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        environment.update(AGENT_PORT=str(port),AGENT_DATA_DIR=str(root/'external runtime data'),
                           AGENT_TENANT='delivery-tenant',AGENT_PRINCIPAL='delivery-user')
        with (root/'server.log').open('w') as log:
            process=subprocess.Popen(['sh',str(bundle/'scripts/start.sh')],cwd=shadow,env=environment,stdout=log,stderr=subprocess.STDOUT)
            try:
                base=f'http://127.0.0.1:{port}'
                session=wait_for_session(process,base,root/'server.log',version)
                def api(path,data=None,*,workspace=None):
                    headers={'X-Agent-Workspace':workspace or session['workspace']['id']}
                    if path.startswith(('/api/reply-lists','/api/task-reminders','/api/task-shelf')) or path.split('?')[0] in ('/api/prompt-templates','/api/reply-library','/api/reply-inbox','/api/attention','/api/workspace-schedule') or path.endswith(('/evidence','/reminder','/queue')) or '/queue/' in path:
                        headers['X-Agent-Token']=session['csrf_token']
                    if data is not None:headers.update({'Content-Type':'application/json','X-Agent-Token':session['csrf_token']})
                    request=Request(base+path,data=None if data is None else json.dumps(data).encode(),headers=headers)
                    with urlopen(request,timeout=10) as response:return json.load(response)
                if api('/api/runs')['counts']['total']!=0 or api('/api/agents')['agents'] or api('/api/workflows')['workflows']:
                    raise ValueError('new installation contains user or demo records')
                resources=verify_resources(base,source)
                definition=api('/api/agent-definition-default?domain=general-assistant@1.0.0')['definition']
                payload={'name':'安装验收助手','description':'隔离数据验证','runtime':'mock','model':'builtin','options':{},'prompt':'按目标交付。','skills':[],'mcp_servers':[],'revision':0,'definition':definition,'request_id':'installed-agent'}
                agent=api('/api/agents',payload)
                if api('/api/agents',payload)['id']!=agent['id']:raise ValueError('installed Agent save replay differs')
                settings_payload={'default_runtime':'mock','revision':0,'request_id':'installed-settings','profiles':{
                    'codex':{'model':'delivery-codex','reasoning_effort':'ultra','timeout':.5,'max_attempts':2},
                    'cursor':{'model':'delivery-cursor','timeout':1.5,'max_attempts':2},
                    'qoder':{'model':'delivery-qoder','timeout':.125,'max_attempts':2}}}
                settings_receipt=api('/api/runtime-config',settings_payload)['receipt']
                newer_settings={**settings_payload,'revision':1,'request_id':'installed-settings-newer',
                    'profiles':{**settings_payload['profiles'],'cursor':{**settings_payload['profiles']['cursor'],'timeout':2.5}}}
                settings=api('/api/runtime-config',newer_settings)['settings']
                original_draft=api('/api/task-draft',{'revision':0,'draft':{'goal':'受理后清理的草稿','agent_id':agent['id']}})
                task={'goal':'验证安装后任务提交恢复','agent_id':agent['id'],'agent_revision':1,'request_id':'installed-task',
                      'clear_draft':True,'draft_revision':original_draft['revision']}
                first=api('/api/tasks',task)
                if api('/api/tasks',task)['run']['run_id']!=first['run']['run_id']:raise ValueError('installed task replay differs')
                if api('/api/task-submissions/installed-task')['run']['run_id']!=first['run']['run_id']:raise ValueError('installed task receipt differs')
                if first['task_draft']['draft'] is not None:raise ValueError('installed task did not clear its reviewed draft')
                draft=api('/api/task-draft',{'revision':first['task_draft']['revision'],
                    'draft':{'goal':'重启后仍需保留的独立草稿','agent_id':agent['id'],'step':1}})
                business=api('/api/runs',{'runtime':'mock','start':True})['run']['run_id']
                deadline=time.monotonic()+10
                while True:
                    detail=api('/api/runs/'+business)
                    if detail['run']['status']=='SUCCEEDED' and not(detail.get('job') or {}).get('active'):break
                    if time.monotonic()>deadline:raise ValueError('installed worker failed: '+json.dumps(detail['run'],ensure_ascii=False))
                    time.sleep(.05)
                if len(detail['external']['drafts'])!=1:raise ValueError('installed simulated write was not verified')
                export=root/'installed-export.zip'
                with urlopen(base+'/api/runs/'+business+'/download?kind=bundle',timeout=10) as response:export.write_bytes(response.read())
                subprocess.run([str(python),'-I','-m','agent_framework','verify-export',str(export)],cwd=shadow,env=environment,capture_output=True,text=True,check=True,timeout=10)
                deadline=time.monotonic()+10
                while True:
                    task_detail=api('/api/runs/'+first['run']['run_id'])
                    if task_detail['run']['status']=='SUCCEEDED' and not(task_detail.get('job') or {}).get('active'):break
                    if time.monotonic()>deadline:raise ValueError('installed conversation did not finish')
                    time.sleep(.05)
                expected={'settings_payload':settings_payload,'settings_receipt':settings_receipt,'settings':settings,
                    'draft':draft,'agent_payload':payload,'agent':api('/api/agents/'+agent['id']),
                    'agent_receipt':api('/api/agents/save-requests/installed-agent'),'task_payload':task,
                    'submission':first['submission'],'task_run':task_detail['run'],'business_run':detail['run'],'external':detail['external']}
                if 'agent_framework/task_queue.py' in source:
                    expected['task_queue']=pause_task_queue(api,task_detail['run']['run_id'])
                if 'agent_framework/reply_inbox.py' in source:
                    run_id=task_detail['run']['run_id']
                    inbox=api('/api/reply-inbox')
                    if (inbox['unread_count']!=2 or {item['run_id'] for item in inbox['items']}!={run_id,business}
                            or any(item['read'] for item in inbox['items'])):
                        raise ValueError('expected both fresh replies in the installed inbox')
                    expected['reply_inbox']=check_inbox_read(api,run_id)
                inbox_marks='agent_framework/webui/inbox_marks.js' in source
                if 'agent_framework/webui/inbox_reader.js' in source:
                    expected['inbox_preview']=check_inbox_preview(api,[task_detail['run']['run_id'],business],marks=inbox_marks)
                if 'agent_framework/reply_references.py' in source:
                    expected['reply_quotes']=check_reply_quotes(api,task_detail['run']['run_id'],business)
                if 'agent_framework/reply_library.py' in source:
                    run_id=task_detail['run']['run_id']
                    mark={'number':1,'run_id':run_id,'revision':0,'marked':True}
                    if inbox_marks:add_inbox_mark(api,run_id)
                    else:api('/api/tasks/'+run_id+'/reply-marks',mark)
                    library=api('/api/reply-library')
                    if (len(library['items'])!=1 or library['next_cursor'] is not None
                            or library['items'][0]['task_id']!=run_id or library['items'][0]['run_id']!=run_id
                            or library['items'][0]['number']!=1 or library['items'][0]['revision']!=1
                            or not library['items'][0]['marked_at'] or not library['items'][0]['before']):
                        raise ValueError('installed reply mark was not listed')
                    expected['reply_library']=library
                if 'agent_framework/webui/reply_collection.js' in source:
                    api('/api/tasks/'+business+'/reply-marks',{'number':1,'run_id':business,'revision':0,'marked':True})
                    expected['reply_collection']=check_reply_collection(api,[run_id,business],sources=True)
                    if 'agent_framework/webui/reply_reading.js' in source:
                        expected['reading_export']=check_reading_export(api,expected['reply_collection'][0])
                    expected['reply_library']=api('/api/reply-library')
                    if 'agent_framework/reply_lists.py' in source:
                        check_saved_list(api,None)
                        selection=expected['reply_collection'][0]['items']
                        original=save_reply_list(api,selection[::-1])
                        expected['saved_list']=save_reply_list(api,selection,original)
                        if 'agent_framework/reply_list_history.py' in source:
                            expected['list_history']=original
                            check_list_history(api,expected['saved_list'],original)
                if 'agent_framework/task_reminders.py' in source:
                    check_reminder(api,None)
                    task_id=task_detail['run']['run_id']
                    original_reminder=save_reminder(api,task_id)
                    expected['reminder']=save_reminder(api,task_id,original_reminder)
                    if 'agent_framework/reminder_batch.py' in source:
                        changed,forward=change_reminder_batch(api,expected['reminder'])
                        expected['reminder'],reverse=change_reminder_batch(api,changed,original=forward)
                        expected['reminder_batch']=[forward,reverse]
                if 'agent_framework/task_shelf.py' in source:
                    expected['task_shelf']=save_task_shelf(api,save_task_shelf(api,[]))
                if 'agent_framework/draft_context.py' in source:
                    run_id=task_detail['run']['run_id']
                    expected['draft_context']={'tasks':[{'task_id':run_id,'title':task['goal'],'archived':False}]}
                    if api('/api/draft-context',{'task_ids':[run_id]})!=expected['draft_context']:
                        raise ValueError('installed draft context differs')
                if 'agent_framework/prompt_templates.py' in source:
                    prompt={'id':'pt-00112233-4455-4677-8899-aabbccddeeff','revision':0,
                            'title':'阶段总结','body':'整理 {{项目}} 的进展。\n按时间汇总 {{项目}} 的里程碑。  '}
                    saved=api('/api/prompt-templates',prompt)['item']
                    if not saved.get('updated_at') or saved!={**prompt,'revision':1,'updated_at':saved['updated_at']}:
                        raise ValueError('installed personal prompt changed on save')
                    expected.update(prompt_request=prompt,prompt_template=saved)
                if 'agent_framework/webui/evidence_recovery.js' in source:
                    expected['evidence']=installed_evidence(api,expected['agent'])
                if 'agent_framework/webui/daily_week.js' in source:
                    schedule=schedule_fixture(expected['agent'])
                    schedule['tasks'][0]['weekdays']=[1,3,5]
                    if 'agent_framework/webui/daily_dates.js' in source:
                        add_schedule_exceptions(api,schedule)
                    expected['weekly']={**schedule,'revision':1}
                    if api('/api/workspace-schedule',schedule)!=expected['weekly']:
                        raise ValueError('weekly template changed on save')
                    check_weekly_schedule(api,expected['weekly'])
                if inbox_marks:expected['inbox_marks']=check_inbox_marks(api)
                restarts=[]
                for draft_state in ('saved','discarded'):
                    if draft_state=='discarded':
                        expected['draft']=api('/api/task-draft/discard',{'revision':expected['draft']['revision']})
                        if expected['draft']['draft'] is not None or expected['draft']['revision']<=draft['revision']:
                            raise ValueError('installed draft discard did not retain its version')
                    previous=session
                    if not stop_server(process):raise RuntimeError('installed server did not shut down gracefully')
                    process=subprocess.Popen(['sh',str(bundle/'scripts/start.sh')],cwd=shadow,env=environment,stdout=log,stderr=subprocess.STDOUT)
                    session=wait_for_session(process,base,root/'server.log',version)
                    if session['workspace']['id']!=previous['workspace']['id'] or session['csrf_token']==previous['csrf_token']:
                        raise ValueError('installed restart did not preserve workspace with a new session')
                    verify_restart_state(api,expected)
                    restarts.append({'draft_state':draft_state,'draft_revision':expected['draft']['revision'],
                        'new_process_session':True,'graceful_shutdown':True,'settings_revision':settings['revision'],
                        'settings_and_receipts_preserved':True,'agent_and_receipt_preserved':True,
                        'task_history_and_receipt_preserved':True,'task_count_after_replay':2,'simulated_drafts_after_replay':1})
                if not stop_server(process):raise RuntimeError('installed server did not stop before backup')
                original_data=Path(environment['AGENT_DATA_DIR'])
                source_hashes={name:sha256(original_data/name) for name in ('runtime.sqlite3','mock-business.sqlite3')}
                def installed_cli(*args):
                    result=subprocess.run([str(python),'-I','-m','agent_framework',*map(str,args)],
                        cwd=shadow,env=environment,capture_output=True,text=True,check=True,timeout=30)
                    return json.loads(result.stdout)
                backup=root/'installed backup.zip';restored_data=root/'restored runtime data'
                if not installed_cli('--data-dir',original_data,'backup',backup)['valid']:raise ValueError('installed backup failed')
                inspected=installed_cli('verify-backup',backup)
                expected_counts={'execution_records':2,'conversations':1,'agents':1,'workspaces':1,
                    'workflows':0,'workflow_runs':0,'saved_task_drafts':0,'runtime_configurations':1,'business_drafts':1}
                catalog=inspected['contents']['workspaces']
                if 'task_shelf' in expected:
                    expected_counts['shelved_tasks']=len(expected['task_shelf'])
                if (not inspected['valid'] or inspected['contents']['counts']!=expected_counts
                        or catalog['total']!=1 or catalog['has_more'] or len(catalog['items'])!=1
                        or catalog['items'][0]['id']!=session['workspace']['id']
                        or catalog['items'][0]['tenant']!=session['tenant']):
                    raise ValueError('installed backup contents differ')
                restored=installed_cli('restore-backup',backup,restored_data)
                if not restored['valid']:raise ValueError('installed restore failed')
                verified_copies={}
                if 'agent_framework/backup_inventory.py' in source:
                    check_backup_inventory(inspected['contents'],expected)
                    verified_copies['initial']=check_restored_copy(installed_cli,backup,restored_data,inspected)
                    damaged=root/'changed restore'
                    shutil.copytree(restored_data,damaged)
                    database=damaged/'mock-business.sqlite3'
                    with database.open('r+b') as stream:
                        stream.seek(-1,os.SEEK_END)
                        value=stream.read(1)[0]
                        stream.seek(-1,os.SEEK_END)
                        stream.write(bytes([value ^ 1]))
                    damaged_hash=sha256(database)
                    try:
                        installed_cli('verify-restore',backup,damaged)
                    except subprocess.CalledProcessError as exc:
                        if (exc.returncode!=1 or exc.stdout or 'mock-business.sqlite3' not in exc.stderr
                                or 'Traceback' in exc.stderr or sha256(database)!=damaged_hash):
                            raise ValueError('installed verification of modified data failed unexpectedly') from exc
                    else:
                        raise ValueError('installed verification accepted a changed byte')
                restored_hashes={name:sha256(restored_data/name) for name in source_hashes}
                rejected=subprocess.run([str(python),'-I','-m','agent_framework','restore-backup',str(backup),str(restored_data)],
                    cwd=shadow,env=environment,capture_output=True,text=True,timeout=30)
                if (rejected.returncode!=1 or '不会覆盖' not in rejected.stderr
                        or restored_hashes!={name:sha256(restored_data/name) for name in restored_hashes}):
                    raise ValueError('installed restore did not preserve an existing target')
                if source_hashes!={name:sha256(original_data/name) for name in source_hashes}:raise ValueError('installed backup or restore changed original data')
                environment['AGENT_DATA_DIR']=str(restored_data)
                process=subprocess.Popen(['sh',str(bundle/'scripts/start.sh')],cwd=shadow,env=environment,stdout=log,stderr=subprocess.STDOUT)
                previous=session;session=wait_for_session(process,base,root/'server.log',version)
                if session['workspace']['id']!=previous['workspace']['id'] or session['csrf_token']==previous['csrf_token']:
                    raise ValueError('installed restore session differs')
                verify_restart_state(api,expected)
                if session.get('task_queue_step'):
                    if 'reminder_batch' in expected:
                        shifted,applied=change_reminder_batch(api,expected['reminder'])
                    # The first restore proves the pre-existing pause survived.
                    # Exercise the accepted step on this disposable copy only.
                    stepped=take_queue_step(api,expected['task_queue'])
                    if 'inbox_preview' in expected:
                        stepped_preview=check_inbox_preview(api,[stepped[1]['run_id']],marks=inbox_marks)
                    if not stop_server(process):raise RuntimeError('could not stop after queue step')
                    step_archive=root/'stepped backup.zip'
                    step_copy=root/'stepped restore'
                    if not installed_cli('--data-dir',restored_data,'backup',step_archive)['valid']:
                        raise ValueError('step backup failed')
                    step_backup=installed_cli('verify-backup',step_archive)
                    if (not step_backup['valid'] or step_backup['contents']['counts']['execution_records']!=3
                            or not installed_cli('restore-backup',step_archive,step_copy)['valid']):
                        raise ValueError('step backup contained an unexpected number of executions')
                    if verified_copies:
                        verified_copies['queue_step']=check_restored_copy(installed_cli,step_archive,step_copy,step_backup)
                    environment['AGENT_DATA_DIR']=str(step_copy)
                    previous=session
                    process=subprocess.Popen(['sh',str(bundle/'scripts/start.sh')],cwd=shadow,env=environment,stdout=log,stderr=subprocess.STDOUT)
                    session=wait_for_session(process,base,root/'server.log',version)
                    if previous['csrf_token']==session['csrf_token']:raise ValueError('step restore session was reused')
                    check_queue_step(api,stepped)
                    if 'inbox_preview' in expected and check_inbox_preview(api,stepped_preview,marks=inbox_marks)!=stepped_preview:
                        raise ValueError('restored follow-up inbox preview differs')
                    if 'reminder_batch' in expected:
                        check_reminder_receipts(api,shifted,[applied])
                        reverted,undone=change_reminder_batch(api,shifted,original=applied)
                        check_reminder_receipts(api,reverted,[applied,undone])
                    if source_hashes!={name:sha256(original_data/name) for name in source_hashes}:
                        raise ValueError('stepping a restored queue changed the original data')
                browser_output=None
                workflow_recovery=None
                if browser_check:
                    browser_output=(report_path.parent/(report_path.stem+'-browser')) if report_path else root/'browser'
                    browser_suites=verify_browser_journeys(api,base,environment,browser_output)
                    evidence=json.loads((browser_output/'installed-workflows/results.json').read_text())
                    fixture=evidence['fixture']
                    proposal=next(item['body'] for item in evidence['posts'] if item['url'].endswith('/grant'))
                    flow_expected=workflow_recovery_snapshot(api,fixture)
                    if ([item['run']['status'] for item in flow_expected['runs']]!=['CANCELLED','SUCCEEDED']
                            or flow_expected['workflow_count']!=2 or flow_expected['child_count']!=2):
                        raise ValueError('installed workflow recovery baseline differs')
                    previous=session
                    if not stop_server(process):raise RuntimeError('installed workflow restart did not stop gracefully')
                    process=subprocess.Popen(['sh',str(bundle/'scripts/start.sh')],cwd=shadow,env=environment,stdout=log,stderr=subprocess.STDOUT)
                    session=wait_for_session(process,base,root/'server.log',version)
                    if session['csrf_token']==previous['csrf_token']:raise ValueError('workflow restart reused session')
                    verify_workflow_recovery(api,fixture,flow_expected,proposal)
                    if not stop_server(process):raise RuntimeError('installed workflow backup did not stop gracefully')
                    flow_source=Path(environment['AGENT_DATA_DIR'])
                    flow_hashes={name:sha256(flow_source/name) for name in source_hashes}
                    flow_backup=root/'workflow backup.zip';flow_restored=root/'workflow restored data'
                    if not installed_cli('--data-dir',flow_source,'backup',flow_backup)['valid']:raise ValueError('workflow backup failed')
                    flow_contents=installed_cli('verify-backup',flow_backup)
                    if not flow_contents['valid'] or flow_contents['contents']['counts']['workflow_runs']!=2:
                        raise ValueError('workflow backup contents differ')
                    if not installed_cli('restore-backup',flow_backup,flow_restored)['valid']:raise ValueError('workflow restore failed')
                    if verified_copies:
                        verified_copies['workflow']=check_restored_copy(installed_cli,flow_backup,flow_restored,flow_contents)
                    if flow_hashes!={name:sha256(flow_source/name) for name in flow_hashes}:raise ValueError('workflow backup changed original data')
                    environment['AGENT_DATA_DIR']=str(flow_restored);previous=session
                    process=subprocess.Popen(['sh',str(bundle/'scripts/start.sh')],cwd=shadow,env=environment,stdout=log,stderr=subprocess.STDOUT)
                    session=wait_for_session(process,base,root/'server.log',version)
                    if session['csrf_token']==previous['csrf_token']:raise ValueError('workflow restore reused session')
                    verify_workflow_recovery(api,fixture,flow_expected,proposal)
                    workflow_recovery={'same_browser_created_records':True,'process_restart':True,'backup_restore':True,
                        'reads_before_and_after_grant_replay':True,'original_databases_unchanged':True,
                        'fixture':fixture,'snapshot':flow_expected,'backup_counts':flow_contents['contents']['counts']}
                if marker.exists():raise ValueError('caller Python code executed')
                report={'verified_at':datetime.now(timezone.utc).isoformat(),'artifact':str(artifact),'artifact_sha256':sha256(artifact),
                    'version':version,'scope':scope,'fresh_offline_install':True,'all_modules':modules,
                    'ui_resources_matching_wheel':resources,'clean_startup_runs':0,'agent_save_replay':True,
                    'task_submission_replay_and_lookup':True,'isolated_business_worker':True,'verified_simulated_drafts':1,
                    'installed_export_verifier':True,'caller_code_executed':False,'test_data':'temporary-isolated-directories',
                    'restart_checks':restarts,
                    'backup_restore_checks':{'installed_cli':True,'contents':inspected['contents'],
                        'original_databases_unchanged':True,'existing_target_rejected_unchanged':True,
                        'restored_server_started':True,'settings_drafts_history_receipts_and_replays_preserved':True,
                        'browser_uses_restored_data':browser_check},
                    'dependency_wheels':{path.name:sha256(path) for path in wheelhouse.glob('*.whl')}}
                if verified_copies:
                    report['backup_restore_checks'].update(verified_copies=verified_copies,
                        same_size_corruption_rejected=True,personal_inventory_matched=True)
                if 'reply_library' in expected:
                    report['reply_mark_preserved_across_restarts_and_restore']=True
                if 'reply_inbox' in expected:
                    report['reply_inbox_after_restarts_and_restore']=True
                if 'inbox_preview' in expected:
                    report['inbox_preview_read_only_after_restarts_and_restore']=True
                if 'inbox_marks' in expected:
                    report['inbox_marks_after_restarts_and_restore']=True
                if 'reply_quotes' in expected:
                    report['reply_quotes_after_restarts_and_restore']=True
                if 'reply_collection' in expected:
                    report['combined_replies_order_and_sources_after_restarts_and_restore']=True
                if 'reading_export' in expected:
                    report['reading_export_after_restarts_and_restore']=True
                if 'saved_list' in expected:
                    report['reply_lists_after_restarts_and_restore']=True
                if 'list_history' in expected:
                    report['reply_list_history_after_restarts_and_restore']=True
                if 'reminder' in expected:
                    report['task_reminders_after_restarts_and_restore']=True
                if 'reminder_batch' in expected:
                    report['reminder_batch']={'replay_after_restarts_and_restore':True,
                        'receipts':expected['reminder_batch'],'undo_after_second_restore':bool(session.get('task_queue_step'))}
                    if session.get('task_queue_step'):
                        report['reminder_batch'].update(restored=[applied,undone],final=reverted)
                if 'task_shelf' in expected:
                    report['task_shelf_after_restarts_and_restore']=True
                if 'task_queue' in expected:
                    report['task_queue_after_restarts_and_restore']=True
                if session.get('task_queue_step'):
                    report['task_queue_step']={'turn':stepped[1]['number'],'edit_revision':stepped[1]['edit_revision'],
                        'remaining':len(stepped[2]['queued']),'execution_records':step_backup['contents']['counts']['execution_records'],
                        'replay_after_restore':True,'original_databases_unchanged':True}
                if 'draft_context' in expected:
                    report['draft_context_lookup_after_restarts_and_restore']=True
                if 'prompt_template' in expected:
                    report['prompt_text_revision_and_replay_after_restarts_and_restore']=True
                if 'evidence' in expected:
                    report['evidence_source_position_and_review_after_restarts_and_restore']=True
                if 'weekly' in expected:
                    report['weekly_schedule_and_preview_after_restarts_and_restore']=True
                    if 'date_overrides' in expected['weekly']['tasks'][0]:
                        report['skip_and_extra_dates_after_restarts_and_restore']=True
                if browser_output:
                    if report_path:
                        report['browser_results']=str(browser_output/'results.json')
                    else:
                        for suite in browser_suites.values():suite.pop('results')
                    report['browser_helpers']={p.name:sha256(p) for p in (ROOT/'scripts'/'installed').glob('*.cjs')
                        if not p.name.startswith('verify_')}
                    report['browser_suites']=browser_suites
                    report['workflow_recovery_checks']=workflow_recovery
            finally:
                stop_server(process)
        if ui_suites:
            report['installed_ui']=verify_installed_ui(root,python,ui_suites)
        if report_path:
            with report_path.open('x') as output:json.dump(report,output,ensure_ascii=False,indent=2);output.write('\n')
        return report


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('artifact',type=Path,help='Built wheel or release tar.gz')
    parser.add_argument('--wheelhouse',type=Path,required=True,help='Local PyYAML dependency wheels; verification never downloads')
    parser.add_argument('--report',type=Path,help='New JSON evidence file')
    parser.add_argument('--ui-suite',choices=UI_SUITES,action='append',default=[],
                        help='Run a standalone Chrome suite using the installed wheel and disposable mock data. Repeat to combine suites.')
    parser.add_argument('--browser-check',action='store_true',help='Run task submission, opening, naming, archiving, favorites, multi-turn exports, workflow recovery and chat draft checks against the installed server; requires development browser dependencies')
    args=parser.parse_args()
    print(json.dumps(verify(args.artifact,args.wheelhouse,args.report,args.browser_check,args.ui_suite),ensure_ascii=False,indent=2))


if __name__=='__main__':main()
