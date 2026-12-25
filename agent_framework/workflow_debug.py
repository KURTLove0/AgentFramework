"""Canvas executions. Only the server can supply an upstream result."""
from contextlib import ExitStack, closing
from copy import deepcopy
from dataclasses import dataclass
from graphlib import TopologicalSorter
import logging
import sqlite3
from tempfile import TemporaryDirectory
import threading
import time
from uuid import uuid4

from . import workflow_execution_history as history_store, workflow_pins
from .agents import agent_ref
from .contracts import PolicyDenied, TaskContract, canonical, digest, identifier
from .definitions import DOMAIN_REF
from .knowledge import Library
from .memory import recall_episodes
from .runtime import Runtime
from .runtime_config import ConfigConflict
from .source_exposure import exposed_sources
from .workflow_agents import check_sources, prepare_drafts
from .workflow_assertions import evaluate as evaluate_assertions
from .workflow_data import merge, retrieve, retrieval_sources
from .workflow_pins import sources_current as _current
from .workflow_rules import ROUTING_VERSION, VARIABLE, active_parents, ancestors, expand_value
from .workflow_run_replay import replay_formal
from .workflows import require_workflow_consent, resolved_retrieval, route_node
from .workspaces import assert_workspace_active


_SOURCE_ERROR = '引用的资料已撤回、过期或不可用，请重新运行。'


def _slice(nodes, drafts, target):
    """Slice before validation. Other branches can be incomplete while editing."""
    by_id = {}
    for n in nodes:
        if isinstance(n, dict) and isinstance(n.get('id'), str):
            by_id[n['id']] = n if n['id'] not in by_id else None
    required, stack = {}, [target]
    while stack:
        key = identifier(stack.pop())
        if key in required:
            continue
        node = by_id.get(key)
        if not node or not isinstance(node.get('depends_on'), list):
            raise ValueError('调试节点或上游缺失、重复，或依赖无效：' + key)
        required[key] = node
        stack.extend(node['depends_on'])
    used = {identifier(n['agent_id']) for n in required.values() if 'agent_id' in n}
    drafts = [d for d in drafts if isinstance(d, dict) and isinstance(d.get('id'), str) and d['id'] in used]
    return list(required.values()), drafts


def _prepare(app, data, start, retry):
    nodes, drafts = data['nodes'], data.get('agent_drafts', [])
    if not isinstance(nodes, list) or not isinstance(drafts, list):
        raise ValueError('节点和智能体草案必须为列表')
    if 'target_id' in data:
        nodes, drafts = _slice(nodes, drafts, data['target_id'])
    flows = app.workflows()
    definition = flows.validate_structure({'name': '画布运行', 'description': '', 'nodes': nodes})
    by_id = {n['id']: n for n in definition['nodes']}
    order = TopologicalSorter({k: n['depends_on'] for k, n in by_id.items()}).static_order()
    graph = {k: by_id[k] for k in order}
    if retry:
        failed = retry.state['failed_node_id']
        if failed not in graph:
            raise ConfigConflict('原失败节点已移除，请重新运行工作流。')
        if start and start not in graph:
            raise ConfigConflict('原执行起点已移除，请重新选择节点执行。')
        # A change to the topology can leave the failed node in the graph
        # but outside the old partial run. Ignore pins here: a fixture is a
        # valid repair, but retrying a different path is not.
        if start and failed not in _required(graph, start, {}):
            raise ConfigConflict('连线已改变，原执行路径不再包含失败节点。请选中该节点并点击「从此节点重新执行」。')
    if 'test_set' in data:
        fixed, test_set, assertions, assertion_sources = workflow_pins.resolve_set(app, data, graph)
    else:
        fixed = workflow_pins.resolve(app, data, graph)
    required = _required(graph, start, fixed)
    # Preserve the complete graph in history. A stale unrelated Agent or a
    # versioned fixture must not require a model launch, compilation or consent.
    live = required - fixed.keys()
    active_agents = {graph[key]['agent_id'] for key in live if 'agent_id' in graph[key]}
    drafts, pending, sources, config = prepare_drafts(app, drafts, active_agents=active_agents)
    profiles = flows.validate_bindings(definition, drafts, pending, active_nodes=live)
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        if 'history_id' in data:
            linked = history_store.linked_workflow(db, app, identifier(data['history_id']))
            if linked and linked != data.get('workflow_id'):
                raise ConfigConflict('草稿已保存，请核对保存结果或重新打开已保存的工作流，再继续调试。')
        check_sources(db, app, sources, config)
        for key, profile in profiles.items():
            if key in pending:
                # TaskContract requires real Agent ID syntax. Never register the draft.
                profile['id'] = 'agent-' + digest(profile)[:16]
            else:
                app.agents.assert_submission_current(db, profile)
    meta = history_store.metadata(app, data, definition) if 'target_id' not in data else None
    if 'test_set' in data:
        meta.update(test_set=test_set, assertions=assertions, assertion_sources=assertion_sources)
    if meta is None and 'workflow_id' in data:
        flows.get(identifier(data['workflow_id']))
    return graph, profiles, meta, fixed, required


