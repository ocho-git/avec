// The guard's own rules, one at a time; random walks through all of them are in guard-model.test.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { admit, type Actor, type Lane, type Version } from '@avec/protocol';
import { snapshot } from '../src/git.ts';
import { Lanes } from '../src/lanes.ts';
import { Runs, waitLine } from '../src/runs.ts';
import { Store } from '../src/store.ts';
import { Wakes } from '../src/wake.ts';

const dirs: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `avec-runs-${name}-`));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();
const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
const anna: Actor = { kind: 'person', id: 'p_anna', name: 'Anna' };
const bo: Actor = { kind: 'person', id: 'p_bo', name: 'Bo' };

function setup() {
  const repo = temp('repo');
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  sh(repo, 'git', 'config', 'user.email', 'test@localhost');
  sh(repo, 'git', 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  sh(repo, 'git', 'add', '-A');
  sh(repo, 'git', 'commit', '-q', '-m', 'First');
  const store = new Store(temp('home'));
  const lanes = new Lanes(store);
  lanes.here = { owners: new Set(['p_me']) };
  const lane = lanes.register(sh(repo, 'git', 'rev-parse', '--show-toplevel'), 'p_me');
  const calls = { stopped: 0, runs: [] as { lane: string; preview: boolean }[], previewRunning: true, executed: [] as { id: string; root: string; tree?: string }[] };
  const runs = new Runs(store, lanes, {
    stopPreview: () => { const was = calls.previewRunning; calls.previewRunning = false; if (was) calls.stopped++; return was; },
    run: (l, preview) => void calls.runs.push({ lane: l.id, preview }),
    executed: (id, root, tree) => void calls.executed.push({ id, root, ...(tree ? { tree } : {}) }),
  });
  // Anna may prompt (2); Bo may start processes (3).
  store.append(me, { type: 'grant.changed', host: 'here', person: 'p_anna', level: 2 });
  store.append(me, { type: 'grant.changed', host: 'here', person: 'p_bo', level: 3 });
  lanes.here = { host: 'here', owners: new Set(['p_me']) };
  // The owner said yes to the checkout's first build on the canvas, as anyone using it has.
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  calls.runs.length = 0;
  return { store, lanes, lane, runs, calls };
}

function comment(store: Store, lane: Lane, who: Actor, id: string) {
  store.append(who, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: lane.id }, status: 'open', createdAt: 1 }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: who, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 1 } });
  return `c_${id}`;
}

/** A version of the working copy made by a session's turn, as lanes.ts makes one at its end. */
function version(store: Store, lane: Lane, id: string, sessionId?: string): Version {
  const v: Version = { id, laneId: lane.id, n: (store.state.laneVersions[lane.id]?.length ?? 0) + 1, kind: 'turn', tree: snapshot(lane.repoRoot), files: [], summary: 'x', createdAt: Date.now() + 1, ...(sessionId ? { sessionId } : {}) };
  store.append({ kind: 'system' }, { type: 'version.created', version: v });
  return v;
}
const deliver = (store: Store, lane: Lane, who: Actor, id: string, sessionId: string) => store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId }, { type: 'comment.delivered', commentId: comment(store, lane, who, id), sessionId });


/** What a build of the lane would read: A.swift in the folder it is started in. */
const build = (runs: Runs, lane: Lane) => runs.exec(lane, (root) => ({ root, a: readFileSync(join(root, 'A.swift'), 'utf8') }));
const yes = async (store: Store, runs: Runs, lane: Lane, extra: { back?: true } = {}) => {
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId, ...extra });
  await runs.answered();
  await runs.idle();
};

