"""Per-reply reading state, independent of task state and personal bookmarks."""
import json
import math
import re
from types import SimpleNamespace

from . import reply_marks
from .contracts import digest, identifier
from .reply_excerpt import _SECTIONS
from .reply_library import (_PREVIEW_COLUMNS, _REPLY_CHECKS, _REPLY_JOINS,
                            _TITLE_JOINS, _preview, _scope)
from .runtime_config import ConfigConflict
from .workspaces import assert_workspace_active


# Only count text that can be displayed by _preview. SQLite trim() defaults
# to ASCII spaces, so include all whitespace stripped by Python str.strip().
_SPACE = ('char(9,10,11,12,13,28,29,30,31,32,133,160,5760,8192,8193,8194,8195,'
          '8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)')
_HAS_BODY = ' OR '.join(
    f"(json_type(r.state,'$.report.{key}')='text' AND trim(json_extract(r.state,'$.report.{key}'),{_SPACE})<>'')"
    for key in ('content', 'answer', *('sections.' + key for key in _SECTIONS))
)

# A tenant/project pair maps to a unique workspace. Using the project from
# the run also covers CLI runs whose workspace has yet to be registered.
_INSERT = '''
    INSERT OR IGNORE INTO reply_inbox
        (tenant,project,principal,task_id,run_id,number,received_at,read)
    SELECT r.tenant_id,json_extract(r.state,'$.task.project_id'),
           json_extract(r.state,'$.task.principal'),
           COALESCE(json_extract(r.state,'$.task.conversation_context.task_id'),r.id),
           r.id,COALESCE(json_extract(r.state,'$.task.conversation_context.turn'),1),
           :received_at,:read
    FROM runs r
    WHERE NOT EXISTS (SELECT 1 FROM reply_inbox old
                      WHERE old.tenant=r.tenant_id AND old.run_id=r.id)
      AND json_valid(r.state) AND json_extract(r.state,'$.status')='SUCCEEDED'
      AND NOT EXISTS (SELECT 1 FROM run_cancellations stop
                      WHERE stop.tenant_id=r.tenant_id AND stop.run_id=r.id)
      AND (''' + _HAS_BODY + ')'


def schema(store):
    with store.transaction() as db:
        db.execute('''CREATE TABLE IF NOT EXISTS reply_inbox(
            position INTEGER PRIMARY KEY, tenant TEXT NOT NULL, project TEXT NOT NULL,
            principal TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT NOT NULL,
            number INTEGER NOT NULL, received_at REAL, read INTEGER NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0, UNIQUE(tenant,run_id))''')
        db.execute('''CREATE INDEX IF NOT EXISTS inbox_by_status
            ON reply_inbox(tenant,project,principal,read,position)''')
        db.execute('''CREATE INDEX IF NOT EXISTS inbox_by_position
            ON reply_inbox(tenant,project,principal,position)''')
        db.execute('''CREATE INDEX IF NOT EXISTS inbox_by_task
            ON reply_inbox(tenant,task_id,number)''')
        # Older writers left no receipt. Use the order of completion events
        # when available and run insertion order otherwise. Never replace
        # an existing receipt or infer a delivery time from a later checkpoint.
        db.execute(_INSERT + '''
            ORDER BY (SELECT MIN(e.rowid) FROM events e
                      WHERE e.tenant_id=r.tenant_id AND e.run_id=r.id
                        AND e.kind IN ('run.succeeded','task.verified')), r.rowid''',
                   {'received_at': None, 'read': 1})


def receive(db, state):
    """Record the first successful checkpoint in the same write transaction."""
    # A standalone runtime need not have initialized the web application.
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reply_inbox'").fetchone():
        db.execute(_INSERT + ' AND r.tenant_id=:tenant AND r.id=:run_id',
                   {'tenant': state['tenant_id'], 'run_id': state['run_id'],
                    'received_at': state['updated_at'], 'read': 0})


