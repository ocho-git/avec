// Worktree lanes on a shared canvas, through a room that judges what comes as the real one does (room-stand-in.ts):
// two shares on one canvas keep their own places; a worktree's older link to its project's canvas is closed and the
// room hands its lane to the project's link, with its activity going on and the lower level kept; one shared to
// another canvas before joins only when added, from then on.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { levelOn, type Lane, type LogEntry } from '@avec/protocol';
import { newId } from '../src/ids.ts';
import { startDaemon } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { standInRoom, type Link } from './room-stand-in.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-wtroom-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function repo(name: string): string {
  const dir = join(temp('repo'), name);
  mkdirSync(dir);
  sh(dir, 'git', 'init', '-q', '-b', 'main'); sh(dir, 'git', 'config', 'user.email', 't@l'); sh(dir, 'git', 'config', 'user.name', 'T');
  writeFileSync(join(dir, 'index.html'), '<h1>Hi</h1>');
  sh(dir, 'git', 'add', '-A'); sh(dir, 'git', 'commit', '-q', '-m', 'First');
  return dir;
}
const worktree = (main: string, name: string) => { const dir = join(temp('wts'), name); sh(main, 'git', 'worktree', 'add', '-q', '-b', name, dir); return dir; };
const wait = async (what: string, check: () => boolean | Promise<boolean>, ms = 10_000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) assert.fail(`never: ${what}`); await new Promise((r) => setTimeout(r, 25)); } };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jip = { kind: 'person' as const, id: 'p_jip', name: 'Jip' };
type Daemon = Awaited<ReturnType<typeof startDaemon>>;
const lanesAt = async (d: Daemon, cwd: string) => (await (await fetch(`http://127.0.0.1:${d.port}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey }, body: JSON.stringify({ cwd }) })).json()) as Lane;
const link = (home: string, laneId: string, url: string, token: string, host: string, canvasId = 'c_kitchen', extra: object = {}) =>
  writeFileSync(join(home, `share-${laneId}.json`), JSON.stringify({ laneId, url, canvasId, host, token, ...extra }), { mode: 0o600 });
const owned = (d: Daemon) => { d.lanes.store.setMeta('macOwner', jip.id); d.lanes.store.setMeta('macOwnerName', jip.name); };
const pane = async (d: Daemon, laneId: string) => ((await (await fetch(`http://127.0.0.1:${d.port}/projects/${laneId}/share`, { headers: { 'x-avec-owner': d.ownerKey } })).json()) as { of?: Record<string, unknown> }).of ?? {};

test('one log numbered for two names in one room: each resumes from its own entries', () => {
  const store = new Store(temp('store'));
  assert.equal(store.outFor('c', 40, 'h_a'), 1);
  assert.equal(store.outFor('c', 50, 'h_b'), 2);
  assert.equal(store.outFor('c', 41, 'h_a'), 3);
  assert.equal(store.outFor('c', 41, 'h_b'), 4, 'the same entry through the other name gets a number of its own');
  assert.equal(store.localFor('c', 3, 'h_a'), 41, 'not past the other name’s 50');
  assert.equal(store.localFor('c', 2, 'h_b'), 50);
  assert.equal(store.localFor('c', 1, 'h_a'), 40);
  assert.equal(store.localFor('c', 4, 'h_b'), 50);
});

test('rows from before names were kept: resumed only from one provably its own, else from the start; the step runs again safely', () => {
  const dir = temp('store');
  let store = new Store(dir);
  store.outFor('c', 40, 'h_a'); store.outFor('c', 50, 'h_b'); store.outFor('c', 41, 'h_a');
  store.close?.();
  const db = new DatabaseSync(join(dir, 'canvas.sqlite'));
  db.exec("drop index outgoing_host_local; update outgoing set host = ''; create unique index outgoing_local on outgoing (canvas, local)");
  db.close();
  store = new Store(dir);
  assert.equal(store.localFor('c', 3, 'h_a'), 41, 'the room’s own number for it: that row is its own');
  assert.equal(store.localFor('c', 2, 'h_b'), 50);
  assert.equal(store.localFor('c', 1, 'h_a'), 40);
  store.close?.();
  // Opened again (and after an older Avec made its index again): the same, and nothing breaks.
  const again = new DatabaseSync(join(dir, 'canvas.sqlite'));
  again.exec('create unique index if not exists outgoing_local on outgoing (canvas, local)');
  again.close();
  store = new Store(dir);
  assert.equal(store.outFor('c', 41, 'h_b'), 4, 'a number of its own through the other name');
  assert.equal(store.localFor('c', 2, 'h_b'), 50);
});

test('a room that counted more for this Mac than any row here: resumed after every row, and the next number goes past its count', () => {
  const dir = temp('store');
  let store = new Store(dir);
  store.outFor('c', 40, 'h_a'); store.outFor('c', 41, 'h_a'); store.outFor('c', 42, 'h_a');
  store.close();
  const db = new DatabaseSync(join(dir, 'canvas.sqlite'));
  db.exec("update outgoing set host = ''");
  db.close();
  store = new Store(dir);
  assert.equal(store.localFor('c', 10, 'h_a'), 42, 'after every row, nothing offered twice');
  assert.equal(store.outFor('c', 43, 'h_a'), 11, 'past the room’s count, or the room would skip it');
  assert.equal(store.localFor('c', 2, 'h_a'), 41, 'an older row in range: as far as it got');
});

test('two shares on one canvas carry their own worktrees, keep their own places, and send nothing twice', async () => {
  const main = repo('AutoIQ'), home = temp('home');
  const clone = join(temp('clone'), 'AutoIQ');
  sh(temp('x'), 'git', 'clone', '-q', main, clone);
  sh(clone, 'git', 'config', 'user.email', 't@l'); sh(clone, 'git', 'config', 'user.name', 'T');
  const room = await standInRoom('c_kitchen', { t_a: { host: 'host_aaa', person: jip }, t_b: { host: 'host_bbb', person: jip } });
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let a: Lane, b: Lane, wa: Lane, wb: Lane;
  try {
    owned(d);
    a = await lanesAt(d, main); b = await lanesAt(d, clone);
    wa = await lanesAt(d, worktree(main, 'pay')); wb = await lanesAt(d, worktree(clone, 'menu'));
    link(home, a.id, room.url, 't_a', 'host_aaa'); link(home, b.id, room.url, 't_b', 'host_bbb');
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const lanes = () => room.room.state.lanes;
    await wait('both projects and their worktrees', () => [a, b, wa, wb].every((l) => lanes()[l.id]));
    assert.deepEqual([lanes()[wa.id]!.project, lanes()[wa.id]!.host], [a.id, 'host_aaa']);
    assert.deepEqual([lanes()[wb.id]!.project, lanes()[wb.id]!.host], [b.id, 'host_bbb']);
    // What this Mac says of a browser offered on another canvas never goes to this one, carried lanes or not.
    d.store.append({ kind: 'system' }, { type: 'device.trusted', deviceId: 'dv_elsewhere01', trusted: true });
    await pause(400);
    assert.equal(room.kept.some((e) => e.op.type === 'device.trusted'), false);
    assert.deepEqual(room.refused, []);
  } finally { await d.close(); }
  const count = room.kept.length;
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await pause(800);
    assert.equal(room.kept.length, count, 'reconnected, each resumes where it was: nothing sent again');
    const later = await lanesAt(d, worktree(main, 'later'));
    await wait('a new worktree after the reconnect', () => room.room.state.lanes[later.id]?.project === a.id);
    assert.deepEqual(room.refused, []);
  } finally { await d.close(); room.close(); }
});

test('a worktree’s own older link to its project’s canvas: closed, the room hands its lane over, it goes on, levels kept low', async () => {
  const main = repo('Coin'), home = temp('home');
  const room = await standInRoom('c_kitchen', { t_wt: { host: 'host_wwww', person: jip }, t_p: { host: 'host_pppp', person: jip } });
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane, lane: Lane;
  const wtDir = worktree(main, 'send');
  try {
    owned(d);
    project = await lanesAt(d, main);
    lane = await lanesAt(d, wtDir);
    link(home, lane.id, room.url, 't_wt', 'host_wwww');
  } finally { await d.close(); }
  // An older Avec's: the worktree alone, linked to the canvas under a name of its own.
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await wait('the worktree on the canvas under its own name', () => room.room.state.lanes[lane.id]?.host === 'host_wwww');
    // Under that name the owner had lowered Anna to 1; under the project's, she has 3.
    d.store.append(jip, { type: 'grant.changed', host: 'host_wwww', person: 'p_anna', level: 1 });
    d.store.append(jip, { type: 'grant.changed', host: 'host_pppp', person: 'p_anna', level: 3 });
    // Bob has no grant under the worktree's old name: that changes nothing, he keeps the project's 2.
    d.store.append(jip, { type: 'grant.changed', host: 'host_pppp', person: 'p_bob', level: 2 });
  } finally { await d.close(); }
  // As 0.5.4 wrote it: what went up through a link, with no name kept beside it, and its one-name index.
  const asBefore = () => { const db = new DatabaseSync(join(home, 'canvas.sqlite')); db.exec("drop index if exists outgoing_host_local; update outgoing set host = ''; create unique index outgoing_local on outgoing (canvas, local)"); db.close(); };
  asBefore();
  link(home, project.id, room.url, 't_p', 'host_pppp');
  room.state.unlinkFails = true;
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    assert.equal(existsSync(join(home, `share-${lane.id}.json`)), false, 'its own link forgotten, kept to close');
    assert.equal(d.store.state.grants.host_pppp?.p_anna?.level, 1, 'the lower of her two levels');
    assert.equal(d.store.state.grants.host_pppp?.p_bob?.level, 2, 'no grant under the old name changes nothing');
    await wait('the project on the canvas', () => !!room.room.state.lanes[project.id]);
    // Until the room has closed the old link, the lane is moving: not carried, and the pane says so.
    await pause(300);
    assert.equal(room.room.state.lanes[lane.id]!.host, 'host_wwww');
    const moving = await pane(d, lane.id);
    assert.equal(moving.moving, true); assert.equal(moving.carried, undefined);
    assert.ok(!room.dialled.slice(1).includes('t_wt'), 'the old link never dials again');
  } finally { await d.close(); }
  room.state.unlinkFails = false;
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await wait('handed over to the project’s name, as a lane of it', () => room.room.state.lanes[lane.id]?.host === 'host_pppp' && room.room.state.lanes[lane.id]?.project === project.id);
    assert.equal((await pane(d, lane.id)).carried, true);
    // Its activity goes on: a new branch in it reaches the canvas.
    sh(wtDir, 'git', 'checkout', '-q', '-b', 'send-v2');
    await lanesAt(d, wtDir);
    await wait('its new branch on the canvas', () => room.room.state.lanes[lane.id]?.branch === 'send-v2');
    assert.deepEqual(room.refused.filter((r) => r.host === 'host_pppp'), []);
    assert.equal(d.lanes.here.host, 'host_pppp');
    // Her level on the worktree's chat is exactly the project's: one name, one set of levels.
    const state = d.store.state, here = d.lanes.here;
    assert.equal(levelOn(state, state.lanes[lane.id], 'p_anna', here), levelOn(state, state.lanes[project.id], 'p_anna', here));
    assert.equal(levelOn(state, state.lanes[lane.id], 'p_anna', here), 1);
  } finally { await d.close(); room.close(); }
});

