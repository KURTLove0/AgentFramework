"""Paired SQLite snapshots and verified, non-overwriting maintenance restores."""
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import tempfile
import time
import zipfile
import zlib

from . import __version__
from .backup_inventory import inventory
from .file_durability import sync_directory as _sync_directory
from .store import ClosingConnection
from .structured import parse_json


DATABASES = ('runtime.sqlite3', 'mock-business.sqlite3')
FORMAT = 'agent-framework-core-data'
RESTORE_MARKER = '.restore-in-progress'
RECEIPT = 'restore-receipt.json'
MAX_DATABASE_BYTES = 512 * 1024 * 1024
MAX_MANIFEST_BYTES = 16384
WORKSPACE_PREVIEW_LIMIT = 100
CHUNK = 1024 * 1024
LEASE_TABLES = ('runs', 'workflow_runs', 'workspace_daily_plans')
ASSET_SEARCH_SCHEMA = 'createvirtualtableasset_searchusingfts5(tenantunindexed,idunindexed,versionunindexed,terms)'
REQUIRED = {
    'runtime.sqlite3': {'runs': {'tenant_id', 'id', 'state', 'owner', 'epoch', 'lease_until'},
                       'events': {'tenant_id', 'run_id', 'seq', 'kind', 'data'},
                       'actions': {'tenant_id', 'run_id', 'logical_id', 'status', 'data'},
                       'outbox': {'tenant_id', 'run_id', 'logical_id', 'status'}},
    'mock-business.sqlite3': {'changes': {'tenant', 'project', 'id', 'data'},
                             'drafts': {'tenant', 'project', 'key', 'data'},
                             'calls': {'tenant', 'run', 'tool', 'count'}},
}


class BackupError(ValueError):
    pass


def _utc():
    return datetime.now(timezone.utc).isoformat()


def _sha256(path):
    value = hashlib.sha256()
    with Path(path).open('rb') as source:
        while block := source.read(CHUNK):
            value.update(block)
    return value.hexdigest()


def _restore_guard(directory):
    directory = Path(directory).resolve()
    identity = hashlib.sha256(str(directory).encode('utf-8')).hexdigest()
    return directory.parent / ('.agent-restore-' + identity + '.in-progress')


def restore_incomplete(directory):
    directory = Path(directory).resolve()
    return any(path.exists() or path.is_symlink() for path in (directory / RESTORE_MARKER, _restore_guard(directory)))


def _connect(path, mode='ro', timeout=2):
    connection = sqlite3.connect(Path(path).as_uri() + '?mode=' + mode, uri=True, timeout=timeout, factory=ClosingConnection)
    connection.execute('PRAGMA trusted_schema=OFF')
    return connection


def _check_database(path, name):
    with _connect(path) as db:
        result = db.execute('PRAGMA integrity_check').fetchall()
        if result != [('ok',)]:
            raise BackupError(name + ' 完整性检查未通过')
        structures = db.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall()
        for kind, table, sql in structures:
            virtual = bool(re.match(r'CREATE\s+VIRTUAL\s+TABLE', sql or '', re.I))
            known_search = (name == 'runtime.sqlite3' and table == 'asset_search'
                            and re.sub(r'\s+', '', sql or '').lower() == ASSET_SEARCH_SCHEMA)
            if kind in ('trigger', 'view') or (virtual and not known_search):
                raise BackupError(name + ' 包含不支持的数据库结构')
        tables = {table for kind, table, _ in structures if kind == 'table'}
        required_tables = dict(REQUIRED[name])
        if name == 'runtime.sqlite3':
            required_tables.update({table: {'owner', 'lease_until'} for table in LEASE_TABLES[1:] if table in tables})
            if 'workflow_chat_requests' in tables:required_tables['workflow_chat_requests']={'owner','lease_until','state'}
            if 'learning_proposals' in tables:required_tables['learning_proposals']={'status','data'}
        for table, required in required_tables.items():
            if table not in tables:
                raise BackupError(name + ' 缺少必需的数据表：' + table)
            columns = {row[1] for row in db.execute('PRAGMA table_info(' + table + ')')}
            if not required <= columns:
                raise BackupError(name + ' 数据结构不兼容：' + table)


