"""Verify follow-up dispatch controls in disposable SQLite workspaces."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPMessage
from io import BytesIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Barrier, Event
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import task_cleanup, task_message_edits, task_queue
from agent_framework.backups import create_backup, restore_backup
from agent_framework.definitions import default_definition
from agent_framework.runtime_config import ConfigConflict
from agent_framework.store import Store
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application, Handler
from agent_framework.workspaces import WorkspaceDeleted


def switch(revision, paused=True):
    return {'request_id': str(uuid4()), 'revision': revision, 'paused': paused}


class TaskQueueTests(unittest.TestCase):
    def application(self, directory='data', **options):
        app = Application(self.root / directory, **options)
        self.addCleanup(app.close)
        return app

    def setUp(self):
        temp = TemporaryDirectory(prefix='agent-task-queue-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.app = self.application()
        self.store = self.app.control_store
        self.service = TaskConversations(self.app, self.store)
        self.agent = self.app.save_agent({
            'name': '交接助手', 'description': '核对资料', 'runtime': 'mock', 'model': '',
            'options': {}, 'prompt': '核对交付记录。', 'skills': [], 'mcp_servers': [],
            'revision': 0, 'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        self.task = self.create()
        self.run_turn(self.task)
        self.service.register(self.service.root(self.task))

    def create(self):
        packet = self.app.start_task({
            'goal': '核对外仓到货情况', 'agent_id': self.agent['id'],
            'agent_revision': self.agent['revision'], 'request_id': str(uuid4()),
        }, start=False)
        return packet['run']['run_id']

    def run_turn(self, run):
        self.assertEqual(self.app.runtime().run(run, self.app.tenant)['status'], 'SUCCEEDED')

    def inspect(self, request=None):
        return task_queue.read(self.app, self.task, request)

    def save(self, payload):
        return task_queue.update(self.app, self.task, payload)

    def append(self, revision, content='跟进第一批货物'):
        return self.service.append(self.task, {'revision': revision, 'content': content,
                                               'request_id': str(uuid4())})['submission']['run_id']

    def assert_status(self, status, paused, count):
        view = self.service.view(self.task)
        self.assertTrue(view['queue_available'])
        for item in (view, self.service.summary_state(self.service.root(self.task)),
                     next(r for r in self.app.runs()['runs'] if r['run_id'] == self.task)):
            self.assertEqual((item['status'], item['queue_paused'], item['queued_count']),
                             (status, paused, count))

    def events(self):
        return [event for event in self.store.events(self.app.tenant, self.task)
                if event['kind'].startswith('conversation.queue_')]

    def test_empty_pause_replay_and_metadata_only_receipts(self):
        initial = {'task_id': self.task, 'paused': False, 'revision': 1,
                   'queued': [], 'updated_at': None, 'receipt': None}
        self.assertEqual(self.inspect(), initial)
        pause = switch(1)
        self.assertEqual(self.inspect(pause['request_id']), initial)
        saved = self.save(pause)
        self.assertEqual(saved, {**initial, 'revision': 2, 'paused': True, 'updated_at': saved['updated_at'],
                                 'receipt': {**pause, 'revision': 2}})
        self.assertGreater(saved['updated_at'], 0)
        self.assertEqual(self.save(pause), saved)
        self.assert_status('SUCCEEDED', True, 0)
        self.assertTrue(self.service.view(self.task)['can_reply'])
        resumed = self.save(switch(2, False))
        self.assert_status('SUCCEEDED', False, 0)
        replay = self.save(pause)
        self.assertEqual(replay, {**resumed, 'receipt': saved['receipt']})
        self.assertEqual(replay, self.inspect(pause['request_id']))
        self.assertEqual([(e['kind'], e['data']) for e in self.events()], [
            ('conversation.queue_paused', saved['receipt']), ('conversation.queue_resumed', resumed['receipt'])])
        with self.store.read_snapshot() as db:
            self.assertEqual({c['name'] for c in db.execute('PRAGMA table_info(task_queue_receipts)')},
                             {'tenant', 'task_id', 'request_id', 'paused', 'revision'})

    def test_only_new_followups_wait_and_resume_uses_edited_content_in_order(self):
        self.save(switch(1))
        with patch.object(self.app, 'schedule') as schedule:
            first = self.append(2)
            self.append(3, '移除这一条')
            last = self.append(4, '跟进第二批')
            task_message_edits.update(self.app, self.task, 2, {'revision': 0, 'request_id': 'edit',
                                                               'content': '跟进第一批 📦\n复核件数'})
            self.service.cancel_queued(self.task, 3, {'revision': 6})
            self.assertFalse(self.service.dispatch(self.task))
            schedule.assert_not_called()
            expected = [{'number': 2, 'run_id': first, 'content': '跟进第一批 📦\n复核件数', 'edit_revision': 1},
                        {'number': 4, 'run_id': last, 'content': '跟进第二批', 'edit_revision': 0}]
            self.assertEqual(self.inspect()['queued'], expected)
            self.assert_status('QUEUE_PAUSED', True, 2)
            attention = self.app.attention()['tasks']
            self.assertEqual([(r['run_id'], r['attention_kind'], r['queued_count']) for r in attention],
                             [(self.task, 'queue', 2)])
            with self.assertRaises(ConfigConflict):
                self.app.archive_task(self.task, {'archived': True, 'revision': 3})
            with self.assertRaises(ConfigConflict):
                self.save(switch(5, False))
            resume = switch(7, False)
            result = self.save(resume)
            self.assertEqual(result['queued'], expected[1:])
            self.assertEqual(self.save(resume), result)
            schedule.assert_called_once_with(first, automatic=True)
            self.assertEqual(self.store.load(self.app.tenant, first)['task']['goal'], expected[0]['content'])
            self.assert_status('CREATED', False, 1)
            self.run_turn(first)
            self.assertTrue(self.service.dispatch(self.task))
            schedule.assert_called_with(last, automatic=True)
            self.assertEqual(schedule.call_count, 2)
            self.run_turn(last)
        self.assert_status('SUCCEEDED', False, 0)
        self.assertEqual([t['status'] for t in self.service.view(self.task)['turns']],
                         ['SUCCEEDED', 'SUCCEEDED', 'CANCELLED', 'SUCCEEDED'])

    def test_payload_ids_versions_and_same_state_conflicts(self):
        data = switch(1)
        for bad in (None, [], {}, {**data, 'content': '不可写入'}, {'revision': 1, 'paused': True},
                    dict(data, paused=1), dict(data, paused=None), dict(data, paused='true'),
                    *(dict(data, revision=v) for v in [True, None, 0, -1, 1.0, 2**53])):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.save(bad)
        for bad in ('', 7, {}, '0' * 36, 'aaaaaaaa-aaaa-5aaa-aaaa-aaaaaaaaaaaa',
                    'aaaaaaaa-aaaa-4aaa-1aaa-aaaaaaaaaaaa', 'AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA'):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.inspect(bad)
            with self.assertRaises(ValueError):
                self.save(dict(data, request_id=bad))
        with self.assertRaises(ConfigConflict):
            self.save(switch(1, False))
        saved = self.save(data)
        for collision in (switch(1), switch(2), switch(3, False), dict(data, revision=2), dict(data, paused=False)):
            with self.assertRaises(ConfigConflict):
                self.save(collision)
        with self.assertRaises(ConfigConflict):
            self.append(1)
        self.assertEqual(saved, self.inspect(data['request_id']))
        self.assertEqual(len(self.events()), 1)

    def test_unregistered_or_header_only_task_is_never_started(self):
        identity = self.create()
        for revision in (1, 2):
            self.assertFalse(self.service.view(identity)['queue_available'])
            with self.assertRaises(KeyError):
                task_queue.read(self.app, identity)
            with self.assertRaises(KeyError):
                task_queue.update(self.app, identity, switch(revision))
            if revision == 1:
                self.service.abandon(identity, {'request_id': 'unsent', 'revision': 1})
        with patch.object(TaskConversations, 'dispatch') as dispatch:
            TaskConversations.tick(self.app)
            dispatch.assert_not_called()
        self.assertEqual(self.service.root(identity)['status'], 'CREATED')

    def test_resuming_empty_queue_does_not_start_existing_or_unrelated_runs(self):
        old = self.create()
        self.service.register(self.service.root(old))
        with patch.object(self.app, 'schedule'):
            child = self.append(1)
        self.assert_status('CREATED', False, 0)
        with patch.object(Application, 'schedule') as schedule, patch.object(TaskConversations, 'dispatch') as dispatch:
            for task, revision in ((self.task, 2), (old, 1)):
                paused = task_queue.update(self.app, task, switch(revision))
                self.assertEqual(paused['queued'], [])
                resume = switch(revision+1, False)
                result = task_queue.update(self.app, task, resume)
                self.assertFalse(result['paused'])
                self.assertEqual(task_queue.update(self.app, task, resume), result)
            dispatch.assert_not_called()
            schedule.assert_not_called()
        for run in (child, old):
            self.assertEqual(self.store.load(self.app.tenant, run)['status'], 'CREATED')
        with patch.object(Application, 'schedule') as schedule:
            TaskConversations.tick(self.app)
            self.assertCountEqual([call.args[0] for call in schedule.call_args_list], [child, old])

    def test_retry_of_failed_turn_stays_queued_while_paused(self):
        with patch.object(self.app.agents, 'assert_skills_available', side_effect=ValueError('技能暂不可用')):
            self.append(1)
        self.assert_status('FAILED', False, 0)
        self.save(switch(2))
        self.assert_status('FAILED', True, 0)
        with patch.object(self.app, 'schedule') as schedule:
            receipt = self.service.retry(self.task, 2, {'revision': 3})['submission']
            self.assertEqual(self.service.retry(self.task, 2, {'revision': 3})['submission'], receipt)
            self.assert_status('QUEUE_PAUSED', True, 1)
            self.assertEqual(self.inspect()['queued'][0]['number'], 3)
            schedule.assert_not_called()
            self.save(switch(4, False))
            schedule.assert_called_once_with(receipt['run_id'], automatic=True)

    def test_scoped_to_registered_root_principal_project_and_tenant(self):
        pause = switch(1)
        self.save(pause)
        child = self.append(2, '私有的排队内容')
        other = self.app.workspaces.save({'name': '隔离空间', 'business': '测试', 'scenario': '隔离',
                                          'description': '', 'revision': 0})
        for app, identity in ((self.application(principal='other'), self.task),
                              (self.app.scoped(other['id']), self.task),
                              (self.application(tenant='other-tenant'), self.task),
                              (self.app, child), (self.app, 'missing')):
            with self.assertRaises(KeyError):
                task_queue.read(app, identity, pause['request_id'])
            with self.assertRaises(KeyError):
                task_queue.update(app, identity, pause)
        self.assertEqual(self.inspect()['revision'], 3)
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET principal='other'")
        with self.assertRaises(KeyError):
            self.inspect()
        with self.assertRaises(KeyError):
            task_queue.read(self.application(principal='other'), self.task)

    def test_soft_deleted_workspace_fences_receipt_lookup_and_replay(self):
        pause = switch(1)
        self.save(pause)
        current = self.app.workspace
        self.app.workspaces.save({'name': '保留空间', 'business': '测试', 'scenario': '隔离',
                                  'description': '', 'revision': 0})
        self.app.workspaces.lifecycle(current['id'], current['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            self.inspect(pause['request_id'])
        with self.assertRaises(WorkspaceDeleted):
            self.save(pause)

    def test_switch_revision_receipt_and_event_rollback_together(self):
        request = switch(1)
        initial = self.inspect()
        with patch.object(self.store, 'event', side_effect=RuntimeError('故障注入')):
            with self.assertRaises(RuntimeError):
                self.save(request)
        self.assertEqual(self.inspect(request['request_id']), initial)
        self.assertEqual(self.events(), [])
        self.assertEqual(self.save(request)['revision'], 2)

    def test_two_writers_and_duplicate_resume_start_just_one_turn(self):
        other = self.application()

        def concurrent(left, right):
            barrier = Barrier(2, timeout=10)

            def update(app, data):
                barrier.wait()
                try:
                    return task_queue.update(app, self.task, data)
                except ConfigConflict:
                    return None

            with ThreadPoolExecutor(max_workers=1) as workers:
                future = workers.submit(update, other, right)
                return [update(self.app, left), future.result(timeout=10)]

        winners = [result for result in concurrent(switch(1), switch(1)) if result]
        self.assertEqual(len(winners), 1)
        child = self.append(2)
        resume = switch(3, False)
        with patch.object(Application, 'schedule') as schedule:
            results = concurrent(resume, resume)
            schedule.assert_called_once_with(child, automatic=True)
        self.assertEqual([result['receipt'] for result in results], [{**resume, 'revision': 4}] * 2)
        self.assertEqual(len(self.events()), 2)

    def test_pause_preempts_the_same_worker_before_accepting_a_turn(self):
        with patch.object(self.app, 'has_job_capacity', return_value=False):
            child = self.append(1)
        history = self.service.history
        preparing, release = Event(), Event()

        def delayed(*args):
            preparing.set()
            self.assertTrue(release.wait(10))
            return history(*args)

        with patch.object(self.service, 'history', side_effect=delayed), patch.object(self.app, 'schedule') as schedule, \
                ThreadPoolExecutor(max_workers=1) as workers:
            future = workers.submit(self.service.dispatch, self.task)
            try:
                self.assertTrue(preparing.wait(10))
                self.save(switch(2))
            finally:
                release.set()
            self.assertFalse(future.result(timeout=10))
            schedule.assert_not_called()
        self.assert_status('QUEUE_PAUSED', True, 1)
        with self.assertRaises(KeyError):
            self.store.load(self.app.tenant, child)

    def test_competing_preparations_only_the_creator_schedules(self):
        with patch.object(self.app, 'has_job_capacity', return_value=False):
            child = self.append(1)
        other = TaskConversations(self.application())
        barrier = Barrier(2, timeout=10)
        history = TaskConversations.history

        def parallel(service, *args):
            context = history(service, *args)
            barrier.wait()
            return context

        with patch.object(TaskConversations, 'history', parallel), patch.object(Application, 'schedule') as schedule, \
                ThreadPoolExecutor(max_workers=1) as workers:
            future = workers.submit(other.dispatch, self.task)
            outcomes = [self.service.dispatch(self.task), future.result(timeout=10)]
            self.assertCountEqual(outcomes, [True, False])
            schedule.assert_called_once_with(child, automatic=True)
        self.assertEqual(sum(event['kind'] == 'conversation.turn_created'
                             for event in self.store.events(self.app.tenant, child)), 1)

    def test_pause_and_resume_fence_stale_preparation_and_failure(self):
        other = self.application()
        with patch.object(self.app, 'has_job_capacity', return_value=False):
            child = self.append(1)
        history = self.service.history

        for revision, fail in ((2, False), (4, True)):
            def interrupted(*args):
                task_queue.update(other, self.task, switch(revision))
                task_queue.update(other, self.task, switch(revision+1, False))
                if fail:
                    raise ValueError('过期准备过程的错误')
                return history(*args)

            with patch.object(other, 'has_job_capacity', return_value=False), \
                    patch.object(self.service, 'history', side_effect=interrupted), \
                    patch.object(self.app, 'schedule') as schedule:
                self.assertFalse(self.service.dispatch(self.task))
                schedule.assert_not_called()
            self.assertEqual(self.inspect()['revision'], revision+2)
            self.assert_status('QUEUED', False, 1)
            with self.assertRaises(KeyError):
                self.store.load(self.app.tenant, child)
        with patch.object(self.app, 'schedule') as schedule:
            self.assertTrue(self.service.dispatch(self.task))
            schedule.assert_called_once_with(child, automatic=True)

    def test_restart_recovers_materialized_turn_while_leaving_later_messages_paused(self):
        with patch.object(self.app, 'schedule'):
            started = self.append(1)
        self.save(switch(2))
        with patch.object(self.app, 'schedule'):
            queued = self.append(3, '暂不启动')
        self.assert_status('CREATED', True, 1)
        restarted = self.application()
        with patch.object(Application, 'schedule') as schedule:
            TaskConversations.tick(restarted)
            schedule.assert_called_once_with(started, automatic=True)
        self.run_turn(started)
        self.assert_status('QUEUE_PAUSED', True, 1)
        with patch.object(TaskConversations, 'dispatch') as dispatch:
            TaskConversations.tick(restarted)
            dispatch.assert_not_called()
        with patch.object(restarted, 'schedule') as schedule:
            task_queue.update(restarted, self.task, switch(4, False))
            schedule.assert_called_once_with(queued, automatic=True)
        with self.assertRaises(KeyError):
            task_queue.read(restarted, started)

    def test_live_worker_finishes_and_only_explicit_resume_starts_next_message(self):
        entered, release, completed = Event(), Event(), Event()
        work = self.app._work

        def wait_before_running(*args):
            entered.set()
            if not release.wait(10):
                raise TimeoutError('worker blocked')
            work(*args)
            completed.set()

        with patch.object(self.app, '_work', side_effect=wait_before_running):
            try:
                child = self.append(1)
                self.assertTrue(entered.wait(10))
                self.save(switch(2))
                next_run = self.append(3, '等首轮完成再跟进')
                self.assertTrue(self.app.job(child)['active'])
                self.assertIsNone(self.app.job(next_run))
            finally:
                release.set()
            self.assertTrue(completed.wait(10))
            self.assertEqual(self.store.load(self.app.tenant, child)['status'], 'SUCCEEDED')
            self.assert_status('QUEUE_PAUSED', True, 1)
            self.assertIsNone(self.app.job(next_run))
            completed.clear()
            self.save(switch(4, False))
            self.assertTrue(completed.wait(10))
        self.assertEqual(self.store.load(self.app.tenant, next_run)['status'], 'SUCCEEDED')
        self.assert_status('SUCCEEDED', False, 0)

    def test_review_and_authorization_still_block_automatic_resume(self):
        self.save(switch(1))
        child = self.append(2)
        with self.store.transaction() as db:
            db.execute("UPDATE runs SET state=json_set(state,'$.status','WAITING_AUTH') WHERE id=?", (self.task,))
        with patch.object(self.app, 'schedule') as schedule:
            self.save(switch(3, False))
            self.assertFalse(self.service.view(self.task)['can_reply'])
            with self.store.transaction() as db:
                db.execute("""UPDATE runs SET state=json_set(state,'$.status','SUCCEEDED',
                    '$.cleanup_failure',json('{"kind":"unknown"}')) WHERE id=?""", (self.task,))
            self.assertFalse(self.service.dispatch(self.task))
            self.save(switch(4))
            self.assert_status('NEEDS_REVIEW', True, 1)
            task_cleanup.review(self.app, self.task, {'run_id': self.task, 'version': self.service.root(self.task)['version']})
            schedule.assert_not_called()
            self.assert_status('QUEUE_PAUSED', True, 1)
            self.save(switch(6, False))
            schedule.assert_called_once_with(child, automatic=True)

    def test_read_uses_one_snapshot_during_concurrent_edit(self):
        pause = switch(1)
        self.save(pause)
        self.append(2)
        old = self.inspect(pause['request_id'])
        other = self.application()
        receipt = task_queue._receipt

        def concurrent(*args):
            task_message_edits.update(other, self.task, 2, {'request_id': 'edit', 'revision': 0, 'content': '新消息'})
            return receipt(*args)

        with patch.object(task_queue, '_receipt', side_effect=concurrent):
            self.assertEqual(self.inspect(pause['request_id']), old)
        self.assertEqual(self.inspect()['queued'][0]['edit_revision'], 1)
        self.assertEqual(self.inspect()['revision'], old['revision'] + 1)

    def test_old_read_only_database_upgrade_restart_and_restored_backup(self):
        with patch.object(self.app, 'has_job_capacity', return_value=False):
            self.append(1)
        original = self.inspect()
        with self.store.transaction() as db:
            db.execute('DROP TABLE task_queue_controls')
            db.execute('DROP TABLE task_queue_receipts')
        historical = Store(self.store.path, read_only=True)
        with patch.object(self.app, 'control_store', historical):
            self.assertEqual(self.inspect(str(uuid4())), original)
            self.assertEqual(self.app.accessible_run_states(compact=True)[0]['status'], 'QUEUED')
            self.assertFalse(TaskConversations(self.app, historical).export(self.task)['queue_paused'])
        self.app.close()
        self.app = self.application()
        pause = switch(2)
        saved = self.save(pause)
        self.assertEqual(saved['queued'], original['queued'])
        self.app.close()
        backup = self.root / 'queue.zip'
        self.assertTrue(create_backup(self.root / 'data', backup)['valid'])
        self.assertTrue(restore_backup(backup, self.root / 'restored')['valid'])
        for folder in ('data', 'restored'):
            app = self.application(folder)
            self.assertEqual(task_queue.update(app, self.task, pause), saved)
            self.assertEqual(task_queue.read(app, self.task, pause['request_id']), saved)
            with patch.object(TaskConversations, 'dispatch') as dispatch:
                TaskConversations.tick(app)
                dispatch.assert_not_called()

    def request(self, suffix='', payload=None, token=True):
        handler = Handler.__new__(Handler)
        handler.server = SimpleNamespace(application=self.app, server_address=('127.0.0.1', 9001), request_timeout=5)
        handler.path = f'/api/tasks/{self.task}/queue{suffix}'
        handler.headers = HTTPMessage()
        handler.headers['Host'] = '127.0.0.1:9001'
        handler.headers['X-Agent-Workspace'] = self.app.workspace['id']
        if token:
            handler.headers['X-Agent-Token'] = self.app.token if token is True else token
        if payload is not None:
            body = json.dumps(payload).encode()
            handler.headers['Content-Type'] = 'application/json'
            handler.headers['Content-Length'] = str(len(body))
            handler.connection = Mock()
            handler.rfile = BytesIO(body)
        handler.reply = Mock()
        handler.dispatch(mutation=payload is not None)
        handler.reply.assert_called_once()
        return handler.reply.call_args.args

    def test_http_session_checks_exact_routes_and_conflicts(self):
        pause = switch(1)
        suffix = '/' + pause['request_id']
        for token in (False, 'stale'):
            for path, data in (('', None), (suffix, None), ('', pause)):
                self.assertEqual(self.request(path, data, token)[0], 403)
        self.assertEqual(self.request('?untrusted=x')[0], 400)
        self.assertEqual(self.request('/malformed')[0], 400)
        self.assertEqual(self.request(suffix, pause)[0], 404)
        self.assertEqual(self.request(suffix), (200, self.inspect()))
        outcome = self.request(payload=pause)
        self.assertEqual(outcome[0], 200)
        self.assertEqual(outcome, self.request(suffix))
        self.assertEqual(self.request(payload=switch(1))[0], 409)
        self.assertEqual(self.request(payload=dict(pause, paused=False))[0], 409)


if __name__ == '__main__':
    unittest.main(verbosity=2)