test('a lane shared to a canvas of its own before joins its project’s canvas only when added, and from then on', async () => {
  const main = repo('Shop'), home = temp('home');
  const room = await standInRoom('c_kitchen', { t_p: { host: 'host_pppp', person: jip } });
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane, lane: Lane, first: string, second: string;
  try {
    owned(d);
    project = await lanesAt(d, main);
    lane = await lanesAt(d, worktree(main, 'old'));
    // Two versions, the first from while it was shared to its own canvas.
    const v1 = d.store.since(0).find((e) => e.op.type === 'version.created' && e.op.version.laneId === lane.id)!;
    first = (v1.op as { version: { id: string } }).version.id;
    second = newId('v');
    d.store.append({ kind: 'system' }, { ...(v1.op as object), version: { ...(v1.op as { version: object }).version, id: second, n: 2 } } as LogEntry['op']);
    // Stills: one of the first version, then two of the second, compared with the first's and with each other.
    const still = (id: string, versionId: string, from?: string) => ({ id, laneId: lane.id, versionId, subject: { screenId: 'home' }, source: 'web', title: 'Home', image: { hash: createHash('sha256').update(id).digest('hex').slice(0, 32), width: 10, height: 10, scale: 1 }, regions: [], capturedAt: 1, ...(from ? { change: { fromFrameId: from, boxes: [], ratio: 0.1 } } : {}) });
    d.store.append({ kind: 'system' }, { type: 'frames.captured', common: {}, frames: [still('f_old0001', first)] } as never);
    d.store.append({ kind: 'system' }, { type: 'frames.captured', common: {}, frames: [still('f_new0001', second, 'f_old0001'), still('f_new0002', second, 'f_new0001')] } as never);
    link(home, project.id, room.url, 't_p', 'host_pppp');
    link(home, lane.id, room.url, 't_old', 'host_oldd', 'c_other', { paused: true });
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await wait('the project', () => !!room.room.state.lanes[project.id]);
    await pause(400);
    assert.equal(room.room.state.lanes[lane.id], undefined, 'not carried until its owner adds it');
    assert.equal((await pane(d, lane.id)).elsewhere, true);
    const added = await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/share/start`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey }, body: '{}' });
    assert.equal(added.status, 200);
    assert.equal(existsSync(join(home, `share-${lane.id}.json`)), false, 'its own link closed');
    await wait('on the canvas now', () => room.room.state.lanes[lane.id]?.project === project.id);
    await pause(300);
    const versions = room.kept.filter((e) => e.op.type === 'version.created' && e.op.version.laneId === lane.id).map((e) => (e.op as { version: { id: string } }).version.id);
    assert.deepEqual(versions, [second], 'what it is now, nothing from before');
    assert.ok(!versions.includes(first));
    // Its stills of now, with no before/after against a still the canvas never got; within them it stays.
    const stills = room.room.state.frames;
    assert.equal(stills.f_old0001, undefined);
    assert.equal(stills.f_new0001?.change, undefined, 'compared with a still never sent: shown plainly');
    assert.equal(stills.f_new0002?.change?.fromFrameId, 'f_new0001');
  } finally { await d.close(); room.close(); }
});

test('a bare layout’s shared project gone: its eldest lane is the project, the same link goes on with it, the old one retires', async () => {
  const bare = join(temp('bare'), 'Shop.git'), home = temp('home');
  sh(temp('x'), 'git', 'clone', '-q', '--bare', repo('Shop'), bare);
  const wts = temp('shop');
  const add = (name: string) => { const dir = join(wts, name); sh(bare, 'git', 'worktree', 'add', '-q', '-b', name, dir); return dir; };
  const room = await standInRoom('c_kitchen', { t_p: { host: 'host_pppp', person: jip } });
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let one: Lane, two: Lane, three: Lane;
  try {
    owned(d);
    one = await lanesAt(d, add('one'));
    two = await lanesAt(d, add('two'));
    three = await lanesAt(d, add('three'));
    assert.deepEqual([one.project, two.project, three.project], [undefined, one.id, one.id]);
    link(home, one.id, room.url, 't_p', 'host_pppp');
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try { await wait('all three on the canvas', () => [one, two, three].every((l) => room.room.state.lanes[l.id])); } finally { await d.close(); }
  sh(bare, 'git', 'worktree', 'remove', '--force', one.repoRoot);
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const lanes = () => room.room.state.lanes;
    await wait('the old project retired, the eldest lane the project, the rest under it', () => !!lanes()[one.id]?.retiredAt && lanes()[two.id]?.project === undefined && lanes()[three.id]?.project === two.id);
    assert.equal(existsSync(join(home, `share-${one.id}.json`)), false);
    assert.equal(existsSync(join(home, `share-${two.id}.json`)), true, 'the same link, now the new project’s');
    assert.deepEqual(room.refused, []);
  } finally { await d.close(); room.close(); }
});

test('a worktree on another history (an orphan branch) is held, that lane alone, and joins once back on the project’s', async () => {
  const main = repo('Docs'), home = temp('home');
  const room = await standInRoom('c_kitchen', { t_p: { host: 'host_pppp', person: jip } });
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane, pages: Lane, feature: Lane;
  const pagesDir = worktree(main, 'pages-base');
  sh(pagesDir, 'git', 'checkout', '-q', '--orphan', 'gh-pages');
  sh(pagesDir, 'git', 'commit', '-q', '-m', 'Pages');
  try {
    owned(d);
    project = await lanesAt(d, main);
    pages = await lanesAt(d, pagesDir);
    feature = await lanesAt(d, worktree(main, 'feature'));
    assert.equal(pages.project, project.id);
    link(home, project.id, room.url, 't_p', 'host_pppp');
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await wait('the project and its worktree on the same history', () => room.room.state.lanes[feature.id]?.project === project.id);
    await pause(300);
    assert.equal(room.room.state.lanes[pages.id], undefined, 'held: nothing of it goes up');
    sh(pagesDir, 'git', 'checkout', '-q', '-b', 'back', 'main');
    await lanesAt(d, pagesDir);
    await wait('back on the project’s history, it joins', () => room.room.state.lanes[pages.id]?.project === project.id);
  } finally { await d.close(); room.close(); }
});

test('promoted to project, a lane with a link of its own to the same canvas: that link is closed, not written over, and the room hands it over', async () => {
  const bare = join(temp('bare'), 'Cafe.git'), home = temp('home');
  sh(temp('x'), 'git', 'clone', '-q', '--bare', repo('Cafe'), bare);
  const wts = temp('cafe');
  const add = (name: string) => { const dir = join(wts, name); sh(bare, 'git', 'worktree', 'add', '-q', '-b', name, dir); return dir; };
  const links: Record<string, Link> = { t_p: { host: 'host_pppp', person: jip }, t_two: { host: 'host_twoo', person: jip } };
  const room = await standInRoom('c_kitchen', links);
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let one: Lane, two: Lane;
  try {
    owned(d);
    one = await lanesAt(d, add('one'));
    two = await lanesAt(d, add('two'));
    // An older Avec's: the second lane linked to the canvas under a name of its own.
    link(home, two.id, room.url, 't_two', 'host_twoo');
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try { await wait('the lane under its own name', () => room.room.state.lanes[two.id]?.host === 'host_twoo'); } finally { await d.close(); }
  // Then the project is shared, and goes away while this Mac is off.
  link(home, one.id, room.url, 't_p', 'host_pppp');
  sh(bare, 'git', 'worktree', 'remove', '--force', one.repoRoot);
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const lanes = () => room.room.state.lanes;
    await wait('the old link closed, the promoted lane handed to the project’s link', () => !!links.t_two!.revoked && lanes()[two.id]?.host === 'host_pppp' && lanes()[two.id]?.project === undefined, 15_000);
    const kept = JSON.parse(readFileSync(join(home, `share-${two.id}.json`), 'utf8')) as { token: string };
    assert.equal(kept.token, 't_p', 'the project’s link goes on with it');
    assert.equal(existsSync(join(home, `share-${one.id}.json`)), false);
    assert.deepEqual(room.refused.filter((r) => r.host === 'host_pppp'), []);
  } finally { await d.close(); room.close(); }
});

// A worktree an older Avec linked to its project's canvas under a name of its own, then the project linked too.
async function movingWorktree(name: string, extra: (d: Daemon, wtDir: string) => Promise<void> | void = () => undefined) {
  const main = repo(name), home = temp('home');
  const links: Record<string, Link> = { t_wt: { host: 'host_wwww', person: jip }, t_p: { host: 'host_pppp', person: jip } };
  const room = await standInRoom('c_kitchen', links);
  const wtDir = worktree(main, 'send');
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane, lane: Lane;
  try {
    owned(d);
    project = await lanesAt(d, main);
    lane = await lanesAt(d, wtDir);
    link(home, lane.id, room.url, 't_wt', 'host_wwww');
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try { await wait('the worktree under its own name', () => room.room.state.lanes[lane.id]?.host === 'host_wwww'); await extra(d, wtDir); } finally { await d.close(); }
  link(home, project.id, room.url, 't_p', 'host_pppp');
  return { home, room, links, project: project!, lane: lane!, wtDir, main };
}
const fast = { retryMs: 100, maxMs: 400 };
const version = (d: Daemon, laneId: string) => {
  const v1 = d.store.since(0).find((e) => e.op.type === 'version.created' && e.op.version.laneId === laneId)!;
  const id = newId('v');
  d.store.append({ kind: 'system' }, { ...(v1.op as object), version: { ...(v1.op as { version: object }).version, id, n: 9 } } as LogEntry['op']);
  return id;
};

test('a move the room turns down is held, tried again, and once taken catches up with what happened meanwhile: nothing lost, nothing refused after', async () => {
  const { home, room, links, project, lane } = await movingWorktree('Turned');
  // The room has not closed the old name when the project's link first hands the lane over: it turns that down.
  room.state.revokeOnUnlink = false;
  const d = await startDaemon({ port: 0, home, tidyStills: false, handover: fast });
  try {
    await wait('turned down at least twice', () => room.refused.filter((r) => r.host === 'host_pppp' && /another Mac/.test(r.reason)).length >= 2);
    const moving = await pane(d, lane.id);
    assert.equal(moving.moving, true); assert.equal(moving.carried, undefined);
    // Work goes on in it meanwhile: a version and its still, held here.
    const meanwhile = version(d, lane.id);
    const hash = createHash('sha256').update('meanwhile').digest('hex').slice(0, 32);
    d.store.append({ kind: 'system' }, { type: 'frames.captured', common: {}, frames: [{ id: 'f_meanwhile1', laneId: lane.id, versionId: meanwhile, subject: { screenId: 'home' }, source: 'web', title: 'Home', image: { hash, width: 10, height: 10, scale: 1 }, regions: [], capturedAt: 1 }] } as never);
    await pause(300);
    assert.equal(room.room.state.versions[meanwhile], undefined, 'held while moving');
    const before = room.refused.length;
    links.t_wt!.revoked = true;
    await wait('taken over, then caught up with its current version and still', () => room.room.state.lanes[lane.id]?.host === 'host_pppp' && !!room.room.state.versions[meanwhile] && !!room.room.state.frames.f_meanwhile1);
    assert.equal(room.room.state.lanes[lane.id]!.project, project.id);
    await pause(300);
    assert.deepEqual(room.refused.slice(before), [], 'nothing turned down once taken');
    assert.equal((await pane(d, lane.id)).carried, true);
    const records = d.store.since(0).filter((e) => e.op.type === 'lane.registered' && e.op.lane.id === lane.id && e.seq > 0);
    assert.ok(records.length <= 4, 'one handover record, sent again: not one per try');
  } finally { await d.close(); room.close(); }
});

test('a move the room keeps turning down is parked with its reason, shown on the pane and the Mac’s page, and tried again from there', async () => {
  const { home, room, links, lane } = await movingWorktree('Parked');
  room.state.revokeOnUnlink = false;
  const d = await startDaemon({ port: 0, home, tidyStills: false, handover: { ...fast, parkMs: 300 } });
  try {
    await wait('parked', async () => !!(await pane(d, lane.id)).parked);
    assert.match(String((await pane(d, lane.id)).parked), /another Mac/);
    const listed = (await (await fetch(`http://127.0.0.1:${d.port}/duplicate-shares`, { headers: { 'x-avec-owner': d.ownerKey } })).json()) as { shares: { laneId: string; kind?: string; reason?: string }[] };
    assert.deepEqual(listed.shares.map((s) => [s.laneId, s.kind]), [[lane.id, 'parked']]);
    const count = room.refused.length;
    await pause(500);
    assert.equal(room.refused.length, count, 'parked: not tried again by itself');
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/duplicate-shares/${lane.id}/keep`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey }, body: '{}' })).status, 409, 'a parked move is only tried again');
    links.t_wt!.revoked = true;
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/duplicate-shares/${lane.id}/retry`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey }, body: '{}' })).status, 200);
    await wait('taken over after trying again', () => room.room.state.lanes[lane.id]?.host === 'host_pppp');
  } finally { await d.close(); room.close(); }
});