# Recheck the live run and turn bindings even for counts and receipts.
_SELECT = '''SELECT m.task_id,m.run_id,m.number,m.revision,m.read,r.version AS checkpoint_version'''
_FROM = '''
    FROM reply_inbox m
    JOIN workspaces w ON w.tenant=m.tenant AND w.project=m.project AND w.id=:workspace
''' + _REPLY_JOINS
_CHECKS = '''
    WHERE m.tenant=:tenant AND m.project=:project AND m.principal=:principal AND w.deleted=0
      AND typeof(m.number)='integer' AND m.number BETWEEN 1 AND 9007199254740991
      AND typeof(m.revision)='integer' AND m.revision BETWEEN 0 AND 9007199254740991
      AND typeof(m.read)='integer' AND m.read BETWEEN 0 AND 1
      AND (first.run_id IS NULL OR first.state='RUNNING')
      AND json_valid(root.state) AND json_valid(r.state)
      AND json_type(root.state,'$.run_id')='text' AND json_type(r.state,'$.run_id')='text'
      AND (json_extract(root.state,'$.task.conversation_context') IS NULL OR
           (json_type(root.state,'$.task.conversation_context.task_id')='text' AND
            json_type(root.state,'$.task.conversation_context.turn')='integer'))
      AND (m.number=1 OR (json_type(r.state,'$.task.conversation_context.task_id')='text'
                          AND json_type(r.state,'$.task.conversation_context.turn')='integer'))
''' + _REPLY_CHECKS + ' AND (' + _HAS_BODY + ')'
_ONE = _SELECT + _FROM + _CHECKS + '''
    AND m.task_id=:task_id AND m.number=:number AND m.run_id=:run_id AND r.version=:checkpoint_version
'''
_MARK_JOIN = '''
    LEFT JOIN reply_marks b ON b.tenant=m.tenant AND b.workspace=:workspace AND b.principal=m.principal
        AND b.task_id=m.task_id AND b.number=m.number AND b.run_id=m.run_id
        AND typeof(b.revision)='integer' AND b.revision BETWEEN 0 AND 9007199254740991
        AND typeof(b.marked)='integer' AND b.marked IN (0,1)
'''
# Read only the extra display fields after reply_quote.resolve has authorized
# this exact inbox entry, including the underlying checkpoint and its sources.
_DETAIL = _SELECT + ''',m.received_at,
    COALESCE(NULLIF(n.name,''),json_extract(root.state,'$.task.goal')) AS title,
    COALESCE(a.archived,0) AS archived,
    CASE WHEN json_type(r.state,'$.report.limitations') IS NULL THEN '[]'
         WHEN json_type(r.state,'$.report.limitations')='array'
         THEN json_extract(r.state,'$.report.limitations') END AS limitations
''' + _FROM + _TITLE_JOINS + '''
    WHERE m.tenant=:tenant AND m.principal=:principal AND m.project=:project
      AND m.task_id=:task_id AND m.run_id=:run_id AND m.number=:number AND r.version=:checkpoint_version
'''


def _receipt(row):
    return {'task_id': row['task_id'], 'run_id': row['run_id'], 'number': row['number'],
            'revision': row['revision'], 'checkpoint_version': row['checkpoint_version'],
            'read': bool(row['read'])}


def unread_count(app, db):
    """Count all visible unread replies, including those in archived tasks."""
    assert_workspace_active(db, app.tenant, app.workspace['id'])
    return db.execute('SELECT COUNT(*)' + _FROM + _CHECKS + ' AND m.read=0', _scope(app)).fetchone()[0]


def read(app, task_id, db):
    """Project an already authorized conversation within its detail snapshot."""
    items = []
    if app.control_store._optional_table_available(db, 'reply_inbox'):
        rows = db.execute(_SELECT + _FROM + _CHECKS + ' AND m.task_id=:task_id ORDER BY m.number',
                          {**_scope(app), 'task_id': task_id})
        items = [_receipt(row) for row in rows]
    return {'task_id': task_id, 'items': items}


def _cursor(scope, needle, position):
    return f'{position}.' + digest(['reply-inbox', scope, needle, position])


def _selected(app, db, workspace_id):
    # Resolve the project in the caller's snapshot, without initializing a
    # scoped agent registry on a read path. HTTP defaults to the first active space.
    selected = app.workspace['id'] if workspace_id is None else workspace_id
    workspace = db.execute('''SELECT id,project AS project_id FROM workspaces
        WHERE tenant=? AND deleted=0 AND (?='' OR id=?) ORDER BY created,id LIMIT 1''',
        (app.tenant, selected, selected)).fetchone()
    if not workspace:
        raise KeyError('workspace unavailable')
    return SimpleNamespace(tenant=app.tenant, principal=app.principal, workspace=workspace,
                           control_store=app.control_store)


