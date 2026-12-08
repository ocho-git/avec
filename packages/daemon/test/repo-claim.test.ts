import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_REPO_ROOTS, related, repoVerdict } from '@avec/protocol';
import { createHash } from 'node:crypto';
import { repoAllClaim, repoClaim } from '../src/git.ts';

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
  const appClaim = await repoClaim(app);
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
  const merged = await repoClaim(app);
  assert.equal(merged.roots.length, 2);
  assert.equal(repoVerdict(appClaim.roots, merged), 'same');
  // No commit yet: no roots. A shallow clone: cannot prove, never "another".
  execFileSync('git', ['init', '-q', '-b', 'main', join(top, 'empty')], { env });
  assert.deepEqual(await repoClaim(join(top, 'empty')), { roots: [] });
  assert.equal(repoVerdict(appClaim.roots, await repoClaim(join(top, 'empty'))), 'unproven');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${app}`, join(top, 'shallow')], { env });
  assert.deepEqual(await repoClaim(join(top, 'shallow')), { roots: [], shallow: true });
  assert.equal(repoVerdict(appClaim.roots, await repoClaim(join(top, 'shallow'))), 'unproven');
  // Not a checkout, or a history it cannot read: said as unknown, never sent as no claim (an older Mac).
  assert.deepEqual(await repoClaim(top), { roots: [], unknown: true });
});

test('past the cap of roots, a claim still holds the root its first-parent line starts from', async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'avec-repo-many-')));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const app = join(top, 'app');
  execFileSync('git', ['init', '-q', '-b', 'main', app], { env });
  // The original root is made to hash after every other: a sort-and-slice would drop it. Found by trying messages.
  const hash = (id: string) => createHash('sha256').update(`avec-repo-root:${id}`).digest('hex');
  let original = '';
  for (let i = 0; ; i++) {
    git(app, 'commit', '-q', '--allow-empty', '-m', `start ${i}`);
    original = git(app, 'rev-parse', 'HEAD');
    if (hash(original) > 'e'.repeat(64)) break;
    git(app, 'update-ref', '-d', 'refs/heads/main');
  }
  const before = (await repoClaim(app)).roots;
  // Twenty unrelated orphan roots merged in.
  for (let i = 0; i < MAX_REPO_ROOTS + 4; i++) {
    git(app, 'checkout', '-q', '--orphan', `o${i}`); git(app, 'commit', '-q', '--allow-empty', '-m', `orphan ${i}`);
    git(app, 'checkout', '-q', 'main'); git(app, 'merge', '-q', '--allow-unrelated-histories', '-m', `merge ${i}`, `o${i}`);
  }
  assert.equal(git(app, 'rev-list', '--max-parents=0', 'HEAD').split('\n').length, MAX_REPO_ROOTS + 5);
  const claim = await repoClaim(app);
  assert.equal(claim.roots.length, MAX_REPO_ROOTS);
  assert.ok(claim.roots.includes(hash(original)), 'the original root stays in');
  assert.equal(repoVerdict(before, claim), 'same');
  // A clone of it says the same.
  execFileSync('git', ['clone', '-q', app, join(top, 'clone')], { env });
  assert.equal(repoVerdict(before, await repoClaim(join(top, 'clone'))), 'same');
});

test('a project’s claim of every branch and tag still names its repository from a checkout of another history', async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'avec-repo-all-')));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const app = join(top, 'app');
  execFileSync('git', ['init', '-q', '-b', 'main', app], { env });
  git(app, 'commit', '-q', '--allow-empty', '-m', 'one');
  const main = await repoClaim(app);
  git(app, 'checkout', '-q', '--orphan', 'pages'); git(app, 'commit', '-q', '--allow-empty', '-m', 'pages');
  const pages = await repoClaim(app), all = await repoAllClaim(app);
  assert.equal(repoVerdict(main.roots, pages), 'other', 'the checkout alone is another history');
  assert.equal(related(main.roots, all), true, 'its branches are this project');
  assert.equal(all.roots.length, 2);
  // An orphan branch not committed yet: HEAD proves nothing, the branches still do.
  git(app, 'checkout', '-q', '--orphan', 'empty');
  assert.equal(related(main.roots, await repoAllClaim(app)), true);
  // An unrelated repository is not related.
  const other = join(top, 'other');
  execFileSync('git', ['init', '-q', '-b', 'main', other], { env });
  git(other, 'commit', '-q', '--allow-empty', '-m', 'other');
  assert.equal(related(main.roots, await repoAllClaim(other)), false);
  assert.deepEqual(await repoAllClaim(top), { roots: [], unknown: true });
});

test('the branches’ claim is local branches, tags and HEAD only: a remote of the canvas’s repository relates nothing, and a walk that fails says unknown', async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'avec-repo-refs-')));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const canvas = join(top, 'canvas'), mine = join(top, 'mine');
  for (const dir of [canvas, mine]) { execFileSync('git', ['init', '-q', '-b', 'main', dir], { env }); git(dir, 'commit', '-q', '--allow-empty', '-m', dir); }
  const roots = (await repoClaim(canvas)).roots;
  // Another project that only fetched the canvas's repository as a remote: remote-tracking refs are not its own.
  git(mine, 'remote', 'add', 'origin', canvas); git(mine, 'fetch', '-q', 'origin');
  assert.ok(git(mine, 'rev-parse', 'refs/remotes/origin/main'));
  assert.equal(related(roots, await repoAllClaim(mine)), false);
  // As a branch of its own, it would be (another checkout: claims are kept a minute per HEAD).
  const own = join(top, 'own');
  execFileSync('git', ['clone', '-q', mine, own], { env });
  git(own, 'fetch', '-q', canvas, 'main:theirs');
  assert.equal(related(roots, await repoAllClaim(own)), true);
  // A tag git cannot read: the branches' walk fails while HEAD's does not.
  const broken = join(top, 'broken');
  execFileSync('git', ['init', '-q', '-b', 'main', broken], { env });
  git(broken, 'commit', '-q', '--allow-empty', '-m', 'one');
  writeFileSync(join(broken, '.git', 'refs', 'tags', 'broken'), '1'.repeat(40) + '\n');
  assert.equal((await repoClaim(broken)).roots.length, 1);
  assert.deepEqual(await repoAllClaim(broken), { roots: [], unknown: true });
});