test('a restart mid-move, before its record was made or while it waited for an answer, carries on with the same move', async () => {
  const { home, room, links, lane } = await movingWorktree('Restart');
  room.state.revokeOnUnlink = false;
  let d = await startDaemon({ port: 0, home, tidyStills: false, handover: fast });
  try { await wait('sent and turned down', () => room.refused.some((r) => r.host === 'host_pppp')); } finally { await d.close(); }
  // As a crash between settling the move and making its record would leave it: due, with no record.
  const db = new DatabaseSync(join(home, 'canvas.sqlite'));
  db.prepare('update meta set value = ? where key = ?').run(JSON.stringify({ s: 'due', since: Date.now() }), `handed-over:c_kitchen:${lane.id}`);
  db.close();
  links.t_wt!.revoked = true;
  d = await startDaemon({ port: 0, home, tidyStills: false, handover: fast });
  try {
    await wait('taken over after the restart', () => room.room.state.lanes[lane.id]?.host === 'host_pppp');
    assert.equal((await pane(d, lane.id)).carried, true);
  } finally { await d.close(); room.close(); }
});

test('a worktree gone while it moved leaves the canvas through the move; one off its project’s history waits for it', async () => {
  const { home, room, links, lane, wtDir, main } = await movingWorktree('Gone');
  room.state.revokeOnUnlink = false;
  let d = await startDaemon({ port: 0, home, tidyStills: false, handover: fast });
  try { await wait('turned down', () => room.refused.some((r) => r.host === 'host_pppp')); } finally { await d.close(); }
  sh(main, 'git', 'worktree', 'remove', '--force', wtDir);
  links.t_wt!.revoked = true;
  d = await startDaemon({ port: 0, home, tidyStills: false, handover: fast });
  try {
    await wait('retired on the canvas, under the project’s name', () => room.room.state.lanes[lane.id]?.host === 'host_pppp' && !!room.room.state.lanes[lane.id]?.retiredAt);
  } finally { await d.close(); room.close(); }
});

