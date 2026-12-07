import { memoryCache } from '../src/store/logcache.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LogEntry, ServerMessage } from '@avec/protocol';
import { currentFrames, replay } from '@avec/protocol';
import { gridLayout } from '../src/layout/grid.ts';
import { daemonSource, type Socket } from '../src/store/daemon.ts';
import type { LogSource, SourceSink, SourceStatus } from '../src/store/source.ts';
import { CanvasStore } from '../src/store/store.ts';
import { repeatFrames } from '../src/store/stress.ts';
import { frame, log, map } from './helpers.ts';

const entries = log([
  { type: 'lane.registered', lane: { id: 'lane', title: 'Test', platform: 'ios', repoRoot: '/tmp/x', branch: 'main', owner: 'local', createdAt: 0 } },
  { type: 'map.updated', laneId: 'lane', map },
  { type: 'frame.captured', frame: frame('list', { screenId: 'List', stateId: 'default' }) },
  { type: 'frame.captured', frame: frame('open-0', { screenId: 'List', flowId: 'open', stepIndex: 0 }) },
  { type: 'frame.captured', frame: frame('detail', { screenId: 'Detail', stateId: 'default' }) },
]);

/** A source the test drives by hand. */
function manual(name: 'fixture' | 'daemon' = 'fixture') {
  let sink: SourceSink | null = null;
  let stopped = false;
  const source: LogSource = {
    name,
    imageBase: name === 'daemon' ? 'http://127.0.0.1:4747' : '',
    start(s) {
      sink = s;
      return { stop: () => void (stopped = true), propose: () => Promise.resolve({ ok: true, seq: 0 }), upload: () => Promise.resolve({ ok: false, reason: 'no' }) };
    },
  };
  return { source, sink: () => sink!, stopped: () => stopped };
}

test('the store replays entries from a source and tells its listeners', () => {
  const store = new CanvasStore();
  const m = manual();
  let calls = 0;
  store.subscribe(() => calls++);
  store.use(m.source);
  const before = store.getSnapshot().rev;
  assert.equal(m.sink().entries(entries), true);
  m.sink().status('ready');
  const snap = store.getSnapshot();
  assert.equal(snap.state.seq, 5);
  assert.equal(snap.source, 'fixture');
  assert.equal(snap.status, 'ready');
  assert.ok(snap.rev > before);
  assert.ok(calls >= 2);
  assert.deepEqual(snap.state, replay(entries));
});

test('entries the store already has are skipped; a gap is refused', () => {
  const store = new CanvasStore();
  const m = manual();
  store.use(m.source);
  m.sink().entries(entries.slice(0, 3));
  assert.equal(m.sink().entries(entries.slice(1, 4)), true);
  assert.equal(store.getSnapshot().state.seq, 4);
  assert.equal(m.sink().seq(), 4);
  const gap: LogEntry = { ...entries[4]!, seq: 9 };
  assert.equal(m.sink().entries([gap]), false);
  assert.equal(store.getSnapshot().state.seq, 4);
});

test('the store falls back to the next source when the first never works', () => {
  const store = new CanvasStore();
  const daemon = manual('daemon');
  const fixture = manual('fixture');
  store.useFirst([daemon.source, fixture.source]);
  assert.equal(store.getSnapshot().source, 'daemon');
  assert.equal(store.getSnapshot().imageBase, 'http://127.0.0.1:4747');
  daemon.sink().status('failed');
  assert.ok(daemon.stopped());
  assert.equal(store.getSnapshot().source, 'fixture');
  assert.equal(store.getSnapshot().imageBase, '');
  fixture.sink().entries(entries);
  assert.equal(store.getSnapshot().state.seq, 5);
  // The source that was dropped can no longer write.
  daemon.sink().entries(entries);
  daemon.sink().status('ready');
  assert.notEqual(store.getSnapshot().status, 'ready');
});

