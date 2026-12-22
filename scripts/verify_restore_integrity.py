"""Offline restoration, readback and fault injection on disposable SQLite data."""
from contextlib import ExitStack, closing, contextmanager
from copy import deepcopy
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from agent_framework import backups, learning, workflows, workspace_scheduler
from agent_framework.inspection import InspectionError, read_run
from agent_framework.mock_tools import MockSystem
from agent_framework.runtime import Runtime
from agent_framework.store import Store


RUNTIME, BUSINESS = backups.DATABASES
RECEIPT = 'restore-receipt.json'
LEGACY = ('backup_created_at', 'source_version', 'restored_at', 'leases_cleared')
SECRET = 'OFFLINE-PRIVATE-CONTENT-819'
FAULTS = (backups.BackupError, OSError)


def describe(data):
    return {'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


def snapshot(directory):
    """Detect replacements, content changes and even create/remove cycles."""
    result = {}
    for path in (directory, *directory.rglob('*')):
        s = path.lstat()
        data = (os.readlink(path) if path.is_symlink() else
                describe(path.read_bytes()) if path.is_file() else None)
        result[str(path.relative_to(directory))] = (
            s.st_dev, s.st_ino, s.st_mode, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns, data)
    return result


def alter(data):
    """Replace a payload byte without changing file length or SQLite structure."""
    raw = SECRET.encode()
    assert raw in data
    return data.replace(raw, raw[:-1] + b'0', 1)


class RestoreIntegrityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = TemporaryDirectory(prefix='agent-restore-snapshot-')
        cls.addClassCleanup(source.cleanup)
        cls.root = Path(source.name).resolve()
        data = cls.root / 'source'
        store = Store(data / RUNTIME)
        for schema in (learning.schema, workflows.schema, workspace_scheduler.schema):
            schema(store)
        with store.connect() as db:
            db.execute("INSERT INTO runs(tenant_id,id,version,state,owner,epoch,lease_until) "
                       "VALUES('t','stale',2,?,'old-worker',8,1)", (json.dumps({'text': SECRET}),))
            db.execute("INSERT INTO runs(tenant_id,id,version,state,epoch) VALUES('t','idle',1,'{}',13)")
            db.execute("INSERT INTO workflow_runs(tenant,id,owner,lease_until) VALUES('t','wf','old-worker',2)")
            db.execute("INSERT INTO workspace_daily_plans(tenant,id,owner,lease_until) "
                       "VALUES('t','daily','old-worker',3)")
            db.execute("INSERT INTO workflow_chat_requests(tenant,workspace,principal,request_id,payload,state,"
                       "owner,lease_until,attempt,chat_id,created,updated) "
                       "VALUES('t','ws','tester','request','{}','RUNNING','old-worker',4,1,'chat',1,2)")
            claim = {'generation_claim': {'owner': 'old-worker', 'expires_at': 5}}
            db.execute("INSERT INTO learning_proposals(tenant,id,status,data) VALUES('t','claim','GENERATING',?)",
                       (json.dumps(claim),))
        with MockSystem(data / BUSINESS).connect() as db:
            db.execute("INSERT INTO drafts VALUES('t','p','one',?)", (json.dumps({'text': SECRET}),))
        cls.backup = cls.root / 'original.zip'
        cls.manifest = backups.create_backup(data, cls.backup)
        cls.originals = snapshot(cls.root)

    def setUp(self):
        temp = TemporaryDirectory(prefix='agent-restore-integrity-')
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name).resolve()
        self.out = self.work / '还原目录'
        self.receipt = self.out / RECEIPT

    def tearDown(self):
        self.assertEqual(snapshot(self.root), self.originals)

    def restore(self):
        result = backups.restore_backup(self.backup, self.out)
        self.assertTrue(result['valid'])
        self.assertFalse(backups.restore_incomplete(self.out))
        self.assertEqual({p.name for p in self.out.iterdir()}, {RUNTIME, BUSINESS, RECEIPT})
        return json.loads(self.receipt.read_text(encoding='utf-8'))

    def verify(self, archive=None, target=None):
        before = snapshot(self.work)
        try:
            return backups.verify_restore(archive or self.backup, target or self.out)
        finally:
            self.assertEqual(snapshot(self.work), before)

    def rejected(self, *args, **kwargs):
        with self.assertRaises(FAULTS) as failure:
            self.verify(*args, **kwargs)
        self.assertNotIn(SECRET, str(failure.exception))

    def test_verified_pair_clears_only_expired_leases_and_reads_without_writes(self):
        receipt = self.restore()
        self.assertEqual(set(receipt), {*LEGACY, 'verification_version', 'source_files', 'files'})
        self.assertEqual(receipt['verification_version'], 1)
        self.assertEqual(receipt['source_version'], self.manifest['application_version'])
        self.assertEqual(receipt['backup_created_at'], self.manifest['created_at'])
        self.assertIsNotNone(datetime.fromisoformat(receipt['restored_at']).utcoffset())
        self.assertEqual(receipt['leases_cleared'], {
            'runs': 1, 'workflow_runs': 1, 'workflow_chat_requests': 1,
            'workspace_daily_plans': 1, 'learning_proposals': 1})
        with zipfile.ZipFile(self.backup) as archive:
            source = {name: describe(archive.read(name)) for name in backups.DATABASES}
        files = {name: describe((self.out / name).read_bytes()) for name in backups.DATABASES}
        self.assertEqual(receipt['source_files'], source)
        self.assertEqual(receipt['files'], files)
        self.assertNotEqual(source[RUNTIME], files[RUNTIME])
        self.assertEqual(source[BUSINESS], files[BUSINESS])
        with closing(sqlite3.connect((self.out / RUNTIME).as_uri() + '?mode=ro', uri=True)) as db:
            self.assertEqual(db.execute('SELECT id,owner,lease_until,epoch FROM runs ORDER BY id').fetchall(),
                             [('idle', None, 0, 13), ('stale', None, 0, 9)])
            for table in ('workflow_runs', 'workspace_daily_plans', 'workflow_chat_requests'):
                owner = '' if table == 'workflow_chat_requests' else None
                self.assertEqual(db.execute('SELECT owner,lease_until FROM ' + table).fetchall(), [(owner, 0)])
            proposal = json.loads(db.execute('SELECT data FROM learning_proposals').fetchone()[0])
            self.assertEqual(proposal['generation_claim'], {'owner': '', 'expires_at': 0})
        for _ in range(2):
            result = self.verify()
            self.assertIs(result['valid'], True)
            self.assertIs(result['legacy_receipt'], False)
            self.assertEqual(result['scope'], 'all-local-core-data')
            self.assertEqual(result['directory'], str(self.out))
            for key in (*LEGACY, 'files'):
                self.assertEqual(result[key], receipt[key])
            self.assertNotIn(SECRET, json.dumps(result))

    def test_legacy_receipt_is_checked_against_reconstructed_bytes_and_not_rewritten(self):
        full = self.restore()
        legacy = {key: full[key] for key in LEGACY}
        self.receipt.write_text(json.dumps(legacy), encoding='utf-8')
        result = self.verify()
        self.assertIs(result['legacy_receipt'], True)
        self.assertEqual(result['files'], full['files'])
        runtime = self.out / RUNTIME
        runtime.write_bytes(alter(runtime.read_bytes()))
        self.rejected()

    def test_idle_backup_preserves_both_original_database_images(self):
        data = self.work / 'idle'
        Store(data / RUNTIME)
        MockSystem(data / BUSINESS)
        archive = self.work / 'idle.zip'
        source = backups.create_backup(data, archive)
        backups.restore_backup(archive, self.out)
        result = self.verify(archive)
        self.assertFalse(any(result['leases_cleared'].values()))
        self.assertEqual(result['source_files'], source['files'])
        self.assertEqual(result['files'], source['files'])

    def test_changed_content_same_size_and_forged_receipt_are_not_a_valid_restore(self):
        receipt = self.restore()
        for name in backups.DATABASES:
            with self.subTest(name=name):
                target = self.out / name
                original = target.read_bytes()
                changed = alter(original)
                self.assertEqual(len(original), len(changed))
                target.write_bytes(changed)
                self.rejected()
                forged = deepcopy(receipt)
                forged['files'][name] = describe(changed)
                self.receipt.write_text(json.dumps(forged), encoding='utf-8')
                self.rejected()
                self.receipt.write_text(json.dumps(receipt), encoding='utf-8')
                target.write_bytes(original)

    def test_truncated_extended_missing_and_replaced_files(self):
        self.restore()
        for name in (RUNTIME, BUSINESS, RECEIPT):
            target = self.out / name
            original = target.read_bytes()
            for bad in (original[:32], original + b'!', None):
                with self.subTest(name=name, size=len(bad) if bad else 0):
                    if bad is None:
                        target.unlink()
                    else:
                        target.write_bytes(bad)
                    self.rejected()
            target.mkdir()
            self.rejected()
            target.rmdir()
            target.write_bytes(original)

    def test_wrong_and_corrupt_backups_cannot_be_substituted(self):
        receipt = self.restore()
        with zipfile.ZipFile(self.backup) as archive:
            data = {name: archive.read(name) for name in archive.namelist()}
        bad = self.work / 'other.zip'
        bad.write_bytes(self.backup.read_bytes()[:-80])
        self.rejected(bad)
        data[BUSINESS] = alter(data[BUSINESS])
        for valid in (False, True):
            if valid:
                # A second valid archive even has the same time and source
                # version. Matching the source metadata alone is insufficient.
                manifest = json.loads(data['manifest.json'])
                manifest['files'][BUSINESS] = describe(data[BUSINESS])
                data['manifest.json'] = json.dumps(manifest).encode()
            with zipfile.ZipFile(bad, 'w', zipfile.ZIP_DEFLATED) as archive:
                for name, content in data.items():
                    archive.writestr(name, content)
            if valid:
                self.assertTrue(backups.verify_backup(bad)['valid'])
                self.receipt.write_text(json.dumps({key: receipt[key] for key in LEGACY}), encoding='utf-8')
            self.rejected(bad)
        self.rejected(self.work / 'absent.zip')

    def test_corrupt_deflate_stream_is_reported_as_a_backup_error(self):
        self.restore()
        with zipfile.ZipFile(self.backup) as archive:
            member = archive.getinfo(BUSINESS)
        self.assertEqual(member.compress_type, zipfile.ZIP_DEFLATED)
        data = bytearray(self.backup.read_bytes())
        # Keep the directory intact but set a reserved DEFLATE block type
        # in the member data, so decompression fails before the ZIP CRC check.
        name, extra = struct.unpack_from('<HH', data, member.header_offset + 26)
        data[member.header_offset + 30 + name + extra] |= 0b110
        bad = self.work / 'bad-deflate.zip'
        bad.write_bytes(data)
        self.rejected(bad)
        with self.assertRaises(backups.BackupError):
            backups.restore_backup(bad, self.work / 'unused')
        self.assertFalse((self.work / 'unused').exists())

    def test_malformed_receipt_and_type_confusion(self):
        receipt = self.restore()
        raw = json.dumps(receipt).encode()
        for label, data in {
            'empty': b'', 'encoding': b'\xff', 'array': b'[]', 'private': SECRET.encode(),
            'depth': b'[' * 2000 + b']' * 2000, 'size': raw + b' ' * (1024 * 1024),
            'duplicate': b'{"verification_version":1,' + raw[1:],
        }.items():
            with self.subTest(label=label):
                self.receipt.write_bytes(data)
                self.rejected()
        for keys, bad in [
            (('verification_version',), True), (('verification_version',), 2),
            (('backup_created_at',), '2001-01-01T00:00:00+00:00'), (('source_version',), '0.0.1'),
            (('restored_at',), SECRET), (('restored_at',), '2026-01-01'),
            (('leases_cleared', 'runs'), True), (('leases_cleared', 'runs'), 0),
            (('leases_cleared', 'unknown'), 0), (('files', BUSINESS, 'size'), 1),
            (('files', RUNTIME, 'sha256'), '0' * 64), (('source_files', RUNTIME, 'sha256'), '0' * 64),
            (('source_files', 'extra.db'), {}), (('unexpected',), SECRET),
        ]:
            with self.subTest(field=keys):
                damaged = deepcopy(receipt)
                parent = damaged
                for key in keys[:-1]:
                    parent = parent[key]
                parent[keys[-1]] = bad
                self.receipt.write_text(json.dumps(damaged), encoding='utf-8')
                self.rejected()

    def test_unfinished_restore_and_sqlite_sidecars_are_never_cleaned_by_verification(self):
        self.restore()
        flags = [self.out / backups.RESTORE_MARKER, backups._restore_guard(self.out)]
        flags.extend(self.out / (name + suffix) for name in backups.DATABASES
                     for suffix in ('-wal', '-shm', '-journal'))
        for path in flags:
            with self.subTest(flag=path.name):
                path.touch()
                self.rejected()
                path.unlink()
                path.symlink_to(self.work / 'missing')
                self.rejected()
                path.unlink()
        self.assertTrue(self.verify()['valid'])

    def test_symlinks_and_hard_links_do_not_stand_in_for_owned_files(self):
        self.restore()
        link = self.work / 'alias'
        link.symlink_to(self.out, target_is_directory=True)
        self.rejected(target=link)
        link.unlink()
        for name in (RUNTIME, BUSINESS, RECEIPT):
            with self.subTest(name=name):
                target = self.out / name
                target.rename(link)
                target.symlink_to(link)
                self.rejected()
                target.unlink()
                os.link(link, target)
                self.rejected()
                target.unlink()
                link.rename(target)

    @contextmanager
    def on_open(self, target, intervene):
        """Intercept the first open of this file, not a same-named staged copy."""
        original = os.open
        matched = False

        def intercepted(path, flags, *args, **kwargs):
            nonlocal matched
            candidate = Path(os.fsdecode(path))
            if not candidate.is_absolute() and kwargs.get('dir_fd') is not None:
                if os.path.samestat(os.fstat(kwargs['dir_fd']), target.parent.stat()):
                    candidate = target.parent / candidate
            if not matched and candidate == target:
                matched = True
                intervene()
            return original(path, flags, *args, **kwargs)

        with patch.object(os, 'open', intercepted):
            yield
        self.assertTrue(matched, '目标文件必须经过真实回读')

    def test_permission_denied_on_receipt_or_database_is_not_ignored(self):
        self.restore()

        def deny():
            raise PermissionError('readback denied')

        for name in (RUNTIME, BUSINESS, RECEIPT):
            with self.subTest(name=name), self.on_open(self.out / name, deny):
                self.rejected()

    def test_replaced_directory_during_verify_is_rejected_even_with_identical_contents(self):
        self.restore()
        replacement = self.work / 'replacement'
        displaced = self.work / 'displaced'
        shutil.copytree(self.out, replacement)
        originals = snapshot(self.out)

        def swap():
            self.out.rename(displaced)
            replacement.rename(self.out)

        with self.on_open(self.out / RUNTIME, swap), self.assertRaises(FAULTS):
            backups.verify_restore(self.backup, self.out)
        for name in (RUNTIME, BUSINESS, RECEIPT):
            self.assertEqual(describe((displaced / name).read_bytes()), originals[name][-1])
            self.assertEqual(describe((self.out / name).read_bytes()), originals[name][-1])

    def test_replaced_file_between_stat_and_open_is_not_accepted_by_hash_alone(self):
        self.restore()
        target = self.out / BUSINESS
        replacement = self.work / 'replacement'
        shutil.copy2(target, replacement)
        with self.on_open(target, lambda: replacement.replace(target)), self.assertRaises(FAULTS):
            backups.verify_restore(self.backup, self.out)

    def test_mutation_after_first_database_was_read_is_still_detected(self):
        self.restore()
        target = self.out / RUNTIME
        changed = alter(target.read_bytes())
        with self.on_open(self.out / BUSINESS, lambda: target.write_bytes(changed)), self.assertRaises(FAULTS):
            backups.verify_restore(self.backup, self.out)
        self.assertEqual(target.read_bytes(), changed)

    def test_failed_readback_never_cleans_a_replacement_directory(self):
        displaced = self.work / 'displaced'
        replacement = self.work / 'unrelated'
        replacement.mkdir()
        (replacement / RECEIPT).write_text(SECRET, encoding='utf-8')
        (replacement / BUSINESS).write_bytes(SECRET.encode())

        def swap():
            self.out.rename(displaced)
            replacement.rename(self.out)

        with self.on_open(self.receipt, swap), self.assertRaises(FAULTS):
            backups.restore_backup(self.backup, self.out)
        self.assertEqual((self.out / RECEIPT).read_text(encoding='utf-8'), SECRET)
        self.assertEqual((self.out / BUSINESS).read_bytes(), SECRET.encode())
        self.assertEqual({p.name for p in self.out.iterdir()}, {RECEIPT, BUSINESS})
        self.assertTrue(backups._restore_guard(self.out).is_file())
        self.assertTrue(backups.restore_incomplete(displaced))
        self.rejected()

    def test_after_service_writes_the_destination_is_not_the_offline_restore(self):
        self.restore()
        with Store(self.out / RUNTIME).connect() as db:
            db.execute("UPDATE runs SET version=version+1 WHERE id='idle'")
        self.rejected()

    def test_process_loss_during_readback_keeps_even_a_complete_pair_offline(self):
        # Crash after the receipt and the first database have actually been read.
        program = '''
import os, sys
from agent_framework import backups
original = backups._read_restored
def interrupted(path, info, expected):
    result = original(path, info, expected)
    if path.name == backups.DATABASES[0]:
        os._exit(75)
    return result
backups._read_restored = interrupted
backups.restore_backup(sys.argv[1], sys.argv[2])
'''
        result = subprocess.run(
            [sys.executable, '-B', '-c', program, self.backup, self.out], cwd=self.work,
            env={'PATH': os.environ['PATH'], 'HOME': str(self.work), 'TMPDIR': str(self.work),
                 'PYTHONPATH': str(ROOT), 'PYTHONNOUSERSITE': '1', 'PYTHONUTF8': '1'},
            capture_output=True, encoding='utf-8', timeout=20)
        self.assertEqual(result.returncode, 75, result.stderr)
        self.assertTrue(backups._restore_guard(self.out).is_file())
        self.assertTrue(all((self.out / name).is_file() for name in
                            (backups.RESTORE_MARKER, RECEIPT, RUNTIME, BUSINESS)))
        interrupted = snapshot(self.out)
        self.rejected()
        with self.assertRaisesRegex(ValueError, '数据恢复尚未完成'):
            Runtime(self.out)
        with self.assertRaisesRegex(InspectionError, '数据恢复尚未完成'):
            read_run(self.out, 't', 'idle', 'show')
        with self.assertRaises(backups.BackupError):
            backups.create_backup(self.out, self.work / 'incomplete.zip')
        fresh = self.work / 'new directory'
        backups.restore_backup(self.backup, fresh)
        self.assertTrue(self.verify(target=fresh)['valid'])
        self.assertEqual(snapshot(self.out), interrupted)

    def test_both_committed_wal_changes_survive_as_one_frozen_snapshot(self):
        data = self.work / 'active'
        archive = self.work / 'in-wal.zip'
        Runtime(data)
        with ExitStack() as stack:
            connections = []
            for name in backups.DATABASES:
                db = stack.enter_context(closing(sqlite3.connect(data / name)))
                connections.append(db)
                self.assertEqual(db.execute('PRAGMA journal_mode=WAL').fetchone(), ('wal',))
                db.execute('PRAGMA wal_autocheckpoint=0')
                db.execute('CREATE TABLE restore_probe(value TEXT)')
                db.execute('INSERT INTO restore_probe VALUES(?)', (name,))
                db.commit()
                self.assertGreater((data / (name + '-wal')).stat().st_size, 0)
            backups.create_backup(data, archive)
            for db in connections:
                db.execute("UPDATE restore_probe SET value='newer'")
                db.commit()
        backups.restore_backup(archive, self.out)
        self.assertTrue(self.verify(archive=archive)['valid'])
        for name in backups.DATABASES:
            with backups._connect(self.out / name) as db:
                self.assertEqual(db.execute('SELECT value FROM restore_probe').fetchall(), [(name,)])
            with backups._connect(data / name) as db:
                self.assertEqual(db.execute('SELECT value FROM restore_probe').fetchall(), [('newer',)])

    def assert_rolled_back(self):
        self.assertFalse(os.path.lexists(self.out))
        self.assertFalse(backups.restore_incomplete(self.out))
        self.assertEqual(list(self.work.iterdir()), [])

    def test_silent_copy_truncation_or_changed_byte_rolls_back_both_databases(self):
        original = shutil.copyfileobj
        for name in backups.DATABASES:
            for label, change in [('truncate', lambda b: b[:-1]), ('same-size', alter)]:
                with self.subTest(name=name, fault=label):
                    injected = []

                    def corrupt(source, target, *args, **kwargs):
                        if Path(source.name).name == name:
                            injected.append(name)
                            target.write(change(source.read()))
                            return
                        return original(source, target, *args, **kwargs)

                    with patch.object(shutil, 'copyfileobj', corrupt), self.assertRaises(FAULTS) as error:
                        backups.restore_backup(self.backup, self.out)
                    self.assertNotIn(SECRET, str(error.exception))
                    self.assertEqual(injected, [name])
                    self.assert_rolled_back()
        self.restore()
        self.assertTrue(self.verify()['valid'])

    def test_staging_corruption_cannot_become_the_reference_after_lease_cleanup(self):
        # Change a private JSON byte on write. SQLite integrity_check still
        # passes and clearing the expired lease will change this file's hash.
        original = Path.open
        injected = []

        @contextmanager
        def bad_write(stream):
            write = stream.write

            def changed(block):
                if SECRET.encode() in block and not injected:
                    injected.append(True)
                    block = alter(block)
                return write(block)

            with stream, patch.object(stream, 'write', changed):
                yield stream

        def open_file(path, mode='r', *args, **kwargs):
            stream = original(path, mode, *args, **kwargs)
            if mode == 'xb' and path.name == RUNTIME and path.parent != self.out:
                return bad_write(stream)
            return stream

        with patch.object(Path, 'open', open_file), self.assertRaises(FAULTS):
            backups.restore_backup(self.backup, self.out)
        self.assertEqual(injected, [True])
        self.assert_rolled_back()

    def test_silent_receipt_corruption_before_publish_rolls_back(self):
        # Replace one insignificant whitespace byte so that the receipt still
        # parses to the right object. The bytes actually written must match.
        original = os.fsync
        injected = []

        def corrupt(fd):
            if self.receipt.exists() and os.path.samestat(os.fstat(fd), self.receipt.stat()):
                raw = self.receipt.read_bytes()
                changed = raw.replace(b'\n', b'\t', 1)
                self.assertNotEqual(changed, raw)
                self.assertEqual(json.loads(raw), json.loads(changed))
                self.assertEqual(os.pwrite(fd, changed, 0), len(raw))
                injected.append(True)
            return original(fd)

        with patch.object(os, 'fsync', corrupt), self.assertRaises(FAULTS):
            backups.restore_backup(self.backup, self.out)
        self.assertEqual(injected, [True])
        self.assert_rolled_back()

    def test_failed_directory_sync_before_publish_rolls_back(self):
        original = backups._sync_directory
        failures = []

        def fail(path):
            if path == self.out and self.receipt.exists() and (path / backups.RESTORE_MARKER).exists():
                failures.append(True)
                raise OSError('directory sync failed')
            return original(path)

        with patch.object(backups, '_sync_directory', fail), self.assertRaises(FAULTS):
            backups.restore_backup(self.backup, self.out)
        self.assertEqual(failures, [True])
        self.assert_rolled_back()

    def test_failed_marker_retirement_keeps_completed_files_guarded(self):
        original = backups._sync_directory

        def fail(path):
            if path == self.out and self.receipt.exists() and not (path / backups.RESTORE_MARKER).exists():
                raise OSError('failed to sync marker removal')
            return original(path)

        with patch.object(backups, '_sync_directory', fail), self.assertRaises(FAULTS):
            backups.restore_backup(self.backup, self.out)
        self.assertTrue(backups._restore_guard(self.out).is_file())
        self.assertTrue(all((self.out / name).is_file() for name in (RUNTIME, BUSINESS, RECEIPT)))
        self.rejected()

    def run_cli(self, *args, timeout=30):
        before = snapshot(self.work)
        result = subprocess.run(
            [sys.executable, '-B', '-m', 'agent_framework', *args],
            cwd=self.work, env={'PATH': os.environ['PATH'], 'HOME': str(self.work), 'PYTHONPATH': str(ROOT),
                                'PYTHONNOUSERSITE': '1', 'PYTHONUTF8': '1'},
            capture_output=True, encoding='utf-8', timeout=timeout, check=False)
        self.assertEqual(snapshot(self.work), before)
        self.assertNotIn(SECRET, result.stdout + result.stderr)
        self.assertNotIn('Traceback', result.stderr)
        return result

    @unittest.skipUnless(hasattr(os, 'mkfifo'), 'platform has no named pipes')
    def test_archive_fifo_is_rejected_before_attempting_a_blocking_open(self):
        self.restore()
        fifo = self.work / 'pipe.zip'
        os.mkfifo(fifo, mode=0o600)
        for args in (('verify-backup', fifo), ('verify-restore', fifo, self.out),
                     ('restore-backup', fifo, self.work / 'unused')):
            with self.subTest(command=args[0]):
                failed = self.run_cli(*args, timeout=3)
                self.assertEqual(failed.returncode, 1)
                self.assertTrue(failed.stderr.strip())
                self.assertEqual(failed.stdout.strip(), '')

    def test_cli_returns_metadata_or_an_error_without_dumping_private_data(self):
        self.restore()
        ok = self.run_cli('verify-restore', self.backup, self.out)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(json.loads(ok.stdout), self.verify())
        self.receipt.write_text(SECRET, encoding='utf-8')
        failed = self.run_cli('verify-restore', self.backup, self.out)
        self.assertEqual(failed.returncode, 1)
        self.assertTrue(failed.stderr.strip())
        self.assertEqual(failed.stdout.strip(), '')


if __name__ == '__main__':
    unittest.main()
