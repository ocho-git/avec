import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admit, replay, type Actor, type LogEntry, type Op } from '@avec/protocol';
import { framesAsOf } from '../src/model/versions.ts';
import { iterationLine, lastPicked, openIterations, pickedLine, takeRows } from '../src/model/takes.ts';
import { frame, map } from './helpers.ts';

const me: Actor = { kind: 'person', id: 'p1', name: 'Jip' };
const system: Actor = { kind: 'system' };
const lane = { id: 'lane', title: 'Test', platform: 'ios' as const, repoRoot: '/tmp/x', branch: 'main', owner: 'p1', agent: 'claude' as const, createdAt: 0 };
const version = (id: string, laneId: string, n: number) => ({ id, laneId, n, kind: 'turn' as const, tree: id, files: [], summary: '', createdAt: 0 });
const hash = (c: string) => c.repeat(64);

function entries(rows: [Actor, Op][]): LogEntry[] {
  return rows.map(([actor, op], i) => ({ seq: i + 1, at: 1000 + i, actor, op }));
}

const base: [Actor, Op][] = [
  [system, { type: 'lane.registered', lane }],
  [system, { type: 'version.created', version: version('v1', 'lane', 1) }],
  [system, { type: 'frame.captured', frame: frame('list', { screenId: 'List', stateId: 'default' }, { image: { hash: hash('1'), width: 1206, height: 2622, scale: 3 } }) }],
  [system, { type: 'frame.captured', frame: frame('empty', { screenId: 'List', stateId: 'empty' }, { image: { hash: hash('2'), width: 1206, height: 2622, scale: 3 } }) }],
  [system, { type: 'frame.captured', frame: frame('detail', { screenId: 'Detail', stateId: 'default' }, { image: { hash: hash('3'), width: 1206, height: 2622, scale: 3 } }) }],
  [me, { type: 'iteration.asked', iteration: { id: 'it_1', laneId: 'lane', anchor: { screenId: 'List', stateId: 'default' }, prompt: 'Try it as cards', count: 2 } }],
  [system, { type: 'iteration.planned', iterationId: 'it_1', fromVersionId: 'v1', takes: [{ id: 'tk_a', letter: 'A', direction: 'Cards: big cards' }, { id: 'tk_b', letter: 'B', direction: 'Rows: dense rows' }] }],
  [system, { type: 'take.updated', iterationId: 'it_1', takeId: 'tk_a', status: 'building' }],
  [system, { type: 'version.created', version: version('va', 'tk_a', 1) }],
  // Take A changed the list's default state and the detail screen; not the empty state.
  [system, { type: 'frame.captured', frame: frame('a-list', { screenId: 'List', stateId: 'default' }, { laneId: 'tk_a', versionId: 'va', image: { hash: hash('4'), width: 1206, height: 2622, scale: 3 }, change: { fromFrameId: 'list', boxes: [], ratio: 0.2 } }) }],
  [system, { type: 'frame.captured', frame: frame('a-detail', { screenId: 'Detail', stateId: 'default' }, { laneId: 'tk_a', versionId: 'va', image: { hash: hash('5'), width: 1206, height: 2622, scale: 3 }, change: { fromFrameId: 'detail', boxes: [], ratio: 0.1 } }) }],
  [system, { type: 'take.updated', iterationId: 'it_1', takeId: 'tk_a', status: 'ready', versionId: 'va', note: 'Made cards.' }],
];

test('a take keeps its stills to itself: the lane shows its own', () => {
  const state = replay(entries(base));
  assert.deepEqual(framesAsOf(state, 'lane').map((f) => f.id).sort(), ['detail', 'empty', 'list']);
  assert.deepEqual(state.laneVersions.lane, ['v1']);
  assert.deepEqual(state.laneVersions.tk_a, ['va']);
  assert.equal(state.takeOf.tk_a, 'it_1');
});

