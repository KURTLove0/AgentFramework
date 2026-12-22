"""Private, per-reply marks. No changes to task state, events or exports."""
import time

from .contracts import PolicyDenied, identifier
from .runtime_config import ConfigConflict
from .task_conversations import TaskConversations
from .workspaces import assert_workspace_active


_MAX_INTEGER = 2**53 - 1


def schema(store):
    with store.transaction() as db:
        db.execute('''CREATE TABLE IF NOT EXISTS reply_marks(
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            task_id TEXT NOT NULL, number INTEGER NOT NULL, run_id TEXT NOT NULL,
            revision INTEGER NOT NULL, marked INTEGER NOT NULL,
            PRIMARY KEY(tenant,workspace,principal,task_id,number))''')
        # Keep the original mark records readable by older versions. A local
        # sequence, independent of wall time, also survives clock changes.
        db.execute('''CREATE TABLE IF NOT EXISTS reply_mark_order(
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            task_id TEXT NOT NULL, number INTEGER NOT NULL, revision INTEGER NOT NULL,
            position INTEGER NOT NULL, marked_at REAL,
            PRIMARY KEY(tenant,workspace,principal,task_id,number),
            UNIQUE(tenant,workspace,principal,position))''')
        # Backfill only missing or changed records from an earlier version.
        # Insertion order is known, the original date is not.
        db.execute('''INSERT OR REPLACE INTO reply_mark_order
            (tenant,workspace,principal,task_id,number,revision,position,marked_at)
            SELECT m.tenant,m.workspace,m.principal,m.task_id,m.number,m.revision,
                   (SELECT COALESCE(MAX(o.position),0) FROM reply_mark_order o
                    WHERE o.tenant=m.tenant AND o.workspace=m.workspace AND o.principal=m.principal)
                   + ROW_NUMBER() OVER (PARTITION BY m.tenant,m.workspace,m.principal ORDER BY m.rowid),
                   NULL
            FROM reply_marks m LEFT JOIN reply_mark_order old
                USING (tenant,workspace,principal,task_id,number)
            WHERE old.revision IS NULL OR old.revision!=m.revision''')


def _key(app, task_id):
    return app.tenant, app.workspace['id'], app.principal, task_id


def _mark(row):
    return {'number': row['number'], 'run_id': row['run_id'],
            'revision': row['revision'], 'marked': bool(row['marked'])}


def read(app, task_id, db):
    """Project an already authorized task in the caller's detail snapshot."""
    marks = []
    if app.control_store._optional_table_available(db, 'reply_marks'):
        rows = db.execute('''SELECT number,run_id,revision,marked FROM reply_marks
            WHERE tenant=? AND workspace=? AND principal=? AND task_id=?
            ORDER BY number''', _key(app, task_id))
        # Unmarked revisions prevent late responses from reviving old marks.
        marks = [_mark(row) for row in rows]
    return {'task_id': task_id, 'marks': marks}


def authorized_root(app, task_id, db):
    """Authorize the exact task and workspace in a caller's existing snapshot."""
    assert_workspace_active(db, app.tenant, app.workspace['id'])
    root = TaskConversations(app, app.control_store).root(task_id, db=db)
    context = root['task'].get('conversation_context')
    if root['run_id'] != task_id or context and (context['turn'] != 1 or context['task_id'] != task_id):
        raise KeyError('conversation root required')
    thread = db.execute('''SELECT workspace,project,principal FROM task_conversations
        WHERE tenant=? AND id=?''', (app.tenant, task_id)).fetchone()
    if thread and tuple(thread) != (app.workspace['id'], app.workspace['project_id'], app.principal):
        raise PolicyDenied('conversation outside current workspace')
    return root


def inspect(app, task_id):
    with app.control_store.read_snapshot() as db:
        authorized_root(app, task_id, db)
        return read(app, task_id, db)


def _has_reply(report):
    if not isinstance(report, dict):
        return False
    sections = report.get('sections')
    texts = [report.get('content'), report.get('answer')]
    if isinstance(sections, dict):
        texts.extend(sections.values())
    return any(isinstance(text, str) and text.strip() for text in texts)


