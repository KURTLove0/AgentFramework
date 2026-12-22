"""Exercise the complete plan archive via the real HTTP handler and temporary databases."""
from contextlib import ExitStack
from datetime import date, timedelta
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.contracts import canonical, digest
from agent_framework.store import Store
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
from scripts import verify_agent_instruction_history as transport, verify_workspace_scheduler as schedule


def reference(plan):
    return {'day': plan['day'], 'id': plan['id']}


class DailyArchiveTests(unittest.TestCase):
    http = transport.AgentInstructionHistoryTests.http
    setUp = schedule.WorkspaceSchedulerTests.setUp
    application = schedule.WorkspaceSchedulerTests.application
    profile = schedule.WorkspaceSchedulerTests.profile
    task = schedule.WorkspaceSchedulerTests.task
    path = '/api/daily-plans'

    def save(self, *tasks, **settings):
        self.service.save(dict(self.service.settings(), tasks=list(tasks), **settings))

    def read(self, **params):
        return self.http(self.path + '?' + urlencode(params))

    def generate(self, day='2024-02-29', zone='Asia/Shanghai'):
        return self.service.generate(schedule.at(day + ' 12:00', zone))

    def replace(self, plan):
        with self.service.store.transaction() as db:
            db.execute('UPDATE workspace_daily_plans SET data=? WHERE tenant=? AND id=?',
                       (canonical(plan), self.app.tenant, plan['id']))

    def test_empty_archive_session_guard_and_no_get_body(self):
        first = self.http(self.path)
        self.assertEqual(first, dict(today=self.service.overview()['today'], page=1, page_size=12, total=0,
                                    counts=dict(all=0, failed=0, pending=0, blocked=0), items=[]))
        self.assertEqual(self.http(self.path + '/', workspace=''), first)
        self.assertEqual(self.read(query='', filter='all', page=42), first)
        for token in (False, 'expired'):
            self.http(self.path + '/', token=token, status=403)
        self.http(self.path, extra=('X-Agent-Token: another',), status=403)
        for header in ('X-Agent-Workspace: another', 'Content-Length: 0', 'Transfer-Encoding: chunked',
                       'Origin: http://127.0.0.1:9001\r\nOrigin: http://127.0.0.1:9001', 'Host: localhost:9001'):
            self.http(self.path, extra=(header,), status=400)
        self.http(self.path, {}, status=405)

    def test_strict_query_dates_and_duplicates(self):
        for query in ('start=', 'start=2024-2-01', 'start=2024-01-02&end=2024-01-01', 'end=2025-02-29',
                      'end=0000-12-31', 'end=20240101', 'start=2024-W01-1', 'filter=', 'filter=READY',
                      'page=', 'page=+1', 'page=0', 'page=01', 'page=-1', 'page=1.5', 'page=1000000000',
                      'query=%E2', 'query=%z', 'query=%00', 'query=' + 'a' * 201, 'query', 'query=A&',
                      'limit=12', 'principal=other', 'workspace=other', 'query=a&%71uery=b', 'filter=all&filter=all',
                      'page=1&page=2', 'start=&start=2024-05-20', 'end=2024-01-01&end=2024-01-01'):
            with self.subTest(query=query):
                self.http(self.path + '?' + query, status=400)
        self.read(query='天'*200, start='0001-01-01', end='9999-12-31', filter='blocked', page=999999999)
        for value in (0, True, 1.0, '-1', None):
            with self.assertRaises(ValueError):
                self.service.archive(page=value)

    def test_detail_receipt_keeps_original_shape_when_neighbors_change(self):
        self.save(self.task())
        plan = self.generate()
        path = self.path + '/' + plan['id']
        self.assertEqual(self.http(path), plan)
        older = self.generate('2024-01-01')
        self.assertEqual(self.http(path), plan)
        self.assertEqual(self.service.detail(plan['id']), plan)
        self.http(path + '?adjacent=1', token=False, status=403)
        self.http(path + '?adjacent=1', token='expired', status=403)
        self.assertEqual(self.http(path + '?adjacent=1'),
                         dict(plan, adjacent=dict(older=reference(older), newer=None)))
        for query in ('adjacent=', 'adjacent=0', 'adjacent=1&adjacent=1'):
            self.http(path + '?' + query, status=400)

    def test_real_plans_before_the_recent_sixty_and_disjoint_navigation(self):
        # Leave gaps between generated days. Include an old interruption and
        # an in-progress dispatch separated from the rolling window.
        self.save(self.task())
        origin = date(2024, 2, 29)
        plans = [self.generate((origin + timedelta(days=n*2)).isoformat()) for n in range(77)]
        for i, state in ((1, 'FAILED'), (8, 'PENDING')):
            self.replace(dict(plans[i], dispatch={'state': state}))
        loaded = self.service.overview(schedule.at('2024-03-01 12:00'))
        self.assertEqual(loaded['plan_count'], 77)
        self.assertEqual([p['day'] for p in loaded['plans']], [p['day'] for p in plans[:-61:-1]] +
                         [plans[8]['day'], plans[1]['day']])
        adjacent = loaded['adjacent_days']
        self.assertEqual(set(adjacent), {loaded['today'], *(p['day'] for p in loaded['plans'])})
        self.assertEqual(adjacent[loaded['today']], {'older': reference(plans[0]), 'newer': reference(plans[1])})
        for i in (1, 8, 17, 76):
            self.assertEqual(adjacent[plans[i]['day']], dict(older=reference(plans[i-1]),
                             newer=reference(plans[i+1]) if i < 76 else None))
        for i in (0, 1, 5, 16, 76):
            detail = self.http(self.path + '/' + plans[i]['id'] + '?adjacent=1')
            self.assertEqual(detail.pop('adjacent'), dict(older=reference(plans[i-1]) if i else None,
                             newer=reference(plans[i+1]) if i < 76 else None))
            self.assertEqual(self.service.get(plans[i]['id']), detail)
        days = []
        for n in range(1, 8):
            data = self.read(query='核对材料', page=n)
            self.assertEqual((data['page'], data['total'], data['counts']), (n, 77, dict(all=77, failed=1, pending=1, blocked=0)))
            self.assertEqual(len(data['items']), 12 if n < 7 else 5)
            days.extend(reference(row) for row in data['items'])
        self.assertEqual(days, [reference(p) for p in reversed(plans)])
        self.assertEqual(self.read(query='核对材料', page=100), data)
        self.assertEqual(self.read(filter='failed')['items'][0]['id'], plans[1]['id'])
        self.assertEqual(self.read(filter='pending')['items'][0]['id'], plans[8]['id'])
        self.assertEqual(self.read(filter='blocked', page=99)['page'], 1)
        self.assertEqual(self.read(filter='blocked')['items'], [])
        self.assertEqual(self.read(start=plans[8]['day'], end=plans[8]['day'])['counts'],
                         dict(all=1, failed=0, pending=1, blocked=0))
        last = self.read(end=plans[23]['day'], page=3)
        self.assertEqual((last['page'], last['total'], last['counts']['all']), (2, 77, 24))
        self.assertEqual([reference(item) for item in last['items']], days[-12:])

    def test_same_task_matching_preserves_raw_text_and_does_not_disclose_other_fields(self):
        goal = '甲'*1700 + ' 📎\n<交接> & Report 100%_'
        self.save(self.task(goal=goal), self.task(2, goal='报销费用 Report'))
        plan = self.generate()
        plan['pending_runs'] = [{'run_id': 'run-not-searchable', 'goal': '其他待办'}]
        plan['items'][0]['responsibilities'] = ['私有说明']
        self.replace(plan)
        row, = self.read(query='2024-02  ASIA  General-assistant　<交接> Report 100%_')['items']
        self.assertEqual(row, dict(id=plan['id'], day='2024-02-29', timezone='Asia/Shanghai', status='未派发',
                                   tone='', item_count=2, dispatched_count=0, blocked_count=0, match_count=1,
                                   excerpt=goal, terms=['general-assistant', '<交接>', 'report', '100%_']))
        self.assertEqual(self.read(query='report')['items'][0]['match_count'], 2)
        self.assertEqual(self.read(query='未派发 2024')['items'][0]['excerpt'], '')
        for query in ('<交接> 费用', '私有说明', 'run-not-searchable', '其他待办', 'weekly-1', self.agent['id']):
            self.assertEqual(self.read(query=query)['items'], [])

    def test_real_blocked_tasks_search_recorded_reason_and_current_agent_name(self):
        self.save(self.task())
        self.app.agents.archive(self.agent['id'], 1)
        blocked = self.generate()
        failed = self.generate('2024-02-28')
        self.replace(dict(failed, dispatch={'state': 'FAILED'}, error='回执延迟'))
        page = self.read(query='2024 GENERAL-assistant 归档', filter='blocked')
        self.assertEqual(page['counts'], dict(all=2, failed=1, pending=0, blocked=2))
        a, b = page['items']
        self.assertEqual((a['status'], b['status'], a['tone'], b['tone']), ('全部受阻', '派发中断', 'warn', 'warn'))
        self.assertEqual(a['excerpt'], '当前名称：' + self.agent['name'])
        self.assertEqual(self.read(query=self.agent['id'])['items'][0]['excerpt'], self.agent['id'])
        self.assertEqual(self.read(query='归档')['items'][0]['excerpt'], blocked['items'][0]['reason'])
        self.assertEqual(self.read(query='派发中断 延迟')['items'], [dict(b, excerpt='', match_count=0, terms=[])])

    def test_schedule_zone_today_updated_revision_and_empty_day(self):
        self.generate('2024-02-25')
        self.save(self.task(weekdays=[3]), timezone='America/New_York')
        self.generate('2024-02-27', schedule.NEW_YORK)
        plan = self.generate('2024-02-28', schedule.NEW_YORK)
        # It is still February 28 in New York.
        now = schedule.at('2024-02-29 01:00')
        with patch('agent_framework.workspace_scheduler.time.time', return_value=now):
            page = self.read()
            self.assertEqual(page['today'], '2024-02-28')
            self.assertEqual([r['status'] for r in page['items']], ['待派发', '当日无安排', '无任务模板'])
            self.save(self.task(weekdays=[3]), timezone='America/New_York')
            current, = self.read(query='今天 设置已更新')['items']
            self.assertEqual(reference(current), reference(plan))

    def test_dispatch_status_precedence_and_count_overlap(self):
        self.save(self.task(), self.task(2))
        plan = self.generate()
        for dispatch, state, item, expected in ((None, 'PLANNED', 'BLOCKED', '部分受阻'),
                                               ('PENDING', 'QUEUED', 'BLOCKED', '排队中'),
                                               ('PENDING', 'DISPATCHED', 'DISPATCHED', '核对中'),
                                               ('COMPLETE', 'DISPATCHED', 'DISPATCHED', '已派发'),
                                               ('COMPLETE', 'DISPATCHED', 'SKIPPED', '复用待办')):
            a, b = plan['items']
            self.replace(dict(plan, status=state, dispatch={'state': dispatch},
                              items=[dict(a, status=item), dict(b, status='SKIPPED')]))
            page = self.read(query=expected)
            row, = page['items']
            self.assertEqual(row['status'], expected)
            self.assertEqual(row['dispatched_count'], int(item == 'DISPATCHED'))
            self.assertEqual(row['blocked_count'], int(item == 'BLOCKED'))
            self.assertEqual(page['counts'], dict(all=1, failed=0, pending=int(dispatch == 'PENDING'),
                                                  blocked=int(item == 'BLOCKED')))

    def test_isolation_and_workspace_deletion(self):
        self.save(self.task(goal='私有目标'))
        first = self.generate()
        space = self.app.workspaces.save({'name': '别处', 'business': '测试', 'scenario': '验收',
                                          'description': '', 'revision': 0})
        other = self.app.scoped(space['id'])
        for peer in (self.application(principal='other'), self.application(tenant='other'), other):
            service = WorkspaceScheduler(peer)
            self.assertEqual(service.archive()['total'], 0)
            self.assertEqual(service.overview()['plan_count'], 0)
            self.assertEqual(self.http(self.path, app=peer, workspace=peer.workspace['id'])['items'], [])
            service.generate(schedule.at('2024-02-27 10:00'))
            self.assertEqual(service.archive(query='私有目标')['counts']['all'], 0)
        self.assertEqual(self.read()['total'], 1)
        self.assertEqual(self.service.detail(first['id'], adjacent=True)['adjacent'], dict(older=None, newer=None))
        self.assertEqual(self.http(self.path, workspace=space['id'])['items'][0]['day'], '2024-02-27')
        self.app.workspaces.lifecycle(space['id'], 1, True)
        hidden = self.http(self.path, workspace='workspace-missing', status=404)
        self.assertEqual(self.http(self.path, workspace=space['id'], status=404), hidden)
        self.assertEqual(self.http(self.path, workspace=''), self.read())

    def test_concurrent_insert_never_splits_total_and_filtered_items(self):
        self.save(self.task())
        self.generate()
        peer = WorkspaceScheduler(self.application())
        store = self.app.control_store
        connect, changed = store.connect, []

        def traced():
            db = connect()

            def update(sql):
                if 'FROM workspace_daily_plans' in sql and not changed:
                    changed.append(peer.generate(schedule.at('2024-03-01 10:00')))

            db.set_trace_callback(update)
            return db

        with patch.object(store, 'connect', side_effect=traced):
            previous = self.read(query='核对')
        self.assertEqual(len(changed), 1)
        self.assertEqual((previous['total'], previous['counts']['all'], len(previous['items'])), (1, 1, 1))
        self.assertEqual(self.read()['total'], 2)

    def test_thousand_day_archive_uses_one_read_snapshot_and_no_run_loads(self):
        self.save(self.task())
        original = self.generate()
        plan = self.service.dispatch(original['id'])
        # Keep the real run untouched. Model a large history with a frozen
        # pending list that must not participate in search or appear in results.
        plan['pending_runs'] = [{'goal': '不属于计划目标'*400}]
        with self.service.store.transaction() as db:
            for n in range(1, 1025):
                day = (date(2024, 2, 29) - timedelta(days=n)).isoformat()
                identity = 'daily-' + digest([*self.service.scope, day])[:24]
                data = canonical(dict(plan, day=day, id=identity))
                db.execute('INSERT INTO workspace_daily_plans VALUES(?,?,?,?,?,?,NULL,0,?)',
                           (*self.service.scope, day, identity, data, plan['created_at']))
        readonly = Store(self.app.control_store.path, read_only=True)
        connect, statements = readonly.connect, []

        def traced():
            db = connect()
            db.set_trace_callback(statements.append)
            return db

        with ExitStack() as stack:
            stack.enter_context(patch.object(self.app, 'control_store', readonly))
            opened = stack.enter_context(patch.object(readonly, 'connect', side_effect=traced))
            for cls, names in ((Application, ('runtime', 'scoped', 'start_task', 'create', 'schedule')),
                               (Store, ('load', 'transaction')), (WorkspaceScheduler, ('generate', 'dispatch', 'save'))):
                for name in names:
                    stack.enter_context(patch.object(cls, name, side_effect=AssertionError(name)))
            page = self.read(query='核对', page=999)
            self.assertEqual(opened.call_count, 1)
        self.assertEqual((page['total'], page['counts']['all'], page['page'], len(page['items'])), (1025, 1025, 86, 5))
        self.assertEqual({sql.strip().split()[0].upper() for sql in statements}, {'BEGIN', 'SELECT', 'COMMIT'})
        self.assertLessEqual(len(statements), 7)
        self.assertNotIn('不属于计划目标', json.dumps(page, ensure_ascii=False))
        self.assertEqual(self.read(query='不属于计划目标')['items'], [])
        self.assertEqual(self.service.get(plan['id']), dict(plan, pending_runs=original['pending_runs']))


if __name__ == '__main__':
    unittest.main(verbosity=2)
