// Repository formats and names Avec reads from a project's files: sha256 and reftable repositories work, a branch
// name git would refuse is no branch, and Avec's own repository is put back before every command, a take's too.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PickRefused, addAvecWorktree, avecGit, pickIntoWorkTree, avecRepoFor, commitOf, currentBranch, diffTrees, dropOldRefs, headOf, headSubject, removeAvecWorktree, snapshot, snapshotAsync } from '../src/git.ts';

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
  const taken = snapshot(wt);
  plant(avec);
  await pickIntoWorkTree(root, tree, taken);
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
  await pickIntoWorkTree(root, from, old);
  assert.equal(readFileSync(join(root, 'A.swift'), 'utf8'), 'let a = 9\n', 'picked');
  removeAvecWorktree(root, wt);
  assert.ok(!existsSync(wt), 'its folder is cleared');
  dropOldRefs(root, 'refs/avec/');
  assert.equal(sh(root, 'for-each-ref', 'refs/avec/'), '', 'and that Avec’s refs in the project are gone');
});

/** A project, and a take of it made in a worktree of Avec's repository by `change`: the trees it started at and ended at. */
function takeOf(t: { after: (f: () => void) => void }, root: string, change: (wt: string) => void): { from: string; to: string } {
  const from = snapshot(root);
  const wt = join(realpathSync(tmpdir()), `avec-pick-${process.pid}-${Math.random().toString(36).slice(2)}`);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  addAvecWorktree(root, wt, commitOf(root, from, 'a take'));
  change(wt);
  const to = snapshot(wt);
  removeAvecWorktree(root, wt);
  return { from, to };
}

test('a pick never replaces a file that is in no version: the owner’s ignored .env stays, and nothing is written', async (t) => {
  const root = repo(t);
  writeFileSync(join(root, '.gitignore'), '.env\nSecrets.xcconfig\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'ignore');
  writeFileSync(join(root, '.env'), 'REAL=1\n');
  writeFileSync(join(root, 'Secrets.xcconfig'), 'KEY = real\n');
  const { from, to } = takeOf(t, root, (wt) => {
    writeFileSync(join(wt, '.gitignore'), '');
    writeFileSync(join(wt, '.env'), 'TAKE=1\n');
    writeFileSync(join(wt, 'Secrets.xcconfig'), 'KEY = take\n');
    writeFileSync(join(wt, 'A.swift'), 'let a = 5\n');
  });
  await assert.rejects(pickIntoWorkTree(root, from, to), (e: Error) => e instanceof PickRefused && /in no version: .*\.env/.test(e.message) && /Secrets\.xcconfig/.test(e.message));
  assert.equal(readFileSync(join(root, '.env'), 'utf8'), 'REAL=1\n');
  assert.equal(readFileSync(join(root, 'Secrets.xcconfig'), 'utf8'), 'KEY = real\n');
  assert.equal(readFileSync(join(root, 'A.swift'), 'utf8'), 'let a = 1\n', 'all or nothing');
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), '.env\nSecrets.xcconfig\n');
});

test('a pick that turns a folder into a file, or meets a file changed since, is refused before anything is written', async (t) => {
  const root = repo(t);
  mkdirSync(join(root, 'Dir'));
  writeFileSync(join(root, 'Dir', 'a.swift'), 'let a = 1\n');
  writeFileSync(join(root, 'B.swift'), 'one\ntwo\nthree\nfour\nfive\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'dir');
  const { from, to } = takeOf(t, root, (wt) => {
    rmSync(join(wt, 'Dir'), { recursive: true });
    writeFileSync(join(wt, 'Dir'), 'now a file\n');
    writeFileSync(join(wt, 'A.swift'), 'let a = 6\n');
  });
  await assert.rejects(pickIntoWorkTree(root, from, to), (e: Error) => e instanceof PickRefused && /folder into a file.*Dir/.test(e.message));
  assert.equal(readFileSync(join(root, 'Dir', 'a.swift'), 'utf8'), 'let a = 1\n');
  assert.equal(readFileSync(join(root, 'A.swift'), 'utf8'), 'let a = 1\n');
  // Edits on both sides: brought in where they merge cleanly, refused where they clash.
  const two = takeOf(t, root, (wt) => writeFileSync(join(wt, 'B.swift'), 'one\ntwo\nthree\nfour\nFIVE\n'));
  writeFileSync(join(root, 'B.swift'), 'ONE\ntwo\nthree\nfour\nfive\n');
  await pickIntoWorkTree(root, two.from, two.to);
  assert.equal(readFileSync(join(root, 'B.swift'), 'utf8'), 'ONE\ntwo\nthree\nfour\nFIVE\n');
  const three = takeOf(t, root, (wt) => writeFileSync(join(wt, 'B.swift'), 'take\n'));
  writeFileSync(join(root, 'B.swift'), 'mine\n');
  await assert.rejects(pickIntoWorkTree(root, three.from, three.to), /changed in the project since the takes started: B\.swift/);
  assert.equal(readFileSync(join(root, 'B.swift'), 'utf8'), 'mine\n');
});

test('a pick that fails part way puts back every file it wrote, and what it replaced is kept as a version', async (t) => {
  const root = repo(t);
  writeFileSync(join(root, 'B.swift'), 'let b = 1\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'b');
  const { from, to } = takeOf(t, root, (wt) => {
    writeFileSync(join(wt, 'A.swift'), 'let a = 7\n');
    writeFileSync(join(wt, 'B.swift'), 'let b = 7\n');
    writeFileSync(join(wt, 'C.swift'), 'let c = 7\n');
  });
  let writes = 0;
  await assert.rejects(pickIntoWorkTree(root, from, to, { afterWrite: () => { if (++writes === 2) throw new Error('the disk is full'); } }), /the disk is full/);
  assert.equal(readFileSync(join(root, 'A.swift'), 'utf8'), 'let a = 1\n');
  assert.equal(readFileSync(join(root, 'B.swift'), 'utf8'), 'let b = 1\n');
  assert.ok(!existsSync(join(root, 'C.swift')));
  const { saved } = await pickIntoWorkTree(root, from, to);
  assert.equal(readFileSync(join(root, 'C.swift'), 'utf8'), 'let c = 7\n');
  assert.equal(avecGit(root, ['cat-file', 'blob', `${saved}:A.swift`]), 'let a = 1\n', 'the working copy before the pick is kept');
});
