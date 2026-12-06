// Spike 17: find the registered lane a worktree belongs to, by the git folder the two share. Throwaway.
// node sibling.mjs <worktree folder> <registered checkout>...
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const common = (cwd) => resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir']));
export function siblingOf(cwd, registered) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (registered.includes(top)) return { lane: top, isNew: false };
  const mine = common(cwd);
  const parent = registered.find((root) => common(root) === mine);
  return parent ? { lane: top, parent, branch: git(top, ['branch', '--show-current']), isNew: true } : undefined;
}
const [cwd, ...registered] = process.argv.slice(2);
const t0 = performance.now();
const found = siblingOf(cwd, registered);
console.log(JSON.stringify({ ...found, ms: Math.round(performance.now() - t0) }));
