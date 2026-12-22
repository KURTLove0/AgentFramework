"""Read existing daily decisions and live task progress across an offline wheel upgrade."""
import argparse
from contextlib import closing, contextmanager
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_daily_archive_upgrade import digest, require, run, server
from verify_release import ROOT, check_restored_copy, sha256, wheel_manifest


# Run only under the old installation. The public scheduler creates all links.
# Execute the mock follow-up synchronously so the fixture has no worker races.
SEED = """
from datetime import datetime, timezone
import json, sys
from unittest.mock import patch
from uuid import uuid4
from agent_framework import task_queue
from agent_framework.definitions import default_definition
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler

app = Application(sys.argv[1], 'delivery-tenant', principal='delivery-user')
service = WorkspaceScheduler(app)
thread = TaskConversations(app, app.control_store)

def finish(identity):
    if app.runtime().run(identity, app.tenant)['status'] != 'SUCCEEDED':
        raise ValueError('Old mock execution failed')

def start(task, request):
    data = {key: task[key] for key in ('agent_id', 'agent_revision', 'goal')}
    return app.start_task(dict(data, request_id=request), start=False)['submission']['run_id']

def header(identity):
    view = thread.view(identity, live=False)
    active = next(t for t in view['turns'] if t['run_id'] == view['active_run_id'])
    return dict(run_id=identity, root_status=view['turns'][0]['status'], status=view['status'],
                active_run_id=view['active_run_id'], turn=active['number'], queued_count=view['queued_count'],
                queue_paused=view['queue_paused'], archived=view['archive']['archived'],
                name=view['task_name']['name'], updated_at=view['updated_at'])

try:
    agent = app.save_agent(dict(name='盘点员', revision=0, description='检查交接记录', runtime='mock',
        model='', options={}, prompt='核对库存。', skills=[], mcp_servers=[],
        definition=default_definition(domain_ref='general-assistant@1.0.0')))
    task = dict(agent_id=agent['id'], agent_revision=agent['revision'], goal='核对旧批次到货记录',
                execution_mode='conversation', change_id='receipts', grant=False, consent=False, mcp_consent=False)
    existing = dict(task, goal='复核已登记的调拨单', change_id='transfers')
    reused = start(existing, 'transfer')
    pending = start(dict(task, goal='另行盘点出库数量'), 'outgoing')
    service.save(dict(service.settings(), enabled=False, auto_start=False, timezone='UTC',
                      tasks=[task, dict(task, change_id='second-receipt'), existing]))
    plan = service.generate(datetime(2024, 2, 29, 12, tzinfo=timezone.utc).timestamp())
    review = service.preview(plan['id'])
    receipt = service.dispatch(plan['id'], expected_revision=plan['schedule_revision'], preview_id=review['preview_id'])
    sent = receipt['items'][0]['run_id']
    for identity in (sent, reused, pending):
        finish(identity)
    with patch.object(app, 'schedule') as schedule:
        second = thread.append(sent, dict(revision=1, request_id='followup', content='补充核对 <交接单> 数量'))
        following = second['submission']['run_id']
        schedule.assert_called_once_with(following, automatic=True)
        finish(following)
    app.rename_task(sent, dict(name='交接复核 📋', revision=0))
    app.archive_task(sent, dict(archived=True, revision=thread.view(sent)['archive']['revision']))
    thread.register(thread.root(reused))
    task_queue.update(app, reused, dict(request_id=str(uuid4()), revision=1, paused=True))
    thread.append(reused, dict(revision=2, request_id='hold', content='待复核后再处理第二批'))
    if service.get(plan['id']) != receipt:
        raise ValueError('Task changes rewrote the original plan')
    print(json.dumps(dict(workspace=app.workspace['id'], plan=receipt,
                          tasks=[header(i) for i in (sent, reused, pending)])))
finally:
    app.close()
"""


@contextmanager
def sandbox():
    with tempfile.TemporaryDirectory(prefix='agent-progress-', dir='/private/tmp' if Path('/private/tmp').exists() else None) as tmp:
        root = Path(tmp).resolve()
        require(not root.is_relative_to(ROOT), 'Run outside the checkout')
        env = {'HOME': str(root), 'TMPDIR': str(root), 'PATH': os.environ['PATH'],
               'LANG': 'en_US.UTF-8', 'PIP_CONFIG_FILE': os.devnull, 'NO_PROXY': '*'}
        yield root, env


