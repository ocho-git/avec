import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScreenMap } from '@avec/protocol';
import { FLOWS, flowsLayout, OTHER_SCREENS } from '../src/layout/flows.ts';
import { intersects } from '../src/viewport/math.ts';
import { frame } from './helpers.ts';

// A small app: a list, a detail, a menu, and a settings screen in no flow.
const map: ScreenMap = {
  version: 1,
  app: { name: 'Test' },
  screens: [
    { id: 'List', title: 'List', states: [{ id: 'full', title: 'Full' }, { id: 'empty', title: 'Empty' }] },
    { id: 'Detail', title: 'Detail', states: [{ id: 'live', title: 'Live' }] },
    { id: 'Menu', title: 'Menu', states: [{ id: 'default', title: 'Default' }] },
    { id: 'Settings', title: 'Settings', states: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] },
  ],
  transitions: [],
  flows: [
    { id: 'open', title: 'Open one', steps: [{ screen: 'List', state: 'full' }, { screen: 'Detail', tap: 'List.row.*' }, { screen: 'List', state: 'full', tap: 'Detail.back' }] },
    { id: 'search', title: 'Search', steps: [{ screen: 'List', state: 'full' }, { screen: 'Menu', tap: 'List.search', type: 'Dam' }, { screen: 'Detail', tap: 'Menu.result.0' }] },
  ],
};

const previews = [
  frame('list-empty', { screenId: 'List', stateId: 'empty' }),
  frame('list-full', { screenId: 'List', stateId: 'full' }),
  frame('detail-live', { screenId: 'Detail', stateId: 'live' }),
  frame('menu', { screenId: 'Menu', stateId: 'default' }),
  frame('set-b', { screenId: 'Settings', stateId: 'b' }),
  frame('set-a', { screenId: 'Settings', stateId: 'a' }),
];
const steps = [
  frame('open-0', { screenId: 'List', stateId: 'full', flowId: 'open', stepIndex: 0 }),
  frame('open-1', { screenId: 'Detail', flowId: 'open', stepIndex: 1 }),
  frame('open-2', { screenId: 'List', stateId: 'full', flowId: 'open', stepIndex: 2 }),
  frame('search-0', { screenId: 'List', stateId: 'full', flowId: 'search', stepIndex: 0 }),
  frame('search-1', { screenId: 'Menu', flowId: 'search', stepIndex: 1 }),
  // search step 2 was never reached.
];
const frames = [...previews, ...steps];

test('one row per flow, in map order, each with its title', () => {
  const layout = flowsLayout({ frames, map });
  assert.equal(layout.view, 'flows');
  assert.deepEqual(layout.groups.slice(0, 2).map((g) => [g.id, g.title]), [['flow:open', 'Open one'], ['flow:search', 'Search']]);
  assert.ok(layout.groups[1]!.y > layout.groups[0]!.y + layout.groups[0]!.height);
});

test('steps run left to right by step index, at one height', () => {
  const layout = flowsLayout({ frames, map });
  const row = layout.frames.filter((p) => p.frame.subject.flowId === 'open');
  assert.deepEqual(row.map((p) => p.frame.id), ['open-0', 'open-1', 'open-2']);
  assert.deepEqual(row.map((p) => p.x), [0, 402 + FLOWS.stepGap, 2 * (402 + FLOWS.stepGap)]);
  assert.ok(row.every((p) => p.y === row[0]!.y));
});