/** A stand-in socket that records what the client sends. */
function fakeSocket() {
  const sent: unknown[] = [];
  let closed = false;
  const socket: Socket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: (data) => void sent.push(data === 'ping' ? data : JSON.parse(data)),
    close: () => {
      if (closed) return;
      closed = true;
      socket.onclose?.({});
    },
  };
  const receive = (message: ServerMessage) => socket.onmessage?.({ data: JSON.stringify(message) });
  return { socket, sent, receive, closed: () => closed };
}

function recorder(startSeq = 0) {
  const got: LogEntry[] = [];
  const statuses: SourceStatus[] = [];
  const resets = { count: 0 };
  let seq = startSeq;
  const sink: SourceSink = {
    seq: () => seq,
    entries(list) {
      for (const e of list) {
        if (e.seq <= seq) continue;
        if (e.seq !== seq + 1) return false;
        seq = e.seq;
        got.push(e);
      }
      return true;
    },
    reset() {
      seq = 0;
      got.length = 0;
      resets.count++;
    },
    status: (s) => void statuses.push(s),
  };
  return { sink, got, statuses, resets };
}

test('the daemon client says hello with the last entry it has, then takes entries', () => {
  const fake = fakeSocket();
  let url = '';
  const source = daemonSource({ open: (u) => ((url = u), fake.socket) });
  const r = recorder(2);
  const { stop } = source.start(r.sink);
  assert.equal(url, 'ws://127.0.0.1:4747/sync');
  fake.socket.onopen?.({});
  assert.deepEqual(fake.sent, [{ t: 'hello', canvasId: 'local', since: 2 }]);
  fake.receive({ t: 'welcome', canvasId: 'local', head: 5 });
  assert.deepEqual(r.statuses, ['connecting']);
  fake.receive({ t: 'entries', entries: entries.slice(2) });
  assert.deepEqual(r.got.map((e) => e.seq), [3, 4, 5]);
  assert.equal(r.statuses.at(-1), 'ready');
  stop();
  assert.ok(fake.closed());
});

test('a page that held a log which has since been replaced starts over from the new one', async () => {
  const sockets = [fakeSocket(), fakeSocket()];
  let opened = 0;
  const r = recorder();
  const { stop } = daemonSource({ open: () => sockets[opened++]!.socket, retryMs: [1] }).start(r.sink);
  sockets[0]!.socket.onopen?.({});
  sockets[0]!.receive({ t: 'welcome', canvasId: 'local', head: 5, logId: 'old-log' });
  sockets[0]!.receive({ t: 'entries', entries });
  assert.equal(r.got.length, 5);
  sockets[0]!.socket.close(); // The daemon restarts, with another log behind it.
  await new Promise((resolve) => setTimeout(resolve, 10));
  sockets[1]!.socket.onopen?.({});
  assert.deepEqual(sockets[1]!.sent, [{ t: 'hello', canvasId: 'local', since: 5 }]);
  sockets[1]!.receive({ t: 'welcome', canvasId: 'local', head: 9, logId: 'new-log' });
  assert.equal(r.resets.count, 1, 'what it held is dropped');
  assert.deepEqual(sockets[1]!.sent.at(-1), { t: 'hello', canvasId: 'local', since: 0 }, 'and it asks for the new log from the start');
  sockets[1]!.receive({ t: 'welcome', canvasId: 'local', head: 9, logId: 'new-log' });
  sockets[1]!.receive({ t: 'entries', entries: entries.slice(0, 3) });
  assert.deepEqual(r.got.map((e) => e.seq), [1, 2, 3]);
  assert.equal(r.resets.count, 1, 'the same log again is not a reason to start over');
  stop();
});

test('a log shorter than what the page holds also means it was replaced', () => {
  const fake = fakeSocket();
  const r = recorder(40);
  const { stop } = daemonSource({ open: () => fake.socket }).start(r.sink);
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 12 });
  assert.equal(r.resets.count, 1);
  assert.deepEqual(fake.sent.at(-1), { t: 'hello', canvasId: 'local', since: 0 });
  stop();
});

