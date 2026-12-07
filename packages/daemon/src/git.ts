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
import { type Stats, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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
/** A path as the disk names it: links resolved, and each folder's own case (a Mac's disk ignores case). */
const real = (path: string) => { try { return realpathSync.native(path); } catch { return path; } };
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

/** Avec's own repository's config, written by Avec and put back before every command if anything changed it. */
const config = (format: Format) => `[core]\n\trepositoryformatversion = ${format === 'sha256' ? 1 : 0}\n\tbare = false\n\tfilemode = true\n\tsymlinks = true\n\tignorecase = ${mac}\n\tprecomposeunicode = ${mac}\n\tlogallrefupdates = false\n[gc]\n\tauto = 0\n${format === 'sha256' ? '[extensions]\n\tobjectformat = sha256\n' : ''}`;

/** A repository's object format. */
type Format = 'sha1' | 'sha256';
/** The empty tree in each format: where Avec's git reads attributes from, so no `.gitattributes` names a filter, a diff driver or a conversion. */
const EMPTY: Record<Format, string> = { sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' };

/** The project's object format, read from its shared config file as text. Anything but sha1 or sha256 is refused. */
function formatOf(common: string): Format {
  let section = '';
  let format: string | undefined;
  for (const raw of (read(join(common, 'config')) ?? '').split('\n')) {
    const line = raw.trim();
    const head = /^\[\s*([A-Za-z0-9.-]+)\s*\]/.exec(line);
    if (head) { section = head[1]!.toLowerCase(); continue; }
    const kv = /^objectformat\s*=\s*"?([A-Za-z0-9]+)"?\s*$/i.exec(line);
    if (section === 'extensions' && kv) format = kv[1]!.toLowerCase();
  }
  if (!format || format === 'sha1') return 'sha1';
  if (format === 'sha256') return 'sha256';
  throw new Error(`Avec does not support ${format} repositories.`);
}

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

/** A ref name git itself would take (`git check-ref-format`): nothing that climbs out of the refs folder or reads oddly. */
function validRef(ref: string): boolean {
  if (!ref.startsWith('refs/') || ref.length > 1024) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(ref) || ref.includes('..') || ref.includes('@{') || ref.includes('//')) return false;
  if (ref.endsWith('/') || ref.endsWith('.') || ref === '@') return false;
  return ref.split('/').every((part) => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'));
}
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** The commit a ref names, from the loose ref files and `packed-refs`. A reftable repository is asked in a locked-down git. */
function resolveRef(at: Located, ref: string, depth = 0): string | undefined {
  if (depth > 5 || !validRef(ref)) return undefined;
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
  // A reftable repository's HEAD file names a placeholder: its own git says where HEAD points.
  if (existsSync(join(at.common, 'reftable'))) {
    let ref = '';
    try { ref = lockedGit(at.gitDir, ['symbolic-ref', '-q', 'HEAD']); } catch { /* Detached, or no git answer. */ }
    let commit = '';
    try { commit = lockedGit(at.gitDir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']); } catch { /* No commits yet. */ }
    const branch = ref && validRef(ref) && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;
    return { ...(branch ? { branch } : {}), ...(OID.test(commit) ? { commit } : {}) };
  }
  const text = read(join(at.gitDir, 'HEAD'))?.trim() ?? '';
  if (text.startsWith('ref: ')) {
    const ref = text.slice(5).trim();
    if (!validRef(ref)) return {};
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
  if (refs.length) execFileSync(GIT, ['--no-pager', 'update-ref', '--no-deref', '--stdin'], { cwd: at.common, env: cleanEnv({ GIT_DIR: at.common }), input: refs.map((r) => `delete ${r}\n`).join(''), stdio: ['pipe', 'pipe', 'pipe'] });
}

// Avec's own repository for a project

/** Avec's repository for a project, made if needed and its config put back if anything changed it. */
function avecRepoOf(at: Located): { repo: string; format: Format; project?: string } {
  // A take's worktree is a worktree of Avec's own repository already: repaired the same way, and reading the
  // project's objects too (a take of an unchanged version has its files only there). The project is the one whose
  // folder names this repository: a `project` file naming any other is not followed.
  if (inside(at.common, real(gitHome()))) {
    const format: Format = at.common.endsWith('-sha256.git') ? 'sha256' : 'sha1';
    ensureRepo(at.common, format);
    const project = read(join(at.common, 'project'))?.trim();
    const named = project && isAbsolute(project) && `${sha(project)}${format === 'sha256' ? '-sha256' : ''}.git` === basename(at.common);
    return { repo: at.common, format, ...(named ? { project } : {}) };
  }
  const format = formatOf(at.common);
  const dir = join(gitHome(), 'repos', `${sha(at.common)}${format === 'sha256' ? '-sha256' : ''}.git`);
  ensureRepo(dir, format);
  if (read(join(dir, 'project')) !== at.common) writeFileSync(join(dir, 'project'), at.common);
  return { repo: dir, format, project: at.common };
}
/** Makes Avec's repository if needed, and puts back anything in it that is not Avec's. Run before every command. */
function ensureRepo(dir: string, format: Format): void {
  if (!existsSync(join(dir, 'HEAD'))) {
    mkdirSync(join(dir, 'objects'), { recursive: true });
    mkdirSync(join(dir, 'refs', 'heads'), { recursive: true });
    writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/avec\n');
  }
  const want = config(format);
  if (read(join(dir, 'config')) !== want) writeFileSync(join(dir, 'config'), want);
  // Nothing else in it is Avec's to read: attributes, grafts, alternates, hooks, a worktree's own config.
  for (const extra of ['kept', 'info', 'hooks', 'config.worktree', join('objects', 'info', 'alternates'), join('objects', 'info', 'http-alternates'), 'shallow', 'commondir']) {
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
  const { repo, format, project } = avecRepoOf(at);
  // The project's commits and trees, read as plain object files: nothing in them runs, and nothing is fetched.
  const objects: Record<string, string> = project ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(project, 'objects') } : {};
  // Attributes from the empty tree: whatever a config file says (even one written since the repair above), no
  // `.gitattributes` names a filter, a diff driver or a conversion for git to apply.
  return { env: cleanEnv({ GIT_DIR: repo, GIT_ATTR_SOURCE: EMPTY[format], ...(work ? { GIT_WORK_TREE: root } : {}), ...objects, ...extra }), at, repo };
}

/** A git command in Avec's repository of the checkout at `root`. `work`: with that folder as its work tree (no index unless given). */
export function avecGit(root: string, args: string[], options: { work?: boolean; env?: Record<string, string>; input?: string | Buffer; maxBuffer?: number } = {}): string {
  const { env } = avecEnv(root, options.work === true, options.env);
  return execSync({ args, env, cwd: options.work ? root : gitHome(), ...(options.input !== undefined ? { input: options.input } : {}) }, options.maxBuffer);
}

/** The same, off the event loop. */
export function avecGitAsync(root: string, args: string[], options: { work?: boolean; env?: Record<string, string>; input?: string; maxBuffer?: number } = {}): Promise<string> {
  const { env } = avecEnv(root, options.work === true, options.env);
  return execAsync({ args, env, cwd: options.work ? root : gitHome(), ...(options.input !== undefined ? { input: options.input } : {}) }, options.maxBuffer);
}

// Snapshots

interface Step { args: string[]; env: Record<string, string>; cwd: string; input?: string | Buffer }
/** A breath for the event loop between parts of a long walk; nothing runs. */
interface Pause { pause: true }
type Steps<T = string> = Generator<Step | Pause, T, string>;

/** The one runner for git in Avec's repositories: each command finds the repository put back as Avec wrote it. */
function repair(step: Step): void {
  const dir = step.env.GIT_DIR;
  if (dir && inside(dir, real(gitHome()))) ensureRepo(dir, dir.endsWith('-sha256.git') ? 'sha256' : 'sha1');
}
function execSync(step: Step, maxBuffer = 500_000_000): string {
  repair(step);
  return execFileSync(GIT, ['--no-pager', ...step.args], { cwd: step.cwd, env: step.env, encoding: 'utf8', input: step.input, maxBuffer, stdio: [step.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
}
function execAsync(step: Step, maxBuffer = 500_000_000): Promise<string> {
  repair(step);
  return new Promise((done, fail) => {
    const child = execFile(GIT, ['--no-pager', ...step.args], { cwd: step.cwd, env: step.env, encoding: 'utf8', maxBuffer }, (error, stdout, stderr) => {
      if (error) return fail(Object.assign(error, { stderr, stdout }));
      done(stdout);
    });
    if (step.input !== undefined) child.stdin?.end(step.input);
    else child.stdin?.end();
  });
}

/** Runs the steps one after another, here. */
function drive<T>(steps: Steps<T>): T {
  let next = steps.next();
  while (!next.done) {
    if ('pause' in next.value) { next = steps.next(''); continue; }
    let out: string;
    try { out = execSync(next.value); } catch (error) { next = steps.throw(error); continue; }
    next = steps.next(out);
  }
  return next.value;
}
/** Runs the steps one after another, off the event loop. */
async function driveAsync<T>(steps: Steps<T>): Promise<T> {
  let next = steps.next();
  while (!next.done) {
    if ('pause' in next.value) { await new Promise((r) => setImmediate(r)); next = steps.next(''); continue; }
    let out: string;
    try { out = await execAsync(next.value); } catch (error) { next = steps.throw(error); continue; }
    next = steps.next(out);
  }
  return next.value;
}

/** What a file looked like when it was last hashed, for the hint snapshots only. */
interface Seen { size: number; mtime: number; ctime: number; ino: number; mode: number; oid: string }
const seen = new Map<string, Map<string, Seen>>();

/**
 * The working copy as a tree, byte for byte as it is on disk: every file that is not ignored, every file HEAD tracks,
 * and every `.gitignore` and `.gitattributes` whatever the ignore rules say, `.git` folders left out. Avec walks the
 * folders itself and has git hash each file's raw bytes (`hash-object --no-filters`): no attribute (`text`, `eol`,
 * `ident`, `working-tree-encoding`, a filter) changes what is read, and a folder that cannot be read fails the
 * snapshot, as a file that cannot be read does. Git only says which paths the ignore rules match.
 *
 * A git repository inside it (a submodule, a nested clone, a folder with any `.git` in it) is read as plain folders,
 * so a change inside it is a change. Only a folder the project's own shared git folder lists as one of its worktrees
 * (`worktrees/<name>/gitdir`) is left out, as a checkout of its own: never because of what the folder itself says.
 *
 * By default every file is hashed. With `keep`, a file whose size, times and inode are what they were when Avec last
 * hashed it here is not hashed again: a hint for what changed, never what decides whether something may run.
 */
export function snapshot(root: string, keep?: string | true): string {
  return drive(snapshotSteps(root, !!keep));
}

/** The same, off the event loop. Every file hashed: it is what decisions use. */
export function snapshotAsync(root: string): Promise<string> {
  return driveAsync(snapshotSteps(root, false));
}

const nfc = mac ? (s: string) => s.normalize('NFC') : (s: string) => s;
const ALWAYS = new Set(['.gitignore', '.gitattributes']);

/** The folders a repository's shared git folder lists as its own worktrees, and Avec's takes: checkouts of their own. */
function ownCheckouts(commons: string[]): Set<string> {
  const out = new Set<string>();
  for (const common of new Set(commons)) {
    let names: string[] = [];
    try { names = readdirSync(join(common, 'worktrees')); } catch { continue; }
    for (const name of names) {
      const gitdir = read(join(common, 'worktrees', name, 'gitdir'))?.trim();
      if (!gitdir) continue;
      const file = resolve(join(common, 'worktrees', name), gitdir);
      if (basename(file) === '.git') out.add(real(dirname(file)));
    }
  }
  return out;
}

interface File { path: string; abs: string; mode: string; stat: Stats; oid?: string; link?: boolean }

function* snapshotSteps(root: string, hint: boolean): Steps {
  const { env, at, repo } = avecEnv(root, false);
  const head = headOf(root).commit;
  const started = Date.now();
  const cache = hint ? seen.get(repo) : undefined;
  const tmp = mkdtempSync(join(tmpdir(), 'avec-index-'));
  try {
    const none = join(tmp, 'none');
    const step = (cwd: string, args: string[], input?: string | Buffer, extra: Record<string, string> = {}): Step =>
      ({ args, env: { ...env, GIT_WORK_TREE: cwd, GIT_INDEX_FILE: join(tmp, 'index'), ...extra }, cwd, ...(input !== undefined ? { input } : {}) });
    const files = new Map<string, File>();
    const add = (path: string, abs: string, stat: Stats) => {
      const key = mac ? nfc(path).toLowerCase() : path;
      if (files.has(key)) return;
      const link = stat.isSymbolicLink();
      const mode = link ? '120000' : stat.mode & 0o100 ? '100755' : '100644';
      const was = cache?.get(abs);
      const same = was && was.size === stat.size && was.mtime === stat.mtimeMs && was.ctime === stat.ctimeMs && was.ino === stat.ino && was.mode === stat.mode;
      files.set(key, { path, abs, mode, stat, link, ...(same ? { oid: was.oid } : {}) });
    };

    // HEAD's files that are still there, first, so a path keeps HEAD's spelling.
    if (head) {
      for (const entry of (yield step(root, ['ls-tree', '-r', '-z', '--full-tree', head])).split('\0')) {
        const tab = entry.indexOf('\t');
        if (tab < 0 || entry.startsWith('160000 ')) continue;
        const path = entry.slice(tab + 1);
        const abs = join(root, path);
        let stat;
        try { stat = lstatSync(abs); } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') continue;
          throw error;
        }
        if (stat.isFile() || stat.isSymbolicLink()) add(path, abs, stat);
      }
    }

    const skip = ownCheckouts([at.common, repo]);
    const avecs = real(gitHome());
    let count = 0;
    // One folder with its own ignore rules: the project's, or a repository inside it.
    const scope = function* (dir: string, prefix: string): Steps<void> {
      const out = yield step(dir, ['ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z'], undefined, { GIT_INDEX_FILE: none });
      const ignored = new Set(out.split('\0').filter(Boolean).map(nfc));
      // Git names a folder whose files are all ignored and then its files too: that one is walked (its ignore files
      // are in the tree). A folder a rule hides itself is named alone, and left out.
      const entered = new Set<string>();
      for (const path of ignored) for (let i = path.indexOf('/'); i >= 0 && i < path.length - 1; i = path.indexOf('/', i + 1)) entered.add(path.slice(0, i + 1));
      const nested: [string, string][] = [];
      const stack: [string, string][] = [[dir, '']];
      while (stack.length) {
        const [abs, rel] = stack.pop()!;
        // A folder that cannot be read fails the snapshot: what is in it is not known.
        const names = readdirSync(abs);
        if (rel && names.includes('.git')) {
          const own = real(abs);
          if (!skip.has(own) && !inside(own, avecs)) nested.push([abs, `${prefix}${rel}/`]);
          continue;
        }
        for (const raw of names) {
          if (raw === '.git') continue;
          if (++count % 500 === 0) yield { pause: true };
          const name = nfc(raw);
          const path = rel ? `${rel}/${name}` : name;
          const child = join(abs, raw);
          const stat = lstatSync(child);
          if (stat.isDirectory()) { if (!ignored.has(`${path}/`) || entered.has(`${path}/`)) stack.push([child, path]); }
          else if ((stat.isFile() || stat.isSymbolicLink()) && (!ignored.has(path) || ALWAYS.has(name))) add(prefix + path, child, stat);
        }
      }
      for (const [abs, path] of nested) yield* scope(abs, path);
    };
    yield* scope(root, '');

    // Raw bytes: a link's target, and every file as it is. A path git cannot take on a line is copied first.
    const todo = [...files.values()].filter((f) => !f.oid);
    if (todo.length) {
      const sources = todo.map((f, i) => {
        if (!f.link && !f.abs.includes('\n')) return f.abs;
        const copy = join(tmp, `raw-${i}`);
        writeFileSync(copy, f.link ? readlinkSync(f.abs, { encoding: 'buffer' }) : readFileSync(f.abs));
        return copy;
      });
      const oids = (yield step(root, ['hash-object', '-w', '--no-filters', '--stdin-paths'], sources.map((s) => `${s}\n`).join(''))).split('\n');
      todo.forEach((f, i) => {
        const oid = oids[i]?.trim();
        if (!oid || !OID.test(oid)) throw new Error(`Avec could not read ${f.path}.`);
        f.oid = oid;
      });
    }
    if (files.size) yield step(root, ['update-index', '-z', '--index-info'], [...files.values()].map((f) => `${f.mode} ${f.oid}\t${f.path}\0`).join(''));
    const tree = (yield step(root, ['write-tree'])).trim();
    if (hint) {
      const next = new Map<string, Seen>();
      // A file changed in the last two seconds may change again within the same time stamp: hashed next time too.
      for (const f of files.values()) if (f.stat.mtimeMs < started - 2000) next.set(f.abs, { size: f.stat.size, mtime: f.stat.mtimeMs, ctime: f.stat.ctimeMs, ino: f.stat.ino, mode: f.stat.mode, oid: f.oid! });
      seen.set(repo, next);
    }
    return tree;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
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

/**
 * Applies a patch between two of Avec's trees to the working copy only (the person's index and branch are left
 * alone): applied blob to blob in a fresh index over the working copy as it is, then each changed file written byte
 * for byte by Avec. Git never writes the folder, so no attribute converts or filters what lands there (git's own
 * `apply` cannot run with attributes switched off). A path outside the folder, in a `.git`, or through a link is
 * refused, and nothing is written.
 */
export async function applyToWorkTree(root: string, patch: string): Promise<void> {
  if (!patch.trim()) return;
  const tree = await snapshotAsync(root);
  const dir = mkdtempSync(join(tmpdir(), 'avec-apply-'));
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    await avecGitAsync(root, ['read-tree', tree], { env });
    await avecGitAsync(root, ['apply', '--cached', '--whitespace=nowarn', '-'], { env, input: patch });
    const next = (await avecGitAsync(root, ['write-tree'], { env })).trim();
    const parts = (await avecGitAsync(root, ['diff-tree', '-r', '-z', '--no-renames', tree, next])).split('\0');
    const changes: { mode: string; oid: string; status: string; path: string }[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const head = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) (\w)/.exec(parts[i]!);
      if (!head) throw new Error('git gave a change Avec could not read.');
      changes.push({ mode: head[2]!, oid: head[4]!, status: head[5]!, path: parts[i + 1]! });
    }
    // Every path checked before anything is written.
    for (const change of changes) {
      const segments = change.path.split('/');
      if (isAbsolute(change.path) || segments.some((s) => s === '' || s === '.' || s === '..' || s.toLowerCase() === '.git')) throw new Error(`${change.path} is not a path Avec writes.`);
      let at = root;
      for (const segment of segments.slice(0, -1)) {
        at = join(at, segment);
        try { if (lstatSync(at).isSymbolicLink()) throw new Error(`${change.path} goes through a link.`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    }
    const { env: base } = avecEnv(root, false);
    for (const change of changes) {
      const file = join(root, change.path);
      if (change.status === 'D' || change.mode === '000000') { rmSync(file, { force: true }); continue; }
      const bytes = execFileSync(GIT, ['--no-pager', 'cat-file', 'blob', change.oid], { cwd: gitHome(), env: base, maxBuffer: 500_000_000, stdio: ['ignore', 'pipe', 'pipe'] });
      mkdirSync(dirname(file), { recursive: true });
      try { if (lstatSync(file).isSymbolicLink() || change.mode === '120000') rmSync(file, { force: true }); } catch { /* New. */ }
      if (change.mode === '120000') symlinkSync(bytes.toString(), file);
      else { writeFileSync(file, bytes); chmodSync(file, change.mode === '100755' ? 0o755 : 0o644); }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Keeps Avec's repository for a project from only growing: drops every ref under `refs/avec/` that `keep` does not
 * want, points a ref at each tree in `trees` (what stills were drawn from), then packs what is kept and removes what
 * nothing reaches and nothing has touched for an hour (a snapshot being taken now is never touched). Off the event
 * loop.
 */
export async function tidyAvecRepo(root: string, keep: (ref: string) => boolean, trees: string[], expire = '1.hour.ago'): Promise<{ dropped: number }> {
  const refs = (await avecGitAsync(root, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/avec/'])).split('\n').filter(Boolean).map((l) => l.split(' ') as [string, string]);
  const want = new Set(trees.filter((t) => OID.test(t)));
  const lines: string[] = [];
  for (const [ref] of refs) {
    if (ref.startsWith('refs/avec/stills/')) { if (!want.delete(ref.slice('refs/avec/stills/'.length))) lines.push(`delete ${ref}`); continue; }
    if (!keep(ref)) lines.push(`delete ${ref}`);
  }
  for (const tree of want) {
    try { if ((await avecGitAsync(root, ['cat-file', '-t', tree])).trim() === 'tree') lines.push(`update refs/avec/stills/${tree} ${tree}`); } catch { /* Gone already. */ }
  }
  if (lines.length) await avecGitAsync(root, ['update-ref', '--stdin'], { input: `${lines.join('\n')}\n` });
  // Only Avec's own objects are packed (`-l`): the project's, read through alternates, stay where they are.
  await avecGitAsync(root, ['repack', '-A', '-d', '-l', '-q', `--unpack-unreachable=${expire}`]);
  await avecGitAsync(root, ['prune', `--expire=${expire}`]);
  return { dropped: lines.filter((l) => l.startsWith('delete ')).length };
}

/** How much room Avec's repositories take on disk, all projects together. */
export function avecGitBytes(): Promise<{ bytes: number; repos: number }> {
  const dir = join(gitHome(), 'repos');
  let repos = 0;
  try { repos = readdirSync(dir).filter((n) => n.endsWith('.git')).length; } catch { return Promise.resolve({ bytes: 0, repos: 0 }); }
  return new Promise((done) => execFile('/usr/bin/du', ['-sk', dir], { env: { PATH: '/usr/bin:/bin' } }, (error, out) => done({ bytes: error ? 0 : Number.parseInt(out, 10) * 1024, repos })));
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
