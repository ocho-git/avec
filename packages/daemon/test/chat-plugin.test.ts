// A chat started before an update, and a Claude app that runs Avec's hooks but not its commands (no mod): the chat is
// told plainly, linking still works with no typed command, and nothing tells it to type one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMentions } from '@avec/protocol';
import { Store } from '../src/store.ts';
import { Lanes } from '../src/lanes.ts';
import { chatWords, connectClaude, nativeMessage } from '../src/native.ts';
import { CHAT_KEPT_MS, hasMod, MOD_QUIET_MS, noteMod, notePlugin, NO_COMMANDS_LINE, pruneChats, setDaemonVersionForTests, staleChat, staleNotice, STALE_WORDS } from '../src/chat-plugin.ts';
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
  const prompt = (session: string, how: { avec_entry?: string; avec_kind?: string } = {}) => lanes.hook({ session_id: session, cwd: root, hook_event_name: 'UserPromptSubmit', ...how }).answer as { hookSpecificOutput?: { additionalContext?: string } } | undefined;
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
  assert.match(prompt('chat-b', { avec_entry: 'cli' })?.hookSpecificOutput?.additionalContext ?? '', /Make the title bigger/);
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-b');
});

test('a chat with the mod links through it; a chat without it takes the lane by typing', (t) => {
  const { store, lane, prompt, native } = setup(t);
  assert.equal(native('mod-chat', 'hello').connected, true);
  prompt('mod-chat'); // Its own hooks fire too: they leave linking to the mod.
  assert.equal(store.meta(`binding:${lane.id}:claude`), undefined);
  prompt('plain-chat', { avec_entry: 'cli' });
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

test('avec connect claude links the chat that names itself, with or without the mod, and only links: paused comments stay paused', (t) => {
  const { store, lanes, lane, root, prompt, native } = setup(t);
  prompt('chat-a');
  prompt('chat-b');
  lanes.work.save(lane.id, 'claude', { id: 'batch-1', sessionId: 'chat-b', commentIds: [], phase: 'paused', createdAt: Date.now() });
  // Named by Claude Code's session id.
  const linked = connectClaude(store, lanes, root, 'chat-a');
  assert.equal(linked.paused, true);
  assert.equal(lanes.work.get(lane.id, 'claude')?.phase, 'paused', 'switching chats never lets paused comments go');
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-a');
  // A session this lane never saw is not taken at its word, and nothing is guessed without one.
  assert.throws(() => connectClaude(store, lanes, root, 'stranger-chat'), /from inside the Claude chat/);
  assert.throws(() => connectClaude(store, lanes, root, undefined), /from inside the Claude chat/);
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-a');
  // A mod chat is linked through `native:`.
  native('mod-chat', 'hello', { commands: false });
  connectClaude(store, lanes, root, 'mod-chat');
  assert.equal(store.meta(`native:${lane.id}:claude`), 'mod-chat');
  assert.equal(store.meta(`binding:${lane.id}:claude`), '');
});

test('a chat linked by typing is the lane’s only while open: once it closes or goes quiet, any chat gets the comments, and doctor says so', (t) => {
  const { store, lanes, lane, root, comment, prompt } = setup(t);
  const linked = () => readiness(lanes, root, undefined, () => []).checks.some((c) => c.name === 'Chat' && c.detail === 'claude');
  prompt('chat-c');
  assert.equal(linked(), true);
  // It closes.
  lanes.hook({ session_id: 'chat-c', cwd: root, hook_event_name: 'SessionEnd' });
  store.setMeta('chat-ended:chat-c', String(Date.now()));
  assert.equal(lanes.bindingLive(lane.id, 'claude'), false);
  assert.equal(linked(), false, 'a closed chat is not linked');
  comment('@claude Make the title bigger');
  // Another chat's hook carries it, as before any chat was linked.
  assert.match(prompt('chat-a')?.hookSpecificOutput?.additionalContext ?? '', /Make the title bigger/);
  // Resumed with the same id, it is open again; quiet past its window, it is not.
  prompt('chat-c');
  assert.equal(lanes.bindingLive(lane.id, 'claude'), true);
  lanes.bindingQuietMs = 0;
  assert.equal(lanes.bindingLive(lane.id, 'claude'), false);
  assert.equal(linked(), false);
});

test('a run nobody types in never takes the link; a typed chat takes it; one that does not say never takes it from an open mod chat', (t) => {
  const { store, lane, prompt, native } = setup(t);
  assert.equal(native('mod-chat', 'hello').connected, true);
  // `claude -p` in the checkout, a background session, the SDK.
  prompt('print-run', { avec_entry: 'sdk-cli' });
  prompt('bg-run', { avec_entry: 'cli', avec_kind: 'bg' });
  prompt('old-plugin');
  assert.equal(store.meta(`native:${lane.id}:claude`), 'mod-chat');
  assert.equal(store.meta(`binding:${lane.id}:claude`), undefined);
  // A person typing in another chat with no mod takes it.
  prompt('typed-chat', { avec_entry: 'claude-desktop' });
  assert.equal(store.meta(`native:${lane.id}:claude`), '');
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'typed-chat');
  prompt('print-run', { avec_entry: 'sdk-cli' });
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'typed-chat', 'a headless run never takes it');
  // From a chat linked by typing, an older plugin's chat takes it as before.
  prompt('old-plugin-2');
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'old-plugin-2');
});

