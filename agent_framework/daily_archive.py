"""Read-only search and navigation over one owner's daily plan snapshots."""
from datetime import date
import json
import re
from urllib.parse import parse_qs


PAGE_SIZE = 12
FILTERS = ('all', 'failed', 'pending', 'blocked')


def parameters(raw):
    message = '计划历史查询参数无效'
    try:
        params = parse_qs(raw, keep_blank_values=True, strict_parsing=True, errors='strict', max_num_fields=5)
    except ValueError:
        raise ValueError(message) from None
    if (re.search(r'%(?![0-9A-Fa-f]{2})', raw)
            or set(params) - {'query', 'filter', 'start', 'end', 'page'}
            or any(len(values) != 1 for values in params.values())):
        raise ValueError(message)
    return {k: v[0] for k, v in params.items()}


def _validate(query, category, page, start, end):
    if not isinstance(query, str) or len(query) > 200 or re.search(r'[\x00-\x1f\x7f]', query):
        raise ValueError('计划历史搜索词最多 200 个字符，不能包含控制字符')
    if isinstance(page, str) and re.fullmatch(r'[1-9][0-9]{0,8}', page):
        page = int(page)
    if category not in FILTERS or type(page) is not int or not 1 <= page <= 999999999:
        raise ValueError('计划历史查询参数无效')
    try:
        if any(not isinstance(day, str) or date.fromisoformat(day).isoformat() != day for day in (start, end)):
            raise ValueError
    except ValueError:
        raise ValueError('计划历史日期须为 YYYY-MM-DD 格式的有效日期') from None
    if start > end:
        raise ValueError('开始日期不能晚于结束日期')
    return page


def plan_count(db, scope):
    return db.execute('''SELECT count(*) FROM workspace_daily_plans
                         WHERE tenant=? AND workspace=? AND principal=?''', scope).fetchone()[0]


def adjacent_days(db, scope, days):
    # Two indexed seeks per visible day. A missing today can still be an anchor.
    # Do not transfer the entire timeline or read the neighboring plan bodies.
    rows = db.execute('''
        SELECT anchor.value,
            (SELECT json_object('day',day,'id',id) FROM workspace_daily_plans
             WHERE tenant=? AND workspace=? AND principal=? AND day<anchor.value
             ORDER BY day DESC LIMIT 1),
            (SELECT json_object('day',day,'id',id) FROM workspace_daily_plans
             WHERE tenant=? AND workspace=? AND principal=? AND day>anchor.value
             ORDER BY day LIMIT 1)
        FROM json_each(?) AS anchor''', (*scope, *scope, json.dumps(days)))
    return {day: {'older': older and json.loads(older), 'newer': newer and json.loads(newer)}
            for day, older, newer in rows}


def _status(dispatch, state, statuses, excluded, current, stale):
    # Same precedence and labels as dailySummary in webui/operations.js.
    if dispatch == 'FAILED':
        return '派发中断', 'warn'
    if dispatch == 'PENDING':
        return ('排队中' if state == 'QUEUED' else '核对中'), ''
    if not statuses:
        return ('当日无安排' if excluded else '无任务模板'), ''
    if 'BLOCKED' in statuses:
        return ('全部受阻' if statuses.count('BLOCKED') == len(statuses) else '部分受阻'), 'warn'
    if 'READY' in statuses:
        return ('未派发' if not current else '设置已更新' if stale else '待派发'), ''
    if 'DISPATCHED' in statuses:
        return '已派发', 'good'
    return '复用待办', ''


def _matches(items, terms, current_name):
    # Remaining terms must all occur on the same task. Preserve the original
    # text of only the first matching field for the client's excerpt/highlight.
    count, excerpt = 0, ''
    for item in items:
        saved = item['agent_name']
        name = current_name(saved) if saved == item['task']['agent_id'] else saved
        fields = (item['task']['goal'], name, item.get('reason') or '', saved)
        text = ' '.join(fields).lower()
        if all(term in text for term in terms):
            if not count:
                excerpt = next(field for field in fields if any(t in field.lower() for t in terms))
            count += 1
    return count, excerpt


def search(db, scope, today, revision, *, query='', filter='all', start='0001-01-01', end='9999-12-31', page=1):
    page = _validate(query, filter, page, start, end)
    tokens = query.lower().replace('\ufeff', ' ').split()
    names = None

    def current_name(identity):
        nonlocal names
        if names is None:
            # Only blocked tasks that recorded an identifier need the catalog.
            names = dict(db.execute('''SELECT id,json_extract(data,'$.name') FROM agent_profiles
                                       WHERE tenant=? AND workspace_id=?''', scope[:2]))
        return '当前名称：' + names[identity] if names.get(identity) else identity

    # The frozen pending-run list can dwarf the plan itself. Keep it out of
    # Python and never open live runs or load the agent's definition to search.
    rows = db.execute('''SELECT id,day,json_extract(data,'$.timezone','$.dispatch.state','$.status',
                            '$.excluded_count','$.schedule_revision','$.error','$.items')
                        FROM workspace_daily_plans WHERE tenant=? AND workspace=? AND principal=?
                            AND day BETWEEN ? AND ? ORDER BY day DESC''', (*scope, start, end))
    counts = dict.fromkeys(FILTERS, 0)
    result = []
    for identity, day, summary in rows:
        zone, dispatch, state, excluded, saved_revision, error, items = json.loads(summary)
        statuses = [item['status'] for item in items]
        status, tone = _status(dispatch, state, statuses, excluded, day == today, revision != saved_revision)
        text = ' '.join((day, zone, status, error or '', '今天' if day == today else '')).lower()
        terms = [t for t in tokens if t not in text]
        match_count, excerpt = _matches(items, terms, current_name) if terms else (0, '')
        if terms and not match_count:
            continue
        flags = {'all': True, 'failed': dispatch == 'FAILED', 'pending': dispatch == 'PENDING',
                 'blocked': 'BLOCKED' in statuses}
        for key, matched in flags.items():
            counts[key] += matched
        if not flags[filter] or counts[filter] > PAGE_SIZE * page:
            continue
        # Roll the retained page forward until we reach the requested page or
        # run out of matches. A stale page then resolves to the last real page.
        if (counts[filter] - 1) % PAGE_SIZE == 0:
            result.clear()
        result.append(dict(id=identity, day=day, timezone=zone, status=status, tone=tone,
                           item_count=len(items), dispatched_count=statuses.count('DISPATCHED'),
                           blocked_count=statuses.count('BLOCKED'), terms=terms,
                           match_count=match_count, excerpt=excerpt))
    last = max(1, (counts[filter] + PAGE_SIZE - 1) // PAGE_SIZE)
    return dict(today=today, total=plan_count(db, scope), counts=counts, page=min(page, last),
                page_size=PAGE_SIZE, items=result)
