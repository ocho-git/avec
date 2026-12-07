// Every id on a canvas is in one namespace: the room refuses an id another record holds, of any kind, and a take
// never stands for a lane.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { admit, apply, deviceIdFor, type DeviceKey, emptyState, fromHost, idHeld, laneOfTake, type Actor, type CanvasState, type Lane, type LogEntry, type Op } from '../src/index.ts';

const jip: Actor & { kind: 'person' } = { kind: 'person', id: 'p_jip', name: 'Jip' };
const lane = (id: string, host: string): Lane => ({ id, title: id, platform: 'web', repoRoot: 'x', branch: 'main', owner: 'p_jip', host, createdAt: 1 });
function put(state: CanvasState, op: Op, actor: Actor = { kind: 'system' }): void {
  apply(state, { seq: state.seq + 1, at: 1, actor, op } as LogEntry);
}

test('a take id another record holds is not a take, and a lane id is never resolved through a take', () => {
  const s = emptyState();
  put(s, { type: 'lane.registered', lane: lane('lane_aaaaaa', 'host_a') });
  put(s, { type: 'lane.registered', lane: lane('lane_bbbbbb', 'host_b') });
  put(s, { type: 'iteration.asked', iteration: { id: 'it_aaaaaa', laneId: 'lane_aaaaaa', anchor: { screenId: 'Home' }, prompt: 'x', count: 2 } }, jip);
  put(s, { type: 'iteration.planned', iterationId: 'it_aaaaaa', fromVersionId: 'v_000001', takes: [{ id: 'lane_bbbbbb', letter: 'A', direction: 'x' }, { id: 'tk_aaaaaa', letter: 'B', direction: 'y' }] });
  assert.equal(s.takeOf['lane_bbbbbb'], undefined, 'apply leaves a take under a lane’s id out');
  assert.deepEqual(s.iterations['it_aaaaaa']!.takes.map((t) => t.id), ['tk_aaaaaa']);
  assert.equal(laneOfTake(s, 'lane_bbbbbb'), undefined);
  // An old log that has one anyway: a lane's id still names the lane.
  s.takeOf['lane_bbbbbb'] = 'it_aaaaaa';
  assert.equal(laneOfTake(s, 'lane_bbbbbb'), undefined);
  // A lane under a take's id is not made.
  put(s, { type: 'lane.registered', lane: lane('tk_aaaaaa', 'host_b') });
  assert.equal(s.lanes['tk_aaaaaa'], undefined);
});

test('the room refuses an id any record holds, from a Mac and from a person', () => {
  const s = emptyState();
  put(s, { type: 'lane.registered', lane: lane('lane_aaaaaa', 'host_a') });
  put(s, { type: 'thread.opened', thread: { id: 'th_aaaaaa', anchor: { laneId: 'lane_aaaaaa' }, status: 'open', createdAt: 1 }, comment: { id: 'c_aaaaaa', threadId: 'th_aaaaaa', author: jip, text: 'hi', mentions: [], createdAt: 1 } }, jip);
  put(s, { type: 'iteration.asked', iteration: { id: 'it_aaaaaa', laneId: 'lane_aaaaaa', anchor: { screenId: 'Home' }, prompt: 'x', count: 2 } }, jip);
  for (const id of ['lane_aaaaaa', 'th_aaaaaa', 'c_aaaaaa', 'it_aaaaaa']) assert.ok(idHeld(s, id));
  const host = (op: Op) => fromHost({ seq: 1, at: 1, actor: { kind: 'system' }, op } as LogEntry, s, 'host_a', jip);
  assert.match(String(host({ type: 'iteration.planned', iterationId: 'it_aaaaaa', fromVersionId: 'v_000001', takes: [{ id: 'th_aaaaaa', letter: 'A', direction: 'x' }] })), /in use/, 'a take under a thread’s id');
  assert.match(String(host({ type: 'turn.started', turnId: 'c_aaaaaa', laneId: 'lane_aaaaaa', sessionId: 's' })), /reused/, 'a turn under a comment’s id');
  assert.match(String(host({ type: 'version.created', version: { id: 'it_aaaaaa', laneId: 'lane_aaaaaa', n: 1, kind: 'turn', tree: 't', files: [], summary: '', createdAt: 1 } as never })), /reused/, 'a version under an iteration’s id');
  assert.match(String(host({ type: 'lane.registered', lane: lane('th_aaaaaa', 'host_a') })), /reused/, 'a lane under a thread’s id');
  assert.match(String(host({ type: 'approval.needed', laneId: 'lane_aaaaaa', sessionId: 's', requestId: 'th_aaaaaa', tool: 'Bash', summary: 'x' })), /reused/, 'a request under a thread’s id');
  const person = (op: unknown) => admit(op as Op, s, jip);
  assert.match(String(person({ type: 'thread.opened', thread: { id: 'lane_aaaaaa', anchor: { laneId: 'lane_aaaaaa' } }, comment: { id: 'c_bbbbbb', text: 'x' } })), /reused/, 'a thread under a lane’s id');
  assert.match(String(person({ type: 'thread.opened', thread: { id: 'th_bbbbbb', anchor: { laneId: 'lane_aaaaaa' } }, comment: { id: 'th_bbbbbb', text: 'x' } })), /reused/, 'one id for the thread and its comment');
  assert.match(String(person({ type: 'comment.added', comment: { id: 'it_aaaaaa', threadId: 'th_aaaaaa', text: 'x' } })), /reused/, 'a comment under an iteration’s id');
  assert.match(String(person({ type: 'iteration.asked', iteration: { id: 'c_aaaaaa', laneId: 'lane_aaaaaa', anchor: { screenId: 'Home' }, prompt: 'x', count: 2 } })), /reused/, 'an iteration under a comment’s id');
});

