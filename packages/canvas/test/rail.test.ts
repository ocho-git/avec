import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampRailWidth, RAIL_MAX, RAIL_MIN } from '../src/model/rail.ts';

test('the right panel stays within its limits and keeps its gap from the left panel', () => {
  assert.equal(clampRailWidth(400, 1600, 0), 400);
  assert.equal(clampRailWidth(100, 1600, 0), RAIL_MIN);
  assert.equal(clampRailWidth(2000, 2400, 0), RAIL_MAX);
  // A page of 1000 whose left panel ends at 332: 1000 - 12 - 332 - 12 = 644.
  assert.equal(clampRailWidth(700, 1000, 332), 644);
  // A collapsed left panel ending at 217: the gap is still 12 on both sides.
  assert.equal(clampRailWidth(900, 800, 217), 559);
  // A page too small for the minimum gives way before the gap does.
  assert.equal(clampRailWidth(500, 500, 332), 200);
});
