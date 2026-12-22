"""Audit historical quotations using disposable local stores and mock tasks."""
from copy import deepcopy
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import citation_source, reply_inbox, reply_quote
from agent_framework.contracts import canonical, digest
from agent_framework.definitions import default_definition
from agent_framework.model_execution import MockExecution
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application


class CitationSourceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='agent-citation-source-')
        self.addCleanup(folder.cleanup)
        self.directory = folder.name
        self.app = self.application()
        self.store, self.tenant = self.app.control_store, self.app.tenant
        self.library, self.access = self.app.library(), self.app.library_access()
        self.phrase = '📦 签收\r\n核对字符 <原文> & 附件'
        self.text = 'orchidshipment\n' + self.phrase + '\r\n' + '甲乙' * 500 + self.phrase + '。'
        self.asset = self.publish(self.text)
        self.ref = self.asset['ref']

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def publish(self, text, **options):
        version = self.library.create(self.access, {
            'kind': 'KNOWLEDGE', 'title': '签收要求', 'source_uri': '本地手册 <第一章>', 'source_version': '2026-11',
            'content': {'text': text, 'limitations': ['仅供复核', '保留原文']}, **options})
        self.library.transition(self.access, version['ref'], 'REVIEW')
        return self.library.transition(self.access, version['ref'], 'PUBLISHED')

    def finish(self, run_id):
        state = self.app.runtime().run(run_id, self.tenant)
        self.assertEqual(state['status'], 'SUCCEEDED')
        return self.store.load(self.tenant, run_id)

    def answer(self, goal='orchidshipment'):
        run = self.app.create({'runtime': 'mock', 'start': False, 'goal': goal,
                               'domain_pack_ref': 'knowledge-answer@1.0.0'})['run']
        return self.finish(run['run_id'])

    def conversation(self):
        agent = self.app.save_agent({
            'name': '核对助理', 'description': '测试', 'runtime': 'mock', 'model': 'builtin',
            'prompt': '隐藏提示', 'options': {}, 'skills': [], 'mcp_servers': [], 'revision': 0,
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        root = self.app.start_task({'goal': 'orchidshipment', 'agent_id': agent['id'],
                                    'agent_revision': agent['revision'], 'request_id': 'first'},
                                   start=False)['run']['run_id']
        first = self.finish(root)
        with patch.object(self.app, 'schedule'):
            receipt = TaskConversations(self.app, self.store).append(root, {
                'request_id': 'follow', 'revision': 1, 'content': 'orchidshipment 核对'})

        # Exercise the normal execution verifier with a deterministic model
        # response, including an exact repeated quote in a later turn.
        def deliver(planner, context):
            citation = dict(asset_ref=self.ref, quote=self.phrase, content_hash=self.asset['content_hash'],
                            evidence_ref=context['context_manifest']['id'])
            return dict(kind='result', summary='完成', result={
                'title': '签收', 'content': '本轮完整回复', 'citations': [citation], 'limitations': []})

        with patch.object(MockExecution, 'execute', deliver):
            second = self.finish(receipt['submission']['run_id'])
        return first, second

    def query(self, run, index=1, app=None, version=None):
        return citation_source.source(app or self.app, run['run_id'], {
            'index': [str(index)], 'checkpoint_version': [str(run['version'] if version is None else version)]})

    def save_run(self, state):
        with self.store.transaction() as db:
            db.execute('UPDATE runs SET state=? WHERE tenant_id=? AND id=?',
                       (canonical(state), self.tenant, state['run_id']))

    def missing(self, run, **options):
        with self.assertRaises(KeyError) as caught:
            self.query(run, **options)
        self.assertEqual(caught.exception.args, (citation_source._MISSING,))

    def changed(self, run, **options):
        with self.assertRaises(ConfigConflict) as caught:
            self.query(run, **options)
        self.assertEqual(str(caught.exception), citation_source._CHANGED)

    def test_exact_tool_quote_and_minimal_read_only_response(self):
        run = self.answer()
        citation, = run['report']['citations']
        self.assertEqual(citation['quote'], self.text[:600])
        inbox = reply_inbox.page(self.app, {})
        before = self.app.detail(run['run_id'])
        with patch.object(self.app, 'detail', side_effect=AssertionError('hydrated detail')), \
                patch.object(self.store, 'transaction', side_effect=AssertionError('wrote to store')), \
                patch('agent_framework.knowledge.schema', side_effect=AssertionError('schema bootstrap')):
            result = self.query(run)
        self.assertEqual(result, dict(run_id=run['run_id'], checkpoint_version=run['version'],
                                      index=1, total=1, availability='active', text=self.text, **citation,
                                      limitations=self.asset['content']['limitations'],
                                      **{k: self.asset[k] for k in ('title', 'source_uri', 'source_version',
                                                                   'effective_at', 'effective_until',
                                                                   'status', 'visibility')}))
        self.assertEqual(reply_inbox.page(self.app, {}), inbox)
        self.assertEqual(self.app.detail(run['run_id']), before)

    def test_multiple_sources_use_report_order_and_only_send_the_selected_body(self):
        other = self.publish('orchidshipment 另一份独立签收记录')
        run = self.answer()
        assets = {self.ref: self.text, other['ref']: other['content']['text']}
        self.assertEqual(len(run['report']['citations']), 2)
        for i, cite in enumerate(run['report']['citations'], 1):
            packet = self.query(run, i)
            self.assertEqual((packet['index'], packet['total']), (i, 2))
            self.assertEqual(packet['asset_ref'], cite['asset_ref'])
            self.assertEqual(packet['text'], assets[cite['asset_ref']])
            self.assertEqual(packet['quote'], cite['quote'])
            self.assertNotIn(run['report']['citations'][2-i]['asset_ref'], canonical(packet))
        self.missing(run, index=3)

    def test_follow_up_uses_its_own_manifest_and_keeps_exact_repeated_text(self):
        first, second = self.conversation()
        self.missing(first)
        packet = self.query(second)
        self.assertEqual(packet['run_id'], second['run_id'])
        self.assertEqual(packet['quote'], self.phrase)
        self.assertEqual(packet['text'].count(packet['quote']), 2)
        self.assertNotIn('本轮完整回复', canonical(packet))
        self.assertNotIn('隐藏提示', canonical(packet))
        wrong = deepcopy(second)
        wrong['report']['citations'][0]['evidence_ref'] = self.store.contexts(self.tenant, first['run_id'])[0]['id']
        self.save_run(wrong)
        self.changed(second)
        self.save_run(second)
        with self.store.transaction() as db:
            db.execute("DELETE FROM events WHERE run_id=? AND kind='context.compiled'", (second['run_id'],))
        self.changed(second)

    def test_withdrawn_history_is_readable_but_does_not_reenable_model_reuse(self):
        run = self.answer()
        before = self.query(run)
        self.library.transition(self.access, self.ref, 'WITHDRAWN')
        revised = self.publish('orchidshipment 修订', id=self.asset['id'], supersedes=self.ref)
        self.assertEqual(self.query(run), {**before, 'availability': 'withdrawn', 'status': 'WITHDRAWN'})
        self.assertEqual(self.query(self.answer())['asset_ref'], revised['ref'])
        with self.assertRaises(ConfigConflict):
            reply_quote.prepare(self.app, run['run_id'], dict(number=1, run_id=run['run_id'],
                                                              checkpoint_version=run['version']))

    def test_legacy_follow_up_keeps_auditable_quotation_but_no_model_reuse(self):
        first, second = self.conversation()
        run_id = second['run_id']
        before = self.query(second)
        record, = self.store.contexts(self.tenant, run_id)
        legacy = {k: record[k] for k in reply_quote._V13_MANIFEST if k != 'hash'}

        def replace_manifest(data):
            hashed = digest(data)
            with self.store.transaction() as db:
                db.execute('UPDATE context_manifests SET data=? WHERE run_id=?',
                           (canonical(dict(data, hash=hashed)), run_id))
                db.execute("""UPDATE events SET data=json_set(data,'$.hash',?) WHERE run_id=?
                              AND kind='context.compiled'""", (hashed, run_id))

        replace_manifest(legacy)
        self.assertEqual(self.query(second), before)
        with self.assertRaises(ConfigConflict):
            reply_quote.prepare(self.app, first['run_id'], dict(number=2, run_id=run_id,
                                                                checkpoint_version=second['version']))
        replace_manifest(dict(legacy, conversation_history_hash='wrong'))
        self.changed(second)
        replace_manifest(dict(legacy, conversation_source_version=2))
        self.changed(second)

    def test_effective_window_and_exclusive_end(self):
        run = self.answer()
        start, end = self.asset['effective_at'], self.asset['effective_until']
        for now, status in [(start-1, 'future'), (start, 'active'), (end-1, 'active'), (end, 'expired')]:
            with self.subTest(now=now), patch.object(citation_source, 'time', SimpleNamespace(time=lambda: now)):
                packet = self.query(run)
                self.assertEqual((packet['availability'], packet['status']), (status, 'PUBLISHED'))

    def test_missing_scope_enforced_even_when_storage_is_shared(self):
        run = self.answer()
        other = self.app.workspaces.save({'name': '外仓', 'business': '测试', 'scenario': '到货',
                                          'description': '', 'revision': 0})
        for caller in (self.application(principal='reader'), self.application(tenant='different'),
                       self.app.scoped(other['id'])):
            self.missing(run, app=caller)
            self.missing(run, app=caller, version=0)
        self.missing({'run_id': 'missing', 'version': 0})
        space = self.app.workspace
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        with self.assertRaisesRegex(KeyError, 'workspace unavailable'):
            self.query(run)

    def test_visibility_rechecked_independently_of_the_run(self):
        asset = self.publish('privateorchid 本人收藏', visibility='PRIVATE')
        run = self.answer('privateorchid')
        self.assertEqual(self.query(run)['visibility'], 'PRIVATE')
        with self.store.transaction() as db:
            db.execute("UPDATE asset_versions SET owner='other' WHERE id=?", (asset['id'],))
        self.missing(run)

    def test_mismatched_root_and_cancelled_turn_cannot_read(self):
        first, second = self.conversation()
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET principal='other' WHERE id=?", (first['run_id'],))
        self.missing(second)
        with self.store.transaction() as db:
            db.execute('UPDATE task_conversations SET principal=? WHERE id=?', (self.app.principal, first['run_id']))
            db.execute("UPDATE task_conversation_turns SET state='CANCELLED' WHERE run_id=?", (second['run_id'],))
        self.missing(second)

    def test_stale_checkpoint_bad_status_and_cancellation(self):
        run = self.answer()
        self.changed(run, version=run['version']-1)
        for status in ('FAILED', 'WAITING_INPUT', 'NEEDS_REVIEW', 'RUNNING'):
            self.save_run({**run, 'status': status})
            self.missing(run)
        self.store.request_cancellation(self.tenant, run['run_id'])
        self.save_run(run)
        self.missing(run)

    def test_forged_quote_hash_and_binding_never_return_text(self):
        run = self.answer()
        for field in ('quote', 'content_hash', 'evidence_ref'):
            with self.subTest(field=field):
                forged = deepcopy(run)
                forged['report']['citations'][0][field] = '不属于当前来源的内容'
                self.save_run(forged)
                self.changed(run)
        self.save_run(run)
        with self.store.transaction() as db:
            db.execute("UPDATE asset_versions SET hash='bad' WHERE id=?", (self.asset['id'],))
        self.changed(run)

    def test_damaged_or_missing_tool_evidence(self):
        run = self.answer()
        ref = run['report']['citations'][0]['evidence_ref']
        original = self.store.evidence(run)[ref]
        forged = deepcopy(original)
        forged['data']['project_id'] = 'other'
        forged['content_hash'] = digest(forged['data'])
        for evidence in (forged, {**original, 'run_id': 'other-run'}, {**original, 'content_hash': 'bad'}):
            with self.store.transaction() as db:
                db.execute('UPDATE evidence SET data=? WHERE run_id=? AND id=?',
                           (canonical(evidence), run['run_id'], ref))
            self.changed(run)
        with self.store.transaction() as db:
            db.execute('DELETE FROM evidence WHERE run_id=? AND id=?', (run['run_id'], ref))
        self.changed(run)

    def test_concurrent_withdrawal_cannot_split_source_and_evidence(self):
        run = self.answer()
        read = self.store.load

        def withdraw(tenant, identity, *, db):
            state = read(tenant, identity, db=db)
            self.library.transition(self.access, self.ref, 'WITHDRAWN')
            return state

        with patch.object(self.store, 'load', withdraw):
            self.assertEqual(self.query(run)['availability'], 'active')
        self.assertEqual(self.query(run)['availability'], 'withdrawn')

    def test_query_requires_canonical_parameters_and_disallows_asset_overrides(self):
        run = self.answer()
        params = {'index': ['1'], 'checkpoint_version': [str(run['version'])],
                  'workspace_id': [self.app.workspace['id']]}
        self.assertEqual(citation_source.source(self.app, run['run_id'], params), self.query(run))
        bad = [None, [], {}, {'index': ['1']}, {'checkpoint_version': ['1']},
               {**params, 'asset_ref': [self.ref]}, {**params, 'principal': ['other']},
               {**params, 'workspace_id': ['other']}, {**params, 'index': ['0']}]
        for key in ('index', 'checkpoint_version'):
            for value in (True, '1', [1], [], ['1', '1'], [''], ['1.0'], ['+1'], ['01'], ['-1'], [str(2**53)]):
                bad.append({**params, key: value})
        for query in bad:
            with self.subTest(params=query), self.assertRaises(ValueError) as caught:
                citation_source.source(self.app, run['run_id'], query)
            self.assertNotIsInstance(caught.exception, ConfigConflict)
        with self.assertRaises(ValueError) as caught:
            citation_source.source(self.app, 'invalid/secret', params)
        self.assertNotIn('secret', str(caught.exception))


if __name__ == '__main__':
    unittest.main()
