"""Verify reply-list routes, real dispatch and session isolation without opening sockets."""
from http.client import HTTPMessage
from io import BytesIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import reply_library, reply_marks
from agent_framework.web import Application, Handler


class ReplyListRequestTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory(prefix='agent-lists-http-')
        self.addCleanup(directory.cleanup)
        self.app = Application(directory.name, principal='reviewer')
        self.addCleanup(self.app.close)
        self.workspace = self.app.workspace['id']
        self.key = 'rl-' + str(uuid4())

    def request(self, suffix='', payload=None, *, token=True, workspace=None):
        h = Handler.__new__(Handler)
        h.server = SimpleNamespace(application=self.app, server_address=('127.0.0.1', 9001), request_timeout=5)
        h.headers = HTTPMessage()
        h.path = '/api/reply-lists' + suffix
        h.headers['Host'] = '127.0.0.1:9001'
        h.headers['X-Agent-Workspace'] = workspace or self.workspace
        if token:
            h.headers['X-Agent-Token'] = self.app.token if token is True else token
        if payload is not None:
            encoded = json.dumps(payload).encode()
            h.headers['Content-Type'] = 'application/json'
            h.headers['Content-Length'] = str(len(encoded))
            h.connection = Mock()
            h.rfile = BytesIO(encoded)
        h.reply = Mock()
        h.dispatch(mutation=payload is not None)
        h.reply.assert_called_once()
        return h.reply.call_args.args

    def test_session_required_for_catalog_detail_and_write(self):
        for token in (None, 'another-user'):
            for suffix in ('', '/', '/' + self.key, '/' + self.key + '/'):
                with self.subTest(suffix=suffix, token=token):
                    self.assertEqual(self.request(suffix, token=token)[0], 403)
                    self.assertEqual(self.request(suffix, {}, token=token)[0], 403)
        self.assertEqual(self.request(), (200, {'items': []}))

    def test_scope_parameters_and_unsupported_paths(self):
        for suffix in ('?title=private', '?workspace_id=', '?workspace_id=elsewhere',
                       '?workspace_id=' + self.workspace + '&workspace_id=', '/bad-id'):
            self.assertEqual(self.request(suffix)[0], 400)
        self.assertEqual(self.request('/' + self.key, {})[0], 405)
        status, error = self.request('/' + self.key)
        self.assertEqual((status, error['code']), (404, 'reply_list_missing'))
        self.assertEqual(self.request('?workspace_id=' + self.workspace), (200, {'items': []}))

    def test_replay_unmark_and_delete_across_workspace_boundary(self):
        other = self.app.workspaces.save(dict(name='另一仓库', business='仓储', scenario='核对', description='', revision=0))
        run = self.app.create({'runtime': 'mock', 'start': False})['run']['run_id']
        self.assertEqual(self.app.runtime().run(run, self.app.tenant)['status'], 'SUCCEEDED')
        mark = dict(run_id=run, number=1, revision=0, marked=True)
        reply_marks.update(self.app, run, mark)
        row = reply_library.page(self.app, {})['items'][0]
        entry = {k: row[k] for k in ('task_id', 'number', 'run_id', 'revision', 'checkpoint_version')}
        body = dict(id=self.key, title='工作简报', revision=0, items=[entry])
        route = '/' + self.key
        status, receipt = self.request(payload=body)
        self.assertEqual(status, 200)
        self.assertEqual(self.request(payload=body), (status, receipt))
        self.assertEqual(self.request(route), (200, {'item': {**receipt['item'], 'items': [row]}}))
        self.assertEqual(self.request(route, workspace=other['id'])[0], 404)
        self.assertEqual(self.request(workspace=other['id']), (200, {'items': []}))
        self.assertEqual(self.request(payload=dict(body, title='异地重试'), workspace=other['id'])[0], 409)
        reply_marks.update(self.app, run, dict(mark, revision=1, marked=False))
        self.assertEqual(self.request(route)[1]['item']['items'], [None])
        status, conflict = self.request(payload=dict(body, revision=1))
        self.assertEqual((status, conflict['item_position']), (409, 1))
        self.assertNotIn(run, str(conflict))
        deletion = dict(id=self.key, revision=1, delete=True)
        self.assertEqual(self.request(payload=deletion), (200, {'item': dict(id=self.key, revision=2, deleted=True)}))
        self.assertEqual(self.request(payload=body)[0], 409)
        self.assertEqual(self.request(route)[0], 404)


if __name__ == '__main__':
    unittest.main()
