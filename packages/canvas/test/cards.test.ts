import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deviceFor, hereLine, screenRatio, shortAgo } from '../src/model/cards.ts';

test('short times, as under a card', () => {
  const now = Date.UTC(2026, 10, 24, 12);
  assert.equal(shortAgo(now - 10_000, now), 'Now');
  assert.equal(shortAgo(now - 5 * 60_000, now), '5m');
  assert.equal(shortAgo(now - 3 * 3_600_000, now), '3h');
  assert.equal(shortAgo(now - 2 * 86_400_000, now), '2d');
  assert.equal(shortAgo(now - 15 * 86_400_000, now), '2w');
  assert.match(shortAgo(now - 60 * 86_400_000, now, 'en-GB'), /Sept? 2026|^\d+ Sep/);
  assert.equal(shortAgo(now + 5000, now), 'Now', 'a clock a little ahead');
});

test('the phone takes the shape of the screen, a tall still the device’s', () => {
  assert.equal(screenRatio({ width: 1206, height: 2622 }), 1206 / 2622);
  assert.equal(screenRatio({ width: 1206, height: 6303, viewport: { width: 402, height: 874 } }), 402 / 874);
  assert.equal(screenRatio({ width: 100, height: 0 }), 0.46);
  assert.equal(screenRatio({ width: 1000, height: 100 }), 0.75, 'kept to a phone');
});

test('who is here, in words', () => {
  const anna = { id: 'p_a', name: 'Anna' }, bo = { id: 'p_b', name: 'Bo' }, me = { id: 'p_me', name: 'Jip' };
  assert.equal(hereLine([]), '');
  assert.equal(hereLine([anna]), 'Anna is here');
  assert.equal(hereLine([me], 'p_me'), '', 'not me: I am on the home page');
  assert.equal(hereLine([anna, me], 'p_me'), 'Anna is here');
  assert.equal(hereLine([anna, bo, me], 'p_me'), 'Anna and Bo are here');
  assert.equal(hereLine([anna, bo, { id: 'p_c', name: 'Cas' }], 'p_me'), 'Anna and 2 others are here');
});

test('a card draws the device its screen was made for: by shape, a web app always a browser', () => {
  assert.equal(deviceFor({ width: 1206, height: 2622 }, false), 'phone');
  assert.equal(deviceFor({ width: 1640, height: 2360 }, false), 'tablet');
  assert.equal(deviceFor({ width: 1440, height: 900 }, false), 'browser', 'wider than tall: a page');
  assert.equal(deviceFor({ width: 1206, height: 2622 }, true), 'browser');
  assert.equal(deviceFor(undefined, false), 'phone');
  assert.equal(deviceFor({ width: 1206, height: 6000, viewport: { width: 402, height: 874 } }, false), 'phone', 'a tall still by its screen');
});
