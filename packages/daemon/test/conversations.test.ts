import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { type ConversationCommand, type ConversationUpdate } from '@avec/protocol';
import { Store } from '../src/store.ts';
import { Lanes } from '../src/lanes.ts';
import { Conversations, safeCodexItem } from '../src/conversations.ts';
import { fakeCodex } from './fake-codex.ts';
import { parseMentions } from '@avec/protocol';
import { desktopLinkKey, type DesktopTransport } from '../src/codex/desktop.ts';

async function setup(t: test.TestContext, desktop?: DesktopTransport) {
  const dir = mkdtempSync(join(tmpdir(), 'avec-conversation-'));
  const root = join(dir, 'repo'); execFileSync('git', ['init', '-q', root]);
  writeFileSync(join(root, 'README.md'), '# Test'); execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init']);
  const store = new Store(join(dir, 'data')), lanes = new Lanes(store);
  lanes.here = { owners: new Set(['owner']) };
  const lane = lanes.register(root, 'owner');
  const calls: { method: string; params: any }[] = [];
  const factory = fakeCodex({ delay: 5, onCall: (method, params) => calls.push({ method, params }) });
  const service = new Conversations(store, lanes, () => 'http://127.0.0.1:4747', factory, desktop);
  const target = { laneId: lane.id, agent: 'codex' as const };
  const updates: ConversationUpdate[] = [];
  service.watch(target, 'owner', (u) => updates.push(u));
  t.after(async () => { await service.stop(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const command = (text: string): ConversationCommand => ({ id: randomUUID(), target, action: 'send', text });
  return { store, lanes, lane, service, target, updates, calls, command, factory };
}
const owner = { id: 'owner', name: 'Owner' };
async function until(fn: () => unknown): Promise<void> {
  for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail('Timed out waiting for the conversation');
}
test('Codex streams, keeps private history and resumes the same native thread after restart', async (t) => {
  const { store, lanes, service, target, updates, calls, command, factory } = await setup(t);
  const c = command('hello');
  assert.equal((await service.command(c, owner)).ok, true);
  assert.equal((await service.command(c, owner)).ok, true);
  await until(() => updates.at(-1)?.status?.phase === 'idle');
  assert.equal(calls.filter((x) => x.method === 'turn/start').length, 1, 'duplicate send runs once');
  assert.ok(updates.some((u) => u.items.some((i) => i.status === 'streaming')));
  assert.ok(updates.some((u) => u.items.some((i) => i.text.includes('response streamed'))));
  assert.ok(!JSON.stringify(store.since(0)).includes('hello'), 'private prompt is not in the shared log');
  assert.equal(Object.values(store.state.turns)[0]?.agent, 'codex');
  await service.stop();
  const resumed = new Conversations(store, lanes, () => '', factory);
  t.after(() => resumed.stop());
  const history: ConversationUpdate[] = []; resumed.watch(target, owner.id, (u) => history.push(u));
  assert.ok(history[0]?.items.some((i) => i.text === 'hello'));
  await resumed.command(command('again'), owner);
  await until(() => history.at(-1)?.status?.phase === 'idle');
  assert.equal(calls.filter((x) => x.method === 'thread/start').length, 1);
  assert.equal(calls.filter((x) => x.method === 'thread/resume').length, 1);
  await resumed.stop();
});
test('only the owner approves, even when an editor disguises an approval as a question answer', async (t) => {
  const { store, lanes, lane, service, updates, command, target } = await setup(t);
  lanes.here.host = 'mac';
  store.state.grants['mac'] = { editor: { level: 2, by: 'owner', at: Date.now() } };
  store.append({ kind: 'person', ...owner }, { type: 'lane.chatShared', laneId: lane.id, shared: true });
  await service.command(command('test approval'), owner);
  await until(() => updates.at(-1)?.status?.requests?.length);
  const requestId = updates.at(-1)!.status!.requests![0]!.id;
  const denied = await service.command({ id: randomUUID(), target, action: 'answer', requestId, answers: {} }, { id: 'editor', name: 'Editor' });
  assert.equal(denied.ok, false);
  assert.match(denied.reason!, /Only the owner/);
  const allowed = await service.command({ id: randomUUID(), target, action: 'answer', requestId, answer: 'allow' }, owner);
  assert.equal(allowed.ok, true);
  await until(() => updates.at(-1)?.status?.phase === 'idle');
});
test('stop interrupts the active turn and cancels queued turns', async (t) => {
  const { service, updates, calls, command, target } = await setup(t);
  await service.command(command('test wait'), owner);
  await until(() => calls.some((x) => x.method === 'turn/start'));
  await service.command(command('queued'), owner);
  await service.command({ id: randomUUID(), target, action: 'stop' }, owner);
  await until(() => updates.at(-1)?.status?.canStop === false);
  assert.equal(calls.filter((x) => x.method === 'turn/start').length, 1);
  assert.ok(updates.some((u) => u.items.some((i) => i.text === 'queued' && i.status === 'failed')));
});
test('questions are answered through the correct request and turn', async (t) => {
  const { service, updates, command, target } = await setup(t);
  await service.command(command('test question'), owner);
  await until(() => updates.at(-1)?.status?.requests?.length);
  const requestId = updates.at(-1)!.status!.requests![0]!.id;
  assert.equal((await service.command({ id: randomUUID(), target, action: 'answer', requestId, answers: { color: ['Blue'] } }, owner)).ok, true);
  await until(() => updates.at(-1)?.status?.phase === 'idle');
  assert.ok(updates.some((u) => u.items.some((i) => i.text.includes('Blue'))));
});
test('tool summaries never forward raw arguments, output or reasoning', () => {
  assert.equal(safeCodexItem({ type: 'reasoning', id: 'r', content: ['secret'] } as any, true), undefined);
  const command = safeCodexItem({ type: 'commandExecution', id: 'c', command: 'secret', aggregatedOutput: 'secret', status: 'completed' } as any, true);
  assert.equal(command?.text, 'Ran a command');
});

test('a comment addressed to both agents reaches each once and replies retain their provider', async (t) => {
  const { store, lanes, lane } = await setup(t);
  const threadId = 'both';
  const author = { kind: 'person' as const, ...owner };
  const text = '@claude @codex Please inspect this screen.';
  store.append(author, { type: 'thread.opened', thread: { id: threadId, anchor: { laneId: lane.id }, status: 'open', createdAt: 1 }, comment: { id: 'c1', threadId, text, author, mentions: parseMentions(text), createdAt: 1 } });
  assert.equal(lanes.waitingFor(lane.id, 'claude').length, 1);
  assert.equal(lanes.waitingFor(lane.id, 'codex').length, 1);
  lanes.handOver(lane.id, 'claude-session', 'claude');
  lanes.reply(threadId, 'Claude checked it.', 'done', { agent: 'claude' }, ((await lanes.context(threadId, { agent: 'claude' })) as { receipt: string }).receipt);
  assert.equal(lanes.waitingFor(lane.id, 'claude').length, 0);
  assert.equal(lanes.waitingFor(lane.id, 'codex').length, 1, 'Claude delivery/reply must not consume Codex request');
  lanes.handOver(lane.id, 'codex:session', 'codex');
  lanes.reply(threadId, 'Codex checked it.', 'done', { agent: 'codex', laneId: lane.id }, ((await lanes.context(threadId, { agent: 'codex' })) as { receipt: string }).receipt);
  store.append(author, { type: 'comment.added', comment: { id: 'c2', threadId, text: 'And now?', author, mentions: [], createdAt: Date.now() + 1 } });
  assert.equal(lanes.waitingFor(lane.id, 'claude').length, 1);
  assert.equal(lanes.waitingFor(lane.id, 'codex').length, 1);
  assert.equal(Object.values(store.state.comments).filter((c) => c.author.kind === 'agent' && c.author.agent === 'codex').length, 1);
});

test('MCP tool approval uses an explicit owner decision and accept response', async (t) => {
  const { service, updates, target, command } = await setup(t);
  await service.command(command('test mcp approval'), owner);
  await until(() => updates.at(-1)?.status?.requests?.length);
  const requestId = updates.at(-1)!.status!.requests![0]!.id;
  assert.equal((await service.command({ id: randomUUID(), target, action: 'answer', requestId, answer: 'allow' }, owner)).ok, true);
  await until(() => updates.at(-1)?.status?.phase === 'idle');
  assert.ok(updates.some((u) => u.items.some((i) => i.text.includes('Test approval: accept'))));
});

test('revoking shared chat access clears history and prevents new commands', async (t) => {
  const { store, lanes, service, target, lane, command } = await setup(t);
  lanes.here.host = 'mac';
  store.state.grants.mac = { editor: { level: 2, by: owner.id, at: 1 } };
  store.append({ kind: 'person', ...owner }, { type: 'lane.chatShared', laneId: lane.id, shared: true });
  const updates: ConversationUpdate[] = [];
  service.watch(target, 'editor', (u) => updates.push(u));
  assert.equal(updates[0]?.closed, undefined);
  store.append({ kind: 'person', ...owner }, { type: 'lane.chatShared', laneId: lane.id, shared: false });
  assert.equal(updates.at(-1)?.closed, 'This conversation is private.');
  assert.deepEqual(updates.at(-1)?.items, []);
  assert.equal((await service.command(command('do work'), { id: 'editor', name: 'Editor' })).ok, false);
});

test('an editor may prompt an awake runtime but cannot start a sleeping process', async (t) => {
  const { store, lanes, service, lane, command, updates } = await setup(t);
  lanes.here.host = 'mac';
  store.state.grants.mac = { editor: { level: 2, by: owner.id, at: 1 } };
  store.state.chatShared[lane.id] = true;
  const editor = { id: 'editor', name: 'Editor' };
  assert.match((await service.command(command('hello'), editor)).reason!, /asleep/);
  await service.command(command('hello'), owner);
  await until(() => updates.at(-1)?.status?.phase === 'idle');
  assert.equal((await service.command(command('editor question'), editor)).ok, true);
  await until(() => updates.at(-1)?.status?.phase === 'idle');
});

test('managed Codex waits for the checkout queue before starting its turn', async (t) => {
  const { service, lanes, lane, calls, command, updates } = await setup(t);
  let release!: () => void;
  const hold = lanes.serial(lane.id, () => new Promise<void>((r) => { release = r; }));
  await Promise.resolve(); await Promise.resolve();
  await service.command(command('hello'), owner);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 0);
  release(); await hold;
  await until(() => updates.at(-1)?.status?.phase === 'idle');
  assert.equal(calls.filter((c) => c.method === 'turn/start').length, 1);
});

test('recovery ends only Avec-owned orphan turns and never replays an uncertain prompt', async (t) => {
  const { store, lanes, lane, service, target, calls, factory } = await setup(t);
  await service.stop();
  lanes.onHook({ agent: 'codex', managed: true, cwd: lane.repoRoot, session_id: 'codex:orphan', hook_event_name: 'UserPromptSubmit' });
  store.setMeta(`conversation:${lane.id}:codex`, JSON.stringify({ threadId: 'orphan', interrupted: true, receipts: {}, items: [{ id: 'uncertain', at: 1, kind: 'owner', status: 'queued', text: 'Do not run twice' }] }));
  const recovered = new Conversations(store, lanes, () => '', factory);
  const updates: ConversationUpdate[] = []; recovered.watch(target, owner.id, (u) => updates.push(u));
  assert.equal(store.state.running['codex:orphan'], undefined);
  assert.equal(updates[0]?.items[0]?.status, 'failed');
  assert.equal(updates[0]?.status?.phase, 'error');
  assert.equal(calls.length, 0);
  await recovered.stop();
});

function leaveComment(store: Store, laneId: string, id: string, text: string, person = owner) {
  const author = { kind: 'person' as const, ...person };
  store.append(author, { type: 'thread.opened', thread: { id, anchor: { laneId }, status: 'open', createdAt: Date.now() }, comment: { id: `${id}-comment`, threadId: id, text, author, mentions: parseMentions(text), createdAt: Date.now() } });
}

test('an owner tag cold-starts Codex without a chat message and hands over the comment once', async (t) => {
  const { store, lane, service, calls, updates } = await setup(t);
  leaveComment(store, lane.id, 'ordinary', 'Just a note');
  leaveComment(store, lane.id, 'claude-only', '@claude hello');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 0);
  leaveComment(store, lane.id, 'cold', '@codex Please inspect this screen');
  await until(() => calls.some((c) => c.method === 'turn/start') && updates.at(-1)?.status?.phase === 'idle');
  assert.equal(calls.filter((c) => c.method === 'thread/start').length, 1);
  assert.match(calls.find((c) => c.method === 'turn/start')!.params.input[0].text, /Please inspect this screen/);
  assert.ok(store.state.deliveredByAgent['cold-comment:codex']);
  assert.equal(updates.at(-1)?.status?.connected, true);
  service.resumeWaiting();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.filter((c) => c.method === 'turn/start').length, 1);
});

