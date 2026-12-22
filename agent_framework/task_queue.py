"""Durable dispatch controls for follow-up messages in a registered task."""
import logging
import re
import sqlite3
import time

from .contracts import identifier, TERMINAL
from .runtime_config import ConfigConflict
from .workspaces import assert_workspace_active


_UUID = re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}')
_QUEUED = '''FROM task_conversation_turns t
    WHERE t.tenant=? AND t.task_id=? AND t.number>1 AND t.state='QUEUED'
      AND NOT EXISTS(SELECT 1 FROM runs r WHERE r.tenant_id=t.tenant AND r.id=t.run_id)'''


def schema(store):
    with store.transaction() as db:
        db.execute('''CREATE TABLE IF NOT EXISTS task_queue_controls(
            tenant TEXT NOT NULL, task_id TEXT NOT NULL, paused INTEGER NOT NULL,
            revision INTEGER NOT NULL, updated_at REAL NOT NULL,
            PRIMARY KEY(tenant,task_id))''')
        db.execute('''CREATE TABLE IF NOT EXISTS task_queue_receipts(
            tenant TEXT NOT NULL, task_id TEXT NOT NULL, request_id TEXT NOT NULL,
            revision INTEGER NOT NULL, paused INTEGER NOT NULL,
            PRIMARY KEY(tenant,task_id,request_id))''')
        db.execute('''CREATE TABLE IF NOT EXISTS task_queue_step_receipts(
            tenant TEXT NOT NULL, task_id TEXT NOT NULL, request_id TEXT NOT NULL,
            revision INTEGER NOT NULL, number INTEGER NOT NULL, run_id TEXT NOT NULL,
            edit_revision INTEGER NOT NULL, PRIMARY KEY(tenant,task_id,request_id),
            UNIQUE(tenant,task_id,number))''')


def control(store, db, tenant, task_id):
    """The revision of the last switch survives resume to fence old preparations."""
    if store._optional_table_available(db, 'task_queue_controls'):
        row = db.execute('''SELECT paused,revision,updated_at FROM task_queue_controls
            WHERE tenant=? AND task_id=?''', (tenant, task_id)).fetchone()
        if row:
            return {'paused': bool(row['paused']), 'revision': row['revision'], 'updated_at': row['updated_at']}
    return {'paused': False, 'revision': 0, 'updated_at': None}


def _request_id(value):
    if not isinstance(value, str) or not _UUID.fullmatch(value):
        raise ValueError('队列操作编号无效')
    return value


def _thread(app, db, identity):
    assert_workspace_active(db, app.tenant, app.workspace['id'])
    # A virtual first turn (or just a header left by an abandoned send) does
    # not authorize registration or starting a task through the queue API.
    row = db.execute('''SELECT c.revision FROM task_conversations c
        JOIN task_conversation_turns t ON t.tenant=c.tenant AND t.task_id=c.id AND t.number=1 AND t.run_id=c.id
        JOIN runs r ON r.tenant_id=c.tenant AND r.id=c.id
        WHERE c.tenant=? AND c.id=? AND c.workspace=? AND c.project=? AND c.principal=?
          AND json_valid(r.state)
          AND json_extract(r.state,'$.run_id')=r.id
          AND json_extract(r.state,'$.tenant_id')=c.tenant
          AND json_extract(r.state,'$.task.tenant_id')=c.tenant
          AND json_extract(r.state,'$.task.project_id')=c.project
          AND json_extract(r.state,'$.task.principal')=c.principal
          AND json_type(r.state,'$.snapshot.compiled_agent.hash')='text'
          AND (json_extract(r.state,'$.task.conversation_context') IS NULL
            OR (json_extract(r.state,'$.task.conversation_context.turn')=1
              AND json_extract(r.state,'$.task.conversation_context.task_id')=c.id))''',
        (app.tenant, identifier(identity), app.workspace['id'], app.workspace['project_id'], app.principal)).fetchone()
    if not row:
        raise KeyError('task queue unavailable')
    return row['revision']


def _receipt(store, db, tenant, identity, request_id):
    if request_id is not None and store._optional_table_available(db, 'task_queue_receipts'):
        row = db.execute('''SELECT revision,paused FROM task_queue_receipts
            WHERE tenant=? AND task_id=? AND request_id=?''', (tenant, identity, request_id)).fetchone()
        if row:
            return {'request_id': request_id, 'revision': row['revision'], 'paused': bool(row['paused'])}
    return None


def _step_receipt(store, db, tenant, identity, request_id):
    if store._optional_table_available(db, 'task_queue_step_receipts'):
        row = db.execute('''SELECT request_id,revision,number,run_id,edit_revision FROM task_queue_step_receipts
            WHERE tenant=? AND task_id=? AND request_id=?''', (tenant, identity, request_id)).fetchone()
        if row:
            return dict(row)
    return None


