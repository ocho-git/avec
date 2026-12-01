import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OPEN_CODE_MS, OpenCodes } from '../src/open-codes.ts';

test('an owner-link code works once, and not after a minute', () => {
  let now = 1_000;
  const codes = new OpenCodes(() => now);
  const a = codes.make();
  assert.match(a, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(codes.take(a), 'owner');
  assert.equal(codes.take(a), undefined, 'spent');
  assert.equal(codes.take(codes.make('viewer')), 'viewer', 'a code keeps its role');
  const b = codes.make();
  now += OPEN_CODE_MS;
  assert.equal(codes.take(b), undefined, 'a minute old');
  assert.equal(codes.take(undefined), undefined);
  assert.equal(codes.take('../../etc'), undefined);
});

test('a flood of codes keeps only the newest', () => {
  const codes = new OpenCodes();
  const first = codes.make();
  for (let i = 0; i < 40; i++) codes.make();
  assert.equal(codes.take(first), undefined);
});
