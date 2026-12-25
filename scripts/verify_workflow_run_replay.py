"""Audit the read-only formal run projection against isolated mock workspaces."""
from copy import copy
from tempfile import TemporaryDirectory
import json
import unittest
from unittest.mock import patch

from agent_framework.contracts import canonical, digest
from agent_framework.definitions import default_definition
from agent_framework.knowledge import KnowledgeUnavailable
from agent_framework.model_execution import MockExecution
from agent_framework.runtime import Runtime
from agent_framework.web import Application
from agent_framework.workflow_run_replay import list_formal, replay_formal


def lookup(key, query, *parents, **options):
    return dict(id=key, name=key, type='retrieval', depends_on=list(parents),
                retrieval=dict(query=query, top_k=3), **options)


class FormalReplayTests(unittest.TestCase):
    def setUp(self):
        self.directory = self.enterContext(TemporaryDirectory(prefix='formal-replay-'))
        self.app = Application(self.directory)
        self.addCleanup(lambda: self.app.close())
        self.flows = self.app.workflows()
        self.agent = self.app.save_agent(dict(
            name='复核', description='模拟', runtime='mock', model='', options={}, prompt='private agent prompt',
            skills=[], mcp_servers=[], revision=0,
            definition=default_definition(domain_ref='general-assistant@1.0.0')))

    def agent_node(self, key, *parents, **options):
        return dict(id=key, name=key, depends_on=list(parents),
                    agent_id=self.agent['id'], agent_revision=self.agent['revision'], **options)

    def publish(self, content):
        library, access = self.app.library(), self.app.library_access()
        asset = library.create(access, dict(kind='KNOWLEDGE', title='交付手册', content=dict(text=content)))
        library.transition(access, asset['ref'], 'REVIEW')
        return library.transition(access, asset['ref'], 'PUBLISHED')

    def start(self, nodes):
        saved = self.flows.save(dict(name='核对交付材料', nodes=nodes, revision=0, description=''))
        return self.flows.start(saved['id'], dict(revision=saved['revision']))

    def test_replay_uses_pinned_graph_reports_inputs_and_actual_order_after_restart(self):
        self.publish('saffron 质检通过')
        graph = [
            self.agent_node('agent', 'join', goal='总结 {{nodes.join.content}}'),
            lookup('source', 'saffron'),
            dict(id='gate', name='判断', type='if', depends_on=['source'],
                 condition=dict(source='source', field='content', operator='contains', value='不通过')),
            lookup('yes', 'saffron', 'gate', input_ports={'gate': 'true'}),
            lookup('no', '{{nodes.source.content}}', 'gate', input_ports={'gate': 'false'}),
            dict(id='join', name='汇合', type='merge', join='any', depends_on=['yes','no'])]
        started = self.start(graph)
        run = self.flows.execute(started['id'])
        self.assertEqual(run['status'], 'SUCCEEDED', run['last_error'])
        report = self.flows.accepted_child(run['nodes']['agent'])['report']
        self.flows.save(dict(name='新版本', description='', nodes=[graph[1]], revision=1), run['workflow_id'])
        self.app.close()
        self.app = Application(self.directory)
        saved = self.app.workflows().run(run['id'])
        with patch.object(MockExecution, 'execute', side_effect=AssertionError('replay dispatched an Agent')):
            detail = replay_formal(self.app, run['id'])
        rows = detail['nodes']
        self.assertEqual(detail['workflow_revision'], 1)
        self.assertEqual(detail['definition']['nodes'], graph)
        self.assertEqual(detail['order'], ['source','gate','yes','no','join','agent'])
        self.assertEqual(detail['skipped'], 1)
        self.assertEqual(detail['succeeded'], 5)
        self.assertFalse(detail['output_unavailable'])
        self.assertEqual(rows['agent']['output'], report)
        self.assertEqual(rows['agent']['resolved_goal'], run['nodes']['agent']['resolved_goal'])
        self.assertEqual(rows['no']['resolved_query'], rows['source']['output']['content'])
        self.assertEqual(rows['join']['inputs'], [dict(node_id='no', artifact=rows['no']['output'])])
        self.assertFalse(rows['gate']['output']['matched'])
        self.assertEqual(rows['yes']['status'], 'SKIPPED')
        self.assertIsNone(rows['yes']['duration_ms'])
        for node in ('source','gate','no','join','agent'):
            self.assertGreaterEqual(rows[node]['duration_ms'], 0)
        self.assertGreaterEqual(detail['duration_ms'], rows['agent']['duration_ms'])
        self.assertNotIn('private agent prompt', json.dumps(detail))
        self.assertEqual(self.app.workflows().run(run['id']), saved)

    def test_failure_before_dispatch_keeps_input_and_blocks_unvisited_descendants(self):
        started = self.start([lookup('search', 'missing'),
                              self.agent_node('check', 'search', goal='{{nodes.search.items[0].title}}'),
                              lookup('last', 'missing', 'check')])
        result = self.flows.execute(started['id'])
        self.assertEqual(result['status'], 'NEEDS_REVIEW')
        self.assertEqual(result['nodes']['check']['status'], 'FAILED')
        replay = replay_formal(self.app, started['id'])
        self.assertEqual(replay['failed_node_id'], 'check')
        self.assertEqual(replay['order'], ['search','check'])
        self.assertEqual(replay['nodes']['check']['status'], 'FAILED')
        self.assertEqual(replay['nodes']['check']['inputs'][0]['node_id'], 'search')
        self.assertGreaterEqual(replay['nodes']['check']['duration_ms'], 0)
        self.assertEqual(replay['nodes']['last']['status'], 'BLOCKED')
        self.assertIn('items[0]', replay['nodes']['check']['error'])

    def test_revoke_hides_agent_implicit_knowledge_and_descendants_without_erasing_independent_data(self):
        asset = self.publish('saffron confidential-fragment')
        graph = [
            self.agent_node('source', goal='saffron', retrieval=dict(query='saffron',top_k=3)),
            lookup('next', '{{nodes.source.content}}', 'source'), lookup('public', 'unrelated')]
        run = self.start(graph)
        def summarize(context):
            return dict(kind='result', summary='已总结', result=dict(
                title='检查', content=context['knowledge'][0]['content']['text'], citations=[], limitations=[]))
        with patch.object(MockExecution, 'execute', side_effect=summarize):
            result = self.flows.execute(run['id'])
        self.assertEqual(result['status'], 'SUCCEEDED', result['last_error'])
        self.assertIn('confidential-fragment', json.dumps(replay_formal(self.app, run['id'])))
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        replay = replay_formal(self.app, run['id'])
        self.assertTrue(replay['output_unavailable'])
        self.assertNotIn('confidential-fragment', json.dumps(replay))
        self.assertTrue(replay['nodes']['source']['output_unavailable'])
        self.assertEqual(replay['nodes']['next']['inputs'], [])
        self.assertEqual(replay['nodes']['public']['output']['count'], 0)
        self.assertNotIn('confidential-fragment', json.dumps(self.app.flow_detail(run['id'])))
        self.assertNotIn('confidential-fragment', json.dumps(self.app.flow_runs()))
        self.assertIn('confidential-fragment', self.flows.run(run['id'])['nodes']['next']['resolved_query'])

    def test_uncited_agent_knowledge_stays_protected_through_if_merge_and_resume(self):
        asset = self.publish('saffron private-fragment')
        graph = [self.agent_node('source', goal='saffron', retrieval=dict(query='saffron', top_k=3)),
                 dict(id='gate', name='判断', type='if', depends_on=['source'],
                      condition=dict(source='source', field='content', operator='eq', value='{{nodes.source.content}}')),
                 dict(id='join', name='汇合', type='merge', depends_on=['gate'], input_ports={'gate':'true'}, join='any'),
                 self.agent_node('target', 'join', goal='分析 {{nodes.join.content}}')]
        first, second = self.start(graph), self.start(graph)

        def answer(context):
            return dict(kind='result', summary='已检查', result=dict(
                title='检查', content=context['knowledge'][0]['content']['text'], citations=[], limitations=[]))

        with patch.object(MockExecution, 'execute', side_effect=answer):
            completed = self.flows.execute(first['id'])
            for _ in range(10):
                paused = self.flows.execute(second['id'], pause_after=1)
                if paused['nodes']['source']['status']=='SUCCEEDED':
                    break
        self.assertEqual(completed['status'], 'SUCCEEDED', completed['last_error'])
        self.assertEqual(paused['status'], 'PAUSED')
        self.assertEqual(paused['nodes']['source']['status'], 'SUCCEEDED')
        target = self.flows.accepted_child(completed['nodes']['target'])
        self.assertEqual(target['snapshot']['context_policy']['workflow_sources'],
                         [dict(ref=asset['ref'], content_hash=asset['content_hash'])])
        self.assertIn('private-fragment', target['task']['goal'])
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        with self.assertRaises(KnowledgeUnavailable):
            self.app.library().validate_required(target)
        self.app.close()
        self.app = Application(self.directory)
        with patch.object(Runtime, 'submit') as submit:
            stopped = self.app.workflows().execute(second['id'])
            submit.assert_not_called()
        self.assertEqual(stopped['status'], 'NEEDS_REVIEW')
        self.assertIsNone(stopped['nodes']['target']['run_id'])
        self.assertNotIn('private-fragment', json.dumps(self.app.flow_detail(first['id'])))
        self.assertNotIn('private-fragment', json.dumps(replay_formal(self.app, first['id'])))

    def test_late_worker_claim_cannot_reopen_an_already_finished_run(self):
        started = self.start([lookup('search','saffron')])
        identity = started['id']
        transaction = self.flows.store.transaction
        completed = []

        def competing_worker():
            # Finish in another executor just before this one obtains the
            # SQLite writer lock. A later search would see the newly added hit.
            if not completed:
                completed.append(self.app.workflows().execute(identity))
                self.publish('saffron')
            return transaction()

        with patch.object(self.flows.store, 'transaction', side_effect=competing_worker):
            result = self.flows.execute(identity)
        self.assertEqual(result['status'], 'SUCCEEDED')
        self.assertEqual(result['nodes']['search']['output']['count'], 0)
        self.assertEqual(result['revision'], completed[0]['revision'])
        self.assertEqual(sum(e['kind']=='node.retrieval' for e in self.flows.events(identity)), 1)

    def test_cancel_during_intent_gap_never_creates_or_links_a_missing_task(self):
        started = self.start([self.agent_node('check', goal='检查')])
        identity = started['id']
        with patch.object(Runtime, 'submit', side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.flows.execute(identity)
        intent = self.flows.run(identity)['nodes']['check']
        self.assertTrue(intent['run_id'])
        self.flows.cancel(identity)
        with patch.object(Runtime, 'submit') as submit:
            result = self.flows.execute(identity)
            submit.assert_not_called()
        self.assertEqual(result['status'], 'CANCELLED')
        self.assertIsNone(result['nodes']['check']['run_id'])
        self.assertEqual(replay_formal(self.app, identity)['nodes']['check']['status'], 'CANCELLED')
        self.assertNotIn('check', self.app.flow_detail(identity)['children'])

    def test_failed_submission_marks_the_node_failed_without_a_phantom_task(self):
        started = self.start([self.agent_node('check', goal='检查')])
        with patch.object(Runtime, 'submit', side_effect=ValueError('节点参数不完整')):
            result = self.flows.execute(started['id'])
        self.assertEqual(result['status'], 'NEEDS_REVIEW')
        self.assertEqual(result['nodes']['check']['status'], 'FAILED')
        self.assertIsNone(result['nodes']['check']['run_id'])
        self.assertEqual(replay_formal(self.app, started['id'])['nodes']['check']['error'], '节点参数不完整')

    def test_legacy_without_source_version_and_nullable_retrieval_remains_replayable(self):
        started = self.start([self.agent_node('check', goal='检查', retrieval=None)])
        with self.flows.store.transaction() as db:
            raw = db.execute('SELECT data FROM workflow_runs WHERE id=?', (started['id'],)).fetchone()[0]
            legacy = json.loads(raw)
            legacy['snapshot'].pop('workflow_sources_version')
            legacy['snapshot_hash'] = digest(legacy['snapshot'])
            db.execute('UPDATE workflow_runs SET data=? WHERE id=?', (canonical(legacy), started['id']))
        result = self.flows.execute(started['id'])
        self.assertEqual(result['status'], 'SUCCEEDED', result['last_error'])
        replay = replay_formal(self.app, started['id'])
        self.assertFalse(replay['output_unavailable'])
        self.assertEqual(replay['nodes']['check']['output'], self.flows.accepted_child(result['nodes']['check'])['report'])

    def test_pages_stay_scoped_and_never_load_a_later_start_on_the_next_page(self):
        first = self.start([lookup('search', 'secret query')])
        second = self.flows.start(first['workflow_id'], {'revision': 1})
        page = list_formal(self.app, first['workflow_id'], limit=1)
        self.assertNotIn('secret query', json.dumps(page))
        self.assertEqual(page['executions'][0]['request_id'], second['id'])
        unrelated = self.start([lookup('search', 'third')])
        cursor = page['next_cursor']
        more = list_formal(self.app, first['workflow_id'], limit=1, cursor=cursor)
        self.assertEqual([x['request_id'] for x in more['executions']], [first['id']])
        self.assertIsNone(more['next_cursor'])
        with self.assertRaises(ValueError):
            list_formal(self.app, unrelated['workflow_id'], cursor=cursor)
        other = copy(self.app)
        other.principal = 'someone-else'
        space = self.app.workspaces.save(dict(name='另外', business='核对', scenario='交付', description='', revision=0))
        for scoped in (other, self.app.scoped(space['id'])):
            self.assertEqual(list_formal(scoped)['executions'], [])
            with self.assertRaises(KeyError):
                replay_formal(scoped, first['id'])
            with self.assertRaises(ValueError):
                list_formal(scoped, cursor=cursor)

    def test_no_synthetic_timing_for_legacy_runs(self):
        run = self.start([lookup('search', 'saffron')])
        self.flows.execute(run['id'])
        with self.flows.store.transaction() as db:
            state = json.loads(db.execute('SELECT data FROM workflow_runs WHERE id=?', (run['id'],)).fetchone()[0])
            state.pop('finished_at')
            state['nodes']['search'].pop('duration_ms')
            db.execute('UPDATE workflow_runs SET data=? WHERE id=?', (canonical(state),run['id']))
        replay = replay_formal(self.app, run['id'])
        self.assertIsNone(replay['nodes']['search']['duration_ms'])
        self.assertIsNotNone(replay['finished_at'])
        self.assertEqual(list_formal(self.app)['executions'][0]['duration_ms'], replay['duration_ms'])
