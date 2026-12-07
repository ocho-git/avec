// How far a checkout is from its own copy of the default branch (git.ts `baseDistance`), read from the project's
// refs and objects: commits ahead and behind, and files that differ including edits not committed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { baseDistance, snapshot } from '../src/git.ts';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
function repo(t: { after: (f: () => void) => void }, branch = 'main'): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avec-distance-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  sh(root, 'init', '-q', '-b', branch);
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  return root;
}
const commit = (root: string, file: string, text: string) => { writeFileSync(join(root, file), text); sh(root, 'add', '-A'); sh(root, 'commit', '-qm', file); };

test('a branch is ahead and behind its own main, and counts the files it changed, edits not committed too', async (t) => {
  const root = repo(t);
  sh(root, 'checkout', '-q', '-b', 'anna/port');
  commit(root, 'B.swift', 'let b = 1\n');
  commit(root, 'C.swift', 'let c = 1\n');
  sh(root, 'checkout', '-q', 'main');
  commit(root, 'D.swift', 'let d = 1\n');
  sh(root, 'checkout', '-q', 'anna/port');
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  const at = (await baseDistance(root, snapshot(root)))!;
  assert.deepEqual({ ...at, commit: undefined, head: undefined }, { branch: 'main', commit: undefined, head: undefined, ahead: 2, behind: 1, files: 3 });
  assert.equal(at.head, sh(root, 'rev-parse', 'HEAD'));
  assert.equal(at.commit, sh(root, 'rev-parse', 'main'));
});

test('main itself is level with main; master stands in for main; no default branch says nothing', async (t) => {
  const root = repo(t);
  assert.deepEqual({ ...(await baseDistance(root, snapshot(root)))!, commit: '', head: '' }, { branch: 'main', commit: '', head: '', ahead: 0, behind: 0, files: 0 });
  const old = repo(t, 'master');
  assert.equal((await baseDistance(old, snapshot(old)))?.branch, 'master');
  const odd = repo(t, 'develop');
  assert.equal(await baseDistance(odd, snapshot(odd)), undefined);
});

test('a clone that only has origin/main measures against it', async (t) => {
  const origin = repo(t);
  const clone = realpathSync(mkdtempSync(join(tmpdir(), 'avec-distance-clone-')));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  sh(clone, 'clone', '-q', origin, '.');
  sh(clone, 'checkout', '-q', '-b', 'feature');
  sh(clone, 'branch', '-q', '-D', 'main');
  commit(clone, 'E.swift', 'let e = 1\n');
  assert.deepEqual({ ...(await baseDistance(clone, snapshot(clone)))!, commit: '', head: '' }, { branch: 'main', commit: '', head: '', ahead: 1, behind: 0, files: 1 });
});

test('the room’s base commit wins over a stale own main when this Mac has it, and says so; one it lacks falls back', async (t) => {
  const root = repo(t);
  const stale = sh(root, 'rev-parse', 'main');
  // The base checkout (another Mac's, say) moved main on by two commits; this Mac's own main was left behind.
  commit(root, 'B.swift', 'let b = 1\n');
  commit(root, 'C.swift', 'let c = 1\n');
  const theirs = sh(root, 'rev-parse', 'HEAD');
  sh(root, 'branch', '-q', '-f', 'feature', 'HEAD');
  sh(root, 'checkout', '-q', 'feature');
  sh(root, 'branch', '-q', '-f', 'main', stale);
  commit(root, 'D.swift', 'let d = 1\n');
  const tree = snapshot(root);
  const own = (await baseDistance(root, tree))!;
  assert.deepEqual([own.ahead, own.behind, own.against], [3, 0, undefined], 'against its own stale main');
  const room = (await baseDistance(root, tree, { branch: 'main', commit: theirs }))!;
  assert.deepEqual([room.ahead, room.behind, room.commit, room.against], [1, 0, theirs, 'room'], 'against the base the room picked');
  const missing = (await baseDistance(root, tree, { branch: 'main', commit: 'e'.repeat(40) }))!;
  assert.deepEqual([missing.commit, missing.against], [stale, undefined], 'a commit this Mac does not have: its own main');
  const odd = (await baseDistance(root, tree, { branch: 'develop', commit: theirs }))!;
  assert.equal(odd.against, undefined, 'only a default branch counts');
});

