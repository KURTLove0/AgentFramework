"""HTTP checks for daily progress using isolated mock workspaces and real SQLite."""
from contextlib import ExitStack
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import task_queue
from agent_framework.contracts import canonical
from agent_framework.store import Store
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
from scripts import verify_daily_preview as preview


class DailyProgressTests(unittest.TestCase):
    setUp = preview.DailyPreviewTests.setUp
    application = preview.DailyPreviewTests.application
    profile = preview.DailyPreviewTests.profile
    task = preview.DailyPreviewTests.task
    generate = preview.DailyPreviewTests.generate
    http = preview.DailyPreviewTests.http
    read = preview.DailyPreviewTests.read
    dispatch = preview.DailyPreviewTests.dispatch
    start = preview.DailyPreviewTests.start

    def progress(self, **options):
        return self.http(self.base + '/progress', **options)

    def sent(self):
        self.generate(self.task())
        return self.dispatch(self.read())['items'][0]['run_id']

    def test_scope_and_read_only_transport(self):
        plan = self.generate(self.task())
        path = self.base + '/progress'
        for token in (False, 'expired'):
            self.http(path + '/', token=token, status=403)
        self.http(path, extra=('X-Agent-Token: duplicate',), status=403)
        for header in ('X-Agent-Workspace: other', 'Content-Length: 0', 'Transfer-Encoding: chunked',
                       'Host: 127.0.0.1:9001'):
            self.http(path, extra=(header,), status=400)
        self.http(path + '?run_id=other', status=400)
        self.http(path, {}, status=405)
        hidden = self.http('/api/daily-plans/missing/progress', status=404)
        other = self.app.workspaces.save({'name': '其他空间', 'business': '核对', 'scenario': '验收',
                                          'description': '', 'revision': 0})
        for options in ({'app': self.application(principal='peer')}, {'app': self.application(tenant='other')},
                        {'workspace': other['id']}):
            self.assertEqual(self.progress(status=404, **options), hidden)
        self.assertEqual(self.progress(workspace=''), {
            'id': plan['id'], 'day': plan['day'], 'created_at': plan['created_at'], 'schedule_revision': 1,
            'dispatch_state': None, 'pending_ids': [], 'tasks': [],
            'items': [{'id': 'daily-task-1', 'run_id': None, 'existing_run_id': None, 'status': 'READY'}]})
        scoped = WorkspaceScheduler(self.app.scoped(other['id']))
        other_path = '/api/daily-plans/' + scoped.generate()['id'] + '/progress'
        self.assertEqual(self.http(other_path, workspace=other['id'])['items'], [])
        self.app.workspaces.lifecycle(other['id'], 1, True)
        self.assertEqual(self.http(other_path, workspace=other['id'], status=404), hidden)

    def test_frozen_order_duplicates_legacy_and_private_projection(self):
        reused = self.start(self.task(3))
        unrelated = self.start(self.task(4), run_id='pending-only')
        agent = self.profile('change-assessment@2.0.0')
        legacy = self.task(5, agent_id=agent['id'])
        del legacy['execution_mode']
        self.generate(self.task(), self.task(change_id='another'), self.task(3), legacy)
        original = self.dispatch(self.read())
        sent, duplicate, skipped, business = original['items']
        new = sent['run_id']
        self.assertEqual((duplicate['existing_run_id'], skipped['existing_run_id']), (new, reused))
        result = self.progress()
        self.assertEqual(result['dispatch_state'], 'COMPLETE')
        self.assertEqual(result['items'], [{key: row.get(key) for key in ('id', 'status', 'run_id', 'existing_run_id')}
                                           for row in original['items']])
        self.assertEqual(result['pending_ids'], [unrelated, reused])
        self.assertEqual([r['run_id'] for r in result['tasks']], [new, reused, business['run_id'], unrelated])
        for task in result['tasks']:
            self.assertEqual(task, {'run_id': task['run_id'], 'active_run_id': task['run_id'], 'turn': 1,
                                    'root_status': 'CREATED', 'status': 'CREATED', 'queued_count': 0,
                                    'queue_paused': False, 'archived': False, 'name': '', 'updated_at': task['updated_at']})
        self.assertNotIn('核对材料', canonical(result))
        self.assertEqual(self.service.get(original['id']), original)
        with self.app.control_store.transaction() as db:
            db.execute("UPDATE workspace_daily_plans SET data=json_remove(data,'$.dispatch')")
        self.assertEqual(self.progress(), dict(result, dispatch_state=None))

    def test_followups_pause_cancel_rename_archive_and_original_receipt(self):
        identity = self.sent()
        thread = TaskConversations(self.app, self.app.control_store)
        runtime = self.app.runtime()
        self.assertEqual(runtime.run(identity, self.app.tenant)['status'], 'SUCCEEDED')
        thread.register(thread.root(identity))
        self.app.rename_task(identity, {'revision': 0, 'name': '进度 <📎>'})

        def check(status, run_id, number, paused, count):
            task, = self.progress()['tasks']
            view = thread.view(identity, live=False)
            for key in ('status', 'active_run_id', 'queued_count', 'queue_paused', 'updated_at'):
                self.assertEqual(task[key], view[key])
            self.assertEqual((task['status'], task['active_run_id'], task['turn'], task['queue_paused'],
                              task['queued_count']), (status, run_id, number, paused, count))
            self.assertEqual((task['root_status'], task['name']), ('SUCCEEDED', '进度 <📎>'))
            self.assertNotIn('私密补充', canonical(task))

        task_queue.update(self.app, identity, {'paused': True, 'request_id': str(uuid4()), 'revision': 1})
        with patch.object(self.app, 'schedule'):
            for revision in (2, 3):
                following = thread.append(identity, {'revision': revision, 'content': '私密补充',
                                                     'request_id': f'next-{revision}'})['submission']['run_id']
            check('QUEUE_PAUSED', identity, 1, True, 2)
            thread.cancel_queued(identity, 2, {'revision': 4})
            check('QUEUE_PAUSED', identity, 1, True, 1)
            task_queue.update(self.app, identity, {'paused': False, 'request_id': str(uuid4()), 'revision': 5})
            check('CREATED', following, 3, False, 0)
            detail = self.http(self.base)
            expected = self.service.get(self.plan['id'])
            expected['items'][0]['run_status'] = 'SUCCEEDED'
            self.assertEqual(detail, expected)
            self.assertEqual(runtime.run(following, self.app.tenant)['status'], 'SUCCEEDED')
        self.app.archive_task(identity, {'archived': True, 'revision': thread.view(identity)['archive']['revision']})
        self.assertTrue(self.progress()['tasks'][0]['archived'])
        check('SUCCEEDED', following, 3, False, 0)

    def test_inflight_duplicate_is_not_linked_until_its_source_is_confirmed(self):
        self.generate(self.task(), self.task(change_id='same-target'), auto_start=True)
        review = self.read()
        during = []

        def interrupted(identity):
            during.append(self.progress())
            raise RuntimeError('工作进程暂不可用')

        with patch.object(self.app, 'schedule', side_effect=interrupted), self.assertRaises(RuntimeError):
            self.service.dispatch(self.plan['id'], preview_id=review['preview_id'])
        failed = self.progress()
        self.assertEqual(during[0]['dispatch_state'], 'PENDING')
        self.assertEqual(failed, dict(during[0], dispatch_state='FAILED'))
        source, reuse = failed['items']
        self.assertEqual(reuse, {'id': 'daily-task-2', 'status': 'SKIPPED', 'run_id': None, 'existing_run_id': None})
        self.assertEqual([task['run_id'] for task in failed['tasks']], [source['run_id']])

    def test_pending_only_cancellation_and_effective_interruption(self):
        root = self.start(self.task())
        self.generate()
        store = self.app.control_store
        generation = store.request_cancellation(self.app.tenant, root)['generation']
        state, = self.progress()['tasks']
        self.assertEqual((state['status'], state['root_status']), ('CANCELLING', 'CREATED'))
        store.fail_cancellation(self.app.tenant, root, generation, '敏感错误')
        result = self.progress()
        self.assertEqual(result['tasks'][0]['status'], 'INTERRUPTED')
        self.assertNotIn('敏感错误', canonical(result))

    def test_deleted_and_foreign_references_never_return_partial_results(self):
        reused = self.start(self.task(2))
        self.generate(self.task(), self.task(2))
        original = self.dispatch(self.read())
        root = original['items'][0]['run_id']
        hidden = self.http('/api/daily-plans/missing/progress', status=404)
        store = self.app.control_store
        for path, value in (('$.id', 'forged'), ('$.items[0].run_id', reused),
                            ('$.items[0].task.agent_revision', 99), ('$.items[1].task.goal', '其他目标'),
                            ('$.pending_runs[0].goal', '原始目标不符'), ('$.pending_runs[0].run_id', 'missing')):
            with self.subTest(path=path):
                with store.transaction() as db:
                    db.execute("UPDATE workspace_daily_plans SET data=json_set(?,?,?)", (canonical(original), path, value))
                self.assertEqual(self.progress(status=404), hidden)
        with store.transaction() as db:
            db.execute('UPDATE workspace_daily_plans SET data=?', (canonical(original),))
        state = canonical(store.load(self.app.tenant, reused))
        for path in ('$.task.principal', '$.task.project_id', '$.task.tenant_id', '$.tenant_id', '$.run_id',
                     '$.task.conversation_context.task_id'):
            with self.subTest(path=path):
                with store.transaction() as db:
                    db.execute("""UPDATE runs SET state=json_set(json_remove(?,'$.snapshot.context_policy'),?,?)
                                  WHERE id=?""", (state, path, 'private-peer', reused))
                self.assertEqual(self.progress(status=404), hidden)
        with store.transaction() as db:
            db.execute('UPDATE runs SET state=? WHERE id=?', (state, reused))
            db.execute('DELETE FROM runs WHERE id=?', (root,))
        self.assertEqual(self.progress(status=404), hidden)
        self.http(self.base, status=404)

    def test_legacy_receipt_keeps_its_access_policy_but_progress_is_private(self):
        root = self.sent()
        store = self.app.control_store
        with store.transaction() as db:
            db.execute("""UPDATE runs SET state=json_set(json_remove(state,'$.snapshot.context_policy'),
                          '$.task.principal','other') WHERE id=?""", (root,))
        # Old public workspace runs still exposed their original status. No
        # current conversation or private display name may follow that link.
        self.assertEqual(self.http(self.base)['items'][0]['run_status'], 'CREATED')
        self.progress(status=404)
        with store.transaction() as db:
            db.execute("""UPDATE runs SET state=json_set(state,'$.snapshot.context_policy',json('{"enabled":true}'))
                          WHERE id=?""", (root,))
        self.http(self.base, status=403)
        self.progress(status=404)

    def test_conversation_turn_identity_scope_and_missing_members(self):
        root = self.sent()
        store = self.app.control_store
        thread = TaskConversations(self.app, store)
        self.app.runtime().run(root, self.app.tenant)
        with patch.object(self.app, 'schedule'):
            child = thread.append(root, {'revision': 1, 'content': '私密内容', 'request_id': 'next'})['submission']['run_id']
        hidden = self.http('/api/daily-plans/missing/progress', status=404)
        state = canonical(store.load(self.app.tenant, child))
        self.assertEqual(self.progress()['tasks'][0]['turn'], 2)
        for path in ('$.task.principal', '$.task.project_id', '$.task.source_run_id', '$.task.conversation_context.task_id',
                     '$.task.conversation_context.turn', '$.task.conversation_context.goal', '$.run_id'):
            with self.subTest(path=path):
                with store.transaction() as db:
                    db.execute("UPDATE runs SET state=json_set(?,?,?) WHERE id=?", (state, path, 'hidden', child))
                self.assertEqual(self.progress(status=404), hidden)
        with store.transaction() as db:
            db.execute('UPDATE runs SET state=? WHERE id=?', (state, child))
            db.execute("UPDATE task_conversations SET workspace='other'")
        self.assertEqual(self.progress(status=404), hidden)
        with store.transaction() as db:
            db.execute('UPDATE task_conversations SET workspace=?', (self.app.workspace['id'],))
            db.execute('DELETE FROM runs WHERE id=?', (child,))
        self.assertEqual(self.progress(status=404), hidden)
        with store.transaction() as db:
            db.execute('DELETE FROM task_conversation_turns WHERE number=1')
        self.assertEqual(self.progress(status=404), hidden)

    def test_concurrent_update_is_visible_on_the_next_snapshot(self):
        identity = self.sent()
        store = self.app.control_store
        before = self.progress()
        connect = store.connect
        changed = []

        def traced():
            db = connect()

            def on_sql(sql):
                if not changed and 'FROM runs r' in sql:
                    with connect() as writer:
                        writer.execute("UPDATE runs SET state=json_set(state,'$.status','WAITING_AUTH') WHERE id=?",
                                       (identity,))
                    changed.append(identity)

            db.set_trace_callback(on_sql)
            return db

        with patch.object(store, 'connect', side_effect=traced) as opened:
            self.assertEqual(self.progress(), before)
            self.assertEqual(opened.call_count, 1)
        self.assertEqual(changed, [identity])
        self.assertEqual(self.progress()['tasks'][0]['status'], 'WAITING_AUTH')

    def test_thousand_pending_tasks_one_read_only_snapshot_and_batched_receipts(self):
        identity = self.sent()
        store = self.app.control_store
        plan = self.service.get(self.plan['id'])
        tenant = self.app.tenant
        ids = [f'pending-{n}' for n in range(1005)]
        plan['pending_runs'] = [{'run_id': i, 'goal': i, 'status': 'CREATED'} for i in ids]
        headers = {'tenant_id': tenant, 'status': 'CREATED', 'created_at': 1, 'updated_at': 2,
                   'task': {'tenant_id': tenant, 'project_id': self.app.workspace['project_id'],
                            'principal': self.app.principal}}
        with store.transaction() as db:
            db.executemany('INSERT INTO runs(tenant_id,id,version,state) VALUES(?,?,0,?)',
                           ((tenant, i, canonical(dict(headers, run_id=i, task=dict(headers['task'], goal=i)))) for i in ids))
            db.execute('UPDATE workspace_daily_plans SET data=?', (canonical(plan),))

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
            for cls, names in ((Application, ('runtime', 'scoped', 'observe_jobs', 'start_task', 'create', 'schedule')),
                               (Store, ('transaction', 'event', 'load')), (TaskConversations, ('view', 'dispatch'))):
                for name in names:
                    stack.enter_context(patch.object(cls, name, side_effect=AssertionError(name)))
            result = self.progress()
            self.assertEqual(opened.call_count, 1)
            self.assertEqual([task['run_id'] for task in result['tasks']], [identity, *ids])
            self.assertEqual(result['pending_ids'], ids)
            self.assertLess(len(statements), 22)
            self.assertEqual({sql.split()[0].upper() for sql in statements}, {'BEGIN', 'SELECT', 'WITH', 'COMMIT'})
            statements.clear()
            plans = [{'items': [{'run_id': i} for i in ids[offset:offset + 16]]} for offset in range(0, len(ids), 16)]
            WorkspaceScheduler(self.app)._with_run_status(plans)
            self.assertEqual([item['run_status'] for plan in plans for item in plan['items']], ['CREATED'] * len(ids))
            self.assertEqual(sum('FROM runs' in sql for sql in statements), 1)


if __name__ == '__main__':
    unittest.main(verbosity=2)
