import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay, type ServerMessage } from '@avec/protocol';
import { threadRows } from '../src/model/inbox.ts';
import { laneFolder, laneTurnRunning, nobodyListening } from '../src/model/threads.ts';
import { daemonSource, type Socket } from '../src/store/daemon.ts';
import type { LogSource } from '../src/store/source.ts';
import { CanvasStore } from '../src/store/store.ts';
import { log } from './helpers.ts';

const lane = { id: 'lane', title: 'Test', platform: 'ios' as const, repoRoot: '/Users/someone/Developer/zwaailicht', branch: 'main', owner: 'local', createdAt: 0 };
const person = { kind: 'person' as const, personId: 'p' };
const ask = log([
  { type: 'lane.registered', lane },
  {
    type: 'thread.opened',
    thread: { id: 'th_1', anchor: { laneId: 'lane', screenId: 'List' }, status: 'open', createdAt: 1 },
    comment: { id: 'cm_1', threadId: 'th_1', author: person, text: '@claude tighten this', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 1 },
  },
] as never);

test('nobody is listening: no idle session and no running turn; unknown and the fixture never say so', () => {
  const state = replay(ask);
  assert.equal(nobodyListening(state, 'lane', []), true);
  assert.equal(nobodyListening(state, 'lane', ['lane']), false, 'an idle session waits for comments');
  assert.equal(nobodyListening(state, 'lane', null), false, 'not known yet');
  assert.equal(nobodyListening(state, 'lane', 'all'), false, 'the fixture');
  // A turn running in the lane: its agent comes to the next comment after it.
  state.turns['tu_1'] = { id: 'tu_1', laneId: 'lane', sessionId: 's', startedAt: 2, touched: [] };
  state.running['s'] = 'tu_1';
  assert.equal(laneTurnRunning(state, 'lane'), true);
  assert.equal(nobodyListening(state, 'lane', []), false);
});

test('the list says a waiting thread is unheard, and names the folder by its last name only', () => {
  const state = replay(ask);
  const seen = { has: () => true };
  assert.equal(threadRows(state, 'lane', seen, ['lane'])[0]?.stateText, 'Waiting for Claude');
  assert.equal(threadRows(state, 'lane', seen, [])[0]?.stateText, 'Waiting · nobody is listening');
  assert.equal(laneFolder(lane), 'zwaailicht');
});

function fakeSocket() {
  const socket: Socket = { onopen: null, onmessage: null, onclose: null, onerror: null, send: () => {}, close: () => socket.onclose?.({}) };
  return { socket, receive: (m: ServerMessage) => socket.onmessage?.({ data: JSON.stringify(m) }) };
}

test('who is listening is kept beside the state, and forgotten when the connection drops', (t) => {
  const fake = fakeSocket();
  const store = new CanvasStore();
  store.use(daemonSource({ open: () => fake.socket, retryMs: [60_000] }));
  // Closed whatever happens below, so a retry timer never outlives the test.
  t.after(() => store.close());
  assert.equal(store.getSnapshot().listening, null);
  fake.socket.onopen?.({});
  fake.receive({ t: 'welcome', canvasId: 'local', head: 0 });
  fake.receive({ t: 'listening', lanes: ['lane'] });
  assert.deepEqual(store.getSnapshot().listening, ['lane']);
  const rev = store.getSnapshot().rev;
  fake.receive({ t: 'listening', lanes: [] });
  assert.deepEqual(store.getSnapshot().listening, []);
  assert.equal(store.getSnapshot().rev, rev, 'not a change to the log');
  fake.socket.close();
  assert.equal(store.getSnapshot().listening, null);
  store.close();
});

test('a fixture counts as listening', () => {
  const store = new CanvasStore();
  const fixture: LogSource = { name: 'fixture', imageBase: '', start: () => ({ stop() {}, propose: async () => ({ ok: false, reason: '' }), upload: async () => ({ ok: false, reason: '' }) }) };
  store.use(fixture);
  assert.equal(store.getSnapshot().listening, 'all');
});
