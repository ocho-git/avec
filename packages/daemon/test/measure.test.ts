// How far each of this Mac's versions is from the base (lanes.ts `measure`): said after the version is made, the
// newest per lane only, against the base's commit, and again when the base moves on.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Lane, LogEntry, Version } from '@avec/protocol';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

function setup(t: { after: (f: () => void) => void }, close = true) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'avec-measure-')));
  const home = mkdtempSync(join(tmpdir(), 'avec-measure-home-'));
  t.after(() => { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  sh(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-qm', 'one');
  const first = sh(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'B.swift'), 'let b = 1\n');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-qm', 'two');
  const second = sh(repo, 'rev-parse', 'HEAD');
  sh(repo, 'checkout', '-q', '-b', 'feature', first);
  writeFileSync(join(repo, 'C.swift'), 'let c = 1\n');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-qm', 'mine');
  const store = new Store(home);
  const lanes = new Lanes(store);
  lanes.here = { owners: new Set(['p_me']) };
  lanes.remeasureMs = 20;
  lanes.remeasureGapMs = 0;
  if (close) t.after(() => store.close());
  // His checkout on main, on another Mac: the base, at the first commit.
  const his: Lane = { id: 'lane_hismain', title: 'Kitchen', platform: 'web', repoRoot: '/his', branch: 'main', owner: 'p_his', host: 'host_his', createdAt: 1, repo: 'cv_k' };
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: his });
  let n = 0;
  const hisAt = (head: string) => store.append({ kind: 'system' }, { type: 'version.created', version: { id: `v_his${++n}`, laneId: his.id, n, kind: 'commit', tree: 't', files: [], summary: '', createdAt: n, base: { branch: 'main', commit: head, head, ahead: 0, behind: 0, files: 0 } } });
  hisAt(first);
  const mine = lanes.register(repo, 'p_me');
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...store.state.lanes[mine.id]!, repo: 'cv_k' } });
  return { store, lanes, mine: store.state.lanes[mine.id]!, his, hisAt, first, second, repo, home };
}
const measuredOf = (store: Store, laneId: string) => [...store.since(0)].filter((e): e is LogEntry & { op: { type: 'version.measured' } } => e.op.type === 'version.measured' && e.op.laneId === laneId);

test('a version is measured against the base’s commit, and again once the base moves on', async (t) => {
  const { store, lanes, mine, hisAt, first, second } = setup(t);
  await lanes.measured();
  const newest = () => store.state.versions[store.state.laneVersions[mine.id]!.at(-1)!]!;
  assert.deepEqual([newest().base?.commit, newest().base?.against, newest().base?.ahead, newest().base?.behind], [first, 'room', 1, 0]);
  // His main moves on to the second commit: measured again, now one behind.
  hisAt(second);
  await new Promise((r) => setTimeout(r, 80));
  await lanes.measured();
  assert.deepEqual([newest().base?.commit, newest().base?.ahead, newest().base?.behind], [second, 1, 1]);
  // Nothing moved: measured again, the same, nothing more said.
  const before = measuredOf(store, mine.id).length;
  hisAt(second);
  await new Promise((r) => setTimeout(r, 80));
  await lanes.measured();
  assert.equal(measuredOf(store, mine.id).length, before);
});