def page(app, params, *, workspace_id=None):
    if (not isinstance(params, dict) or set(params) - {'search', 'visibility', 'status', 'mark', 'limit', 'cursor'}
            or any(not isinstance(v, list) or len(v) != 1 or not isinstance(v[0], str)
                   for v in params.values())):
        raise ValueError('回复收件箱查询参数无效')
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
    status = params.get('status', ['unread'])[0]
    if status not in ('all', 'read', 'unread'):
        raise ValueError('请选择有效的阅读状态')
    mark = params.get('mark', [None])[0]
    if mark not in (None, 'all', 'marked', 'unmarked'):
        raise ValueError('请选择有效的标记状态')
    with app.control_store.read_snapshot() as db:
        if workspace_id is not None:
            app = _selected(app, db, workspace_id)
        return _page(app, db, params, needle, limit, visibility, status, mark)


def _page(app, db, params, needle, limit, visibility, status, mark):
    scope = {**_scope(app), 'archived': None if visibility == 'all' else int(visibility == 'archived'),
             'read': None if status == 'all' else int(status == 'read')}
    # Preserve the cursor contract for old clients. Explicit "all" also
    # requests a different row shape, so it cannot reuse a legacy cursor.
    if mark is not None:
        scope.update(mark=mark, limit=limit)
    start = 2**63 - 1
    if 'cursor' in params:
        cursor = params['cursor'][0]
        match = re.fullmatch(r'([1-9][0-9]{0,18})\.[a-f0-9]{64}', cursor)
        if (not match or int(match[1]) > start
                or cursor != _cursor(scope, needle, int(match[1]))):
            raise ValueError('分页位置无效或筛选条件已变化，请返回第一页')
        start = int(match[1]) - 1
    query = _SELECT + ',m.position,m.received_at,' + _PREVIEW_COLUMNS
    join = ''
    if mark is not None:
        if app.control_store._optional_table_available(db, 'reply_marks'):
            query += ',COALESCE(b.revision,0) AS mark_revision,COALESCE(b.marked,0) AS marked'
            join = _MARK_JOIN
        else:
            query += ',0 AS mark_revision,0 AS marked'
    query += _FROM + _TITLE_JOINS + join + _CHECKS
    if mark in ('marked', 'unmarked'):
        query += ' AND COALESCE(b.marked,0)=:marked' if join else ' AND 0=:marked'
    if status != 'all':
        query += ' AND m.read=:read'
    if visibility != 'all':
        query += ' AND COALESCE(a.archived,0)=:archived'
    query += ' AND m.position<=:start ORDER BY m.position DESC'
    items, next_cursor = [], None
    count = unread_count(app, db)
    for row in db.execute(query, {**scope, 'start': start, 'marked': int(mark == 'marked')}):
        preview = _preview(row, needle)
        if not preview:
            continue
        if len(items) == limit:
            next_cursor = _cursor(scope, needle, last)
            break
        last = row['position']
        item = {**_receipt(row), 'received_at': row['received_at'], 'title': row['title'],
                'archived': bool(row['archived']), **preview}
        if mark is not None:
            item['mark'] = {'number': row['number'], 'run_id': row['run_id'],
                            'revision': row['mark_revision'], 'marked': bool(row['marked'])}
        items.append(item)
    return {'items': items, 'next_cursor': next_cursor, 'unread_count': count}


def _validate_reference(item):
    try:
        identifier(item['task_id'])
        identifier(item['run_id'])
    except ValueError:
        raise ValueError('任务或运行编号无效') from None
    for key, minimum in (('number', 1), ('checkpoint_version', 0), ('revision', 0)):
        if key in item and (type(item[key]) is not int or not minimum <= item[key] <= 2**53 - 1):
            raise ValueError('所选回复的轮次或版本无效')


def _validate(data, write):
    keys = {'items', 'read'} if write else {'items'}
    if not isinstance(data, dict) or set(data) != keys or (write and type(data['read']) is not bool):
        raise ValueError('请提供有效的回复收件箱参数')
    if not isinstance(data['items'], list) or not 1 <= len(data['items']) <= 50:
        raise ValueError('每次可选择 1 到 50 条回复')
    runs, turns = set(), set()
    for item in data['items']:
        if not isinstance(item, dict) or set(item) != {'task_id', 'number', 'run_id', 'revision', 'checkpoint_version'}:
            raise ValueError('请提供任务、轮次、运行编号、阅读版本和执行版本')
        _validate_reference(item)
        turn = (item['task_id'], item['number'])
        if item['run_id'] in runs or turn in turns:
            raise ValueError('不能重复选择同一条回复')
        runs.add(item['run_id'])
        turns.add(turn)


def _current(app, db, items):
    scope = _scope(app)
    assert_workspace_active(db, scope['tenant'], scope['workspace'])
    result = []
    for item in items:
        row = db.execute(_ONE, {**scope, **item}).fetchone()
        if not row:
            raise ConfigConflict('所选回复已变化或不可用，请刷新后核对')
        result.append(_receipt(row))
    return result


