"""Run the current desktop journeys against each driver's disposable local service."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
TIMEOUT = 240
GROUPS = {
    'desktop': ('navigation', 'search_ui', 'help_guide', 'command_results', 'page_recovery', 'service_recovery', 'desktop_access', 'hig', 'typography'),
    'workbench': ('workbench_start', 'workbench_inbox', 'workbench_resume', 'function_pages', 'workspace_ui', 'runtime_settings', 'domain_ui',
                  'directory_recovery', 'directory_drafts', 'directory_moves'),
    'agents': ('agent_directory', 'agent_layout', 'agent_editor', 'agent_detail', 'agent_instruction_history',
               'agent_instruction_faults', 'skill_directory', 'skill_editor'),
    'library': ('library_directory', 'library_inspection', 'library_editor', 'ontology_explorer', 'learning_ui'),
    'workflows': ('workflow_directory', 'workflow_editor', 'workflow_drag', 'workflow_chat', 'workflow_start', 'workflow_run'),
    'planning': ('daily_ui', 'daily_weekdays', 'daily_overlap', 'daily_dates', 'daily_history', 'daily_archive', 'daily_archive_faults', 'daily_matches',
                 'daily_progress', 'daily_progress_faults', 'daily_report', 'daily_report_table', 'daily_report_faults',
                 'daily_preview', 'daily_preview_faults', 'daily_repair', 'daily_repair_preview',
                 'daily_repair_conflict', 'daily_merge', 'daily_merge_dates', 'daily_merge_lists',
                 'daily_merge_recheck', 'daily_draft', 'daily_draft_dates', 'daily_draft_edges',
                 'daily_draft_faults', 'daily_draft_pending', 'daily_draft_races', 'daily_draft_rebase',
                 'daily_draft_transfer', 'daily_draft_transfer_dates', 'daily_draft_transfer_files',
                 'daily_draft_transfer_pending', 'daily_draft_transfer_races', 'daily_draft_transfer_storage',
                 'evaluation_ui', 'evaluation_actions', 'evaluation_filters'),
    'tasks': ('task_creation', 'task_preparation', 'task_recovery', 'task_recovery_faults', 'task_recovery_saves',
              'task_agent_revision', 'task_header', 'task_feedback', 'task_organization',
              'task_relations', 'task_export', 'task_reuse', 'task_source_agent', 'task_source_agent_faults'),
    'history': ('run_filters', 'task_rows', 'run_detail', 'run_inspector', 'run_agent_comparison',
                'run_agent_fork', 'run_agent_faults', 'run_action',
                'conversation', 'conversation_search', 'draft_merge', 'draft_merge_faults', 'draft_damage',
                'message_history', 'message_recovery', 'queue_edit'),
    'visuals': ('workspace_visuals', 'builder_visuals', 'planning_visuals', 'resource_visuals'),
}
SUITES = {name: group for group, names in GROUPS.items() for name in names}


def _environment(work):
    python = ROOT / '.venv/bin/python'
    home = work / 'home'
    home.mkdir()
    # The drivers create their own evidence and databases under os.tmpdir().
    # Local runtime defaults must not read profiles in the user's home.
    return {**os.environ, 'AGENT_TEST_PYTHON': os.environ.get('AGENT_TEST_PYTHON') or
            (str(python) if python.is_file() else sys.executable),
            'TMPDIR': str(work), 'HOME': str(home), 'CODEX_HOME': str(home / '.codex'),
            'CURSOR_CONFIG_DIR': str(home / '.cursor'), 'QODER_CONFIG_DIR': str(home / '.qoder'),
            'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONNOUSERSITE': '1'}


def _stop(process):
    # A driver may exit on TERM while its fixture still holds a listening socket.
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
    with suppress(subprocess.TimeoutExpired):
        process.wait(timeout=2)
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    process.wait()


def _evidence(result, work, log):
    directory = None
    for line in log.read_text(encoding='utf-8', errors='replace').splitlines():
        if line.startswith('PASS ') and line[5:].strip():
            result['checks'].append(line[5:])
        elif line.startswith('Evidence: '):
            directory = line[len('Evidence: '):]
        elif line.startswith('{'):
            with suppress(json.JSONDecodeError):
                summary = json.loads(line)
                if isinstance(summary.get('output'), str):
                    directory = summary['output']
    if not directory:
        raise ValueError('Driver did not report an evidence directory')
    evidence = Path(directory).resolve()
    report = (evidence / 'results.json').resolve()
    if not report.is_relative_to(work):
        raise ValueError('Driver reported evidence outside its isolated directory')
    result['evidence'] = str(evidence)
    result['report'] = str(report) if report.is_file() else None
    if not result['report']:
        raise ValueError('Driver did not write results.json')
    data = json.loads(report.read_text(encoding='utf-8'))
    if not result['checks'] or not isinstance(data, dict) or data.get('checks') != result['checks']:
        raise ValueError('Driver report does not match the PASS lines')
    if data.get('errors') != []:
        raise ValueError('Driver report contains errors or lacks an error list')


def _run(name, output):
    start = time.monotonic()
    script = ROOT / 'scripts' / f'verify_{name}.cjs'
    work, log = output / name, output / f'{name}.log'
    result = {'suite': name, 'group': SUITES[name], 'driver': str(script.relative_to(ROOT)),
              'sha256': None, 'log': str(log), 'evidence': str(work), 'report': None,
              'exit_code': None, 'checks': [], 'error': None}
    try:
        work.mkdir()
        with log.open('x', encoding='utf-8') as stream:
            result['sha256'] = hashlib.sha256(script.read_bytes()).hexdigest()
            process = subprocess.Popen(['node', str(script)], cwd=ROOT, env=_environment(work),
                                       stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
            try:
                process.wait(timeout=TIMEOUT)
            except subprocess.TimeoutExpired:
                _stop(process)
                result['error'] = f'Driver timed out after {TIMEOUT} seconds'
            result['exit_code'] = process.returncode
            if process.returncode and not result['error']:
                result['error'] = f'Driver exited with code {process.returncode}'
        _evidence(result, work, log)
    except (OSError, ValueError) as error:
        result['error'] = result['error'] or str(error)
    result['passed'] = result['error'] is None
    result['seconds'] = round(time.monotonic() - start, 3)
    status = 'PASS' if result['passed'] else 'FAIL'
    print(f"{status} {name} ({len(result['checks'])} checks)" +
          (f" — {result['error']} · {log}" if result['error'] else ''), flush=True)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--suite', action='append', choices=[*GROUPS, *SUITES], metavar='NAME',
                        help='Repeat for a group or individual driver, without verify_ or .cjs. Groups: '
                             + ', '.join(GROUPS))
    parser.add_argument('--output', type=Path, help='New or empty directory for logs, evidence and results.json')
    parser.add_argument('--jobs', type=int, choices=(1, 2, 3), default=2)
    args = parser.parse_args(argv)
    names = [name for choice in args.suite or GROUPS for name in GROUPS.get(choice, (choice,))]
    if len(set(names)) != len(names):
        parser.error('A driver was selected more than once')
    try:
        output = (args.output or Path(tempfile.mkdtemp(prefix='agent-desktop-'))).resolve()
        output.mkdir(parents=True, exist_ok=True)
        if any(output.iterdir()):
            parser.error('Output directory must be empty')
        print(f'output={output}', flush=True)
        start = time.monotonic()
        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            results = list(pool.map(lambda name: _run(name, output), names))
        summary = {'version': 1, 'jobs': args.jobs, 'seconds': round(time.monotonic() - start, 3),
                   'passed': all(row['passed'] for row in results), 'drivers': len(results),
                   'checks': sum(len(row['checks']) for row in results), 'results': results}
        report = output / 'results.json'
        with report.open('x', encoding='utf-8') as stream:
            json.dump(summary, stream, ensure_ascii=False, indent=2)
        print(f"{summary['drivers']} drivers, {summary['checks']} checks")
        print(f'results={report}', flush=True)
        return 0 if summary['passed'] else 1
    except OSError as exc:
        print(f'Unable to write desktop results: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
