import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatHub } from '../src/store/chat.ts';
import { ConversationHub } from '../src/store/conversations.ts';
test('stream deltas replace the same item instead of dropping later text', () => {
  const chat = new ChatHub(); chat.open('lane');
  chat.receive('lane', [{ id: 'one', at: 1, kind: 'agent', text: 'Hello' }], true);
  chat.receive('lane', [{ id: 'one', at: 1, kind: 'agent', text: 'Hello world' }], false);
  assert.equal(chat.get().items.length, 1);
  assert.equal(chat.get().items[0]?.text, 'Hello world');
});
test('two providers have independent histories, and privacy revocation clears existing text', () => {
  const hub = new ConversationHub();
  const claude = { laneId: 'lane', agent: 'claude' as const }, codex = { laneId: 'lane', agent: 'codex' as const };
  hub.targets = [claude, codex];
  hub.receive({ target: claude, items: [{ id: 'same', at: 1, kind: 'agent', text: 'Claude' }] });
  hub.receive({ target: codex, items: [{ id: 'same', at: 1, kind: 'agent', text: 'Codex' }] });
  assert.equal(hub.get().get('lane:claude')?.items[0]?.text, 'Claude');
  assert.equal(hub.get().get('lane:codex')?.items[0]?.text, 'Codex');
  hub.receive({ target: codex, items: [], reset: true, closed: 'Private' });
  assert.deepEqual(hub.get().get('lane:codex')?.items, []);
  hub.receive({ target: codex, items: [{ id: 'new', at: 2, kind: 'agent', text: 'Shared again' }], reset: true });
  assert.equal(hub.get().get('lane:codex')?.closed, undefined);
});
