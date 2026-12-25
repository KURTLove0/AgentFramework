"""Read-only projections of formal workflow runs for the canvas."""
from graphlib import TopologicalSorter
import json

from .contracts import PolicyDenied, digest, identifier
from .workflow_data import merge
from .workspaces import assert_workspace_active
from .workflow_rules import active_parents, expand_value
from .workflows import FLOW_TERMINAL, resolved_retrieval, route_node


def _summary(state, last_event):
    started = state['created_at']
    finished = state.get('finished_at') or (last_event if state['status'] in FLOW_TERMINAL else None)
    elapsed = max(0, round((finished - started) * 1000)) if finished is not None else None
    nodes = state['nodes']
    return dict(source='formal', request_id=state['id'], workflow_id=state['workflow_id'],
                workflow_revision=state['snapshot']['revision'], name=state['name'],
                status=state['status'], started_at=started, finished_at=finished, duration_ms=elapsed,
                total=len(nodes), succeeded=sum(n['status'] == 'SUCCEEDED' for n in nodes.values()),
                skipped=sum(n['status'] == 'SKIPPED' for n in nodes.values()), reused=0,
                failed_node_id=state.get('failed_node_id'))


def list_formal(app, workflow_id=None, limit=30, cursor=None):
    """Anchor history at a scoped run. Keep profiles and artifacts out of the list."""
    if isinstance(limit, str) and limit.isdecimal():
        limit = int(limit)
    if type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError('执行记录分页大小须为 1–100。')
    args = [app.tenant, app.workspace['id'], app.principal]
    conditions = ['r.tenant=?', 'r.workspace=?', 'r.principal=?']
    if workflow_id is not None:
        conditions.append("json_extract(r.data,'$.workflow_id')=?")
        args.append(identifier(workflow_id))

    def token(key):
        return key + '.' + digest(['formal', *args, limit, key])

    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        where = ' AND '.join(conditions)
        bounds = []
        if cursor is not None:
            key = cursor.rsplit('.', 1)[0] if isinstance(cursor, str) else ''
            if cursor != token(key):
                raise ValueError('执行记录分页已失效，请返回第一页。')
            anchor = db.execute('SELECT r.rowid FROM workflow_runs r WHERE '+where+' AND r.id=?',
                                (*args, identifier(key))).fetchone()
            if not anchor:
                raise ValueError('执行记录已变化，请重新读取。')
            where += ' AND r.rowid<?'
            bounds.append(anchor[0])
        # Project just headers and node statuses; hydrating a page of frozen
        # compiled agents, tools and all intermediate artifacts is expensive.
        rows = db.execute("""SELECT r.id,
            json_extract(r.data,'$.name','$.workflow_id','$.snapshot.revision','$.created_at',
                         '$.finished_at','$.status','$.failed_node_id') AS header,
            (SELECT json_group_array(json_extract(n.value,'$.status'))
             FROM json_each(r.data,'$.nodes') n) AS statuses,
            (SELECT json_extract(e.data,'$.time') FROM workflow_events e
             WHERE e.tenant=r.tenant AND e.run_id=r.id ORDER BY e.seq DESC LIMIT 1) AS last_event
            FROM workflow_runs r WHERE """+where+' ORDER BY r.rowid DESC LIMIT ?',
                          (*args, *bounds, limit + 1))
        executions = []
        for run_id, header, statuses, last_event in rows:
            if len(executions) == limit:
                return dict(executions=executions, next_cursor=token(executions[-1]['request_id']))
            name, workflow, revision, created, finished, status, failed = json.loads(header)
            state = dict(id=run_id, name=name, workflow_id=workflow, snapshot=dict(revision=revision),
                         created_at=created, finished_at=finished, status=status, failed_node_id=failed,
                         nodes={i: dict(status=s) for i, s in enumerate(json.loads(statuses))})
            executions.append(_summary(state, last_event))
    return dict(executions=executions, next_cursor=None)


def _agent_output(flows, state, key, item, inputs):
    """Load the accepted turn, not a newer reply or a stored downstream copy."""
    if item['run_id'] != 'run-' + digest([state['id'], key])[:16]:
        raise PolicyDenied('任务绑定已变化')
    child = flows.accepted_child(item)
    # A follow-up has the conversation protocol. Its original task owns
    # the frozen workflow compiler hash, and accepted_child verifies the link.
    root = child if child['run_id'] == item['run_id'] else flows.store.load(flows.app.tenant, item['run_id'])
    task = root['task']
    if (task['principal'] != state['principal'] or task['project_id'] != state['project_id']
            or child['task']['principal'] != state['principal']
            or digest(task.get('workflow_inputs', [])) != digest(inputs)
            or root['snapshot']['compiled_agent']['hash'] != state['snapshot']['compiled'][key]['hash']
            or not flows._verified(child)):
        raise PolicyDenied('执行结果未通过复核')
    return child


