// A chat started before an update, and a Claude app that runs Avec's hooks but not its commands (no mod): the chat is
// told plainly, linking still works with no typed command, and nothing tells it to type one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMentions } from '@avec/protocol';
import { Store } from '../src/store.ts';
import { Lanes } from '../src/lanes.ts';
import { chatWords, connectClaude, nativeMessage, noteConnectCall } from '../src/native.ts';
import { notePlugin, NO_COMMANDS_LINE, setDaemonVersionForTests, staleChat, staleNotice, STALE_WORDS } from '../src/chat-plugin.ts';
import { readiness } from '../src/readiness.ts';

const person = { kind: 'person' as const, id: 'owner', name: 'Owner' };
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'avec-chat-plugin-')), root = join(dir, 'repo');
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(join(root, 'view.txt'), 'original');
  const store = new Store(join(dir, 'data')), lanes = new Lanes(store);
  lanes.here = { owners: new Set([person.id]) };
  const lane = lanes.register(root, person.id);
  setDaemonVersionForTests('0.6.0');
  t.after(() => { setDaemonVersionForTests(undefined); store.close(); rmSync(dir, { recursive: true, force: true }); });
  let n = 0;
  const comment = (text: string) => {
    const c = { id: `c${++n}`, threadId: `t${n}`, text, author: person, mentions: parseMentions(text), createdAt: Date.now() - 1000 };
    store.append(person, { type: 'thread.opened', thread: { id: c.threadId, anchor: { laneId: lane.id }, status: 'open', createdAt: 1 }, comment: c });
  };
  const prompt = (session: string) => lanes.hook({ session_id: session, cwd: root, hook_event_name: 'UserPromptSubmit' }).answer as { hookSpecificOutput?: { additionalContext?: string } } | undefined;
  const stop = (session: string) => lanes.hook({ session_id: session, cwd: root, hook_event_name: 'Stop' });
  const native = (session: string, action: string, extra = {}) => nativeMessage(store, lanes, 'http://127.0.0.1:4747', { cwd: root, session, action, ...extra }) as any;
  return { store, lanes, lane, root, comment, prompt, stop, native };
}

test('a chat on a plugin older than this Avec is stale; one on the same plugin is not', (t) => {
  const { store } = setup(t);
  notePlugin(store, 'chat-new', '0.6.0');
  notePlugin(store, 'chat-older', '0.5.1');
  notePlugin(store, 'chat-041', null); // 0.4.1's hooks name no plugin.
  assert.equal(staleChat(store, 'chat-new'), undefined);
  assert.deepEqual(staleChat(store, 'chat-older'), { plugin: '0.5.1', avec: '0.6.0' });
  assert.deepEqual(staleChat(store, 'chat-041'), { plugin: 'old', avec: '0.6.0' });
  assert.equal(staleChat(store, 'never-seen'), undefined);
  // Told once, in the words the canvas and doctor use.
  assert.equal(staleNotice(store, 'chat-older'), `Avec · this chat ${STALE_WORDS.join(' · ')}`);
  assert.equal(staleNotice(store, 'chat-older'), undefined);
  assert.equal(staleNotice(store, 'chat-new'), undefined);
});

test('the canvas says a linked chat started before the update', (t) => {
  const { store, lanes, lane, native } = setup(t);
  assert.equal(native('chat-one', 'hello', { plugin: '0.5.1' }).connected, true);
  notePlugin(store, 'chat-one', '0.5.1');
  assert.deepEqual(chatWords(store, lanes, lane.id), [...STALE_WORDS]);
  notePlugin(store, 'chat-one', '0.6.0'); // /reload-plugins: its hooks now run the new copy.
  assert.equal(chatWords(store, lanes, lane.id)?.[0], 'linked');
});

test('without the mod, the chat last typed in gets the comments, with no command typed', (t) => {
  const { store, lane, comment, prompt, stop } = setup(t);
  prompt('chat-a'); stop('chat-a');
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-a');
  comment('@claude Make the title bigger');
  // Another chat in the project gets nothing until someone types in it.
  stop('chat-b');
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-a');
  // Typing there makes it the chat: its prompt carries the comment.
  assert.match(prompt('chat-b')?.hookSpecificOutput?.additionalContext ?? '', /Make the title bigger/);
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-b');
});

test('a chat with the mod links through it; a chat without it takes the lane by typing', (t) => {
  const { store, lane, prompt, native } = setup(t);
  assert.equal(native('mod-chat', 'hello').connected, true);
  prompt('mod-chat'); // Its own hooks fire too: they leave linking to the mod.
  assert.equal(store.meta(`binding:${lane.id}:claude`), undefined);
  prompt('plain-chat');
  assert.equal(store.meta(`native:${lane.id}:claude`), '');
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'plain-chat');
  // Typing in the mod chat takes it back, and the plain chat's hold goes.
  assert.equal(native('mod-chat', 'start').connected, true);
  assert.equal(store.meta(`native:${lane.id}:claude`), 'mod-chat');
  assert.equal(store.meta(`binding:${lane.id}:claude`), '');
});

test('a chat whose app did not register the commands is never told to type one', (t) => {
  const { native } = setup(t);
  assert.equal(native('chat-one', 'hello').connected, true);
  const plain = native('chat-two', 'hello', { commands: false });
  assert.equal(plain.connected, false);
  assert.doesNotMatch(plain.note, /\/avec/);
  assert.match(plain.note, /run avec connect claude in this chat/);
  assert.match(native('chat-three', 'hello').note, /type \/avec-connect/);
});

test('avec connect claude links the chat that runs it, with or without the mod, and lets paused comments go', (t) => {
  const { store, lanes, lane, root, prompt, native } = setup(t);
  prompt('chat-a');
  prompt('chat-b');
  lanes.work.save(lane.id, 'claude', { id: 'batch-1', sessionId: 'chat-b', commentIds: [], phase: 'paused', createdAt: Date.now() });
  // Named by Claude Code's session id.
  const linked = connectClaude(store, lanes, root, 'chat-a');
  assert.equal(linked.resumed, true);
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-a');
  // A session this lane never saw is not taken at its word; the chat whose tool call ran the command is.
  assert.throws(() => connectClaude(store, lanes, root, 'stranger-chat'), /from inside the Claude chat/);
  noteConnectCall(lane.id, 'chat-b', 'cd app && avec connect claude');
  connectClaude(store, lanes, root, undefined);
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-b');
  // A mod chat is linked through `native:`.
  native('mod-chat', 'hello', { commands: false });
  connectClaude(store, lanes, root, 'mod-chat');
  assert.equal(store.meta(`native:${lane.id}:claude`), 'mod-chat');
  assert.equal(store.meta(`binding:${lane.id}:claude`), '');
});

test('doctor says when hooks arrive but the commands never registered, and when the chat is stale', (t) => {
  const { store, lanes, root, prompt, native } = setup(t);
  const lines = () => readiness(lanes, root, undefined, () => []).checks.map((c) => `${c.name}: ${c.detail}`);
  assert.ok(!lines().some((l) => l.startsWith('Claude app')));
  prompt('chat-a');
  notePlugin(store, 'chat-a', '0.5.1');
  assert.ok(lines().includes(NO_COMMANDS_LINE));
  assert.ok(lines().includes(`Claude chat: ${STALE_WORDS.join(' · ')}`));
  // The chat counts as linked without the mod.
  assert.ok(lines().includes('Chat: claude'));
  native('mod-chat', 'hello');
  assert.ok(!lines().some((l) => l.startsWith('Claude app')));
});
