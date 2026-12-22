"""Exercise private prompt storage, replay, and recovery with disposable data."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
from threading import Barrier
import unittest
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.backups import create_backup, restore_backup
from agent_framework.prompt_templates import catalog, update
from agent_framework.runtime_config import ConfigConflict
from agent_framework.web import Application
from agent_framework.workspaces import WorkspaceDeleted


def new(title='会议纪要', body='  汇总 {{主题}} 的决定和待办\n\t原文 <&> 📌\n'):
    return {'id': 'pt-' + str(uuid4()), 'revision': 0, 'title': title, 'body': body}


def remove(item):
    return {'id': item['id'], 'revision': item['revision'], 'delete': True}


class PromptTemplatesTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='agent-private-prompts-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.app = self.application()

    def application(self, directory='workspace', **options):
        app = Application(self.root / directory, **options)
        self.addCleanup(app.close)
        return app

    def workspace(self):
        return self.app.workspaces.save({'name': '另一个空间', 'business': '测试',
            'scenario': '隔离', 'description': '', 'revision': 0})

    def test_only_explicit_saves_change_catalog_in_update_order(self):
        self.assertEqual(catalog(self.app), {'items': []})
        draft = self.app.save_task_draft({'revision': 0, 'draft': {'goal': '本页任务'}})
        request = new(' 例会 ')
        first = update(self.app, request)['item']
        self.assertEqual(first, {**request, 'title': '例会', 'revision': 1, 'updated_at': first['updated_at']})
        self.assertGreater(first['updated_at'], 0)
        other = update(self.app, new('周报'))['item']
        self.assertEqual(update(self.app, request), {'item': first})
        self.assertEqual(catalog(self.app), {'items': [other, first]})
        edit = {**request, 'revision': 1, 'title': '周会', 'body': '新要求\n'}
        saved = update(self.app, edit)['item']
        self.assertEqual(saved, {**edit, 'revision': 2, 'updated_at': saved['updated_at']})
        self.assertEqual(update(self.app, edit), {'item': saved})
        self.assertEqual(catalog(self.app), {'items': [saved, other]})
        self.assertEqual(self.app.task_draft(), draft)
        self.assertEqual(self.app.runs()['runs'], [])

    def test_validation_and_unicode_boundaries(self):
        base = new()
        invalid = [None, {}, [], {**base, 'principal': 'other'}, {**base, 'delete': True},
                   remove(base), {**remove(base), 'revision': 1, 'delete': 1}]
        for field, values in {
            'id': (None, 42, 'pt-', 'other', base['id'] + 'x', base['id'].upper()),
            'revision': (True, -1, '1', 1.0, 2**53 - 1),
            'title': ('', ' \n ', '名' * 61, '\ud800', None, []),
            'body': (42, False, {}, '\u3000\t\n', '文' * 16001, '\udfff')
        }.items():
            invalid.extend({**base, field: value} for value in values)
        for i, data in enumerate(invalid):
            with self.subTest(case=i), self.assertRaises(ValueError) as caught:
                update(self.app, data)
            self.assertNotIsInstance(caught.exception, ConfigConflict)
            self.assertNotIn(base['body'], str(caught.exception))
        self.assertEqual(catalog(self.app)['items'], [])
        valid = new('  ' + '名' * 60, '📌' * 16000)
        item = update(self.app, valid)['item']
        self.assertEqual(item['title'], valid['title'].strip())
        self.assertEqual(item['body'], valid['body'])

    def test_deleted_item_leaves_only_empty_tombstone_and_releases_title(self):
        request = new()
        item = update(self.app, request)['item']
        deletion = remove(item)
        receipt = {'item': {'id': item['id'], 'revision': 2, 'deleted': True}}
        self.assertEqual(update(self.app, deletion), receipt)
        self.assertEqual(catalog(self.app)['items'], [])
        with self.app.control_store.connect() as db:
            row = db.execute('SELECT revision,title,body FROM prompt_templates').fetchone()
            self.assertEqual(tuple(row), (2, None, None))
        other = update(self.app, new())['item']
        self.assertEqual(update(self.app, deletion), receipt)
        for rev in (0, 1, 2, 3):
            with self.assertRaises(ConfigConflict):
                update(self.app, {**request, 'revision': rev})
        self.assertEqual(catalog(self.app), {'items': [other]})

    def test_concurrent_edits_only_one_wins_and_stale_delete_rejected(self):
        request = new()
        first = update(self.app, request)['item']
        other = self.application()
        ready = Barrier(2)

        def edit(app, body):
            ready.wait(timeout=5)
            try:
                return update(app, {**request, 'revision': 1, 'body': body})['item']
            except ConfigConflict:
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(edit, [self.app, other], ['更新甲', '更新乙']))
        self.assertEqual(results.count(None), 1)
        winner = next(row for row in results if row)
        self.assertEqual(winner['revision'], 2)
        for stale in (request, remove(first), {**new(), 'revision': 1}, {**remove(new()), 'revision': 1}):
            with self.assertRaises(ConfigConflict):
                update(other, stale)
        self.assertEqual(catalog(self.app), {'items': [winner]})

    def test_title_and_quota_apply_to_live_rows_within_each_scope(self):
        request = new(' 指令 0 ')
        first = update(self.app, request)['item']
        for i in range(1, 60):
            update(self.app, new('指令 ' + str(i)))
        with self.assertRaisesRegex(ValueError, '同名'):
            update(self.app, new('指令 0'))
        with self.assertRaisesRegex(ValueError, '同名'):
            update(self.app, {**request, 'revision': 1, 'title': ' 指令 1'})
        with self.assertRaisesRegex(ValueError, '60'):
            update(self.app, new())
        self.assertEqual(update(self.app, request), {'item': first})
        edit = update(self.app, {**request, 'revision': 1, 'body': '配额已满，仍可更新'})['item']
        update(self.app, remove(edit))
        update(self.app, new())
        self.assertEqual(len(catalog(self.app)['items']), 60)
        update(self.application(principal='other'), new())

    def test_identical_id_and_title_are_independent_for_each_owner(self):
        request = new()
        original = update(self.app, request)['item']
        for i, owner in enumerate([self.application(tenant='other'), self.application(principal='other'),
                                    self.app.scoped(self.workspace()['id'])]):
            self.assertEqual(catalog(owner), {'items': []})
            with self.assertRaises(ConfigConflict):
                update(owner, remove(original))
            item = update(owner, {**request, 'body': f'独立内容 {i}'})['item']
            self.assertEqual(catalog(owner), {'items': [item]})
            self.assertEqual(catalog(self.app), {'items': [original]})

    def test_removed_workspace_rejects_stale_reads_and_writes_until_restored(self):
        workspace = self.workspace()
        owner = self.app.scoped(workspace['id'])
        request = new()
        original = update(owner, request)['item']
        deleted = self.app.workspaces.lifecycle(workspace['id'], workspace['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            catalog(owner)
        for payload in (request, new('另一条指令'), remove(original)):
            with self.assertRaises(WorkspaceDeleted):
                update(owner, payload)
        self.app.workspaces.lifecycle(workspace['id'], deleted['revision'], False)
        self.assertEqual(catalog(owner), {'items': [original]})

    def test_restart_and_restored_backup_preserve_content_revisions_and_deletes(self):
        request = new()
        saved = update(self.app, request)['item']
        deletion = remove(update(self.app, new('即将删除'))['item'])
        receipt = update(self.app, deletion)
        self.app.close()
        backup = self.root / 'saved.zip'
        create_backup(self.root / 'workspace', backup)
        restore_backup(backup, self.root / 'restored')
        for app in (self.application(), self.application('restored')):
            self.assertEqual(catalog(app), {'items': [saved]})
            self.assertEqual(update(app, request), {'item': saved})
            self.assertEqual(update(app, deletion), receipt)
            self.assertEqual(update(app, {**request, 'revision': 1, 'body': '继续修改'})['item']['revision'], 2)


if __name__ == '__main__':
    unittest.main(verbosity=2)
