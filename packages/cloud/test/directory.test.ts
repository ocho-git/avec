import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Directory, type Sql } from '../src/directory.ts';

/** The same statements D1 runs, on SQLite in memory, with the real migration. */
function directory(clock = { now: 1_800_000_000_000 }, migrations = 8) {
  const db = new DatabaseSync(':memory:');
  db.exec('pragma foreign_keys = on');
  for (const file of ['0001_people.sql', '0002_notifications.sql', '0003_huddle.sql', '0004_profiles.sql', '0005_sharing.sql', '0006_glance.sql', '0007_sessions.sql', '0008_verified_email.sql', '0009_repository.sql', '0010_host_version.sql'].slice(0, migrations)) db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  const sql: Sql = {
    run: async (text, ...params) => void db.prepare(text).run(...params),
    // Rows as plain objects, which is how D1 gives them.
    first: async <T>(text: string, ...params: (string | number | null)[]) => { const row = db.prepare(text).get(...params); return row && ({ ...row } as T); },
    all: async <T>(text: string, ...params: (string | number | null)[]) => db.prepare(text).all(...params).map((row) => ({ ...row }) as T),
  };
  return { dir: new Directory(sql, () => clock.now), clock };
}
const jipIn = { uid: 'uid-jip', email: 'jip@example.com', emailVerified: true, name: 'Jip' };
const annaIn = { uid: 'uid-anna', email: 'anna@example.com', emailVerified: true };

test('signing in makes a person once; a canvas belongs to who made it', async () => {
  const { dir } = directory();
  const jip = await dir.signIn(jipIn);
  assert.deepEqual(await dir.signIn(jipIn), jip, 'the same person the second time');
  assert.equal((await dir.signIn(annaIn)).name, 'anna', 'a name from the address when the sign-in gives none');
  const canvas = await dir.createCanvas(jip, '  zwaailicht ');
  assert.equal(canvas.name, 'zwaailicht');
  assert.match(canvas.id, /^[a-z0-9]{10}$/);
  assert.deepEqual(await dir.canvasesOf(jip.id), [canvas]);
  assert.equal(await dir.role(canvas.id, jip.id), 'owner');
  assert.equal(await dir.role(canvas.id, 'p_nobody'), undefined);
});

test('an invite lets in the person it was written for, once, while it lasts', async () => {
  const { dir, clock } = directory();
  const jip = await dir.signIn(jipIn), anna = await dir.signIn(annaIn);
  const mallory = await dir.signIn({ uid: 'uid-mallory', email: 'mallory@example.com', emailVerified: true });
  const canvas = await dir.createCanvas(jip, 'zwaailicht');

  assert.equal(await dir.invite(canvas.id, anna.id, 'x@example.com'), undefined, 'only someone on the canvas can invite');
  assert.equal(await dir.invite(canvas.id, jip.id, 'not an address'), undefined);
  const code = (await dir.invite(canvas.id, jip.id, ' Anna@Example.com '))!;
  assert.ok(code.length >= 43);

  assert.equal(typeof (await dir.acceptInvite('made-up', anna, annaIn)), 'string');
  const wrong = await dir.acceptInvite(code, mallory, { email: 'mallory@example.com', emailVerified: true });
  assert.match(wrong as string, /This invite is for a…@example\.com/, 'says who it is for without giving the whole address away');
  assert.equal(typeof (await dir.acceptInvite(code, anna, { email: 'anna@example.com', emailVerified: false })), 'string', 'an address nobody confirmed does not count');
  assert.equal(await dir.role(canvas.id, anna.id), undefined);

  assert.deepEqual(await dir.acceptInvite(code, anna, annaIn), { canvas: canvas.id });
  assert.equal(await dir.role(canvas.id, anna.id), 'member');
  assert.deepEqual(await dir.acceptInvite(code, anna, annaIn), { canvas: canvas.id }, 'opening the link again is fine');
  assert.deepEqual((await dir.members(canvas.id)).map((m) => [m.name, m.role]), [['Jip', 'owner'], ['anna', 'member']]);

  const late = (await dir.invite(canvas.id, jip.id, 'mallory@example.com'))!;
  clock.now += 8 * 86_400_000;
  assert.match((await dir.acceptInvite(late, mallory, { email: 'mallory@example.com', emailVerified: true })) as string, /run out/);
});

