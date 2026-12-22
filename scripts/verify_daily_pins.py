"""Save daily templates against the versions present at the actual write."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.runtime_config import ConfigConflict
from scripts import verify_agent_instruction_history as transport, verify_workspace_scheduler as schedule


class DailyPinTests(unittest.TestCase):
    setUp = schedule.WorkspaceSchedulerTests.setUp
    application = schedule.WorkspaceSchedulerTests.application
    profile = schedule.WorkspaceSchedulerTests.profile
    task = schedule.WorkspaceSchedulerTests.task
    http = transport.AgentInstructionHistoryTests.http
    path = '/api/workspace-schedule'

    def save_during(self, data, change):
        # The compiler uses its own Store. Hook the control store so a second
        # application commits right before the schedule starts its transaction.
        old = self.service.settings()
        transaction = self.service.store.transaction
        peer = self.application()

        def begin():
            change(peer)
            return transaction()

        with patch.object(self.service.store, 'transaction', side_effect=begin) as claim:
            result = self.http(self.path, data, status=409)
        claim.assert_called_once()
        self.assertEqual(self.service.settings(), old)
        self.assertFalse(self.app.accessible_run_states())
        return result['error']

    def test_changed_version_keeps_saved_dates_and_all_previous_templates(self):
        other = self.profile('change-assessment@2.0.0')
        # Only template 2 runs on this day. Conflicts must keep its original number.
        first = self.task(1, agent_id=other['id'], weekdays=[2], date_overrides={})
        second = self.task(2, weekdays=[3], date_overrides={'2026-01-05': True})
        old = self.http(self.path, dict(self.service.settings(), tasks=[first, second]))
        proposed = dict(old, tasks=[dict(first, goal='不同目标'), second], enabled=True, auto_start=True)

        def edit(peer):
            settings = peer.agents.evaluation_settings(self.agent['id'])
            peer.agents.save_evaluation_settings(self.agent['id'], {'revision': 1, 'config': settings['config']})

        error = self.save_during(proposed, edit)
        self.assertIn('任务 2', error)
        self.assertIn('版本', error)
        self.assertEqual(self.app.agents.get(self.agent['id'])['revision'], 2)
        # An intentional re-selection of the same identity at the new revision succeeds.
        repaired = self.http(self.path, dict(old, tasks=[first, dict(second, agent_revision=2)]))
        self.assertEqual(repaired['revision'], 2)
        self.assertEqual(repaired['tasks'], [first, dict(second, agent_revision=2)])

    def test_archive_before_first_save_leaves_schedule_unset(self):
        error = self.save_during(dict(self.service.settings(), tasks=[self.task()]),
                                 lambda peer: peer.agents.archive(self.agent['id'], 1))
        self.assertIn('任务 1', error)
        self.assertIn('归档', error)
        self.assertTrue(self.app.agents.get(self.agent['id'])['archived'])
        with self.service.store.read_snapshot() as db:
            self.assertFalse(db.execute('SELECT 1 FROM workspace_schedules').fetchone())

    def test_withdrawal_of_a_pinned_skill_does_not_require_a_profile_edit(self):
        skills = self.app.skills()
        content = '---\nname: daily-audit\ndescription: 验证每日模板\n---\n内部方法正文。'
        skill = skills.save({'folder': 'daily-audit', 'revision': 0,
                             'files': {'SKILL.md': {'encoding': 'utf-8', 'content': content}}})
        skills.lifecycle(skill['id'], 1, 'publish')
        profile = self.app.save_agent(dict(transport.profile(), skill_bindings=[
            {'skill_id': skill['id'], 'version': 1, 'enabled': True}]))
        task = self.task(2, agent_id=profile['id'])
        error = self.save_during(dict(self.service.settings(), tasks=[self.task(), task]),
                                 lambda peer: peer.skills().lifecycle(skill['id'], 2, 'withdraw'))
        self.assertIn('任务 2', error)
        self.assertIn('Skill', error)
        self.assertNotIn('内部方法正文', error)
        self.assertEqual(self.app.agents.get(profile['id'])['revision'], 1)
        # An already withdrawn method is rejected by the compiler before
        # the write phase. Keep the validation status and show the same row.
        old = self.service.settings()
        rejected = self.http(self.path, dict(old, tasks=[self.task(), task]), status=400)
        self.assertIn('任务 2', rejected['error'])
        self.assertEqual(self.service.settings(), old)

    def test_prior_version_and_unavailable_agent_identify_the_template_before_write(self):
        original = self.service.settings()
        self.app.agents.archive(self.agent['id'], 1)
        for task, reason in [(self.task(), '归档'), (self.task(agent_id='agent-missing'), '不可用')]:
            with self.subTest(reason=reason):
                error = self.http(self.path, dict(original, tasks=[task]), status=409)['error']
                self.assertIn('任务 1', error)
                self.assertIn(reason, error)
        self.assertEqual(self.service.settings(), original)

    def test_revision_changes_during_compilation_are_conflicts(self):
        peer = self.application()
        compile_agent = self.app.agents.compile

        def archive_then_compile(*args, **kwargs):
            peer.agents.archive(self.agent['id'], 1)
            return compile_agent(*args, **kwargs)

        old = self.service.settings()
        with patch.object(self.app.agents, 'compile', side_effect=archive_then_compile):
            with self.assertRaisesRegex(ConfigConflict, '任务 1'):
                self.service.save(dict(old, tasks=[self.task()]))
        self.assertEqual(self.service.settings(), old)

    def test_unchanged_legacy_templates_keep_permissions_and_compile_receipts(self):
        agent = self.profile('change-assessment@2.0.0')
        business = self.task(2, agent_id=agent['id'], grant=True, consent=True)
        del business['execution_mode']
        tasks = [self.task(), business]
        initial = self.http(self.path, dict(self.service.settings(), tasks=tasks))
        edited = self.http(self.path, dict(initial, daily_time='07:30'))
        self.assertEqual(edited, dict(initial, daily_time='07:30', revision=2))
        self.assertEqual(edited['tasks'], tasks)
        self.assertEqual(self.service.settings(), edited)
        with self.service.store.read_snapshot() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM compiled_agents').fetchone()[0], 2)
        self.assertFalse(self.app.accessible_run_states())


if __name__ == '__main__':
    unittest.main()
