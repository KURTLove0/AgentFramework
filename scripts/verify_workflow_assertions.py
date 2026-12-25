"""Offline checks for the closed workflow assertion language and batch verdicts."""
from copy import deepcopy
import unittest

from agent_framework.workflow_assertions import evaluate, resolve, validate


def check(path, op='exists', **kwargs):
    return dict(node_id='n', path=path, op=op, **kwargs)


def terminal(output):
    return dict(status='SUCCEEDED', nodes={'n': dict(status='SUCCEEDED', output=output)})


def verdict(output, *rules):
    return evaluate(validate(list(rules), {'n'}), terminal(output))


class WorkflowAssertionTests(unittest.TestCase):
    def test_json_paths_use_only_literal_keys_and_zero_based_indexes(self):
        output = {'items': [{'nested': [[{'price.usd': 9}]]}], '0': 'first', 'has space': {'': False}}
        self.assertEqual(resolve(output, 'items[0].nested[0][0]["price.usd"]'), 9)
        self.assertIs(resolve(output, '["has space"][""]'), False)
        self.assertEqual(resolve(output, '["0"]'), 'first')
        self.assertEqual(resolve(output, ''), output)
        results = verdict(output, check('items[1]', 'not_exists'), check('items[0].nested'),
                          check('items[0].nested[0][0]["price.usd"]', 'eq', expected=9))
        self.assertEqual(results['status'], 'PASSED')
        self.assertEqual((results['total'], results['passed'], results['failed']), (3, 3, 0))

    def test_unknown_keys_bad_paths_and_untrusted_expressions_are_rejected_at_save(self):
        for path in ['.a', 'a.', 'a..b', 'a[1]b', 'a.[0]', 'a.["b"]', 'a[-1]', 'a[00]',
                     'a[*]', 'a[1+1]', 'a()', 'a[b]', 'items[', '["a"', '["unclosed]', '["\\u0000"]',
                     '["\\ud800"]', '{{nodes.a.content}}', 'x' * 1025, 'x' + '[0]' * 32, 9, None]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                validate([check(path)], {'n'})
        for rules in [None, {}, [None], [check('a', 'eq')], [check('a', 'exists', expected=False)],
                      [check('a', 'not_exists', extra=1)], [check('a', 'regex', expected='.*')],
                      [check('a', {})], [dict(check('a'), node_id='removed')]]:
            with self.subTest(rules=rules), self.assertRaises(ValueError):
                validate(rules, {'n'})

    def test_unsafe_or_unbounded_expected_values_are_rejected(self):
        nested = 1
        for _ in range(33):
            nested = [nested]
        for bad in [1j, ('tuple',), {1: 'not a key'}, {'a': float('inf')}, [float('nan')],
                    float('-inf'), '\0', '\ud800', nested, '计' * 16000]:
            with self.subTest(value=type(bad)), self.assertRaises(ValueError):
                validate([check('a', 'eq', expected=bad)], {'n'})
        with self.assertRaises(ValueError):
            validate([check('a', 'eq', expected='a' * 32000)] * 3, {'n'})

    def test_missing_fields_are_not_null_or_zero_and_never_pass_negative_checks(self):
        output = {'a': None, 'b': 0, 'c': '', 'd': False}
        for path, value in output.items():
            self.assertEqual(verdict(output, check(path), check(path, 'eq', expected=value))['status'], 'PASSED')
            self.assertEqual(verdict(output, check(path, 'not_exists'))['status'], 'FAILED')
        for op, expected in [('eq', None), ('ne', 0), ('not_contains', 'x'), ('lte', 0)]:
            item, = verdict(output, check('missing', op, expected=expected))['results']
            self.assertFalse(item['passed'])
            self.assertEqual(item['fields'], ['missing'])
        self.assertEqual(verdict(output, check('missing', 'not_exists'))['status'], 'PASSED')

    def test_json_numbers_are_not_booleans_even_inside_arrays_and_objects(self):
        output = {'items': [{'checked': False, 'count': 1}], 'bool': True}
        for op, expected, passed in [('eq', [{'count': 1.0, 'checked': False}], True),
                                     ('eq', [{'checked': 0, 'count': 1}], False),
                                     ('ne', [{'checked': False, 'count': True}], True),
                                     ('contains', {'checked': False, 'count': 1}, True),
                                     ('contains', {'checked': 0, 'count': 1}, False),
                                     ('not_contains', {'checked': False, 'count': True}, True)]:
            with self.subTest(op=op, expected=expected):
                item, = verdict(output, check('items', op, expected=expected))['results']
                self.assertEqual(item['passed'], passed)
        self.assertEqual(verdict(output, check('bool', 'eq', expected=1))['status'], 'FAILED')

    def test_contains_checks_do_not_coerce_unsupported_types_to_strings(self):
        for op, expected, passed in [('contains', '已通过', True), ('not_contains', '拒绝', True),
                                     ('contains', '未通过', False), ('not_contains', '已通过', False),
                                     ('not_contains', 1, False)]:
            item, = verdict({'text': '审核已通过'}, check('text', op, expected=expected))['results']
            self.assertEqual(item['passed'], passed)
        with self.assertRaises(ValueError):
            validate([check('a', 'contains', expected='')], {'n'})
        self.assertEqual(verdict({'text': None}, check('text', 'not_contains', expected='x'))['status'], 'FAILED')

    def test_numeric_boundaries_only_accept_real_numbers(self):
        for op, n, passed in [('lt', 2, False), ('lte', 2, True), ('gt', 2, False), ('gte', 2, True),
                              ('gt', 1.9, True), ('lt', 2.1, True)]:
            item, = verdict({'value': 2}, check('value', op, expected=n))['results']
            self.assertEqual(item['passed'], passed)
        for value in [False, True, None, '3', []]:
            with self.assertRaises(ValueError):
                validate([check('n', 'gte', expected=value)], {'n'})
            self.assertEqual(verdict({'n': value}, check('n', 'gte', expected=0))['status'], 'FAILED')

    def test_full_output_diff_returns_precise_escaped_fields_and_no_duplicate_observations(self):
        output = {'items': [{'a.b': 3, 'title': 'private-result'}], 'extra': 1, 'ok': 1}
        expected = {'ok': 1, 'items': [{'a.b': 2, 'title': 'expected'}, 5]}
        item, = verdict(output, check('', 'eq', expected=expected))['results']
        self.assertEqual(item['fields'], ['extra', 'items[0]["a.b"]', 'items[0].title', 'items[1]'])
        self.assertNotIn('private-result', str(item))
        item, = verdict(output, check('items[0]', 'eq', expected={'a.b': 2, 'title': 'expected'}))['results']
        self.assertEqual(item['fields'], ['items[0]["a.b"]', 'items[0].title'])
        item, = verdict({'many': list(range(500))}, check('many', 'eq', expected=[]))['results']
        self.assertEqual(item['fields'], [f'many[{i}]' for i in range(80)])

    def test_failed_skipped_blocked_unavailable_or_deleted_nodes_cannot_pass_by_absence(self):
        rules = validate([check('missing', 'not_exists')], None)
        with self.assertRaises(ValueError):
            validate([dict(rules[0], node_id='bad id')], None)
        for node in [None, dict(status='SKIPPED'), dict(status='FAILED'), dict(status='BLOCKED'),
                     dict(status='SUCCEEDED', output=None), dict(status='SUCCEEDED', output_unavailable=True,
                                                                output={'a': 'hidden'})]:
            state = dict(status='SUCCEEDED', nodes={} if node is None else {'n': node})
            result = evaluate(rules, state)
            self.assertEqual(result['failed'], 1)
            self.assertEqual(result['status'], 'FAILED')
            self.assertNotIn('hidden', str(result))

    def test_repeated_long_fields_report_their_container_instead_of_copying_unbounded_paths(self):
        output = {'row': {'x' * 2000: list(range(200))}}
        report = verdict(output, check('row', 'eq', expected={'x' * 2000: []}))
        self.assertEqual(report['results'][0]['fields'], ['row'])
        output = {'row': {'x' * 990: list(range(200))}}
        report = verdict(output, *[check('row', 'eq', expected={'x' * 990: []}) for _ in range(3)])
        self.assertEqual(report['failed'], 3)
        self.assertEqual(report['results'][0]['fields'][0], 'row.' + 'x' * 990 + '[0]')
        self.assertEqual(report['results'][-1]['fields'], ['row'])

    def test_result_counts_are_independent_of_execution_status_and_do_not_mutate_state(self):
        state = terminal({'value': 5})
        before = deepcopy(state)
        self.assertEqual(evaluate([], state)['status'], 'UNCHECKED')
        rules = [check('value', 'eq', expected=0), check('value'), check('missing')]
        result = evaluate(rules, state)
        self.assertEqual((result['status'], result['total'], result['passed'], result['failed']),
                         ('FAILED', 3, 1, 2))
        self.assertEqual(before, state)
        self.assertNotIn('passed', rules[0])
        for status in ['FAILED', 'CANCELLED']:
            state['status'] = status
            self.assertEqual(evaluate([], state)['status'], status)
            self.assertEqual(evaluate([check('value')], state)['status'], status)


if __name__ == '__main__':
    unittest.main()