test('linking a Mac: it asks, its owner agrees in the browser, it collects its secret once', async () => {
  const { dir, clock } = directory();
  const jip = await dir.signIn(jipIn), anna = await dir.signIn(annaIn);
  const canvas = await dir.createCanvas(jip, 'zwaailicht');

  const link = await dir.startLink("Jip's MacBook");
  assert.match(link.user, /^[a-z0-9]{4}-[a-z0-9]{4}$/);
  assert.equal(await dir.collectLink(link.device), 'waiting');
  assert.deepEqual(await dir.link(link.user.toUpperCase()), { hostName: "Jip's MacBook", createdAt: clock.now }, 'which Mac, and since when');
  assert.equal(await dir.approveLink(link.user, anna.id, canvas.id), false, 'someone who is not on the canvas cannot attach a Mac to it');
  assert.equal(await dir.approveLink(link.user, jip.id, canvas.id), true);
  assert.equal(await dir.approveLink(link.user, jip.id, canvas.id), false, 'a code is agreed to once');

  const linked = await dir.collectLink(link.device);
  assert.ok(typeof linked === 'object');
  assert.deepEqual([linked.canvas, linked.owner], [canvas.id, jip]);
  assert.equal(await dir.collectLink(link.device), 'gone', 'the secret is handed over once');
  assert.deepEqual(await dir.hostByToken(linked.token), { host: linked.host, canvas: canvas.id, owner: jip, ownerEmail: 'jip@example.com' });
  assert.equal(await dir.hostByToken('made-up'), undefined);
  assert.equal(await dir.hostByToken(''), undefined);

  await dir.revokeHost(linked.host, anna.id);
  assert.ok(await dir.hostByToken(linked.token), 'only its owner can unlink a Mac');
  await dir.revokeHost(linked.host, jip.id);
  assert.equal(await dir.hostByToken(linked.token), undefined);

  const slow = await dir.startLink('Another Mac');
  clock.now += 11 * 60_000;
  assert.equal(await dir.approveLink(slow.user, jip.id, canvas.id), false, 'a link nobody agreed to in time is gone');
  assert.equal(await dir.collectLink(slow.device), 'gone');
});

test('a member can link a Mac only for themselves; ending sessions bumps the version', async () => {
  const { dir } = directory();
  const jip = await dir.signIn(jipIn), anna = await dir.signIn(annaIn);
  const canvas = await dir.createCanvas(jip, 'zwaailicht');
  await dir.acceptInvite((await dir.joinCode(canvas.id, jip.id))!, anna, annaIn);
  const link = await dir.startLink("Anna's Mac");
  assert.equal(await dir.approveLink(link.user, anna.id, canvas.id), true, 'a member may approve');
  const linked = await dir.collectLink(link.device);
  assert.ok(typeof linked === 'object');
  assert.deepEqual(linked.owner, anna, 'and the Mac is hers, not the owner\'s');

  assert.equal((await dir.session(jip.id))?.version, 0);
  assert.equal(await dir.endSessions(jip.id), 1);
  assert.equal((await dir.session(jip.id))?.version, 1);
  assert.equal((await dir.session(anna.id))?.version, 0, 'only theirs');
});

test('cards: each canvas with its picture, who is in it now, newest activity first', async () => {
  const { dir, clock } = directory();
  const jip = await dir.signIn(jipIn), anna = await dir.signIn(annaIn);
  const quiet = await dir.createCanvas(jip, 'quiet');
  clock.now += 1000;
  const busy = await dir.createCanvas(jip, 'busy');
  let cards = await dir.cardsOf(jip.id);
  assert.deepEqual(cards.map((c) => c.name), ['busy', 'quiet'], 'never touched: by when it was made');
  assert.equal(cards[0]!.here.length, 0);
  const cover = { hash: 'a'.repeat(32), width: 1206, height: 2622, scale: 3, lane: 'zwaailicht', title: 'Home' };
  await dir.setGlance(quiet.id, { cover, activeAt: clock.now + 5000, here: [anna.id, 'p_gone'], listening: 1 });
  cards = await dir.cardsOf(jip.id);
  assert.deepEqual(cards.map((c) => c.name), ['quiet', 'busy']);
  assert.deepEqual(cards[0]!.cover, cover);
  assert.deepEqual(cards[0]!.here.map((p) => p.name), ['anna'], 'someone unknown is left out');
  assert.equal(cards[0]!.listening, 1);
  assert.equal(cards[0]!.members, 1);
  // Written again: replaced, not added.
  await dir.setGlance(quiet.id, { here: [], listening: 0 });
  cards = await dir.cardsOf(jip.id);
  assert.equal(cards.find((c) => c.id === quiet.id)!.cover, undefined);
  assert.deepEqual(await dir.cardsOf(anna.id), [], 'only canvases they are on');
});

test('cards say who owns each canvas, to the owner and to a member alike', async () => {
  const { dir } = directory();
  const jip = await dir.signIn(jipIn), anna = await dir.signIn(annaIn);
  const canvas = await dir.createCanvas(jip, 'shared');
  const code = (await dir.invite(canvas.id, jip.id, annaIn.email))!;
  await dir.acceptInvite(code, anna, annaIn);
  assert.equal((await dir.cardsOf(jip.id))[0]!.owner?.id, jip.id);
  const theirs = (await dir.cardsOf(anna.id))[0]!;
  assert.equal(theirs.role, 'member');
  assert.equal(theirs.owner?.id, jip.id, 'a member sees who it belongs to');
  assert.equal(theirs.owner?.name, 'Jip');
});

