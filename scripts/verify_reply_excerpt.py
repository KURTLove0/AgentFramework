"""Check selected reply exports with real mock tasks in disposable workspaces."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import reply_excerpt, reply_marks
from agent_framework.contracts import PolicyDenied, canonical
from agent_framework.definitions import default_definition
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspaces import WorkspaceDeleted


def request(*items, sources=False):
    return {'items': list(items), 'sources': sources}


class ReplyExcerptTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='agent-reply-excerpt-')
        self.addCleanup(temporary.cleanup)
        self.directory = temporary.name
        self.app = self.application()
        self.store = self.app.control_store
        self.service = TaskConversations(self.app, self.store)
        self.agent = self.app.save_agent({
            'name': '内部执行身份', 'description': '交付核对', 'runtime': 'mock',
            'model': '', 'options': {}, 'prompt': '内部指令', 'skills': [],
            'mcp_servers': [], 'revision': 0,
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        self.first = self.task('first')
        self.task_id = self.first['run_id']

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def task(self, key):
        packet = self.app.start_task({
            'goal': '私有目标 ' + key, 'agent_id': self.agent['id'],
            'agent_revision': self.agent['revision'], 'request_id': key,
        }, start=False)
        return self.finish(1, packet['run']['run_id'])

    def finish(self, number, run_id):
        saved = self.app.runtime().run(run_id, self.app.tenant)
        self.assertEqual(saved['status'], 'SUCCEEDED')
        return {'number': number, 'run_id': run_id, 'checkpoint_version': saved['version']}

    def follow_up(self, number):
        with patch.object(self.app, 'schedule'):
            packet = self.service.append(self.task_id, {
                'request_id': f'message-{number}', 'revision': number - 1,
                'content': f'不交付的原文 {number}',
            })
        return self.finish(number, packet['submission']['run_id'])

    def seed(self, item, **changes):
        # Insert representative saved artifacts without asking a live model
        # to produce sentinel text, malformed data or a concurrent edit.
        with self.store.transaction() as db:
            run = self.store.load(self.app.tenant, item['run_id'], db=db)
            run.update(changes)
            db.execute('UPDATE runs SET state=?,version=? WHERE tenant_id=? AND id=?',
                       (canonical(run), run['version'], self.app.tenant, item['run_id']))

    def export(self, *items, sources=False):
        return reply_excerpt.build(self.app, self.task_id, request(*items, sources=sources))['markdown']

    def test_single_reply_is_verbatim_and_read_only(self):
        body = '  行首\t和尾部两个空格  \r\n\n🧑🏽‍💻 e\u0301 **保留 Markdown**\n<code>原文</code> \n'
        self.seed(self.first, report={'title': '内部标题', 'content': body, 'raw': '内部数据'})
        self.app.rename_task(self.task_id, {'name': '内部任务名', 'revision': 0})
        original = self.app.detail(self.task_id)
        with patch.object(self.store, 'transaction', side_effect=AssertionError('unexpected write')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('unexpected full task read')):
            result = reply_excerpt.build(self.app, self.task_id, request(self.first))
        self.assertEqual(result, {'task_id': self.task_id, 'markdown': body, **request(self.first)})
        self.assertEqual(original['events'], self.app.detail(self.task_id)['events'])

    def test_only_selected_completed_turns_keep_original_numbers(self):
        second = self.follow_up(2)
        third = self.follow_up(3)
        self.seed(self.first, report={'title': '原始要求', 'content': '  首轮正文\n'})
        self.seed(second, report={'content': '未选内容', 'limitations': ['未选说明']})
        self.seed(third, report={'question': '内部问题', 'answer': '末轮正文', 'limitations': ['范围说明']})
        with patch.object(self.service, 'dispatch', return_value=False):
            pending = self.service.append(self.task_id, {
                'request_id': 'pending', 'revision': 3, 'content': '正在排队的私有补充',
            })
        self.assertEqual(self.export(self.first, third),
                         '## 第 1 轮回复\n\n  首轮正文\n\n\n## 第 3 轮回复\n\n末轮正文\n\n### 限制与说明\n\n范围说明')
        queued = {'number': 4, 'run_id': pending['submission']['run_id'], 'checkpoint_version': 0}
        with self.assertRaises(ConfigConflict):
            self.export(self.first, queued)

    def test_sources_opt_in_preserves_quotes_and_limitations(self):
        quote = '  引用第一行\n引用末行  '
        self.seed(self.first, report={
            'question': '原始问题', 'answer': '交付内容', 'limitations': ['限制一', '限制二'],
            'citations': [{'asset_ref': '资料@3', 'evidence_ref': '凭据-2', 'quote': quote,
                           'content_hash': '内部哈希', 'prompt': '内部要求'}],
        })
        notes = '\n\n### 限制与说明\n\n限制一\n\n限制二'
        self.assertEqual(self.export(self.first), '交付内容' + notes)
        self.assertEqual(self.export(self.first, sources=True),
                         '交付内容\n\n### 来源\n\n资料@3 [凭据-2]\n\n' + quote + notes)

    def test_change_reports_use_only_known_sections_and_fact_values(self):
        self.seed(self.first, report={
            'title': '内部标题', 'task_ref': '内部索引', 'change_id': '内部编号',
            'sections': {'summary': '摘要原文', 'impact': '影响原文', 'risks': '风险原文',
                         'test_results': '测试原文', 'rollback': '回滚原文',
                         'recommendation': '建议原文', 'internal': '内部草稿'},
            'claims': [
                {'path': key, 'value': value, 'evidence_ref': '证据一', 'extra': '内部字段'}
                for key, value in [('version', 8), ('service', '服务 A'), ('dependencies', ['依赖 A', '依赖 B']),
                                   ('tests', {'passed': 7, 'failed': 2, 'notes': '内部注解'}), ('rollback', '回切')]
            ],
            'limitations': ['仅供核对'],
        })
        without = self.export(self.first)
        with_refs = self.export(self.first, sources=True)
        for markdown in (without, with_refs):
            self.assertNotIn('内部', markdown)
            for section in ('摘要原文', '影响原文', '风险原文', '测试原文', '回滚原文', '建议原文', '仅供核对'):
                self.assertIn(section, markdown)
        for fact in ('证据一', '服务 A', '依赖 A、依赖 B', '通过 7 项，失败 2 项', '回切'):
            self.assertNotIn(fact, without)
            self.assertIn(fact, with_refs)

    def test_strict_request_shape_and_order(self):
        first = self.first
        second = self.follow_up(2)
        invalid = [None, [], {}, {'items': [first]}, request(), request(first, first), request(second, first),
                   request(first, {**first, 'number': 2}), request({'number': 1}), request('bad'),
                   request({**first, 'run_id': 'bad/id'}), request({**first, 'text': 'caller body'}),
                   {**request(first), 'task_id': self.task_id}, request(first, sources=1),
                   request(first, sources=None), {'items': first, 'sources': True}]
        for key in ('number', 'checkpoint_version'):
            invalid.extend(request({**first, key: value}) for value in (True, None, '1', 1.0, -1, 2**53))
        invalid.append(request({**first, 'number': 0}))
        for data in invalid:
            with self.subTest(data=data), self.assertRaises(ValueError):
                reply_excerpt.build(self.app, self.task_id, data)

    def test_any_mismatch_rejects_the_entire_request(self):
        second = self.follow_up(2)
        other = self.task('other')
        for change in ({'checkpoint_version': second['checkpoint_version'] + 1}, {'number': 3},
                       {'run_id': 'absent'}, {'run_id': other['run_id']}):
            with self.subTest(change=change), self.assertRaises(ConfigConflict):
                self.export(self.first, {**second, **change})
        with self.assertRaises(KeyError):
            reply_excerpt.build(self.app, second['run_id'], request(self.first))
        run = self.store.load(self.app.tenant, second['run_id'])
        run['task']['conversation_context']['task_id'] = other['run_id']
        self.seed(second, task=run['task'])
        with self.assertRaises(ConfigConflict):
            self.export(self.first, second)

    def test_incomplete_saves_cannot_be_mistaken_for_finished_replies(self):
        for status in ('CREATED', 'RUNNING', 'WAITING_INPUT', 'NEEDS_REVIEW', 'FAILED', 'EXPIRED', 'CANCELLED'):
            self.seed(self.first, status=status, report={'content': '已保存但未完成'})
            with self.subTest(status=status), self.assertRaises(ConfigConflict):
                self.export(self.first)
        for report in (None, [], {}, {'content': ' \t\n'}, {'answer': {'other': 'secret'}},
                       {'sections': {'other': 'secret'}}, {'content': '正文', 'limitations': '说明'},
                       {'content': '正文', 'citations': [{'asset_ref': '无原文'}]},
                       {'sections': {'summary': '正文'}, 'claims': [{'path': 'other', 'evidence_ref': 'e'}]}):
            self.seed(self.first, status='SUCCEEDED', report=report)
            with self.subTest(report=report), self.assertRaises(ConfigConflict):
                self.export(self.first, sources=True)

    def test_workspace_principal_and_tenant_boundaries(self):
        new = self.app.workspaces.save({
            'name': '另一个空间', 'business': '测试', 'scenario': '隔离', 'description': '', 'revision': 0,
        })
        for app in (self.application(principal='another'), self.application(tenant='another'),
                    self.app.scoped(new['id'])):
            with self.assertRaises((PolicyDenied, KeyError)):
                reply_excerpt.build(app, self.task_id, request(self.first))
        self.service.register(self.service.root(self.task_id))
        with self.store.transaction() as db:
            db.execute('UPDATE task_conversations SET workspace=? WHERE tenant=? AND id=?',
                       (new['id'], self.app.tenant, self.task_id))
        with self.assertRaises(PolicyDenied):
            self.export(self.first)
        space = self.app.workspace
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            self.export(self.first)

    def test_cancellation_and_frozen_root_mismatch_prevent_export(self):
        second = self.follow_up(2)
        with self.store.transaction() as db:
            db.execute('INSERT INTO run_cancellations VALUES(?,?,1,0,0,?,?,NULL,NULL,NULL)',
                       (self.app.tenant, self.task_id, self.app.principal, 'test'))
        with self.assertRaises(ConfigConflict):
            self.export(self.first, second)
        # Only the selected turn's execution state constrains delivery.
        self.assertTrue(self.export(second))
        root = self.store.load(self.app.tenant, self.task_id)
        root['task']['conversation_context']['task_id'] = 'elsewhere'
        self.seed(self.first, task=root['task'])
        with self.assertRaises(KeyError):
            self.export(second)

    def test_marks_never_change_selection_or_disclose_other_replies(self):
        second = self.follow_up(2)
        self.seed(self.first, report={'content': '手工选择'})
        self.seed(second, report={'content': '已标记，未选择'})
        packet = reply_marks.update(self.app, self.task_id, {
            'number': 2, 'run_id': second['run_id'], 'marked': True, 'revision': 0,
        })
        self.assertEqual(self.export(self.first), '手工选择')
        self.assertEqual(reply_marks.inspect(self.app, self.task_id)['marks'], [packet['mark']])

    def test_all_selected_replies_share_one_snapshot(self):
        second = self.follow_up(2)
        self.seed(self.first, report={'content': '第一条'})
        self.seed(second, report={'content': '第二条原文'})
        original = reply_excerpt._markdown

        def render(report, sources):
            if report['content'] == '第一条':
                self.seed(second, report={'content': '并发更新'}, version=second['checkpoint_version'] + 1)
            return original(report, sources)

        with patch.object(reply_excerpt, '_markdown', side_effect=render):
            self.assertEqual(self.export(self.first, second), '## 第 1 轮回复\n\n第一条\n\n## 第 2 轮回复\n\n第二条原文')
        with self.assertRaises(ConfigConflict):
            self.export(self.first, second)


if __name__ == '__main__':
    unittest.main(verbosity=2)