def _required(graph, start, fixed):
    """Work backwards from affected terminals. A pinned output supplies its own input."""
    if not fixed and start is None:
        return set(graph)
    selected = set(graph)
    if start is not None:
        if start not in graph:
            raise ValueError('重新执行的起点不在当前工作流中')
        selected = {start}
        for key, node in graph.items():
            if selected.intersection(node['depends_on']):
                selected.add(key)
    for node in graph.values():
        selected.difference_update(node['depends_on'])
    if start is not None:
        selected.add(start)
    # Track the first fixed outputs reached through each IF port. If both
    # ports lead to the same fixtures, no live decision is needed, even if
    # individual arms also consume parallel inputs before reconverging.
    behind_pin, ports = {}, {}
    for key in reversed(graph):
        node = graph[key]
        if key in behind_pin and node.get('type') == 'if':
            arms = ports[key]
            if key in fixed or len(arms) == 2 and arms['true'] != arms['false']:
                selected.add(key)
        if key in selected and key not in fixed:
            selected.update(node['depends_on'])
            if fixed:
                # A consumer may separately reference a field from before a pin.
                for template in (node.get('goal'), (node.get('retrieval') or {}).get('query'),
                                 (node.get('condition') or {}).get('value')):
                    if isinstance(template, str):
                        selected.update(m.group(1) for m in VARIABLE.finditer(template))
        elif key in selected or key in behind_pin:
            cuts = {key} if key in selected else behind_pin[key]
            for parent in node['depends_on']:
                behind_pin.setdefault(parent, set()).update(cuts)
                if parent in node.get('input_ports', {}):
                    port = node['input_ports'][parent]
                    ports.setdefault(parent, {}).setdefault(port, set()).update(cuts)
    return selected


def _pin_inputs(node, states, bypassed):
    """Check live IF ports and joins across pruned nodes, without inventing execution edges.

    None means a routing decision skipped this path. An empty set means a
    usable independent fixture with no other live ancestors.
    """
    active = set(active_parents(node, states))
    ancestors = active.copy()
    for parent in node['depends_on']:
        if parent in bypassed and bypassed[parent] is not None:
            active.add(parent)
            ancestors.update(bypassed[parent])
    if node['depends_on'] and (not active or node.get('join') != 'any' and len(active) != len(node['depends_on'])):
        return None
    return ancestors


def _seed_context(app, store, goal):
    """Give the isolated Runtime a scoped read snapshot, including its native read proxy."""
    access = app.library_access()
    scope, params = Library._scope(access)
    with closing(sqlite3.connect(store.path.as_uri(), uri=True)) as db, db:
        db.execute('ATTACH DATABASE ? AS live', (app.control_store.path.as_uri() + '?mode=ro',))
        db.execute("INSERT INTO asset_versions SELECT * FROM live.asset_versions WHERE " + scope +
                   " AND status='PUBLISHED'", params)
        db.execute('''INSERT INTO asset_search SELECT s.* FROM live.asset_search s
            JOIN main.asset_versions a ON a.tenant=s.tenant AND a.id=s.id AND a.version=s.version''')
        db.execute('''INSERT INTO ontology_activation SELECT o.* FROM live.ontology_activation o
            WHERE EXISTS(SELECT 1 FROM main.asset_versions a WHERE a.tenant=o.tenant AND a.id=o.id)''')
        db.execute('INSERT INTO capability_blocks SELECT * FROM live.capability_blocks WHERE tenant_id=?',
                   (access.tenant,))
        # The context builder recalls only three matching episodes for this turn.
        history = recall_episodes(app.control_store, access, goal)
        db.executemany('INSERT INTO episodic_memories VALUES(?,?,?,?,?,?)', [
            (access.tenant, e['run_id'], access.project, access.environment, access.principal, canonical(e))
            for e in reversed(history)])


