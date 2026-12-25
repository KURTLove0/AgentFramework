"""Private, versioned test fixtures for the workflow canvas."""
import json
import time
from uuid import uuid4

from .agents import text
from .contracts import PolicyDenied, canonical, digest, identifier
from .knowledge import Library
from .runtime_config import ConfigConflict
from .workflow_assertions import from_output, validate as validate_assertions
from .workspaces import assert_workspace_active


_SCOPE = 'tenant=? AND workspace=? AND principal=? AND scope_type=? AND scope_id=?'
_UNAVAILABLE = '固定数据引用的资料已撤回、过期或不可用，请取消固定并重新运行节点。'
_CHANGED = '固定数据已更改，请刷新后重新查看。'
_SET_CHANGED = '测试数据组已更改，请刷新后重新查看。'
_MISMATCH = '节点已移除、类型已改变或智能体不匹配，请重新核对画布。'


def schema(store):
    # Serialize the schema check with other local service startups. Existing
    # groups keep their IDs, versions and fixtures and start with no rules.
    with store.transaction() as db:
        db.execute('''CREATE TABLE IF NOT EXISTS workflow_pins (
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            scope_type TEXT NOT NULL, scope_id TEXT NOT NULL, node_id TEXT NOT NULL,
            kind TEXT NOT NULL, agent_id TEXT, version TEXT NOT NULL, edited INTEGER NOT NULL,
            updated_at REAL NOT NULL, output TEXT NOT NULL, sources TEXT NOT NULL,
            PRIMARY KEY (tenant,workspace,principal,scope_type,scope_id,node_id))''')
        db.execute('''CREATE TABLE IF NOT EXISTS workflow_pin_sets (
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            scope_type TEXT NOT NULL, scope_id TEXT NOT NULL, id TEXT NOT NULL,
            name TEXT NOT NULL, version TEXT NOT NULL, updated_at REAL NOT NULL,
            node_ids TEXT NOT NULL, fingerprint TEXT NOT NULL, snapshot TEXT NOT NULL,
            assertions TEXT NOT NULL DEFAULT '[]', assertion_sources TEXT NOT NULL DEFAULT '[]',
            PRIMARY KEY (tenant,workspace,principal,scope_type,scope_id,id),
            UNIQUE (tenant,workspace,principal,scope_type,scope_id,name))''')
        columns = {r[1] for r in db.execute('PRAGMA table_info(workflow_pin_sets)')}
        for name in ('assertions', 'assertion_sources'):
            if name not in columns:
                db.execute(f"ALTER TABLE workflow_pin_sets ADD COLUMN {name} TEXT NOT NULL DEFAULT '[]'")
        db.execute('''CREATE TABLE IF NOT EXISTS workflow_agent_aliases (
            tenant TEXT NOT NULL, workspace TEXT NOT NULL, principal TEXT NOT NULL,
            workflow_id TEXT NOT NULL, revision INTEGER NOT NULL, node_id TEXT NOT NULL,
            alias TEXT NOT NULL, agent_id TEXT NOT NULL,
            PRIMARY KEY (tenant,workspace,principal,workflow_id,revision,node_id))''')


def sources_current(library, access, sources, *, db=None):
    """Check all supplied sources, even if an edit removed every citation."""
    if not sources:
        return True
    try:
        with library.store.read_snapshot(db) as connection:
            for ref, expected in sources:
                asset = library.get(access, ref, db=connection)
                if (asset['content_hash'] != expected or asset['status'] != 'PUBLISHED'
                        or not asset['effective_at'] <= time.time() < asset['effective_until']):
                    return False
    except (KeyError, ValueError, PolicyDenied):
        return False
    return True


def _scope(app, data):
    fields = {'workflow_id', 'history_id'}.intersection(data)
    if len(fields) != 1:
        raise ValueError('请选择一个工作流或画布草稿')
    field = fields.pop()
    return app.tenant, app.workspace['id'], app.principal, field, identifier(data[field])


def _check(db, scope):
    tenant, workspace, _, field, identity = scope
    assert_workspace_active(db, tenant, workspace)
    if field == 'workflow_id' and not db.execute(
            'SELECT 1 FROM workflows WHERE tenant=? AND workspace=? AND id=?',
            (tenant, workspace, identity)).fetchone():
        raise KeyError('工作流不存在')


