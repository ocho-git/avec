import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, emptyState, type Stroke } from '@avec/protocol';
import { resendId, strokesLeft } from '../src/model/resend.ts';

test('sending the same thing again keeps its id; something else gets a new one', () => {
  let n = 0;
  const make = () => `cm_${String(++n).padStart(6, '0')}`;
  const first = resendId(null, 'hello', make);
  assert.equal(resendId(first, 'hello', make).id, first.id, 'a retry of the same text');
  assert.notEqual(resendId(first, 'hello again', make).id, first.id);
});

test('a drawing sent again sends only the strokes not on the canvas yet', () => {
  const state = emptyState();
  const stroke = (id: string): Stroke => ({ id, anchor: { laneId: 'lane_x' }, points: [[0, 0, 0.5]], color: '#000000', width: 2, author: { kind: 'system' }, createdAt: 0 });
  apply(state, { seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'stroke.added', stroke: stroke('st_aaaaaa1') } });
  assert.deepEqual(strokesLeft(state, [stroke('st_aaaaaa1'), stroke('st_aaaaaa2')]).map((s) => s.id), ['st_aaaaaa2']);
});
