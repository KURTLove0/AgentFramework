"""Minimal, read-only comparison data for one exact source execution."""
import json

from .contracts import identifier
from .llm import CONFIG_TYPES
from .reply_inbox import _selected
from .reply_library import _scope


# An ordinary task can itself have a source_run_id. Only a registered turn
# with a matching execution context can redirect a title lookup to its root.
_OWNED = '''
    AND json_valid({run}.state)
    AND json_type({run}.state,'$.run_id')='text'
    AND json_extract({run}.state,'$.run_id')={run}.id
    AND json_extract({run}.state,'$.tenant_id')=:tenant
    AND json_extract({run}.state,'$.task.tenant_id')=:tenant
    AND json_extract({run}.state,'$.task.project_id')=:project
    AND json_extract({run}.state,'$.task.principal')=:principal
    AND json_extract({run}.state,'$.task.environment')='test'
'''

# Restrict the projection at the database boundary. A multi-path json_extract
# preserves nested types for validation without fetching messages, tools, skill
# bodies, runtime options, domain instructions or the rest of either snapshot.
_SOURCE = '''
    SELECT root.id AS task_id, COALESCE(t.number,json_extract(root.state,'$.task.conversation_context.turn')) AS number,
        COALESCE(NULLIF(n.name,''),json_extract(root.state,'$.task.goal')) AS title,
        json_extract(r.state,'$.task.agent_ref','$.snapshot.agent_profile.id',
            '$.snapshot.agent_profile.name','$.snapshot.agent_profile.revision',
            '$.snapshot.agent_profile.prompt','$.snapshot.agent_profile.runtime','$.snapshot.agent_profile.model',
            '$.snapshot.agent_profile.definition.domain_pack_ref','$.snapshot.agent_profile.processing_domain.id',
            '$.snapshot.agent_profile.processing_domain.name','$.snapshot.agent_profile.processing_domain.revision') AS fields
    FROM runs r
    LEFT JOIN task_conversation_turns t ON t.tenant=r.tenant_id AND t.run_id=r.id
    JOIN runs root ON root.tenant_id=r.tenant_id AND root.id=COALESCE(t.task_id,r.id)
    LEFT JOIN task_conversations c ON c.tenant=root.tenant_id AND c.id=root.id
    LEFT JOIN task_conversation_turns first ON first.tenant=root.tenant_id AND first.run_id=root.id
    LEFT JOIN task_names n ON n.tenant=root.tenant_id AND n.workspace=:workspace
        AND n.principal=:principal AND n.run_id=root.id
    WHERE r.tenant_id=:tenant AND r.id=:run_id
''' + _OWNED.format(run='r') + _OWNED.format(run='root') + '''
      AND json_type(root.state,'$.task.goal')='text'
      AND (json_extract(root.state,'$.task.conversation_context') IS NULL
           OR (json_type(root.state,'$.task.conversation_context.turn')='integer'
               AND json_extract(root.state,'$.task.conversation_context.turn')=1
               AND json_type(root.state,'$.task.conversation_context.task_id')='text'
               AND json_extract(root.state,'$.task.conversation_context.task_id')=root.id))
      AND (c.id IS NULL OR (c.workspace=:workspace AND c.project=:project AND c.principal=:principal))
      AND ((t.run_id IS NULL AND NOT EXISTS (
               SELECT 1 FROM task_conversation_turns sibling
               WHERE sibling.tenant=root.tenant_id AND sibling.task_id=root.id))
           OR (c.id IS NOT NULL AND first.task_id=root.id AND first.number=1 AND first.state='RUNNING'
               AND t.state='RUNNING' AND typeof(t.number)='integer' AND t.number BETWEEN 1 AND 9007199254740991
               AND (t.number=1)=(r.id=root.id)))
      AND (r.id=root.id OR (
           json_type(r.state,'$.task.source_run_id')='text'
           AND json_extract(r.state,'$.task.source_run_id')=root.id
           AND json_type(r.state,'$.task.conversation_context.turn')='integer'
           AND json_extract(r.state,'$.task.conversation_context.turn')=t.number
           AND json_type(r.state,'$.task.conversation_context.task_id')='text'
           AND json_extract(r.state,'$.task.conversation_context.task_id')=root.id))
'''


