import assert from 'node:assert/strict';
import test from 'node:test';
import { cornerRadius } from '../src/model/corner.ts';

test('a known iPhone gets its own radius, a close size too', () => {
  assert.equal(cornerRadius(393, 852), 55);
  assert.equal(cornerRadius(402, 874), 62);
  assert.equal(cornerRadius(401, 875), 62);
});

test('an unknown size falls back to its shape', () => {
  assert.equal(cornerRadius(375, 667), 0, 'a home button: square');
  assert.equal(cornerRadius(500, 1100), 70, 'a tall phone: 14% of its width');
  assert.ok(cornerRadius(820, 1180) <= 18, 'a tablet: small');
  assert.equal(cornerRadius(0, 0), 0);
});
