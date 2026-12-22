"""Verify message receipts and recovery against disposable SQLite databases."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import task_message_edits
from agent_framework.contracts import PolicyDenied, TaskContract
from agent_framework.definitions import default_definition
from agent_framework.runtime import legacy_registry_snapshot
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspaces import WorkspaceDeleted


class MessageRecoveryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='agent-message-recovery-')
        self.addCleanup(temporary.cleanup)
        self.directory = temporary.name
        self.app = self.application()
        self.service = TaskConversations(self.app)
        agent = self.app.save_agent({
            'name': '测试助手', 'description': '回执核对', 'runtime': 'mock',
            'model': '', 'options': {}, 'prompt': '核对资料。', 'skills': [],
            'mcp_servers': [], 'revision': 0,
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        packet = self.app.start_task({
            'goal': '了解项目进度', 'agent_id': agent['id'],
            'agent_revision': agent['revision'], 'request_id': 'first',
        }, start=False)
        self.task = packet['run']['run_id']
        self.original = {'request_id': 'message-1', 'revision': 1}
        self.payload = {**self.original, 'content': '核对交付时间'}

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def finish_first_turn(self):
        self.assertEqual(self.app.runtime().run(self.task, self.app.tenant)['status'], 'SUCCEEDED')
        self.service.register(self.service.root(self.task))

    def assert_abandoned(self, packet, revision=2):
        self.assertEqual(set(packet), {'abandoned', 'detail'})
        self.assertEqual(packet['abandoned'], {'task_id': self.task, **self.original})
        self.assertEqual(packet['detail']['conversation']['revision'], revision)

    def test_unstarted_task_stays_unstarted_even_after_restart(self):
        before = self.app.detail(self.task)
        self.assert_abandoned(self.service.abandon(self.task, self.original))
        restarted = self.application()
        service = TaskConversations(restarted)
        with patch.object(TaskConversations, 'dispatch') as dispatch:
            self.assert_abandoned(service.abandon(self.task, self.original))
            with self.assertRaises(ConfigConflict):
                service.append(self.task, self.payload)
            TaskConversations.tick(restarted)
            dispatch.assert_not_called()
        after = restarted.detail(self.task)
        self.assertEqual(after['events'], before['events'])
        self.assertEqual(after['conversation'], {**before['conversation'], 'revision': 2})
        self.assertEqual(restarted.runs()['runs'][0]['status'], 'CREATED')
        with self.assertRaises(KeyError):
            service.message_submission(self.task, 'message-1')

    def test_abandon_keeps_archive_events_and_edit_time(self):
        self.finish_first_turn()
        self.app.archive_task(self.task, {'archived': True, 'revision': 0})
        before = self.app.detail(self.task)
        with patch.object(TaskConversations, 'dispatch') as dispatch:
            packet = self.service.abandon(self.task, self.original)
            self.assert_abandoned(packet)
            after = packet['detail']
            self.assertEqual(after['archive'], before['archive'])
            self.assertEqual(after['events'], before['events'])
            self.assertEqual(after['conversation'], {**before['conversation'], 'revision': 2})
            dispatch.assert_not_called()
            new = self.service.append(self.task, {'request_id': 'message-2', 'revision': 2, 'content': '新要求'})
            self.assertFalse(new['archive']['archived'])
            self.assert_abandoned(self.service.abandon(self.task, self.original), revision=3)
            with self.assertRaises(ConfigConflict):
                self.service.append(self.task, self.payload)

    def test_post_lookup_and_abandon_return_original_receipt_after_edits(self):
        self.finish_first_turn()
        with patch.object(TaskConversations, 'dispatch', return_value=False):
            posted = self.service.append(self.task, self.payload)
            receipt = posted['submission']
            turn = posted['conversation']['turns'][1]
            self.assertEqual(receipt, {
                'task_id': self.task, 'request_id': 'message-1', 'turn': 2,
                'run_id': turn['run_id'], 'content': self.payload['content'], 'accepted_at': turn['created_at'],
            })
            self.assertEqual(posted['run']['run_id'], self.task)
            task_message_edits.update(self.app, self.task, 2, {
                'content': '新的时间', 'revision': 0, 'request_id': 'edit-1',
            })
            duplicate = self.service.append(self.task, self.payload)
            self.assertEqual(duplicate['submission'], receipt)
            with self.assertRaises(ConfigConflict):
                self.service.append(self.task, {**self.payload, 'content': '新的时间'})
        with patch.object(TaskConversations, 'dispatch') as dispatch:
            result = self.service.abandon(self.task, self.original)
            self.assertEqual(result, self.service.message_submission(self.task, 'message-1'))
            self.assertEqual(result['submission'], receipt)
            self.assertEqual(result['detail']['conversation']['turns'][1]['content'], '新的时间')
            self.assertEqual(result['detail']['conversation']['revision'], 3)
            dispatch.assert_not_called()

    def test_abandon_reads_one_snapshot_during_later_send(self):
        other = TaskConversations(self.application())
        detail = self.app.detail

        def read_during_new_send(identity, *, db):
            other.append(self.task, {**self.payload, 'revision': 2})
            return detail(identity, db=db)

        with patch.object(TaskConversations, 'dispatch', return_value=False), \
                patch.object(self.app, 'detail', side_effect=read_during_new_send):
            packet = self.service.abandon(self.task, self.original)
        self.assert_abandoned(packet)
        self.assertEqual(len(packet['detail']['conversation']['turns']), 1)
        self.assertEqual(self.service.view(self.task)['revision'], 3)
        accepted = self.service.abandon(self.task, self.original)
        self.assertEqual(accepted['submission']['turn'], 2)

    def test_concurrent_send_and_abandon_are_mutually_exclusive(self):
        # Separate Application instances share SQLite but have independent locks.
        other = TaskConversations(self.application())
        ready = Barrier(2, timeout=10)

        def send():
            ready.wait()
            try:
                return other.append(self.task, self.payload)
            except ConfigConflict:
                return None

        with patch.object(TaskConversations, 'dispatch', return_value=False), \
                ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(send)
            ready.wait()
            packet = self.service.abandon(self.task, self.original)
            sent = future.result(timeout=10)
        self.assertEqual(packet['detail']['conversation']['revision'], 2)
        if sent is None:
            self.assert_abandoned(packet)
            self.assertEqual(len(self.service.view(self.task)['turns']), 1)
        else:
            self.assertEqual(packet['submission'], sent['submission'])
            self.assertEqual(len(self.service.view(self.task)['turns']), 2)

    def test_cancelled_tail_does_not_hide_failure_and_retry_can_be_reissued(self):
        self.finish_first_turn()
        with patch.object(TaskConversations, 'dispatch', return_value=False):
            self.service.append(self.task, self.payload)
            self.service.append(self.task, {'revision': 2, 'request_id': 'message-2', 'content': '多余消息'})
            self.service.cancel_queued(self.task, 3, {'revision': 3})
        with patch.object(self.app.agents, 'assert_skills_available', side_effect=ValueError('技能不可用')):
            self.service.dispatch(self.task)
        failed = self.app.detail(self.task)['conversation']
        self.assertTrue(failed['turns'][2]['cancelled_queue'])
        self.assertEqual(failed['turns'][1]['status'], 'ERROR')
        attention = self.app.attention()['tasks'][0]
        self.assertEqual(attention['attention_kind'], 'failed')
        for item in (failed, attention, self.app.runs()['runs'][0], self.service.export(self.task)):
            self.assertEqual((item['status'], item['last_error']), ('FAILED', '技能不可用'))
        old = {'revision': failed['revision']}
        for _ in range(2):
            result = self.service.abandon(self.task, old, retry_of=2)
            self.assertEqual(result['abandoned'], {'task_id': self.task, 'request_id': 'retry:2', **old})
            self.assertEqual(result['detail']['conversation']['revision'], old['revision'] + 1)
        with self.assertRaises(ConfigConflict):
            self.service.retry(self.task, 2, old)
        with self.assertRaises(KeyError):
            self.service.retry_submission(self.task, 2)
        with patch.object(TaskConversations, 'dispatch', return_value=False):
            retried = self.service.retry(self.task, 2, {'revision': old['revision'] + 1})
            receipt = retried['submission']
            self.assertEqual(receipt['request_id'], 'retry:2')
            self.assertEqual(receipt['content'], self.payload['content'])
            self.assertEqual(receipt['turn'], 4)
            self.assertEqual(self.service.retry(self.task, 2, old)['submission'], receipt)
            self.assertEqual(self.service.retry_submission(self.task, 2)['submission'], receipt)
            self.assertEqual(self.service.abandon(self.task, old, retry_of=2)['submission'], receipt)
        with patch.object(self.app, 'schedule') as schedule:
            self.assertTrue(self.service.dispatch(self.task))
            schedule.assert_called_once_with(receipt['run_id'], automatic=True)
        self.app.runtime().run(receipt['run_id'], self.app.tenant)
        self.assertEqual(self.service.view(self.task)['status'], 'SUCCEEDED')
        self.assertEqual(self.app.attention()['tasks'], [])

    def test_invalid_or_reserved_requests_have_no_effect(self):
        for bad in (None, {}, self.payload, {**self.original, 'request_id': 'retry:1'},
                    {**self.original, 'revision': True}, {**self.original, 'revision': 0}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.service.abandon(self.task, bad)
        with self.assertRaises(ValueError):
            self.service.abandon(self.task, {'revision': 1}, retry_of=False)
        with self.assertRaises(KeyError):
            self.service.abandon(self.task, {'revision': 1}, retry_of=22)
        with self.assertRaises(ConfigConflict):
            self.service.abandon(self.task, {**self.original, 'revision': 2})
        initial = {'request_id': 'initial-' + self.task, 'revision': 1}
        with self.assertRaises(ConfigConflict):
            self.service.abandon(self.task, initial)
        with self.assertRaises(ConfigConflict):
            self.service.append(self.task, {**initial, 'content': '了解项目进度'})
        with self.assertRaises(KeyError):
            self.service.message_submission(self.task, initial['request_id'])
        legacy = self.app.control_store.create(TaskContract(principal=self.app.principal),
                                               legacy_registry_snapshot(), 'normal')
        with self.assertRaises(ValueError):
            self.service.abandon(legacy['run_id'], self.original)
        with self.app.control_store.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM task_conversations').fetchone()[0], 0)

    def test_workspace_and_principal_boundaries(self):
        self.finish_first_turn()
        workspace = self.app.workspaces.save({
            'name': '另一空间', 'business': '测试', 'scenario': '隔离', 'description': '', 'revision': 0,
        })
        for other in (self.app.scoped(workspace['id']), self.application(principal='someone-else')):
            with self.assertRaises(PolicyDenied):
                TaskConversations(other).abandon(self.task, self.original)
        with self.assertRaises(KeyError):
            TaskConversations(self.application(tenant='other-tenant')).abandon(self.task, self.original)
        self.assertEqual(self.service.view(self.task)['revision'], 1)
        current = self.app.workspace
        self.app.workspaces.lifecycle(current['id'], current['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            self.service.abandon(self.task, self.original)


if __name__ == '__main__':
    unittest.main(verbosity=2)
