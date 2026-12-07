// Avec's repository for a project does not only grow: what no kept version or still reaches is cleared.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { avecGit, avecRepoFor, keepTree, snapshot, tidyAvecRepo } from '../src/git.ts';

const du = (dir: string) => Number.parseInt(execFileSync('/usr/bin/du', ['-sk', dir], { encoding: 'utf8' }), 10) * 1024;

test('twenty snapshots of a 10 MB file: after a tidy only the kept versions and the still’s tree take room', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avec-tidy-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  const trees: string[] = [];
  for (let i = 0; i < 20; i++) {
    writeFileSync(join(root, 'Big.bin'), randomBytes(10_000_000));
    trees.push(snapshot(root, i % 2 === 0 ? true : undefined));
    keepTree(root, trees[i]!, `lane_x/${i + 1}`, `avec version ${i + 1}`);
  }
  const repo = avecRepoFor(root);
  const before = du(repo);
  assert.ok(before > 190_000_000, `grows as it goes: ${before}`);
  // The last two versions kept, and a still drawn from version five.
  const keep = (ref: string) => /\/(19|20)$/.test(ref);
  const { dropped } = await tidyAvecRepo(root, keep, [trees[4]!], 'now');
  assert.equal(dropped, 18);
  const after = du(repo);
  assert.ok(after < 35_000_000, `three files of 10 MB left: ${after}`);
  for (const i of [4, 18, 19]) assert.equal(avecGit(root, ['cat-file', '-t', `${trees[i]}:Big.bin`]).trim(), 'blob', `tree ${i + 1} is whole`);
  assert.throws(() => avecGit(root, ['cat-file', '-t', `${trees[0]}:Big.bin`]), 'an old version’s files are gone');
  assert.match(avecGit(root, ['for-each-ref', '--format=%(refname)', 'refs/avec/']), new RegExp(`refs/avec/trees/${trees[4]}`));
  // A second tidy with the still gone drops its ref too.
  await tidyAvecRepo(root, keep, [], 'now');
  assert.doesNotMatch(avecGit(root, ['for-each-ref', '--format=%(refname)', 'refs/avec/']), /trees/);
});

test('a hint snapshot after a clear does not lean on what the clear removed', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avec-tidy-hint-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(root, 'A.swift'), old, old);
  const first = snapshot(root, true);
  // Nothing keeps it: the clear removes the file's object, which the hint remembers.
  await tidyAvecRepo(root, () => false, [], 'now');
  assert.throws(() => avecGit(root, ['cat-file', '-t', `${first}:A.swift`]));
  assert.equal(snapshot(root, true), first, 'hashed again, not taken from memory');
  assert.equal(avecGit(root, ['cat-file', 'blob', `${first}:A.swift`]), 'let a = 1\n');
});
