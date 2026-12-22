"""Private task settings, with atomic transfers to and from the active draft."""
import json
import re
import time

from .contracts import canonical, digest, identifier
from .runtime_config import ConfigConflict
from .workspaces import assert_workspace_active


_OWNER = 'tenant=? AND workspace=? AND principal=?'
_UUID = re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}')
_LIMIT = 60
_DRAFT_FIELDS = {'domain_pack_ref', 'goal', 'change_id', 'agent_id', 'agent_revision', 'planner',
                 'max_steps', 'max_wall_seconds', 'step', 'source_run_id'}
_REQUEST_FIELDS = {
    'stash': {'action', 'request_id', 'draft', 'revision'},
    'resume': {'action', 'request_id', 'id', 'revision'},
    'remove': {'action', 'request_id', 'id'},
}


def schema(store):
    with store.transaction() as db:
        db.execute('''CREATE TABLE IF NOT EXISTS task_shelf(
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            id TEXT NOT NULL, draft TEXT NOT NULL, updated_at REAL NOT NULL,
            PRIMARY KEY(tenant,workspace,principal,id))''')
        # Keep receipts after the corresponding item is consumed. No second
        # copy of task settings survives a removal or a subsequent exchange.
        db.execute('''CREATE TABLE IF NOT EXISTS task_shelf_receipts(
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            request_id TEXT NOT NULL, request_hash TEXT NOT NULL, action TEXT NOT NULL,
            id TEXT NOT NULL, revision INTEGER NOT NULL, displaced_id TEXT, cleared INTEGER NOT NULL,
            PRIMARY KEY(tenant,workspace,principal,request_id))''')
        # Keep both the original six-column tables and their JSON compatible
        # with older releases. The active slot is '', shelf ids are immutable
        # UUIDs protected from reuse by the retained operation receipts.
        db.execute('''CREATE TABLE IF NOT EXISTS task_draft_agents(
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            slot TEXT NOT NULL, revision INTEGER NOT NULL, settings_hash TEXT NOT NULL,
            agent_revision INTEGER NOT NULL CHECK(typeof(agent_revision)='integer'
                AND agent_revision BETWEEN 1 AND 9007199254740991),
            PRIMARY KEY(tenant,workspace,principal,slot))''')
        # A downgraded writer may have replaced an active row or consumed a
        # shelf item. No triggers: verified SQLite backups forbid them.
        db.execute("""DELETE FROM task_draft_agents AS a
            WHERE (slot='' AND NOT EXISTS (SELECT 1 FROM task_drafts AS d
                WHERE d.tenant=a.tenant AND d.workspace=a.workspace AND d.principal=a.principal
                  AND d.revision=a.revision AND d.data!='null'))
               OR (slot!='' AND NOT EXISTS (SELECT 1 FROM task_shelf AS s
                WHERE s.tenant=a.tenant AND s.workspace=a.workspace AND s.principal=a.principal
                  AND s.id=a.slot))""")


def validate_draft(source):
    """Use one settings allowlist for autosave, explicit stash and recovery."""
    if not isinstance(source, dict) or set(source) - _DRAFT_FIELDS:
        raise ValueError('任务草稿包含不支持或许可字段')
    for key in {'goal', 'change_id', 'agent_id', 'source_run_id'} & set(source):
        value = source[key]
        if not isinstance(value, str) or len(value) > (2000 if key == 'goal' else 100):
            raise ValueError('任务草稿文本字段无效')
        try:
            value.encode('utf-8')
            if value and key in ('agent_id', 'source_run_id'):
                identifier(value)
        except ValueError:
            raise ValueError('任务草稿文本字段无效') from None
    if 'agent_revision' in source:
        revision = source['agent_revision']
        if not source.get('agent_id') or type(revision) is not int or not 1 <= revision <= 2**53 - 1:
            raise ValueError('任务草稿智能体版本无效')
    if source.get('domain_pack_ref') not in (None, 'general-assistant@1.0.0', 'change-assessment@2.0.0',
                                             'knowledge-answer@1.0.0'):
        raise ValueError('任务草稿领域无效')
    if source.get('planner') not in (None, 'mock', 'codex', 'cursor', 'qoder'):
        raise ValueError('任务草稿运行时无效')
    if 'step' in source and (type(source['step']) is not int or not 0 <= source['step'] <= 2):
        raise ValueError('任务草稿步骤无效')
    for key, maximum in (('max_steps', 100), ('max_wall_seconds', 3600)):
        if key in source and (type(source[key]) is not int or not 1 <= source[key] <= maximum):
            raise ValueError('任务草稿预算无效')
    return dict(source)