test('the daemon client is ready at once when there is nothing to catch up on', () => {
  const fake = fakeSocket();
  const r = recorder(5);
  const { stop } = daemonSource({ open: () => fake.socket }).start(r.sink);
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 5 });
  assert.equal(r.statuses.at(-1), 'ready');
  stop();
});

test('a daemon that is not there fails quietly, once, and is not retried', async () => {
  let opened = 0;
  const fake = fakeSocket();
  const r = recorder();
  const { stop } = daemonSource({ open: () => (opened++, fake.socket), retryMs: [1] }).start(r.sink);
  fake.socket.onerror?.({});
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(r.statuses, ['connecting', 'failed']);
  assert.equal(opened, 1);
  stop();
});

test('a daemon that never answers is given up on', async () => {
  const fake = fakeSocket();
  const r = recorder();
  const { stop } = daemonSource({ open: () => fake.socket, welcomeTimeoutMs: 5 }).start(r.sink);
  fake.socket.onopen?.({});
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(r.statuses.at(-1), 'failed');
  assert.ok(fake.closed());
  stop();
});

test('a connection that worked and then dropped is retried from the last entry', async () => {
  const sockets = [fakeSocket(), fakeSocket()];
  let opened = 0;
  const r = recorder();
  const { stop } = daemonSource({ open: () => sockets[opened++]!.socket, retryMs: [1] }).start(r.sink);
  const first = sockets[0]!;
  first.socket.onopen?.({});
  first.receive({ t: 'welcome', canvasId: 'local', head: 3 });
  first.receive({ t: 'entries', entries: entries.slice(0, 3) });
  first.socket.close();
  assert.equal(r.statuses.at(-1), 'reconnecting');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(opened, 2);
  const second = sockets[1]!;
  second.socket.onopen?.({});
  assert.deepEqual(second.sent, [{ t: 'hello', canvasId: 'local', since: 3 }]);
  second.receive({ t: 'welcome', canvasId: 'local', head: 5 });
  second.receive({ t: 'entries', entries: entries.slice(3) });
  assert.deepEqual(r.got.map((e) => e.seq), [1, 2, 3, 4, 5]);
  assert.equal(r.statuses.at(-1), 'ready');
  stop();
});

test('a gap in what the daemon sends makes the client start again from what it has', async () => {
  const sockets = [fakeSocket(), fakeSocket()];
  let opened = 0;
  const r = recorder();
  const { stop } = daemonSource({ open: () => sockets[opened++]!.socket, retryMs: [1] }).start(r.sink);
  sockets[0]!.socket.onopen?.({});
  sockets[0]!.receive({ t: 'welcome', canvasId: 'local', head: 5 });
  sockets[0]!.receive({ t: 'entries', entries: [entries[0]!, entries[2]!] });
  assert.ok(sockets[0]!.closed());
  await new Promise((resolve) => setTimeout(resolve, 20));
  sockets[1]!.socket.onopen?.({});
  assert.deepEqual(sockets[1]!.sent, [{ t: 'hello', canvasId: 'local', since: 1 }]);
  stop();
});

test('messages that are not part of the protocol are ignored', () => {
  const fake = fakeSocket();
  const r = recorder();
  const { stop } = daemonSource({ open: () => fake.socket }).start(r.sink);
  fake.socket.onopen?.({});
  fake.socket.onmessage?.({ data: 'not json' });
  fake.socket.onmessage?.({ data: JSON.stringify({ t: 'entries' }) });
  fake.socket.onmessage?.({ data: new Uint8Array(4) });
  assert.deepEqual(r.got, []);
  assert.deepEqual(r.statuses, ['connecting']);
  stop();
});