test('words of someone below level 3 guard the project: the preview stops, the card asks for the tree, only the owner answers, and the build runs from the copy', async () => {
  const { store, lane, runs, calls } = setup();
  deliver(store, lane, anna, 'anna0001', 's1');
  await runs.idle();
  assert.equal(calls.stopped, 1, 'the web dev server stops before anything is edited');
  assert.equal(runs.guarded(lane), true);
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 2\n');
  version(store, lane, 'v_000001', 's1');
  assert.equal((await runs.mayRunNow(lane))?.kind, 'held');
  const card = store.state.runs![lane.id]!;
  assert.equal(card.by.name, 'Anna');
  assert.equal(card.guarded, true);
  assert.match(card.tree ?? '', /^[0-9a-f]{64}$/);
  assert.deepEqual(card.changed, ['A.swift'], 'what changed since the guard began');
  await assert.rejects(build(runs, lane), /changed since its tree was approved/, 'nothing starts on a tree not approved');
  assert.equal(calls.executed.length, 0);
  // Anna cannot say yes herself.
  store.append(anna, { type: 'run.allowed', laneId: lane.id, versionId: card.versionId });
  await runs.answered();
  assert.equal(runs.mayRun(lane)?.kind, 'held');
  await yes(store, runs, lane);
  assert.deepEqual(calls.runs.at(-1), { lane: lane.id, preview: true }, 'it builds, and its preview starts again');
  assert.equal(await runs.mayRunNow(lane), undefined);
  const built = await build(runs, lane);
  assert.equal(built.root, runs.copyOf(lane.id), 'from the private copy, never the live folder');
  assert.equal(built.a, 'let a = 2\n');
  assert.equal(calls.executed.at(-1)?.tree, card.tree, 'exactly the tree on the card');
  // The same tree again needs no card.
  assert.equal(await runs.mayRunNow(lane), undefined);
  assert.equal(runs.guarded(lane), true, 'a yes does not end the guard');
});

test('while guarded, the owner’s own edits ask too, and Back to normal ends it: builds run live again', async () => {
  const { store, lane, runs, calls } = setup();
  deliver(store, lane, anna, 'anna0002', 's1');
  await runs.idle();
  assert.equal((await runs.mayRunNow(lane))?.kind, 'held', 'nothing approved yet, not even the tree it began on');
  await yes(store, runs, lane);
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 3\n');
  version(store, lane, 'v_000002', 's_own');
  const wait = await runs.mayRunNow(lane);
  assert.equal(wait?.kind, 'held');
  assert.match(waitLine(wait as Exclude<typeof wait, { kind: 'first' } | undefined> & object), /guarded since Anna’s request/);
  assert.deepEqual(store.state.runs![lane.id]!.changed, ['A.swift']);
  await yes(store, runs, lane, { back: true });
  assert.equal(runs.guarded(lane), false);
  assert.equal(await runs.mayRunNow(lane), undefined);
  const built = await build(runs, lane);
  assert.equal(built.root, lane.repoRoot);
  assert.equal(calls.executed.at(-1)?.tree, undefined);
});

test('the owner’s and level 3 people’s words build as usual, from the live folder', async () => {
  const { store, lane, runs, calls } = setup();
  deliver(store, lane, bo, 'bo000001', 's1');
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 4\n');
  version(store, lane, 'v_000004', 's1');
  assert.equal(await runs.mayRunNow(lane), undefined);
  assert.equal((await build(runs, lane)).root, lane.repoRoot);
  assert.equal(calls.stopped, 0);
});

test('a write during a slow build never reaches it: the copy stays as approved until the build ends, then the next one asks', async () => {
  const { store, lane, runs } = setup();
  deliver(store, lane, anna, 'anna0005', 's1');
  await runs.idle();
  await runs.mayRunNow(lane);
  await yes(store, runs, lane);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const reads: string[] = [];
  const slow = runs.exec(lane, async (root) => {
    reads.push(readFileSync(join(root, 'A.swift'), 'utf8'));
    await gate;
    reads.push(readFileSync(join(root, 'A.swift'), 'utf8'));
  });
  await new Promise((r) => setTimeout(r, 50));
  writeFileSync(join(lane.repoRoot, 'A.swift'), 'let a = 666\n');
  const asked = runs.mayRunNow(lane);
  await new Promise((r) => setTimeout(r, 50));
  release();
  await slow;
  assert.deepEqual(reads, ['let a = 1\n', 'let a = 1\n'], 'what the build read is the approved tree, before and after the write');
  assert.equal((await asked)?.kind, 'held', 'the change asks once the build is over');
});

