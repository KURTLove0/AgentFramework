"""A bounded report over the stored local dates of one owner's daily plans."""
from datetime import date
import json
import time
from urllib.parse import parse_qs

from .contracts import identifier
from .daily_progress import project_plans


def parameters(raw):
    try:
        pairs = parse_qs(raw, keep_blank_values=True, strict_parsing=True, errors='strict', max_num_fields=2)
        if set(pairs) != {'start', 'end'}:
            raise ValueError
    except ValueError:
        raise ValueError('每日计划报告须各提供一次开始日期和结束日期') from None
    return {key: values[0] for key, values in pairs.items()}


def validate_dates(start, end):
    try:
        first, last = date.fromisoformat(start), date.fromisoformat(end)
        if first.isoformat() != start or last.isoformat() != end:
            raise ValueError
    except (TypeError, ValueError):
        raise ValueError('报告日期须为 YYYY-MM-DD 格式的有效日期') from None
    if first > last:
        raise ValueError('开始日期不能晚于结束日期')
    if (last - first).days >= 31:
        raise ValueError('报告日期范围最多为 31 天，包含开始和结束日期')


def _plans(service, db, start, end):
    rows = db.execute('''SELECT id,day,data FROM workspace_daily_plans
                         WHERE tenant=? AND workspace=? AND principal=? AND day BETWEEN ? AND ?
                         ORDER BY day''', (*service.scope, start, end))
    for identity, day, data in rows:
        plan = json.loads(data)
        if (plan['id'] != identifier(identity) or plan['day'] != day or date.fromisoformat(day).isoformat() != day):
            raise KeyError('daily plan unavailable')
        yield plan


def report(service, db, start, end):
    as_of = time.time()
    plans, tasks = project_plans(service, db, _plans(service, db, start, end), report=True)
    return {'start': start, 'end': end, 'as_of': as_of, 'plans': plans, 'tasks': tasks}
