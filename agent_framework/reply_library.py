"""Browse and compile one principal's marked replies in the current workspace."""
import json
import re

from .contracts import digest, identifier
from .reply_excerpt import _MAX_BYTES, _SECTIONS, _markdown, _output, _reading_part, _validate_options
from .runtime_config import ConfigConflict
from .task_text_search import excerpt
from .workspaces import assert_workspace_active


# Both the bookmark order and the inbox order use alias m for the candidate.
# Neither index is trusted to authorize the underlying run or conversation.
_TITLE_JOINS = '''
    LEFT JOIN task_names n ON n.tenant=m.tenant AND n.workspace=:workspace
        AND n.principal=m.principal AND n.run_id=m.task_id
    LEFT JOIN task_archives a ON a.tenant=m.tenant AND a.workspace=:workspace
        AND a.principal=m.principal AND a.run_id=m.task_id
'''

# Abandoning an unconfirmed send may create a header without materializing
# the first turn. Check that header's scope even for a virtual first turn.
_REPLY_JOINS = '''
    JOIN runs root ON root.tenant_id=m.tenant AND root.id=m.task_id
    JOIN runs r ON r.tenant_id=m.tenant AND r.id=m.run_id
    LEFT JOIN task_conversations c ON c.tenant=m.tenant AND c.id=m.task_id
    LEFT JOIN task_conversation_turns first ON first.tenant=m.tenant AND first.run_id=m.task_id
    LEFT JOIN task_conversation_turns t ON t.tenant=m.tenant AND t.task_id=m.task_id AND t.number=m.number
'''
_REPLY_CHECKS = '''
      AND json_extract(root.state,'$.run_id')=m.task_id
      AND json_extract(root.state,'$.tenant_id')=:tenant
      AND json_extract(root.state,'$.task.tenant_id')=:tenant
      AND json_extract(root.state,'$.task.principal')=:principal
      AND json_extract(root.state,'$.task.project_id')=:project
      AND json_type(root.state,'$.task.goal')='text'
      AND (json_extract(root.state,'$.task.conversation_context') IS NULL
           OR (json_extract(root.state,'$.task.conversation_context.task_id')=m.task_id
               AND json_extract(root.state,'$.task.conversation_context.turn')=1))
      AND (c.id IS NULL OR (c.workspace=:workspace AND c.project=:project AND c.principal=:principal))
      AND ((first.run_id IS NULL AND m.number=1 AND NOT EXISTS (
               SELECT 1 FROM task_conversation_turns sibling
               WHERE sibling.tenant=m.tenant AND sibling.task_id=m.task_id))
           OR (c.id IS NOT NULL AND first.task_id=m.task_id AND first.number=1
               AND t.run_id=m.run_id AND t.state='RUNNING'))
      AND (m.number=1)=(m.run_id=m.task_id)
      AND json_extract(r.state,'$.run_id')=m.run_id
      AND json_extract(r.state,'$.tenant_id')=:tenant
      AND json_extract(r.state,'$.task.tenant_id')=:tenant
      AND json_extract(r.state,'$.task.principal')=:principal
      AND json_extract(r.state,'$.task.project_id')=:project
      AND (m.number=1 OR (json_extract(r.state,'$.task.conversation_context.task_id')=m.task_id
                         AND json_extract(r.state,'$.task.conversation_context.turn')=m.number))
      AND r.version BETWEEN 0 AND 9007199254740991
      AND json_type(r.state,'$.version')='integer' AND r.version=json_extract(r.state,'$.version')
      AND json_extract(r.state,'$.status')='SUCCEEDED'
      AND NOT EXISTS (SELECT 1 FROM run_cancellations stop
                      WHERE stop.tenant_id=m.tenant AND stop.run_id=m.run_id)
'''

_VISIBLE = '''
    FROM reply_mark_order o
    CROSS JOIN reply_marks m USING (tenant,workspace,principal,task_id,number,revision)
    JOIN workspaces w ON w.tenant=o.tenant AND w.id=o.workspace AND w.project=:project
''' + _REPLY_JOINS + _TITLE_JOINS + '''
    WHERE o.tenant=:tenant AND o.workspace=:workspace AND o.principal=:principal
      AND m.marked=1
''' + _REPLY_CHECKS

_PREVIEW_COLUMNS = '''
           COALESCE(NULLIF(n.name,''),json_extract(root.state,'$.task.goal')) AS title,
           COALESCE(a.archived,0) AS archived,
           CASE WHEN json_type(r.state,'$.report.content')='text'
                THEN json_extract(r.state,'$.report.content') END AS content,
           CASE WHEN json_type(r.state,'$.report.answer')='text'
                THEN json_extract(r.state,'$.report.answer') END AS answer,
           CASE WHEN json_type(r.state,'$.report.sections')='object'
                THEN json_extract(r.state,'$.report.sections') END AS sections
'''
# Pages walk the scoped position index. Compilation instead uses the primary
# key of each chosen mark, regardless of how many other marks have been saved.
_ROWS = '''
    SELECT o.position,o.marked_at,m.task_id,m.run_id,m.number,m.revision,
           r.version AS checkpoint_version,
           (json_array_length(r.state,'$.report.citations')>0
            OR json_array_length(r.state,'$.report.claims')>0) AS has_sources,
''' + _PREVIEW_COLUMNS + _VISIBLE + '''
      AND o.position<=:start AND (:archived IS NULL OR COALESCE(a.archived,0)=:archived)
    ORDER BY o.position DESC
'''
_REPORT = '''
    SELECT json_extract(r.state,'$.report') AS report
''' + _VISIBLE + '''
      AND o.task_id=:task_id AND o.number=:number AND o.revision=:revision
      AND m.run_id=:run_id AND r.version=:checkpoint_version AND json_type(r.state,'$.report')='object'
'''