def install(key, wheel, wheelhouse, env):
    version, manifest = wheel_manifest(wheel)
    for file in ('agent_framework/daily_progress.py', 'agent_framework/webui/daily_progress.js'):
        require((file in manifest) == (key == 'new'), f'Unexpected {key} wheel feature set')
    prefix = Path(env['HOME']) / key
    run(sys.executable, env, '-m', 'venv', prefix)
    python = prefix / 'bin/python'
    run(python, env, '-m', 'pip', '--isolated', 'install', '--no-index', '--no-cache-dir',
        '--only-binary=:all:', '--find-links', wheelhouse.resolve(), wheel.resolve())
    probe = """import agent_framework, json, sys, yaml
print(json.dumps([sys.prefix, agent_framework.__file__, agent_framework.__version__, yaml.__file__, yaml.__version__]))
"""
    actual, entry, installed, yaml, dependency = json.loads(run(python, env, '-c', probe))
    require(Path(actual).resolve() == prefix and installed == version and dependency == '6.0.3'
            and all(Path(p).resolve().is_relative_to(prefix) for p in (entry, yaml)), 'Unexpected installation origin')
    site = Path(entry).resolve().parents[1]
    require(all(sha256(site / name) == checksum for name, checksum in manifest.items()), 'Installed files differ')
    return python, dict(sha256=sha256(wheel), version=version, yaml=dependency, files_verified=len(manifest))


def seed(python, env, data):
    fixture = json.loads(run(python, env, '-c', SEED, data))
    plan = fixture['plan']
    sent, reused, pending = fixture['tasks']
    require(plan['dispatch']['state'] == 'COMPLETE' and plan['day'] == '2024-02-29', 'Unexpected original receipt')
    require([(item['status'], item.get('run_id'), item.get('existing_run_id')) for item in plan['items']] == [
        ('DISPATCHED', sent['run_id'], None), ('SKIPPED', None, sent['run_id']), ('SKIPPED', None, reused['run_id'])],
        'Expected one dispatch and two forms of reuse')
    require([(r['run_id'], r['status']) for r in plan['pending_runs']] ==
            [(pending['run_id'], 'CREATED'), (reused['run_id'], 'CREATED')], 'Original pending order or status changed')
    require(sent['turn'] == 2 and sent['active_run_id'] != sent['run_id'] and sent['status'] == 'SUCCEEDED'
            and sent['archived'] and sent['name'] == '交接复核 📋', 'Old archived conversation was not created')
    require(reused['root_status'] == 'SUCCEEDED' and reused['status'] == 'QUEUE_PAUSED' and reused['queue_paused']
            and reused['queued_count'] == 1 and pending['status'] == 'SUCCEEDED', 'Unexpected pending task progress')
    return fixture


def snapshot(data):
    tables = ('workspace_schedules', 'workspace_daily_plans', 'runs', 'events', 'task_conversations',
              'task_conversation_turns', 'task_names', 'task_archives', 'task_queue_controls', 'task_queue_receipts')
    state = {}
    with closing(sqlite3.connect((data / 'runtime.sqlite3').as_uri() + '?mode=ro', uri=True)) as db:
        db.execute('BEGIN')
        for table in tables:
            rows = db.execute('SELECT * FROM ' + table + ' ORDER BY rowid').fetchall()
            state[table] = dict(count=len(rows), sha256=digest(rows))
    require(all(row['count'] for row in state.values()) and state['runs']['count'] == 4
            and state['task_conversation_turns']['count'] == 4, 'Missing fixture records or extra executions')
    return state


def check_service(read, fixture, upgraded):
    workspace, plan = fixture['workspace'], fixture['plan']
    path = '/api/daily-plans/' + plan['id']
    detail = read(workspace, path)
    expected = dict(plan, items=[dict(plan['items'][0], run_status='SUCCEEDED'), *plan['items'][1:]])
    require(detail == expected, 'Stored plan, pending snapshot or original execution status changed')
    require(read(workspace, '/api/workspace-schedule')['plans'] == [detail], 'Plan overview differs from receipt')
    summary = dict(detail_sha256=digest(detail), pending_sha256=digest(detail['pending_runs']),
                   decisions_sha256=digest(detail['items']))
    if not upgraded:
        try:
            read(workspace, path + '/progress')
        except HTTPError as exc:
            require(exc.code == 404, 'Unexpected progress error on the old service')
        else:
            raise ValueError('The old service unexpectedly exposes progress')
        return summary

    projection = {key: plan[key] for key in ('id', 'day', 'created_at', 'schedule_revision')}
    projection.update(dispatch_state=plan['dispatch']['state'], tasks=fixture['tasks'],
                      pending_ids=[row['run_id'] for row in plan['pending_runs']],
                      items=[{key: row.get(key) for key in ('id', 'status', 'run_id', 'existing_run_id')}
                             for row in plan['items']])
    for _ in range(2):
        actual = read(workspace, path + '/progress')
        require(actual == projection, 'Live projection differs from the preceding installation’s task details')
    require(read(workspace, path) == detail, 'Refreshing progress rewrote the original receipt')
    summary.update(progress_sha256=digest(actual), tasks=len(actual['tasks']),
                   statuses=[t['status'] for t in actual['tasks']], turns=[t['turn'] for t in actual['tasks']])
    return summary


