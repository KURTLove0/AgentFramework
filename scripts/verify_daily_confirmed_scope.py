"""A confirmed reuse must not turn into a second run while dispatch is in progress."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.workspace_scheduler import WorkspaceScheduler, tick
from scripts import verify_daily_preview as preview
from scripts.verify_workspace_scheduler import at


class ConfirmedScopeTests(unittest.TestCase):
    # Reuse the disposable mock workspace and HTTP handler, without collecting
    # the preview suite's own test methods a second time.
    setUp = preview.DailyPreviewTests.setUp
    application = preview.DailyPreviewTests.application
    profile = preview.DailyPreviewTests.profile
    task = preview.DailyPreviewTests.task
    generate = preview.DailyPreviewTests.generate
    http = preview.DailyPreviewTests.http
    read = preview.DailyPreviewTests.read
    dispatch = preview.DailyPreviewTests.dispatch
    start = preview.DailyPreviewTests.start

    def repeated(self):
        self.generate(self.task(), self.task(change_id='another-template'), auto_start=True)
        result = self.read()
        self.assertEqual([row['action'] for row in result['items']], ['CREATE', 'DUPLICATE'])
        self.assertIsNone(result['items'][1]['run_id'])
        return result

    def finish(self, identity):
        # Finish a real mock run synchronously, before the loop reads its next
        # item. This avoids relying on the relative speed of two worker threads.
        self.assertEqual(self.app.runtime().run(identity, self.app.tenant)['status'], 'SUCCEEDED')

    def assert_reused(self, result, app):
        first, second = result['items']
        self.assertEqual((first['status'], second['status']), ('DISPATCHED', 'SKIPPED'))
        self.assertIsNone(second['run_id'])
        self.assertEqual(second['existing_run_id'], first['run_id'])
        run, = app.accessible_run_states()
        self.assertEqual((run['run_id'], run['status']), (first['run_id'], 'SUCCEEDED'))

    def test_completed_earlier_template_is_still_reused(self):
        review = self.repeated()
        with patch.object(self.app, 'schedule', side_effect=self.finish) as start:
            result = self.dispatch(review)
        self.assert_reused(result, self.app)
        start.assert_called_once_with(result['items'][0]['run_id'])
        existing, reused = self.read()['items']
        self.assertEqual((existing['action'], reused['action']), ('EXISTING', 'DUPLICATE'))
        self.assertEqual(reused['run_id'], existing['run_id'])

    def test_blocked_earlier_template_does_not_authorize_a_replacement(self):
        review = self.repeated()
        submit = self.app.start_task
        attempts = []

        def reject_first(*args, **kwargs):
            attempts.append(kwargs['run_id'])
            if len(attempts) == 1:
                raise ValueError('首项提交时受阻')
            return submit(*args, **kwargs)

        with patch.object(self.app, 'start_task', reject_first), patch.object(self.app, 'schedule') as start:
            result = self.dispatch(review)
        self.assertEqual([row['status'] for row in result['items']], ['BLOCKED', 'BLOCKED'])
        self.assertTrue(result['items'][1]['reason'])
        self.assertEqual(len(attempts), 1)
        start.assert_not_called()
        self.assertFalse(self.app.accessible_run_states())

    def test_existing_pending_task_finishes_during_dispatch(self):
        self.generate(self.task(2), self.task(), auto_start=True)
        manual = self.start(self.task())
        review = self.read()
        row = review['items'][1]
        self.assertEqual((row['status'], row['action'], row['run_id']), ('READY', 'DUPLICATE', manual))

        def finish_both(identity):
            self.finish(identity)
            self.finish(manual)

        with patch.object(self.app, 'schedule', side_effect=finish_both) as start:
            result = self.dispatch(review)
        first, second = result['items']
        self.assertEqual(second['status'], 'SKIPPED')
        self.assertEqual(second['existing_run_id'], manual)
        start.assert_called_once_with(first['run_id'])
        self.assertCountEqual([s['run_id'] for s in self.app.accessible_run_states()], [manual, first['run_id']])

    def test_manual_task_arrives_before_the_planned_pair(self):
        self.generate(self.task(2), self.task(), self.task(change_id='another-template'), auto_start=True)
        review = self.read()
        self.assertEqual([row['action'] for row in review['items']], ['CREATE', 'CREATE', 'DUPLICATE'])
        manual = []

        def add_pending(identity):
            self.finish(identity)
            manual.append(self.start(self.task()))

        with patch.object(self.app, 'schedule', side_effect=add_pending) as start:
            result = self.dispatch(review)
        first, source, reuse = result['items']
        start.assert_called_once_with(first['run_id'])
        self.assertEqual([source['status'], reuse['status']], ['SKIPPED', 'SKIPPED'])
        self.assertEqual(source['existing_run_id'], manual[0])
        self.assertEqual(reuse['existing_run_id'], manual[0])
        self.assertEqual(self.app.control_store.load(self.app.tenant, manual[0])['status'], 'CREATED')
        self.assertEqual(len(self.app.accessible_run_states()), 2)

    def test_agent_archived_after_acceptance_blocks_both_remaining_tasks(self):
        self.generate(self.task(2), self.task(), self.task(change_id='another-template'), auto_start=True)
        review = self.read()
        self.assertEqual([row['action'] for row in review['items']], ['CREATE', 'CREATE', 'DUPLICATE'])

        def archive_agent(identity):
            self.finish(identity)
            self.app.agents.archive(self.agent['id'], self.agent['revision'])

        with patch.object(self.app, 'schedule', side_effect=archive_agent) as start:
            result = self.dispatch(review)
        first, source, reuse = result['items']
        start.assert_called_once_with(first['run_id'])
        self.assertEqual([source['status'], reuse['status']], ['BLOCKED', 'BLOCKED'])
        self.assertIn('归档', source['reason'])
        self.assertFalse(reuse.get('existing_run_id'))
        self.assertEqual(len(self.app.accessible_run_states()), 1)

    def test_pending_claim_remembers_the_review_across_restart(self):
        class Interrupted(BaseException):
            pass

        review = self.repeated()

        def stop_after_first(identity):
            self.finish(identity)
            raise Interrupted()

        with patch.object(self.app, 'schedule', stop_after_first), self.assertRaises(Interrupted):
            self.service.dispatch(review['id'], expected_revision=review['schedule_revision'],
                                  preview_id=review['preview_id'])
        pending = self.service.get(review['id'])
        self.assertEqual(pending['dispatch']['state'], 'PENDING')
        self.app.close()
        other = self.application()
        with patch.object(other, 'schedule') as restart:
            tick(other, at('2026-01-06 10:00'))
        completed = WorkspaceScheduler(other).get(review['id'])
        self.assert_reused(completed, other)
        self.assertEqual(completed['dispatch']['state'], 'COMPLETE')
        restart.assert_not_called()

    def test_direct_http_dispatch_reuses_a_completed_earlier_template(self):
        review = self.repeated()
        with patch.object(self.app, 'schedule', side_effect=self.finish) as start:
            result = self.http(self.base + '/dispatch', {'schedule_revision': review['schedule_revision']})
        self.assert_reused(result, self.app)
        start.assert_called_once_with(result['items'][0]['run_id'])
        existing, duplicate = self.read()['items']
        self.assertEqual((existing['action'], duplicate['action']), ('EXISTING', 'DUPLICATE'))
        self.assertEqual(existing['run_id'], duplicate['run_id'])

    def test_unreviewed_request_still_checks_pending_tasks_at_each_step(self):
        # The manual task does not exist at claim time. It must be discovered
        # when the second item is visited, even without a client preview.
        self.generate(self.task(2), self.task(), self.task(change_id='another-template'), auto_start=True)
        created = []

        def during_dispatch(identity):
            self.finish(identity)
            created.append(self.start(self.task()))

        with patch.object(self.app, 'schedule', side_effect=during_dispatch) as start:
            result = self.http(self.base + '/dispatch', {})
        first, source, duplicate = result['items']
        start.assert_called_once_with(first['run_id'])
        self.assertEqual(first['status'], 'DISPATCHED')
        for entry in (source, duplicate):
            self.assertEqual(entry['status'], 'SKIPPED')
            self.assertEqual(entry['existing_run_id'], created[0])
            self.assertIsNone(entry['run_id'])
        self.assertCountEqual([run['run_id'] for run in self.app.accessible_run_states()],
                              [first['run_id'], created[0]])


if __name__ == '__main__':
    unittest.main()
