"""Compare a new date-range report against an old installation's daily HTTP responses."""
import argparse
import json
from pathlib import Path
import sys
import time
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_daily_progress_upgrade as progress
from check_daily_archive_upgrade import digest, require, run, server
from verify_release import check_restored_copy, sha256, wheel_manifest


REPORT = '/api/daily-plan-report'
START, END = '2024-02-29', '2024-03-04'

# The previous upgrade fixture already dispatches a real mock task, reuses
# two tasks and leaves one queue paused. Keep it paused on later plan dates.
MORE_DAYS = """
from datetime import datetime, timezone
import json, sys
from agent_framework.definitions import default_definition
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler

app = Application(sys.argv[1], 'delivery-tenant', principal='delivery-user')
try:
    service = WorkspaceScheduler(app)
    config = service.settings()
    primary, _, reused = config['tasks']
    retired = app.save_agent(dict(name='旧库存核对员', revision=0, description='已停用岗位', runtime='mock',
        model='', options={}, prompt='不应出现在报告中', skills=[], mcp_servers=[],
        definition=default_definition(domain_ref='general-assistant@1.0.0')))
    blocked = dict(primary, agent_id=retired['id'], agent_revision=retired['revision'],
                   change_id='retired', goal='核对停用仓库的旧账')
    ready = dict(primary, change_id='next', goal='跟进新一批到货 📎')
    service.save(dict(config, tasks=[reused, blocked, ready]))
    app.agents.archive(retired['id'], retired['revision'])
    # Deliberately insert out of order and leave gaps in the calendar.
    print(json.dumps([service.generate(datetime(2024, 3, day, 12, tzinfo=timezone.utc).timestamp())
                      for day in (4, 2)]))
finally:
    app.close()
"""


def install(key, wheel, wheelhouse, env):
    _, manifest = wheel_manifest(wheel)
    require(('agent_framework/daily_report.py' in manifest) == (key == 'new'), 'Unexpected report support')
    home = Path(env['HOME']) / key
    home.mkdir()
    # Both wheels are on the progress-enabled side of the earlier migration.
    return progress.install('new', wheel, wheelhouse, dict(env, HOME=str(home)))


def seed(python, env, data):
    fixture = progress.seed(python, env, data)
    later = json.loads(run(python, env, '-c', MORE_DAYS, data))
    plans = sorted([fixture['plan'], *later], key=lambda plan: plan['day'])
    require([p['day'] for p in plans] == [START, '2024-03-02', END], 'Unexpected plan dates')
    reused = fixture['tasks'][1]['run_id']
    for plan in later:
        items = plan['items']
        require([i['status'] for i in items] == ['SKIPPED', 'BLOCKED', 'READY']
                and items[0]['existing_run_id'] == reused and items[1]['reason']
                and items[1]['agent_name'] == items[1]['task']['agent_id']
                and [p['run_id'] for p in plan['pending_runs']] == [reused], 'Wrong later decisions')
    return fixture, plans


def daily_reads(read, workspace, plans):
    daily = []
    for receipt in plans:
        path = '/api/daily-plans/' + receipt['id']
        detail = read(workspace, path)
        current = read(workspace, path + '/progress')
        expected = dict(receipt, items=[dict(item, run_status='SUCCEEDED') if item.get('run_id') else item
                                        for item in receipt['items']])
        require(detail == expected, 'Stored decisions or pending snapshot changed')
        daily.append((detail, current))
    return daily


def expected_report(daily, start, end):
    plans, tasks = [], {}
    for detail, current in daily:
        if not start <= detail['day'] <= end:
            continue
        goals = {p['run_id']: p['goal'] for p in detail['pending_runs']}
        items = []
        for item, link in zip(detail['items'], current['items'], strict=True):
            goal = item['task']['goal']
            identity = link['run_id'] or link['existing_run_id']
            if identity:
                require(goals.setdefault(identity, goal) == goal, 'Old references disagree on the original goal')
            # A blocked template may have frozen only the internal Agent ID.
            # The report must not substitute that placeholder for a name.
            name = item['agent_name']
            if name == item['task']['agent_id']:
                name = ''
            items.append(dict(link, goal=goal, agent_name=name, reason=item.get('reason') or ''))
        plans.append(dict(id=detail['id'], day=detail['day'], dispatch_state=current['dispatch_state'],
                          items=items, pending_ids=current['pending_ids']))
        for task in current['tasks']:
            identity = task['run_id']
            header = dict(task, goal=goals[identity])
            require(tasks.setdefault(identity, header) == header, 'Old progress differs between days')
    return dict(start=start, end=end, plans=plans, tasks=tasks)


