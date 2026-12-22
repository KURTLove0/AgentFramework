"""Scoped task organization with per-task version checks and durable batch receipts."""
import json

from . import task_archive, task_favorites
from .contracts import canonical, digest, identifier
from .runtime_config import ConfigConflict
from .workspaces import assert_workspace_active


MAX_ITEMS = 100
_ACTIONS = {
    'favorite': ('favorited', True, '收藏', '已收藏'),
    'unfavorite': ('favorited', False, '取消收藏', '未收藏'),
    'archive': ('archived', True, '归档', '已归档'),
    'restore': ('archived', False, '移回任务列表', '已在任务列表中'),
}


def schema(store):
    with store.connect() as db:
        db.execute('''CREATE TABLE IF NOT EXISTS task_organization_receipts(
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            request_id TEXT NOT NULL, request_hash TEXT NOT NULL, receipt TEXT NOT NULL,
            PRIMARY KEY(tenant,workspace,principal,request_id))''')


def _validate(data, *, commit):
    fields = {'action', 'items', 'request_id'} if commit else {'action', 'items'}
    if not isinstance(data, dict) or set(data) != fields:
        raise ValueError('批量整理字段无效')
    if commit:
        identifier(data['request_id'])
    if not isinstance(data['action'], str) or data['action'] not in _ACTIONS:
        raise ValueError('批量整理操作无效')
    if not isinstance(data['items'], list) or not 1 <= len(data['items']) <= MAX_ITEMS:
        raise ValueError(f'一次可整理 1–{MAX_ITEMS} 个任务')
    seen = set()
    for item in data['items']:
        if not isinstance(item, dict) or set(item) != {'task_id', 'revision'}:
            raise ValueError('请提供任务编号和当前版本')
        task = identifier(item['task_id'])
        if task in seen:
            raise ValueError('批量整理中有重复任务')
        seen.add(task)
        if type(item['revision']) is not int or not 0 <= item['revision'] <= 9007199254740991:
            raise ValueError('任务整理版本无效')


def _owned_roots(app, db, items):
    # As for single-task writes, ownership is required even for older, shared
    # runs. Never translate a child run ID into a different, unselected task.
    ids = [item['task_id'] for item in items]
    rows = db.execute('''SELECT r.id AS run_id FROM runs r
        LEFT JOIN task_conversations c ON c.tenant=r.tenant_id AND c.id=r.id
        LEFT JOIN task_conversation_turns t ON t.tenant=r.tenant_id AND t.run_id=r.id
        WHERE r.tenant_id=? AND json_extract(r.state,'$.task.project_id')=?
        AND json_extract(r.state,'$.task.principal')=?
        AND COALESCE(json_extract(r.state,'$.task.conversation_context.turn'),1)=1
        AND (c.id IS NULL OR (c.workspace=? AND c.project=? AND c.principal=?))
        AND (t.run_id IS NULL OR (t.task_id=r.id AND t.number=1))
        AND r.id IN (''' + ','.join('?' for _ in ids) + ')',
        (app.tenant, app.workspace['project_id'], app.principal,
         app.workspace['id'], app.workspace['project_id'], app.principal, *ids))
    return {row['run_id']: row for row in rows}


def _process(app, db, data, *, commit):
    store = app.control_store
    action = data['action']
    field, target, label, unchanged = _ACTIONS[action]
    archive = field == 'archived'
    reader = task_archive.read if archive else task_favorites.read
    roots = _owned_roots(app, db, data['items'])
    results = []
    for item in data['items']:
        task = item['task_id']
        if task not in roots:
            results.append({**item, 'status': 'unavailable', 'reason': '任务不可用', 'current': None})
            continue
        state = reader(app, store, task, db)
        # Unlike an individual toggle, idempotency belongs to the batch ID.
        # Even if another tab chose the same target, it must not be undone here.
        if state['revision'] != item['revision']:
            status, reason = 'conflict', '任务状态已变化，请重新核对'
        elif state[field] == target:
            status, reason = 'unchanged', unchanged + '，无需操作'
        else:
            status, reason = 'ready', '可' + label
            if action == 'archive':
                try:
                    task_archive.assert_archivable(app, store, roots[task], db)
                except ConfigConflict as exc:
                    status, reason = 'blocked', str(exc)
            if commit and status == 'ready':
                if archive:
                    state = task_archive.write(app, store, task, db, target, state, 'user')
                else:
                    state = task_favorites.write(app, store, task, db, target, state)
                status, reason = 'changed', '已' + label
        results.append({**item, 'status': status, 'reason': reason,
                        'current': {'value': state[field], 'revision': state['revision']}})
    return {'action': action, 'items': results}


def preview(app, data):
    _validate(data, commit=False)
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        return _process(app, db, data, commit=False)


def _key(app, request_id):
    return app.tenant, app.workspace['id'], app.principal, request_id


def _saved(db, key):
    return db.execute('''SELECT request_hash,receipt FROM task_organization_receipts
        WHERE tenant=? AND workspace=? AND principal=? AND request_id=?''', key).fetchone()


def apply(app, data):
    _validate(data, commit=True)
    key = _key(app, data['request_id'])
    fingerprint = digest(data)
    with app.lock, app.control_store.transaction() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        saved = _saved(db, key)
        if saved:
            if saved['request_hash'] != fingerprint:
                raise ConfigConflict('此提交编号已用于其他整理操作，请核对原操作')
            return json.loads(saved['receipt'])
        # All events, successful changes and skipped outcomes commit together.
        packet = {'request_id': data['request_id'], **_process(app, db, data, commit=True)}
        db.execute('INSERT INTO task_organization_receipts VALUES(?,?,?,?,?,?)',
                   (*key, fingerprint, canonical(packet)))
        return packet


def lookup(app, request_id):
    key = _key(app, identifier(request_id))
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        saved = _saved(db, key)
        if not saved:
            raise KeyError('task organization receipt not found')
        return json.loads(saved['receipt'])
