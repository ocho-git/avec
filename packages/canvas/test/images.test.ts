import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodedBytes, pickDensity, pickWidth, pictureBudget, withinBudget, type Wanted } from '../src/images.ts';

const screen = { hash: 'a', width: 1206, height: 2622, scale: 3 };
const tall = { hash: 'b', width: 1206, height: 6303, scale: 3 };

test('pictures are picked for at most 2x density', () => {
  assert.equal(pickDensity(3), 2);
  assert.equal(pickDensity(2), 2);
  assert.equal(pickDensity(1), 1);
  assert.equal(pickDensity(0), 1);
});

test('decoded size follows the width asked for', () => {
  assert.equal(decodedBytes(screen, undefined), 1206 * 2622 * 4);
  assert.equal(decodedBytes(screen, 320), 320 * Math.round((320 * 2622) / 1206) * 4);
  assert.equal(decodedBytes(tall, 640), 640 * Math.round((640 * 6303) / 1206) * 4);
});

test('within the budget, everything gets what it is drawn at', () => {
  const items: Wanted[] = [
    { key: 'a', image: screen, devicePixels: 300, distance: 0 },
    { key: 'b', image: tall, devicePixels: 600, distance: 10 },
  ];
  const out = withinBudget(items, 100e6);
  assert.equal(out.get('a'), pickWidth(300, screen));
  assert.equal(out.get('b'), pickWidth(600, tall));
});

test('over the budget, the farthest step down first, and the total ends within it', () => {
  // Forty full-size stills (the zoom-out on a phone): about 500 MB asked for.
  const items: Wanted[] = Array.from({ length: 40 }, (_, i) => ({ key: `k${i}`, image: i % 3 ? screen : tall, devicePixels: 1600, distance: i }));
  const asked = items.reduce((a, i) => a + decodedBytes(i.image, pickWidth(i.devicePixels, i.image)), 0);
  assert.ok(asked > 500e6);
  const budget = pictureBudget(true);
  const out = withinBudget(items, budget);
  const total = items.reduce((a, i) => a + decodedBytes(i.image, out.get(i.key)), 0);
  assert.ok(total <= budget, `total ${(total / 1e6).toFixed(0)} MB`);
  // The nearest keeps the most.
  assert.ok(decodedBytes(items[0]!.image, out.get('k0')) >= decodedBytes(items[39]!.image, out.get('k39')));
});

test('never below the smallest size, even if the budget cannot be met', () => {
  const items: Wanted[] = Array.from({ length: 5 }, (_, i) => ({ key: `k${i}`, image: screen, devicePixels: 1600, distance: i }));
  const out = withinBudget(items, 1);
  for (const i of items) assert.equal(out.get(i.key), 160);
});

test('the budget is smaller on a touch device', () => {
  assert.ok(pictureBudget(true) < pictureBudget(false));
});
