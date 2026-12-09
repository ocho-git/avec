import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { handleApi, type ApiDeps } from '../src/api.ts';
import { Directory, type Sql } from '../src/directory.ts';

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const origin = 'https://avec.dev';

/** The API over a real directory on SQLite, with a signing key of our own standing in for Google's. */
async function world() {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_people.sql', '0002_notifications.sql', '0003_huddle.sql', '0004_profiles.sql', '0005_sharing.sql', '0006_glance.sql', '0007_sessions.sql', '0008_verified_email.sql', '0009_repository.sql', '0010_host_version.sql']) db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  const sql: Sql = {
    run: async (text, ...params) => void db.prepare(text).run(...params),
    first: async <T>(text: string, ...params: (string | number | null)[]) => { const row = db.prepare(text).get(...params); return row && ({ ...row } as T); },
    all: async <T>(text: string, ...params: (string | number | null)[]) => db.prepare(text).all(...params).map((row) => ({ ...row }) as T),
  };
  const clock = { now: 1_800_000_000_000 };
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const deps: ApiDeps = { dir: new Directory(sql, () => clock.now), keys: async (kid) => (kid === 'k1' ? jwk : undefined), projectId: 'avec-cli', sessionSecret: 'worker-secret', secure: true, now: () => clock.now };
  /** What Firebase hands the page after a sign-in. */
  const token = async (uid: string, email: string) => {
    const s = clock.now / 1000;
    const body = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ iss: 'https://securetoken.google.com/avec-cli', aud: 'avec-cli', sub: uid, iat: s - 5, auth_time: s - 5, exp: s + 3600, email, email_verified: true })}`;
    return `${body}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, Buffer.from(body))).toString('base64url')}`;
  };
  /** One browser: it keeps the cookie it is given. */
  const browser = () => {
    let cookie = '';
    return async (method: string, path: string, body?: unknown, from = origin) => {
      const response = (await handleApi(new Request(`${origin}${path}`, { method, headers: { origin: from, ...(cookie ? { cookie } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), deps))!;
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!.endsWith('=') ? '' : set.split(';')[0]!;
      return { status: response.status, body: (await response.json()) as Record<string, any>, set };
    };
  };
  return { deps, token, browser, clock, db };
}

test('sign in, make a canvas, invite a friend, and the friend gets in', async () => {
  const w = await world();
  const jip = w.browser(), anna = w.browser(), stranger = w.browser();

  assert.equal((await jip('GET', '/api/me')).status, 401);
  assert.equal((await jip('POST', '/api/session', { idToken: 'made.up.token' })).status, 401);
  const signedIn = await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  assert.equal(signedIn.status, 200);
  assert.match(signedIn.set!, /^avec_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);

  const canvas = (await jip('POST', '/api/canvases', { name: 'zwaailicht' })).body;
  assert.deepEqual((await jip('GET', '/api/me')).body.canvases.map(({ id, name, role }: { id: string; name: string; role: string }) => ({ id, name, role })), [canvas]);
  const invite = await jip('POST', `/api/c/${canvas.id}/invites`, { email: 'anna@example.com' });
  assert.match(invite.body.link, /^https:\/\/avec\.dev\/join\/[A-Za-z0-9_-]{43}$/);
  const code = invite.body.link.split('/').at(-1);

  // Anna signs in from the invite link and is in. A stranger who signs in is someone, but on no canvas.
  const joined = await anna('POST', '/api/session', { idToken: await w.token('uid-anna', 'anna@example.com'), invite: code });
  assert.equal(joined.body.joined, canvas.id);
  assert.deepEqual((await anna('GET', `/api/c/${canvas.id}/members`)).body.members.map((m: { role: string }) => m.role), ['owner', 'member']);
  await stranger('POST', '/api/session', { idToken: await w.token('uid-mallory', 'mallory@example.com') });
  assert.deepEqual((await stranger('GET', '/api/me')).body.canvases, []);
  assert.equal((await stranger('GET', `/api/c/${canvas.id}/members`)).status, 404, 'a canvas you are not on does not exist for you');
  assert.equal((await stranger('POST', `/api/c/${canvas.id}/invites`, { email: 'x@example.com' })).status, 404);
  assert.equal((await stranger('POST', '/api/invites/accept', { code, idToken: await w.token('uid-mallory', 'mallory@example.com') })).status, 403, 'someone else\'s invite');
  assert.equal((await stranger('POST', '/api/invites/accept', { code, idToken: await w.token('uid-anna', 'anna@example.com') })).status, 403, 'with someone else\'s sign-in');

  // A page elsewhere cannot use this browser's cookie to change anything.
  assert.equal((await jip('POST', '/api/canvases', { name: 'theirs' }, 'https://evil.example')).status, 403);
  // The session runs out.
  w.clock.now += 31 * 86_400_000;
  assert.equal((await jip('GET', '/api/me')).status, 401);
});

test('signing out everywhere ends every session of that person, and only theirs', async () => {
  const w = await world();
  const laptop = w.browser(), phone = w.browser(), anna = w.browser();
  await laptop('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  await phone('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  await anna('POST', '/api/session', { idToken: await w.token('uid-anna', 'anna@example.com') });
  assert.equal((await phone('GET', '/api/me')).status, 200);
  assert.equal((await laptop('POST', '/api/signout/everywhere', {}, 'https://evil.example')).status, 403, 'not from another site');
  const out = await laptop('POST', '/api/signout/everywhere');
  assert.equal(out.status, 200);
  assert.match(out.set ?? '', /Max-Age=0/);
  assert.equal((await phone('GET', '/api/me')).status, 401, 'the other browser is out too');
  assert.equal((await laptop('GET', '/api/me')).status, 401);
  assert.equal((await anna('GET', '/api/me')).status, 200, 'someone else stays in');
  await phone('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  assert.equal((await phone('GET', '/api/me')).status, 200, 'signing in again works');
});

test('linking a Mac through the API', async () => {
  const w = await world();
  const jip = w.browser(), mac = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  const canvas = (await jip('POST', '/api/canvases', { name: 'zwaailicht' })).body;

  const link = (await mac('POST', '/api/link/start', { name: "Jip's MacBook" })).body;
  assert.match(link.url, /^https:\/\/avec\.dev\/link\?code=[a-z0-9]{4}-[a-z0-9]{4}$/);
  assert.equal((await mac('POST', '/api/link/collect', { device: link.device })).status, 202);
  assert.deepEqual((await jip('GET', `/api/link/${link.user}`)).body, { hostName: "Jip's MacBook", createdAt: w.clock.now, claim: 'old', fit: { [canvas.id]: 'open' } });
  assert.equal((await mac('POST', '/api/link/approve', { user: link.user, canvas: canvas.id })).status, 401, 'approving needs a signed-in person');
  assert.equal((await jip('POST', '/api/link/approve', { user: link.user, canvas: canvas.id })).status, 200);

  const linked = await mac('POST', '/api/link/collect', { device: link.device });
  assert.equal(linked.status, 200);
  assert.equal(linked.body.canvas, canvas.id);
  assert.ok(linked.body.token.length >= 43);
  assert.equal((await mac('POST', '/api/link/collect', { device: link.device })).status, 410, 'collected once');
  assert.deepEqual((await w.deps.dir.hostByToken(linked.body.token))?.host, linked.body.host);
  // Its owner's email, as Firebase checked it, goes with the Mac's link: a name alone can be anyone's.
  assert.equal((await w.deps.dir.hostByToken(linked.body.token))?.ownerEmail, 'jip@example.com');
  await w.deps.dir.signIn({ uid: 'uid-jip', email: 'someone@example.com', emailVerified: false });
  assert.equal((await w.deps.dir.hostByToken(linked.body.token))?.ownerEmail, undefined, 'an email nobody checked is never shown');
  await w.deps.dir.signIn({ uid: 'uid-jip', email: 'jip@example.com', emailVerified: true });
  assert.equal((await jip('GET', '/api/me')).body.hosts.length, 1);
  // Which Avec it runs, as it says on connecting: on its own person's page only.
  await w.deps.dir.setHostVersion(linked.body.host, '0.5.3');
  assert.equal((await jip('GET', '/api/me')).body.hosts[0].version, '0.5.3');
  const anna = w.browser();
  await anna('POST', '/api/session', { idToken: await w.token('uid-anna', 'anna@example.com') });
  assert.ok(!JSON.stringify((await anna('GET', '/api/me')).body).includes('0.5.3'), 'nobody else sees it');
  // Asked over plain HTTP, before it joins the room: who it is linked for, with their checked email.
  const whose = async () => { const r = await handleApi(new Request(`${origin}/api/host/owner`, { headers: { authorization: `Bearer ${linked.body.token}` } }), w.deps); return { status: r!.status, body: await r!.json() as Record<string, any> }; };
  assert.deepEqual((await whose()).body, { canvas: canvas.id, owner: { id: linked.body.owner.id, name: 'jip', email: 'jip@example.com' }, repo: 'open' });
  assert.equal((await jip('DELETE', `/api/hosts/${linked.body.host}`)).status, 200);
  assert.equal((await whose()).status, 401, 'a revoked link says so');
  assert.equal(await w.deps.dir.hostByToken(linked.body.token), undefined, 'unlinked');
});

test('the huddle: one meeting per canvas, a pass per person, and only for people on the canvas', async () => {
  const w = await world();
  const calls: { path: string; body: any; auth: string | null }[] = [];
  w.deps.huddle = {
    accountId: 'acct', appId: 'app', token: 'api-token', preset: 'group_call_host',
    fetcher: (async (input: string, init: RequestInit) => {
      const path = input.split('/realtime/kit/app')[1]!;
      calls.push({ path, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get('authorization') });
      return Response.json(path === '/meetings' ? { success: true, data: { id: `meeting-${calls.length}` } } : { success: true, data: { token: `pass-for-${JSON.parse(String(init.body)).custom_participant_id}` } });
    }) as unknown as typeof fetch,
  };
  const jip = w.browser(), stranger = w.browser();
  const me = (await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') })).body.person;
  await stranger('POST', '/api/session', { idToken: await w.token('uid-mallory', 'mallory@example.com') });
  const canvas = (await jip('POST', '/api/canvases', { name: 'zwaailicht' })).body;

  const first = await jip('POST', `/api/c/${canvas.id}/huddle`, {});
  assert.deepEqual(first.body, { token: `pass-for-${me.id}` });
  await jip('POST', `/api/c/${canvas.id}/huddle`, {});
  assert.deepEqual(calls.map((c) => c.path), ['/meetings', '/meetings/meeting-1/participants', '/meetings/meeting-1/participants'], 'the meeting is made once');
  assert.deepEqual(calls[1]!.body, { name: me.name, preset_name: 'group_call_host', custom_participant_id: me.id });
  assert.equal(calls[0]!.auth, 'Bearer api-token');
  assert.ok(!JSON.stringify(first.body).includes('api-token'), 'the API token never reaches a browser');
  assert.equal((await stranger('POST', `/api/c/${canvas.id}/huddle`, {})).status, 404, 'not for someone who is not on the canvas');
  delete w.deps.huddle;
  assert.equal((await jip('POST', `/api/c/${canvas.id}/huddle`, {})).status, 503);
});

test('a person sets how they show up: a name and a username nobody else has', async () => {
  const w = await world();
  const jip = w.browser(), anna = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  await anna('POST', '/api/session', { idToken: await w.token('uid-anna', 'anna@example.com') });
  const canvas = (await jip('POST', '/api/canvases', { name: 'zw' })).body;

  const set = await jip('POST', '/api/me', { name: '  Jip   van der Velde ', username: '@Jip' });
  assert.deepEqual([set.body.profile.name, set.body.profile.username], ['Jip van der Velde', 'jip']);
  assert.equal((await jip('GET', '/api/me')).body.person.name, 'Jip van der Velde', 'what he writes from now on carries the new name');
  assert.equal((await anna('POST', '/api/me', { username: 'jip' })).status, 400, 'taken');
  assert.equal((await anna('POST', '/api/me', { username: 'claude' })).status, 400, 'an agent\'s tag is nobody\'s username');
  assert.equal((await anna('POST', '/api/me', { username: 'a b' })).status, 400);
  assert.equal((await anna('POST', '/api/me', { name: '' })).status, 400);
  assert.equal((await anna('POST', '/api/me', { username: 'anna' }, 'https://evil.example')).status, 403, 'not from another site');
  assert.equal((await jip('POST', '/api/me', { username: '' })).body.profile.username, undefined, 'a username can be given up');
  assert.deepEqual((await jip('GET', `/api/c/${canvas.id}/members`)).body.members.map((m: { name: string }) => m.name), ['Jip van der Velde']);
});

test('sharing: an invite goes out by email, a join link can be shared and replaced, and someone taken off stays off', async () => {
  const w = await world();
  const sent: { to: string; subject: string; text: string }[] = [];
  const kicked: string[] = [];
  w.deps.mail = async (to, m) => void sent.push({ to, ...m });
  w.deps.kick = async (canvasId, personId) => void kicked.push(`${canvasId}:${personId}`);
  const jip = w.browser(), anna = w.browser(), bo = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  await anna('POST', '/api/session', { idToken: await w.token('uid-anna', 'anna@example.com') });
  await bo('POST', '/api/session', { idToken: await w.token('uid-bo', 'bo@example.com') });
  const canvas = (await jip('POST', '/api/canvases', { name: 'zwaailicht' })).body;

  // An email invite: the email carries the link.
  const invite = await jip('POST', `/api/c/${canvas.id}/invites`, { email: 'Anna@Example.com' });
  assert.equal(invite.body.sent, true);
  assert.equal(sent[0]!.to, 'anna@example.com');
  assert.match(sent[0]!.subject, /invited you to zwaailicht/);
  assert.ok(sent[0]!.text.includes(invite.body.link));
  assert.deepEqual((await jip('GET', `/api/c/${canvas.id}/members`)).body.invited.map((i: { email: string }) => i.email), ['anna@example.com']);

  // The join link: anyone with it gets in.
  const owner = (await jip('GET', `/api/c/${canvas.id}/members`)).body;
  assert.match(owner.joinLink, /^https:\/\/avec\.dev\/join\/[A-Za-z0-9_-]{43}$/);
  assert.equal((await jip('GET', `/api/c/${canvas.id}/members`)).body.joinLink, owner.joinLink, 'the same link until it is replaced');
  const code = owner.joinLink.split('/').at(-1);
  assert.equal((await bo('POST', '/api/invites/accept', { code, idToken: await w.token('uid-bo', 'bo@example.com') })).body.joined, canvas.id);
  const asMember = (await bo('GET', `/api/c/${canvas.id}/members`)).body;
  assert.equal(asMember.joinLink, undefined, 'only the owner sees the link');
  assert.equal(asMember.removed, undefined);

  // A new link: the old one stops working.
  const fresh = (await jip('POST', `/api/c/${canvas.id}/join-link`)).body.joinLink;
  assert.notEqual(fresh, owner.joinLink);
  assert.equal((await bo('POST', `/api/c/${canvas.id}/join-link`)).status, 403, 'only the owner makes a new link');
  assert.equal((await anna('POST', '/api/invites/accept', { code, idToken: await w.token('uid-anna', 'anna@example.com') })).status, 403, 'the old link');

  // Taking Bo off: only the owner can, Bo is let go at once, and neither the link nor his invite gets him back.
  const bob = (await jip('GET', `/api/c/${canvas.id}/members`)).body.members.find((m: { name: string }) => m.name === 'bo').id;
  assert.equal((await bo('DELETE', `/api/c/${canvas.id}/members/${bob}`)).status, 403);
  assert.equal((await jip('DELETE', `/api/c/${canvas.id}/members/${bob}`)).status, 200);
  assert.deepEqual(kicked, [`${canvas.id}:${bob}`]);
  assert.equal((await bo('GET', `/api/c/${canvas.id}/members`)).status, 404);
  const back = await bo('POST', '/api/invites/accept', { code: fresh.split('/').at(-1), idToken: await w.token('uid-bo', 'bo@example.com') });
  assert.equal(back.status, 403);
  assert.match(back.body.error, /taken off/);
  assert.deepEqual((await jip('GET', `/api/c/${canvas.id}/members`)).body.removed.map((r: { name: string }) => r.name), ['bo']);

  // Only the owner can invite him again, and that invite lets him back in.
  const annaIn = await anna('POST', '/api/invites/accept', { code: invite.body.link.split('/').at(-1), idToken: await w.token('uid-anna', 'anna@example.com') });
  assert.equal(annaIn.body.joined, canvas.id);
  assert.equal((await anna('POST', `/api/c/${canvas.id}/invites`, { email: 'bo@example.com' })).status, 400);
  const again = await jip('POST', `/api/c/${canvas.id}/invites`, { email: 'bo@example.com' });
  assert.equal((await bo('POST', '/api/invites/accept', { code: again.body.link.split('/').at(-1), idToken: await w.token('uid-bo', 'bo@example.com') })).body.joined, canvas.id);
  assert.deepEqual((await jip('GET', `/api/c/${canvas.id}/members`)).body.removed, []);
  assert.equal((await jip('DELETE', `/api/c/${canvas.id}/members/${(await jip('GET', '/api/me')).body.person.id}`)).status, 403, 'not yourself');
});

test('signing out everywhere and unlinking a Mac close what is open on each canvas; a failed close is said, and taking someone off can be asked again', async () => {
  const w = await world();
  const closed: string[] = [];
  let failing = 0;
  w.deps.disconnect = async (canvasId, target) => {
    if (failing > 0) { failing--; throw new Error('room unreachable'); }
    closed.push(`${canvasId}:${'person' in target ? target.person : target.host}`);
  };
  const jip = w.browser(), mac = w.browser(), bo = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  const one = (await jip('POST', '/api/canvases', { name: 'one' })).body, two = (await jip('POST', '/api/canvases', { name: 'two' })).body;
  const me = (await jip('GET', '/api/me')).body.person.id;

  // Unlinking a Mac closes its connection to its canvas.
  const link = (await mac('POST', '/api/link/start', { name: 'Mac' })).body;
  await jip('POST', '/api/link/approve', { user: link.user, canvas: one.id });
  const linked = (await mac('POST', '/api/link/collect', { device: link.device })).body;
  failing = 3;
  assert.equal((await jip('DELETE', `/api/hosts/${linked.host}`)).status, 502, 'the close failed three times: said');
  assert.equal(await w.deps.dir.hostByToken(linked.token), undefined, 'unlinked all the same');
  assert.equal((await jip('DELETE', `/api/hosts/${linked.host}`)).status, 200, 'asked again');
  assert.deepEqual(closed, [`${one.id}:${linked.host}`], 'and this time it closes');

  // Signing out everywhere closes this person's pages on every canvas they are on. A room that fails once is tried again.
  closed.length = 0;
  failing = 1;
  assert.equal((await jip('POST', '/api/signout/everywhere')).status, 200);
  assert.deepEqual(closed.sort(), [`${one.id}:${me}`, `${two.id}:${me}`].sort());

  // A room that keeps failing: said, not swallowed.
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  failing = 99;
  const out = await jip('POST', '/api/signout/everywhere');
  assert.equal(out.status, 502);
  assert.match(out.set ?? '', /Max-Age=0/, 'signed out all the same');

  // Taking someone off: a failed kick is said, and the owner can ask again.
  failing = 0;
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  await bo('POST', '/api/session', { idToken: await w.token('uid-bo', 'bo@example.com') });
  const code = (await jip('GET', `/api/c/${one.id}/members`)).body.joinLink.split('/').at(-1);
  await bo('POST', '/api/invites/accept', { code, idToken: await w.token('uid-bo', 'bo@example.com') });
  const bob = (await jip('GET', `/api/c/${one.id}/members`)).body.members.find((m: { name: string }) => m.name === 'bo').id;
  let kicks = 0;
  w.deps.kick = async () => { kicks++; if (kicks <= 3) throw new Error('room unreachable'); };
  assert.equal((await jip('DELETE', `/api/c/${one.id}/members/${bob}`)).status, 502);
  assert.equal(kicks, 3, 'tried three times');
  assert.equal((await jip('DELETE', `/api/c/${one.id}/members/${bob}`)).status, 200, 'asked again, it goes through');
  assert.equal((await bo('DELETE', `/api/c/${one.id}/members/${bob}`)).status, 403, 'only the owner asks');
});

test('a signed-in page tells the room its person’s checked email from a fresh token of the same account, never from itself', async () => {
  const w = await world();
  const jip = w.browser(), anna = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  await anna('POST', '/api/session', { idToken: await w.token('uid-anna', 'anna@example.com') });
  assert.equal((await jip('GET', '/api/me')).body.emailChecked, true);
  // Signed in before Avec kept checked emails: the session stands, the email is unknown.
  w.db.exec('update people set verified_email = null');
  const me = (await jip('GET', '/api/me')).body;
  assert.equal(me.emailChecked, false);
  assert.equal(JSON.stringify(me).includes('jip@example.com'), false, 'the address itself is not in the answer');
  const id = me.person.id;
  // Another account's token, an address from the page, a made-up token, another site: nothing changes.
  assert.equal((await jip('POST', '/api/me/email', { idToken: await w.token('uid-anna', 'anna@example.com') })).status, 403);
  assert.equal((await jip('POST', '/api/me/email', { idToken: 'made.up.token', email: 'jip@example.com' })).status, 401);
  assert.equal((await jip('POST', '/api/me/email', { idToken: await w.token('uid-jip', 'jip@example.com') }, 'https://evil.example')).status, 403);
  assert.equal((await w.browser()('POST', '/api/me/email', { idToken: await w.token('uid-jip', 'jip@example.com') })).status, 401, 'signed in only');
  assert.equal(await w.deps.dir.verifiedEmail(id), undefined);
  assert.equal(await w.deps.dir.verifiedEmail((await anna('GET', '/api/me')).body.person.id), undefined, 'nor is Anna’s set by Jip’s page');
  // Its own fresh token: known now, and a Mac's link says it.
  const sent = await jip('POST', '/api/me/email', { idToken: await w.token('uid-jip', 'jip@example.com') });
  assert.deepEqual([sent.status, sent.body], [200, { emailChecked: true }]);
  assert.equal(await w.deps.dir.verifiedEmail(id), 'jip@example.com');
  assert.equal((await jip('GET', '/api/me')).body.person.id, id, 'still the same person, same session');
  // A token for a Firebase account Avec never saw makes nobody.
  const before = (w.db.prepare('select count(*) as n from people').get() as { n: number }).n;
  assert.equal((await jip('POST', '/api/me/email', { idToken: await w.token('uid-new', 'new@example.com') })).status, 403);
  assert.equal((w.db.prepare('select count(*) as n from people').get() as { n: number }).n, before);
});

const repoOf = (...roots: string[]) => ({ roots: roots.map((r) => r.repeat(64).slice(0, 64)).sort() });

test('a canvas holds one repository: another is refused by the room, whatever the page offered', async () => {
  const w = await world();
  const jip = w.browser(), anna = w.browser(), mac = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  await anna('POST', '/api/session', { idToken: await w.token('uid-anna', 'anna@example.com') });
  const canvas = (await jip('POST', '/api/canvases', { name: 'zwaailicht' })).body;
  const code = (await jip('POST', `/api/c/${canvas.id}/invites`, { email: 'anna@example.com' })).body.link.split('/').at(-1);
  await anna('POST', '/api/invites/accept', { code, idToken: await w.token('uid-anna', 'anna@example.com') });
  const start = async (repo?: unknown) => (await mac('POST', '/api/link/start', { name: 'Mac', ...(repo ? { repo } : {}) })).body.user as string;
  const app = repoOf('a'), other = repoOf('b'), merged = repoOf('a', 'c');

  // A member's link never says what a canvas holds.
  assert.equal((await anna('POST', '/api/link/approve', { user: await start(other), canvas: canvas.id })).status, 200);
  assert.equal(await w.deps.dir.canvasRepo(canvas.id), undefined);
  // Its owner's first link does.
  const first = await start(app);
  assert.deepEqual((await jip('GET', `/api/link/${first}`)).body.fit, { [canvas.id]: 'open' });
  assert.equal((await jip('POST', '/api/link/approve', { user: first, canvas: canvas.id })).status, 200);
  assert.deepEqual(await w.deps.dir.canvasRepo(canvas.id), app.roots);
  // Another repository: shown as such to the page, and refused by the room for the owner and members alike.
  const wrong = await start(other);
  assert.deepEqual((await jip('GET', `/api/link/${wrong}`)).body, { hostName: 'Mac', createdAt: w.clock.now, claim: 'roots', fit: { [canvas.id]: 'other' } });
  const refused = await jip('POST', '/api/link/approve', { user: wrong, canvas: canvas.id });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /another repository/);
  assert.equal((await anna('POST', '/api/link/approve', { user: wrong, canvas: canvas.id, replace: true })).status, 409, 'a member cannot replace it');
  // A merged history with a root in common is the same repository, and the canvas keeps both roots from then on.
  assert.equal((await jip('POST', '/api/link/approve', { user: await start(merged), canvas: canvas.id })).status, 200);
  assert.deepEqual(await w.deps.dir.canvasRepo(canvas.id), merged.roots);
  // Cannot prove: an older Mac, a shallow clone, a project with no commit yet. Each says what to do.
  assert.match((await jip('POST', '/api/link/approve', { user: await start(), canvas: canvas.id })).body.error, /Update Avec/);
  assert.match((await jip('POST', '/api/link/approve', { user: await start({ roots: [], shallow: true }), canvas: canvas.id })).body.error, /shallow clone/);
  assert.match((await jip('POST', '/api/link/approve', { user: await start({ roots: [] }), canvas: canvas.id })).body.error, /no commit yet/);
  // A Mac that could not read its history says so: told to try again, not to update.
  const unread = (await jip('POST', '/api/link/approve', { user: await start({ roots: [], unknown: true }), canvas: canvas.id })).body.error;
  assert.match(unread, /could not read/);
  assert.doesNotMatch(unread, /Update Avec/);
  // A claim that is not well formed counts as none.
  assert.match((await jip('POST', '/api/link/approve', { user: await start({ roots: ['nope'] }), canvas: canvas.id })).body.error, /Update Avec/);
  // The owner may make it hold another repository, on purpose.
  assert.equal((await jip('POST', '/api/link/approve', { user: await start(other), canvas: canvas.id, replace: true })).status, 200);
  assert.deepEqual(await w.deps.dir.canvasRepo(canvas.id), other.roots);
  // A new canvas takes no repository from a project with no commit; an older Mac may still link to a canvas that has none.
  const fresh = (await jip('POST', '/api/canvases', { name: 'fresh' })).body;
  assert.equal((await jip('POST', '/api/link/approve', { user: await start({ roots: [] }), canvas: fresh.id })).status, 200);
  assert.equal((await jip('POST', '/api/link/approve', { user: await start(), canvas: fresh.id })).status, 200);
  assert.equal(await w.deps.dir.canvasRepo(fresh.id), undefined);
});

test('a linked Mac asks before it shares: another repository is told so, and an older canvas takes the project named like it from its owner’s Mac', async () => {
  const w = await world();
  const jip = w.browser(), anna = w.browser(), mac = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  await anna('POST', '/api/session', { idToken: await w.token('uid-anna', 'anna@example.com') });
  const canvas = (await jip('POST', '/api/canvases', { name: 'Zwaailicht' })).body;
  const code = (await jip('POST', `/api/c/${canvas.id}/invites`, { email: 'anna@example.com' })).body.link.split('/').at(-1);
  await anna('POST', '/api/invites/accept', { code, idToken: await w.token('uid-anna', 'anna@example.com') });
  // Two Macs linked before canvases kept a repository: one of Jip's, one of Anna's.
  const link = async (by: typeof jip) => {
    const { device, user } = (await mac('POST', '/api/link/start', { name: 'Mac' })).body;
    await by('POST', '/api/link/approve', { user, canvas: canvas.id });
    return (await mac('POST', '/api/link/collect', { device })).body.token as string;
  };
  const jipsMac = await link(jip), annasMac = await link(anna);
  const ask = async (token: string, repo?: string, project = '') => (await (await handleApi(new Request(`${origin}/api/host/owner`, { headers: { authorization: `Bearer ${token}`, ...(repo ? { 'x-avec-repo': repo } : {}), ...(project ? { 'x-avec-project': project } : {}) } }), w.deps))!.json() as { repo: string });
  const a = repoOf('a').roots.join(','), b = repoOf('b').roots.join(',');
  // Anna's Mac cannot say what the canvas holds; neither can a project of Jip's named otherwise, nor an older Mac.
  assert.equal((await ask(annasMac, a, 'Zwaailicht')).repo, 'open');
  assert.equal((await ask(jipsMac, b, 'sudoku')).repo, 'open');
  assert.equal((await ask(jipsMac)).repo, 'open');
  assert.equal(await w.deps.dir.canvasRepo(canvas.id), undefined);
  // Jip's project named like the canvas: the canvas holds its repository from now on.
  assert.equal((await ask(jipsMac, a, 'zwaailicht')).repo, 'same');
  assert.deepEqual(await w.deps.dir.canvasRepo(canvas.id), repoOf('a').roots);
  // The other project, linked onto it before: told it is another repository, from either Mac.
  assert.equal((await ask(jipsMac, b, 'sudoku')).repo, 'other');
  assert.equal((await ask(annasMac, b)).repo, 'other');
  // Cannot prove: told so, never 'other'.
  assert.equal((await ask(jipsMac, 'shallow')).repo, 'unproven');
  assert.equal((await ask(jipsMac, 'none')).repo, 'unproven');
  assert.equal((await ask(jipsMac)).repo, 'unproven', 'an older Mac');
  assert.equal((await ask(jipsMac, 'unknown')).repo, 'unproven', 'a history its Mac could not read');
  // A lane that checked out a history merging an unrelated library: the same repository, but the canvas does not
  // widen to the library's roots, from the owner's Mac or a member's. Only the owner's approved link adds roots.
  const withLib = repoOf('a', 'd').roots.join(','), lib = repoOf('d').roots.join(',');
  assert.equal((await ask(jipsMac, withLib, 'zwaailicht')).repo, 'same');
  assert.equal((await ask(annasMac, withLib, 'zwaailicht')).repo, 'same');
  assert.deepEqual(await w.deps.dir.canvasRepo(canvas.id), repoOf('a').roots);
  assert.equal((await ask(annasMac, lib)).repo, 'other', 'the library on its own is still another repository');
  // A checkout of another history: told whether the project is related all the same, by its branches' and tags' roots.
  const askAll = async (token: string, repo: string, all?: string) => (await (await handleApi(new Request(`${origin}/api/host/owner`, { headers: { authorization: `Bearer ${token}`, 'x-avec-repo': repo, ...(all ? { 'x-avec-repo-all': all } : {}) } }), w.deps))!.json() as { repo: string; related?: boolean });
  const pages = repoOf('e').roots.join(',');
  assert.equal((await askAll(jipsMac, pages, repoOf('a', 'e').roots.join(','))).related, true, 'gh-pages of this project: related');
  assert.equal((await askAll(annasMac, pages, repoOf('b', 'e').roots.join(','))).related, undefined, 'another project: not related');
  assert.equal((await askAll(jipsMac, pages)).related, undefined, 'no claim of the branches: not related');
  assert.equal((await askAll(jipsMac, pages, 'shallow')).related, undefined);
  assert.equal((await askAll(jipsMac, a, repoOf('a', 'e').roots.join(','))).related, undefined, 'only ever said with other');
  // Up to 64 roots in the branches' claim; more is no claim.
  const many = (n: number) => Array.from({ length: n }, (_, i) => (i + 1).toString(16).padStart(64, '0'));
  assert.equal((await askAll(jipsMac, pages, [...many(63), repoOf('a').roots[0]!].join(','))).related, true);
  assert.equal((await askAll(jipsMac, pages, [...many(64), repoOf('a').roots[0]!].join(','))).related, undefined);
});

test('a Mac closes its own link with its own secret, and nothing else; a failed close is said, and asked again', async () => {
  const w = await world();
  const jip = w.browser(), mac = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  const canvas = (await jip('POST', '/api/canvases', { name: 'Zwaailicht' })).body;
  const link = async () => {
    const { device, user } = (await mac('POST', '/api/link/start', { name: 'Mac' })).body;
    await jip('POST', '/api/link/approve', { user, canvas: canvas.id });
    return (await mac('POST', '/api/link/collect', { device })).body.token as string;
  };
  const first = await link(), second = await link();
  const closed: unknown[] = [];
  w.deps.disconnect = async (canvasId, target) => { closed.push({ canvasId, target }); };
  const unlink = async (token: string) => (await handleApi(new Request(`${origin}/api/host/unlink`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }), w.deps))!.status;
  const owner = async (token: string) => (await handleApi(new Request(`${origin}/api/host/owner`, { headers: { authorization: `Bearer ${token}` } }), w.deps))!.status;
  assert.equal(await unlink(first), 200);
  assert.equal(await owner(first), 401, 'its link no longer stands');
  assert.equal(await owner(second), 200, 'another Mac’s link stands');
  assert.equal(closed.length, 1, 'its open connection is closed');
  // Asked again: its connection is closed again (a retry after a failed close must close it). A secret the room
  // never gave: the same plain answer, and nothing closed.
  assert.equal(await unlink(first), 200);
  assert.equal(closed.length, 2);
  assert.equal(await unlink('nope'), 200);
  assert.equal(closed.length, 2);
  // The room cannot close the connection: not 2xx, so the Mac keeps the link to ask again.
  w.deps.disconnect = async () => { throw new Error('room down'); };
  assert.equal(await unlink(second), 502);
  assert.equal(await owner(second), 401, 'revoked all the same');
  w.deps.disconnect = async (canvasId, target) => { closed.push({ canvasId, target }); };
  assert.equal(await unlink(second), 200, 'asked again, it closes');
  assert.equal(closed.length, 3);
});

test('emails on a canvas: the owner sees everyone’s, a member only their own and the owner’s, nobody else none', async () => {
  const w = await world();
  const jip = w.browser(), anna = w.browser(), bo = w.browser(), stranger = w.browser(), out = w.browser();
  await jip('POST', '/api/session', { idToken: await w.token('uid-jip', 'jip@example.com') });
  const canvas = (await jip('POST', '/api/canvases', { name: 'zwaailicht' })).body;
  const code = (await jip('GET', `/api/c/${canvas.id}/members`)).body.joinLink.split('/').at(-1);
  for (const [who, uid, email] of [[anna, 'uid-anna', 'anna@example.com'], [bo, 'uid-bo', 'bo@example.com']] as const) {
    await who('POST', '/api/session', { idToken: await w.token(uid, email) });
    assert.equal((await who('POST', '/api/invites/accept', { code, idToken: await w.token(uid, email) })).body.joined, canvas.id);
  }
  await stranger('POST', '/api/session', { idToken: await w.token('uid-x', 'x@example.com') });
  const emails = async (who: typeof jip) => Object.fromEntries((await who('GET', `/api/c/${canvas.id}/members`)).body.members.map((m: { name: string; email?: string }) => [m.name, m.email ?? null]));

  assert.deepEqual(await emails(jip), { jip: 'jip@example.com', anna: 'anna@example.com', bo: 'bo@example.com' });
  assert.deepEqual(await emails(anna), { jip: 'jip@example.com', anna: 'anna@example.com', bo: null }, 'another member’s email never reaches a member');
  assert.deepEqual(await emails(bo), { jip: 'jip@example.com', anna: null, bo: 'bo@example.com' });
  const raw = JSON.stringify((await anna('GET', `/api/c/${canvas.id}/members`)).body);
  assert.ok(!raw.includes('bo@example.com'), 'not in the answer at all');
  assert.equal((await stranger('GET', `/api/c/${canvas.id}/members`)).status, 404);
  assert.equal((await out('GET', `/api/c/${canvas.id}/members`)).status, 401);

  // Each person's own checked email comes with /api/me, to them alone.
  assert.equal((await anna('GET', '/api/me')).body.email, 'anna@example.com');
  assert.ok(!JSON.stringify((await anna('GET', '/api/me')).body).includes('jip@example.com'));
});
