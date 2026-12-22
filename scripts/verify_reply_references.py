"""Offline integration tests for governed reply passages and independent tasks."""
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_framework import context_builder, reply_references as references
from agent_framework.contracts import PolicyDenied, canonical, digest
from agent_framework.definitions import default_definition
from agent_framework.knowledge import KnowledgeUnavailable
from agent_framework.llm import LLMPlanner
from agent_framework.model_execution import MockExecution
from agent_framework.runtime_config import ConfigConflict
from agent_framework.task_conversations import TaskConversations
from agent_framework.task_relations import relations
from agent_framework.web import Application
from scripts.verify_reply_quote import publish_knowledge


class ReplyReferenceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='agent-reply-references-')
        self.addCleanup(folder.cleanup)
        self.app = Application(folder.name)
        self.addCleanup(self.app.close)
        self.store = self.app.control_store
        self.tenant = self.app.tenant
        self.agent = self.make_agent('接收任务', 'general-assistant@1.0.0')
        self.text = 'orchidshipment 🌿\n📦 签收编号 2408-C。\n待检查另一箱。'
        self.asset = publish_knowledge(self.app, self.text)
        self.dependency = {'asset_ref': self.asset['ref'], 'content_hash': self.asset['content_hash']}
        self.root = self.app.create({'runtime': 'mock', 'start': False,
                                     'domain_pack_ref': 'knowledge-answer@1.0.0',
                                     'goal': 'orchidshipment'})['run']['run_id']
        self.finish(self.root)
        self.first = self.turn(self.root)
        self.start = self.text.index('📦')
        self.end = self.text.index('。') + 1
        self.marker = self.select(self.root, self.first, self.start, self.end)
        self.passage = {'role': 'assistant', 'turn': 1, 'reference': self.marker,
                        'content': self.text[self.start:self.end]}
        self.goal = '请核对箱号。\n' + self.marker

    def make_agent(self, name, domain, **overrides):
        return self.app.save_agent({
            'name': name, 'description': '临时测试', 'runtime': 'mock', 'model': 'builtin',
            'options': {}, 'prompt': '检查资料。', 'skills': [], 'mcp_servers': [], 'revision': 0,
            'definition': {**default_definition(domain_ref=domain), **overrides},
        })

    def load(self, run):
        return self.store.load(self.tenant, run)

    def turn(self, run, number=1):
        return {'number': number, 'run_id': run, 'checkpoint_version': self.load(run)['version']}

    def select(self, task, item, start, end):
        packet = references.preview(self.app, task, {**item, 'selection': {'start': start, 'end': end}})
        self.assertTrue(packet['has_sources'])
        self.assertRegex(packet['reference'], r'^[0-9a-f]{16}$')
        return f"【引用第 {item['number']} 轮回复 · 第 {start+1}–{end} 字 · {packet['reference']}】"

    def independent(self, goal, source=None, request='separate', agent=None):
        agent = agent or self.agent
        data = {'goal': goal, 'request_id': request, 'agent_id': agent['id'], 'agent_revision': agent['revision']}
        if source:
            data['source_run_id'] = source
        return self.app.start_task(data, start=False)['run']['run_id']

    def ask(self, task, body, number=2):
        # Disable only asynchronous dispatch. Build the real turn and run it explicitly.
        with patch.object(self.app, 'schedule'):
            receipt = TaskConversations(self.app, self.store).append(
                task, {'request_id': f'follow-{number}', 'revision': number-1, 'content': body})
        return receipt['submission']['run_id']

    def inspect(self, task, run, number=1, app=None):
        return references.inspect(app or self.app, task, {'number': number, 'run_id': run})

    def build(self, run):
        state = self.load(run)
        return context_builder.build(self.store, state, 'execute', self.app.runtime().context(state))

    def model_payload(self, context):
        # Exercise production serialization without starting a transport.
        agent = SimpleNamespace(agent_profile=None, agent_prompt_version=1, execution_mode='conversation')
        return LLMPlanner._context(agent, context)

    def finish(self, run):
        result = self.app.runtime().run(run, self.tenant)
        self.assertEqual(result['status'], 'SUCCEEDED', result.get('last_error'))

    def unavailable(self, run):
        with self.assertRaises(KnowledgeUnavailable):
            self.build(run)
        with patch.object(MockExecution, 'execute') as model:
            result = self.app.runtime().run(run, self.tenant)
            model.assert_not_called()
        self.assertEqual(result['status'], 'WAITING_INPUT')
        self.assertRegex(result['last_error'], '引用|引文')
        self.assertNotIn(self.passage['content'], result['last_error'])
        self.assertFalse(self.store.contexts(self.tenant, run))

    def assert_execution(self, run, expected):
        seen = []
        execute = MockExecution.execute

        def capture(engine, context):
            seen.append(context['conversation_context'])
            model_input = self.model_payload(context)
            self.assertEqual(model_input['task']['conversation_context']['reply_references'], expected)
            return execute(engine, context)

        with patch.object(MockExecution, 'execute', capture):
            self.finish(run)
        conversation, = seen
        self.assertEqual(conversation['reply_references'], expected)
        self.assertNotIn('reply_references', self.load(run)['task']['conversation_context'])
        manifest, = self.store.contexts(self.tenant, run)
        self.assertEqual(manifest['reply_references'], [item['reference'] for item in expected])
        self.assertEqual(manifest['conversation_context_hash'], digest(conversation))
        self.assertIn(self.dependency, manifest['conversation_sources'])
        self.assertNotIn(self.passage['content'], canonical(manifest))
        return conversation

    def withdraw(self):
        self.app.library().transition(self.app.library_access(), self.asset['ref'], 'WITHDRAWN')

    def test_preview_uses_code_points_and_never_trusts_a_supplied_passage(self):
        packet = references.preview(self.app, self.root, self.first)
        self.assertEqual(packet['text'], self.text)
        self.assertNotIn('reference', packet)
        self.assertEqual(self.marker, self.select(self.root, self.first, self.start, self.end))
        self.assertNotEqual(self.marker, self.select(self.root, self.first, self.start+1, self.end))
        linebreak = self.text.index('\n')
        for selection in (None, {}, True, {'start': False, 'end': 2}, {'start': 0, 'end': 2.0},
                          {'start': -1, 'end': 2}, {'start': 3, 'end': 3}, {'start': 5, 'end': 1},
                          {'start': linebreak, 'end': linebreak+1}, {'start': 0, 'end': len(self.text)+1},
                          {'start': 0, 'end': 1, 'text': '替换原文'}):
            with self.subTest(selection=selection), self.assertRaises(ValueError):
                references.preview(self.app, self.root, {**self.first, 'selection': selection})
        with self.assertRaises(ValueError):
            references.preview(self.app, self.root, {**self.first, 'text': self.text})
        isolated = self.make_agent('无知识权限', 'general-assistant@1.0.0', knowledge_spaces=[])
        plain = self.independent('unrelated', agent=isolated)
        self.finish(plain)
        self.assertFalse(references.preview(self.app, plain, self.turn(plain))['has_sources'])
        with self.assertRaises(ConfigConflict):
            self.select(plain, self.turn(plain), 0, 1)
        denied = self.independent(self.goal, self.root, request='no-permission', agent=isolated)
        self.unavailable(denied)

    def test_same_thread_multiple_passages_keep_exact_order_and_deduplicate_dependencies(self):
        first = self.select(self.root, self.first, 0, self.start)
        body = self.goal + '\n' + first
        run = self.ask(self.root, body)
        expected = [self.passage, {**self.passage, 'reference': first, 'content': self.text[:self.start]}]
        with patch.object(self.store, 'transaction', side_effect=AssertionError('read-only')), \
                patch('agent_framework.knowledge.schema', side_effect=AssertionError('schema write')):
            packet = self.inspect(self.root, run, 2)
        self.assertEqual(packet, {'task_id': self.root, 'run_id': run, 'number': 2, 'items': expected})
        self.assertEqual(self.load(run)['task']['goal'], body)
        self.assert_execution(run, expected)
        manifest, = self.store.contexts(self.tenant, run)
        self.assertEqual(manifest['conversation_sources'].count(self.dependency), 1)
        self.assertEqual(self.inspect(self.root, run, 2), packet)

    def test_independent_task_keeps_only_locator_and_points_to_the_actual_source_turn(self):
        child = self.ask(self.root, self.goal)
        self.finish(child)
        item = self.turn(child, 2)
        text = references.preview(self.app, self.root, item)['text']
        start = text.index('请核对箱号。')
        marker = self.select(self.root, item, start, start+len('请核对箱号。'))
        new = self.independent('重新整理。\n' + marker, child)
        expected = [{'role': 'assistant', 'turn': 2, 'reference': marker, 'content': '请核对箱号。'}]
        self.assertEqual(self.inspect(new, new)['items'], expected)
        conversation = self.assert_execution(new, expected)
        self.assertFalse(conversation['messages'])
        self.assertNotIn('请核对箱号。', canonical(self.load(new)['task']))
        self.assertEqual(self.load(new)['task']['source_run_id'], child)
        parent = relations(self.app, new)['source']
        self.assertEqual((parent['task']['id'], parent['turn'], parent['source_run_id']), (self.root, 2, child))
        linked, = relations(self.app, self.root)['items']
        self.assertEqual((linked['id'], linked['source_turn']), (new, 2))
        wrong_turn = self.independent('重新整理。\n' + marker, self.root, request='wrong')
        self.unavailable(wrong_turn)

    def test_recheck_withdrawal_between_preview_and_cognition_and_on_retry(self):
        run = self.independent(self.goal, self.root)
        before = self.load(run)['task']
        self.assertNotIn(self.passage['content'], canonical(before))
        bundle, manifest = self.build(run)
        self.assertEqual(bundle['conversation_context']['reply_references'], [self.passage])
        self.assertIn(self.dependency, manifest['conversation_sources'])
        self.assertEqual(self.inspect(run, run)['items'], [self.passage])
        self.withdraw()
        with self.assertRaises(ConfigConflict):
            self.inspect(run, run)
        with self.assertRaises(ConfigConflict):
            self.select(self.root, self.first, self.start, self.end)
        self.unavailable(run)
        self.unavailable(run)
        self.assertEqual(self.load(run)['task'], before)

    def test_withdrawn_source_blocks_pending_followup_and_indirect_quote(self):
        copied = self.independent(self.goal, self.root)
        self.assert_execution(copied, [self.passage])
        # The downstream answer has no explicit citations and was never
        # supplied the original task history. Its manifest still records exposure.
        self.assertEqual(self.load(copied)['report']['citations'], [])
        marker = self.select(copied, self.turn(copied), 0, 4)
        pending = self.independent('复核\n' + marker, copied, request='indirect')
        follow = self.ask(self.root, self.goal)
        self.assertEqual(self.inspect(pending, pending)['items'][0]['content'],
                         self.load(copied)['report']['content'][:4])
        self.withdraw()
        self.unavailable(pending)
        self.unavailable(follow)
        with self.assertRaises(ConfigConflict):
            self.inspect(copied, copied)
        with self.assertRaises(ConfigConflict):
            self.inspect(pending, pending)
        # A fresh unrelated question may proceed, with the exposed answer redacted.
        unrelated = self.ask(copied, '另一个问题')
        context, manifest = self.build(unrelated)
        self.assertEqual(manifest['conversation_redactions'], [1])
        self.assertFalse(manifest['conversation_sources'])
        self.assertNotIn('reply_references', context['conversation_context'])
        self.assertNotIn(self.load(copied)['report']['content'], canonical(context['conversation_context']))
        self.finish(unrelated)

    def test_plain_followup_redacts_workflow_answer_after_source_withdrawal(self):
        task = self.app.create({'goal': 'orchidshipment', 'runtime': 'mock', 'start': False})['run']['run_id']
        self.finish(task)
        self.assertTrue(references.preview(self.app, task, self.turn(task))['has_sources'])
        run = self.ask(task, '另一个问题')
        context, manifest = self.build(run)
        self.assertIn(self.asset['ref'], canonical(context['conversation_context']['messages']))
        self.assertIn(self.dependency, manifest['conversation_sources'])
        self.withdraw()
        context, manifest = self.build(run)
        self.assertEqual(manifest['conversation_redactions'], [1])
        self.assertNotIn(self.asset['ref'], canonical(context['conversation_context']['messages']))
        self.assertNotIn(self.dependency, manifest['conversation_sources'])
        self.finish(run)

    def test_frozen_workflow_messages_recover_missing_sources_without_rewriting_history(self):
        task = self.app.create({'goal': 'orchidshipment', 'runtime': 'mock', 'start': False})['run']['run_id']
        self.finish(task)
        # Recreate the previous release's omission in a finished answer and
        # in the next turn, already materialized but waiting for dispatch.
        original = context_builder.build
        def previous_build(*args):
            bundle, record = original(*args)
            record.pop('conversation_source_version')
            record.pop('hash')
            record['hash'] = bundle['context_manifest']['hash'] = digest(record)
            return bundle, record
        with patch('agent_framework.history_dependencies.dependencies', return_value={}), \
                patch.object(context_builder, 'build', side_effect=previous_build):
            earlier = self.ask(task, '概括上一个回答')
            self.finish(earlier)
            pending = self.ask(task, '另一个问题', 3)
        frozen = self.load(pending)['task']
        self.assertNotIn('source_dependencies', canonical(frozen))
        self.assertTrue(references.preview(self.app, task, self.turn(earlier, 2))['has_sources'])
        self.assertIn(self.dependency, self.build(pending)[1]['conversation_sources'])
        self.withdraw()
        with self.assertRaises(ConfigConflict):
            references.preview(self.app, task, self.turn(earlier, 2))
        context, manifest = self.build(pending)
        self.assertEqual(manifest['conversation_redactions'], [1, 2])
        payload = canonical(self.model_payload(context))
        for protected in (self.asset['ref'], self.asset['content_hash'], self.text):
            self.assertNotIn(protected, payload)
        self.finish(pending)
        self.assertEqual(self.load(pending)['task'], frozen)
        following = self.ask(task, '再追问一次', 4)
        self.assertEqual(self.build(following)[1]['conversation_redactions'], [1, 2])

    def test_plain_followup_preserves_legacy_workflow_without_context_manifests(self):
        task = self.app.create({'goal': 'legacy workflow', 'runtime': 'mock', 'start': False})['run']['run_id']
        # Simulate an earlier runtime that supplied only its base context.
        with patch.object(context_builder, 'build', side_effect=lambda store, state, phase, base: (base, None)):
            self.finish(task)
        self.assertFalse(self.store.contexts(self.tenant, task))
        run = self.ask(task, '继续说明')
        context, manifest = self.build(run)
        self.assertFalse(manifest['conversation_redactions'])
        self.assertEqual(context['conversation_context']['messages'][1]['content'], canonical(self.load(task)['report']))
        self.finish(run)

    def test_expiration_is_checked_at_the_exclusive_end_of_the_source_lifetime(self):
        run = self.independent(self.goal, self.root)
        self.assertEqual(self.inspect(run, run)['items'], [self.passage])
        # Advance only the resolver's clock. Leave leases and deadlines unchanged.
        clock = SimpleNamespace(time=lambda: self.asset['effective_until'])
        with patch('agent_framework.reply_quote.time', clock):
            self.unavailable(run)
            with self.assertRaises(ConfigConflict):
                self.inspect(run, run)
        self.assertEqual(self.inspect(run, run)['items'], [self.passage])

    def test_origin_and_marker_are_both_required_and_they_cannot_be_swapped(self):
        other = self.independent('unrelated', request='other')
        self.finish(other)
        variants = [(self.marker, None), (self.marker, other),
                    (self.marker.replace(f'第 {self.start+1}–', f'第 {self.start+2}–'), self.root),
                    (self.marker.replace(f'–{self.end} 字', f'–{self.end-1} 字'), self.root),
                    (self.marker.replace('第 1 轮', '第 2 轮'), self.root),
                    (self.marker[:-2] + ('a' if self.marker[-2] != 'a' else 'b') + '】', self.root),
                    (self.marker[:-1], self.root)]
        for n, (marker, origin) in enumerate(variants):
            with self.subTest(variant=n):
                run = self.independent('请核对。\n'+marker, origin, request='mismatch-'+str(n))
                with self.assertRaises(ConfigConflict):
                    self.inspect(run, run)
                self.unavailable(run)
        unrelated = self.ask(other, self.goal)
        with self.assertRaises(ConfigConflict):
            self.inspect(other, unrelated, 2)
        self.unavailable(unrelated)

    def test_inspection_rejects_unowned_messages_and_cross_scope_identity(self):
        run = self.ask(self.root, self.goal)
        other = self.independent('unrelated')
        self.finish(other)
        for task, identity, number in ((other, run, 2), (self.root, other, 1),
                                       (self.root, run, 1), (self.root, run, 3)):
            with self.assertRaises(ConfigConflict):
                self.inspect(task, identity, number)
        with self.assertRaises(KeyError):
            self.inspect(run, run)
        for data in ({'number': True, 'run_id': run}, {'number': 0, 'run_id': run},
                     {'number': 2, 'run_id': run, 'content': self.goal}):
            with self.assertRaises(ValueError):
                references.inspect(self.app, self.root, data)
        workspace = self.app.workspaces.save({'name': '另一空间', 'business': '测试',
                                              'scenario': '隔离', 'description': '', 'revision': 0})
        with patch.object(self.app, 'principal', 'unrelated-reader'):
            with self.assertRaises(PolicyDenied):
                self.inspect(self.root, run, 2)
            with self.assertRaises(ConfigConflict):
                references.preview(self.app, self.root, self.first)
        with self.assertRaises(PolicyDenied):
            self.inspect(self.root, run, 2, self.app.scoped(workspace['id']))
        with self.assertRaises(KnowledgeUnavailable):
            references.for_model(self.store, self.load(run)['task'], spaces=[])
        self.assertEqual(self.inspect(self.root, run, 2)['items'], [self.passage])

    def test_stale_source_checkpoint_invalidates_a_previous_selection(self):
        run = self.independent(self.goal, self.root)
        self.assertEqual(self.inspect(run, run)['items'], [self.passage])
        source = self.load(self.root)
        lease = self.store.acquire(self.tenant, self.root, 30)
        try:
            self.store.checkpoint(source, lease, 'test.recheckpoint')
        finally:
            self.store.release(source, lease)
        self.assertNotEqual(self.marker, self.select(self.root, self.turn(self.root), self.start, self.end))
        with self.assertRaises(ConfigConflict):
            self.inspect(run, run)
        self.unavailable(run)

    def test_marker_count_limit_and_literals(self):
        sample = self.independent(self.goal, self.root, request='sample')
        task = self.load(sample)['task']
        spaces = self.load(sample)['snapshot']['context_policy']['spaces']
        literals = ['【引用第 1 轮回复 · 第 2 节】', '正文中的 ' + self.marker, '> ' + self.marker, '`'+self.marker+'`',
                    '说明\n    ' + self.marker, '说明\n\t' + self.marker,
                    '```text\n' + self.marker + '\n```', '~~~\n' + self.marker + '\n~~~',
                    '````md\n```\n' + self.marker + '\n````']
        for literal in literals:
            with self.subTest(literal=literal):
                self.assertEqual(references.for_model(self.store, {**task, 'goal': literal}, spaces), ([], []))
                combined = literal + '\n' + self.marker
                passages, _ = references.for_model(self.store, {**task, 'goal': combined}, spaces)
                self.assertEqual(passages, [self.passage])
        run = self.independent('\n'.join([self.marker]*9), self.root)
        self.unavailable(run)
        with self.assertRaises(ConfigConflict):
            self.inspect(run, run)

    def test_passage_budget_counts_unicode_characters_across_all_eight_markers(self):
        child = self.ask(self.root, '🌿'*2100)
        self.finish(child)
        turn = self.turn(child, 2)
        text = references.preview(self.app, self.root, turn)['text']
        start = text.index('🌿')
        marker = self.select(self.root, turn, start, start+2000)
        longer = self.select(self.root, turn, start, start+2001)
        allowed = self.independent('\n'.join([marker]*8), child)
        items = [{'role': 'assistant', 'turn': 2, 'reference': marker, 'content': '🌿'*2000}]*8
        self.assertEqual(self.inspect(allowed, allowed)['items'], items)
        self.assert_execution(allowed, items)
        excessive = self.independent('\n'.join([marker]*7+[longer]), child, request='excessive')
        with self.assertRaises(ConfigConflict):
            self.inspect(excessive, excessive)
        self.unavailable(excessive)

    def test_equal_turn_numbers_use_exact_origin_and_a_marker_inside_a_passage_stays_literal(self):
        copied = self.independent(self.goal, self.root)
        self.finish(copied)
        turn = self.turn(copied)
        body = references.preview(self.app, copied, turn)['text']
        start = body.index(self.marker)
        nested = self.select(copied, turn, start, start+len(self.marker))
        run = self.ask(copied, '重新核对。\n'+nested+'\n'+self.marker)
        items = [{'role': 'assistant', 'turn': 1, 'reference': nested, 'content': self.marker}, self.passage]
        self.assertEqual(self.inspect(copied, run, 2)['items'], items)
        self.assert_execution(run, items)

    def test_plain_quoted_change_identifiers_do_not_target_the_new_task(self):
        agent = self.make_agent('核对变更', 'change-assessment@2.0.0')
        material = '> 引用第 2 轮回复\n> 旧编号 change-ARCHIVED\n>\n> chg-SKIP'
        for n, (goal, expected) in enumerate(((material, None), ('仅复盘。\n' + material, None),
                                               (material + '\n\n确认 cr-current', 'cr-current'),
                                               ('先检查 change-new\n' + material, 'change-new'))):
            with self.subTest(goal=goal):
                run = self.independent(goal, self.root, request='change-'+str(n), agent=agent)
                task = self.load(run)['task']
                self.assertEqual(task['change_id'], expected or run)
                self.assertEqual(task['goal'], goal)
                self.assertEqual(task['source_run_id'], self.root)

    def test_imported_reference_examples_and_old_change_ids_are_only_material(self):
        material = '> 文件摘录\n> change-previous\n> \n> ' + self.marker + '\n> chg-skipped'
        agent = self.make_agent('根据资料核对变更', 'change-assessment@2.0.0')
        for n, target in enumerate(('', '\n\n请评估 cr-current')):
            run = self.independent(material + target, request='import-'+str(n), agent=agent)
            task = self.load(run)['task']
            self.assertEqual(task['goal'], material + target)
            self.assertEqual(task['change_id'], 'cr-current' if target else run)
            self.assertEqual(references.for_model(self.store, task, []), ([], []))
            self.finish(run)

    def test_full_length_followup_keeps_original_message_and_limits_only_mock_echo(self):
        task = self.independent('逐项复核交付清单')
        self.finish(task)
        head = '> 引用第 1 轮回复\n> 清单开头，先看甲区。\n> '
        tail = '\n> 清单末尾，最后核对乙区。\n\n请概括首尾两段的差异。'
        goal = head + '箱'*(16000-len(head)-len(tail)) + tail
        run = self.ask(task, goal)
        self.finish(run)
        state = self.load(run)
        self.assertEqual(state['task']['goal'], goal)
        turn = self.app.detail(task)['conversation']['turns'][1]
        self.assertEqual(turn['content'], goal)
        text = state['report']['content']
        self.assertEqual(turn['reply']['content'], text)
        self.assertLessEqual(len(text), 12000)
        self.assertIn(head, text)
        self.assertIn(tail, text)
        self.assertIn('省略', text[text.index(head)+len(head):text.index(tail)])


if __name__ == '__main__':
    unittest.main()
