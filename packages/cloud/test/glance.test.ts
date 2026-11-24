import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState, type Frame } from '@avec/protocol';
import { coverOf } from '../src/glance.ts';

const frame = (id: string, laneId: string, screenId: string, capturedAt: number, extra: Partial<Frame> = {}): Frame => ({
  id, laneId, versionId: 'v_1', subject: { screenId }, source: 'preview', title: screenId,
  image: { hash: id.padEnd(32, '0'), width: 1206, height: 2622, scale: 3 }, regions: [], capturedAt, ...extra,
});

function canvas(frames: Frame[], firstScreen?: string) {
  const state = emptyState();
  state.lanes.l_a = { id: 'l_a', title: 'zwaailicht', platform: 'ios', repoRoot: 'zwaailicht', branch: 'main', owner: 'p_jip', createdAt: 0 };
  if (firstScreen) state.maps.l_a = { version: 1, app: { name: 'Z' }, screens: [{ id: firstScreen, title: firstScreen, states: [] }], transitions: [], flows: [] } as never;
  for (const f of frames) {
    state.frames[f.id] = f;
    (state.current[f.laneId] ??= {})[f.subject.screenId] = f.id;
  }
  return state;
}

test('the cover is the screen that changed last', () => {
  const change = { fromFrameId: 'x', boxes: [], ratio: 0.1 };
  const state = canvas([frame('f1', 'l_a', 'Home', 100), frame('f2', 'l_a', 'Settings', 300), frame('f3', 'l_a', 'Detail', 200, { change })], 'Home');
  assert.equal(coverOf(state)?.title, 'Detail');
  assert.equal(coverOf(state)?.lane, 'zwaailicht');
});

test('nothing changed yet: the first screen in the map, else the newest still', () => {
  assert.equal(coverOf(canvas([frame('f1', 'l_a', 'Home', 100), frame('f2', 'l_a', 'Settings', 300)], 'Home'))?.title, 'Home');
  assert.equal(coverOf(canvas([frame('f1', 'l_a', 'Home', 100), frame('f2', 'l_a', 'Settings', 300)]))?.title, 'Settings');
});

test('takes are not the app; no stills, no cover', () => {
  assert.equal(coverOf(canvas([frame('f1', 'take_1', 'Home', 100)])), undefined);
  assert.equal(coverOf(emptyState()), undefined);
});

test('a tall still keeps its screen size, so the card shows its top', () => {
  const cover = coverOf(canvas([frame('f1', 'l_a', 'List', 1, { viewport: { width: 402, height: 874 }, image: { hash: 'b'.repeat(32), width: 1206, height: 6303, scale: 3 } })]));
  assert.deepEqual(cover?.viewport, { width: 402, height: 874 });
});