test('repeating frames gives the number asked for, in a log that still replays', () => {
  const big = repeatFrames(entries, 100);
  const state = replay(big);
  const frames = currentFrames(state, 'lane');
  assert.equal(frames.length, 100);
  assert.equal(new Set(frames.map((f) => f.id)).size, 100);
  const layout = gridLayout({ frames, map: state.maps.lane });
  assert.equal(layout.frames.length, 100);
  // Every copy is its own screen, so it gets its own group and name.
  assert.equal(layout.groups.length, 67);
  assert.equal(layout.groups.at(-1)?.title, 'List');
});

test('repeating to fewer frames than there are changes nothing', () => {
  assert.deepEqual(repeatFrames(entries, 2), entries);
});

test('proposals go over the socket and come back as an ack or a reason', async () => {
  const fake = fakeSocket();
  const r = recorder();
  const handle = daemonSource({ open: () => fake.socket }).start(r.sink);
  const op = { type: 'thread.resolved' as const, threadId: 'th_aaaaaaaa' };
  assert.deepEqual(await handle.propose(op), { ok: false, reason: 'Not connected to the Mac that holds this canvas.' });
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 0 });
  const first = handle.propose(op);
  const second = handle.propose(op);
  const sent = fake.sent.filter((m): m is { t: 'propose'; id: string; op: unknown } => (m as { t: string }).t === 'propose');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0]!.op, op);
  fake.receive({ t: 'reject', id: sent[1]!.id, reason: 'There is no such thread.' });
  fake.receive({ t: 'ack', id: sent[0]!.id, seq: 7 });
  assert.deepEqual(await first, { ok: true, seq: 7 });
  assert.deepEqual(await second, { ok: false, reason: 'There is no such thread.' });
  handle.stop();
});

test('a proposal still waiting when the connection drops is answered, not left hanging', async () => {
  const fake = fakeSocket();
  const handle = daemonSource({ open: () => fake.socket, retryMs: [60_000] }).start(recorder().sink);
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 0 });
  const pending = handle.propose({ type: 'thread.reopened', threadId: 'th_aaaaaaaa' });
  fake.socket.close();
  const result = await pending;
  assert.equal(result.ok, false);
  handle.stop();
});

test('the fixture takes proposals itself, setting the author and the tags', async () => {
  const { fixtureSource } = await import('../src/store/fixture.ts');
  const store = new CanvasStore();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(entries))) as typeof fetch;
  try {
    store.use(fixtureSource());
    await new Promise((r) => setTimeout(r, 10));
    const result = await store.propose({
      type: 'thread.opened',
      thread: { id: 'th_aaaaaaaa', anchor: { laneId: 'lane', screenId: 'List' }, status: 'open', createdAt: 0 },
      comment: { id: 'cm_aaaaaaaa', threadId: 'th_aaaaaaaa', author: { kind: 'system' }, text: 'hi @claude', mentions: [], createdAt: 0 },
    });
    assert.deepEqual(result, { ok: true, seq: 6 });
    const c = store.getSnapshot().state.comments.cm_aaaaaaaa!;
    assert.equal(c.author.kind, 'person');
    assert.deepEqual(c.mentions, [{ kind: 'agent', agent: 'claude' }]);
  } finally {
    globalThis.fetch = realFetch;
    store.close();
  }
});

test('welcome without its promised history reconnects instead of waiting forever', async () => {
  const fake = fakeSocket();
  const r = recorder();
  const { stop } = daemonSource({ open: () => fake.socket, welcomeTimeoutMs: 5, retryMs: [1000] }).start(r.sink);
  try {
    fake.socket.onopen?.({});
    fake.receive({ t: 'welcome', canvasId: 'local', head: 3 });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(r.statuses.at(-1), 'reconnecting');
    assert.ok(fake.closed());
  } finally { stop(); }
});

