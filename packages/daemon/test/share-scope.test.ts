// Fail closed: an operation that names nothing of this project never leaves its Mac.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState, type Op } from '@avec/protocol';
import { projectOp } from '../src/share-scope.ts';

test('a batch of stills with no frames in it is not this project\'s', () => {
  const state = emptyState();
  const empty: Op = { type: 'frames.captured', common: {}, frames: [] };
  assert.equal(projectOp(empty, 'lane_mine', state, new Map()), false, 'empty: nothing says it is mine');
  const mine: Op = { type: 'frames.captured', common: { laneId: 'lane_mine' }, frames: [{ id: 'f_a' }] };
  assert.equal(projectOp(mine, 'lane_mine', state, new Map()), true);
  const mixed: Op = { type: 'frames.captured', common: {}, frames: [{ id: 'f_a', laneId: 'lane_mine' }, { id: 'f_b', laneId: 'lane_other' }] };
  assert.equal(projectOp(mixed, 'lane_mine', state, new Map()), false);
});

test('what this Mac says about a browser goes only to the room that showed it', () => {
  const state = emptyState();
  const op = { type: 'device.trusted', deviceId: 'dv_one', trusted: true } as const;
  assert.equal(projectOp(op, 'lane_a', state, new Map(), 'host_a', (id) => id === 'dv_one'), true);
  assert.equal(projectOp(op, 'lane_b', state, new Map(), 'host_b', () => false), false);
  assert.equal(projectOp({ type: 'grant.changed', host: 'host_a', person: 'p_x', level: 2 }, 'lane_b', state, new Map(), 'host_b'), false, 'a grant goes only under its own room’s name');
});