test('a ref that is a FIFO, a link to a device or too large is no ref: nothing hangs or fills memory', async (t) => {
  const root = repo(t);
  sh(root, 'checkout', '-q', '-b', 'feature');
  const refs = join(root, '.git', 'refs', 'heads');
  rmSync(join(refs, 'main'));
  execFileSync('mkfifo', [join(refs, 'main')]);
  symlinkSync('/dev/zero', join(refs, 'master'));
  writeFileSync(join(refs, 'trunk'), 'a'.repeat(5000));
  const started = Date.now();
  assert.equal(await baseDistance(root, snapshot(root)), undefined);
  assert.ok(Date.now() - started < 5000);
  // HEAD itself as a FIFO: no commit, said at once.
  rmSync(join(root, '.git', 'HEAD'));
  execFileSync('mkfifo', [join(root, '.git', 'HEAD')]);
  assert.equal(await baseDistance(root, 'x'), undefined);
});

test('a version of the same HEAD and tree is not measured twice', async (t) => {
  const root = repo(t);
  sh(root, 'checkout', '-q', '-b', 'feature');
  commit(root, 'B.swift', 'let b = 1\n');
  const tree = snapshot(root);
  const first = await baseDistance(root, tree);
  // Its objects gone: git could not measure it again, so an answer is the one kept.
  rmSync(join(root, '.git', 'objects'), { recursive: true, force: true });
  assert.deepEqual(await baseDistance(root, tree), first);
});

test('refs only in packed-refs are read, and read again once it changes', async (t) => {
  const root = repo(t);
  sh(root, 'checkout', '-q', '-b', 'feature');
  commit(root, 'B.swift', 'let b = 1\n');
  sh(root, 'pack-refs', '--all');
  assert.equal((await baseDistance(root, snapshot(root)))?.ahead, 1, 'main only in packed-refs');
  // main moves on, packed again: the new commit, not the one read before.
  sh(root, 'checkout', '-q', 'main');
  commit(root, 'C.swift', 'let c = 1\n');
  sh(root, 'checkout', '-q', 'feature');
  sh(root, 'pack-refs', '--all');
  const at = (await baseDistance(root, snapshot(root)))!;
  assert.deepEqual([at.ahead, at.behind, at.commit], [1, 1, sh(root, 'rev-parse', 'main')]);
});

test('a branch squashed into main is still ahead, and landed: every file it changed reads the same there', async (t) => {
  const root = repo(t);
  sh(root, 'checkout', '-q', '-b', 'anna/port');
  commit(root, 'B.swift', 'let b = 1\n');
  commit(root, 'B.swift', 'let b = 2\n');
  sh(root, 'checkout', '-q', 'main');
  assert.equal((await baseDistance(root, snapshot(root), undefined))?.landed, undefined, 'main itself: nothing of its own');
  sh(root, 'merge', '-q', '--squash', 'anna/port'); sh(root, 'commit', '-qm', 'Port (squashed)');
  commit(root, 'D.swift', 'let d = 1\n'); // main moves on past the squash
  sh(root, 'checkout', '-q', 'anna/port');
  const at = (await baseDistance(root, snapshot(root)))!;
  assert.deepEqual([at.ahead, at.files, at.landed], [2, 1, true]);
  // A change of hers main does not have: not landed.
  writeFileSync(join(root, 'B.swift'), 'let b = 3\n');
  const edited = (await baseDistance(root, snapshot(root)))!;
  assert.equal(edited.landed, undefined);
});

test('Avec’s own ignore file, added and never committed, is not counted; one the project has and changes is', async (t) => {
  const root = repo(t);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(root, '.avec'));
  writeFileSync(join(root, '.avec/.gitignore'), 'context/\n');
  assert.equal((await baseDistance(root, snapshot(root)))!.files, 0);
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  assert.equal((await baseDistance(root, snapshot(root)))!.files, 1);
  sh(root, 'checkout', '-q', '--', 'A.swift');
  commit(root, '.avec/.gitignore', 'context/\n');
  writeFileSync(join(root, '.avec/.gitignore'), 'context/\nmore/\n');
  assert.equal((await baseDistance(root, snapshot(root)))!.files, 1);
});