def _agent(app, profile, goal, retrieval, inputs, sources, stopped):
    task = TaskContract(project_id=app.workspace['project_id'], tenant_id=app.tenant,
                        principal=app.principal, change_id='debug-' + uuid4().hex, goal=goal,
                        agent_ref=agent_ref(profile), execution_mode='direct',
                        domain_pack_ref=(profile.get('definition') or {}).get('domain_pack_ref', DOMAIN_REF),
                        workflow_inputs=tuple(inputs), retrieval=retrieval)
    with TemporaryDirectory(prefix='workflow-debug-') as folder:
        runtime = Runtime(folder, planner=app.agents.planner(profile),
                          lease_seconds=app.lease_seconds, tool_timeout=app.tool_timeout)
        runtime.cancel_requested = stopped
        _seed_context(app, runtime.store, goal)
        with app.control_store.read_snapshot() as db:
            assert_workspace_active(db, app.tenant, app.workspace['id'])
        if stopped():
            raise ValueError('调试已停止')
        child = runtime.submit(task, grant=False, agent_profile=profile, workflow_sources=sources)
        run = child['run_id']
        child = runtime.run(run, app.tenant)
        if child['status'] == 'WAITING_INPUT':
            # A free-form model question may contain unverified excerpts.
            raise ValueError('智能体需要更多输入，请补充节点目标或上游数据后重试。')
        if child['status'] != 'SUCCEEDED' or not child['checks'] or not all(
                c['passed'] for c in child['checks'].values()):
            raise ValueError(child.get('last_error') or '智能体没有返回通过验收的结果，请检查节点目标和运行配置。')
        # An answer may rely on unquoted context. Track supplied sources as well as citations.
        with runtime.store.read_snapshot() as db:
            manifests = runtime.store.contexts(app.tenant, run, db=db)
            exposure = exposed_sources(runtime.store, db, app.tenant, task.project_id, {run: manifests})[run]
        if not exposure['valid']:
            raise ValueError('智能体的引用来源未通过核对。')
        pins = {(s['asset_ref'], s['content_hash']) for s in exposure['sources']}
        pins.update((s['ref'], s['content_hash']) for m in manifests for s in m['selected'] if s['kind'] != 'EPISODE')
        return child['report'], run, pins


@dataclass(frozen=True)
class _Result:
    signature: str
    version: str
    item: dict
    raw: dict | None
    pins: set


def _fixture(node, pin, ancestors, versions):
    """A versioned fixture never passes the signature check for a real task."""
    signature = digest(['fixture', pin['version'], [versions[k] for k in sorted(ancestors or ())]])
    if ancestors is None:
        item = dict(status='SKIPPED', output=None, inputs=[], routing={'reason': 'upstream-skipped'})
        return _Result(signature, digest([signature, 'skipped']), item, None, set())
    output = pin['output']
    item = dict(status='SUCCEEDED', pinned=True, pin_version=pin['version'], pin_edited=pin['edited'],
                inputs=[], output=output, duration_ms=0)
    if node.get('type') == 'if':
        item['routing'] = dict(reason='pinned', matched=output['matched'])
        output = {k: v for k, v in output.items() if k != 'matched'}
    raw = dict(run_id=pin['version'], content_hash=digest(output), artifact=output)
    return _Result(signature, signature, item, raw, set(pin['pins']))


def _available(app, record):
    provenance = record['provenance']
    return not provenance['invalidated'] and _current(
        Library(app.control_store), app.library_access(), provenance['pins'])


def _saved_agent_id(app, record, node_id, agent_id):
    """Resolve a draft alias against the original save, never a later node replacement."""
    if not record['workflow_id'] or not (agent_id or '').startswith('draft-agent-'):
        return agent_id
    with app.control_store.read_snapshot() as db:
        return workflow_pins.saved_agent_id(db, app, record['workflow_id'],
                                            record.get('workflow_revision', 0) + 1, node_id, agent_id)