def _forget_agent(db, scope, slot):
    db.execute(f'DELETE FROM task_draft_agents WHERE {_OWNER} AND slot=?', (*scope, slot))


def _store_settings(db, scope, slot, draft, revision=0):
    """Record an optional version in this same write transaction, returning legacy JSON."""
    if not draft or 'agent_revision' not in draft:
        _forget_agent(db, scope, slot)
        return canonical(draft)
    settings = dict(draft)
    version = settings.pop('agent_revision')
    db.execute('''INSERT OR REPLACE INTO task_draft_agents
        (tenant,workspace,principal,slot,revision,settings_hash,agent_revision)
        VALUES(?,?,?,?,?,?,?)''', (*scope, slot, revision, digest(settings), version))
    return canonical(settings)


def _versions(app, db, scope, slot=None):
    if not app.control_store._optional_table_available(db, 'task_draft_agents'):
        return {}
    sql = f'SELECT slot,revision,settings_hash,agent_revision FROM task_draft_agents WHERE {_OWNER}'
    if slot is not None:
        sql += ' AND slot=?'
        scope = (*scope, slot)
    return {row['slot']: row for row in db.execute(sql, scope)}


def _settings(raw, version, revision=0):
    draft = json.loads(raw)
    if draft and version and version['revision'] == revision and version['settings_hash'] == digest(draft):
        draft['agent_revision'] = version['agent_revision']
    return draft


def read_active(app, db):
    scope = app.tenant, app.workspace['id'], app.principal
    row = None
    if app.control_store._optional_table_available(db, 'task_drafts'):
        row = db.execute(f'SELECT revision,data,updated FROM task_drafts WHERE {_OWNER}', scope).fetchone()
    if not row:
        return {'draft': None, 'revision': 0, 'updated_at': None}
    version = _versions(app, db, scope, '').get('')
    return {'draft': _settings(row['data'], version, row['revision']),
            'revision': row['revision'], 'updated_at': row['updated']}


def write_active(db, scope, revision, draft, now):
    data = _store_settings(db, scope, '', draft, revision)
    db.execute('''INSERT INTO task_drafts(tenant,workspace,principal,revision,data,updated)
        VALUES(?,?,?,?,?,?) ON CONFLICT(tenant,workspace,principal)
        DO UPDATE SET revision=excluded.revision,data=excluded.data,updated=excluded.updated''',
               (*scope, revision, data, now))


def _identity(value):
    if not isinstance(value, str) or not _UUID.fullmatch(value):
        raise ValueError('任务暂存编号无效')
    return value


def _validate(data):
    if (not isinstance(data, dict) or not isinstance(data.get('action'), str)
            or set(data) != _REQUEST_FIELDS.get(data['action'])):
        raise ValueError('任务暂存操作参数无效')
    _identity(data['request_id'])
    if data['action'] != 'stash':
        _identity(data['id'])
    if data['action'] == 'remove':
        return dict(data)
    revision = data['revision']
    if not (data['action'] == 'stash' and revision is None):
        if type(revision) is not int or not 0 <= revision <= 2**53 - 1:
            raise ValueError('请提供当前任务草稿的版本')
    if data['action'] == 'stash':
        draft = validate_draft(data['draft'])
        if not draft.get('goal', '').strip():
            raise ValueError('请先填写任务目标再暂存')
        return {**data, 'draft': draft}
    return dict(data)


