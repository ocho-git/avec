// What a release holds: the files git tracks in the folders it ships, plus the canvas build. Nothing git ignores (a
// node_modules folder, a key, a .env, Avec's own data) can come along by being there on the building Mac. After the
// staged copy is complete, `forbidden` looks through all of it once more, its installed packages included.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The folders and files a release ships from the repository, as git tracks them. */
export const SHIPPED = ['package.json', 'package-lock.json', 'README.md', 'packages/daemon/src', 'packages/protocol/src', 'packages/cli/src', 'packages/plugin', '.claude-plugin', '.agents', 'docs', 'scripts/install-release.sh'];
/** Built outputs that git ignores and a release needs. */
export const BUILT = ['packages/canvas/dist'];

/** The tracked files to copy, plus every package.json of the workspace (npm needs them to install). Tests are left out. */
export function releaseFiles(root) {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', ...SHIPPED, 'packages/*/package.json'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  return tracked.filter((path) => !/\.test\.ts$/.test(path));
}

/** Tracked files in the shipped folders that differ from the last commit: a release is built from what is committed. */
export function uncommitted(root) {
  return execFileSync('git', ['status', '--porcelain', '-z', '--', ...SHIPPED, 'packages/*/package.json'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean).map((line) => line.slice(3));
}

const BAD = [
  [/(^|\/)\.git(\/|$)/, 'a .git folder'],
  [/(^|\/)\.env(\.|$)/, 'a .env file'],
  [/(^|\/)\.dev\.vars$/, 'a .dev.vars file'],
  [/\.pem$|(^|\/)signing-key/, 'a key file'],
  [/(^|\/)(owner-key|agent-key|canvas\.sqlite|tiles\.sqlite)$/, 'Avec’s own data'],
  [/(^|\/)Application Support(\/|$)/, 'an app data folder'],
  [/(^|\/)\.avec(\/|$)/, 'a project’s .avec folder'],
  [/(^|\/)(\.npm|\.cache|_cacache)(\/|$)/, 'a package cache'],
  [/(^|\/)packages\/plugin\/node_modules(\/|$)/, 'the plugin’s own node_modules'],
  [/(^|\/)node_modules\/@openai\/codex-darwin-/, 'Codex’s program (fetched on first use)'],
];

/** Every path under a folder, relative to it. */
export function listAll(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    out.push(path);
    if (entry.isDirectory() && !entry.isSymbolicLink()) out.push(...listAll(dir, path));
  }
  return out;
}

/** What must never be in a release, found among these paths: one line each. */
export function forbidden(paths) {
  const found = [];
  for (const path of paths) for (const [pattern, what] of BAD) if (pattern.test(path)) { found.push(`${what}: ${path}`); break; }
  return found;
}
