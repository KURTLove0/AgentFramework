"""Inspect one historical quotation without authorizing it for reuse."""
import re
import sqlite3
import time

from .asset_usage import _citations, _history, _manifests, _tool_sources
from .contracts import PolicyDenied, identifier
from .domains.general_assistant import RESULT
from .reply_inbox import _CHECKS, _FROM, _SELECT
from .reply_library import _scope
from .reply_quote import _SnapshotLibrary, _V13_MANIFEST
from .runtime_config import ConfigConflict
from .structured import validate
from .workspaces import assert_workspace_active


_CHANGED = '回复或引用依据已变化，无法核对原文。请刷新后重试。'
_MISSING = '找不到可读取的引用原文。'
_MAX = 2**53 - 1
# Recheck the live root, turn, owner, version and cancellation state. The
# receipt alone is insufficient, including for historical single-turn runs.
_RUN = _SELECT + _FROM + _CHECKS + """
    AND m.run_id=:run_id AND json_extract(root.state,'$.task.environment')='test'
    AND json_extract(r.state,'$.task.environment')='test'
"""


def _query(app, run_id, params):
    try:
        identifier(run_id)
    except ValueError:
        raise ValueError('运行编号无效。') from None
    if (not isinstance(params, dict) or set(params) - {'index', 'checkpoint_version', 'workspace_id'}
            or any(not isinstance(v, list) or len(v) != 1 or not isinstance(v[0], str)
                   for v in params.values())):
        raise ValueError('引用原文查询参数无效。')
    values = {k: v[0] for k, v in params.items()}
    if values.get('workspace_id', app.workspace['id']) != app.workspace['id']:
        raise ValueError('工作空间不匹配。')
    index, version = values.get('index', ''), values.get('checkpoint_version', '')
    if not re.fullmatch(r'[1-9][0-9]{0,15}', index) or int(index) > _MAX:
        raise ValueError('引用序号无效。')
    if not re.fullmatch(r'0|[1-9][0-9]{0,15}', version) or int(version) > _MAX:
        raise ValueError('运行版本无效。')
    return int(index), int(version)


def _availability(asset):
    if asset['status'] == 'WITHDRAWN':
        return 'withdrawn'
    if asset['status'] != 'PUBLISHED':
        raise ConfigConflict(_CHANGED)
    now = time.time()
    if now < asset['effective_at']:
        return 'future'
    if now >= asset['effective_until']:
        return 'expired'
    return 'active'


def _audit_manifests(app, db, state):
    # A 1.3 follow-up can prove its own quotation even when its history
    # cannot be reused in a fresh model request. Keep the reuse path stricter.
    run_id, task = state['run_id'], state['task']
    manifests, damaged = _manifests(db, {run_id: state})
    if damaged or not _tool_sources(app, db, manifests).get(run_id, {}).get('valid'):
        raise ConfigConflict(_CHANGED)
    records = manifests[run_id]
    context = task.get('conversation_context')
    phase = 'execute' if task.get('execution_mode') else 'compose'
    if (context or state['snapshot'].get('context_policy')) and not any(
            record['phase'] == phase for record in records.values()):
        raise ConfigConflict(_CHANGED)
    for record in records.values():
        if context and 'conversation_sources' not in record and record.keys() != _V13_MANIFEST:
            raise ConfigConflict(_CHANGED)
        _history(record, context)
    return records


def _inspect(app, db, run_id, index, version):
    row = db.execute(_RUN, {**_scope(app), 'run_id': run_id}).fetchone()
    if not row:
        return None
    if row['checkpoint_version'] != version:
        raise ConfigConflict(_CHANGED)
    state = app.control_store.load(app.tenant, run_id, db=db)
    app.assert_run_access(state)
    report = state['report']
    citations = report.get('citations', [])
    if not isinstance(citations, list):
        raise ConfigConflict(_CHANGED)
    if index > len(citations):
        return None
    if state['task'].get('execution_mode'):
        validate(report, RESULT)
    citation = citations[index - 1]
    ref = citation['asset_ref']
    # Derive the version from the stored report, never from a client-provided
    # asset identifier. Read the original even if a newer version exists.
    try:
        asset = _SnapshotLibrary(app.control_store).get(app.library_access(), ref, db=db)
    except KeyError:
        return None
    manifests = _audit_manifests(app, db, state)
    if (asset['ref'] != ref or asset['visibility'] not in ('PRIVATE', 'PROJECT')
            or not _citations(app, db, state, manifests, asset)):
        raise ConfigConflict(_CHANGED)
    limitations = asset['content'].get('limitations', [])
    if not isinstance(limitations, list) or not all(isinstance(s, str) for s in limitations):
        raise ConfigConflict(_CHANGED)
    metadata = {k: asset[k] for k in ('title', 'status', 'visibility', 'source_uri', 'source_version',
                                      'effective_at', 'effective_until', 'content_hash')}
    return dict(run_id=run_id, checkpoint_version=version, index=index, total=len(citations),
                asset_ref=ref, quote=citation['quote'], evidence_ref=citation['evidence_ref'],
                text=asset['content']['text'], limitations=limitations, availability=_availability(asset),
                **metadata)


def source(app, run_id, params):
    index, version = _query(app, run_id, params)
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, app.tenant, app.workspace['id'])
        try:
            result = _inspect(app, db, run_id, index, version)
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError, RecursionError,
                PolicyDenied, sqlite3.DataError):
            raise ConfigConflict(_CHANGED) from None
    if result is None:
        raise KeyError(_MISSING)
    return result
