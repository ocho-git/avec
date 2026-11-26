import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fullPageLayout } from '../src/layout/full-page.ts';
import { previewBands, paddedPreviewBand } from '../src/model/web.ts';
import { frame, map } from './helpers.ts';
import { parsePlace } from '../src/model/place.ts';
import { fitRect } from '../src/viewport/math.ts';

test('full pages are top aligned, preserve capture metadata and keep filtered positions', () => {
  const a = frame('long', { screenId: 'List', stateId: 'default' }, { image: { hash: 'a'.repeat(30), width: 2560, height: 24000, scale: 2 }, viewport: { width: 1280, height: 800 }, pinned: { top: 0, bottom: 0 } });
  const b = frame('short', { screenId: 'Detail', stateId: 'default' });
  const layout = fullPageLayout({ frames: [b, a], map });
  assert.deepEqual(layout.frames.map(p => p.frame.id), ['long', 'short']);
  assert.equal(layout.frames[0]!.height, 12000);
  assert.equal(layout.frames[0]!.width, 1280);
  assert.equal(layout.frames[0]!.frame, a);
  assert.deepEqual(a.viewport, { width: 1280, height: 800 });
  assert(layout.frames.every(p => p.fullPage && p.y === 0));
  assert(layout.frames[1]!.x > 1280);
  const filtered = fullPageLayout({ frames: [b], known: [a, b], map });
  assert.equal(filtered.frames[0]!.x, layout.frames[1]!.x);
  assert.equal(fullPageLayout({ frames: [], known: [a, b], map }).bounds.width, 0);
});

test('full-page bands exclude hidden content at both overview and Retina detail', () => {
  assert.deepEqual(previewBands(32000, 2, 4000, 4800, 1024), [
    { top: 6144, height: 1024 }, { top: 7168, height: 1024 }, { top: 8192, height: 1024 }, { top: 9216, height: 1024 }, { top: 10240, height: 1024 },
  ]);
  const overview = previewBands(32000, 2, 0, 4000, 4096);
  assert.equal(overview.length, 3);
  assert.equal(overview.at(-1)!.top, 8192);
  assert.deepEqual(previewBands(32000, 2, 100, 100, 4096), []);
});

test('full-page preference and viewport restore independently and wide strips fit', () => {
  const saved = parsePlace(JSON.stringify({ view: 'full', viewports: { 'lane:full': { x: 10, y: 20, k: 0.005 }, 'lane:grid': { x: 0, y: 0, k: 0.1 } } }), ['grid', 'full', 'flows']);
  assert.equal(saved.view, 'full');
  assert.equal(saved.viewports['lane:full']!.k, 0.005);
  const fit = fitRect({ x: 0, y: 0, width: 150000, height: 16000 }, { width: 1000, height: 800 }, { left: 20, right: 20, top: 80, bottom: 80 });
  assert(fit.k * 150000 <= 960);
});

test('tile gutters cover fractional-pixel joins without moving or stretching page content', () => {
  const image = { width: 2560, height: 25664 };
  for (const devicePixels of [2.56, 13, 160, 536, 1608, 2560, 5120]) {
    const first = paddedPreviewBand(image, 0, 1024, devicePixels);
    const next = paddedPreviewBand(image, 1024, 1024, devicePixels);
    assert.equal(first.top, 0);
    assert((first.top + first.height - next.top) * devicePixels / image.width >= 2);
    assert(next.top <= 1024 && next.top + next.height >= 2048);
    const end = paddedPreviewBand(image, 24576, 1088, devicePixels);
    assert.equal(end.top + end.height, image.height);
    // A source pixel keeps the same document coordinate in either overlapping crop.
    const pixel = 1024;
    assert.equal(first.top / 2 + (pixel - first.top) / 2, next.top / 2 + (pixel - next.top) / 2);
  }
});
