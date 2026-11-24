import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay, type Actor, type LogEntry, type Op, type Rect } from '@avec/protocol';
import {
  agentWalks, DWELL, FADE, glide, nextPace, pace, restOn, samePath, STALE, STAY_AFTER_STILLS, STAY_AFTER_TURN, STILLS_PER_EDIT, WAIT_FOR_STILLS, type Places, type Stop,
} from '../src/model/agentwalk.ts';
import { frame } from './helpers.ts';

const me: Actor = { kind: 'person', id: 'p1', name: 'Jip' };
const claude: Actor = { kind: 'agent', agent: 'claude', laneId: 'lane', sessionId: 's1' };
const system: Actor = { kind: 'system' };
const lane = { id: 'lane', title: 'Test', platform: 'ios' as const, repoRoot: '/tmp/x', branch: 'main', owner: 'local', agent: 'claude' as const, createdAt: 0 };

/** Entries at the times given, in order. */
const at = (rows: [number, Actor, Op][]): LogEntry[] => rows.map(([t, actor, op], i) => ({ seq: i + 1, at: t, actor, op }));

const list = frame('list', { screenId: 'List', stateId: 'default' }, { sourceFile: 'App/List.swift', capturedAt: 10 });
const detail = frame('detail', { screenId: 'Detail', stateId: 'default' }, { sourceFile: 'App/Detail.swift', capturedAt: 20 });
const menu = frame('menu', { screenId: 'Menu', stateId: 'default' }, { capturedAt: 5 });

/** Stills in a row: the list, the detail beside it, the menu further off. The thread's pin is on the list's row. */
const rects: Record<string, Rect> = {
  'screen:List/default': { x: 0, y: 0, width: 400, height: 800 },
  'screen:Detail/default': { x: 500, y: 0, width: 400, height: 800 },
  'screen:Menu/default': { x: 2000, y: 0, width: 400, height: 800 },
  'screen:Far/default': { x: 9000, y: 0, width: 400, height: 800 },
};
const places: Places = {
  pin: (id) => (id === 'th1' ? { x: 120, y: 600, box: { x: 20, y: 600, width: 100, height: 40 } } : undefined),
  still: (s) => rects[s],
  newest: () => 'screen:Detail/default',
};

const base: [number, Actor, Op][] = [
  [0, system, { type: 'lane.registered', lane }],
  [1, system, { type: 'frame.captured', frame: list }],
  [2, system, { type: 'frame.captured', frame: detail }],
  [3, system, { type: 'frame.captured', frame: menu }],
  [100, me, { type: 'thread.opened', thread: { id: 'th1', anchor: { laneId: 'lane', screenId: 'List', stateId: 'default', element: 'List.row.1' }, status: 'open', createdAt: 100 }, comment: { id: 'c1', threadId: 'th1', author: me, text: '@claude bigger', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 100 } }],
];

const keys = (stops: readonly Stop[]) => stops.map((s) => s.key);

test('a turn from a comment starts at its pin, then its element, then the stills its edits show in', () => {
  const state = replay(at([
    ...base,
    [1000, claude, { type: 'comment.delivered', commentId: 'c1', sessionId: 's1' }],
    [1001, claude, { type: 'turn.started', turnId: 't1', laneId: 'lane', sessionId: 's1' }],
    // The file the list draws, and that the detail and menu also ran.
    [2000, claude, { type: 'file.changed', laneId: 'lane', sessionId: 's1', path: 'App/List.swift', tool: 'Edit', stills: ['screen:Menu/default', 'screen:Detail/default'] }],
    [2500, claude, { type: 'file.changed', laneId: 'lane', sessionId: 's1', path: 'App/List.swift', tool: 'Edit' }],
    [3000, claude, { type: 'file.changed', laneId: 'lane', sessionId: 's1', path: '.avec/map.json', tool: 'Write' }],
  ]));
  const [walk, ...rest] = agentWalks(state, 'lane', places, 4000);
  assert.equal(rest.length, 0);
  assert.equal(walk!.agent, 'claude');
  assert.equal(walk!.working, true);
  // The list first (it draws the file), then the nearer of the others. The same file again, and a file no still runs, add nothing.
  assert.deepEqual(keys(walk!.stops), ['pin:th1', 'element:th1', 'still:screen:List/default', 'still:screen:Detail/default', 'still:screen:Menu/default']);
  assert.deepEqual([walk!.stops[1]!.x, walk!.stops[1]!.y], [70, 620]);
});

