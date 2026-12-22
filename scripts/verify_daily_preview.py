"""Daily dispatch preview on real temporary workspaces, using the HTTP handler."""
from contextlib import ExitStack
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.agents import AgentRegistry
from agent_framework.contracts import digest
from agent_framework.store import Store
from agent_framework.web import Application
from agent_framework.workspace_scheduler import WorkspaceScheduler
from scripts import verify_agent_instruction_history as transport, verify_workspace_scheduler as schedule


class DailyPreviewTests(unittest.TestCase):
    # Only the HTTP socket is mocked. Reuse the scheduler's mock Agent and
    # isolated data directory without inheriting the rest of either test suite.
    http = transport.AgentInstructionHistoryTests.http
    setUp = schedule.WorkspaceSchedulerTests.setUp
    application = schedule.WorkspaceSchedulerTests.application
    profile = schedule.WorkspaceSchedulerTests.profile
    task = schedule.WorkspaceSchedulerTests.task

    def generate(self, *tasks, **settings):
        self.service.save(dict(self.service.settings(), tasks=list(tasks), **settings))
        self.plan = self.service.generate(schedule.at('2026-01-05 12:00'))
        self.base = '/api/daily-plans/' + self.plan['id']
        self.path = self.base + '/preview'
        return self.plan

    def read(self, **options):
        result = self.http(self.path, **options)
        self.assertEqual(set(result), {'id', 'day', 'schedule_revision', 'settings_revision', 'auto_start',
                                       'dispatch_state', 'items', 'preview_id'})
        self.assertEqual(result['preview_id'], digest({k: v for k, v in result.items() if k != 'preview_id'}))
        for item in result['items']:
            self.assertEqual(set(item), {'id', 'status', 'agent_id', 'agent_revision', 'goal', 'action',
                                         'reason', 'run_id', 'run_status'})
            self.assertIsInstance(item['reason'], str)
            self.assertEqual(item['run_id'] is None, item['run_status'] is None)
        return result

    def dispatch(self, preview, status=200):
        return self.http(self.base + '/dispatch', {k: preview[k] for k in ('schedule_revision', 'preview_id')},
                         status=status)

    def start(self, task, *, app=None, run_id=None):
        args = {k: task[k] for k in ('agent_id', 'agent_revision', 'goal')}
        return (app or self.app).start_task(dict(args, request_id='manual'), run_id=run_id, start=False)['submission']['run_id']

    def test_read_only_single_snapshot_no_registry_writes_jobs_or_submission(self):
        goal = '检查 📎\n<原文> & 证据'
        plan = self.generate(self.task(1, weekdays=[2]), self.task(2, goal=goal, weekdays=[1]), auto_start=True)
        store = self.app.control_store
        with store.transaction() as db:
            db.execute('DELETE FROM compiled_agents')
        readonly = Store(store.path, read_only=True)
        statements = []
        connect = readonly.connect

        def traced():
            db = connect()
            db.set_trace_callback(statements.append)
            return db

        with ExitStack() as stack:
            stack.enter_context(patch.object(self.app, 'control_store', readonly))
            opened = stack.enter_context(patch.object(readonly, 'connect', side_effect=traced))
            for cls, names in ((Application, ('runtime', 'scoped', 'start_task', 'create', 'schedule', 'skills')),
                               (AgentRegistry, ('compile', 'planner', 'get')), (Store, ('transaction', 'event')),
                               (WorkspaceScheduler, ('dispatch', 'generate', 'save'))):
                for name in names:
                    stack.enter_context(patch.object(cls, name, side_effect=AssertionError(name)))
            preview = self.read()
            self.assertEqual(opened.call_count, 1)
        self.assertEqual({sql.strip().split()[0].upper() for sql in statements}, {'BEGIN', 'SELECT', 'COMMIT'})
        self.assertEqual(preview, {
            'id': plan['id'], 'day': '2026-01-05', 'schedule_revision': 1, 'settings_revision': 1,
            'auto_start': True, 'dispatch_state': None, 'preview_id': preview['preview_id'],
            'items': [{'id': 'daily-task-2', 'status': 'READY', 'agent_id': self.agent['id'], 'agent_revision': 1,
                       'goal': goal, 'action': 'CREATE', 'reason': '', 'run_id': None, 'run_status': None}]})
        self.assertEqual(self.read(workspace=''), preview)
        self.assertEqual(self.service.get(plan['id']), plan)
        with store.read_snapshot() as db:
            for table in ('compiled_agents', 'runs', 'events'):
                self.assertEqual(db.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0], 0)

    def test_http_scope_expiry_deleted_workspace_and_strict_parameters(self):
        plan = self.generate(self.task())
        for token in (False, 'expired'):
            self.http(self.path + '/', token=token, status=403)
        self.http(self.path, extra=('X-Agent-Token: duplicate',), status=403)
        for header in ('X-Agent-Workspace: other', 'Content-Length: 0', 'Transfer-Encoding: chunked'):
            self.http(self.path, extra=(header,), status=400)
        for query in ('?workspace_id=other', '?revision=', '?run_id=other'):
            self.http(self.path + query, status=400)
        self.http(self.path, {}, status=405)
        hidden = self.http('/api/daily-plans/daily-missing/preview', status=404)
        space = self.app.workspaces.save({'name': '另一个工作空间', 'business': '复核', 'scenario': '验收',
                                          'description': '', 'revision': 0})
        peer = self.application(principal='peer')
        self.start(self.task(), app=peer)
        for options in ({'app': peer}, {'app': self.application(tenant='other')}, {'workspace': space['id']}):
            self.assertEqual(self.http(self.path, status=404, **options), hidden)
        self.assertEqual(self.read()['items'][0]['action'], 'CREATE')
        other = self.app.scoped(space['id'])
        daily = WorkspaceScheduler(other)
        agent = other.save_agent(transport.profile())
        daily.save(dict(daily.settings(), tasks=[self.task(agent_id=agent['id'])]))
        path = '/api/daily-plans/' + daily.generate()['id'] + '/preview'
        self.assertEqual(self.http(path, workspace=space['id'])['items'][0]['action'], 'CREATE')
        self.assertEqual(self.http(path, status=404), hidden)
        self.app.workspaces.lifecycle(space['id'], 1, True)
        self.assertEqual(self.http(path, workspace=space['id'], status=404), hidden)
        self.assertEqual(self.service.get(plan['id']), plan)

    def test_duplicate_after_generation_fences_claim_and_old_writes_remain_compatible(self):
        plan = self.generate(self.task())
        original = self.read()
        manual = self.start(self.task())
        self.dispatch(original, 409)
        self.assertEqual(self.service.get(plan['id']), plan)
        updated = self.read()
        item, = updated['items']
        self.assertEqual((item['status'], item['action'], item['run_id'], item['run_status']),
                         ('READY', 'DUPLICATE', manual, 'CREATED'))
        self.assertEqual(self.dispatch(updated)['items'][0]['existing_run_id'], manual)
        self.dispatch(updated, 409)
        self.assertEqual(self.app.runtime().run(manual, self.app.tenant)['status'], 'SUCCEEDED')
        skipped, = self.read()['items']
        self.assertEqual((skipped['status'], skipped['action'], skipped['run_status']), ('SKIPPED', 'DUPLICATE', 'SUCCEEDED'))
        for old in ({}, {'schedule_revision': 1}):
            self.assertEqual(self.http(self.base + '/dispatch', old)['items'][0]['status'], 'SKIPPED')
        self.assertEqual(len(self.app.accessible_run_states()), 1)

    def test_read_only_previews_cannot_be_submitted_again(self):
        plan = self.generate(self.task())
        saved = self.dispatch(self.read())
        self.assertEqual(saved['dispatch']['state'], 'COMPLETE')
        for state in ('COMPLETE', 'PENDING', None):
            with self.subTest(state=state), self.app.control_store.transaction() as db:
                if state is None:
                    db.execute("UPDATE workspace_daily_plans SET data=json_remove(data,'$.dispatch')")
                else:
                    db.execute("UPDATE workspace_daily_plans SET data=json_set(data,'$.dispatch.state',?)", (state,))
            before = self.service.get(plan['id'])
            self.dispatch(self.read(), 409)
            self.assertEqual(self.service.get(plan['id']), before)
        self.assertEqual(len(self.app.accessible_run_states()), 1)

    def test_guard_rechecks_after_entering_claim_transaction_before_any_plan_writes(self):
        plan = self.generate(self.task())
        original = self.read()
        peer = self.application()
        transaction = Store.transaction
        changes = []

        def before_claim(store):
            if not changes:
                changes.append('before')
                peer.agents.archive(self.agent['id'], 1)
            return transaction(store)

        with patch.object(Store, 'transaction', before_claim):
            self.dispatch(original, 409)
        self.assertEqual(changes, ['before'])
        self.assertEqual(self.service.get(plan['id']), plan)
        item, = self.read()['items']
        self.assertEqual((item['status'], item['action']), ('READY', 'BLOCKED'))
        self.assertIn('归档', item['reason'])
        self.app.agents.archive(self.agent['id'], 2, False)
        self.assertIn('版本', self.read()['items'][0]['reason'])
        self.assertFalse(self.app.accessible_run_states())

    def test_committed_run_with_lost_link_survives_new_settings_and_archiving(self):
        self.generate(self.task(), self.task(2))
        start = self.app.start_task

        def interrupted(*args, **kwargs):
            start(*args, **kwargs)
            raise RuntimeError('lost link')

        with patch.object(self.app, 'start_task', interrupted), self.assertRaises(RuntimeError):
            self.service.dispatch(self.plan['id'])
        original, = self.app.accessible_run_states()
        self.service.save(dict(self.service.settings(), tasks=[]))
        self.app.agents.archive(self.agent['id'], 1)
        restarted = self.application()
        preview = self.read(app=restarted)
        self.assertEqual((preview['schedule_revision'], preview['settings_revision'], preview['dispatch_state']), (1, 2, 'FAILED'))
        first, second = preview['items']
        self.assertEqual((first['status'], first['action'], first['run_id']), ('READY', 'EXISTING', original['run_id']))
        self.assertIn('归档', second['reason'])
        self.assertEqual(self.dispatch(preview)['items'][0]['run_id'], original['run_id'])
        self.assertEqual(len(self.app.accessible_run_states()), 1)
        with self.app.control_store.transaction() as db:
            db.execute("UPDATE workspace_daily_plans SET data=json_remove(data,'$.dispatch','$.excluded_count')")
        older = self.read()
        self.assertIsNone(older['dispatch_state'])
        self.assertEqual([i['action'] for i in older['items']], ['EXISTING', 'BLOCKED'])

    def test_unavailable_or_mismatched_run_never_offers_recreation_or_exposes_its_id(self):
        plan = self.generate(self.task())
        identity = self.service._run_id(plan, plan['items'][0])
        self.start(self.task(2), run_id=identity)
        for principal in (self.app.principal, 'other'):
            with self.app.control_store.transaction() as db:
                db.execute("UPDATE runs SET state=json_set(state,'$.task.principal',?)", (principal,))
            item, = self.read()['items']
            self.assertEqual(item['action'], 'BLOCKED')
            self.assertIsNone(item['run_id'])
            self.assertNotIn(identity, item['reason'])
        with self.app.control_store.transaction() as db:
            db.execute("""UPDATE workspace_daily_plans SET data=json_set(data,
                        '$.items[0].status','SKIPPED','$.items[0].existing_run_id',?)""", (identity,))
        item, = self.read()['items']
        self.assertEqual(item['action'], 'DUPLICATE')
        self.assertIsNone(item['run_id'])

    def test_same_plan_repeated_goals_and_legacy_business_targets_match_dispatch(self):
        agent = self.profile('change-assessment@2.0.0')
        business = self.task(3, agent_id=agent['id'])
        del business['execution_mode']
        self.generate(self.task(), self.task(change_id='another'), business, dict(business, change_id='other'))
        preview = self.read()
        self.assertEqual([item['action'] for item in preview['items']], ['CREATE', 'DUPLICATE', 'CREATE', 'CREATE'])
        self.assertIn('任务 1', preview['items'][1]['reason'])
        self.assertIsNone(preview['items'][1]['run_id'])
        actual = self.dispatch(preview)
        self.assertEqual([item['status'] for item in actual['items']], ['DISPATCHED', 'SKIPPED', 'DISPATCHED', 'DISPATCHED'])
        self.assertEqual(actual['items'][1]['existing_run_id'], actual['items'][0]['run_id'])
        self.dispatch(preview, 409)
        self.assertEqual([item['action'] for item in self.read()['items']], ['EXISTING', 'DUPLICATE', 'EXISTING', 'EXISTING'])
        self.assertEqual(len(self.app.accessible_run_states()), 3)

    def test_mixed_business_and_conversation_templates_use_actual_change_target(self):
        agent = self.profile('change-assessment@2.0.0')
        goal = '> 文件摘录\n> change-ignored\n评估 change-current'
        chat = self.task(agent_id=agent['id'], goal=goal)
        business = dict(chat, change_id='change-current')
        del business['execution_mode']
        self.generate(chat, business, dict(business, change_id='change-ignored'))
        preview = self.read()
        self.assertEqual([item['action'] for item in preview['items']], ['CREATE', 'DUPLICATE', 'CREATE'])
        actual = self.dispatch(preview)
        self.assertEqual([item['status'] for item in actual['items']], ['DISPATCHED', 'SKIPPED', 'DISPATCHED'])
        self.assertEqual(actual['items'][1]['existing_run_id'], actual['items'][0]['run_id'])

    def test_skill_withdrawal_blocks_fresh_dispatch_and_original_block_is_preserved(self):
        registry = self.app.skills()
        content = '---\nname: daily-review\ndescription: Review test documents\n---\nPrivate method, never in preview.'
        skill = registry.save({'folder': 'daily-review', 'revision': 0,
                               'files': {'SKILL.md': {'encoding': 'utf-8', 'content': content}}})
        registry.lifecycle(skill['id'], 1, 'publish')
        agent = self.app.save_agent(dict(transport.profile(), skill_bindings=[
            {'skill_id': skill['id'], 'version': 1, 'enabled': True}]))
        plan = self.generate(self.task(agent_id=agent['id']))
        before = self.read()
        self.assertEqual(before['items'][0]['action'], 'CREATE')
        registry.lifecycle(skill['id'], 2, 'withdraw')
        self.dispatch(before, 409)
        self.assertEqual(self.service.get(plan['id']), plan)
        after = self.read()
        self.assertEqual(after['items'][0]['action'], 'BLOCKED')
        self.assertIn('Skill', after['items'][0]['reason'])
        self.assertNotIn('Private method', json.dumps(after))
        saved = self.dispatch(after)['items'][0]
        self.assertEqual(saved['status'], 'BLOCKED')
        self.assertEqual(self.read()['items'][0]['reason'], saved['reason'])
        self.assertFalse(self.app.accessible_run_states())

    def test_missing_skill_directory_is_not_recreated_or_seeded_during_preview(self):
        binding = {'skill_id': 'skill-builtin-source-grounded-answer', 'version': 1, 'enabled': True}
        required = self.app.save_agent(dict(transport.profile(), skill_bindings=[binding]))
        disabled = self.app.save_agent(dict(transport.profile(), name='已停用方法',
                                            skill_bindings=[dict(binding, enabled=False)]))
        self.generate(self.task(1, agent_id=required['id']), self.task(2, agent_id=disabled['id']))
        with self.app.control_store.transaction() as db:
            db.execute('DROP TABLE skill_versions')
            db.execute('DROP TABLE skill_heads')
        with patch.object(self.app, 'control_store', Store(self.app.control_store.path, read_only=True)):
            first, second = self.read()['items']
        self.assertEqual((first['action'], second['action']), ('BLOCKED', 'CREATE'))
        self.assertIn('Skill', first['reason'])
        with self.app.control_store.read_snapshot() as db:
            self.assertFalse(db.execute("SELECT 1 FROM sqlite_master WHERE name IN ('skill_versions','skill_heads')").fetchone())

    def test_settings_and_profile_are_observed_from_the_same_read_snapshot(self):
        plan = self.generate(self.task())
        peer = self.application()
        before = self.read()
        store = self.app.control_store
        connect = store.connect
        changed = []

        def trace():
            db = connect()

            def update(sql):
                if 'FROM agent_profiles' in sql and not changed:
                    changed.append(peer.agents.archive(self.agent['id'], 1)['revision'])

            db.set_trace_callback(update)
            return db

        with patch.object(store, 'connect', side_effect=trace):
            self.assertEqual(self.read(), before)
        self.assertEqual(changed, [2])
        self.assertEqual(self.read()['items'][0]['action'], 'BLOCKED')
        self.assertEqual(self.service.get(plan['id']), plan)

    def test_bad_preview_ids_replaced_plan_and_empty_projection(self):
        plan = self.generate(self.task())
        before = self.read()
        for preview_id in (None, 1, True, [], {}, '', 'a' * 63, 'F' * 64, 'a' * 65):
            self.http(self.base + '/dispatch', {'schedule_revision': 1, 'preview_id': preview_id}, status=400)
        for revision in (False, -1, 1.0):
            self.http(self.base + '/dispatch', {'schedule_revision': revision, 'preview_id': before['preview_id']}, status=400)
        self.http(self.base + '/dispatch', {'preview_id': before['preview_id']}, status=400)
        self.dispatch(dict(before, preview_id='0' * 64), 409)
        self.assertEqual(self.service.get(plan['id']), plan)
        self.service.save(dict(self.service.settings(), tasks=[]))
        stale = self.read()
        self.assertEqual((stale['settings_revision'], stale['items'][0]['action']), (2, 'BLOCKED'))
        self.dispatch(stale, 409)
        replaced = self.service.generate(schedule.at('2026-01-05 21:00'))
        self.assertEqual(replaced['id'], plan['id'])
        self.assertEqual(self.read()['items'], [])
        self.dispatch(before, 409)
        self.dispatch(dict(before, schedule_revision=2), 409)
        self.assertEqual(self.service.get(plan['id']), replaced)


if __name__ == '__main__':
    unittest.main(verbosity=2)