def replay_formal(app, identity, *, source_pins=None):
    """Optionally collect verified direct dependencies, keeping them out of the public view."""
    flows = app.workflows()
    with flows.store.read_snapshot() as db:
        assert_workspace_active(db, *flows.scope)
        state = flows.run(identity, db=db)
    if (state['id'] != identity or state['workspace_id'] != app.workspace['id']
            or state['principal'] != app.principal or state['project_id'] != app.workspace['project_id']):
        raise PolicyDenied('执行记录不在当前空间')
    definition = state['snapshot']['definition']
    graph = {node['id']: node for node in definition['nodes']}
    states = state['nodes']
    if graph.keys() != states.keys():
        raise ValueError('执行记录和节点定义不一致。')
    events = [event for event in flows.events(identity) if event['seq'] <= state['revision']]
    summary = _summary(state, events[-1]['time'] if events else None)
    # One Agent may have dozens of checkpoints. Its first intent marks when
    # that node was reached. Definition order can differ from execution order.
    visited = dict.fromkeys(event['data']['node_id'] for event in events
                            if event['data'].get('node_id') in graph)
    incoming = {key: active_parents(node, states) for key, node in graph.items()}
    flows.visible_run(state, source_pins=source_pins)
    rows, outputs, hidden = {}, {}, set()
    for key in TopologicalSorter({k: n['depends_on'] for k, n in graph.items()}).static_order():
        node, item = graph[key], states[key]
        status = item['status']
        if status == 'PENDING':
            if key == summary['failed_node_id']:
                status = 'FAILED'
            elif state['status'] in FLOW_TERMINAL:
                status = 'CANCELLED' if state['status'] == 'CANCELLED' else 'BLOCKED'
            elif key in visited:
                status = 'RUNNING'
        parents = incoming[key] if key in visited and status != 'SKIPPED' else []
        row = rows[key] = dict(status=status, duration_ms=item.get('duration_ms'), reused=False,
                               input_ids=parents, inputs=[], output=None)
        if item.get('output_unavailable') or hidden.intersection(incoming[key]):
            hidden.add(key)
            continue
        if key not in visited:
            continue
        try:
            inputs = [dict(node_id=p, **outputs[p]) for p in parents]
            row['inputs'] = [dict(node_id=p, artifact=outputs[p]['artifact']) for p in parents]
            if item.get('routing'):
                row['routing'] = item['routing']
            if node.get('retrieval'):
                row['resolved_query'] = item.get('resolved_query', node['retrieval']['query'])
            if 'goal' in node:
                row['resolved_goal'] = item.get('resolved_goal', node['goal'])
            if status != 'SUCCEEDED':
                continue
            # Verify what was actually consumed even if a cached artifact has
            # been modified since the run. A replay must not silently re-search.
            active, decision = route_node(node, parents, graph, states, outputs,
                                          routing_version=state['snapshot'].get('workflow_routing_version', 1))
            if not active or (decision and decision != item.get('routing')) or inputs != item['inputs']:
                raise ValueError('节点输入不一致')
            config = resolved_retrieval(node, graph, states, outputs)
            if config and config['query'] != row['resolved_query']:
                raise ValueError('检索词不一致')
            pins = source_pins.setdefault(key, set()) if source_pins is not None else None
            if node.get('type') == 'if':
                outputs[key] = outputs[parents[0]]
                row['output'] = {**outputs[key]['artifact'], 'matched': decision['matched']}
                continue
            run_id = identity
            if 'agent_id' in node:
                if row['resolved_goal'] != expand_value(node['goal'], node, graph, states, outputs):
                    raise ValueError('执行目标不一致')
                child = _agent_output(flows, state, key, item, inputs)
                row['resolved_goal'] = child['task']['goal']
                run_id, result = child['run_id'], child['report']
            else:
                result = item['output']
                if node['type'] == 'merge' and result != merge(parents, outputs):
                    raise ValueError('汇合结果不一致')
                if digest(result) != item['output_hash']:
                    raise ValueError('节点输出不一致')
                if node['type'] == 'retrieval' and pins is not None:
                    pins.update((s['asset_ref'], s['content_hash']) for s in result['citations'])
            row['output'] = result
            outputs[key] = dict(run_id=run_id, artifact=result, content_hash=digest(result))
        except (KeyError, ValueError, TypeError, PolicyDenied):
            hidden.add(key)
    for key in hidden:
        row = rows[key]
        for field in ('resolved_goal', 'resolved_query', 'routing'):
            row.pop(field, None)
        row.update(inputs=[], output=None, output_unavailable=True)
    error = '部分节点数据已过期或来源不可用。' if hidden else state.get('last_error')
    if summary['failed_node_id'] and error and not hidden:
        rows[summary['failed_node_id']]['error'] = error
    return dict(summary, mode='workflow', definition={'agent_drafts': [], **definition},
                positions={}, nodes=rows, order=list(visited), output_unavailable=bool(hidden), error=error)