def history_pin_source(app, source, request_id, node_id, *, allow_pinned=True):
    """Read a verified historical output, including the fixture used at that time."""
    identifier(request_id)
    identifier(node_id)
    if source == 'canvas':
        record = history_store.load(app, request_id)
        item = record['state']['nodes'][node_id]
        if not _available(app, record):
            raise PolicyDenied(_SOURCE_ERROR)
        pins = {tuple(pin) for pin in record['provenance']['pins']}
    elif source == 'formal':
        direct = {}
        record = replay_formal(app, request_id, source_pins=direct)
        item = record['nodes'][node_id]
        if item.get('output_unavailable'):
            raise PolicyDenied(_SOURCE_ERROR)
    else:
        raise ValueError('请选择画布调试或正式运行的执行历史。')
    if (item['status'] != 'SUCCEEDED' or not isinstance(item.get('output'), dict)
            or not item['output'] or (item.get('pinned') and not allow_pinned)):
        raise ConfigConflict('只能固定执行成功且有实际输出的节点。')
    graph = {node['id']: node for node in record['definition']['nodes']}
    node = graph[node_id]
    if source == 'formal':
        # Include uncited sources consumed along every active input path, even
        # when a merge or an edited child no longer displays the citations.
        lineage = ancestors(node, graph, record['nodes']) | {node_id}
        pins = {pin for key in lineage for pin in direct[key]}
        if not _current(Library(app.control_store), app.library_access(), pins):
            raise PolicyDenied(_SOURCE_ERROR)
    agent_id = _saved_agent_id(app, record, node_id, node.get('agent_id'))
    return dict(workflow_id=record['workflow_id'], history_id=record.get('history_id'),
                kind=node.get('type', 'agent'), agent_id=agent_id,
                output=deepcopy(item['output']), pins=pins, edited=bool(item.get('pin_edited')))


def _redact(state, *, history=False):
    # History preserves original statuses and timing even after access changes.
    # Expanded goals, comparisons, errors and downstream data may all contain excerpts.
    state['error'] = _SOURCE_ERROR
    if 'assertion_report' in state:
        state['assertion_report'] = history_store.redacted_report(state['assertion_report'])
    expired = not history and state['status'] in ('SUCCEEDED', 'SKIPPED')
    if expired:
        state['status'] = 'FAILED'
    for key, item in state['nodes'].items():
        state['nodes'][key] = dict(status='FAILED' if expired else item['status'],
                                   output_unavailable=True, output=None, inputs=[],
                                   reused=item['reused'], duration_ms=item['duration_ms'])
        if item.get('pinned'):
            state['nodes'][key]['pinned'] = True


def _restore_results(record):
    """Recover only previously accepted items. execute() checks each signature and source again."""
    if record['provenance']['invalidated']:
        return {}
    results = {}
    graph = {node['id']: node for node in record['definition']['nodes']}
    for key, saved in record['provenance']['cache'].items():
        item = record['state']['nodes'][key]
        if item.get('pinned'):
            # A historical fixture never opts the next request into using it.
            continue
        raw = None
        if saved['run_id']:
            # IF presents a matched flag but passes its unchanged input to the chosen port.
            artifact = item['inputs'][0]['artifact'] if graph[key].get('type') == 'if' else item['output']
            raw = dict(run_id=saved['run_id'], content_hash=digest(artifact), artifact=artifact)
        results[key] = _Result(saved['signature'], saved['version'], item, raw,
                               {tuple(pin) for pin in saved['pins']})
    return results