test('a session’s id is in the namespace too, and stays on the lane it was started on', () => {
  const s = emptyState();
  put(s, { type: 'lane.registered', lane: lane('lane_aaaaaa', 'host_a') });
  put(s, { type: 'lane.registered', lane: lane('lane_cccccc', 'host_a') });
  put(s, { type: 'thread.opened', thread: { id: 'th_aaaaaa', anchor: { laneId: 'lane_aaaaaa' }, status: 'open', createdAt: 1 }, comment: { id: 'c_aaaaaa', threadId: 'th_aaaaaa', author: jip, text: 'hi', mentions: [], createdAt: 1 } }, jip);
  put(s, { type: 'turn.started', turnId: 'tn_aaaaaa', laneId: 'lane_aaaaaa', sessionId: 'ss_aaaaaa' });
  assert.ok(idHeld(s, 'ss_aaaaaa'));
  const host = (op: Op) => fromHost({ seq: 1, at: 1, actor: { kind: 'system' }, op } as LogEntry, s, 'host_a', jip);
  assert.equal(typeof host({ type: 'turn.started', turnId: 'tn_bbbbbb', laneId: 'lane_aaaaaa', sessionId: 'ss_aaaaaa' }), 'object', 'the next turn in the same session');
  assert.match(String(host({ type: 'turn.started', turnId: 'tn_bbbbbb', laneId: 'lane_cccccc', sessionId: 'ss_aaaaaa' })), /reused/, 'the session moved to another lane');
  assert.match(String(host({ type: 'turn.started', turnId: 'tn_bbbbbb', laneId: 'lane_aaaaaa', sessionId: 'th_aaaaaa' })), /reused/, 'a session under a thread’s id');
  assert.match(String(host({ type: 'turn.started', turnId: 'ss_bbbbbb', laneId: 'lane_aaaaaa', sessionId: 'ss_bbbbbb' })), /reused/, 'one id for the turn and its session');
  assert.match(String(admit({ type: 'thread.opened', thread: { id: 'ss_aaaaaa', anchor: { laneId: 'lane_aaaaaa' } }, comment: { id: 'c_bbbbbb', text: 'x' } } as never, s, jip)), /reused/, 'a thread under a session’s id');
  assert.match(String(host({ type: 'lane.registered', lane: lane('ss_aaaaaa', 'host_a') })), /reused/, 'a lane under a session’s id');
});

test('a thread carries only drawings on its own lane, in the room as on the Mac', () => {
  const s = emptyState();
  put(s, { type: 'lane.registered', lane: lane('lane_aaaaaa', 'host_a') });
  put(s, { type: 'lane.registered', lane: lane('lane_bbbbbb', 'host_b') });
  const stroke = (id: string, laneId: string) => ({ id, anchor: { laneId }, points: [[0, 0, 1]] as [number, number, number][], color: '#000', width: 2, author: jip, createdAt: 1 });
  put(s, { type: 'stroke.added', stroke: stroke('sk_aaaaaa', 'lane_aaaaaa') }, jip);
  put(s, { type: 'stroke.added', stroke: stroke('sk_bbbbbb', 'lane_bbbbbb') }, jip);
  const out = admit({ type: 'thread.opened', thread: { id: 'th_cccccc', anchor: { laneId: 'lane_aaaaaa' }, strokes: ['sk_aaaaaa', 'sk_bbbbbb'] }, comment: { id: 'c_cccccc', text: 'look' } } as never, s, jip);
  assert.ok(typeof out === 'object' && out.type === 'thread.opened');
  assert.deepEqual(out.thread.strokes, ['sk_aaaaaa']);
});

test('browsers offered before ids were their person’s do not count toward the twenty', () => {
  const s = emptyState();
  const keyOf = (): DeviceKey => {
    const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }) as DeviceKey;
    return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as DeviceKey;
  };
  const old = keyOf();
  for (let i = 0; i < 20; i++) put(s, { type: 'device.offered', personId: 'p_jip', deviceId: `dv_${String(i).padStart(24, '0')}`, publicKey: old, name: 'old' }, jip);
  const offer = (key: DeviceKey) => admit({ type: 'device.offered', deviceId: deviceIdFor(key, 'p_jip'), publicKey: key, name: 'new' } as never, s, jip);
  assert.equal(typeof offer(keyOf()), 'object', 'twenty old rows leave room');
  for (let i = 0; i < 20; i++) {
    const key = keyOf();
    put(s, { type: 'device.offered', personId: 'p_jip', deviceId: deviceIdFor(key, 'p_jip'), publicKey: key, name: 'b' }, jip);
  }
  assert.match(String(offer(keyOf())), /Too many/, 'twenty real ones do not');
});
