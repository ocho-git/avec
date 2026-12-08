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

test('once per browser session: an email that stays unknown is not asked again on every page', async () => {
  const { forgetEmailCheck, ASKED_KEY } = await import('../src/auth/email-check.ts');
  let sent = 0;
  const deps = { token: async () => 't', send: async () => { sent++; return ok(false); } };
  const kept = new Map<string, string>();
  const session = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  forgetEmailCheck();
  assert.equal(await checkEmail({ emailChecked: false }, deps, session), 'failed');
  assert.equal(await checkEmail({ emailChecked: false }, deps, session), 'failed', 'the same page');
  forgetEmailCheck(); // The next page in this browser session.
  assert.equal(await checkEmail({ emailChecked: false }, deps, session), 'failed');
  assert.equal(sent, 1);
  assert.equal(kept.get(ASKED_KEY), 'failed');
  // Without one to keep it in: once per page.
  forgetEmailCheck();
  await checkEmail({ emailChecked: false }, deps, undefined);
  assert.equal(sent, 2);
  forgetEmailCheck();
});
