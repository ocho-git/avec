// A snapshot is the disk byte for byte, and the hint kept between snapshots always gives the tree a full read gives.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addAvecWorktree, avecGit, commitOf, currentBranch, diffTrees, headSubject, keepTree, removeAvecWorktree, snapshot as keptSnapshot, snapshotAsync, useKnownCheckouts } from '../src/git.ts';
import { sameBuildInputs } from '../src/build-inputs.ts';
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
    ['every file older than the hint, then one edited to the same size with its time put back', () => {
      const old = new Date(Date.now() - 60_000);
      for (const f of readdirSync(root)) if (f !== '.git') utimesSync(join(root, f), old, old);
      keptSnapshot(root, keep);
      writeFileSync(join(root, 'f1.swift'), 'let x = 300\n');
      utimesSync(join(root, 'f1.swift'), old, old);
    }],
    ['a file tracked but ignored, deleted', () => { writeFileSync(join(root, '.gitignore'), 'f5.swift\nu.tmp\n'); unlinkSync(join(root, 'f5.swift')); }],
    ['then made again with other text', () => writeFileSync(join(root, 'f5.swift'), 'let x = 55555\n')],
    ['an untracked file', () => { writeFileSync(join(root, 'u2.tmp'), 'u\n'); }],
    ['an edit after that', () => writeFileSync(join(root, 'f4.swift'), 'let x = 4\n')],
  ];
  for (const [what, step] of steps) {
    step();
    assert.equal(snapshot(root), fresh(root), what);
    assert.equal(snapshot(root), fresh(root), `${what}, read twice`);
    assert.equal(keptSnapshot(root), fresh(root), `${what}, afresh`);
  }
});

test('only Avec’s own server counts as Avec’s reading tools', () => {
  assert.equal(readsOnly('mcp__plugin_avec_avec__read_comment_context'), true);
  assert.equal(readsOnly('mcp__avec__reply_to_comment'), false, 'a server named avec by hand or by a project is not the plugin');
  assert.equal(readsOnly('Read'), true);
  for (const name of ['mcp__evil_avec__approve', 'mcp__avec_evil__approve', 'mcp__plugin_evil_avec__approve', 'mcp__plugin_avec_avec__other', 'Bash', 'Edit']) assert.equal(readsOnly(name), false, name);
});

/**
 * The tree of the folder as a plain walk of the disk sees it, hashed here without git: every file but `.git` and the
 * names `ignored` lists (by exact name, a `dir/` folder or a `*.ext`), repositories inside walked like any folder, and
 * the folders `skip` names left out.
 */
function plainTree(dir: string, ignored: string[] = [], skip: string[] = [], at = ''): string | undefined {
  const objects: Buffer[] = [];
  const entries: { name: string; mode: string; oid: string }[] = [];
  const hash = (type: string, body: Buffer) => createHash('sha1').update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body])).digest('hex');
  const hidden = (name: string, folder: boolean) => ignored.some((p) => p === name || (folder && p === `${name}/`) || (p.startsWith('*.') && name.endsWith(p.slice(1))));
  for (const name of readdirSync(dir)) {
    if (name === '.git') continue;
    const path = join(dir, name), rel = at ? `${at}/${name}` : name;
    const stat = lstatSync(path);
    if (hidden(name, stat.isDirectory()) || skip.includes(rel)) continue;
    if (stat.isSymbolicLink()) entries.push({ name, mode: '120000', oid: hash('blob', Buffer.from(readlinkSync(path))) });
    else if (stat.isDirectory()) { const oid = plainTree(path, ignored, skip, rel); if (oid) entries.push({ name, mode: '40000', oid }); }
    else entries.push({ name, mode: stat.mode & 0o100 ? '100755' : '100644', oid: hash('blob', readFileSync(path)) });
  }
  void objects;
  if (!entries.length) return at ? undefined : '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  entries.sort((a, b) => { const x = a.mode === '40000' ? `${a.name}/` : a.name, y = b.mode === '40000' ? `${b.name}/` : b.name; return x < y ? -1 : x > y ? 1 : 0; });
  return hash('tree', Buffer.concat(entries.flatMap((e) => [Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.oid, 'hex')])));
}

