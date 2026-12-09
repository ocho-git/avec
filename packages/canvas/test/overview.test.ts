import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScreenMap, Thread } from '@avec/protocol';
import { emptySpaceHere, familyOf, familyRoot, followInto, matchingFamilies, openedLayout, openThreadCounts, overviewLayout, presenceView, screenFamilies, screenParents, stackWords } from '../src/model/overview.ts';
import { gridLayout } from '../src/layout/grid.ts';
import { parsePresence } from '@avec/protocol';
import { frame, map } from './helpers.ts';

const nested: ScreenMap = {
  ...map,
  screens: [
    { id: 'Home', title: 'Home', states: [{ id: 'loading', title: 'Loading' }, { id: 'default', title: 'Default' }, { id: 'empty', title: 'Empty' }] },
    { id: 'Filter', title: 'Filter', layout: { parent: 'Home' }, states: [{ id: 'default', title: 'Default' }] },
    { id: 'Sort', title: 'Sort', layout: { parent: 'Filter' }, states: [{ id: 'default', title: 'Default' }] },
    { id: 'Settings', title: 'Settings', states: [{ id: 'default', title: 'Default' }] },
  ],
  flows: [],
};

const stills = [
  frame('home-empty', { screenId: 'Home', stateId: 'empty' }),
  frame('home-loading-dark', { screenId: 'Home', stateId: 'loading', appearance: 'dark' }),
  frame('home-loading', { screenId: 'Home', stateId: 'loading' }),
  frame('sort', { screenId: 'Sort', stateId: 'default' }),
  frame('filter', { screenId: 'Filter', stateId: 'default' }),
  frame('settings', { screenId: 'Settings', stateId: 'default' }),
];

test('sub views join the stack of the screen at the top of their parents', () => {
  const parents = screenParents(nested);
  assert.equal(familyRoot(parents, 'Sort'), 'Home');
  const families = screenFamilies(stills, nested);
  assert.deepEqual(families.map((f) => f.id), ['Home', 'Settings']);
  assert.deepEqual(families[0]!.screenIds, ['Home', 'Filter', 'Sort']);
  assert.equal(families[0]!.frames.length, 5);
  // Loading, drawn light and dark, is one state.
  assert.equal(stackWords(families[0]!), '2 states · 2 sub views');
  assert.equal(families[0]!.pictures, 4);
  assert.equal(stackWords(families[1]!), '', 'one state alone says nothing');
});

test('the main state is the map’s first state, light before dark, whatever order the stills came in', () => {
  const [home] = screenFamilies(stills, nested);
  assert.equal(home!.main.id, 'home-loading');
  assert.equal(screenFamilies([...stills].reverse(), nested)[0]!.main.id, 'home-loading');
});

test('a flow step is the main still only when the screen has no state', () => {
  const steps = [frame('step', { screenId: 'Settings', flowId: 'f', stepIndex: 0 }), frame('settings', { screenId: 'Settings', stateId: 'default' })];
  assert.equal(screenFamilies(steps, nested)[0]!.main.id, 'settings');
  assert.equal(screenFamilies(steps.slice(0, 1), nested)[0]!.main.id, 'step');
});

test('in a repository’s rows, this checkout’s still is the main one', () => {
  const theirs = frame('theirs', { screenId: 'Settings', stateId: 'default' }, { laneId: 'other' });
  const mine = frame('mine', { screenId: 'Settings', stateId: 'default' }, { laneId: 'lane' });
  const [settings] = screenFamilies([theirs, mine], nested, 'lane');
  assert.equal(settings!.main.id, 'mine');
  assert.equal(settings!.frames.length, 2);
  // Another checkout's copy of the same state is not another state, and draws no sheet.
  assert.equal(settings!.states, 1);
  assert.equal(overviewLayout([settings!], nested).stacks[0]!.depth, 0);
});

test('a family whose top screen has no still yet shows its first sub view', () => {
  const [home] = screenFamilies([frame('filter', { screenId: 'Filter', stateId: 'default' })], nested);
  assert.equal(home!.id, 'Home');
  assert.equal(home!.main.id, 'filter');
  // Filter stands for Home: one state, and Sort is not there, so no sub view is counted for it.
  assert.equal(stackWords(home!), '');
  const [both] = screenFamilies([frame('filter', { screenId: 'Filter', stateId: 'default' }), frame('sort', { screenId: 'Sort', stateId: 'default' })], nested);
  assert.equal(stackWords(both!), '1 state · 1 sub view');
});

