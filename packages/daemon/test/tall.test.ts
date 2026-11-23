import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import type { ElementRegion } from '@avec/protocol';
import { planTall, scrolledBy, stitch } from '../src/capture/tall.ts';

const el = (identifier: string, y: number, height = 40, x = 20, width = 300): ElementRegion => ({ identifier, kind: 'Button', frame: { x, y, width, height } });
const screen = { width: 400, height: 800 };

/** A screen with a header pinned at the top, a bar pinned at the bottom, and rows that scroll between them. */
const at = (scrolled: number): ElementRegion[] => [
  el('Detail.backButton', 60, 44, 16, 44),
  el('Detail.tabBar', 740, 60, 0, 400),
  ...Array.from({ length: 12 }, (_, i) => el(`Detail.row.${i}`, 120 + i * 150 - scrolled, 100)),
];

test('how far a scroll went is read from the elements that moved together', () => {
  const step = scrolledBy(at(0), at(450))!;
  assert.equal(step.dy, 450);
  assert.equal(step.pinned.size, 2, 'the header and the bar stayed put');
  assert.equal(scrolledBy(at(450), at(450))!.dy, 0, 'nothing moved: the end, or it does not scroll');
});

test('elements that settle a point or two apart still count as moving together', () => {
  const after = at(450).map((e) => (e.identifier === 'Detail.row.0' ? { ...e, frame: { ...e.frame, y: e.frame.y + 2 } } : e));
  assert.equal(scrolledBy(at(0), after)!.dy, 450);
});

test('a screen that changed in another way while scrolling is not trusted', () => {
  const muddled = at(450).map((e, i) => (i % 2 ? { ...e, frame: { ...e.frame, y: e.frame.y + 37 } } : e));
  assert.equal(scrolledBy(at(0), muddled), undefined);
});

test('the stitched plan keeps pinned bands apart and places every row once', () => {
  const offsets = [0, 450, 900, 1100];
  const stops = offsets.map(at);
  const pinned = scrolledBy(stops[0]!, stops[1]!)!.pinned;
  const plan = planTall(screen, stops, offsets, pinned);
  assert.deepEqual(plan.size, { width: 400, height: 1900 });
  assert.deepEqual(plan.pinned, { top: 104, bottom: 60 });
  assert.deepEqual(plan.bands, [
    { stop: 0, from: 0, to: 740, at: 0 },
    { stop: 1, from: 290, to: 740, at: 740 },
    { stop: 2, from: 290, to: 740, at: 1190 },
    { stop: 3, from: 540, to: 740, at: 1640 },
    { stop: 3, from: 740, to: 800, at: 1840 },
  ]);
  const y = (id: string) => plan.regions.find((r) => r.identifier === id)!.frame.y;
  assert.equal(plan.regions.length, 14, 'two pinned and twelve rows, each once');
  assert.equal(y('Detail.backButton'), 60, 'the header stays at the top');
  assert.equal(y('Detail.tabBar'), 1840, 'the bar sits at the bottom of the whole picture');
  assert.equal(y('Detail.row.0'), 120);
  assert.equal(y('Detail.row.11'), 120 + 11 * 150, 'a row that was far below the screen at first is where it belongs');
});

test('a screen that does not scroll plans as itself', () => {
  const plan = planTall(screen, [at(0)], [0], new Set());
  assert.deepEqual(plan.size, screen);
  assert.deepEqual(plan.bands, [{ stop: 0, from: 0, to: 800, at: 0 }]);
});

test('bands are cut from the pictures and joined in order', async () => {
  // Three stops, each one flat colour, so the stitched picture's bands can be told apart by colour.
  const flat = (r: number, g: number, b: number) => sharp({ create: { width: 40, height: 80, channels: 3, background: { r, g, b } } }).png().toBuffer();
  const pngs = [await flat(255, 0, 0), await flat(0, 255, 0), await flat(0, 0, 255)];
  const plan = { size: { width: 40, height: 140 }, pinned: { top: 0, bottom: 10 }, regions: [], bands: [
    { stop: 0, from: 0, to: 70, at: 0 }, { stop: 1, from: 40, to: 70, at: 70 }, { stop: 2, from: 40, to: 70, at: 100 }, { stop: 2, from: 70, to: 80, at: 130 },
  ] };
  const out = await stitch(plan, pngs.map((png) => ({ png, elements: [] })), 1);
  const { data, info } = await sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [40, 140]);
  const colourAt = (row: number) => [...data.subarray(row * 40 * 3, row * 40 * 3 + 3)];
  assert.deepEqual([colourAt(10), colourAt(69), colourAt(70), colourAt(99), colourAt(100), colourAt(139)], [[255, 0, 0], [255, 0, 0], [0, 255, 0], [0, 255, 0], [0, 0, 255], [0, 0, 255]]);
});
