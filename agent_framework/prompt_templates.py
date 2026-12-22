"""Personal text snippets. Only an explicit save changes the catalog."""
import re
import time

from .runtime_config import ConfigConflict
from .workspaces import assert_workspace_active


_ID = re.compile(r'pt-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
_MAX_REVISION = 2**53 - 1
_LIMIT = 60


def _scope(app):
    return app.tenant, app.workspace['id'], app.principal


def catalog(app):
    scope = _scope(app)
    with app.control_store.read_snapshot() as db:
        assert_workspace_active(db, *scope[:2])
        rows = db.execute('''SELECT id,revision,title,body,updated_at FROM prompt_templates
            WHERE tenant=? AND workspace=? AND principal=? AND title IS NOT NULL
            ORDER BY updated_at DESC,id''', scope)
        return {'items': [dict(row) for row in rows]}


def _validate(data):
    if (not isinstance(data, dict) or not isinstance(data.get('id'), str)
            or not _ID.fullmatch(data['id']) or type(data.get('revision')) is not int
            or not 0 <= data['revision'] < _MAX_REVISION):
        raise ValueError('请提供常用指令编号和当前版本')
    if set(data) == {'id', 'revision', 'delete'} and data['delete'] is True and data['revision']:
        return None, None
    if set(data) != {'id', 'revision', 'title', 'body'}:
        raise ValueError('保存或删除常用指令的参数无效')
    title, body = data['title'], data['body']
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 60:
        raise ValueError('请填写指令名称，最多 60 个字符')
    if not isinstance(body, str) or not body.strip() or len(body) > 16000:
        raise ValueError('请填写指令正文，最多 16000 个字符')
    try:
        title.encode('utf-8')
        body.encode('utf-8')
    except UnicodeEncodeError:
        raise ValueError('指令包含无效字符，请检查后重试') from None
    return title.strip(), body


def _receipt(row):
    if row['title'] is None:
        return {'item': {'id': row['id'], 'revision': row['revision'], 'deleted': True}}
    return {'item': dict(row)}


def update(app, data):
    title, body = _validate(data)
    scope = _scope(app)
    identity, revision = data['id'], data['revision']
    with app.control_store.transaction() as db:
        assert_workspace_active(db, *scope[:2])
        current = db.execute('''SELECT id,revision,title,body,updated_at FROM prompt_templates
            WHERE tenant=? AND workspace=? AND principal=? AND id=?''', (*scope, identity)).fetchone()
        # A lost response can be retried only while the exact result is current.
        # Keep the version after deletion so a late create cannot resurrect it.
        if (current and current['revision'] == revision + 1
                and (current['title'], current['body']) == (title, body)):
            return _receipt(current)
        if current and current['title'] is None:
            raise ConfigConflict('这条常用指令已删除，请重新读取列表')
        if revision != (current['revision'] if current else 0):
            raise ConfigConflict('常用指令已变化，请重新读取并核对当前版本')
        if title is not None:
            if db.execute('''SELECT 1 FROM prompt_templates
                    WHERE tenant=? AND workspace=? AND principal=? AND title=? AND id<>?''',
                    (*scope, title, identity)).fetchone():
                raise ValueError('已有同名指令，请换一个名称')
            if not current and db.execute('''SELECT COUNT(*) FROM prompt_templates
                    WHERE tenant=? AND workspace=? AND principal=? AND title IS NOT NULL''',
                    scope).fetchone()[0] >= _LIMIT:
                raise ValueError(f'当前空间最多保存 {_LIMIT} 条常用指令，请先删除不再需要的指令')
        updated = time.time()
        db.execute('''INSERT INTO prompt_templates
            (tenant,workspace,principal,id,revision,updated_at,title,body)
            VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(tenant,workspace,principal,id)
            DO UPDATE SET revision=excluded.revision,updated_at=excluded.updated_at,
                title=excluded.title,body=excluded.body''',
            (*scope, identity, revision + 1, updated, title, body))
        return _receipt({'id': identity, 'revision': revision + 1, 'title': title,
                         'body': body, 'updated_at': updated})