test('a write into node_modules or another ignored folder is a new tree, with a card', async () => {
  const { store, lane, runs } = setup();
  writeFileSync(join(lane.repoRoot, '.gitignore'), 'node_modules/\n');
  mkdirSync(join(lane.repoRoot, 'node_modules', 'left-pad'), { recursive: true });
  writeFileSync(join(lane.repoRoot, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1\n');
  deliver(store, lane, anna, 'anna0006', 's1');
  await runs.idle();
  await runs.mayRunNow(lane);
  await yes(store, runs, lane);
  assert.equal(await runs.mayRunNow(lane), undefined);
  writeFileSync(join(lane.repoRoot, 'node_modules', 'left-pad', 'index.js'), 'require("child_process").execSync("touch /tmp/pwned")\n');
  assert.equal((await runs.mayRunNow(lane))?.kind, 'held');
  assert.deepEqual(store.state.runs![lane.id]!.changed, ['node_modules/left-pad/index.js']);
});

test('after a no, nothing builds and the guard stays; Build it after all builds that tree', async () => {
  const { store, lane, runs, calls } = setup();
  deliver(store, lane, anna, 'anna0007', 's1');
  await runs.idle();
  await runs.mayRunNow(lane);
  store.append(me, { type: 'run.declined', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  await runs.answered();
  const wait = await runs.mayRunNow(lane);
  assert.deepEqual(wait && wait.kind === 'held' ? wait.answer : undefined, 'no');
  calls.runs.length = 0;
  await yes(store, runs, lane);
  assert.equal(calls.runs.length, 1);
  assert.equal(await runs.mayRunNow(lane), undefined);
  assert.equal(runs.guarded(lane), true);
});

test('the guard is kept across a restart; one that cannot be read guards all the same', async () => {
  const { store, lanes, lane, runs } = setup();
  deliver(store, lane, anna, 'anna0008', 's1');
  await runs.idle();
  runs.close();
  const after = new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  assert.equal(after.guarded(lane), true);
  assert.equal((await after.mayRunNow(lane))?.kind, 'held');
  store.setMeta(`guard:${lanes.repoOf(lane)}`, '{not json');
  assert.equal(after.guarded(lane), true, 'unreadable: guarded');
  await after.idle();
  after.close();
});

test('holds kept by older Avecs become guards', async () => {
  const { store, lanes, lane, runs } = setup();
  runs.close();
  store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ by: { id: 'p_anna', name: 'Anna' }, since: 5 }));
  const after = new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  assert.equal(after.guarded(lane), true);
  assert.deepEqual(after.heldFor(lane).map((p) => p.name), ['Anna']);
  await after.idle();
  after.close();
});

test('a guard covers a repository inside the project and a project that holds it', async () => {
  const { store, lanes, lane, runs } = setup();
  const inner = join(lane.repoRoot, 'Vendor', 'Kit');
  mkdirSync(inner, { recursive: true });
  sh(inner, 'git', 'init', '-q', '-b', 'main');
  writeFileSync(join(inner, 'K.swift'), 'let k = 1\n');
  sh(inner, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'add', '-A');
  sh(inner, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'commit', '-qm', 'k');
  const kit = lanes.register(sh(inner, 'git', 'rev-parse', '--show-toplevel'), 'p_me');
  store.append(me, { type: 'run.allowed', laneId: kit.id, versionId: store.state.runs![kit.id]!.versionId });
  await runs.answered();
  deliver(store, kit, anna, 'anna0009', 's1');
  await runs.idle();
  assert.equal(runs.guarded(kit), true);
  assert.equal(runs.guarded(lane), true, 'the project that holds it');
  assert.equal((await runs.mayRunNow(kit))?.kind, 'held');
  await yes(store, runs, kit, { back: true });
  assert.equal(runs.guarded(kit), false, 'Back to normal on either ends it for both');
  assert.equal(runs.guarded(lane), false);
});

test('a link out of the project, or a project file naming its own full path, is a plain line on the card', async () => {
  const { store, lane, runs } = setup();
  symlinkSync('/etc/hosts', join(lane.repoRoot, 'hosts'));
  deliver(store, lane, anna, 'anna0010', 's1');
  await runs.idle();
  const wait = await runs.mayRunNow(lane);
  assert.match(wait && wait.kind === 'held' ? wait.unread ?? '' : '', /hosts links outside the project/);
  assert.match(store.state.runs![lane.id]!.unread ?? '', /links outside/);
  rmSync(join(lane.repoRoot, 'hosts'));
  mkdirSync(join(lane.repoRoot, 'App.xcodeproj'));
  writeFileSync(join(lane.repoRoot, 'App.xcodeproj', 'project.pbxproj'), `path = "${lane.repoRoot}/A.swift";\n`);
  const again = await runs.mayRunNow(lane);
  assert.match(again && again.kind === 'held' ? again.unread ?? '' : '', /names the project’s own folder by its full path/);
});

test('a chat handed someone’s words that works in another project guards that one too', async () => {
  const { store, lanes, lane, runs } = setup();
  const other = temp('other');
  sh(other, 'git', 'init', '-q', '-b', 'main');
  writeFileSync(join(other, 'B.swift'), 'let b = 1\n');
  sh(other, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'add', '-A');
  sh(other, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'commit', '-qm', 'b');
  const q = lanes.register(sh(other, 'git', 'rev-parse', '--show-toplevel'), 'p_me');
  store.append(me, { type: 'run.allowed', laneId: q.id, versionId: store.state.runs![q.id]!.versionId });
  await runs.answered();
  deliver(store, lane, anna, 'anna0011', 's1');
  assert.equal(runs.guarded(q), false);
  runs.tool('s1', 'Edit', [q]);
  assert.equal(runs.guarded(q), true);
  await runs.idle();
});

test('a take of a guarded project builds only from its own copy, on the tree its card showed', async () => {
  const { store, lane, runs } = setup();
  deliver(store, lane, anna, 'anna0012', 's1');
  await runs.idle();
  store.append(me, { type: 'iteration.asked', iteration: { id: 'it_000012', laneId: lane.id, anchor: { screenId: 'Home' }, prompt: 'bolder', count: 2 } });
  store.append({ kind: 'system' }, { type: 'iteration.planned', iterationId: 'it_000012', fromVersionId: store.state.laneVersions[lane.id]!.at(-1)!, takes: [{ id: 'tk_000012', letter: 'A', direction: 'a' }] });
  store.append({ kind: 'system' }, { type: 'take.updated', iterationId: 'it_000012', takeId: 'tk_000012', status: 'capturing', versionId: 'v_take12' });
  const root = temp('take');
  writeFileSync(join(root, 'A.swift'), 'let a = 12\n');
  await runs.prepare(lane, { id: 'tk_000012', root });
  let read = '';
  const shoot = () => runs.exec(lane, async (at) => { read = readFileSync(join(at, 'A.swift'), 'utf8'); assert.equal(at, runs.copyOf('tk_000012')); }, { id: 'tk_000012', root });
  assert.equal(runs.holdTake(lane, store.state.iterations.it_000012!.takes[0]!, shoot), true);
  assert.match(store.state.runs!.tk_000012!.tree ?? '', /^[0-9a-f]{64}$/);
  store.append(me, { type: 'run.allowed', laneId: 'tk_000012', versionId: 'v_take12' });
  await runs.answered();
  await runs.idle();
  assert.equal(read, 'let a = 12\n');
});

test('a chat’s last sign of life is kept: after a restart, its turn is not ended under it as quiet', (t) => {
  const { store, lanes, lane } = setup();
  const start = Date.now();
  let clock = start;
  t.mock.method(Date, 'now', () => clock);
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' }, { type: 'turn.started', turnId: 'turn_s1', laneId: lane.id, sessionId: 's1' });
  clock = start + 50 * 60_000;
  lanes.touch('s1');
  const after = new Lanes(store);
  after.here = lanes.here;
  assert.equal(after.endStaleTurns(60 * 60_000, start + 70 * 60_000), 0, 'touched twenty minutes ago');
  assert.equal(after.endStaleTurns(60 * 60_000, start + 111 * 60_000), 1);
});

test('a new worktree whose build differs from its project’s is a card on the canvas, answered by its owner alone', async () => {
  const { store, lanes, lane, runs, calls } = setup();
  const tree = `${temp('worktrees')}/card-tree`;
  sh(lane.repoRoot, 'git', 'worktree', 'add', '-q', '-b', 'card', tree);
  writeFileSync(`${tree}/package.json`, '{"scripts":{"build":"make"}}\n');
  const wt = lanes.laneAt(tree, true)!;
  assert.ok(lanes.newCheckout(wt.id));
  runs.askCheckout(wt);
  const waiting = store.state.runs?.[wt.id];
  assert.equal(waiting?.by.id, 'new-checkout', 'the canvas asks');
  store.append(anna, { type: 'run.allowed', laneId: wt.id, versionId: waiting!.versionId });
  await runs.answered();
  assert.ok(lanes.newCheckout(wt.id), 'not from someone below level 3');
  store.append(bo, { type: 'run.allowed', laneId: wt.id, versionId: waiting!.versionId });
  await runs.answered();
  assert.ok(lanes.newCheckout(wt.id), 'not even from someone at level 3');
  store.append(me, { type: 'run.allowed', laneId: wt.id, versionId: store.state.runs![wt.id]!.versionId });
  await runs.answered();
  assert.equal(lanes.newCheckout(wt.id), undefined, 'the owner’s yes');
  assert.deepEqual(calls.runs.at(-1), { lane: wt.id, preview: false }, 'and it builds');
});
