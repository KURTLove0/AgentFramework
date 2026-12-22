"""Session and workspace boundaries when navigating between assets and replies."""
from dataclasses import replace
from http.client import HTTPMessage
from io import BytesIO
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework.web import Application, Handler


class AssetUsageHTTPTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='agent-asset-usage-http-')
        self.addCleanup(directory.cleanup)
        self.app = Application(directory.name, principal='owner')
        self.addCleanup(self.app.close)
        self.lib, self.access = self.app.library(), self.app.library_access()
        self.workspace = self.app.workspace['id']
        self.source = dict(id='guide', title='入库要求', content={'text': '仅供核对的正文'}, visibility='PROJECT')
        self.ref = self.lib.create(self.access, self.source)['ref']
        for target in ('REVIEW', 'PUBLISHED'):
            self.lib.transition(self.access, self.ref, target)

    def request(self, suffix='', *, ref=None, token=True, workspace=True, post=False, path=None, app=None):
        app = app or self.app
        handler = Handler.__new__(Handler)
        handler.server = SimpleNamespace(application=app, server_address=('127.0.0.1', 8090),
                                         request_timeout=5)
        handler.path = (path or '/api/knowledge/assets/' + quote(ref or self.ref, safe='') + '/usage') + suffix
        handler.headers = HTTPMessage()
        handler.headers['Host'] = '127.0.0.1:8090'
        if workspace:
            handler.headers['X-Agent-Workspace'] = self.workspace if workspace is True else workspace
        if token:
            handler.headers['X-Agent-Token'] = app.token if token is True else token
        if post:
            handler.headers['Content-Type'] = 'application/json'
            handler.headers['Content-Length'] = '2'
            handler.connection = Mock()
            handler.rfile = BytesIO(b'{}')
        handler.reply = Mock()
        handler.dispatch(mutation=post)
        handler.reply.assert_called_once()
        return handler.reply.call_args.args

    def test_usage_requires_a_current_session_even_for_shared_assets(self):
        for token in (None, 'previous-session'):
            for suffix in ('', '/?kind=context'):
                with self.subTest(token=token, suffix=suffix):
                    status, data = self.request(suffix, token=token)
                    self.assertEqual(status, 403)
                    self.assertIn('页面会话已失效', data['error'])

    def test_exact_version_empty_page_and_no_content(self):
        self.lib.create(self.access, dict(self.source, title='新版本', supersedes=self.ref))
        status, data = self.request('?page=99&limit=8&q=&kind=context')
        self.assertEqual(status, 200)
        self.assertEqual(data['asset'], dict(id='guide', ref=self.ref, version=1, title='入库要求',
                                             status='PUBLISHED', kind='KNOWLEDGE', visibility='PROJECT'))
        self.assertEqual(data['items'], [])
        self.assertEqual((data['page'], data['pages'], data['limit'], data['total']), (1, 1, 8, 0))
        self.assertNotIn('仅供核对的正文', str(data))
        self.assertEqual(self.request('?workspace_id=' + self.workspace, workspace=None)[0], 200)

    def test_unavailable_scope_and_private_version_do_not_reveal_existence(self):
        other = self.app.workspaces.save(dict(name='外仓', business='收货', scenario='到货', description='', revision=0))
        private = self.lib.create(replace(self.access, principal='other'),
                                  dict(self.source, id='private', title='私人记录', visibility='PRIVATE'))
        missing = self.request(ref='guide@99')
        self.assertEqual(missing[0], 404)
        self.assertEqual(self.request(ref=private['ref']), missing)
        self.assertEqual(self.request(workspace=other['id']), missing)
        self.app.workspaces.lifecycle(other['id'], other['revision'], True)
        status, body = self.request(workspace=other['id'])
        self.assertEqual(status, 404)
        self.assertIn('工作空间', body['error'])

    def test_ambiguous_parameters_and_writes_are_rejected(self):
        before = self.lib.history(self.access, self.ref)
        for suffix in ('?workspace_id=other', '?workspace_id=', '?workspace_id=' + self.workspace + '&workspace_id=',
                       '?page=1&page=2', '?kind=', '?limit=51', '?principal=other', '?q=&q='):
            with self.subTest(suffix=suffix):
                self.assertEqual(self.request(suffix)[0], 400)
        self.assertEqual(self.request(post=True)[0], 400)
        self.assertEqual(self.lib.history(self.access, self.ref), before)

    def test_invalid_version_is_never_reported_as_an_empty_page(self):
        with self.lib.store.transaction() as db:
            db.execute("UPDATE asset_versions SET hash='corrupt' WHERE id='guide'")
        status, data = self.request()
        self.assertEqual(status, 403)
        self.assertIn('完整性', data['error'])
        self.assertNotIn('items', data)

    def answer_path(self):
        run = self.app.create({'runtime': 'mock', 'start': False, 'domain_pack_ref': 'knowledge-answer@1.0.0',
                               'goal': '入库要求'})['run']['run_id']
        state = self.app.runtime().run(run, self.app.tenant)
        self.assertEqual(state['status'], 'SUCCEEDED')
        return '/api/runs/' + run + '/citation-source?index=1&checkpoint_version=' + str(state['version'])

    def test_source_opens_the_historical_version_from_a_usage_record(self):
        path = self.answer_path()
        self.lib.transition(self.access, self.ref, 'WITHDRAWN')
        self.lib.create(self.access, dict(self.source, supersedes=self.ref, content={'text': '新版草稿'}))
        status, usage = self.request('?kind=citation')
        self.assertEqual(status, 200)
        self.assertEqual(usage['total'], 1)
        status, packet = self.request(path=path)
        self.assertEqual(status, 200)
        self.assertEqual(packet['run_id'], usage['items'][0]['run_id'])
        self.assertEqual((packet['asset_ref'], packet['text'], packet['availability']),
                         (self.ref, self.source['content']['text'], 'withdrawn'))
        self.assertNotIn('新版草稿', str(packet))
        self.assertEqual(self.request(path=path, workspace=None, suffix='&workspace_id=' + self.workspace),
                         (status, packet))

    def test_source_rejects_old_sessions_and_unavailable_run_scopes(self):
        path = self.answer_path()
        for route in (path, path.replace('?', '/?'), '/api/knowledge/assets/guide%401/usage'):
            for token in (None, 'previous-session'):
                with self.subTest(route=route, token=token):
                    self.assertEqual(self.request(path=route, token=token)[0], 403)
        other = self.app.workspaces.save(dict(name='外仓', business='收货', scenario='到货', description='', revision=0))
        stranger = Application(self.app.data_dir, principal='stranger')
        self.addCleanup(stranger.close)
        missing = self.request(path=path.replace(path.split('/')[3], 'run-missing'))
        self.assertEqual(missing[0], 404)
        self.assertEqual(self.request(path=path, app=stranger), missing)
        self.assertEqual(self.request(path=path, workspace=other['id']), missing)
        self.assertNotIn(self.source['content']['text'], str(missing))

    def test_source_rejects_mismatched_checkpoint_and_damaged_source(self):
        path = self.answer_path()
        for suffix in ('&workspace_id=another', '&index=2', '&checkpoint_version=', '&asset_ref=guide%402'):
            with self.subTest(suffix=suffix):
                self.assertEqual(self.request(path=path, suffix=suffix)[0], 400)
        self.assertEqual(self.request(path=path, post=True)[0], 405)
        self.assertEqual(self.request(path=path.rsplit('=', 1)[0] + '=99999')[0], 409)
        self.assertEqual(self.request(path=path.replace('index=1', 'index=2'))[0], 404)
        with self.lib.store.transaction() as db:
            db.execute("UPDATE asset_versions SET hash='stale' WHERE id='guide'")
        status, error = self.request(path=path)
        self.assertEqual(status, 409)
        self.assertEqual(set(error), {'error'})
        self.assertNotIn(self.source['content']['text'], str(error))


if __name__ == '__main__':
    unittest.main()
