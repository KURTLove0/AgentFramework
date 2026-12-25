"""HTTP checks for independent, versioned test-set runs on the canvas."""
from copy import copy
from threading import Event
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import uuid4

from agent_framework.runtime import Runtime
from agent_framework.web import Application

if __package__:
    from . import verify_workflow_pin_sets as sets
else:
    import verify_workflow_pin_sets as sets


pins = sets.pins


class WorkflowBatchTests(unittest.TestCase):
    # Share the isolated HTTP server and mock agent fixtures without running the
    # individual pin and test-set suites twice.
    harness = sets.WorkflowPinSetTests
    setUp = harness.setUp
    open_app = harness.open_app
    restart = harness.restart
    request = harness.request
    wait = harness.wait
    task = harness.task
    publish = harness.publish
    detail = harness.detail
    execute = harness.execute
    listing = harness.listing
    state = harness.state
    pin = harness.pin
    edit = harness.edit
    unpin = harness.unpin
    save = harness.save
    apply = harness.apply

    def body(self, graph, group, batch='batch-1'):
        return dict(self.scope, mode='workflow', request_id=uuid4().hex, nodes=graph,
                    test_set=dict(id=group['id'], version=group['version'], batch_id=batch))

    def run_set(self, body, group, expected='SUCCEEDED'):
        info = dict(body['test_set'], name=group['name'])
        accepted = self.request(pins.DEBUG, body, status=202)
        self.assertEqual(accepted['test_set'], info)
        result = self.wait(body['request_id'], expected)
        self.assertEqual(result['test_set'], info)
        self.assertEqual(result['session_id'], body['request_id'])
        self.assertNotIn('history_error', result)
        return result

    def test_sets_follow_distinct_branches_and_record_inputs_path_outputs_and_timings(self):
        graph = [pins.search('empty'), pins.gate('达标'),
                 self.task('yes', 'gate', input_ports={'gate': 'true'}, goal='通过 {{nodes.gate.content}}'),
                 self.task('no', 'gate', input_ports={'gate': 'false'}, goal='复核 {{nodes.gate.content}}'),
                 dict(id='join', name='汇合', type='merge', depends_on=['yes', 'no'], join='any')]
        saved = self.app.workflows().save(dict(name='审核', description='', revision=0, nodes=graph))
        self.scope = dict(workflow_id=saved['id'])
        lookup = self.edit(self.pin(self.execute(graph, 'lookup'), 'lookup'), content='达标材料')
        good = self.save('常规', graph, lookup)
        lookup = self.edit(lookup, content='缺少材料')
        bad = self.save('补件', graph, lookup)
        # The editor has unsaved changes, including a terminal pin absent from both sets.
        lookup = self.edit(lookup, content='画布未保存的值')
        self.pin(self.execute(graph, 'join', pinned=pins.refs(lookup)), 'join')
        before = self.listing()
        with patch('agent_framework.workflow_debug.retrieve') as retrieve, \
                patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            for group, active, skipped, goal in ((good, 'yes', 'no', '通过 达标材料'),
                                                 (bad, 'no', 'yes', '复核 缺少材料')):
                result = self.run_set(self.body(graph, group), group)
                rows = result['nodes']
                self.assertTrue(rows['lookup']['pinned'])
                self.assertEqual(rows['lookup']['duration_ms'], 0)
                self.assertEqual(rows['gate']['routing']['matched'], active == 'yes')
                self.assertEqual(rows[skipped]['status'], 'SKIPPED')
                self.assertEqual(rows[active]['resolved_goal'], goal)
                self.assertFalse(any(row['reused'] for row in rows.values()))
                self.assertEqual(rows['join']['inputs'], [dict(node_id=active, artifact=rows[active]['output'])])
                record = self.detail(result['request_id'])
                self.assertEqual(record['test_set'], result['test_set'])
                self.assertEqual(record['nodes']['join']['input_ids'], [active])
                self.assertEqual(record['nodes']['join']['output'], rows['join']['output'])
                self.assertEqual(record['duration_ms'], result['duration_ms'])
                self.assertEqual(record['nodes'][active]['duration_ms'], rows[active]['duration_ms'])
                self.assertNotIn('画布未保存的值', str(record))
                self.assertEqual(self.listing(), before)
            self.assertEqual(submit.call_count, 2)
            retrieve.assert_not_called()
        self.assertFalse(self.app.flow_runs())
        self.assertFalse(self.app.accessible_run_states())
        self.restart()
        page = self.request('/api/workflow-executions?' + urlencode(self.scope))
        self.assertEqual([r['test_set']['name'] for r in page['executions']], ['补件', '常规'])
        self.assertNotIn('达标材料', str(page))
        self.assertEqual(self.listing(), before)

    def test_failed_group_does_not_poison_next_run_or_opt_historical_rerun_into_fixtures(self):
        graph = [pins.search('empty'), self.task('target', 'lookup', goal='{{nodes.lookup.items[0].title}}')]
        pin = self.pin(self.execute(graph, 'lookup'), 'lookup')
        empty = self.save('无结果', graph, pin)
        pin = self.edit(pin, items=[dict(title='样本')])
        full = self.save('有结果', graph, pin)
        self.unpin(pin)
        failed = self.run_set(self.body(graph, empty), empty, 'FAILED')
        self.assertEqual(failed['failed_node_id'], 'target')
        self.assertTrue(failed['nodes']['target']['error'])
        body = self.body(graph, full)
        success = self.run_set(body, full)
        self.assertEqual(success['nodes']['target']['resolved_goal'], '样本')
        self.request(sets.SETS+'/delete', self.scope | sets.key(full))
        self.restart()
        with patch.object(Runtime, 'submit') as submit:
            # Recover a lost response from the history snapshot even if the group was deleted.
            self.assertEqual(self.request(pins.DEBUG, body, status=202), success)
            self.request(pins.DEBUG, dict(body, test_set=dict(body['test_set'], batch_id='other')), status=409)
            self.request(pins.DEBUG, self.body(graph, full), status=404)
            self.assertEqual(self.detail(body['request_id'])['test_set'], success['test_set'])
            live = self.execute(graph, rerun_of=body['request_id'], start_node_id='target', expected='FAILED')
            self.assertNotIn('test_set', live)
            self.assertFalse(live['nodes']['lookup'].get('pinned'))
            submit.assert_not_called()
        self.assertFalse(self.listing()['pins'])

    def test_running_group_survives_concurrent_switch_and_overwrite_but_stale_submissions_fail(self):
        graph = [self.task('a'), self.task('b'), self.task('end', 'a', 'b')]
        a = self.edit(self.pin(self.execute(graph, 'a'), 'a'), content='A')
        b = self.edit(self.pin(self.execute(graph, 'b'), 'b'), content='B')
        first = self.save('甲', graph, a, b)
        b = self.edit(b, content='C')
        second = self.save('乙', graph, a, b)
        body = self.body(graph, first)
        started, resume = Event(), Event()
        submit = Runtime.submit

        def pause(*args, **kwargs):
            started.set()
            self.assertTrue(resume.wait(10))
            return submit(*args, **kwargs)

        with patch.object(Runtime, 'submit', autospec=True, side_effect=pause):
            self.request(pins.DEBUG, body, status=202)
            try:
                self.assertTrue(started.wait(5))
                current = self.apply(second, graph, a, b)
                payload = self.state(graph, *current.values()) | sets.key(first)
                after = self.request(sets.SETS, dict(payload, name='已覆盖'))
            finally:
                resume.set()
            result = self.wait(body['request_id'], 'SUCCEEDED')
        self.assertEqual(result['test_set']['name'], '甲')
        self.assertEqual([i['artifact']['content'] for i in result['nodes']['end']['inputs']], ['A', 'B'])
        self.assertNotEqual(result['nodes']['a']['pin_version'], result['nodes']['b']['pin_version'])
        self.request(pins.DEBUG, self.body(graph, first), status=409)
        updated = sets.by_name(after, '已覆盖')
        rerun = self.run_set(self.body(graph, updated, 'batch-2'), updated)
        self.assertEqual(rerun['nodes']['b']['output']['content'], 'C')
        self.assertEqual(self.listing(), after)

    def test_stopping_a_group_persists_partial_timings_and_does_not_cancel_the_next_group(self):
        graph = [self.task('seed'), pins.search('empty', 'lookup', 'seed'), self.task('end', 'lookup')]
        lookup = self.pin(self.execute(graph, 'lookup'), 'lookup')
        first = self.save('中止', graph, lookup)
        lookup = self.edit(lookup, content='另一组')
        second = self.save('继续', graph, lookup)
        before = self.listing()
        body = self.body(graph, first)
        started, resume = Event(), Event()

        def pause(*args, **kwargs):
            started.set()
            self.assertTrue(resume.wait(10))
            raise ValueError('调试已停止')

        with patch('agent_framework.workflow_debug._agent', side_effect=pause) as agent:
            self.request(pins.DEBUG, body, status=202)
            try:
                self.assertTrue(started.wait(5))
                progress = self.request(pins.DEBUG+'/'+body['request_id']+'/cancel', {})
                self.assertEqual(progress['nodes']['seed']['status'], 'BLOCKED')
                self.assertTrue(progress['nodes']['lookup']['pinned'])
                self.assertEqual(progress['nodes']['end']['status'], 'RUNNING')
            finally:
                resume.set()
            stopped = self.wait(body['request_id'], 'CANCELLED')
            agent.assert_called_once()
        self.run_set(self.body(graph, second), second)
        self.restart()
        record = self.detail(body['request_id'])
        self.assertEqual(record['test_set']['name'], '中止')
        self.assertEqual(record['nodes']['end']['status'], 'CANCELLED')
        self.assertEqual(record['nodes']['end']['duration_ms'], stopped['nodes']['end']['duration_ms'])
        self.assertEqual(self.listing(), before)

    def test_rejects_unsafe_or_ambiguous_batch_requests_without_starting_nodes(self):
        graph = [self.task('a'), self.task('b', 'a')]
        pin = self.pin(self.execute(graph, 'a'), 'a')
        group = self.save('样本', graph, pin)
        body = self.body(graph, group)
        ref = body['test_set']
        with patch.object(Runtime, 'submit') as submit:
            for override in (dict(mode='node', target_id='a'), dict(workflow_id='other'), dict(pinned={}),
                             dict(retry_of='old'), dict(rerun_of='old', start_node_id='a'),
                             dict(start_node_id='b'), dict(session_id='old')):
                self.request(pins.DEBUG, body | override, status=400)
            self.request(pins.DEBUG, {k: v for k, v in body.items() if k != 'history_id'}, status=400)
            for bad in (None, [], {}, sets.key(group), dict(ref, id=[]), dict(ref, batch_id='invalid id'),
                        dict(ref, version=None), dict(ref, output={'content': 'forged'}), dict(ref, name='伪造')):
                self.request(pins.DEBUG, dict(body, test_set=bad), status=400)
            for wrong in ([self.task('b')], [pins.search('empty', 'a')], [dict(graph[0], agent_id='other')]):
                self.request(pins.DEBUG, dict(body, nodes=wrong), status=409)
            submit.assert_not_called()
        self.assertFalse(self.request()['executions'])
        self.assertEqual(self.listing(), dict(pins=[pin], sets=[group]))

    def test_batch_uses_the_original_principal_workspace_and_provenance_even_after_pin_removal(self):
        ref = self.publish('iridium private-text')
        graph = [pins.search('iridium'), self.task('report', 'lookup', goal='{{nodes.lookup.content}}')]
        pin = self.edit(self.pin(self.execute(graph, 'lookup'), 'lookup'), citations=[], content='secret')
        group = self.save('审阅', graph, pin)
        self.unpin(pin)
        body = self.body(graph, group)
        other = copy(self.app)
        other.principal = 'another-user'
        tenant = Application(self.folder, tenant='other-tenant')
        self.addCleanup(tenant.close)
        space = self.app.workspaces.save(dict(name='另一空间', business='验证', scenario='检查',
                                              description='', revision=0))
        self.request(pins.DEBUG, body, token=False, status=403)
        self.request(pins.DEBUG, dict(body, history_id='another-canvas'), status=404)
        for options in ({'app': other}, {'app': tenant}, {'space': space['id']}):
            self.request(pins.DEBUG, body, **options, status=404)
        result = self.run_set(body, group)
        self.assertEqual(result['nodes']['report']['resolved_goal'], 'secret')
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        self.request(pins.DEBUG, self.body(graph, group), status=403)
        for view in (self.request(pins.DEBUG+'/'+body['request_id']), self.detail(body['request_id'])):
            self.assertNotIn('secret', str(view))
            self.assertTrue(view['nodes']['report']['output_unavailable'])
            self.assertEqual(view['test_set'], result['test_set'])