def read(app, identity, request_id=None):
    if request_id is not None:
        _request_id(request_id)
    return _read(app, identity, request_id, _receipt)


def read_step(app, identity, request_id):
    return _read(app, identity, _request_id(request_id), _step_receipt)


def _read(app, identity, request_id, lookup):
    store = app.control_store
    with store.read_snapshot() as db:
        revision = _thread(app, db, identity)
        state = control(store, db, app.tenant, identity)
        receipt = lookup(store, db, app.tenant, identity, request_id)
        edits = '0'
        if store._optional_table_available(db, 'task_message_edits'):
            edits = '''(SELECT MAX(e.revision) FROM task_message_edits e
                WHERE e.tenant=t.tenant AND e.task_id=t.task_id AND e.turn=t.number)'''
        queued = [dict(row) for row in db.execute(f'''SELECT t.number,t.run_id,t.content,
            COALESCE({edits},0) AS edit_revision {_QUEUED} ORDER BY t.number''', (app.tenant, identity))]
        return {'task_id': identity, 'revision': revision, 'paused': state['paused'],
                'updated_at': state['updated_at'], 'queued': queued, 'receipt': receipt}


def update(app, identity, data):
    if (not isinstance(data, dict) or set(data) != {'request_id', 'revision', 'paused'}
            or type(data['paused']) is not bool or type(data['revision']) is not int
            or not 1 <= data['revision'] < 9007199254740991):
        raise ValueError('请提供队列操作编号、当前对话版本和暂停状态')
    request_id = _request_id(data['request_id'])
    store, tenant, paused = app.control_store, app.tenant, data['paused']
    dispatch = False
    # Dispatch may already hold the process lock while preparing a turn.
    # Serialize the switch with creation in SQLite, independently of that lock.
    with store.transaction() as db:
        revision = _thread(app, db, identity)
        receipt = _receipt(store, db, tenant, identity, request_id)
        if receipt:
            if receipt['paused'] != paused or receipt['revision'] != data['revision'] + 1:
                raise ConfigConflict('此队列操作编号已用于其他设置，请核对原操作')
        else:
            if _step_receipt(store, db, tenant, identity, request_id):
                raise ConfigConflict('此编号已用于处理下一条消息，请核对原操作')
            if revision != data['revision'] or control(store, db, tenant, identity)['paused'] == paused:
                raise ConfigConflict('对话或队列状态已变化，请核对后重试')
            revision += 1
            now = time.time()
            db.execute('UPDATE task_conversations SET revision=?,updated=? WHERE tenant=? AND id=?',
                       (revision, now, tenant, identity))
            db.execute('''INSERT INTO task_queue_controls(tenant,task_id,paused,revision,updated_at)
                VALUES(?,?,?,?,?) ON CONFLICT(tenant,task_id) DO UPDATE SET
                paused=excluded.paused,revision=excluded.revision,updated_at=excluded.updated_at''',
                (tenant, identity, paused, revision, now))
            db.execute('INSERT INTO task_queue_receipts VALUES(?,?,?,?,?)',
                       (tenant, identity, request_id, revision, paused))
            store.event(db, tenant, identity, 'conversation.queue_paused' if paused else 'conversation.queue_resumed',
                        {'request_id': request_id, 'revision': revision, 'paused': paused})
            # A switch on an empty queue is a preference for future messages.
            # Recovery of an existing CREATED run belongs to the normal worker.
            if not paused:
                dispatch = db.execute(f'SELECT 1 {_QUEUED} LIMIT 1', (tenant, identity)).fetchone() is not None
    if dispatch:
        from .task_conversations import TaskConversations
        TaskConversations(app, store).dispatch(identity)
    return read(app, identity, request_id)


