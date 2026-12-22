"""Exercise directory save recovery through HTTP on disposable local stores."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPResponse
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from threading import Barrier
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import directory_saves
from agent_framework.backups import create_backup, restore_backup
from agent_framework.web import Application, Handler
from agent_framework.workspaces import DEFAULT_WORKSPACE


SPACES, DOMAINS = '/api/workspaces', '/api/agent-domains'
SPACE = {'name': '项目组', 'business': '协作', 'scenario': '审阅', 'description': '空间说明', 'revision': 0}
DOMAIN = {'name': '审核', 'description': '领域用途', 'work_method': '查阅 <依据>\n重新核对 📎'}


def key():
    return 'save-' + uuid4().hex


def lookup(path, request_id):
    return f'{path}/save-requests/{request_id}'


def record(result):
    return {k: v for k, v in result.items() if k != 'request_id'}


class DirectorySaveTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory(prefix='directory-saves-')
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.app = self.application()

    def application(self, directory='data', **options):
        app = Application(self.root / directory, **options)
        self.addCleanup(app.close)
        return app

    def http(self, path, data=None, *, app=None, status=200, token=True, workspace=DEFAULT_WORKSPACE, extra=()):
        # Only the socket is in memory. Use the actual HTTP parser, session
        # guard, routing, mutation lock, SQLite store and response serializer.
        app = app or self.app
        server = SimpleNamespace(application=app, server_address=('127.0.0.1', 9001), request_timeout=5)
        method = 'GET' if data is None else 'POST'
        payload = b'' if data is None else data if isinstance(data, bytes) else json.dumps(data).encode()
        lines = [f'{method} {path} HTTP/1.0', 'Host: 127.0.0.1:9001', 'Content-Type: application/json',
                 f'Content-Length: {len(payload)}']
        if token:
            lines.append('X-Agent-Token: ' + (app.token if token is True else token))
        if workspace:
            lines.append('X-Agent-Workspace: ' + workspace)
        connection, result = Mock(), BytesIO()
        connection.makefile.return_value = BytesIO('\r\n'.join([*lines, *extra, '', '']).encode() + payload)
        connection.sendall.side_effect = result.write
        Handler(connection, ('127.0.0.1', 9002), server)
        result.seek(0)
        connection.makefile.return_value = result
        with HTTPResponse(connection) as response:
            response.begin()
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            body = json.loads(response.read())
            if status is None:
                return response.status, body
            self.assertEqual(response.status, status, body)
            return body

    def missing(self, path, **options):
        packet = self.http(path, status=404, **options)
        self.assertEqual(packet.get('code'), 'directory_save_missing')
        self.assertEqual(set(packet), {'error', 'code'})

    def test_workspace_create_edit_delete_and_replay_keep_saved_snapshot(self):
        create = dict(SPACE, request_id=key())
        created = self.http(SPACES, create, status=201)
        self.assertEqual(created['request_id'], create['request_id'])
        path = SPACES + '/' + created['id']
        self.assertEqual(record(created), self.http(path))
        edit = dict(SPACE, request_id=key(), revision=1, name='   新项目组 📎   ')
        edited = self.http(path, edit)
        self.assertEqual(edited['name'], '新项目组 📎')
        self.assertEqual(edited['revision'], 2)
        self.assertEqual(edited['project_id'], created['project_id'])
        self.assertEqual(self.http(lookup(SPACES, create['request_id'])),
                         dict(request_id=create['request_id'], saved=record(created), current=record(edited)))
        deleted = self.http(path + '/delete', {'revision': 2})
        self.assertTrue(deleted['deleted'])
        self.assertEqual(self.http(path, dict(reversed(list(edit.items())))), dict(edited, replayed=True))
        self.assertEqual(self.http(SPACES, create, status=201), dict(created, replayed=True))
        self.assertEqual(self.http(lookup(SPACES, edit['request_id'])),
                         dict(request_id=edit['request_id'], saved=record(edited), current=deleted))
        self.assertEqual(self.http(path), deleted)

    def test_domain_edit_archive_and_replay_never_unarchive_or_recreate(self):
        create = dict(DOMAIN, request_id=key())
        created = self.http(DOMAINS, create, status=201)
        path = DOMAINS + '/' + created['id']
        self.assertEqual(created, dict(create, id=created['id'], revision=1))
        self.assertEqual(self.http(path), record(created))
        # The existing same-name/same-content create rule also gets a receipt.
        same = self.http(DOMAINS, dict(create, request_id=key()), status=201)
        self.assertEqual(record(same), record(created))
        edit = dict(create, request_id=key(), revision=1, description='新用途')
        edited = self.http(path, edit)
        self.assertEqual(edited, dict(edit, id=created['id'], revision=2))
        self.assertEqual(self.http(lookup(DOMAINS, create['request_id'])),
                         dict(request_id=create['request_id'], saved=record(created),
                              current=dict(record(edited), archived=False)))
        archived = self.http(path + '/archive', {'revision': 2, 'archived': True})
        self.assertEqual(self.http(path, edit), dict(edited, replayed=True))
        self.assertEqual(self.http(DOMAINS, create, status=201), dict(created, replayed=True))
        self.assertEqual(self.http(lookup(DOMAINS, edit['request_id'])),
                         dict(request_id=edit['request_id'], saved=record(edited), current=archived))
        self.assertEqual(self.http(DOMAINS), {'domains': []})
        self.assertEqual(self.http(DOMAINS + '?include_archived=1')['domains'], [dict(archived, agent_count=0)])
        with self.app.control_store.transaction() as db:
            db.execute('DELETE FROM agent_domains WHERE id=?', (created['id'],))
        self.assertIsNone(self.http(lookup(DOMAINS, create['request_id']))['current'])
        self.assertEqual(self.http(DOMAINS, create, status=201), dict(created, replayed=True))
        self.assertEqual(self.http(DOMAINS), {'domains': []})

    def test_legacy_writes_keep_shapes_and_do_not_generate_receipts(self):
        for path, fields in ((SPACES, SPACE), (DOMAINS, DOMAIN)):
            saved = self.http(path, fields, status=201)
            self.assertNotIn('request_id', saved)
            endpoint = path + '/' + saved['id']
            changed = self.http(endpoint, dict(fields, revision=1, name='旧客户端编辑'))
            self.assertEqual(self.http(endpoint), changed)
            self.assertEqual(changed['revision'], 2)
            self.assertNotIn('request_id', changed)
        with self.app.control_store.read_snapshot() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM directory_save_requests').fetchone()[0], 0)

    def test_token_scope_validation_and_unambiguous_missing_result(self):
        for path, fields in ((SPACES, SPACE), (DOMAINS, DOMAIN)):
            request_id = key()
            target = lookup(path, request_id)
            self.missing(target)
            self.http(target, token=False, status=403)
            self.http(target + '/', token='stale', status=403)
            self.http(target, extra=('X-Agent-Token: stale',), status=403)
            self.http(target, {}, status=405)
            self.http(target, extra=('X-Agent-Workspace: workspace-b',), status=400)
            self.http(target + '?workspace_id=workspace-b', status=400)
            self.http(target + '?principal=other', status=400)
            self.http(target, workspace='unknown', status=404)
            self.http(target, extra=('Origin: https://example.invalid',), status=403)
            for invalid in ('save-abc', 'save-' + 'A' * 32, 'save-' + '0' * 33, 'x' * 37):
                self.http(lookup(path, invalid), status=400)
            for invalid in (None, False, 0, {}, [], '', 'save-abc', request_id + '\n', request_id.upper()):
                self.http(path, dict(fields, request_id=invalid), status=400)
            data = dict(fields, request_id=request_id)
            self.http(path, data, workspace='unknown', status=404)
            self.http(path, data, extra=('X-Agent-Workspace: other',), status=400)
            self.http(path, data, token=False, status=403)
            self.http(path, dict(data, principal='other'), status=400)
            self.http(path, dict(data, workspace='other'), status=400)
            self.http(path, dict(data, revision=True), status=400)
            self.http(path, b'{"request_id":"a","request_id":"b"}', status=400)
            self.missing(target)
            saved = self.http(path, data, workspace=None, status=201)
            self.assertEqual(self.http(target)['saved'], record(saved))
            self.assertEqual(self.http(target + '?workspace_id=' + DEFAULT_WORKSPACE, workspace=None)['saved'],
                             record(saved))

    def test_request_key_binds_target_revision_and_original_input(self):
        for path, fields in ((SPACES, SPACE), (DOMAINS, DOMAIN)):
            data = dict(fields, request_id=key())
            saved = self.http(path, data, status=201)
            second = self.http(path, dict(fields, name='第二项'), status=201)
            first_path, second_path = path + '/' + saved['id'], path + '/' + second['id']
            self.http(path, dict(data, name=' ' + data['name']), status=409)
            edit = dict(data, revision=1, description='编辑')
            self.http(first_path, edit, status=409)
            edit['request_id'] = key()
            changed = self.http(first_path, edit)
            self.http(first_path, dict(edit, revision=2), status=409)
            self.http(second_path, edit, status=409)
            self.http(path, edit, status=409)
            failed = dict(edit, request_id=key())
            self.http(first_path, failed, status=409)
            self.missing(lookup(path, failed['request_id']))
            self.assertEqual(self.http(first_path), record(changed))
            self.assertEqual(self.http(second_path), second)

    def test_isolation_between_accounts_tenants_kinds_and_source_workspaces(self):
        other = self.http(SPACES, dict(SPACE, name='另一来源'), status=201)
        teammate, tenant = self.application(principal='another'), self.application(tenant='another')
        shared = key()
        for path, fields in ((SPACES, SPACE), (DOMAINS, DOMAIN)):
            target = lookup(path, shared)
            self.missing(target)
            saved = self.http(path, dict(fields, request_id=shared), status=201)
            self.http(target, app=teammate, token=self.app.token, status=403)
            for index, options in enumerate(({'app': teammate}, {'app': tenant}, {'workspace': other['id']})):
                self.missing(target, **options)
                data = dict(fields, request_id=shared, name=f'其他来源 {index}')
                independent = self.http(path, data, status=201, **options)
                self.assertEqual(self.http(target, **options)['saved'], record(independent))
                self.assertEqual(self.http(target)['saved'], record(saved))
        self.http(SPACES + '/' + other['id'] + '/delete', {'revision': 1})
        self.assertEqual(self.http(lookup(SPACES, shared), workspace=other['id'])['saved']['name'], '其他来源 2')
        blocked = self.http(lookup(DOMAINS, shared), workspace=other['id'], status=404)
        self.assertNotIn('code', blocked)
        self.assertNotIn('其他来源', str(blocked))
        self.http(DOMAINS, dict(DOMAIN, request_id=key()), workspace=other['id'], status=404)

    def test_read_only_reconciliation_one_snapshot_and_no_copy_of_raw_input(self):
        data = dict(DOMAIN, request_id=key(), name='   规范名  ')
        saved = self.http(DOMAINS, data, status=201)
        store = self.app.control_store
        with store.read_snapshot() as db:
            row = dict(db.execute('SELECT * FROM directory_save_requests').fetchone())
        self.assertEqual(json.loads(row.pop('saved')), record(saved))
        self.assertNotIn(DOMAIN['work_method'], str(row))
        self.assertNotIn('规范名', str(row))
        connect = store.connect
        statements = []

        def readonly():
            db = connect()
            db.execute('PRAGMA query_only=ON')
            db.set_trace_callback(statements.append)
            return db

        with patch.object(store, 'connect', side_effect=readonly) as opened, \
                patch.object(self.app, 'scoped', side_effect=AssertionError('registry initialized')):
            result = self.http(lookup(DOMAINS, data['request_id']))
        self.assertEqual(result['saved'], record(saved))
        self.assertEqual(opened.call_count, 1)
        self.assertEqual(statements.count('BEGIN'), 1)

    def test_concurrent_independent_application_locks_share_one_commit_and_one_version(self):
        peer = self.application()

        def race(path, left, right):
            barrier = Barrier(2)

            def post(app, body):
                barrier.wait(timeout=5)
                return self.http(path, body, app=app, status=None)

            with ThreadPoolExecutor(max_workers=2) as pool:
                futures = [pool.submit(post, self.app, left), pool.submit(post, peer, right)]
                return [f.result(timeout=10) for f in futures]

        for path, fields in ((SPACES, SPACE), (DOMAINS, DOMAIN)):
            data = dict(fields, request_id=key())
            pair = race(path, data, data)
            self.assertEqual([code for code, _ in pair], [201, 201])
            fresh, replay = sorted((value for _, value in pair), key=lambda value: 'replayed' in value)
            self.assertNotIn('replayed', fresh)
            self.assertEqual(replay, dict(fresh, replayed=True))
            endpoint = path + '/' + fresh['id']
            edit = dict(data, request_id=key(), revision=1, name='并发编辑')
            pair = race(endpoint, edit, edit)
            self.assertEqual([code for code, _ in pair], [200, 200])
            self.assertEqual(sum(value.get('replayed', False) for _, value in pair), 1)
            self.assertEqual(self.http(endpoint)['revision'], 2)
            for revision, same_key in ((2, True), (3, False)):
                left = dict(edit, revision=revision, request_id=key())
                right = dict(left, description='另一次保存', request_id=left['request_id'] if same_key else key())
                pair = race(endpoint, left, right)
                self.assertEqual(sorted(code for code, _ in pair), [200, 409])
                winner = next(value for code, value in pair if code == 200)
                self.assertEqual(winner['revision'], revision + 1)
                self.assertEqual(record(winner), self.http(endpoint))
                self.assertEqual(self.http(lookup(path, winner['request_id']))['saved'], record(winner))
                if not same_key:
                    loser = left if right['request_id'] == winner['request_id'] else right
                    self.missing(lookup(path, loser['request_id']))

    def test_receipt_failure_rolls_back_creation_and_edit(self):
        existing = {path: self.http(path, fields, status=201) for path, fields in ((SPACES, SPACE), (DOMAINS, DOMAIN))}
        with self.app.control_store.transaction() as db:
            db.execute("""CREATE TRIGGER fail_save BEFORE INSERT ON directory_save_requests
                          BEGIN SELECT RAISE(ABORT,'receipt storage failure'); END""")
        for path, fields in ((SPACES, SPACE), (DOMAINS, DOMAIN)):
            before = self.http(path)
            for identity in (None, existing[path]['id']):
                data = dict(fields, request_id=key(), name='不能部分写入')
                if identity:
                    data['revision'] = 1
                with self.assertRaisesRegex(sqlite3.IntegrityError, 'receipt storage failure'):
                    directory_saves.save(self.app, DEFAULT_WORKSPACE, path.split('/')[-1], data, identity)
                self.missing(lookup(path, data['request_id']))
                self.assertEqual(self.http(path), before)

    def test_old_store_upgrade_restart_and_backup_restore_keep_receipts(self):
        legacy = self.http(SPACES, dict(SPACE, name='旧记录'), status=201)
        with self.app.control_store.transaction() as db:
            db.execute('DROP TABLE directory_save_requests')
        self.app.close()
        self.app = self.application()
        self.assertEqual(self.http(SPACES + '/' + legacy['id']), legacy)
        requests = []
        for path, fields in ((SPACES, SPACE), (DOMAINS, DOMAIN)):
            data = dict(fields, request_id=key())
            saved = self.http(path, data, status=201)
            self.http(path + '/' + saved['id'], dict(fields, name='保存后变更', revision=1))
            requests.append((path, data, saved, self.http(lookup(path, data['request_id']))))
        self.app.close()
        archive = self.root / 'backup.zip'
        self.assertTrue(create_backup(self.root / 'data', archive)['valid'])
        self.assertTrue(restore_backup(archive, self.root / 'restored')['valid'])
        for directory in ('data', 'restored'):
            app = self.application(directory)
            for path, data, saved, receipt in requests:
                target = lookup(path, data['request_id'])
                self.http(target, app=app, token=self.app.token, status=403)
                self.assertEqual(self.http(target, app=app), receipt)
                self.assertEqual(self.http(path, data, app=app, status=201), dict(saved, replayed=True))
                self.assertEqual(self.http(target, app=app), receipt)


if __name__ == '__main__':
    unittest.main(verbosity=2)
