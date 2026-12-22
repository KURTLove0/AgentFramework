"""Exercise queue switching across concurrent HTTP requests in a mock workspace."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
from threading import Event, Thread
import time
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application, WebServer


def exercise(base):
    headers = {}
    checks = []

    def check(label, ok):
        if not ok:
            raise AssertionError(label)
        checks.append(label)

    def api(path, payload=None, *, token=None):
        body = json.dumps(payload).encode() if payload is not None else None
        request = Request(base + path, body, {**headers, 'Content-Type': 'application/json'})
        if token is not None:
            request.add_header('X-Agent-Token', token)
        with urlopen(request, timeout=8) as response:
            return json.load(response)

    session = api('/api/session')
    headers.update({'X-Agent-Workspace': session['workspace']['id'], 'X-Agent-Token': session['csrf_token']})
    definition = api('/api/agent-definition-default?domain=general-assistant@1.0.0')['definition']
    agent = api('/api/agents', {'name': '排队调度验收', 'description': '核对交付内容', 'runtime': 'mock',
        'model': '', 'options': {}, 'prompt': '列出实际结果。', 'skills': [], 'mcp_servers': [],
        'revision': 0, 'definition': definition})
    task = api('/api/tasks', {'goal': '核对交付清单', 'request_id': str(uuid4()),
        'agent_id': agent['id'], 'agent_revision': agent['revision']})['run']['run_id']
    path = '/api/tasks/' + task
    queue = path + '/queue'

    def settled(count):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            conversation = api(path)['conversation']
            if (len(conversation['turns']) == count and not conversation['active'] and
                    all(t['status'] == 'SUCCEEDED' for t in conversation['turns'])):
                return conversation
            time.sleep(.05)
        raise TimeoutError('mock task failed to settle')

    original = settled(1)
    for url in (queue, path):
        try:
            api(url, token='old-session')
        except HTTPError as error:
            check('失效会话不能读取' + ('队列消息' if url == queue else '同步所需的对话'), error.code == 403)
        else:
            raise AssertionError('stale token accepted')

    # Hold only the history builder. Both HTTP handlers, all DB transactions
    # and the normal background scheduler keep running.
    entered, release = Event(), Event()
    history = TaskConversations.history

    def wait_for_pause(service, root, rows, number):
        if root['run_id'] == task and number == 2:
            entered.set()
            if not release.wait(20):
                raise TimeoutError('queue preparation was not released')
        return history(service, root, rows, number)

    with patch.object(TaskConversations, 'history', wait_for_pause), ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(api, path + '/messages', {'request_id': str(uuid4()), 'content': '核对责任人',
                                                       'revision': original['revision']})
        try:
            check('第一条追问进入执行准备', entered.wait(8))
            state = api(queue)
            check('准备期间仍能从第二个连接检查队列', len(state['queued']) == 1 and not pending.done())
            pause = {'revision': state['revision'], 'paused': True, 'request_id': str(uuid4())}
            held = api(queue, pause)
            check('暂停在准备结束之前保存', held['paused'] and held['queued'] == state['queued'] and not pending.done())
            check('其他连接可在准备期间核对原回执', held == api(queue + '/' + pause['request_id']))
        finally:
            release.set()
        received = pending.result(timeout=10)['conversation']
    child = state['queued'][0]['run_id']
    check('晚到的准备结果没有创建运行记录', received['status'] == 'QUEUE_PAUSED' and
          received['turns'][1]['checkpoint_version'] is None and received['turns'][1]['run_id'] == child)
    edited = '先核对华东仓责任人'
    api(path + '/messages/2/edit', {'revision': 0, 'content': edited, 'request_id': str(uuid4())})
    revised = api(queue)
    check('暂停期间仍可改正这条消息', revised['queued'][0]['content'] == edited and revised['paused'])
    resume = {'revision': revised['revision'], 'paused': False, 'request_id': str(uuid4())}
    receipt = api(queue, resume)['receipt']
    final = settled(2)
    check('恢复后同一轮次使用修订版本完成', final['turns'][1]['run_id'] == child and
          final['turns'][1]['content'] == edited and final['turns'][0]['reply'] == original['turns'][0]['reply'])
    check('重放恢复请求没有新增轮次', api(queue, resume)['receipt'] == receipt and settled(2) == final)
    check('重放更早的暂停回执没有重新暂停', not api(queue, pause)['paused'] and api(queue)['queued'] == [])
    return checks


def main():
    with tempfile.TemporaryDirectory(prefix='queue-http-') as directory:
        app = Application(Path(directory), 'queue-delivery', principal='queue-check')
        try:
            with WebServer(('127.0.0.1', 0), app) as server:
                thread = Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    checks = exercise('http://127.0.0.1:' + str(server.server_port))
                finally:
                    server.shutdown()
                    thread.join()
        finally:
            app.close()
    print(json.dumps({'checks': checks}, ensure_ascii=False))


if __name__ == '__main__':
    main()
