// Versions are named vX.y from the commit each was made at: X steps up when HEAD moves, y counts the changes since.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply, emptyState, versionNames, type LogEntry, type Op } from '@avec/protocol';
import { WEB_CAPTURE_CHROME_VERSION, WEB_CAPTURE_SCALE, webSubjectKey } from '../src/capture/web-budget.ts';
import { SourceRefresh } from '../src/refresh.ts';
import { webDone } from '../src/web-done.ts';
import { NO_COMMIT, headCommit } from '../src/git.ts';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

test('a checkout’s versions step up on each commit Avec sees, count the changes between, and keep their names', (t) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'avec-names-')));
  const home = mkdtempSync(join(tmpdir(), 'avec-names-home-'));
  const store = new Store(home);
  t.after(() => { store.close(); rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'one');
  const lanes = new Lanes(store);
  lanes.here = { owners: new Set(['p_me']) };
  const lane = lanes.register(repo, 'p_me');
  const names = () => { const n = versionNames(store.state, lane.id); return (store.state.laneVersions[lane.id] ?? []).map((id) => n.get(id)!.text); };
  const step = () => lanes.syncVersion(store.state.lanes[lane.id]!);
  const edit = (text: string) => writeFileSync(join(repo, 'A.swift'), text);
  assert.deepEqual(names(), ['v1.0'], 'the commit it was registered at');
  assert.equal(store.state.versions[store.state.laneVersions[lane.id]![0]!]!.head, git(repo, 'rev-parse', 'HEAD'));

  // Two changes on that commit.
  edit('let a = 2\n'); step();
  edit('let a = 3\n'); step();
  assert.deepEqual(names(), ['v1.0', 'v1.1', 'v1.2']);

  // The agent commits what v1.2 already shows: v2.0, the same tree, nothing changed, so its pictures are v1.2's.
  git(repo, 'commit', '-qam', 'two');
  const made = step();
  assert.ok(made);
  assert.deepEqual(names(), ['v1.0', 'v1.1', 'v1.2', 'v2.0']);
  const v20 = store.state.versions[made]!, v12 = store.state.versions[store.state.laneVersions[lane.id]![2]!]!;
  assert.equal(v20.tree, v12.tree);
  assert.deepEqual(v20.files, []);
  assert.equal(versionNames(store.state, lane.id).get(made)!.sameAs, v12.id);
  assert.equal(step(), undefined, 'nothing more while nothing moves');

  // A change, then a pull that brings in three commits at once: one step up, not three.
  edit('let a = 4\n'); step();
  git(repo, 'stash', '-q');
  for (const n of [5, 6, 7]) { edit(`let a = ${n}\n`); git(repo, 'commit', '-qam', `c${n}`); }
  step();
  assert.deepEqual(names(), ['v1.0', 'v1.1', 'v1.2', 'v2.0', 'v2.1', 'v3.0']);

  // An amend (and a rebase alike) moves HEAD to a new commit: the next step up. Nothing named before changes.
  const before = names();
  edit('let a = 8\n'); git(repo, 'commit', '-q', '--amend', '-am', 'c7 again');
  step();
  assert.deepEqual(names(), [...before, 'v4.0']);
  edit('let a = 9\n'); step();
  assert.deepEqual(names().slice(0, before.length), before);
  assert.equal(names().at(-1), 'v4.1');
});

test('a commit made by hand in a terminal is the next commit’s vX.0 at the poll, not at the next turn', (t) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'avec-names-poll-')));
  const home = mkdtempSync(join(tmpdir(), 'avec-names-poll-home-'));
  const store = new Store(home);
  t.after(() => { store.close(); rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'one');
  const lanes = new Lanes(store);
  lanes.here = { owners: new Set(['p_me']) };
  const lane = lanes.register(repo, 'p_me');
  const poll = new SourceRefresh(lanes);
  const names = () => { const n = versionNames(store.state, lane.id); return (store.state.laneVersions[lane.id] ?? []).map((id) => n.get(id)!.text); };
  const settle = (at: number) => { poll.check(store.state.lanes[lane.id]!, at, 0); poll.check(store.state.lanes[lane.id]!, at + 1, 0); };
  writeFileSync(join(repo, 'A.swift'), 'let a = 2\n');
  settle(10);
  assert.deepEqual(names(), ['v1.0', 'v1.1']);
  git(repo, 'commit', '-qam', 'by hand');
  const before = Date.now();
  settle(20);
  assert.deepEqual(names(), ['v1.0', 'v1.1', 'v2.0']);
  const v20 = store.state.versions[store.state.laneVersions[lane.id]!.at(-1)!]!;
  assert.equal(v20.head, git(repo, 'rev-parse', 'HEAD'));
  assert.ok(v20.createdAt >= before, 'made when the commit was seen');
});

test('a checkout with no commit yet: its first commit steps X up', (t) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'avec-names-unborn-')));
  const home = mkdtempSync(join(tmpdir(), 'avec-names-unborn-home-'));
  const store = new Store(home);
  t.after(() => { store.close(); rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  const lanes = new Lanes(store);
  lanes.here = { owners: new Set(['p_me']) };
  const lane = lanes.register(repo, 'p_me');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'first');
  lanes.syncVersion(store.state.lanes[lane.id]!);
  const n = versionNames(store.state, lane.id);
  assert.deepEqual((store.state.laneVersions[lane.id] ?? []).map((id) => n.get(id)!.text), ['v1.0', 'v2.0']);
});