test('a moving worktree off its project’s history stays due, and moves once back on it', async () => {
  const { home, room, lane, wtDir } = await movingWorktree('Orphan', (_d, dir) => { sh(dir, 'git', 'checkout', '-q', '--orphan', 'pages'); sh(dir, 'git', 'commit', '-q', '-m', 'Pages'); });
  const d = await startDaemon({ port: 0, home, tidyStills: false, handover: fast });
  try {
    await wait('the project on the canvas', () => Object.values(room.room.state.lanes).some((l) => l.host === 'host_pppp'));
    await pause(500);
    assert.equal(room.room.state.lanes[lane.id]!.host, 'host_wwww', 'not handed over while off history');
    assert.equal(room.refused.filter((r) => r.host === 'host_pppp').length, 0);
    sh(wtDir, 'git', 'checkout', '-q', '-b', 'back', 'main');
    await lanesAt(d, wtDir);
    await wait('handed over once back on the project’s history', () => room.room.state.lanes[lane.id]?.host === 'host_pppp' && room.room.state.lanes[lane.id]?.branch === 'back');
  } finally { await d.close(); room.close(); }
});

const shot = (id: string, laneId: string, versionId: string, from?: string) => ({ id, laneId, versionId, subject: { screenId: 'home' }, source: 'web', title: 'Home', image: { hash: createHash('sha256').update(id).digest('hex').slice(0, 32), width: 10, height: 10, scale: 1 }, regions: [], capturedAt: 1, ...(from ? { change: { fromFrameId: from, boxes: [], ratio: 0.1 } } : {}) });

