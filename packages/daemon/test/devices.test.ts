// Answers from the shared canvas count on this Mac only when signed by a browser its owner trusted here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { deviceIdFor, signedText, type Actor, type DeviceKey, type Lane, type LogEntry, type Op, type SignedOp } from '@avec/protocol';
import { Approvals } from '../src/approvals.ts';
import { Devices, deviceIdOf } from '../src/devices.ts';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `avec-dev-${name}-`));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();
const jip: Actor = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Actor = { kind: 'person', id: 'p_anna', name: 'Anna' };
const CANVAS = 'c_test';

function browser(person = 'p_jip'): { key: DeviceKey; id: string; privateKey: KeyObject } {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const key: DeviceKey = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y! };
  return { key, id: deviceIdOf(key, person), privateKey: pair.privateKey };
}

function setup(now = () => Date.now()) {
  const repo = temp('repo');
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  sh(repo, 'git', 'config', 'user.email', 'test@localhost');
  sh(repo, 'git', 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  sh(repo, 'git', 'add', '-A');
  sh(repo, 'git', 'commit', '-q', '-m', 'First');
  const store = new Store(temp('home'));
  const lanes = new Lanes(store);
  lanes.here = { host: 'host_mac', owners: new Set(['p_local', 'p_jip']) };
  const lane = lanes.register(sh(repo, 'git', 'rev-parse', '--show-toplevel'), 'p_local');
  const devices = new Devices(store, lanes, () => CANVAS, now);
  store.roomGate = devices.gate;
  const approvals = new Approvals(store, lanes);
  let room = 0;
  const fromRoom = (actor: Actor, op: Op): LogEntry | undefined => store.copyDown({ seq: ++room, at: Date.now(), actor, op });
  return { store, lanes, lane, devices, approvals, fromRoom };
}

const signOp = (op: SignedOp, b: { id: string; privateKey: KeyObject }, at = Date.now(), canvas = CANVAS) =>
  ({ device: b.id, at, sig: sign('sha256', Buffer.from(signedText(op, canvas, at)), { key: b.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') });

function offerAndTrust(t: ReturnType<typeof setup>, who: Actor = jip) {
  const b = browser(who.kind === 'person' ? who.id : '');
  t.fromRoom(who, { type: 'device.offered', personId: who.kind === 'person' ? who.id : '', deviceId: b.id, publicKey: b.key, name: 'Safari on Mac' });
  t.devices.trust(b.id);
  return b;
}

test('an unsigned or forged approval from the room is left out; a signed one from a trusted browser is taken', async () => {
  const t = setup();
  const b = offerAndTrust(t);
  const id = t.approvals.ask(t.lane.id, 's1', 'Bash', { command: 'make' });
  const op = { type: 'approval.answered', requestId: id, answer: 'allow' } as const;
  assert.equal(t.fromRoom(jip, op), undefined, 'unsigned');
  const forged = signOp(op, b);
  assert.equal(t.fromRoom(jip, { ...op, signed: { ...forged, sig: signOp({ ...op, answer: 'deny' }, b).sig } }), undefined, 'a signature on something else');
  assert.equal(t.fromRoom(jip, { ...op, signed: signOp(op, b, Date.now(), 'c_other') }), undefined, 'signed for another canvas');
  assert.equal(await t.approvals.answer(id, 20), undefined, 'still waiting');
  assert.equal(t.store.state.approvals[id]?.answer, undefined, 'and the canvas still asks');
  const good = signOp(op, b);
  assert.ok(t.fromRoom(jip, { ...op, signed: good }));
  assert.equal(await t.approvals.answer(id, 20), 'allow');
  assert.equal(t.store.state.approvals[id]?.answer, 'allow');
  // The same signature again is not taken twice.
  const id2 = t.approvals.ask(t.lane.id, 's1', 'Bash', { command: 'make' });
  assert.equal(t.fromRoom(jip, { type: 'approval.answered', requestId: id2, answer: 'allow', signed: good }), undefined);
});

test('a stale signature is left out', async () => {
  const t = setup();
  const b = offerAndTrust(t);
  const id = t.approvals.ask(t.lane.id, 's1', 'Bash', { command: 'make' });
  const op = { type: 'approval.answered', requestId: id, answer: 'allow' } as const;
  assert.equal(t.fromRoom(jip, { ...op, signed: signOp(op, b, Date.now() - 11 * 60_000) }), undefined);
  assert.equal(await t.approvals.answer(id, 20), undefined);
});

test('a key the Mac does not trust, or the owner’s key used for someone else, is left out', async () => {
  const t = setup();
  const offered = browser();
  t.fromRoom(jip, { type: 'device.offered', personId: 'p_jip', deviceId: offered.id, publicKey: offered.key, name: 'Chrome on Mac' });
  const id = t.approvals.ask(t.lane.id, 's1', 'Bash', { command: 'make' });
  const op = { type: 'approval.answered', requestId: id, answer: 'allow' } as const;
  assert.equal(t.fromRoom(jip, { ...op, signed: signOp(op, offered) }), undefined, 'offered, not trusted');
  // Anna's trusted browser cannot answer for the owner.
  const hers = offerAndTrust(t, anna);
  assert.equal(t.fromRoom(anna, { ...op, signed: signOp(op, hers) }), undefined);
  assert.equal(await t.approvals.answer(id, 20), undefined);
  // Trusted, then removed: no longer counts.
  t.devices.trust(offered.id);
  t.devices.remove(offered.id);
  assert.equal(t.fromRoom(jip, { ...op, signed: signOp(op, offered) }), undefined);
  assert.deepEqual(t.store.state.devices?.[offered.id]?.trustedBy, []);
});

test('a key is trusted only with the id it was made from; the list shows its code', () => {
  const t = setup();
  const b = browser();
  const other = browser();
  t.fromRoom(jip, { type: 'device.offered', personId: 'p_jip', deviceId: b.id, publicKey: other.key, name: 'Safari on Mac' });
  assert.throws(() => t.devices.trust(b.id), /does not match|No browser with that id/, 'another key under its id is not even offered here');
  const ok = offerAndTrust(t);
  const view = t.devices.list().find((d) => d.id === ok.id)!;
  assert.equal(view.trusted, true);
  assert.equal(view.owner, true);
  assert.match(view.code, /^[0-9A-F]{4}-[0-9A-F]{4}$/);
});

test('grants from the room count only signed, and never older than one taken', () => {
  const t = setup();
  const b = offerAndTrust(t);
  const grant = { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 3 } as const;
  assert.equal(t.fromRoom(jip, grant), undefined);
  const first = signOp(grant, b, Date.now() - 1000);
  const lower = { ...grant, level: 1 } as const;
  assert.ok(t.fromRoom(jip, { ...lower, signed: signOp(lower, b) }));
  assert.equal(t.store.state.grants.host_mac?.p_anna?.level, 1);
  assert.equal(t.fromRoom(jip, { ...grant, signed: first }), undefined, 'an older signed grant played back later');
  assert.equal(t.store.state.grants.host_mac?.p_anna?.level, 1);
});

test('the room cannot resolve or release this Mac’s threads for someone who may not', () => {
  const t = setup();
  const thread = { id: 'th_000001', anchor: { laneId: t.lane.id }, status: 'open' as const, createdAt: 1 };
  t.fromRoom(jip, { type: 'thread.opened', thread, comment: { id: 'c_000001', threadId: thread.id, author: jip, text: '@claude hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 1 } });
  assert.equal(t.fromRoom(anna, { type: 'thread.resolved', threadId: thread.id }), undefined);
  assert.equal(t.fromRoom(anna, { type: 'thread.released', threadId: thread.id, released: true }), undefined);
  assert.equal(t.store.state.threads[thread.id]?.status, 'open');
  t.store.setMeta('canvasOwner', 'p_anna');
  assert.ok(t.fromRoom(anna, { type: 'thread.resolved', threadId: thread.id }), 'the canvas’s owner may');
  assert.ok(t.fromRoom(jip, { type: 'thread.reopened', threadId: thread.id }), 'and so may its author and the Mac’s owner');
  assert.equal(t.fromRoom(anna, { type: 'device.trusted', deviceId: 'dv_000000000000000000000000', trusted: true }), undefined, 'only this Mac says what it trusts');
});

test('a change’s card is answered from the room by this Mac’s owner alone, and the room never says a yes waits for a turn here', () => {
  const t = setup();
  const cy: Actor = { kind: 'person', id: 'p_cy', name: 'Cy' };
  t.store.append(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_cy', level: 3 });
  t.store.append({ kind: 'system' }, { type: 'run.waiting', laneId: t.lane.id, versionId: 'v_000001', by: { id: 'p_anna', name: 'Anna' } });
  const fromCy = offerAndTrust(t, cy);
  const yes = { type: 'run.allowed', laneId: t.lane.id, versionId: 'v_000001', card: t.store.state.runs![t.lane.id]!.at } as const;
  assert.equal(t.fromRoom(cy, { ...yes, signed: signOp(yes, fromCy) }), undefined, 'Cy may start processes here, signed by a trusted browser, and still does not answer');
  assert.equal(t.fromRoom({ kind: 'system' }, { type: 'run.queued', laneId: t.lane.id, versionId: 'v_000001', turnId: 'turn_1' }), undefined, 'only this Mac says a yes waits for its own turn');
  const fromJip = offerAndTrust(t);
  const bare = { type: 'run.allowed', laneId: t.lane.id, versionId: 'v_000001' } as const;
  assert.equal(t.fromRoom(jip, { ...bare, signed: signOp(bare, fromJip) }), undefined, 'a signed answer that does not say which card it is for, from an older page');
  assert.ok(t.fromRoom(jip, { ...yes, signed: signOp(yes, fromJip) }), 'the owner does');
  const first = { ...yes, firstBuild: true as const };
  assert.notEqual(signedText(first, CANVAS, 1), signedText(yes, CANVAS, 1), 'a yes to the first build alone is signed as such');
});

test('a signed yes the room plays back after a restart answers nothing, and one signed before its card cannot answer it', () => {
  const t = setup();
  const fromJip = offerAndTrust(t);
  t.store.append({ kind: 'system' }, { type: 'run.waiting', laneId: t.lane.id, versionId: 'v_000001', by: { id: 'p_anna', name: 'Anna' } });
  const yes = { type: 'run.allowed', laneId: t.lane.id, versionId: 'v_000001', card: t.store.state.runs![t.lane.id]!.at } as const;
  const signed = signOp(yes, fromJip);
  assert.ok(t.fromRoom(jip, { ...yes, signed }));
  // Avec restarts; a fresh card asks for the same version, and the room sends the same yes again.
  const again = new Devices(t.store, t.lanes, () => CANVAS);
  t.store.roomGate = again.gate;
  t.store.append({ kind: 'system' }, { type: 'run.waiting', laneId: t.lane.id, versionId: 'v_000001', by: { id: 'p_anna', name: 'Anna' } });
  assert.equal(t.fromRoom(jip, { ...yes, signed }), undefined, 'the same signature, kept as used');
  const now = { ...yes, card: t.store.state.runs![t.lane.id]!.at };
  assert.equal(t.fromRoom(jip, { ...now, signed: signOp(now, fromJip, Date.now() - 3 * 60_000) }), undefined, 'signed before this card was asked');
  assert.ok(t.fromRoom(jip, { ...now, signed: signOp(now, fromJip) }), 'a yes given on this card');
});

test('a signed yes held back past the owner’s no is not taken as Build it after all', () => {
  const t = setup();
  const fromJip = offerAndTrust(t);
  t.store.append({ kind: 'system' }, { type: 'run.waiting', laneId: t.lane.id, versionId: 'v_000001', by: { id: 'p_anna', name: 'Anna' } });
  const card = t.store.state.runs![t.lane.id]!.at;
  const yes = { type: 'run.allowed', laneId: t.lane.id, versionId: 'v_000001', card } as const;
  const kept = signOp(yes, fromJip);
  const no = { type: 'run.declined', laneId: t.lane.id, versionId: 'v_000001', card } as const;
  assert.ok(t.fromRoom(jip, { ...no, signed: signOp(no, fromJip) }), 'the owner says no');
  const declinedAt = t.store.state.runs![t.lane.id]!.declinedAt;
  assert.equal(t.fromRoom(jip, { ...yes, signed: kept }), undefined, 'the yes signed while the card was open arrives after the no');
  assert.equal(t.store.state.runs![t.lane.id]!.allowedAt, undefined);
  const after = { ...yes, after: declinedAt };
  assert.ok(t.fromRoom(jip, { ...after, signed: signOp(after, fromJip) }), 'Build it after all, given on the card said no to');
});

test('one canvas’s room cannot speak for another canvas’s projects, for a project not shared to it, or for this Mac’s name there', () => {
  const t = setup();
  const me = { owner: { id: 'p_jip', name: 'Jip' } };
  t.store.setMeta('macOwner', 'p_jip');
  t.lanes.knowRoom('cv_a', { host: 'host_mac', ...me }, 'p_local');
  t.lanes.knowRoom('cv_b', { host: 'host_mac2', ...me }, 'p_local');
  assert.deepEqual([...t.lanes.here.hosts!].sort(), ['host_mac', 'host_mac2']);
  // This Mac's project is shared to A only.
  t.devices.sharedOn = (canvas) => (canvas === 'cv_a' ? [t.lane.id] : []);
  const seq = { cv_a: 0, cv_b: 0 } as Record<string, number>;
  const from = (canvas: string, actor: Actor, op: Op) => t.store.copyDown({ seq: ++seq[canvas]!, at: Date.now(), actor, op }, canvas);
  const thread = (id: string, laneId: string) => ({ type: 'thread.opened', thread: { id, anchor: { laneId }, status: 'open' as const, createdAt: 1 }, comment: { id: `c_${id}`, threadId: id, author: anna, text: 'hi', mentions: [], createdAt: 1 } }) as Op;
  assert.ok(from('cv_a', anna, thread('th_000001', t.lane.id)), 'A may comment on the project shared to it');
  assert.equal(from('cv_b', anna, thread('th_000002', t.lane.id)), undefined, 'B may not: it is not shared there');
  assert.equal(from('cv_b', anna, { type: 'comment.added', comment: { id: 'c_000009', threadId: 'th_000001', author: anna, text: 'x', mentions: [], createdAt: 2 } }), undefined, 'nor answer in its threads');
  assert.equal(from('cv_a', anna, { type: 'lane.registered', lane: { ...t.lane, title: 'Mine now' } }), undefined, 'no room says what this Mac’s own project is');
  // Another Mac's project, sent by A: B may not speak for it.
  const theirs: Lane = { id: 'lane_theirs', title: 'Garden', platform: 'web', repoRoot: '/g', branch: 'main', owner: 'p_anna', host: 'host_anna', createdAt: 1 };
  assert.ok(from('cv_a', anna, { type: 'lane.registered', lane: theirs }));
  assert.equal(t.store.canvasOfLane('lane_theirs'), 'cv_a');
  assert.equal(from('cv_b', anna, { type: 'lane.registered', lane: { ...theirs, title: 'Taken' } }), undefined, 'B may not register it again');
  assert.equal(from('cv_b', anna, thread('th_000003', 'lane_theirs')), undefined, 'nor comment on it');
  assert.ok(from('cv_a', anna, thread('th_000004', 'lane_theirs')), 'A still may');
  // A grant for this Mac under B's name, sent by A, even signed by the owner's trusted browser: refused.
  const b = browser();
  from('cv_a', jip, { type: 'device.offered', personId: 'p_jip', deviceId: b.id, publicKey: b.key, name: 'Safari' });
  t.devices.trust(b.id);
  const grant = { type: 'grant.changed', host: 'host_mac2', person: 'p_anna', level: 2 } as const;
  assert.equal(from('cv_a', jip, { ...grant, signed: signOp(grant, b, Date.now(), 'cv_a') }), undefined, 'a grant under another room’s name');
  const own = { ...grant, host: 'host_mac' } as const;
  assert.ok(from('cv_a', jip, { ...own, signed: signOp(own, b, Date.now(), 'cv_a') }), 'its own name there, signed: taken');
  // A signature made for B is not one for A.
  const replay = { ...own, level: 3 } as const;
  assert.equal(from('cv_a', jip, { ...replay, signed: signOp(replay, b, Date.now() + 1, 'cv_b') }), undefined, 'signed for another canvas');
});

test('a browser’s id comes out the same in the room as on the Mac, for the same person and key', () => {
  for (let i = 0; i < 20; i++) {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' }) as DeviceKey;
    const key = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as DeviceKey;
    for (const person of ['p_jip', `p_${i}_é中🙂`]) assert.equal(deviceIdFor(key, person), deviceIdOf(key, person));
  }
});

test('a browser trusted before its id was its person’s is labelled to trust again and signs nothing', async () => {
  const t = setup();
  const b = browser();
  const oldId = 'dv_000000000000000000000000';
  t.store.trustDevice({ id: oldId, personId: 'p_jip', name: 'Old', publicKey: b.key });
  assert.equal(t.devices.list().find((d) => d.id === oldId)?.trustAgain, true);
  const id = t.approvals.ask(t.lane.id, 's1', 'Bash', { command: 'make' });
  const op = { type: 'approval.answered', requestId: id, answer: 'allow' } as const;
  assert.equal(t.fromRoom(jip, { ...op, signed: signOp(op, { id: oldId, privateKey: b.privateKey }) }), undefined);
  assert.equal(await t.approvals.answer(id, 20), undefined);
  // Its new id, offered and trusted, works.
  const fresh = offerAndTrust(t, jip);
  assert.equal(t.devices.list().find((d) => d.id === fresh.id)?.trustAgain, undefined);
});

test('the same browser trusted again under its new id: its old entry goes; another browser of the same person stays', () => {
  const t = setup();
  const b = browser('p_anna');
  const other = browser('p_anna');
  const oldId = 'dv_000000000000000000000001';
  const otherOld = 'dv_000000000000000000000002';
  t.store.trustDevice({ id: oldId, personId: 'p_anna', name: 'Old', publicKey: b.key });
  t.store.trustDevice({ id: otherOld, personId: 'p_anna', name: 'Other', publicKey: other.key });
  t.fromRoom(anna, { type: 'device.offered', personId: 'p_anna', deviceId: b.id, publicKey: b.key, name: 'Safari' });
  t.devices.trust(b.id);
  const ids = t.devices.list().filter((d) => d.trusted).map((d) => d.id).sort();
  assert.deepEqual(ids, [b.id, otherOld].sort());
  assert.equal(t.devices.list().find((d) => d.id === otherOld)?.trustAgain, true);
});

test('a trusted browser is listed with its person’s name as the room gave it, kept after the room forgets the offer', () => {
  const t = setup();
  const b = offerAndTrust(t, anna);
  assert.equal(t.devices.list().find((d) => d.id === b.id)?.person, 'Anna');
  // Kept with the trust, for when the room no longer lists the offer (another canvas, a new room).
  assert.equal(t.store.meta('personName:p_anna'), 'Anna');
  t.store.trustDevice({ id: 'dv_000000000000000000000003', personId: 'p_nobody', name: 'Edge', publicKey: browser('p_nobody').key });
  assert.equal(t.devices.list().find((d) => d.id === 'dv_000000000000000000000003')?.person, undefined, 'never named: unknown');
});
