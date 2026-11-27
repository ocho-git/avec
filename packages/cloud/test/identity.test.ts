import assert from 'node:assert/strict';
import { test } from 'node:test';
import { googleKeys, hashSecret, newSecret, readSession, readSessionClaims, signSession, verifyIdToken } from '../src/identity.ts';

const b64 = (value: unknown) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

/** A signing key of our own, standing in for one of Google's. */
async function keyPair() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const sign = async (claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', kid: 'key-1', typ: 'JWT' }) => {
    const body = `${b64(header)}.${b64(claims)}`;
    const signature = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, Buffer.from(body))).toString('base64url');
    return `${body}.${signature}`;
  };
  return { sign, keys: async (kid: string) => (kid === 'key-1' ? jwk : undefined) };
}

const now = 1_800_000_000_000, s = now / 1000;
const good = { iss: 'https://securetoken.google.com/avec-cli', aud: 'avec-cli', sub: 'uid-anna', iat: s - 10, auth_time: s - 10, exp: s + 3600, email: 'Anna@Example.com', email_verified: true, name: 'Anna' };

test('a Firebase token is accepted only when everything about it is right', async () => {
  const { sign, keys } = await keyPair();
  assert.deepEqual(await verifyIdToken(await sign(good), 'avec-cli', keys, now), { uid: 'uid-anna', email: 'anna@example.com', emailVerified: true, name: 'Anna' });

  const refused = async (token: string) => assert.equal(typeof (await verifyIdToken(token, 'avec-cli', keys, now)), 'string');
  await refused(await sign({ ...good, exp: s - 1 })); // run out
  await refused(await sign({ ...good, aud: 'another-project' }));
  await refused(await sign({ ...good, iss: 'https://securetoken.google.com/another-project' }));
  await refused(await sign({ ...good, sub: '' }));
  await refused(await sign({ ...good, iat: s + 3600 })); // from the future
  await refused(await sign(good, { alg: 'RS256', kid: 'key-unknown' })); // a key Google does not list
  await refused(`${b64({ alg: 'none', kid: 'key-1' })}.${b64(good)}.`); // unsigned
  await refused(`${b64({ alg: 'HS256', kid: 'key-1' })}.${b64(good)}.${b64('x')}`); // signed some other way
  await refused('not.a.token');
  await refused('');

  // Someone else's key under the same name, and a token whose claims were changed after signing.
  const other = await keyPair();
  await refused(await other.sign(good));
  const [h, , sig] = (await sign(good)).split('.');
  await refused(`${h}.${b64({ ...good, sub: 'uid-jip' })}.${sig}`);
});

test('Google\'s keys are fetched once and kept as long as Google allows', async () => {
  const { keys } = await keyPair();
  const jwk = { ...(await keys('key-1'))!, kid: 'key-1' };
  let fetched = 0;
  const lookup = googleKeys((async () => { fetched++; return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'cache-control': 'public, max-age=20000' } }); }) as typeof fetch);
  assert.equal((await lookup('key-1'))?.kty, 'RSA');
  assert.equal((await lookup('key-1'))?.kty, 'RSA');
  assert.equal(fetched, 1);
  assert.equal(await lookup('key-unknown'), undefined);
  assert.equal(fetched, 1, 'an unknown key does not mean a fetch every time');
});

test('a session cookie is ours, unchanged and current, or it is nobody', async () => {
  const cookie = await signSession('p_anna', now + 1000, 'worker-secret');
  assert.equal(await readSession(cookie, 'worker-secret', now), 'p_anna');
  assert.equal(await readSession(cookie, 'worker-secret', now + 2000), undefined, 'run out');
  assert.equal(await readSession(cookie, 'another-secret', now), undefined);
  const [body, signature] = cookie.split('.');
  const forged = `${b64({ p: 'p_jip', e: now + 1000 })}.${signature}`;
  assert.equal(await readSession(forged, 'worker-secret', now), undefined, 'changed after signing');
  assert.equal(await readSession(`${body}.`, 'worker-secret', now), undefined);
  assert.equal(await readSession(undefined, 'worker-secret', now), undefined);
  assert.equal(await readSession(cookie, '', now), undefined, 'no secret, no sessions');
});

test('a session carries its version and when its person signed in; one from before versions is version 0', async () => {
  const cookie = await signSession('p_anna', now + 1000, 'worker-secret', { version: 3, signedInAt: now - 5 });
  assert.deepEqual(await readSessionClaims(cookie, 'worker-secret', now), { person: 'p_anna', expires: now + 1000, version: 3, signedInAt: now - 5 });
  const old = `${b64({ p: 'p_anna', e: now + 1000 })}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('worker-secret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(old))).toString('base64url');
  assert.deepEqual(await readSessionClaims(`${old}.${signature}`, 'worker-secret', now), { person: 'p_anna', expires: now + 1000, version: 0 }, 'an old cookie still works');
});

test('a Mac\'s secret is random and kept only as its hash', async () => {
  const a = newSecret(), b = newSecret();
  assert.notEqual(a, b);
  assert.ok(a.length >= 43);
  assert.equal(await hashSecret(a), await hashSecret(a));
  assert.notEqual(await hashSecret(a), await hashSecret(b));
  assert.match(await hashSecret(a), /^[0-9a-f]{64}$/);
});