def _row(db, scope, node_id, version):
    row = db.execute(f'SELECT * FROM workflow_pins WHERE {_SCOPE} AND node_id=?',
                     (*scope, identifier(node_id))).fetchone()
    if not row:
        raise KeyError('节点未固定')
    if row['version'] != identifier(version):
        raise ConfigConflict(_CHANGED)
    return row


def _public(row, visible=True):
    return dict(node_id=row['node_id'], kind=row['kind'], agent_id=row['agent_id'],
                version=row['version'], updated_at=row['updated_at'], edited=bool(row['edited']),
                output=json.loads(row['output']) if visible else None, output_unavailable=not visible)


def _fingerprint(entries):
    # Reapplying a set gives pins fresh versions. Identical outputs can still
    # depend on different sources, so include their provenance in the comparison.
    return digest({key: [row['kind'], row['agent_id'], row['output'], row['sources']]
                   for key, row in entries.items()})


def _listing(db, scope, library, access, bindings=None):
    rows = db.execute(f'SELECT * FROM workflow_pins WHERE {_SCOPE} ORDER BY updated_at DESC', scope).fetchall()
    pins = [_public(row, sources_current(library, access, json.loads(row['sources']), db=db))
            for row in rows]
    by_id = {r['node_id']: r for r in rows}
    visible = by_id.keys() if bindings is None else by_id.keys() & bindings.keys()
    # A GET cannot see which cards were deleted or restored in the editor.
    # Compare the saved members independently of pins belonging to other revisions.
    fingerprints = {}
    groups = db.execute(f'''SELECT id,name,version,updated_at,node_ids,fingerprint,assertions,assertion_sources
                            FROM workflow_pin_sets WHERE {_SCOPE} ORDER BY updated_at DESC''', scope)
    sets = []
    for row in groups:
        ids = tuple(json.loads(row['node_ids']))
        if ids not in fingerprints:
            fingerprints[ids] = (_fingerprint({key: by_id[key] for key in ids})
                                 if all(key in by_id for key in ids) else None)
        matches = row['fingerprint'] == fingerprints[ids]
        allowed = sources_current(library, access, json.loads(row['assertion_sources']), db=db)
        sets.append(dict(id=row['id'], name=row['name'], version=row['version'],
                         updated_at=row['updated_at'], node_ids=list(ids), members_match=matches,
                         assertions=json.loads(row['assertions']) if allowed else [],
                         assertions_unavailable=not allowed,
                         active=matches and set(ids) == visible))
    return dict(pins=pins, sets=sets)


def list_pins(app, workflow_id=None, history_id=None):
    scope = _scope(app, {k: v for k, v in (('workflow_id', workflow_id), ('history_id', history_id))
                         if v is not None})
    library, access = Library(app.control_store), app.library_access()
    with app.control_store.read_snapshot() as db:
        _check(db, scope)
        return _listing(db, scope, library, access)


def _validate(value, prior=None, depth=0):
    """Only the content of a fixture is editable. Never accept new evidence bindings."""
    if depth > 32:
        raise ValueError('固定数据嵌套层级超过 32 层')
    if isinstance(value, str) and '\x00' in value:
        raise ValueError('固定数据不能包含空字符')
    if isinstance(value, list):
        old = prior if isinstance(prior, list) else []
        for i, child in enumerate(value):
            _validate(child, old[i] if i < len(old) else None, depth + 1)
    if isinstance(value, dict):
        old = prior if isinstance(prior, dict) else {}
        for key, child in value.items():
            if not isinstance(key, str) or '\x00' in key or key in ('__proto__', 'constructor', 'prototype'):
                raise ValueError('固定数据包含无效字段名')
            _validate(child, old.get(key), depth + 1)
            if key == 'citations':
                if not isinstance(child, list) or (child and canonical(child) != canonical(old.get(key))):
                    raise ValueError('引用只能保留原值或清空')
            elif key in ('ref', 'content_hash', 'workflow_sources') or key.endswith(('_ref', '_refs')):
                if key not in old or canonical(child) != canonical(old[key]):
                    raise ValueError('不能添加或修改来源、工具和证据引用')