test('stills alone (a hot preview’s) and in groups keep their before/after with each other, across a restart; only one against a still never sent loses it', async () => {
  const main = repo('Stills'), home = temp('home');
  const room = await standInRoom('c_kitchen', { t_p: { host: 'host_pppp', person: jip } });
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane;
  try { owned(d); project = await lanesAt(d, main); link(home, project.id, room.url, 't_p', 'host_pppp'); } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  const v = (): string => Object.values(d.store.state.versions).find((x) => x.laneId === project.id)!.id;
  try {
    await wait('the project', () => !!room.room.state.lanes[project.id]);
    d.store.append({ kind: 'system' }, { type: 'frame.captured', frame: shot('f_alone001', project.id, v()) } as never);
    d.store.append({ kind: 'system' }, { type: 'frames.captured', common: {}, frames: [shot('f_group001', project.id, v(), 'f_alone001')] } as never);
    d.store.append({ kind: 'system' }, { type: 'frame.captured', frame: shot('f_alone002', project.id, v(), 'f_group001') } as never);
    await wait('all three', () => !!room.room.state.frames.f_alone002);
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    d.store.append({ kind: 'system' }, { type: 'frame.captured', frame: shot('f_alone003', project.id, v(), 'f_alone002') } as never);
    d.store.append({ kind: 'system' }, { type: 'frame.captured', frame: shot('f_alone004', project.id, v(), 'f_nowhere01') } as never);
    await wait('after the restart', () => !!room.room.state.frames.f_alone004);
    const frames = room.room.state.frames;
    assert.equal(frames.f_group001?.change?.fromFrameId, 'f_alone001', 'a group against a still that went alone');
    assert.equal(frames.f_alone002?.change?.fromFrameId, 'f_group001', 'a still alone against a group’s');
    assert.equal(frames.f_alone003?.change?.fromFrameId, 'f_alone002', 'and after a restart');
    assert.equal(frames.f_alone004?.change, undefined, 'against a still that never went up: shown plainly');
    assert.deepEqual(room.refused, []);
  } finally { await d.close(); room.close(); }
});