test('whether a chat runs the mod follows its latest report, and what is kept per chat goes a day after it does', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000_000 });
  const { store, lane, prompt } = setup(t);
  noteMod(store, 'mod-chat', true);
  assert.equal(hasMod(store, 'mod-chat'), true);
  t.mock.timers.tick(MOD_QUIET_MS + 1);
  assert.equal(hasMod(store, 'mod-chat'), false, 'a mod that stopped speaking no longer counts');
  // So typing in it links it as a chat without the mod.
  prompt('mod-chat', { avec_entry: 'cli' });
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'mod-chat');
  notePlugin(store, 'gone-chat', '0.6.0');
  store.setMeta('chat-told:gone-chat', '1');
  store.setMeta('last-seen:gone-chat', String(Date.now()));
  store.setMeta('last-seen:mod-chat', String(Date.now()));
  t.mock.timers.tick(CHAT_KEPT_MS / 2);
  store.setMeta('last-seen:mod-chat', String(Date.now()));
  t.mock.timers.tick(CHAT_KEPT_MS / 2 + 1);
  pruneChats(store, Date.now(), true);
  assert.equal(store.meta('chat-plugin:gone-chat'), undefined);
  assert.equal(store.meta('chat-told:gone-chat'), undefined);
  assert.equal(store.meta('chat-mod:mod-chat'), 'commands', 'a chat seen within the day keeps its keys');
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

test('a chat linked by typing stays linked while it waits idle, however long, and is offered comments before any other waiting chat', async (t) => {
  const { store, lanes, lane, comment, prompt, stop } = setup(t);
  prompt('chat-b'); stop('chat-b');
  prompt('chat-a', { avec_entry: 'cli' }); stop('chat-a');
  assert.equal(store.meta(`binding:${lane.id}:claude`), 'chat-a');
  const a = lanes.wait('chat-a');
  const b = lanes.wait('chat-b'); // Heard from last.
  t.after(() => { a.cancel(); b.cancel(); });
  lanes.bindingQuietMs = 0;
  assert.equal(lanes.bindingLive(lane.id, 'claude'), true, 'a chat holding its idle wait is open');
  comment('@claude Make the title bigger');
  const got = await Promise.race([a.result, new Promise<{ status: number }>((r) => setTimeout(() => r({ status: 0 }), 1000))]) as { status: number; text?: string };
  assert.equal(got.status, 200, 'the linked chat is offered them');
  assert.match(got.text ?? '', /Make the title bigger/);
});

