"""Exercise the source-agent projection on disposable local conversations."""
from http.client import HTTPResponse
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.agent_domains import AgentDomains
from agent_framework.contracts import TaskContract, canonical, digest
from agent_framework.definitions import default_definition
from agent_framework.runtime import legacy_registry_snapshot
from agent_framework.store import Store
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application, Handler
from agent_framework.workspaces import DEFAULT_WORKSPACE


PACK = 'general-assistant@1.0.0'
GOAL = '核对这份草稿的主要结论'
PROMPT = '逐行检查 📌\n<标注原文> 与 "改写" 的区别。'


class TaskSourceAgentTests(unittest.TestCase):
    def application(self, **options):
        app = Application(self.folder, **options)
        self.addCleanup(app.close)
        return app

    def setUp(self):
        temp = TemporaryDirectory(prefix='source-agent-')
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.app = self.application()
        self.store = self.app.control_store
        self.domains = AgentDomains(self.store, self.app.tenant, DEFAULT_WORKSPACE)
        domain = self.domains.create({'name': '审稿', 'description': '领域说明不公开', 'work_method': '方法不公开'})
        self.config = {
            'name': '审稿助手', 'description': '配置说明不公开', 'runtime': 'mock', 'model': '',
            'options': {}, 'prompt': PROMPT, 'revision': 0, 'definition': default_definition(domain_ref=PACK),
            'processing_domain_id': domain['id'], 'processing_domain_revision': 1,
            'skills': [{'name': '技能', 'instructions': '技能指令不公开', 'enabled': False}],
            'mcp_servers': [{'name': 'private', 'transport': 'stdio', 'command': 'never-executed',
                             'url': '', 'args': ['sensitive'], 'env_vars': ['PRIVATE_TOKEN'],
                             'bearer_env': '', 'tools': [], 'enabled': False}]}
        self.profile = self.app.save_agent(self.config)
        self.agent = {'id': self.profile['id'], 'name': '审稿助手', 'revision': 1, 'runtime': 'mock',
                      'model': 'builtin', 'prompt': PROMPT, 'domain_pack_ref': PACK,
                      'processing_domain': {'id': domain['id'], 'name': '审稿', 'revision': 1}}
        self.task = self.start()

    def start(self, **extra):
        data = {'request_id': str(uuid4()), 'goal': GOAL, 'agent_id': self.profile['id'], 'agent_revision': 1}
        return self.app.start_task({**data, **extra}, start=False)['run']['run_id']

    def followup(self):
        self.assertEqual(self.app.runtime().run(self.task, self.app.tenant)['status'], 'SUCCEEDED')
        service = TaskConversations(self.app, self.store)
        with patch.object(self.app, 'schedule'):
            packet = service.append(self.task, {'content': '后续消息不公开', 'revision': 1, 'request_id': str(uuid4())})
        return packet['submission']['run_id']

    def http(self, identity, *, app=None, token=True, workspace=DEFAULT_WORKSPACE, suffix='',
             extra=(), status=200, method='GET', payload=b''):
        # Run the actual parser, guard and route with an in-memory socket.
        app = app or self.app
        server = SimpleNamespace(application=app, server_address=('127.0.0.1', 9001), request_timeout=5)
        lines = [f'{method} /api/runs/{identity}/source-agent{suffix} HTTP/1.0',
                 'Host: 127.0.0.1:9001', 'Content-Type: application/json', f'Content-Length: {len(payload)}']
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
            if status != 200:
                self.assertEqual(set(body), {'error'})
                self.assertNotIn(PROMPT, body['error'])
            return body

    def test_root_uses_only_its_frozen_profile_even_after_edits_and_archive(self):
        expected = {'task_id': self.task, 'run_id': self.task, 'number': 1, 'title': GOAL, 'agent': self.agent}
        self.assertEqual(self.http(self.task), expected)
        self.assertEqual(self.http(self.task, workspace=None), expected)
        self.domains.update(self.config['processing_domain_id'], {'revision': 1, 'name': '新领域'})
        self.app.save_agent(dict(self.config, revision=1, processing_domain_revision=2,
                                 name='新版名称', prompt='新版指令'), self.profile['id'])
        self.app.agents.archive(self.profile['id'], 2)
        self.assertEqual(self.http(self.task), expected)
        self.assertEqual(self.http(self.task, app=self.application()), expected)

    def test_exact_turn_of_renamed_archived_task_and_independent_derived_task(self):
        turn = self.followup()
        self.assertEqual(self.app.runtime().run(turn, self.app.tenant)['status'], 'SUCCEEDED')
        self.app.rename_task(self.task, {'name': '改名后的根任务', 'revision': 0})
        self.app.archive_task(self.task, {'archived': True, 'revision': 1})
        expected = {'task_id': self.task, 'run_id': turn, 'number': 2,
                    'title': '改名后的根任务', 'agent': self.agent}
        self.assertEqual(self.http(turn), expected)
        self.assertEqual(self.http(self.task), dict(expected, run_id=self.task, number=1))
        derived = self.start(goal='独立新任务', source_run_id=turn)
        self.assertEqual(self.http(derived), dict(expected, run_id=derived, task_id=derived, title='独立新任务', number=1))
        # The requested execution may lack its own profile. Never substitute
        # the still-readable root's profile, even when the Agent ref matches.
        with self.store.transaction() as db:
            db.execute("UPDATE runs SET state=json_remove(state,'$.snapshot.agent_profile') WHERE id=?", (turn,))
        self.assertEqual(self.http(turn), dict(expected, agent=None))
        self.assertEqual(self.http(self.task)['agent'], self.agent)

    def test_old_and_system_snapshots_keep_their_own_metadata_only(self):
        task = TaskContract(principal=self.app.principal)
        old = self.store.create(task, legacy_registry_snapshot(), 'normal')['run_id']
        self.assertEqual(self.http(old), dict(run_id=old, task_id=old, number=None, title=task.goal, agent=None))
        self.http(old, app=self.application(principal='stranger'), status=404)
        current = self.app.create({'goal': '系统任务', 'runtime': 'mock', 'start': False,
                                   'domain_pack_ref': PACK})['run']['run_id']
        self.assertEqual(self.http(current), dict(run_id=current, task_id=current, number=None, title='系统任务', agent=None))
        legacy = {key: self.profile[key] for key in ('id', 'name', 'revision', 'prompt', 'runtime', 'model')}
        contract = TaskContract(principal=self.app.principal, agent_ref=legacy['id'] + '@1')
        old = self.store.create(contract, legacy_registry_snapshot(agent_profile=legacy), 'normal')['run_id']
        self.assertEqual(self.http(old)['agent'], dict(self.agent, processing_domain=None, domain_pack_ref=''))
        for field, bad in [('model', None), ('prompt', {'secret': '隐藏'}), ('runtime', []),
                           ('name', ['隐藏']), ('revision', True), ('revision', 2), ('id', '../other'),
                           ('processing_domain', {'id': 'scope', 'name': {}, 'revision': 1})]:
            with self.subTest(field=field):
                snapshot = legacy_registry_snapshot(agent_profile=legacy)
                snapshot['agent_profile'] = {**legacy, field: bad}
                snapshot.pop('hash')
                snapshot['hash'] = digest(snapshot)
                identity = self.store.create(contract, snapshot, 'normal')['run_id']
                self.assertIsNone(self.http(identity)['agent'])

    def test_guard_no_query_ambiguous_headers_or_writes(self):
        for token in (False, 'expired'):
            self.http(self.task, suffix='/', token=token, status=403)
        self.http(self.task, extra=('X-Agent-Token: stale',), status=403)
        self.http(self.task, extra=('Origin: https://example.invalid',), status=403)
        self.http(self.task, method='POST', payload=b'{}', status=405)
        self.http(self.task, payload=b'{}', status=400)
        for extra in (('Host: localhost:9001',), ('X-Agent-Workspace: workspace-default',),
                      ('Transfer-Encoding: chunked',), ('Content-Length: 0',),
                      ('Origin: http://localhost:9001', 'Origin: https://example.invalid')):
            self.http(self.task, extra=extra, status=400)
        for suffix in ('?workspace_id=workspace-default', '?principal=other', '?turn=1', '?a=', '?a', '/?unknown'):
            self.http(self.task, suffix=suffix, status=400)
        self.http('invalid%2Fid', status=400)
        self.http(self.task, workspace='invalid+scope', status=400)
        self.assertEqual(self.http(self.task)['agent'], self.agent)

    def test_scope_checks_both_runs_and_deleted_workspace(self):
        turn = self.followup()
        peer = self.application(principal='other')
        foreign = self.application(tenant='other-tenant')
        space = self.app.workspaces.save({'name': '其他项目', 'business': '评测', 'scenario': '评测',
                                         'description': '', 'revision': 0})['id']
        hidden = self.http('run-missing', status=404)
        for identity in (turn, self.task):
            for options in ({'app': peer}, {'app': foreign}, {'workspace': space}):
                self.assertEqual(self.http(identity, **options, status=404), hidden)
        self.assertEqual(self.app.runtime().run(turn, self.app.tenant)['status'], 'SUCCEEDED')
        self.app.workspaces.lifecycle(DEFAULT_WORKSPACE, 1, True)
        for identity in (turn, self.task):
            self.assertEqual(self.http(identity, status=404), hidden)
        self.app.workspaces.lifecycle(DEFAULT_WORKSPACE, 2, False)
        self.assertEqual(self.http(turn)['agent'], self.agent)

    def test_wrong_root_turn_or_ownership_cannot_fall_back_to_the_requested_run(self):
        turn = self.followup()
        for identity in (turn, self.task):
            state = self.store.load(self.app.tenant, identity)
            for path, value in [('tenant_id', 'other'), ('task.tenant_id', 'other'), ('task.principal', 'other'),
                                ('task.project_id', 'other'), ('run_id', 'wrong-id'), ('task.environment', 'other'),
                                ('task.conversation_context.turn', 4), ('task.conversation_context.task_id', 'wrong')]:
                with self.subTest(identity=identity, path=path):
                    with self.store.transaction() as db:
                        db.execute('UPDATE runs SET state=json_set(state,?,?) WHERE id=?', ('$.' + path, value, identity))
                    self.http(turn, status=404)
                    with self.store.transaction() as db:
                        db.execute('UPDATE runs SET state=? WHERE id=?', (canonical(state), identity))
        with self.store.transaction() as db:
            db.execute("UPDATE runs SET state=json_set(state,'$.task.source_run_id','unrelated') WHERE id=?", (turn,))
        self.http(turn, status=404)
        with self.store.transaction() as db:
            db.execute("UPDATE runs SET state=json_set(state,'$.task.source_run_id',?) WHERE id=?", (self.task, turn))
            db.execute("UPDATE task_conversations SET workspace='other' WHERE id=?", (self.task,))
        self.http(turn, status=404)
        with self.store.transaction() as db:
            db.execute('UPDATE task_conversations SET workspace=? WHERE id=?', (DEFAULT_WORKSPACE, self.task))
        self.assertEqual(self.http(turn)['number'], 2)
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversation_turns SET state='QUEUED' WHERE run_id=?", (turn,))
        self.http(turn, status=404)
        with self.store.transaction() as db:
            db.execute('DELETE FROM task_conversation_turns WHERE run_id=?', (turn,))
        self.http(turn, status=404)

    def test_one_read_only_snapshot_no_detail_or_current_catalog(self):
        self.app.rename_task(self.task, {'name': '读取时的名称', 'revision': 0})
        readonly = Store(self.store.path, read_only=True)
        reads, writes = set(), []
        connect = readonly.connect

        def monitored():
            db = connect()

            def authorize(action, table, column, database, trigger):
                if action == sqlite3.SQLITE_READ:
                    reads.add(table)
                return sqlite3.SQLITE_OK

            def trace(statement):
                if 'FROM runs r' in statement and not writes:
                    with self.store.transaction() as peer:
                        peer.execute("UPDATE task_names SET name='另一个窗口的新名称' WHERE run_id=?", (self.task,))
                    writes.append(True)

            db.set_authorizer(authorize)
            db.set_trace_callback(trace)
            return db

        with patch.object(self.app, 'control_store', readonly), patch.object(readonly, 'connect', side_effect=monitored) as opened, \
                patch.object(self.app, 'scoped', side_effect=AssertionError('registry initialized')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('loaded full details')):
            result = self.http(self.task)
        self.assertEqual(opened.call_count, 1)
        self.assertEqual(reads, {'workspaces', 'task_names', 'task_conversations', 'task_conversation_turns', 'runs'})
        self.assertEqual(writes, [True])
        self.assertEqual(result['title'], '读取时的名称')
        self.assertEqual(self.http(self.task)['title'], '另一个窗口的新名称')


if __name__ == '__main__':
    unittest.main(verbosity=2)