def _encode(output, kind, prior):
    if not isinstance(output, dict) or not output:
        raise ValueError('固定数据必须是非空 JSON 对象')
    if kind == 'if' and type(output.get('matched')) is not bool:
        raise ValueError('条件分支的 matched 必须为 true 或 false')
    _validate(output, prior)
    encoded = canonical(output)
    if len(encoded.encode('utf-8')) > 48000:
        raise ValueError('固定数据不能超过 48,000 字节')
    return encoded


def _binding(value, *, allow_unconfigured=False):
    kind, agent = value['kind'], value['agent_id']
    if kind == 'agent':
        if allow_unconfigured and agent is None:
            return kind, None
        return kind, identifier(agent)
    if kind not in ('retrieval', 'if', 'merge') or agent is not None:
        raise ValueError('节点类型或智能体绑定无效')
    return kind, None


def _insert_pin(db, scope, node_id, entry):
    version = 'pin-' + uuid4().hex
    inserted = db.execute('''INSERT INTO workflow_pins
        (tenant,workspace,principal,scope_type,scope_id,node_id,kind,agent_id,
         version,edited,updated_at,output,sources)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING''',
        (*scope, node_id, entry['kind'], entry['agent_id'], version, entry['edited'],
         time.time(), entry['output'], entry['sources']))
    if not inserted.rowcount:
        raise ConfigConflict(_CHANGED)
    return version


def _check_import(db, app, scope, source, binding, library, access):
    """Recheck both the target canvas and the source lineage inside the write transaction."""
    from .workflow_execution_history import linked_workflow
    if source.get(scope[-2]) != scope[-1] or (scope[-2] == 'history_id' and source.get('workflow_id')):
        raise KeyError('执行记录不属于当前画布')
    if binding is not None and (source['kind'], source.get('agent_id')) != binding:
        raise ConfigConflict(_MISMATCH)
    if scope[-2] == 'history_id' and linked_workflow(db, app, scope[-1]):
        raise ConfigConflict('草稿已保存，请重新打开已保存的工作流。')
    if not sources_current(library, access, source['pins'], db=db):
        raise PolicyDenied(_UNAVAILABLE)


def _pin_source(app, scope, node_id, source, replace=None, binding=None):
    library, access = Library(app.control_store), app.library_access()
    with app.control_store.transaction() as db:
        _check(db, scope)
        _check_import(db, app, scope, source, binding, library, access)
        entry = dict(kind=source['kind'], agent_id=source.get('agent_id'), edited=bool(source.get('edited')),
                     output=_encode(source['output'], source['kind'], source['output']),
                     sources=canonical(sorted(source['pins'])))
        if replace is not None:
            _row(db, scope, node_id, replace)
            db.execute(f'DELETE FROM workflow_pins WHERE {_SCOPE} AND node_id=?', (*scope, node_id))
        version = _insert_pin(db, scope, node_id, entry)
        return _public(_row(db, scope, node_id, version))


def import_history(app, data):
    """Freeze an authorized snapshot without accepting any client-provided data."""
    from .workflow_debug import history_pin_source
    scope = _scope(app, data)
    if (set(data) != {scope[-2], 'node_id', 'request_id', 'source', 'kind', 'agent_id', 'version'}
            or data['source'] not in ('canvas', 'formal')):
        raise ValueError('请指定执行来源、记录、目标节点和当前固定版本')
    node_id = identifier(data['node_id'])
    version = identifier(data['version']) if data['version'] is not None else None
    binding = _binding(data)
    source = history_pin_source(app, data['source'], identifier(data['request_id']), node_id)
    return _pin_source(app, scope, node_id, source, version, binding)


def save(app, data):
    scope = _scope(app, data)
    fields = set(data) - {scope[-2]}
    if fields not in ({'node_id', 'version', 'output'}, {'node_id', 'request_id'}):
        raise ValueError('请指定节点调试记录，或提供当前固定版本和输出数据')
    node_id = identifier(data['node_id'])
    if 'request_id' in data:
        # Obtain the trusted snapshot before acquiring a SQLite writer lock.
        source = app.workflow_debug.pin_source(app, identifier(data['request_id']), node_id)
        return _pin_source(app, scope, node_id, source)
    library, access = Library(app.control_store), app.library_access()
    version = 'pin-' + uuid4().hex
    with app.control_store.transaction() as db:
        _check(db, scope)
        current = _row(db, scope, node_id, data['version'])
        if not sources_current(library, access, json.loads(current['sources']), db=db):
            raise PolicyDenied(_UNAVAILABLE)
        payload = _encode(data['output'], current['kind'], json.loads(current['output']))
        db.execute(f'''UPDATE workflow_pins SET version=?, edited=1, updated_at=?, output=?
                       WHERE {_SCOPE} AND node_id=?''',
                   (version, time.time(), payload, *scope, node_id))
        return _public(_row(db, scope, node_id, version))


