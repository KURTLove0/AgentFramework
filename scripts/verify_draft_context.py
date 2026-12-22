"""Check label-only lookups for local drafts with disposable task data."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import draft_context
from agent_framework.contracts import TaskContract
from agent_framework.definitions import default_definition
from agent_framework.runtime import legacy_registry_snapshot
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspaces import WorkspaceDeleted


class DraftContextTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='agent-draft-labels-')
        self.addCleanup(directory.cleanup)
        self.directory = directory.name
        self.app = self.application()
        self.store = self.app.control_store
        self.service = TaskConversations(self.app, self.store)
        self.agent = self.app.save_agent({
            'name': '草稿测试', 'revision': 0, 'description': '本地验收',
            'runtime': 'mock', 'model': '', 'options': {}, 'prompt': '私有配置',
            'skills': [], 'mcp_servers': [],
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        self.task = self.create('first')

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def create(self, key):
        return self.app.start_task({
            'goal': '首轮目标 ' + key, 'request_id': key, 'agent_id': self.agent['id'],
            'agent_revision': self.agent['revision'],
        }, start=False)['run']['run_id']

    def lookup(self, *ids):
        return draft_context.lookup(self.app, {'task_ids': list(ids)})

    def test_only_current_titles_and_archive_flags_in_request_order(self):
        second = self.create('second')
        self.app.runtime().run(self.task, self.app.tenant)
        self.app.archive_task(self.task, {'archived': True, 'revision': 0})
        self.app.rename_task(self.task, {'name': '重命名 <📦>', 'revision': 0})
        self.assertEqual(self.lookup(second, 'missing', self.task), {'tasks': [
            {'task_id': second, 'title': '首轮目标 second', 'archived': False},
            {'task_id': self.task, 'title': '重命名 <📦>', 'archived': True},
        ]})
        self.app.rename_task(self.task, {'name': '', 'revision': 1})
        self.assertEqual(self.lookup(self.task)['tasks'][0]['title'], '首轮目标 first')

    def test_virtual_root_header_only_and_registered_root(self):
        expected = {'tasks': [{'task_id': self.task, 'title': '首轮目标 first', 'archived': False}]}
        self.assertEqual(self.lookup(self.task), expected)
        self.service.abandon(self.task, {'request_id': 'unsent', 'revision': 1})
        self.assertEqual(self.lookup(self.task), expected)
        self.service.register(self.service.root(self.task))
        self.assertEqual(self.lookup(self.task), expected)
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET workspace='elsewhere'")
        self.assertEqual(self.lookup(self.task), {'tasks': []})

    def test_missing_child_and_nonconversation_have_identical_absence(self):
        self.app.runtime().run(self.task, self.app.tenant)
        with patch.object(self.app, 'schedule'):
            child = self.service.append(self.task, {
                'request_id': 'more', 'revision': 1, 'content': '私有追问',
            })['submission']['run_id']
        legacy = self.store.create(TaskContract(principal=self.app.principal),
                                   legacy_registry_snapshot(), 'normal')['run_id']
        self.assertNotIn('conversation', self.app.detail(legacy))
        self.assertEqual(self.lookup('missing', child, legacy), {'tasks': []})
        self.assertEqual(self.lookup(child, self.task, legacy), self.lookup(self.task))

    def test_unregistered_compiled_run_does_not_inherit_another_users_labels(self):
        run = self.app.create({'goal': '原始目标', 'start': False})['run']['run_id']
        self.assertEqual(self.app.detail(run)['conversation']['id'], run)
        with self.store.transaction() as db:
            for workspace, account in ((self.app.workspace['id'], 'other'), ('other', self.app.principal)):
                key = (self.app.tenant, workspace, account, run)
                db.execute("INSERT INTO task_names VALUES(?,?,?,?,'私有名称',1,0)", key)
                db.execute('INSERT INTO task_archives VALUES(?,?,?,?,1,1,0)', key)
        self.assertEqual(self.lookup(run), {'tasks': [
            {'task_id': run, 'title': '原始目标', 'archived': False},
        ]})

    def test_scope_boundaries_and_deleted_workspace(self):
        self.app.runtime().run(self.task, self.app.tenant)
        workspace = self.app.workspaces.save({
            'name': '第二空间', 'business': '测试', 'scenario': '隔离', 'description': '', 'revision': 0,
        })
        for other in (self.application(tenant='other'), self.application(principal='other'),
                      self.app.scoped(workspace['id'])):
            self.assertEqual(draft_context.lookup(other, {'task_ids': [self.task]}), {'tasks': []})
        current = self.app.workspace
        self.app.workspaces.lifecycle(current['id'], current['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            self.lookup(self.task)

    def test_untrusted_metadata_cannot_override_root_membership(self):
        state = self.store.load(self.app.tenant, self.task)
        for path, value in [
            ('run_id', 'another'), ('tenant_id', 'another'), ('task.tenant_id', 'another'),
            ('task.project_id', 'another'), ('task.principal', 'another'),
            ('task.conversation_context.task_id', 'another'), ('task.conversation_context.turn', 2),
        ]:
            with self.store.transaction() as db:
                db.execute('UPDATE runs SET state=json_set(?,?,?) WHERE id=?',
                           (json.dumps(state), '$.' + path, value, self.task))
            with self.subTest(path=path):
                self.assertEqual(self.lookup(self.task), {'tasks': []})

    def test_batch_uses_one_read_snapshot_with_no_registration_or_audit_writes(self):
        ids = ['missing-' + str(i) for i in range(99)] + [self.task]
        queries = []
        connect = self.store.connect

        def read_only():
            db = connect()
            db.execute('PRAGMA query_only=ON')
            db.set_trace_callback(queries.append)
            return db

        with patch.object(self.store, 'connect', side_effect=read_only) as opened, \
                patch.object(self.store, 'load', side_effect=AssertionError('loaded run')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('loaded task')):
            rows = self.lookup(*ids)['tasks']
        self.assertEqual([item['task_id'] for item in rows], [self.task])
        self.assertEqual(opened.call_count, 1)
        self.assertEqual(sum(q.strip().startswith('SELECT') for q in queries), 2)

    def test_validate_ids_and_reject_extra_payload_without_echoing_text(self):
        for request in (None, {}, [], {'task_ids': [self.task], 'content': '草稿原文'},
                        {'task_ids': self.task}, {'task_ids': []}, {'task_ids': [self.task] * 2},
                        {'task_ids': [str(i) for i in range(101)]},
                        *({'task_ids': [v]} for v in (None, 2, True, [], {}, '草稿原文', 'x' * 101))):
            with self.subTest(request=request), self.assertRaises(ValueError) as error:
                draft_context.lookup(self.app, request)
            self.assertNotIn('草稿原文', str(error.exception))


if __name__ == '__main__':
    unittest.main(verbosity=2)
