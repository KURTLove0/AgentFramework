"""Declarative, read-only checks against the terminal state of a canvas run."""
from itertools import islice
import json
import math
import operator
import re

from .contracts import canonical, identifier


_PRESENCE = {'exists', 'not_exists'}
_COMPARE = {'gt': operator.gt, 'gte': operator.ge, 'lt': operator.lt, 'lte': operator.le}
_OPS = _PRESENCE | _COMPARE.keys() | {'eq', 'ne', 'contains', 'not_contains'}
_KEY = re.compile(r'[A-Za-z_$][A-Za-z0-9_$]*')
_INDEX = re.compile(r'\[(0|[1-9][0-9]*)\]')
_STRING = json.JSONDecoder()
_MISSING = object()
_MAX_PATH = 1024
_MAX_RULE_BYTES = 96000
_PATH_ERROR = '字段路径无效，请使用 content、items[0].title 或 ["a.b"]，留空表示完整输出'


def _parts(path):
    """Only JSON object keys and nonnegative array indexes. No expressions."""
    if not isinstance(path, str) or len(path) > _MAX_PATH:
        raise ValueError(_PATH_ERROR)
    parts = []
    pos = 0
    while pos < len(path):
        if len(parts) >= 32:
            raise ValueError('字段路径不能超过 32 层')
        if path.startswith('["', pos):
            try:
                key, pos = _STRING.raw_decode(path, pos + 1)
                key.encode('utf-8')
            except ValueError:
                raise ValueError(_PATH_ERROR) from None
            if not path.startswith(']', pos) or '\0' in key:
                raise ValueError(_PATH_ERROR)
            pos += 1
        elif match := _INDEX.match(path, pos):
            key, pos = int(match[1]), match.end()
        else:
            if pos:
                if path[pos] != '.':
                    raise ValueError(_PATH_ERROR)
                pos += 1
            match = _KEY.match(path, pos)
            if match is None:
                raise ValueError(_PATH_ERROR)
            key, pos = match[0], match.end()
        parts.append(key)
    return parts


def _expected(value, depth=0):
    if depth > 32:
        raise ValueError('预期值嵌套不能超过 32 层')
    if isinstance(value, dict):
        for key, child in value.items():
            if not isinstance(key, str) or '\0' in key:
                raise ValueError('预期值包含无效字段名')
            _expected(child, depth + 1)
    elif isinstance(value, list):
        for child in value:
            _expected(child, depth + 1)
    elif isinstance(value, str):
        if '\0' in value:
            raise ValueError('预期值不能包含空字符')
    elif value is not None and type(value) not in (bool, int) and not (
            type(value) is float and math.isfinite(value)):
        raise ValueError('预期值必须是有效 JSON，数字须为有限值')


def validate(rules, node_ids):
    """Recheck stored rules with node_ids=None so removed targets can fail in the report."""
    if not isinstance(rules, list):
        raise ValueError('断言规则必须为列表')
    for index, rule in enumerate(rules, 1):
        try:
            if not isinstance(rule, dict):
                raise ValueError('规则必须为对象')
            op = rule.get('op')
            if not isinstance(op, str) or op not in _OPS:
                raise ValueError('请选择有效的断言方式')
            keys = {'node_id', 'path', 'op'}
            if op not in _PRESENCE:
                keys.add('expected')
            if set(rule) != keys:
                raise ValueError('断言字段缺失或包含额外参数')
            node_id = identifier(rule['node_id'])
            if node_ids is not None and node_id not in node_ids:
                raise ValueError('请从当前画布中选择节点')
            _parts(rule['path'])
            if op in _PRESENCE:
                continue
            value = rule['expected']
            _expected(value)
            if op in _COMPARE and type(value) not in (int, float):
                raise ValueError('数值比较需要填写数字')
            if op in ('contains', 'not_contains') and value == '':
                raise ValueError('包含判断需要非空预期值')
            if len(canonical(value).encode()) > 48000:
                raise ValueError('单个预期值不能超过 48,000 字节')
        except ValueError as error:
            raise ValueError(f'第 {index} 条断言，{error}') from None
    encoded = canonical(rules)
    if len(encoded.encode()) > _MAX_RULE_BYTES:
        raise ValueError('每组断言规则不能超过 96,000 字节')
    return json.loads(encoded)


def _lookup(value, parts):
    for key in parts:
        if isinstance(key, str) and isinstance(value, dict):
            value = value.get(key, _MISSING)
        elif isinstance(key, int) and isinstance(value, list) and key < len(value):
            value = value[key]
        else:
            return _MISSING
    return value


