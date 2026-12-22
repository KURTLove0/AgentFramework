"""Independent inbox bookmarks using only disposable local tasks and the real HTTP handler."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import verify_inbox_preview as preview, verify_reply_quote as fixture
from agent_framework import reply_inbox as inbox, reply_library, reply_marks, reply_quote
from agent_framework.backups import create_backup, restore_backup
from agent_framework.runtime_config import ConfigConflict
from agent_framework.web import Application


BASE = '/api/reply-inbox'
MARK = BASE + '/mark'
LOOKUP = BASE + '/mark-lookup'


def reference(turn, task=None):
    return {**turn, 'task_id': task or turn['run_id']}


def receipt(ref, revision=0, marked=False):
    return {'task_id': ref['task_id'], 'checkpoint_version': ref['checkpoint_version'],
            'mark': {'number': ref['number'], 'run_id': ref['run_id'], 'revision': revision, 'marked': marked}}


class InboxMarkTests(unittest.TestCase):
    def setUp(self):
        self.http = preview.InboxPreviewTests()
        self.addCleanup(self.http.doCleanups)
        self.http.setUp()
        self.fx, self.request = self.http.fx, self.http.request
        self.app, self.store = self.fx.app, self.fx.store
        self.ref = reference(self.fx.first)
        self.save = dict(self.ref, revision=0, marked=True)

    def post(self, data, path=MARK, **options):
        status, body = self.request(data, path=path, **options)
        self.assertEqual(status, 200, body)
        return body

    def page(self, **query):
        status, body = self.request(None, path=BASE + '?' + urlencode(query), method='GET')
        self.assertEqual(status, 200, body)
        return body

    def denied(self, ref, **options):
        expected = (409, {'error': reply_quote._UNAVAILABLE})
        self.assertEqual(self.request(ref, path=LOOKUP, **options), expected)
        self.assertEqual(self.request(dict(ref, revision=0, marked=True), path=MARK, **options), expected)

    def test_acknowledgement_replay_and_independent_read_and_mark_versions(self):
        before = self.page(status='all')
        detail = self.app.detail(self.fx.task)
        self.assertEqual(self.post(self.ref, LOOKUP), receipt(self.ref))
        self.assertEqual(self.post(dict(self.save, marked=False)), receipt(self.ref))
        self.assertEqual(self.app.detail(self.fx.task), detail)
        first = receipt(self.ref, 1, True)
        self.assertEqual(self.post(self.save), first)
        self.assertEqual(self.post(self.ref, LOOKUP, workspace=False), first)
        self.assertEqual(self.http.preview(self.http.first)['mark'], first['mark'])
        self.assertEqual(self.page(status='all'), before)
        self.assertEqual(self.app.detail(self.fx.task), {
            **detail, 'reply_marks': {'task_id': self.fx.task, 'marks': [first['mark']]}})
        library = reply_library.page(self.app, {})
        self.assertEqual([r['run_id'] for r in library['items']], [self.fx.task])
        self.assertEqual(self.post(self.save), first)
        self.assertEqual(self.post(dict(self.save, revision=1)), first)
        self.assertEqual(reply_library.page(self.app, {}), library)
        # The task view and the inbox share a single mark and its tombstone.
        removed = self.post(dict(first['mark'], marked=False), '/api/tasks/'+self.fx.task+'/reply-marks')
        last = receipt(self.ref, 2)
        self.assertEqual(removed['mark'], last['mark'])
        self.assertEqual(self.post(self.ref, LOOKUP), last)
        self.assertEqual(self.page(mark='unmarked')['items'][0]['mark'], last['mark'])
        self.assertEqual(reply_library.page(self.app, {})['items'], [])
        self.assertEqual(self.request(self.save, path=MARK)[0], 409)
        self.post({'items': [self.http.first], 'read': True}, BASE)
        packet = self.http.preview(self.http.first)
        self.assertEqual(packet['mark'], last['mark'])
        self.assertEqual(packet['item'], dict(self.ref, read=True, revision=1))
        self.assertEqual(self.post(dict(self.save, revision=2)), receipt(self.ref, 3, True))
        self.assertEqual(self.http.preview(self.http.first)['item'], packet['item'])
        self.assertEqual(self.page(mark='marked')['unread_count'], 0)

    def test_filters_intersect_without_changing_the_global_unread_count(self):
        second = reference(self.fx.follow_up(), self.fx.task)
        other = reference(self.fx.create('another'))
        self.fx.seed(second, report={'content': '正文needle'})
        revision = self.app.detail(self.fx.task)['archive']['revision']
        self.app.archive_task(self.fx.task, {'archived': True, 'revision': revision})
        self.post(dict(second, revision=0, marked=True))
        self.post(dict(other, revision=0, marked=True))
        self.post({'items': [dict(second, revision=0)], 'read': True}, BASE)
        legacy = self.page(status='all')
        for item in legacy['items']:
            self.assertNotIn('mark', item)
        full = self.page(status='all', mark='all')
        for item in full['items']:
            mark = item.pop('mark')
            self.assertEqual(mark, {'number': item['number'], 'run_id': item['run_id'],
                                    'revision': int(item['run_id'] != self.fx.task),
                                    'marked': item['run_id'] != self.fx.task})
        self.assertEqual(full, legacy)
        for params, refs in [
                ({'mark': 'marked'}, [other]),
                ({'mark': 'unmarked'}, [self.ref]),
                ({'mark': 'marked', 'status': 'all'}, [other, second]),
                ({'mark': 'marked', 'status': 'read', 'visibility': 'archived', 'search': 'NEEDLE'}, [second]),
                ({'mark': 'marked', 'status': 'read', 'visibility': 'active'}, []),
                ({'mark': 'all', 'status': 'all', 'visibility': 'archived'}, [second, self.ref]),
                ({'mark': 'unmarked', 'status': 'all', 'search': 'needle'}, [])]:
            with self.subTest(params=params):
                page = self.page(**params)
                self.assertEqual(page['unread_count'], 2)
                self.assertEqual([item['run_id'] for item in page['items']], [ref['run_id'] for ref in refs])

    def test_cursors_bind_filter_shape_and_scope_even_for_explicit_all(self):
        refs = [self.ref, *(reference(self.fx.create('extra-'+str(i))) for i in range(3))]
        for ref in refs[::2]:
            self.post(dict(ref, revision=0, marked=True))
        modes = [{}, {'mark': 'all'}, {'mark': 'marked'}, {'mark': 'unmarked'}]
        cursors = set()
        for mode in modes:
            params = dict(mode, limit='1', status='all')
            first = self.page(**params)
            cursor = first['next_cursor']
            self.assertIsNotNone(cursor)
            cursors.add(cursor)
            second = self.page(**params, cursor=cursor)
            self.assertNotEqual(first['items'][0]['run_id'], second['items'][0]['run_id'])
            changed = [dict(other, status='all', limit='1') for other in modes if other != mode]
            if mode:
                changed.extend(dict(params, **override) for override in (
                    {'limit': '2'}, {'visibility': 'active'}, {'status': 'read'}, {'search': 'extra'}))
            for bad in changed:
                path = BASE + '?' + urlencode(dict(bad, cursor=cursor))
                self.assertEqual(self.request(None, path=path, method='GET')[0], 400)
        self.assertEqual(len(cursors), len(modes))
        with patch.object(self.http.server, 'application', self.fx.application(principal='other')):
            for cursor in cursors:
                path = BASE + '?mark=all&limit=1&status=all&cursor=' + cursor
                self.assertEqual(self.request(None, path=path, method='GET')[0], 400)

    def test_strict_http_contract_session_and_malformed_queries(self):
        for path, request in ((MARK, self.save), (LOOKUP, self.ref)):
            for token in (None, 'stale'):
                self.assertEqual(self.request(request, path=path, token=token)[0], 403)
            self.assertEqual(self.request(request, path=path, headers={'Origin': 'https://other.invalid'})[0], 403)
            self.assertEqual(self.request(request, path=path, headers={'Content-Type': 'text/plain'})[0], 415)
            self.assertEqual(self.request(None, path=path, method='GET')[0], 405)
            self.assertEqual(self.request(request, path=path+'?mark=all')[0], 400)
            invalid = [None, [], {}, self.http.first, self.ref if path == MARK else self.save,
                       dict(request, read=True), dict(request, principal='private'), dict(request, text='private'),
                       b'{"marked":true,"marked":false}']
            for field in request:
                invalid.append({k: v for k, v in request.items() if k != field})
                values = [None, [], {}, 'private/path', 1.0, 2**53, -1]
                values += [''] if field in ('task_id', 'run_id') else ['1']
                values += [0, 1] if field == 'marked' else [False, True]
                if field == 'number':
                    values.append(0)
                invalid.extend({**request, field: value} for value in values)
            for data in invalid:
                with self.subTest(path=path, data=data):
                    status, error = self.request(data, path=path)
                    self.assertEqual(status, 400, error)
                    self.assertNotIn('private', str(error))
        for suffix in ('mark=', 'mark=false', 'mark=all&mark=marked', 'mark=marked&unknown=1'):
            self.assertEqual(self.request(None, path=BASE+'?'+suffix, method='GET')[0], 400)
        for token in (None, 'stale'):
            self.assertEqual(self.request(None, path=BASE+'?mark=all', method='GET', token=token)[0], 403)
        self.assertEqual(self.request(None, path=BASE, method='GET', token=None)[0], 200)
        self.assertEqual(self.post(self.ref, LOOKUP), receipt(self.ref))

    def test_scope_workspace_lifecycle_and_unrelated_accounts(self):
        space = self.app.workspaces.save({'name': '独立空间', 'business': '隔离', 'scenario': '测试',
                                          'description': '', 'revision': 0})
        other = self.app.scoped(space['id'])
        run = other.create({'goal': '隔离草稿', 'runtime': 'mock', 'start': False,
                            'domain_pack_ref': 'general-assistant@1.0.0'})['run']['run_id']
        ref = reference(self.fx.finish(run))
        saved = self.post(dict(ref, revision=0, marked=True), workspace=space['id'])
        self.assertEqual(saved, receipt(ref, 1, True))
        self.denied(ref)
        self.denied(self.ref, workspace=space['id'])
        self.denied(self.ref, workspace='missing')
        self.assertEqual(self.page(mark='marked')['items'], [])
        self.assertEqual(self.post(self.ref, LOOKUP), receipt(self.ref))
        self.post(self.save)
        for peer in (self.fx.application(tenant='other'), self.fx.application(principal='other')):
            with patch.object(self.http.server, 'application', peer):
                self.assertEqual(self.request(self.save, path=MARK, token=self.app.token)[0], 403)
                self.denied(self.ref)
                self.denied(dict(self.ref, run_id='missing', task_id='missing'))
                self.assertEqual(self.page(mark='all'), {'items': [], 'unread_count': 0, 'next_cursor': None})
        deleted = self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        self.denied(ref, workspace=space['id'])
        self.app.workspaces.lifecycle(space['id'], deleted['revision'], False)
        self.assertEqual(self.post(ref, LOOKUP, workspace=space['id']), saved)

    def test_root_turn_checkpoint_and_cancellation_are_rechecked_even_on_replay(self):
        second = reference(self.fx.follow_up(), self.fx.task)
        self.post(dict(second, revision=0, marked=True))
        for wrong in (dict(second, task_id=second['run_id']), dict(second, number=1),
                      dict(second, run_id=self.fx.task), dict(second, number=3),
                      dict(second, checkpoint_version=0)):
            self.denied(wrong)
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='CANCELLED' WHERE number=2")
        self.denied(second)
        self.assertEqual(self.page(mark='marked')['items'], [])
        self.post(self.save)
        current = dict(self.ref, checkpoint_version=self.ref['checkpoint_version'] + 1)
        self.fx.seed(self.ref, version=current['checkpoint_version'])
        self.denied(self.ref)
        self.assertEqual(self.post(current, LOOKUP), receipt(current, 1, True))
        self.fx.seed(current, report={'content': ' '})
        self.denied(current)
        self.fx.seed(current, status='RUNNING', report={'content': '正文'})
        self.store.request_cancellation(self.app.tenant, self.fx.task)
        self.fx.seed(current, status='SUCCEEDED')
        self.denied(current)

    def test_source_withdrawal_blocks_read_replay_and_unmark_without_disclosure(self):
        asset = fixture.publish_knowledge(self.app)
        ref = reference(self.fx.create('orchidshipment'))
        saved = self.post(dict(ref, revision=0, marked=True))
        self.assertEqual(saved, receipt(ref, 1, True))
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        self.denied(ref)
        removal = dict(ref, revision=1, marked=False)
        self.assertEqual(self.request(removal, path=MARK), (409, {'error': reply_quote._UNAVAILABLE}))
        self.assertEqual(reply_marks.inspect(self.app, ref['task_id'])['marks'], [saved['mark']])
        self.assertFalse(self.http.preview(self.http.first)['mark']['marked'])

    def test_invalid_or_rebound_mark_never_exposes_another_run_or_accepts_a_write(self):
        self.post(self.save)
        for run, revision, flag in [('private-run', 1, 1), (self.fx.task, 'private-text', 1),
                                    (self.fx.task, 2**53, 1), (self.fx.task, 1, 2)]:
            with self.store.transaction() as db:
                db.execute('UPDATE reply_marks SET run_id=?,revision=?,marked=?', (run, revision, flag))
            self.assertEqual(self.page(mark='marked')['items'], [])
            self.assertEqual(self.page(mark='all')['items'][0]['mark'], receipt(self.ref)['mark'])
            for path, payload in [(LOOKUP, self.ref), (MARK, self.save), (preview.PATH, self.http.first)]:
                status, error = self.request(payload, path=path)
                self.assertEqual(status, 409)
                self.assertNotIn('private', str(error))
        with self.store.transaction() as db:
            db.execute('UPDATE reply_marks SET revision=?,marked=1', (2**53 - 1,))
        self.assertEqual(self.request(dict(self.save, revision=2**53-1, marked=False), path=MARK)[0], 409)
        self.assertEqual(self.post(self.ref, LOOKUP), receipt(self.ref, 2**53-1, True))

    def test_lookup_preview_and_list_are_read_only_snapshots(self):
        connect = self.store.connect

        def readonly():
            db = connect()
            db.execute('PRAGMA query_only=ON')
            return db

        with patch.object(self.store, 'connect', side_effect=readonly) as opened, \
                patch.object(self.app, 'scoped', side_effect=AssertionError('unexpected registry')), \
                patch.object(self.store, 'transaction', side_effect=AssertionError('unexpected write')):
            self.assertEqual(self.post(self.ref, LOOKUP), receipt(self.ref))
            self.assertEqual(self.http.preview(self.http.first)['mark'], receipt(self.ref)['mark'])
            self.assertEqual(self.page(mark='unmarked')['items'][0]['mark'], receipt(self.ref)['mark'])
            self.assertEqual(opened.call_count, 3)
        peer, resolve = self.fx.application(), reply_quote.resolve

        def after_verification(*args):
            result = resolve(*args)
            reply_marks.update(peer, self.fx.task, {**receipt(self.ref)['mark'], 'marked': True})
            return result

        with patch.object(reply_quote, 'resolve', side_effect=after_verification) as verified:
            self.assertEqual(self.post(self.ref, LOOKUP), receipt(self.ref))
            verified.assert_called_once()
        self.assertEqual(self.post(self.ref, LOOKUP), receipt(self.ref, 1, True))

    def test_two_writers_shared_order_and_rollback(self):
        barrier = Barrier(2)

        def save(app):
            barrier.wait(timeout=10)
            return inbox.mark(app, self.save)

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(save, (self.app, self.fx.application())))
        self.assertEqual(results, [receipt(self.ref, 1, True)] * 2)
        with self.store.transaction() as db:
            order = db.execute('SELECT revision,position FROM reply_mark_order').fetchall()
            self.assertEqual(list(map(tuple, order)), [(1, 1)])
            db.execute("""CREATE TRIGGER fail_order BEFORE INSERT ON reply_mark_order
                          BEGIN SELECT RAISE(ABORT,'test fault'); END""")
        removal = dict(self.save, revision=1, marked=False)
        with self.assertRaises(sqlite3.IntegrityError):
            inbox.mark(self.app, removal)
        self.assertEqual(self.post(self.ref, LOOKUP), results[0])
        with self.store.transaction() as db:
            db.execute('DROP TRIGGER fail_order')
        self.assertEqual(self.post(removal), receipt(self.ref, 2))
        self.assertEqual(self.post(removal), receipt(self.ref, 2))
        self.assertEqual(self.post(dict(self.save, revision=2)), receipt(self.ref, 3, True))
        with self.assertRaises(ConfigConflict):
            inbox.mark(self.app, self.save)
        with self.store.read_snapshot() as db:
            self.assertEqual(tuple(db.execute('SELECT revision,position FROM reply_mark_order').fetchone()), (3, 3))

    def test_write_holds_one_transaction_during_source_and_mark_validation(self):
        resolve = reply_quote.resolve

        def verified(*args):
            result = resolve(*args)
            with closing(sqlite3.connect(self.store.path, timeout=0)) as peer:
                with self.assertRaisesRegex(sqlite3.OperationalError, 'locked'):
                    peer.execute('BEGIN IMMEDIATE')
            return result

        with patch.object(reply_quote, 'resolve', side_effect=verified) as checked, \
                patch.object(self.store, 'connect', wraps=self.store.connect) as opened:
            self.assertEqual(self.post(self.save), receipt(self.ref, 1, True))
        self.assertEqual(opened.call_count, 1)
        checked.assert_called_once()

    def test_restart_and_backup_restore_mark_order_and_unmarked_tombstones(self):
        self.post(self.save)
        self.post(dict(self.save, revision=1, marked=False))
        second = reference(self.fx.follow_up(), self.fx.task)
        self.post(dict(second, revision=0, marked=True))
        expected = self.page(mark='all', status='all')
        library = reply_library.page(self.app, {})
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        backup, restored = directory / 'inbox.zip', directory / 'restored'
        create_backup(self.fx.directory, backup)
        restore_backup(backup, restored)
        restored_app = Application(restored)
        self.addCleanup(restored_app.close)
        for app in (self.fx.application(), restored_app):
            self.assertEqual(inbox.page(app, {'status': ['all'], 'mark': ['all']}), expected)
            self.assertEqual(reply_library.page(app, {}), library)
            self.assertEqual(inbox.mark_lookup(app, self.ref), receipt(self.ref, 2))
            with self.assertRaises(ConfigConflict):
                inbox.mark(app, self.save)


if __name__ == '__main__':
    unittest.main(verbosity=2)
