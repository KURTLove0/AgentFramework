"""Recover old daily dispatches whose same-plan reuse decisions were never persisted."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.contracts import canonical
from agent_framework.workspace_scheduler import WorkspaceScheduler, tick
from scripts import verify_workspace_scheduler as schedule


class DailyLegacyReuseTests(unittest.TestCase):
    application = schedule.WorkspaceSchedulerTests.application
    profile = schedule.WorkspaceSchedulerTests.profile
    task = schedule.WorkspaceSchedulerTests.task
    save = schedule.WorkspaceSchedulerTests.save

    def setUp(self):
        schedule.WorkspaceSchedulerTests.setUp(self)
        self.save(self.task(), self.task(change_id='second'), enabled=False)
        self.plan = self.service.generate(schedule.at('2026-01-05 12:00'))
        self.identity = self.plan['id']
        self.first, self.second = self.plan['items']
        self.assertEqual([self.first['status'], self.second['status']], ['READY', 'READY'])

    def complete(self, item, *, external=False):
        run_id = None if external else self.service._run_id(self.plan, item)
        data = {k: item['task'][k] for k in ('goal', 'agent_id', 'agent_revision')}
        result = self.app.start_task(dict(data, request_id=run_id or 'manual'), run_id=run_id, start=False)
        identity = result['submission']['run_id']
        self.assertEqual(self.app.runtime().run(identity, self.app.tenant)['status'], 'SUCCEEDED')
        return identity

    def restart(self, state):
        # Only the legacy plan receipt is synthetic. Each committed task and
        # conversation above was created and executed by the actual mock runtime.
        self.plan['dispatch'] = dict(state=state, requested_at=self.plan['created_at'])
        if state == 'FAILED':
            self.plan['error'] = '派发中断'
            self.plan['dispatch'].update(last_error=self.plan['error'], failed_at=self.plan['created_at'])
        with self.app.control_store.transaction() as db:
            saved = db.execute('''UPDATE workspace_daily_plans SET data=?
                WHERE tenant=? AND workspace=? AND principal=? AND id=?''',
                (canonical(self.plan), *self.service.scope, self.identity))
            self.assertEqual(saved.rowcount, 1)
        self.app.close()
        self.app = self.application()
        self.service = WorkspaceScheduler(self.app)
        self.assertEqual(self.service.get(self.identity), self.plan)

    def check_recovery(self, source, *, external=False):
        result = self.service.get(self.identity)
        first, second = result['items']
        self.assertEqual(result['dispatch']['state'], 'COMPLETE')
        self.assertEqual(first['status'], 'SKIPPED' if external else 'DISPATCHED')
        self.assertEqual(first['existing_run_id' if external else 'run_id'], source)
        self.assertEqual(second['status'], 'SKIPPED')
        self.assertIsNone(second['run_id'])
        self.assertEqual(second['existing_run_id'], source)
        self.assertNotIn('reuse_item_id', second)
        self.assertEqual([r['run_id'] for r in self.app.accessible_run_states()], [source])
        self.assertEqual([r['run_id'] for r in self.service.progress(self.identity)['tasks']], [source])
        self.assertEqual([r['action'] for r in self.service.preview(self.identity)['items']],
                         ['DUPLICATE' if external else 'EXISTING', 'DUPLICATE'])

    def test_pending_restart_after_commit_before_link(self):
        source = self.complete(self.first)
        self.restart('PENDING')
        tick(self.app, schedule.at('2026-01-06 10:00'))
        self.check_recovery(source)

    def test_failed_legacy_retry_after_link(self):
        source = self.complete(self.first)
        self.first.update(status='DISPATCHED', run_id=source)
        self.restart('FAILED')
        tick(self.app, schedule.at('2026-01-06 10:00'))
        self.assertEqual(self.service.get(self.identity), self.plan)
        self.service.dispatch(self.identity)
        self.check_recovery(source)

    def test_new_preview_of_failed_old_dispatch_matches_the_retry(self):
        source = self.complete(self.first)
        self.restart('FAILED')
        preview = self.service.preview(self.identity)
        self.assertEqual([r['action'] for r in preview['items']], ['EXISTING', 'DUPLICATE'])
        self.assertEqual([(r['run_id'], r['run_status']) for r in preview['items']], [(source, 'SUCCEEDED')] * 2)
        self.assertEqual(self.service.get(self.identity), self.plan)
        self.service.dispatch(self.identity, expected_revision=preview['schedule_revision'],
                              preview_id=preview['preview_id'])
        self.check_recovery(source)

    def test_pending_restart_after_first_reused_a_manual_task_that_has_since_completed(self):
        source = self.complete(self.first, external=True)
        self.first.update(status='SKIPPED', existing_run_id=source, reason='同目标任务尚未结束，先处理原任务')
        self.restart('PENDING')
        tick(self.app, schedule.at('2026-01-06 10:00'))
        self.check_recovery(source, external=True)

    def test_separate_second_commit_keeps_its_own_link_and_remains_visible(self):
        source = self.complete(self.first)
        self.first.update(status='DISPATCHED', run_id=source)
        other = self.complete(self.second)
        self.assertNotEqual(source, other)
        self.restart('PENDING')
        preview = self.service.preview(self.identity)
        self.assertEqual([r['action'] for r in preview['items']], ['EXISTING', 'EXISTING'])
        self.assertEqual([r['run_id'] for r in preview['items']], [source, other])
        tick(self.app, schedule.at('2026-01-06 10:00'))
        recovered = self.service.get(self.identity)
        self.assertEqual(recovered['dispatch']['state'], 'COMPLETE')
        self.assertEqual([(r['status'], r['run_id']) for r in recovered['items']],
                         [('DISPATCHED', source), ('DISPATCHED', other)])
        self.assertCountEqual([r['run_id'] for r in self.service.progress(self.identity)['tasks']], [source, other])

    def test_later_date_can_create_a_new_task_for_the_same_goal(self):
        source = self.complete(self.first)
        self.first.update(status='DISPATCHED', run_id=source)
        self.restart('PENDING')
        tick(self.app, schedule.at('2026-01-06 10:00'))
        later = self.service.generate(schedule.at('2026-01-06 12:00'))
        first, second = self.service.dispatch(later['id'])['items']
        self.assertEqual(first['status'], 'DISPATCHED')
        self.assertNotEqual(first['run_id'], source)
        self.assertEqual(second['existing_run_id'], first['run_id'])
        report = self.service.report(start=self.plan['day'], end=later['day'])
        self.assertCountEqual([r['run_id'] for r in report['tasks']], [source, first['run_id']])


if __name__ == '__main__':
    unittest.main(verbosity=2)