def resolve(output, path):
    """Keep absent fields distinct from explicit null, false, zero and empty strings."""
    return _lookup(output, _parts(path))


def from_output(node_id, output, paths):
    """Project only selected leaves. An object comparison would reintroduce omitted fields."""
    if not isinstance(paths, list) or not paths:
        raise ValueError('请至少选择一个输出字段')
    rules, seen = [], set()
    for path in paths:
        parts = tuple(_parts(path))
        if not parts:
            raise ValueError('请选择具体的输出字段')
        if parts in seen:
            raise ValueError('请勿重复选择同一字段')
        seen.add(parts)
        value = _lookup(output, parts)
        if value is _MISSING:
            raise ValueError('所选字段在本次输出中不存在，请重新选择')
        if isinstance(value, (dict, list)) and value:
            raise ValueError('请展开对象或数组并选择需要校验的子字段')
        rules.append(dict(node_id=node_id, path=path, op='eq', expected=value))
    return rules


def _differences(actual, expected, path):
    """Yield paths only, never copies of the observed output or source data."""
    if isinstance(actual, dict) and isinstance(expected, dict):
        for key in sorted(actual.keys() | expected.keys()):
            part = ('.' if path else '') + key if _KEY.fullmatch(key) else '[' + canonical(key) + ']'
            yield from _differences(actual.get(key, _MISSING), expected.get(key, _MISSING), path + part)
    elif isinstance(actual, list) and isinstance(expected, list):
        for i in range(max(len(actual), len(expected))):
            left = actual[i] if i < len(actual) else _MISSING
            right = expected[i] if i < len(expected) else _MISSING
            yield from _differences(left, right, f'{path}[{i}]')
    elif actual != expected or isinstance(actual, bool) != isinstance(expected, bool):
        # JSON has one number type, but Python considers True == 1 and False == 0.
        yield path


def _check(rule, state):
    path, op = rule['path'], rule['op']
    node = state['nodes'].get(rule['node_id'])
    if not node:
        return '当前画布中已无此节点', [path]
    if state.get('output_unavailable') or node.get('output_unavailable'):
        return '节点输出已不可用', [path]
    if node['status'] != 'SUCCEEDED' or node.get('output') is None:
        return '节点未成功执行或没有输出', [path]
    value = resolve(node['output'], path)
    if op == 'exists':
        return ('字段不存在', [path]) if value is _MISSING else ('', [])
    if op == 'not_exists':
        return ('字段实际存在', [path]) if value is not _MISSING else ('', [])
    if value is _MISSING:
        return '字段不存在', [path]
    expected = rule['expected']
    if op == 'eq':
        fields = list(islice(_differences(value, expected, path), 80))
        return ('输出与预期不一致', fields) if fields else ('', [])
    if op == 'ne':
        passed = next(_differences(value, expected, path), None) is not None
    elif op in _COMPARE:
        if type(value) not in (int, float) or type(value) is float and not math.isfinite(value):
            return '实际值不是有限数字', [path]
        passed = _COMPARE[op](value, expected)
    elif op in ('contains', 'not_contains'):
        if isinstance(value, str) and isinstance(expected, str):
            found = expected in value
        elif isinstance(value, list):
            found = any(next(_differences(item, expected, ''), None) is None for item in value)
        else:
            return '包含判断需要两个字符串，或在数组中查找成员', [path]
        passed = found == (op == 'contains')
    else:
        raise ValueError('断言方式无效')
    return ('', []) if passed else ('实际值不符合断言', [path])


def evaluate(rules, state):
    """Verdicts are separate from execution status and do not stop later test cases."""
    results = []
    # Bound expansion of long common key prefixes across nested diffs. When a
    # subpath won't fit, the rule's own path still identifies the mismatched value.
    budget = _MAX_RULE_BYTES
    for rule in rules:
        try:
            message, fields = _check(rule, state)
            size = sum(len(field.encode()) for field in fields)
            if size > budget or any(len(field) > _MAX_PATH for field in fields):
                fields = [rule['path']]
            else:
                budget -= size
        except (ValueError, TypeError, KeyError, RecursionError):
            message, fields = '无法核对输出，请检查断言配置', [rule['path']]
        results.append(dict(rule, passed=not message, message=message or '通过', fields=fields))
    passed = sum(item['passed'] for item in results)
    failed = len(results) - passed
    if state['status'] == 'CANCELLED':
        status = 'CANCELLED'
    elif state['status'] != 'SUCCEEDED' or failed or state.get('output_unavailable'):
        status = 'FAILED'
    else:
        status = 'PASSED' if results else 'UNCHECKED'
    return dict(status=status, total=len(results), passed=passed, failed=failed, results=results)