test('a cycle of parents leaves each screen on its own', () => {
  const loop: ScreenMap = { ...nested, screens: [{ ...nested.screens[0]!, layout: { parent: 'Filter' } }, ...nested.screens.slice(1)] };
  const parents = screenParents(loop);
  assert.equal(familyRoot(parents, 'Home'), 'Home');
  assert.equal(familyRoot(parents, 'Sort'), 'Sort');
});

test('web pages stack under the nearest page above them, never under home, and template examples under the first', () => {
  const web = (id: string, path: string, more = {}) => ({ id, title: id, ...more, states: [{ id: 'default', title: 'Default', web: { path, viewport: { width: 1440, height: 900 } } }] });
  const site: ScreenMap = {
    ...map,
    app: { name: 'Site', web: { origin: 'http://127.0.0.1:3000' } },
    screens: [web('home', '/'), web('blog', '/blog'), web('post', '/blog/2026/hello'), web('u1', '/u/ana', { webTemplate: '/u/[name]' }), web('u2', '/u/ben', { webTemplate: '/u/[name]' }), web('about', '/about')],
    flows: [],
  };
  const parents = screenParents(site);
  assert.equal(parents.get('post'), 'blog');
  assert.equal(parents.get('u2'), 'u1');
  assert.equal(parents.has('blog'), false);
  assert.equal(parents.has('about'), false);
});

test('open threads are counted on every still of the stack, in the appearance shown', () => {
  const families = screenFamilies(stills, nested);
  const thread = (id: string, screenId: string, stateId: string, more: Partial<Thread['anchor']> = {}, status: Thread['status'] = 'open') =>
    ({ id, status, createdAt: 0, anchor: { laneId: 'lane', screenId, stateId, ...more } }) as unknown as Thread;
  const threads = [thread('a', 'Sort', 'default'), thread('b', 'Home', 'empty'), thread('c', 'Home', 'empty', {}, 'resolved'), thread('d', 'Filter', 'default', { appearance: 'dark' })];
  const counts = openThreadCounts(families, threads);
  assert.equal(counts.get('Home'), 2);
  assert.equal(counts.has('Settings'), false);
  assert.equal(familyOf(families, 'Sort')?.id, 'Home');
});