test('partial replay stays visible when the remainder stalls', async () => {
  const fake = fakeSocket();
  const r = recorder();
  const { stop } = daemonSource({ open: () => fake.socket, welcomeTimeoutMs: 5, retryMs: [1000] }).start(r.sink);
  try {
    fake.socket.onopen?.({});
    fake.receive({ t: 'welcome', canvasId: 'local', head: 5 });
    fake.receive({ t: 'entries', entries: entries.slice(0, 3) });
    assert.deepEqual(r.got.map(e => e.seq), [1, 2, 3], 'drawn as it comes');
    assert.notEqual(r.statuses.at(-1), 'ready', 'but not caught up yet');
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(r.statuses.at(-1), 'reconnecting');
    assert.deepEqual(r.got.map(e => e.seq), [1, 2, 3]);
    assert.equal(r.resets.count, 0);
  } finally { stop(); }
});

test('a line that stops answering is dropped and tried again; a page coming back checks at once and retries without waiting', async () => {
  const sockets = [fakeSocket(), fakeSocket(), fakeSocket()];
  let opened = 0;
  const handlers = new Set<() => void>();
  const page = { on: (h: () => void) => (handlers.add(h), () => void handlers.delete(h)) };
  const r = recorder();
  const { stop } = daemonSource({ open: () => sockets[opened++]!.socket, heartbeatMs: 20, answerMs: 30, retryMs: [60_000], page }).start(r.sink);
  sockets[0]!.socket.onopen?.({});
  sockets[0]!.receive({ t: 'welcome', canvasId: 'local', head: 0, pong: true });
  assert.equal(r.statuses.at(-1), 'ready');
  // Nothing more comes back: no close event either, as when a laptop sleeps.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(sockets[0]!.sent.includes('ping'), 'it pinged');
  assert.equal(r.statuses.at(-1), 'reconnecting', 'and gave up on the silent line');
  assert.equal(opened, 1, 'the next try waits its pause');
  for (const h of handlers) h(); // The page is back online.
  assert.equal(opened, 2, 'tried again at once');
  stop();
});

test('progress said beside the log shows in the state, over what an older log said', () => {
  const store = new CanvasStore();
  const m = manual('daemon');
  store.use(m.source);
  m.sink().entries([{ seq: 1, at: 100, actor: { kind: 'system' }, op: { type: 'capture.updated', laneId: 'lane_a', versionId: 'v_1', phase: 'updating' } }]);
  m.sink().progress?.({ work: {}, captures: { lane_a: { versionId: 'v_1', phase: 'ready', at: 200 } } });
  assert.equal(store.getSnapshot().state.captures?.['lane_a']?.phase, 'ready');
});

test('the store says which part of the state an op touched: a comment moves threads, not stills', () => {
  const store = new CanvasStore();
  const m = manual('daemon');
  store.use(m.source);
  m.sink().entries(entries);
  const before = store.getSnapshot().revs;
  const n = store.getSnapshot().state.seq;
  m.sink().entries([{ seq: n + 1, at: 1, actor: { kind: 'system' }, op: { type: 'thread.opened', thread: { id: 'th_revs0001', anchor: { laneId: 'lane_zw' }, status: 'open', createdAt: 1 }, comment: { id: 'c_revs0001', threadId: 'th_revs0001', author: { kind: 'system' }, text: 'hi', mentions: [], createdAt: 1 } } }]);
  const after = store.getSnapshot().revs;
  assert.equal(after.threads, before.threads + 1);
  assert.equal(after.frames, before.frames, 'the layout of stills need not be worked out again');
  assert.equal(after.versions, before.versions);
});

