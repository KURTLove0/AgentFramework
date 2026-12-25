"""Run offline workflow routing checks against isolated, persistent mock workspaces."""
from dataclasses import replace
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from agent_framework import context_builder
from agent_framework.contracts import canonical, digest
from agent_framework.definitions import default_definition
from agent_framework.knowledge import KnowledgeUnavailable
from agent_framework.structured import validate
from agent_framework.web import Application
from agent_framework.workflow_chat import RESPONSE, WorkflowChat, normalize_nodes
from agent_framework.workflow_rules import expand_value, matches, validate_graph
from agent_framework.workflow_run_replay import replay_formal


def condition(source, keyword='待复核'):
    return {'source': source, 'field': 'content', 'operator': 'contains', 'value': keyword}


def branch(name='gate', source='source', keyword='待复核', **options):
    return {'id': name, 'name': name, 'type': 'if', 'depends_on': [source],
            'condition': condition(source, keyword), **options}


def retrieve(name, query, *parents, top_k=3, **options):
    return {'id': name, 'name': name, 'type': 'retrieval', 'depends_on': list(parents),
            'retrieval': {'query': query, 'top_k': top_k}, **options}


def merge(name, *parents, join='any', **options):
    return {'id': name, 'name': name, 'type': 'merge', 'depends_on': list(parents),
            'join': join, **options}


class WorkflowRoutingTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory(prefix='workflow-routing-')))
        self.open_workspace()
        self.addCleanup(lambda: self.app.close())
        self.agent = self.app.save_agent({
            'name': '模拟复核员', 'description': '核对交付清单', 'runtime': 'mock', 'model': '',
            'options': {}, 'prompt': '列出交付结果', 'skills': [], 'mcp_servers': [], 'revision': 0,
            'definition': default_definition(domain_ref='general-assistant@1.0.0')})

    def open_workspace(self):
        self.app = Application(self.directory)
        self.flows = self.app.workflows()

    def node(self, name, *parents, **options):
        return {'id': name, 'name': name, 'goal': '列出待复核的批次', 'depends_on': list(parents),
                'agent_id': self.agent['id'], 'agent_revision': self.agent['revision'], **options}

    def start(self, nodes):
        saved = self.flows.save({'name': '模拟交付', 'description': '', 'revision': 0, 'nodes': nodes})
        self.assertEqual(self.flows.get(saved['id'])['nodes'], nodes)
        return self.flows.start(saved['id'], {'revision': saved['revision']})['id']

    def complete(self, run_id):
        run = self.flows.execute(run_id)
        self.assertEqual(run['status'], 'SUCCEEDED', run['last_error'])
        return run['nodes']

    def pause_at_child(self, run_id, name):
        for _ in range(24):
            paused = self.flows.execute(run_id, pause_after=1)
            self.assertEqual(paused['status'], 'PAUSED', paused['last_error'])
            if paused['nodes'][name]['run_id']:
                return paused['nodes']
        self.fail(f'Child task {name} did not start')

    def inputs(self, node):
        return self.flows.accepted_child(node)['task']['workflow_inputs']

    def publish(self, text, access=None, **options):
        library, access = self.app.library(), access or self.app.library_access()
        asset = library.create(access, {'kind': 'KNOWLEDGE', 'title': '复核手册',
                                        'content': {'text': text}, **options})
        library.transition(access, asset['ref'], 'REVIEW')
        return library.transition(access, asset['ref'], 'PUBLISHED')

    def test_builtin_only_flow_filters_sources_and_routes_empty_search(self):
        access = self.app.library_access()
        asset = self.publish('blueotter 公开条款')
        self.publish('blueotter 他人私有条款', replace(access, principal='another'), visibility='PRIVATE')
        self.publish('blueotter 其他项目', replace(access, project='another-project'))
        self.publish('blueotter 已过期', effective_at=0, effective_until=1)
        self.publish('blueotter 记忆', kind='MEMORY')
        self.app.library().create(access, {'title': '草稿', 'content': {'text': 'blueotter 未发布'}})
        run_id = self.start([
            retrieve('search', 'unknownquery'),
            branch(source='search', condition={'source': 'search', 'field': 'citations_count',
                                               'operator': 'gte', 'value': 1}),
            retrieve('normal', 'blueotter', 'gate', input_ports={'gate': 'true'}),
            retrieve('fallback', 'blueotter', 'gate', input_ports={'gate': 'false'}),
            merge('some', 'normal', 'fallback'), merge('both', 'normal', 'fallback', join='all')])
        nodes = self.complete(run_id)
        detail = self.app.flow_detail(run_id)
        self.assertEqual(detail['children'], {})
        self.assertEqual(detail['run']['snapshot']['profiles'], {})
        self.assertTrue(all(item['run_id'] is None for item in nodes.values()))
        self.assertEqual(nodes['search']['output'], {'content': '', 'items': [], 'count': 0, 'citations': []})
        self.assertIs(nodes['gate']['routing']['matched'], False)
        self.assertEqual(nodes['normal']['status'], 'SKIPPED')
        self.assertEqual(nodes['both']['status'], 'SKIPPED')
        found = nodes['fallback']['output']
        self.assertEqual(found['count'], 1)
        self.assertEqual([i['ref'] for i in found['items']], [asset['ref']])
        self.assertEqual(found['citations'][0]['content_hash'], asset['content_hash'])
        combined = nodes['some']['output']
        self.assertEqual([i['node_id'] for i in combined['items']], ['fallback'])
        self.assertEqual(combined['citations'], found['citations'])
        self.assertIn('公开条款', combined['content'])

    def test_output_variables_are_resolved_once_and_preserved_across_restart(self):
        # Imported knowledge is data, even if it resembles a nested variable.
        self.publish('redquartz 手册中的 {{nodes.ghost.content}}')
        self.publish('redquartz 另一份手册 {{nodes.ghost.content}}')
        template = ('命中 {{ nodes.lookup.count }}，合计 {{nodes.joined.count}}，'
                    '判断 {{nodes.gate.matched}}，引用 {{nodes.lookup.citations_count}}，'
                    '原始结果 {{nodes.agent.one.answer}}，汇合后 {{nodes.joined.content}}')
        graph = [
            self.node('agent.one', goal='redquartz'),
            retrieve('lookup', '{{nodes.agent.one.content}}', 'agent.one', top_k=1),
            branch(source='lookup', keyword='{{nodes.lookup.content}}'),
            merge('joined', 'gate', 'agent.one', join='all', input_ports={'gate': 'true'}),
            self.node('summary', 'joined', goal=template)]
        run_id = self.start(graph)
        paused = self.pause_at_child(run_id, 'summary')
        # A fresh search would now return a different hit. Keep the original
        # published source and the exact task started from its output.
        self.publish('redquartz 新材料', id='a-new-priority')
        self.app.close()
        self.open_workspace()
        nodes = self.complete(run_id)
        self.assertEqual(nodes['summary']['run_id'], paused['summary']['run_id'])
        self.assertEqual(nodes['lookup']['output'], paused['lookup']['output'])
        self.assertEqual(self.flows.run(run_id)['snapshot']['definition']['nodes'], graph)
        source = self.flows.accepted_child(nodes['agent.one'])['report']['content']
        self.assertEqual(nodes['lookup']['resolved_query'], source)
        joined = nodes['joined']['output']
        self.assertEqual([item['node_id'] for item in joined['items']], ['gate', 'agent.one'])
        self.assertIn('{{nodes.ghost.content}}', joined['content'])
        summary = self.flows.accepted_child(nodes['summary'])['task']
        self.assertEqual(summary['goal'], f'命中 1，合计 2，判断 true，引用 1，原始结果 {source}，汇合后 {joined["content"]}')
        self.assertEqual(nodes['summary']['resolved_goal'], summary['goal'])
        self.assertEqual(summary['workflow_inputs'], [{
            'node_id': 'joined', 'run_id': run_id, 'artifact': joined, 'content_hash': digest(joined)}])

    def test_json_output_fields_and_legacy_agent_retrieval(self):
        self.publish('redquartz 保留旧检索配置')
        nodes = self.complete(self.start([
            retrieve('source', 'redquartz'),
            self.node('target', 'source', goal='{{nodes.source.items}}\n{{nodes.source.citations}}',
                      retrieval={'query': '条款 {{nodes.source.count}}', 'top_k': 2})]))
        task = self.flows.accepted_child(nodes['target'])['task']
        self.assertEqual(task['retrieval'], {'query': '条款 1', 'top_k': 2})
        items, citations = task['goal'].splitlines()
        self.assertEqual(json.loads(items), nodes['source']['output']['items'])
        self.assertEqual(json.loads(citations), nodes['source']['output']['citations'])

    def test_nested_fields_follow_active_edges_and_resolve_actual_values(self):
        asset = self.publish('blueotter 手册含 {{nodes.unknown.answer}}')
        graph = [
            retrieve('lookup.one', 'blueotter'),
            branch(source='lookup.one', keyword='{{nodes.lookup.one.items[0].content}}'),
            retrieve('next', '{{nodes.gate.items[0].title}}', 'gate', input_ports={'gate': 'true'}),
            merge('both', 'next', 'lookup.one'),
            self.node('target', 'both', goal=(
                '{{nodes.gate.matched}} {{nodes.lookup.one.citations[0].asset_ref}} '
                '{{nodes.both.items[1].node_id}} {{nodes.both.items[1].content}}')),
            self.node('finish', 'target', goal='{{nodes.target.title}} {{nodes.target.limitations[0]}}')]
        nodes = self.complete(self.start(graph))
        self.assertEqual(nodes['next']['resolved_query'], asset['title'])
        self.assertEqual(nodes['target']['resolved_goal'],
                         f'true {asset["ref"]} lookup.one {asset["content"]["text"]}')
        report = self.flows.accepted_child(nodes['target'])['report']
        self.assertEqual(nodes['finish']['resolved_goal'], report['title']+' '+report['limitations'][0])

    def test_structured_report_variables(self):
        source = self.node('agent.one')
        target = self.node('target', 'agent.one', goal=(
            '{{nodes.agent.one.sections.summary}} {{nodes.agent.one.claims[0].value.failed}} '
            '{{nodes.agent.one.claims[1].value[0]}} {{nodes.agent.one.claims[0]}}'))
        validate_graph([source, target])
        report = {'sections': {'summary': '已复核'}, 'claims': [{'value': {'failed': 0}}, {'value': ['库存']}]}
        result = expand_value(target['goal'], target, {n['id']: n for n in (source, target)},
                              {'agent.one': {'status': 'SUCCEEDED'}}, {'agent.one': {'artifact': report}})
        self.assertEqual(result, '已复核 0 库存 {"value":{"failed":0}}')
        self.assertTrue(matches(condition('agent.one', '已复核'), report))
        self.assertFalse(matches({**condition('agent.one'), 'operator': 'ne'}, {'sections': {}}))

    def test_content_condition_and_variable_use_the_same_answer_preserving_legacy_routes(self):
        self.publish('dragonfly 待复核')
        self.agent = self.app.save_agent({
            'name': '资料问答', 'description': '核对交付清单', 'runtime': 'mock', 'model': '',
            'options': {}, 'prompt': '列出交付结果', 'skills': [], 'mcp_servers': [], 'revision': 0,
            'definition': default_definition(domain_ref='knowledge-answer@1.0.0')})
        graph = [self.node('source', goal='dragonfly'), branch(),
                 retrieve('yes', '{{nodes.gate.content}}', 'gate', input_ports={'gate': 'true'}),
                 retrieve('no', '{{nodes.gate.content}}', 'gate', input_ports={'gate': 'false'})]
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                identity = self.start(graph)
                if legacy:
                    # A pre-upgrade formal execution freezes the old field lookup
                    # even when it is resumed after the new version is installed.
                    with self.flows.store.transaction() as db:
                        state = json.loads(db.execute('SELECT data FROM workflow_runs WHERE id=?', (identity,)).fetchone()[0])
                        state['snapshot'].pop('workflow_routing_version')
                        state['snapshot_hash'] = digest(state['snapshot'])
                        db.execute('UPDATE workflow_runs SET data=? WHERE id=?', (canonical(state), identity))
                rows = self.complete(identity)
                matched, selected, skipped = (False, 'no', 'yes') if legacy else (True, 'yes', 'no')
                self.assertIs(rows['gate']['routing']['matched'], matched)
                self.assertEqual(rows[skipped]['status'], 'SKIPPED')
                self.assertEqual(rows[selected]['resolved_query'], 'dragonfly 待复核')
                replay = replay_formal(self.app, identity)
                self.assertFalse(replay['output_unavailable'])
                self.assertIs(replay['nodes']['gate']['output']['matched'], matched)

    def test_unavailable_index_blocks_dispatch_and_malformed_paths_cannot_be_saved(self):
        source = retrieve('source', 'nohits')
        for field in ('items[]', 'items[-1]', 'items[00]', 'items[0].node_id', 'items[0].__proto__',
                      'items[0]["title"]', 'items[0].title.upper()', 'citations[0].quote', 'sections.summary'):
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_graph([source, self.node('target', 'source', goal='{{nodes.source.'+field+'}}')])
        run_id = self.start([source, self.node('target', 'source', goal='标题 {{nodes.source.items[0].title}}')])
        run = self.flows.execute(run_id)
        self.assertEqual(run['status'], 'NEEDS_REVIEW')
        self.assertIn('source.items[0].title', run['last_error'])
        self.assertIsNone(run['nodes']['target']['run_id'])

    def test_withdrawn_search_result_cannot_feed_later_nodes(self):
        asset = self.publish('sandstone 未交付')
        run_id = self.start([retrieve('source', 'sandstone'),
                             self.node('target', 'source', goal='摘要 {{nodes.source.content}}')])
        paused = self.flows.execute(run_id, pause_after=1)
        self.assertEqual(paused['status'], 'PAUSED')
        self.assertEqual(paused['nodes']['source']['status'], 'SUCCEEDED')
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        self.app.close()
        self.open_workspace()
        run = self.flows.execute(run_id)
        self.assertEqual(run['status'], 'NEEDS_REVIEW')
        self.assertIsNone(run['nodes']['target']['run_id'])

    def test_withdrawn_source_redacts_derived_outputs_and_route_events(self):
        marker = 'sandstone-verification-fragment'
        asset = self.publish('sandstone ' + marker)
        graph = [
            retrieve('source', 'sandstone'), branch(source='source', keyword='{{nodes.source.content}}'),
            retrieve('related', '{{nodes.gate.content}}', 'gate', input_ports={'gate': 'true'}),
            merge('combined', 'related'), self.node('summary', 'combined', goal='摘要 {{nodes.combined.content}}')]
        run_id = self.start(graph)
        nodes = self.complete(run_id)
        self.assertIn(marker, nodes['gate']['routing']['condition']['value'])
        self.assertIn(marker, nodes['related']['resolved_query'])
        self.assertIn(marker, nodes['summary']['resolved_goal'])
        self.assertIn(marker, json.dumps(self.app.flow_detail(run_id)))
        child = self.flows.accepted_child(nodes['summary'])
        self.assertEqual(child['snapshot']['context_policy']['workflow_sources'],
                         [{'ref': asset['ref'], 'content_hash': asset['content_hash']}])
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        with self.assertRaises(KnowledgeUnavailable):
            context_builder.build(self.app.runtime().store, child, 'execute', {'evidence': {}})
        visible = self.app.flow_detail(run_id)
        self.assertNotIn(marker, json.dumps(visible))
        self.assertNotIn(marker, json.dumps(self.app.flow_runs()))
        self.assertEqual(visible['run']['snapshot']['definition']['nodes'], graph)
        self.assertEqual(self.flows.run(run_id)['nodes'], nodes)

    def test_unavailable_output_variables_do_not_create_tasks(self):
        for goal, parent, ports in [('{{nodes.inactive.content}}', 'inactive', {}),
                                     ('{{nodes.inactive.limitations[0]}}', 'inactive', {}),
                                     ('{{nodes.gate.matched}}', 'gate', {'gate': 'false'}),
                                     ('{{nodes.source.risk_level}}', 'gate', {'gate': 'true'}),
                                     ('{{nodes.source.content}}' * 60, 'gate', {'gate': 'true'})]:
            with self.subTest(goal=goal):
                run_id = self.start([
                    self.node('source'), branch(),
                    self.node('inactive', 'gate', input_ports={'gate': 'false'}),
                    self.node('target', parent, 'source', join='any', input_ports=ports, goal=goal)])
                run = self.flows.execute(run_id)
                self.assertEqual(run['nodes']['inactive']['status'], 'SKIPPED')
                self.assertEqual(run['status'], 'NEEDS_REVIEW')
                self.assertTrue(run['last_error'])
                self.assertIsNone(run['nodes']['target']['run_id'])

    def test_chat_schema_accepts_data_nodes_and_output_variables(self):
        nodes = [
            self.node('source', goal='redquartz'), branch(keyword='redquartz'),
            retrieve('lookup', '{{nodes.source.content}}', {'source': 'gate', 'port': 'true'}, join='all'),
            merge('joined', 'lookup', {'source': 'gate', 'port': 'false'}),
            self.node('summary', 'joined', goal='汇合条数 {{nodes.joined.count}}')]
        validate({'reply': '完成', 'workflow': {'name': '分支', 'description': '', 'nodes': nodes}}, RESPONSE)
        normalize_nodes(nodes)
        result = self.complete(self.start(nodes))
        self.assertEqual(result['summary']['resolved_goal'], '汇合条数 1')

    def test_empty_query_result_cannot_turn_contains_into_an_always_true_condition(self):
        run_id = self.start([
            retrieve('search', 'notfoundinlibrary'),
            branch(source='search', keyword='{{nodes.search.content}}'),
            self.node('target', 'gate', input_ports={'gate': 'true'})])
        run = self.flows.execute(run_id)
        self.assertEqual(run['nodes']['search']['output']['count'], 0)
        self.assertEqual(run['status'], 'NEEDS_REVIEW')
        self.assertIsNone(run['nodes']['target']['run_id'])

    def test_invalid_builtin_nodes_and_non_ancestor_variables(self):
        invalid = [
            retrieve('lookup', '内容', agent_id=self.agent['id']),
            retrieve('lookup', '内容', top_k=9), merge('join'), merge('join', 'source', goal='分析'),
            merge('join', 'source', join='race'), retrieve('lookup', '{{nodes.unknown.content}}'),
            self.node('target', goal='{{nodes.source.content}}'),
            self.node('target', 'source', goal='{{nodes.target.content}}'),
            self.node('target', 'source', goal='{{nodes.source.items}}'),
            self.node('target', 'source', goal='{{nodes.source.private}}'),
            self.node('target', 'source', goal='{{nodes.source.content.upper()}}')]
        for item in invalid:
            with self.subTest(item=item), self.assertRaises(ValueError):
                self.flows.validate({'name': '无效流程', 'description': '', 'nodes': [self.node('source'), item]})

    def test_true_and_false_ports_forward_only_the_selected_result(self):
        for keyword, selected, skipped in [('待复核', 'true', 'false'), ('已发运', 'false', 'true')]:
            with self.subTest(selected=selected):
                run_id = self.start([
                    self.node('source'), branch(keyword=keyword),
                    self.node('true', 'gate', input_ports={'gate': 'true'}),
                    self.node('false', 'gate', input_ports={'gate': 'false'}),
                    self.node('merge', 'true', 'false', join='any')])
                nodes = self.complete(run_id)
                self.assertEqual(set(self.app.flow_detail(run_id)['children']), {'source', selected, 'merge'})
                self.assertEqual(nodes['gate']['status'], 'SUCCEEDED')
                self.assertIsNone(nodes['gate']['run_id'])
                self.assertIs(nodes['gate']['routing']['matched'], selected == 'true')
                self.assertEqual(nodes[skipped]['status'], 'SKIPPED')
                self.assertIsNone(nodes[skipped]['run_id'])
                report = self.flows.accepted_child(nodes['source'])['report']
                self.assertEqual(self.inputs(nodes[selected]), [{
                    'node_id': 'gate', 'run_id': nodes['source']['run_id'],
                    'artifact': report, 'content_hash': digest(report)}])
                self.assertEqual([i['node_id'] for i in self.inputs(nodes['merge'])], [selected])

    def test_chained_branches_and_mixed_joins_after_restart(self):
        run_id = self.start([
            self.node('source'), branch(),
            branch('nested', 'gate', '已发运', input_ports={'gate': 'true'}),
            branch('inactive', 'gate', input_ports={'gate': 'false'}),
            self.node('chosen', 'nested', input_ports={'nested': 'false'}),
            self.node('unreachable', 'inactive', input_ports={'inactive': 'false'}),
            self.node('all', 'nested', 'source', input_ports={'nested': 'true'}),
            self.node('any', 'nested', 'source', input_ports={'nested': 'true'}, join='any'),
            self.node('guarded', 'nested', 'source', input_ports={'nested': 'true'}, join='any',
                      condition=condition('nested')),
            self.node('fanout', 'gate', 'nested', input_ports={'gate': 'true', 'nested': 'false'}),
            self.node('legacy', 'source', condition=condition('source', '已发运'))])
        # Pause once an Agent downstream of the IF has begun, then reload from disk.
        paused = self.pause_at_child(run_id, 'chosen')
        self.app.close()
        self.open_workspace()
        nodes = self.complete(run_id)
        self.assertEqual(nodes['chosen']['run_id'], paused['chosen']['run_id'])
        self.assertIs(nodes['nested']['routing']['matched'], False)
        self.assertEqual(self.inputs(nodes['chosen'])[0]['run_id'], nodes['source']['run_id'])
        for key in ('inactive', 'unreachable', 'all', 'guarded', 'legacy'):
            self.assertEqual(nodes[key]['status'], 'SKIPPED', key)
            self.assertIsNone(nodes[key]['run_id'])
        self.assertEqual([i['node_id'] for i in self.inputs(nodes['any'])], ['source'])
        self.assertEqual([i['node_id'] for i in self.inputs(nodes['fanout'])], ['gate', 'nested'])

    def test_invalid_branch_shapes_and_ports_are_rejected(self):
        source = self.node('source')
        gate = branch()
        target = self.node('target', 'gate')
        invalid = {
            'missing port': [gate, target],
            'invalid port': [gate, target | {'input_ports': {'gate': 'yes'}}],
            'boolean port': [gate, target | {'input_ports': {'gate': False}}],
            'extra port': [gate, target | {'input_ports': {'gate': 'true', 'other': 'true'}}],
            'agent port': [self.node('target', 'source', input_ports={'source': 'true'})],
            'no source': [gate | {'depends_on': []}],
            'multiple sources': [self.node('extra'), gate | {'depends_on': ['source', 'extra']}],
            'no condition': [gate | {'condition': None}],
            'foreign condition': [gate | {'condition': condition('other')}],
            'agent on branch': [gate | {'agent_id': self.agent['id']}],
            'cycle': [gate | {'depends_on': ['target'], 'condition': condition('target')},
                      target | {'input_ports': {'gate': 'true'}}]}
        for label, nodes in invalid.items():
            with self.subTest(label=label), self.assertRaises(ValueError):
                self.flows.validate({'name': '无效流程', 'description': '', 'nodes': [source, *nodes]})

    def test_thirteen_agents_with_twelve_inputs(self):
        parents = [f'step-{i}' for i in range(12)]
        graph = [self.node(p) for p in parents] + [self.node('merge', *parents)]
        validate({'reply': '完成', 'workflow': {'name': '汇合', 'description': '', 'nodes': graph}}, RESPONSE)
        run_id = self.start(graph)
        nodes = self.complete(run_id)
        self.assertEqual(len(nodes), 13)
        self.assertEqual([i['node_id'] for i in self.inputs(nodes['merge'])], parents)

    def test_large_chat_proposal_with_new_agents(self):
        message = '；'.join(f'新建「复核员{i}」负责核对第{i}批' for i in range(13))
        chat = WorkflowChat(self.app)
        validate(chat.mock(message, None, []), RESPONSE)
        proposal = chat.reply({'agent_id': self.agent['id'], 'message': message})['proposal']
        self.assertEqual(len(proposal['agent_drafts']), 13)
        saved = self.flows.save(proposal | {'revision': 0, 'request_id': 'drafts'})
        self.assertEqual(len({n['agent_id'] for n in saved['nodes']}), 13)
        self.assertTrue(all(n['agent_id'].startswith('agent-') for n in saved['nodes']))

    def test_chat_schema_accepts_both_ports(self):
        nodes = [self.node('source'), branch(),
                 self.node('positive', {'source': 'gate', 'port': 'true'}),
                 self.node('negative', {'source': 'gate', 'port': 'false'}, 'source',
                           join='all', condition=None, retrieval=None)]
        validate({'reply': '完成', 'workflow': {'name': '分支', 'description': '', 'nodes': nodes}}, RESPONSE)
        normalize_nodes(nodes)
        self.assertEqual(nodes[2], self.node('positive', 'gate', input_ports={'gate': 'true'}))
        self.assertEqual(nodes[3], self.node('negative', 'gate', 'source', input_ports={'gate': 'false'},
                                             join='all', condition=None, retrieval=None))
        result = self.complete(self.start(nodes))
        self.assertEqual(result['positive']['status'], 'SUCCEEDED')
        self.assertEqual(result['negative']['status'], 'SKIPPED')


if __name__ == '__main__':
    unittest.main()
