// Device sizes on the canvas (docs/FAST-CAPTURE.md): one state's sizes side by side, and a comment that shows on
// every size, pinned to its element, remembering the size it was made on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IPHONE_SIZES, sizeOf, type Frame } from '@avec/protocol';
import { gridLayout } from '../src/layout/grid.ts';
import { anchorFor, matchFrame } from '../src/model/threads.ts';
import { frame, map } from './helpers.ts';

const at = (id: string, size: string | undefined, stateId = 'default', appearance: 'light' | 'dark' = 'light'): Frame => {
  const s = IPHONE_SIZES.find((z) => z.name === (size ?? 'iPhone 18 Pro'))!;
  return frame(id, { screenId: 'List', stateId, appearance, ...(size ? { size } : {}) }, { image: { hash: 'a'.repeat(64), width: s.width * s.scale, height: s.height * s.scale, scale: s.scale }, ...(size ? { sizePreview: true as const } : {}), regions: [{ kind: 'Button', identifier: 'List.menu', frame: { x: 10, y: 60, width: 44, height: 44 } }] });
};

test('a picture’s size: its own when drawn at another size, else the one its points match', () => {
  assert.equal(sizeOf(at('a', 'iPhone SE 3')), 'iPhone SE 3');
  assert.equal(sizeOf(at('b', undefined)), 'iPhone 18 Pro');
  assert.equal(sizeOf(frame('w', { screenId: 'List' }, { image: { hash: 'a'.repeat(64), width: 1280, height: 800, scale: 1 } })), undefined, 'a web page has none');
});

test('all sizes: one row per state, sizes side by side from the smallest, lined up in columns', () => {
  const frames = [at('pro', undefined), at('se', 'iPhone SE 3'), at('max', 'iPhone 18 Pro Max'), at('empty-se', 'iPhone SE 3', 'empty'), at('empty-max', 'iPhone 18 Pro Max', 'empty')];
  const layout = gridLayout({ frames, map } as never);
  const place = (id: string) => layout.frames.find((f) => f.frame.id === id)!;
  assert.ok(place('se').x < place('pro').x && place('pro').x < place('max').x, 'smallest first');
  assert.equal(place('se').y, place('pro').y, 'one row for the state');
  assert.ok(place('empty-se').y > place('se').y, 'the next state is the next row');
  assert.equal(place('empty-max').x, place('max').x, 'a missing size leaves its column empty, so sizes line up');
});

test('a comment remembers its size, is never matched on it, and pins to the same element on every size', () => {
  const se = at('se', 'iPhone SE 3'), pro = at('pro', undefined);
  const anchor = anchorFor(se, 'List.menu');
  assert.equal(anchor.size, 'iPhone SE 3');
  assert.equal(matchFrame(anchor, se), 'exact');
  assert.equal(matchFrame(anchor, pro), 'exact', 'shows on the exact picture too');
  assert.equal(anchorFor(pro).size, 'iPhone 18 Pro');
});
