"""Atomic, reversible changes to a private selection of follow-up reminders."""
import json
import re
import time

from .contracts import canonical, digest, identifier
from .draft_context import _LABELS
from .runtime_config import ConfigConflict
from .task_reminders import _MAX_DUE, _MIN_DUE, _SCOPE, _scope


_UUID = re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}')
_FIELDS = {
    'reschedule': {'request_id', 'action', 'items', 'due_at'},
    'complete': {'request_id', 'action', 'items'},
    'undo': {'request_id', 'action', 'original_id'},
}
_CONFLICT = '部分跟进提醒已变化或不可用，整批未修改，请刷新后重新选择'


def schema(store):
    with store.transaction() as db:
        # Only an undo has a non-NULL original_id. Its unique key also fences
        # two attempts to undo a batch that changed no reminder versions.
        db.execute('''CREATE TABLE IF NOT EXISTS reminder_batch_receipts(
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            request_id TEXT NOT NULL, request_hash TEXT NOT NULL, action TEXT NOT NULL,
            original_id TEXT, due_at INTEGER, items TEXT NOT NULL,
            PRIMARY KEY(tenant,workspace,principal,request_id),
            UNIQUE(tenant,workspace,principal,original_id))''')


def _request_id(value):
    if not isinstance(value, str) or not _UUID.fullmatch(value):
        raise ValueError('批量跟进操作编号无效')
    return value


def _validate(data):
    if (not isinstance(data, dict) or not isinstance(data.get('action'), str)
            or set(data) != _FIELDS.get(data['action'])):
        raise ValueError('批量跟进操作字段无效')
    _request_id(data['request_id'])
    if data['action'] == 'undo':
        _request_id(data['original_id'])
        return
    if data['action'] == 'reschedule':
        due = data['due_at']
        if type(due) is not int or not _MIN_DUE <= due <= _MAX_DUE:
            raise ValueError('提醒时间须为 2000 至 2100 年内的整数秒时间戳')
    items = data['items']
    if not isinstance(items, list) or not 1 <= len(items) <= 100:
        raise ValueError('一次可选择 1 到 100 条跟进提醒')
    seen = set()
    for item in items:
        if (not isinstance(item, dict) or set(item) != {'task_id', 'revision'}
                or type(item['revision']) is not int or not 0 <= item['revision'] < 2**53):
            raise ValueError('请提供任务编号和当前跟进提醒版本')
        try:
            task = identifier(item['task_id'])
        except ValueError:
            raise ValueError('任务编号无效') from None
        if task in seen:
            raise ValueError('同一条跟进提醒不能重复选择')
        seen.add(task)


def _saved(db, scope, request_id):
    row = db.execute(f'''SELECT request_id,request_hash,action,original_id,due_at,items
        FROM reminder_batch_receipts WHERE {_SCOPE} AND request_id=:request_id''',
        {**scope, 'request_id': request_id}).fetchone()
    if row:
        return {**row, 'items': json.loads(row['items'])}


def _response(record):
    # Previous dates are only needed to undo a reschedule. Do not return them.
    receipt = {key: record[key] for key in ('request_id', 'action', 'original_id', 'due_at')}
    receipt['items'] = [{key: item[key] for key in ('task_id', 'revision', 'result_revision')}
                        for item in record['items']]
    return {'receipt': receipt}


def _current(db, scope, items):
    # Same root and ownership predicate as a single reminder. Neither the
    # receipt nor the update needs the (possibly sensitive) note or title.
    ids = [item['task_id'] for item in items]
    rows = db.execute(f'''SELECT task_id,revision,status,due_at FROM task_reminders
        WHERE {_SCOPE} AND task_id IN (SELECT task_id FROM ({_LABELS}))''',
        {**scope, 'ids': json.dumps(ids)})
    return {row['task_id']: row for row in rows}


def read(app, request_id):
    _request_id(request_id)
    store = app.control_store
    with store.read_snapshot() as db:
        scope = _scope(app, db)
        if store._optional_table_available(db, 'reminder_batch_receipts'):
            saved = _saved(db, scope, request_id)
            if saved and len(_current(db, scope, saved['items'])) == len(saved['items']):
                return _response(saved)
        raise KeyError('reminder receipt unavailable')


def _original(db, scope, original_id):
    original = _saved(db, scope, original_id)
    if not original or original['action'] == 'undo':
        raise ConfigConflict('未找到可撤销的批量操作，请核对原操作')
    if db.execute(f'''SELECT 1 FROM reminder_batch_receipts
            WHERE {_SCOPE} AND original_id=:original_id''', {**scope, 'original_id': original_id}).fetchone():
        raise ConfigConflict('这次批量操作已撤销，请刷新后核对')
    return original


def update(app, data):
    _validate(data)
    request_id, action, due = data['request_id'], data['action'], data.get('due_at')
    fingerprint = digest(data)
    # BEGIN IMMEDIATE serializes individual edits, competing batches and undo.
    with app.control_store.transaction() as db:
        scope = _scope(app, db)
        saved = _saved(db, scope, request_id)
        if saved:
            if saved['request_hash'] != fingerprint:
                raise ConfigConflict('此编号已用于其他批量跟进操作，请核对原操作')
            if len(_current(db, scope, saved['items'])) != len(saved['items']):
                raise ConfigConflict(_CONFLICT)
            return _response(saved)

        original = _original(db, scope, data['original_id']) if action == 'undo' else None
        items = original['items'] if original else data['items']
        current = _current(db, scope, items)
        # Check the clock after acquiring the write lock, and only for a new
        # reschedule. A delayed replay or undo may legitimately concern the past.
        now = int(time.time())
        if due is not None and due <= now:
            raise ValueError('改期时间须晚于当前时间')
        expected_status = 'completed' if original and original['action'] == 'complete' else 'scheduled'
        status = 'completed' if action == 'complete' else 'scheduled'
        results = []
        for item in items:
            task = item['task_id']
            row = current.get(task)
            revision = item['result_revision'] if original else item['revision']
            if not row or row['revision'] != revision or row['status'] != expected_status:
                raise ConfigConflict(_CONFLICT)
            if original and original['action'] == 'reschedule' and row['due_at'] != original['due_at']:
                raise ConfigConflict(_CONFLICT)
            target = due if action == 'reschedule' else item.get('previous_due_at', row['due_at'])
            changed = status != row['status'] or target != row['due_at']
            result = {'task_id': task, 'revision': revision, 'result_revision': revision + int(changed)}
            if changed:
                if result['result_revision'] >= 2**53:
                    raise ConfigConflict(_CONFLICT)
                if action == 'reschedule':
                    result['previous_due_at'] = row['due_at']
                db.execute(f'''UPDATE task_reminders SET status=:status,due_at=:due_at,
                    revision=revision+1,updated_at=:now WHERE {_SCOPE} AND task_id=:task_id''',
                    {**scope, 'task_id': task, 'status': status, 'due_at': target, 'now': now})
            results.append(result)

        record = {'request_id': request_id, 'action': action, 'original_id': data.get('original_id'),
                  'due_at': due, 'items': results}
        db.execute('''INSERT INTO reminder_batch_receipts
            (tenant,workspace,principal,request_id,request_hash,action,original_id,due_at,items)
            VALUES (:tenant,:workspace,:principal,:request_id,:request_hash,:action,:original_id,:due_at,:items)''',
            {**scope, **record, 'request_hash': fingerprint, 'items': canonical(results)})
        return _response(record)