def delete(app, data):
    scope = _scope(app, data)
    if set(data) != {scope[-2], 'node_id', 'version'}:
        raise ValueError('取消固定需要节点和当前版本')
    with app.control_store.transaction() as db:
        _check(db, scope)
        _row(db, scope, data['node_id'], data['version'])
        db.execute(f'DELETE FROM workflow_pins WHERE {_SCOPE} AND node_id=?', (*scope, data['node_id']))
    return {'deleted': True}


def _set_row(db, scope, data):
    row = db.execute(f'SELECT * FROM workflow_pin_sets WHERE {_SCOPE} AND id=?',
                     (*scope, identifier(data['set_id']))).fetchone()
    if not row:
        raise KeyError('测试数据组不存在')
    if row['version'] != identifier(data['version']):
        raise ConfigConflict(_SET_CHANGED)
    return row


def _bindings(data):
    if not isinstance(data['bindings'], dict):
        raise ValueError('请提供当前画布的节点绑定')
    bindings = {}
    for key, item in data['bindings'].items():
        if not isinstance(item, dict) or set(item) != {'kind', 'agent_id'}:
            raise ValueError('节点绑定无效')
        bindings[identifier(key)] = _binding(item, allow_unconfigured=True)
    return bindings


def _canvas(db, scope, data, bindings):
    """Compare every visible pin, including additions from another editor.

    Nodes deleted from this draft are outside this edit. Their fixtures may
    still belong to another open revision and must not block or be deleted by a switch.
    """
    if not isinstance(data['pinned'], dict):
        raise ValueError('请提供当前画布的节点绑定和固定版本')
    versions = {identifier(k): identifier(v) for k, v in data['pinned'].items()}
    rows = db.execute(f'SELECT * FROM workflow_pins WHERE {_SCOPE}', scope)
    active = {r['node_id']: r for r in rows if r['node_id'] in bindings}
    if {k: r['version'] for k, r in active.items()} != {k: v for k, v in versions.items() if k in bindings}:
        raise ConfigConflict(_CHANGED)
    return active


def _verify_set(db, library, access, bindings, entries):
    sources = set()
    for key, row in entries.items():
        if bindings.get(key) != (row['kind'], row['agent_id']):
            raise ConfigConflict(_MISMATCH)
        sources.update(tuple(pin) for pin in json.loads(row['sources']))
    if not sources_current(library, access, sources, db=db):
        raise PolicyDenied('测试数据组引用的资料已撤回、过期或不可用。当前固定数据保持不变。')
    return sources


def _assertion_sources(db, library, access, group):
    sources = {tuple(pin) for pin in json.loads(group['assertion_sources'])}
    if not sources_current(library, access, sources, db=db):
        raise PolicyDenied('断言引用的资料已撤回、过期或不可用，请先清空断言再重新配置。')
    return sources


def _edit_sources(db, library, access, bindings, group):
    # Edits can keep excerpts from earlier fixtures, even after replacing
    # the inputs. Clearing all rules also clears their source references.
    sources = _verify_set(db, library, access, bindings, json.loads(group['snapshot']))
    sources.update(_assertion_sources(db, library, access, group))
    return sources


def _write_assertions(db, scope, key, rules, sources):
    db.execute(f'''UPDATE workflow_pin_sets SET assertions=?,assertion_sources=?,version=?,updated_at=?
                   WHERE {_SCOPE} AND id=?''',
               (canonical(rules), canonical(sorted(sources)), 'set-version-' + uuid4().hex, time.time(),
                *scope, key))


