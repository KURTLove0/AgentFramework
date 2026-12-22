"""Exercise the evidence API against a disposable workspace and two SQLite connections."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import ontology_evidence as evidence
from agent_framework.contracts import PolicyDenied
from agent_framework.knowledge import Library, SPACE, insert_asset
from agent_framework.ontology import mock_ontology, revise, source_context
from agent_framework.runtime_config import ConfigConflict
from agent_framework.web import Application


class EvidenceSnapshotTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='evidence-snapshot-')
        self.addCleanup(directory.cleanup)
        self.app = Application(directory.name, principal='reviewer')
        self.addCleanup(self.app.close)
        self.lib, self.access = self.app.library(), self.app.library_access()
        self.text = '交付 🚀\r\n验收要点\r\n第二段，验收要点\n'
        self.source = self.publish('guide', self.text)
        self.other = self.publish('supplement', '补充说明')
        context = source_context(self.lib, self.access, [self.source['ref'], self.other['ref']])
        content = mock_ontology(context)
        body = {
            'title': content['name'], 'content': content, 'space_ref': SPACE,
            'effective_at': 0, 'effective_until': 4102444800,
            'provenance': {'sources': [
                {'ref': s['ref'], 'content_hash': s['content_hash']} for s in context['sources']
            ]}
        }
        with self.lib.store.transaction() as db:
            self.ontology_hash = insert_asset(db, self.access, 'rules', 1, 'ONTOLOGY', body,
                                               visibility='PRIVATE')
        self.ref = 'rules@1'
        self.base = {'path': 'concept:concept-1', 'source_ref': self.source['ref'],
                     'quote': '验收要点', 'reviewed': False, 'revision': 0}
        self.checked = {**self.base, 'start': self.text.rindex('验收要点'), 'reviewed': True,
                        'ontology_hash': self.ontology_hash, 'source_hash': self.source['content_hash']}

    def publish(self, identity, text):
        asset = self.lib.create(self.access, {'id': identity, 'title': identity,
                                              'content': {'text': text}})
        self.lib.transition(self.access, asset['ref'], 'REVIEW')
        return self.lib.transition(self.access, asset['ref'], 'PUBLISHED')

    def read(self):
        return evidence.read(self.lib, self.access, self.ref)

    def save(self, request):
        return evidence.save(self.lib, self.access, self.ref, request)

    def audit(self):
        with self.lib.store.connect() as db:
            return [json.loads(row[0]) for row in db.execute(
                "SELECT data FROM asset_events WHERE event='ontology.evidence.reviewed' ORDER BY rowid")]

    def test_legacy_first_occurrence_and_checked_unicode_offset(self):
        response = self.read()
        self.assertEqual(response['scope'], {'tenant': self.access.tenant, 'principal': 'reviewer',
                                             'project': self.access.project})
        self.assertEqual(response['ontology_hash'], self.ontology_hash)
        self.assertEqual(response['sources'][0]['content_hash'], self.source['content_hash'])
        self.assertEqual(response['sources'][0]['text'], self.text)
        first = self.save(self.base)
        self.assertEqual(first['start'], self.text.index('验收要点'))
        self.assertIsNone(first['reviewer'])
        submitted = {**self.checked, 'revision': 1}
        second = self.save(submitted)
        self.assertEqual(submitted, {**self.checked, 'revision': 1})
        self.assertEqual(second.keys(), first.keys())
        self.assertNotIn('ontology_hash', second)
        self.assertEqual(second['source_hash'], self.source['content_hash'])
        self.assertEqual(second['reviewer'], 'reviewer')
        self.assertEqual(second['revision'], 2)
        self.assertEqual(second['start'], self.text.rindex('验收要点'))
        self.assertEqual(self.text[second['start']:second['end']], second['quote'])
        self.assertEqual(self.read()['records'], [second])
        self.assertEqual(self.audit(), [first, second])
        asset = self.lib.get(self.access, self.ref)
        export, = evidence.jsonld(asset, evidence.records(self.lib, self.access, asset))
        self.assertEqual(export['af:startOffset'], second['start'])
        self.assertEqual(export['af:endOffset'], second['end'])
        self.assertEqual(export['rdf:value'], second['quote'])
        self.assertEqual(export['af:sourceHash'], second['source_hash'])

    def test_incomplete_guards_and_wrong_pair_or_position_never_write(self):
        for change in [{'ontology_hash': self.ontology_hash}, {'source_hash': self.source['content_hash']},
                       {'source_hash': None, 'ontology_hash': self.ontology_hash},
                       {'start': 0}, {'start': -1}, {'start': True}, {'start': len(self.text)},
                       {'path': 'concept:unknown'}, {'source_ref': self.other['ref'], 'quote': '补充说明'},
                       {'path': 'concept:concept-2'}, {'actor': 'another-user'},
                       {'reviewed': 1}, {'revision': True}]:
            with self.subTest(change=change), self.assertRaises(ValueError) as caught:
                self.save({**self.base, **change})
            self.assertNotIsInstance(caught.exception, ConfigConflict)
        self.assertEqual(self.read()['records'], [])
        self.assertEqual(self.audit(), [])

    def test_replaced_content_and_outdated_version_are_conflicts(self):
        for key in ('ontology_hash', 'source_hash'):
            with self.subTest(key=key), self.assertRaises(ConfigConflict):
                self.save({**self.checked, key: self.other['content_hash']})
        original = self.save(self.checked)
        with self.assertRaises(ConfigConflict):
            self.save(self.checked)
        self.assertEqual(self.read()['records'], [original])
        self.assertEqual(self.audit(), [original])

    def test_ontology_versions_and_later_source_publications_are_distinct(self):
        first = self.save(self.checked)
        newer = self.publish('guide', '这是新版材料')
        self.assertNotEqual(newer['ref'], self.source['ref'])
        self.assertEqual(self.read()['sources'][0]['text'], self.text)
        asset = self.lib.get(self.access, self.ref)
        revised = revise(self.lib, self.access, self.ref, {'content': asset['content']})
        self.assertEqual(evidence.read(self.lib, self.access, revised['ref'])['records'], [])
        with self.assertRaises(ConfigConflict):
            evidence.save(self.lib, self.access, revised['ref'], self.checked)
        second = evidence.save(self.lib, self.access, revised['ref'], self.base)
        self.assertEqual(second['revision'], 1)
        self.assertEqual(self.read()['records'], [first])

    def test_unauthorized_caller_cannot_read_or_update(self):
        self.save(self.checked)
        asset = self.lib.get(self.access, self.ref)
        for attr in ('project', 'principal', 'tenant'):
            other = replace(self.access, **{attr: 'another'})
            with self.subTest(attr=attr):
                with self.assertRaises(KeyError):
                    evidence.read(self.lib, other, self.ref)
                with self.assertRaises(KeyError):
                    evidence.records(self.lib, other, asset)
                with self.assertRaises(KeyError):
                    evidence.save(self.lib, other, self.ref, self.checked)
        reader = replace(self.access, roles=())
        self.assertFalse(evidence.read(self.lib, reader, self.ref)['editable'])
        with self.assertRaises(PolicyDenied):
            evidence.save(self.lib, reader, self.ref, self.checked)
        self.assertEqual(len(self.audit()), 1)

    def test_deleted_workspace_rejects_previously_authorized_handles(self):
        self.app.workspaces.save({'name': '备用空间', 'business': '业务', 'scenario': '核对',
                                  'description': '', 'revision': 0})
        space = self.app.workspace
        asset = self.lib.get(self.access, self.ref)
        self.app.workspaces.lifecycle(space['id'], space['revision'], True)
        with self.assertRaises(KeyError):
            self.read()
        with self.assertRaises(KeyError):
            evidence.records(self.lib, self.access, asset)
        with self.assertRaises(KeyError):
            self.save(self.checked)
        self.assertEqual(self.audit(), [])

    def test_concurrent_save_and_withdrawal_do_not_split_a_read(self):
        first = self.save(self.base)
        writer = Library(self.lib.store)
        original_get = self.lib.get
        reads = []

        def change():
            revised = evidence.save(writer, self.access, self.ref, {**self.checked, 'revision': 1})
            writer.transition(self.access, self.source['ref'], 'WITHDRAWN')
            return revised

        with ThreadPoolExecutor(max_workers=1) as pool:
            def interleave(access, ref, **options):
                result = original_get(access, ref, **options)
                reads.append(ref)
                if len(reads) == 1:
                    # Commit after the reader acquired its ontology and before
                    # it checked the source or read any saved quotations.
                    self.assertEqual(ref, self.ref)
                    self.assertEqual(pool.submit(change).result(timeout=8)['revision'], 2)
                return result

            with patch.object(self.lib, 'get', side_effect=interleave):
                previous = self.read()
        self.assertEqual(reads, [self.ref, self.source['ref'], self.other['ref']])
        self.assertTrue(previous['editable'])
        self.assertTrue(previous['sources_current'])
        self.assertEqual(previous['records'], [first])
        self.assertEqual(previous['sources'][0]['text'], self.text)
        current = self.read()
        self.assertFalse(current['editable'])
        self.assertFalse(current['sources_current'])
        self.assertEqual(current['sources'], [])
        self.assertEqual(current['records'][0]['revision'], 2)
        self.assertEqual(current['records'][0]['start'], self.checked['start'])
        with self.assertRaisesRegex(ConfigConflict, '来源已失效'):
            self.save({**self.checked, 'revision': 2})
        self.assertEqual(len(self.audit()), 2)


if __name__ == '__main__':
    unittest.main(verbosity=2)
