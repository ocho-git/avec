// A pick can be taken back: `avec picks` lists it, and restore puts its files back, refusing a file changed since.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PickRefused, addAvecWorktree, commitOf, listPicks, pickIntoWorkTree, pickUndoable, removeAvecWorktree, restorePick, snapshot } from '../src/git.ts';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

test('a pick is listed and taken back; a file changed since it is never written over', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avec-restore-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  sh(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  writeFileSync(join(root, 'B.swift'), 'let b = 1\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  const from = snapshot(root);
  const wt = join(realpathSync(tmpdir()), `avec-take-${process.pid}`);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  addAvecWorktree(root, wt, commitOf(root, from, 'a take'));
  writeFileSync(join(wt, 'A.swift'), 'let a = 2\n');
  writeFileSync(join(wt, 'N.swift'), 'let n = 2\n');
  const to = snapshot(wt);
  removeAvecWorktree(root, wt);
  writeFileSync(join(root, 'Mine.swift'), 'mine\n');
  await pickIntoWorkTree(root, from, to);
  const [pick] = await listPicks(root);
  assert.deepEqual(pick?.files, ['A.swift', 'N.swift']);
  assert.equal(await pickUndoable(root, pick!.time), undefined, 'the canvas offers Undo while nothing it would overwrite changed');
  writeFileSync(join(root, 'Mine.swift'), 'mine, edited\n');
  assert.equal(await pickUndoable(root, pick!.time), undefined, 'an edit to a file the pick never touched leaves Undo offered');
  writeFileSync(join(root, 'Mine.swift'), 'mine\n');
  // Changed since: refused, nothing written.
  writeFileSync(join(root, 'A.swift'), 'let a = 3\n');
  assert.equal(await pickUndoable(root, pick!.time), 'A.swift changed since the pick.');
  await assert.rejects(restorePick(root, pick!.time), (e: Error) => e instanceof PickRefused && /A\.swift/.test(e.message));
  assert.ok(existsSync(join(root, 'N.swift')));
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  await restorePick(root, pick!.time);
  assert.equal(readFileSync(join(root, 'A.swift'), 'utf8'), 'let a = 1\n');
  assert.ok(!existsSync(join(root, 'N.swift')));
  assert.equal(readFileSync(join(root, 'Mine.swift'), 'utf8'), 'mine\n', 'files the pick never touched stay');
  assert.match((await pickUndoable(root, pick!.time))!, /changed since the pick/, 'once taken back, Undo is no longer offered');
  assert.equal(await pickUndoable(root, 12345), 'Avec no longer keeps what was there before that pick.');
  await assert.rejects(restorePick(root, 12345), PickRefused);
});
