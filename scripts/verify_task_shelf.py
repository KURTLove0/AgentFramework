"""Check atomic task settings transfers in disposable, model-free workspaces."""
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
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.backups import create_backup, restore_backup, verify_backup
from agent_framework.runtime_config import ConfigConflict
from agent_framework.store import Store
from agent_framework.task_shelf import catalog, update
from agent_framework.web import Application, Handler
from agent_framework.workspaces import WorkspaceDeleted


EMPTY = {'draft': None, 'revision': 0, 'updated_at': None}
PRIVATE = '  核对私有目标 📦\n<img src=x>  '
SETTINGS = {'domain_pack_ref': 'general-assistant@1.0.0', 'goal': PRIVATE, 'change_id': '',
            'agent_id': 'agent-original', 'planner': 'mock', 'step': 2, 'max_steps': 100,
            'max_wall_seconds': 3600, 'source_run_id': 'source-run'}


def stash(goal=PRIVATE, revision=None):
    return {'action': 'stash', 'request_id': str(uuid4()), 'draft': {'goal': goal}, 'revision': revision}


def resume(identity, revision):
    return {'action': 'resume', 'request_id': str(uuid4()), 'id': identity, 'revision': revision}


def remove(identity):
    return {'action': 'remove', 'request_id': str(uuid4()), 'id': identity}


def receipt(data, revision, *, cleared=False, displaced=False):
    return {'request_id': data['request_id'], 'action': data['action'], 'id': data.get('id', data['request_id']),
            'revision': revision, 'displaced_id': data['request_id'] if displaced else None, 'cleared': cleared}


class TaskShelfTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory(prefix='agent-task-shelf-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.app = self.application()
        self.store = self.app.control_store

    def application(self, directory='workspace', **options):
        app = Application(self.root / directory, **options)
        self.addCleanup(app.close)
        return app

    def workspace(self):
        saved = self.app.workspaces.save({'name': '另一空间', 'business': '测试',
                                          'scenario': '核对', 'description': '', 'revision': 0})
        return self.app.scoped(saved['id'])

    def save(self, draft, revision=0):
        return self.app.save_task_draft({'draft': draft, 'revision': revision})

    def test_unmatched_and_null_versions_preserve_active_settings_and_sort_newest_first(self):
        self.assertEqual(catalog(self.app), {'items': [], 'active': EMPTY, 'receipt': None})
        active = self.save({'goal': '另一页已修改'})
        expected = []
        for index, revision in enumerate((None, 0, 2)):
            data = stash('暂存 ' + str(index), revision)
            now = 1700000000.5 + index
            with patch('agent_framework.task_shelf.time.time', return_value=now):
                saved = update(self.app, data)
            expected.insert(0, {'id': data['request_id'], 'draft': data['draft'], 'updated_at': now})
            self.assertEqual(saved, {'items': expected, 'active': active, 'receipt': receipt(data, 1)})
            self.assertEqual(catalog(self.app, data['request_id']), saved)
        self.assertEqual(self.app.task_draft(), active)
        self.assertEqual(catalog(self.app, str(uuid4())), catalog(self.app))
        self.assertEqual(self.app.runs()['runs'], [])

    def test_stash_uses_latest_form_content_and_clears_exactly_one_nonempty_revision(self):
        self.save({'goal': '自动保存的较早版本'})
        data = dict(stash(revision=1), draft=SETTINGS)
        saved = update(self.app, data)
        self.assertEqual(saved['receipt'], receipt(data, 2, cleared=True))
        self.assertEqual(saved['items'][0]['draft'], SETTINGS)
        self.assertEqual(saved['active']['revision'], 2)
        self.assertIsNone(saved['active']['draft'])
        self.assertIsInstance(saved['active']['updated_at'], float)
        self.assertEqual(saved['active'], self.app.task_draft())
        self.assertEqual(update(self.app, dict(data, draft=dict(reversed(list(SETTINGS.items()))))), saved)
        more = stash('当前草稿已空', 2)
        second = update(self.app, more)
        self.assertEqual(second['receipt'], receipt(more, 2))
        self.assertEqual(second['active'], saved['active'])
        with self.assertRaises(ConfigConflict):
            self.save({'goal': '迟到的自动保存'}, 1)
        self.assertEqual(catalog(self.app, data['request_id']), {**second, 'receipt': saved['receipt']})

    def test_resume_from_empty_and_repeated_exchange_preserve_original_settings(self):
        first = stash(revision=0)
        self.assertEqual(update(self.app, first)['receipt'], receipt(first, 0))
        start = resume(first['request_id'], 0)
        initial = update(self.app, start)
        self.assertEqual(initial['receipt'], receipt(start, 1))
        self.assertEqual(initial['active']['draft'], first['draft'])
        self.assertEqual(initial['items'], [])
        second = dict(stash(), draft=SETTINGS)
        update(self.app, second)
        swap = resume(second['request_id'], 1)
        result = update(self.app, swap)
        self.assertEqual(result['receipt'], receipt(swap, 2, displaced=True))
        self.assertEqual(result['active']['draft'], SETTINGS)
        self.assertEqual(result['items'], [{'id': swap['request_id'], 'draft': first['draft'],
                                            'updated_at': result['active']['updated_at']}])
        again = resume(swap['request_id'], 2)
        current = update(self.app, again)
        self.assertEqual(current['receipt'], receipt(again, 3, displaced=True))
        self.assertEqual(current['active']['draft'], first['draft'])
        self.assertEqual(current['items'][0]['draft'], SETTINGS)
        self.assertEqual(update(self.app, swap), {**current, 'receipt': result['receipt']})
        self.assertEqual(update(self.app, start), {**current, 'receipt': initial['receipt']})
        self.assertEqual(catalog(self.app, again['request_id']), current)

    def test_partial_or_empty_object_autosaves_are_never_dropped_on_exchange(self):
        self.save({})
        data = stash()
        update(self.app, data)
        take = resume(data['request_id'], 1)
        after = update(self.app, take)
        self.assertEqual(after['receipt'], receipt(take, 2, displaced=True))
        self.assertEqual(after['items'][0]['draft'], {})
        partial = {'planner': None, 'domain_pack_ref': None, 'change_id': '待确认'}
        self.save(partial, 2)
        recovered = update(self.app, resume(take['request_id'], 3))
        self.assertEqual(recovered['active']['draft'], {})
        self.assertEqual(recovered['items'][0]['draft'], partial)

    def test_delayed_task_submission_cleanup_cannot_clear_a_resumed_draft(self):
        prior = self.save({'goal': '较早填写的目标'})
        item = update(self.app, stash('重新取出的目标'))['items'][0]
        take = resume(item['id'], prior['revision'])
        resumed = update(self.app, take)
        task = {'runtime': 'mock', 'start': False, 'grant': False, 'clear_draft': True}
        stale = self.app.create({**task, **prior['draft'], 'draft_revision': prior['revision']})
        self.assertEqual(stale['task_draft'], resumed['active'])
        self.assertEqual(catalog(self.app, take['request_id']), resumed)
        current = self.app.create({**task, **item['draft'], 'draft_revision': resumed['active']['revision']})
        self.assertIsNone(current['task_draft']['draft'])
        self.assertEqual(current['task_draft']['revision'], 3)
        self.assertEqual(update(self.app, take), {**resumed, 'active': current['task_draft']})

    def test_remove_and_old_requests_cannot_revive_consumed_settings(self):
        data = stash()
        saved = update(self.app, data)
        deletion = remove(data['request_id'])
        removed = update(self.app, deletion)
        self.assertEqual(removed, {'active': EMPTY, 'items': [], 'receipt': receipt(deletion, 0)})
        self.save({'goal': '稍后另存的自动草稿'})
        latest = catalog(self.app)
        for payload, old in ((data, saved), (deletion, removed)):
            self.assertEqual(update(self.app, payload), {**latest, 'receipt': old['receipt']})
        for payload in (remove(data['request_id']), resume(data['request_id'], 1),
                        dict(data, revision=0), dict(data, draft={'goal': '不同目标'}),
                        dict(stash(), request_id=deletion['request_id'])):
            with self.subTest(payload=payload), self.assertRaises(ConfigConflict):
                update(self.app, payload)
        self.assertEqual(catalog(self.app), latest)
        with self.store.connect() as db:
            rows = [dict(row) for row in db.execute('SELECT * FROM task_shelf_receipts')]
            self.assertEqual(len(rows), 2)
            self.assertNotIn('私有目标', str(rows))
            self.assertEqual(db.execute('SELECT COUNT(*) FROM task_shelf').fetchone()[0], 0)
            for table in ('runs', 'events', 'grants', 'actions'):
                self.assertEqual(db.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0], 0)

    def test_exact_request_shapes_ids_revision_bounds_and_nonempty_goal(self):
        new = stash()
        identity = new['request_id']
        incoming, deletion = resume(identity, 0), remove(identity)
        invalid = [None, [], {}, dict(new, action=[]), dict(new, action='move'), dict(new, id=identity),
                   dict(incoming, revision=None), dict(incoming, draft={}), dict(deletion, revision=0),
                   dict(new, draft={}), dict(new, draft=None), stash('　\r\n ')]
        for payload in (new, incoming, deletion):
            invalid.extend({k: v for k, v in payload.items() if k != missing} for missing in payload)
            invalid.extend({**payload, field: 'other'} for field in ('workspace', 'tenant', 'principal', 'grant'))
        for value in (True, -1, 0.5, '1', [], 2**53):
            invalid.extend([dict(new, revision=value), dict(incoming, revision=value)])
        for value in (False, 7, '', 'A' * 36, '12345678-1234-1000-8000-123456789abc',
                      '12345678-1234-4000-7000-123456789abc', 'ABCDEFAB-1234-4000-8000-123456789abc'):
            invalid.extend([dict(new, request_id=value), dict(incoming, id=value), dict(deletion, id=value)])
            with self.assertRaises(ValueError):
                catalog(self.app, value)
        with patch.object(self.store, 'transaction', side_effect=AssertionError('unexpected write')):
            for index, data in enumerate(invalid):
                with self.subTest(index=index), self.assertRaises(ValueError) as error:
                    update(self.app, data)
                self.assertNotIn('私有目标', str(error.exception))

    def test_autosave_and_shelf_share_fields_and_reject_permissions(self):
        for key, value in (
                ('grant', True), ('consent', True), ('mcp_consent', True), ('execution_mode', 'auto'),
                ('agent_revision', 0), ('start', True), ('clear_draft', True), ('request_id', str(uuid4())),
                ('goal', '字' * 2001), ('goal', '\ud800'), ('goal', 3), ('change_id', 'x' * 101),
                ('source_run_id', '../other'), ('agent_id', 'bad id'), ('source_run_id', 0),
                ('domain_pack_ref', 'unknown'), ('domain_pack_ref', []), ('planner', 'unknown'), ('planner', {}),
                ('step', -1), ('step', 3), ('step', True), ('max_steps', 0), ('max_steps', 101),
                ('max_wall_seconds', 3601), ('max_wall_seconds', 0.5), ('max_steps', False)):
            draft = {**SETTINGS, key: value}
            with self.subTest(key=key, value=value):
                with self.assertRaises(ValueError):
                    self.save(draft)
                with self.assertRaises(ValueError) as error:
                    update(self.app, dict(stash(), draft=draft))
                self.assertNotIn('私有目标', str(error.exception))
        full = dict(SETTINGS, goal='📦' * 2000, change_id='仓' * 100)
        self.assertEqual(self.save(full)['draft'], full)
        self.assertEqual(update(self.app, dict(stash(), draft=full))['items'][0]['draft'], full)

    def test_full_shelf_allows_atomic_exchange_and_reuses_freed_capacity(self):
        saved = [stash('序号 ' + str(index)) for index in range(60)]
        for data in saved:
            update(self.app, data)
        active = self.save(SETTINGS)
        overflow = stash(revision=1)
        with self.assertRaisesRegex(ValueError, '60'):
            update(self.app, overflow)
        self.assertIsNone(catalog(self.app, overflow['request_id'])['receipt'])
        self.assertEqual(self.app.task_draft(), active)
        self.assertEqual(update(self.app, saved[0])['receipt'], receipt(saved[0], 0))
        swap = resume(saved[0]['request_id'], 1)
        after = update(self.app, swap)
        self.assertEqual(len(after['items']), 60)
        self.assertEqual(after['active']['draft'], saved[0]['draft'])
        self.assertEqual(after['items'][0]['draft'], SETTINGS)
        self.assertEqual(after['items'][0]['id'], swap['request_id'])
        update(self.app, remove(swap['request_id']))
        retry = update(self.app, overflow)
        self.assertEqual(len(retry['items']), 60)
        self.assertEqual(retry['active'], after['active'])
        self.assertFalse(retry['receipt']['cleared'])

    def test_private_items_receipts_and_active_drafts_across_scopes(self):
        self.save(SETTINGS)
        data = stash()
        original = update(self.app, data)
        for other in (self.application(principal='other'), self.application(tenant='other'), self.workspace()):
            self.assertEqual(catalog(other, data['request_id']), {'items': [], 'active': EMPTY, 'receipt': None})
            for operation in (remove(data['request_id']), resume(data['request_id'], 0)):
                with self.assertRaises(ConfigConflict):
                    update(other, operation)
            other_item = update(other, dict(data, draft={'goal': '独立草稿'}))
            self.assertEqual(other_item['items'][0]['draft']['goal'], '独立草稿')
            self.assertEqual(catalog(self.app, data['request_id']), original)
        current = self.app.workspace
        deleted = self.app.workspaces.lifecycle(current['id'], current['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            catalog(self.app, data['request_id'])
        for payload in (data, stash(), remove(data['request_id']), resume(data['request_id'], 1)):
            with self.assertRaises(WorkspaceDeleted):
                update(self.app, payload)
        self.app.workspaces.lifecycle(current['id'], deleted['revision'], False)
        self.assertEqual(catalog(self.app, data['request_id']), original)

    def race(self, left, right):
        gate = Barrier(2, timeout=5)

        def invoke(operation):
            gate.wait()
            try:
                return operation()
            except ConfigConflict:
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(invoke, [left, right]))

    def test_parallel_retry_and_double_stash_clear_only_the_matched_version(self):
        other = self.application()
        data = stash()
        one, two = self.race(lambda: update(self.app, data), lambda: update(other, data))
        self.assertEqual(one, two)
        self.assertEqual(len(one['items']), 1)
        self.save(SETTINGS)
        results = self.race(lambda: update(self.app, stash('左侧', 1)), lambda: update(other, stash('右侧', 1)))
        self.assertEqual(sum(result['receipt']['cleared'] for result in results), 1)
        current = catalog(self.app)
        self.assertEqual(current['active']['revision'], 2)
        self.assertCountEqual([item['draft']['goal'] for item in current['items']], [PRIVATE, '左侧', '右侧'])

    def test_two_consumers_cannot_both_take_or_remove_the_same_item(self):
        other = self.application()
        item = update(self.app, stash())['items'][0]
        take, deletion = resume(item['id'], 0), remove(item['id'])
        results = self.race(lambda: update(self.app, take), lambda: update(other, deletion))
        self.assertEqual(results.count(None), 1)
        current = catalog(self.app)
        self.assertEqual(current['items'], [])
        self.assertEqual(current['active']['draft'], item['draft'] if results[0] else None)
        loser = deletion if results[0] else take
        self.assertIsNone(catalog(self.app, loser['request_id'])['receipt'])

    def test_autosave_and_resume_use_the_same_revision_fence(self):
        other = self.application()
        original = self.save(SETTINGS)
        item = update(self.app, stash('取出的任务'))['items'][0]
        take = resume(item['id'], 1)
        changed = {'goal': '并发自动保存'}
        results = self.race(lambda: update(other, take), lambda: self.save(changed, 1))
        self.assertEqual(results.count(None), 1)
        current = catalog(self.app, take['request_id'])
        self.assertEqual(current['active']['revision'], 2)
        if results[0]:
            self.assertEqual(current, results[0])
            self.assertEqual(current['items'][0]['draft'], original['draft'])
            self.assertEqual(current['active']['draft'], item['draft'])
        else:
            self.assertEqual(current, {'items': [item], 'active': results[1], 'receipt': None})
        with self.assertRaises(ConfigConflict):
            update(self.app, resume(item['id'], 1))

    def test_catalog_reads_one_snapshot_even_if_an_exchange_commits_during_read(self):
        other = self.application()
        item = update(self.app, stash())['items'][0]
        swap = resume(item['id'], 0)
        before = catalog(self.app, swap['request_id'])
        original = self.app._task_draft

        def read_active(db):
            db.execute('PRAGMA query_only=ON')
            update(other, swap)
            return original(db)

        with patch.object(self.app, '_task_draft', side_effect=read_active), \
                patch.object(self.store, 'connect', wraps=self.store.connect) as opened:
            self.assertEqual(catalog(self.app, swap['request_id']), before)
        self.assertEqual(opened.call_count, 1)
        self.assertEqual(catalog(self.app, swap['request_id'])['receipt'], receipt(swap, 1))

    def test_failed_receipt_write_rolls_back_clearing_exchange_and_removal(self):
        self.save(SETTINGS)
        item = update(self.app, stash('已入箱'))['items'][0]
        before = catalog(self.app)
        connect = self.store.connect

        def fail_receipt():
            db = connect()
            db.set_authorizer(lambda action, table, *_: sqlite3.SQLITE_DENY
                              if action == sqlite3.SQLITE_INSERT and table == 'task_shelf_receipts'
                              else sqlite3.SQLITE_OK)
            return db

        for data in (stash(revision=1), resume(item['id'], 1), remove(item['id'])):
            with patch.object(self.store, 'connect', side_effect=fail_receipt), self.assertRaises(sqlite3.DatabaseError):
                update(self.app, data)
            self.assertEqual(catalog(self.app, data['request_id']), before)

    def test_pre_shelf_database_restart_and_restored_backup_keep_active_and_replay_fences(self):
        active = self.save(SETTINGS)
        with self.store.transaction() as db:
            db.execute('DROP TABLE task_shelf_receipts')
            db.execute('DROP TABLE task_shelf')
        with patch.object(self.app, 'control_store', Store(self.store.path, read_only=True)):
            self.assertEqual(catalog(self.app, str(uuid4())), {'active': active, 'items': [], 'receipt': None})
        self.app.close()
        app = self.application()
        self.assertEqual(catalog(app)['active'], active)
        first, second = stash('取出'), stash('删除')
        swap, deletion = resume(first['request_id'], 1), remove(second['request_id'])
        receipts = [(op, update(app, op)['receipt']) for op in (first, second, swap, deletion)]
        snapshot = catalog(app)
        app.close()
        backup = self.root / 'settings.zip'
        self.assertTrue(create_backup(self.root / 'workspace', backup)['valid'])
        verified = verify_backup(backup)
        self.assertTrue(verified['valid'])
        self.assertEqual(verified['contents']['counts']['shelved_tasks'], 1)
        self.assertEqual(verified['contents']['counts']['saved_task_drafts'], 1)
        self.assertTrue(restore_backup(backup, self.root / 'restored')['valid'])
        for directory in ('workspace', 'restored'):
            restored = self.application(directory)
            self.assertEqual(catalog(restored), snapshot)
            for operation, old in receipts:
                self.assertEqual(update(restored, operation), {**snapshot, 'receipt': old})
            self.assertEqual(catalog(restored)['items'][0]['draft'], SETTINGS)

    def http(self, suffix='', data=None, *, token=True, workspace=None):
        handler = Handler.__new__(Handler)
        handler.server = SimpleNamespace(application=self.app, server_address=('127.0.0.1', 9001), request_timeout=5)
        handler.headers = HTTPMessage()
        handler.path = '/api/task-shelf' + suffix
        handler.headers['Host'] = '127.0.0.1:9001'
        handler.headers['X-Agent-Workspace'] = workspace or self.app.workspace['id']
        if token:
            handler.headers['X-Agent-Token'] = self.app.token if token is True else token
        if data is not None:
            handler.connection = Mock()
            body = json.dumps(data).encode()
            handler.headers['Content-Type'] = 'application/json'
            handler.headers['Content-Length'] = str(len(body))
            handler.rfile = BytesIO(body)
        handler.reply = Mock()
        handler.dispatch(mutation=data is not None)
        handler.reply.assert_called_once()
        return handler.reply.call_args.args

    def test_session_guard_and_reconciliation_endpoints(self):
        data = stash()
        path = '/' + data['request_id']
        for token in (None, 'stale'):
            for suffix in ('', '/', path, path + '/'):
                self.assertEqual(self.http(suffix, token=token)[0], 403)
            self.assertEqual(self.http(data=data, token=token)[0], 403)
        self.assertEqual(self.http(path), (200, {'active': EMPTY, 'items': [], 'receipt': None}))
        self.assertEqual(self.http('?goal=private')[0], 400)
        self.assertEqual(self.http('/bad-id')[0], 400)
        status, result = self.http(data=data)
        self.assertEqual(status, 200)
        self.assertEqual(self.http(path), (200, result))
        self.assertEqual(self.http(data=data), (200, result))
        self.assertEqual(self.http(data=dict(data, revision=1))[0], 409)
        self.assertEqual(self.http(data=resume(data['request_id'], 1))[0], 409)
        self.assertEqual(self.http(path, workspace=self.workspace().workspace['id']),
                         (200, {'active': EMPTY, 'items': [], 'receipt': None}))
        self.assertEqual(self.http(data=remove(data['request_id']))[0], 200)
        self.assertEqual(self.http(data=remove(data['request_id']))[0], 409)
        self.assertEqual(self.http(path)[1]['items'], [])


if __name__ == '__main__':
    unittest.main(verbosity=2)
