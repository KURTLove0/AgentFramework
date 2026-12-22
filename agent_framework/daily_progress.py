"""Project live task headers from the references frozen in daily plans."""
from .contracts import PolicyDenied, identifier
from .run_catalog import accessible_roots
from .runtime_config import ConfigConflict
from .task_conversations import TaskConversations
from .workspace_scheduler import _matches


def progress(service, db, plan):
    (header,), tasks = project_plans(service, db, (plan,))
    return dict(header, tasks=tasks)


def project_plans(service, db, plans, *, report=False):
    """Verify the entire reference set before exposing even one task ID."""
    try:
        # Process one plan body at a time. A large pending list can repeat
        # across all 31 dates, but each goal and run only needs one lookup.
        goals, linked = {}, []
        headers = [_header(service, plan, goals, linked, report) for plan in plans]
        return headers, _tasks(service, db, goals, linked, report)
    except (ConfigConflict, KeyError, PolicyDenied, TypeError, ValueError):
        # Do not distinguish an absent run from one owned by someone else.
        raise KeyError('daily plan unavailable') from None


def _reference(goals, identity, goal):
    if not isinstance(goal, str) or goals.setdefault(identity, goal) != goal:
        raise KeyError('target mismatch')


def _report_fields(item, dispatch, prior_ids):
    if item['status'] not in ('READY', 'DISPATCHED', 'SKIPPED', 'BLOCKED') or item['id'] in prior_ids:
        raise KeyError('invalid plan decision')
    # A confirmed same-plan duplicate can have a source item but no task
    # ID while dispatch is in flight or interrupted.
    if item['status'] == 'SKIPPED' and not item.get('existing_run_id'):
        if dispatch not in ('PENDING', 'FAILED') or item.get('reuse_item_id') not in prior_ids:
            raise KeyError('missing reuse reference')
    # Use the frozen labels even if the Agent was renamed, revised or archived.
    # When the agent was already unavailable, the scheduler stored its ID
    # as a fallback label. Keep that ID out of the shareable report.
    name = item.get('agent_name') or ''
    fields = dict(goal=item['task']['goal'], agent_name='' if name == item['task']['agent_id'] else name,
                  reason=item.get('reason') or '')
    if not all(isinstance(value, str) for value in fields.values()):
        raise KeyError('invalid plan fields')
    return fields


def _header(service, plan, goals, linked, report):
    items, prior_ids = [], set()
    if not isinstance(plan, dict) or not isinstance(plan.get('dispatch') or {}, dict):
        raise KeyError('invalid plan')
    dispatch = (plan.get('dispatch') or {}).get('state')
    if report and dispatch not in (None, 'PENDING', 'FAILED', 'COMPLETE'):
        raise KeyError('unknown dispatch state')
    for item in plan['items']:
        if not isinstance(item, dict):
            raise KeyError('invalid plan item')
        sent, reused = item.get('run_id'), item.get('existing_run_id')
        if sent is not None:
            if sent != service._run_id(plan, item) or item['status'] != 'DISPATCHED':
                raise KeyError('dispatch mismatch')
        elif item['status'] == 'DISPATCHED':
            raise KeyError('missing execution')
        if reused is not None:
            if item['status'] != 'SKIPPED':
                raise KeyError('reuse mismatch')
            identifier(reused)
        if sent or reused:
            _reference(goals, sent or reused, item['task']['goal'])
            linked.append(item)
        row = {'id': identifier(item['id']), 'status': item['status'], 'run_id': sent, 'existing_run_id': reused}
        if report:
            row.update(_report_fields(item, dispatch, prior_ids))
            prior_ids.add(item['id'])
        items.append(row)
    pending_ids = []
    for pending in plan.get('pending_runs', []):
        identity = identifier(pending['run_id'])
        _reference(goals, identity, pending['goal'])
        pending_ids.append(identity)
    result = dict(id=plan['id'], day=plan['day'])
    if not report:
        result.update(schedule_revision=plan['schedule_revision'], created_at=plan['created_at'])
    result.update(dispatch_state=dispatch, items=items, pending_ids=pending_ids)
    return result


def _tasks(service, db, goals, linked, report):
    if not goals:
        return []
    app = service.app
    roots = accessible_roots(app, service.store, compact=True, db=db, identities=goals)
    # The run catalog allows historical records without a context policy.
    # Daily plans are private even for those records.
    by_id = {r['run_id']: r for r in roots if r['task']['principal'] == app.principal}
    for identity, goal in goals.items():
        if by_id[identity]['task']['goal'] != goal:
            raise KeyError('target mismatch')
    for item in linked:
        if item.get('run_id'):
            service._check_run(item, by_id[item['run_id']])
        if item.get('existing_run_id') and not _matches(item['task'], by_id[item['existing_run_id']]):
            raise KeyError('reuse target mismatch')

    ordered = [by_id[identity] for identity in goals]
    conversations = TaskConversations(app, service.store)
    tasks = []
    for state in conversations.summary_states(ordered, db=db, verify_members=True):
        identity = state['run_id']
        task = {
            'run_id': identity, 'root_status': by_id[identity]['status'], 'status': state['status'],
            'active_run_id': state.get('_conversation_active_run', identity),
            'turn': state.get('_conversation_active_turn', 1),
            'queued_count': state['queued_count'], 'queue_paused': state['queue_paused'],
            'archived': state['archive']['archived'], 'name': state['task_name']['name'],
            'updated_at': state['updated_at'],
        }
        if report:
            task['goal'] = goals[identity]
        tasks.append(task)
    return tasks
