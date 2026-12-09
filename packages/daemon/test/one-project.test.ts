// One repository is one project on a Mac: a worktree, a linked path or a second clone of it is a lane under that
// project, whoever asks (`POST /lanes` from the CLI, a chat's hook), and duplicates an older Avec made are folded
// under their project at start, keeping every first-build gate as it was.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { WebSocketServer } from 'ws';
import type { Lane } from '@avec/protocol';
import { newId } from '../src/ids.ts';
import { startDaemon } from '../src/server.ts';
import { onItsCanvas } from '../src/share.ts';
import { shareStep } from '../../cli/src/share-cli.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-oneproj-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function repo(name = 'AutoIQ'): string {
  const dir = join(temp('repo'), name);
  mkdirSync(dir);
  sh(dir, 'git', 'init', '-q', '-b', 'main'); sh(dir, 'git', 'config', 'user.email', 't@l'); sh(dir, 'git', 'config', 'user.name', 'T');
  writeFileSync(join(dir, 'index.html'), '<h1>Hi</h1>');
  sh(dir, 'git', 'add', '-A'); sh(dir, 'git', 'commit', '-q', '-m', 'First');
  return dir;
}

type Daemon = Awaited<ReturnType<typeof startDaemon>>;
async function lanesAt(d: Daemon, cwd: string): Promise<Lane & { firstBuildWaits?: boolean; error?: string }> {
  const res = await fetch(`http://127.0.0.1:${d.port}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey }, body: JSON.stringify({ cwd }) });
  return (await res.json()) as Lane & { firstBuildWaits?: boolean };
}
const projects = (d: Daemon) => Object.values(d.store.state.lanes).filter((l) => !l.project && !l.retiredAt);

test('`/lanes` from a worktree or a linked path is a lane under the one project; a second clone is its own', async () => {
  const main = repo(), home = temp('home');
  const d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const project = await lanesAt(d, main);
    assert.equal(project.project, undefined, 'the main checkout is the project');
    assert.equal(project.firstBuildWaits, true, 'a new project asks first');

    // A worktree, as every Claude desktop chat has.
    const wt = join(main, '.claude', 'worktrees', 'brave-fox');
    sh(main, 'git', 'worktree', 'add', '-q', '-b', 'claude/brave-fox', wt);
    const lane = await lanesAt(d, join(wt, 'src', '..'));
    assert.equal(lane.project, project.id, 'a worktree is a lane of its project');
    assert.equal(lane.firstBuildWaits, true, 'and its first build still asks');
    assert.equal(d.lanes.newCheckout(lane.id), project.id, 'its gate names its project');
    assert.equal((await lanesAt(d, wt)).id, lane.id, 'asked again: the same lane');

    // The same folders through a link: the same project and the same lane.
    const links = temp('links');
    symlinkSync(main, join(links, 'main')); symlinkSync(wt, join(links, 'wt'));
    assert.equal((await lanesAt(d, join(links, 'main'))).id, project.id);
    assert.equal((await lanesAt(d, join(links, 'wt'))).id, lane.id);

    // Two clones of one repository (one remote) stay two projects: only a shared git folder makes a lane of a project.
    const clone = join(temp('clone'), 'AutoIQ');
    sh(temp('x'), 'git', 'clone', '-q', main, clone);
    const cloned = await lanesAt(d, clone);
    assert.equal(cloned.project, undefined, 'a second clone is a project of its own');
    assert.equal(cloned.firstBuildWaits, true);
    const clone2 = join(temp('clone'), 'AutoIQ');
    sh(temp('x'), 'git', 'clone', '-q', clone, clone2);
    sh(clone2, 'git', 'remote', 'set-url', 'origin', sh(clone, 'git', 'remote', 'get-url', 'origin'));
    assert.equal((await lanesAt(d, clone2)).project, undefined, 'and so is a clone of the same remote');

    // A detached worktree is kept out, as on the hook path, and says why.
    const detached = join(main, '.claude', 'worktrees', 'scratch');
    sh(main, 'git', 'worktree', 'add', '-q', '--detach', detached);
    const loose = await lanesAt(d, detached);
    assert.match(String(loose.error), /detached worktree/);
    assert.equal(d.lanes.laneAt(detached), undefined);
    assert.equal(d.lanes.laneAt(detached, true), undefined);

    assert.deepEqual(projects(d).map((l) => l.repoRoot).sort(), [main, clone, clone2].sort(), 'no project was made twice');
  } finally { await d.close(); }
});

test('a worktree whose main checkout is not a project yet makes the main checkout the project', async () => {
  const main = repo(), home = temp('home');
  const wt = join(temp('wts'), 'feature');
  sh(main, 'git', 'worktree', 'add', '-q', '-b', 'feature', wt);
  const d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const lane = await lanesAt(d, wt);
    const project = Object.values(d.store.state.lanes).find((l) => l.repoRoot === main)!;
    assert.ok(project, 'the main checkout was registered');
    assert.equal(project.project, undefined);
    assert.equal(lane.project, project.id);
    assert.equal(lane.title, 'feature');
    assert.equal(d.lanes.newCheckout(project.id), 'new', 'the project asks first');
    assert.equal(d.lanes.newCheckout(lane.id), project.id, 'and the lane names it');
    assert.equal((await lanesAt(d, main)).id, project.id);
  } finally { await d.close(); }
});

test('the hook path still makes a worktree lane under its project, and only for a branch', async () => {
  const main = repo(), home = temp('home');
  const d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const project = await lanesAt(d, main);
    const wt = join(temp('wts'), 'pay');
    sh(main, 'git', 'worktree', 'add', '-q', '-b', 'feature/pay', wt);
    const lane = d.lanes.laneAt(wt, true)!;
    assert.equal(lane.project, project.id);
    assert.equal(d.lanes.newCheckout(lane.id), project.id);
  } finally { await d.close(); }
});

/** A top-level lane for `root` as an older Avec made it: its own project, with a first version and a gate. */
function oldDuplicate(d: Daemon, root: string, gate: string | undefined, createdAt = Date.now()): Lane {
  const id = newId('lane');
  if (gate !== undefined) d.store.setMeta(`new-checkout:${id}`, gate);
  const lane: Lane = { id, title: root.split('/').at(-1)!, platform: 'web', platforms: ['web'], repoRoot: root, branch: sh(root, 'git', 'branch', '--show-current'), owner: d.me.id, agent: 'claude', createdAt };
  d.store.append({ kind: 'system' }, { type: 'lane.registered', lane });
  return lane;
}

test('duplicates an older Avec made are folded under their project at start, gates as they were', async () => {
  const main = repo(), home = temp('home');
  const wts = temp('wts');
  const wt = (name: string) => { const dir = join(wts, name); sh(main, 'git', 'worktree', 'add', '-q', '-b', name, dir); return dir; };
  const [allowedWt, waitingWt, busyWt, sharedWt] = [wt('allowed'), wt('waiting'), wt('busy'), wt('shared')];
  let project: Lane, allowed: Lane, waiting: Lane, busy: Lane, shared: Lane;
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    project = await lanesAt(d, main);
    allowed = oldDuplicate(d, allowedWt, 'allowed');
    waiting = oldDuplicate(d, waitingWt, 'new');
    busy = oldDuplicate(d, busyWt, 'new');
    shared = oldDuplicate(d, sharedWt, 'allowed');
    // One is mid-turn, one has its own canvas.
    d.store.append({ kind: 'system' }, { type: 'turn.started', turnId: newId('turn'), laneId: busy.id, sessionId: 'sess-busy' });
    writeFileSync(join(home, `share-${shared.id}.json`), JSON.stringify({ laneId: shared.id, url: 'http://127.0.0.1:9', canvasId: 'c_dup', host: 'h', token: 't', paused: true }), { mode: 0o600 });
    // A thread on a duplicate stays where it is.
    assert.equal(projects(d).length, 5, 'as an older Avec left it');
  } finally { await d.close(); }

  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const lanes = d.store.state.lanes;
    assert.deepEqual(projects(d).map((l) => l.id), [project.id], 'one project left');
    for (const dup of [allowed, waiting, busy, shared]) {
      assert.equal(lanes[dup.id]!.project, project.id, `${dup.title} is a lane of the project`);
      assert.equal(lanes[dup.id]!.repoRoot, dup.repoRoot);
    }
    // Gates as they were: allowed stays allowed for itself only, a waiting one still waits, nothing new is allowed.
    assert.equal(d.lanes.newCheckout(allowed.id), undefined);
    assert.equal(d.lanes.newCheckout(waiting.id), 'new');
    assert.equal(d.lanes.newCheckout(project.id), 'new', 'the project itself is not allowed by its duplicate');
    // The turn running on one goes on there.
    assert.equal(d.store.state.running['sess-busy'] !== undefined, true);
    // The duplicate's canvas is kept, and listed for its owner to decide.
    const res = await fetch(`http://127.0.0.1:${d.port}/duplicate-shares`, { headers: { 'x-avec-owner': d.ownerKey } });
    const listed = (await res.json()) as { shares: { laneId: string; project: string; canvas: string }[] };
    assert.deepEqual(listed.shares.map((s) => [s.laneId, s.project, s.canvas]), [[shared.id, 'AutoIQ', 'c_dup']]);
  } finally { await d.close(); }

  // Idempotent: a third start changes nothing.
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const before = d.store.state.lanes[allowed.id];
    assert.equal(projects(d).length, 1);
    assert.equal(before!.project, project.id);
  } finally { await d.close(); }
});