def _reference(identity, name, revision):
    if (not isinstance(name, str) or not name.strip() or len(name) > 80
            or type(revision) is not int or not 1 <= revision <= 2**53 - 1):
        raise ValueError
    return {'id': identifier(identity), 'name': name, 'revision': revision}


def _project(identity, revision, name, prompt, runtime, model, pack, domain_id, domain_name, domain_rev):
    agent = _reference(identity, name, revision)
    if (not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 8000
            or runtime not in ('mock', *CONFIG_TYPES) or not isinstance(model, str) or len(model) > 120
            or (pack is not None and (not isinstance(pack, str) or len(pack) > 120))):
        return None
    domain = None
    if (domain_id, domain_name, domain_rev) != (None, None, None):
        domain = _reference(domain_id, domain_name, domain_rev)
    return dict(agent, prompt=prompt, runtime=runtime, model=model,
                processing_domain=domain, domain_pack_ref=pack or '')


def _agent(fields):
    try:
        ref, identity, name, revision, *rest = json.loads(fields)
        if ref != f'{identity}@{revision}':
            return None
        return _project(identity, revision, name, *rest)
    except (ValueError, TypeError, RecursionError):
        # Old and incomplete profiles still have a usable task title.
        return None


def _current(db, scope, frozen):
    # A legacy store may not have a workspace-scoped directory. Do not
    # initialize a registry or guess which workspace owns such a profile.
    required = {'tenant', 'workspace_id', 'id', 'revision', 'archived', 'data'}
    if not required <= {column[1] for column in db.execute('PRAGMA table_info(agent_profiles)')}:
        return None
    row = db.execute('''SELECT revision, archived,
            json_type(data,'$.processing_domain') AS domain_type,
            json_type(data,'$.definition') AS definition_type,
            json_extract(data,'$.name','$.prompt','$.runtime','$.model','$.definition.domain_pack_ref',
                '$.processing_domain.id','$.processing_domain.name','$.processing_domain.revision') AS fields
        FROM agent_profiles WHERE tenant=:tenant AND workspace_id=:workspace AND id=:id
            AND typeof(revision)='integer' AND revision>=:revision
            AND archived IN (0,1) AND typeof(data)='text' AND json_valid(data)''',
        dict(scope, id=frozen['id'], revision=frozen['revision'])).fetchone()
    if not row or row['definition_type'] not in (None, 'null', 'object'):
        return None
    try:
        fields = json.loads(row['fields'])
        # Escaped lone surrogates can pass json_valid but cannot be returned
        # as UTF-8. Reject a damaged directory entry, not the execution read.
        if any(b'\x00' in value.encode('utf-8') for value in fields if isinstance(value, str)):
            return None
        current = _project(frozen['id'], row['revision'], *fields)
    except (ValueError, TypeError, RecursionError):
        return None
    if not current or (current['revision'] == frozen['revision'] and current != frozen):
        return None
    if current['processing_domain'] is None and row['domain_type'] not in (None, 'null'):
        return None
    return dict(current, archived=bool(row['archived']))


def source(app, run_id, *, workspace_id=None, compare=False):
    try:
        identifier(run_id)
        if workspace_id:
            identifier(workspace_id)
    except ValueError:
        raise ValueError('来源任务或工作空间编号无效') from None
    with app.control_store.read_snapshot() as db:
        scope = _scope(_selected(app, db, workspace_id))
        row = db.execute(_SOURCE, dict(scope, run_id=run_id)).fetchone()
        if not row:
            raise KeyError('source unavailable')
        result = {'run_id': run_id, 'task_id': row['task_id'], 'number': row['number'],
                  'title': row['title'], 'agent': _agent(row['fields'])}
        if compare:
            result['current'] = _current(db, scope, result['agent']) if result['agent'] else None
        return result
