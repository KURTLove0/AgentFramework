"""Exercise organization previews, durable receipts and concurrent local writers."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import task_favorites, task_organization as organization
from agent_framework.contracts import TaskContract
from agent_framework.definitions import default_definition
from agent_framework.runtime import legacy_registry_snapshot
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspaces import WorkspaceDeleted


def item(task, revision=0):
    return {'task_id': task, 'revision': revision}


def statuses(packet):
    return [row['status'] for row in packet['items']]


class TaskOrganizationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='agent-task-organization-')
        self.addCleanup(directory.cleanup)
        self.directory = directory.name
        self.app = self.application()
        self.store = self.app.control_store
        self.agent = self.app.save_agent({
            'name': '整理任务测试', 'revision': 0, 'description': '隔离验收',
            'runtime': 'mock', 'model': '', 'options': {}, 'prompt': '核对进展。',
            'skills': [], 'mcp_servers': [],
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })

    def application(self, **options):
        app = Application(self.directory, **options)
        self.addCleanup(app.close)
        return app

    def task(self, key, *, finish=True):
        result = self.app.start_task({
            'goal': '不应进入批量回执的私有目标 ' + key,
            'agent_id': self.agent['id'], 'agent_revision': self.agent['revision'],
            'request_id': key,
        }, start=False)
        identity = result['run']['run_id']
        if finish:
            self.finish(identity)
        return identity

    def finish(self, identity):
        self.assertEqual(self.app.runtime().run(identity, self.app.tenant)['status'], 'SUCCEEDED')

    def events(self, task):
        return [e['kind'] for e in self.store.events(self.app.tenant, task)]

    def another_workspace(self):
        other = self.app.workspaces.save({
            'name': '另一空间', 'business': '测试', 'scenario': '隔离', 'description': '', 'revision': 0,
        })
        return self.app.scoped(other['id'])

    def test_preview_and_partial_archive_are_consistent_with_single_task_actions(self):
        task = self.task('done')
        running = self.task('pending', finish=False)
        archived = self.task('archived')
        self.app.archive_task(archived, {'archived': True, 'revision': 0})
        before = self.events(task)
        data = {'action': 'archive', 'items': [item(task), item(running), item(archived, 1), item('unknown')]}
        preview = organization.preview(self.app, data)
        self.assertEqual(statuses(preview), ['ready', 'blocked', 'unchanged', 'unavailable'])
        self.assertEqual(preview['items'][0]['current'], {'value': False, 'revision': 0})
        self.assertNotIn('request_id', preview)
        self.assertFalse(self.app.detail(task)['archive']['archived'])
        self.assertEqual(self.events(task), before)
        data['request_id'] = 'batch'
        saved = organization.apply(self.app, data)
        self.assertEqual(statuses(saved), ['changed', 'blocked', 'unchanged', 'unavailable'])
        self.assertEqual(saved['items'][1:], preview['items'][1:])
        self.assertEqual(saved['items'][0]['current'], {'value': True, 'revision': 1})
        self.assertTrue(all(r['reason'] for r in saved['items']))
        self.assertEqual(self.events(task), before + ['task.archived'])
        self.assertEqual(self.events(archived).count('task.archived'), 1)
        self.assertEqual([r['run_id'] for r in self.app.runs()['runs']], [running])
        self.assertEqual(self.app.runs({'visibility': 'archived'})['filtered_total'], 2)
        # An already skipped task never becomes a new write on request replay.
        self.finish(running)
        self.assertEqual(organization.apply(self.app, data), saved)
        self.assertFalse(self.app.detail(running)['archive']['archived'])
        result = organization.apply(self.app, {
            'action': 'restore', 'items': [item(task, 1), item(running)], 'request_id': 'undo',
        })
        self.assertEqual(statuses(result), ['changed', 'unchanged'])
        self.assertEqual(self.app.detail(task)['archive']['revision'], 2)
        self.assertEqual(self.events(task), before + ['task.archived', 'task.restored'])

    def test_replay_after_restart_does_not_overwrite_newer_changes(self):
        first, second = self.task('a'), self.task('b')
        batch = {'request_id': 'original', 'action': 'favorite', 'items': [item(second), item(first)]}
        receipt = organization.apply(self.app, batch)
        self.assertEqual(statuses(receipt), ['changed', 'changed'])
        self.assertEqual(self.app.runs({'favorites': 'only'})['filtered_total'], 2)
        self.assertEqual(self.app.detail(first)['archive']['revision'], 0)
        self.assertNotIn('私有目标', str(receipt))
        # Old clients may retry a single toggle with its original revision.
        retry = self.app.favorite_task(first, {'favorited': True, 'revision': 0})
        self.assertEqual(retry['receipt']['revision'], 1)
        with self.assertRaises(ConfigConflict):
            self.app.favorite_task(first, {'favorited': False, 'revision': 0})
        self.assertEqual(self.app.favorite_task(first, {'favorited': False, 'revision': 1})['receipt']['revision'], 2)
        self.app.close()
        restarted = self.application()
        self.assertEqual(organization.lookup(restarted, 'original'), receipt)
        self.assertEqual(organization.apply(restarted, batch), receipt)
        self.assertFalse(restarted.detail(first)['favorite']['favorited'])
        self.assertEqual(self.events(first).count('task.favorite_changed'), 2)
        for patch_data in ({'action': 'unfavorite'}, {'items': [item(second), item(first, 2)]},
                           {'items': list(reversed(batch['items']))}):
            with self.assertRaises(ConfigConflict):
                organization.apply(restarted, {**batch, **patch_data})
        result = organization.apply(restarted, {
            'request_id': 'other', 'action': 'unfavorite', 'items': [item(first, 1), item(second, 1)],
        })
        self.assertEqual(statuses(result), ['conflict', 'changed'])
        self.assertEqual(result['items'][0]['current'], {'value': False, 'revision': 2})
        self.assertEqual(restarted.runs({'favorites': 'only'})['filtered_total'], 0)

    def test_new_message_and_child_turn_are_never_archived_by_old_selection(self):
        task = self.task('ask')
        data = {'action': 'archive', 'items': [item(task)]}
        self.assertEqual(statuses(organization.preview(self.app, data)), ['ready'])
        with patch.object(self.app, 'schedule'):
            posted = TaskConversations(self.app).append(task, {
                'request_id': 'reply', 'revision': 1, 'content': '核对新进展',
            })
        child = posted['submission']['run_id']
        self.finish(child)
        self.assertEqual(statuses(organization.apply(self.app, {**data, 'request_id': 'old'})), ['conflict'])
        self.assertEqual(statuses(organization.preview(self.app, data)), ['conflict'])
        blocked = organization.apply(self.app, {
            'request_id': 'child', 'action': 'archive', 'items': [item(child, 1), item('missing')],
        })
        self.assertEqual(statuses(blocked), ['unavailable', 'unavailable'])
        self.assertEqual(blocked['items'][0]['reason'], blocked['items'][1]['reason'])
        self.assertTrue(all(row['current'] is None for row in blocked['items']))
        self.assertFalse(self.app.detail(task)['archive']['archived'])
        self.assertNotIn('task.archived', self.events(task))

    def test_archive_rechecks_unresolved_actions_after_preview(self):
        task = self.task('check')
        data = {'action': 'archive', 'items': [item(task)]}
        self.assertEqual(statuses(organization.preview(self.app, data)), ['ready'])
        with self.store.transaction() as db:
            db.execute('INSERT INTO actions VALUES(?,?,?,?,?)',
                       (self.app.tenant, task, 'pending', 'UNKNOWN', '{"status":"UNKNOWN"}'))
        packet = organization.apply(self.app, {**data, 'request_id': 'check'})
        self.assertEqual(statuses(packet), ['blocked'])
        self.assertIn('核对', packet['items'][0]['reason'])
        self.assertNotIn('task.archived', self.events(task))

    def test_principal_workspace_and_tenant_scoping(self):
        task = self.task('private')
        data = {'action': 'favorite', 'items': [item(task)]}
        receipt = organization.apply(self.app, {**data, 'request_id': 'same-id'})
        for other in (self.application(principal='other'), self.application(tenant='other'), self.another_workspace()):
            with self.assertRaises(KeyError):
                organization.lookup(other, 'same-id')
            denied = organization.preview(other, data)
            self.assertEqual(statuses(denied), ['unavailable'])
            self.assertIsNone(denied['items'][0]['current'])
            other_result = organization.apply(other, {**data, 'request_id': 'same-id'})
            self.assertEqual(statuses(other_result), ['unavailable'])
            self.assertEqual(organization.lookup(other, 'same-id'), other_result)
        self.assertEqual(organization.lookup(self.app, 'same-id'), receipt)
        space = self.app.workspace
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        for method, argument in ((organization.lookup, 'same-id'), (organization.preview, data),
                                 (organization.apply, {**data, 'request_id': 'same-id'})):
            with self.assertRaises(WorkspaceDeleted):
                method(self.app, argument)

    def test_same_read_snapshot_across_items(self):
        first, second = self.task('a'), self.task('b')
        other = self.application()
        original = task_favorites.read

        def read(app, store, identity, db):
            if identity == first and app is self.app:
                other.favorite_task(second, {'favorited': True, 'revision': 0})
            return original(app, store, identity, db)

        data = {'action': 'favorite', 'items': [item(first), item(second)]}
        with patch.object(task_favorites, 'read', side_effect=read):
            self.assertEqual(statuses(organization.preview(self.app, data)), ['ready', 'ready'])
        actual = organization.apply(self.app, {**data, 'request_id': 'after'})
        self.assertEqual(statuses(actual), ['changed', 'conflict'])
        self.assertEqual(self.events(second).count('task.favorite_changed'), 1)

    def test_parallel_submissions_are_serialized_by_sqlite(self):
        other = self.application()
        task = self.task('same')
        barrier = Barrier(2, timeout=10)

        def write(app, request, action, revision):
            barrier.wait()
            return organization.apply(app, {
                'request_id': request, 'action': action, 'items': [item(task, revision)],
            })

        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(write, other, 'shared-id', 'favorite', 0)
            self.assertEqual(write(self.app, 'shared-id', 'favorite', 0), first.result(timeout=10))
            second = pool.submit(write, other, 'separate-1', 'unfavorite', 1)
            statuses_a = statuses(write(self.app, 'separate-2', 'unfavorite', 1))
            self.assertCountEqual(statuses_a + statuses(second.result(timeout=10)), ['changed', 'conflict'])
        self.assertEqual(self.events(task).count('task.favorite_changed'), 2)

    def test_unexpected_failure_rolls_back_all_rows_events_and_receipt(self):
        first, second = self.task('a'), self.task('b')
        batch = {'request_id': 'retry', 'action': 'favorite', 'items': [item(first), item(second)]}
        original = self.store.event

        def fail(db, tenant, identity, kind, data):
            if identity == second:
                raise sqlite3.OperationalError('simulated write error')
            original(db, tenant, identity, kind, data)

        with patch.object(self.store, 'event', side_effect=fail), self.assertRaises(sqlite3.OperationalError):
            organization.apply(self.app, batch)
        with self.assertRaises(KeyError):
            organization.lookup(self.app, 'retry')
        for task in (first, second):
            self.assertNotIn('task.favorite_changed', self.events(task))
            self.assertEqual(self.app.detail(task)['favorite']['revision'], 0)
        self.assertEqual(statuses(organization.apply(self.app, batch)), ['changed', 'changed'])

    def test_limit_and_strict_input_validation(self):
        task = self.task('valid')
        good = item(task)
        invalid = [None, [], [good, good], [good, item(task, 1)], [good, item('bad/id')],
                   [good, {'task_id': 'missing-revision'}], [{**good, 'title': 'extra'}],
                   [item(str(i)) for i in range(101)]]
        invalid.extend([item(task, value)] for value in [True, False, '0', -1, 1.1, None, 2 ** 53])
        for items in invalid:
            data = {'action': 'archive', 'items': items}
            with self.subTest(items=items), self.assertRaises(ValueError):
                organization.preview(self.app, data)
            with self.assertRaises(ValueError):
                organization.apply(self.app, {**data, 'request_id': 'invalid'})
        valid = {'action': 'archive', 'items': [good]}
        for change in ({'action': 'delete'}, {'action': []}, {'request_id': 'bad'}, {'scope': 'other'}):
            with self.assertRaises(ValueError):
                organization.preview(self.app, {**valid, **change})
        for change in ({}, {'request_id': 'bad/id'}, {'request_id': ''}):
            with self.assertRaises(ValueError):
                organization.apply(self.app, {**valid, **change})
        self.assertNotIn('task.archived', self.events(task))
        with self.assertRaises(KeyError):
            organization.lookup(self.app, 'invalid')

    def test_full_batch_is_header_only(self):
        snapshot = legacy_registry_snapshot()
        contract = TaskContract(principal=self.app.principal)
        items = [item(self.store.create(contract, snapshot, 'normal')['run_id']) for _ in range(100)]
        data = {'action': 'favorite', 'items': items}
        with patch.object(self.app, 'detail', side_effect=AssertionError('unexpected full detail')), \
                patch.object(self.store, 'load', side_effect=AssertionError('unexpected full state')):
            self.assertEqual(statuses(organization.preview(self.app, data)), ['ready'] * 100)
            saved = organization.apply(self.app, {**data, 'request_id': 'full'})
            self.assertEqual(statuses(saved), ['changed'] * 100)
        self.assertEqual([r['task_id'] for r in saved['items']], [i['task_id'] for i in items])
        self.assertEqual(self.app.runs({'favorites': 'only'})['filtered_total'], 100)


if __name__ == '__main__':
    unittest.main(verbosity=2)