test('a duplicate’s own canvas waits for its owner: Stop pauses it, Keep keeps it, and neither touches the project’s', async () => {
  const main = repo(), home = temp('home');
  const wts = temp('wts');
  const wt = (name: string) => { const dir = join(wts, name); sh(main, 'git', 'worktree', 'add', '-q', '-b', name, dir); return dir; };
  const share = (laneId: string, canvasId: string) => writeFileSync(join(home, `share-${laneId}.json`), JSON.stringify({ laneId, url: 'http://127.0.0.1:9', canvasId, host: 'h', token: `t-${canvasId}`, paused: true }), { mode: 0o600 });
  let project: Lane, stopped: Lane, kept: Lane, sharedLater: Lane;
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    project = await lanesAt(d, main);
    stopped = oldDuplicate(d, wt('one'), 'allowed');
    kept = oldDuplicate(d, wt('two'), 'allowed');
    share(project.id, 'c_project'); share(stopped.id, 'c_one'); share(kept.id, 'c_two');
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    // A worktree lane made the ordinary way and shared by its owner is not a duplicate: never listed.
    sharedLater = await lanesAt(d, wt('three'));
    share(sharedLater.id, 'c_three');
    const at = `http://127.0.0.1:${d.port}`, headers = { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey };
    const list = async () => ((await (await fetch(`${at}/duplicate-shares`, { headers })).json()) as { shares: { laneId: string }[] }).shares.map((s) => s.laneId).sort();
    assert.deepEqual(await list(), [stopped.id, kept.id].sort());
    assert.equal((await fetch(`${at}/duplicate-shares`)).status, 403, 'its owner’s only');
    assert.equal((await fetch(`${at}/duplicate-shares/${stopped.id}/stop`, { method: 'POST', headers })).status, 200);
    assert.equal((await fetch(`${at}/duplicate-shares/${kept.id}/keep`, { method: 'POST', headers })).status, 200);
    assert.deepEqual(await list(), []);
    const saved = (id: string) => JSON.parse(readFileSync(join(home, `share-${id}.json`), 'utf8')) as { paused?: boolean; token: string };
    assert.equal(saved(stopped.id).paused, true, 'stopped: paused, its link kept for its owner, not unlinked');
    assert.equal(saved(kept.id).token, 't-c_two');
    assert.equal(saved(project.id).token, 't-c_project', 'the project’s canvas untouched');
    assert.equal((await fetch(`${at}/duplicate-shares/${sharedLater.id}/stop`, { method: 'POST', headers })).status, 404, 'not a duplicate: nothing to stop here');
  } finally { await d.close(); }
});

