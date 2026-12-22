"""Process exactly one queued follow-up in an isolated mock workspace."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
from threading import Barrier, Event
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import verify_task_queue as fixtures
from agent_framework import task_message_edits, task_queue
from agent_framework.backups import create_backup, restore_backup
from agent_framework.runtime_config import ConfigConflict
from agent_framework.store import Store
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import APIError, Application


def request(snapshot):
    head = snapshot['queued'][0]
    return {'request_id': str(uuid4()), 'revision': snapshot['revision'],
            **{k: head[k] for k in ('number', 'run_id', 'edit_revision')}}


class QueueStepTests(unittest.TestCase):
    def setUp(self):
        # Reuse the mock fixture without inheriting the switch test methods.
        self.fx = fixtures.TaskQueueTests()
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()
        self.app, self.task, self.store = self.fx.app, self.fx.task, self.fx.store
        self.pause = fixtures.switch(1)
        self.fx.save(self.pause)
        self.head = self.fx.append(2, '只处理这条私有消息 📦')
        self.tail = self.fx.append(3, '保留下一条')
        self.before = self.fx.inspect()
        self.body = request(self.before)

    def step(self, body=None, app=None):
        return task_queue.step(app or self.app, self.task, self.body if body is None else body)

    def read(self, body=None):
        return task_queue.read_step(self.app, self.task, (body or self.body)['request_id'])

    def edit(self, app, content, number=2, revision=0):
        task_message_edits.update(app, self.task, number, {
            'request_id': str(uuid4()), 'revision': revision, 'content': content})

    def assert_unstarted(self):
        self.assertIsNone(self.read()['receipt'])
        self.assertFalse(any(e['kind'] == 'conversation.queue_stepped' for e in self.fx.events()))
        with self.store.read_snapshot() as db:
            for child in (self.head, self.tail):
                self.assertIsNone(db.execute('SELECT 1 FROM runs WHERE id=?', (child,)).fetchone())
                self.assertIsNone(db.execute('SELECT 1 FROM events WHERE run_id=?', (child,)).fetchone())

    def during_preparation(self, action, error=ConfigConflict):
        history = TaskConversations.history

        def interleave(service, *args):
            prepared = history(service, *args)
            if service.app is self.app:
                action()
            return prepared

        with patch.object(TaskConversations, 'history', interleave), patch.object(self.app, 'schedule') as schedule:
            with self.assertRaises(error):
                self.step()
            schedule.assert_not_called()

    def test_step_uses_edited_head_and_never_grants_automatic_continuation(self):
        self.edit(self.app, '已修改的内容\n第二行')
        before = self.fx.inspect()
        data = request(before)
        self.assertEqual(data['edit_revision'], 1)
        with patch.object(self.app, 'schedule') as schedule:
            result = self.step(data)
            self.assertEqual(result, {**before, 'revision': 6, 'queued': before['queued'][1:],
                                      'receipt': {**data, 'revision': 6}})
            self.assertEqual(self.step(data), result)
            self.assertEqual(self.read(data), result)
            self.assertEqual(self.store.load(self.app.tenant, self.head)['task']['goal'], before['queued'][0]['content'])
            with self.assertRaises(ConfigConflict):
                self.step(request(result))
            self.fx.assert_status('CREATED', True, 1)
            schedule.assert_called_once_with(self.head, automatic=True)
        self.fx.run_turn(self.head)
        self.fx.assert_status('QUEUE_PAUSED', True, 1)
        with patch.object(TaskConversations, 'dispatch') as dispatch:
            TaskConversations.tick(self.app)
            dispatch.assert_not_called()
        with patch.object(self.app, 'schedule') as schedule:
            final = self.step(request(result))
            self.assertTrue(final['paused'])
            self.assertEqual(final['queued'], [])
            self.assertEqual(self.step(data), {**final, 'receipt': result['receipt']})
            schedule.assert_called_once_with(self.tail, automatic=True)
        self.fx.run_turn(self.tail)
        self.fx.assert_status('SUCCEEDED', True, 0)
        self.assertEqual([e['data'] for e in self.fx.events() if e['kind'] == 'conversation.queue_stepped'],
                         [result['receipt'], final['receipt']])
        with self.store.read_snapshot() as db:
            columns = {r['name'] for r in db.execute('PRAGMA table_info(task_queue_step_receipts)')}
            self.assertEqual(columns, {'tenant', 'task_id', *result['receipt']})

    def test_live_completion_leaves_next_paused_until_explicit_resume(self):
        complete = Event()
        advance = self.app._advance_conversation

        def notify(run):
            advance(run)
            complete.set()

        with patch.object(self.app, '_advance_conversation', side_effect=notify):
            step = self.step()
            self.assertTrue(complete.wait(10))
        self.fx.assert_status('QUEUE_PAUSED', True, 1)
        self.assertEqual(self.store.load(self.app.tenant, self.head)['status'], 'SUCCEEDED')
        self.assertIsNone(self.app.job(self.tail))
        with patch.object(self.app, 'schedule') as schedule:
            resumed = self.fx.save(fixtures.switch(step['revision'], False))
            self.assertFalse(resumed['paused'])
            self.assertEqual(self.step(), {**resumed, 'receipt': step['receipt']})
            schedule.assert_called_once_with(self.tail, automatic=True)

    def test_strict_input_and_wrong_target_rejections(self):
        invalid = [None, [], {}, {**self.body, 'content': '不可指定内容'}, {**self.body, 'paused': True}]
        for key in self.body:
            invalid.append({k: v for k, v in self.body.items() if k != key})
        for key, values in (('number', (1, 0, 2.0, True, 2**53)), ('revision', (0, True, '4', 2**53)),
                            ('edit_revision', (-1, None, True, 0.0, 2**53)), ('run_id', (None, '', '../越界')),
                            ('request_id', ('', 1, 'AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA'))):
            invalid.extend({**self.body, key: value} for value in values)
        for bad in invalid:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                task_queue.step(self.app, self.task, bad)
        for bad in (None, '', 3, 'not-a-uuid'):
            with self.assertRaises(ValueError):
                task_queue.read_step(self.app, self.task, bad)
        for mismatch in ({'run_id': self.tail}, {'number': 3}, {'revision': 3}, {'edit_revision': 1},
                         {'number': 3, 'run_id': self.tail}):
            with self.assertRaises(ConfigConflict):
                self.step({**self.body, **mismatch})
        self.assertEqual(self.read(), self.before)
        self.assert_unstarted()

    def test_receipt_collisions_across_switches_and_different_commands(self):
        with self.assertRaises(ConfigConflict):
            self.step(dict(self.body, request_id=self.pause['request_id']))
        with patch.object(self.app, 'schedule') as schedule:
            result = self.step()
            self.assertIsNone(self.fx.inspect(self.body['request_id'])['receipt'])
            with self.assertRaises(ConfigConflict):
                self.fx.save({'request_id': self.body['request_id'], 'revision': 5, 'paused': False})
            for mismatch in ({'run_id': self.tail}, {'number': 3}, {'revision': 5}, {'edit_revision': 1}):
                with self.assertRaises(ConfigConflict):
                    self.step({**self.body, **mismatch})
            self.assertEqual(self.read(), result)
            schedule.assert_called_once_with(self.head, automatic=True)

    def test_running_queue_empty_queue_and_cancelled_head(self):
        with patch.object(self.app, 'has_job_capacity', return_value=False):
            running = self.fx.save(fixtures.switch(4, False))
        with self.assertRaises(ConfigConflict):
            self.step(request(running))
        self.fx.save(fixtures.switch(5))
        self.fx.service.cancel_queued(self.task, 2, {'revision': 6})
        with self.assertRaises(ConfigConflict):
            self.step(dict(self.body, revision=7))
        with patch.object(self.app, 'schedule') as schedule:
            done = self.step(request(self.fx.inspect()))
            schedule.assert_called_once_with(self.tail, automatic=True)
        self.fx.run_turn(self.tail)
        with self.assertRaises(ConfigConflict):
            self.step(dict(self.body, revision=done['revision']))
        self.assertEqual(self.fx.inspect()['queued'], [])

    def test_unavailable_skills_capacity_and_late_capacity_loss_keep_messages_editable(self):
        with patch.object(self.app, 'schedule') as schedule:
            for fault in (patch.object(self.app.agents, 'assert_skills_available', side_effect=ValueError('私有错误')),
                          patch.object(self.app, 'has_job_capacity', return_value=False),
                          patch.object(self.app, 'has_job_capacity', side_effect=[True, False])):
                with fault, self.assertRaises(ConfigConflict) as failure:
                    self.step()
                self.assertNotIn('私有错误', str(failure.exception))
                self.assertEqual(self.read(), self.before)
                self.assert_unstarted()
            schedule.assert_not_called()
        self.edit(self.app, '失败后重新修改')
        self.assertEqual(self.fx.inspect()['queued'][0]['content'], '失败后重新修改')

    def test_rollback_after_writing_receipt_removes_all_traces_of_acceptance(self):
        original = self.store.event

        def fail(*args):
            original(*args)
            if args[3] == 'conversation.queue_stepped':
                raise RuntimeError('模拟事务回滚')

        with patch.object(self.store, 'event', side_effect=fail), self.assertRaises(ConfigConflict):
            self.step()
        self.assertEqual(self.read(), self.before)
        self.assert_unstarted()
        with patch.object(self.app, 'schedule') as schedule:
            self.assertEqual(self.step()['receipt'], {**self.body, 'revision': 5})
            schedule.assert_called_once_with(self.head, automatic=True)

    def test_authorization_cleanup_review_execution_and_lease_are_not_bypassed(self):
        for status in ('RUNNING', 'WAITING_AUTH', 'NEEDS_REVIEW', 'RECONCILING', 'CREATED'):
            with self.store.transaction() as db:
                db.execute("UPDATE runs SET state=json_set(state,'$.status',?) WHERE id=?", (status, self.task))
            with self.subTest(status=status), self.assertRaises(ConfigConflict):
                self.step()
        with self.store.transaction() as db:
            db.execute("""UPDATE runs SET state=json_set(state,'$.status','SUCCEEDED'),
                           owner='other',lease_until=4102444800 WHERE id=?""", (self.task,))
        with self.assertRaises(ConfigConflict):
            self.step()
        with self.store.transaction() as db:
            db.execute("UPDATE runs SET owner=NULL,lease_until=0 WHERE id=?", (self.task,))
        with patch.dict(self.app.jobs, {self.task: {'active': True}}), self.assertRaises(ConfigConflict):
            self.step()
        with self.store.transaction() as db:
            db.execute("""UPDATE runs SET state=json_set(state,'$.cleanup_failure',json('{"kind":"pending"}'))
                          WHERE id=?""", (self.task,))
        with self.assertRaises(ConfigConflict):
            self.step()
        self.assert_unstarted()

    def test_permission_changed_during_preparation(self):
        def block():
            with self.store.transaction() as db:
                db.execute("UPDATE runs SET state=json_set(state,'$.status','NEEDS_REVIEW') WHERE id=?", (self.task,))

        self.during_preparation(block)
        self.assert_unstarted()

    def test_thread_ownership_changed_during_preparation(self):
        def transfer():
            with self.store.transaction() as db:
                db.execute("UPDATE task_conversations SET principal='other' WHERE id=?", (self.task,))

        self.during_preparation(transfer, KeyError)
        with self.assertRaises(KeyError):
            self.read()
        with self.store.transaction() as db:
            db.execute('UPDATE task_conversations SET principal=? WHERE id=?', (self.app.principal, self.task))
        self.assertEqual(self.read(), self.before)
        self.assert_unstarted()

    def test_edit_version_rechecked_even_if_an_old_writer_did_not_advance_thread(self):
        def historic_edit():
            with self.store.transaction() as db:
                content = self.before['queued'][0]['content']
                db.execute('INSERT INTO task_message_edits VALUES(?,?,?,?,?,?,?,?)',
                           (self.app.tenant, self.task, 2, 'historical-edit', 1, content, content, 1.0))

        self.during_preparation(historic_edit)
        self.assertEqual(self.read()['revision'], self.body['revision'])
        self.assertEqual(self.read()['queued'][0]['edit_revision'], 1)
        self.assert_unstarted()

    def test_edit_then_revert_during_preparation(self):
        other = self.fx.application()

        def change():
            self.edit(other, '临时版本')
            self.edit(other, self.before['queued'][0]['content'], revision=1)

        self.during_preparation(change)
        self.assertEqual(self.read()['queued'][0]['edit_revision'], 2)
        self.assert_unstarted()

    def test_other_message_changed_during_preparation(self):
        other = self.fx.application()
        self.during_preparation(lambda: self.edit(other, '后续消息的更改', number=3))
        self.assert_unstarted()

    def test_cancel_during_preparation(self):
        peer = TaskConversations(self.fx.application())
        self.during_preparation(lambda: peer.cancel_queued(self.task, 2, {'revision': 4}))
        self.assertEqual(self.read()['queued'], self.before['queued'][1:])
        self.assert_unstarted()

    def test_resume_and_pause_during_preparation(self):
        other = self.fx.application()

        def change():
            with patch.object(other, 'has_job_capacity', return_value=False):
                task_queue.update(other, self.task, fixtures.switch(4, False))
            task_queue.update(other, self.task, fixtures.switch(5))

        self.during_preparation(change)
        self.assertEqual(self.read()['revision'], 6)
        self.assert_unstarted()

    def test_automatic_dispatch_wins_during_preparation_without_creating_a_step_receipt(self):
        other = self.fx.application()
        with patch.object(other, 'schedule') as automatic:
            self.during_preparation(lambda: task_queue.update(other, self.task, fixtures.switch(4, False)))
            automatic.assert_called_once_with(self.head, automatic=True)
        result = self.read()
        self.assertIsNone(result['receipt'])
        self.assertFalse(result['paused'])
        self.assertEqual(result['queued'], self.before['queued'][1:])
        self.assertEqual(sum(event['kind'] == 'conversation.turn_created'
                             for event in self.store.events(self.app.tenant, self.head)), 1)
        with self.assertRaises(KeyError):
            self.store.load(self.app.tenant, self.tail)

    def compete(self, same_request):
        other = self.fx.application()
        barrier = Barrier(2, timeout=10)
        history = TaskConversations.history

        def parallel(service, *args):
            prepared = history(service, *args)
            barrier.wait()
            return prepared

        def run(app, data):
            try:
                return self.step(data, app)
            except ConfigConflict:
                return None

        other_data = self.body if same_request else dict(self.body, request_id=str(uuid4()))
        with patch.object(TaskConversations, 'history', parallel), patch.object(Application, 'schedule') as schedule, \
                ThreadPoolExecutor(max_workers=1) as workers:
            future = workers.submit(run, other, other_data)
            results = [run(self.app, self.body), future.result(timeout=10)]
            schedule.assert_called_once_with(self.head, automatic=True)
        self.assertEqual(len([e for e in self.fx.events() if e['kind'] == 'conversation.queue_stepped']), 1)
        self.assertEqual(self.fx.inspect()['queued'], self.before['queued'][1:])
        return results

    def test_concurrent_identical_request_shares_one_receipt(self):
        first, second = self.compete(True)
        self.assertEqual(first, second)
        self.assertEqual(first['receipt'], {**self.body, 'revision': 5})

    def test_concurrent_distinct_requests_do_not_take_the_next_message(self):
        self.assertEqual(self.compete(False).count(None), 1)

    def test_scope_checks_protect_reads_writes_and_replays(self):
        with patch.object(self.app, 'schedule'):
            self.step()
        space = self.app.workspaces.save({'name': '隔离空间', 'business': '测试', 'scenario': '隔离',
                                          'description': '', 'revision': 0})
        for app, identity in ((self.app, self.head), (self.app, self.fx.create()),
                              (self.fx.application(principal='other'), self.task),
                              (self.fx.application(tenant='other-tenant'), self.task),
                              (self.app.scoped(space['id']), self.task)):
            with self.assertRaises(KeyError):
                task_queue.step(app, identity, self.body)
            with self.assertRaises(KeyError):
                task_queue.read_step(app, identity, self.body['request_id'])

    def test_old_store_and_restart_recovers_only_the_committed_turn(self):
        with self.store.transaction() as db:
            db.execute('DROP TABLE task_queue_step_receipts')
        with patch.object(self.app, 'control_store', Store(self.store.path, read_only=True)):
            self.assertEqual(self.read(), self.before)
        self.app.close()
        self.app = self.fx.application()
        with patch.object(self.app, 'schedule', side_effect=APIError(503, '已创建，暂未调度')):
            accepted = self.step()
        self.app.close()
        backup = self.fx.root / 'step.zip'
        self.assertTrue(create_backup(self.fx.root / 'data', backup)['valid'])
        self.assertTrue(restore_backup(backup, self.fx.root / 'restored')['valid'])
        for folder in ('data', 'restored'):
            self.app = self.fx.application(folder)
            with patch.object(Application, 'schedule') as schedule:
                self.assertEqual(self.step(), accepted)
                schedule.assert_not_called()
                TaskConversations.tick(self.app)
                schedule.assert_called_once_with(self.head, automatic=True)
            self.assertEqual(self.app.runtime().run(self.head, self.app.tenant)['status'], 'SUCCEEDED')
            with patch.object(TaskConversations, 'dispatch') as dispatch:
                TaskConversations.tick(self.app)
                dispatch.assert_not_called()
            self.assertEqual(self.read(), accepted)

    def test_http_request_shape_tokens_and_read_only_verification(self):
        get = '/next/' + self.body['request_id']
        for token in (None, 'stale'):
            self.assertEqual(self.fx.request('/next', self.body, token)[0], 403)
            self.assertEqual(self.fx.request(get, token=token)[0], 403)
        self.assertEqual(self.fx.request(get), (200, self.before))
        self.assertEqual(self.fx.request(get+'?unknown=1')[0], 400)
        self.assertEqual(self.fx.request('/next', dict(self.body, number=3))[0], 409)
        self.assertEqual(self.fx.request('/next', dict(self.body, text='unexpected'))[0], 400)
        with patch.object(self.app, 'schedule') as schedule:
            status, packet = self.fx.request('/next', self.body)
            self.assertEqual(status, 200)
            self.assertEqual(packet['receipt'], {**self.body, 'revision': 5})
            self.assertEqual(self.fx.request(get), (200, packet))
            self.assertEqual(self.fx.request('/next', self.body), (200, packet))
            schedule.assert_called_once_with(self.head, automatic=True)


if __name__ == '__main__':
    unittest.main(verbosity=2)