def _check_reply(app, root, number, run_id, db):
    task_id = root['run_id']
    turn = db.execute('''SELECT run_id,state FROM task_conversation_turns
        WHERE tenant=? AND task_id=? AND number=?''', (app.tenant, task_id, number)).fetchone()
    # A task can have a first reply before follow-up messages register its thread.
    if number == 1 and task_id == run_id and not turn:
        run = root
    elif not turn or turn['run_id'] != run_id or turn['state'] != 'RUNNING':
        raise ConfigConflict('回复轮次已变化或尚未执行，请刷新对话后核对')
    else:
        run = root if number == 1 else app.control_store.load(app.tenant, run_id, db=db)
    task = run['task']
    if task['principal'] != app.principal or task['project_id'] != app.workspace['project_id']:
        raise PolicyDenied('conversation turn outside scope')
    context = task.get('conversation_context') or {}
    if run['run_id'] != run_id or (number > 1 and (context.get('task_id'), context.get('turn')) != (task_id, number)):
        raise ConfigConflict('回复与当前任务不匹配，请刷新对话后核对')
    if (run['status'] != 'SUCCEEDED' or not _has_reply(run.get('report'))
            or app.control_store.cancellation(app.tenant, run_id, db=db)):
        raise ConfigConflict('只能标记已完成且未取消的回复')


def current(app, task_id, number, run_id, db):
    """Project one already authorized reply in the caller's snapshot."""
    row = None
    if app.control_store._optional_table_available(db, 'reply_marks'):
        row = db.execute('''SELECT number,run_id,revision,marked FROM reply_marks
            WHERE tenant=? AND workspace=? AND principal=? AND task_id=? AND number=?''',
            (*_key(app, task_id), number)).fetchone()
    if not row:
        return {'number': number, 'run_id': run_id, 'revision': 0, 'marked': False}
    if (row['run_id'] != run_id or type(row['revision']) is not int or not 0 <= row['revision'] <= _MAX_INTEGER
            or type(row['marked']) is not int or row['marked'] not in (0, 1)):
        raise ConfigConflict('回复对应的运行已变化，请刷新对话后核对')
    return _mark(row)


def set_mark(app, task_id, number, run_id, revision, marked, db):
    """Commit a validated mark after the caller authorized this reply in the same transaction."""
    mark = current(app, task_id, number, run_id, db)
    if revision != mark['revision']:
        if revision + 1 != mark['revision'] or marked != mark['marked']:
            raise ConfigConflict('回复标记已变化，请核对当前状态后再操作')
        return mark
    if marked == mark['marked']:
        return mark
    if revision == _MAX_INTEGER:
        raise ConfigConflict('回复标记版本已达上限')
    key = (*_key(app, task_id), number)
    db.execute('''INSERT INTO reply_marks
        (tenant,workspace,principal,task_id,number,run_id,revision,marked)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(tenant,workspace,principal,task_id,number)
        DO UPDATE SET revision=excluded.revision, marked=excluded.marked''',
        (*key, run_id, revision + 1, int(marked)))
    # Retain the high-water mark even if every reply is unmarked while
    # another window is paging. Retries never advance the sequence.
    db.execute('''INSERT OR REPLACE INTO reply_mark_order
        (tenant,workspace,principal,task_id,number,revision,position,marked_at)
        SELECT ?,?,?,?,?,?,COALESCE(MAX(position),0)+1,? FROM reply_mark_order
        WHERE tenant=? AND workspace=? AND principal=?''',
        (*key, revision + 1, time.time() if marked else None, *key[:3]))
    return {**mark, 'revision': revision + 1, 'marked': marked}


def update(app, task_id, data):
    if (not isinstance(data, dict) or set(data) != {'number', 'run_id', 'revision', 'marked'}
            or type(data['number']) is not int or not 1 <= data['number'] <= _MAX_INTEGER
            or type(data['revision']) is not int or not 0 <= data['revision'] <= _MAX_INTEGER
            or type(data['marked']) is not bool):
        raise ValueError('请提供回复轮次、运行编号、标记状态和当前版本')
    number, run_id = data['number'], identifier(data['run_id'])
    with app.lock, app.control_store.transaction() as db:
        root = authorized_root(app, task_id, db)
        _check_reply(app, root, number, run_id, db)
        mark = set_mark(app, task_id, number, run_id, data['revision'], data['marked'], db)
    return {'task_id': task_id, 'mark': mark}