test('only a shared git folder folds: a second clone stays, elders retired, elsewhere or gone are passed over, children move up', async () => {
  const main = repo(), home = temp('home');
  const wts = temp('wts');
  const wt = (name: string) => { const dir = join(wts, name); sh(main, 'git', 'worktree', 'add', '-q', '-b', name, dir); return dir; };
  const clone = join(temp('clone'), 'AutoIQ');
  sh(temp('x'), 'git', 'clone', '-q', main, clone);
  const [a, b, gone] = [wt('a'), wt('b'), wt('gone')];
  let elder: Lane, remote: Lane, cloned: Lane, first: Lane, second: Lane, child: Lane, missing: Lane;
  let d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    // The main checkout's own lane was retired; another Mac's lane names the same folder; a clone is older than all.
    elder = oldDuplicate(d, main, 'allowed', 1);
    d.store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...elder, retiredAt: 2 } });
    remote = { ...oldDuplicate(d, wt('far'), 'allowed', 0) };
    d.store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...remote, host: 'h_elsewhere' } });
    cloned = oldDuplicate(d, clone, 'allowed', 0);
    missing = oldDuplicate(d, gone, 'allowed', 3);
    first = oldDuplicate(d, a, 'new', 4);
    second = oldDuplicate(d, b, 'allowed', 5);
    child = { ...oldDuplicate(d, wt('child'), undefined, 6) };
    d.store.setMeta(`new-checkout:${child.id}`, second.id);
    d.store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...child, project: second.id } });
  } finally { await d.close(); }
  sh(main, 'git', 'worktree', 'remove', '--force', gone);
  d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    const lanes = d.store.state.lanes;
    assert.equal(lanes[cloned.id]!.project, undefined, 'a second clone is never folded');
    assert.equal(lanes[remote.id]!.project, undefined, 'another Mac’s lane is never folded nor a home');
    assert.ok(lanes[missing.id]!.retiredAt, 'a checkout that is gone is retired, not folded');
    assert.equal(lanes[first.id]!.project, undefined, 'with the main checkout retired, the oldest worktree stays the project');
    assert.equal(lanes[second.id]!.project, first.id);
    assert.equal(lanes[child.id]!.project, first.id, 'a lane under a folded one moves up with it');
    assert.equal(d.store.meta(`new-checkout:${child.id}`), second.id, 'its gate as it was');
    assert.equal(d.lanes.newCheckout(first.id), 'new');
  } finally { await d.close(); }
});

