"""Verify private follow-ups using temporary SQLite databases and mock tasks."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPMessage
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from threading import Barrier
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import task_reminders as reminders
from agent_framework.backups import create_backup, restore_backup, verify_backup
from agent_framework.contracts import TaskContract
from agent_framework.runtime import legacy_registry_snapshot
from agent_framework.runtime_config import ConfigConflict
from agent_framework.store import Store
from agent_framework.task_conversations import TaskConversations
from agent_framework.task_exports import bundle_files
from agent_framework.web import Application, Handler
from agent_framework.workspaces import WorkspaceDeleted


PAST, FUTURE = 946684800, 4133980799
PRIVATE = '独立跟进备注 <📌>\n  第二行  '


def schedule(revision=0, due=PAST, note=PRIVATE):
    return {'revision': revision, 'status': 'scheduled', 'due_at': due, 'note': note}


def cancel(revision):
    return {'revision': revision, 'status': 'none', 'due_at': None, 'note': ''}


class TaskReminderTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory(prefix='agent-reminders-')
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.app = self.application()
        self.store = self.app.control_store
        self.task = self.create('首轮目标')

    def application(self, directory='data', **options):
        app = Application(self.root / directory, **options)
        self.addCleanup(app.close)
        return app

    def create(self, goal):
        return self.app.create({'goal': goal, 'runtime': 'mock', 'start': False,
                                'domain_pack_ref': 'general-assistant@1.0.0'})['run']['run_id']

    def count(self, app=None):
        app = app or self.app
        with app.control_store.read_snapshot() as db:
            return reminders.due_count(app, db)

    def save(self, data):
        return reminders.update(self.app, self.task, data)

    def other_space(self):
        space = self.app.workspaces.save({'name': '隔离空间', 'business': '测试',
                                          'scenario': '提醒', 'description': '', 'revision': 0})
        return self.app.scoped(space['id'])

    def test_create_reschedule_complete_reopen_cancel_and_replay(self):
        empty = {'task_id': self.task, 'title': '首轮目标', 'archived': False,
                 'reminder': {**cancel(0), 'updated_at': None}}
        self.assertEqual(reminders.read(self.app, self.task), empty)
        self.assertEqual(self.save(cancel(0)), empty)
        for payload, due in (
                (schedule(), 1),
                (schedule(1, FUTURE, ''), 0),
                (dict(schedule(2, FUTURE, ''), status='completed'), 0),
                (schedule(3), 1),
                (cancel(4), 0),
                (schedule(5), 1)):
            revision = payload['revision'] + 1
            now = 1730000000 + revision
            with patch.object(reminders.time, 'time', return_value=now + 0.75):
                receipt = self.save(payload)
            self.assertEqual(receipt, {**empty, 'reminder': {**payload, 'revision': revision, 'updated_at': now}})
            self.assertEqual(self.save(payload), receipt)
            self.assertEqual(reminders.read(self.app, self.task), receipt)
            self.assertEqual(reminders.catalog(self.app)['items'], [] if payload['status'] == 'none' else [receipt])
            self.assertEqual(self.count(), due)

    def test_stale_edits_and_cancellation_cannot_restore_or_replace_a_reminder(self):
        saved = self.save(schedule())
        self.assertEqual(self.save(schedule(1)), saved)
        for data in (schedule(0, note='冲突'), cancel(0), cancel(2)):
            with self.assertRaises(ConfigConflict):
                self.save(data)
        removed = self.save(cancel(1))
        self.assertEqual(removed['reminder']['revision'], 2)
        with self.store.connect() as db:
            row = db.execute('SELECT status,due_at,note FROM task_reminders').fetchone()
            self.assertEqual(tuple(row), ('none', None, ''))
        for data in (schedule(), schedule(1), dict(schedule(2), status='completed')):
            with self.assertRaises(ConfigConflict):
                self.save(data)
        reopened = self.save(schedule(2))
        for data in (cancel(1), schedule()):
            with self.assertRaises(ConfigConflict):
                self.save(data)
        self.assertEqual(reminders.read(self.app, self.task), reopened)

    def test_completion_preserves_both_time_and_note(self):
        with self.assertRaises(ConfigConflict):
            self.save(dict(schedule(), status='completed'))
        current = self.save(schedule())
        for payload in (schedule(1, FUTURE), schedule(1, note='更换备注')):
            with self.assertRaises(ConfigConflict):
                self.save(dict(payload, status='completed'))
        self.assertEqual(reminders.read(self.app, self.task), current)
        self.save(dict(schedule(1), status='completed'))
        self.assertEqual(self.count(), 0)
        self.save(cancel(2))
        self.assertEqual(reminders.catalog(self.app)['items'], [])

    def test_strict_payload_bounds_and_unicode_without_echo(self):
        malformed = [None, {}, [], {'note': PRIVATE}, dict(schedule(), principal='other'),
                     dict(schedule(), task_id=self.task), dict(cancel(0), due_at=PAST),
                     dict(cancel(0), note=PRIVATE)]
        for key, values in (
                ('revision', [None, True, -1, 0.0, '0', 2**53]),
                ('due_at', [None, False, str(PAST), float(PAST), PAST - 1, FUTURE + 1]),
                ('status', [None, True, [], {}, 'overdue', 'SCHEDULED']),
                ('note', [None, 0, False, {}, [], '📌' * 501, '\ud800', 'a\x00b'])):
            malformed.extend({**schedule(), key: value} for value in values)
        for data in malformed:
            with self.subTest(data=data), self.assertRaises(ValueError) as caught:
                self.save(data)
            self.assertNotIn('独立跟进备注', str(caught.exception))
        text = '📌' * 494 + ' \r\n\t中 '
        self.assertEqual(len(text), 500)
        saved = self.save(schedule(note=text))
        self.assertEqual(saved['reminder']['revision'], 1)
        self.assertEqual(reminders.read(self.app, self.task)['reminder']['note'], text)

    def test_due_boundary_renaming_archiving_and_catalog_order(self):
        now = 1700000000
        self.save(schedule(due=now))
        later = reminders.update(self.app, self.create('稍后跟进'), schedule(due=now + 1))
        earliest = reminders.update(self.app, self.create('已到期'), schedule())
        self.app.runtime().run(self.task, self.app.tenant)
        self.app.rename_task(self.task, {'name': '修改后的目标', 'revision': 0})
        self.app.archive_task(self.task, {'archived': True, 'revision': 0})
        current = reminders.read(self.app, self.task)
        self.assertEqual((current['title'], current['archived']), ('修改后的目标', True))
        with patch.object(reminders.time, 'time', return_value=now + 0.5):
            self.assertEqual(self.count(), 2)
            self.assertEqual(reminders.catalog(self.app), {'now': now, 'items': [earliest, current, later]})
            done = self.save(dict(schedule(1, now), status='completed'))
            self.assertEqual(self.count(), 1)
            self.assertEqual(reminders.catalog(self.app)['items'], [earliest, later, done])

    def test_scope_isolation_missing_roots_and_workspace_deletion(self):
        self.app.runtime().run(self.task, self.app.tenant)
        private = self.save(schedule())
        for app in (self.application(tenant='another'), self.application(principal='another'), self.other_space()):
            for task in (self.task, 'missing'):
                with self.assertRaisesRegex(KeyError, 'task unavailable'):
                    reminders.read(app, task)
                with self.assertRaisesRegex(KeyError, 'task unavailable'):
                    reminders.update(app, task, schedule(1))
            self.assertEqual(self.count(app), 0)
            self.assertEqual(reminders.catalog(app)['items'], [])
        space = self.app.workspace
        deleted = self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        for operation, args in ((reminders.read, (self.task,)), (reminders.update, (self.task, cancel(1))),
                                (reminders.catalog, ()), (self.count, ())):
            with self.assertRaises(WorkspaceDeleted):
                operation(self.app, *args)
        self.app.workspaces.lifecycle(space['id'], deleted['revision'], False)
        self.assertEqual(reminders.catalog(self.app)['items'], [private])

    def test_root_only_with_header_and_child_turns(self):
        service = TaskConversations(self.app, self.store)
        saved = self.save(schedule())
        service.abandon(self.task, {'request_id': 'abandoned', 'revision': 1})
        self.assertEqual(reminders.read(self.app, self.task), saved)
        self.app.runtime().run(self.task, self.app.tenant)
        revision = service.view(self.task)['revision']
        with patch.object(self.app, 'schedule'):
            child = service.append(self.task, {'request_id': 'next', 'revision': revision,
                                               'content': '继续'})['submission']['run_id']
        legacy = self.store.create(TaskContract(principal=self.app.principal),
                                   legacy_registry_snapshot(), 'normal')['run_id']
        for task in (child, legacy):
            with self.assertRaises(KeyError):
                reminders.read(self.app, task)
            with self.assertRaises(KeyError):
                reminders.update(self.app, task, schedule())
        self.assertEqual(reminders.catalog(self.app)['items'], [saved])
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET principal='another'")
        self.assertEqual(self.count(), 0)
        self.assertEqual(reminders.catalog(self.app)['items'], [])
        with self.assertRaises(KeyError):
            self.save(cancel(1))

    def test_invalidated_checkpoint_excludes_existing_reminder_from_all_reads(self):
        self.save(schedule())
        original = json.dumps(self.store.load(self.app.tenant, self.task))
        for key, value in (('run_id', 'other'), ('tenant_id', 'other'), ('task.tenant_id', 'other'),
                           ('task.project_id', 'other'), ('task.principal', 'other'),
                           ('task.conversation_context.turn', 2), ('snapshot.compiled_agent.hash', None)):
            with self.subTest(key=key):
                with self.store.transaction() as db:
                    db.execute('UPDATE runs SET state=json_set(?,?,?) WHERE id=?',
                               (original, '$.' + key, value, self.task))
                self.assertEqual(self.count(), 0)
                self.assertEqual(reminders.catalog(self.app)['items'], [])
                with self.assertRaises(KeyError):
                    reminders.read(self.app, self.task)
                with self.assertRaises(KeyError):
                    self.save(schedule())

    def test_parallel_writers_share_receipt_or_report_conflict(self):
        other = self.application()
        gate = Barrier(2, timeout=5)

        def submit(app, payload):
            gate.wait()
            try:
                return reminders.update(app, self.task, payload)
            except ConfigConflict:
                return None

        with ThreadPoolExecutor(2) as pool:
            one, two = pool.map(submit, [self.app, other], [schedule(), schedule()])
            self.assertIsNotNone(one)
            self.assertEqual(one, two)
            race = list(pool.map(submit, [self.app, other], [schedule(1, FUTURE), cancel(1)]))
        self.assertEqual(race.count(None), 1)
        receipt = race[0] or race[1]
        self.assertEqual(receipt['reminder']['revision'], 2)
        for app in (self.app, other):
            self.assertEqual(reminders.read(app, self.task), receipt)

    def test_attention_is_snapshot_consistent_and_never_reads_notes(self):
        self.save(schedule())

        def guard(action, table, column, *_):
            if action == sqlite3.SQLITE_READ and (table, column) == ('task_reminders', 'note'):
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        with self.store.read_snapshot() as db:
            db.execute('PRAGMA query_only=ON')
            db.set_authorizer(guard)
            self.assertEqual(reminders.due_count(self.app, db), 1)
            self.save(cancel(1))
            with patch.object(self.store, 'connect', side_effect=AssertionError('extra connection')):
                self.assertEqual(reminders.due_count(self.app, db), 1)
        self.assertEqual(self.count(), 0)

    def test_list_and_count_cover_more_than_one_draft_lookup_batch(self):
        state = self.store.load(self.app.tenant, self.task)
        ids = [f'task-{number}' for number in range(125)]
        with self.store.transaction() as db:
            for index, task in enumerate(ids):
                db.execute('INSERT INTO runs(tenant_id,id,version,state) VALUES(?,?,?,?)',
                           (self.app.tenant, task, state['version'], json.dumps({**state, 'run_id': task})))
                db.execute("""INSERT INTO task_reminders VALUES(?,?,?,?,1,'scheduled',?,'',?)""",
                           (self.app.tenant, self.app.workspace['id'], self.app.principal, task, PAST + index, PAST))
        queries = []
        connect = self.store.connect

        def read_only():
            db = connect()
            db.execute('PRAGMA query_only=ON')
            db.set_trace_callback(queries.append)
            return db

        with patch.object(self.store, 'connect', side_effect=read_only) as opened:
            rows = reminders.catalog(self.app)['items']
            self.assertEqual(self.count(), len(ids))
        self.assertEqual([row['task_id'] for row in rows], ids)
        self.assertEqual(opened.call_count, 2)
        self.assertLessEqual(sum(q.strip().startswith('SELECT') for q in queries), 6)

    def test_no_task_mutation_search_index_or_export_of_private_notes(self):
        self.app.runtime().run(self.task, self.app.tenant)
        before = self.app.detail(self.task)
        saved = self.save(schedule())
        with patch.object(self.store, 'transaction', side_effect=AssertionError('unexpected write')), \
                patch.object(self.store, 'load', side_effect=AssertionError('loaded a run')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('loaded task detail')):
            self.assertEqual(reminders.read(self.app, self.task), saved)
            self.assertEqual(reminders.catalog(self.app)['items'], [saved])
        after = self.app.detail(self.task)
        for key in ('run', 'events', 'conversation'):
            self.assertEqual(before[key], after[key])
        self.assertEqual(self.app.runs({'search': '独立跟进备注'})['filtered_total'], 0)
        attention = self.app.attention()
        self.assertEqual(attention['due_reminder_count'], 1)
        for obj in (after, self.app.runs(), self.app.run_export(self.task), attention):
            self.assertNotIn('独立跟进备注', json.dumps(obj, ensure_ascii=False))
        for raw in bundle_files(self.app, self.task).values():
            self.assertNotIn('独立跟进备注'.encode(), raw)

    def test_read_only_old_data_upgrade_restart_and_backup_round_trip(self):
        with self.store.transaction() as db:
            db.execute('DROP TABLE task_reminders')
        with patch.object(self.app, 'control_store', Store(self.store.path, read_only=True)):
            self.assertEqual(reminders.read(self.app, self.task)['reminder']['revision'], 0)
            self.assertEqual(reminders.catalog(self.app)['items'], [])
            self.assertEqual(self.count(), 0)
        self.app.close()
        self.app = self.application()
        live = self.save(schedule())
        task = self.create('已取消')
        reminders.update(self.app, task, schedule())
        removed = reminders.update(self.app, task, cancel(1))
        self.app.close()
        backup = self.root / 'backup.zip'
        self.assertTrue(create_backup(self.root / 'data', backup)['valid'])
        self.assertTrue(verify_backup(backup)['valid'])
        self.assertTrue(restore_backup(backup, self.root / 'restored')['valid'])
        for directory in ('data', 'restored'):
            app = self.application(directory)
            self.assertEqual(reminders.catalog(app)['items'], [live])
            self.assertEqual(reminders.update(app, task, cancel(1)), removed)
            self.assertEqual(self.count(app), 1)
            with self.assertRaises(ConfigConflict):
                reminders.update(app, task, schedule())

    def request(self, path, payload=None, *, token=True, workspace=None):
        handler = Handler.__new__(Handler)
        handler.server = SimpleNamespace(application=self.app, server_address=('127.0.0.1', 9001), request_timeout=5)
        handler.headers = HTTPMessage()
        handler.path = path
        handler.headers['Host'] = '127.0.0.1:9001'
        handler.headers['X-Agent-Workspace'] = workspace or self.app.workspace['id']
        if token:
            handler.headers['X-Agent-Token'] = self.app.token if token is True else token
        if payload is not None:
            body = json.dumps(payload).encode()
            handler.headers['Content-Type'] = 'application/json'
            handler.headers['Content-Length'] = str(len(body))
            handler.connection = Mock()
            handler.rfile = BytesIO(body)
        handler.reply = Mock()
        handler.dispatch(mutation=payload is not None)
        handler.reply.assert_called_once()
        return handler.reply.call_args.args

    def test_picker_paginates_only_accessible_conversations_and_keeps_archived_titles(self):
        path = '/api/task-reminders/targets'
        self.save(schedule())
        self.app.runtime().run(self.task, self.app.tenant)
        self.app.rename_task(self.task, {'name': 'Review archive', 'revision': 0})
        self.app.archive_task(self.task, {'archived': True, 'revision': 0})
        second = self.create('Review next')
        legacy = self.store.create(TaskContract(principal=self.app.principal),
                                   legacy_registry_snapshot(), 'normal')['run_id']
        history = {'visibility': 'all', 'sort': 'updated_desc'}
        self.assertIn(legacy, {row['run_id'] for row in self.app.runs(history)['runs']})
        for token in (None, 'stale'):
            self.assertEqual(self.request(path, token=token)[0], 403)
        for query in ('?limit=1&limit=2', '?note=secret', '?visibility=all'):
            self.assertEqual(self.request(path + query)[0], 400)
        foreign = self.app.runs(dict(history, limit=1))['next_cursor']
        self.assertEqual(self.request(path + '?limit=1&cursor=' + foreign)[0], 400)
        status, first = self.request(path + '?limit=1')
        self.assertEqual(status, 200)
        self.assertEqual(set(first), {'runs', 'next_cursor'})
        self.assertTrue(first['next_cursor'])
        status, last = self.request(path + '?limit=1&cursor=' + first['next_cursor'])
        self.assertEqual(status, 200)
        self.assertIsNone(last['next_cursor'])
        rows = first['runs'] + last['runs']
        self.assertCountEqual(rows, [
            {'run_id': self.task, 'title': 'Review archive', 'archive': {'archived': True}},
            {'run_id': second, 'title': 'Review next', 'archive': {'archived': False}}])
        for row in rows:
            self.assertEqual(self.request('/api/tasks/' + row['run_id'] + '/reminder')[0], 200)
        self.assertEqual(self.request(path + '?search=archive')[1]['runs'],
                         [row for row in rows if row['run_id'] == self.task])
        self.assertEqual(self.request(path, workspace=self.other_space().workspace['id'])[1]['runs'], [])

    def test_http_session_scope_and_conflict_receipts(self):
        catalog = '/api/task-reminders'
        path = f'/api/tasks/{self.task}/reminder'
        for token in (None, 'stale'):
            for route in (catalog, path, path + '/'):
                self.assertEqual(self.request(route, token=token)[0], 403)
            self.assertEqual(self.request(path, schedule(), token=token)[0], 403)
        for route in (catalog, path):
            self.assertEqual(self.request(route + '?note=secret')[0], 400)
        self.assertEqual(self.request(path, dict(schedule(), principal='other'))[0], 400)
        status, saved = self.request(path, schedule())
        self.assertEqual(status, 200)
        self.assertEqual(self.request(path), (200, saved))
        self.assertEqual(self.request(path, schedule()), (200, saved))
        self.assertEqual(self.request(path, cancel(0))[0], 409)
        self.assertEqual(self.request(catalog)[1]['items'], [saved])
        self.assertEqual(self.request('/api/attention')[1]['due_reminder_count'], 1)
        self.assertEqual(self.request('/api/operation-status')[1]['due_reminder_count'], 1)
        self.assertEqual(self.request('/api/operation-status',token='stale')[0], 403)
        other = self.other_space().workspace['id']
        self.assertEqual(self.request(path, workspace=other)[0], 404)
        self.assertEqual(self.request(path, schedule(), workspace=other)[0], 404)
        self.assertEqual(self.request(catalog, workspace=other)[1]['items'], [])
        self.assertEqual(self.request('/api/operation-status',workspace=other)[1]['due_reminder_count'], 0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