test('a page that opens again reads the log kept in the browser and asks only for what is new; a replaced log starts over', async (t) => {
  const cache = memoryCache();
  const first = new CanvasStore({ cache });
  t.after(() => first.stop());
  const fake = fakeSocket();
  first.use(daemonSource({ open: () => fake.socket }));
  await new Promise((r) => setTimeout(r, 0));
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 5, logId: 'log-a' });
  fake.receive({ t: 'entries', entries });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal([...cache.held.values()][0]?.entries.length, 5, 'kept in the browser');

  // Opened again: the kept log first, then hello from there.
  const again = new CanvasStore({ cache });
  t.after(() => again.stop());
  const fake2 = fakeSocket();
  again.use(daemonSource({ open: () => fake2.socket }));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(again.getSnapshot().state.seq, 0, 'nothing kept is shown before the welcome says whose it is');
  fake2.socket.onopen?.({});
  assert.deepEqual(fake2.sent[0], { t: 'hello', canvasId: 'local', since: 5 }, 'only what is new is asked for');
  fake2.receive({ t: 'welcome', canvasId: 'local', head: 5, logId: 'log-a' });
  assert.equal(again.getSnapshot().state.seq, 5, 'the same log: drawn from the browser');

  // Opened again, and the log on the other side was replaced: what was kept goes, and it asks from the start.
  const third = new CanvasStore({ cache });
  t.after(() => third.stop());
  const fake3 = fakeSocket();
  third.use(daemonSource({ open: () => fake3.socket }));
  await new Promise((r) => setTimeout(r, 0));
  fake3.socket.onopen?.({});
  fake3.receive({ t: 'welcome', canvasId: 'local', head: 2, logId: 'log-b' });
  assert.equal(third.getSnapshot().state.seq, 0);
  assert.equal(cache.held.size, 0);
  assert.deepEqual(fake3.sent.at(-1), { t: 'hello', canvasId: 'local', since: 0 });
});

test('a daemon that never said it answers pings is not judged by them; a hidden tab’s slow beat with answers stays alive', async () => {
  const fake = fakeSocket();
  const handlers = new Set<() => void>();
  const page = { on: (h: () => void) => (handlers.add(h), () => void handlers.delete(h)) };
  const r = recorder();
  const { stop } = daemonSource({ open: () => fake.socket, heartbeatMs: 10, answerMs: 15, page }).start(r.sink);
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 0 }); // An older daemon: no `pong: true`.
  for (const h of handlers) h(); // Back to the tab.
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(r.statuses.at(-1), 'ready', 'never dropped for silence it was not asked to break');
  assert.ok(!fake.sent.includes('ping'), 'and never pinged');
  stop();
});

test('a room canvas kept in the browser is shown only to the person it was kept for; a refused connection clears it and shows the gate', async (t) => {
  const cache = memoryCache();
  const room = (open: () => Socket) => daemonSource({ name: 'room', canvasId: 'c1', url: 'wss://avec.dev/c/c1/sync', open, retryMs: [60_000] });
  const first = new CanvasStore({ cache });
  t.after(() => first.stop());
  const a = fakeSocket();
  first.use(room(() => a.socket));
  await new Promise((r) => setTimeout(r, 0));
  a.socket.onopen?.({});
  a.receive({ t: 'welcome', canvasId: 'c1', head: 5, logId: 'L', person: 'p_anna' });
  a.receive({ t: 'entries', entries });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal([...cache.held.values()][0]?.person, 'p_anna');
  const key = [...cache.held.keys()][0]!;

  // Someone else in the same browser.
  const second = new CanvasStore({ cache });
  t.after(() => second.stop());
  const b = fakeSocket();
  second.use(room(() => b.socket));
  await new Promise((r) => setTimeout(r, 0));
  b.socket.onopen?.({});
  b.receive({ t: 'welcome', canvasId: 'c1', head: 5, logId: 'L', person: 'p_bo' });
  assert.equal(second.getSnapshot().state.seq, 0, 'Bo never sees what was kept for Anna');
  assert.deepEqual(b.sent.at(-1), { t: 'hello', canvasId: 'c1', since: 0 });

  // Anna again, but the room refuses her now (taken off, signed out): nothing is shown, and it is gone.
  cache.append(key, 'L', entries, 'p_anna');
  const third = new CanvasStore({ cache });
  t.after(() => third.stop());
  const c = fakeSocket();
  third.use(room(() => c.socket));
  await new Promise((r) => setTimeout(r, 0));
  c.socket.close();
  assert.equal(third.getSnapshot().state.seq, 0);
  assert.equal(third.getSnapshot().status, 'failed', 'the page shows its gate');
  assert.equal(cache.held.size, 0, 'what was kept is gone');
});

