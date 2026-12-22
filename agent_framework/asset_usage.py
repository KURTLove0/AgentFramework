"""Trace one readable asset version to its use in the caller's own runs."""
import json
import math
import re

from .contracts import PolicyDenied, digest, identifier
from .conversation_history import compact_citations
from .history_dependencies import history_sources
from .reply_library import _scope
from .reply_quote import _SnapshotLibrary, _verify_citations
from .source_exposure import exposed_sources
from .task_text_search import excerpt
from .workspaces import assert_workspace_active


_KINDS = ('citation', 'context', 'tool', 'history')
_PHASES = ('plan', 'decide', 'compose', 'execute', 'skill_activate', 'skill_resources')
_INVALID = (KeyError, TypeError, ValueError, AttributeError, OverflowError, RecursionError, PolicyDenied)


def _query(app, params):
    fields = {'q', 'kind', 'visibility', 'limit', 'page', 'workspace_id'}
    if (not isinstance(params, dict) or set(params) - fields
            or any(not isinstance(v, list) or len(v) != 1 or not isinstance(v[0], str)
                   for v in params.values())):
        raise ValueError('资料使用位置查询参数无效')
    values = {k: v[0] for k, v in params.items()}
    if values.get('workspace_id', app.workspace['id']) != app.workspace['id']:
        raise ValueError('工作空间不匹配')
    search = values.get('q', '').strip()
    if len(search) > 200:
        raise ValueError('搜索关键词不能超过 200 个字符')
    kind, visibility = values.get('kind', 'all'), values.get('visibility', 'all')
    if kind not in ('all', *_KINDS) or visibility not in ('all', 'active', 'archived'):
        raise ValueError('请选择有效的使用类型和归档范围')
    page, limit = values.get('page', '1'), values.get('limit', '10')
    if not re.fullmatch(r'[1-9][0-9]{0,14}', page):
        raise ValueError('请输入有效页码')
    if not re.fullmatch(r'[1-9][0-9]?', limit) or int(limit) > 50:
        raise ValueError('每页显示 1 到 50 条使用记录')
    return search.lower(), kind, visibility, int(page), int(limit)


def _preview(text, needle, limit):
    if len(text) <= limit:
        return text
    match = excerpt(text, needle) if needle else None
    if match:
        parts = json.loads(match)
        return parts['before'] + parts['match'] + parts['after']
    return text[:limit-1] + '…'


