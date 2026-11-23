import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  between, clampK, fitRect, fitWidth, intersects, MAX_K, MIN_K, panBy, toPage, toWorld, visibleRect, zoomBy, zoomTo,
} from '../src/viewport/math.ts';

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const size = { width: 1200, height: 800 };
const none = { top: 0, right: 0, bottom: 0, left: 0 };

test('page and world points convert both ways', () => {
  const v = { x: 37, y: -12, k: 0.4 };
  const p = { x: 300, y: 450 };
  const back = toPage(v, toWorld(v, p));
  near(back.x, p.x);
  near(back.y, p.y);
});

test('zooming keeps the world point under the cursor where it is', () => {
  const v = { x: 120, y: 80, k: 0.5 };
  const cursor = { x: 640, y: 333 };
  const before = toWorld(v, cursor);
  for (const k of [0.1, 0.5, 1, 3.7]) {
    const after = toWorld(zoomTo(v, cursor, k), cursor);
    near(after.x, before.x, 1e-6);
    near(after.y, before.y, 1e-6);
  }
});

test('zooming in and back out by the same factor returns to the start', () => {
  const v = { x: 10, y: 20, k: 0.8 };
  const at = { x: 500, y: 100 };
  const back = zoomBy(zoomBy(v, at, 1.5), at, 1 / 1.5);
  near(back.x, v.x, 1e-9);
  near(back.y, v.y, 1e-9);
  near(back.k, v.k, 1e-12);
});

test('zoom stops at its limits and still keeps the cursor point', () => {
  assert.equal(clampK(1000), MAX_K);
  assert.equal(clampK(0), MIN_K);
  const v = { x: 0, y: 0, k: 1 };
  const cursor = { x: 200, y: 200 };
  const out = zoomTo(v, cursor, 0.000001);
  assert.equal(out.k, MIN_K);
  near(toWorld(out, cursor).x, 200, 1e-6);
});

test('panning moves by page pixels whatever the zoom', () => {
  assert.deepEqual(panBy({ x: 5, y: 5, k: 0.25 }, 10, -20), { x: 15, y: -15, k: 0.25 });
});

test('fit shows the whole rect, centred', () => {
  const rect = { x: 100, y: 50, width: 2400, height: 800 };
  const v = fitRect(rect, size, none);
  near(v.k, 0.5);
  const topLeft = toPage(v, { x: rect.x, y: rect.y });
  const bottomRight = toPage(v, { x: rect.x + rect.width, y: rect.y + rect.height });
  near(topLeft.x, 0);
  near(bottomRight.x, 1200);
  near(topLeft.y, 200);
  near(bottomRight.y, 600);
});

test('fit keeps clear of the insets', () => {
  const insets = { top: 100, right: 20, bottom: 30, left: 40 };
  const rect = { x: 0, y: 0, width: 5000, height: 5000 };
  const v = fitRect(rect, size, insets);
  const a = toPage(v, { x: 0, y: 0 });
  const b = toPage(v, { x: 5000, y: 5000 });
  assert.ok(a.x >= insets.left - 1e-6 && a.y >= insets.top - 1e-6);
  assert.ok(b.x <= size.width - insets.right + 1e-6 && b.y <= size.height - insets.bottom + 1e-6);
  // The tighter side touches both insets.
  near(a.y, insets.top, 1e-6);
  near(b.y, size.height - insets.bottom, 1e-6);
});

test('fit does not zoom in past 100% unless asked', () => {
  const small = { x: 0, y: 0, width: 100, height: 100 };
  assert.equal(fitRect(small, size, none).k, 1);
  assert.equal(fitRect(small, size, none, 4).k, 4);
});

test('fit to width puts the top of the rect at the top inset', () => {
  const rect = { x: 0, y: 300, width: 800, height: 9000 };
  const v = fitWidth(rect, { width: 400, height: 800 }, { top: 60, right: 0, bottom: 0, left: 0 });
  near(v.k, 0.5);
  near(toPage(v, { x: 0, y: 300 }).y, 60);
});

test('the visible rect is the page in world units, grown by the margin', () => {
  const v = { x: 100, y: 50, k: 0.5 };
  assert.deepEqual(visibleRect(v, size), { x: -200, y: -100, width: 2400, height: 1600 });
  assert.deepEqual(visibleRect(v, size, 100), { x: -400, y: -300, width: 2800, height: 2000 });
});

test('rects that only touch do not intersect', () => {
  const a = { x: 0, y: 0, width: 10, height: 10 };
  assert.ok(intersects(a, { x: 5, y: 5, width: 10, height: 10 }));
  assert.ok(!intersects(a, { x: 10, y: 0, width: 10, height: 10 }));
  assert.ok(!intersects(a, { x: 0, y: 11, width: 10, height: 10 }));
});

test('a move starts and ends where it should and zooms evenly on the way', () => {
  const a = { x: 0, y: 0, k: 0.25 };
  const b = { x: -900, y: -300, k: 1 };
  assert.deepEqual(between(a, b, 0, size), a);
  assert.deepEqual(between(a, b, 1, size), b);
  near(between(a, b, 0.5, size).k, 0.5);
  // Same zoom: a straight pan.
  const pan = between({ x: 0, y: 0, k: 1 }, { x: 100, y: 40, k: 1 }, 0.25, size);
  near(pan.x, 25);
  near(pan.y, 10);
});
