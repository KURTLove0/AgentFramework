"""Guard the independent candidate browser checks against false positives."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.verify_release import (sha256, verify_browser_journeys, verify_installed_ui,
                                    verify_journey_evidence, verify_resources)


class ResourceTests(unittest.TestCase):
    base = 'http://127.0.0.1:8099'

    def verify(self, files, *, served=None):
        source = {'agent_framework/webui/' + name: hashlib.sha256(data).hexdigest()
                  for name, data in files.items()}
        self.requests = []

        def read(url, timeout):
            self.assertTrue(url.startswith(self.base + '/'))
            name = url[len(self.base) + 1:] or 'index.html'
            self.requests.append(name)
            return io.BytesIO((served or {}).get(name, files[name]))

        with patch('scripts.verify_release.urlopen', side_effect=read):
            return verify_resources(self.base, source)

    def test_large_manifest_checks_every_reachable_resource_once(self):
        files = {f'ui-{i}.js': str(i).encode() for i in range(130)}
        scripts = ''.join(f'<script src="/{name}"></script>' for name in files)
        files.update({'index.html': (scripts + scripts + '<link rel="stylesheet" href="/main.css">').encode(),
                      'main.css': b'a{background:url(main.css)}b{background:url(icon.ttf)}',
                      'icon.ttf': b'font'})
        self.assertEqual(self.verify(files), len(files))
        self.assertCountEqual(self.requests, files)
        with self.assertRaisesRegex(ValueError, 'bytes differ'):
            self.verify(files, served={'ui-129.js': b'wrong version'})

    def test_unknown_external_and_aliased_paths_are_rejected_before_fetch(self):
        for path, reason in [('missing.js', 'missing from wheel'), ('https://example.org/x.js', 'external'),
                             ('index.html', 'ambiguous'), ('%69ndex.html', 'ambiguous')]:
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, reason):
                self.verify({'index.html': f'<script src="{path}"></script>'.encode()})
            self.assertEqual(self.requests, ['index.html'])

    def test_resource_limits_apply_to_inventory_and_total_download(self):
        files = {'index.html': b'<script src="/x.js"></script>', 'x.js': b'file'}
        with patch('scripts.verify_release.MAX_MEMBERS', 1), self.assertRaisesRegex(ValueError, 'graph exceeds'):
            self.verify(files)
        self.assertEqual(self.requests, [])
        with patch('scripts.verify_release.MAX_BYTES', len(files['index.html']) + 3), \
                self.assertRaisesRegex(ValueError, 'bytes exceed'):
            self.verify(files)
        self.assertEqual(self.requests, ['index.html', 'x.js'])


class RestoredBrowserTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.checks = ['检查 ' + str(i) for i in range(4)]
        self.stdout = ''.join('PASS ' + name + '\n' for name in self.checks)
        self.layouts = [{'theme': theme, 'width': width, 'scale': scale}
                        for theme in ('light', 'dark') for width in (1024, 1440) for scale in (1, 2)]

    def evidence(self, **changes):
        data = {'checks': self.checks, 'errors': [], 'layouts': self.layouts, **changes}
        (self.root / 'results.json').write_text(json.dumps(data))
        return verify_journey_evidence('task_opening', self.root, self.stdout)

    def test_complete_layouts_and_live_pass_log(self):
        report = self.evidence()
        self.assertEqual(report['layouts'], 8)
        self.assertEqual(report['passed'], self.checks)
        self.assertEqual(report['results_sha256'], sha256(self.root / 'results.json'))

    def test_rejects_partial_or_mismatched_evidence(self):
        for invalid in ({'checks': 'PASS'}, {'checks': self.checks[:-1]}, {'errors': ['page error']},
                        {'checks': self.checks[::-1]}, {'layouts': self.layouts[:-1]},
                        {'layouts': [self.layouts[0]] * 8}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.evidence(**invalid)
        self.stdout = ''
        with self.assertRaises(ValueError):
            self.evidence()

    def test_rejects_preexisting_evidence_before_starting_browser(self):
        self.evidence()
        api = lambda path: {'settings': {'default_runtime': 'mock'}}
        with patch('subprocess.run') as runner, self.assertRaises(FileExistsError):
            verify_browser_journeys(api, 'http://127.0.0.1', {}, self.root)
        runner.assert_not_called()

    def test_rejects_missing_and_duplicate_selections(self):
        api = lambda path: {'settings': {'default_runtime': 'mock'}}
        for names in [(), ('missing',), ('task_opening', 'task_opening')]:
            with self.subTest(names=names), self.assertRaises(ValueError):
                verify_browser_journeys(api, 'http://127.0.0.1', {}, self.root / 'browser', journeys=names)
        self.assertFalse((self.root / 'browser').exists())

    def test_rejects_altered_export_even_with_matching_size(self):
        checks = self.checks + ['ZIP', 'JSON', 'Markdown']
        files = []
        for name in ('complete-task.zip', 'conversation.json', 'conversation.md',
                     'keyboard-task.zip', 'retry-json.json', 'retry-markdown.md'):
            path = self.root / name
            path.write_bytes(b'original')
            files.append({'file': name, 'bytes': 8, 'sha256': sha256(path), 'exact_response_bytes': True})
        data = {'checks': checks, 'errors': [], 'layouts': self.layouts, 'pendingLayouts': self.layouts,
                'posts': [], 'files': files, 'downloads': 6, 'damaged_copy_rejected': True}
        (self.root / 'results.json').write_text(json.dumps(data))
        stdout = ''.join('PASS ' + name + '\n' for name in checks)
        self.assertEqual(verify_journey_evidence('installed_exports', self.root, stdout)['layouts'], 16)
        (self.root / 'conversation.md').write_bytes(b'modified')
        with self.assertRaisesRegex(ValueError, 'bytes differ'):
            verify_journey_evidence('installed_exports', self.root, stdout)


class InstalledUITests(unittest.TestCase):
    def run_suite(self, *, count=1, errors=None, outside=False, evidence=None):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            python = root / 'isolated' / 'bin' / 'python'

            def fixture(command, *, cwd, env, **kwargs):
                script = Path(command[1])
                self.assertTrue(script.is_relative_to(root))
                self.assertFalse((cwd / 'agent_framework').exists())
                self.assertEqual(env['AGENT_TEST_PYTHON'], str(python))
                self.assertEqual(env['PYTHONSAFEPATH'], '1')
                self.assertNotIn('PYTHONPATH', env)
                self.assertNotIn('AGENT_DATA_DIR', env)
                output = (root if outside else Path(env['TMPDIR'])) / 'sample'
                output.mkdir()
                (output / 'results.json').write_text(json.dumps({'checks': ['实际检查'], 'errors': errors or [], 'passed': count}))
                if evidence is not None:
                    return subprocess.CompletedProcess(command, 0, evidence + '\nEvidence: ' + str(output) + '\n', '')
                summary = json.dumps({'output': str(output), 'checks': count, 'errors': []})
                return subprocess.CompletedProcess(command, 0, 'PASS\n' + summary + '\n', '')

            with patch.dict('os.environ', {'PYTHONPATH': 'checkout', 'AGENT_DATA_DIR': 'user-data'}), \
                    patch('subprocess.run', side_effect=fixture) as runner:
                report = verify_installed_ui(root, python, ['relations', 'relations'])
                self.assertEqual(runner.call_count, 1)
            return report

    def test_isolated_driver_and_deduplicated_suite(self):
        report = self.run_suite()
        script = 'verify_task_relations.cjs'
        self.assertEqual(report['check_count'], 1)
        self.assertEqual(report['results'], {script: {
            'sha256': sha256(Path(__file__).with_name(script)), 'checks': ['实际检查']}})

    def test_rejects_partial_failed_or_unrelated_reports_even_after_zero_exit(self):
        for kwargs in ({'count': 2}, {'errors': ['page error']}, {'outside': True}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                self.run_suite(**kwargs)

    def test_desktop_evidence_needs_matching_labels_count_errors_and_directory(self):
        self.assertEqual(self.run_suite(evidence='PASS 实际检查')['check_count'], 1)
        for kwargs in ({'count': 2}, {'count': True}, {'errors': ['page error']}, {'outside': True}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                self.run_suite(evidence='PASS 实际检查', **kwargs)
        for lines in ('', 'PASS 错误记录', 'PASS 实际检查\nPASS 多余记录'):
            with self.subTest(lines=lines), self.assertRaises(ValueError):
                self.run_suite(evidence=lines)


if __name__ == '__main__':
    unittest.main()
