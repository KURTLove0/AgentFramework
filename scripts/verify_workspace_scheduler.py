"""Weekly schedules and one-off date adjustments in disposable mock workspaces."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
import sys
import tempfile
from threading import Event
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.backups import create_backup, restore_backup
from agent_framework.definitions import default_definition
from agent_framework.runtime_config import ConfigConflict
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler, tick


NEW_YORK = 'America/New_York'
ALL_DAYS = [1, 2, 3, 4, 5, 6, 7]


def at(local, zone='Asia/Shanghai', *, fold=0):
    return datetime.fromisoformat(local).replace(tzinfo=ZoneInfo(zone), fold=fold).timestamp()


class WorkspaceSchedulerTests(unittest.TestCase):
    def setUp(self):
        # tick logs unexpected exceptions and proceeds to the next workspace.
        self.enterContext(self.assertNoLogs('agent_framework.workspace_scheduler', level='ERROR'))
        directory = tempfile.TemporaryDirectory(prefix='agent-weekly-')
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.app = self.application()
        self.service = WorkspaceScheduler(self.app)
        self.agent = self.profile('general-assistant@1.0.0')

    def application(self, directory=None, **kwargs):
        app = Application(directory or self.root / 'data', **kwargs)
        self.addCleanup(app.close)
        return app

    def profile(self, domain):
        return self.app.save_agent({
            'name': domain.split('@')[0], 'revision': 0, 'description': '临时测试',
            'runtime': 'mock', 'model': '', 'options': {}, 'prompt': '核对材料',
            'skills': [], 'mcp_servers': [], 'definition': default_definition(domain_ref=domain),
        })

    def task(self, number=1, **options):
        return {'agent_id': self.agent['id'], 'agent_revision': self.agent['revision'],
                'goal': f'核对材料 {number}', 'change_id': f'weekly-{number}',
                'execution_mode': 'conversation', 'grant': False, 'consent': False,
                'mcp_consent': False, **options}

    def save(self, *tasks, **options):
        return self.service.save({**self.service.settings(), 'enabled': True,
                                  'tasks': list(tasks), **options})

    def test_weekdays_are_strict_sorted_and_validated_before_writing(self):
        saved = self.save(self.task(weekdays=[7, 1, 3]))
        self.assertEqual(saved['tasks'][0]['weekdays'], [1, 3, 7])
        for invalid in (None, [], '1', 1, {'1': True}, [True], [1.0], ['1'], [[1]],
                        [None], [0], [8], [1, 1], [3, 4, 3], [*ALL_DAYS, 1]):
            with self.subTest(weekdays=invalid):
                with self.assertRaises(ValueError):
                    self.save(self.task(weekdays=[1]), self.task(2, weekdays=invalid))
                self.assertEqual(self.service.settings(), saved)

    def test_legacy_client_cannot_reset_limits_by_omitting_weekdays(self):
        # A pre-weekly client may submit a new array, even with the current revision.
        self.save(self.task())
        saved = self.save(self.task(weekdays=[7]), self.task(2, weekdays=ALL_DAYS))
        for tasks in ([self.task()], [self.task(weekdays=[7]), self.task(2)]):
            with self.assertRaises(ConfigConflict):
                self.save(*tasks)
            self.assertEqual(self.service.settings(), saved)
        reset = self.save(self.task(weekdays=ALL_DAYS))
        self.assertEqual(self.service.settings(), reset)
        self.save(self.task())
        self.save(self.task(weekdays=[1]))
        self.assertEqual(self.save()['tasks'], [])

    def test_date_overrides_require_exact_calendar_dates_and_booleans(self):
        saved = self.save(self.task(date_overrides={'2028-02-29': True, '2026-01-05': False}))
        self.assertEqual(self.service.overview(at('2026-01-05 19:00'))['date_override_limit'], 128)
        bad_dates = (None, 20260105, '', '2026-1-05', '2026-01-5', '2026-01-05\n',
                     '20260105', '2026-W02-1', '2026-01-05T12:00', '２０２６-01-05',
                     '0000-01-01', '2026-02-29', '2026-04-31', '2026-13-01', '2026-01-00')
        invalid = [None, [], 1, '2026-01-05', {'2026-01-05': True, 'bad': False}]
        invalid.extend({day: True} for day in bad_dates)
        invalid.extend({'2026-01-05': value} for value in (0, 1, 1.0, 'false', 'true', None, [], {}))
        for overrides in invalid:
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                self.save(self.task(date_overrides={}), self.task(2, date_overrides=overrides))
            self.assertEqual(self.service.settings(), saved)

    def test_date_override_limit_is_per_template_and_next_run_can_be_years_away(self):
        # The first 128 Mondays are holidays. Neither seven days nor a year is a safe lookahead.
        first = date(2026, 1, 5)
        holidays = {(first + timedelta(weeks=n)).isoformat(): False for n in range(128)}
        regular = (first + timedelta(weeks=128)).isoformat()
        saved = self.save(*(self.task(i, weekdays=[1], date_overrides=holidays) for i in (1, 2)))
        now = at('2026-01-05 10:00')
        overview = self.service.overview(now)
        self.assertFalse(overview['catch_up_pending'])
        self.assertEqual(overview['next_run_at'], at(regular + ' 09:00'))
        self.assertTrue(all(not day['template_numbers'] for day in overview['upcoming']))
        with self.assertRaises(ValueError):
            self.save(self.task(weekdays=[1], date_overrides={**holidays, regular: False}))
        self.assertEqual(self.service.settings(), saved)
        tick(self.app, now)
        tick(self.app, at(regular + ' 08:59'))
        self.assertEqual(self.service.plans(), [])
        tick(self.app, at(regular + ' 09:00'))
        plan, = self.service.plans()
        self.assertEqual(plan['day'], regular)
        self.assertNotIn('date_adjustments', plan)
        self.assertEqual(len(self.app.accessible_run_states()), 2)
        for item in plan['items']:
            self.assertNotIn('date_overrides', item['task'])

    def test_legacy_omission_cannot_clear_overrides_but_explicit_reset_can(self):
        old = self.save(self.task(weekdays=[1]))
        self.assertNotIn('date_overrides', old['tasks'][0])
        adjusted = self.task(weekdays=[1], date_overrides={'2026-01-05': False})
        second = self.task(2, weekdays=[2], date_overrides={})
        saved = self.save(adjusted, second)
        for first, last in ((old['tasks'][0], second), (adjusted, self.task(2, weekdays=[2]))):
            with self.assertRaises(ConfigConflict):
                self.save(first, last)
            self.assertEqual(self.service.settings(), saved)
        reset = self.save(self.task(weekdays=[1], date_overrides={}), second)
        self.assertEqual(reset['tasks'][0]['date_overrides'], {})
        with self.assertRaises(ConfigConflict):
            self.service.save(saved)
        self.assertEqual(self.service.overview(at('2026-01-05 09:00'))['upcoming'][0]['template_numbers'], [1])
        self.save(*old['tasks'])
        self.save(adjusted)
        self.assertEqual(self.save()['tasks'], [])

    def test_local_adjustments_take_precedence_even_when_weekdays_change(self):
        # Sunday evening in New York is already Monday in UTC.
        now = at('2026-01-05 02:00', 'UTC')
        sunday, monday = '2026-01-04', '2026-01-05'
        tasks = [self.task(1, weekdays=[7], date_overrides={sunday: False, monday: True}),
                 self.task(2, weekdays=[1], date_overrides={sunday: True, monday: False}),
                 self.task(3, weekdays=[7], date_overrides={sunday: True}),
                 self.task(4, weekdays=[1], date_overrides={sunday: False}),
                 self.task(5)]
        self.save(*tasks, timezone=NEW_YORK, enabled=False)
        tick(self.app, now)
        view = self.service.overview(now)
        self.assertIsNone(view['next_run_at'])
        self.assertFalse(view['catch_up_pending'])
        self.assertEqual(view['plans'], [])
        self.assertEqual(view['upcoming'][0], {'day': sunday, 'weekday': 7, 'template_numbers': [2, 3, 5]})
        self.assertEqual(view['upcoming'][1], {'day': monday, 'weekday': 1, 'template_numbers': [1, 4, 5]})
        plan = self.service.generate(now)
        self.assertEqual(plan['date_adjustments'], {'included': [2, 3], 'excluded': [1, 4]})
        self.assertEqual(plan['excluded_count'], 2)
        self.assertEqual([item['id'] for item in plan['items']], ['daily-task-2', 'daily-task-3', 'daily-task-5'])
        for item in plan['items']:
            self.assertNotIn('date_overrides', item['task'])
        # Two entries agreed with the old weekly rule. Both choices are still explicit.
        tasks[2]['weekdays'], tasks[3]['weekdays'] = [1], [7]
        tasks[4].update(weekdays=ALL_DAYS, date_overrides={})
        self.save(*tasks, timezone=NEW_YORK, enabled=False)
        current = self.service.generate(now)
        self.assertEqual(current['date_adjustments'], plan['date_adjustments'])
        self.assertEqual([i['id'] for i in current['items']], [i['id'] for i in plan['items']])
        self.save(*tasks, timezone='UTC', enabled=False)
        local = self.service.generate(now)
        self.assertEqual(local['day'], monday)
        self.assertEqual(local['date_adjustments'], {'included': [1], 'excluded': [2]})
        self.assertEqual([i['id'] for i in local['items']], ['daily-task-1', 'daily-task-3', 'daily-task-5'])
        self.assertEqual(self.app.accessible_run_states(), [])

    def test_makeup_day_handles_dst_and_restored_calendar_without_leaking_future_rules(self):
        # A weekend shift replaces Monday for both kinds of task. 02:30 is absent that Sunday.
        overrides = {'2026-03-08': True, '2026-03-09': False}
        agent = self.profile('change-assessment@2.0.0')
        business = self.task(2, agent_id=agent['id'], agent_revision=agent['revision'],
                             weekdays=[1], date_overrides=overrides)
        del business['execution_mode']
        saved = self.save(self.task(weekdays=[1], date_overrides=overrides), business,
                          timezone=NEW_YORK, daily_time='02:30')
        due = at('2026-03-08 03:00', NEW_YORK)
        self.assertEqual(self.service.overview(due - 1)['next_run_at'], due)
        tick(self.app, due - 1)
        self.assertEqual(self.service.plans(), [])
        self.assertTrue(self.service.overview(due)['catch_up_pending'])
        with patch.object(Application, 'start_task', autospec=True, side_effect=Application.start_task) as start, \
                patch.object(Application, 'create', autospec=True, side_effect=Application.create) as create:
            tick(self.app, due)
        for submit in (start, create):
            submit.assert_called_once()
            self.assertNotIn('date_overrides', submit.call_args.args[1])
            self.assertNotIn('date_adjustments', submit.call_args.args[1])
        plan, = self.service.plans()
        self.assertEqual(plan['date_adjustments'], {'included': [1, 2], 'excluded': []})
        self.assertEqual([i['status'] for i in plan['items']], ['DISPATCHED', 'DISPATCHED'])
        backup, restored = self.root / 'adjusted.zip', self.root / 'restored'
        create_backup(self.app.data_dir, backup)
        restore_backup(backup, restored)
        other = self.application(restored)
        service = WorkspaceScheduler(other)
        self.assertEqual(service.settings(), saved)
        tick(other, due + 60)
        holiday = at('2026-03-09 22:00', NEW_YORK)
        tick(other, holiday)
        self.assertEqual(service.plans(), [plan])
        self.assertEqual(service.overview(holiday)['next_run_at'], at('2026-03-16 02:30', NEW_YORK))
        summary = service.generate(holiday)
        self.assertEqual(summary['date_adjustments'], {'included': [], 'excluded': [1, 2]})
        self.assertEqual(summary['items'], [])
        self.assertCountEqual([row['run_id'] for row in summary['pending_runs']],
                              [item['run_id'] for item in plan['items']])

    def test_overrides_can_replace_a_preview_but_cannot_rewrite_a_dispatched_plan(self):
        now = at('2026-01-05 12:00')
        day = '2026-01-05'
        self.save(self.task(weekdays=[1]))
        old = self.service.generate(now)
        self.save(self.task(weekdays=[1], date_overrides={day: False}))
        tick(self.app, now)
        self.assertEqual(self.service.get(old['id']), old)
        with self.assertRaises(ConfigConflict):
            self.service.dispatch(old['id'], expected_revision=old['schedule_revision'])
        empty = self.service.generate(now)
        self.assertEqual(empty['items'], [])
        self.assertEqual(empty['id'], old['id'])
        self.assertEqual(empty['date_adjustments'], {'included': [], 'excluded': [1]})
        self.save(self.task(weekdays=[1], date_overrides={day: False}),
                  self.task(2, weekdays=[6], date_overrides={day: True}))
        self.assertTrue(self.service.overview(now)['catch_up_pending'])
        tick(self.app, now)
        accepted = self.service.get(old['id'])
        self.assertEqual(accepted['date_adjustments'], {'included': [2], 'excluded': [1]})
        item, = accepted['items']
        self.assertEqual((item['id'], item['status']), ('daily-task-2', 'DISPATCHED'))
        self.save(self.task(weekdays=[1], date_overrides={}),
                  self.task(2, weekdays=[6], date_overrides={}))
        current = self.service.overview(now)
        self.assertEqual(current['upcoming'][0]['template_numbers'], [1])
        self.assertFalse(current['catch_up_pending'])
        self.assertEqual(current['next_run_at'], at('2026-01-10 09:00'))
        self.assertEqual(self.service.generate(now), accepted)
        tick(self.app, now + 60)
        self.assertEqual(self.service.get(old['id']), accepted)
        run, = self.app.accessible_run_states()
        self.assertEqual(run['run_id'], item['run_id'])

    def test_date_change_during_generation_invalidates_the_whole_preview(self):
        now = at('2026-01-05 10:00')
        self.save(self.task(weekdays=[7], date_overrides={'2026-01-05': True}))
        other = WorkspaceScheduler(self.application())
        read = self.app.accessible_run_states

        def change_during_read(*args, **kwargs):
            other.save({**other.settings(), 'tasks': [self.task(weekdays=[7], date_overrides={})]})
            return read(*args, **kwargs)

        with patch.object(self.app, 'accessible_run_states', side_effect=change_during_read):
            with self.assertRaises(ConfigConflict):
                self.service.generate(now)
        tick(self.app, now)
        self.assertEqual(self.service.plans(), [])
        self.assertEqual(self.app.accessible_run_states(), [])
        self.assertEqual(self.service.overview(now)['next_run_at'], at('2026-01-11 09:00'))

    def test_accepted_makeup_task_recovers_across_a_holiday_after_its_override_is_removed(self):
        sunday, monday = '2026-01-04', '2026-01-05'
        self.save(self.task(weekdays=[1], date_overrides={sunday: True, monday: False}), auto_start=True)
        with patch.object(self.app, 'schedule') as start:
            tick(self.app, at(sunday + ' 23:59'))
            original, = self.service.plans()
            run_id = original['items'][0]['run_id']
            start.assert_called_once_with(run_id)
            self.assertEqual(original['dispatch']['state'], 'PENDING')
        # Removing Sunday's exception and turning off automatic starts cannot cancel the accepted run.
        self.save(self.task(weekdays=[1], date_overrides={monday: False}), auto_start=False)
        self.app.close()
        other = self.application()
        holiday = at(monday + ' 10:00')
        with patch.object(other, 'schedule') as resume:
            tick(other, holiday)
            resume.assert_called_once_with(run_id, automatic=True)
            self.assertEqual(other.runtime().run(run_id, other.tenant)['status'], 'SUCCEEDED')
            tick(other, holiday + 1)
            resume.assert_called_once()
        completed, = WorkspaceScheduler(other).plans()
        self.assertEqual(completed['id'], original['id'])
        self.assertEqual(completed['date_adjustments'], {'included': [1], 'excluded': []})
        self.assertEqual(completed['schedule_revision'], original['schedule_revision'])
        self.assertEqual(completed['dispatch']['state'], 'COMPLETE')
        self.assertEqual(completed['items'][0]['run_status'], 'SUCCEEDED')

    def test_override_does_not_bypass_agent_validation_or_duplicate_pending_work(self):
        self.save(self.task(weekdays=[1], date_overrides={'2026-01-06': True, '2026-01-07': True}))
        tick(self.app, at('2026-01-05 09:00'))
        original, = self.app.accessible_run_states()
        tick(self.app, at('2026-01-06 09:00'))
        reused = self.service.plans()[0]['items'][0]
        self.assertEqual((reused['status'], reused['existing_run_id']), ('SKIPPED', original['run_id']))
        wednesday = at('2026-01-07 09:00')
        self.app.agents.archive(self.agent['id'], self.agent['revision'])
        tick(self.app, wednesday)
        blocked = self.service.plans()[0]
        self.assertEqual(blocked['date_adjustments'], {'included': [1], 'excluded': []})
        self.assertEqual(blocked['items'][0]['status'], 'BLOCKED')
        self.assertEqual(len(self.app.accessible_run_states()), 1)

    def test_adjustments_and_dispatch_are_private_to_the_schedule_owner(self):
        now = at('2026-01-05 10:00')
        self.save(self.task(weekdays=[7], date_overrides={'2026-01-05': True}))
        other = self.application(principal='other')
        tick(other, now)
        self.assertEqual(self.service.plans(), [])
        tick(self.app, now)
        plan, = self.service.plans()
        space = self.app.workspaces.save({'name': '另一空间', 'business': '测试',
                                          'scenario': '隔离', 'description': '', 'revision': 0})
        for app in (other, self.application(tenant='other'), self.app.scoped(space['id'])):
            service = WorkspaceScheduler(app)
            view = service.overview(now)
            self.assertEqual(view['settings']['tasks'], [])
            self.assertEqual(view['plans'], [])
            with self.assertRaises(KeyError):
                service.detail(plan['id'])
            with self.assertRaises(KeyError):
                service.dispatch(plan['id'], expected_revision=plan['schedule_revision'])

    def test_local_week_matches_previews_and_preserves_template_numbers(self):
        # Monday in Shanghai still falls on Sunday in UTC.
        now = at('2026-01-04 16:05', 'UTC')
        self.save(*(self.task(i, weekdays=[i]) for i in ALL_DAYS), self.task(8), enabled=False)
        preview = self.service.overview(now)
        self.assertEqual(preview['today'], '2026-01-05')
        self.assertIsNone(preview['next_run_at'])
        self.assertFalse(preview['catch_up_pending'])
        self.assertEqual(self.service.plans(), [])
        self.assertEqual(len(preview['upcoming']), 7)
        for weekday, entry in enumerate(preview['upcoming'], 1):
            day = f'2026-01-{weekday + 4:02}'
            self.assertEqual(entry, {'day': day, 'weekday': weekday, 'template_numbers': [weekday, 8]})
            plan = self.service.generate(at(day + ' 21:00'))
            self.assertEqual(plan['day'], day)
            self.assertEqual(plan['excluded_count'], 6)
            self.assertEqual([item['id'] for item in plan['items']], [f'daily-task-{weekday}', 'daily-task-8'])
            self.assertEqual([item['status'] for item in plan['items']], ['READY', 'READY'])

    def test_local_dispatch_and_backup_keep_legacy_business_templates_compatible(self):
        agent = self.profile('change-assessment@2.0.0')
        business = self.task(2, agent_id=agent['id'], agent_revision=agent['revision'], weekdays=[7])
        del business['execution_mode']
        saved = self.save(self.task(weekdays=[1]), business, timezone=NEW_YORK, daily_time='21:00')
        now = at('2026-01-05 02:00', 'UTC')  # Sunday evening in New York
        with patch.object(Application, 'create', autospec=True, side_effect=Application.create) as create:
            tick(self.app, now)
        create.assert_called_once()
        self.assertNotIn('weekdays', create.call_args.args[1])
        plan, = self.service.plans()
        self.assertEqual(plan['day'], '2026-01-04')
        item, = plan['items']
        self.assertEqual((item['id'], item['run_status']), ('daily-task-2', 'CREATED'))
        run, = self.app.accessible_run_states()
        self.assertEqual(run['task']['change_id'], business['change_id'])
        backup, restored = self.root / 'workspace.zip', self.root / 'restored'
        create_backup(self.app.data_dir, backup)
        restore_backup(backup, restored)
        other = self.application(restored)
        tick(other, now + 30)
        service = WorkspaceScheduler(other)
        self.assertEqual(service.settings(), saved)
        self.assertEqual(service.plans(), [plan])
        self.assertEqual(service.overview(now)['next_run_at'], at('2026-01-05 21:00', NEW_YORK))

    def test_manual_preview_remains_due_then_catches_up_once(self):
        self.save(self.task(weekdays=[1]))
        due = at('2026-01-05 09:00')
        plan = self.service.generate(due - 120)
        tick(self.app, due - 1)
        self.assertEqual(self.service.get(plan['id']), plan)
        self.assertEqual(self.service.overview(due - 1)['next_run_at'], due)
        late = at('2026-01-05 23:59')
        preview = self.service.overview(late)
        self.assertTrue(preview['catch_up_pending'])
        self.assertEqual(preview['next_run_at'], at('2026-01-12 09:00'))
        tick(self.app, late)
        tick(self.app, late + 1)
        dispatched, = self.service.plans()
        self.assertEqual(dispatched['id'], plan['id'])
        self.assertEqual(dispatched['dispatch']['state'], 'COMPLETE')
        self.assertFalse(self.service.overview(late)['catch_up_pending'])
        run, = self.app.accessible_run_states()
        self.assertEqual(run['run_id'], dispatched['items'][0]['run_id'])

    def test_off_day_manual_summary_includes_pending_work_without_backfill(self):
        self.save(self.task(weekdays=[1]))
        tick(self.app, at('2026-01-05 09:00'))
        run, = self.app.accessible_run_states()
        sunday = at('2026-01-25 23:59')
        tick(self.app, sunday)
        overview = self.service.overview(sunday)
        self.assertFalse(overview['catch_up_pending'])
        self.assertEqual(overview['next_run_at'], at('2026-01-26 09:00'))
        self.assertEqual([p['day'] for p in overview['plans']], ['2026-01-05'])
        summary = self.service.generate(sunday)
        self.assertEqual(summary['items'], [])
        self.assertEqual(summary['excluded_count'], 1)
        self.assertEqual([p['run_id'] for p in summary['pending_runs']], [run['run_id']])
        tick(self.app, sunday + 1)
        self.assertEqual(self.service.get(summary['id']), summary)
        self.assertEqual(len(self.app.accessible_run_states()), 1)

    def test_no_templates_still_generates_a_daily_summary(self):
        self.save()
        due = at('2026-01-11 09:00')
        self.assertTrue(self.service.overview(due)['catch_up_pending'])
        tick(self.app, due)
        summary, = self.service.plans()
        self.assertEqual(summary['items'], [])
        self.assertEqual(summary['excluded_count'], 0)
        self.assertFalse(self.service.overview(due)['catch_up_pending'])
        self.assertEqual(self.service.overview(due)['next_run_at'], at('2026-01-12 09:00'))
        self.assertEqual(self.app.accessible_run_states(), [])

    def test_pending_goal_skipped_until_completed_and_empty_dispatch_can_be_replanned(self):
        self.save(self.task(weekdays=[1]))
        tick(self.app, at('2026-01-05 09:00'))
        original, = self.app.accessible_run_states()
        monday = at('2026-01-12 09:00')
        tick(self.app, monday)
        skipped = self.service.plans()[0]
        item, = skipped['items']
        self.assertEqual((item['status'], item['existing_run_id']), ('SKIPPED', original['run_id']))
        self.assertFalse(self.service.overview(monday)['catch_up_pending'])
        self.assertEqual(self.app.runtime().run(original['run_id'], self.app.tenant)['status'], 'SUCCEEDED')
        tick(self.app, monday + 1)
        self.assertEqual(self.service.plans()[0], skipped)
        self.save(self.task(weekdays=[1, 3]))
        self.assertTrue(self.service.overview(monday + 2)['catch_up_pending'])
        tick(self.app, monday + 2)
        replacement = self.service.plans()[0]
        self.assertEqual(replacement['id'], skipped['id'])
        self.assertEqual(replacement['items'][0]['status'], 'DISPATCHED')
        self.assertNotEqual(replacement['items'][0]['run_id'], original['run_id'])

    def test_clock_rollback_respects_submissions_even_outside_recent_history(self):
        self.save()
        first = at('2026-01-01 09:00')
        for offset in range(61):
            tick(self.app, first + offset * 86400)
        overview = self.service.overview(first)
        self.assertIn('2026-01-01', [p['day'] for p in overview['plans']])
        self.assertFalse(overview['catch_up_pending'])
        self.assertEqual(overview['next_run_at'], at('2026-03-03 09:00'))

    def test_spring_gap_uses_first_valid_local_minute(self):
        self.save(self.task(weekdays=[7]), timezone=NEW_YORK, daily_time='02:30')
        due = at('2026-03-08 03:00', NEW_YORK)
        self.assertEqual(self.service.overview(due - 1)['next_run_at'], due)
        tick(self.app, due - 1)
        self.assertEqual(self.service.plans(), [])
        self.assertTrue(self.service.overview(due)['catch_up_pending'])
        tick(self.app, due)
        plan, = self.service.plans()
        self.assertEqual(plan['day'], '2026-03-08')
        self.assertEqual(self.service.overview(due)['next_run_at'], at('2026-03-15 02:30', NEW_YORK))

    def test_fall_overlap_resumes_during_second_hour_without_double_dispatch(self):
        self.save(self.task(weekdays=[7]), timezone=NEW_YORK, daily_time='01:30')
        first = at('2026-11-01 01:30', NEW_YORK)
        resumed = at('2026-11-01 01:01', NEW_YORK, fold=1)
        self.assertEqual(self.service.overview(first - 1)['next_run_at'], first)
        self.assertTrue(self.service.overview(resumed)['catch_up_pending'])
        tick(self.app, resumed)
        plan, = self.service.plans()
        self.assertEqual(plan['items'][0]['status'], 'DISPATCHED')
        tick(self.app, at('2026-11-01 01:30', NEW_YORK, fold=1))
        self.assertEqual(self.service.plans(), [plan])
        self.assertEqual(self.service.overview(resumed)['next_run_at'], at('2026-11-08 01:30', NEW_YORK))

    def test_old_config_and_plan_dispatch_without_weekdays_or_revision_parameter(self):
        self.save(self.task())
        now = at('2026-01-11 09:00')
        preview = self.service.generate(now)
        with self.app.control_store.transaction() as db:
            db.execute("UPDATE workspace_daily_plans SET data=json_remove(data,'$.excluded_count')")
        app = self.application()
        service = WorkspaceScheduler(app)
        self.assertEqual([entry['template_numbers'] for entry in service.overview(now)['upcoming']], [[1]] * 7)
        plan = service.dispatch(preview['id'])
        self.assertEqual(plan['items'][0]['status'], 'DISPATCHED')
        # Even older plans contain a run but no dispatch receipt.
        with app.control_store.transaction() as db:
            db.execute("UPDATE workspace_daily_plans SET data=json_remove(data,'$.dispatch')")
        frozen = service.get(plan['id'])
        self.assertFalse(service.overview(now)['catch_up_pending'])
        tick(app, now)
        self.assertEqual(service.get(plan['id']), frozen)

    def test_replaced_preview_rejects_old_revision_even_when_id_is_reused(self):
        self.save(self.task(weekdays=[1]))
        now = at('2026-01-05 07:00')
        old = self.service.generate(now)
        for invalid in (True, 1.0, '1', -1):
            with self.subTest(revision=invalid), self.assertRaises(ValueError):
                self.service.dispatch(old['id'], expected_revision=invalid)
        self.save(self.task(2, weekdays=[1]))
        with self.assertRaises(ConfigConflict):
            self.service.dispatch(old['id'], expected_revision=old['schedule_revision'])
        new = self.service.generate(now)
        self.assertEqual(old['id'], new['id'])
        self.assertNotEqual(old['schedule_revision'], new['schedule_revision'])
        with self.assertRaises(ConfigConflict):
            self.service.dispatch(old['id'], expected_revision=old['schedule_revision'])
        self.assertEqual(self.service.get(new['id']), new)
        self.assertEqual(self.app.accessible_run_states(), [])
        accepted = self.service.dispatch(new['id'], expected_revision=new['schedule_revision'])
        self.save(self.task(3, weekdays=[1]))
        self.assertEqual(self.service.generate(now), accepted)
        self.assertEqual(self.service.overview(now)['next_run_at'], at('2026-01-12 09:00'))
        tick(self.app, now + 7200)
        self.assertEqual(self.service.get(new['id']), accepted)
        run, = self.app.accessible_run_states()
        self.assertEqual(run['task']['goal'], self.task(2)['goal'])

    def test_tick_discards_stale_settings_before_generating_an_off_day(self):
        self.save(self.task(weekdays=[1]))
        generate = WorkspaceScheduler.generate

        def change_day(service, now, **kwargs):
            self.save(self.task(weekdays=[2]))
            return generate(service, now, **kwargs)

        with patch.object(WorkspaceScheduler, 'generate', change_day):
            tick(self.app, at('2026-01-05 09:00'))
        self.assertEqual(self.service.settings()['tasks'][0]['weekdays'], [2])
        self.assertEqual(self.service.plans(), [])

    def test_tick_cannot_submit_another_tabs_replacement(self):
        self.save(self.task(weekdays=[1]))
        now = at('2026-01-05 10:00')
        dispatch = WorkspaceScheduler.dispatch

        def replace_then_dispatch(service, identity, **kwargs):
            self.save(self.task(2, weekdays=[1]))
            self.service.generate(now)
            return dispatch(service, identity, **kwargs)

        with patch.object(WorkspaceScheduler, 'dispatch', replace_then_dispatch):
            tick(self.app, now)
        preview, = self.service.plans()
        self.assertEqual(preview['items'][0]['task']['goal'], self.task(2)['goal'])
        self.assertNotIn('dispatch', preview)
        self.assertEqual(self.app.accessible_run_states(), [])
        tick(self.app, now + 1)
        run, = self.app.accessible_run_states()
        self.assertEqual(run['task']['goal'], self.task(2)['goal'])

    def test_tick_and_manual_dispatch_share_a_durable_claim(self):
        self.save(self.task(weekdays=[1]))
        now = at('2026-01-05 09:00')
        plan = self.service.generate(now)
        other = self.application()
        entered, release = Event(), Event()
        start_task = self.app.start_task

        def pause_submission(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(10))
            return start_task(*args, **kwargs)

        with patch.object(self.app, 'start_task', pause_submission), ThreadPoolExecutor(1) as pool:
            future = pool.submit(self.service.dispatch, plan['id'], expected_revision=plan['schedule_revision'])
            try:
                self.assertTrue(entered.wait(10))
                tick(other, now)
                self.assertEqual(other.accessible_run_states(), [])
                self.assertEqual(self.service.get(plan['id'])['dispatch']['state'], 'PENDING')
            finally:
                release.set()
            accepted = future.result(timeout=10)
        tick(other, now + 1)
        self.assertEqual(self.service.get(plan['id']), accepted)
        run, = other.accessible_run_states()
        self.assertEqual(run['run_id'], accepted['items'][0]['run_id'])

    def test_tick_does_not_retry_concurrent_manual_failure(self):
        self.save(self.task(weekdays=[1]))
        dispatch = WorkspaceScheduler.dispatch

        # The tick already read the preview when the manual request failed.
        def manual_failure_first(service, identity, **kwargs):
            with patch.object(self.app, 'start_task', side_effect=RuntimeError('offline')):
                with self.assertRaises(RuntimeError):
                    dispatch(self.service, identity)
            return dispatch(service, identity, **kwargs)

        with patch.object(WorkspaceScheduler, 'dispatch', manual_failure_first):
            tick(self.app, at('2026-01-05 09:00'))
        failed, = self.service.plans()
        self.assertEqual(failed['dispatch']['state'], 'FAILED')
        self.assertEqual(self.app.accessible_run_states(), [])

    def test_restart_recovers_unlinked_run_on_off_day_after_disabling_schedule(self):
        class InterruptedSubmission(BaseException):
            pass

        self.save(self.task(weekdays=[1]), self.task(2, weekdays=[1]))
        plan = self.service.generate(at('2026-01-05 23:59'))
        start_task = self.app.start_task

        def interrupt_after_commit(*args, **kwargs):
            start_task(*args, **kwargs)
            raise InterruptedSubmission()

        with patch.object(self.app, 'start_task', interrupt_after_commit), self.assertRaises(InterruptedSubmission):
            self.service.dispatch(plan['id'])
        original, = self.app.accessible_run_states()
        pending = self.service.get(plan['id'])
        self.assertEqual(pending['dispatch']['state'], 'PENDING')
        self.assertIsNone(pending['items'][0]['run_id'])
        self.save(self.task(3, weekdays=[5]), enabled=False)
        self.app.close()
        other = self.application()
        tick(other, at('2026-01-06 10:00'))
        completed, = WorkspaceScheduler(other).plans()
        self.assertEqual(completed['day'], plan['day'])
        self.assertEqual(completed['dispatch']['state'], 'COMPLETE')
        self.assertEqual(completed['items'][0]['run_id'], original['run_id'])
        self.assertEqual([item['status'] for item in completed['items']], ['DISPATCHED', 'DISPATCHED'])
        self.assertCountEqual([run['task']['goal'] for run in other.accessible_run_states()],
                              [self.task()['goal'], self.task(2)['goal']])

    def test_auto_start_finishes_pending_receipt_on_a_non_scheduled_day(self):
        self.save(self.task(weekdays=[1]), auto_start=True)
        with patch.object(self.app, 'schedule') as schedule:
            tick(self.app, at('2026-01-05 23:59'))
            plan, = self.service.plans()
            run_id = plan['items'][0]['run_id']
            schedule.assert_called_once_with(run_id)
            self.assertEqual(plan['dispatch']['state'], 'PENDING')
            self.assertEqual(self.app.runtime().run(run_id, self.app.tenant)['status'], 'SUCCEEDED')
            tick(self.app, at('2026-01-06 10:00'))
            schedule.assert_called_once()
        completed, = self.service.plans()
        self.assertEqual(completed['id'], plan['id'])
        self.assertEqual(completed['dispatch']['state'], 'COMPLETE')
        self.assertEqual(completed['items'][0]['run_status'], 'SUCCEEDED')

    def test_failed_dispatch_retries_original_version_only_on_request(self):
        self.save(self.task(weekdays=[1]))
        now = at('2026-01-05 10:00')
        plan = self.service.generate(now)
        with patch.object(self.app, 'start_task', side_effect=RuntimeError('offline')), self.assertRaises(RuntimeError):
            self.service.dispatch(plan['id'])
        failed = self.service.get(plan['id'])
        self.assertEqual(failed['dispatch']['state'], 'FAILED')
        saved = self.save(self.task(2, weekdays=[1]))
        tick(self.app, now)
        self.assertEqual(self.service.generate(now), failed)
        self.assertFalse(self.service.overview(now)['catch_up_pending'])
        with self.assertRaises(ConfigConflict):
            self.service.dispatch(plan['id'], expected_revision=saved['revision'])
        self.assertEqual(self.app.accessible_run_states(), [])
        self.service.dispatch(plan['id'], expected_revision=plan['schedule_revision'])
        run, = self.app.accessible_run_states()
        self.assertEqual(run['task']['goal'], self.task()['goal'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
