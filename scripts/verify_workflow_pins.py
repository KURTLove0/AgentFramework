"""Verify debug-only output fixtures through the same scoped HTTP surface as the editor."""
from copy import copy
from threading import Event
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import uuid4

from agent_framework.runtime import Runtime
from agent_framework.web import Application

if __package__:
    from . import verify_workflow_execution_history as history
    from .verify_workflow_debug import gate, search
else:
    import verify_workflow_execution_history as history
    from verify_workflow_debug import gate, search


PINS = '/api/workflow-pins'
DEBUG = '/api/workflow-debug'


def refs(*pins):
    return {pin['node_id']: pin['version'] for pin in pins}


class WorkflowPinsTests(unittest.TestCase):
    # Share the offline HTTP harness without inheriting the history test cases.
    open_app = history.WorkflowExecutionHistoryTests.open_app
    restart = history.WorkflowExecutionHistoryTests.restart
    request = history.WorkflowExecutionHistoryTests.request
    wait = history.WorkflowExecutionHistoryTests.wait
    task = history.WorkflowExecutionHistoryTests.task
    publish = history.WorkflowExecutionHistoryTests.publish
    detail = history.WorkflowExecutionHistoryTests.detail

    def setUp(self):
        history.WorkflowExecutionHistoryTests.setUp(self)
        self.scope = dict(history_id='draft-' + uuid4().hex)

    def execute(self, nodes, target=None, *, expected='SUCCEEDED', **options):
        mode = dict(target_id=target) if target else dict(mode='workflow')
        body = dict(nodes=nodes, request_id=uuid4().hex, **mode, **self.scope, **options)
        self.request(DEBUG, body, status=202)
        return self.wait(body['request_id'], expected)

    def listed(self, **options):
        return self.request(PINS + '?' + urlencode(self.scope), **options)['pins']

    def pin(self, execution, key):
        pin = self.request(PINS, dict(self.scope, node_id=key, request_id=execution['request_id']))
        self.assertEqual(pin['node_id'], key)
        self.assertEqual(pin['output'], execution['nodes'][key]['output'])
        self.assertFalse(pin['edited'])
        self.assertFalse(pin['output_unavailable'])
        self.assertIsInstance(pin['version'], str)
        return pin

    def edit(self, pin, **values):
        output = {**pin['output'], **values}
        updated = self.request(PINS, dict(self.scope, node_id=pin['node_id'], version=pin['version'], output=output))
        self.assertEqual(updated['output'], output)
        self.assertTrue(updated['edited'])
        self.assertNotEqual(updated['version'], pin['version'])
        return updated

    def unpin(self, pin):
        data = dict(self.scope, node_id=pin['node_id'], version=pin['version'])
        self.assertTrue(self.request(PINS + '/delete', data)['deleted'])

    def assert_pinned(self, row, pin):
        self.assertEqual(row['status'], 'SUCCEEDED')
        self.assertTrue(row['pinned'])
        self.assertFalse(row['reused'])
        self.assertEqual(row['duration_ms'], 0)
        self.assertEqual(row['inputs'], [])
        self.assertEqual(row['output'], pin['output'])

    def test_edit_agent_pin_cuts_ancestor_work_and_changes_real_downstream_input(self):
        graph = [self.task('prepare'), self.task('middle', 'prepare'),
                 self.task('finish', 'middle', goal='分析 {{nodes.middle.content}}')]
        original = self.execute(graph, 'middle')
        first = self.pin(original, 'middle')
        self.assertEqual(first['kind'], 'agent')
        pin = self.edit(first, content='测试样本 {{nodes.prepare.content}}')
        self.assertEqual(self.listed(), [pin])
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            # A fresh debug session cannot fall back to cached ancestors.
            rows = self.execute(graph, 'finish', pinned=refs(pin))['nodes']
            self.assertEqual(rows['prepare']['status'], 'BLOCKED')
            self.assert_pinned(rows['middle'], pin)
            self.assertEqual(rows['finish']['inputs'], [dict(node_id='middle', artifact=pin['output'])])
            self.assertEqual(rows['finish']['resolved_goal'], '分析 测试样本 {{nodes.prepare.content}}')
            submit.assert_called_once()
            task = submit.call_args.args[1]
            self.assertEqual(task.workflow_inputs[0]['artifact'], pin['output'])
            self.assertEqual(task.goal, rows['finish']['resolved_goal'])
            self.assertFalse(submit.call_args.kwargs['grant'])
            submit.reset_mock()
            fixed = self.execute(graph, 'middle', pinned=refs(pin))
            self.assert_pinned(fixed['nodes']['middle'], pin)
            submit.assert_not_called()
        self.assertEqual(self.request(DEBUG+'/'+original['request_id']), original)
        self.assertEqual(self.app.accessible_run_states(), [])
        self.assertEqual(self.app.flow_runs(), [])

    def test_pin_edits_and_removal_invalidate_session_descendants_and_history_reuse(self):
        graph = [self.task('start'), self.task('middle', 'start', goal='中间 {{nodes.start.content}}'),
                 self.task('end', 'middle', goal='交付 {{nodes.middle.content}}')]
        first = self.pin(self.execute(graph, 'start'), 'start')
        changed = self.edit(first, content='one-fixture')
        whole = self.execute(graph, pinned=refs(changed))
        self.assertEqual(whole['nodes']['middle']['resolved_goal'], '中间 one-fixture')
        second = self.edit(changed, content='another-fixture')
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            preview = self.execute(graph, 'end', session_id=whole['session_id'], pinned=refs(second))
            self.assertEqual(submit.call_count, 2)
            self.assertIn('another-fixture', preview['nodes']['end']['resolved_goal'])
            self.assertNotIn('one-fixture', str(preview))
            self.unpin(second)
            self.assertEqual(self.listed(), [])
            submit.reset_mock()
            restored = self.execute(graph, 'end', session_id=whole['session_id'])
            self.assertEqual(submit.call_count, 3)
            self.assertNotIn('fixture', str(restored))
            submit.reset_mock()
            rerun = self.execute(graph, rerun_of=whole['request_id'], start_node_id='end')
            self.assertEqual(submit.call_count, 3)
            self.assertNotIn('fixture', str(rerun))
        frozen = self.detail(whole['request_id'])
        self.assert_pinned(frozen['nodes']['start'], changed)
        self.assertEqual(frozen['nodes']['middle']['resolved_goal'], '中间 one-fixture')

    def test_retrieval_pin_supplies_nested_fields_and_condition_without_another_search(self):
        self.publish('mercury 待复核')
        graph = [search('mercury'), gate('通过'),
                 self.task('report', 'gate', input_ports={'gate': 'true'},
                           goal='核对 {{nodes.gate.items[0].title}} 与 {{nodes.lookup.content}}')]
        pin = self.pin(self.execute(graph, 'lookup'), 'lookup')
        item = dict(pin['output']['items'][0], title='改后标题', content='通过')
        updated = self.edit(pin, items=[item], content='通过')
        with patch('agent_framework.workflow_debug.retrieve') as retrieve:
            rows = self.execute(graph, 'report', pinned=refs(updated))['nodes']
            retrieve.assert_not_called()
        self.assert_pinned(rows['lookup'], updated)
        self.assertTrue(rows['gate']['routing']['matched'])
        self.assertEqual(rows['report']['resolved_goal'], '核对 改后标题 与 通过')

    def test_pin_bypasses_stale_profiles_but_unpin_requires_explicit_version_review(self):
        graph = [self.task('upstream'), self.task('middle', 'upstream'),
                 search('搜索 {{nodes.middle.content}}', 'lookup', 'middle')]
        pin = self.pin(self.execute(graph, 'middle'), 'middle')
        self.app.save_agent(dict(self.profile, revision=1, prompt='新版'), self.agent['id'])
        with patch('agent_framework.workflows.AgentCompiler.compile', side_effect=AssertionError('bypassed profile')):
            rows = self.execute(graph, 'lookup', pinned=refs(pin))['nodes']
            self.assertEqual(rows['upstream']['status'], 'BLOCKED')
            self.assert_pinned(rows['middle'], pin)
        self.unpin(pin)
        self.request(DEBUG, dict(self.scope, nodes=graph, target_id='lookup',
                                 request_id='without-pin'), status=409)

    def test_pinned_answer_and_summary_supply_the_same_body_to_if_and_variables(self):
        graph = [self.task('lookup'), gate('通过'),
                 self.task('report', 'gate', input_ports={'gate': 'true'}, goal='核对 {{nodes.gate.content}}')]
        pin = self.pin(self.execute(graph, 'lookup'), 'lookup')
        for output in ({'answer': '答复通过'}, {'sections': {'summary': '汇总通过'}}):
            with self.subTest(output=output):
                pin = self.request(PINS, dict(self.scope, node_id='lookup', version=pin['version'], output=output))
                rows = self.execute(graph, 'report', pinned=refs(pin))['nodes']
                self.assert_pinned(rows['lookup'], pin)
                self.assertTrue(rows['gate']['routing']['matched'])
                self.assertEqual(rows['report']['resolved_goal'], '核对 ' + (output.get('answer') or output['sections']['summary']))

    def test_edited_if_routes_the_correct_port_and_merge_pin_cuts_both_paths(self):
        graph = [search('no-hits'), gate('通过'),
                 self.task('yes', 'gate', input_ports={'gate': 'true'}, goal='命中 {{nodes.gate.content}}'),
                 self.task('no', 'gate', input_ports={'gate': 'false'}),
                 dict(id='join', name='汇合', type='merge', depends_on=['yes', 'no'], join='any'),
                 self.task('report', 'join', goal='检查 {{nodes.join.content}}')]
        original = self.execute(graph, 'gate')
        gate_pin = self.pin(original, 'gate')
        self.assertFalse(gate_pin['output']['matched'])
        changed = self.edit(gate_pin, matched=True, content='固定数据')
        with patch('agent_framework.workflow_debug.retrieve') as retrieve:
            whole = self.execute(graph, pinned=refs(changed))
            retrieve.assert_not_called()
        rows = whole['nodes']
        self.assert_pinned(rows['gate'], changed)
        self.assertEqual(rows['lookup']['status'], 'BLOCKED')
        self.assertEqual(rows['yes']['resolved_goal'], '命中 固定数据')
        self.assertNotIn('matched', rows['yes']['inputs'][0]['artifact'])
        self.assertEqual(rows['no']['status'], 'SKIPPED')
        self.assertEqual([i['node_id'] for i in rows['join']['inputs']], ['yes'])
        merge_pin = self.edit(self.pin(whole, 'join'), content='固定汇总')
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            result = self.execute(graph, 'report', pinned=refs(merge_pin, changed))
            self.assertEqual([call.args[1].goal for call in submit.call_args_list], ['检查 固定汇总'])
            self.assert_pinned(result['nodes']['join'], merge_pin)

    def test_indirect_reference_across_pin_runs_only_the_explicitly_required_ancestor(self):
        graph = [self.task('needed'), self.task('transit', 'needed'), self.task('anchor', 'transit'),
                 self.task('report', 'anchor', goal='{{nodes.needed.content}} 和 {{nodes.anchor.content}}')]
        pin = self.edit(self.pin(self.execute(graph, 'anchor'), 'anchor'), content='已固定')
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            rows = self.execute(graph, 'report', pinned=refs(pin))['nodes']
            self.assertEqual([c.args[1].goal for c in submit.call_args_list],
                             ['needed', rows['needed']['output']['content'] + ' 和 已固定'])
        self.assertEqual(rows['transit']['status'], 'BLOCKED')
        self.assert_pinned(rows['anchor'], pin)

    def test_reconverged_fixture_prunes_gate_even_when_both_arms_also_take_another_input(self):
        graph = [self.task('lookup'), self.task('other'), gate('通过'),
                 dict(id='yes', name='是', type='merge', join='all', depends_on=['gate', 'other'],
                      input_ports={'gate': 'true'}),
                 dict(id='no', name='否', type='merge', join='all', depends_on=['gate', 'other'],
                      input_ports={'gate': 'false'}),
                 dict(id='join', name='汇合', type='merge', join='any', depends_on=['yes', 'no']),
                 self.task('report', 'join', goal='检查 {{nodes.join.content}}')]
        pin = self.edit(self.pin(self.execute(graph, 'join'), 'join'), content='固定汇总')
        for target in ('report', None):
            with self.subTest(target=target), patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
                result = self.execute(graph, target, pinned=refs(pin))
                self.assertEqual([call.args[1].goal for call in submit.call_args_list], ['检查 固定汇总'])
                self.assert_pinned(result['nodes']['join'], pin)
                for key in ('lookup', 'other', 'gate', 'yes', 'no'):
                    self.assertEqual(result['nodes'][key]['status'], 'BLOCKED')
                if target is None:
                    self.assertEqual(result['order'], ['join', 'report'])

    def test_pinned_input_and_independent_live_input_both_reach_join(self):
        graph = [self.task('prior'), self.task('left', 'prior'), self.task('right'),
                 dict(id='join', name='汇合', type='merge', depends_on=['left', 'right'], join='all')]
        left = self.edit(self.pin(self.execute(graph, 'left'), 'left'), content='固定左路')
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            rows = self.execute(graph, 'join', pinned=refs(left))['nodes']
            self.assertEqual([call.args[1].goal for call in submit.call_args_list], ['right'])
        self.assertEqual(rows['join']['output']['items'], [
            dict(node_id='left', content='固定左路'),
            dict(node_id='right', content=rows['right']['output']['content'])])

    def test_pinned_if_does_not_activate_both_pinned_outputs_at_a_merge(self):
        graph = [search('none'), gate('通行'),
                 self.task('yes', 'gate', input_ports={'gate': 'true'}),
                 self.task('no', 'gate', input_ports={'gate': 'false'}),
                 dict(id='join', name='汇合', type='merge', depends_on=['yes', 'no'], join='any')]
        original = self.execute(graph)
        branch = self.pin(original, 'gate')
        no = self.pin(original, 'no')
        branch = self.edit(branch, matched=True)
        yes = self.pin(self.execute(graph, 'yes', pinned=refs(branch)), 'yes')
        with patch.object(Runtime, 'submit') as submit:
            for active, skipped in ((yes, no), (no, yes)):
                rows = self.execute(graph, pinned=refs(branch, yes, no))['nodes']
                self.assert_pinned(rows[active['node_id']], active)
                self.assertEqual(rows[skipped['node_id']]['status'], 'SKIPPED')
                self.assertEqual([i['node_id'] for i in rows['join']['inputs']], [active['node_id']])
                branch = self.edit(branch, matched=not branch['output']['matched'])
            # The two alternate fixtures cannot both masquerade as live inputs
            # if the decision itself is subsequently unfrozen.
            self.unpin(branch)
            lookup = self.edit(self.pin(original, 'lookup'), content='通行')
            with patch('agent_framework.workflow_debug.retrieve') as retrieve:
                rows = self.execute(graph, pinned=refs(lookup, yes, no))['nodes']
                self.assertTrue(rows['gate']['routing']['matched'])
                self.assert_pinned(rows['yes'], yes)
                self.assertEqual(rows['no']['status'], 'SKIPPED')
                self.assertEqual([i['node_id'] for i in rows['join']['inputs']], ['yes'])
                retrieve.assert_not_called()
            submit.assert_not_called()

    def test_saved_specialist_alias_is_rebound_but_an_unrelated_agent_cannot_inherit_the_pin(self):
        draft = dict(id='draft-agent-new', name='助手', description='核对记录', prompt='整理手册',
                     source_agent_id=self.agent['id'], source_agent_revision=self.agent['revision'])
        nodes = [dict(self.task('draft'), agent_id=draft['id']), search('手册', 'lookup', 'draft')]
        source = self.execute(nodes, 'draft', agent_drafts=[draft])
        pin = self.pin(source, 'draft')
        saved = self.app.workflows().save(dict(name='专用节点', description='', revision=0, nodes=nodes,
                                               request_id=uuid4().hex, agent_drafts=[draft]))
        self.request('/api/workflow-executions/bind', dict(self.scope, workflow_id=saved['id']))
        self.assertEqual(self.listed(), [])
        self.scope = dict(workflow_id=saved['id'])
        bound, = self.listed()
        self.assertEqual(bound['agent_id'], saved['nodes'][0]['agent_id'])
        self.assertEqual(bound['version'], pin['version'])
        with patch.object(Runtime, 'submit') as submit:
            rows = self.execute(saved['nodes'], 'lookup', pinned=refs(bound))['nodes']
            self.assert_pinned(rows['draft'], bound)
            self.request(DEBUG, dict(self.scope, nodes=[self.task('draft')], target_id='draft',
                                     request_id='wrong-agent', pinned=refs(bound)), status=409)
            submit.assert_not_called()

    def test_bound_draft_survives_restart_and_is_never_used_by_formal_execution(self):
        graph = [search('nothing'), self.task('answer', 'lookup', goal='提取 {{nodes.lookup.content}}')]
        flows = self.app.workflows()
        before = self.execute(graph, 'lookup')
        pin = self.edit(self.pin(before, 'lookup'), content='pinned-only')
        saved = flows.save(dict(name='提交交付', description='', revision=0, nodes=graph))
        self.request('/api/workflow-executions/bind', dict(self.scope, workflow_id=saved['id']))
        self.restart()
        self.scope = dict(workflow_id=saved['id'])
        self.assertEqual(self.listed(), [pin])
        manual = self.execute(graph, pinned=refs(pin))
        self.assertEqual(manual['nodes']['answer']['resolved_goal'], '提取 pinned-only')
        flows = self.app.workflows()
        self.assertEqual(flows.get(saved['id'])['nodes'], graph)
        with self.assertRaises(ValueError):
            flows.start(saved['id'], dict(revision=1, pinned=refs(pin)))
        started = flows.start(saved['id'], dict(revision=1))
        live = flows.execute(started['id'])
        self.assertEqual(live['status'], 'SUCCEEDED', live['last_error'])
        self.assertEqual(live['nodes']['lookup']['output']['content'], '')
        self.assertNotIn('pinned-only', str(live))
        self.assertEqual(self.listed(), [pin])

    def test_withdrawal_redacts_edited_derived_pins_and_their_history(self):
        ref = self.publish('beryl private-source-value')
        graph = [search('beryl'), self.task('draft', 'lookup', goal='核对 {{nodes.lookup.content}}'),
                 self.task('review', 'draft', goal='{{nodes.draft.content}}')]
        original = self.execute(graph, 'draft')
        pin = self.edit(self.pin(original, 'draft'), content='private-edited-sample')
        run = self.execute(graph, pinned=refs(pin))
        self.assertIn('private-edited-sample', str(run))
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        self.restart()
        hidden = self.listed()
        self.assertTrue(hidden[0]['output_unavailable'])
        self.assertIsNone(hidden[0]['output'])
        self.assertNotIn('private-edited-sample', str(hidden))
        self.assertNotIn('private-edited-sample', str(self.detail(run['request_id'])))
        edit = dict(self.scope, node_id='draft', version=pin['version'], output=pin['output'])
        self.request(PINS, edit, status=403)
        with patch.object(Runtime, 'submit') as submit:
            self.request(DEBUG, dict(self.scope, nodes=graph, target_id='review', pinned=refs(pin),
                                     request_id='revoked'), status=403)
            submit.assert_not_called()
        self.unpin(pin)
        self.assertEqual(self.listed(), [])

    def test_source_withdrawal_during_a_run_hides_pinned_data_and_stops_the_next_agent(self):
        marker = 'pinned-sensitive-text'
        ref = self.publish('platinum ' + marker)
        graph = [search('platinum'), self.task('review', 'lookup', goal='{{nodes.lookup.content}}'),
                 self.task('next', 'review')]
        pin = self.pin(self.execute(graph, 'lookup'), 'lookup')
        entered, release, original = Event(), Event(), Runtime.run

        def hold(*args, **kwargs):
            entered.set()
            if not release.wait(10):
                raise TimeoutError('test did not unblock the running agent')
            return original(*args, **kwargs)

        with patch.object(Runtime, 'run', autospec=True, side_effect=hold):
            try:
                self.request(DEBUG, dict(self.scope, mode='workflow', request_id='active',
                                         nodes=graph, pinned=refs(pin)), status=202)
                self.assertTrue(entered.wait(5))
                self.assertIn(marker, str(self.request(DEBUG + '/active')))
                self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
                self.assertNotIn(marker, str(self.request(DEBUG + '/active')))
            finally:
                release.set()
            done = self.wait('active', 'FAILED')
        self.assertEqual(done['nodes']['next']['status'], 'BLOCKED')
        self.assertNotIn(marker, str(done))
        self.assertNotIn(marker, str(self.detail('active')))

    def test_scoped_requests_and_versions_cannot_be_forged_or_mixed(self):
        graph = [search('empty')]
        original = self.execute(graph, 'lookup')
        body = dict(self.scope, request_id=original['request_id'], node_id='lookup')
        pin = self.pin(original, 'lookup')
        listing = PINS + '?' + urlencode(self.scope)
        edit = dict(self.scope, node_id='lookup', version=pin['version'], output={'content': 'other'})
        delete = {k: v for k, v in edit.items() if k != 'output'}
        for path, data in ((listing, None), (PINS, body), (PINS, edit), (PINS+'/delete', delete)):
            self.request(path, data, token=False, status=403)
        attempt = dict(self.scope, request_id='foreign-use', target_id='lookup', nodes=graph, pinned=refs(pin))
        other = copy(self.app)
        other.principal = 'someone-else'
        tenant = Application(self.folder, tenant='other-tenant')
        self.addCleanup(tenant.close)
        space = self.app.workspaces.save(dict(name='另一空间', business='验证', scenario='检查',
                                              description='', revision=0))
        for scope in ({'app': other}, {'app': tenant}, {'space': space['id']}):
            self.assertEqual(self.listed(**scope), [])
            self.request(PINS, body, status=404, **scope)
            self.request(PINS, edit, status=404, **scope)
            self.request(PINS+'/delete', delete, status=404, **scope)
            self.request(DEBUG, attempt, status=404, **scope)
        self.request(PINS, dict(body, history_id='different'), status=404)
        self.request(DEBUG, dict(attempt, history_id='different'), status=404)
        self.assertEqual(self.listed(), [pin])

    def test_stale_edits_and_execution_references_do_not_replace_newer_pins(self):
        graph = [search('empty')]
        source = self.execute(graph)
        pin = self.pin(source, 'lookup')
        self.request(PINS, dict(self.scope, node_id='lookup', request_id=source['request_id']), status=409)
        updated = self.edit(pin, content='edited')
        stale = dict(self.scope, node_id='lookup', version=pin['version'])
        self.request(PINS, dict(stale, output=pin['output']), status=409)
        self.request(PINS+'/delete', stale, status=409)
        self.request(DEBUG, dict(self.scope, request_id='stale', target_id='lookup',
                                 nodes=graph, pinned=refs(pin)), status=409)
        self.assertEqual(self.listed(), [updated])
        self.unpin(updated)
        self.request(DEBUG, dict(self.scope, request_id='gone', target_id='lookup',
                                 nodes=graph, pinned=refs(updated)), status=404)

    def test_only_real_successes_are_pinnable_and_editing_cannot_forge_provenance(self):
        graph = [search('empty'), gate('yes'),
                 self.task('skip', 'gate', input_ports={'gate': 'true'}),
                 self.task('fail', 'gate', input_ports={'gate': 'false'}, goal='{{nodes.lookup.items[1].title}}')]
        source = self.execute(graph, expected='FAILED')
        self.assertEqual(source['nodes']['skip']['status'], 'SKIPPED')
        body = dict(self.scope, node_id='lookup', request_id=source['request_id'])
        self.request(PINS, dict(body, output={'content': 'injected'}), status=400)
        self.request(PINS, dict(body, node_id='skip'), status=409)
        self.request(PINS, dict(body, node_id='fail'), status=409)
        pin = self.pin(source, 'lookup')
        edit = dict(self.scope, node_id='lookup', version=pin['version'])
        nested = {}
        for _ in range(33):
            nested = {'nested': nested}
        for bad in ([], None, {}, 'bad', dict(content='a'*48001), dict(content='a\0b'), nested,
                    dict(payload=[{'__proto__': {}}]), dict(claims=[dict(evidence_ref='fake')]),
                    dict(workflow_sources=[]), dict(items=[dict(ref='forged')]),
                    dict(pin['output'], citations=[dict(asset_ref='forged', content_hash='0'*64)])):
            with self.subTest(value=str(bad)[:36]):
                self.request(PINS, dict(edit, output=bad), status=400)
        self.assertEqual(self.listed(), [pin])
        choice = self.pin(source, 'gate')
        self.request(PINS, dict(self.scope, node_id='gate', version=choice['version'],
                                output=dict(choice['output'], matched='false')), status=400)
        base = dict(request_id='invalid', nodes=graph, target_id='gate')
        saved = self.app.workflows().save(dict(name='测试工作流', description='', revision=0, nodes=graph))
        for values in (dict(pinned=refs(pin)), dict(self.scope, pinned=[pin]),
                       dict(self.scope, pinned={'lookup': pin['output']}),
                       dict(self.scope, pinned=refs(pin), workflow_id=saved['id']),
                       dict(self.scope, pinned={'missing': pin['version']})):
            with self.subTest(values=values):
                self.request(DEBUG, base | values, status=400)
        for query in ('', '?history_id=', '?history_id=a&history_id=b',
                      '?workflow_id=a&history_id=b', '?history_id=a&principal=forged'):
            self.request(PINS+query, status=400)

    def test_bypassed_live_ancestor_needs_no_execution_consent(self):
        graph = [self.task('remote'), search('missing', 'lookup', 'remote'), gate('keyword')]
        pin = self.pin(self.execute(graph, 'lookup'), 'lookup')
        definition = dict(self.profile['definition'], native_read_refs=['knowledge.read@1.0.0'])
        with patch.object(self.app.models, 'require', return_value={}):
            remote = self.app.save_agent(dict(self.profile, definition=definition, runtime='codex',
                                              model='offline-test', options=dict(
                                                  timeout=10, max_attempts=1, reasoning_effort='medium')))
        graph[0].update(agent_id=remote['id'], agent_revision=remote['revision'])
        with patch.object(Runtime, 'submit') as submit:
            rows = self.execute(graph, 'gate', pinned=refs(pin))['nodes']
            self.assert_pinned(rows['lookup'], pin)
            self.assertEqual(rows['remote']['status'], 'BLOCKED')
            self.request(DEBUG, dict(self.scope, nodes=graph, target_id='gate', request_id='live'), status=403)
            submit.assert_not_called()


if __name__ == '__main__':
    unittest.main()