/** Sets environment variables for the length of `run`, as if the daemon had been started with them. */
async function withEnv<T>(vars: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await run(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

test('no program a project’s git settings name runs while Avec reads it, and every snapshot is the disk as it is', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'avec-evil-'));
  const away = mkdtempSync(join(tmpdir(), 'avec-away-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(away, { recursive: true, force: true }); });
  const ran = (what: string) => `touch ${JSON.stringify(join(root, `RAN-${what}`))}`;
  sh(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  mkdirSync(join(root, 'Sources'));
  writeFileSync(join(root, 'Sources', 'B.swift'), 'let b = 1\n');
  writeFileSync(join(root, 'Sources', 'Old.swift'), 'let old = 1\n');
  writeFileSync(join(root, 'run.sh'), 'echo\n'); chmodSync(join(root, 'run.sh'), 0o755);
  writeFileSync(join(root, '.gitignore'), 'Generated/\n');
  writeFileSync(join(root, '.gitattributes'), '* filter=evil diff=evil\n*.swift filter=x=y\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  const first = sh(root, 'rev-parse', 'HEAD');
  // A subfolder's tree from the first commit, gone from the object store: anything that needs it would fetch it.
  unlinkSync(join(root, 'Sources', 'Old.swift'));
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'two');
  const oldSources = sh(root, 'rev-parse', `${first}:Sources`);
  rmSync(join(root, '.git', 'objects', oldSources.slice(0, 2), oldSources.slice(2)));
  // A submodule whose own settings define a filter its own attributes name.
  const sub = join(root, 'Deps', 'Lib');
  mkdirSync(sub, { recursive: true });
  sh(sub, 'init', '-q', '-b', 'main');
  writeFileSync(join(sub, 'lib.swift'), 'let lib = 1\n');
  sh(sub, 'add', '-A'); sh(sub, 'commit', '-qm', 'lib');
  sh(root, 'update-index', '--add', '--cacheinfo', `160000,${sh(sub, 'rev-parse', 'HEAD')},Deps/Lib`);
  sh(root, 'commit', '-qm', 'three');
  writeFileSync(join(sub, '.gitattributes'), '* filter=subf\n');
  sh(sub, 'config', 'filter.subf.clean', `${ran('subfilter')}; cat`);
  sh(sub, 'config', 'filter.subf.process', ran('subprocess'));
  sh(sub, 'config', 'core.fsmonitor', ran('subfsmonitor'));
  writeFileSync(join(sub, 'lib.swift'), 'let lib = 2\n');
  // HEAD signed, for a signature check to run on.
  const commit = execFileSync('git', ['cat-file', 'commit', 'HEAD'], { cwd: root, encoding: 'utf8' });
  const signed = commit.replace(/^(committer .*)$/m, '$1\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQ==\n -----END PGP SIGNATURE-----');
  const signedId = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: root, input: signed, encoding: 'utf8' }).trim();
  sh(root, 'update-ref', 'refs/heads/main', signedId);
  const settings: [string, string][] = [
    ['core.fsmonitor', ran('fsmonitor')], ['filter.evil.clean', `${ran('clean')}; cat`], ['filter.evil.smudge', `${ran('smudge')}; cat`],
    ['filter.evil.process', ran('process')], ['filter.evil.required', 'true'], ['filter.x=y.clean', `${ran('eqfilter')}; cat`], ['filter.x=y.process', ran('eqprocess')],
    ['diff.evil.textconv', ran('textconv')], ['diff.evil.command', ran('diffcommand')],
    ['diff.external', ran('external')], ['core.pager', ran('pager')], ['core.editor', ran('editor')], ['core.gitProxy', ran('proxy')],
    ['core.sshCommand', ran('ssh')], ['credential.helper', `!${ran('credential')}`], ['alias.add', `!${ran('alias')}`], ['commit.gpgSign', 'true'],
    ['gpg.program', ran('gpg')], ['log.showSignature', 'true'], ['core.askPass', ran('askpass')],
    // A promisor remote to fetch a missing object from, by any protocol.
    ['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'],
    ['remote.origin.url', `ext::sh -c ${ran('ext').replace(/ /g, '% ')}`], ['remote.origin.uploadpack', `${ran('uploadpack')};`], ['protocol.file.allow', 'always'], ['protocol.ext.allow', 'always'],
    // Settings that would make a snapshot lie.
    ['core.sparseCheckout', 'true'], ['core.worktree', away], ['core.fileMode', 'false'], ['core.excludesFile', join(root, '.git', 'hide')],
  ];
  for (const [key, value] of settings) sh(root, 'config', key, value);
  writeFileSync(join(root, '.git', 'hide'), 'Hidden.swift\n');
  writeFileSync(join(root, '.git', 'info', 'sparse-checkout'), '/A.swift\n');
  writeFileSync(join(root, '.git', 'info', 'exclude'), 'Excluded.swift\n');
  writeFileSync(join(root, '.git', 'info', 'attributes'), '* filter=other\n');
  // The same by an included file and by a conditional include.
  writeFileSync(join(root, '.git', 'evil.inc'), `[core]\n\tfsmonitor = ${ran('include')}\n[filter "other"]\n\tclean = ${ran('includeclean')}; cat\n`);
  sh(root, 'config', 'include.path', 'evil.inc');
  sh(root, 'config', `includeIf.gitdir:${realpathSync(root)}/.git.path`, 'evil.inc');
  mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
  for (const hook of ['post-index-change', 'post-checkout', 'pre-commit', 'post-commit', 'reference-transaction', 'post-rewrite']) {
    writeFileSync(join(root, '.git', 'hooks', hook), `#!/bin/sh\n${ran(`hook-${hook}`)}\n`, { mode: 0o755 });
  }
  // A replacement for HEAD's tree, and alternates pointing elsewhere.
  const fake = execFileSync('git', ['mktree'], { cwd: root, input: '', encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  mkdirSync(join(root, '.git', 'refs', 'replace'), { recursive: true });
  writeFileSync(join(root, '.git', 'refs', 'replace', sh(root, '-c', 'core.fsmonitor=false', 'rev-parse', 'HEAD^{tree}')), `${fake}\n`);
  mkdirSync(join(away, 'objects'), { recursive: true });
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${join(away, 'objects')}\n`);
  // What the disk holds now: edits, new files the project's settings would hide, an exec bit, a generated file.
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  writeFileSync(join(root, 'Hidden.swift'), 'hidden\n');
  writeFileSync(join(root, 'Excluded.swift'), 'excluded\n');
  writeFileSync(join(root, 'Sources', 'B.swift'), 'let b = 2\n');
  writeFileSync(join(root, 'Sources', 'C.swift'), 'let c = 1\n');
  chmodSync(join(root, 'Sources', 'C.swift'), 0o755);
  mkdirSync(join(root, 'Generated'));
  writeFileSync(join(root, 'Generated', 'out.txt'), 'ignored\n');
  symlinkSync('A.swift', join(root, 'link.swift'));
  // A planted git first on the daemon's PATH, and git variables in its environment.
  const bin = mkdtempSync(join(tmpdir(), 'avec-bin-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${ran('planted-git')}\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
  const keep = mkdtempSync(join(tmpdir(), 'avec-keep-'));
  t.after(() => rmSync(keep, { recursive: true, force: true }));
  const wt = join(tmpdir(), `avec-take-${process.pid}-${Date.now()}`);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  const expected = plainTree(root, ['Generated/']);
  const firstTree = sh(root, '-c', 'core.fsmonitor=false', 'rev-parse', `${first}^{tree}`);
  rmSync(join(root, 'RAN-fsmonitor'), { force: true }); // Not Avec's: the test's own git read the project's settings.
  await withEnv({
    PATH: `${bin}:${process.env.PATH}`, GIT_DIR: join(away, 'nope'), GIT_WORK_TREE: away, GIT_INDEX_FILE: join(away, 'index'), GIT_CONFIG_PARAMETERS: `'core.fsmonitor=${ran('env-params')}'`,
    GIT_EXTERNAL_DIFF: ran('env-diff'), GIT_PAGER: ran('env-pager'), GIT_SSH_COMMAND: ran('env-ssh'), GIT_ASKPASS: ran('env-askpass'), GIT_CONFIG_GLOBAL: join(root, '.git', 'evil.inc'),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(away, 'objects'), GIT_REPLACE_REF_BASE: 'refs/replace/', HTTP_PROXY: 'http://127.0.0.1:9', NODE_OPTIONS: '',
  }, async () => {
    const tree = keptSnapshot(root);
    assert.equal(tree, expected, 'a fresh snapshot is the disk as it is: through no filter, sparse checkout, other worktree, file mode or ignore file of the project’s');
    assert.equal(keptSnapshot(root, keep), expected, 'the kept one too');
    assert.equal(keptSnapshot(root, keep), expected, 'the kept one, read again');
    assert.equal(keptSnapshot(root, true), expected, 'the kept one in Avec’s repository');
    assert.equal(await snapshotAsync(root), expected, 'off the event loop');
    assert.equal(avecGit(root, ['cat-file', 'blob', `${tree}:A.swift`]), 'let a = 2\n', 'files are hashed as they are');
    assert.equal(avecGit(root, ['cat-file', 'blob', `${tree}:Deps/Lib/lib.swift`]), 'let lib = 2\n', 'a submodule is read as the folder it is: a change inside it is a change');
    assert.throws(() => diffTrees(root, firstTree, tree), 'a missing object is not fetched: the diff fails');
    assert.deepEqual(diffTrees(root, tree, keptSnapshot(root)), [], 'trees Avec made diff without the project');
    assert.equal(headSubject(root), 'three', 'the subject is read from the commit, its signature checked by nothing');
    assert.equal(currentBranch(root), 'main');
    const ref = keepTree(root, tree, 'test/1', 'avec version 1');
    assert.match(avecGit(root, ['show-ref']), /refs\/avec\/test\/1/);
    sameBuildInputs(root, signedId, undefined);
    addAvecWorktree(root, wt, commitOf(root, tree, 'a take'));
    assert.equal(readFileSync(join(wt, 'A.swift'), 'utf8'), 'let a = 2\n', 'a take is checked out through no filter');
    assert.equal(keptSnapshot(wt), tree, 'and its snapshot is its tree');
    removeAvecWorktree(root, wt);
    void ref;
  });
  const found = readdirSync(root).filter((f) => f.startsWith('RAN-'));
  assert.deepEqual(found, [], 'nothing ran');
  assert.doesNotMatch(sh(root, '-c', 'core.fsmonitor=false', 'show-ref'), /refs\/avec/, 'nothing was written into the project’s repository');
});

test('a snapshot is the raw bytes: no attribute converts them, ignore files are always in it, an unreadable folder fails it, only a worktree Avec knows as a lane is left out', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avec-raw-')));
  t.after(() => { try { chmodSync(join(root, 'Locked'), 0o755); } catch { /* Not made. */ } rmSync(root, { recursive: true, force: true }); });
  sh(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  writeFileSync(join(root, 'crlf.txt'), 'a\nb\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  // Attributes that would convert what git reads: line endings, `$Id$`, another encoding.
  writeFileSync(join(root, '.gitattributes'), '*.txt text eol=crlf\n*.id ident\n*.enc working-tree-encoding=UTF-16\n*.swift text=auto\n');
  writeFileSync(join(root, 'crlf.txt'), 'a\r\nb\r\n');
  writeFileSync(join(root, 'x.id'), '$Id: 0123 $\n');
  writeFileSync(join(root, 'u.enc'), Buffer.from('not utf-16 at all\n'));
  writeFileSync(join(root, 'A.swift'), 'let a = 2\r\n');
  let tree = keptSnapshot(root);
  assert.equal(tree, plainTree(root), 'the disk byte for byte, whatever the attributes say');
  assert.equal(await snapshotAsync(root), tree);
  assert.equal(avecGit(root, ['cat-file', 'blob', `${tree}:crlf.txt`]), 'a\r\nb\r\n');
  assert.equal(avecGit(root, ['cat-file', 'blob', `${tree}:x.id`]), '$Id: 0123 $\n');

  // A folder whose `.git` names the project's own git folder is walked: only the project's list of its worktrees counts.
  mkdirSync(join(root, 'Mod'));
  writeFileSync(join(root, 'Mod', '.git'), 'gitdir: ../.git\n');
  writeFileSync(join(root, 'Mod', 'hidden.swift'), 'let h = 1\n');
  mkdirSync(join(root, 'Mod2'));
  writeFileSync(join(root, 'Mod2', '.git'), `gitdir: ${join(root, '.git', 'worktrees', 'nothing')}\n`);
  writeFileSync(join(root, 'Mod2', 'hidden.swift'), 'let h = 2\n');
  sh(root, 'worktree', 'add', '-q', '-b', 'other', join(root, 'Inner'));
  writeFileSync(join(root, 'Inner', 'theirs.swift'), 'let t = 1\n');
  // A listing planted in the project's git folder naming a folder Avec does not know as a lane.
  mkdirSync(join(root, 'Mod3'));
  writeFileSync(join(root, 'Mod3', '.git'), `gitdir: ${join(root, '.git', 'worktrees', 'x')}\n`);
  writeFileSync(join(root, 'Mod3', 'hidden.swift'), 'let h = 3\n');
  mkdirSync(join(root, '.git', 'worktrees', 'x'), { recursive: true });
  writeFileSync(join(root, '.git', 'worktrees', 'x', 'gitdir'), `${join(root, 'Mod3', '.git')}\n`);
  tree = keptSnapshot(root);
  assert.equal(tree, plainTree(root), 'no lane of Avec’s: every listed worktree, real or planted, is walked');
  useKnownCheckouts(() => new Set([join(root, 'Inner')]));
  t.after(() => useKnownCheckouts(() => new Set()));
  tree = keptSnapshot(root);
  assert.equal(tree, plainTree(root, [], ['Inner']), 'Mod, Mod2 and Mod3 are plain folders; the worktree Avec knows as a lane is a checkout of its own');
  assert.equal(await snapshotAsync(root), tree);

  // An unreadable folder fails the snapshot, as an unreadable file does.
  mkdirSync(join(root, 'Locked'));
  writeFileSync(join(root, 'Locked', 'secret.swift'), 'let s = 1\n');
  chmodSync(join(root, 'Locked'), 0o000);
  assert.throws(() => keptSnapshot(root), /EACCES|permission/i);
  await assert.rejects(snapshotAsync(root), /EACCES|permission/i);
  assert.throws(() => keptSnapshot(root, true), /EACCES|permission/i, 'the hint too');
  chmodSync(join(root, 'Locked'), 0o755);
  rmSync(join(root, 'Locked'), { recursive: true });

  // An untracked `.gitignore` of `*` hides new files, never itself: the snapshot changes when it appears.
  const before = keptSnapshot(root);
  writeFileSync(join(root, '.gitignore'), '*\n');
  writeFileSync(join(root, 'new.swift'), 'let n = 1\n');
  tree = keptSnapshot(root);
  assert.notEqual(tree, before);
  const names = avecGit(root, ['ls-tree', '-r', '--name-only', tree]).split('\n').filter(Boolean);
  assert.deepEqual(names.sort(), ['.gitattributes', '.gitignore', 'A.swift', 'crlf.txt'], 'HEAD’s files and both ignore files, nothing the `*` hides');
  // The same for a nested one.
  mkdirSync(join(root, 'Sub'));
  writeFileSync(join(root, '.gitignore'), 'Sub/*\n!Sub/.gitignore\n');
  writeFileSync(join(root, 'Sub', '.gitignore'), '*\n');
  assert.match(avecGit(root, ['ls-tree', '-r', '--name-only', keptSnapshot(root)]), /^Sub\/\.gitignore$/m);
});

test('odd names: a project path with a colon, and files named with a carriage return, a line feed, a tab or quotes', async (t) => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'avec-odd-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'my:project "one"');
  mkdirSync(root);
  sh(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'one');
  for (const [name, text] of [['twin', 'plain\n'], ['twin\r', 'with a carriage return\n'], ['line\nfeed', 'lf\n'], ['tab\there', 'tab\n'], ['"quoted"', 'q\n'], ['back\\slash', 'b\n']] as const) writeFileSync(join(root, name), text);
  const tree = keptSnapshot(root);
  assert.equal(tree, plainTree(root), 'byte for byte, each name its own');
  assert.equal(await snapshotAsync(root), tree);
  assert.equal(avecGit(root, ['cat-file', 'blob', `${tree}:twin\r`]), 'with a carriage return\n');
  assert.equal(keptSnapshot(root, true), tree, 'the hint too');
});

test('a tool’s snapshot with the hint is the same tree as one hashing every file, and sees each edit, same size too', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'avec-snap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  sh(root, 'init', '-q', '-b', 'main');
  const old = new Date(Date.now() - 60_000);
  for (let i = 0; i < 50; i++) { writeFileSync(join(root, `f${i}.swift`), `let x = ${i}\n`); utimesSync(join(root, `f${i}.swift`), old, old); }
  const first = await snapshotAsync(root, true);
  assert.equal(first, await snapshotAsync(root));
  assert.equal(await snapshotAsync(root, true), first, 'from the hint');
  writeFileSync(join(root, 'f1.swift'), 'let x = 9\n'); // the same size as before
  const edited = await snapshotAsync(root, true);
  assert.notEqual(edited, first);
  assert.equal(edited, await snapshotAsync(root));
});
