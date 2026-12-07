// How far a checkout is from its own copy of the default branch (git.ts `baseDistance`), read from the project's
// refs and objects: commits ahead and behind, and files that differ including edits not committed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

test('a branch is ahead and behind its own main, and counts the files it changed, edits not committed too', (t) => {
  const root = repo(t);
  sh(root, 'checkout', '-q', '-b', 'anna/port');
  commit(root, 'B.swift', 'let b = 1\n');
  commit(root, 'C.swift', 'let c = 1\n');
  sh(root, 'checkout', '-q', 'main');
  commit(root, 'D.swift', 'let d = 1\n');
  sh(root, 'checkout', '-q', 'anna/port');
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  const at = baseDistance(root, snapshot(root))!;
  assert.deepEqual({ ...at, commit: undefined }, { branch: 'main', commit: undefined, ahead: 2, behind: 1, files: 3 });
  assert.equal(at.commit, sh(root, 'rev-parse', 'main'));
});

test('main itself is level with main; master stands in for main; no default branch says nothing', (t) => {
  const root = repo(t);
  assert.deepEqual({ ...baseDistance(root, snapshot(root))!, commit: '' }, { branch: 'main', commit: '', ahead: 0, behind: 0, files: 0 });
  const old = repo(t, 'master');
  assert.equal(baseDistance(old, snapshot(old))?.branch, 'master');
  const odd = repo(t, 'develop');
  assert.equal(baseDistance(odd, snapshot(odd)), undefined);
});

test('a clone that only has origin/main measures against it', (t) => {
  const origin = repo(t);
  const clone = realpathSync(mkdtempSync(join(tmpdir(), 'avec-distance-clone-')));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  sh(clone, 'clone', '-q', origin, '.');
  sh(clone, 'checkout', '-q', '-b', 'feature');
  sh(clone, 'branch', '-q', '-D', 'main');
  commit(clone, 'E.swift', 'let e = 1\n');
  assert.deepEqual({ ...baseDistance(clone, snapshot(clone))!, commit: '' }, { branch: 'main', commit: '', ahead: 1, behind: 0, files: 1 });
});
