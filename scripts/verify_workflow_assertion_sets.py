"""Versioned per-test expectations, execution verdicts and historical isolation."""
from copy import copy
from threading import Event
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import uuid4

from agent_framework.runtime import Runtime
from agent_framework.web import Application

if __package__:
    from . import verify_workflow_batch as batch
else:
    import verify_workflow_batch as batch


sets, pins = batch.sets, batch.pins
RULES = sets.SETS + '/assertions'


class WorkflowAssertionSetsTests(unittest.TestCase):
    harness = batch.WorkflowBatchTests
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
    body = harness.body
    run_set = harness.run_set

    def config(self, graph, group, rules):
        return dict(self.scope, **sets.key(group), bindings=sets.bindings(graph), assertions=rules)

    def update(self, graph, group, rules):
        page = self.request(RULES, self.config(graph, group, rules))
        updated = sets.by_name(page, group['name'])
        self.assertEqual(updated['assertions'], rules)
        self.assertFalse(updated['assertions_unavailable'])
        self.assertNotEqual(updated['version'], group['version'])
        return updated

    def sample(self):
        graph = [pins.search('unused'), pins.gate('合格'),
                 self.task('yes', 'gate', input_ports={'gate': 'true'}),
                 self.task('no', 'gate', input_ports={'gate': 'false'})]
        pin = self.edit(self.pin(self.execute(graph, 'lookup'), 'lookup'), content='合格')
        return graph, pin, self.save('合格', graph, pin)

    def test_per_group_verdict_is_independent_of_execution_and_summary_omits_expected_data(self):
        graph, pin, first = self.sample()
        self.assertEqual(first['assertions'], [])
        rules = [dict(node_id='gate', path='matched', op='eq', expected=True),
                 dict(node_id='yes', path='content', op='exists'),
                 dict(node_id='lookup', path='', op='eq', expected=pin['output'])]
        first = self.update(graph, first, rules)
        second = self.save('同输入另一期望', graph, pin)
        different = [dict(rules[0], expected=False), dict(node_id='no', path='x', op='not_exists'),
                     dict(rules[2], expected=dict(pin['output'], content='private-expected'))]
        second = self.update(graph, second, different)
        before = self.listing()
        self.assertEqual(before['pins'], [pin])
        success = self.run_set(self.body(graph, first), first)
        report = success['assertion_report']
        self.assertEqual((report['status'], report['passed'], report['failed']), ('PASSED', 3, 0))
        result = self.run_set(self.body(graph, second), second)
        self.assertEqual(result['status'], 'SUCCEEDED')
        self.assertEqual(result['nodes']['no']['status'], 'SKIPPED')
        self.assertIsNone(result['failed_node_id'])
        report = result['assertion_report']
        self.assertEqual((report['status'], report['passed'], report['failed']), ('FAILED', 0, 3))
        self.assertEqual([r['fields'] for r in report['results']], [['matched'], ['x'], ['content']])
        self.assertNotIn('actual', str(report))
        page = self.request('/api/workflow-executions?' + urlencode(self.scope))
        self.assertNotIn('private-expected', str(page))
        self.assertEqual(page['executions'][0]['assertion_report'],
                         dict(status='FAILED', total=3, passed=0, failed=3))
        self.assertEqual(self.listing(), before)
        self.request(sets.SETS+'/delete', self.scope | sets.key(second))
        self.restart()
        self.assertEqual(self.detail(result['request_id'])['assertion_report'], report)
        rerun = self.execute(graph, rerun_of=result['request_id'], start_node_id='gate')
        self.assertNotIn('assertion_report', rerun)

    def test_assertion_snapshot_survives_concurrent_edit_overwrite_and_draft_save(self):
        graph, pin, group = self.sample()
        rule = dict(node_id='gate', path='matched', op='eq', expected=True)
        group = self.update(graph, group, [rule])
        started, resume = Event(), Event()
        submit = Runtime.submit

        def pause(*args, **kwargs):
            started.set()
            self.assertTrue(resume.wait(10))
            return submit(*args, **kwargs)

        old = self.body(graph, group)
        with patch.object(Runtime, 'submit', autospec=True, side_effect=pause):
            self.request(pins.DEBUG, old, status=202)
            try:
                self.assertTrue(started.wait(5))
                updated = self.update(graph, group, [dict(rule, expected=False)])
            finally:
                resume.set()
            result = self.wait(old['request_id'], 'SUCCEEDED')
        self.assertEqual(result['assertion_report']['status'], 'PASSED')
        self.request(pins.DEBUG, self.body(graph, group), status=409)
        self.request(RULES, self.config(graph, group, []), status=409)
        replaced = self.request(sets.SETS, self.state(graph, pin) | sets.key(updated) | {'name': '更新组'})
        current = sets.by_name(replaced, '更新组')
        self.assertEqual(current['assertions'], updated['assertions'])
        saved = self.request('/api/workflows', dict(self.scope, name='保存组', description='', revision=0,
                                                   nodes=graph, request_id=uuid4().hex), status=201)
        self.assertFalse(self.listing()['sets'])
        self.scope = dict(workflow_id=saved['id'])
        self.restart()
        self.assertEqual(self.listing(), replaced)
        self.assertEqual(self.request(pins.DEBUG, old, status=202), result)
        self.assertEqual(self.run_set(self.body(graph, current), current)['assertion_report']['status'], 'FAILED')
        cleared = self.update(graph, current, [])
        unchecked = self.run_set(self.body(graph, cleared), cleared)['assertion_report']
        self.assertEqual(unchecked, dict(status='UNCHECKED', total=0, passed=0, failed=0, results=[]))

    def test_input_validation_scope_and_request_identity_block_forged_reports(self):
        graph, pin, group = self.sample()
        rule = dict(node_id='lookup', path='content', op='eq', expected='合格')
        body = self.config(graph, group, [rule])
        before = self.listing()
        self.request(RULES, body, token=False, status=403)
        self.request(RULES, dict(body, history_id='another'), status=404)
        principal = copy(self.app)
        principal.principal = 'other'
        other = Application(self.folder, tenant='another-tenant')
        self.addCleanup(other.close)
        space = self.app.workspaces.save(dict(name='另一空间', business='检查', scenario='验收',
                                              description='', revision=0))
        for option in ({'app': principal}, {'app': other}, {'space': space['id']}):
            self.request(RULES, body, status=404, **option)
        for invalid in (None, {}, [dict(rule, node_id='missing')], [dict(rule, path='items[-1]')],
                        [rule, dict(rule, op='unsupported')], [dict(rule, expected='a'*48000)]):
            self.request(RULES, dict(body, assertions=invalid), status=400)
        for override in (dict(bindings=[]), dict(bindings={'lookup': {}}), dict(workflow_id='flow'),
                         dict(assertion_report={'status': 'PASSED'}), dict(pinned={})):
            self.request(RULES, body | override, status=400)
        wrong = sets.bindings([self.task('lookup')])
        self.request(RULES, dict(body, bindings=wrong), status=409)
        for override in (dict(assertions=[]), dict(assertion_report={'status':'PASSED'})):
            self.request(pins.DEBUG, self.body(graph, group) | override, status=400)
        self.assertEqual(self.listing(), before)
        # A valid rule document can be larger on the wire with JSON escapes.
        group = self.update(graph, group, [dict(rule, expected='源'*15000)])
        self.assertEqual(self.apply(group, graph, pin)['lookup']['output'], pin['output'])
        with self.app.control_store.transaction() as db:
            db.execute("UPDATE workflow_pin_sets SET assertions='[{}]' WHERE id=?", (group['id'],))
        self.request(pins.DEBUG, self.body(graph, group), status=400)

    def test_cancelled_group_cannot_pass_even_when_the_checked_node_completed(self):
        graph, _, group = self.sample()
        group = self.update(graph, group, [dict(node_id='gate', path='matched', op='eq', expected=True)])
        body = self.body(graph, group)
        started, resume = Event(), Event()

        def pause(*args, **kwargs):
            started.set()
            self.assertTrue(resume.wait(10))
            raise ValueError('调试已停止')

        with patch('agent_framework.workflow_debug._agent', side_effect=pause):
            self.request(pins.DEBUG, body, status=202)
            try:
                self.assertTrue(started.wait(5))
                self.request(pins.DEBUG+'/'+body['request_id']+'/cancel', {})
            finally:
                resume.set()
            result = self.wait(body['request_id'], 'CANCELLED')
        report = result['assertion_report']
        self.assertEqual((report['status'], report['passed']), ('CANCELLED', 1))
        self.assertEqual(self.detail(body['request_id'])['assertion_report'], report)

    def test_withdrawal_hides_rule_content_and_result_fields_even_after_group_overwrite(self):
        ref = self.publish('zircon private-excerpt')
        graph = [pins.search('zircon')]
        pin = self.pin(self.execute(graph, 'lookup'), 'lookup')
        group = self.save('校对', graph, pin)
        group = self.update(graph, group, [dict(node_id='lookup', path='', op='eq', expected=pin['output'])])
        result = self.run_set(self.body(graph, group), group)
        self.assertEqual(result['assertion_report']['status'], 'PASSED')
        self.unpin(pin)
        clean = [pins.search('clean-slate')]
        other = self.pin(self.execute(clean, 'lookup'), 'lookup')
        replace = self.state(clean, other) | sets.key(group) | {'name':group['name']}
        current = self.request(sets.SETS, replace)['sets'][0]
        self.assertEqual(current['assertions'], group['assertions'])
        current = self.update(clean, current, current['assertions'] + [
            dict(node_id='lookup', path='content', op='exists')])
        second = self.run_set(self.body(clean, current), current)
        self.assertEqual(second['assertion_report']['status'], 'FAILED')
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        page = self.listing()
        self.assertTrue(page['sets'][0]['assertions_unavailable'])
        self.assertEqual(page['sets'][0]['assertions'], [])
        self.assertNotIn('private-excerpt', str(page))
        self.request(pins.DEBUG, self.body(clean, current), status=403)
        self.request(RULES, self.config(clean, current, current['assertions']), status=403)
        for run in (result, second):
            identity = run['request_id']
            for item in (self.detail(identity), self.request(pins.DEBUG+'/'+identity)):
                self.assertNotIn('private-excerpt', str(item))
                self.assertTrue(item['assertion_report']['output_unavailable'])
                self.assertEqual(item['assertion_report']['results'], [])
        self.restart()
        self.assertNotIn('private-excerpt', str(self.detail(second['request_id'])))
        cleared = self.update(clean, current, [])
        self.update(clean, cleared, [dict(node_id='lookup', path='content', op='exists')])

    def test_schema_upgrade_does_not_touch_existing_test_inputs_or_versions(self):
        graph, pin, group = self.sample()
        # Recreate the pre-assertion schema in this test's disposable store.
        with self.app.control_store.transaction() as db:
            db.execute('ALTER TABLE workflow_pin_sets DROP COLUMN assertions')
            db.execute('ALTER TABLE workflow_pin_sets DROP COLUMN assertion_sources')
        self.restart()
        self.assertEqual(self.listing(), {'pins':[pin], 'sets':[group]})
        self.assertEqual(self.run_set(self.body(graph, group), group)['assertion_report']['status'], 'UNCHECKED')

    def test_missing_target_and_failed_execution_can_never_be_reported_as_passing(self):
        graph, pin, group = self.sample()
        group = self.update(graph, group, [dict(node_id='no', path='missing', op='not_exists')])
        removed = self.run_set(self.body(graph[:-1], group), group)
        self.assertEqual(removed['assertion_report']['status'], 'FAILED')
        group = self.update(graph, group, [dict(node_id='lookup', path='content', op='eq', expected='合格')])
        broken = [graph[0], self.task('target', 'lookup', goal='{{nodes.lookup.items[0].title}}')]
        failed = self.run_set(self.body(broken, group), group, 'FAILED')
        self.assertEqual(failed['assertion_report']['passed'], 1)
        self.assertEqual(failed['assertion_report']['status'], 'FAILED')