class ReplySelectionConflict(ConfigConflict):
    """Expose the position in the user's list without revealing any stored detail."""
    def __init__(self, position, message):
        super().__init__(f'第 {position} 条回复{message}')
        self.position = position


def _scope(app):
    return {'tenant': app.tenant, 'workspace': app.workspace['id'], 'principal': app.principal,
            'project': app.workspace['project_id']}


def _preview(row, needle):
    body = next((row[k] for k in ('content', 'answer')
                 if isinstance(row[k], str) and row[k].strip()), '')
    if not body:
        try:
            sections = json.loads(row['sections'])
        except (ValueError, TypeError):
            return None
        if not isinstance(sections, dict):
            return None
        body = '\n\n'.join(sections[k] for k in _SECTIONS if isinstance(sections.get(k), str))
    if not body.strip():
        return None
    if needle:
        hit = excerpt(body, needle)
        if hit:
            return json.loads(hit)
        if needle not in row['title'].lower():
            return None
    text = body.strip()
    return {'before': text[:160] + ('…' if len(text) > 160 else ''), 'match': '', 'after': ''}


def _cursor(scope, needle, position):
    # Bind to the account and filters without placing the search text in the cursor.
    return f'{position}.' + digest(['reply-library', scope, needle, position])


def page(app, params):
    if (not isinstance(params, dict) or set(params) - {'search', 'visibility', 'limit', 'cursor'}
            or any(not isinstance(v, list) or len(v) != 1 or not isinstance(v[0], str)
                   for v in params.values())):
        raise ValueError('已标记回复查询参数无效')
    search = params.get('search', [''])[0].strip()
    if len(search) > 200:
        raise ValueError('搜索关键词不能超过 200 个字符')
    needle = search.lower()
    limit = params.get('limit', ['25'])[0]
    if not re.fullmatch(r'[1-9][0-9]?', limit) or int(limit) > 50:
        raise ValueError('每页显示 1 到 50 条回复')
    limit = int(limit)
    visibility = params.get('visibility', ['all'])[0]
    if visibility not in ('all', 'archived', 'active'):
        raise ValueError('请选择有效的归档范围')
    scope = {**_scope(app), 'archived': None if visibility == 'all' else int(visibility == 'archived')}
    start = 2**63 - 1
    if 'cursor' in params:
        cursor = params['cursor'][0]
        match = re.fullmatch(r'([1-9][0-9]{0,18})\.[a-f0-9]{64}', cursor)
        if (not match or int(match[1]) > start
                or cursor != _cursor(scope, needle, int(match[1]))):
            raise ValueError('分页位置无效或筛选条件已变化，请返回第一页')
        start = int(match[1]) - 1
    items, next_cursor = [], None
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        for row in db.execute(_ROWS, {**scope, 'start': start}):
            preview = _preview(row, needle)
            if not preview:
                continue
            if len(items) == limit:
                next_cursor = _cursor(scope, needle, last)
                break
            last = row['position']
            items.append({'task_id': row['task_id'], 'run_id': row['run_id'], 'number': row['number'],
                          'revision': row['revision'], 'marked_at': row['marked_at'],
                          'checkpoint_version': row['checkpoint_version'], 'has_sources': bool(row['has_sources']),
                          'title': row['title'], 'archived': bool(row['archived']), **preview})
    return {'items': items, 'next_cursor': next_cursor}


def _validate_selection(data):
    _validate_options(data)
    if not isinstance(data['items'], list) or not 1 <= len(data['items']) <= 50:
        raise ValueError('每次可选择 1 到 50 条已标记回复。')
    runs, turns = set(), set()
    for item in data['items']:
        if not isinstance(item, dict) or set(item) != {'task_id', 'number', 'run_id', 'revision', 'checkpoint_version'}:
            raise ValueError('请提供任务、轮次、运行编号、标记版本和执行版本。')
        try:
            task, run = identifier(item['task_id']), identifier(item['run_id'])
        except ValueError:
            raise ValueError('任务或运行编号无效。') from None
        for key, minimum in (('number', 1), ('revision', 1), ('checkpoint_version', 0)):
            if type(item[key]) is not int or not minimum <= item[key] <= 2**53 - 1:
                raise ValueError('所选回复的轮次或版本无效。')
        turn = (task, item['number'])
        if run in runs or turn in turns:
            raise ValueError('不能重复选择同一条回复。')
        runs.add(run)
        turns.add(turn)


def compile_replies(app, data):
    """Return one verbatim preview in selection order or reject the entire set."""
    _validate_selection(data)
    items, sources = data['items'], data['sources']
    scope, parts, size = _scope(app), [], 0
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, scope['tenant'], scope['workspace'])
        for index, item in enumerate(items, 1):
            row = db.execute(_REPORT, {**scope, **item}).fetchone()
            if not row:
                raise ReplySelectionConflict(index, '或标记已变化，请移出这条回复。需要保留时，返回列表刷新后重新勾选。')
            report = json.loads(row['report'])
            heading = f'回复 {index}'
            try:
                if 'format' in data:
                    part, size = _reading_part(report, data, heading, size, _MAX_BYTES)
                else:
                    part = _markdown(report, sources)
                    if len(items) > 1:
                        part = f'## {heading}\n\n{part}'
                    size += len(part.encode('utf-8')) + (2 if parts else 0)
                    if size > _MAX_BYTES:
                        raise ValueError('合并后的 Markdown 超过 4 MiB，请减少选择或分次导出。')
            except ConfigConflict:
                raise ReplySelectionConflict(index, '的内容或来源不完整，请核对后重试或移出这条回复。') from None
            parts.append(part)
    return _output(data, parts)
