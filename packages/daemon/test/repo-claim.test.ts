import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoVerdict } from '@avec/protocol';
import { repoClaim } from '../src/git.ts';

const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x', GIT_CONFIG_GLOBAL: '/dev/null' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

test('a repository’s claim: its clones, forks and worktrees share it, an unrelated repository does not, and what cannot be proven says so', async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'avec-repo-claim-')));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const make = (name: string) => {
    const dir = join(top, name);
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { env });
    writeFileSync(join(dir, `${name}.txt`), 'same words'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', name);
    return dir;
  };
  const app = make('app'), other = make('other');
  git(app, 'commit', '-q', '--allow-empty', '-m', 'two');
  const appClaim = (await repoClaim(app))!;
  assert.equal(appClaim.roots.length, 1);
  assert.match(appClaim.roots[0]!, /^[0-9a-f]{64}$/);
  assert.equal(appClaim.roots[0]!.includes(git(app, 'rev-list', '--max-parents=0', 'HEAD')), false, 'hashed, not the commit id');
  // A clone (a fork is one too) and a worktree: the same repository.
  execFileSync('git', ['clone', '-q', app, join(top, 'clone')], { env });
  git(app, 'worktree', 'add', '-q', join(top, 'wt'), '-b', 'feature');
  assert.equal(repoVerdict(appClaim.roots, await repoClaim(join(top, 'clone'))), 'same');
  assert.equal(repoVerdict(appClaim.roots, await repoClaim(join(top, 'wt'))), 'same');
  // An unrelated repository: another, even with the same file and message.
  const lookalike = make('app2');
  assert.equal(repoVerdict(appClaim.roots, await repoClaim(other)), 'other');
  assert.equal(repoVerdict(appClaim.roots, await repoClaim(lookalike)), 'other');
  // Unrelated histories merged in: both roots, and still the same repository as before.
  git(app, 'fetch', '-q', other, 'main');
  git(app, 'merge', '-q', '--allow-unrelated-histories', '-m', 'merge', 'FETCH_HEAD');
  const merged = (await repoClaim(app))!;
  assert.equal(merged.roots.length, 2);
  assert.equal(repoVerdict(appClaim.roots, merged), 'same');
  // No commit yet: no roots. A shallow clone: cannot prove, never "another".
  execFileSync('git', ['init', '-q', '-b', 'main', join(top, 'empty')], { env });
  assert.deepEqual(await repoClaim(join(top, 'empty')), { roots: [] });
  assert.equal(repoVerdict(appClaim.roots, await repoClaim(join(top, 'empty'))), 'unproven');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${app}`, join(top, 'shallow')], { env });
  assert.deepEqual(await repoClaim(join(top, 'shallow')), { roots: [], shallow: true });
  assert.equal(repoVerdict(appClaim.roots, await repoClaim(join(top, 'shallow'))), 'unproven');
  // Not a checkout: no claim at all.
  assert.equal(await repoClaim(top), undefined);
});
