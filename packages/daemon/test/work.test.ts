import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMentions } from '@avec/protocol';
import { Store } from '../src/store.ts';
import { Lanes } from '../src/lanes.ts';
import { nativeMessage, nativeUnsent } from '../src/native.ts';
import { SourceRefresh, assertCaptureTree } from '../src/refresh.ts';
const person = { kind: 'person' as const, id: 'owner', name: 'Owner' };
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'avec-work-')), root = join(dir, 'repo');
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(join(root, 'view.txt'), 'original');
  const store = new Store(join(dir, 'data')), lanes = new Lanes(store);
  lanes.here = { owners: new Set([person.id]) };
  const lane = lanes.register(root, person.id);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = (id: string, text: string, open = false) => {
    const comment = { id, threadId: 'thread', text, author: person, mentions: parseMentions(text), createdAt: Date.now() - 1000 };
    store.append(person, open ? { type: 'thread.opened', thread: { id: 'thread', anchor: { laneId: lane.id }, status: 'open', createdAt: 1 }, comment } : { type: 'comment.added', comment });
  };
  return { store, lanes, lane, root, add };
}
for (const agent of ['claude', 'codex'] as const) test(`${agent}: reply acknowledges its read, never a racing follow-up; retry is idempotent`, async (t) => {
  const { lanes, lane, add, store } = setup(t);
  add('a', `@${agent} Change title`, true);
  const read = await lanes.context('thread', { agent }) as { receipt: string };
  add('b', 'Also change spacing');
  lanes.reply('thread', 'Title updated', 'done', { agent }, read.receipt);
  assert.deepEqual(lanes.waitingFor(lane.id, agent).map((c) => c.id), ['b']);
  const seq = store.state.seq;
  lanes.reply('thread', 'Title updated', 'done', { agent }, read.receipt);
  assert.equal(store.state.seq, seq);
  assert.throws(() => lanes.reply('thread', 'Wrong provider', 'done', { agent: agent === 'codex' ? 'claude' : 'codex' }, read.receipt), /receipt/);
});
test('shared queue survives recovery, serializes providers and respects Stop', async (t) => {
  const { lanes, lane, add, store } = setup(t);
  add('a', '@claude @codex Check title', true);
  const a = lanes.work.reserve(lane.id, 'claude', 'session', lanes.waitingFor(lane.id, 'claude'))!;
  assert.ok(a);
  const recovered = new Lanes(store);
  assert.equal(recovered.work.get(lane.id, 'claude')?.id, a.id);
  assert.equal(lanes.work.reserve(lane.id, 'codex', 'codex:session', lanes.waitingFor(lane.id, 'codex')), undefined);
  lanes.work.pause(lane.id, 'claude');
  assert.equal(lanes.work.get(lane.id, 'claude')?.phase, 'paused');
  lanes.work.resume(lane.id, 'claude');
  lanes.handOver(lane.id, 'session', 'claude');
  lanes.reply('thread', 'Checked', 'done', { agent: 'claude' }, ((await lanes.context('thread', { agent: 'claude' })) as { receipt: string }).receipt);
  assert.ok(lanes.work.reserve(lane.id, 'codex', 'codex:session', lanes.waitingFor(lane.id, 'codex')));
});
test('Claude native adapter binds one chat, batches comments, requires ack and never replays an uncertain poll', async (t) => {
  const { store, lanes, root, lane, add } = setup(t);
  const call = (action: string, extra = {}) => nativeMessage(store, lanes, 'http://127.0.0.1:4747', { cwd: root, session: 'session-one', action, ...extra }) as any;
  assert.equal(call('hello').connected, true);
  assert.equal(call('hello', { session: 'session-two' }).connected, false);
  add('a', '@claude First change', true); add('b', 'Second change');
  const first = call('poll');
  assert.match(first.text, /First change/); assert.match(first.text, /Second change/);
  assert.equal(store.state.deliveredByAgent['a:claude'], undefined);
  assert.equal(call('poll').text, undefined);
  assert.equal(lanes.handOver(lane.id, 'session-two'), undefined);
  call('ack', { batch: first.batch });
  const read = await lanes.context('thread', { agent: 'claude', sessionId: 'session-one' }) as any;
  add('c', 'Third change');
  call('pause');
  lanes.reply('thread', 'First two done', 'done', { agent: 'claude', sessionId: 'session-one' }, read.receipt);
  assert.equal(call('poll').text, undefined, 'Stop keeps pending work paused');
  call('resume');
  assert.match(call('poll').text, /Third change/);
});
test('Claude native adapter: a poll answer that never arrived is offered again; a lost ack is confirmed by the next call', async (t) => {
  const { store, lanes, root, add } = setup(t);
  const body = (action: string, extra = {}) => ({ cwd: root, session: 'session-one', action, ...extra });
  const call = (action: string, extra = {}) => nativeMessage(store, lanes, 'http://127.0.0.1:4747', body(action, extra)) as any;
  call('hello');
  add('a', '@claude First change', true);
  const lost = call('poll');
  assert.match(lost.text, /First change/);
  nativeUnsent(store, lanes, body('poll'), lost.batch); // The connection closed before the answer was written.
  assert.equal(store.state.deliveredByAgent['a:claude'], undefined);
  const again = call('poll');
  assert.match(again.text, /First change/, 'offered again');
  assert.notEqual(again.batch, lost.batch);
  nativeUnsent(store, lanes, body('poll'), lost.batch); // A stale batch id changes nothing.
  assert.equal(call('poll').text, undefined, 'the new batch still stands');
  // The mod submitted it, but its ack was lost; the next call carries it.
  call('poll', { ack: again.batch });
  assert.ok(store.state.deliveredByAgent['a:claude']);
  nativeUnsent(store, lanes, body('poll'), again.batch);
  assert.ok(store.state.deliveredByAgent['a:claude'], 'a confirmed batch is never let go');
});
test('quiet Git changes refresh without hooks and never pretend to be agent edits', async (t) => {
  const { store, lanes, root, lane } = setup(t);
  const refresh = new SourceRefresh(lanes);
  const before = store.state.versions[store.state.laneVersions[lane.id]!.at(-1)!]!.tree;
  refresh.check(lane, 0);
  writeFileSync(join(root, 'view.txt'), 'new');
  assert.equal(refresh.check(lane, 1000), undefined);
  assert.equal(refresh.check(lane, 5000), undefined);
  const id = refresh.check(lane, 6000)!;
  assert.ok(id);
  assert.equal(store.state.versions[id]?.sessionId, undefined);
  assert.equal(refresh.check(lane, 12000), undefined);
  await assert.rejects(assertCaptureTree(root, before), /Source changed/);
  await assertCaptureTree(root, store.state.versions[id]!.tree);
});
test('pausing an idle provider does not block the other provider', (t) => {
  const { lanes, lane, add } = setup(t);
  lanes.work.pause(lane.id, 'claude');
  add('a', '@codex Check', true);
  assert.ok(lanes.work.reserve(lane.id, 'codex', 'codex:session', lanes.waitingFor(lane.id, 'codex')));
});
test('owner resume can retry a refused submit, but queued work is not blindly replayed', (t) => {
  const { lanes, lane, add } = setup(t);
  add('a', '@claude Check', true);
  lanes.work.reserve(lane.id, 'claude', 'session', lanes.waitingFor(lane.id));
  lanes.work.pause(lane.id, 'claude');
  lanes.work.resume(lane.id, 'claude');
  assert.equal(lanes.work.get(lane.id, 'claude'), undefined);
  const batch = lanes.work.reserve(lane.id, 'claude', 'session', lanes.waitingFor(lane.id))!;
  lanes.handOver(lane.id, 'session');
  lanes.work.pause(lane.id, 'claude'); lanes.work.resume(lane.id, 'claude');
  assert.equal(lanes.work.get(lane.id, 'claude')?.id, batch.id);
  assert.equal(lanes.work.reserve(lane.id, 'claude', 'session', []), undefined);
});
