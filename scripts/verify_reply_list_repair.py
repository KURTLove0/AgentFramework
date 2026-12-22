"""Repair only reviewed slots in private lists, using disposable mock replies."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import verify_inbox_preview, verify_reply_quote
from agent_framework import reply_inbox, reply_library, reply_list_repair as repair, reply_lists, reply_marks, reply_quote
from agent_framework.backups import create_backup, restore_backup
from agent_framework.runtime_config import ConfigConflict
from agent_framework.web import Application


def choice(ref, position, revision=2, marked=False):
    return {**ref, 'revision': revision, 'position': position, 'marked': marked}


def selected(*choices, revision=1):
    return {'revision': revision, 'items': list(choices)}


def toggle(app, ref, revision, marked):
    return reply_marks.update(app, ref['task_id'], {'run_id': ref['run_id'], 'number': ref['number'],
                                                    'revision': revision, 'marked': marked})['mark']


class ListRepairTests(unittest.TestCase):
    def setUp(self):
        self.http = verify_inbox_preview.InboxPreviewTests()
        self.addCleanup(self.http.doCleanups)
        self.http.setUp()
        self.fx, self.app, self.store = self.http.fx, self.http.app, self.http.store
        self.identity = 'rl-' + str(uuid4())
        self.path = '/api/reply-lists/' + self.identity
        self.first = self.marked(self.fx.first)

    def marked(self, turn, task=None):
        ref = dict(turn, task_id=task or turn['run_id'], revision=1)
        toggle(self.app, ref, 0, True)
        return ref

    def save(self, *refs):
        data = {'id': self.identity, 'title': '个人周报 📦', 'revision': 0, 'items': list(refs)}
        return reply_lists.update(self.app, data)['item']

    def request(self, data, *, preview=False, suffix='', **options):
        path = self.path + ('/repair-preview' if preview else '/repair') + suffix
        return self.http.request(data, path=path, **options)

    def preview(self, revision=1, **options):
        status, result = self.request({'revision': revision}, preview=True, **options)
        self.assertEqual(status, 200, result)
        self.assertEqual(set(result), {'id', 'revision', 'candidates'})
        self.assertEqual((result['id'], result['revision']), (self.identity, revision))
        return result['candidates']

    def detail(self):
        status, result = self.http.request(None, path=self.path, method='GET')
        self.assertEqual(status, 200, result)
        return result['item']

    def records(self):
        with self.store.read_snapshot() as db:
            return {table: [tuple(row) for row in db.execute('SELECT * FROM '+table+' ORDER BY rowid')]
                    for table in ('reply_lists', 'reply_marks', 'reply_mark_order', 'reply_inbox', 'events')}

    def test_ordered_subset_remarked_and_unmarked_without_dropping_missing_neighbors(self):
        child = self.marked(self.fx.follow_up(), self.fx.task)
        other = self.marked(self.fx.create('other'))
        skipped = self.marked(self.fx.create('skipped'))
        content = '  公开正文' + '📦' * 180 + '未披露的尾部'
        self.fx.seed(child, report={'content': content, 'title': '未披露标题', 'other': '内部说明'})
        summary = self.save(child, self.first, skipped, other)
        self.assertEqual(self.preview(), [])
        initial = self.detail()['items']
        for row in (child, skipped, other):
            toggle(self.app, row, 1, False)
        toggle(self.app, other, 2, True)
        self.app.rename_task(self.fx.task, {'name': '当前标题', 'revision': 0})
        revision = self.app.detail(self.fx.task)['archive']['revision']
        self.app.archive_task(self.fx.task, {'archived': True, 'revision': revision})
        self.assertEqual([row is None for row in self.detail()['items']], [True, False, True, True])
        ready = self.preview()
        self.assertEqual([row['position'] for row in ready], [1, 3, 4])
        self.assertEqual(ready[0], {**choice(child, 1), 'title': '当前标题', 'archived': True,
                                    'before': content.strip()[:160]+'…', 'match': '', 'after': ''})
        self.assertEqual(ready[2], {**choice(other, 4, 3, True),
                                    **{k: initial[3][k] for k in ('title', 'archived', 'before', 'match', 'after')}})
        for secret in ('内部说明', '未披露', '个人周报', '内部指令'):
            self.assertNotIn(secret, str(ready))
        before = self.records()
        request = selected(choice(child, 1), choice(other, 4, 3, True))
        status, result = self.request(request)
        self.assertEqual(status, 200, result)
        self.assertEqual(result, {'id': self.identity, 'revision': 2,
                                  'items': [dict(child, position=1, revision=3), dict(other, position=4, revision=3)]})
        detail = self.detail()
        self.assertEqual(detail['revision'], 2)
        self.assertEqual(detail['title'], summary['title'])
        self.assertEqual(detail['count'], 4)
        self.assertEqual([row and row['run_id'] for row in detail['items']],
                         [child['run_id'], self.fx.task, None, other['run_id']])
        self.assertEqual([row and row['revision'] for row in detail['items']], [3, 1, None, 3])
        self.assertEqual(self.preview(2), [ready[1]])
        after = self.records()
        for table in ('reply_inbox', 'events'):
            self.assertEqual(after[table], before[table])
        # The previously re-marked reply keeps its timestamp and position.
        self.assertEqual(len(set(after['reply_mark_order']) - set(before['reply_mark_order'])), 1)
        self.assertNotIn('公开正文', str(after['reply_lists']))
        self.assertEqual(self.request(request)[0], 409)
        self.assertEqual(self.request({'revision': 1}, preview=True)[0], 409)
        self.assertEqual(self.records(), after)

    def test_read_only_http_snapshots_and_lost_response_reconciliation(self):
        self.save(self.first)
        toggle(self.app, self.first, 1, False)
        before = self.records()
        connect = self.store.connect

        def readonly():
            db = connect()
            db.execute('PRAGMA query_only=ON')
            return db

        with patch.object(self.store, 'connect', side_effect=readonly) as opened, \
                patch.object(self.app, 'scoped', side_effect=AssertionError('registry bootstrap')), \
                patch.object(self.store, 'transaction', side_effect=AssertionError('unexpected write')):
            self.assertEqual(self.detail()['items'], [None])
            self.assertEqual(len(self.preview(workspace=False)), 1)
            self.assertEqual(opened.call_count, 2)
        self.assertEqual(self.records(), before)
        request = selected(choice(self.first, 1))
        self.assertEqual(self.request(request)[0], 200)
        after = self.records()
        with patch.object(self.store, 'connect', side_effect=readonly) as opened:
            detail = self.detail()
            self.assertEqual(detail['revision'], 2)
            self.assertEqual(detail['items'][0]['revision'], 3)
            self.assertEqual(opened.call_count, 1)
        self.assertEqual(after, self.records())

    def test_http_rejects_extras_unsafe_numbers_duplicates_and_out_of_order_input(self):
        second = self.marked(self.fx.create('second'))
        self.save(self.first, second)
        toggle(self.app, self.first, 1, False)
        toggle(self.app, second, 1, False)
        before = self.records()
        row, other = choice(self.first, 1), choice(second, 2)
        for preview in (True, False):
            valid = {'revision': 1} if preview else selected(row)
            for token in (None, 'stale'):
                self.assertEqual(self.request(valid, preview=preview, token=token)[0], 403)
            self.assertEqual(self.request(None, preview=preview, method='GET')[0], 405)
            self.assertEqual(self.request(valid, preview=preview, suffix='?revision=1')[0], 400)
            self.assertEqual(self.request(valid, preview=preview, headers={'Origin': 'https://other.invalid'})[0], 403)
            self.assertEqual(self.request(valid, preview=preview, headers={'Content-Type': 'text/plain'})[0], 415)
            invalid = [None, [], {}, dict(valid, id=self.identity), dict(valid, principal='private'),
                       b'{"revision":1,"revision":1}']
            invalid.extend(dict(valid, revision=n) for n in (False, '1', 0, 1.0, None, 2**53))
            if preview:
                invalid.append(selected(row))
            else:
                invalid.extend(({'revision': 1}, selected(), selected(None), selected(*self.preview()),
                                selected(row, row), selected(other, row), selected(row, dict(row, position=2)),
                                selected(dict(row, position=0)), selected(dict(row, position=51)),
                                selected(dict(row, title='private')), selected(*([row]*51))))
                for key in row:
                    invalid.append(selected({k: v for k, v in row.items() if k != key}))
                    bad = [None, {}, [], 'private/path', 1.0, -1, 2**53]
                    bad += [0, 1, 'true'] if key == 'marked' else [True, False]
                    invalid.extend(selected({**row, key: value}) for value in bad)
            for payload in invalid:
                with self.subTest(preview=preview, data=payload):
                    status, error = self.request(payload, preview=preview)
                    self.assertEqual(status, 400, error)
                    self.assertNotIn('private', str(error))
        self.assertEqual(self.http.request({'revision': 1}, path='/api/reply-lists/bad/repair-preview')[0], 400)
        self.assertEqual(self.records(), before)

    def test_no_substitutions_even_for_other_readable_replies(self):
        child = self.marked(self.fx.follow_up(), self.fx.task)
        unrelated = self.marked(self.fx.create('unrelated'))
        self.save(self.first, child)
        toggle(self.app, self.first, 1, False)
        toggle(self.app, unrelated, 1, False)
        before = self.records()
        row = choice(self.first, 1)
        for forged in [choice(unrelated, 1), choice(child, 2, 1, True), dict(row, number=2),
                       dict(row, position=2), dict(row, position=3), dict(row, revision=3),
                       dict(row, marked=True), dict(row, task_id='another'), dict(row, run_id='unrelated'),
                       dict(row, checkpoint_version=0)]:
            with self.subTest(forged=forged):
                self.assertEqual(self.request(selected(forged)), (409, {'error': repair._CHANGED}))
        self.assertEqual(self.records(), before)

    def test_ownership_and_soft_deletion_are_revalidated(self):
        self.save(self.first)
        toggle(self.app, self.first, 1, False)
        space = self.app.workspaces.save({'name': '独立空间', 'business': '隔离', 'scenario': '测试',
                                          'description': '', 'revision': 0})
        request = selected(choice(self.first, 1))

        def unavailable(**options):
            for data, preview in ((request, False), ({'revision': 1}, True)):
                self.assertEqual(self.request(data, preview=preview, **options), (409, {'error': repair._CHANGED}))

        unavailable(workspace=space['id'])
        unavailable(workspace='unknown')
        for other in (self.fx.application(tenant='other'), self.fx.application(principal='other')):
            with patch.object(self.http.server, 'application', other):
                self.assertEqual(self.request(request, token=self.app.token)[0], 403)
                unavailable()
        original = self.app.workspaces.get(self.app.workspace['id'])
        deleted = self.app.workspaces.lifecycle(original['id'], original['revision'], True)
        unavailable()
        self.app.workspaces.lifecycle(original['id'], deleted['revision'], False)
        self.assertEqual(len(self.preview()), 1)
        reply_lists.update(self.app, {'id': self.identity, 'revision': 1, 'delete': True})
        unavailable()
        self.assertEqual(reply_marks.inspect(self.app, self.fx.task)['marks'][0]['revision'], 2)

    def test_changed_execution_cancellation_rebound_or_missing_mark_never_reveals_content(self):
        self.fx.follow_up()  # Materialize the root conversation before testing its owner.
        self.save(self.first)
        toggle(self.app, self.first, 1, False)
        self.assertEqual(len(self.preview()), 1)
        request = selected(choice(self.first, 1))

        def hidden():
            self.assertEqual(self.preview(), [])
            self.assertEqual(self.request(request), (409, {'error': repair._CHANGED}))

        self.fx.seed(self.first, version=self.first['checkpoint_version']+1)
        hidden()
        self.fx.seed(self.first, version=self.first['checkpoint_version'])
        with self.store.transaction() as db:
            db.execute("UPDATE reply_marks SET run_id='private-other'")
        hidden()
        with self.store.transaction() as db:
            db.execute("UPDATE reply_marks SET run_id=?,principal='other'", (self.fx.task,))
        hidden()
        with self.store.transaction() as db:
            db.execute('UPDATE reply_marks SET principal=?', (self.app.principal,))
            self.assertEqual(db.execute("UPDATE task_conversations SET principal='other'").rowcount, 1)
        hidden()
        with self.store.transaction() as db:
            db.execute('UPDATE task_conversations SET principal=?', (self.app.principal,))
        self.fx.seed(self.first, status='RUNNING')
        self.store.request_cancellation(self.app.tenant, self.fx.task)
        self.fx.seed(self.first, status='SUCCEEDED')
        hidden()

    def test_withdrawn_source_and_inherited_context_invalidate_the_whole_selection(self):
        asset = verify_reply_quote.publish_knowledge(self.app)
        root = self.marked(self.fx.create('orchidshipment'))
        verify_reply_quote.publish_knowledge(self.app, 'anotherquery ' + 'x'*11970)
        child = self.marked(self.fx.follow_up(root['task_id']), root['task_id'])
        self.save(self.first, root, child)
        for row in (self.first, root, child):
            toggle(self.app, row, 1, False)
        toggle(self.app, root, 2, True)
        first, *others = self.preview()
        self.assertEqual([i['position'] for i in others], [2, 3])
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        self.assertEqual(self.preview(), [first])
        before = self.records()
        with patch.object(reply_marks, 'set_mark', side_effect=AssertionError('partially validated selection')):
            for bad in (choice(root, 2, 3, True), choice(child, 3)):
                request = selected(choice(self.first, 1), bad)
                self.assertEqual(self.request(request), (409, {'error': repair._CHANGED}))
        self.assertEqual(self.records(), before)
        self.assertEqual(self.request(selected(choice(self.first, 1)))[0], 200)
        self.assertEqual(self.detail()['items'][1:], [None, None])

    def test_preview_does_not_mix_snapshots_or_overwrite_later_marks(self):
        self.save(self.first)
        toggle(self.app, self.first, 1, False)
        before = self.preview()
        peer, resolve = self.fx.application(), reply_quote.resolve

        def concurrent(*args):
            result = resolve(*args)
            peer.rename_task(self.fx.task, {'name': '另一页的新标题', 'revision': 0})
            toggle(peer, self.first, 2, True)
            return result

        with patch.object(reply_quote, 'resolve', side_effect=concurrent) as called:
            self.assertEqual(self.preview(), before)
            called.assert_called_once()
        self.assertEqual(self.request(selected(choice(self.first, 1)))[0], 409)
        now, = self.preview()
        self.assertEqual((now['title'], now['revision'], now['marked']), ('另一页的新标题', 3, True))
        marks = self.records()['reply_mark_order']
        self.assertEqual(self.request(selected(choice(self.first, 1, 3, True)))[0], 200)
        self.assertEqual(self.records()['reply_mark_order'], marks)

    def test_failed_list_update_rolls_back_every_bookmark_and_their_order(self):
        other = self.marked(self.fx.create('another'))
        self.save(self.first, other)
        for row in (self.first, other):
            toggle(self.app, row, 1, False)
        with self.store.transaction() as db:
            db.execute("""CREATE TRIGGER fail_repair BEFORE UPDATE ON reply_lists
                          BEGIN SELECT RAISE(ABORT,'test fault'); END""")
        before = self.records()
        payload = selected(choice(self.first, 1), choice(other, 2))
        resolve = reply_quote.resolve

        def no_parallel_write(*args):
            result = resolve(*args)
            with closing(sqlite3.connect(self.store.path, timeout=0)) as peer:
                with self.assertRaisesRegex(sqlite3.OperationalError, 'locked'):
                    peer.execute('BEGIN IMMEDIATE')
            return result

        with patch.object(reply_quote, 'resolve', side_effect=no_parallel_write) as verified, \
                patch.object(reply_marks, 'set_mark', wraps=reply_marks.set_mark) as written, \
                patch.object(self.store, 'connect', wraps=self.store.connect) as opened:
            with self.assertRaises(sqlite3.IntegrityError):
                repair.repair(self.app, self.identity, payload)
            self.assertEqual((verified.call_count, written.call_count, opened.call_count), (2, 2, 1))
        self.assertEqual(self.records(), before)

    def test_two_connections_compete_for_one_list_revision(self):
        second = self.marked(self.fx.create('second'))
        self.save(self.first, second)
        for row in (self.first, second):
            toggle(self.app, row, 1, False)
        barrier = Barrier(2)

        def submit(app, payload):
            barrier.wait(timeout=10)
            try:
                return repair.repair(app, self.identity, payload)
            except ConfigConflict:
                return None

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(submit, (self.app, self.fx.application()),
                                    (selected(choice(self.first, 1)), selected(choice(second, 2)))))
        winner, = [result for result in results if result]
        self.assertEqual(winner['revision'], 2)
        self.assertEqual([row and row['revision'] for row in self.detail()['items']],
                         [3 if result else None for result in results])
        self.assertEqual([item['run_id'] for item in reply_library.page(self.app, {})['items']],
                         [winner['items'][0]['run_id']])
        self.assertEqual(len(self.preview(2)), 1)

    def test_restart_and_restore_preserve_unselected_slots_and_reject_replay(self):
        second = self.marked(self.fx.create('second'))
        self.save(self.first, second)
        for row in (self.first, second):
            toggle(self.app, row, 1, False)
        payload = selected(choice(second, 2))
        inbox = reply_inbox.page(self.app, {})
        self.assertEqual(self.request(payload)[0], 200)
        detail = self.detail()
        self.assertIsNone(detail['items'][0])
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        backup, restored = directory/'list.zip', directory/'restored'
        create_backup(self.fx.directory, backup)
        restore_backup(backup, restored)
        restored_app = Application(restored)
        self.addCleanup(restored_app.close)
        for app in (self.fx.application(), restored_app):
            self.assertEqual(reply_lists.detail(app, self.identity)['item'], detail)
            self.assertEqual(reply_inbox.page(app, {}), inbox)
            self.assertEqual(repair.preview(app, self.identity, {'revision': 2})['candidates'], self.preview(2))
            with self.assertRaises(ConfigConflict):
                repair.repair(app, self.identity, payload)


if __name__ == '__main__':
    unittest.main(verbosity=2)
