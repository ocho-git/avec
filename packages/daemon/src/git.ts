// Git is the source of truth for what changed. A snapshot is the whole working copy as a git tree.
//
// Git never reads a project's own settings for Avec. A project's `.git/config` can name programs (an fsmonitor, a
// filter, a hook, a diff driver, a signature checker, a promisor remote to fetch from) and can make a snapshot lie
// (sparse checkout, another worktree, ignored file modes, another ignore file); a chat that was handed someone's words
// can write any of it. So every snapshot, tree diff and build-input comparison runs in a repository Avec owns, one per
// project under the daemon's folder, with the project's folder as its work tree, a fresh index and an environment
// built from scratch. The project's config, `info/`, hooks and replace refs are never read; a filter that
// `.gitattributes` names has no definition there and does nothing. The project's objects are read as plain data (its
// commits and trees), never fetched. The few facts that must come from the project's own repository (its folder, its
// HEAD and branch, its shared git folder) are read from the files directly.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ChangedFile } from '@avec/protocol';

/** Git by absolute path: never whichever `git` comes first on the daemon's PATH. */
export const GIT = ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git'].find((path) => existsSync(path)) ?? '/usr/bin/git';

let home: string | undefined;
/** Where Avec's own repositories live: the daemon's folder in use. Tests leave it to a folder of their own process. */
export function useGitHome(dir: string): void {
  home = dir;
}
function gitHome(): string {
  if (!home) {
    const dir = mkdtempSync(join(tmpdir(), 'avec-git-'));
    home = dir;
    process.once('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Left for the system. */ } });
  }
  return home;
}

const sha = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 20);
const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
const read = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return undefined; } };
const inside = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** The user's own global ignore file, found by Avec itself (git is not asked: it would read their settings and HOME). */
const globalExcludes = (() => {
  const user = homedir();
  const xdg = process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME) ? process.env.XDG_CONFIG_HOME : join(user, '.config');
  for (const file of [join(user, '.gitconfig'), join(xdg, 'git', 'config')]) {
    const text = read(file);
    if (!text) continue;
    let section = '';
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      const head = /^\[\s*([A-Za-z0-9.-]+)\s*\]/.exec(line);
      if (head) { section = head[1]!.toLowerCase(); continue; }
      const kv = /^excludesfile\s*=\s*(.+)$/i.exec(line);
      if (section === 'core' && kv) {
        const value = kv[1]!.replace(/^"(.*)"$/, '$1').trim();
        const path = value.startsWith('~/') ? join(user, value.slice(2)) : value;
        if (isAbsolute(path)) return path;
      }
    }
  }
  const fallback = join(xdg, 'git', 'ignore');
  return existsSync(fallback) ? fallback : '/dev/null';
})();

const mac = process.platform === 'darwin';

/**
 * Every setting that could run something, fetch, or make a snapshot lie, fixed. Passed in the environment, which wins
 * over any config file, so a setting written into Avec's own repository (the same user can) changes none of these.
 */