test('a lane goes up its own share as the project of that canvas, folded or not', () => {
  const lane: Lane = { id: 'lane_dup', title: 'brave-fox', platform: 'web', platforms: ['web'], repoRoot: '/x/brave-fox', branch: 'b', owner: 'p', agent: 'claude', createdAt: 1, project: 'lane_main' };
  const entry = { seq: 1, at: 1, actor: { kind: 'system' as const }, op: { type: 'lane.registered' as const, lane } };
  const up = onItsCanvas(entry, 'lane_dup')!;
  assert.equal(up.op.type === 'lane.registered' && up.op.lane.project, undefined, 'on its own canvas: a project');
  assert.equal(onItsCanvas(entry, 'lane_main'), entry, 'through another share: as it is');
});

test('avec share asks the daemon’s link and never resumes, doubles or overwrites one', () => {
  assert.deepEqual(shareStep({ phase: 'idle' }, false), { start: true });
  assert.ok('stop' in shareStep({ phase: 'idle', resume: true }, false), 'paused by its owner: not resumed');
  assert.match((shareStep({ phase: 'idle', resume: true }, false) as { say: string }).say, /paused/);
  assert.ok('stop' in shareStep({ phase: 'shared', url: 'https://avec.dev/c/x' }, false));
  assert.ok('stop' in shareStep({ phase: 'other', project: 'Coin' }, false), 'another project’s link waits: no second link');
  assert.ok('wait' in shareStep({ phase: 'waiting', url: 'https://avec.dev/link?code=a' }, false), 'its own link waits: no second one');
  assert.ok('wait' in shareStep({ phase: 'starting' }, true));
  assert.ok('stop' in shareStep({ phase: 'idle' }, true), 'cancelled meanwhile: not started again');
  assert.deepEqual(shareStep({ phase: 'error', problem: 'The sharing link expired. Try again.' }, false), { start: true }, 'a link that failed before this run: a new one');
  assert.ok('stop' in shareStep({ phase: 'error', problem: 'x' }, true), 'failed in this run: said, and stopped');
});