test('a handover record waiting for its answer when the line drops goes again only after what this Mac sends again: the room skips nothing', async () => {
  const { home, room, project, lane } = await movingWorktree('Drop');
  const d = await startDaemon({ port: 0, home, tidyStills: false, handover: fast });
  try {
    // The room takes the handover record but its answer never comes; then ten entries, and the line drops after two.
    room.state.silent = true;
    await wait('the record taken', () => room.room.state.lanes[lane.id]?.host === 'host_pppp');
    room.state.drop = { take: 2, lose: 8 };
    const ids = Array.from({ length: 10 }, () => version(d, project.id));
    await pause(200);
    room.state.silent = false;
    await wait('all ten after the reconnect', () => ids.every((id) => !!room.room.state.versions[id]), 15_000);
    assert.deepEqual(room.refused.filter((r) => r.host === 'host_pppp'), []);
    await wait('the move done', async () => (await pane(d, lane.id)).carried === true);
  } finally { await d.close(); room.close(); }
});

test('what a moved lane did while held (a thread with a reply, another version) goes up once the room takes it, in order, nothing refused', async () => {
  const { home, room, links, lane, project } = await movingWorktree('Held');
  room.state.revokeOnUnlink = false;
  const d = await startDaemon({ port: 0, home, tidyStills: false, handover: fast });
  try {
    await wait('turned down', () => room.refused.some((r) => r.host === 'host_pppp'));
    const at = Date.now();
    d.store.append(jip, { type: 'thread.opened', thread: { id: 'th_held001', anchor: { laneId: lane.id }, status: 'open', createdAt: at }, comment: { id: 'c_held0001', threadId: 'th_held001', author: jip, text: 'Is this the final colour?', mentions: [], createdAt: at } } as never);
    d.store.append(jip, { type: 'comment.added', comment: { id: 'c_held0002', threadId: 'th_held001', author: jip, text: 'Asking for Anna too.', mentions: [], createdAt: at + 1 } } as never);
    const later = version(d, lane.id);
    // One capture with stills of both the lane and its project.
    const projectVersion = Object.values(d.store.state.versions).find((x) => x.laneId === project.id)!.id;
    d.store.append({ kind: 'system' }, { type: 'frames.captured', common: {}, frames: [shot('f_both0001', lane.id, later), shot('f_both0002', project.id, projectVersion)] } as never);
    await pause(300);
    assert.equal(room.room.state.threads.th_held001, undefined, 'held');
    const before = room.refused.length;
    // Its record made only now, after all that (as after a crash before it was written): the pump is past them then.
    const key = `handed-over:c_kitchen:${lane.id}`;
    const { local: _local, ...due } = JSON.parse(d.store.meta(key)!) as { local?: number };
    d.store.setMeta(key, JSON.stringify({ ...due, s: 'due', next: 0 }));
    // The room takes the handover, then loses the whole replay and the line dies: it goes again after the reconnect.
    room.state.drop = { take: 1, lose: 1_000, after: (e) => e.op.type === 'lane.registered' && e.op.lane.id === lane.id };
    links.t_wt!.revoked = true;
    await wait('the handover taken', () => room.room.state.lanes[lane.id]?.host === 'host_pppp', 30_000);
    await pause(500);
    room.dropNow();
    await wait('the thread, its reply, the version and both stills on the canvas', () => !!room.room.state.threads.th_held001 && !!room.room.state.comments.c_held0002 && !!room.room.state.versions[later] && !!room.room.state.frames.f_both0001 && !!room.room.state.frames.f_both0002, 30_000);
    const order = room.kept.map((e) => (e.op.type === 'thread.opened' ? 'thread' : e.op.type === 'comment.added' ? 'reply' : e.op.type === 'version.created' && e.op.version.id === later ? 'version' : e.op.type === 'frames.captured' && e.op.frames.some((f) => f.id === 'f_both0001') ? 'stills' : '')).filter(Boolean);
    assert.deepEqual(order, ['thread', 'reply', 'version', 'stills']);
    await pause(300);
    assert.deepEqual(room.refused.slice(before), []);
  } finally { await d.close(); room.close(); }
});