def _ensure_idle(db):
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if 'learning_proposals' in tables:
        from .learning_generation import DEADLINE_SQL
        if db.execute("SELECT 1 FROM learning_proposals WHERE status='GENERATING' AND "+DEADLINE_SQL+">? LIMIT 1",(time.time(),)).fetchone():
            raise BackupError('仍有复盘或本体正在生成，请等待结束后备份')
    if 'workflow_chat_requests' in tables and db.execute("SELECT 1 FROM workflow_chat_requests WHERE state='RUNNING' AND lease_until>? LIMIT 1",(time.time(),)).fetchone():
        raise BackupError('仍有流程设计请求正在处理，请等待结束后备份')
    for table in LEASE_TABLES:
        if table in tables and db.execute('SELECT 1 FROM ' + table + ' WHERE owner IS NOT NULL AND lease_until>? LIMIT 1', (time.time(),)).fetchone():
            raise BackupError('仍有任务或流程正在执行，请等待结束后备份')


@contextmanager
def _snapshots(data_dir, timeout):
    if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 < timeout <= 30:
        raise BackupError('备份等待时间须为 0–30 秒之间的正数')
    root = Path(data_dir).expanduser().resolve()
    if restore_incomplete(root):
        raise BackupError('数据恢复尚未完成，请先将备份恢复到新的目录')
    for name in DATABASES:
        path = root / name
        if path.is_symlink() or not path.is_file():
            raise BackupError('数据目录须包含两个完整的普通数据库文件，缺少：' + name)
        if path.stat().st_size > MAX_DATABASE_BYTES:
            raise BackupError('单个数据库超过备份大小上限（512 MiB）')
    with tempfile.TemporaryDirectory(prefix='agent-backup-snapshot-') as temporary:
        staging = Path(temporary)
        try:
            with ExitStack() as guards:
                connections = []
                for name in DATABASES:
                    connection = _connect(root / name, 'rw', timeout)
                    guards.callback(connection.close)
                    connection.execute('BEGIN IMMEDIATE')
                    connections.append(connection)
                _ensure_idle(connections[0])
                # Holding both write reservations gives the two copies one common
                # durable state, including committed WAL records and in-flight intents.
                for name in DATABASES:
                    target = staging / name
                    with target.open('xb'):
                        os.chmod(target, 0o600)
                    with _connect(root / name) as source, sqlite3.connect(target, factory=ClosingConnection) as copy:
                        source.backup(copy)
                        copy.execute('PRAGMA journal_mode=DELETE')
                # Closing the reservation connections rolls back the empty guards.
            for name in DATABASES:
                if (staging / name).stat().st_size > MAX_DATABASE_BYTES:
                    raise BackupError('单个数据库超过备份大小上限（512 MiB）')
                _check_database(staging / name, name)
        except sqlite3.Error as exc:
            raise BackupError('数据库不可用或正在写入，请稍后重试或停止服务后备份') from exc
        yield staging


def _new_target(path):
    requested = Path(path).expanduser().absolute()
    if os.path.lexists(requested):
        raise BackupError('目标已存在，不会覆盖：' + str(requested))
    target = requested.resolve()
    if not target.parent.is_dir():
        raise BackupError('目标的上级目录不存在：' + str(target.parent))
    return target


def create_backup(data_dir, destination, *, timeout=2):
    destination = _new_target(destination)
    _sync_directory(destination.parent)
    with _snapshots(data_dir, timeout) as staging:
        manifest = {'format': FORMAT, 'format_version': 1, 'application_version': __version__,
                    'created_at': _utc(), 'files': {name: {'size': (staging / name).stat().st_size,
                                                         'sha256': _sha256(staging / name)} for name in DATABASES}}
        with tempfile.NamedTemporaryFile(prefix='.agent-backup-', suffix='.tmp', dir=destination.parent, delete=False) as temporary:
            temporary_path = Path(temporary.name)
        published = False
        try:
            with zipfile.ZipFile(temporary_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
                archive.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2))
                for name in DATABASES:
                    archive.write(staging / name, name)
            verify_backup(temporary_path)
            with temporary_path.open('rb') as completed:
                os.fsync(completed.fileno())
            # An exclusive hard link publishes the finished archive without a
            # check/replace race that could overwrite somebody else's file.
            os.link(temporary_path, destination)
            published = True
            temporary_path.unlink()
            _sync_directory(destination.parent)
        except FileExistsError as exc:
            raise BackupError('目标已存在，不会覆盖：' + str(destination)) from exc
        except OSError as exc:
            if published:
                raise BackupError('备份文件已生成，但未能确认发布完成；请校验现有文件，并使用新文件名重试：' + str(destination)) from exc
            raise
        finally:
            temporary_path.unlink(missing_ok=True)
    return {'backup': str(destination), 'valid': True, 'scope': 'all-local-core-data', **manifest}


