"""Read asset history through disposable SQLite stores and the local API handler."""
from dataclasses import replace
from http.client import HTTPMessage
from io import BytesIO
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.contracts import PolicyDenied, TaskContract
from agent_framework.experience import ExperienceService
from agent_framework.knowledge import KnowledgeUnavailable, Library, SPACE, insert_asset
from agent_framework.ontology import mock_ontology, source_context
from agent_framework.web import Application, Handler


class AssetHistoryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='agent-asset-history-')
        self.addCleanup(folder.cleanup)
        self.app = Application(folder.name, principal='owner')
        self.addCleanup(self.app.close)
        self.lib, self.access = self.app.library(), self.app.library_access()
        self.reader = replace(self.access, principal='reader')
        self.first = self.create('签收须知 📦')

    def create(self, text, *, access=None, identity='guide', visibility='PROJECT', supersedes=None):
        return self.lib.create(access or self.access, {
            'id': identity, 'title': text, 'content': {'text': text, 'limitations': ['仅适用甲仓']},
            'visibility': visibility, 'supersedes': supersedes,
        })

    def request(self, ref, *, token=None, suffix='', action='history', path=None):
        # Use the actual guard, workspace routing and response status mapping
        # without starting a socket or the background services.
        handler = Handler.__new__(Handler)
        handler.server = SimpleNamespace(application=self.app, server_address=('127.0.0.1', 8090),
                                         request_timeout=5)
        handler.path = path or '/api/knowledge/assets/' + quote(ref) + '/' + action + suffix
        handler.headers = HTTPMessage()
        handler.headers['Host'] = '127.0.0.1:8090'
        handler.headers['X-Agent-Workspace'] = self.app.workspace['id']
        if token is not None:
            handler.headers['X-Agent-Token'] = token
        if action != 'history':
            handler.headers['Content-Type'] = 'application/json'
            handler.headers['Content-Length'] = '2'
            handler.connection = Mock()
            handler.rfile = BytesIO(b'{}')
        handler.reply = Mock()
        handler.dispatch(mutation=action != 'history')
        handler.reply.assert_called_once()
        return handler.reply.call_args.args

    def test_versions_keep_full_content_and_withdrawal_audit(self):
        ref = self.first['ref']
        for target in ('REVIEW', 'PUBLISHED', 'WITHDRAWN'):
            withdrawn = self.lib.transition(self.access, ref, target)
        draft = self.create('第二版\n补充回单', supersedes=ref)
        with patch.object(Library, 'list', side_effect=AssertionError('loaded whole catalog')):
            status, data = self.request(ref, token=self.app.token)
        self.assertEqual(status, 200)
        self.assertEqual(set(data), {'versions', 'events'})
        self.assertEqual(data['versions'], [draft, withdrawn])
        self.assertEqual([(e['version'], e['event']) for e in data['events']],
                         [(1, 'created'), (1, 'REVIEW'), (1, 'PUBLISHED'), (1, 'WITHDRAWN'), (2, 'created')])
        for event in data['events']:
            self.assertEqual(set(event), {'version', 'time', 'actor', 'event', 'data'})
            self.assertEqual(event['actor'], self.access.principal)
            self.assertIsInstance(json.loads(event['data']), dict)
        self.assertEqual(self.lib.history(self.access, draft['ref']), data)

    def test_review_role_does_not_bypass_private_revision_or_event_scope(self):
        private = self.create('PRIVATE-TEXT', visibility='PRIVATE', supersedes=self.first['ref'])
        self.lib.transition(self.access, private['ref'], 'REVIEW')
        latest = self.create('公开修订', supersedes=private['ref'])
        self.assertIn('reviewer', self.reader.roles)
        own = self.lib.history(self.access, latest['ref'])
        self.assertEqual([v['version'] for v in own['versions']], [3, 2, 1])
        public = self.lib.history(self.reader, latest['ref'])
        self.assertEqual(public['versions'], [latest, self.first])
        self.assertEqual([e['version'] for e in public['events']], [1, 3])
        self.assertNotIn('PRIVATE-TEXT', json.dumps(public))
        with self.assertRaises(KeyError):
            self.lib.history(self.reader, private['ref'])

    def test_private_lifecycle_remains_with_the_owner_for_all_non_experience_kinds(self):
        for status in ('REVIEW', 'PUBLISHED'):
            self.lib.transition(self.access, self.first['ref'], status)
        # Give the private ontology a shared, eligible source so source
        # checks cannot mask a missing owner check during publication.
        context = source_context(self.lib, self.access, [self.first['ref']])
        content = mock_ontology(context)
        body = {'title': content['name'], 'content': content, 'space_ref': SPACE,
                'effective_at': 0, 'effective_until': 4102444800,
                'provenance': {'sources': [{'ref': self.first['ref'], 'content_hash': self.first['content_hash']}]}}
        with self.lib.store.transaction() as db:
            insert_asset(db, self.access, 'rules', 1, 'ONTOLOGY', body, visibility='PRIVATE')
        assets = [self.lib.get(self.access, 'rules@1')]
        for kind in ('KNOWLEDGE', 'CAPABILITY', 'MEMORY', 'PREFERENCE'):
            assets.append(self.lib.create(self.access, {
                'kind': kind, 'title': '个人资料', 'visibility': 'PRIVATE',
                'content': {'language': 'zh'} if kind == 'PREFERENCE' else {'text': '个人说明'},
            }))
        for asset in assets:
            ref = asset['ref']
            with self.subTest(kind=asset['kind']):
                for review in (False, True):
                    with self.assertRaises(KeyError):
                        self.lib.get(self.reader, ref, review=review)
                with self.assertRaises(KeyError):
                    self.lib.history(self.reader, ref)
                for target in ('REVIEW', 'PUBLISHED', 'WITHDRAWN'):
                    before = self.lib.history(self.access, ref)
                    with self.assertRaises(KeyError):
                        self.lib.transition(self.reader, ref, target)
                    self.assertEqual(self.lib.history(self.access, ref), before)
                    authorized = self.lib.transition(self.access, ref, target)
                    self.assertEqual(authorized['status'], target)

    def test_other_owner_private_http_requests_hide_content_and_cannot_write(self):
        ref = self.create('PRIVATE-BODY', access=self.reader, identity='private', visibility='PRIVATE')['ref']
        for action, target in [('history', None), ('review', 'REVIEW'),
                               ('publish', 'PUBLISHED'), ('withdraw', 'WITHDRAWN')]:
            with self.subTest(action=action):
                before = self.lib.history(self.reader, ref)
                status, body = self.request(ref, token=self.app.token, action=action)
                self.assertEqual(status, 404)
                self.assertEqual(set(body), {'error'})
                self.assertNotIn('PRIVATE-BODY', body['error'])
                self.assertEqual(self.lib.history(self.reader, ref), before)
                if target:
                    self.lib.transition(self.reader, ref, target)
                    accepted, record = self.request(self.first['ref'], token=self.app.token, action=action)
                    self.assertEqual(accepted, 200)
                    self.assertEqual(record['status'], target)

    def test_shared_assets_still_allow_curator_collaboration(self):
        ref = self.first['ref']
        with self.assertRaises(PolicyDenied):
            self.lib.transition(replace(self.reader, roles=('reviewer',)), ref, 'REVIEW')
        curator = replace(self.reader, roles=('curator',))
        for target in ('REVIEW', 'PUBLISHED', 'WITHDRAWN'):
            self.assertEqual(self.lib.transition(curator, ref, target)['status'], target)
        events = self.lib.history(self.access, ref)['events']
        self.assertEqual([e['actor'] for e in events], ['owner', 'reader', 'reader', 'reader'])

    def test_experience_review_remains_explicit_and_project_scoped(self):
        runtime = self.app.runtime()
        task = TaskContract(tenant_id=self.access.tenant, project_id=self.access.project,
                            principal=self.access.principal, domain_pack_ref='general-assistant@1.0.0',
                            goal='整理临时演示资料')
        run = runtime.run(runtime.submit(task)['run_id'], self.access.tenant)
        self.assertEqual(run['status'], 'SUCCEEDED')
        service = ExperienceService(runtime.store)
        candidate, = service.list(self.access)
        ref = candidate['ref']
        self.assertEqual(candidate['visibility'], 'PRIVATE')
        reviewer = replace(self.reader, roles=('reviewer',))
        for denied in (replace(reviewer, roles=('curator',)), replace(reviewer, project='other'),
                       replace(reviewer, tenant='other')):
            with self.assertRaises(KeyError):
                self.lib.get(denied, ref, review=True)
        self.assertEqual(service.list(reviewer), [])
        with self.assertRaises(KeyError):
            self.lib.history(reviewer, ref)
        evaluation = service.evaluate(reviewer, ref)
        self.assertTrue(evaluation['passed'])
        self.assertEqual(evaluation['live_model_calls'], 0)
        self.assertEqual(service.evaluations(reviewer, ref), [evaluation])
        self.assertEqual(service.publish(reviewer, ref, evaluation['id'])['status'], 'PUBLISHED')
        with self.assertRaises(KeyError):
            self.lib.get(reviewer, ref)
        self.assertEqual(self.lib.transition(reviewer, ref, 'WITHDRAWN')['status'], 'WITHDRAWN')

    def test_tenant_project_and_deleted_workspace_fences(self):
        other = replace(self.access, tenant='another')
        foreign = self.create('仅另一租户可见', access=other)
        self.assertEqual(self.first['ref'], foreign['ref'])
        for access, expected in ((self.access, self.first), (other, foreign)):
            packet = self.lib.history(access, expected['ref'])
            self.assertEqual(packet['versions'], [expected])
            self.assertEqual(len(packet['events']), 1)
        with self.assertRaises(KeyError):
            self.lib.history(replace(self.access, project='outside'), self.first['ref'])
        self.app.workspaces.save({'name': '备用', 'business': '验证', 'scenario': '隔离',
                                  'description': '', 'revision': 0})
        space = self.app.workspace
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        with self.assertRaises(KeyError):
            self.lib.history(self.access, self.first['ref'])

    def test_corrupt_selected_version_or_visible_sibling_fails_closed(self):
        latest = self.create('需要核对')
        with self.lib.store.transaction() as db:
            db.execute("UPDATE asset_versions SET data=? WHERE id='guide' AND version=2",
                       ('{"title":"UNVERIFIED"}',))
        for ref in (latest['ref'], self.first['ref']):
            with self.subTest(ref=ref):
                with self.assertRaises(KnowledgeUnavailable):
                    self.lib.history(self.access, ref)
                status, data = self.request(ref)
                self.assertEqual(status, 403)
                self.assertEqual(set(data), {'error'})
                self.assertNotIn('UNVERIFIED', data['error'])

    def test_unrelated_and_invisible_bodies_are_not_decoded(self):
        self.create('另一个条目', identity='other')
        self.create('私有记录', visibility='PRIVATE')
        with self.lib.store.transaction() as db:
            db.execute("UPDATE asset_versions SET data='invalid' WHERE id='other' OR visibility='PRIVATE'")
        packet = self.lib.history(self.reader, self.first['ref'])
        self.assertEqual(packet['versions'], [self.first])
        self.assertEqual(len(packet['events']), 1)
        with self.assertRaises(KnowledgeUnavailable):
            self.lib.history(self.access, self.first['ref'])

    def test_interleaved_commit_cannot_split_versions_from_audit(self):
        ref = self.first['ref']
        before = self.lib.history(self.access, ref)
        read, writer = self.lib.get, Library(self.lib.store)

        def interleave(access, identity, **options):
            record = read(access, identity, **options)
            writer.transition(access, ref, 'REVIEW')
            writer.create(access, {'id': 'guide', 'title': '新版本', 'content': {'text': '新版本'}})
            return record

        with patch.object(self.lib, 'get', side_effect=interleave):
            self.assertEqual(self.lib.history(self.access, ref), before)
        current = self.lib.history(self.access, ref)
        self.assertEqual([(v['version'], v['status']) for v in current['versions']], [(2, 'DRAFT'), (1, 'REVIEW')])
        self.assertEqual([e['event'] for e in current['events']], ['created', 'REVIEW', 'created'])

    def test_stale_session_is_rejected_before_reading_library_and_receipts(self):
        for path in ('/api/knowledge-hub?memory_page=1', '/api/asset-saves/receipt',
                     '/api/experiences/example%401/evaluations'):
            with self.subTest(path=path):
                status, data = self.request(None, token='previous-session', path=path)
                self.assertEqual(status, 403)
                self.assertIn('页面会话已失效', data['error'])

    def test_session_guard_and_legacy_read_compatibility(self):
        ref = self.create('私人材料', visibility='PRIVATE')['ref']
        expected = self.lib.history(self.access, ref)
        self.assertEqual(self.request(ref), (200, expected))
        self.assertEqual(self.request(ref, token=self.app.token), (200, expected))
        for suffix in ('', '/?view=history'):
            status, data = self.request(ref, token='previous-session', suffix=suffix)
            self.assertEqual(status, 403)
            self.assertIn('页面会话已失效', data['error'])
            self.assertNotIn('versions', data)
        self.assertEqual(self.request('guide@999')[0], 404)
        self.assertEqual(self.request('guide')[0], 400)


if __name__ == '__main__':
    unittest.main()