test('a prompt-only editor tag cannot cold-start a process, but an owner wake delivers it', async (t) => {
  const { store, lanes, lane, service, target, calls, updates } = await setup(t);
  lanes.here.host = 'mac';
  store.state.grants.mac = { editor: { level: 2, by: owner.id, at: 1 } };
  leaveComment(store, lane.id, 'editor-cold', '@codex Inspect this', { id: 'editor', name: 'Editor' });
  service.resumeWaiting();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 0);
  assert.equal((await service.command({ id: randomUUID(), target, action: 'wake' }, owner)).ok, true);
  await until(() => !!store.state.deliveredByAgent['editor-cold-comment:codex'] && updates.at(-1)?.status?.phase === 'idle');
  assert.equal(calls.filter((c) => c.method === 'turn/start').length, 1);
});

test('restart picks up an undelivered owner tag without replaying it again', async (t) => {
  const { store, lanes, lane, service, factory, calls } = await setup(t);
  await service.stop();
  leaveComment(store, lane.id, 'restart-cold', '@codex Pick this up after restart');
  const resumed = new Conversations(store, lanes, () => '', factory);
  t.after(() => resumed.stop());
  resumed.resumeWaiting();
  resumed.resumeWaiting();
  await until(() => !!store.state.deliveredByAgent['restart-cold-comment:codex']);
  assert.equal(calls.filter((c) => c.method === 'thread/start').length, 1);
  await resumed.stop();
});

