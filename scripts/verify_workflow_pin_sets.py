"""HTTP integration checks for history-backed pins and named sets of test data."""
from copy import copy
from threading import Event
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import uuid4

from agent_framework.model_execution import MockExecution
from agent_framework.runtime import Runtime
from agent_framework.runtime_config import ConfigConflict
from agent_framework.web import Application

if __package__:
    from . import verify_workflow_pins as pins
else:
    import verify_workflow_pins as pins


HISTORY = pins.PINS + '/history'
SETS = pins.PINS + '/sets'


def bindings(nodes):
    return {n['id']: dict(kind=n.get('type', 'agent'), agent_id=n.get('agent_id')) for n in nodes}


def by_name(result, name):
    return next(group for group in result['sets'] if group['name'] == name)


def by_id(result):
    return {pin['node_id']: pin for pin in result['pins']}


def key(group):
    return dict(set_id=group['id'], version=group['version'])


class WorkflowPinSetTests(unittest.TestCase):
    # Reuse the existing offline server and session helpers without discovering
    # the individual-pin tests a second time.
    harness = pins.WorkflowPinsTests
    setUp = harness.setUp
    open_app = harness.open_app
    restart = harness.restart
    request = harness.request
    wait = harness.wait
    task = harness.task
    publish = harness.publish
    detail = harness.detail
    execute = harness.execute
    listed = harness.listed
    pin = harness.pin
    edit = harness.edit
    unpin = harness.unpin
    assert_pinned = harness.assert_pinned

    def listing(self, **options):
        return self.request(pins.PINS + '?' + urlencode(self.scope), **options)

    def source(self, run, node, previous=None):
        formal = 'request_id' not in run
        return dict(self.scope, node_id=node['id'], kind=node.get('type', 'agent'), agent_id=node.get('agent_id'),
                    request_id=run['id'] if formal else run['request_id'], source='formal' if formal else 'canvas',
                    version=previous['version'] if previous else None)

    def state(self, graph, *current):
        return dict(self.scope, bindings=bindings(graph), pinned=pins.refs(*current))

    def save(self, name, graph, *current):
        page = self.request(SETS, dict(self.state(graph, *current), name=name))
        result = by_name(page, name.strip())
        self.assertTrue(result['active'])
        self.assertCountEqual(result['node_ids'], [p['node_id'] for p in current])
        return result

    def apply(self, group, graph, *current):
        page = self.request(SETS+'/apply', self.state(graph, *current) | key(group))
        self.assertTrue(by_name(page, group['name'])['active'])
        return by_id(page)

    def formal(self, nodes):
        flows = self.app.workflows()
        saved = flows.save(dict(name='核对流程', description='', revision=0, nodes=nodes))
        self.scope = dict(workflow_id=saved['id'])
        run = flows.start(saved['id'], dict(revision=saved['revision']))
        result = flows.execute(run['id'])
        self.assertEqual(result['status'], 'SUCCEEDED', result['last_error'])
        return flows.run(run['id'])

    def test_repin_edited_canvas_data_after_restart_delete_history_and_withdraw_original_source(self):
        ref = self.publish('bronze first-secret')
        graph = [pins.search('bronze'), self.task('report', 'lookup', goal='整理 {{nodes.lookup.content}}')]
        original = self.pin(self.execute(graph, 'lookup'), 'lookup')
        edited = self.edit(original, content='edited-secret', citations=[])
        run = self.execute(graph, pinned=pins.refs(edited))
        self.unpin(edited)
        self.restart()
        with patch.object(Runtime, 'submit') as submit:
            restored = self.request(HISTORY, self.source(run, graph[0]))
            self.assertEqual(restored['output'], edited['output'])
            self.assertTrue(restored['edited'])
            self.assertNotEqual(restored['version'], edited['version'])
            submit.assert_not_called()
        group = self.save('恢复历史', graph, restored)
        path = '/api/workflow-executions/' + run['request_id'] + '/delete'
        self.request(path, {})
        self.detail(run['request_id'], status=404)
        self.restart()
        with patch('agent_framework.workflow_debug.retrieve') as retrieve:
            preview = self.execute(graph, 'report', pinned=pins.refs(restored))
            self.assertEqual(preview['nodes']['report']['resolved_goal'], '整理 edited-secret')
            retrieve.assert_not_called()
        self.unpin(restored)
        restored = self.apply(group, graph)['lookup']
        self.assertEqual(restored['output'], edited['output'])
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        hidden = self.listing()
        self.assertTrue(hidden['pins'][0]['output_unavailable'])
        self.assertNotIn('edited-secret', str(hidden))
        self.assertNotIn('first-secret', str(hidden))
        self.unpin(restored)
        self.request(SETS+'/apply', self.state(graph) | key(group), status=403)
        self.assertEqual(self.listed(), [])

    def test_history_rejects_skipped_failed_unbound_and_forged_records_and_detects_stale_pin(self):
        graph = [pins.search('none'), pins.gate('需要复核'),
                 self.task('skip', 'gate', input_ports={'gate': 'true'}),
                 self.task('fail', 'gate', input_ports={'gate': 'false'}, goal='{{nodes.lookup.items[3].title}}')]
        run = self.execute(graph, expected='FAILED')
        self.assertEqual(run['nodes']['skip']['status'], 'SKIPPED')
        self.assertEqual(run['nodes']['fail']['status'], 'FAILED')
        for node in graph[2:]:
            self.request(HISTORY, self.source(run, node), status=409)
        candidate = self.source(run, graph[0])
        for override in (dict(output={'content': 'forged'}), dict(source='other'), dict(edited=True)):
            self.request(HISTORY, candidate | override, status=400)
        for override in (dict(node_id='missing'), dict(history_id='different'), dict(request_id='missing')):
            self.request(HISTORY, candidate | override, status=404)
        self.request(HISTORY, dict(candidate, kind='merge'), status=409)
        pin = self.request(HISTORY, candidate)
        stale = self.source(run, graph[0], pin)
        changed = self.edit(pin, content='核对完成')
        self.request(HISTORY, candidate, status=409)
        self.request(HISTORY, stale, status=409)
        self.assertEqual(self.listed(), [changed])
        replaced = self.request(HISTORY, self.source(run, graph[0], changed))
        self.assertNotEqual(replaced['version'], changed['version'])
        self.assertFalse(replaced['edited'])
        self.assertEqual(replaced['output'], run['nodes']['lookup']['output'])
        self.assertEqual(self.detail(run['request_id'])['status'], 'FAILED')

    def test_formal_if_and_merge_use_historical_outputs_and_recheck_all_ancestor_sources(self):
        ref = self.publish('silver 已通过')
        graph = [pins.search('silver'), pins.gate('通过'),
                 pins.search('no-matches', 'yes', 'gate', input_ports={'gate': 'true'}),
                 pins.search('no-matches', 'no', 'gate', input_ports={'gate': 'false'}),
                 dict(id='join', name='汇合', type='merge', depends_on=['yes', 'no'], join='any')]
        run = self.formal(graph)
        with patch('agent_framework.workflow_debug.retrieve') as retrieve:
            lookup = self.request(HISTORY, self.source(run, graph[0]))
            branch = self.request(HISTORY, self.source(run, graph[1]))
            merged = self.request(HISTORY, self.source(run, graph[-1]))
            self.request(HISTORY, self.source(run, graph[3]), status=409)
            retrieve.assert_not_called()
        self.assertEqual(lookup['output'], run['nodes']['lookup']['output'])
        self.assertEqual(branch['output'], dict(lookup['output'], matched=True))
        self.assertEqual(merged['output'], run['nodes']['join']['output'])
        self.assertFalse(merged['output']['citations'])
        self.assertEqual(self.app.workflows().run(run['id']), run)
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        self.restart()
        for pin in self.listed():
            self.assertTrue(pin['output_unavailable'])
            self.assertIsNone(pin['output'])
        self.request(HISTORY, self.source(run, graph[-1], merged), status=403)

    def test_formal_agent_pin_carries_implicit_source_protection_and_agent_binding(self):
        ref = self.publish('opal uncited-secret')
        graph = [self.task('agent', goal='opal', retrieval=dict(query='opal', top_k=3))]

        def answer(context):
            return dict(kind='result', summary='核对', result=dict(
                title='检查', content=context['knowledge'][0]['content']['text'], citations=[], limitations=[]))

        with patch.object(MockExecution, 'execute', side_effect=answer):
            run = self.formal(graph)
        self.restart()
        candidate = self.source(run, graph[0])
        self.request(HISTORY, dict(candidate, agent_id='agent-different'), status=409)
        with patch.object(Runtime, 'submit') as submit:
            pin = self.request(HISTORY, candidate)
            self.assertEqual(pin['output']['citations'], [])
            self.assertIn('uncited-secret', pin['output']['content'])
            submit.assert_not_called()
        self.save('核对场景', graph, pin)
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        self.restart()
        self.assertNotIn('uncited-secret', str(self.listing()))
        self.assertTrue(self.listed()[0]['output_unavailable'])
        self.request(HISTORY, dict(candidate, version=pin['version']), status=403)
        self.request(pins.DEBUG, dict(self.scope, target_id='agent', request_id='withdrawn',
                                      nodes=graph, pinned=pins.refs(pin)), status=403)

    def test_multiple_sets_switch_live_inputs_and_replace_stale_descendants_in_same_session(self):
        graph = [self.task('left'), self.task('right'),
                 dict(id='join', name='合并', type='merge', depends_on=['left', 'right'], join='all'),
                 self.task('finish', 'join', goal='测试 {{nodes.join.content}}')]
        execution = self.execute(graph)
        left = self.edit(self.pin(execution, 'left'), content='甲左')
        right = self.edit(self.pin(execution, 'right'), content='甲右')
        first = self.save('  数据甲  ', graph, left, right)
        left = self.edit(left, content='乙左')
        right = self.edit(right, content='乙右')
        second = self.save('数据乙', graph, left, right)
        self.assertFalse(by_name(self.listing(), '数据甲')['active'])
        self.assertNotIn('甲左', str(self.listing()['sets']))
        self.restart()
        session = 'repeated'
        with patch.object(Runtime, 'submit', autospec=True, side_effect=Runtime.submit) as submit:
            for group, prefix in [(first, '甲'), (second, '乙'), (first, '甲')]:
                restored = self.apply(group, graph, left, right)
                self.assertNotEqual(restored['left']['version'], left['version'])
                self.assertNotEqual(restored['right']['version'], right['version'])
                left, right = restored['left'], restored['right']
                self.assertEqual(left['output']['content'], prefix+'左')
                self.assertEqual(right['output']['content'], prefix+'右')
                rows = self.execute(graph, 'finish', pinned=pins.refs(left, right), session_id=session)['nodes']
                self.assert_pinned(rows['left'], left)
                self.assert_pinned(rows['right'], right)
                self.assertFalse(rows['join']['reused'])
                self.assertEqual([i['artifact']['content'] for i in rows['join']['inputs']],
                                 [prefix+'左', prefix+'右'])
                self.assertEqual(rows['finish']['resolved_goal'], f'测试 {prefix}左\n{prefix}右')
            self.assertEqual([c.args[1].goal for c in submit.call_args_list],
                             ['测试 甲左\n甲右', '测试 乙左\n乙右', '测试 甲左\n甲右'])
        self.assertEqual(self.app.flow_runs(), [])

    def test_sets_are_versioned_and_deleting_an_active_set_keeps_live_pins(self):
        graph = [self.task('a')]
        state = self.state(graph)
        self.request(SETS, dict(state, name='空组'), status=400)
        pin = self.pin(self.execute(graph), 'a')
        state = self.state(graph, pin)
        for invalid in ('', '  ', '长' * 61):
            self.request(SETS, dict(state, name=invalid), status=400)
        group = self.save('样本', graph, pin)
        self.request(SETS, dict(state, name=' 样本 '), status=409)
        changed = self.edit(pin, content='新版本')
        state = self.state(graph, changed)
        other = self.save('另一个', graph, changed)
        self.request(SETS, dict(state, name=other['name']) | key(group), status=409)
        page = self.request(SETS, dict(state, name='更新后') | key(group))
        updated = by_name(page, '更新后')
        self.assertEqual(updated['id'], group['id'])
        self.assertNotEqual(updated['version'], group['version'])
        self.assertTrue(updated['active'])
        self.request(SETS, dict(state, name='旧页面') | key(group), status=409)
        self.request(SETS+'/apply', state | key(group), status=409)
        self.request(SETS+'/delete', self.scope | key(group), status=409)
        self.assertEqual(self.listing(), page)
        self.unpin(changed)
        restored = self.apply(updated, graph)['a']
        self.assertEqual(restored['output']['content'], '新版本')
        page = self.request(SETS+'/delete', self.scope | key(updated))
        self.assertEqual(page['pins'], [restored])
        self.assertEqual([s['id'] for s in page['sets']], [other['id']])
        self.request(SETS+'/apply', self.state(graph, restored) | key(updated), status=404)
        self.assertEqual(self.listing(), page)

    def test_switch_rejects_concurrent_changes_and_wrong_bindings_as_a_unit(self):
        graph = [self.task('a'), self.task('b')]
        run = self.execute(graph)
        a, b = self.pin(run, 'a'), self.pin(run, 'b')
        group = self.save('两项', graph, a, b)
        a = self.edit(a, content='保留甲')
        stale = self.state(graph, a, b)
        b = self.edit(b, content='保留乙')
        current = self.state(graph, a, b)
        before = self.listing()
        for state in (stale, self.state(graph, a),
                      self.state([graph[0], dict(graph[1], agent_id='other-agent')], a, b),
                      self.state([graph[0], pins.search('mercury', 'b')], a, b)):
            self.request(SETS+'/apply', state | key(group), status=409)
            self.request(SETS, dict(state, name='覆盖') | key(group), status=409)
        self.request(SETS+'/apply', self.state(graph[:1], a) | key(group), status=409)
        forged = dict(current, pinned={'a': {'output': {'content': '伪造'}}})
        self.request(SETS+'/apply', forged | key(group), status=400)
        self.request(SETS, dict(current, name='篡改', output={'content': '伪造'}), status=400)
        self.assertEqual(self.listing(), before)
        # A successful switch replaces the version of every pin. A second
        # client holding the same snapshot must refresh before applying again.
        self.apply(group, graph, a, b)
        after = self.listing()
        self.request(SETS+'/apply', current | key(group), status=409)
        self.assertEqual(self.listing(), after)

    def test_switch_replaces_only_pins_on_this_canvas(self):
        graph = [self.task('a'), self.task('b'), self.task('old')]
        run = self.execute(graph)
        a = self.pin(run, 'a')
        group = self.save('只有甲', graph, a)
        self.unpin(a)
        b, old = self.pin(run, 'b'), self.pin(run, 'old')
        # A node omitted from this revision can still exist in another tab.
        current = graph[:2] + [dict(id='new', type='agent', agent_id=None)]
        self.save('只有乙', current, b)
        live = self.apply(group, current, b)
        self.assertEqual(set(live), {'a', 'old'})
        self.assertEqual(live['old'], old)
        self.assertEqual(live['a']['output'], a['output'])
        page = self.listing()
        self.assertEqual(by_id(page), live)
        self.assertTrue(by_name(page, '只有甲')['members_match'])
        self.assertFalse(by_name(page, '只有甲')['active'])
        self.assertFalse(by_name(page, '只有乙')['members_match'])

    def test_equal_output_with_a_different_source_is_not_the_saved_set(self):
        def fixture(query):
            graph = [pins.search(query)]
            pin = self.pin(self.execute(graph, 'lookup'), 'lookup')
            pin = self.request(pins.PINS, dict(self.scope, node_id='lookup', version=pin['version'],
                                               output={'content': '同样的文字'}))
            return graph, pin

        ref = self.publish('cobalt')
        self.publish('topaz')
        graph, first = fixture('cobalt')
        group = self.save('第一份资料', graph, first)
        self.unpin(first)
        graph, second = fixture('topaz')
        self.assertEqual(first['output'], second['output'])
        self.assertFalse(by_name(self.listing(), group['name'])['active'])
        self.assertFalse(by_name(self.listing(), group['name'])['members_match'])
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        self.request(SETS+'/apply', self.state(graph, second) | key(group), status=403)
        self.assertEqual(self.listed(), [second])

    def test_revoked_member_blocks_entire_switch_without_erasing_current_data(self):
        ref = self.publish('rutile source-secret')
        graph = [self.task('a'), pins.search('rutile')]
        run = self.execute(graph)
        a = self.pin(self.execute(graph, 'a'), 'a')
        lookup = self.pin(run, 'lookup')
        group = self.save('依赖知识库', graph, a, lookup)
        a = self.edit(a, content='保留甲')
        self.unpin(lookup)
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        before = self.listing()
        self.request(SETS+'/apply', self.state(graph, a) | key(group), status=403)
        self.request(HISTORY, self.source(run, graph[1]), status=403)
        self.assertEqual(self.listing(), before)
        self.assertEqual(before['pins'], [a])
        self.assertNotIn('source-secret', str(before))

    def test_pin_history_and_sets_are_private_to_the_workflow_workspace_and_user(self):
        graph = [pins.search('quartz')]
        formal = self.formal(graph)
        formal_body = self.source(formal, graph[0])
        self.scope = dict(history_id='draft-' + uuid4().hex)
        run = self.execute(graph)
        canvas_body = self.source(run, graph[0])
        pin = self.request(HISTORY, canvas_body)
        group = self.save('私有数据', graph, pin)
        state = self.state(graph, pin)
        operations = [(HISTORY, canvas_body),
                      (SETS, dict(state, name='覆盖') | key(group)),
                      (SETS+'/apply', state | key(group)), (SETS+'/delete', self.scope | key(group))]
        for path, body in operations:
            self.request(path, body, token=False, status=403)
            self.request(path, dict(body, history_id='another-draft'), status=404)
        other = copy(self.app)
        other.principal = 'someone-else'
        tenant = Application(self.folder, tenant='other-tenant')
        self.addCleanup(tenant.close)
        space = self.app.workspaces.save(dict(name='另一空间', business='验证', scenario='检查',
                                              description='', revision=0))
        for options in ({'app': other}, {'app': tenant}, {'space': space['id']}):
            self.assertEqual(self.listing(**options), {'pins': [], 'sets': []})
            for path, body in operations:
                self.request(path, body, status=404, **options)
            self.request(HISTORY, formal_body, status=404, **options)
        self.request(HISTORY, dict(formal_body, source='canvas'), status=404)
        self.request(HISTORY, dict(canvas_body, source='formal'), status=404)
        self.request(HISTORY, dict(formal_body, workflow_id='another-workflow'), status=404)
        self.assertEqual(self.listing(), {'pins': [pin], 'sets': [group]})

    def test_draft_binding_rolls_back_history_pins_and_sets_together_on_name_conflict(self):
        graph = [self.task('a'), self.task('b')]
        draft = self.scope
        run = self.execute(graph)
        a = self.pin(run, 'a')
        self.save('重名', graph, a)
        before = self.listing()
        saved = self.app.workflows().save(dict(name='已保存', description='', revision=0, nodes=graph))
        self.scope = dict(workflow_id=saved['id'])
        b = self.pin(self.execute(graph), 'b')
        existing = self.save('重名', graph, b)
        path = '/api/workflow-executions/bind'
        self.request(path, draft | self.scope, status=409)
        self.assertEqual(self.listing(), {'pins': [b], 'sets': [existing]})
        self.assertEqual(self.request(pins.PINS + '?' + urlencode(draft)), before)
        self.assertIsNone(self.detail(run['request_id'])['workflow_id'])
        self.request(SETS+'/delete', self.scope | key(existing))
        self.request(path, draft | self.scope)
        self.assertEqual(self.detail(run['request_id'])['workflow_id'], saved['id'])
        self.assertEqual(by_id(self.listing()), {'a': a, 'b': b})
        self.assertEqual(by_name(self.listing(), '重名')['id'], before['sets'][0]['id'])

    def draft_agent(self):
        return dict(id='draft-agent-new', name='助手', description='核对记录', prompt='整理手册',
                    source_agent_id=self.agent['id'], source_agent_revision=self.agent['revision'])

    def test_create_binds_history_and_sets_even_when_the_first_response_is_lost(self):
        graph = [self.task('review')]
        run = self.execute(graph)
        pin = self.pin(run, 'review')
        saved_set = self.save('验收数据', graph, pin)
        body = dict(self.scope, name='保存与关联', description='', revision=0, nodes=graph,
                    request_id=uuid4().hex)
        # Never send the old second /bind request. The initial response need
        # not reach the caller for the whole change to survive a restart.
        self.request('/api/workflows', body, status=201)
        self.restart()
        receipt = self.request('/api/workflow-saves/' + body['request_id'])['saved']
        self.assertEqual(self.request('/api/workflows', body, status=201), receipt)
        self.assertEqual(self.detail(run['request_id'])['workflow_id'], receipt['id'])
        self.assertNotIn('history_id', receipt)
        self.assertEqual(self.listing(), {'pins': [], 'sets': []})
        self.request('/api/workflows', dict(body, history_id='other'), status=409)
        self.request('/api/workflows', dict(body, request_id=uuid4().hex), status=409)
        self.assertEqual(len(self.app.workflows().list()), 1)
        # A stale tab must not silently rerun live Agents after the pins moved.
        self.request(pins.DEBUG, dict(self.scope, mode='workflow', nodes=graph, request_id=uuid4().hex),
                     status=409)
        self.execute(graph, workflow_id=receipt['id'], rerun_of=run['request_id'], start_node_id='review')
        self.scope = dict(workflow_id=receipt['id'])
        self.assertEqual(self.listing(), {'pins': [pin], 'sets': [saved_set]})
        self.assertEqual(self.execute(graph, pinned=pins.refs(pin))['nodes']['review']['output'], pin['output'])

    def test_create_rolls_back_both_workflow_and_binding_on_pin_migration_failure(self):
        graph = [self.task('review')]
        run = self.execute(graph)
        pin = self.pin(run, 'review')
        group = self.save('保存前', graph, pin)
        body = dict(self.scope, name='故障重试', description='', revision=0, nodes=graph,
                    request_id=uuid4().hex)
        with patch('agent_framework.workflow_pins.bind', side_effect=ConfigConflict('迁移冲突')):
            self.request('/api/workflows', body, status=409)
        self.restart()
        self.assertFalse(self.app.workflows().list())
        self.request('/api/workflow-saves/' + body['request_id'], status=404)
        self.assertIsNone(self.detail(run['request_id'])['workflow_id'])
        self.assertEqual(self.listing(), {'pins': [pin], 'sets': [group]})
        saved = self.request('/api/workflows', body, status=201)
        self.scope = dict(workflow_id=saved['id'])
        self.assertEqual(self.listing(), {'pins': [pin], 'sets': [group]})
        self.assertEqual(self.detail(run['request_id'])['workflow_id'], saved['id'])

    def test_save_between_reading_and_importing_a_snapshot_cannot_orphan_a_pin(self):
        graph = [self.task('review')]
        run = self.execute(graph)
        source = self.app.workflow_debug.pin_source(self.app, run['request_id'], 'review')
        body = dict(self.scope, name='并发保存', description='', revision=0, nodes=graph, request_id=uuid4().hex)
        saved = self.request('/api/workflows', body, status=201)
        with patch.object(self.app.workflow_debug, 'pin_source', return_value=source):
            self.request(pins.PINS, dict(self.scope, node_id='review', request_id=run['request_id']), status=409)
        self.assertEqual(self.listed(), [])
        self.scope = dict(workflow_id=saved['id'])
        self.pin(run, 'review')

    def test_canvas_finishing_after_create_is_saved_under_the_same_workflow(self):
        graph = [self.task('draft')]
        start, finish = Event(), Event()
        submit = Runtime.submit
        def blocked(*args, **kwargs):
            start.set()
            self.assertTrue(finish.wait(10))
            return submit(*args, **kwargs)

        with patch.object(Runtime, 'submit', autospec=True, side_effect=blocked):
            request_id = uuid4().hex
            self.request(pins.DEBUG, dict(self.scope, mode='workflow', nodes=graph, request_id=request_id), status=202)
            try:
                self.assertTrue(start.wait(5))
                body = dict(self.scope, name='保存执行中的草稿', description='', revision=0,
                            nodes=graph, request_id=uuid4().hex)
                workflow = self.request('/api/workflows', body, status=201)
            finally:
                finish.set()
            self.wait(request_id, 'SUCCEEDED')
        self.assertEqual(self.detail(request_id)['workflow_id'], workflow['id'])
        self.scope = dict(workflow_id=workflow['id'])
        self.pin(self.detail(request_id), 'draft')

    def test_existing_workflow_rebinds_new_specialists_pins_sets_and_history_on_save(self):
        flows = self.app.workflows()
        saved = flows.save(dict(name='流程', description='', revision=0, nodes=[self.task('a')]))
        self.scope = dict(workflow_id=saved['id'])
        draft = self.draft_agent()
        graph = [self.task('a'), dict(self.task('b', 'a'), agent_id=draft['id'])]
        run = self.execute(graph, workflow_revision=1, agent_drafts=[draft])
        pin = self.pin(run, 'b')
        group = self.save('新节点', graph, pin)
        updated = flows.save(dict(name='修订流程', description='', revision=1, nodes=graph,
                                  request_id=uuid4().hex, agent_drafts=[draft]), saved['id'])
        self.restart()
        current, = self.listed()
        specialist = updated['nodes'][1]
        self.assertEqual(current['agent_id'], specialist['agent_id'])
        self.assertTrue(by_name(self.listing(), group['name'])['active'])
        self.unpin(current)
        restored = self.apply(group, updated['nodes'])['b']
        self.assertEqual(restored['output'], pin['output'])
        history = self.request(HISTORY, self.source(run, specialist, restored))
        self.assertEqual(history['agent_id'], specialist['agent_id'])

    def bind_draft(self, replacement=None):
        draft = self.draft_agent()
        nodes = [dict(self.task('draft'), agent_id=draft['id']), pins.search('手册', 'lookup', 'draft')]
        run = self.execute(nodes, agent_drafts=[draft])
        pin = self.request(HISTORY, self.source(run, nodes[0]))
        group = self.save('草稿样本', nodes, pin)
        drafts = [draft]
        if replacement == 'existing':
            nodes[0] = self.task('draft')
            drafts = []
        elif replacement == 'specialist':
            drafts = [dict(draft, id='draft-agent-replacement', name='另一个助手')]
            nodes[0] = dict(nodes[0], agent_id=drafts[0]['id'])
        else:
            self.unpin(pin)  # Only the named snapshot remains to be migrated.
        saved = self.app.workflows().save(dict(name='专用节点', description='', revision=0, nodes=nodes,
                                               request_id=uuid4().hex, agent_drafts=drafts))
        self.request('/api/workflow-executions/bind', dict(self.scope, workflow_id=saved['id']))
        self.assertEqual(self.listing(), {'pins': [], 'sets': []})
        self.scope = dict(workflow_id=saved['id'])
        self.restart()
        return run, pin, group, saved['nodes']

    def test_saved_specialist_accepts_history_and_group_after_draft_binding_and_restart(self):
        run, pin, group, graph = self.bind_draft()
        restored = self.apply(group, graph)['draft']
        self.assertEqual(restored['agent_id'], graph[0]['agent_id'])
        self.assertNotEqual(restored['agent_id'], pin['agent_id'])
        self.assertEqual(restored['output'], pin['output'])
        replaced = self.request(HISTORY, self.source(run, graph[0], restored))
        self.assertEqual(replaced['agent_id'], restored['agent_id'])
        with patch.object(Runtime, 'submit') as submit:
            rows = self.execute(graph, 'lookup', pinned=pins.refs(replaced))['nodes']
            self.assert_pinned(rows['draft'], replaced)
            submit.assert_not_called()

    def assert_replacement_isolated(self, replacement):
        run, pin, group, graph = self.bind_draft(replacement)
        self.assertNotEqual(graph[0]['agent_id'], pin['agent_id'])
        self.assertEqual(self.listed(), [pin])
        self.request(HISTORY, self.source(run, graph[0], pin), status=409)
        self.request(SETS+'/apply', self.state(graph, pin) | key(group), status=409)
        self.assertEqual(self.listed(), [pin])

    def test_existing_agent_does_not_inherit_a_specialists_outputs(self):
        self.assert_replacement_isolated('existing')

    def test_different_specialist_created_in_same_save_does_not_inherit_outputs(self):
        self.assert_replacement_isolated('specialist')


if __name__ == '__main__':
    unittest.main()