def verify(old_wheel, new_wheel, wheelhouse):
    checks, builds, pythons, stages = [], {}, {}, {}
    with sandbox() as (root, env):
        for key, wheel in [('old', old_wheel), ('new', new_wheel)]:
            pythons[key], builds[key] = install(key, wheel, wheelhouse, env)
        data, backup, restored = root / 'original', root / 'backup.zip', root / 'restored'
        fixture = seed(pythons['old'], env, data)
        baseline = snapshot(data)
        checks.append('旧包实际派发一项任务，另两项分别复用本计划任务和生成时已有的待办')
        checks.append('旧包完成追问、改名和归档，另一个任务暂停排队，原始两项待办及派发决策保持不变')

        def exercise(label, key, folder):
            with server(pythons[key], folder, env, builds[key]['version']) as read:
                require(snapshot(folder) == baseline, 'Stored data changed before ' + label)
                result = check_service(read, fixture, key == 'new')
                require(snapshot(folder) == baseline, 'Service reads changed data on ' + label)
            require(snapshot(folder) == baseline, 'Stored data changed after ' + label)
            stages[label] = dict(build=key, records_sha256=digest(baseline), **result)

        exercise('original', 'old', data)
        checks.append('旧版详情与原始派发记录一致，进度接口尚未提供')
        exercise('upgraded', 'new', data)
        checks.append('新版直接读取原目录，两次查询均返回三项去重任务，与旧版任务详情逐字段一致')
        checks.append('首轮状态、后续执行编号和轮次、归档、名称、队列和更新时间均可核对')

        def cli(*args):
            return json.loads(run(pythons['new'], env, '-m', 'agent_framework', *args))

        def files():
            return {name: sha256(data / name) for name in ('runtime.sqlite3', 'mock-business.sqlite3')}

        source = files()
        created = cli('--data-dir', data, 'backup', backup)
        archive_hash = sha256(backup)
        inspected = cli('verify-backup', backup)
        copy = cli('restore-backup', backup, restored)
        require(all(item['valid'] for item in (created, inspected, copy))
                and created['files'] == inspected['files'] == copy['source_files'], 'Backup verification failed')
        verified = check_restored_copy(cli, backup, restored, inspected)
        exercise('restored', 'new', restored)
        checks.append('新版离线备份并恢复后再次读取，计划与任务进展均保持一致')
        exercise('rollback', 'old', restored)
        exercise('reupgraded', 'new', restored)
        require(stages['original'] == stages['rollback'] and
                stages['upgraded'] == stages['restored'] == stages['reupgraded'], 'Upgrade cycle changed projections')
        checks.append('旧版回退和再次升级均可读取原有记录，各版本读取结果与首次运行一致')
        require(files() == source and sha256(backup) == archive_hash, 'Source databases or backup changed')
        checks.append('五阶段启动、读取、停止前后，十张表的行数和内容校验值一致，源数据库与备份未被改写')
        return dict(checks=checks, builds=builds, records=baseline, stages=stages, source_sha256=source,
                    backup_sha256=archive_hash, verified_copy=verified, driver_sha256=sha256(Path(__file__)), errors=[])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old_wheel', type=Path)
    parser.add_argument('new_wheel', type=Path)
    parser.add_argument('--wheelhouse', type=Path, required=True)
    parser.add_argument('--report', type=Path, help='Write JSON to a new file. Omit to print the report.')
    args = parser.parse_args()
    if args.report and (args.report.exists() or not args.report.parent.is_dir()):
        parser.error('Choose a new report file in an existing directory')
    report = verify(args.old_wheel, args.new_wheel, args.wheelhouse)
    output = json.dumps(report, ensure_ascii=False, indent=2)
    if not args.report:
        print(output)
        return
    with args.report.open('x', encoding='utf-8') as stream:
        stream.write(output + '\n')
    for check in report['checks']:
        print('PASS', check)
    print('report=' + str(args.report))


if __name__ == '__main__':
    main()
