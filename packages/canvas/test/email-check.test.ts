import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEmail, run } from '../src/auth/email-check.ts';

const ok = (emailChecked: boolean) => ({ ok: true as const, value: { emailChecked } });

test('a known email, or an older room that does not say: nothing is sent', async () => {
  let sent = 0;
  const deps = { token: async () => 't', send: async () => { sent++; return ok(true); } };
  assert.equal(await run({ emailChecked: true }, deps), 'known');
  assert.equal(await run({}, deps), 'known');
  assert.equal(sent, 0);
});

test('an unknown email: a fresh token of this browser’s own sign-in is sent, and nothing else', async () => {
  const seen: string[] = [];
  assert.equal(await run({ emailChecked: false }, { token: async () => 'fresh', send: async (t) => { seen.push(t); return ok(true); } }), 'sent');
  assert.deepEqual(seen, ['fresh']);
});

test('no Firebase sign-in in this browser, or a token the room refuses: sign in again', async () => {
  assert.equal(await run({ emailChecked: false }, { token: async () => null, send: async () => ok(true) }), 'sign-in');
  assert.equal(await run({ emailChecked: false }, { token: async () => 't', send: async () => ({ ok: false, status: 403, reason: 'x', said: true }) }), 'sign-in');
  assert.equal(await run({ emailChecked: false }, { token: async () => 't', send: async () => ({ ok: false, status: 0, reason: 'x', said: false }) }), 'failed');
});

test('once per page load', async () => {
  let sent = 0;
  const deps = { token: async () => 't', send: async () => { sent++; return ok(true); } };
  await checkEmail({ emailChecked: false }, deps);
  await checkEmail({ emailChecked: false }, deps);
  assert.equal(sent, 1);
});
