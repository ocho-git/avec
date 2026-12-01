import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retry, watchLine } from '../src/store/connection.ts';

const page = () => {
  const handlers = new Set<() => void>();
  return { on: (h: () => void) => (handlers.add(h), () => void handlers.delete(h)), fire: () => { for (const h of [...handlers]) h(); }, count: () => handlers.size };
};

test('a page coming back checks the line: an answer keeps it, silence drops it', async () => {
  const p = page();
  let dead = 0, pings = 0;
  const line = watchLine({ ping: () => void pings++, dead: () => void dead++, beatMs: 0, checkMs: 20, page: p });
  p.fire();
  line.heard();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(dead, 0, 'it answered');
  p.fire();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(dead, 1, 'it did not');
  assert.equal(pings, 2);
  assert.equal(p.count(), 0, 'a dead line stops listening');
});

test('tries again after a pause that grows, from the shortest once it works', async () => {
  let tries = 0;
  const again = retry(() => void tries++, { delays: [5, 30], page: page() });
  again.later();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(tries, 1);
  again.later();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(tries, 1, 'the second pause is longer');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(tries, 2);
  again.worked();
  again.later();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(tries, 3);
  again.stop();
});
