"""Durable daily workspace plans and bounded dispatch through Application.create."""
from copy import copy
from datetime import date, datetime, timedelta
import json
import logging
import re
import time
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from . import daily_archive
from .contracts import TERMINAL, canonical, digest, identifier
from .runtime_config import ConfigConflict
from .workspaces import assert_workspace_active

AUTO_START = {'CREATED', 'RUNNING', 'RECONCILING', 'VERIFYING'}
DEFAULT = {'revision': 0, 'enabled': False, 'timezone': 'Asia/Shanghai',
           'daily_time': '09:00', 'auto_start': False, 'tasks': []}
TASK_FIELDS = {'agent_id', 'agent_revision', 'goal', 'change_id', 'grant', 'consent', 'mcp_consent'}
ALL_DAYS = tuple(range(1, 8))
DATE_OVERRIDE_LIMIT = 128


def _validate_date_overrides(overrides):
    if not isinstance(overrides, dict) or len(overrides) > DATE_OVERRIDE_LIMIT:
        raise ValueError(f'每项任务的日期调整须为对象，最多可设置 {DATE_OVERRIDE_LIMIT} 个日期')
    for key, included in overrides.items():
        try:
            # fromisoformat also accepts compact dates and ISO week dates.
            if not isinstance(key, str) or date.fromisoformat(key).isoformat() != key:
                raise ValueError
        except ValueError:
            raise ValueError('日期调整须使用 YYYY-MM-DD 格式的有效日期') from None
        if type(included) is not bool:
            raise ValueError('日期调整的值必须为布尔值')


def _template_numbers(config, day):
    key, weekday = day.isoformat(), day.isoweekday()
    return [number for number, task in enumerate(config['tasks'], 1)
            if task.get('date_overrides', {}).get(key, weekday in task.get('weekdays', ALL_DAYS))]


def _due(config, day, zone):
    # Empty schedules still produce the original daily summary of pending work.
    if config['tasks'] and not _template_numbers(config, day):
        return None
    hour, minute = map(int, config['daily_time'].split(':'))
    wall = datetime(day.year, day.month, day.day, hour, minute, tzinfo=zone, fold=0)
    # Pick the first occurrence of a repeated hour. A missing minute moves to
    # the first valid local minute that day, matching a live scheduler tick.
    while wall.date() == day:
        timestamp = wall.timestamp()
        if datetime.fromtimestamp(timestamp, zone) == wall:
            return timestamp
        wall += timedelta(minutes=1)
    return None


def _submitted(plan):
    # Plans created before the durable dispatch record can already have runs.
    return (bool(plan.get('dispatch')) or plan.get('status') in {'DISPATCHED', 'PARTIAL', 'QUEUED'}
            or any(item.get('run_id') for item in plan['items']))


def _expect_revision(expected, actual, message):
    if expected is None:
        return
    if type(expected) is not int or expected < 0:
        raise ValueError('每日计划版本无效')
    if expected != actual:
        raise ConfigConflict(message)


def _same_target(task, agent_id, other):
    return (agent_id == task['agent_id'] and other['goal'] == task['goal']
            and (task.get('execution_mode') == 'conversation' or other['change_id'] == task['change_id']))


def _matches(task, state):
    return _same_target(task, state['snapshot'].get('agent_profile', {}).get('id'), state['task'])