def lookup(app, data):
    """Reconcile lost acknowledgements without replaying a write."""
    _validate(data, False)
    with app.control_store.read_snapshot() as db:
        items = _current(app, db, data['items'])
        return {'items': items, 'unread_count': unread_count(app, db)}


def _verified(app, data, workspace_id, db):
    # The quote resolver itself imports the inbox authorization query.
    from .reply_quote import resolve, _UNAVAILABLE

    try:
        scope = _selected(app, db, workspace_id)
    except KeyError:
        raise ConfigConflict(_UNAVAILABLE) from None
    if not app.control_store._optional_table_available(db, 'reply_inbox'):
        raise ConfigConflict(_UNAVAILABLE)
    reference = {key: data[key] for key in ('run_id', 'number', 'checkpoint_version')}
    reply, _ = resolve(scope, data['task_id'], reference, db)
    return scope, reply


def _validate_mark(data, write):
    keys = {'task_id', 'run_id', 'number', 'checkpoint_version'}
    if write:
        keys.update(('revision', 'marked'))
    if not isinstance(data, dict) or set(data) != keys or (write and type(data['marked']) is not bool):
        raise ValueError('请提供有效的收件箱回复标记参数')
    _validate_reference(data)


def mark_lookup(app, data, *, workspace_id=None):
    """Reconcile a lost mark response without touching the bookmark or reading state."""
    _validate_mark(data, False)
    with app.control_store.read_snapshot() as db:
        scope, _ = _verified(app, data, workspace_id, db)
        mark = reply_marks.current(scope, data['task_id'], data['number'], data['run_id'], db)
        return {'task_id': data['task_id'], 'checkpoint_version': data['checkpoint_version'], 'mark': mark}


def mark(app, data, *, workspace_id=None):
    """A replay must still be authorized at the original execution checkpoint."""
    _validate_mark(data, True)
    with app.lock, app.control_store.transaction() as db:
        scope, _ = _verified(app, data, workspace_id, db)
        saved = reply_marks.set_mark(scope, data['task_id'], data['number'], data['run_id'],
                                     data['revision'], data['marked'], db)
        return {'task_id': data['task_id'], 'checkpoint_version': data['checkpoint_version'], 'mark': saved}


def preview(app, data, *, workspace_id=None):
    """Read one verified reply. Opening it never acknowledges delivery."""
    from .reply_quote import _UNAVAILABLE

    _validate({'items': [data]}, False)
    with app.control_store.read_snapshot() as db:
        scope, reply = _verified(app, data, workspace_id, db)
        row = db.execute(_DETAIL, {**_scope(scope), **data}).fetchone()
        if (not row or row['revision'] < data['revision'] or row['limitations'] is None
                or not isinstance(row['title'], str) or not row['title'].strip()
                or row['received_at'] is not None and (type(row['received_at']) not in (int, float)
                                                       or not math.isfinite(row['received_at']))):
            raise ConfigConflict(_UNAVAILABLE)
        limitations = json.loads(row['limitations'])
        if not all(isinstance(note, str) and note.strip() for note in limitations):
            raise ConfigConflict(_UNAVAILABLE)
        try:
            for text in (row['title'], reply['text'], *limitations):
                text.encode('utf-8')
        except UnicodeEncodeError:
            raise ConfigConflict(_UNAVAILABLE) from None
        mark = reply_marks.current(scope, data['task_id'], data['number'], data['run_id'], db)
        return {'item': _receipt(row), 'mark': mark, 'title': row['title'], 'archived': bool(row['archived']),
                'received_at': row['received_at'], 'text': reply['text'],
                'has_sources': reply['has_sources'], 'limitations': limitations}


def update(app, data):
    _validate(data, True)
    target = data['read']
    with app.lock, app.control_store.transaction() as db:
        items = _current(app, db, data['items'])
        for item, expected in zip(items, data['items']):
            if item['revision'] != expected['revision']:
                if item['revision'] == expected['revision'] + 1 and item['read'] == target:
                    continue
                raise ConfigConflict('阅读状态已变化，请刷新后核对')
            if item['read'] == target:
                continue
            if item['revision'] == 2**53 - 1:
                raise ConfigConflict('阅读状态版本已达上限')
            db.execute('''UPDATE reply_inbox SET read=?,revision=revision+1
                          WHERE tenant=? AND run_id=?''', (int(target), app.tenant, item['run_id']))
            item['read'] = target
            item['revision'] += 1
        return {'items': items, 'unread_count': unread_count(app, db)}
