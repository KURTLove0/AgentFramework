"""Private, versioned follow-ups for conversation roots, independent of execution."""
import json
import time

from .contracts import identifier
from .draft_context import _LABELS
from .runtime_config import ConfigConflict
from .workspaces import assert_workspace_active


_SCOPE = 'tenant=:tenant AND workspace=:workspace AND principal=:principal'
_EMPTY = {'revision': 0, 'status': 'none', 'due_at': None, 'note': '', 'updated_at': None}
_MIN_DUE, _MAX_DUE = 946684800, 4133980799  # 2000 through 2100 inclusive, UTC


def schema(store):
    with store.connect() as db:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS task_reminders (
                tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
                task_id TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
                due_at INTEGER, note TEXT NOT NULL, updated_at INTEGER NOT NULL,
                PRIMARY KEY(tenant,workspace,principal,task_id),
                CHECK ((status='none' AND due_at IS NULL AND note='')
                    OR (status IN ('scheduled','completed') AND due_at IS NOT NULL)));
            CREATE INDEX IF NOT EXISTS task_reminders_due
                ON task_reminders(tenant,workspace,principal,status,due_at,task_id);
        ''')


def _scope(app, db):
    assert_workspace_active(db, app.tenant, app.workspace['id'])
    return {'tenant': app.tenant, 'workspace': app.workspace['id'],
            'project': app.workspace['project_id'], 'principal': app.principal}


def _item(label, reminder):
    return {'task_id': label['task_id'], 'title': label['title'],
            'archived': bool(label['archived']), 'reminder': dict(reminder)}


def _current(store, db, params):
    # Reuse the exact root and ownership checks used to resolve local drafts.
    # Never promote a submitted child ID to its parent or register a conversation.
    label = db.execute(_LABELS, {**params, 'ids': json.dumps([params['task_id']])}).fetchone()
    if not label:
        raise KeyError('task unavailable')
    row = None
    if store._optional_table_available(db, 'task_reminders'):
        row = db.execute(f'''SELECT revision,status,due_at,note,updated_at
            FROM task_reminders WHERE {_SCOPE} AND task_id=:task_id''', params).fetchone()
    return _item(label, row or _EMPTY)


def read(app, identity):
    with app.control_store.read_snapshot() as db:
        params = _scope(app, db)
        params['task_id'] = identifier(identity)
        return _current(app.control_store, db, params)


def _validate(data):
    if (not isinstance(data, dict) or set(data) != {'revision', 'status', 'due_at', 'note'}
            or type(data['revision']) is not int or not 0 <= data['revision'] <= 9007199254740991
            or data['status'] not in ('none', 'scheduled', 'completed')):
        raise ValueError('请提供跟进提醒的当前版本、状态、时间和备注')
    note = data['note']
    if (not isinstance(note, str) or len(note) > 500 or '\x00' in note
            or any('\ud800' <= char <= '\udfff' for char in note)):
        raise ValueError('跟进备注须为最多 500 个字符的有效文字')
    due = data['due_at']
    if data['status'] == 'none':
        if due is not None or note:
            raise ValueError('取消提醒时须清空时间和备注')
    elif type(due) is not int or not _MIN_DUE <= due <= _MAX_DUE:
        raise ValueError('提醒时间须为 2000 至 2100 年内的整数秒时间戳')


def update(app, identity, data):
    _validate(data)
    # BEGIN IMMEDIATE serializes the membership check, revision comparison and
    # write across processes. Cancellations retain only a versioned empty row.
    with app.control_store.transaction() as db:
        params = _scope(app, db)
        params['task_id'] = identifier(identity)
        item = _current(app.control_store, db, params)
        current = item['reminder']
        same = all(data[key] == current[key] for key in ('status', 'due_at', 'note'))
        if same and current['revision'] in (data['revision'], data['revision'] + 1):
            return item
        if current['revision'] != data['revision']:
            raise ConfigConflict('跟进提醒已变化，请核对最新内容后再操作')
        if data['status'] == 'completed' and (
                current['status'] != 'scheduled' or data['due_at'] != current['due_at']
                or data['note'] != current['note']):
            raise ConfigConflict('只能按原时间和备注完成当前待跟进的提醒')
        saved = {**data, 'revision': current['revision'] + 1, 'updated_at': int(time.time())}
        db.execute('''INSERT INTO task_reminders
            (tenant,workspace,principal,task_id,revision,status,due_at,note,updated_at)
            VALUES (:tenant,:workspace,:principal,:task_id,:revision,:status,:due_at,:note,:updated_at)
            ON CONFLICT(tenant,workspace,principal,task_id) DO UPDATE SET
                revision=excluded.revision, status=excluded.status, due_at=excluded.due_at,
                note=excluded.note, updated_at=excluded.updated_at''', {**params, **saved})
        return {**item, 'reminder': saved}


def eligible_tasks(app, db, states):
    # Run history also contains legacy and non-conversation runs. Check the
    # same roots as read/update before search and pagination, in one snapshot.
    params = _scope(app, db)
    params['ids'] = json.dumps([state['run_id'] for state in states])
    ids = {row[0] for row in db.execute(f'SELECT task_id FROM ({_LABELS})', params)}
    return [state for state in states if state['run_id'] in ids]


def catalog(app):
    with app.control_store.read_snapshot() as db:
        params = _scope(app, db)
        result = {'items': [], 'now': int(time.time())}
        if not app.control_store._optional_table_available(db, 'task_reminders'):
            return result
        rows = db.execute(f'''SELECT task_id,revision,status,due_at,note,updated_at
            FROM task_reminders WHERE {_SCOPE} AND status!='none'
            ORDER BY status='completed',due_at,task_id''', params)
        entries = {}
        for row in rows:
            reminder = dict(row)
            task_id = reminder.pop('task_id')
            entries[task_id] = reminder
        if entries:
            params['ids'] = json.dumps(list(entries))
            result['items'] = [_item(row, entries[row['task_id']]) for row in db.execute(_LABELS, params)]
        return result


def due_count(app, db):
    """Use the caller's attention snapshot and the due index, without reading notes."""
    params = _scope(app, db)
    if not app.control_store._optional_table_available(db, 'task_reminders'):
        return 0
    params['now'] = int(time.time())
    params['ids'] = db.execute(f'''SELECT json_group_array(task_id) FROM task_reminders
        WHERE {_SCOPE} AND status='scheduled' AND due_at<=:now''', params).fetchone()[0]
    if params['ids'] == '[]':
        return 0
    return db.execute(f'SELECT COUNT(*) FROM ({_LABELS})', params).fetchone()[0]
