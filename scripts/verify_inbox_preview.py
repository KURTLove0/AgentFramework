"""Exercise the inbox HTTP handler and disposable mock runs without opening a port."""
from http.client import HTTPResponse
from io import BytesIO
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import verify_reply_quote as fixture
from agent_framework import reply_inbox as inbox, reply_quote
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Handler


PATH = '/api/reply-inbox/preview'


def ref(turn, task_id=None, revision=0):
    return {**turn, 'task_id': task_id or turn['run_id'], 'revision': revision}


class InboxPreviewTests(unittest.TestCase):
    def setUp(self):
        self.fx = fixture.ReplyQuoteTests()
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()
        self.app, self.store = self.fx.app, self.fx.store
        self.task, self.first = self.fx.task, ref(self.fx.first)
        self.server = SimpleNamespace(application=self.app, server_address=('127.0.0.1', 9001), request_timeout=5)

    def request(self, data, *, path=PATH, method='POST', token=True, workspace=None, headers=None):
        app = self.server.application
        fields = {'Host': '127.0.0.1:9001', 'Content-Type': 'application/json'}
        if token:
            fields['X-Agent-Token'] = app.token if token is True else token
        if workspace is not False:
            fields['X-Agent-Workspace'] = workspace or app.workspace['id']
        payload = data if isinstance(data, bytes) else json.dumps(data).encode()
        payload = payload if method == 'POST' else b''
        fields['Content-Length'] = str(len(payload))
        fields.update(headers or {})
        # Only replace the transport. Parse the request and response with the
        # real HTTP implementations, including status, headers and body length.
        lines = [f'{method} {path} HTTP/1.0', *(f'{k}: {v}' for k, v in fields.items()), '', '']
        connection, result = Mock(), BytesIO()
        connection.makefile.return_value = BytesIO('\r\n'.join(lines).encode('latin-1') + payload)
        connection.sendall.side_effect = result.write
        Handler(connection, ('127.0.0.1', 9002), self.server)
        result.seek(0)
        connection.makefile.return_value = result
        with HTTPResponse(connection) as response:
            response.begin()
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            self.assertEqual(response.getheader('Content-Type'), 'application/json; charset=utf-8')
            return response.status, json.loads(response.read())

    def preview(self, data, **kwargs):
        status, packet = self.request(data, **kwargs)
        self.assertEqual(status, 200, packet)
        self.assertEqual(set(packet), {'item', 'mark', 'title', 'archived', 'received_at', 'text',
                                       'has_sources', 'limitations'})
        self.assertEqual(set(packet['item']), set(self.first) | {'read'})
        self.assertEqual(set(packet['mark']), {'number', 'run_id', 'revision', 'marked'})
        self.assertEqual(packet['mark']['number'], data['number'])
        self.assertEqual(packet['mark']['run_id'], data['run_id'])
        return packet

    def unavailable(self, data, **kwargs):
        self.assertEqual(self.request(data, **kwargs), (409, {'error': reply_quote._UNAVAILABLE}))

    def test_actual_http_is_one_read_only_snapshot_and_preserves_body(self):
        text = '  **正文**  \r\n\r下一行\n<script>不执行</script>\n' + '长内容📎' * 200
        notes = ['说明一\n多行', ' 包含 <img> 和反斜线 \\ ']
        self.fx.seed(self.first, report={'content': text, 'limitations': notes, 'title': '隐藏报告名',
                                         'other': '隐藏工具返回', 'answer': '隐藏的次选正文'})
        self.app.rename_task(self.task, {'name': '我的任务', 'revision': 0})
        self.app.archive_task(self.task, {'archived': True, 'revision': 0})
        before = self.app.detail(self.task)
        page = inbox.page(self.app, {})
        entry, = page['items']
        self.assertNotIn(text, str(entry))
        connect = self.store.connect

        def readonly():
            db = connect()
            db.execute('PRAGMA query_only=ON')
            return db

        with patch.object(self.store, 'connect', side_effect=readonly) as opened, \
                patch.object(self.app, 'scoped', side_effect=AssertionError('registry bootstrap')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('task hydration')), \
                patch.object(self.store, 'transaction', side_effect=AssertionError('unexpected write')):
            packet = self.preview(self.first)
        self.assertEqual(opened.call_count, 1)
        self.assertEqual(packet, {'item': {**self.first, 'read': False}, 'title': '我的任务',
                                  'mark': {'run_id': self.task, 'number': 1, 'revision': 0, 'marked': False},
                                  'archived': True, 'received_at': entry['received_at'],
                                  'text': text.replace('\r\n', '\n').replace('\r', '\n'),
                                  'has_sources': False, 'limitations': notes})
        self.assertEqual(self.preview(self.first, workspace=False), packet)
        self.assertEqual(inbox.page(self.app, {}), page)
        self.assertEqual(self.app.detail(self.task), before)

    def test_read_state_can_advance_but_not_regress_or_change_checkpoint(self):
        self.unavailable(dict(self.first, revision=1))
        for revision, read in ((0, True), (1, False)):
            current = dict(self.first, revision=revision)
            status, result = self.request({'read': read, 'items': [current]}, path='/api/reply-inbox')
            self.assertEqual(status, 200)
            expected = dict(self.first, revision=revision + 1, read=read)
            self.assertEqual(result['items'], [expected])
            self.assertEqual(self.preview(self.first)['item'], expected)
            self.assertEqual(self.preview(current)['item'], expected)
            self.unavailable(dict(self.first, revision=revision + 2))
        original = self.preview(self.first)
        run = self.store.load(self.app.tenant, self.task)
        lease = self.store.acquire(self.app.tenant, self.task, 30)
        try:
            run['report']['content'] = '稍后保存的另一版'
            self.store.checkpoint(run, lease, 'test.updated')
        finally:
            self.store.release(run, lease)
        self.unavailable(self.first)
        latest = self.preview(dict(self.first, checkpoint_version=run['version']))
        self.assertEqual(latest['text'], '稍后保存的另一版')
        self.assertEqual(latest['received_at'], original['received_at'])
        self.assertEqual(latest['item']['revision'], 2)

    def test_strict_shape_token_origin_and_method(self):
        for token in (None, 'stale'):
            self.assertEqual(self.request(self.first, token=token)[0], 403)
        self.assertEqual(self.request(self.first, headers={'Origin': 'https://other.invalid'})[0], 403)
        self.assertEqual(self.request(self.first, headers={'Content-Type': 'text/plain'})[0], 415)
        self.assertEqual(self.request(None, method='GET')[0], 405)
        self.assertEqual(self.request(self.first, path=PATH + '?revision=0')[0], 400)
        invalid = [None, False, {}, [self.first], {'items': [self.first]}, dict(self.first, read=True),
                   dict(self.first, principal='other'), dict(self.first, text='private'),
                   b'{"revision":0,"revision":0}']
        for key in self.first:
            invalid.append({k: v for k, v in self.first.items() if k != key})
            values = [None, [], {}, 'private/path', False, 1.0, 2**53]
            if key not in ('task_id', 'run_id'):
                values += ['1', -1]
            if key == 'number':
                values.append(0)
            invalid.extend({**self.first, key: value} for value in values)
        for data in invalid:
            with self.subTest(data=data):
                status, error = self.request(data)
                self.assertEqual(status, 400, error)
                self.assertNotIn('private', str(error))
        self.assertEqual(self.preview(self.first)['item'], {**self.first, 'read': False})

    def test_scope_isolation_and_workspace_lifecycle(self):
        space = self.app.workspaces.save({'name': '独立空间', 'business': '隔离', 'scenario': '测试',
                                          'description': '', 'revision': 0})
        other = self.app.scoped(space['id'])
        run = other.create({'goal': '隔离草稿', 'runtime': 'mock', 'start': False,
                            'domain_pack_ref': 'general-assistant@1.0.0'})['run']['run_id']
        other_item = ref(self.fx.finish(run))
        self.assertEqual(self.preview(other_item, workspace=space['id'])['title'], '隔离草稿')
        self.unavailable(other_item)
        self.unavailable(self.first, workspace=space['id'])
        self.unavailable(self.first, workspace='missing')
        for other_app in (self.fx.application(tenant='other'), self.fx.application(principal='other')):
            with patch.object(self.server, 'application', other_app):
                self.assertEqual(self.request(self.first, token=self.app.token)[0], 403)
                self.unavailable(self.first)
                self.unavailable(dict(self.first, run_id='missing', task_id='missing'))
        deleted = self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        self.unavailable(other_item, workspace=space['id'])
        self.app.workspaces.lifecycle(space['id'], deleted['revision'], False)
        self.assertEqual(self.preview(other_item, workspace=space['id'])['item']['run_id'], run)

    def test_child_turn_must_match_its_root_binding_and_remain_available(self):
        second = ref(self.fx.follow_up(), self.task)
        self.fx.seed(second, report={'content': '仅显示第二条'})
        self.assertEqual(self.preview(second)['text'], '仅显示第二条')
        self.assertNotIn('仅显示第二条', self.preview(self.first)['text'])
        for wrong in (dict(second, number=1), dict(second, number=3), dict(second, task_id=second['run_id']),
                      dict(second, run_id=self.task), dict(self.first, task_id=self.fx.create('other')['run_id'])):
            self.unavailable(wrong)
        service = TaskConversations(self.app, self.store)
        with patch.object(service, 'dispatch', return_value=False):
            queued = service.append(self.task, {'request_id': 'pending', 'revision': 2, 'content': '等待中'})
        self.unavailable(dict(second, number=3, run_id=queued['submission']['run_id'], checkpoint_version=0))
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='CANCELLED' WHERE task_id=? AND number=2",
                       (self.task,))
        self.unavailable(second)

    def test_visible_sections_only_and_missing_or_malformed_body_and_notes(self):
        self.fx.seed(self.first, report={'sections': {'internal': '内部资料', 'risks': '风险',
                                                     'impact': '影响', 'summary': '摘要'}})
        packet = self.preview(self.first)
        self.assertEqual(packet['text'], '### 影响范围\n影响\n\n### 风险分析\n风险\n\n### 评估摘要\n摘要')
        self.assertEqual(packet['limitations'], [])
        self.fx.seed(self.first, report={'answer': '旧回答', 'question': '原始内部提问'})
        self.assertEqual(self.preview(self.first)['text'], '旧回答')
        for report in (None, {}, {'content': '  \n'}, {'sections': {'internal': '未公开'}}):
            self.fx.seed(self.first, report=report)
            self.unavailable(self.first)
        for notes in (None, {}, '["伪造列表"]', [''], ['说明', 1], [{'secret': '原始记录'}]):
            self.fx.seed(self.first, report={'content': '正文', 'limitations': notes})
            self.unavailable(self.first)
        for status in ('FAILED', 'RUNNING', 'NEEDS_REVIEW', 'CANCELLED'):
            self.fx.seed(self.first, status=status, report={'content': '未完成'})
            self.unavailable(self.first)
        self.fx.seed(self.first, status='RUNNING')
        self.store.request_cancellation(self.app.tenant, self.task)
        self.fx.seed(self.first, status='SUCCEEDED')
        self.unavailable(self.first)

    def test_business_report_and_old_delivery_without_inferred_time(self):
        item = ref(self.fx.finish(self.app.create({'runtime': 'mock', 'start': False})['run']['run_id']))
        state = self.store.load(self.app.tenant, item['run_id'])
        report = state['report']
        packet = self.preview(item)
        self.assertEqual(packet['text'], '\n\n'.join(
            f'### {reply_quote._SECTIONS[key]}\n{value}' for key, value in report['sections'].items()))
        self.assertTrue(packet['has_sources'])
        self.assertEqual(packet['limitations'], report['limitations'])
        for claim in report['claims']:
            self.assertNotIn(claim['evidence_ref'], str(packet))
        with self.store.transaction() as db:
            db.execute('DROP TABLE reply_inbox')
        inbox.schema(self.store)
        hashes = state['snapshot']['compiled_agent']['domain_pack']['implementation_hashes']
        hashes['adapters.py'] = reply_quote._V13_ADAPTER
        self.fx.seed(item, snapshot=state['snapshot'])
        old = self.preview(item)
        self.assertIsNone(old['received_at'])
        self.assertEqual(old['item'], dict(item, read=True))
        self.assertEqual(old['text'], packet['text'])
        self.fx.seed(item, report={**report, 'claims': []})
        self.unavailable(item)
        hashes['domains/change_verifier.py'] = 'not-the-original-verifier'
        self.fx.seed(item, snapshot=state['snapshot'], report=report)
        self.unavailable(item)

    def test_no_source_payload_or_evidence_and_recheck_citation_integrity(self):
        asset = fixture.publish_knowledge(self.app, 'orchidshipment 独立来源原文。')
        item = ref(self.fx.create('orchidshipment'))
        manifest, = self.store.contexts(self.app.tenant, item['run_id'])
        cite = {'asset_ref': asset['ref'], 'content_hash': asset['content_hash'],
                'quote': '独立来源原文', 'evidence_ref': manifest['id']}
        report = {'content': '正文不披露资料', 'citations': [cite], 'title': '内部报告名'}
        self.fx.seed(item, report=report)
        packet = self.preview(item)
        self.assertEqual(packet['text'], report['content'])
        self.assertTrue(packet['has_sources'])
        for secret in (*cite.values(), '内部报告名', '内部指令', '已审查的签收说明'):
            self.assertNotIn(secret, str(packet))
        for bad in (dict(cite, quote='不存在'), dict(cite, evidence_ref='missing'),
                    dict(cite, content_hash='stale')):
            self.fx.seed(item, report={**report, 'citations': [bad]})
            self.unavailable(item)
        self.fx.seed(item, report=report)
        with patch.object(reply_quote.time, 'time', return_value=asset['effective_until']):
            self.unavailable(item)
        with self.store.transaction() as db:
            db.execute('DELETE FROM context_manifests WHERE run_id=?', (item['run_id'],))
        self.unavailable(item)

    def test_concurrent_withdrawal_and_neighbor_edit_do_not_mix_snapshots(self):
        asset = fixture.publish_knowledge(self.app)
        root = ref(self.fx.create('orchidshipment'))
        fixture.publish_knowledge(self.app, 'anotherquery ' + 'x' * 11970)
        child = ref(self.fx.follow_up(root['task_id']), root['task_id'])
        manifest, = self.store.contexts(self.app.tenant, child['run_id'])
        self.assertNotIn(asset['ref'], [part['ref'] for part in manifest['selected']])
        before = self.preview(child)
        self.assertTrue(before['has_sources'])
        peer, resolve = self.fx.application(), reply_quote.resolve

        def concurrent_change(*args):
            verified = resolve(*args)
            inbox.update(peer, {'read': True, 'items': [child]})
            peer.rename_task(root['task_id'], {'name': '另一页更新', 'revision': 0})
            peer.library().transition(peer.library_access(), asset['ref'], 'WITHDRAWN')
            return verified

        with patch.object(reply_quote, 'resolve', side_effect=concurrent_change) as checked:
            self.assertEqual(self.preview(child), before)
            checked.assert_called_once()
        self.assertTrue(inbox.lookup(self.app, {'items': [child]})['items'][0]['read'])
        self.unavailable(child)
        self.unavailable(root)
        self.assertFalse(self.preview(self.first)['has_sources'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