# The literal lookup only narrows the scan. Neither a keyword, an exclusion
# nor a row in the conversation index constitutes proof of use or ownership.
_RUNS = """
    WITH candidates(run_id) AS (
        SELECT run_id FROM context_manifests WHERE tenant=:tenant AND instr(data,:literal)
        UNION SELECT run_id FROM evidence WHERE tenant_id=:tenant AND instr(data,:literal)
        UNION SELECT id FROM runs WHERE tenant_id=:tenant AND instr(state,:literal)
    )
    SELECT r.id,root.id AS task_id,COALESCE(t.number,1) AS number,
           json_extract(r.state,'$.task.tenant_id','$.task.principal','$.task.project_id','$.task.environment',
             '$.task.goal','$.task.conversation_context','$.status','$.created_at','$.updated_at',
             '$.snapshot.agent_profile.name','$.snapshot.agent.identity.name','$.snapshot.context_policy') AS header,
           CASE WHEN instr(json_extract(r.state,'$.report.citations'),:literal) THEN r.state END AS citing_state,
           json_extract(root.state,'$.task.goal') AS initial_goal,
           json_type(root.state,'$.snapshot.compiled_agent')='object'
             AND json_extract(root.state,'$.snapshot.compiled_agent')!='{}' AS conversation,
           n.name,COALESCE(a.archived,0) AS archived
    FROM candidates hit JOIN runs r ON r.tenant_id=:tenant AND r.id=hit.run_id
    LEFT JOIN task_conversation_turns t ON t.tenant=:tenant AND t.run_id=r.id
    JOIN runs root ON root.tenant_id=:tenant AND root.id=COALESCE(t.task_id,r.id)
    LEFT JOIN task_conversations c ON c.tenant=:tenant AND c.id=root.id
    LEFT JOIN task_conversation_turns first ON first.tenant=:tenant AND first.run_id=root.id
    LEFT JOIN task_names n ON n.tenant=:tenant AND n.workspace=:workspace
        AND n.principal=:principal AND n.run_id=root.id
    LEFT JOIN task_archives a ON a.tenant=:tenant AND a.workspace=:workspace
        AND a.principal=:principal AND a.run_id=root.id
    WHERE json_valid(root.state) AND json_valid(r.state)
      AND json_extract(r.state,'$.tenant_id')=:tenant
      AND json_extract(r.state,'$.run_id')=r.id
      AND json_type(r.state,'$.version')='integer' AND json_extract(r.state,'$.version')=r.version
      AND r.version BETWEEN 0 AND 9007199254740991
      AND json_extract(r.state,'$.task.principal')=:principal
      AND json_extract(r.state,'$.task.project_id')=:project
      AND json_extract(root.state,'$.tenant_id')=:tenant
      AND json_extract(root.state,'$.run_id')=root.id
      AND json_extract(root.state,'$.task.tenant_id')=:tenant
      AND json_extract(root.state,'$.task.principal')=:principal
      AND json_extract(root.state,'$.task.project_id')=:project
      AND json_extract(root.state,'$.task.environment')='test'
      AND (json_extract(root.state,'$.task.conversation_context') IS NULL
           OR (json_extract(root.state,'$.task.conversation_context.task_id')=root.id
               AND json_extract(root.state,'$.task.conversation_context.turn')=1))
      AND (c.id IS NULL OR (c.workspace=:workspace AND c.project=:project AND c.principal=:principal))
      AND ((t.run_id IS NULL AND NOT EXISTS (SELECT 1 FROM task_conversation_turns sibling
           WHERE sibling.tenant=:tenant AND sibling.task_id=root.id))
           OR (c.id IS NOT NULL AND first.task_id=root.id AND first.number=1
               AND t.state='RUNNING' AND (t.number=1)=(t.run_id=root.id)))
      AND (:archived IS NULL OR COALESCE(a.archived,0)=:archived)
"""


def _candidate(app, row, needle):
    (tenant, principal, project, environment, goal, context, status, created, updated,
     agent_name, fallback_name, policy) = json.loads(row['header'])
    run_id, task_id, number = identifier(row['id']), identifier(row['task_id']), row['number']
    if (tenant != app.tenant or environment != 'test' or type(number) is not int or not 1 <= number <= 2**53 - 1
            or (number > 1 and not context)
            or (context is not None and (context['task_id'] != task_id or context['turn'] != number))
            or not math.isfinite(created) or (updated is not None and not math.isfinite(updated))):
        return None
    agent = agent_name or fallback_name or ''
    title = row['name'] or row['initial_goal']
    fields = (title, row['initial_goal'], goal, task_id, run_id, agent)
    if not all(isinstance(text, str) for text in (*fields, status)):
        return None
    if needle and not any(needle in text.lower() for text in fields):
        return None
    # Only a report that actually names this version needs the full frozen
    # verifier state. Other rows need scope and conversation metadata alone.
    state = json.loads(row['citing_state']) if row['citing_state'] else {
        'run_id': run_id, 'tenant_id': tenant, 'snapshot': {'context_policy': policy},
        'task': dict(principal=principal, project_id=project, environment=environment, conversation_context=context)}
    app.assert_run_access(state)
    item = dict(task_id=task_id, run_id=run_id, number=number, title=_preview(title, needle, 350),
                goal=_preview(goal, needle, 500), agent_name=agent, status=status, created_at=created,
                updated_at=updated if updated is not None else created, archived=bool(row['archived']),
                conversation=bool(row['conversation']), kinds=[], phases=[], citation_count=0)
    initial = row['initial_goal']
    if needle and initial not in (title, goal) and needle in initial.lower():
        item['initial_goal'] = _preview(initial, needle, 350)
    return state, item


