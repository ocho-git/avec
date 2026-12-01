import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selected } from '../src/store/select.ts';

test('a part of a snapshot keeps its identity while nothing in it changes', () => {
  let snapshot = { status: 'joined', speaking: new Set(['a']) };
  const get = selected(() => snapshot, (s) => ({ status: s.status }), (a, b) => a.status === b.status);
  const first = get();
  snapshot = { status: 'joined', speaking: new Set(['b']) }; // Someone else speaks.
  assert.equal(get(), first, 'no redraw for it');
  snapshot = { status: 'idle', speaking: new Set() };
  assert.notEqual(get(), first);
});
