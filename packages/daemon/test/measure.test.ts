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

function setup(t: { after: (f: () => void) => void }) {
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
  t.after(() => store.close());
  // His checkout on main, on another Mac: the base, at the first commit.
  const his: Lane = { id: 'lane_hismain', title: 'Kitchen', platform: 'web', repoRoot: '/his', branch: 'main', owner: 'p_his', host: 'host_his', createdAt: 1, repo: 'cv_k' };
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: his });
  let n = 0;
  const hisAt = (head: string) => store.append({ kind: 'system' }, { type: 'version.created', version: { id: `v_his${++n}`, laneId: his.id, n, kind: 'commit', tree: 't', files: [], summary: '', createdAt: n, base: { branch: 'main', commit: head, head, ahead: 0, behind: 0, files: 0 } } });
  hisAt(first);
  const mine = lanes.register(repo, 'p_me');
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...store.state.lanes[mine.id]!, repo: 'cv_k' } });
  return { store, lanes, mine: store.state.lanes[mine.id]!, his, hisAt, first, second, repo };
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