def _manifests(db, states):
    """Verify each compiled context separately, including unfinished runs."""
    tenant = next(iter(states.values()))['tenant_id']
    keys = (tenant, *states)
    slots = ','.join('?' for _ in states)
    records = {key: {} for key in states}
    events = {key: {} for key in states}
    damaged = set()
    for row in db.execute(f"""SELECT run_id,data FROM events WHERE tenant_id=? AND run_id IN ({slots})
                               AND kind='context.compiled'""", keys):
        try:
            event = json.loads(row['data'])
            events[row['run_id']][event['manifest_id']] = event['phase'], event['hash']
        except _INVALID:
            damaged.add(row['run_id'])
    for row in db.execute(f"""SELECT run_id,id,data FROM context_manifests
                               WHERE tenant=? AND run_id IN ({slots}) ORDER BY rowid""", keys):
        identity = row['run_id']
        task = states[identity]['task']
        try:
            record = json.loads(row['data'])
            if (record['id'] != row['id'] or record['run_id'] != identity or record['phase'] not in _PHASES
                    or any(record['scope'][k] != task[k] for k in ('principal', 'project_id', 'environment'))
                    or events[identity].pop(row['id'], None) != (record['phase'], record['hash'])
                    or digest({k: v for k, v in record.items() if k != 'hash'}) != record['hash']
                    or not isinstance(record['selected'], list) or not isinstance(record['evidence'], list)):
                raise ValueError()
            records[identity][row['id']] = record
        except _INVALID:
            damaged.add(identity)
    damaged.update(key for key, pending in events.items() if pending)
    return records, damaged


def _history(record, context):
    if not context:
        if 'conversation_sources' in record or 'conversation_history_hash' in record:
            raise ValueError()
        return []
    if record['conversation_history_hash'] != context['history_hash']:
        raise ValueError()
    if 'conversation_sources' in record:
        return compact_citations(record['conversation_sources'])
    # Early manifests only recorded which prior messages were redacted.
    redacted = record['conversation_redactions']
    if not isinstance(redacted, list) or any(type(n) is not int for n in redacted):
        raise ValueError()
    if not context.get('omitted_messages') and digest(context['messages']) != context['history_hash']:
        raise ValueError()
    return history_sources(context['messages'], redacted)


def _citations(app, db, state, records, asset):
    citations = (state.get('report') or {}).get('citations', [])
    matching = [c for c in citations if c['asset_ref'] == asset['ref']]
    if not matching:
        return 0
    if asset['kind'] != 'KNOWLEDGE' or state['status'] != 'SUCCEEDED':
        raise ValueError()
    # The report verifier checks quotations against the original scoped read
    # or execute manifest. It does not require the source to still be published.
    assets = {asset['ref']: asset}
    library = _SnapshotLibrary(app.control_store)
    for citation in citations:
        ref = citation['asset_ref']
        if ref not in assets:
            assets[ref] = library.get(app.library_access(), ref, db=db)
        if assets[ref]['content_hash'] != citation['content_hash']:
            raise ValueError()
    _verify_citations(app.control_store, db, state, records, assets)
    return len(matching)


def _tool_sources(app, db, manifests):
    # Strip selections here so context retrieval never counts as a tool read.
    evidence = {key: [{'evidence': r['evidence']} for r in records.values()]
                for key, records in manifests.items()}
    store = app.control_store
    if store._optional_table_available(db, 'native_reads'):
        # exposed_sources uses SQLite JSON functions on native rows. Quarantine
        # malformed rows before that shared query so other runs remain visible.
        slots = ','.join('?' for _ in evidence)
        rows = db.execute(f"""SELECT run_id FROM native_reads WHERE tenant_id=? AND run_id IN ({slots})
                              AND NOT json_valid(data)
                              UNION SELECT e.run_id FROM events e WHERE e.tenant_id=? AND e.run_id IN ({slots})
                              AND e.kind='native.read_verified' AND NOT EXISTS (
                                  SELECT 1 FROM native_reads n WHERE n.tenant_id=e.tenant_id
                                  AND n.run_id=e.run_id AND n.data=e.data)""", (app.tenant, *evidence)*2)
        for row in rows:
            evidence.pop(row['run_id'], None)
    return exposed_sources(store, db, app.tenant, app.workspace['project_id'], evidence)


