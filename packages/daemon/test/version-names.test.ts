// Versions are named vX.y from the commit each was made at: X steps up when HEAD moves, y counts the changes since.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { versionNames } from '@avec/protocol';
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
