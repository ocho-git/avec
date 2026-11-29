// The daemon's address and the agent key, for the plugin's hooks and tools.
// The key is in the daemon's folder, readable only by this user: the daemon takes agent posts only with it.
// Plain JavaScript with no dependencies, so the plugin works wherever it is installed.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const base = process.env.AVEC_DAEMON || 'http://127.0.0.1:4747';

/** The agent key, or undefined before the daemon has made one. Read on each call: the daemon may make it later. */
export function agentKey() {
  const dir = process.env.AVEC_HOME || join(homedir(), 'Library', 'Application Support', 'Avec');
  try {
    const key = readFileSync(join(dir, 'agent-key'), 'utf8').trim();
    return /^[A-Za-z0-9_-]{43}$/.test(key) ? key : undefined;
  } catch {
    return undefined;
  }
}

/** Headers for an agent route. */
export function agentHeaders(extra = {}) {
  const key = agentKey();
  return { ...extra, ...(key ? { 'x-avec-agent': key } : {}) };
}