test('a run nobody types in is handed nothing; a chat’s end heard from another process of it is not its end', (t) => {
  const { store, lanes, lane, comment, prompt, stop } = setup(t);
  comment('@claude Make the title bigger');
  assert.equal(prompt('print-run', { avec_entry: 'sdk-cli' })?.hookSpecificOutput?.additionalContext, undefined);
  assert.equal(prompt('bg-run', { avec_entry: 'cli', avec_kind: 'bg' })?.hookSpecificOutput?.additionalContext, undefined);
  prompt('chat-c', { avec_entry: 'cli' }); stop('chat-c');
  // `claude -p --resume` with the chat's id ends: the chat is still open.
  lanes.sessionEnded('chat-c', { avec_entry: 'sdk-cli' }, 0);
  assert.equal(store.meta('chat-ended:chat-c'), undefined);
  // A second terminal's end while the chat waits idle.
  const waiting = lanes.wait('chat-c');
  lanes.sessionEnded('chat-c', { avec_entry: 'cli' }, 0);
  assert.equal(store.meta('chat-ended:chat-c'), undefined);
  assert.equal(lanes.bindingLive(lane.id, 'claude'), true);
  // The chat itself closes: its wait drops, then its end counts.
  waiting.cancel();
  lanes.sessionEnded('chat-c', { avec_entry: 'cli' }, 0);
  assert.ok(store.meta('chat-ended:chat-c'));
  assert.equal(lanes.bindingLive(lane.id, 'claude'), false);
});

test('the mod’s beat does not change what it said about its commands, and a day-old chat’s session keys go too', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000_000 });
  const { store } = setup(t);
  noteMod(store, 'plain-mod', false);
  noteMod(store, 'plain-mod', undefined); // The beat says nothing.
  assert.equal(store.meta('chat-mod:plain-mod'), 'no-commands');
  noteMod(store, 'old-mod', undefined); // A mod from before this Avec never says: it registered them.
  assert.equal(store.meta('chat-mod:old-mod'), 'commands');
  for (const key of ['last-seen:gone', 'session-lane:gone', 'permission-mode:gone', 'permission-mode:codex:thread-1']) store.setMeta(key, key.startsWith('last-seen') ? String(Date.now()) : 'x');
  t.mock.timers.tick(CHAT_KEPT_MS + 1);
  pruneChats(store, Date.now(), true);
  for (const key of ['last-seen:gone', 'session-lane:gone', 'permission-mode:gone']) assert.equal(store.meta(key), undefined, key);
  assert.equal(store.meta('permission-mode:codex:thread-1'), 'x', 'a Codex thread keeps its mode');
});

test('hook.mjs says a claude -p run started inside a chat is one-shot, though it inherits the chat’s entry point', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-oneshot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seen: string[] = [];
  const server = createServer((req, res) => { seen.push(req.url ?? ''); req.resume(); req.on('end', () => res.end()); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const hook = new URL('../../plugin/bin/hook.mjs', import.meta.url).pathname;
  // A stand-in `claude` run with -p, from a chat whose entry point it inherits (it stays the hook's parent).
  const claude = join(dir, 'claude');
  writeFileSync(claude, `#!/bin/sh\n"${process.execPath}" "${hook}" 2000 --avec-home=${dir} --avec-daemon=http://127.0.0.1:${port}\nexit $?\n`, { mode: 0o755 });
  const run = (args: string[]) => new Promise<void>((r) => {
    const child = spawn(claude, args, { env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: `session-${args.length}`, cwd: dir }));
    child.on('exit', () => r());
  });
  await run(['-p', 'hello']);
  await run([]);
  assert.match(seen[0] ?? '', /entry=sdk-cli/);
  assert.match(seen[1] ?? '', /entry=claude-desktop/);
});