test('link previews reveal only names and never consume invitations; expired and rotated invitations lose their name', async () => {
  const { dir, clock } = directory();
  const owner = await dir.signIn(jipIn), guest = await dir.signIn(annaIn);
  const canvas = await dir.createCanvas(owner, 'Preview project');
  assert.equal(await dir.previewName(canvas.id), 'Preview project');
  const code = (await dir.invite(canvas.id, owner.id, annaIn.email))!;
  assert.equal(await dir.invitePreviewName(code), 'Preview project');
  assert.equal(await dir.invitePreviewName(code), 'Preview project');
  assert.deepEqual(await dir.acceptInvite(code, guest, annaIn), { canvas: canvas.id });
  assert.equal(await dir.invitePreviewName(code), undefined);
  const join = (await dir.joinCode(canvas.id, owner.id))!;
  assert.equal(await dir.invitePreviewName(join), 'Preview project');
  await dir.rotateJoinCode(canvas.id, owner.id);
  assert.equal(await dir.invitePreviewName(join), undefined);
  const expires = (await dir.invite(canvas.id, owner.id, 'next@example.com'))!;
  clock.now += 8 * 86_400_000;
  assert.equal(await dir.invitePreviewName(expires), undefined);
});

test('a Worker that goes out before migration 0008 keeps signing in and linking Macs: the email is simply unknown', async () => {
  const { dir } = directory(undefined, 7);
  const jip = await dir.signIn(jipIn);
  assert.deepEqual(await dir.signIn(jipIn), jip, 'signing in again');
  const canvas = await dir.createCanvas(jip, 'zwaailicht');
  const link = await dir.startLink("Jip's MacBook");
  assert.equal(await dir.approveLink(link.user, jip.id, canvas.id), true);
  const linked = await dir.collectLink(link.device);
  assert.ok(typeof linked === 'object' && linked.ownerEmail === undefined);
  assert.deepEqual(await dir.hostByToken(linked.token), { host: linked.host, canvas: canvas.id, owner: jip }, 'every Mac still connects');
  assert.equal(await dir.verifiedEmail(jip.id), undefined);
});

test('a Worker that goes out before migration 0009 keeps linking Macs with their repository claim: no canvas holds one yet', async () => {
  const { dir } = directory(undefined, 8);
  const jip = await dir.signIn(jipIn);
  const canvas = await dir.createCanvas(jip, 'zwaailicht');
  const repo = { roots: ['a'.repeat(64)] };
  const link = await dir.startLink("Jip's MacBook", repo);
  assert.deepEqual(await dir.linkFit(link.user, jip.id), { claim: 'old', fit: { [canvas.id]: 'open' } });
  assert.equal(await dir.approveLink(link.user, jip.id, canvas.id), true);
  assert.equal(await dir.canvasRepo(canvas.id), undefined);
  const linked = await dir.collectLink(link.device);
  assert.ok(typeof linked === 'object');
  assert.equal(await dir.hostRepo({ canvas: canvas.id, owner: jip }, repo, 'zwaailicht'), 'open');
});

test('before the checked-email column exists, the members list simply has no emails', async () => {
  const dir = directory(undefined, 7).dir;
  const me = await dir.signIn({ uid: 'u1', email: 'a@example.com', emailVerified: true, name: 'Anna' });
  const canvas = await dir.createCanvas(me, 'c');
  assert.deepEqual((await dir.membersFor(canvas.id, me.id)).map((m) => m.email), [undefined]);
});

test('a linked Mac’s Avec version: kept as it says it, only when readable, and only on a Mac still linked', async () => {
  const { dir } = directory(undefined, 10);
  const jip = await dir.signIn(jipIn);
  const canvas = await dir.createCanvas(jip, 'zwaailicht');
  const link = await dir.startLink("Jip's MacBook");
  await dir.approveLink(link.user, jip.id, canvas.id);
  const linked = await dir.collectLink(link.device);
  assert.ok(typeof linked === 'object');
  assert.deepEqual(await dir.hostsOf(jip.id), [{ id: linked.host, name: "Jip's MacBook", canvas: canvas.id }], 'unknown until it says');
  await dir.setHostVersion(linked.host, '0.5.3');
  assert.equal((await dir.hostsOf(jip.id))[0]?.version, '0.5.3');
  await dir.setHostVersion(linked.host, '<b>9.9.9</b>');
  await dir.setHostVersion(linked.host, '1.2.3'.repeat(20));
  assert.equal((await dir.hostsOf(jip.id))[0]?.version, '0.5.3', 'what cannot be read is not kept');
  await dir.revokeHost(linked.host, jip.id);
  await dir.setHostVersion(linked.host, '0.5.4');
  assert.deepEqual(await dir.hostsOf(jip.id), [], 'an unlinked Mac is not listed, nor changed');
});

test('a Worker that goes out before migration 0010 lists Macs without versions and keeps none', async () => {
  const { dir } = directory(undefined, 9);
  const jip = await dir.signIn(jipIn);
  const canvas = await dir.createCanvas(jip, 'zwaailicht');
  const link = await dir.startLink('Mac');
  await dir.approveLink(link.user, jip.id, canvas.id);
  const linked = await dir.collectLink(link.device);
  assert.ok(typeof linked === 'object');
  await dir.setHostVersion(linked.host, '0.5.3');
  assert.deepEqual(await dir.hostsOf(jip.id), [{ id: linked.host, name: 'Mac', canvas: canvas.id }]);
});