def _source_hit(sources, asset):
    matches = [s for s in sources if s['asset_ref'] == asset['ref']]
    if matches and (asset['kind'] != 'KNOWLEDGE' or any(s['content_hash'] != asset['content_hash'] for s in matches)):
        raise ValueError()
    return bool(matches)


def _batch(app, db, batch, asset):
    states = {state['run_id']: state for state, _ in batch}
    manifests, damaged = _manifests(db, states)
    tools = _tool_sources(app, db, manifests)
    for state, item in batch:
        run_id, kinds = item['run_id'], set()
        records = manifests[run_id]
        for record in records.values():
            related = False
            try:
                selected = [s for s in record['selected'] if s['ref'] == asset['ref']]
                if any(s['content_hash'] != asset['content_hash'] or s['kind'] != asset['kind'] for s in selected):
                    raise ValueError()
                if selected:
                    kinds.add('context')
                    related = True
            except _INVALID:
                damaged.add(run_id)
            try:
                if _source_hit(_history(record, state['task'].get('conversation_context')), asset):
                    kinds.add('history')
                    related = True
            except _INVALID:
                damaged.add(run_id)
            if related and record['phase'] not in item['phases']:
                item['phases'].append(record['phase'])
        try:
            if not tools[run_id]['valid']:
                raise ValueError()
            if _source_hit(tools[run_id]['sources'], asset):
                kinds.add('tool')
        except _INVALID:
            damaged.add(run_id)
        try:
            item['citation_count'] = _citations(app, db, state, records, asset)
            if item['citation_count']:
                kinds.add('citation')
        except _INVALID:
            damaged.add(run_id)
        item['kinds'] = [k for k in _KINDS if k in kinds]
        yield item, run_id in damaged


def usage(app, ref, query):
    needle, kind, visibility, page, limit = _query(app, query)
    if not isinstance(ref, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,99}@[1-9][0-9]{0,14}', ref):
        raise ValueError('资料版本编号无效')
    scope = {**_scope(app), 'literal': json.dumps(ref),
             'archived': None if visibility == 'all' else int(visibility == 'archived')}
    counts = dict.fromkeys(('all', *_KINDS), 0)
    items, unverified = [], 0
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, scope['workspace'])
        asset = _SnapshotLibrary(app.control_store).get(app.library_access(), ref, db=db)
        rows = db.execute(_RUNS, scope)
        while chunk := rows.fetchmany(32):
            batch = []
            for row in chunk:
                try:
                    candidate = _candidate(app, row, needle)
                except _INVALID:
                    continue
                if candidate:
                    batch.append(candidate)
            if not batch:
                continue
            for item, damaged in _batch(app, db, batch, asset):
                unverified += int(damaged)
                if not item['kinds']:
                    continue
                counts['all'] += 1
                for key in item['kinds']:
                    counts[key] += 1
                if kind == 'all' or kind in item['kinds']:
                    items.append(item)
    items.sort(key=lambda i: (i['created_at'], i['run_id']), reverse=True)
    total = len(items)
    pages = max(1, (total + limit - 1) // limit)
    page = min(page, pages)
    return dict(asset={k: asset[k] for k in ('ref', 'id', 'title', 'kind', 'version', 'status', 'visibility')},
                items=items[(page-1)*limit:page*limit], total=total, page=page, limit=limit, pages=pages,
                counts=counts, task_count=len({i['task_id'] for i in items}), unverified_count=unverified)
