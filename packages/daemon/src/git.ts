// Git is the source of truth for what changed. A snapshot is the whole working copy as a git tree,
// taken through a private index so the person's own index, stash and branches are never touched.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import type { ChangedFile } from '@avec/protocol';

/**
 * Every git command the daemon runs on a project goes through here. A project's own git settings may name programs
 * (an fsmonitor, a filter, a hook, a diff driver, a pager, an editor, a credential helper, a proxy), and a chat that
 * was handed someone's words can write them into `.git/config`: none may run. So the user's system and global
 * settings are not read (only their global ignore file is kept), every setting that runs something is set to
 * nothing on the command line (which wins over any file, includes too), and every filter the project defines is
 * emptied by name before a command that could run one.
 */
export function git(cwd: string, args: string[], env: Record<string, string> = {}, filters?: string[]): string {
  const command = gitCommand(cwd, args, filters);
  return execFileSync('git', command.args, { cwd, env: { ...process.env, ...command.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Settings that run a program, set to run none. Passed on to any git a command starts (submodules) by git itself. */
const SAFE = [
  'core.fsmonitor=false', 'core.hooksPath=/dev/null', 'core.untrackedCache=false', 'core.trustctime=true', 'core.checkStat=default',
  'core.splitIndex=false', 'core.sshCommand=false', 'core.askPass=', 'core.pager=cat', 'core.editor=false', 'core.gitProxy=',
  'core.alternateRefsCommand=', 'credential.helper=', 'protocol.allow=never', 'diff.external=', 'commit.gpgSign=false',
  'tag.gpgSign=false', 'gc.auto=0', 'maintenance.auto=false', 'submodule.recurse=false', 'uploadpack.packObjectsHook=',
].flatMap((setting) => ['-c', setting]);

/** No system or global settings, no prompts, no optional writes. */
const SAFE_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };

/** The user's own global ignore file, read once from their own settings (never the project's), so snapshots keep ignoring it. */
const globalExcludes = (() => {
  try {
    const path = execFileSync('git', ['config', '--global', '--path', '--get', 'core.excludesFile'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], cwd: tmpdir() }).trim();
    return path ? ['-c', `core.excludesFile=${path}`] : [];
  } catch {
    return [];
  }
})();

/** The arguments and environment for a git command on a project, for a caller that starts git itself. */
export function gitCommand(cwd: string, args: string[], filters = emptiedFilters(cwd)): { args: string[]; env: Record<string, string> } {
  // Any command may run a filter (even `write-tree` does, for a file it is unsure of), so every one gets them emptied.
  const extra = filters;
  // A diff never runs an external diff or a text conversion the project names.
  const rest = args[0] === 'diff' ? ['diff', '--no-ext-diff', '--no-textconv', ...args.slice(1)] : args;
  return { args: ['--no-pager', ...SAFE, ...globalExcludes, ...extra, ...rest], env: SAFE_ENV };
}

/** Every filter the project's settings define, emptied: reading the settings runs nothing. */
export function emptiedFilters(cwd: string): string[] {
  let names: string;
  try {
    names = execFileSync('git', ['--no-pager', ...SAFE, 'config', '--null', '--name-only', '--get-regexp', '^filter\\.'], { cwd, env: { ...process.env, ...SAFE_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    // None defined: git says so by exiting 1 with nothing written. Any other failure leaves the filters unknown, and
    // so nothing runs: the caller fails (and a held project stays held).
    const status = (error as { status?: number }).status;
    if (status === 1 && !String((error as { stdout?: string }).stdout ?? '').trim()) return [];
    throw new Error(`Avec could not read the repository's git settings: ${String((error as { stderr?: string }).stderr ?? error).split('\n')[0]}`);
  }
  const drivers = new Set(names.split('\0').filter(Boolean).map((key) => key.slice('filter.'.length, key.lastIndexOf('.'))).filter(Boolean));
  return [...drivers].flatMap((name) => ['clean', 'smudge', 'process'].flatMap((key) => ['-c', `filter.${name}.${key}=`]).concat(['-c', `filter.${name}.required=false`]));
}

/** The root of the checkout that holds `cwd`, or undefined when it is not in a git repository. */
export function repoRoot(cwd: string): string | undefined {
  try {
    return git(cwd, ['rev-parse', '--show-toplevel']);
  } catch {
    return undefined;
  }
}

export function currentBranch(root: string): string {
  return git(root, ['branch', '--show-current']) || git(root, ['rev-parse', '--short', 'HEAD']);
}

export function headSubject(root: string): string {
  try {
    return git(root, ['log', '-1', '--format=%s']);
  } catch {
    return 'No commits yet';
  }
}

/**
 * The working copy as a tree: tracked and untracked files, without ignored ones. By default through a brand-new index
 * from HEAD, which every file is hashed into: nothing a chat left anywhere (an index entry marked unchanged, a time
 * put back) can hide a change. With `keep`, through an index kept in that folder between snapshots, so git rehashes
 * only files whose size or time changed: a hint for what changed, never what decides whether something may run. It is
 * reset to HEAD each time, keeping only what git knows of each file, and taken afresh when it cannot be used.
 */
export function snapshot(root: string, keep?: string): string {
  // The project's filters, read once for this snapshot's commands.
  const filters = emptiedFilters(root);
  const run = (args: string[], env: Record<string, string> = {}) => git(root, args, env, filters);
  const nested = nestedWorktrees(root, filters).map((rel) => `:(exclude,literal)${rel}`);
  let head = '';
  try { head = run(['rev-parse', '--verify', '-q', 'HEAD']); } catch { /* No commits yet. */ }
  const take = (index: string, reuse: boolean): string => {
    const env = { GIT_INDEX_FILE: index };
    if (head && reuse) {
      try { run(['read-tree', '-m', head], env); } catch { rmSync(index, { recursive: true, force: true }); run(['read-tree', head], env); }
    } else if (head) run(['read-tree', head], env);
    // A worktree of the same repository cut inside this folder is a checkout of its own, with its own versions: it is
    // never part of this one's tree (else cutting one would change the project's).
    run(['add', '-A', '--', '.', ...nested], env);
    return run(['write-tree'], env);
  };
  if (keep) {
    let real = root;
    try { real = realpathSync(root); } catch { /* Read as given. */ }
    const index = join(keep, `${createHash('sha1').update(real).digest('hex').slice(0, 20)}.index`);
    try {
      mkdirSync(keep, { recursive: true });
      if (!existsSync(index) || !statSync(index).isFile()) rmSync(index, { recursive: true, force: true });
      return take(index, existsSync(index));
    } catch {
      // A kept index that cannot be used is dropped, and this snapshot is taken afresh.
      try { rmSync(index, { recursive: true, force: true }); rmSync(`${index}.lock`, { force: true }); } catch { /* Left as it is. */ }
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'avec-index-'));
  try {
    return take(join(dir, 'index'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The other worktrees of this checkout's repository that lie inside its folder, as paths relative to it. */
function nestedWorktrees(root: string, filters?: string[]): string[] {
  let list: string;
  try {
    list = git(root, ['worktree', 'list', '--porcelain'], {}, filters);
  } catch {
    return [];
  }
  const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
  const base = real(root);
  return list.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => relative(base, real(line.slice('worktree '.length))))
    .filter((rel) => rel && !rel.startsWith('..') && !isAbsolute(rel));
}

/** Files that differ between two trees. */
export function diffTrees(root: string, from: string, to: string): { path: string; status: ChangedFile['status'] }[] {
  if (from === to) return [];
  return git(root, ['diff-tree', '-r', '--name-status', '--no-renames', from, to])
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status, ...path] = line.split('\t');
      return { status: (status ?? 'M').charAt(0) as ChangedFile['status'], path: path.join('\t') };
    });
}

/** Keeps a tree reachable on a private ref, so git never collects it. Returns the ref. */
export function keepTree(root: string, tree: string, name: string, message: string): string {
  let parents: string[] = [];
  try {
    parents = ['-p', git(root, ['rev-parse', 'HEAD'])];
  } catch {
    // No commits yet.
  }
  const identity = { GIT_AUTHOR_NAME: 'Avec', GIT_AUTHOR_EMAIL: 'avec@localhost', GIT_COMMITTER_NAME: 'Avec', GIT_COMMITTER_EMAIL: 'avec@localhost' };
  const commit = git(root, ['commit-tree', tree, ...parents, '-m', message], identity);
  const ref = `refs/avec/${name}`;
  git(root, ['update-ref', ref, commit]);
  return ref;
}
