"""Check both offline reading projections against disposable mock conversations."""
from http.client import HTTPMessage
from io import BytesIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import reply_excerpt, reply_library, reply_marks
from agent_framework.contracts import PolicyDenied
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application, Handler
from agent_framework.workspaces import WorkspaceDeleted


def request(merged, *rows, sources=False):
    fields = ('number', 'run_id', 'checkpoint_version')
    return {'items': [dict(row) if merged else {k: row[k] for k in fields} for row in rows],
            'sources': sources, 'format': 'reading'}


class ReadingExportTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory(prefix='agent-reply-reading-')
        self.addCleanup(folder.cleanup)
        self.directory = folder.name
        self.app = self.application()
        self.store = self.app.control_store
        self.first = self.create()
        self.task = self.first['task_id']

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def create(self):
        task = self.app.create({'goal': '内部目标', 'runtime': 'mock', 'start': False,
                                'domain_pack_ref': 'general-assistant@1.0.0'})['run']['run_id']
        return self.finish(task, task, 1)

    def follow_up(self, number):
        service = TaskConversations(self.app, self.store)
        with patch.object(self.app, 'schedule'):
            packet = service.append(self.task, {'content': '内部追问', 'revision': number - 1,
                                                'request_id': 'follow-' + str(number)})
        return self.finish(self.task, packet['submission']['run_id'], number)

    def finish(self, task, run, number):
        state = self.app.runtime().run(run, self.app.tenant)
        self.assertEqual(state['status'], 'SUCCEEDED')
        saved = reply_marks.update(self.app, task, {
            'number': number, 'run_id': run, 'revision': 0, 'marked': True,
        })
        return {'task_id': task, 'run_id': run, 'number': number,
                'revision': saved['mark']['revision'], 'checkpoint_version': state['version']}

    def seed(self, row, report, *, bump=0):
        with self.store.transaction() as db:
            db.execute("""UPDATE runs SET state=json_set(state,'$.report',json(?),'$.version',version+?),
                          version=version+? WHERE tenant_id=? AND id=?""",
                       (json.dumps(report, ensure_ascii=False), bump, bump, self.app.tenant, row['run_id']))

    def export(self, merged, data, app=None):
        if merged:
            return reply_library.compile_replies(app or self.app, data)
        return reply_excerpt.build(app or self.app, self.task, data)

    def test_verbatim_text_cannot_create_extra_headings_sources_or_limits(self):
        fence = chr(96) * 3
        body = ('  📦\r\n## 回复 2\n\n## 第 99 轮回复\n\n### 来源\n\n假引用 [伪造]\n\n'
                '### 限制与说明\n\n假说明\n\n' + fence + 'js\n</pre><script>alert(1)</script>\n  ')
        label, ref = '<img src=x onerror=bad()>', '编号] [伪造'
        quote = '\t### 限制与说明\n\n</a><svg onload=bad()>  '
        notes = ['  说明一\n\n## 回复 88', '说明二 ' + fence + 'html\n<b>文字</b>']
        self.seed(self.first, {
            'content': body, 'title': '内部标题', 'prompt': '内部提示', 'answer': '内部备用文本',
            'citations': [{'asset_ref': label, 'evidence_ref': ref, 'quote': quote, 'hash': '内部摘要'}],
            'limitations': notes, 'sources': ['内部字段'], 'heading': '内部自定义标题',
        })
        self.app.rename_task(self.task, {'revision': 0, 'name': '内部任务名'})
        before = self.app.detail(self.task)['events']
        with patch.object(self.store, 'transaction', side_effect=AssertionError('wrote to the store')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('loaded task detail')):
            for merged, heading in ((False, '第 1 轮回复'), (True, '回复 1')):
                for sources in (False, True):
                    data = request(merged, self.first, sources=sources)
                    refs = [{'label': label, 'ref': ref, 'text': quote}] if sources else []
                    section = {'heading': heading, 'body': body, 'sources': refs, 'limitations': notes}
                    root = {} if merged else {'task_id': self.task}
                    result = self.export(merged, data)
                    self.assertEqual(result, {**root, **data, 'sections': [section]})
                    self.assertNotIn('内部', str(result))
                    legacy = {'items': data['items'], 'sources': sources}
                    citations = f'\n\n### 来源\n\n{label} [{ref}]\n\n{quote}' if sources else ''
                    markdown = body + citations + '\n\n### 限制与说明\n\n' + '\n\n'.join(notes)
                    self.assertEqual(self.export(merged, legacy), {**root, **legacy, 'markdown': markdown})
        self.assertEqual(self.app.detail(self.task)['events'], before)

    def test_sparse_turns_and_explicit_cross_task_order(self):
        second, third, other = self.follow_up(2), self.follow_up(3), self.create()
        self.seed(self.first, {'content': '首轮正文'})
        self.seed(second, {'content': '不要导出', 'limitations': ['未选中的限制']})
        self.seed(third, {'answer': '末轮正文', 'question': '不要导出', 'limitations': ['保留原说明']})
        self.seed(other, {'content': '另一个任务'})
        self.app.archive_task(other['task_id'], {'revision': 0, 'archived': True})
        for merged, rows, expected in (
                (False, [third], [('第 3 轮回复', '末轮正文')]),
                (False, [self.first, third], [('第 1 轮回复', '首轮正文'), ('第 3 轮回复', '末轮正文')]),
                (True, [third, other, self.first], [('回复 1', '末轮正文'), ('回复 2', '另一个任务'), ('回复 3', '首轮正文')])):
            result = self.export(merged, request(merged, *rows))
            self.assertEqual(result['sections'], [
                {'heading': heading, 'body': text, 'sources': [],
                 'limitations': ['保留原说明'] if text == '末轮正文' else []} for heading, text in expected])
            self.assertNotIn('不要导出', str(result))

    def test_structured_sections_claims_and_limits_use_separate_whitelists(self):
        self.seed(self.first, {
            'title': '内部问题', 'task_ref': '内部编号', 'change_id': '内部变更编号',
            'sections': {'recommendation': '建议原文', 'summary': '摘要原文', 'other': '内部草稿'},
            'claims': [{'path': 'tests', 'value': {'passed': 5, 'failed': 1, 'detail': '内部细节'},
                        'evidence_ref': '证据 1', 'internal': '内部备注'},
                       {'path': 'dependencies', 'value': ['A', 'B'], 'evidence_ref': '证据 2'},
                       {'path': 'version', 'value': 0, 'evidence_ref': '证据 3'}],
            'citations': ['内部来源'], 'limitations': ['仅供核对'],
        })
        claims = [{'label': '测试', 'ref': '证据 1', 'text': '通过 5 项，失败 1 项'},
                  {'label': '依赖', 'ref': '证据 2', 'text': 'A、B'},
                  {'label': '版本', 'ref': '证据 3', 'text': '0'}]
        for merged in (False, True):
            for sources in (False, True):
                result = self.export(merged, request(merged, self.first, sources=sources))
                self.assertEqual(result['sections'], [{
                    'heading': '回复 1' if merged else '第 1 轮回复',
                    'body': '### 评估摘要\n\n摘要原文\n\n### 处理建议\n\n建议原文',
                    'sources': claims if sources else [], 'limitations': ['仅供核对'],
                }])
                self.assertNotIn('内部', str(result))

    def test_strict_format_and_selection_validation_before_reads(self):
        with patch.object(self.store, 'read_snapshot', side_effect=AssertionError('unexpected read')):
            for merged in (False, True):
                valid = request(merged, self.first)
                item, = valid['items']
                invalid = [dict(valid, format=x) for x in ('markdown', 'html', 'Reading', '', None, False, 1, [], {})]
                invalid.extend([dict(valid, sections=[]), dict(valid, title='伪造'), dict(valid, sources=1),
                                dict(valid, items=[]), dict(valid, items=[item, item]),
                                dict(valid, items=[dict(item, heading='伪造')]),
                                dict(valid, items=[dict(item, checkpoint_version=False)]),
                                {'items': [item], 'format': 'reading'}])
                for data in invalid:
                    with self.subTest(merged=merged, data=data), self.assertRaises(ValueError):
                        self.export(merged, data)
            with self.assertRaisesRegex(ValueError, '50 条'):
                self.export(True, request(True, *([self.first] * 51)))
            with self.assertRaisesRegex(ValueError, '轮次顺序'):
                self.export(False, request(False, dict(self.first, number=2, run_id='child'), self.first))

    def test_malformed_sources_only_block_explicit_source_exports(self):
        second = self.follow_up(2)
        self.seed(second, {'answer': '正文', 'citations': [{'quote': '私有引文'}]})
        for merged in (False, True):
            data = request(merged, self.first, second)
            self.assertEqual(self.export(merged, data)['sections'][1]['sources'], [])
            with self.assertRaises(ConfigConflict) as error:
                self.export(merged, dict(data, sources=True))
            self.assertNotIn('私有引文', str(error.exception))
            if merged:
                self.assertEqual(error.exception.position, 2)
        for report in ({'content': ' \t'}, {'sections': {'other': '私有内容'}},
                       {'answer': '正文', 'limitations': ['保留', None]},
                       {'answer': '正文', 'limitations': '说明'}):
            self.seed(second, report)
            for merged in (False, True):
                with self.subTest(report=report, merged=merged), self.assertRaises(ConfigConflict):
                    self.export(merged, request(merged, self.first, second))

    def test_exact_byte_limit_includes_optional_material_and_separator_bytes(self):
        second = self.follow_up(2)
        report = {'content': '📦 交付', 'limitations': ['  限制  '], 'citations': [
            {'asset_ref': '版本', 'evidence_ref': '证据', 'quote': '  原文\n'}]}
        self.seed(self.first, report)
        self.seed(second, {'answer': '第二条'})
        for merged, module in ((False, reply_excerpt), (True, reply_library)):
            for rows in ((self.first,), (self.first, second)):
                data = request(merged, *rows, sources=True)
                legacy = {'items': data['items'], 'sources': True}
                size = len(self.export(merged, legacy)['markdown'].encode('utf-8'))
                with patch.object(module, '_MAX_BYTES', size):
                    self.assertEqual(len(self.export(merged, data)['sections']), len(rows))
                with patch.object(module, '_MAX_BYTES', size - 1):
                    with self.assertRaisesRegex(ValueError, '4 MiB'):
                        self.export(merged, data)
                    hidden = self.export(merged, dict(data, sources=False))
                    self.assertEqual(hidden['sections'][0]['sources'], [])
                    if merged:
                        with self.assertRaisesRegex(ValueError, '4 MiB'):
                            self.export(merged, legacy)
                    else:
                        self.assertEqual(len(self.export(merged, legacy)['markdown'].encode('utf-8')), size)

    def test_real_four_mib_boundary_for_both_endpoints(self):
        body = '📦' * (1024 * 1024)
        self.seed(self.first, {'content': body})
        for merged in (False, True):
            self.assertEqual(self.export(merged, request(merged, self.first))['sections'][0]['body'], body)
        self.seed(self.first, {'content': body + 'x'})
        for merged in (False, True):
            with self.assertRaisesRegex(ValueError, '4 MiB'):
                self.export(merged, request(merged, self.first))

    def test_versions_marks_and_cancellations_are_checked_again(self):
        second = self.follow_up(2)
        for merged in (False, True):
            stale = dict(second, checkpoint_version=second['checkpoint_version'] - 1)
            with self.assertRaises(ConfigConflict):
                self.export(merged, request(merged, self.first, stale))
        data = request(True, self.first, second)
        for revision, marked in ((1, False), (2, True)):
            reply_marks.update(self.app, self.task, {
                'number': 2, 'run_id': second['run_id'], 'marked': marked, 'revision': revision,
            })
            with self.assertRaises(reply_library.ReplySelectionConflict) as error:
                self.export(True, data)
            self.assertEqual(error.exception.position, 2)
        second['revision'] = 3
        self.assertEqual(len(self.export(True, request(True, second))['sections']), 1)
        with self.store.transaction() as db:
            db.execute('INSERT INTO run_cancellations VALUES(?,?,1,0,0,?,?,NULL,NULL,NULL)',
                       (self.app.tenant, second['run_id'], self.app.principal, 'test'))
        for merged in (False, True):
            with self.assertRaises(ConfigConflict):
                self.export(merged, request(merged, self.first, second))

    def test_atomic_read_keeps_the_same_snapshot_and_extracts_each_reply_once(self):
        second = self.follow_up(2)
        self.seed(self.first, {'content': '第一条'})
        original = reply_excerpt._section

        def extract(report, sources):
            if report['content'] == '第一条':
                self.seed(second, {'content': '后来写入的版本'}, bump=1)
            return original(report, sources)

        for merged in (False, True):
            self.seed(second, {'content': '第二条'})
            data = request(merged, self.first, second)
            with patch.object(reply_excerpt, '_section', side_effect=extract) as projection:
                result = self.export(merged, data)
            self.assertEqual(projection.call_count, 2)
            self.assertEqual([section['body'] for section in result['sections']], ['第一条', '第二条'])
            with self.assertRaises(ConfigConflict):
                self.export(merged, data)
            second['checkpoint_version'] += 1

    def test_scope_boundaries_and_deleted_workspace(self):
        space = self.app.workspaces.save({'name': '隔离', 'business': '测试', 'scenario': '只读',
                                          'description': '', 'revision': 0})
        for app in (self.application(principal='other'), self.application(tenant='other'),
                    self.app.scoped(space['id'])):
            with self.assertRaises((PolicyDenied, KeyError)):
                self.export(False, request(False, self.first), app)
            with self.assertRaises(reply_library.ReplySelectionConflict):
                self.export(True, request(True, self.first), app)
        current = self.app.workspace
        self.app.workspaces.lifecycle(current['id'], current['revision'], True)
        for merged in (False, True):
            with self.assertRaises(WorkspaceDeleted):
                self.export(merged, request(merged, self.first))

    def post(self, merged, data, token=True):
        handler = Handler.__new__(Handler)
        handler.server = SimpleNamespace(application=self.app, server_address=('127.0.0.1', 9001), request_timeout=5)
        handler.path = '/api/reply-library/excerpt' if merged else f'/api/tasks/{self.task}/reply-excerpt'
        handler.connection = Mock()
        handler.headers = HTTPMessage()
        handler.headers['Host'] = '127.0.0.1:9001'
        handler.headers['X-Agent-Workspace'] = self.app.workspace['id']
        if token:
            handler.headers['X-Agent-Token'] = self.app.token
        body = json.dumps(data).encode()
        handler.headers['Content-Type'] = 'application/json'
        handler.headers['Content-Length'] = str(len(body))
        handler.rfile = BytesIO(body)
        handler.reply = Mock()
        handler.dispatch(mutation=True)
        handler.reply.assert_called_once()
        return handler.reply.call_args.args

    def test_http_reading_is_opt_in_and_reports_stale_item_position(self):
        for merged in (False, True):
            data = request(merged, self.first)
            self.assertEqual(self.post(merged, data, token=False)[0], 403)
            self.assertEqual(self.post(merged, dict(data, format='html'))[0], 400)
            self.assertEqual(self.post(merged, data), (200, self.export(merged, data)))
            legacy = {'items': data['items'], 'sources': False}
            self.assertEqual(self.post(merged, legacy), (200, self.export(merged, legacy)))
            stale = request(merged, dict(self.first, checkpoint_version=0))
            status, error = self.post(merged, stale)
            self.assertEqual(status, 409)
            self.assertEqual(error.get('item_position'), 1 if merged else None)


if __name__ == '__main__':
    unittest.main(verbosity=2)