test('a screen\'s states stack under the first step of the flow that shows it, in map order', () => {
  const layout = flowsLayout({ frames, map });
  const under = (key: string) => layout.frames.filter((p) => p.key.startsWith(`${key}/`)).map((p) => [p.frame.id, p.y]);
  const top = 874 + FLOWS.stateGap;
  assert.deepEqual(under('open#0'), [['list-full', top], ['list-empty', top + 874 + FLOWS.stateGap]]);
  assert.deepEqual(under('open#1'), [['detail-live', top]]);
  // The list shows again at step 2: its states are not repeated.
  assert.deepEqual(under('open#2'), []);
  // Every placement has its own key, though the same still sits in more than one row.
  const keys = layout.frames.map((p) => p.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(layout.frames.filter((p) => p.frame.id === 'list-full').length, 2);
});

test('what was tapped, and typed, sits between the steps', () => {
  const layout = flowsLayout({ frames, map });
  const open = layout.frames.filter((p) => p.frame.subject.flowId === 'open');
  const c = layout.connectors.find((x) => x.key === 'open#1')!;
  assert.equal(c.tap, 'List.row.*');
  assert.equal(c.type, undefined);
  assert.equal(c.x, open[0]!.x + open[0]!.width);
  assert.equal(c.width, FLOWS.stepGap);
  assert.deepEqual(layout.connectors.find((x) => x.key === 'search#1'), { key: 'search#1', x: 402, y: layout.groups[1]!.y + FLOWS.connectorY, width: FLOWS.stepGap, tap: 'List.search', type: 'Dam' });
  assert.equal(layout.connectors.filter((x) => x.key.startsWith('open#')).length, 2);
});

test('a step the walk did not reach keeps its place, named by its screen', () => {
  const layout = flowsLayout({ frames, map });
  assert.deepEqual(layout.missing.map((m) => [m.key, m.title]), [['search#2', 'Detail']]);
  const m = layout.missing[0]!;
  const before = layout.frames.find((p) => p.frame.id === 'search-1')!;
  assert.equal(m.x, before.x + before.width + FLOWS.stepGap);
  assert.equal(m.y, before.y);
  assert.deepEqual([m.width, m.height], [402, 874]);
});

test('a step that is only filtered out leaves its place empty, not missing', () => {
  const shown = frames.filter((f) => f.id !== 'open-1');
  const layout = flowsLayout({ frames: shown, map, known: frames });
  assert.ok(!layout.missing.some((m) => m.key === 'open#1'));
  const open2 = layout.frames.find((p) => p.frame.id === 'open-2')!;
  assert.equal(open2.x, 2 * (402 + FLOWS.stepGap), 'later steps keep their column');
});

test('a flow with nothing left after a filter is left out, with its connectors', () => {
  const shown = [frames.find((f) => f.id === 'menu')!];
  const layout = flowsLayout({ frames: shown, map, known: frames });
  assert.deepEqual(layout.groups.map((g) => g.id), ['flow:search']);
  assert.ok(layout.connectors.every((c) => c.key.startsWith('search#')));
});

test('screens in no flow get a last row, a group each, states stacked', () => {
  const layout = flowsLayout({ frames, map });
  const last = layout.groups.at(-1)!;
  assert.equal(last.id, `${OTHER_SCREENS}:Settings`);
  assert.equal(last.title, 'Settings');
  const placed = layout.frames.filter((p) => p.groupId === last.id);
  assert.deepEqual(placed.map((p) => p.frame.id), ['set-a', 'set-b']);
  assert.ok(placed[1]!.y > placed[0]!.y);
});

test('nothing overlaps, and the bounds hold everything', () => {
  const layout = flowsLayout({ frames, map });
  const boxes = [...layout.frames, ...layout.missing];
  for (const a of boxes) for (const b of boxes) if (a !== b) assert.ok(!intersects(a, b), `${a.key} overlaps ${b.key}`);
  for (const b of boxes) {
    assert.ok(b.x >= 0 && b.y >= 0);
    assert.ok(b.x + b.width <= layout.bounds.width + 1e-9 && b.y + b.height <= layout.bounds.height + 1e-9);
  }
});

test('flows the map does not know still show, after the map\'s', () => {
  const stray = frame('stray-0', { screenId: 'Menu', flowId: 'zz-new', stepIndex: 0 });
  const layout = flowsLayout({ frames: [...frames, stray], map });
  assert.deepEqual(layout.groups.map((g) => g.id).slice(0, 3), ['flow:open', 'flow:search', 'flow:zz-new']);
});

test('no frames gives an empty layout; no map still lays out what there is', () => {
  assert.deepEqual(flowsLayout({ frames: [], map }).frames, []);
  const bare = flowsLayout({ frames, map: undefined });
  assert.ok(bare.frames.length > 0);
  assert.ok(bare.groups.some((g) => g.id === 'flow:open'));
});
