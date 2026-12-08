import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScreenMap, Thread } from '@avec/protocol';
import { gridLayout } from '../src/layout/grid.ts';
import { familyOf, familyRoot, openThreadsIn, overviewLayout, screenFamilies, screenParents, stackWords, tightBounds } from '../src/model/overview.ts';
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
  assert.equal(stackWords(families[0]!), '3 states, 2 sub views');
  assert.equal(stackWords(families[1]!), '1 state');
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
});

test('a family whose top screen has no still yet shows its first sub view', () => {
  const [home] = screenFamilies([frame('filter', { screenId: 'Filter', stateId: 'default' })], nested);
  assert.equal(home!.id, 'Home');
  assert.equal(home!.main.id, 'filter');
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
  assert.equal(openThreadsIn(families[0]!, threads), 2);
  assert.equal(openThreadsIn(families[1]!, threads), 0);
  assert.equal(familyOf(families, 'Sort')?.id, 'Home');
});

test('the overview places each family once, as its main still, without overlap', () => {
  const many = Array.from({ length: 120 }, (_, i) => frame(`s${i}`, { screenId: `S${i}`, stateId: 'default' }));
  const families = screenFamilies([...stills, ...many], nested);
  const layout = overviewLayout(families, nested);
  assert.equal(layout.frames.length, families.length);
  assert.equal(layout.stacks.length, families.length);
  assert.deepEqual(layout.stacks[0], { ...layout.stacks[0]!, familyId: 'Home', depth: 2, count: 5, words: '3 states, 2 sub views' });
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

test('opening a stack shows its stills where the grid has them, framed tight', () => {
  const families = screenFamilies(stills, nested);
  const full = gridLayout({ frames: stills, map: nested });
  const opened = tightBounds(gridLayout({ frames: families[0]!.frames, map: nested, known: stills }));
  assert.equal(opened.frames.length, 5);
  for (const p of opened.frames) {
    const same = full.frames.find((q) => q.key === p.key)!;
    assert.deepEqual([p.x, p.y], [same.x, same.y]);
  }
  assert.equal(opened.bounds.x, Math.min(...opened.frames.map((p) => p.x)) - 88);
  assert.ok(opened.bounds.y > full.bounds.y, "the band above the first row is not part of it");
});
