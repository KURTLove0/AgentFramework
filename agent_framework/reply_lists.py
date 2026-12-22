"""Private, ordered selections of marked replies. Store references, never previews."""
import re
import time

from .contracts import canonical
from .reply_inbox import _selected
from .reply_library import (
    ReplySelectionConflict, _PREVIEW_COLUMNS, _VISIBLE, _preview, _scope, _validate_selection,
)
from .runtime_config import ConfigConflict
from .structured import parse_json
from .workspaces import assert_workspace_active


_ID = re.compile(r'rl-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
_LIMIT = 60
_HISTORY_LIMIT = 10
# Match browser trim() for single-line names, including a pasted byte-order mark.
_TITLE_SPACES = ' \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u3000\ufeff'
_OWNER = 'tenant=:tenant AND workspace=:workspace AND principal=:principal'
# The same visibility checks as the library, narrowed to one exact mark and
# checkpoint. A new mark of the same turn never replaces the saved version.
_SELECTED = '''
    SELECT o.marked_at,
           (json_array_length(r.state,'$.report.citations')>0
            OR json_array_length(r.state,'$.report.claims')>0) AS has_sources,
''' + _PREVIEW_COLUMNS + _VISIBLE + '''
      AND o.task_id=:task_id AND o.number=:number AND o.revision=:revision
      AND m.run_id=:run_id AND r.version=:checkpoint_version
'''


def _identity(identity):
    if not isinstance(identity, str) or not _ID.fullmatch(identity):
        raise ValueError('回复清单编号无效')
    return identity


def _title(value):
    title = value.strip(_TITLE_SPACES) if isinstance(value, str) else ''
    if (not 1 <= len(title) <= 60
            or re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]', title)):
        raise ValueError('请填写单行清单名称，最多 60 个字符')
    return title


def _unique(db, scope, title):
    if db.execute(f'SELECT 1 FROM reply_lists WHERE {_OWNER} AND title=:title AND id<>:id',
                  {**scope, 'title': title}).fetchone():
        raise ValueError('已有同名回复清单，请换一个名称')


def _validate(data):
    if (not isinstance(data, dict) or type(data.get('revision')) is not int
            or not 0 <= data['revision'] < 2**53 - 1):
        raise ValueError('请提供回复清单的当前版本')
    _identity(data.get('id'))
    if set(data) == {'id', 'revision', 'delete'} and data['delete'] is True and data['revision']:
        return None, None
    if set(data) != {'id', 'revision', 'title', 'items'}:
        raise ValueError('保存或删除回复清单的参数无效')
    title = _title(data['title'])
    _validate_selection({'items': data['items'], 'sources': False})
    return title, canonical(data['items'])


def _resolve(db, scope, item):
    row = db.execute(_SELECTED, {**scope, **item}).fetchone()
    preview = _preview(row, '') if row else None
    if not preview:
        return None
    return {**item, 'marked_at': row['marked_at'], 'has_sources': bool(row['has_sources']),
            'title': row['title'], 'archived': bool(row['archived']), **preview}


def _read_scope(app, db, workspace_id):
    if workspace_id is not None:
        return _scope(_selected(app, db, workspace_id))
    assert_workspace_active(db, app.tenant, app.workspace['id'])
    return _scope(app)


def _load(db, scope):
    row = db.execute(f'''SELECT id,revision,title,updated_at,items FROM reply_lists
        WHERE {_OWNER} AND id=:id AND title IS NOT NULL''', scope).fetchone()
    if not row:
        raise KeyError('找不到这份回复清单')
    return row, _references(row['items'])


def _references(encoded):
    try:
        items = parse_json(encoded)
        _validate_selection({'items': items, 'sources': False})
    except (TypeError, ValueError, RecursionError):
        raise ConfigConflict('清单中的回复记录不完整，无法读取') from None
    return items


def _remember(db, scope, row, *, version=None, request_id=None, request_hash=None):
    # Store the outgoing revision, never a resolved preview. Optional metadata
    # identifies a restore that produced the next revision, not this one.
    db.execute('''INSERT INTO reply_list_history
        (tenant,workspace,principal,id,revision,title,items,updated_at,restored_version,request_id,request_hash)
        VALUES(:tenant,:workspace,:principal,:id,:revision,:title,:items,:updated_at,:version,:request_id,:hash)''',
        {**scope, 'revision': row['revision'], 'title': row['title'], 'updated_at': row['updated_at'],
         'items': canonical(_references(row['items'])), 'version': version,
         'request_id': request_id, 'hash': request_hash})
    # Old service versions may have advanced the list without saving history.
    # Retain the last ten actual snapshots, even when revision numbers have gaps.
    db.execute(f'''DELETE FROM reply_list_history WHERE {_OWNER} AND id=:id AND revision NOT IN
        (SELECT revision FROM reply_list_history WHERE {_OWNER} AND id=:id
         ORDER BY revision DESC LIMIT :keep)''', {**scope, 'keep': _HISTORY_LIMIT})


def catalog(app, *, workspace_id=None):
    with app.control_store.read_snapshot() as db:
        scope = _read_scope(app, db, workspace_id)
        rows = db.execute(f'''SELECT id,revision,title,updated_at,json_array_length(items) AS count
            FROM reply_lists WHERE {_OWNER} AND title IS NOT NULL ORDER BY updated_at DESC,id''', scope)
        return {'items': [dict(row) for row in rows]}


def detail(app, identity, *, workspace_id=None):
    identity = _identity(identity)
    with app.control_store.read_snapshot() as db:
        scope = {**_read_scope(app, db, workspace_id), 'id': identity}
        row, items = _load(db, scope)
        # Keep every position, including unavailable replies, without disclosing
        # any identifier, task name or content from an inaccessible turn.
        return {'item': {**row, 'count': len(items),
                         'items': [_resolve(db, scope, item) for item in items]}}


def _receipt(identity, revision, title, updated_at, count):
    if title is None:
        return {'item': {'id': identity, 'revision': revision, 'deleted': True}}
    return {'item': {'id': identity, 'revision': revision, 'title': title,
                     'updated_at': updated_at, 'count': count}}


def update(app, data):
    title, encoded = _validate(data)
    identity, revision = data['id'], data['revision']
    scope = {**_scope(app), 'id': identity}
    items = data.get('items', [])
    with app.control_store.transaction() as db:
        assert_workspace_active(db, app.tenant, scope['workspace'])
        row = db.execute(f'''SELECT revision,title,items,updated_at FROM reply_lists
            WHERE {_OWNER} AND id=:id''', scope).fetchone()
        # Even if a mark has since disappeared, replay the exact same write's
        # receipt without changing the list or returning any reply contents.
        if (row and row['revision'] == revision + 1
                and (row['title'], row['items']) == (title, encoded)):
            return _receipt(identity, row['revision'], title, row['updated_at'], len(items))
        if row and row['title'] is None:
            raise ConfigConflict('这份回复清单已删除，请重新读取列表')
        if revision != (row['revision'] if row else 0):
            raise ConfigConflict('回复清单已变化，请重新读取并核对当前版本')
        if title is not None:
            _unique(db, scope, title)
            if not row and db.execute(f'SELECT COUNT(*) FROM reply_lists WHERE {_OWNER} AND title IS NOT NULL',
                                      scope).fetchone()[0] >= _LIMIT:
                raise ValueError(f'当前空间最多保存 {_LIMIT} 份回复清单，请先删除不再需要的清单')
            for position, item in enumerate(items, 1):
                if _resolve(db, scope, item) is None:
                    raise ReplySelectionConflict(position, '或标记已变化，请移出后重新选择。')
            if row:
                _remember(db, scope, row)
        else:
            db.execute(f'DELETE FROM reply_list_history WHERE {_OWNER} AND id=:id', scope)
        # A delete erases title and references, retaining only a version fence.
        now = time.time()
        db.execute('''INSERT INTO reply_lists
            (tenant,workspace,principal,id,revision,updated_at,title,items)
            VALUES(:tenant,:workspace,:principal,:id,:revision,:updated_at,:title,:items)
            ON CONFLICT(tenant,workspace,principal,id) DO UPDATE SET
                revision=excluded.revision,updated_at=excluded.updated_at,
                title=excluded.title,items=excluded.items''',
            {**scope, 'title': title, 'items': encoded, 'revision': revision + 1, 'updated_at': now})
        return _receipt(identity, revision + 1, title, now, len(items))