def save_assertions(app, data):
    """Update a group's expectations independently of the editor's live fixtures."""
    scope = _scope(app, data)
    if set(data) != {scope[-2], 'set_id', 'version', 'bindings', 'assertions'}:
        raise ValueError('保存断言需要数据组版本、节点绑定与断言规则')
    bindings = _bindings(data)
    rules = validate_assertions(data['assertions'], set(bindings))
    library, access = Library(app.control_store), app.library_access()
    with app.control_store.transaction() as db:
        _check(db, scope)
        group = _set_row(db, scope, data)
        sources = _edit_sources(db, library, access, bindings, group) if rules else set()
        _write_assertions(db, scope, group['id'], rules, sources)
        return _listing(db, scope, library, access, bindings)


def _snapshot_set(db, scope, library, access, data, bindings, *, allow_empty=False):
    name = text(data['name'], '测试数据组名称', 60)
    key = _set_row(db, scope, data)['id'] if 'set_id' in data else 'set-' + uuid4().hex
    rows = _canvas(db, scope, data, bindings)
    if not rows and not allow_empty:
        raise ValueError('请先在当前画布固定至少一个节点的输出')
    if db.execute(f'SELECT 1 FROM workflow_pin_sets WHERE {_SCOPE} AND name=? AND id<>?',
                  (*scope, name, key)).fetchone():
        raise ConfigConflict('同名测试数据组已存在，请更换名称或选择覆盖。')
    sources = _verify_set(db, library, access, bindings, rows)
    entries = {k: {f: row[f] for f in ('kind', 'agent_id', 'edited', 'output', 'sources')}
               for k, row in rows.items()}
    db.execute('''INSERT INTO workflow_pin_sets
        (tenant,workspace,principal,scope_type,scope_id,id,name,version,updated_at,node_ids,fingerprint,snapshot)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(tenant,workspace,principal,scope_type,scope_id,id) DO UPDATE SET
        name=excluded.name, version=excluded.version, updated_at=excluded.updated_at,
        node_ids=excluded.node_ids, fingerprint=excluded.fingerprint, snapshot=excluded.snapshot''',
        (*scope, key, name, 'set-version-' + uuid4().hex, time.time(), canonical(sorted(entries)),
         _fingerprint(entries), canonical(entries)))
    return key, sources


def save_set(app, data):
    """A set is a copy, including provenance. It never points to mutable pin rows."""
    scope = _scope(app, data)
    required = {scope[-2], 'name', 'pinned', 'bindings'}
    if set(data) not in (required, required | {'set_id', 'version'}):
        raise ValueError('保存测试数据组需要名称、节点绑定和当前固定版本')
    bindings = _bindings(data)
    library, access = Library(app.control_store), app.library_access()
    with app.control_store.transaction() as db:
        _check(db, scope)
        _snapshot_set(db, scope, library, access, data, bindings)
        return _listing(db, scope, library, access, bindings)


def save_expected(app, data):
    """Derive checks from an authorized output, without rerunning a node or changing live pins."""
    from .workflow_debug import history_pin_source
    scope = _scope(app, data)
    source = data.get('source')
    common = {scope[-2], 'bindings', 'node_id', 'source', 'paths',
              'pin_version' if source == 'pin' else 'request_id'}
    if (source not in ('pin', 'debug', 'canvas', 'formal') or
            set(data) not in (common | {'name', 'pinned'}, common | {'set_id', 'version'})):
        raise ValueError('请选择输出记录、字段和目标测试数据组')
    node_id, bindings = identifier(data['node_id']), _bindings(data)
    if node_id not in bindings:
        raise ConfigConflict(_MISMATCH)
    # Debug and history readers may acquire their own locks. Fetch the immutable
    # record first, then verify provenance again in the transaction below.
    if source == 'debug':
        actual = app.workflow_debug.pin_source(app, identifier(data['request_id']), node_id)
    elif source != 'pin':
        actual = history_pin_source(app, source, identifier(data['request_id']), node_id)
    library, access = Library(app.control_store), app.library_access()
    with app.control_store.transaction() as db:
        _check(db, scope)
        if source == 'pin':
            pin = _row(db, scope, node_id, data['pin_version'])
            actual = {scope[-2]: scope[-1], 'kind': pin['kind'], 'agent_id': pin['agent_id'],
                      'output': json.loads(pin['output']), 'pins': {tuple(p) for p in json.loads(pin['sources'])}}
        _check_import(db, app, scope, actual, bindings[node_id], library, access)
        checks = from_output(node_id, actual['output'], data['paths'])
        if 'set_id' in data:
            group = _set_row(db, scope, data)
            key = group['id']
            sources = _edit_sources(db, library, access, bindings, group)
            prior = validate_assertions(json.loads(group['assertions']), None)
            # Removing a previously selected field must also remove its equality
            # check. Keep other predicates and checks on all other nodes intact.
            keep = [r for r in prior if r['node_id'] != node_id or r['op'] != 'eq']
        else:
            # With no pinned inputs the next batch executes the entire graph.
            key, sources = _snapshot_set(db, scope, library, access, data, bindings, allow_empty=True)
            keep = []
        rules = validate_assertions(keep + checks, None)
        sources.update(actual['pins'])
        _write_assertions(db, scope, key, rules, sources)
        return dict(_listing(db, scope, library, access, bindings), saved_set_id=key)


