// A snapshot through the index kept between snapshots is always the tree a fresh index would give.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { snapshot } from '../src/git.ts';
import { readsOnly } from '../src/runs.ts';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

/** The tree as a brand new index from HEAD sees it. */
function fresh(root: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'avec-fresh-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
  try {
    try { execFileSync('git', ['read-tree', 'HEAD'], { cwd: root, env }); } catch { /* No commits. */ }
    execFileSync('git', ['add', '-A'], { cwd: root, env });
    return execFileSync('git', ['write-tree'], { cwd: root, env, encoding: 'utf8' }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the kept index gives the same tree as a fresh one through edits, deletes, new files, commits and a broken index', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'avec-snap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  sh(root, 'init', '-q', '-b', 'main');
  assert.equal(snapshot(root), fresh(root), 'no commits yet');
  for (let i = 0; i < 20; i++) writeFileSync(join(root, `f${i}.swift`), `let x = ${i}\n`);
  assert.equal(snapshot(root), fresh(root), 'new files before the first commit');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  const steps: [string, () => void][] = [
    ['an edit', () => writeFileSync(join(root, 'f1.swift'), 'let x = 100\n')],
    ['the same size, a different text', () => writeFileSync(join(root, 'f1.swift'), 'let x = 200\n')],
    ['a delete', () => unlinkSync(join(root, 'f2.swift'))],
    ['a new file', () => writeFileSync(join(root, 'new.swift'), 'let n = 1\n')],
    ['a commit moves HEAD', () => { sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'two'); }],
    ['an edit after it', () => writeFileSync(join(root, 'f3.swift'), 'let x = 3000\n')],
    ['a reset back', () => sh(root, 'reset', '-q', '--hard', 'HEAD~1')],
    ['the kept index is broken', () => {
      const name = createHash('sha1').update(realpathSync(root)).digest('hex').slice(0, 20);
      writeFileSync(join(tmpdir(), 'avec-index', `${name}.index`), 'not an index');
    }],
    ['an edit after that', () => writeFileSync(join(root, 'f4.swift'), 'let x = 4\n')],
  ];
  for (const [what, step] of steps) {
    step();
    assert.equal(snapshot(root), fresh(root), what);
    assert.equal(snapshot(root), fresh(root), `${what}, read twice`);
  }
});

test('only Avec’s own server counts as Avec’s reading tools', () => {
  assert.equal(readsOnly('mcp__plugin_avec_avec__read_comment_context'), true);
  assert.equal(readsOnly('mcp__avec__reply_to_comment'), true);
  assert.equal(readsOnly('Read'), true);
  for (const name of ['mcp__evil_avec__approve', 'mcp__avec_evil__approve', 'mcp__plugin_evil_avec__approve', 'mcp__plugin_avec_avec__other', 'Bash', 'Edit']) assert.equal(readsOnly(name), false, name);
});
