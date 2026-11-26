import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClientMessage, parseServerMessage, parseConversationCommand } from '../src/index.ts';
const target = { laneId: 'lane', agent: 'codex' };
test('private conversation messages validate destinations and bounded text', () => {
  assert.equal(parseConversationCommand({ id: '1', target: { ...target, agent: 'bash' }, action: 'send', text: 'hello' }), null);
  assert.equal(parseConversationCommand({ id: '1', target, action: 'send', text: 'x'.repeat(32001) }), null);
  assert.equal(parseConversationCommand({ id: '1', target, action: 'answer' }), null);
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'conversations', targets: [target, target] })), { t: 'conversations', targets: [target] });
  assert.equal(parseClientMessage(JSON.stringify({ t: 'conversations', targets: Array(9).fill(target) })), null);
  const sent = { t: 'conversationCommand', command: { id: 'abc', target, action: 'send', text: 'hello' } };
  assert.deepEqual(parseClientMessage(JSON.stringify(sent)), sent);
});
test('stream updates retain stable ids and status but drop raw provider fields', () => {
  const message = parseServerMessage(JSON.stringify({ t: 'conversation', update: { target, items: [{ id: 'a', kind: 'agent', at: 1, text: 'Hello', status: 'streaming', reasoning: 'private' }], nativeThreadId: 'private', status: { phase: 'working', mode: 'managed' } } }));
  assert.equal(message?.t, 'conversation');
  assert.ok(!JSON.stringify(message).includes('private'));
  if (message?.t === 'conversation') assert.equal(message.update.items[0]?.status, 'streaming');
});
test('desktop links accept only native chat ids and preserve a safe app destination', () => {
  const threadId = '11111111-2222-4333-8444-555555555555';
  assert.equal(parseConversationCommand({ id: 'link', target, action: 'link', threadId: '$(command)' }), null);
  assert.equal(parseConversationCommand({ id: 'link', target, action: 'link' }), null);
  assert.equal(parseConversationCommand({ id: 'link', target, action: 'link', threadId })?.threadId, threadId);
  const message = parseServerMessage(JSON.stringify({ t: 'conversation', update: { target, items: [], status: { mode: 'attached', phase: 'idle', desktopThreadId: threadId, desktopTitle: 'Project chat' } } }));
  assert.equal(message?.t === 'conversation' && message.update.status?.desktopThreadId, threadId);
  const unsafe = parseServerMessage(JSON.stringify({ t: 'conversation', update: { target, items: [], status: { mode: 'attached', phase: 'idle', desktopThreadId: 'javascript:alert(1)' } } }));
  assert.equal(unsafe?.t === 'conversation' && unsafe.update.status?.desktopThreadId, undefined);
});
