// Which launchd job serves a data folder, and which launchctl talks to launchd. Shared by `avec start` (which installs
// the job) and the daemon (which says on /health that launchd keeps it running).
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const DEFAULT_LABEL = 'dev.avec.daemon';
export const DEFAULT_PORT = 4747;

/** The owner's own data folder, from the account's home, never from $HOME, which a test or a script can point anywhere. */
export const realAvecHome = (): string => join(userInfo().homedir, 'Library', 'Application Support', 'Avec');

/** The real path, the same before and after the folder exists: links resolved in the part that does exist. */
const canonical = (path: string): string => {
  const full = resolve(path);
  try { return realpathSync.native(full); } catch { /* Not there yet. */ }
  const parent = dirname(full);
  return parent === full ? full : join(canonical(parent), basename(full));
};

/** True when this folder is the owner's own data folder, in any case: a Mac's disk does not tell case apart. */
export const isRealAvecHome = (home: string): boolean => canonical(home).toLowerCase() === canonical(realAvecHome()).toLowerCase();

/**
 * The job's label: Avec's own `dev.avec.daemon` only for the owner's own data folder on 4747; any other folder or
 * port gets a label of its own, so a test or a second daemon can never load, start or stop the owner's.
 */
export function launchLabel(home: string, port: number): string {
  if (port === DEFAULT_PORT && isRealAvecHome(home)) return DEFAULT_LABEL;
  return `${DEFAULT_LABEL}.${createHash('sha256').update(`${canonical(home)}\n${port}`).digest('hex').slice(0, 10)}`;
}

/**
 * The launchctl to run: AVEC_LAUNCHCTL names a stand-in for tests. Under the test guard (AVEC_TEST_GUARD=1, which
 * scripts/test-guard.mjs sets) or inside node --test (NODE_TEST_CONTEXT), the real one is refused, so no test, and
 * nothing a test starts, can reach the owner's launchd.
 */
export function launchctlBinary(env: NodeJS.ProcessEnv = process.env): string {
  const bin = env.AVEC_LAUNCHCTL || '/bin/launchctl';
  if ((env.AVEC_TEST_GUARD === '1' || !!env.NODE_TEST_CONTEXT) && canonical(bin) === canonical('/bin/launchctl')) {
    throw new Error('A test tried to run the real launchctl. Set AVEC_LAUNCHCTL to a stand-in.');
  }
  return bin;
}
