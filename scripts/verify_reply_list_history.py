"""Reply-list history and restore against isolated mock workspaces and the real HTTP handler."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import verify_reply_list_repair as fixture, verify_reply_quote
from agent_framework import reply_list_history as history, reply_lists, reply_quote
from agent_framework.backups import create_backup, restore_backup
from agent_framework.runtime_config import ConfigConflict
from agent_framework.web import Application


def restore(revision=2, version=1, title='还原后的清单', available=(1,)):
    return {'revision': revision, 'version': version, 'title': title,
            'available': list(available), 'request_id': str(uuid4())}


class ListHistoryTests(unittest.TestCase):
    def setUp(self):
        self.base = fixture.ListRepairTests()
        self.addCleanup(self.base.doCleanups)
        self.base.setUp()
        self.app, self.store, self.fx = self.base.app, self.base.store, self.base.fx
        self.first, self.identity = self.base.first, self.base.identity
        self.path, self.request = self.base.path + '/history', self.base.http.request

    def save(self, revision, *items, title='例会记录', identity=None):
        return reply_lists.update(self.app, {'id': identity or self.identity, 'revision': revision,
                                             'title': title, 'items': list(items) or [self.first]})['item']

    def read(self, version=None, status=200, **options):
        path = self.path if version is None else self.path + '/' + str(version)
        code, body = self.request(None, method='GET', path=path, **options)
        self.assertEqual(code, status, body)
        return body

    def post(self, data, status=200, **options):
        code, body = self.request(data, path=self.path+'/restore', **options)
        self.assertEqual(code, status, body)
        return body

    def rows(self):
        with self.store.read_snapshot() as db:
            return [dict(row) for row in db.execute('SELECT * FROM reply_list_history ORDER BY id,revision')]

    def test_save_replay_and_restore_keep_only_versioned_references(self):
        self.fx.seed(self.first, report={'content': '正文必须留在原记录', 'other': '内部工具材料'})
        second = self.base.marked(self.fx.create('second'))
        old = self.save(0, second, self.first)
        original = self.base.detail()
        self.assertEqual(self.read(), {'id': self.identity, 'revision': 1, 'versions': [], 'last_restore': None})
        current = self.save(1, title='调整后')
        self.assertEqual(self.save(1, title='调整后'), current)
        self.assertEqual(self.read(), {'id': self.identity, 'revision': 2, 'last_restore': None,
                                        'versions': [{k: v for k, v in old.items() if k != 'id'}]})
        self.assertEqual(self.read(1), {'id': self.identity, 'revision': 2, 'version': original, 'restorable': True})
        row, = self.rows()
        self.assertEqual(json.loads(row['items']), [second, self.first])
        for secret in ('正文必须留在原记录', '内部工具材料', '内部指令', 'marked_at', 'has_sources'):
            self.assertNotIn(secret, str(row))
        unaffected = self.base.records()
        data = restore(title='　恢复 📦 ', available=[1, 2])
        expected = {'id': self.identity, 'revision': 3, 'version': 1,
                    'request_id': data['request_id'], 'title': '恢复 📦', 'count': 2}
        self.assertEqual(self.post(data), expected)
        self.assertEqual(self.read()['last_restore'], expected)
        self.assertEqual(self.base.detail()['items'], original['items'])
        for name, contents in self.base.records().items():
            if name != 'reply_lists':
                self.assertEqual(contents, unaffected[name])
        rows = self.rows()
        self.assertEqual(self.post(data), expected)
        self.post(dict(data, title='同号变更'), 409)
        self.post(dict(data, revision=3), 409)
        self.post(dict(data, request_id=str(uuid4())), 409)
        self.assertEqual(self.rows(), rows)
        self.save(3, title='新的选择')
        self.assertIsNone(self.read()['last_restore'])
        self.post(data, 409)
        self.assertEqual(self.read(3)['version']['title'], '恢复 📦')

    def test_repair_snapshots_and_all_missing_restore_keep_original_mark_revisions(self):
        self.save(0)
        fixture.toggle(self.app, self.first, 1, False)
        missing = self.base.detail()
        request = fixture.selected(fixture.choice(self.first, 1))
        self.assertEqual(self.base.request(request)[0], 200)
        self.assertEqual(self.base.request(request)[0], 409)
        self.assertEqual(self.read(1)['version'], missing)
        self.assertTrue(self.read(1)['restorable'])
        self.assertEqual(len(self.rows()), 1)
        marks = self.base.records()['reply_marks']
        self.post(restore(), 409)
        self.post(restore(available=[]))
        self.assertEqual(self.base.detail()['items'], [None])
        self.assertEqual(self.base.records()['reply_marks'], marks)
        self.assertEqual(self.read(2)['version']['items'][0]['revision'], 3)
        candidate, = self.base.preview(3)
        self.assertTrue(candidate['marked'])
        self.assertEqual(candidate['revision'], 3)
        self.assertEqual(self.base.request(fixture.selected(fixture.choice(self.first, 1, 3, True), revision=3))[0], 200)
        self.assertEqual(self.base.records()['reply_marks'], marks)
        self.assertEqual(self.read(3)['version']['items'], [None])
        self.assertIsNone(self.read()['last_restore'])

    def test_mark_or_execution_change_requires_exact_availability_and_preserves_order(self):
        second = self.base.marked(self.fx.create('second'))
        third = self.base.marked(self.fx.create('third'))
        self.save(0, second, self.first, third)
        self.save(1)
        self.assertTrue(all(self.read(1)['version']['items']))
        fixture.toggle(self.app, second, 1, False)
        self.fx.seed(third, version=third['checkpoint_version']+1)
        old = self.read(1)
        self.assertTrue(old['restorable'])
        self.assertEqual(old['version']['items'], [None, self.base.detail()['items'][0], None])
        for available in ([1, 2, 3], [1], [], [2, 4]):
            self.post(restore(available=available), 409)
        self.post(restore(available=[2]))
        self.assertEqual(self.base.detail()['items'], old['version']['items'])
        with self.store.read_snapshot() as db:
            source = db.execute('SELECT items FROM reply_lists WHERE id=?', (self.identity,)).fetchone()
        self.assertEqual(json.loads(source['items']), [second, self.first, third])

    def test_withdrawn_source_and_its_descendant_are_hidden_and_block_restore(self):
        asset = verify_reply_quote.publish_knowledge(self.app, 'orchidshipment 隐私材料')
        root = self.base.marked(self.fx.create('orchidshipment'))
        verify_reply_quote.publish_knowledge(self.app, 'anotherquery ' + 'x'*11970)
        child = self.base.marked(self.fx.follow_up(root['task_id']), root['task_id'])
        self.save(0, child, self.first, root)
        self.save(1, title='当前清单')
        self.assertTrue(self.read(1)['restorable'])
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        original = self.base.detail()
        old = self.read(1)
        self.assertFalse(old['restorable'])
        self.assertEqual(old['version']['items'], [None, original['items'][0], None])
        for secret in [asset['ref'], '隐私材料', root['run_id'], child['run_id'], 'orchidshipment']:
            self.assertNotIn(secret, str(old))
        for available in ([1, 2, 3], [2], []):
            self.post(restore(available=available), 409)
        self.assertEqual(self.base.detail(), original)
        self.assertIsNone(self.read()['last_restore'])

    def test_limit_order_gaps_and_restore_of_the_oldest_retained_version(self):
        with patch.object(reply_lists.time, 'time', return_value=123):
            for rev in range(13):
                self.save(rev, title='清单 '+str(rev+1))
        self.assertEqual([i['revision'] for i in self.read()['versions']], list(range(12, 2, -1)))
        self.assertEqual(len(self.rows()), 10)
        for version in (1, 2, 13, 14):
            self.read(version, 409)
            self.post(restore(13, version), 409)
        payload = restore(13, 3)
        saved = self.post(payload)
        self.assertEqual(self.post(payload), saved)
        self.assertEqual(self.read()['last_restore'], saved)
        self.read(3, 409)
        # Simulate an intervening release that changed the list without recording its predecessor.
        with self.store.transaction() as db:
            db.execute('UPDATE reply_lists SET revision=25')
        self.assertIsNone(self.read()['last_restore'])
        self.save(25)
        self.assertEqual([i['revision'] for i in self.read()['versions']], [25, *range(13, 4, -1)])
        self.assertEqual(len(self.rows()), 10)

    def test_strict_paths_body_ids_and_duplicate_titles(self):
        self.save(0)
        self.save(1, title='当前')
        self.save(0, identity='rl-'+str(uuid4()), title='已占用')
        good, before = restore(), self.rows()
        for token in (None, 'stale'):
            self.read(status=403, token=token)
            self.read(1, status=403, token=token)
            self.post(good, 403, token=token)
        for version in ('0', '01', '-1', '1.0', '1e3', 'abc', str(2**53), '1?title=x'):
            self.read(version, 400)
        self.read('restore', 405)
        for suffix in ('', '/1'):
            self.assertEqual(self.request(good, path=self.path+suffix)[0], 405)
        self.assertEqual(self.request(good, path=self.path+'/restore?version=1')[0], 400)
        self.assertEqual(self.request(None, method='GET', path=self.path+'?workspace_id=other')[0], 400)
        self.assertEqual(self.request(None, method='GET', path='/api/reply-lists/wrong/history')[0], 400)
        self.post(good, 403, headers={'Origin': 'https://other.invalid'})
        self.post(good, 415, headers={'Content-Type': 'text/plain'})
        invalid = [None, [], {}, dict(good, id=self.identity), dict(good, items=[self.first]),
                   dict(good, principal='other'), b'{"revision":2,"revision":2}']
        invalid.extend({k: v for k, v in good.items() if k != key} for key in good)
        for key, values in {
            'revision': [None, True, 0, 2**53, 1.5, '2'],
            'version': [False, '1', 1.0, 0, -1, 2**53],
            'request_id': ['', None, True, 'invalid', 'abcdef12-2222-1222-8222-123456789abc',
                           'abcdef12-2222-4222-0222-123456789abc', 'ABCDEF12-2222-4222-8222-123456789ABC'],
            'title': [None, ' ', '名称\n', 'a'*61, 'a\x00b', '已占用', '　已占用　'],
            'available': [None, False, {}, '1', [False], [0], [1.0], ['1'], [1, 1], [2, 1], [51], [1]*51],
        }.items():
            invalid.extend({**good, key: value} for value in values)
        for data in invalid:
            with self.subTest(data=data):
                self.post(data, 400)
        self.assertEqual(self.rows(), before)
        self.assertEqual(self.base.detail()['revision'], 2)

    def test_workspace_principal_tenant_and_list_isolation(self):
        self.save(0)
        self.save(1)
        other = 'rl-' + str(uuid4())
        self.save(0, identity=other, title='另一个清单')
        self.save(1, identity=other, title='另一个清单')
        space = self.app.workspaces.save({'name': '其他空间', 'business': '测试', 'scenario': '隔离',
                                         'description': '', 'revision': 0})

        def missing(**options):
            for version in (None, 1):
                body = self.read(version, 404, **options)
                self.assertEqual(body['code'], 'reply_list_missing')
                self.assertNotIn(self.identity, str(body))
            self.post(restore(), 409, **options)

        missing(workspace=space['id'])
        for app in (self.fx.application(principal='another'), self.fx.application(tenant='another')):
            with patch.object(self.base.http.server, 'application', app):
                missing()
        submitted = restore()
        self.post(submitted)
        with self.assertRaises(ConfigConflict):
            history.restore(self.app, other, dict(submitted, title='别的标题'))
        self.assertEqual(history.catalog(self.app, other)['revision'], 2)
        original = self.app.workspaces.get(self.app.workspace['id'])
        deleted = self.app.workspaces.lifecycle(original['id'], original['revision'], True)
        self.read(status=404)
        self.post(restore(3), 409)
        self.app.workspaces.lifecycle(original['id'], deleted['revision'], False)
        self.assertEqual(self.read()['revision'], 3)
        deletion = {'id': self.identity, 'revision': 3, 'delete': True}
        first = reply_lists.update(self.app, deletion)
        self.assertEqual(reply_lists.update(self.app, deletion), first)
        missing()
        self.assertEqual([row['id'] for row in self.rows()], [other])

    def test_no_history_at_upgrade_and_orphan_cleanup_after_old_service_delete(self):
        self.save(0)
        with self.store.transaction() as db:
            db.execute('DROP TABLE reply_list_history')
        upgraded = self.fx.application()
        self.assertEqual(history.catalog(upgraded, self.identity)['versions'], [])
        self.save(1)
        self.post(restore())
        other = 'rl-'+str(uuid4())
        self.save(0, identity=other, title='保留')
        self.save(1, identity=other, title='保留')
        with self.store.transaction() as db:
            db.execute('UPDATE reply_lists SET title=NULL,items=NULL,revision=revision+1 WHERE id=?',
                       (self.identity,))
        self.assertEqual(len(self.rows()), 3)
        self.read(status=404)
        restarted = self.fx.application()
        self.assertEqual([row['id'] for row in self.rows()], [other])
        self.assertEqual(len(history.catalog(restarted, other)['versions']), 1)
        with self.store.transaction() as db:
            db.execute('DELETE FROM reply_lists WHERE id=?', (other,))
        self.fx.application()
        self.assertEqual(self.rows(), [])

    def test_read_snapshot_includes_live_marks_and_cannot_mix_a_peer_change(self):
        self.save(0)
        self.save(1)
        expected = self.read(1)
        peer, resolve, connect = self.fx.application(), reply_quote.resolve, self.store.connect

        def readonly():
            db = connect()
            db.execute('PRAGMA query_only=ON')
            return db

        def after_validation(*args):
            result = resolve(*args)
            fixture.toggle(peer, self.first, 1, False)
            return result

        with patch.object(self.store, 'connect', side_effect=readonly) as opened, \
                patch.object(self.app, 'scoped', side_effect=AssertionError('registry bootstrap')), \
                patch.object(self.store, 'transaction', side_effect=AssertionError('unexpected write')), \
                patch.object(reply_quote, 'resolve', side_effect=after_validation) as called:
            self.assertEqual(self.read(workspace=False)['revision'], 2)
            self.assertEqual(self.read(1), expected)
            self.assertEqual(opened.call_count, 2)
            called.assert_called_once()
        self.assertEqual(self.read(1)['version']['items'], [None])
        self.post(restore(), 409)

    def test_concurrent_restores_only_one_transition_and_receipt(self):
        self.save(0)
        self.save(1)
        peer = self.fx.application()

        def race(one, two):
            barrier = Barrier(2)

            def worker(app, payload):
                barrier.wait(timeout=10)
                try:
                    return history.restore(app, self.identity, payload)
                except ConfigConflict:
                    return None

            with ThreadPoolExecutor(2) as pool:
                return list(pool.map(worker, (self.app, peer), (one, two)))

        request = restore()
        first, second = race(request, request)
        self.assertEqual(first, second)
        self.assertEqual(self.read()['last_restore'], first)
        self.assertEqual(len(self.rows()), 2)
        winners = race(restore(3, title='甲'), restore(3, title='乙'))
        winner, = [result for result in winners if result]
        self.assertEqual(self.read()['last_restore'], winner)
        self.assertEqual(len(self.rows()), 3)
        self.assertEqual(self.read()['revision'], 4)

    def test_failed_update_restore_delete_roll_back_appending_and_pruning(self):
        for revision in range(11):
            self.save(revision)
        before = self.rows(), self.base.detail()
        with self.store.transaction() as db:
            db.execute("""CREATE TRIGGER fail_change BEFORE UPDATE ON reply_lists
                          BEGIN SELECT RAISE(ABORT,'test failure'); END""")
        for operation in (lambda: self.save(11),
                          lambda: history.restore(self.app, self.identity, restore(11)),
                          lambda: reply_lists.update(self.app, {'id': self.identity, 'revision': 11, 'delete': True})):
            with self.assertRaises(sqlite3.IntegrityError):
                operation()
            self.assertEqual((self.rows(), self.base.detail()), before)

    def test_history_and_last_receipt_survive_restart_and_offline_restore(self):
        self.save(0)
        self.save(1)
        payload = restore()
        result = self.post(payload)
        expected = self.read()
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        backup, restored = directory/'history.zip', directory/'restored'
        create_backup(self.fx.directory, backup)
        restore_backup(backup, restored)
        restored_app = Application(restored)
        self.addCleanup(restored_app.close)
        for app in (self.fx.application(), restored_app):
            self.assertEqual(history.catalog(app, self.identity), expected)
            self.assertEqual(history.detail(app, self.identity, 1), self.read(1))
            self.assertEqual(history.restore(app, self.identity, payload), result)
            self.assertEqual(history.catalog(app, self.identity), expected)


if __name__ == '__main__':
    unittest.main(verbosity=2)
