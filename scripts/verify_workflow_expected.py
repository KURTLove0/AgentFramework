"""Exercise server-derived expected values through the canvas HTTP surface."""
from copy import copy
import unittest
from unittest.mock import patch
from uuid import uuid4

from agent_framework.web import Application

if __package__:
    from . import verify_workflow_batch as batch
else:
    import verify_workflow_batch as batch


pins, sets = batch.pins, batch.sets
EXPECTED = sets.SETS + '/expected'


class WorkflowExpectedTests(unittest.TestCase):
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
    formal = sets.WorkflowPinSetTests.formal

    def payload(self, graph, source, result, paths, node='lookup', *, group=None, current=()):
        reference = (dict(pin_version=result['version']) if source == 'pin' else
                     dict(request_id=result['id' if source == 'formal' else 'request_id']))
        target = sets.key(group) if group else dict(name='基准输出', pinned=pins.refs(*current))
        return dict(self.scope, bindings=sets.bindings(graph), node_id=node, source=source,
                    paths=paths, **reference, **target)

    def generate(self, *args, **kwargs):
        before = self.listing()
        page = self.request(EXPECTED, self.payload(*args, **kwargs))
        key = page.pop('saved_set_id')
        self.assertEqual(page['pins'], before['pins'])
        self.assertEqual(page, self.listing())
        return next(g for g in page['sets'] if g['id'] == key)

    def test_debug_creates_group_without_pins_and_reexecutes_real_graph_after_save(self):
        graph = [pins.search('empty'), pins.gate('合格')]
        run = self.execute(graph, 'gate')
        with patch('agent_framework.workflow_debug.retrieve') as retrieve:
            group = self.generate(graph, 'debug', run, ['matched', 'count', 'items'], 'gate')
            retrieve.assert_not_called()
        self.assertEqual(group['node_ids'], [])
        self.assertEqual(group['assertions'], [
            dict(node_id='gate', path=path, op='eq', expected=value)
            for path, value in [('matched', False), ('count', 0), ('items', [])]])
        # The traditional explicit save-as-set operation still requires pins.
        self.request(sets.SETS, dict(self.state(graph), name='无固定值'), status=400)
        saved = self.request('/api/workflows', dict(self.scope, name='保存组', description='', revision=0,
                                                   nodes=graph, request_id=uuid4().hex), status=201)
        self.scope = dict(workflow_id=saved['id'])
        self.restart()
        self.assertEqual(self.listing()['sets'], [group])
        result = self.run_set(self.body(graph, group), group)
        self.assertEqual(result['order'], ['lookup', 'gate'])
        self.assertTrue(all(not row.get('pinned') for row in result['nodes'].values()))
        self.assertEqual(result['assertion_report']['status'], 'PASSED')

    def test_pin_leaves_ignore_dynamic_fields_and_report_only_the_selected_change(self):
        graph = [pins.search('empty')]
        details = {'id': 'first', 'ts': 123, 'a.b': {'类型': '正确'}, 'empty': {}, 'none': None}
        pin = self.edit(self.pin(self.execute(graph, 'lookup'), 'lookup'), items=[details])
        paths = ['items[0]["a.b"]["类型"]', 'items[0].empty', 'items[0].none']
        group = self.generate(graph, 'pin', pin, paths, current=[pin])
        self.assertEqual(group['node_ids'], ['lookup'])
        self.assertEqual(group['assertions'], [dict(node_id='lookup', path=p, op='eq', expected=v)
                                               for p, v in zip(paths, ['正确', {}, None])])
        for value, status in [('正确', 'PASSED'), ('变更', 'FAILED')]:
            pin = self.edit(pin, items=[dict(details, id='new', ts=456, **{'a.b': {'类型': value}})])
            body = self.state(graph, pin) | sets.key(group) | {'name': group['name']}
            group = self.request(sets.SETS, body)['sets'][0]
            report = self.run_set(self.body(graph, group), group)['assertion_report']
            self.assertEqual(report['status'], status)
            self.assertEqual(report['results'][0]['fields'], [paths[0]] if status == 'FAILED' else [])

    def test_batch_snapshot_replaces_only_target_equality_and_never_changes_past_verdict(self):
        graph = [pins.search('empty'), pins.gate('合格')]
        pin = self.edit(self.pin(self.execute(graph, 'lookup'), 'lookup'), content='合格', id='first')
        group = self.save('交付', graph, pin)
        keep = [dict(node_id='gate', path='matched', op='eq', expected=True),
                dict(node_id='lookup', path='content', op='contains', expected='格')]
        rules = keep + [dict(node_id='lookup', path='', op='eq', expected={}),
                        dict(node_id='lookup', path='id', op='eq', expected='first')]
        body = dict(self.scope, **sets.key(group), bindings=sets.bindings(graph), assertions=rules)
        group = self.request(sets.SETS+'/assertions', body)['sets'][0]
        past = self.run_set(self.body(graph, group), group)
        self.assertEqual(past['assertion_report']['status'], 'FAILED')
        self.edit(pin, content='画布独有的值')
        self.restart()
        updated = self.generate(graph, 'canvas', past, ['content'], group=group)
        self.assertEqual(updated['id'], group['id'])
        self.assertNotEqual(updated['version'], group['version'])
        self.assertEqual(updated['assertions'], keep + [
            dict(node_id='lookup', path='content', op='eq', expected='合格')])
        self.request(EXPECTED, self.payload(graph, 'canvas', past, ['id'], group=group), status=409)
        result = self.run_set(self.body(graph, updated), updated)
        self.assertEqual(result['assertion_report']['status'], 'PASSED')
        self.assertEqual(self.detail(past['request_id'])['assertion_report'], past['assertion_report'])

    def test_formal_output_preserves_source_protection_even_on_a_group_without_pins(self):
        ref = self.publish('cobalt private-excerpt')
        graph = [pins.search('cobalt')]
        run = self.formal(graph)
        group = self.generate(graph, 'formal', run, ['items[0].content'])
        self.assertIn('private-excerpt', group['assertions'][0]['expected'])
        result = self.run_set(self.body(graph, group), group)
        self.assertEqual(result['assertion_report']['status'], 'PASSED')
        self.app.library().transition(self.app.library_access(), ref, 'WITHDRAWN')
        page = self.listing()
        self.assertTrue(page['sets'][0]['assertions_unavailable'])
        self.assertNotIn('private-excerpt', str(page))
        self.assertNotIn('private-excerpt', str(self.detail(result['request_id'])))
        self.request(EXPECTED, self.payload(graph, 'formal', run, ['content'], group=group), status=403)
        self.request(pins.DEBUG, self.body(graph, group), status=403)

    def test_rejects_invalid_selections_and_stale_pins_without_partial_creation(self):
        graph = [pins.search('empty')]
        original = self.pin(self.execute(graph, 'lookup'), 'lookup')
        pin = self.edit(original, items=[dict(title='结果')], values=list(range(2000)))
        body = self.payload(graph, 'pin', pin, ['items[0].title'], current=[pin])
        before = self.listing()
        for paths in [None, 'content', [], [''], [12], ['absent'], ['items[0].absent'], ['items'],
                      ['items[-1]'], ['items[0]'], ['values[1]', 'values[1]'], ['content', '["content"]'],
                      [f'values[{i}]' for i in range(2000)]]:
            with self.subTest(paths=str(paths)[:80]):
                self.request(EXPECTED, dict(body, paths=paths), status=400)
        for override in [dict(source='unknown'), dict(request_id='extra'), dict(expected='forged'),
                         dict(assertions=[]), dict(output={}), dict(set_id='extra'), dict(bindings=[])]:
            self.request(EXPECTED, body | override, status=400)
        for override in [dict(pin_version=original['version']), dict(pinned=pins.refs(original)),
                         dict(bindings=sets.bindings([self.task('lookup')])), dict(bindings={})]:
            self.request(EXPECTED, body | override, status=409)
        self.assertEqual(self.listing(), before)
        self.request(EXPECTED, body)
        self.request(EXPECTED, body, status=409)
        self.assertEqual(len(self.listing()['sets']), 1)

    def test_execution_source_must_be_succeeded_and_owned_by_this_principal_and_canvas(self):
        graph = [pins.search('none'), pins.gate('复核'),
                 self.task('skip', 'gate', input_ports={'gate': 'true'}),
                 self.task('fail', 'gate', input_ports={'gate': 'false'}, goal='{{nodes.lookup.items[3].title}}')]
        run = self.execute(graph, expected='FAILED')
        body = self.payload(graph, 'canvas', run, ['content'])
        for node in ['skip', 'fail']:
            self.request(EXPECTED, dict(body, node_id=node), status=409)
        self.request(EXPECTED, body, token=False, status=403)
        self.request(EXPECTED, dict(body, history_id='other'), status=404)
        self.request(EXPECTED, dict(body, source='formal'), status=404)
        self.request(EXPECTED, dict(body, request_id='absent'), status=404)
        self.request(EXPECTED, dict(body, bindings=sets.bindings([self.task('lookup')])), status=409)
        principal = copy(self.app)
        principal.principal = 'other'
        tenant = Application(self.folder, tenant='another-tenant')
        self.addCleanup(tenant.close)
        space = self.app.workspaces.save(dict(name='另一空间', business='检查', scenario='验收',
                                              description='', revision=0))
        for option in ({'app': principal}, {'app': tenant}, {'space': space['id']}):
            self.request(EXPECTED, body, status=404, **option)
        self.assertEqual(self.listing(), dict(pins=[], sets=[]))
