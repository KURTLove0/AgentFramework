"""Verify old plan history through an offline wheel upgrade, restore and rollback."""
import argparse
from contextlib import closing, contextmanager
from datetime import date, timedelta
import hashlib
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_release import ROOT, check_restored_copy, sha256, stop_server, wait_for_session, wheel_manifest


# Executed only by the preceding wheel's Python in an empty working directory.
# Use the real generator/dispatcher and local calendar dates, never SQL inserts.
SEED = """
from datetime import date,datetime,time,timedelta
import json,sys
from unittest.mock import patch
from zoneinfo import ZoneInfo
from agent_framework.definitions import default_definition
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler

app=Application(sys.argv[1], 'delivery-tenant', principal='delivery-user')
def configure(service, name, goal, zone):
    agent=service.app.save_agent(dict(name=name, revision=0, description='临时盘点',
        runtime='mock', model='', options={}, prompt='复核票据。', skills=[], mcp_servers=[],
        definition=default_definition(domain_ref='general-assistant@1.0.0')))
    task=dict(agent_id=agent['id'], agent_revision=agent['revision'], goal=goal,
        execution_mode='conversation', change_id='inventory', grant=False, consent=False, mcp_consent=False)
    service.save(dict(service.settings(), tasks=[task], timezone=zone, enabled=False, auto_start=False))
    return agent

def generate(service, day):
    local=datetime.combine(day, time(12), ZoneInfo(service.settings()['timezone']))
    plan=service.generate(local.timestamp())
    if plan['day']!=day.isoformat():raise ValueError('Generated the wrong local day')
    return plan

try:
    east=WorkspaceScheduler(app)
    old=configure(east,'早班核对员','东仓旧目标 📋 核对 <交接单> & 件数','America/New_York')
    for i in range(121):
        day=date(2024,2,1)+timedelta(days=i)
        if day.isoformat() in ('2024-02-28','2024-03-01','2024-04-06'):continue
        if day==date(2024,2,29):app.agents.archive(old['id'], old['revision'])
        if day==date(2024,3,2):configure(east,'新班核对员','核对当班进货件数','Asia/Shanghai')
        plan=generate(east,day)
        if day==date(2024,2,6):
            with patch.object(east,'validate_task',side_effect=RuntimeError('模拟中断，等待收货回执')):
                try:east.dispatch(plan['id'])
                except RuntimeError as exc:
                    if str(exc)!='模拟中断，等待收货回执':raise
                else:raise ValueError('Dispatch interruption was not recorded')
    other=app.workspaces.save(dict(name='西仓', revision=0, business='补货', scenario='调拨', description=''))
    west=WorkspaceScheduler(app.scoped(other['id']))
    configure(west,'西库复核员','西仓调拨票','UTC')
    for i in range(67):generate(west,date(2024,2,1)+timedelta(days=i))
    print(json.dumps([app.workspace['id'],other['id']]))
finally:
    app.close()
"""


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(python, env, *args):
    command = [python, '-I', '-B', *args]
    result = subprocess.run(command, cwd=env['HOME'], env=env, capture_output=True, text=True, timeout=90)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


def install(key, wheel, wheelhouse, env):
    version, manifest = wheel_manifest(wheel)
    require(('agent_framework/daily_archive.py' in manifest) == (key == 'new'), 'Unexpected archive support')
    prefix = Path(env['HOME']) / key
    run(sys.executable, env, '-m', 'venv', prefix)
    python = prefix / 'bin/python'
    run(python, env, '-m', 'pip', '--isolated', 'install', '--no-index', '--no-cache-dir',
        '--only-binary=:all:', '--find-links', wheelhouse, wheel)
    probe = """from pathlib import Path
import agent_framework, yaml, json, sys
print(json.dumps([str(Path(m.__file__).resolve()) for m in (agent_framework, yaml)] +
                 [sys.prefix, agent_framework.__version__, yaml.__version__]))
"""
    entry, yaml, actual, installed, dependency = json.loads(run(python, env, '-c', probe))
    require(Path(actual).resolve() == prefix and installed == version and dependency == '6.0.3'
            and all(Path(p).is_relative_to(prefix) for p in (entry, yaml)), 'Unexpected installation origin')
    site = Path(entry).parents[1]
    require(all(sha256(site / name) == checksum for name, checksum in manifest.items()), 'Installed files differ')
    return python, dict(sha256=sha256(wheel), version=version, yaml=dependency, files_verified=len(manifest))


