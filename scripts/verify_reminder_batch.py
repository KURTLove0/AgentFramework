"""Private batch follow-ups in disposable mock workspaces, including recovery."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sqlite3
import sys
from threading import Barrier
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import verify_task_reminders as fixture
from agent_framework import reminder_batch as batch, task_reminders as reminders
from agent_framework.backups import create_backup, restore_backup, verify_backup
from agent_framework.runtime_config import ConfigConflict
from agent_framework.store import Store
from agent_framework.task_conversations import TaskConversations
from agent_framework.workspaces import WorkspaceDeleted


URL = '/api/task-reminders/batch'
PAST, FUTURE = fixture.PAST, fixture.FUTURE


def item(task, revision=1):
    return {'task_id': task, 'revision': revision}


def change(*items, due=None):
    data = {'request_id': str(uuid4()), 'action': 'complete', 'items': list(items)}
    if due is not None:
        data.update(action='reschedule', due_at=due)
    return data


def undo(data):
    return {'request_id': str(uuid4()), 'action': 'undo', 'original_id': data['request_id']}


class ReminderBatchTests(unittest.TestCase):
    def setUp(self):
        # Reuse the single-reminder HTTP fixture without rediscovering its tests.
        self.fx = fixture.TaskReminderTests()
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()
        self.app, self.store, self.a = self.fx.app, self.fx.store, self.fx.task
        self.b = self.fx.create('第二个任务名称')
        self.fx.save(fixture.schedule())
        reminders.update(self.app, self.b, fixture.schedule(due=FUTURE, note='单独记录 📦'))
        self.selection = item(self.a), item(self.b)

    def snapshot(self):
        return [reminders.read(self.app, task)['reminder'] for task in (self.a, self.b)]

    def assertRejected(self, data, status=409):
        before = self.snapshot()
        code, body = self.fx.request(URL, data)
        self.assertEqual(code, status, body)
        self.assertNotIn('单独记录', str(body))
        self.assertNotIn('第二个任务名称', str(body))
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.fx.request(URL + '/' + data['request_id'])[0], 404)

    def test_reschedule_order_noop_preserves_timestamp_replay_and_undo(self):
        before = self.snapshot()
        request = change(*reversed(self.selection), due=FUTURE)
        expected = {'receipt': {**request, 'original_id': None, 'items': [
            dict(item(self.b), result_revision=1), dict(item(self.a), result_revision=2)]}}
        with patch.object(batch.time, 'time', return_value=1700000001):
            self.assertEqual(self.fx.request(URL, request), (200, expected))
        self.assertEqual(self.snapshot(), [dict(before[0], due_at=FUTURE, revision=2, updated_at=1700000001), before[1]])
        self.assertEqual(self.fx.count(), 0)
        self.assertEqual(self.fx.request(URL + '/' + request['request_id']), (200, expected))
        reversal = undo(request)
        restored = {'receipt': {**reversal, 'due_at': None, 'items': [
            dict(item(self.b), result_revision=1), dict(item(self.a, 2), result_revision=3)]}}
        with patch.object(batch.time, 'time', return_value=FUTURE + 1):
            self.assertEqual(batch.update(self.app, request), expected)
            self.assertEqual(batch.update(self.app, reversal), restored)
        after = [dict(before[0], revision=3, updated_at=FUTURE + 1), before[1]]
        self.assertEqual(self.snapshot(), after)
        self.assertEqual(self.fx.count(), 1)
        for payload, receipt in ((request, expected), (reversal, restored)):
            self.assertEqual(batch.update(self.app, payload), receipt)
            self.assertEqual(batch.read(self.app, payload['request_id']), receipt)
        self.assertEqual(self.snapshot(), after)
        self.assertRejected(undo(request))
        self.assertRejected(undo(reversal))

    def test_completion_and_undo_do_not_touch_tasks_or_disclose_text(self):
        self.app.runtime().run(self.a, self.app.tenant)
        self.app.rename_task(self.a, {'name': '私人任务名', 'revision': 0})
        self.app.archive_task(self.a, {'archived': True, 'revision': 0})
        before = self.snapshot()
        tasks = [self.app.detail(task) for task in (self.a, self.b)]
        request = change(*self.selection)
        with patch.object(self.app, 'schedule', side_effect=AssertionError('unexpected dispatch')):
            result = batch.update(self.app, request)
            expected = {'receipt': {**request, 'due_at': None, 'original_id': None, 'items': [
                dict(i, result_revision=2) for i in self.selection]}}
            self.assertEqual(result, expected)
            self.assertEqual(self.fx.request('/api/attention')[1]['due_reminder_count'], 0)
            for old, new in zip(before, self.snapshot()):
                self.assertEqual(new, dict(old, status='completed', revision=2, updated_at=new['updated_at']))
            self.assertRejected(change(item(self.b, 2)))
            reversed_batch = batch.update(self.app, undo(request))
        self.assertEqual(self.fx.request('/api/operation-status')[1]['due_reminder_count'], 1)
        for old, new in zip(before, self.snapshot()):
            self.assertEqual(new, dict(old, revision=3, updated_at=new['updated_at']))
        for task, detail in zip((self.a, self.b), tasks):
            after = self.app.detail(task)
            for key in ('run', 'events', 'conversation', 'archive', 'task_name'):
                self.assertEqual(after[key], detail[key])
        with self.store.connect() as db:
            rows = [dict(r) for r in db.execute('SELECT * FROM reminder_batch_receipts')]
            self.assertEqual(len(rows), 2)
        for text in ('独立跟进备注', '单独记录', '私人任务名', '第二个任务名称'):
            self.assertNotIn(text, json.dumps([rows, result, reversed_batch], ensure_ascii=False))

    def test_later_edit_same_target_or_cancel_prevents_partial_write(self):
        first = change(*self.selection, due=FUTURE - 1)
        reminders.update(self.app, self.b, fixture.schedule(1, FUTURE - 1, note='邻页'))
        self.assertRejected(first)
        self.assertRejected(change(item(self.a), item('missing')))
        self.assertRejected(change(item(self.a), item(self.fx.create('尚未设置'), 0)))
        accepted = change(item(self.a), item(self.b, 2), due=FUTURE - 10)
        receipt = batch.update(self.app, accepted)
        self.assertEqual([row['due_at'] for row in self.snapshot()], [FUTURE - 10] * 2)
        reminders.update(self.app, self.b, fixture.schedule(3, FUTURE - 10, note='另页新内容'))
        self.assertRejected(undo(accepted))
        reminders.update(self.app, self.b, fixture.cancel(4))
        self.assertRejected(undo(accepted))
        self.assertRejected(change(item(self.a, 2), item(self.b, 5)))
        after = self.snapshot()
        self.assertEqual(batch.update(self.app, accepted), receipt)
        self.assertEqual(self.snapshot(), after)

    def test_session_routes_scope_and_deleted_workspace(self):
        data = change(*self.selection)
        url = URL + '/' + data['request_id']
        for token in (None, 'expired'):
            self.assertEqual(self.fx.request(URL, data, token=token)[0], 403)
            self.assertEqual(self.fx.request(url, token=token)[0], 403)
        self.assertEqual(self.fx.request(URL + '?x=1', data)[0], 400)
        self.assertEqual(self.fx.request(url + '?x=1')[0], 400)
        self.assertEqual(self.fx.request(url, data)[0], 404)
        self.assertEqual(self.fx.request(URL)[0], 404)
        self.assertEqual(self.fx.request(URL + '/invalid')[0], 400)
        self.assertEqual(self.fx.request(url)[1]['code'], 'reminder_receipt_missing')
        result = batch.update(self.app, data)
        self.assertEqual(self.fx.request(url), (200, result))
        other = self.fx.other_space()
        self.assertEqual(self.fx.request(url, workspace=other.workspace['id'])[0], 404)
        for app in (other, self.fx.application(tenant='other'), self.fx.application(principal='other')):
            with self.assertRaises(KeyError):
                batch.read(app, data['request_id'])
            for payload in (data, undo(data)):
                with self.assertRaises(ConfigConflict):
                    batch.update(app, payload)
            task = app.create({'goal': '隔离任务', 'runtime': 'mock', 'start': False,
                               'domain_pack_ref': 'general-assistant@1.0.0'})['run']['run_id']
            app.runtime().run(task, app.tenant)
            reminders.update(app, task, fixture.schedule())
            own = batch.update(app, dict(data, items=[item(task)]))
            self.assertEqual(batch.read(app, data['request_id']), own)
            self.assertEqual(batch.read(self.app, data['request_id']), result)
        for task in (self.a, self.b):
            self.app.runtime().run(task, self.app.tenant)
        ws = self.app.workspace
        deleted = self.app.workspaces.lifecycle(ws['id'], ws['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            batch.read(self.app, data['request_id'])
        with self.assertRaises(WorkspaceDeleted):
            batch.update(self.app, undo(data))
        self.app.workspaces.lifecycle(ws['id'], deleted['revision'], False)
        self.assertEqual(batch.read(self.app, data['request_id']), result)

    def test_recheck_ownership_for_children_receipts_and_undo(self):
        self.app.runtime().run(self.a, self.app.tenant)
        service = TaskConversations(self.app, self.store)
        with patch.object(self.app, 'schedule'):
            child = service.append(self.a, {'request_id': 'next', 'content': '后续消息',
                                            'revision': service.view(self.a)['revision']})['submission']['run_id']
        with self.store.transaction() as db:
            db.execute("""INSERT INTO task_reminders VALUES(?,?,?,?,1,'scheduled',?,'',?)""",
                       (self.app.tenant, self.app.workspace['id'], self.app.principal, child, PAST, PAST))
        self.assertRejected(change(item(self.a), item(child)))
        request = change(*self.selection)
        result = batch.update(self.app, request)
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET principal='other' WHERE id=?", (self.a,))
        self.assertEqual(self.fx.request(URL + '/' + request['request_id'])[0], 404)
        for data in (request, undo(request)):
            self.assertEqual(self.fx.request(URL, data)[0], 409)
        with self.store.transaction() as db:
            db.execute('UPDATE task_conversations SET principal=? WHERE id=?', (self.app.principal, self.a))
        self.assertEqual(batch.read(self.app, request['request_id']), result)
        self.assertEqual([row['revision'] for row in self.snapshot()], [2, 2])

    def test_validation_bounds_and_request_id_reuse(self):
        data = change(*self.selection, due=FUTURE)
        single = item(self.a)
        invalid = [
            {}, {'action': []}, dict(data, action='archive'), dict(data, note='私密'),
            dict(data, action='complete'), dict(data, original_id=None), dict(data, action='undo'),
            dict(undo(data), items=[]), dict(undo(data), original_id=None), dict(data, items=[]),
            dict(data, items=[single, single]), dict(data, items=[dict(single, extra=True)]),
            dict(data, items=[item('task-' + str(i)) for i in range(101)]),
        ]
        for value in (None, True, -1, 1.5, 2**53, '1', [], {}):
            invalid.append(dict(data, items=[item(self.a, value)]))
        for value in (None, 1, 'wrong', 'AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA',
                      '00000000-0000-1000-b000-000000000000', '00000000-0000-4000-0000-000000000000'):
            invalid.append(dict(data, request_id=value))
            invalid.append(dict(undo(data), original_id=value))
        for value in (None, True, '', '单独记录', 'a/b', 'x' * 101):
            invalid.append(dict(data, items=[item(value)]))
        for value in (PAST - 1, PAST, FUTURE + 1, float(FUTURE), True, None, str(FUTURE)):
            invalid.append(dict(data, due_at=value))
        before = self.snapshot()
        for payload in invalid:
            with self.subTest(payload=payload):
                status, error = self.fx.request(URL, payload)
                self.assertEqual(status, 400)
                self.assertNotIn('单独记录', str(error))
        self.assertEqual(self.snapshot(), before)
        with patch.object(batch.time, 'time', return_value=FUTURE - .5):
            self.assertRejected(dict(data, due_at=FUTURE - 1), 400)
            saved = batch.update(self.app, data)
        for different in (dict(data, due_at=FUTURE - 1), dict(data, items=list(reversed(self.selection))),
                          dict(data, items=[single]), dict(undo(data), request_id=data['request_id'])):
            self.assertEqual(self.fx.request(URL, different)[0], 409)
        self.assertEqual(batch.read(self.app, data['request_id']), saved)
        self.assertRejected(undo(change(single)))

    def test_100_items_in_one_scoped_selection_preserve_order(self):
        state = self.store.load(self.app.tenant, self.a)
        tasks = ['task-' + str(i) for i in range(100)]
        with self.store.transaction() as db:
            for task in tasks:
                db.execute('INSERT INTO runs(tenant_id,id,version,state) VALUES(?,?,?,?)',
                           (self.app.tenant, task, state['version'], json.dumps({**state, 'run_id': task})))
                db.execute("""INSERT INTO task_reminders VALUES(?,?,?,?,1,'scheduled',?,'',?)""",
                           (self.app.tenant, self.app.workspace['id'], self.app.principal, task, PAST, PAST))
        data = change(*(item(task) for task in reversed(tasks)))
        code, packet = self.fx.request(URL, data)
        self.assertEqual(code, 200)
        self.assertEqual(packet['receipt']['items'], [dict(i, result_revision=2) for i in data['items']])
        self.assertEqual(self.fx.count(), 1)
        self.assertEqual(self.fx.request(URL, undo(data))[0], 200)
        self.assertEqual(self.fx.count(), 101)

    def test_failure_writing_receipt_rolls_back_all_reminders(self):
        data = change(*self.selection)
        before = self.snapshot()
        with self.store.transaction() as db:
            db.execute("""CREATE TRIGGER simulate_failure BEFORE INSERT ON reminder_batch_receipts
                BEGIN SELECT RAISE(ABORT,'synthetic write failure'); END""")
        with self.assertRaisesRegex(sqlite3.IntegrityError, 'synthetic write failure'):
            batch.update(self.app, data)
        self.assertEqual(self.snapshot(), before)
        with self.assertRaises(KeyError):
            batch.read(self.app, data['request_id'])
        with self.store.transaction() as db:
            db.execute('DROP TRIGGER simulate_failure')
        self.assertEqual(batch.update(self.app, data), batch.read(self.app, data['request_id']))

    def test_two_connections_simultaneous_replay_conflict_and_single_undo(self):
        other = self.fx.application()
        gate = Barrier(2, timeout=5)

        def submit(app, data):
            gate.wait()
            try:
                return batch.update(app, data)
            except ConfigConflict:
                return None

        with ThreadPoolExecutor(2) as pool:
            def race(left, right):
                return list(pool.map(submit, (self.app, other), (left, right)))

            noop = change(item(self.b), due=FUTURE)
            before = self.snapshot()
            one, two = race(noop, noop)
            self.assertIsNotNone(one)
            self.assertEqual(one, two)
            self.assertEqual(race(undo(noop), undo(noop)).count(None), 1)
            self.assertEqual(self.snapshot(), before)
            left = change(*self.selection, due=FUTURE - 11)
            right = change(*reversed(self.selection))
            one, two = race(left, right)
            self.assertEqual([one, two].count(None), 1)
            self.assertEqual([row['revision'] for row in self.snapshot()], [2, 2])
            reversal = undo(left if one else right)
            one, two = race(reversal, reversal)
            self.assertIsNotNone(one)
            self.assertEqual(one, two)
        for prior, row in zip(before, self.snapshot()):
            self.assertEqual(row, dict(prior, revision=3, updated_at=row['updated_at']))

    def test_old_store_upgrade_restart_backup_restore_and_read_only_lookup(self):
        data = change(*self.selection, due=FUTURE - 55)
        with self.store.transaction() as db:
            db.execute('DROP TABLE reminder_batch_receipts')
        with patch.object(self.app, 'control_store', Store(self.store.path, read_only=True)):
            with self.assertRaises(KeyError):
                batch.read(self.app, data['request_id'])
        self.app.close()
        app = self.fx.application()
        packet = batch.update(app, data)
        app.close()
        backup = self.fx.root / 'snapshot.zip'
        self.assertTrue(create_backup(self.fx.root / 'data', backup)['valid'])
        self.assertTrue(verify_backup(backup)['valid'])
        self.assertTrue(restore_backup(backup, self.fx.root / 'restored')['valid'])
        for directory in ('data', 'restored'):
            current = self.fx.application(directory)
            with patch.object(current, 'control_store', Store(current.control_store.path, read_only=True)):
                self.assertEqual(batch.read(current, data['request_id']), packet)
            self.assertEqual(batch.update(current, data), packet)
            reversal = undo(data)
            restored = batch.update(current, reversal)
            current.close()
            reopened = self.fx.application(directory)
            self.assertEqual(batch.update(reopened, reversal), restored)
            self.assertEqual(batch.update(reopened, data), packet)
            for task, due in ((self.a, PAST), (self.b, FUTURE)):
                reminder = reminders.read(reopened, task)['reminder']
                self.assertEqual((reminder['due_at'], reminder['revision']), (due, 3))
            with self.assertRaises(ConfigConflict):
                batch.update(reopened, undo(data))


if __name__ == '__main__':
    unittest.main(verbosity=2)
