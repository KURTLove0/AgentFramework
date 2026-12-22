"""Check browsing and compiling marked replies in disposable mock conversations."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import reply_library, reply_marks
from agent_framework.backups import create_backup, restore_backup
from agent_framework.definitions import default_definition
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspaces import WorkspaceDeleted


class ReplyLibraryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='agent-reply-library-')
        self.addCleanup(directory.cleanup)
        self.directory = directory.name
        self.app = self.application()
        self.store = self.app.control_store
        self.agent = self.app.save_agent({
            'name': '标记目录测试', 'revision': 0, 'description': '临时测试',
            'runtime': 'mock', 'model': '', 'options': {}, 'prompt': '内部指令',
            'skills': [], 'mcp_servers': [],
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        self.root = self.create('first')

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def create(self, request):
        task = self.app.start_task({
            'goal': '原目标 ' + request, 'agent_id': self.agent['id'],
            'agent_revision': self.agent['revision'], 'request_id': request,
        }, start=False)['run']['run_id']
        self.finish(task)
        return task

    def finish(self, run):
        self.assertEqual(self.app.runtime().run(run, self.app.tenant)['status'], 'SUCCEEDED')

    def child(self):
        with patch.object(self.app, 'schedule'):
            packet = TaskConversations(self.app, self.store).append(self.root, {
                'content': '私有追问', 'revision': 1, 'request_id': 'child',
            })
        run = packet['submission']['run_id']
        self.finish(run)
        return run

    def mark(self, run, revision=0, marked=True, number=1):
        reply_marks.update(self.app, run if number == 1 else self.root, {
            'run_id': run, 'number': number, 'revision': revision, 'marked': marked,
        })

    def seed(self, run, path, value):
        with self.store.transaction() as db:
            db.execute('UPDATE runs SET state=json_set(state,?,json(?)) WHERE tenant_id=? AND id=?',
                       (path, json.dumps(value), self.app.tenant, run))

    def page(self, **kw):
        return reply_library.page(self.app, {key: [value] for key, value in kw.items()})

    def ids(self, **kw):
        return [item['run_id'] for item in self.page(**kw)['items']]

    def selection(self, *runs):
        rows = {row['run_id']: row for row in self.page(limit='50')['items']}
        keys = ('task_id', 'run_id', 'number', 'revision', 'checkpoint_version')
        return {'items': [{key: rows[run][key] for key in keys} for run in runs], 'sources': False}

    def test_virtual_and_registered_turns_and_read_only_projection(self):
        self.assertEqual(self.page(), {'items': [], 'next_cursor': None})
        self.mark(self.root)
        first, = self.page()['items']
        self.assertEqual(set(first), {'task_id', 'run_id', 'number', 'revision', 'title',
                                     'archived', 'marked_at', 'before', 'match', 'after',
                                     'checkpoint_version', 'has_sources'})
        self.assertEqual(first['checkpoint_version'], self.store.load(self.app.tenant, self.root)['version'])
        self.assertIs(first['has_sources'], False)
        self.assertEqual(first['title'], '原目标 first')
        self.assertGreater(first['marked_at'], 0)
        child = self.child()
        self.assertEqual(self.page()['items'], [first])
        self.mark(child, number=2)
        with patch.object(self.store, 'transaction', side_effect=AssertionError('write')), \
                patch.object(self.store, 'load', side_effect=AssertionError('hydrated run')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('hydrated task')):
            second, same = self.page()['items']
        self.assertEqual(same, first)
        self.assertEqual((second['task_id'], second['run_id'], second['number']), (self.root, child, 2))

    def test_abandoning_an_unconfirmed_follow_up_keeps_the_virtual_first_mark(self):
        self.mark(self.root)
        first, = self.page()['items']
        selection = self.selection(self.root)
        export = reply_library.compile_replies(self.app, selection)
        service = TaskConversations(self.app, self.store)
        service.abandon(self.root, {'request_id': 'unsent', 'revision': 1})
        self.assertEqual(self.page()['items'], [first])
        self.assertEqual(reply_library.compile_replies(self.app, selection), export)
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET principal='other'")
        self.assertEqual(self.ids(), [])
        with self.assertRaises(ConfigConflict):
            reply_library.compile_replies(self.app, selection)

    def test_compile_only_selected_fields_in_explicit_order_without_writes(self):
        child, other = self.child(), self.create('other')
        text = '  首轮正文 📦\r\n**保留 Markdown**  \n'
        self.seed(self.root, '$.report', {'content': text, 'prompt': '内部指令', 'title': '内部标题'})
        self.seed(child, '$.report', {
            'answer': '追问回复', 'question': '内部问题', 'limitations': ['仅供参考'],
            'citations': [{'asset_ref': '指南@3', 'evidence_ref': '证据-2', 'quote': '  逐字引文\n',
                           'content_hash': '内部摘要'}],
        })
        self.seed(other, '$.report', {
            'title': '内部报告名', 'sections': {'summary': '变更摘要', 'internal': '内部草稿'},
            'claims': [{'path': 'tests', 'value': {'passed': 1, 'failed': 2}, 'evidence_ref': '证据-1'}],
        })
        self.mark(self.root)
        self.mark(child, number=2)
        self.mark(other)
        self.mark(self.create('not-selected'))
        self.app.archive_task(other, {'revision': 0, 'archived': True})
        self.app.rename_task(self.root, {'name': '内部任务名', 'revision': 0})
        rows = self.page()['items']
        self.assertEqual([r['run_id'] for r in rows if r['has_sources']], [other, child])
        self.assertNotIn('逐字引文', str(rows))
        self.assertNotIn('证据-1', str(rows))
        request = self.selection(child, other, self.root)
        before = self.app.detail(self.root)['events']
        with patch.object(self.store, 'transaction', side_effect=AssertionError('write')), \
                patch.object(self.store, 'load', side_effect=AssertionError('hydrated run')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('hydrated task')):
            plain = reply_library.compile_replies(self.app, request)
            quoted = reply_library.compile_replies(self.app, {**request, 'sources': True})
        expected = ('## 回复 1\n\n追问回复\n\n### 限制与说明\n\n仅供参考\n\n'
                    '## 回复 2\n\n### 评估摘要\n\n变更摘要\n\n## 回复 3\n\n' + text)
        self.assertEqual(plain, {**request, 'markdown': expected})
        expected = expected.replace('追问回复', '追问回复\n\n### 来源\n\n指南@3 [证据-2]\n\n  逐字引文\n')
        expected = expected.replace('变更摘要', '变更摘要\n\n### 来源\n\n测试 [证据-1]\n\n通过 1 项，失败 2 项')
        self.assertEqual(quoted, {**request, 'sources': True, 'markdown': expected})
        self.assertEqual(reply_library.compile_replies(self.app, self.selection(self.root))['markdown'], text)
        self.assertEqual(self.page()['items'], rows)
        self.assertEqual(self.app.detail(self.root)['events'], before)

    def test_compile_strict_selection_and_duplicate_checks_before_reading(self):
        self.mark(self.root)
        request = self.selection(self.root)
        item, = request['items']
        invalid = [None, [], {}, {'items': [item]}, {'items': [], 'sources': True},
                   {**request, 'extra': 1}, {**request, 'items': item}, {**request, 'sources': 1},
                   {**request, 'sources': None}, {**request, 'items': [None]},
                   {**request, 'items': [item, item]}, {**request, 'items': [item, {**item, 'number': 2}]},
                   {**request, 'items': [item, {**item, 'run_id': 'other'}]},
                   {**request, 'items': [{**item, 'content': 'caller body'}]}]
        for key in item:
            invalid.append({**request, 'items': [{k: v for k, v in item.items() if k != key}]})
            bad = [None, True, 1.5, 'invalid/id', '', -1, 2**53]
            if key != 'checkpoint_version':
                bad.append(0)
            if key not in ('task_id', 'run_id'):
                bad.append('1')
            invalid.extend({**request, 'items': [{**item, key: x}]} for x in bad)
        with patch.object(self.store, 'read_snapshot', side_effect=AssertionError('unexpected read')):
            for data in invalid:
                with self.subTest(data=data), self.assertRaises(ValueError):
                    reply_library.compile_replies(self.app, data)

    def test_compile_exact_count_and_utf8_byte_limits(self):
        # Duplicate the saved mock checkpoint with fresh identities so even
        # the 50th selection has a real mark and an authorized first turn.
        root = self.store.load(self.app.tenant, self.root)
        root['task'].pop('conversation_context', None)
        runs = [f'selected-{i}' for i in range(51)]
        with self.store.transaction() as db:
            for run in runs:
                state = {**root, 'run_id': run, 'report': {'content': '第 ' + run + ' 项 📦'}}
                db.execute('INSERT INTO runs(tenant_id,id,version,state) VALUES(?,?,?,?)',
                           (self.app.tenant, run, root['version'], json.dumps(state)))
        for run in runs:
            self.mark(run)
        request = self.selection(*runs[1:])
        markdown = reply_library.compile_replies(self.app, request)['markdown']
        self.assertEqual(markdown, '\n\n'.join(f'## 回复 {i}\n\n第 {run} 项 📦'
                                             for i, run in enumerate(runs[1:], 1)))
        size = len(markdown.encode('utf-8'))
        with patch.object(reply_library, '_MAX_BYTES', size):
            self.assertEqual(reply_library.compile_replies(self.app, request)['markdown'], markdown)
        with patch.object(reply_library, '_MAX_BYTES', size - 1), self.assertRaisesRegex(ValueError, '4 MiB'):
            reply_library.compile_replies(self.app, request)
        request['items'].append({**request['items'][0], 'task_id': runs[0], 'run_id': runs[0]})
        with self.assertRaisesRegex(ValueError, '50 条'):
            reply_library.compile_replies(self.app, request)

    def test_compile_reads_one_snapshot_and_rejects_removed_then_restored_mark(self):
        other = self.create('other')
        self.mark(self.root)
        self.mark(other)
        request = self.selection(self.root, other)
        expected = reply_library.compile_replies(self.app, request)
        original = reply_library._markdown

        def render(report, sources):
            if '原目标 first' in report['content']:
                self.mark(other, 1, False)  # Commits on another connection between the two reads.
            return original(report, sources)

        with patch.object(reply_library, '_markdown', side_effect=render):
            self.assertEqual(reply_library.compile_replies(self.app, request), expected)
        self.assertEqual(self.ids(), [self.root])
        with self.assertRaisesRegex(ConfigConflict, '第 2 条'):
            reply_library.compile_replies(self.app, request)
        first, second = request['items']
        with self.assertRaisesRegex(ConfigConflict, '第 2 条'):
            reply_library.compile_replies(self.app, {**request, 'items': [first, {**second, 'revision': 2}]})
        self.mark(other, 2)
        with self.assertRaisesRegex(ConfigConflict, '第 2 条'):
            reply_library.compile_replies(self.app, request)
        refreshed = reply_library.compile_replies(self.app, self.selection(self.root, other))
        self.assertEqual(refreshed['markdown'], expected['markdown'])
        self.assertEqual(refreshed['items'][1]['revision'], 3)

    def test_compile_requires_every_mark_run_and_checkpoint_to_match(self):
        other, child = self.create('other'), self.child()
        self.mark(other)
        self.mark(child, number=2)
        request = self.selection(other, child)
        first, second = request['items']
        for change in ({'task_id': other}, {'run_id': self.root}, {'number': 3},
                       {'revision': 2}, {'checkpoint_version': 0}):
            with self.subTest(change=change), self.assertRaisesRegex(ConfigConflict, '第 2 条'):
                reply_library.compile_replies(self.app, {**request, 'items': [first, {**second, **change}]})
        self.seed(child, '$.report', {'answer': '合法回复', 'citations': [{'quote': '无编号'}]})
        self.assertIn('合法回复', reply_library.compile_replies(self.app, request)['markdown'])
        with self.assertRaisesRegex(ConfigConflict, '第 2 条'):
            reply_library.compile_replies(self.app, {**request, 'sources': True})
        with self.store.transaction() as db:
            db.execute("""UPDATE runs SET state=json_set(state,'$.version',version+1),version=version+1
                          WHERE tenant_id=? AND id=?""", (self.app.tenant, child))
        with self.assertRaisesRegex(ConfigConflict, '第 2 条'):
            reply_library.compile_replies(self.app, request)
        refreshed = self.selection(other, child)
        self.assertIn('合法回复', reply_library.compile_replies(self.app, refreshed)['markdown'])
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='QUEUED' WHERE run_id=?", (child,))
        with self.assertRaisesRegex(ConfigConflict, '第 2 条'):
            reply_library.compile_replies(self.app, refreshed)

    def test_search_only_visible_reply_text_and_current_display_title(self):
        child = self.child()
        self.mark(child, number=2)
        self.app.rename_task(self.root, {'name': '发货批次', 'revision': 0})
        self.seed(child, '$.report', {
            'question': '私有追问', 'title': '私有标题', 'citations': [{'quote': '私有来源'}],
            'answer': 'İ' + '长' * 300 + '📦Q_50%' + '尾' * 200,
        })
        for term in ('私有', '原目标', '内部指令', 'QX50', '当前使用离线'):
            self.assertEqual(self.ids(search=term), [])
        item, = self.page(search='  📦q_50%  ')['items']
        self.assertEqual(item['match'], '📦Q_50%')
        self.assertEqual(item['before'], '…' + '长' * 64)
        self.assertEqual(item['after'], '尾' * 64 + '…')
        title, = self.page(search='发货')['items']
        self.assertEqual(title['title'], '发货批次')
        self.assertEqual(title['match'], '')
        self.assertEqual(len(title['before']), 161)
        self.assertNotIn('私有', str(title))
        self.seed(child, '$.report', {'sections': {'impact': '发货延迟', 'internal': '内部草稿'}})
        self.assertEqual(self.ids(search='延迟'), [child])
        self.assertEqual(self.ids(search='内部草稿'), [])

    def test_archive_and_name_changes_are_current_and_do_not_reorder(self):
        other = self.create('other')
        # The mock runtime normally repeats the goal in its reply. Isolate
        # title matching from replies which legitimately contain the goal.
        for run in (self.root, other):
            self.seed(run, '$.report', {'content': '已发货'})
        self.mark(self.root)
        self.mark(other)
        self.app.archive_task(self.root, {'revision': 0, 'archived': True})
        self.app.rename_task(self.root, {'name': '标记后重命名', 'revision': 0})
        self.assertEqual(self.ids(), [other, self.root])
        self.assertEqual(self.ids(visibility='active'), [other])
        self.assertEqual(self.ids(visibility='archived', search='重命名'), [self.root])
        self.assertTrue(self.page(visibility='archived')['items'][0]['archived'])
        self.assertEqual(self.ids(search='原目标'), [other])

    def test_keyset_during_retries_removal_clock_adjustments_and_new_marks(self):
        other, newest = self.create('other'), self.create('newest')
        with patch('agent_framework.reply_marks.time.time', return_value=100):
            self.mark(self.root)
            self.mark(other)
        self.mark(self.root)  # retry of a lost receipt
        self.assertEqual(self.ids(), [other, self.root])
        cursor = self.page(limit='1')['next_cursor']
        self.mark(other, 1, False)
        self.mark(newest)
        self.assertEqual(self.ids(cursor=cursor), [self.root])
        self.mark(self.root, 1, False)
        with patch('agent_framework.reply_marks.time.time', return_value=10):
            self.mark(self.root, 2)
        self.assertEqual(self.ids(), [self.root, newest])
        self.assertEqual(self.page()['items'][0]['revision'], 3)
        self.assertEqual(self.page(cursor=cursor), {'items': [], 'next_cursor': None})
        self.assertEqual(reply_library.page(self.application(), {}), self.page())

    def test_filter_before_pagination_and_bind_cursor_to_scope_and_query(self):
        for key in ('match-one', 'skip', 'match-two', 'last'):
            self.mark(self.create(key))
        first = self.page(search='match', limit='1')
        self.assertEqual(first['items'][0]['title'], '原目标 match-two')
        cursor = first['next_cursor']
        last = self.page(search='MATCH', limit='1', cursor=cursor)
        self.assertEqual(last['items'][0]['title'], '原目标 match-one')
        self.assertIsNone(last['next_cursor'])
        for kw in ({'search': 'skip'}, {'search': 'match', 'visibility': 'active'}):
            with self.assertRaises(ValueError):
                self.page(cursor=cursor, **kw)
        with self.assertRaises(ValueError):
            reply_library.page(self.application(principal='other'), {'search': ['match'], 'cursor': [cursor]})

    def test_query_validation(self):
        for bad in [None, [], {'unknown': ['x']}, {'search': 'x'}, {'search': []},
                    {'search': ['a', 'b']}, {'limit': [1]}, {'cursor': [None]}]:
            with self.assertRaises(ValueError):
                reply_library.page(self.app, bad)
        for key, values in {'visibility': ['closed', ''], 'search': ['x' * 201],
                            'limit': ['0', '51', '-1', '1.0', '1\n', '9' * 10000],
                            'cursor': ['', 'abc', '1.' + '0' * 64, '9' * 19 + '.' + '0' * 64]}.items():
            for value in values:
                with self.assertRaises(ValueError):
                    self.page(**{key: value})

    def test_principal_tenant_workspace_and_deletion(self):
        self.mark(self.root)
        request = self.selection(self.root)
        workspace = self.app.workspaces.save({
            'name': '另一空间', 'business': '测试', 'scenario': '隔离', 'description': '', 'revision': 0,
        })
        for other in (self.application(principal='someone'), self.application(tenant='different'),
                      self.app.scoped(workspace['id'])):
            self.assertEqual(reply_library.page(other, {})['items'], [])
            with self.assertRaises(ConfigConflict) as wrong_scope:
                reply_library.compile_replies(other, request)
            with self.assertRaises(ConfigConflict) as absent:
                reply_library.compile_replies(other, {
                    **request, 'items': [{**request['items'][0], 'run_id': 'missing', 'task_id': 'missing'}]})
            self.assertEqual(str(wrong_scope.exception), str(absent.exception))
        space = self.app.workspace
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            self.page()
        with self.assertRaises(WorkspaceDeleted):
            reply_library.compile_replies(self.app, request)

    def test_recheck_both_root_and_marked_turn_access_and_membership(self):
        child = self.child()
        self.mark(child, number=2)
        request = self.selection(child)
        for run in (self.root, child):
            saved = self.store.load(self.app.tenant, run)
            for field in ('principal', 'project_id', 'tenant_id'):
                self.seed(run, '$.task.' + field, 'outside')
                self.assertEqual(self.ids(), [])
                with self.assertRaises(ConfigConflict):
                    reply_library.compile_replies(self.app, request)
                self.seed(run, '$.task.' + field, saved['task'][field])
            self.seed(run, '$.task.conversation_context', {'turn': 2, 'task_id': 'different'})
            self.assertEqual(self.ids(), [])
            with self.assertRaises(ConfigConflict):
                reply_library.compile_replies(self.app, request)
            self.seed(run, '$.task.conversation_context', saved['task'].get('conversation_context'))
        self.assertEqual(self.ids(), [child])
        self.assertTrue(reply_library.compile_replies(self.app, request)['markdown'])
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET workspace='outside'")
        self.assertEqual(self.ids(), [])
        with self.assertRaises(ConfigConflict):
            reply_library.compile_replies(self.app, request)

    def test_unfinished_cancelled_and_missing_reply(self):
        self.mark(self.root)
        request = self.selection(self.root)
        for status in ('RUNNING', 'CANCELLED', 'FAILED'):
            self.seed(self.root, '$.status', status)
            self.assertEqual(self.ids(), [])
            with self.assertRaises(ConfigConflict):
                reply_library.compile_replies(self.app, request)
        self.seed(self.root, '$.status', 'SUCCEEDED')
        for report in (None, {}, {'content': ' '}, {'sections': {'internal': 'hidden'}},
                       {'content': {'value': 'hidden'}}, {'answer': ['hidden']},
                       {'sections': '{"summary":"hidden"}'}):
            self.seed(self.root, '$.report', report)
            self.assertEqual(self.ids(), [])
            with self.assertRaises(ConfigConflict):
                reply_library.compile_replies(self.app, request)
        self.seed(self.root, '$.report', {'content': '完成'})
        self.assertEqual(self.ids(), [self.root])
        with self.store.transaction() as db:
            db.execute('INSERT INTO run_cancellations VALUES(?,?,1,0,0,?,?,NULL,NULL,NULL)',
                       (self.app.tenant, self.root, self.app.principal, 'test'))
        self.assertEqual(self.ids(), [])
        with self.assertRaises(ConfigConflict):
            reply_library.compile_replies(self.app, request)

    def test_legacy_rows_have_stable_order_without_invented_dates(self):
        other = self.create('other')
        self.mark(self.root)
        self.mark(other)
        with self.store.transaction() as db:
            db.execute('DROP TABLE reply_mark_order')
        reply_marks.schema(self.store)
        self.assertEqual(self.ids(), [other, self.root])
        self.assertTrue(all(row['marked_at'] is None for row in self.page()['items']))
        self.mark(self.root, 1, False)
        self.mark(self.root, 2)
        reply_marks.schema(self.store)
        self.assertEqual(self.ids(), [self.root, other])
        self.assertGreater(self.page()['items'][0]['marked_at'], 0)

    def test_backup_restores_order_versions_and_inactive_marks(self):
        child = self.child()
        self.mark(child, number=2)
        self.mark(self.root)
        removed = self.create('removed')
        self.mark(removed)
        self.mark(removed, 1, False)
        expected = self.page()
        request = self.selection(child, self.root)
        export = reply_library.compile_replies(self.app, request)
        self.assertEqual(self.ids(), [self.root, child])
        with tempfile.TemporaryDirectory() as directory:
            backup = Path(directory) / 'marks.zip'
            restored = Path(directory) / 'restored'
            create_backup(self.directory, backup)
            restore_backup(backup, restored)
            app = Application(restored)
            try:
                self.assertEqual(reply_library.page(app, {}), expected)
                self.assertEqual(reply_library.compile_replies(app, request), export)
                saved, = reply_marks.inspect(app, removed)['marks']
                self.assertFalse(saved['marked'])
                self.assertEqual(saved['revision'], 2)
                reply_marks.update(app, removed, {**saved, 'marked': True})
                self.assertEqual(reply_library.page(app, {})['items'][0]['run_id'], removed)
                self.assertEqual(self.page(), expected)
            finally:
                app.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
