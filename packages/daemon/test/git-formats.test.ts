// Repository formats and names Avec reads from a project's files: sha256 and reftable repositories work, a branch
// name git would refuse is no branch, and Avec's own repository is put back before every command, a take's too.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addAvecWorktree, applyToWorkTree, avecGit, avecRepoFor, commitOf, currentBranch, diffTrees, dropOldRefs, headOf, headSubject, removeAvecWorktree, snapshot, snapshotAsync } from '../src/git.ts';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
function repo(t: { after: (f: () => void) => void }, ...init: string[]): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avec-format-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  sh(root, 'init', '-q', '-b', 'main', ...init);
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  return root;
}

test('a sha256 repository is read like any other', async (t) => {
  const root = repo(t, '--object-format=sha256');
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  const tree = snapshot(root);
  assert.match(tree, /^[0-9a-f]{64}$/);
  assert.equal(await snapshotAsync(root), tree);
  assert.equal(avecGit(root, ['cat-file', 'blob', `${tree}:A.swift`]), 'let a = 2\n');
  assert.equal(currentBranch(root), 'main');
  assert.equal(headSubject(root), 'one');
  assert.deepEqual(diffTrees(root, sh(root, 'rev-parse', 'HEAD^{tree}'), tree), [{ path: 'A.swift', status: 'M' }]);
});

test('a reftable repository names its branch and commit', async (t) => {
  const root = repo(t, '--ref-format=reftable');
  assert.deepEqual(headOf(root), { branch: 'main', commit: sh(root, 'rev-parse', 'HEAD') });
  assert.equal(headSubject(root), 'one');
  sh(root, 'checkout', '-q', '--detach');
  assert.deepEqual(headOf(root), { commit: sh(root, 'rev-parse', 'HEAD') });
  assert.equal(snapshot(root), sh(root, 'rev-parse', 'HEAD^{tree}'));
});

test('a HEAD naming a ref git would refuse is no branch, and an unknown format is said plainly', (t) => {
  const root = repo(t);
  for (const ref of ['refs/heads/../../../outside', 'refs/heads/a.lock', 'refs/heads/.hidden', 'refs/heads/a b', 'refs/heads/x@{1}', 'refs/heads//x', 'refs/heads/x/']) {
    writeFileSync(join(root, '.git', 'HEAD'), `ref: ${ref}\n`);
    assert.deepEqual(headOf(root), {}, ref);
    assert.equal(currentBranch(root), 'HEAD', ref);
  }
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  assert.equal(currentBranch(root), 'main');
  appendFileSync(join(root, '.git', 'config'), '[extensions]\n\tobjectformat = sha512\n');
  assert.throws(() => snapshot(root), /Avec does not support sha512 repositories/);
});

test('Avec’s repository is put back before every command: a filter written into it never runs, for a take either', async (t) => {
  const root = repo(t);
  writeFileSync(join(root, '.gitattributes'), '* filter=evil diff=evil\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'attrs');
  const ran = join(root, 'RAN');
  const plant = (dir: string) => appendFileSync(join(dir, 'config'), `[filter "evil"]\n\tclean = touch ${ran}; cat\n\tsmudge = touch ${ran}; cat\n\trequired = true\n[diff "evil"]\n\ttextconv = touch ${ran}; cat\n[core]\n\tfsmonitor = touch ${ran}\n`);
  const avec = avecRepoFor(root);
  const tree = snapshot(root);
  plant(avec);
  const wt = join(realpathSync(tmpdir()), `avec-take-${process.pid}-${Date.now()}`);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  addAvecWorktree(root, wt, commitOf(root, tree, 'a take'));
  writeFileSync(join(wt, 'A.swift'), 'let a = 3\n');
  plant(avec);
  assert.notEqual(snapshot(wt), tree, 'the take is read');
  plant(avec);
  avecGit(wt, ['diff', '--no-ext-diff', tree, snapshot(wt)]);
  // A take picked: applied blob to blob and written by Avec, through no filter.
  const patch = avecGit(wt, ['diff', '--binary', '--no-renames', '--no-ext-diff', '--no-textconv', tree, snapshot(wt)]);
  plant(avec);
  await applyToWorkTree(root, patch);
  assert.equal(readFileSync(join(root, 'A.swift'), 'utf8'), 'let a = 3\n');
  plant(avec);
  removeAvecWorktree(root, wt);
  assert.ok(!existsSync(ran), 'nothing ran');
  assert.doesNotMatch(readFileSync(join(avec, 'config'), 'utf8'), /evil/, 'the config is Avec’s again');
});

test('a take the Avec from b19f741 made (a worktree of the project’s own repository) is still read, picked and cleared', async (t) => {
  const root = repo(t);
  const from = sh(root, 'rev-parse', 'HEAD^{tree}');
  const wt = join(realpathSync(tmpdir()), `avec-old-take-${process.pid}-${Date.now()}`);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  sh(root, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
  writeFileSync(join(wt, 'A.swift'), 'let a = 9\n');
  // That Avec kept the take's version in the project's own objects, under a ref there.
  sh(wt, 'add', '-A');
  const old = sh(wt, 'write-tree');
  sh(root, 'update-ref', 'refs/avec/takes/it_1/A', sh(wt, 'commit-tree', old, '-m', 'avec take A'));
  assert.equal(snapshot(wt), old, 'read as that Avec read it');
  assert.equal(snapshot(root), from, 'the project’s own version is unchanged by it');
  await applyToWorkTree(root, avecGit(root, ['diff', '--binary', '--no-renames', '--no-ext-diff', '--no-textconv', from, old]));
  assert.equal(readFileSync(join(root, 'A.swift'), 'utf8'), 'let a = 9\n', 'picked');
  removeAvecWorktree(root, wt);
  assert.ok(!existsSync(wt), 'its folder is cleared');
  dropOldRefs(root, 'refs/avec/');
  assert.equal(sh(root, 'for-each-ref', 'refs/avec/'), '', 'and that Avec’s refs in the project are gone');
});
