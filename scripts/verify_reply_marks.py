"""Exercise private reply marks with local mock tasks in temporary databases."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import reply_marks as marks, task_exports
from agent_framework.contracts import PolicyDenied
from agent_framework.definitions import default_definition
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspaces import WorkspaceDeleted


def mark(run_id, number=1, revision=0, marked=True):
    return dict(run_id=run_id, number=number, revision=revision, marked=marked)


class ReplyMarksTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='agent-reply-marks-')
        self.addCleanup(directory.cleanup)
        self.directory = directory.name
        self.app = self.application()
        self.store = self.app.control_store
        self.conversation = TaskConversations(self.app, self.store)
        self.agent = self.app.save_agent({
            'name': '回复标记测试', 'revision': 0, 'description': '临时测试',
            'runtime': 'mock', 'model': '', 'options': {}, 'prompt': '核对交付结果。',
            'skills': [], 'mcp_servers': [],
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        self.task = self.create('first')

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def create(self, request, *, finish=True):
        task = self.app.start_task({
            'goal': '不应保存在标记中的私有问题 ' + request,
            'agent_id': self.agent['id'], 'agent_revision': self.agent['revision'],
            'request_id': request,
        }, start=False)['run']['run_id']
        if finish:
            self.finish(task)
        return task

    def finish(self, run):
        self.assertEqual(self.app.runtime().run(run, self.app.tenant)['status'], 'SUCCEEDED')

    def follow_up(self, *, finish=True):
        with patch.object(self.app, 'schedule'):
            packet = self.conversation.append(self.task, {
                'content': '再核对一次。', 'revision': 1, 'request_id': 'follow-up',
            })
        run = packet['submission']['run_id']
        if finish:
            self.finish(run)
        return run

    def check_marks(self, *expected):
        packet = {'task_id': self.task, 'marks': list(expected)}
        self.assertEqual(marks.inspect(self.app, self.task), packet)
        self.assertEqual(self.app.detail(self.task)['reply_marks'], packet)

    def test_first_reply_before_registration_does_not_change_task_or_exports(self):
        self.check_marks()
        detail = self.app.detail(self.task)
        with patch('agent_framework.task_exports.time.time', return_value=detail['run']['updated_at']):
            before = task_exports.bundle_files(self.app, self.task)
            result = marks.update(self.app, self.task, mark(self.task))
            self.assertEqual(task_exports.bundle_files(self.app, self.task), before)
        saved = mark(self.task, revision=1)
        self.assertEqual(result, {'task_id': self.task, 'mark': saved})
        self.check_marks(saved)
        self.assertEqual(self.app.detail(self.task), {**detail, 'reply_marks': {'task_id': self.task, 'marks': [saved]}})
        with self.store.connect() as db:
            row = db.execute('SELECT * FROM reply_marks').fetchone()
            self.assertEqual(set(row.keys()), {'tenant', 'workspace', 'principal', 'task_id', 'number',
                                               'run_id', 'revision', 'marked'})
            self.assertFalse(db.execute('SELECT 1 FROM task_conversation_turns').fetchone())

    def test_per_reply_versions_and_unmarked_tombstones_survive_restart(self):
        child = self.follow_up()
        marks.update(self.app, self.task, mark(child, 2))
        marks.update(self.app, self.task, mark(self.task))
        first, second = mark(self.task, revision=1), mark(child, 2, 1)
        self.check_marks(first, second)
        marks.update(self.app, self.task, mark(self.task, revision=1, marked=False))
        removed = mark(self.task, revision=2, marked=False)
        self.check_marks(removed, second)
        self.app.close()
        self.app = self.application()
        self.check_marks(removed, second)
        with self.assertRaises(ConfigConflict):
            marks.update(self.app, self.task, mark(self.task))

    def test_adjacent_same_target_retries_only(self):
        noop = mark(self.task, marked=False)
        self.assertEqual(marks.update(self.app, self.task, noop)['mark'], noop)
        self.check_marks()
        first = marks.update(self.app, self.task, mark(self.task))
        for revision in (0, 1):
            self.assertEqual(marks.update(self.app, self.task, mark(self.task, revision=revision)), first)
        for revision in (0, 2):
            with self.assertRaises(ConfigConflict):
                marks.update(self.app, self.task, mark(self.task, revision=revision, marked=False))
        remove = mark(self.task, revision=1, marked=False)
        saved = marks.update(self.app, self.task, remove)
        self.assertEqual(marks.update(self.app, self.task, remove), saved)
        with self.assertRaises(ConfigConflict):
            marks.update(self.app, self.task, noop)
        self.check_marks(mark(self.task, revision=2, marked=False))

    def test_cross_task_and_child_aliases_are_rejected(self):
        child = self.follow_up()
        other = self.create('other')
        for data in [mark(other), mark(other, 2), mark(child), mark(self.task, 2), mark(child, 3)]:
            with self.subTest(data=data), self.assertRaises(ConfigConflict):
                marks.update(self.app, self.task, data)
        with self.assertRaises(KeyError):
            marks.update(self.app, child, mark(child, 2))
        with self.assertRaises(KeyError):
            marks.inspect(self.app, child)
        self.check_marks()
        self.assertEqual(marks.inspect(self.app, other)['marks'], [])

    def test_invalid_fields_and_unsafe_numbers_never_write(self):
        good = mark(self.task)
        invalid = [None, [], True, {}, {**good, 'body': 'text'}, {**good, 'task_id': self.task}]
        invalid.extend({k: v for k, v in good.items() if k != field} for field in good)
        for key, values in {
            'number': [None, True, 0, -1, 2**53, 1.0, '1'],
            'revision': [None, False, -1, 2**53, 0.0, '0'],
            'run_id': [None, False, '', 'bad/id', 'a' * 101],
            'marked': [None, 1, 0, 'true', []],
        }.items():
            invalid.extend({**good, key: value} for value in values)
        for data in invalid:
            with self.subTest(data=data), self.assertRaises(ValueError):
                marks.update(self.app, self.task, data)
        self.check_marks()

    def test_principal_tenant_workspace_and_deletion_boundaries(self):
        marks.update(self.app, self.task, mark(self.task))
        workspace = self.app.workspaces.save({
            'name': '另一个空间', 'business': '测试', 'scenario': '隔离', 'description': '', 'revision': 0,
        })
        for other in [self.application(principal='another-user'), self.application(tenant='another-tenant'),
                      self.app.scoped(workspace['id'])]:
            with self.assertRaises((KeyError, PolicyDenied)):
                marks.inspect(other, self.task)
            with self.assertRaises((KeyError, PolicyDenied)):
                marks.update(other, self.task, mark(self.task, revision=1, marked=False))
        self.check_marks(mark(self.task, revision=1))
        space = self.app.workspace
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            marks.inspect(self.app, self.task)
        with self.assertRaises(WorkspaceDeleted):
            marks.update(self.app, self.task, mark(self.task, revision=1, marked=False))

    def test_queued_cancelled_and_incomplete_replies(self):
        pending = self.create('pending', finish=False)
        with self.assertRaises(ConfigConflict):
            marks.update(self.app, pending, mark(pending))
        with patch.object(TaskConversations, 'dispatch', return_value=False):
            child = self.follow_up(finish=False)
        for cancelled in (False, True):
            if cancelled:
                self.conversation.cancel_queued(self.task, 2, {'revision': 2})
            with self.assertRaises(ConfigConflict):
                marks.update(self.app, self.task, mark(child, 2))
        self.check_marks()

    def test_saved_reply_and_cancellation_are_rechecked(self):
        with self.store.transaction() as db:
            db.execute('''INSERT INTO run_cancellations VALUES(?,?,1,0,0,?,?,NULL,NULL,NULL)''',
                       (self.app.tenant, self.task, self.app.principal, 'test'))
        with self.assertRaises(ConfigConflict):
            marks.update(self.app, self.task, mark(self.task))
        child = self.follow_up()
        for report in ('null', '{}', '{"content":"   "}', '{"sections":{"summary":""}}'):
            with self.store.transaction() as db:
                db.execute("UPDATE runs SET state=json_set(state,'$.report',json(?)) WHERE tenant_id=? AND id=?",
                           (report, self.app.tenant, child))
            with self.assertRaises(ConfigConflict):
                marks.update(self.app, self.task, mark(child, 2))
        self.check_marks()

    def test_snapshot_reads_and_archived_task_visibility(self):
        self.app.archive_task(self.task, {'revision': 0, 'archived': True})
        with self.store.read_snapshot() as db:
            self.assertEqual(marks.read(self.app, self.task, db)['marks'], [])
            marks.update(self.app, self.task, mark(self.task))
            self.assertEqual(marks.read(self.app, self.task, db)['marks'], [])
        self.check_marks(mark(self.task, revision=1))
        self.assertTrue(self.app.detail(self.task)['archive']['archived'])
        self.assertFalse(self.app.detail(self.task)['favorite']['favorited'])
        self.assertEqual(self.app.runs()['filtered_total'], 0)

    def test_concurrent_same_and_different_turns(self):
        other = self.application()
        child = self.follow_up()
        barrier = Barrier(2, timeout=10)

        def update(app, data):
            barrier.wait()
            return marks.update(app, self.task, data)

        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(update, other, mark(self.task))
            self.assertEqual(update(self.app, mark(self.task)), first.result(timeout=10))
            second = pool.submit(update, other, mark(child, 2))
            update(self.app, mark(self.task, revision=1, marked=False))
            self.assertEqual(second.result(timeout=10)['mark'], mark(child, 2, 1))
        self.check_marks(mark(self.task, revision=2, marked=False), mark(child, 2, 1))


if __name__ == '__main__':
    unittest.main(verbosity=2)
