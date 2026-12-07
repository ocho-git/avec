import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const scratchWorktrees = () => execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree ') && l.includes('avec-e2e-upgrade-'));

test('e2e:upgrade leaves no git worktree in the repository when a check fails after its builds', { skip: !execFileSync('git', ['tag'], { cwd: repo, encoding: 'utf8' }).split('\n').includes('v0.4.1') && 'needs the v0.4.1 tag' }, () => {
  const before = scratchWorktrees();
  // Two worktrees are made (the tag and this commit), then a check fails outside any try.
  const r = spawnSync(process.execPath, ['packages/daemon/e2e/upgrade.mjs', '--from', 'v0.4.1', '--fail-after-worktree'], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
  assert.notEqual(r.status, 0, 'it stopped');
  assert.match(r.stderr, /Stopped after the worktrees/);
  const folder = /in (\S+avec-e2e-upgrade-\S+)/.exec(r.stdout)?.[1];
  assert.deepEqual(scratchWorktrees(), before, 'no scratch worktree left behind');
  if (folder) assert.equal(spawnSync('test', ['-e', folder]).status, 1, 'and its scratch folder is gone');
});
