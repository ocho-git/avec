// Trusting a browser takes a token the owner's page asked for: one browser, once, for a minute.
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { ownerBrowser, TRUST_ASK_MS, TrustAsks } from '../src/trust-asks.ts';

test('a trust token works once, for its own browser, for a minute', () => {
  let now = 1_000;
  const asks = new TrustAsks(() => now);
  const a = asks.ask('dv_a');
  assert.equal(asks.take(a, 'dv_b'), false, 'another browser');
  assert.equal(asks.take(a, 'dv_a'), false, 'spent by the wrong try');
  const b = asks.ask('dv_a');
  assert.equal(asks.take(b, 'dv_a'), true);
  assert.equal(asks.take(b, 'dv_a'), false, 'not twice');
  const c = asks.ask('dv_a');
  now += TRUST_ASK_MS;
  assert.equal(asks.take(c, 'dv_a'), false, 'stale');
  assert.equal(asks.take(undefined, 'dv_a'), false);
  assert.equal(asks.take('x'.repeat(22), 'dv_a'), false);
});

test('only the owner’s own page counts as the owner’s browser', () => {
  const own = { ownOrigins: ['http://127.0.0.1:4747'], devOrigins: ['http://127.0.0.1:5173'] };
  const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;
  assert.equal(ownerBrowser(req({ origin: 'http://127.0.0.1:4747' }), { ...own, hasOwnerCookie: true }), true);
  assert.equal(ownerBrowser(req({ origin: 'http://127.0.0.1:4747', 'sec-fetch-site': 'same-origin' }), { ...own, hasOwnerCookie: true }), true);
  assert.equal(ownerBrowser(req({ origin: 'http://127.0.0.1:4747' }), { ...own, hasOwnerCookie: false }), false, 'no cookie');
  assert.equal(ownerBrowser(req({}), { ...own, hasOwnerCookie: true }), false, 'no page');
  assert.equal(ownerBrowser(req({ origin: 'http://127.0.0.1:4747', 'sec-fetch-site': 'same-site' }), { ...own, hasOwnerCookie: true }), false, 'another port');
  assert.equal(ownerBrowser(req({ origin: 'http://127.0.0.1:3000' }), { ...own, hasOwnerCookie: true }), false, 'a project’s page');
  assert.equal(ownerBrowser(req({ origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-site' }), { ...own, hasOwnerCookie: false }), true, 'Avec’s own development page');
});