test('stills the room took before the line dropped still count: a later still keeps its before/after with one', async () => {
  const main = repo('Reload'), home = temp('home');
  const room = await standInRoom('c_kitchen', { t_p: { host: 'host_pppp', person: jip } });
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let project: Lane;
  try { owned(d); project = await lanesAt(d, main); link(home, project.id, room.url, 't_p', 'host_pppp'); } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    await wait('the project', () => !!room.room.state.lanes[project.id]);
    const v = Object.values(d.store.state.versions).find((x) => x.laneId === project.id)!.id;
    d.store.append({ kind: 'system' }, { type: 'frame.captured', frame: shot('f_reload00', project.id, v) } as never);
    await wait('a first still', () => !!room.room.state.frames.f_reload00);
    await pause(200);
    // The room takes a hot preview's next still, but its answer is lost with the line.
    room.state.silent = true;
    d.store.append({ kind: 'system' }, { type: 'frame.captured', frame: shot('f_reload01', project.id, v, 'f_reload00') } as never);
    await wait('the still taken', () => !!room.room.state.frames.f_reload01);
    room.dropNow();
    room.state.silent = false;
    await wait('back on the line', async () => ((await (await fetch(`http://127.0.0.1:${d.port}/projects/${project.id}/share`, { headers: { 'x-avec-owner': d.ownerKey } })).json()) as { connected?: boolean }).connected === true);
    d.store.append({ kind: 'system' }, { type: 'frame.captured', frame: shot('f_reload02', project.id, v, 'f_reload01') } as never);
    await wait('the next still', () => !!room.room.state.frames.f_reload02);
    assert.equal(room.room.state.frames.f_reload02?.change?.fromFrameId, 'f_reload01');
  } finally { await d.close(); room.close(); }
});

