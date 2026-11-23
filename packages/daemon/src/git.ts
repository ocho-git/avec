// Git is the source of truth for what changed. A snapshot is the whole working copy as a git tree,
// taken through a private index so the person's own index, stash and branches are never touched.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

/** The working copy as a tree: tracked and untracked files, without ignored ones. */
export function snapshot(root: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'avec-index-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    try {
      git(root, ['read-tree', 'HEAD'], env);
    } catch {
      // A repository with no commits yet: start from an empty index.
    }
    git(root, ['add', '-A'], env);
    return git(root, ['write-tree'], env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