test('only owner approval can start Codex for a held comment', async (t) => {
  const { store, lanes, lane, calls, updates } = await setup(t);
  lanes.here.host = 'mac';
  leaveComment(store, lane.id, 'held', '@codex Review this', { id: 'visitor', name: 'Visitor' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 0);
  store.append({ kind: 'person', ...owner }, { type: 'comment.answered', commentId: 'held-comment', answer: 'approved' });
  await until(() => !!store.state.deliveredByAgent['held-comment:codex'] && updates.at(-1)?.status?.phase === 'idle');
  assert.equal(calls.filter((c) => c.method === 'thread/start').length, 1);
});

const desktopId = '11111111-2222-4333-8444-555555555555';
test('readable desktop batches quote multiline comments and never repeat a held original request', async (t) => {
  const { service, lanes, store, lane } = await setup(t);
  await service.stop();
  lanes.here.host = 'mac';
  leaveComment(store, lane.id, 'discussion', '@codex Private pending request', { id: 'visitor', name: 'Visitor' });
  const author = { kind: 'person' as const, ...owner };
  for (const [id, text] of [['one', '@codex Please check this\nSecond line'], ['two', 'Only review, no edits']] as const) {
    store.append(author, { type: 'comment.added', comment: { id, threadId: 'discussion', author, text, mentions: parseMentions(text), createdAt: Date.now() } });
  }
  const batch = lanes.desktopComments(lane.id, 'http://127.0.0.1:4759');
  assert.deepEqual(batch.comments.map((c) => c.id), ['one', 'two']);
  assert.ok(!batch.text.includes('Private pending request'));
  assert.match(batch.text, /<<<avec-comment-[0-9a-f]{16} one\n@codex Please check this\nSecond line\n/, 'fenced, as on every other path');
  assert.ok(batch.text.includes('http://127.0.0.1:4759/?local#'));
  assert.ok(batch.text.includes('cannot approve tool use'));
  assert.match(batch.line, /^Avec · 2 comments from Owner on /);
});

test('linked comments and follow-ups queue to desktop once, never to a sidebar or competing hook', async (t) => {
  const queued: string[] = [];
  let acknowledge!: () => void;
  const desktop: DesktopTransport = {
    async inspect() { return { threadId: desktopId, title: 'My app chat' }; },
    async queue(_cwd, id, text) { assert.equal(id, desktopId); queued.push(text); await new Promise<void>((r) => acknowledge = r); return randomUUID(); },
  };
  const { service, target, store, lane, lanes, calls, updates } = await setup(t, desktop);
  assert.equal((await service.command({ id: randomUUID(), target, action: 'link', threadId: desktopId }, owner)).ok, true);
  leaveComment(store, lane.id, 'desktop', '@codex Check the canvas');
  await until(() => queued.length === 1);
  assert.match(queued[0]!, /Written by "Owner" \(owner of this Mac\)/);
  assert.ok(queued[0]!.includes(`http://127.0.0.1:4747/?local#lane=${lane.id}&thread=desktop`));
  assert.equal(lanes.handOver(lane.id, 'some-other-chat', 'codex'), undefined);
  assert.equal(lanes.handOver(lane.id, `codex:${desktopId}`, 'codex'), undefined, 'queue alone owns delivery, including the linked hook');
  assert.equal(store.state.deliveredByAgent['desktop-comment:codex'], undefined, 'wait for queue acknowledgement');
  service.resumeWaiting();
  acknowledge();
  await until(() => !!store.state.deliveredByAgent['desktop-comment:codex']);
  assert.equal(queued.length, 1);
  assert.equal(calls.length, 0);
  assert.equal(updates.at(-1)?.status?.mode, 'attached');
  assert.equal(updates.at(-1)?.status?.desktopThreadId, desktopId);
  // The agent reads the first request before the follow-up arrives; its reply answers that read.
  const firstRead = (await lanes.context('desktop', { agent: 'codex' })) as { receipt: string };
  const author = { kind: 'person' as const, ...owner };
  store.append(author, { type: 'comment.added', comment: { id: 'followup', threadId: 'desktop', text: 'And this too', mentions: [], author, createdAt: Date.now() } });
  await new Promise((r) => setTimeout(r, 650));
  assert.equal(queued.length, 1, 'follow-up waits for the current batch reply');
  lanes.reply('desktop', 'First request done', 'done', { agent: 'codex' }, firstRead.receipt);
  await until(() => queued.length === 2);
  acknowledge();
  await until(() => !!store.state.deliveredByAgent['followup:codex']);
  assert.match(queued[1]!, /And this too/);
  assert.match(queued[1]!, /<<<avec-comment-[0-9a-f]{16} context desktop-comment\n@codex Check the canvas\n/, 'the original request, for context');
  assert.match(queued[1]!, /A follow-up to comment desktop-comment/);
  assert.equal((await service.command({ id: randomUUID(), target, action: 'new' }, owner)).ok, false);
  store.append(author, { type: 'agent.wakeAsked', laneId: lane.id, agent: 'codex' });
  assert.equal(calls.length, 0);
});

test('desktop linking is owner-only and validates the checkout before switching routing', async (t) => {
  const { service, target, store, lane, lanes } = await setup(t, {
    async inspect() { throw new Error('That Codex chat belongs to a different checkout.'); },
    async queue() { assert.fail('Must not queue'); },
  });
  lanes.here.host = 'mac';
  store.state.grants.mac = { editor: { level: 3, by: owner.id, at: 1 } };
  store.state.chatShared[lane.id] = true;
  const command: ConversationCommand = { id: randomUUID(), target, action: 'link', threadId: desktopId };
  assert.match((await service.command(command, { id: 'editor', name: 'Editor' })).reason!, /Only the owner/);
  assert.match((await service.command({ ...command, id: randomUUID() }, owner)).reason!, /different checkout/);
  assert.ok(!store.meta(desktopLinkKey(lane.id)));
});

test('desktop routing persists across restart and respects held comments and ordinary notes', async (t) => {
  const queued: string[] = [];
  const desktop: DesktopTransport = { async inspect() { return { threadId: desktopId, title: 'App' }; }, async queue(_cwd, _id, text) { queued.push(text); return randomUUID(); } };
  const { service, target, store, lane, lanes, factory, calls } = await setup(t, desktop);
  await service.command({ id: randomUUID(), target, action: 'link', threadId: desktopId }, owner);
  await service.stop();
  lanes.here.host = 'mac';
  store.setMeta(`permission-mode:codex:${desktopId}`, 'default'); // The chat's hooks said it asks before acting.
  leaveComment(store, lane.id, 'plain-native', 'Ordinary note');
  leaveComment(store, lane.id, 'held-native', '@codex Please check', { id: 'visitor', name: 'Visitor' });
  leaveComment(store, lane.id, 'restart-native', '@codex Deliver after restart');
  const resumed = new Conversations(store, lanes, () => 'http://127.0.0.1:4747', factory, desktop);
  t.after(() => resumed.stop());
  resumed.resumeWaiting();
  await until(() => !!store.state.deliveredByAgent['restart-native-comment:codex']);
  resumed.resumeWaiting();
  assert.equal(queued.length, 1);
  assert.doesNotMatch(queued[0]!, /Ordinary note|Please check/);
  lanes.reply('restart-native', 'Checked', 'done', { agent: 'codex' }, ((await lanes.context('restart-native', { agent: 'codex' })) as { receipt: string }).receipt);
  store.append({ kind: 'person', ...owner }, { type: 'comment.answered', commentId: 'held-native-comment', answer: 'approved' });
  await until(() => !!store.state.deliveredByAgent['held-native-comment:codex']);
  assert.equal(queued.length, 2);
  assert.equal(calls.length, 0);
});

test('uncertain desktop delivery is retained for review, never replayed or sent to the sidebar', async (t) => {
  let sends = 0;
  const desktop: DesktopTransport = { async inspect() { return { threadId: desktopId, title: 'App' }; }, async queue() { sends++; throw new Error('Timed out after queueing'); } };
  const { service, target, store, lane, lanes, factory, calls, updates } = await setup(t, desktop);
  await service.command({ id: randomUUID(), target, action: 'link', threadId: desktopId }, owner);
  leaveComment(store, lane.id, 'uncertain', '@codex Inspect');
  await until(() => updates.at(-1)?.status?.phase === 'error');
  assert.equal(store.state.deliveredByAgent['uncertain-comment:codex'], undefined);
  await service.stop();
  const resumed = new Conversations(store, lanes, () => 'http://127.0.0.1:4747', factory, desktop);
  t.after(() => resumed.stop());
  resumed.resumeWaiting();
  assert.equal(sends, 1);
  assert.equal(calls.length, 0);
  const retry: ConversationCommand = { id: randomUUID(), target, action: 'retry' };
  assert.equal((await resumed.command(retry, owner)).ok, true);
  await until(() => sends === 2);
  assert.equal((await resumed.command(retry, owner)).ok, true);
  assert.equal(sends, 2, 'the same explicit retry command cannot resend twice');
});

test('while delivery to Codex is paused, a waiting comment starts no turns', async (t) => {
  const { store, lanes, lane, service, target, calls, command } = await setup(t);
  await service.command(command('hello'), owner);
  lanes.work.pause(lane.id, 'codex'); // The owner pressed Stop on the canvas.
  leaveComment(store, lane.id, 'paused', '@codex Please check');
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(calls.filter((c) => c.method === 'turn/start').length <= 1, 'no empty turns in a loop');
  assert.equal(store.state.deliveredByAgent['paused-comment:codex'], undefined);
  void target;
});

test('a comment counts as delivered to Codex only once its turn has started', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-conversation-'));
  const root = join(dir, 'repo'); execFileSync('git', ['init', '-q', root]);
  writeFileSync(join(root, 'README.md'), '# Test'); execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init']);
  const store = new Store(join(dir, 'data')), lanes = new Lanes(store);
  lanes.here = { owners: new Set(['owner']) };
  const lane = lanes.register(root, 'owner');
  const calls: string[] = [];
  const service = new Conversations(store, lanes, () => 'http://127.0.0.1:4747', fakeCodex({ delay: 5, failStarts: 1, onCall: (m) => calls.push(m) }));
  t.after(async () => { await service.stop(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  leaveComment(store, lane.id, 'fails', '@codex Please inspect');
  await until(() => calls.includes('turn/start'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(store.state.deliveredByAgent['fails-comment:codex'], undefined, 'the start failed: not delivered');
  assert.deepEqual(lanes.waitingFor(lane.id, 'codex').map((c) => c.id), ['fails-comment'], 'it waits to be offered again');
});
