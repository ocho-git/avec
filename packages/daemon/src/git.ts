// Git is the source of truth for what changed. A snapshot is the whole working copy as a git tree,
// taken through a private index so the person's own index, stash and branches are never touched.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import type { ChangedFile } from '@avec/protocol';

export function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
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
 * The working copy as a tree: tracked and untracked files, without ignored ones. Taken through a private index kept
 * per checkout between snapshots, so git rehashes only files whose size or time changed (a fresh index rehashed every
 * file: about 140 ms for 4,000). It is started again from HEAD whenever HEAD moves, and when it cannot be used.
 */
export function snapshot(root: string): string {
  const dir = join(tmpdir(), 'avec-index');
  mkdirSync(dir, { recursive: true });
  let real = root;
  try { real = realpathSync(root); } catch { /* Read as given. */ }
  const name = join(dir, createHash('sha1').update(real).digest('hex').slice(0, 20));
  const env = { GIT_INDEX_FILE: `${name}.index` };
  let head = '';
  try { head = git(root, ['rev-parse', '--verify', '-q', 'HEAD']); } catch { /* No commits yet. */ }
  const take = (): string => {
    if (!existsSync(env.GIT_INDEX_FILE) || readText(`${name}.head`) !== head) {
      rmSync(env.GIT_INDEX_FILE, { force: true });
      // A repository with no commits yet starts from an empty index.
      if (head) git(root, ['read-tree', head], env);
      writeFileSync(`${name}.head`, head);
    }
    // A worktree of the same repository cut inside this folder is a checkout of its own, with its own versions: it is
    // never part of this one's tree (else cutting one would change the project's).
    git(root, ['add', '-A', '--', '.', ...nestedWorktrees(root).map((rel) => `:(exclude,literal)${rel}`)], env);
    return git(root, ['write-tree'], env);
  };
  try {
    return take();
  } catch (error) {
    // A kept index that went bad (or another process holding its lock): once more from HEAD, else it fails as it is.
    try { if (Date.now() - statSync(`${env.GIT_INDEX_FILE}.lock`).mtimeMs > 10_000) rmSync(`${env.GIT_INDEX_FILE}.lock`, { force: true }); } catch { /* No lock left. */ }
    rmSync(env.GIT_INDEX_FILE, { force: true });
    rmSync(`${name}.head`, { force: true });
    try { return take(); } catch { throw error; }
  }
}

const readText = (path: string): string | undefined => { try { return readFileSync(path, 'utf8'); } catch { return undefined; } };

/** The other worktrees of this checkout's repository that lie inside its folder, as paths relative to it. */
function nestedWorktrees(root: string): string[] {
  let list: string;
  try {
    list = git(root, ['worktree', 'list', '--porcelain']);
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
