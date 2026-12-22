"""Resolve selected passages with governed sources at the point of model use.

The editable text holds a locator, never the sourced passage. A locator is a
consistency check, not an access credential. Every use checks the conversation,
the original reply, its frozen version and its dependencies again.
"""
import re
from types import SimpleNamespace

from .contracts import digest, identifier, PolicyDenied
from .conversation_history import compact_citations
from .knowledge import Access, KnowledgeUnavailable
from .runtime_config import ConfigConflict

_MARKER = re.compile(r'【引用第 ([1-9][0-9]{0,15}) 轮回复 · 第 ([1-9][0-9]{0,7})–([1-9][0-9]{0,7}) 字 · ([a-f0-9]{16})】')
_ERROR = '引用的回复或来源已失效、已修改或不可用。请移除引用或重新选取后再发送。'
MAX_PASSAGE = 16000
MAX_REFERENCES = 8


def _fingerprint(app, packet, start, end):
    return digest(['reply-reference-v1', app.tenant, app.workspace['id'], app.principal, packet, start, end])[:16]


def preview(app, task_id, data):
    from .reply_quote import prepare
    if not isinstance(data, dict):
        raise ValueError('请提供所选回复。')
    packet = prepare(app, task_id, {k: v for k, v in data.items() if k != 'selection'})
    if 'selection' not in data:
        return packet
    selection = data['selection']
    if not packet['has_sources']:
        raise ConfigConflict(_ERROR)
    if not isinstance(selection, dict) or set(selection) != {'start', 'end'}:
        raise ValueError('请提供所选文字的位置。')
    start, end = selection['start'], selection['end']
    if (type(start) is not int or type(end) is not int or not 0 <= start < end <= len(packet['text'])
            or end - start > MAX_PASSAGE or not packet['text'][start:end].strip()):
        raise ValueError('请选择 1 到 16000 字的有效文字。')
    return {**packet, 'reference': _fingerprint(app, packet, start, end)}


def change_target_text(goal):
    """Keep change identifiers in quoted material out of task routing."""
    quoting = False
    for line in goal.split('\n'):
        if re.fullmatch(r'> (?:引用第 [1-9][0-9]* 轮回复|文件摘录)', line.strip()):
            quoting = True
        if quoting and line.lstrip().startswith('>'):
            continue
        quoting = False
        yield line


def _markers(text):
    if '【引用第 ' not in text:
        return []
    matches = []
    fence = ''
    for raw in text.split('\n'):
        # Only a standalone reference can opt in. Code or ordinary quoted
        # material copied from a previous answer must never recurse.
        line = raw.strip()
        if fence:
            if line.startswith(fence) and not line.strip(fence[0]):
                fence = ''
            continue
        if raw.startswith(('    ', '\t')):
            continue
        opening = re.match(r'^`{3,}|^~{3,}', line)
        if opening:
            fence = opening[0]
            continue
        # Legacy text can contain headings such as "第 2 节". Only the
        # reserved range-and-fingerprint form requests source resolution.
        if not line.startswith('【引用第 ') or '轮回复 · 第 ' not in line or ' 字 · ' not in line:
            continue
        match = _MARKER.fullmatch(line)
        if not match:
            raise KnowledgeUnavailable(_ERROR)
        matches.append(match)
    if len(matches) > MAX_REFERENCES:
        raise KnowledgeUnavailable('每条消息最多带入 8 处带来源的引用，请减少引用后重试。')
    return matches


