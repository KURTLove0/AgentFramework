"""Exercise asset provenance with a disposable local store and simulated runs."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import asset_usage, citation_source, reply_references, task_archive, task_names
from agent_framework.backups import create_backup, restore_backup, verify_backup
from agent_framework.contracts import canonical, digest
from agent_framework.definitions import default_definition
from agent_framework.knowledge import KnowledgeUnavailable
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application
from scripts.verify_reply_quote import publish_knowledge


class AssetUsageTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='agent-asset-usage-')
        self.addCleanup(directory.cleanup)
        self.folder = directory.name
        self.app = self.application()
        self.tenant, self.store = self.app.tenant, self.app.control_store
        self.library, self.access = self.app.library(), self.app.library_access()
        self.agent = self.app.save_agent({
            'name': '核对助理', 'description': '临时', 'runtime': 'mock',
            'model': 'builtin', 'options': {}, 'prompt': '不应出现在使用记录中', 'skills': [],
            'mcp_servers': [], 'revision': 0,
            'definition': default_definition(domain_ref='general-assistant@1.0.0'),
        })
        self.asset = publish_knowledge(self.app)
        self.ref = self.asset['ref']

    def application(self, **options):
        app = Application(self.folder, **options)
        self.addCleanup(app.close)
        return app

    def usage(self, **query):
        return asset_usage.usage(self.app, self.ref, {k: [str(v)] for k, v in query.items()})

    def finish(self, run):
        self.assertEqual(self.app.runtime().run(run, self.tenant)['status'], 'SUCCEEDED')
        return run

    def answer(self):
        return self.finish(self.app.create({'runtime': 'mock', 'start': False,
                                           'domain_pack_ref': 'knowledge-answer@1.0.0',
                                           'goal': 'orchidshipment'})['run']['run_id'])

    def create(self, goal='orchidshipment', request='first', **extra):
        task = {'goal': goal, 'request_id': request, 'agent_id': self.agent['id'],
                'agent_revision': self.agent['revision'], **extra}
        return self.finish(self.app.start_task(task, start=False)['run']['run_id'])

    def follow(self, root, content='anotherquery', number=2):
        with patch.object(self.app, 'schedule'):
            receipt = TaskConversations(self.app, self.store).append(root, {
                'request_id': f'follow-{number}', 'revision': number-1, 'content': content})
        return self.finish(receipt['submission']['run_id'])

    def save_state(self, state):
        with self.store.transaction() as db:
            db.execute('UPDATE runs SET state=? WHERE tenant_id=? AND id=?',
                       (canonical(state), self.tenant, state['run_id']))

    def replace_manifest(self, manifest):
        manifest.pop('hash')
        manifest['hash'] = digest(manifest)
        key = self.tenant, manifest['run_id'], manifest['id']
        with self.store.transaction() as db:
            db.execute('UPDATE context_manifests SET data=? WHERE tenant=? AND run_id=? AND id=?',
                       (canonical(manifest), *key))
            db.execute("""UPDATE events SET data=json_set(data,'$.hash',?) WHERE tenant_id=? AND run_id=?
                          AND kind='context.compiled' AND json_extract(data,'$.manifest_id')=?""",
                       (manifest['hash'], *key))

    def test_answer_and_private_context_keep_exact_historical_version(self):
        preference = self.library.create(self.access, {'kind': 'PREFERENCE', 'title': '格式',
                                                        'content': {'language': 'zh'}})
        self.library.transition(self.access, preference['ref'], 'REVIEW')
        self.library.transition(self.access, preference['ref'], 'PUBLISHED')
        answer = self.answer()
        self.library.transition(self.access, self.ref, 'WITHDRAWN')
        revision = self.library.create(self.access, {'id': self.asset['id'], 'title': self.asset['title'],
                                                      'content': self.asset['content']})
        self.library.transition(self.access, revision['ref'], 'REVIEW')
        self.library.transition(self.access, revision['ref'], 'PUBLISHED')
        new = self.create()
        result = self.usage()
        self.assertEqual(result['asset']['status'], 'WITHDRAWN')
        self.assertEqual(result['counts'], dict(all=1, citation=1, context=1, tool=1, history=0))
        item, = result['items']
        self.assertEqual(item['run_id'], answer)
        self.assertEqual(item['kinds'], ['citation', 'context', 'tool'])
        self.assertEqual(item['phases'], ['plan', 'decide', 'compose'])
        self.assertEqual(item['citation_count'], 1)
        self.assertEqual(result['unverified_count'], 0)
        revised, = asset_usage.usage(self.app, revision['ref'], {})['items']
        self.assertEqual(revised['run_id'], new)
        self.assertEqual(revised['kinds'], ['context'])
        personal = asset_usage.usage(self.app, preference['ref'], {})
        self.assertEqual(personal['asset']['visibility'], 'PRIVATE')
        self.assertEqual(personal['counts']['context'], 2)
        for forbidden in (self.asset['content']['text'], '不应出现在使用记录中', 'source_uri',
                          self.asset['content_hash'], preference['ref'], revision['ref']):
            self.assertNotIn(forbidden, canonical(result))
        with self.assertRaises(KeyError):
            asset_usage.usage(self.application(principal='other'), preference['ref'], {})

    def test_follow_up_search_archive_overlap_and_clamped_paging(self):
        root = self.create('orchidshipment ' + 'x'*600 + ' InitialGoal')
        publish_knowledge(self.app, 'anotherquery ' + 'x'*11970)
        second = self.follow(root)
        task_names.update(self.app, root, {'name': '新任务名称', 'revision': 0})
        with self.store.transaction() as db:
            task_archive.write(self.app, self.store, root, db, True, {'revision': 0}, 'manual')
        overall = self.usage(visibility='archived', limit=1)
        self.assertEqual((overall['total'], overall['task_count'], overall['pages']), (2, 1, 2))
        entry, = overall['items']
        self.assertEqual((entry['run_id'], entry['task_id'], entry['number']), (second, root, 2))
        self.assertTrue(entry['conversation'] and entry['archived'])
        self.assertEqual(entry['goal'], 'anotherquery')
        self.assertEqual(entry['title'], '新任务名称')
        self.assertNotIn('initial_goal', entry)
        self.assertIn('history', entry['kinds'])
        self.assertEqual(entry['phases'], ['execute'])
        for query in ('新任务', 'INITIALGOAL', '核对助理', root):
            self.assertEqual(self.usage(q=query)['total'], 2)
        for query in ('anotherquery', second):
            self.assertEqual(self.usage(q=query)['items'], [entry])
        match, original = self.usage(q='InitialGoal')['items']
        self.assertTrue(match['initial_goal'].startswith('…'))
        self.assertIn('InitialGoal', match['initial_goal'])
        self.assertIn('InitialGoal', original['goal'])
        self.assertNotIn('initial_goal', original)
        filtered = self.usage(kind='history')
        self.assertEqual(filtered['counts'], overall['counts'])
        self.assertEqual(filtered['items'], [entry])
        page = self.usage(limit=1, page=999)
        self.assertEqual(page['page'], 2)
        self.assertEqual(page['items'][0]['run_id'], root)
        self.assertTrue(page['items'][0]['goal'].endswith('…'))
        empty = self.usage(visibility='active', page=3)
        self.assertEqual((empty['page'], empty['pages'], empty['total']), (1, 1, 0))

    def test_reply_reference_on_a_new_task_and_redacted_history(self):
        root = self.answer()
        item = dict(number=1, run_id=root, checkpoint_version=self.store.load(self.tenant, root)['version'])
        packet = reply_references.preview(self.app, root, {**item, 'selection': {'start': 0, 'end': 5}})
        goal = '请核对\n【引用第 1 轮回复 · 第 1–5 字 · ' + packet['reference'] + '】'
        new = self.create(goal, source_run_id=root)
        row, = self.usage(kind='history')['items']
        self.assertEqual((row['task_id'], row['number'], row['kinds']), (new, 1, ['history']))
        self.library.transition(self.access, self.ref, 'WITHDRAWN')
        later = self.follow(new)
        self.assertEqual(self.usage(q=later)['total'], 0)

    def test_excluded_and_literal_mentions_do_not_count(self):
        self.library.transition(self.access, self.ref, 'WITHDRAWN')
        run = self.create('orchidshipment ' + self.ref)
        manifest, = self.store.contexts(self.tenant, run)
        self.assertIn(self.ref, [s['ref'] for s in manifest['excluded']])
        self.assertEqual(self.usage()['total'], 0)
        self.assertEqual(self.usage()['unverified_count'], 0)

    def test_old_history_obeys_the_recorded_redactions(self):
        root = self.create()
        second = self.follow(root)
        manifest, = self.store.contexts(self.tenant, second)
        manifest.pop('conversation_sources')
        manifest.pop('conversation_source_version')
        self.replace_manifest(manifest)
        self.assertEqual(self.usage(kind='history')['total'], 1)
        manifest['conversation_redactions'] = [1]
        self.replace_manifest(manifest)
        self.assertEqual(self.usage(kind='history')['total'], 0)

    def test_mismatched_hash_and_scope_cannot_prove_use(self):
        run = self.create()
        record, = self.store.contexts(self.tenant, run)
        selected = next(s for s in record['selected'] if s['ref'] == self.ref)
        selected['content_hash'] = 'stale'
        self.replace_manifest(record)
        self.assertEqual(self.usage()['unverified_count'], 1)
        self.assertEqual(self.usage()['items'], [])
        selected['content_hash'] = self.asset['content_hash']
        record['scope']['principal'] = 'someone-else'
        self.replace_manifest(record)
        self.assertEqual(self.usage()['items'], [])
        record['scope']['principal'] = self.app.principal
        self.replace_manifest(record)
        with self.store.transaction() as db:
            db.execute("UPDATE context_manifests SET data=json_set(data,'$.phase','plan') WHERE run_id=?", (run,))
        self.assertEqual(self.usage()['unverified_count'], 1)
        self.assertEqual(self.usage()['items'], [])

    def test_unverifiable_citation_keeps_independent_evidence(self):
        run = self.answer()
        state = self.store.load(self.tenant, run)
        citation = state['report']['citations'][0]
        citation['quote'] = '捏造的原文'
        self.save_state(state)
        result = self.usage()
        self.assertEqual(result['items'][0]['kinds'], ['context', 'tool'])
        self.assertEqual(result['unverified_count'], 1)
        self.assertEqual(self.usage(q='none')['unverified_count'], 0)
        with self.store.transaction() as db:
            db.execute('DELETE FROM evidence WHERE run_id=? AND id=?', (run, citation['evidence_ref']))
        self.assertEqual(self.usage()['items'][0]['kinds'], ['context'])

    def test_only_verified_native_reads_count_in_standalone_run(self):
        run = self.create('unrelated')
        state = self.store.load(self.tenant, run)
        state['snapshot'].pop('compiled_agent')
        self.save_state(state)
        data = dict(tenant_id=self.tenant, project_id=self.app.workspace['project_id'],
                    documents=[dict(ref=self.ref, content_hash=self.asset['content_hash'])])
        evidence = dict(tenant_id=self.tenant, run_id=run, id='observation', data=data,
                        content_hash=digest(data), source='knowledge.read@1.0.0')
        call = dict(id='native', ref=evidence['source'], evidence_ref=evidence['id'], status='VERIFIED')
        with self.store.transaction() as db:
            db.execute('INSERT INTO evidence VALUES (?,?,?,?)', (self.tenant, run, evidence['id'], canonical(evidence)))
        self.assertEqual(self.usage()['total'], 0)
        with self.store.transaction() as db:
            db.execute('INSERT INTO native_reads VALUES (?,?,?,?)', (self.tenant, run, call['id'], canonical(call)))
            self.store.event(db, self.tenant, run, 'native.read_verified', call)
        row, = self.usage()['items']
        self.assertEqual(row['kinds'], ['tool'])
        self.assertFalse(row['conversation'])
        self.assertEqual(row['phases'], [])
        with self.store.transaction() as db:
            db.execute("UPDATE evidence SET data=json_set(data,'$.content_hash','broken') WHERE run_id=?", (run,))
        self.assertEqual(self.usage()['unverified_count'], 1)
        self.assertEqual(self.usage()['total'], 0)

    def test_bad_native_json_cannot_hide_another_run(self):
        first = self.create()
        other = self.answer()
        with self.store.transaction() as db:
            db.execute('INSERT INTO native_reads VALUES (?,?,?,?)', (self.tenant, first, 'broken', '{'))
        result = self.usage()
        self.assertEqual(result['unverified_count'], 1)
        self.assertEqual(result['counts'], dict(all=2, citation=1, context=2, tool=1, history=0))
        self.assertEqual(self.usage(q=other)['unverified_count'], 0)
        self.assertEqual(self.usage(q=first)['items'][0]['kinds'], ['context'])

    def test_full_count_and_last_page_beyond_the_run_catalog_limit(self):
        run = self.create()
        state = self.store.load(self.tenant, run)
        record, = self.store.contexts(self.tenant, run)
        with self.store.transaction() as db:
            for index in range(240):
                copy = f'copy-{index}'
                state['run_id'] = state['task']['conversation_context']['task_id'] = record['run_id'] = copy
                state['created_at'] = index + 1
                record.pop('hash')
                record['hash'] = digest(record)
                db.execute('INSERT INTO runs(tenant_id,id,version,state) VALUES(?,?,?,?)',
                           (self.tenant, copy, state['version'], canonical(state)))
                db.execute('INSERT INTO context_manifests VALUES(?,?,?,?)',
                           (self.tenant, copy, record['id'], canonical(record)))
                self.store.event(db, self.tenant, copy, 'context.compiled',
                                 dict(phase=record['phase'], manifest_id=record['id'], hash=record['hash']))
        result = self.usage(limit=30, page=10)
        self.assertEqual((result['page'], result['total'], result['task_count']), (9, 241, 241))
        self.assertEqual(result['counts']['context'], 241)
        row, = result['items']
        self.assertEqual(row['run_id'], 'copy-0')

    def test_scope_checks_cover_root_turn_and_legacy_ownership(self):
        root = self.create()
        second = self.follow(root)
        stranger = self.application(principal='stranger')
        self.assertEqual(asset_usage.usage(stranger, self.ref, {})['total'], 0)
        other_workspace = self.app.workspaces.save(dict(name='另一空间', business='模拟', scenario='模拟',
                                                       description='', revision=0))
        for other in (self.app.scoped(other_workspace['id']), self.application(tenant='other-tenant')):
            with self.assertRaises(KeyError):
                asset_usage.usage(other, self.ref, {})
        state = self.store.load(self.tenant, root)
        state['snapshot'].pop('context_policy', None)
        state['task']['principal'] = 'stranger'
        self.save_state(state)
        self.assertEqual(self.usage()['total'], 0)
        self.assertEqual(self.usage()['unverified_count'], 0)
        state['task']['principal'] = self.app.principal
        self.save_state(state)
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET workspace='other' WHERE id=?", (root,))
        self.assertEqual(self.usage()['total'], 0)
        with self.store.transaction() as db:
            db.execute("UPDATE task_conversations SET workspace=? WHERE id=?", (self.app.workspace['id'], root))
            db.execute('DELETE FROM task_conversation_turns WHERE run_id=?', (second,))
        self.assertEqual([item['run_id'] for item in self.usage()['items']], [root])

    def test_restored_workspace_retains_withdrawn_references_and_caller_isolation(self):
        answer, root = self.answer(), self.create()
        follow_up = self.follow(root)
        task_names.update(self.app, root, {'name': '签收复核', 'revision': 0})
        with self.store.transaction() as db:
            task_archive.write(self.app, self.store, root, db, True, {'revision': 0}, 'manual')
        self.library.transition(self.access, self.ref, 'WITHDRAWN')
        expected = self.usage()
        archived = self.usage(visibility='archived', q='签收复核', kind='history')
        self.assertEqual([i['run_id'] for i in archived['items']], [follow_up])
        self.assertEqual([i['run_id'] for i in expected['items'] if 'citation' in i['kinds']], [answer])
        lookup = {'index': ['1'], 'checkpoint_version': [str(self.store.load(self.tenant, answer)['version'])]}
        original = citation_source.source(self.app, answer, lookup)
        self.assertEqual((original['asset_ref'], original['availability']), (self.ref, 'withdrawn'))
        with tempfile.TemporaryDirectory() as folder:
            archive, restored = Path(folder) / 'backup.zip', Path(folder) / 'restored'
            create_backup(self.folder, archive)
            self.assertTrue(verify_backup(archive)['valid'])
            restore_backup(archive, restored)
            app = Application(restored)
            try:
                self.assertEqual(asset_usage.usage(app, self.ref, {}), expected)
                self.assertEqual(citation_source.source(app, answer, lookup), original)
                params = {'visibility': ['archived'], 'q': ['签收复核'], 'kind': ['history']}
                self.assertEqual(asset_usage.usage(app, self.ref, params), archived)
            finally:
                app.close()
            other = Application(restored, principal='other')
            try:
                same_version = asset_usage.usage(other, self.ref, {})
                self.assertEqual(same_version['asset'], expected['asset'])
                self.assertFalse(same_version['items'])
                self.assertFalse(any(same_version['counts'].values()))
                with self.assertRaises(KeyError):
                    citation_source.source(other, answer, lookup)
            finally:
                other.close()

    def test_single_read_snapshot_without_hydrating_details(self):
        run = self.create()
        snapshot = asset_usage._SnapshotLibrary.get
        def withdraw(library, access, ref, *, db):
            asset = snapshot(library, access, ref, db=db)
            with self.store.connect() as other:
                other.execute("UPDATE asset_versions SET status='WITHDRAWN' WHERE id=?", (self.asset['id'],))
                other.execute('DELETE FROM context_manifests WHERE run_id=?', (run,))
            return asset
        with patch.object(asset_usage._SnapshotLibrary, 'get', withdraw), \
                patch.object(self.store, 'transaction', side_effect=AssertionError('wrote to store')), \
                patch.object(self.app, 'detail', side_effect=AssertionError('loaded full detail')), \
                patch('agent_framework.knowledge.schema', side_effect=AssertionError('schema bootstrap')):
            result = self.usage()
        self.assertEqual(result['asset']['status'], 'PUBLISHED')
        self.assertEqual(result['total'], 1)
        self.assertEqual(self.usage()['asset']['status'], 'WITHDRAWN')
        self.assertEqual(self.usage()['total'], 0)

    def test_parameters_and_corrupt_asset(self):
        for query in ({'page': ['0']}, {'limit': ['51']}, {'q': ['x'*201]}, {'kind': ['bad']},
                      {'visibility': ['bad']}, {'workspace_id': ['other']}, {'q': ['', 'again']},
                      {'principal': ['other']}, {'limit': 2}, {'kind': []}):
            with self.subTest(query=query), self.assertRaises(ValueError):
                asset_usage.usage(self.app, self.ref, query)
        for ref in (None, 'missing', self.asset['id']+'@01', self.asset['id']+'@'+'9'*25):
            with self.assertRaises(ValueError):
                asset_usage.usage(self.app, ref, {})
        with self.store.transaction() as db:
            db.execute("UPDATE asset_versions SET hash='stale' WHERE id=?", (self.asset['id'],))
        with self.assertRaises(KnowledgeUnavailable):
            self.usage()


if __name__ == '__main__':
    unittest.main()