def apply_set(app, data):
    scope = _scope(app, data)
    if set(data) != {scope[-2], 'set_id', 'version', 'pinned', 'bindings'}:
        raise ValueError('切换测试数据组需要组版本、节点绑定和当前固定版本')
    library, access = Library(app.control_store), app.library_access()
    with app.control_store.transaction() as db:
        _check(db, scope)
        entries = json.loads(_set_row(db, scope, data)['snapshot'])
        bindings = _bindings(data)
        rows = _canvas(db, scope, data, bindings)
        _verify_set(db, library, access, bindings, entries)
        db.executemany(f'DELETE FROM workflow_pins WHERE {_SCOPE} AND node_id=?',
                       [(*scope, key) for key in rows])
        for key, entry in entries.items():
            _insert_pin(db, scope, key, entry)
        return _listing(db, scope, library, access, bindings)


def delete_set(app, data):
    scope = _scope(app, data)
    if set(data) != {scope[-2], 'set_id', 'version'}:
        raise ValueError('删除测试数据组需要组标识和当前版本')
    library, access = Library(app.control_store), app.library_access()
    with app.control_store.transaction() as db:
        _check(db, scope)
        row = _set_row(db, scope, data)
        db.execute(f'DELETE FROM workflow_pin_sets WHERE {_SCOPE} AND id=?', (*scope, row['id']))
        return _listing(db, scope, library, access)


def resolve_set(app, data, graph):
    """Read one immutable batch input. Do not apply it to the editor's live pins."""
    scope = _scope(app, data)
    ref = data['test_set']
    if not isinstance(ref, dict) or set(ref) != {'id', 'version', 'batch_id'}:
        raise ValueError('批量调试需要数据组标识、版本和批次标识')
    batch_id = identifier(ref['batch_id'])
    bindings = {key: (node.get('type', 'agent'), node.get('agent_id')) for key, node in graph.items()}
    library, access = Library(app.control_store), app.library_access()
    with app.control_store.read_snapshot() as db:
        _check(db, scope)
        group = _set_row(db, scope, dict(set_id=ref['id'], version=ref['version']))
        entries = json.loads(group['snapshot'])
        _verify_set(db, library, access, bindings, entries)
        sources = _assertion_sources(db, library, access, group)
    # The group version identifies a whole snapshot. Each member needs its
    # own stable input identity, independent of any editor pin version.
    fixed = {key: dict(output=json.loads(entry['output']), edited=bool(entry['edited']),
                       version='set-pin-' + digest([group['version'], key]),
                       pins={tuple(source) for source in json.loads(entry['sources'])})
             for key, entry in entries.items()}
    info = dict(id=group['id'], version=group['version'], name=group['name'], batch_id=batch_id)
    # A deleted target is a failed assertion, so revalidate the document
    # without rejecting references to nodes missing from this revision.
    rules = validate_assertions(json.loads(group['assertions']), None)
    return fixed, info, rules, sources


