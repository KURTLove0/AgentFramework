"""Exercise versioned task settings in disposable SQLite workspaces."""
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import task_shelf
from agent_framework.backups import create_backup, restore_backup, verify_backup
from agent_framework.runtime_config import ConfigConflict
from agent_framework.store import Store
from agent_framework.task_shelf import catalog, update
from agent_framework.web import Application


BASE = {'agent_id': 'agent-original', 'goal': '私有交接内容 📦\n第二行  ', 'planner': 'mock'}
FIRST = dict(BASE, agent_revision=1)
NEXT = dict(BASE, agent_revision=2**53 - 1)


def stash(draft, revision=None):
    return {'action': 'stash', 'draft': draft, 'revision': revision, 'request_id': str(uuid4())}


def resume(identity, revision):
    return {'action': 'resume', 'id': identity, 'revision': revision, 'request_id': str(uuid4())}


class TaskDraftVersionTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory(prefix='task-draft-versions-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.app = self.open_app()
        self.store = self.app.control_store

    def open_app(self, directory='workspace', **kwargs):
        app = Application(self.root / directory, **kwargs)
        self.addCleanup(app.close)
        return app

    def save(self, draft, revision=0):
        return self.app.save_task_draft({'draft': draft, 'revision': revision})

    def metadata(self):
        with self.store.connect() as db:
            return [dict(row) for row in db.execute('SELECT * FROM task_draft_agents ORDER BY slot')]

    def test_version_requires_a_nonempty_identifier_and_safe_positive_integer(self):
        invalid = [dict(BASE, agent_revision=v) for v in
                   (None, False, True, -1, 0, 1.0, '1', [], {}, 2**53, 2**100)]
        invalid.extend(dict(FIRST, agent_id=v) for v in ('', ' ', '../agent', 'x'*101, 7, None))
        invalid.append({'goal': BASE['goal'], 'agent_revision': 1})
        for draft in invalid:
            with self.subTest(draft=draft):
                with self.assertRaises(ValueError):
                    self.save(draft)
                with self.assertRaises(ValueError):
                    update(self.app, stash(draft))
        self.assertEqual(self.app.task_draft()['revision'], 0)
        self.assertEqual(catalog(self.app)['items'], [])
        self.assertEqual(self.metadata(), [])
        for revision, draft in enumerate((FIRST, NEXT, BASE, {'agent_id': ''})):
            saved = self.save(draft, revision)
            self.assertEqual(saved['draft'], draft)
            self.assertEqual(self.app.task_draft(), saved)
        self.assertEqual(self.metadata(), [])

    def test_exchange_retains_distinct_versions_for_identical_settings_and_replays(self):
        self.save(FIRST)
        request = stash(NEXT)
        original = update(self.app, request)
        with self.assertRaises(ConfigConflict):
            update(self.app, dict(request, draft=FIRST))
        with self.assertRaises(ConfigConflict):
            update(self.app, dict(request, draft=BASE))
        exchange = resume(request['request_id'], 1)
        swapped = update(self.app, exchange)
        self.assertEqual(swapped['active']['draft'], NEXT)
        self.assertEqual(swapped['items'][0]['draft'], FIRST)
        self.assertEqual(swapped['receipt']['displaced_id'], exchange['request_id'])
        self.assertEqual(update(self.app, exchange), swapped)
        self.assertEqual(update(self.app, request), dict(swapped, receipt=original['receipt']))
        self.assertEqual(len(self.metadata()), 2)
        take = resume(exchange['request_id'], 2)
        reverted = update(self.app, take)
        self.assertEqual(reverted['active']['draft'], FIRST)
        self.assertEqual(reverted['items'][0]['draft'], NEXT)
        self.assertEqual(catalog(self.app, take['request_id']), reverted)

    def test_removal_discard_and_submission_cleanup_only_consume_their_own_versions(self):
        self.save(FIRST)
        request = stash(NEXT, 1)
        saved = update(self.app, request)
        self.assertTrue(saved['receipt']['cleared'])
        self.assertEqual([row['slot'] for row in self.metadata()], [request['request_id']])
        self.save(FIRST, 2)
        remove = {'action': 'remove', 'id': request['request_id'], 'request_id': str(uuid4())}
        self.assertEqual(update(self.app, remove)['items'], [])
        self.assertEqual([row['slot'] for row in self.metadata()], [''])
        self.assertEqual(update(self.app, request)['items'], [])
        with self.assertRaises(ConfigConflict):
            self.app.discard_task_draft({'revision': 1})
        task = {'goal': '本地测试', 'runtime': 'mock', 'start': False, 'grant': False, 'clear_draft': True}
        stale = self.app.create(dict(task, draft_revision=1))
        self.assertEqual(stale['task_draft']['draft'], FIRST)
        current = self.app.create(dict(task, draft_revision=3))
        self.assertIsNone(current['task_draft']['draft'])
        self.assertEqual(self.metadata(), [])
        self.save(NEXT, 4)
        self.app.discard_task_draft({'revision': 5})
        self.assertEqual(self.metadata(), [])

    def test_identical_ids_and_settings_are_isolated_across_all_scope_dimensions(self):
        workspace = self.app.workspaces.save({'name': '独立空间', 'business': '交接', 'scenario': '核对',
                                              'description': '', 'revision': 0})
        apps = (self.app, self.open_app(tenant='other'), self.open_app(principal='other'),
                self.app.scoped(workspace['id']))
        request = stash(FIRST)
        expected = []
        for number, app in enumerate(apps, 1):
            self.assertIsNone(catalog(app, request['request_id'])['receipt'])
            app.save_task_draft({'draft': dict(BASE, agent_revision=number), 'revision': 0})
            update(app, dict(request, draft=dict(BASE, agent_revision=number+10)))
            expected.append(catalog(app, request['request_id']))
        for number, (app, result) in enumerate(zip(apps, expected), 1):
            self.assertEqual(result['active']['draft']['agent_revision'], number)
            self.assertEqual(result['items'][0]['draft']['agent_revision'], number+10)
            self.assertEqual(catalog(app, request['request_id']), result)

    def test_legacy_storage_layout_replace_and_consumption_cannot_rebind_old_versions(self):
        self.save(FIRST)
        request = stash(NEXT)
        update(self.app, request)
        meta = str(self.metadata())
        self.assertNotIn(BASE['agent_id'], meta)
        self.assertNotIn('私有交接内容', meta)
        scope = self.app.tenant, self.app.workspace['id'], self.app.principal
        with self.store.transaction() as db:
            active = db.execute('SELECT * FROM task_drafts').fetchone()
            held = db.execute('SELECT * FROM task_shelf').fetchone()
            self.assertEqual(len(active), 6)
            self.assertEqual(len(held), 6)
            self.assertEqual(json.loads(active['data']), BASE)
            self.assertEqual(json.loads(held['draft']), BASE)
            # Old releases replace the entire six-column row even if the
            # user saved identical settings, and know nothing of metadata.
            db.execute('INSERT OR REPLACE INTO task_drafts VALUES(?,?,?,?,?,?)',
                       (*scope, 2, active['data'], active['updated'] + 1))
            db.execute('DELETE FROM task_shelf WHERE id=?', (held['id'],))
        self.assertEqual(self.app.task_draft()['draft'], BASE)
        self.assertEqual(catalog(self.app)['items'], [])
        self.assertEqual(len(self.metadata()), 2)
        self.app.close()
        upgraded = self.open_app()
        self.assertEqual(self.metadata(), [])
        self.assertEqual(upgraded.task_draft()['draft'], BASE)
        self.assertEqual(update(upgraded, request)['items'], [])

    def test_historical_read_only_database_without_version_table_is_not_migrated(self):
        self.save(BASE)
        request = stash(BASE)
        expected = update(self.app, request)
        with self.store.transaction() as db:
            db.execute('DROP TABLE task_draft_agents')
        with patch.object(self.app, 'control_store', Store(self.store.path, read_only=True)):
            self.assertEqual(self.app.task_draft(), expected['active'])
            self.assertEqual(catalog(self.app, request['request_id']), expected)
        with self.store.connect() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM sqlite_master WHERE name='task_draft_agents'").fetchone())
        upgraded = self.open_app()
        self.assertEqual(update(upgraded, request), expected)
        self.assertEqual(self.metadata(), [])

    def test_restart_and_verified_backup_round_trip_with_versions(self):
        self.save(FIRST)
        request = stash(NEXT)
        expected = update(self.app, request)
        self.app.close()
        archive = self.root / 'backup.zip'
        self.assertTrue(create_backup(self.root / 'workspace', archive)['valid'])
        counts = verify_backup(archive)['contents']['counts']
        self.assertEqual((counts['saved_task_drafts'], counts['shelved_tasks']), (1, 1))
        self.assertTrue(restore_backup(archive, self.root / 'restored')['valid'])
        for directory in ('workspace', 'restored'):
            app = self.open_app(directory)
            self.assertEqual(update(app, request), expected)
            with patch.object(app, 'control_store', Store(app.control_store.path, read_only=True)):
                self.assertEqual(catalog(app, request['request_id']), expected)

    def test_failed_receipt_write_rolls_back_both_versions_and_original_settings(self):
        self.save(FIRST)
        request = stash(NEXT)
        update(self.app, request)
        before, metadata = catalog(self.app), self.metadata()
        connect = self.store.connect

        def deny_receipt():
            db = connect()
            db.set_authorizer(lambda action, table, *_: sqlite3.SQLITE_DENY
                              if action == sqlite3.SQLITE_INSERT and table == 'task_shelf_receipts'
                              else sqlite3.SQLITE_OK)
            return db

        with patch.object(self.store, 'connect', side_effect=deny_receipt), self.assertRaises(sqlite3.DatabaseError):
            update(self.app, resume(request['request_id'], 1))
        self.assertEqual(self.metadata(), metadata)
        self.assertEqual(catalog(self.app), before)

    def test_active_read_uses_one_snapshot_across_settings_and_version(self):
        peer = self.open_app()
        old = self.save(FIRST)
        versions = task_shelf._versions

        def change_before_version_read(*args):
            peer.save_task_draft({'revision': 1, 'draft': NEXT})
            return versions(*args)

        with patch.object(task_shelf, '_versions', side_effect=change_before_version_read):
            self.assertEqual(self.app.task_draft(), old)
        self.assertEqual(self.app.task_draft()['draft'], NEXT)


if __name__ == '__main__':
    unittest.main(verbosity=2)