test('one name for this Mac on a canvas: a worktree has no link of its own, and an older one there is closed', async () => {
  const main = repo(), home = temp('home');
  let starts = 0;
  const unlinks: string[] = [], dialled: string[] = [];
  const owner = { id: 'p_jip', name: 'Jip' };
  const hostOf: Record<string, string> = { 'Bearer tok-project': 'h_p', 'Bearer tok-wt': 'h_wt' };
  const room = createServer((req, res) => {
    const reply = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/api/link/start') { starts++; return void reply(200, { device: `d${starts}`, url: `${roomBase}/link?code=abcd-1234`, expires: Date.now() + 60_000 }); }
    if (req.url === '/api/host/unlink') { unlinks.push(req.headers.authorization ?? ''); return void reply(200, {}); }
    res.writeHead(404).end();
  });
  // The room's socket welcomes each link under its own name, as the real room does.
  const sockets = new WebSocketServer({ noServer: true });
  room.on('upgrade', (req, socket, head) => {
    const auth = String(req.headers.authorization ?? '');
    dialled.push(auth);
    sockets.handleUpgrade(req, socket, head, (client) => client.on('message', (raw) => {
      if (JSON.parse(String(raw)).t === 'host') client.send(JSON.stringify({ t: 'welcome', canvasId: 'c_project', head: 0, yours: 0, logId: 'room', workStatus: true, you: { host: hostOf[auth] ?? 'h_unknown', owner } }));
    }));
  });
  await new Promise<void>((r) => room.listen(0, '127.0.0.1', r));
  const roomBase = `http://127.0.0.1:${(room.address() as { port: number }).port}`;
  const wait = async (what: string, check: () => boolean | Promise<boolean>) => { for (let i = 0; i < 300; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 25)); } assert.fail(`never: ${what}`); };
  let d = await startDaemon({ port: 0, home, rooms: roomBase, tidyStills: false });
  let project: Lane, lane: Lane;
  try {
    project = await lanesAt(d, main);
    const wt = join(temp('wts'), 'pay');
    sh(main, 'git', 'worktree', 'add', '-q', '-b', 'pay', wt);
    lane = await lanesAt(d, wt);
    const at = `http://127.0.0.1:${d.port}`, headers = { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey };
    const state = async (id: string) => (await (await fetch(`${at}/projects/${id}/share`, { headers })).json()) as { phase: string; of?: { id: string; title: string } };
    assert.deepEqual((await state(lane.id)).of, { id: project.id, title: 'AutoIQ' }, 'the pane names its project, not shared yet');
    const refused = await fetch(`${at}/projects/${lane.id}/share/start`, { method: 'POST', headers, body: '{}' });
    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as { error: string }).error, /Share AutoIQ first/);
    assert.equal((await fetch(`${at}/projects/${lane.id}/share/start`, { method: 'POST', headers, body: '{"own":true}' })).status, 409, 'never a canvas of its own');
    assert.equal(starts, 0, 'no link, no new canvas');
    // An older Avec linked both to the project's canvas, each under its own name, and the worktree's welcome came last:
    // this Mac's name there, and the one its levels are kept under, were the worktree's.
    writeFileSync(join(home, `share-${project.id}.json`), JSON.stringify({ laneId: project.id, url: roomBase, canvasId: 'c_project', host: 'h_p', token: 'tok-project' }), { mode: 0o600 });
    writeFileSync(join(home, `share-${lane.id}.json`), JSON.stringify({ laneId: lane.id, url: roomBase, canvasId: 'c_project', host: 'h_wt', token: 'tok-wt' }), { mode: 0o600 });
    const store = d.lanes.store;
    store.setMeta('macOwner', owner.id); store.setMeta('macOwnerName', owner.name);
    for (const key of ['identity', 'identity:c_project']) store.setMeta(key, JSON.stringify({ host: 'h_wt', owner }));
    store.setMeta('canvasId', 'c_project');
  } finally { await d.close(); }
  d = await startDaemon({ port: 0, home, rooms: roomBase, tidyStills: false });
  try {
    const at = `http://127.0.0.1:${d.port}`, headers = { 'content-type': 'application/json', 'x-avec-owner': d.ownerKey };
    const state = async (id: string) => (await (await fetch(`${at}/projects/${id}/share`, { headers })).json()) as { phase: string; connected?: boolean; of?: { carried?: true } };
    assert.equal(existsSync(join(home, `share-${lane.id}.json`)), false, 'the worktree’s own link is forgotten');
    assert.equal(d.lanes.here.host, 'h_p', 'this Mac’s name is the project’s again');
    await wait('the older link closed in the room', () => unlinks.includes('Bearer tok-wt'));
    await wait('the project shares, welcomed', async () => (await state(project.id)).connected === true);
    // Welcomed under the project's name, and only that: levels are still kept under it, however often it reconnects.
    assert.equal(d.lanes.here.host, 'h_p');
    assert.deepEqual(JSON.parse(d.lanes.store.meta('identity:c_project')!).host, 'h_p');
    assert.ok(!dialled.includes('Bearer tok-wt'), 'the worktree’s old link never dials');
    assert.ok(!unlinks.includes('Bearer tok-project'), 'the project’s link is never touched');
    // Its pane: moving to the project's canvas (this room answers nothing, so never takes the handover; the validating
    // room in worktree-room.test.ts does), nothing of its own to start or stop, and stopping it touches nothing.
    assert.equal((await state(lane.id) as { of?: { moving?: true } }).of?.moving, true);
    assert.equal((await fetch(`${at}/projects/${lane.id}/share/stop`, { method: 'POST', headers, body: '{}' })).status, 409);
    assert.equal((await state(project.id)).phase, 'shared');
    assert.equal((JSON.parse(readFileSync(join(home, `share-${project.id}.json`), 'utf8')) as { paused?: boolean }).paused, undefined);
    assert.equal(starts, 0);
  } finally { await d.close(); sockets.close(); room.close(); }
});

