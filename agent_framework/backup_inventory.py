"""Read-only counts of personal records in a verified runtime snapshot."""
import sqlite3


# Count stored records across all principals, including archived tasks and
# soft-deleted workspaces. Never open a task, resolve a reference, or depend
# on the current time to decide whether a record belongs in the inventory.
# Each source contributes one grouped query, even when it has two counters.
_SOURCES = (
    ('reply_marks', {'reply_marks': 'sum(d.marked)'}, 'd.marked IN (0,1)'),
    ('reply_inbox', {'reply_inbox': 'count(*)', 'unread_replies': 'sum(d.read=0)'},
     'd.read IN (0,1)'),
    ('reply_lists', {'reply_lists': 'count(d.title)'}, '(d.title IS NULL)=(d.items IS NULL)'),
    ('reply_list_history', {'reply_list_history': 'count(*)'}, '1'),
    ('prompt_templates', {'prompt_templates': 'count(d.title)'}, '(d.title IS NULL)=(d.body IS NULL)'),
    ('task_favorites', {'task_favorites': 'sum(d.favorited)'}, 'd.favorited IN (0,1)'),
    ('task_reminders', {'scheduled_reminders': "sum(d.status='scheduled')",
                        'completed_reminders': "sum(d.status='completed')"},
     "d.status IN ('none','scheduled','completed')"),
    ('task_shelf', {'shelved_tasks': 'count(*)'}, 'd.draft IS NOT NULL'),
    ('task_drafts', {'saved_task_drafts': "sum(json_type(d.data)='object')"},
     "json_type(d.data) IN ('object','null')"),
)

# A previous release can delete a list without cleaning up its history.
# Match the cleanup at startup, without repairing the backup in place.
_LIVE_HISTORY = '''WHERE EXISTS (
    SELECT 1 FROM reply_lists AS l WHERE l.tenant=d.tenant AND l.workspace=d.workspace
        AND l.principal=d.principal AND l.id=d.id AND l.title IS NOT NULL
        AND l.revision>d.revision)'''


def inventory(db, workspace_items):
    """Aggregate the entire snapshot, exposing only the requested workspace page."""
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    totals = {key: 0 for _, metrics, _ in _SOURCES for key in metrics}
    unassigned = totals.copy()
    page = [{'tenant': item['tenant'], 'id': item['id'], 'counts': totals.copy()}
            for item in workspace_items]
    visible = {(w['tenant'], w['id']): w['counts'] for w in page}
    unavailable = []

    # Legacy snapshots may contain personal data without a workspace registry.
    # Use an empty mapping in that case. Never treat an off-page match as missing.
    registry = ('workspaces' if 'workspaces' in tables else
                '(SELECT NULL AS tenant,NULL AS id,NULL AS project WHERE 0)')
    for table, metrics, valid in _SOURCES:
        history = table == 'reply_list_history'
        if table not in tables or (history and 'reply_lists' not in tables):
            unavailable.extend(metrics)
            continue
        source, column = ('project', 'project') if table == 'reply_inbox' else ('workspace', 'id')
        # Group on each table's indexed scope before looking up workspaces.
        # This avoids sorting personal records into a temporary table.
        expressions = ','.join(f'{value} AS {key}' for key, value in metrics.items())
        fields = ','.join(f'g.{key}' for key in metrics)
        rows = db.execute(f'''SELECT w.tenant,w.id,g.valid,{fields} FROM (
            SELECT d.tenant,d.{source} AS scope,min(coalesce({valid},0)) AS valid,{expressions}
            FROM {table} AS d {_LIVE_HISTORY if history else ''}
            GROUP BY d.tenant,d.{source}) AS g
            LEFT JOIN {registry} AS w ON w.tenant=g.tenant AND w.{column}=g.scope''')
        for tenant, identity, compatible, *values in rows:
            # Missing tables are a supported older format. Unexpected states
            # in a present table must not appear to be a real count of zero.
            if not compatible or any(type(n) is not int or n < 0 for n in values):
                raise sqlite3.DatabaseError('备份中的个人数据状态不兼容')
            target = unassigned if identity is None else visible.get((tenant, identity))
            for key, count in zip(metrics, values):
                totals[key] += count
                if target is not None:
                    target[key] += count
    return {'version': 1, 'totals': totals, 'unassigned': unassigned,
            'workspaces': page, 'unavailable': unavailable}
