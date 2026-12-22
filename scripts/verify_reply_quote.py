"""Exercise quote authorization and provenance using local, disposable mock tasks."""
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import reply_inbox, reply_quote
from agent_framework.contracts import canonical, digest
from agent_framework.definitions import default_definition
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application


def publish_knowledge(app, text='orchidshipment 已签收。'):
    library, access = app.library(), app.library_access()
    asset = library.create(access, {'kind': 'KNOWLEDGE', 'title': '已审查的签收说明', 'content': {'text': text}})
    library.transition(access, asset['ref'], 'REVIEW')
    return library.transition(access, asset['ref'], 'PUBLISHED')


class ReplyQuoteTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='agent-reply-quote-')
        self.addCleanup(folder.cleanup)
        self.directory = folder.name
        self.app = self.application()
        self.store = self.app.control_store
        self.agent = self.app.save_agent({
            'name': '引用测试', 'description': '临时', 'runtime': 'mock',
            'model': 'builtin', 'options': {}, 'prompt': '内部指令', 'skills': [],
            'mcp_servers': [], 'revision': 0,
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        self.first = self.create('first')
        self.task = self.first['run_id']

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def create(self, goal):
        run = self.app.start_task({
            'goal': goal, 'agent_id': self.agent['id'],
            'agent_revision': self.agent['revision'], 'request_id': goal,
        }, start=False)['run']['run_id']
        return self.finish(run)

    def finish(self, run, number=1):
        state = self.app.runtime().run(run, self.app.tenant)
        self.assertEqual(state['status'], 'SUCCEEDED')
        return {'run_id': run, 'number': number, 'checkpoint_version': state['version']}

    def follow_up(self, task=None, content='anotherquery', number=2):
        service = TaskConversations(self.app, self.store)
        with patch.object(self.app, 'schedule'):
            result = service.append(task or self.task, {'request_id': f'follow-{number}',
                                                       'revision': number - 1, 'content': content})
        return self.finish(result['submission']['run_id'], number)

    def seed(self, item, **changes):
        with self.store.transaction() as db:
            state = self.store.load(self.app.tenant, item['run_id'], db=db)
            state.update(changes)
            db.execute('UPDATE runs SET state=?,version=? WHERE tenant_id=? AND id=?',
                       (canonical(state), state['version'], self.app.tenant, item['run_id']))

    def resolve(self, item, task=None):
        # The model context has a lightweight view of the original request.
        app = SimpleNamespace(control_store=self.store, workspace=self.app.workspace,
                              principal=self.app.principal, tenant=self.app.tenant)
        with self.store.read_snapshot() as db:
            return reply_quote.resolve(app, task or item['run_id'], item, db)

    def unavailable(self, task, item, app=None):
        with self.assertRaises(ConfigConflict) as conflict:
            reply_quote.prepare(app or self.app, task, item)
        self.assertEqual(str(conflict.exception), reply_quote._UNAVAILABLE)

    def test_body_only_and_no_side_effects(self):
        text = '  **标题**\r\n  原文\t正文 <script>\r\n\r保留尾部空行  \n'
        self.seed(self.first, report={'content': text, 'title': '内部标题', 'other': '内部数据'})
        before = self.app.detail(self.task)
        inbox = reply_inbox.page(self.app, {})
        with patch.object(self.store, 'transaction', side_effect=AssertionError('write')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('hydrated detail')), \
                patch('agent_framework.knowledge.schema', side_effect=AssertionError('schema bootstrap')):
            packet = reply_quote.prepare(self.app, self.task, self.first)
        self.assertEqual(packet, {**self.first, 'task_id': self.task, 'has_sources': False,
                                  'text': text.replace('\r\n', '\n').replace('\r', '\n')})
        self.assertEqual(before, self.app.detail(self.task))
        self.assertEqual(inbox, reply_inbox.page(self.app, {}))

    def test_uncited_knowledge_and_its_descendants(self):
        asset = publish_knowledge(self.app)
        root = self.create('orchidshipment')
        # Fill the next turn's retrieval budget. The first source remains a
        # dependency of its conversation history without being selected again.
        other = publish_knowledge(self.app, 'anotherquery ' + 'x' * 11970)
        second = self.follow_up(root['run_id'])
        third = self.follow_up(root['run_id'], 'finalquestion', 3)
        for item in (root, second, third):
            packet, sources = self.resolve(item, root['run_id'])
            self.assertTrue(packet['has_sources'])
            expected = [asset] if item == root else [asset, other]
            self.assertCountEqual(sources, [{'asset_ref': s['ref'], 'content_hash': s['content_hash']}
                                            for s in expected])
            self.assertEqual(set(packet), set(item) | {'task_id', 'text', 'has_sources'})
        manifest, = self.store.contexts(self.app.tenant, second['run_id'])
        self.assertTrue(manifest['conversation_sources'])
        self.assertNotIn(asset['ref'], [row['ref'] for row in manifest['selected']])
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        for item in (root, second, third):
            self.unavailable(root['run_id'], item)
        self.assertFalse(self.resolve(self.first)[0]['has_sources'])

    def test_business_report_uses_visible_sections_only(self):
        item = self.finish(self.app.create({'runtime': 'mock', 'start': False})['run']['run_id'])
        packet, sources = self.resolve(item)
        self.assertTrue(sources)
        report = self.store.load(self.app.tenant, item['run_id'])['report']
        expected = '\n\n'.join(f'### {reply_quote._SECTIONS[key]}\n{value}'
                               for key, value in report['sections'].items())
        self.assertEqual(packet['text'], expected)
        self.seed(item, report={**report, 'claims': []})
        self.unavailable(item['run_id'], item)

    def test_legacy_history_requires_the_exact_empty_first_turn(self):
        context = self.store.load(self.app.tenant, self.task)['task']['conversation_context']
        record, = self.store.contexts(self.app.tenant, self.task)
        legacy = {field: record[field] for field in reply_quote._V13_MANIFEST}
        valid = reply_quote._history_verified
        self.assertTrue(valid(legacy, context, self.task))
        for change in ({'turn': 2}, {'messages': [{}]}, {'omitted_messages': 1}, {'task_id': 'other'}):
            self.assertFalse(valid(legacy, {**context, **change}, self.task))
        self.assertFalse(valid({**legacy, 'conversation_redactions': [1]}, context, self.task))
        self.assertFalse(valid({k: v for k, v in record.items() if k != 'conversation_sources'}, context, self.task))

    def test_legacy_worker_launcher_exception_keeps_business_verifier_and_execution_frozen(self):
        item = self.finish(self.app.create({'runtime': 'mock', 'start': False})['run']['run_id'])
        snapshot = self.store.load(self.app.tenant, item['run_id'])['snapshot']
        hashes = snapshot['compiled_agent']['domain_pack']['implementation_hashes']
        hashes['adapters.py'] = reply_quote._V13_ADAPTER
        with self.assertRaises(ValueError):
            reply_quote.domain_for(snapshot)
        self.seed(item, snapshot=snapshot)
        self.assertTrue(self.resolve(item)[1])
        hashes['domains/change_verifier.py'] = 'different'
        self.seed(item, snapshot=snapshot)
        self.unavailable(item['run_id'], item)

    def test_extract_only_knowledge_answer(self):
        asset = publish_knowledge(self.app)
        item = self.finish(self.app.create({'runtime': 'mock', 'start': False,
                                           'domain_pack_ref': 'knowledge-answer@1.0.0',
                                           'goal': 'orchidshipment'})['run']['run_id'])
        packet, sources = self.resolve(item)
        self.assertEqual(packet['text'], asset['content']['text'])
        self.assertTrue(packet['has_sources'])
        self.assertIn(asset['ref'], [row['asset_ref'] for row in sources])
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        self.unavailable(item['run_id'], item)

    def test_strict_parameters(self):
        bad = [None, '', [], {**self.first, 'text': 'ignored'}, {**self.first, 'task_id': self.task}]
        for key in self.first:
            bad.append({k: v for k, v in self.first.items() if k != key})
        for key, examples in (('run_id', (' ', '../../secret', 1, False)),
                              ('number', (0, 1.0, True, '1', 2**53)),
                              ('checkpoint_version', (-1, 0.0, False, '1', 2**53))):
            bad.extend({**self.first, key: value} for value in examples)
        for data in bad:
            with self.subTest(data=data), self.assertRaises(ValueError) as caught:
                reply_quote.prepare(self.app, self.task, data)
            self.assertNotIsInstance(caught.exception, ConfigConflict)
            self.assertNotIn('secret', str(caught.exception))
        with self.assertRaises(ValueError):
            reply_quote.prepare(self.app, 'invalid id', self.first)

    def test_wrong_task_version_and_queue_never_return_text(self):
        second = self.follow_up()
        unrelated = self.create('unrelated')
        for task, item in ((self.task, unrelated), (second['run_id'], second),
                           (self.task, {**second, 'number': 1}),
                           (self.task, {**self.first, 'checkpoint_version': 0}),
                           ('missing', self.first)):
            self.unavailable(task, item)
        service = TaskConversations(self.app, self.store)
        with patch.object(service, 'dispatch', return_value=False):
            queued = service.append(self.task, {'request_id': 'queued', 'revision': 2, 'content': 'not ready'})
        self.unavailable(self.task, {'run_id': queued['submission']['run_id'], 'number': 3, 'checkpoint_version': 0})
        self.assertTrue(self.resolve(second, self.task)[0]['text'])
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='CANCELLED' WHERE task_id=? AND number=2",
                       (self.task,))
        self.unavailable(self.task, second)

    def test_scope_deletion_and_inaccessible_are_indistinguishable(self):
        workspace = self.app.workspaces.save({'name': '其他空间', 'business': '隔离', 'scenario': '测试',
                                              'description': '', 'revision': 0})
        for app in (self.application(principal='someone'), self.application(tenant='different'),
                    self.app.scoped(workspace['id'])):
            self.unavailable(self.task, self.first, app)
            self.unavailable('missing', {**self.first, 'run_id': 'missing'}, app)
        self.assertTrue(self.resolve(self.first)[0]['text'])
        space = self.app.workspace
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        self.unavailable(self.task, self.first)

    def test_cancelled_failed_and_empty_replies(self):
        for status in ('RUNNING', 'FAILED', 'NEEDS_REVIEW', 'EXPIRED', 'CANCELLED'):
            self.seed(self.first, status=status)
            self.unavailable(self.task, self.first)
        for report in (None, {'content': ' \t\n'}, {'sections': {'internal': 'hidden'}}):
            self.seed(self.first, status='SUCCEEDED', report=report)
            self.unavailable(self.task, self.first)
        self.seed(self.first, status='RUNNING', report={'content': 'too late'})
        self.store.request_cancellation(self.app.tenant, self.task)
        self.seed(self.first, status='SUCCEEDED')
        self.unavailable(self.task, self.first)

    def test_recheck_checkpoint_after_preview(self):
        item = self.first
        before = reply_quote.prepare(self.app, self.task, item)
        run = self.store.load(self.app.tenant, self.task)
        lease = self.store.acquire(self.app.tenant, self.task, 30)
        try:
            run['report']['content'] = 'a later version'
            self.store.checkpoint(run, lease, 'test.updated')
        finally:
            self.store.release(run, lease)
        self.unavailable(self.task, item)
        latest = reply_quote.prepare(self.app, self.task, {**item, 'checkpoint_version': run['version']})
        self.assertEqual(latest['text'], 'a later version')
        self.assertNotEqual(before['text'], latest['text'])

    def test_one_snapshot_during_concurrent_source_withdrawal(self):
        asset = publish_knowledge(self.app)
        item = self.create('orchidshipment')
        peer = self.application()
        with self.store.read_snapshot() as db:
            before = reply_quote.resolve(self.app, item['run_id'], item, db)
            peer.library().transition(peer.library_access(), asset['ref'], 'WITHDRAWN')
            with patch.object(self.store, 'connect', side_effect=AssertionError('second connection')):
                self.assertEqual(reply_quote.resolve(self.app, item['run_id'], item, db), before)
        self.unavailable(item['run_id'], item)

    def test_recheck_current_source_scope_time_and_integrity(self):
        asset = publish_knowledge(self.app)
        item = self.create('orchidshipment')
        self.assertTrue(self.resolve(item)[0]['has_sources'])
        with patch('agent_framework.reply_quote.time.time', return_value=asset['effective_until']):
            self.unavailable(item['run_id'], item)
        with self.store.transaction() as db:
            db.execute("UPDATE asset_versions SET visibility='PRIVATE', owner='other' WHERE id=?", (asset['id'],))
        self.unavailable(item['run_id'], item)
        with self.store.transaction() as db:
            db.execute("UPDATE asset_versions SET visibility='PROJECT', data='{}' WHERE id=?", (asset['id'],))
        self.unavailable(item['run_id'], item)

    def test_missing_and_corrupt_context_do_not_make_text_shareable(self):
        asset = publish_knowledge(self.app)
        item = self.create('orchidshipment')
        run = item['run_id']
        original, = self.store.contexts(self.app.tenant, run)
        self.assertEqual(original['selected'][0]['ref'], asset['ref'])
        for record in (dict(original, selected=[]), dict(original, scope={}), dict(original, id='other')):
            with self.store.transaction() as db:
                db.execute('UPDATE context_manifests SET data=? WHERE run_id=?', (canonical(record), run))
            self.unavailable(run, item)
        with self.store.transaction() as db:
            db.execute('DELETE FROM context_manifests WHERE run_id=?', (run,))
        self.unavailable(run, item)
        with self.store.transaction() as db:
            db.execute("DELETE FROM events WHERE kind='context.compiled' AND run_id=?", (run,))
        self.unavailable(run, item)

    def test_citation_requires_matching_content_and_evidence_in_this_run(self):
        asset = publish_knowledge(self.app)
        item = self.create('orchidshipment')
        run = item['run_id']
        manifest, = self.store.contexts(self.app.tenant, run)
        cite = {'asset_ref': asset['ref'], 'content_hash': asset['content_hash'],
                'quote': '已签收', 'evidence_ref': manifest['id']}
        report = {'title': '已签收', 'content': '可引用的正文', 'limitations': [], 'citations': [cite]}
        self.seed(item, report=report)
        packet, sources = self.resolve(item)
        self.assertEqual(packet['text'], report['content'])
        self.assertEqual(sources, [{'asset_ref': asset['ref'], 'content_hash': asset['content_hash']}])
        for citations in (None, [None], [dict(cite, content_hash='stale')], [dict(cite, quote='')],
                          [dict(cite, quote='unverified quote')], [dict(cite, evidence_ref='missing')],
                          [{'asset_ref': asset['ref'], 'content_hash': asset['content_hash']}]):
            self.seed(item, report={**report, 'citations': citations})
            self.unavailable(run, item)

    def test_missing_verified_read_evidence_rejects_quote(self):
        publish_knowledge(self.app)
        item = self.finish(self.app.create({'runtime': 'mock', 'start': False,
                                           'domain_pack_ref': 'knowledge-answer@1.0.0',
                                           'goal': 'orchidshipment'})['run']['run_id'])
        self.assertTrue(self.resolve(item)[0]['has_sources'])
        run = item['run_id']
        citation = self.store.load(self.app.tenant, run)['report']['citations'][0]
        with self.store.transaction() as db:
            changed = db.execute('DELETE FROM evidence WHERE run_id=? AND id=?', (run, citation['evidence_ref']))
            self.assertEqual(changed.rowcount, 1)
        self.unavailable(run, item)

    def test_uncited_native_read_cannot_be_lost_after_verification(self):
        asset = publish_knowledge(self.app)
        key = (self.app.tenant, self.task)
        data = {'tenant_id': self.app.tenant, 'project_id': self.app.workspace['project_id'],
                'documents': [{'ref': asset['ref'], 'content_hash': asset['content_hash']}]}
        evidence = {'id': 'source-item', 'source': 'knowledge.read@1.0.0', 'data': data,
                    'tenant_id': self.app.tenant, 'run_id': self.task, 'content_hash': digest(data)}
        call = {'id': 'native-item', 'ref': evidence['source'], 'status': 'VERIFIED',
                'evidence_ref': evidence['id']}
        with self.store.transaction() as db:
            db.execute('INSERT INTO evidence VALUES (?,?,?,?)', (*key, evidence['id'], canonical(evidence)))
            db.execute('INSERT INTO native_reads VALUES (?,?,?,?)', (*key, call['id'], canonical(call)))
            self.store.event(db, *key, 'native.read_verified', call)
        packet, sources = self.resolve(self.first)
        self.assertTrue(packet['has_sources'])
        self.assertEqual(sources, [{'asset_ref': asset['ref'], 'content_hash': asset['content_hash']}])
        with self.store.transaction() as db:
            db.execute('DELETE FROM native_reads WHERE tenant_id=? AND run_id=?', key)
        self.unavailable(self.task, self.first)


if __name__ == '__main__':
    unittest.main()