class _Preview:
    def __init__(self, data, graph, session, meta, start, fixed, required):
        self.request_hash = digest(data)
        self.target = data.get('target_id')
        self.meta = meta
        self.binding = meta if meta else {k: data.get(k) for k in ('workflow_id', 'history_id')}
        self.kinds = {key: (node.get('type', 'agent'), node.get('agent_id')) for key, node in graph.items()}
        self.fixed = fixed
        self.started_at = time.time()
        self.order = []
        self.required = required
        # A retry of a failed partial run preserves its range, but does not force
        # an already completed start node to run a second time.
        self.force = data.get('start_node_id', self.target)
        self.session = session
        self.started = time.monotonic()
        self.running = None
        self.done = None
        self.cancel = threading.Event()
        self.invalidated = False
        self.lock = threading.Lock()
        self.results = {}
        self.pins = set(meta.get('assertion_sources', ())) if meta else set()
        self.nodes = {k: dict(status='PENDING' if k in self.required else 'BLOCKED',
                              inputs=[], output=None, duration_ms=0, reused=False) for k in graph}
        self.state = dict(request_id=data['request_id'], target_id=self.target, session_id=self.session,
                          mode=data.get('mode', 'node'), retry_of=data.get('retry_of'), failed_node_id=None,
                          status='RUNNING', error=None, nodes=self.nodes)
        if meta:
            self.state.update(start_node_id=start, rerun_of=data.get('rerun_of'),
                              blocked=len(graph) - len(self.required), order=self.order)
            if 'test_set' in meta:
                self.state['test_set'] = meta['test_set']

    def view(self, app, cancel=False):
        with self.lock:
            if cancel and self.done is None:
                self.cancel.set()
                if self.future.cancel():
                    self._finish(app, 'CANCELLED')
            now = self.done if self.done is not None else time.monotonic()
            state, pins, invalidated = deepcopy(self.state), self.pins.copy(), self.invalidated
            state['duration_ms'] = round((now - self.started) * 1000)
            if self.running:
                key, started = self.running
                state['nodes'][key]['duration_ms'] = round((now - started) * 1000)
        if invalidated or (pins and not _current(Library(app.control_store), app.library_access(), pins)):
            # A withdrawn excerpt can occur in a resolved query, an IF condition, or any descendant.
            # Redact immediately but keep polling until the active Runtime actually stops.
            with self.lock:
                if self.done is None and not self.cancel.is_set():
                    self.invalidated = True
                    self.cancel.set()
            _redact(state)
        return state

    def _finish(self, app, status, *, failed=None, error=None):
        """Publish terminal state, node statuses and final timings under the same lock."""
        now = time.monotonic()
        if self.running:
            key, started = self.running
            self.nodes[key].update(status=status, duration_ms=round((now - started) * 1000))
            self.running = None
        if failed is not None:
            self.results.pop(failed, None)
            self.nodes[failed].update(status='FAILED', output=None, error=error)
        for item in self.nodes.values():
            if item['status'] == 'PENDING':
                item['status'] = 'CANCELLED' if status == 'CANCELLED' else 'BLOCKED'
        self.state.update(status=status, failed_node_id=failed, error=error)
        if self.meta:
            self.state.update(duration_ms=round((now - self.started) * 1000),
                              blocked=sum(n['status'] == 'BLOCKED' for n in self.nodes.values()))
            if 'test_set' in self.meta:
                # The worker owns a frozen rule set. Never read the mutable
                # current group during completion, replay or response recovery.
                self.state['assertion_report'] = evaluate_assertions(self.meta['assertions'], self.state)
            try:
                history_store.save(app, self)
            except (sqlite3.Error, ValueError, OSError, KeyError):
                logging.getLogger(__name__).exception('Could not save canvas execution history')
                self.state['history_error'] = '本次执行历史保存失败，请检查本地存储。'
        self.done = now

    def execute(self, app, graph, profiles, cache):
        def stopped():
            return self.cancel.is_set() or app.closed
        outputs, versions, bypassed = {}, {}, {}
        key = next(key for key in graph if key in self.required)
        error = None
        try:
            library, access = Library(app.control_store), app.library_access()
            for key, node in graph.items():
                if key not in self.required:
                    if self.fixed:
                        bypassed[key] = _pin_inputs(node, self.nodes, bypassed)
                    continue
                started = time.monotonic()
                if stopped():
                    break
                with self.lock:
                    self.order.append(key)
                profile = profiles.get(node.get('agent_id'))
                prior = cache.get(key)
                if key in self.fixed:
                    pin = self.fixed[key]
                    if not _current(library, access, pin['pins']):
                        raise ValueError(_SOURCE_ERROR)
                    ancestors = _pin_inputs(node, self.nodes, bypassed)
                    result = _fixture(node, pin, ancestors, versions)
                    # Template expansion may cross a pin to reach another
                    # explicitly requested ancestor. Only the worker's graph
                    # gets these shortcuts; history retains the real layout.
                    graph[key] = dict(node, depends_on=sorted(ancestors or ()), input_ports={})
                else:
                    fields = [node, profile, [versions[parent] for parent in node['depends_on']]]
                    if (node.get('condition') or {}).get('field') == 'content':
                        # Recompute an old cached decision without rerunning its inputs.
                        fields.append(ROUTING_VERSION)
                    signature = digest(fields)
                    if (key != self.force and prior and prior.signature == signature
                            and _current(library, access, prior.pins)):
                        result = prior
                    else:
                        with self.lock:
                            self.running = key, started
                            self.nodes[key]['status'] = 'RUNNING'
                        result = self.run_node(app, graph, key, profile, outputs, library, access, stopped, signature)
                with self.lock:
                    if stopped():
                        break
                    versions[key] = result.version
                    if result.raw is not None:
                        outputs[key] = result.raw
                    if self.running:
                        result.item['duration_ms'] = round((time.monotonic() - started) * 1000)
                        self.running = None
                    self.nodes[key].update(result.item, reused=result is prior)
                    self.pins.update(result.pins)
                    self.results[key] = result
        except (ValueError, PolicyDenied, ConfigConflict) as exc:
            error = str(exc)[:500] or '节点执行失败'
        except Exception:
            logging.getLogger(__name__).exception('Workflow node preview failed')
            error = '节点执行失败，请检查当前配置和本地服务日志。'
        finally:
            with self.lock:
                if self.invalidated:
                    self._finish(app, 'FAILED', failed=key, error=_SOURCE_ERROR)
                elif stopped():
                    self._finish(app, 'CANCELLED')
                elif error is not None:
                    self._finish(app, 'FAILED', failed=key, error=error)
                else:
                    # Skipping an unselected terminal branch is a valid full run.
                    self._finish(app, self.nodes[self.target]['status'] if self.target else 'SUCCEEDED')

    def run_node(self, app, graph, key, profile, outputs, library, access, stopped, signature):
        node = graph[key]
        incoming = active_parents(node, self.nodes)
        inputs = [{'node_id': parent, **outputs[parent]} for parent in incoming]
        item = dict(status='RUNNING', output=None,
                    inputs=[{'node_id': i['node_id'], 'artifact': i['artifact']} for i in inputs])
        with self.lock:
            self.nodes[key].update(item)
        active, decision = route_node(node, incoming, graph, self.nodes, outputs)
        if decision:
            item['routing'] = decision
        if not active:
            item.setdefault('routing', {'reason': 'upstream-skipped'})
            item['status'] = 'SKIPPED'
            return _Result(signature, uuid4().hex, item, None, set())
        with self.lock:
            self.nodes[key].update(item)
        config = resolved_retrieval(node, graph, self.nodes, outputs)
        if config:
            item['resolved_query'] = config['query']
            with self.lock:
                self.nodes[key]['resolved_query'] = config['query']
        kind = node.get('type')
        pins, run = set(), 'debug-' + uuid4().hex
        if kind == 'if':
            raw = outputs[incoming[0]]
            item['output'] = {**raw['artifact'], 'matched': decision['matched']}
        else:
            if kind == 'retrieval':
                report = retrieve(library, access, config)
                pins = {(s['asset_ref'], s['content_hash']) for s in report['citations']}
            elif kind == 'merge':
                report = merge(incoming, outputs)
            else:
                goal = expand_value(node['goal'], node, graph, self.nodes, outputs)
                item['resolved_goal'] = goal
                with self.lock:
                    self.nodes[key].update(item)
                sources = retrieval_sources(node, graph, self.nodes, outputs)
                if not _current(library, access, self.pins):
                    raise ValueError('调试依赖的上游资料已失效，请重新运行。')
                report, run, pins = _agent(app, profile, goal, config, inputs, sources, stopped)
            raw = dict(run_id=run, content_hash=digest(report), artifact=report)
            item['output'] = report
        item['status'] = 'SUCCEEDED'
        return _Result(signature, uuid4().hex, item, raw, pins)