def resolve(app, data, graph):
    """A preview can supply version references only. Read the artifacts from this scope."""
    versions = data.get('pinned', {})
    if not isinstance(versions, dict) or not versions.keys() <= graph.keys():
        raise ValueError('固定数据必须引用当前调试范围内的节点')
    if not versions:
        return {}
    scope = _scope(app, data)
    library, access = Library(app.control_store), app.library_access()
    result = {}
    with app.control_store.read_snapshot() as db:
        _check(db, scope)
        for node_id, version in versions.items():
            row = _row(db, scope, node_id, version)
            node = graph[node_id]
            if row['kind'] != node.get('type', 'agent') or row['agent_id'] != node.get('agent_id'):
                raise ConfigConflict('固定数据与当前节点类型或智能体不匹配，请先取消固定。')
            pins = {tuple(source) for source in json.loads(row['sources'])}
            if not sources_current(library, access, pins, db=db):
                raise PolicyDenied(_UNAVAILABLE)
            result[node_id] = dict(output=json.loads(row['output']), version=row['version'],
                                   edited=bool(row['edited']), pins=pins)
    return result


def record_agents(db, app, workflow_id, revision, nodes, mapping):
    """Remember exact draft bindings before replacing aliases in the save transaction."""
    aliases = {(n['id'], n['agent_id']): mapping[n['agent_id']]
               for n in nodes if n.get('agent_id') in mapping}
    db.executemany('''INSERT INTO workflow_agent_aliases
        (tenant,workspace,principal,workflow_id,revision,node_id,alias,agent_id)
        VALUES(?,?,?,?,?,?,?,?)''',
        ((app.tenant, app.workspace['id'], app.principal, workflow_id, revision,
          node_id, alias, actual) for (node_id, alias), actual in aliases.items()))
    # An edit of a saved workflow already has a workflow scope. There will be
    # no subsequent draft bind to update these references.
    if revision > 1:
        saved = _scope(app, {'workflow_id': workflow_id})
        _transfer(db, saved, saved, aliases)


def saved_agent_id(db, app, workflow_id, revision, node_id, agent_id):
    """A missing record, including a legacy save, cannot prove an alias identity."""
    if not workflow_id or not (agent_id or '').startswith('draft-agent-'):
        return agent_id
    row = db.execute('''SELECT agent_id FROM workflow_agent_aliases WHERE tenant=? AND workspace=?
                        AND principal=? AND workflow_id=? AND revision=? AND node_id=? AND alias=?''',
                     (app.tenant, app.workspace['id'], app.principal, workflow_id, revision, node_id, agent_id)).fetchone()
    return row['agent_id'] if row else agent_id


def bind(db, app, history_id, workflow_id):
    """Move draft fixtures alongside execution history in the same transaction."""
    draft = _scope(app, {'history_id': history_id})
    saved = _scope(app, {'workflow_id': workflow_id})
    _check(db, saved)
    rows = db.execute('''SELECT node_id,alias,agent_id FROM workflow_agent_aliases
                         WHERE tenant=? AND workspace=? AND principal=? AND workflow_id=? AND revision=1''',
                      (*saved[:3], workflow_id))
    return _transfer(db, draft, saved, {(r['node_id'], r['alias']): r['agent_id'] for r in rows})


def _transfer(db, origin, saved, aliases):
    rows = db.execute(f'SELECT node_id,agent_id FROM workflow_pins WHERE {_SCOPE}', origin).fetchall()
    groups = db.execute(f'SELECT id,snapshot FROM workflow_pin_sets WHERE {_SCOPE}', origin).fetchall()
    for row in rows:
        node_id = row['node_id']
        agent_id = aliases.get((node_id, row['agent_id']), row['agent_id'])
        if origin == saved and agent_id == row['agent_id']:
            continue
        moved = db.execute(f'''UPDATE OR IGNORE workflow_pins SET scope_type=?,scope_id=?,agent_id=?
                               WHERE {_SCOPE} AND node_id=?''', (*saved[-2:], agent_id, *origin, node_id))
        if not moved.rowcount:
            raise ConfigConflict(_CHANGED)
    for group in groups:
        entries = json.loads(group['snapshot'])
        changed = False
        for node_id, entry in entries.items():
            key = node_id, entry['agent_id']
            if key in aliases:
                entry['agent_id'] = aliases[key]
                changed = True
        if origin == saved and not changed:
            continue
        moved = db.execute(f'''UPDATE OR IGNORE workflow_pin_sets
                               SET scope_type=?,scope_id=?,fingerprint=?,snapshot=?
                               WHERE {_SCOPE} AND id=?''',
                           (*saved[-2:], _fingerprint(entries), canonical(entries), *origin, group['id']))
        if not moved.rowcount:
            raise ConfigConflict(_SET_CHANGED)
    return len(rows)