def check_report(read, workspace, daily, start, end):
    expected = expected_report(daily, start, end)
    before = time.time()
    actual = read(workspace, REPORT, start=start, end=end)
    require(before <= actual.pop('as_of') <= time.time(), 'Wrong report capture time')
    tasks = actual['tasks']
    actual['tasks'] = {task['run_id']: task for task in tasks}
    require(len(actual['tasks']) == len(tasks) and actual == expected, 'Report differs from original daily responses')
    return digest(actual)


def verify(old_wheel, new_wheel, wheelhouse):
    checks, builds, pythons, stages = [], {}, {}, {}
    with progress.sandbox() as (root, env):
        for key, wheel in [('old', old_wheel), ('new', new_wheel)]:
            pythons[key], builds[key] = install(key, wheel, wheelhouse, env)
        data, backup, restored = root / 'original', root / 'backup.zip', root / 'restored'
        fixture, plans = seed(pythons['old'], env, data)
        workspace = fixture['workspace']
        baseline = progress.snapshot(data)
        checks.append('旧版跨闰日生成三份计划，包含派发、同日和跨日复用、独立待办、受阻及未派发条目')
        original = []

        def exercise(label, key, folder):
            with server(pythons[key], folder, env, builds[key]['version']) as read:
                require(progress.snapshot(folder) == baseline, 'Startup changed records on ' + label)
                daily = daily_reads(read, workspace, plans)
                if label == 'original':
                    require(daily[0][1]['tasks'] == fixture['tasks'], 'Old progress differs from task details')
                    require(all(current['tasks'] == [fixture['tasks'][1]] for _, current in daily[1:]),
                            'Later plans should share only the paused task')
                    original.extend(daily)
                require(daily == original, 'Daily HTTP responses changed on ' + label)
                result = dict(build=key, records_sha256=digest(baseline), daily_sha256=digest(daily))
                if key == 'new':
                    result['reports'] = {
                        'full': check_report(read, workspace, original, START, END),
                        'later': check_report(read, workspace, original, '2024-03-02', END),
                        'gap': check_report(read, workspace, original, '2024-03-01', '2024-03-01')}
                else:
                    try:
                        read(workspace, REPORT, start=START, end=END)
                    except HTTPError as exc:
                        require(exc.code == 404, 'Unexpected report response on preceding version')
                    else:
                        raise ValueError('Preceding wheel unexpectedly provides a report')
                require(progress.snapshot(folder) == baseline, 'HTTP reads changed records on ' + label)
            require(progress.snapshot(folder) == baseline, 'Shutdown changed records on ' + label)
            stages[label] = result

        exercise('original', 'old', data)
        checks.append('旧版三份详情和逐日进展作为对照，已核对归档改名、第二轮执行和暂停队列')
        exercise('upgraded', 'new', data)
        checks.append('新版跨日按日期升序展示九个计划条目和三个去重任务，与旧版逐日结果逐字段一致')
        checks.append('后两份计划共享一个复用任务，受阻项的智能体编号不作为名称导出，无计划的单日返回空数组')

        def cli(*args):
            return json.loads(run(pythons['new'], env, '-m', 'agent_framework', *args))

        source = {name: sha256(data / name) for name in ('runtime.sqlite3', 'mock-business.sqlite3')}
        created = cli('--data-dir', data, 'backup', backup)
        archive_hash = sha256(backup)
        inspected = cli('verify-backup', backup)
        copy = cli('restore-backup', backup, restored)
        require(all(item['valid'] for item in (created, inspected, copy))
                and created['files'] == inspected['files'] == copy['source_files'], 'Backup verification failed')
        verified = check_restored_copy(cli, backup, restored, inspected)
        exercise('restored', 'new', restored)
        checks.append('离线备份、校验并恢复后，三组日期范围的报告与升级后相同')
        exercise('rollback', 'old', restored)
        exercise('reupgraded', 'new', restored)
        require(stages['original'] == stages['rollback'] and
                stages['upgraded'] == stages['restored'] == stages['reupgraded'], 'Upgrade cycle changed results')
        checks.append('回退旧包仍可逐日查看，重新升级后报告与首次升级相同')
        require(all(sha256(data / name) == checksum for name, checksum in source.items())
                and sha256(backup) == archive_hash, 'Source databases or backup changed')
        checks.append('五阶段均核对十张表，原始记录、任务状态和决策不变，源库和备份文件校验值保持一致')
        return dict(checks=checks, builds=builds, records=baseline, stages=stages, source_sha256=source,
                    backup_sha256=archive_hash, verified_copy=verified, driver_sha256=sha256(Path(__file__)), errors=[])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old_wheel', type=Path)
    parser.add_argument('new_wheel', type=Path)
    parser.add_argument('--wheelhouse', type=Path, required=True)
    parser.add_argument('--report', type=Path)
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