def schema(store):
    with store.connect() as db:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS workspace_schedules (
                tenant TEXT, workspace TEXT, principal TEXT, data TEXT, updated REAL,
                PRIMARY KEY(tenant,workspace,principal));
            CREATE TABLE IF NOT EXISTS workspace_daily_plans (
                tenant TEXT, workspace TEXT, principal TEXT, day TEXT, id TEXT, data TEXT,
                owner TEXT, lease_until REAL DEFAULT 0, created REAL,
                PRIMARY KEY(tenant,workspace,principal,day), UNIQUE(tenant,id));
        ''')


class WorkspaceScheduler:
    def __init__(self, app):
        self.app, self.store = app, app.control_store
        self.scope = (app.tenant, app.workspace['id'], app.principal)

    def settings(self, *, db=None):
        with self.store.read_snapshot(db) as db:
            row = db.execute('SELECT data FROM workspace_schedules WHERE tenant=? AND workspace=? AND principal=?', self.scope).fetchone()
        return json.loads(row[0]) if row else dict(DEFAULT, tasks=[])

    def validate_task(self, task, *, db=None):
        from .agents import text
        if (not isinstance(task, dict) or not TASK_FIELDS <= set(task)
                or set(task) - TASK_FIELDS - {'execution_mode', 'weekdays', 'date_overrides'}):
            raise ValueError('每日任务字段不完整或含未知字段')
        if 'date_overrides' in task:
            _validate_date_overrides(task['date_overrides'])
        if 'weekdays' in task:
            days = task['weekdays']
            if (not isinstance(days, list) or not 1 <= len(days) <= 7
                    or any(type(day) is not int or day not in ALL_DAYS for day in days)
                    or len(set(days)) != len(days)):
                raise ValueError('每日任务重复日期 weekdays 必须是 1 至 7 的不重复整数列表，至少选择一天')
        if 'execution_mode' in task and task['execution_mode']!='conversation':raise ValueError('每日任务执行方式无效')
        if task.get('execution_mode')=='conversation' and task['grant']:raise ValueError('普通每日任务不预授予业务写入权限')
        for key in ('grant', 'consent', 'mcp_consent'):
            if type(task[key]) is not bool:
                raise ValueError(key + ' 必须为布尔值')
        identifier(task['change_id'])
        text(task['goal'], '每日任务目标', 2000)
        identity = identifier(task['agent_id'])
        if db is None:
            profile = self.app.agents.get(identity)
        else:
            row = db.execute('SELECT * FROM agent_profiles WHERE tenant=? AND workspace_id=? AND id=?',
                             (self.app.tenant, self.app.workspace['id'], identity)).fetchone()
            if not row:
                raise ConfigConflict('每日任务的智能体不可用，请重新选择')
            profile = self.app.agents._row(row)
        if profile['archived']:
            raise ConfigConflict('每日任务的 Agent 已归档')
        if type(task['agent_revision']) is not int or task['agent_revision'] != profile['revision']:
            raise ConfigConflict('每日任务的 Agent 版本已变化，请重新选择并保存')
        if db is None:
            self.app.agents.compile(profile['id'], profile['revision'])
        else:
            # The registry's compile() persists a receipt. Use the same pinned
            # skill check as task acceptance and compile the definition in memory.
            from .definitions import AgentCompiler
            if any(skill['enabled'] for skill in profile.get('skill_packages', [])):
                tables = db.execute("""SELECT COUNT(*) FROM sqlite_master WHERE type='table'
                                       AND name IN ('skill_heads', 'skill_versions')""").fetchone()[0]
                if tables != 2:
                    raise ConfigConflict('智能体启用的 Skill 无法核对，请检查配置')
            self.app.agents.assert_submission_current(db, profile)
            AgentCompiler().compile(profile)
        if profile['runtime'] != 'mock' and not task['consent']:
            raise ValueError('真实模型每日任务需要明确允许发送上下文')
        if ((profile.get('definition') or {}).get('native_read_refs') or any(s['enabled'] for s in profile['mcp_servers'])) and not task['mcp_consent']:
            raise ValueError('每日任务需要明确允许 Agent 的受控 MCP 读取')
        return profile

    def _validate_template(self, number, task, *, db=None):
        try:
            self.validate_task(task, db=db)
        except ConfigConflict as exc:
            raise ConfigConflict(f'任务 {number} · {exc}') from exc
        except KeyError:
            raise ConfigConflict(f'任务 {number} 的智能体或技能不可用，请重新选择') from None
        except ValueError as exc:
            raise ValueError(f'任务 {number} · {exc}') from exc

    def save(self, data):
        if not isinstance(data, dict) or set(data) != set(DEFAULT):
            raise ValueError('每日计划配置字段不完整或含未知字段')
        if type(data['revision']) is not int or data['revision'] < 0:
            raise ValueError('每日计划配置版本无效')
        for key in ('enabled', 'auto_start'):
            if type(data[key]) is not bool:
                raise ValueError(key + ' 必须为布尔值')
        if not isinstance(data['timezone'], str) or len(data['timezone']) > 80:
            raise ValueError('请选择有效时区')
        try:
            ZoneInfo(data['timezone'])
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError('请选择有效的 IANA 时区') from None
        if not isinstance(data['daily_time'], str) or not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', data['daily_time']):
            raise ValueError('每日执行时间须为 HH:MM')
        if not isinstance(data['tasks'], list) or len(data['tasks']) > 16:
            raise ValueError('每日最多派发 16 项任务')
        seen, tasks = set(), []
        for number, task in enumerate(data['tasks'], 1):
            self._validate_template(number, task)
            key = digest([task['agent_id'], task['goal'].strip(), task['change_id']])
            if key in seen:
                raise ValueError('每日计划包含重复任务')
            seen.add(key)
            saved_task = {**task, 'goal': task['goal'].strip()}
            if 'weekdays' in task:
                saved_task['weekdays'] = sorted(task['weekdays'])
            if 'date_overrides' in task:
                saved_task['date_overrides'] = dict(sorted(task['date_overrides'].items()))
            tasks.append(saved_task)
        with self.store.transaction() as db:
            assert_workspace_active(db,self.app.tenant,self.app.workspace['id'])
            current = self.settings(db=db)
            if current['revision'] != data['revision']:
                raise ConfigConflict('每日计划已更新，请重新加载')
            if (any(len(t.get('weekdays', ALL_DAYS)) < 7 for t in current['tasks'])
                    and any('weekdays' not in t for t in tasks)):
                raise ConfigConflict('当前计划已设置重复日期，请刷新后明确选择每项任务的星期再保存')
            if (any(t.get('date_overrides') for t in current['tasks'])
                    and any('date_overrides' not in t for t in tasks)):
                raise ConfigConflict('当前计划有日期调整，请刷新后核对每项任务的日期安排再保存')
            # Compilation records receipts before the write lock. Recheck the
            # normalized templates and pinned skills in the committing snapshot.
            for number, task in enumerate(tasks, 1):
                self._validate_template(number, task, db=db)
            saved = {**data, 'revision': current['revision'] + 1, 'tasks': tasks}
            db.execute('INSERT OR REPLACE INTO workspace_schedules VALUES(?,?,?,?,?)', (*self.scope, canonical(saved), time.time()))
        return saved

    def plans(self, *, db=None, today=None):
        with self.store.read_snapshot(db) as db:
            rows = db.execute('''SELECT data FROM workspace_daily_plans WHERE tenant=? AND workspace=? AND principal=?
                AND (id IN (SELECT id FROM workspace_daily_plans WHERE tenant=? AND workspace=? AND principal=? ORDER BY day DESC LIMIT 60)
                     OR day=? OR json_extract(data,'$.dispatch.state') IN ('PENDING','FAILED')) ORDER BY day DESC''',
                              self.scope+self.scope+(today,)).fetchall()
            return self._with_run_status([json.loads(r[0]) for r in rows], db=db)

    def _with_run_status(self, plans, *, db=None):
        # The saved receipt describes the original execution. Keep historical
        # access rules and avoid reading full run records for every plan.
        items = [item for plan in plans for item in plan['items'] if item.get('run_id')]
        if not items:
            return plans
        ids = list(dict.fromkeys(item['run_id'] for item in items))
        statuses = {}
        with self.store.read_snapshot(db) as db:
            rows = db.execute("""SELECT id, json_extract(state,'$.status','$.task.project_id',
                '$.task.principal','$.snapshot.context_policy') FROM runs
                WHERE tenant_id=? AND id IN (SELECT value FROM json_each(?))""", (self.app.tenant, canonical(ids)))
            for identity, fields in rows:
                status, project, principal, policy = json.loads(fields)
                self.app.assert_run_access({'task': {'project_id': project, 'principal': principal},
                                            'snapshot': {'context_policy': policy}})
                statuses[identity] = status
        for item in items:
            item['run_status'] = statuses[item['run_id']]
        return plans

    def get(self, identity, *, db=None):
        with self.store.read_snapshot(db) as db:
            row = db.execute('SELECT data FROM workspace_daily_plans WHERE tenant=? AND workspace=? AND principal=? AND id=?',
                             (*self.scope, identifier(identity))).fetchone()
        if not row:
            raise KeyError('daily plan unavailable')
        return json.loads(row[0])

    def detail(self, identity, *, adjacent=False):
        with self.store.read_snapshot() as db:
            assert_workspace_active(db, self.app.tenant, self.app.workspace['id'])
            plan = self.get(identity, db=db)
            # Ordinary detail reads also verify saved plans against the original
            # receipt. Calendar neighbors are transient and must be opt-in.
            if adjacent:
                day = plan['day']
                plan['adjacent'] = daily_archive.adjacent_days(db, self.scope, [day])[day]
            return self._with_run_status([plan], db=db)[0]

    def archive(self, *, workspace_id=None, now=None, **options):
        with self.store.read_snapshot() as db:
            service = self._reader(db, workspace_id)
            config = service.settings(db=db)
            clock = time.time() if now is None else now
            today = datetime.fromtimestamp(clock, ZoneInfo(config['timezone'])).date().isoformat()
            return daily_archive.search(db, service.scope, today, config['revision'], **options)

    def overview(self, now=None):
        now = time.time() if now is None else now
        with self.store.read_snapshot() as db:
            assert_workspace_active(db, self.app.tenant, self.app.workspace['id'])
            config = self.settings(db=db)
            zone = ZoneInfo(config['timezone'])
            today = datetime.fromtimestamp(now, zone).date()
            plans = self.plans(db=db, today=today.isoformat())
            days = {today.isoformat(), *(plan['day'] for plan in plans)}
            neighbors = daily_archive.adjacent_days(db, self.scope, sorted(days))
            total = daily_archive.plan_count(db, self.scope)
            next_run, catch_up = self._next_run(db, config, today, zone, now)
        upcoming = []
        for offset in range(7):
            day = today + timedelta(days=offset)
            upcoming.append({'day': day.isoformat(), 'weekday': day.isoweekday(),
                             'template_numbers': _template_numbers(config, day)})
        return {'settings': config, 'plans': plans, 'today': today.isoformat(), 'upcoming': upcoming,
                'plan_count': total, 'adjacent_days': neighbors,
                'date_override_limit': DATE_OVERRIDE_LIMIT,
                'next_run_at': next_run,
                'catch_up_pending': catch_up, 'service_required': True}

    def _next_run(self, db, config, today, zone, now):
        if not config['enabled']:
            return None, False
        catch_up = False
        day = today
        # Date overrides are finite. After the last one, the weekly pattern
        # guarantees an occurrence even if every date in the preview was skipped.
        # A clock rollback can leave submitted dates beyond the history window.
        while True:
            due = _due(config, day, zone)
            if due is not None and self._can_schedule(db, day.isoformat(), config['revision']):
                if due > now:
                    return due, catch_up
                catch_up = True
            day += timedelta(days=1)

    def _can_schedule(self, db, day, revision):
        row = self._plan_on(db, day)
        if not row:
            return True
        plan = json.loads(row[0])
        if plan['schedule_revision'] == revision:
            return not _submitted(plan)
        # A later revision may replace a summary or preview without any runs.
        return not self._frozen(db, plan)

    def _plan_on(self, db, day):
        return db.execute('SELECT data FROM workspace_daily_plans WHERE tenant=? AND workspace=? AND principal=? AND day=?',
                          (*self.scope, day)).fetchone()

    def generate(self, now=None, *, expected_revision=None):
        now = time.time() if now is None else now
        with self.store.read_snapshot() as db:
            config = self.settings(db=db)
            _expect_revision(expected_revision, config['revision'], '计划配置已变化，请重新生成')
            local_day = datetime.fromtimestamp(now, ZoneInfo(config['timezone'])).date()
            day = local_day.isoformat()
            prior = self._plan_on(db, day)
            if prior:
                old_plan = json.loads(prior[0])
                if old_plan['schedule_revision'] == config['revision'] or self._frozen(db, old_plan):
                    return old_plan
        states=self.app.accessible_run_states(compact=True)
        states = [s for s in states if s['task']['project_id'] == self.app.workspace['project_id'] and s['task']['principal'] == self.app.principal]
        pending = [s for s in states if s['status'] not in TERMINAL]
        items = []
        for number in _template_numbers(config, local_day):
            # Freeze just this day's choices, not other dates on the calendar.
            task = {k: v for k, v in config['tasks'][number - 1].items() if k != 'date_overrides'}
            item = {'id': 'daily-task-' + str(number), 'task': task, 'status': 'READY',
                    'run_id': None, 'reason': None, 'agent_name': task['agent_id']}
            try:
                profile = self.validate_task(task)
                item['agent_name'] = profile['name']
                item['responsibilities'] = profile['definition']['responsibilities']
                matching = next((s for s in pending if _matches(task, s)), None)
                if matching:
                    item.update(status='SKIPPED', reason='同目标任务尚未结束，先处理原任务', existing_run_id=matching['run_id'])
            except (ValueError, KeyError, ConfigConflict) as exc:
                item.update(status='BLOCKED', reason=str(exc))
            items.append(item)
        ready = sum(i['status'] == 'READY' for i in items)
        waiting = [{'run_id': s['run_id'], 'goal': s['task']['goal'], 'status': s['status']} for s in pending]
        plan = {'id': 'daily-' + digest([*self.scope, day])[:24], 'day': day, 'timezone': config['timezone'],
                'schedule_revision': config['revision'], 'auto_start': config['auto_start'], 'status': 'PLANNED',
                'created_at': now, 'items': items, 'excluded_count': len(config['tasks']) - len(items), 'pending_runs': waiting,
                'summary': f'工作空间有 {len(pending)} 项未完成任务；今日可派发 {ready} 项，阻塞 {sum(i["status"] == "BLOCKED" for i in items)} 项，避免重复 {sum(i["status"] == "SKIPPED" for i in items)} 项。',
                'history_counts': {'total': len(states), 'pending': len(pending), 'succeeded': sum(s['status'] == 'SUCCEEDED' for s in states)},
                'error': None}
        adjustments = {'included': [], 'excluded': []}
        for number, task in enumerate(config['tasks'], 1):
            included = task.get('date_overrides', {}).get(day)
            if included is not None:
                adjustments['included' if included else 'excluded'].append(number)
        if any(adjustments.values()):
            plan['date_adjustments'] = adjustments
        with self.store.transaction() as db:
            assert_workspace_active(db,self.app.tenant,self.app.workspace['id'])
            if self.settings(db=db)['revision'] != config['revision']:
                raise ConfigConflict('生成期间计划配置已变化，请重新生成')
            # Rebuild an unsubmitted preview after editing settings; submitted plans stay frozen.
            current = self._plan_on(db, day)
            if current:
                existing = json.loads(current[0])
                if existing['schedule_revision'] == config['revision'] or self._frozen(db, existing):
                    return existing
            if prior and current:
                db.execute('DELETE FROM workspace_daily_plans WHERE tenant=? AND workspace=? AND principal=? AND day=? AND owner IS NULL AND data=?',
                           (*self.scope, day, prior[0]))
            db.execute('INSERT OR IGNORE INTO workspace_daily_plans VALUES(?,?,?,?,?,?,NULL,0,?)',
                       (*self.scope, day, plan['id'], canonical(plan), now))
        return self.get(plan['id'])

    def _run_id(self,plan,item):
        return 'run-daily-' + digest([*self.scope, plan['id'], item['id']])[:24]

    def _frozen(self,db,plan):
        if plan.get('dispatch',{}).get('state') in {'PENDING','FAILED'} or any(i.get('run_id') for i in plan['items']):return True
        # Older versions could crash after submitting a run but before recording
        # its ID in the plan. Such a plan must never acquire a different goal.
        ids=[self._run_id(plan,item) for item in plan['items']]
        return bool(ids and db.execute('SELECT 1 FROM runs WHERE tenant_id=? AND id IN ('+','.join('?' for _ in ids)+') LIMIT 1',
                                      (self.app.tenant,*ids)).fetchone())

    def _check_run(self,item,run):
        task=run['task'];profile=run['snapshot'].get('agent_profile',{})
        expected=item['task']
        if (task['project_id']!=self.app.workspace['project_id'] or task['principal']!=self.app.principal
            or task['goal']!=expected['goal'] or profile.get('id')!=expected['agent_id']
            or profile.get('revision')!=expected['agent_revision']
            or (expected.get('execution_mode')=='conversation')!=(task.get('execution_mode')=='conversation')
            or (expected.get('execution_mode')!='conversation' and task['change_id']!=expected['change_id'])):
            raise ConfigConflict('已保存的任务与计划模板不匹配，请查看原任务并人工处理，不能自动改写或重新创建')
        self.app.assert_run_access(run)

    def _reader(self, db, workspace_id):
        """Resolve even the default workspace in the same snapshot as the plans."""
        selected = self.app.workspace['id'] if workspace_id is None else workspace_id
        if selected:
            identifier(selected)
        workspace = db.execute('''SELECT id,project AS project_id FROM workspaces
            WHERE tenant=? AND deleted=0 AND (?='' OR id=?) ORDER BY created,id LIMIT 1''',
            (self.app.tenant, selected, selected)).fetchone()
        if not workspace:
            raise KeyError('workspace unavailable')
        # Application.scoped() initializes registry schemas on a new connection.
        app = copy(self.app)
        app.workspace = workspace
        app.agents = copy(app.agents)
        app.agents.workspace_id = workspace['id']
        return WorkspaceScheduler(app)

    def progress(self, identity, *, workspace_id=None):
        from .daily_progress import progress
        with self.store.read_snapshot() as db:
            service = self._reader(db, workspace_id)
            plan = service.get(identity, db=db)
            if plan['id'] != identity:
                raise KeyError('daily plan unavailable')
            return progress(service, db, plan)

    def report(self, *, start, end, workspace_id=None):
        from .daily_report import report, validate_dates
        validate_dates(start, end)
        with self.store.read_snapshot() as db:
            service = self._reader(db, workspace_id)
            return report(service, db, start, end)

    def preview(self, identity, *, workspace_id=None):
        with self.store.read_snapshot() as db:
            service = self._reader(db, workspace_id)
            plan = service.get(identity, db=db)
            if plan['id'] != identity:
                raise ConfigConflict('计划内容与编号不一致，请刷新后核对')
            result, _ = service._preview(db, plan, service.settings(db=db)['revision'])
            return result

    def _preview(self, db, plan, revision):
        result = {k: plan[k] for k in ('id', 'day', 'schedule_revision', 'auto_start')}
        dispatch_state = (plan.get('dispatch') or {}).get('state')
        result.update(settings_revision=revision, dispatch_state=dispatch_state, items=[])
        accepted = dispatch_state in ('PENDING', 'FAILED') or (plan.get('error') and self._frozen(db, plan))
        stale = revision != plan['schedule_revision'] and not accepted
        # One catalog read for all template checks, with the same effective
        # conversation statuses and ordering as a real dispatch.
        states = self.app.accessible_run_states(compact=True, db=db) if plan['items'] else ()
        runs = {s['run_id']: s for s in states if s['task']['project_id'] == self.app.workspace['project_id']
                and s['task']['principal'] == self.app.principal}
        pending = [s for s in runs.values() if s['status'] not in TERMINAL]
        # Keep the targets of earlier entries even when their runs have
        # already finished. Older dispatches may have stopped between items,
        # or just after committing a run but before recording its ID.
        targets = []
        reuse = {}
        for item in plan['items']:
            task = item['task']
            action, reason, run = self._preview_item(db, plan, item, runs, pending, targets, reuse, stale)
            if run:
                targets.append((item['id'], dict(run['task'], agent_id=task['agent_id']), run))
            result['items'].append({
                'id': item['id'], 'status': item['status'], 'agent_id': task['agent_id'],
                'agent_revision': task['agent_revision'], 'goal': task['goal'], 'action': action,
                'reason': reason, 'run_id': run['run_id'] if run else None, 'run_status': run['status'] if run else None,
            })
        return dict(result, preview_id=digest(result)), reuse

    def _preview_item(self, db, plan, item, runs, pending, targets, reuse, stale):
        task = item['task']
        # Dispatch never revisits these two persisted decisions, even if a
        # previously unfinished task has since finished or become inaccessible.
        if item['status'] == 'BLOCKED':
            return 'BLOCKED', item.get('reason') or '原计划已标记为受阻', None
        if item['status'] == 'SKIPPED':
            original = runs.get(item.get('existing_run_id'))
            return ('DUPLICATE', item.get('reason') or '原计划已跳过同目标任务',
                    original if original and _matches(task, original) else None)
        # A run can exist before its ID reaches the plan. Never disclose a
        # conflicting or inaccessible run, and never suggest creating it again.
        identity = self._run_id(plan, item)
        existing = runs.get(identity)
        if existing:
            try:
                self._check_run(item, existing)
            except ConfigConflict as exc:
                return 'BLOCKED', str(exc), None
            return 'EXISTING', '将沿用已创建的任务' if item['status'] == 'READY' else '', existing
        if (item.get('run_id') or item['status'] != 'READY'
                or db.execute('SELECT 1 FROM runs WHERE tenant_id=? AND id=?', (self.app.tenant, identity)).fetchone()):
            return 'BLOCKED', '无法核对原任务，请刷新后检查', None
        if stale:
            return 'BLOCKED', '计划设置已更新，请重新生成计划', None
        try:
            profile = self.validate_task(task, db=db)
        except ConfigConflict as exc:
            return 'BLOCKED', str(exc), None
        except (KeyError, TypeError, ValueError):
            # Validation details can contain private profile or tool options.
            return 'BLOCKED', '任务设置或智能体配置不可用，请检查原计划和智能体', None
        # New tasks appear before pre-existing pending runs in the catalog.
        # Conversation targets derive their business ID from the actual text,
        # which matters to a later legacy template for the same Agent.
        for prior_id, earlier, submitted in reversed(targets):
            if _same_target(task, earlier['agent_id'], earlier):
                number = prior_id.removeprefix('daily-task-')
                if submitted:
                    return 'DUPLICATE', f'与任务 {number} 目标相同，沿用已关联的任务', submitted
                reuse[item['id']] = prior_id
                return 'DUPLICATE', f'本计划的任务 {number} 将先创建同目标任务', None
        duplicate = next((s for s in pending if _matches(task, s)), None)
        if duplicate:
            return 'DUPLICATE', '同目标任务尚未结束，先处理原任务', duplicate
        if task.get('execution_mode') == 'conversation':
            task = dict(task, change_id=self.app.task_change_id(profile, task['goal'], identity))
        targets.append((item['id'], task, None))
        return 'CREATE', '', None

    @staticmethod
    def _accept_preview(plan, preview, reuse):
        # Persist exclusions in the claim itself. A fast auto-started task
        # might finish before its duplicate is visited, even without a restart.
        for item, row in zip(plan['items'], preview['items'], strict=True):
            if item['status'] != 'READY':
                continue
            if row['action'] == 'BLOCKED':
                item.update(status='BLOCKED', reason=row['reason'])
            elif row['action'] == 'EXISTING':
                item.update(status='DISPATCHED', run_id=row['run_id'], reason=None)
            elif row['action'] == 'DUPLICATE':
                item.update(status='SKIPPED', reason=row['reason'])
                if row['run_id']:
                    item.update(existing_run_id=row['run_id'], reason='已复用核对时的同目标任务')
                else:
                    item['reuse_item_id'] = reuse[item['id']]

    def _resolve_reuse(self, item, source):
        # The source was processed first. It may itself have matched a new
        # pending run, so check the actual target before linking to it.
        item.pop('reuse_item_id')
        run_id = source.get('run_id') or source.get('existing_run_id')
        if run_id:
            try:
                run = self.store.load(self.app.tenant, run_id)
            except KeyError:
                run = None
            if (run and run['task']['project_id'] == self.app.workspace['project_id']
                    and run['task']['principal'] == self.app.principal and _matches(item['task'], run)):
                number = source['id'].removeprefix('daily-task-')
                item.update(existing_run_id=run_id, reason=f'与任务 {number} 目标相同，已复用同一任务')
                return
        item.update(status='BLOCKED', reason='原任务未创建或无法核对，未另行派发')

    def dispatch(self, identity, *, recover=False, expected_revision=None, automatic=False, preview_id=None):
        # A short durable claim serializes dispatch across tabs, scheduler ticks and processes.
        owner = uuid4().hex
        with self.store.transaction() as db:
            assert_workspace_active(db,self.app.tenant,self.app.workspace['id'])
            row=db.execute('SELECT data FROM workspace_daily_plans WHERE tenant=? AND workspace=? AND principal=? AND id=?',(*self.scope,identifier(identity))).fetchone()
            if not row:raise KeyError('daily plan unavailable')
            plan=json.loads(row[0])
            _expect_revision(expected_revision, plan['schedule_revision'], '此计划已重新生成，请刷新并核对后再派发')
            if automatic and _submitted(plan):
                return plan
            revision = self.settings(db=db)['revision']
            accepted=plan.get('dispatch',{}).get('state') in {'PENDING','FAILED'} or (plan.get('error') and self._frozen(db,plan))
            if revision!=plan['schedule_revision'] and not accepted:
                raise ConfigConflict('配置已变化，此计划已冻结；请在下一日使用新配置，或先处理今日已派发任务')
            if recover and plan.get('dispatch',{}).get('state')!='PENDING':return plan
            if preview_id is not None:
                state = (plan.get('dispatch') or {}).get('state')
                if state in {'COMPLETE', 'PENDING'} or (state != 'FAILED' and
                        not any(item['status'] == 'READY' for item in plan['items'])):
                    raise ConfigConflict('当前计划仅供核对，无需再次派发')
            # A timer, recovery tick or older client has no preview token.
            # Freeze the same exclusions in the claim before the first task
            # can run. Polling a fully linked plan needs no new catalog scan.
            if preview_id is not None or any(item['status'] == 'READY' for item in plan['items']):
                preview, reuse = self._preview(db, plan, revision)
                if preview_id is not None and preview['preview_id'] != preview_id:
                    raise ConfigConflict('派发前核对结果已变化，请重新查看计划并确认')
                self._accept_preview(plan, preview, reuse)
            changed = db.execute('UPDATE workspace_daily_plans SET owner=?,lease_until=? WHERE tenant=? AND workspace=? AND principal=? AND id=? AND (owner IS NULL OR lease_until<?)',
                                 (owner, time.time() + 120, *self.scope, identity, time.time())).rowcount
            if not changed:
                raise ConfigConflict('每日计划正在派发，请稍后刷新')
            plan['dispatch']={**plan.get('dispatch',{}),'state':'PENDING','requested_at':plan.get('dispatch',{}).get('requested_at',time.time())}
            plan['error']=None
            db.execute('UPDATE workspace_daily_plans SET data=? WHERE tenant=? AND id=?',(canonical(plan),self.app.tenant,identity))
        try:
            pending=False;queued=False
            by_id = {item['id']: item for item in plan['items']}
            for item in plan['items']:
                if item.get('reuse_item_id'):
                    self._resolve_reuse(item, by_id[item['reuse_item_id']])
                if item['status'] in ('SKIPPED', 'BLOCKED'):
                    continue
                self._save_claim(plan,owner)
                run_id = self._run_id(plan,item)
                # A crash after submission but before linking recovers this exact run.
                try:
                    existing = self.store.load(self.app.tenant, run_id)
                    self._check_run(item,existing)
                    item.update(run_id=run_id, status='DISPATCHED', reason=None)
                except KeyError:
                    if item.get('run_id'):
                        raise
                    try:
                        self.validate_task(item['task'])
                        # Recheck after preview: a manual task may have appeared in the meantime.
                        pending_states=self.app.accessible_run_states(compact=True)
                        matching = next((s for s in pending_states if s['status'] not in TERMINAL and
                                         s['task']['project_id'] == self.app.workspace['project_id'] and
                                         s['task']['principal'] == self.app.principal and
                                         _matches(item['task'], s)), None)
                        if matching:
                            item.update(status='SKIPPED', reason='同目标任务尚未结束，先处理原任务', existing_run_id=matching['run_id'])
                            self._save_claim(plan, owner)
                            continue
                        if item['task'].get('execution_mode')=='conversation':
                            self.app.start_task({k:item['task'][k] for k in ('goal','agent_id','agent_revision')}|{'request_id':run_id},run_id=run_id,start=False)
                        else:
                            task = {key: item['task'][key] for key in TASK_FIELDS}
                            self.app.create({**task, 'start': False}, run_id=run_id)
                        item.update(run_id=run_id, status='DISPATCHED', reason=None)
                    except (ValueError, KeyError, ConfigConflict) as exc:
                        item.update(status='BLOCKED', reason=str(exc))
                self._save_claim(plan, owner)
                if item.get('run_id') and plan['auto_start']:
                    state = self.store.load(self.app.tenant, run_id)
                    cancellation=self.store.cancellation(self.app.tenant,run_id)
                    if cancellation and cancellation['pending']:continue
                    # Never silently resume an authorization/input wait or a failed job.
                    if state['status'] in AUTO_START:
                        pending=True
                        job=self.app.job(run_id) or {}
                        if recover and (state.get('interruption') or job.get('state') in {'ERROR','CRASHED'}):
                            raise RuntimeError('任务工作进程已中断，请检查原任务后重试派发；已保存的任务会继续复用')
                        if not self.app.lease(run_id)['active'] and not job.get('active'):
                            try:
                                if recover:self.app.schedule(run_id,automatic=True)
                                else:self.app.schedule(run_id)
                            except Exception as exc:
                                if getattr(exc,'status',None) not in {409,429,503}:raise
                                queued=True
            plan['status'] = 'QUEUED' if queued else 'PARTIAL' if any(i['status'] == 'BLOCKED' for i in plan['items']) else 'DISPATCHED'
            plan['dispatch']['state']='PENDING' if pending else 'COMPLETE'
            plan['error'] = None
            self._save_claim(plan, owner)
        except Exception as exc:
            plan['error'] = str(exc)[:300]
            plan['dispatch'].update(state='FAILED',failed_at=time.time(),last_error=plan['error'])
            self._save_claim(plan, owner)
            raise
        finally:
            with self.store.transaction() as db:
                db.execute('UPDATE workspace_daily_plans SET owner=NULL,lease_until=0 WHERE tenant=? AND id=? AND owner=?',
                           (self.app.tenant, identity, owner))
        return self.get(identity)

    def _save_claim(self, plan, owner):
        with self.store.transaction() as db:
            if not db.execute('UPDATE workspace_daily_plans SET data=?,lease_until=? WHERE tenant=? AND id=? AND owner=? AND lease_until>?',
                              (canonical(plan), time.time() + 120, self.app.tenant, plan['id'], owner, time.time())).rowcount:
                raise ConfigConflict('每日计划派发租约已变化，请刷新后恢复')


def tick(app, now=None):
    """Only today's occurrence catches up. Missed days never produce a task storm."""
    if app.closed:return
    now = time.time() if now is None else now
    with app.runtime().store.connect() as db:
        pending=db.execute('''SELECT workspace,id,json_extract(data,'$.schedule_revision') AS revision
            FROM workspace_daily_plans WHERE tenant=? AND principal=?
            AND json_extract(data,'$.dispatch.state')='PENDING' ORDER BY created,id''',(app.tenant,app.principal)).fetchall()
        rows = db.execute('SELECT workspace,data FROM workspace_schedules WHERE tenant=? AND principal=?', (app.tenant, app.principal)).fetchall()
    # Accepted work survives a midnight, disabling future occurrences, and a
    # configuration change. This never creates an occurrence for a missed day.
    for row in pending:
        if app.closed:return
        try:
            service = WorkspaceScheduler(app.scoped(row['workspace']))
            service.dispatch(row['id'], recover=True, expected_revision=row['revision'])
        except (KeyError,ConfigConflict):continue
        except Exception:logging.getLogger(__name__).exception('Daily workspace recovery failed for %s',row['workspace'])
    for row in rows:
        if app.closed:return
        config = json.loads(row['data'])
        if not config['enabled']:
            continue
        try:
            zone = ZoneInfo(config['timezone'])
            day = datetime.fromtimestamp(now, zone).date()
            due = _due(config, day, zone)
            if due is None or now < due:
                continue
            scoped = app.scoped(row['workspace'])
            service = WorkspaceScheduler(scoped)
            plan = service.generate(now, expected_revision=config['revision'])
            if plan['schedule_revision'] == config['revision'] and not _submitted(plan):
                service.dispatch(plan['id'], expected_revision=config['revision'], automatic=True)
        except (KeyError, ConfigConflict):
            continue
        except Exception:
            logging.getLogger(__name__).exception('Daily workspace dispatch failed for %s', row['workspace'])