def _receipt(db, scope, request_id, request_hash=None):
    row = db.execute(f'''SELECT request_hash,action,id,revision,displaced_id,cleared
        FROM task_shelf_receipts WHERE {_OWNER} AND request_id=?''', (*scope, request_id)).fetchone()
    if not row:
        return None
    if request_hash is not None and request_hash != row['request_hash']:
        raise ConfigConflict('此请求编号已用于另一项暂存操作，请重新核对')
    return {'request_id': request_id, 'action': row['action'], 'id': row['id'],
            'revision': row['revision'], 'displaced_id': row['displaced_id'], 'cleared': bool(row['cleared'])}


def _snapshot(app, db, scope, receipt):
    versions = _versions(app, db, scope)
    rows = db.execute(f'''SELECT id,draft,updated_at FROM task_shelf
        WHERE {_OWNER} ORDER BY updated_at DESC,rowid DESC''', scope)
    items = [{'id': row['id'], 'draft': validate_draft(_settings(row['draft'], versions.get(row['id']))),
              'updated_at': row['updated_at']} for row in rows]
    return {'active': app._task_draft(db), 'items': items, 'receipt': receipt}


def catalog(app, request_id=None):
    if request_id is not None:
        _identity(request_id)
    scope = app.tenant, app.workspace['id'], app.principal
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, *scope[:2])
        if not app.control_store._optional_table_available(db, 'task_shelf'):
            return {'active': app._task_draft(db), 'items': [], 'receipt': None}
        receipt = _receipt(db, scope, request_id) if request_id is not None else None
        return _snapshot(app, db, scope, receipt)


def _insert(db, scope, identity, draft, now):
    data = _store_settings(db, scope, identity, draft)
    db.execute('INSERT INTO task_shelf(tenant,workspace,principal,id,draft,updated_at) VALUES(?,?,?,?,?,?)',
               (*scope, identity, data, now))


def update(app, data):
    data = _validate(data)
    scope = app.tenant, app.workspace['id'], app.principal
    request_id, action = data['request_id'], data['action']
    identity = data.get('id', request_id)
    request_hash = digest(data)
    # Serialize retries, capacity checks, and changes to both stores with the
    # same BEGIN IMMEDIATE used by autosave and the task submission cleanup.
    with app.control_store.transaction() as db:
        assert_workspace_active(db, *scope[:2])
        receipt = _receipt(db, scope, request_id, request_hash)
        if receipt:
            return _snapshot(app, db, scope, receipt)
        active, now = app._task_draft(db), time.time()
        revision = active['revision']
        cleared, displaced_id = False, None
        if action == 'stash':
            if db.execute(f'SELECT COUNT(*) FROM task_shelf WHERE {_OWNER}', scope).fetchone()[0] >= _LIMIT:
                raise ValueError(f'暂存箱最多保存 {_LIMIT} 份任务，请先取出或删除一份')
            _insert(db, scope, identity, data['draft'], now)
            if active['draft'] is not None and data['revision'] == revision:
                revision = app._clear_task_draft(db, revision, strict=True)['revision']
                cleared = True
        else:
            row = db.execute(f'SELECT draft FROM task_shelf WHERE {_OWNER} AND id=?', (*scope, identity)).fetchone()
            if not row:
                raise ConfigConflict('这份任务已被取出或删除，请重新读取暂存箱')
            if action == 'resume' and data['revision'] != revision:
                raise ConfigConflict('任务草稿已在其他页面更新，请重新核对后再取出')
            db.execute(f'DELETE FROM task_shelf WHERE {_OWNER} AND id=?', (*scope, identity))
            if action == 'resume':
                version = _versions(app, db, scope, identity).get(identity)
                draft = validate_draft(_settings(row['draft'], version))
                if active['draft'] is not None:
                    displaced_id = request_id
                    _insert(db, scope, displaced_id, validate_draft(active['draft']), now)
                revision += 1
                write_active(db, scope, revision, draft, now)
            _forget_agent(db, scope, identity)
        db.execute('''INSERT INTO task_shelf_receipts
            (tenant,workspace,principal,request_id,request_hash,action,id,revision,displaced_id,cleared)
            VALUES(?,?,?,?,?,?,?,?,?,?)''',
                   (*scope, request_id, request_hash, action, identity, revision, displaced_id, int(cleared)))
        return _snapshot(app, db, scope, _receipt(db, scope, request_id))
