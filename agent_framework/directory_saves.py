"""Reconcile workspace and processing-domain saves, including lost responses."""
import json
import re

from .agent_domains import AgentDomains
from .contracts import canonical, digest, identifier
from .runtime_config import ConfigConflict
from .workspaces import WorkspaceDeleted


def schema(store):
    with store.transaction() as db:
        db.execute('''CREATE TABLE IF NOT EXISTS directory_save_requests (
            tenant TEXT NOT NULL, principal TEXT NOT NULL, workspace TEXT NOT NULL,
            kind TEXT NOT NULL, request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
            saved TEXT NOT NULL, PRIMARY KEY(tenant,principal,workspace,kind,request_id))''')


def _key(db, app, workspace, kind, request_id):
    if kind not in ('workspaces', 'agent-domains'):
        raise ValueError('目录类型无效')
    if not isinstance(request_id, str) or not re.fullmatch(r'save-[0-9a-f]{32}', request_id):
        raise ValueError('保存请求编号无效')
    if workspace:
        source = db.execute('SELECT id,deleted FROM workspaces WHERE tenant=? AND id=?',
                            (app.tenant, identifier(workspace))).fetchone()
    else:
        source = db.execute('''SELECT id,deleted FROM workspaces WHERE tenant=? AND deleted=0
                               ORDER BY created,id LIMIT 1''', (app.tenant,)).fetchone()
    if not source:
        raise KeyError('workspace unavailable')
    # A removed workspace can still open the tenant's workspace directory.
    # Its private domain configuration is unavailable until it is restored.
    if source['deleted'] and kind == 'agent-domains':
        raise WorkspaceDeleted(app.tenant, source['id'])
    return {'tenant': app.tenant, 'principal': app.principal, 'workspace': source['id'],
            'kind': kind, 'request_id': request_id}


def _receipt(db, key):
    return db.execute('''SELECT request_hash,saved FROM directory_save_requests
        WHERE tenant=:tenant AND principal=:principal AND workspace=:workspace
        AND kind=:kind AND request_id=:request_id''', key).fetchone()


def read(app, workspace, kind, request_id):
    # Do not bootstrap a registry or run legacy migrations during a lookup.
    with app.control_store.read_snapshot() as db:
        key = _key(db, app, workspace, kind, request_id)
        receipt = _receipt(db, key)
        if not receipt:
            return None
        saved = json.loads(receipt['saved'])
        if kind == 'workspaces':
            row = db.execute('SELECT * FROM workspaces WHERE tenant=? AND id=?',
                             (app.tenant, saved['id'])).fetchone()
            current = app.workspaces._row(row) if row else None
        else:
            row = db.execute('SELECT data,archived FROM agent_domains WHERE tenant=? AND workspace=? AND id=?',
                             (app.tenant, key['workspace'], saved['id'])).fetchone()
            current = {**json.loads(row['data']), 'archived': bool(row['archived'])} if row else None
        return {'request_id': request_id, 'saved': saved, 'current': current}


def save(app, workspace, kind, data, identity=None):
    request_id = data['request_id']
    payload = {k: v for k, v in data.items() if k != 'request_id'}
    # Bind the original request to its route, without persisting a second
    # copy of the input next to the immutable normalized save result.
    fingerprint = digest([identity, payload])
    with app.control_store.transaction() as db:
        key = _key(db, app, workspace, kind, request_id)
        receipt = _receipt(db, key)
        if receipt:
            if receipt['request_hash'] != fingerprint:
                raise ConfigConflict('此保存编号已用于其他操作，请核对原保存结果')
            return {**json.loads(receipt['saved']), 'request_id': request_id, 'replayed': True}
        if kind == 'workspaces':
            saved = app.workspaces.save(payload, identity, db=db)
        else:
            domains = AgentDomains(app.control_store, app.tenant, key['workspace'], db=db)
            saved = (domains.create(payload, db=db) if identity is None
                     else domains.update(identity, payload, db=db))
        db.execute('''INSERT INTO directory_save_requests
            (tenant,principal,workspace,kind,request_id,request_hash,saved)
            VALUES(:tenant,:principal,:workspace,:kind,:request_id,:request_hash,:saved)''',
            {**key, 'request_hash': fingerprint, 'saved': canonical(saved)})
        return {**saved, 'request_id': request_id}
