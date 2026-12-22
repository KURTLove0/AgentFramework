"""Private reply-list snapshots. Restore original references, never bookmarks or reply text."""
import re
import time

from . import reply_inbox, reply_lists, reply_quote
from .contracts import canonical, digest
from .reply_library import _scope
from .reply_lists import _OWNER
from .runtime_config import ConfigConflict


_MAX = 2**53 - 1
_UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
_CHANGED = '清单、历史版本或可用的回复已变化，请重新读取后核对。'


def discard_orphans(store):
    """An older service may have erased the current list without knowing about history."""
    with store.transaction() as db:
        db.execute('''DELETE FROM reply_list_history AS h WHERE NOT EXISTS (
            SELECT 1 FROM reply_lists AS l WHERE l.tenant=h.tenant AND l.workspace=h.workspace
                AND l.principal=h.principal AND l.id=h.id AND l.title IS NOT NULL
                AND l.revision>h.revision)''')


def _load(app, identity, workspace_id, db):
    selected = reply_inbox._selected(app, db, workspace_id)
    scope = {**_scope(selected), 'id': identity}
    row, items = reply_lists._load(db, scope)
    return selected, scope, row, len(items)


def _receipt(current, count, version, request_id):
    return {'id': current['id'], 'revision': current['revision'], 'version': version,
            'request_id': request_id, 'title': current['title'], 'count': count}


def catalog(app, identity, *, workspace_id=None):
    reply_lists._identity(identity)
    with app.control_store.read_snapshot() as db:
        _, scope, current, count = _load(app, identity, workspace_id, db)
        versions, last = [], None
        if app.control_store._optional_table_available(db, 'reply_list_history'):
            rows = db.execute(f'''SELECT revision,title,updated_at,json_array_length(items) AS count,
                restored_version,request_id FROM reply_list_history
                WHERE {_OWNER} AND id=:id AND revision<:current ORDER BY revision DESC LIMIT :keep''',
                {**scope, 'current': current['revision'], 'keep': reply_lists._HISTORY_LIMIT})
            for row in rows:
                versions.append({key: row[key] for key in ('revision', 'title', 'updated_at', 'count')})
                if row['request_id'] and row['revision'] + 1 == current['revision']:
                    last = _receipt(current, count, row['restored_version'], row['request_id'])
        return {'id': identity, 'revision': current['revision'], 'versions': versions, 'last_restore': last}


def _historical(app, db, scope, current, version):
    if (version >= current['revision']
            or not app.control_store._optional_table_available(db, 'reply_list_history')):
        raise ConfigConflict(_CHANGED)
    row = db.execute(f'''SELECT id,revision,title,updated_at,items FROM reply_list_history
        WHERE {_OWNER} AND id=:id AND revision=:version''', {**scope, 'version': version}).fetchone()
    if not row:
        raise ConfigConflict(_CHANGED)
    refs = reply_lists._references(row['items'])
    visible, restorable = [], True
    for ref in refs:
        item = reply_lists._resolve(db, scope, ref)
        if item is not None:
            # A missing mark remains a safe placeholder in the ordinary
            # detail. A visible but source-revoked row would be exposed by
            # that same detail after a restore, so block the entire restore.
            reference = {key: ref[key] for key in ('run_id', 'number', 'checkpoint_version')}
            try:
                if not app.control_store._optional_table_available(db, 'reply_inbox'):
                    raise ConfigConflict(_CHANGED)
                reply_quote.resolve(app, ref['task_id'], reference, db)
            except ConfigConflict:
                item, restorable = None, False
        visible.append(item)
    return {**row, 'count': len(refs), 'items': visible}, restorable, refs


def detail(app, identity, version, *, workspace_id=None):
    reply_lists._identity(identity)
    if type(version) is not int or not 1 <= version <= _MAX:
        raise ValueError('历史版本号无效。')
    with app.control_store.read_snapshot() as db:
        selected, scope, current, _ = _load(app, identity, workspace_id, db)
        item, restorable, _ = _historical(selected, db, scope, current, version)
        return {'id': identity, 'revision': current['revision'], 'version': item, 'restorable': restorable}


def _validate(data):
    if (not isinstance(data, dict) or set(data) != {'revision', 'version', 'title', 'available', 'request_id'}
            or any(type(data[k]) is not int or not 1 <= data[k] <= _MAX for k in ('revision', 'version'))
            or not isinstance(data['request_id'], str) or not _UUID.fullmatch(data['request_id'])):
        raise ValueError('请提供清单版本、历史版本、名称、可用位置和还原请求编号。')
    positions = data['available']
    if (not isinstance(positions, list) or len(positions) > 50
            or any(type(p) is not int or not 1 <= p <= 50 for p in positions)
            or positions != sorted(set(positions))):
        raise ValueError('请按原顺序提供历史版本中可用的回复位置。')
    return reply_lists._title(data['title'])


def restore(app, identity, data, *, workspace_id=None):
    reply_lists._identity(identity)
    title = _validate(data)
    revision, version, request_id = data['revision'], data['version'], data['request_id']
    request_hash = digest(data)
    with app.control_store.transaction() as db:
        try:
            selected, scope, current, count = _load(app, identity, workspace_id, db)
        except KeyError:
            raise ConfigConflict(_CHANGED) from None
        prior = db.execute(f'''SELECT id,revision,request_hash FROM reply_list_history
            WHERE {_OWNER} AND request_id=:request_id''', {**scope, 'request_id': request_id}).fetchone()
        if prior:
            if (prior['id'] == identity and prior['revision'] + 1 == current['revision']
                    and prior['request_hash'] == request_hash):
                return _receipt(current, count, version, request_id)
            raise ConfigConflict(_CHANGED)
        if current['revision'] != revision or revision == _MAX:
            raise ConfigConflict(_CHANGED)
        item, restorable, refs = _historical(selected, db, scope, current, version)
        if not restorable or data['available'] != [i for i, row in enumerate(item['items'], 1) if row]:
            raise ConfigConflict(_CHANGED)
        reply_lists._unique(db, scope, title)
        # The target may be the oldest retained version. Read it before
        # appending the current list and pruning the outgoing history.
        reply_lists._remember(db, scope, current, version=version, request_id=request_id,
                              request_hash=request_hash)
        changed = db.execute(f'''UPDATE reply_lists SET revision=revision+1,title=:title,
            items=:items,updated_at=:now WHERE {_OWNER} AND id=:id AND revision=:revision AND title IS NOT NULL''',
            {**scope, 'title': title, 'items': canonical(refs), 'now': time.time(), 'revision': revision})
        if changed.rowcount != 1:
            raise ConfigConflict(_CHANGED)
        return _receipt({'id': identity, 'title': title, 'revision': revision + 1}, len(refs), version, request_id)
