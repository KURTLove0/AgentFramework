"""Exercise personal reply lists with disposable workspaces and mock conversations."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import reply_library, reply_lists, reply_marks
from agent_framework.backups import create_backup, restore_backup, verify_backup
from agent_framework.definitions import default_definition
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from agent_framework.workspaces import WorkspaceDeleted


def reference(row):
    return {k: row[k] for k in ('task_id', 'run_id', 'number', 'revision', 'checkpoint_version')}


def new(*rows, title='例会纪要'):
    return {'id': 'rl-' + str(uuid4()), 'revision': 0, 'title': title,
            'items': [reference(row) for row in rows]}


def delete(summary):
    return {'id': summary['id'], 'revision': summary['revision'], 'delete': True}


class ReplyListTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='agent-reply-lists-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.app = self.application()
        self.store = self.app.control_store
        self.first = self.create(self.app, 'first')

    def application(self, directory='data', **options):
        app = Application(self.root / directory, **options)
        self.addCleanup(app.close)
        return app

    def other_workspace(self):
        space = self.app.workspaces.save({'name': '另一空间', 'business': '测试',
                                          'scenario': '隔离', 'description': '', 'revision': 0})
        return self.app.scoped(space['id'])

    def finish_and_mark(self, app, run, task, number):
        self.assertEqual(app.runtime().run(run, app.tenant)['status'], 'SUCCEEDED')
        reply_marks.update(app, task, {'run_id': run, 'number': number, 'revision': 0, 'marked': True})
        return reply_library.page(app, {})['items'][0]

    def create(self, app, request):
        agent = app.save_agent({
            'name': '清单助手 ' + request, 'revision': 0, 'description': '测试',
            'runtime': 'mock', 'model': '', 'options': {}, 'prompt': '内部指令',
            'skills': [], 'mcp_servers': [],
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        run = app.start_task({'goal': '内部需求 ' + request, 'agent_id': agent['id'],
                              'agent_revision': agent['revision'], 'request_id': request},
                             start=False)['run']['run_id']
        return self.finish_and_mark(app, run, run, 1)

    def child(self):
        task = self.first['task_id']
        with patch.object(self.app, 'schedule'):
            submitted = TaskConversations(self.app, self.store).append(task, {
                'content': '内部追问', 'revision': 1, 'request_id': 'follow-up',
            })
        return self.finish_and_mark(self.app, submitted['submission']['run_id'], task, 2)

    def mark(self, row, marked, revision):
        reply_marks.update(self.app, row['task_id'], {
            'run_id': row['run_id'], 'number': row['number'], 'revision': revision, 'marked': marked,
        })

    def test_exact_order_current_titles_and_archive_flags_without_copying_replies(self):
        task = self.first['task_id']
        child, other = self.child(), self.create(self.app, 'other')
        self.assertEqual(reply_lists.catalog(self.app), {'items': []})
        data = new(child, other, self.first, title='  周报 📌　')
        saved = reply_lists.update(self.app, data)['item']
        self.assertEqual(saved, {'id': data['id'], 'revision': 1, 'count': 3,
                                 'title': '周报 📌', 'updated_at': saved['updated_at']})
        self.assertEqual(reply_lists.catalog(self.app), {'items': [saved]})
        with self.store.connect() as db:
            row = db.execute('SELECT * FROM reply_lists').fetchone()
            self.assertEqual(json.loads(row['items']), data['items'])
            self.assertNotIn('内部', str(dict(row)))
        self.app.rename_task(task, {'name': '最新任务名', 'revision': 0})
        rev = self.app.detail(task)['archive']['revision']
        self.app.archive_task(task, {'revision': rev, 'archived': True})
        before = self.app.detail(task)['events']
        with patch.object(self.store, 'transaction', side_effect=AssertionError('write')), \
                patch.object(self.store, 'load', side_effect=AssertionError('hydrated run')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('hydrated task')):
            actual = reply_lists.detail(self.app, data['id'])
            current = {r['run_id']: r for r in reply_library.page(self.app, {})['items']}
        expected = [current[item['run_id']] for item in data['items']]
        self.assertEqual(actual, {'item': {**saved, 'items': expected}})
        self.assertEqual([r['archived'] for r in expected], [True, False, True])
        self.assertEqual(expected[0]['title'], '最新任务名')
        self.assertEqual(self.app.detail(task)['events'], before)
        self.assertEqual(reply_library.compile_replies(self.app, {'items': data['items'], 'sources': False})['items'],
                         data['items'])

    def test_actual_knowledge_answer_does_not_save_sources_or_source_consent(self):
        library, access = self.app.library(), self.app.library_access()
        version = library.create(access, {
            'kind': 'KNOWLEDGE', 'title': '签收要求', 'visibility': 'PRIVATE',
            'content': {'text': 'pickupmanifest 单号复核，留存签名。', 'limitations': ['只供复核']}})
        library.transition(access, version['ref'], 'REVIEW')
        library.transition(access, version['ref'], 'PUBLISHED')
        run = self.app.create({'runtime': 'mock', 'start': False, 'goal': 'pickupmanifest',
                               'domain_pack_ref': 'knowledge-answer@1.0.0'})['run']['run_id']
        row = self.finish_and_mark(self.app, run, run, 1)
        self.assertTrue(row['has_sources'])
        data = new(row)
        reply_lists.update(self.app, data)
        self.assertEqual(reply_lists.detail(self.app, data['id'])['item']['items'], [row])
        with self.store.connect() as db:
            stored = db.execute('SELECT items FROM reply_lists').fetchone()[0]
        self.assertEqual(json.loads(stored), [reference(row)])
        for forbidden in ('pickupmanifest', 'sources', version['ref'], '只供复核'):
            self.assertNotIn(forbidden, stored)
        with self.assertRaises(ValueError):
            reply_lists.update(self.app, {**data, 'sources': True})

    def test_strict_validation_before_writes_and_unicode_title_limit(self):
        data = new(self.first)
        row, = data['items']
        bad = [None, {}, [], {**data, 'workspace': 'other'}, delete(data), {**data, 'delete': True},
               {**delete(data), 'delete': 1, 'revision': 1}, {**data, 'items': [self.first]},
               {**data, 'items': [row, {**row, 'run_id': 'other'}]}]
        for field, values in {
            'id': [None, 1, '', 'rl-', 'other', data['id'].upper(), data['id'] + '/', data['id'] + '\n'],
            'revision': [-1, True, 1.5, '0', None, 2**53 - 1],
            'title': [None, True, [], '', '　 ', '\ufeff　\ufeff', '\udfff', '名' * 61, 'a\nb', 'a\rb', 'a\u2028b', 'a\0b'],
            'items': [None, [], row, [None], [row] * 51, [row, row]],
        }.items():
            bad.extend({**data, field: value} for value in values)
        for field in row:
            bad.append({**data, 'items': [{k: v for k, v in row.items() if k != field}]})
            for invalid in (None, '', 'x/y', True, -1, 2**53):
                bad.append({**data, 'items': [{**row, field: invalid}]})
        with patch.object(self.store, 'transaction', side_effect=AssertionError('invalid payload opened a write')):
            for i, payload in enumerate(bad):
                with self.subTest(i=i), self.assertRaises(ValueError):
                    reply_lists.update(self.app, payload)
        with self.assertRaises(ValueError):
            reply_lists.detail(self.app, '../private')
        saved = reply_lists.update(self.app, {**data, 'title': '\ufeff 📌' + '名' * 59 + '　\ufeff'})['item']
        self.assertEqual(saved['title'], '📌' + '名' * 59)

    def test_stale_replies_preserve_only_position_even_after_remarking(self):
        other, child = self.create(self.app, 'other'), self.child()
        data = new(child, other, self.first)
        saved = reply_lists.update(self.app, data)
        self.mark(other, False, 1)
        for revision in (2, 3):
            if revision == 3:
                self.mark(other, True, 2)
            self.assertEqual(reply_lists.update(self.app, data), saved)
            detail = reply_lists.detail(self.app, data['id'])['item']
            self.assertEqual(detail['items'], [child, None, self.first])
            self.assertNotIn(other['run_id'], str(detail))
            self.assertNotIn(other['title'], str(detail))
            for attempt in (new(child, other, title='独立副本'), {**data, 'revision': 1, 'title': '更新'}):
                with self.assertRaises(reply_library.ReplySelectionConflict) as error:
                    reply_lists.update(self.app, attempt)
                self.assertEqual(error.exception.position, 2)
                self.assertNotIn(other['title'], str(error.exception))
            self.assertEqual(reply_lists.catalog(self.app)['items'], [saved['item']])
        changed = {**data, 'revision': 1, 'items': [reference(child), reference(self.first)]}
        self.assertEqual(reply_lists.update(self.app, changed)['item']['count'], 2)
        self.assertEqual(reply_lists.detail(self.app, data['id'])['item']['items'], [child, self.first])

    def test_read_snapshot_cannot_mix_revisions_across_concurrent_unmark(self):
        other = self.create(self.app, 'other')
        data = new(self.first, other)
        reply_lists.update(self.app, data)
        resolve = reply_lists._resolve

        def read(db, scope, item):
            if item['run_id'] == self.first['run_id']:
                self.mark(other, False, 1)
            return resolve(db, scope, item)

        with patch.object(reply_lists, '_resolve', side_effect=read):
            self.assertEqual(reply_lists.detail(self.app, data['id'])['item']['items'], [self.first, other])
        self.assertEqual(reply_lists.detail(self.app, data['id'])['item']['items'], [self.first, None])

    def test_owner_root_turn_checkpoint_and_cancellation_are_rechecked(self):
        child = self.child()
        data = new(child)
        reply_lists.update(self.app, data)

        def invalid():
            self.assertEqual(reply_lists.detail(self.app, data['id'])['item']['items'], [None])
            with self.assertRaises(reply_library.ReplySelectionConflict):
                reply_lists.update(self.app, {**data, 'revision': 1})

        for row in (child, self.first):
            run = row['run_id']
            for path in ('$.task.tenant_id', '$.task.principal', '$.task.project_id',
                         '$.task.conversation_context.task_id'):
                with self.subTest(run=run, path=path):
                    with self.store.transaction() as db:
                        original = db.execute('SELECT state FROM runs WHERE id=?', (run,)).fetchone()[0]
                        db.execute("UPDATE runs SET state=json_set(state,?,'outside') WHERE id=?", (path, run))
                    invalid()
                    with self.store.transaction() as db:
                        db.execute('UPDATE runs SET state=? WHERE id=?', (original, run))
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='QUEUED' WHERE number=2")
        invalid()
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='RUNNING' WHERE number=2")
            db.execute('INSERT INTO run_cancellations VALUES(?,?,1,0,0,?,?,NULL,NULL,NULL)',
                       (self.app.tenant, child['run_id'], self.app.principal, 'test'))
        invalid()
        with self.store.transaction() as db:
            db.execute('DELETE FROM run_cancellations')
            db.execute("UPDATE runs SET state=json_set(state,'$.version',version+1),version=version+1 WHERE id=?",
                       (child['run_id'],))
        invalid()
        self.assertIn(child['run_id'], [entry['run_id'] for entry in reply_library.page(self.app, {})['items']])

    def test_saved_references_cannot_override_query_scope_or_echo_unexpected_content(self):
        data = new(self.first)
        reply_lists.update(self.app, data)
        with self.store.transaction() as db:
            db.execute('UPDATE reply_lists SET items=?',
                       (json.dumps([{**reference(self.first), 'principal': 'other', 'content': 'private'}]),))
        with self.assertRaises(ConfigConflict) as rejected:
            reply_lists.detail(self.app, data['id'])
        self.assertNotIn('private', str(rejected.exception))

    def test_replay_create_reorder_and_delete_cannot_advance_versions_or_resurrect(self):
        other = self.create(self.app, 'other')
        data = new(self.first, other)
        original = reply_lists.update(self.app, data)['item']
        self.assertEqual(reply_lists.update(self.app, data)['item'], original)
        second = reply_lists.update(self.app, new(self.first, title='另一清单'))['item']
        self.assertEqual(reply_lists.catalog(self.app)['items'], [second, original])
        change = {**data, 'revision': 1, 'items': list(reversed(data['items']))}
        saved = reply_lists.update(self.app, change)['item']
        self.assertEqual(saved['revision'], 2)
        self.assertEqual(reply_lists.update(self.app, change)['item'], saved)
        self.assertEqual(reply_lists.catalog(self.app)['items'], [saved, second])
        self.assertEqual(reply_lists.detail(self.app, data['id'])['item']['items'], [other, self.first])
        for old in (data, delete(original), {**change, 'items': data['items']}):
            with self.assertRaises(ConfigConflict):
                reply_lists.update(self.app, old)
        deleted = {'item': {'id': data['id'], 'revision': 3, 'deleted': True}}
        self.assertEqual(reply_lists.update(self.app, delete(saved)), deleted)
        self.assertEqual(reply_lists.update(self.app, delete(saved)), deleted)
        self.assertEqual(reply_lists.catalog(self.app)['items'], [second])
        with self.assertRaises(KeyError):
            reply_lists.detail(self.app, data['id'])
        with self.store.connect() as db:
            row = db.execute('SELECT revision,title,items FROM reply_lists WHERE id=?', (data['id'],)).fetchone()
            self.assertEqual(tuple(row), (3, None, None))
        for old in (data, change, {**change, 'revision': 3}, {**data, 'revision': 2}):
            with self.assertRaises(ConfigConflict):
                reply_lists.update(self.app, old)
        self.assertEqual(reply_library.page(self.app, {})['items'], [other, self.first])

    def test_concurrent_windows_replay_identical_writes_but_reject_conflicting_changes(self):
        other = self.application()
        barrier = Barrier(2)

        def write(app, request):
            barrier.wait(timeout=5)
            try:
                return reply_lists.update(app, request)['item']
            except ConfigConflict:
                return None

        data = new(self.first)
        with ThreadPoolExecutor(max_workers=2) as pool:
            pair = list(pool.map(write, [self.app, other], [data, data]))
            self.assertEqual(pair[0], pair[1])
            self.assertEqual(pair[0]['revision'], 1)
            results = list(pool.map(write, [self.app, other], [
                {**data, 'revision': 1, 'title': title} for title in ['第一窗口', '第二窗口']]))
        self.assertEqual(results.count(None), 1)
        saved = next(row for row in results if row)
        self.assertEqual(saved['revision'], 2)
        self.assertEqual(reply_lists.catalog(other)['items'], [saved])
        with self.assertRaises(ConfigConflict):
            reply_lists.update(self.app, delete(pair[0]))

    def test_unique_titles_and_limit_count_only_live_rows(self):
        data = new(self.first, title=' 清单 0 ')
        first = reply_lists.update(self.app, data)['item']
        for i in range(1, 60):
            reply_lists.update(self.app, new(self.first, title=f'清单 {i}'))
        for payload in (new(self.first, title='清单 0'), {**data, 'revision': 1, 'title': '清单 1'}):
            with self.assertRaisesRegex(ValueError, '同名'):
                reply_lists.update(self.app, payload)
        with self.assertRaisesRegex(ValueError, '60'):
            reply_lists.update(self.app, new(self.first))
        self.assertEqual(reply_lists.update(self.app, data)['item'], first)
        renamed = reply_lists.update(self.app, {**data, 'revision': 1, 'title': '改名'})['item']
        reply_lists.update(self.app, delete(renamed))
        replacement = reply_lists.update(self.app, new(self.first, title='改名'))['item']
        self.assertNotEqual(replacement['id'], data['id'])
        self.assertEqual(len(reply_lists.catalog(self.app)['items']), 60)

    def test_identical_ids_and_titles_scoped_to_tenant_workspace_and_reader(self):
        data = new(self.first)
        saved = reply_lists.update(self.app, data)['item']
        for i, other in enumerate([self.application(principal='someone'), self.application(tenant='another'),
                                   self.other_workspace()]):
            self.assertEqual(reply_lists.catalog(other)['items'], [])
            with self.assertRaises(KeyError):
                reply_lists.detail(other, data['id'])
            with self.assertRaises(ConfigConflict):
                reply_lists.update(other, delete(saved))
            with self.assertRaises(reply_library.ReplySelectionConflict) as denied:
                reply_lists.update(other, data)
            self.assertNotIn(self.first['run_id'], str(denied.exception))
            local = self.create(other, f'private-{i}')
            copy = {**new(local), 'id': data['id']}
            stored = reply_lists.update(other, copy)['item']
            self.assertEqual(reply_lists.catalog(other)['items'], [stored])
            self.assertEqual(reply_lists.detail(other, data['id'])['item']['items'], [local])
            self.assertEqual(reply_lists.detail(self.app, data['id'])['item']['items'], [self.first])

    def test_unavailable_workspace_prevents_reads_and_receipt_replay(self):
        self.other_workspace()
        data = new(self.first)
        saved = reply_lists.update(self.app, data)['item']
        space = self.app.workspace
        deleted = self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        with self.assertRaises(WorkspaceDeleted):
            reply_lists.catalog(self.app)
        with self.assertRaises(WorkspaceDeleted):
            reply_lists.detail(self.app, data['id'])
        for payload in (data, delete(saved), new(self.first, title='新建')):
            with self.assertRaises(WorkspaceDeleted):
                reply_lists.update(self.app, payload)
        self.app.workspaces.lifecycle(space['id'], deleted['revision'], False)
        self.assertEqual(reply_lists.catalog(self.app)['items'], [saved])

    def test_exactly_fifty_rows_survive_library_pagination_and_preserve_order(self):
        state = self.store.load(self.app.tenant, self.first['run_id'])
        state['task'].pop('conversation_context', None)
        # Additional checkpoints copied from our mock answer keep this a fast boundary test.
        with self.store.transaction() as db:
            for i in range(50):
                run = f'selected-{i}'
                db.execute('INSERT INTO runs(tenant_id,id,version,state) VALUES(?,?,?,?)',
                           (self.app.tenant, run, state['version'], json.dumps({**state, 'run_id': run})))
        for i in range(50):
            run = f'selected-{i}'
            reply_marks.update(self.app, run, {'number': 1, 'revision': 0, 'run_id': run, 'marked': True})
        rows = list(reversed(reply_library.page(self.app, {'limit': ['50']})['items']))
        self.assertEqual(len(rows), 50)
        data = new(*rows)
        reply_lists.update(self.app, data)
        self.assertEqual(reply_lists.detail(self.app, data['id'])['item']['items'], rows)
        with self.assertRaisesRegex(ValueError, '50'):
            reply_lists.update(self.app, new(*rows, self.first))

    def test_upgrade_restart_and_backup_restore_keep_order_revisions_and_tombstones(self):
        child = self.child()
        old_page = reply_library.page(self.app, {})
        with self.store.transaction() as db:
            db.execute('DROP TABLE reply_lists')
        self.app.close()
        app = self.application()
        self.assertEqual(reply_lists.catalog(app), {'items': []})
        self.assertEqual(reply_library.page(app, {}), old_page)
        data = new(self.first, child)
        saved = reply_lists.update(app, data)['item']
        deletion = delete(reply_lists.update(app, new(child, title='已删除'))['item'])
        receipt = reply_lists.update(app, deletion)
        app.close()
        backup = self.root / 'backup.zip'
        self.assertTrue(create_backup(self.root / 'data', backup)['valid'])
        self.assertTrue(verify_backup(backup)['valid'])
        self.assertTrue(restore_backup(backup, self.root / 'restored')['valid'])
        for storage in ('data', 'restored'):
            restored = self.application(storage)
            self.assertEqual(reply_lists.catalog(restored)['items'], [saved])
            self.assertEqual(reply_lists.detail(restored, data['id'])['item']['items'], [self.first, child])
            self.assertEqual(reply_lists.update(restored, deletion), receipt)
            self.assertEqual(reply_lists.update(restored, data)['item'], saved)
            self.assertEqual(reply_lists.update(restored, {**data, 'revision': 1, 'title': '修改'})['item']['revision'], 2)
            with self.assertRaises(KeyError):
                reply_lists.detail(self.application(storage, principal='other'), data['id'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
