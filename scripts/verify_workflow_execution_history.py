"""Offline HTTP checks for versioned canvas snapshots and partial re-execution."""
from copy import copy
from http.client import HTTPResponse
from io import BytesIO
import json
from tempfile import TemporaryDirectory
from threading import Event
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlencode
from uuid import uuid4

from agent_framework.definitions import default_definition
from agent_framework.runtime import Runtime
from agent_framework.web import Application, Handler

if __package__:
    from .verify_workflow_debug import gate, search
else:
    from verify_workflow_debug import gate, search


class WorkflowExecutionHistoryTests(unittest.TestCase):
    def setUp(self):
        self.folder = self.enterContext(TemporaryDirectory(prefix='canvas-history-'))
        self.open_app()
        self.profile = dict(name='审阅', description='', runtime='mock', model='', prompt='private-profile-prompt',
                            options={}, skills=[], mcp_servers=[], revision=0,
                            definition=default_definition(domain_ref='general-assistant@1.0.0'))
        self.agent = self.app.save_agent(self.profile)

    def open_app(self):
        self.app = Application(self.folder)
        self.addCleanup(self.app.close)

    def restart(self):
        self.app.close()
        self.open_app()
        self.assertFalse(self.app.workflow_debug.jobs)

    def request(self, path='/api/workflow-executions', body=None, *, status=200, app=None, space=None, token=True):
        app = app or self.app
        server = SimpleNamespace(application=app, server_address=('127.0.0.1', 9001), request_timeout=5)
        method = 'GET' if body is None else 'POST'
        data = b'' if body is None else json.dumps(body).encode()
        headers = [f'{method} {path} HTTP/1.0', 'Host: 127.0.0.1:9001', 'Content-Type: application/json',
                   f'Content-Length: {len(data)}', 'X-Agent-Workspace: ' + (space or app.workspace['id'])]
        if token:
            headers.append('X-Agent-Token: ' + app.token)
        socket, result = Mock(), BytesIO()
        socket.makefile.return_value = BytesIO('\r\n'.join([*headers, '', '']).encode() + data)
        socket.sendall.side_effect = result.write
        Handler(socket, ('127.0.0.1', 9002), server)
        result.seek(0)
        socket.makefile.return_value = result
        with HTTPResponse(socket) as response:
            response.begin()
            payload = json.loads(response.read())
            self.assertEqual(response.status, status, payload)
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            return payload

    def page(self, **query):
        return self.request('/api/workflow-executions?' + urlencode(query))

    def detail(self, request_id, **options):
        return self.request('/api/workflow-executions/' + request_id, **options)

    def wait(self, identity, expected, **scope):
        deadline = time.monotonic() + 10
        while True:
            result = self.request('/api/workflow-debug/' + identity, **scope)
            if result['status'] != 'RUNNING' or time.monotonic() >= deadline:
                self.assertEqual(result['status'], expected, result)
                return result
            time.sleep(.01)

    def execute(self, nodes, *, expected='SUCCEEDED', **options):
        payload = dict(mode='workflow', request_id=uuid4().hex, nodes=nodes, **options)
        self.request('/api/workflow-debug', payload, status=202)
        return self.wait(payload['request_id'], expected)

    def task(self, name, *parents, goal=None, **options):
        return dict(id=name, name=name, agent_id=self.agent['id'], agent_revision=self.agent['revision'],
                    goal=goal or name, depends_on=list(parents), **options)

    def publish(self, text):
        library, access = self.app.library(), self.app.library_access()
        asset = library.create(access, dict(title='核对手册', content={'text': text}, visibility='PRIVATE'))
        for state in ('REVIEW', 'PUBLISHED'):
            library.transition(access, asset['ref'], state)
        return asset['ref']

    def branch(self, keyword='达标'):
        # Definition order deliberately differs from actual execution order.
        return [self.task('report', 'join', goal='汇总 {{nodes.join.content}}'),
                dict(id='join', name='汇合', type='merge', depends_on=['yes', 'no'], join='any'),
                self.task('yes', 'gate', input_ports={'gate': 'true'}, goal='通过 {{nodes.lookup.content}}'),
                self.task('no', 'gate', input_ports={'gate': 'false'}),
                gate(keyword), search('graphite')]

    def test_restart_replays_the_exact_definition_layout_path_and_data_without_execution(self):
        self.publish('graphite 达标')
        nodes = self.branch()
        flows = self.app.workflows()
        saved = flows.save(dict(name='流程第一版', description='', revision=0, nodes=nodes))
        layout = {n['id']: dict(x=100+i*300, y=200) for i, n in enumerate(nodes)}
        result = self.execute(nodes, workflow_id=saved['id'], workflow_revision=1, positions=layout,
                              name=saved['name'])
        flows.save(dict(name='新版本', description='', revision=1, nodes=[search('其他')]), saved['id'])
        self.restart()
        with patch.object(Runtime, 'submit') as submit:
            page = self.page(workflow_id=saved['id'])
            self.assertEqual(len(page['executions']), 1)
            summary = page['executions'][0]
            self.assertEqual(summary['request_id'], result['request_id'])
            self.assertEqual(summary['source'], 'canvas')
            self.assertEqual(summary['name'], saved['name'])
            self.assertEqual(summary['workflow_revision'], 1)
            self.assertLessEqual(summary['started_at'], summary['finished_at'])
            self.assertEqual((summary['total'], summary['succeeded'], summary['skipped']), (6, 5, 1))
            self.assertNotIn('graphite', str(page))
            record = self.detail(result['request_id'])
            self.assertEqual(record['positions'], layout)
            self.assertEqual(record['definition']['nodes'], nodes)
            self.assertEqual(record['duration_ms'], result['duration_ms'])
            self.assertEqual(record['nodes'], {
                key: dict(row, input_ids=[item['node_id'] for item in row['inputs']])
                for key, row in result['nodes'].items()
            })
            self.assertNotIn(self.profile['prompt'], str(record))
            self.assertEqual(record['order'], ['lookup', 'gate', 'yes', 'no', 'join', 'report'])
            self.assertTrue(record['nodes']['gate']['output']['matched'])
            self.assertEqual(record['nodes']['no']['status'], 'SKIPPED')
            self.assertEqual(record['nodes']['join']['inputs'],
                             [{'node_id': 'yes', 'artifact': record['nodes']['yes']['output']}])
            self.assertIn('graphite 达标', record['nodes']['report']['resolved_goal'])
            self.assertEqual(self.app.workflows().get(saved['id'])['revision'], 2)
            self.assertEqual(self.app.flow_runs(), [])
            self.assertEqual(self.app.accessible_run_states(), [])
            submit.assert_not_called()

    def test_historical_rerun_after_restart_reuses_valid_parents_and_reexecutes_selected_subgraph(self):
        nodes = [self.task('origin'), self.task('edit', 'origin'), self.task('peer', 'origin'),
                 self.task('finish', 'edit', 'peer'), self.task('unrelated')]
        source = self.execute(nodes)['request_id']
        original = self.detail(source)
        self.restart()
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            rerun = self.execute(nodes, start_node_id='edit', rerun_of=source)
            self.assertEqual([call.args[1].goal for call in submit.call_args_list], ['edit', 'finish'])
            self.assertTrue(all(call.kwargs['grant'] is False for call in submit.call_args_list))
        record = self.detail(rerun['request_id'])
        self.assertEqual((record['rerun_of'], record['start_node_id']), (source, 'edit'))
        for key in ('origin', 'peer'):
            self.assertEqual(record['nodes'][key], dict(original['nodes'][key], reused=True))
        for key in ('edit', 'finish'):
            self.assertEqual(record['nodes'][key]['status'], 'SUCCEEDED')
            self.assertFalse(record['nodes'][key]['reused'])
        self.assertEqual(record['nodes']['unrelated']['status'], 'BLOCKED')
        self.assertNotIn('unrelated', record['order'])
        self.assertEqual(self.detail(source), original)
        self.assertEqual(self.app.flow_runs(), [])
        self.assertEqual(self.app.accessible_run_states(), [])

    def test_partial_start_without_history_executes_necessary_parents_only(self):
        graph = [self.task('parent'), self.task('start', 'parent'), self.task('sibling', 'parent'),
                 self.task('child', 'start'), self.task('island')]
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            result = self.execute(graph, start_node_id='start')
            self.assertEqual([call.args[1].goal for call in submit.call_args_list], ['parent', 'start', 'child'])
        record = self.detail(result['request_id'])
        self.assertEqual(record['order'], ['parent', 'start', 'child'])
        self.assertTrue(all(not row['reused'] for row in record['nodes'].values()))
        for key in ('island', 'sibling'):
            self.assertEqual(record['nodes'][key]['status'], 'BLOCKED')
            self.assertIsNone(record['nodes'][key]['output'])

    def test_partial_runs_and_retries_ignore_stale_profiles_only_outside_the_execution_path(self):
        draft = dict(id='draft-agent-x', name='草稿', description='检查', prompt='提炼信息',
                     source_agent_id=self.agent['id'], source_agent_revision=self.agent['revision'])
        graph = [search('absent'), gate('{{nodes.lookup.items[0].content}}'), self.task('outside'),
                 dict(self.task('pending'), agent_id=draft['id'])]
        self.app.save_agent(dict(self.profile, revision=1, prompt='更新的智能体'), self.agent['id'])
        options = dict(mode='workflow', nodes=graph, agent_drafts=[draft])
        with patch('agent_framework.workflows.AgentCompiler.compile', side_effect=AssertionError('unrelated profile')):
            failed = self.execute(graph, agent_drafts=[draft], start_node_id='lookup', expected='FAILED')
            self.assertEqual(failed['failed_node_id'], 'gate')
            graph[1] = gate('通过')
            retry = self.execute(graph, agent_drafts=[draft], retry_of=failed['request_id'])
            self.assertEqual(retry['order'], ['lookup', 'gate'])
            self.assertTrue(retry['nodes']['lookup']['reused'])
            partial = self.execute(graph, agent_drafts=[draft], start_node_id='gate', rerun_of=retry['request_id'])
            for key in ('outside', 'pending'):
                self.assertEqual(partial['nodes'][key]['status'], 'BLOCKED')
            self.assertEqual(self.detail(partial['request_id'])['definition']['nodes'], graph)
        for key in ('outside', 'pending', None):
            payload = dict(options, request_id=uuid4().hex)
            if key:
                payload['start_node_id'] = key
            self.request('/api/workflow-debug', payload, status=409)
        # Skipping dispatch does not grant access to another workspace's ID.
        graph[2]['agent_id'] = 'unavailable'
        self.request('/api/workflow-debug', dict(options, request_id=uuid4().hex, start_node_id='lookup'), status=404)

    def test_resubmitting_a_rerun_after_restart_recovers_its_result_exactly_once(self):
        nodes = [self.task('agent')]
        source = self.execute(nodes)['request_id']
        payload = dict(mode='workflow', request_id='same-retry', nodes=nodes, rerun_of=source,
                       start_node_id='agent', history_id='draft', name='')
        self.request('/api/workflow-debug', payload, status=202)
        first = self.wait('same-retry', 'SUCCEEDED')
        self.restart()
        with patch.object(Runtime, 'submit') as submit:
            self.assertEqual(self.request('/api/workflow-debug', payload, status=202), first)
            self.request('/api/workflow-debug', dict(payload, nodes=[self.task('agent', goal='变更')]), status=409)
            submit.assert_not_called()
        self.assertEqual(len(self.page()['executions']), 2)

    def test_retry_of_a_partial_failure_does_not_expand_the_run_to_other_branches(self):
        graph = [self.task('start'), self.task('child', 'start', goal='{{nodes.start.citations[7].quote}}'),
                 self.task('island')]
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            failed = self.execute(graph, start_node_id='start', expected='FAILED')
            self.assertEqual(failed['failed_node_id'], 'child')
            graph[1]['goal'] = '修订子节点'
            resumed = self.execute(graph, retry_of=failed['request_id'])
            self.assertEqual([call.args[1].goal for call in submit.call_args_list], ['start', '修订子节点'])
        record = self.detail(resumed['request_id'])
        self.assertEqual(record['start_node_id'], 'start')
        self.assertTrue(record['nodes']['start']['reused'])
        self.assertEqual(record['nodes']['island']['status'], 'BLOCKED')

    def test_retry_does_not_report_success_after_the_failed_node_is_disconnected(self):
        graph = [self.task('start'), self.task('child', 'start', goal='{{nodes.start.citations[7].quote}}')]
        failed = self.execute(graph, start_node_id='start', expected='FAILED')
        self.assertEqual(failed['failed_node_id'], 'child')
        # The previous start path no longer reaches child. A retry must neither
        # silently skip the failure nor run the newly connected, unrelated node.
        graph = [self.task('start'), self.task('child'), self.task('other', 'start')]
        with patch.object(Runtime, 'submit') as submit:
            self.request('/api/workflow-debug', dict(mode='workflow', nodes=graph,
                         request_id=uuid4().hex, retry_of=failed['request_id']), status=409)
            submit.assert_not_called()
        self.assertEqual(len(self.page()['executions']), 1)
        corrected = self.execute(graph, start_node_id='child', rerun_of=failed['request_id'])
        self.assertEqual(corrected['order'], ['child'])

    def test_rerunning_gate_recalculates_route_and_merge_without_mutating_the_original(self):
        self.publish('graphite 达标')
        original = self.execute(self.branch())
        changed = self.execute(self.branch('未通过'), rerun_of=original['request_id'], start_node_id='gate')
        self.assertTrue(changed['nodes']['lookup']['reused'])
        self.assertFalse(changed['nodes']['gate']['output']['matched'])
        self.assertEqual(changed['nodes']['yes']['status'], 'SKIPPED')
        self.assertEqual([row['node_id'] for row in changed['nodes']['join']['inputs']], ['no'])
        first = self.detail(original['request_id'])
        self.assertTrue(first['nodes']['gate']['output']['matched'])
        self.assertEqual([row['node_id'] for row in first['nodes']['join']['inputs']], ['yes'])
        self.assertEqual(len(self.page()['executions']), 2)

    def test_historical_if_cache_forwards_the_original_artifact_and_respects_the_unselected_port(self):
        self.publish('graphite 达标')
        graph = self.branch()
        source = self.execute(graph)
        self.restart()
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            active = self.execute(graph, rerun_of=source['request_id'], start_node_id='yes')['nodes']
            self.assertTrue(active['gate']['reused'])
            self.assertEqual(active['yes']['inputs'], source['nodes']['yes']['inputs'])
            self.assertFalse(active['yes']['reused'])
            self.assertEqual(submit.call_count, 2)
            submit.reset_mock()
            inactive = self.execute(graph, rerun_of=source['request_id'], start_node_id='no')['nodes']
            self.assertEqual(inactive['no']['status'], 'SKIPPED')
            self.assertEqual(inactive['no']['inputs'], [])
            self.assertNotIn('no', [call.args[1].goal for call in submit.call_args_list])
            self.assertEqual([i['node_id'] for i in inactive['join']['inputs']], ['yes'])

    def test_old_agent_versions_are_replayable_but_cannot_silently_run_the_latest_profile(self):
        graph = [self.task('parent'), self.task('child', 'parent')]
        source = self.execute(graph)['request_id']
        self.agent = self.app.save_agent(dict(self.profile, revision=1, prompt='改版'), self.agent['id'])
        self.assertEqual(self.detail(source)['definition']['nodes'][0]['agent_revision'], 1)
        payload = dict(mode='workflow', request_id='stale', nodes=graph, rerun_of=source, start_node_id='child')
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            self.request('/api/workflow-debug', payload, status=409)
            submit.assert_not_called()
            latest = self.execute([self.task('parent'), self.task('child', 'parent')],
                                  rerun_of=source, start_node_id='child')
            self.assertEqual(submit.call_count, 2)
        self.assertFalse(latest['nodes']['parent']['reused'])

    def test_withdrawal_redacts_historical_data_and_ineligible_cached_inputs_are_recomputed(self):
        secret = 'withdrawn-secret-value'
        ref = self.publish('graphite ' + secret)
        nodes = [search('graphite'), gate('{{nodes.lookup.content}}'),
                 self.task('report', 'gate', input_ports={'gate': 'true'}, goal='处理 {{nodes.lookup.content}}')]
        source = self.execute(nodes)['request_id']
        self.assertIn(secret, self.detail(source)['nodes']['report']['resolved_goal'])
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        self.restart()
        hidden = self.detail(source)
        self.assertTrue(hidden['output_unavailable'])
        self.assertEqual(hidden['status'], 'SUCCEEDED')
        self.assertTrue(all(row['output'] is None and not row['inputs'] for row in hidden['nodes'].values()))
        self.assertEqual(hidden['nodes']['report']['input_ids'], ['gate'])
        self.assertNotIn(secret, str(hidden))
        self.assertNotIn(secret, str(self.page()))
        nodes[1] = gate('达标')
        rerun = self.execute(nodes, start_node_id='gate', rerun_of=source)
        self.assertNotIn(secret, str(rerun))
        self.assertFalse(rerun['nodes']['lookup']['reused'])
        self.assertEqual(rerun['nodes']['lookup']['output']['count'], 0)
        self.assertEqual(rerun['nodes']['report']['status'], 'SKIPPED')

    def test_failure_retry_and_cancellation_keep_independent_snapshots_and_terminal_order(self):
        graph = [search('none'), self.task('agent', 'lookup', goal='{{nodes.lookup.items[1].title}}'),
                 self.task('child', 'agent')]
        failed = self.execute(graph, expected='FAILED')['request_id']
        graph[1]['goal'] = '修复后重跑'
        retry = self.execute(graph, retry_of=failed)['request_id']
        entered, release = Event(), Event()
        original = Runtime.run

        def pause(*args, **kwargs):
            entered.set()
            if not release.wait(10):
                raise TimeoutError('test unexpectedly left an active worker')
            return original(*args, **kwargs)

        payload = dict(mode='workflow', nodes=graph, request_id='stopped')
        with patch.object(Runtime, 'run', autospec=True, side_effect=pause):
            try:
                self.request('/api/workflow-debug', payload, status=202)
                self.assertTrue(entered.wait(5))
                self.request('/api/workflow-debug', dict(payload, request_id='premature', rerun_of='stopped',
                                                         start_node_id='agent'), status=409)
                self.request('/api/workflow-debug/stopped/cancel', {})
            finally:
                release.set()
            self.wait('stopped', 'CANCELLED')
        self.restart()
        self.assertEqual([x['status'] for x in self.page()['executions']], ['CANCELLED', 'SUCCEEDED', 'FAILED'])
        first = self.detail(failed)
        self.assertEqual(first['order'], ['lookup', 'agent'])
        self.assertEqual(first['failed_node_id'], 'agent')
        self.assertIn('items[1]', first['nodes']['agent']['error'])
        self.assertEqual(first['nodes']['child']['status'], 'BLOCKED')
        second = self.detail(retry)
        self.assertEqual(second['retry_of'], failed)
        self.assertTrue(second['nodes']['lookup']['reused'])
        last = self.detail('stopped')
        self.assertEqual(last['order'], ['lookup', 'agent'])
        self.assertEqual(last['nodes']['agent']['status'], 'CANCELLED')
        self.assertEqual(last['nodes']['child']['status'], 'CANCELLED')

    def test_draft_history_cursor_binding_and_deletion_remain_scoped_after_restart(self):
        nodes = [search('quartz')]
        draft = 'history-' + uuid4().hex
        older, newer = [self.execute(nodes, history_id=draft)['request_id'] for _ in range(2)]
        unrelated = self.execute(nodes, history_id='other')['request_id']
        first = self.page(source='canvas', history_id=draft, limit=1)
        self.assertEqual([e['request_id'] for e in first['executions']], [newer])
        self.assertTrue(first['next_cursor'])
        self.request('/api/workflow-executions?' + urlencode(dict(history_id='other', limit=1,
                                                                  cursor=first['next_cursor'])), status=400)
        second = self.page(history_id=draft, limit=1, cursor=first['next_cursor'])
        self.assertEqual([e['request_id'] for e in second['executions']], [older])
        self.assertIsNone(second['next_cursor'])

        saved = self.app.workflows().save(dict(name='草稿保存', description='', revision=0, nodes=nodes))
        association = dict(history_id=draft, workflow_id=saved['id'])
        self.assertEqual(self.request('/api/workflow-executions/bind', association)['bound'], 2)
        self.assertEqual([e['request_id'] for e in self.page(workflow_id=saved['id'])['executions']], [newer, older])
        self.assertFalse(self.detail(unrelated)['workflow_id'])
        self.assertTrue(self.request('/api/workflow-executions/' + older + '/delete', {})['deleted'])
        self.detail(older, status=404)
        self.request('/api/workflow-debug', dict(mode='workflow', nodes=nodes, request_id='gone',
                                                 rerun_of=older, start_node_id='lookup'), status=404)
        self.restart()
        self.detail(older, status=404)
        self.assertEqual([e['request_id'] for e in self.page(workflow_id=saved['id'])['executions']], [newer])
        self.assertEqual(self.detail(newer)['workflow_id'], saved['id'])
        self.assertEqual(len(self.page()['executions']), 2)

    def test_rejected_binding_does_not_change_the_draft_inherited_by_a_retry(self):
        nodes = [search('empty'), gate('{{nodes.lookup.items[0].title}}')]
        failed = self.execute(nodes, history_id='draft', expected='FAILED')
        association = dict(history_id='draft', workflow_id='missing-flow')
        self.request('/api/workflow-executions/bind', association, status=404)
        nodes[1] = gate('通过')
        retry = self.execute(nodes, retry_of=failed['request_id'])
        record = self.detail(retry['request_id'])
        self.assertIsNone(record['workflow_id'])
        self.assertEqual(record['history_id'], 'draft')

    def test_listing_detail_binding_rerun_and_deletion_require_the_original_scope(self):
        nodes = [search('private')]
        identity = self.execute(nodes, name='我的测试', history_id='draft')['request_id']
        page = '/api/workflow-executions'
        detail = page + '/' + identity
        action = dict(mode='workflow', nodes=nodes, request_id='other-attempt', rerun_of=identity,
                      start_node_id='lookup')
        for path, body in [(page, None), (detail, None), (detail + '/delete', {}), (page + '/bind', {}),
                           ('/api/workflow-debug', action)]:
            self.request(path, body, token=False, status=403)
        other = copy(self.app)
        other.principal = 'someone-else'
        other_tenant = Application(self.folder, tenant='other-tenant')
        self.addCleanup(other_tenant.close)
        space = self.app.workspaces.save(dict(name='外部', business='收货', scenario='到货', description='', revision=0))
        for scope in ({'app': other}, {'app': other_tenant}, {'space': space['id']}):
            self.assertEqual(self.request(page, **scope)['executions'], [])
            self.request(detail, **scope, status=404)
            self.request(detail + '/delete', {}, **scope, status=404)
            self.request('/api/workflow-debug', action, **scope, status=404)
        saved = self.app.workflows().save(dict(name='草稿保存', description='', revision=0, nodes=nodes))
        association = dict(history_id='draft', workflow_id=saved['id'])
        self.assertEqual(self.request(page + '/bind', association, app=other)['bound'], 0)
        self.assertFalse(self.detail(identity)['workflow_id'])
        self.assertEqual(self.detail(identity)['name'], '我的测试')

    def test_retention_is_per_scope_and_eviction_prevents_rerunning_a_live_cached_snapshot(self):
        graph = [search('empty')]
        original = self.execute(graph)['request_id']
        other = copy(self.app)
        other.principal = 'someone-else'
        self.request('/api/workflow-debug', dict(mode='workflow', nodes=graph, request_id=original),
                     app=other, status=202)
        self.wait(original, 'SUCCEEDED', app=other)
        with patch('agent_framework.workflow_execution_history.RETENTION', 2):
            retained = [self.execute(graph)['request_id'] for _ in range(2)]
        self.assertEqual([e['request_id'] for e in self.page()['executions']], retained[::-1])
        self.detail(original, status=404)
        self.request('/api/workflow-debug', dict(mode='workflow', nodes=graph, request_id='too-old',
                                                 start_node_id='lookup', rerun_of=original), status=404)
        self.assertEqual(self.detail(original, app=other)['request_id'], original)

    def test_single_node_execution_is_ephemeral_and_malformed_reruns_never_dispatch(self):
        graph = [self.task('first')]
        self.request('/api/workflow-debug', dict(request_id='single', nodes=graph, target_id='first'), status=202)
        self.wait('single', 'SUCCEEDED')
        self.assertEqual(self.page()['executions'], [])
        self.detail('single', status=404)
        source = self.execute(graph)['request_id']
        base = dict(mode='workflow', request_id='invalid', nodes=graph, start_node_id='first', rerun_of=source)
        with patch.object(Runtime, 'submit') as submit:
            for override in (dict(start_node_id='missing'), dict(retry_of=source), dict(grant=True),
                             dict(outputs={'first': 'forged'}), dict(workflow_revision='bad'),
                             dict(positions={'other': {'x': 1, 'y': 2}}),
                             dict(positions={'first': {'x': 1, 'y': 2, 'extra': 'invalid'}})):
                with self.subTest(override=override):
                    self.request('/api/workflow-debug', base | override, status=400)
            self.request('/api/workflow-debug', {k: v for k, v in base.items() if k != 'start_node_id'}, status=400)
            self.request('/api/workflow-debug', dict(base, nodes=[self.task('new')], start_node_id='new'), status=409)
            submit.assert_not_called()
        for query in ('limit=1&limit=3', 'limit=0', 'limit=101', 'source=other', 'principal=other',
                      'workflow_id=a&history_id=b', 'history_id='):
            with self.subTest(query=query):
                self.request('/api/workflow-executions?' + query, status=400)
        self.assertEqual(len(self.page()['executions']), 1)


if __name__ == '__main__':
    unittest.main()
