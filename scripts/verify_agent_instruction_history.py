"""Exercise the work-instruction timeline against isolated mock Agent profiles."""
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
from agent_framework.backups import create_backup, restore_backup, verify_backup
from agent_framework.runtime_config import ConfigConflict
from agent_framework.store import Store
from agent_framework.web import Application, Handler
from agent_framework.workspaces import DEFAULT_WORKSPACE


def profile(revision=0, prompt='第一版 📎\n<原文> "引用" & \\n'):
    return {'name': '测试助手', 'description': '仅存在于完整配置', 'runtime': 'mock', 'model': '',
            'options': {}, 'revision': revision, 'request_id': 'save-' + uuid4().hex, 'prompt': prompt,
            'skills': [{'name': '私有方法', 'instructions': '不能出现在历史里', 'enabled': False}],
            'mcp_servers': [{'name': 'private', 'transport': 'stdio', 'command': 'never-run',
                             'url': '', 'args': [], 'env_vars': ['PRIVATE_KEY'], 'bearer_env': '',
                             'tools': [], 'enabled': False}]}


def instruction(saved):
    return {field: saved[field] for field in ('revision', 'prompt', 'updated_at', 'archived')}


class AgentInstructionHistoryTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory(prefix='agent-instruction-history-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.app = self.application()
        self.create = profile()
        self.first = self.app.save_agent(self.create)
        self.identity = self.first['id']
        self.agent = '/api/agents/' + self.identity
        self.path = self.agent + '/instruction-history'

    def application(self, directory='data', **options):
        app = Application(self.root / directory, **options)
        self.addCleanup(app.close)
        return app

    def http(self, path, data=None, *, status=200, app=None, token=True, workspace=DEFAULT_WORKSPACE, extra=()):
        # Only the socket is mocked. Use the real HTTP parser, guard, routing and serialization.
        app = app or self.app
        server = SimpleNamespace(application=app, server_address=('127.0.0.1', 9001), request_timeout=5)
        method = 'GET' if data is None else 'POST'
        payload = b'' if data is None else json.dumps(data).encode()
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
            self.assertEqual(response.status, status, body)
            return body

    def test_create_edit_archive_restore_and_replays_only_store_replaced_instructions(self):
        self.assertTrue(self.http('/api/agents', self.create, status=201)['save_receipt']['replayed'])
        self.assertEqual(self.http(self.path + '?revision=1'), {
            'agent_id': self.identity, 'current': instruction(self.first),
            'items': [], 'next_before': None, 'target': None})
        edit = profile(1, '新版 🪄\n' + '字' * 7995)
        second = self.http(self.agent, edit)
        self.http(self.agent, profile(1), status=409)
        self.http(self.agent, dict(edit, prompt='不同内容'), status=409)
        self.http(self.agent, profile(2, ''), status=400)
        archive = {'revision': 2, 'archived': True}
        third = self.http(self.agent + '/archive', archive)
        self.assertTrue(third['archived'])
        self.assertEqual(self.http(self.path)['current'], instruction(third))
        self.http(self.agent + '/archive', archive, status=409)
        self.http(self.agent, profile(3), status=409)
        fourth = self.http(self.agent + '/archive', {'revision': 3, 'archived': False})
        replay = self.http(self.agent, edit)
        self.assertTrue(replay['save_receipt']['replayed'])
        self.assertEqual(replay['save_receipt']['revision'], 2)
        self.assertEqual(replay['revision'], 4)
        self.assertEqual(self.http(self.path + '?revision=3'), {
            'agent_id': self.identity, 'current': instruction(fourth), 'next_before': None,
            'items': list(map(instruction, [third, second, self.first])), 'target': instruction(third)})
        with self.app.control_store.read_snapshot() as db:
            rows = db.execute('SELECT * FROM agent_instruction_history ORDER BY revision').fetchall()
            self.assertEqual([dict(row) for row in rows], [
                dict(instruction(item), tenant=self.app.tenant, workspace=DEFAULT_WORKSPACE, agent_id=self.identity)
                for item in (self.first, second, third)])
            self.assertEqual(db.execute('SELECT COUNT(*) FROM runs').fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM compiled_agents').fetchone()[0], 0)

    def test_page_and_target_are_independent_and_future_versions_stay_hidden(self):
        saved = [instruction(self.first)]
        for revision in range(1, 22):
            saved.append(instruction(self.app.save_agent(profile(revision, f'指令 {revision + 1}'), self.identity)))
        previous = saved[-2::-1]
        for query, start, next_before, target in [
                ('revision=1', 0, 12, saved[0]), ('before=12&revision=21', 10, 2, saved[20]),
                ('revision=2&before=2', 20, None, saved[1]), ('before=1', 21, None, None),
                ('before=11&revision=22', 11, None, None), ('before=9007199254740991&revision=23', 0, 12, None)]:
            with self.subTest(query=query):
                self.assertEqual(self.http(self.path + '?' + query), {
                    'agent_id': self.identity, 'current': saved[-1], 'items': previous[start:start + 10],
                    'target': target, 'next_before': next_before})

    def test_guard_and_query_validation(self):
        for token in (False, 'expired'):
            self.http(self.path + '/', token=token, status=403)
        self.http(self.path, extra=('X-Agent-Token: duplicate',), status=403)
        self.http(self.path, extra=('Origin: https://example.invalid',), status=403)
        self.http(self.path, extra=('X-Agent-Workspace: second',), status=400)
        self.http(self.path, {'revision': 1}, status=405)
        self.http('/api/agents/agent-missing/instruction-history', status=404)
        for query in ('id=1', 'workspace_id=other', 'before=1&unknown=', 'revision=1&revision=1',
                      'before=3&before=2', 'revision=1&before=2&x=3', 'before', 'revision=1&'):
            self.http(self.path + '?' + query, status=400)
        for key in ('before', 'revision'):
            for invalid in ('', '0', '-1', '01', '1.0', '1e1', '+1', '%2B1', '%EF%BC%91', '9007199254740992'):
                with self.subTest(key=key, invalid=invalid):
                    self.http(self.path + '?' + key + '=' + invalid, status=400)
            for value in (0, -1, False, True, 1.0, '1', 2**53):
                with self.assertRaises(ValueError):
                    self.app.agents.instruction_history(self.identity, **{key: value})
        self.assertEqual(self.http(self.path)['items'], [])

    def test_scope_is_shared_inside_the_active_workspace_only(self):
        self.app.save_agent(profile(1, '新指令'), self.identity)
        expected = self.http(self.path)
        self.assertEqual(self.http(self.path, workspace=None), expected)
        self.assertEqual(self.http(self.path, app=self.application(principal='colleague')), expected)
        other = self.application(tenant='other-tenant')
        self.http(self.path, app=other, status=404)
        space = self.app.workspaces.save({'name': '另一项目', 'business': '例行', 'scenario': '评测',
                                         'description': '', 'revision': 0})['id']
        self.http(self.path, workspace=space, status=404)
        scoped = self.app.scoped(space)
        second = scoped.save_agent(profile(0, '另一空间的原文'))
        scoped.save_agent(profile(1, '另一空间的新版'), second['id'])
        another = self.path.replace(self.identity, second['id'])
        self.http(another, status=404)
        self.assertEqual(self.http(another, workspace=space)['items'], [instruction(second)])
        self.assertTrue(self.app.workspaces.deletion_check(space)['can_delete'])
        self.app.workspaces.lifecycle(space, 1, True)
        self.http(another, workspace=space, status=404)
        with self.assertRaises(KeyError):
            scoped.agents.instruction_history(second['id'])
        with self.assertRaises(KeyError):
            scoped.agents.archive(second['id'], 2)
        self.app.workspaces.lifecycle(space, 2, False)
        self.assertEqual(self.http(another, workspace=space)['items'], [instruction(second)])
        self.assertEqual(self.http(self.path), expected)

    def test_read_uses_one_query_only_snapshot_during_a_concurrent_edit(self):
        second = self.app.save_agent(profile(1, '第二版'), self.identity)
        peer = self.application()
        store = self.app.agents.store
        connect = store.connect
        edits = []
        statements = []

        def readonly():
            db = connect()
            db.execute('PRAGMA query_only=ON')

            def between_reads(sql):
                statements.append(sql)
                if 'FROM agent_instruction_history' in sql and not edits:
                    edits.append(peer.save_agent(profile(2, '第三版'), self.identity))

            db.set_trace_callback(between_reads)
            return db

        with patch.object(store, 'connect', side_effect=readonly) as opened, \
                patch.object(self.app, 'scoped', side_effect=AssertionError('unexpected registry initialization')):
            result = self.http(self.path + '?revision=1')
        self.assertEqual(opened.call_count, 1)
        self.assertEqual(statements.count('BEGIN'), 1)
        self.assertEqual(len(edits), 1)
        self.assertEqual(result['current'], instruction(second))
        self.assertEqual(result['items'], [instruction(self.first)])
        self.assertEqual(result['target'], instruction(self.first))
        self.assertEqual(self.http(self.path)['current'], instruction(edits[0]))

    def test_concurrent_unique_and_replayed_edits_create_one_history_row_per_revision(self):
        peer = self.application()
        for revision in (1, 2):
            barrier = Barrier(2)
            left = profile(revision, '左侧')
            right = left if revision == 1 else profile(revision, '右侧')

            def save(app, payload):
                barrier.wait(timeout=5)
                try:
                    return app.save_agent(payload, self.identity)
                except ConfigConflict:
                    return None

            with ThreadPoolExecutor(max_workers=2) as pool:
                results = [pool.submit(save, self.app, left), pool.submit(save, peer, right)]
                responses = [future.result(timeout=10) for future in results]
            if revision == 1:
                self.assertEqual(sorted(item['save_receipt']['replayed'] for item in responses), [False, True])
            else:
                self.assertEqual(responses.count(None), 1)
            body = self.http(self.path)
            self.assertEqual(body['current']['revision'], revision + 1)
            self.assertEqual([item['revision'] for item in body['items']], list(range(revision, 0, -1)))

    def test_failed_profile_history_or_receipt_write_rolls_back_the_whole_change(self):
        before = self.http(self.path)
        edit = profile(1, '不能部分写入')
        for operation in ('INSERT ON agent_save_requests', 'INSERT ON agent_instruction_history',
                          'UPDATE ON agent_profiles'):
            with self.app.control_store.transaction() as db:
                db.execute(f"""CREATE TRIGGER fail_write BEFORE {operation}
                               BEGIN SELECT RAISE(ABORT,'simulated failure'); END""")
            with self.assertRaisesRegex(sqlite3.IntegrityError, 'simulated failure'):
                if operation.startswith('UPDATE'):
                    self.app.agents.archive(self.identity, 1)
                else:
                    self.app.save_agent(edit, self.identity)
            with self.app.control_store.transaction() as db:
                db.execute('DROP TRIGGER fail_write')
            self.assertEqual(self.http(self.path), before)
            with self.assertRaises(KeyError):
                self.app.agents.save_request(edit['request_id'], principal=self.app.principal)

    def test_legacy_read_only_upgrade_gaps_restart_and_backup_restore(self):
        with self.app.control_store.transaction() as db:
            db.execute('DROP TABLE agent_instruction_history')
        readonly = Store(self.app.control_store.path, read_only=True)
        with patch.object(self.app.agents, 'store', readonly):
            self.assertEqual(self.http(self.path)['items'], [])
            with readonly.connect() as db:
                self.assertIsNone(db.execute("SELECT 1 FROM sqlite_master WHERE name='agent_instruction_history'").fetchone())
        self.app.close()
        self.app = self.application()
        self.app.save_agent(profile(1, '第二版'), self.identity)
        # A downgraded build still uses the original profile schema and knows nothing about history.
        with self.app.control_store.transaction() as db:
            db.execute("""UPDATE agent_profiles SET revision=3, updated=updated+1,
                          data=json_set(data,'$.prompt','旧版程序编辑') WHERE tenant=? AND id=?""",
                       (self.app.tenant, self.identity))
        third = self.app.agents.get(self.identity)
        fourth = self.app.save_agent(profile(3, '升级后编辑'), self.identity)
        expected = {'agent_id': self.identity, 'current': instruction(fourth),
                    'items': [instruction(third), instruction(self.first)], 'target': None, 'next_before': None}
        self.assertEqual(self.http(self.path + '?revision=2'), expected)
        self.app.close()
        archive = self.root / 'backup.zip'
        self.assertTrue(create_backup(self.root / 'data', archive)['valid'])
        report = verify_backup(archive)
        self.assertEqual(report['contents']['counts']['agents'], 1)
        summary = json.dumps(report, ensure_ascii=False)
        for private in (self.identity, '第一版', '旧版程序编辑', '升级后编辑', 'PRIVATE_KEY', self.first['name']):
            self.assertNotIn(private, summary)
        self.assertTrue(restore_backup(archive, self.root / 'restored')['valid'])
        for directory in ('data', 'restored'):
            app = self.application(directory)
            self.http(self.path, token=self.app.token, app=app, status=403)
            self.assertEqual(self.http(self.path, app=app), expected)
            self.assertEqual(self.http(self.path + '?revision=1', app=app)['target'], instruction(self.first))


if __name__ == '__main__':
    unittest.main(verbosity=2)