def _collect(app, db, root, turn, origin, matches, *, spaces=None):
    from .reply_quote import _SnapshotLibrary, resolve
    library = _SnapshotLibrary(app.control_store)
    cache, passages, sources = {}, [], []
    total = 0
    for match in matches:
        number, first, last = map(int, match.groups()[:3])
        start = first - 1
        if not 0 <= start < last or last - start > MAX_PASSAGE:
            raise ConfigConflict(_ERROR)
        total += last - start
        if total > MAX_PASSAGE:
            raise KnowledgeUnavailable('带来源的引文合计超过 16000 字。请缩短后重试。')
        # The only eligible origins are a previous turn in this thread or
        # the exact run from which the independent task was created.
        if number not in cache:
            cache[number] = []
            candidates = db.execute('''
                SELECT m.task_id,m.run_id,r.version
                FROM reply_inbox m JOIN runs r ON r.tenant_id=m.tenant AND r.id=m.run_id
                WHERE m.tenant=? AND m.project=? AND m.principal=? AND m.number=?
                  AND ((m.task_id=? AND m.number<?) OR m.run_id=?)''',
                (app.tenant, app.workspace['project_id'], app.principal, number, root, turn, origin))
            for row in candidates:
                try:
                    packet, deps = resolve(app, row['task_id'], dict(run_id=row['run_id'], number=number,
                                           checkpoint_version=row['version']), db)
                except ConfigConflict:
                    continue
                if packet['has_sources'] and deps:
                    cache[number].append((packet, deps))
        for packet, deps in cache[number]:
            if last > len(packet['text']) or _fingerprint(app, packet, start, last) != match[4]:
                continue
            if spaces is not None:
                access = Access(app.tenant, app.principal, app.workspace['project_id'])
                if any(library.get(access, dep['asset_ref'], db=db)['space_ref'] not in spaces for dep in deps):
                    raise ConfigConflict(_ERROR)
            sources.extend(deps)
            passages.append({'role': 'assistant', 'reference': match[0], 'turn': number,
                             'content': packet['text'][start:last]})
            break
        else:
            raise ConfigConflict(_ERROR)
    return passages, compact_citations(sources)


def for_model(store, task, spaces):
    """No raw source text enters the persisted goal, task history or manifest."""
    matches = _markers(task['goal'])
    if not matches:
        return [], []
    context = task['conversation_context']
    try:
        with store.read_snapshot() as db:
            if not store._optional_table_available(db, 'reply_inbox'):
                raise ConfigConflict(_ERROR)
            row = db.execute('''SELECT w.id,json_extract(r.state,'$.task.source_run_id') AS origin
                FROM runs r JOIN workspaces w ON w.tenant=r.tenant_id
                WHERE r.tenant_id=? AND r.id=? AND w.project=? AND w.deleted=0
                  AND json_extract(r.state,'$.task.principal')=?
                  AND json_extract(r.state,'$.task.project_id')=w.project''',
                (task['tenant_id'], context['task_id'], task['project_id'], task['principal'])).fetchone()
            if not row:
                raise ConfigConflict(_ERROR)
            scope = SimpleNamespace(tenant=task['tenant_id'], principal=task['principal'], control_store=store,
                                    workspace={'id': row['id'], 'project_id': task['project_id']})
            return _collect(scope, db, context['task_id'], context['turn'], row['origin'], matches, spaces=spaces)
    except KnowledgeUnavailable:
        raise
    except (ConfigConflict, KeyError, ValueError, PolicyDenied):
        raise KnowledgeUnavailable(_ERROR) from None


def inspect(app, task_id, data):
    """Show the passages in a saved user message without trusting browser text."""
    from .reply_marks import authorized_root
    if (not isinstance(data, dict) or set(data) != {'number', 'run_id'} or type(data['number']) is not int
            or not 1 <= data['number'] <= 2**53 - 1):
        raise ValueError('请指定要查看的消息。')
    run_id = identifier(data['run_id'])
    with app.control_store.read_snapshot() as db:
        root = authorized_root(app, task_id, db)
        if data['number'] == 1 and run_id == task_id:
            body = root['task']['goal']
        else:
            item = db.execute('''SELECT content FROM task_conversation_turns
                WHERE tenant=? AND task_id=? AND run_id=? AND number=?''',
                (app.tenant, task_id, run_id, data['number'])).fetchone()
            if not item:
                raise ConfigConflict(_ERROR)
            body = item['content']
        try:
            passages, _ = _collect(app, db, task_id, data['number'], root['task'].get('source_run_id'), _markers(body))
        except KnowledgeUnavailable:
            raise ConfigConflict(_ERROR) from None
    return {'task_id': task_id, **data, 'items': passages}
