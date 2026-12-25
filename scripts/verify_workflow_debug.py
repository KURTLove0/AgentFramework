"""Exercise the canvas debug API, using offline agents and temporary workspaces."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from copy import copy
from dataclasses import replace
from http.client import HTTPResponse
from io import BytesIO
import json
from tempfile import TemporaryDirectory
from threading import Event
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from agent_framework.definitions import default_definition
from agent_framework.model_execution import MockExecution
from agent_framework.runtime import Runtime
from agent_framework.web import Application, Handler


def search(query, name='lookup', *parents, **options):
    return dict(id=name, name=name, type='retrieval', depends_on=list(parents),
                retrieval=dict(query=query, top_k=3), **options)


def gate(keyword):
    return dict(id='gate', name='检查', type='if', depends_on=['lookup'],
                condition=dict(source='lookup', field='content', operator='contains', value=keyword))


class WorkflowDebugTests(unittest.TestCase):
    def setUp(self):
        self.app = Application(self.enterContext(TemporaryDirectory(prefix='workflow-debug-')))
        self.addCleanup(self.app.close)
        self.profile = dict(name='离线助理', description='', runtime='mock', model='', prompt='核对材料',
                            options={}, skills=[], mcp_servers=[], revision=0,
                            definition=default_definition(domain_ref='general-assistant@1.0.0'))
        self.agent = self.app.save_agent(self.profile)

    def task(self, name, *parents, goal='生成记录', agent=None, **options):
        agent = agent or self.agent
        return dict(id=name, name=name, agent_id=agent['id'], agent_revision=agent['revision'],
                    goal=goal, depends_on=list(parents), **options)

    def publish(self, text, title='交付手册', access=None):
        library, access = self.app.library(), access or self.app.library_access()
        asset = library.create(access, dict(title=title, content={'text': text}, visibility='PRIVATE'))
        library.transition(access, asset['ref'], 'REVIEW')
        return library.transition(access, asset['ref'], 'PUBLISHED')

    def http(self, suffix='', data=None, *, status=200, token=True, workspace=None, app=None):
        # Exercise HTTP parsing, access checks, workspace selection and JSON serialization offline.
        app = app or self.app
        server = SimpleNamespace(application=app, server_address=('127.0.0.1', 9001), request_timeout=5)
        method = 'GET' if data is None else 'POST'
        payload = b'' if data is None else json.dumps(data).encode()
        headers = [f'{method} /api/workflow-debug{suffix} HTTP/1.0', 'Host: 127.0.0.1:9001',
                   'Content-Type: application/json', f'Content-Length: {len(payload)}',
                   'X-Agent-Workspace: ' + (workspace or app.workspace['id'])]
        if token:
            headers.append('X-Agent-Token: ' + app.token)
        socket, result = Mock(), BytesIO()
        socket.makefile.return_value = BytesIO('\r\n'.join([*headers, '', '']).encode() + payload)
        socket.sendall.side_effect = result.write
        Handler(socket, ('127.0.0.1', 9002), server)
        result.seek(0)
        socket.makefile.return_value = result
        with HTTPResponse(socket) as response:
            response.begin()
            body = json.loads(response.read())
            self.assertEqual(response.status, status, body)
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            return body

    def wait(self, request_id, expected='SUCCEEDED', **scope):
        deadline = time.monotonic() + 10
        while True:
            result = self.http('/' + request_id, **scope)
            if result['status'] != 'RUNNING' or time.monotonic() >= deadline:
                self.assertEqual(result['status'], expected, result)
                return result
            time.sleep(.02)

    def run_debug(self, target, nodes, *, expected='SUCCEEDED', **options):
        data = dict(request_id=uuid4().hex, target_id=target, nodes=nodes, **options)
        accepted = self.http(data=data, status=202)
        self.assertEqual(accepted['request_id'], data['request_id'])
        result = self.wait(data['request_id'], expected)
        self.assertEqual(result['target_id'], target)
        self.assertEqual(result['session_id'], options.get('session_id', data['request_id']))
        return result

    def run_canvas(self, nodes, *, expected='SUCCEEDED', **options):
        data = dict(mode='workflow', request_id=uuid4().hex, nodes=nodes, **options)
        accepted = self.http(data=data, status=202)
        self.assertEqual(accepted['mode'], 'workflow')
        self.assertIsNone(accepted['target_id'])
        result = self.wait(data['request_id'], expected)
        self.assertEqual(set(result['nodes']), {n['id'] for n in nodes})
        self.assertGreaterEqual(result['duration_ms'], 0)
        if expected == 'SUCCEEDED':
            self.assertIsNone(result['failed_node_id'])
        return result

    def test_canvas_executes_all_components_once_and_last_skipped_is_success(self):
        self.publish('platinum 达标')
        graph = [search('platinum'), search('other', 'independent'), gate('达标'),
                 self.task('left', 'gate', input_ports={'gate': 'true'}),
                 self.task('right', 'gate', input_ports={'gate': 'true'}),
                 self.task('unused', 'gate', input_ports={'gate': 'false'})]
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            nodes = self.run_canvas(graph)['nodes']
            self.assertEqual(submit.call_count, 2)
            self.assertTrue(all(call.kwargs['grant'] is False for call in submit.call_args_list))
        self.assertTrue(nodes['gate']['routing']['matched'])
        self.assertEqual(nodes['unused']['status'], 'SKIPPED')
        self.assertEqual(nodes['unused']['inputs'], [])
        for name in ('lookup', 'independent', 'gate', 'left', 'right'):
            self.assertEqual(nodes[name]['status'], 'SUCCEEDED')
            self.assertGreaterEqual(nodes[name]['duration_ms'], 0)
            self.assertFalse(nodes[name]['reused'])
        for name in ('left', 'right'):
            self.assertEqual([p['node_id'] for p in nodes[name]['inputs']], ['gate'])
        self.assertEqual(self.app.workflows().list(), [])
        self.assertEqual(self.app.flow_runs(), [])
        self.assertEqual(self.app.accessible_run_states(), [])

    def test_canvas_transient_failure_resumes_at_failed_agent_and_finishes_remaining_work_once(self):
        graph = [self.task('a', goal='准备'), self.task('b', 'a', goal='复核'), self.task('c', 'b', goal='汇总')]
        original, goals = Runtime.submit, []

        def temporary_failure(runtime, task, **options):
            goals.append(task.goal)
            if goals == ['准备', '复核']:
                raise ValueError('复核服务暂不可用')
            return original(runtime, task, **options)

        with patch.object(Runtime, 'submit', autospec=True, side_effect=temporary_failure):
            first = self.run_canvas(graph, expected='FAILED')
            self.assertEqual(first['failed_node_id'], 'b')
            self.assertEqual(first['nodes']['b']['status'], 'FAILED')
            self.assertIn('复核服务', first['nodes']['b']['error'])
            self.assertGreaterEqual(first['nodes']['b']['duration_ms'], 0)
            self.assertEqual(first['nodes']['c']['status'], 'BLOCKED')
            retry = dict(mode='workflow', request_id='repair', nodes=graph, retry_of=first['request_id'])
            self.http(data=retry, status=202)
            result = self.wait('repair')
            self.assertEqual(result['session_id'], first['session_id'])
            self.assertEqual(self.http(data=retry, status=202), result)
            self.http(data=dict(retry, retry_of='other'), status=409)
            self.assertEqual(goals, ['准备', '复核', '复核', '汇总'])
        self.assertEqual(self.http('/' + first['request_id']), first)
        self.assertEqual(result['nodes']['a'], dict(first['nodes']['a'], reused=True))
        for name in ('b', 'c'):
            self.assertEqual(result['nodes'][name]['status'], 'SUCCEEDED')
            self.assertFalse(result['nodes'][name]['reused'])

    def test_canvas_retry_uses_specific_failed_attempt_and_fresh_run_ignores_session_cache(self):
        graph = [search('bauxite'), self.task('answer', 'lookup', goal='{{nodes.lookup.items[0].title}}')]
        first = self.run_canvas(graph, expected='FAILED')
        session = first['session_id']
        self.publish('bauxite 可查')
        latest = self.run_debug('lookup', graph, session_id=session)
        self.assertEqual(latest['nodes']['lookup']['output']['count'], 1)
        # Fix the failed goal and keep the inputs from its own attempt.
        graph[1]['goal'] = '命中 {{nodes.lookup.count}}'
        retry = self.run_canvas(graph, session_id=session, retry_of=first['request_id'])
        self.assertTrue(retry['nodes']['lookup']['reused'])
        self.assertEqual(retry['nodes']['answer']['resolved_goal'], '命中 0')
        fresh = self.run_canvas(graph, session_id=session)
        self.assertFalse(any(item['reused'] for item in fresh['nodes'].values()))
        self.assertEqual(fresh['nodes']['answer']['resolved_goal'], '命中 1')

    def test_canvas_retry_reevaluates_changed_branch_and_merge_inputs(self):
        self.publish('lithium 达标')
        graph = [search('unknown'), search('other', 'independent'), gate('达标'),
                 self.task('yes', 'gate', input_ports={'gate': 'true'}),
                 self.task('no', 'gate', input_ports={'gate': 'false'}),
                 dict(id='join', name='汇合', type='merge', depends_on=['yes', 'no'], join='any'),
                 self.task('answer', 'join', goal='{{nodes.lookup.items[0].title}}')]
        first = self.run_canvas(graph, expected='FAILED')
        self.assertEqual(first['failed_node_id'], 'answer')
        self.assertEqual(first['nodes']['join']['output']['items'][0]['node_id'], 'no')
        retry = self.run_canvas(graph, expected='FAILED', retry_of=first['request_id'])
        self.assertTrue(retry['nodes']['yes']['reused'])
        self.assertEqual(retry['nodes']['yes']['status'], 'SKIPPED')
        self.assertTrue(retry['nodes']['join']['reused'])
        graph[0] = search('lithium')
        nodes = self.run_canvas(graph, retry_of=retry['request_id'])['nodes']
        self.assertEqual([key for key, item in nodes.items() if item['reused']], ['independent'])
        self.assertTrue(nodes['gate']['output']['matched'])
        self.assertEqual(nodes['no']['status'], 'SKIPPED')
        self.assertEqual([item['node_id'] for item in nodes['join']['inputs']], ['yes'])
        self.assertEqual(nodes['answer']['resolved_goal'], '交付手册')

    def test_canvas_retry_rechecks_sources_even_when_graph_prefix_is_unchanged(self):
        asset = self.publish('graphite confidentialword')
        graph = [search('graphite'), self.task('report', 'lookup', goal='{{nodes.lookup.items[1].title}}')]
        first = self.run_canvas(graph, expected='FAILED')
        self.assertIn('confidentialword', str(first))
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        graph[1]['goal'] = '数量 {{nodes.lookup.count}}'
        retry = self.run_canvas(graph, retry_of=first['request_id'])
        self.assertNotIn('confidentialword', str(retry))
        self.assertFalse(retry['nodes']['lookup']['reused'])
        self.assertEqual(retry['nodes']['report']['resolved_goal'], '数量 0')

    def test_canvas_retry_rechecks_agent_revision_before_reusing_its_output(self):
        graph = [self.task('agent'), search('{{nodes.agent.citations[0].quote}}', 'query', 'agent')]
        failed = self.run_canvas(graph, expected='FAILED')
        self.assertEqual(failed['failed_node_id'], 'query')
        current = self.app.save_agent(dict(self.profile, revision=1, prompt='新职责'), self.agent['id'])
        graph[1] = search('{{nodes.agent.title}}', 'query', 'agent')
        self.http(data=dict(mode='workflow', request_id='old', nodes=graph, retry_of=failed['request_id']), status=409)
        graph[0] = self.task('agent', agent=current)
        fresh = self.run_canvas(graph, retry_of=failed['request_id'])
        self.assertFalse(fresh['nodes']['agent']['reused'])
        self.assertEqual(fresh['nodes']['query']['resolved_query'], fresh['nodes']['agent']['output']['title'])

    def test_canvas_rejects_invalid_graph_and_out_of_scope_or_expired_retry(self):
        nodes = [search('absent'), gate('{{nodes.lookup.items[0].title}}')]
        payload = dict(mode='workflow', request_id='new', nodes=nodes)
        for override in [dict(target_id='gate'), dict(mode='typo'), dict(grant=True), dict(nodes=[]),
                         dict(nodes=[*nodes, search('', 'unrelated')]), dict(nodes=[*nodes, nodes[0]])]:
            with self.subTest(override=override):
                self.http(data=payload | override, status=400)
        single = self.run_debug('gate', nodes, expected='FAILED')
        completed = self.run_canvas(nodes[:1])
        for prior in (single, completed):
            self.http(data=dict(payload, retry_of=prior['request_id']), status=409)
        failed = self.run_canvas(nodes, expected='FAILED')
        retry = dict(payload, retry_of=failed['request_id'])
        self.http(data=dict(retry, session_id='wrong'), status=409)
        self.http(data=dict(retry, nodes=nodes[:1]), status=409)
        other = copy(self.app)
        other.principal = 'other'
        self.http(data=retry, app=other, status=404)
        other_space = self.app.workspaces.save(dict(name='其他', business='外部', scenario='检查', description='', revision=0))
        self.http(data=retry, workspace=other_space['id'], status=404)
        with patch.object(self.app.workflow_debug, 'TTL', 0):
            self.http(data=retry, status=404)

    @contextmanager
    def hold_agent(self, data):
        entered, release = Event(), Event()
        run = Runtime.run

        def blocked(*args, **kwargs):
            entered.set()
            if not release.wait(10):
                raise TimeoutError('test did not release the agent')
            return run(*args, **kwargs)

        with patch.object(Runtime, 'run', autospec=True, side_effect=blocked):
            try:
                self.http(data=data, status=202)
                self.assertTrue(entered.wait(5))
                yield
            finally:
                release.set()

    def test_canvas_live_durations_increase_until_cancellation_and_then_freeze(self):
        graph = [search('empty'), self.task('draft', 'lookup'), self.task('next', 'draft')]
        data = dict(mode='workflow', request_id='stream', nodes=graph)
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as started:
            with self.hold_agent(data):
                one = self.http('/stream')
                self.assertEqual(one['nodes']['draft']['status'], 'RUNNING')
                self.assertEqual(one['nodes']['draft']['inputs'][0]['node_id'], 'lookup')
                self.assertEqual(one['nodes']['next']['status'], 'PENDING')
                time.sleep(.025)
                two = self.http('/stream')
                self.assertGreater(two['duration_ms'], one['duration_ms'])
                self.assertGreater(two['nodes']['draft']['duration_ms'], one['nodes']['draft']['duration_ms'])
                self.assertEqual(two['nodes']['lookup'], one['nodes']['lookup'])
                self.http(data=dict(data, request_id='busy', retry_of='stream'), status=409)
                self.http('/stream/cancel', {})
            end = self.wait('stream', 'CANCELLED')
            started.assert_called_once()
        self.assertGreaterEqual(end['nodes']['draft']['duration_ms'], two['nodes']['draft']['duration_ms'])
        self.assertEqual(end['nodes']['lookup']['status'], 'SUCCEEDED')
        self.assertEqual(end['nodes']['draft']['status'], 'CANCELLED')
        self.assertEqual(end['nodes']['next']['status'], 'CANCELLED')
        self.assertEqual(self.http('/stream'), end)
        self.http(data=dict(data, request_id='again', retry_of='stream'), status=409)

    def test_canvas_withdrawal_during_execution_redacts_immediately_and_stops_downstream(self):
        marker = 'mustnotreturn'
        asset = self.publish('cobalt ' + marker)
        graph = [search('cobalt'), self.task('draft', 'lookup', goal='{{nodes.lookup.content}}'),
                 self.task('next', 'draft')]
        data = dict(mode='workflow', request_id='withdrawal', nodes=graph)
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            with self.hold_agent(data):
                self.assertIn(marker, str(self.http('/withdrawal')))
                self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
                progress = self.http('/withdrawal')
                self.assertNotIn(marker, str(progress))
                self.assertTrue(progress['nodes']['lookup']['output_unavailable'])
                self.assertEqual(progress['status'], 'RUNNING')
            failed = self.wait('withdrawal', 'FAILED')
            submit.assert_called_once()
        self.assertNotIn(marker, str(failed))
        self.assertEqual(failed['failed_node_id'], 'draft')
        self.assertEqual(failed['nodes']['next']['status'], 'BLOCKED')

    def test_canvas_cancel_while_queued_does_not_dispatch_any_agent(self):
        release = Event()
        with ThreadPoolExecutor(max_workers=1) as pool, patch.object(self.app, 'pool', pool), \
                patch.object(Runtime, 'submit') as submit:
            pool.submit(release.wait, 10)
            try:
                data = dict(mode='workflow', request_id='queued', nodes=[self.task('first'), self.task('other')])
                accepted = self.http(data=data, status=202)
                self.assertTrue(all(item['status'] == 'PENDING' for item in accepted['nodes'].values()))
                stopped = self.http('/queued/cancel', {})
                self.assertEqual(stopped['status'], 'CANCELLED')
                self.assertTrue(all(item['status'] == 'CANCELLED' for item in stopped['nodes'].values()))
            finally:
                release.set()
            pool.submit(lambda: None).result(timeout=5)
            submit.assert_not_called()

    def test_partial_execution_and_active_inputs_with_nested_fields(self):
        asset = self.publish('sapphire 准许交付')
        graph = [
            self.task('report', 'join', goal='{{nodes.gate.items[0].title}} {{nodes.join.items[0].content}}'),
            dict(id='join', name='汇合', type='merge', depends_on=['yes', 'no'], join='any'),
            search('{{nodes.gate.items[0].title}}', 'yes', 'gate', input_ports={'gate': 'true'}),
            self.task('no', 'gate', input_ports={'gate': 'false'}),
            gate('{{nodes.lookup.content}}'), search('sapphire'),
            self.task('downstream', 'report', goal=''), search('', 'unrelated')]
        submit = Runtime.submit
        with patch.object(Runtime, 'submit', autospec=True, side_effect=submit) as started:
            nodes = self.run_debug('report', graph)['nodes']
        self.assertEqual(set(nodes), {'lookup', 'gate', 'yes', 'no', 'join', 'report'})
        self.assertEqual(nodes['lookup']['inputs'], [])
        self.assertEqual(nodes['lookup']['output']['items'][0]['ref'], asset['ref'])
        self.assertTrue(nodes['gate']['output']['matched'])
        self.assertEqual(nodes['gate']['routing']['condition']['value'], 'sapphire 准许交付')
        self.assertEqual(nodes['yes']['resolved_query'], '交付手册')
        self.assertEqual(nodes['no']['status'], 'SKIPPED')
        self.assertIsNone(nodes['no']['output'])
        self.assertEqual([x['node_id'] for x in nodes['join']['inputs']], ['yes'])
        self.assertEqual(nodes['report']['inputs'][0]['artifact'], nodes['join']['output'])
        self.assertEqual(nodes['report']['resolved_goal'], '交付手册 sapphire 准许交付')
        self.assertIn(nodes['report']['resolved_goal'], nodes['report']['output']['content'])
        self.assertGreaterEqual(nodes['report']['duration_ms'], 0)
        started.assert_called_once()
        self.assertIs(started.call_args.kwargs['grant'], False)
        self.assertEqual(self.app.workflows().list(), [])
        self.assertEqual(self.app.flow_runs(), [])
        self.assertEqual(self.app.accessible_run_states(), [])

    def test_retry_recovers_original_debug_request_without_repeating_an_agent(self):
        data = dict(request_id='retry', target_id='report', nodes=[self.task('report')])
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            self.http(data=data, status=202)
            result = self.wait('retry')
            self.assertEqual(self.http(data=data, status=202), result)
            self.http(data=dict(data, nodes=[self.task('report', goal='已改动')]), status=409)
            submit.assert_called_once()

    def test_skipped_target_and_unavailable_variable_do_not_run_agent(self):
        graph = [search('absent'), gate('匹配'),
                 self.task('skipped', 'gate', input_ports={'gate': 'true'}),
                 self.task('target', 'skipped', 'lookup', join='any', goal='{{nodes.skipped.content}}')]
        with patch.object(Runtime, 'submit') as submit:
            skipped = self.run_debug('skipped', graph, expected='SKIPPED')
            self.assertIs(skipped['nodes']['gate']['output']['matched'], False)
            self.assertNotIn('target', skipped['nodes'])
            result = self.run_debug('target', graph, expected='FAILED')
            self.assertTrue(result['error'])
            self.assertEqual(result['nodes']['target']['status'], 'FAILED')
            self.assertIsNone(result['nodes']['target']['output'])
            submit.assert_not_called()

    def test_failed_condition_keeps_the_input_that_explains_the_error(self):
        graph = [search('absent'), gate('{{nodes.lookup.items[0].title}}')]
        result = self.run_debug('gate', graph, expected='FAILED')
        failed = result['nodes']['gate']
        self.assertEqual(failed['status'], 'FAILED')
        self.assertEqual(failed['inputs'], [{'node_id': 'lookup', 'artifact': result['nodes']['lookup']['output']}])
        self.assertEqual(failed['inputs'][0]['artifact']['items'], [])
        self.assertIn('lookup.items[0].title', failed['error'])
        self.assertIsNone(failed['output'])

    def test_session_reuses_unchanged_ancestors_but_always_executes_target(self):
        self.publish('firstquery 一号')
        self.publish('secondquery 二号')
        graph = [search('firstquery'), self.task('draft', 'lookup', goal='{{nodes.lookup.content}}'),
                 self.task('report', 'draft', goal='报告 {{nodes.draft.content}}')]
        first = self.run_debug('draft', graph)
        session = first['session_id']
        submit = Runtime.submit
        with patch.object(Runtime, 'submit', autospec=True, side_effect=submit) as started:
            for _ in range(2):
                nodes = self.run_debug('report', graph, session_id=session)['nodes']
                self.assertTrue(nodes['lookup']['reused'])
                self.assertTrue(nodes['draft']['reused'])
                self.assertFalse(nodes['report']['reused'])
                self.assertIn('一号', nodes['report']['resolved_goal'])
            self.assertEqual(started.call_count, 2)
        graph[0] = search('secondquery')
        changed = self.run_debug('report', graph, session_id=session)['nodes']
        self.assertFalse(any(node['reused'] for node in changed.values()))
        self.assertIn('二号', changed['report']['resolved_goal'])
        fresh = self.run_debug('draft', graph)['nodes']
        self.assertFalse(fresh['lookup']['reused'])

    def test_retracted_knowledge_is_redacted_on_read_and_cannot_be_reused(self):
        marker = 'sensitive-fragment'
        asset = self.publish('amber ' + marker)
        graph = [search('amber'), gate('{{nodes.lookup.content}}'),
                 self.task('report', 'gate', input_ports={'gate': 'true'}, goal='{{nodes.gate.content}}')]
        original = self.run_debug('report', graph)
        self.assertIn(marker, original['nodes']['report']['output']['content'])
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        redacted = self.http('/' + original['request_id'])
        self.assertEqual(redacted['status'], 'FAILED')
        self.assertTrue(redacted['nodes']['lookup']['output_unavailable'])
        self.assertNotIn(marker, json.dumps(redacted))
        graph[-1] = self.task('report', 'lookup', goal='找到 {{nodes.lookup.count}} 条')
        fresh = self.run_debug('report', graph, session_id=original['session_id'])
        self.assertNotIn(marker, json.dumps(fresh))
        self.assertEqual(fresh['nodes']['lookup']['output']['count'], 0)

    def test_agent_context_uses_scoped_knowledge_and_protects_uncited_answers(self):
        asset = self.publish('topaz 本人资料')
        self.publish('topaz 私密内容', access=replace(self.app.library_access(), principal='other'))
        # Model the case where the agent used an injected document without citing it.
        def summarize(context):
            text = ','.join(item['content']['text'] for item in context['knowledge'])
            return dict(kind='result', summary='核对完成',
                        result=dict(title='核对', content=text, citations=[], limitations=[]))

        task = self.task('agent', retrieval={'query': 'topaz', 'top_k': 3})
        with patch.object(MockExecution, 'execute', side_effect=summarize):
            result = self.run_debug('agent', [task])
        self.assertEqual(result['nodes']['agent']['output']['content'], 'topaz 本人资料')
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        hidden = self.http('/' + result['request_id'])
        self.assertEqual(hidden['status'], 'FAILED')
        self.assertNotIn('本人资料', str(hidden))

    def test_previous_workflow_goal_cannot_reintroduce_withdrawn_knowledge_via_memory(self):
        marker = 'recalled-fragment'
        asset = self.publish('amber ' + marker)
        graph = [search('amber'), self.task('agent', 'lookup', goal='summary {{nodes.lookup.content}}')]
        flows = self.app.workflows()
        saved = flows.save(dict(name='历史流程', description='', revision=0, nodes=graph))
        run = flows.start(saved['id'], {'revision': saved['revision']})
        completed = flows.execute(run['id'])
        self.assertEqual(completed['status'], 'SUCCEEDED')
        self.assertIn(marker, completed['nodes']['agent']['resolved_goal'])
        self.app.library().transition(self.app.library_access(), asset['ref'], 'WITHDRAWN')
        self.assertNotIn(marker, str(self.app.flow_detail(run['id'])))

        # The interpolated goal was also archived in the normal task's episode.
        # Check exactly what would be sent to the model, even if it never echoes it.
        with patch.object(MockExecution, 'execute', autospec=True, side_effect=MockExecution.execute) as execute:
            self.run_debug('fresh', [self.task('fresh', goal='summary')])
        execute.assert_called_once()
        context = execute.call_args.args[1]
        self.assertNotIn(marker, str(context['memory']['episodes']))

    def test_private_results_and_cache_stay_with_principal_and_workspace(self):
        self.publish('amber 我的资料')
        self.publish('amber 他人资料', access=replace(self.app.library_access(), principal='other'))
        graph = [search('amber'), gate('资料')]
        first = self.run_debug('lookup', graph)
        self.assertEqual(first['nodes']['lookup']['output']['content'], 'amber 我的资料')
        path = '/' + first['request_id']
        self.http(path, token=False, status=403)
        other = copy(self.app)
        other.principal = 'other'
        space = self.app.workspaces.save(dict(name='外仓', business='收货', scenario='到货', description='', revision=0))
        for scope, expected in [({'app': other}, 'amber 他人资料'), ({'workspace': space['id']}, '')]:
            self.http(path, **scope, status=404)
            self.http(path + '/cancel', {}, **scope, status=404)
            data = dict(request_id=uuid4().hex, target_id='gate', nodes=graph, session_id=first['session_id'])
            self.http(data=data, **scope, status=202)
            result = self.wait(data['request_id'], **scope)
            self.assertFalse(result['nodes']['lookup']['reused'])
            self.assertEqual(result['nodes']['lookup']['output']['content'], expected)

    def test_unsaved_agent_is_ephemeral_and_stale_profiles_are_rejected(self):
        draft = dict(id='draft-agent-new', name='新助理', description='临时检查', prompt='核对手册',
                     source_agent_id=self.agent['id'], source_agent_revision=self.agent['revision'])
        graph = [self.task('draft', agent=dict(id=draft['id'], revision=1))]
        result = self.run_debug('draft', graph, agent_drafts=[draft])
        self.assertIn('生成记录', result['nodes']['draft']['output']['content'])
        self.assertEqual([p['id'] for p in self.app.agents.list()], [self.agent['id']])
        self.app.save_agent(dict(self.profile, revision=1, prompt='新指令'), self.agent['id'])
        self.http(data=dict(request_id='stale-source', target_id='draft', nodes=graph, agent_drafts=[draft],
                            session_id=result['session_id']), status=409)
        self.http(data=dict(request_id='stale', target_id='agent', nodes=[self.task('agent')]), status=409)

    def test_validation_rejects_missing_targets_forged_inputs_and_write_permissions(self):
        base = dict(request_id='invalid', target_id='lookup', nodes=[search('amber')])
        for override in [dict(target_id='missing'), dict(nodes=[search('x'), search('y')]),
                         dict(nodes=[search('x', 'lookup', 'lookup')]), dict(grant=True),
                         dict(outputs={'lookup': {'content': 'forged'}}), dict(consent=1),
                         dict(nodes=[search('x', output={'content': 'forged'})])]:
            with self.subTest(override=override):
                self.http(data=base | override, status=400)
        self.http('/invalid', status=404)

    def test_model_and_controlled_reads_require_separate_permissions(self):
        definition = dict(self.profile['definition'], native_read_refs=['knowledge.read@1.0.0'])
        with patch.object(self.app.models, 'require', return_value={}):
            agent = self.app.save_agent(dict(self.profile, definition=definition, runtime='codex',
                                             model='offline-test', options=dict(
                                                 timeout=10, max_attempts=1, reasoning_effort='medium')))
        data = dict(request_id='consent', target_id='lookup',
                    nodes=[self.task('agent', agent=agent), search('amber', 'lookup', 'agent')])
        with patch.object(Runtime, 'submit') as submit:
            self.http(data=dict(data, mcp_consent=True), status=403)
            self.http(data=dict(data, consent=True), status=403)
            whole = dict(mode='workflow', request_id='whole', nodes=data['nodes'])
            self.http(data=dict(whole, mcp_consent=True), status=403)
            self.http(data=dict(whole, consent=True), status=403)
            submit.assert_not_called()

    def test_cancel_running_ancestor_blocks_dependent_task(self):
        data = dict(request_id='cancel', target_id='target',
                    nodes=[self.task('parent'), self.task('target', 'parent')])
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            with self.hold_agent(data):
                active = self.http('/cancel')
                self.assertEqual(active['nodes']['parent']['status'], 'RUNNING')
                self.http('/cancel/cancel', {})
            cancelled = self.wait('cancel', 'CANCELLED')
            submit.assert_called_once()
            self.assertIsNone(cancelled['nodes']['target']['output'])


if __name__ == '__main__':
    unittest.main()