test('a detached worktree writes nothing; a main checkout registered later folds its worktree project; a gone project hands over to its eldest lane', async () => {
  const home = temp('home');
  const d = await startDaemon({ port: 0, home, tidyStills: false });
  try {
    // Detached, with its main checkout no project yet: refused before anything is read or written there.
    const fresh = repo('Fresh');
    const detached = join(temp('wts'), 'scratch');
    sh(fresh, 'git', 'worktree', 'add', '-q', '--detach', detached);
    assert.match(String((await lanesAt(d, detached)).error), /detached worktree/);
    assert.equal(existsSync(join(fresh, '.avec')), false, 'nothing written into the main checkout');
    assert.equal(Object.values(d.store.state.lanes).some((l) => l.repoRoot === fresh), false);

    // A worktree an older Avec took for the project; its main checkout registered now takes it under itself.
    const main = repo('Coin');
    const early = join(temp('wts'), 'early');
    sh(main, 'git', 'worktree', 'add', '-q', '-b', 'early', early);
    const old = oldDuplicate(d, early, 'allowed', 1);
    const project = await lanesAt(d, main);
    assert.equal(d.store.state.lanes[old.id]!.project, project.id);
    assert.equal(d.store.meta(`new-checkout:${old.id}`), 'allowed', 'its gate as it was');

    // A bare layout's: every checkout a worktree, the eldest the project. Gone, the next eldest takes its place.
    const bare = join(temp('bare'), 'Shop.git');
    sh(temp('x'), 'git', 'clone', '-q', '--bare', repo('Shop'), bare);
    const wts = temp('shop');
    const add = (name: string) => { const dir = join(wts, name); sh(bare, 'git', 'worktree', 'add', '-q', '-b', name, dir); return dir; };
    const eldest = oldDuplicate(d, add('one'), 'allowed', 1);
    const two = oldDuplicate(d, add('two'), d.lanes.newCheckout(eldest.id) ?? eldest.id, 2);
    const three = oldDuplicate(d, add('three'), eldest.id, 3);
    for (const l of [two, three]) d.store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...l, project: eldest.id } });
    // A lane whose folder went before its git folder was ever read here: its refs go through its project.
    const quick = add('quick');
    const ghost = { ...oldDuplicate(d, quick, eldest.id, 4), project: eldest.id };
    d.store.append({ kind: 'system' }, { type: 'lane.registered', lane: ghost });
    sh(bare, 'git', 'update-ref', `refs/avec/${ghost.id}/1`, 'HEAD');
    sh(bare, 'git', 'worktree', 'remove', '--force', quick);
    d.lanes.retireGone();
    assert.equal(sh(bare, 'git', 'for-each-ref', `refs/avec/${ghost.id}/`), '', 'its refs dropped through its project');
    sh(bare, 'git', 'worktree', 'remove', '--force', eldest.repoRoot);
    d.lanes.retireGone();
    const lanes = d.store.state.lanes;
    assert.ok(lanes[eldest.id]!.retiredAt);
    assert.equal(lanes[two.id]!.project, undefined, 'the eldest lane is the project now');
    assert.equal(lanes[three.id]!.project, two.id);
    assert.equal(d.store.meta(`new-checkout:${three.id}`), eldest.id, 'gates untouched');
  } finally { await d.close(); }
});
