"""Private terminal snapshots for the canvas. Do not persist runtime profiles or grants."""
import json
import math
import re

from . import workflow_pins
from .agents import text
from .contracts import canonical, digest, identifier
from .runtime_config import ConfigConflict
from .workspaces import assert_workspace_active


RETENTION = 100
_SCOPE = 'tenant=? AND workspace=? AND principal=?'


def schema(store):
    with store.connect() as db:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS workflow_executions(
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
                request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
                workflow_id TEXT, history_id TEXT,
                summary TEXT NOT NULL, snapshot TEXT NOT NULL, provenance TEXT NOT NULL,
                UNIQUE(tenant,workspace,principal,request_id));
            CREATE INDEX IF NOT EXISTS workflow_execution_scope
                ON workflow_executions(tenant,workspace,principal,seq);
            CREATE TABLE IF NOT EXISTS workflow_canvas_links(
                tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
                history_id TEXT NOT NULL, workflow_id TEXT NOT NULL,
                PRIMARY KEY(tenant,workspace,principal,history_id));
        ''')


def _scope(app):
    return app.tenant, app.workspace['id'], app.principal


def linked_workflow(db, app, history_id):
    if not history_id:
        return None
    row = db.execute(f'SELECT workflow_id FROM workflow_canvas_links WHERE {_SCOPE} AND history_id=?',
                     (*_scope(app), identifier(history_id))).fetchone()
    return row[0] if row else None


def metadata(app, data, definition):
    """Validate client layout independently from the server-validated graph."""
    workflow_id = identifier(data['workflow_id']) if 'workflow_id' in data else None
    history_id = identifier(data['history_id']) if 'history_id' in data else None
    workflow = app.workflows().get(workflow_id) if workflow_id else None
    revision = data.get('workflow_revision', workflow['revision'] if workflow else 0)
    if type(revision) is not int or not 0 <= revision <= (workflow['revision'] if workflow else 0):
        raise ValueError('画布所属工作流版本无效')
    name = text(data.get('name', ''), '工作流名称', 100, empty=True)
    definition['name'] = name or (workflow['name'] if workflow else '未命名工作流')
    definition.setdefault('agent_drafts', [])
    positions = data.get('positions', {})
    ids = {n['id'] for n in definition['nodes']}
    if not isinstance(positions, dict) or not positions.keys() <= ids:
        raise ValueError('画布布局包含无效节点')
    for point in positions.values():
        if (not isinstance(point, dict) or point.keys() != {'x', 'y'}
                or any(type(v) not in (int, float) or abs(v) > 1048576 or not math.isfinite(v)
                       for v in point.values())):
            raise ValueError('画布坐标无效')
    return dict(workflow_id=workflow_id, workflow_revision=revision, history_id=history_id,
                definition=definition, positions={k: v.copy() for k, v in positions.items()})


def inherit(meta, prior, data):
    """A rerun can change graph parameters but cannot be attached to another saved flow."""
    if meta['workflow_id'] and prior['workflow_id'] and meta['workflow_id'] != prior['workflow_id']:
        raise ConfigConflict('只能使用当前工作流的执行历史')
    if (not prior['workflow_id'] and meta['history_id'] and prior['history_id']
            and meta['history_id'] != prior['history_id']):
        raise ConfigConflict('只能使用当前草稿的执行历史')
    for key in ('workflow_id', 'workflow_revision', 'history_id'):
        if key not in data:
            meta[key] = prior[key]
    if 'name' not in data:
        meta['definition']['name'] = prior['definition']['name']
    if 'positions' not in data:
        ids = {n['id'] for n in meta['definition']['nodes']}
        meta['positions'] = {k: v for k, v in prior['positions'].items() if k in ids}


def _report_summary(report):
    return {key: report[key] for key in ('status', 'total', 'passed', 'failed')}


def redacted_report(report):
    # Expected values, changed field names and diagnostic messages can all
    # reveal excerpts. Keep only the same counts exposed by history lists.
    return dict(_report_summary(report), results=[], output_unavailable=True)


def save(app, execution):
    """The list projection deliberately excludes goals, errors, queries, and node artifacts."""
    state, meta = execution.state, execution.meta
    summary = {key: state[key] for key in (
        'request_id', 'status', 'duration_ms', 'failed_node_id', 'retry_of', 'rerun_of', 'start_node_id', 'blocked')}
    if 'test_set' in state:
        summary['test_set'] = state['test_set']
    if 'assertion_report' in state:
        summary['assertion_report'] = _report_summary(state['assertion_report'])
    nodes = state['nodes']
    summary.update(source='canvas', name=meta['definition']['name'], workflow_revision=meta['workflow_revision'],
                   started_at=execution.started_at, finished_at=execution.started_at + state['duration_ms'] / 1000,
                   total=len(nodes), succeeded=sum(n['status'] == 'SUCCEEDED' for n in nodes.values()),
                   skipped=sum(n['status'] == 'SKIPPED' for n in nodes.values()),
                   reused=sum(n['reused'] and n['status'] == 'SUCCEEDED' for n in nodes.values()))
    if execution.invalidated:
        # A source was already revoked while running. Only persist the topology
        # and status, even though reads also enforce current source visibility.
        redacted = {k: dict(status=n['status'], duration_ms=n['duration_ms'], reused=n['reused'],
                            pinned=n.get('pinned', False), inputs=[], output=None,
                            input_ids=[i['node_id'] for i in n['inputs']])
                    for k, n in nodes.items()}
        state = dict(state, nodes=redacted)
        if 'assertion_report' in state:
            state['assertion_report'] = redacted_report(state['assertion_report'])
    snapshot = dict(state=state, definition=meta['definition'], positions=meta['positions'])
    # Keep only the signatures, source hashes and result lineage needed to check
    # reuse. The accepted artifact is already present in its node's snapshot.
    cache = {key: dict(signature=result.signature, version=result.version, pins=sorted(result.pins),
                       run_id=result.raw['run_id'] if result.raw else None)
             for key, result in execution.results.items() if not execution.invalidated}
    provenance = dict(cache=cache, pins=sorted(execution.pins), invalidated=execution.invalidated)
    scope = _scope(app)
    payload = canonical(summary), canonical(snapshot), canonical(provenance)
    with app.control_store.transaction() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        # A run accepted before the workflow save may finish after its commit.
        # Resolve its destination under the same writer lock as the insert.
        workflow = meta['workflow_id'] or linked_workflow(db, app, meta['history_id'])
        values = (*scope, state['request_id'], execution.request_hash, workflow, meta['history_id'], *payload)
        db.execute('''INSERT INTO workflow_executions
            (tenant,workspace,principal,request_id,request_hash,workflow_id,history_id,summary,snapshot,provenance)
            VALUES(?,?,?,?,?,?,?,?,?,?)''', values)
        db.execute(f'''DELETE FROM workflow_executions WHERE seq IN (
            SELECT seq FROM workflow_executions WHERE {_SCOPE} ORDER BY seq DESC LIMIT -1 OFFSET ?
        )''', (*scope, RETENTION))


def _summary(row):
    return dict(json.loads(row['summary']), workflow_id=row['workflow_id'], history_id=row['history_id'])


def history(app, workflow_id=None, history_id=None, limit=30, cursor=None):
    if workflow_id is not None and history_id is not None:
        raise ValueError('请按工作流或草稿查询执行历史')
    if isinstance(limit, str) and re.fullmatch(r'[0-9]{1,3}', limit):
        limit = int(limit)
    if type(limit) is not int or not 1 <= limit <= RETENTION:
        raise ValueError('执行历史分页大小无效')
    clauses, args = [_SCOPE], list(_scope(app))
    for column, value in [('workflow_id', workflow_id), ('history_id', history_id)]:
        if value is not None:
            clauses.append(column + '=?')
            args.append(identifier(value))
    query = digest([*args, clauses, limit])

    def token(seq):
        return str(seq) + '.' + digest([seq, query])

    if cursor is not None:
        prefix = cursor.split('.', 1)[0] if isinstance(cursor, str) else ''
        if (not re.fullmatch('[1-9][0-9]{0,18}', prefix) or int(prefix) > 2**63 - 1
                or cursor != token(int(prefix))):
            raise ValueError('执行历史分页已失效，请返回第一页')
        clauses.append('seq<?')
        args.append(int(prefix))
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        rows = db.execute(f'''SELECT seq,workflow_id,history_id,summary FROM workflow_executions
            WHERE {' AND '.join(clauses)} ORDER BY seq DESC LIMIT ?''', (*args, limit + 1)).fetchall()
    return dict(executions=[_summary(row) for row in rows[:limit]],
                next_cursor=token(rows[limit - 1]['seq']) if len(rows) > limit else None)


def load(app, request_id, *, optional=False):
    """Internal only. The caller must verify source visibility before releasing outputs."""
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        row = db.execute(f'SELECT * FROM workflow_executions WHERE {_SCOPE} AND request_id=?',
                         (*_scope(app), identifier(request_id))).fetchone()
    if row is None:
        if optional:
            return None
        raise KeyError('画布执行历史不存在或已删除')
    return dict(_summary(row), **json.loads(row['snapshot']), request_hash=row['request_hash'],
                provenance=json.loads(row['provenance']))


def bind_in_transaction(db, app, history_id, workflow_id):
    """Commit the graph, its private debug data and the save receipt together."""
    assert_workspace_active(db, app.tenant, app.workspace['id'])
    if not db.execute('SELECT 1 FROM workflows WHERE tenant=? AND workspace=? AND id=?',
                      (app.tenant, app.workspace['id'], identifier(workflow_id))).fetchone():
        raise KeyError('工作流不存在')
    previous = linked_workflow(db, app, history_id)
    if previous and previous != workflow_id:
        raise ConfigConflict('该草稿已保存为另一个工作流，请核对原保存结果。')
    if not previous:
        db.execute('''INSERT INTO workflow_canvas_links
                      (tenant,workspace,principal,history_id,workflow_id) VALUES(?,?,?,?,?)''',
                   (*_scope(app), identifier(history_id), workflow_id))
    result = db.execute(f'''UPDATE workflow_executions SET workflow_id=?
        WHERE {_SCOPE} AND history_id=? AND workflow_id IS NULL''',
                        (workflow_id, *_scope(app), history_id))
    workflow_pins.bind(db, app, history_id, workflow_id)
    return dict(bound=result.rowcount)


def bind(app, history_id, workflow_id):
    with app.control_store.transaction() as db:
        return bind_in_transaction(db, app, history_id, workflow_id)


def delete(app, request_id):
    with app.control_store.transaction() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        result = db.execute(f'DELETE FROM workflow_executions WHERE {_SCOPE} AND request_id=?',
                            (*_scope(app), identifier(request_id)))
        if not result.rowcount:
            raise KeyError('画布执行历史不存在或已删除')
    return dict(deleted=True)