test('progress no longer said is gone from the page', () => {
  const store = new CanvasStore();
  const m = manual('daemon');
  store.use(m.source);
  m.sink().progress?.({ work: {}, captures: { lane_a: { versionId: 'v_1', phase: 'updating', at: 2 } } });
  assert.equal(store.getSnapshot().state.captures?.['lane_a']?.phase, 'updating');
  m.sink().progress?.({ work: {}, captures: {} }); // Its Mac left.
  assert.equal(store.getSnapshot().state.captures?.['lane_a'], undefined);
});

test('ready means caught up to the head the welcome named', () => {
  const fake = fakeSocket();
  const r = recorder();
  const { stop } = daemonSource({ open: () => fake.socket }).start(r.sink);
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 5 });
  fake.receive({ t: 'entries', entries: entries.slice(0, 2) });
  assert.notEqual(r.statuses.at(-1), 'ready', 'two of five is not caught up');
  fake.receive({ t: 'entries', entries: entries.slice(2) });
  assert.equal(r.statuses.at(-1), 'ready');
  stop();
});

test('a browser slow to read its kept copy does not hold up the connection for long', async (t) => {
  const stuck = { load: () => new Promise<undefined>(() => {}), append: () => {}, clear: () => {} };
  const store = new CanvasStore({ cache: stuck });
  t.after(() => store.stop());
  let opened = false;
  const fake = fakeSocket();
  store.use(daemonSource({ open: () => ((opened = true), fake.socket) }));
  await new Promise((r) => setTimeout(r, 1700));
  assert.ok(opened, 'it connected anyway');
});

test('a still whose details are kept beside the log gets its regions and change boxes from /details once they come', async () => {
  const store = new CanvasStore();
  const m = manual('daemon');
  store.use(m.source);
  const hash = 'd'.repeat(32);
  const region = { kind: 'Button', label: 'Menu', frame: { x: 1, y: 2, width: 3, height: 4 } };
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { asked.push(url); return new Response(JSON.stringify({ regions: [region], boxes: [{ x: 0, y: 0, width: 5, height: 5 }] })); }) as typeof fetch;
  try {
    const kept = { ...frame('kept', { screenId: 'List', stateId: 'default' }), regions: [], details: hash, change: { fromFrameId: 'list', boxes: [], ratio: 0.2 } };
    const twin = { ...frame('twin', { screenId: 'Detail', stateId: 'default' }), regions: [], details: hash };
    m.sink().entries(log([...entries.map((e) => e.op), { type: 'frames.captured', common: { ...kept, id: undefined }, frames: [{ id: 'kept' }] }, { type: 'frame.captured', frame: twin }]));
    assert.deepEqual(store.getSnapshot().state.frames.kept!.regions, [], 'shown at once, with no regions yet');
    const rev = store.getSnapshot().revs.frames;
    await new Promise((resolve) => setTimeout(resolve, 100));
    const filled = store.getSnapshot().state.frames.kept!;
    assert.deepEqual(filled.regions, [region]);
    assert.deepEqual(filled.change?.boxes, [{ x: 0, y: 0, width: 5, height: 5 }]);
    assert.deepEqual(store.getSnapshot().state.frames.twin!.regions, [region]);
    assert.deepEqual(asked, [`http://127.0.0.1:4747/details/${hash}`], 'asked once for both');
    assert.ok(store.getSnapshot().revs.frames > rev, 'the frames are drawn again');
  } finally { globalThis.fetch = real; }
});
