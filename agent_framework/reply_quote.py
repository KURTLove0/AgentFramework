"""Resolve the exact reply and its knowledge dependencies in one read snapshot."""
import json
import sqlite3
import time

from .contracts import PolicyDenied, digest, identifier
from .conversation_history import compact_citations
from .definitions import DOMAIN, domain_for
from .history_dependencies import recover_workflow_history
from .knowledge import Access, Library
from .reply_excerpt import _SECTIONS
from .reply_inbox import _ONE
from .reply_library import _scope
from .runtime_config import ConfigConflict
from .source_exposure import exposed_sources


_UNAVAILABLE = '这条回复或其来源已变化或不可用，请刷新后重新选择。'

# Version 1.3 used a different worker launcher. Its report verifier, schemas
# and business checks are identical. Only the read-only audit accepts it.
_V13_ADAPTER = '6cd1dc5017cbd62f791217f324d330b7065769e61b5a537781b653695b326fc5'
_V13_MANIFEST = {'budget', 'conversation_history_hash', 'conversation_redactions', 'created_at',
                 'evidence', 'excluded', 'hash', 'id', 'phase', 'policy_ref', 'run_id', 'scope', 'selected'}


class _SnapshotLibrary(Library):
    """Use Library.get without running its schema bootstrap on a read path."""
    def __init__(self, store):
        self.store = store


def _validate(task_id, data):
    if not isinstance(data, dict) or set(data) != {'number', 'run_id', 'checkpoint_version'}:
        raise ValueError('请提供引用回复的轮次、运行编号和执行版本。')
    try:
        identifier(task_id)
        identifier(data['run_id'])
    except ValueError:
        raise ValueError('任务或运行编号无效。') from None
    for field, lower in (('number', 1), ('checkpoint_version', 0)):
        if type(data[field]) is not int or not lower <= data[field] <= 2**53 - 1:
            raise ValueError('引用回复的轮次或执行版本无效。')


def _body(report):
    # Match the conversation's visible reply. Do not copy title, prompts,
    # evidence, raw tool output or arbitrary fields from a structured report.
    for key in ('content', 'answer'):
        text = report.get(key)
        if isinstance(text, str) and text.strip():
            break
    else:
        sections = report['sections']
        text = '\n\n'.join(f'### {_SECTIONS[key]}\n{value}' for key, value in sections.items()
                           if key in _SECTIONS and isinstance(value, str) and value.strip())
    if not text:
        raise ConfigConflict(_UNAVAILABLE)
    return text.replace('\r\n', '\n').replace('\r', '\n')


def _history_verified(record, context, run_id):
    if not context:
        return 'conversation_history_hash' not in record
    if record['conversation_history_hash'] != context['history_hash']:
        return False
    if 'conversation_sources' in record:
        return True
    # A 1.3 first turn has no earlier messages from which it could inherit
    # sources. Direct retrieval, evidence and native reads are checked below.
    return (record.keys() == _V13_MANIFEST and record['conversation_redactions'] == []
            and context['task_id'] == run_id and context['turn'] == 1 and context['messages'] == []
            and context['omitted_messages'] == 0 and context['history_hash'] == digest([]))


def _manifests(db, state):
    """A missing context manifest must never turn a protected reply into plain text."""
    key = (state['tenant_id'], state['run_id'])
    expected = {}
    for row in db.execute("""SELECT kind,data FROM events WHERE tenant_id=? AND run_id=?
                              AND kind IN ('context.compiled','native.read_verified')""", key):
        event = json.loads(row['data'])
        if row['kind'] == 'native.read_verified':
            # The read proxy records the same verified result in both places.
            # If the native read was lost, exposed_sources cannot follow it.
            if not db.execute('''SELECT 1 FROM native_reads WHERE tenant_id=? AND run_id=?
                                 AND id=? AND data=?''', (*key, event['id'], row['data'])).fetchone():
                raise ConfigConflict(_UNAVAILABLE)
            continue
        expected[event['manifest_id']] = (event['phase'], event['hash'])
    task = state['task']
    context = task.get('conversation_context')
    manifests = {}
    for row in db.execute('SELECT id,data FROM context_manifests WHERE tenant=? AND run_id=? ORDER BY rowid', key):
        record = json.loads(row['data'])
        scope = record['scope']
        if (record['id'] != row['id'] or record['run_id'] != key[1]
                or any(scope[field] != task[field] for field in ('project_id', 'principal', 'environment'))
                or expected.pop(row['id'], None) != (record['phase'], record['hash'])
                or digest({k: v for k, v in record.items() if k != 'hash'}) != record['hash']
                or not isinstance(record['selected'], list) or not isinstance(record['evidence'], list)
                or not _history_verified(record, context, key[1])):
            raise ConfigConflict(_UNAVAILABLE)
        manifests[record['id']] = record
    phase = 'execute' if task.get('execution_mode') else 'compose'
    if expected or ((context or state['snapshot'].get('context_policy'))
                    and not any(record['phase'] == phase for record in manifests.values())):
        raise ConfigConflict(_UNAVAILABLE)
    return manifests