const FIXED: [string, string][] = [
  ['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ['core.untrackedCache', 'false'], ['core.splitIndex', 'false'],
  ['core.sparseCheckout', 'false'], ['core.sparseCheckoutCone', 'false'], ['index.sparse', 'false'], ['core.fileMode', 'true'],
  ['core.symlinks', 'true'], ['core.ignoreCase', mac ? 'true' : 'false'], ['core.precomposeUnicode', mac ? 'true' : 'false'],
  ['core.autocrlf', 'false'], ['core.safecrlf', 'false'], ['core.excludesFile', globalExcludes], ['core.attributesFile', '/dev/null'],
  ['core.askPass', ''], ['core.sshCommand', 'false'], ['core.gitProxy', ''], ['core.pager', 'cat'], ['core.editor', 'false'],
  ['core.quotePath', 'false'], ['core.checkStat', 'default'], ['core.trustctime', 'true'], ['core.logAllRefUpdates', 'false'],
  ['core.alternateRefsCommand', ''], ['core.useReplaceRefs', 'false'], ['credential.helper', ''], ['protocol.allow', 'never'],
  ['diff.external', ''], ['diff.ignoreSubmodules', 'all'], ['status.submoduleSummary', 'false'], ['submodule.recurse', 'false'],
  ['fetch.recurseSubmodules', 'false'], ['commit.gpgSign', 'false'], ['tag.gpgSign', 'false'], ['log.showSignature', 'false'],
  ['gpg.program', 'false'], ['gpg.ssh.program', 'false'], ['gpg.x509.program', 'false'], ['gpg.openpgp.program', 'false'],
  ['gc.auto', '0'], ['maintenance.auto', 'false'], ['uploadpack.packObjectsHook', ''], ['fetch.writeCommitGraph', 'false'],
  ['advice.detachedHead', 'false'], ['user.name', 'Avec'], ['user.email', 'avec@localhost'],
];

/** Avec's own repository's config, written by Avec and put back whenever it is found changed. */
const CONFIG = `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfilemode = true\n\tsymlinks = true\n\tignorecase = ${mac}\n\tprecomposeunicode = ${mac}\n\tlogallrefupdates = false\n[gc]\n\tauto = 0\n`;

/** An environment built from scratch: nothing the daemon was started with (PATH, GIT_*, proxies, HOME) reaches git. */
function cleanEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {
    PATH: `${dirname(GIT)}:/usr/bin:/bin`, HOME: emptyHome(), LANG: 'C', LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ADVICE: '0',
    GIT_AUTHOR_NAME: 'Avec', GIT_AUTHOR_EMAIL: 'avec@localhost', GIT_COMMITTER_NAME: 'Avec', GIT_COMMITTER_EMAIL: 'avec@localhost',
    GIT_CONFIG_COUNT: String(FIXED.length),
  };
  FIXED.forEach(([key, value], i) => { env[`GIT_CONFIG_KEY_${i}`] = key; env[`GIT_CONFIG_VALUE_${i}`] = value; });
  return { ...env, ...extra };
}
let empty: string | undefined;
function emptyHome(): string {
  if (!empty || !existsSync(empty)) { empty = join(gitHome(), 'home'); mkdirSync(empty, { recursive: true }); }
  return empty;
}

// The project's own repository, read as files

/** Where a checkout's git folders are: its own (a linked worktree has one of its own) and the shared one. */
export interface Located { root: string; gitDir: string; common: string }

/** The checkout whose folder is `root` (not above it): undefined when it has no `.git` of its own. */
export function locate(root: string): Located | undefined {
  const dotgit = join(root, '.git');
  let gitDir: string | undefined;
  try {
    const stat = statSync(dotgit);
    if (stat.isDirectory()) gitDir = dotgit;
    else if (stat.isFile()) {
      const target = /^gitdir:\s*(.+?)\s*$/m.exec(read(dotgit) ?? '')?.[1];
      if (target) gitDir = resolve(root, target);
    }
  } catch { return undefined; }
  if (!gitDir || !existsSync(join(gitDir, 'HEAD'))) return undefined;
  const commondir = read(join(gitDir, 'commondir'))?.trim();
  const common = commondir ? resolve(gitDir, commondir) : gitDir;
  return { root, gitDir: real(gitDir), common: real(common) };
}

