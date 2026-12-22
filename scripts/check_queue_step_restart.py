"""Verify abrupt exit at both sides of the single-message transaction.

Run in the installed environment. Only a child of this fixture exits abruptly,
and the sole database it sees is the private mock directory created below.
"""
from contextlib import closing
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

from agent_framework import task_queue
from agent_framework.definitions import default_definition
from agent_framework.task_conversations import TaskConversations
from agent_framework.web import Application

CHILD = """
import json, os, sys
from agent_framework import task_queue
from agent_framework.store import Store
from agent_framework.web import Application

task, body, phase = json.load(sys.stdin)
app = Application('data')
if phase == 'prepared':
    event = Store.event
    def interrupt(db, tenant, run, kind, data):
        event(db, tenant, run, kind, data)
        if kind == 'conversation.queue_stepped' and run == task and data['request_id'] == body['request_id']:
            os._exit(72)
    Store.event = staticmethod(interrupt)
elif phase == 'accepted':
    def interrupt(run_id, *, automatic):
        if automatic and run_id == body['run_id']:
            os._exit(73)
        raise AssertionError('unexpected scheduling')
    app.schedule = interrupt
else:
    raise ValueError(phase)
task_queue.step(app, task, body)
raise AssertionError('did not interrupt the selected phase')
"""


def exercise(directory):
    checks = []

    def check(label, ok):
        if not ok:
            raise AssertionError(label)
        checks.append(label)

    def message(text, revision):
        return {'request_id': str(uuid4()), 'content': text, 'revision': revision}

    with closing(Application(directory / 'data')) as app:
        agent = app.save_agent({'name': '交付核对员', 'description': '模拟交付', 'runtime': 'mock',
            'model': '', 'options': {}, 'prompt': '列出交付清单', 'skills': [], 'mcp_servers': [],
            'revision': 0, 'definition': default_definition(domain_ref='general-assistant@1.0.0')})
        task = app.start_task({'goal': '列出发运批次', 'agent_id': agent['id'],
            'agent_revision': agent['revision'], 'request_id': str(uuid4())}, start=False)['run']['run_id']
        service = TaskConversations(app)
        check('原任务已经完成', app.runtime().run(task, app.tenant)['status'] == 'SUCCEEDED')
        service.register(service.root(task))
        task_queue.update(app, task, {'revision': 1, 'paused': True, 'request_id': str(uuid4())})
        service.append(task, message('只核对第一批', 2))
        service.append(task, message('下一批需另行确认', 3))
        before = task_queue.read(app, task)
        check('两条追问已暂停', before['paused'] and len(before['queued']) == 2)
        head, later = before['queued']
        body = {k: head[k] for k in ('number', 'run_id', 'edit_revision')}
        body.update(request_id=str(uuid4()), revision=before['revision'])

    def interrupt(phase, code):
        run = subprocess.run([sys.executable, '-I', '-c', CHILD], cwd=directory,
            input=json.dumps([task, body, phase]), capture_output=True, text=True, timeout=20)
        if run.returncode != code:
            raise AssertionError(f'{phase} returned {run.returncode} {run.stderr[-900:]}')

    def events(app):
        return [e for e in app.control_store.events(app.tenant, task) if e['kind'] == 'conversation.queue_stepped']

    interrupt('prepared', 72)
    with closing(Application(directory / 'data')) as app:
        TaskConversations.tick(app)
        check('提交前进程退出，重启后没有回执且原队列完全相同',
              task_queue.read_step(app, task, body['request_id']) == before)
        check('事务内已写入的受理事件一并回滚', not events(app))
        conversation = TaskConversations(app).view(task)
        check('两条消息都没有执行记录，后台轮询没有启动它们',
              conversation['status'] == 'QUEUE_PAUSED' and not conversation['active'] and
              all(t['checkpoint_version'] is None for t in conversation['turns'][1:]))

    # Retry the very same ID and lose the process again, now after commit.
    interrupt('accepted', 73)
    with closing(Application(directory / 'data')) as app:
        accepted = task_queue.read_step(app, task, body['request_id'])
        check('提交后进程退出，重启可查到唯一回执，仍暂停其余消息',
              accepted['receipt'] == {**body, 'revision': body['revision'] + 1} and
              accepted['paused'] and accepted['queued'] == [later] and len(events(app)) == 1)
        check('退出时已创建原队首的运行，尚未启动',
              app.control_store.load(app.tenant, head['run_id'])['status'] == 'CREATED')
        app.start_conversation_dispatcher()
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            conversation = TaskConversations(app).view(task)
            if conversation['status'] == 'QUEUE_PAUSED' and not conversation['active']:
                break
            time.sleep(.05)
        turns = conversation['turns']
        check('普通后台恢复只完成原先受理的消息', len(turns) == 3 and
              [t['status'] for t in turns] == ['SUCCEEDED', 'SUCCEEDED', 'QUEUED'] and
              turns[1]['run_id'] == head['run_id'] and turns[1]['reply'] and turns[2]['checkpoint_version'] is None)
        check('同编号重试返回已保存的回执，未产生第二次受理事件',
              task_queue.step(app, task, body) == accepted and len(events(app)) == 1)
    with closing(Application(directory / 'data')) as app:
        TaskConversations.tick(app)
        check('再次启动后剩余追问、执行结果和事件数量不变',
              task_queue.read_step(app, task, body['request_id']) == accepted and
              TaskConversations(app).view(task)['turns'] == turns and len(events(app)) == 1)
    return checks


if __name__ == '__main__':
    with TemporaryDirectory(prefix='queue-step-process-') as tmp:
        print(json.dumps({'checks': exercise(Path(tmp))}, ensure_ascii=False))
