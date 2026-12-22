"""Check reply delivery and per-reader state using disposable, offline mock workspaces."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import tempfile
from threading import Barrier
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import reply_inbox as inbox, reply_marks, task_exports
from agent_framework.backups import create_backup, restore_backup
from agent_framework.definitions import default_definition
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import APIError, Application, Handler
from agent_framework.workspaces import WorkspaceDeleted


def identity(item):
    return {k: item[k] for k in ('task_id', 'run_id', 'number', 'revision', 'checkpoint_version')}


class ReplyInboxTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='agent-reply-inbox-')
        self.addCleanup(directory.cleanup)
        self.directory = directory.name
        self.app = self.application()
        self.store = self.app.control_store
        self.agent = self.app.save_agent({
            'name': '收件箱测试', 'revision': 0, 'description': '临时测试',
            'runtime': 'mock', 'model': '', 'options': {}, 'prompt': '内部指令',
            'skills': [], 'mcp_servers': [],
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        self.root = self.create('first')

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def create(self, request, *, finish=True):
        run = self.app.start_task({
            'goal': '原目标 ' + request, 'agent_id': self.agent['id'],
            'agent_revision': self.agent['revision'], 'request_id': request,
        }, start=False)['run']['run_id']
        if finish:
            self.finish(run)
        return run

    def finish(self, run):
        self.assertEqual(self.app.runtime().run(run, self.app.tenant)['status'], 'SUCCEEDED')

    def child(self, revision=1):
        with patch.object(self.app, 'schedule'):
            packet = TaskConversations(self.app, self.store).append(self.root, {
                'content': '私有追问', 'revision': revision, 'request_id': 'child',
            })
        run = packet['submission']['run_id']
        self.finish(run)
        return run

    def checkpoint(self, run, report, status='SUCCEEDED'):
        state = self.store.load(self.app.tenant, run)
        lease = self.store.acquire(self.app.tenant, run, 30)
        try:
            state.update(status=status, report=report)
            self.store.checkpoint(state, lease, 'test.checkpoint')
        finally:
            self.store.release(state, lease)

    def seed(self, run, path, value):
        with self.store.transaction() as db:
            db.execute('UPDATE runs SET state=json_set(state,?,json(?)) WHERE tenant_id=? AND id=?',
                       (path, json.dumps(value), self.app.tenant, run))

    def page(self, **kw):
        return inbox.page(self.app, {key: [value] for key, value in kw.items()})

    def ids(self, **kw):
        return [item['run_id'] for item in self.page(**kw)['items']]

    def test_virtual_then_registered_first_turn_and_new_follow_up(self):
        first, = self.page()['items']
        key = identity(first)
        self.assertEqual(set(first), set(key) | {'read', 'received_at', 'title', 'archived', 'before', 'match', 'after'})
        self.assertEqual(key, {'task_id': self.root, 'run_id': self.root, 'number': 1, 'revision': 0,
                               'checkpoint_version': self.store.load(self.app.tenant, self.root)['version']})
        self.assertIs(first['read'], False)
        self.assertGreater(first['received_at'], 0)
        self.assertEqual(first['title'], '原目标 first')
        self.assertEqual(self.app.attention()['unread_reply_count'], 1)
        TaskConversations(self.app, self.store).abandon(self.root, {'request_id': 'unsent', 'revision': 1})
        self.assertEqual(self.page()['items'], [first])
        reply_marks.update(self.app, self.root, {'run_id': self.root, 'number': 1, 'revision': 0, 'marked': True})
        detail = self.app.detail(self.root)
        self.assertEqual(detail['reply_reads'], {'task_id': self.root, 'items': [{**key, 'read': False}]})
        with patch('agent_framework.task_exports.time.time', return_value=detail['run']['updated_at']):
            before = task_exports.bundle_files(self.app, self.root)
            receipt = inbox.update(self.app, {'items': [key], 'read': True})
            self.assertEqual(task_exports.bundle_files(self.app, self.root), before)
        saved = {**key, 'revision': 1, 'read': True}
        self.assertEqual(receipt, {'items': [saved], 'unread_count': 0})
        self.assertEqual(self.app.detail(self.root), {**detail, 'reply_reads': {'task_id': self.root, 'items': [saved]}})
        self.assertEqual(self.app.attention()['unread_reply_count'], 0)
        run = self.child(revision=2)
        second, same = self.page(status='all')['items']
        self.assertEqual(same, {**first, **saved})
        self.assertEqual((second['task_id'], second['run_id'], second['number']), (self.root, run, 2))
        self.assertEqual(self.ids(), [run])
        self.assertEqual(self.ids(status='read'), [self.root])
        self.assertCountEqual(self.app.detail(run)['reply_reads']['items'], [saved, {**identity(second), 'read': False}])

    def test_business_report_and_read_only_projection(self):
        run = self.app.create({'runtime': 'mock', 'start': False})['run']['run_id']
        self.finish(run)
        item, first = self.page()['items']
        self.assertEqual((item['task_id'], item['run_id'], item['number']), (run, run, 1))
        self.assertTrue(item['before'].strip())
        with patch.object(self.store, 'transaction', side_effect=AssertionError('write')), \
                patch.object(self.store, 'load', side_effect=AssertionError('hydrated run')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('hydrated task')):
            self.assertEqual(self.page(), {'items': [item, first], 'next_cursor': None, 'unread_count': 2})
            rows = inbox.lookup(self.app, {'items': [identity(first), identity(item)]})['items']
            self.assertEqual(rows, [{**identity(row), 'read': False} for row in (first, item)])
            with self.store.read_snapshot() as db:
                self.assertEqual(inbox.unread_count(self.app, db), 2)
                self.assertEqual(inbox.read(self.app, self.root, db), {'task_id': self.root, 'items': rows[:1]})

    def test_checkpoint_and_delivery_commit_together(self):
        run = self.create('pending', finish=False)
        before = self.store.load(self.app.tenant, run)
        self.assertEqual(self.ids(), [self.root])
        receive = inbox.receive

        def fail_after_delivery(db, state):
            receive(db, state)
            self.assertEqual(inbox.unread_count(self.app, db), 2)
            raise RuntimeError('rollback fixture')

        with patch.object(inbox, 'receive', side_effect=fail_after_delivery), \
                self.assertRaisesRegex(RuntimeError, 'rollback fixture'):
            self.checkpoint(run, {'content': '未提交'})
        self.assertEqual(self.store.load(self.app.tenant, run), before)
        self.assertEqual(self.ids(), [self.root])
        self.checkpoint(run, {'content': '已提交'})
        self.assertEqual(self.ids(), [run, self.root])
        self.assertEqual(self.page()['items'][0]['before'], '已提交')

    def test_repeated_checkpoint_preserves_receipt_position_and_read_state(self):
        original, = self.page()['items']
        request = {'read': True, 'items': [identity(original)]}
        saved, = inbox.update(self.app, request)['items']
        newer = self.create('newer')
        self.checkpoint(self.root, self.store.load(self.app.tenant, self.root)['report'])
        self.assertEqual(self.ids(), [newer])
        row, = self.page(status='read')['items']
        self.assertEqual(row, {**original, **saved, 'checkpoint_version': original['checkpoint_version'] + 1})
        self.assertEqual(self.ids(status='all'), [newer, self.root])
        with self.assertRaises(ConfigConflict):
            inbox.update(self.app, request)

    def test_unsuccessful_and_empty_checkpoints_do_not_create_visible_replies(self):
        for status in ('RUNNING', 'FAILED', 'CANCELLED', 'EXPIRED', 'NEEDS_REVIEW'):
            self.checkpoint(self.create(status, finish=False), {'content': '部分结果'}, status)
        stopping = self.create('stopping', finish=False)
        self.store.request_cancellation(self.app.tenant, stopping)
        self.checkpoint(stopping, {'content': '在停止请求之后保存'})
        empty = self.create('empty', finish=False)
        self.checkpoint(empty, {'content': ' \t\u3000\xa0', 'sections': {'internal': '隐藏'}})
        self.assertEqual(self.ids(status='all'), [self.root])
        self.assertEqual(self.page()['unread_count'], 1)
        self.assertEqual(inbox.page(self.application(), {}), self.page())
        with self.store.read_snapshot() as db:
            self.assertEqual([row[0] for row in db.execute('SELECT run_id FROM reply_inbox')], [self.root])
        other = self.create('other')
        self.checkpoint(empty, {'answer': '首次出现正文'})
        self.assertEqual(self.ids(), [empty, other, self.root])

    def test_previous_session_cannot_fetch_or_change_reply_state_after_restart(self):
        # An open browser tab still sends its original token to the same port.
        other = self.application(principal='after-restart')
        server = SimpleNamespace(application=other, server_address=('127.0.0.1', 8090))
        for path, post in (('/api/attention', False), ('/api/reply-inbox?status=all', False),
                           ('/api/reply-inbox/lookup', True), ('/api/reply-inbox', True)):
            with self.subTest(path=path):
                headers = {'Host': '127.0.0.1:8090', 'Content-Type': 'application/json',
                           'X-Agent-Token': self.app.token}
                request = SimpleNamespace(server=server, path=path, headers=headers)
                with self.assertRaisesRegex(APIError, '页面会话已失效') as rejected:
                    Handler.guard(request, mutation=post)
                self.assertEqual(rejected.exception.status, 403)
                headers['X-Agent-Token'] = other.token
                Handler.guard(request, mutation=post)

    def test_scope_and_deletion_boundaries(self):
        first, = self.page()['items']
        key = identity(first)
        missing = {**key, 'run_id': 'missing', 'task_id': 'missing'}
        workspace = self.app.workspaces.save({
            'name': '另一空间', 'business': '测试', 'scenario': '隔离', 'description': '', 'revision': 0,
        })
        for other in (self.application(principal='someone'), self.application(tenant='different'),
                      self.app.scoped(workspace['id'])):
            self.assertEqual(inbox.page(other, {}), {'items': [], 'next_cursor': None, 'unread_count': 0})
            for method, options in ((inbox.lookup, {}), (inbox.update, {'read': True})):
                with self.assertRaises(ConfigConflict) as denied:
                    method(other, {'items': [key], **options})
                with self.assertRaises(ConfigConflict) as absent:
                    method(other, {'items': [missing], **options})
                self.assertEqual(str(denied.exception), str(absent.exception))
        self.assertEqual(self.page()['items'], [first])
        space = self.app.workspace
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            self.page()
        with self.assertRaises(WorkspaceDeleted):
            inbox.lookup(self.app, {'items': [key]})
        with self.assertRaises(WorkspaceDeleted):
            inbox.update(self.app, {'items': [key], 'read': True})

    def assert_hidden(self, key, remaining=()):
        page = self.page(status='all')
        self.assertEqual([row['run_id'] for row in page['items']], list(remaining))
        self.assertEqual(page['unread_count'], len(remaining))
        with self.store.read_snapshot() as db:
            self.assertEqual(inbox.unread_count(self.app, db), len(remaining))
            detail = inbox.read(self.app, self.root, db)
            self.assertNotIn(key['run_id'], [row['run_id'] for row in detail['items']])
        with self.assertRaises(ConfigConflict):
            inbox.lookup(self.app, {'items': [key]})
        with self.assertRaises(ConfigConflict):
            inbox.update(self.app, {'items': [key], 'read': True})

    def test_recheck_root_turn_and_run_binding_on_every_access(self):
        child = self.child()
        second, first = self.page()['items']
        for run, item, remaining in ((child, second, [self.root]), (self.root, first, [])):
            original = self.store.load(self.app.tenant, run)
            for path, bad in (('task.principal', 'outside'), ('task.tenant_id', 'outside'),
                              ('task.project_id', 'outside'), ('tenant_id', 'outside'), ('run_id', 'other'),
                              ('task.conversation_context', {'task_id': 'other', 'turn': item['number']}),
                              ('task.conversation_context', {'task_id': self.root, 'turn': float(item['number'])}),
                              ('task.conversation_context', {'task_id': self.root, 'turn': 3})):
                with self.subTest(number=item['number'], path=path, value=bad):
                    self.seed(run, '$.' + path, bad)
                    self.assert_hidden(identity(item), remaining)
                    value = original['task'][path[5:]] if path.startswith('task.') else original[path]
                    self.seed(run, '$.' + path, value)
        self.assertEqual(self.ids(), [child, self.root])
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='QUEUED' WHERE number=2")
        self.assert_hidden(identity(second), [self.root])
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='RUNNING',run_id='unrelated' WHERE number=2")
        self.assert_hidden(identity(second), [self.root])
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET workspace='outside'")
        self.assert_hidden(identity(first))

    def test_recheck_status_report_and_cancellation_of_indexed_reply(self):
        key = identity(self.page()['items'][0])
        for status in ('RUNNING', 'FAILED', 'CANCELLED'):
            self.seed(self.root, '$.status', status)
            self.assert_hidden(key)
        self.seed(self.root, '$.status', 'SUCCEEDED')
        for report in (None, {}, {'content': ' \t\n'}, {'answer': ['hidden']}, {'sections': {'internal': 'hidden'}},
                       {'content': {'value': 'hidden'}}, {'sections': '{"summary":"hidden"}'}):
            self.seed(self.root, '$.report', report)
            self.assert_hidden(key)
        self.seed(self.root, '$.report', {'sections': {'summary': '完成'}})
        self.assertEqual(self.ids(), [self.root])
        with self.store.transaction() as db:
            db.execute('INSERT INTO run_cancellations VALUES(?,?,1,0,0,?,?,NULL,NULL,NULL)',
                       (self.app.tenant, self.root, self.app.principal, 'test'))
        self.assert_hidden(key)

    def test_invalid_index_rows_cannot_supply_receipts_or_counts(self):
        key = identity(self.page()['items'][0])
        for number, revision, read in ((2, 0, 0), (1, -1, 0), (1, 0.5, 0), (1, 2**53, 0), (1, 0, 2)):
            with self.subTest(number=number, revision=revision, read=read):
                with self.store.transaction() as db:
                    db.execute('UPDATE reply_inbox SET number=?,revision=?,read=?', (number, revision, read))
                self.assert_hidden(key)

    def test_search_only_visible_text_and_current_titles_and_archives(self):
        child = self.child()
        other = self.create('other')
        self.app.rename_task(self.root, {'name': '发货批次', 'revision': 0})
        revision = self.app.detail(self.root)['archive']['revision']
        self.app.archive_task(self.root, {'revision': revision, 'archived': True})
        self.seed(self.root, '$.report', {'sections': {'summary': '核对完成', 'internal': '内部草稿'}})
        self.seed(child, '$.report', {
            'question': '私有追问', 'title': '私有标题', 'citations': [{'quote': '私有来源'}],
            'answer': '长' * 300 + '📦Q_50%' + '尾' * 200,
        })
        for term in ('私有', '原目标 first', '内部', 'QX50'):
            self.assertEqual(self.ids(search=term), [])
        item, = self.page(search='  📦q_50%  ')['items']
        self.assertEqual(item['match'], '📦Q_50%')
        self.assertEqual(item['before'], '…' + '长' * 64)
        self.assertEqual(item['after'], '尾' * 64 + '…')
        self.assertIs(item['archived'], True)
        self.assertEqual(self.ids(search='核对完成', visibility='archived'), [self.root])
        self.assertEqual(self.ids(search='发货'), [child, self.root])
        self.assertEqual(self.ids(visibility='active'), [other])
        self.assertEqual(self.page(visibility='active', search='不存在')['unread_count'], 3)

    def test_keyset_with_clock_rollback_new_arrival_and_read_state_change(self):
        older, skip, newer = [self.create(k, finish=False) for k in ('older', 'skip', 'newer')]
        now = time.time()
        for run, text, clock in ((older, 'Match', now), (skip, '跳过', now), (newer, 'Match', now - 30)):
            with patch('agent_framework.store.time.time', return_value=clock):
                self.checkpoint(run, {'content': text})
        self.assertEqual(self.ids(), [newer, skip, older, self.root])
        page = self.page(search='match', limit='1')
        self.assertEqual(page['items'][0]['run_id'], newer)
        cursor = page['next_cursor']
        self.assertTrue(cursor)
        for query in ({'search': 'skip'}, {'search': 'match', 'visibility': 'active'},
                      {'search': 'match', 'status': 'all'}):
            with self.assertRaises(ValueError):
                self.page(cursor=cursor, **query)
        with self.assertRaises(ValueError):
            inbox.page(self.application(principal='other'), {'search': ['match'], 'cursor': [cursor]})
        receipt = inbox.update(self.app, {'read': True, 'items': [identity(page['items'][0])]})
        latest = self.create('match-latest')
        last = self.page(search='MATCH', cursor=cursor, limit='1')
        self.assertEqual(last['items'][0]['run_id'], older)
        self.assertIsNone(last['next_cursor'])
        self.assertEqual(last['unread_count'], 4)
        inbox.update(self.app, {'read': False, 'items': [identity(receipt['items'][0])]})
        self.assertEqual(self.ids(), [latest, newer, skip, older, self.root])

    def test_identical_concurrent_requests_noop_replay_and_stale_undo(self):
        first, = self.page()['items']
        key = identity(first)
        request = {'read': True, 'items': [key]}
        barrier = Barrier(2)

        def mark(app):
            barrier.wait(timeout=10)
            return inbox.update(app, request)

        with ThreadPoolExecutor(2) as pool:
            one, two = pool.map(mark, (self.app, self.application()))
        self.assertEqual(one, two)
        self.assertEqual(one, {'items': [{**key, 'revision': 1, 'read': True}], 'unread_count': 0})
        current = identity(one['items'][0])
        self.assertEqual(inbox.update(self.app, {'read': True, 'items': [current]}), one)
        restored = inbox.update(self.app, {'read': False, 'items': [current]})
        self.assertEqual(restored, {'items': [{**key, 'revision': 2, 'read': False}], 'unread_count': 1})
        self.assertEqual(inbox.lookup(self.app, {'items': [key]})['items'], restored['items'])
        with self.assertRaises(ConfigConflict):
            inbox.update(self.app, request)
        self.assertEqual(self.page()['items'], [{**first, 'revision': 2}])
        inbox.update(self.app, {'read': True, 'items': [identity(restored['items'][0])]})
        with self.assertRaises(ConfigConflict):
            inbox.update(self.app, request)  # Same target, three versions behind.

    def test_batch_validates_every_version_and_binding_before_commit(self):
        child = self.child()
        self.create('other')
        before = self.page()
        other, second, first = map(identity, before['items'])
        for change in ({'task_id': other['task_id']}, {'run_id': self.root}, {'number': 3},
                       {'revision': 1}, {'checkpoint_version': 0}):
            with self.subTest(change=change), self.assertRaises(ConfigConflict):
                inbox.update(self.app, {'read': True, 'items': [other, {**second, **change}]})
            self.assertEqual(self.page(), before)
        # Commit from another connection immediately before acquiring the write
        # lock. Checking a selection only in an earlier read snapshot is unsafe.
        peer = self.application()
        transaction = peer.control_store.transaction

        def after_new_checkpoint():
            self.checkpoint(child, {'content': '执行版本已变化'})
            return transaction()

        with patch.object(peer.control_store, 'transaction', side_effect=after_new_checkpoint), \
                self.assertRaises(ConfigConflict):
            inbox.update(peer, {'read': True, 'items': [first, other, second]})
        with self.assertRaises(ConfigConflict):
            inbox.lookup(self.app, {'items': [first, second]})
        self.assertEqual(self.ids(), [other['run_id'], child, self.root])
        self.assertEqual(self.page()['items'][1]['checkpoint_version'], second['checkpoint_version'] + 1)

    def test_snapshot_keeps_counts_and_detail_consistent_across_writes(self):
        key = identity(self.page()['items'][0])
        with self.store.read_snapshot() as db:
            self.assertEqual(inbox.unread_count(self.app, db), 1)
            inbox.update(self.app, {'read': True, 'items': [key]})
            self.assertEqual(inbox.unread_count(self.app, db), 1)
            self.assertEqual(inbox.read(self.app, self.root, db)['items'], [{**key, 'read': False}])
        self.assertEqual(self.page(), {'items': [], 'next_cursor': None, 'unread_count': 0})

    def test_exact_page_and_batch_limits(self):
        # Reuse one unstarted mock snapshot to exercise 50 independent terminal
        # checkpoints without rerunning a planner for every entry.
        template = self.create('template', finish=False)
        state = self.store.load(self.app.tenant, template)
        state['task'].pop('conversation_context', None)
        runs = [f'item-{n}' for n in range(50)]
        with self.store.transaction() as db:
            for run in runs:
                db.execute('INSERT INTO runs(tenant_id,id,version,state) VALUES(?,?,?,?)',
                           (self.app.tenant, run, state['version'], json.dumps({**state, 'run_id': run})))
        for run in runs:
            self.checkpoint(run, {'content': '结果 ' + run})
        self.assertEqual(len(self.page()['items']), 25)
        page = self.page(limit='50')
        rows = [identity(item) for item in reversed(page['items'])]
        self.assertEqual([row['run_id'] for row in rows], runs)
        last, = self.page(cursor=page['next_cursor'])['items']
        self.assertEqual(last['run_id'], self.root)
        with self.assertRaises(ValueError):
            inbox.update(self.app, {'items': rows + [identity(last)], 'read': True})
        with self.assertRaises(ValueError):
            inbox.lookup(self.app, {'items': rows + [identity(last)]})
        saved = inbox.update(self.app, {'items': rows, 'read': True})
        self.assertEqual(saved, {'items': [{**key, 'read': True, 'revision': 1} for key in rows], 'unread_count': 1})
        self.assertEqual(inbox.lookup(self.app, {'items': rows}), saved)
        self.assertEqual(self.page()['items'], [last])

    def test_strict_query_batch_and_item_validation(self):
        before = self.page()
        key = identity(before['items'][0])
        for query in (None, [], {'unknown': ['x']}, {'status': 'all'}, {'status': []}, {'status': ['read', 'all']},
                      {'status': ['']}, {'status': ['invalid']}, {'visibility': ['closed']}, {'search': ['x' * 201]},
                      {'limit': [1]}, {'limit': ['0']}, {'limit': ['51']}, {'limit': ['1\n']}, {'cursor': ['abc']}):
            with self.subTest(query=query), self.assertRaises(ValueError):
                inbox.page(self.app, query)
        for bad in (None, [], {}, {'items': [key]}, {'items': [key], 'read': True, 'extra': 1},
                    *({'items': [key], 'read': value} for value in (None, 1, 0, 'true'))):
            with self.subTest(request=bad), self.assertRaises(ValueError):
                inbox.update(self.app, bad)
        with self.assertRaises(ValueError):
            inbox.lookup(self.app, {'items': [key], 'read': True})
        invalid = [None, key, [], [None], [key, key], [key, {**key, 'number': 2}],
                   [key, {**key, 'run_id': 'duplicate-turn'}], [{**key, 'title': 'extra'}]]
        for field in key:
            invalid.append([{k: v for k, v in key.items() if k != field}])
            invalid.extend([{**key, field: bad}] for bad in (None, True, 1.5, 'invalid/id', '', -1, 2**53))
        invalid.append([{**key, 'number': 0}])
        with patch.object(self.store, 'transaction', side_effect=AssertionError('unexpected write')), \
                patch.object(self.store, 'read_snapshot', side_effect=AssertionError('unexpected read')):
            for items in invalid:
                with self.subTest(items=items):
                    with self.assertRaises(ValueError):
                        inbox.update(self.app, {'items': items, 'read': True})
                    with self.assertRaises(ValueError):
                        inbox.lookup(self.app, {'items': items})
        self.assertEqual(self.page(), before)

    def test_upgrade_silences_existing_replies_and_preserves_later_changes(self):
        slow = self.create('slow', finish=False)
        child = self.child()
        self.finish(slow)
        pending = self.create('pending', finish=False)
        with self.store.transaction() as db:
            db.execute('DROP TABLE reply_inbox')
        upgraded = self.application()
        self.assertEqual(inbox.page(upgraded, {}), {'items': [], 'next_cursor': None, 'unread_count': 0})
        old = self.page(status='read')['items']
        self.assertEqual([row['run_id'] for row in old], [slow, child, self.root])
        self.assertTrue(all(row['read'] is True and row['received_at'] is None and row['revision'] == 0 for row in old))
        inbox.update(self.app, {'read': False, 'items': [identity(old[0])]})
        self.finish(pending)
        expected = self.page(status='all')
        self.assertEqual(self.ids(), [pending, old[0]['run_id']])
        inbox.schema(self.store)
        self.assertEqual(inbox.page(self.application(), {'status': ['all']}), expected)

    def test_backup_restores_order_receipts_and_unread_count(self):
        self.child()
        second, first = map(identity, self.page()['items'])
        request = {'read': True, 'items': [first]}
        saved = inbox.update(self.app, request)
        expected = self.page(status='all')
        with tempfile.TemporaryDirectory() as directory:
            backup = Path(directory) / 'inbox.zip'
            restored = Path(directory) / 'restored'
            create_backup(self.directory, backup)
            restore_backup(backup, restored)
            app = Application(restored)
            try:
                self.assertEqual(inbox.page(app, {'status': ['all']}), expected)
                self.assertEqual(inbox.update(app, request), saved)
                self.assertEqual(inbox.update(app, {'items': [second], 'read': True})['unread_count'], 0)
                self.assertEqual(self.page(status='all'), expected)
            finally:
                app.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