test('an edit visits at most a few stills, nearest first, and a still out of this view is passed by', () => {
  const stills = ['screen:Far/default', 'screen:Menu/default', 'screen:Detail/default', 'screen:List/default', 'screen:Gone/default'];
  const state = replay(at([
    ...base,
    [1000, claude, { type: 'turn.started', turnId: 't1', laneId: 'lane', sessionId: 's1' }],
    [2000, claude, { type: 'file.changed', laneId: 'lane', sessionId: 's1', path: 'App/Model.swift', tool: 'Edit', stills }],
  ]));
  const walk = agentWalks(state, 'lane', places, 3000)[0]!;
  // No comment: it starts on the newest still, the detail. Then the nearest three, the far one left out.
  assert.equal(walk.stops[0]!.key, 'still:screen:Detail/default');
  assert.equal(walk.stops.length, STILLS_PER_EDIT); // The detail is one of the three, and "already there".
  assert.deepEqual(keys(walk.stops), ['still:screen:Detail/default', 'still:screen:List/default', 'still:screen:Menu/default']);
});

test('a comment handed over while the agent was idle starts the next turn; one from an earlier turn does not', () => {
  const state = replay(at([
    ...base,
    [500, claude, { type: 'turn.started', turnId: 't0', laneId: 'lane', sessionId: 's1' }],
    [600, claude, { type: 'comment.delivered', commentId: 'c1', sessionId: 's1' }],
    [700, claude, { type: 'turn.ended', laneId: 'lane', sessionId: 's1', summary: '' }],
    [5000, claude, { type: 'turn.started', turnId: 't1', laneId: 'lane', sessionId: 's1' }],
  ]));
  const walks = agentWalks(state, 'lane', places, 5100);
  assert.deepEqual(walks.map((w) => [w.turnId, w.stops[0]!.key]), [['t1', 'still:screen:Detail/default']]);

  const rewoken = replay(at([
    ...base,
    [500, claude, { type: 'turn.started', turnId: 't0', laneId: 'lane', sessionId: 's1' }],
    [700, claude, { type: 'turn.ended', laneId: 'lane', sessionId: 's1', summary: '' }],
    [4000, claude, { type: 'comment.delivered', commentId: 'c1', sessionId: 's1' }],
    [4001, claude, { type: 'turn.started', turnId: 't1', laneId: 'lane', sessionId: 's1' }],
  ]));
  assert.equal(agentWalks(rewoken, 'lane', places, 4100)[0]!.stops[0]!.key, 'pin:th1');
});

test('after the turn it settles where the new stills changed most, then leaves', () => {
  const changed = frame('list2', { screenId: 'List', stateId: 'default' }, {
    versionId: 'v2', capturedAt: 30_000, change: { fromFrameId: 'list', ratio: 0.1, boxes: [{ x: 10, y: 10, width: 10, height: 10 }, { x: 100, y: 200, width: 100, height: 50 }] },
  });
  const same = frame('detail2', { screenId: 'Detail', stateId: 'default' }, { versionId: 'v2', capturedAt: 31_000 });
  const rows: [number, Actor, Op][] = [
    ...base,
    [1000, claude, { type: 'comment.delivered', commentId: 'c1', sessionId: 's1' }],
    [1001, claude, { type: 'turn.started', turnId: 't1', laneId: 'lane', sessionId: 's1' }],
    [5000, system, { type: 'version.created', version: { id: 'v2', laneId: 'lane', n: 2, kind: 'turn', tree: 'x', turnId: 't1', files: [], summary: '', createdAt: 5000 } }],
    [5000, claude, { type: 'turn.ended', laneId: 'lane', sessionId: 's1', versionId: 'v2', summary: 'Done' }],
  ];
  const ended = replay(at(rows));
  // Waiting for the stills: still there, no longer working.
  const waiting = agentWalks(ended, 'lane', places, 6000)[0]!;
  assert.equal(waiting.working, false);
  assert.equal(waiting.leaving, false);
  assert.equal(waiting.leaveAt, 5000 + WAIT_FOR_STILLS);

  const captured = replay(at([...rows, [30_000, system, { type: 'frame.captured', frame: changed }], [31_000, system, { type: 'frame.captured', frame: same }]]));
  const walk = agentWalks(captured, 'lane', places, 32_000)[0]!;
  // Only the still that changed, at the middle of its biggest change.
  assert.deepEqual(walk.stops.at(-1), { key: 'change:list2', x: 150, y: 225 });
  assert.equal(walk.leaveAt, 31_000 + STAY_AFTER_STILLS);
  assert.equal(agentWalks(captured, 'lane', places, 31_000 + STAY_AFTER_STILLS)[0]!.leaving, true);
  assert.equal(agentWalks(captured, 'lane', places, 31_000 + STAY_AFTER_STILLS + FADE).length, 0);

  // Stills that come after it stopped waiting do not bring it back.
  const late = { ...changed, id: 'late', capturedAt: 5000 + WAIT_FOR_STILLS + 1 };
  const after = replay(at([...rows, [late.capturedAt, system, { type: 'frame.captured', frame: late }]]));
  assert.equal(agentWalks(after, 'lane', places, late.capturedAt + 1000).length, 0);
});

