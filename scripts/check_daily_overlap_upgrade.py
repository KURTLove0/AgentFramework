"""Exercise real process loss, lease expiry and concurrent recovery on two offline installs."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_daily_archive_upgrade import digest, require, run, server
from check_daily_progress_upgrade import install, sandbox
from verify_release import sha256, wheel_manifest

# The worker exits without finally/close. Nothing edits a lease or a receipt.
# Its only data is a fresh mock workspace under the temporary sandbox.
SETUP = """
import json, os, sys
from datetime import datetime, timezone
from unittest.mock import patch
from agent_framework.definitions import default_definition
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler, tick

app = Application(sys.argv[1], 'delivery-tenant', principal='delivery-user')
service = WorkspaceScheduler(app)
when = datetime(2024, 2, 29, 12, tzinfo=timezone.utc).timestamp()
"""
SEED = SETUP + """
profile = app.save_agent(dict(name='交接记录员', revision=0, description='临时验证', runtime='mock',
    model='', options={}, prompt='核对记录。', skills=[], mcp_servers=[],
    definition=default_definition(domain_ref='general-assistant@1.0.0')))
task = dict(agent_id=profile['id'], agent_revision=profile['revision'], goal='核对交接记录',
            execution_mode='conversation', change_id='first', grant=False, consent=False, mcp_consent=False)
service.save(dict(service.settings(), timezone='UTC', enabled=True, auto_start=True,
                  tasks=[task, dict(task, change_id='second')]))
start = Application.start_task

def finish(identity):
    result = app.runtime().run(identity, app.tenant)
    if result['status'] != 'SUCCEEDED':
        raise ValueError('Mock run failed')
    print(json.dumps(dict(workspace=app.workspace['id'], run=identity)), flush=True)
    os._exit(86)

def before_link(current, data, **options):
    start(current, data, **options)
    finish(options['run_id'])

if sys.argv[2] == 'before_link':
    with patch.object(Application, 'start_task', before_link):
        tick(app, when)
else:
    with patch.object(Application, 'schedule', lambda current, identity: finish(identity)):
        tick(app, when)
raise RuntimeError('Crash point was not reached')
"""
RECOVER = SETUP + """
try:
    tick(app, when)
    print(json.dumps(service.plans()[0]['dispatch']['state']))
finally:
    app.close()
"""
DISABLE = SETUP + """
try:
    service.save(dict(service.settings(),enabled=False))
finally:
    app.close()
