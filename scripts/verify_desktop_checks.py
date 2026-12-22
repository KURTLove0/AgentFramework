"""Offline runner tests. Only disposable Node drivers execute, never a browser."""
from contextlib import redirect_stderr, redirect_stdout
import hashlib
from io import StringIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import run_desktop_checks as desktop


SETUP = """
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'desk 证据 '));
const checks = ['第一次检查', 'Keyboard and focus'];
const save = (items = checks, errors = []) =>
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({checks:items, errors}));
const show = () => console.log('Evidence: ' + output);
const pass = () => checks.forEach(item => console.log('PASS ' + item));
"""


class DesktopChecksTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory(prefix='agent-desktop-unit-')
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        (self.root / 'scripts').mkdir()
        self.output = self.root / '离线 output'
        self.repo = desktop.ROOT
        self.enterContext(patch.object(desktop, 'ROOT', self.root))

    def write(self, name, source):
        path = self.root / 'scripts' / f'verify_{name}.cjs'
        path.write_text(SETUP + source, encoding='utf-8')
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def invoke(self, *args):
        with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            return desktop.main(['--output', str(self.output), *args])

    def results(self):
        return json.loads((self.output / 'results.json').read_text(encoding='utf-8'))

    def test_registered_drivers_are_distinct_source_checks(self):
        names = [name for group in desktop.GROUPS.values() for name in group]
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(set(names), set(desktop.SUITES))
        self.assertFalse(set(names).intersection(desktop.GROUPS))
        for name in names:
            self.assertTrue((self.repo / 'scripts' / f'verify_{name}.cjs').is_file(), name)

    def test_evidence_line_and_json_summary_are_verified_independently(self):
        first = self.write('navigation', """
            for (const key of ['HOME','CODEX_HOME','CURSOR_CONFIG_DIR','QODER_CONFIG_DIR'])
              if (!process.env[key].startsWith(os.tmpdir() + path.sep)) throw Error(key);
            console.log('diagnostic PASS not a check');
            pass(); save(); show();
        """)
        second = self.write('task_creation', """
            pass(); save();
            console.log(JSON.stringify({output, checks:checks.length, errors:[]}));
        """)
        self.output.mkdir()
        self.assertEqual(self.invoke('--suite', 'navigation', '--suite', 'task_creation', '--jobs', '2'), 0)
        summary = self.results()
        self.assertTrue(summary['passed'])
        self.assertEqual((summary['drivers'], summary['checks'], summary['jobs']), (2, 4, 2))
        a, b = summary['results']
        self.assertEqual([a['group'], b['group']], ['desktop', 'tasks'])
        self.assertEqual([a['sha256'], b['sha256']], [first, second])
        for row in (a, b):
            self.assertEqual(row['driver'], f"scripts/verify_{row['suite']}.cjs")
            self.assertEqual(row['checks'], ['第一次检查', 'Keyboard and focus'])
            self.assertTrue(Path(row['log']).is_file())
            self.assertTrue(Path(row['evidence']).is_relative_to(self.output / row['suite']))
            self.assertEqual(Path(row['report']), Path(row['evidence']) / 'results.json')
            self.assertTrue(Path(row['report']).is_file())

    def test_nonzero_exit_missing_driver_false_pass_and_corrupt_reports_all_fail(self):
        self.write('navigation', "pass(); save(); show(); process.exitCode=17;")
        self.write('search_ui', "pass(); save(['one']); show();")
        self.write('command_results', "pass(); save(checks,['page error']); show();")
        self.write('page_recovery', "pass(); show();")
        self.write('desktop_access', "console.log('PASS '); save([]); show();")
        # No help_guide driver. The group must still run all the other drivers.
        self.assertEqual(self.invoke('--suite', 'desktop', '--jobs', '3'), 1)
        summary = self.results()
        self.assertFalse(summary['passed'])
        rows = {row['suite']: row for row in summary['results']}
        self.assertEqual(list(rows), list(desktop.GROUPS['desktop']))
        self.assertEqual(rows['navigation']['exit_code'], 17)
        self.assertTrue(Path(rows['navigation']['report']).is_file())
        self.assertIsNone(rows['help_guide']['sha256'])
        self.assertIsNone(rows['page_recovery']['report'])
        for row in rows.values():
            self.assertFalse(row['passed'])
            self.assertTrue(row['error'])
            self.assertTrue(Path(row['log']).is_file())

    def test_external_report_cannot_be_reused(self):
        (self.root / 'results.json').write_text(json.dumps({
            'checks': ['第一次检查', 'Keyboard and focus'], 'errors': []}), encoding='utf-8')
        self.write('navigation', "pass(); console.log('Evidence: ' + process.cwd());")
        self.assertEqual(self.invoke('--suite', 'navigation'), 1)
        row, = self.results()['results']
        self.assertIsNone(row['report'])
        self.assertIn('outside', row['error'])

    def test_timeout_stops_the_driver_and_its_fixture_and_keeps_partial_log(self):
        self.write('navigation', """
            show(); pass();
            const child = require('node:child_process').spawn(process.execPath, ['-e', `
                process.on('SIGTERM', () => {});
                require('node:fs').writeFileSync('started', '');
                setTimeout(() => require('node:fs').writeFileSync('escaped', ''), 1800);
            `], {cwd:output});
            setInterval(() => {}, 1000);
        """)
        with patch.object(desktop, 'TIMEOUT', 1.25):
            self.assertEqual(self.invoke('--suite', 'navigation'), 1)
        row, = self.results()['results']
        self.assertIn('timed out', row['error'])
        self.assertEqual(len(row['checks']), 2)
        directory = Path(row['evidence'])
        self.assertTrue((directory / 'started').exists())
        time.sleep(1)
        self.assertFalse((directory / 'escaped').exists())

    def test_bad_selection_jobs_and_nonempty_output_do_not_overwrite_results(self):
        for args in (('--jobs', '0'), ('--jobs', '4'), ('--suite', '../other'),
                     ('--suite', 'navigation', '--suite', 'desktop')):
            with self.subTest(args=args), self.assertRaises(SystemExit) as exit_code:
                self.invoke(*args)
            self.assertEqual(exit_code.exception.code, 2)
        self.assertFalse(self.output.exists())
        self.output.mkdir()
        existing = self.output / 'results.json'
        existing.write_text('prior run')
        with self.assertRaises(SystemExit):
            self.invoke('--suite', 'navigation')
        self.assertEqual(existing.read_text(), 'prior run')
        self.assertEqual(list(self.output.iterdir()), [existing])


if __name__ == '__main__':
    unittest.main()