/** The root of the checkout that holds `cwd` (links resolved, as git names it), or undefined outside any. */
export function repoRoot(cwd: string): string | undefined {
  let dir = real(cwd);
  if (dir.split(sep).includes('.git')) return undefined;
  for (;;) {
    if (locate(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** A checkout's shared git folder: every worktree of one repository has the same. */
export function commonDir(root: string): string | undefined {
  return locate(root)?.common;
}

/** Whether a checkout is a linked worktree: its own git folder is not the repository's shared one. */
export function isLinkedWorktree(root: string): boolean {
  const at = locate(root);
  return !!at && at.gitDir !== at.common;
}

const REF = /^refs\/(?!.*(?:\.\.|\/\.|\0|\\))[^\s~^:?*[]+$/;
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** The commit a ref names, from the loose ref files and `packed-refs`. A reftable repository is asked in a locked-down git. */
function resolveRef(at: Located, ref: string, depth = 0): string | undefined {
  if (depth > 5 || !REF.test(ref)) return undefined;
  if (existsSync(join(at.common, 'reftable'))) {
    try { return lockedGit(at.gitDir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) || undefined; } catch { return undefined; }
  }
  for (const base of ref.startsWith('refs/heads/') || ref.startsWith('refs/tags/') ? [at.common] : [at.gitDir, at.common]) {
    const loose = read(join(base, ref))?.trim();
    if (loose === undefined) continue;
    if (loose.startsWith('ref: ')) return resolveRef(at, loose.slice(5).trim(), depth + 1);
    if (OID.test(loose)) return loose;
  }
  for (const line of (read(join(at.common, 'packed-refs')) ?? '').split('\n')) {
    const [oid, name] = line.trim().split(' ');
    if (name === ref && oid && OID.test(oid)) return oid;
  }
  return undefined;
}

/** The checkout's HEAD: its branch (none when detached) and commit (none before the first). */
export function headOf(root: string): { branch?: string; commit?: string } {
  const at = locate(root);
  if (!at) throw new Error(`${root} is not a git checkout.`);
  const text = read(join(at.gitDir, 'HEAD'))?.trim() ?? '';
  if (text.startsWith('ref: ')) {
    const ref = text.slice(5).trim();
    const commit = resolveRef(at, ref);
    return { ...(ref.startsWith('refs/heads/') ? { branch: ref.slice('refs/heads/'.length) } : {}), ...(commit ? { commit } : {}) };
  }
  return OID.test(text) ? { commit: text } : {};
}

export function currentBranch(root: string): string {
  const head = headOf(root);
  return head.branch ?? head.commit?.slice(0, 7) ?? 'HEAD';
}

/** The subject of the checkout's last commit, read from the commit object itself (no signature is checked). */
export function headSubject(root: string): string {
  try {
    const commit = headOf(root).commit;
    if (!commit) return 'No commits yet';
    const text = avecGit(root, ['cat-file', 'commit', commit]);
    const body = text.slice(text.indexOf('\n\n') + 2);
    return body.split('\n')[0]?.trim() ?? '';
  } catch {
    return 'No commits yet';
  }
}

/**
 * A git command on the project's own repository, for what only it has (a reftable ref, removing Avec's old refs):
 * a clean environment, every setting that runs something fixed, no work tree, no index. None of these commands runs a
 * filter, a hook (the hooks path is nowhere), a pager, a signature check or a fetch.
 */
function lockedGit(gitDir: string, args: string[]): string {
  return execFileSync(GIT, ['--no-pager', ...args], { cwd: gitDir, env: cleanEnv({ GIT_DIR: gitDir }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Removes the refs older Avecs kept in the project's own repository for a lane. */
export function dropOldRefs(root: string, prefix: string): void {
  const at = locate(root);
  if (!at) return;
  const refs = lockedGit(at.common, ['for-each-ref', '--format=%(refname)', prefix]).split('\n').filter(Boolean);
  for (const ref of refs) lockedGit(at.common, ['update-ref', '--no-deref', '-d', ref]);
}

// Avec's own repository for a project

/** Avec's repository for a project, made if needed and its config put back if anything changed it. */
function avecRepoOf(at: Located): string {
  // A take's worktree is a worktree of Avec's own repository already.
  if (inside(at.common, real(gitHome()))) return at.common;
  const dir = join(gitHome(), 'repos', `${sha(at.common)}.git`);
  ensureRepo(dir);
  return dir;
}
function ensureRepo(dir: string): void {
  if (!existsSync(join(dir, 'HEAD'))) {
    mkdirSync(join(dir, 'objects'), { recursive: true });
    mkdirSync(join(dir, 'refs', 'heads'), { recursive: true });
    writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/avec\n');
  }
  if (read(join(dir, 'config')) !== CONFIG) writeFileSync(join(dir, 'config'), CONFIG);
  // Nothing else in it is Avec's to read: attributes, grafts, alternates, hooks, a worktree's own config.
  for (const extra of ['info', 'hooks', 'config.worktree', join('objects', 'info', 'alternates'), join('objects', 'info', 'http-alternates'), 'shallow', 'commondir']) {
    if (existsSync(join(dir, extra))) rmSync(join(dir, extra), { recursive: true, force: true });
  }
  if (existsSync(join(dir, 'worktrees'))) {
    for (const name of readdirSync(join(dir, 'worktrees'))) rmSync(join(dir, 'worktrees', name, 'config.worktree'), { force: true });
  }
}

/** Avec's repository for the checkout at `root` (where its snapshots, kept trees and takes are). */
export function avecRepoFor(root: string): string {
  return avecEnv(root, false).repo;
}

/** The folder all of Avec's repositories are in: a chat that names it touches what Avec reads (runs.ts). */
export function avecGitHome(): string {
  return real(gitHome());
}

/** The environment for git in Avec's repository of the checkout at `root`, with that folder as the work tree if asked. */
function avecEnv(root: string, work: boolean, extra: Record<string, string> = {}): { env: Record<string, string>; at: Located; repo: string } {
  const at = locate(root);
  if (!at) throw new Error(`${root} is not a git checkout.`);
  const repo = avecRepoOf(at);
  // The project's commits and trees, read as plain object files: nothing in them runs, and nothing is fetched.
  const objects: Record<string, string> = repo === at.common ? {} : { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(at.common, 'objects') };
  return { env: cleanEnv({ GIT_DIR: repo, ...(work ? { GIT_WORK_TREE: root } : {}), ...objects, ...extra }), at, repo };
}

/** A git command in Avec's repository of the checkout at `root`. `work`: with that folder as its work tree (no index unless given). */
export function avecGit(root: string, args: string[], options: { work?: boolean; env?: Record<string, string>; input?: string | Buffer; maxBuffer?: number } = {}): string {
  const { env } = avecEnv(root, options.work === true, options.env);
  return execFileSync(GIT, ['--no-pager', ...args], { cwd: options.work ? root : gitHome(), env, encoding: 'utf8', input: options.input, maxBuffer: options.maxBuffer ?? 200_000_000, stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
}

/** The same, off the event loop. */
export function avecGitAsync(root: string, args: string[], options: { work?: boolean; env?: Record<string, string>; input?: string; maxBuffer?: number } = {}): Promise<string> {
  const { env } = avecEnv(root, options.work === true, options.env);
  return execAsync({ args, env, cwd: options.work ? root : gitHome(), ...(options.input !== undefined ? { input: options.input } : {}) }, options.maxBuffer);
}

// Snapshots

interface Step { args: string[]; env: Record<string, string>; cwd: string; input?: string }

function execSync(step: Step): string {
  return execFileSync(GIT, ['--no-pager', ...step.args], { cwd: step.cwd, env: step.env, encoding: 'utf8', input: step.input, maxBuffer: 500_000_000, stdio: [step.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
}
function execAsync(step: Step, maxBuffer = 500_000_000): Promise<string> {
  return new Promise((done, fail) => {
    const child = execFile(GIT, ['--no-pager', ...step.args], { cwd: step.cwd, env: step.env, encoding: 'utf8', maxBuffer }, (error, stdout, stderr) => {
      if (error) return fail(Object.assign(error, { stderr, stdout }));
      done(stdout);
    });
    if (step.input !== undefined) child.stdin?.end(step.input);
    else child.stdin?.end();
  });
}

type Steps = Generator<Step, string, string>;

/** Runs the steps one after another, here. */
function drive(steps: Steps): string {
  let next = steps.next();
  while (!next.done) {
    let out: string;
    try { out = execSync(next.value); } catch (error) { next = steps.throw(error); continue; }
    next = steps.next(out);
  }
  return next.value;
}
/** Runs the steps one after another, off the event loop. */
async function driveAsync(steps: Steps): Promise<string> {
  let next = steps.next();
  while (!next.done) {
    let out: string;
    try { out = await execAsync(next.value); } catch (error) { next = steps.throw(error); continue; }
    next = steps.next(out);
  }
  return next.value;
}

/**
 * The working copy as a tree: every file on disk that is not ignored, and every file HEAD tracks, `.git` folders left
 * out. A git repository inside it (a submodule, a nested clone) is read as plain folders, so a change inside it is a
 * change; a worktree of the same repository inside it is a checkout of its own and is left out.
 *
 * By default through a brand-new index, which every file is hashed into: nothing a chat left anywhere can hide a
 * change. With `keep`, through an index kept between snapshots in Avec's repository (or in that folder), so git
 * rehashes only files whose size or time changed: a hint for what changed, never what decides whether something may
 * run. It is reset to HEAD each time, and taken afresh when it cannot be used.
 */
export function snapshot(root: string, keep?: string | true): string {
  const run = (index: string, reuse: boolean) => drive(snapshotSteps(root, index, reuse));
  return withIndex(root, keep, run);
}

/** The same, off the event loop. Always through a fresh index: it is what decisions use. */
export async function snapshotAsync(root: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'avec-index-'));
  try {
    return await driveAsync(snapshotSteps(root, join(dir, 'index'), false));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withIndex(root: string, keep: string | true | undefined, run: (index: string, reuse: boolean) => string): string {
  if (keep) {
    let index: string;
    if (keep === true) {
      const { repo } = avecEnv(root, false);
      index = join(repo, 'kept', `${sha(real(root))}.index`);
    } else index = join(keep, `${sha(real(root))}.index`);
    try {
      mkdirSync(dirname(index), { recursive: true });
      if (existsSync(index) && !statSync(index).isFile()) rmSync(index, { recursive: true, force: true });
      return run(index, existsSync(index));
    } catch {
      // A kept index that cannot be used is dropped, and this snapshot is taken afresh.
      try { rmSync(index, { recursive: true, force: true }); rmSync(`${index}.lock`, { force: true }); for (const f of readdirSync(dirname(index))) if (f.startsWith(`${index.split(sep).pop()}-`)) rmSync(join(dirname(index), f), { recursive: true, force: true }); } catch { /* Left as it is. */ }
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'avec-index-'));
  try {
    return run(join(dir, 'index'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function* snapshotSteps(root: string, index: string, reuse: boolean): Steps {
  const { env, at, repo } = avecEnv(root, false);
  const head = headOf(root).commit;
  return yield* walk(root, at, repo, env, head, index, reuse);
}

/** One folder's tree, with the repositories inside it walked as folders of their own. */
function* walk(dir: string, top: Located, repo: string, base: Record<string, string>, head: string | undefined, index: string, reuse: boolean): Steps {
  const env = { ...base, GIT_WORK_TREE: dir, GIT_INDEX_FILE: index };
  const step = (args: string[], input?: string): Step => ({ args, env, cwd: dir, ...(input !== undefined ? { input } : {}) });
  if (head) {
    if (reuse) {
      try { yield step(['read-tree', '-m', head]); } catch { rmSync(index, { force: true }); yield step(['read-tree', head]); }
    } else yield step(['read-tree', head]);
    // Submodules HEAD records are read as the folders they are, below.
    const links = (yield step(['ls-files', '-s', '-z'])).split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1));
    if (links.length) yield step(['update-index', '--force-remove', '-z', '--stdin'], links.map((p) => `${p}\0`).join(''));
  }
  // Repositories inside the folder: git names each as a folder, and reads nothing in it.
  const nested = (yield step(['ls-files', '-o', '--exclude-standard', '-z'])).split('\0').filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1));
  const walked: string[] = [];
  for (const rel of nested) {
    const inner = locate(join(dir, rel));
    // A worktree of the same repository (or a take's, in Avec's own) is a checkout of its own: never part of this tree.
    if (!inner || inner.common === top.common || inside(inner.common, real(gitHome()))) continue;
    walked.push(rel);
  }
  yield step(['add', '-A', '--', '.', ...nested.map((rel) => `:(exclude,literal)${rel}`)]);
  if (walked.length) {
    for (const rel of walked) {
      const subIndex = `${index}-${sha(rel)}`;
      const sub = yield* walk(join(dir, rel), top, repo, base, undefined, subIndex, reuse && existsSync(subIndex));
      if (!reuse) rmSync(subIndex, { force: true });
      const entries = (yield step(['ls-tree', '-r', '-z', '--full-tree', sub])).split('\0').filter(Boolean);
      if (entries.length) yield step(['update-index', '-z', '--index-info'], entries.map((e) => { const tab = e.indexOf('\t'); return `${e.slice(0, tab)}\t${rel}/${e.slice(tab + 1)}\0`; }).join(''));
    }
  }
  return (yield step(['write-tree'])).trim();
}

/** Files that differ between two trees. */
export function diffTrees(root: string, from: string, to: string): { path: string; status: ChangedFile['status'] }[] {
  if (from === to) return [];
  const parts = avecGit(root, ['diff-tree', '-r', '-z', '--name-status', '--no-renames', from, to]).split('\0');
  const files: { path: string; status: ChangedFile['status'] }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    files.push({ status: parts[i]!.charAt(0) as ChangedFile['status'], path: parts[i + 1]! });
  }
  return files;
}

/** Keeps a tree reachable on a ref in Avec's own repository, so it is never collected. Returns the ref. */
export function keepTree(root: string, tree: string, name: string, message: string): string {
  const commit = avecGit(root, ['commit-tree', tree, '-m', message]).trim();
  const ref = `refs/avec/${name}`;
  avecGit(root, ['update-ref', '--no-deref', ref, commit]);
  return ref;
}

/** Removes a lane's refs from Avec's repository, and from the project's own where an older Avec kept them. */
export function dropRefs(root: string, prefix: string): void {
  for (const ref of avecGit(root, ['for-each-ref', '--format=%(refname)', prefix]).split('\n').filter(Boolean)) avecGit(root, ['update-ref', '--no-deref', '-d', ref]);
  dropOldRefs(root, prefix);
}

/** The commit a tree is kept under in Avec's repository (made if needed), for a take's worktree to start from. */
export function commitOf(root: string, tree: string, message: string): string {
  return avecGit(root, ['commit-tree', tree, '-m', message]).trim();
}

/** A worktree of Avec's own repository for the project at `root`, at `commit`: a take's folder. Checked out with Avec's settings, so the project's filters are undefined and its hooks are nowhere. */
export function addAvecWorktree(root: string, dir: string, commit: string): void {
  avecGit(root, ['worktree', 'add', '--detach', dir, commit]);
}

/** Removes a take's worktree from Avec's repository. */
export function removeAvecWorktree(root: string, dir: string): void {
  try { avecGit(root, ['worktree', 'remove', '--force', dir]); } catch { rmSync(dir, { recursive: true, force: true }); }
  try { avecGit(root, ['worktree', 'prune']); } catch { /* Nothing to prune. */ }
}

/** The commit two commits share, in Avec's repository reading the project's objects. */
export function mergeBase(root: string, a: string, b: string): string {
  return avecGit(root, ['merge-base', a, b]).trim();
}

/** Paths relative to `root` of `path`, or undefined when outside it. */
export function within(root: string, path: string): string | undefined {
  const rel = relative(root, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : undefined;
}
