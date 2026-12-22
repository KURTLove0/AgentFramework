"""Check frozen-versus-current Agent reads on temporary mock executions."""
import json
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.store import Store
from agent_framework.workspaces import DEFAULT_WORKSPACE
from scripts import verify_agent_instruction_history as http_fixture, verify_task_source_agent as source_fixture


class RunAgentComparisonTests(unittest.TestCase):
    # Reuse the existing in-memory HTTP transport and real mock conversation,
    # without inheriting either fixture's other tests.
    http = http_fixture.AgentInstructionHistoryTests.http

    def setUp(self):
        self.fx = source_fixture.TaskSourceAgentTests()
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()
        self.app, self.store, self.task = self.fx.app, self.fx.store, self.fx.task
        self.frozen = self.fx.agent
        self.current = dict(self.frozen, archived=False)
        self.path = self.endpoint(self.task)

    @staticmethod
    def endpoint(identity):
        return f'/api/runs/{identity}/agent-comparison'

    def assert_current(self, expected, identity=None):
        identity = identity or self.task
        old = self.fx.http(identity)
        self.assertEqual(set(old), {'run_id', 'task_id', 'number', 'title', 'agent'})
        self.assertEqual(old['agent'], self.frozen)
        self.assertEqual(self.http(self.endpoint(identity)), dict(old, current=expected))

    def test_exact_frozen_turn_and_pinned_domain_after_edits_archive_restore(self):
        self.assert_current(self.current)
        turn = self.fx.followup()
        self.assertEqual(self.app.runtime().run(turn, self.app.tenant)['status'], 'SUCCEEDED')
        self.app.rename_task(self.task, {'name': '查看原始选项', 'revision': 0})
        self.app.archive_task(self.task, {'archived': True, 'revision': 1})
        domain = self.frozen['processing_domain']
        self.fx.domains.update(domain['id'], {'name': '修订业务范围', 'revision': 1, 'work_method': '未公开说明'})
        # Editing a reusable domain does not edit an Agent that has pinned it.
        self.assert_current(self.current, turn)
        edit = dict(self.fx.config, name='审阅', prompt='新指令 📌\n第二行', processing_domain_revision=2, revision=1)
        self.app.save_agent(edit, self.frozen['id'])
        current = dict(self.current, name=edit['name'], prompt=edit['prompt'], revision=2,
                       processing_domain=dict(domain, revision=2, name='修订业务范围'))
        self.assertEqual(self.http(self.endpoint(turn)), {
            'task_id': self.task, 'number': 2, 'title': '查看原始选项', 'run_id': turn,
            'agent': self.frozen, 'current': current})
        self.app.agents.archive(self.frozen['id'], 2)
        self.assert_current(dict(current, archived=True, revision=3), turn)
        self.assert_current(dict(current, archived=True, revision=3))
        self.app.agents.archive(self.frozen['id'], 3, False)
        self.assert_current(dict(current, revision=4))

    def test_session_owner_workspace_and_turn_checks_precede_the_comparison(self):
        turn = self.fx.followup()
        path = self.endpoint(turn)
        for token in (False, 'expired'):
            self.http(path + '/', token=token, status=403)
        self.http(path, extra=('X-Agent-Token: duplicate',), status=403)
        self.http(path, extra=('X-Agent-Workspace: workspace-default',), status=400)
        self.http(path, {}, status=405)
        for suffix in ('?agent_id=guess', '?workspace_id=other', '?revision=', '?turn=1'):
            self.http(path + suffix, status=400)
        hidden = self.http(self.endpoint('run-unknown'), status=404)
        other = self.app.workspaces.save({'name': '其他空间', 'business': '验收', 'scenario': '复核',
                                         'description': '', 'revision': 0})
        for options in ({'workspace': other['id']}, {'app': self.fx.application(principal='other')},
                        {'app': self.fx.application(tenant='other-tenant')}):
            self.assertEqual(self.http(path, status=404, **options), hidden)
        with self.store.transaction() as db:
            db.execute("UPDATE runs SET state=json_set(state,'$.task.principal','other') WHERE id=?", (self.task,))
        self.assertEqual(self.http(path, status=404), hidden)

    def test_missing_moved_or_pre_workspace_directory_never_matches_by_id_alone(self):
        other = self.app.workspaces.save({'name': '其他空间', 'business': '验收', 'scenario': '复核',
                                         'description': '', 'revision': 0})
        for tenant, space in ((self.app.tenant, other['id']), ('other-tenant', DEFAULT_WORKSPACE)):
            with self.store.transaction() as db:
                db.execute('UPDATE agent_profiles SET tenant=?, workspace_id=?', (tenant, space))
            self.assert_current(None)
        with self.store.transaction() as db:
            db.execute('DELETE FROM agent_profiles')
        self.assert_current(None)
        with self.store.transaction() as db:
            db.execute('DROP TABLE agent_profiles')
            db.execute('CREATE TABLE agent_profiles(tenant TEXT, id TEXT, revision INTEGER, data TEXT)')
        with patch.object(self.app, 'control_store', Store(self.store.path, read_only=True)):
            self.assert_current(None)
        with self.store.read_snapshot() as db:
            self.assertNotIn('workspace_id', {row[1] for row in db.execute('PRAGMA table_info(agent_profiles)')})

    def test_older_or_contradictory_same_revision_returns_only_the_frozen_copy(self):
        self.app.save_agent(dict(self.fx.config, revision=1, prompt='第二版'), self.frozen['id'])
        task = self.fx.start(agent_revision=2)
        with self.store.transaction() as db:
            db.execute('UPDATE agent_profiles SET revision=1')
        result = self.http(self.endpoint(task))
        self.assertEqual(result['agent'], dict(self.frozen, revision=2, prompt='第二版'))
        self.assertIsNone(result['current'])
        self.assert_current(None)
        with self.store.transaction() as db:
            db.execute("""UPDATE agent_profiles SET data=json_set(data,'$.prompt',?,
                          '$.processing_domain.name','别的领域')""", (self.frozen['prompt'],))
        self.assert_current(None)

    def test_malformed_current_profile_fails_closed_without_returning_extra_fields(self):
        with self.store.read_snapshot() as db:
            data = json.loads(db.execute('SELECT data FROM agent_profiles').fetchone()[0])
        broken = ['{', 'null', '[]', None, json.dumps(dict(data, definition='损坏'))]
        for key, value in (('prompt', {}), ('prompt', ' '), ('prompt', 'x\x00y'), ('name', '\ud800'),
                           ('name', []), ('runtime', 'unknown'),
                           ('model', {'token': 'hidden'}), ('processing_domain', []),
                           ('processing_domain', {}), ('processing_domain', {'revision': True, 'name': '错误'})):
            broken.append(json.dumps(dict(data, **{key: value})))
        for index, malformed in enumerate(broken):
            with self.subTest(index=index):
                with self.store.transaction() as db:
                    db.execute('UPDATE agent_profiles SET data=?,revision=2', (malformed,))
                self.assert_current(None)
        for revision, archived in ((2, 3), (2, None), (1.5, 0), (2**53, 0)):
            with self.store.transaction() as db:
                db.execute('UPDATE agent_profiles SET data=?,revision=?,archived=?', (json.dumps(data), revision, archived))
            self.assert_current(None)

    def test_no_directory_lookup_when_only_the_root_has_a_profile(self):
        turn = self.fx.followup()
        with self.store.transaction() as db:
            db.execute("UPDATE runs SET state=json_remove(state,'$.snapshot.agent_profile') WHERE id=?", (turn,))
        connect = self.store.connect
        statements = []

        def trace():
            db = connect()
            db.set_trace_callback(statements.append)
            return db

        with patch.object(self.store, 'connect', side_effect=trace):
            response = self.http(self.endpoint(turn))
        self.assertEqual(response, {'task_id': self.task, 'run_id': turn, 'title': source_fixture.GOAL,
                                    'number': 2, 'agent': None, 'current': None})
        self.assertNotIn('agent_profiles', ' '.join(statements))
        self.assert_current(self.current)

    def test_single_read_only_snapshot_during_concurrent_directory_edit(self):
        readonly = Store(self.store.path, read_only=True)
        connect = readonly.connect
        peer = self.fx.application()
        reads, commits = set(), []

        def trace():
            db = connect()

            def authorize(action, table, column, database, trigger):
                if action == sqlite3.SQLITE_READ:
                    reads.add(table)
                return sqlite3.SQLITE_OK

            def between_reads(sql):
                if 'FROM agent_profiles' in sql and not commits:
                    edit = dict(self.fx.config, revision=1, prompt='另一页的新指令')
                    commits.append(peer.save_agent(edit, self.frozen['id'])['revision'])

            db.set_trace_callback(between_reads)
            db.set_authorizer(authorize)
            return db

        with patch.object(self.app, 'control_store', readonly), patch.object(readonly, 'connect', side_effect=trace) as opened, \
                patch.object(self.app, 'scoped', side_effect=AssertionError('registry initialized')):
            result = self.http(self.path)
        self.assertEqual(opened.call_count, 1)
        self.assertEqual(commits, [2])
        self.assertEqual(reads, {'runs', 'workspaces', 'task_names', 'task_conversations',
                                 'task_conversation_turns', 'agent_profiles'})
        self.assertEqual(result['current'], self.current)
        self.assert_current(dict(self.current, revision=2, prompt='另一页的新指令'))


if __name__ == '__main__':
    unittest.main(verbosity=2)