class WorkflowDebug:
    """The live preview cache is separate from durable full and partial workflow history."""
    TTL = 900
    HISTORY = 32
    history = staticmethod(history_store.history)

    def __init__(self):
        self.lock = threading.Lock()
        self.jobs = {}

    @staticmethod
    def _key(app, request_id):
        return app.tenant, app.workspace['id'], app.principal, identifier(request_id)

    def _prune(self):
        now = time.monotonic()
        for key, job in list(self.jobs.items()):
            if job.done is not None and now - job.done >= self.TTL:
                del self.jobs[key]

    def _retry(self, app, data):
        """Only the explicitly named failed full execution can supply retry results."""
        if 'retry_of' not in data:
            return None
        source = self.jobs[self._key(app, data['retry_of'])]
        if (source.done is None or source.target is not None or source.state['status'] != 'FAILED'
                or source.session != data.get('session_id', source.session)):
            raise ConfigConflict('只能从当前画布中失败的整次运行重试，请重新运行工作流。')
        return source

    def _rerun(self, app, data, meta):
        key = self._key(app, data['rerun_of'])
        source = self.jobs.get(key)
        if source and (source.done is None or source.target):
            raise ConfigConflict('只能从已结束的工作流执行历史重新执行')
        # Consult the durable record even if a live preview exists. Deleting a
        # record or aging it out of retention removes it as a possible source.
        record = history_store.load(app, data['rerun_of'])
        if data['start_node_id'] not in record['state']['nodes']:
            raise ConfigConflict('重新执行的起点不在原执行记录中')
        history_store.inherit(meta, record, data)
        return _restore_results(record)

    @staticmethod
    def _stored_view(app, record):
        state = record['state']
        if not _available(app, record):
            _redact(state)
        return state

    @staticmethod
    def detail(app, request_id):
        record = history_store.load(app, request_id)
        available = _available(app, record)
        state = record.pop('state')
        record.pop('request_hash')
        record.pop('provenance')
        inputs = {key: item.get('input_ids', [i['node_id'] for i in item['inputs']])
                  for key, item in state['nodes'].items()}
        if not available:
            _redact(state, history=True)
        for key, item in state['nodes'].items():
            item['input_ids'] = inputs[key]
        return {**record, **state, 'output_unavailable': not available}

    def pin_source(self, app, request_id, node_id):
        """Only a completed real preview may supply the initial fixture.

        Keep all source hashes, including implicit knowledge, upstream inputs
        and past fixtures. Later edits cannot remove these access checks.
        """
        with self.lock:
            self._prune()
            job = self.jobs.get(self._key(app, request_id))
            if job and job.done is None:
                raise ConfigConflict('请等待当前调试结束后再固定数据。')
            if job and job.target is not None:
                with job.lock:
                    binding = job.binding.copy()
                    kind, agent_id = job.kinds[node_id]
                    item = job.nodes[node_id]
                    pins = job.pins.copy()
                    invalid = job.invalidated
            else:
                return history_pin_source(app, 'canvas', request_id, node_id, allow_pinned=False)
        if invalid or not _current(Library(app.control_store), app.library_access(), pins):
            raise PolicyDenied(_SOURCE_ERROR)
        if item['status'] != 'SUCCEEDED' or item.get('pinned') or not item.get('output'):
            raise ConfigConflict('只能固定执行成功且有实际输出的节点。')
        if binding['history_id']:
            if not binding['workflow_id']:
                with app.control_store.read_snapshot() as db:
                    binding['workflow_id'] = history_store.linked_workflow(db, app, binding['history_id'])
            agent_id = _saved_agent_id(app, binding, node_id, agent_id)
        return dict(binding, kind=kind, agent_id=agent_id, output=deepcopy(item['output']), pins=pins)

    def delete(self, app, request_id):
        with self.lock:
            key = self._key(app, request_id)
            job = self.jobs.get(key)
            if job and job.done is None:
                raise ConfigConflict('请先停止正在运行的工作流')
            deleted = history_store.delete(app, request_id)
            self.jobs.pop(key, None)
            return deleted

    def bind(self, app, history_id, workflow_id):
        # An execution can finish while its draft is being saved. Lock only
        # matching jobs and update their metadata after a successful commit.
        with self.lock, ExitStack() as locks:
            scope = app.tenant, app.workspace['id'], app.principal
            jobs = [job for key, job in self.jobs.items() if key[:-1] == scope
                    and job.binding['history_id'] == history_id and not job.binding['workflow_id']]
            for job in jobs:
                locks.enter_context(job.lock)
            result = history_store.bind(app, history_id, workflow_id)
            for job in jobs:
                job.binding['workflow_id'] = workflow_id
            return result

    def start(self, app, data):
        if not isinstance(data, dict) or data.get('mode', 'node') not in ('node', 'workflow'):
            raise ValueError('画布运行方式无效')
        if {'pinned', 'test_set'}.intersection(data) and len({'history_id', 'workflow_id'}.intersection(data)) != 1:
            raise ValueError('请指定固定数据所属的工作流或画布草稿')
        required = {'request_id', 'nodes'}
        optional = {'mode', 'session_id', 'agent_drafts', 'consent', 'mcp_consent',
                    'pinned', 'workflow_id', 'history_id'}
        if data.get('mode') == 'workflow':
            optional.update({'workflow_revision', 'name', 'positions'})
            if 'test_set' in data:
                # The batch ID groups independent full runs. No session, cached
                # results or manual pins can override a selected test set.
                optional.add('test_set')
                optional.difference_update({'pinned', 'session_id'})
            else:
                optional.update({'retry_of', 'rerun_of', 'start_node_id'})
            if 'start_node_id' in data:
                identifier(data['start_node_id'])
            if (('rerun_of' in data and 'start_node_id' not in data)
                    or ('retry_of' in data and 'start_node_id' in data)):
                raise ValueError('请指定重新执行的起点，且不要同时提交失败重试')
        else:
            required.add('target_id')
        if (not required <= data.keys() <= required | optional
                or any(type(data.get(k, False)) is not bool for k in ('consent', 'mcp_consent'))):
            raise ValueError('画布运行参数无效')
        key = self._key(app, data['request_id'])
        # Validation can involve loading agents and their Skills. Keep other editors'
        # progress and stop requests responsive, and recheck request identity on admission.
        with self.lock:
            self._prune()
            previous_job = self.jobs.get(key)
        if previous_job:
            if previous_job.request_hash != digest(data):
                raise ConfigConflict('调试请求已使用，请重新运行节点')
            return previous_job.view(app)
        previous = history_store.load(app, data['request_id'], optional=True)
        if previous:
            if previous['request_hash'] != digest(data):
                raise ConfigConflict('画布请求已使用，请重新运行')
            return self._stored_view(app, previous)
        with self.lock:
            source = self._retry(app, data)
        start = source.state['start_node_id'] if source else data.get('start_node_id')
        graph, profiles, meta, fixed, required_nodes = _prepare(app, data, start, source)
        with self.lock:
            self._prune()
            job = self.jobs.get(key)
            if job and job.request_hash != digest(data):
                raise ConfigConflict('调试请求已使用，请重新运行节点')
            if not job:
                session = identifier(data.get('session_id', source.session if source else data['request_id']))
                cache = {}
                # Full runs start fresh. A retry uses this one immutable set of
                # completed results, never a later preview from the same session.
                if source:
                    if self._retry(app, data) is not source:
                        raise ConfigConflict('重试记录已变化，请重新选择节点执行。')
                    history_store.inherit(meta, source.meta, data)
                    cache = source.results
                elif 'rerun_of' in data:
                    cache = self._rerun(app, data, meta)
                job = _Preview(data, graph, session, meta, start, fixed, required_nodes)
                require_workflow_consent(profiles, data)
                active = 0
                for previous, prior in self.jobs.items():
                    active += prior.done is None
                    if previous[:-1] != key[:-1] or prior.session != job.session:
                        continue
                    if prior.done is None:
                        raise ConfigConflict('画布正在执行，请先等待或停止当前运行。')
                    if job.target is not None:
                        # In single-node mode the latest attempt supersedes an older result.
                        cache.update({k: prior.results.get(k) for k in prior.nodes})
                if active >= min(app.JOB_CAPACITY, self.HISTORY) or app.closed:
                    raise ConfigConflict('调试任务繁忙，请稍后重试')
                if len(self.jobs) >= self.HISTORY:
                    del self.jobs[next(k for k, v in self.jobs.items() if v.done is not None)]
                job.future = app.pool.submit(job.execute, app, graph, profiles, cache)
                self.jobs[key] = job
        return job.view(app)

    def get(self, app, request_id, cancel=False):
        with self.lock:
            self._prune()
            job = self.jobs.get(self._key(app, request_id))
        if job:
            return job.view(app, cancel)
        return self._stored_view(app, history_store.load(app, request_id))
