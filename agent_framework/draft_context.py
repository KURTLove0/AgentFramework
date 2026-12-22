"""Resolve private conversation labels without reading or storing browser drafts."""
import json

from .contracts import identifier
from .workspaces import assert_workspace_active


# Look up the requested IDs first, including older tasks with a virtual first
# turn. Abandoning an unconfirmed message can register just the thread header.
# A child ID must never resolve to the title of a different, unrequested root.
_LABELS = '''
    SELECT r.id AS task_id,
           COALESCE(NULLIF(n.name,''),json_extract(r.state,'$.task.goal')) AS title,
           COALESCE(a.archived,0) AS archived
    FROM json_each(:ids) requested
    CROSS JOIN runs r ON r.tenant_id=:tenant AND r.id=requested.value
    LEFT JOIN task_conversations c ON c.tenant=r.tenant_id AND c.id=r.id
    LEFT JOIN task_conversation_turns t ON t.tenant=r.tenant_id AND t.run_id=r.id
    LEFT JOIN task_names n ON n.tenant=r.tenant_id AND n.run_id=r.id
        AND n.workspace=:workspace AND n.principal=:principal
    LEFT JOIN task_archives a ON a.tenant=r.tenant_id AND a.run_id=r.id
        AND a.workspace=:workspace AND a.principal=:principal
    WHERE json_valid(r.state)
      AND json_extract(r.state,'$.run_id')=r.id
      AND json_extract(r.state,'$.tenant_id')=:tenant
      AND json_extract(r.state,'$.task.tenant_id')=:tenant
      AND json_extract(r.state,'$.task.project_id')=:project
      AND json_extract(r.state,'$.task.principal')=:principal
      AND json_type(r.state,'$.task.goal')='text'
      AND json_type(r.state,'$.snapshot.compiled_agent.hash')='text'
      AND (json_extract(r.state,'$.task.conversation_context') IS NULL
           OR (json_extract(r.state,'$.task.conversation_context.turn')=1
               AND json_extract(r.state,'$.task.conversation_context.task_id')=r.id))
      AND (c.id IS NULL OR (c.workspace=:workspace AND c.project=:project AND c.principal=:principal))
      AND ((c.id IS NOT NULL AND t.task_id=r.id AND t.number=1)
           OR (t.run_id IS NULL AND NOT EXISTS (
               SELECT 1 FROM task_conversation_turns sibling
               WHERE sibling.tenant=r.tenant_id AND sibling.task_id=r.id)))
    ORDER BY requested.key
'''


def lookup(app, data):
    if (not isinstance(data, dict) or set(data) != {'task_ids'}
            or not isinstance(data['task_ids'], list) or not 1 <= len(data['task_ids']) <= 100):
        raise ValueError('请仅提供 1 到 100 个任务编号')
    try:
        identities = [identifier(value) for value in data['task_ids']]
    except ValueError:
        raise ValueError('任务编号无效') from None
    if len(set(identities)) != len(identities):
        raise ValueError('任务编号不能重复')
    params = {'tenant': app.tenant, 'workspace': app.workspace['id'],
              'project': app.workspace['project_id'], 'principal': app.principal,
              'ids': json.dumps(identities)}
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        return {'tasks': [{'task_id': row['task_id'], 'title': row['title'],
                           'archived': bool(row['archived'])}
                          for row in db.execute(_LABELS, params)]}
