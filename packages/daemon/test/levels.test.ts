// One level per person per Mac: set once, under any of the Mac's names, it holds on every canvas; a room is told it
// only for people it has already shown this Mac.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { levelOn, type Actor, type Lane, type Op } from '@avec/protocol';
import { Lanes } from '../src/lanes.ts';
import { Levels } from '../src/levels.ts';
import { Store } from '../src/store.ts';

const jip: Actor = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Actor = { kind: 'person', id: 'p_anna', name: 'Anna' };
const cy: Actor = { kind: 'person', id: 'p_cy', name: 'Cy' };

function setup(t: { after: (f: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'avec-levels-'));
  const store = new Store(dir);
  const lanes = new Lanes(store);
  const levels = new Levels(store, lanes);
  t.after(() => { levels.stop(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.setMeta('macOwner', 'p_jip');
  lanes.knowRoom('cv_a', { host: 'host_a', owner: { id: 'p_jip', name: 'Jip' } }, 'p_local');
  lanes.knowRoom('cv_b', { host: 'host_b', owner: { id: 'p_jip', name: 'Jip' } }, 'p_local');
  const seq: Record<string, number> = { cv_a: 0, cv_b: 0 };
  const from = (canvas: string, actor: Actor, op: Op) => store.copyDown({ seq: ++seq[canvas]!, at: Date.now(), actor, op }, canvas);
  const kitchen: Lane = { id: 'lane_k', title: 'Kitchen', platform: 'web', repoRoot: '/k', branch: 'main', owner: 'p_local', createdAt: 1 };
  const garden: Lane = { ...kitchen, id: 'lane_g', title: 'Garden', repoRoot: '/g' };
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: kitchen });
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: garden });
  const note = (id: string, laneId: string): Op => ({ type: 'thread.opened', thread: { id, anchor: { laneId }, status: 'open', createdAt: 1 }, comment: { id: `c_${id}`, threadId: id, author: anna, text: 'hi', mentions: [], createdAt: 1 } });
  return { store, lanes, from, kitchen, garden, note };
}
const tick = () => new Promise((r) => setImmediate(r));
const levelOf = (store: Store, host: string, person: string) => store.state.grants[host]?.[person]?.level;

test('a level set under one room’s name holds on this Mac’s every project, and reaches a room only for people it showed', async (t) => {
  const { store, lanes, from, kitchen, garden, note } = setup(t);
  assert.equal(lanes.here.host, 'host_a', 'the first room’s name keeps this Mac’s levels');
  from('cv_b', anna, note('th_000001', garden.id));
  // The owner raises Anna on the Mac's own page, under B's name.
  store.append({ kind: 'person', id: 'p_local', name: 'Jip' }, { type: 'grant.changed', host: 'host_b', person: 'p_anna', level: 2 });
  assert.equal(store.state.grants.host_a?.p_anna?.level, 2, 'kept under this Mac’s own name for its levels');
  assert.equal(store.state.grants.host_b?.p_anna?.level, 2);
  assert.equal(levelOn(store.state, kitchen, 'p_anna', lanes.here), 2);
  assert.equal(levelOn(store.state, garden, 'p_anna', lanes.here), 2, 'the same on both projects');
  // Cy has never written in room B: raising him under A's name tells B nothing.
  store.append(jip, { type: 'grant.changed', host: 'host_a', person: 'p_cy', level: 2 });
  assert.equal(levelOf(store, 'host_b', 'p_cy'), undefined);
  // Once he writes in B, B is told his level there.
  from('cv_b', cy, { ...note('th_000002', garden.id), comment: { id: 'c_th_000002', threadId: 'th_000002', author: cy, text: 'hey', mentions: [], createdAt: 1 } } as Op);
  await tick();
  assert.equal(levelOf(store, 'host_b', 'p_cy'), 2);
  // Lowered again: everywhere.
  store.append(jip, { type: 'grant.changed', host: 'host_a', person: 'p_anna', level: 1 });
  assert.deepEqual([store.state.grants.host_a?.p_anna?.level, store.state.grants.host_b?.p_anna?.level], [1, 1]);
});

test('a grant by someone who is not this Mac’s owner is not copied anywhere', (t) => {
  const { store } = setup(t);
  store.append(anna, { type: 'grant.changed', host: 'host_b', person: 'p_anna', level: 3 });
  assert.equal(store.state.grants.host_a?.p_anna, undefined);
});