test('a turn that made no version leaves soon after it ends; one not heard of for an hour is not shown', () => {
  const state = replay(at([
    ...base,
    [1000, claude, { type: 'turn.started', turnId: 't1', laneId: 'lane', sessionId: 's1' }],
    [2000, claude, { type: 'turn.ended', laneId: 'lane', sessionId: 's1', summary: '' }],
  ]));
  assert.equal(agentWalks(state, 'lane', places, 2000 + STAY_AFTER_TURN - 1)[0]!.leaving, false);
  assert.equal(agentWalks(state, 'lane', places, 2000 + STAY_AFTER_TURN)[0]!.leaving, true);

  const stuck = replay(at([...base, [1000, claude, { type: 'turn.started', turnId: 't1', laneId: 'lane', sessionId: 's1' }]]));
  assert.equal(agentWalks(stuck, 'lane', places, 1000 + STALE).length, 1);
  assert.equal(agentWalks(stuck, 'lane', places, 1001 + STALE).length, 0);
  assert.equal(agentWalks(stuck, 'other', places, 2000).length, 0);
});

test('the reducer keeps every edit in order with its stills', () => {
  const state = replay(at([
    ...base,
    [1000, claude, { type: 'turn.started', turnId: 't1', laneId: 'lane', sessionId: 's1' }],
    [2000, claude, { type: 'file.changed', laneId: 'lane', sessionId: 's1', path: 'a', tool: 'Edit', stills: ['screen:List/default'] }],
    [3000, claude, { type: 'file.changed', laneId: 'lane', sessionId: 's1', path: 'a', tool: 'Edit' }],
  ]));
  assert.deepEqual(state.turns.t1!.touched, ['a']);
  assert.deepEqual(state.turns.t1!.edits, [{ path: 'a', at: 2000, stills: ['screen:List/default'] }, { path: 'a', at: 3000 }]);
});

// Pace ---------------------------------------------------------------------------------------------

const stops = (n: number): Stop[] => Array.from({ length: n }, (_, i) => ({ key: `s${i}`, x: i * 100, y: 0 }));

test('a fresh turn is walked from its start; one already going is joined where it is', () => {
  assert.equal(pace(undefined, stops(3), 0, 5000).index, 0);
  assert.equal(pace(undefined, stops(3), 0, 60_000).index, 2);
});

test('each stop is held for a while, and a cursor far behind skips ahead', () => {
  let p = pace(undefined, stops(2), 0, 0);
  p = pace(p, stops(2), 0, DWELL - 1);
  assert.equal(p.index, 0);
  assert.equal(nextPace(p, stops(2)), DWELL);
  p = pace(p, stops(2), 0, DWELL);
  assert.deepEqual(p, { key: 's1', index: 1, since: DWELL });
  assert.equal(nextPace(p, stops(2)), undefined);
  // Six more stops came in at once: it goes to the third from last, not the next.
  p = pace(p, stops(8), 0, 2 * DWELL);
  assert.equal(p.key, 's5');
});

test('when its stop leaves the view, the cursor takes the one in its place', () => {
  const p = pace({ key: 'gone', index: 1, since: 0 }, stops(3), 0, 100);
  assert.deepEqual(p, { key: 's1', index: 1, since: 100 });
});

test('small helpers', () => {
  assert.equal(glide(0), 0);
  assert.equal(glide(1), 1);
  assert.equal(glide(0.5), 0.5);
  assert.ok(glide(0.1) < 0.1);
  const [x, y] = restOn({ x: 0, y: 0, width: 100, height: 100 }, 'screen:List/default');
  assert.ok(x >= 32 && x <= 68 && y >= 28 && y <= 58);
  assert.deepEqual(restOn({ x: 0, y: 0, width: 100, height: 100 }, 'a'), restOn({ x: 0, y: 0, width: 100, height: 100 }, 'a'));
  assert.ok(samePath('ios/App/List.swift', 'App/List.swift'));
  assert.ok(!samePath('App/List.swift', 'App/Lists.swift'));
});