def _ready(app, db, identity, data, revision, *, creating=False):
    """Check the exact head before preparation and again inside Store.create."""
    tenant, store = app.tenant, app.control_store
    if _receipt(store, db, tenant, identity, data['request_id']):
        raise ConfigConflict('此编号已用于切换队列状态，请核对原操作')
    if revision != data['revision'] or not control(store, db, tenant, identity)['paused']:
        raise ConfigConflict('对话或队列状态已变化，请重新核对队首消息')
    # During on_created this transaction already sees the new runs row, but
    # the matching turn must still be QUEUED. No other run gets this exception.
    head = db.execute("""SELECT t.number,t.run_id,t.content,r.id AS materialized,
        COALESCE((SELECT MAX(e.revision) FROM task_message_edits e
            WHERE e.tenant=t.tenant AND e.task_id=t.task_id AND e.turn=t.number),0) AS edit_revision
        FROM task_conversation_turns t LEFT JOIN runs r ON r.tenant_id=t.tenant AND r.id=t.run_id
        WHERE t.tenant=? AND t.task_id=? AND t.number>1 AND t.state='QUEUED'
        ORDER BY t.number LIMIT 1""", (tenant, identity)).fetchone()
    if (not head or any(head[key] != data[key] for key in ('number', 'run_id', 'edit_revision'))
            or head['materialized'] != (data['run_id'] if creating else None)):
        raise ConfigConflict('队首消息已变化，请重新核对')
    if app.closed or not app.has_job_capacity():
        raise ConfigConflict('当前暂时无法安排执行，消息仍在队列中，请稍后重试')

    jobs = app.observe_jobs()
    now = time.time()
    prior = db.execute("""SELECT t.run_id,r.owner,r.lease_until,json_extract(r.state,'$.status') AS status,
        json_extract(r.state,'$.interruption') AS interruption,
        (s.run_id IS NOT NULL AND s.completed_at IS NULL) AS stopping,
        EXISTS(SELECT 1 FROM actions a WHERE a.tenant_id=t.tenant AND a.run_id=t.run_id
            AND json_extract(a.data,'$.status') IN ('DISPATCHED','UNKNOWN','RECONCILING','NEEDS_REVIEW')) AS uncertain
        FROM task_conversation_turns t JOIN runs r ON r.tenant_id=t.tenant AND r.id=t.run_id
        LEFT JOIN run_cancellations s ON s.tenant_id=t.tenant AND s.run_id=t.run_id
        WHERE t.tenant=? AND t.task_id=? AND t.run_id<>?""", (tenant, identity, head['run_id']))
    settled = (TERMINAL - {'NEEDS_REVIEW'}) | {'WAITING_INPUT'}
    for turn in prior:
        if (turn['status'] not in settled or turn['interruption'] or turn['stopping'] or turn['uncertain']
                or (turn['owner'] and turn['lease_until'] > now) or jobs.get(turn['run_id'], {}).get('active')):
            raise ConfigConflict('还有轮次正在运行或需要核对，请处理后再继续')
    return head


def step(app, identity, data):
    """Start one specific message without issuing a durable dispatch permit."""
    if (not isinstance(data, dict) or set(data) != {'request_id', 'revision', 'number', 'run_id', 'edit_revision'}
            or type(data['revision']) is not int or not 1 <= data['revision'] < 9007199254740991
            or type(data['number']) is not int or not 2 <= data['number'] <= 9007199254740991
            or type(data['edit_revision']) is not int or not 0 <= data['edit_revision'] <= 9007199254740991):
        raise ValueError('请提供操作编号、对话版本、排队轮次、运行编号和编辑版本')
    data = dict(data)
    identifier(data['run_id'])
    request_id = _request_id(data['request_id'])
    expected = {**data, 'revision': data['revision'] + 1}
    store, tenant = app.control_store, app.tenant
    from .task_conversations import TaskConversations
    service = TaskConversations(app, store)

    def accept(db):
        revision = _thread(app, db, identity)
        _ready(app, db, identity, data, revision, creating=True)
        db.execute('INSERT INTO task_queue_step_receipts VALUES(?,?,?,?,?,?,?)',
                   (tenant, identity, request_id, expected['revision'], data['number'], data['run_id'], data['edit_revision']))
        db.execute('UPDATE task_conversations SET revision=?,updated=? WHERE tenant=? AND id=?',
                   (expected['revision'], time.time(), tenant, identity))
        store.event(db, tenant, identity, 'conversation.queue_stepped', expected)

    with app.lock:
        with store.read_snapshot() as db:
            revision = _thread(app, db, identity)
            receipt = _step_receipt(store, db, tenant, identity, request_id)
            if receipt and receipt != expected:
                raise ConfigConflict('此编号已用于另一条消息，请核对原操作')
            if not receipt:
                head = _ready(app, db, identity, data, revision)
                root = service.root(identity, db=db)
                service._reply_permission(root, db=db)
                rows = service.rows(root, db=db)
        if not receipt:
            try:
                service._submit_turn(root, rows, head, accept)
            except (ValueError, KeyError, RuntimeError, OSError, sqlite3.IntegrityError) as error:
                # A simultaneous identical request can win the runs primary
                # key before this transaction reaches its on_created callback.
                latest = read_step(app, identity, request_id)
                if latest['receipt'] == expected:
                    return latest
                if isinstance(error, ConfigConflict):
                    raise
                raise ConfigConflict('未能准备这一轮，请检查智能体和队列后重试') from None
            try:
                app.schedule(data['run_id'], automatic=True)
            except Exception as error:
                # The immutable run and receipt already exist. A worker or the
                # regular restart path may now own it. Never report rejection.
                if getattr(error, 'status', None) not in (409, 429, 503):
                    logging.getLogger(__name__).warning('Could not schedule accepted turn %s', data['run_id'])
    return read_step(app, identity, request_id)
