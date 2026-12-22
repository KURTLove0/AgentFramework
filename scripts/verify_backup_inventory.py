"""Exercise personal-data counts on disposable local SQLite backups."""
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import (backups, prompt_templates, reply_inbox, reply_lists, reply_marks,
                             task_favorites, task_reminders, task_shelf)
from agent_framework.backup_inventory import inventory
from agent_framework.web import Application


KEYS = ('reply_marks', 'reply_inbox', 'unread_replies', 'reply_lists', 'reply_list_history',
        'prompt_templates', 'task_favorites', 'scheduled_reminders', 'completed_reminders',
        'shelved_tasks', 'saved_task_drafts')
ZERO = dict.fromkeys(KEYS, 0)
PRIVATE = '个人信息不可出现在清点结果 📌'


def workspace(tenant, identity, **counts):
    return {'tenant': tenant, 'id': identity, 'counts': {**ZERO, **counts}}


class BackupInventoryTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory(prefix='agent-backup-inventory-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.app = Application(self.root / 'source', principal='private-owner')
        self.addCleanup(self.app.close)
        self.store = self.app.control_store
        self.tenant, self.space = self.app.tenant, self.app.workspace['id']

    def backup(self):
        path = self.root / (str(uuid4()) + '.zip')
        self.assertTrue(backups.create_backup(self.app.data_dir, path)['valid'])
        return path

    def read(self):
        return backups.verify_backup(self.backup())['contents']['inventory']

    def task(self, label):
        run = self.app.create({'runtime': 'mock', 'start': False, 'goal': PRIVATE + label,
                               'domain_pack_ref': 'general-assistant@1.0.0'})['run']['run_id']
        self.assertEqual(self.app.runtime().run(run, self.tenant)['status'], 'SUCCEEDED')
        return run

    def records(self, path):
        with backups._connect(path) as db:
            return {name: db.execute(f'SELECT rowid,* FROM {name} ORDER BY rowid').fetchall()
                    for name in ('reply_inbox', 'reply_marks', 'reply_mark_order', 'reply_lists',
                                 'reply_list_history', 'prompt_templates', 'task_favorites',
                                 'task_reminders', 'task_drafts', 'task_shelf', 'events')}

    def test_real_private_data_archive_restart_and_restore_preserve_order_and_dates(self):
        first, second = self.task('A'), self.task('B')
        latest, older = reply_inbox.page(self.app, {})['items']
        ref = {k: older[k] for k in ('task_id', 'run_id', 'number', 'revision', 'checkpoint_version')}
        self.assertEqual([latest['run_id'], ref['run_id']], [second, first])
        reply_inbox.update(self.app, {'items': [ref], 'read': True})
        reply_marks.update(self.app, first, {'number': 1, 'revision': 0, 'run_id': first, 'marked': True})
        selection = {'id': 'rl-' + str(uuid4()), 'items': [dict(ref, revision=1)]}
        for rev in range(3):
            reply_lists.update(self.app, {**selection, 'title': PRIVATE + str(rev), 'revision': rev})
        template = {'id': 'pt-' + str(uuid4()), 'title': PRIVATE, 'body': PRIVATE, 'revision': 0}
        prompt_templates.update(self.app, template)
        task_favorites.update(self.app, first, {'revision': 0, 'favorited': True})
        due = {'revision': 0, 'note': PRIVATE, 'due_at': 946684800, 'status': 'scheduled'}
        for task in (first, second):
            task_reminders.update(self.app, task, due)
        task_reminders.update(self.app, second, dict(due, revision=1, status='completed'))
        self.app.save_task_draft({'draft': {'goal': PRIVATE}, 'revision': 0})
        stash = {'request_id': str(uuid4()), 'draft': {'goal': PRIVATE}, 'action': 'stash', 'revision': None}
        task_shelf.update(self.app, stash)
        self.app.archive_task(first, {'revision': 0, 'archived': True})
        original = self.records(self.store.path)
        archive = self.backup()
        inspected = backups.verify_backup(archive)
        actual = inspected['contents']['inventory']
        counts = {**dict.fromkeys(KEYS, 1), 'reply_inbox': 2, 'reply_list_history': 2}
        self.assertEqual(actual, {'version': 1, 'totals': counts, 'unassigned': ZERO,
                                  'workspaces': [workspace(self.tenant, self.space, **counts)],
                                  'unavailable': []})
        for value in (first, second, PRIVATE, self.app.principal, selection['id'], template['id'],
                      stash['request_id'], self.app.workspace['project_id']):
            self.assertNotIn(value, json.dumps(actual, ensure_ascii=False))
        self.assertEqual(backups.verify_backup(archive), inspected)
        self.assertEqual(self.records(self.store.path), original)
        restored = self.root / 'restored'
        self.assertTrue(backups.restore_backup(archive, restored)['valid'])
        copy = Application(restored, principal=self.app.principal)
        self.addCleanup(copy.close)
        self.assertEqual(self.records(copy.control_store.path), original)
        self.assertEqual(reply_inbox.page(copy, {}), reply_inbox.page(self.app, {}))
        self.assertEqual(reply_lists.catalog(copy), reply_lists.catalog(self.app))
        self.assertEqual(task_reminders.catalog(copy)['items'], task_reminders.catalog(self.app)['items'])
        self.assertEqual(task_shelf.catalog(copy), task_shelf.catalog(self.app))

        # Clearing private data leaves revision tombstones and operation receipts.
        reply_marks.update(self.app, first, {'number': 1, 'revision': 1, 'run_id': first, 'marked': False})
        for service, item, rev in ((reply_lists, selection, 3), (prompt_templates, template, 1)):
            service.update(self.app, {'id': item['id'], 'revision': rev, 'delete': True})
        task_favorites.update(self.app, first, {'revision': 1, 'favorited': False})
        for task, rev in ((first, 1), (second, 2)):
            task_reminders.update(self.app, task, {'revision': rev, 'status': 'none', 'due_at': None, 'note': ''})
        task_shelf.update(self.app, {'action': 'remove', 'id': stash['request_id'], 'request_id': str(uuid4())})
        self.app.discard_task_draft({'revision': 1})
        self.assertEqual(self.read()['totals'], dict(ZERO, reply_inbox=2, unread_replies=1))

    def test_paged_inventory_all_tenants_principals_deleted_spaces_and_unassigned(self):
        expected = [workspace(self.tenant, self.space)]
        with self.store.transaction() as db:
            for n in range(105):
                tenant = self.tenant if n < 104 else 'tenant-other'
                identity, project = 'w-%03d' % (n % 104), 'p-%03d' % (n % 104)
                db.execute('INSERT INTO workspaces VALUES(?,?,1,?,?,?,?,?)',
                           (tenant, identity, json.dumps({'name': PRIVATE + str(n)}), project, n % 2, 1, 2))
                people = 1 if n < 104 else 2
                for who in range(people):
                    principal, run = 'private-' + str(who), 'run-private-%d-%d' % (n, who)
                    db.execute('INSERT INTO task_shelf VALUES(?,?,?,?,?,2)',
                               (tenant, identity, principal, 'private-id', '{}'))
                    db.execute('''INSERT INTO reply_inbox(tenant,project,principal,task_id,run_id,number,read)
                                  VALUES(?,?,?,?,?,1,?)''', (tenant, project, principal, run, run, n % 2))
                expected.append(workspace(tenant, identity, shelved_tasks=people, reply_inbox=people,
                                          unread_replies=people * (1 - n % 2)))
            # These strings match the wrong kind of key, or a different tenant.
            db.execute("INSERT INTO task_shelf VALUES(?,'p-001','private','id','{}',2)", (self.tenant,))
            db.execute("INSERT INTO task_shelf VALUES('tenant-other','w-001','private','id','{}',2)")
            db.execute('''INSERT INTO reply_inbox(tenant,project,principal,task_id,run_id,number,read)
                          VALUES(?,'w-001','private','orphan','orphan',1,0)''', (self.tenant,))
        expected.sort(key=lambda item: (item['tenant'], item['id']))
        unassigned = dict(ZERO, shelved_tasks=2, reply_inbox=1, unread_replies=1)
        totals = dict(ZERO, shelved_tasks=108, reply_inbox=107, unread_replies=55)
        path = self.backup()
        for offset in (0, 100, 106, 400):
            contents = backups.verify_backup(path, workspace_offset=offset)['contents']
            items = contents['workspaces']['items']
            self.assertEqual(contents['workspaces']['total'], 106)
            self.assertEqual(contents['inventory'], {'version': 1, 'totals': totals,
                             'unassigned': unassigned, 'workspaces': expected[offset:offset + 100],
                             'unavailable': []})
            self.assertEqual([(w['tenant'], w['id']) for w in items],
                             [(w['tenant'], w['id']) for w in contents['inventory']['workspaces']])
            if offset == 0:
                self.assertTrue(items[1]['deleted'])
                with backups._connect(self.store.path) as db:
                    queries = []
                    db.set_trace_callback(queries.append)
                    result = inventory(db, items[::-1])
                    self.assertEqual(result['workspaces'], expected[:100][::-1])
                    self.assertLessEqual(len(queries), 12)
                    self.assertEqual(db.total_changes, 0)

    def test_legacy_history_requires_same_owner_and_live_newer_list(self):
        with self.store.transaction() as db:
            scope = self.tenant, self.space, self.app.principal
            db.execute("INSERT INTO reply_lists VALUES(?,?,?,'id',2,1,'current','[]')", scope)
            db.execute("INSERT INTO reply_lists VALUES(?,?,?,'deleted',2,1,NULL,NULL)", scope)
            db.executemany('''INSERT INTO reply_list_history
                (tenant,workspace,principal,id,revision,updated_at,title,items)
                VALUES(?,?,?,?,?,1,'old','[]')''', [
                (*scope, 'id', 1), (*scope, 'id', 2), (*scope, 'id', 3), (*scope, 'deleted', 1),
                (*scope, 'missing', 1), (self.tenant, self.space, 'other', 'id', 1),
                (self.tenant, 'other', self.app.principal, 'id', 1),
                ('other', self.space, self.app.principal, 'id', 1)])
        result = self.read()
        self.assertEqual(result['totals'], dict(ZERO, reply_lists=1, reply_list_history=1))
        self.assertEqual(result['unassigned'], ZERO)
        with self.store.read_snapshot() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM reply_list_history').fetchone()[0], 8)

    def test_older_backup_missing_tables_is_distinct_from_current_zero(self):
        with self.store.transaction() as db:
            for table in ('reply_marks', 'reply_inbox', 'reply_lists', 'prompt_templates', 'task_favorites',
                          'task_reminders', 'task_shelf', 'task_drafts'):
                db.execute('DROP TABLE ' + table)
        self.assertEqual(self.read(), {'version': 1, 'totals': ZERO, 'unassigned': ZERO,
                                       'workspaces': [workspace(self.tenant, self.space)],
                                       'unavailable': list(KEYS)})

    def test_missing_workspace_registry_keeps_saved_records_unassigned(self):
        self.app.save_task_draft({'revision': 0, 'draft': {'goal': PRIVATE}})
        with self.store.transaction() as db:
            db.execute('DROP TABLE workspaces')
            db.execute('DROP TABLE reply_list_history')
        saved = dict(ZERO, saved_task_drafts=1)
        self.assertEqual(self.read(), {'version': 1, 'totals': saved, 'unassigned': saved,
                                       'workspaces': [], 'unavailable': ['reply_list_history']})

    def test_incompatible_existing_tables_or_states_do_not_claim_zero(self):
        for sql in ("INSERT INTO task_favorites VALUES('t','s','p','r',3,1,0)",
                    "INSERT INTO task_drafts VALUES('t','s','p',1,'[]',0)",
                    "INSERT INTO task_drafts VALUES('t','s','p',1,'bad json',0)",
                    "ALTER TABLE reply_marks RENAME COLUMN marked TO unknown"):
            with self.subTest(sql=sql), self.store.connect() as db:
                db.execute('BEGIN')
                db.execute(sql)
                with self.assertRaises(sqlite3.DatabaseError):
                    inventory(db, [])
                db.rollback()
        with self.store.transaction() as db:
            db.execute('ALTER TABLE reply_inbox RENAME COLUMN read TO unknown')
        with self.assertRaises(backups.BackupError):
            self.backup()
        self.assertFalse(list(self.root.glob('*.zip')))


if __name__ == '__main__':
    unittest.main()
