"""Offline upgrade and backup-based rollback acceptance using release launchers."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen

from verify_release import (add_schedule_exceptions, check_inbox_read, check_inbox_preview, check_reply_collection, check_reply_quotes, check_weekly_schedule, extract_bundle,
                            check_saved_list, save_reply_list, check_list_history, check_reminder, save_reminder, check_reading_export,
                            change_reminder_batch, check_reminder_receipts, add_inbox_mark, check_inbox_marks,
                            check_task_shelf, save_task_shelf, check_task_queue, pause_task_queue,
                            check_queue_step, take_queue_step,
                            schedule_fixture, verify_bundle, sha256, stop_server)


def preserved(actual, expected, path='state'):
    """New projections may add fields; every pre-upgrade fact must survive."""
    if isinstance(expected, dict):
        if not isinstance(actual, dict):raise ValueError('upgrade differs: '+path)
        for key, value in expected.items():
            if key not in actual:raise ValueError('upgrade missing: '+path+'.'+key)
            preserved(actual[key], value, path+'.'+key)
    elif isinstance(expected, list):
        if not isinstance(actual, list) or len(actual)!=len(expected):raise ValueError('upgrade differs: '+path)
        for index, value in enumerate(expected):preserved(actual[index], value, path+'.'+str(index))
    elif actual!=expected:raise ValueError('upgrade differs: '+path)


def create_asset_history(api):
    """Exercise a shared revision and a private successor in the old installation."""
    path='/api/knowledge/assets'
    original={'kind':'KNOWLEDGE','title':'签收说明','source_uri':'local:delivery','source_version':'1',
              'visibility':'PROJECT','content':{'text':'核对送货单。','limitations':['仅在签收时使用']},
              'effective_at':1700000000.375,'effective_until':2100000025.875}
    first=api(path,original)
    api(path+'/'+first['ref']+'/review',{})
    draft=original|{'id':first['id'],'supersedes':first['ref'],'source_version':'2','visibility':'PRIVATE',
                    'content':{'text':'核对送货单和封签。','limitations':['仅在签收时使用']}}
    second=api(path,draft)
    history_path=path+'/'+second['ref']+'/history'
    history=api(history_path)
    if ([(v['ref'],v['status'],v['visibility']) for v in history['versions']]!=
            [(second['ref'],'DRAFT','PRIVATE'),(first['ref'],'REVIEW','PROJECT')] or
            [(e['version'],e['event']) for e in history['events']]!=[(1,'created'),(1,'REVIEW'),(2,'created')]):
        raise ValueError('old asset history did not contain both revisions and their audit')
    return history_path,history,draft|{'supersedes':second['ref'],'source_version':'3',
        'content':{'text':'核对送货单、封签和批次。','limitations':['仅在签收时使用']},
        'request_id':'upgrade-asset-revision'}


def append_asset_revision(api,history_path,before,payload):
    path='/api/knowledge/assets'
    saved=api(path,payload)
    replay=api(path,payload)
    history=api(history_path)
    if (saved['version']!=3 or replay['ref']!=saved['ref'] or not replay['save_receipt']['replayed']
            or len(history['versions'])!=3 or len(history['events'])!=len(before['events'])+1
            or history['events'][-1]['version']!=3 or history['events'][-1]['event']!='created'):
        raise ValueError('replayed asset revision did not produce exactly one version and audit event')
    preserved(history['versions'][1:],before['versions'],'asset history')
    preserved(history['events'][:-1],before['events'],'asset audit')
    persisted=history['versions'][0]
    for key in ('content','supersedes','effective_at','effective_until','visibility','source_uri','source_version'):
        if persisted[key]!=payload[key]:raise ValueError('asset revision changed: '+key)
    return history


def prior_asset_use(api, settled):
    """Publish, cite and withdraw in the old app, before it has a usage view."""
    assets='/api/knowledge/assets'
    source=api(assets,{'kind':'KNOWLEDGE','title':'临时收货凭证','visibility':'PROJECT',
                       'source_uri':'local:handover','source_version':'2026-09',
                       'content':{'text':'orchidshipment 📦 到货后应核对外箱与送货单。\r\n'+
                                  '请记录承运方和交接时间。'*55+'原始凭证末尾。',
                                  'limitations':['只适用于旧版交接单。']}})
    path=assets+'/'+source['ref']
    api(path+'/review',{})
    api(path+'/publish',{})
    answer=api('/api/runs',{'domain_pack_ref':'knowledge-answer@1.0.0','runtime':'mock',
                            'goal':'orchidshipment','start':True})['run']['run_id']
    result=settled('/api/runs/'+answer,'SUCCEEDED')
    citations=[item for item in result['run']['report']['citations'] if item['asset_ref']==source['ref']]
    if not citations:raise ValueError('old installation did not record a quotation')
    api(path+'/withdraw',{})
    return path+'/usage',answer,len(citations),source


def check_prior_asset_use(api, usage_path, answer, citations):
    result=api(usage_path)
    if (result['asset']['status']!='WITHDRAWN' or result['total']!=1 or result['task_count']!=1
            or result['unverified_count'] or len(result['items'])!=1):
        raise ValueError('unexpected usage totals for withdrawn historical version')
    row=result['items'][0]
    if (row['run_id']!=answer or row['citation_count']!=citations
            or set(row['kinds'])!={'citation','context','tool'}):
        raise ValueError('historical citation or its source evidence did not survive the upgrade')
    return result


def check_prior_source(api, run, source):
    citation=run['report']['citations'][0]
    path='/api/runs/'+run['run_id']+'/citation-source?index=1&checkpoint_version='+str(run['version'])
    record=api(path)
    expected={key:source[key] for key in ('content_hash','title','visibility','source_uri','source_version',
                                           'effective_at','effective_until')}
    expected.update(source['content'],asset_ref=source['ref'],index=1,total=len(run['report']['citations']),
                    checkpoint_version=run['version'],run_id=run['run_id'],quote=citation['quote'],
                    evidence_ref=citation['evidence_ref'],availability='withdrawn',status='WITHDRAWN')
    if (record!=expected or not record['quote'] or record['quote'] not in record['text']
            or record['text']==record['quote'] or citation['asset_ref']!=source['ref']):
        raise ValueError('missing or changed historical quotation, unquoted context or source metadata')
    return record


def check_archive_upgrade(root, backup, sources, environments, inventory):
    """Exercise the packaged CLIs on a disposable copy of the pre-upgrade data."""
    def cli(key, *args):
        env = environments[key]
        python = Path(env['AGENT_VENV_DIR']) / 'bin' / 'python'
        result = subprocess.run([str(python), '-I', '-m', 'agent_framework', *map(str, args)],
                                cwd=root / 'caller', env=env, capture_output=True, text=True, timeout=30)
        if result.returncode:
            raise ValueError(key + ' archive command failed: ' + result.stderr)
        return json.loads(result.stdout)

    data = root / 'isolated archive source'
    shutil.copytree(backup, data)
    archive = root / 'before upgrade.zip'
    # Early installations did not ship a backup command. Use the new CLI on
    # their stopped copy without starting the new application or running migrations.
    producer = 'old' if 'agent_framework/backups.py' in sources['old'] else 'new'
    manifest = cli(producer, '--data-dir', data, 'backup', archive)
    digest = sha256(archive)
    inspected = cli('new', 'verify-backup', archive)
    summary = inspected['contents']['inventory']
    if (not inspected['valid'] or inspected['files'] != manifest['files']
            or summary['totals']['saved_task_drafts'] != 1
            or summary['totals']['reply_lists'] != int('agent_framework/reply_lists.py' in sources['old'])
            or summary['totals']['shelved_tasks'] != int('agent_framework/task_shelf.py' in sources['old'])
            or ('reply_list_history' in summary['unavailable']) != ('agent_framework/reply_list_history.py' not in sources['old'])):
        raise ValueError('pre-upgrade inventory differs')
    copies = {}
    for key in dict.fromkeys((producer, 'new')):
        directory = root / ('unopened restore ' + key)
        restored = cli(key, 'restore-backup', archive, directory)
        before = inventory(directory)
        verified = cli('new', 'verify-restore', archive, directory)
        legacy = 'agent_framework/backup_inventory.py' not in sources[key]
        if (not verified['valid'] or verified['legacy_receipt'] != legacy
                or verified['source_files'] != manifest['files'] or inventory(directory) != before
                or verified['leases_cleared'] != restored['leases_cleared']
                or any(verified['files'][name]['sha256'] != before[name] for name in manifest['files'])):
            raise ValueError('offline restore verification differs during upgrade')
        copies[key] = {'legacy_receipt': legacy, 'verified_read_only': True, 'files': verified['files']}
    if sha256(archive) != digest or copies[producer]['files'] != copies['new']['files']:
        raise ValueError('archive or database bytes changed across installations')
    return {'producer': producer, 'archive_sha256': digest, 'inventory': summary, 'restores': copies}


def verify(old_artifact, new_artifact, wheelhouse, report_path):
    old_artifact=old_artifact.resolve();new_artifact=new_artifact.resolve();wheelhouse=wheelhouse.resolve()
    if report_path.exists():raise FileExistsError('upgrade report already exists')
    with tempfile.TemporaryDirectory(prefix='agent-upgrade-',dir='/private/tmp') as temporary:
        root=Path(temporary);caller=root/'caller';caller.mkdir()
        env={k:v for k,v in os.environ.items() if not k.startswith(('PIP_', 'PYTHON'))}
        env.update(PYTHON=sys.executable,PIP_NO_INDEX='1',PIP_FIND_LINKS=wheelhouse.as_uri(),
            PIP_CONFIG_FILE=os.devnull,PIP_DISABLE_PIP_VERSION_CHECK='1',PIP_NO_CACHE_DIR='1',
            AGENT_TENANT='delivery-tenant',AGENT_PRINCIPAL='delivery-user')
        bundles={};versions={};sources={};environments={}
        for key, artifact in [('old',old_artifact),('new',new_artifact)]:
            bundle=extract_bundle(artifact,root/key);wheel,version,source=verify_bundle(bundle)
            bundles[key]=bundle;versions[key]=version;sources[key]=source
            environments[key]=env|{'AGENT_VENV_DIR':str(root/(key+'-venv'))}
            result=subprocess.run(['sh',str(bundle/'scripts/install.sh')],cwd=caller,env=environments[key],
                capture_output=True,text=True,timeout=90)
            if result.returncode:raise RuntimeError(key+' install failed: '+result.stdout+result.stderr)
        with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        base=f'http://127.0.0.1:{port}';process=None;session=None;current_env=None
        log_path=root/'server.log';data=root/'data';backup=root/'before-upgrade';rollback=root/'rollback'
        with log_path.open('w') as log:
            def start(key, directory):
                nonlocal process,session,current_env
                current_env=environments[key]|{'AGENT_DATA_DIR':str(directory),'AGENT_PORT':str(port)}
                process=subprocess.Popen(['sh',str(bundles[key]/'scripts/start.sh')],cwd=caller,env=current_env,stdout=log,stderr=subprocess.STDOUT)
                deadline=time.monotonic()+15
                while True:
                    if process.poll() is not None:raise RuntimeError(log_path.read_text())
                    try:
                        with urlopen(base+'/api/session',timeout=.5) as response:session=json.load(response)
                        break
                    except OSError:
                        if time.monotonic()>deadline:raise RuntimeError('upgrade startup timeout: '+log_path.read_text())
                        time.sleep(.05)
                if session['version']!=versions[key] or session['tenant']!='delivery-tenant':raise ValueError('wrong installed version or tenant')
            def stop():
                if not stop_server(process):raise RuntimeError('upgrade server did not stop gracefully')
            def api(path, payload=None):
                headers={'X-Agent-Workspace':session['workspace']['id']}
                route=path.split('?')[0]
                if route.startswith(('/api/reply-lists','/api/task-reminders','/api/task-shelf')) or route.endswith(('/history','/usage','/citation-source','/reminder','/queue')) or '/queue/' in route or route in ('/api/prompt-templates','/api/reply-library','/api/reply-inbox','/api/attention','/api/workspace-schedule'):
                    headers['X-Agent-Token']=session['csrf_token']
                if payload is not None:headers.update({'Content-Type':'application/json','X-Agent-Token':session['csrf_token']})
                with urlopen(Request(base+path,data=None if payload is None else json.dumps(payload).encode(),headers=headers),timeout=10) as response:
                    return json.load(response)
            def settled(path,status):
                deadline=time.monotonic()+30
                while True:
                    detail=api(path)
                    if detail['run']['status']==status and not(detail.get('job') or {}).get('active') and not detail.get('queue'):return detail
                    if time.monotonic()>deadline:raise ValueError('upgrade fixture did not settle: '+json.dumps(detail,ensure_ascii=False))
                    time.sleep(.05)
            def inventory(directory):
                return {str(p.relative_to(directory)):sha256(p) for p in directory.rglob('*') if p.is_file()}
            try:
                start('old',data)
                workspace=session['workspace']['id']
                definition=api('/api/agent-definition-default?domain=general-assistant@1.0.0')['definition']
                agent=api('/api/agents',{'name':'跨版本验收助手','description':'离线模拟','runtime':'mock','model':'builtin',
                    'options':{},'prompt':'按目标交付。','skills':[],'mcp_servers':[],'revision':0,'definition':definition})
                task=api('/api/tasks',{'goal':'升级前完成的普通任务','agent_id':agent['id'],'agent_revision':agent['revision'],
                    'request_id':'upgrade-original-task'})['run']['run_id']
                settled('/api/tasks/'+task,'SUCCEEDED')
                queues='agent_framework/task_queue.py' in sources['new']
                prior_queue=pause_task_queue(api,task) if queues and 'agent_framework/task_queue.py' in sources['old'] else None
                weekly=('agent_framework/webui/daily_week.js' in sources['new'] and
                        'agent_framework/workspace_scheduler.py' in sources['old'])
                dates=weekly and 'agent_framework/webui/daily_dates.js' in sources['new']
                if weekly:
                    original=schedule_fixture(agent)
                    if 'agent_framework/webui/daily_week.js' in sources['old']:
                        original['tasks'][0]['weekdays']=[1,3,5]
                    legacy_schedule=api('/api/workspace-schedule',original)
                    if legacy_schedule!={**original,'revision':1}:
                        raise ValueError('unexpected pre-upgrade schedule')
                def mark(identity):
                    api('/api/tasks/'+identity+'/reply-marks',{'number':1,'run_id':identity,'revision':0,'marked':True})
                collections='agent_framework/webui/reply_collection.js' in sources['new']
                reading='agent_framework/webui/reply_reading.js' in sources['new']
                lists='agent_framework/reply_lists.py' in sources['new']
                list_history='agent_framework/reply_list_history.py' in sources['new']
                reminders='agent_framework/task_reminders.py' in sources['new']
                has_prior=reminders and 'agent_framework/task_reminders.py' in sources['old']
                prior_reminder=save_reminder(api,task) if has_prior else None
                batches=reminders and 'agent_framework/reminder_batch.py' in sources['new']
                prior_batches=[]
                if batches and prior_reminder and 'agent_framework/reminder_batch.py' in sources['old']:
                    prior_reminder,prior_batch=change_reminder_batch(api,prior_reminder)
                    prior_batches.append(prior_batch)
                shelf='agent_framework/task_shelf.py' in sources['new']
                prior_shelf=save_task_shelf(api,[]) if shelf and 'agent_framework/task_shelf.py' in sources['old'] else []
                prior_list=None
                old_marks=None
                if collections and 'agent_framework/reply_library.py' in sources['old']:
                    mark(task)
                    old_marks=api('/api/reply-library')
                    if [row['task_id'] for row in old_marks['items']]!=[task]:
                        raise ValueError('pre-upgrade mark is missing')
                    if lists and 'agent_framework/reply_lists.py' in sources['old']:
                        original=old_marks['items'][0]
                        prior_list=save_reply_list(api,[{k:original[k] for k in ('task_id','number','run_id','revision','checkpoint_version')}])
                business=api('/api/runs',{'runtime':'mock','start':True})['run']['run_id']
                settled('/api/runs/'+business,'SUCCEEDED')
                definition=api('/api/agent-definition-default?domain=change-assessment@2.0.0')['definition']
                flow_agent=api('/api/agents',{'name':'跨版本工作流助手','description':'离线模拟','runtime':'mock','model':'builtin',
                    'options':{},'prompt':'核对模拟变更。','skills':[],'mcp_servers':[],'revision':0,'definition':definition})
                workflow=api('/api/workflows',{'name':'跨版本等待授权流程','description':'升级不应自动授权','revision':0,
                    'nodes':[{'id':'review','name':'核对提案','agent_id':flow_agent['id'],'agent_revision':flow_agent['revision'],
                    'goal':'评估模拟变更并准备草稿','depends_on':[]}]})
                flow=api('/api/workflows/'+workflow['id']+'/start',{'revision':workflow['revision'],'request_id':'upgrade-original-flow',
                    'change_id':'upgrade-change','grant':False,'max_wall_seconds':3600})['run']['id']
                settled('/api/workflow-runs/'+flow,'WAITING_AUTH')
                draft=api('/api/task-draft',{'revision':0,'draft':{'goal':'升级前未提交的草稿','agent_id':agent['id']}})
                task_ids=[task,business]
                trace='agent_framework/asset_usage.py' in sources['new']
                inspect_source=trace and 'agent_framework/citation_source.py' in sources['new']
                if trace:
                    usage_path,answer,citation_count,old_source=prior_asset_use(api,settled)
                    task_ids.append(answer)
                def snapshot():
                    details={}
                    for identity in task_ids:
                        d=api('/api/runs/'+identity)
                        details[identity]={'run':d['run'],'external':d['external']}
                    d=api('/api/workflow-runs/'+flow)
                    child=api('/api/runs/'+d['run']['nodes']['review']['run_id'])
                    return {'workspace':session['workspace'],'agents':api('/api/agents')['agents'],
                        'draft':api('/api/task-draft'),'workflow':api('/api/workflows/'+workflow['id']),
                        'flow':{'run':d['run'],'events':d['events']},'child':{'run':child['run'],'external':child['external']},'tasks':details}
                inbox='agent_framework/reply_inbox.py' in sources['new']
                old_inbox=None
                if inbox and 'agent_framework/reply_inbox.py' in sources['old']:
                    old_inbox=check_inbox_read(api,task)
                reader='agent_framework/webui/inbox_reader.js' in sources['new']
                bookmarks='agent_framework/webui/inbox_marks.js' in sources['new']
                prior_bookmarks='agent_framework/webui/inbox_marks.js' in sources['old']
                old_previews=None
                if reader and 'agent_framework/webui/inbox_reader.js' in sources['old']:
                    old_previews=check_inbox_preview(api,task_ids,withdrawn=answer if trace else None,marks=prior_bookmarks)
                compare='agent_framework/webui/library_compare.js' in sources['new']
                if compare:
                    history_path,prior_history,asset_revision=create_asset_history(api)
                baseline=snapshot()
                if len(baseline['tasks'][business]['external']['drafts'])!=1 or baseline['child']['external']['drafts']:
                    raise ValueError('upgrade baseline simulated writes differ')
                stop();shutil.copytree(data,backup);backup_hashes=inventory(backup)
                if inventory(data)!=backup_hashes:raise ValueError('stopped full-directory backup differs')
                archive_checks = None
                if 'agent_framework/backup_inventory.py' in sources['new']:
                    archive_checks = check_archive_upgrade(root, backup, sources, environments, inventory)
                start('new',data);preserved(snapshot(),baseline)
                if prior_queue:check_task_queue(api,prior_queue)
                if trace:
                    prior_use=check_prior_asset_use(api,usage_path,answer,citation_count)
                if inspect_source:
                    original_answer=baseline['tasks'][answer]['run']
                    checked_source=check_prior_source(api,original_answer,old_source)
                if compare:
                    preserved(api(history_path),prior_history,'migrated asset history')
                    updated_history=append_asset_revision(api,history_path,prior_history,asset_revision)
                if session['workspace']['id']!=workspace:raise ValueError('upgrade lost workspace')
                if old_marks:preserved(api('/api/reply-library'),old_marks,'existing marks')
                if lists:check_saved_list(api,prior_list)
                if list_history and prior_list:check_list_history(api,prior_list,None)
                if shelf:current_shelf=save_task_shelf(api,prior_shelf)
                if reminders:
                    check_reminder(api,prior_reminder)
                    if prior_batches:check_reminder_receipts(api,prior_reminder,prior_batches)
                    original_reminder=prior_reminder or save_reminder(api,task)
                    reminder=save_reminder(api,task,original_reminder)
                    if batches:
                        shifted,batch=change_reminder_batch(api,reminder)
                if inbox:
                    migrated=api('/api/reply-inbox?status=all')
                    if old_inbox:
                        preserved(migrated,old_inbox,'existing reading state')
                    elif (migrated['unread_count']!=0 or {i['run_id'] for i in migrated['items']}!=set(task_ids)
                            or any(not i['read'] or i['received_at'] is not None for i in migrated['items'])):
                        raise ValueError('historical replies should start read, with unknown arrival times')
                if reader:
                    previews=check_inbox_preview(api,task_ids,withdrawn=answer if trace else None,marks=bookmarks)
                    if old_previews is not None and previews!=old_previews:
                        raise ValueError('reinstallation changed existing inbox previews')
                if weekly:
                    check_weekly_schedule(api,legacy_schedule)
                    schedule={**legacy_schedule,'tasks':[{**legacy_schedule['tasks'][0],'weekdays':[1,5]}]}
                    if dates:add_schedule_exceptions(api,schedule)
                    updated_schedule=api('/api/workspace-schedule',schedule)
                    if updated_schedule!={**schedule,'revision':2}:raise ValueError('upgraded schedule edit failed')
                    check_weekly_schedule(api,updated_schedule)
                # The personal catalog is added to the existing control database.
                # It must start empty even when a task draft already exists.
                saved_prompt=None
                if 'agent_framework/prompt_templates.py' in sources['new']:
                    if api('/api/prompt-templates')!={'items':[]}:
                        raise ValueError('upgrade populated the personal prompt list')
                    prompt={'id':'pt-00112233-4455-4677-8899-aabbccddeeff','revision':0,
                            'title':'验收安排','body':'列出 {{项目}} 的验收安排。\n'}
                    saved_prompt=api('/api/prompt-templates',prompt)['item']
                    if saved_prompt!={**prompt,'revision':1,'updated_at':saved_prompt['updated_at']}:
                        raise ValueError('upgrade changed prompt contents')
                # A new task proves that migrated data is writable, not merely readable.
                payload={'goal':'升级后创建并完成的任务','agent_id':agent['id'],
                    'agent_revision':agent['revision'],'request_id':'upgrade-new-task'}
                quotes='agent_framework/reply_references.py' in sources['new']
                if quotes:
                    source_quotes,passage=check_reply_quotes(api,task,business)
                    payload['goal']+='\n\n'+passage['reference']
                    payload['source_run_id']=business
                new_task=api('/api/tasks',payload)['run']['run_id']
                delivered=settled('/api/tasks/'+new_task,'SUCCEEDED')
                if queues:new_queue=pause_task_queue(api,new_task)
                if quotes:
                    def check_reference():
                        found=api('/api/tasks/'+new_task+'/reply-references',{'number':1,'run_id':new_task})
                        if found!={'task_id':new_task,'run_id':new_task,'number':1,'items':[passage]}:
                            raise ValueError('reference differs from the pre-upgrade selection')
                    check_reference()
                    if not any(m.get('reply_references')==[passage['reference']] and m.get('conversation_sources')
                               for m in delivered['context_manifests']):
                        raise ValueError('new task did not receive the selected source')
                if inbox:
                    current=api('/api/reply-inbox')
                    if (current['unread_count']!=migrated['unread_count']+1 or
                            [item['run_id'] for item in current['items']]!=[new_task]+
                            [item['run_id'] for item in migrated['items'] if not item['read']]):
                        raise ValueError('unexpected new replies after migration')
                    updated_inbox=check_inbox_read(api,new_task)
                if reader:
                    previews.update(check_inbox_preview(api,[new_task],marks=bookmarks))
                if collections:
                    if not old_marks:mark(task)
                    if bookmarks:
                        add_inbox_mark(api,new_task)
                        marked=check_inbox_marks(api)
                        if not all(marked[key]['marked'] for key in (new_task,task)):
                            raise ValueError('missing new or original bookmark')
                    else:mark(new_task)
                    request,document=check_reply_collection(api,[task,new_task])
                    if reading:reading_documents=check_reading_export(api,request)
                    if lists:saved_list=save_reply_list(api,request['items'],prior_list)
                    if list_history:check_list_history(api,saved_list,prior_list)
                preserved(snapshot(),baseline)
                stop();upgraded_hashes=inventory(data)
                # Rollback restores the complete old snapshot; newer data stays intact.
                shutil.copytree(backup,rollback)
                if inventory(rollback)!=backup_hashes:raise ValueError('rollback copy differs')
                start('old',rollback);preserved(snapshot(),baseline)
                if prior_queue:check_task_queue(api,prior_queue)
                if compare and api(history_path)!=prior_history:raise ValueError('rollback changed original asset history')
                if weekly and api('/api/workspace-schedule')['settings']!=legacy_schedule:
                    raise ValueError('rollback changed the original daily schedule')
                if old_marks and api('/api/reply-library')!=old_marks:raise ValueError('rollback changed original marks')
                if prior_list:check_saved_list(api,prior_list)
                if prior_reminder:check_reminder(api,prior_reminder)
                if prior_batches:check_reminder_receipts(api,prior_reminder,prior_batches)
                if prior_shelf:check_task_shelf(api,prior_shelf)
                if old_inbox and api('/api/reply-inbox?status=all')!=old_inbox:
                    raise ValueError('rollback changed original reading state')
                if old_previews is not None and check_inbox_preview(api,task_ids,withdrawn=answer if trace else None,marks=prior_bookmarks)!=old_previews:
                    raise ValueError('rollback changed original inbox previews')
                run_ids={item['run_id'] for item in api('/api/runs')['runs']}
                if new_task in run_ids:raise ValueError('rollback accidentally used upgraded data')
                stop()
                if inventory(data)!=upgraded_hashes or inventory(backup)!=backup_hashes:
                    raise ValueError('rollback changed upgraded data or original backup')
                # Reopen the same migrated store to check migration repeatability.
                start('new',data);preserved(snapshot(),baseline);settled('/api/tasks/'+new_task,'SUCCEEDED')
                if prior_queue:check_task_queue(api,prior_queue)
                if queues:check_task_queue(api,new_queue)
                if trace and check_prior_asset_use(api,usage_path,answer,citation_count)!=prior_use:
                    raise ValueError('restart changed usage records for a withdrawn version')
                if inspect_source and check_prior_source(api,original_answer,old_source)!=checked_source:
                    raise ValueError('restart changed the original document or its quoted passage')
                if compare and api(history_path)!=updated_history:raise ValueError('restart changed upgraded asset history')
                if weekly:check_weekly_schedule(api,updated_schedule)
                if inbox and api('/api/reply-inbox?status=all')!=updated_inbox:
                    raise ValueError('reopening the upgraded store changed the inbox')
                if bookmarks and check_inbox_marks(api)!=marked:
                    raise ValueError('restart changed inbox bookmarks')
                if reader and check_inbox_preview(api,[*task_ids,new_task],withdrawn=answer if trace else None,marks=bookmarks)!=previews:
                    raise ValueError('restart changed migrated or newly created inbox previews')
                if quotes:
                    if check_reply_quotes(api,task,business)!=(source_quotes,passage):
                        raise ValueError('reopening the upgraded store changed reply sources')
                    check_reference()
                if saved_prompt and api('/api/prompt-templates')!={'items':[saved_prompt]}:
                    raise ValueError('reopening the upgraded store changed the personal prompt')
                if collections and api('/api/reply-library/excerpt',request)!=document:
                    raise ValueError('reopening the upgraded store changed the combined preview')
                if reading and check_reading_export(api,request)!=reading_documents:
                    raise ValueError('reading export changed on restart')
                if lists:check_saved_list(api,saved_list)
                if list_history:check_list_history(api,saved_list,prior_list)
                if batches:
                    check_reminder_receipts(api,shifted,prior_batches+[batch])
                    reminder,undo=change_reminder_batch(api,shifted,original=batch)
                    check_reminder_receipts(api,reminder,prior_batches+[batch,undo])
                if reminders:check_reminder(api,reminder)
                if shelf:check_task_shelf(api,current_shelf)
                stepped=[]
                if session.get('task_queue_step'):
                    if prior_queue:stepped.append(take_queue_step(api,prior_queue))
                    stepped.append(take_queue_step(api,new_queue))
                    stop()
                    start('new',data)
                    for result in stepped:check_queue_step(api,result)
                    if batches:check_reminder_receipts(api,reminder,prior_batches+[batch,undo])
                    if inventory(backup)!=backup_hashes:raise ValueError('queue steps changed rollback backup')
                stop()
                report={'verified_at':datetime.now(timezone.utc).isoformat(),'from_version':versions['old'],'to_version':versions['new'],
                    'old_artifact':str(old_artifact),'old_sha256':sha256(old_artifact),'new_artifact':str(new_artifact),'new_sha256':sha256(new_artifact),
                    'offline_install':True,'actual_bundle_launchers':True,'upgrade_same_data_directory':True,
                    'old_records_preserved':True,'new_task_completed':new_task,'second_new_version_start':True,
                    'rollback':'old-version-with-complete-pre-upgrade-directory-copy',
                    'backup_unchanged':True,'upgraded_data_preserved_during_rollback':True,
                    'waiting_workflow_not_authorized':True,'original_simulated_drafts':1,'baseline':baseline,
                    'backup_sha256':backup_hashes,'test_data':'temporary-isolated-directories','external_model_calls':0}
                if archive_checks:
                    report['archive_upgrade'] = archive_checks
                if reminders:
                    report['task_reminders']={'original_task':task,'prior_revision':prior_reminder['reminder']['revision'] if prior_reminder else 0,
                                              'revision':reminder['reminder']['revision'],'due_after_restart':True}
                if batches:
                    report['reminder_batch']={'prior_receipts':len(prior_batches),'undo_after_restart':True,
                        'records':prior_batches+[batch,undo],'final':reminder}
                if saved_prompt:report['personal_prompt_created_and_preserved_after_upgrade']=True
                if queues:
                    report['task_queue']={'before':int(bool(prior_queue)),'after':1+int(bool(prior_queue)),
                                          'paused_after_restart':True,'receipt_replayed':True}
                if stepped:
                    report['task_queue_step']={'tasks':[r[0] for r in stepped],
                        'remaining':[len(r[2]['queued']) for r in stepped],'replay_after_restart':True}
                if shelf:
                    report['task_shelf']={'before':len(prior_shelf),'after':len(current_shelf),
                                          'receipts_replayed':True,'active_draft_preserved':True}
                if reading:
                    report['reading_export']={'tasks':[item['task_id'] for item in request['items']],
                                              'source_modes':[doc['sources'] for doc in reading_documents],
                                              'preserved_on_restart':True}
                if quotes:report['reply_selection_from_existing_run_after_upgrade_and_restart']=True
                if inbox:
                    report['reading_state_after_upgrade_and_restart']=True
                    report['historical_replies_migrated_as_read']=not old_inbox
                if reader:
                    report['inbox_preview_read_only_after_upgrade_and_restart']=True
                if bookmarks:
                    report['inbox_marks_after_upgrade_and_restart']=True
                if weekly:
                    report['legacy_daily_and_edited_weekly_schedule_preserved']=True
                    report['rollback_preserved_original_daily_schedule']=True
                    report['original_schedule_weekdays']=legacy_schedule['tasks'][0].get('weekdays','daily')
                    if dates:report['skip_and_extra_dates_after_upgrade_and_restart']=True
                if collections:
                    report['combined_replies_from_old_and_new_tasks']=True
                    report['pre_upgrade_mark_preserved_and_verified_on_rollback']=True if old_marks else None
                if lists:
                    if list_history:
                        report['reply_list_history']={'previous_versions':int(bool(prior_list)),'checked_after_restart':True}
                    report['saved_reply_list']={'preserved_on_restart':True,'prior_revision':prior_list['revision'] if prior_list else 0,
                                                'revision':saved_list['revision'],'ordered_runs':[r['run_id'] for r in saved_list['items']]}
                if trace:
                    report['asset_usage']={'prior_run':answer,'prior_citations':citation_count,
                        'verified_kinds':prior_use['items'][0]['kinds'],'withdrawn_before_upgrade':True,
                        'restart_preserved_usage':True,'rollback_preserved_run':True}
                if inspect_source:
                    report['citation_source']={'prior_run':answer,'asset_ref':checked_source['asset_ref'],
                        'quote_length':len(checked_source['quote']),'source_length':len(checked_source['text']),
                        'withdrawn_before_upgrade':True,'exact_original_and_metadata':True,'restart_preserved_source':True}
                if compare:
                    report['asset_history']={'original_revisions':len(prior_history['versions']),
                        'upgraded_revisions':len(updated_history['versions']),'upgrade_preserved_audit':True,
                        'save_replayed_exactly_once':True,'rollback_restored_original_history':True,'restart_preserved_revision':True}
                with report_path.open('x') as output:json.dump(report,output,ensure_ascii=False,indent=2);output.write('\n')
                return report
            finally:
                if process is not None and process.poll() is None:stop_server(process)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old_artifact',type=Path);parser.add_argument('new_artifact',type=Path)
    parser.add_argument('--wheelhouse',type=Path,required=True);parser.add_argument('--report',type=Path,required=True)
    args=parser.parse_args()
    report=verify(args.old_artifact,args.new_artifact,args.wheelhouse,args.report)
    print(json.dumps({key:value for key,value in report.items() if key not in ('baseline','backup_sha256')},ensure_ascii=False,indent=2))


if __name__=='__main__':main()
