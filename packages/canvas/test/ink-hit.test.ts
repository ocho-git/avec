import assert from 'node:assert/strict';
import { test } from 'node:test';
import { distanceToStroke } from '../src/model/ink.ts';

test('how far a point is from a stroke', () => {
  const line = [[0, 0, 0.5], [10, 0, 0.5]];
  assert.equal(distanceToStroke(line, 0, 0, { x: 5, y: 3 }), 3);
  // Past an end, the distance is to the end.
  assert.equal(distanceToStroke(line, 0, 0, { x: 13, y: 4 }), 5);
  // Placed on a still: the stroke moves with it.
  assert.equal(distanceToStroke(line, 100, 50, { x: 105, y: 50 }), 0);
  // One point is a dot.
  assert.equal(distanceToStroke([[2, 2, 0.5]], 0, 0, { x: 5, y: 6 }), 5);
});