// A shared bare layout's project gone; its eldest lane, the project now, was shared to another canvas of its own.
async function promotedElsewhere(name: string) {
  const bare = join(temp('bare'), `${name}.git`), home = temp('home');
  sh(temp('x'), 'git', 'clone', '-q', '--bare', repo(name), bare);
  const wts = temp('wts');
  const add = (dir: string) => { const path = join(wts, dir); sh(bare, 'git', 'worktree', 'add', '-q', '-b', dir, path); return path; };
  const kitchen: Record<string, Link> = { t_p: { host: 'host_pppp', person: jip } };
  const other: Record<string, Link> = { t_two: { host: 'host_twoo', person: jip } };
  const room = await standInRoom('c_kitchen', kitchen), room2 = await standInRoom('c_other', other);
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  let one: Lane, two: Lane;
  try {
    owned(d);
    one = await lanesAt(d, add('one'));
    two = await lanesAt(d, add('two'));
    link(home, one.id, room.url, 't_p', 'host_pppp');
    link(home, two.id, room2.url, 't_two', 'host_twoo', 'c_other');
  } finally { await d.close(); }
  sh(bare, 'git', 'worktree', 'remove', '--force', one.repoRoot);
  d = await startDaemon({ port: 0, home, tidyStills: false });
  const listed = async () => ((await (await fetch(`http://127.0.0.1:${d.port}/duplicate-shares`, { headers: { 'x-avec-owner': d.ownerKey } })).json()) as { shares: { laneId: string; kind?: string }[] }).shares;
  const answer = async (choice: string) => (await fetch(`http://127.0.0.1:${d.port}/duplicate-shares/${two.id}/${choice}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey }, body: '{}' })).status;
  const tokenOf = (id: string) => existsSync(join(home, `share-${id}.json`)) ? (JSON.parse(readFileSync(join(home, `share-${id}.json`), 'utf8')) as { token: string }).token : undefined;
  return { d, home, one: one!, two: two!, kitchen, other, room, room2, listed, answer, tokenOf, close: async () => { await d.close(); room.close(); room2.close(); } };
}

test('promoted to project with a link of its own to another canvas: nothing is closed by itself; kept, the gone project’s canvas stops', async () => {
  const t = await promotedElsewhere('Two');
  try {
    await wait('listed for its owner', async () => (await t.listed()).some((s) => s.laneId === t.two.id && s.kind === 'promoted'));
    assert.equal(t.tokenOf(t.two.id), 't_two', 'its own link left as it is');
    assert.equal(t.tokenOf(t.one.id), 't_p', 'the project’s link not moved onto it');
    assert.ok(!t.kitchen.t_p!.revoked && !t.other.t_two!.revoked, 'nothing closed by itself');
    assert.equal(await t.answer('retry'), 409);
    assert.equal(await t.answer('keep'), 200);
    await wait('the gone project’s link closed', () => !!t.kitchen.t_p!.revoked);
    assert.equal(t.tokenOf(t.one.id), undefined);
    assert.equal(t.tokenOf(t.two.id), 't_two', 'its own canvas stays');
    assert.ok(!t.other.t_two!.revoked);
    assert.deepEqual((await t.listed()).filter((s) => s.kind === 'promoted'), []);
  } finally { await t.close(); }
});

test('promoted to project with a link of its own to another canvas: using the project’s canvas closes its own, and the project’s link goes on with it', async () => {
  const t = await promotedElsewhere('Use');
  try {
    await wait('listed for its owner', async () => (await t.listed()).some((s) => s.laneId === t.two.id && s.kind === 'promoted'));
    assert.equal(await t.answer('stop'), 200);
    await wait('its own link closed', () => !!t.other.t_two!.revoked);
    assert.equal(t.tokenOf(t.two.id), 't_p', 'the project’s link, now its');
    assert.equal(t.tokenOf(t.one.id), undefined);
    assert.ok(!t.kitchen.t_p!.revoked);
    await wait('the gone project retired and the lane the project there', () => !!t.room.room.state.lanes[t.one.id]?.retiredAt && !!t.room.room.state.lanes[t.two.id] && t.room.room.state.lanes[t.two.id]!.project === undefined);
    assert.deepEqual(t.room.refused, []);
  } finally { await t.close(); }
});
