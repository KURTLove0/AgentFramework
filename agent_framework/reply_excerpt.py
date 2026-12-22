"""Project explicitly selected replies for Markdown and offline reading."""
import json

from .contracts import identifier
from .reply_marks import authorized_root
from .runtime_config import ConfigConflict


_SECTIONS = {
    'summary': '评估摘要', 'impact': '影响范围', 'risks': '风险分析',
    'test_results': '测试结果', 'rollback': '回滚方案', 'recommendation': '处理建议',
}
_CLAIMS = {
    'version': '版本', 'service': '服务', 'dependencies': '依赖',
    'tests': '测试', 'rollback': '回滚',
}
_INCOMPLETE = '所选回复的内容或来源不完整，请重新核对。'
_MAX_BYTES = 4 * 1024 * 1024


def _validate_options(data):
    if (not isinstance(data, dict) or set(data) - {'format'} != {'items', 'sources'}
            or type(data['sources']) is not bool):
        raise ValueError('请提供所选回复及是否附带来源。')
    if 'format' in data and data['format'] != 'reading':
        raise ValueError('回复导出格式无效。')


def _validate(data):
    _validate_options(data)
    if not isinstance(data['items'], list) or not data['items']:
        raise ValueError('请至少选择一条回复。')
    previous = 0
    seen = set()
    for item in data['items']:
        if not isinstance(item, dict) or set(item) != {'number', 'run_id', 'checkpoint_version'}:
            raise ValueError('请提供轮次、运行编号和执行版本。')
        number = item['number']
        version = item['checkpoint_version']
        run_id = identifier(item['run_id'])
        if type(number) is not int or not previous < number <= 9007199254740991 or run_id in seen:
            raise ValueError('请按轮次顺序选择回复，不能重复。')
        if type(version) is not int or not 0 <= version <= 9007199254740991:
            raise ValueError('所选回复的执行版本无效。')
        previous = number
        seen.add(run_id)


def _text(value):
    if not isinstance(value, str) or not value.strip():
        raise ConfigConflict(_INCOMPLETE)
    return value


def _entries(report, key):
    values = report.get(key, [])
    if not isinstance(values, list):
        raise ConfigConflict(_INCOMPLETE)
    return values


def _claim_value(value):
    if type(value) is int and value >= 0:
        return str(value)
    if isinstance(value, list):
        return '、'.join(_text(text) for text in value) or '无'
    if isinstance(value, dict) and all(type(value.get(k)) is int and value[k] >= 0 for k in ('passed', 'failed')):
        return f"通过 {value['passed']} 项，失败 {value['failed']} 项"
    return _text(value)


def _sources(report, structured):
    for entry in _entries(report, 'claims' if structured else 'citations'):
        if not isinstance(entry, dict):
            raise ConfigConflict(_INCOMPLETE)
        ref = _text(entry.get('evidence_ref'))
        if structured:
            label = _CLAIMS.get(_text(entry.get('path')))
            if not label:
                raise ConfigConflict(_INCOMPLETE)
            text = _claim_value(entry.get('value'))
        else:
            label = _text(entry.get('asset_ref'))
            text = _text(entry.get('quote'))
        yield {'label': label, 'ref': ref, 'text': text}


def _section(report, sources):
    # A generated title or question can contain the original prompt. Project
    # only the reply fields, including the fixed sections of change reports.
    structured = 'content' not in report and 'answer' not in report
    if structured:
        sections = report.get('sections')
        if not isinstance(sections, dict):
            raise ConfigConflict(_INCOMPLETE)
        body = '\n\n'.join(f'### {label}\n\n{_text(sections[key])}'
                           for key, label in _SECTIONS.items() if key in sections)
    else:
        body = report.get('content', report.get('answer'))
    return {'body': _text(body),
            'sources': list(_sources(report, structured)) if sources else [],
            'limitations': [_text(note) for note in _entries(report, 'limitations')]}


def _section_markdown(section):
    parts = [section['body']]
    if section['sources']:
        parts.append('### 来源')
        parts.extend(f"{ref['label']} [{ref['ref']}]\n\n{ref['text']}" for ref in section['sources'])
    if section['limitations']:
        parts.extend(['### 限制与说明', *section['limitations']])
    return '\n\n'.join(parts)


def _markdown(report, sources):
    return _section_markdown(_section(report, sources))


def _reading_part(report, data, heading, prior_size, limit):
    # Only measure the equivalent Markdown. User text, including fabricated
    # headings and unclosed code fences, never defines a section boundary.
    section = _section(report, data['sources'])
    size = prior_size + len(_section_markdown(section).encode('utf-8'))
    if len(data['items']) > 1:
        size += len(f'## {heading}\n\n'.encode('utf-8')) + (2 if prior_size else 0)
    if size > limit:
        raise ValueError('阅读版内容超过 4 MiB，请减少选择或分次导出。')
    return {'heading': heading, **section}, size


def _output(data, parts):
    result = {'items': data['items'], 'sources': data['sources']}
    if 'format' in data:
        return {**result, 'format': 'reading', 'sections': parts}
    return {**result, 'markdown': '\n\n'.join(parts)}


def _reply(db, scope, item):
    # Dispatch state stays RUNNING once a turn has been materialized. The
    # checkpoint determines its final outcome. The first turn may be virtual.
    row = db.execute('''SELECT json_extract(r.state,'$.report') AS report
        FROM runs r LEFT JOIN task_conversation_turns t
          ON t.tenant=r.tenant_id AND t.run_id=r.id
        WHERE r.tenant_id=:tenant AND r.id=:run_id
          AND json_extract(r.state,'$.task.principal')=:principal
          AND json_extract(r.state,'$.task.project_id')=:project
          AND json_extract(r.state,'$.run_id')=:run_id
          AND (:number=1)=(r.id=:task_id)
          AND r.version=:checkpoint_version AND json_extract(r.state,'$.version')=:checkpoint_version
          AND json_extract(r.state,'$.status')='SUCCEEDED' AND json_type(r.state,'$.report')='object'
          AND NOT EXISTS (SELECT 1 FROM run_cancellations c WHERE c.tenant_id=r.tenant_id AND c.run_id=r.id)
          AND ((t.task_id=:task_id AND t.number=:number AND t.state='RUNNING')
               OR (t.run_id IS NULL AND :number=1 AND r.id=:task_id))
          AND ((:number=1 AND r.id=:task_id AND json_extract(r.state,'$.task.conversation_context') IS NULL)
               OR (json_extract(r.state,'$.task.conversation_context.task_id')=:task_id
                   AND json_extract(r.state,'$.task.conversation_context.turn')=:number))''',
                     {**scope, **item}).fetchone()
    if not row:
        raise ConfigConflict(f"第 {item['number']} 轮已变化或尚未完成，请刷新后重新选择。")
    return json.loads(row['report'])


def build(app, task_id, data):
    _validate(data)
    scope = {'tenant': app.tenant, 'principal': app.principal,
             'project': app.workspace['project_id'], 'task_id': task_id}
    replies, size = [], 0
    with app.control_store.read_snapshot() as db:
        authorized_root(app, task_id, db)
        for item in data['items']:
            report = _reply(db, scope, item)
            heading = f"第 {item['number']} 轮回复"
            if 'format' in data:
                part, size = _reading_part(report, data, heading, size, _MAX_BYTES)
            else:
                part = _markdown(report, data['sources'])
                if len(data['items']) > 1:
                    part = f'## {heading}\n\n{part}'
            replies.append(part)
    return {'task_id': task_id, **_output(data, replies)}
