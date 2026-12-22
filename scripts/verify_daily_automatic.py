"""Daily dispatch must not depend on how fast an earlier task finishes."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.runtime_config import ConfigConflict
from agent_framework.workspace_scheduler import WorkspaceScheduler, tick
from scripts import verify_workspace_scheduler as schedule


MONDAY = schedule.at('2026-01-05 11:00')
TUESDAY = schedule.at('2026-01-06 11:00')


class InterruptedSubmission(BaseException):
    """Stop before the dispatcher can record an ordinary failure."""


class DailyAutomaticTests(unittest.TestCase):
    setUp = schedule.WorkspaceSchedulerTests.setUp
    application = schedule.WorkspaceSchedulerTests.application
    profile = schedule.WorkspaceSchedulerTests.profile
    task = schedule.WorkspaceSchedulerTests.task
    save = schedule.WorkspaceSchedulerTests.save

    def complete(self, run_id, *, automatic=False):
        # Replace only scheduling. Execute the actual mock run to completion
        # before the next item is examined, without sleeps or worker races.
        result = self.app.runtime().run(run_id, self.app.tenant)
        self.assertEqual(result['status'], 'SUCCEEDED')

    def assert_reused(self, source, *duplicates):
        self.assertEqual(source['status'], 'DISPATCHED')
        self.assertTrue(source['run_id'])
        for duplicate in duplicates:
            self.assertEqual(duplicate['status'], 'SKIPPED')
            self.assertIsNone(duplicate['run_id'])
            self.assertEqual(duplicate['existing_run_id'], source['run_id'])
            self.assertNotIn('reuse_item_id', duplicate)

    def test_fast_tick_reuses_the_first_run_only_within_its_occurrence(self):
        self.save(self.task(2, weekdays=[7]), self.task(), self.task(change_id='second'),
                  self.task(change_id='third'), auto_start=True)
        with patch.object(self.app, 'schedule', side_effect=self.complete) as start:
            for count, now in enumerate((MONDAY, TUESDAY), 1):
                tick(self.app, now)
                tick(self.app, now + 1)
                current = self.service.plans()[0]
                self.assertEqual(current['dispatch']['state'], 'COMPLETE')
                self.assertEqual(current['items'][0]['id'], 'daily-task-2')
                self.assert_reused(*current['items'])
                self.assertEqual(start.call_count, count)
                self.assertEqual(len(self.app.accessible_run_states()), count)
                task, = self.service.progress(current['id'])['tasks']
                self.assertEqual((task['run_id'], task['status']), (current['items'][0]['run_id'], 'SUCCEEDED'))
        report = self.service.report(start='2026-01-05', end='2026-01-06')
        self.assertEqual(len(report['tasks']), 2)
        self.assertEqual([row['run_id'] for row in report['tasks']], [c.args[0] for c in start.call_args_list])

    def test_legacy_dispatch_without_preview_reuses_even_a_completed_source(self):
        self.save(self.task(), self.task(change_id='second'), auto_start=True)
        plan = self.service.generate(MONDAY)
        with patch.object(self.app, 'schedule', side_effect=self.complete) as start:
            result = self.service.dispatch(plan['id'])
            tick(self.app, MONDAY + 1)
        self.assert_reused(*result['items'])
        start.assert_called_once_with(result['items'][0]['run_id'])
        self.assertEqual(len(self.app.accessible_run_states()), 1)

    def test_pending_manual_task_finishing_during_an_earlier_item_is_still_reused(self):
        self.save(self.task(2), self.task(), self.task(change_id='second'), auto_start=True)
        plan = self.service.generate(MONDAY)
        first = self.task()
        peer = self.application()
        manual = peer.start_task({k: first[k] for k in ('agent_id', 'agent_revision', 'goal')} |
                                 {'request_id': 'between-generation-and-claim'}, start=False)
        original = manual['submission']['run_id']

        def finish_both(run_id):
            self.complete(run_id)
            self.assertEqual(peer.runtime().run(original, peer.tenant)['status'], 'SUCCEEDED')

        with patch.object(self.app, 'schedule', side_effect=finish_both) as start:
            tick(self.app, MONDAY)
            tick(self.app, MONDAY + 1)
        other, second, third = self.service.get(plan['id'])['items']
        start.assert_called_once_with(other['run_id'])
        for item in (second, third):
            self.assertEqual((item['status'], item['existing_run_id']), ('SKIPPED', original))
        self.assertCountEqual([r['run_id'] for r in self.app.accessible_run_states()], [original, other['run_id']])

    def test_failed_receipt_retries_remaining_targets_only_after_explicit_review(self):
        self.save(self.task(), self.task(2), self.task(change_id='second'), auto_start=True)
        plan = self.service.generate(MONDAY)

        def lose_receipt(run_id):
            self.complete(run_id)
            raise RuntimeError('lost scheduling receipt')

        with patch.object(self.app, 'schedule', side_effect=lose_receipt), self.assertRaisesRegex(RuntimeError, 'lost'):
            self.service.dispatch(plan['id'], automatic=True)
        failed = self.service.get(plan['id'])
        self.assertEqual(failed['dispatch']['state'], 'FAILED')
        original = failed['items'][0]['run_id']
        interrupted = self.service.progress(plan['id'])
        self.assertEqual([i['status'] for i in interrupted['items']], ['DISPATCHED', 'READY', 'SKIPPED'])
        self.assertEqual([r['run_id'] for r in interrupted['tasks']], [original])
        self.save(self.task(3), auto_start=False)
        with patch.object(self.app, 'schedule', side_effect=self.complete) as start:
            tick(self.app, MONDAY + 1)
            self.assertEqual(self.service.get(plan['id']), failed)
            start.assert_not_called()
            preview = self.service.preview(plan['id'])
            self.assertEqual([i['action'] for i in preview['items']], ['EXISTING', 'CREATE', 'DUPLICATE'])
            self.service.dispatch(plan['id'], expected_revision=plan['schedule_revision'],
                                  preview_id=preview['preview_id'])
            tick(self.app, MONDAY + 2)
        result = self.service.get(plan['id'])
        self.assertEqual(result['dispatch']['state'], 'COMPLETE')
        first, other, duplicate = result['items']
        self.assert_reused(first, duplicate)
        self.assertEqual(first['run_id'], original)
        start.assert_called_once_with(other['run_id'])
        self.assertCountEqual([r['task']['goal'] for r in self.app.accessible_run_states()],
                              [self.task()['goal'], self.task(2)['goal']])

    def test_restart_recovers_committed_unlinked_run_after_settings_change(self):
        self.save(self.task(), self.task(change_id='second'), auto_start=True)
        plan = self.service.generate(MONDAY)
        submit = self.app.start_task

        def interrupt(*args, **kwargs):
            receipt = submit(*args, **kwargs)
            self.complete(receipt['submission']['run_id'])
            raise InterruptedSubmission()

        with patch.object(self.app, 'start_task', side_effect=interrupt), self.assertRaises(InterruptedSubmission):
            tick(self.app, MONDAY)
        original, = self.app.accessible_run_states()
        pending = self.service.get(plan['id'])
        self.assertEqual(pending['dispatch']['state'], 'PENDING')
        self.assertIsNone(pending['items'][0]['run_id'])
        snapshot = self.service.report(start=plan['day'], end=plan['day'])
        self.assertEqual(snapshot['tasks'], [])
        first, duplicate = snapshot['plans'][0]['items']
        self.assertEqual((first['status'], duplicate['status'], duplicate['existing_run_id']),
                         ('READY', 'SKIPPED', None))
        self.save(self.task(3), enabled=False)
        self.app.close()
        restarted = self.application()
        with patch.object(restarted, 'schedule') as start:
            with patch.object(restarted, 'start_task', wraps=restarted.start_task) as new:
                tick(restarted, TUESDAY)
                tick(restarted, TUESDAY + 1)
        start.assert_not_called()
        new.assert_not_called()
        result, = WorkspaceScheduler(restarted).plans()
        self.assertEqual((result['id'], result['dispatch']['state']), (plan['id'], 'COMPLETE'))
        self.assert_reused(*result['items'])
        self.assertEqual(result['items'][0]['run_id'], original['run_id'])
        self.assertEqual(len(restarted.accessible_run_states()), 1)

    def test_blocked_source_cannot_fall_through_to_its_duplicate(self):
        self.save(self.task(), self.task(change_id='second'), self.task(2))
        submit = self.app.start_task
        attempts = []

        def deny_first(data, **kwargs):
            attempts.append(data['goal'])
            if len(attempts) == 1:
                raise ConfigConflict('agent changed after claim')
            return submit(data, **kwargs)

        with patch.object(self.app, 'start_task', side_effect=deny_first):
            tick(self.app, MONDAY)
        result, = self.service.plans()
        self.assertEqual([item['status'] for item in result['items']], ['BLOCKED', 'BLOCKED', 'DISPATCHED'])
        self.assertEqual(attempts, [self.task()['goal'], self.task(2)['goal']])
        run, = self.app.accessible_run_states()
        self.assertEqual(run['run_id'], result['items'][2]['run_id'])

    def test_distinct_goals_agents_and_business_change_ids_do_not_collapse(self):
        agent = self.profile('change-assessment@2.0.0')
        goal = '评估 change-current'
        chat = self.task(goal=goal, agent_id=agent['id'])
        business = dict(chat, change_id='change-current')
        del business['execution_mode']
        self.save(chat, self.task(goal=goal), self.task(2, agent_id=agent['id']), business,
                  dict(business, change_id='change-other'), dict(business, change_id='change-third'))
        with patch.object(self.app, 'schedule') as start:
            tick(self.app, MONDAY)
        start.assert_not_called()
        result, = self.service.plans()
        first, other_agent, other_goal, same_target, second, third = result['items']
        self.assert_reused(first, same_target)
        runs = {r['run_id']: r for r in self.app.accessible_run_states()}
        self.assertEqual(set(runs), {item['run_id'] for item in (first, other_agent, other_goal, second, third)})
        self.assertEqual(len(runs), 5)
        self.assertEqual([runs[item['run_id']]['task']['change_id'] for item in (first, second, third)],
                         ['change-current', 'change-other', 'change-third'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
