"""Check date-range reports through the HTTP handler on isolated mock workspaces."""
from contextlib import ExitStack
from datetime import date, timedelta
from pathlib import Path
import sqlite3
import sys
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.contracts import canonical
from agent_framework.store import Store
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
from scripts import verify_daily_preview as preview
from scripts.verify_workspace_scheduler import at


BASE = '/api/daily-plan-report'
PATH = BASE + '?start=2026-01-05&end=2026-01-07'


class DailyReportTests(unittest.TestCase):
    setUp = preview.DailyPreviewTests.setUp
    application = preview.DailyPreviewTests.application
    profile = preview.DailyPreviewTests.profile
    task = preview.DailyPreviewTests.task
    generate = preview.DailyPreviewTests.generate
    http = preview.DailyPreviewTests.http
    read = preview.DailyPreviewTests.read
    dispatch = preview.DailyPreviewTests.dispatch
    start = preview.DailyPreviewTests.start

    def report(self, path=PATH, **options):
        before = time.time()
        result = self.http(path, **options)
        self.assertEqual(set(result), {'start', 'end', 'as_of', 'plans', 'tasks'})
        self.assertLessEqual(before, result['as_of'])
        self.assertLessEqual(result.pop('as_of'), time.time())
        return result

    def test_strict_dates_leap_day_and_inclusive_limit(self):
        for raw in ('', 'start=2026-01-01', 'end=2026-01-01', 'start=&end=2026-01-01',
                    'start=2026-01-01&end=', 'start=2026-01-01&start=2026-01-01',
                    'start=2026-01-01&end=2026-01-02&end=2026-01-03',
                    'start=2026-01-01&end=2026-01-02&workspace=x',
                    'start=2026-01-01&end=2026-01-02&', 'start=2026-01-01&end=%ff',
                    'start=20260101&end=2026-01-01', 'start=2026-W01-4&end=2026-01-01',
                    'start=2026-01-01&end=2026-01-01%0A', 'start=2026-02-29&end=2026-03-01',
                    'start=2026-01-02&end=2026-01-01', 'start=2024-02-01&end=2024-03-03'):
            with self.subTest(query=raw):
                self.http(BASE + '?' + raw, status=400)
        for start, end in [('2024-02-01', '2024-03-02'), ('2024-02-29', '2024-02-29'),
                           ('0001-01-01', '0001-01-01'), ('9999-12-31', '9999-12-31')]:
            self.assertEqual(self.report(BASE + f'?end={end}&start={start}'),
                             dict(start=start, end=end, plans=[], tasks=[]))

    def test_session_workspace_and_owner_isolation(self):
        self.generate(self.task(goal='仅本人可见的目标'))
        for token in (False, 'expired'):
            self.http(PATH.replace('?', '/?'), token=token, status=403)
        self.http(PATH, extra=('X-Agent-Token: duplicate',), status=403)
        for header in ('X-Agent-Workspace: other', 'Content-Length: 0', 'Transfer-Encoding: chunked',
                       'Host: 127.0.0.1:9001'):
            self.http(PATH, extra=(header,), status=400)
        self.http(PATH, {}, status=405)
        self.assertEqual(self.report(), self.report(workspace=''))
        other = self.app.workspaces.save({'name': '其他空间', 'business': '核对', 'scenario': '验收',
                                          'description': '', 'revision': 0})
        for options in ({'app': self.application(principal='peer')}, {'app': self.application(tenant='other')},
                        {'workspace': other['id']}):
            self.assertEqual(self.report(**options), dict(start='2026-01-05', end='2026-01-07', plans=[], tasks=[]))
        scoped = WorkspaceScheduler(self.app.scoped(other['id']))
        plan = scoped.generate(at('2026-01-05 14:00'))
        self.assertEqual(self.report(workspace=other['id'])['plans'], [
            dict(id=plan['id'], day=plan['day'], dispatch_state=None, items=[], pending_ids=[])])
        self.app.workspaces.lifecycle(other['id'], 1, True)
        hidden = self.http(PATH, workspace='missing', status=404)
        self.assertEqual(self.http(PATH, workspace=other['id'], status=404), hidden)

    def test_stored_local_day_and_frozen_unsubmitted_decisions(self):
        old = self.profile('general-assistant@1.0.0')
        tasks = [self.task(goal='核对 A 📎\n<原始目标>'), self.task(2, agent_id=old['id'])]
        self.service.save(dict(self.service.settings(), tasks=tasks, timezone='America/New_York'))
        self.app.agents.archive(old['id'], old['revision'])
        receipt = self.service.generate(at('2026-01-06 09:30'))
        self.assertEqual(receipt['day'], '2026-01-05')
        self.assertEqual([item['status'] for item in receipt['items']], ['READY', 'BLOCKED'])
        self.service.save(dict(self.service.settings(), tasks=[], timezone='Asia/Shanghai'))
        self.app.agents.archive(self.agent['id'], self.agent['revision'])
        self.assertEqual(self.report(BASE + '?start=2026-01-06&end=2026-01-06')['plans'], [])
        result = self.report(BASE + '?start=2026-01-05&end=2026-01-05')
        self.assertEqual(result['tasks'], [])
        self.assertEqual(result['plans'], [{
            'id': receipt['id'], 'day': '2026-01-05', 'dispatch_state': None, 'pending_ids': [],
            'items': [dict(id=i['id'], status=i['status'], run_id=None, existing_run_id=None, goal=i['task']['goal'],
                           agent_name='' if i['status'] == 'BLOCKED' else i['agent_name'],
                           reason=i['reason'] or '') for i in receipt['items']]}])
        self.assertNotIn(old['id'], str(result))
        self.assertEqual(self.service.get(receipt['id']), receipt)

    def test_cross_day_deduplication_and_current_conversation_match_single_plan(self):
        pending = self.start(self.task(2, goal='仅在空间待办中'))
        self.generate(self.task(), self.task(change_id='same-target'))
        first = self.dispatch(self.read())
        root = first['items'][0]['run_id']
        later = self.service.generate(at('2026-01-07 12:00'))
        self.service.generate(at('2026-01-08 12:00'))
        self.assertEqual([row['existing_run_id'] for row in later['items']], [root, root])
        self.app.runtime().run(root, self.app.tenant)
        thread = TaskConversations(self.app, self.app.control_store)
        with patch.object(self.app, 'schedule'):
            child = thread.append(root, dict(revision=1, request_id='next', content='不包含这条追问'))['submission']['run_id']
        self.app.runtime().run(child, self.app.tenant)
        self.app.rename_task(root, dict(name='归档记录', revision=0))
        self.app.archive_task(root, dict(archived=True, revision=thread.view(root)['archive']['revision']))
        result = self.report()
        self.assertEqual([p['day'] for p in result['plans']], ['2026-01-05', '2026-01-07'])
        self.assertEqual([p['pending_ids'] for p in result['plans']], [[pending], [root, pending]])
        tasks = {r['run_id']: r for r in result['tasks']}
        self.assertEqual((len(result['tasks']), set(tasks)), (2, {root, pending}))
        for plan, receipt in zip(result['plans'], (first, later), strict=True):
            progress = self.http('/api/daily-plans/' + receipt['id'] + '/progress')
            self.assertEqual({k: plan[k] for k in ('id', 'day', 'dispatch_state', 'pending_ids')},
                             {k: progress[k] for k in ('id', 'day', 'dispatch_state', 'pending_ids')})
            self.assertEqual(plan['items'], [dict(row, goal=item['task']['goal'], agent_name=item['agent_name'],
                                                  reason=item['reason'] or '') for row, item in
                                              zip(progress['items'], receipt['items'], strict=True)])
            for task in progress['tasks']:
                identity = task['run_id']
                goal = self.task()['goal'] if identity == root else '仅在空间待办中'
                self.assertEqual(tasks[identity], dict(task, goal=goal))
        self.assertEqual((tasks[root]['turn'], tasks[root]['active_run_id'], tasks[root]['archived']), (2, child, True))
        self.assertNotIn('不包含这条追问', canonical(result))

    def test_incomplete_dispatch_keeps_the_unresolved_duplicate(self):
        self.generate(self.task(), self.task(change_id='another'), auto_start=True)
        with patch.object(self.app, 'schedule', side_effect=RuntimeError('派发内部错误')), self.assertRaises(RuntimeError):
            self.service.dispatch(self.plan['id'], preview_id=self.read()['preview_id'])
        result = self.report()
        plan, = result['plans']
        self.assertEqual(plan['dispatch_state'], 'FAILED')
        reuse = plan['items'][1]
        self.assertEqual((reuse['status'], reuse['existing_run_id']), ('SKIPPED', None))
        self.assertEqual(len(result['tasks']), 1)
        self.assertNotIn('派发内部错误', canonical(result))

    def test_inaccessible_or_mismatched_member_hides_the_whole_range(self):
        self.generate(self.task())
        original = self.dispatch(self.read())
        root = original['items'][0]['run_id']
        later = self.service.generate(at('2026-01-07 12:00'))
        peer = self.application(principal='peer')
        peer_id = self.start(self.task(), app=peer)
        store = self.app.control_store
        hidden = self.http(PATH, workspace='missing', status=404)
        with store.transaction() as db:
            db.execute("UPDATE runs SET state=json_remove(state,'$.snapshot.context_policy') WHERE id=?", (peer_id,))
        for path, value in (('$.day', '2026-01-05'), ('$.id', original['id']),
                            ('$.items[0].existing_run_id', peer_id), ('$.items[0].existing_run_id', None),
                            ('$.pending_runs[0].run_id', peer_id), ('$.pending_runs[0].run_id', 'missing'),
                            ('$.pending_runs[0].goal', '错误的待办目标'), ('$.items[0].task.goal', '错误的复用目标')):
            with self.subTest(path=path):
                with store.transaction() as db:
                    db.execute('UPDATE workspace_daily_plans SET data=json_set(?,?,?) WHERE id=?',
                               (canonical(later), path, value, later['id']))
                self.assertEqual(self.http(PATH, status=404), hidden)
        self.assertEqual(len(self.report(BASE + '?start=2026-01-05&end=2026-01-06')['plans']), 1)
        with store.transaction() as db:
            db.execute('UPDATE workspace_daily_plans SET data=? WHERE id=?', (canonical(later), later['id']))
        self.app.runtime().run(root, self.app.tenant)
        thread = TaskConversations(self.app, store)
        with patch.object(self.app, 'schedule'):
            child = thread.append(root, dict(revision=1, request_id='follow', content='隐藏内容'))['submission']['run_id']
        self.assertEqual(self.report()['tasks'][0]['turn'], 2)
        with store.transaction() as db:
            db.execute("UPDATE runs SET state=json_set(state,'$.task.conversation_context.task_id',?) WHERE id=?",
                       (peer_id, child))
        self.assertEqual(self.http(PATH, status=404), hidden)

    def test_concurrent_changes_to_plan_and_task_appear_together(self):
        self.generate(self.task())
        root = self.dispatch(self.read())['items'][0]['run_id']
        later = self.service.generate(at('2026-01-07 12:00'))
        before = self.report()
        self.assertEqual(before['tasks'][0]['status'], 'CREATED')
        store = self.app.control_store
        connect = store.connect
        changed = []

        def traced():
            db = connect()

            def on_sql(sql):
                if not changed and 'FROM runs r' in sql:
                    with connect() as writer:
                        writer.execute("UPDATE runs SET state=json_set(state,'$.status','WAITING_AUTH') WHERE id=?", (root,))
                        writer.execute("UPDATE workspace_daily_plans SET data=json_set(data,'$.items[0].reason',?) WHERE id=?",
                                       ('刚刚核对', later['id']))
                    changed.append(root)

            db.set_trace_callback(on_sql)
            return db

        with patch.object(store, 'connect', side_effect=traced) as opened:
            self.assertEqual(self.report(), before)
            self.assertEqual(opened.call_count, 1)
        self.assertEqual(changed, [root])
        after = self.report()
        self.assertEqual(after['tasks'][0]['status'], 'WAITING_AUTH')
        self.assertEqual(after['plans'][1]['items'][0]['reason'], '刚刚核对')

    def test_31_day_pending_lists_use_one_read_only_snapshot_and_batched_queries(self):
        store = self.app.control_store
        tenant = self.app.tenant
        ids = [f'pending-{n}' for n in range(1005)]
        pending = [{'run_id': i, 'goal': i, 'status': 'CREATED'} for i in ids]
        days = [(date(2026, 1, 1) + timedelta(days=i)).isoformat() for i in range(31)]
        task = dict(tenant_id=tenant, project_id=self.app.workspace['project_id'], principal=self.app.principal)
        with store.transaction() as db:
            db.executemany('INSERT INTO runs(tenant_id,id,version,state) VALUES(?,?,0,?)',
                           ((tenant, i, canonical(dict(tenant_id=tenant, run_id=i, created_at=1, status='CREATED',
                                                       task=dict(task, goal=i)))) for i in ids))
            # No report reference points at this damaged historical snapshot.
            db.execute("INSERT INTO runs(tenant_id,id,version,state) VALUES(?,'unrelated',0,'not JSON')", (tenant,))
            for day in days:
                plan = dict(id='daily-' + day, day=day, items=[], pending_runs=pending)
                db.execute('INSERT INTO workspace_daily_plans VALUES(?,?,?,?,?,?,NULL,0,?)',
                           (*self.service.scope, day, plan['id'], canonical(plan), 1))
        readonly = Store(store.path, read_only=True)
        statements = []
        connect = readonly.connect

        def traced():
            db = connect()
            db.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 500)
            db.set_trace_callback(statements.append)
            return db

        with ExitStack() as stack:
            stack.enter_context(patch.object(self.app, 'control_store', readonly))
            opened = stack.enter_context(patch.object(readonly, 'connect', side_effect=traced))
            for cls, names in ((Store, ('transaction', 'event', 'load')), (TaskConversations, ('view', 'dispatch')),
                               (WorkspaceScheduler, ('get', 'detail', 'progress', 'dispatch', 'generate')),
                               (Application, ('runtime', 'scoped', 'observe_jobs', 'start_task', 'create', 'schedule'))):
                for name in names:
                    stack.enter_context(patch.object(cls, name, side_effect=AssertionError(name)))
            result = self.report(BASE + '?start=2026-01-01&end=2026-01-31')
            self.assertEqual(opened.call_count, 1)
        self.assertEqual([plan['day'] for plan in result['plans']], days)
        self.assertTrue(all(plan['pending_ids'] == ids for plan in result['plans']))
        self.assertEqual(len(result['tasks']), len(ids))
        self.assertEqual({task['run_id'] for task in result['tasks']}, set(ids))
        self.assertEqual({sql.split()[0].upper() for sql in statements}, {'BEGIN', 'SELECT', 'WITH', 'COMMIT'})
        self.assertEqual(sum('FROM workspace_daily_plans' in sql for sql in statements), 1)
        self.assertEqual(sum('FROM runs r' in sql and 'json_each' in sql for sql in statements), 1)
        self.assertLess(len(statements), 22)


if __name__ == '__main__':
    unittest.main(verbosity=2)