@contextmanager
def server(python, data, env, version):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    base = 'http://127.0.0.1:' + str(port)
    log_path = Path(env['HOME']) / 'server.log'
    command = [python, '-I', '-B', '-m', 'agent_framework', '--data-dir', data, '--tenant', 'delivery-tenant',
               'serve', '--host', '127.0.0.1', '--port', str(port), '--principal', 'delivery-user']
    with log_path.open('w') as log:
        process = subprocess.Popen(command, cwd=env['HOME'], env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            session = wait_for_session(process, base, log_path, version)

            def read(workspace, path, **query):
                headers = {'X-Agent-Token': session['csrf_token'], 'X-Agent-Workspace': workspace}
                url = base + path + ('?' + urlencode(query) if query else '')
                with urlopen(Request(url, headers=headers), timeout=15) as response:
                    return json.load(response)

            yield read
        finally:
            if not stop_server(process) or process.returncode:
                raise RuntimeError('Installed service did not stop cleanly. ' + log_path.read_text())


def snapshot(data):
    with closing(sqlite3.connect((data / 'runtime.sqlite3').as_uri() + '?mode=ro', uri=True)) as db:
        plans = db.execute('''SELECT tenant,workspace,principal,day,id,data,owner,lease_until,created
                              FROM workspace_daily_plans ORDER BY workspace,day DESC''').fetchall()
        schedules = db.execute('SELECT * FROM workspace_schedules ORDER BY workspace').fetchall()
        runs = db.execute('SELECT count(*) FROM runs').fetchone()[0]
    require(len(plans) == 185 and len(schedules) == 2 and runs == 0, 'Plan, settings or run count changed')
    return {'plans_sha256': digest(plans), 'schedules_sha256': digest(schedules), 'runs': runs}


def calendar(data, workspace):
    with closing(sqlite3.connect((data / 'runtime.sqlite3').as_uri() + '?mode=ro', uri=True)) as db:
        rows = db.execute('''SELECT day,id FROM workspace_daily_plans WHERE tenant=? AND workspace=?
                             AND principal=? ORDER BY day DESC''', ('delivery-tenant', workspace, 'delivery-user'))
        return [{'day': day, 'id': identity} for day, identity in rows]


def check_workspace(read, workspace, expected, east, upgraded):
    plans = '/api/daily-plans'
    overview = read(workspace, '/api/workspace-schedule')
    recent = [{k: p[k] for k in ('day', 'id')} for p in overview['plans']]
    require(recent == expected[:60] + [r for r in expected if east and r['day'] == '2024-02-06'],
            'Recent 60 or retained interruption changed')
    require((overview.get('plan_count') == len(expected)) if upgraded else 'plan_count' not in overview,
            'Unexpected overview generation')
    result = {'plans': len(expected), 'recent': len(recent), 'days_sha256': digest(expected)}
    detail = []
    for index in {0, 59, 60, len(expected) - 1, next(i for i, r in enumerate(expected) if r['day'] == '2024-02-29')}:
        row = expected[index]
        received = read(workspace, plans + '/' + row['id'])
        require((received['id'], received['day']) == (row['id'], row['day']), 'Unexpected detail')
        if upgraded:
            neighbors = {'newer': expected[index-1] if index else None,
                         'older': expected[index+1] if index+1 < len(expected) else None}
            enriched = read(workspace, plans + '/' + row['id'] + '?adjacent=1')
            require(enriched == dict(received, adjacent=neighbors), 'Wrong deep-link neighbors or modified plan')
            if index < 60:
                require(overview['adjacent_days'][row['day']] == neighbors, 'Wrong overview neighbors')
        if row['day'] == '2024-02-29' and east:
            require(received['items'][0]['status'] == 'BLOCKED' and received['timezone'] == 'America/New_York'
                    and '<交接单>' in received['items'][0]['task']['goal'], 'Old leap-day task changed')
        detail.append(received)
    result['details_sha256'] = digest(sorted(detail, key=lambda p: p['day']))
    if not upgraded:
        try:
            read(workspace, plans)
        except HTTPError as exc:
            require(exc.code == 404, 'Old history route returned an unexpected error')
        else:
            raise ValueError('The preceding wheel unexpectedly exposes the archive')
        return result

    pages, summaries = [], []
    for n in range(1, (len(expected)+11)//12 + 1):
        page = read(workspace, plans, page=n)
        count = min(12, len(expected) - 12*(n-1))
        require(page['page_size'] == 12 and page['page'] == n and len(page['items']) == count
                and page['total'] == len(expected) and page['counts'] ==
                dict(all=len(expected), failed=int(east), pending=0, blocked=int(east)), 'Archive page or counts changed')
        pages.append(count)
        summaries.extend(page['items'])
    require([{'day': row['day'], 'id': row['id']} for row in summaries] == expected,
            'Archive skipped or repeated a date')
    result.update(pages=pages, archive_sha256=digest(summaries))
    require(not read(workspace, plans, query='西仓调拨票' if east else '东仓旧目标')['items'],
            'A query disclosed the other workspace')
    if east:
        leap = read(workspace, plans, start='2024-02-29', end='2024-02-29', filter='blocked',
                    query='2024 <交接单> 归档')['items']
        require(len(leap) == 1 and leap[0]['day'] == '2024-02-29' and leap[0]['terms'] == ['<交接单>', '归档']
                and leap[0]['timezone'] == 'America/New_York' and leap[0]['match_count'] == 1
                and '<交接单>' in leap[0]['excerpt'], 'Leap-day archive search changed')
        failed = read(workspace, plans, filter='failed', query='收货回执')['items']
        require(len(failed) == 1 and failed[0]['day'] == '2024-02-06' and failed[0]['status'] == '派发中断',
                'Interrupted plan lost its original explanation')
        old = read(workspace, plans, query='东仓旧目标', page=99)
        require((old['counts']['all'], old['page'], len(old['items'])) == (28, 3, 4)
                and old['items'][-1]['day'] == '2024-02-01' and summaries[0]['timezone'] == 'Asia/Shanghai',
                'Old-only goal, page clamp or schedule zone changed')
        result.update(leap=leap[0], failed=failed[0], old_goal_count=old['counts']['all'])
    else:
        require(read(workspace, plans, query='西仓调拨票')['counts']['all'] == len(expected),
                'Second workspace lost its goals')
    return result


def verify(old_wheel, new_wheel, wheelhouse):
    checks, builds, pythons, stages = [], {}, {}, {}
    with tempfile.TemporaryDirectory(prefix='agent-archive-', dir='/private/tmp' if Path('/private/tmp').exists() else None) as temp:
        root = Path(temp).resolve()
        require(not root.is_relative_to(ROOT), 'Run outside the checkout')
        env = {'HOME': str(root), 'TMPDIR': str(root), 'PATH': os.environ['PATH'],
               'LANG': 'en_US.UTF-8', 'PIP_CONFIG_FILE': os.devnull, 'NO_PROXY': '*'}
        for key, wheel in [('old', old_wheel), ('new', new_wheel)]:
            pythons[key], builds[key] = install(key, wheel.resolve(), wheelhouse.resolve(), env)
        checks.append('新旧 wheel 分别离线安装，逐一核对包内文件，应用和 PyYAML 均来自各自的隔离环境')
        data, restored, backup = root/'source', root/'restored', root/'plans.zip'
        spaces = json.loads(run(pythons['old'], env, '-c', SEED, data))
        original = snapshot(data)
        calendars = [calendar(data, space) for space in spaces]
        require([len(rows) for rows in calendars] == [118, 67], 'Wrong schedule lengths')
        checks.append('旧包生成两个空间的 118 份和 67 份真实计划，模拟一次派发中断，没有运行任务')

        def exercise(label, key, folder):
            with server(pythons[key], folder, env, builds[key]['version']) as read:
                results = [check_workspace(read, space, days, i == 0, key == 'new')
                           for i, (space, days) in enumerate(zip(spaces, calendars, strict=True))]
            state = snapshot(folder)
            require(state == original, 'Plan snapshots, settings or runs changed during ' + label)
            if stages:
                baseline = stages['original']['workspaces']
                for initial, actual in zip(baseline, results, strict=True):
                    require(all(actual[k] == v for k, v in initial.items()), 'Old detail changed on ' + label)
                if 'upgraded' in stages and key == 'new':
                    require(results == stages['upgraded']['workspaces'], 'Archive changed on ' + label)
            stages[label] = {'build': key, 'workspaces': results, **state}

        exercise('original', 'old', data)
        checks.append('旧包仅提供近期计划及指定日期详情，两空间均有 60 份之外的计划')
        exercise('upgraded', 'new', data)
        checks.extend(['新版打开原目录，逐页比对全部 185 份日期和编号，未重写历史或设置',
                       '相邻计划能跨越 60 份边界，并在闰日前后跳过没有计划的日期',
                       '28 份旧目标可定位到末页，按目标、归档原因、失败原因和日期筛选时两个空间互不干扰'])

        def cli(*args):
            return json.loads(run(pythons['new'], env, '-m', 'agent_framework', *args))

        def files():
            return {name: sha256(data / name) for name in ('runtime.sqlite3', 'mock-business.sqlite3')}

        source = files()
        created = cli('--data-dir', data, 'backup', backup)
        archive_hash = sha256(backup)
        inspected = cli('verify-backup', backup)
        copy = cli('restore-backup', backup, restored)
        require(all(x['valid'] for x in (created, inspected, copy)) and created['files'] == inspected['files']
                and copy['source_files'] == inspected['files'], 'Database archive verification failed')
        verified = check_restored_copy(cli, backup, restored, inspected)
        checks.append('停止服务后执行备份、校验、恢复，并在首次启动前离线核对两份数据库和恢复回执')
        exercise('restored', 'new', restored)
        checks.append('恢复目录中全量分页、查询结果、日期详情和原始记录均与升级后相同')
        exercise('rollback', 'old', restored)
        checks.append('旧包重新打开恢复目录，近期计划、原始设置和旧版详情保持一致')
        exercise('reupgraded', 'new', restored)
        checks.append('再次升级后两空间全部摘要、日期、查询结果和设置与第一次升级一致')
        require(files() == source and sha256(backup) == archive_hash, 'Source databases or backup changed')
        checks.append('离线备份、恢复、回退和再次升级后，源数据库及备份文件的校验值保持不变')
        return dict(checks=checks, builds=builds, stages=stages, source_sha256=source, backup_sha256=archive_hash,
                    verified_copy=verified, driver_sha256=sha256(Path(__file__)), errors=[])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old_wheel', type=Path)
    parser.add_argument('new_wheel', type=Path)
    parser.add_argument('--wheelhouse', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    if args.report.exists() or not args.report.parent.is_dir():
        parser.error('Choose a new report file in an existing directory')
    report = verify(args.old_wheel, args.new_wheel, args.wheelhouse)
    with args.report.open('x', encoding='utf-8') as output:
        json.dump(report, output, ensure_ascii=False, indent=2)
        output.write('\n')
    for check in report['checks']:
        print('PASS', check)
    print('report=' + str(args.report))


if __name__ == '__main__':
    main()