"""


def snapshot(data):
    with closing(sqlite3.connect((data / 'runtime.sqlite3').as_uri() + '?mode=ro', uri=True)) as db:
        (payload, owner, lease), = db.execute('SELECT data,owner,lease_until FROM workspace_daily_plans')
        (identity, status), = db.execute("SELECT id,json_extract(state,'$.status') FROM runs")
        require(status == 'SUCCEEDED', 'Unexpected run status')
        records = {}
        for name in ('runs', 'events', 'task_conversations', 'task_conversation_turns'):
            records[name] = digest(db.execute(f'SELECT * FROM {name} ORDER BY rowid').fetchall())
    return json.loads(payload), identity, records, owner, lease


def verify(old, new, wheelhouse):
    builds, interpreters, cases = {}, {}, {}
    with sandbox() as (root, env):
        for key, wheel in [('old', old), ('new', new)]:
            _, manifest = wheel_manifest(wheel)
            require(('agent_framework/webui/daily_overlap.js' in manifest) == (key == 'new'),
                    'Expected a preceding release and an overlap-enabled release')
            home = root / key
            home.mkdir()
            interpreters[key], builds[key] = install('new', wheel, wheelhouse, dict(env, HOME=str(home)))
        python = interpreters['new']
        for build in ['old', 'new']:
            for point in ['before_link', 'after_link']:
                name = build + '_' + point
                data = root / name
                child = subprocess.run([interpreters[build], '-I', '-B', '-c', SEED, data, point],
                                       cwd=root, env=env, capture_output=True, text=True, timeout=60)
                require(child.returncode == 86, 'Expected interrupted mock process. ' + child.stderr)
                fixture = json.loads(child.stdout)
                plan, identity, records, owner, lease = before = snapshot(data)
                require(identity == fixture['run'] and owner and lease > time.time()
                        and plan['dispatch']['state'] == 'PENDING', 'Missing live dispatch claim')
                source, duplicate = plan['items']
                require(source['run_id'] == (identity if point == 'after_link' else None), 'Wrong exit point')
                require(duplicate['status'] == ('SKIPPED' if build == 'new' else 'READY'), 'Unexpected decision')
                require(json.loads(run(python, env, '-c', RECOVER, data)) == 'PENDING'
                        and snapshot(data) == before, 'Unexpired claim changed')
                cases[name] = dict(**fixture, plan=plan['id'], records=records, lease=lease,
                                   original_statuses=[i['status'] for i in plan['items']])
                print('Protected unexpired claim', name, flush=True)
        delay = max(case['lease'] for case in cases.values()) - time.time() + .1
        require(0 < delay < 125, 'Unexpected lease duration')
        print(f'Waiting {delay:.1f}s for genuine lease expiry', flush=True)
        time.sleep(delay)

        for name, case in cases.items():
            data, identity = root / name, case['run']
            with ThreadPoolExecutor(max_workers=2) as pool:
                workers = [pool.submit(run, python, env, '-c', RECOVER, data) for _ in range(2)]
                case['worker_states'] = [json.loads(w.result()) for w in workers]
            plan, actual, records, owner, lease = after = snapshot(data)
            require(actual == identity and records == case['records'] and not owner and not lease
                    and plan['dispatch']['state'] == 'COMPLETE', 'Recovery changed committed task')
            source, duplicate = plan['items']
            require(source['run_id'] == identity and source['status'] == 'DISPATCHED'
                    and duplicate['status'] == 'SKIPPED' and duplicate.get('existing_run_id') == identity
                    and not duplicate['run_id'] and not duplicate.get('reuse_item_id'), 'Wrong recovery links')
            run(python, env, '-c', RECOVER, data)
            require(snapshot(data) == after, 'Repeated tick changed committed state')
            run(python, env, '-c', DISABLE, data)
            with server(python, data, env, builds['new']['version']) as read:
                report = read(case['workspace'], '/api/daily-plan-report', start=plan['day'], end=plan['day'])
                progress = read(case['workspace'], '/api/daily-plans/' + case['plan'] + '/progress')
                review = read(case['workspace'], '/api/daily-plans/' + case['plan'] + '/preview')
                require([r['action'] for r in review['items']] == ['EXISTING', 'DUPLICATE']
                        and all(r['run_id'] == identity for r in review['items']), 'Review lost links')
                for packet in (report, progress):
                    task, = packet['tasks']
                    require(task['run_id'] == identity and task['status'] == 'SUCCEEDED', 'Unexpected progress')
            require(snapshot(data) == after, 'Service restart changed task or plan')
            case.update(final_statuses=[i['status'] for i in plan['items']], dispatch='COMPLETE',
                        linked_runs=1, unchanged_tables=list(records), report_and_progress_verified=True)
            print('Recovered and rechecked', name, flush=True)
    return dict(builds=builds, cases=cases, lease_wait_seconds=delay, errors=[],
                driver_sha256=sha256(Path(__file__)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old', type=Path)
    parser.add_argument('new', type=Path)
    parser.add_argument('--wheelhouse', required=True, type=Path)
    parser.add_argument('--report', required=True, type=Path)
    args = parser.parse_args()
    if args.report.exists() or not args.report.parent.is_dir():
        parser.error('Choose an unused path in an existing directory')
    result = verify(args.old, args.new, args.wheelhouse)
    with args.report.open('x', encoding='utf-8') as handle:
        json.dump(result, handle, ensure_ascii=False, indent=2)
        handle.write('\n')
    print('report=' + str(args.report))