def _verify_citations(store, db, state, manifests, assets):
    report = state['report']
    # Legacy business reports and extractive answers have additional independent
    # checks. Their local verifiers need only the frozen evidence in this snapshot.
    if not state['task'].get('execution_mode'):
        snapshot = state['snapshot']
        try:
            domain = domain_for(snapshot)
        except ValueError:
            compiled = snapshot.get('compiled_agent', {})
            legacy = DOMAIN.descriptor()
            legacy['implementation_hashes']['adapters.py'] = _V13_ADAPTER
            if compiled.get('execution_protocol') or compiled.get('domain_pack') != legacy:
                raise
            domain = DOMAIN
        checks = domain.local_checks(state, store.evidence(state, db=db))
        if not checks or not all(check['passed'] for check in checks.values()):
            raise ConfigConflict(_UNAVAILABLE)
    for citation in report.get('citations', []):
        source = assets[citation['asset_ref']]
        quote, ref = citation['quote'], citation['evidence_ref']
        if not isinstance(ref, str) or not ref or not quote.strip() or quote not in source['content']['text']:
            raise ConfigConflict(_UNAVAILABLE)
        manifest = manifests.get(ref)
        if manifest and manifest['phase'] == 'execute':
            records = [item for item in manifest['selected'] if item['kind'] == 'KNOWLEDGE']
        else:
            row = db.execute('SELECT data FROM evidence WHERE tenant_id=? AND run_id=? AND id=?',
                             (state['tenant_id'], state['run_id'], ref)).fetchone()
            if not row:
                raise ConfigConflict(_UNAVAILABLE)
            evidence = json.loads(row['data'])
            data = evidence['data']
            if (evidence['id'] != ref or evidence['tenant_id'] != state['tenant_id']
                    or evidence['run_id'] != state['run_id'] or evidence['source'] != 'knowledge.read@1.0.0'
                    or evidence['content_hash'] != digest(data) or data['tenant_id'] != state['tenant_id']
                    or data['project_id'] != state['task']['project_id']):
                raise ConfigConflict(_UNAVAILABLE)
            records = data['documents']
        if not any(r['ref'] == source['ref'] and r['content_hash'] == source['content_hash'] for r in records):
            raise ConfigConflict(_UNAVAILABLE)


def _sources(store, db, state):
    access = Access.task(state['task'])
    run_id = state['run_id']
    manifests = _manifests(db, state)
    # This includes knowledge selected without a visible citation, previous
    # attempts, tool evidence, verified native reads and inherited sources.
    exposed = exposed_sources(store, db, access.tenant, access.project, {run_id: list(manifests.values())})[run_id]
    if not exposed['valid']:
        raise ConfigConflict(_UNAVAILABLE)
    sources = compact_citations(state['report'].get('citations', [])) + exposed['sources']
    context = state['task'].get('conversation_context')
    recovered = None
    for record in manifests.values():
        sources.extend(compact_citations(record.get('conversation_sources', [])))
        if context and record.get('conversation_source_version') != 2:
            if recovered is None:
                recovered = recover_workflow_history(store, db, access, context)
            for message in context['messages']:
                if message['role'] != 'assistant' or message['turn'] in record['conversation_redactions']:
                    continue
                dependency = recovered.get(message['run_id'])
                if dependency:
                    if not dependency['valid']:
                        raise ConfigConflict(_UNAVAILABLE)
                    sources.extend(dependency['sources'])
    sources = compact_citations(sources)
    assets = {}
    library = _SnapshotLibrary(store)
    now = time.time()
    for reference in sources:
        ref = reference['asset_ref']
        asset = library.get(access, ref, db=db)
        if (asset['ref'] != ref or asset['kind'] != 'KNOWLEDGE' or asset['status'] != 'PUBLISHED'
                or asset['content_hash'] != reference['content_hash']
                or not asset['effective_at'] <= now < asset['effective_until']):
            raise ConfigConflict(_UNAVAILABLE)
        assets[ref] = asset
    _verify_citations(store, db, state, manifests, assets)
    return sources


def resolve(app, task_id, data, db):
    """Return a public preview and separate source identities for the model context."""
    _validate(task_id, data)
    try:
        # Reuse the inbox's live root, scope, turn, checkpoint and cancellation
        # checks. No read receipt, bookmark, draft or event is written here.
        if not db.execute(_ONE, {**_scope(app), 'task_id': task_id, **data}).fetchone():
            raise ConfigConflict(_UNAVAILABLE)
        state = app.control_store.load(app.tenant, data['run_id'], db=db)
        text = _body(state['report'])
        sources = _sources(app.control_store, db, state)
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, PolicyDenied, sqlite3.DataError):
        # A missing identity and an inaccessible one have the same public response.
        raise ConfigConflict(_UNAVAILABLE) from None
    return {'task_id': task_id, **data, 'text': text, 'has_sources': bool(sources)}, sources


def prepare(app, task_id, data):
    with app.control_store.read_snapshot() as db:
        packet, _ = resolve(app, task_id, data, db)
        return packet
