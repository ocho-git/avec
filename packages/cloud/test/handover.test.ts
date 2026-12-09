// A lane moves from one Mac to another only for the same person, on the same canvas, once the old Mac's link is
// revoked (core.ts `mayHandOver`), and the room holds it for that person. Never anyone else's lane.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { laneClaims, type Lane, type LogEntry } from '@avec/protocol';
import { Room, mayHandOver, type HostRecord, type Person } from '../src/core.ts';

const jip: Person = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Person = { kind: 'person', id: 'p_anna', name: 'Anna' };
const lane: Lane = { id: 'lane_kitchen01', title: 'Kitchen', platform: 'web', platforms: ['web'], repoRoot: '/x/Kitchen', branch: 'main', owner: 'p_local', agent: 'claude', createdAt: 1 };
const entry = (seq: number, l: Lane = lane): LogEntry => ({ seq, at: seq, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: l } });

function world(records: Record<string, HostRecord>) {
  const kept: LogEntry[] = [];
  const room = new Room('c_kitchen', { load: () => kept, append: (e) => void kept.push(e), logId: () => 'log' });
  const send = (host: string, who: Person, entries: LogEntry[]) => {
    const handOver = new Map(laneClaims(entries, room.state, host, who.id, room.markOf(host)).filter((c) => mayHandOver(room.state.lanes[c.laneId], records[c.from], who, 'c_kitchen')).map((c) => [c.laneId, c.from] as const));
    return room.forward(host, who, entries, Date.now(), false, handOver);
  };
  return { room, send };
}

test('the same person’s new Mac takes over a lane once the old one’s link is revoked; the old one then sends nothing about it', () => {
  const records: Record<string, HostRecord> = { host_old: { person: 'p_jip', canvas: 'c_kitchen', revoked: true } };
  const { room, send } = world(records);
  records.host_old!.revoked = false;
  assert.deepEqual(send('host_old', jip, [entry(1)]).refused, []);
  records.host_old!.revoked = true;
  assert.deepEqual(send('host_new', jip, [entry(1, { ...lane, branch: 'next' })]).refused, []);
  assert.equal(room.state.lanes[lane.id]!.host, 'host_new');
  assert.equal(room.state.lanes[lane.id]!.branch, 'next');
  assert.match(send('host_old', jip, [entry(2, { ...lane, branch: 'back' })]).refused[0]?.reason ?? '', /another Mac/);
});

test('refused: another person’s Mac, an old link still live, an old link of another canvas, a lane the room holds for someone else', () => {
  for (const [what, record, who, held] of [
    ['another person’s Mac', { person: 'p_jip', canvas: 'c_kitchen', revoked: true }, anna, jip],
    ['an old link still live', { person: 'p_jip', canvas: 'c_kitchen', revoked: false }, jip, jip],
    ['an old link of another canvas', { person: 'p_jip', canvas: 'c_other', revoked: true }, jip, jip],
    ['a lane held for someone else', { person: 'p_jip', canvas: 'c_kitchen', revoked: true }, jip, anna],
  ] as const) {
    const { room, send } = world({ host_old: { ...record, revoked: false } });
    assert.deepEqual(send('host_old', held, [entry(1)]).refused, [], what);
    const records = { host_old: record };
    const handOver = new Map(laneClaims([entry(1)], room.state, 'host_new', held.id).filter((c) => mayHandOver(room.state.lanes[c.laneId], records[c.from as 'host_old'], who, 'c_kitchen')).map((c) => [c.laneId, c.from] as const));
    const result = room.forward('host_new', who, [entry(1, { ...lane, branch: 'mine' })], Date.now(), false, handOver);
    assert.match(result.refused[0]?.reason ?? '', /another Mac/, what);
    assert.equal(room.state.lanes[lane.id]!.host, 'host_old', what);
  }
  // Told to hand over all the same, the room still holds the lane for its person only.
  const { room, send } = world({});
  send('host_old', anna, [entry(1)]);
  const result = room.forward('host_new', jip, [entry(1)], Date.now(), false, new Map([[lane.id, 'host_old']]));
  assert.match(result.refused[0]?.reason ?? '', /another Mac/);
  assert.equal(room.state.lanes[lane.id]!.host, 'host_old');
});

test('a handover names the Mac it moves from: a lane that went to a live Mac meanwhile is not taken', () => {
  const records: Record<string, HostRecord> = { host_old: { person: 'p_jip', canvas: 'c_kitchen', revoked: true }, host_live: { person: 'p_jip', canvas: 'c_kitchen', revoked: false } };
  const { room, send } = world(records);
  records.host_old!.revoked = false;
  send('host_old', jip, [entry(1)]);
  records.host_old!.revoked = true;
  // Looked up while the lane was under the revoked Mac; then the live Mac took it over before this batch applied.
  const handOver = new Map(laneClaims([entry(1)], room.state, 'host_new', jip.id).filter((c) => mayHandOver(room.state.lanes[c.laneId], records[c.from], jip, 'c_kitchen')).map((c) => [c.laneId, c.from] as const));
  assert.deepEqual(send('host_live', jip, [entry(1, { ...lane, branch: 'live' })]).refused, []);
  assert.equal(room.state.lanes[lane.id]!.host, 'host_live');
  const result = room.forward('host_new', jip, [entry(1, { ...lane, branch: 'taken' })], Date.now(), false, handOver);
  assert.match(result.refused[0]?.reason ?? '', /another Mac/);
  assert.equal(room.state.lanes[lane.id]!.host, 'host_live');
  // Claims are read only from entries the room has not looked at, and only for lanes it holds for that person.
  assert.deepEqual(laneClaims([entry(1)], room.state, 'host_new', jip.id, 1), []);
  assert.deepEqual(laneClaims([entry(2)], room.state, 'host_new', 'p_anna'), []);
});