test('the web queue counts a commit step’s pages as taken: the stills of the version it shows, not shot again', () => {
  const state = emptyState();
  const put = (op: Op) => apply(state, { seq: state.seq + 1, at: 1, actor: { kind: 'system' }, op } as LogEntry);
  const changed = [{ path: 'a', status: 'M' as const, source: 'tool' as const }];
  put({ type: 'version.created', version: { id: 'v_web00001', laneId: 'lane_web00001', n: 1, kind: 'turn', tree: 't1', head: 'a'.repeat(40), files: changed, summary: '', createdAt: 1 } });
  put({ type: 'frame.captured', frame: { id: 'f_web00001', laneId: 'lane_web00001', versionId: 'v_web00001', subject: { screenId: 'Home', stateId: 'default' }, source: 'web', title: 'Home', image: { hash: 'a'.repeat(32), width: 2, height: 2, scale: WEB_CAPTURE_SCALE }, webCapture: { truncated: false, elementsVersion: 2, chromeVersion: WEB_CAPTURE_CHROME_VERSION }, regions: [], capturedAt: 2 } as never });
  put({ type: 'version.created', version: { id: 'v_web00002', laneId: 'lane_web00001', n: 2, kind: 'commit', tree: 't1', head: 'b'.repeat(40), files: [], summary: '', createdAt: 3 } });
  assert.deepEqual([...webDone(state, 'lane_web00001', 'v_web00002')], [webSubjectKey('Home', 'default')]);
  // A version with changes of its own counts only its own.
  put({ type: 'version.created', version: { id: 'v_web00003', laneId: 'lane_web00001', n: 3, kind: 'turn', tree: 't2', head: 'b'.repeat(40), files: changed, summary: '', createdAt: 4 } });
  assert.deepEqual([...webDone(state, 'lane_web00001', 'v_web00003')], []);
});

/** A registered checkout with one commit, and its poll. */
function checkout(t: { after: (f: () => void) => void }, name: string) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), `avec-names-${name}-`)));
  const home = mkdtempSync(join(tmpdir(), `avec-names-${name}-home-`));
  const store = new Store(home);
  t.after(() => { store.close(); rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'one');
  const lanes = new Lanes(store);
  lanes.here = { owners: new Set(['p_me']) };
  const lane = lanes.register(repo, 'p_me');
  const poll = new SourceRefresh(lanes);
  let at = 0;
  const settle = () => { poll.check(store.state.lanes[lane.id]!, at += 10, 0); poll.check(store.state.lanes[lane.id]!, at += 1, 0); };
  const names = () => { const n = versionNames(store.state, lane.id); return (store.state.laneVersions[lane.id] ?? []).map((id) => n.get(id)!.text); };
  return { repo, store, lanes, lane, settle, names };
}

test('a HEAD that cannot be read is never taken for "no commit yet": nothing is made', (t) => {
  const { repo, settle, names } = checkout(t, 'unreadable');
  // The branch's ref turned into a symlink, which Avec does not follow: the commit cannot be told.
  const ref = join(repo, '.git', 'refs', 'heads', 'main');
  const commit = git(repo, 'rev-parse', 'HEAD');
  rmSync(ref);
  writeFileSync(join(repo, '.git', 'elsewhere'), `${commit}\n`);
  symlinkSync(join(repo, '.git', 'elsewhere'), ref);
  assert.equal(headCommit(repo), undefined);
  settle(); settle();
  assert.deepEqual(names(), ['v1.0']);
});

test('an orphan branch is a step to no commit, and its first commit the next', (t) => {
  const { repo, settle, names } = checkout(t, 'orphan');
  git(repo, 'checkout', '-q', '--orphan', 'fresh');
  assert.equal(headCommit(repo), NO_COMMIT);
  settle();
  assert.deepEqual(names(), ['v1.0', 'v2.0']);
  git(repo, 'commit', '-qm', 'fresh start');
  settle();
  assert.deepEqual(names(), ['v1.0', 'v2.0', 'v3.0']);
});

test('while a turn runs, the poll leaves a commit to the turn’s end', (t) => {
  const { repo, store, lane, lanes, settle, names } = checkout(t, 'turn');
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's_turn' }, { type: 'turn.started', turnId: 'tn_names01', laneId: lane.id, sessionId: 's_turn' });
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'mid-turn');
  settle(); settle();
  assert.deepEqual(names(), ['v1.0'], 'a build pinned to the newest version is not told the project changed');
  store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's_turn' }, { type: 'turn.ended', laneId: lane.id, sessionId: 's_turn', summary: '' });
  settle();
  assert.deepEqual(names(), ['v1.0', 'v2.0']);
  assert.ok(lanes);
});

test('a switch to another branch at the same commit and tree is said on the lane at the poll', (t) => {
  const { repo, store, lane, settle, names } = checkout(t, 'switch');
  git(repo, 'switch', '-q', '-c', 'other');
  settle();
  assert.equal(store.state.lanes[lane.id]!.branch, 'other');
  assert.deepEqual(names(), ['v1.0'], 'the same commit: no step');
});