def _manifest(value):
    fields = {'format', 'format_version', 'application_version', 'created_at', 'files'}
    if not isinstance(value, dict) or set(value) != fields or value['format'] != FORMAT:
        raise BackupError('文件不是受支持的 Agent Framework 核心数据备份')
    if type(value['format_version']) is not int or value['format_version'] != 1:
        raise BackupError('备份格式版本不受支持')
    version = value['application_version']
    if not isinstance(version, str) or not re.fullmatch(r'[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}', version):
        raise BackupError('备份中的应用版本无效')
    if tuple(map(int, version.split('.'))) > tuple(map(int, __version__.split('.'))):
        raise BackupError('备份来自更新版本，请先升级应用再恢复')
    try:
        if not isinstance(value['created_at'], str) or datetime.fromisoformat(value['created_at']).utcoffset() is None:
            raise ValueError()
    except (ValueError, OverflowError):
        raise BackupError('备份时间无效') from None
    files = value['files']
    if not isinstance(files, dict) or set(files) != set(DATABASES):
        raise BackupError('备份必须包含配对的运行库和模拟业务库')
    for description in files.values():
        if (not isinstance(description, dict) or set(description) != {'size', 'sha256'}
                or type(description['size']) is not int or not 0 < description['size'] <= MAX_DATABASE_BYTES
                or not isinstance(description['sha256'], str) or not re.fullmatch('[0-9a-f]{64}', description['sha256'])):
            raise BackupError('备份文件清单无效或超过大小上限')
    return value


@contextmanager
def _open_archive(backup):
    if not isinstance(backup, (str, os.PathLike)):
        # A caller-provided seekable stream remains owned by its caller.
        yield backup
        return
    path = Path(backup).expanduser()
    if not stat.S_ISREG(path.stat().st_mode):
        raise BackupError('请选择普通的备份 ZIP 文件')
    with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0)), 'rb') as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise BackupError('请选择普通的备份 ZIP 文件')
        yield source


@contextmanager
def _validated(backup):
    with tempfile.TemporaryDirectory(prefix='agent-backup-verify-') as temporary:
        staging = Path(temporary)
        try:
            with _open_archive(backup) as stream, zipfile.ZipFile(stream) as archive:
                members = archive.infolist()
                if len(members) != 3 or {item.filename for item in members} != {'manifest.json', *DATABASES}:
                    raise BackupError('备份包含重复、缺失或不支持的文件')
                for item in members:
                    mode = (item.external_attr >> 16) & 0o170000
                    if item.is_dir() or mode not in (0, 0o100000) or item.flag_bits & 1 or item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                        raise BackupError('备份包含不支持的文件类型或加密内容')
                    limit = MAX_MANIFEST_BYTES if item.filename == 'manifest.json' else MAX_DATABASE_BYTES
                    if not 0 < item.file_size <= limit:
                        raise BackupError('备份文件超过大小上限')
                manifest = _manifest(parse_json(archive.read('manifest.json').decode('utf-8')))
                for name in DATABASES:
                    description = manifest['files'][name]
                    if archive.getinfo(name).file_size != description['size']:
                        raise BackupError(name + ' 大小与清单不一致')
                    size = 0
                    with archive.open(name) as source, (staging / name).open('xb') as target:
                        os.fchmod(target.fileno(), 0o600)
                        while block := source.read(CHUNK):
                            size += len(block)
                            if size > description['size']:
                                raise BackupError(name + ' 解压大小超过清单')
                            target.write(block)
                    # Verify what actually reached disk before SQLite can modify
                    # the staged image to retire old process leases.
                    if size != description['size'] or _sha256(staging / name) != description['sha256']:
                        raise BackupError(name + ' 校验不匹配，备份可能已损坏')
                    _check_database(staging / name, name)
        except BackupError:
            raise
        except (zipfile.BadZipFile, zlib.error, sqlite3.Error, UnicodeError, RuntimeError, EOFError, ValueError, RecursionError) as exc:
            raise BackupError('备份损坏、不可读取或数据库无效') from exc
        yield manifest, staging


