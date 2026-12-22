"""Reconnect selected list positions to the same verified replies, never to new executions."""
import time

from . import reply_inbox, reply_lists, reply_marks, reply_quote
from .contracts import canonical
from .reply_library import _scope, _validate_selection
from .runtime_config import ConfigConflict


_MAX = 2**53 - 1
_CHANGED = '清单、回复或标记已变化，请重新读取后核对。'
_FIELDS = {'task_id', 'run_id', 'number', 'checkpoint_version', 'revision', 'position', 'marked'}


def _validate(identity, data, *, write):
    reply_lists._identity(identity)
    keys = {'revision', 'items'} if write else {'revision'}
    if (not isinstance(data, dict) or set(data) != keys or type(data['revision']) is not int
            or not 1 <= data['revision'] <= _MAX):
        raise ValueError('请提供回复清单的当前版本。')
    if not write:
        return
    if not isinstance(data['items'], list) or not 1 <= len(data['items']) <= 50:
        raise ValueError('请选择 1 到 50 条要找回的回复。')
    previous, refs = 0, []
    for item in data['items']:
        if (not isinstance(item, dict) or set(item) != _FIELDS or type(item['marked']) is not bool
                or type(item['position']) is not int or not previous < item['position'] <= 50):
            raise ValueError('请按清单中的原顺序选择回复，不能重复。')
        previous = item['position']
        refs.append({k: v for k, v in item.items() if k not in ('position', 'marked')})
    _validate_selection({'items': refs, 'sources': False})


def _load(app, db, workspace_id, identity, revision):
    try:
        selected = reply_inbox._selected(app, db, workspace_id)
        scope = {**_scope(selected), 'id': identity}
        row, items = reply_lists._load(db, scope)
    except KeyError:
        raise ConfigConflict(_CHANGED) from None
    if row['revision'] != revision:
        raise ConfigConflict(_CHANGED)
    return selected, scope, row, items


def _candidate(app, db, scope, position, saved):
    task, number, run = saved['task_id'], saved['number'], saved['run_id']
    try:
        mark = reply_marks.current(app, task, number, run, db)
        # Detail requires equality with the saved revision. A higher revision
        # is therefore a missing position, even if someone already re-marked it.
        if mark['revision'] <= saved['revision'] or not mark['marked'] and mark['revision'] == _MAX:
            return None
        latest = {**saved, 'revision': mark['revision']}
        if not app.control_store._optional_table_available(db, 'reply_inbox'):
            return None
        ref = {key: saved[key] for key in ('run_id', 'number', 'checkpoint_version')}
        reply, _ = reply_quote.resolve(app, task, ref, db)
        if mark['marked'] and reply_lists._resolve(db, scope, latest) is None:
            return None
    except ConfigConflict:
        return None
    # Authorization above includes the original checkpoint and every direct
    # or inherited source. Neither source metadata nor full text leaves here.
    row = db.execute(reply_inbox._DETAIL, {**scope, **saved}).fetchone()
    if not row or not isinstance(row['title'], str) or not row['title'].strip():
        return None
    text = reply['text'].strip()
    try:
        row['title'].encode('utf-8')
        text.encode('utf-8')
    except UnicodeEncodeError:
        return None
    return {'position': position, **latest, 'marked': mark['marked'],
            'title': row['title'], 'archived': bool(row['archived']),
            'before': text[:160] + ('…' if len(text) > 160 else ''), 'match': '', 'after': ''}


def preview(app, identity, data, *, workspace_id=None):
    _validate(identity, data, write=False)
    revision = data['revision']
    with app.control_store.read_snapshot() as db:
        selected, scope, _, items = _load(app, db, workspace_id, identity, revision)
        candidates = []
        for position, saved in enumerate(items, 1):
            candidate = _candidate(selected, db, scope, position, saved)
            if candidate:
                candidates.append(candidate)
        return {'id': identity, 'revision': revision, 'candidates': candidates}


def repair(app, identity, data, *, workspace_id=None):
    _validate(identity, data, write=True)
    revision = data['revision']
    if revision == _MAX:
        raise ConfigConflict('清单版本已达上限。')
    with app.lock, app.control_store.transaction() as db:
        selected, scope, previous, items = _load(app, db, workspace_id, identity, revision)
        # Derive every candidate from the stored slot, never from client IDs.
        # Validate the whole selection before changing any bookmark.
        for choice in data['items']:
            position = choice['position']
            if position > len(items):
                raise ConfigConflict(_CHANGED)
            candidate = _candidate(selected, db, scope, position, items[position - 1])
            if not candidate or any(candidate[key] != choice[key] for key in _FIELDS):
                raise ConfigConflict(_CHANGED)
        restored = []
        for choice in data['items']:
            position = choice['position']
            saved = items[position - 1]
            version = choice['revision']
            if not choice['marked']:
                mark = reply_marks.set_mark(selected, saved['task_id'], saved['number'], saved['run_id'],
                                            version, True, db)
                version = mark['revision']
            updated = items[position - 1] = {**saved, 'revision': version}
            if reply_lists._resolve(db, scope, updated) is None:
                raise ConfigConflict(_CHANGED)
            restored.append({'position': position, **updated})
        reply_lists._remember(db, scope, previous)
        changed = db.execute(f'''UPDATE reply_lists SET items=:items,revision=revision+1,updated_at=:now
            WHERE {reply_lists._OWNER} AND id=:id AND title IS NOT NULL AND revision=:revision''',
            {**scope, 'items': canonical(items), 'revision': revision, 'now': time.time()})
        if changed.rowcount != 1:
            raise ConfigConflict(_CHANGED)
        return {'id': identity, 'revision': revision + 1, 'items': restored}
