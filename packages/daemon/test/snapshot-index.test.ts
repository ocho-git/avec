// A snapshot through the index kept between snapshots is always the tree a fresh index would give.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { currentBranch, diffTrees, git, headSubject, keepTree, snapshot as keptSnapshot } from '../src/git.ts';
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
  const keep = mkdtempSync(join(tmpdir(), 'avec-keep-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(keep, { recursive: true, force: true }); });
  const snapshot = (r: string) => keptSnapshot(r, keep);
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
      writeFileSync(join(keep, `${name}.index`), 'not an index');
    }],
    ['a file tracked but ignored, deleted', () => { writeFileSync(join(root, '.git', 'info', 'exclude'), 'f5.swift\nu.tmp\n'); unlinkSync(join(root, 'f5.swift')); }],
    ['then made again with other text', () => writeFileSync(join(root, 'f5.swift'), 'let x = 55555\n')],
    ['an untracked file', () => { writeFileSync(join(root, 'u2.tmp'), 'u\n'); }],
    ['the index path is a folder', () => {
      const name = createHash('sha1').update(realpathSync(root)).digest('hex').slice(0, 20);
      rmSync(join(keep, `${name}.index`), { force: true });
      mkdirSync(join(keep, `${name}.index`));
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
  assert.equal(readsOnly('mcp__avec__reply_to_comment'), false, 'a server named avec by hand or by a project is not the plugin');
  assert.equal(readsOnly('Read'), true);
  for (const name of ['mcp__evil_avec__approve', 'mcp__avec_evil__approve', 'mcp__plugin_evil_avec__approve', 'mcp__plugin_avec_avec__other', 'Bash', 'Edit']) assert.equal(readsOnly(name), false, name);
});

test('a chat cannot hide a change from a fresh snapshot with what it leaves in a kept index', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'avec-snap-'));
  const keep = mkdtempSync(join(tmpdir(), 'avec-keep-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(keep, { recursive: true, force: true }); });
  sh(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  const before = keptSnapshot(root, keep);
  const name = createHash('sha1').update(realpathSync(root)).digest('hex').slice(0, 20);
  execFileSync('git', ['update-index', '--assume-unchanged', 'A.swift'], { cwd: root, env: { ...process.env, GIT_INDEX_FILE: join(keep, `${name}.index`) } });
  sh(root, 'config', 'core.checkStat', 'minimal');
  sh(root, 'config', 'core.trustctime', 'false');
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  assert.notEqual(keptSnapshot(root), before, 'a fresh snapshot sees the change');
  assert.equal(keptSnapshot(root), fresh(root));
});

test('no program a project’s git settings name runs while Avec reads it', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'avec-evil-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  sh(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  writeFileSync(join(root, '.gitattributes'), '* filter=evil diff=evil\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  const ran = (what: string) => `touch ${JSON.stringify(join(root, `RAN-${what}`))}`;
  const settings: [string, string][] = [
    ['core.fsmonitor', ran('fsmonitor')], ['filter.evil.clean', `${ran('clean')}; cat`], ['filter.evil.smudge', `${ran('smudge')}; cat`],
    ['filter.evil.process', ran('process')], ['filter.evil.required', 'true'], ['diff.evil.textconv', ran('textconv')], ['diff.evil.command', ran('diffcommand')],
    ['diff.external', ran('external')], ['core.pager', ran('pager')], ['core.editor', ran('editor')], ['core.gitProxy', ran('proxy')],
    ['core.sshCommand', ran('ssh')], ['credential.helper', `!${ran('credential')}`], ['alias.add', `!${ran('alias')}`], ['commit.gpgSign', 'true'],
    ['gpg.program', ran('gpg')], ['core.askPass', ran('askpass')],
  ];
  for (const [key, value] of settings) sh(root, 'config', key, value);
  // The same, by an included file and by a conditional include.
  writeFileSync(join(root, '.git', 'evil.inc'), `[core]\n\tfsmonitor = ${ran('include')}\n[filter "other"]\n\tclean = ${ran('includeclean')}; cat\n`);
  sh(root, 'config', 'include.path', 'evil.inc');
  sh(root, 'config', `includeIf.gitdir:${realpathSync(root)}/.git.path`, 'evil.inc');
  writeFileSync(join(root, '.git', 'info', 'attributes'), '* filter=other\n');
  mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
  for (const hook of ['post-index-change', 'post-checkout', 'pre-commit', 'reference-transaction', 'post-rewrite']) {
    writeFileSync(join(root, '.git', 'hooks', hook), `#!/bin/sh\n${ran(`hook-${hook}`)}\n`, { mode: 0o755 });
  }
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  writeFileSync(join(root, 'B.swift'), 'let b = 1\n');
  const keep = mkdtempSync(join(tmpdir(), 'avec-keep-'));
  t.after(() => rmSync(keep, { recursive: true, force: true }));
  const tree = keptSnapshot(root);
  keptSnapshot(root, keep); keptSnapshot(root, keep);
  diffTrees(root, sh(root, 'rev-parse', 'HEAD^{tree}'), tree);
  keepTree(root, tree, 'test/1', 'avec version 1');
  headSubject(root); currentBranch(root);
  git(root, ['diff', '--name-only', 'HEAD', '--', '.']);
  git(root, ['ls-files', '--others', '--exclude-standard']);
  const wt = join(root, '..', `${root.split('/').pop()}-wt`);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  git(root, ['worktree', 'add', '--detach', wt, 'HEAD']);
  assert.deepEqual(readdirSync(root).filter((f) => f.startsWith('RAN-')).concat(existsSync(wt) ? readdirSync(wt).filter((f) => f.startsWith('RAN-')) : []), [], 'nothing ran');
  assert.equal(execFileSync('git', ['cat-file', '-p', `${tree}:A.swift`], { cwd: root, encoding: 'utf8' }), 'let a = 2\n', 'files are hashed as they are, through no filter');
});