test('the overview places each family once, as its main still, without overlap', () => {
  const many = Array.from({ length: 120 }, (_, i) => frame(`s${i}`, { screenId: `S${i}`, stateId: 'default' }));
  const families = screenFamilies([...stills, ...many], nested);
  const layout = overviewLayout(families, nested);
  assert.equal(layout.frames.length, families.length);
  assert.equal(layout.stacks.length, families.length);
  assert.deepEqual(layout.stacks[0], { ...layout.stacks[0]!, familyId: 'Home', title: 'Home', depth: 2, words: '2 states · 2 sub views' });
  assert.equal(layout.lens, 'overview');
  assert.equal(layout.stacks.find((s) => s.familyId === 'Settings')!.depth, 0);
  for (let i = 0; i < layout.frames.length; i++)
    for (let j = i + 1; j < layout.frames.length; j++) {
      const a = layout.frames[i]!, b = layout.frames[j]!;
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${a.key} overlaps ${b.key}`);
    }
  // About twice as wide as tall, not one long row.
  assert.ok(layout.bounds.width / layout.bounds.height < 4 && layout.bounds.width / layout.bounds.height > 0.5);
  // The same families give the same places.
  assert.deepEqual(overviewLayout(families, nested).frames.map((p) => [p.x, p.y]), layout.frames.map((p) => [p.x, p.y]));
});

test('an open stack shows only its stills: its states first, then each sub view on a row of its own', () => {
  const families = screenFamilies([...stills, frame('settings-2', { screenId: 'Settings', stateId: 'default' })], nested);
  const opened = openedLayout(families[0]!, stills, nested);
  assert.equal(opened.lens, 'overview');
  assert.deepEqual(opened.frames.map((p) => p.frame.id), ['home-loading', 'home-empty', 'home-loading-dark', 'filter', 'sort'].sort((a, b) => families[0]!.frames.findIndex((f) => f.id === a) - families[0]!.frames.findIndex((f) => f.id === b)));
  assert.deepEqual(opened.groups.map((g) => g.title), ['Home', 'Filter', 'Sort']);
  // The top screen's states first, at the top left; then its sub views below them, in reading order.
  assert.deepEqual([opened.groups[0]!.x, opened.groups[0]!.y], [0, 0]);
  const top = opened.groups[0]!;
  assert.ok(opened.groups.slice(1).every((g) => g.y >= top.y + top.height));
  const order = opened.groups.map((g) => [g.y, g.x] as const);
  assert.deepEqual([...order].sort((a, b) => a[0] - b[0] || a[1] - b[1]), order);
  assert.ok(opened.frames.every((p) => p.x >= 0 && p.x + p.width <= opened.bounds.x + opened.bounds.width));
  // Filtered stills leave no gap.
  const some = openedLayout(families[0]!, stills.filter((f) => f.id !== 'filter'), nested);
  assert.deepEqual(some.groups.map((g) => g.title), ['Home', 'Sort']);
  // Full page shows a tall picture at its whole height.
  const tall = frame('tall', { screenId: 'Settings', stateId: 'default' }, { image: { hash: 'c'.repeat(64), width: 1206, height: 6000, scale: 3 }, viewport: { width: 402, height: 874 }, pinned: { top: 0, bottom: 0 } });
  const [settings] = screenFamilies([tall], nested);
  assert.equal(openedLayout(settings!, [tall], nested).frames[0]!.height, 874);
  assert.equal(openedLayout(settings!, [tall], nested, true).frames[0]!.height, 2000);
});

test('empty space has no place on the overview, collapsed or with a stack open', () => {
  const families = screenFamilies(stills, nested);
  assert.equal(emptySpaceHere(overviewLayout(families, nested)), false);
  assert.equal(emptySpaceHere(openedLayout(families[0]!, stills, nested)), false);
  assert.equal(emptySpaceHere(openedLayout(families[0]!, stills, nested, true)), false);
  assert.equal(emptySpaceHere(gridLayout({ frames: stills, map: nested, known: stills })), true);
});

test('following goes into the space the other person says, and out of the overview for a built view', () => {
  assert.deepEqual(followInto('map'), { overview: true });
  assert.deepEqual(followInto('grid'), { overview: false, view: 'grid' });
  assert.deepEqual(followInto('full'), { overview: false, view: 'full' });
  // What is sent is what following compares against: on the stacks, the Map view's name, not the built view's.
  assert.equal(presenceView('grid', 'stacks'), 'map');
  assert.equal(presenceView('full', 'stacks'), 'map');
  assert.equal(presenceView('grid', null), 'grid');
});

test('inside an open stack no place is said, so nobody sees a cursor from another stack at a wrong spot', () => {
  assert.equal(presenceView('grid', 'open'), null);
  assert.equal(presenceView('full', 'open'), null);
  // The stacks' name is one the room and older pages already take; a presence without a place is valid too.
  assert.deepEqual(parsePresence({ cursor: { view: 'map', x: 1, y: 2 }, viewport: { view: 'map', x: 0, y: 0, zoom: 0.5 } }), { cursor: { view: 'map', x: 1, y: 2 }, viewport: { view: 'map', x: 0, y: 0, zoom: 0.5 } });
  assert.deepEqual(parsePresence({ selection: 'frame:a' }), { selection: 'frame:a' });
});

test('with a filter on, a stack shows the still that matched', () => {
  const families = screenFamilies(stills, nested);
  const only = matchingFamilies(families, new Set(['sort']));
  assert.deepEqual(only.map((f) => [f.id, f.main.id]), [['Home', 'sort']]);
  assert.equal(matchingFamilies(families, new Set([families[0]!.main.id, 'settings']))[0]!.main.id, families[0]!.main.id);
});

test('a collapsed stack’s sheets: one per extra picture up to two, whole pixels, even insets, corners that follow the card', async () => {
  const { stackDepth, sheetSteps, sheetCorner } = await import('../src/model/overview.ts');
  assert.deepEqual([1, 2, 3, 19].map(stackDepth), [0, 1, 2, 2]);
  // A 393 pt phone at the zooms people use: 25%, 50%, 64%, 100%.
  assert.deepEqual([0.25, 0.5, 0.64, 1].map((k) => sheetSteps(393 * k)), [{ dx: 4, dy: 4 }, { dx: 7, dy: 7 }, { dx: 9, dy: 9 }, { dx: 12, dy: 12 }]);
  for (const k of [0.25, 0.5, 0.64, 1]) { const s = sheetSteps(1280 * k); assert.ok(Number.isInteger(s.dx) && Number.isInteger(s.dy) && s.dx <= 12 && s.dy === s.dx); }
  assert.equal(sheetCorner(55, 393, 10), 55 * 373 / 393);
  assert.equal(sheetCorner(55, 0, 10), 0);
});
