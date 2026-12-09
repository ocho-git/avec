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
import { type Stats, chmodSync, closeSync, constants, fstatSync, openSync, readSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DEFAULT_BRANCHES, MAX_ALL_ROOTS, MAX_DISTANCE, MAX_REPO_ROOTS, type ChangedFile, type RepoClaim } from '@avec/protocol';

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
/** The most a ref, HEAD, `commondir` or `gitdir` file holds: a commit id or a path. */
const SMALL_FILE = 4096;
/** The most a config file may be: never the size of the disk. */
const LIST_FILE = 64_000_000;
/** The most `packed-refs` may be: some 200,000 refs. A larger one is not read, and the refs only in it are not known. */
const PACKED_REFS = 16_000_000;

/** Each repository's `packed-refs`, read and parsed once for as long as its size and time stay the same. */
const packedCache = new Map<string, { key: string; refs: Map<string, string> }>();
/** At most this many refs kept parsed across repositories, oldest repository's dropped first (the newest is always kept). */
export const PACKED_KEPT = 400_000;
function packedRefs(common: string): Map<string, string> {
  const path = join(common, 'packed-refs');
  let key: string;
  try { const st = lstatSync(path); if (!st.isFile()) return new Map(); key = `${st.size}:${st.mtimeMs}:${st.ino}`; } catch { return new Map(); }
  const kept = packedCache.get(common);
  if (kept?.key === key) { packedCache.delete(common); packedCache.set(common, kept); return kept.refs; }
  const refs = new Map<string, string>();
  for (const line of (read(path, PACKED_REFS) ?? '').split('\n')) {
    const [oid, name] = line.trim().split(' ');
    if (name && oid && OID.test(oid) && !refs.has(name)) refs.set(name, oid);
  }
  packedCache.delete(common);
  packedCache.set(common, { key, refs });
  let total = 0;
  for (const kept of packedCache.values()) total += kept.refs.size;
  for (const [name, kept] of packedCache) {
    if (total <= PACKED_KEPT || name === common) break;
    packedCache.delete(name);
    total -= kept.refs.size;
  }
  return refs;
}
/**
 * A file of the project's git folder as text, if it is a regular file no larger than `limit`: undefined for anything
 * else. A ref that is a FIFO would hang the daemon and one linked to `/dev/zero` would fill its memory, so the file is
 * opened without waiting and without following a link (unless `follow`), and checked on the open file itself.
 */