test('rows: the screen asked about first, then what a take changed elsewhere; untouched cells are empty', () => {
  const state = replay(entries(base));
  const rows = takeRows(state, state.iterations.it_1!, map);
  assert.deepEqual(rows.map((r) => r.key), ['screen:List/default', 'screen:List/empty', 'screen:Detail/default']);
  assert.deepEqual(rows[0]!.takes.map((f) => f?.id), ['a-list', undefined]);
  assert.equal(rows[0]!.original?.id, 'list');
  assert.equal(rows[0]!.changed, true);
  assert.equal(rows[1]!.changed, false);
  assert.equal(rows[0]!.title, 'List · Default');
});

test('where it stands', () => {
  const state = replay(entries(base));
  const it = state.iterations.it_1!;
  assert.equal(it.status, 'running');
  assert.equal(iterationLine(it), 'Building 1 of 2 takes…');
  const done = replay(entries([...base, [system, { type: 'take.updated', iterationId: 'it_1', takeId: 'tk_b', status: 'failed', note: 'It did not build.' }]]));
  assert.equal(done.iterations.it_1!.status, 'ready');
  assert.equal(iterationLine(done.iterations.it_1!), '1 of 2 ready. Pick one to bring it into the lane.');
  assert.equal(openIterations(done, 'lane').length, 1);
  const picked = replay(entries([...base, [me, { type: 'iteration.decided', iterationId: 'it_1', takeId: 'tk_a' }], [system, { type: 'iteration.ended', iterationId: 'it_1', outcome: 'picked', takeId: 'tk_a', versionId: 'v2' }]]));
  assert.equal(iterationLine(picked.iterations.it_1!), 'Picked A');
  assert.equal(openIterations(picked, 'lane').length, 0);
});

test('only someone who may prompt the agent can ask for takes or pick one', () => {
  const state = replay(entries(base.slice(0, 5)));
  const asked: Op = { type: 'iteration.asked', iteration: { id: 'it_abcdef12', laneId: 'lane', anchor: { screenId: 'List' }, prompt: 'Try', count: 3 } };
  const owner = admit(asked, state, me, () => false, 0, { owners: new Set(['p1']) });
  assert.equal(typeof owner, 'object');
  const friend = admit(asked, state, { kind: 'person', id: 'p2', name: 'Friend' }, () => false, 0, { owners: new Set(['p1']) });
  assert.match(String(friend), /Only people who may prompt/);
  assert.match(String(admit({ ...asked, iteration: { ...asked.iteration, count: 9 } } as Op, state, me, () => false, 0, { owners: new Set(['p1']) })), /2 to 4/);
  const running = replay(entries(base));
  assert.match(String(admit({ type: 'iteration.decided', iterationId: 'it_1', takeId: 'tk_b' }, running, me, () => false, 0, { owners: new Set(['p1']) })), /not ready/);
  assert.equal(typeof admit({ type: 'iteration.decided', iterationId: 'it_1', takeId: 'tk_a' }, running, me, () => false, 0, { owners: new Set(['p1']) }), 'object');
});

test('the lane\'s last pick, and its quiet line in the words of who asked for the takes', () => {
  const picked = replay(entries([...base,
    [system, { type: 'take.updated', iterationId: 'it_1', takeId: 'tk_b', status: 'ready' }],
    [me, { type: 'iteration.decided', iterationId: 'it_1', takeId: 'tk_b' }],
    [system, { type: 'iteration.ended', iterationId: 'it_1', outcome: 'picked', takeId: 'tk_b' }],
  ]));
  const it = lastPicked(picked, 'lane');
  assert.equal(it?.id, 'it_1');
  assert.equal(lastPicked(picked, 'other'), undefined);
  assert.equal(lastPicked(replay(entries(base)), 'lane'), undefined, 'takes still open are no pick');
  assert.equal(pickedLine(it!, new Set(['p1']), new Map()), 'Picked take B');
  assert.equal(pickedLine(it!, new Set(['p_owner']), new Map([['p1', 'Anna']])), 'Picked Anna’s take B');
});
