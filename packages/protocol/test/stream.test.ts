import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RUNGS, isRung, rungByte, rungFor, rungOfByte, rungSize } from '../src/stream.ts';

test('a rung travels as one byte that is never 0', () => {
  for (const rung of RUNGS) {
    assert.ok(rungByte(rung) > 0);
    assert.equal(rungOfByte(rungByte(rung)), rung);
  }
  // A piece without the byte starts with its length, which starts with 0.
  assert.equal(rungOfByte(0), undefined);
  assert.equal(rungOfByte(4), undefined);
  assert.equal(rungOfByte(undefined), undefined);
  assert.ok(isRung('2x') && !isRung('4x') && !isRung(2));
});

test('sizes follow the screen in points, and only the full stream runs at 60', () => {
  const screen = { width: 402, height: 874 };
  assert.deepEqual(rungSize('1x', screen), { width: 402, height: 874, rate: 30 });
  assert.deepEqual(rungSize('2x', screen), { width: 804, height: 1748, rate: 30 });
  assert.deepEqual(rungSize('3x', screen), { width: 1206, height: 2622, rate: 60 });
  assert.equal(rungSize('1x', { width: 393, height: 852 }).width % 2, 0, 'even, as video wants');
});

test('a panel gets the sharpest size it can show, and no more', () => {
  assert.equal(rungFor(402, 1, 402), '1x');
  assert.equal(rungFor(402, 2, 402), '2x'); // A panel at the phone's own size on a Retina screen.
  assert.equal(rungFor(300, 2, 402), '2x');
  assert.equal(rungFor(200, 2, 402), '1x'); // Small on the canvas: 400 pixels across is all there is.
  assert.equal(rungFor(402, 3, 402), '3x'); // A phone's screen.
  assert.equal(rungFor(700, 2, 402), '3x'); // Zoomed in.
});