function read(path: string, limit = SMALL_FILE, follow = false): string | undefined {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (follow ? 0 : constants.O_NOFOLLOW)); } catch { return undefined; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > limit) return undefined;
    const buffer = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) { const n = readSync(fd, buffer, got, st.size - got, got); if (!n) break; got += n; }
    return buffer.subarray(0, got).toString('utf8');
  } catch { return undefined; } finally { closeSync(fd); }
}
const inside = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** The user's own global ignore file, found by Avec itself (git is not asked: it would read their settings and HOME). */
const globalExcludes = (() => {
  const user = homedir();
  const xdg = process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME) ? process.env.XDG_CONFIG_HOME : join(user, '.config');
  for (const file of [join(user, '.gitconfig'), join(xdg, 'git', 'config')]) {
    const text = read(file, LIST_FILE, true);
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
  for (const raw of (read(join(common, 'config'), LIST_FILE) ?? '').split('\n')) {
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
      const target = /^gitdir:\s*(.+?)\s*$/m.exec(read(dotgit, SMALL_FILE, true) ?? '')?.[1];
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

/** The main checkout of a linked worktree: the folder whose own `.git` is the shared git folder. None for a bare one. */
export function mainCheckoutOf(root: string): string | undefined {
  const at = locate(root);
  if (!at || at.gitDir === at.common || basename(at.common) !== '.git') return undefined;
  const main = dirname(at.common);
  return locate(main)?.gitDir === at.common ? main : undefined;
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

/**
 * The commit a ref names, from the loose ref files and `packed-refs`. A reftable repository is asked in a locked-down
 * git in the project's own git folder: the one place its config is read, since git reads a reftable only by opening
 * the repository that holds it, and Avec's repository cannot borrow another's refs as it borrows objects. Every
 * setting that could run something is fixed in the environment, which wins over that config (`lockedGit`).
 */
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
  return packedRefs(at.common).get(ref);
}

/** git's null id: what a version records as `head` when its checkout has no commit yet, so the first one steps X up. */
export const NO_COMMIT = '0'.repeat(40);

/**
 * Which repository a checkout is, as a claim for the room (protocol repo.ts): the hashed ids of its root commits,
 * which every clone, fork and worktree of it shares. No commit yet: no roots. A shallow clone: its earliest commits are
 * not its roots, so it says so instead. `unknown` when git cannot be read in time: never sent as no claim at all,
 * which would read as an older Mac.
 * Kept per repository: roots change only when unrelated histories are merged in.
 */
export async function repoClaim(root: string): Promise<RepoClaim> {
  const unknown: RepoClaim = { roots: [], unknown: true };
  const at = locate(root);
  if (!at) return unknown;
  if (existsSync(join(at.common, 'shallow'))) return { roots: [], shallow: true };
  const head = headCommit(root);
  if (head === undefined) return unknown;
  if (head === NO_COMMIT) return { roots: [] };
  const key = `${at.common}\0${head}`;
  const kept = claims.get(key);
  if (kept) return kept;
  const roots = (args: string[]) => new Promise<string[] | undefined>((done) => execFile(GIT, (['--no-pager', 'rev-list', ...args, '--max-parents=0', head]), { cwd: at.root, env: cleanEnv({ GIT_DIR: at.gitDir }), encoding: 'utf8', maxBuffer: 1_000_000, timeout: 20_000 }, (error, stdout) => done(error ? undefined : stdout.split('\n').map((l) => l.trim()).filter((l) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(l)))));
  // The root HEAD's first-parent line starts from is the repository's own: it always goes in, whatever else the
  // history merged, so a history with more roots than the cap still matches the canvas it was made for.
  const [first, all] = await Promise.all([roots(['--first-parent']), roots([])]);
  if (!first?.length || !all?.length) return unknown;
  const hash = (id: string) => createHash('sha256').update(`avec-repo-root:${id}`).digest('hex');
  const picked = [...new Set([...first.map(hash), ...all.map(hash)])].slice(0, MAX_REPO_ROOTS);
  const claim = { roots: picked.sort() };
  if (claims.size > 32) claims.clear();
  claims.set(key, claim);
  return claim;
}
const claims = new Map<string, RepoClaim>();

/**
 * The project's claim beyond its checkout: the roots of HEAD and every local branch and tag (the root HEAD's first-parent
 * line starts from first), so a checkout of another history (gh-pages) still tells its project apart. Kept a minute
 * per repository and HEAD: refs move more often than HEAD's history does.
 */
export async function repoAllClaim(root: string): Promise<RepoClaim> {
  const unknown: RepoClaim = { roots: [], unknown: true };
  const at = locate(root);
  if (!at) return unknown;
  if (existsSync(join(at.common, 'shallow'))) return { roots: [], shallow: true };
  const head = headCommit(root);
  if (head === undefined) return unknown;
  const key = `${at.common}\0${head}`;
  const kept = allClaims.get(key);
  if (kept && Date.now() - kept.at < 60_000) return kept.claim;
  const roots = (args: string[]) => new Promise<string[] | undefined>((done) => execFile(GIT, (['--no-pager', 'rev-list', '--max-parents=0', ...args]), { cwd: at.root, env: cleanEnv({ GIT_DIR: at.gitDir }), encoding: 'utf8', maxBuffer: 4_000_000, timeout: 20_000 }, (error, stdout) => done(error ? undefined : stdout.split('\n').map((l) => l.trim()).filter((l) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(l)))));
  // Local branches and tags, and HEAD: never remotes, notes, stashes or other worktrees' HEADs, which a project that
  // only has the canvas's repository as a remote would otherwise share roots with. Past the cap, HEAD's first-parent
  // root first, then in git's walk order.
  const [first, all] = await Promise.all([head === NO_COMMIT ? Promise.resolve([]) : roots(['--first-parent', head]), roots(['--branches', '--tags', ...(head === NO_COMMIT ? [] : [head])])]);
  if (!first || !all) return unknown;
  const hash = (id: string) => createHash('sha256').update(`avec-repo-root:${id}`).digest('hex');
  const claim = { roots: [...new Set([...first.map(hash), ...all.map(hash)])].slice(0, MAX_ALL_ROOTS).sort() };
  if (allClaims.size > 32) allClaims.clear();
  allClaims.set(key, { claim, at: Date.now() });
  return claim;
}
const allClaims = new Map<string, { claim: RepoClaim; at: number }>();

/**
 * The commit HEAD points at, `NO_COMMIT` when HEAD names a branch that does not exist yet (a new repository, or
 * `git checkout --orphan`), or undefined when it cannot be told: a read that failed is never taken for "no commit".
 * A version's `head`.
 */
export function headCommit(root: string): string | undefined {
  try {
    const at = locate(root);
    if (!at) return undefined;
    const commit = headOf(root).commit;
    if (commit) return commit;
    return unborn(at) ? NO_COMMIT : undefined;
  } catch { return undefined; }
}

/**
 * Whether HEAD names a branch that is plainly not there: a valid branch name in HEAD, no loose ref of it at all, and a
 * packed-refs file that is absent or read whole without it. A reftable repository is only asked of git, whose failures
 * look like an absent branch: never taken as unborn.
 */
function unborn(at: Located): boolean {
  if (existsSync(join(at.common, 'reftable'))) return false;
  const text = read(join(at.gitDir, 'HEAD'))?.trim() ?? '';
  if (!text.startsWith('ref: ')) return false;
  const ref = text.slice(5).trim();
  if (!validRef(ref) || !ref.startsWith('refs/heads/')) return false;
  for (const base of new Set([at.common, at.gitDir])) {
    try { lstatSync(join(base, ref)); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
  }
  const packed = join(at.common, 'packed-refs');
  try { lstatSync(packed); } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
  const lines = read(packed, PACKED_REFS);
  return lines !== undefined && !lines.split('\n').some((line) => line.trim().split(' ')[1] === ref);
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

/**
 * What the private copy's own `.git` holds (tree.ts `writeGit`), read from the project's files as `headOf` reads them:
 * HEAD, its branch's commit and the tags, each name checked, and where its objects are. A reftable repository's tags
 * are left out. Undefined when the folder is no checkout.
 */
export function gitForCopy(root: string): { head: string; refs: Record<string, string>; objects: string; sha256: boolean } | undefined {
  const at = locate(root);
  if (!at) return undefined;
  const { branch, commit } = headOf(root);
  const refs: Record<string, string> = {};
  if (branch && commit) refs[`refs/heads/${branch}`] = commit;
  if (!existsSync(join(at.common, 'reftable'))) {
    for (const [name, oid] of packedRefs(at.common)) if (name.startsWith('refs/tags/') && validRef(name)) refs[name] = oid;
    const walkTags = (dir: string, prefix: string) => {
      let names: string[] = [];
      try { names = readdirSync(dir); } catch { return; }
      for (const name of names) {
        const ref = `${prefix}/${name}`;
        if (!validRef(ref)) continue;
        let st: Stats; try { st = lstatSync(join(dir, name)); } catch { continue; }
        if (st.isDirectory()) walkTags(join(dir, name), ref);
        else if (st.isFile()) { const oid = read(join(dir, name))?.trim(); if (oid && OID.test(oid)) refs[ref] = oid; }
      }
    };
    walkTags(join(at.common, 'refs', 'tags'), 'refs/tags');
  }
  const head = branch ? `ref: refs/heads/${branch}` : commit ?? '';
  if (!head) return undefined;
  return { head, refs, objects: join(at.common, 'objects'), sha256: (commit ?? '').length === 64 };
}

export function currentBranch(root: string): string {
  const head = headOf(root);
  return head.branch !== undefined ? branchLabel(head.branch) : head.commit?.slice(0, 7) ?? 'HEAD';
}

/** The longest branch name a lane keeps (the lane record's `branch` limit in protocol `shape.ts`). */
export const MAX_BRANCH = 300;

/**
 * A branch name as a lane records it: git allows up to 1024 bytes, the lane keeps the first `MAX_BRANCH` UTF-16 units
 * (as the shape counts them), never half a character.
 */
export function branchLabel(branch: string): string {
  if (branch.length <= MAX_BRANCH) return branch;
  const cut = branch.slice(0, MAX_BRANCH);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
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
  return execFileSync(GIT, ['--no-pager', ...args], { cwd: gitDir, env: cleanEnv({ GIT_DIR: gitDir }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: LOCKED_TIMEOUT_MS, maxBuffer: 1_000_000 }).trim();
}

/** A ref read from the project's own git takes no longer than this, or says nothing. */
const LOCKED_TIMEOUT_MS = 5_000;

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
  if (read(join(dir, 'project')) !== at.common) { rmSync(join(dir, 'project'), { force: true }); writeFileSync(join(dir, 'project'), at.common); }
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
  // A link or anything but a plain file is replaced, never written through.
  if (read(join(dir, 'config')) !== want) { rmSync(join(dir, 'config'), { force: true }); writeFileSync(join(dir, 'config'), want); }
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

/** A path in git's C-style quotes: `\`, `"` and control bytes escaped, everything else as it is. */
function cQuote(path: string): string {
  let out = '';
  for (const byte of Buffer.from(path, 'utf8')) {
    if (byte === 0x5c) out += '\\\\';
    else if (byte === 0x22) out += '\\"';
    else if (byte < 0x20 || byte === 0x7f) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(byte);
  }
  // Bytes above 0x7f were added one by one: put them back together as UTF-8.
  return `"${Buffer.from(out, 'latin1').toString('utf8')}"`;
}

/** The environment for git in Avec's repository of the checkout at `root`, with that folder as the work tree if asked. */
function avecEnv(root: string, work: boolean, extra: Record<string, string> = {}): { env: Record<string, string>; at: Located; repo: string } {
  const at = locate(root);
  if (!at) throw new Error(`${root} is not a git checkout.`);
  const { repo, format, project } = avecRepoOf(at);
  // The project's commits and trees, read as plain object files: nothing in them runs, and nothing is fetched.
  // Quoted the way git reads it, so a `:` (the list's separator) or any other character in the path is the path's own.
  const objects: Record<string, string> = project ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: cQuote(join(project, 'objects')) } : {};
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
export function avecGitAsync(root: string, args: string[], options: { work?: boolean; env?: Record<string, string>; input?: string; maxBuffer?: number; timeout?: number } = {}): Promise<string> {
  const { env } = avecEnv(root, options.work === true, options.env);
  return execAsync({ args, env, cwd: options.work ? root : gitHome(), ...(options.input !== undefined ? { input: options.input } : {}) }, options.maxBuffer, options.timeout);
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
function execAsync(step: Step, maxBuffer = 500_000_000, timeout = 0): Promise<string> {
  repair(step);
  return new Promise((done, fail) => {
    // Git runs at normal priority, also for background work: its calls are short, and a throttled one would hold up
    // what someone waits on behind it (measured: 7 ms a call normally, 41 ms lowered).
    const child = execFile(GIT, ['--no-pager', ...step.args], { cwd: step.cwd, env: step.env, encoding: 'utf8', maxBuffer, timeout }, (error, stdout, stderr) => {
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
 * so a change inside it is a change. Only a folder that is one of Avec's own lanes for this repository (registered
 * before any mark) and that the project's shared git folder lists as one of its worktrees is left out, as a checkout
 * of its own: never because of what the folder itself, or a listing, says.
 *
 * By default every file is hashed. With `keep`, a file whose size, times and inode are what they were when Avec last
 * hashed it here is not hashed again: a hint for what changed, never what decides whether something may run.
 */
export function snapshot(root: string, keep?: string | true): string {
  return drive(snapshotSteps(root, !!keep));
}

/**
 * The same, off the event loop. Every file hashed by default: it is what decisions use. With `keep`, the hint above
 * (a file whose size, times, inode and mode are unchanged, and that did not change in the two seconds before it was
 * last hashed, is not hashed again): for what only names a tree, such as which build an agent's call may reuse, where a
 * big project would otherwise pay seconds a call (20,000 files: 1.7 s hashed, 0.27 s with the hint, measured). Never
 * while the repository is tidied.
 */
export function snapshotAsync(root: string, keep = false): Promise<string> {
  const { repo } = avecEnv(root, false);
  return reading(repo, () => driveAsync(snapshotSteps(root, keep)));
}

/** Per Avec repository: reads in flight, and a tidy that waits for them and holds new ones back. */
const gates = new Map<string, { readers: number; tidy?: Promise<void>; idle?: () => void }>();
async function reading<T>(repo: string, run: () => Promise<T>): Promise<T> {
  for (let g = gates.get(repo); g?.tidy; g = gates.get(repo)) await g.tidy;
  const gate = gates.get(repo) ?? { readers: 0 };
  gates.set(repo, gate);
  gate.readers++;
  try { return await run(); } finally { if (--gate.readers === 0) gate.idle?.(); }
}
async function tidying<T>(repo: string, run: () => Promise<T>): Promise<T> {
  for (let g = gates.get(repo); g?.tidy; g = gates.get(repo)) await g.tidy;
  const gate = gates.get(repo) ?? { readers: 0 };
  gates.set(repo, gate);
  let release!: () => void;
  gate.tidy = new Promise((r) => (release = r));
  try {
    if (gate.readers) await new Promise<void>((r) => (gate.idle = r));
    gate.idle = undefined;
    return await run();
  } finally {
    gate.tidy = undefined;
    // What the hint remembers may name objects the tidy removed: it starts again.
    seen.delete(repo);
    release();
  }
}

const nfc = mac ? (s: string) => s.normalize('NFC') : (s: string) => s;
const ALWAYS = new Set(['.gitignore', '.gitattributes']);

/**
 * The checkouts Avec itself knows as worktrees of the repository whose shared git folder is `common` (its lanes,
 * registered before any mark): set by lanes.ts. Only these are left out of a snapshot, and only where the repository
 * lists them too; a folder's own `.git`, or a listing a chat planted, leaves nothing out.
 */
let known: (common: string) => Set<string> = () => new Set();
export function useKnownCheckouts(provider: (common: string) => Set<string>): void {
  known = provider;
}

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
  // Not while the repository is tidied: what the hint remembers may be going (a sync read cannot wait for it).
  const busy = !!gates.get(repo)?.tidy;
  const cache = hint && !busy ? seen.get(repo) : undefined;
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

    const lanes = known(at.common);
    const skip = new Set([...ownCheckouts([at.common, repo])].filter((dir) => lanes.has(dir)));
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
        // One path a line, and git drops a carriage return at a line's end: such a path is copied first.
        if (!f.link && !/[\n\r]/.test(f.abs)) return f.abs;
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
    if (hint && !busy) {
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

/** A pick that would destroy or misplace something: nothing was written. The message names the files. */
export class PickRefused extends Error {}

/** A blob's bytes from Avec's repository of the checkout at `root`, off the event loop. */
function blob(root: string, oid: string): Promise<Buffer> {
  const { env } = avecEnv(root, false);
  const step: Step = { args: ['cat-file', 'blob', oid], env, cwd: gitHome() };
  repair(step);
  return new Promise((done, fail) => execFile(GIT, ['--no-pager', ...step.args], { cwd: step.cwd, env, encoding: 'buffer', maxBuffer: 500_000_000 }, (error, out) => (error ? fail(error) : done(out))));
}

/**
 * Writes bytes as a file by way of a new file beside it: renamed over it, or (`fresh`) linked into place, which
 * fails rather than replace anything that appeared there meanwhile.
 */
function writeBeside(file: string, bytes: Buffer, mode: number, fresh: boolean): void {
  const temp = join(dirname(file), `.${basename(file)}.avec-${process.pid}-${Math.random().toString(36).slice(2, 10)}`);
  try {
    writeFileSync(temp, bytes, { mode, flag: 'wx' });
    chmodSync(temp, mode);
    if (fresh) { linkSync(temp, file); rmSync(temp, { force: true }); } else renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** The mode a file gets: a replaced file keeps its own, with the take's executable bit. */
function modeFor(gitMode: string, had?: number): number {
  const exec = gitMode === '100755';
  if (had === undefined) return exec ? 0o755 : 0o644;
  const own = had & 0o777;
  return exec ? own | ((own & 0o444) >> 2) : own & ~0o111;
}

/** What git itself refuses as a `.git` on a Mac or Windows disk (core.protectHFS, core.protectNTFS): case, ignorable characters, trailing dots and spaces, `git~1`, a stream name. */
const IGNORABLE = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;
const isGitName = (segment: string) => segment.split('\\').some((part) => /^(\.git|git~1)([. ]*$|:)/.test(part.replace(IGNORABLE, '').toLowerCase()));

/**
 * Brings a take's change (from the tree it started at, `from`, to its own, `to`) into the working copy only; the
 * person's index and branch are left alone. All or nothing, and nothing that is in no version is ever lost:
 *
 * - every file it touches is checked first: one it adds that is already on disk (an ignored `.env`, say), one it
 *   changes or removes that changed on disk since `from` (unless the two edits merge cleanly), a link, a folder that
 *   would become a file or the other way, or anything in a `.git` folder refuses the whole pick, naming the files;
 * - then the working copy as it is is kept as a version in Avec's repository (`refs/avec/picks/…`), so a pick can be
 *   undone, and each file is written beside itself and renamed into place;
 * - a failure part way puts back every file already written, from that version.
 *
 * Git never writes the folder, so no attribute converts or filters what lands there.
 */
export async function pickIntoWorkTree(root: string, from: string, to: string, options: { afterWrite?: (path: string) => void } = {}): Promise<{ saved?: string }> {
  const parts = (await avecGitAsync(root, ['diff-tree', '-r', '-z', '--no-renames', from, to])).split('\0');
  const changes: { oldMode: string; newMode: string; oldOid: string; newOid: string; status: string; path: string }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const head = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) (\w)/.exec(parts[i]!);
    if (!head) throw new Error('git gave a change Avec could not read.');
    changes.push({ oldMode: head[1]!, newMode: head[2]!, oldOid: head[3]!, newOid: head[4]!, status: head[5]!, path: parts[i + 1]! });
  }
  if (!changes.length) return {};
  const now = await snapshotAsync(root);
  const disk = new Map<string, { mode: string; oid: string }>();
  for (const entry of (await avecGitAsync(root, ['ls-tree', '-r', '-z', '--full-tree', now])).split('\0')) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (m) disk.set(m[3]!, { mode: m[1]!, oid: m[2]! });
  }
  const present: string[] = [], changed: string[] = [], shape: string[] = [];
  const plan: { path: string; write?: { mode: string; oid: string }; seen?: { oid: string; mode: number } }[] = [];
  const none = /^0+$/;
  for (const c of changes) {
    const segments = c.path.split('/');
    if (isAbsolute(c.path) || segments.some((s) => s === '' || s === '.' || s === '..' || isGitName(s)) || c.oldMode === '120000' || c.newMode === '120000') { shape.push(c.path); continue; }
    // Every folder on the way is a folder (not a link, not a file).
    let blocked = false;
    for (let i = 1; i < segments.length && !blocked; i++) {
      try { if (!lstatSync(join(root, ...segments.slice(0, i))).isDirectory()) blocked = true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    if (blocked) { shape.push(c.path); continue; }
    let stat: Stats | undefined;
    try { stat = lstatSync(join(root, c.path)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (stat && !stat.isFile()) { shape.push(c.path); continue; }
    const on = disk.get(c.path);
    if (none.test(c.oldOid)) {
      // Added by the take.
      if (!stat) plan.push({ path: c.path, write: { mode: c.newMode, oid: c.newOid } });
      else if (on && on.oid === c.newOid && on.mode === c.newMode) { /* Already there, as the take has it. */ }
      else present.push(c.path);
      continue;
    }
    if (!stat || !on) { if (none.test(c.newOid) && !stat) continue; changed.push(c.path); continue; }
    if (on.oid === c.oldOid && on.mode === c.oldMode) {
      const seen = { oid: on.oid, mode: stat.mode };
      plan.push(none.test(c.newOid) ? { path: c.path, seen } : { path: c.path, write: { mode: c.newMode, oid: c.newOid }, seen });
      continue;
    }
    // Both changed it: brought in only where the two edits merge cleanly.
    if (!none.test(c.newOid) && on.mode === c.oldMode) {
      try {
        const merged = (await avecGitAsync(root, ['merge-file', '--object-id', on.oid, c.oldOid, c.newOid])).trim();
        if (OID.test(merged)) { plan.push({ path: c.path, write: { mode: c.newMode, oid: merged }, seen: { oid: on.oid, mode: stat.mode } }); continue; }
      } catch { /* A conflict. */ }
    }
    changed.push(c.path);
  }
  const list = (paths: string[]) => paths.slice(0, 6).join(', ') + (paths.length > 6 ? ` and ${paths.length - 6} more` : '');
  const why = [
    present.length ? `It would replace files that are in no version: ${list(present)}.` : '',
    changed.length ? `These files changed in the project since the takes started: ${list(changed)}.` : '',
    shape.length ? `It would write through a link, turn a folder into a file or a file into a folder, or touch a .git folder: ${list(shape)}.` : '',
  ].filter(Boolean);
  if (why.length) throw new PickRefused(why.join(' '));
  if (!plan.length) return {};

  // The working copy as it is, kept before anything is written: what a pick replaces can always be had back.
  const time = Date.now();
  const saved = keepTree(root, now, `picks/${time}/before`, 'avec: the working copy before a pick');
  const realRoot = realpathSync.native(root);
  /** Each file written, with what was there before (`before`) and exactly what the pick left (`wrote`, absent for a removal). */
  const done: { step: (typeof plan)[number]; before?: Buffer; wrote?: { bytes: Buffer; mode: number } }[] = [];
  const made: string[] = [];
  /**
   * The file's folder, folder by folder, none of them a link, and inside the project once resolved. Made where missing
   * (`make`); else undefined when one is missing. Synchronous, so nothing changes between this and the write after it.
   */
  const folderOf = (path: string, make = true): string | undefined => {
    const segments = path.split('/').slice(0, -1);
    for (let i = 1; i <= segments.length; i++) {
      const dir = join(root, ...segments.slice(0, i));
      let st: Stats | undefined;
      try { st = lstatSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (!st) { if (!make) return undefined; mkdirSync(dir); made.push(dir); st = lstatSync(dir); }
      if (!st.isDirectory()) throw new PickRefused(`A folder on the way to ${path} became a link or a file while the pick was being written.`);
    }
    const dir = join(root, ...segments);
    const real = realpathSync.native(dir);
    const want = join(realRoot, ...segments);
    if (real !== want && real.toLowerCase() !== want.toLowerCase()) throw new PickRefused(`The folder of ${path} now leads outside the project.`);
    return dir;
  };
  /** The file is exactly these bytes with this mode (permission bits), or absent when `want` is undefined. Synchronous. */
  const isExactly = (file: string, want: { bytes: Buffer; mode: number } | undefined): boolean => {
    let st: Stats | undefined;
    try { st = lstatSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (!want) return !st;
    return !!st?.isFile() && (st.mode & 0o7777) === want.mode && readFileSync(file).equals(want.bytes);
  };
  try {
    for (const step of plan) {
      // Read from git first: from the check below to the rename, nothing awaits, so an edit cannot slip in between.
      const before = step.seen ? await blob(root, step.seen.oid) : undefined;
      const bytes = step.write ? await blob(root, step.write.oid) : undefined;
      const dir = folderOf(step.path)!;
      const file = join(dir, basename(step.path));
      // Checked again as it is written: an edit made since the check is never written over.
      if (!isExactly(file, step.seen ? { bytes: before!, mode: step.seen.mode & 0o7777 } : undefined)) throw new PickRefused(`${step.path} changed while the pick was being written, so nothing was brought in.`);
      const mode = bytes ? modeFor(step.write!.mode, step.seen?.mode) : 0;
      if (bytes) writeBeside(file, bytes, mode, !step.seen);
      else rmSync(file);
      done.push({ step, ...(before ? { before } : {}), ...(bytes ? { wrote: { bytes, mode } } : {}) });
      options.afterWrite?.(step.path);
    }
  } catch (error) {
    // Put back only what is still exactly as the pick left it, through the same folder checks as the write. Anything
    // changed since (the owner's edit, a file made again, a folder turned into a link) is left as it is, and named.
    const left: string[] = [];
    for (const { step, before, wrote } of done.reverse()) {
      try {
        const dir = folderOf(step.path, false);
        const file = dir && join(dir, basename(step.path));
        if (!file || !isExactly(file, wrote)) { left.push(step.path); continue; }
        if (!step.seen) rmSync(file);
        else writeBeside(file, before!, step.seen.mode & 0o7777, !wrote);
      } catch (undo) {
        left.push(step.path);
        if (!(undo instanceof PickRefused)) console.error(`${new Date().toISOString()} could not put back ${step.path} after a failed pick (kept on ${saved}): ${undo instanceof Error ? undo.message : undo}`);
      }
    }
    for (const dir of made.reverse()) try { rmdirSync(dir); } catch { /* Not empty: something else is in it now. */ }
    if (left.length && error instanceof Error) error.message += ` These were left as they are, since they or their folder changed after the pick wrote them: ${list(left)}. The project as it was before the pick is kept on ${saved}.`;
    throw error;
  }
  // What the pick left, as the version before it with these files changed: `avec picks restore` goes back from it.
  try {
    const index = join(mkdtempSync(join(tmpdir(), 'avec-pick-')), 'index');
    const env = { GIT_INDEX_FILE: index };
    avecGit(root, ['read-tree', now], { env });
    const zero = now.replace(/./g, '0');
    avecGit(root, ['update-index', '-z', '--index-info'], { env, input: plan.map((step) => step.write ? `${step.write.mode} ${step.write.oid}\t${step.path}\0` : `0 ${zero}\t${step.path}\0`).join('') });
    keepTree(root, avecGit(root, ['write-tree'], { env }).trim(), `picks/${time}/after`, 'avec: the working copy after a pick');
    rmSync(dirname(index), { recursive: true, force: true });
  } catch (error) {
    console.error(`${new Date().toISOString()} the pick is in, but what it left could not be kept, so it cannot be restored by Avec: ${error instanceof Error ? error.message : error}`);
  }
  return { saved };
}

/** The picks Avec can take back in a project, newest first: when, and the files each changed. */
export async function listPicks(root: string): Promise<{ time: number; files: string[] }[]> {
  const out: { time: number; files: string[] }[] = [];
  const refs = (await avecGitAsync(root, ['for-each-ref', '--format=%(refname)', 'refs/avec/picks/'])).split('\n').filter((r) => r.endsWith('/after'));
  for (const ref of refs) {
    const time = Number(ref.split('/')[3]);
    const files = (await avecGitAsync(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', `refs/avec/picks/${time}/before^{tree}`, `${ref}^{tree}`])).split('\0').filter(Boolean);
    out.push({ time, files });
  }
  return out.sort((a, b) => b.time - a.time);
}

/**
 * Takes a pick back: the files it changed go back to what they were before it, all or nothing, by the same rules as
 * a pick. A file changed since the pick is never written over (unless the two edits merge cleanly): it refuses.
 */
export async function restorePick(root: string, time: number): Promise<void> {
  const tree = async (side: string) => {
    try { return (await avecGitAsync(root, ['rev-parse', '--verify', '--quiet', `refs/avec/picks/${time}/${side}^{tree}`])).trim(); } catch { throw new PickRefused('Avec has no such pick to take back. `avec picks` lists them.'); }
  };
  const before = await tree('before'), after = await tree('after');
  await pickIntoWorkTree(root, after, before);
}

/**
 * Whether a pick can still be taken back without writing over anything: its saved trees are still kept, and every
 * file it changed is still exactly as it left it. Undefined when it can; else why not, in plain words.
 */
export async function pickUndoable(root: string, time: number): Promise<string | undefined> {
  const tree = async (side: string) => { try { return (await avecGitAsync(root, ['rev-parse', '--verify', '--quiet', `refs/avec/picks/${time}/${side}^{tree}`])).trim(); } catch { return undefined; } };
  const before = await tree('before'), after = await tree('after');
  if (!before || !after) return 'Avec no longer keeps what was there before that pick.';
  const parts = (await avecGitAsync(root, ['diff-tree', '-r', '-z', '--no-renames', before, after])).split('\0');
  const left = new Map<string, string | undefined>();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const head = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) \w/.exec(parts[i]!);
    if (head) left.set(parts[i + 1]!, /^0+$/.test(head[2]!) ? undefined : `${head[1]} ${head[2]}`);
  }
  const now = await snapshotAsync(root);
  const disk = new Map<string, string>();
  for (const entry of (await avecGitAsync(root, ['ls-tree', '-r', '-z', '--full-tree', now])).split('\0')) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (m && left.has(m[3]!)) disk.set(m[3]!, `${m[1]} ${m[2]}`);
  }
  const changed = [...left].filter(([path, want]) => disk.get(path) !== want).map(([path]) => path);
  return changed.length ? `${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ' and others' : ''} changed since the pick.` : undefined;
}

/**
 * Keeps Avec's repository for a project from only growing: drops every ref under `refs/avec/` that `keep` does not
 * want, points a ref at each tree in `trees` (what stills were drawn from, what running turns started from), then packs what is kept and removes what
 * nothing reaches and nothing has touched for an hour (a snapshot being taken now is never touched). Off the event
 * loop.
 */
export function tidyAvecRepo(root: string, keep: (ref: string) => boolean, trees: string[], expire = '1.hour.ago'): Promise<{ dropped: number }> {
  return tidying(avecEnv(root, false).repo, () => tidyNow(root, keep, trees, expire));
}
async function tidyNow(root: string, keep: (ref: string) => boolean, trees: string[], expire: string): Promise<{ dropped: number }> {
  const refs = (await avecGitAsync(root, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/avec/'])).split('\n').filter(Boolean).map((l) => l.split(' ') as [string, string]);
  const want = new Set(trees.filter((t) => OID.test(t)));
  const lines: string[] = [];
  const pickTime = (ref: string) => Number(ref.split('/')[3]);
  const lastPicks = new Set([...new Set(refs.map(([ref]) => ref).filter((ref) => ref.startsWith('refs/avec/picks/')).map(pickTime))].sort((a, b) => b - a).slice(0, 10));
  for (const [ref] of refs) {
    if (ref.startsWith('refs/avec/picks/')) { if (!lastPicks.has(pickTime(ref))) lines.push(`delete ${ref}`); continue; }
    if (ref.startsWith('refs/avec/trees/')) { if (!want.delete(ref.slice('refs/avec/trees/'.length))) lines.push(`delete ${ref}`); continue; }
    if (ref.startsWith('refs/avec/stills/')) { lines.push(`delete ${ref}`); continue; }
    if (!keep(ref)) lines.push(`delete ${ref}`);
  }
  for (const tree of want) {
    try { if ((await avecGitAsync(root, ['cat-file', '-t', tree])).trim() === 'tree') lines.push(`update refs/avec/trees/${tree} ${tree}`); } catch { /* Gone already. */ }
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

/** Committed-or-not answers by checkout, commit and path, so a status asked every second reads git once per commit. */
const inHead = new Map<string, boolean>();
/**
 * Of `paths` (relative to the checkout), those that are in its folder but not in its HEAD commit: what its owner still
 * has to commit. Read in Avec's repository from the project's objects; nothing when there is no commit yet or git
 * cannot say.
 */
export function notCommitted(root: string, paths: string[]): string[] {
  let commit: string | undefined;
  try { commit = headOf(root).commit; } catch { return []; }
  if (!commit) return [];
  return paths.filter((path) => {
    if (!existsSync(join(root, path))) return false;
    const key = `${root}\0${commit}\0${path}`;
    let has = inHead.get(key);
    if (has === undefined) {
      try { has = avecGit(root, ['ls-tree', '--name-only', commit, '--', path]).trim() === path; } catch { return false; }
      inHead.set(key, has);
      if (inHead.size > 200) inHead.delete(inHead.keys().next().value!);
    }
    return !has;
  });
}

/** The commit two commits share, in Avec's repository reading the project's objects. */
export function mergeBase(root: string, a: string, b: string): string {
  return avecGit(root, ['merge-base', a, b]).trim();
}

/** How far a version is from the base (protocol `VersionBase`), as `baseDistance` measures it. */
export interface Distance { branch: string; commit: string; against?: 'room'; head: string; ahead: number; behind: number; files: number; landed?: true }

/** Avec's own ignore file in a checkout (lanes.ts `contextDir`). */
const AVEC_IGNORE = '.avec/.gitignore';
/** A branch changing more files than this is never called merged by reading its files in main (`landed`). */
const LANDED_MAX_FILES = 2_000;
/** Each git command measuring a distance takes no longer than this: a branch far from main on a huge repository says nothing. */
const DISTANCE_TIMEOUT_MS = 20_000;
/** Distances already measured, by the version's HEAD, what it was measured against (whose, which branch, which commit) and its tree. */
const distances = new Map<string, Distance>();
const KEPT_DISTANCES = 500;

/**
 * How far a version is from the base (docs/PLAN.md "Two people, one project", slice 4): commits ahead and behind from
 * HEAD, and files that differ between where they part and the version's tree (edits not committed included).
 * Measured against `room` (the commit of the base checkout the room picked, on its `branch`) when this Mac has that
 * commit; else against this checkout's own copy of the default branch: the first of main, master and trunk it has,
 * as a local branch or else as `origin`'s. Off the event loop, each command with a time limit, and kept, so a version
 * of the same HEAD and tree is not measured twice. Undefined when there is nothing to measure against, no commit yet,
 * or git cannot say in time.
 */
export async function baseDistance(root: string, tree: string, room?: { branch: string; commit: string }, versionHead?: string): Promise<Distance | undefined> {
  try {
    const at = locate(root);
    // The version's own commit when it is known: the checkout may have moved on since the version was made.
    const head = versionHead !== undefined ? (OID.test(versionHead) ? versionHead : undefined) : headOf(root).commit;
    if (!at || !head) return undefined;
    const git = (args: string[]) => avecGitAsync(root, args, { timeout: DISTANCE_TIMEOUT_MS, maxBuffer: 50_000_000 });
    const has = async (commit: string) => { try { return (await git(['cat-file', '-t', commit])).trim() === 'commit'; } catch { return false; } };
    const keyOf = (a: { branch: string; commit: string; room?: true }) => `${head}>${a.room ? 'room' : 'own'}:${a.branch}:${a.commit}>${tree}`;
    let against: { branch: string; commit: string; room?: true } | undefined;
    if (room && DEFAULT_BRANCHES.includes(room.branch) && OID.test(room.commit)) {
      // Measured against this commit before: no need to ask git whether it has it.
      const kept = distances.get(keyOf({ ...room, room: true }));
      if (kept) return kept;
      if (await has(room.commit)) against = { ...room, room: true };
    }
    for (const branch of DEFAULT_BRANCHES) {
      if (against) break;
      const commit = resolveRef(at, `refs/heads/${branch}`) ?? resolveRef(at, `refs/remotes/origin/${branch}`);
      if (commit) against = { branch, commit };
    }
    if (!against) return undefined;
    const key = keyOf(against);
    const kept = distances.get(key);
    if (kept) return kept;
    const parted = (await git(['merge-base', head, against.commit])).trim();
    if (!OID.test(parted)) return undefined;
    const count = async (range: string) => Math.min(MAX_DISTANCE, Number((await git(['rev-list', '--count', range])).trim()));
    // Avec's own ignore file for the agent's pictures (`.avec/.gitignore`, made when a checkout is registered) is not
    // the person's work: added and never committed, it does not count, or no checkout would ever read as clean.
    const status = (await git(['diff-tree', '-r', '-z', '--name-status', '--no-renames', `${parted}^{tree}`, tree])).split('\0').filter(Boolean);
    const changed: string[] = [];
    for (let i = 0; i + 1 < status.length; i += 2) if (!(status[i] === 'A' && status[i + 1] === AVEC_IGNORE)) changed.push(status[i + 1]!);
    const files = changed.length;
    const [ahead, behind] = await Promise.all([count(`${against.commit}..${head}`), count(`${head}..${against.commit}`)]);
    if (!Number.isInteger(ahead) || !Number.isInteger(behind)) return undefined;
    // Squashed or rebased in: still ahead by its own commits, but every file it changed reads the same in the default
    // branch's commit. Only for a branch with work, and a bounded one: a huge change is never called merged by this.
    // Its own try: a slow or oversized answer here leaves the branch not landed, and the rest of the measurement stands.
    let landed = false;
    if (ahead > 0 && files > 0 && files <= LANDED_MAX_FILES) {
      try {
        const differs = new Set((await git(['diff-tree', '-r', '-z', '--name-only', '--no-renames', `${against.commit}^{tree}`, tree])).split('\0').filter(Boolean));
        landed = changed.every((path) => !differs.has(path));
      } catch { landed = false; }
    }
    const found: Distance = { branch: against.branch, commit: against.commit, ...(against.room ? { against: 'room' as const } : {}), head, ahead, behind, files: Math.min(MAX_DISTANCE, files), ...(landed ? { landed: true as const } : {}) };
    distances.set(key, found);
    if (distances.size > KEPT_DISTANCES) distances.delete(distances.keys().next().value!);
    return found;
  } catch { /* Shallow, unrelated histories, a missing object, too slow: nothing said. */ }
  return undefined;
}

/** Paths relative to `root` of `path`, or undefined when outside it. */
export function within(root: string, path: string): string | undefined {
  const rel = relative(root, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : undefined;
}