test('only the newest version waiting on a lane is measured, and at most two run at once', async (t) => {
  const { store, lanes, mine } = setup(t);
  await lanes.measured();
  const tree = store.state.versions[store.state.laneVersions[mine.id]!.at(-1)!]!.tree;
  const make = (id: string): Version => {
    const v: Version = { id, laneId: mine.id, n: 9, kind: 'commit', tree, files: [], summary: '', createdAt: 9 };
    store.append({ kind: 'system' }, { type: 'version.created', version: v });
    return v;
  };
  const before = measuredOf(store, mine.id).length;
  for (const id of ['v_one', 'v_two', 'v_three', 'v_four']) lanes.measure(mine, make(id).id, tree);
  // Other checkouts' versions at once: never more than two measuring.
  for (let i = 0; i < 4; i++) {
    const other = { ...mine, id: `lane_other${i}` };
    store.append({ kind: 'system' }, { type: 'lane.registered', lane: other });
    store.append({ kind: 'system' }, { type: 'version.created', version: { id: `v_other${i}`, laneId: other.id, n: 1, kind: 'commit', tree, files: [], summary: '', createdAt: 1 } });
    lanes.measure(other, `v_other${i}`, tree);
  }
  assert.equal(lanes.measuringNow, 2, 'two running, the rest waiting');
  await lanes.measured();
  const said = measuredOf(store, mine.id).slice(before).map((e) => e.op.versionId);
  assert.deepEqual(said, ['v_one', 'v_four'], 'the first ran at once; of those waiting, only the newest');
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const newestOf = (store: Store, laneId: string) => store.state.versions[store.state.laneVersions[laneId]!.at(-1)!]!;

test('a base that keeps moving is measured against within the upper limit, and rounds keep a gap', async (t) => {
  const { store, lanes, mine, hisAt, first, second } = setup(t);
  await lanes.measured();
  // Still for 100 ms would be needed, but it moves every 30 ms: measured anyway by 150 ms after it began.
  lanes.remeasureMs = 100; lanes.remeasureMaxMs = 150; lanes.remeasureGapMs = 0;
  const before = measuredOf(store, mine.id).length;
  const started = Date.now();
  let i = 0;
  while (Date.now() - started < 400) { hisAt(i++ % 2 ? first : second); await wait(30); }
  await lanes.measured();
  assert.ok(measuredOf(store, mine.id).length - before >= 2, 'measured while it was still moving, more than once');
  // A gap: right after a round, another move waits for the gap, not the quiet time.
  await wait(200);
  lanes.remeasureMs = 10; lanes.remeasureMaxMs = 1000; lanes.remeasureGapMs = 400;
  await wait(450); await lanes.measured(); // the last round is longer ago than the gap
  const last = newestOf(store, mine.id).base?.commit;
  const next = last === first ? second : first;
  hisAt(next); // a round at once (the last was long ago)
  await wait(60); await lanes.measured();
  assert.equal(newestOf(store, mine.id).base?.commit, next);
  hisAt(last!); // within the gap
  await wait(150); await lanes.measured();
  assert.equal(newestOf(store, mine.id).base?.commit, next, 'not yet: within the gap');
  await wait(700); await lanes.measured();
  assert.equal(newestOf(store, mine.id).base?.commit, last, 'after the gap');
});

test('after a restart, a version measured against an older base head is measured again at once', async (t) => {
  const { store, lanes, mine, hisAt, first, second, home } = setup(t, false);
  await lanes.measured();
  assert.equal(newestOf(store, mine.id).base?.commit, first);
  store.close();
  // While this Mac was off, his main moved on.
  const again = new Store(home);
  t.after(() => again.close());
  again.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_hislater', laneId: 'lane_hismain', n: 9, kind: 'commit', tree: 't', files: [], summary: '', createdAt: 9, base: { branch: 'main', commit: second, head: second, ahead: 0, behind: 0, files: 0 } } });
  void hisAt;
  const restarted = new Lanes(again);
  restarted.here = { owners: new Set(['p_me']) };
  restarted.remeasureStale();
  await restarted.measured();
  assert.equal(newestOf(again, mine.id).base?.commit, second);
  // Measured against the head it now has: nothing more said for it.
  const count = measuredOf(again, mine.id).length;
  restarted.remeasureStale();
  await restarted.measured();
  assert.equal(measuredOf(again, mine.id).length, count);
});

test('measured again, a version keeps its own commit, not where the checkout has moved since', async (t) => {
  const { store, lanes, mine, hisAt, second, repo } = setup(t);
  await lanes.measured();
  const own = newestOf(store, mine.id).base?.head;
  // A new commit in the checkout, with no version made for it yet.
  writeFileSync(join(repo, 'D.swift'), 'let d = 1\n');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-qm', 'more');
  lanes.remeasureMs = 10;
  hisAt(second);
  await wait(80); await lanes.measured();
  const v = newestOf(store, mine.id);
  assert.deepEqual([v.base?.commit, v.base?.head, v.base?.ahead], [second, own, 1]);
});

test('a checkout switched to another branch is registered again with it, before its next version', async (t) => {
  const { store, lanes, mine, repo } = setup(t);
  await lanes.measured();
  assert.equal(store.state.lanes[mine.id]!.branch, 'feature');
  sh(repo, 'checkout', '-q', 'main');
  lanes.syncVersion(store.state.lanes[mine.id]!);
  const now = store.state.lanes[mine.id]!;
  assert.equal(now.branch, 'main');
  assert.equal(now.repo, 'cv_k', 'everything else as it was');
  // Asked again with nothing changed: nothing said.
  const seq = store.state.seq;
  lanes.syncBranch(now);
  assert.equal(store.state.seq, seq);
});

test('a detached HEAD keeps the last branch: a rebase has not left it, and the base keeps its date', async (t) => {
  const { store, lanes, mine, repo } = setup(t);
  await lanes.measured();
  const seq = store.state.seq;
  sh(repo, 'checkout', '-q', '--detach');
  assert.equal(lanes.syncBranch(store.state.lanes[mine.id]!).branch, 'feature');
  assert.equal(store.state.seq, seq, 'nothing registered while detached');
  sh(repo, 'checkout', '-q', 'main');
  assert.equal(lanes.syncBranch(store.state.lanes[mine.id]!).branch, 'main');
});

test('a branch name longer than a lane keeps is cut to fit, and a refused record leaves the lane as it was', async (t) => {
  const { store, lanes, mine, repo } = setup(t, false);
  await lanes.measured();
  const long = ['x', 'b'.repeat(150), 'c'.repeat(150), 'd'.repeat(150)].join('/');
  sh(repo, 'checkout', '-q', '-b', long);
  const now = lanes.syncBranch(store.state.lanes[mine.id]!);
  assert.equal(now.branch, long.slice(0, 300));
  assert.equal(store.state.lanes[mine.id]!.branch, long.slice(0, 300));
  // Versions keep coming on that branch.
  writeFileSync(join(repo, 'D.swift'), 'let d = 1\n');
  assert.doesNotThrow(() => lanes.syncVersion(store.state.lanes[mine.id]!));
  // A closed store: the lane comes back unchanged instead of throwing.
  sh(repo, 'checkout', '-q', 'main');
  store.close();
  assert.equal(lanes.syncBranch(now).branch, long.slice(0, 300));
});

test('registering again writes a changed branch and changed platforms in one record', async (t) => {
  const { store, lanes, mine, repo } = setup(t);
  await lanes.measured();
  sh(repo, 'checkout', '-q', 'main');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
  const seq = store.state.seq;
  const again = lanes.register(repo, 'p_me');
  assert.deepEqual([again.branch, again.platforms], ['main', ['web']]);
  assert.equal(store.state.seq, seq + 1);
});

test('committing what the newest version already holds makes the next commit’s vX.0, the same tree, measured at the new commit', async (t) => {
  const { store, lanes, mine, repo } = setup(t);
  writeFileSync(join(repo, 'D.swift'), 'let d = 1\n');
  lanes.syncVersion(store.state.lanes[mine.id]!);
  await lanes.measured();
  const versions = store.state.laneVersions[mine.id]!.length;
  const before = newestOf(store, mine.id).base!;
  assert.equal(before.files, 2);
  sh(repo, 'add', '-A'); sh(repo, '-c', 'user.email=t@l', '-c', 'user.name=T', 'commit', '-qm', 'd');
  const head = sh(repo, 'rev-parse', 'HEAD');
  lanes.syncVersion(store.state.lanes[mine.id]!);
  await wait(20); await lanes.measured();
  assert.equal(store.state.laneVersions[mine.id]!.length, versions + 1, 'one new version');
  assert.deepEqual([newestOf(store, mine.id).files, newestOf(store, mine.id).head], [[], head], 'with nothing changed, at the new commit');
  const after = newestOf(store, mine.id).base!;
  assert.deepEqual([after.head, after.ahead], [head, before.ahead + 1]);
  // Asked again with nothing moved: nothing said.
  const seq = store.state.seq;
  lanes.headMoved(store.state.lanes[mine.id]!);
  await lanes.measured();
  assert.equal(store.state.seq, seq);
});