def _contents(staging,workspace_offset):
    """Describe only the validated snapshot, without loading an application."""
    counts={}
    with _connect(staging/'runtime.sqlite3') as db:
        tables={row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        # Count stored records, including archived/deleted history. Execution
        # records and registered conversations are intentionally distinct.
        for key,table in (('execution_records','runs'),('conversations','task_conversations'),
                          ('agents','agent_profiles'),('workspaces','workspaces'),
                          ('workflows','workflows'),('workflow_runs','workflow_runs'),
                          ('shelved_tasks','task_shelf'),
                          ('runtime_configurations','runtime_configuration')):
            counts[key]=db.execute('SELECT COUNT(*) FROM '+table).fetchone()[0] if table in tables else 0
        counts['saved_task_drafts']=(db.execute("SELECT COUNT(*) FROM task_drafts WHERE json_type(data)='object'").fetchone()[0]
                                    if 'task_drafts' in tables else 0)
        items=[]
        if 'workspaces' in tables:
            rows=db.execute('''SELECT tenant,id,project,json_extract(data,'$.name'),deleted
                FROM workspaces ORDER BY tenant,id LIMIT ? OFFSET ?''',(WORKSPACE_PREVIEW_LIMIT,workspace_offset)).fetchall()
            for tenant,identity,project,name,deleted in rows:
                items.append({'tenant':tenant,'id':identity,'project_id':project,'name':name,'deleted':bool(deleted)})
        personal = inventory(db, items)
    with _connect(staging/'mock-business.sqlite3') as db:
        counts['business_drafts']=db.execute('SELECT COUNT(*) FROM drafts').fetchone()[0]
    next_offset=workspace_offset+len(items)
    more=next_offset<counts['workspaces']
    return {'version':1,'counts':counts,'inventory':personal,'workspaces':{'total':counts['workspaces'],'offset':workspace_offset,
        'limit':WORKSPACE_PREVIEW_LIMIT,'has_more':more,'next_offset':next_offset if more else None,'items':items}}


def verify_backup(backup,*,workspace_offset=0):
    if type(workspace_offset) is not int or not 0<=workspace_offset<=9223372036854775807:
        raise BackupError('工作空间起始位置须为有效的非负整数')
    with _validated(backup) as (manifest, staging):
        try:contents=_contents(staging,workspace_offset)
        except sqlite3.Error as exc:
            raise BackupError('备份内容摘要无法读取，数据库结构或记录不兼容') from exc
        return {'valid': True, 'scope': 'all-local-core-data', **manifest,'contents':contents}


def _clear_leases(path):
    cleared = {}
    with sqlite3.connect(path, factory=ClosingConnection) as db:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if 'workflow_chat_requests' in tables:
            cleared['workflow_chat_requests']=db.execute("UPDATE workflow_chat_requests SET owner='',lease_until=0 WHERE state='RUNNING'").rowcount
        if 'learning_proposals' in tables:
            cleared['learning_proposals']=db.execute("UPDATE learning_proposals SET data=json_set(data,'$.generation_claim.owner','','$.generation_claim.expires_at',0) WHERE status='GENERATING'").rowcount
        for table in LEASE_TABLES:
            if table in tables:
                extra = ',epoch=epoch+1' if table == 'runs' else ''
                count = db.execute('UPDATE ' + table + ' SET owner=NULL,lease_until=0' + extra +
                                   ' WHERE owner IS NOT NULL OR lease_until!=0').rowcount
                cleared[table] = count
    return cleared


def _prepare_restore(manifest, staging):
    """Rebuild the expected bytes from the ZIP, never from a target receipt."""
    runtime = staging / 'runtime.sqlite3'
    try:
        cleared = _clear_leases(runtime)
        files = manifest['files'].copy()
        if any(cleared.values()):
            _check_database(runtime, runtime.name)
            files[runtime.name] = {'size': runtime.stat().st_size, 'sha256': _sha256(runtime)}
    except sqlite3.Error as exc:
        raise BackupError('恢复准备失败，无法清理旧进程占用状态') from exc
    return {'backup_created_at': manifest['created_at'], 'source_version': manifest['application_version'],
            'leases_cleared': cleared, 'verification_version': 1, 'source_files': manifest['files'], 'files': files}


def _identity(info):
    return info.st_dev, info.st_ino


def _stamp(info):
    # atime can change simply by reading the file.
    return _identity(info), info.st_mode, info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _check_receipt(raw, expected):
    try:
        receipt = parse_json(raw.decode('utf-8'))
        timestamp = receipt['restored_at']
        if not isinstance(timestamp, str) or datetime.fromisoformat(timestamp).utcoffset() is None:
            raise ValueError()
        # A pre-verification receipt only recorded four fields. Still compare
        # both databases against a freshly normalized copy of the original ZIP.
        legacy = 'verification_version' not in receipt
        fields = ('backup_created_at', 'source_version', 'leases_cleared') if legacy else expected
        reference = {key: expected[key] for key in fields}
        reference['restored_at'] = timestamp
        # Plain dict equality would accept True or 1.0 for the integer 1.
        if json.dumps(receipt, sort_keys=True, allow_nan=False) != json.dumps(reference, sort_keys=True):
            raise ValueError()
    except (KeyError, TypeError, ValueError, OverflowError, RecursionError) as exc:
        raise BackupError('恢复回执无效或与备份不符，请确认所用的备份和目录') from exc
    return {'legacy_receipt': legacy, 'restored_at': timestamp}


def _read_restored(path, info, expected):
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise BackupError(path.name + ' 须为独立的普通文件')
    receipt = path.name == RECEIPT
    if receipt:
        if not 0 < info.st_size <= MAX_MANIFEST_BYTES:
            raise BackupError('恢复回执大小无效')
    elif info.st_size != expected['files'][path.name]['size']:
        raise BackupError(path.name + ' 大小已变化，请在首次启动前核验恢复目录')
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    with os.fdopen(os.open(path, flags), 'rb') as source:
        if _stamp(os.fstat(source.fileno())) != _stamp(info):
            raise BackupError('核验期间恢复文件发生变化')
        if receipt:
            raw = source.read(MAX_MANIFEST_BYTES + 1)
        else:
            digest = hashlib.sha256()
            size = 0
            while block := source.read(CHUNK):
                size += len(block)
                if size > info.st_size:
                    raise BackupError('核验期间恢复文件变大')
                digest.update(block)
            if size != info.st_size or digest.hexdigest() != expected['files'][path.name]['sha256']:
                raise BackupError(path.name + ' 与恢复时的预期内容不符，正常启动也会写入数据，请另选新目录恢复后核验')
        if _stamp(os.fstat(source.fileno())) != _stamp(info):
            raise BackupError('核验期间恢复文件发生变化')
    if receipt:
        return raw


def _check_sidecars(directory):
    for name in DATABASES:
        for suffix in ('-wal', '-shm', '-journal'):
            try:
                (directory / (name + suffix)).lstat()
            except FileNotFoundError:
                continue
            raise BackupError('恢复目录存在 SQLite 日志或共享内存文件，请保留现场并在新目录首次启动前核验')


def _readback(directory, expected, *, created=(), directory_id=None):
    # Never open SQLite on the destination. Even a read-only connection can
    # create shared memory files or incorporate an unrelated journal.
    base = directory.lstat()
    if not stat.S_ISDIR(base.st_mode) or (directory_id and _identity(base) != directory_id):
        raise BackupError('请使用原恢复目录，不能使用链接或替换后的目录')
    if not created and restore_incomplete(directory):
        raise BackupError('恢复尚未完成，请勿启动此目录')
    _check_sidecars(directory)
    paths = {directory / name: (directory / name).lstat() for name in (*DATABASES, RECEIPT)}
    for path, identity in created:
        if path not in paths:
            paths[path] = path.lstat()
        if _identity(paths[path]) != identity:
            raise BackupError('恢复期间文件被替换')
    raw = _read_restored(directory / RECEIPT, paths[directory / RECEIPT], expected)
    if created:
        if raw != _encode_receipt(expected):
            raise BackupError('恢复回执写入后核验失败')
        result = {}
    else:
        result = _check_receipt(raw, expected)
    for name in DATABASES:
        _read_restored(directory / name, paths[directory / name], expected)
    _check_sidecars(directory)
    if not created and restore_incomplete(directory):
        raise BackupError('恢复尚未完成，请勿启动此目录')
    if (_stamp(directory.lstat()) != _stamp(base)
            or any(_stamp(path.lstat()) != _stamp(info) for path, info in paths.items())):
        raise BackupError('核验期间恢复目录或文件发生变化')
    return result


def _encode_receipt(receipt):
    return json.dumps(receipt, ensure_ascii=False, indent=2).encode('utf-8')


def verify_restore(backup, destination):
    """Compare an unopened restore with its original archive, without repairing either."""
    directory = Path(destination).expanduser().absolute()
    with _validated(backup) as (manifest, staging):
        expected = _prepare_restore(manifest, staging)
        checked = _readback(directory, expected)
    return {'directory': str(directory), 'valid': True, 'scope': 'all-local-core-data', **expected, **checked}


def _unlink_created(path, inode):
    try:
        current = path.lstat()
    except FileNotFoundError:
        return True
    if _identity(current) != inode:
        return False
    path.unlink()
    return True


def _rollback_restore(destination, created, directory_inode):
    if not created:
        return
    if directory_inode is not None:
        try:
            current = destination.lstat()
        except FileNotFoundError:
            current = None
        if current is not None:
            if _identity(current) != directory_inode:
                return  # A replacement directory is not ours to clean.
            for path, inode in reversed(created[1:]):
                if not _unlink_created(path, inode):
                    return  # Keep the guard if an owned file was replaced.
            _sync_directory(destination)
            destination.rmdir()  # Unrelated files also keep the path guarded.
        _sync_directory(destination.parent)
    # Retire the guard only after the removal of partial data is durable.
    if _unlink_created(*created[0]):
        _sync_directory(destination.parent)


def restore_backup(backup, destination):
    destination = _new_target(destination)
    created = []
    data_durable = False
    directory_inode = None
    with _validated(backup) as (manifest, staging):
        receipt = _prepare_restore(manifest, staging)
        # Validation finishes before the destination is created; mkdir and each
        # file creation are exclusive, so an existing workspace is never replaced.
        try:
            guard = _restore_guard(destination)
            try:
                with guard.open('xb') as target:
                    created.append((guard, _identity(os.fstat(target.fileno()))))
                    os.fchmod(target.fileno(), 0o600)
                    target.write(b'Restore has reserved this data-directory path.\n')
                    target.flush()
                    os.fsync(target.fileno())
            except FileExistsError as exc:
                raise BackupError('此目标已有未完成的恢复，请选择新的数据目录') from exc
            _sync_directory(destination.parent)
            destination.mkdir(mode=0o700)
            directory_inode = _identity(destination.lstat())
            marker = destination / RESTORE_MARKER
            with marker.open('xb') as target:
                created.append((marker, _identity(os.fstat(target.fileno()))))
                os.fchmod(target.fileno(), 0o600)
                target.write(b'Restore is incomplete until this marker is removed.\n')
                target.flush()
                os.fsync(target.fileno())
            _sync_directory(destination)
            for name in DATABASES:
                with (staging / name).open('rb') as source, (destination / name).open('xb') as target:
                    created.append((destination / name, _identity(os.fstat(target.fileno()))))
                    os.fchmod(target.fileno(), 0o600)
                    shutil.copyfileobj(source, target, CHUNK)
                    target.flush()
                    os.fsync(target.fileno())
            receipt['restored_at'] = _utc()
            with (destination / RECEIPT).open('xb') as target:
                created.append((destination / RECEIPT, _identity(os.fstat(target.fileno()))))
                os.fchmod(target.fileno(), 0o600)
                target.write(_encode_receipt(receipt))
                target.flush()
                os.fsync(target.fileno())
            _sync_directory(destination)
            _sync_directory(destination.parent)
            _readback(destination, receipt, created=created, directory_id=directory_inode)
            # After this boundary, a reader may observe a completed restore.
            # Errors during marker retirement must never delete these databases.
            data_durable = True
            marker.unlink()
            _sync_directory(destination)
            guard.unlink()
            _sync_directory(destination.parent)
        except BaseException:
            if not data_durable:
                try:
                    _rollback_restore(destination, created, directory_inode)
                except OSError:
                    pass  # A failed rollback keeps the durable path guard.
            raise
    return {'directory': str(destination), 'valid': True, 'scope': 'all-local-core-data', **receipt}
